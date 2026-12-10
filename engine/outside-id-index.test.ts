import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { promisify } from "node:util";
import { copyTest } from "./test-copy.ts";

test("the outside ID migration is repeatable and the deal lookup uses its partial index", async (t) => {
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);
	const catalog = () =>
		db.query<{ definition: string; indisvalid: boolean }>(`
		select pg_get_indexdef(indexrelid) as definition, indisvalid from pg_index
		where indexrelid = to_regclass('next.outside_id_by_deal')
	`);
	const { rows: fresh } = await catalog();
	assert.equal(fresh.length, 1);
	const owner = randomUUID();
	const deal = randomUUID();
	await db.query(`
		drop index if exists outside_id_by_deal;
		-- Prevent autovacuum from racing the concurrent index migration's 50ms lock timeout.
		alter table outside_id set (autovacuum_enabled = false);
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Partner');
		insert into app_user (id, slug) values ('${owner}', 'example');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Target', '${owner}');
		with other_deals as (
			insert into deal (name, owner_user_id)
			select 'Example Deal ' || n, '${owner}' from generate_series(1, 1000) n
			returning id
		)
		insert into outside_id (source, value, deal_id)
		select 'old_system', id || '-' || n, id
		from other_deals cross join generate_series(1, 20) n;
		insert into outside_id (source, value, deal_id)
		values ('old_system', 'target-a', '${deal}'), ('old_system', 'target-b', '${deal}');
		commit;
		analyze outside_id;
	`);
	const apply = () =>
		promisify(execFile)("psql", [
			"-X",
			"-f",
			fileURLToPath(
				new URL("../schema/add-outside-id-deal-index.sql", import.meta.url),
			),
			connectionString,
		]);
	await apply();
	await apply();
	await db.query(
		"update pg_index set indisvalid = false where indexrelid = 'outside_id_by_deal'::regclass",
	);
	await apply();
	assert.deepEqual((await catalog()).rows, fresh);

	const lookup =
		"select min(value) from outside_id where deal_id = $1 and source = 'old_system'";
	const { rows: plan } = await db.query(`explain (format json) ${lookup}`, [
		deal,
	]);
	assert.match(JSON.stringify(plan), /"Index Name":"outside_id_by_deal"/);
	const { rows } = await db.query(lookup, [deal]);
	assert.deepEqual(rows, [{ min: "target-a" }]);
});
