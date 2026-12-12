import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { nextPartnerRead } from "../next-connection.ts";
import { isArguments } from "../save-door.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import worker from "../test-worker.ts";
import {
	type FeasibilityBenchmark,
	type FeasibilityInputs,
	feasibilityBrief,
	readPracticeFeasibility,
} from "./client-fit.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

before(async () => {
	await setup();
	await db.query(`
		insert into public.actor (id, slug, kind, display_name)
			values ('${id(1)}', 'fit-partner', 'human', 'Example Partner');
		insert into public.contact_state (slug, label, sort, contactable) values ('active', 'Active', 1, true);
		insert into public.deal_type_ref (slug, label, sort) values ('lease', 'Lease', 1);
		insert into public.deal_phase (slug, label) values ('closed', 'Closed'), ('touring', 'Touring') on conflict do nothing;
		insert into public.party (id, kind, name, state, created_by, updated_by)
			values ('${id(2)}', 'org', 'Example Clinic', 'IL', '${id(1)}', '${id(1)}');
		insert into public.client_status (slug, label) values ('engaged', 'Engaged') on conflict do nothing;
		insert into public.client (id, party_id, status, vertical, created_by, updated_by)
			values ('${id(3)}', '${id(2)}', 'engaged', 'Dental', '${id(1)}', '${id(1)}');
		insert into public.deal (name, client_id, deal_type, phase, outcome, closed_on, city, owner, created_by, updated_by)
			select 'Example Copied Win ' || n, '${id(3)}', 'lease', 'closed', 'won',
				case when n <= 5 then date '2024-06-01' end,
				'Example Market ' || ((n - 1) % 5 + 1), 'fit-partner', '${id(1)}', '${id(1)}'
			from generate_series(1, 51) n;
	`);
	for (const [file, input] of [
		["copy-parties.sql", ""],
		["copy-leads-clients.sql", ""],
		["copy-client-research.sql", ""],
		[
			"copy-deals.sql",
			`
			insert into market (name) select 'Example Market ' || n from generate_series(1, 5) n;
			insert into market_county (market_id, county_fips) select id, '17001' from market;
		`,
		],
	] as const) {
		await db.query(
			`begin; select set_config('engine.job', 'old_system', true); ${input} ${await readSchema(file)} commit;`,
		);
	}

	await db.query(`
		begin;
		select set_config('engine.user_id', (select id::text from app_user where slug = 'fit-partner'), true);
		insert into market (id, name) values ('${id(4)}', 'Example New Market'), ('${id(5)}', 'Example Cross-Border Market');
		insert into market_county (market_id, county_fips) values
			('${id(4)}', '29001'), ('${id(4)}', '29003'), ('${id(5)}', '17001'), ('${id(5)}', '29001');
		insert into party (id, kind, name, how_found) values
			('${id(6)}', 'person', 'Example New Client', 'referral'), ('${id(7)}', 'company', 'Example Client Without a Vertical', 'referral');
		insert into party_role (party_id, role) values ('${id(6)}', 'client'), ('${id(7)}', 'client');
		insert into client (party_id) values ('${id(6)}'), ('${id(7)}');
		insert into specialty (slug, label) values ('optometry', 'Example Optometry');
		insert into party_specialty (person_id, specialty) values ('${id(6)}', 'optometry');
		insert into deal (id, name, kind, market_id, owner_user_id)
			select v.id::uuid, v.name, 'lease', v.market_id::uuid, u.id
			from app_user u cross join (values
				('${id(10)}', 'Example New Win', '${id(4)}'),
				('${id(11)}', 'Example Open Deal', '${id(4)}'),
				('${id(12)}', 'Example Lost Deal', '${id(4)}'),
				('${id(13)}', 'Example Unrecorded Win', null),
				('${id(14)}', 'Example Cross-Border Win', '${id(5)}'),
				('${id(15)}', 'Example Future Win', '${id(4)}'),
				('${id(16)}', 'Example Win With Premises', '${id(5)}')
			) v(id, name, market_id) where u.slug = 'fit-partner';
		insert into deal_party (deal_id, party_id, role) values
			('${id(10)}', '${id(6)}', 'client'), ('${id(11)}', '${id(6)}', 'client'),
			('${id(12)}', '${id(6)}', 'client'), ('${id(13)}', '${id(7)}', 'client'),
			('${id(14)}', '${id(7)}', 'client'), ('${id(15)}', '${id(6)}', 'client'),
			('${id(16)}', '${id(7)}', 'client');
		insert into deal_phase_change (deal_id, happened_at, phase, reason) values
			('${id(10)}', '2025-11-22 02:00Z', 'closed', null),
			('${id(11)}', '2025-11-21 02:00Z', 'closed', null),
			('${id(11)}', '2025-11-22 02:00Z', 'touring', null),
			('${id(12)}', '2025-11-22 02:00Z', 'dead', 'Example reason'),
			('${id(13)}', '2025-11-22 02:00Z', 'closed', null),
			('${id(14)}', '2025-11-22 02:00Z', 'closed', null),
			('${id(15)}', current_date + interval '2 days', 'closed', null),
			('${id(16)}', '2025-11-22 02:00Z', 'closed', null);
		insert into property (id, address, county_fips) values ('${id(17)}', 'Example address', '17003');
		insert into deal_property (deal_id, property_id) values ('${id(16)}', '${id(17)}');
		insert into lease (deal_id, party_id, property_id) values ('${id(16)}', '${id(7)}', '${id(17)}');
		commit;
	`);
	await db.query(`
		begin; set local engine.job = 'old_system';
		insert into market (id, name) values ('${id(20)}', 'Example Invoiced Market');
		insert into market_county (market_id, county_fips) values ('${id(20)}', '29001');
		insert into deal (id, name, kind, market_id, owner_user_id)
			select v.id::uuid, v.name, 'lease', '${id(20)}', u.id
			from app_user u cross join (values
				('${id(21)}', 'Example Invoiced Win'),
				('${id(22)}', 'Example Phase-Dated Win'),
				('${id(23)}', 'Example Undated Win'),
				('${id(24)}', 'Example Future Invoiced Win')
			) v(id, name) where u.slug = 'fit-partner';
		insert into deal_party (deal_id, party_id, role)
			select v.id::uuid, '${id(6)}', 'client'
			from (values ('${id(21)}'), ('${id(22)}'), ('${id(23)}'), ('${id(24)}')) v(id);
		insert into deal_phase_change (deal_id, happened_at, phase, changed_by_job, changed_at)
			values ('${id(22)}', '2025-09-20 15:00Z', 'closed', 'old_system', '2025-09-21 15:00Z');
		insert into imported_deal_board (deal_id, city, phase, outcome, closed_on, phase_at) values
			('${id(21)}', 'Example Invoiced Market', 'closed', 'won', null, null),
			('${id(22)}', 'Example Invoiced Market', 'closed', 'won', null, '2025-09-20 15:00Z'),
			('${id(23)}', 'Example Invoiced Market', 'closed', 'won', null, null),
			('${id(24)}', 'Example Invoiced Market', 'closed', 'won', null, null);
		insert into deal_invoice (deal_id, invoiced_on, source_kind, source_ref) values
			('${id(21)}', '2025-10-15', 'imported', 'imported:${id(21)}'),
			('${id(24)}', (now() at time zone 'America/Chicago')::date + 2, 'imported', 'imported:${id(24)}');
		commit;
	`);
});
after(cleanup);

