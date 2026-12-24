import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import type { PartnerSnapshot } from "../../shared/partner-snapshot.ts";
import { copyTest } from "../test-copy.ts";
import {
	type WeeklyCallsEnv,
	weeklyCallAccess,
	weeklyCalls,
} from "./session.ts";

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
	const app = new Hono<WeeklyCallsEnv>();
	app.use("*", async (c, next) => {
		const slug = c.req.header("Example-Partner") ?? "";
		c.set("stamp", { user: slug });
		c.set("partner", { slug, display: slug });
		await next();
	});
	app.route("/api/engine", weeklyCalls);
	const published: { notices: { topic: string; id: string }[] }[] = [];
	const env = {
		DATABASE: { connectionString: database.connectionString },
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
	const snapshot = async (user = "joe") => {
		const answer = await api(user, "weekly-calls/partner-snapshot");
		assert.equal(answer.status, 200, JSON.stringify(answer.body));
		return answer.body as PartnerSnapshot;
	};
	// Records the facts as Joe's own saves, with the arrival and event times they name.
	const record = (statements: string) =>
		database.db.query(`begin; set local engine.job = '';
			set local engine.user_id = '${joe}'; ${statements}; commit`);
	return { ...database, api, start, end, read, snapshot, record, published };
}

const deals = (rows: [number, string, string][]) => `
	insert into deal (id, name, owner_user_id, created_at) values
		${rows.map(([n, name, at]) => `('${id(n)}', '${name}', '${dell}', '${at}')`).join(", ")};
	insert into deal_party (deal_id, party_id, role)
		select id, '${client}', 'client' from deal where id in (${rows.map(([n]) => `'${id(n)}'`).join(", ")});
	insert into deal_phase_change (deal_id, phase, happened_at)
		select id, 'research', created_at from deal where id in (${rows.map(([n]) => `'${id(n)}'`).join(", ")})`;
const activity = (n: number, dealId: string, kind: string, at: string) => `
	insert into activity (id, kind, happened_at, summary, reached)
		values ('${id(n)}', '${kind}', '${at}', 'Private wording', ${kind === "call"});
	insert into activity_about (activity_id, deal_id) values ('${id(n)}', '${dealId}')`;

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

test("both partners read one snapshot before any call, others are refused, and nothing is written", async (t) => {
	const { api, snapshot, db } = await callFixture(t);
	const stored = async () =>
		(
			await db.query(`select (select count(*)::int from change) as changes,
				(select count(*)::int from weekly_call) as calls`)
		).rows[0];
	const before = await stored();
	assert.equal(before?.calls, 0);
	const joes = await snapshot("joe");
	assert.deepEqual(joes, {
		week_of: "2026-12-14",
		observed_at: weekday,
		deals: [
			{
				deal_id: clinic,
				name: "Example Clinic",
				owner: "joe",
				phase: "research",
				latest_event: null,
				quiet: true,
				next_step: null,
			},
			{
				deal_id: dental,
				name: "Example Dental",
				owner: "dell",
				phase: "research",
				latest_event: null,
				quiet: true,
				next_step: null,
			},
		],
		critical_dates: [],
		fees: [],
	});
	assert.deepEqual(await snapshot("dell"), joes);
	const answer = await api("dell", "weekly-calls/partner-snapshot");
	assert.equal(answer.cache, "private, no-store");
	const refused = await api("casey", "weekly-calls/partner-snapshot");
	assert.equal(refused.status, 403);
	assert.equal(refused.body.error, "AUTHORIZATION_REFUSED");
	assert.equal(
		(await api("nobody", "weekly-calls/partner-snapshot")).status,
		422,
	);
	assert.deepEqual(await stored(), before);
});

