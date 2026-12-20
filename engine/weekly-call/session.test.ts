import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import type { NextSaveEnv } from "../next-door.ts";
import { copyTest } from "../test-copy.ts";
import { weeklyCallAccess, weeklyCalls } from "./session.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const joe = id(1);
const dell = id(2);
const casey = id(3);
const client = id(4);
const clinic = id(11);
const dental = id(12);
const input = id(21);
const update = id(22);
const turn = id(23);
const chat = id(24);
const weekday = "2026-12-16T18:00:00.000Z";

type Answer = {
	status: number;
	body: Record<string, unknown>;
	cache: string | null;
};

async function callFixture(t: TestContext, now = weekday) {
	t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
	const database = copyTest();
	t.after(database.cleanup);
	await database.setup();
	await database.db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into role values ('client', 'Client');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into phase (slug, label) values ('research', 'Research');
		insert into party (id, kind, name) values ('${joe}', 'person', 'Example Partner One'),
			('${dell}', 'person', 'Example Partner Two'), ('${casey}', 'person', 'Example Assistant'),
			('${client}', 'company', 'Example Client');
		update party set how_found = 'referral' where id = '${client}';
		insert into app_user (id, slug, is_account_partner) values
			('${joe}', 'joe', true), ('${dell}', 'dell', true), ('${casey}', 'casey', false);
		set local engine.job = ''; set local engine.user_id = '${joe}';
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into client (party_id) values ('${client}');
		insert into deal (id, name, owner_user_id, created_at) values
			('${clinic}', 'Example Clinic', '${joe}', '2026-01-05'), ('${dental}', 'Example Dental', '${dell}', '2026-01-05');
		insert into deal_party (deal_id, party_id, role) select id, '${client}', 'client' from deal;
		alter table deal_phase_change disable trigger stamp_change;
		insert into deal_phase_change (deal_id, phase, happened_at, changed_at, changed_by_user_id)
			select id, 'research', created_at, created_at, '${joe}' from deal;
		alter table deal_phase_change enable trigger stamp_change;
		commit;
	`);
	const app = new Hono<NextSaveEnv>();
	app.use("*", async (c, next) => {
		c.set("stamp", { user: c.req.header("Example-Partner") ?? "" });
		await next();
	});
	app.route("/api/engine", weeklyCalls);
	const published: { notices: { topic: string; id: string }[] }[] = [];
	const env = {
		DATABASE_WRITER: { connectionString: database.connectionString },
		DEAL_DOCUMENTS: { get: async () => null },
		LIVE_CHANNEL: {
			getByName: () => ({
				fetch: async (request: Request) => {
					published.push(await request.json());
					return new Response(null, { status: 204 });
				},
			}),
		},
	};
	const api = async (
		user: string,
		path: string,
		body?: object,
	): Promise<Answer> => {
		const response = await app.request(
			`/api/engine/${path}`,
			{
				headers: {
					"Example-Partner": user,
					"Content-Type": "application/json",
				},
				...(body && { method: "POST", body: JSON.stringify(body) }),
			},
			env,
		);
		return {
			status: response.status,
			body: await response.json(),
			cache: response.headers.get("Cache-Control"),
		};
	};
	const start = (
		user: string,
		week_of: string,
		extra: object = {},
		key = randomUUID(),
	) => api(user, "weekly-calls", { idempotency_key: key, week_of, ...extra });
	const end = (user: string, callId: unknown, revision: number) =>
		api(user, `weekly-calls/${String(callId)}/end`, {
			idempotency_key: randomUUID(),
			revision,
		});
	const read = async (user: string, week: string) => {
		const answer = await api(user, `weekly-calls?week_of=${week}`);
		assert.equal(answer.status, 200, JSON.stringify(answer.body));
		return answer.body;
	};
	return { ...database, api, start, end, read, published };
}

const created = (answer: Answer) => {
	assert.equal(answer.status, 201, JSON.stringify(answer.body));
	return answer.body;
};

test("both partners starting the same week share one call, and a replay returns it once", async (t) => {
	const { start, read, api, db } = await callFixture(t);
	const key = randomUUID();
	const [joes, dells] = await Promise.all([
		start("joe", "2026-12-14", {}, key),
		start("dell", "2026-12-14"),
	]);
	const call = created(joes);
	assert.equal(created(dells).id, call.id);
	assert.equal(joes.cache, "private, no-store");
	assert.equal(call.state, "together");
	assert.equal(call.ended_at, null);
	const { rows } = await db.query(
		"select count(*)::int as calls, (select count(*)::int from weekly_call_deal) as deals from weekly_call",
	);
	assert.deepEqual(rows, [{ calls: 1, deals: 2 }]);
	assert.deepEqual(created(await start("joe", "2026-12-14", {}, key)), {
		replayed: true,
		...call,
	});
	const reused = await start(
		"joe",
		"2026-12-07",
		{ ended_at: "2026-12-08T17:00:00Z" },
		key,
	);
	assert.equal(reused.status, 409);
	const shared = await read("dell", "2026-12-14");
	const raw = await api("dell", "weekly-calls?week_of=2026-12-14");
	assert.equal(raw.cache, "private, no-store");
	assert.deepEqual(
		(
			shared.roster as {
				id: string;
				active: boolean;
				evidence_revision: number;
			}[]
		).map(({ id, active, evidence_revision }) => [
			id,
			active,
			evidence_revision,
		]),
		[
			[clinic, true, 1],
			[dental, true, 1],
		],
	);
});

test("the week turns at Central midnight and the cutoff holds after reconnect", async (t) => {
	const { start, end, read } = await callFixture(t, "2026-12-21T05:59:59.000Z");
	const early = await start("joe", "2026-12-21");
	assert.equal(early.status, 400);
	assert.deepEqual(early.body.fields, ["week_of"]);
	const sunday = created(await start("joe", "2026-12-14"));
	const wrapped = await end("dell", sunday.id, 1);
	assert.equal(wrapped.status, 200, JSON.stringify(wrapped.body));
	assert.equal(wrapped.body.ended_at, "2026-12-21T05:59:59.000Z");
	assert.equal(wrapped.body.window_start, "2026-12-14T05:59:59.000Z");
	assert.equal(wrapped.body.state, "review");

	t.mock.timers.setTime(Date.parse("2026-12-21T06:00:00.000Z"));
	const monday = created(await start("dell", "2026-12-21"));
	assert.equal(monday.started_at, "2026-12-21T06:00:00.000Z");
	t.mock.timers.setTime(Date.parse("2026-12-21T16:00:00.000Z"));
	const next = await end("joe", monday.id, 1);
	assert.equal(next.body.window_start, "2026-12-21T05:59:59.000Z");

	const before = await read("joe", "2026-12-14");
	const again = await end("joe", sunday.id, 2);
	assert.equal(again.status, 409);
	assert.equal(again.body.rule, "weekly_call_ended");
	assert.deepEqual(await read("joe", "2026-12-14"), before);
	const { state: _, ...opened } = sunday;
	assert.deepEqual(before.call, {
		...opened,
		ended_at: "2026-12-21T05:59:59.000Z",
		window_start: "2026-12-14T05:59:59.000Z",
		revision: 2,
		prepared_revision: null,
	});
});

test("daylight saving moves the first window by elapsed hours, never by a Central day", async (t) => {
	const { start } = await callFixture(t);
	const fall = created(
		await start("joe", "2026-11-02", { ended_at: "2026-11-02T16:00:00Z" }),
	);
	assert.equal(fall.window_start, "2026-10-26T15:00:00.000Z");
	const spring = created(
		await start("dell", "2026-03-09", { ended_at: "2026-03-09T15:00:00Z" }),
	);
	assert.equal(spring.window_start, "2026-03-02T16:00:00.000Z");
	// Monday evening in Central is already Tuesday in UTC.
	const evening = created(
		await start("joe", "2026-11-09", { ended_at: "2026-11-10T00:30:00Z" }),
	);
	assert.equal(evening.window_start, "2026-11-02T16:00:00.000Z");
	assert.equal(evening.started_at, weekday);
});

test("an after-the-fact call needs its actual end in that past week, and late imports join it", async (t) => {
	const { start, read, db } = await callFixture(t);
	for (const [week, extra] of [
		["2026-12-07", {}],
		["2026-12-21", {}],
		["2026-12-14", { ended_at: "2026-12-16T19:00:00Z" }],
		["2026-12-07", { ended_at: "2026-12-14T16:00:00Z" }],
	] as const) {
		const refused = await start("joe", week, extra);
		assert.equal(refused.status, 400, `${week} ${JSON.stringify(extra)}`);
	}
	const past = created(
		await start("joe", "2026-12-07", { ended_at: "2026-12-08T17:00:00Z" }),
	);
	assert.equal(past.state, "review");
	assert.equal(past.window_start, "2026-12-01T17:00:00.000Z");
	const restarted = created(
		await start("dell", "2026-12-07", { ended_at: "2026-12-09T17:00:00Z" }),
	);
	assert.equal(restarted.ended_at, "2026-12-08T17:00:00.000Z");

	await db.query(`begin; set local engine.job = ''; set local engine.user_id = '${joe}';
		insert into weekly_call_input (id, call_id, attempt_id, source_kind, consented_by_user_id, consented_at,
			expires_at, object_key)
		values ('${input}', '${String(past.id)}', '${randomUUID()}', 'media', '${joe}', '2026-12-16T17:00Z',
			'2026-12-23T17:00Z', 'weekly-calls/${"a".repeat(32)}');
		commit`);
	const reread = await read("dell", "2026-12-07");
	const { state: _, ...call } = past;
	assert.deepEqual(reread.call, { ...call, prepared_revision: null });
	assert.deepEqual(reread.inputs, [
		{
			id: input,
			source_kind: "media",
			status: "open",
			progress: "uploading",
			consented_by: "joe",
			expires_at: "2026-12-23T17:00:00.000Z",
			failure: null,
		},
	]);
});

test("ending while Joe records asks his recording tab to stop and closes the live room", async (t) => {
	const { start, end, read, db, connectionString } = await callFixture(t);
	const call = created(await start("joe", "2026-12-14"));
	await db.query(`begin; set local engine.job = ''; set local engine.user_id = '${joe}';
		insert into weekly_call_input (id, call_id, attempt_id, source_kind, consented_by_user_id, consented_at,
			expires_at, object_key, recorder_until)
		values ('${input}', '${String(call.id)}', '${randomUUID()}', 'recording', '${joe}', '2026-12-16T17:55Z',
			'2026-12-23T17:55Z', 'weekly-calls/${"b".repeat(32)}', '2026-12-16T18:01Z');
		commit`);
	const status = async (user: string) => {
		const { inputs } = await read(user, "2026-12-14");
		assert.ok(Array.isArray(inputs));
		return inputs.map((row) => row.progress);
	};
	assert.deepEqual(await status("dell"), ["recording"]);
	const stale = await end("dell", call.id, 2);
	assert.equal(stale.status, 409);
	assert.equal(stale.body.rule, "weekly_call_revision");
	const ended = await end("dell", call.id, 1);
	assert.equal(ended.status, 200, JSON.stringify(ended.body));
	assert.deepEqual(await status("joe"), ["uploading"]);
	assert.equal(
		await weeklyCallAccess(connectionString, "joe", String(call.id)),
		null,
	);
	t.mock.timers.setTime(Date.parse("2026-12-16T18:02:00Z"));
	assert.deepEqual(await status("joe"), ["incomplete"]);
});

test("the other partner never receives a private turn reference", async (t) => {
	const { start, read, db } = await callFixture(t);
	const call = created(await start("joe", "2026-12-14"));
	const answer = JSON.stringify({
		proposal: {
			kind: "new_email",
			target: { ref: { kind: "deal", id: clinic } },
			recipients: ["client@example.test"],
			subject: "This week",
			body: "Your tour is confirmed.",
		},
	});
	await db.query(`begin; set local engine.job = 'old_system';
		insert into doc_conversation (id, owner_user_id) values ('${chat}', '${joe}');
		insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key, request_hash,
			question, state, context, answer)
		values ('${turn}', '${chat}', '${joe}', 1, '${turn}', 'hash', 'Draft the weekly update', 'answered',
			'{"kind":"deal","id":"${clinic}"}', '${answer}');
		insert into weekly_call_deal_owner (call_id, deal_id, owner_user_id) values ('${String(call.id)}', '${clinic}', '${joe}');
		insert into weekly_update (id, call_id, deal_id, owner_user_id, audience, party_id, role, contact_id, address,
			evidence, basis_digest, turn_id)
		values ('${update}', '${String(call.id)}', '${clinic}', '${joe}', 'client', '${client}', 'client', '${client}',
			'client@example.test', '[]', '${"a".repeat(64)}', '${turn}');
		commit`);
	const preparation = (snapshot: Record<string, unknown>, deal: string) =>
		(snapshot.coverage as { deal_id: string; preparation: unknown }[]).find(
			({ deal_id }) => deal_id === deal,
		)?.preparation;
	assert.deepEqual(preparation(await read("joe", "2026-12-14"), clinic), {
		candidate_facts: [],
		copies: [
			{
				update_id: update,
				audience: "client",
				role: "client",
				recipient_name: "Example Client",
				address: "client@example.test",
				turn_id: turn,
				conversation_id: chat,
				state: "writing",
				revision: 1,
			},
		],
	});
	const dells = await read("dell", "2026-12-14");
	assert.equal(preparation(dells, clinic), null);
	assert.doesNotMatch(
		JSON.stringify(dells),
		new RegExp(`${turn}|${update}|${chat}`),
	);
});

test("the hub's access reader admits only partners to an open call and writes nothing", async (t) => {
	const { start, api, db, connectionString } = await callFixture(t);
	const call = String(created(await start("joe", "2026-12-14")).id);
	const changes = async () =>
		(await db.query("select count(*)::int as n from change")).rows[0]?.n;
	const before = await changes();
	assert.deepEqual(await weeklyCallAccess(connectionString, "dell", call), {
		partner: "dell",
		deal_ids: [clinic, dental],
	});
	assert.equal(await weeklyCallAccess(connectionString, "casey", call), null);
	assert.equal(
		(await api("casey", "weekly-calls?week_of=2026-12-14")).status,
		403,
	);
	assert.equal((await start("casey", "2026-12-14")).status, 403);
	assert.equal(await weeklyCallAccess(connectionString, "nobody", call), null);
	assert.equal(
		await weeklyCallAccess(connectionString, "joe", randomUUID()),
		null,
	);
	assert.equal(await changes(), before);
});

test("the call leaves Monday review marks alone", async (t) => {
	const { start, end, api, read, db } = await callFixture(t);
	await db.query(`begin; set local engine.job = ''; set local engine.user_id = '${dell}';
		insert into weekly_review (week_of, deal_id) values ('2026-12-14', '${clinic}'); commit`);
	const marks = async () =>
		(
			await db.query(
				`select (select jsonb_agg(r order by r.id) from weekly_review r) as marks,
					(select count(*)::int from change where table_name = 'weekly_review') as history`,
			)
		).rows;
	const before = await marks();
	const call = created(await start("joe", "2026-12-14"));
	const noted = await api("dell", `weekly-calls/${String(call.id)}/notes`, {
		idempotency_key: randomUUID(),
		deal_id: dental,
		revision: 1,
		text: "Moved to next week.",
	});
	assert.equal(noted.status, 201, JSON.stringify(noted.body));
	assert.equal((await end("joe", call.id, 1)).status, 200);
	assert.deepEqual(await marks(), before);
	assert.doesNotMatch(
		JSON.stringify(await read("joe", "2026-12-14")),
		/review_id|reviewed/,
	);
});

test("each committed start, note and end tells every tab to reread the call", async (t) => {
	const { start, end, api, published } = await callFixture(t);
	const call = created(await start("joe", "2026-12-14"));
	const noted = await api("dell", `weekly-calls/${String(call.id)}/notes`, {
		idempotency_key: randomUUID(),
		deal_id: dental,
		revision: 1,
		text: "Moved to next week.",
	});
	assert.equal(noted.status, 201, JSON.stringify(noted.body));
	assert.equal((await end("joe", call.id, 1)).status, 200);
	assert.equal((await end("joe", call.id, 1)).status, 409);
	const notices = published.flatMap(({ notices }) => notices);
	assert.deepEqual(
		notices.filter(({ topic }) => topic === "weekly_call"),
		Array.from({ length: 3 }, () => ({
			topic: "weekly_call",
			id: call.id,
			version: null,
			audience: { kind: "tabs" },
		})),
	);
	const docWork = notices.filter(({ topic }) => topic === "doc_work");
	assert.equal(docWork.length, 1);
	assert.deepEqual(docWork[0], {
		topic: "doc_work",
		id: docWork[0]?.id,
		version: null,
		audience: { kind: "user_mac", userId: dell },
	});
});