const get = (query = "", url = connectionString, path = "client-fit") =>
	worker.request(
		`https://app.example.test/api/engine/${path}${query}`,
		{ headers: { Cookie: "__Host-example_session=made-up-session" } },
		{
			DATABASE: { connectionString: url },
			TEST_SESSION: {
				fetch: async () =>
					Response.json({
						actor: { slug: "fit-partner", display: "Example Partner" },
						csrf_token: "made-up-csrf",
					}),
			},
		},
	);

const profile = (
	[vertical, city, state]: [string | null, string | null, string | null],
	deal_id: string,
	deal_name: string,
	closed_on = "2025-11-21",
) => ({
	vertical,
	deal_type: "lease",
	city,
	state,
	won_deals: 1,
	clients: 1,
	evidence: [{ deal_id, closed_on, deal_name }],
	hypothesis: "Historical fit, not a prediction or qualification rule.",
});

const clientFitAnswer = (profiles: ReturnType<typeof profile>[]) => ({
	schema_version: "ideal-client-profile.v1",
	coverage: "recorded_closed_won_only",
	profiles,
});

const newWin = profile(
	["Example Optometry", "Example New Market", "MO"],
	id(10),
	"Example New Win",
);

const datedWithoutCloseDate = {
	...profile(
		["Example Optometry", "Example Invoiced Market", "MO"],
		id(22),
		"Example Phase-Dated Win",
		"2025-09-20",
	),
	won_deals: 2,
	evidence: [
		{
			deal_id: id(22),
			closed_on: "2025-09-20",
			deal_name: "Example Phase-Dated Win",
		},
		{
			deal_id: id(21),
			closed_on: "2025-10-15",
			deal_name: "Example Invoiced Win",
		},
	],
};

