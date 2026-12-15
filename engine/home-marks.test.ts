import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { copyTest, readSchema } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, save, request } = doorTest();
const alex = { user: "alex" };
const blair = { user: "blair" };
const owner = randomUUID();
const other = randomUUID();
const company = randomUUID();
const until = "2099-11-20T06:00:00Z";
const waiting = {
	target: { kind: "party", id: company },
	reason: "Waiting for revised terms",
};
const path = "home/marks";

before(async () => {
	await setup();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Alex Example'), ('${other}', 'person', 'Blair Example'),
			('${company}', 'company', 'Example Company');
		insert into app_user (id, slug) values ('${owner}', 'alex'), ('${other}', 'blair');
		commit;`);
});
after(cleanup);

const kinds = [
	"next_action",
	"capture_post_call_action",
	"notification",
] as const;

async function fixture(kind: (typeof kinds)[number]) {
	const id = randomUUID();
	const deal = randomUUID();
	const call = randomUUID();
	const update = kind === "notification";
	const followUp = kind === "capture_post_call_action";
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal ' || '${deal}', '${owner}');
		insert into activity (id, kind, happened_at) values ('${call}', 'call', '2001-01-01T12:00:00Z');
		insert into activity_about (activity_id, deal_id) values ('${call}', '${deal}');
		${
			update
				? `insert into home_update (id, user_id, deal_id, what) values ('${id}', '${owner}', '${deal}', 'Lease updated');`
				: `insert into next_step (id, owner_party_id, deal_id, what, call_activity_id, call_evidence_quote)
				values ('${id}', '${owner}', '${deal}', 'Check the lease',
				${followUp ? `'${call}', 'Check the lease'` : "null, null"});`
		}
		commit;`);
	const {
		rows: [source],
	} = await db.query(
		"select max(id) as id from change where table_name = $1 and record = $2",
		[update ? "home_update" : "next_step", { id }],
	);
	const rows = async () =>
		(
			await db.query({
				text: `select item_kind, disposition, waiting_on_party_id, waiting_reason, changed_by_user_id
			from home_mark where item_id = $1`,
				values: [id],
				rowMode: "array",
			})
		).rows;
	return {
		id,
		item_id: `${kind}:${id}`,
		base_version: `${source.id}:0:inbox`,
		rows,
	};
}

async function cardVersion(item_id: string, user = alex) {
	const response = await request(
		user,
		"home/inbox",
		{ method: "GET" },
		{ HOME_INBOX_READ_SCHEMA: "next" },
	);
	assert.equal(response.status, 200);
	const { items }: { items: { item_id: string; base_version: string }[] } =
		await response.json();
	return items.find((card) => card.item_id === item_id)?.base_version;
}

const command = (body: object, action: string, user = alex, extra = {}) =>
	save(user, path, {
		idempotency_key: randomUUID(),
		action,
		...body,
		...extra,
	});

for (const [index, prefix] of kinds.entries()) {
	test(`saves and clears each mark on ${prefix}`, async () => {
		const { item_id, base_version, rows } = await fixture(prefix);
		const card = { item_id, base_version };
		const snooze = {
			...card,
			idempotency_key: randomUUID(),
			action: "snooze",
			until,
		};
		const [status, first] = await save(alex, path, snooze);
		assert.equal(status, 200, JSON.stringify(first));
		assert.deepEqual(await save(alex, path, snooze), [
			200,
			{ ...first, replayed: true },
		]);
		let version = first.base_version;
		const edit = async (action: string, fields = {}) => {
			const [code, body] = await command(
				{ item_id, base_version: version, ...fields },
				action,
			);
			assert.equal(code, 200, JSON.stringify(body));
			version = body.base_version;
			return body;
		};
		await edit("snooze", { until });
		assert.equal(version, first.base_version);
		await edit("set-waiting", waiting);
		const kind = ["next_step", "call_follow_up", "home_update"][index];
		assert.deepEqual(await rows(), [
			[kind, "snoozed", company, waiting.reason, owner],
		]);
		const unsnoozed = await edit("unsnooze");
		assert.deepEqual(unsnoozed.previous, {
			disposition: "snoozed",
			snoozed_until: "2099-11-20T06:00:00+00:00",
			waiting_on_party_id: company,
			waiting_reason: waiting.reason,
		});
		assert.deepEqual(await rows(), [
			[kind, null, company, waiting.reason, owner],
		]);
		await edit("clear-waiting");
		assert.deepEqual(await rows(), []);
		assert.equal(await cardVersion(item_id), version);
		const [stale, conflict] = await command(card, "snooze", alex, { until });
		assert.equal(stale, 409);
		assert.equal(conflict.current_version, version);
		const [foreign, refusal] = await command(
			{ item_id, base_version: version },
			"unsnooze",
			blair,
		);
		assert.equal(foreign, 404);
		assert.equal(refusal.error, "home_item_not_found");
	});
}

