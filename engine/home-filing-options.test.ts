import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { HomeFilingOptions } from "../shared/home-triage.ts";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, request, save } = doorTest();
const partner = randomUUID();
const other = randomUUID();
const client = randomUUID();
const lead = randomUUID();
const dealClient = randomUUID();
const vendor = randomUUID();
const company = randomUUID();
const active = randomUUID();
const parked = randomUUID();
const ended = randomUUID();
const caller = { user: "partner_a" };

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name, city) values
			('${partner}', 'person', 'Alex Example', null), ('${other}', 'person', 'Blair Example', null),
			('${client}', 'company', 'Willow Example', 'North Town'),
			('${dealClient}', 'company', 'Juniper Example', null),
			('${lead}', 'person', 'Willow Example', 'South Town'),
			('${vendor}', 'person', 'Zinnia Design', null),
			('${company}', 'company', 'Example Engineering', null);
		insert into app_user (id, slug, is_account_partner) values
			('${partner}', 'partner_a', true), ('${other}', 'partner_b', true);
		insert into role (slug, label) values ('lead', 'Lead'), ('vendor', 'Vendor'), ('client', 'Client') on conflict do nothing;
		insert into stage (role, slug, label) values ('lead', 'opportunity', 'Opportunity') on conflict do nothing;
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		update party set how_found = 'referral' where id in ('${lead}', '${client}', '${dealClient}');
		insert into party_role (party_id, role, stage) values ('${lead}', 'lead', 'opportunity'), ('${vendor}', 'vendor', null), ('${client}', 'client', null), ('${dealClient}', 'client', null);
		insert into client (party_id) values ('${client}'), ('${dealClient}');
		insert into party_company (person_id, company_id) values ('${vendor}', '${company}');
		insert into party_email (party_id, address, label) values ('${vendor}', 'sender@example.test', 'work');
		set local engine.user_id = '${other}';
		insert into deal (id, name, owner_user_id, parking_reason) values
			('${active}', 'Willow Example Clinic', '${partner}', null),
			('${parked}', 'Parked Example Clinic', '${other}', 'client_paused'),
			('${ended}', 'Ended Example Clinic', '${partner}', null);
		insert into deal_party (deal_id, party_id, role)
			select id, '${dealClient}', 'client' from deal where id in ('${active}', '${parked}', '${ended}');
		insert into phase (slug, label) values ('dead', 'Dead') on conflict do nothing;
		insert into deal_phase_change (deal_id, happened_at, phase, reason) values ('${ended}', '2026-01-02', 'dead', 'Example project ended');
		with people as (
			insert into party (kind, name) select 'company', 'A Sample Vendor ' || n from generate_series(1, 51) n returning id
		) insert into party_role (party_id, role) select id, 'vendor' from people;
		commit;`);
});
after(cleanup);

async function filing(
	scope: "deal" | "vendor" | "both" | null = null,
	filed: boolean | "several" = false,
	conversation?: string,
	mailbox = true,
): Promise<{ activity_id: string; proposal_id: string }> {
	const activity_id = randomUUID();
	const proposal_id = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system'; set local engine.user_id = '${partner}';
		insert into activity (id, kind, happened_at) values ('${activity_id}', 'email', '2026-01-03T12:00:00Z');
		insert into email (activity_id, message_id, sender, subject, body, conversation_id)
			values ('${activity_id}', '<${activity_id}@example.test>', 'sender@example.test', 'Willow Example Clinic', 'Review the Willow Example Clinic plans.', ${conversation ? `'${conversation}'` : "null"});
		${mailbox ? `insert into email_mailbox (activity_id, user_id) values ('${activity_id}', '${partner}');` : ""}
		insert into activity_about (activity_id, party_id) values ('${activity_id}', '${vendor}');
		${filed ? `insert into activity_about (activity_id, deal_id) values ('${activity_id}', '${ended}')${filed === "several" ? `, ('${activity_id}', '${active}')` : ""};` : ""}
		set local engine.job = '${scope ? "mail_capture" : "old_system"}';
		insert into proposal (id, kind, activity_id, activity_kind, filing_scope, evidence, proposed_by_job)
			values ('${proposal_id}', 'possible_new_deal', '${activity_id}', 'email', ${scope ? `'${scope}'` : "null"},
				'Review the Willow Example Clinic plans.', ${scope ? "'mail_capture'" : "'old_system'"});
		commit;`);
	return { activity_id, proposal_id };
}