test("the snapshot names each deal's latest dated event and never its wording", async (t) => {
	const { snapshot, record } = await callFixture(t);
	const arrived = "2026-01-05";
	await record(`
		insert into phase (slug, label) values ('negotiation', 'Negotiation');
		insert into document_kind (slug, label) values ('lease', 'Lease') on conflict do nothing;
		${deals([
			[31, "Example 31 moved", arrived],
			[32, "Example 32 step", arrived],
			[33, "Example 33 file", arrived],
			[34, "Example 34 email", arrived],
			[35, "Example 35 meeting", arrived],
			[36, "Example 36 call", arrived],
			[37, "Example 37 new", "2026-12-15T18:00Z"],
			[38, "Example 38 not events", arrived],
			[39, "Example 39 tie", arrived],
		])};
		insert into deal_phase_change (deal_id, phase, happened_at) values
			('${id(31)}', 'negotiation', '2026-12-14T18:00Z'),
			('${id(38)}', 'research', '2026-12-14T18:00Z'),
			('${id(39)}', 'negotiation', '2026-12-14T18:00Z');
		insert into next_step (deal_id, what, resolution, done_at, item_title, source_ref) values
			('${id(32)}', 'Private wording', 'done', '2026-12-15T05:59Z', null, null),
			('${id(38)}', 'Private wording', 'done', '2026-12-15T18:00Z', 'Checklist item', 'example');
		insert into document (id, deal_id, name, r2_key, kind, content_type, sha256, bytes, created_at) values
			('${id(41)}', '${id(33)}', 'Private wording', 'example', 'lease', 'application/pdf',
				'${"a".repeat(64)}', 1, '2026-12-14T18:00Z');
		${activity(51, id(34), "email", "2026-12-14T18:00Z")};
		${activity(52, id(34), "meeting", "2026-12-13T18:00Z")};
		${activity(53, id(35), "meeting", "2026-12-14T18:00Z")};
		${activity(54, id(35), "meeting", "2026-12-16T18:00:01Z")};
		${activity(55, id(36), "call", "2026-12-14T18:00Z")};
		${activity(56, id(38), "note", "2026-12-14T18:00Z")};
		${activity(57, id(38), "call", "2026-12-14T18:00Z")};
		update activity set reached = false where id = '${id(57)}';
		${activity(58, id(39), "email", "2026-12-14T18:00Z")}`);
	const answer = await snapshot();
	assert.deepEqual(
		answer.deals
			.filter(({ name }) => /\d/.test(name))
			.map(({ name, latest_event, quiet }) => [name, latest_event, quiet]),
		[
			[
				"Example 31 moved",
				{ kind: "phase", phase: "negotiation", on: "2026-12-14" },
				false,
			],
			// The last minute of Monday in Central is already Tuesday in UTC.
			["Example 32 step", { kind: "step", on: "2026-12-14" }, false],
			["Example 33 file", { kind: "document", on: "2026-12-14" }, false],
			["Example 34 email", { kind: "email", on: "2026-12-14" }, false],
			["Example 35 meeting", { kind: "meeting", on: "2026-12-14" }, false],
			["Example 36 call", { kind: "call", on: "2026-12-14" }, false],
			["Example 37 new", { kind: "opened", on: "2026-12-15" }, false],
			["Example 38 not events", null, true],
			["Example 39 tie", { kind: "email", on: "2026-12-14" }, false],
		],
	);
	assert.doesNotMatch(JSON.stringify(answer), /Private wording/);
});

