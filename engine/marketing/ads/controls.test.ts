import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import type pg from "pg";
import replay from "../../../docs/marketing-paid-ads/replay-fixture.json" with {
	type: "json",
};
import state from "../../../docs/marketing-paid-ads/replay-starting-state.json" with {
	type: "json",
};
import { copyTest } from "../../test-copy.ts";
import { adControls } from "./controls.ts";
import { runGuard } from "./guard.ts";

type Bindings = {
	DATABASE_WRITER?: { connectionString: string };
	META_ADS_TOKEN?: string;
	META_AD_ACCOUNT_ID?: string;
};

const api = new Hono<{
	Bindings: Bindings;
	Variables: { stamp: { user: string } };
}>();
api.use("*", async (c, next) => {
	const user = c.req.header("Test-User");
	if (user) c.set("stamp", { user });
	await next();
});
api.route("/api/engine", adControls);

const base = "https://engine.example.test/api/engine/marketing/ads";
const id = (n: number) =>
	`55000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const partner = id(1);
const teammate = id(2);
const post = id(4);
const key = (n: number) => id(100 + n);
const graph = "https://graph.facebook.com/v25.0";
const campaignOf = (n: number) => String(120000000000000000n + BigInt(n));

function call(
	path: string,
	body: object | string,
	env: Bindings,
	user = "partner_a",
) {
	return api.request(
		base + path,
		{
			method: "POST",
			headers: { "content-type": "application/json", "Test-User": user },
			body: typeof body === "string" ? body : JSON.stringify(body),
		},
		env,
	);
}

async function answer(response: Response, status: number, expected: object) {
	const body: unknown = await response.json();
	assert.equal(response.status, status, JSON.stringify(body));
	assert.deepEqual(body, expected);
}

test("the replay's control refusals come before any binding or session is read", async () => {
	const expected = new Map<string, [number, string]>([
		["bad_id", [404, "not_found"]],
		["bad_action", [400, "invalid_control"]],
		["unavailable", [503, "database_unavailable"]],
		["stop_all_unavailable", [503, "database_unavailable"]],
	]);
	const rows = replay.events.filter(({ stage }) => stage === "controls");
	assert.deepEqual(
		rows.map(({ step }) => step),
		[...expected.keys()],
	);
	for (const { step, inputs } of rows) {
		const result = expected.get(step);
		if (!result || typeof inputs.url !== "string")
			assert.fail(`Unexpected control replay step ${step}`);
		await answer(
			await adControls.request(
				inputs.url,
				{ method: inputs.method, body: JSON.stringify(inputs.body) },
				{},
			),
			result[0],
			{ error: result[1] },
		);
	}

	const unread = {
		get DATABASE_WRITER(): never {
			throw new Error("unexpected writer binding");
		},
	};
	const stop = { idempotency_key: key(1), action: "stop" };
	await answer(await call("/not-an-ad/control", "{", unread, ""), 404, {
		error: "not_found",
	});
	for (const body of [
		"{",
		{ ...stop, action: "boost" },
		{ ...stop, idempotency_key: "not-a-key" },
		{ ...stop, extra: true },
	])
		await answer(await call(`/${id(9)}/control`, body, unread, ""), 400, {
			error: "invalid_control",
		});
	for (const body of ["{", { ...stop }])
		await answer(await call("/stop-all", body, unread, ""), 400, {
			error: "invalid_control",
		});
	const writer = { DATABASE_WRITER: { connectionString: "unused" } };
	await answer(await call(`/${id(9)}/control`, stop, writer, ""), 422, {
		error: "unauthenticated",
	});
	await answer(
		await call("/stop-all", { idempotency_key: key(1) }, writer, ""),
		422,
		{ error: "unauthenticated" },
	);
});

type Sent = { method: string; url: string; body: unknown };

// Meta answers every status change unless told to drop or refuse it.
function fakeMeta(
	t: TestContext,
	answer: (sent: Sent) => "drop" | "refuse" | undefined = () => undefined,
) {
	const sent: Sent[] = [];
	const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = {
			method: init?.method ?? "GET",
			url: String(input),
			body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
		};
		sent.push(request);
		const answered = answer(request);
		if (answered === "drop") throw new TypeError("Example network failure");
		if (answered === "refuse")
			return Response.json({ error: { code: 100 } }, { status: 400 });
		return Response.json({ success: true });
	};
	t.mock.method(globalThis, "fetch", fetcher);
	return { sent, fetcher };
}

const calls = (sent: Sent[]) =>
	sent
		.map(({ url, body }) => [url.slice(graph.length + 1), body])
		.sort(([a], [b]) => String(a).localeCompare(String(b)));

type AdStatus = "draft" | "approved" | "live" | "paused";

async function insertAd(
	db: pg.Client,
	n: number,
	status: AdStatus,
	todayCents = 0,
) {
	const ad = id(n);
	await db.query("begin");
	await db.query(
		"insert into ad (id, created_by_user_id, post_id, name) values ($1, $2, $3, $4)",
		[ad, partner, post, `Example ad ${n}`],
	);
	await db.query(
		`insert into ad_version (ad_id, version, created_by_user_id, post_id, text_version, headline,
			call_to_action, audience, placements, starts_at, ends_at, daily_cap_cents, lifetime_cap_cents)
		values ($1, 1, $2, $3, 1, 'Example headline', 'LEARN_MORE', $4, '{facebook}', $5, $6, 5000, 20000)`,
		[
			ad,
			partner,
			post,
			JSON.stringify(state.version.audience),
			state.version.starts_at,
			state.version.ends_at,
		],
	);
	if (status !== "draft") {
		await db.query(
			"insert into ad_approval (ad_id, version, approved_by_user_id, approved_at) values ($1, 1, $2, '2027-01-08T15:00:00Z')",
			[ad, partner],
		);
		await db.query("update ad set status = 'approved' where id = $1", [ad]);
	}
	if (status === "live" || status === "paused") {
		for (const next of ["launching", "live", status])
			await db.query("update ad set status = $2 where id = $1", [ad, next]);
		await db.query(
			"insert into ad_handoff (ad_id, step, external_id) values ($1, 'campaign', $2), ($1, 'activated', $2)",
			[ad, campaignOf(n)],
		);
	}
	if (status === "live" || status === "paused")
		await db.query(
			`insert into ad_spend_reading (ad_id, day, read_at, spend_cents, impressions, link_clicks)
			values ($1, '2027-01-20', '2027-01-20T14:45:00Z', $2, 10, 1)`,
			[ad, todayCents],
		);
	await db.query("commit");
	return ad;
}

async function withControls(
	run: (db: pg.Client, env: Bindings) => Promise<void>,
) {
	const fixture = copyTest();
	try {
		await fixture.setup();
		await fixture.db.query(`
			set engine.job = 'old_system';
			insert into party (id, kind, name) values
				('${partner}', 'person', 'Example Partner A'), ('${teammate}', 'person', 'Example Teammate');
			insert into app_user (id, slug, is_account_partner) values ('${partner}', 'partner_a', true), ('${teammate}', 'teammate', default);
			insert into social_account (id, owner_party_id, platform, handle, platform_account_id)
			values ('${id(3)}', '${partner}', 'facebook', 'Example Partner A page', '${state.page_id}');
			insert into post (id, social_account_id, platform, format, scheduled_at, status, external_publisher, approval_reasons)
			values ('${post}', '${id(3)}', 'facebook', 'text', now() + interval '1 day', 'drafted', 'blotato', '{new_template}');
			insert into post_text (post_id, version, body) values ('${post}', 1, '${state.post_text}');
			insert into ad_spend_ceiling values ('2027-01-01', 1000000);
		`);
		await run(fixture.db, {
			DATABASE_WRITER: { connectionString: fixture.connectionString },
			META_ADS_TOKEN: "example-ads-token",
			META_AD_ACCOUNT_ID: "act_1001",
		});
	} finally {
		await fixture.cleanup();
	}
}

async function adRow(db: pg.Client, ad: string) {
	const {
		rows: [row],
	} = await db.query(
		"select status, reason, final_at is not null as final from ad where id = $1",
		[ad],
	);
	return row;
}

async function controls(db: pg.Client, ad: string) {
	const { rows } = await db.query(
		`select c.action, u.slug as by, c.guard_reason, c.outcome
		from ad_control c left join app_user u on u.id = c.requested_by_user_id
		where c.ad_id = $1 order by c.requested_at, c.action`,
		[ad],
	);
	return rows;
}

test("pause and stop save first, answer 202 while Meta is silent, and the guard resends them", async (t) => {
	await withControls(async (db, env) => {
		const pausing = await insertAd(db, 301, "live");
		const stopping = await insertAd(db, 302, "live");
		const silent = fakeMeta(t, () => "drop");
		const pause = { idempotency_key: key(1), action: "pause" };
		await answer(await call(`/${pausing}/control`, pause, env), 202, {
			ad_id: pausing,
			status: "paused",
			control: "pending",
		});
		await answer(
			await call(
				`/${stopping}/control`,
				{ idempotency_key: key(2), action: "stop" },
				env,
			),
			202,
			{ ad_id: stopping, status: "stopped", control: "pending" },
		);
		assert.deepEqual(await adRow(db, pausing), {
			status: "paused",
			reason: null,
			final: false,
		});
		assert.deepEqual(await adRow(db, stopping), {
			status: "stopped",
			reason: "partner_stop",
			final: true,
		});
		assert.deepEqual(calls(silent.sent), [
			[campaignOf(301), { status: "PAUSED" }],
			[campaignOf(302), { status: "ARCHIVED" }],
		]);

		await answer(await call(`/${pausing}/control`, pause, env), 202, {
			ad_id: pausing,
			status: "paused",
			control: "pending",
		});
		await answer(
			await call(`/${pausing}/control`, { ...pause, action: "stop" }, env),
			409,
			{ error: "key_reuse" },
		);
		await answer(
			await call(
				`/${pausing}/control`,
				{ idempotency_key: key(3), action: "pause" },
				env,
			),
			422,
			{ error: "control_not_allowed", status: "paused" },
		);
		await answer(
			await call(
				`/${id(999)}/control`,
				{ idempotency_key: key(4), action: "stop" },
				env,
			),
			404,
			{ error: "not_found" },
		);

		const meta = fakeMeta(t);
		await runGuard(
			env,
			new Date("2027-01-20T15:01:00Z"),
			new Map(),
			meta.fetcher,
		);
		assert.deepEqual(await controls(db, pausing), [
			{
				action: "pause",
				by: "partner_a",
				guard_reason: null,
				outcome: "applied",
			},
		]);
		assert.deepEqual(await controls(db, stopping), [
			{
				action: "stop",
				by: "partner_a",
				guard_reason: null,
				outcome: "applied",
			},
		]);
		assert.equal(
			(
				await db.query(
					"select external_id from ad_handoff where ad_id = $1 and step = 'archived'",
					[stopping],
				)
			).rows[0]?.external_id,
			campaignOf(302),
		);

		// A confirmed control answers applied, and a replay of it does not call Meta again.
		const stopped = await insertAd(db, 303, "paused");
		const stop = { idempotency_key: key(5), action: "stop" };
		await answer(await call(`/${stopped}/control`, stop, env), 202, {
			ad_id: stopped,
			status: "stopped",
			control: "applied",
		});
		assert.deepEqual(await controls(db, stopped), [
			{
				action: "stop",
				by: "partner_a",
				guard_reason: null,
				outcome: "applied",
			},
		]);
		const sent = meta.sent.length;
		await answer(await call(`/${stopped}/control`, stop, env), 202, {
			ad_id: stopped,
			status: "stopped",
			control: "applied",
		});
		assert.equal(meta.sent.length, sent);
	});
});

test("stop-all stops every approved, launching, live and paused ad in one save", async (t) => {
	await withControls(async (db, env) => {
		const draft = await insertAd(db, 304, "draft");
		const approved = await insertAd(db, 305, "approved");
		const live = await insertAd(db, 306, "live");
		const paused = await insertAd(db, 307, "paused");
		await db.query(
			"insert into ad_control (ad_id, action, guard_reason) values ($1, 'pause', 'daily_cap')",
			[paused],
		);
		const silent = fakeMeta(t, () => "drop");
		const body = { idempotency_key: key(6) };
		await answer(await call("/stop-all", body, env), 202, {
			stopped: 3,
			pending: 2,
		});
		for (const ad of [approved, live, paused])
			assert.deepEqual(await adRow(db, ad), {
				status: "stopped",
				reason: "partner_stop_all",
				final: true,
			});
		assert.deepEqual(await adRow(db, draft), {
			status: "draft",
			reason: null,
			final: false,
		});
		assert.deepEqual(await controls(db, approved), [
			{
				action: "stop",
				by: "partner_a",
				guard_reason: null,
				outcome: "applied",
			},
		]);
		assert.deepEqual(await controls(db, paused), [
			{
				action: "pause",
				by: null,
				guard_reason: "daily_cap",
				outcome: "superseded",
			},
			{
				action: "stop",
				by: "partner_a",
				guard_reason: null,
				outcome: "pending",
			},
		]);
		assert.deepEqual(calls(silent.sent), [
			[campaignOf(306), { status: "ARCHIVED" }],
			[campaignOf(307), { status: "ARCHIVED" }],
		]);
		assert.equal(
			(
				await db.query(
					"select count(*)::int from save_receipt where idempotency_key = $1",
					[key(6)],
				)
			).rows[0]?.count,
			1,
		);

		fakeMeta(t);
		await answer(await call("/stop-all", body, env), 202, {
			stopped: 3,
			pending: 0,
		});
		await answer(
			await call("/stop-all", { idempotency_key: key(7) }, env),
			202,
			{
				stopped: 0,
				pending: 0,
			},
		);
	});
});

test("resume changes the ad only after Meta confirms and undoes an unclear answer with a pause", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2027-01-20T15:00:00Z"),
	});
	await withControls(async (db, env) => {
		const resume = (n: number) => ({
			idempotency_key: key(n),
			action: "resume",
		});
		const confirmed = await insertAd(db, 308, "paused");
		const live = await insertAd(db, 309, "live");
		const capped = await insertAd(db, 310, "paused", 5000);
		const unclear = await insertAd(db, 311, "paused");
		const silent = await insertAd(db, 312, "paused");
		const refused = await insertAd(db, 313, "paused");

		await answer(await call(`/${live}/control`, resume(10), env), 422, {
			error: "control_not_allowed",
			status: "live",
		});
		await answer(
			await call(`/${confirmed}/control`, resume(11), env, "teammate"),
			403,
			{
				error: "not_account_partner",
			},
		);
		await answer(
			await call(`/${confirmed}/control`, resume(12), {
				...env,
				META_ADS_TOKEN: "",
			}),
			503,
			{ error: "meta_ads_unavailable" },
		);
		await answer(await call(`/${capped}/control`, resume(13), env), 422, {
			error: "ad_rules",
			codes: ["daily_cap_reached"],
		});
		assert.deepEqual(await controls(db, capped), []);

		const meta = fakeMeta(t, ({ url, body }) => {
			const object = url.slice(graph.length + 1);
			const status = (body as { status: string }).status;
			if (object === campaignOf(311) && status === "ACTIVE") return "drop";
			if (object === campaignOf(312)) return "drop";
			if (object === campaignOf(313)) return "refuse";
		});
		await answer(await call(`/${confirmed}/control`, resume(14), env), 200, {
			ad_id: confirmed,
			status: "live",
		});
		assert.deepEqual(await adRow(db, confirmed), {
			status: "live",
			reason: null,
			final: false,
		});
		assert.deepEqual(await controls(db, confirmed), [
			{
				action: "resume",
				by: "partner_a",
				guard_reason: null,
				outcome: "applied",
			},
		]);
		await answer(await call(`/${confirmed}/control`, resume(14), env), 200, {
			ad_id: confirmed,
			status: "live",
		});

		for (const ad of [unclear, silent, refused])
			await answer(
				await call(`/${ad}/control`, resume(Number(ad.slice(-3))), env),
				502,
				{
					error: "meta_unconfirmed",
				},
			);
		for (const ad of [unclear, silent, refused])
			assert.deepEqual(await adRow(db, ad), {
				status: "paused",
				reason: null,
				final: false,
			});
		assert.deepEqual(await controls(db, unclear), [
			{
				action: "resume",
				by: "partner_a",
				guard_reason: null,
				outcome: "refused",
			},
		]);
		assert.deepEqual(await controls(db, silent), [
			{
				action: "resume",
				by: "partner_a",
				guard_reason: null,
				outcome: "refused",
			},
			{
				action: "pause",
				by: "partner_a",
				guard_reason: null,
				outcome: "pending",
			},
		]);
		assert.deepEqual(await controls(db, refused), [
			{
				action: "resume",
				by: "partner_a",
				guard_reason: null,
				outcome: "refused",
			},
		]);
		assert.deepEqual(calls(meta.sent), [
			[campaignOf(308), { status: "ACTIVE" }],
			[campaignOf(311), { status: "ACTIVE" }],
			[campaignOf(311), { status: "PAUSED" }],
			[campaignOf(312), { status: "ACTIVE" }],
			[campaignOf(312), { status: "PAUSED" }],
			[campaignOf(313), { status: "ACTIVE" }],
		]);

		// Only the pause is resent; a job never repeats the resume.
		const guard = fakeMeta(t);
		await runGuard(env, new Date(), new Map(), guard.fetcher);
		assert.deepEqual(calls(guard.sent), [
			[campaignOf(312), { status: "PAUSED" }],
		]);
		assert.equal((await controls(db, silent))[1]?.outcome, "applied");
	});
});

test("resume waits for a fresh spend reading, so unread spend never counts as $0", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2027-01-20T15:00:00Z"),
	});
	await withControls(async (db, env) => {
		const meta = fakeMeta(t);
		const stale = await insertAd(db, 314, "paused");
		await db.query(
			"update ad_spend_reading set read_at = '2027-01-20T13:59:00Z' where ad_id = $1",
			[stale],
		);
		const unread = await insertAd(db, 315, "paused");
		await db.query("delete from ad_spend_reading where ad_id = $1", [unread]);
		for (const [n, ad] of [
			[16, stale],
			[17, unread],
		] as const) {
			await answer(
				await call(
					`/${ad}/control`,
					{ idempotency_key: key(n), action: "resume" },
					env,
				),
				422,
				{ error: "ad_rules", codes: ["spend_unavailable"] },
			);
			assert.deepEqual(await controls(db, ad), []);
			assert.equal((await adRow(db, ad))?.status, "paused");
		}
		assert.deepEqual(meta.sent, []);
	});
});

test("resume needs a reading of today, so a fresh fetch of yesterday alone is refused and a measured $0 today is not", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2027-01-20T15:00:00Z"),
	});
	await withControls(async (db, env) => {
		const meta = fakeMeta(t);
		const yesterday = await insertAd(db, 316, "paused");
		await db.query(
			"update ad_spend_reading set day = '2027-01-19', spend_cents = 900 where ad_id = $1",
			[yesterday],
		);
		await answer(
			await call(
				`/${yesterday}/control`,
				{ idempotency_key: key(18), action: "resume" },
				env,
			),
			422,
			{ error: "ad_rules", codes: ["spend_unavailable"] },
		);
		assert.deepEqual(meta.sent, []);
		const measuredZero = await insertAd(db, 317, "paused");
		await answer(
			await call(
				`/${measuredZero}/control`,
				{ idempotency_key: key(19), action: "resume" },
				env,
			),
			200,
			{ ad_id: measuredZero, status: "live" },
		);
		assert.deepEqual(calls(meta.sent), [
			[campaignOf(317), { status: "ACTIVE" }],
		]);
	});
});

test("a pending resume replayed after its reading went stale is refused before Meta hears ACTIVE again", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2027-01-20T15:00:00Z"),
	});
	await withControls(async (db, env) => {
		const ad = await insertAd(db, 322, "paused");
		await db.query(
			"update ad_spend_reading set read_at = '2027-01-20T14:00:01Z' where ad_id = $1",
			[ad],
		);
		let atMeta!: () => void;
		const firstAtMeta = new Promise<void>((resolve) => {
			atMeta = resolve;
		});
		let release!: () => void;
		const released = new Promise<void>((resolve) => {
			release = resolve;
		});
		const sent: unknown[] = [];
		t.mock.method(
			globalThis,
			"fetch",
			async (_input: unknown, init?: RequestInit) => {
				sent.push(JSON.parse(String(init?.body)));
				if (sent.length === 1) {
					atMeta();
					await released;
				}
				return Response.json({ success: true });
			},
		);
		const body = { idempotency_key: key(322), action: "resume" };
		const first = call(`/${ad}/control`, body, env);
		await firstAtMeta;
		t.mock.timers.setTime(Date.parse("2027-01-20T15:00:02Z"));
		await answer(await call(`/${ad}/control`, body, env), 422, {
			error: "ad_rules",
			codes: ["spend_unavailable"],
		});
		assert.deepEqual(sent, [{ status: "ACTIVE" }]);
		release();
		await answer(await first, 502, { error: "meta_unconfirmed" });
		assert.equal((await adRow(db, ad))?.status, "paused");
		assert.deepEqual(sent, [{ status: "ACTIVE" }, { status: "PAUSED" }]);
		assert.deepEqual(await controls(db, ad), [
			{
				action: "resume",
				by: "partner_a",
				guard_reason: null,
				outcome: "refused",
			},
		]);
		await answer(await call(`/${ad}/control`, body, env), 502, {
			error: "meta_unconfirmed",
		});
		assert.equal(sent.length, 2, "a settled replay sends nothing");
	});
});

test("resume refuses while a stopped ad's unread spend still holds the month's ceiling", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2027-01-20T15:00:00Z"),
	});
	await withControls(async (db, env) => {
		const meta = fakeMeta(t);
		await db.query(
			"update ad_spend_ceiling set ceiling_cents = 30000 where month = '2027-01-01'",
		);
		const stopped = await insertAd(db, 323, "live");
		await db.query("delete from ad_spend_reading where ad_id = $1", [stopped]);
		await db.query(
			"update ad set status = 'stopped', reason = 'partner_stop', final_at = '2027-01-20T14:50:00Z' where id = $1",
			[stopped],
		);
		const paused = await insertAd(db, 324, "paused");
		const resume = { idempotency_key: key(24), action: "resume" };
		await answer(await call(`/${paused}/control`, resume, env), 422, {
			error: "ad_rules",
			codes: ["over_monthly_ceiling"],
		});
		assert.deepEqual(meta.sent, []);
		const read = (at: string) =>
			db.query(
				`insert into ad_spend_reading (ad_id, day, read_at, spend_cents, impressions, link_clicks)
				values ($1, '2027-01-20', $2, 1000, 10, 1)`,
				[stopped, at],
			);
		const resumeAgain = (n: number) =>
			call(
				`/${paused}/control`,
				{ idempotency_key: key(n), action: "resume" },
				env,
			);
		await db.query(
			"insert into ad_control (ad_id, action, requested_by_user_id, requested_at) values ($1, 'stop', $2, '2027-01-20T14:50:00Z')",
			[stopped, partner],
		);
		await read("2027-01-20T14:55:00Z");
		await answer(await resumeAgain(25), 422, {
			error: "ad_rules",
			codes: ["over_monthly_ceiling"],
		});
		await db.query(
			"update ad_control set outcome = 'applied', settled_at = '2027-01-20T14:57:00Z' where ad_id = $1",
			[stopped],
		);
		await answer(await resumeAgain(26), 422, {
			error: "ad_rules",
			codes: ["over_monthly_ceiling"],
		});
		assert.deepEqual(
			meta.sent,
			[],
			"the cap stays committed until a reading after Meta confirmed the stop",
		);
		await read("2027-01-20T14:58:00Z");
		await answer(await resumeAgain(27), 200, { ad_id: paused, status: "live" });
	});
});

test("an overlapping resume replay that times out never pauses an ad already moved live", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2027-01-20T15:00:00Z"),
	});
	await withControls(async (db, env) => {
		const ad = await insertAd(db, 320, "paused");
		let firstAtMeta!: () => void;
		const firstStarted = new Promise<void>((resolve) => {
			firstAtMeta = resolve;
		});
		let secondAtMeta!: () => void;
		const secondStarted = new Promise<void>((resolve) => {
			secondAtMeta = resolve;
		});
		let releaseSecond!: () => void;
		const secondReady = new Promise<void>((resolve) => {
			releaseSecond = resolve;
		});
		let seen = 0;
		const sent: { url: string; body: unknown }[] = [];
		t.mock.method(
			globalThis,
			"fetch",
			async (input: unknown, init?: RequestInit) => {
				const url = String(input);
				const body = init?.body ? JSON.parse(String(init.body)) : undefined;
				sent.push({ url, body });
				seen += 1;
				if (seen === 1) {
					firstAtMeta();
					await secondStarted;
					return Response.json({ success: true });
				}
				if (seen === 2) {
					secondAtMeta();
					await secondReady;
					throw new Error("timed out");
				}
				throw new Error(`Unexpected Meta call: ${url} ${JSON.stringify(body)}`);
			},
		);

		const body = { idempotency_key: key(320), action: "resume" };
		const first = call(`/${ad}/control`, body, env);
		await firstStarted;
		const second = call(`/${ad}/control`, body, env);
		await answer(await first, 200, { ad_id: ad, status: "live" });
		releaseSecond();
		await answer(await second, 200, { ad_id: ad, status: "live" });
		assert.deepEqual(await adRow(db, ad), {
			status: "live",
			reason: null,
			final: false,
		});
		assert.deepEqual(
			sent.map(({ body: b }) => b),
			[{ status: "ACTIVE" }, { status: "ACTIVE" }],
		);
	});
});

test("an overlapping resume replay cannot move an ad live after a timed-out resume starts undoing it", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2027-01-20T15:00:00Z"),
	});
	await withControls(async (db, env) => {
		const ad = await insertAd(db, 321, "paused");
		let firstAtMeta!: () => void;
		const firstStarted = new Promise<void>((resolve) => {
			firstAtMeta = resolve;
		});
		let secondAtMeta!: () => void;
		const secondStarted = new Promise<void>((resolve) => {
			secondAtMeta = resolve;
		});
		let pauseInFlight!: () => void;
		const pauseStarted = new Promise<void>((resolve) => {
			pauseInFlight = resolve;
		});
		let finishPause!: () => void;
		const pauseDone = new Promise<void>((resolve) => {
			finishPause = resolve;
		});
		let activeCalls = 0;
		const sent: { url: string; body: unknown }[] = [];
		t.mock.method(
			globalThis,
			"fetch",
			async (input: unknown, init?: RequestInit) => {
				const url = String(input);
				const body = init?.body ? JSON.parse(String(init.body)) : undefined;
				sent.push({ url, body });
				if ((body as { status?: string } | undefined)?.status === "ACTIVE") {
					activeCalls += 1;
					const callNumber = activeCalls;
					if (callNumber === 1) {
						firstAtMeta();
						await secondStarted;
						throw new Error("timed out");
					}
					secondAtMeta();
					// Wait until the timed-out request has started sending PAUSED.
					await pauseStarted;
					return Response.json({ success: true });
				}
				if ((body as { status?: string } | undefined)?.status === "PAUSED") {
					if (
						sent.filter(
							(s) => (s.body as { status?: string })?.status === "PAUSED",
						).length === 1
					) {
						pauseInFlight();
						await pauseDone;
					}
					return Response.json({ success: true });
				}
				throw new Error(`Unexpected Meta call: ${url} ${JSON.stringify(body)}`);
			},
		);

		const body = { idempotency_key: key(321), action: "resume" };
		const first = call(`/${ad}/control`, body, env);
		await firstStarted;
		const second = call(`/${ad}/control`, body, env);
		// Second completes while first's PAUSED is still in flight; it must see refused and undo.
		await answer(await second, 502, { error: "meta_unconfirmed" });
		finishPause();
		await answer(await first, 502, { error: "meta_unconfirmed" });
		assert.deepEqual(await adRow(db, ad), {
			status: "paused",
			reason: null,
			final: false,
		});
		assert.deepEqual(await controls(db, ad), [
			{
				action: "resume",
				by: "partner_a",
				guard_reason: null,
				outcome: "refused",
			},
		]);
		assert.deepEqual(
			sent.map(({ body: b }) => b),
			[
				{ status: "ACTIVE" },
				{ status: "ACTIVE" },
				{ status: "PAUSED" },
				{ status: "PAUSED" },
			],
		);
	});
});
