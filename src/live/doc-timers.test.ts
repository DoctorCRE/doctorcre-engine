import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { type TestContext, test } from "node:test";
import { childClaim } from "../doc-child-protocol.ts";
import { docLinkOwnerTransaction } from "../doc-link.ts";
import { claimDocWork } from "../doc-queue.ts";
import {
	answeredProposal,
	backupEnv,
	chatTurn,
	client,
	connectionString,
	db,
	docClientRequest,
	exampleLead,
	issue,
	mac,
	mailQuote,
	owner,
	queueMailJudgment,
	reply,
} from "../test-doc.ts";
import type { NoticeInput } from "./core.ts";
import { DocNotices } from "./doc-notices.ts";
import type { LiveChannelBinding } from "./session.ts";
import { channelTest } from "./test-channel.ts";
import { timerRequests } from "./timers.ts";

const minute = 60_000;

async function fixture(t: TestContext) {
	const hooks = registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier === "cloudflare:workers")
				return {
					url: "data:text/javascript,export class WorkerEntrypoint { constructor(_ctx, env) { this.env = env } }",
					shortCircuit: true,
				};
			return nextResolve(specifier, context);
		},
	});
	t.after(() => hooks.deregister());
	const { LiveDoor } = await import("../worker-entry.ts");
	const {
		rows: [clock],
	} = await db.query<{ millis: number }>(
		"select floor(extract(epoch from clock_timestamp()) * 1000)::float8 as millis",
	);
	assert.ok(clock);
	const wallNow = clock.millis;
	const now = Date.parse("2026-11-20T16:00:00Z");
	t.mock.timers.enable({ apis: ["Date"], now });
	const objectNow = Date.now.bind(Date);
	const workerClock = new AsyncLocalStorage<true>();
	// Postgres keeps its real clock while the Durable Object advances independently.
	t.mock.method(Date, "now", () =>
		workerClock.getStore() ? wallNow : objectNow(),
	);
	const objectTime = (millis: number) => millis + objectNow() - wallNow;
	let refuseTimer = false;
	const published: NoticeInput[] = [];
	const LIVE_CHANNEL: LiveChannelBinding = {
		getByName: () => ({
			async fetch(request) {
				const { pathname } = new URL(request.url);
				if (pathname === "/publish") {
					const { notices }: { notices: NoticeInput[] } = await request.json();
					published.push(...notices);
					return new Response(null, { status: 204 });
				}
				if (refuseTimer) return new Response(null, { status: 503 });
				const timers = timerRequests.parse(await request.json());
				return workerClock.exit(() =>
					h.fetch(
						new Request(request.url, {
							method: "POST",
							body: JSON.stringify(
								timers.map((timer) => ({
									...timer,
									dueAt: objectTime(timer.dueAt),
								})),
							),
						}),
					),
				);
			},
		}),
	};
	const live = Reflect.construct(LiveDoor, [
		undefined,
		{ ...backupEnv, LIVE_CHANNEL },
	]);
	assert.ok(live instanceof LiveDoor);
	const h = channelTest(t, {
		LIVE_DOOR: {
			due(items, allowBackup) {
				return workerClock.run(true, () => live.due(items, allowBackup));
			},
		},
	});
	const send = client("joe", connectionString, { LIVE_CHANNEL });
	return {
		h,
		LIVE_CHANNEL,
		objectTime,
		takeNotices: () => published.splice(0),
		refuseTimer() {
			refuseTimer = true;
		},
		question: (status = 202, question = "Synthetic timer question") =>
			send("/turns", status, { idempotency_key: randomUUID(), question }),
		async fireAt(at: number) {
			t.mock.timers.setTime(at);
			await h.alarm();
			await h.settleBackground();
		},
	};
}

test("the backup claims a saved turn at its grace timer", async (t) => {
	const f = await fixture(t);
	const fetch = t.mock.method(globalThis, "fetch", async () => reply());
	const { turn, conversation_id } = await f.question();
	const due = f.h.alarmAt();
	assert.ok(due && due >= Date.now() + 2 * minute);
	// The database owns eligibility and keeps its own clock.
	await db.query(
		"update doc_turn set created_at = now() - interval '2 minutes' where id = $1",
		[turn.id],
	);
	await f.fireAt(due - 1);
	assert.equal(fetch.mock.callCount(), 0);
	await f.fireAt(due);
	assert.equal(fetch.mock.callCount(), 1);
	assert.equal((await chatTurn(conversation_id))?.answered_by, "backup");
});

