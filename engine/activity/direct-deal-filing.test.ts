import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { doorTest } from "../test-door.ts";

const {
	db,
	setup,
	cleanup,
	save,
	request: read,
	connectionString,
} = doorTest();
const partnerA = "00000000-0000-4000-8000-000000000001";
const partnerB = "00000000-0000-4000-8000-000000000002";
const contact = randomUUID();
const lead = randomUUID();
const deal = randomUUID();
const otherDeal = randomUUID();
const capture = { job: "mail_capture", for_user: "partner_a" };
const partner = { user: "partner_a" };
const evidence = "Please send the floor plan.";

before(async () => {
	await setup();
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${partnerA}', 'person', 'Example Partner'), ('${partnerB}', 'person', 'Second Partner'),
			('${contact}', 'person', 'Example Contact');
		insert into app_user (id, slug, is_account_partner) values
			('${partnerA}', 'partner_a', true), ('${partnerB}', 'partner_b', true);
		insert into how_found(slug,label) values ('sample','Sample');
		insert into role(slug,label) values ('lead','Lead');
		insert into stage(role,slug,label) values ('lead','new','New');
		insert into party(id,kind,name,how_found) values ('${lead}','person','Example Lead','sample');
		insert into party_role(party_id,role,stage) values ('${lead}','lead','new');
		insert into party_email (party_id, address, label) values ('${contact}', 'contact@example.test', 'work');
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Example Deal', '${partnerA}'), ('${otherDeal}', 'Other Deal', '${partnerA}');
		commit;`);
});
after(cleanup);

async function email(name: string) {
	const [status, saved] = await save(capture, "activities", {
		idempotency_key: randomUUID(),
		kind: "email",
		happened_at: "2026-11-03T12:00:00Z",
		about: [],
		email: {
			message_id: `${name}@example.test`,
			conversation_id: `Outlook-${name}`,
			sender: "contact@example.test",
			recipients: [],
			subject: "Floor plan",
			body: evidence,
		},
	});
	assert.equal(status, 201, JSON.stringify(saved));
	assert.ok(typeof saved.activity_id === "string");
	return saved.activity_id;
}

function propose(activity_id: string, deal_id?: string) {
	return save(capture, "proposals", {
		idempotency_key: randomUUID(),
		kind: deal_id ? "file_to_deal" : "possible_new_deal",
		activity_id,
		evidence,
		...(deal_id && { deal_id }),
	});
}

async function proposed(activity_id: string, deal_id?: string) {
	const [status, body] = await propose(activity_id, deal_id);
	assert.equal(status, 201, JSON.stringify(body));
	assert.ok(typeof body.proposal_id === "string");
	return body.proposal_id;
}

// Mail capture's judgment is the only writer of a filing scope.
async function scopedQuestion(activity_id: string, scope: string) {
	await db.query(`begin; select set_config('engine.job', 'mail_capture', true);
		insert into proposal (kind, activity_id, activity_kind, evidence, proposed_by_job, filing_scope)
		values ('possible_new_deal', '${activity_id}', 'email', 'Needs filing review.', 'mail_capture', '${scope}');
		commit;`);
}

function link(
	caller: Parameters<typeof save>[0],
	activity_id: string,
	deal_id: string,
) {
	return save(caller, `activities/${activity_id}/about`, {
		idempotency_key: randomUUID(),
		about: [{ deal_id }],
	});
}

async function filings(activity_id: string) {
	const { rows } = await db.query(
		`select kind, deal_id, filing_scope, status, decided_by_user_id, superseded_reason
		from proposal where activity_id = $1 order by kind, status desc, created_at, id`,
		[activity_id],
	);
	return rows;
}

const request = (
	kind: string,
	deal_id: string | null,
	status = "pending",
	decided_by_user_id: string | null = null,
	filing_scope: string | null = null,
) => ({
	kind,
	deal_id,
	filing_scope,
	status,
	decided_by_user_id,
	superseded_reason: status === "superseded" ? "Filed to deal" : null,
});

// Home's read-time test for a request the email's filing answers.
async function staleRequests(activity_id: string) {
	const { rows } = await db.query<{ stale: number }>(
		`select count(*)::int as stale from proposal p where p.activity_id = $1 and p.status = 'pending' and (
			p.kind = 'file_to_deal' and exists (select from activity_about f
				where f.activity_id = p.activity_id and f.deal_id = p.deal_id)
			or p.kind = 'possible_new_deal' and coalesce(p.filing_scope, 'deal') = 'deal' and exists (
				select from activity_about f where f.activity_id = p.activity_id
					and f.deal_id is not null and f.created_at > p.created_at))`,
		[activity_id],
	);
	return rows[0]?.stale;
}

test("a direct filing settles earlier alternatives and leaves vendor questions open", async () => {
	const mail = await email("partner-link");
	await proposed(mail, deal);
	const alternative = await proposed(mail, otherDeal);
	await proposed(mail);
	const scoped = {
		deal: await email("partner-link-deal"),
		vendor: await email("partner-link-vendor"),
		both: await email("partner-link-both"),
	};
	for (const [scope, activity] of Object.entries(scoped))
		await scopedQuestion(activity, scope);

	for (const activity of [mail, ...Object.values(scoped)])
		assert.equal((await link(partner, activity, deal))[0], 200);

	assert.deepEqual(await filings(mail), [
		request("file_to_deal", deal, "superseded", partnerA),
		request("file_to_deal", otherDeal, "superseded", partnerA),
		request("possible_new_deal", null, "superseded", partnerA),
	]);
	const [status] = await save(partner, `proposals/${alternative}/decision`, {
		idempotency_key: randomUUID(),
		decision: "accept",
		deal_id: otherDeal,
		reason: "Earlier screen.",
	});
	assert.equal(status, 409);
	assert.deepEqual(
		(
			await db.query(
				"select deal_id from activity_about where activity_id = $1 and deal_id is not null",
				[mail],
			)
		).rows,
		[{ deal_id: deal }],
	);
	for (const [scope, activity] of Object.entries(scoped))
		assert.deepEqual(await filings(activity), [
			scope === "deal"
				? request("possible_new_deal", null, "superseded", partnerA, scope)
				: request("possible_new_deal", null, "pending", null, scope),
		]);
});

test("a filing leaves another holder's suggestion and an ambiguous multi-link filing alone", async () => {
	const mail = await email("another-holder");
	const held = randomUUID();
	await db.query(`begin; select set_config('engine.job','mail_capture',true);
		insert into email_mailbox(activity_id,user_id) values ('${mail}','${partnerB}');
		select set_config('engine.job','',true), set_config('engine.user_id','${partnerA}',true);
		insert into deal(id,name, owner_user_id) values ('${held}','Held','${partnerB}'); commit;`);
	await proposed(mail, held);
	assert.equal(
		(
			await db.query(
				"select ball_user_id from proposal where activity_id = $1",
				[mail],
			)
		).rows[0].ball_user_id,
		partnerB,
	);
	assert.equal((await link(partner, mail, deal))[0], 200);
	assert.deepEqual(await filings(mail), [request("file_to_deal", held)]);
	const multiple = await email("multiple");
	await proposed(multiple, otherDeal);
	await db.query(`begin; select set_config('engine.user_id','${partnerA}',true);
		with third as (insert into deal(name,owner_user_id) values ('Third','${partnerA}') returning id)
		insert into activity_about(activity_id,deal_id)
		select '${multiple}'::uuid,id from third union all select '${multiple}'::uuid,'${deal}'::uuid;
		commit;`);
	assert.deepEqual(await filings(multiple), [
		request("file_to_deal", otherDeal),
	]);
});

test("mail capture's replay link settles a request without naming a partner", async () => {
	const mail = await email("capture-link");
	await proposed(mail, deal);
	const [status, body] = await link(capture, mail, deal);
	assert.equal(status, 200, JSON.stringify(body));
	assert.deepEqual(body.about, [{ party_id: contact }, { deal_id: deal }]);
	assert.deepEqual(await filings(mail), [
		request("file_to_deal", deal, "superseded"),
	]);
	const { rows } = await db.query(
		"select changed_by_job, changed_by_user_id, changed_for_user_id from proposal where activity_id = $1",
		[mail],
	);
	assert.deepEqual(rows, [
		{
			changed_by_job: "mail_capture",
			changed_by_user_id: null,
			changed_for_user_id: partnerA,
		},
	]);
});

for (const matching of [false, true]) {
	test(`Studio leaves an unscoped new-deal question pending ${matching ? "with" : "without"} a matching suggestion`, async () => {
		const mail = await email(`open-question-${matching}`);
		if (matching) await proposed(mail, deal);
		await proposed(mail);
		const [status, body] = await link(capture, mail, deal);
		assert.equal(status, 200);
		const { rows } = await db.query(
			"select deal_id from activity_about where activity_id = $1 and deal_id is not null",
			[mail],
		);
		assert.deepEqual(
			{ link: body.link, deals: rows, proposals: await filings(mail) },
			{
				link: { outcome: "review" },
				deals: [],
				proposals: [
					...(matching ? [request("file_to_deal", deal)] : []),
					request("possible_new_deal", null),
				],
			},
		);
	});
}

async function releaseFilings(activity: string) {
	await db.query(
		`update attention_release_assignment set release_at = '2026-01-01'
		where source_kind = 'proposal' and source_id in (select id from proposal where activity_id = $1)`,
		[activity],
	);
}

test("accepting a single deal suggestion settles the same email's new-deal question", async () => {
	const activity_id = await email("accept-one");
	const suggestion = await proposed(activity_id, deal);
	const question = await proposed(activity_id);
	await releaseFilings(activity_id);
	const [status, result] = await save(
		partner,
		`proposals/${suggestion}/decision`,
		{
			idempotency_key: randomUUID(),
			activity_id,
			decision: "accept",
			deal_id: deal,
			reason: "Confirmed the deal.",
		},
	);
	assert.equal(status, 200, JSON.stringify(result));
	const { rows } = await db.query("select status from proposal where id = $1", [
		question,
	]);
	assert.deepEqual(rows, [{ status: "superseded" }]);
});

test("accepting a proposal remains a filing decision for competing deals", async () => {
	const activity = await email("accept-alternative");
	const first = await proposed(activity, deal);
	const second = await proposed(activity, otherDeal);
	const [status, result] = await save(partner, `proposals/${first}/decision`, {
		idempotency_key: randomUUID(),
		decision: "accept",
		deal_id: deal,
		reason: "Reviewed the choice.",
	});
	assert.equal(status, 200, JSON.stringify(result));
	const { rows } = await db.query(
		"select status, superseded_reason from proposal where id = $1",
		[second],
	);
	assert.deepEqual(rows, [
		{ status: "superseded", superseded_reason: "Filing decided" },
	]);
});

test("a request for the deal an email is on is saved settled and a later question stays a correction", async () => {
	const mail = await email("already-filed");
	assert.equal((await link(partner, mail, deal))[0], 200);
	const [created, duplicate] = await propose(mail, deal);
	assert.equal(created, 201);
	assert.equal(duplicate.status, "superseded");
	await proposed(mail, otherDeal);
	await proposed(mail);
	assert.deepEqual(await filings(mail), [
		request("file_to_deal", deal, "superseded"),
		request("file_to_deal", otherDeal),
		request("possible_new_deal", null),
	]);
	assert.equal(await staleRequests(mail), 0);
});

test("a deal-only question settles by when it was asked, not when it was saved", async () => {
	const mail = await email("asked-order");
	const answered = await email("answered-before-asked");
	await db.query(`begin; select set_config('engine.user_id', '${partnerA}', true);
		insert into activity_about (activity_id, deal_id) values ('${mail}', '${deal}'), ('${answered}', '${deal}');
		commit;`);
	await db.query(`begin; select set_config('engine.job', 'mail_capture', true);
		insert into proposal (kind, activity_id, activity_kind, evidence, proposed_by_job)
		values ('possible_new_deal', '${mail}', 'email', 'Asked after filing.', 'mail_capture');
		insert into proposal (kind, activity_id, activity_kind, evidence, proposed_by_job, created_at)
		values ('possible_new_deal', '${answered}', 'email', 'Asked before filing.', 'mail_capture', now() - interval '1 minute');
		commit;`);
	assert.deepEqual(await filings(mail), [request("possible_new_deal", null)]);
	assert.deepEqual(await filings(answered), [
		request("possible_new_deal", null, "superseded"),
	]);

	const together = await email("same-transaction");
	await db.query(`begin; select set_config('engine.job', 'mail_capture', true);
		insert into proposal (kind, activity_id, activity_kind, evidence, proposed_by_job)
		values ('possible_new_deal', '${together}', 'email', 'Asked first.', 'mail_capture');
		insert into activity_about (activity_id, deal_id) values ('${together}', '${deal}');
		commit;`);
	assert.deepEqual(await filings(together), [
		request("possible_new_deal", null, "superseded"),
	]);
});

test("a partner's unlink keeps its history and the settled requests", async () => {
	const mail = await email("unlinked");
	await proposed(mail, otherDeal);
	assert.equal((await link(partner, mail, deal))[0], 200);
	await db.query(`begin; select set_config('engine.user_id', '${partnerA}', true);
		delete from activity_about where activity_id = '${mail}' and deal_id = '${deal}';
		commit;`);
	const [status, body] = await link(capture, mail, deal);
	assert.equal(status, 200);
	assert.deepEqual(body.about, [{ party_id: contact }]);
	assert.deepEqual(await filings(mail), [
		request("file_to_deal", otherDeal, "superseded", partnerA),
	]);
	const { rowCount } = await db.query(
		`select from change where table_name = 'activity_about' and action = 'delete'
			and changed_by_user_id = $1 and old_value->>'activity_id' = $2`,
		[partnerA, mail],
	);
	assert.equal(rowCount, 1);
});

async function holdEmail(message: string) {
	const holder = new pg.Client({
		connectionString,
		options: "-c search_path=next",
	});
	await holder.connect();
	await holder.query("begin");
	await holder.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
		`email ${message}@example.test`,
	]);
	const { rows } = await holder.query<{ pid: number }>(
		"select pg_backend_pid() as pid",
	);
	const pid = rows[0]?.pid;
	assert.ok(pid);
	const waiting = async (count: number): Promise<void> => {
		for (let tries = 0; ; tries++) {
			const blocked: pg.QueryResult<{ waiting: number }> = await db.query(
				`select count(distinct pid)::int as waiting from pg_locks
				where not granted and $1 = any(pg_blocking_pids(pid))`,
				[pid],
			);
			if (blocked.rows[0]?.waiting === count) return;
			assert.ok(tries < 10_000, `${count} writers wait for the email`);
		}
	};
	return {
		waiting,
		release: () => holder.query("commit").then(() => holder.end()),
	};
}

// Writers queue on the held email lock in the order they start and run in that order once it is released.
async function race<T>(message: string, writers: (() => Promise<T>)[]) {
	const held = await holdEmail(message);
	const answers: Promise<T>[] = [];
	try {
		for (const write of writers) {
			answers.push(write());
			await held.waiting(answers.length);
		}
	} finally {
		await held.release();
	}
	return Promise.all(answers);
}

const races = [
	{ kind: "file_to_deal", first: "link", settledBy: null },
	{ kind: "file_to_deal", first: "request", settledBy: partnerA },
	// A question asked once the email is on a deal is a correction for the partner.
	{ kind: "possible_new_deal", first: "link", settledBy: undefined },
	{ kind: "possible_new_deal", first: "request", settledBy: partnerA },
];
for (const { kind, first, settledBy } of races) {
	test(`a ${kind} request queued ${first === "link" ? "behind" : "ahead of"} a deal link converges`, async () => {
		const name = `race-${kind}-${first}`;
		const mail = await email(name);
		const linking = () => link(partner, mail, deal);
		const requesting = () =>
			propose(mail, kind === "file_to_deal" ? deal : undefined);
		const answers = await race(
			name,
			first === "link" ? [linking, requesting] : [requesting, linking],
		);
		const statuses = answers.map(([status]) => status);
		assert.deepEqual(
			statuses,
			first === "link" ? [200, 201] : [201, 200],
			JSON.stringify(answers),
		);
		assert.deepEqual(await filings(mail), [
			settledBy === undefined
				? request(kind, null)
				: request(
						kind,
						kind === "file_to_deal" ? deal : null,
						"superseded",
						settledBy,
					),
		]);
		assert.equal(await staleRequests(mail), 0);
	});
}

test("a deal link racing a decision on another deal settles once without a deadlock", async () => {
	const name = "race-decision";
	const mail = await email(name);
	const filing = await proposed(mail, deal);
	const conflict = await proposed(mail, otherDeal);
	const [linking, deciding] = await race(name, [
		() => link(partner, mail, deal),
		() =>
			save(partner, `proposals/${conflict}/decision`, {
				idempotency_key: randomUUID(),
				decision: "accept",
				deal_id: otherDeal,
				reason: "It belongs on the other deal.",
			}),
	]);
	assert.equal(linking?.[0], 200);
	assert.equal(deciding?.[0], 409, JSON.stringify(deciding?.[1]));
	const { rows } = await db.query(
		"select id, status from proposal where activity_id = $1 order by id",
		[mail],
	);
	assert.deepEqual(
		rows,
		[
			{ id: filing, status: "superseded" },
			{ id: conflict, status: "superseded" },
		].sort((a, b) => a.id.localeCompare(b.id)),
	);
	assert.equal(await staleRequests(mail), 0);
});

test("a partner's deal link racing a lead reconcile on the same email settles once without a deadlock", async () => {
	const name = "race-lead-reconcile";
	const mail = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into how_found (slug, label) values ('inbound', 'Inbound') on conflict do nothing;
		insert into role (slug, label) values ('lead', 'Lead') on conflict do nothing;
		insert into stage (role, slug, label) values ('lead', 'new', 'New') on conflict do nothing;
		insert into lead_source_sender (address, name, fields) values
			('intake@source.example.test', 'Example sender', '{"name":"Contact","street_address":"Address"}');
		insert into activity (id, kind, happened_at) values ('${mail}', 'email', '2026-11-02T15:00:00Z');
		insert into email (activity_id, message_id, sender, subject, body) values ('${mail}', '${name}@example.test',
			'intake@source.example.test', 'Example notice', 'New request Contact: Maya Example · maya@example.test Address: 12 Fixture Row');
		insert into email_mailbox (activity_id, user_id) values ('${mail}', '${partnerA}');
		insert into activity_about (activity_id, party_id) values ('${mail}', '${partnerA}');
		select set_config('engine.job', 'mail_capture', true);
		insert into proposal (kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id)
		values ('file_to_deal', '${mail}', 'email', 'Example notice', 'mail_capture', '${deal}');
		commit;`);
	// The link takes the email first; the reconcile then queues for it before it reads the filing rows.
	const [linking, reconciling] = await race(name, [
		() => link(partner, mail, deal),
		() =>
			save(capture, "leads/email-reconcile", {
				idempotency_key: randomUUID(),
				activity_id: mail,
			}),
	]);
	assert.equal(linking?.[0], 200, JSON.stringify(linking?.[1]));
	assert.equal(reconciling?.[0], 200, JSON.stringify(reconciling?.[1]));
	assert.deepEqual(await filings(mail), [
		request("file_to_deal", deal, "superseded", partnerA),
	]);
});

