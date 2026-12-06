import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import pg from "pg";
import { useFixturePartners } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";

const partnerA = { user: "partner_a" };
const job = { job: "workflow_suggestions" };

async function suggestionFixture(t: TestContext) {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	await useFixturePartners(door.db);
	const owner = randomUUID();
	const deal = randomUUID();
	await door.db.query(`begin;
		select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '', true);
		insert into party (id, kind, name) values ('${owner}', 'person', 'Partner A Example');
		insert into app_user (id, slug) values ('${owner}', 'partner_a');
		insert into deal_kind (slug, label) values ('lease', 'Lease');
		insert into phase (slug, label) values ('negotiation', 'Negotiating'), ('research', 'Research');
		select set_config('engine.user_id', '${owner}', true);
		insert into deal (id, name, kind, owner_user_id) values ('${deal}', 'Example Race Lease', 'lease', '${owner}');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${deal}', '2026-01-01T12:00:00Z', 'negotiation');
		commit;`);

	const propose = () =>
		door.save(job, "deals/workflow-suggestions", {
			idempotency_key: randomUUID(),
		});
	const decide = (id: string, decision: "accept" | "dismiss") =>
		door.save(partnerA, `proposals/${id}/decision`, {
			idempotency_key: randomUUID(),
			decision,
		});
	const suggestions = async () =>
		(
			await door.db.query<{ id: string; status: string }>(
				`select id, status from proposal
				where deal_id = $1 and kind = 'workflow_step' order by created_at, id`,
				[deal],
			)
		).rows;
	const pending = async () => {
		const [status] = await propose();
		assert.equal(status, 200);
		const [suggestion] = await suggestions();
		assert.ok(suggestion);
		assert.equal(suggestion.status, "pending");
		return suggestion.id;
	};
	const moveToResearch = () =>
		door.db.query(`begin;
			select set_config('engine.user_id', '${owner}', true);
			insert into deal_phase_change (deal_id, happened_at, phase) values ('${deal}', '2026-01-02T12:00:00Z', 'research');
			commit;`);
	const hold = async (lock: string) => {
		const client = new pg.Client({
			connectionString: door.connectionString,
			options: "-c search_path=next",
		});
		await client.connect();
		await client.query("begin");
		await client.query(lock, [deal]);
		let released: Promise<void> | undefined;
		// Idempotent so a failed wait can still release both holders before teardown.
		return () =>
			(released ??= client.query("rollback").then(() => client.end()));
	};
	const lockWaiters = async (count: number) => {
		for (let tries = 0; ; tries++) {
			const { rows } = await door.db.query<{ waiting: number }>(
				`select count(*)::int as waiting from pg_stat_activity
				where datname = current_database() and wait_event_type = 'Lock'`,
			);
			if (rows[0]?.waiting === count) return;
			assert.ok(tries < 10_000, `${count} sessions wait for a lock`);
		}
	};
	return {
		...door,
		propose,
		decide,
		suggestions,
		pending,
		moveToResearch,
		hold,
		lockWaiters,
	};
}

test("an accept and a dismiss racing on one suggestion decide it once", async (t) => {
	const fx = await suggestionFixture(t);
	const id = await fx.pending();
	const answers = await Promise.all(
		(["accept", "dismiss"] as const).map(async (decision) => {
			const [status, body] = await fx.decide(id, decision);
			return { decision, status, body };
		}),
	);
	const won = answers.find(({ status }) => status === 200);
	const lost = answers.find(({ status }) => status !== 200);
	assert.ok(won && lost, JSON.stringify(answers));
	assert.equal(lost.status, 409);
	assert.equal(lost.body.error, "already_decided");
	const status = won.decision === "accept" ? "accepted" : "dismissed";
	assert.equal(lost.body.status, status);
	assert.deepEqual(await fx.suggestions(), [{ id, status }]);
	const { rowCount } = await fx.db.query(
		"select from next_step where id = $1",
		[id],
	);
	assert.equal(rowCount, won.decision === "accept" ? 1 : 0);
});

test("a stale accept racing the job that withdraws it never saves the step or deadlocks", async (t) => {
	const fx = await suggestionFixture(t);
	const id = await fx.pending();
	await fx.moveToResearch();
	// The job skips the held suggestion, then waits on the deal behind the second holder.
	const releaseRow = await fx.hold(
		"select from proposal where deal_id = $1 and status = 'pending' for update",
	);
	const releaseDeal = await fx.hold(
		"select from deal where id = $1 for update",
	);
	const proposing = fx.propose();
	let deciding: ReturnType<typeof fx.decide>;
	try {
		await fx.lockWaiters(1);
		await releaseRow();
		// The accept locks the suggestion, then queues for the deal behind the job.
		deciding = fx.decide(id, "accept");
		await fx.lockWaiters(2);
	} finally {
		await releaseRow();
		await releaseDeal();
	}
	const [[proposed, answer], [decided, body]] = await Promise.all([
		proposing,
		deciding,
	]);
	assert.equal(proposed, 200, JSON.stringify(answer));
	assert.deepEqual(answer, { proposed: 0, already_proposed: 0 });
	assert.equal(decided, 409);
	assert.equal(body.error, "version_conflict");
	assert.deepEqual(await fx.suggestions(), [{ id, status: "pending" }]);
	assert.equal((await fx.propose())[0], 200);
	const [withdrawn, next] = await fx.suggestions();
	assert.deepEqual(withdrawn, { id, status: "withdrawn" });
	assert.equal(next?.status, "pending");
	const { rowCount } = await fx.db.query(
		"select from next_step where id = $1",
		[id],
	);
	assert.equal(rowCount, 0);
});
