import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type RadarEditionInput,
	radarEditionPostSchema,
} from "../../shared/territory-radar.ts";
import { composeEdition, type RadarEditor } from "./edition.ts";
import { runEdition } from "./runtime.ts";

const hospital = "00000000-0000-4000-8000-00000000a001";
const drive = "00000000-0000-4000-8000-00000000a002";
const bowling = "00000000-0000-4000-8000-00000000a003";
const commons = "00000000-0000-4000-8000-00000000a004";
const invented = "00000000-0000-4000-8000-00000000dead";
const now = new Date("2027-01-04T02:50:00Z");

const item = (
	id: string,
	overrides: Partial<RadarEditionInput["items"][number]> = {},
) => ({
	id,
	story_key: id.replaceAll("-", "").padEnd(64, "0"),
	corridor: "pensacola" as const,
	category: "medical" as const,
	stage: "approved" as const,
	previous_stage: null,
	confidence: "official" as const,
	relevance: 90,
	title: "Harbor Regional Hospital adds a patient tower",
	summary: "Plans show a four-story tower.",
	source_name: "Example County",
	published_at: null,
	...overrides,
});

const input: RadarEditionInput = {
	schema_version: "territory-radar-edition-input.v1",
	week_of: "2027-01-04",
	items: [
		item(hospital),
		item(drive, {
			title: "Sunshine Drive-Thru Coffee breaks ground",
			category: "restaurant",
			relevance: 60,
			summary: "x".repeat(900),
		}),
	],
};

const story = (item_ids: string[]) => ({
	headline: "Harbor Regional Hospital goes vertical",
	kicker: "Pensacola · Medical",
	corridor: "pensacola",
	category: "medical",
	writeup: "A four-story tower is coming.",
	why_it_matters: "More beds bring more staff to nearby offices.",
	item_ids,
});

const answer = {
	editors_note: "Hospitals and drive-thrus led the week.",
	lead_story: story([hospital]),
	briefs: [story([hospital, invented])],
	corridor_dispatches: [
		{
			corridor: "pensacola",
			headline: "Coffee comes to the corner",
			writeup: "Two lanes are coming.",
			item_ids: [drive],
		},
	],
	rumor_mill: [],
};

test("the composer briefs the editor, keeps grounded stories and stamps the edition", async () => {
	const tasks: { prompt: string; input: string }[] = [];
	const result = await composeEdition({
		input,
		now,
		editor: async (task) => {
			tasks.push(task);
			return answer;
		},
	});
	assert.ok("edition" in result);
	assert.equal(result.edition.masthead, "Gulf Coast Development Dispatch");
	assert.equal(result.edition.composed_by, "editorial");
	assert.equal(result.edition.composed_at, now.toISOString());
	assert.deepEqual(result.edition.lead_story?.item_ids, [hospital]);
	assert.deepEqual(result.edition.briefs, []);
	const [task] = tasks;
	assert.match(task?.prompt ?? "", /Never describe DoctorCRE as a brokerage/);
	assert.match(
		task?.prompt ?? "",
		/parades, holiday events, charity giveaways/,
	);
	const sent = JSON.parse(task?.input ?? "{}");
	assert.deepEqual(
		sent.items.map(({ id }: { id: string }) => id),
		[hospital, drive],
	);
	assert.equal(sent.items[1].summary.length, 400);
});

