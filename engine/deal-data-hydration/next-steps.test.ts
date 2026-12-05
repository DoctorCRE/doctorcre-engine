import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { legacyStepCandidate } from "../../scripts/deal-data-hydration/next-steps.ts";
import { compareCandidate } from "../../scripts/deal-data-hydration/reconcile.ts";
import { applyReviewed, dryRun } from "../../scripts/deal-data-hydration.ts";
import { hydrationBuild, hydrationFixture } from "./reconcile.test.ts";

test("an exact legacy action needs its own day, and another ordinary action protects the slot", async (t) => {
	const { db, fixture, owner, deal } = await hydrationFixture(t);
	await fixture.db.query(`begin; set local engine.job = 'old_system';
		insert into outside_id (source, value, party_id) values ('old_system', '${owner}', '${owner}');
		commit`);
	const id = "73c1605e-3eb7-5c7e-a77a-a2246697e9f5";
	const evidence = {
		kind: "legacy_action",
		deal,
		id,
		legacyDeal: deal,
		legacyOwner: owner,
		source: { kind: "next_action", record: id, revision: "snapshot" },
		what: "Check sample layout",
		status: "open",
		dueOn: "2031-05-08",
		holdUntil: null,
		itemTitle: null,
		vacancy: "reviewed source and slot",
	};
	const compare = (value: unknown) =>
		db
			.transaction()
			.execute(async (tx) =>
				compareCandidate(tx, await legacyStepCandidate(tx, value), true),
			);
	assert.equal(
		(await compare({ ...evidence, dueOn: null })).state,
		"unresolved",
	);
	assert.equal((await compare(evidence)).state, "insert");
	await fixture.db.query(`begin; select set_config('engine.user_id', '${owner}', true);
		insert into next_step (deal_id, owner_party_id, what) values ('${deal}', '${owner}', 'Keep sample undated');
		commit`);
	assert.equal((await compare(evidence)).state, "protected");
	assert.equal(
		(
			await compare({
				kind: "mail_action",
				deal,
				source: evidence.source,
				vacancy: null,
				email: id,
				mailbox: owner,
			})
		).reason,
		"no accessible filed contribution",
	);
});

test("a newer exact partner action makes apply stale and stays already present in preview", async (t) => {
	const { db, fixture, owner, deal } = await hydrationFixture(t);
	const id = randomUUID();
	await fixture.db.query("begin; set local engine.job = 'old_system'");
	await fixture.db.query(
		"insert into outside_id (source, value, party_id) values ('old_system', $1, $2)",
		[owner, owner],
	);
	await fixture.db.query("commit");
	const fact = {
		kind: "legacy_action",
		deal,
		id,
		legacyDeal: deal,
		legacyOwner: owner,
		source: { kind: "next_action", record: id, revision: "snapshot" },
		what: "Check sample layout",
		status: "open",
		dueOn: "2031-05-08",
		holdUntil: null,
		itemTitle: null,
		vacancy: "reviewed source and slot",
	};
	const { runner } = await hydrationBuild(fixture, {
		facts: [fact],
		deals: [deal],
		sources: [fact.source.kind],
	});
	const report = await dryRun(db, runner);
	assert.equal(report.candidates[0]?.state, "insert");
	await fixture.db.query("begin");
	await fixture.db.query("select set_config('engine.user_id', $1, true)", [
		owner,
	]);
	await fixture.db.query(
		"insert into next_step (id, deal_id, owner_party_id, what, due_on) values ($1, $2, $3, $4, $5)",
		[id, deal, owner, fact.what, fact.dueOn],
	);
	await fixture.db.query("commit");
	assert.deepEqual(await applyReviewed(db, runner, report), [
		{ deal, status: "stale", keys: [] },
	]);
	const fresh = await dryRun(db, runner);
	assert.partialDeepStrictEqual(fresh.candidates[0], {
		state: "already_present",
		reason: "exact saved values",
		issue: null,
	});
	assert.deepEqual(
		(
			await fixture.db.query(
				"select id, what, changed_by_user_id from next_step",
			)
		).rows,
		[{ id, what: fact.what, changed_by_user_id: owner }],
	);
});
