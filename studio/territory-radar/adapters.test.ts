import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, mock, test } from "node:test";
import { URL } from "node:url";
import expectedReplay from "../../docs/territory-radar/expected-results.json" with {
	type: "json",
};
import { structuralNoise } from "../../engine/territory-radar/noise.ts";
import type { RadarSource } from "../../shared/territory-radar.ts";
import { arcgisPages, readArcgisSource } from "./adapters/arcgis-rest.ts";
import { civicClerkSignals } from "./adapters/civicclerk.ts";
import { readHtmlIndexSource } from "./adapters/html-index.ts";
import { nwfwmdSignals, readNwfwmdSource } from "./adapters/nwfwmd-json.ts";
import { readRssSource, rssSignals } from "./adapters/rss.ts";
import { readShpdaSource } from "./adapters/shpda-http.ts";
import { agendaSignals, createAgendaReader, pdfToText } from "./agenda-text.ts";
import { classifySignal } from "./classify.ts";
import arcgis from "./fixtures/arcgis-erp.json" with { type: "json" };
import civicEvents from "./fixtures/civicclerk-events.json" with {
	type: "json",
};
import nwfRows from "./fixtures/nwfwmd-notices.json" with { type: "json" };
import { createRadarHttp, type RadarSignal } from "./http.ts";
import "./http.test.ts";

const studioRoot = new URL("./", import.meta.url);
const fixture = (name: string) =>
	readFileSync(new URL(`fixtures/${name}`, studioRoot), "utf8");

const newsXml = fixture("google-news.xml").trimEnd();
const packet = fixture("agenda-packet.txt");
const sourceDefaults = {
	corridors: ["bay"],
	jurisdiction: "Example Bay County",
	signal_tier: 2,
	default_confidence: "official",
} satisfies Pick<
	RadarSource,
	"corridors" | "jurisdiction" | "signal_tier" | "default_confidence"
>;
const feedSource = {
	...sourceDefaults,
	id: "example-news",
	name: "Example Gazette",
	adapter: "rss",
	url: "https://feeds.example.test/google-news.xml",
	params: { strip_publisher: true },
	signal_tier: 4,
	default_confidence: "reported",
} satisfies RadarSource;
const clockStart = Date.parse("2027-01-04T02:00:00Z");

beforeEach(() => {
	mock.method(globalThis, "fetch", () => {
		throw new Error("Use the recorded HTTP responses");
	});
});
afterEach(() => mock.restoreAll());

function recordedHttp(reply: (request: Request) => Response) {
	const requests: { url: string; at: number }[] = [];
	const sleeps: number[] = [];
	let now = clockStart;
	const fetcher: typeof fetch = async (input, init) => {
		const request = new Request(input, init);
		requests.push({ url: request.url, at: now - clockStart });
		return reply(request);
	};
	const http = createRadarHttp({
		fetcher,
		lookup: async () => [{ address: "93.184.216.34" }],
		now: () => now,
		sleep: async (ms: number) => {
			sleeps.push(ms);
			now += ms;
		},
	});
	return { http, requests, sleeps };
}

test("CivicClerk prefers the agenda packet and skips unlisted and fileless events", () => {
	assert.deepEqual(
		civicClerkSignals({
			tenant: "examplecofl",
			category_ids: [39, 32],
			events: civicEvents,
		}),
		[
			{
				external_id: "1001:52",
				agenda: {
					external_id: "1001:51",
					source_url: "https://records.example.test/stream/51",
				},
				title: "Development Review Committee agenda, 2027-01-06",
				published_at: "2027-01-06T19:00:00Z",
				source_url: "https://records.example.test/stream/52",
				pdf: true,
				tenant: "examplecofl",
			},
			{
				external_id: "1004:71",
				title: "Planning Board agenda, 2027-01-12",
				published_at: "2027-01-12T22:00:00Z",
				source_url: "https://records.example.test/stream/71",
				pdf: true,
				tenant: "examplecofl",
			},
		],
	);
});

test("NWFWMD keeps the replay ERP notices and marks a non-JSON reply shape_changed", async () => {
	const expected = [
		{
			external_id: "NW-2027-0001",
			title: "ERP Individual: Example Pointe retail outparcels",
			corridor: "okaloosa",
			jurisdiction: "Okaloosa County",
			published_at: "2026-12-29T00:00:00Z",
		},
		{
			external_id: "NW-2027-0004",
			title: "ERP Exemption: Example Commons stormwater",
			corridor: "pensacola",
			jurisdiction: "Escambia County",
			published_at: "2026-12-31T00:00:00Z",
		},
	];
	assert.deepEqual(nwfwmdSignals({ rows: nwfRows }), expected);
	const source = {
		...sourceDefaults,
		id: "example-nwfwmd",
		name: "Example District notices",
		adapter: "nwfwmd-json",
		url: "https://permits.example.test/api/custom/search/NWRcptNoticesList/",
		params: {},
		corridors: ["okaloosa", "pensacola"],
	} satisfies RadarSource;
	const replies = [
		new Response("<html><title>Notices moved</title></html>", {
			headers: { "content-type": "text/html" },
		}),
		Response.json(nwfRows),
	];
	const { http, requests } = recordedHttp((request) => {
		assert.equal(request.url, source.url);
		assert.match(request.headers.get("accept") ?? "", /application\/json/);
		const reply = replies.shift();
		assert.ok(reply, "Unexpected request to the notices endpoint");
		return reply;
	});
	const outcome = await readNwfwmdSource(source, http);
	assert.partialDeepStrictEqual(outcome, {
		status: "failed",
		error_kind: "shape_changed",
	});
	assert.deepEqual(outcome.signals, []);
	const valid = await readNwfwmdSource(source, http);
	assert.equal(valid.status, "ok");
	assert.equal(valid.signals.length, expected.length);
	assert.partialDeepStrictEqual(valid.signals, expected);
	assert.deepEqual(
		requests.map(({ url }) => url),
		[source.url, source.url],
	);
});