test("a crossed save fails and unsnooze clears a lone snooze mark", async () => {
	const { item_id, base_version, rows } = await fixture("next_action");
	const card = { item_id, base_version, until };
	const crossed = await Promise.all([
		command(card, "snooze"),
		command(card, "snooze"),
	]);
	assert.deepEqual(crossed.map(([code]) => code).sort(), [200, 409]);
	const winner = crossed.find(([code]) => code === 200)?.[1];
	assert.ok(winner);
	assert.match(String(winner.base_version), /:snoozed$/);
	assert.equal(await cardVersion(item_id), winner.base_version);
	const [status, unsnoozed] = await command(
		{ item_id, base_version: winner.base_version },
		"unsnooze",
	);
	assert.equal(status, 200, JSON.stringify(unsnoozed));
	assert.match(String(unsnoozed.base_version), /:inbox$/);
	assert.equal(await cardVersion(item_id), unsnoozed.base_version);
	assert.deepEqual(await rows(), []);
});

test("a new snooze preserves the expired deadline in its exact retry receipt", async () => {
	const { id, item_id } = await fixture("next_action");
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into home_mark (user_id, next_step_id, disposition, snoozed_until)
		values ('${owner}', '${id}', 'snoozed', '2001-01-01T06:00:00Z');
		commit;`);
	const base_version = await cardVersion(item_id);
	assert.ok(base_version?.endsWith(":inbox"));
	const snooze = {
		item_id,
		base_version,
		action: "snooze",
		until,
		idempotency_key: randomUUID(),
	};
	const [status, receipt] = await save(alex, path, snooze);
	assert.equal(status, 200);
	assert.partialDeepStrictEqual(receipt.previous, {
		disposition: "snoozed",
		snoozed_until: "2001-01-01T06:00:00+00:00",
	});
	assert.equal(receipt.base_version, await cardVersion(item_id));
	assert.match(String(receipt.base_version), /:snoozed$/);
	assert.deepEqual(await save(alex, path, snooze), [
		200,
		{ ...receipt, replayed: true },
	]);
	assert.equal(
		(await command({ item_id, base_version, until }, "snooze"))[0],
		409,
	);
});

test("refuses settle, unsettle, unknown cards, past snoozes and waiting without a reason", async () => {
	const { item_id, base_version } = await fixture("notification");
	const step = await fixture("next_action");
	for (const [action, fields, expected] of [
		["settle", {}, 400],
		["unsettle", {}, 400],
		["unsnooze", { base_version: "1:0:settled" }, 400],
		["unsnooze", { until }, 400],
		["snooze", {}, 400],
		["snooze", { until: null }, 400],
		["unsnooze", { item_id: `notification:${randomUUID()}` }, 404],
		["snooze", { until: "2001-01-01T06:00:00Z" }, 422],
		["set-waiting", { target: waiting.target }, 400],
		["drop", {}, 400],
		["drop", { reason: "   " }, 400],
		["drop", { reason: "\u00a0" }, 400],
		[
			"drop",
			{
				item_id: step.item_id,
				base_version: step.base_version,
				reason: "Not allowed on step",
			},
			400,
		],
		["done", {}, 422],
		["undo_done", {}, 422],
		["done", { item_id: step.item_id, base_version: step.base_version }, 400],
	] as const) {
		const [status] = await command(
			{ item_id, base_version, ...fields },
			action,
		);
		assert.equal(status, expected, action);
	}
});

async function tourFixture(what: string, address: string) {
	const [deal, property, id] = [randomUUID(), randomUUID(), randomUUID()];
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Tour Deal ' || '${deal}', '${owner}');
		insert into property (id, address) values ('${property}', '${address}');
		insert into home_update (id, user_id, deal_id, kind, what, property_id)
			values ('${id}', '${owner}', '${deal}', 'tour_feedback', '${what}', '${property}');
		commit;`);
	const {
		rows: [src],
	} = await db.query(
		"select max(id) as id from change where table_name = 'home_update' and record = $1",
		[{ id }],
	);
	return {
		id,
		deal,
		property,
		item_id: `notification:${id}`,
		base_version: `${src.id}:0:inbox`,
	};
}