for (const scope of ["vendor", "both", "deal"]) {
	test(`exact Home deal filing settles only deal alternatives beside a ${scope} question`, async () => {
		const activity_id = await email(`exact-${scope}`);
		const selected = await proposed(activity_id, deal);
		await proposed(activity_id, otherDeal);
		await scopedQuestion(activity_id, scope);
		await releaseFilings(activity_id);
		const [status, result] = await save(
			partner,
			`proposals/${selected}/decision`,
			{
				idempotency_key: randomUUID(),
				activity_id,
				decision: "accept",
				deal_id: deal,
				reason: "Reviewed competing deals.",
			},
		);
		assert.equal(status, 200, JSON.stringify(result));
		const settled = (item: ReturnType<typeof request>) => ({
			...item,
			status: "superseded",
			decided_by_user_id: partnerA,
			superseded_reason: "Filing decided",
		});
		const question = request("possible_new_deal", null, "pending", null, scope);
		assert.deepEqual(await filings(activity_id), [
			settled(request("file_to_deal", otherDeal)),
			request("file_to_deal", deal, "accepted", partnerA),
			scope === "deal" ? settled(question) : question,
		]);
	});
}

test("a handoff wins the email lock, then the new holder's Lead filing resolves only their ask", async () => {
	const name = "handoff-to-lead";
	const activity_id = await email(name);
	await db.query(`begin; set local engine.job='mail_capture';
		insert into email_mailbox(activity_id,user_id) values ('${activity_id}','${partnerB}'); commit`);
	const proposal_id = await proposed(activity_id, deal);
	const independent = await proposed(activity_id, otherDeal);
	await releaseFilings(activity_id);
	const answer = (user: string) =>
		save({ user }, `proposals/${proposal_id}/decision`, {
			idempotency_key: randomUUID(),
			decision: "accept",
			activity_id,
			lead_id: lead,
		});
	const [transfer, stale] = await race(name, [
		() =>
			save(partner, "home/handoff", {
				idempotency_key: randomUUID(),
				proposal_id,
				expected_ball_user_id: partnerA,
				expected_routing_revision: "0",
				recipient_id: partnerB,
			}),
		() => answer("partner_a"),
	]);
	assert.equal(transfer?.[0], 200, JSON.stringify(transfer));
	assert.equal(stale?.[0], 404);
	const unread = async () =>
		(
			await read({ user: "partner_b" }, "updates?tab=asks&unread_only=true", {})
		).json();
	assert.partialDeepStrictEqual(await unread(), { unread_count: 1 });
	const [status, result] = await answer("partner_b");
	assert.equal(status, 200, JSON.stringify(result));
	assert.partialDeepStrictEqual(await unread(), {
		unread_count: 0,
		updates: [],
	});
	assert.deepEqual(
		(
			await db.query(
				"select id from proposal where activity_id=$1 and status='pending'",
				[activity_id],
			)
		).rows,
		[{ id: independent }],
	);
});

