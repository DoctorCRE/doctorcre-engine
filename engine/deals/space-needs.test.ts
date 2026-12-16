import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { sql } from "kysely";
import type { NextDealTimeline, PlanIntakePrep } from "../../shared/deals.ts";
import { dealStakesById } from "../home-meeting-prep.ts";
import { nextTransaction } from "../next-connection.ts";
import {
	type MatchInputs,
	radarMatchInputs,
	radarStoryReads,
} from "../territory-radar/match-read.ts";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, request, save, readerUrl } = doorTest();
const owner = randomUUID();
const editor = randomUUID();
const client = randomUUID();
const deal = randomUUID();
const otherDeal = randomUUID();
const clearDeal = randomUUID();
const mixedDeal = randomUUID();
const vendor = randomUUID();
const vendorNeed = randomUUID();
const market = randomUUID();
const property = randomUUID();
const subjectProperty = randomUUID();
const signal = randomUUID();
const firstPartner = { user: "example_owner" };
const secondPartner = { user: "example_editor" };
const path = `deals/${deal}/requirements`;
const requirements = {
	min_sf: 1800,
	max_sf: 2400,
	space_type: "Dental",
	market_id: market,
	max_rate_sf_yr: 32.5,
	must_haves: "Covered entrance",
	target_move_in_on: "2027-08-01",
};

const emptyNeed = {
	min_sf: null,
	max_sf: null,
	space_type: null,
	market_id: null,
	max_rate_sf_yr: null,
	must_haves: null,
};

before(async () => {
	await setup();
	await db
		.query(`begin; set local engine.job = 'old_system';
		insert into role values ('client', 'Client'), ('vendor', 'Vendor') on conflict do nothing;
		insert into how_found values ('referral', 'Referral') on conflict do nothing;
		insert into deal_kind values ('lease', 'Lease') on conflict do nothing;
		insert into deal_reason values ('relocation', 'Relocation') on conflict do nothing;
		insert into phase (slug, label) values ('research', 'Research') on conflict do nothing;
		insert into party (id, kind, name, how_found) values
			('${owner}', 'person', 'Example Owner', null),
			('${editor}', 'person', 'Example Editor', null),
			('${client}', 'company', 'Example Dental Practice', 'referral'),
			('${vendor}', 'company', 'Example Vendor', null);
		insert into party_role (party_id, role) values ('${client}', 'client'), ('${vendor}', 'vendor');
		insert into app_user (id, slug, is_account_partner) values
			('${owner}', '${firstPartner.user}', true), ('${editor}', '${secondPartner.user}', true);
		insert into market (id, name) values ('${market}', 'Example Market');
		insert into market_county (market_id, county_fips) values ('${market}', '99001');
		insert into deal (id, kind, reason, name, owner_user_id) values
			('${deal}', 'lease', 'relocation', 'Example Dental Search', '${owner}'),
			('${otherDeal}', 'lease', 'relocation', 'Example Other Search', '${owner}'),
			('${clearDeal}', 'lease', 'relocation', 'Example Clear Search', '${owner}'),
			('${mixedDeal}', 'lease', 'relocation', 'Example Mixed Search', '${owner}');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${client}', 'client');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${deal}', '2026-01-02', 'research'), ('${mixedDeal}', '2026-01-02', 'research');
		insert into property (id, address, county_fips, building_type)
			values ('${property}', 'Example Medical Plaza', '99001', 'Dental'),
				('${subjectProperty}', 'Example Subject Building', '99001', 'Dental');
		insert into deal_property values ('${deal}', '${property}'), ('${deal}', '${subjectProperty}'),
			('${clearDeal}', '${property}'), ('${clearDeal}', '${subjectProperty}');
		insert into suite (property_id, label, area_sf) values
			('${property}', 'A', 2100), ('${property}', 'B', 1700), ('${property}', 'C', 2300);
		commit;`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});
});
after(cleanup);

