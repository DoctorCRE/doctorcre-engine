import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { doorTest } from "../test-door.ts";
import { planNodes, readWithPlans } from "../test-read-plan.ts";
import * as clients from "./read.ts";

const { db, setup, cleanup, readerUrl } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const joe = id(1);
const dell = id(2);
const brand = id(3);
const activeLocal = id(4);
const activeNational = id(5);
const pastClient = id(6);
const deadClient = id(7);
const invoicedClient = id(8);
const parkedClient = id(9);
const importedOpenClient = id(10);
const importedClosedClient = id(11);
const importedLostNoDateClient = id(12);
const stamp = { observedAt: new Date("2026-01-15"), correlationId: id(99) };

const HEAVY_BOARD_TABLES = new Set([
	"activity",
	"activity_about",
	"change",
	"invoice_email",
	"next_step",
	"proposal",
]);

before(async () => {
	await setup();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into phase values
			('negotiation', 'Negotiation'),
			('closed', 'Closed'),
			('invoiced', 'Invoiced'),
			('dead', 'Dead'),
			('unplaced', 'Example unplaced');
		insert into role values ('client', 'Client'), ('national_account', 'National account');
		insert into client_type values ('franchise', 'Franchise');
		insert into how_found values ('referral', 'Referral');
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example Partner One'),
			('${dell}', 'person', 'Example Partner Two'),
			('${brand}', 'company', 'Example Brand'),
			('${activeLocal}', 'company', 'Example Alpha Local'),
			('${activeNational}', 'company', 'Example Beta National'),
			('${pastClient}', 'company', 'Example Gamma Past'),
			('${deadClient}', 'company', 'Example Delta Dead'),
			('${invoicedClient}', 'company', 'Example Epsilon Invoiced'),
			('${parkedClient}', 'company', 'Example Zeta Parked'),
			('${importedOpenClient}', 'company', 'Example Eta Imported Open'),
			('${importedClosedClient}', 'company', 'Example Theta Imported Closed'),
			('${importedLostNoDateClient}', 'company', 'Example Iota Imported Lost');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		set local engine.user_id = '${joe}';
		insert into party_role (party_id, role) values
			('${brand}', 'national_account'),
			('${activeLocal}', 'client'),
			('${activeNational}', 'client'),
			('${pastClient}', 'client'),
			('${deadClient}', 'client'),
			('${invoicedClient}', 'client'),
			('${parkedClient}', 'client'),
			('${importedOpenClient}', 'client'),
			('${importedClosedClient}', 'client'),
			('${importedLostNoDateClient}', 'client');
		insert into national_account (party_id) values ('${brand}');
		update party set how_found = 'referral' where kind = 'company';
		insert into client (party_id, owner_user_id, client_type) values
			('${activeLocal}', '${joe}', null),
			('${activeNational}', '${dell}', 'franchise'),
			('${pastClient}', '${joe}', null),
			('${deadClient}', '${dell}', null),
			('${invoicedClient}', '${joe}', null),
			('${parkedClient}', '${dell}', null),
			('${importedOpenClient}', '${joe}', null),
			('${importedClosedClient}', '${dell}', null),
			('${importedLostNoDateClient}', '${joe}', null);
		insert into client_vertical (party_id, vertical) values
			('${activeLocal}', 'Dental'),
			('${activeNational}', 'Dental'),
			('${pastClient}', 'Veterinary');
		insert into client_brand (location_id, brand_id, started_on) values
			('${activeNational}', '${brand}', '2020-01-01');
		insert into deal (id, name, owner_user_id) values
			('${activeLocal}', 'Example Local Open', '${joe}'),
			('${activeNational}', 'Example National Unplaced', '${dell}'),
			('${pastClient}', 'Example Closed Deal', '${joe}'),
			('${deadClient}', 'Example Dead Deal', '${dell}'),
			('${invoicedClient}', 'Example Invoiced Deal', '${joe}'),
			('${importedOpenClient}', 'Example Imported Open', '${joe}'),
			('${importedClosedClient}', 'Example Imported Closed', '${dell}'),
			('${importedLostNoDateClient}', 'Example Imported Lost', '${joe}');
		insert into deal (id, name, owner_user_id, parking_reason) values
			('${parkedClient}', 'Example Parked Deal', '${dell}', 'client_paused');
		insert into deal_party (deal_id, party_id, role) select id, id, 'client' from deal;
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${activeLocal}', '2026-01-01T12:00:00Z', 'negotiation'),
			('${activeNational}', '2026-01-01T12:00:00Z', 'unplaced'),
			('${pastClient}', '2026-01-05T18:00:00Z', 'closed'),
			('${invoicedClient}', '2026-01-01T12:00:00Z', 'negotiation'),
			('${parkedClient}', '2026-01-01T12:00:00Z', 'negotiation'),
			('${importedOpenClient}', '2026-01-01T12:00:00Z', 'closed'),
			('${importedClosedClient}', '2026-01-01T12:00:00Z', 'negotiation'),
			('${importedLostNoDateClient}', '2026-01-01T12:00:00Z', 'negotiation');
		insert into deal_phase_change (deal_id, happened_at, phase, reason) values
			('${deadClient}', '2026-01-06T18:00:00Z', 'dead', 'Example reason');
		insert into outside_id (source, value, party_id) values
			('old_system_ref', 'C-101', '${pastClient}'),
			('old_system_ref', 'C-102', '${deadClient}'),
			('old_system_ref', 'C-103', '${deadClient}');
		insert into imported_deal_invoiced (deal_id, invoiced_on) values
			('${invoicedClient}', '2026-01-02');
		insert into imported_deal_board (deal_id, phase, outcome, closed_on, phase_at) values
			('${importedOpenClient}', 'negotiation', null, null, '2026-01-01T12:00:00Z'),
			('${importedClosedClient}', 'negotiation', 'won', '2026-01-07', '2026-01-01T12:00:00Z'),
			('${importedLostNoDateClient}', 'negotiation', 'lost', null, '2026-01-01T12:00:00Z');
		create temporary table noise_clients on commit drop as
			select md5('example noise ' || n)::uuid as id, n from generate_series(1, 200) n;
		insert into party (id, kind, name, how_found)
			select id, 'company', 'Example ZZZ Noise ' || lpad(n::text, 3, '0'), 'referral' from noise_clients;
		insert into party_role (party_id, role) select id, 'client' from noise_clients;
		insert into client (party_id, owner_user_id)
			select id, case when n % 2 = 0 then '${joe}'::uuid else '${dell}'::uuid end from noise_clients;
		insert into deal (id, name, owner_user_id)
			select id, 'Example Noise Deal ' || n, '${joe}' from noise_clients;
		insert into deal_party (deal_id, party_id, role) select id, id, 'client' from noise_clients;
		insert into deal_phase_change (deal_id, happened_at, phase)
			select id, '2026-01-01T12:00:00Z', 'negotiation' from noise_clients;
		commit;
		analyze;`);
});

after(async () => {
	await db.query("rollback");
	await cleanup();
});

const baseQuery = (
	overrides: Partial<clients.ClientQuery> = {},
): clients.ClientQuery => ({
	dataset: "clients",
	contract: "vendor-directory.v2",
	scope: "team",
	q: null,
	owner: "all",
	territory: null,
	status: null,
	type: null,
	pipeline: "any",
	sort: "name",
	page: 1,
	page_size: clients.PAGE_SIZE,
	tiles: true,
	...overrides,
});

const scannedTables = (
	plans: Parameters<typeof planNodes>[0][],
): Set<string> => {
	const tables = new Set<string>();
	for (const plan of plans) {
		for (const node of planNodes(plan)) {
			if (node["Relation Name"]) tables.add(node["Relation Name"]);
		}
	}
	return tables;
};

// The most times one plan visits any of these tables; above 1 means a per-client lookup.
const maxLoopsOver = (
	plans: Parameters<typeof planNodes>[0][],
	tables: string[],
) =>
	Math.max(
		0,
		...plans.flatMap((plan) =>
			[...planNodes(plan)]
				.filter((node) => tables.includes(node["Relation Name"] ?? ""))
				.map((node) => node["Actual Loops"]),
		),
	);

const totalBuffers = (
	plans: { "Shared Hit Blocks": number; "Shared Read Blocks": number }[],
) =>
	plans.reduce(
		(sum, plan) => sum + plan["Shared Hit Blocks"] + plan["Shared Read Blocks"],
		0,
	);

test("Clients list runs in one statement without heavy board subqueries and preserves status, deals, last_deal_at, tiles, and partner scope", async (t) => {
	const [joeRun, dellMine, lastDealSort] = await Promise.all([
		readWithPlans(
			readerUrl,
			joe,
			(tx) => clients.readNextClientList(tx, "joe", baseQuery(), stamp),
			() => true,
		),
		readWithPlans(
			readerUrl,
			dell,
			(tx) =>
				clients.readNextClientList(
					tx,
					"dell",
					baseQuery({ scope: "mine" }),
					stamp,
				),
			() => true,
		),
		readWithPlans(
			readerUrl,
			joe,
			(tx) => {
				const { tiles: _, ...query } = baseQuery({ sort: "last_deal_desc" });
				return clients.readNextClientList(tx, "joe", query, stamp);
			},
			() => true,
		),
	]);

	assert.equal(joeRun.queries.length, 1);
	assert.equal(dellMine.queries.length, 1);
	assert.equal(lastDealSort.queries.length, 1);

	for (const run of [joeRun, dellMine, lastDealSort]) {
		const tables = scannedTables(run.plans);
		for (const forbidden of HEAVY_BOARD_TABLES) {
			assert.equal(
				tables.has(forbidden),
				false,
				`Clients list should not scan ${forbidden}`,
			);
		}
	}

	assert.ok("rows" in joeRun.result);
	const byId = new Map<
		string,
		{
			id: string;
			recorded_status: string;
			last_deal_at?: string | null;
			active_deals?: { id: string; name: string }[];
			owned_by_viewer: boolean | null;
		}
	>(joeRun.result.rows.map((row) => [row.id, row]));
	assert.equal(joeRun.result.total, 209);
	assert.equal(byId.get(activeLocal)?.recorded_status, "active_deal");
	assert.deepEqual(byId.get(activeLocal)?.active_deals, [
		{ id: activeLocal, name: "Example Local Open" },
	]);
	assert.equal(byId.get(activeLocal)?.owned_by_viewer, true);
	assert.equal(byId.get(activeNational)?.recorded_status, "active_deal");
	assert.deepEqual(byId.get(activeNational)?.active_deals, [
		{ id: activeNational, name: "Example National Unplaced" },
	]);
	assert.equal(byId.get(activeNational)?.owned_by_viewer, false);
	assert.equal(byId.get(pastClient)?.recorded_status, "past_client");
	assert.equal(byId.get(pastClient)?.last_deal_at, "2026-01-05");
	assert.deepEqual(byId.get(pastClient)?.active_deals, []);
	assert.equal(byId.get(deadClient)?.recorded_status, "roster");
	assert.equal(byId.get(deadClient)?.last_deal_at, "2026-01-06");
	assert.equal(byId.get(invoicedClient)?.recorded_status, "past_client");
	assert.deepEqual(byId.get(invoicedClient)?.active_deals, []);
	assert.equal(byId.get(parkedClient)?.recorded_status, "roster");
	assert.deepEqual(byId.get(parkedClient)?.active_deals, []);
	assert.equal(byId.get(importedOpenClient)?.recorded_status, "active_deal");
	assert.deepEqual(byId.get(importedOpenClient)?.active_deals, [
		{ id: importedOpenClient, name: "Example Imported Open" },
	]);
	assert.equal(byId.get(importedClosedClient)?.recorded_status, "past_client");
	assert.equal(byId.get(importedClosedClient)?.last_deal_at, "2026-01-07");
	assert.deepEqual(byId.get(importedClosedClient)?.active_deals, []);
	assert.equal(byId.get(importedLostNoDateClient)?.recorded_status, "roster");
	assert.deepEqual(byId.get(importedLostNoDateClient)?.active_deals, []);

	assert.ok("tiles" in joeRun.result && joeRun.result.tiles);
	assert.deepEqual(joeRun.result.tiles.all, {
		total: 209,
		open_deal: 203,
		past_client: 3,
		no_deal_yet: 3,
	});
	assert.deepEqual(joeRun.result.tiles.national_accounts, {
		accounts: 1,
		total: 1,
		open_deal: 1,
		past_client: 0,
		no_deal_yet: 0,
	});

	assert.ok("rows" in dellMine.result);
	assert.equal(dellMine.result.total, 104);
	assert.ok(
		dellMine.result.rows.every((row) => row.owned_by_viewer === true),
		"scope=mine returns only Dell's clients",
	);

	assert.ok("rows" in lastDealSort.result);
	assert.deepEqual(
		lastDealSort.result.rows.slice(0, 3).map((row) => row.id),
		[importedClosedClient, deadClient, pastClient],
	);

	t.diagnostic(
		JSON.stringify({
			listStatements: joeRun.queries.length,
			listBuffers: totalBuffers(joeRun.plans),
			lastDealSortBuffers: totalBuffers(lastDealSort.plans),
		}),
	);
});

test("Client drawer runs in one statement and touches only that client's deals", async (t) => {
	const drawer = await readWithPlans(
		readerUrl,
		joe,
		(tx) =>
			clients.readNextClient(
				tx,
				"joe",
				pastClient,
				"vendor-directory.v2",
				stamp,
			),
		() => true,
	);
	assert.equal(drawer.queries.length, 1);
	const tables = scannedTables(drawer.plans);
	for (const forbidden of [
		"change",
		"invoice_email",
		"next_step",
		"proposal",
	]) {
		assert.equal(
			tables.has(forbidden),
			false,
			`Client drawer should not scan ${forbidden}`,
		);
	}
	assert.ok(maxLoopsOver(drawer.plans, ["activity_about"]) <= 1);
	const [plan] = drawer.plans;
	assert.ok(plan);
	const nodes = [...planNodes(plan)];
	const dealPhaseLimits = nodes.filter(
		(node) =>
			node["Node Type"] === "Limit" &&
			[...planNodes(node)].some(
				(child) => child["Relation Name"] === "deal_phase_change",
			),
	);
	assert.ok(
		dealPhaseLimits.every((node) => node["Actual Loops"] <= 2),
		`Client drawer should inspect only that client's deals, got loops: ${dealPhaseLimits.map((n) => n["Actual Loops"]).join(",")}`,
	);
	assert.equal(drawer.result.record.id, pastClient);
	assert.equal(drawer.result.record.recorded_status, "past_client");
	assert.equal(
		(drawer.result.record as { last_deal_at?: string | null }).last_deal_at,
		"2026-01-05",
	);
	t.diagnostic(
		JSON.stringify({
			drawerStatements: drawer.queries.length,
			drawerBuffers: totalBuffers(drawer.plans),
		}),
	);
});

