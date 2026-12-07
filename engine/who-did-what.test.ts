import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, mock, test } from "node:test";
import { asAdmin, dropTestDatabase } from "../scripts/test-database.ts";
import { isArguments } from "./save-door.ts";
import { doorTest } from "./test-door.ts";
import { closeTestPools } from "./test-pool.ts";

function feedTest(registerCleanup: (cleanup: () => Promise<void>) => void) {
	const created = new Set<"database" | "writer" | "reader">();
	const feed = doorTest({ created: (resource) => created.add(resource) });
	const database = new URL(feed.connectionString).pathname.slice(1);
	const writer = new URL(feed.writerUrl).username;
	const reader = new URL(feed.readerUrl).username;
	registerCleanup(async () => {
		mock.restoreAll();
		await feed.db.end();
		await closeTestPools(database);
		if (created.has("database")) await dropTestDatabase(database);
		if (created.has("writer")) await asAdmin(`drop role ${writer}`);
		if (created.has("reader")) await asAdmin(`drop role ${reader}`);
	});
	return feed;
}

const { db, setup, request } = feedTest(after);
const alex = randomUUID();
const blair = randomUUID();
const deal = randomUUID();
const step = randomUUID();
const imported = randomUUID();
// Old history a copy rerun brings in after an engine save, dated a microsecond after it.
const rerun = randomUUID();
const ignored = randomUUID();
const automated = randomUUID();
const clinic = randomUUID();
// An old job that ran under a partner's sign-in.
const signedIn = randomUUID();
const flagged = [randomUUID(), randomUUID(), randomUUID()];
const meeting = randomUUID();
// A partner's meeting note, which the copy writes with its own cause.
const note = randomUUID();
const joe = { user: "joe" };
const dell = { user: "dell" };
const as = (user: string, statement: string) =>
	db.query(
		`select set_config('engine.user_id', '${user}', true); ${statement}`,
	);
const agentFor = (user: string, statement: string) =>
	as(user, `select set_config('engine.job', 'agent', true); ${statement}`);

