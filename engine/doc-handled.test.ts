import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, type TestContext, test } from "node:test";
import type { Transaction } from "kysely";
import pg from "pg";
import { readOntologyCatalog } from "../scripts/ontology-catalog.ts";
import {
	allRecordActs,
	handled,
	handledDays,
	handledToday,
	handledWeek,
} from "./doc-handled.ts";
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
		const [windows, sent] = await statements(t, async (tx) => {
			const rows = await handledDays(
				tx,
				day,
				[handledToday, { back: 1, days: 1 }, handledWeek],
				false,
				false,
			);
			return Promise.all(rows.map((row) => row.read()));
		});
		const [shown, earlier, week] = windows;
		assert.deepEqual(
			[shown, earlier],
			[(await feed(day))[1], (await feed(previous))[1]],
		);
		assert.partialDeepStrictEqual(week, {
			day,
			count: 3,
			items: [effects[2], effects[1], effects[0]],
		});
		assert.equal(sent.length, 1);
	}
	assert.deepEqual(await feed("2000-01-01"), [
		200,
		{ day: "2000-01-01", count: 0, items: [] },
	]);
	assert.equal((await feed("2026-02-29"))[0], 400);
	for (const query of ["view=updates&days=3", "days=7"])
		assert.equal(
			(await save(partner, `doc/handled?${query}`, {}, "GET"))[0],
			400,
			query,
		);
	assert.equal((await undo({ kind: "mail_link", change_id: 1 }))[0], 400);
});

test("the last week of updates names its first day and keeps each update's Undo", async () => {
	const { day, effect } = await filed();
	const dayAfter = (from: string, days: number) => {
		const date = new Date(`${from}T12:00:00Z`);
		date.setUTCDate(date.getUTCDate() + days);
		return date.toISOString().slice(0, 10);
	};
	const week = async (end: string) => {
		const [status, read] = await save(
			partner,
			`doc/handled?view=updates&days=7&day=${end}`,
			{},
			"GET",
		);
		assert.equal(status, 200);
		assert.ok(Array.isArray(read.items));
		const mine = read.items.find(
			(item) => JSON.stringify(item.effect) === JSON.stringify(effect),
		);
		return { read, mine };
	};
	const last = await week(dayAfter(day, 6));
	assert.equal(last.read.since, day);
	assert.partialDeepStrictEqual(last.mine, { effect, state: "applied" });
	assert.equal((await week(dayAfter(day, 7))).mine, undefined);
	assert.equal((await undo(effect))[0], 200);
});

