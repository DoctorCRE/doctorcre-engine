import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { sql } from "kysely";
import { nextPartnerRead } from "./next-connection.ts";
import { copyTest, readSchema } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";

const EXPECTED_INDEXES = [
	{ table: "activity_about", name: "activity_about_by_deal" },
	{ table: "next_step", name: "next_step_by_deal" },
	{ table: "next_step", name: "next_step_by_owner_status" },
	{ table: "proposal", name: "proposal_by_deal_status" },
	{ table: "proposal", name: "proposal_by_next_step" },
	{ table: "critical_date", name: "critical_date_by_deal" },
	{ table: "home_update", name: "home_update_user_feed" },
	{ table: "change", name: "change_changed_at" },
	{ table: "imported_change", name: "imported_change_changed_at" },
	{ table: "change", name: "change_record_deal" },
	{ table: "doc_turn", name: "doc_turn_active_by_owner" },
	{ table: "doc_judgment_job", name: "doc_judgment_job_active_by_owner" },
] as const;

const EXPECTED_HOME_UPDATE_COLUMNS = [
	"id",
	"user_id",
	"deal_id",
	"kind",
	"what",
	"checklist_item_ref",
	"due_on",
	"property_id",
	"created_at",
	"read_at",
	"changed_by_user_id",
	"changed_by_job",
	"changed_for_user_id",
	"changed_at",
	"held_until",
	"lead_id",
	"vendor_id",
	"doc_conversation_id",
	"doc_turn_id",
	"doc_child_job_id",
	"event_key",
	"lead_role",
	"vendor_role",
] as const;

let door: ReturnType<typeof doorTest>;
const joe = randomUUID();
const dell = randomUUID();
const deal = randomUUID();
const liveStep = randomUUID();
const missingStep = randomUUID();
const normalUpdate = randomUUID();
const liveChecklistUpdate = randomUUID();
const missingChecklistUpdate = randomUUID();
const dellUpdate = randomUUID();

before(async () => {
	door = doorTest();
	await door.setup();
	try {
		await door.db.query(`begin;
			select set_config('engine.job', 'old_system', true);
			insert into party (id, kind, name) values
				('${joe}', 'person', 'Alex Example'),
				('${dell}', 'person', 'Blair Example');
			insert into app_user (id, slug, is_account_partner) values
				('${joe}', 'joe', true),
				('${dell}', 'dell', true);
			insert into deal (id, name, owner_user_id) values
				('${deal}', 'Example Dental', '${joe}');
			insert into next_step (id, deal_id, what, item_title, source_ref, owner_party_id, due_on) values
				('${liveStep}', '${deal}', 'Review draft lease', 'Review lease', 'checklist/lease', '${joe}', '2026-04-01');
			insert into home_update (id, user_id, deal_id, what, checklist_item_ref, due_on, created_at) values
				('${normalUpdate}', '${joe}', '${deal}', 'Needs partner attention', null, null, '2026-04-01T12:00Z'),
				('${liveChecklistUpdate}', '${joe}', '${deal}', 'Review draft lease', 'deal-item:${liveStep}', '2026-04-01', '2026-04-02T12:00Z'),
				('${missingChecklistUpdate}', '${joe}', '${deal}', 'Removed checklist wording', 'deal-item:${missingStep}', '2026-04-01', '2026-04-03T12:00Z'),
				('${dellUpdate}', '${dell}', '${deal}', 'Only for Blair', null, null, '2026-04-04T12:00Z');
			insert into home_update (user_id, deal_id, what, created_at)
			select case when g % 2 = 0 then '${joe}'::uuid else '${dell}'::uuid end,
				'${deal}', 'Historical update ' || g,
				'2026-01-01T00:00Z'::timestamptz + (g * interval '6 hours')
			from generate_series(1, 200) g;
			commit;
			analyze home_update, next_step;`);
	} catch (error) {
		await door.db.query("rollback").catch(() => {});
		throw error;
	}
});

after(async () => {
	await door.cleanup();
});

async function existingIndexes() {
	const { rows } = await door.db.query<{
		tablename: string;
		indexname: string;
	}>(
		`select tablename, indexname from pg_indexes
		where schemaname = 'next' and indexname = any($1::text[])
		order by indexname`,
		[EXPECTED_INDEXES.map(({ name }) => name)],
	);
	return new Map(rows.map((row) => [row.indexname, row.tablename]));
}

