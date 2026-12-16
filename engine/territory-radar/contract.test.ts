import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import type { ZodType } from "zod";

const contract = new URL("../../shared/territory-radar.ts", import.meta.url);

test("exports the drawn Territory Radar vocabulary, versions and constants", async () => {
	const radar: Record<string, unknown> = await import(contract.href);
	assert.deepEqual(radar.RADAR_CORRIDORS, [
		{ corridor: "pensacola", label: "Pensacola · Escambia", group: "core" },
		{
			corridor: "santa-rosa",
			label: "Pace · Milton · Gulf Breeze · Navarre",
			group: "core",
		},
		{
			corridor: "okaloosa",
			label: "Fort Walton Beach · Destin · Niceville · Crestview",
			group: "core",
		},
		{
			corridor: "south-walton",
			label: "Miramar Beach · 30A · Freeport",
			group: "core",
		},
		{
			corridor: "bay",
			label: "Panama City · Panama City Beach",
			group: "core",
		},
		{
			corridor: "eastern-shore",
			label: "Eastern Shore · Daphne · Fairhope · Spanish Fort",
			group: "core",
		},
		{
			corridor: "south-baldwin",
			label: "Orange Beach · Gulf Shores · Foley",
			group: "core",
		},
		{ corridor: "mobile", label: "Mobile", group: "core" },
		{ corridor: "tallahassee", label: "Tallahassee · Leon", group: "extended" },
		{ corridor: "dothan", label: "Dothan · Houston County", group: "extended" },
	]);
	assert.deepEqual(radar.RADAR_CATEGORY_LABELS, {
		medical: "Medical",
		mixed_use: "Mixed use",
		restaurant: "Restaurant",
		retail: "Retail",
		hospitality: "Hospitality",
		multifamily: "Housing",
		industrial: "Industrial",
		office: "Office",
		infrastructure: "Roads and utilities",
		land_sale: "Land sale",
		other: "Other",
	});
	assert.deepEqual(radar.RADAR_STAGE_LABELS, {
		rumored: "Rumored",
		announced: "Announced",
		pre_application: "Early look",
		filed: "Filed",
		hearing_scheduled: "Hearing set",
		approved: "Approved",
		permitted: "Permitted",
		under_construction: "Under construction",
		land_sold: "Land sold",
		withdrawn: "Withdrawn or denied",
	});
	assert.deepEqual(radar.RADAR_CONFIDENCE_LABELS, {
		official: "Official",
		reported: "Reported",
		rumor: "Rumor",
	});
	assert.deepEqual(radar.RADAR_SIGNAL_TIER_LABELS, {
		1: "Agendas and review committees",
		2: "Regulatory and health filings",
		3: "Land and entity records",
		4: "Local news and EDCs",
		5: "Firms and health-system news",
	});
	const labelKeys = {
		RADAR_ADAPTER_LABELS: [
			"arcgis-rest",
			"civicclerk",
			"html-index",
			"nwfwmd-json",
			"rss",
			"shpda-http",
		],
		RADAR_PARTNER_STATE_LABELS: ["dismissed", "pinned", "watching"],
	};
	for (const [name, keys] of Object.entries(labelKeys)) {
		const labels = radar[name];
		assert.ok(labels && typeof labels === "object", name);
		assert.deepEqual(Object.keys(labels).sort(), keys, name);
		for (const [key, label] of Object.entries(labels)) {
			assert.ok(typeof label === "string" && label.trim(), `${name}.${key}`);
		}
	}
	const expected = {
		RADAR_SOURCES_VERSION: "territory-radar-sources.v1",
		RADAR_RECENT_VERSION: "territory-radar-recent.v1",
		RADAR_INGEST_VERSION: "territory-radar-ingest.v1",
		RADAR_RECEIPT_VERSION: "territory-radar-receipt.v1",
		RADAR_FEED_VERSION: "territory-radar-feed.v1",
		RADAR_SNAPSHOT_VERSION: "territory-radar-snapshot.v1",
		RADAR_TOP_PICKS: 5,
		RADAR_CORRIDOR_LIMIT: 8,
		RADAR_RUMOR_LIMIT: 5,
		RADAR_BATCH_LIMIT: 2000,
		RADAR_SEND_FROM: "06:30",
		RADAR_SEND_UNTIL: "12:00",
		RADAR_COLLECTOR_STALE_HOURS: 36,
		RADAR_APP_PATH: "/territory-radar",
	};
	for (const [name, value] of Object.entries(expected)) {
		assert.equal(radar[name], value, name);
	}
});

