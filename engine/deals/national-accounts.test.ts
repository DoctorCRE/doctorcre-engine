import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import {
	brandUpdate,
	type NationalAccountRollup,
} from "../../shared/national-accounts.ts";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, save, request, writerUrl } = doorTest();
const joe = { user: "joe" };
const accounts = "national-accounts";
const [JOE, DELL, OTHER, BRAND, SAME_OWNER_BRAND, MATCHING_COMPANY] =
	Array.from({ length: 6 }, randomUUID);
const matchingName = "Example Matching Company";

before(async () => {
	await setup();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${JOE}', 'person', 'Example One'),
			('${DELL}', 'person', 'Example Two'), ('${OTHER}', 'person', 'Example Other'),
			('${BRAND}', 'company', 'Example Established Brand'),
			('${SAME_OWNER_BRAND}', 'company', 'Example Second Brand'),
			('${MATCHING_COMPANY}', 'company', '${matchingName}');
		insert into app_user (id, slug, is_account_partner) values ('${JOE}', 'joe', true), ('${DELL}', 'dell', true), ('${OTHER}', 'example', default);
		update party set city = 'Example City' where id = '${MATCHING_COMPANY}';
		insert into role (slug, label) values ('landlord', 'Landlord');
		with added as (
			insert into deal (name, owner_user_id) values ('Example Deal', '${JOE}') returning id
		)
		insert into deal_party (deal_id, party_id, role) select id, '${MATCHING_COMPANY}', 'landlord' from added;
		insert into role (slug, label) values ('national_account', 'National account');
		insert into party_role (party_id, role) values ('${BRAND}', 'national_account'),
			('${SAME_OWNER_BRAND}', 'national_account');
		insert into national_account (party_id) values ('${BRAND}'), ('${SAME_OWNER_BRAND}');
		insert into national_account_owner (account_id, owner_id, started_on)
			values ('${BRAND}', '${JOE}', '2020-01-01'),
				('${SAME_OWNER_BRAND}', '${JOE}', '2020-01-01');
		commit;`);
	await rollupFixture();
});
after(cleanup);

const args = (fields: object) => ({ idempotency_key: randomUUID(), ...fields });
const add = (fields: object) => save(joe, accounts, fields);
const handOff = (fields: object) =>
	save(joe, `${accounts}/${BRAND}/owner`, fields);

type Account = {
	account_client_id: string;
	account_owner: string;
	base_version: number;
};

async function boardAccount(id: unknown) {
	const response = await request(
		joe,
		"deals?workspace=national_account",
		{ method: "GET" },
		{
			DEALS_READ_SCHEMA: "next",
		},
	);
	assert.equal(response.status, 200);
	const board: { accounts: Account[] } = await response.json();
	const account = board.accounts.find((row) => row.account_client_id === id);
	assert.ok(account);
	return account;
}

test("adding an account saves its owner once and checks for duplicate company names", async () => {
	const name = "Example New Brand";
	const create = args({ name: ` ${name} `, owner: "joe" });
	const [status, added] = await add(create);
	assert.equal(status, 201);
	assert.equal(added.name, name);
	const card = await boardAccount(added.account_client_id);
	assert.equal(card.account_owner, "joe");
	assert.deepEqual(await add(create), [200, { ...added, replayed: true }]);

	const sameName = { name: name.toLowerCase(), owner: "dell" };
	const [duplicate, conflict] = await add(args(sameName));
	assert.equal(duplicate, 409);
	assert.equal(conflict.error, "account_name_exists");
	assert.deepEqual(conflict.candidates, [
		{
			id: card.account_client_id,
			name,
			city: null,
			deal_count: 0,
			is_national_account: true,
		},
	]);
	assert.equal((await add(args({ ...sameName, force_new: true })))[0], 201);
});

test("choosing a matching company saves while its name lock is held and replays the first save", async () => {
	const fields = { name: matchingName.toLowerCase(), owner: "dell" };
	const [conflict, matches] = await add(args(fields));
	assert.equal(conflict, 409);
	assert.deepEqual(matches.candidates, [
		{
			id: MATCHING_COMPANY,
			name: matchingName,
			city: "Example City",
			deal_count: 1,
			is_national_account: false,
		},
	]);
	const picked = args({ ...fields, company_id: MATCHING_COMPANY });
	const answer = {
		account_client_id: MATCHING_COMPANY,
		name: matchingName,
		owner: "dell",
	};
	const writer = new URL(writerUrl).username;
	await db.query(`alter role ${writer} set lock_timeout = '2s'`);
	try {
		await db.query("begin");
		await db.query(
			"select pg_advisory_xact_lock(hashtextextended('national account name:' || lower($1), 0))",
			[matchingName],
		);
		assert.deepEqual(await add(picked), [201, answer]);
	} finally {
		await db.query(`rollback; alter role ${writer} reset lock_timeout`);
	}
	assert.deepEqual(await add(picked), [200, { ...answer, replayed: true }]);
	assert.equal((await boardAccount(MATCHING_COMPANY)).account_owner, "dell");
	const companies = await db.query(
		"select id from party where kind = 'company' and lower(name) = lower($1)",
		[matchingName],
	);
	assert.deepEqual(companies.rows, [{ id: MATCHING_COMPANY }]);
});

test("choosing a person or an unknown company returns not_found", async () => {
	for (const company_id of [JOE, randomUUID()]) {
		const [status, refusal] = await add(
			args({ name: "Example Unavailable Company", owner: "joe", company_id }),
		);
		assert.equal(status, 404);
		assert.equal(refusal.error, "not_found");
	}
});

test("choosing a merged-away company returns not_found", async () => {
	const duplicate = randomUUID();
	const survivor = randomUUID();
	const name = "Example Merged Company";
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${duplicate}', 'company', '${name}'),
			('${survivor}', 'company', 'Example Surviving Company');
		select merge_party('${duplicate}', '${survivor}'); commit;`);
	const [status, refusal] = await add(
		args({ name, owner: "joe", company_id: duplicate }),
	);
	assert.equal(status, 404);
	assert.equal(refusal.error, "not_found");
});

