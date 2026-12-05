import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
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
		insert into phase (slug, label) values ('negotiation', 'Negotiating');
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
	const park = async () => {
		await door.db.query("begin");
		await door.db.query("select set_config('engine.user_id', $1, true)", [
			owner,
		]);
		await door.db.query(
			"update deal set parking_reason = 'client_paused' where id = $1",
			[deal],
		);
		await door.db.query("commit");
	};
	return { ...door, propose, decide, suggestions, pending, park };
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
	await fx.park();
	const [[decided, body], [proposed]] = await Promise.all([
		fx.decide(id, "accept"),
		fx.propose(),
	]);
	assert.equal(decided, 409);
	assert.ok(
		["version_conflict", "already_decided"].includes(String(body.error)),
		JSON.stringify(body),
	);
	assert.equal(proposed, 200);
	const [raced] = await fx.suggestions();
	assert.ok(["pending", "withdrawn"].includes(String(raced?.status)));
	assert.equal((await fx.propose())[0], 200);
	assert.deepEqual(await fx.suggestions(), [{ id, status: "withdrawn" }]);
	const { rowCount } = await fx.db.query(
		"select from next_step where id = $1",
		[id],
	);
	assert.equal(rowCount, 0);
});