async function read(dealId = deal) {
	const response = await request(
		firstPartner,
		`deals/${dealId}`,
		{ method: "GET" },
		{ DEALS_READ_SCHEMA: "next" },
	);
	assert.equal(response.status, 200);
	return response.json<
		NextDealTimeline & {
			plan: { intake_prep: PlanIntakePrep; requirements?: object };
		}
	>();
}

async function marketSurvey(dealId: string) {
	const [surveyStatus, survey] = await save(
		firstPartner,
		`deals/${dealId}/market-survey`,
		{
			subject_property_id: subjectProperty,
			as_of: "2027-01-10",
			file: {
				name: "Example listings.csv",
				csv: [
					"address,suite,rate,rate_basis,available,checked_on,use_restriction",
					"Example Medical Plaza,A,30,SF/year,Now,2027-01-10,allowed",
					"Example Medical Plaza,B,30,SF/year,Now,2027-01-10,allowed",
					"Example Medical Plaza,C,35,SF/year,Now,2027-01-10,allowed",
				].join("\n"),
			},
		},
	);
	assert.equal(surveyStatus, 200, JSON.stringify(survey));
	return survey;
}

async function radarTargets() {
	return nextTransaction(readerUrl, "read", async (tx) => {
		const { rows } = await sql<MatchInputs>`
			with radar_scope as (
				select ${signal}::uuid as id, 'example-story' as story_key,
					'pensacola' as corridor, ${market}::uuid as market_id,
					'medical' as category, 'permitted' as stage, 'official' as confidence,
					'Example dental development' as title,
					'Permitted use: Dental. Delivery 2027-06-01.' as summary,
					'Example County' as source_name, 'https://records.example.test/permit' as source_url,
					'2027-01-02'::date as published_at, '2027-01-04'::date as detected_at
			) select ${radarMatchInputs}
		`.execute(tx);
		return rows.flatMap(
			(inputs) =>
				radarStoryReads(inputs).get(signal)?.live_matches?.targets ?? [],
		);
	});
}

test("saved requirements feed deal detail, Intake prep, Market survey, Client fit and Territory Radar", async () => {
	const before = await read();
	assert.equal(before.plan.requirements, undefined);
	assert.equal(before.vitals.target_size_min_sf, null);
	assert.equal(before.vitals.target_move_in_on, null);
	assert.deepEqual(
		before.plan.intake_prep.feasibility.unverified.map(({ label }) => label),
		["Size", "Rent budget", "Target move-in"],
	);
	assert.deepEqual(await radarTargets(), []);

	const command = { ...requirements, idempotency_key: randomUUID() };
	const [status, saved] = await save(firstPartner, path, command);
	assert.equal(status, 200, JSON.stringify(saved));
	const replay = await save(firstPartner, path, command);
	assert.deepEqual(replay, [200, { ...saved, replayed: true }]);

	const detail = await read();
	assert.partialDeepStrictEqual(detail.plan.requirements, {
		...requirements,
		name: "Primary requirement",
	});
	assert.equal(detail.vitals.target_move_in_on, requirements.target_move_in_on);
	const prep = detail.plan.intake_prep;
	assert.deepEqual(prep.feasibility.unverified, []);
	assert.partialDeepStrictEqual(prep.feasibility.verified, [
		{ label: "Size", value: "1,800–2,400 SF" },
		{ label: "Space type", value: "Dental" },
		{ label: "Rent budget", value: "Up to $32.50/SF/yr" },
		{ label: "Must-haves", value: "Covered entrance" },
		{ label: "Target move-in", value: requirements.target_move_in_on },
	]);
	assert.partialDeepStrictEqual(prep.market, [
		{ label: "Target market", state: "ready", detail: "Example Market" },
	]);

	const survey = await marketSurvey(deal);
	assert.partialDeepStrictEqual(survey, {
		verification_queue: [{ suite: "A", unresolved: ["Covered entrance"] }],
		rejected: [
			{ suite: "B", failed: ["Size"] },
			{ suite: "C", failed: ["Rate"] },
		],
	});

	const [fitStatus, fit] = await save(
		firstPartner,
		`practice-feasibility?deal_id=${deal}`,
		{},
		"GET",
	);
	assert.equal(fitStatus, 200, JSON.stringify(fit));
	assert.partialDeepStrictEqual(fit, {
		inputs: {
			space_needs: [
				{ name: "Primary requirement", min_sf: 1800, max_sf: 2400 },
			],
		},
	});
	assert.partialDeepStrictEqual(await radarTargets(), [
		{
			kind: "space_need",
			id: deal,
			constraints: [
				{ kind: "place", text: "Example Market" },
				{ kind: "use", text: "Dental" },
			],
		},
	]);

	const [editedStatus, edited] = await save(secondPartner, path, {
		...command,
		max_sf: 2600,
		idempotency_key: randomUUID(),
	});
	assert.equal(editedStatus, 200, JSON.stringify(edited));
	assert.partialDeepStrictEqual((await read()).plan.requirements, {
		max_sf: 2600,
	});
	const { rows } = await db.query(
		`select n.max_sf::float8, n.changed_by_user_id, c.changed_by_user_id as history_actor
		from space_need n join change c on c.record = jsonb_build_object('id', n.id)
		where n.deal_id = $1 and c.table_name = 'space_need' and c.action = 'update'`,
		[deal],
	);
	assert.deepEqual(rows, [
		{ max_sf: 2600, changed_by_user_id: editor, history_actor: editor },
	]);
	assert.equal(
		(await db.query("select from space_need where deal_id = $1", [deal]))
			.rowCount,
		1,
	);
});

