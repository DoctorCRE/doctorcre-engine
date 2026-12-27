import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Hono } from "hono";
import {
	groundEdition,
	RADAR_EDITION_VERSION,
	RADAR_INGEST_VERSION,
	type RadarCard,
	type RadarEdition,
	type RadarIngestItem,
	type RadarSnapshot,
	type RadarSnapshotRead,
	radarEditionInputSchema,
	radarEditionSchema,
} from "../../shared/territory-radar.ts";
import { nextTransaction } from "../next-connection.ts";
import type { NextSaveEnv } from "../next-door.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import { partnerApi } from "../worker.ts";
import { editionRead, fallbackEdition, radarHeadline } from "./edition.ts";
import { saveRadarBatch } from "./ingest.ts";
import { territoryRadarJobs } from "./jobs.ts";
import { radarOpenEditionWeek } from "./schedule.ts";
import {
	composeSnapshot,
	editionInput,
	saveEdition,
	storeSnapshot,
} from "./snapshot.ts";

const card = (item_id: string, overrides: Partial<RadarCard> = {}) =>
	({
		item_id,
		title: "Harbor Regional Hospital adds a patient tower",
		summary: "Plans show a four-story tower beside the emergency department.",
		corridor: "pensacola",
		category: "medical",
		stage: "approved",
		previous_stage: "filed",
		confidence: "official",
		signal_tier: 1,
		relevance: 90,
		source_name: "Example County",
		source_url: "https://records.example.test/1",
		published_at: null,
		my_state: null,
		corroborations: 0,
		...overrides,
	}) satisfies RadarCard;

const story = (item_ids: string[]) => ({
	headline: "Harbor Regional Hospital goes vertical",
	kicker: "Pensacola · Medical",
	corridor: "pensacola" as const,
	category: "medical" as const,
	writeup: "A four-story tower is coming beside the emergency department.",
	why_it_matters: "More beds bring more staff and referrals to nearby offices.",
	item_ids,
});

const edition = (overrides: Partial<RadarEdition> = {}): RadarEdition => ({
	masthead: "Gulf Coast Development Dispatch",
	editors_note: "A big week for hospitals and drive-thrus.",
	lead_story: null,
	briefs: [],
	corridor_dispatches: [],
	rumor_mill: [],
	composed_by: "editorial",
	composed_at: "2027-01-04T02:45:00Z",
	...overrides,
});

test("an edition opens for the coming Monday only from 36 hours before its cutoff", () => {
	for (const [at, expected] of [
		["2027-01-04T02:00:00Z", "2027-01-04"],
		["2027-01-04T12:00:00Z", "2027-01-04"],
		["2027-01-04T13:00:00Z", null],
		["2027-01-06T15:00:00Z", null],
		["2027-01-10T00:30:00Z", "2027-01-11"],
		["2027-01-09T23:00:00Z", null],
	] as const)
		assert.equal(radarOpenEditionWeek({ at: new Date(at) }), expected, at);
});

const signals = [
	{
		id: "a",
		corridor: "pensacola",
		category: "medical",
		confidence: "official",
	},
	{ id: "b", corridor: "bay", category: "retail", confidence: "rumor" },
	{
		id: "c",
		corridor: "pensacola",
		category: "mixed_use",
		confidence: "reported",
	},
	{
		id: "d",
		corridor: "pensacola",
		category: "restaurant",
		confidence: "official",
	},
] as const;

const lanes = {
	headline: "Bayside Bowling & Lanes eyes a pad",
	corridor: "bay",
	writeup: "Talk of lanes.",
	item_ids: ["b"],
} as const;