function options(
	pair: { activity_id: string; proposal_id: string },
	extra = {},
	user = caller,
) {
	return request(
		user,
		`home/filing-options?${new URLSearchParams({ ...pair, ...extra })}`,
		{ method: "GET" },
	);
}

async function read(pair: Awaited<ReturnType<typeof filing>>, extra = {}) {
	const response = await options(pair, extra);
	assert.equal(response.status, 200, await response.clone().text());
	return response.json() as Promise<HomeFilingOptions>;
}

async function homeCard(itemId: string) {
	const response = await request(
		caller,
		`home/cards/${encodeURIComponent(itemId)}`,
		{ method: "GET" },
		{ HOME_INBOX_READ_SCHEMA: "next" },
	);
	assert.equal(response.status, 200);
	return (await response.json()) as { item_id: string; base_version: string };
}

async function snooze(card: Awaited<ReturnType<typeof homeCard>>) {
	const [status, result] = await save(caller, "home/marks", {
		idempotency_key: randomUUID(),
		item_id: card.item_id,
		base_version: card.base_version,
		action: "snooze",
		until: "2999-01-01T00:00:00Z",
	});
	assert.equal(status, 200, JSON.stringify(result));
	return { item_id: card.item_id, base_version: result.base_version };
}

test("returns the exact filing's visible directory, existing links and supported ranked destinations", async () => {
	const pair = await filing("both", true);
	const result = await read(pair);
	assert.equal(result.proposal_id, pair.proposal_id);
	assert.equal(result.activity_id, pair.activity_id);
	assert.equal(result.routing_revision, "0");
	assert.deepEqual(result.allowed, ["deal", "vendor", "client", "lead"]);
	assert.deepEqual(result.filed_deals, [
		{ id: ended, name: "Ended Example Clinic" },
	]);
	assert.deepEqual(
		result.directory.map(
			(entry: { id: string; parked: boolean; fileable: boolean }) => [
				entry.id,
				entry.parked,
				entry.fileable,
			],
		),
		[
			[ended, false, false],
			[parked, true, true],
			[active, false, true],
		],
	);
	assert.deepEqual(
		new Set(result.suggested.map(({ id }: { id: string }) => id)),
		new Set([active, vendor]),
	);
	assert.ok(
		result.suggested.every(
			({ why }: { why: string }) => why.length > 0 && why.length <= 100,
		),
	);
	assert.ok(
		!JSON.stringify(result).includes("Review the Willow Example Clinic plans."),
	);
});

test("filters before paging and returns canonical party IDs including clients and leads without deals", async () => {
	const pair = await filing("both");
	const first = await read(pair, { kind: "vendor" });
	assert.equal(first.matches.length, 50);
	assert.ok(first.next);
	const second = await read(pair, { kind: "vendor", after: first.next });
	assert.equal(second.matches.length, 2);
	assert.equal(second.next, null);
	assert.ok(second.matches.some(({ id }: { id: string }) => id === vendor));
	const byDomain = await read(pair, { q: "example.test" });
	assert.deepEqual(byDomain.matches, [
		{
			kind: "vendor",
			id: vendor,
			name: "Zinnia Design",
			context: "Example Engineering",
		},
	]);
	assert.deepEqual(
		(await read(pair, { q: "Engineering" })).matches,
		byDomain.matches,
	);
	const names = await read(pair, { q: "willow" });
	assert.deepEqual(names.matches, [
		{
			kind: "client",
			id: client,
			name: "Willow Example",
			context: "North Town",
		},
		{ kind: "lead", id: lead, name: "Willow Example", context: "South Town" },
	]);
	assert.deepEqual(
		[names.directory, names.filed_deals, names.suggested],
		[[], [], []],
	);
	assert.deepEqual((await read(pair, { q: "Absent Example" })).matches, []);
	assert.equal(
		(await options(pair, { kind: "lead", after: first.next })).status,
		400,
	);
});

