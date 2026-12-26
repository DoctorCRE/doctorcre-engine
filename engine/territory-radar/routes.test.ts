import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Hono } from "hono";
import { sql } from "kysely";
import {
	RADAR_INGEST_VERSION,
	type RadarFeed,
	type RadarIngestItem,
	type RadarSnapshot,
	type RadarSnapshotRead,
	type RadarStateResponse,
	type RadarWeeks,
} from "../../shared/territory-radar.ts";
import { nextTransaction } from "../next-connection.ts";
import type { NextSaveEnv } from "../next-door.ts";
import { copyTest } from "../test-copy.ts";
import { partnerApi } from "../worker.ts";
import { runTerritoryRadar } from "./delivery.ts";
import { saveRadarBatch } from "./ingest.ts";
import { type MatchInputs, radarMatchInputs } from "./match-read.ts";
import { hasDevelopmentEvidence } from "./noise.ts";
import { territoryRadar } from "./routes.ts";
import { storeSnapshot } from "./snapshot.ts";

const a = "00000000-0000-4000-8000-000000000101";
const b = "00000000-0000-4000-8000-000000000102";
const item = "00000000-0000-4000-8000-000000000201";
const second = "00000000-0000-4000-8000-000000000202";
const feed = "/territory-radar";

const stateRequest = (state: unknown, partner = "example_a") => ({
	method: "POST",
	headers: { "X-Test-Partner": partner, "content-type": "application/json" },
	body: JSON.stringify({ state }),
});

