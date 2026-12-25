import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { VendorRelationships } from "../../shared/relationships.ts";
import type { VendorWarmPaths } from "../../shared/warm-paths.ts";
import { nextPartnerRead } from "../next-connection.ts";
import { projectNetwork } from "../relationships/network.ts";
import { readSharedNextNetwork } from "../relationships/next-network.ts";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, request, readerUrl } = doorTest();
const [
	joe,
	vendor,
	avoid,
	held,
	employer,
	inherited,
	offer,
	coworker,
	client,
	deal,
	directory,
	territory,
	sharedDeal,
	contact,
] = [
	randomUUID(),
	randomUUID(),
	randomUUID(),
	randomUUID(),
	randomUUID(),
	randomUUID(),
	randomUUID(),
	randomUUID(),
	randomUUID(),
	randomUUID(),
	randomUUID(),
	randomUUID(),
	randomUUID(),
	randomUUID(),
];
const vendors = [vendor, avoid, held, inherited, coworker];
const parties = [
	[joe, "person", "Example Partner"],
	[vendor, "company", "Example Surveying"],
	[avoid, "company", "Example Avoid"],
	[held, "company", "Example Held"],
	[employer, "company", "Example Employer"],
	[inherited, "person", "Example Member"],
	[offer, "person", "Example Connector"],
	[coworker, "company", "Example Title"],
	[client, "company", "Example Client"],
];

before(async () => {
	await setup();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into phase values ('negotiation', 'Negotiation'), ('closed', 'Closed'), ('dead', 'Dead');
		insert into how_found values ('referral', 'Referral');
		insert into role values ('client', 'Client', null), ('vendor', 'Vendor', null),
			('survey', 'Surveyor', 'vendor');
		insert into party (id, kind, name) values
			${parties.map((row) => `('${row.join("','")}')`).join(",")};
		update party set how_found = 'referral' where id = '${client}';
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true);
		insert into party_role (party_id, role) values ${vendors.map((id) => `('${id}', 'vendor')`)},
			('${vendor}', 'survey'), ('${client}', 'client');
		insert into corporate_vendor (id, slug, name) values ('${directory}', 'example-directory', 'Example Directory');
		update party_role set disposition = 'avoid', disposition_reason = 'Example ruling'
			where party_id = '${avoid}';
		insert into do_not_contact (party_id, reason) values
			('${held}', 'Example hold'), ('${employer}', 'Example hold');
		insert into party_company (person_id, company_id) values ('${inherited}', '${employer}');
		insert into party_link (kind, party_id, other_party_id, started_on, note) values
			${[vendor, avoid, held, inherited].map((id) => `('can_introduce', '${offer}', '${id}', '2026-01-02', 'Unshared rent terms')`)},
			('knows', '${vendor}', '${coworker}', '2026-02-01', null),
			('can_introduce', '${inherited}', '${vendor}', '2026-02-02', 'Example disallowed route'),
			('can_introduce', '${offer}', '${coworker}', '2026-03-01', 'Example offer without coverage');
		insert into territory (id, name) values ('${territory}', 'Example Valley');
		insert into party_territory (party_id, territory_id) values ('${vendor}', '${territory}');
		insert into vendor_vertical (party_id, vertical) values ('${vendor}', 'Example Dental');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Unshared rent terms', '${joe}'),
			('${sharedDeal}', 'Example work', '${joe}');
		insert into deal_party (deal_id, party_id, role, created_at) values
			('${deal}', '${client}', 'client', '2026-03-01'), ('${deal}', '${coworker}', 'vendor', '2026-03-01'),
			('${sharedDeal}', '${coworker}', 'vendor', '2026-02-11');
		insert into deal_phase_change (deal_id, happened_at, phase)
			values ('${deal}', '2026-03-02 18:00Z', 'negotiation'),
			('${sharedDeal}', '2026-02-11 18:00Z', 'negotiation'), ('${sharedDeal}', '2026-02-12 18:00Z', 'closed');
		insert into activity (id, kind, happened_at, summary)
			values ('${contact}', 'call', '2026-02-20 18:00Z', 'Unshared rent terms');
		insert into activity_about (activity_id, party_id) values ('${contact}', '${coworker}');
		commit;`);
});
after(cleanup);

async function read<T>(path: string) {
	const response = await request({ user: "joe" }, path, { method: "GET" }, {});
	assert.equal(response.status, 200, await response.clone().text());
	return response.json<T>();
}

const vendorRead = (id: string) =>
	read<VendorRelationships & { warm_paths: VendorWarmPaths }>(
		`vendors/${id}/relationships`,
	);
const graphRead = async () =>
	projectNetwork(
		await nextPartnerRead(readerUrl, "joe", readSharedNextNetwork),
		new Date(),
	);

test("directory, proposed, introduced, selected and worked require distinct evidence", async () => {
	const detail = () => vendorRead(vendor);
	const directoryRead = await vendorRead(directory);
	assert.deepEqual(directoryRead.warm_paths, {
		status: "directory_only",
		routes: [],
		drafts: [],
		credits: [],
	});

	const proposed = await detail();
	assert.equal(proposed.warm_paths?.status, "proposed");
	assert.deepEqual(proposed.warm_paths.credits, []);
	const [offered, known] = proposed.warm_paths.routes;
	assert.ok(offered && known);
	assert.deepEqual(
		proposed.warm_paths.routes.map(({ id }) => id),
		[offer, coworker],
	);
	assert.match(offered.reason, /offered.*Example Valley.*Example Dental/i);
	assert.match(
		known.reason,
		/knows.*Last contact 2026-02-20.*Shared work recorded 2026-02-12/i,
	);
	assert.deepEqual(
		offered.drafts.map(({ kind }) => kind),
		["permission", "intro"],
	);
	assert.doesNotMatch(
		JSON.stringify(proposed.warm_paths),
		/Unshared rent terms/,
	);
	assert.equal(proposed.counts.we_sent_them, 0);
	const graph = await graphRead();
	assert.deepEqual(graph.referrals, []);
	assert.deepEqual(
		graph.suggestions.map(({ to }) => to),
		[`party:${vendor}`, `party:${coworker}`],
	);
	assert.match(
		graph.suggestions[0]?.reason ?? "",
		/offered.*Example Valley.*Example Dental/i,
	);
	assert.doesNotMatch(JSON.stringify(graph.suggestions), /Unshared rent terms/);
	assert.deepEqual(
		await detail(),
		proposed,
		"reading drafts records no referral",
	);

	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into introduction (vendor_id, made_by, introduced_by_user_id, introduced_party_id, introduced_on, deal_id, note)
		values ('${vendor}', 'team', '${joe}', '${client}', '2026-03-02', '${deal}', 'Unshared rent terms'),
			('${vendor}', 'team', '${joe}', '${client}', '2026-03-03', '${deal}', 'Unshared rent terms');
		commit;`);
	const introduced = (await detail()).warm_paths;
	assert.equal(introduced.status, "introduced");
	assert.deepEqual(introduced.routes, []);
	assert.deepEqual(introduced.credits, []);
	assert.deepEqual(
		introduced.drafts.map(({ kind }) => kind),
		["thank_you", "follow_up"],
	);

	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into deal_party (deal_id, party_id, role)
			values ('${deal}', '${vendor}', 'survey'), ('${deal}', '${vendor}', 'vendor');
		commit;`);
	assert.equal((await detail()).warm_paths.status, "selected");

	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into deal_phase_change (deal_id, happened_at, phase)
			values ('${deal}', '2026-03-04 18:00Z', 'closed');
		commit;`);
	const worked = (await detail()).warm_paths;
	assert.equal(worked.status, "worked");
	assert.deepEqual(worked.credits, [{ maker: "Joe", outcomes: 1 }]);
	assert.doesNotMatch(
		JSON.stringify(worked),
		/Unshared rent terms|Example Client/,
	);
	assert.deepEqual((await detail()).warm_paths, worked);
});