test("drops call follow-ups, updates and tour feedback with a reason for good", async () => {
	const tour = await tourFixture(
		"Example Dental commented on 100 Example Street",
		"100 Example Street",
	);
	const blairTourId = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into home_update (id, user_id, deal_id, kind, what, property_id)
			values ('${blairTourId}', '${other}', '${tour.deal}', 'tour_feedback',
				'Example Dental commented on 100 Example Street', '${tour.property}');
		commit;`);
	const targets = [
		{ ...(await fixture("capture_post_call_action")), snoozeFirst: true },
		{ ...(await fixture("notification")), snoozeFirst: false },
		{ ...tour, snoozeFirst: true },
	];
	for (const target of targets) {
		let base_version = target.base_version;
		if (target.snoozeFirst) {
			const [snoozed, mark] = await command(
				{ item_id: target.item_id, base_version, until },
				"snooze",
			);
			assert.equal(snoozed, 200);
			assert.ok(typeof mark.base_version === "string");
			base_version = mark.base_version;
		}
		const dropReq = {
			idempotency_key: randomUUID(),
			item_id: target.item_id,
			base_version,
			action: "drop",
			reason: "  No longer relevant  ",
		};
		assert.deepEqual(await save(alex, path, dropReq), [
			200,
			{ ok: true, item_id: target.item_id },
		]);
		assert.deepEqual(await save(alex, path, dropReq), [
			200,
			{ ok: true, item_id: target.item_id, replayed: true },
		]);
		assert.equal(
			(
				await db.query(
					"select from doc_preference_signal where signal='drop_mark'",
				)
			).rowCount,
			0,
		);
		assert.equal(await cardVersion(target.item_id), undefined);
		const {
			rows: [saved],
		} = await db.query(
			`select m.disposition, m.snoozed_until, m.drop_reason, m.changed_by_user_id,
				(select new_value ->> 'drop_reason' from change
					where table_name = 'home_mark' and record ->> 'item_id' = $1::text order by id desc limit 1) as history_reason
			from home_mark m where m.item_id = $1::uuid`,
			[target.id],
		);
		assert.deepEqual(saved, {
			disposition: "dropped",
			snoozed_until: null,
			drop_reason: "No longer relevant",
			changed_by_user_id: owner,
			history_reason: "No longer relevant",
		});
		assert.equal(
			(await command({ item_id: target.item_id, base_version }, "unsnooze"))[0],
			404,
		);
	}
	assert.match(
		String(await cardVersion(`notification:${blairTourId}`, blair)),
		/:0:inbox$/,
	);
});

test("tour feedback appears on Home and supports Done and Undo through door 24", async () => {
	const { deal, property, item_id } = await tourFixture(
		"Example Dental added 200 Example Street to the shortlist",
		"200 Example Street",
	);
	const readCard = async () => {
		const res = await request(
			alex,
			"home/inbox",
			{ method: "GET" },
			{ HOME_INBOX_READ_SCHEMA: "next" },
		);
		const body: { items: Record<string, unknown>[] } = await res.json();
		return body.items.find((item) => item.item_id === item_id);
	};
	const card = await readCard();
	assert.partialDeepStrictEqual(card, {
		item_id,
		kind: "tour_feedback",
		kind_label: "Tour feedback",
		open_url: `/deals?deal=${deal}&property=${property}`,
		property_id: property,
	});
	const [doneStatus, done] = await command(
		{ item_id, base_version: card?.base_version },
		"done",
	);
	assert.equal(doneStatus, 200, JSON.stringify(done));
	assert.match(String(done.base_version), /:0:done$/);
	assert.equal(await readCard(), undefined);
	assert.equal(
		(await command({ item_id, base_version: card?.base_version }, "done"))[0],
		409,
	);
	const [undoneStatus, undone] = await command(
		{ item_id, base_version: done.base_version },
		"undo_done",
	);
	assert.equal(undoneStatus, 200, JSON.stringify(undone));
	assert.match(String(undone.base_version), /:0:inbox$/);
	assert.equal((await readCard())?.base_version, undone.base_version);
});

async function failedReply(failure_reason: string, conversation?: string) {
	const [email, draft] = [randomUUID(), randomUUID()];
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into activity (id, kind, happened_at) values ('${email}', 'email', '2026-01-02T12:00:00Z');
		insert into email (activity_id, message_id, conversation_id, sender, subject, body)
			values ('${email}', '<${email}@example.test>', ${conversation ? `'${conversation}'` : "null"},
				'pat@example.test', 'Floor plan', 'Please send the plan.');
		insert into email_mailbox (activity_id, user_id) values ('${email}', '${owner}');
		insert into activity_about (activity_id, party_id) values ('${email}', '${owner}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
			values ('${draft}', '${email}', '${owner}', 'old_system', 'Re: Floor plan', 'Here it is.', 'Please send the plan.');
		select set_config('engine.job', '', true), set_config('engine.user_id', '${owner}', true);
		update reply_draft set status = 'approved', to_address = 'pat@example.test', cc_address = 'copy@example.test'
			where id = '${draft}';
		select set_config('engine.job', 'mail_capture', true);
		update reply_draft set status = 'failed', failure_reason = '${failure_reason}' where id = '${draft}';
		commit;`);
	const item_id = `reply_draft:${draft}`;
	const base_version = await cardVersion(item_id);
	assert.ok(base_version, failure_reason);
	return { item_id, base_version };
}