test("rechecks exact source, holder, scope and Cover on every read", async () => {
	const legacy = await filing();
	const vendors = await filing("vendor");
	assert.deepEqual((await read(legacy)).allowed, ["deal", "client", "lead"]);
	assert.deepEqual((await read(vendors)).allowed, ["vendor"]);
	assert.deepEqual((await read(vendors)).directory, []);
	assert.deepEqual((await read(vendors, { kind: "lead" })).matches, []);
	assert.equal(
		(await options({ ...legacy, activity_id: vendors.activity_id })).status,
		404,
	);
	assert.equal((await options(legacy, {}, { user: "partner_b" })).status, 404);
	assert.equal((await options(legacy, { cover: "other" })).status, 403);
	assert.equal((await options(legacy, { q: " " })).status, 400);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into home_mark (user_id, proposal_id, disposition, snoozed_until)
		values ('${partner}', '${legacy.proposal_id}', 'snoozed', now() + interval '1 day'); commit;`);
	assert.equal((await options(legacy, { kind: "lead" })).status, 404);
});

test("snoozing the group anchor closes the filing picker for its sibling", async () => {
	const conversation = randomUUID();
	const first = await filing("both", false, conversation);
	const second = await filing("both", false, conversation);
	const card = await homeCard(`suggestion:${first.proposal_id}`);
	const sibling =
		card.item_id === `suggestion:${first.proposal_id}` ? second : first;
	const reads = [{}, { kind: "vendor" }, { q: "sample" }];
	for (const query of reads) await read(sibling, query);

	const snoozed = await snooze(card);
	assert.deepEqual(
		await Promise.all(
			reads.map(async (query) => (await options(sibling, query)).status),
		),
		[404, 404, 404],
	);

	const [status] = await save(caller, "home/marks", {
		...snoozed,
		idempotency_key: randomUUID(),
		action: "unsnooze",
	});
	assert.equal(status, 200);
	await read(sibling);
});

test("snoozing a bundled draft closes the filing picker's saved search cursor", async () => {
	const pair = await filing("both");
	const draft = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
		values ('${draft}', '${pair.activity_id}', '${partner}', 'old_system',
			'Re: Willow Example Clinic', 'I will review the plans.', 'Review the Willow Example Clinic plans.');
		commit;`);
	const first = await read(pair, { kind: "vendor", q: "sample" });
	assert.equal(first.matches.length, 50);
	assert.ok(first.next);
	const cursor = { kind: "vendor", q: "sample", after: first.next };
	assert.equal((await read(pair, cursor)).matches.length, 1);
	await snooze(await homeCard(`reply_draft:${draft}`));
	assert.equal((await options(pair, cursor)).status, 404);
});

function accept(
	pair: Awaited<ReturnType<typeof filing>>,
	destination: object,
	key = randomUUID(),
) {
	return save(caller, `proposals/${pair.proposal_id}/decision`, {
		idempotency_key: key,
		activity_id: pair.activity_id,
		decision: "accept",
		...destination,
	});
}

test("an imported filing adds a client without moving the existing deal or repeating a party link", async () => {
	const pair = await filing(null, "several");
	const { activity_id, proposal_id } = pair;
	await db.query(`begin; set local engine.job = 'old_system';
		insert into activity_about(activity_id, party_id) values ('${activity_id}', '${client}');
		commit;`);
	const key = randomUUID();
	const [status, receipt] = await accept(pair, { client_id: client }, key);
	assert.equal(status, 200, JSON.stringify(receipt));
	assert.deepEqual(receipt.created, { activity_id });
	assert.deepEqual(await accept(pair, { client_id: client }, key), [
		status,
		{ ...receipt, replayed: true },
	]);
	assert.equal((await accept(pair, { lead_id: lead }, key))[0], 409);
	assert.deepEqual(
		(
			await db.query(
				`select status, filed_party_id, filed_party_role, filed_deal_id, filed_vendor_id,
		party_id, deal_id, decided_by_user_id from proposal where id=$1`,
				[proposal_id],
			)
		).rows,
		[
			{
				status: "accepted",
				filed_party_id: client,
				filed_party_role: "client",
				filed_deal_id: null,
				filed_vendor_id: null,
				party_id: null,
				deal_id: null,
				decided_by_user_id: partner,
			},
		],
	);
	assert.deepEqual(
		(
			await db.query(
				"select coalesce(party_id, deal_id) as id from activity_about where activity_id=$1 order by id",
				[activity_id],
			)
		).rows.map((row) => row.id),
		[vendor, client, ended, active].sort(),
	);
	assert.equal((await options(pair)).status, 404);
});

