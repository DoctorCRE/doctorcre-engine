import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql, type Transaction } from "kysely";
import type { DB } from "../next-database.d.ts";
import { connect } from "../reader.ts";
import { copyTest } from "../test-copy.ts";
import { readOwner, readReaders } from "./readers.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const JOE = id(1);
const DELL = id(2);
const DEAL = id(3);
const CLIENT = id(4);
const LENDER = id(5);
const BANKER = id(6);
const BUILDER_A = id(7);
const BUILDER_B = id(8);
const DESIGNER = id(9);
const LAWYER = id(10);
const LAWYER_TWIN = id(11);
const HELD = id(12);
const TEAM = id(13);
const TEAM_A = id(14);
const TEAM_B = id(15);
const LANDLORD = id(16);
const GONE = id(17);
const SPOUSE = id(18);

const fresh = copyTest();
let db: ReturnType<typeof connect<DB>>;

before(async () => {
	await fresh.setup();
	db = connect<DB>(fresh.connectionString);
	await fresh.db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug, label) values ('client', 'Client'), ('client_contact', 'Client contact'),
			('lender', 'Lender'), ('contractor', 'Contractor'), ('architect', 'Architect'),
			('attorney', 'Attorney'), ('landlord', 'Landlord'), ('title', 'Title') on conflict do nothing;
		insert into phase (slug, label) values ('research', 'Research') on conflict do nothing;
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into party (id, kind, name) values ('${JOE}', 'person', 'Jordan Example'),
			('${DELL}', 'person', 'Riley Example'), ('${LENDER}', 'company', 'Example Lending'),
			('${BANKER}', 'person', 'Morgan Example'), ('${BUILDER_A}', 'person', 'Avery Example'),
			('${BUILDER_B}', 'person', 'Blake Example'), ('${DESIGNER}', 'person', 'Drew Example'),
			('${LAWYER}', 'person', 'Lee Example'), ('${LAWYER_TWIN}', 'person', 'Lane Example'),
			('${HELD}', 'person', 'Harper Example'), ('${TEAM}', 'company', 'Example Builders'),
			('${TEAM_A}', 'person', 'Taylor Example'), ('${TEAM_B}', 'person', 'Toby Example'),
			('${LANDLORD}', 'person', 'Logan Example'), ('${GONE}', 'person', 'Gale Example'),
			('${SPOUSE}', 'person', 'Sam Example');
		insert into party (id, kind, name, how_found) values ('${CLIENT}', 'person', 'Casey Example', 'referral');
		insert into app_user (id, slug, is_account_partner) values ('${JOE}', 'joe', true), ('${DELL}', 'dell', true);
		insert into party_role (party_id, role) values ('${CLIENT}', 'client');
		insert into client (party_id) values ('${CLIENT}');
		insert into party_email (party_id, address, label, is_primary) values
			('${JOE}', 'jordan@example.test', 'work', true), ('${DELL}', 'riley@example.test', 'work', true),
			('${CLIENT}', 'casey@example.test', 'work', true), ('${BANKER}', 'morgan@example.test', 'work', true),
			('${BUILDER_A}', 'avery@example.test', 'work', true), ('${BUILDER_B}', 'blake@example.test', 'work', true),
			('${DESIGNER}', 'drew@example.test', 'work', true), ('${LAWYER}', 'office@example.test', 'work', true),
			('${LAWYER_TWIN}', 'office@example.test', 'work', true), ('${HELD}', 'harper@example.test', 'work', true),
			('${TEAM_A}', 'taylor@example.test', 'work', true), ('${TEAM_B}', 'toby@example.test', 'work', true),
			('${LANDLORD}', 'logan@example.test', 'work', true), ('${GONE}', 'gale@example.test', 'work', true),
			('${SPOUSE}', 'sam@example.test', 'work', false), ('${SPOUSE}', 'sam.home@example.test', 'personal', false);
		insert into party_company (person_id, company_id) values ('${BANKER}', '${LENDER}'),
			('${TEAM_A}', '${TEAM}'), ('${TEAM_B}', '${TEAM}');
		insert into do_not_contact (party_id, reason) values ('${HELD}', 'Asked not to be contacted');
		insert into deal (id, name, owner_user_id) values ('${DEAL}', 'Example Clinic', '${JOE}');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${DEAL}', '2026-11-01', 'research');
		insert into deal_party (deal_id, party_id, role) values ('${DEAL}', '${CLIENT}', 'client'),
			('${DEAL}', '${LENDER}', 'lender'), ('${DEAL}', '${BUILDER_A}', 'contractor'),
			('${DEAL}', '${BUILDER_B}', 'contractor'), ('${DEAL}', '${DESIGNER}', 'architect'),
			('${DEAL}', '${DESIGNER}', 'title'), ('${DEAL}', '${LAWYER}', 'attorney'),
			('${DEAL}', '${HELD}', 'attorney'), ('${DEAL}', '${TEAM}', 'contractor'),
			('${DEAL}', '${LANDLORD}', 'landlord'), ('${DEAL}', '${GONE}', 'contractor'),
			('${DEAL}', '${SPOUSE}', 'client_contact');
		commit`);
});
after(async () => {
	await db.destroy();
	await fresh.cleanup();
});

const rollback = new Error("rollback");
async function asPartner(
	user: string,
	run: (tx: Transaction<DB>) => Promise<void>,
	setup = "",
) {
	await db
		.transaction()
		.execute(async (tx) => {
			await sql
				.raw(
					`set local search_path = next, pg_temp; set local TimeZone = 'UTC';
					set local engine.job = 'old_system'; ${setup};
					set local role engine; select set_config('engine.user_id', '${user}', true),
						set_config('engine.job', '', true)`,
				)
				.execute(tx);
			await run(tx);
			throw rollback;
		})
		.catch((error: unknown) => {
			if (error !== rollback) throw error;
		});
}

test("each client and vendor relationship gets one named reader or a reason", () =>
	asPartner(
		JOE,
		async (tx) => {
			const { readers, refused, memberships } = await readReaders(
				tx,
				JOE,
				DEAL,
			);
			assert.deepEqual(
				readers.map(
					({ audience, role, party_id, contact_id, address, cc }) => ({
						audience,
						role,
						party_id,
						contact_id,
						address,
						cc,
					}),
				),
				[
					[CLIENT, CLIENT, "client", "client", "casey@example.test"],
					[LENDER, BANKER, "vendor", "lender", "morgan@example.test"],
					[BUILDER_A, BUILDER_A, "vendor", "contractor", "avery@example.test"],
					[BUILDER_B, BUILDER_B, "vendor", "contractor", "blake@example.test"],
				]
					.map(([party_id, contact_id, audience, role, address]) => ({
						audience,
						role,
						party_id,
						contact_id,
						address,
						cc: "riley@example.test",
					}))
					.sort((a, b) => (a.party_id ?? "").localeCompare(b.party_id ?? "")),
			);
			const reasons = Object.fromEntries(
				refused.map(({ party_id, role, reason }) => [
					`${party_id} ${role}`,
					reason,
				]),
			);
			assert.deepEqual(reasons, {
				[`${DESIGNER} architect`]: "mixed_role",
				[`${DESIGNER} title`]: "mixed_role",
				[`${LAWYER} attorney`]: "shared_address",
				[`${HELD} attorney`]: "held",
				[`${TEAM} contractor`]: "ambiguous",
				[`${SPOUSE} client_contact`]: "ambiguous",
			});
			assert.equal(
				memberships.some(({ role }) => role === "landlord"),
				true,
				"a counterparty is a membership, never a reader",
			);
		},
		`delete from deal_party where party_id = '${GONE}'`,
	));

test("without the other partner's CC no copy has a reader", () =>
	asPartner(
		JOE,
		async (tx) => {
			const { readers, refused } = await readReaders(tx, JOE, DEAL);
			assert.deepEqual(readers, []);
			assert.ok(
				refused.some(
					({ party_id, reason }) => party_id === CLIENT && reason === "no_cc",
				),
			);
		},
		`delete from party_email where party_id = '${DELL}'`,
	));

test("a removed relationship has no reader", () =>
	asPartner(JOE, async (tx) => {
		const before = await readReaders(tx, JOE, DEAL);
		assert.ok(before.readers.some(({ party_id }) => party_id === GONE));
		await sql
			.raw(`reset role; set local engine.job = 'old_system';
				delete from deal_party where party_id = '${GONE}';
				set local role engine; set local engine.job = ''`)
			.execute(tx);
		const later = await readReaders(tx, JOE, DEAL);
		assert.equal(
			later.readers.some(({ party_id }) => party_id === GONE),
			false,
		);
		assert.equal(
			later.memberships.some(({ party_id }) => party_id === GONE),
			false,
		);
	}));

test("only an account partner owns the preparation", () =>
	asPartner(JOE, async (tx) => {
		assert.equal(await readOwner(tx, DEAL), JOE);
	}).then(() =>
		asPartner(
			JOE,
			async (tx) => {
				assert.equal(await readOwner(tx, DEAL), null);
			},
			`update app_user set is_account_partner = false where id = '${JOE}'`,
		),
	));