test("Client Fit dates a win without a close date by its invoice, then by when it entered closed", async () => {
	const response = await get("?city=Example%20Invoiced%20Market");
	assert.equal(response.status, 200);
	assert.deepEqual(
		await response.json(),
		clientFitAnswer([datedWithoutCloseDate]),
	);
});

test("Client Fit keeps the five copied groups and counts the newly recorded wins", async () => {
	const { rows: copied } = await db.query<{
		id: string;
		name: string;
		city: string;
	}>(
		"select id, name, city from public.deal where closed_on is not null order by city",
	);
	assert.equal(copied.length, 5);
	const response = await get();
	assert.equal(response.status, 200);
	assert.deepEqual(
		await response.json(),
		clientFitAnswer([
			datedWithoutCloseDate,
			...copied.map(({ id, name, city }) =>
				profile(["Dental", city, "IL"], id, name, "2024-06-01"),
			),
			newWin,
			profile(
				[null, "Example Cross-Border Market", "IL"],
				id(16),
				"Example Win With Premises",
			),
			profile(
				[null, "Example Cross-Border Market", null],
				id(14),
				"Example Cross-Border Win",
			),
			profile([null, null, null], id(13), "Example Unrecorded Win"),
		]),
	);
});

test("Client Fit keeps its exact filters, counts and source link fields", async () => {
	const path =
		"?vertical=Example%20Optometry&city=Example%20New%20Market&state=";
	const response = await get(`${path}MO`);
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("Cache-Control"), "no-store");
	assert.deepEqual(await response.json(), clientFitAnswer([newWin]));
	assert.deepEqual(await (await get(`${path}mo`)).json(), clientFitAnswer([]));
});

test("Client Fit returns 1,000 groups and refuses 1,001", async (t) => {
	const limit = copyTest();
	await limit.setup();
	t.after(limit.cleanup);
	await limit.db.query(`
		begin; set local engine.job = 'old_system';
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values
			('${id(1)}', 'person', 'Example Partner', null), ('${id(2)}', 'company', 'Example Client', 'referral');
		insert into app_user (id, slug) values ('${id(1)}', 'fit-partner');
		insert into role (slug, label) values ('client', 'Client');
		insert into party_role (party_id, role) values ('${id(2)}', 'client');
		insert into client (party_id) values ('${id(2)}');
		insert into phase (slug, label) values ('closed', 'Closed');
		commit;
	`);
	const addWins = (first: number, last: number) =>
		limit.db.query(`
		begin; set local engine.job = 'old_system';
		with markets as (
			insert into market (name)
			select 'Example Limit Market ' || n from generate_series(${first}, ${last}) n
			returning id, name
		)
		insert into deal (name, market_id, owner_user_id)
		select name, id, '${id(1)}' from markets;
		insert into deal_party (deal_id, party_id, role)
		select id, '${id(2)}', 'client' from deal on conflict do nothing;
		insert into imported_deal_board (deal_id, city, phase, outcome, closed_on)
		select id, name, 'closed', 'won', '2025-11-21' from deal on conflict do nothing;
		commit;
	`);
	await addWins(1, 1000);
	const atLimit = await get("", limit.connectionString);
	assert.equal(atLimit.status, 200);
	const body = await atLimit.json();
	assert.ok(isArguments(body) && Array.isArray(body.profiles));
	assert.equal(body.profiles.length, 1000);
	await addWins(1001, 1001);
	const overLimit = await get("", limit.connectionString);
	assert.equal(overLimit.status, 422);
	assert.partialDeepStrictEqual(await overLimit.json(), {
		error: "unhandled_verb_failure",
	});
});

