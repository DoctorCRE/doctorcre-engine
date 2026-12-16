import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { isChangeId } from "./request-shape.ts";
import { doorTest } from "./test-door.ts";

const alex = randomUUID();
const blair = randomUUID();
const client = randomUUID();
const deal = randomUUID();
const settings = "commission-splits/alex";
const commission = `deals/${deal}/commission`;
const plan = {
	base_version: null,
	partner_user: "blair",
	partner_share: "0.25",
	brokerage: { name: "Example North Realty" },
	tiers: [
		{ from_volume: "0", agent_share: "0.55" },
		{ from_volume: "100.01", agent_share: "0.65" },
		{ from_volume: null, agent_share: "0.85" },
	],
};
const fee = {
	base_version: null,
	gross: "100.01",
	expected: "95.00",
	closing_share: null,
	agent_share: null,
};
const estimateOnly = { ...fee, gross: null, expected: null };

async function fixture(t: TestContext) {
	const { db, setup, cleanup, request, save } = doorTest();
	await setup();
	t.after(cleanup);
	await db.query(`begin; set engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${alex}', 'person', 'Alex Example'), ('${blair}', 'person', 'Blair Example'), ('${client}', 'company', 'Example Cedar');
		insert into app_user (id, slug, is_account_partner) values ('${alex}', 'alex', true), ('${blair}', 'blair', true);
		insert into role (slug, label) values ('client', 'Client');
		insert into how_found (slug, label) values ('referral', 'Referral');
		update party set how_found = 'referral' where id = '${client}';
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into phase (slug, label) values ('closed', 'Closed');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Cedar', '${alex}');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${client}', 'client');
		insert into deal_phase_change (deal_id, phase, happened_at) values ('${deal}', 'closed', '2026-01-01');
		commit`);
	async function read(path: string, user = "alex") {
		const response = await request(
			{ user },
			path,
			{ method: "GET" },
			{ DEALS_READ_SCHEMA: "next", INVOICES_READ_SCHEMA: "next" },
		);
		assert.equal(response.status, 200);
		return response.json();
	}
	const post = (path: string, body: object) =>
		save({ user: "alex" }, path, { idempotency_key: randomUUID(), ...body });
	return { db, read, post, save };
}

test("concurrent settings and commission saves each accept one writer and return the latest version", async (t) => {
	const { db, read, post, save } = await fixture(t);
	assert.partialDeepStrictEqual(await read("commission-splits"), {
		partners: [
			{
				user: "alex",
				tiers: [],
				base_version: null,
				brokerage: null,
				partner_share: null,
				next_agent_share: null,
			},
			{ user: "blair" },
		],
	});
	for (const [path, body] of [
		[settings, plan],
		[commission, fee],
	] as const) {
		assert.equal((await save({ user: "alex" }, path, body))[0], 400);
		const results = await Promise.all([post(path, body), post(path, body)]);
		const [[status, saved], [stale, conflict]] = results.sort(
			([a], [b]) => a - b,
		);
		assert.deepEqual(
			[status, stale, conflict.error],
			[200, 409, "version_conflict"],
		);
		assert.ok(isChangeId(saved.base_version));
		assert.equal(conflict.current_version, saved.base_version);
	}
	const { rows } = await db.query<{
		id: string;
		kind: string;
		changed_by_user_id: string;
	}>("select id, kind, changed_by_user_id from party where name = $1", [
		plan.brokerage.name,
	]);
	assert.ok(rows[0]);
	assert.deepEqual(rows, [
		{ id: rows[0].id, kind: "company", changed_by_user_id: alex },
	]);
	const brokerage = { party_id: rows[0].id };
	const latest = await db.query<{ version: number }>(
		"select max(id)::float8 as version from change where table_name = 'brokerage_split_tier'",
	);
	const base_version = latest.rows[0]?.version;
	assert.ok(isChangeId(base_version));
	assert.partialDeepStrictEqual(await read("commission-splits"), {
		partners: [
			{
				user: "alex",
				partner_user: "blair",
				partner_share: "0.25000",
				brokerage: { ...brokerage, ...plan.brokerage },
				tiers: [
					{ from_volume: "0.00", agent_share: "0.55000" },
					{ from_volume: "100.01", agent_share: "0.65000" },
					{ from_volume: null, agent_share: "0.85000" },
				],
				closed_volume: "100.01",
				next_agent_share: "0.65000",
				base_version,
			},
		],
	});
	const replacement = {
		...plan,
		brokerage,
		base_version,
		idempotency_key: randomUUID(),
	};
	const [status, receipt] = await post(settings, replacement);
	assert.equal(status, 200);
	assert.deepEqual(await post(settings, replacement), [
		200,
		{ ...receipt, replayed: true },
	]);
	assert.equal((await post(settings, { ...plan, base_version }))[0], 409);
});

