import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { copyTest } from "../test-copy.ts";
import { credentialMap } from "./credential-map.ts";
import { runMetaSync } from "./meta-sync.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const bindings = {
	DATABASE_WRITER: { connectionString },
	META_INSIGHTS_TOKEN: "synthetic-graph-token",
};
const facebook = "00000000-0000-4000-8000-000000000010";
const instagram = "00000000-0000-4000-8000-000000000011";

before(async () => {
	await setup();
	await db.query(`
		set engine.job = 'publisher';
		insert into party (id, kind, name)
			values ('00000000-0000-4000-8000-000000000001', 'company', 'Example Company'),
				('00000000-0000-4000-8000-000000000004', 'person', 'Example Partner');
		insert into app_user (id, slug) values ('00000000-0000-4000-8000-000000000004', 'partner_a');
		insert into social_account (id, platform, owner_party_id, handle, platform_account_id) values
			('00000000-0000-4000-8000-000000000002', 'facebook', '00000000-0000-4000-8000-000000000001', 'example-page', '100'),
			('00000000-0000-4000-8000-000000000003', 'instagram', '00000000-0000-4000-8000-000000000004', 'example-instagram', '200');
		insert into post (id, social_account_id, platform, format, scheduled_at, status, platform_post_id, published_at) values
			('${facebook}', '00000000-0000-4000-8000-000000000002', 'facebook', 'text', '2026-06-01T11:00Z', 'published', '100_1001', '2026-06-01T11:00Z'),
			('${instagram}', '00000000-0000-4000-8000-000000000003', 'instagram', 'photo', '2026-06-02T11:00Z', 'published', '2001', '2026-06-02T11:00Z'),
			('00000000-0000-4000-8000-000000000012', '00000000-0000-4000-8000-000000000002', 'facebook', 'text',
				'2026-05-04T10:59:59Z', 'published', '100_1002', '2026-05-04T10:59:59Z'),
			('00000000-0000-4000-8000-000000000013', '00000000-0000-4000-8000-000000000002', 'facebook', 'text',
				'2026-06-02T11:01Z', 'published', '100_1003', '2026-06-02T11:01Z');
	`);
});
after(cleanup);

const pageResponse = {
	id: "100_1001",
	comments: { data: [], summary: { total_count: 0 } },
	shares: { count: 3 },
	insights: {
		data: [
			{ name: "post_media_view", period: "lifetime", values: [{ value: 300 }] },
			{
				name: "post_reactions_by_type_total",
				period: "lifetime",
				values: [{ value: { like: 7, love: 2 } }],
			},
		],
	},
};
const mediaResponse = {
	data: [
		{ name: "views", period: "lifetime", values: [{ value: 450 }] },
		{ name: "likes", period: "lifetime", values: [{ value: 37 }] },
		{ name: "comments", period: "lifetime", values: [{ value: 1 }] },
		{ name: "shares", period: "lifetime", values: [{ value: 2 }] },
		{ name: "saved", period: "lifetime", total_value: { value: 5 } },
		{ name: "follows", period: "lifetime", values: [] },
	],
};

