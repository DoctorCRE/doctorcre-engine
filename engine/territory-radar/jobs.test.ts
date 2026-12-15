import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { URL } from "node:url";
import {
	type RadarReceipt,
	type RadarRecent,
	radarIngestBatchSchema,
	radarSourcesSchema,
} from "../../shared/territory-radar.ts";
import { copyTest } from "../test-copy.ts";
import { territoryRadarJobs } from "./jobs.ts";

const valid = radarIngestBatchSchema.parse(
	JSON.parse(
		readFileSync(
			new URL(
				"../../docs/territory-radar/replay-starting-state.json",
				import.meta.url,
			),
			"utf8",
		),
	).valid_batch,
);
const source = "civicclerk-escambiacofl";
const openHouseNoise = [
	"Hospital project open house cancelled",
	"School development office cancels community open house",
	"School office approves community open house",
];
const item = {
	fingerprint: "a".repeat(64),
	story_key: "a".repeat(64),
	source_id: source,
	external_id: "example-1",
	corridor: "pensacola",
	market_id: null,
	jurisdiction: "Example County",
	category: "medical",
	stage: "filed",
	signal_tier: 1,
	confidence: "official",
	relevance: 70,
	title: "Example clinic",
	summary: "Site plan",
	location_text: null,
	source_url: "https://records.example.test/1",
	source_name: "Example County",
	published_at: null,
	detected_at: valid.started_at,
} as const;

function post(body: unknown, env = {}) {
	return territoryRadarJobs.request(
		"/territory-radar/ingest",
		{
			method: "POST",
			headers: {
				"Engine-Job": "territory_radar",
				"content-type": "application/json",
			},
			body: JSON.stringify(body),
		},
		env,
	);
}

test("collector routes enforce the job and pin validation and unavailable responses", async () => {
	const missingJob = await territoryRadarJobs.request(
		"/territory-radar/sources",
		{},
		{},
	);
	assert.equal(missingJob.status, 403);
	assert.deepEqual(await missingJob.json(), { error: "unknown_job" });
	const invalid = await post({ schema_version: valid.schema_version });
	assert.equal(invalid.status, 400);
	assert.deepEqual(await invalid.json(), { error: "invalid_batch" });
	for (const response of [
		await post(valid),
		await territoryRadarJobs.request(
			"/territory-radar/sources",
			{
				headers: { "Engine-Job": "territory_radar" },
			},
			{},
		),
	]) {
		assert.equal(response.status, 503);
		assert.deepEqual(await response.json(), { error: "database_unavailable" });
	}
});

test("one atomic ingest saves and replays its original receipt after a later stage change", async (t) => {
	const fresh = copyTest();
	t.after(fresh.cleanup);
	await fresh.setup();
	const env = {
		DATABASE_WRITER: { connectionString: fresh.connectionString },
		DATABASE: { connectionString: fresh.connectionString },
	};
	const { db } = fresh;
	const report = {
		source_id: source,
		status: "ok",
		items_seen: 1,
		error_kind: null,
	};
	const batch = { ...valid, sources: [report], items: [item] };
	const responses = await Promise.all([post(batch, env), post(batch, env)]);
	assert.deepEqual(
		responses.map(({ status }) => status),
		[200, 200],
	);
	const receipts = await Promise.all(
		responses.map((response) => response.json<RadarReceipt>()),
	);
	const [first, replayed] = receipts.toSorted(
		(left, right) => Number(left.replayed) - Number(right.replayed),
	);
	assert.ok(first);
	assert.deepEqual(first, {
		schema_version: "territory-radar-receipt.v1",
		run_id: first.run_id,
		items_new: 1,
		items_updated: 0,
		stage_changes: 0,
		replayed: false,
	});
	assert.deepEqual(replayed, { ...first, replayed: true });

	const move = {
		...batch,
		run_key: "00000000-0000-4000-8000-000000000302",
		finished_at: "2027-01-10T23:30:00Z",
		items: [
			{ ...item, stage: "approved", detected_at: "2027-01-10T23:00:00Z" },
		],
	};
	const updated = await post(move, env);
	assert.equal(updated.status, 200);
	const moved = await updated.json<RadarReceipt>();
	assert.deepEqual(moved, {
		...first,
		run_id: moved.run_id,
		items_new: 0,
		items_updated: 1,
		stage_changes: 1,
	});
	assert.deepEqual(
		(
			await db.query(`select stage, previous_stage, stage_changed_at, detected_at,
		last_run_id from territory_radar_item`)
		).rows,
		[
			{
				stage: "approved",
				previous_stage: "filed",
				stage_changed_at: new Date(move.finished_at),
				detected_at: new Date(item.detected_at),
				last_run_id: moved.run_id,
			},
		],
	);
	assert.deepEqual(await (await post(batch, env)).json(), replayed);
	const conflict = await post({ ...batch, items: [] }, env);
	assert.equal(conflict.status, 409);
	assert.deepEqual(await conflict.json(), { error: "run_conflict" });
	for (const [unknown, reason] of [
		[{ ...item, source_id: "example-missing" }, "unknown_source"],
		[
			{ ...item, market_id: "00000000-0000-4000-8000-000000000555" },
			"unknown_market",
		],
	] as const) {
		const response = await post(
			{ ...move, run_key: crypto.randomUUID(), items: [item, unknown] },
			env,
		);
		assert.equal(response.status, 422);
		assert.deepEqual(await response.json(), { error: reason });
	}
	assert.equal(
		(await db.query("select id from territory_radar_run")).rowCount,
		2,
	);
	assert.deepEqual(
		(
			await db.query(
				`select last_run_id, last_status, last_ok_at, items_last_run
		from territory_radar_source where id = $1`,
				[source],
			)
		).rows,
		[
			{
				last_run_id: moved.run_id,
				last_status: "ok",
				last_ok_at: new Date(move.finished_at),
				items_last_run: 1,
			},
		],
	);

	await db.query(
		"update territory_radar_item set detected_at = now() - interval '46 days'",
	);
	await db.query(
		`with sample as (
		select * from territory_radar_item where fingerprint = $1
	) insert into territory_radar_item (
		fingerprint, story_key, source_id, first_run_id, last_run_id, external_id,
		corridor, jurisdiction, category, stage, signal_tier, confidence, relevance,
		title, summary, source_name, source_url, detected_at, updated_at
	) select lpad(n::text, 64, '0'), story_key, source_id, first_run_id, last_run_id,
		n::text, corridor, jurisdiction, category, stage, signal_tier, confidence, relevance,
		case when n = 5001 then 'Hospital football standouts' else n::text end, 'Clinic site plan', source_name, source_url,
		case when n = 5002 then now() - interval '46 days' else now() end, now()
	from sample cross join generate_series(1, 5002) n`,
		[item.fingerprint],
	);
	const init = { headers: { "Engine-Job": "territory_radar" } };
	const recent = await territoryRadarJobs.request(
		"/territory-radar/recent",
		init,
		env,
	);
	assert.equal(recent.status, 200);
	const list = (await recent.json<RadarRecent>()).items;
	assert.equal(list.length, 5000);
	assert.ok(
		list.every(
			({ title }: { title: string }) => /^\d+$/.test(title) && title !== "5002",
		),
	);
	await db.query(`set local engine.job = 'territory_radar';
		insert into market (name) values ('Example Market');
		insert into market_city (market_id, city) select id, 'Example Town' from market where name = 'Example Market';
		insert into market_county (market_id, county_fips) select id, '12033' from market where name = 'Example Market'`);
	const registry = await territoryRadarJobs.request(
		"/territory-radar/sources",
		init,
		env,
	);
	assert.equal(registry.status, 200);
	const sources = radarSourcesSchema.parse(await registry.json());
	const { rows: enabled } = await db.query(
		"select id from territory_radar_source where enabled order by id",
	);
	assert.deepEqual(
		sources.sources.map(({ id }) => ({ id })),
		enabled,
	);
	assert.deepEqual(
		sources.markets.find(({ name }) => name === "Example Market"),
		{
			id: sources.markets.find(({ name }) => name === "Example Market")?.id,
			name: "Example Market",
			cities: ["Example Town"],
			county_fips: ["12033"],
		},
	);
});

