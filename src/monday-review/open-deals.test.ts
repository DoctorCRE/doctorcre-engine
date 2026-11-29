import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { isArguments } from "../save-door.ts";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, save } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const partners = [{ user: "joe" }, { user: "dell" }];
const metricDoor = "ontology/metrics/open_deals?surface=home";
const definitionDoor = "ontology/definitions/open_deals";
const release = "example-home-review";

async function calendar() {
	const {
		rows: [day],
	} = await db.query<{ monday: string; today: string }>(`
		select date_trunc('week', now() at time zone 'America/Chicago')::date::text as monday,
			(now() at time zone 'America/Chicago')::date::text as today
	`);
	assert.ok(day);
	return day;
}

before(async () => {
	await setup();
	try {
		await db.query(`
			begin; set local engine.job = 'old_system';
			insert into role values ('client', 'Client'), ('national_account', 'National account');
			insert into how_found (slug, label) values ('referral', 'Referral');
			insert into phase (slug, label) values ('research', 'Research'),
				('unplaced', 'Example unplaced'), ('closed', 'Closed');
			insert into party (id, kind, name, how_found) values
				('${id(1)}', 'person', 'Example Partner One', null),
				('${id(2)}', 'person', 'Example Partner Two', null),
				('${id(3)}', 'company', 'Example Local Practice', 'referral'),
				('${id(4)}', 'company', 'Example National Location', 'referral'),
				('${id(5)}', 'company', 'Example National Brand', null);
			insert into app_user (id, slug) values ('${id(1)}', 'joe'), ('${id(2)}', 'dell');
			set local engine.job = ''; set local engine.user_id = '${id(1)}';
			insert into party_role (party_id, role) values
				('${id(3)}', 'client'), ('${id(4)}', 'client'), ('${id(5)}', 'national_account');
			insert into client (party_id) values ('${id(3)}'), ('${id(4)}');
			insert into national_account (party_id) values ('${id(5)}');
			insert into client_brand (location_id, brand_id, started_on)
				values ('${id(4)}', '${id(5)}', '2020-01-01');
			with week as (
				select date_trunc('week', now() at time zone 'America/Chicago')::date as monday
			)
			insert into deal (id, name, owner_user_id, created_at, parking_reason)
			select fixture.id::uuid, fixture.name, fixture.owner::uuid,
				case when fixture.id = '${id(10)}' then
					((monday + 7)::timestamp at time zone 'America/Chicago') - interval '1 microsecond'
					else (monday + fixture.day_offset)::timestamp at time zone 'America/Chicago' end, fixture.parking
			from week cross join (values
				('${id(10)}', 'Example placed local', '${id(1)}', -7, null),
				('${id(11)}', 'Example unplaced local', '${id(2)}', -7, null),
				('${id(12)}', 'Example parked local', '${id(2)}', -7, 'client_paused'),
				('${id(13)}', 'Example national', '${id(1)}', -7, null),
				('${id(14)}', 'Example clientless', '${id(2)}', -7, null),
				('${id(15)}', 'Example ended', '${id(1)}', -7, null),
				('${id(16)}', 'Example later arrival', '${id(1)}', 8, null),
				('${id(17)}', 'Example Monday boundary', '${id(2)}', 7, null)
			) fixture(id, name, owner, day_offset, parking);
			insert into deal_party (deal_id, party_id, role)
				select id, case when id = '${id(13)}' then '${id(4)}'::uuid else '${id(3)}'::uuid end, 'client'
				from deal where id <> '${id(14)}';
			insert into deal_phase_change (deal_id, phase, happened_at)
				select id, case when id = '${id(11)}' then 'unplaced'
					when id = '${id(15)}' then 'closed' else 'research' end,
					created_at from deal;
			insert into next_step (deal_id, owner_party_id, what)
				values ('${id(10)}', '${id(1)}', 'Example confirm requirements');
			insert into ontology_revision (kind, key, version, label, definition, effective_on, reason)
				select kind, key, 2, label, definition,
					(now() at time zone 'America/Chicago')::date, 'Example reviewed wording'
				from ontology_revision where kind = 'metric' and key = 'open_deals' and version = 1;
			insert into ontology_metric (key, version, read_key, grain_key, scope_inputs, time_inputs,
				date_basis, unit, empty_result, scope_definitions)
				select key, 2, read_key, grain_key, scope_inputs, time_inputs, date_basis, unit, empty_result, scope_definitions
				from ontology_metric where key = 'open_deals' and version = 1;
			insert into ontology_source (kind, key, version, source_kind, reference)
				values ('metric', 'open_deals', 2, 'read', 'open_deals.v1');
			update ontology_revision set status = 'proposed' where kind = 'metric' and key = 'open_deals' and version = 2;
			update ontology_revision set status = 'approved' where kind = 'metric' and key = 'open_deals' and version = 2;
			insert into ontology_release (key, effective_on)
				values ('${release}', (now() at time zone 'America/Chicago')::date);
			insert into ontology_release_revision (release_key, kind, key, version)
				select '${release}', kind, key, case when kind = 'metric' and key = 'open_deals' then 2 else version end
				from ontology_release_revision where release_key = 'open-deals-1';
			update ontology_release set active = false where key = 'open-deals-1';
			update ontology_release set active = true where key = '${release}';
			commit;
		`);
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
});
after(cleanup);

async function review(partner: { user: string }, monday: string) {
	const [status, body] = await save(
		partner,
		`weekly-reviews?week_of=${monday}`,
		{},
		"GET",
	);
	assert.equal(status, 200, JSON.stringify(body));
	assert.ok(Array.isArray(body.items));
	assert.ok(body.items.length > 0);
	return body;
}

function homeMetric(body: Record<string, unknown>) {
	assert.ok(
		isArguments(body.open_deals),
		"the current-week review includes its shared Home open-deals result",
	);
	return body.open_deals;
}

test("current-week review includes the exact active Home metric for either partner", async () => {
	const { monday, today } = await calendar();
	for (const partner of partners) {
		const [definitionStatus, definition] = await save(
			partner,
			definitionDoor,
			{},
			"GET",
		);
		assert.equal(definitionStatus, 200);
		assert.equal(definition.revision, 2);
		const [metricStatus, metric] = await save(partner, metricDoor, {}, "GET");
		assert.equal(metricStatus, 200);
		assert.partialDeepStrictEqual(metric, {
			key: "open_deals",
			surface: "home",
			scope: {},
			revision: definition.revision,
		});
		assert.ok(
			metric.business_day === today ||
				metric.business_day === (await calendar()).today,
		);
		const body = await review(partner, monday);
		assert.partialDeepStrictEqual(homeMetric(body), metric);
	}
});

test("both partners receive two open local deals and one parked deal beside the review items", async () => {
	const { monday } = await calendar();
	const expected = { count: 2, parked_count: 1, unit: "deals", revision: 2 };
	for (const partner of partners) {
		const [status, metric] = await save(partner, metricDoor, {}, "GET");
		assert.equal(status, 200);
		assert.partialDeepStrictEqual(metric, expected);
		const body = await review(partner, monday);
		assert.ok(Array.isArray(body.items));
		const items = body.items.filter(isArguments);
		for (const [deal, owner, workspace, operating] of [
			[id(10), "joe", "team", "active"],
			[id(11), "dell", "team", "active"],
			[id(12), "dell", "team", "parked"],
			[id(13), "joe", "national_account", "active"],
		]) {
			assert.partialDeepStrictEqual(
				items.find((item) => item.deal_id === deal),
				{
					state: "open",
					owner,
					workspace_kind: workspace,
					operating_state: operating,
				},
			);
		}
		assert.ok(
			!items.some((item) =>
				[id(14), id(16), id(17)].includes(String(item.deal_id)),
			),
		);
		assert.partialDeepStrictEqual(homeMetric(body), expected);
	}
});

test("Home includes an unplaced local phase but excludes the following Central Monday and later arrivals", async () => {
	const { monday } = await calendar();
	const {
		rows: [boundary],
	} = await db.query<{ exact: boolean; later: boolean; just_before: boolean }>(
		`
		select (select created_at from deal where id = $1) =
			(($3::date + 7)::timestamp at time zone 'America/Chicago') as exact,
			(select created_at from deal where id = $2) >
			(($3::date + 7)::timestamp at time zone 'America/Chicago') as later,
			(select created_at from deal where id = $4) =
			(($3::date + 7)::timestamp at time zone 'America/Chicago') - interval '1 microsecond' as just_before
	`,
		[id(17), id(16), monday, id(10)],
	);
	assert.deepEqual(boundary, { exact: true, later: true, just_before: true });
	const body = await review({ user: "dell" }, monday);
	assert.ok(Array.isArray(body.items));
	const items = body.items.filter(isArguments);
	assert.ok(items.some((item) => item.deal_id === id(10)));
	assert.partialDeepStrictEqual(
		items.find((item) => item.deal_id === id(11)),
		{
			state: "open",
			operating_state: "active",
		},
	);
	assert.ok(
		!items.some((item) => [id(16), id(17)].includes(String(item.deal_id))),
	);
	const [status, metric] = await save({ user: "dell" }, metricDoor, {}, "GET");
	assert.equal(status, 200);
	assert.partialDeepStrictEqual(metric, { count: 2, parked_count: 1 });
	assert.partialDeepStrictEqual(homeMetric(body), metric);
});

for (const failure of [
	"no active definition",
	"unreadable definition",
] as const) {
	test(`current-week review keeps its items and reports unavailable with ${failure}`, async () => {
		const { monday } = await calendar();
		const before = await review({ user: "joe" }, monday);
		await db.query(
			failure === "no active definition"
				? `update ontology_release set active = false where key = '${release}'`
				: "alter view next_partner.ontology_metric_definition rename to example_unreadable_definition",
		);
		try {
			assert.notEqual(
				(await save({ user: "joe" }, definitionDoor, {}, "GET"))[0],
				200,
			);
			for (const partner of partners) {
				const body = await review(partner, monday);
				assert.deepEqual(body.items, before.items);
				const metric = homeMetric(body);
				assert.ok(
					metric.available === false || metric.status === "unavailable",
					"the metric explicitly reports unavailable",
				);
				for (const field of ["count", "parked_count", "revision"]) {
					assert.ok(
						metric[field] === undefined || metric[field] === null,
						`an unavailable metric has no successful ${field}`,
					);
				}
			}
		} finally {
			await db.query(
				failure === "no active definition"
					? `update ontology_release set active = true where key = '${release}'`
					: "alter view next_partner.example_unreadable_definition rename to ontology_metric_definition",
			);
		}
	});
}
