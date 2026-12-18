import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, type TestContext, test } from "node:test";
import type { Transaction } from "kysely";
import pg from "pg";
import { readOntologyCatalog } from "../scripts/ontology-catalog.ts";
import { handled, handledDays } from "./doc-handled.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import type { DB } from "./next-database.d.ts";
import { copyTest, readSchema } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, save, writerUrl } = doorTest();
const a = randomUUID();
const b = randomUUID();
const deal = randomUUID();
const contact = randomUUID();
const partner = { user: "first" };
const other = { user: "second" };
const capture = { job: "mail_capture", for_user: partner.user };
const subject = "Request for a tour";
const body = "Is a tour possible?";
before(async () => {
	await setup();
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${a}', 'person', 'First Partner'), ('${b}', 'person', 'Second Partner'), ('${contact}', 'person', 'Example Contact');
		insert into app_user (id, slug, is_account_partner) values ('${a}', 'first', true), ('${b}', 'second', true);
		insert into party_email (party_id, address, label) values
			('${a}', 'first@example.test', 'work'),
			('${contact}', 'visitor@example.test', 'work'), ('${b}', 'partner@example.test', 'work');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${b}');
		alter sequence change_id_seq restart with 9007199254740993;
		commit;
	`);
});
after(cleanup);

async function deliver(about: object[] = [], sender = "visitor@example.test") {
	const [status, result] = await save(capture, "activities", {
		idempotency_key: randomUUID(),
		kind: "email",
		happened_at: "2026-05-01T12:00:00Z",
		about,
		email: {
			message_id: randomUUID(),
			sender,
			recipients: [{ address: "first@example.test", kind: "to" }],
			subject,
			body,
			authored: body,
			history: "",
		},
	});
	assert.equal(status, 201);
	assert.ok(typeof result.activity_id === "string");
	return result.activity_id;
}
const file = (
	id: string,
	caller: { user: string } | typeof capture = capture,
) =>
	save(caller, `activities/${id}/about`, {
		idempotency_key: randomUUID(),
		about: [{ deal_id: deal }],
	});
async function filed() {
	const id = await deliver();
	assert.equal((await file(id))[0], 200);
	const {
		rows: [row],
	} = await db.query<{ change_id: string; day: string }>(
		`select c.id::text change_id, (c.changed_at at time zone 'America/Chicago')::date::text as day
		from change c where table_name = 'activity_about' and action = 'insert'
			and new_value->>'activity_id' = $1 and new_value->>'deal_id' = $2`,
		[id, deal],
	);
	assert.ok(row);
	return {
		id,
		day: row.day,
		effect: { kind: "mail_link", change_id: row.change_id },
	};
}
const feed = (day: string, caller = partner) =>
	save(caller, `doc/handled?day=${day}`, {}, "GET");
async function statements<T>(
	t: TestContext,
	read: (tx: Transaction<DB>) => Promise<T>,
): Promise<[T, string[]]> {
	const sent: string[] = [];
	let counting = false;
	const query = pg.Client.prototype.query;
	const spy = t.mock.method(
		pg.Client.prototype,
		"query",
		function (this: pg.Client, ...args: unknown[]) {
			if (counting) sent.push(String(args[0]));
			return Reflect.apply(query, this, args);
		},
	);
	try {
		const result = await docLinkOwnerTransaction(writerUrl, a, async (tx) => {
			counting = true;
			try {
				return await read(tx);
			} finally {
				counting = false;
			}
		});
		return [result, sent];
	} finally {
		spy.mock.restore();
	}
}
const undo = (effect: object, key: string = randomUUID(), caller = partner) =>
	save(caller, "doc/handled/undo", { effect, idempotency_key: key });

test("Studio records only newly inserted inbound deal links", async () => {
	const explicit = await deliver([{ deal_id: deal }]);
	const manual = await deliver();
	assert.equal((await file(manual, partner))[0], 200);
	const sent = await deliver([{ party_id: contact }], "partner@example.test");
	for (const id of [explicit, manual, sent])
		assert.equal((await file(id))[0], 200);
	const { id } = await filed();
	assert.equal((await file(id))[0], 200);
	const result = await db.query(
		"select activity_id,reason from doc_handled_mail where activity_id=any($1::uuid[])",
		[[id, explicit, manual, sent]],
	);
	assert.deepEqual(result.rows, [{ activity_id: id, reason: "studio" }]);
});

test("capture cannot claim an insert from an earlier transaction", async () => {
	const id = await deliver([{ deal_id: deal }]);
	await db.query(
		`begin; set local role engine; set local engine.job = 'mail_capture'; set local engine.user_id = '${a}'`,
	);
	try {
		await assert.rejects(
			db.query(
				`
			insert into doc_handled_mail (change_id, owner_user_id, activity_id, reason)
			select id, changed_for_user_id, (new_value->>'activity_id')::uuid, 'studio'
			from change where table_name = 'activity_about' and action = 'insert'
				and new_value->>'activity_id' = $1 and new_value->>'deal_id' = $2`,
				[id, deal],
			),
			{ code: "42501" },
		);
	} finally {
		await db.query("rollback");
	}
});

test("only the mailbox owner can read the effect, including through direct SQL", async () => {
	const { id, day, effect } = await filed();
	await db.query(`begin; set local engine.job='mail_capture'; set local engine.user_id='${b}';
		insert into email_mailbox (activity_id, user_id) values ('${id}','${b}'); commit`);
	assert.deepEqual(await feed(day, other), [200, { day, count: 0, items: [] }]);
	assert.equal((await undo(effect, randomUUID(), other))[0], 404);
	await db.query("begin; set local role engine");
	try {
		for (const owner of [a, b]) {
			await db.query("select set_config('engine.user_id',$1,true)", [owner]);
			assert.equal(
				(
					await db.query("select from doc_handled_mail where activity_id=$1", [
						id,
					])
				).rowCount,
				owner === a ? 1 : 0,
			);
		}
	} finally {
		await db.query("rollback");
	}
	await db.query(
		`begin; set local engine.user_id='${a}'; delete from email_mailbox where activity_id='${id}' and user_id='${a}'; commit`,
	);
	assert.equal((await undo(effect))[0], 404);
	assert.equal(
		(await db.query("select from doc_handled_mail where activity_id=$1", [id]))
			.rowCount,
		0,
	);
});

test("two tabs undo the same filing once, and only an identical request replays", async () => {
	const { id, day, effect } = await filed();
	const doc = randomUUID();
	await db.query(`begin; set local engine.job = 'mail_capture';
		insert into document (id, name, r2_key) values ('${doc}', 'Example plan', 'example/plan');
		insert into email_document (email_activity_id, document_id) values ('${id}', '${doc}');
		commit`);
	assert.ok(BigInt(effect.change_id) > BigInt(Number.MAX_SAFE_INTEGER));
	const [status, today] = await save(partner, "doc/handled", {}, "GET");
	assert.equal(status, 200);
	assert.equal(today.day, day);
	const [loaded, view] = await feed(day);
	assert.equal(loaded, 200);
	assert.ok(Array.isArray(view.items));
	assert.partialDeepStrictEqual(view.items[0], {
		effect,
		state: "applied",
		subject,
		reason: "studio",
		destination: { deal_id: deal, name: "Example Deal" },
		source: { activity_id: id, href: `/doc-chats?email=${id}` },
	});
	const key = randomUUID();
	for (const response of await Promise.all([undo(effect, key), undo(effect)]))
		assert.deepEqual(response, [200, { effect, state: "undone" }]);
	assert.deepEqual(
		(
			await db.query(
				"select signal from doc_preference_signal where source_action_id=$1",
				[`undo_mail_link/${effect.change_id}`],
			)
		).rows,
		[{ signal: "undo_mail_link" }],
	);
	assert.deepEqual(await undo(effect, key), [
		200,
		{ effect, state: "undone", replayed: true },
	]);
	assert.partialDeepStrictEqual(
		await undo({ ...effect, change_id: "1" }, key),
		[409, { error: "key_reuse" }],
	);
	assert.partialDeepStrictEqual(
		await undo({ kind: "vendor_facts", source_activity_id: id }, key),
		[409, { error: "key_reuse" }],
	);
	for (const invalid of [
		{
			kind: "vendor_facts",
			source_activity_id: id,
			change_id: effect.change_id,
		},
		{ kind: "call_effect", source_session_id: id, effect_key: "bad key" },
		{ kind: "call_effect", source_session_id: "missing", effect_key: "note" },
	]) {
		assert.partialDeepStrictEqual(await undo(invalid), [
			400,
			{ error: "invalid_field_value", fields: ["effect"] },
		]);
	}
	const [, afterUndo] = await feed(day);
	assert.equal(afterUndo.count, Number(view.count) - 1);
	assert.ok(Array.isArray(afterUndo.items));
	assert.partialDeepStrictEqual(afterUndo.items[0], {
		effect,
		state: "undone",
	});
	assert.deepEqual(
		(
			await db.query(
				`select changed_by_user_id,changed_by_job from change where action='delete' and table_name='activity_about' and old_value->>'activity_id'=$1`,
				[id],
			)
		).rows,
		[{ changed_by_user_id: a, changed_by_job: null }],
	);
	assert.equal(
		(
			await db.query(
				`select from email e join email_mailbox m using (activity_id)
					join activity_about l using (activity_id) join email_document d on d.email_activity_id = e.activity_id
					where e.activity_id = $1 and m.user_id = $2 and l.party_id = $3 and d.document_id = $4 and e.subject = $5`,
				[id, a, contact, doc, subject],
			)
		).rowCount,
		1,
	);
});

test("Undo preserves the deal link needed to accept a pending typed mail step", async () => {
	const { id, day, effect } = await filed();
	const proposal = randomUUID();
	await db.query(`begin; set local engine.job = 'mail_capture'; set local engine.user_id = '${a}';
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job,
			deal_id, what, owner_party_id, mail_event)
		values ('${proposal}', 'next_step', '${id}', 'email', '${body}', 'mail_capture',
			'${deal}', 'Arrange a tour', '${a}', 'inbound_request');
		commit`);
	const view = await feed(day);
	const result = await undo(effect);
	const link = await db.query(
		"select from activity_about where activity_id=$1 and deal_id=$2",
		[id, deal],
	);
	const decision = await save(partner, `proposals/${proposal}/decision`, {
		idempotency_key: randomUUID(),
		decision: "accept",
	});
	assert.partialDeepStrictEqual(
		{ view, result, links: link.rowCount, decision },
		{
			view: [200, { items: [{ effect, state: "changed" }] }],
			result: [409, { error: "version_conflict" }],
			links: 1,
			decision: [200],
		},
	);
});

const laterChanges = {
	"manual replacement": (id: string) => `
		delete from activity_about where activity_id = '${id}' and deal_id = '${deal}';
		insert into activity_about (activity_id, deal_id) values ('${id}', '${deal}')`,
	"replacement with the original stamp and timestamp": (id: string) => `
		set local engine.job = 'mail_capture';
		with removed as (
			delete from activity_about where activity_id = '${id}' and deal_id = '${deal}' returning *
		) insert into activity_about (activity_id, deal_id, created_at)
			select activity_id, deal_id, created_at from removed`,
	"filing decision": (id: string) => `
		set local engine.job = 'mail_capture';
		insert into proposal (kind, activity_id, activity_kind, evidence, proposed_by_job)
			values ('possible_new_deal', '${id}', 'email', 'Is a tour possible?', 'mail_capture');
		set local engine.job = '';
		update proposal set status = 'dismissed', dismiss_reason = 'Reviewed elsewhere' where activity_id = '${id}'`,
	"dependent offer": (id: string) => `
		insert into deal_mail_change (deal_id, activity_id, kind, evidence, report, report_hash, decision)
			values ('${deal}', '${id}', 'offer', 'Is a tour possible?', '{}', '${"a".repeat(64)}', 'pending')`,
	"mismatch with the original timestamp": (id: string) => `
		alter table activity_about disable trigger user;
		update activity_about set created_at = created_at + interval '1 second'
		where activity_id = '${id}' and deal_id = '${deal}';
		alter table activity_about enable trigger user`,
};

for (const [change, action] of Object.entries(laterChanges)) {
	test(`Undo preserves a later ${change}`, async () => {
		const { id, day, effect } = await filed();
		await db
			.query(`begin; set local engine.user_id='${a}'; ${action(id)}; commit`)
			.catch(async (error: unknown) => {
				await db.query("rollback");
				throw error;
			});
		assert.partialDeepStrictEqual(await undo(effect), [
			409,
			{ error: "version_conflict" },
		]);
		const [, view] = await feed(day);
		assert.ok(Array.isArray(view.items));
		assert.partialDeepStrictEqual(view.items[0], { effect, state: "changed" });
		assert.equal(
			(
				await db.query(
					"select from activity_about where activity_id=$1 and deal_id=$2",
					[id, deal],
				)
			).rowCount,
			1,
		);
	});
}

test("a job deletion cannot confirm a second Undo", async () => {
	const { id, effect } = await filed();
	await db.query(`begin; set local engine.job = 'mail_capture';
		delete from activity_about where activity_id = '${id}' and deal_id = '${deal}'; commit`);
	assert.partialDeepStrictEqual(await undo(effect), [
		409,
		{ error: "version_conflict" },
	]);
});

test("Central calendar days include both ends of the spring and fall clock changes", async (t) => {
	for (const [previous, day, start, end] of [
		["2020-03-07", "2020-03-08", "2020-03-08T06:00Z", "2020-03-09T05:00Z"],
		["2020-10-31", "2020-11-01", "2020-11-01T05:00Z", "2020-11-02T06:00Z"],
	] as const) {
		const effects = [];
		for (const time of [
			Date.parse(start) - 1,
			Date.parse(start),
			Date.parse(end) - 1,
			Date.parse(end),
		]) {
			const { effect } = await filed();
			await db.query("update change set changed_at=$1 where id=$2", [
				new Date(time),
				effect.change_id,
			]);
			effects.push({ effect, time: new Date(time).toISOString() });
		}
		assert.partialDeepStrictEqual(await feed(previous), [
			200,
			{ count: 1, items: [effects[0]] },
		]);
		assert.partialDeepStrictEqual(await feed(day), [
			200,
			{ day, count: 2, items: [effects[2], effects[1]] },
		]);
		const [both, sent] = await statements(t, async (tx) => {
			const [shown, earlier] = await handledDays(tx, day, 2, false, false);
			return [await shown?.read(), await earlier?.read()];
		});
		assert.deepEqual(both, [(await feed(day))[1], (await feed(previous))[1]]);
		assert.equal(sent.length, 1);
	}
	assert.deepEqual(await feed("2000-01-01"), [
		200,
		{ day: "2000-01-01", count: 0, items: [] },
	]);
	assert.equal((await feed("2026-02-29"))[0], 400);
	assert.equal((await undo({ kind: "mail_link", change_id: 1 }))[0], 400);
});

test("an updates day reads every handled source in one statement", async (t) => {
	const [day, sent] = await statements(t, (tx) =>
		handled(tx, "2000-01-02", true, true),
	);
	assert.deepEqual(day, {
		day: "2000-01-02",
		home_notes: [],
		count: 0,
		items: [],
	});
	assert.equal(sent.length, 1);
});

test("a failed read does not look like an empty day", async () => {
	await db.query("alter table doc_handled_mail rename to unavailable_mail");
	try {
		assert.partialDeepStrictEqual(await feed("2020-03-08"), [
			503,
			{ error: "database_unavailable" },
		]);
	} finally {
		await db.query("alter table unavailable_mail rename to doc_handled_mail");
	}
});

test("the migration replays with the fresh table, policies, grants and indexes", async (t) => {
	const legacy = copyTest();
	await legacy.setup();
	t.after(legacy.cleanup);
	await legacy.db.query("set search_path=pg_catalog");
	const describe = async () => ({
		catalog: (await readOntologyCatalog(legacy.db)).filter(({ object }) =>
			object.startsWith("next.doc_handled_mail"),
		),
		indexes: (
			await legacy.db.query(
				"select indexdef from pg_indexes where schemaname='next' and tablename='doc_handled_mail' order by indexname",
			)
		).rows,
	});
	const fresh = await describe();
	await legacy.db.query("drop table next.doc_handled_mail");
	const migration = await readSchema("add-doc-handled-mail.sql");
	await legacy.db.query(migration);
	await legacy.db.query(migration);
	assert.deepEqual(await describe(), fresh);
});

test("a late filing records one owner effect and Undo blocks another filing", async () => {
	const source = await deliver();
	await db.query(`begin; set local engine.job='mail_capture'; set local engine.user_id='${a}';
		insert into proposal(kind,activity_kind,activity_id,proposed_by_job,evidence,deal_id)
			values ('file_to_deal','email','${source}','mail_capture','Is a tour possible?','${deal}');
		set local engine.job='old_system';
		update deal set name='${subject}' where id='${deal}'; commit`);
	const run = () =>
		save(capture, "router-queue/recheck-filings", {
			idempotency_key: randomUUID(),
		});
	const [status, result] = await run();
	assert.equal(status, 200, JSON.stringify(result));
	assert.equal(result.filed, 1);
	const { rows } = await db.query(
		"select change_id::text,reason,owner_user_id from doc_handled_mail where activity_id=$1",
		[source],
	);
	assert.equal(rows.length, 1);
	assert.equal(rows[0].owner_user_id, a);
	assert.equal(rows[0].reason, "studio");
	assert.equal(
		(await undo({ kind: "mail_link", change_id: rows[0].change_id }))[0],
		200,
	);
	assert.equal((await run())[1].filed, 0);
	await file(source);
	assert.equal(
		(
			await db.query(
				"select from activity_about where activity_id=$1 and deal_id=$2",
				[source, deal],
			)
		).rowCount,
		0,
	);
});