test("ingest filters before fingerprint dedup and preserves structured permits and land sales", async (t) => {
	const fresh = copyTest();
	t.after(fresh.cleanup);
	await fresh.setup();
	const response = await post(
		{
			...valid,
			sources: [],
			items: [
				{ ...item, title: "Hospital announces football standouts" },
				...openHouseNoise.map((title, index) => ({
					...item,
					fingerprint: String(index + 3).repeat(64),
					title,
					summary: "",
				})),
				item,
				{
					...item,
					fingerprint: "b".repeat(64),
					title: "Hospital expansion",
					relevance: 0,
				},
				{
					...item,
					fingerprint: "c".repeat(64),
					title: "School students of the month",
				},
				...[
					"nwfwmd-notices-of-receipt",
					"fdep-erp-nwd",
					"floridagio-cadastral",
				].map((source_id, i) => ({
					...item,
					fingerprint: String(i).repeat(64),
					source_id,
					category: "other",
					title: "Example Point",
					summary: "",
				})),
			],
		},
		{ DATABASE_WRITER: { connectionString: fresh.connectionString } },
	);
	assert.equal(response.status, 200);
	assert.equal((await response.json<RadarReceipt>()).items_new, 4);
	assert.deepEqual(
		(
			await fresh.db.query(
				'select title from territory_radar_item order by title collate "C"',
			)
		).rows.map((row) => row.title),
		["Example Point", "Example Point", "Example Point", "Example clinic"],
	);
});

test("a clinic cancellation retires the saved project after open-house approval", async (t) => {
	const fresh = copyTest();
	t.after(fresh.cleanup);
	await fresh.setup();
	const env = { DATABASE_WRITER: { connectionString: fresh.connectionString } };
	const save = async (title: string) => {
		const response = await post(
			{
				...valid,
				run_key: crypto.randomUUID(),
				items: [
					{
						...item,
						title,
						summary: "",
						stage: "approved",
						detected_at: new Date(Date.now() - 86_400_000).toISOString(),
					},
				],
			},
			env,
		);
		assert.equal(response.status, 200);
		return response.json<RadarReceipt>();
	};
	const recent = async () =>
		(
			await (
				await territoryRadarJobs.request(
					"/territory-radar/recent",
					{ headers: { "Engine-Job": "territory_radar" } },
					env,
				)
			).json<RadarRecent>()
		).items;
	const title = "Medical office project approved after a public open house";
	assert.equal((await save(title)).items_new, 1);
	assert.equal((await recent())[0]?.title, title);
	for (const headline of openHouseNoise) {
		await fresh.db.query("update territory_radar_item set title = $1", [
			headline,
		]);
		assert.deepEqual(await recent(), [], headline);
	}
	await fresh.db.query("update territory_radar_item set title = $1", [title]);
	assert.equal((await save("Clinic project cancelled")).stage_changes, 1);
	assert.deepEqual(
		(
			await fresh.db.query(
				"select stage, previous_stage from territory_radar_item",
			)
		).rows,
		[{ stage: "withdrawn", previous_stage: "approved" }],
	);
	assert.deepEqual(await recent(), []);
});
