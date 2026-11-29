import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { doorTest } from "../test-door.ts";

let fixture: ReturnType<typeof doorTest>;
const joe = { user: "joe" };
const dell = { user: "dell" };
const instant = "2026-11-30T04:00:00Z";
const week = "2026-11-23";
const previousWeek = "2026-11-16";
const metricPath = "ontology/metrics/open_deals?surface=home";
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const placed = id(10);
const arrivals = [
	{ deal: id(20), phase: "unplaced", at: "2026-11-30T05:00:00Z" },
	{ deal: id(21), phase: "research", at: "2026-11-30T06:00:00Z" },
	{ deal: id(22), phase: "research", at: "2026-11-30T07:00:00Z" },
];

beforeEach(async () => {
	fixture = doorTest();
	await fixture.setup();
	mock.timers.enable({ apis: ["Date"], now: new Date(instant) });
	// The standalone metric gets its Central business day from PostgreSQL now().
	await fixture.db.query(`
		begin;
		create or replace function pg_catalog.now()
			returns timestamptz language sql stable
			as $$ select timestamptz '${instant}' $$;
		set local engine.job = 'old_system';
		insert into role values ('client', 'Client'), ('national_account', 'National account');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into phase (slug, label) values ('research', 'Research'),
			('closed', 'Closed'), ('unplaced', 'Example unplaced');
		insert into party (id, kind, name, how_found) values
			('${id(1)}', 'person', 'Example Partner One', null),
			('${id(2)}', 'person', 'Example Partner Two', null),
			('${id(3)}', 'company', 'Example Local Client', 'referral'),
			('${id(4)}', 'company', 'Example National Location', 'referral'),
			('${id(5)}', 'company', 'Example National Brand', null);
		insert into app_user (id, slug) values ('${id(1)}', 'joe'), ('${id(2)}', 'dell');
		set local engine.job = ''; set local engine.user_id = '${id(1)}';
		insert into party_role (party_id, role) values
			('${id(3)}', 'client'), ('${id(4)}', 'client'), ('${id(5)}', 'national_account');
		insert into client (party_id) values ('${id(3)}'), ('${id(4)}');
		insert into national_account (party_id) values ('${id(5)}');
		insert into client_brand (location_id, brand_id, started_on)
			values ('${id(4)}', '${id(5)}', '2026-11-01');
		insert into deal (id, name, owner_user_id, created_at, parking_reason) values
			('${placed}', 'Example placed', '${id(1)}', '2026-11-17T12:00:00Z', null),
			('${id(11)}', 'Example parked', '${id(1)}', '2026-11-24T12:00:00Z', 'client_paused'),
			('${id(12)}', 'Example national', '${id(2)}', '2026-11-24T13:00:00Z', null),
			('${id(13)}', 'Example clientless', '${id(1)}', '2026-11-24T14:00:00Z', null),
			('${id(14)}', 'Example ended', '${id(2)}', '2026-11-24T15:00:00Z', null);
		insert into deal_party (deal_id, party_id, role) values
			('${placed}', '${id(3)}', 'client'), ('${id(11)}', '${id(3)}', 'client'),
			('${id(12)}', '${id(4)}', 'client'), ('${id(14)}', '${id(3)}', 'client');
		insert into deal_phase_change (deal_id, phase, happened_at)
			select id, case when id = '${id(14)}' then 'closed' else 'research' end, created_at
			from deal;
		insert into weekly_review (id, week_of, deal_id)
			values ('${id(30)}', '${previousWeek}', '${placed}');
		commit;
	`);
});

afterEach(async () => {
	mock.timers.reset();
	await fixture.db.query("rollback");
	await fixture.cleanup();
});

async function insertArrival({ deal, phase, at }: (typeof arrivals)[number]) {
	await fixture.db.query(`
		begin; set local engine.user_id = '${id(2)}';
		insert into deal (id, name, owner_user_id, created_at)
			values ('${deal}', 'Example arrival at ${at}', '${id(2)}', '${at}');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${id(3)}', 'client');
		insert into deal_phase_change (deal_id, phase, happened_at)
			values ('${deal}', '${phase}', '${at}');
		commit;
	`);
}

async function activateSuccessor() {
	await fixture.db.query(`
		begin; set local engine.user_id = '${id(1)}';
		insert into ontology_revision (kind, key, version, label, definition, effective_on, reason)
			select kind, key, 2, label, definition, '2026-11-29', 'Example successor'
			from ontology_revision where kind = 'metric' and key = 'open_deals' and version = 1;
		insert into ontology_metric (key, version, read_key, grain_key, scope_inputs, time_inputs,
			date_basis, unit, empty_result, scope_definitions)
			select key, 2, read_key, grain_key, scope_inputs, time_inputs, date_basis, unit,
				empty_result, scope_definitions
			from ontology_metric where key = 'open_deals' and version = 1;
		insert into ontology_source (kind, key, version, source_kind, reference)
			select kind, key, 2, source_kind, reference from ontology_source
			where kind = 'metric' and key = 'open_deals' and version = 1;
		update ontology_revision set status = 'proposed'
			where kind = 'metric' and key = 'open_deals' and version = 2;
		update ontology_revision set status = 'approved'
			where kind = 'metric' and key = 'open_deals' and version = 2;
		insert into ontology_release (key, effective_on) values ('example-open-deals-2', '2026-11-29');
		insert into ontology_release_revision (release_key, kind, key, version)
			select 'example-open-deals-2', kind, key,
				case when kind = 'metric' and key = 'open_deals' then 2 else version end
			from ontology_release_revision where release_key = 'open-deals-1';
		update ontology_release set active = false where key = 'open-deals-1';
		update ontology_release set active = true where key = 'example-open-deals-2';
		commit;
	`);
}