test("grounding drops any story citing a record the week never stored and refuses a wholly invented edition", () => {
	assert.deepEqual(
		groundEdition(
			edition({
				lead_story: story(["a", "a"]),
				briefs: [story(["a", "made-up"])],
				rumor_mill: [{ ...lanes, item_ids: [...lanes.item_ids] }],
			}),
			signals,
		),
		{
			edition: edition({
				lead_story: story(["a"]),
				rumor_mill: [{ ...lanes, item_ids: [...lanes.item_ids] }],
			}),
			dropped: 2,
		},
	);
	assert.equal(
		groundEdition(edition({ lead_story: story(["invented"]) }), signals),
		null,
	);
	assert.equal(
		radarEditionSchema.safeParse(
			edition({ editors_note: "Your favorite brokerage newsletter." }),
		).success,
		false,
	);
});

test("a story stands only when every record it cites shares its corridor and kind, and rumors only in the Rumor Mill", () => {
	for (const lead_story of [
		story(["b"]),
		{ ...story(["b"]), corridor: "bay", category: "retail" },
		story(["c"]),
		story(["a", "c"]),
		{ ...story(["a"]), category: "mixed_use" },
	] as const)
		assert.equal(
			groundEdition(edition({ lead_story }), signals),
			null,
			lead_story.item_ids.join(),
		);
	const around = {
		corridor: "pensacola",
		headline: "Around town",
		writeup: "Sunshine Drive-Thru Coffee is coming.",
		item_ids: ["d", "a"],
	} as const;
	const lanesApproved = {
		...around,
		writeup: "Coffee is coming, and Bayside Bowling & Lanes won approval.",
		item_ids: ["d", "b"],
	} as const;
	assert.equal(
		groundEdition(
			edition({
				corridor_dispatches: [{ ...lanesApproved, item_ids: ["b"] }],
			}),
			signals,
		),
		null,
	);
	assert.equal(
		groundEdition(
			edition({
				corridor_dispatches: [{ ...lanesApproved, item_ids: ["d", "b"] }],
			}),
			signals,
		),
		null,
	);
	const mixedUse = { ...story(["c"]), category: "mixed_use" } as const;
	assert.deepEqual(
		groundEdition(
			edition({
				lead_story: story(["a"]),
				briefs: [
					{ ...story(["d"]), corridor: "bay", category: "restaurant" },
					story(["c"]),
					mixedUse,
				],
				corridor_dispatches: [
					{ ...lanesApproved, item_ids: ["d", "b"] },
					{ ...around, item_ids: ["d", "a"] },
				],
				rumor_mill: [
					{ ...lanes, item_ids: ["b"] },
					{ ...lanes, corridor: "pensacola", item_ids: ["b"] },
				],
			}),
			signals,
		),
		{
			edition: edition({
				lead_story: story(["a"]),
				briefs: [mixedUse],
				corridor_dispatches: [{ ...around, item_ids: ["d", "a"] }],
				rumor_mill: [{ ...lanes, item_ids: ["b"] }],
			}),
			dropped: 5,
		},
	);
});

test("a week with signals needs a grounded story, and only a quiet week prints a note alone", () => {
	assert.equal(groundEdition(edition(), signals), null);
	assert.deepEqual(groundEdition(edition(), []), {
		edition: edition(),
		dropped: 0,
	});
	assert.equal(groundEdition(edition({ lead_story: story(["a"]) }), []), null);
});

test("the edition keeps a CON case number at the end of a 200-character headline", () => {
	const title =
		"Example Imaging asks to expand imaging access and equip the new facility with modern diagnostic equipment, additional exam rooms, and patient intake space… (Certificate of Need application AL2099-712)";
	assert.equal(title.length, 200);
	assert.equal(radarHeadline(title), title);
});

