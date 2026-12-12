import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, save } = doorTest();
const user = { user: "example-partner" };
const partner = randomUUID();
const tenant = randomUUID();
const landlord = randomUUID();
const northClinic = randomUUID();
const northDental = randomUUID();
const southClinic = randomUUID();
const northDeal = randomUUID();
const dentalDeal = randomUUID();
const southDeal = randomUUID();
const lease = randomUUID();
const unsignedLease = randomUUID();
const dealless = randomUUID();
const loi = randomUUID();
const signed = randomUUID();
const amendment = randomUUID();

before(async () => {
	await setup();
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into role values ('client', 'Client'), ('landlord', 'Landlord');
		insert into how_found values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values
			('${partner}', 'person', 'Example Partner', null),
			('${tenant}', 'company', 'Example Tenant Clinic', 'referral'),
			('${landlord}', 'company', 'Example Landlord', null);
		insert into party_role (party_id, role) values ('${tenant}', 'client');
		insert into app_user (id, slug) values ('${partner}', '${user.user}');
		insert into market (name) values ('Example North'), ('Example South');
		insert into market_county (market_id, county_fips)
			select id, case name when 'Example North' then '99001' else '99002' end from market;
		insert into property (id, address, county_fips, building_type) values
			('${northClinic}', '1 Example North Road', '99001', 'Medical office'),
			('${northDental}', '2 Example North Road', '99001', 'Dental'),
			('${southClinic}', '3 Example South Road', '99002', 'Medical office');
		insert into deal (id, name, owner_user_id) values
			('${northDeal}', 'Example North Clinic', '${partner}'),
			('${dentalDeal}', 'Example North Dental', '${partner}'),
			('${southDeal}', 'Example South Clinic', '${partner}');
		insert into deal_property values
			('${northDeal}', '${northClinic}'), ('${dentalDeal}', '${northDental}'), ('${southDeal}', '${southClinic}');
		insert into deal_party (deal_id, party_id, role) values
			('${northDeal}', '${tenant}', 'client'), ('${northDeal}', '${landlord}', 'landlord'),
			('${dentalDeal}', '${landlord}', 'landlord'), ('${southDeal}', '${landlord}', 'landlord'),
			('${southDeal}', '${tenant}', 'client');
		insert into document (id, name, r2_key, r2_bucket, content_type) values
			('${loi}', 'Example LOI.pdf', 'example-loi', 'deal_documents', 'application/pdf'),
			('${signed}', 'Example lease.pdf', 'example-lease', 'deal_documents', 'application/pdf'),
			('${amendment}', 'Example amendment.pdf', 'example-amendment', 'deal_documents', 'application/pdf');
		insert into offer (deal_id, property_id, round, from_party_id, from_role, offered_at, status, rent_per_sf_yr, ti_per_sf) values
			('${northDeal}', '${northClinic}', 1, '${landlord}', 'landlord', '2026-03-02 15:00Z', 'countered', 32.5, 40),
			('${dentalDeal}', '${northDental}', 1, '${landlord}', 'landlord', '2026-03-03 15:00Z', 'open', 29, null),
			('${southDeal}', '${southClinic}', 1, '${landlord}', 'landlord', '2026-03-04 15:00Z', 'open', 26, null);
		insert into offer (deal_id, property_id, round, answers_round, from_party_id, from_role, offered_at, status, rent_per_sf_yr)
			values ('${northDeal}', '${northClinic}', 2, 1, '${tenant}', 'client', '2026-04-01 15:00Z', 'accepted', 31);
		insert into offer_document select id, '${loi}' from offer where deal_id = '${northDeal}' and round = 1;
		insert into lease (id, party_id, property_id, deal_id) values
			('${lease}', '${tenant}', '${northClinic}', '${northDeal}'),
			('${unsignedLease}', '${tenant}', '${southClinic}', '${southDeal}'),
			('${dealless}', '${tenant}', '${southClinic}', null);
		insert into lease_version (lease_id, version, document_id, executed_on, expiration_on, rent_per_sf_yr, nnn_per_sf_yr, expense_structure) values
			('${lease}', 1, '${signed}', '2026-05-01', '2031-05-31', 31, 9.25, 'NNN'),
			('${lease}', 2, '${amendment}', '2026-09-01', '2033-05-31', 33, null, 'NNN'),
			('${unsignedLease}', 1, '${signed}', null, '2031-05-31', 27, null, null),
			('${dealless}', 1, '${signed}', '2026-02-01', '2031-05-31', 99, null, null);
		commit;`);
	await seedSurvey();
});
after(cleanup);

const read = async (query: string) => {
	const [status, body] = await save(user, `market-terms${query}`, {}, "GET");
	assert.equal(status, 200, JSON.stringify(body));
	return body as { rows: Record<string, unknown>[] };
};
const summary = ({ rows }: { rows: Record<string, unknown>[] }) =>
	rows.map((row) =>
		[
			row.deal_name,
			row.stage,
			row.number,
			row.term,
			row.value,
			row.superseded,
		].join(" "),
	);

test("compares the recorded rounds and signed leases on properties in one market and use type", async () => {
	const body = await read("?market=example north&use_type=MEDICAL OFFICE");
	assert.deepEqual(summary(body), [
		"Example North Clinic lease 2 rent_per_sf_yr 33 false",
		"Example North Clinic lease 1 rent_per_sf_yr 31 true",
		"Example North Clinic lease 1 nnn_per_sf_yr 9.25 true",
		"Example North Clinic round 2 rent_per_sf_yr 31 false",
		"Example North Clinic round 1 rent_per_sf_yr 32.5 true",
		"Example North Clinic round 1 ti_per_sf 40 true",
	]);
	assert.deepEqual(body.rows.at(-1), {
		deal_id: northDeal,
		deal_name: "Example North Clinic",
		property: { id: northClinic, name: null, address: "1 Example North Road" },
		stage: "round",
		number: 1,
		recorded_on: "2026-03-02",
		term: "ti_per_sf",
		value: 40,
		expense_structure: null,
		superseded: true,
		documents: [{ id: loi, name: "Example LOI.pdf" }],
	});
	assert.deepEqual(body.rows[0]?.documents, [
		{ id: amendment, name: "Example amendment.pdf" },
	]);
	assert.equal(body.rows[0]?.expense_structure, "NNN");
});

test("as of a date shows only what was recorded by then, and what had replaced it by then", async () => {
	assert.deepEqual(
		summary(
			await read(
				"?market=Example North&use_type=Medical office&as_of=2026-05-15",
			),
		),
		[
			"Example North Clinic lease 1 rent_per_sf_yr 31 false",
			"Example North Clinic lease 1 nnn_per_sf_yr 9.25 false",
			"Example North Clinic round 2 rent_per_sf_yr 31 false",
			"Example North Clinic round 1 rent_per_sf_yr 32.5 true",
			"Example North Clinic round 1 ti_per_sf 40 true",
		],
	);
	assert.deepEqual(
		summary(await read("?market=Example North&as_of=2026-03-03")),
		[
			"Example North Dental round 1 rent_per_sf_yr 29 false",
			"Example North Clinic round 1 rent_per_sf_yr 32.5 false",
			"Example North Clinic round 1 ti_per_sf 40 false",
		],
	);
});

test("an unsigned lease shows until a date is asked for, and a lease with no deal never shows", async () => {
	assert.deepEqual(summary(await read("?market=Example South")), [
		"Example South Clinic round 1 rent_per_sf_yr 26 false",
		"Example South Clinic lease 1 rent_per_sf_yr 27 false",
	]);
	assert.deepEqual(
		summary(await read("?market=Example South&as_of=2026-12-31")),
		["Example South Clinic round 1 rent_per_sf_yr 26 false"],
	);
});

test("blank filters cover every market, and an unknown market has no terms", async () => {
	const all = await read("?market=&use_type=");
	assert.equal(new Set(all.rows.map((row) => row.deal_id)).size, 3);
	assert.deepEqual((await read("?market=Example East")).rows, []);
});

test("leaves out the open deal's own rounds and leases, in its market and across all markets", async () => {
	assert.deepEqual(
		summary(await read(`?market=Example North&exclude_deal_id=${northDeal}`)),
		["Example North Dental round 1 rent_per_sf_yr 29 false"],
	);
	const all = await read(`?exclude_deal_id=${southDeal}`);
	assert.deepEqual([...new Set(all.rows.map((row) => row.deal_name))].sort(), [
		"Example North Clinic",
		"Example North Dental",
	]);
});

test("refuses a date that is not a calendar date, a deal that is not an id, and an unknown field", async () => {
	assert.partialDeepStrictEqual(
		await save(user, "market-terms?as_of=2026-02-30", {}, "GET"),
		[400, { error: "invalid_field_value", fields: ["as_of"] }],
	);
	assert.partialDeepStrictEqual(
		await save(user, "market-terms?exclude_deal_id=example-deal", {}, "GET"),
		[400, { error: "invalid_field_value", fields: ["exclude_deal_id"] }],
	);
	assert.partialDeepStrictEqual(
		await save(user, "market-terms?submarket=Example North", {}, "GET"),
		[400, {}],
	);
});

const surveyDeal = randomUUID();
const suiteA = randomUUID();
const suiteB = randomUUID();
const surveyPath = `deals/${surveyDeal}/market-survey`;
const surveyInput = {
	subject_property_id: northClinic,
	as_of: "2026-04-01",
	preferred_by: "2026-05-01",
};
const header =
	"Address,Suite,Size,Rate,Rate basis,Available,Checked on,Use restriction";
const listing =
	'2 EXAMPLE North Road,Suite A,"2,000 SF",$2,SF/month,Now,3/2/2026,Allowed';
const file = (...rows: string[]) => ({
	name: "Example listings.csv",
	csv: [header, ...rows].join("\n"),
});

async function seedSurvey() {
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into deal (id, name, owner_user_id) values ('${surveyDeal}', 'Example Search', '${partner}');
		insert into deal_property values ('${surveyDeal}', '${northClinic}'), ('${surveyDeal}', '${northDental}');
		insert into space_need (deal_id, name, min_sf, max_sf, max_rate_sf_yr, market_id, space_type)
			select '${surveyDeal}', 'Example office', 1800, 2200, 30, id, 'Dental' from market where name = 'Example North';
		insert into suite (id, property_id, label, area_sf) values
			('${suiteA}', '${northDental}', 'A', null), ('${suiteB}', '${northDental}', 'B', 2100),
			(gen_random_uuid(), '${northClinic}', 'A', 2100);
		insert into building_ownership (property_id, party_id, kind, source, ended_on) values
			('${northDental}', '${landlord}', 'listing_agent', 'Example flyer', null),
			('${northDental}', '${tenant}', 'landlord_rep', 'Former contact', '2025-01-01');
		commit;`);
}