test("a party answer skips unreleased alternatives and prevents later automatic deal filing", async () => {
	const activity_id = await email("automatic-after-party");
	const selected = await proposed(activity_id, deal);
	const deferred = await proposed(activity_id, otherDeal);
	const accept = () =>
		save(partner, `proposals/${selected}/decision`, {
			idempotency_key: randomUUID(),
			activity_id,
			decision: "accept",
			lead_id: lead,
		});
	await db.query(
		"update attention_release_assignment set release_at='2999-01-01' where source_id in ($1,$2)",
		[selected, deferred],
	);
	assert.equal((await accept())[0], 404);
	await db.query(
		"update attention_release_assignment set release_at='2026-01-01' where source_id=$1",
		[selected],
	);
	assert.equal((await accept())[0], 200);
	assert.deepEqual(await filings(activity_id), [
		request("file_to_deal", otherDeal),
		request("file_to_deal", deal, "accepted", partnerA),
	]);
	await releaseFilings(activity_id);
	assert.equal(
		(
			await save(capture, "router-queue/recheck-filings", {
				idempotency_key: randomUUID(),
			})
		)[0],
		200,
	);
	assert.partialDeepStrictEqual(await link(capture, activity_id, otherDeal), [
		200,
		{ link: { outcome: "review" } },
	]);
	const { rows } = await db.query(
		`select
		(select count(*)::int from activity_about where activity_id=$1 and deal_id is not null) deals,
		(select count(*)::int from doc_handled_mail where activity_id=$1) handled,
		(select count(*)::int from save_receipt where verb='file-email-facts' and answer->>'source_activity_id'=$1::text) facts,
		(select stage from party_role where party_id=$2 and role='lead') stage`,
		[activity_id, lead],
	);
	assert.deepEqual(rows, [{ deals: 0, handled: 0, facts: 0, stage: "new" }]);
});