// valid_batch from the approved replay starting state.
const validBatch = {
	schema_version: "territory-radar-ingest.v1",
	run_key: "00000000-0000-4000-8000-000000000301",
	collector_version: "territory-radar-collector.v1",
	started_at: "2027-01-04T02:00:00Z",
	finished_at: "2027-01-04T02:40:00Z",
	sources: [],
	items: [],
};

test("validates the replay ingest batch, size boundary and required item formats", async () => {
	const { radarIngestBatchSchema }: { radarIngestBatchSchema: ZodType } =
		await import(contract.href);
	assert.deepEqual(radarIngestBatchSchema.parse(validBatch), validBatch);

	const item = {
		fingerprint: "ab".repeat(32),
		story_key: "ab".repeat(32),
		source_id: "example-civicclerk",
		external_id: "1001",
		corridor: "pensacola",
		market_id: null,
		jurisdiction: "Example County",
		category: "medical",
		stage: "filed",
		signal_tier: 1,
		confidence: "official",
		relevance: 75,
		title: "Site plan: Harbor City Medical Office, Nine Mile Rd",
		summary:
			"Development review agenda item for a two-story medical office on 3.2 acres.",
		location_text: "Nine Mile Rd",
		source_url: "https://records.example.test/agenda/1001.pdf",
		source_name: "Example County development review",
		published_at: "2027-01-03T19:00:00Z",
		detected_at: "2027-01-04T02:10:00Z",
	};
	const batchWith = <Item extends typeof item>(items: Item[]) => ({
		...validBatch,
		sources: [
			{
				source_id: item.source_id,
				status: "ok",
				items_seen: items.length,
				error_kind: null,
			},
		],
		items,
	});

	const items = Array.from({ length: 2001 }, (_, index) => {
		const key = index.toString(16).padStart(64, "0");
		return {
			...item,
			fingerprint: key,
			story_key: key,
			external_id: String(1001 + index),
		};
	});
	const atLimit = batchWith(items.slice(0, 2000));
	assert.deepEqual(radarIngestBatchSchema.parse(atLimit), atLimit);
	assert.equal(
		radarIngestBatchSchema.safeParse(batchWith(items)).success,
		false,
		"2001 items",
	);

	const validBoundary = batchWith([
		{
			...item,
			title: "x".repeat(200),
			source_url: "http://records.example.test/agenda/1001.pdf",
		},
	]);
	assert.deepEqual(radarIngestBatchSchema.parse(validBoundary), validBoundary);
	for (const location of [
		{ county_fips: "01003", zip: "01234", parcel_id: "EXAMPLE-PARCEL-A" },
		{ county_fips: null, zip: null, parcel_id: null },
	]) {
		const withLocation = batchWith([{ ...item, ...location }]);
		assert.deepEqual(radarIngestBatchSchema.parse(withLocation), withLocation);
	}
	for (const [label, patch] of Object.entries({
		"short county FIPS": { county_fips: "1003" },
		"non-numeric county FIPS": { county_fips: "01X03" },
		"short ZIP": { zip: "1234" },
		"ZIP+4": { zip: "01234-5678" },
		"untrimmed parcel": { parcel_id: " EXAMPLE-PARCEL-A " },
		"empty parcel": { parcel_id: "" },
		"81-character parcel": { parcel_id: "P".repeat(81) },
		"unknown corridor": { corridor: "example-corridor" },
		"uppercase fingerprint": { fingerprint: "AB".repeat(32) },
		"short fingerprint": { fingerprint: "a".repeat(63) },
		"long fingerprint": { fingerprint: "a".repeat(65) },
		"non-hex fingerprint": { fingerprint: "g".repeat(64) },
		"201-character title": { title: "x".repeat(201) },
		"non-HTTP source URL": {
			source_url: "ftp://records.example.test/agenda/1001.pdf",
		},
	})) {
		assert.equal(
			radarIngestBatchSchema.safeParse(batchWith([{ ...item, ...patch }]))
				.success,
			false,
			label,
		);
	}
});