async function survey(...rows: string[]) {
	const [status, body] = await save(user, surveyPath, {
		...surveyInput,
		...(rows.length && { file: file(...rows) }),
	});
	assert.equal(status, 200, JSON.stringify(body));
	return body;
}

test("the market survey matches two suites separately and normalizes size, rent and availability", async () => {
	const result = await survey(
		listing,
		"2 Example North Road,B,,28,SF/year,6/1/2026,2026-04-01,allowed",
	);
	assert.partialDeepStrictEqual(result, {
		as_of: surveyInput.as_of,
		shortlist: [
			{
				property_id: northDental,
				suite_id: suiteA,
				area_sf: 2000,
				rate_sf_yr: 24,
				available_on: "2026-03-02",
				preference: "met",
				source: "Example listings.csv",
				checked_on: "2026-03-02",
			},
			{
				suite_id: suiteB,
				area_sf: 2100,
				rate_sf_yr: 28,
				available_on: "2026-06-01",
				preference: "missed",
			},
		],
	});
	assert.deepEqual(result.verification_queue, []);
});

test("the market survey sends stale availability to the current listing broker", async () => {
	const result = await survey(listing.replace("3/2", "3/1"));
	assert.deepEqual(result.shortlist, []);
	assert.ok(Array.isArray(result.verification_queue));
	assert.deepEqual(result.verification_queue[0].unresolved, [
		"Stale availability",
	]);
	assert.deepEqual(result.verification_queue[0].brokers, [
		{ party_id: landlord, name: "Example Landlord", source: "Example flyer" },
	]);
});

