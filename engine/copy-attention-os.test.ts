import assert from "node:assert/strict";
import { test } from "node:test";
import { copyTest, readSchema } from "./test-copy.ts";

test("a clean Attention OS install matches two applications of the upgrade", async (t) => {
	const { db, setup, cleanup } = copyTest();
	await setup();
	t.after(cleanup);
	const [schema, migration, attribution, ontology, docOntology] =
		await Promise.all([
			readSchema("next.sql"),
			readSchema("add-attention-os.sql"),
			readSchema("copy-attribution.sql"),
			readSchema("add-ontology.sql"),
			readSchema("add-doc-ontology-revisions.sql"),
		]);
	const boundary = schema.indexOf("-- Partner Attention OS.");
	assert.ok(boundary > 0);
	const catalog = async () =>
		(
			await db.query<{ kind: string; key: string; value: string }>(`
		select 'column' as kind, table_schema || '.' || table_name || '.' || column_name as key,
			concat_ws('|', udt_name, is_nullable, column_default, generation_expression) as value
		from information_schema.columns where table_schema in ('next', 'next_partner')
		union all
		select 'constraint', conrelid::regclass || '.' || conname, pg_get_constraintdef(oid)
		from pg_constraint where connamespace = 'next'::regnamespace
		union all
		select 'index', schemaname || '.' || indexname, indexdef
		from pg_indexes where schemaname = 'next'
		union all
		select 'policy', schemaname || '.' || tablename || '.' || policyname,
			concat_ws('|', permissive, roles::text, cmd, qual, with_check)
		from pg_policies where schemaname = 'next'
		union all
		select 'trigger', tgrelid::regclass || '.' || tgname, pg_get_triggerdef(t.oid)
		from pg_trigger t join pg_class c on c.oid = t.tgrelid
		where c.relnamespace = 'next'::regnamespace and not t.tgisinternal
		union all
		select 'grant', table_schema || '.' || table_name || '.' || column_name,
			concat_ws('|', grantee, privilege_type, is_grantable)
		from information_schema.column_privileges
		where table_schema in ('next', 'next_partner') and grantee in ('engine', 'engine_reader')
		union all
		select 'function', p.oid::regprocedure::text, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '')
		from pg_proc p where p.pronamespace = 'next'::regnamespace and p.prokind = 'f'
		union all
		select 'view', schemaname || '.' || viewname, definition
		from pg_views where schemaname in ('next', 'next_partner')
		order by 1, 2, 3
	`)
		).rows;
	const clean = await catalog();
	await db.query("drop schema next_partner cascade");
	await db.query("drop schema next cascade");
	await db.query("create schema next");
	await db.query(schema.slice(0, boundary));
	await db.query(attribution);
	await db.query(migration);
	const privateTables = [
		"knowledge_concept",
		"knowledge_concept_synonym",
		"knowledge_concept_link",
		"knowledge_supersession",
		"company_document_template",
	];
	await db.query("select set_config('engine.job', 'old_system', false)");
	await db.query(
		`
		insert into change (table_name, record, action, old_value, new_value)
		select name, '{}'::jsonb, 'update', '{"routing_revision": 0, "what": "Example before"}',
			'{"routing_revision": 1, "ball_user_id": null, "ball_is_account_partner": true, "what": "Example after"}'
		from unnest($1::text[]) name
	`,
		[[...privateTables, "proposal"]],
	);
	const checkView = async () => {
		await db.query("set role engine_reader");
		try {
			const { rows } = await db.query(
				`
				select table_name, old_value, new_value from next_partner.change
				where table_name = any($1::text[])
			`,
				[[...privateTables, "proposal"]],
			);
			assert.deepEqual(rows, [
				{
					table_name: "proposal",
					old_value: { what: "Example before" },
					new_value: { what: "Example after" },
				},
			]);
		} finally {
			await db.query("reset role");
		}
	};
	await checkView();
	await db.query("select protect_knowledge_history()");
	await checkView();

	await db.query(migration);
	await db.query(ontology);
	await db.query(docOntology);
	assert.deepEqual(await catalog(), clean);
});
