import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type {
	RadarIngestItem,
	RadarReceipt,
} from "../../shared/territory-radar.ts";
import { openingBatch, opportunityDatabase } from "../opportunities/fixture.ts";
import { stageTransition } from "./ingest.ts";
import { territoryRadarJobs } from "./jobs.ts";
import {
	developmentStage,
	type LiveNeed,
	type MatchSignal,
	projectLiveMatches,
} from "./matches.ts";
import { hasDevelopmentEvidence } from "./noise.ts";

test("development evidence rejects consumer promotions and waste-service permits", async (t) => {
	for (const [title, summary] of [
		["Save $18 on a dentist-approved travel toothbrush", ""],
		["Save $60 on dental supplies", "A new product line opens for orders."],
		["30% off dental supplies", "Orders open this week."],
		["Dental care coupon announced", "The offer opens this week."],
		[
			"Example County reviews an application for a Certificate of Need for dumpsters",
			"",
		],
		["Waste Services Department", "Application for a Certificate of Need."],
		["Example County approves a commercial sanitation permit", ""],
		["County approves a wrecker and towing franchise", "Commercial permit."],
	] as const) {
		await t.test(title, () => {
			assert.equal(hasDevelopmentEvidence({ title, summary }), false);
		});
	}
});

test("development evidence keeps healthcare facility filings and commercial openings", () => {
	for (const title of [
		"Certificate of Need application: Example Hospital proposes an emergency department expansion",
		"Certificate of Need filed for an ambulatory surgery center",
		"Certificate of Need application for a senior care facility",
		"Site plan approved for an Example dental office",
		"Example medical clinic opens a second location",
		"Example grocery store opens in a new retail plaza",
	]) {
		assert.equal(hasDevelopmentEvidence({ title }), true, title);
	}
	assert.equal(
		hasDevelopmentEvidence({
			title: "Certificate of Need filed for an Example medical center",
			summary: "The site plan includes a dumpster enclosure.",
		}),
		true,
	);
});

test("a store owner's request to speak is not development evidence", () => {
	assert.equal(
		hasDevelopmentEvidence({ title: "Store owner asks to speak with council" }),
		false,
	);
});

test("headline evidence defaults to today's UTC date for an undated report", (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2026-12-16T02:10:00Z"),
	});
	assert.equal(
		hasDevelopmentEvidence({ title: "Example clinic opens on Aug. 22, 2012" }),
		false,
	);
	assert.equal(
		hasDevelopmentEvidence({ title: "Example clinic opens on Dec. 16, 2025" }),
		true,
	);
});

test("stage transitions keep earlier movement and expose a new move", () => {
	assert.deepEqual(stageTransition({ stored: null, incoming: "filed" }), {
		stage: "filed",
		previous_stage: null,
		changed: false,
	});
	assert.deepEqual(
		stageTransition({
			stored: { stage: "filed", previous_stage: null },
			incoming: "filed",
		}),
		{
			stage: "filed",
			previous_stage: null,
			changed: false,
		},
	);
	assert.deepEqual(
		stageTransition({
			stored: { stage: "filed", previous_stage: null },
			incoming: "hearing_scheduled",
		}),
		{
			stage: "hearing_scheduled",
			previous_stage: "filed",
			changed: true,
		},
	);
	assert.deepEqual(
		stageTransition({
			stored: { stage: "approved", previous_stage: "filed" },
			incoming: "approved",
		}),
		{
			stage: "approved",
			previous_stage: "filed",
			changed: false,
		},
	);
});

test("a closed development retires the story while a cancelled hearing leaves the project filed", () => {
	for (const summary of [
		"Application withdrawn",
		"Project cancelled",
		"Permit superseded",
	]) {
		assert.equal(
			developmentStage({ title: "Example site plan", summary, stage: "filed" }),
			"withdrawn",
		);
	}
	assert.equal(
		developmentStage({
			title: "Cancelled hearing for Example site plan",
			summary: "",
			stage: "filed",
		}),
		"filed",
	);
});

test("human medical uses match in both directions and honor explicit exclusions", () => {
	const signal = {
		id: "example-signal",
		story_key: "example",
		market_id: "example-market",
		corridor: "pensacola",
		category: "office",
		stage: "permitted",
		confidence: "official",
		title: "Example office project",
		summary: "Permitted use: Office only, no dental.",
		source_name: "Example County",
		source_url: "https://records.example.test/permit",
		published_at: null,
		detected_at: "2027-01-04T18:00:00Z",
	} satisfies MatchSignal;
	const need = {
		id: "example-deal",
		name: "Example Dental Search",
		market_id: "example-market",
		market_name: "Example Market",
		kind: "space_need",
		due: null,
		places: [],
		segment: null,
		use: "Dental",
	} satisfies LiveNeed;
	assert.equal(projectLiveMatches([signal], [need]), undefined);
	assert.equal(
		projectLiveMatches([signal], [{ ...need, use: "Office" }])?.targets[0]
			?.next_move,
		"visit",
	);
	for (const [reported, wanted, matches] of [
		["Medical", "Dental", true],
		["Medical", "Optometry", true],
		["Medical", "Primary care", true],
		["Medical", "Dermatology", true],
		["Dermatology", "Medical", true],
		["Optometry", "Medical", true],
		["Medical office, no dental", "Dental", false],
		["Medical office, no dental", "Optometry", true],
		["Medical office, no dental", "Medical", true],
		["Medical office excluding retail and orthodontics", "Dental", false],
		["Dental office, no medical", "Dental", false],
		["Medical", "Veterinary", false],
		["Veterinary", "Medical", false],
		["Veterinary", "Veterinary", true],
	] as const) {
		assert.equal(
			!!projectLiveMatches(
				[{ ...signal, summary: `Permitted use: ${reported}.` }],
				[{ ...need, use: wanted }],
			),
			matches,
			`${reported} for ${wanted}`,
		);
	}
});