test("the market survey keeps missing use restrictions unknown even for the requested building type", async () => {
	const result = await survey(listing.replace("Allowed", ""));
	assert.deepEqual(result.shortlist, []);
	assert.partialDeepStrictEqual(result.verification_queue, [
		{
			suite_id: suiteA,
			use_restriction: "unknown",
			unresolved: ["Use restriction"],
		},
		{ suite_id: suiteB, use_restriction: "unknown", source: null },
	]);
});

test("the market survey never compares the subject, even in a supplied file", async () => {
	const result = await survey(
		listing,
		listing.replace("2 EXAMPLE", "1 Example"),
	);
	assert.deepEqual(result.rejected, []);
	assert.ok(
		Array.isArray(result.shortlist) && Array.isArray(result.verification_queue),
	);
	assert.deepEqual(
		[...result.shortlist, ...result.verification_queue].map(
			(row) => row.property_id,
		),
		[northDental, northDental],
	);
	assert.equal(
		(
			await save(user, surveyPath, {
				...surveyInput,
				subject_property_id: southClinic,
			})
		)[0],
		404,
	);
});

test("the market survey refreshes the export and deal requirements without softening hard limits", async () => {
	const changed = listing.replace("$2,", "$3,");
	assert.partialDeepStrictEqual((await survey(changed)).rejected, [
		{ suite_id: suiteA, failed: ["Rate"] },
	]);
	await db.query(`begin; set local engine.job = 'old_system';
		update space_need set max_rate_sf_yr = 36, must_haves = 'Covered entrance' where deal_id = '${surveyDeal}'; commit;`);
	try {
		const result = await survey(
			changed,
			"2 Example North Road,B,1750,26,SF/year,Now,2026-04-01,prohibited",
		);
		assert.partialDeepStrictEqual(result.verification_queue, [
			{ suite_id: suiteA, unresolved: ["Covered entrance"] },
		]);
		assert.partialDeepStrictEqual(result.rejected, [
			{ suite_id: suiteB, failed: ["Size", "Use restriction"] },
		]);
	} finally {
		await db.query(`begin; set local engine.job = 'old_system';
			update space_need set max_rate_sf_yr = 30, must_haves = null where deal_id = '${surveyDeal}'; commit;`);
	}
});