const benchmark = (
	overrides: Partial<FeasibilityBenchmark> = {},
): FeasibilityBenchmark => ({
	item_id: id(901),
	version: 2,
	kind: "rule_of_thumb",
	title: "Example dental space per operatory",
	notes: null,
	measure: "space_per_operatory",
	unit: "square_feet_per_operatory",
	amount: "300",
	upper_amount: "350",
	denominator: null,
	denominator_unit: null,
	ratio: null,
	age_band: null,
	effective_on: "2026-01-05",
	last_checked_on: "2026-06-01",
	expires_on: null,
	sources: [],
	observed_on: "2026-05-20",
	freshness: { due_on: "2027-06-01", stale: false },
	territory: "Example Metro",
	...overrides,
});

const observation = (
	measure: "population" | "practice_count",
	amount: string,
): FeasibilityBenchmark => ({
	...benchmark(),
	item_id: id(measure === "population" ? 902 : 903),
	version: 1,
	kind: "market_observation",
	title: `Example ${measure}`,
	measure,
	unit: measure === "population" ? "people" : "practice_locations",
	amount,
	upper_amount: null,
	territory: "Example Metro · Example Oak",
});

const startup = (
	overrides: Partial<FeasibilityInputs> = {},
): FeasibilityInputs => ({
	practice_type: "example_dental",
	practice_stage: "example_startup",
	territory: "Example Metro · Example Oak",
	counts: { operatory: 6 },
	budget_usd: 750000,
	target_opening_on: "2027-09-01",
	space_needs: [],
	benchmarks: [benchmark()],
	population: observation("population", "48000"),
	practices: observation("practice_count", "12"),
	unreadable: [],
	...overrides,
});

const area = (brief: ReturnType<typeof feasibilityBrief>) =>
	brief.figures.find(({ measure }) => measure === "practice_area");

test("a six-operatory startup shows a traceable size range from approved inputs", () => {
	const brief = feasibilityBrief(startup());
	assert.deepEqual(area(brief), {
		measure: "practice_area",
		label: "Example dental space per operatory",
		formula: "6 operatories × 300–350 square feet per operatory",
		unit: "square_feet",
		territory: "Example Metro",
		basis: [
			{
				item_id: id(901),
				version: 2,
				title: "Example dental space per operatory",
				territory: "Example Metro",
				effective_on: "2026-01-05",
				last_checked_on: "2026-06-01",
				observed_on: "2026-05-20",
				due_on: "2027-06-01",
			},
		],
		status: "ranged",
		low: 1800,
		high: 2100,
		unknowns: [],
	});
	assert.partialDeepStrictEqual(
		brief.figures.find(({ measure }) => measure === "people_per_practice"),
		{
			formula: "48000 people ÷ 12 example_dental practice locations",
			unit: "people_per_practice_location",
			territory: "Example Metro · Example Oak",
			status: "ranged",
			low: 4000,
			high: 4000,
		},
	);
	assert.deepEqual(brief.questions, []);
});

test("a stale benchmark never produces a precise recommendation", () => {
	const stale = benchmark({
		freshness: { due_on: "2026-06-01", stale: true },
	});
	const brief = feasibilityBrief(
		startup({
			benchmarks: [stale],
			population: {
				...observation("population", "48000"),
				freshness: stale.freshness,
			},
		}),
	);
	for (const figure of brief.figures) {
		assert.notEqual(figure.status, "ranged", figure.measure);
		assert.equal("low" in figure || "high" in figure, false, figure.measure);
	}
	assert.equal(area(brief)?.status, "stale");
	assert.ok(
		brief.research.some((line) =>
			line.includes("due for review on 2026-06-01"),
		),
		brief.research.join("\n"),
	);
});