test("ArcGIS caps replay pages and marks the source truncated while keeping fetched records", async () => {
	assert.deepEqual(
		arcgisPages({
			max_record_count: 2000,
			page_size: 500,
			cap_records: 1200,
			total: 5000,
		}),
		{
			pages: [
				{ resultOffset: 0, resultRecordCount: 500 },
				{ resultOffset: 500, resultRecordCount: 500 },
				{ resultOffset: 1000, resultRecordCount: 200 },
			],
			truncated: true,
		},
	);

	const layer = "https://gis.example.test/arcgis/rest/services/ERP/MapServer/1";
	const source = {
		...sourceDefaults,
		id: "fdep-erp-nwd",
		name: "Example Environmental Resource Permits",
		adapter: "arcgis-rest",
		url: `${layer}/query`,
		params: {
			layer_url: `${layer}/query`,
			where:
				"DISTRICT='NWD' AND RECEIVED_DATE >= CURRENT_TIMESTAMP - INTERVAL '14' DAY",
			out_fields: ["OBJECTID", "PROJECT_NAME", "CITY", "ZIP5", "RECEIVED_DATE"],
			page_size: 2,
			cap_records: 3,
		},
	} satisfies RadarSource;
	const pagesRead: { offset: string | null; size: string | null }[] = [];
	const { http } = recordedHttp((request) => {
		const url = new URL(request.url);
		assert.equal(url.searchParams.get("f"), "json");
		const endpoint = url.origin + url.pathname;
		if (endpoint === layer) return Response.json(arcgis.layer);
		assert.equal(endpoint, source.url);
		assert.equal(
			url.searchParams.get("where")?.match(/RECEIVED_DATE/g)?.length,
			1,
		);
		if (url.searchParams.get("returnCountOnly") === "true") {
			return Response.json(arcgis.count);
		}
		assert.equal(url.searchParams.get("returnGeometry"), "false");
		assert.equal(url.searchParams.get("orderByFields"), "OBJECTID");
		const page = arcgis.pages[pagesRead.length];
		assert.ok(page, "ArcGIS requested records after reaching the cap");
		pagesRead.push({
			offset: url.searchParams.get("resultOffset"),
			size: url.searchParams.get("resultRecordCount"),
		});
		return Response.json(page);
	});
	const outcome = await readArcgisSource(source, http);
	assert.deepEqual(pagesRead, [
		{ offset: "0", size: "2" },
		{ offset: "2", size: "1" },
	]);
	assert.partialDeepStrictEqual(outcome, {
		status: "ok",
		error_kind: "truncated",
	});
	assert.equal(outcome.signals.length, 3);
});

test("Google News strips publishers without fetching linked articles", async () => {
	const expected = [
		{
			external_id: "CBMiExampleOne",
			title: "Harbor City Medical Office planned on Nine Mile Rd",
			published_at: "2027-01-02T14:00:00Z",
			source_url: "https://news.example.test/harbor-city-medical",
		},
		{
			external_id: "CBMiExampleTwo",
			title: "County approves rezoning for Example Bay apartments",
			published_at: "2026-12-30T16:00:00Z",
			source_url: "https://news.example.test/example-bay-apartments",
		},
	];
	assert.equal(
		JSON.stringify(rssSignals({ xml: newsXml, strip_publisher: true })),
		expectedReplay["adapters.google_news"],
	);
	const { http, requests } = recordedHttp((request) => {
		assert.equal(request.url, feedSource.url);
		return new Response(newsXml, {
			headers: { "content-type": "application/rss+xml" },
		});
	});
	const outcome = await readRssSource(feedSource, http);
	assert.deepEqual(
		requests.map(({ url }) => url),
		[feedSource.url],
	);
	assert.equal(outcome.status, "ok");
	assert.equal(outcome.signals.length, expected.length);
	assert.partialDeepStrictEqual(outcome.signals, expected);
});

test("RSS normalizes offset dates to UTC seconds", () => {
	const xml =
		"<rss><channel><item><title>Example clinic plans</title><link>https://news.example.test/clinic</link><pubDate>2027-01-02T08:00:00.123-06:00</pubDate></item></channel></rss>";
	assert.equal(
		rssSignals({ xml, strip_publisher: false })[0]?.published_at,
		"2027-01-02T14:00:00Z",
	);
});

test("ArcGIS cadastral sales keep the source county and parcel and omit owner data", async () => {
	const source = {
		...sourceDefaults,
		id: "floridagio-cadastral",
		name: "Example cadastral records",
		adapter: "arcgis-rest",
		url: "https://gis.example.test/0",
		params: {
			layer_url: "https://gis.example.test/0",
			where: "CO_NO = 13 AND DOR_UC = 10",
			out_fields: ["OBJECTID", "CO_NO", "PARCEL_ID", "PHY_ADDR1"],
			page_size: 200,
			cap_records: 1000,
		},
	} satisfies RadarSource;
	const { http } = recordedHttp((request) => {
		const url = new URL(request.url);
		if (url.pathname === "/0") {
			assert.deepEqual([...url.searchParams], [["f", "json"]]);
			return Response.json({ maxRecordCount: 1000 });
		}
		assert.equal(url.pathname, "/0/query");
		assert.equal(
			url.searchParams.get("where"),
			"CO_NO = 13 AND SALE_YR1 = 2027",
		);
		if (url.searchParams.has("returnCountOnly"))
			return Response.json({ count: 1 });
		return Response.json({
			features: [
				{
					attributes: {
						OBJECTID: 1001,
						DOR_UC: "010",
						CO_NO: 13,
						PARCEL_ID: " EXAMPLE-PARCEL-A ",
						PHY_ADDR1: "123 EXAMPLE ROAD",
						OWNER_NAME: "Example Owner",
					},
				},
				{
					attributes: {
						OBJECTID: 1002,
						DOR_UC: 10,
						PHY_ADDR1: "77 8N 9W -3.7-",
					},
				},
				{
					attributes: {
						OBJECTID: 1003,
						DOR_UC: 10,
						PHY_ADDR1: "OFF EXAMPLE HIGHWAY",
					},
				},
				{ attributes: { OBJECTID: 1004, DOR_UC: 10, PARCEL_ID: "1234567890" } },
			],
		});
	});
	const outcome = await readArcgisSource(source, http, "2027-01-04T02:00:00Z");
	assert.equal(outcome.status, "ok");
	assert.deepEqual(outcome.signals, [
		{
			external_id: "1001",
			title: "Land sale at 123 Example Road",
			source_url:
				"https://gis.example.test/0/query?f=pjson&objectIds=1001&outFields=OBJECTID%2CCO_NO%2CPARCEL_ID%2CPHY_ADDR1&returnGeometry=false",
			category: "land_sale",
			stage: "land_sold",
			county: "12005",
			parcel_id: "EXAMPLE-PARCEL-A",
			location_text: "123 Example Road",
		},
	]);
});

