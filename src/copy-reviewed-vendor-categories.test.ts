import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import type pg from "pg";
import { copyTest, readSchema } from "./test-copy.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [actor, firstParty, secondParty, firstVendor, secondVendor, alias] = [
	id(1),
	id(2),
	id(3),
	id(4),
	id(5),
	id(6),
];

const copy = await readSchema("copy-reviewed-vendor-categories.sql");

async function vendorFixture(t: TestContext) {
	const { db, setup, cleanup } = copyTest();
	t.after(cleanup);
	await setup();
	await db.query(`
		select set_config('engine.job', 'old_system', true);
		insert into public.actor (id, slug, kind, display_name)
		values ('${actor}', 'example-system', 'system', 'Example system');
		insert into public.contact_state (slug, label, contactable, sort)
		values ('active', 'Active', true, 1);
		insert into public.vendor_disposition (slug, label, workable, sort)
		values ('active', 'Active', true, 1);
		insert into public.party (id, kind, name, created_by, updated_by) values
			('${firstParty}', 'org', 'Example Builder', '${actor}', '${actor}'),
			('${secondParty}', 'org', 'Example Supplier', '${actor}', '${actor}');
		insert into public.vendor (id, party_id, category, created_by, updated_by) values
			('${firstVendor}', '${firstParty}', 'Example free text', '${actor}', '${actor}'),
			('${secondVendor}', '${secondParty}', 'Example free text', '${actor}', '${actor}'),
			('${alias}', '${firstParty}', 'Example alias', '${actor}', '${actor}');
		insert into party (id, kind, name) values
			('${firstParty}', 'company', 'Example Builder'),
			('${secondParty}', 'company', 'Example Supplier');
		insert into role (slug, label, category_of) values
			('vendor', 'Vendor', null), ('contractor', 'Contractor', 'vendor'),
			('supply', 'Supply', 'vendor'), ('other_role', 'Other', null);
		insert into party_role (party_id, role, relationship_level, offers) values
			('${firstParty}', 'vendor', 2, 'Example offer'),
			('${secondParty}', 'vendor', 3, null);
		insert into party_role (party_id, role) values ('${firstParty}', 'supply');
		insert into outside_id (source, value, party_id) values
			('old_system', '${firstParty}', '${firstParty}'),
			('old_system', '${secondParty}', '${secondParty}'),
			('old_system', '${firstVendor}', '${firstParty}'),
			('old_system', '${secondVendor}', '${secondParty}'),
			('old_system', '${alias}', '${firstParty}');
	`);
	return db;
}

async function apply(
	db: pg.Client,
	reviewed: ReadonlyArray<readonly [oldId: string, category: string]>,
) {
	await db.query("begin");
	try {
		await db.query(`create temp table copy_reviewed_vendor_category (
			old_id uuid primary key, category text not null
		) on commit drop`);
		for (const row of reviewed) {
			await db.query(
				"insert into copy_reviewed_vendor_category values ($1, $2)",
				[...row],
			);
		}
		await db.query(copy);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
}

const roles = async (db: pg.Client) =>
	(await db.query("select * from party_role order by party_id, role")).rows;

const history = async (db: pg.Client) =>
	(await db.query("select * from change order by id")).rows;

test("reviewed categories add their own role and history once", async (t) => {
	const db = await vendorFixture(t);
	const rolesBefore = await roles(db);
	const historyBefore = await history(db);
	const reviewed = [[firstVendor, "contractor"]] satisfies Parameters<
		typeof apply
	>[1];

	await apply(db, reviewed);
	assert.deepEqual(
		(await roles(db)).filter((row) => row.role !== "contractor"),
		rolesBefore,
	);
	assert.deepEqual(
		(
			await db.query(`select party_id, role, changed_by_job
			from party_role where role = 'contractor'`)
		).rows,
		[
			{
				party_id: firstParty,
				role: "contractor",
				changed_by_job: "old_system",
			},
		],
	);
	const historyAfter = await history(db);
	assert.deepEqual(historyAfter.slice(0, historyBefore.length), historyBefore);
	assert.equal(historyAfter.length, historyBefore.length + 1);
	assert.partialDeepStrictEqual(historyAfter.at(-1), {
		table_name: "party_role",
		record: { party_id: firstParty, role: "contractor" },
		action: "insert",
	});

	const rolesAfter = await roles(db);
	await apply(db, reviewed);
	assert.deepEqual(await roles(db), rolesAfter);
	assert.deepEqual(await history(db), historyAfter);
});

for (const [problem, oldId, category, refusal] of [
	["an unknown category", secondVendor, "unknown", /Unknown vendor category/],
	[
		"a non-category role",
		secondVendor,
		"other_role",
		/Unknown vendor category/,
	],
	["a missing vendor", id(9), "supply", /Missing copied vendor/],
	[
		"two IDs for the same vendor",
		alias,
		"supply",
		/More than one reviewed vendor resolves/,
	],
] satisfies ReadonlyArray<readonly [string, string, string, RegExp]>) {
	test(`the batch stops whole for ${problem}`, async (t) => {
		const db = await vendorFixture(t);
		const rolesBefore = await roles(db);
		const historyBefore = await history(db);

		await assert.rejects(
			apply(db, [
				[firstVendor, "contractor"],
				[oldId, category],
			]),
			refusal,
		);

		assert.deepEqual(await roles(db), rolesBefore);
		assert.deepEqual(await history(db), historyBefore);
	});
}
