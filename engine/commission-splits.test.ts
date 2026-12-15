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