test("an updates day reads its handled sources in one statement and its calls in one more", async (t) => {
	const [day, sent] = await statements(t, (tx) =>
		handled(tx, "2000-01-02", true, true, allRecordActs),
	);
	assert.deepEqual(day, {
		day: "2000-01-02",
		home_notes: [],
		count: 0,
		items: [],
	});
	assert.equal(sent.length, 2);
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

test("doc_work playbook completions appear in updates, support idempotent Undo with conflict protection, and stay off the legacy mail feed", async () => {
	const playbookDeal = randomUUID();
	const sourceMail = await deliver();
	await db
		.query(`
		begin;
		set local engine.job = 'old_system';
		insert into role (slug, label) values ('client', 'Client'), ('vendor', 'Vendor') on conflict do nothing;
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into phase (slug, label)
		select phase, phase from unnest(array['pending', 'research', 'site_selection', 'negotiation',
			'legal', 'due_diligence', 'closing', 'closed']) phase
		on conflict do nothing;
		insert into deal_kind (slug, label) values ('lease', 'Lease'), ('purchase', 'Purchase'),
			('other', 'Other'), ('build_to_suit', 'Build to suit')
		on conflict do nothing;
		insert into deal_reason (slug, label) values ('renewal', 'Renewal') on conflict do nothing;
		insert into practice_stage (slug, label) values ('starting', 'Starting'), ('established', 'Established')
		on conflict do nothing;
		select seed_knowledge_workflows();
		set local engine.job = '';
		set local engine.user_id = '${a}';
		update knowledge_revision set status = 'proposed' where item_id in (select id from workflow) and status = 'draft';
		update knowledge_revision set status = 'approved', effective_on = knowledge_business_day(), last_checked_on = knowledge_business_day() where item_id in (select id from workflow) and status = 'proposed';
		set local engine.user_id = '';
		set local engine.job = 'old_system';
		insert into deal (id, name, kind, owner_user_id) values ('${playbookDeal}', 'Example Playbook Deal', 'lease', '${a}');
		insert into activity_about (activity_id, deal_id) values ('${sourceMail}', '${playbookDeal}');
		commit;
	`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});
	const { rows: todos } = await db.query<{ todo_key: string }>(
		`with actor as materialized (select set_config('engine.user_id', $2, true))
		select todo_key from actor, workflow_steps_for_deal($1) limit 2`,
		[playbookDeal, a],
	);
	assert.ok(todos.length >= 2);
	const [undoTodo, conflictTodo] = todos.map((r) => r.todo_key);
	assert.ok(undoTodo && conflictTodo);

	const seedHandled = async (todoKey: string, summary: string) => {
		const eventId = randomUUID();
		const workId = randomUUID();
		const {
			rows: [row],
		} = await db.query<{ id: string; day: string }>(
			`with ev as (
				insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
				values ($1::uuid, 'playbook:' || $1::uuid::text, 'email_unanswered', $2::uuid, 'email', $3::uuid, '1')
				returning id
			), wk as (
				insert into doc_work (id, event_id, owner_user_id, lane, state, attempts, runner, claim_id, claim_until, run_ceiling_seconds, spend_ceiling_cents)
				select $4::uuid, ev.id, $2::uuid, 'background', 'working', 1, 'mac', uuidv7(), now() + interval '60 seconds', 1200, 25 from ev
				returning id
			), saved as materialized (
				select set_config('engine.job', 'doc_work', true), set_config('engine.user_id', '', true), clock_timestamp() as at
			), done as (
				select r.*, saved.at from saved,
					write_auto_deal_todo_result($5::uuid, $6, $7, 'Confirmed in client email.', saved.at) r
			), ins as (
				insert into doc_handled_playbook_step
					(doc_work_id, owner_user_id, deal_id, todo_key, completed_at, result_summary, result_detail, source_activity_id)
				select wk.id, $2::uuid, $5::uuid, $6, done.at, $7, 'Confirmed in client email.', $3::uuid
				from wk, done
				returning id, (handled_at at time zone 'America/Chicago')::date::text as day
			)
			select id, day from ins`,
			[eventId, a, sourceMail, workId, playbookDeal, todoKey, summary],
		);
		assert.ok(row);
		return {
			day: row.day,
			effect: { kind: "playbook_step" as const, id: row.id },
		};
	};

	const first = await seedHandled(undoTodo, "Confirmed first step done");
	const second = await seedHandled(conflictTodo, "Confirmed second step done");

	// Legacy GET /handled (without view=updates) omits playbook_step items.
	const [legacyStatus, legacyBody] = await save(
		partner,
		`doc/handled?day=${first.day}`,
		{},
		"GET",
	);
	assert.equal(legacyStatus, 200);
	assert.ok(Array.isArray(legacyBody.items));
	assert.equal(
		legacyBody.items.some(
			(item: { effect?: { kind?: string } }) =>
				item.effect?.kind === "playbook_step",
		),
		false,
	);

	// GET /handled?view=updates includes playbook_step items for the owner only.
	const [updatesStatus, updatesBody] = await save(
		partner,
		`doc/handled?view=updates&day=${first.day}`,
		{},
		"GET",
	);
	assert.equal(updatesStatus, 200);
	assert.ok(Array.isArray(updatesBody.items));
	const found = updatesBody.items.find(
		(item: { effect?: { kind?: string; id?: string } }) =>
			item.effect?.kind === "playbook_step" &&
			item.effect.id === first.effect.id,
	);
	assert.partialDeepStrictEqual(found, {
		effect: first.effect,
		state: "applied",
		subject: "Confirmed first step done",
		todo_key: undoTodo,
		result_summary: "Confirmed first step done",
		reason: "playbook_step",
		destination: { deal_id: playbookDeal, name: "Example Playbook Deal" },
		source: {
			activity_id: sourceMail,
			href: `/doc-chats?email=${sourceMail}`,
		},
	});

	// Another partner cannot see or undo it.
	const [, otherView] = await save(
		other,
		`doc/handled?view=updates&day=${first.day}`,
		{},
		"GET",
	);
	assert.ok(Array.isArray(otherView.items));
	assert.equal(
		otherView.items.some(
			(item: { effect?: { id?: string } }) =>
				item.effect?.id === first.effect.id,
		),
		false,
	);
	assert.equal((await undo(first.effect, randomUUID(), other))[0], 404);

	// Concurrent Undo calls succeed cleanly, clear deal_todo_progress, and record a learning signal once.
	const key = randomUUID();
	for (const response of await Promise.all([
		undo(first.effect, key),
		undo(first.effect),
	])) {
		assert.deepEqual(response, [
			200,
			{ effect: first.effect, state: "undone" },
		]);
	}
	assert.deepEqual(await undo(first.effect, key), [
		200,
		{ effect: first.effect, state: "undone", replayed: true },
	]);
	assert.deepEqual(
		(
			await db.query(
				"select completed_at, result_summary, result_detail from deal_todo_progress where deal_id = $1 and todo_key = $2",
				[playbookDeal, undoTodo],
			)
		).rows,
		[{ completed_at: null, result_summary: null, result_detail: null }],
	);
	assert.deepEqual(
		(
			await db.query(
				"select signal from doc_preference_signal where source_action_id = $1",
				[`undo_playbook_step/${first.effect.id}`],
			)
		).rows,
		[{ signal: "undo_playbook_step" }],
	);

	// Modifying the step after Doc marked it makes Undo refuse with 409 version_conflict.
	await db.query(`
		begin;
		set local engine.user_id = '${a}';
		select write_deal_todo_result('${playbookDeal}', '${conflictTodo}', 'Partner edited summary', 'Partner edited detail');
		commit;
	`);
	assert.partialDeepStrictEqual(await undo(second.effect), [
		409,
		{ error: "version_conflict" },
	]);
	const [, afterConflict] = await save(
		partner,
		`doc/handled?view=updates&day=${second.day}`,
		{},
		"GET",
	);
	assert.ok(Array.isArray(afterConflict.items));
	assert.partialDeepStrictEqual(
		afterConflict.items.find(
			(item: { effect?: { id?: string } }) =>
				item.effect?.id === second.effect.id,
		),
		{ effect: second.effect, state: "changed" },
	);
	assert.equal(
		(
			await db.query(
				"select result_summary from deal_todo_progress where deal_id = $1 and todo_key = $2",
				[playbookDeal, conflictTodo],
			)
		).rows[0]?.result_summary,
		"Partner edited summary",
	);
});

test("add-doc-acts-playbook.sql replays cleanly twice with zero drift vs schema/next.sql", async (t) => {
	const legacy = copyTest();
	await legacy.setup();
	t.after(legacy.cleanup);
	await legacy.db.query("set search_path = pg_catalog");
	const describe = async () => ({
		catalog: (await readOntologyCatalog(legacy.db)).filter(
			({ object }) =>
				object.startsWith("next.doc_handled_playbook_step") ||
				object === "next.proposal" ||
				object === "next.doc_preference_signal",
		),
		indexes: (
			await legacy.db.query(
				"select indexdef from pg_indexes where schemaname = 'next' and tablename = 'doc_handled_playbook_step' order by indexname",
			)
		).rows,
		functions: (
			await legacy.db.query(
				`select proname, prosecdef, proconfig, pg_get_functiondef(p.oid) as definition,
					has_function_privilege('public', p.oid, 'execute') as pub_exec,
					has_function_privilege('engine', p.oid, 'execute') as engine_exec,
					has_function_privilege('engine_reader', p.oid, 'execute') as reader_exec
				from pg_proc p join pg_namespace n on n.oid = p.pronamespace
				where n.nspname = 'next' and proname in (
					'complete_next_step', 'tick_workflow_step_progress',
					'write_auto_deal_todo_result', 'undo_doc_handled_playbook_step'
				)
				order by proname, p.oid::regprocedure::text`,
			)
		).rows,
	});
	const fresh = await describe();
	await legacy.db.query(`
		drop table next.doc_handled_playbook_step;
		drop function next.tick_workflow_step_progress(uuid);
		drop function next.undo_doc_handled_playbook_step(uuid);
	`);
	const migration = await readSchema("add-doc-acts-playbook.sql");
	await legacy.db.query(migration);
	await legacy.db.query(migration);
	await legacy.db.query(await readSchema("add-doc-acts-deal-facts.sql"));
	await legacy.db.query(await readSchema("add-doc-acts-deal-contacts.sql"));
	assert.deepEqual(await describe(), fresh);
});

test("doc_work deal facts appear in updates, undo once, and refuse Undo after a partner edit", async () => {
	const factDeal = randomUUID();
	const market = randomUUID();
	const sourceMail = await deliver();
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into deal_kind (slug, label) values ('lease', 'Lease') on conflict do nothing;
		insert into deal_reason (slug, label) values ('relocation', 'Relocation') on conflict do nothing;
		insert into market (id, name) values ('${market}', 'Example Market');
		insert into market_city (market_id, city) values ('${market}', 'Example Town');
		insert into deal (id, name, owner_user_id) values ('${factDeal}', 'Example Fact Deal', '${a}');
		insert into activity_about (activity_id, deal_id) values ('${sourceMail}', '${factDeal}');
		commit;
	`);
	const fill = async (field: string, value: string) => {
		const work = randomUUID();
		await db.query("begin");
		try {
			await db.query(
				`with event as (
					insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
					values (gen_random_uuid(), 'fact:' || $1::text, 'email_unanswered', $2::uuid, 'email', $3::uuid, '1')
					returning id
				)
				insert into doc_work (id, event_id, owner_user_id, lane, state, attempts, runner, claim_id, claim_until,
					run_ceiling_seconds, spend_ceiling_cents)
				select $1::uuid, id, $2::uuid, 'background', 'working', 1, 'mac', uuidv7(), now() + interval '60 seconds', 1200, 25
				from event`,
				[work, a, sourceMail],
			);
			await db.query(
				"select set_config('engine.job', 'doc_work', true), set_config('engine.user_id', '', true)",
			);
			const {
				rows: [handled],
			} = await db.query<{ id: string; day: string }>(
				`insert into doc_handled_deal_fact
					(doc_work_id, owner_user_id, deal_id, field_name, filled_value, display_value, evidence_summary, source_activity_id)
				select $1::uuid, $2::uuid, $3::uuid, $4, w.filled_value, w.display_value, 'Stated in the client email.', $6::uuid
				from write_auto_deal_fact($3::uuid, $4, $5) w
				where w.status = 'saved'
				returning id, (handled_at at time zone 'America/Chicago')::date::text as day`,
				[work, a, factDeal, field, value, sourceMail],
			);
			await db.query("commit");
			assert.ok(handled);
			return {
				day: handled.day,
				effect: { kind: "deal_fact", id: handled.id },
			};
		} catch (error) {
			await db.query("rollback");
			throw error;
		}
	};
	const kind = await fill("kind", "lease");
	const reason = await fill("reason", "relocation");
	const place = await fill("market_id", market);
	const amount = await fill("closed_value", "1250000");
	const read = async (query: string, caller = partner) => {
		const [status, body] = await save(
			caller,
			`doc/handled?view=updates&day=${kind.day}${query}`,
			{},
			"GET",
		);
		assert.equal(status, 200);
		return body as {
			count: number;
			items: { effect: { kind: string; id?: string } }[];
		};
	};
	const updates = async (caller = partner) =>
		(await read("&deal_facts=1", caller)).items.filter(
			({ effect }) => effect.kind === "deal_fact",
		);
	const itemOf = async (id: string) =>
		(await updates()).find(({ effect }) => effect.id === id);
	const source = {
		activity_id: sourceMail,
		href: `/doc-chats?email=${sourceMail}`,
	};
	const destination = { deal_id: factDeal, name: "Example Fact Deal" };
	assert.partialDeepStrictEqual(
		await Promise.all(
			[kind, reason, place, amount].map(({ effect }) => itemOf(effect.id)),
		),
		[
			{
				effect: kind.effect,
				state: "applied",
				subject: "Set deal kind to Lease",
				field_name: "kind",
				display_value: "Lease",
			},
			{
				effect: reason.effect,
				state: "applied",
				subject: "Set deal reason to Relocation",
			},
			{
				effect: place.effect,
				state: "applied",
				subject: "Set market to Example Market",
			},
			{
				effect: amount.effect,
				state: "applied",
				subject: "Set closed value to $1,250,000",
				evidence_summary: "Stated in the client email.",
				reason: "deal_fact",
				destination,
				source,
			},
		],
	);
	// App tabs before #3868 cannot key deal fact rows, so they see and count none.
	const [earlierApp, current] = [await read(""), await read("&deal_facts=1")];
	assert.equal(
		earlierApp.items.some(({ effect }) => effect.kind === "deal_fact"),
		false,
	);
	assert.equal(current.count, earlierApp.count + 4);
	assert.partialDeepStrictEqual(
		await save(
			partner,
			`doc/handled?view=updates&day=${kind.day}&deal_facts=yes`,
			{},
			"GET",
		),
		[400, { error: "invalid_field_value", fields: ["deal_facts"] }],
	);
	const [, legacyFeed] = await feed(kind.day);
	assert.equal(
		(legacyFeed.items as { effect: { kind: string } }[]).some(
			({ effect }) => effect.kind === "deal_fact",
		),
		false,
	);
	assert.deepEqual(await updates(other), []);
	assert.equal((await undo(kind.effect, randomUUID(), other))[0], 404);

	const key = randomUUID();
	for (const response of await Promise.all([
		undo(kind.effect, key),
		undo(kind.effect),
	]))
		assert.deepEqual(response, [200, { effect: kind.effect, state: "undone" }]);
	assert.deepEqual(await undo(kind.effect, key), [
		200,
		{ effect: kind.effect, state: "undone", replayed: true },
	]);
	const dealRow = async () =>
		(
			await db.query(
				"select kind, reason, market_id, closed_value::text, changed_by_user_id from deal where id = $1",
				[factDeal],
			)
		).rows[0];
	assert.deepEqual(await dealRow(), {
		kind: null,
		reason: "relocation",
		market_id: market,
		closed_value: "1250000.00",
		changed_by_user_id: a,
	});
	assert.deepEqual(
		(
			await db.query(
				"select undone_by_user_id from doc_handled_deal_fact where id = $1 and undone_at is not null",
				[kind.effect.id],
			)
		).rows,
		[{ undone_by_user_id: a }],
	);
	assert.deepEqual(
		(
			await db.query(
				"select signal from doc_preference_signal where source_action_id = $1",
				[`undo_deal_fact/${kind.effect.id}`],
			)
		).rows,
		[{ signal: "undo_deal_fact" }],
	);
	assert.partialDeepStrictEqual(await itemOf(kind.effect.id), {
		state: "undone",
	});

	// A partner's later edit wins, even one that puts back the value Doc filled,
	// and a target town chosen in Doc's market keeps that market.
	await db.query(`
		begin;
		set local engine.user_id = '${a}';
		update deal set market_city = 'Example Town' where id = '${factDeal}';
		update deal set closed_value = 900000 where id = '${factDeal}';
		update deal set closed_value = 1250000 where id = '${factDeal}';
		commit;
	`);
	for (const changed of [place, amount]) {
		assert.partialDeepStrictEqual(await itemOf(changed.effect.id), {
			state: "changed",
		});
		assert.partialDeepStrictEqual(await undo(changed.effect), [
			409,
			{ error: "version_conflict" },
		]);
	}
	assert.partialDeepStrictEqual(await dealRow(), {
		market_id: market,
		closed_value: "1250000.00",
	});
	// Clearing that town later still keeps the market the partner worked in.
	await db.query(`
		begin;
		set local engine.user_id = '${a}';
		update deal set market_city = null where id = '${factDeal}';
		commit;
	`);
	assert.partialDeepStrictEqual(await itemOf(place.effect.id), {
		state: "changed",
	});
	assert.partialDeepStrictEqual(await undo(place.effect), [
		409,
		{ error: "version_conflict" },
	]);
	assert.partialDeepStrictEqual(await dealRow(), { market_id: market });
	assert.partialDeepStrictEqual(await itemOf(reason.effect.id), {
		state: "applied",
	});
});

test("write_auto_deal_fact never overwrites a value already on the deal", async () => {
	const kept = randomUUID();
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into deal_kind (slug, label) values ('lease', 'Lease'), ('purchase', 'Purchase') on conflict do nothing;
		insert into deal (id, name, kind, closed_value, owner_user_id) values ('${kept}', 'Example Kept Deal', 'purchase', 500000, '${a}');
		commit;
	`);
	await db.query("begin");
	try {
		await db.query(
			"select set_config('engine.job', 'doc_work', true), set_config('engine.user_id', '', true)",
		);
		assert.deepEqual(
			(
				await db.query(
					`select w.* from write_auto_deal_fact($1, 'kind', 'lease') w
					union all select w.* from write_auto_deal_fact($1, 'closed_value', '750000') w`,
					[kept],
				)
			).rows,
			Array(2).fill({
				status: "preserved",
				filled_value: null,
				display_value: null,
			}),
		);
	} finally {
		await db.query("rollback");
	}
	assert.deepEqual(
		(
			await db.query(
				"select kind, closed_value::text from deal where id = $1",
				[kept],
			)
		).rows,
		[{ kind: "purchase", closed_value: "500000.00" }],
	);
});