test("the market survey refuses an unusable file or missing subject and can start with inventory alone", async () => {
	assert.equal(
		(
			await save(user, surveyPath, { ...surveyInput, file: file("invalid") })
		)[0],
		400,
	);
	assert.equal(
		(await save(user, surveyPath, { as_of: surveyInput.as_of }))[0],
		400,
	);
	assert.partialDeepStrictEqual((await survey()).verification_queue, [
		{ suite_id: suiteA },
		{ suite_id: suiteB },
	]);
});

test("the market survey uses the latest dated quote and leaves conflicting quotes unresolved", async () => {
	const newer = listing
		.replace("3/2", "3/3")
		.replace("$2,SF/month", "$4500,month");
	const future = listing.replace("3/2", "4/2").replace("Allowed", "prohibited");
	assert.partialDeepStrictEqual(
		(await survey(listing, future, newer)).shortlist,
		[{ suite_id: suiteA, rate_sf_yr: 27, checked_on: "2026-03-03" }],
	);
	const conflict = await survey(
		listing,
		listing.replace("Allowed", "prohibited"),
	);
	assert.deepEqual(conflict.shortlist, []);
	assert.partialDeepStrictEqual(conflict.verification_queue, [
		{ suite_id: suiteA, unresolved: ["Conflicting listings"] },
	]);
});

test("the market survey keeps punctuation in suite identifiers and holds unmatched buildings for a call", async () => {
	const result = await survey(
		listing.replace("Suite A", "B-2"),
		listing.replace("Suite A", "B2"),
		listing.replace("2 EXAMPLE", "4 Example"),
	);
	assert.partialDeepStrictEqual(result.shortlist, [
		{ suite: "B-2" },
		{ suite: "B2" },
	]);
	assert.partialDeepStrictEqual(result.verification_queue, [
		{
			property_id: null,
			address: "4 Example North Road",
			unresolved: ["Building"],
		},
	]);
});
