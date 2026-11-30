import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { doorTest } from "../test-door.ts";
import { planNodes, readWithPlans } from "../test-read-plan.ts";
import * as clients from "./read.ts";

const { db, setup, cleanup, request, readerUrl } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const joe = id(1);
const dell = id(2);
const brands = [id(3), id(4), id(5)];
const [first, second, empty] = brands;
const active = id(6);
const past = id(7);
const parked = id(8);
const local = id(9);
const stamp = { observedAt: new Date("2026-01-01"), correlationId: id(10) };

before(async () => {
	await setup();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into phase values ('negotiation', 'Negotiation'), ('closed', 'Closed');
		insert into role values ('client', 'Client'), ('national_account', 'National account');
		insert into client_type values ('franchise', 'Franchise');
		insert into how_found values ('referral', 'Referral');
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example Partner One'), ('${dell}', 'person', 'Example Partner Two'),
			('${first}', 'company', 'Example Brand A'), ('${second}', 'company', 'Example Brand B'),
			('${empty}', 'company', 'Example Brand C'), ('${active}', 'company', 'Example Active'),
			('${past}', 'company', 'Example Past'), ('${parked}', 'company', 'Example Parked'),
			('${local}', 'company', 'Example Local');
		insert into app_user (id, slug) values ('${joe}', 'joe'), ('${dell}', 'dell');
		set local engine.user_id = '${joe}';
		insert into party_role (party_id, role)
			select id, 'national_account' from party where name like 'Example Brand %';
		insert into national_account (party_id) select party_id from party_role where role = 'national_account';
		insert into national_account_owner (account_id, owner_id, started_on, ended_on) values
			('${first}', '${joe}', '2000-01-01', '2001-01-01'),
			('${first}', '${dell}', '2001-01-01', null), ('${second}', '${joe}', '2001-01-01', null);
		update party set how_found = 'referral' where kind = 'company';
		insert into party_role (party_id, role) values
			('${active}', 'client'), ('${past}', 'client'), ('${parked}', 'client'), ('${local}', 'client');
		insert into client (party_id, owner_user_id, client_type) values
			('${active}', '${joe}', 'franchise'), ('${past}', '${dell}', 'franchise'),
			('${parked}', '${joe}', null), ('${local}', null, null);
		insert into client_vertical (party_id, vertical) values ('${active}', 'Dental'), ('${past}', 'Other');
		insert into client_brand (location_id, brand_id, started_on, ended_on) values
			('${active}', '${empty}', '2000-01-01', '2001-01-01'),
			('${active}', '${first}', '2001-01-01', null),
			('${past}', '${first}', '2001-01-01', null),
			('${parked}', '${second}', '2001-01-01', null),
			('${local}', '${empty}', '9999-01-01', null);
		insert into deal (id, name, owner_user_id) values
			('${active}', 'Example Open Deal', '${dell}'), ('${past}', 'Example Closed Deal', '${joe}');
		insert into deal (id, name, owner_user_id, parking_reason) values
			('${parked}', 'Example Parked Deal', '${joe}', 'client_paused');
		insert into deal_party (deal_id, party_id, role) select id, id, 'client' from deal;
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${active}', '2026-01-01', 'negotiation'), ('${past}', '2026-01-01', 'closed'),
			('${parked}', '2026-01-01', 'negotiation');
		create temporary table plan_clients on commit drop as
			select md5('example local ' || n)::uuid as id from generate_series(1, 240) n;
		insert into party (id, kind, name, how_found) select id, 'company', 'Example Local Practice', 'referral' from plan_clients;
		insert into party_role (party_id, role) select id, 'client' from plan_clients;
		insert into client (party_id, owner_user_id) select id, '${joe}' from plan_clients;
		insert into deal (id, name, owner_user_id) select id, 'Example Local Deal ' || id, '${joe}' from plan_clients;
		insert into deal_party (deal_id, party_id, role) select id, id, 'client' from plan_clients;
		insert into deal_phase_change (deal_id, happened_at, phase)
			select id, '2026-01-01', 'negotiation' from plan_clients;
		commit;
		analyze;`);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

const get = (user: string, path: string, headers?: HeadersInit) =>
	request(
		{ user },
		path,
		{ method: "GET", ...(headers && { headers }) },
		{ DIRECTORY_READ_SCHEMA: "next" },
	);

async function json(response: Response) {
	assert.equal(response.status, 200, await response.clone().text());
	return response.json();
}

test("Grouped account counts match every single-account tile with the same filters", async (t) => {
	for (const [user, query] of [
		["joe", ""],
		["joe", "owner=joe"],
		["joe", "owner=dell"],
		["dell", "scope=mine"],
		["dell", "scope=mine&owner=joe"],
		["dell", "practice_type=DENTAL"],
		["joe", "practice_type=Other"],
		["joe", "practice_type="],
		["joe", "pipeline=active"],
		["joe", "pipeline=other&type=franchise"],
		["joe", "pipeline=unknown"],
		["dell", "status=no_deal_yet"],
		["dell", "status=past_client"],
		["joe", "q=example+parked"],
		["dell", "q=example+active&status=active_deal"],
	] as const) {
		await t.test(`${user} with ${query || "default filters"}`, async () => {
			const [expected, grouped] = await Promise.all([
				Promise.all(
					brands.map(async (accountId, i) => {
						const body = await json(
							await get(
								user,
								`clients?tiles=true&national_account=${accountId}&${query}`,
							),
						);
						assert.ok(body && typeof body === "object" && "tiles" in body);
						const { tiles } = body;
						assert.ok(
							tiles &&
								typeof tiles === "object" &&
								"national_accounts" in tiles,
						);
						return {
							account_client_id: accountId,
							account_name: `Example Brand ${"ABC"[i]}`,
							account_owner: ["dell", "joe", null][i],
							counts: tiles.national_accounts,
						};
					}),
				),
				json(await get(user, `clients/account-counts?${query}`)),
			]);
			assert.deepEqual(grouped, { accounts: expected });
		});
	}
});

test("Grouped counts follow the partner session and validate tile filters", async () => {
	const route = "clients/account-counts";
	const unauthenticated = await get("joe", route, { Cookie: "" });
	assert.equal(unauthenticated.status, 401);
	assert.equal((await get("someone_else", route)).status, 403);
	assert.equal((await get("joe", `${route}?viewer=dell`)).status, 403);
	const missingPractice = await get(
		"joe",
		`${route}?practice_type=Example+missing`,
	);
	assert.equal(missingPractice.status, 400);
	assert.partialDeepStrictEqual(await missingPractice.json(), {
		error: "invalid_field_value",
		fields: ["practice_type"],
	});
});

test("The protected reader gets all account counts with one grouped statement", async (t) => {
	const query = {
		dataset: "clients",
		scope: "team",
		q: null,
		owner: "joe",
		territory: null,
		status: null,
		type: null,
		pipeline: "any",
		sort: "name",
		page: 1,
		page_size: clients.PAGE_SIZE,
	} satisfies clients.ClientQuery;
	const buffers = (
		plans: { "Shared Hit Blocks": number; "Shared Read Blocks": number }[],
	) =>
		plans.reduce(
			(sum, plan) =>
				sum + plan["Shared Hit Blocks"] + plan["Shared Read Blocks"],
			0,
		);
	const explainAll = () => true;
	const legacy = await readWithPlans(
		readerUrl,
		joe,
		(tx) =>
			Promise.all(
				brands.map((national_account) =>
					clients.readNextClientList(
						tx,
						"joe",
						{ ...query, national_account, tiles: true },
						stamp,
					),
				),
			),
		explainAll,
	);
	const grouped = await readWithPlans(
		readerUrl,
		joe,
		(tx) => clients.readNextAccountCounts(tx, "joe", query, joe),
		explainAll,
	);
	const [plan] = grouped.plans;
	assert.equal(grouped.queries.length, 1);
	assert.ok(plan);
	assert.ok("accounts" in grouped.result);
	assert.deepEqual(
		grouped.result.accounts.map(({ counts }) => counts),
		[
			{ accounts: 1, total: 1, open_deal: 1, past_client: 0, no_deal_yet: 0 },
			{ accounts: 1, total: 1, open_deal: 0, past_client: 0, no_deal_yet: 1 },
			{ accounts: 0, total: 0, open_deal: 0, past_client: 0, no_deal_yet: 0 },
		],
	);
	const nodes = [...planNodes(plan)];
	assert.ok(
		nodes.some(
			(node) =>
				node["Node Type"] === "Aggregate" &&
				node["Actual Loops"] === 1 &&
				"Group Key" in node &&
				Array.isArray(node["Group Key"]) &&
				node["Group Key"].includes("b.brand_id"),
		),
		"location counts are grouped by account once",
	);
	assert.ok(
		nodes.some(
			(node) =>
				node["Relation Name"] === "deal" &&
				(node["Node Type"].includes("Index") ||
					node["Node Type"] === "Bitmap Heap Scan"),
		),
		"open deal checks can reach deals by index",
	);
	const phaseLookups = nodes.filter(
		(node) =>
			node["Node Type"] === "Limit" &&
			[...planNodes(node)].some(
				(child) => child["Relation Name"] === "deal_phase_change",
			),
	);
	assert.ok(phaseLookups.length);
	assert.ok(phaseLookups.every((node) => node["Actual Loops"] <= 2));
	t.diagnostic(
		JSON.stringify({
			statements: [legacy.queries.length, grouped.queries.length],
			bufferAccesses: [buffers(legacy.plans), buffers(grouped.plans)],
		}),
	);
});
