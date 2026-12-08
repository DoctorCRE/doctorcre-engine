import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "kysely";
import { doorTest } from "../test-door.ts";
import { planNodes, readWithPlans } from "../test-read-plan.ts";
import { readNextDealDetail } from "./next-detail.ts";
import { planVersionOf, stepsOf } from "./plan-read.ts";

const { db, setup, cleanup, readerUrl } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const joe = id(1);
const dell = id(2);
const dealWithDate = id(10);
const dealWithoutDate = id(11);
const dealWithSteps = id(12);

let expectedPlanVersion = 0;

before(async () => {
	await setup();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into deal_kind (slug, label) values ('lease', 'Lease') on conflict do nothing;
		insert into phase (slug, label) values ('pending', 'Prospective Client') on conflict do nothing;
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example Joe'),
			('${dell}', 'person', 'Example Dell');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into deal (id, name, kind, owner_user_id) values
			('${dealWithDate}', 'Example Deal With Plan Date', 'lease', '${joe}'),
			('${dealWithoutDate}', 'Example Deal Without Plan Date', 'lease', '${joe}'),
			('${dealWithSteps}', 'Example Deal With Open Steps', 'lease', '${joe}');
		alter table deal_phase_change disable trigger stamp_change;
		insert into deal_phase_change (deal_id, phase, happened_at, changed_at, changed_by_job, source_event_id) values
			('${dealWithDate}', 'pending', '2025-01-02T03:00:00Z', '2025-01-02T03:00:00Z', 'old_system', '${id(20)}'),
			('${dealWithoutDate}', 'pending', '2025-01-02T03:00:00Z', '2025-01-02T03:00:00Z', 'old_system', null);
		alter table deal_phase_change enable trigger stamp_change;
		insert into deal (id, name, kind, owner_user_id)
		select ('00000000-0000-4000-8000-' || lpad((1000 + n)::text, 12, '0'))::uuid,
			'Example Unrelated Deal ' || n, 'lease', '${dell}'
		from generate_series(1, 200) n;
		insert into deal_plan_date (deal_id, todo, target_on)
		select id, 'representation', '2026-06-01'
		from deal where name like 'Example Unrelated Deal %';
		insert into deal_plan_date (deal_id, todo, target_on)
		values ('${dealWithDate}', 'representation', '2026-06-01');
		insert into next_step (deal_id, owner_party_id, what, item_title, source_ref)
		select '${dealWithSteps}', '${joe}', 'Example open item ' || n, 'Review item ' || n, 'example:item-' || n
		from generate_series(1, 6) n;
		insert into next_step (deal_id, owner_party_id, what)
		select id, '${dell}', 'Example unrelated step'
		from deal where name like 'Example Unrelated Deal %';
		commit;
		analyze;`);
	const { rows } = await db.query<{ id: string }>(
		`select max(id)::text as id from change where table_name = 'deal_plan_date'
			and record = jsonb_build_object('deal_id', $1::uuid, 'todo', 'representation')`,
		[dealWithDate],
	);
	expectedPlanVersion = Number(rows[0]?.id ?? 0);
	assert.ok(expectedPlanVersion > 0);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

test("the deal plan and changes date a copied Prospective Client move and omit the seed date", async () => {
	const { result } = await readWithPlans(
		readerUrl,
		joe,
		async (tx) => {
			const read = async (deal: string) => {
				const detail = await readNextDealDetail(tx, deal);
				assert.ok("plan" in detail);
				return {
					from_on: detail.plan.phases.find(({ phase }) => phase === "pending")
						?.from_on,
					moves: detail.events.filter(({ verb }) => verb === "move-phase"),
				};
			};
			return {
				seed: await read(dealWithoutDate),
				copied: await read(dealWithDate),
			};
		},
		() => false,
	);
	assert.deepEqual(result.seed, { from_on: null, moves: [] });
	assert.equal(result.copied.from_on, "2025-01-01");
	assert.partialDeepStrictEqual(result.copied.moves, [
		{ verb: "move-phase", actor: "old_system", new_value: "pending" },
	]);
});

test("planVersionOf avoids @> on btree change_record and skips change when a deal has no plan dates", async () => {
	const withDate = await readWithPlans(
		readerUrl,
		joe,
		(tx) =>
			tx
				.selectNoFrom(planVersionOf(sql.val(dealWithDate)).as("version"))
				.executeTakeFirstOrThrow(),
		() => true,
	);
	assert.equal(withDate.result.version, expectedPlanVersion);
	assert.equal(withDate.queries.length, 1);
	assert.doesNotMatch(
		withDate.queries[0]?.sql ?? "",
		/@>/,
		"planVersionOf must not use @> against the btree change_record index",
	);

	const withoutDate = await readWithPlans(
		readerUrl,
		joe,
		(tx) =>
			tx
				.selectNoFrom(planVersionOf(sql.val(dealWithoutDate)).as("version"))
				.executeTakeFirstOrThrow(),
		() => true,
	);
	assert.equal(withoutDate.result.version, 0);
	const [withoutDatePlan] = withoutDate.plans;
	assert.ok(withoutDatePlan);
	const changeScans = [...planNodes(withoutDatePlan)]
		.filter((node) => node["Relation Name"] === "change")
		.map((node) => node["Actual Loops"]);
	assert.deepEqual(
		changeScans.filter((loops) => loops > 0),
		[],
		"a deal with no deal_plan_date rows must not scan change",
	);
});

test("stepsOf batches open step change_id lookups instead of scanning change per step", async () => {
	const { result, plans } = await readWithPlans(
		readerUrl,
		joe,
		(tx) => stepsOf(tx, sql.val(dealWithSteps)).execute(),
		() => true,
	);
	assert.equal(result.length, 6);
	assert.ok(result.every((step) => Number(step.change_id) > 0));
	const [stepsPlan] = plans;
	assert.ok(stepsPlan);
	const changeLoops = [...planNodes(stepsPlan)]
		.filter((node) => node["Relation Name"] === "change")
		.reduce((total, node) => total + node["Actual Loops"], 0);
	assert.ok(
		changeLoops <= 1,
		`expected at most 1 scan of change across 6 open steps, got ${changeLoops}`,
	);
});