test("the fallback paper cleans filing numbering, cites the reported stage and source, and names a grounded next step", () => {
	const snapshot: RadarSnapshot = {
		schema_version: "territory-radar-snapshot.v1",
		week_of: "2027-01-04",
		window: { from: "2026-12-28T12:30:00Z", to: "2027-01-04T12:30:00Z" },
		collector: { last_run_finished_at: null, missing: false },
		top: [
			card("lead", {
				title: "449.2.2  Harbor Regional Hospital tower:",
				summary:
					"Plans show a four-story tower. It sits beside the emergency department on Example Rd. near the garage. Staff parking moves north. A drop-off loop is added. Work would start next year.",
			}),
			card("brief", {
				title: "2. Sunshine Drive-Thru Coffee",
				category: "restaurant",
				corridor: "bay",
				previous_stage: null,
				stage: "filed",
				source_name: "Alabama SHPDA CON announcements and CONRB meetings",
				summary:
					"A double-lane pad is planned. The site plan shows a bypass lane.",
			}),
			card("withdrawn", {
				title: "Example Commons retail pad",
				category: "retail",
				stage: "withdrawn",
				previous_stage: "approved",
				source_name: "Example City Council",
				summary: "",
			}),
			card("fourth", { title: "Example Clinic expansion" }),
			card("fifth", { title: "Example Surgery Suites" }),
		],
		corridors: [
			{
				corridor: "bay",
				label: "Panama City · Panama City Beach",
				group: "core",
				items: [
					card("d1", { title: "Example Corridor retail pad" }),
					card("d2", {
						title: "Example volunteers reporting unauthorized construction to",
					}),
					card("d3", {
						title:
							"ERP Permit Determination/Exemption: FPID No. 999999-1-11-01 SR 909 (Example St) 3R from Sample Dr to US 900",
					}),
					card("d4", { title: "Example clinic site plan" }),
					card("d5", { title: "Example community center" }),
				],
				more: 4,
			},
		],
		rumor_watch: [
			card("rumor", {
				title: "Bayside Bowling & Lanes rumored",
				confidence: "rumor",
				category: "retail",
				summary: "",
			}),
		],
		counts: { stories: 4, items: 4, stage_changes: 1 },
	};
	const paper = fallbackEdition(snapshot);
	assert.equal(paper.composed_by, "fallback");
	assert.equal(paper.lead_story?.headline, "Harbor Regional Hospital tower");
	assert.deepEqual(paper.lead_story?.item_ids, ["lead"]);
	assert.equal(
		paper.lead_story?.writeup,
		"Plans show a four-story tower. It sits beside the emergency department on Example Rd. near the garage. Staff parking moves north. Approved, per Example County (previously filed).",
		"the lead runs four sentences and the stage change reads neutrally",
	);
	assert.equal(
		paper.lead_story?.why_it_matters,
		"Building permits are the next public step after an approval.",
	);
	assert.deepEqual(
		paper.briefs.map(({ headline, writeup, why_it_matters }) => [
			headline,
			writeup,
			why_it_matters,
		]),
		[
			[
				"Sunshine Drive-Thru Coffee",
				"A double-lane pad is planned. Filed with the Alabama health planning agency.",
				"A hearing date on the public agenda comes next.",
			],
			[
				"Example Commons retail pad",
				"Withdrawn or denied, per Example City Council (previously approved).",
				"A revised application would put the site back on the record.",
			],
			[
				"Example Clinic expansion",
				"Plans show a four-story tower beside the emergency department. Approved, per Example County (previously filed).",
				"Building permits are the next public step after an approval.",
			],
		],
		"three front-page briefs at most, each two sentences plus what to watch",
	);
	for (const story of [paper.lead_story, ...paper.briefs])
		assert.doesNotMatch(story?.writeup ?? "", /\bup from\b/);
	assert.equal(
		paper.corridor_dispatches[0]?.writeup,
		"Example Corridor retail pad\nExample St road work, from Sample Dr to US 900\nExample clinic site plan",
	);
	assert.match(paper.rumor_mill[0]?.writeup ?? "", /Unconfirmed talk/);
	assert.equal(paper.editors_note, "4 stories this week.");
	assert.equal(radarHeadline("Sec. 12-3"), "Sec. 12-3");
	assert.equal(
		radarHeadline(
			"Certificate of Need application AL2025-014: Health Care Authority d/b/a Example Medical Center, Example County, AL: Proposes to develop and construct an 85,155 square foot tower addition, the",
		),
		"Certificate of Need application AL2025-014: Health Care Authority d/b/a Example Medical Center, Example County, AL: Proposes to develop and construct an 85,155 square foot tower addition…",
	);
	assert.equal(
		radarHeadline(
			`${"Certificate of Need application AL2025-020: Example Regional Medical Center proposes an outpatient surgery center and medical office building in the city of Mobi".padEnd(196, "x")} Mobi`,
		).endsWith("…"),
		true,
	);
	assert.equal(
		radarHeadline(
			"Certificate of Need application AL2025-021: Example Hospital proposes expanding inpatient rooms, operating suites, and an outpatient clinic pavilion at Example Campus and th"
				.padEnd(200, " ")
				.trimEnd(),
		),
		"Certificate of Need application AL2025-021: Example Hospital proposes expanding inpatient rooms, operating suites, and an outpatient clinic pavilion at Example Campus and th",
	);
	const twoHundred =
		"Certificate of Need application AL2025-021: Example Hospital proposes expanding inpatient rooms, operating suites, an emergency wing, and an outpatient pavilion at Example Hospital and th".padEnd(
			200,
			"x",
		);
	assert.equal(twoHundred.length, 200);
	assert.equal(
		radarHeadline(twoHundred),
		"Certificate of Need application AL2025-021: Example Hospital proposes expanding inpatient rooms, operating suites, an emergency wing, and an outpatient pavilion at Example Hospital…",
	);
	assert.ok(radarEditionSchema.safeParse(paper).success);
});

