import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Kysely, PostgresDialect, sql, type Transaction } from "kysely";
import pg from "pg";
import {
	compareCandidate,
	insertCandidate,
} from "../../scripts/deal-data-hydration/reconcile.ts";
import {
	preflight,
	workflowCandidate,
} from "../../scripts/deal-data-hydration/workflow.ts";
import type { DB } from "../next-database.d.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import { hydrationFixture } from "./reconcile.test.ts";

test("Wave 0 requires the validated check with its original predicate", async (t) => {
	const fixture = copyTest();
	await fixture.setup();
	const db = new Kysely<DB>({
		dialect: new PostgresDialect({
			pool: new pg.Pool({
				connectionString: fixture.connectionString,
				options: "-c search_path=next,pg_temp",
			}),
		}),
	});
	t.after(async () => {
		await db.destroy();
		await fixture.cleanup();
	});
	const verify = () =>
		db.transaction().setAccessMode("read only").execute(preflight);
	const error = /Wave 0 workflow key enforcement/;
	await fixture.db.query(
		"alter table proposal drop constraint workflow_proposal_requires_key",
	);
	await assert.rejects(verify(), error);
	await fixture.db.query(`alter table proposal add constraint workflow_proposal_requires_key
		check (kind <> 'workflow_step' or todo_key is not null) not valid`);
	await assert.rejects(verify(), error);
	await fixture.db.query(`alter table proposal drop constraint workflow_proposal_requires_key;
		alter table proposal add constraint workflow_proposal_requires_key check (true)`);
	await assert.rejects(verify(), error);
	await fixture.db.query(
		"alter table proposal drop constraint workflow_proposal_requires_key",
	);
	await fixture.db.query(await readSchema("enforce-workflow-proposal-key.sql"));
	await verify();
});

test("Wave 0 retains accepted and dismissed keys as settlement, and a cleared target stays null", async (t) => {
	const { db, fixture, deal, failing, owner } = await hydrationFixture(t);
	await fixture.db.query(`begin; set local engine.job = 'old_system';
		insert into deal_kind (slug,label) values ('lease','Lease');
		update deal set kind = 'lease' where id = '${deal}';
		insert into deal_plan_date (deal_id,todo,target_on) values ('${deal}','requirements','2031-05-07');
		set local engine.job = 'workflow_suggestions';
		insert into proposal (kind,evidence,proposed_by_job,deal_id,what,todo_key) values
			('workflow_step','Example accepted evidence','workflow_suggestions','${deal}','Example requirements','requirements'),
			('workflow_step','Example dismissed evidence','workflow_suggestions','${failing}','Example market survey','market_survey');
		set local engine.job = '';
		select set_config('engine.user_id','${owner}',true);
		update proposal set status = case todo_key when 'requirements' then 'accepted' else 'dismissed' end where deal_id in ('${deal}','${failing}');
		update deal_plan_date set target_on = null where deal_id = '${deal}';
		commit`);
	await fixture.db.query(await readSchema("enforce-workflow-proposal-key.sql"));
	const progress = await fixture.db.query(
		"select todo_key, settled, completed_at from deal_todo_progress where deal_id in ($1,$2) order by todo_key",
		[deal, failing],
	);
	assert.deepEqual(progress.rows, [
		{ todo_key: "market_survey", settled: true, completed_at: null },
		{ todo_key: "requirements", settled: true, completed_at: null },
	]);
	assert.equal(
		(
			await fixture.db.query(
				"select from playbook_completion where deal_id = $1",
				[deal],
			)
		).rowCount,
		0,
	);
	const target = workflowCandidate({
		kind: "plan_target",
		deal,
		source: { kind: "target", record: "sample-review", revision: "snapshot" },
		vacancy: "sample review",
		workflow: randomUUID(),
		version: 1,
		todo: "requirements",
		target: "2031-05-08",
	});
	const decision = await db
		.transaction()
		.execute((tx) => compareCandidate(tx, target, true));
	assert.equal(decision.state, "protected");
	assert.equal(decision.before?.target_on, null);
});