test("a deal's first stage is a move only when a partner sets it after the deal arrives", async (t) => {
	const { snapshot, record } = await callFixture(t);
	const unstaged = (n: number, name: string, at: string) => `
		insert into deal (id, name, owner_user_id, created_at) values ('${id(n)}', '${name}', '${dell}', '${at}');
		insert into deal_party (deal_id, party_id, role) values ('${id(n)}', '${client}', 'client')`;
	await record(`
		${unstaged(31, "Example 31 first stage", "2026-01-05")};
		${unstaged(32, "Example 32 new", "2026-12-14T18:00Z")};
		${unstaged(33, "Example 33 imported", "2026-01-05")};
		insert into deal_phase_change (deal_id, phase, happened_at) values ('${id(31)}', 'research', '2026-12-15T18:00Z');
		set local engine.job = 'old_system';
		insert into deal_phase_change (deal_id, phase, happened_at) values ('${id(33)}', 'research', '2026-12-15T18:00Z')`);
	// Adding a deal stamps its first stage with the deal's own time, a moment before the stage's.
	await record(`
		alter table deal_phase_change disable trigger stamp_change;
		insert into deal_phase_change (deal_id, phase, happened_at, changed_at, changed_by_user_id)
			values ('${id(32)}', 'research', '2026-12-14T18:00:00.01Z', '2026-12-14T18:00Z', '${joe}');
		alter table deal_phase_change enable trigger stamp_change`);
	assert.deepEqual(
		(await snapshot()).deals
			.filter(({ name }) => /\d/.test(name))
			.map(({ name, phase, latest_event, quiet }) => [
				name,
				phase,
				latest_event,
				quiet,
			]),
		[
			[
				"Example 31 first stage",
				"research",
				{ kind: "phase", phase: "research", on: "2026-12-15" },
				false,
			],
			[
				"Example 32 new",
				"research",
				{ kind: "opened", on: "2026-12-14" },
				false,
			],
			["Example 33 imported", "research", null, true],
		],
	);
});

test("the snapshot week, recent events and quiet deals turn at Central midnight", async (t) => {
	const { snapshot, record } = await callFixture(t);
	await record(`${deals([
		[31, "Example 31 first moment this week", "2026-01-05"],
		[32, "Example 32 just before the week", "2026-01-05"],
		[33, "Example 33 first moment in 14 days", "2026-01-05"],
		[34, "Example 34 just before 14 days", "2026-01-05"],
		[35, "Example 35 opened inside 14 days", "2026-12-05"],
	])};
		${activity(51, id(31), "email", "2026-12-10T06:00:00Z")};
		${activity(52, id(32), "email", "2026-12-10T05:59:59Z")};
		${activity(53, id(33), "email", "2026-12-03T06:00:00Z")};
		${activity(54, id(34), "email", "2026-12-03T05:59:59Z")}`);
	assert.deepEqual(
		(await snapshot()).deals
			.filter(({ name }) => /\d/.test(name))
			.map(({ latest_event, quiet }) => [latest_event?.on ?? null, quiet]),
		[
			["2026-12-10", false],
			[null, false],
			[null, false],
			[null, true],
			[null, false],
		],
	);
	t.mock.timers.setTime(Date.parse("2026-12-21T05:59:59.000Z"));
	assert.equal((await snapshot()).week_of, "2026-12-14");
	t.mock.timers.setTime(Date.parse("2026-12-21T06:00:00.000Z"));
	assert.equal((await snapshot()).week_of, "2026-12-21");
});

test("a daylight saving change keeps the snapshot on whole Central days", async (t) => {
	const { snapshot, record } = await callFixture(t, "2026-11-02T06:00:00.000Z");
	await record(`
		${activity(51, clinic, "email", "2026-10-27T05:00:00Z")};
		${activity(52, dental, "email", "2026-10-27T04:59:59Z")}`);
	const monday = await snapshot();
	assert.equal(monday.week_of, "2026-11-02");
	assert.deepEqual(
		monday.deals.map(({ latest_event }) => latest_event?.on ?? null),
		["2026-10-27", null],
	);
	t.mock.timers.setTime(Date.parse("2026-11-02T05:59:59.000Z"));
	assert.equal((await snapshot()).week_of, "2026-10-26");
});