test("Clients list and drawer read refs, closed phases and last deal dates once, not once per client", async () => {
	const list = (query: clients.ClientQuery) =>
		readWithPlans(
			readerUrl,
			joe,
			(tx) => clients.readNextClientList(tx, "joe", query, stamp),
			() => true,
		);
	const [byName, byLastDeal, drawer] = await Promise.all([
		list(baseQuery()),
		list(baseQuery({ sort: "last_deal_desc", page: 2 })),
		readWithPlans(
			readerUrl,
			joe,
			(tx) =>
				clients.readNextClient(
					tx,
					"joe",
					pastClient,
					"vendor-directory.v2",
					stamp,
				),
			() => true,
		),
	]);
	const perClient = ["outside_id", "deal_phase_change"];
	assert.equal(maxLoopsOver(byName.plans, perClient), 1);
	assert.equal(maxLoopsOver(byLastDeal.plans, perClient), 1);
	assert.equal(maxLoopsOver(drawer.plans, [...perClient, "deal"]), 1);

	assert.ok("rows" in byName.result && "rows" in byLastDeal.result);
	const refs = new Map(byName.result.rows.map((row) => [row.id, row.ref]));
	assert.equal(refs.get(pastClient), "C-101");
	assert.equal(
		refs.get(deadClient),
		deadClient,
		"an ambiguous ref is not shown",
	);
	assert.equal(refs.get(activeLocal), activeLocal);
	assert.deepEqual(
		byLastDeal.result.rows.map(
			(row) => "last_deal_at" in row && row.last_deal_at,
		),
		Array(clients.PAGE_SIZE).fill(null),
	);
	assert.equal(drawer.result.record.ref, "C-101");
});
