import assert from "node:assert/strict";
import { test } from "node:test";
import { copyTest, readSchema } from "./test-copy.ts";

test("copied vendor territories gain their reviewed pieces once", async (t) => {
	const { db, setup, cleanup } = copyTest();
	await setup();
	t.after(cleanup);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into public.actor (id, slug, kind, display_name)
			values ('00000000-0000-4000-8000-000000000001', 'example', 'human', 'Example User');
		insert into public.contact_state (slug, label, contactable, sort)
			values ('active', 'Example Active', true, 0);
		insert into public.party (id, kind, name, created_by, updated_by)
			select a.id, 'org', 'Example Vendor', a.id, a.id from public.actor a;
		insert into public.vendor_category (slug, label, sort) values ('example', 'Example', 1);
		insert into public.vendor_disposition (slug, label, workable, sort)
			values ('active', 'Example Active', true, 0);
		insert into public.vendor (id, party_id, category, territory, created_by, updated_by)
			select md5(fixture.key)::uuid, a.id, 'example', fixture.territory, a.id, a.id
			from public.actor a cross join (values
				('state', 'Florida'),
				('cities', 'FWB Destin'),
				('unknown', 'Example district'),
				('drawn', 'Florida'),
				('ended', 'Florida'),
				('edited', 'Alabama')
			) fixture (key, territory);
		insert into party (id, kind, name) select id, 'company', name from public.party;
		insert into role (slug, label) values ('vendor', 'Vendor');
		insert into party_role (party_id, role) select id, 'vendor' from party;
		insert into market (name) values ('Fort Walton Beach'), ('Destin');
		insert into territory (id, name)
			select md5('old_system:vendor_territory:' || v.id)::uuid,
				case when v.id = md5('edited')::uuid then 'Florida' else v.territory end
			from public.vendor v;
		insert into territory (name) values ('Florida');
		insert into party_territory (party_id, territory_id, ended_on)
			select p.id, t.id, case when t.id = md5('old_system:vendor_territory:' || md5('ended')::uuid)::uuid
				then date '2000-01-01' end
			from party p cross join territory t;
		insert into territory_piece (territory_id, state_fips)
			values (md5('old_system:vendor_territory:' || md5('drawn')::uuid)::uuid, '01');
		commit;`);

	const match = await readSchema("match-vendor-territories.sql");
	const snapshot = async () =>
		(
			await db.query(`select p.id, territory_id, p.state_fips, m.name as market, p.changed_by_job, c.action
				from territory_piece p left join market m on m.id = p.market_id
				join change c on c.table_name = 'territory_piece' and c.record ->> 'id' = p.id::text
				order by m.name nulls last, p.state_fips, p.id`)
		).rows;

	await db.query(match);
	const first = await snapshot();
	assert.deepEqual(
		first.map(({ id, ...piece }) => piece),
		[
			{
				territory_id: "6f5d434f-a2d0-4c58-dd31-04c0ecf96c97",
				state_fips: null,
				market: "Destin",
				changed_by_job: "agent",
				action: "insert",
			},
			{
				territory_id: "6f5d434f-a2d0-4c58-dd31-04c0ecf96c97",
				state_fips: null,
				market: "Fort Walton Beach",
				changed_by_job: "agent",
				action: "insert",
			},
			{
				territory_id: "8749024c-d9e4-befa-dca1-913295cc9128",
				state_fips: "01",
				market: null,
				changed_by_job: "old_system",
				action: "insert",
			},
			{
				territory_id: "96d59c6c-dcbc-3880-b034-82df5aba28c7",
				state_fips: "12",
				market: null,
				changed_by_job: "agent",
				action: "insert",
			},
		],
	);
	await db.query(match);
	assert.deepEqual(await snapshot(), first);
});