test("the snapshot shows the newest open ordinary step and the stage in the board's words", async (t) => {
	const { snapshot, record } = await callFixture(t);
	await record(`
		insert into phase (slug, label) values ('Site selection', 'Site selection');
		${deals([[31, "Example Imported", "2026-01-05"]])};
		insert into deal_phase_change (deal_id, phase, happened_at) values ('${id(31)}', 'Site selection', '2026-02-02');
		insert into next_step (deal_id, owner_party_id, what) values
			('${id(31)}', '${dell}', 'Nurture touch — Example Former Clinic. 45-day client cadence.');
		${activity(51, clinic, "call", "2026-11-02T18:00Z")};
		insert into next_step (deal_id, owner_party_id, what, due_on, created_at) values
			('${clinic}', '${joe}', 'Older step', null, '2026-12-01'),
			('${clinic}', '${dell}', 'Send the counter', '2026-12-18', '2026-12-02');
		insert into next_step (deal_id, what, item_title, source_ref, created_at) values
			('${clinic}', 'Checklist step', 'Checklist item', 'example', '2026-12-03');
		insert into next_step (deal_id, what, call_activity_id, call_evidence_quote, created_at) values
			('${clinic}', 'Call follow-up', '${id(51)}', 'Example quote', '2026-12-04');
		insert into next_step (deal_id, owner_party_id, what, resolution, done_at, created_at) values
			('${dental}', '${dell}', 'Finished step', 'done', '2026-12-05', '2026-12-05')`);
	assert.deepEqual(
		(await snapshot()).deals.map(({ phase, next_step }) => [phase, next_step]),
		[
			["research", { what: "Send the counter", due_on: "2026-12-18" }],
			["research", null],
			[
				"site_selection",
				{ what: "Check in with Example Former Clinic (client)", due_on: null },
			],
		],
	);
});

test("the snapshot lists only confirmed dates on active deals, in date and deal order", async (t) => {
	const { snapshot, record } = await callFixture(t);
	await record(`
		${deals([[31, "Example Parked", "2026-01-05"]])};
		update deal set parking_reason = 'client_paused' where id = '${id(31)}';
		insert into critical_date (id, deal_id, kind, due_on, source) values
			('${id(61)}', '${clinic}', 'loi_expiry', '2026-12-15', 'example'),
			('${id(62)}', '${dental}', 'other', '2026-12-16', 'example'),
			('${id(63)}', '${clinic}', 'loi_expiry', '2026-12-16', 'example'),
			('${id(64)}', '${clinic}', 'option_notice', '2026-12-22', 'example'),
			('${id(65)}', '${clinic}', 'lease_end', '2026-12-23', 'example'),
			('${id(66)}', '${id(31)}', 'lease_end', '2026-12-17', 'example');
		update critical_date set status = 'open';
		insert into critical_date (id, deal_id, kind, due_on, source)
			values ('${id(67)}', '${clinic}', 'rent_start', '2026-12-17', 'example')`);
	const answer = await snapshot();
	assert.deepEqual(
		answer.deals.map(({ deal_id }) => deal_id),
		[clinic, dental],
	);
	assert.deepEqual(answer.critical_dates, [
		{
			id: id(63),
			deal_id: clinic,
			deal_name: "Example Clinic",
			label: "LOI expiry",
			due_on: "2026-12-16",
		},
		{
			id: id(62),
			deal_id: dental,
			deal_name: "Example Dental",
			label: "Key date",
			due_on: "2026-12-16",
		},
		{
			id: id(64),
			deal_id: clinic,
			deal_name: "Example Clinic",
			label: "Option notice",
			due_on: "2026-12-22",
		},
	]);
});