const dropReason = { reason: "  Answered by phone  " };

test("drops a reply that failed for good with a reason, and refuses one that may still go out", async () => {
	for (const reason of [
		"aborted_before_dispatch",
		"submission_recipients_invalid",
		"unconfirmed_after_30",
	]) {
		const draft = await failedReply(reason);
		const [status, refusal] = await command(draft, "drop", alex, dropReason);
		assert.equal(status, 422, reason);
		assert.partialDeepStrictEqual(refusal, {
			error: "invalid_field_value",
			fields: ["action"],
		});
		assert.equal(await cardVersion(draft.item_id), draft.base_version);
	}
	const draft = await failedReply("invalid_submission");
	assert.equal((await command(draft, "drop"))[0], 400);
	assert.deepEqual(await command(draft, "drop", alex, dropReason), [
		200,
		{ ok: true, item_id: draft.item_id },
	]);
	assert.equal(await cardVersion(draft.item_id), undefined);
	assert.equal((await command(draft, "unsnooze"))[0], 404);
	const link = await request(
		alex,
		`home/cards/${draft.item_id}`,
		{ method: "GET" },
		{ HOME_INBOX_READ_SCHEMA: "next" },
	);
	assert.deepEqual(await link.json(), {
		item_id: draft.item_id,
		state: "dropped",
		reason: "Answered by phone",
	});
	const {
		rows: [saved],
	} = await db.query(
		`select m.drop_reason, r.status from home_mark m join reply_draft r on r.id = m.reply_draft_id
			where 'reply_draft:' || r.id = $1`,
		[draft.item_id],
	);
	assert.deepEqual(saved, {
		drop_reason: "Answered by phone",
		status: "failed",
	});
});

