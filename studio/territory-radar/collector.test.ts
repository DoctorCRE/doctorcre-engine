import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { URL } from "node:url";
import expected from "../../docs/territory-radar/expected-results.json" with {
	type: "json",
};
import fixture from "../../docs/territory-radar/replay-fixture.json" with {
	type: "json",
};
import startingState from "../../docs/territory-radar/replay-starting-state.json" with {
	type: "json",
};
import {
	type RadarRecent,
	type RadarSource,
	type RadarSources,
	radarIngestBatchSchema,
} from "../../shared/territory-radar.ts";

const replayExports = {
	classifySignal: async () => (await import("./classify.ts")).classifySignal,
	fingerprintFor: async () => (await import("./dedupe.ts")).fingerprintFor,
	dedupeBatch: async () => (await import("./dedupe.ts")).dedupeBatch,
};

function owns<Key extends string, Value extends object>(
	object: Value,
	key: Key,
): key is Key & keyof Value {
	return Object.hasOwn(object, key);
}

for (const event of fixture.events) {
	if (event.stage !== "classify" && event.stage !== "dedupe") continue;
	const name = event.export;
	const step = `${event.stage}.${event.step}`;
	assert.ok(name && owns(replayExports, name) && owns(expected, step));
	const load = replayExports[name];
	test(`replay ${step}`, async () => {
		const run = await load();
		const input = Object.fromEntries(
			Object.entries(event.inputs).map(([key, value]) => {
				if (typeof value === "object" && value && "$state" in value) {
					assert.ok(
						typeof value.$state === "string" &&
							owns(startingState, value.$state),
					);
					return [key, startingState[value.$state]];
				}
				return [key, value];
			}),
		);
		const result: unknown = Reflect.apply(run, undefined, [
			input,
			startingState,
		]);
		assert.equal(
			typeof result === "string" ? result : JSON.stringify(result),
			expected[step],
		);
	});
}

const market = {
	id: "00000000-0000-4000-8000-000000000108",
	name: "Example Metro",
	cities: ["Daphne", "Example Point"],
	county_fips: ["01003"],
};
const markets = [market];
const source = {
	id: "example-regional-feed",
	name: "Example Gazette",
	jurisdiction: "Example Region",
	corridors: ["eastern-shore", "south-baldwin"],
	url: "https://feed.example.test/news",
	adapter: "rss",
	params: { strip_publisher: false },
	signal_tier: 4,
	default_confidence: "reported",
} satisfies RadarSource;

test("places signals by source, registry city, or registry county", async () => {
	const { placeSignal } = await import("./place.ts");
	assert.deepEqual(
		placeSignal({ source: { corridors: ["bay"] }, signal: {}, markets }),
		{
			corridor: "bay",
			market_id: null,
			county_fips: "12005",
			zip: null,
		},
	);
	assert.deepEqual(
		placeSignal({ source, signal: { city: " example point " }, markets }),
		{
			corridor: "eastern-shore",
			market_id: market.id,
			county_fips: "01003",
			zip: null,
		},
	);
	assert.deepEqual(
		placeSignal({
			source: { corridors: ["eastern-shore", "mobile"] },
			signal: { county: "01003" },
			markets,
		}),
		{
			corridor: "eastern-shore",
			market_id: market.id,
			county_fips: "01003",
			zip: null,
		},
	);
	assert.deepEqual(
		placeSignal({
			source,
			signal: { city: "Foley", county: "Baldwin County" },
			markets,
		}),
		{
			corridor: "south-baldwin",
			market_id: market.id,
			county_fips: "01003",
			zip: null,
		},
	);
	assert.equal(
		placeSignal({ source, signal: { city: "Elsewhere" }, markets }),
		null,
	);
	assert.equal(
		placeSignal({ source, signal: { county: "01003" }, markets }),
		null,
	);
});