test("the snapshot separates due-dated milestones from open invoices without a due date", async (t) => {
	const { api, snapshot, record } = await callFixture(t);
	await record(`
		insert into phase (slug, label) values ('closed', 'Closed'), ('dead', 'Dead');
		${deals([
			[31, "Example Closed", "2026-01-05"],
			[32, "Example Lost", "2026-01-05"],
			[33, "Example Parked", "2026-01-05"],
			[34, "Example Imported Invoice", "2026-01-05"],
		])};
		insert into imported_deal_invoiced (deal_id, invoiced_on) values ('${id(34)}', '2026-08-18');
		update deal set parking_reason = 'client_paused' where id = '${id(33)}';
		insert into deal_phase_change (deal_id, phase, happened_at, reason) values
			('${id(31)}', 'closed', '2026-11-02', null), ('${id(32)}', 'dead', '2026-11-02', 'Example reason');
		insert into commission_tier (user_id, from_deal, partner_user_id, closing_share)
			values ('${joe}', 1, '${dell}', 0.8), ('${dell}', 1, '${joe}', 0.8);
		insert into commission (deal_id, gross)
			select id, 90000 from deal where id not in ('${dental}');
		insert into commission_payment (id, deal_id, amount, invoiced_on, due_on, received_on) values
			('${id(71)}', '${id(31)}', 1000.50, '2026-11-02', '2026-12-15', null),
			('${id(72)}', '${id(31)}', 2000, '2026-11-02', '2026-12-16', null),
			('${id(73)}', '${id(31)}', 3000, '2026-11-02', '2026-12-16', '2026-12-15'),
			('${id(74)}', '${id(31)}', 4000, '2026-11-02', '2026-12-23', null),
			('${id(75)}', '${id(31)}', 5000, '2026-11-02', null, null),
			('${id(76)}', '${clinic}', 6000, null, '2026-12-22', null),
			('${id(77)}', '${clinic}', 7000, null, '2026-12-15', null),
			('${id(78)}', '${clinic}', 8000, null, null, null),
			('${id(79)}', '${id(32)}', 9000, null, '2026-12-17', null),
			('${id(80)}', '${id(33)}', 9000, null, '2026-12-17', null),
			('${id(81)}', '${id(31)}', 500, '2026-11-02', '2026-12-17', null),
			('${id(82)}', '${id(31)}', 500, '2026-11-02', null, '2026-12-15');
		-- The invoice record decides, as it does on the invoice tracker.
		delete from deal_invoice where payment_id = '${id(81)}'`);
	const answer = await snapshot();
	assert.equal(Object.hasOwn(answer, "unpaid_invoices"), false);
	assert.deepEqual(
		answer.deals.map(({ deal_id }) => deal_id),
		[clinic, dental],
	);
	assert.deepEqual(answer.fees, [
		{
			id: id(71),
			deal_id: id(31),
			deal_name: "Example Closed",
			status: "overdue",
			amount: "1000.50",
			due_on: "2026-12-15",
		},
		{
			id: id(72),
			deal_id: id(31),
			deal_name: "Example Closed",
			status: "payment_due",
			amount: "2000.00",
			due_on: "2026-12-16",
		},
		{
			id: id(81),
			deal_id: id(31),
			deal_name: "Example Closed",
			status: "expected",
			amount: "500.00",
			due_on: "2026-12-17",
		},
		{
			id: id(76),
			deal_id: clinic,
			deal_name: "Example Clinic",
			status: "expected",
			amount: "6000.00",
			due_on: "2026-12-22",
		},
	]);
	const expanded = await api(
		"dell",
		"weekly-calls/partner-snapshot?include_unpaid=1",
	);
	assert.equal(expanded.status, 200);
	assert.deepEqual(expanded.body.fees, answer.fees);
	assert.deepEqual(expanded.body.unpaid_invoices, [
		{
			id: id(34),
			deal_id: id(34),
			deal_name: "Example Imported Invoice",
			amount: null,
			days_open: 120,
		},
		{
			id: id(75),
			deal_id: id(31),
			deal_name: "Example Closed",
			amount: "5000.00",
			days_open: 44,
		},
	]);
});

test("week lookup can return a successful empty state without changing legacy reads or access", async (t) => {
	const { api, start, end } = await callFixture(t);
	const path = "weekly-calls?week_of=2026-12-14";
	assert.equal((await api("joe", path)).status, 404);
	const empty = await api("joe", `${path}&allow_empty=1`);
	assert.equal(empty.status, 200);
	assert.equal(empty.body, null);
	assert.equal(empty.cache, "private, no-store");
	assert.equal((await api("casey", `${path}&allow_empty=1`)).status, 403);
	assert.equal((await end("joe", randomUUID(), 1)).status, 404);
	const call = created(await start("joe", "2026-12-14"));
	assert.deepEqual(
		(await api("dell", `${path}&allow_empty=1`)).body,
		(await api("dell", path)).body,
	);
	assert.equal(
		((await api("dell", path)).body.call as { id: string }).id,
		call.id,
	);
});
