import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "kysely";
import { doorTest } from "../test-door.ts";
import { planNodes, readWithPlans } from "../test-read-plan.ts";
import { readNextCalendarDates } from "./calendar.ts";

const { db, setup, cleanup, readerUrl } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const joe = id(1);
const dell = id(2);
const client = id(3);
const lead = id(4);
const vendor = id(5);
const building = id(6);
const noHistoryStep = id(50);
const editedStep = id(51);
const leadStep = id(52);
const vendorStep = id(53);
const buildingStep = id(54);
const calendarDate = id(60);
const planTarget = "2026-01-22";
const now = "2026-01-15T15:00:00Z";

before(async () => {
	await setup();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into phase values ('research', 'Research'), ('closed', 'Closed');
		insert into role values ('client', 'Client'), ('lead', 'Lead'), ('vendor', 'Vendor');
		insert into stage (role, slug, label) values ('lead', 'new', 'New');
		insert into how_found values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values
			('${joe}', 'person', 'Example Partner One', null),
			('${dell}', 'person', 'Example Partner Two', null),
			('${client}', 'company', 'Example Client Co', 'referral'),
			('${lead}', 'company', 'Example Lead Co', 'referral'),
			('${vendor}', 'company', 'Example Vendor Co', null);
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into party_role (party_id, role, stage) values
			('${client}', 'client', null),
			('${lead}', 'lead', 'new'),
			('${vendor}', 'vendor', null);
		insert into client (party_id, owner_user_id) values ('${client}', '${joe}');
		insert into property (id, name, address) values
			('${building}', 'Example Tower', '100 Example Ave');

		insert into deal (id, name, owner_user_id)
			select md5('example-cal-deal-' || n)::uuid, 'Example Deal ' || n,
				case when n % 2 = 0 then '${joe}'::uuid else '${dell}'::uuid end
			from generate_series(1, 25) n;
		insert into deal_phase_change (deal_id, happened_at, phase)
			select md5('example-cal-deal-' || n)::uuid, '2026-01-01T12:00:00Z', 'research'
			from generate_series(1, 25) n;
		insert into deal_kind values ('lease', 'Lease');
		update deal set kind = 'lease' where id = md5('example-cal-deal-2')::uuid;
		select write_deal_plan_date(md5('example-cal-deal-2')::uuid, 'requirements', '${planTarget}');
		insert into critical_date (id, deal_id, kind, due_on, source)
			values ('${calendarDate}', md5('example-cal-deal-2')::uuid, 'loi_expiry', '2026-01-23', 'Example date');
		insert into next_step (id, deal_id, owner_party_id, what, due_on, hold_until)
			select md5('example-cal-step-' || n)::uuid, md5('example-cal-deal-' || n)::uuid,
				case when n % 2 = 0 then '${joe}'::uuid else '${dell}'::uuid end,
				'Example step ' || n, date '2026-01-12' + (n % 10), date '2026-01-10'
			from generate_series(1, 25) n;
		insert into next_step (id, deal_id, party_id, property_id, owner_party_id, what, due_on, hold_until) values
			('${noHistoryStep}', md5('example-cal-deal-1')::uuid, null, null, '${joe}', 'Step without change history', '2026-01-16', '2026-01-10'),
			('${editedStep}', md5('example-cal-deal-2')::uuid, null, null, '${dell}', 'Step before edit', '2026-01-17', '2026-01-10'),
			('${leadStep}', null, '${lead}', null, '${joe}', 'Call lead', '2026-01-18', '2026-01-10'),
			('${vendorStep}', null, '${vendor}', null, '${dell}', 'Call vendor', '2026-01-19', '2026-01-10'),
			('${buildingStep}', null, null, '${building}', '${joe}', 'Check building', '2026-01-20', '2026-01-10');
		-- Completed steps add realistic change-table history that should not trigger per-row scans.
		insert into next_step (id, deal_id, owner_party_id, what, due_on, resolution)
			select md5('example-done-step-' || n)::uuid, md5('example-cal-deal-' || ((n % 25) + 1))::uuid,
				'${joe}', 'Completed step ' || n, date '2025-12-01', 'done'
			from generate_series(1, 200) n;
		set local engine.job = '';
		set local engine.user_id = '${dell}';
		update next_step set what = 'Step after first edit' where id = '${editedStep}';
		update next_step set what = 'Step after second edit' where id = '${editedStep}';
		delete from change where table_name = 'next_step'
			and record = jsonb_build_object('id', '${noHistoryStep}'::uuid);
		commit;
		analyze;`);
});

after(async () => {
	await db.query("rollback");
	await cleanup();
});

test("Calendar steps batch change max(id) lookups in a single pass with exact change_id parity", async () => {
	const joeRun = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readNextCalendarDates(tx, joe, now),
		(statement) => /^\s*(with|select)\b/i.test(statement.sql),
	);
	assert.ok("next_steps" in joeRun.result);
	assert.equal(joeRun.result.next_steps.length, 30);

	const changeScans = joeRun.plans.flatMap((plan) =>
		[...planNodes(plan)].filter((node) => node["Relation Name"] === "change"),
	);
	const totalChangeLoops = changeScans.reduce(
		(sum, node) => sum + node["Actual Loops"],
		0,
	);
	assert.ok(
		changeScans.length > 0 && totalChangeLoops <= 1,
		`expected 1 batched change scan loop across 30 steps, got ${totalChangeLoops} (${JSON.stringify(changeScans.map((n) => ({ type: n["Node Type"], loops: n["Actual Loops"], hit: n["Shared Hit Blocks"] })))})`,
	);

	const { rows: expectedRows } = await db.query<{
		id: string;
		change_id: number;
	}>(`
		select s.id,
			coalesce((select max(c.id) from change c
				where c.table_name = 'next_step' and c.record = jsonb_build_object('id', s.id)), 0)::int as change_id
		from next_step s
		where s.status = 'open'
	`);
	const expected = new Map(expectedRows.map((row) => [row.id, row.change_id]));
	for (const step of joeRun.result.next_steps) {
		assert.equal(
			step.change_id,
			expected.get(step.id),
			`change_id mismatch for step ${step.id}`,
		);
	}
	assert.equal(
		joeRun.result.next_steps.find((step) => step.id === noHistoryStep)
			?.change_id,
		0,
	);
	const edited = joeRun.result.next_steps.find(
		(step) => step.id === editedStep,
	);
	assert.ok(edited && edited.change_id > 0);
	assert.equal(edited.what, "Step after second edit");

	const dellRun = await readWithPlans(
		readerUrl,
		dell,
		(tx) => readNextCalendarDates(tx, dell, now),
		() => false,
	);
	assert.deepEqual(dellRun.result, joeRun.result);
});

test("Calendar steps handle an empty open-step set cleanly", async () => {
	const empty = await readWithPlans(
		readerUrl,
		joe,
		async (tx) => {
			const { rows } = await sql<{ count: number }>`
				select count(*)::int as count from next_step where status = 'open'
			`.execute(tx);
			assert.ok((rows[0]?.count ?? 0) > 0);
			return readNextCalendarDates(tx, joe, "1990-01-01T15:00:00Z");
		},
		(statement) => /^\s*(with|select)\b/i.test(statement.sql),
	);
	assert.ok("next_steps" in empty.result);
	assert.equal(empty.result.next_steps.length, 0);
	const changeScans = empty.plans.flatMap((plan) =>
		[...planNodes(plan)].filter((node) => node["Relation Name"] === "change"),
	);
	const totalChangeLoops = changeScans.reduce(
		(sum, node) => sum + node["Actual Loops"],
		0,
	);
	assert.equal(
		totalChangeLoops,
		0,
		`expected 0 change scans for 0 visible steps, got ${totalChangeLoops}`,
	);
});

test("Calendar shows the critical date and excludes the saved working date from Plan", async () => {
	const { result } = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readNextCalendarDates(tx, joe, now),
		() => false,
	);
	assert.ok("critical_dates" in result);
	assert.deepEqual(
		result.critical_dates.map(({ id, due_on }) => ({ id, due_on })),
		[{ id: calendarDate, due_on: "2026-01-23" }],
	);
	assert.ok(result.next_steps.every(({ due_on }) => due_on !== planTarget));
});