async function explainAdmin(query: string, params: unknown[] = []) {
	await door.db.query("begin; set local enable_seqscan = off;");
	try {
		const { rows } = await door.db.query<{ "QUERY PLAN": string }>(
			`explain (costs off) ${query}`,
			params,
		);
		return rows.map((row) => row["QUERY PLAN"]).join("\n");
	} finally {
		await door.db.query("rollback");
	}
}

async function assertHomeUpdatePushdownAndRows() {
	const feedPlan = await nextPartnerRead(door.readerUrl, "joe", async (tx) => {
		await sql`set local enable_seqscan = off`.execute(tx);
		const { rows } = await sql<{ "QUERY PLAN": string }>`
			explain (costs off)
			select id, what from next_partner.home_update
			where read_at is null
				and created_at < '2026-01-05T00:00Z'::timestamptz
			order by created_at desc, id
			limit 20
		`.execute(tx);
		return rows.map((row) => row["QUERY PLAN"]).join("\n");
	});
	assert.match(feedPlan, /home_update_user_feed/);
	assert.match(feedPlan, /Index Cond: .*user_id =/);
	assert.match(feedPlan, /Index Cond: .*created_at </);
	assert.doesNotMatch(feedPlan, /jsonb_populate_record|Function Scan/);

	const countPlan = await nextPartnerRead(door.readerUrl, "joe", async (tx) => {
		await sql`set local enable_seqscan = off`.execute(tx);
		const { rows } = await sql<{ "QUERY PLAN": string }>`
			explain (costs off)
			select count(*) from next_partner.home_update
			where read_at is null
		`.execute(tx);
		return rows.map((row) => row["QUERY PLAN"]).join("\n");
	});
	assert.match(countPlan, /Index Cond: .*user_id =/);
	assert.doesNotMatch(
		countPlan,
		/jsonb_populate_record|Function Scan|next_step/,
	);

	const joeRows = await nextPartnerRead(door.readerUrl, "joe", async (tx) => {
		const { rows } = await sql<{ id: string; what: string }>`
			select id, what from next_partner.home_update
			where created_at >= '2026-04-01T00:00Z'::timestamptz
			order by created_at desc, id
		`.execute(tx);
		return rows;
	});
	assert.deepEqual(joeRows, [
		{
			id: missingChecklistUpdate,
			what: "A deal checklist item is due. Open the deal checklist for details.",
		},
		{ id: liveChecklistUpdate, what: "Review draft lease" },
		{ id: normalUpdate, what: "Needs partner attention" },
	]);

	const dellRows = await nextPartnerRead(door.readerUrl, "dell", async (tx) => {
		const { rows } = await sql<{ id: string; what: string }>`
			select id, what from next_partner.home_update
			where created_at >= '2026-04-01T00:00Z'::timestamptz
			order by created_at desc, id
		`.execute(tx);
		return rows;
	});
	assert.deepEqual(dellRows, [{ id: dellUpdate, what: "Only for Blair" }]);
}

test("fresh schema installs all screen query indexes and projects next_partner.home_update directly", async () => {
	const found = await existingIndexes();
	for (const expected of EXPECTED_INDEXES) {
		assert.equal(
			found.get(expected.name),
			expected.table,
			`Expected index ${expected.name} on next.${expected.table}`,
		);
	}

	const {
		rows: [view],
	} = await door.db.query<{
		definition: string;
		options: string[] | null;
	}>(
		`select pg_get_viewdef('next_partner.home_update'::regclass) as definition,
			reloptions as options
		from pg_class where oid = 'next_partner.home_update'::regclass`,
	);
	assert.ok(view);
	assert.ok(
		view.options?.includes("security_barrier=true"),
		"next_partner.home_update keeps security_barrier = true",
	);
	assert.doesNotMatch(
		view.definition,
		/jsonb_populate_record/i,
		"next_partner.home_update does not wrap rows in jsonb_populate_record",
	);

	const { rows: columns } = await door.db.query<{ attname: string }>(
		`select attname from pg_attribute
		where attrelid = 'next_partner.home_update'::regclass
			and attnum > 0 and not attisdropped
		order by attnum`,
	);
	assert.deepEqual(
		columns.map(({ attname }) => attname),
		[...EXPECTED_HOME_UPDATE_COLUMNS],
	);
});