test("Index and SHPDA readers emit matching links and SHPDA uses HTTP only", async () => {
	const index = {
		...sourceDefaults,
		id: "example-index",
		name: "Example Bay meeting documents",
		adapter: "html-index",
		url: "https://records.example.test/meetings/index.html",
		params: { link_pattern: "(?:^|/)packets/[^/]+\\.pdf$" },
	} satisfies RadarSource;
	const shpda = {
		...sourceDefaults,
		id: "shpda-con-announcements",
		name: "Example SHPDA announcements",
		adapter: "shpda-http",
		url: "http://shpda.example.test/Announcements/certificateofneed/conannouncements.aspx",
		params: {},
		corridors: ["mobile", "eastern-shore"],
	} satisfies RadarSource;
	const { http, requests } = recordedHttp((request) => {
		switch (request.url) {
			case index.url:
				return new Response(fixture("agenda-index.html"));
			case shpda.url:
				return new Response(fixture("shpda-announcements.html"));
			default:
				throw new Error(`Unexpected request to ${request.url}`);
		}
	});
	const agenda = await readHtmlIndexSource(index, http);
	const con = await readShpdaSource(shpda, http);
	assert.deepEqual(
		requests.map(({ url }) => url),
		[index.url, shpda.url],
	);
	assert.equal(agenda.status, "ok");
	assert.equal(con.status, "ok");

	const agendaLinks = [
		[
			"https://records.example.test/meetings/packets/2027-01-06.pdf",
			"January 6 agenda packet",
		],
		[
			"https://records.example.test/meetings/packets/2027-01-13.pdf",
			"January 13 agenda packet",
		],
	];
	const conLinks = [
		[
			"http://shpda.example.test/Announcements/certificateofneed/CON-2027-001.pdf",
			"Example Surgery Center CON application",
		],
		[
			"http://shpda.example.test/Announcements/CONRB/CONRB-2027-01-06.pdf",
			"January 6 CON Review Board meeting",
		],
	];
	assert.equal(agenda.signals.length, agendaLinks.length);
	assert.equal(con.signals.length, conLinks.length);
	assert.partialDeepStrictEqual(
		agenda.signals,
		agendaLinks.map(([url, title]) => ({
			external_id: url,
			title,
			source_url: url,
		})),
	);
	assert.partialDeepStrictEqual(
		con.signals,
		conLinks.map(([url, title]) => ({
			external_id: url,
			title,
			source_url: url,
			category: "medical",
		})),
	);
});

test("Index reader collapses a page linked twice into one signal with the longer title", async () => {
	const index = {
		...sourceDefaults,
		id: "example-proposals",
		name: "Example grant proposals",
		adapter: "html-index",
		url: "https://records.example.test/proposals/",
		params: { link_pattern: "/proposal-details/\\d+/?" },
	} satisfies RadarSource;
	const { http } = recordedHttp(
		() =>
			new Response(`<table>
				<tr><td><a href="/proposal-details/4102/">321</a></td>
					<td><a href="/proposal-details/4102/" class="table-appname">Example County - Medical Training Center Expansion</a></td></tr>
				<tr><td><a href="/proposal-details/4103/">322</a></td>
					<td><a href="/proposal-details/4103/">Example Harbor Marina Upgrade</a></td></tr>
				<tr><td><a href="/proposal-details/4104/">Example Airport Hangar Construction</a></td>
					<td><a href="/proposal-details/4104/">323</a></td></tr>
			</table>`),
	);
	const { status, signals } = await readHtmlIndexSource(index, http);
	assert.equal(status, "ok");
	assert.deepEqual(
		signals.map(({ external_id, title }) => ({ external_id, title })),
		[
			[4102, "Example County - Medical Training Center Expansion"],
			[4103, "Example Harbor Marina Upgrade"],
			[4104, "Example Airport Hangar Construction"],
		].map(([id, title]) => ({
			external_id: `https://records.example.test/proposal-details/${id}/`,
			title: String(title),
		})),
	);
});

test("Collector blocks gated hosts, backs off once on 429, and spaces same-host requests", async () => {
	const secondFeed = {
		...feedSource,
		id: "second-feed",
		url: "https://feeds.example.test/second.xml",
	};
	const otherHost = {
		...feedSource,
		id: "other-feed",
		url: "https://other.example.test/feed.xml",
	};
	for (const gate of [402, 403, 200]) {
		const { http, requests } = recordedHttp((request) => {
			if (request.url !== feedSource.url) return new Response(newsXml);
			return new Response(
				gate === 200
					? '<html><head><title>Just a moment...</title></head><body><form id="challenge-form"></form></body></html>'
					: "Access restricted",
				{ status: gate, headers: { "content-type": "text/html" } },
			);
		});
		const blocked = await readRssSource(feedSource, http);
		assert.partialDeepStrictEqual(
			blocked,
			{
				status: "failed",
				error_kind: "blocked",
			},
			`Gate status ${gate}`,
		);
		assert.deepEqual(blocked.signals, []);
		await readRssSource(secondFeed, http);
		assert.equal((await readRssSource(otherHost, http)).status, "ok");
		assert.deepEqual(
			requests.map(({ url }) => url),
			[feedSource.url, otherHost.url],
		);
	}

	const throttled = recordedHttp(
		() => new Response("Too many requests", { status: 429 }),
	);
	assert.equal(
		(await readRssSource(feedSource, throttled.http)).status,
		"failed",
	);
	assert.deepEqual(throttled.sleeps, [30_000]);
	assert.deepEqual(throttled.requests, [
		{ url: feedSource.url, at: 0 },
		{ url: feedSource.url, at: 30_000 },
	]);

	const ordinary = recordedHttp(() => new Response(newsXml));
	for (const source of [feedSource, secondFeed]) {
		assert.equal((await readRssSource(source, ordinary.http)).status, "ok");
	}
	assert.deepEqual(
		ordinary.requests.map(({ url }) => url),
		[feedSource.url, secondFeed.url],
	);
	const [first, second] = ordinary.requests;
	assert.ok(first && second && second.at - first.at >= 1000);
});