test("deal scope suggests an exact lead sender and a distinctive client in the subject", async () => {
	const pair = await filing("deal");
	const named = randomUUID();
	await db.query(`begin; set local engine.job='old_system';
		insert into party(id, kind, name, how_found) values ('${named}', 'company','Pinecrest Example', 'referral');
		insert into party_role(party_id,role) values ('${named}', 'client');
		insert into client(party_id) values ('${named}');
		insert into party_email (party_id, address, label) values ('${lead}', 'exact@sample.test', 'work');
		update email set sender='exact@sample.test', subject='Pinecrest Example review'
			where activity_id='${pair.activity_id}'; commit`);
	const { suggested } = await read(pair);
	assert.ok(suggested.some((s) => s.kind === "client" && s.id === named));
	assert.ok(suggested.some((s) => s.kind === "lead" && s.id === lead));
	assert.ok(!suggested.some((s) => s.kind === "vendor"));
});

test("a party save requires one destination, current role and the exact visible source", async () => {
	const pair = await filing("both");
	const vendors = await filing("vendor");
	const path = `proposals/${pair.proposal_id}/decision`;
	const body = {
		idempotency_key: randomUUID(),
		decision: "accept",
		lead_id: lead,
	};
	for (const destination of [
		{},
		{ client_id: lead },
		{ lead_id: client },
		{ lead_id: company },
		{ client_id: company },
		{ lead_id: lead, client_id: client },
		{ client_id: client, vendor_id: vendor },
		{ lead_id: lead, deal_id: active },
		{ deal_id: active, decision: "dismiss" },
		{ lead_id: lead, decision: "dismiss" },
		{ lead_id: lead, edits: { what: "Another task" } },
		{ lead_id: lead, reason: "Not a correction" },
	])
		assert.equal((await accept(pair, destination))[0], 422);
	assert.equal((await accept(vendors, { client_id: client }))[0], 422);
	assert.equal(
		(
			await accept(pair, { lead_id: lead, activity_id: vendors.activity_id })
		)[0],
		409,
	);
	assert.equal((await save(caller, path, body))[0], 422);
	const exact = { ...body, activity_id: pair.activity_id };
	assert.equal((await save(caller, `${path}?cover=partner_b`, exact))[0], 403);
	assert.equal((await save({ user: "partner_b" }, path, exact))[0], 404);
	assert.ok(
		[403, 404].includes(
			(
				await save({ job: "mail_capture", for_user: caller.user }, path, exact)
			)[0],
		),
	);
	await snooze(await homeCard(`suggestion:${pair.proposal_id}`));
	assert.equal((await accept(pair, { client_id: client }))[0], 404);
	assert.deepEqual(
		(
			await db.query("select status from proposal where id=$1", [
				pair.proposal_id,
			])
		).rows,
		[{ status: "pending" }],
	);
	assert.deepEqual(
		(
			await db.query(
				"select party_id from activity_about where activity_id=$1",
				[pair.activity_id],
			)
		).rows,
		[{ party_id: vendor }],
	);
});

test("two destinations race for one mixed question and only the winner replays", async () => {
	const pair = await filing("both");
	const choices = [{ client_id: client }, { lead_id: lead }] as const;
	const keys = [randomUUID(), randomUUID()] as const;
	const results = await Promise.all(
		choices.map((choice, i) => accept(pair, choice, keys[i])),
	);
	assert.deepEqual(results.map(([status]) => status).sort(), [200, 409]);
	const winner = results[0]?.[0] === 200 ? 0 : 1;
	assert.equal(
		(await accept(pair, choices[winner], keys[winner]))[1].replayed,
		true,
	);
	assert.deepEqual(
		(
			await db.query(
				"select party_id from activity_about where activity_id=$1 and party_id<>$2",
				[pair.activity_id, vendor],
			)
		).rows,
		[{ party_id: [client, lead][winner] }],
	);
});

