import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { promisify } from "node:util";
import pg from "pg";
import {
	asAdmin,
	loadNextSection,
	withAdmin,
	withSnapshot,
} from "../scripts/test-database.ts";
import { copyTest, readSchema } from "./test-copy.ts";

const execFileAsync = promisify(execFile);

const RETIRED_NEXT_COPY_FUNCTIONS = [
	"copy_action_end",
	"copy_activity_event",
	"copy_activity_link",
	"copy_attribution",
	"copy_automation_note_step",
	"copy_capture_summary",
	"copy_email_mailboxes",
	"copy_event_attribution",
	"copy_next_step_event",
	"copy_note_text",
	"copy_outside_id",
	"copy_unspecified_market",
] as const;

const STATIC_LEGACY_ROLES = [
	"app_reader",
	"app_writer",
	"app_exporter_local",
	"dot_reader",
] as const;

const PLATFORM_SYSTEM_ROLES = ["token_roles"] as const;

const EXTRA_ACTIVE_ROLES = [
	"engine_business_reader",
	"engine_business_writer",
	"engine_partner_auth_login",
	"doctorcre_backup",
	"cloud_admin",
] as const;

const ACTIVE_ROLES = [
	"engine",
	"engine_reader",
	"engine_client_portal",
	"engine_doc_share",
	"engine_partner_auth",
	"client_portal",
	"client_portal_preview",
	"portal_projection_owner",
	...EXTRA_ACTIVE_ROLES,
] as const;

async function withPreparedDatabase(
	run: (connectionString: string, databaseName: string) => Promise<void>,
) {
	if (process.env.TEST_COPY_SNAPSHOT) {
		const copy = copyTest();
		await copy.setup();
		try {
			await run(copy.connectionString, copy.database);
		} finally {
			await copy.cleanup();
		}
		return;
	}
	await withSnapshot(async (url, databaseName) => {
		await loadNextSection(url, undefined, { includeCopyAttribution: true });
		await run(url, databaseName);
	});
}

async function readNextCatalog(client: pg.Client, catalogSql: string) {
	await client.query(`
		begin read only;
		set local search_path to pg_catalog;
		set local time zone 'UTC';
		set local quote_all_identifiers = off;
	`);
	try {
		const { rows } = await client.query<{ name: string; definition: string }>(
			catalogSql,
			[true],
		);
		return new Map(rows.map((row) => [row.name, row.definition]));
	} finally {
		await client.query("rollback");
	}
}

async function readAuthCatalog(client: pg.Client) {
	const { rows } = await client.query<{
		relname: string;
		relkind: string;
		columns: string[];
	}>(`
		select c.relname, c.relkind::text as relkind,
			array(
				select a.attname || ':' || format_type(a.atttypid, a.atttypmod)
				from pg_attribute a
				where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
				order by a.attnum
			) as columns
		from pg_class c
		join pg_namespace n on n.oid = c.relnamespace
		where n.nspname = 'doctorcre_auth'
			and c.relkind in ('r', 'p', 'v', 'm')
		order by c.relname
	`);
	return rows;
}

function diffCatalog(
	expected: Map<string, string>,
	actual: Map<string, string>,
) {
	const missing: string[] = [];
	const changed: string[] = [];
	const additional: string[] = [];
	for (const [name, definition] of expected) {
		const found = actual.get(name);
		if (found === undefined) missing.push(name);
		else if (found !== definition) changed.push(name);
	}
	for (const name of actual.keys()) {
		if (!expected.has(name)) additional.push(name);
	}
	return { missing, changed, additional };
}