test("Agenda hygiene drops code clauses and empty headings and keeps venues and taprooms", () => {
	const parent: RadarSignal = {
		external_id: "1001:53",
		title: "Planning board agenda",
		source_url: "https://records.example.test/stream/53",
		pdf: true,
	};
	const text = [
		"1. Agenda",
		"2. Retail Business and Services:",
		"3. Sunshine Drive-Thru Coffee site plan",
		"   449.2.2 The hospital code requires two exits.",
		"   Two drive-thru lanes at 789 Example Parkway.",
		"4.  449.2.2  Hospital occupancy separation",
		"5. § 12-3 Hospital zoning text amendment",
		"6. Sec. 54-12 Retail parking standards",
		"7. Bayside Bowling & Lanes concept review",
		"8. Harbor Taproom brewery site plan",
		"449.2.2. Hospital occupancy separation",
		"453.22.6.3. Hospital emergency power requirements",
		"4.1. 449.2.2 Hospital occupancy separation",
		"6.2) Sec. 54-12 Retail parking standards",
		"4.1. Harbor Medical Plaza 4-story clinic site plan",
		"6.2) Bayside Retail Outparcel site plan",
	].join("\n");
	const lines = agendaSignals({ parent, text });
	assert.deepEqual(
		lines.map(({ title, summary }) => [title, summary]),
		[
			[
				"3. Sunshine Drive-Thru Coffee site plan",
				"Two drive-thru lanes at 789 Example Parkway.",
			],
			["7. Bayside Bowling & Lanes concept review", ""],
			["8. Harbor Taproom brewery site plan", ""],
			["4.1. Harbor Medical Plaza 4-story clinic site plan", ""],
			["6.2) Bayside Retail Outparcel site plan", ""],
		],
	);
	for (const [title, summary, noise] of [
		["Agenda", undefined, true],
		["Packet", "", true],
		["PDF", undefined, true],
		["Notice", undefined, true],
		["Document", "", true],
		["Regular Meeting", undefined, true],
		["City Commission Meeting - March 24, 2026", "", true],
		["Board Meeting - 3/24/2026", undefined, true],
		["Planning and Zoning Board Meeting Agenda", undefined, true],
		["10    Failure to comply with the requirements of this chapter", "", true],
		["11    Discharge of drainage onto adjacent property", "", true],
		["12. Violations and penalties", "", true],
		["3. The owner shall maintain the stormwater pond", "", true],
		["Design Review Board Meeting - March 24, 2026", "", true],
		["City Commission Meeting - 2026-03-24", undefined, true],
		["City Commission Meeting - 03/24/2026", undefined, true],
		["March 24, 2026", undefined, true],
		["2026-03-24", "", true],
		["Planning Commission Meeting March 24, 2026", undefined, true],
		["Historic Preservation Board Meeting Mar. 24 2026", undefined, true],
		[
			"Planning Commission approves Harbor Medical Plaza - March 24, 2026",
			undefined,
			false,
		],
		["New 5th Street Brewery opens March 24, 2026", undefined, false],
		["Harbor Hospital Community Meeting March 24, 2026", undefined, false],
		["Harbor Medical Plaza 2026-03-24", undefined, false],
		["Marina Plaza March 24, 2026 groundbreaking", undefined, false],
		["Design Review Board approves Harbor Plaza", undefined, false],
		["Harbor 24, 2026", undefined, false],
		["Harbor Hospital Community Meeting", undefined, false],
		["City Commission approves Harbor Medical Plaza", undefined, false],
		["1200 Navy Blvd medical plaza", undefined, false],
		["123 Main St", undefined, false],
		["5th Street Brewery", undefined, false],
		["10    Sunshine Drive-Thru Coffee site plan", undefined, false],
		["Minutes:", undefined, true],
		["Agenda packet", "", true],
		["2. Retail Business and Services:", "", true],
		["2. Retail Business and Services:", "A new outparcel.", false],
		["449.2.2 The Hospital Code", "Two exits.", true],
		["1204.3 Medical occupancy", undefined, true],
		["4. 449.2.2 Hospital occupancy separation", undefined, true],
		["6. Sec. 54-12 Retail parking standards", undefined, true],
		["4.1. 449.2.2 Hospital occupancy separation", undefined, true],
		["6.2) Sec. 54-12 Retail parking standards", undefined, true],
		["449.2.2. Hospital occupancy separation", undefined, true],
		["453.22.6.3. Hospital emergency power requirements", undefined, true],
		["453.22. Hospital emergency power requirements", undefined, true],
		["4.1.2. Harbor Medical Plaza clinic site plan", undefined, true],
		["6.2) Bayside Retail Outparcel site plan", undefined, false],
		["4.1. Harbor Medical Plaza 4-story clinic site plan", undefined, false],
		["B) § 12-3 Clinic zoning text", undefined, true],
		["Harbor Regional Hospital expansion", undefined, false],
		["4. Harbor Regional Hospital expansion", undefined, false],
		["12. 2027 Sunshine Drive-Thru Coffee site plan", undefined, false],
	] as const)
		assert.equal(structuralNoise({ title, summary }), noise, title);
	const source = {
		adapter: "rss",
		default_confidence: "reported",
		signal_tier: 4,
	} as const;
	assert.deepEqual(
		[
			"Bayside Bowling & Lanes opens a second location",
			"Harbor Taproom brewery wins approval",
			"Example Corridor entertainment venue proposed",
			"Movie theater and pickleball courts planned",
		].map((title) => classifySignal({ source, title, summary: "" }).category),
		["retail", "restaurant", "retail", "retail"],
	);
});

test("a resolution heading yields the full request without the next resolution", () => {
	const lines = agendaSignals({
		parent: {
			external_id: "council",
			title: "Example council agenda",
			source_url: "https://records.example.test/council.pdf",
		},
		text: `8. CONSENT RESOLUTIONS BEING INTRODUCED

    12-345 Recommend approval for a Lounge Retail
    Liquor - Class II (package) License to Example Market,
    123 Example Road (sponsored by the mayor).

    12-346 Approve a grant.
9. RESOLUTIONS BEING INTRODUCED

    20-993 Authorize lease agreement with Example
    Medical Supply for a copier.
10. Adjournment`,
	});
	assert.deepEqual(
		lines.map(({ external_id, title, summary }) => [
			external_id,
			title,
			summary,
		]),
		[
			[
				"council#8",
				"Recommend approval for a Lounge Retail Liquor - Class II (package) License to Example Market, 123 Example Road",
				"12-345 Recommend approval for a Lounge Retail Liquor - Class II (package) License to Example Market, 123 Example Road (sponsored by the mayor).",
			],
		],
	);
});