test("a wrong unit never produces a precise recommendation", () => {
	for (const inputs of [
		startup({
			benchmarks: [benchmark({ unit: "square_meters_per_operatory" })],
		}),
		startup({ counts: { exam_room: 6 } }),
		startup({
			practices: { ...observation("practice_count", "12"), unit: "people" },
		}),
	]) {
		const brief = feasibilityBrief(inputs);
		const mismatched = brief.figures.filter(
			({ status }) => status === "unit_mismatch",
		);
		assert.equal(mismatched.length, 1, JSON.stringify(brief.figures));
		assert.equal("low" in (mismatched[0] ?? {}), false);
		assert.ok(brief.research.length > 0);
	}
});

test("missing counts become questions, never guessed sizes", () => {
	const brief = feasibilityBrief(
		startup({
			counts: {},
			budget_usd: null,
			target_opening_on: null,
			practice_stage: null,
		}),
	);
	assert.partialDeepStrictEqual(area(brief), {
		formula: "? operatories × 300–350 square feet per operatory",
		status: "unknown",
		unknowns: ["Operatory count is not recorded."],
	});
	assert.equal("low" in (area(brief) ?? {}), false);
	assert.deepEqual(brief.questions, [
		"What stage is the practice in?",
		"How many operatories will the practice need?",
		"What is the opening budget?",
		"When does the practice want to open?",
	]);
});

test("a recorded space need outside the benchmark range is flagged for research", () => {
	const brief = feasibilityBrief(
		startup({
			space_needs: [
				{ name: "Example fitting suite", min_sf: 1900, max_sf: 2200 },
				{ name: "Example oversized suite", min_sf: 2500, max_sf: null },
			],
		}),
	);
	assert.deepEqual(brief.research, [
		"Recorded space need Example oversized suite (2500–? square feet) falls outside Example dental space per operatory (1800–2100). Confirm the requirements.",
	]);
});