async function review(partner = joe, monday = week) {
	const [status, body] = await fixture.save(
		partner,
		`weekly-reviews?week_of=${monday}`,
		{},
		"GET",
	);
	assert.equal(status, 200, JSON.stringify(body));
	assert.ok(Array.isArray(body.items), "The weekly review returns its items");
	return body;
}

async function metric(partner = joe) {
	const [status, body] = await fixture.save(partner, metricPath, {}, "GET");
	assert.equal(status, 200, JSON.stringify(body));
	return body;
}

const result = (count: number, revision: number) => ({
	count,
	parked_count: 1,
	unit: "deals",
	revision,
});

test("both partners' current review shares the Home count and tracks the active revision", async () => {
	for (const arrival of arrivals) await insertArrival(arrival);

	const comparisons = [];
	for (const revision of [1, 2]) {
		if (revision === 2) await activateSuccessor();
		for (const partner of [joe, dell]) {
			const expected = result(2, revision);
			assert.partialDeepStrictEqual(await metric(partner), expected);
			comparisons.push({ partner, expected, body: await review(partner) });

			const historical = await review(partner, previousWeek);
			assert.deepEqual(Object.keys(historical), ["items"]);
			assert.ok(Array.isArray(historical.items));
			assert.equal(historical.items.length, 1);
			assert.partialDeepStrictEqual(historical.items, [
				{
					deal_id: placed,
					state: "open",
					reviewed: { review_id: id(30), by: "joe" },
				},
			]);
		}
	}

	for (const { partner, expected, body } of comparisons) {
		assert.partialDeepStrictEqual(
			body.open_deals,
			expected,
			`Home open deals for ${partner.user} at revision ${expected.revision}`,
		);
	}
});

test("the current review shares the exclusive Central Monday cutoff", async () => {
	const beforeArrivals = result(1, 1);
	assert.partialDeepStrictEqual(await metric(), {
		...beforeArrivals,
		business_day: "2026-11-29",
	});
	const initial = await review();
	const expected = result(2, 1);
	const comparisons = [];
	for (const arrival of arrivals) {
		await insertArrival(arrival);
		assert.partialDeepStrictEqual(
			await metric(),
			{ ...expected, business_day: "2026-11-29" },
			arrival.at,
		);
		comparisons.push({ at: arrival.at, body: await review() });
	}

	for (const { at, body } of comparisons) {
		assert.partialDeepStrictEqual(
			body.open_deals,
			expected,
			`After the ${at} arrival`,
		);
	}
	assert.partialDeepStrictEqual(initial.open_deals, beforeArrivals);
});

async function readUnavailable(items: unknown) {
	const [standaloneStatus] = await fixture.save(joe, metricPath, {}, "GET");
	const body = await review();
	assert.deepEqual(body.items, items);
	return { standaloneStatus, openDeals: body.open_deals };
}

const unavailable = {
	standaloneStatus: 503,
	openDeals: { status: "unavailable" },
};

test("the current review keeps its items when no open-deal definition is active", async () => {
	await fixture.db.query(`
		begin; set local engine.user_id = '${id(1)}';
		insert into client_brand (location_id, brand_id, started_on)
			values ('${id(3)}', '${id(5)}', '2026-11-01');
		commit;
	`);
	const zero = { count: 0, parked_count: 0, unit: "deals", revision: 1 };
	assert.partialDeepStrictEqual(await metric(), zero);
	const available = await review();
	assert.partialDeepStrictEqual(available.items, [{ deal_id: placed }]);

	await fixture.db.query(
		"update ontology_release set active = false where active",
	);
	const { rowCount } = await fixture.db.query(
		"select 1 from next_partner.ontology_metric_definition where key = 'open_deals'",
	);
	assert.equal(rowCount, 0);

	assert.partialDeepStrictEqual(
		await readUnavailable(available.items),
		unavailable,
		"The review reports the missing definition explicitly",
	);
	assert.partialDeepStrictEqual(available.open_deals, zero);
});

test("the current review keeps its items when PostgreSQL cannot find the definition view", async () => {
	await metric();
	const available = await review();
	assert.partialDeepStrictEqual(available.items, [{ deal_id: placed }]);

	await fixture.db.query(
		"update ontology_release set active = false where active",
	);
	const inactive = await readUnavailable(available.items);
	await fixture.db.query(`
		update ontology_release set active = true where key = 'open-deals-1';
		drop view next_partner.ontology_metric_definition;
		set role engine_reader;
	`);
	try {
		await assert.rejects(
			fixture.db.query(
				"select 1 from next_partner.ontology_metric_definition where key = 'open_deals'",
			),
			{ code: "42P01" },
		);
	} finally {
		await fixture.db.query("reset role");
	}

	const missingView = await readUnavailable(available.items);
	assert.partialDeepStrictEqual(
		missingView,
		unavailable,
		"The review reports the missing definition view explicitly",
	);
	assert.deepEqual(missingView, inactive);
});