test("Agenda packets emit numbered development lines and stop at both run PDF limits", async () => {
	const parent: RadarSignal = {
		external_id: "1001:52",
		title: "Development Review Committee agenda, 2027-01-06",
		published_at: "2027-01-06T19:00:00Z",
		source_url: "https://records.example.test/stream/52",
		pdf: true,
		tenant: "examplecofl",
	};
	const lines = agendaSignals({ parent, text: packet });
	assert.equal(lines.length, 2);
	assert.partialDeepStrictEqual(lines, [
		{
			external_id: "1001:52#2",
			title: "2. Site plan for Example Bay Medical Office",
			location_text: "123 Example Road",
		},
		{
			external_id: "1001:52#4",
			title: "4. Public hearing for Example Bay Apartments",
			location_text: "456 Example Avenue",
		},
	]);
	assert.equal(
		lines[0]?.summary?.replace(/\s+/g, " ").trim(),
		"Two-story building at 123 Example Road. The applicant proposes 12,500 square feet.",
	);
	assert.equal(
		lines[1]?.summary?.replace(/\s+/g, " ").trim(),
		"The property is at 456 Example Avenue. The proposal includes 240 dwelling units.",
	);
	assert.deepEqual(
		agendaSignals({
			parent,
			text: "1. Call to order\n2. Roll call\n3. Adjournment\n",
		}),
		[],
	);

	const extractorCalls: unknown[] = [];
	assert.equal(
		await pdfToText(new Uint8Array([1]), async (_file, _args, options) => {
			extractorCalls.push(options);
			return { stdout: packet };
		}),
		packet,
	);
	assert.deepEqual(extractorCalls, [
		{ timeout: 60_000, maxBuffer: 16 * 1024 * 1024 },
	]);

	const smallPdf = new Uint8Array(512);
	const pdfsRequested: string[] = [];
	const countLimited = createAgendaReader({
		download: async (url: string) => {
			pdfsRequested.push(url);
			return smallPdf;
		},
		pdfToText: async () => packet,
	});
	for (let i = 1; i <= 151; i++) {
		const signals = await countLimited({
			...parent,
			external_id: `packet-${i}`,
			source_url: `https://records.example.test/packet-${i}.pdf`,
		});
		assert.equal(signals.length, i <= 150 ? 2 : 0, `PDF ${i}`);
	}
	assert.equal(pdfsRequested.length, 150);
	assert.equal(
		pdfsRequested.at(-1),
		"https://records.example.test/packet-150.pdf",
	);

	const bytesRequested: string[] = [];
	let extracted = 0;
	const twentyMB = new Uint8Array(20_000_000);
	const oneByte = new Uint8Array(1);
	const bytesLimited = createAgendaReader({
		download: async (url: string) => {
			bytesRequested.push(url);
			return url.includes("/large-") ? twentyMB : oneByte;
		},
		pdfToText: async () => {
			extracted++;
			return packet;
		},
	});
	for (const filename of ["large-1.pdf", "large-2.pdf"]) {
		const signals = await bytesLimited({
			...parent,
			external_id: filename,
			source_url: `https://records.example.test/${filename}`,
		});
		assert.equal(signals.length, 2);
	}
	assert.deepEqual(
		await bytesLimited({
			...parent,
			external_id: "over-budget",
			source_url: "https://records.example.test/over-budget.pdf",
		}),
		[],
	);
	assert.equal(extracted, 2);
	assert.deepEqual(bytesRequested, [
		"https://records.example.test/large-1.pdf",
		"https://records.example.test/large-2.pdf",
	]);
});

test("agenda readers keep official or recently published projects citing earlier docket dates", async () => {
	const title = "1. Site plan for Example Bay Medical Office";
	const readAgenda = createAgendaReader({
		download: async () => new Uint8Array([1]),
		pdfToText: async () => `${title}\nPrior docket dated October 12, 2022.`,
	});
	const parent = {
		external_id: "example-agenda",
		title: "Example County agenda",
		source_url: "https://records.example.test/agenda.pdf",
	};
	const detected_at = "2026-12-16T02:10:00Z";
	assert.deepEqual(
		(await readAgenda(parent, { confidence: "official", detected_at })).map(
			(item) => item.title,
		),
		[title],
	);
	assert.deepEqual(
		await readAgenda(parent, { confidence: "reported", detected_at }),
		[],
	);
	assert.deepEqual(
		(
			await readAgenda(
				{ ...parent, published_at: detected_at },
				{ confidence: "reported", detected_at },
			)
		).map(({ title }) => title),
		[title],
	);
});

test("a generic agenda link or code clause scores no relevance while real signals keep theirs", () => {
	const source = {
		adapter: "civicclerk",
		default_confidence: "official",
		signal_tier: 1,
	} as const;
	for (const title of [
		"Agenda",
		"Packet",
		"PDF",
		"City Commission Meeting - March 24, 2026",
		"449.2.2      The Guidelines for hospital exits",
		"10    Failure to comply with requirements of this chapter",
	])
		assert.equal(
			classifySignal({ source, title, summary: "" }).relevance,
			0,
			title,
		);
	assert.equal(
		classifySignal({
			source,
			title: "1200 Navy Blvd medical plaza proposed",
			summary: "",
		}).relevance,
		70,
	);
});