test("choosing an existing national account leaves its owner in place", async () => {
	const [status, refusal] = await add(
		args({
			name: "Example Second Brand",
			owner: "dell",
			company_id: SAME_OWNER_BRAND,
		}),
	);
	assert.equal(status, 409);
	assert.equal(refusal.error, "already_national_account");
	assert.equal((await boardAccount(SAME_OWNER_BRAND)).account_owner, "joe");
});

test("a company choice is exclusive with force_new", async () => {
	for (const force_new of [true, false]) {
		const [status, refusal] = await add(
			args({
				name: "Example Second Brand",
				owner: "joe",
				company_id: SAME_OWNER_BRAND,
				force_new,
			}),
		);
		assert.equal(status, 400);
		assert.equal(refusal.error, "invalid_field_value");
		assert.deepEqual(refusal.fields, ["company_id", "force_new"]);
	}
});

test("a handoff keeps the last period and stale board versions cannot undo it", async () => {
	const { base_version } = await boardAccount(BRAND);
	const first = args({ owner: "dell", base_version });
	assert.equal((await handOff(first))[0], 200);
	const [replay, receipt] = await handOff(first);
	assert.equal(replay, 200);
	assert.deepEqual(receipt, {
		account_client_id: BRAND,
		owner: "dell",
		replayed: true,
	});

	const handedOff = await boardAccount(BRAND);
	assert.equal(handedOff.account_owner, "dell");
	const [stale, refusal] = await handOff(args({ owner: "joe", base_version }));
	assert.equal(stale, 409);
	assert.equal(refusal.current_version, handedOff.base_version);
	const back = args({ owner: "joe", base_version: handedOff.base_version });
	assert.equal((await handOff(back))[0], 200);
	assert.equal((await boardAccount(BRAND)).account_owner, "joe");

	const dates = await db.query(
		`select owner_id, ended_on is null as current
		from national_account_owner where account_id = $1 order by started_on`,
		[BRAND],
	);
	assert.deepEqual(dates.rows, [
		{ owner_id: JOE, current: false },
		{ owner_id: JOE, current: true },
	]);
	const history = await db.query(
		`select id from change where table_name = 'national_account_owner'
		and action = 'delete' and old_value->>'owner_id' = $1 and old_value->>'account_id' = $2`,
		[DELL, BRAND],
	);
	assert.equal(history.rowCount, 1);
});