test("requeueing a failed turn starts a new grace timer", async (t) => {
	const f = await fixture(t);
	const send = client("joe", connectionString, {
		LIVE_CHANNEL: f.LIVE_CHANNEL,
	});
	const question = {
		idempotency_key: randomUUID(),
		question: "Synthetic retry question",
	};
	const { turn } = await send("/turns", 202, question);
	const due = f.h.alarmAt();
	assert.ok(due);
	await db.query("update doc_turn set state = 'failed' where id = $1", [
		turn.id,
	]);
	await f.fireAt(due);
	const { turn: requeued } = await send("/turns", 202, question);
	assert.equal(requeued.id, turn.id);
	const secondDue = f.h.alarmAt();
	assert.ok(secondDue);
	const {
		rows: [row],
	} = await db.query<{ grace: number }>(
		"select ceil(extract(epoch from requeued_at + interval '2 minutes') * 1000)::float8 as grace from doc_turn where id = $1",
		[turn.id],
	);
	assert.ok(row);
	assert.equal(secondDue, f.objectTime(row.grace));
});

test("a refused timer prevents the turn from committing", async (t) => {
	const f = await fixture(t);
	f.refuseTimer();
	const question = "This synthetic turn cannot commit without a timer";
	await f.question(503, question);
	assert.equal(
		(await db.query("select from doc_turn where question = $1", [question]))
			.rowCount,
		0,
	);
});

test("an accepted timer for a rolled-back turn makes no backup request", async (t) => {
	const f = await fixture(t);
	await db.query(`
		create function reject_timer_fixture() returns trigger language plpgsql as $$
		begin raise exception 'fixture rollback' using errcode = '23514'; end $$;
		create constraint trigger reject_timer_fixture after insert on doc_turn
		deferrable initially deferred for each row
		when (new.question = 'Roll back this timer fixture')
		execute function reject_timer_fixture()
	`);
	t.after(() =>
		db.query(
			"drop trigger reject_timer_fixture on doc_turn; drop function reject_timer_fixture()",
		),
	);
	const unrelated = await client("joe")("/turns", 202, {
		idempotency_key: randomUUID(),
		question: "An unrelated synthetic question",
	});
	assert.equal(unrelated.turn.state, "queued");
	await f.question(503, "Roll back this timer fixture");
	const due = f.h.alarmAt();
	assert.ok(due);
	const fetch = t.mock.method(globalThis, "fetch", async () => reply());
	await f.fireAt(due);
	assert.equal(fetch.mock.callCount(), 0);
	assert.ok((f.h.alarmAt() ?? 0) > due + minute);
});

test("the claim-expiry alarm settles a lost turn before any backup pickup", async (t) => {
	const f = await fixture(t);
	const { turn } = await f.question();
	const notices = new DocNotices(f.LIVE_CHANNEL);
	const claim = await docLinkOwnerTransaction(
		connectionString,
		owner,
		notices.watch((tx) => claimDocWork(tx, owner, "backup")),
	);
	assert.ok(claim && claim.kind === "turn");
	const due = f.h.alarmAt();
	assert.ok(due);
	await db.query(
		"update doc_turn set claim_until = now() - interval '1 second' where id = $1",
		[turn.id],
	);
	const fetch = t.mock.method(globalThis, "fetch", async () => reply());
	await f.fireAt(due);
	assert.equal(
		(await db.query("select state from doc_turn where id = $1", [turn.id]))
			.rows[0]?.state,
		"failed",
	);
	assert.equal(fetch.mock.callCount(), 0);
});

