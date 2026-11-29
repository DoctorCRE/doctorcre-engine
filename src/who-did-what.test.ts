import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, type TestContext, test } from "node:test";
import { isArguments } from "./save-door.ts";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, request } = doorTest();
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
		insert into app_user (id, slug) values ('${alex}', '${joe.user}'), ('${blair}', '${dell.user}');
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
after(cleanup);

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
	assert.ok(body.changes.every(isArguments));
	return { changes: body.changes, next };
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

async function pagingFixture(t: TestContext, engineTimes: readonly string[]) {
	const fixture = doorTest();
	await fixture.setup();
	t.after(fixture.cleanup);
	await fixture.db.query(`begin;
		-- Check foreign keys immediately so the stamp trigger can be restored.
		set constraints all immediate;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${alex}', 'person', 'Alex Example');
		insert into app_user (id, slug) values ('${alex}', '${joe.user}');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Dental', '${alex}');
		alter table change disable trigger stamp_change;
		insert into change (id, table_name, record, action, old_value, new_value, changed_by_user_id, changed_at)
			overriding system value
			select 1000 + n, 'deal', '{"id":"${deal}"}', 'update', '{"closed_value":1}', '{"closed_value":2}', '${alex}', changed_at
			from unnest('{${engineTimes}}'::timestamptz[]) with ordinality history(changed_at, n);
		alter table change enable trigger stamp_change;
		commit;`);
	const addImported = (changedAt: string, ...ids: string[]) =>
		fixture.db.query(`begin;
			alter table imported_change disable trigger stamp_imported_change;
			insert into imported_change (id, table_name, record, old_value_absent, new_value_absent, field, source_event, changed_by_user_id, changed_at)
			select id, 'deal', '{"id":"${deal}"}', false, false, 'closed_value',
				jsonb_build_object('id', id, 'verb', 'update-deal', 'cause', 'human_stated', 'actor_id', 'example'),
				'${alex}', '${changedAt}'
			from unnest('{${ids}}'::uuid[]) id;
			alter table imported_change enable trigger stamp_imported_change;
			commit;`);
	return {
		read: (before?: string) => page(joe, before, fixture.request),
		addImported,
	};
}

const descendingEngineIds = (first: number, last: number) =>
	Array.from(
		{ length: first - last + 1 },
		(_, index) => `change:${first - index}`,
	);

test("Updates pages by timestamp across both histories and keeps ties in order", async (t) => {
	const tiedAt = "2001-01-01T15:00:00Z";
	const middle = "00000000-0000-4000-8000-000000000003";
	const tiedLow = "00000000-0000-4000-8000-000000000001";
	const tiedHigh = "00000000-0000-4000-8000-000000000002";
	const { read, addImported } = await pagingFixture(t, [
		"2001-01-01T15:04:00Z", // 1001
		...Array<string>(23).fill("2001-01-01T15:03:00Z"), // 1002–1024
		...Array<string>(23).fill("2001-01-01T15:01:00Z"), // 1025–1047
		tiedAt, // 1048
		tiedAt, // 1049
		...Array<string>(5).fill("2001-01-01T14:59:00Z"), // 1050–1054
	]);
	await addImported("2001-01-01T15:02:00Z", middle);
	await addImported(tiedAt, tiedLow, tiedHigh);

	const first = await read();
	assert.ok(first.next);
	const second = await read(first.next);
	assert.deepEqual(
		first.changes.map(({ id }) => id),
		[
			"change:1001",
			...descendingEngineIds(1024, 1002),
			`imported:${middle}`,
			...descendingEngineIds(1047, 1025),
			"change:1049",
			"change:1048",
		],
	);
	assert.deepEqual(
		second.changes.map(({ id }) => id),
		[
			`imported:${tiedHigh}`,
			`imported:${tiedLow}`,
			...descendingEngineIds(1054, 1050),
		],
	);
	assert.equal(second.next, null);
});

test("Updates resumes within a millisecond after a newer import arrives", async (t) => {
	const olderImport = "00000000-0000-4000-8000-000000000001";
	const newImport = "00000000-0000-4000-8000-000000000002";
	const { read, addImported } = await pagingFixture(t, [
		"2001-01-01T15:01:00.123900Z", // 1001
		...Array<string>(49).fill("2001-01-01T15:02:00Z"), // 1002–1050
		"2001-01-01T15:01:00.123100Z", // 1051
	]);
	await addImported("2001-01-01T15:00:00Z", olderImport);

	const first = await read();
	assert.deepEqual(
		first.changes.map(({ id }) => id),
		[...descendingEngineIds(1050, 1002), "change:1001"],
	);
	assert.ok(first.next);
	await addImported("2001-01-01T15:03:00Z", newImport);
	const second = await read(first.next);
	assert.equal((await read()).changes[0]?.id, `imported:${newImport}`);
	assert.deepEqual(
		second.changes.map(({ id }) => id),
		["change:1051", `imported:${olderImport}`],
	);
	assert.equal(second.next, null);
	assert.equal(first.changes.at(-1)?.changed_at, "2001-01-01T15:01:00.123Z");
	assert.equal(second.changes[0]?.changed_at, first.changes.at(-1)?.changed_at);
});
