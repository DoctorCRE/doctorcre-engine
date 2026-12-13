import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, request } = doorTest();
const joe = randomUUID();
const clients = {
	pausedInvoiced: randomUUID(),
	coldImportedWin: randomUUID(),
	pausedOpen: randomUUID(),
	engagedInvoiced: randomUUID(),
	engagedOpen: randomUUID(),
};
const stored = {
	pausedInvoiced: "paused",
	coldImportedWin: "cold",
	pausedOpen: "paused",
	engagedInvoiced: "engaged",
	engagedOpen: "engaged",
};
const entries = Object.entries(clients);

before(async () => {
	await setup();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into phase values ('negotiation', 'Negotiation'), ('invoiced', 'Invoiced');
		insert into role values ('client', 'Client');
		insert into how_found values ('referral', 'Referral');
		insert into party (id, kind, name) values ('${joe}', 'person', 'Example Partner One'),
			${entries.map(([name, id]) => `('${id}', 'company', 'Example ${name}')`).join(", ")};
		update party set how_found = 'referral' where kind = 'company';
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true);
		insert into party_role (party_id, role) values ${entries.map(([, id]) => `('${id}', 'client')`).join(", ")};
		insert into client (party_id, owner_user_id, status) values
			${entries.map(([name, id]) => `('${id}', '${joe}', '${stored[name as keyof typeof stored]}')`).join(", ")};
		insert into deal (id, name, owner_user_id) values
			${entries.map(([name, id]) => `('${id}', 'Example ${name} deal', '${joe}')`).join(", ")};
		insert into deal_party (deal_id, party_id, role) values ${entries.map(([, id]) => `('${id}', '${id}', 'client')`).join(", ")};
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${clients.pausedInvoiced}', '2026-01-01', 'invoiced'),
			('${clients.coldImportedWin}', '2026-01-01', 'negotiation'),
			('${clients.pausedOpen}', '2026-01-01', 'negotiation'),
			('${clients.engagedInvoiced}', '2026-01-01', 'invoiced'),
			('${clients.engagedOpen}', '2026-01-01', 'negotiation');
		insert into imported_deal_board (deal_id, phase, outcome, closed_on, phase_at)
		values ('${clients.coldImportedWin}', 'invoiced', 'won', '2026-01-07', '2026-01-01');
		commit;`);
});
after(cleanup);

const get = async (path: string) => {
	const response = await request(
		{ user: "joe" },
		path,
		{ method: "GET" },
		{ DIRECTORY_READ_SCHEMA: "next" },
	);
	assert.equal(response.status, 200, await response.clone().text());
	return response.json();
};

const listed = async (status: string) =>
	((await get(`clients?status=${status}`)) as { rows: { id: string }[] }).rows
		.map(({ id }) => id)
		.sort();

test("a stored cold or paused status outranks open and closed-won deals in the Clients list filters", async () => {
	assert.deepEqual(
		await listed("paused"),
		[clients.pausedInvoiced, clients.pausedOpen].sort(),
	);
	assert.deepEqual(await listed("cold"), [clients.coldImportedWin]);
	assert.deepEqual(await listed("past_client"), [clients.engagedInvoiced]);
	assert.deepEqual(await listed("active_deal"), [clients.engagedOpen]);
});

test("the Client drawer shows a stored cold or paused status over its deals", async () => {
	for (const [name, id] of entries) {
		const { record } = (await get(`clients/${id}`)) as {
			record: { recorded_status: string };
		};
		const dealStatus = name.endsWith("Open") ? "active_deal" : "past_client";
		assert.equal(
			record.recorded_status,
			name.startsWith("engaged")
				? dealStatus
				: stored[name as keyof typeof stored],
			name,
		);
	}
});