test("CivicClerk streams null URLs and falls back to the agenda within the same run budget", async () => {
	const [parent] = civicClerkSignals({
		tenant: "example",
		category_ids: [1],
		events: [
			{
				id: 3,
				categoryId: 1,
				eventName: "Planning",
				startDateTime: "2027-01-06T19:00:00Z",
				publishedFiles: [
					{ type: "Agenda", fileId: 7 },
					{ type: "Agenda Packet", fileId: 8, streamUrl: null },
				],
			},
		],
	});
	assert.ok(parent);
	const urls: string[] = [];
	const read = createAgendaReader({
		download: async (url) => {
			urls.push(url);
			return urls.length === 1 ? null : new Uint8Array(1);
		},
		pdfToText: async () => packet,
	});
	const entries = await read(parent);
	assert.deepEqual(
		urls,
		[8, 7].map(
			(id) =>
				`https://example.api.civicclerk.com/v1/Meetings/GetMeetingFileStream(fileId=${id},plainText=false)`,
		),
	);
	assert.equal(entries[0]?.source_url, urls[1]);
	assert.equal(entries[0]?.external_id, "3:7#2");
});

test("district notices validate live dates and keep legacy notices in the same response", async () => {
	const live = {
		ruleTpAlias: "ERP Individual",
		cntyNm: "BAY",
		projNm: "Example Point",
		recvDt: "2026-12-14 00:00:00.0",
		fullAppNo: "NW-42",
	};
	const { http } = recordedHttp(() =>
		Response.json([
			live,
			{ ...live, recvDt: "2026-02-30 12:00:00.0" },
			...nwfRows,
		]),
	);
	const result = await readNwfwmdSource(
		{
			...sourceDefaults,
			adapter: "nwfwmd-json",
			id: "district",
			name: "District",
			url: "https://example.test/notices",
			params: {},
		},
		http,
	);
	assert.equal(result.signals.length, 3);
	assert.partialDeepStrictEqual(result.signals[0], {
		external_id: "NW-42",
		title: "ERP Individual: Example Point",
		published_at: "2026-12-14T00:00:00Z",
		corridor: "bay",
	});
});

test("cadastral scans individual counties and caps matching uses across pages without counts", async () => {
	const url = "https://gis.example.test/0/query";
	const pages: string[] = [];
	const { http } = recordedHttp((request) => {
		const page = new URL(request.url);
		if (page.pathname === "/0") return Response.json({ maxRecordCount: 2 });
		assert.equal(page.searchParams.has("returnCountOnly"), false);
		assert.equal(page.searchParams.get("orderByFields"), "OBJECTID");
		pages.push(
			page.searchParams.get("where") +
				" offset " +
				page.searchParams.get("resultOffset"),
		);
		const codes = [["001", "010"], ["011"], ["050", "069"]][pages.length - 1];
		assert.ok(codes);
		return Response.json({
			features: codes.map((DOR_UC, index) => ({
				attributes: {
					OBJECTID: pages.length * 10 + index,
					CO_NO: pages.length === 3 ? 27 : 13,
					PHY_ADDR1: "123 EXAMPLE ROAD",
					DOR_UC,
				},
			})),
		});
	});
	const result = await readArcgisSource(
		{
			...sourceDefaults,
			adapter: "arcgis-rest",
			id: "floridagio-cadastral",
			name: "Sales",
			url,
			params: {
				layer_url: url,
				where:
					"CO_NO IN (13, 27, 47) AND DOR_UC IN ('0010', '0050', '0069') AND SALE_YR1 = EXTRACT(YEAR FROM CURRENT_DATE)",
				out_fields: ["OBJECTID", "CO_NO", "DOR_UC"],
				page_size: 2,
				cap_records: 2,
			},
		},
		http,
		"2027-01-01T01:00:00Z",
	);
	assert.deepEqual(pages, [
		"CO_NO = 13 AND SALE_YR1 = 2026 offset 0",
		"CO_NO = 13 AND SALE_YR1 = 2026 offset 2",
		"CO_NO = 27 AND SALE_YR1 = 2026 offset 0",
	]);
	assert.deepEqual(
		result.signals.map((s) => [s.external_id, s.county]),
		[
			["11", "12005"],
			["30", "12033"],
		],
	);
	assert.equal(result.error_kind, "truncated");
});

function readCadastralPages(
	page: (county: number, offset: number) => Response,
) {
	const url = "https://gis.example.test/0";
	const { http } = recordedHttp((request) => {
		const { pathname, searchParams } = new URL(request.url);
		if (pathname === "/0") return Response.json({ maxRecordCount: 2 });
		const county = /^CO_NO = (\d+)/.exec(searchParams.get("where") ?? "");
		return page(Number(county?.[1]), Number(searchParams.get("resultOffset")));
	});
	return readArcgisSource(
		{
			...sourceDefaults,
			adapter: "arcgis-rest",
			id: "floridagio-cadastral",
			name: "Sales",
			url,
			params: {
				layer_url: url,
				where: "CO_NO IN (13, 27, 47) AND DOR_UC = 10",
				out_fields: ["OBJECTID", "CO_NO", "DOR_UC"],
				page_size: 2,
				cap_records: 10,
			},
		},
		http,
		"2027-01-04T02:00:00Z",
	);
}

function cadastralPage(county: number, ...uses: number[]) {
	return Response.json({
		features: uses.map((DOR_UC, index) => ({
			attributes: {
				OBJECTID: county * 10 + index,
				CO_NO: county,
				DOR_UC,
				PHY_ADDR1: "123 EXAMPLE ROAD",
			},
		})),
	});
}

test("cadastral stops after two full pages and reads later counties", async () => {
	const pages: number[][] = [];
	const result = await readCadastralPages((county, offset) => {
		pages.push([county, offset]);
		if (county === 13 && offset < 6) return cadastralPage(county, 1, 1);
		return county === 47 ? cadastralPage(county, 10) : cadastralPage(county);
	});
	assert.deepEqual(pages, [
		[13, 0],
		[13, 2],
		[27, 0],
		[47, 0],
	]);
	assert.equal(result.status, "ok");
	assert.equal(result.error_kind, "truncated");
	assert.deepEqual(
		result.signals.map((s) => s.county),
		["12073"],
	);
});

const arcgisTimeout = { error: { code: 504, message: "Timeout" } };

test("cadastral marks partial-county timeouts failed while keeping sales from healthy counties", async () => {
	const result = await readCadastralPages((county) =>
		county === 27 ? Response.json(arcgisTimeout) : cadastralPage(county, 10),
	);
	assert.equal(result.status, "failed");
	assert.equal(result.error_kind, "timeout");
	assert.deepEqual(
		result.signals.map((s) => s.county),
		["12005", "12073"],
	);
});