test("refuses unauthorized or invalid saves without creating a need or a move-in date", async () => {
	const command = { ...requirements, idempotency_key: randomUUID() };
	const otherPath = `deals/${otherDeal}/requirements`;
	for (const headers of [{ Cookie: "" }, { "x-carr-csrf": "" }]) {
		const denied = await request(firstPartner, otherPath, {
			method: "POST",
			headers,
			body: JSON.stringify(command),
		});
		assert.ok(denied.status === 401 || denied.status === 403);
	}
	for (const invalid of [
		{ min_sf: 2500 },
		{ min_sf: 0 },
		{ min_sf: 1800.01 },
		{ max_rate_sf_yr: -1 },
		{ max_rate_sf_yr: 100_000_000 },
		{ market_id: randomUUID() },
		{ target_move_in_on: "2027-02-29" },
	]) {
		const [status, refusal] = await save(firstPartner, otherPath, {
			...command,
			...invalid,
		});
		assert.equal(status, 400, JSON.stringify(refusal));
		assert.equal(refusal.error, "invalid_field_value");
	}
	assert.equal(
		(
			await save(firstPartner, `deals/${randomUUID()}/requirements`, command)
		)[0],
		404,
	);
	const untouched = await read(otherDeal);
	assert.equal(untouched.plan.requirements, undefined);
	assert.equal(untouched.vitals.target_move_in_on, null);
	assert.equal(
		(
			await db.query("select from deal_plan_date where deal_id = $1", [
				otherDeal,
			])
		).rowCount,
		0,
	);
});