test("the feasibility brief reads approved benchmarks, market counts and the client's recorded counts", async (t) => {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const joe = id(801);
	const client = id(802);
	const metro = id(803);
	const deal = id(804);
	await door.db.query(`
		set engine.job = 'old_system';
		insert into how_found values ('referral', 'Referral') on conflict do nothing;
		insert into party (id, kind, name, how_found) values
			('${joe}', 'person', 'Example Joe', null), ('${client}', 'company', 'Example Startup Practice', 'referral');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true);
		insert into role (slug, label) values ('client', 'Client') on conflict do nothing;
		insert into practice_type (slug, label, healthcare) values ('example_dental', 'Example Dental', true);
		insert into practice_stage (slug, label) values ('example_startup', 'Example startup');
		insert into party_role (party_id, role, practice_stage) values ('${client}', 'client', 'example_startup');
		insert into client_vertical (party_id, vertical) values ('${client}', 'Example Dental');
		insert into market (id, name) values ('${metro}', 'Example Metro');
		insert into market_county (market_id, county_fips) values ('${metro}', '01001');
		insert into deal (id, name, market_id, owner_user_id) values ('${deal}', 'Example Startup Lease', '${metro}', '${joe}');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${client}', 'client');
		insert into space_need (deal_id, name, min_sf, max_sf) values ('${deal}', 'Example suite', 1900, 2200);
		with research as (
			insert into client_research (party_id, kind, source, found, observed_at)
			values ('${client}', 'practice_profile', 'Example intake call', true, now()) returning id
		)
		insert into client_research_fact (research_id, field, value)
		select id, field, value::jsonb from research cross join (values
			('operatories', '6'), ('exam_rooms', '"six"'), ('opening_budget_usd', '750000'),
			('target_opening_on', '"2027-09-01"')
		) fact(field, value);
		set engine.job = '';
		set engine.user_id = '${joe}';
	`);
	const approve = async (
		title: string,
		kind: "rule_of_thumb" | "market_observation",
		value: [string, string, number, number | null],
		scope: [string | null, string | null],
		checked: string | null,
	) => {
		const item = randomUUID();
		await door.db.query(
			"insert into knowledge_item (id, kind) values ($1, $2)",
			[item, kind],
		);
		await door.db.query(
			"insert into knowledge_revision (item_id, title, measure, unit, amount, upper_amount) values ($1, $2, $3, $4, $5, $6)",
			[item, title, ...value],
		);
		await door.db.query(
			"insert into knowledge_scope (item_id, version, market_id, practice_type) values ($1, 1, $2, $3)",
			[item, ...scope],
		);
		await door.db.query(
			"insert into knowledge_source (item_id, version, locator, observed_on) values ($1, 1, 'Example published survey', coalesce($2::date, knowledge_business_day()))",
			[item, checked],
		);
		await door.db.query(
			"insert into knowledge_revision_topic (item_id, version, topic) values ($1, 1, 'deal_workflow')",
			[item],
		);
		await door.db.query(
			"select decide_knowledge_revision($1, 1, 'draft', 'proposed', null, null)",
			[item],
		);
		await door.db.query(
			"select decide_knowledge_revision($1, 1, 'proposed', 'approved', day, day) from coalesce($2::date, knowledge_business_day()) day",
			[item, checked],
		);
	};
	const perOperatory = ["space_per_operatory", "square_feet_per_operatory"];
	await approve(
		"Example current guide",
		"rule_of_thumb",
		[...perOperatory, 300, 350] as [string, string, number, number],
		[null, "example_dental"],
		null,
	);
	await approve(
		"Example older guide",
		"rule_of_thumb",
		[...perOperatory, 250, null] as [string, string, number, null],
		[null, "example_dental"],
		"2000-01-03",
	);
	await approve(
		"Example metro population",
		"market_observation",
		["population", "people", 48000, null],
		[metro, null],
		null,
	);
	await approve(
		"Example metro dental count",
		"market_observation",
		["practice_count", "practice_locations", 12, null],
		[metro, "example_dental"],
		null,
	);

	const brief = await nextPartnerRead(door.readerUrl, "joe", (tx) =>
		readPracticeFeasibility(tx, deal),
	);
	assert.ok(brief);
	assert.partialDeepStrictEqual(brief, {
		practice: {
			practice_type: "example_dental",
			practice_stage: "example_startup",
		},
		territory: "Example Metro",
		inputs: {
			counts: { operatory: 6 },
			budget_usd: 750000,
			target_opening_on: "2027-09-01",
			space_needs: [{ name: "Example suite", min_sf: 1900, max_sf: 2200 }],
		},
		questions: [],
		research: [
			"Example older guide was due for review on 2001-01-02. Recheck it before quoting a number.",
			"The recorded exam_rooms is not a usable value.",
		],
	});
	assert.deepEqual(
		brief.figures.map(({ measure, label, status, territory, formula }) => ({
			measure,
			label,
			status,
			territory,
			formula,
		})),
		[
			{
				measure: "practice_area",
				label: "Example current guide",
				status: "ranged",
				territory: "All markets",
				formula: "6 operatories × 300–350 square feet per operatory",
			},
			{
				measure: "practice_area",
				label: "Example older guide",
				status: "stale",
				territory: "All markets",
				formula: "6 operatories × 250 square feet per operatory",
			},
			{
				measure: "people_per_practice",
				label: "People per example_dental practice location",
				status: "ranged",
				territory: "Example Metro",
				formula: "48000 people ÷ 12 example_dental practice locations",
			},
			{
				measure: "build_out_cost",
				label: "Build-out cost",
				status: "unknown",
				territory: "Example Metro",
				formula: "square feet × build-out cost per square foot",
			},
			{
				measure: "equipment_cost",
				label: "Equipment cost",
				status: "unknown",
				territory: "Example Metro",
				formula: "operatories × equipment cost per operatory",
			},
		],
	);
	assert.partialDeepStrictEqual(brief.figures[0], { low: 1800, high: 2100 });
	assert.equal("low" in (brief.figures[1] ?? {}), false);
	assert.partialDeepStrictEqual(brief.figures[1]?.basis, [
		{ effective_on: "2000-01-03", last_checked_on: "2000-01-03" },
	]);
});

test("the feasibility route refuses a missing or malformed deal and an unknown one", async () => {
	const answers = await Promise.all(
		["", "?deal_id=example", `?deal_id=${id(999)}`].map(async (query) => {
			const response = await get(
				query,
				connectionString,
				"practice-feasibility",
			);
			const body: unknown = await response.json();
			assert.ok(isArguments(body));
			return [response.status, body.error];
		}),
	);
	assert.deepEqual(answers, [
		[400, "missing_required"],
		[400, "invalid_field_value"],
		[404, "not_found"],
	]);
});
