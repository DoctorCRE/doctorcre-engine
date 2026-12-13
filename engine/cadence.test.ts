import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, save } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const get = (query: string, job = "cadence") =>
	save({ job }, `cadence?${query}`, {}, "GET");

before(async () => {
	await setup();
	await db
		.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into role (slug,label) values ('client','Client'), ('lead','Lead'), ('vendor','Vendor');
		insert into stage (role,slug,label) values ('lead','new','New'), ('lead','archived','Archived');
		insert into job values ('cadence', 'Example cadence');
		insert into party (id, kind, name) values
		('${id(1)}', 'person', 'Alex Example'), ('${id(2)}', 'company', 'Example Clinic'),
		('${id(3)}', 'person', 'Example Lead'), ('${id(4)}', 'company', 'Example Vendor'),
		('${id(5)}', 'company', 'Example Paused Clinic'), ('${id(6)}', 'company', 'Example Converted Clinic'),
		('${id(7)}', 'person', 'Example Held Lead'), ('${id(8)}', 'person', 'Example Archived Lead');
		insert into how_found (slug, label) values ('referral', 'Referral');
		update party set how_found = 'referral' where id in ('${id(2)}', '${id(3)}', '${id(5)}', '${id(6)}', '${id(7)}', '${id(8)}');
		insert into app_user (id, slug) values ('${id(1)}', 'alex');
		insert into party_role (party_id, role) values
		('${id(2)}', 'client'), ('${id(5)}', 'client'), ('${id(6)}', 'client'), ('${id(6)}', 'vendor');
		insert into party_role (party_id, role, owner_user_id) values ('${id(4)}', 'vendor', '${id(1)}');
		insert into party_role (party_id, role, stage, owner_user_id, estimated_lease_on, lease_estimate_source) values
		('${id(2)}', 'lead', 'new', null, '2027-06-01', 'Example lease estimate'),
		('${id(3)}', 'lead', 'new', '${id(1)}', '2027-06-01', 'Example lease estimate'),
		('${id(6)}', 'lead', 'new', '${id(1)}', '2027-06-01', 'Example lease estimate'),
		('${id(7)}', 'lead', 'new', '${id(1)}', '2027-06-01', 'Example lease estimate');
		insert into do_not_contact (party_id, reason) values ('${id(7)}', 'Example request');
		insert into client (party_id, status, owner_user_id) values
		('${id(2)}', 'cold', '${id(1)}'), ('${id(5)}', 'paused', null), ('${id(6)}', 'engaged', '${id(1)}');
		insert into deal (id, name, owner_user_id) values
		('${id(10)}', 'Example Deal', '${id(1)}'), ('${id(11)}', 'Example Second Deal', '${id(1)}');
		insert into deal_party (deal_id, party_id, role) values
		('${id(10)}', '${id(2)}', 'client'), ('${id(11)}', '${id(6)}', 'client');
		insert into property (id, address) values ('${id(12)}', 'Example Property');
		insert into outside_id (source, value, party_id) values
		('old_system', '${id(102)}', '${id(2)}'), ('old_system', '${id(103)}', '${id(2)}'),
		('old_system', '${id(104)}', '${id(3)}'),
		('old_system_ref', 'C-EX-1', '${id(2)}'), ('old_system_ref', 'L-EX-1', '${id(2)}'),
		('old_system_ref', 'P-EX-1', '${id(3)}'), ('old_system_ref', 'V-EX-1', '${id(4)}');
		insert into next_step (id, what, deal_id, party_id, property_id, owner_party_id, hold_until, resolution, done_at) values
		('${id(20)}', 'Example held step', null, '${id(2)}', null, '${id(1)}', '2099-01-01', null, null),
		('${id(21)}', 'Example deal step', '${id(10)}', null, null, null, null, null, null),
		('${id(22)}', 'Example completed step', null, '${id(6)}', null, '${id(1)}', null, 'done', '2026-01-02T12:00:00Z'),
		('${id(23)}', 'Example undated completion', null, '${id(2)}', null, null, null, 'done', null),
		('${id(24)}', 'Example expired step', null, '${id(2)}', null, null, null, 'expired', null),
		('${id(25)}', 'Example property step', null, null, '${id(12)}', null, null, null, null),
		('${id(26)}', 'Example manual step', null, '${id(7)}', null, '${id(1)}', null, null, null);
		commit;
		begin; select set_config('engine.job', 'old_system', true);
		alter table party_role disable trigger lead_stage_needs_evidence;
		insert into party_role (party_id, role, stage, owner_user_id) values ('${id(8)}', 'lead', 'archived', '${id(1)}');
		commit;
		alter table party_role enable trigger lead_stage_needs_evidence;`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});
});
after(cleanup);

async function items(query: string) {
	const [status, body] = await get(query);
	assert.equal(status, 200);
	return body;
}

test("a stored cold client with an open deal answers cold", async () => {
	const { items: clients } = await items("collection=clients&limit=1");
	assert.deepEqual(clients, [
		{
			id: id(2),
			name: "Example Clinic",
			ref: "C-EX-1",
			client_status: "cold",
			owner: "alex",
			owner_party_id: id(1),
			old_ids: [{ value: id(102) }, { value: id(103) }],
		},
	]);
});

test("prospect cadence leaves out converted clients, held and archived leads", async () => {
	const first = await items("collection=clients&limit=1");
	assert.equal(first.next_cursor, id(2));
	assert.deepEqual(
		await items(`collection=clients&after=${first.next_cursor}`),
		{
			items: [
				{
					id: id(5),
					name: "Example Paused Clinic",
					ref: null,
					client_status: "paused",
					owner: null,
					owner_party_id: null,
					old_ids: [],
				},
				{
					id: id(6),
					name: "Example Converted Clinic",
					ref: null,
					client_status: "active_deal",
					owner: "alex",
					owner_party_id: id(1),
					old_ids: [],
				},
			],
			next_cursor: null,
		},
	);
	assert.deepEqual(await items("collection=leads"), {
		items: [
			{
				id: id(3),
				name: "Example Lead",
				ref: null,
				client_status: null,
				owner: "alex",
				owner_party_id: id(1),
				old_ids: [{ value: id(104) }],
				estimated_lease_on: "2027-06-01",
			},
		],
		next_cursor: null,
	});
});

test("vendor cadence answers the relationship partner and leaves an unassigned vendor unassigned", async () => {
	assert.deepEqual(await items("collection=vendors"), {
		items: [
			{
				id: id(4),
				name: "Example Vendor",
				ref: "V-EX-1",
				client_status: null,
				owner: "alex",
				owner_party_id: id(1),
				old_ids: [],
			},
			{
				id: id(6),
				name: "Example Converted Clinic",
				ref: null,
				client_status: null,
				owner: null,
				owner_party_id: null,
				old_ids: [],
			},
		],
		next_cursor: null,
	});
});

test("only party steps are returned, with holds and completion dates preserved", async () => {
	assert.deepEqual(await items("collection=next_steps&status=open"), {
		items: [
			{ id: id(20), party_id: id(2), owner_party_id: id(1) },
			{ id: id(26), party_id: id(7), owner_party_id: id(1) },
		],
		next_cursor: null,
	});
	assert.deepEqual(await items("collection=next_steps&status=done&limit=1"), {
		items: [
			{
				id: id(22),
				party_id: id(6),
				owner_party_id: id(1),
				description: "Example completed step",
				done_at: "2026-01-02 12:00:00+00",
			},
		],
		next_cursor: id(22),
	});
	assert.deepEqual(
		await items(`collection=next_steps&status=done&after=${id(22)}`),
		{
			items: [
				{
					id: id(23),
					party_id: id(2),
					owner_party_id: null,
					description: "Example undated completion",
					done_at: null,
				},
			],
			next_cursor: null,
		},
	);
});

test("a parked or service relationship stays eligible for prospect cadence", async () => {
	await db
		.query(`
		begin;
		select set_config('engine.user_id', '${id(1)}', true);
		insert into deal (id, name, owner_user_id, parking_reason)
		values ('${id(29)}', 'Example Parked Lead Deal', '${id(1)}', 'other');
		insert into party_role (party_id, role) values ('${id(3)}', 'client');
		insert into deal_party (deal_id, party_id, role) values
			('${id(10)}', '${id(3)}', 'vendor'), ('${id(29)}', '${id(3)}', 'client');
		commit;
	`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});
	const { items: parked } = await items("collection=leads");
	assert.ok(Array.isArray(parked));
	assert.ok(parked.some((row: { id: string }) => row.id === id(3)));
	await db.query(`
		begin; select set_config('engine.user_id', '${id(1)}', true);
		update deal set parking_reason = null where id = '${id(29)}';
		commit;
	`);
	const { items: represented } = await items("collection=leads");
	assert.ok(Array.isArray(represented));
	assert.ok(represented.every((row: { id: string }) => row.id !== id(3)));
	const { items: obligations } = await items(
		"collection=next_steps&status=open",
	);
	assert.ok(Array.isArray(obligations));
	assert.ok(obligations.some((row: { id: string }) => row.id === id(26)));
});

test("cadence refuses invalid requests, deal reads and other or unregistered jobs", async () => {
	for (const query of [
		"",
		"collection=unknown",
		"collection=deals",
		"collection=clients&after=no",
		"collection=clients&limit=0",
		"collection=clients&limit=501",
		"collection=clients&limit=1.5",
		"collection=next_steps",
		"collection=next_steps&status=expired",
		"collection=clients&status=open",
	])
		assert.equal((await get(query))[0], 400);
	assert.equal((await get("collection=clients", "agent"))[0], 403);
	await db.query("delete from job where slug = 'cadence'");
	try {
		assert.equal((await get("collection=clients"))[0], 403);
	} finally {
		await db.query("insert into job values ('cadence', 'Example cadence')");
	}
});

test("cadence status follows canonical deal state and keeps a stored cold or paused status", async () => {
	const clinics = [
		{
			id: id(40),
			name: "Example Parked Only Clinic",
			stored: "roster",
			shown: "roster",
		},
		{
			id: id(41),
			name: "Example Parked And Open Clinic",
			stored: "roster",
			shown: "active_deal",
		},
		{
			id: id(42),
			name: "Example Imported Won Clinic",
			stored: "roster",
			shown: "past_client",
		},
		{
			id: id(43),
			name: "Example Lost Clinic",
			stored: "engaged",
			shown: "engaged",
		},
		{
			id: id(44),
			name: "Example Cold Open Clinic",
			stored: "cold",
			shown: "cold",
		},
		{
			id: id(45),
			name: "Example Paused Won Clinic",
			stored: "paused",
			shown: "paused",
		},
	];
	const [parkedOnly, parkedAndOpen, importedWon, lostOnly, cold, paused] =
		clinics.map(({ id }) => id);
	const values = (row: (clinic: (typeof clinics)[number]) => string) =>
		clinics.map((clinic) => `(${row(clinic)})`).join(", ");
	await db
		.query(`begin; select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '${id(1)}', true);
		insert into phase (slug, label) values ('negotiation', 'Negotiating'), ('legal', 'Legal'), ('invoiced', 'Invoiced'), ('dead', 'Dead');
		insert into party (id, kind, name, how_found) values ${values((c) => `'${c.id}', 'company', '${c.name}', 'referral'`)};
		insert into party_role (party_id, role) values ${values((c) => `'${c.id}', 'client'`)};
		insert into client (party_id, status) values ${values((c) => `'${c.id}', '${c.stored}'`)};
		insert into deal (id, name, owner_user_id, parking_reason) values
		('${id(50)}', 'Example Parked Deal', '${id(1)}', 'other'),
		('${id(51)}', 'Example Second Parked Deal', '${id(1)}', 'other'),
		('${id(52)}', 'Example Working Deal', '${id(1)}', null),
		('${id(53)}', 'Example Imported Won Deal', '${id(1)}', null),
		('${id(54)}', 'Example Lost Deal', '${id(1)}', null),
		('${id(55)}', 'Example Cold Client Deal', '${id(1)}', null),
		('${id(56)}', 'Example Invoiced Deal', '${id(1)}', null);
		insert into deal_party (deal_id, party_id, role) values
		('${id(50)}', '${parkedOnly}', 'client'), ('${id(51)}', '${parkedAndOpen}', 'client'),
		('${id(52)}', '${parkedAndOpen}', 'client'), ('${id(53)}', '${importedWon}', 'client'),
		('${id(54)}', '${lostOnly}', 'client'), ('${id(55)}', '${cold}', 'client'),
		('${id(56)}', '${paused}', 'client');
		insert into deal_phase_change values
		('${id(50)}', '2026-03-01', 'negotiation', null), ('${id(51)}', '2026-03-01', 'negotiation', null),
		('${id(52)}', '2026-03-01', 'legal', null), ('${id(53)}', '2026-03-02', 'legal', null),
		('${id(54)}', '2026-03-01', 'dead', 'Example fell through'), ('${id(55)}', '2026-03-01', 'legal', null),
		('${id(56)}', '2026-03-01', 'invoiced', null);
		insert into imported_deal_board (deal_id, phase, outcome, closed_on, phase_at)
		values ('${id(53)}', 'invoiced', 'won', '2026-03-01', '2026-03-02');
		commit`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});
	assert.deepEqual(await items(`collection=clients&after=${id(6)}`), {
		items: clinics.map((clinic) => ({
			id: clinic.id,
			name: clinic.name,
			ref: null,
			client_status: clinic.shown,
			owner: null,
			owner_party_id: null,
			old_ids: [],
		})),
		next_cursor: null,
	});
});