test("validates the six adapter parameter shapes and requires a CivicClerk tenant", async () => {
	const { radarSourcesSchema }: { radarSourcesSchema: ZodType } = await import(
		contract.href
	);
	const registry = {
		schema_version: "territory-radar-sources.v1",
		sources: [
			{
				adapter: "civicclerk",
				params: { tenant: "examplecounty", category_ids: [3, 17] },
				signal_tier: 1,
				default_confidence: "official",
				url: "https://records.example.test/v1/Events",
			},
			{
				adapter: "nwfwmd-json",
				params: {},
				signal_tier: 2,
				default_confidence: "official",
				url: "https://permits.example.test/notices",
			},
			{
				adapter: "arcgis-rest",
				params: {
					layer_url: "https://maps.example.test/FeatureServer/0",
					where: "STATUS = 'Filed'",
					out_fields: ["ID", "TITLE"],
					page_size: 500,
					cap_records: 1200,
				},
				signal_tier: 2,
				default_confidence: "official",
				url: "https://maps.example.test/FeatureServer/0/query",
			},
			{
				adapter: "rss",
				params: { strip_publisher: true },
				signal_tier: 4,
				default_confidence: "reported",
				url: "https://news.example.test/feed.xml",
			},
			{
				adapter: "html-index",
				params: { link_pattern: "agenda-[0-9]+[.]pdf$" },
				signal_tier: 1,
				default_confidence: "official",
				url: "https://records.example.test/agendas",
			},
			{
				adapter: "shpda-http",
				params: {},
				signal_tier: 2,
				default_confidence: "official",
				url: "http://health-planning.example.test/announcements",
			},
		].map((source) => ({
			id: `example-${source.adapter}`,
			name: `Example ${source.adapter} source`,
			jurisdiction: "Example County",
			corridors: ["pensacola"],
			...source,
		})),
		markets: [
			{
				id: "00000000-0000-4000-8000-000000000401",
				name: "Example Market",
				cities: ["Pensacola"],
				county_fips: ["12033"],
			},
		],
	};
	assert.deepEqual(radarSourcesSchema.parse(registry), registry);
	const missingTenant = {
		...registry,
		sources: registry.sources.map((source) =>
			source.adapter === "civicclerk"
				? { ...source, params: { category_ids: [3, 17] } }
				: source,
		),
	};
	assert.equal(radarSourcesSchema.safeParse(missingTenant).success, false);
});