test("the feed matches open deals and worked leads by recorded use and place", async (t) => {
	const fresh = copyTest();
	t.after(fresh.cleanup);
	await fresh.setup();
	const { db } = fresh;
	const id = (n: number) =>
		`10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
	const market = id(1);
	const marketDeal = id(2);
	const townDeal = id(3);
	const savedDeal = id(4);
	const noPlace = id(5);
	const noUse = id(6);
	const cityDeal = id(7);
	const outsideMarket = id(8);
	const outsideDeal = id(9);
	const worked = id(21);
	const archived = id(22);
	const attached = id(23);
	const candidate = id(24);
	const townLead = id(25);
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${a}', 'person', 'Example A');
		insert into app_user (id, slug, is_account_partner) values ('${a}', 'example_a', true);
		insert into role values ('client', 'Client'), ('lead', 'Lead') on conflict do nothing;
		insert into stage values ('lead', 'new', 'New'), ('lead', 'archived', 'Archived') on conflict do nothing;
		insert into how_found values ('referral', 'Referral') on conflict do nothing;
		insert into party (id, kind, name, city, how_found)
		select example.id, 'person', example.name, example.city, 'referral'
		from (values
			('${id(11)}'::uuid, 'Example Market Client', 'Mobile'),
			('${id(12)}', 'Example Town Client', 'Mobile'),
			('${id(13)}', 'Example Second Market Client', null),
			('${id(14)}', 'Example Unclassified Client', 'Pensacola'),
			('${id(15)}', 'Example City Client', 'Pensacola'),
			('${id(16)}', 'Example Outside Market Client', 'Pensacola'),
			('${worked}', 'Example Worked Lead', 'pEnSaCoLa'),
			('${archived}', 'Example Archived Lead', 'Pensacola'),
			('${attached}', 'Example Attached Lead', 'Pensacola'),
			('${townLead}', 'Example Town Lead', 'Mobile')
		) example(id, name, city);
		insert into party_role (party_id, role) values
			('${id(11)}', 'client'), ('${id(12)}', 'client'), ('${id(13)}', 'client'),
			('${id(14)}', 'client'), ('${id(15)}', 'client'), ('${id(16)}', 'client'),
			('${attached}', 'client'), ('${townLead}', 'client');
		insert into party_role (party_id, role, stage, estimated_lease_on, lease_estimate_source, segment)
		select lead, 'lead', 'new', '2027-10-01', 'Example estimate', 'Example expansion'
		from unnest(array['${worked}', '${archived}', '${attached}', '${townLead}']::uuid[]) lead;
		insert into client_vertical (party_id, vertical) values
			('${id(11)}', 'Primary care'), ('${id(12)}', 'Other'), ('${id(13)}', 'Primary care'),
			('${id(14)}', 'Other'), ('${id(15)}', 'Dental'), ('${id(16)}', 'Dental'),
			('${attached}', 'Dental'), ('${townLead}', 'Dermatology');
		insert into specialty values ('example-a-other', 'Other'), ('example-optometry', 'Optometry'),
			('example-therapy', 'Physical therapy');
		insert into party_specialty (person_id, specialty) values
			('${id(12)}', 'example-optometry'), ('${worked}', 'example-a-other'),
			('${worked}', 'example-optometry'), ('${worked}', 'example-therapy'),
			('${archived}', 'example-optometry'), ('${townLead}', 'example-therapy');
		insert into market (id, name) values ('${market}', 'Pensacola'), ('${outsideMarket}', 'Example Outside Market');
		insert into deal_kind values ('lease', 'Lease') on conflict do nothing;
		insert into deal (id, name, owner_user_id, market_id, kind) values
			('${marketDeal}', 'Example Market Search', '${a}', '${market}', 'lease'),
			('${townDeal}', 'Example Town Search', '${a}', null, 'lease'),
			('${savedDeal}', 'Example Retail Search', '${a}', '${market}', 'lease'),
			('${noPlace}', 'Example Search Without Place', '${a}', null, 'lease'),
			('${noUse}', 'Example Search Without Use', '${a}', '${market}', 'lease'),
			('${cityDeal}', 'Example City Search', '${a}', null, 'lease'),
			('${outsideDeal}', 'Example Outside Market Search', '${a}', '${outsideMarket}', 'lease');
		insert into deal_party (deal_id, party_id, role) values
			('${marketDeal}', '${id(11)}', 'client'),
			('${townDeal}', '${id(12)}', 'client'), ('${savedDeal}', '${attached}', 'client'),
			('${noPlace}', '${id(13)}', 'client'), ('${noUse}', '${id(14)}', 'client'),
			('${cityDeal}', '${id(15)}', 'client'), ('${outsideDeal}', '${id(16)}', 'client');
		insert into space_need (deal_id, name, space_type) values
			('${savedDeal}', 'Example Shop', 'Retail'), ('${townDeal}', 'Example Draft Need', null);
		insert into deal_plan_date (deal_id, todo, target_on) values ('${marketDeal}', 'move_in', '2027-09-01');
		insert into lead_radar_source (id, name, adapter, cadence)
		values ('example', 'Example source', 'example', 'weekly');
		insert into candidate (id, source, source_key, source_row, name, qualification)
		values ('${candidate}', 'example', 'example', '{"city":"Pensacola","vertical":"dental","play_category":"expansion"}',
			'Example Reservoir Lead', 'Example qualification');
		insert into candidate_signal (candidate_id, source_id, signal_kind, summary)
		values ('${candidate}', 'example', 'example', 'Example expansion');

		set local engine.job = '';
		set local engine.user_id = '${a}';
		insert into lead_stage_move (party_id, from_stage, to_stage, strength, reason)
		values ('${archived}', 'new', 'archived', 'strong', 'Example disposition');
		set local engine.user_id = '';
		set local engine.job = 'territory_radar';
		with posted as (
			insert into territory_radar_run (run_key, collector_version, started_at, finished_at, request_hash, items_received)
			values (gen_random_uuid(), 'example', '2027-01-04T02:00Z', '2027-01-04T02:40Z', repeat('a', 64), 2)
			returning id
		)
		insert into territory_radar_item (id, fingerprint, story_key, source_id, first_run_id, last_run_id,
			external_id, corridor, market_id, jurisdiction, category, stage, signal_tier, confidence, relevance, title,
			summary, source_url, source_name, detected_at, updated_at)
		select entry.id, repeat(entry.letter, 64), repeat(entry.letter, 64), 'civicclerk-escambiacofl',
			posted.id, posted.id, entry.letter, entry.corridor, entry.market_id, 'Example County',
			'medical', 'permitted', 1, 'official', 80, 'Example clinic site plan',
			'Permitted use: Medical. Delivery 2027-06-01.', 'https://records.example.test/example',
			'Example County', '2027-01-04T02:10Z', '2027-01-04T02:10Z'
		from posted cross join (values
			('${item}'::uuid, 'a', 'pensacola', '${market}'::uuid), ('${second}', 'b', 'mobile', null)
		) entry(id, letter, corridor, market_id);
		commit;
	`);

	const app = new Hono<NextSaveEnv>();
	app.use("*", async (c, next) => {
		c.set("partner", { slug: "example_a", display: "Example A" });
		await next();
	});
	app.route("/", partnerApi);
	const response = await app.request(
		`/api/engine${feed}`,
		{},
		{
			DATABASE: { connectionString: fresh.connectionString },
		},
	);
	assert.equal(response.status, 200);
	const { items } = await response.json<RadarFeed>();
	const targets = (id: string) =>
		items.find((story) => story.id === id)?.live_matches?.targets;
	await t.test(
		"a deal outside the feed markets cannot match a story in the client's city",
		() => {
			assert.deepEqual(
				targets(item)?.map(({ kind, id }) => [kind, id]),
				[
					["space_need", cityDeal],
					["space_need", marketDeal],
					["lead", candidate],
					["lead", worked],
				],
			);
		},
	);
	await t.test(
		"a Pensacola deal cannot match a Mobile corridor story through the client's city",
		() => {
			assert.deepEqual(
				targets(second)?.map(({ kind, id }) => [kind, id]),
				[
					["space_need", townDeal],
					["lead", townLead],
				],
			);
		},
	);
	assert.partialDeepStrictEqual(
		targets(item)?.find(({ id }) => id === worked),
		{
			name: "Example Worked Lead",
			segment: "Example expansion",
		},
	);
	assert.ok(
		targets(item)
			?.find(({ id }) => id === worked)
			?.constraints.some(
				({ text }) =>
					text ===
					"Reported delivery 2027-06-01 by estimated lease date 2027-10-01",
			),
	);
	assert.ok(
		targets(item)
			?.find(({ id }) => id === marketDeal)
			?.constraints.some(
				({ text }) =>
					text === "Reported delivery 2027-06-01 by move-in target 2027-09-01",
			),
	);
	assert.ok(
		targets(second)
			?.find(({ id }) => id === townLead)
			?.constraints.some(
				({ kind, text }) => kind === "use" && text === "Dermatology",
			),
	);

	// Supply legacy states that the current schema rejects.
	const needs = await nextTransaction(
		fresh.connectionString,
		"read",
		async (tx) => {
			const { rows } = await sql<MatchInputs>`
			with party_role as (
				select party_id, role, stage, estimated_lease_on, segment,
					case when party_id = ${worked}::uuid then 'dropped' else disposition end as disposition
				from next.party_role
			), deal_party as (
				select deal_id, party_id, role from next.deal_party
				union all select ${marketDeal}::uuid, ${id(13)}::uuid, 'client'
			), radar_scope as (select * from territory_radar_item where id = ${item}::uuid)
			select ${radarMatchInputs}
		`.execute(tx);
			return rows.flatMap(({ needs }) => needs);
		},
	);
	assert.deepEqual(
		needs.filter(({ id }) => id === marketDeal).map(({ use }) => use),
		["Primary care"],
	);
	assert.equal(
		needs.some(({ id }) => id === worked),
		false,
	);
});

