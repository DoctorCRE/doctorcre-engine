import assert from "node:assert/strict";
import { test } from "node:test";
import type pg from "pg";
import replay from "../../../docs/marketing-paid-ads/replay-fixture.json" with {
	type: "json",
};
import state from "../../../docs/marketing-paid-ads/replay-starting-state.json" with {
	type: "json",
};
import { copyTest, useFixturePartners } from "../../test-copy.ts";
import { guardAction, readSpend, runGuard, runPaidAds } from "./guard.ts";
import { insightsUrl } from "./meta-ads.ts";

test("guardAction returns the drawn action for every guard row of the replay", () => {
	const expected = new Map([
		["none", "none"],
		["retry_stop", "retry:stop"],
		["disapproved", "stop:meta_disapproved"],
		["no_ceiling", "stop:monthly_ceiling"],
		["monthly_ceiling", "stop:monthly_ceiling"],
		["lifetime_cap", "stop:lifetime_cap"],
		["daily_cap", "pause:daily_cap"],
		["paused_daily", "none"],
		["end", "end"],
		["skip_stopped", "skip"],
	]);
	const rows = replay.events.filter(({ stage }) => stage === "guard");
	assert.deepEqual(
		rows.map(({ step }) => step),
		[...expected.keys()],
	);
	for (const { step, inputs } of rows)
		assert.equal(
			guardAction(inputs as Parameters<typeof guardAction>[0]),
			expected.get(step),
			step,
		);
});