test("clearing all requirements restores the empty deal and its Market survey", async () => {
	const path = `deals/${clearDeal}/requirements`;
	const before = await marketSurvey(clearDeal);
	assert.partialDeepStrictEqual(before, {
		shortlist: [],
		verification_queue: [{ suite: "A", unresolved: ["Space requirements"] }],
	});

	assert.equal(
		(
			await save(firstPartner, path, {
				...emptyNeed,
				min_sf: 1800,
				max_sf: 2400,
				idempotency_key: randomUUID(),
			})
		)[0],
		200,
	);
	assert.partialDeepStrictEqual(await marketSurvey(clearDeal), {
		shortlist: [{ suite: "A", need: "Primary requirement" }],
	});

	const [status, result] = await save(firstPartner, path, {
		...emptyNeed,
		idempotency_key: randomUUID(),
	});
	assert.equal(status, 200, JSON.stringify(result));
	assert.deepEqual(await marketSurvey(clearDeal), before);
	assert.equal((await read(clearDeal)).plan.requirements, undefined);
	assert.equal(
		(await db.query("select from space_need where deal_id = $1", [clearDeal]))
			.rowCount,
		0,
	);
});

test("deal detail, Intake prep and Meeting prep prefer the partner requirement over a newer vendor row", async () => {
	const path = `deals/${mixedDeal}/requirements`;
	const partnerNeed = { ...emptyNeed, min_sf: 1800, max_sf: 2200 };
	assert.equal(
		(
			await save(firstPartner, path, {
				...partnerNeed,
				idempotency_key: randomUUID(),
			})
		)[0],
		200,
	);
	await db.query(
		`with importer as (select set_config('engine.job', 'old_system', true))
		insert into space_need
			(id, deal_id, name, created_at, min_sf, max_sf, vendor_id, source_ref, source_revision, applicability)
		select $1, $2, 'Example Vendor Estimate', now() + interval '1 day', 5000, 5200,
			$3, 'Example brief', '2', 'Example equipment layout' from importer`,
		[vendorNeed, mixedDeal, vendor],
	);
	const vendorRow = async () =>
		(await db.query("select * from space_need where id = $1", [vendorNeed]))
			.rows;
	const originalVendor = await vendorRow();
	assert.equal(originalVendor.length, 1);
	const stakes = () =>
		nextTransaction(readerUrl, "read", async (tx) => {
			const {
				rows: [result],
			} = await sql`
			with picked as (select ${mixedDeal}::uuid as deal_id)
			select ${dealStakesById("picked")} as stakes
		`.execute(tx);
			assert.ok(result);
			return result;
		});
	const assertSize = async (min: number | null, max: number | null) => {
		const detail = await read(mixedDeal);
		const size = { target_size_min_sf: min, target_size_max_sf: max };
		assert.partialDeepStrictEqual(detail.vitals, size);
		assert.partialDeepStrictEqual(await stakes(), {
			stakes: { [mixedDeal]: size },
		});
		return detail.plan;
	};

	const [status, edited] = await save(secondPartner, path, {
		...partnerNeed,
		max_sf: 2400,
		idempotency_key: randomUUID(),
	});
	assert.equal(status, 200, JSON.stringify(edited));
	const mixed = await assertSize(1800, 2400);
	assert.partialDeepStrictEqual(mixed.requirements, {
		min_sf: 1800,
		max_sf: 2400,
	});
	assert.partialDeepStrictEqual(mixed.intake_prep.feasibility.verified, [
		{ label: "Size", value: "1,800–2,400 SF" },
	]);

	assert.equal(
		(
			await save(secondPartner, path, {
				...emptyNeed,
				space_type: "Dental",
				idempotency_key: randomUUID(),
			})
		)[0],
		200,
	);
	const withoutSize = await assertSize(null, null);
	assert.ok(
		withoutSize.intake_prep.feasibility.unverified.some(
			({ label }) => label === "Size",
		),
	);

	assert.equal(
		(
			await save(secondPartner, path, {
				...emptyNeed,
				idempotency_key: randomUUID(),
			})
		)[0],
		200,
	);
	const vendorOnly = await assertSize(5000, 5200);
	assert.equal(vendorOnly.requirements, undefined);
	assert.partialDeepStrictEqual(vendorOnly.intake_prep.feasibility.verified, [
		{ label: "Size", value: "5,000–5,200 SF" },
	]);
	assert.deepEqual(await vendorRow(), originalVendor);
});