test("each partner route has the pinned unauthenticated response", async () => {
	for (const response of [
		await territoryRadar.request(feed, {}, {}),
		await territoryRadar.request(`${feed}/snapshot`, {}, {}),
		await territoryRadar.request(`${feed}/weeks`, {}, {}),
		await territoryRadar.request(
			`${feed}/items/${item}/state`,
			stateRequest("watching"),
			{},
		),
	]) {
		assert.equal(response.status, 422);
		assert.deepEqual(await response.json(), { error: "unauthenticated" });
	}
});

test("the feed and ingest evidence agree on stored noise and stale archives", async (t) => {
	const fresh = copyTest();
	t.after(fresh.cleanup);
	await fresh.setup();
	const noise = [
		["Save $18 on a dentist-approved travel toothbrush", "", false],
		["Save $60 on dental supplies", "Orders open this week.", false],
		[
			"30% off dental care coupon",
			"The dental supplies sale opens today.",
			false,
		],
		[
			"Example County reviews an application for a Certificate of Need for a dumpster",
			"",
			false,
		],
		[
			"Waste Services Department",
			"Application for a Certificate of Need.",
			false,
		],
		["County approves a towing franchise", "Commercial permit.", false],
		[
			"Example County approves a commercial permit for trash collection",
			"",
			false,
		],
		[
			"Certificate of Need application: Example Hospital proposes an emergency department expansion",
			"The site plan includes a dumpster enclosure.",
			true,
		],
		["Construction permitted for an Example dental clinic", "", true],
		["Example grocery store opens in a new retail plaza", "", true],
	] as const;
	const dates = [
		["August 22, 2012", false],
		["Aug. 22, 2012", false],
		["July 25, 2018", false],
		["Sept. 14, 2021", false],
		["Jan 5 2024", false],
		["since 2012", true],
		["August 22, 2012. Expansion announced December 10, 2026", true],
		["December 10, 2026. Originally opened August 22, 2012", true],
		["February 30, 2018", true],
		["April 31, 2016", true],
		["February 29, 2019", true],
		["February 29, 1900", true],
		["February 29, 2016", false],
		["February 29, 2000", false],
		["August 22, 2012. Next hearing February 29, 2027", false],
		["December 16, 2025", true],
		["December 15, 2025", false],
	] as const;
	const detected_at = "2026-12-16T02:10:00Z";
	const cases = [
		...noise.map(([title, summary, expected]) => ({
			title,
			summary,
			expected,
		})),
		...dates.map(([summary, expected], n) => ({
			title: `Example clinic ${n + 1} opens a new wing`,
			summary,
			expected,
		})),
		{
			title: "Example clinic opens a new annex Aug. 22, 2012",
			summary: "",
			expected: false,
		},
		{
			title: "Certificate of Need filed for Example clinic",
			summary: "Prior docket dated October 12, 2022.",
			confidence: "official" as const,
			expected: true,
		},
		{
			title: "Example clinic opens a new building",
			summary: "Previously announced December 10, 2026.",
			published_at: "2025-12-16T02:09:59.999Z",
			expected: false,
		},
		{
			title: "Example clinic breaks ground on a new wing",
			summary: "Founded August 22, 2012.",
			published_at: "2025-12-16T02:10:00Z",
			expected: true,
		},
		{
			title: "Example hospital permit approved in August 2012",
			summary: "",
			published_at: "2012-08-22T02:10:00Z",
			confidence: "official" as const,
			expected: true,
		},
	].map(
		({
			title,
			summary,
			expected,
			confidence = "reported" as const,
			published_at = null,
		}) =>
			({
				title,
				summary,
				expected,
				confidence,
				published_at,
				detected_at,
			}) satisfies Pick<
				RadarIngestItem,
				"title" | "summary" | "confidence" | "published_at" | "detected_at"
			> & { expected: boolean },
	);
	await fresh.db.query(`
		set engine.job = 'territory_radar';
		insert into party (id, kind, name) values ('${a}', 'person', 'Example A');
		insert into app_user (id, slug, is_account_partner) values ('${a}', 'example_a', true);
	`);
	await fresh.db.query(
		`with entries as (
			select *, row_number() over () as n from jsonb_to_recordset($1::jsonb)
				as value(title text, summary text, confidence text, published_at timestamptz, detected_at timestamptz)
		), posted as (
			insert into territory_radar_run (run_key, collector_version, started_at, finished_at, request_hash, items_received)
			values (gen_random_uuid(), 'example', '2026-12-16T02:00Z', '2026-12-16T02:40Z', repeat('a', 64), (select count(*) from entries))
			returning id
		)
		insert into territory_radar_item (fingerprint, story_key, source_id, first_run_id, last_run_id,
			external_id, corridor, jurisdiction, category, stage, signal_tier, confidence, relevance, title,
			summary, source_url, source_name, published_at, detected_at, updated_at)
		select lpad(entry.n::text, 64, '0'), lpad(entry.n::text, 64, '0'), 'civicclerk-escambiacofl',
			posted.id, posted.id, entry.n::text, 'pensacola', 'Example County', 'medical', 'filed', 1, entry.confidence, 80,
			entry.title, entry.summary, 'https://records.example.test/example', 'Example County', entry.published_at, entry.detected_at, now()
		from posted cross join entries entry`,
		[JSON.stringify(cases)],
	);

	const app = new Hono<NextSaveEnv>();
	app.use("*", async (c, next) => {
		c.set("partner", { slug: "example_a", display: "Example A" });
		await next();
	});
	app.route("/", territoryRadar);
	const response = await app.request(
		feed,
		{},
		{ DATABASE: { connectionString: fresh.connectionString } },
	);
	assert.equal(response.status, 200);
	const { items } = await response.json<RadarFeed>();
	const visible = new Set(items.map(({ title }) => title));
	for (const { expected, ...signal } of cases) {
		await t.test(`${signal.title} ${signal.summary}`.trim(), () => {
			assert.equal(visible.has(signal.title), expected, "stored feed");
			assert.equal(hasDevelopmentEvidence(signal), expected, "ingest evidence");
		});
	}
});