test("next_partner.home_update pushes down user_id and feed cursor into home_update_user_feed and preserves partner rows", async () => {
	await assertHomeUpdatePushdownAndRows();
});

test("every new index is chosen by PostgreSQL for its hot screen query", async () => {
	const queries: ReadonlyArray<{
		index: string;
		sql: string;
		params?: unknown[];
	}> = [
		{
			index: "activity_about_by_deal",
			sql: "select activity_id from activity_about where deal_id = $1",
			params: [deal],
		},
		{
			index: "next_step_by_deal",
			sql: "select id from next_step where deal_id = $1",
			params: [deal],
		},
		{
			index: "next_step_by_owner_status",
			sql: "select id from next_step where owner_party_id = $1 and status = 'open'",
			params: [joe],
		},
		{
			index: "proposal_by_deal_status",
			sql: "select id from proposal where deal_id = $1 and status = 'pending'",
			params: [deal],
		},
		{
			index: "proposal_by_next_step",
			sql: "select id from proposal where next_step_id = $1",
			params: [liveStep],
		},
		{
			index: "critical_date_by_deal",
			sql: "select id from critical_date where deal_id = $1",
			params: [deal],
		},
		{
			index: "home_update_user_feed",
			sql: "select id from home_update where user_id = $1 order by created_at desc, id limit 20",
			params: [joe],
		},
		{
			index: "change_changed_at",
			sql: "select id from change where (changed_at, id) < (now(), 999999) order by changed_at desc, id desc limit 20",
		},
		{
			index: "imported_change_changed_at",
			sql: "select id from imported_change where (changed_at, id) < (now(), $1::uuid) order by changed_at desc, id desc limit 20",
			params: [deal],
		},
		{
			index: "change_record_deal",
			sql: "select id from change where table_name = 'deal_phase_change' and record ->> 'deal_id' = $1::text",
			params: [deal],
		},
		{
			index: "doc_turn_active_by_owner",
			sql: "select id from doc_turn where owner_user_id = $1 and state in ('queued', 'working')",
			params: [joe],
		},
		{
			index: "doc_judgment_job_active_by_owner",
			sql: "select id from doc_judgment_job where owner_user_id = $1 and state in ('queued', 'working')",
			params: [joe],
		},
	];

	for (const { index, sql: query, params } of queries) {
		const plan = await explainAdmin(query, params);
		assert.match(
			plan,
			new RegExp(`\\b${index}\\b`),
			`Expected ${index} in plan:\n${plan}`,
		);
	}
});

test("migration upgrades an older database and is idempotent when applied twice", async () => {
	const migration = await readSchema("add-screen-query-indexes.sql");
	// Safe on a fresh database that already includes the indexes and view.
	await door.db.query(migration);

	const dropList = EXPECTED_INDEXES.map(({ name }) => `next.${name}`).join(
		", ",
	);
	await door.db.query(`begin;
		drop index if exists ${dropList};
		create or replace view next_partner.home_update with (security_barrier = true) as
			select visible.* from next.home_update u left join next.next_step s on s.deal_id = u.deal_id
				and 'deal-item:' || s.id = u.checklist_item_ref
			cross join lateral jsonb_populate_record(u, jsonb_build_object('what',
				case when u.checklist_item_ref like 'deal-item:%' and s.id is null
					then 'A deal checklist item is due. Open the deal checklist for details.'
					else u.what end)) visible
			where u.user_id = nullif(current_setting('engine.user_id', true), '')::uuid;
		commit;`);

	const beforePlan = await nextPartnerRead(
		door.readerUrl,
		"joe",
		async (tx) => {
			await sql`set local enable_seqscan = off`.execute(tx);
			const { rows } = await sql<{ "QUERY PLAN": string }>`
				explain (costs off)
				select id, what from next_partner.home_update
				where read_at is null
				order by created_at desc, id
				limit 20
			`.execute(tx);
			return rows.map((row) => row["QUERY PLAN"]).join("\n");
		},
	);
	assert.match(
		beforePlan,
		/jsonb_populate_record/,
		"Legacy view reproduces the jsonb_populate_record scan barrier before migration",
	);

	await door.db.query(migration);
	await door.db.query(migration);

	const found = await existingIndexes();
	for (const expected of EXPECTED_INDEXES) {
		assert.equal(found.get(expected.name), expected.table);
	}

	const {
		rows: [privs],
	} = await door.db.query<{ reader: boolean; writer: boolean }>(
		`select has_table_privilege('engine_reader', 'next_partner.home_update', 'SELECT') as reader,
			has_table_privilege('engine', 'next_partner.home_update', 'SELECT') as writer`,
	);
	assert.deepEqual(privs, { reader: true, writer: true });

	await assertHomeUpdatePushdownAndRows();
});