test("two locations on one Central day keep their own signals across receipt and item replay", async (t) => {
	const db = await opportunityDatabase(t);
	const batch = openingBatch(
		{},
		{ title: "Harbor Light Pediatric Dentistry opens another clinic" },
	);
	const post = async (run_key: string) => {
		const result = await territoryRadarJobs.request(
			"/territory-radar/ingest",
			{
				method: "POST",
				headers: { "Engine-Job": "territory_radar" },
				body: JSON.stringify({ ...batch, run_key }),
			},
			{ DATABASE_WRITER: { connectionString: db.connectionString } },
		);
		assert.equal(result.status, 200);
		return result.json<{ replayed: boolean }>();
	};
	assert.equal((await post(batch.run_key)).replayed, false);
	assert.equal((await post(batch.run_key)).replayed, true);
	assert.equal((await post(randomUUID())).replayed, false);
	const { rows } = await db.db.query(`
		select s.signal_date::text, s.summary, s.source_url, s.payload, i.id
		from candidate_signal s left join territory_radar_item i on i.id::text = s.payload->>'radar_item_id'
		where s.source_id = 'territory-radar' and s.signal_kind = 'practice_location_added' order by s.source_url`);
	assert.equal(rows.length, 2);
	for (const [n, item] of batch.items.entries()) {
		const row = rows[n];
		assert.ok(row.id);
		assert.equal(row.signal_date, "2026-12-14");
		assert.equal(row.summary, item.title);
		assert.equal(row.source_url, item.source_url);
		assert.deepEqual(row.payload, {
			radar_item_id: row.id,
			fingerprint: item.fingerprint,
			corridor: item.corridor,
			stage: item.stage,
		});
	}
});

test("ingest uses the batch finish to drop stale archives and keep active developments", async (t) => {
	const db = await opportunityDatabase(t);
	const batch = openingBatch(
		...[
			"August 22, 2012",
			"July 25, 2018",
			"Sept. 14, 2021",
			"Jan 5, 2024",
			"December 15, 2025",
		].map((date) => ({ title: `Example clinic opens on ${date}` })),
		{
			title: "Example clinic opens a new wing",
			published_at: "2025-12-15T02:10:00Z",
		},
		{
			title: "Example clinic breaks ground on a new wing",
			summary: "Founded August 22, 2012.",
			published_at: "2025-12-16T02:10:00Z",
		},
		{
			title: "Certificate of Need filed for Example clinic",
			summary: "Prior docket dated October 12, 2022.",
			confidence: "official",
		},
	);
	const response = await territoryRadarJobs.request(
		"/territory-radar/ingest",
		{
			method: "POST",
			headers: { "Engine-Job": "territory_radar" },
			body: JSON.stringify({ ...batch, finished_at: "2026-12-16T02:10:00Z" }),
		},
		{ DATABASE_WRITER: { connectionString: db.connectionString } },
	);
	assert.equal(response.status, 200);
	const { run_id, items_new } = await response.json<RadarReceipt>();
	assert.equal(items_new, 2);
	const { rows } = await db.db.query<{ title: string }>(
		"select title from territory_radar_item where first_run_id = $1 order by title",
		[run_id],
	);
	assert.deepEqual(
		rows.map(({ title }) => title),
		[
			"Certificate of Need filed for Example clinic",
			"Example clinic breaks ground on a new wing",
		],
	);
});

test("ingest saves structured locations and preserves them across partial updates", async (t) => {
	const db = await opportunityDatabase(t);
	const first = {
		county_fips: "12113",
		zip: "32563",
		parcel_id: "EXAMPLE-PARCEL-A",
	};
	const second = {
		county_fips: "12091",
		zip: "32541",
		parcel_id: "EXAMPLE-PARCEL-B",
	};
	const changes = {
		county_fips: "12005",
		zip: "32401",
		parcel_id: "EXAMPLE-PARCEL-C",
	};
	const missing = { county_fips: null, zip: null, parcel_id: null };
	const collectAt = async (
		finished_at: string,
		...locations: Pick<RadarIngestItem, "county_fips" | "zip" | "parcel_id">[]
	) => {
		const batch = openingBatch(...locations);
		const result = await territoryRadarJobs.request(
			"/territory-radar/ingest",
			{
				method: "POST",
				headers: { "Engine-Job": "territory_radar" },
				body: JSON.stringify({ ...batch, finished_at }),
			},
			{ DATABASE_WRITER: { connectionString: db.connectionString } },
		);
		assert.equal(result.status, 200);
		return (
			await db.db.query(
				`
			select county_fips, zip, parcel_id,
				to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as updated_at
			from territory_radar_item where fingerprint = any($1::text[]) order by fingerprint
		`,
				[batch.items.map(({ fingerprint }) => fingerprint)],
			)
		).rows;
	};
	const initial = "2026-12-15T01:30:00Z";
	const enriched = "2026-12-15T02:00:00Z";
	assert.deepEqual(await collectAt(initial, first, {}), [
		{ ...first, updated_at: initial },
		{ ...missing, updated_at: initial },
	]);
	assert.deepEqual(await collectAt(enriched, changes, second), [
		{ ...changes, updated_at: enriched },
		{ ...second, updated_at: enriched },
	]);
	assert.deepEqual(await collectAt("2026-12-15T02:30:00Z", {}, missing), [
		{ ...changes, updated_at: enriched },
		{ ...second, updated_at: enriched },
	]);
});