test("partner feed, state and snapshot share the week and keep partner choices private", async (t) => {
	const fresh = copyTest();
	t.after(fresh.cleanup);
	await fresh.setup();
	const { db } = fresh;
	await db.query(`
		set engine.job = 'territory_radar';
		insert into party (id, kind, name) values
			('${a}', 'person', 'Example A'), ('${b}', 'person', 'Example B');
		insert into app_user (id, slug, is_account_partner) values
			('${a}', 'example_a', true), ('${b}', 'example_b', true);
		with posted as (
			insert into territory_radar_run (run_key, collector_version, started_at, finished_at, request_hash, items_received)
			values (gen_random_uuid(), 'example', '2027-01-04T02:00Z', '2027-01-04T02:40Z', repeat('b', 64), 5)
			returning id
		)
		insert into territory_radar_item (id, fingerprint, story_key, source_id, first_run_id, last_run_id,
			external_id, corridor, jurisdiction, category, stage, signal_tier, confidence, relevance, title,
			summary, source_url, source_name, detected_at, updated_at)
		select entry.id, repeat(entry.letter, 64), repeat(case when entry.letter = 'e' then 'a' else entry.letter end, 64), 'civicclerk-escambiacofl',
			posted.id, posted.id, entry.letter, entry.corridor, 'Example County', entry.category,
			'filed', 1, entry.confidence, entry.relevance, entry.title, 'Office site plan',
			'https://records.example.test/example', 'Example County', case when entry.letter = 'e' then '2027-01-04T02:05Z'::timestamptz else '2027-01-04T02:10:00.123456Z' end, now()
		from posted cross join (values
			('${item}'::uuid, 'a', 'pensacola', 'medical', 'official', 80, 'Baker''s Clinic on First Road'),
			('${second}'::uuid, 'b', 'mobile', 'office', 'reported', 30, 'Harper’s Example Tower'),
			(gen_random_uuid(), 'c', 'mobile', 'office', 'reported', 100, 'Hospital football standouts'),
			(gen_random_uuid(), 'd', 'mobile', 'office', 'reported', 0, 'Clinic expansion'),
			(gen_random_uuid(), 'e', 'pensacola', 'office', 'reported', 100, 'Hospital basketball standouts')
		) entry(id, letter, corridor, category, confidence, relevance, title)`);
	const binding = { connectionString: fresh.connectionString };
	const env = { DATABASE: binding, DATABASE_WRITER: binding };
	const app = new Hono<NextSaveEnv>();
	app.use("*", async (c, next) => {
		const slug = c.req.header("X-Test-Partner") ?? "example_a";
		c.set("partner", { slug, display: slug });
		await next();
	});
	app.route("/", partnerApi);
	const get = (path: string, partner = "example_a") =>
		app.request(
			`/api/engine${path}`,
			{ headers: { "X-Test-Partner": partner } },
			env,
		);
	const state = (value: unknown, id = item) =>
		app.request(
			`/api/engine${feed}/items/${id}/state`,
			stateRequest(value),
			env,
		);

	const first = await (await get(`${feed}?limit=1`)).json<RadarFeed>();
	assert.equal(first.items[0]?.id, second);
	assert.ok(first.next_before);
	const page = await (
		await get(`${feed}?limit=1&before=${encodeURIComponent(first.next_before)}`)
	).json<RadarFeed>();
	assert.equal(page.items[0]?.id, item);
	assert.equal(page.next_before, null);
	assert.deepEqual(page.items[0]?.source_item_ids, []);
	assert.deepEqual(
		(await (await get(`${feed}?q=standouts`)).json<RadarFeed>()).items,
		[],
	);
	for (const filter of [
		"corridor=pensacola",
		"category=medical",
		"confidence=official",
		"q=clinic+rd",
	]) {
		const { items } = await (await get(`${feed}?${filter}`)).json<RadarFeed>();
		assert.deepEqual(
			items.map(({ id }) => id),
			[item],
			filter,
		);
	}
	for (const [name, match] of [
		["Baker", item],
		["Harper", second],
	] as const)
		for (const query of [`${name}'s`, `${name}’s`, `${name}s`]) {
			const { items } = await (
				await get(`${feed}?q=${encodeURIComponent(query)}`)
			).json<RadarFeed>();
			assert.deepEqual(
				items.map(({ id }) => id),
				[match],
				query,
			);
		}
	for (const [path, error] of [
		[`${feed}?limit=101`, "invalid_query"],
		[`${feed}?before=invalid`, "invalid_query"],
		[`${feed}/snapshot?week_of=2027-01-05`, "invalid_query"],
		[`${feed}/snapshot?week_of=2027-02-30`, "invalid_query"],
		[`${feed}/snapshot`, "not_found"],
	] as const) {
		const response = await get(path);
		assert.equal(response.status, error === "not_found" ? 404 : 400);
		assert.deepEqual(await response.json(), { error });
	}
	assert.deepEqual(await (await get(`${feed}/weeks`)).json(), { weeks: [] });
	const invalid = await state("starred");
	assert.equal(invalid.status, 400);
	assert.deepEqual(await invalid.json(), { error: "invalid_state" });
	for (const id of ["bad-id", "00000000-0000-4000-8000-000000000999"]) {
		const response = await state("watching", id);
		assert.equal(response.status, 404);
		assert.deepEqual(await response.json(), { error: "not_found" });
	}
	assert.deepEqual(await (await state(null)).json(), {
		item_id: item,
		state: null,
		updated_at: null,
	});
	const watch = await (await state("watching")).json<RadarStateResponse>();
	assert.equal(watch.state, "watching");
	assert.deepEqual(
		await (await state("watching")).json<RadarStateResponse>(),
		watch,
	);
	assert.equal(
		(await (await state("pinned")).json<RadarStateResponse>()).state,
		"pinned",
	);

	await runTerritoryRadar(
		{
			...env,
			PARTNER_APP_ORIGIN: "https://app.example.test",
			PORTAL_MAIL: {
				async send() {
					return { messageId: "example" };
				},
			},
		},
		new Date("2027-01-04T12:30:00Z"),
	);
	await nextTransaction(fresh.connectionString, "save", (tx) =>
		storeSnapshot(tx, "2026-12-28", new Date("2026-12-28T12:30:00Z")),
	);
	const { weeks } = await (await get(`${feed}/weeks`)).json<RadarWeeks>();
	assert.deepEqual(
		weeks.map(({ week_of }) => week_of),
		["2027-01-04", "2026-12-28"],
		"past weeks newest first",
	);
	assert.ok((weeks[0]?.stories ?? 0) > 0, "the week names its story count");
	await db.query(`
		insert into territory_radar_snapshot (week_of, composed_at, payload, item_count)
		select week, week, '{"counts": {"stories": 2}}', 0
		from generate_series('2024-12-23'::date, '2026-12-21'::date, interval '7 days') week`);
	const archive = (await (await get(`${feed}/weeks`)).json<RadarWeeks>()).weeks;
	assert.equal(archive.length, 107, "every stored Monday, past week 104");
	assert.deepEqual(archive.at(-1), { week_of: "2024-12-23", stories: 2 });
	assert.deepEqual(
		archive.slice(0, 3).map(({ week_of }) => week_of),
		["2027-01-04", "2026-12-28", "2026-12-21"],
	);
	assert.equal(
		weeks[0]?.stories,
		(
			await (
				await get(`${feed}/snapshot?week_of=2027-01-04`, "example_b")
			).json<RadarSnapshot>()
		).counts.stories,
	);
	await db.query(
		"update territory_radar_item set title = 'New clinic site plan' where id = $1",
		[item],
	);
	assert.equal(
		(await (await state("dismissed")).json<RadarStateResponse>()).state,
		"dismissed",
	);
	const active = await (await get(feed)).json<RadarFeed>();
	assert.deepEqual(
		active.items.map(({ id }) => id),
		[second],
	);
	assert.equal(
		(await (await get(`${feed}?state=dismissed`)).json<RadarFeed>()).items[0]
			?.my_state,
		"dismissed",
	);
	assert.equal(
		(await (await get(feed, "example_b")).json<RadarFeed>()).items[1]?.my_state,
		null,
	);
	assert.deepEqual(
		(await (await get(`${feed}/snapshot`)).json<RadarSnapshot>()).top.map(
			({ item_id }: { item_id: string }) => item_id,
		),
		[second],
	);
	const other = await (
		await get(`${feed}/snapshot?week_of=2027-01-04`, "example_b")
	).json<RadarSnapshot>();
	assert.equal(other.top[0]?.title, "Baker's Clinic on First Road");
	assert.equal(other.top[0]?.my_state, null);
	await db.query(
		"update territory_radar_item set relevance = 0 where id = $1",
		[item],
	);
	const filtered = await (
		await get(`${feed}/snapshot`, "example_b")
	).json<RadarSnapshot>();
	assert.deepEqual(
		filtered.top.map((card) => card.item_id),
		[second],
	);
	assert.deepEqual(await (await state(null)).json(), {
		item_id: item,
		state: null,
		updated_at: null,
	});
});