test("uses ArcGIS ZIP5 for county placement when a city is unavailable", async () => {
	const { placeSignal } = await import("./place.ts");
	const bayMarket = {
		id: market.id,
		name: "Example Bay",
		cities: ["Panama City"],
		county_fips: ["12005"],
	};
	const source = { corridors: ["bay", "okaloosa"] } satisfies Pick<
		RadarSource,
		"corridors"
	>;
	for (const zip of ["32401", " 32401-4321 "]) {
		assert.deepEqual(
			placeSignal({ source, signal: { zip }, markets: [bayMarket] }),
			{
				corridor: "bay",
				market_id: bayMarket.id,
				county_fips: "12005",
				zip: "32401",
			},
		);
	}
	assert.equal(
		placeSignal({ source, signal: { zip: "12345" }, markets: [bayMarket] }),
		null,
	);
	assert.deepEqual(
		placeSignal({
			source: { corridors: ["bay"] },
			signal: {
				jurisdiction: "Example Region",
				zip: "32401-432",
				title: "Example lot 32401",
			},
			markets: [bayMarket],
		}),
		{ corridor: "bay", market_id: null, county_fips: "12005", zip: null },
	);
});

const publicLookup = async () => [{ address: "93.184.216.34" }];

const config = {
	ENGINE_ORIGIN: "https://engine.example.test/",
	ENGINE_ACCESS_CLIENT_ID: "fixture-id",
	ENGINE_ACCESS_CLIENT_SECRET: "fixture-secret",
};
const instant = Date.parse("2027-01-04T02:00:00Z");
const emptyReceipt = {
	schema_version: "territory-radar-receipt.v1",
	run_id: "00000000-0000-4000-8000-000000000107",
	items_new: 0,
	items_updated: 0,
	stage_changes: 0,
	replayed: false,
};

test("the weekly collector posts a cadastral sale with county FIPS, ZIP and parcel", async () => {
	const { runWeekly } = await import("./runtime.ts");
	const url = "https://gis.example.test/0";
	const parcels = [" EXAMPLE-PARCEL-A ", "P".repeat(81), "   "];
	const registry = {
		schema_version: "territory-radar-sources.v1",
		sources: [
			{
				...source,
				id: "floridagio-cadastral",
				adapter: "arcgis-rest",
				corridors: ["bay", "okaloosa"],
				url,
				params: {
					layer_url: url,
					where: "CO_NO = 13 AND DOR_UC = 10",
					out_fields: ["OBJECTID", "CO_NO", "DOR_UC", "PHY_ZIPCD", "PARCEL_ID"],
					page_size: 100,
					cap_records: 100,
				},
			},
		],
		markets: [],
	} satisfies RadarSources;
	const bodies: string[] = [];
	const fetcher: typeof fetch = async (input, init) => {
		const request = new Request(input, init);
		switch (new URL(request.url).pathname) {
			case "/0":
				return Response.json({ maxRecordCount: 100 });
			case "/0/query":
				return Response.json({
					features: parcels.map((PARCEL_ID, index) => ({
						attributes: {
							OBJECTID: index + 1,
							CO_NO: 13,
							DOR_UC: 10,
							PHY_ZIPCD: "32401-4321",
							PHY_ADDR1: `${index + 10} EXAMPLE ROAD`,
							PARCEL_ID,
						},
					})),
				});
			case "/jobs/territory-radar/sources":
				return Response.json(registry);
			case "/jobs/territory-radar/recent":
				return Response.json({
					schema_version: "territory-radar-recent.v1",
					items: [],
				});
			case "/jobs/territory-radar/ingest":
				bodies.push(await request.text());
				return Response.json(emptyReceipt);
			default:
				assert.fail(request.url);
		}
	};
	await runWeekly({
		env: config,
		fetcher,
		lookup: publicLookup,
		now: () => instant,
	});
	assert.equal(bodies.length, 1);
	const batch = radarIngestBatchSchema.parse(JSON.parse(bodies[0] ?? ""));
	assert.partialDeepStrictEqual(
		batch.items,
		["EXAMPLE-PARCEL-A", "P".repeat(80), null].map((parcel_id, index) => ({
			external_id: String(index + 1),
			county_fips: "12005",
			zip: "32401",
			parcel_id,
		})),
	);
});