test("dropping a failed reply keeps the conversation's older draft off Home", async () => {
	const [conversation, olderEmail, older] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into activity (id, kind, happened_at) values ('${olderEmail}', 'email', '2026-01-01T12:00:00Z');
		insert into email (activity_id, message_id, conversation_id, sender, subject, body)
			values ('${olderEmail}', '<${olderEmail}@example.test>', '${conversation}', 'pat@example.test', 'Floor plan', 'Any plan yet?');
		insert into email_mailbox (activity_id, user_id) values ('${olderEmail}', '${owner}');
		insert into activity_about (activity_id, party_id) values ('${olderEmail}', '${owner}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
			values ('${older}', '${olderEmail}', '${owner}', 'old_system', 'Re: Floor plan', 'Soon.', 'Any plan yet?');
		commit;`);
	const draft = await failedReply("invalid_submission", conversation);
	const olderItem = `reply_draft:${older}`;
	assert.equal(await cardVersion(olderItem), undefined);
	assert.equal((await command(draft, "drop", alex, dropReason))[0], 200);
	assert.equal(await cardVersion(draft.item_id), undefined);
	assert.equal(await cardVersion(olderItem), undefined);
});

test("the failed-reply drop migration gives an existing schema the same rule and can run twice", async (t) => {
	const old = copyTest();
	await old.setup();
	t.after(old.cleanup);
	const [email, failed, missing] = [randomUUID(), randomUUID(), randomUUID()];
	await old.db.query(`drop trigger home_mark_drops_failed_reply on home_mark;
		drop function home_mark_drops_failed_reply();
		alter table home_mark drop constraint home_mark_drop_kind, add constraint home_mark_drop_kind
			check (disposition is distinct from 'dropped' or item_kind in ('call_follow_up', 'home_update'));
		begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Alex Example');
		insert into app_user (id, slug) values ('${owner}', 'alex');
		insert into activity (id, kind, happened_at) values ('${email}', 'email', now());
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${email}', '<${email}@example.test>', 'pat@example.test', 'Floor plan', 'Please send the plan.');
		insert into activity_about (activity_id, party_id) values ('${email}', '${owner}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence) values
			('${failed}', '${email}', '${owner}', 'old_system', 'Re: Floor plan', 'Here it is.', 'Please send the plan.');
		set local engine.job = ''; set local engine.user_id = '${owner}';
		update reply_draft set status = 'approved', to_address = 'pat@example.test', cc_address = 'copy@example.test';
		set local engine.job = 'mail_capture';
		update reply_draft set status = 'failed', failure_reason = 'invalid_submission';
		commit;`);
	const migration = await readSchema("add-failed-reply-drop.sql");
	await old.db.query(migration);
	await old.db.query(migration);
	const drop = (draft: string) =>
		old.db.query(`begin; set local role engine; set local engine.user_id = '${owner}';
			insert into home_mark (user_id, reply_draft_id, disposition, drop_reason)
				values ('${owner}', '${draft}', 'dropped', 'Answered by phone');
			commit;`);
	await assert.rejects(drop(missing), {
		constraint: "home_mark_drops_failed_reply",
	});
	await old.db.query("rollback");
	await drop(failed);
	assert.equal(
		(await old.db.query("select from home_mark where disposition = 'dropped'"))
			.rowCount,
		1,
	);
});

test("cover refuses marks even if the step now belongs to the signed-in partner", async () => {
	const card = await fixture("next_action");
	const args = {
		idempotency_key: randomUUID(),
		item_id: card.item_id,
		base_version: card.base_version,
		action: "snooze",
		until,
	};
	const [foreign, answer] = await save(blair, path, args);
	assert.deepEqual([foreign, answer.error], [404, "home_item_not_found"]);
	const [covered, refused] = await save(alex, `${path}?cover=other`, args);
	assert.deepEqual([covered, refused.error], [403, "AUTHORIZATION_REFUSED"]);
	assert.deepEqual(await card.rows(), []);
	const { rows } = await db.query(
		"select 1 from save_receipt where idempotency_key = $1",
		[args.idempotency_key],
	);
	assert.deepEqual(rows, []);
	assert.equal((await save(alex, path, args))[0], 200);
});

test("both Home save routes refuse unknown query fields before saving", async () => {
	const { item_id, base_version } = await fixture("next_action");
	const key = randomUUID();
	const [mark] = await save(alex, `${path}?item=other`, {
		idempotency_key: key,
		item_id,
		base_version,
		action: "snooze",
		until,
	});
	assert.equal(mark, 400);
	const [ask] = await save(
		alex,
		`home/partner-asks/${randomUUID()}/read?item=other`,
		{ idempotency_key: key },
	);
	assert.equal(ask, 400);
});