test("cadastral marks a source failed when a later county request fails after an empty clean page", async () => {
	const result = await readCadastralPages((county, offset) =>
		county === 13 && offset === 0
			? cadastralPage(county, 1, 1)
			: new Response(null, { status: 503 }),
	);
	assert.deepEqual(result, {
		status: "failed",
		error_kind: "http_error",
		signals: [],
	});
});

test("cadastral does not mask an earlier county failure as ok when a later county hits cap_records", async () => {
	const url = "https://gis.example.test/0";
	const { http } = recordedHttp((request) => {
		const { pathname, searchParams } = new URL(request.url);
		if (pathname === "/0") return Response.json({ maxRecordCount: 2 });
		const county = Number(
			/^CO_NO = (\d+)/.exec(searchParams.get("where") ?? "")?.[1],
		);
		if (county === 13) return Response.json(arcgisTimeout);
		return cadastralPage(county, 10, 10);
	});
	const result = await readArcgisSource(
		{
			...sourceDefaults,
			adapter: "arcgis-rest",
			id: "floridagio-cadastral",
			name: "Sales",
			url,
			params: {
				layer_url: url,
				where: "CO_NO IN (13, 27, 47) AND DOR_UC = 10",
				out_fields: ["OBJECTID", "CO_NO", "DOR_UC"],
				page_size: 2,
				cap_records: 2,
			},
		},
		http,
		"2027-01-04T02:00:00Z",
	);
	assert.equal(result.status, "failed");
	assert.equal(result.error_kind, "timeout");
	assert.deepEqual(
		result.signals.map((s) => s.county),
		["12033", "12033"],
	);
});

test("cadastral reports the last failure when no county returns a page", async () => {
	for (const [body, error_kind] of [
		[arcgisTimeout, "timeout"],
		[{ error: { code: 500, message: "Server error" } }, "http_error"],
		[{ features: null }, "shape_changed"],
	] as const) {
		const result = await readCadastralPages((county) =>
			Response.json(county === 47 ? body : arcgisTimeout),
		);
		assert.deepEqual(result, { status: "failed", error_kind, signals: [] });
	}
});

test("SHPDA follows the linked board index and separates multiline cases by county", async () => {
	const { http } = recordedHttp(
		(req) =>
			new Response(
				req.url.endsWith("conannouncements.aspx")
					? '<a href="notice.pdf">CON notice</a><a href="../CONRB/conrbmeetings.aspx">Meetings</a><a href="policy.pdf">Policy</a>'
					: '<a href="meeting.pdf">CONRB Agenda</a>',
			),
	);
	const result = await readShpdaSource(
		{
			...sourceDefaults,
			id: "shpda-con-announcements",
			name: "Example",
			adapter: "shpda-http",
			params: {},
			url: "http://example.test/Announcements/certificateofneed/conannouncements.aspx",
		},
		http,
	);
	assert.deepEqual(
		result.signals.map((s) => [s.source_url, s.pdf]),
		[
			["http://example.test/Announcements/certificateofneed/notice.pdf", true],
			["http://example.test/Announcements/CONRB/meeting.pdf", true],
		],
	);
	const parent = result.signals[1];
	assert.ok(parent);
	const cases = agendaSignals({
		parent,
		text: "AL2026-123\nExample Center\nMobile County\nProject Description:\nConstruct a new\noutpatient clinic.\nAL2026-124 Jefferson County\nNew hospital project\nAL2027-9\nCounty: Houston\nExpand a dialysis facility.\nAL2027-10\nMobile County",
	});
	assert.deepEqual(
		cases.map((s) => [s.county, s.category]),
		[
			["Mobile", "medical"],
			["Houston", "medical"],
		],
	);
	assert.equal(cases[0]?.summary, "Construct a new outpatient clinic.");
	assert.doesNotMatch(cases[0]?.summary ?? "", /Jefferson/);
});

test("meeting indexes follow detail pages once, keeping only agenda downloads and actual projects", async () => {
	const { http, requests } = recordedHttp(
		(req) =>
			new Response(
				req.url.endsWith("/index")
					? `<a href="MeetingInformation.aspx?Id=9">Planning Board</a>
		<a href="Detail_Meeting.aspx?ID=2">Regular Meeting</a>
		<a href="/AgendaCenter/ViewFile/Agenda/123">Packet</a>
		<a href="/AgendaCenter/ViewFile/Minutes/123">Minutes</a>
		<a href="June-Agenda.pdf"><img src="icon.png"></a>
		<a href="/agenda">Agenda Center</a>`
					: req.url.includes("Information")
						? '<a href="/files/packet.pdf">Packet</a>'
						: '<a href="FileOpen.aspx?Type=14&amp;ID=1">Agenda</a><a href="FileOpen.aspx?Type=12">Minutes</a>',
			),
	);
	const result = await readHtmlIndexSource(
		{
			...sourceDefaults,
			id: "meetings",
			name: "Example",
			adapter: "html-index",
			url: "https://example.test/index",
			params: {
				link_pattern: "MeetingInformation|Detail_Meeting|agenda|ViewFile",
			},
		},
		http,
	);
	assert.equal(requests.length, 3);
	assert.deepEqual(
		result.signals.map((s) => new URL(s.source_url).pathname).sort(),
		[
			"/AgendaCenter/ViewFile/Agenda/123",
			"/FileOpen.aspx",
			"/June-Agenda.pdf",
			"/files/packet.pdf",
		],
	);
	assert.ok(result.signals.every((s) => s.pdf && s.title));
});

test("SHPDA follows application indexes without queuing rules or administrative announcements", async () => {
	const { http } = recordedHttp(
		(request) =>
			new Response(
				request.url.endsWith("conannouncements.aspx")
					? `<a href="CONApplications/EmergencyCONApplications.aspx">Emergency CON</a>
		<a href="CONApplications/RegularCONApplications.aspx">Regular CON</a>
		<a href="CONRules.pdf">Rules</a><a href="resolution-1.pdf">Board action</a>
		<a href="notice.pdf">Administrative announcement</a>
		<a href="other.pdf">Policy notice</a>`
					: request.url.includes("Emergency")
						? '<a href="emergency.pdf">Emergency application</a>'
						: '<a href="application.pdf">Application</a>',
			),
	);
	const result = await readShpdaSource(
		{
			...sourceDefaults,
			id: "shpda-con-announcements",
			name: "Example",
			adapter: "shpda-http",
			params: {},
			url: "http://example.test/Announcements/certificateofneed/conannouncements.aspx",
		},
		http,
	);
	assert.deepEqual(
		result.signals.map((s) => new URL(s.source_url).pathname.split("/").at(-1)),
		["emergency.pdf", "application.pdf"],
	);
});