test("one Radar story explains current deal, renewal and reservoir matches with dated competing reports", async (t) => {
	const fresh = copyTest();
	t.after(fresh.cleanup);
	await fresh.setup();
	const { db } = fresh;
	const market = "00000000-0000-4000-8000-000000000301";
	const deal = "00000000-0000-4000-8000-000000000401";
	const renewal = "00000000-0000-4000-8000-000000000402";
	const lead = "00000000-0000-4000-8000-000000000501";
	const {
		rows: [dates],
	} = await db.query<{ early: string; late: string; due: string }>(
		"select (current_date + 100)::text as early, (current_date + 500)::text as late, (current_date + 200)::text as due",
	);
	assert.ok(dates);
	await db.query(`
		set engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${a}', 'person', 'Example A'), ('${b}', 'person', 'Example B');
		insert into app_user (id, slug, is_account_partner) values
			('${a}', 'example_a', true), ('${b}', 'example_b', true);
		insert into market (id, name) values ('${market}', 'Example Market');
		insert into market_city (market_id, city) values ('${market}', 'Example Town');
		insert into deal_kind values ('lease', 'Lease') on conflict do nothing;
		insert into deal_reason values ('renewal', 'Renewal') on conflict do nothing;
		insert into deal (id, name, owner_user_id, market_id, kind)
		values ('${deal}', 'Example Dental Search', '${a}', '${market}', 'lease'),
			('00000000-0000-4000-8000-000000000403', 'Example Retail Search', '${a}', '${market}', 'lease'),
			('00000000-0000-4000-8000-000000000404', 'Example Urgent Search', '${a}', '${market}', 'lease');
		insert into space_need (deal_id, name, space_type) values
			('${deal}', 'Example Suite', 'Dental'),
			('${deal}', 'Example Second Suite', 'Dental'),
			('00000000-0000-4000-8000-000000000403', 'Example Shop', 'Retail'),
			('00000000-0000-4000-8000-000000000404', 'Example Urgent Suite', 'Dental');
		insert into deal_plan_date (deal_id, todo, target_on) values
			('${deal}', 'move_in', '${dates.due}'),
			('00000000-0000-4000-8000-000000000404', 'move_in', current_date + 30);
		insert into role values ('client', 'Client') on conflict do nothing;
		insert into how_found values ('referral', 'Referral') on conflict do nothing;
		update party set how_found = 'referral' where id = '${b}';
		insert into party_role (party_id, role) values ('${b}', 'client');
		insert into property (id, address, building_type) values ('${item}', 'Example Road', 'Dental');
		insert into lease (id, party_id, property_id) values ('${second}', '${b}', '${item}');
		insert into document (id, name, r2_key, r2_bucket, content_type)
		values ('${item}', 'Example lease', 'example-lease', 'deal_documents', 'application/pdf');
		insert into lease_version (lease_id, version, document_id, expiration_on)
		values ('${second}', 1, '${item}', '${dates.due}');
		insert into deal (id, name, owner_user_id, market_id, kind, reason, renews_lease_id)
		values ('${renewal}', 'Example Dental Renewal', '${b}', '${market}', 'lease', 'renewal', '${second}');
		insert into lead_radar_source (id, name, adapter, cadence)
		values ('example', 'Example source', 'example', 'weekly');
		insert into candidate (id, source, source_key, source_row, name, qualification, estimated_lease_on, lease_estimate_source)
		values ('${lead}', 'example', 'example', '{"city":"Example Town","vertical":"dental","play_category":"expansion"}',
			'Example Dental Lead', 'Example qualification', '${dates.due}', 'Example estimate'),
			('00000000-0000-4000-8000-000000000502', 'example', 'elsewhere',
			'{"city":"Other Town","vertical":"dental","play_category":"expansion"}',
			'Example Other Lead', 'Example qualification', null, null);
		insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary)
		select id, 'example', 'example', current_date, 'Example expansion' from candidate;`);
	const binding = { connectionString: fresh.connectionString };
	const env = { DATABASE: binding, DATABASE_WRITER: binding };
	const app = new Hono<NextSaveEnv>();
	app.use("*", async (c, next) => {
		const slug = c.req.header("X-Test-Partner") ?? "example_a";
		c.set("partner", { slug, display: slug });
		await next();
	});
	app.route("/", partnerApi);

	const base = {
		fingerprint: "a".repeat(64),
		story_key: "a".repeat(64),
		source_id: "civicclerk-escambiacofl",
		external_id: "agenda-101",
		corridor: "pensacola",
		market_id: market,
		jurisdiction: "Example County",
		category: "medical",
		stage: "permitted",
		signal_tier: 1,
		confidence: "official",
		relevance: 80,
		title: "Example dental development, permit DEV-762",
		summary: `4,000 sf. Delivery ${dates.early}. Permitted use: Dental.`,
		location_text: "Example Town",
		source_url: "https://records.example.test/permit",
		source_name: "Example County",
		published_at: "2027-01-02T18:00:00Z",
		detected_at: "2027-01-04T02:10:00Z",
	} satisfies RadarIngestItem;
	const article = {
		...base,
		fingerprint: "b".repeat(64),
		story_key: "b".repeat(64),
		external_id: "article-801",
		source_id: "rss-inweekly",
		title: "Builders revise plans for permit DEV-762",
		summary: `5,000 sf. Delivery ${dates.late}. Permitted use: Office.`,
		source_name: "Example Journal",
		source_url: "https://journal.example.test/project",
		published_at: "2027-01-03T18:00:00Z",
		detected_at: "2027-01-04T02:11:00Z",
		confidence: "reported",
		signal_tier: 4,
	} satisfies RadarIngestItem;
	const post = (
		signal: RadarIngestItem,
		finished_at = "2027-01-04T02:40:00Z",
	) =>
		nextTransaction(fresh.connectionString, "save", (tx) =>
			saveRadarBatch(
				tx,
				{
					schema_version: RADAR_INGEST_VERSION,
					run_key: randomUUID(),
					collector_version: "example",
					started_at: "2027-01-04T02:00:00Z",
					finished_at,
					sources: [],
					items: [signal],
				},
				"c".repeat(64),
			),
		);
	await post(base);
	await post(article);
	const get = async <Data>(path: string, partner = "example_a") => {
		const response = await app.request(
			`/api/engine${path}`,
			{ headers: { "X-Test-Partner": partner } },
			env,
		);
		assert.equal(response.status, 200);
		return response.json<Data>();
	};
	const initial = await get<RadarFeed>(feed);
	assert.equal(initial.items.length, 1);
	const story = initial.items[0];
	assert.ok(story?.live_matches);
	assert.deepEqual(
		story.live_matches.targets.map(({ kind, id, next_move }) => [
			kind,
			id,
			next_move,
		]),
		[
			["space_need", deal, "research"],
			["renewal", renewal, "research"],
			["lead", lead, "research"],
		],
	);
	assert.deepEqual(story.live_matches.targets[0]?.constraints, [
		{ kind: "place", text: "Example Market" },
		{ kind: "use", text: "Dental" },
		{
			kind: "timing",
			text: `Reported delivery ${dates.early} by move-in target ${dates.due}`,
		},
		{ kind: "stage", text: "Permitted" },
	]);
	assert.deepEqual(story.live_matches.conflicts, ["area", "delivery", "use"]);
	assert.deepEqual(
		story.live_matches.sources.map(({ name, at, area, delivery, use }) => [
			name,
			at,
			area,
			delivery,
			use,
		]),
		[
			[
				"Example County",
				new Date(base.published_at).toISOString(),
				"4,000 sf",
				dates.early,
				"Dental",
			],
			[
				"Example Journal",
				new Date(article.published_at).toISOString(),
				"5,000 sf",
				dates.late,
				"Office",
			],
		],
	);
	const filtered = await get<RadarFeed>(`${feed}?q=builders`);
	assert.equal(filtered.items[0]?.id, story.id);
	assert.equal(filtered.items[0]?.live_matches?.targets.length, 3);

	await nextTransaction(fresh.connectionString, "save", (tx) =>
		storeSnapshot(tx, "2027-01-04", new Date("2027-01-04T12:30:00Z")),
	);
	assert.equal(
		(await get<RadarSnapshot>(`${feed}/snapshot`)).top[0]?.live_matches?.targets
			.length,
		3,
	);
	const alternate = story.source_item_ids?.[0];
	assert.ok(alternate);
	const dismiss = await app.request(
		`/api/engine${feed}/items/${alternate}/state`,
		stateRequest("dismissed"),
		env,
	);
	assert.equal(dismiss.status, 200);
	assert.deepEqual((await get<RadarFeed>(feed)).items, []);
	assert.deepEqual((await get<RadarSnapshot>(`${feed}/snapshot`)).top, []);
	assert.equal(
		(await get<RadarFeed>(`${feed}?state=dismissed`)).items[0]?.live_matches,
		undefined,
	);
	assert.equal(
		(await get<RadarFeed>(feed, "example_b")).items[0]?.live_matches?.targets
			.length,
		3,
	);

	await post(
		{
			...article,
			title: "Project cancelled, permit DEV-762",
			summary: "",
			published_at: "2027-01-05T18:00:00Z",
		},
		"2027-01-05T19:00:00Z",
	);
	const cancelled = (await get<RadarFeed>(feed, "example_b")).items[0];
	assert.equal(cancelled, undefined);
	assert.equal(
		(await get<RadarSnapshot>(`${feed}/snapshot`, "example_b")).top[0]
			?.live_matches,
		undefined,
	);
});