test("a handoff to the current owner leaves the dated ownership rows unchanged", async () => {
	const { base_version } = await boardAccount(SAME_OWNER_BRAND);
	const [status] = await save(
		joe,
		`${accounts}/${SAME_OWNER_BRAND}/owner`,
		args({ owner: "joe", base_version }),
	);
	assert.equal(status, 200);

	const dates = await db.query(
		`select owner_id, started_on::text, ended_on::text
		from national_account_owner where account_id = $1 order by started_on`,
		[SAME_OWNER_BRAND],
	);
	assert.deepEqual(dates.rows, [
		{ owner_id: JOE, started_on: "2020-01-01", ended_on: null },
	]);
});

const FORMER_BRAND = randomUUID();
const NEW_BRAND = randomUUID();
const MOVED = randomUUID();
const SECOND = randomUUID();
const THIRD = randomUUID();
const EARLIER_DEAL = randomUUID();
const MOVED_DEAL = randomUUID();
const SECOND_DEAL = randomUUID();
const THIRD_DEAL = randomUUID();
const LOST_DEAL = randomUUID();
const SHARED_MARKET = randomUUID();
const OWN_MARKET = randomUUID();
const REPLACED_FILE = randomUUID();
const earlierFile = "Example Earlier Lease.pdf";
const privateFile = "Example Private Plan.pdf";