test("SHPDA keeps each filing's own actions up to the next agenda heading", () => {
	const cases = agendaSignals({
		parent: {
			external_id: "board",
			title: "Example board",
			category: "medical",
			source_url: "http://example.test/board.pdf",
		},
		text: `A. AL2099-401 County: Mobile, Example Care: Proposes to add two beds.
   The applicant withdrew its contested case.
B. AL2099-402 County: Houston, Example Health: Proposes to relocate.
   Project modification request filed yesterday.
C. Project Modification:
   AL2099-403 County: Baldwin
   Project Description: Build an imaging center. Opposition: None
   For Informational Purposes Only:
   The next project was approved. No exceptions were filed.
   Contested Case:
   AL2099-404 County: Houston, Example Clinic: Proposes to renovate Building A.`,
	});
	assert.deepEqual(
		cases.map((item) => item.summary),
		[
			"Proposes to add two beds. The applicant withdrew its contested case.",
			"Proposes to relocate. Project modification request filed yesterday.",
			"Build an imaging center. Opposition: None",
			"Proposes to renovate Building A.",
		],
	);
});

test("SHPDA uses the project county and ignores references to other clinics", () => {
	const result = agendaSignals({
		parent: {
			external_id: "cases",
			title: "CON cases",
			category: "medical",
			source_url: "http://example.test/cases.pdf",
		},
		text: `AL2027-101 Jefferson County
Project Description: Relocate services from an existing Mobile County clinic.
AL2027-102
County: Jefferson
Expand the Mobile County clinic.
AL2027-103
Houston County
Project Description: Transfer services from a Mobile County office.
AL2027-104
Project Description: Relocate a Mobile County office.`,
	});
	assert.deepEqual(
		result.map((s) => [s.external_id, s.county]),
		[["cases#AL2027-103", "Houston"]],
	);
});

test("SHPDA cases separate the hospital headline from the project description and cut at a word boundary", () => {
	const parent: RadarSignal = {
		external_id: "example-packet",
		source_url: "https://records.example.test/notice.pdf",
		title: "Example CON packet",
		category: "medical",
	};
	const long = "build and equip a new outpatient treatment pavilion "
		.repeat(6)
		.trim();
	const [project, fallback] = agendaSignals({
		parent,
		text: `AL2099-101 County: Mobile, Example Care d/b/a Example Hospital, AL: Proposes to add an outpatient clinic.
AL2099-102 County: Mobile, Example Care d/b/a Example Hospital, AL: Proposes to ${long}.`,
	});
	assert.equal(
		project?.title,
		"Example Hospital asks to add an outpatient clinic (Certificate of Need application AL2099-101)",
	);
	assert.equal(project?.summary, "Proposes to add an outpatient clinic.");
	assert.ok(project);
	assert.ok(
		classifySignal({
			source: {
				adapter: "shpda-http",
				default_confidence: "official",
				signal_tier: 2,
			},
			title: project.title,
			summary: project.summary ?? "",
		}).relevance > 0,
	);
	assert.ok(fallback);
	const prefix = "Example Hospital asks to ";
	const suffix = " (Certificate of Need application AL2099-102)";
	assert.ok(fallback.title.startsWith(prefix));
	assert.ok(fallback.title.length <= 200);
	assert.ok(fallback.title.endsWith(`…${suffix}`));
	assert.ok(
		long.startsWith(
			`${fallback.title.slice(prefix.length, -suffix.length - 1)} `,
		),
	);
	assert.equal(fallback.summary, `Proposes to ${long}.`);
});

test("SHPDA applicants and specialty filings stay visible without generic medical terms", () => {
	const parent: RadarSignal = {
		external_id: "example-packet",
		source_url: "https://records.example.test/notice.pdf",
		title: "Example CON packet",
		category: "medical",
	};
	const cases = agendaSignals({
		parent,
		text: `AL2099-111
Example Comfort Services
County: Mobile
Project Description: Proposes to offer additional hospice services.
AL2099-112 County: Houston, Example Services d/b/a Example Imaging, AL: Proposes to acquire an imaging scanner.
AL2099-113 County: Baldwin, Example Support d/b/a Example Nursing, AL: Proposes to add sixteen nursing beds.`,
	});
	assert.deepEqual(
		cases.map(({ title, summary }) => [title, summary]),
		[
			[
				"Example Comfort Services asks to offer additional hospice services (Certificate of Need application AL2099-111)",
				"Proposes to offer additional hospice services.",
			],
			[
				"Example Imaging asks to acquire an imaging scanner (Certificate of Need application AL2099-112)",
				"Proposes to acquire an imaging scanner.",
			],
			[
				"Example Nursing asks to add sixteen nursing beds (Certificate of Need application AL2099-113)",
				"Proposes to add sixteen nursing beds.",
			],
		],
	);
	for (const { title, summary } of cases)
		assert.equal(
			classifySignal({
				source: {
					adapter: "shpda-http",
					default_confidence: "official",
					signal_tier: 2,
				},
				title,
				summary: summary ?? "",
			}).relevance,
			65,
			title,
		);
});

test("municipal licenses and routine permits cannot supply a medical classification", () => {
	const source = {
		adapter: "civicclerk",
		default_confidence: "official",
		signal_tier: 1,
	} as const;
	for (const title of [
		"Application for a Certificate of Need for Dumpster Service",
		"Renewal of solid waste franchise",
		"Lounge liquor license at Example Hospital Café",
		"Alcohol permit for the Example Clinic fundraiser",
		"Noise permit for Example Medical Center",
		"Sign permit for Example Dental Office",
	]) {
		assert.notEqual(
			classifySignal({
				source,
				title,
				summary: "Certificate of need",
				category: "medical",
			}).category,
			"medical",
			title,
		);
	}
	assert.equal(
		classifySignal({
			source,
			title: "Site plan for Example Dental Office",
			summary: "The plan includes a dumpster enclosure and signs.",
		}).category,
		"medical",
	);
});