before(async () => {
	await setup();
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${alex}', 'person', 'Alex Example'), ('${blair}', 'person', 'Blair Example');
		insert into app_user (id, slug, is_account_partner) values ('${alex}', '${joe.user}', true), ('${blair}', '${dell.user}', true);
		insert into phase values ('loi', 'LOI');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Dental', '${alex}');
		insert into party (id, kind, name) values ('${clinic}', 'company', 'Example Clinic');
		insert into deal (id, name, owner_user_id) select id, 'Example Ortho ' || n, '${alex}' from unnest('{${flagged}}'::uuid[]) with ordinality f(id, n);
		insert into activity (id, kind, happened_at) values ('${meeting}', 'meeting', '2001-01-04T15:00Z');
		insert into activity_about (activity_id, deal_id) values ('${meeting}', '${deal}');
		set local role none;
		alter table imported_change disable trigger stamp_imported_change;
		insert into imported_change (id, table_name, record, old_value_absent, new_value_absent, field, source_event, changed_by_user_id, changed_at)
		select id, 'deal', '{"id":"${deal}"}', false, false, field,
			jsonb_build_object('id', id, 'verb', 'update-deal', 'cause', 'human_stated', 'actor_id', 'example'),
			'${blair}', '2001-01-01T15:00Z'
		from (values ('${imported}'::uuid, 'owner_user_id'), ('${ignored}'::uuid, 'salesforce_id')) v(id, field);
		insert into imported_change (id, table_name, record, old_value_absent, new_value_absent, field, source_event, changed_by_job, changed_at)
		values ('${automated}', 'deal', '{"id":"${deal}"}', false, false, 'owner_user_id',
			jsonb_build_object('id', '${automated}'::uuid, 'verb', 'set-lead', 'cause', 'automation_job', 'actor_id', 'example'),
			'old_system', '2001-01-02T15:00Z');
		insert into imported_change (id, table_name, record, old_value_absent, new_value_absent, field, source_event, changed_by_user_id, changed_at)
		values ('${signedIn}', 'client', '{"party_id":"${clinic}"}', false, false, 'status',
			jsonb_build_object('id', '${signedIn}'::uuid, 'verb', 'update-client', 'cause', 'automation_job', 'actor_id', 'example'),
			'${blair}', '2001-01-03T15:00Z');
		insert into imported_change (id, table_name, record, old_value_absent, new_value_absent, field, source_event, changed_by_user_id, changed_at)
		values ('${note}', 'activity', '{"id":"${meeting}"}', true, false, 'summary',
			jsonb_build_object('id', '${note}'::uuid, 'verb', 'import-meeting-edit', 'cause', 'old_system_import', 'actor_id', 'example'),
			'${blair}', '2001-01-04T15:00Z');
		alter table imported_change enable trigger stamp_imported_change;
		commit;`);
	await as(alex, `update deal set closed_value = 1200000 where id = '${deal}'`);
	await db.query(`begin; set local role none;
		alter table imported_change disable trigger stamp_imported_change;
		insert into imported_change (id, table_name, record, old_value_absent, new_value_absent, field, source_event, changed_by_user_id, changed_at)
		values ('${rerun}', 'deal', '{"id":"${deal}"}', false, false, 'needs_attention',
			jsonb_build_object('id', '${rerun}'::uuid, 'verb', 'update-deal', 'cause', 'human_stated', 'actor_id', 'example'),
			'${alex}', (select max(changed_at) + interval '1 microsecond' from change where new_value ? 'closed_value'));
		alter table imported_change enable trigger stamp_imported_change;
		commit;`);
	await as(
		alex,
		`insert into next_step (id, what, deal_id) values ('${step}', 'Call the landlord', '${deal}')`,
	);
	await agentFor(
		alex,
		`insert into deal_phase_change (deal_id, happened_at, phase) values ('${deal}', now(), 'loi')`,
	);
	await agentFor(
		alex,
		`update deal set needs_attention = true where id = any('{${flagged}}')`,
	);
	await as(
		blair,
		`update next_step set hold_until = '2001-03-01' where id = '${step}'`,
	);
	await as(
		blair,
		`update next_step set resolution = 'done', done_at = now() where id = '${step}'`,
	);
	await as(
		blair,
		`insert into user_preference (user_id, time_zone) values ('${blair}', 'America/Chicago')`,
	);
	await as(
		alex,
		`insert into next_step (what, deal_id, resolution, done_at)
			select 'Example step ' || n, '${deal}', 'done', now() from generate_series(1, 55) n`,
	);
});

type Change = Record<string, unknown>;

async function page(caller: typeof joe, before?: string, read = request) {
	const query =
		before === undefined ? "" : `?before=${encodeURIComponent(before)}`;
	const response = await read(caller, `updates/changes${query}`, {
		method: "GET",
	});
	assert.equal(response.status, 200);
	const body: unknown = await response.json();
	assert.ok(isArguments(body) && Array.isArray(body.changes));
	const next = body.next_before;
	assert.ok(next === null || typeof next === "string");
	return { changes: body.changes.filter(isArguments), next };
}

async function everything(caller: typeof joe) {
	const pages: Change[][] = [];
	let next: string | null | undefined;
	do {
		const read = await page(caller, next ?? undefined);
		pages.push(read.changes);
		next = read.next;
	} while (next);
	return pages;
}

test("Who did what pages newest first through native and imported history", async () => {
	const pages = await everything(joe);
	assert.deepEqual(
		pages.map((p) => p.length),
		[50, 15],
	);
	const all = pages.flat();
	assert.equal(new Set(all.map((c) => c.id)).size, all.length);
	const times = all.map((c) => Date.parse(String(c.changed_at)));
	assert.deepEqual(
		times,
		[...times].sort((a, b) => b - a),
	);
	assert.equal(all.at(-1)?.id, `imported:${imported}`);
	const at = (what: unknown) => all.findIndex((c) => c.what === what);
	const between = at("changed the deal's attention flag");
	assert.ok(at("added a next step: Call the landlord") < between);
	assert.ok(between < at("set the deal value to $1,200,000"));
});

test("Each change says who changed which record, what changed, and where to open it", async () => {
	const all = (await everything(joe)).flat();
	const said = (what: string) => all.find((c) => c.what === what);
	assert.partialDeepStrictEqual(said("set the deal value to $1,200,000"), {
		who: "Alex Example",
		job: null,
		record: "Example Dental",
		open_url: `/deals?deal=${deal}`,
	});
	assert.partialDeepStrictEqual(said("added a next step: Call the landlord"), {
		who: "Alex Example",
		open_url: `/deals?deal=${deal}&focus=next-step&step=${step}`,
	});
	assert.partialDeepStrictEqual(
		said("finished the next step: Call the landlord"),
		{ who: "Blair Example" },
	);
	assert.partialDeepStrictEqual(said("moved the deal to LOI"), {
		who: null,
		job: "agent",
	});
	assert.partialDeepStrictEqual(said("changed the deal owner"), {
		id: `imported:${imported}`,
		who: "Blair Example",
		record: "Example Dental",
		changed_at: "2001-01-01T15:00:00.000Z",
	});
	assert.partialDeepStrictEqual(said("added a note"), {
		id: `imported:${note}`,
		who: "Blair Example",
		job: null,
		record: "Example Dental",
	});
});

test("Copies, the old system's own automations, internal fields and a partner's private settings stay out, for either partner", async () => {
	const seen = async (caller: typeof joe) =>
		(await everything(caller)).flat().map((c) => c.what);
	const forJoe = await seen(joe);
	assert.equal(forJoe.length, 65);
	assert.ok(!forJoe.includes("opened the deal"));
	const ids = (await everything(joe)).flat().map((c) => c.id);
	assert.ok(!ids.includes(`imported:${automated}`));
	assert.ok(!ids.includes(`imported:${signedIn}`));
	assert.ok(
		forJoe.every((what) => typeof what === "string" && what.length > 0),
	);
	assert.deepEqual(await seen(dell), forJoe);
});

test("A job's same change to several deals shows once for each deal", async () => {
	const all = (await everything(joe)).flat();
	const flags = all.filter((c) => c.what === "flagged the deal for attention");
	assert.deepEqual(flags.map((c) => c.record).sort(), [
		"Example Ortho 1",
		"Example Ortho 2",
		"Example Ortho 3",
	]);
	assert.ok(all.every((c) => !("count" in c)));
});

test("A malformed cursor is refused", async () => {
	const response = await request(joe, "updates/changes?before=soon", {
		method: "GET",
	});
	assert.equal(response.status, 400);
});

test("The changes feed refuses ambiguous and unknown query fields", async () => {
	for (const query of [
		"scope=partner&scope=partner",
		"before=first&before=second",
		"owner=example",
	]) {
		const response = await request(joe, `updates/changes?${query}`, {
			method: "GET",
		});
		assert.equal(response.status, 400, query);
	}
});

test("A failed feed setup drops its database and any created role", async (t) => {
	const feed = feedTest((cleanup) => t.after(cleanup));
	const database = new URL(feed.connectionString).pathname.slice(1);
	const writer = new URL(feed.writerUrl).username;
	const reader = new URL(feed.readerUrl).username;
	await asAdmin(`create role ${reader}`);
	t.after(() => asAdmin(`drop role ${reader}`));
	await assert.rejects(feed.setup(), { code: "42710" });
	t.after(async () => {
		const { rows } = await db.query<{ remains: boolean }>(
			`select exists (select 1 from pg_database where datname = $1)
				or exists (select 1 from pg_roles where rolname = $2) as remains`,
			[database, writer],
		);
		assert.equal(rows[0]?.remains, false);
	});
});

test("Who did what follows recorded time across pages when engine IDs disagree", async (t) => {
	const feed = feedTest((cleanup) => t.after(cleanup));
	await feed.setup();
	const lowerImportId = "00000000-0000-4000-8000-000000001001";
	const higherImportId = "00000000-0000-4000-8000-000000001002";
	const newestImport = "00000000-0000-4000-8000-000000001003";
	const boundary = "2001-01-05T15:00:00.123456Z";
	// The first older engine rows are one microsecond behind the boundary.
	await feed.db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${alex}', 'person', 'Alex Example');
		insert into app_user (id, slug, is_account_partner) values ('${alex}', '${joe.user}', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Dental', '${alex}');
		set constraints all immediate;
		alter table change disable trigger stamp_change;
		insert into change (id, table_name, record, action, old_value, new_value, changed_by_user_id, changed_at)
		overriding system value
		select id, 'deal', '{"id":"${deal}"}', 'update', jsonb_build_object('closed_value', id - 1),
			jsonb_build_object('closed_value', id), '${alex}', case
				when id = 1001 then '2001-01-05T15:00:03Z'::timestamptz
				when id <= 1047 then '2001-01-05T15:00:01Z'::timestamptz
				when id <= 1050 then '${boundary}'::timestamptz
				else '2001-01-05T15:00:00.123455Z'::timestamptz
			end
		from generate_series(1001, 1055) id;
		alter table change enable trigger stamp_change;
		alter table imported_change disable trigger stamp_imported_change;
		insert into imported_change (id, table_name, record, old_value_absent, new_value_absent, field, source_event, changed_by_user_id, changed_at)
		select id, 'deal', '{"id":"${deal}"}', false, false, 'closed_value',
			jsonb_build_object('id', id, 'verb', 'update-deal', 'cause', 'human_stated', 'actor_id', 'example'),
			'${alex}', changed_at
		from (values
			('${lowerImportId}'::uuid, '${boundary}'::timestamptz),
			('${higherImportId}'::uuid, '${boundary}'::timestamptz),
			('${newestImport}'::uuid, '2001-01-05T15:00:02Z'::timestamptz)) v(id, changed_at);
		alter table imported_change enable trigger stamp_imported_change;
		commit;`);

	const first = await page(joe, undefined, feed.request);
	assert.ok(first.next);
	const second = await page(joe, first.next, feed.request);
	const firstIds = [
		"change:1001",
		`imported:${newestImport}`,
		...Array.from({ length: 46 }, (_, index) => `change:${1047 - index}`),
		"change:1050",
		"change:1049",
	];
	const secondIds = [
		"change:1048",
		`imported:${higherImportId}`,
		`imported:${lowerImportId}`,
		"change:1055",
		"change:1054",
		"change:1053",
		"change:1052",
		"change:1051",
	];
	assert.deepEqual(
		first.changes.map((change) => change.id),
		firstIds,
	);
	assert.deepEqual(
		second.changes.map((change) => change.id),
		secondIds,
	);
	assert.equal(second.next, null);
});

