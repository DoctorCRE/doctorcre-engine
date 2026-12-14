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
		},
	);
	assert.deepEqual(
		placeSignal({ source, signal: { city: " example point " }, markets }),
		{
			corridor: "eastern-shore",
			market_id: market.id,
		},
	);
	assert.deepEqual(
		placeSignal({
			source: { corridors: ["eastern-shore", "mobile"] },
			signal: { county: "01003" },
			markets,
		}),
		{ corridor: "eastern-shore", market_id: market.id },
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
	assert.deepEqual(
		placeSignal({ source, signal: { zip: "32401" }, markets: [bayMarket] }),
		{ corridor: "bay", market_id: bayMarket.id },
	);
	assert.equal(
		placeSignal({ source, signal: { zip: "12345" }, markets: [bayMarket] }),
		null,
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

test("runs the weekly collector and groups a moved item with two other signals", async () => {
	const { runWeekly } = await import("./runtime.ts");
	const { fingerprintFor } = await import("./dedupe.ts");
	const fingerprint = (external_id: string) =>
		fingerprintFor({ source_id: source.id, external_id });
	const title = "Daphne approves Example Pointe medical clinic";
	const duplicate =
		"<item><guid>2</guid><title>Ignored duplicate</title><link>https://news.example.test/2</link></item>";
	const news = `<rss><channel>
		<item><guid>1</guid><title>${title}</title><link>https://news.example.test/1</link></item>
		<item><guid>2</guid><title>${title}</title><link>https://news.example.test/2</link></item>
		${duplicate}
		<item><guid>3</guid><title>Unplaced project</title><link>https://news.example.test/3</link></item>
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
		{ source_id: source.id, status: "ok", items_seen: 4, error_kind: null },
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

test("weekly run drops procedural headings and community blurbs and ranks development first", async () => {
	const { runWeekly } = await import("./runtime.ts");
	const news = {
		...source,
		id: "example-community-feed",
		corridors: ["bay"],
	} satisfies RadarSource;
	const index = {
		...news,
		id: "example-meeting-index",
		name: "Example County documents",
		adapter: "html-index",
		url: "https://records.example.test/documents/",
		params: { link_pattern: "/documents/\\d+" },
		signal_tier: 2,
		default_confidence: "official",
	} satisfies RadarSource;
	const development = {
		expansion: "Harbor Regional Hospital plans $40 million expansion",
		medicalOffice: "Oakridge Medical Plaza site plan filed on Example Road",
		padSite: "Retail pad site approved at Example Crossing",
		landSale: "12 acres sold near Example Parkway",
		tower: "Hospital fundraiser to finish new tower construction",
		officialSitePlan: "Example Medical Office Building site plan",
		emergency: "Free-standing emergency department planned off Example Road",
		school: "Medical school building approved on Example campus",
		drivethru:
			"New coffee drive-thru proposed on Example Road, traffic concerns raised",
		bowling:
			"New bowling and entertainment venue planned near Example High School",
		restaurant: "New restaurant to open on Example Road",
		grocery: "New grocery store to open on Example Road",
		codeContext:
			"Site plan for Example Road medical office under updated building code",
	};
	const thin = "Harbor Regional Hospital names new chief nursing officer";
	const rss = [
		development.expansion,
		development.medicalOffice,
		development.padSite,
		development.landSale,
		development.tower,
		development.emergency,
		development.school,
		development.drivethru,
		development.bowling,
		development.restaurant,
		development.grocery,
		thin,
		"Hospital opens registration for annual holiday toy drive",
		"Hospital opens online registration for annual holiday toy drive",
		"Hospital opens application period for summer volunteer program",
		"Free baby supplies at Oakridge clinic this Saturday",
		"Downtown holiday parade route announced",
		"Harbor Regional Hospital volunteers host toy drive",
		"Sheriff: crash closes lanes near Harbor Regional Hospital",
		"Example County School students tour new clinic",
	]
		.map(
			(title, n) =>
				`<item><guid>${n}</guid><title>${title}</title><link>https://news.example.test/${n}</link></item>`,
		)
		.join("");
	const links = [
		"Agenda",
		"Minutes",
		"Packet",
		"Public Hearing",
		"Regular Meeting Agenda - January 6, 2027",
		"2. Retail Business and Services:",
		"Section 4. Medical Uses",
		"449.2.2 The Guidelines for hospital design apply under the Example Building Code",
		"Sec. 12-40 Medical office parking",
		"Medical office parking in the Code of Ordinances",
		"15.2.2 Finishes in the medical clinic",
		"118.4 Medical gas outlets per patient room",
		"§ 4-12 Clinic signage",
		"Example Statutes on hospital licensure",
		"FGI code for outpatient clinic finishes",
		development.officialSitePlan,
		development.codeContext,
	]
		.map((title, n) => `<a href="/documents/${n}">${title}</a>`)
		.join("");
	const bodies: string[] = [];
	const fetcher: typeof fetch = async (input, init) => {
		const request = new Request(input, init);
		if (request.url === news.url)
			return new Response(`<rss><channel>${rss}</channel></rss>`);
		if (request.url === index.url) return new Response(links);
		switch (new URL(request.url).pathname) {
			case "/jobs/territory-radar/sources":
				return Response.json({
					schema_version: "territory-radar-sources.v1",
					sources: [news, index],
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
	};
	await runWeekly({
		env: config,
		fetcher,
		lookup: publicLookup,
		now: () => instant,
		sleep: async () => {},
	});
	const { items } = radarIngestBatchSchema.parse(JSON.parse(bodies[0] ?? ""));
	assert.deepEqual(
		items.map(({ title }) => title).sort(),
		[...Object.values(development), thin].sort(),
	);
	const relevance = new Map(items.map((item) => [item.title, item.relevance]));
	for (const title of Object.values(development))
		assert.ok(
			(relevance.get(title) ?? 0) > (relevance.get(thin) ?? 100),
			`${title} outranks a personnel note`,
		);
	assert.equal(
		relevance.get(development.codeContext),
		relevance.get(development.officialSitePlan),
	);
	assert.deepEqual(
		[
			development.drivethru,
			development.bowling,
			development.restaurant,
			development.grocery,
		].map((title) => relevance.get(title)),
		[25, 30, 25, 30],
	);
});

test("official records keep their category weight without an action word", async () => {
	const { classifySignal } = await import("./classify.ts");
	const official = {
		adapter: "arcgis-rest",
		default_confidence: "official",
		signal_tier: 2,
	} as const;
	assert.equal(
		classifySignal({
			source: official,
			title: "Oakridge Medical Plaza",
			summary: "",
		}).relevance,
		65,
	);
	assert.equal(
		classifySignal({
			source: { ...official, default_confidence: "reported" },
			title: "Oakridge Medical Plaza",
			summary: "",
		}).relevance,
		35,
	);
	assert.deepEqual(
		[
			"Bowling alley planned",
			"Family entertainment center planned",
			"Movie theater planned",
			"Pickleball complex planned",
			"Taproom planned",
		].map(
			(title) =>
				classifySignal({
					source: { ...official, default_confidence: "reported" },
					title,
					summary: "",
				}).category,
		),
		["retail", "retail", "retail", "retail", "restaurant"],
	);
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