async function rollupFixture() {
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into how_found values ('referral', 'Referral') on conflict do nothing;
		insert into party (id, kind, name, how_found) values
			('${FORMER_BRAND}', 'company', 'Example Former Brand', null),
			('${NEW_BRAND}', 'company', 'Example New System', null),
			('${MOVED}', 'company', 'Example Moved Location', 'referral'),
			('${SECOND}', 'company', 'Example Second Location', 'referral'),
			('${THIRD}', 'company', 'Example Third Location', 'referral');
		insert into role (slug, label) values ('client', 'Client') on conflict do nothing;
		insert into party_role (party_id, role) values ('${FORMER_BRAND}', 'national_account'),
			('${NEW_BRAND}', 'national_account'), ('${MOVED}', 'client'), ('${SECOND}', 'client'),
			('${THIRD}', 'client');
		insert into national_account (party_id) values ('${FORMER_BRAND}'), ('${NEW_BRAND}');
		insert into national_account_owner (account_id, owner_id, started_on)
			values ('${FORMER_BRAND}', '${JOE}', '2020-01-01'), ('${NEW_BRAND}', '${DELL}', '2020-01-01');
		insert into client (party_id) values ('${MOVED}'), ('${SECOND}'), ('${THIRD}');
		insert into client_brand (location_id, brand_id, started_on, ended_on) values
			('${MOVED}', '${FORMER_BRAND}', '2021-01-01', '2024-06-01'),
			('${MOVED}', '${NEW_BRAND}', '2024-06-01', null),
			('${SECOND}', '${NEW_BRAND}', '2022-01-01', null),
			('${THIRD}', '${NEW_BRAND}', '2022-01-01', null);
		insert into market (id, name) values ('${SHARED_MARKET}', 'Example Shared Market'),
			('${OWN_MARKET}', 'Example Own Market');
		insert into deal_kind (slug, label) values ('lease', 'Lease'), ('purchase', 'Purchase'), ('other', 'Other')
			on conflict do nothing;
		insert into phase (slug, label)
		select phase, phase from unnest(array['pending', 'research', 'site_selection', 'negotiation',
			'legal', 'due_diligence', 'closing', 'closed', 'dead']) phase
		on conflict do nothing;
		select seed_knowledge_workflows();
		insert into deal (id, name, kind, owner_user_id, market_id, created_at) values
			('${EARLIER_DEAL}', 'Example Earlier Lease', 'lease', '${JOE}', '${SHARED_MARKET}', '2023-03-01 12:00-06'),
			('${MOVED_DEAL}', 'Example Moved Lease', 'lease', '${DELL}', '${OWN_MARKET}', '2025-02-01 12:00-06'),
			('${SECOND_DEAL}', 'Example Second Lease', 'lease', '${JOE}', '${SHARED_MARKET}', '2025-03-01 12:00-06'),
			('${THIRD_DEAL}', 'Example Third Purchase', 'purchase', '${DELL}', '${SHARED_MARKET}', '2025-04-01 12:00-06'),
			('${LOST_DEAL}', 'Example Lost Lease', 'lease', '${JOE}', '${OWN_MARKET}', '2025-05-01 12:00-06');
		insert into deal_phase_change (deal_id, happened_at, phase, reason)
			values ('${LOST_DEAL}', '2025-05-02 12:00-06', 'dead', 'Example reason');
		insert into deal_party (deal_id, party_id, role) values
			('${EARLIER_DEAL}', '${MOVED}', 'client'), ('${MOVED_DEAL}', '${MOVED}', 'client'),
			('${SECOND_DEAL}', '${SECOND}', 'client'), ('${SECOND_DEAL}', '${MOVED}', 'landlord'),
			('${THIRD_DEAL}', '${THIRD}', 'client'), ('${LOST_DEAL}', '${SECOND}', 'client');
		insert into document_kind values ('other', 'Other') on conflict do nothing;
		insert into document (id, deal_id, name, kind, r2_key, content_type, sha256, bytes) values
			('${REPLACED_FILE}', '${SECOND_DEAL}', 'Example Replaced Plan.pdf', 'other', 'example/replaced',
				'application/pdf', repeat('c', 64), 20);
		insert into document (deal_id, name, kind, r2_key, content_type, sha256, bytes, version, supersedes_id) values
			('${EARLIER_DEAL}', '${earlierFile}', 'other', 'example/earlier', 'application/pdf', repeat('a', 64), 20, 1, null),
			('${SECOND_DEAL}', '${privateFile}', 'other', 'example/private', 'application/pdf', repeat('b', 64), 20,
				2, '${REPLACED_FILE}');
		insert into deal_todo_progress (deal_id, todo_key, completed_at)
			values ('${SECOND_DEAL}', 'requirements', '2025-03-02 12:00-06');
		commit;`);
	await db.query(`begin; select set_config('engine.user_id', '${DELL}', true);
		select decide_knowledge_revision(id, 1, 'draft', 'proposed'),
			decide_knowledge_revision(id, 1, 'proposed', 'approved', '2020-01-01', '2020-01-01')
		from workflow; commit;`);
}

type Rollup = NationalAccountRollup;

async function rollup(account: string, query = "") {
	const response = await request(
		joe,
		`national-accounts/${account}/rollup${query}`,
		{ method: "GET" },
	);
	assert.equal(response.status, 200);
	return (await response.json()) as Rollup;
}

const location = (view: Rollup, id: string) =>
	view.locations.find((row) => row.location_id === id);

test("a franchise transfer moves the current rollup and leaves earlier referrals with the former account", async () => {
	const current = await rollup(NEW_BRAND);
	assert.deepEqual(
		current.locations.map((row) => row.location_id).sort(),
		[MOVED, SECOND, THIRD].sort(),
	);
	assert.deepEqual(
		location(current, MOVED)?.deals.map((deal) => deal.deal_id),
		[MOVED_DEAL],
	);
	assert.equal(location(await rollup(FORMER_BRAND), MOVED), undefined);

	const before = await rollup(FORMER_BRAND, "?on=2023-06-01");
	assert.equal(before.on, "2023-06-01");
	assert.equal(before.name, "Example Former Brand");
	const earlier = location(before, MOVED)?.deals ?? [];
	assert.deepEqual(
		earlier.map(({ missing: _, ...deal }) => deal),
		[
			{
				deal_id: EARLIER_DEAL,
				name: "Example Earlier Lease",
				owner: "joe",
				referred_on: "2023-03-01",
				phase: null,
				phase_label: null,
				cohort: "open",
				files: [earlierFile],
			},
		],
	);
	const newBefore = await rollup(NEW_BRAND, "?on=2023-06-01");
	assert.equal(location(newBefore, MOVED), undefined);
	assert.deepEqual(location(newBefore, SECOND)?.deals, []);
	const refused = await request(
		joe,
		`national-accounts/${NEW_BRAND}/rollup?on=2023-02-30`,
		{ method: "GET" },
	);
	assert.equal(refused.status, 400);
	const unknown = await request(joe, `national-accounts/${MOVED}/rollup`, {
		method: "GET",
	});
	assert.equal(unknown.status, 404);
});

test("each location's update holds only its own deals and files", async () => {
	const view = await rollup(NEW_BRAND);
	const moved = JSON.stringify(location(view, MOVED));
	for (const other of [SECOND_DEAL, privateFile, "Example Second", earlierFile])
		assert.ok(!moved.includes(other), `${other} stays out of another update`);
	assert.deepEqual(location(view, SECOND)?.deals[0]?.files, [privateFile]);
	assert.ok(!JSON.stringify(view).includes(earlierFile));
});

test("a brand update names each location's own deals and owners and leaves files and other brands out", async () => {
	const draft = brandUpdate(await rollup(NEW_BRAND, "?on=2025-06-01"));
	assert.ok(
		draft.startsWith(
			"Example New System location update\nLocations as of Jun 1, 2025, with each deal's current status and open requirements.\n\n",
		),
	);
	assert.match(
		draft,
		/Example Moved Location\n- Example Moved Lease: In progress\. Dell is leading it\. Still needed: Signed representation agreement, Completed intake and requirements, Market survey and alternatives, [^\n]*, Move-in\.\n/,
	);
	assert.match(
		draft,
		/Example Second Location\n- Example Second Lease: In progress\. Joe is leading it\.[^\n]*\n- Example Lost Lease: Did not move forward\./,
	);
	assert.match(
		draft,
		/- Example Third Purchase: In progress\. Dell is leading it\./,
	);
	for (const kept of [
		privateFile,
		earlierFile,
		"Example Earlier Lease",
		"Example Replaced Plan.pdf",
		"Executed comp",
		"Invoice",
		"Commission received",
	])
		assert.ok(!draft.includes(kept), `${kept} stays out of the brand update`);

	const former = brandUpdate(await rollup(FORMER_BRAND, "?on=2023-06-01"));
	assert.match(
		former,
		/Example Moved Location\n- Example Earlier Lease: In progress\. Joe is leading it\./,
	);
	for (const other of [
		"Example Moved Lease",
		"Example Second",
		"Example Third",
	])
		assert.ok(
			!former.includes(other),
			`${other} stays out of the former brand's update`,
		);
});