test("hydration checks the current workflow in both dry run and apply", async (t) => {
	const { db, fixture, deal, failing, owner } = await hydrationFixture(t);
	await fixture.db.query(`begin; set local engine.job = 'old_system';
		alter table proposal drop constraint workflow_proposal_requires_key;
		insert into deal_kind (slug, label) values ('lease', 'Lease');
		update deal set kind = 'lease' where id in ('${deal}', '${failing}');
		insert into phase (slug, label)
		select phase, phase from unnest(array['pending', 'site_selection', 'negotiation',
			'legal', 'due_diligence', 'closing', 'closed']) phase;
		select seed_knowledge_workflows();
		insert into todo (key, completion_mode) values ('example_readiness', 'partner_checked');
		insert into playbook_step (workflow_id, version, todo_key, phase, position, label, common, notes)
		select id, 1, 'example_readiness', 'research', 99, 'Example readiness', false, 'Example deal condition'
		from workflow where (deal_kind, selector) = ('lease', 'standard');
		insert into knowledge_scope (item_id, version, todo_key, deal_id)
		select id, 1, 'example_readiness', '${deal}' from workflow where (deal_kind, selector) = ('lease', 'standard');
		set local engine.job = '';
		set local engine.user_id = '${owner}';
		select from decide_knowledge_revision((select id from workflow where (deal_kind, selector) = ('lease', 'standard')), 1, 'draft', 'proposed');
		select from decide_knowledge_revision((select id from workflow where (deal_kind, selector) = ('lease', 'standard')), 1, 'proposed', 'approved', date '2000-01-01', date '2000-01-01');
		commit`);
	const workflow = await db
		.selectFrom("workflow")
		.select("id")
		.where("deal_kind", "=", "lease")
		.where("selector", "=", "standard")
		.executeTakeFirstOrThrow();
	const input = {
		deal,
		source: { kind: "target", record: "sample-review", revision: "snapshot" },
		vacancy: "sample review",
		workflow: workflow.id,
		version: 1,
		todo: "requirements",
	};
	const plan = {
		...input,
		kind: "plan_target",
		target: "2031-05-08",
	};
	const target = workflowCandidate(plan);
	const readOnly = () =>
		db
			.transaction()
			.setAccessMode("read only")
			.setIsolationLevel("repeatable read");
	const beforeWave0 = await readOnly().execute((tx) =>
		compareCandidate(tx, target, true),
	);
	assert.equal(beforeWave0.state, "unresolved");
	await fixture.db.query(await readSchema("enforce-workflow-proposal-key.sql"));

	const scopedPlan = { ...plan, todo: "example_readiness" };
	const applicable = [target, workflowCandidate(scopedPlan)];
	const inapplicable = [
		workflowCandidate({ ...plan, version: 2 }),
		workflowCandidate({ ...scopedPlan, deal: failing }),
	];
	const settlement = workflowCandidate({
		...input,
		kind: "workflow_settlement",
		proposal: randomUUID(),
	});
	const check = async (tx: Transaction<DB>) => {
		for (const candidate of applicable) {
			const decision = await compareCandidate(tx, candidate, true);
			assert.equal(decision.state, "insert", decision.reason);
		}
		for (const candidate of inapplicable) {
			const rejected = await compareCandidate(tx, candidate, true);
			assert.equal(rejected.state, "unresolved");
			assert.equal(
				rejected.reason,
				"workflow revision is not current and applicable",
			);
		}
		const unsettled = await compareCandidate(tx, settlement, true);
		assert.equal(unsettled.state, "unresolved");
		assert.equal(
			unsettled.reason,
			"workflow suggestion requires Wave 0 reconciliation",
		);
	};
	await t.test("dry run with no partner or job", async () => {
		await readOnly().execute(check);
	});
	await t.test("apply as old_system", async () => {
		await db.transaction().execute(async (tx) => {
			await sql`select set_config('engine.user_id', '', true), set_config('engine.job', 'old_system', true)`.execute(
				tx,
			);
			await check(tx);
			await insertCandidate(tx, target);
		});
		const saved = await fixture.db.query(
			"select target_on::text, changed_by_job from deal_plan_date where deal_id = $1 and todo = $2",
			[deal, input.todo],
		);
		assert.deepEqual(saved.rows, [
			{ target_on: "2031-05-08", changed_by_job: "old_system" },
		]);
	});
});