test("past weeks story counts match the live snapshot after dismissal, suppression and story merges", async (t) => {
	const fresh = copyTest();
	t.after(fresh.cleanup);
	await fresh.setup();
	const { db } = fresh;
	const third = "00000000-0000-4000-8000-000000000203";
	const fourth = "00000000-0000-4000-8000-000000000204";
	await db.query(`
		set engine.job = 'territory_radar';
		insert into party (id, kind, name) values
			('${a}', 'person', 'Example A'), ('${b}', 'person', 'Example B');
		insert into app_user (id, slug, is_account_partner) values
			('${a}', 'example_a', true), ('${b}', 'example_b', true);
		with posted as (
			insert into territory_radar_run (run_key, collector_version, started_at, finished_at, request_hash, items_received)
			values (gen_random_uuid(), 'example', '2027-01-04T02:00Z', '2027-01-04T02:40Z', repeat('d', 64), 4)
			returning id
		)
		insert into territory_radar_item (id, fingerprint, story_key, source_id, first_run_id, last_run_id,
			external_id, corridor, jurisdiction, category, stage, signal_tier, confidence, relevance, title,
			summary, source_url, source_name, detected_at, updated_at)
		select entry.id, repeat(entry.letter, 64), repeat(entry.letter, 64), 'civicclerk-escambiacofl',
			posted.id, posted.id, entry.letter, 'pensacola', 'Example County', 'medical',
			'filed', 1, 'official', 80, entry.title, 'Medical clinic site plan',
			'https://records.example.test/example', 'Example County', '2027-01-04T02:10Z'::timestamptz, now()
		from posted cross join (values
			('${item}'::uuid, 'a', 'Clinic Alpha site plan'),
			('${second}'::uuid, 'b', 'Clinic Beta site plan'),
			('${third}'::uuid, 'c', 'Clinic Gamma site plan'),
			('${fourth}'::uuid, 'd', 'Clinic Delta site plan')
		) entry(id, letter, title)`);
	await nextTransaction(fresh.connectionString, "save", (tx) =>
		storeSnapshot(tx, "2027-01-04", new Date("2027-01-04T12:30:00Z")),
	);
	await db.query(`
		insert into territory_radar_snapshot (week_of, composed_at, payload, item_count)
		values ('2026-12-28', '2026-12-28T12:30:00Z', '{"counts": {"stories": 3}}', 0)`);

	const binding = { connectionString: fresh.connectionString };
	const env = { DATABASE: binding, DATABASE_WRITER: binding };
	const app = new Hono<NextSaveEnv>();
	app.use("*", async (c, next) => {
		const slug = c.req.header("X-Test-Partner") ?? "example_a";
		c.set("partner", { slug, display: slug });
		await next();
	});
	app.route("/", partnerApi);
	const get = async <Data>(path: string, partner = "example_a") => {
		const response = await app.request(
			`/api/engine${path}`,
			{ headers: { "X-Test-Partner": partner } },
			env,
		);
		assert.equal(response.status, 200);
		return response.json<Data>();
	};
	const parity = async (partner: string, expected: number, label: string) => {
		const snap = await get<RadarSnapshot>(
			`${feed}/snapshot?week_of=2027-01-04`,
			partner,
		);
		const { weeks } = await get<RadarWeeks>(`${feed}/weeks`, partner);
		assert.equal(snap.counts.stories, expected, `${label}: snapshot`);
		assert.equal(
			weeks.find(({ week_of }) => week_of === "2027-01-04")?.stories,
			expected,
			`${label}: weeks matches snapshot`,
		);
		assert.equal(
			weeks.find(({ week_of }) => week_of === "2026-12-28")?.stories,
			3,
			`${label}: legacy snapshot keeps stored count`,
		);
	};

	await parity("example_a", 4, "initial");
	// Partner A dismisses one story; Partner B still sees all 4.
	const dismiss = await app.request(
		`/api/engine${feed}/items/${item}/state`,
		stateRequest("dismissed", "example_a"),
		env,
	);
	assert.equal(dismiss.status, 200);
	await parity("example_a", 3, "after partner dismissal");
	await parity("example_b", 4, "other partner unaffected by dismissal");

	// One stored item is later suppressed (relevance = 0) and two items merge onto one story_key.
	await db.query(
		"update territory_radar_item set relevance = 0 where id = $1",
		[second],
	);
	await db.query(
		"update territory_radar_item set story_key = $1 where id = $2",
		["c".repeat(64), fourth],
	);
	await parity("example_a", 1, "after suppression and merge for partner A");
	await parity("example_b", 2, "after suppression and merge for partner B");
});

