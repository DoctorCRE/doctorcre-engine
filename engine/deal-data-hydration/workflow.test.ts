import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";
import { compareCandidate } from "../../scripts/deal-data-hydration/reconcile.ts";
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
		.execute((tx) => compareCandidate(tx, target, "local"));
	assert.equal(decision.state, "protected");
	assert.equal(decision.before?.target_on, null);
});