test("handing a national account to the other partner leaves every location deal with its own owner", async () => {
	const owners = async () =>
		(await rollup(NEW_BRAND)).locations.flatMap((place) =>
			place.deals.map((deal) => [deal.deal_id, deal.owner]),
		);
	const before = await owners();
	const { base_version } = await boardAccount(NEW_BRAND);
	const [status] = await save(
		joe,
		`${accounts}/${NEW_BRAND}/owner`,
		args({ owner: "joe", base_version }),
	);
	assert.equal(status, 200);
	assert.equal((await boardAccount(NEW_BRAND)).account_owner, "joe");
	assert.deepEqual(await owners(), before);
	assert.deepEqual(
		before
			.filter(([, owner]) => owner === "dell")
			.map(([deal]) => deal)
			.sort(),
		[MOVED_DEAL, THIRD_DEAL].sort(),
	);
});

test("deals in one market across locations are flagged as overlapping territory", async () => {
	const view = await rollup(NEW_BRAND);
	assert.deepEqual(view.territory_overlaps, [
		{
			market_id: SHARED_MARKET,
			market: "Example Shared Market",
			location_ids: [SECOND, THIRD].sort(),
		},
	]);
	const earlier = await rollup(FORMER_BRAND, "?on=2023-06-01");
	assert.deepEqual(earlier.territory_overlaps, []);
});

