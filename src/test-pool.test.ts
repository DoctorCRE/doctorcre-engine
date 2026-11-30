import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "kysely";
import pg from "pg";
import { readSnapshot } from "./reader.ts";
import { copyTest } from "./test-copy.ts";
import { closeTestPools, useTestPool, withTestClient } from "./test-pool.ts";

test("test connection pool reuses warm backends while isolating session state", async (t) => {
	const previous = process.env.TEST_CONNECTION_POOL;
	process.env.TEST_CONNECTION_POOL = "1";
	t.after(async () => {
		await closeTestPools();
		if (previous === undefined) delete process.env.TEST_CONNECTION_POOL;
		else process.env.TEST_CONNECTION_POOL = previous;
	});
	assert.equal(useTestPool(), true);

	const { setup, cleanup, connectionString, database } = copyTest();
	await setup();
	t.after(cleanup);

	const pid = () =>
		readSnapshot(connectionString, async (tx) => {
			const row = await sql<{ pid: number; jit: string }>`
				select pg_backend_pid() as pid, current_setting('jit') as jit
			`.execute(tx);
			return row.rows[0];
		});
	const first = await pid();
	const second = await pid();
	assert.ok(first && second);
	assert.equal(second.pid, first.pid);
	assert.equal(second.jit, "off");

	// Session advisory locks and settings must not leak across borrowed connections.
	const lockKey = 987654321;
	await withTestClient(connectionString, async (client) => {
		await client.query("set application_name = 'leaked-test-name'");
		await client.query("select pg_advisory_lock($1)", [lockKey]);
	});
	await withTestClient(connectionString, async (client) => {
		const { rows } = await client.query<{ name: string; locked: boolean }>(
			"select current_setting('application_name') as name, pg_try_advisory_lock($1) as locked",
			[lockKey],
		);
		assert.equal(rows[0]?.name, "");
		assert.equal(rows[0]?.locked, true);
	});

	// A backend terminated by the server is discarded so the next call recovers cleanly.
	await assert.rejects(
		withTestClient(connectionString, async (client) => {
			const { rows } = await client.query<{ pid: number }>(
				"select pg_backend_pid() as pid",
			);
			const admin = new pg.Client({ connectionString });
			await admin.connect();
			try {
				await admin.query("select pg_terminate_backend($1)", [rows[0]?.pid]);
			} finally {
				await admin.end();
			}
			await client.query("select 1");
		}),
	);
	const recovered = await withTestClient(connectionString, async (client) => {
		const { rows } = await client.query<{ ok: number }>("select 1 as ok");
		return rows[0]?.ok;
	});
	assert.equal(recovered, 1);

	await closeTestPools(database);
});