test("06:00 Central saves a dated Meta run, explicit reasons, and measured zeros", async () => {
	const paths: string[] = [];
	const graph: typeof fetch = async (input, init) => {
		assert.ok(input instanceof URL);
		assert.equal(input.origin, "https://graph.facebook.com");
		assert.equal(
			new Headers(init?.headers).get("Authorization"),
			"Bearer synthetic-graph-token",
		);
		assert.equal(input.searchParams.has("access_token"), false);
		paths.push(input.pathname);
		if (input.pathname === "/v25.0/100_1001") {
			assert.match(
				input.searchParams.get("fields") ?? "",
				/insights\.metric\(post_media_view,post_reactions_by_type_total,post_clicks\)\.period\(lifetime\)/,
			);
			return Response.json(pageResponse);
		}
		assert.equal(input.pathname, "/v25.0/2001/insights");
		assert.equal(
			input.searchParams.get("metric"),
			"views,likes,comments,shares,saved,follows",
		);
		return Response.json(mediaResponse);
	};
	const at = "2026-06-02T11:00:00Z";
	await runMetaSync(bindings, new Date("2026-06-02T10:45:00Z"), graph);
	assert.equal(paths.length, 0);
	await runMetaSync(bindings, new Date(at), graph);
	await runMetaSync(bindings, new Date(at), graph);
	assert.deepEqual(paths, ["/v25.0/100_1001", "/v25.0/2001/insights"]);
	const { rows } = await db.query(
		`
		select post_id, metric, value, not_measured_reason, source, changed_by_job
		from measurement where taken_at = $1 order by post_id, metric, source
	`,
		[at],
	);
	assert.deepEqual(
		rows.map(({ post_id, metric, value, not_measured_reason }) => [
			post_id,
			metric,
			value,
			not_measured_reason,
		]),
		[
			[facebook, "clicks", null, "not_shown"],
			[facebook, "comments", "0", null],
			[facebook, "reactions", "9", null],
			[facebook, "shares", "3", null],
			[facebook, "views", "300", null],
			[instagram, "comments", "1", null],
			[instagram, "follows", null, "not_shown"],
			[instagram, "reactions", "37", null],
			[instagram, "saves", "5", null],
			[instagram, "shares", "2", null],
			[instagram, "views", "450", null],
		],
	);
	assert.ok(
		rows.every(
			({ source, changed_by_job }) =>
				source === "meta_insights" && changed_by_job === "readings",
		),
	);
	const runs = await db.query(`
		select outcome, posts_read, error from metric_sync where source = 'meta_insights' and run_on = '2026-06-02' order by source, run_on
	`);
	assert.deepEqual(runs.rows, [{ outcome: "ok", posts_read: 2, error: null }]);
});

test("a missed 06:00 tick catches up at 06:30 Central and a recorded day skips Graph", async () => {
	let requests = 0;
	const graph: typeof fetch = async (input) => {
		requests++;
		assert.ok(input instanceof URL);
		return Response.json(
			input.pathname.endsWith("/insights") ? mediaResponse : pageResponse,
		);
	};
	await runMetaSync(bindings, new Date("2026-06-05T11:30:00Z"), graph);
	assert.equal(requests, 3);
	await runMetaSync(bindings, new Date("2026-06-05T11:45:00Z"), graph);
	await runMetaSync(bindings, new Date("2026-06-06T04:45:00Z"), graph);
	assert.equal(requests, 3);
	const { rows } = await db.query(`
		select outcome, started_at::text from metric_sync where source = 'meta_insights' and run_on = '2026-06-05'
	`);
	assert.deepEqual(rows, [
		{ outcome: "ok", started_at: "2026-06-05 11:30:00+00" },
	]);
});

test("a Graph error after a successful fetch records failure with zero readings", async () => {
	const at = "2026-06-03T11:00:00Z";
	let requests = 0;
	await runMetaSync(bindings, new Date(at), async () => {
		requests++;
		return requests === 1
			? Response.json(pageResponse)
			: Response.json(
					{
						error: {
							code: 190,
							error_subcode: 463,
							message: "Synthetic credential detail",
						},
					},
					{ status: 400 },
				);
	});
	assert.equal(requests, 2);
	assert.equal(
		(await db.query("select 1 from measurement where taken_at = $1", [at]))
			.rowCount,
		0,
	);
	const { rows } = await db.query(`
		select outcome, posts_read, error from metric_sync where source = 'meta_insights' and run_on = '2026-06-03' order by source, run_on
	`);
	assert.deepEqual(rows, [
		{ outcome: "failed", posts_read: 0, error: "graph_error_190_463" },
	]);
});