test("a Vendor choice leaves the named deal open and only a released deal answer settles its alternatives", async () => {
	const conversation = randomUUID();
	const later = await filing("both", false, conversation);
	for (const field of ["vendor_id", "client_id"] as const) {
		const pair = await filing("both", false, conversation);
		const named = randomUUID();
		await db.query(`begin; set local engine.job='old_system'; set local engine.user_id='${partner}';
			insert into proposal(id,kind,deal_id,activity_id,activity_kind,evidence,proposed_by_job)
			values ('${named}','file_to_deal','${active}','${pair.activity_id}','email','Review plans','old_system'); commit`);
		const [status, result] = await accept(
			pair,
			field === "vendor_id" ? { vendor_id: vendor } : { client_id: client },
		);
		assert.equal(status, 200, JSON.stringify(result));
		assert.equal(
			(await options({ ...pair, proposal_id: named })).status,
			field === "vendor_id" ? 200 : 404,
		);
		await read(later);
	}
});

test("an imported proposal without a mailbox cannot expose the message", async () => {
	const pair = await filing(null, false, undefined, false);
	assert.equal((await accept(pair, { client_id: client }))[0], 404);
});

test("the owner's self note ranks named parties from the transcript and files once", async (t) => {
	const address = "field-note@broker.example.test";
	const named = randomUUID();
	await db.query(`begin; set local engine.job='old_system';
		insert into party_email (party_id,address,label) values ('${partner}','${address}','work');
		insert into party (id,kind,name,how_found) values ('${named}','company','Copper Finch Endodontics','referral');
		insert into party_role(party_id,role) values ('${named}','client');
		insert into client(party_id) values ('${named}');
		update party set name='Fern Example' where id='${lead}';
		commit`);
	const capture = { job: "mail_capture", for_user: caller.user };
	const transcript =
		"Coffee with Zinnia Design. Visit Fern Example. Call Copper Finch Endodontics tomorrow.";
	const note = {
		idempotency_key: randomUUID(),
		kind: "email",
		happened_at: "2026-12-01T12:00:00Z",
		email: {
			message_id: randomUUID(),
			sender: address,
			recipients: [{ address, kind: "to" }],
			subject: "Field notes",
			body: transcript,
			authored: transcript,
			history: "",
		},
	};
	const [status, result] = await save(capture, "activities", note);
	assert.equal(status, 201, JSON.stringify(result));
	assert.deepEqual(result.about, []);
	const activity_id = String(result.activity_id);
	const {
		rows: [proposal],
	} = await db.query<{ id: string; filing_scope: string }>(
		"select id, filing_scope from proposal where activity_id=$1",
		[activity_id],
	);
	assert.equal(proposal?.filing_scope, "both");
	const pair = { activity_id, proposal_id: proposal.id };
	const {
		rows: [release],
	} = await db.query<{ release_at: Date }>(
		"select release_at from attention_release_assignment where source_kind='proposal' and source_id=$1",
		[proposal.id],
	);
	assert.ok(release);
	t.mock.timers.enable({ apis: ["Date"], now: release.release_at });
	await homeCard(`suggestion:${proposal.id}`);
	const { suggested } = await read(pair);
	assert.deepEqual(
		new Set(suggested.map(({ kind, id }) => `${kind}:${id}`)),
		new Set([`vendor:${vendor}`, `client:${named}`, `lead:${lead}`]),
	);
	const second = { user: "partner_b" };
	assert.equal((await options(pair, {}, second)).status, 404);
	assert.equal((await options(pair, { cover: "partner_b" })).status, 403);
	const decision = {
		idempotency_key: randomUUID(),
		activity_id,
		decision: "accept",
		vendor_id: vendor,
	};
	const path = `proposals/${proposal.id}/decision`;
	assert.equal((await save(second, path, decision))[0], 404);
	assert.equal(
		(await save(caller, `${path}?cover=partner_b`, decision))[0],
		403,
	);
	const [accepted, outcome] = await accept(pair, { vendor_id: vendor });
	assert.equal(accepted, 200, JSON.stringify(outcome));
	const [replayStatus, replay] = await save(capture, "activities", {
		...note,
		idempotency_key: randomUUID(),
	});
	assert.equal(replayStatus, 201);
	assert.deepEqual(replay.about, [{ party_id: vendor }]);
	assert.equal((await options(pair)).status, 404);
	const email = `vendors/${vendor}/emails/${activity_id}`;
	const ownerRead = await request(caller, email, { method: "GET" });
	assert.equal(ownerRead.status, 200);
	assert.match(
		await ownerRead.text(),
		/Call Copper Finch Endodontics tomorrow/,
	);
	const shared = await request(second, email, { method: "GET" });
	assert.equal(shared.status, 200);
	assert.deepEqual(await shared.json(), { thread: [] });
});