test("add-doc-acts-deal-facts.sql replays cleanly twice with zero drift vs schema/next.sql", async (t) => {
	const legacy = copyTest();
	await legacy.setup();
	t.after(legacy.cleanup);
	await legacy.db.query("set search_path = pg_catalog");
	const describe = async () => ({
		catalog: (await readOntologyCatalog(legacy.db)).filter(
			({ object }) =>
				object.startsWith("next.doc_handled_deal_fact") ||
				object === "next.doc_preference_signal",
		),
		indexes: (
			await legacy.db.query(
				"select indexdef from pg_indexes where schemaname = 'next' and tablename = 'doc_handled_deal_fact' order by indexname",
			)
		).rows,
		functions: (
			await legacy.db.query(
				`select proname, prosecdef, proconfig, pg_get_functiondef(p.oid) as definition,
					has_function_privilege('public', p.oid, 'execute') as pub_exec,
					has_function_privilege('engine', p.oid, 'execute') as engine_exec,
					has_function_privilege('engine_reader', p.oid, 'execute') as reader_exec
				from pg_proc p join pg_namespace n on n.oid = p.pronamespace
				where n.nspname = 'next' and proname in (
					'doc_handled_deal_fact_state', 'write_auto_deal_fact', 'undo_doc_handled_deal_fact'
				)
				order by proname`,
			)
		).rows,
	});
	const fresh = await describe();
	assert.equal(fresh.functions.length, 3);
	await legacy.db.query(`
		drop function next.doc_handled_deal_fact_state(next.doc_handled_deal_fact),
			next.write_auto_deal_fact(uuid, text, text), next.undo_doc_handled_deal_fact(uuid);
		drop table next.doc_handled_deal_fact;
	`);
	await legacy.db.query(await readSchema("add-doc-acts-playbook.sql"));
	const migration = await readSchema("add-doc-acts-deal-facts.sql");
	await legacy.db.query(migration);
	await legacy.db.query(migration);
	await legacy.db.query(await readSchema("add-doc-acts-deal-contacts.sql"));
	assert.deepEqual(await describe(), fresh);
});