const id = (n: number) =>
	`44000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const partner = id(1);
const post = id(4);
const at = new Date("2027-01-20T15:00:00Z");
const graph = "https://graph.facebook.com/v25.0";
const campaignOf = (n: number) => String(120000000000000000n + BigInt(n));
const metaAdOf = (n: number) => String(130000000000000000n + BigInt(n));

type Sent = { method: string; url: string; body: unknown };

function fakeGraph({
	answer,
	insights = () => [],
	effective = () => "ACTIVE",
}: {
	answer?: (sent: Sent) => Response | "drop" | undefined;
	insights?: (campaign: string) => object[];
	effective?: (metaAd: string) => string;
} = {}) {
	const sent: Sent[] = [];
	const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		const method = init?.method ?? "GET";
		const body: unknown =
			typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
		const request = { method, url: url.href, body };
		sent.push(request);
		const answered = answer?.(request);
		if (answered === "drop") throw new TypeError("Example network failure");
		if (answered) return answered;
		const [, , object = "", edge] = url.pathname.split("/");
		if (edge === "insights") return Response.json({ data: insights(object) });
		if (method === "POST") return Response.json({ success: true });
		return Response.json({ id: object, effective_status: effective(object) });
	};
	return { fetcher, sent };
}

const statusCalls = (sent: Sent[]) =>
	sent
		.flatMap(({ method, url, body }) =>
			method === "POST" ? [[url.slice(graph.length + 1), body]] : [],
		)
		.sort(([a], [b]) => String(a).localeCompare(String(b)));

type Env = Parameters<typeof runGuard>[0];

async function withGuard(
	run: (db: pg.Client, env: Env, connectionString: string) => Promise<void>,
) {
	const fixture = copyTest();
	try {
		await fixture.setup();
		await useFixturePartners(fixture.db);
		await fixture.db.query(`
			set engine.job = 'old_system';
			insert into party (id, kind, name) values ('${partner}', 'person', 'Example Partner A');
			insert into app_user (id, slug) values ('${partner}', 'partner_a');
			insert into social_account (id, owner_party_id, platform, handle, platform_account_id)
			values ('${id(3)}', '${partner}', 'facebook', 'Example Partner A page', '${state.page_id}');
			insert into post (id, social_account_id, platform, format, scheduled_at, status, external_publisher, approval_reasons)
			values ('${post}', '${id(3)}', 'facebook', 'text', now() + interval '1 day', 'drafted', 'blotato', '{new_template}');
			insert into post_text (post_id, version, body) values ('${post}', 1, '${state.post_text}');
			insert into ad_spend_ceiling values ('2027-01-01', ${state.month_ceiling_cents});
		`);
		await run(
			fixture.db,
			{
				DATABASE_WRITER: { connectionString: fixture.connectionString },
				META_ADS_TOKEN: "example-ads-token",
				META_AD_ACCOUNT_ID: "act_1001",
			},
			fixture.connectionString,
		);
	} finally {
		await fixture.cleanup();
	}
}

type AdSetup = {
	status?: "live" | "paused" | "stopped";
	ends_at?: string;
	final_at?: string;
	activated_at?: string;
	readings?: [day: string, cents: number][];
};

// An ad that went live with a 20000-cent total cap and a 5000-cent daily cap.
async function liveAd(db: pg.Client, n: number, setup: AdSetup = {}) {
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
			setup.ends_at ?? state.version.ends_at,
		],
	);
	await db.query(
		"insert into ad_approval (ad_id, version, approved_by_user_id, approved_at) values ($1, 1, $2, '2027-01-08T15:00:00Z')",
		[ad, partner],
	);
	for (const status of ["approved", "launching", "live"])
		await db.query("update ad set status = $2 where id = $1", [ad, status]);
	await db.query(
		`insert into ad_handoff (ad_id, step, external_id, recorded_at)
		values ($1, 'campaign', $2, $4), ($1, 'ad', $3, $4), ($1, 'activated', $2, $4)`,
		[
			ad,
			campaignOf(n),
			metaAdOf(n),
			setup.activated_at ?? "2027-01-11T15:00:00Z",
		],
	);
	for (const [day, cents] of setup.readings ?? [])
		await db.query(
			`insert into ad_spend_reading (ad_id, day, read_at, spend_cents, impressions, link_clicks)
			values ($1, $2, '2027-01-20T14:45:00Z', $3, 10, 1)`,
			[ad, day, cents],
		);
	if (setup.status === "paused")
		await db.query("update ad set status = 'paused' where id = $1", [ad]);
	if (setup.status === "stopped")
		await db.query(
			"update ad set status = 'stopped', reason = 'partner_stop', final_at = $2 where id = $1",
			[ad, setup.final_at ?? "2027-01-19T15:00:00Z"],
		);
	await db.query("commit");
	return ad;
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
		`select action, guard_reason, requested_by_user_id is not null as by_partner, outcome
		from ad_control where ad_id = $1 order by requested_at, id`,
		[ad],
	);
	return rows;
}

test("readings save one row per day in whole cents and refuse a malformed amount", async (t) => {
	await withGuard(async (db, env) => {
		const read = await liveAd(db, 301);
		const malformed = await liveAd(db, 302);
		const recentlyStopped = await liveAd(db, 303, { status: "stopped" });
		await liveAd(db, 304, {
			status: "stopped",
			final_at: "2027-01-16T15:00:00Z",
		});
		const meta = fakeGraph({
			insights: (campaign) =>
				campaign === campaignOf(302)
					? [{ date_start: "2027-01-20", spend: "1.234" }]
					: [
							{
								date_start: "2027-01-19",
								spend: "12.34",
								impressions: "100",
								inline_link_clicks: "7",
							},
							{
								date_start: "2027-01-20",
								spend: "0.5",
								impressions: "20",
								inline_link_clicks: "0",
							},
						],
			effective: (metaAd) => (metaAd === metaAdOf(301) ? "PAUSED" : "ACTIVE"),
		});
		const warn = t.mock.method(console, "warn", () => {});

		const statuses = await readSpend(env, at, meta.fetcher);

		assert.deepEqual(
			meta.sent.map(({ url }) => url),
			[301, 302, 303].flatMap((n) => [
				insightsUrl({
					campaign_id: campaignOf(n),
					since: "2027-01-11",
					until: "2027-01-20",
				}),
				`${graph}/${metaAdOf(n)}?fields=effective_status`,
			]),
		);
		assert.deepEqual(
			[...statuses],
			[
				[read, "PAUSED"],
				[malformed, "ACTIVE"],
				[recentlyStopped, "ACTIVE"],
			],
		);
		const { rows } = await db.query(
			`select ad_id, day::text, to_jsonb(read_at)#>>'{}' as read_at, spend_cents::int, impressions::int, link_clicks::int
			from ad_spend_reading where read_at = $1 order by ad_id, day`,
			[at.toISOString()],
		);
		assert.deepEqual(
			rows,
			[read, recentlyStopped].flatMap((ad) => [
				{
					ad_id: ad,
					day: "2027-01-19",
					read_at: "2027-01-20T15:00:00+00:00",
					spend_cents: 1234,
					impressions: 100,
					link_clicks: 7,
				},
				{
					ad_id: ad,
					day: "2027-01-20",
					read_at: "2027-01-20T15:00:00+00:00",
					spend_cents: 50,
					impressions: 20,
					link_clicks: 0,
				},
			]),
		);
		assert.deepEqual(
			warn.mock.calls.map(({ arguments: args }) => args),
			[["ads_reading_rejected", { ad_id: malformed }]],
		);

		// Readings run only on 15-minute marks.
		meta.sent.length = 0;
		await runPaidAds(env, new Date("2027-01-20T15:01:00Z"), meta.fetcher);
		assert.equal(
			meta.sent.some(({ url }) => url.includes("insights")),
			false,
		);
	});
});

test("the guard stops, pauses and ends ads on the drawn readings and never undoes its pause", async () => {
	await withGuard(async (db, env) => {
		const lifetime = await liveAd(db, 305, {
			readings: [["2027-01-15", 20000]],
		});
		const daily = await liveAd(db, 306, { readings: [["2027-01-20", 5000]] });
		const ended = await liveAd(db, 307, { ends_at: "2027-01-19T15:00:00Z" });
		const pausedDaily = await liveAd(db, 308, {
			status: "paused",
			readings: [["2027-01-20", 5000]],
		});
		const quiet = await liveAd(db, 309, { readings: [["2027-01-20", 1000]] });
		const meta = fakeGraph();

		await runGuard(env, at, new Map(), meta.fetcher);

		assert.deepEqual(await adRow(db, lifetime), {
			status: "stopped",
			reason: "lifetime_cap",
			final: true,
		});
		assert.deepEqual(await controls(db, lifetime), [
			{
				action: "stop",
				guard_reason: "lifetime_cap",
				by_partner: false,
				outcome: "applied",
			},
		]);
		assert.deepEqual(await adRow(db, daily), {
			status: "paused",
			reason: null,
			final: false,
		});
		assert.deepEqual(await controls(db, daily), [
			{
				action: "pause",
				guard_reason: "daily_cap",
				by_partner: false,
				outcome: "applied",
			},
		]);
		assert.deepEqual(await adRow(db, ended), {
			status: "ended",
			reason: null,
			final: true,
		});
		assert.deepEqual(await adRow(db, pausedDaily), {
			status: "paused",
			reason: null,
			final: false,
		});
		assert.deepEqual(await adRow(db, quiet), {
			status: "live",
			reason: null,
			final: false,
		});
		assert.deepEqual(statusCalls(meta.sent), [
			[campaignOf(305), { status: "ARCHIVED" }],
			[campaignOf(306), { status: "PAUSED" }],
		]);
		assert.equal(
			(
				await db.query(
					"select external_id from ad_handoff where ad_id = $1 and step = 'archived'",
					[lifetime],
				)
			).rows[0]?.external_id,
			campaignOf(305),
		);

		// The next day starts with nothing spent, and the paused ad stays paused.
		meta.sent.length = 0;
		await runGuard(
			env,
			new Date("2027-01-21T15:00:00Z"),
			new Map(),
			meta.fetcher,
		);
		assert.equal((await adRow(db, daily))?.status, "paused");
		assert.deepEqual(statusCalls(meta.sent), []);
	});
});

test("the guard stops every ad at the monthly ceiling, without a ceiling, and when Meta disapproves", async () => {
	await withGuard(async (db, env) => {
		const first = await liveAd(db, 310, { readings: [["2027-01-18", 19000]] });
		const second = await liveAd(db, 311, {
			status: "paused",
			readings: [["2027-01-19", 19000]],
		});
		await db.query("update ad_spend_ceiling set ceiling_cents = 38000");
		await runGuard(env, at, new Map(), fakeGraph().fetcher);
		for (const ad of [first, second])
			assert.deepEqual(await adRow(db, ad), {
				status: "stopped",
				reason: "monthly_ceiling",
				final: true,
			});
	});
	await withGuard(async (db, env) => {
		const noCeiling = await liveAd(db, 312);
		await db.query("delete from ad_spend_ceiling");
		await runGuard(env, at, new Map(), fakeGraph().fetcher);
		assert.deepEqual(await adRow(db, noCeiling), {
			status: "stopped",
			reason: "monthly_ceiling",
			final: true,
		});
	});
	await withGuard(async (db, env) => {
		const disapproved = await liveAd(db, 313);
		const meta = fakeGraph({ effective: () => "DISAPPROVED" });
		await runPaidAds(env, at, meta.fetcher);
		assert.deepEqual(await adRow(db, disapproved), {
			status: "stopped",
			reason: "meta_disapproved",
			final: true,
		});
		assert.deepEqual(statusCalls(meta.sent), [
			[campaignOf(313), { status: "ARCHIVED" }],
		]);
	});
});

test("pending pauses and stops are resent each minute until Meta confirms", async () => {
	await withGuard(async (db, env) => {
		const paused = await liveAd(db, 314, { status: "paused" });
		const stopped = await liveAd(db, 315, { status: "stopped" });
		const building = id(316);
		await db.query(`
			begin;
			insert into ad (id, created_by_user_id, post_id, name) values ('${building}', '${partner}', '${post}', 'Example build');
			insert into ad_version (ad_id, version, created_by_user_id, post_id, text_version, headline,
				call_to_action, audience, placements, starts_at, ends_at, daily_cap_cents, lifetime_cap_cents)
			select '${building}', 1, created_by_user_id, post_id, 1, headline, call_to_action, audience,
				placements, starts_at, ends_at, daily_cap_cents, lifetime_cap_cents
			from ad_version where ad_id = '${paused}';
			insert into ad_approval (ad_id, version, approved_by_user_id, approved_at)
			values ('${building}', 1, '${partner}', '2027-01-08T15:00:00Z');
			update ad set status = 'approved' where id = '${building}';
			update ad set status = 'launching', launch_claimed_at = now(),
				launch_claimed_until = now() + interval '2 minutes' where id = '${building}';
			update ad set status = 'stopped', reason = 'partner_stop', final_at = now() where id = '${building}';
			insert into ad_control (ad_id, action, requested_by_user_id) values
				('${paused}', 'pause', '${partner}'), ('${stopped}', 'stop', '${partner}'),
				('${building}', 'stop', '${partner}');
			commit;
		`);
		const unanswered = fakeGraph({ answer: () => "drop" });
		await runGuard(env, at, new Map(), unanswered.fetcher);
		for (const ad of [paused, stopped, building])
			assert.equal((await controls(db, ad))[0]?.outcome, "pending", ad);
		assert.deepEqual(statusCalls(unanswered.sent), [
			[campaignOf(314), { status: "PAUSED" }],
			[campaignOf(315), { status: "ARCHIVED" }],
		]);

		const meta = fakeGraph();
		await runGuard(env, at, new Map(), meta.fetcher);
		assert.equal((await controls(db, paused))[0]?.outcome, "applied");
		assert.equal((await controls(db, stopped))[0]?.outcome, "applied");
		// The launch still holds its lease, so it may yet make a campaign to archive.
		assert.equal((await controls(db, building))[0]?.outcome, "pending");
		assert.equal((await adRow(db, paused))?.status, "paused");

		await db.query(`
			set session_replication_role = replica;
			update ad set launch_claimed_until = now() - interval '1 second' where id = '${building}';
			set session_replication_role = default;
		`);
		meta.sent.length = 0;
		await runGuard(env, at, new Map(), meta.fetcher);
		assert.equal((await controls(db, building))[0]?.outcome, "applied");
		assert.deepEqual(statusCalls(meta.sent), []);
	});
});

test("runPaidAds keeps going when one part fails", async (t) => {
	await withGuard(async (_, env, connectionString) => {
		const missing = new URL(connectionString);
		missing.pathname = "/missing_database";
		const warn = t.mock.method(console, "warn", () => {});
		await runPaidAds(
			{ ...env, DATABASE_WRITER: { connectionString: missing.href } },
			at,
			fakeGraph().fetcher,
		);
		assert.deepEqual(
			warn.mock.calls.map(({ arguments: args }) => args[0]),
			[
				"Ad launcher failed:",
				"Ad spend readings failed:",
				"Ad spend guard failed:",
			],
		);
	});
});
