import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import pg from "pg";
import { asAdmin } from "../../scripts/test-database.ts";
import { copyTest, readSchema } from "../test-copy.ts";

test("Own Claude upgrades to the fresh auth schema with only the expected grants", async (t) => {
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	const role = `claude_audit_${randomUUID().replaceAll("-", "")}`;
	t.after(async () => {
		await cleanup();
		await asAdmin(`drop role if exists ${role}`);
	});
	await db.query(await readSchema("partner-auth.sql"));
	await db.query(`create role ${role} login in role engine_partner_auth`);
	const ddl = async () =>
		(
			await db.query(`
			select c.relname, c.relacl, a.attname, a.attacl, format_type(a.atttypid, a.atttypmod) as type,
			       a.attnotnull, pg_get_constraintdef(k.oid) as constraint_definition,
			       pg_get_indexdef(i.indexrelid) as index_definition
			from pg_class c
			join pg_attribute a on a.attrelid = c.oid and a.attnum > 0
			left join pg_constraint k on k.conrelid = c.oid
			left join pg_index i on i.indrelid = c.oid
			where c.relnamespace = 'doctorcre_auth'::regnamespace and c.relname like 'claude_%'
			order by c.relname, a.attnum, constraint_definition, index_definition
		`)
		).rows;
	const fresh = await ddl();
	assert.ok(fresh.length > 0);
	await db.query(`drop table doctorcre_auth.claude_token, doctorcre_auth.claude_grant,
		doctorcre_auth.claude_code, doctorcre_auth.claude_continuation`);
	const upgrade = await readSchema("add-own-claude-oauth.sql");
	await db.query(upgrade);
	assert.deepEqual(await ddl(), fresh);
	await db.query(upgrade);
	assert.deepEqual(await ddl(), fresh);

	const url = new URL(connectionString);
	url.username = role;
	const login = new pg.Client({ connectionString: url.href });
	await login.connect();
	try {
		assert.deepEqual(
			(await login.query(await readSchema("partner-auth-permissions.sql")))
				.rows,
			[],
		);
		await assert.rejects(
			login.query("delete from doctorcre_auth.claude_grant"),
			{ code: "42501" },
		);
		await assert.rejects(
			login.query("update doctorcre_auth.claude_grant set expires_at = now()"),
			{ code: "42501" },
		);
		await assert.rejects(login.query("select * from next.app_user"), {
			code: "42501",
		});
	} finally {
		await login.end();
	}
});