test("the invoice tracker shows one deal take per viewer and withholds estimates and conflicting splits", async (t) => {
	const { db, read, post } = await fixture(t);
	assert.partialDeepStrictEqual(await read(`deals/${deal}`), {
		commission: null,
		commission_split: [],
	});
	const [noPlan, missing] = await post(commission, fee);
	assert.deepEqual(
		[noPlan, missing.rule],
		[422, "commission_split_names_both_users"],
	);
	const [bad, invalid] = await post(settings, {
		...plan,
		tiers: plan.tiers.slice(1),
	});
	assert.deepEqual([bad, invalid.rule], [422, "brokerage_split_steps_up"]);
	assert.equal(
		(await db.query("select from party where name = $1", [plan.brokerage.name]))
			.rowCount,
		0,
	);
	assert.equal(
		(await post(settings, { ...plan, brokerage: { party_id: alex } }))[0],
		422,
	);
	assert.equal((await post(settings, plan))[0], 200);
	const [created, estimate] = await post(commission, {
		...fee,
		gross: null,
		closing_share: "0.8",
		agent_share: "0.5",
	});
	assert.equal(created, 200);
	assert.partialDeepStrictEqual(await read(`deals/${deal}`), {
		commission: {
			gross: null,
			expected: "95.00",
			closing_share: "0.80000",
			agent_share: "0.50000",
			base_version: estimate.base_version,
		},
		commission_split: [
			{
				party_id: alex,
				kind: "closing_user",
				name: "Alex Example",
				amount: "38.00",
			},
			{ party_id: blair, kind: "partner", amount: "19.00" },
			{ kind: "closing_brokerage", name: plan.brokerage.name, amount: "38.00" },
		],
	});
	await db.query(
		`insert into commission_payment(deal_id,amount) values ('${deal}',40),('${deal}',60.01)`,
	);
	async function checkTake(user: string, take: string | null) {
		assert.partialDeepStrictEqual(await read("invoices", user), {
			entries: [{ deal_id: deal }, { deal_id: deal }],
			invoice_status_by_deal: {
				[deal]: { allocation: take === null ? "pending" : "ready" },
			},
			your_take_by_deal: { [deal]: take },
		});
	}
	await checkTake("alex", null);
	assert.partialDeepStrictEqual(await read("commission-splits"), {
		partners: [{ closed_volume: "0.00", next_agent_share: "0.55000" }],
	});
	const args = { ...fee, base_version: estimate.base_version };
	const [over, refused] = await post(commission, { ...args, gross: "99" });
	assert.deepEqual(
		[over, refused.rule],
		[422, "commission_payments_within_gross"],
	);
	assert.equal((await post(commission, args))[0], 200);
	assert.partialDeepStrictEqual(await read(`deals/${deal}`), {
		commission: { gross: "100.01", closing_share: null, agent_share: null },
	});
	await checkTake("alex", "41.25");
	await checkTake("blair", "25.01");
	await db.query(
		`insert into commission_share(deal_id,party_id,kind,share) values ('${deal}','${client}','referral',0.8)`,
	);
	const pending = { amount: null, share: null };
	assert.partialDeepStrictEqual(await read(`deals/${deal}`), {
		commission_split: [
			{ kind: "referral", amount: "80.01" },
			{ kind: "closing_user", ...pending },
			{ kind: "partner", ...pending },
			{ kind: "closing_brokerage", ...pending },
		],
	});
	await checkTake("blair", null);
	await db.query(
		"delete from commission_share; delete from brokerage_split_tier",
	);
	await checkTake("alex", null);
});

test("a fee rate can be saved before deal value is known, derive from recorded value, or accompany an override", async (t) => {
	const { db, read, post } = await fixture(t);
	const saveEstimate = (base_version: unknown, fields = {}) =>
		post(commission, {
			...estimateOnly,
			base_version,
			fee_rate: "0.04",
			...fields,
		});
	assert.equal((await saveEstimate(null, { fee_rate: "0" }))[0], 400);
	assert.equal((await saveEstimate(null, { fee_rate: "1.01" }))[0], 400);
	const [saved, initial] = await saveEstimate(null);
	assert.equal(saved, 200);
	assert.partialDeepStrictEqual(await read(`deals/${deal}`), {
		commission: { fee_rate: "0.04000", expected: null },
	});
	await db.query("update deal set closed_value = 123456.78 where id = $1", [
		deal,
	]);
	const [calculated, derived] = await saveEstimate(initial.base_version);
	assert.equal(calculated, 200);
	assert.partialDeepStrictEqual(await read(`deals/${deal}`), {
		commission: { fee_rate: "0.04000", expected: "4938.27" },
		vitals: { estimated_fee: 4938.27 },
	});
	const [manual, override] = await saveEstimate(derived.base_version, {
		expected: "5000",
	});
	assert.equal(manual, 200);
	assert.partialDeepStrictEqual(await read(`deals/${deal}`), {
		commission: { fee_rate: "0.04000", expected: "5000.00" },
	});
	assert.equal(
		(await saveEstimate(override.base_version, { fee_rate: null }))[0],
		200,
	);
	assert.partialDeepStrictEqual(await read(`deals/${deal}`), {
		commission: { fee_rate: null, expected: null },
	});
});

