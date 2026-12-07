import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { isArguments } from "../save-door.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";

const joe = { user: "joe" };
const dell = { user: "dell" };
const homeMetric = "ontology/metrics/open_deals?surface=home";
const definitionView = "next_partner.ontology_metric_definition";

async function reviewFixture(t: TestContext) {
	const { db, setup, cleanup, request, save } = doorTest();
	await setup();
	t.after(async () => {
		await db.query("rollback");
		await cleanup();
	});

	const joeId = randomUUID();
	const dellId = randomUUID();
	const localClient = randomUUID();
	const nationalLocation = randomUUID();
	const nationalBrand = randomUUID();
	const placed = randomUUID();
	const unplaced = randomUUID();
	const parked = randomUUID();
	const national = randomUUID();
	const clientless = randomUUID();
	const ended = randomUUID();
	const afterWeek = randomUUID();
	const parkedAfterWeek = randomUUID();

	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into role values ('client', 'Client'), ('client_contact', 'Client contact'),
			('national_account', 'National account');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into phase (slug, label) values ('pending', 'Prospective Client'),
			('research', 'Research'), ('closed', 'Closed');
		insert into party (id, kind, name, how_found) values
			('${joeId}', 'person', 'Example Partner One', null),
			('${dellId}', 'person', 'Example Partner Two', null),
			('${localClient}', 'company', 'Example Local Client', 'referral'),
			('${nationalLocation}', 'company', 'Example National Location', 'referral'),
			('${nationalBrand}', 'company', 'Example National Brand', null);
		insert into app_user (id, slug, is_account_partner) values ('${joeId}', 'joe', true), ('${dellId}', 'dell', true);

		set local engine.job = ''; set local engine.user_id = '${joeId}';
		insert into party_role (party_id, role) values
			('${localClient}', 'client'), ('${nationalLocation}', 'client'),
			('${nationalBrand}', 'national_account');
		insert into client (party_id) values ('${localClient}'), ('${nationalLocation}');
		insert into national_account (party_id) values ('${nationalBrand}');
		insert into client_brand (location_id, brand_id, started_on)
			values ('${nationalLocation}', '${nationalBrand}', '2026-11-01');
		insert into deal (id, name, owner_user_id, created_at, parking_reason) values
			('${placed}', 'Example placed', '${joeId}', '2026-11-16 05:00Z', null),
			('${unplaced}', 'Example unplaced', '${dellId}', '2026-11-16 06:00Z', null),
			('${parked}', 'Example parked', '${joeId}', '2026-11-01', 'client_paused'),
			('${national}', 'Example national', '${dellId}', '2026-11-01', null),
			('${clientless}', 'Example clientless', '${joeId}', '2026-11-01', null),
			('${ended}', 'Example ended', '${dellId}', '2026-11-01', null),
			('${afterWeek}', 'Example after week', '${joeId}',
				(date_trunc('week', now() at time zone 'America/Chicago') + interval '14 days')
					at time zone 'America/Chicago', null),
			('${parkedAfterWeek}', 'Example parked after week', '${joeId}',
				(date_trunc('week', now() at time zone 'America/Chicago') + interval '14 days')
					at time zone 'America/Chicago', 'client_paused');
		insert into deal_party (deal_id, party_id, role)
			select id, case when id = '${national}' then '${nationalLocation}'::uuid
				else '${localClient}'::uuid end, 'client'
			from deal where id <> '${clientless}';
		insert into deal_party (deal_id, party_id, role)
			values ('${clientless}', '${localClient}', 'client_contact');
		alter table deal_phase_change disable trigger stamp_change;
		insert into deal_phase_change (deal_id, phase, happened_at, changed_at, changed_by_user_id)
			select id, case id when '${placed}' then 'research'
				when '${ended}' then 'closed' else 'pending' end, created_at, created_at, '${joeId}'
			from deal where id not in ('${unplaced}', '${afterWeek}');
		alter table deal_phase_change enable trigger stamp_change;
		commit;
	`);

	return { db, request, save, joeId, placed, unplaced, parked, national };
}

type Fixture = Awaited<ReturnType<typeof reviewFixture>>;

async function currentWeek(db: Fixture["db"]) {
	const { rows } = await db.query<{ week: string }>(`
		select date_trunc('week', now() at time zone 'America/Chicago')::date::text as week
	`);
	const week = rows[0]?.week;
	assert.ok(week);
	return week;
}

async function duringCurrentWeek<T>(
	db: Fixture["db"],
	read: (week: string) => Promise<T>,
) {
	const week = await currentWeek(db);
	const result = await read(week);
	const latestWeek = await currentWeek(db);
	// If Monday began between requests, take the measurements for the new week.
	return week === latestWeek ? result : read(latestWeek);
}

async function readReview(save: Fixture["save"], week: string, partner = joe) {
	const [status, body] = await save(
		partner,
		`weekly-reviews?week_of=${week}`,
		{},
		"GET",
	);
	assert.equal(status, 200, JSON.stringify(body));
	return body;
}

function reviewItems(body: Record<string, unknown>) {
	assert.ok(Array.isArray(body.items));
	const items = body.items.filter(isArguments);
	assert.equal(items.length, body.items.length);
	return items;
}

function assertReviewOrder(body: Record<string, unknown>, fixture: Fixture) {
	const { national, placed, unplaced, parked } = fixture;
	assert.deepEqual(
		reviewItems(body).map((item) => [
			item.deal_id,
			item.state,
			item.workspace_kind,
			item.operating_state,
			item.owner,
			item.phase,
		]),
		[
			[national, "open", "national_account", "active", "dell", "pending"],
			[placed, "open", "team", "active", "joe", "research"],
			[unplaced, "open", "team", "active", "dell", null],
			[parked, "open", "team", "parked", "joe", "pending"],
		],
	);
}

test("Home counts unplaced open local deals while revision 2 is still proposed", async (t) => {
	const { db, save } = await reviewFixture(t);
	await db.query(await readSchema("propose-open-deals-ontology.sql"));
	const expected = { count: 2, parked_count: 1, unit: "deals", revision: 1 };
	const [status, metric] = await save(joe, homeMetric, {}, "GET");
	assert.equal(status, 200);
	assert.partialDeepStrictEqual(metric, expected);
	const review = await duringCurrentWeek(db, (week) => readReview(save, week));
	assert.partialDeepStrictEqual(review, { open_deals: expected });
});

test("After publication Home and the board count only placed open local deals, and unplaced deals stay in Monday review", async (t) => {
	const fixture = await reviewFixture(t);
	const { db, request, save, joeId, placed, unplaced } = fixture;

	await db.query(await readSchema("propose-open-deals-ontology.sql"));
	await db.query(`set engine.user_id = '${joeId}'`);
	await db.query(await readSchema("approve-open-deals-ontology.sql"));
	await db.query("reset engine.user_id");
	const [definitionStatus, definition] = await save(
		joe,
		"ontology/definitions/open_deals",
		{},
		"GET",
	);
	assert.equal(definitionStatus, 200);
	assert.partialDeepStrictEqual(definition, {
		revision: 2,
		release: "open-deals-2",
	});
	assert.ok(isArguments(definition.scope_definitions));
	assert.match(
		String(definition.scope_definitions.home),
		/seven open phase columns/,
	);
	assert.match(
		String(definition.scope_definitions.home),
		/parked deals that arrived before the end of the current Central Monday review week/i,
	);
	const { rows: releases } = await db.query(`
		select release_key, version, active, decided_by_user_id
		from ontology_release_revision
		join ontology_revision using (kind, key, version)
		join ontology_release on ontology_release.key = release_key
		where kind = 'metric' and ontology_revision.key = 'open_deals'
		order by version
	`);
	assert.deepEqual(releases, [
		{
			release_key: "open-deals-1",
			version: 1,
			active: false,
			decided_by_user_id: null,
		},
		{
			release_key: "open-deals-2",
			version: 2,
			active: true,
			decided_by_user_id: joeId,
		},
	]);

	const historical = await readReview(save, "2026-11-09");
	assert.deepEqual(Object.keys(historical), ["items"]);
	const historicalItems = reviewItems(historical);
	assert.ok(!historicalItems.some((item) => item.deal_id === unplaced));
	assert.deepEqual(
		historicalItems
			.filter(
				(item) =>
					typeof item.deal_id === "string" &&
					item.state === "open" &&
					item.workspace_kind === "team" &&
					item.operating_state === "active",
			)
			.map((item) => item.deal_id),
		[placed],
	);

	const { metricReply, reviews } = await duringCurrentWeek(
		db,
		async (week) => ({
			metricReply: await save(joe, homeMetric, {}, "GET"),
			reviews: [
				await readReview(save, week, joe),
				await readReview(save, week, dell),
			],
		}),
	);
	const [status, metric] = metricReply;
	assert.equal(status, 200, JSON.stringify(metric));
	const { count, parked_count, unit, revision } = metric;
	assert.deepEqual(
		{ count, parked_count, unit, revision },
		{
			count: 1,
			parked_count: 1,
			unit: "deals",
			revision: 2,
		},
	);
	const board = await request(
		joe,
		"deals?workspace=team",
		{ method: "GET" },
		{ DEALS_READ_SCHEMA: "next" },
	);
	assert.equal(board.status, 200);
	assert.partialDeepStrictEqual(await board.json(), {
		open_deals: { count, unit, revision },
	});
	for (const review of reviews) assertReviewOrder(review, fixture);
	for (const [index, review] of reviews.entries()) {
		assert.partialDeepStrictEqual(
			review.open_deals,
			{ count, parked_count, unit, revision },
			`The ${index === 0 ? joe.user : dell.user} review should carry the standalone Home metric`,
		);
	}
});

for (const [scenario, changeDefinition, restoreDefinition, code] of [
	[
		"the definition view is missing",
		`alter view ${definitionView} rename to hidden_metric_definition`,
		"alter view next_partner.hidden_metric_definition rename to ontology_metric_definition",
		"42P01",
	],
	[
		"the reader is denied SELECT on the definition view",
		`revoke select on ${definitionView} from engine_reader`,
		`grant select on ${definitionView} to engine_reader`,
		"42501",
	],
] as const) {
	test(`the current review keeps ordered items and marks when ${scenario}`, async (t) => {
		const fixture = await reviewFixture(t);
		const { db, save, joeId, placed } = fixture;
		const { healthy, degraded, markId } = await duringCurrentWeek(
			db,
			async (week) => {
				const markId = randomUUID();
				await db.query(`
				begin;
				set local engine.user_id = '${joeId}';
				insert into weekly_review (id, week_of, deal_id)
					values ('${markId}', '${week}', '${placed}');
				commit;
			`);
				const healthy = await readReview(save, week, dell);
				await db.query(changeDefinition);
				try {
					await db.query("begin; set local role engine_reader");
					try {
						await assert.rejects(db.query(`select 1 from ${definitionView}`), {
							code,
						});
					} finally {
						await db.query("rollback");
					}
					return {
						healthy,
						degraded: await readReview(save, week, dell),
						markId,
					};
				} finally {
					await db.query(restoreDefinition);
				}
			},
		);
		assertReviewOrder(healthy, fixture);
		const items = reviewItems(healthy);
		const marked = items.find((item) => item.deal_id === placed);
		assert.ok(marked && isArguments(marked.reviewed));
		assert.partialDeepStrictEqual(marked.reviewed, {
			review_id: markId,
			by: joe.user,
		});
		assert.ok(Number.isFinite(Date.parse(String(marked.reviewed.at))));
		assert.ok(
			typeof marked.seen_change_id === "number" && marked.seen_change_id > 0,
		);

		assert.deepEqual(degraded.items, items);
		assert.partialDeepStrictEqual(degraded.open_deals, {
			status: "unavailable",
		});
	});
}