test("a selected vendor on a closed-lost deal has no completed referral credit", async () => {
	const lostVendor = randomUUID();
	const lostDeal = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${lostVendor}', 'company', 'Example Appraisal');
		insert into party_role (party_id, role) values ('${lostVendor}', 'vendor');
		insert into deal (id, name, owner_user_id) values ('${lostDeal}', 'Example Lost Deal', '${joe}');
		insert into deal_party (deal_id, party_id, role) values
			('${lostDeal}', '${client}', 'client'), ('${lostDeal}', '${lostVendor}', 'vendor');
		insert into introduction (vendor_id, made_by, introduced_by_user_id, introduced_party_id, introduced_on, deal_id)
			values ('${lostVendor}', 'team', '${joe}', '${client}', '2026-03-02', '${lostDeal}');
		insert into deal_phase_change (deal_id, happened_at, phase, reason) values
			('${lostDeal}', '2026-03-01 18:00Z', 'negotiation', null),
			('${lostDeal}', '2026-03-04 18:00Z', 'dead', 'Example project canceled');
		commit;`);

	const { warm_paths } = await vendorRead(lostVendor);
	assert.equal(warm_paths.status, "selected");
	assert.deepEqual(warm_paths.credits, []);
});

test("Avoid, direct holds and inherited company holds exclude targets and connectors", async () => {
	for (const id of [avoid, held, inherited]) {
		const result = await vendorRead(id);
		assert.deepEqual(result.warm_paths?.routes, []);
		assert.deepEqual(result.warm_paths.drafts, []);
	}
	const graph = await graphRead();
	const blocked = new Set(
		[avoid, held, inherited].map((party) => `party:${party}`),
	);
	assert.ok(
		graph.suggestions.every(
			({ from, via, to }) =>
				![from, via, to].some((party) => party !== null && blocked.has(party)),
		),
	);
});