test("drop-legacy-carr-schemas.sql guards dependencies, cleans legacy objects/roles under a non-superuser owner, and is idempotent", async () => {
	await withAdmin(async (lockAdmin) => {
		// Serialize cluster-wide carr_* role mutations across parallel test files.
		await lockAdmin.query(
			"select pg_advisory_lock(hashtext('doctorcre_legacy_carr_roles'))",
		);
		const suffix = randomBytes(4).toString("hex");
		const ownerRole = `drop_carr_owner_${suffix}`;
		const carrReaderRole = `carr_drop_test_reader_${suffix}`;
		const carrWriterRole = `carr_drop_test_writer_${suffix}`;
		const legacyRoles = [
			carrReaderRole,
			carrWriterRole,
			...STATIC_LEGACY_ROLES,
		] as const;
		const createdRoles: string[] = [];

		const { rows: existingRoleRows } = await lockAdmin.query<{
			rolname: string;
		}>("select rolname from pg_roles where rolname = any($1::text[])", [
			[...ACTIVE_ROLES, ...PLATFORM_SYSTEM_ROLES, ...legacyRoles],
		]);
		const preExistingRoles = new Set(existingRoleRows.map((r) => r.rolname));

		try {
			await asAdmin(
				`create role ${ownerRole} login nosuperuser nocreatedb nobypassrls createrole inherit`,
			);
			createdRoles.push(ownerRole);

			for (const role of [...EXTRA_ACTIVE_ROLES, ...PLATFORM_SYSTEM_ROLES]) {
				if (!preExistingRoles.has(role)) {
					await asAdmin(`create role ${role} nologin`);
					createdRoles.push(role);
				}
			}

			await withPreparedDatabase(async (connectionString, databaseName) => {
				const superDb = new pg.Client({ connectionString });
				await superDb.connect();
				const ownerUrl = new URL(connectionString);
				ownerUrl.username = ownerRole;
				const ownerDb = new pg.Client({ connectionString: ownerUrl.href });

				try {
					await superDb.query(await readSchema("partner-auth.sql"));
					const { rows: copyCheck } = await superDb.query<{ present: boolean }>(
						"select to_regprocedure('next.copy_attribution(text,uuid,uuid,text)') is not null as present",
					);
					if (!copyCheck[0]?.present) {
						await superDb.query(
							`begin; set local search_path = next; ${await readSchema("copy-attribution.sql")}; commit;`,
						);
					}

					// Simulate platform objects owned by cloud_admin inside public.
					await superDb.query(`
						create view public.cloud_admin_platform_view as select 1 as ok;
						grant select on public.cloud_admin_platform_view to public;
						alter view public.cloud_admin_platform_view owner to cloud_admin;
						create function public.cloud_admin_platform_fn() returns integer
							language sql immutable as 'select 42';
						grant execute on function public.cloud_admin_platform_fn() to public;
						alter function public.cloud_admin_platform_fn() owner to cloud_admin;
					`);

					// Transfer database and non-extension, non-cloud_admin, non-portal objects to ownerRole
					// to match Neon's non-superuser neondb_owner privilege model.
					await superDb.query(`
						alter database ${pg.escapeIdentifier(databaseName)} owner to ${ownerRole};
						alter schema public owner to ${ownerRole};
						alter schema ops owner to ${ownerRole};
						alter schema next owner to ${ownerRole};
						alter schema next_partner owner to ${ownerRole};
						alter schema doctorcre_auth owner to ${ownerRole};
						do $$
						declare
							r record;
						begin
							for r in
								select n.nspname, c.relname, c.relkind
								from pg_class c
								join pg_namespace n on n.oid = c.relnamespace
								where n.nspname in ('public', 'ops', 'next', 'next_partner', 'doctorcre_auth')
									and c.relkind in ('r', 'p', 'f', 'v', 'm', 'S')
									and pg_get_userbyid(c.relowner) = current_user
									and not exists (
										select 1 from pg_depend d
										where d.classid = 'pg_class'::regclass
											and d.objid = c.oid
											and (
												d.deptype = 'e'
												or (c.relkind = 'S' and d.refclassid = 'pg_class'::regclass and d.deptype in ('a', 'i'))
											)
									)
								order by case c.relkind when 'S' then 1 else 0 end, n.nspname, c.relname
							loop
								if r.relkind = 'v' then
									execute format('alter view %I.%I owner to ${ownerRole}', r.nspname, r.relname);
								elsif r.relkind = 'm' then
									execute format('alter materialized view %I.%I owner to ${ownerRole}', r.nspname, r.relname);
								elsif r.relkind = 'S' then
									execute format('alter sequence %I.%I owner to ${ownerRole}', r.nspname, r.relname);
								elsif r.relkind = 'f' then
									execute format('alter foreign table %I.%I owner to ${ownerRole}', r.nspname, r.relname);
								else
									execute format('alter table %I.%I owner to ${ownerRole}', r.nspname, r.relname);
								end if;
							end loop;

							for r in
								select n.nspname, p.proname, p.prokind, pg_get_function_identity_arguments(p.oid) as args
								from pg_proc p
								join pg_namespace n on n.oid = p.pronamespace
								where n.nspname in ('public', 'ops', 'next', 'next_partner', 'doctorcre_auth')
									and pg_get_userbyid(p.proowner) = current_user
									and not exists (
										select 1 from pg_depend d
										where d.classid = 'pg_proc'::regclass
											and d.objid = p.oid
											and d.deptype = 'e'
									)
							loop
								if r.prokind = 'p' then
									execute format('alter procedure %I.%I(%s) owner to ${ownerRole}', r.nspname, r.proname, r.args);
								elsif r.prokind = 'a' then
									execute format('alter aggregate %I.%I(%s) owner to ${ownerRole}', r.nspname, r.proname, r.args);
								else
									execute format('alter function %I.%I(%s) owner to ${ownerRole}', r.nspname, r.proname, r.args);
								end if;
							end loop;

							for r in
								select n.nspname, c.relname, p.polname
								from pg_policy p
								join pg_class c on c.oid = p.polrelid
								join pg_namespace n on n.oid = c.relnamespace
								where n.nspname in ('next', 'next_partner')
									and p.polroles = array[current_user::regrole::oid]
							loop
								execute format('alter policy %I on %I.%I to ${ownerRole}', r.polname, r.nspname, r.relname);
							end loop;

							for r in
								select n.nspname, t.typname, t.typtype
								from pg_type t
								join pg_namespace n on n.oid = t.typnamespace
								where n.nspname in ('public', 'ops', 'next', 'next_partner', 'doctorcre_auth')
									and pg_get_userbyid(t.typowner) = current_user
									and (
										t.typtype in ('e', 'd', 'r')
										or (t.typtype = 'c' and exists (
											select 1 from pg_class c where c.oid = t.typrelid and c.relkind = 'c'
										))
									)
									and not exists (
										select 1 from pg_depend d
										where d.classid = 'pg_type'::regclass
											and d.objid = t.oid
											and d.deptype = 'e'
									)
							loop
								if r.typtype = 'd' then
									execute format('alter domain %I.%I owner to ${ownerRole}', r.nspname, r.typname);
								else
									execute format('alter type %I.%I owner to ${ownerRole}', r.nspname, r.typname);
								end if;
							end loop;
						end $$;
					`);

					await ownerDb.connect();

					// Verify we are actually running as a non-superuser CREATEROLE role.
					const { rows: ownerFlags } = await ownerDb.query<{
						rolsuper: boolean;
						rolcreaterole: boolean;
					}>(
						"select rolsuper, rolcreaterole from pg_roles where rolname = current_user",
					);
					assert.deepEqual(ownerFlags, [
						{ rolsuper: false, rolcreaterole: true },
					]);

					// Create legacy roles as ownerRole (matching Neon's neondb_owner model).
					for (const role of legacyRoles) {
						if (!preExistingRoles.has(role)) {
							await ownerDb.query(`create role ${role} nologin`);
							createdRoles.push(role);
						}
					}
					// Neon grants neondb_owner membership in the legacy roles it administers.
					await ownerDb.query(
						`grant ${carrWriterRole}, ${carrReaderRole}, app_reader, app_writer, dot_reader, app_exporter_local to ${ownerRole}`,
					);

					// Seed simulated legacy ops objects, public objects of every kind,
					// memberships, grants, and default privileges across schemas.
					await ownerDb.query(`
						create table ops.legacy_run (id integer primary key, label text);
						create view ops.legacy_run_view as select id, label from ops.legacy_run;
						create function ops.legacy_run_count() returns bigint
							language sql stable as 'select count(*) from ops.legacy_run';

						create type public.legacy_status as enum ('open', 'archived');
						create domain public.legacy_code as text check (length(value) > 0);
						create type public.legacy_pair as (k text, v integer);
						create sequence public.legacy_seq;
						create table public.legacy_parent (
							id integer not null,
							status public.legacy_status not null default 'open',
							code public.legacy_code
						) partition by range (id);
						create table public.legacy_parent_p1 partition of public.legacy_parent
							for values from (0) to (100);
						grant create on schema public to ${carrWriterRole};
						create table public.legacy_owned_by_carr (id integer primary key);
						alter table public.legacy_owned_by_carr owner to ${carrWriterRole};
						create view public.legacy_view as select id, status from public.legacy_parent;
						create materialized view public.legacy_matview as select count(*) as n from public.legacy_parent;
						create function public.legacy_helper(x integer) returns integer
							language sql immutable as 'select x + 1';
						create function public.legacy_helper(x text) returns text
							language sql immutable as 'select x || ''!''';
						create procedure public.legacy_proc()
							language plpgsql as $$ begin perform 1; end $$;
						create aggregate public.legacy_sum(integer) (
							sfunc = int4pl,
							stype = integer,
							initcond = '0'
						);

						grant ${carrReaderRole} to ${carrWriterRole};

						grant create, usage on schema public to engine_business_reader, engine_business_writer;
						grant select on public.legacy_parent to engine_business_reader, engine_business_writer;
						grant usage, select on sequence public.legacy_seq to engine_business_reader, engine_business_writer;
						grant execute on function public.legacy_helper(integer) to engine_business_reader, engine_business_writer;
						alter default privileges in schema public
							grant select on tables to engine_business_reader, engine_business_writer;
						alter default privileges in schema public
							grant usage on sequences to engine_business_reader, engine_business_writer;

						grant connect on database ${pg.escapeIdentifier(databaseName)} to ${carrReaderRole}, app_reader, dot_reader;
						grant usage on schema ops, public, next, doctorcre_auth to ${carrReaderRole}, ${carrWriterRole}, app_reader, app_writer;
						grant select on ops.legacy_run, public.legacy_parent, next.party to ${carrReaderRole}, app_reader, dot_reader, app_exporter_local;
						grant select (name) on next.party to ${carrWriterRole};
						grant usage, select on sequence public.legacy_seq to ${carrWriterRole}, app_writer;
						grant execute on function public.legacy_helper(integer) to ${carrReaderRole}, app_reader;
						grant usage on type public.legacy_status to ${carrReaderRole};

						alter default privileges in schema public grant select on tables to ${carrReaderRole}, app_reader;
						alter default privileges in schema ops grant select on tables to ${carrReaderRole}, dot_reader;
						alter default privileges in schema next grant select on tables to app_reader, app_exporter_local;
						alter default privileges in schema doctorcre_auth grant select on tables to app_writer;
						alter default privileges grant select on tables to token_roles;
						alter default privileges for role ${carrWriterRole} in schema public grant select on tables to ${carrReaderRole};
						alter default privileges for role ${carrWriterRole} in schema public grant execute on functions to public;
					`);

					await superDb.query(`grant token_roles to ${carrReaderRole}`);

					const script = await readSchema("drop-legacy-carr-schemas.sql");
					const catalogSql = await readFile(
						new URL("../scripts/catalog.sql", import.meta.url),
						"utf8",
					);

					await ownerDb.query(
						"create view next.unexpected_public_dep as select id from public.legacy_parent",
					);
					await assert.rejects(
						ownerDb.query(script),
						/next\.unexpected_public_dep|public\.legacy_parent/i,
						"must refuse and roll back when a next view depends on a public legacy table",
					);
					await ownerDb.query("rollback");
					assert.equal(
						(
							await ownerDb.query<{ exists: boolean }>(
								"select to_regnamespace('ops') is not null as exists",
							)
						).rows[0]?.exists,
						true,
						"failed run must roll back ops drop",
					);
					assert.equal(
						(
							await ownerDb.query<{ exists: boolean }>(
								"select to_regclass('public.legacy_parent') is not null as exists",
							)
						).rows[0]?.exists,
						true,
						"failed run must roll back public drop",
					);
					await ownerDb.query("drop view next.unexpected_public_dep");

					await ownerDb.query(
						"create view doctorcre_auth.unexpected_auth_dep as select id from public.legacy_parent",
					);
					await assert.rejects(
						ownerDb.query(script),
						/doctorcre_auth\.unexpected_auth_dep|public\.legacy_parent/i,
						"must refuse when doctorcre_auth depends on a public legacy table",
					);
					await ownerDb.query("rollback");
					await ownerDb.query("drop view doctorcre_auth.unexpected_auth_dep");

					await ownerDb.query(
						"create view next.unexpected_ops_dep as select id from ops.legacy_run",
					);
					await assert.rejects(
						ownerDb.query(script),
						/next\.unexpected_ops_dep|ops\.legacy_run/i,
						"must refuse when next depends on an ops object",
					);
					await ownerDb.query("rollback");
					await ownerDb.query("drop view next.unexpected_ops_dep");

					await superDb.query(
						`create table next.unexpected_legacy_owned (id integer); alter table next.unexpected_legacy_owned owner to ${carrWriterRole};`,
					);
					await assert.rejects(
						ownerDb.query(script),
						new RegExp(`${carrWriterRole}|unexpected_legacy_owned`, "i"),
						"must refuse when a legacy role owns a protected object in next",
					);
					await ownerDb.query("rollback");
					await superDb.query("drop table next.unexpected_legacy_owned");

					// Blocker #1a: transitive dependency next matview -> public view -> ops table.
					await ownerDb.query(`
						create table ops.audit_input (id integer primary key, val text);
						insert into ops.audit_input values (1, 'keep');
						create view public.audit_bridge as select id, val from ops.audit_input;
						create materialized view next.audit_active as select id, val from public.audit_bridge;
					`);
					await assert.rejects(
						ownerDb.query(script),
						/audit_active|ops|cascade/i,
						"must refuse and roll back when a next matview transitively depends on ops through public",
					);
					await ownerDb.query("rollback");
					assert.deepEqual(
						(
							await ownerDb.query<{ id: number; val: string }>(
								"select id, val from next.audit_active",
							)
						).rows,
						[{ id: 1, val: "keep" }],
						"transitive rollback must preserve next.audit_active and its data",
					);
					await ownerDb.query(`
						drop materialized view next.audit_active;
						drop view public.audit_bridge;
						drop table ops.audit_input;
					`);

					// Blocker #1b: active next routines referencing legacy public or ops objects in quoted bodies.
					await ownerDb.query(`
						create function next.audit_read() returns bigint
							language sql stable as $$ select count(*) from public.legacy_parent $$;
					`);
					await assert.rejects(
						ownerDb.query(script),
						/audit_read|legacy_parent/i,
						"must refuse when an active next SQL routine references a legacy public table in a quoted body",
					);
					await ownerDb.query("rollback");
					assert.equal(
						(
							await ownerDb.query<{ n: string }>(
								"select next.audit_read()::text as n",
							)
						).rows[0]?.n,
						"0",
						"rollback must keep next.audit_read() callable",
					);
					await ownerDb.query("drop function next.audit_read()");

					await ownerDb.query(`
						create function next.audit_ops_read() returns bigint
							language plpgsql stable as $$
							declare n bigint;
							begin
								select count(*) into n from ops.legacy_run;
								return n;
							end $$;
					`);
					await assert.rejects(
						ownerDb.query(script),
						/audit_ops_read|legacy_run/i,
						"must refuse when an active next PL/pgSQL routine references ops in a quoted body",
					);
					await ownerDb.query("rollback");
					assert.equal(
						(
							await ownerDb.query<{ n: string }>(
								"select next.audit_ops_read()::text as n",
							)
						).rows[0]?.n,
						"0",
						"rollback must keep next.audit_ops_read() callable",
					);
					await ownerDb.query("drop function next.audit_ops_read()");

					// Blocker #2a: cloud_admin-owned public view referencing a legacy public table.
					await superDb.query(`
						create view public.cloud_admin_dep_view as select id from public.legacy_parent;
						alter view public.cloud_admin_dep_view owner to cloud_admin;
					`);
					await assert.rejects(
						ownerDb.query(script),
						/cloud_admin_dep_view|platform|cascade/i,
						"must refuse when a cloud_admin-owned public view depends on a legacy public table",
					);
					await ownerDb.query("rollback");
					assert.equal(
						(
							await ownerDb.query<{ exists: boolean }>(
								"select to_regclass('public.cloud_admin_dep_view') is not null as exists",
							)
						).rows[0]?.exists,
						true,
						"rollback must preserve cloud_admin_dep_view",
					);
					await superDb.query("drop view public.cloud_admin_dep_view");

					// Blocker #2b: extension installed inside ops.
					await superDb.query("alter extension pgcrypto set schema ops");
					await assert.rejects(
						ownerDb.query(script),
						/pgcrypto|ops/i,
						"must refuse when an extension is installed in schema ops",
					);
					await ownerDb.query("rollback");
					assert.deepEqual(
						(
							await ownerDb.query<{ extname: string; nspname: string }>(
								`select e.extname, n.nspname
								from pg_extension e
								join pg_namespace n on n.oid = e.extnamespace
								where e.extname = 'pgcrypto'`,
							)
						).rows,
						[{ extname: "pgcrypto", nspname: "ops" }],
						"rollback must preserve pgcrypto in ops",
					);
					await superDb.query("alter extension pgcrypto set schema public");

					// Blocker #3: active role inheriting USAGE on public ONLY via a retired carr_* role.
					const usageBridgeRole = `carr_drop_test_usage_${suffix}`;
					await ownerDb.query(`create role ${usageBridgeRole} nologin`);
					createdRoles.push(usageBridgeRole);
					await ownerDb.query(`
						revoke usage on schema public from public;
						revoke usage on schema public from engine_business_reader;
						grant usage on schema public to ${ACTIVE_ROLES.filter((r) => r !== "engine_business_reader").join(", ")};
						grant usage on schema public to ${usageBridgeRole};
						grant ${usageBridgeRole} to engine_business_reader;
					`);
					assert.equal(
						(
							await ownerDb.query<{ has_usage: boolean }>(
								"select has_schema_privilege('engine_business_reader', 'public', 'USAGE') as has_usage",
							)
						).rows[0]?.has_usage,
						true,
						"engine_business_reader should initially inherit USAGE from retired role",
					);
					await assert.rejects(
						ownerDb.query(script),
						/engine_business_reader|usage/i,
						"must refuse and roll back when an active role loses inherited-only USAGE on public after role retirement",
					);
					await ownerDb.query("rollback");
					assert.equal(
						(
							await ownerDb.query<{ has_usage: boolean }>(
								"select has_schema_privilege('engine_business_reader', 'public', 'USAGE') as has_usage",
							)
						).rows[0]?.has_usage,
						true,
						"rollback must preserve engine_business_reader USAGE and retired bridge role",
					);
					await ownerDb.query(`
						revoke ${usageBridgeRole} from engine_business_reader;
						revoke usage on schema public from ${usageBridgeRole};
						grant usage on schema public to public;
						revoke usage on schema public from ${ACTIVE_ROLES.filter((r) => r !== "engine_business_reader").join(", ")};
					`);
					await asAdmin(`drop role if exists ${usageBridgeRole}`);

					// R2 #1: active quoted SQL routine selecting from a public view backed by an ops table.
					await ownerDb.query(`
						create table ops.audit_ops (id integer primary key, val integer not null);
						insert into ops.audit_ops values (1, 42);
						create view public.audit_bridge as select val from ops.audit_ops;
						create function next.audit_read() returns integer
							language sql stable as $$ select val from public.audit_bridge limit 1 $$;
					`);
					assert.equal(
						(
							await ownerDb.query<{ v: number }>(
								"select next.audit_read() as v",
							)
						).rows[0]?.v,
						42,
						"next.audit_read() must return 42 before cleanup",
					);
					await assert.rejects(
						ownerDb.query(script),
						/audit_read|audit_bridge/i,
						"must refuse and roll back when next.audit_read() references a public view backed by ops",
					);
					await ownerDb.query("rollback");
					assert.equal(
						(
							await ownerDb.query<{ v: number }>(
								"select next.audit_read() as v",
							)
						).rows[0]?.v,
						42,
						"rollback must preserve next.audit_read() and its ops-backed public bridge view",
					);
					await ownerDb.query(`
						drop function next.audit_read();
						drop view public.audit_bridge;
						drop table ops.audit_ops;
					`);

					// R2 #2: cloud_admin-owned public table whose column default calls a legacy public helper.
					await ownerDb.query(`
						create function public.audit_old_default() returns integer
							language sql immutable as 'select 7';
					`);
					await superDb.query(`
						create table public.cloud_admin_default_tbl (
							id integer not null default public.audit_old_default()
						);
						alter table public.cloud_admin_default_tbl owner to cloud_admin;
					`);
					await assert.rejects(
						ownerDb.query(script),
						/cloud_admin_default_tbl|default value|column default|cascade/i,
						"must refuse and roll back when a cloud_admin table default depends on a legacy public function",
					);
					await ownerDb.query("rollback");
					assert.deepEqual(
						(
							await superDb.query<{ id: number }>(
								"insert into public.cloud_admin_default_tbl default values returning id",
							)
						).rows,
						[{ id: 7 }],
						"rollback must preserve the cloud_admin table column default",
					);
					await superDb.query("drop table public.cloud_admin_default_tbl");
					await ownerDb.query("drop function public.audit_old_default()");

					// R2 #3: cloud_admin-owned public quoted SQL routine selecting from a legacy public table.
					await superDb.query(`
						create function public.cloud_admin_audit_fn() returns integer
							language sql stable as $$ select count(*)::integer + 1 from public.legacy_parent $$;
						grant execute on function public.cloud_admin_audit_fn() to public;
						alter function public.cloud_admin_audit_fn() owner to cloud_admin;
					`);
					assert.equal(
						(
							await ownerDb.query<{ v: number }>(
								"select public.cloud_admin_audit_fn() as v",
							)
						).rows[0]?.v,
						1,
						"public.cloud_admin_audit_fn() must return 1 before cleanup",
					);
					await assert.rejects(
						ownerDb.query(script),
						/cloud_admin_audit_fn|legacy_parent/i,
						"must refuse and roll back when a cloud_admin public routine references a legacy public table",
					);
					await ownerDb.query("rollback");
					assert.equal(
						(
							await ownerDb.query<{ v: number }>(
								"select public.cloud_admin_audit_fn() as v",
							)
						).rows[0]?.v,
						1,
						"rollback must preserve public.cloud_admin_audit_fn() and its referenced legacy table",
					);
					await superDb.query("drop function public.cloud_admin_audit_fn()");

					const beforeNext = await readNextCatalog(ownerDb, catalogSql);
					const beforeAuth = await readAuthCatalog(ownerDb);
					const droppedCopyKeys = [...beforeNext.keys()].filter((name) =>
						RETIRED_NEXT_COPY_FUNCTIONS.some((fn) =>
							name.startsWith(`next.${fn}(`),
						),
					);
					assert.equal(
						droppedCopyKeys.length,
						RETIRED_NEXT_COPY_FUNCTIONS.length,
						"all 12 legacy next.copy_* helpers should exist before apply",
					);
					const expectedNextAfter = new Map(beforeNext);
					for (const key of droppedCopyKeys) expectedNextAfter.delete(key);

					await ownerDb.query(script);
					await ownerDb.query(script);

					const { rows: remainingCopyFns } = await ownerDb.query<{
						proname: string;
					}>(
						`select p.proname from pg_proc p
						join pg_namespace n on n.oid = p.pronamespace
						where n.nspname = 'next' and p.proname = any($1::text[])`,
						[[...RETIRED_NEXT_COPY_FUNCTIONS]],
					);
					assert.deepEqual(
						remainingCopyFns,
						[],
						"all 12 retired next.copy_* functions must be dropped",
					);

					const { rows: schemas } = await ownerDb.query<{
						has_ops: boolean;
						has_public: boolean;
					}>(`
						select
							to_regnamespace('ops') is not null as has_ops,
							to_regnamespace('public') is not null as has_public
					`);
					assert.deepEqual(
						schemas,
						[{ has_ops: false, has_public: true }],
						"ops must be dropped while public schema remains",
					);

					const { rows: extRows } = await ownerDb.query<{ extname: string }>(
						`select extname from pg_extension
						where extname in ('pgcrypto', 'pg_trgm', 'btree_gist')
						order by extname`,
					);
					assert.deepEqual(
						extRows.map((r) => r.extname),
						["btree_gist", "pg_trgm", "pgcrypto"],
						"extensions in public must remain installed",
					);
					const { rows: extCheck } = await ownerDb.query<{
						uuid: string;
						sim: number;
					}>(
						"select public.gen_random_uuid()::text as uuid, public.similarity('dental', 'dental') as sim",
					);
					assert.match(extCheck[0]?.uuid ?? "", /^[0-9a-f-]{36}$/);
					assert.equal(extCheck[0]?.sim, 1);

					const { rows: cloudAdminCheck } = await ownerDb.query<{
						view_ok: number;
						fn_ok: number;
					}>(
						"select (select ok from public.cloud_admin_platform_view) as view_ok, public.cloud_admin_platform_fn() as fn_ok",
					);
					assert.deepEqual(
						cloudAdminCheck,
						[{ view_ok: 1, fn_ok: 42 }],
						"cloud_admin objects in public must remain untouched",
					);

					const { rows: remainingPublicClasses } = await ownerDb.query<{
						relname: string;
					}>(`
						select c.relname from pg_class c
						join pg_namespace n on n.oid = c.relnamespace
						where n.nspname = 'public'
							and c.relkind in ('r', 'p', 'f', 'v', 'm', 'S')
							and pg_get_userbyid(c.relowner) <> 'cloud_admin'
							and not exists (
								select 1 from pg_depend d
								where d.classid = 'pg_class'::regclass
									and d.objid = c.oid
									and d.deptype = 'e'
							)
					`);
					assert.deepEqual(
						remainingPublicClasses,
						[],
						"no non-extension user relations may remain in public",
					);

					const { rows: remainingPublicProcs } = await ownerDb.query<{
						proname: string;
					}>(`
						select p.proname from pg_proc p
						join pg_namespace n on n.oid = p.pronamespace
						where n.nspname = 'public'
							and pg_get_userbyid(p.proowner) <> 'cloud_admin'
							and not exists (
								select 1 from pg_depend d
								where d.classid = 'pg_proc'::regclass
									and d.objid = p.oid
									and d.deptype = 'e'
							)
					`);
					assert.deepEqual(
						remainingPublicProcs,
						[],
						"no non-extension user routines may remain in public",
					);

					const { rows: remainingPublicTypes } = await ownerDb.query<{
						typname: string;
					}>(`
						select t.typname from pg_type t
						join pg_namespace n on n.oid = t.typnamespace
						where n.nspname = 'public'
							and pg_get_userbyid(t.typowner) <> 'cloud_admin'
							and (
								t.typtype in ('e', 'd', 'r')
								or (t.typtype = 'c' and exists (
									select 1 from pg_class c where c.oid = t.typrelid and c.relkind = 'c'
								))
							)
							and not exists (
								select 1 from pg_depend d
								where d.classid = 'pg_type'::regclass
									and d.objid = t.oid
									and d.deptype = 'e'
							)
					`);
					assert.deepEqual(
						remainingPublicTypes,
						[],
						"no non-extension user types may remain in public",
					);

					const { rows: survivingActiveRoles } = await ownerDb.query<{
						rolname: string;
						has_usage: boolean;
						has_create: boolean;
					}>(
						`select
							rolname,
							has_schema_privilege(rolname, 'public', 'USAGE') as has_usage,
							has_schema_privilege(rolname, 'public', 'CREATE') as has_create
						from pg_roles
						where rolname = any($1::text[])
						order by rolname`,
						[[...ACTIVE_ROLES]],
					);
					assert.equal(survivingActiveRoles.length, ACTIVE_ROLES.length);
					for (const row of survivingActiveRoles) {
						assert.equal(
							row.has_usage,
							true,
							`${row.rolname} must keep USAGE on public`,
						);
						assert.equal(
							row.has_create,
							false,
							`${row.rolname} must not retain CREATE on public`,
						);
					}

					const { rows: remainingPublicDefaultAcls } = await ownerDb.query<{
						grantee: string;
					}>(`
						select pg_get_userbyid(a.grantee) as grantee
						from pg_default_acl d
						join pg_namespace n on n.oid = d.defaclnamespace
						cross join lateral aclexplode(d.defaclacl) a
						where n.nspname = 'public'
							and pg_get_userbyid(a.grantee) in ('engine_business_reader', 'engine_business_writer')
					`);
					assert.deepEqual(
						remainingPublicDefaultAcls,
						[],
						"legacy default ACLs on public for business roles must be revoked",
					);

					const { rows: remainingLegacyRoles } = await ownerDb.query<{
						rolname: string;
					}>("select rolname from pg_roles where rolname = any($1::text[])", [
						[...legacyRoles],
					]);
					assert.deepEqual(
						remainingLegacyRoles,
						[],
						"all retired legacy roles must be dropped",
					);

					const { rows: survivingPlatformRoles } = await ownerDb.query<{
						rolname: string;
					}>(
						"select rolname from pg_roles where rolname = any($1::text[]) order by rolname",
						[[...PLATFORM_SYSTEM_ROLES]],
					);
					assert.deepEqual(
						survivingPlatformRoles.map((r) => r.rolname),
						[...PLATFORM_SYSTEM_ROLES],
						"Neon platform system roles such as token_roles must be preserved",
					);

					const { rows: survivingTokenRoleDefaultAcls } = await ownerDb.query<{
						grantee: string;
					}>(`
						select pg_get_userbyid(a.grantee) as grantee
						from pg_default_acl d
						cross join lateral aclexplode(d.defaclacl) a
						where d.defaclnamespace = 0
							and pg_get_userbyid(d.defaclrole) = current_user
							and pg_get_userbyid(a.grantee) = 'token_roles'
					`);
					assert.deepEqual(
						survivingTokenRoleDefaultAcls,
						[{ grantee: "token_roles" }],
						"platform system role default privileges must remain untouched",
					);

					const afterNext = await readNextCatalog(ownerDb, catalogSql);
					assert.deepEqual(
						diffCatalog(expectedNextAfter, afterNext),
						{ missing: [], changed: [], additional: [] },
						"next and next_partner must have zero catalog drift",
					);
					const driftScript = fileURLToPath(
						new URL("../scripts/schema-drift.ts", import.meta.url),
					);
					const drift = await execFileAsync(
						process.execPath,
						[driftScript, "--next"],
						{
							env: {
								...process.env,
								SCHEMA_DATABASE_URL: ownerUrl.href,
							},
						},
					);
					assert.equal(
						drift.stdout,
						"",
						"schema:drift -- --next must report 0 Missing, 0 Changed, and 0 Additional after drop",
					);
					assert.equal(drift.stderr, "");
					const afterAuth = await readAuthCatalog(ownerDb);
					assert.deepEqual(
						afterAuth,
						beforeAuth,
						"doctorcre_auth catalog must remain unchanged",
					);
				} finally {
					await ownerDb.end().catch(() => {});
					await superDb.end().catch(() => {});
				}
			});
		} finally {
			for (const role of createdRoles.reverse()) {
				await asAdmin(`drop role if exists ${role}`).catch(() => {});
			}
			await lockAdmin
				.query(
					"select pg_advisory_unlock(hashtext('doctorcre_legacy_carr_roles'))",
				)
				.catch(() => {});
		}
	});
});