test("the snapshot names each source the latest run failed or never reached, matching the feed counts", async (t) => {
	const fresh = copyTest();
	t.after(fresh.cleanup);
	await fresh.setup();
	const { db } = fresh;
	const {
		rows: [failed, healthy, stale],
	} = await db.query<{ id: string; name: string; jurisdiction: string | null }>(
		"select id, name, jurisdiction from territory_radar_source where enabled order by id limit 3",
	);
	assert.ok(failed && healthy && stale);
	await db.query(`
		set engine.job = 'territory_radar';
		insert into party (id, kind, name) values ('${a}', 'person', 'Example A');
		insert into app_user (id, slug, is_account_partner) values ('${a}', 'example_a', true);
		with runs as (
			insert into territory_radar_run (run_key, collector_version, started_at, finished_at, request_hash, items_received)
			values (gen_random_uuid(), 'example', '2026-12-27T02:00Z', '2026-12-27T02:40Z', repeat('e', 64), 0),
				(gen_random_uuid(), 'example', '2027-01-04T02:00Z', '2027-01-04T02:40Z', repeat('f', 64), 0)
			returning id, finished_at
		), latest as (select id from runs order by finished_at desc limit 1),
		earlier as (select id from runs order by finished_at limit 1)
		update territory_radar_source s set
			last_run_id = case when s.id = '${stale.id}' then earlier.id else latest.id end,
			last_status = case when s.id = '${healthy.id}' then 'ok' else 'failed' end,
			last_error_kind = case when s.id = '${healthy.id}' then null else 'timeout' end,
			last_ok_at = case when s.id = '${failed.id}' then '2026-12-20T02:40Z'::timestamptz end
		from latest, earlier
		where s.id in ('${failed.id}', '${healthy.id}', '${stale.id}')`);
	await nextTransaction(fresh.connectionString, "save", (tx) =>
		storeSnapshot(tx, "2027-01-04", new Date("2027-01-04T12:30:00Z")),
	);
	const binding = { connectionString: fresh.connectionString };
	const app = new Hono<NextSaveEnv>();
	app.use("*", async (c, next) => {
		c.set("partner", { slug: "example_a", display: "example_a" });
		await next();
	});
	app.route("/", partnerApi);
	const get = async <Data>(path: string) => {
		const response = await app.request(
			`/api/engine${path}`,
			{},
			{
				DATABASE: binding,
				DATABASE_WRITER: binding,
			},
		);
		assert.equal(response.status, 200);
		return response.json<Data>();
	};
	const { source_issues: issues = [] } = await get<RadarSnapshotRead>(
		`${feed}/snapshot`,
	);
	const { sources } = await get<RadarFeed>(feed);
	assert.equal(issues.length, sources.enabled - sources.ok_last_run);
	assert.equal(
		issues.filter(({ last_status }) => last_status === "failed").length,
		sources.failed_last_run,
	);
	assert.deepEqual(issues[0], {
		name: failed.name,
		jurisdiction: failed.jurisdiction,
		last_status: "failed",
		last_error_kind: "timeout",
		last_ok_at: "2026-12-20T02:40:00Z",
	});
	assert.deepEqual(
		issues.find(({ name }) => name === stale.name),
		{
			name: stale.name,
			jurisdiction: stale.jurisdiction,
			last_status: "not_run",
			last_error_kind: null,
			last_ok_at: null,
		},
	);
	assert.equal(
		issues.some(({ name }) => name === healthy.name),
		false,
	);
});