test("the weekly collector reports a partial-county cadastral failure as failed while keeping healthy-county sales", async () => {
	const { runWeekly } = await import("./runtime.ts");
	const url = "https://gis.example.test/0";
	const registry = {
		schema_version: "territory-radar-sources.v1",
		sources: [
			{
				...source,
				id: "floridagio-cadastral",
				adapter: "arcgis-rest",
				corridors: ["bay", "okaloosa"],
				url,
				params: {
					layer_url: url,
					where: "CO_NO IN (13, 27) AND DOR_UC = 10",
					out_fields: ["OBJECTID", "CO_NO", "DOR_UC", "PHY_ZIPCD", "PARCEL_ID"],
					page_size: 100,
					cap_records: 100,
				},
			},
		],
		markets: [],
	} satisfies RadarSources;
	const bodies: string[] = [];
	const fetcher: typeof fetch = async (input, init) => {
		const request = new Request(input, init);
		const parsed = new URL(request.url);
		switch (parsed.pathname) {
			case "/0":
				return Response.json({ maxRecordCount: 100 });
			case "/0/query":
				if (parsed.searchParams.get("where")?.startsWith("CO_NO = 27")) {
					return Response.json({ error: { code: 504, message: "Timeout" } });
				}
				return Response.json({
					features: [
						{
							attributes: {
								OBJECTID: 1,
								CO_NO: 13,
								DOR_UC: 10,
								PHY_ZIPCD: "32401",
								PARCEL_ID: "EXAMPLE-PARCEL-OK",
								PHY_ADDR1: "123 EXAMPLE ROAD",
							},
						},
					],
				});
			case "/jobs/territory-radar/sources":
				return Response.json(registry);
			case "/jobs/territory-radar/recent":
				return Response.json({
					schema_version: "territory-radar-recent.v1",
					items: [],
				});
			case "/jobs/territory-radar/ingest":
				bodies.push(await request.text());
				return Response.json(emptyReceipt);
			default:
				assert.fail(request.url);
		}
	};
	await runWeekly({
		env: config,
		fetcher,
		lookup: publicLookup,
		now: () => instant,
		sleep: async () => {},
	});
	assert.equal(bodies.length, 1);
	const batch = radarIngestBatchSchema.parse(JSON.parse(bodies[0] ?? ""));
	assert.deepEqual(batch.sources, [
		{
			source_id: "floridagio-cadastral",
			status: "failed",
			error_kind: "timeout",
			items_seen: 1,
		},
	]);
	assert.partialDeepStrictEqual(batch.items, [
		{
			external_id: "1",
			county_fips: "12005",
			zip: "32401",
			parcel_id: "EXAMPLE-PARCEL-OK",
		},
	]);
});