test("each location deal keeps its deal owner and its own program's missing checks", async () => {
	const view = await rollup(
		NEW_BRAND,
		"?checks=requirements,representation,financing_prework",
	);
	const deal = (place: string) => location(view, place)?.deals[0];
	const missing = (place: string) =>
		deal(place)?.missing.map((step) => step.todo_key);
	assert.equal(deal(MOVED)?.owner, "dell");
	assert.equal(deal(SECOND)?.owner, "joe");
	assert.equal(deal(THIRD)?.owner, "dell");
	assert.deepEqual(missing(MOVED), ["representation", "requirements"]);
	assert.deepEqual(missing(SECOND), ["representation"]);
	assert.deepEqual(missing(THIRD), [
		"representation",
		"requirements",
		"financing_prework",
	]);
	const all = await rollup(NEW_BRAND);
	assert.ok(
		(location(all, SECOND)?.deals[0]?.missing.length ?? 0) > 1,
		"without checks every program step still open is missing",
	);
	const unknown = await request(
		joe,
		`national-accounts/${NEW_BRAND}/rollup?checks=Not A Check`,
		{ method: "GET" },
	);
	assert.equal(unknown.status, 400);
});

test("a step proved by recorded evidence is not missing while an unproved step still is", async () => {
	const property = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into property (id, address) values ('${property}', '100 Example Way');
		insert into deal_property (deal_id, property_id) values ('${THIRD_DEAL}', '${property}');
		insert into deal_party (deal_id, party_id, role) values ('${THIRD_DEAL}', '${SECOND}', 'landlord');
		insert into offer (deal_id, property_id, round, from_party_id, from_role, offered_at, status)
		values ('${THIRD_DEAL}', '${property}', 1, '${SECOND}', 'landlord', '2025-04-02 12:00-06', 'accepted');
		commit;`);
	const view = await rollup(NEW_BRAND, "?checks=business_terms,representation");
	const missing = (place: string) =>
		location(view, place)?.deals[0]?.missing.map((step) => step.todo_key);
	assert.deepEqual(missing(THIRD), ["representation"]);
	assert.deepEqual(missing(SECOND), ["representation", "business_terms"]);
});

test("the door and the database reject an app user outside Joe and Dell", async () => {
	assert.equal(
		(await add(args({ name: "Example Refused", owner: "example" })))[0],
		400,
	);
	const refusal = {
		constraint: "national_account_owner_owner_id_owner_is_partner_fkey",
	};
	await assert
		.rejects(
			db.query(`begin; select set_config('engine.job', 'old_system', true);
		update national_account_owner set owner_id = '${OTHER}' where account_id = '${BRAND}'`),
			refusal,
		)
		.finally(() => db.query("rollback"));
	await db.query(
		`update app_user set slug = 'example_renamed' where id = '${JOE}'`,
	);
	await assert.rejects(
		db.query(
			`update app_user set is_account_partner = false where id = '${JOE}'`,
		),
		refusal,
	);
});