async function rentFeeFixture(t: TestContext) {
	const { db, read, post } = await fixture(t);
	const property = randomUUID();
	const lease = randomUUID();
	const leaseVersion = randomUUID();
	const document = randomUUID();
	await db.query(`begin; set engine.job = 'old_system';
		update deal set closed_value = 1000000 where id = '${deal}';
		insert into property (id, address) values ('${property}', '100 Example Way');
		insert into deal_property (deal_id, property_id) values ('${deal}', '${property}');
		insert into space_need (deal_id, name, min_sf, max_sf, created_at) values
			('${deal}', 'Previous size', 3000, null, '2025-01-01'),
			('${deal}', 'Target size', 800, 1200, '2025-02-01');
		insert into offer (deal_id, property_id, round, from_party_id, from_role, offered_at, rent_per_sf_yr, term_months, free_rent_months)
		values ('${deal}', '${property}', 1, '${client}', 'client', '2025-02-01', 12, 12, 0),
			('${deal}', '${property}', 2, '${client}', 'client', '2025-03-01', 24, 12, 0);
		commit`);
	let base_version: unknown = null;
	async function expectFee(expected: string | null, fee_rate = "0.04") {
		const [status, receipt] = await post(commission, {
			...estimateOnly,
			base_version,
			fee_rate,
		});
		assert.equal(status, 200, JSON.stringify(receipt));
		base_version = receipt.base_version;
		assert.partialDeepStrictEqual(await read(`deals/${deal}`), {
			commission: { expected },
		});
	}
	async function recordLease() {
		await db.query(`begin; set engine.job = 'old_system';
			insert into lease (id, deal_id, party_id, property_id) values ('${lease}', '${deal}', '${client}', '${property}');
			insert into document (id, name, r2_key) values ('${document}', 'Example signed lease', 'lease-3503');
			insert into lease_version (id, lease_id, version, offer_id, document_id, expiration_on, rent_per_sf_yr, term_months, free_rent_months, escalation_pct)
				values ('${leaseVersion}', '${lease}', 1,
					(select id from offer where deal_id = '${deal}' and status = 'accepted'),
					'${document}', '2028-01-01', 24, 30, 13.5, 10);
			commit`);
	}
	async function linkSuites(secondArea: number | null) {
		await db.query(`begin; set engine.job = 'old_system';
			with suites as (
				insert into suite (property_id, area_sf) values ('${property}', 600), ('${property}', ${secondArea}) returning id
			)
			insert into lease_suite (lease_version_id, lease_id, property_id, suite_id)
			select '${leaseVersion}', '${lease}', '${property}', id from suites;
			commit`);
	}
	return { db, property, leaseVersion, expectFee, recordLease, linkSuites };
}

test("the lease fee follows signed terms, accepted terms, then the latest open offer before the deal value", async (t) => {
	const { db, expectFee, recordLease, linkSuites } = await rentFeeFixture(t);
	await expectFee("960.00");
	await db.query(
		`update offer set rent_per_sf_yr = 10, term_months = 13, escalation_pct = 0 where deal_id = '${deal}' and round = 2`,
	);
	await expectFee("36.08", "0.00333");
	await db.query(
		`update offer set status = 'accepted' where deal_id = '${deal}' and round = 1`,
	);
	await expectFee("480.00");
	await recordLease();
	// 10.5 paid months at year two's rate and six at year three's rate.
	await expectFee("1504.80");
	await linkSuites(900);
	await expectFee("2257.20");
});