test("runs the weekly collector and groups a moved item with two other signals", async () => {
	const { runWeekly } = await import("./runtime.ts");
	const { fingerprintFor } = await import("./dedupe.ts");
	const fingerprint = (external_id: string) =>
		fingerprintFor({ source_id: source.id, external_id });
	const title = "Daphne approves Example Pointe medical clinic";
	const duplicate =
		"<item><guid>2</guid><title>Ignored duplicate</title><link>https://news.example.test/2</link></item>";
	const news = `<rss><channel>
${Array.from({ length: 2000 }, (_, i) => `<item><guid>noise-${i}</guid><title>Daphne hospital sports standouts</title><link>https://news.example.test/noise/${i}</link></item>`).join("")}
		<item><guid>1</guid><title>${title}</title><link>https://news.example.test/1</link></item>
		<item><guid>2</guid><title>${title}</title><link>https://news.example.test/2</link></item>
		${duplicate}
		<item><guid>3</guid><title>Unplaced project</title><link>https://news.example.test/3</link></item>
		<item><guid>4</guid><title>449.2.2 Daphne hospital exits</title><link>https://news.example.test/4</link></item>
	</channel></rss>`;
	const registry: RadarSources = {
		schema_version: "territory-radar-sources.v1",
		sources: [source],
		markets,
	};
	const story_key = "c".repeat(64);
	const recent: RadarRecent = {
		schema_version: "territory-radar-recent.v1",
		items: [
			{
				fingerprint: fingerprint("1"),
				story_key,
				corridor: "eastern-shore",
				title,
				stage: "filed",
			},
			{
				fingerprint: "b".repeat(64),
				story_key,
				corridor: "eastern-shore",
				title,
				stage: "approved",
			},
		],
	};
	const requests: string[] = [];
	const bodies: string[] = [];
	const sentValidators = new Map([[source.id, { etag: '"before"' }]]);
	const fetcher: typeof fetch = async (input, init) => {
		const request = new Request(input, init);
		const { pathname, hostname } = new URL(request.url);
		requests.push(`${request.method} ${hostname}${pathname}`);
		if (request.url === source.url) {
			assert.equal(request.headers.get("if-none-match"), '"before"');
			assert.equal(request.headers.get("engine-job"), null);
			assert.equal(request.headers.get("cf-access-client-secret"), null);
			return new Response(news, { headers: { etag: '"after"' } });
		}
		assert.equal(hostname, "engine.example.test");
		assert.equal(
			request.headers.get("cf-access-client-id"),
			config.ENGINE_ACCESS_CLIENT_ID,
		);
		assert.equal(
			request.headers.get("cf-access-client-secret"),
			config.ENGINE_ACCESS_CLIENT_SECRET,
		);
		assert.equal(request.headers.get("engine-job"), "territory_radar");
		switch (pathname) {
			case "/jobs/territory-radar/sources":
				return Response.json(registry);
			case "/jobs/territory-radar/recent":
				return Response.json(recent);
			case "/jobs/territory-radar/ingest":
				assert.deepEqual(sentValidators.get(source.id), { etag: '"before"' });
				bodies.push(await request.text());
				return Response.json({
					...emptyReceipt,
					items_new: 1,
					items_updated: 1,
					stage_changes: 1,
				});
			default:
				assert.fail(request.url);
		}
	};
	await runWeekly({
		env: config,
		fetcher,
		lookup: publicLookup,
		now: () => instant,
		validators: sentValidators,
	});
	assert.deepEqual(requests, [
		"GET engine.example.test/jobs/territory-radar/sources",
		"GET feed.example.test/news",
		"GET engine.example.test/jobs/territory-radar/recent",
		"POST engine.example.test/jobs/territory-radar/ingest",
	]);
	assert.equal(bodies.length, 1);
	const batch = radarIngestBatchSchema.parse(JSON.parse(bodies[0] ?? ""));
	assert.equal(batch.collector_version, "territory-radar-collector.v1");
	assert.deepEqual(batch.sources, [
		{ source_id: source.id, status: "ok", items_seen: 2005, error_kind: null },
	]);
	assert.partialDeepStrictEqual(batch.items, [
		{
			fingerprint: fingerprint("1"),
			story_key,
			market_id: market.id,
			stage: "approved",
			relevance: 70,
		},
		{
			fingerprint: fingerprint("2"),
			story_key,
			market_id: market.id,
			stage: "approved",
			relevance: 55,
		},
	]);
	assert.equal(batch.items.length, 2);
	assert.deepEqual(sentValidators.get(source.id), { etag: '"after"' });
});

test("the weekly collector drops building codes and keeps older dates in official index links", async () => {
	const { runWeekly } = await import("./runtime.ts");
	const index = {
		...source,
		id: "example-index",
		url: "https://records.example.test/meetings/",
		adapter: "html-index",
		default_confidence: "official",
		params: { link_pattern: "/items/" },
		corridors: ["eastern-shore"],
	} satisfies RadarSource;
	const project =
		"4.1. Example Medical Plaza clinic site plan from October 12, 2022";
	const page = [
		"449.2.2. Hospital occupancy separation",
		"453.22.6.3. Hospital emergency power requirements",
		"4.1. 449.2.2 Hospital occupancy separation",
		"6.2) Sec. 54-12 Retail parking standards",
		project,
	]
		.map((title, at) => `<a href="/items/${at}">${title}</a>`)
		.join("");
	const bodies: string[] = [];
	const fetcher: typeof fetch = async (input, init) => {
		const request = new Request(input, init);
		if (request.url === index.url) return new Response(page);
		switch (new URL(request.url).pathname) {
			case "/jobs/territory-radar/sources":
				return Response.json({
					schema_version: "territory-radar-sources.v1",
					sources: [index],
					markets,
				} satisfies RadarSources);
			case "/jobs/territory-radar/recent":
				return Response.json({
					schema_version: "territory-radar-recent.v1",
					items: [],
				});
			case "/jobs/territory-radar/ingest":
				bodies.push(await request.text());
				return Response.json(emptyReceipt);
			default:
				assert.fail(request.url);
		}
	};
	await runWeekly({
		env: config,
		fetcher,
		lookup: publicLookup,
		now: () => instant,
		validators: new Map(),
	});
	const batch = radarIngestBatchSchema.parse(JSON.parse(bodies[0] ?? ""));
	assert.deepEqual(
		batch.items.map(({ title }) => title),
		[project],
	);
});

test("the weekly collector keeps a fresh publication citing an older date", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2028-01-04T02:00:00Z"),
	});
	const { runWeekly } = await import("./runtime.ts");
	const publishedAt = "2026-12-15T02:00:00Z";
	const fresh =
		"Founded August 22, 2012, Example clinic breaks ground on a new wing";
	const atCutoff = "Example clinic opens a west wing on January 4, 2026";
	const entries = [
		{ title: fresh, date: "Tue, 15 Dec 2026 02:00:00 GMT" },
		{ title: "Example clinic opens a second building on August 22, 2012" },
		{ title: "Example clinic opens an east wing on January 2, 2026" },
		{ title: atCutoff },
	];
	const rss = `<rss version="2.0"><channel>${entries
		.map(
			({ title, date }, at) => `
		<item><title>${title}</title>
		<link>https://feed.example.test/story/${at}</link><guid>${at}</guid>
		${date ? `<pubDate>${date}</pubDate>` : ""}</item>`,
		)
		.join("")}</channel></rss>`;
	const bodies: string[] = [];
	await runWeekly({
		env: config,
		now: () => instant,
		lookup: publicLookup,
		fetcher: async (input, init) => {
			const request = new Request(input, init);
			if (request.url === source.url) return new Response(rss);
			switch (new URL(request.url).pathname) {
				case "/jobs/territory-radar/sources":
					return Response.json({
						schema_version: "territory-radar-sources.v1",
						sources: [{ ...source, corridors: ["eastern-shore"] }],
						markets,
					} satisfies RadarSources);
				case "/jobs/territory-radar/recent":
					return Response.json({
						schema_version: "territory-radar-recent.v1",
						items: [],
					});
				case "/jobs/territory-radar/ingest":
					bodies.push(await request.text());
					return Response.json(emptyReceipt);
				default:
					assert.fail(request.url);
			}
		},
	});
	const batch = radarIngestBatchSchema.parse(JSON.parse(bodies[0] ?? ""));
	assert.deepEqual(
		batch.items.map(({ title, published_at }) => [title, published_at]),
		[
			[fresh, publishedAt],
			[atCutoff, null],
		],
	);
	assert.ok(batch.items.every(({ relevance }) => relevance > 0));
});

test("retries a network failure exactly three times with the original body and run key", async () => {
	const { runWeekly } = await import("./runtime.ts");
	const bodies: string[] = [];
	const waits: number[] = [];
	const fetcher: typeof fetch = async (input, init) => {
		const request = new Request(input, init);
		assert.equal(request.headers.get("engine-job"), "territory_radar");
		assert.equal(
			request.headers.get("cf-access-client-id"),
			config.ENGINE_ACCESS_CLIENT_ID,
		);
		assert.equal(
			request.headers.get("cf-access-client-secret"),
			config.ENGINE_ACCESS_CLIENT_SECRET,
		);
		switch (new URL(request.url).pathname) {
			case "/jobs/territory-radar/sources":
				return Response.json({
					schema_version: "territory-radar-sources.v1",
					sources: [],
					markets: [],
				});
			case "/jobs/territory-radar/recent":
				return Response.json({
					schema_version: "territory-radar-recent.v1",
					items: [],
				});
			case "/jobs/territory-radar/ingest":
				bodies.push(await request.text());
				if (bodies.length < 4)
					throw new TypeError("simulated connection failure");
				return Response.json({ ...emptyReceipt, replayed: true });
			default:
				assert.fail(request.url);
		}
	};
	const receipt = await runWeekly({
		env: config,
		now: () => instant,
		fetcher,
		sleep: async (ms) => {
			waits.push(ms);
		},
	});
	assert.equal(receipt.replayed, true);
	assert.deepEqual(waits, [300_000, 300_000, 300_000]);
	assert.equal(bodies.length, 4);
	assert.equal(new Set(bodies).size, 1);
	radarIngestBatchSchema.parse(JSON.parse(bodies[0] ?? ""));
});

test("retries transient HTTP 5xx, 429 and 408 responses on POST and GET endpoints without retrying permanent 4xx", async () => {
	const { territoryRadarClient } = await import("./engine-client.ts");
	const { runWeekly } = await import("./runtime.ts");

	const ingestBodies: string[] = [];
	const ingestWaits: number[] = [];
	const ingestStatuses = [502, 503, 429];
	const receipt = await runWeekly({
		env: config,
		now: () => instant,
		sleep: async (ms) => {
			ingestWaits.push(ms);
		},
		fetcher: async (input, init) => {
			const request = new Request(input, init);
			switch (new URL(request.url).pathname) {
				case "/jobs/territory-radar/sources":
					return Response.json({
						schema_version: "territory-radar-sources.v1",
						sources: [],
						markets: [],
					});
				case "/jobs/territory-radar/recent":
					return Response.json({
						schema_version: "territory-radar-recent.v1",
						items: [],
					});
				case "/jobs/territory-radar/ingest": {
					ingestBodies.push(await request.text());
					const status = ingestStatuses.shift();
					if (status !== undefined)
						return new Response("upstream error", { status });
					return Response.json({ ...emptyReceipt, replayed: true });
				}
				default:
					assert.fail(request.url);
			}
		},
	});
	assert.equal(receipt.replayed, true);
	assert.deepEqual(ingestWaits, [300_000, 300_000, 300_000]);
	assert.equal(ingestBodies.length, 4);
	assert.equal(new Set(ingestBodies).size, 1);

	const getCases = [
		{
			name: "sources",
			path: "/jobs/territory-radar/sources",
			call: (client: ReturnType<typeof territoryRadarClient>) =>
				client.sources(),
			okBody: {
				schema_version: "territory-radar-sources.v1",
				sources: [],
				markets: [],
			},
			failures: [new TypeError("reset"), 503, 429] as const,
		},
		{
			name: "recent",
			path: "/jobs/territory-radar/recent",
			call: (client: ReturnType<typeof territoryRadarClient>) =>
				client.recent(),
			okBody: {
				schema_version: "territory-radar-recent.v1",
				items: [],
			},
			failures: [500, 408] as const,
		},
		{
			name: "editionInput",
			path: "/jobs/territory-radar/edition",
			call: (client: ReturnType<typeof territoryRadarClient>) =>
				client.editionInput(),
			okBody: {
				schema_version: "territory-radar-edition-input.v1",
				week_of: "2027-01-04",
				items: [],
			},
			failures: [504] as const,
		},
	];
	for (const entry of getCases) {
		const waits: number[] = [];
		const remaining = [...entry.failures];
		let attempts = 0;
		const client = territoryRadarClient(
			config,
			async (input) => {
				attempts++;
				assert.equal(new URL(String(input)).pathname, entry.path);
				const failure = remaining.shift();
				if (failure instanceof Error) throw failure;
				if (typeof failure === "number")
					return new Response("temporary", { status: failure });
				return Response.json(entry.okBody);
			},
			async (ms) => {
				waits.push(ms);
			},
		);
		await entry.call(client);
		assert.equal(attempts, entry.failures.length + 1, entry.name);
		assert.deepEqual(
			waits,
			entry.failures.map(() => 300_000),
			entry.name,
		);
	}

	let exhaustedAttempts = 0;
	const exhaustedWaits: number[] = [];
	const failingClient = territoryRadarClient(
		config,
		async () => {
			exhaustedAttempts++;
			return new Response("unavailable", { status: 503 });
		},
		async (ms) => {
			exhaustedWaits.push(ms);
		},
	);
	await assert.rejects(failingClient.sources(), {
		message: "/jobs/territory-radar/sources returned 503",
	});
	assert.equal(exhaustedAttempts, 4);
	assert.deepEqual(exhaustedWaits, [300_000, 300_000, 300_000]);

	for (const status of [400, 401, 403, 404, 409]) {
		let attempts = 0;
		const waits: number[] = [];
		const client = territoryRadarClient(
			config,
			async () => {
				attempts++;
				return new Response("rejected", { status });
			},
			async (ms) => {
				waits.push(ms);
			},
		);
		await assert.rejects(client.recent(), {
			message: `/jobs/territory-radar/recent returned ${status}`,
		});
		assert.equal(attempts, 1, `status ${status}`);
		assert.deepEqual(waits, [], `status ${status}`);
	}
});

test("schedules the weekly runtime for Sunday at 20:00 Central on the Studio", () => {
	const plist = readFileSync(
		new URL(
			"./launchd/com.doctorcre.territory-radar-weekly.plist",
			import.meta.url,
		),
		"utf8",
	);
	assert.match(
		plist,
		/<string>--env-file=[^<]+<\/string>\s*<string>[^<]+\/studio\/territory-radar\/runtime\.ts<\/string>\s*<string>weekly<\/string>/,
	);
	assert.match(
		plist,
		/<key>StartCalendarInterval<\/key>\s*<dict>\s*<key>Hour<\/key>\s*<integer>20<\/integer>\s*<key>Minute<\/key>\s*<integer>0<\/integer>\s*<key>Weekday<\/key>\s*<integer>0<\/integer>/,
	);
	const setup = readFileSync(new URL("./README.md", import.meta.url), "utf8");
	assert.match(setup, /America\/Chicago/);
	assert.match(setup, /pdftotext/);
});

test("business roundups need a medical project in the same story", async () => {
	const { classifySignal } = await import("./classify.ts");
	const classify = (title: string) =>
		classifySignal({ source, title, summary: "" }).category;
	const roundup = "Sporting goods store breaks ground; Land sold; ";
	assert.equal(
		classify(`${roundup}College to expand healthcare access`),
		"retail",
	);
	assert.equal(classify(`${roundup}Hospital names new chair`), "retail");
	assert.equal(classify(`${roundup}New healthcare clinic approved`), "medical");
	assert.equal(
		classify("Hospital expansion approved; Board names chair"),
		"medical",
	);
});

test("headlines need a property use and development event before tier and story bonuses", async () => {
	const { classifySignal } = await import("./classify.ts");
	for (const title of [
		"Hospital announces student of the month",
		"Hospital expansion fundraiser football standouts",
		"Office awards school students",
		"Police arrest suspect as store opens",
		"Obituary for hospital construction director",
		"Office announces holiday hours",
		"Store hours",
		"Bridge results",
		"Commission agenda",
		"Project approved",
		"Hospital",
		"New office staff",
		"Hospital opens applications for school awards",
		"Office of the Mayor announces public hearing",
		"Store sells winning lottery ticket",
		"Bridge opens after crash",
		"Hospital holds open house for students",
		"School community open house",
		"Clinic open house cancelled",
		"Hospital project open house cancelled",
		"School development office cancels community open house",
		"School office approves community open house",
		"Hospital hosts school open house after expansion",
		"Hospital event cancelled",
		"Office to open late for holiday",
		"Hospital announces new chief",
		"Office plans holiday party",
	]) {
		assert.equal(
			classifySignal({
				source,
				title,
				summary: "",
				corroborations: 4,
				changed_this_week: true,
			}).relevance,
			0,
			title,
		);
	}
	for (const title of [
		"New medical office opens",
		"Hospital expansion approved",
		"Bridge construction begins",
		"Retail store relocates",
		"Warehouse sold",
		"Clinic site plan",
		"Clinic filing",
		"Medical office project approved after a public open house",
		"Hospital expansion unveiled at open house",
		"Clinic site rezoned after open house",
		"Clinic project cancelled",
		"Retail development canceled",
		"Office project withdrawn",
		"Hospital project denied",
		"Dentistry practice adds a second location",
		"Clinic development",
	]) {
		assert.ok(
			classifySignal({ source, title, summary: "" }).relevance > 0,
			title,
		);
	}
	for (const adapter of ["nwfwmd-json", "arcgis-rest"] as const) {
		assert.ok(
			classifySignal({
				source: { ...source, adapter, default_confidence: "official" },
				title: "Example Point",
				summary: "",
				category: "other",
			}).relevance > 0,
		);
	}
});

test("a 200-document calendar leaves PDF attempts for the health board and prioritizes recent agendas", async () => {
	const { runWeekly } = await import("./runtime.ts");
	const calendar = {
		...source,
		id: "calendar",
		adapter: "html-index",
		params: { link_pattern: "agenda" },
		url: "https://calendar.example.test/index",
	};
	const board = {
		...source,
		id: "health",
		adapter: "shpda-http",
		params: {},
		url: "http://health.example.test/certificateofneed/conannouncements.aspx",
	};
	const downloads: string[] = [];
	await runWeekly({
		env: config,
		lookup: publicLookup,
		now: () => instant,
		sleep: async () => {},
		fetcher: async (input, init) => {
			const request = new Request(input, init);
			const url = new URL(request.url);
			if (request.url === calendar.url)
				return new Response(
					Array.from(
						{ length: 200 },
						(_, i) =>
							`<a href="agenda-${i}.pdf">${i === 199 ? "Planning Commission 2027-01-05" : "Council 2024-01-01"}</a>`,
					).join(""),
				);
			if (request.url === board.url)
				return new Response('<a href="application.pdf">CON application</a>');
			if (url.pathname.endsWith(".pdf")) {
				downloads.push(url.pathname);
				return new Response(null, {
					headers: { "content-length": "40000001" },
				});
			}
			switch (url.pathname) {
				case "/jobs/territory-radar/sources":
					return Response.json({
						schema_version: "territory-radar-sources.v1",
						sources: [calendar, board],
						markets,
					});
				case "/jobs/territory-radar/recent":
					return Response.json({
						schema_version: "territory-radar-recent.v1",
						items: [],
					});
				case "/jobs/territory-radar/ingest":
					return Response.json(emptyReceipt);
				default:
					assert.fail(request.url);
			}
		},
	});
	assert.equal(downloads.at(-1), "/certificateofneed/application.pdf");
	assert.equal(downloads[0], "/agenda-199.pdf");
	assert.ok(downloads.length <= 150);
});

test("non-PDF HTML responses and unreadable PDFs skip cleanly without aborting the weekly harvest", async () => {
	const { createAgendaReader } = await import("./agenda-text.ts");
	const { runWeekly } = await import("./runtime.ts");
	const calendar = {
		...source,
		id: "calendar-html-pdf",
		adapter: "html-index",
		params: { link_pattern: "agenda" },
		url: "https://calendar.example.test/index",
	};
	const goodSource = {
		...source,
		id: "good-news",
		adapter: "html-index",
		params: { link_pattern: "/story/" },
		url: "https://news.example.test/index",
	};
	const bodies: string[] = [];
	await runWeekly({
		env: config,
		lookup: publicLookup,
		now: () => instant,
		sleep: async () => {},
		fetcher: async (input, init) => {
			const request = new Request(input, init);
			const url = new URL(request.url);
			if (request.url === calendar.url)
				return new Response(
					'<a href="agenda.pdf">Planning Commission 2026-12-15</a>',
				);
			if (url.pathname === "/agenda.pdf")
				return new Response(
					'<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01//EN"><html><body>Not a PDF</body></html>',
					{ headers: { "content-type": "text/html" } },
				);
			if (request.url === goodSource.url)
				return new Response(
					'<a href="/story/clinic">Medical clinic building permit approved in Fairhope</a>',
				);
			switch (url.pathname) {
				case "/jobs/territory-radar/sources":
					return Response.json({
						schema_version: "territory-radar-sources.v1",
						sources: [calendar, goodSource],
						markets,
					});
				case "/jobs/territory-radar/recent":
					return Response.json({
						schema_version: "territory-radar-recent.v1",
						items: [],
					});
				case "/jobs/territory-radar/ingest":
					bodies.push(await request.text());
					return Response.json(emptyReceipt);
				default:
					assert.fail(request.url);
			}
		},
	});
	assert.equal(bodies.length, 1);
	const batch = radarIngestBatchSchema.parse(JSON.parse(bodies[0] ?? ""));
	assert.equal(batch.items.length, 1);
	assert.match(
		batch.items[0]?.title ?? "",
		/Medical clinic building permit approved/,
	);

	const attempts: string[] = [];
	const readAgenda = createAgendaReader({
		download: async (url) => {
			attempts.push(url);
			return new TextEncoder().encode("%PDF-1.4\nfixture");
		},
		pdfToText: async () => {
			if (attempts.length === 1) throw new Error("pdftotext failed");
			return "1. Harbor Medical Plaza 4-story clinic site plan approved\n";
		},
	});
	const extracted = await readAgenda({
		external_id: "meeting-1",
		title: "Planning Commission",
		source_url: "https://records.example.test/packet.pdf",
		pdf: true,
		agenda: {
			external_id: "meeting-1-agenda",
			source_url: "https://records.example.test/agenda.pdf",
		},
	});
	assert.deepEqual(attempts, [
		"https://records.example.test/packet.pdf",
		"https://records.example.test/agenda.pdf",
	]);
	assert.equal(extracted.length, 1);
});