test("the claim-expiry alarm fails a child job and publishes its parent notice", async (t) => {
	const f = await fixture(t);
	const env = { ...backupEnv, LIVE_CHANNEL: f.LIVE_CHANNEL };
	const { id: parent, conversation_id } = await answeredProposal({});
	const lead = await exampleLead("Synthetic child expiry lead");
	const queued = await docClientRequest(
		"joe",
		connectionString,
		env,
	)(`/conversations/${conversation_id}/turns/${parent}/child-jobs`, {
		jobs: [
			{
				idempotency_key: randomUUID(),
				lead_id: lead.ref.id,
				prompt: "Check this synthetic lead",
			},
		],
	});
	assert.equal(queued.status, 202);
	const response = await mac.request(
		"/claim",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${await issue(owner)}`,
				"Doc-Link-Readiness": "ready",
				"Doc-Link-Prompt-Boundary": "4",
				"Doc-Link-Work": "lead_children",
			},
		},
		env,
	);
	assert.equal(response.status, 200);
	const { job } = childClaim.parse(await response.json());
	const {
		rows: [claimed],
	} = await db.query<{ due: number }>(
		"select ceil(extract(epoch from claim_until) * 1000)::float8 as due from doc_child_job where id = $1",
		[job.id],
	);
	assert.ok(claimed);
	const due = f.objectTime(claimed.due);
	assert.equal(f.h.alarmAt(), due);
	f.takeNotices();

	// Postgres uses its own clock for the lease check.
	await db.query(
		"update doc_child_job set claim_until = '-infinity' where id = $1",
		[job.id],
	);
	await f.fireAt(due - 1);
	const state = async () =>
		(await db.query("select state from doc_child_job where id = $1", [job.id]))
			.rows[0]?.state;
	assert.equal(await state(), "working");
	assert.deepEqual(f.takeNotices(), []);

	await f.fireAt(due);
	assert.equal(await state(), "failed");
	assert.deepEqual(f.takeNotices(), [
		{
			topic: "doc_turn",
			id: parent,
			version: null,
			audience: { kind: "user_tabs", userId: owner },
		},
	]);
});

test("an expired mail claim is retaken at its claim deadline", async (t) => {
	const f = await fixture(t);
	const { id } = await queueMailJudgment();
	const notices = new DocNotices(f.LIVE_CHANNEL);
	const first = await docLinkOwnerTransaction(
		connectionString,
		owner,
		notices.watch((tx) => claimDocWork(tx, owner, "mac_with_judgment")),
	);
	assert.ok(first && first.kind === "email_summary");
	const due = f.h.alarmAt();
	assert.equal(
		due,
		f.objectTime(
			Date.parse(first.claim_until) +
				Number(/\.\d{3}\d*[1-9]/.test(first.claim_until)),
		),
	);
	assert.ok(due);
	await db.query(
		"update doc_judgment_job set claim_until = now() - interval '1 second' where id = $1",
		[id],
	);
	const fetch = t.mock.method(globalThis, "fetch", async () =>
		reply({ summary: "Tour requested", action_title: null, quote: mailQuote }),
	);
	await f.fireAt(due - 1);
	assert.equal(fetch.mock.callCount(), 0);
	await f.fireAt(due);
	assert.equal(f.h.alarmAt(), due);
	await f.fireAt(due);
	assert.equal(fetch.mock.callCount(), 1);
	assert.equal(
		(await db.query("select state from doc_judgment_job where id = $1", [id]))
			.rows[0]?.state,
		"answered",
	);
});

test("credit retry makes one request a minute and ends when the queue clears", async (t) => {
	const f = await fixture(t);
	const fetch = t.mock.method(globalThis, "fetch", async () =>
		Response.json(
			{
				error: {
					type: "invalid_request_error",
					message:
						"Your credit balance is too low to access the Anthropic API.",
				},
			},
			{ status: 400 },
		),
	);
	const { turn } = await f.question();
	const due = f.h.alarmAt();
	assert.ok(due);
	await f.fireAt(due);
	assert.equal(fetch.mock.callCount(), 1);
	const retry = f.h.alarmAt();
	assert.equal(retry, due + minute);
	await f.fireAt(retry - 1);
	assert.equal(fetch.mock.callCount(), 1);
	await f.fireAt(retry);
	assert.equal(fetch.mock.callCount(), 2);
	await client("joe")(`/turns/${turn.id}/cancel`, 200, {});
	const stopAt = retry + minute;
	await f.fireAt(stopAt);
	const pickup = f.h.alarmAt();
	if (pickup !== null && pickup <= stopAt) await f.fireAt(stopAt);
	assert.equal(fetch.mock.callCount(), 2);
	const next = f.h.alarmAt();
	assert.ok(next && next > stopAt);
});