test("a stored edition with more briefs than a new paper prints still parses and reads in full", () => {
	const briefs = ["a", "b", "c", "d", "e", "f"].map((id) => story([id]));
	const stored = edition({ lead_story: story(["lead"]), briefs });
	assert.ok(radarEditionSchema.safeParse(stored).success);
	const read = editionRead(stored, (id) => card(id));
	assert.equal(read.briefs.length, 6);
});

test("a partner's paper keeps the sources they still see and lets the next story lead", () => {
	const shown = new Map([["b", card("b")]]);
	const read = editionRead(
		edition({
			lead_story: story(["a"]),
			briefs: [story(["b", "a", "b"])],
		}),
		(id) => shown.get(id),
	);
	assert.deepEqual(
		read.lead_story?.sources.map(({ item_id }) => item_id),
		["b"],
	);
	assert.deepEqual(read.briefs, []);
});

const a = "00000000-0000-4000-8000-000000000101";
const b = "00000000-0000-4000-8000-000000000102";

test("the editor posts a grounded edition each partner reads with live sources and private dismissals", async (t) => {
	const fresh = copyTest();
	t.after(fresh.cleanup);
	await fresh.setup();
	const { db } = fresh;
	const market = "00000000-0000-4000-8000-000000000301";
	await db.query(`
		set engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${a}', 'person', 'Example A'), ('${b}', 'person', 'Example B');
		insert into app_user (id, slug, is_account_partner) values
			('${a}', 'example_a', true), ('${b}', 'example_b', true);
		insert into market (id, name) values ('${market}', 'Example Market');
		insert into market_city (market_id, city) values ('${market}', 'Example Town');
		insert into lead_radar_source (id, name, adapter, cadence)
		values ('example', 'Example source', 'example', 'weekly');
		insert into candidate (id, source, source_key, source_row, name, qualification)
		values ('00000000-0000-4000-8000-000000000501', 'example', 'example',
			'{"city":"Example Town","vertical":"dental","play_category":"expansion"}',
			'Example Dental Lead', 'Example qualification');
		insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary)
		select id, 'example', 'example', current_date, 'Example expansion' from candidate;`);
	const signal = (
		letter: string,
		overrides: Partial<RadarIngestItem>,
	): RadarIngestItem => ({
		fingerprint: letter.repeat(64),
		story_key: letter.repeat(64),
		source_id: "civicclerk-escambiacofl",
		external_id: letter,
		corridor: "pensacola",
		market_id: market,
		jurisdiction: "Example County",
		category: "medical",
		stage: "approved",
		signal_tier: 1,
		confidence: "official",
		relevance: 90,
		title: "Harbor Regional Hospital dental wing",
		summary: "4,000 sf. Permitted use: Dental.",
		location_text: "Example Town",
		source_url: "https://records.example.test/1",
		source_name: "Example County",
		published_at: "2027-01-02T18:00:00Z",
		detected_at: "2027-01-04T02:10:00Z",
		...overrides,
	});
	await nextTransaction(fresh.connectionString, "save", (tx) =>
		saveRadarBatch(
			tx,
			{
				schema_version: RADAR_INGEST_VERSION,
				run_key: randomUUID(),
				collector_version: "example",
				started_at: "2027-01-04T02:00:00Z",
				finished_at: "2027-01-04T02:40:00Z",
				sources: [],
				items: [
					signal("a", {}),
					signal("b", {
						title: "Sunshine Drive-Thru Coffee breaks ground",
						category: "restaurant",
						relevance: 60,
						summary: "Two drive-thru lanes.",
					}),
					signal("c", {
						title: "Bayside Bowling & Lanes rumored",
						category: "retail",
						confidence: "rumor",
						stage: "rumored",
						summary: "Talk of lanes.",
					}),
					signal("d", {
						story_key: "a".repeat(64),
						title: "Permit issued for the Harbor Regional tower",
						relevance: 70,
						source_url: "https://records.example.test/4",
					}),
					signal("e", {
						title: "Example Commons shops and apartments filed",
						category: "mixed_use",
						stage: "filed",
						relevance: 50,
						summary: "Ground-floor shops under three floors of apartments.",
						source_url: "https://records.example.test/5",
					}),
				],
			},
			"c".repeat(64),
		),
	);
	const sunday = new Date("2027-01-04T02:50:00Z");
	const input = await nextTransaction(fresh.connectionString, "job", (tx) =>
		editionInput(tx, sunday),
	);
	assert.equal(input?.week_of, "2027-01-04");
	assert.deepEqual(
		radarEditionInputSchema.parse(JSON.parse(JSON.stringify(input))),
		JSON.parse(JSON.stringify(input)),
	);
	const ids = Object.fromEntries(
		(input?.items ?? []).map(({ id, title }) => [title.split(" ")[0], id]),
	);
	assert.equal(Object.keys(ids).length, 5);
	const hospital = ids.Harbor ?? "";
	const drive = ids.Sunshine ?? "";
	const bowling = ids.Bayside ?? "";
	const permit = ids.Permit ?? "";
	const commons = ids.Example ?? "";
	const lanesApproved = {
		corridor: "pensacola",
		headline: "Coffee and lanes",
		writeup: "Coffee is coming, and Bayside Bowling & Lanes won approval.",
		item_ids: [drive, bowling],
	} as const;

	const binding = { connectionString: fresh.connectionString };
	const env = { DATABASE: binding, DATABASE_WRITER: binding };
	const post = (body: unknown) =>
		territoryRadarJobs.request(
			"/territory-radar/edition",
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
	const posted = edition({
		lead_story: story([hospital]),
		briefs: [
			story([hospital, "00000000-0000-4000-8000-00000000beef"]),
			story([commons]),
			story([permit]),
			story([permit, hospital]),
		],
		corridor_dispatches: [
			{
				corridor: "pensacola",
				headline: "Pensacola wakes up hungry",
				writeup: "Two drive-thru lanes are coming.",
				item_ids: [drive],
			},
			{ ...lanesApproved, item_ids: [...lanesApproved.item_ids] },
		],
		rumor_mill: [
			{
				headline: "Lanes on the way?",
				corridor: "pensacola",
				writeup: "Talk of lanes.",
				item_ids: [bowling],
			},
		],
	});
	const missingWeek = await post({
		schema_version: RADAR_EDITION_VERSION,
		week_of: "2026-01-05",
		edition: posted,
	});
	assert.equal(missingWeek.status, 409);
	assert.deepEqual(await missingWeek.json(), { error: "edition_closed" });

	await nextTransaction(fresh.connectionString, "save", (tx) =>
		storeSnapshot(tx, "2027-01-04", new Date("2027-01-04T12:30:00Z")),
	);
	const app = new Hono<NextSaveEnv>();
	app.use("*", async (c, next) => {
		const slug = c.req.header("X-Test-Partner") ?? "example_a";
		c.set("partner", { slug, display: slug });
		await next();
	});
	app.route("/", partnerApi);
	const read = async (partner: string) => {
		const response = await app.request(
			"/api/engine/territory-radar/snapshot",
			{ headers: { "X-Test-Partner": partner } },
			env,
		);
		assert.equal(response.status, 200);
		return (await response.json<RadarSnapshotRead>()).edition;
	};
	const fallback = await read("example_a");
	assert.equal(fallback.composed_by, "fallback");
	assert.equal(fallback.lead_story?.sources[0]?.item_id, hospital);

	for (const [body, status, error] of [
		[{ schema_version: RADAR_EDITION_VERSION }, 400, "invalid_edition"],
		[
			{
				schema_version: RADAR_EDITION_VERSION,
				week_of: "2027-01-04",
				edition: edition({ lead_story: story([randomUUID()]) }),
			},
			422,
			"ungrounded_edition",
		],
		[
			{
				schema_version: RADAR_EDITION_VERSION,
				week_of: "2027-01-04",
				edition: edition({ lead_story: story([bowling]) }),
			},
			422,
			"ungrounded_edition",
		],
		[
			{
				schema_version: RADAR_EDITION_VERSION,
				week_of: "2027-01-04",
				edition: edition({
					editors_note: "Harbor Regional Hospital won approval this week.",
				}),
			},
			422,
			"ungrounded_edition",
		],
		[
			{
				schema_version: RADAR_EDITION_VERSION,
				week_of: "2027-01-04",
				edition: edition({ lead_story: story([commons]) }),
			},
			422,
			"ungrounded_edition",
		],
		[
			{
				schema_version: RADAR_EDITION_VERSION,
				week_of: "2027-01-04",
				edition: edition({
					corridor_dispatches: [
						{ ...lanesApproved, item_ids: [...lanesApproved.item_ids] },
					],
				}),
			},
			422,
			"ungrounded_edition",
		],
	] as const) {
		const response = await post(body);
		assert.equal(response.status, status);
		assert.deepEqual(await response.json(), { error });
	}
	const saved = await post({
		schema_version: RADAR_EDITION_VERSION,
		week_of: "2027-01-04",
		edition: posted,
	});
	assert.equal(saved.status, 200);
	assert.deepEqual(await saved.json(), {
		week_of: "2027-01-04",
		dropped_item_ids: 5,
	});
	const {
		rows: [stored],
	} = await db.query<{ edition: RadarEdition }>(
		"select payload -> 'edition' as edition from territory_radar_snapshot where week_of = '2027-01-04'",
	);
	assert.deepEqual(stored?.edition.lead_story?.item_ids, [hospital]);
	assert.deepEqual(
		stored?.edition.briefs.map(({ item_ids }) => item_ids),
		[[permit], [permit, hospital]],
	);

	const editorial = await read("example_a");
	assert.equal(editorial.composed_by, "editorial");
	assert.equal(editorial.lead_story?.headline, posted.lead_story?.headline);
	assert.deepEqual(
		editorial.corridor_dispatches.map(({ headline, sources }) => [
			headline,
			sources.map(({ item_id }) => item_id),
		]),
		[["Pensacola wakes up hungry", [drive]]],
	);
	assert.deepEqual(
		editorial.briefs.map(({ sources }) =>
			sources.map(({ item_id, source_url, my_state }) => [
				item_id,
				source_url,
				my_state,
			]),
		),
		[
			[[permit, "https://records.example.test/4", null]],
			[
				[permit, "https://records.example.test/4", null],
				[hospital, "https://records.example.test/1", null],
			],
		],
	);
	assert.deepEqual(
		editorial.lead_story?.sources[0]?.live_matches?.targets.map(
			({ name }) => name,
		),
		["Example Dental Lead"],
	);
	assert.equal(editorial.rumor_mill[0]?.sources[0]?.confidence, "rumor");

	const dismiss = await app.request(
		`/api/engine/territory-radar/items/${hospital}/state`,
		{
			method: "POST",
			headers: {
				"X-Test-Partner": "example_a",
				"content-type": "application/json",
			},
			body: JSON.stringify({ state: "dismissed" }),
		},
		env,
	);
	assert.equal(dismiss.status, 200);
	const dismissed = await read("example_a");
	assert.equal(dismissed.lead_story, null);
	assert.deepEqual(dismissed.briefs, []);
	assert.equal(
		(await read("example_b")).lead_story?.sources[0]?.item_id,
		hospital,
	);

	const nextSunday = new Date("2027-01-10T23:00:00Z");
	const midweek = new Date("2027-01-13T15:00:00Z");
	const quiet = await nextTransaction(
		fresh.connectionString,
		"save",
		async (tx) => [
			await editionInput(tx, nextSunday),
			await saveEdition(
				tx,
				{ week_of: "2027-01-18", edition: edition() },
				midweek,
			),
		],
	);
	assert.deepEqual(quiet, [
		{
			schema_version: "territory-radar-edition-input.v1",
			week_of: "2027-01-11",
			items: [],
		},
		{ error: "edition_closed" },
	]);
	assert.deepEqual(
		await nextTransaction(fresh.connectionString, "save", (tx) =>
			saveEdition(
				tx,
				{ week_of: "2027-01-11", edition: edition() },
				nextSunday,
			),
		),
		{ week_of: "2027-01-11", dropped_item_ids: 0 },
	);
	await db.query(
		await readSchema("grant-territory-radar-snapshot-edition.sql"),
	);
	assert.equal(
		(
			await db.query(
				"select payload -> 'edition' ->> 'composed_by' as by from territory_radar_snapshot where week_of = '2027-01-11'",
			)
		).rows[0]?.by,
		"editorial",
	);
});

test("generic agenda links and code clauses never lead the paper while real developments exist", () => {
	const detected_at = "2027-01-02T12:00:00Z";
	const base = {
		detected_at,
		stage_changed_at: null,
		previous_stage: null,
		confidence: "official" as const,
		signal_tier: 1 as const,
		source_name: "Example County",
		source_url: "https://records.example.test/1",
		published_at: null,
		summary: "",
	};
	const noise = [
		"Agenda",
		"Packet",
		"PDF",
		"449.2.2      The Guidelines",
		"10    Failure to comply",
	].flatMap((title, kind) =>
		Array.from({ length: 6 }, (_, n) => ({
			...base,
			id: `noise-${kind}-${n}`,
			story_key: `noise-${kind}-${n}`,
			title,
			corridor: "pensacola" as const,
			category: "other" as const,
			stage: "filed" as const,
			relevance: 70,
		})),
	);
	const real = {
		...base,
		id: "real",
		story_key: "real",
		title: "1200 Navy Blvd medical plaza proposed",
		corridor: "bay" as const,
		category: "medical" as const,
		stage: "announced" as const,
		relevance: 45,
	};
	const snapshot = composeSnapshot({
		week_of: "2027-01-04",
		items: [...noise, real],
		states: {},
		latest_run_finished_at: null,
	});
	assert.deepEqual(snapshot.counts, { stories: 1, items: 1, stage_changes: 0 });
	const paper = fallbackEdition(snapshot);
	assert.deepEqual(paper.lead_story?.item_ids, ["real"]);
	assert.equal(
		paper.lead_story?.headline,
		"1200 Navy Blvd medical plaza proposed",
	);
	assert.deepEqual(
		paper.corridor_dispatches.map(({ corridor }) => corridor),
		[],
	);
	assert.equal(paper.editors_note, "1 story this week.");
});