test("migration upgrades Staging and Production home_update column order in place while next_partner.change depends on it", async () => {
	const staged = copyTest();
	await staged.setup();
	try {
		const { db } = staged;
		const dropList = EXPECTED_INDEXES.map(({ name }) => `next.${name}`).join(
			", ",
		);
		await db.query(`
			do $$
			declare
				change_view text := pg_get_viewdef('next_partner.change');
			begin
				drop index if exists ${dropList};
				drop view next_partner.change, next_partner.home_update;
				drop table next.partner_push_event, next.deal_watch_delivery;
				drop table next.doc_skill_push_event, next.home_mark, next.home_update;

				-- Staging and Production added held_until after stamp columns via ALTER TABLE.
				create table next.home_update (
					id uuid primary key default gen_random_uuid(),
					user_id uuid not null references next.app_user,
					deal_id uuid references next.deal,
					kind text not null default 'update',
					what text not null,
					checklist_item_ref text,
					due_on date,
					property_id uuid references next.property,
					created_at timestamptz not null default now(),
					read_at timestamptz
				);
				alter table next.home_update
					add changed_by_user_id uuid references next.app_user,
					add changed_by_job text references next.job,
					add changed_for_user_id uuid references next.app_user,
					add changed_at timestamptz not null;
				alter table next.home_update add column held_until timestamptz;
				alter table next.home_update
					add column lead_id uuid,
					add column vendor_id uuid,
					add column doc_conversation_id uuid,
					add column doc_turn_id uuid,
					add column doc_child_job_id uuid,
					add column event_key uuid,
					add column lead_role text generated always as ('lead') stored,
					add column vendor_role text generated always as ('vendor') stored;

				create view next_partner.home_update with (security_barrier = true) as
					select visible.* from next.home_update u left join next.next_step s on s.deal_id = u.deal_id
						and 'deal-item:' || s.id = u.checklist_item_ref
					cross join lateral jsonb_populate_record(u, jsonb_build_object('what',
						case when u.checklist_item_ref like 'deal-item:%' and s.id is null
							then 'A deal checklist item is due. Open the deal checklist for details.'
							else u.what end)) visible
					where u.user_id = nullif(current_setting('engine.user_id', true), '')::uuid;
				execute 'create view next_partner.change with (security_barrier = true) as ' || change_view;
			end $$;
			grant select on next_partner.home_update to engine, engine_reader;
			grant select on next_partner.change to engine_reader;
		`);

		await assert.rejects(
			db.query("drop view next_partner.home_update"),
			{ code: "2BP01" },
			"next_partner.change must block DROP VIEW so migration replaces in place",
		);

		const migration = await readSchema("add-screen-query-indexes.sql");
		await db.query(migration);
		await db.query(migration);

		const { rows: columns } = await db.query<{ attname: string }>(
			`select attname from pg_attribute
			where attrelid = 'next_partner.home_update'::regclass
				and attnum > 0 and not attisdropped
			order by attnum`,
		);
		assert.deepEqual(
			columns.map(({ attname }) => attname),
			[...EXPECTED_HOME_UPDATE_COLUMNS],
		);
		assert.equal(columns[9]?.attname, "read_at");
		assert.equal(columns[14]?.attname, "held_until");

		const {
			rows: [view],
		} = await db.query<{ definition: string; options: string[] | null }>(
			`select pg_get_viewdef('next_partner.home_update'::regclass) as definition,
				reloptions as options
			from pg_class where oid = 'next_partner.home_update'::regclass`,
		);
		assert.ok(view);
		assert.ok(view.options?.includes("security_barrier=true"));
		assert.doesNotMatch(view.definition, /jsonb_populate_record/i);

		const {
			rows: [privs],
		} = await db.query<{ reader: boolean; writer: boolean }>(
			`select has_table_privilege('engine_reader', 'next_partner.home_update', 'SELECT') as reader,
				has_table_privilege('engine', 'next_partner.home_update', 'SELECT') as writer`,
		);
		assert.deepEqual(privs, { reader: true, writer: true });
	} finally {
		await staged.cleanup();
	}
});