test("losing a filing alternative rolls back the party link, decision and receipt together", async () => {
	const activity_id = await email("rollback-party");
	const selected = await proposed(activity_id, deal);
	const alternative = await proposed(activity_id, otherDeal);
	await releaseFilings(activity_id);
	const idempotency_key = randomUUID();
	const choose = () =>
		save(partner, `proposals/${selected}/decision`, {
			idempotency_key,
			activity_id,
			decision: "accept",
			lead_id: lead,
		});
	await db.query(`create function skip_alternative() returns trigger language plpgsql as $$begin return null; end$$;
		create trigger skip_alternative before update on proposal for each row when (new.id='${alternative}')
		execute function skip_alternative()`);
	try {
		assert.equal((await choose())[0], 409);
		assert.equal(
			(
				await db.query(
					"select from activity_about where activity_id=$1 and party_id=$2",
					[activity_id, lead],
				)
			).rowCount,
			0,
		);
		assert.deepEqual(
			(await filings(activity_id)).map((row) => row.status),
			["pending", "pending"],
		);
	} finally {
		await db.query(
			"drop trigger skip_alternative on proposal; drop function skip_alternative()",
		);
	}
	const [status, result] = await choose();
	assert.equal(status, 200, JSON.stringify(result));
	assert.equal(result.replayed, undefined);
});

test("an automatic deal link settles both the earlier deal alternatives and the new deal question", async () => {
	const mail = await email("automatic-link");
	await proposed(mail, deal);
	await proposed(mail, otherDeal);
	await proposed(mail);
	await db.query(`begin; set local engine.job='mail_capture'; set local engine.user_id='${partnerA}';
		insert into activity_about(activity_id, deal_id) values ('${mail}', '${deal}'); commit`);
	assert.deepEqual(
		(await filings(mail)).map((row) => row.status),
		["superseded", "superseded", "superseded"],
	);
});
