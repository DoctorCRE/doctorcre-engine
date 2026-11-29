import assert from "node:assert/strict";
import { test } from "node:test";
import { copyTest, readSchema } from "./test-copy.ts";

const partyId = (suffix: number) =>
	`00000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;

test("a party county must be a known five-digit Census code", async (t) => {
	const { db, setup, cleanup } = copyTest();
	await setup();
	t.after(cleanup);
	await db.query("set engine.job = 'old_system'");
	const insertParty = (code: string | null) =>
		db.query<{ county_fips: string | null }>(
			`insert into party (kind, name, county_fips) values ('person', 'Example Person', $1)
			returning county_fips`,
			[code],
		);
	assert.deepEqual((await insertParty(null)).rows, [{ county_fips: null }]);
	await assert.rejects(insertParty("1001"), { code: "23514" });
	await assert.rejects(insertParty("00000"), { code: "23503" });
});

test("an existing schema can load and keep the Census county reference", async (t) => {
	const { db, setup, cleanup } = copyTest();
	await setup();
	t.after(cleanup);
	await db.query("drop trigger clear_party_county_on_city_change on party");
	await db.query("drop function clear_party_county_on_city_change()");
	await db.query("alter table party drop column county_fips");
	await db.query("drop table if exists census_county");
	const migration = await readSchema("add-party-county.sql");
	const seed = await readSchema("seed-census-counties.sql");
	await db.query(migration);
	await db.query(seed);
	await db.query(migration);
	await db.query(seed);
	await db.query("set role engine_reader");
	assert.deepEqual(
		(
			await db.query(`select county_fips, name, state from census_county
				where county_fips = '01001'`)
		).rows,
		[{ county_fips: "01001", name: "Autauga County", state: "AL" }],
	);
	assert.deepEqual(
		(await db.query("select count(*)::int from census_county")).rows,
		[{ count: 3235 }],
	);
	await db.query("set role engine; set engine.job = 'old_system'");
	await assert.rejects(
		db.query(
			"insert into census_county values ('00000', 'Example County', 'AL')",
		),
		{ code: "42501" },
	);
	assert.deepEqual(
		(
			await db.query(`insert into party (kind, name, county_fips)
				values ('person', 'Example Person', '01001') returning county_fips`)
		).rows,
		[{ county_fips: "01001" }],
	);
	assert.deepEqual(
		(
			await db.query(
				"update party set city = 'Example Town' returning county_fips",
			)
		).rows,
		[{ county_fips: null }],
	);
});

test("a city change keeps only a different county supplied in the same update", async (t) => {
	const { db, setup, cleanup } = copyTest();
	await setup();
	t.after(cleanup);
	await db.query(await readSchema("seed-census-counties.sql"));
	await db.query(`set engine.job = 'old_system';
		insert into party (id, kind, name, city, county_fips)
		values ('${partyId(1)}', 'person', 'Example Person', 'Example Town', '01001');`);
	const changeCity = (city: string, county: string) =>
		db.query<{ county_fips: string | null }>(
			"update party set city = $1, county_fips = $2 where id = $3 returning county_fips",
			[city, county, partyId(1)],
		);
	assert.deepEqual((await changeCity("Other Town", "01003")).rows, [
		{ county_fips: "01003" },
	]);
	assert.deepEqual((await changeCity("Third Town", "01003")).rows, [
		{ county_fips: null },
	]);
	assert.deepEqual((await changeCity("Third Town", "01003")).rows, [
		{ county_fips: "01003" },
	]);
});

test("the county backfill fills only unchanged, mapped locations with an exact county and state", async (t) => {
	const { db, setup, cleanup } = copyTest();
	await setup();
	t.after(cleanup);
	await db.query(await readSchema("seed-census-counties.sql"));
	await db.query(`begin; set local engine.job = 'old_system';
		insert into public.contact_state (slug, label, contactable, sort)
			values ('active', 'Active', true, 1) on conflict do nothing;
		insert into public.actor (id, slug, kind, display_name)
			values ('${partyId(100)}', 'example-county-partner', 'human', 'Example Partner');
		insert into public.party (id, kind, name, city, county, state, created_by, updated_by)
			select id::uuid, 'person', 'Example Person', 'Example Town', county, state,
				'${partyId(100)}', '${partyId(100)}'
			from (values ('${partyId(1)}', ' Baldwin County ', ' fl '),
				('${partyId(2)}', 'Baldwin County', 'AL'),
				('${partyId(3)}', 'Baldwin', 'AL'),
				('${partyId(4)}', 'Baldwin County', 'AL'),
				('${partyId(5)}', 'Baldwin County', 'AL'),
				('${partyId(6)}', 'Escambia County', ' fl '),
				('${partyId(7)}', 'Baldwin County', 'AL')) as locations(id, county, state);
		insert into party (id, kind, name, city) select id, kind, name, city from public.party
			where id <> '${partyId(7)}';
		insert into outside_id (source, value, party_id)
			select 'old_system', id::text, id from party where id <> '${partyId(5)}';
		insert into outside_id (source, value, party_id)
			values ('old_system', '${partyId(7)}', '${partyId(5)}');
		update party set county_fips = '01001' where id = '${partyId(4)}';
		update party set city = 'Another Example Town' where id = '${partyId(2)}';
		commit;`);
	const backfill = await readSchema("backfill-party-counties.sql");
	await db.query(`insert into census_county values
		('12998', 'Baldwin County', 'FL'), ('12999', 'Baldwin County', 'FL')`);
	try {
		await assert.rejects(db.query(backfill), {
			code: "23514",
			detail: `${partyId(1)}: 12998, 12999`,
		});
	} finally {
		await db.query("rollback");
	}
	assert.deepEqual(
		(
			await db.query("select county_fips from party where id = $1", [
				partyId(6),
			])
		).rows,
		[{ county_fips: null }],
	);
	await db.query(
		"delete from census_county where county_fips in ('12998', '12999')",
	);
	await db.query(backfill);
	await db.query(backfill);
	assert.deepEqual(
		(await db.query("select id, county_fips from party order by id")).rows,
		[
			{ id: partyId(1), county_fips: null },
			{ id: partyId(2), county_fips: null },
			{ id: partyId(3), county_fips: null },
			{ id: partyId(4), county_fips: "01001" },
			{ id: partyId(5), county_fips: null },
			{ id: partyId(6), county_fips: "12033" },
		],
	);
});