test("type-checks the partner A replay snapshot and its lead item in the feed", async () => {
	// snapshot.partner_a from the approved replay's expected results.
	const snapshot = {
		schema_version: "territory-radar-snapshot.v1",
		week_of: "2027-01-04",
		window: {
			from: "2026-12-28T12:30:00Z",
			to: "2027-01-04T12:30:00Z",
		},
		collector: {
			last_run_finished_at: "2027-01-04T02:40:00Z",
			missing: false,
		},
		top: [
			{
				item_id: "00000000-0000-4000-8000-000000000201",
				title: "Site plan: Harbor City Medical Office, Nine Mile Rd",
				summary:
					"Development review agenda item for a two-story medical office on 3.2 acres.",
				corridor: "pensacola",
				category: "medical",
				stage: "filed",
				previous_stage: null,
				confidence: "official",
				signal_tier: 1,
				relevance: 75,
				source_name: "Example County development review",
				source_url: "https://records.example.test/agenda/1001.pdf",
				published_at: "2027-01-06T19:00:00Z",
				corroborations: 1,
				my_state: "watching",
			},
			{
				item_id: "00000000-0000-4000-8000-000000000204",
				title: "Certificate of Need application: Example Surgery Center",
				summary: "Letter of intent for a two-room ambulatory surgery center.",
				corridor: "eastern-shore",
				category: "medical",
				stage: "filed",
				previous_stage: null,
				confidence: "official",
				signal_tier: 2,
				relevance: 65,
				source_name: "Example State health planning notices",
				source_url: "http://health-planning.example.test/con/2027-001",
				published_at: "2026-12-31T15:00:00Z",
				corroborations: 0,
				my_state: null,
			},
			{
				item_id: "00000000-0000-4000-8000-000000000205",
				title: "ERP Individual: Example Pointe retail outparcels",
				summary:
					"Stormwater permit application for retail outparcels on 14 acres.",
				corridor: "okaloosa",
				category: "retail",
				stage: "filed",
				previous_stage: null,
				confidence: "official",
				signal_tier: 2,
				relevance: 55,
				source_name: "Example water district notices",
				source_url: "https://permits.example.test/notices/NW-2027-0001",
				published_at: "2026-12-29T00:00:00Z",
				corroborations: 0,
				my_state: null,
			},
			{
				item_id: "00000000-0000-4000-8000-000000000208",
				title: "Technical review: Example Coffee drive-thru",
				summary: "Technical review committee look at a drive-thru coffee shop.",
				corridor: "bay",
				category: "restaurant",
				stage: "pre_application",
				previous_stage: null,
				confidence: "official",
				signal_tier: 1,
				relevance: 50,
				source_name: "Example City technical review",
				source_url: "https://records.example.test/agenda/2002.pdf",
				published_at: "2027-01-05T15:00:00Z",
				corroborations: 0,
				my_state: null,
			},
			{
				item_id: "00000000-0000-4000-8000-000000000203",
				title: "County approves rezoning for Example Bay apartments",
				summary: "Commissioners approved 240 apartment units on 18 acres.",
				corridor: "santa-rosa",
				category: "multifamily",
				stage: "approved",
				previous_stage: "filed",
				confidence: "reported",
				signal_tier: 4,
				relevance: 50,
				source_name: "Example Coast News",
				source_url: "https://news.example.test/example-bay-apartments",
				published_at: "2026-12-30T16:00:00Z",
				corroborations: 0,
				my_state: null,
			},
		],
		corridors: [
			{
				corridor: "mobile",
				label: "Mobile",
				group: "core",
				items: [
					{
						item_id: "00000000-0000-4000-8000-000000000207",
						title: "Example Tower office renovation announced",
						summary:
							"Owners announced a renovation of the downtown office tower.",
						corridor: "mobile",
						category: "office",
						stage: "announced",
						previous_stage: null,
						confidence: "reported",
						signal_tier: 4,
						relevance: 30,
						source_name: "Example Bay TV",
						source_url: "https://tv.example.test/example-tower",
						published_at: "2027-01-02T22:00:00Z",
						corroborations: 0,
						my_state: null,
					},
				],
				more: 0,
			},
			{
				corridor: "dothan",
				label: "Dothan · Houston County",
				group: "extended",
				items: [
					{
						item_id: "00000000-0000-4000-8000-000000000210",
						title: "Example Farms sells 40 acres on the bypass",
						summary: "Forty acres sold for future commercial use.",
						corridor: "dothan",
						category: "land_sale",
						stage: "land_sold",
						previous_stage: null,
						confidence: "reported",
						signal_tier: 5,
						relevance: 20,
						source_name: "Example land brokerage news",
						source_url: "https://cre.example.test/example-farms",
						published_at: "2026-12-31T18:00:00Z",
						corroborations: 0,
						my_state: "pinned",
					},
				],
				more: 0,
			},
		],
		rumor_watch: [
			{
				item_id: "00000000-0000-4000-8000-000000000206",
				title: "Rumor: grocery chain eyeing Example Plaza site",
				summary:
					"Sources say a grocery store could be coming to the corner lot.",
				corridor: "pensacola",
				category: "retail",
				stage: "rumored",
				previous_stage: null,
				confidence: "rumor",
				signal_tier: 4,
				relevance: 30,
				source_name: "Example local blog",
				source_url: "https://blog.example.test/grocery-rumor",
				published_at: "2027-01-03T13:00:00Z",
				corroborations: 0,
				my_state: null,
			},
		],
		counts: {
			stories: 8,
			items: 9,
			stage_changes: 1,
		},
	};
	const [lead] = snapshot.top;
	assert.ok(lead);
	const feed = {
		schema_version: "territory-radar-feed.v1",
		items: [
			{
				id: lead.item_id,
				story_key: "1".repeat(64),
				source_id: "example-civicclerk",
				source_name: lead.source_name,
				source_url: lead.source_url,
				corridor: lead.corridor,
				market_id: null,
				jurisdiction: "Example County",
				category: lead.category,
				stage: lead.stage,
				previous_stage: lead.previous_stage,
				stage_changed_at: null,
				confidence: lead.confidence,
				signal_tier: lead.signal_tier,
				relevance: lead.relevance,
				title: lead.title,
				summary: lead.summary,
				location_text: "Nine Mile Rd",
				published_at: lead.published_at,
				detected_at: "2027-01-04T02:10:00Z",
				my_state: lead.my_state,
			},
		],
		next_before: null,
		sources: {
			enabled: 54,
			ok_last_run: 53,
			failed_last_run: 1,
			last_run_finished_at: snapshot.collector.last_run_finished_at,
		},
	};

	// Compile inside the case so the test runs on the base where these types are absent.
	await using scratch = await mkdtempDisposable(
		join(tmpdir(), "radar-contract-"),
	);
	const fixture = join(scratch.path, "partner-a.ts");
	await writeFile(
		fixture,
		`
import type { RadarFeed, RadarSnapshot } from ${JSON.stringify(fileURLToPath(contract))};
export const feed = ${JSON.stringify(feed)} satisfies RadarFeed;
export const snapshot = ${JSON.stringify(snapshot)} satisfies RadarSnapshot;
`,
	);
	const tsc = fileURLToPath(
		new URL("./bin/tsc", import.meta.resolve("typescript/package.json")),
	);
	const result = spawnSync(
		process.execPath,
		[
			tsc,
			"--ignoreConfig",
			"--noEmit",
			"--strict",
			"--skipLibCheck",
			"--module",
			"preserve",
			"--moduleResolution",
			"bundler",
			"--allowImportingTsExtensions",
			fixture,
		],
		{ encoding: "utf8" },
	);
	assert.ifError(result.error);
	assert.equal(result.status, 0, result.stdout + result.stderr);
});
