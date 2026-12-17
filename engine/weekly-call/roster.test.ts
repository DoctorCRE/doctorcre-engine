import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import type { Transaction } from "kysely";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { stampNextSave } from "../next-save.ts";
import { readOpenDeals, readOpenDealsDay } from "../ontology/open-deals.ts";
import { copyTest } from "../test-copy.ts";
import { readRoster, refreshRoster } from "./roster.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const joe = id(1);
const dell = id(2);
const localClient = id(3);
const location = id(4);
const brand = id(5);
const research = id(11);
const pending = id(12);
const national = id(13);
const parked = id(14);
const ended = id(15);
const clientless = id(16);
const unplaced = id(17);
const call = id(20);

async function rosterFixture(t: TestContext) {
	const database = copyTest();
	t.after(database.cleanup);
	await database.setup();
	await database.db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into role values ('client', 'Client'), ('client_contact', 'Client contact'),
			('national_account', 'National account');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into phase (slug, label) values ('pending', 'Prospective Client'), ('research', 'Research'),
			('closed', 'Closed');
		insert into party (id, kind, name, how_found) values
			('${joe}', 'person', 'Example Partner One', null), ('${dell}', 'person', 'Example Partner Two', null),
			('${localClient}', 'company', 'Example Local Client', 'referral'),
			('${location}', 'company', 'Example National Location', 'referral'),
			('${brand}', 'company', 'Example National Brand', null);
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		set local engine.job = ''; set local engine.user_id = '${joe}';
		insert into party_role (party_id, role) values ('${localClient}', 'client'), ('${location}', 'client'),
			('${brand}', 'national_account');
		insert into client (party_id) values ('${localClient}'), ('${location}');
		insert into national_account (party_id) values ('${brand}');
		insert into client_brand (location_id, brand_id, started_on) values ('${location}', '${brand}', '2026-01-01');
		insert into deal (id, name, owner_user_id, created_at, parking_reason) values
			('${research}', 'Example Research', '${joe}', '2026-11-02', null),
			('${pending}', 'Example Pending', '${dell}', '2026-11-02', null),
			('${national}', 'Example National', '${dell}', '2026-11-02', null),
			('${parked}', 'Example Parked', '${joe}', '2026-11-02', 'client_paused'),
			('${ended}', 'Example Ended', '${dell}', '2026-11-02', null),
			('${clientless}', 'Example Clientless', '${joe}', '2026-11-02', null),
			('${unplaced}', 'Example Unplaced', '${joe}', '2026-11-02', null);
		insert into deal_party (deal_id, party_id, role)
			select id, case when id = '${national}' then '${location}'::uuid else '${localClient}'::uuid end,
				case when id = '${clientless}' then 'client_contact' else 'client' end
			from deal;
		alter table deal_phase_change disable trigger stamp_change;
		insert into deal_phase_change (deal_id, phase, happened_at, changed_at, changed_by_user_id)
			select id, case id when '${research}' then 'research' when '${ended}' then 'closed' else 'pending' end,
				created_at, created_at, '${joe}'
			from deal where id not in ('${national}', '${unplaced}');
		alter table deal_phase_change enable trigger stamp_change;
		insert into weekly_call (id, week_of, opened_by_user_id, started_at)
			values ('${call}', '2026-12-14', '${joe}', '2026-12-14T15:00Z');
		commit;
	`);
	const as = <T>(user: string, run: (tx: Transaction<DB>) => Promise<T>) =>
		nextTransaction(database.connectionString, "save", async (tx) => {
			await stampNextSave(tx, { user });
			return run(tx);
		});
	return { ...database, as };
}

test("the roster is every deal that counts on the local and national boards, for both owners", async (t) => {
	const { as } = await rosterFixture(t);
	const roster = await as("dell", readRoster);
	assert.deepEqual(roster, [
		{
			deal_id: national,
			name: "Example National",
			owner: "dell",
			phase: null,
			account_name: "Example National Brand",
			workspace: "national",
		},
		{
			deal_id: pending,
			name: "Example Pending",
			owner: "dell",
			phase: "pending",
			account_name: null,
			workspace: "local",
		},
		{
			deal_id: research,
			name: "Example Research",
			owner: "joe",
			phase: "research",
			account_name: null,
			workspace: "local",
		},
	]);
	const boards = await as("joe", async (tx) => {
		const day = await readOpenDealsDay(tx);
		const definition = { revision: 2, unit: "deals" } as const;
		const local = await readOpenDeals(
			tx,
			{ surface: "local_deals", owner: "all", shortcut: "all" },
			definition,
			day,
		);
		const accounts = await readOpenDeals(
			tx,
			{ surface: "national_accounts", account_client_id: null },
			definition,
			day,
		);
		return { local, accounts };
	});
	assert.equal(roster.length, boards.local.count + boards.accounts.count);
	assert.equal(boards.local.parked_count + boards.accounts.parked_count, 1);
	assert.deepEqual(await as("joe", (tx) => readRoster(tx, parked)), []);
});

test("refreshing the roster adds deals that now count and keeps those that left", async (t) => {
	const { as, db } = await rosterFixture(t);
	const covered = async () =>
		(
			await db.query<{ deal_id: string }>(
				`select deal_id from weekly_call_deal where call_id = '${call}' order by deal_id`,
			)
		).rows.map(({ deal_id }) => deal_id);
	await as("joe", (tx) => refreshRoster(tx, call));
	await as("dell", (tx) => refreshRoster(tx, call));
	assert.deepEqual(await covered(), [research, pending, national]);
	await as("joe", async (tx) => {
		await tx
			.updateTable("deal")
			.set({ parking_reason: "client_paused" })
			.where("id", "=", research)
			.execute();
		await tx
			.updateTable("deal")
			.set({ parking_reason: null })
			.where("id", "=", parked)
			.execute();
	});
	const roster = await as("joe", (tx) => refreshRoster(tx, call));
	assert.deepEqual(
		roster.map(({ deal_id }) => deal_id),
		[national, parked, pending],
	);
	assert.deepEqual(
		await covered(),
		[research, pending, national, parked].sort(),
	);
});
