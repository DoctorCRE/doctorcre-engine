import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { copyTest, readSchema } from "./test-copy.ts";

const { db, setup, cleanup } = copyTest();
const sam = "00000000-0000-4000-8000-000000002135";
const joe = "00000000-0000-4000-8000-000000002136";
const dell = "00000000-0000-4000-8000-000000002137";
const staff = "00000000-0000-4000-8000-000000002138";

before(setup);
after(cleanup);

async function inTransaction(run: () => Promise<void>) {
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${sam}', 'person', 'Example Sam'), ('${joe}', 'person', 'Example Joe'),
			('${dell}', 'person', 'Example Dell'), ('${staff}', 'person', 'Example Staff');
		set local engine.job = '';`);
	try {
		await run();
	} finally {
		await db.query("rollback");
	}
}

test("a third account partner can write and read private knowledge under Engine RLS", () =>
	inTransaction(async () => {
		await db.query(`
			insert into app_user (id, slug, is_account_partner) values
				('${joe}', 'joe', true), ('${dell}', 'dell', true), ('${sam}', 'sam', true);
			set local role engine;
			set local engine.user_id = '${sam}';
		`);
		const {
			rows: [created],
		} = await db.query<{ id: string }>(`
			insert into knowledge_item (kind, private_to_user_id)
			values ('lesson', '${sam}') returning id
		`);
		assert.ok(created);
		const query = "select private_to_user_id from knowledge_item where id = $1";
		assert.deepEqual((await db.query(query, [created.id])).rows, [
			{ private_to_user_id: sam },
		]);
		await db.query(`set local engine.user_id = '${dell}'`);
		assert.deepEqual((await db.query(query, [created.id])).rows, []);
	}));

test("a familiar slug defaults to non-partner and grants no partner access", () =>
	inTransaction(async () => {
		const { rows } = await db.query(`
			insert into app_user (id, slug) values ('${joe}', 'joe')
			returning is_account_partner
		`);
		assert.deepEqual(rows, [{ is_account_partner: false }]);
		await db.query("savepoint require_partner");
		await assert.rejects(
			db.query(
				`insert into doc_conversation (owner_user_id) values ('${joe}')`,
			),
			{
				code: "23503",
				constraint: "doc_conversation_owner_user_id_is_account_partner_fkey",
			},
		);
		await db.query(`
			rollback to savepoint require_partner;
			set local engine.job = 'old_system';
			insert into knowledge_item (kind) values ('lesson');
			set local engine.job = '';
			set local role engine;
			set local engine.user_id = '${joe}';
		`);
		assert.deepEqual(
			(await db.query("select id from knowledge_item")).rows,
			[],
		);
		await assert.rejects(
			db.query("insert into knowledge_item (kind) values ('lesson')"),
			{ code: "42501", message: /row-level security policy/ },
		);
	}));

test("Engine and its reader can read the flag but cannot grant partner access", () =>
	inTransaction(async () => {
		await db.query(
			`insert into app_user (id, slug) values ('${staff}', 'staff')`,
		);
		for (const role of ["engine", "engine_reader"]) {
			await db.query(`savepoint role_privileges; set local role ${role}`);
			const { rows } = await db.query(
				"select is_account_partner from app_user where id = $1",
				[staff],
			);
			assert.deepEqual(rows, [{ is_account_partner: false }]);
			await assert.rejects(
				db.query(
					"update app_user set is_account_partner = true where id = $1",
					[staff],
				),
				{ code: "42501", message: "permission denied for table app_user" },
			);
			await db.query(
				"rollback to savepoint role_privileges; release savepoint role_privileges",
			);
		}
	}));

test("the migration preserves legacy partner values and foreign keys across two applies", async () => {
	const template = process.env.TEST_SNAPSHOT;
	assert.ok(template, "Run npm run check");
	const {
		db: legacy,
		setup: setupLegacy,
		cleanup: cleanupLegacy,
	} = copyTest({ template });
	await setupLegacy();
	try {
		await legacy.query(`
			create schema next;
			create table app_user (
				id uuid primary key,
				slug text not null unique,
				is_account_partner boolean generated always as (slug in ('joe', 'dell')) stored,
				unique (id, is_account_partner)
			);
			create table partner_record (
				owner_id uuid not null,
				is_account_partner boolean generated always as (true) stored,
				foreign key (owner_id, is_account_partner) references app_user (id, is_account_partner)
			);
			insert into app_user (id, slug) values
				('${joe}', 'joe'), ('${dell}', 'dell'), ('${staff}', 'staff');
			insert into partner_record (owner_id) values ('${joe}'), ('${dell}');
		`);
		const migration = await readSchema("allow-additional-account-partners.sql");
		await legacy.query(migration);
		const {
			rows: [added],
		} = await legacy.query(`
			insert into app_user (id, slug, is_account_partner) values ('${sam}', 'sam', true)
			returning is_account_partner
		`);
		assert.deepEqual(added, { is_account_partner: true });
		await legacy.query(migration);
		assert.deepEqual(
			(
				await legacy.query(
					"select slug, is_account_partner from app_user order by slug",
				)
			).rows,
			[
				{ slug: "dell", is_account_partner: true },
				{ slug: "joe", is_account_partner: true },
				{ slug: "sam", is_account_partner: true },
				{ slug: "staff", is_account_partner: false },
			],
		);
		await legacy.query(
			`insert into partner_record (owner_id) values ('${sam}')`,
		);
		await assert.rejects(
			legacy.query(`insert into partner_record (owner_id) values ('${staff}')`),
			{ code: "23503" },
		);
		const { rows } = await legacy.query(`
			insert into app_user (id, slug) values (gen_random_uuid(), 'example-default')
			returning is_account_partner
		`);
		assert.deepEqual(rows, [{ is_account_partner: false }]);
		await assert.rejects(
			legacy.query(
				"update app_user set is_account_partner = null where slug = 'staff'",
			),
			{ code: "23502" },
		);
	} finally {
		await cleanupLegacy();
	}
});