test("commission falls through until free rent and any required escalation are recorded", async (t) => {
	const { db, leaseVersion, expectFee, recordLease } = await rentFeeFixture(t);
	await db.query(`update offer set status = 'accepted', free_rent_months = null
		where deal_id = '${deal}' and round = 1`);
	await expectFee("960.00");
	await db.query(`update offer set free_rent_months = null
		where deal_id = '${deal}' and round = 2`);
	await expectFee("40000.00");
	await db.query(`update offer set free_rent_months = 0
		where deal_id = '${deal}' and round = 1`);
	await expectFee("480.00");
	await db.query(`update offer set term_months = 18
		where deal_id = '${deal}' and round = 1`);
	await expectFee("40000.00");
	await db.query(`update offer set escalation_pct = 0
		where deal_id = '${deal}' and round = 1`);
	await expectFee("720.00");
	await recordLease();
	await db.query(
		`update lease_version set free_rent_months = null where id = '${leaseVersion}'`,
	);
	await expectFee("720.00");
	await db.query(
		`update lease_version set free_rent_months = 0, escalation_pct = null where id = '${leaseVersion}'`,
	);
	await expectFee("720.00");
	await db.query(
		`update lease_version set escalation_pct = 0 where id = '${leaseVersion}'`,
	);
	await expectFee("2400.00");
});

test("a missing suite area disqualifies both its lease and the linked offer", async (t) => {
	const { db, property, expectFee, recordLease, linkSuites } =
		await rentFeeFixture(t);
	await db.query(
		`update offer set status = 'accepted' where deal_id = '${deal}' and round = 1`,
	);
	await recordLease();
	await linkSuites(null);
	await expectFee("960.00");
	await db.query(
		`update offer set status = 'withdrawn' where deal_id = '${deal}' and round = 2`,
	);
	await expectFee("40000.00");
	await db.query(`update deal set closed_value = null where id = '${deal}'`);
	await expectFee(null);
	await db.query(
		`update suite set area_sf = 900 where property_id = '${property}' and area_sf is null`,
	);
	await expectFee("2257.20");
});

test("outside shares update the deal version, preserve the partner amount and roll back failed replacements", async (t) => {
	const { db, read, post } = await fixture(t);
	assert.equal((await post(settings, plan))[0], 200);
	const args = { ...fee, gross: "1000", fee_rate: "0.04" };
	const referral = { party_id: client, kind: "referral", share: "0.1" };
	const [created, first] = await post(commission, {
		...args,
		shares: [referral],
	});
	assert.equal(created, 200);
	const legacySave = {
		...fee,
		gross: "1000",
		base_version: first.base_version,
	};
	assert.equal((await post(commission, legacySave))[0], 200);
	const path = `deals/${deal}`;
	assert.partialDeepStrictEqual(await read(path), {
		commission: {
			fee_rate: "0.04000",
			base_version: first.base_version,
			shares: [{ ...referral, share: "0.10000" }],
		},
		commission_split: [
			{ kind: "referral", amount: "100.00" },
			{ kind: "closing_user", amount: "357.50" },
			{ kind: "partner", amount: "250.00" },
			{ kind: "closing_brokerage", amount: "292.50" },
		],
	});
	const [missing, invalid] = await post(commission, {
		...legacySave,
		shares: [{ ...referral, party_id: randomUUID() }],
	});
	assert.deepEqual(
		[missing, invalid.error, invalid.fields],
		[422, "invalid_field_value", ["shares"]],
	);
	assert.equal(
		(
			await post(commission, {
				...legacySave,
				shares: [{ ...referral, share: "0" }],
			})
		)[0],
		400,
	);
	const [excess, refused] = await post(commission, {
		...legacySave,
		gross: "2000",
		shares: [
			{ ...referral, share: "1" },
			{ ...referral, kind: "other" },
		],
	});
	assert.deepEqual(
		[excess, refused.rule],
		[422, "commission_shares_within_whole"],
	);
	assert.partialDeepStrictEqual(await read(path), {
		commission: {
			gross: "1000.00",
			base_version: first.base_version,
			shares: [{ share: "0.10000" }],
		},
	});
	await db.query("update commission_share set share = 0.2 where deal_id = $1", [
		deal,
	]);
	const [stale, conflict] = await post(commission, {
		...legacySave,
		shares: [],
	});
	assert.deepEqual([stale, conflict.error], [409, "version_conflict"]);
	assert.notEqual(conflict.current_version, first.base_version);
	const remove = {
		...legacySave,
		base_version: conflict.current_version,
		shares: [],
	};
	const results = await Promise.all([
		post(commission, remove),
		post(commission, remove),
	]);
	const [[removed, receipt], [lost, latest]] = results.sort(
		([a], [b]) => a - b,
	);
	assert.deepEqual(
		[removed, lost, latest.current_version],
		[200, 409, receipt.base_version],
	);
	assert.notEqual(receipt.base_version, conflict.current_version);
	assert.partialDeepStrictEqual(await read(path), {
		commission: { base_version: receipt.base_version, shares: [] },
	});
});