test("the editor is asked for a tight front page, and a new paper keeps one lead and three briefs", async () => {
	const tasks: { prompt: string }[] = [];
	const result = await composeEdition({
		input,
		now,
		editor: async (task) => {
			tasks.push(task);
			return {
				...answer,
				briefs: Array.from({ length: 5 }, (_, index) => ({
					...story([hospital]),
					headline: `Brief ${index + 1}`,
				})),
			};
		},
	});
	assert.ok("edition" in result);
	assert.deepEqual(
		result.edition.briefs.map(({ headline }) => headline),
		["Brief 1", "Brief 2", "Brief 3"],
	);
	const prompt = tasks[0]?.prompt ?? "";
	assert.match(prompt, /editors_note \(two sentences/);
	assert.match(prompt, /briefs \(up to 3\)/);
	assert.match(
		prompt,
		/lead_story writeup runs up to four sentences and a brief's up to two/,
	);
	assert.match(
		prompt,
		/why_it_matters is one specific sentence about the local implication/,
	);
	assert.match(prompt, /say plainly what is not yet known/);
});

test("one overlong roundup, an extra field or a crowded rumor mill no longer sinks the paper", async () => {
	const tasks: { prompt: string }[] = [];
	const rumor = item(commons, { confidence: "rumor" });
	const result = await composeEdition({
		input: { ...input, items: [...input.items, rumor] },
		now,
		editor: async (task) => {
			tasks.push(task);
			return {
				...answer,
				week_of: "2027-01-04",
				lead_story: { ...story([hospital]), source: "Example County" },
				briefs: [{ ...story([hospital]), writeup: "x".repeat(1300) }],
				corridor_dispatches: [
					{
						...answer.corridor_dispatches[0],
						item_ids: Array.from({ length: 13 }, () => drive),
					},
					{ ...answer.corridor_dispatches[0], kicker: "Pensacola" },
				],
				rumor_mill: Array.from({ length: 7 }, (_, index) => ({
					headline: `Rumor ${index + 1}`,
					corridor: "pensacola",
					writeup: "Unconfirmed talk of a bowling alley.",
					item_ids: [commons],
				})),
			};
		},
	});
	assert.ok("edition" in result);
	assert.deepEqual(result.edition.lead_story, story([hospital]));
	assert.deepEqual(result.edition.briefs, []);
	assert.deepEqual(result.edition.corridor_dispatches, [
		answer.corridor_dispatches[0],
	]);
	assert.equal(result.edition.rumor_mill.length, 5);
	assert.match(tasks[0]?.prompt ?? "", /Each item_ids lists 1 to 12 ids/);
});

test("a failed, malformed or invented answer leaves the plain paper in place", async () => {
	const cases: [RadarEditor, string][] = [
		[
			async () => {
				throw new Error("editor_plan_limited");
			},
			"editor_plan_limited",
		],
		[async () => ({ editors_note: "Only a note." }), "invalid_output"],
		[
			async () => ({
				...answer,
				editors_note: "News from your local brokerage.",
			}),
			"invalid_output",
		],
		[
			async () => ({
				...answer,
				lead_story: story([invented]),
				corridor_dispatches: [],
			}),
			"ungrounded",
		],
	];
	for (const [editor, reason] of cases)
		assert.deepEqual(await composeEdition({ input, now, editor }), {
			reason,
		});
});

test("a misattributed or story-less answer on a week with signals leaves the plain paper in place", async () => {
	const withRumor: RadarEditionInput = {
		...input,
		items: [
			...input.items,
			item(bowling, {
				title: "Bayside Bowling & Lanes rumored",
				category: "retail",
				confidence: "rumor",
				stage: "rumored",
			}),
			item(commons, {
				title: "Example Commons shops and apartments filed",
				category: "mixed_use",
				stage: "filed",
			}),
		],
	};
	const noteOnly = {
		editors_note: "Harbor Regional Hospital won approval this week.",
		lead_story: null,
		briefs: [],
		corridor_dispatches: [],
		rumor_mill: [],
	};
	const lanesApproved = {
		corridor: "pensacola",
		headline: "Coffee and lanes",
		writeup: "Coffee is coming, and Bayside Bowling & Lanes won approval.",
		item_ids: [drive, bowling],
	};
	for (const answered of [
		{ ...noteOnly, lead_story: story([bowling]) },
		{ ...noteOnly, briefs: [story([drive])] },
		{ ...noteOnly, lead_story: story([commons]) },
		{ ...noteOnly, corridor_dispatches: [lanesApproved] },
		noteOnly,
	])
		assert.deepEqual(
			await composeEdition({
				input: withRumor,
				now,
				editor: async () => answered,
			}),
			{ reason: "ungrounded" },
		);
	const mixed = await composeEdition({
		input: withRumor,
		now,
		editor: async () => ({
			...noteOnly,
			lead_story: story([hospital]),
			briefs: [story([commons])],
			corridor_dispatches: [lanesApproved],
		}),
	});
	assert.ok("edition" in mixed);
	assert.deepEqual(mixed.edition.lead_story?.item_ids, [hospital]);
	assert.deepEqual(mixed.edition.briefs, []);
	assert.deepEqual(mixed.edition.corridor_dispatches, []);
	const quiet = await composeEdition({
		input: { ...input, items: [] },
		now,
		editor: async () => ({
			...noteOnly,
			editors_note: "A quiet week on the public record.",
		}),
	});
	assert.ok("edition" in quiet);
	assert.equal(
		quiet.edition.editors_note,
		"A quiet week on the public record.",
	);
});

const env = {
	ENGINE_ORIGIN: "https://engine.example.test",
	ENGINE_ACCESS_CLIENT_ID: "example-id",
	ENGINE_ACCESS_CLIENT_SECRET: "example-secret",
};

test("the edition step publishes to the Engine and never throws when it cannot", async () => {
	const requests: string[] = [];
	const bodies: unknown[] = [];
	const fetcher =
		(post: () => Response): typeof fetch =>
		async (url, init) => {
			const request = new Request(url, init);
			requests.push(`${request.method} ${new URL(request.url).pathname}`);
			assert.equal(request.headers.get("engine-job"), "territory_radar");
			if (request.method === "GET") return Response.json(input);
			bodies.push(await request.json());
			return post();
		};
	assert.deepEqual(
		await runEdition({
			env,
			now: () => now.getTime(),
			editor: async () => answer,
			fetcher: fetcher(() =>
				Response.json({ week_of: "2027-01-04", dropped_item_ids: 0 }),
			),
		}),
		{ edition: "published", week_of: "2027-01-04", dropped_item_ids: 0 },
	);
	assert.deepEqual(requests, [
		"GET /jobs/territory-radar/edition",
		"POST /jobs/territory-radar/edition",
	]);
	const posted = radarEditionPostSchema.parse(bodies[0]);
	assert.equal(posted.week_of, "2027-01-04");
	assert.deepEqual(posted.edition.lead_story?.item_ids, [hospital]);

	assert.deepEqual(
		await runEdition({
			env,
			editor: async () => answer,
			fetcher: fetcher(() =>
				Response.json({ error: "edition_closed" }, { status: 409 }),
			),
		}),
		{
			edition: "skipped",
			reason: "/jobs/territory-radar/edition returned 409",
		},
	);
	requests.length = 0;
	assert.deepEqual(
		await runEdition({
			env,
			editor: null,
			fetcher: fetcher(() => Response.json({})),
		}),
		{ edition: "skipped", reason: "editor_not_configured" },
	);
	assert.deepEqual(requests, []);
});

const corridors = [
	"pensacola",
	"santa-rosa",
	"okaloosa",
	"south-walton",
	"bay",
	"eastern-shore",
	"south-baldwin",
	"mobile",
	"tallahassee",
	"dothan",
] as const satisfies readonly RadarEditionInput["items"][number]["corridor"][];

const uuid = (n: number) =>
	`00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

const generic = (n: number, title: string) =>
	item(uuid(0x1000 + n), {
		title,
		category: "other",
		stage: "filed",
		relevance: 50 + (n % 21),
		corridor: corridors[n % 4] ?? "pensacola",
		summary: "",
	});

const realStories = corridors.map((corridor, n) =>
	item(uuid(0x2000 + n), {
		title: `${["1200 Navy Blvd medical plaza", "5th Ave restaurant", "Harbor Retail Center"][n % 3]} proposed`,
		category: (["medical", "restaurant", "retail"] as const)[n % 3] ?? "retail",
		stage: "announced",
		relevance: 45,
		corridor,
	}),
);

const sentIds = async (week: RadarEditionInput) => {
	const tasks: { prompt: string; input: string }[] = [];
	await composeEdition({
		input: week,
		now,
		editor: async (task) => {
			tasks.push(task);
			return {};
		},
	});
	return {
		prompt: tasks[0]?.prompt ?? "",
		ids: JSON.parse(tasks[0]?.input ?? "{}").items.map(
			({ id }: { id: string }) => id,
		) as string[],
	};
};

test("generic agenda links and code clauses never crowd real stories out of the editor's input", async () => {
	const noise = [
		...["Agenda", "Packet", "PDF", "City Commission Meeting - March 24, 2026"]
			.flatMap((title) => Array.from({ length: 29 }, () => title))
			.map((title, n) => generic(n, title)),
		generic(200, "449.2.2      The Guidelines for hospital exits"),
		generic(201, "453.22.6.3   Finishes in medical gas rooms"),
		generic(202, "10    Failure to comply with requirements of this chapter"),
		generic(203, "11    Discharge of drainage onto adjacent property"),
	];
	const { ids, prompt } = await sentIds({
		...input,
		items: [...noise, ...realStories],
	});
	assert.deepEqual(
		new Set(ids),
		new Set(realStories.map(({ id }) => id)),
		"only the real stories reach the editor",
	);
	assert.match(prompt, /only the JSON object/i);
});

test("real development fills the editor's input before generic items and every active corridor is heard", async () => {
	const heavy = Array.from({ length: 150 }, (_, n) =>
		item(uuid(0x3000 + n), {
			title: `Harbor Clinic ${n} expansion filed`,
			corridor: "pensacola",
			relevance: 95 - (n % 30),
		}),
	);
	const quiet = item(uuid(0x4000), {
		title: "South Baldwin clinic proposed",
		category: "medical",
		corridor: "south-baldwin",
		relevance: 45,
	});
	const other = Array.from({ length: 30 }, (_, n) =>
		item(uuid(0x5000 + n), {
			title: `Bayside Council Garage Rehab Project ${n} approved`,
			category: "other",
			corridor: "bay",
			relevance: 80,
		}),
	);
	const { ids } = await sentIds({
		...input,
		items: [...other, ...heavy, quiet],
	});
	assert.equal(ids.length, 120);
	assert.ok(ids.includes(quiet.id), "the lone South Baldwin story is in");
	assert.equal(
		ids.filter((id) => other.some((entry) => entry.id === id)).length,
		0,
		"no generic item while real stories remain",
	);
	assert.deepEqual(
		ids.slice(0, 5),
		heavy
			.toSorted((a, b) => b.relevance - a.relevance || a.id.localeCompare(b.id))
			.slice(0, 5)
			.map(({ id }) => id),
		"the best stories lead",
	);
});

test("generic items fill remaining room after real stories and street addresses survive the filter", async () => {
	const address = item(uuid(0x6000), {
		title: "1200 Navy Blvd medical plaza",
		relevance: 45,
	});
	const cafe = item(uuid(0x6001), {
		title: "5th Ave restaurant",
		category: "restaurant",
		relevance: 40,
	});
	const garage = item(uuid(0x6002), {
		title: "Bayside Garage Rehab Project approved",
		category: "other",
		relevance: 80,
	});
	const { ids } = await sentIds({
		...input,
		items: [garage, cafe, address, generic(1, "Agenda")],
	});
	assert.deepEqual(ids, [address.id, cafe.id, garage.id]);
});

test("a full page never overshoots the limit when corridors share the last round", async () => {
	const crowded = corridors.slice(0, 7).flatMap((corridor, c) =>
		Array.from({ length: 30 }, (_, n) =>
			item(uuid(0x7000 + c * 100 + n), {
				title: `${corridor} clinic ${n} proposed`,
				corridor,
				relevance: 40 + n,
			}),
		),
	);
	const { ids } = await sentIds({ ...input, items: crowded });
	assert.equal(ids.length, 120);
	assert.equal(
		new Set(ids.map((id) => crowded.find((entry) => entry.id === id)?.corridor))
			.size,
		7,
	);
});