test("Your partner filters recorded identities before paging tied native and imported rows", async (t) => {
	const feed = feedTest((cleanup) => t.after(cleanup));
	await feed.setup();
	const tied = "2001-01-01T15:00:00.123456Z";
	await feed.db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${alex}', 'person', 'Same Example Name'), ('${blair}', 'person', 'Same Example Name');
		insert into app_user (id, slug, is_account_partner) values ('${alex}', '${joe.user}', true), ('${blair}', '${dell.user}', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Dental', '${alex}');
		select set_config('engine.job', '', true), set_config('engine.user_id', '${blair}', true);
		insert into next_step (what, deal_id, resolution, done_at)
		select 'Counterpart step ' || n, '${deal}', 'done', '${tied}' from generate_series(1, 52) n;
		select set_config('engine.user_id', '${alex}', true);
		insert into next_step (what, deal_id, resolution, done_at)
		select 'Viewer step ' || n, '${deal}', 'done', now() from generate_series(1, 52) n;
		select set_config('engine.job', 'agent', true), set_config('engine.user_id', '${blair}', true);
		insert into next_step (what, deal_id, resolution, done_at)
		select 'Sponsored job step ' || n, '${deal}', 'done', now() from generate_series(1, 52) n;
		set constraints all immediate;
		alter table change disable trigger stamp_change;
		update change set changed_at = '${tied}' where new_value ->> 'what' like 'Counterpart step %';
		alter table change enable trigger stamp_change;
		alter table imported_change disable trigger stamp_imported_change;
		with events as materialized (
			select gen_random_uuid() as id, cause, changed_at, actor
			from (values ('human_stated', '${tied}'::timestamptz, '${blair}'::uuid),
				('automation_job', now(), '${blair}'),
				('human_stated', now() - interval '1 hour', '${alex}')) source(cause, changed_at, actor)
			cross join generate_series(1, 52)
		)
		insert into imported_change (id, table_name, record, old_value_absent, new_value_absent, field, source_event, changed_by_user_id, changed_at)
		select id, 'deal', '{"id":"${deal}"}', false, false, 'owner_user_id',
			jsonb_build_object('id', id, 'verb', 'update-deal', 'cause', cause, 'actor_id', 'example'),
			actor, changed_at
		from events;
		alter table imported_change enable trigger stamp_imported_change;
		commit;`);
	const native = await feed.db.query(`select 'change:' || id as key from change
		where changed_at = '${tied}' order by id desc`);
	const imported =
		await feed.db.query(`select 'imported:' || id as key from imported_change
		where changed_at = '${tied}' order by id desc`);
	const expected = [...native.rows, ...imported.rows].map((r) => String(r.key));
	assert.equal(expected.length, 104);
	const read: typeof request = (caller, path, init, bindings) =>
		feed.request(
			caller,
			`${path}${path.includes("?") ? "&" : "?"}scope=partner`,
			init,
			bindings,
		);
	const seen: string[] = [];
	let before: string | undefined;
	for (const count of [50, 50, 4]) {
		const result = await page(joe, before, read);
		assert.equal(result.changes.length, count);
		assert.ok(
			result.changes.every(
				(r) => r.who === "Same Example Name" && r.job === null,
			),
		);
		seen.push(...result.changes.map((r) => String(r.id)));
		before = result.next ?? undefined;
	}
	assert.equal(before, undefined);
	assert.deepEqual(seen, expected);
	const other = await page(dell, undefined, read);
	assert.equal(other.changes.length, 50);
	assert.ok(
		other.changes.every((r) =>
			String(r.what).startsWith("added a next step: Viewer step "),
		),
	);
	assert.ok(other.next);
	const unscoped = await feed.request(
		joe,
		`updates/changes?before=${other.next}`,
		{ method: "GET" },
	);
	assert.equal(unscoped.status, 400);
	const all = await page(joe, undefined, feed.request);
	assert.ok(all.changes.some((r) => r.job === "agent"));
	assert.ok(all.next);
	const scoped = await read(joe, `updates/changes?before=${all.next}`, {
		method: "GET",
	});
	assert.equal(scoped.status, 400);
});