test("the winter run uses 12:00 UTC and records missing secret without a Graph request", async () => {
	const unexpectedGraph: typeof fetch = async () => {
		assert.fail("No Graph request expected");
	};
	await runMetaSync(
		{ DATABASE_WRITER: bindings.DATABASE_WRITER },
		new Date("2026-01-02T11:00:00Z"),
		unexpectedGraph,
	);
	await runMetaSync(
		{ DATABASE_WRITER: bindings.DATABASE_WRITER },
		new Date("2026-01-02T12:00:00Z"),
		unexpectedGraph,
	);
	const { rows } = await db.query(`
		select outcome, posts_read, error, started_at::text from metric_sync where source = 'meta_insights' and run_on = '2026-01-02' order by source, run_on
	`);
	assert.deepEqual(rows, [
		{
			outcome: "failed",
			posts_read: 0,
			error: "meta_insights_token_missing",
			started_at: "2026-01-02 12:00:00+00",
		},
	]);
});

test("Meta selects tokens by account, then owner, and keeps successful readings when a mapped account fails", async () => {
	const at = new Date("2026-06-04T11:00:00Z");
	const calls = new Map<string, string | null>();
	await runMetaSync(
		{
			...bindings,
			META_INSIGHTS_TOKENS: JSON.stringify({
				"100": "fixture-page-token",
				partner_a: "fixture-owner-token",
				default: "fixture-default-token",
			}),
		},
		at,
		async (input, init) => {
			assert.ok(input instanceof URL);
			calls.set(
				input.pathname,
				new Headers(init?.headers).get("Authorization"),
			);
			if (input.pathname.includes("/100_"))
				return Response.json({ error: { code: 190 } }, { status: 400 });
			return Response.json(mediaResponse);
		},
	);
	assert.equal(calls.get("/v25.0/100_1001"), "Bearer fixture-page-token");
	assert.equal(calls.get("/v25.0/2001/insights"), "Bearer fixture-owner-token");
	assert.deepEqual(
		(
			await db.query(
				"select owner_party_id, outcome, posts_read, error from metric_sync where source = 'meta_insights' and run_on = '2026-06-04'",
			)
		).rows,
		[
			{
				owner_party_id: null,
				outcome: "partial",
				posts_read: 1,
				error: "graph_error_190",
			},
		],
	);
	assert.deepEqual(
		(
			await db.query(
				"select distinct post_id from measurement where taken_at = $1",
				[at],
			)
		).rows,
		[{ post_id: instagram }],
	);
});

test("malformed credential maps report a warning without exposing the configured value", (t) => {
	const log = t.mock.method(console, "warn", () => {});
	assert.equal(
		credentialMap('{"example":"synthetic-private-token"'),
		undefined,
	);
	assert.equal(log.mock.callCount(), 1);
	assert.doesNotMatch(
		JSON.stringify(log.mock.calls[0]?.arguments),
		/synthetic-private-token/,
	);
});

test("a Graph deadline settles the sync as unreachable", async (t) => {
	const deadline = new AbortController();
	t.mock.method(AbortSignal, "timeout", (ms: number) => {
		assert.ok(ms > 0 && ms <= 10_000);
		return deadline.signal;
	});
	const signals: (AbortSignal | null | undefined)[] = [];
	const graph: typeof fetch = async (_url, init) => {
		signals.push(init?.signal);
		deadline.abort(new DOMException("deadline", "TimeoutError"));
		init?.signal?.throwIfAborted();
		return Response.json(pageResponse);
	};
	const runOn = "2026-06-08";
	await runMetaSync(bindings, new Date(`${runOn}T11:00:00Z`), graph);
	assert.ok(signals.length > 0);
	assert.ok(signals.every((signal) => signal?.reason?.name === "TimeoutError"));
	const { rows } = await db.query(
		"select outcome, error from metric_sync where run_on = $1",
		[runOn],
	);
	assert.deepEqual(rows, [{ outcome: "failed", error: "graph_unreachable" }]);
});
