import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempDisposable } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { URL } from "node:url";
import { sql } from "kysely";
import pg from "pg";
import { prepareDocFileWrite } from "../scripts/doc-file-write.ts";
import { recentDocTurns } from "./doc-history.ts";
import {
	docLinkOwnerTransaction,
	issueDocLink,
	recordDocPoll,
} from "./doc-link.ts";
import { docLinkPromptBoundary } from "./doc-prompt.ts";
import { findDocRecords } from "./doc-reads.ts";
import type { LiveChannelBinding } from "./live/session.ts";
import { nextTransaction, setNextReadViewer } from "./next-connection.ts";
import type { DB as NextDB } from "./next-database.d.ts";
import { connect } from "./reader.ts";
import { copyTest, readSchema } from "./test-copy.ts";
import {
	addApprovals,
	answeredProposal,
	askDoc,
	backupEnv,
	type Claim,
	chatTurn,
	claim,
	claimOpinion,
	client,
	complete,
	connectionString,
	db,
	docEmailCard,
	docEmailJob,
	docEmailValues,
	docPartnerCc,
	exampleClient,
	exampleLead,
	expire,
	firstOpinion,
	fixtureReplyReview,
	followUp,
	issue,
	mac,
	nonPartner,
	opinionMailRead,
	opinionTool,
	other,
	owner,
	poll,
	pollOpinionMac,
	question,
	queueMailJudgment,
	refusal,
	reply,
	replyEmail,
	secondOpinion,
	sharedDeal,
	sharePreview,
	storeJobDraft,
	tick,
	waitForBlockedTransaction,
} from "./test-doc.ts";

test("keeps a question and its key while a Mac has never connected", async () => {
	const send = client();
	const ask = { ...question, idempotency_key: randomUUID() };
	const created = await send("/turns", 202, ask);
	assert.equal(created.turn.state, "queued");
	assert.equal(
		created.turn.waiting_reason,
		"Doc isn't set up on your Mac yet.",
	);
	assert.deepEqual(await send("/turns", 202, ask), created);
	const chat = `/conversations/${created.conversation_id}` as const;
	assert.equal(created.turn.draft_review, null);
	assert.deepEqual((await send(chat, 200)).turns, [created.turn]);
	assert.equal(
		(
			await send("/turns", 409, {
				...ask,
				conversation_id: created.conversation_id,
			})
		).error,
		"key_reuse",
	);
	assert.equal((await client("dell")(chat, 404)).error, "not_found");
});

test("picks a canonical lead for a follow-up question", async () => {
	const lead = await exampleLead("Example Picker Lead");
	const send = client();
	const { records } = await send("/records?query=Example+Picker+Lead", 200);
	assert.deepEqual(records[0], {
		...lead,
		label: "Example Picker Lead",
		city: null,
	});
	const credential = await issue(owner);
	const { conversation_id } = await askDoc();
	const first = await claim(credential);
	assert.equal(
		(
			await complete(credential, {
				kind: "answered",
				claim_id: first.claim_id,
				answer: refusal,
			})
		).status,
		204,
	);
	const followUp = await send("/turns", 202, {
		conversation_id,
		idempotency_key: randomUUID(),
		question: "What should I check next?",
		context: records[0]?.ref,
	});
	assert.deepEqual(followUp.turn.context, lead.ref);
	assert.deepEqual((await claim(credential)).turn.context, lead.ref);
});

test("simultaneous first asks with the same key share a queued turn", async () => {
	const send = client();
	const ask = { ...question, idempotency_key: randomUUID() };
	const [first, second] = await Promise.all([
		send("/turns", 202, ask),
		send("/turns", 202, ask),
	]);
	assert.deepEqual(first, second);
	assert.equal(first.turn.state, "queued");
});

test("ready polling reclaims the same turn after an abandoned pre-start lease", async () => {
	const send = client();
	const credential = await issue(owner);
	const ask = { ...question, idempotency_key: randomUUID() };
	const { conversation_id, turn } = await send("/turns", 202, ask);
	const chat = `/conversations/${conversation_id}` as const;
	const next = await send("/turns", 202, {
		...ask,
		idempotency_key: randomUUID(),
	});
	const polls = await Promise.all([poll(credential), poll(credential)]);
	assert.deepEqual(polls.map(({ status }) => status).sort(), [200, 204]);
	const picked = polls.find(({ status }) => status === 200);
	assert.ok(picked);
	const first = await picked.json<Claim>();
	assert.equal(first.kind, "turn");
	assert.equal(first.turn.id, turn.id);
	assert.equal(first.turn.question, ask.question);
	assert.equal(first.conversation_id, conversation_id);
	assert.deepEqual(first.history, []);
	assert.equal((await poll(credential)).status, 204);
	assert.equal(
		(await send(`/conversations/${next.conversation_id}`, 200)).turns[0]
			?.waiting_reason,
		"Doc is waiting for a free slot on your Mac.",
	);
	assert.equal((await send(chat, 200)).turns[0]?.state, "working");
	await expire(turn.id);
	const second = await claim(credential);
	assert.equal(second.turn.id, turn.id);
	assert.notEqual(second.claim_id, first.claim_id);
	assert.equal(
		(await complete(credential, { claim_id: first.claim_id, kind: "started" }))
			.status,
		404,
	);
	assert.equal((await send(chat, 200)).turns[0]?.state, "working");
});

test("moves to the next turn when the active claim expires during a poll", async () => {
	const send = client();
	const credential = await issue(owner);
	const oldest = await send("/turns", 202, {
		...question,
		idempotency_key: randomUUID(),
	});
	const started = await claim(credential);
	assert.equal(started.turn.id, oldest.turn.id);
	assert.equal(
		(
			await complete(credential, {
				claim_id: started.claim_id,
				kind: "started",
			})
		).status,
		204,
	);
	const next = await send("/turns", 202, {
		...question,
		idempotency_key: randomUUID(),
	});
	await db.query(
		"update doc_turn set created_at = '2000-01-01', claim_until = 'infinity' where id = $1",
		[oldest.turn.id],
	);

	await db.query(`
		create function next.hold_doc_turn_update() returns trigger language plpgsql as $$
		begin
			perform pg_advisory_xact_lock(992);
			return null;
		end;
		$$;
		grant execute on function next.hold_doc_turn_update() to engine;
		create trigger hold_doc_turn_update before update on doc_turn
		for each statement execute function next.hold_doc_turn_update();
	`);
	await db.query("begin; select pg_advisory_xact_lock(992)");
	let finished = false;
	const pending = poll(credential).finally(() => {
		finished = true;
	});
	try {
		const deadline = AbortSignal.timeout(5_000);
		while (!finished && !deadline.aborted) {
			const blocked = await db.query(`select 1 from pg_locks
				where locktype = 'advisory' and not granted
				and pg_backend_pid() = any(pg_blocking_pids(pid))`);
			if (blocked.rowCount) break;
		}
		assert.ok(
			!deadline.aborted,
			"Mac poll neither reached the lock nor returned",
		);
		// Pause expiry cleanup after it takes its snapshot, if the poll runs it.
		await db.query(
			"update doc_turn set claim_until = clock_timestamp() where id = $1",
			[oldest.turn.id],
		);
	} catch (error) {
		await db.query("rollback");
		await pending;
		throw error;
	}
	await db.query("commit");
	const response = await pending;
	await db.query(`drop trigger hold_doc_turn_update on doc_turn;
		drop function next.hold_doc_turn_update()`);
	assert.ok([200, 204].includes(response.status));
	const work =
		response.status === 204
			? await claim(credential)
			: await response.json<Claim>();
	assert.equal(work.turn.id, next.turn.id);
	assert.equal((await chatTurn(oldest.conversation_id))?.state, "failed");
});

test("presence-only polls keep the last readiness report visible", async () => {
	const send = client();
	const credential = await issue(owner);
	const { conversation_id } = await send("/turns", 202, {
		...question,
		idempotency_key: randomUUID(),
	});
	const chat = `/conversations/${conversation_id}` as const;
	const waitingReason = async () =>
		(await send(chat, 200)).turns[0]?.waiting_reason;
	for (const [readiness, reason] of [
		["signed_out", "Sign in to Claude Code on your Mac."],
		["plan_limited", "Doc is paused until your Claude plan resets."],
	]) {
		assert.equal((await poll(credential, readiness)).status, 204);
		await db.query(
			"update doc_link set last_seen_at = '-infinity' where owner_user_id = $1",
			[owner],
		);
		assert.equal(await waitingReason(), "Doc answers when your Mac is on.");
		assert.equal((await poll(credential, null)).status, 204);
		assert.equal(await waitingReason(), reason);
	}
});

test("a Mac poll records only its own partner's link even without the row policy", async () => {
	await issue(owner);
	await issue(other);
	await db.query(
		"update doc_link set readiness = 'signed_out', last_seen_at = '-infinity' where owner_user_id = $1",
		[other],
	);
	const admin = connect<NextDB>(connectionString);
	try {
		await admin.transaction().execute(async (tx) => {
			await sql`set local search_path = next`.execute(tx);
			await recordDocPoll(tx, owner, { chat: "ready", mail: "ready" });
		});
	} finally {
		await admin.destroy();
	}
	const { rows } = await db.query(
		"select readiness, last_seen_at = '-infinity' as unseen from doc_link where owner_user_id = $1",
		[other],
	);
	assert.deepEqual(rows, [{ readiness: "signed_out", unseen: true }]);
});

test("reports why a question waits and claims it when ready", async () => {
	const send = client("dell");
	const credential = await issue(other);
	const { conversation_id, turn } = await send("/turns", 202, {
		...question,
		idempotency_key: randomUUID(),
	});
	const chat = `/conversations/${conversation_id}` as const;
	const current = async () => (await send(chat, 200)).turns[0];
	assert.equal(
		(await current())?.waiting_reason,
		"Doc answers when your Mac is on.",
	);
	assert.equal((await current())?.backend, null);
	assert.equal((await current())?.waiting_reason_code, "doc_mac_off");
	assert.equal(
		(await poll(credential, "signed_out", undefined, "codex")).status,
		204,
	);
	assert.equal((await current())?.backend, "codex");
	assert.equal((await current())?.waiting_reason_code, "doc_signed_out");
	assert.equal(
		(await current())?.waiting_reason,
		"Sign in to Claude Code on your Mac.",
	);
	assert.equal((await poll(credential, "plan_limited")).status, 204);
	assert.equal((await current())?.backend, "codex");
	assert.equal((await current())?.waiting_reason_code, "doc_plan_limit");
	assert.equal(
		(await current())?.waiting_reason,
		"Doc is paused until your Claude plan resets.",
	);
	await db.query(
		"update doc_link set last_seen_at = '-infinity' where owner_user_id = $1",
		[other],
	);
	assert.equal(
		(await current())?.waiting_reason,
		"Doc answers when your Mac is on.",
	);
	const picked = await claim(credential);
	assert.equal(picked.turn.id, turn.id);
	assert.equal((await current())?.waiting_reason, null);
	assert.equal((await current())?.waiting_reason_code, null);
	assert.equal((await current())?.backend, "codex");
});

test("a Mac without the prompt boundary gets mail work only and an update message", async () => {
	const credential = await issue(owner);
	const { conversation_id, turn } = await askDoc();
	await queueMailJudgment();
	const response = await poll(credential, "ready", "judgment", "codex", false);
	assert.equal(response.status, 200);
	const job = await response.json<{ kind: string; claim_id: string }>();
	assert.equal(job.kind, "email_summary");
	assert.equal(
		(
			await complete(credential, {
				kind: "judgment",
				claim_id: job.claim_id,
				outcome: { kind: "failed" },
			})
		).status,
		204,
	);
	assert.equal(
		(await poll(credential, "ready", "judgment", "codex", false)).status,
		204,
	);
	const queued = await chatTurn(conversation_id);
	assert.equal(queued?.state, "queued");
	assert.equal(queued?.waiting_reason_code, "doc_unavailable");
	assert.equal(queued?.waiting_reason, "Update Doc on this Mac");
	const updated = await claim(credential);
	assert.equal(updated.turn.id, turn.id);
	assert.equal(
		(
			await complete(
				credential,
				{ claim_id: updated.claim_id, kind: "startup_failed" },
				false,
			)
		).status,
		204,
	);
	assert.equal((await chatTurn(conversation_id))?.state, "failed");
});

test("a lost legacy Worker result ends the expired chat without a new claim", async () => {
	const credential = await issue(owner);
	const { conversation_id, turn } = await askDoc();
	const legacyClaim = randomUUID();
	await db.query(
		`update doc_turn set state = 'working', claim_id = $2,
			claim_until = clock_timestamp() + interval '60 seconds',
			claim_state = '{"reads":0,"sources":{}}' where id = $1`,
		[turn.id, legacyClaim],
	);
	await expire(turn.id);
	assert.equal(
		(await poll(credential, "ready", undefined, undefined, false)).status,
		204,
	);
	const expired = await chatTurn(conversation_id);
	const updatedPoll = await poll(credential);
	assert.deepEqual(
		{
			state: expired?.state,
			reason: expired?.failure_reason,
			nextClaim: updatedPoll.status,
		},
		{
			state: "failed",
			reason: "Doc lost this turn; ask again",
			nextClaim: 204,
		},
	);
});

for (const door of ["poll", "list", "read"]) {
	test(`an expired started turn fails through ${door} with neither kind ready and backup off`, async () => {
		const send = client();
		const credential = await issue(owner);
		const ask = { ...question, idempotency_key: randomUUID() };
		const { conversation_id, turn } = await send("/turns", 202, ask);
		const claimed = await claim(credential);
		assert.equal(
			(
				await complete(credential, {
					claim_id: claimed.claim_id,
					kind: "started",
				})
			).status,
			204,
		);
		assert.equal((await poll(credential, "signed_out")).status, 204);
		await expire(turn.id);
		await tick({ ...backupEnv, DOC_BACKUP: "false" });
		if (door === "poll")
			assert.equal((await poll(credential, "signed_out")).status, 204);
		if (door === "list") {
			const { conversations } = await send(
				`/conversations?ids=${conversation_id}`,
				200,
			);
			assert.equal(conversations[0]?.state, null);
		}
		if (door === "read")
			assert.equal((await chatTurn(conversation_id))?.state, "failed");
		assert.equal(
			(await db.query("select state from doc_turn where id = $1", [turn.id]))
				.rows[0]?.state,
			"failed",
		);
		const failed = await chatTurn(conversation_id);
		assert.equal(failed?.state, "failed");
		assert.equal(failed?.failure_reason, "Doc lost this turn; ask again");
		assert.equal((await poll(credential, "ready")).status, 204);
		assert.equal((await send("/turns", 202, ask)).turn.state, "queued");
		assert.notEqual((await claim(credential)).claim_id, claimed.claim_id);
	});
}

async function expiredChat(slug: string, user: string) {
	const credential = await issue(user);
	const { conversation_id, turn } = await askDoc(slug);
	const work = await claim(credential);
	assert.equal(work.turn.id, turn.id);
	const started = await complete(credential, {
		claim_id: work.claim_id,
		kind: "started",
	});
	assert.equal(started.status, 204);
	const { turn: waiting } = await client(slug)(
		"/turns",
		202,
		followUp(conversation_id),
	);
	assert.equal(waiting.state, "waiting");
	await expire(turn.id);
	return { credential, conversation_id, turn, waiting };
}

for (const door of ["list", "detail", "poll"]) {
	test(`Doc ${door} settles only the owner's expired claim and promotes its waiting turn`, async () => {
		await expiredChat("dell", other);
		const { credential, conversation_id, turn, waiting } = await expiredChat(
			"joe",
			owner,
		);
		const foreignTurns = async () =>
			(
				await db.query(
					"select * from doc_turn where owner_user_id = $1 order by position",
					[other],
				)
			).rows;
		const before = await foreignTurns();
		assert.deepEqual(
			before.map((row) => row.state),
			["working", "waiting"],
		);
		const published: unknown[] = [];
		const LIVE_CHANNEL: LiveChannelBinding = {
			getByName: () => ({
				async fetch(request) {
					if (new URL(request.url).pathname === "/publish")
						published.push(await request.json());
					return new Response(null, { status: 204 });
				},
			}),
		};
		const send = client("joe", undefined, { LIVE_CHANNEL });
		assert.deepEqual(await send("/standing-jobs", 200), { jobs: [] });
		assert.deepEqual(published, []);
		if (door === "list") {
			const { conversations } = await send("/conversations", 200);
			assert.deepEqual(
				conversations.map(({ id, state }) => ({ id, state })),
				[{ id: conversation_id, state: "working" }],
			);
		} else if (door === "detail") {
			const { turns } = await send(`/conversations/${conversation_id}`, 200);
			assert.partialDeepStrictEqual(turns, [
				{
					id: turn.id,
					state: "failed",
					failure_reason: "Doc lost this turn; ask again",
				},
				{ id: waiting.id, state: "queued" },
			]);
		} else {
			const env = { DATABASE_WRITER: { connectionString }, LIVE_CHANNEL };
			const response = await mac.request(
				"/claim",
				{
					method: "POST",
					headers: {
						Authorization: `Bearer ${credential}`,
						"Doc-Link-Prompt-Boundary": docLinkPromptBoundary,
						"Doc-Link-Readiness": "signed_out",
					},
				},
				env,
			);
			assert.equal(response.status, 204);
		}
		const { rows } = await db.query(
			`select id, state, claim_id, claim_until, claim_state, requeued_at is not null as promoted
			from doc_turn where owner_user_id = $1 order by position`,
			[owner],
		);
		const cleared = { claim_id: null, claim_until: null, claim_state: null };
		assert.deepEqual(rows, [
			{ id: turn.id, state: "failed", ...cleared, promoted: false },
			{ id: waiting.id, state: "queued", ...cleared, promoted: true },
		]);
		assert.deepEqual(await foreignTurns(), before);
		const tabs = {
			topic: "doc_turn",
			version: null,
			audience: { kind: "user_tabs", userId: owner },
		};
		assert.deepEqual(published, [
			{
				notices: [
					{ id: turn.id, ...tabs },
					{ id: waiting.id, ...tabs },
					{
						id: waiting.id,
						topic: "doc_work",
						version: null,
						audience: { kind: "user_mac", userId: owner },
					},
				],
			},
		]);
	});
}

test("a foreign, expired or replaced claim cannot finish a turn", async () => {
	const send = client();
	const credential = await issue(owner);
	const foreign = await issue(other);
	const { turn, conversation_id } = await send("/turns", 202, {
		...question,
		idempotency_key: randomUUID(),
	});
	assert.equal((await poll(foreign)).status, 204);
	const first = await claimOpinion(credential);
	const response = {
		kind: "answered",
		claim_id: first.claim_id,
		provider: first.run_with.provider,
		answer: refusal,
	};
	assert.equal((await complete(foreign, response)).status, 404);
	await expire(turn.id);
	assert.equal((await complete(credential, response)).status, 404);
	await send("/turns", 202, {
		...question,
		idempotency_key: turn.idempotency_key,
	});
	const second = await claimOpinion(credential);
	assert.equal((await complete(credential, response)).status, 404);
	const completion = { ...response, claim_id: second.claim_id };
	assert.equal(
		(
			await complete(credential, {
				...completion,
				answer: {
					kind: "answer",
					text: "Unverified",
					sources: ["deal:missing"],
				},
			})
		).status,
		422,
	);
	assert.equal((await complete(credential, completion)).status, 204);
	assert.equal((await complete(credential, completion)).status, 404);
	const chat = `/conversations/${conversation_id}` as const;
	const { turns } = await send(chat, 200);
	assert.equal(turns[0]?.state, "answered");
	assert.deepEqual(turns[0]?.answer, refusal);
	assert.equal(turns[0]?.waiting_reason, null);
	const next = await send("/turns", 202, {
		...question,
		idempotency_key: randomUUID(),
		conversation_id,
	});
	assert.equal(next.turn.position, 2);
	const followUp = await claimOpinion(credential);
	assert.equal(followUp.turn.id, next.turn.id);
	assert.deepEqual(followUp.history, [
		{ question: question.question, answer: refusal },
	]);
});

test("a blocker releases the active claim and an explicit failure stays retryable", async () => {
	const send = client();
	const credential = await issue(owner);
	const ask = { ...question, idempotency_key: randomUUID() };
	const { turn, conversation_id } = await send("/turns", 202, ask);
	const chat = `/conversations/${conversation_id}` as const;
	const current = async () => (await send(chat, 200)).turns[0];
	const first = await claim(credential);
	assert.equal(
		(
			await complete(credential, {
				kind: "plan_limited",
				claim_id: first.claim_id,
			})
		).status,
		204,
	);
	assert.equal(
		(await current())?.waiting_reason,
		"Doc is paused until your Claude plan resets.",
	);
	assert.equal((await poll(credential, "plan_limited")).status, 204);

	const second = await claim(credential);
	assert.equal(
		(await complete(credential, { kind: "failed", claim_id: second.claim_id }))
			.status,
		204,
	);
	assert.equal((await current())?.state, "failed");
	const retry = await send("/turns", 202, ask);
	assert.equal(retry.turn.id, turn.id);
	assert.equal(
		retry.turn.waiting_reason,
		"Doc is waiting for a free slot on your Mac.",
	);

	const third = await claim(credential);
	assert.equal(
		(await complete(credential, { kind: "failed", claim_id: third.claim_id }))
			.status,
		204,
	);
	await send("/turns", 202, {
		...ask,
		idempotency_key: randomUUID(),
		conversation_id,
	});
	assert.equal((await send("/turns", 409, ask)).error, "turn_superseded");
});

for (const launch of [
	{ kind: "deal", workflow: "deal_follow_up" },
	{ kind: "email", workflow: "email_reply" },
	{ kind: "email", workflow: "email_filing", proposal_id: randomUUID() },
]) {
	test(`a named ${launch.workflow} workflow survives replay, reload, claim and Retry`, async () => {
		const send = client();
		const context = { ...launch, id: randomUUID() };
		const ask = { ...question, context };
		const first = await send("/turns", 202, ask);
		assert.deepEqual(first.turn.context, context);
		const replay = await send("/turns", 202, ask);
		assert.equal(replay.turn.id, first.turn.id);
		const chat = await send(`/conversations/${first.conversation_id}`, 200);
		assert.deepEqual(
			chat.turns.map(({ context }) => context),
			[context],
		);

		const { credential } = await docLinkOwnerTransaction(
			connectionString,
			owner,
			(tx) => issueDocLink(tx, owner),
		);
		const work = await claim(credential);
		assert.deepEqual(work.turn.context, context);
		assert.equal(
			(await complete(credential, { kind: "failed", claim_id: work.claim_id }))
				.status,
			204,
		);
		const retry = await send("/turns", 202, ask);
		assert.equal(retry.turn.id, first.turn.id);
		assert.equal(retry.turn.state, "queued");
		assert.deepEqual((await claim(credential)).turn.context, context);
	});
}

test("bounds questions and pages stable ties by conversation ID", async () => {
	const send = client();
	const prefix = "📋".repeat(4000);
	const ask = {
		...question,
		idempotency_key: randomUUID(),
		context: { kind: "deal", id: randomUUID() },
	};
	assert.equal(
		(await send("/turns", 400, { ...ask, question: `${prefix}a` })).error,
		"invalid_field_value",
	);
	assert.equal(
		(await send("/turns", 400, { ...ask, question: "   " })).error,
		"invalid_field_value",
	);
	const saved = await send("/turns", 202, { ...ask, question: prefix });
	assert.deepEqual(saved.turn.context, ask.context);
	const { rows } = await db.query<{ id: string }>(
		`with chats as (
		insert into doc_conversation (id, owner_user_id, created_at)
		select gen_random_uuid(), $1, '2099-01-01' from generate_series(1, 31) returning id
	), turns as (
		insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state)
		select id, $1, 1, gen_random_uuid(), 'example', 'Sample', 'failed' from chats
	) select id from chats order by id desc`,
		[owner],
	);
	const page = await send("/conversations", 200);
	assert.deepEqual(
		page.conversations.map((chat: { id: string }) => chat.id),
		rows.slice(0, 30).map(({ id }) => id),
	);
	assert.equal(page.next_before, rows[29]?.id);
	const older = await send(`/conversations?before=${page.next_before}`, 200);
	assert.equal(older.conversations[0]?.id, rows[30]?.id);
	assert.equal(older.next_before, null);
	const { conversation } = await send(
		`/conversations/${saved.conversation_id}`,
		200,
	);
	assert.equal(conversation.title, "📋".repeat(80));
});

test("Doc comparison queues two exact same-kind picks and preserves old single picks", async () => {
	const send = client();
	const credential = await issue(owner);
	const first = await sharedDeal("Example Birch Clinic");
	await db.query(`begin; set local engine.job = 'old_system';
		insert into phase (slug, label) values ('closed', 'Closed') on conflict do nothing;
		insert into deal_phase_change (deal_id, happened_at, phase)
			values ('${first.ref.id}', '2026-01-01', 'closed');
		commit;`);
	const second = await sharedDeal("Example Birch Clinic");
	const legacy = await send("/turns", 202, {
		...question,
		idempotency_key: randomUUID(),
		context: first.ref,
	});
	const oldClaim = await claim(credential);
	assert.deepEqual(oldClaim.turn.context, first.ref);
	assert.equal(
		(
			await complete(credential, {
				kind: "failed",
				claim_id: oldClaim.claim_id,
			})
		).status,
		204,
	);
	const ask = {
		idempotency_key: randomUUID(),
		conversation_id: legacy.conversation_id,
		question: "Compare these in one section per deal just this time.",
	};
	for (const records of [
		[first.ref, { ...first.ref, id: first.ref.id.toUpperCase() }],
		[first.ref, { ...second.ref, kind: "lead" }],
	]) {
		await send("/turns", 400, {
			...ask,
			context: { kind: "comparison", records },
		});
	}
	await send("/turns", 404, {
		...ask,
		context: {
			kind: "comparison",
			records: [first.ref, { kind: "deal", id: randomUUID() }],
		},
	});
	const context = { kind: "comparison", records: [first.ref, second.ref] };
	const reserved = await send("/turns", 202, { ...ask, context });
	assert.deepEqual(reserved.turn.context, context);
	const current = await claim(credential);
	assert.deepEqual(current.turn.context, context);
	assert.equal(current.turn.question, ask.question);
	const chat = await send(`/conversations/${legacy.conversation_id}`, 200);
	assert.deepEqual(
		chat.turns.map((turn) => turn.context),
		[first.ref, context],
	);
});

test("the Doc record picker distinguishes same-name deals without cities", async () => {
	const name = "Zaffre Meridian Orthodontics";
	const first = await sharedDeal(name);
	const second = await sharedDeal();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into phase (slug, label) values ('closed', 'Closed'), ('research', 'Research') on conflict do nothing;
		insert into deal_phase_change (deal_id, happened_at, phase)
			values ('${first.ref.id}', '2026-01-01', 'closed'), ('${second.ref.id}', '2026-01-01', 'research');
		update deal set name = '${name}', owner_user_id = '${owner}' where id = '${second.ref.id}';
		commit;`);
	const { records } = await client()(
		`/records?query=${encodeURIComponent(name)}`,
		200,
	);
	assert.equal(records.length, 2);
	assert.deepEqual(
		records.find(({ ref }) => ref.id === first.ref.id),
		{
			...first,
			label: name,
			city: null,
			phase: "Closed",
			owner: "Example Two",
		},
	);
	assert.deepEqual(
		records.find(({ ref }) => ref.id === second.ref.id),
		{
			...second,
			label: name,
			city: null,
			phase: "Research",
			owner: "Example One",
		},
	);
});

test("Doc rejects a comparison answer with no sources before any tool call", async () => {
	const send = client();
	const credential = await issue(owner);
	const first = await sharedDeal("Example Maple Clinic");
	const second = await sharedDeal("Example Willow Clinic");
	const queued = await send("/turns", 202, {
		idempotency_key: randomUUID(),
		question: "Compare these two deals.",
		context: { kind: "comparison", records: [first.ref, second.ref] },
	});
	const current = await claim(credential);
	assert.equal(current.turn.id, queued.turn.id);
	const response = await complete(credential, {
		kind: "answered",
		claim_id: current.claim_id,
		answer: {
			kind: "answer",
			text: "Synthetic comparison with no sources.",
			sources: [],
		},
	});
	const { turns } = await send(`/conversations/${queued.conversation_id}`, 200);
	const [saved] = turns;
	assert.ok(saved);
	assert.deepEqual(
		{ status: response.status, state: saved.state, answer: saved.answer },
		{ status: 422, state: "working", answer: null },
	);
});

test("lists chats by their newest message and marks busy or waiting chats", async () => {
	const [working, waiting, idle] = [randomUUID(), randomUUID(), randomUUID()];
	const proposal = {
		kind: "answer",
		text: "Proposed save",
		sources: [],
		proposal: { kind: "note", text: "Sample" },
	};
	await db.query(
		`insert into doc_conversation (id, owner_user_id, created_at) values
			($1, $4, '2001-01-01'), ($2, $4, '2002-01-01'), ($3, $4, '2003-01-01')`,
		[working, waiting, idle, owner],
	);
	await db.query(
		`insert into doc_turn (conversation_id, owner_user_id, position, created_at, idempotency_key,
			request_hash, question, state, answer)
		select chat, $4, position, at, gen_random_uuid(), 'example', 'Sample', state, answer
		from (values
			($1::uuid, 1, '2001-01-01'::timestamptz, 'answered', $5::jsonb),
			($1, 2, '2005-01-01', 'queued', null),
			($2, 1, '2002-01-01', 'answered', $5),
			($2, 2, '2004-01-01', 'answered', $6),
			($3, 1, '2003-01-01', 'failed', null)
		) turn (chat, position, at, state, answer)`,
		[working, waiting, idle, owner, refusal, proposal],
	);
	const send = client();
	const marks = async (
		path: "/conversations" | `/conversations?before=${string}`,
	) =>
		(await send(path, 200)).conversations.map(
			({ id, last_message_at, state }) => ({
				id,
				last: new Date(last_message_at).toISOString(),
				state,
			}),
		);
	assert.deepEqual(await marks("/conversations"), [
		{ id: working, last: "2005-01-01T00:00:00.000Z", state: "working" },
		{ id: waiting, last: "2004-01-01T00:00:00.000Z", state: "waiting_ok" },
		{ id: idle, last: "2003-01-01T00:00:00.000Z", state: null },
	]);
	assert.deepEqual(
		(await marks(`/conversations?before=${waiting}`)).map(({ id }) => id),
		[idle],
	);
	const selected = `/conversations?ids=${waiting},${idle}` as const;
	const summaries = await send(selected, 200);
	assert.deepEqual(
		summaries.conversations.map(({ id, state }) => ({ id, state })),
		[
			{ id: waiting, state: "waiting_ok" },
			{ id: idle, state: null },
		],
	);
	assert.equal(summaries.next_before, null);
	assert.deepEqual((await client("dell")(selected, 200)).conversations, []);
	assert.equal(
		(await send(`/conversations?ids=${Array(31).fill(working).join(",")}`, 400))
			.error,
		"invalid_field_value",
	);
	const { conversation } = await send(`/conversations/${working}`, 200);
	assert.equal(conversation.state, "working");

	await db.query(
		"update doc_turn set state = 'answered', answer = $2 where conversation_id = $1",
		[
			idle,
			{
				kind: "clarification",
				text: "Which record did you mean?",
				sources: [],
				proposal: null,
			},
		],
	);
	assert.equal(
		(await send(`/conversations/${idle}`, 200)).conversation.state,
		"waiting_ok",
	);
});

test("the database enforces private ownership and valid turn rows", async () => {
	const conversation = randomUUID();
	const working = randomUUID();
	const key = randomUUID();
	await db.query(
		"insert into doc_conversation (id, owner_user_id) values ($1, $2)",
		[conversation, owner],
	);
	const invalid = [
		[{ state: "working", claim: randomUUID() }, "23505"],
		[{ position: 1 }, "23505"],
		[{ idempotency_key: key }, "23505"],
		[{ partner: other }, "23503"],
		[{ state: "answered" }, "23514"],
		[{ position: 0 }, "23514"],
		[{ question: "a".repeat(4001) }, "23514"],
	] as const;
	const insert = ({
		id = randomUUID(),
		partner = owner,
		position = 2,
		idempotency_key = randomUUID(),
		question = "Sample",
		state = "failed",
		claim = null,
	}: {
		id?: string;
		partner?: string;
		position?: number;
		idempotency_key?: string;
		question?: string;
		state?: string;
		claim?: string | null;
	}) =>
		db.query(
			`insert into doc_turn
			(id, conversation_id, owner_user_id, position, idempotency_key, question, request_hash, state, claim_id, claim_until, claim_state)
			values ($1, $2, $3, $4, $5, $6, 'example', $7, $8::uuid, case when $8 is not null then 'infinity'::timestamptz end, case when $8 is not null then '{"reads":0,"sources":{}}'::jsonb end)`,
			[
				id,
				conversation,
				partner,
				position,
				idempotency_key,
				question,
				state,
				claim,
			],
		);
	await insert({
		id: working,
		position: 1,
		idempotency_key: key,
		state: "working",
		claim: randomUUID(),
	});
	for (const [fields, code] of invalid)
		await assert.rejects(insert(fields), { code });
	await assert.rejects(
		db.query(
			"update doc_turn set confirmation_key = gen_random_uuid() where id = $1",
			[working],
		),
		{ code: "23514" },
	);
	for (const table of ["doc_conversation", "doc_turn"]) {
		await db.query("begin; set local role engine_reader");
		try {
			await assert.rejects(db.query(`select * from ${table}`), {
				code: "42501",
			});
		} finally {
			await db.query("rollback");
		}
		await db.query("begin; set local role engine");
		try {
			const visible = () =>
				db.query(`select id from ${table} where owner_user_id = $1`, [owner]);
			await db.query("select set_config('engine.user_id', $1, true)", [other]);
			assert.deepEqual((await visible()).rows, []);
			await db.query("select set_config('engine.user_id', $1, true)", [owner]);
			assert.ok((await visible()).rows.length);
			await db.query("set local engine.job = 'agent'");
			assert.deepEqual((await db.query(`select * from ${table}`)).rows, []);
		} finally {
			await db.query("rollback");
		}
	}
});

test("the engine role cannot insert another partner's Doc rows", async () => {
	const { rows } = await db.query<{ id: string }>(
		"insert into doc_conversation (owner_user_id) values ($1) returning id",
		[owner],
	);
	const conversation = rows[0]?.id;
	assert.ok(conversation);
	for (const [statement, values] of [
		["insert into doc_conversation (owner_user_id) values ($1)", [owner]],
		[
			`insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state)
		values ($1, $2, 1, gen_random_uuid(), 'example', 'Sample', 'failed')`,
			[conversation, owner],
		],
	] satisfies [string, string[]][]) {
		await db.query("begin; set local role engine");
		try {
			await db.query("select set_config('engine.user_id', $1, true)", [other]);
			await assert.rejects(db.query(statement, values), { code: "42501" });
		} finally {
			await db.query("rollback");
		}
	}
});

test("the database refuses a Doc conversation owned by a non-partner", async () => {
	await assert.rejects(
		db.query("insert into doc_conversation (owner_user_id) values ($1)", [
			nonPartner,
		]),
		{ code: "23503" },
	);
});

test("an answered proposal needs a matching save receipt at commit", async () => {
	await db.query("begin");
	try {
		await db.query(
			`with conversation as (
				insert into doc_conversation (owner_user_id) values ($1) returning id
			)
			insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key,
				request_hash, question, state, answer, confirmation_key)
			select id, $1, 1, gen_random_uuid(), 'example', 'Sample', 'answered', $2, gen_random_uuid()
			from conversation`,
			[
				owner,
				{
					kind: "answer",
					text: "A proposed note",
					sources: [],
					proposal: { kind: "note", text: "Sample" },
				},
			],
		);
		await assert.rejects(db.query("commit"), { code: "23503" });
	} finally {
		await db.query("rollback");
	}
});

test("read-only history stops at revoked mail before taking the latest 12 private answers", async () => {
	const mail = await replyEmail();
	const conversation = randomUUID();
	await db.query(
		"insert into doc_conversation (id, owner_user_id) values ($1, $2)",
		[conversation, owner],
	);
	await db.query(
		`insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key, request_hash,
			question, state, answer, share_sources)
		select $1, $2, position, gen_random_uuid(), 'example', 'Question ' || position,
			case when position = 15 then 'failed' else 'answered' end,
			case when position <> 15 then '{"kind":"refusal","text":"Sample","sources":[],"proposal":null}'::jsonb end,
			case when position = 2 then $3::jsonb else '[]'::jsonb end
		from generate_series(1, 16) position`,
		[conversation, owner, JSON.stringify([{ kind: "email", id: mail }])],
	);
	const history = (user: string) =>
		nextTransaction(connectionString, "job", async (tx) => {
			await setNextReadViewer(tx, user);
			return recentDocTurns(tx, user, conversation, 16);
		});
	assert.deepEqual(await history(other), []);
	const own = await history(owner);
	assert.deepEqual(
		own.map(({ question }) => question),
		Array.from({ length: 12 }, (_, i) => `Question ${i + 3}`),
	);
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		delete from email_mailbox using stamp where activity_id = $1 and user_id = $2`,
		[mail, owner],
	);
	assert.deepEqual(
		(await history(owner)).map((turn) => turn.question),
		["Question 1"],
	);
});

test("the claim-state migration preserves old turns and enforces one queued or working turn", async (t) => {
	const old = copyTest();
	await old.setup();
	t.after(old.cleanup);
	await old.db.query(`alter table reply_draft drop constraint reply_draft_confirmed_doc_turn_owner_fkey;
		drop function vendor_outreach_session(uuid);
		drop table doc_deal_decision, doc_debrief_draft, doc_nudge_draft, weekly_update;
		drop table doc_email_draft cascade;
		drop table doc_knowledge_revision, doc_ontology_revision, doc_skill_session, doc_chat_share, doc_local_filing;
		alter table home_update drop constraint home_update_doc_child, drop constraint home_update_doc_turn;
		drop table doc_standing_occurrence, doc_standing_job, doc_turn_attachment;
		drop table doc_provider_thread, doc_child_job, doc_turn, doc_conversation`);
	await old.db.query(await readSchema("add-doc-conversations.sql"));
	const partner = randomUUID();
	const chat = randomUUID();
	const claim = randomUUID();
	await old.db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${partner}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) values ('${partner}', 'joe', true);
		insert into doc_conversation (id, owner_user_id) values ('${chat}', '${partner}');
		insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key, request_hash,
			question, state, claim_id, claim_until)
		values ('${chat}', '${partner}', 1, gen_random_uuid(), 'example', 'Existing question', 'working', '${claim}', 'infinity');
		commit;`);
	await old.db.query(await readSchema("add-doc-turn-claim.sql"));
	assert.deepEqual(
		(await old.db.query("select claim_id, claim_state, question from doc_turn"))
			.rows,
		[
			{
				claim_id: claim,
				claim_state: { reads: 0, sources: {} },
				question: "Existing question",
			},
		],
	);
	const queue = (position: number) =>
		old.db.query(
			`insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state)
			values ($1, $2, $3, gen_random_uuid(), 'example', 'Queued question', 'queued')`,
			[chat, partner, position],
		);
	await assert.rejects(queue(2), { code: "23505" });
	await assert.rejects(old.db.query("update doc_turn set claim_state = null"), {
		code: "23514",
	});
	await old.db.query(
		"update doc_turn set state = 'failed', claim_id = null, claim_until = null, claim_state = null",
	);
	await queue(2);
	await assert.rejects(queue(3), { code: "23505" });
	await assert.rejects(
		old.db.query(
			"update doc_turn set claim_state = '{}' where state = 'queued'",
		),
		{ code: "23514" },
	);
});

test("a first question and follow-ups cite the exact records and ask which lead when names match", async () => {
	const send = client();
	const credential = await issue(owner);
	const shared = await sharedDeal();
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		update deal set name = 'Example Cedar Lease' from stamp where id = $1`,
		[shared.ref.id],
	);
	const north = await exampleLead("Example Juniper", "person");
	const south = await exampleLead("Example Juniper", "person");
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into deal_party (deal_id, party_id, role) select $1, $2, 'lead' from stamp`,
		[shared.ref.id, south.ref.id],
	);
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		update party set city = case id when $1 then 'Sample North' else 'Sample South' end
		from stamp where id in ($1, $2)`,
		[north.ref.id, south.ref.id],
	);
	const mcp = (claim_id: string) => async (name: string, args: object) => {
		const response = await mac.request(
			"/mcp",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${credential}`,
					"Doc-Claim-Id": claim_id,
					"Content-Type": "application/json",
					Accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: { name, arguments: args },
				}),
			},
			{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
		);
		const { result } = await response.json<{
			result: { isError?: boolean; content: { text: string }[] };
		}>();
		assert.ok(!result.isError, JSON.stringify(result));
		return JSON.parse(result.content[0]?.text ?? "null");
	};
	let chat: string | undefined;
	async function ask(
		question: string,
		model: (
			tool: ReturnType<typeof mcp>,
			cited: { ref: { id: string }; label: string }[],
		) => Promise<object>,
	) {
		const queued = await send("/turns", 202, {
			idempotency_key: randomUUID(),
			question,
			...(chat && { conversation_id: chat }),
		});
		chat = queued.conversation_id;
		const work = await claimOpinion(credential);
		assert.equal(work.turn.question, question);
		const cited = work.history.at(-1)?.answer.sources ?? [];
		const answer = await model(mcp(work.claim_id), cited);
		const finished = await complete(credential, {
			kind: "answered",
			claim_id: work.claim_id,
			provider: work.run_with.provider,
			answer,
		});
		assert.equal(finished.status, 204);
		const { turns } = await send(`/conversations/${chat}`, 200);
		return turns.at(-1)?.answer;
	}
	const cite = (tool: ReturnType<typeof mcp>, source: string) =>
		tool("validate_answer", {
			kind: "answer",
			text: "Sample",
			sources: [source],
		});
	const dealSource = { ...shared, label: "Example Cedar Lease" };

	const first = await ask("Who owns Example Cedar Lease?", async (tool) => {
		const [match] = await tool("find", {
			query: "Example Cedar Lease",
			kind: "deal",
		});
		assert.equal(
			(await tool("read", { source: match.source })).owner,
			"Example Two",
		);
		return cite(tool, match.source);
	});
	assert.deepEqual(first, {
		kind: "answer",
		text: "Sample",
		sources: [dealSource],
		proposal: null,
	});

	const followUp = await ask(
		"What else should I know about it?",
		async (tool, cited) => {
			const [previous] = cited;
			const [match] = await tool("find", {
				query: previous?.ref.id,
				kind: "deal",
			});
			await tool("read", { source: match.source });
			return cite(tool, match.source);
		},
	);
	assert.deepEqual(followUp, first);

	const choice = await ask("How is Example Juniper doing?", async (tool) => {
		const clarification = await tool("find", {
			query: "Example Juniper",
			kind: "lead",
		});
		assert.equal(clarification.kind, "clarification");
		return tool("validate_answer", {
			kind: "answer",
			text: "Guessed.",
			sources: [],
		});
	});
	assert.deepEqual(choice, {
		kind: "clarification",
		text: "Which of these records did you mean?",
		sources: [
			{
				...north,
				label: "Example Juniper",
				city: "Sample North",
				deal_count: 0,
			},
			{
				...south,
				label: "Example Juniper",
				city: "Sample South",
				deal_count: 1,
			},
		].sort((a, b) => (a.ref.id < b.ref.id ? -1 : 1)),
		proposal: null,
	});

	const picked = await ask("The one in Sample South.", async (tool, cited) => {
		const chosen = cited.find(
			(record) => "city" in record && record.city === "Sample South",
		);
		const [match] = await tool("find", {
			query: chosen?.ref.id,
			kind: "lead",
		});
		assert.equal(
			(await tool("read", { source: match.source })).stage,
			"Qualified",
		);
		return cite(tool, match.source);
	});
	assert.deepEqual(picked, {
		kind: "answer",
		text: "Sample",
		sources: [{ ...south, label: "Example Juniper" }],
		proposal: null,
	});

	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		update party set name = case id when $1 then 'Juniper Medical' else 'Juniper Clinic' end
		from stamp where id in ($1, $2)`,
		[north.ref.id, south.ref.id],
	);
	const differentNames = await ask(
		"Which Juniper is this about?",
		async (tool) => {
			const matches = await tool("find", { query: "Juniper", kind: "lead" });
			assert.ok(Array.isArray(matches));
			return tool("validate_answer", {
				kind: "clarification",
				text: "Which Juniper did you mean?",
				sources: matches.map((match) => match.source),
			});
		},
	);
	assert.deepEqual(differentNames, {
		kind: "clarification",
		text: "Which Juniper did you mean?",
		sources: [
			{
				...south,
				label: "Juniper Clinic",
				city: "Sample South",
				deal_count: 1,
			},
			{
				...north,
				label: "Juniper Medical",
				city: "Sample North",
				deal_count: 0,
			},
		],
		proposal: null,
	});
});

const nextStepProposal = {
	kind: "next_step",
	what: "Call next week",
	due_on: null,
};

async function exampleSavePlan() {
	const client_id = await exampleClient("Example Plan Client");
	const contact = await exampleLead("Example Plan Contact", "person");
	await db.query(`begin; set local engine.job = 'old_system';
		insert into phase (slug, label) values ('research', 'Research')
		on conflict do nothing;
		insert into role (slug, label) values ('client_contact', 'Client contact')
		on conflict do nothing; commit`);
	const client = {
		ref: { kind: "client", id: client_id },
		label: "Example Plan Client",
		href: `/clients?record=${client_id}`,
	};
	const person = { ...contact, label: "Example Plan Contact" };
	const target = { line_id: "deal" };
	const proposal = {
		kind: "save_plan",
		lines: [
			{
				line_id: "deal",
				kind: "new_deal",
				client,
				fields: {
					name: `Example Plan ${client_id}`,
					phase: "research",
					owner: "joe",
				},
			},
			{ line_id: "contact", kind: "client_contact", target, contact: person },
			...["expiry", "review", "signing"].map((line_id, index) => ({
				line_id,
				kind: "critical_date",
				target,
				fields: {
					kind: "loi_expiry",
					due_on: `2027-02-1${index}`,
					source: "Example LOI",
					note: line_id,
				},
			})),
		],
	};
	return { proposal, client, person };
}

test("Doc opens and revises an approved plan's requirement draft in a reply-linked chat", async () => {
	const { proposal: setup, client: company, person } = await exampleSavePlan();
	const draftLine = {
		line_id: "requirement",
		kind: "requirement_email",
		target: { line_id: "deal" },
		fields: {
			recipients: ["initial@example.test"],
			subject: "Initial subject",
			body: "Initial body",
		},
	};
	const proposal = { ...setup, lines: [...setup.lines, draftLine] };
	const send = client();
	const replyId = await storeJobDraft(await replyEmail());
	const ask = await send("/turns", 202, {
		idempotency_key: randomUUID(),
		question: "Set up the example deal and its LOI dates.",
		context: { kind: "reply_draft", id: replyId, version: 1 },
	});
	const credential = await issue(owner);
	const { claim_id } = await claim(credential);
	await db.query(
		`update doc_turn set claim_state = claim_state || jsonb_build_object('sources', $2::jsonb)
		where claim_id = $1`,
		[
			claim_id,
			{
				[`client:${company.ref.id}`]: company,
				[`lead:${person.ref.id}`]: person,
			},
		],
	);
	const finish = (proposal: object) =>
		complete(credential, {
			kind: "answered",
			claim_id,
			answer: {
				kind: "answer",
				text: "Example plan",
				sources: [company, person],
				proposal,
			},
		});
	const [deal, contact, ...dates] = proposal.lines;
	assert.equal(
		(await finish({ ...proposal, lines: [contact, deal, ...dates] })).status,
		422,
	);
	const unverified = { ...company, ref: { ...company.ref, id: randomUUID() } };
	assert.equal(
		(
			await finish({
				...proposal,
				lines: [{ ...deal, client: unverified }, contact, ...dates],
			})
		).status,
		422,
	);
	assert.equal(
		(
			await finish({
				...proposal,
				lines: [...proposal.lines, { kind: "reply_draft", line_id: "mail" }],
			})
		).status,
		422,
	);
	assert.equal(
		(
			await finish({
				...proposal,
				lines: [...proposal.lines, { ...draftLine, line_id: "second-mail" }],
			})
		).status,
		422,
	);
	const tool = await mac.request(
		"/mcp",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Doc-Claim-Id": claim_id,
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: {
					name: "propose_save",
					arguments: {
						...proposal,
						lines: [
							{ ...deal, client: `client:${company.ref.id}` },
							{ ...contact, contact: `lead:${person.ref.id}` },
							...dates,
						],
					},
				},
			}),
		},
		{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
	);
	assert.equal(tool.status, 200);
	const { result: toolResult } = await tool.json<{
		result: { isError?: boolean; content: { text: string }[] };
	}>();
	assert.ok(
		!toolResult.isError,
		toolResult.content[0]?.text ?? "Expected a save plan",
	);
	const offered = JSON.parse(toolResult.content[0]?.text ?? "null");
	assert.deepEqual(offered, proposal);
	assert.equal((await finish(offered)).status, 204);
	const preview = await send(sharePreview(ask.conversation_id), 200, {
		recipient_user_id: other,
	});
	assert.deepEqual(preview.turns, []);
	assert.equal(preview.withheld_turn_count, 1);
	const draftPath = `/email-drafts/${ask.turn.id}` as const;
	await send(draftPath, 404);
	const approvalPath = `/turns/${ask.turn.id}/confirmation` as const;
	const approval = {
		idempotency_key: randomUUID(),
		edits: {
			lines: [
				{ line_id: draftLine.line_id, edits: docEmailValues },
				{ line_id: "expiry" },
				{ line_id: "contact" },
				{ line_id: "deal" },
			],
		},
	};
	await send(approvalPath, 400, {
		...approval,
		edits: {
			lines: [
				{ line_id: draftLine.line_id, edits: { target: draftLine.target } },
			],
		},
	});
	const { result } = await send(approvalPath, 200, approval);
	const lines = (result as PlanReceipt).lines;
	assert.deepEqual(
		lines.map(({ status }) => status),
		["applied", "applied", "applied", "skipped", "skipped", "applied"],
	);
	const dealId = lines[0]?.result?.id;
	assert.ok(dealId);
	assert.equal(lines[1]?.result?.deal_id, dealId);
	assert.equal(lines[2]?.result?.deal_id, dealId);
	assert.deepEqual(lines.at(-1)?.result, {
		kind: "requirement_email",
		id: ask.turn.id,
		deal_id: dealId,
		href: `/api/engine/doc${draftPath}`,
	});
	assert.equal(lines.at(-1)?.undo, undefined);
	const card = await send(draftPath, 200);
	assert.partialDeepStrictEqual(card, {
		id: ask.turn.id,
		conversation_id: ask.conversation_id,
		target_kind: "deal",
		target_id: dealId,
		mailbox_user_id: owner,
		approved: false,
		version: 1,
		...docEmailValues,
		copies: [],
	});
	assert.deepEqual(
		(await docEmailJob("/doc-email-releases", 200)).releases,
		[],
	);
	assert.deepEqual(await send(approvalPath, 200, approval), {
		result,
		replayed: true,
	});
	assert.deepEqual(
		(await docEmailJob("/doc-email-releases", 200)).releases,
		[],
	);
	const chat = await send(`/conversations/${ask.conversation_id}`, 200);
	assert.deepEqual(chat.turns[0]?.email_draft, card);
	assert.deepEqual(chat.turns[0]?.confirmation, result);
	const saved = docEmailCard.parse(
		await send(`${draftPath}/edit`, 200, {
			idempotency_key: randomUUID(),
			version: 1,
			subject: "Final subject",
		}),
	);
	assert.equal(saved.version, 2);
	assert.equal(saved.subject, "Final subject");
	assert.deepEqual(
		(await docEmailJob("/doc-email-releases", 200)).releases,
		[],
	);
	const revise = {
		idempotency_key: randomUUID(),
		conversation_id: ask.conversation_id,
		question: "Change only the draft subject.",
		context: {
			kind: "deal",
			skill: "requirement_email",
			id: dealId,
			email_revision: {
				draft_id: ask.turn.id,
				version: saved.version,
				fields: ["subject"],
			},
		},
	};
	const decoy = await sharedDeal();
	await send("/turns", 404, {
		...revise,
		context: { ...revise.context, id: decoy.ref.id },
	});
	await client("dell")("/turns", 404, revise);
	const stale = await send("/turns", 409, {
		...revise,
		context: {
			...revise.context,
			email_revision: { ...revise.context.email_revision, version: 1 },
		},
	});
	assert.equal(stale.error, "version_conflict");
	const queued = await send("/turns", 202, revise);
	assert.equal(queued.conversation_id, ask.conversation_id);
	assert.deepEqual(queued.turn.context, revise.context);
	await send("/turns", 400, {
		...revise,
		idempotency_key: randomUUID(),
		context: { ...revise.context, version: 1 },
	});
	const revision = await claim(credential);
	assert.partialDeepStrictEqual(revision.turn.context, {
		email_revision: { ...docEmailValues, subject: saved.subject },
	});
	const revisedSubject = "Revised requirements";
	const revised = await complete(credential, {
		claim_id: revision.claim_id,
		kind: "answered",
		answer: {
			kind: "answer",
			text: "I revised the subject.",
			sources: [],
			proposal: { kind: "new_email_revision", subject: revisedSubject },
		},
	});
	assert.equal(revised.status, 204, await revised.text());
	assert.partialDeepStrictEqual(await send(draftPath, 200), {
		...docEmailValues,
		subject: revisedSubject,
		version: 3,
		copies: [],
	});
	assert.deepEqual(
		(await docEmailJob("/doc-email-releases", 200)).releases,
		[],
	);
	const sendApproval = {
		cc: docPartnerCc,
		...docEmailValues,
		subject: revisedSubject,
		idempotency_key: randomUUID(),
		version: 3,
	};
	await client("dell")(`${draftPath}/approval`, 404, sendApproval);
	const approved = docEmailCard.parse(
		await send(`${draftPath}/approval`, 200, sendApproval),
	);
	const [copy] = approved.copies;
	assert.ok(copy);
	const releasePath = `/reply-drafts/${copy.draft_id}`;
	const lease = await docEmailJob(`${releasePath}/claim`, 200, {
		version: copy.version,
	});
	assert.partialDeepStrictEqual(lease.manifest, {
		kind: "doc_new_email",
		doc_email_draft_id: ask.turn.id,
		target_kind: "deal",
		target_id: dealId,
		to: copy.recipient,
		subject: revisedSubject,
		body: docEmailValues.body,
	});
	assert.equal(
		(
			await docEmailJob(`${releasePath}/dispatch`, 200, {
				version: copy.version,
				attempt_id: randomUUID(),
				claim_token: lease.claim_token,
				manifest_sha256: lease.manifest_sha256,
			})
		).granted,
		true,
	);
	assert.deepEqual(
		(await client()(`/conversations/${ask.conversation_id}`, 200)).turns[0]
			?.answer,
		{
			kind: "answer",
			text: "Example plan",
			sources: [company, person],
			proposal,
		},
	);
});

type PlanReceipt = {
	kind: "save_plan";
	lines: {
		line_id: string;
		status: string;
		error?: string;
		idempotency_key?: string;
		result?: { id: string; deal_id: string };
		undo?: { idempotency_key: string };
		undone?: true;
	}[];
};

async function exampleCompanyContact(name: string) {
	const companyId = await exampleClient("Example Contact Practice");
	const personId = randomUUID();
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true)), person as (
			insert into party (id, kind, name) select $1, 'person', $2 from stamp returning id
		)
		insert into party_company (person_id, company_id) select id, $3 from person`,
		[personId, name, companyId],
	);
	await db.query(`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into role (slug, label) select 'client_contact', 'Client contact' from stamp on conflict do nothing`);
	return {
		ref: { kind: "contact", id: personId },
		label: name,
		href: `/relationships?node=party:${personId}`,
	};
}

test("Doc finds a company contact by name and ID, then links and undoes the exact person", async () => {
	const name = "Example Practice Coordinator";
	const contact = await exampleCompanyContact(name);
	const personId = contact.ref.id;
	const target = await sharedDeal("Example Contact Deal");
	const send = client();
	const { turn } = await send("/turns", 202, {
		idempotency_key: randomUUID(),
		question: "Link the practice coordinator to the deal.",
	});
	const credential = await issue(owner);
	const { claim_id } = await claim(credential);
	async function tool<T>(name: string, args: object): Promise<T> {
		const response = await mac.request(
			"/mcp",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${credential}`,
					"Doc-Claim-Id": claim_id,
					"Content-Type": "application/json",
					Accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: { name, arguments: args },
				}),
			},
			{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
		);
		assert.equal(response.status, 200);
		const { result } = await response.json<{
			result: { isError?: boolean; content: { text: string }[] };
		}>();
		assert.ok(!result.isError, JSON.stringify(result));
		return JSON.parse(result.content[0]?.text ?? "null");
	}
	const contactKey = `contact:${personId}`;
	const targetKey = `deal:${target.ref.id}`;
	const exact = await tool<object[]>("find", { query: personId, kind: "all" });
	assert.deepEqual(exact, [
		{ ...contact, source: contactKey, city: null, deal_count: 0 },
	]);
	const [named] = await tool<object[]>("find", { query: name, kind: "all" });
	assert.deepEqual(named, exact[0]);
	assert.deepEqual((await send(`/records?query=${personId}`, 200)).records, []);
	await tool("find", { query: target.ref.id, kind: "deal" });
	assert.equal(
		(await tool<{ name: string }>("read", { source: contactKey })).name,
		name,
	);
	const proposal = await tool<object>("propose_save", {
		kind: "save_plan",
		lines: [
			{
				line_id: "contact",
				kind: "client_contact",
				target: targetKey,
				contact: contactKey,
			},
		],
	});
	assert.deepEqual(proposal, {
		kind: "save_plan",
		lines: [
			{
				line_id: "contact",
				kind: "client_contact",
				target: { ...target, label: "Example Contact Deal" },
				contact,
			},
		],
	});
	const finish = (proposal: object) =>
		complete(credential, {
			kind: "answered",
			claim_id,
			answer: {
				kind: "answer",
				text: "Link the example contact.",
				sources: [contactKey, targetKey],
				proposal,
			},
		});
	assert.equal(
		(await finish({ kind: "note", source: contactKey, text: "Example note" }))
			.status,
		422,
	);
	assert.equal((await finish(proposal)).status, 204);
	const path = `/turns/${turn.id}/confirmation` as const;
	const approval = {
		idempotency_key: randomUUID(),
		edits: { lines: [{ line_id: "contact" }] },
	};
	await client("dell")(path, 404, approval);
	const confirmed = await send(path, 200, approval);
	const [saved] = (confirmed.result as PlanReceipt).lines;
	assert.equal(
		saved?.status,
		"applied",
		saved?.error ?? "Expected a contact receipt",
	);
	assert.deepEqual(saved.result, {
		kind: "client_contact",
		id: personId,
		deal_id: target.ref.id,
		href: target.href,
		contact_label: name,
	});
	const linked = () =>
		db.query(
			"select party_id from deal_party where deal_id = $1 and role = 'client_contact'",
			[target.ref.id],
		);
	assert.deepEqual((await linked()).rows, [{ party_id: personId }]);
	assert.ok(saved.undo);
	const undo = `${path}/contact/undo` as const;
	await client("dell")(undo, 404, saved.undo);
	await send(undo, 200, saved.undo);
	assert.deepEqual((await linked()).rows, []);
});

test("Doc refuses a company contact whose current client link or person is gone", async () => {
	const contact = await exampleCompanyContact("Example Former Contact");
	const target = { ...(await sharedDeal()), label: "Example Deal" };
	const proposal = {
		kind: "save_plan",
		lines: [{ line_id: "contact", kind: "client_contact", target, contact }],
	};
	const send = client();
	const confirm = async (
		path: Awaited<ReturnType<typeof answeredProposal>>["path"],
	) => {
		const { result } = await send(path, 200, {
			idempotency_key: randomUUID(),
			edits: { lines: [{ line_id: "contact" }] },
		});
		assert.deepEqual((result as PlanReceipt).lines, [
			{ line_id: "contact", status: "failed", error: "target_changed" },
		]);
	};
	const ended = await answeredProposal(proposal);
	await exampleCompanyContact("Example Current Contact");
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		update party_company set ended_on = current_date from stamp where person_id = $1`,
		[contact.ref.id],
	);
	await confirm(ended.path);
	const deleted = await answeredProposal(proposal);
	await db.query(
		`begin; set local engine.job = 'old_system';
		delete from party_company where person_id = '${contact.ref.id}';
		delete from party where id = '${contact.ref.id}'; commit`,
	);
	await confirm(deleted.path);
});

test("Doc approves an edited selection in plan order, receipts each save and replays once", async () => {
	const { proposal, client: company, person } = await exampleSavePlan();
	const { path, conversation_id } = await answeredProposal(proposal);
	const decoy = await sharedDeal();
	const send = client();
	const idempotency_key = randomUUID();
	await client("dell")(path, 404, {
		idempotency_key,
		edits: { lines: [{ line_id: "deal" }] },
	});
	await send(path, 400, {
		idempotency_key,
		edits: { lines: [{ line_id: "expiry", edits: { deal_id: decoy.ref.id } }] },
	});
	const approval = {
		idempotency_key,
		edits: {
			lines: [
				{ line_id: "signing" },
				{ line_id: "expiry", edits: { due_on: "2027-02-23" } },
				{ line_id: "contact" },
				{
					line_id: "deal",
					edits: { name: `Example Edited ${company.ref.id}` },
				},
			],
		},
	};
	const [saved, replay] = await Promise.all([
		send(path, 200, approval),
		send(path, 200, approval),
	]);
	assert.equal(
		Number(saved.replayed === true) + Number(replay.replayed === true),
		1,
	);
	assert.deepEqual(saved.result, replay.result);
	const result = saved.result as PlanReceipt;
	assert.equal(result.kind, "save_plan");
	assert.deepEqual(
		result.lines.map(({ line_id, status }) => [line_id, status]),
		[
			["deal", "applied"],
			["contact", "applied"],
			["expiry", "applied"],
			["review", "skipped"],
			["signing", "applied"],
		],
	);
	const [deal, contact, expiry, , signing] = result.lines;
	const deal_id = deal?.result?.id;
	assert.ok(deal_id);
	const keys = result.lines.flatMap(({ idempotency_key }) =>
		idempotency_key ? [idempotency_key] : [],
	);
	assert.equal(new Set(keys).size, 4);
	assert.ok(!keys.includes(idempotency_key));
	const receipts = await db.query(
		"select idempotency_key from save_receipt where idempotency_key = any($1::uuid[])",
		[keys],
	);
	assert.equal(receipts.rowCount, 4);
	assert.deepEqual(
		(await db.query("select name from deal where id = $1", [deal_id])).rows,
		[{ name: `Example Edited ${company.ref.id}` }],
	);
	assert.deepEqual(
		(
			await db.query(
				"select party_id from deal_party where deal_id = $1 and role = 'client_contact'",
				[deal_id],
			)
		).rows,
		[{ party_id: person.ref.id }],
	);
	const dates = () =>
		db.query(
			"select due_on::text, status, note from critical_date where deal_id = $1 order by note",
			[deal_id],
		);
	assert.deepEqual((await dates()).rows, [
		{ due_on: "2027-02-23", note: "expiry", status: "open" },
		{ due_on: "2027-02-12", note: "signing", status: "open" },
	]);
	const changed = await send(path, 409, {
		...approval,
		edits: { lines: [{ line_id: "deal" }] },
	});
	assert.equal(changed.error, "key_reuse");
	assert.equal(deal.undo, undefined);
	assert.ok(expiry?.undo && signing?.undo && contact?.undo);
	const undo = `${path}/expiry/undo` as const;
	await client("dell")(undo, 404, expiry.undo);
	const undone = await send(undo, 200, expiry.undo);
	assert.deepEqual(await send(undo, 200, expiry.undo), {
		...undone,
		replayed: true,
	});
	assert.equal((await dates()).rows[0]?.status, "dropped");
	const chat = await send(`/conversations/${conversation_id}`, 200);
	assert.equal(
		(chat.turns[0]?.confirmation as PlanReceipt | undefined)?.lines[2]?.undone,
		true,
	);
	await db.query(
		`with actor as (select set_config('engine.user_id', $2, true))
		update critical_date set status = 'done', resolution_reason = 'Example competing save'
		from actor where id = $1`,
		[signing.result?.id, other],
	);
	assert.equal(
		(await send(`${path}/signing/undo`, 409, signing.undo)).error,
		"version_conflict",
	);
	assert.equal((await dates()).rows[1]?.status, "done");
	const contactUndo = `${path}/contact/undo` as const;
	await send(contactUndo, 200, contact.undo);
	assert.equal(
		(
			await db.query(
				"select from deal_party where deal_id = $1 and role = 'client_contact'",
				[deal_id],
			)
		).rowCount,
		0,
	);
});

test("Doc reads back committed display fields after editing a save plan", async () => {
	const { proposal, client: company } = await exampleSavePlan();
	const { path, conversation_id } = await answeredProposal(proposal);
	const send = client();
	const name = `Example Edited ${company.ref.id}`;
	const approval = {
		idempotency_key: randomUUID(),
		edits: {
			lines: [
				{ line_id: "deal", edits: { name } },
				{ line_id: "contact" },
				{
					line_id: "expiry",
					edits: { kind: "due_diligence", due_on: "2027-02-23" },
				},
			],
		},
	};
	const saved = await send(path, 200, approval);
	const chat = await send(`/conversations/${conversation_id}`, 200);
	assert.partialDeepStrictEqual(chat.turns[0]?.confirmation, {
		kind: "save_plan",
		lines: [
			{
				line_id: "deal",
				status: "applied",
				result: {
					kind: "new_deal",
					fields: { name, owner: "joe", phase: "research" },
				},
			},
			{
				line_id: "contact",
				status: "applied",
				result: {
					kind: "client_contact",
					contact_label: "Example Plan Contact",
				},
			},
			{
				line_id: "expiry",
				status: "applied",
				result: {
					kind: "critical_date",
					fields: {
						kind: "due_diligence",
						due_on: "2027-02-23",
						source: "Example LOI",
						note: "expiry",
					},
				},
			},
		],
	});
	assert.deepEqual(chat.turns[0]?.confirmation, saved.result);
	assert.deepEqual(await send(path, 200, approval), {
		...saved,
		replayed: true,
	});
});

test("Doc reloads an older save plan receipt without display fields", async () => {
	const { proposal, person } = await exampleSavePlan();
	const { id, conversation_id } = await answeredProposal(proposal);
	const key = randomUUID();
	const deal_id = randomUUID();
	const result = {
		kind: "save_plan",
		lines: [
			{
				line_id: "contact",
				status: "applied",
				idempotency_key: randomUUID(),
				result: {
					kind: "client_contact",
					id: person.ref.id,
					deal_id,
					href: `/deals?deal=${deal_id}`,
				},
			},
		],
	};
	await db.query(
		`with receipt as (
			insert into save_receipt (idempotency_key, verb, request_hash, answer, knowledge_user_id)
			values ($1, 'doc-confirmation', 'example', $2, $3) returning idempotency_key
		)
		update doc_turn set confirmation_key = receipt.idempotency_key from receipt where id = $4`,
		[key, { result }, owner, id],
	);
	const chat = await client()(`/conversations/${conversation_id}`, 200);
	assert.deepEqual(chat.turns[0]?.confirmation, result);
});

test("Doc keeps earlier receipts and stops after a save fails", async () => {
	const { proposal, client: company } = await exampleSavePlan();
	const personId = await exampleClient("Example Existing Contact", "person");
	const contact = {
		ref: { kind: "client", id: personId },
		href: `/clients?record=${personId}`,
		label: "Example Existing Contact",
	};
	const draft = {
		line_id: "requirement",
		kind: "requirement_email",
		target: { line_id: "deal" },
		fields: docEmailValues,
	};
	const lines = [...proposal.lines, draft];
	const { id, path } = await answeredProposal({
		...proposal,
		lines: lines.map((line) =>
			line.line_id === "contact" || line.line_id === "review"
				? {
						line_id: line.line_id,
						kind: "client_contact",
						target: { line_id: "deal" },
						contact,
					}
				: line,
		),
	});
	const approve = {
		idempotency_key: randomUUID(),
		edits: { lines: lines.map(({ line_id }) => ({ line_id })) },
	};
	const send = client();
	const saved = await send(path, 200, approve);
	const result = saved.result as PlanReceipt;
	await send(`/email-drafts/${id}`, 404);
	assert.deepEqual(
		result.lines.map(({ line_id, status, error }) => [line_id, status, error]),
		[
			["deal", "applied", undefined],
			["contact", "applied", undefined],
			["expiry", "applied", undefined],
			["review", "failed", "database_refused_the_statement"],
			["signing", "blocked", undefined],
			["requirement", "blocked", undefined],
		],
	);
	assert.deepEqual(await send(path, 200, approve), {
		...saved,
		replayed: true,
	});
	assert.deepEqual(
		(
			await db.query(
				"select d.name, c.note from deal d join critical_date c on c.deal_id = d.id where d.id = $1",
				[result.lines[0]?.result?.id],
			)
		).rows,
		[{ name: `Example Plan ${company.ref.id}`, note: "expiry" }],
	);
	const deal_id = result.lines[0]?.result?.id;
	assert.ok(deal_id);
	const contactUndo = result.lines[1]?.undo;
	assert.ok(contactUndo);
	const party = { party_id: personId, role: "client_contact" };
	const parties = `/deals/${deal_id}/parties`;
	await client("dell")(`${parties}/remove`, 200, {
		...party,
		idempotency_key: randomUUID(),
	});
	await client("dell")(parties, 201, {
		...party,
		idempotency_key: randomUUID(),
	});
	assert.equal(
		(await send(`${path}/contact/undo`, 409, contactUndo)).error,
		"version_conflict",
	);
	assert.equal(
		(
			await db.query(
				"select from deal_party where deal_id = $1 and party_id = $2 and role = 'client_contact'",
				[deal_id, personId],
			)
		).rowCount,
		1,
	);
});

test("Doc preserves an exact existing-deal save when opening a duplicate deal fails", async () => {
	const { proposal } = await exampleSavePlan();
	const name = "Example Duplicate Plan Deal";
	const target = { ...(await sharedDeal(name)), label: name };
	const [deal, , expiry, , signing] = proposal.lines;
	assert.ok(deal && expiry && signing);
	const lines = [
		{ ...expiry, target },
		{ ...deal, fields: { ...deal.fields, name } },
		signing,
	];
	const { path } = await answeredProposal({ ...proposal, lines });
	const { result } = await client()(path, 200, {
		idempotency_key: randomUUID(),
		edits: { lines: lines.map(({ line_id }) => ({ line_id })) },
	});
	assert.deepEqual(
		(result as PlanReceipt).lines.map(({ line_id, status, error }) => [
			line_id,
			status,
			error,
		]),
		[
			["expiry", "applied", undefined],
			["deal", "failed", "deal_name_exists"],
			["signing", "blocked", undefined],
		],
	);
	assert.deepEqual(
		(
			await db.query("select note from critical_date where deal_id = $1", [
				target.ref.id,
			])
		).rows,
		[{ note: "expiry" }],
	);
});

test("Doc confirms exactly one edited note as the recorded partner", async () => {
	const target = await sharedDeal();
	const { path, conversation_id } = await answeredProposal({
		kind: "note",
		target,
		text: "Original note",
	});
	const notes = async () =>
		(
			await db.query(
				`select a.id, a.summary, a.changed_by_user_id, a.changed_by_job
			from activity a join activity_about link on link.activity_id = a.id
			where a.kind = 'note' and link.deal_id = $1`,
				[target.ref.id],
			)
		).rows;
	assert.deepEqual(await notes(), []);
	const send = client();
	const mark = async () =>
		(await send("/conversations", 200)).conversations[0]?.state;
	assert.equal(await mark(), "waiting_ok");
	const idempotency_key = randomUUID();
	const edits = { text: "Confirmed note" };
	assert.equal(
		(await send(path, 400, { idempotency_key, edits: { what: "Call" } })).error,
		"invalid_field_value",
	);
	const { result } = await send(path, 200, { idempotency_key, edits });
	assert.equal(await mark(), null);
	const stored = await notes();
	assert.deepEqual(stored, [
		{
			id: stored[0]?.id,
			summary: edits.text,
			changed_by_user_id: owner,
			changed_by_job: null,
		},
	]);
	assert.deepEqual(result, {
		kind: "note",
		id: stored[0]?.id,
		href: target.href,
	});
	const chat = await send(`/conversations/${conversation_id}`, 200);
	assert.deepEqual(chat.turns[0]?.confirmation, result);
});

test("Doc confirms a next step on a client with the confirming partner as owner", async () => {
	const id = await exampleClient("Example Client");
	const href = `/clients?record=${id}`;
	const { path } = await answeredProposal(
		{
			...nextStepProposal,
			target: { ref: { kind: "client", id }, href },
		},
		other,
	);
	const due_on = "2027-01-12";
	const { result } = await client("dell")(path, 200, {
		idempotency_key: randomUUID(),
		edits: { due_on },
	});
	const { rows } = await db.query(
		`select id, what, due_on::text, owner_party_id, changed_by_user_id, changed_by_job
		from next_step where party_id = $1 and status = 'open'`,
		[id],
	);
	assert.deepEqual(rows, [
		{
			id: rows[0]?.id,
			what: nextStepProposal.what,
			due_on,
			owner_party_id: other,
			changed_by_user_id: other,
			changed_by_job: null,
		},
	]);
	assert.deepEqual(result, { kind: "next_step", id: rows[0]?.id, href });
});

test("concurrent Doc confirmations return the existing open step for that partner", async () => {
	const target = await sharedDeal();
	const proposal = { ...nextStepProposal, target };
	const first = await answeredProposal(proposal);
	const second = await answeredProposal(proposal);
	const third = await answeredProposal(proposal, other);
	const args = () => ({ idempotency_key: randomUUID(), edits: {} });
	const send = client();
	const outcomes = await Promise.all([
		send(first.path, [200, 409], args()),
		send(second.path, [200, 409], args()),
	]);
	const winner = outcomes.find((outcome) => outcome.result);
	const conflict = outcomes.find((outcome) => outcome.error);
	const {
		rows: [step],
	} = await db.query(
		"select id from next_step where deal_id = $1 and owner_party_id = $2 and status = 'open'",
		[target.ref.id, owner],
	);
	assert.ok(step);
	assert.deepEqual(winner?.result, {
		kind: "next_step",
		id: step.id,
		href: target.href,
	});
	assert.equal(conflict?.error, "open_step_exists");
	assert.equal(conflict.next_step_id, step.id);
	assert.equal(conflict.href, target.href);
	await client("dell")(third.path, 200, args());
	const { rows } = await db.query(
		"select owner_party_id from next_step where deal_id = $1 and status = 'open'",
		[target.ref.id],
	);
	assert.deepEqual(
		rows.map((row) => row.owner_party_id).sort(),
		[owner, other].sort(),
	);
});

test("Doc replays a lost confirmation and refuses different edits with the same key", async () => {
	const target = await sharedDeal();
	const { path } = await answeredProposal({ ...nextStepProposal, target });
	const send = client();
	const args = { idempotency_key: randomUUID(), edits: { what: "First text" } };
	const saved = await send(path, 200, args);
	assert.deepEqual(await send(path, 200, args), { ...saved, replayed: true });
	assert.equal(
		(await send(path, 409, { ...args, edits: { what: "Other text" } })).error,
		"key_reuse",
	);
	assert.equal(
		(await send(path, 409, { ...args, idempotency_key: randomUUID() })).error,
		"already_confirmed",
	);
});

test("Doc refuses a foreign turn and a proposal for a record that is gone", async () => {
	const target = await sharedDeal();
	const { path } = await answeredProposal({
		kind: "note",
		target,
		text: "Example",
	});
	const args = { idempotency_key: randomUUID(), edits: {} };
	assert.equal((await client("dell")(path, 404, args)).error, "not_found");
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		delete from deal using stamp where deal.id = $1`,
		[target.ref.id],
	);
	assert.equal((await client()(path, 409, args)).error, "target_changed");
});

const firstInsertGate = 981;
const firstInsertLock = 982;
const retryInsertGate = 983;

async function mergeAcrossConfirmationRetry(
	gate: pg.Client,
	merge: () => Promise<unknown>,
) {
	let settled: Promise<unknown> | undefined;
	try {
		const first = await waitForBlockedTransaction(gate, undefined, "advisory");
		const mergeReady = db.query("select pg_advisory_xact_lock($1)", [
			firstInsertLock,
		]);
		settled = Promise.allSettled([mergeReady]);
		const mergePid = await waitForBlockedTransaction(gate, first, "advisory");
		await gate.query("select pg_advisory_unlock($1)", [firstInsertGate]);
		await mergeReady;
		const deadline = AbortSignal.timeout(5_000);
		while (!deadline.aborted) {
			const {
				rows: [retry],
			} = await gate.query<{ pid: number; inserting: boolean }>(
				`select pid, pg_backend_pid() = any(pg_blocking_pids(pid)) as inserting
				from pg_stat_activity
				where application_name = 'doc merge retry' and wait_event_type = 'Lock'
				and pg_blocking_pids(pid) && array[pg_backend_pid(), $1::integer]`,
				[mergePid],
			);
			if (!retry) continue;
			// An unguarded retry holds the target. Let the merge wait on it before the insert takes the owner lock.
			await Promise.all([
				merge(),
				retry.inserting
					? waitForBlockedTransaction(gate, retry.pid).then(() =>
							gate.query("select pg_advisory_unlock($1)", [retryInsertGate]),
						)
					: Promise.resolve(),
			]);
			return;
		}
		assert.fail("Expected the retry to wait before the merge finished");
	} finally {
		await gate.query("select pg_advisory_unlock_all()");
		await settled;
	}
}

async function mergeDuringConfirmation({
	target,
	survivor,
	victim,
}: {
	target: Awaited<ReturnType<typeof exampleLead>>;
	survivor: string;
	victim?: "doc" | "doc-retry" | "merge";
}) {
	const { path, conversation_id } = await answeredProposal(
		{
			...nextStepProposal,
			target,
		},
		victim === "merge" ? other : owner,
	);
	const { id } = target.ref;
	const docVictim = victim === "doc" || victim === "doc-retry";
	const writer = new URL(connectionString);
	writer.searchParams.set(
		"options",
		`-c statement_timeout=15s -c deadlock_timeout=${docVictim ? "1ms" : "1min"}`,
	);
	const merge = () => db.query("select merge_party($1, $2)", [id, survivor]);
	const gate = docVictim ? new pg.Client({ connectionString }) : undefined;
	if (victim === "doc-retry")
		writer.searchParams.set("application_name", "doc merge retry");
	const idempotency_key = randomUUID();
	const send = client(victim === "merge" ? "dell" : "joe", writer.href);
	const args = {
		idempotency_key,
		edits: {},
	};
	let settled: Promise<unknown> | undefined;
	await gate?.connect();
	try {
		if (victim === "doc-retry")
			await gate?.query(`create function next.gate_doc_merge_retry() returns trigger
			language plpgsql as $$
			begin
				if pg_try_advisory_xact_lock(${firstInsertGate}) then
					perform pg_advisory_xact_lock(${retryInsertGate});
				else
					perform pg_advisory_xact_lock(${firstInsertLock});
					perform pg_advisory_xact_lock(${firstInsertGate});
				end if;
				return new;
			end $$;
			create trigger gate_doc_merge_retry before insert on next.next_step
			for each row execute function next.gate_doc_merge_retry();
			select pg_advisory_lock(${firstInsertGate}), pg_advisory_lock(${retryInsertGate})`);
		await db.query(`begin; set local engine.job = 'old_system'; set local statement_timeout = '15s';
			set local deadlock_timeout = '${victim === "merge" ? "1ms" : "1min"}'`);
		await db.query("select id from party where id = $1 for update", [
			victim ? survivor : id,
		]);
		if (gate && victim === "doc") {
			await gate.query("begin");
			await gate.query(
				"select from next.party_role where party_id = $1 and role = 'lead' for update",
				[id],
			);
		}
		const confirmed = send(path, victim === "merge" ? 200 : [409, 503], args);
		settled = Promise.allSettled([confirmed]);
		if (gate && victim === "doc-retry") {
			await mergeAcrossConfirmationRetry(gate, merge);
		} else if (gate) {
			const docPid = await waitForBlockedTransaction(gate);
			await Promise.all([
				merge(),
				waitForBlockedTransaction(gate, docPid).then(() =>
					gate.query("commit"),
				),
			]);
		} else {
			await waitForBlockedTransaction(db);
			if (!victim) {
				// Keep the retry from masking a reversed lock order.
				await db.query(
					"select from party_role where party_id = $1 and role = 'lead' for update nowait",
					[id],
				);
			}
			if (victim === "merge") await assert.rejects(merge(), { code: "40P01" });
			else await merge();
		}
		await db.query(victim === "merge" ? "rollback" : "commit");
		return { confirmation: await confirmed, conversation_id, path, args };
	} catch (error) {
		await gate?.query("rollback");
		await db.query("rollback");
		await settled;
		throw error;
	} finally {
		await gate?.end();
		if (victim === "doc-retry")
			await db.query(`drop trigger if exists gate_doc_merge_retry on next_step;
				drop function if exists gate_doc_merge_retry()`);
	}
}

async function assertMergePreemptedConfirmation(
	{
		confirmation,
		conversation_id,
		args,
	}: Awaited<ReturnType<typeof mergeDuringConfirmation>>,
	parties: [string, string],
) {
	assert.equal(confirmation.error, "target_changed");
	const { turns } = await client()(`/conversations/${conversation_id}`, 200);
	assert.equal(turns[0]?.confirmation, null);
	assert.equal(
		(
			await db.query("select from save_receipt where idempotency_key = $1", [
				args.idempotency_key,
			])
		).rowCount,
		0,
	);
	assert.equal(
		(
			await db.query("select from next_step where party_id in ($1, $2)", [
				...parties,
			])
		).rowCount,
		0,
	);
}

test("a lead merge can finish while Doc confirmation is waiting on the party", async () => {
	const target = await exampleLead("Example Duplicate");
	const survivor = (await exampleLead("Example Survivor")).ref.id;
	const outcome = await mergeDuringConfirmation({ target, survivor });
	await assertMergePreemptedConfirmation(outcome, [target.ref.id, survivor]);
});

test("Doc retries when it closes the deadlock cycle and only its detector can fire", async () => {
	const target = await exampleLead("Example Doc Victim", "person");
	const outcome = await mergeDuringConfirmation({
		target,
		survivor: owner,
		victim: "doc",
	});
	await assertMergePreemptedConfirmation(outcome, [target.ref.id, owner]);
});

test("Doc lets the merge finish before retrying a deadlocked confirmation", async () => {
	const target = await exampleLead("Example Overlapping Merge", "person");
	const outcome = await mergeDuringConfirmation({
		target,
		survivor: owner,
		victim: "doc-retry",
	});
	await assertMergePreemptedConfirmation(outcome, [target.ref.id, owner]);
});

test("the merge must be rerun when it closes the deadlock cycle and only its detector can fire", async () => {
	const target = await exampleLead("Example Merge Victim", "person");
	const id = target.ref.id;
	const { confirmation, path, args } = await mergeDuringConfirmation({
		target,
		survivor: other,
		victim: "merge",
	});
	const steps = async () =>
		(
			await db.query<{ id: string }>(
				"select id, party_id, owner_party_id, what, status from next_step where party_id in ($1, $2)",
				[id, other],
			)
		).rows;
	const before = await steps();
	const [step] = before;
	assert.ok(step);
	assert.deepEqual(before, [
		{
			id: step.id,
			party_id: id,
			owner_party_id: other,
			what: nextStepProposal.what,
			status: "open",
		},
	]);
	assert.deepEqual(confirmation.result, {
		kind: "next_step",
		id: step.id,
		href: target.href,
	});
	const send = client("dell");
	assert.deepEqual(await send(path, 200, args), {
		...confirmation,
		replayed: true,
	});
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		select merge_party($1, $2) from stamp`,
		[id, other],
	);
	assert.deepEqual(await steps(), [{ ...step, party_id: other }]);
	const survivor = {
		ref: { kind: "lead", id: other },
		href: `/leads?lead=${other}`,
	};
	const next = await answeredProposal(
		{ ...nextStepProposal, target: survivor },
		other,
	);
	const conflict = await send(next.path, 409, {
		...args,
		idempotency_key: randomUUID(),
	});
	assert.equal(conflict.error, "open_step_exists");
	assert.equal(conflict.next_step_id, step.id);
	assert.equal(conflict.href, survivor.href);
});

test("Doc refuses a step when a lead was linked to a client after the proposal", async () => {
	const name = "Example Linked Lead";
	const {
		ref: { id },
	} = await exampleLead(name);
	const clientId = await exampleClient(name);
	const findLead = () =>
		nextTransaction(connectionString, "read", (tx) =>
			findDocRecords(tx, id, "lead"),
		);
	const [target] = await findLead();
	assert.equal(target?.ref.id, id);
	const { path } = await answeredProposal({ ...nextStepProposal, target });
	await db.query(
		`with stamp as (select set_config('engine.user_id', $1, true))
		update party_role set lead_client_id = $2 from stamp where party_id = $3 and role = 'lead'`,
		[owner, clientId, id],
	);
	assert.deepEqual(await findLead(), []);
	assert.equal(
		(await client()(path, 409, { idempotency_key: randomUUID(), edits: {} }))
			.error,
		"target_changed",
	);
	assert.equal(
		(await db.query("select from next_step where party_id = $1", [id]))
			.rowCount,
		0,
	);
});

test("Doc confirms an exact pending revision with the existing edit and receipt rules", async () => {
	const id = randomUUID();
	const activity_id = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into activity (id, kind, happened_at) values ('${activity_id}', 'email', now());
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${activity_id}', '${activity_id}@example.test', 'sender@example.test', 'Plan', 'When can you meet?');
		insert into email_mailbox values ('${activity_id}', '${owner}');
		insert into activity_about (activity_id, party_id) values ('${activity_id}', '${owner}');
		set local engine.job = 'mail_capture';
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, evidence, subject, body)
			values ('${id}', '${activity_id}', '${owner}', 'mail_capture', 'Asked for a date', 'Re: Plan', 'Monday');
		commit;`);
	const send = client();
	const foreign = client("dell");
	const credential = await issue(owner);
	const context = { kind: "reply_draft", id, version: 1 };
	const ask = { ...question, context, idempotency_key: randomUUID() };
	await foreign("/turns", 404, ask);

	async function propose(args: object, version: number) {
		const { conversation_id } = await send("/turns", 202, args);
		const work = await claim(credential);
		assert.deepEqual(work.turn.context, {
			...context,
			activity_id,
			mailbox_user_id: owner,
			version,
		});
		const source = `reply_draft:${id}`;
		const read = await mac.request(
			"/mcp",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${credential}`,
					"Doc-Claim-Id": work.claim_id,
					"Content-Type": "application/json",
					Accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: { name: "read", arguments: { source } },
				}),
			},
			{ DATABASE: { connectionString }, DATABASE_WRITER: { connectionString } },
		);
		assert.equal(read.status, 200);
		const { result } = await read.json<{
			result: { content: [{ text: string }] };
		}>();
		const facts = JSON.parse(result.content[0].text);
		assert.equal(facts.email.body, "When can you meet?");
		assert.equal(facts.draft.body, version === 1 ? "Monday" : "Wednesday");
		const outcome = await complete(credential, {
			kind: "answered",
			claim_id: work.claim_id,
			answer: {
				kind: "answer",
				text: "Wednesday works.",
				sources: [source],
				proposal: { kind: "reply_revision", source, body: "Wednesday" },
			},
		});
		assert.equal(outcome.status, 204);
		return {
			conversation_id,
			path: `/turns/${work.turn.id}/confirmation` as const,
		};
	}

	const first = await propose(ask, 1);
	const stale = await propose({ ...ask, idempotency_key: randomUUID() }, 1);
	const failedAsk = {
		...question,
		conversation_id: first.conversation_id,
		idempotency_key: randomUUID(),
	};
	const failed = await send("/turns", 202, failedAsk);
	const work = await claim(credential);
	assert.equal(work.turn.id, failed.turn.id);
	assert.equal(
		(await complete(credential, { kind: "failed", claim_id: work.claim_id }))
			.status,
		204,
	);
	const edits = {
		idempotency_key: randomUUID(),
		edits: { subject: "Re: Updated plan", rewrite_id: null },
	};
	await foreign(first.path, 404, edits);
	const { result } = await send(first.path, 200, edits);
	assert.deepEqual(result, {
		kind: "reply_revision",
		id,
		version: 2,
		href: `/inbox/card/reply_draft%3A${id}`,
	});
	assert.equal(
		(
			await db.query(
				"select from doc_preference_signal where source_action_id like $1",
				[`reply/${id}/%`],
			)
		).rowCount,
		0,
	);
	assert.deepEqual(await send(first.path, 200, edits), {
		result,
		replayed: true,
	});
	assert.partialDeepStrictEqual(await send("/turns", 409, failedAsk), {
		error: "version_conflict",
		version: 2,
	});
	assert.equal((await poll(credential)).status, 204);
	assert.equal((await send("/turns", 200, ask)).turn.state, "answered");
	assert.equal(
		(await send(stale.path, 409, { ...edits, idempotency_key: randomUUID() }))
			.error,
		"version_conflict",
	);

	const draft = await db.query(
		`select subject, body, revision, status, evidence, to_address
		from reply_draft where id = $1`,
		[id],
	);
	assert.deepEqual(draft.rows, [
		{
			subject: "Re: Updated plan",
			body: "Wednesday",
			revision: 2,
			status: "pending",
			evidence: "Asked for a date",
			to_address: null,
		},
	]);
	assert.equal(
		(await db.query("select from reply_draft where status = 'approved'"))
			.rowCount,
		0,
	);

	const current = await propose(
		{
			...question,
			conversation_id: first.conversation_id,
			idempotency_key: randomUUID(),
		},
		2,
	);
	await db.query(`begin; set local engine.job = 'mail_capture';
		update reply_draft set status = 'dismissed', dismiss_reason = 'Replaced' where id = '${id}';
		commit;`);
	assert.equal(
		(await send(current.path, 409, { ...edits, idempotency_key: randomUUID() }))
			.error,
		"draft_changed",
	);
	assert.equal(
		(await send("/turns", 409, { ...ask, idempotency_key: randomUUID() }))
			.error,
		"draft_changed",
	);
});

const proposedReply = { subject: "Re: Plan", body: "Wednesday works." };
const newReplyEdits = () => ({ idempotency_key: randomUUID(), edits: {} });

const newReply = async (activity_id: string) => {
	await fixtureReplyReview(activity_id);
	return answeredProposal({
		kind: "reply_draft",
		target: { ref: { kind: "email", id: activity_id } },
		...proposedReply,
	});
};

test("Doc reports the saved draft version as its review changes", async () => {
	const id = await storeJobDraft(await replyEmail());
	const send = client();
	const { conversation_id, turn } = await send("/turns", 202, {
		...question,
		context: { kind: "reply_draft", id, version: 1 },
	});
	const chat = `/conversations/${conversation_id}` as const;
	const readReview = async () => (await send(chat, 200)).turns[0]?.draft_review;
	const pending = await readReview();
	await db.query(
		`with stamp as (select set_config('engine.user_id', $1, true))
		update reply_draft set body = 'A revised reply' from stamp where id = $2`,
		[owner, id],
	);
	const changed = await readReview();
	await db.query(
		`with stamp as (select set_config('engine.user_id', $1, true))
		update reply_draft set status = 'dismissed', dismiss_reason = 'Replaced'
		from stamp where id = $2`,
		[owner, id],
	);
	const dismissed = await readReview();
	assert.deepEqual(
		[turn.draft_review, pending, changed, dismissed],
		[
			{ draft_id: id, version: 1, current: "pending_same" },
			{ draft_id: id, version: 1, current: "pending_same" },
			{ draft_id: id, version: 1, current: "changed" },
			{ draft_id: id, version: 1, current: "gone" },
		],
	);
});

test("Doc treats a foreign draft in saved context as gone", async () => {
	const activity_id = await replyEmail();
	const id = await storeJobDraft(activity_id);
	const send = client("dell");
	const { conversation_id, turn } = await send("/turns", 202, question);
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into email_mailbox (activity_id, user_id) select $1, $2 from stamp`,
		[activity_id, other],
	);
	await db.query("update doc_turn set context = $1 where id = $2", [
		{
			kind: "reply_draft",
			id,
			version: 1,
			activity_id,
			mailbox_user_id: other,
		},
		turn.id,
	]);
	const { turns } = await send(`/conversations/${conversation_id}`, 200);
	assert.deepEqual(turns[0]?.draft_review, {
		draft_id: id,
		version: 1,
		current: "gone",
	});
});

const replyReceipt = (id: string, existing: boolean) => ({
	kind: "reply_draft",
	id,
	href: `/inbox/card/reply_draft%3A${id}`,
	existing,
});

test("Doc saves one pending reply, opens its review, and preserves it on repeat", async () => {
	const mail = await replyEmail();
	const { id, path } = await newReply(mail);
	const rewrite_id = randomUUID();
	const edits = { body: "Thursday works.", rewrite_id };
	await db.query(
		`insert into doc_draft_rewrite(id,owner_user_id,state,target,input,result) values ($1,$2,'answered',$3,$4,$5)`,
		[
			rewrite_id,
			owner,
			{ kind: "local", editor_id: id },
			{ ...proposedReply, instruction: "Warmer" },
			{ ...proposedReply, body: edits.body },
		],
	);
	const args = { ...newReplyEdits(), edits };
	const send = client();
	const { result } = await send(path, 200, args);
	const drafts = () =>
		db.query<{ id: string }>(
			`select id, status, revision, owner_user_id, changed_by_user_id, proposed_by_job,
		confirmed_doc_turn_id, subject, body from reply_draft where email_activity_id = $1`,
			[mail],
		);
	const {
		rows: [draft],
	} = await drafts();
	assert.ok(draft);
	assert.deepEqual(draft, {
		id: draft.id,
		status: "pending",
		revision: 1,
		owner_user_id: owner,
		changed_by_user_id: owner,
		proposed_by_job: null,
		confirmed_doc_turn_id: id,
		subject: proposedReply.subject,
		body: args.edits.body,
	});
	const expected = replyReceipt(draft.id, false);
	assert.deepEqual(result, expected);
	const href = expected.href;
	assert.partialDeepStrictEqual(
		await send(href.replace("/inbox/card/", "/home/cards/"), 200),
		{
			item_id: `reply_draft:${draft.id}`,
		},
	);
	assert.deepEqual(await send(path, 200, args), { result, replayed: true });
	assert.equal(
		(await send(path, 409, { ...args, edits: {} })).error,
		"key_reuse",
	);
	await send(path, 409, { ...args, edits: { ...edits, rewrite_id: null } });
	assert.deepEqual(
		(
			await db.query(
				"select signal from doc_preference_signal where source_action_id=$1",
				[`reply/${draft.id}/1/${rewrite_id}`],
			)
		).rows,
		[{ signal: "rewrite_kept" }],
	);
	const repeat = await newReply(mail);
	assert.deepEqual(await send(repeat.path, 200, newReplyEdits()), {
		result: replyReceipt(draft.id, true),
	});
	assert.deepEqual((await drafts()).rows, [draft]);
});

test("Confirming a Doc reply again opens the same draft with the partner's review edits", async () => {
	const mail = await replyEmail();
	const send = client();
	const first = await newReply(mail);
	const { result } = await send(first.path, 200, newReplyEdits());
	assert.ok(result && typeof result === "object" && "id" in result);
	const id = String(result.id);
	const review = `/reply-drafts/${id}`;
	const edited = { subject: "Re: Plan for Thursday", body: "Thursday at 3." };
	const edit = { idempotency_key: randomUUID(), version: 1, ...edited };
	await send(`${review}/edit`, 200, edit);
	assert.equal(
		(await send(first.path, 409, newReplyEdits())).error,
		"already_confirmed",
	);
	const repeat = await newReply(mail);
	const doc = { subject: "Re: Plan", body: "Friday works." };
	assert.deepEqual(
		await send(repeat.path, 200, { ...newReplyEdits(), edits: doc }),
		{ result: replyReceipt(id, true) },
	);
	assert.partialDeepStrictEqual(await send(review, 200), {
		draft_id: id,
		status: "pending",
		version: 2,
		...edited,
	});
	const drafts = await db.query(
		"select confirmed_doc_turn_id from reply_draft where email_activity_id = $1",
		[mail],
	);
	assert.deepEqual(drafts.rows, [{ confirmed_doc_turn_id: first.id }]);
});

async function openNewReply(mail: string) {
	const { path } = await newReply(mail);
	const send = client();
	const { result } = await send(path, 200, newReplyEdits());
	assert.ok(
		result && typeof result === "object" && "href" in result && "id" in result,
	);
	assert.ok(typeof result.href === "string" && typeof result.id === "string");
	assert.partialDeepStrictEqual(
		await send(result.href.replace("/inbox/card/", "/home/cards/"), 200),
		{
			item_id: `reply_draft:${result.id}`,
			reply_draft_status: "pending",
			source_activity: { id: mail },
		},
	);
	assert.partialDeepStrictEqual(result, { existing: false });
}

test("Doc opens a new pending reply when an approved reply leads the conversation", async () => {
	const conversation = randomUUID();
	const approved = await storeJobDraft(await replyEmail(conversation));
	await db.query(`begin; set local engine.user_id = '${owner}';
		update reply_draft set status = 'approved', to_address = 'sender@example.test',
			cc_address = 'copy@example.test' where id = '${approved}'; commit;`);
	const mail = await replyEmail(conversation);
	await fixtureReplyReview(mail);
	const send = client();
	const dashboard = () => send("/home/inbox?view=dashboard", 200);
	const before = await dashboard();
	assert.ok(JSON.stringify(before).includes(approved));
	await openNewReply(mail);
	assert.deepEqual(await dashboard(), before);
});

test("Doc opens a new reply when a job draft's source is in the other partner's mailbox", async () => {
	const conversation = randomUUID();
	await storeJobDraft(await replyEmail(conversation, other));
	await openNewReply(await replyEmail(conversation));
});

test("Doc refuses a reply when the source email is gone or outside the partner's mailbox", async () => {
	const foreign = await replyEmail(null, other);
	const gone = await replyEmail();
	const proposal = await newReply(gone);
	await db.query(`begin; set local engine.job = 'old_system';
		delete from email_mailbox where activity_id = '${gone}';
		delete from email where activity_id = '${gone}';
		commit;`);
	for (const { path } of [await newReply(foreign), proposal]) {
		assert.equal(
			(await client()(path, 404, newReplyEdits())).error,
			"not_found",
		);
	}
	const drafts = await db.query(
		"select from reply_draft where email_activity_id = any($1::uuid[])",
		[[foreign, gone]],
	);
	assert.equal(drafts.rowCount, 0);
});

for (const first of ["job", "doc"] as const) {
	test(`Doc and mail capture share the conversation lock with ${first} first`, async () => {
		const conversation = randomUUID();
		const jobMail = await replyEmail(conversation);
		const docMail = await replyEmail(conversation);
		const { path, id } = await newReply(docMail);
		const start = {
			job: () => storeJobDraft(jobMail),
			doc: () => client()(path, 200, newReplyEdits()),
		};
		const pending: Promise<unknown>[] = [];
		const beginSave = (source: keyof typeof start) => {
			const result = start[source]();
			void result.catch(() => {});
			pending.push(result);
		};
		await db.query("begin");
		try {
			await db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
				`reply draft ${owner} ${conversation}`,
			]);
			beginSave(first);
			const waiting = await waitForBlockedTransaction(
				db,
				undefined,
				"advisory",
			);
			beginSave(first === "job" ? "doc" : "job");
			await waitForBlockedTransaction(db, waiting, "advisory");
		} finally {
			await db.query("rollback");
			await Promise.allSettled(pending);
		}
		const [job, doc] =
			first === "job"
				? [await pending[0], await pending[1]]
				: [await pending[1], await pending[0]];
		assert.equal(typeof job, "string");
		assert.deepEqual(doc, {
			result: replyReceipt(String(job), first === "job"),
		});
		const { rows } = await db.query(
			`select id, status, confirmed_doc_turn_id, email_activity_id, body
			from reply_draft where email_activity_id = any($1::uuid[])`,
			[[jobMail, docMail]],
		);
		assert.deepEqual(rows, [
			{
				id: job,
				status: "pending",
				confirmed_doc_turn_id: first === "doc" ? id : null,
				email_activity_id: first === "doc" ? docMail : jobMail,
				body: first === "doc" ? proposedReply.body : "The job's reply.",
			},
		]);
	});
}

test("second opinion reads the same exact pending reply draft", async () => {
	const credential = await issue(owner);
	const id = await storeJobDraft(await replyEmail());
	const send = client();
	const { turn } = await send("/turns", 202, {
		...question,
		context: { kind: "reply_draft", id, version: 1 },
	});
	const source = `reply_draft:${id}`;
	const readDraft = async (claim_id: string) => {
		const result = await opinionTool(credential, claim_id, "read", { source });
		assert.ok(!result.isError, JSON.stringify(result));
		return JSON.parse(result.content[0]?.text ?? "null");
	};
	const first = await claimOpinion(credential);
	const draft = await readDraft(first.claim_id);
	assert.partialDeepStrictEqual(draft, {
		ref: { kind: "reply_draft", id },
		source,
		version: 1,
		draft: { subject: "Re: Automatic plan", body: "The job's reply." },
	});
	assert.equal(
		(
			await complete(credential, {
				claim_id: first.claim_id,
				kind: "answered",
				provider: first.run_with.provider,
				answer: { kind: "answer", text: "Example review", sources: [source] },
			})
		).status,
		204,
	);
	const opinion = await send(`/turns/${turn.id}/second-opinion`, 202, {
		idempotency_key: randomUUID(),
		model: secondOpinion,
	});
	const second = await claimOpinion(credential);
	assert.equal(second.turn.id, opinion.turn.id);
	assert.deepEqual(await readDraft(second.claim_id), draft);
});

test("second opinions read the exact tour deal and leave the saved tour in place", async () => {
	const credential = await issue(owner);
	const { ref } = await sharedDeal();
	const send = client();
	const path = `/skill-sessions/deal/${ref.id}/catch_me_up` as const;
	const source = `deal:${ref.id}`;
	const readDeal = async (claim_id: string) => {
		const result = await opinionTool(credential, claim_id, "read", { source });
		assert.ok(!result.isError, JSON.stringify(result));
		const facts = JSON.parse(result.content[0]?.text ?? "null");
		assert.partialDeepStrictEqual(facts, { ref, source });
		return facts;
	};
	const answer = {
		kind: "answer",
		text: "Example deal review",
		sources: [source],
	};
	const finish = async (
		claim: Awaited<ReturnType<typeof claimOpinion>>,
		payload: object,
	) => {
		assert.equal(
			(
				await complete(credential, {
					claim_id: claim.claim_id,
					kind: "answered",
					provider: claim.run_with.provider,
					answer: payload,
				})
			).status,
			204,
		);
	};
	const checkOpinion = async (turnId: string, facts: unknown) => {
		await send(`/turns/${turnId}/second-opinion`, 202, {
			idempotency_key: randomUUID(),
			model: secondOpinion,
		});
		const opinion = await claimOpinion(credential);
		assert.deepEqual(await readDeal(opinion.claim_id), facts);
		const result = await opinionTool(
			credential,
			opinion.claim_id,
			"validate_answer",
			answer,
		);
		assert.ok(!result.isError, JSON.stringify(result));
		await finish(opinion, answer);
	};

	await send(path, 200, { idempotency_key: randomUUID() });
	const first = await claimOpinion(credential);
	const facts = await readDeal(first.claim_id);
	const stops = ["status", "last_offer", "late_work", "look_closely"].map(
		(kind) => ({
			kind,
			text: `Example ${kind}`,
			sources: [source],
		}),
	);
	await finish(first, { ...answer, stops });
	const { tour } = await send(path, 200);
	const stop = tour?.stops[0];
	assert.ok(stop);
	await checkOpinion(first.turn.id, facts);

	await send("/turns", 202, {
		...question,
		context: stop.ask_about_this,
	});
	const followUp = await claimOpinion(credential);
	assert.deepEqual(await readDeal(followUp.claim_id), facts);
	await finish(followUp, answer);
	await checkOpinion(followUp.turn.id, facts);
	assert.deepEqual((await send(path, 200)).tour, tour);
});

const exampleWrite = { kind: "note", text: "Example note" };

for (const [field, value] of Object.entries({
	action: exampleWrite,
	actions: [exampleWrite],
	proposal: exampleWrite,
})) {
	test(`second opinion refuses ${field} after an ambiguous find`, async () => {
		const credential = await issue(owner);
		const send = client();
		const name = `Example Opinion ${field}`;
		await exampleLead(name, "person");
		await exampleLead(name, "person");
		const { conversation_id, turn } = await askDoc();
		const first = await claimOpinion(credential);
		assert.equal(
			(
				await complete(credential, {
					claim_id: first.claim_id,
					kind: "answered",
					provider: first.run_with.provider,
					answer: refusal,
				})
			).status,
			204,
		);
		await send(`/turns/${turn.id}/second-opinion`, 202, {
			idempotency_key: randomUUID(),
			model: secondOpinion,
		});
		const { claim_id } = await claimOpinion(credential);
		const tool = (name: string, args: object) =>
			opinionTool(credential, claim_id, name, args);
		const found = await tool("find", { query: name, kind: "lead" });
		assert.ok(!found.isError, JSON.stringify(found));
		const clarification = JSON.parse(found.content[0]?.text ?? "null");
		assert.equal(clarification.kind, "clarification");
		const finish = (answer: object) =>
			complete(credential, {
				claim_id,
				kind: "answered",
				provider: secondOpinion.provider,
				answer,
			});
		const write = { ...clarification, [field]: value };
		assert.equal((await finish(write)).status, 422);
		assert.equal((await tool("validate_answer", write)).isError, true);
		assert.equal((await finish(clarification)).status, 204);
		const { turns } = await send(`/conversations/${conversation_id}`, 200);
		assert.partialDeepStrictEqual(turns[1], {
			state: "answered",
			answer: clarification,
		});
	});
}

for (const outcome of [
	"reload with a signed-out default",
	"failure",
	"lost access",
]) {
	test(`second opinion preserves the first answer through ${outcome}`, async (t) => {
		const credential = await issue(owner);
		const send = client();
		const mail = await replyEmail();
		const otherMail = await replyEmail();
		const firstDraft = await storeJobDraft(mail);
		const secondDraft = await storeJobDraft(otherMail);
		await db.query(
			`insert into doc_model_choice (owner_user_id, first_provider, first_model, first_effort)
			values ($1, $2, $3, $4)`,
			[owner, firstOpinion.provider, firstOpinion.model, firstOpinion.effort],
		);
		await db.query(`insert into doc_preference (key, scope, owner_user_id, value, changed_by_user_id) values
			('draft_length', 'personal', '${owner}', 'short', '${owner}'),
			('draft_length', 'personal', '${other}', 'detailed', '${other}'),
			('deal_comparison_format', 'team', null, 'one_section_per_deal', '${owner}')`);
		t.after(async () => {
			await db.query("delete from doc_preference");
			await db.query("delete from doc_model_choice where owner_user_id = $1", [
				owner,
			]);
		});
		const preferences = (value: string) => [
			{
				key: "deal_comparison_format",
				label: "Deal comparison format",
				scope: "team",
				value: "one_section_per_deal",
				value_label: "One section per deal",
			},
			{
				key: "draft_length",
				label: "Draft length",
				scope: "personal",
				value,
				value_label: value === "short" ? "Short" : "Standard",
			},
		];
		await addApprovals();
		const { conversation_id, turn } = await askDoc();
		const first = await claimOpinion(credential);
		assert.deepEqual(first.run_with, firstOpinion);
		assert.deepEqual(first.preference_details, preferences("short"));
		const firstMail = await opinionMailRead(credential, first.claim_id, mail);
		assert.ok(firstMail);
		const submit = async (claim_id: string, result: object, status = 204) =>
			assert.equal(
				(await complete(credential, { claim_id, ...result })).status,
				status,
			);
		const firstText = "Example first answer";
		await submit(first.claim_id, {
			kind: "answered",
			provider: firstOpinion.provider,
			answer: { kind: "answer", text: firstText, sources: [firstMail.source] },
		});

		const chat = `/conversations/${conversation_id}` as const;
		const [original] = (await send(chat, 200)).turns;
		const path = `/turns/${turn.id}/second-opinion` as const;
		const request = { idempotency_key: randomUUID(), model: secondOpinion };
		const claudeReadiness =
			outcome === "reload with a signed-out default" ? "signed_out" : "ready";
		if (claudeReadiness === "signed_out")
			assert.equal(
				(await pollOpinionMac(credential, claudeReadiness)).status,
				204,
			);
		if (outcome === "lost access") {
			await db.query(
				`with stamp as (select set_config('engine.job', 'old_system', true))
				delete from email_mailbox using stamp where activity_id = $1 and user_id = $2`,
				[mail, owner],
			);
			for (const model of [
				firstOpinion,
				{ ...secondOpinion, model: "example-unapproved" },
				{ ...secondOpinion, provider: "grok" },
			])
				await send(path, 422, { ...request, model });
			await client("dell")(path, 404, request);
		}
		if (outcome === "failure") {
			const proposal = { kind: "reply_draft", body: "Example body" };
			for (const payload of [
				{ proposal },
				{ action: proposal },
				{ actions: [proposal] },
			]) {
				const refused = await send(path, 422, { ...request, ...payload });
				assert.equal(refused.error, "invalid_field_value");
			}
		}
		const queued = await send(path, 202, request);
		assert.equal(queued.conversation_id, conversation_id);
		assert.notEqual(queued.turn.id, turn.id);
		assert.equal(queued.turn.second_opinion_of, turn.id);
		assert.deepEqual(await send(path, 202, request), queued);
		await send(path, 409, { ...request, model: firstOpinion });
		if (claudeReadiness === "signed_out")
			assert.equal(
				(await pollOpinionMac(credential, claudeReadiness, "signed_out"))
					.status,
				204,
			);

		if (outcome === "lost access") {
			assert.equal((await poll(credential)).status, 204);
			await db.query(
				"update doc_turn set requeued_at = now() - interval '3 minutes' where id = $1",
				[queued.turn.id],
			);
			const fetch = t.mock.method(globalThis, "fetch", async () => reply());
			await tick();
			assert.equal(fetch.mock.callCount(), 0);
		}
		await db.query(
			"update doc_preference set value = 'standard' where key = 'draft_length' and owner_user_id = $1",
			[owner],
		);
		const second = await claimOpinion(credential, claudeReadiness);
		assert.notEqual(second.claim_id, first.claim_id);
		assert.equal(second.turn.id, queued.turn.id);
		assert.equal(second.turn.question, first.turn.question);
		assert.deepEqual(second.run_with, secondOpinion);
		assert.deepEqual(second.choice, { first: firstOpinion, second: null });
		assert.deepEqual(second.history, []);
		assert.deepEqual(second.preference_details, preferences("standard"));
		await submit(second.claim_id, { kind: "started" });
		if (outcome === "lost access") {
			await using scratch = await mkdtempDisposable(
				join(process.cwd(), ".scratch."),
			);
			const gate = prepareDocFileWrite(
				join(scratch.path, "marker.txt"),
				Buffer.from("Example"),
			);
			const approval = await mac.request(
				"/file-write",
				{
					method: "POST",
					headers: {
						Authorization: `Bearer ${credential}`,
						"Doc-Link-Prompt-Boundary": docLinkPromptBoundary,
					},
					body: JSON.stringify({
						kind: "request",
						claim_id: second.claim_id,
						...gate.action,
					}),
				},
				{ DATABASE_WRITER: { connectionString } },
			);
			assert.equal(approval.status, 404);
		}

		const secondText = "Example second answer";
		if (outcome === "failure") {
			await submit(second.claim_id, {
				kind: "failed",
				provider: secondOpinion.provider,
			});
		} else {
			if (outcome === "lost access")
				assert.equal(
					await opinionMailRead(credential, second.claim_id, mail),
					null,
				);
			const currentMail = await opinionMailRead(
				credential,
				second.claim_id,
				otherMail,
			);
			assert.ok(currentMail);
			const answer = {
				kind: "answer",
				text: secondText,
				sources: [currentMail.source],
			};
			const finish = (answer: object, status?: number) =>
				submit(
					second.claim_id,
					{ kind: "answered", provider: secondOpinion.provider, answer },
					status,
				);
			if (outcome === "lost access")
				await finish({ ...answer, sources: [firstMail.source] }, 422);
			await finish(
				{
					...answer,
					proposal: {
						kind: "reply_draft",
						source: currentMail.source,
						subject: "Example",
						body: "Example body",
					},
				},
				422,
			);
			await finish({ ...answer, actions: [{ kind: "reply_draft" }] }, 422);
			await finish(answer);
			const refusal = await send(`/turns/${queued.turn.id}/confirmation`, 409, {
				idempotency_key: randomUUID(),
				edits: {},
			});
			assert.equal(refusal.error, "no_proposal");
		}

		const reloaded = (await send(chat, 200)).turns;
		assert.equal(reloaded.length, 2);
		assert.deepEqual(reloaded[0], original);
		const saved = (text: string, activity: string, draft: string) => ({
			kind: "answer",
			text,
			proposal: null,
			sources: [
				{
					ref: { kind: "email", id: activity },
					label: "Plan",
					href: `/inbox/card/reply_draft%3A${draft}`,
				},
			],
		});
		assert.partialDeepStrictEqual(reloaded[0], {
			id: turn.id,
			answered_by: "claude",
			answered_model: firstOpinion,
			answer: saved(firstText, mail, firstDraft),
		});
		assert.partialDeepStrictEqual(reloaded[1], {
			id: queued.turn.id,
			second_opinion_of: turn.id,
			confirmation: null,
			...(outcome === "failure"
				? { state: "failed", answer: null }
				: {
						state: "answered",
						answered_by: "codex",
						answered_model: secondOpinion,
						answer: saved(secondText, otherMail, secondDraft),
					}),
		});
	});
}

async function seedDealEmail(options: {
	dealId?: string;
	partner?: string;
	subject: string;
	body: string;
	senderName: string;
	happenedAt: string;
	authored?: string | null;
	history?: string | null;
}) {
	const id = randomUUID();
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true)),
		a as (insert into activity (id, kind, happened_at) select $1::uuid, 'email', $2::timestamptz from stamp returning id),
		mail as (insert into email (activity_id, message_id, sender, sender_name, subject, body, authored, history)
			select id, id || '@example.test', 'broker@example.test', $3, $4, $5, $6, $7
			from a returning activity_id),
		mailbox as (insert into email_mailbox select activity_id, $8::uuid from mail where $8::uuid is not null)
		insert into activity_about (activity_id, deal_id) select activity_id, $9::uuid from mail where $9::uuid is not null`,
		[
			id,
			options.happenedAt,
			options.senderName,
			options.subject,
			options.body,
			options.authored ?? null,
			options.history ?? null,
			options.partner ?? owner,
			options.dealId ?? null,
		],
	);
	return id;
}

test("saves and recovers an email quote bound to the second of two same-subject emails without copying it into the question", async () => {
	const deal = await sharedDeal("Example Quote Deal");
	const subject = "LOI Terms Update";
	await seedDealEmail({
		dealId: deal.ref.id,
		subject,
		body: "First email body: Base rent is $38/SF.",
		senderName: "First Broker",
		happenedAt: "2026-01-05T14:00:00Z",
	});
	const secondEmail = await seedDealEmail({
		dealId: deal.ref.id,
		subject,
		body: "Second email body: Landlord offers $45/SF TI allowance.\r\nParking is free.",
		senderName: "Second Broker",
		happenedAt: "2026-01-05T16:00:00Z",
	});
	const quote = "Landlord offers $45/SF TI allowance.\nParking is free.";
	const comment = "Should we counter on the TI allowance?";
	const send = client();
	const ask = {
		idempotency_key: randomUUID(),
		question: comment,
		context: {
			kind: "email" as const,
			id: secondEmail,
			quote,
			deal_id: deal.ref.id,
		},
	};

	const created = await send("/turns", 202, ask);
	const expectedContext = {
		kind: "email",
		id: secondEmail,
		quote,
		deal_id: deal.ref.id,
		source: {
			ref: { kind: "email", id: secondEmail },
			label: subject,
			href: `/deals?deal=${deal.ref.id}&email=${secondEmail}`,
			sender: "Second Broker",
			happened_at: "2026-01-05T16:00:00.000Z",
		},
	};
	assert.equal(created.turn.question, comment);
	assert.ok(!created.turn.question.includes("Landlord offers"));
	assert.deepEqual(created.turn.context, expectedContext);

	assert.deepEqual(await send("/turns", 202, ask), created);
	const reloaded = await send(`/conversations/${created.conversation_id}`, 200);
	assert.deepEqual(reloaded.turns, [created.turn]);
	assert.equal(reloaded.turns[0]?.question, comment);

	assert.equal(
		(await send("/turns", 409, { ...ask, question: "Different comment" }))
			.error,
		"key_reuse",
	);

	const credential = await issue(owner);
	const claimed = await claim(credential);
	assert.equal(claimed.turn.question, comment);
	assert.deepEqual(claimed.turn.context, {
		...expectedContext,
		source: { ...expectedContext.source, href: "" },
	});
	assert.equal(
		(
			await complete(credential, {
				kind: "answered",
				claim_id: claimed.claim_id,
				answer: refusal,
			})
		).status,
		204,
	);
	const share = await send(sharePreview(created.conversation_id), 200, {
		recipient_user_id: other,
	});
	assert.equal(share.turns.length, 0);
	assert.equal(share.withheld_turn_count, 1);

	const reviewEmail = await replyEmail();
	const draftId = await storeJobDraft(reviewEmail);
	const reviewQuote = await send("/turns", 202, {
		idempotency_key: randomUUID(),
		question: "Should I reply today?",
		context: {
			kind: "email",
			id: reviewEmail,
			quote: "When can you meet?",
		},
	});
	assert.partialDeepStrictEqual(reviewQuote.turn.context, {
		kind: "email",
		id: reviewEmail,
		quote: "When can you meet?",
		source: {
			ref: { kind: "email", id: reviewEmail },
			label: "Plan",
			href: `/inbox/card/${encodeURIComponent(`reply_draft:${draftId}`)}`,
		},
	});
});

test("refuses mismatched spans, denied or vanished sources, and multi-span or invalid email quotes", async () => {
	const deal = await sharedDeal("Example Quote Refusal Deal");
	const otherDeal = await sharedDeal("Example Unlinked Deal");
	const subject = "LOI Terms Update";
	const firstEmail = await seedDealEmail({
		dealId: deal.ref.id,
		subject,
		body: "First email body: Base rent is $38/SF.",
		senderName: "First Broker",
		happenedAt: "2026-01-05T14:00:00Z",
	});
	const secondEmail = await seedDealEmail({
		dealId: deal.ref.id,
		subject,
		body: "Second email body: Landlord offers $45/SF TI allowance. Parking is free.",
		senderName: "Second Broker",
		happenedAt: "2026-01-05T16:00:00Z",
	});
	const foreignEmail = await seedDealEmail({
		dealId: deal.ref.id,
		partner: other,
		subject,
		body: "Foreign mailbox terms: $50/SF.",
		senderName: "Other Broker",
		happenedAt: "2026-01-05T17:00:00Z",
	});
	const send = client();
	const askWith = (context: unknown) => ({
		idempotency_key: randomUUID(),
		question: "Check this excerpt.",
		context,
	});

	for (const quote of [
		"Base rent is $38/SF.",
		"Second email body: ... Parking is free.",
		"Landlord offers\u00a0$45/SF TI allowance.",
		"Fabricated sentence.",
	]) {
		const refused = await send(
			"/turns",
			422,
			askWith({
				kind: "email",
				id: secondEmail,
				quote,
				deal_id: deal.ref.id,
			}),
		);
		assert.equal(refused.error, "invalid_field_value");
	}
	assert.equal(
		(
			await send(
				"/turns",
				422,
				askWith({
					kind: "email",
					id: firstEmail,
					quote: "Landlord offers $45/SF TI allowance.",
					deal_id: deal.ref.id,
				}),
			)
		).error,
		"invalid_field_value",
	);

	for (const denied of [
		{
			kind: "email",
			id: foreignEmail,
			quote: "Foreign mailbox terms: $50/SF.",
		},
		{ kind: "email", id: randomUUID(), quote: "Missing email text." },
		{
			kind: "email",
			id: secondEmail,
			quote: "Landlord offers $45/SF TI allowance.",
			deal_id: otherDeal.ref.id,
		},
	]) {
		assert.equal(
			(await send("/turns", 404, askWith(denied))).error,
			"not_found",
		);
	}

	for (const invalid of [
		{
			kind: "email",
			id: secondEmail,
			quotes: ["Second email body:", "Parking is free."],
		},
		{
			kind: "email",
			id: secondEmail,
			quote: ["Second email body:", "Parking is free."],
		},
		{ kind: "email", id: secondEmail, quote: "   " },
		{ kind: "email", id: secondEmail, quote: "a".repeat(4001) },
		{
			kind: "email",
			id: secondEmail,
			quote: "Parking is free.",
			extra: "rejected",
		},
	]) {
		assert.equal(
			(await send("/turns", 400, askWith(invalid))).error,
			"invalid_field_value",
		);
	}
});

test("withholds quoted text and source link on replay, reload, claim, and second opinion after mailbox access is removed", async () => {
	const deal = await sharedDeal("Example Revoked Quote Deal");
	const secretSpan = "Confidential rent terms $52/SF";
	const subject = "Confidential Offer";
	const emailId = await seedDealEmail({
		dealId: deal.ref.id,
		subject,
		body: `Header line. ${secretSpan}. Closing line.`,
		senderName: "Private Broker",
		happenedAt: "2026-01-05T18:00:00Z",
	});
	const send = client();
	const ask = {
		idempotency_key: randomUUID(),
		question: "What should I check here?",
		context: {
			kind: "email" as const,
			id: emailId,
			quote: secretSpan,
			deal_id: deal.ref.id,
		},
	};
	const created = await send("/turns", 202, ask);
	assert.partialDeepStrictEqual(created.turn.context, {
		kind: "email",
		id: emailId,
		quote: secretSpan,
	});

	const secondEmailId = await seedDealEmail({
		dealId: deal.ref.id,
		subject: "Second Confidential Offer",
		body: `Details: ${secretSpan} for opinion.`,
		senderName: "Private Broker Two",
		happenedAt: "2026-01-05T19:00:00Z",
	});
	const opinionAsk = await send("/turns", 202, {
		idempotency_key: randomUUID(),
		question: "Review this clause too.",
		context: {
			kind: "email" as const,
			id: secondEmailId,
			quote: `${secretSpan} for opinion.`,
			deal_id: deal.ref.id,
		},
	});
	const credential = await issue(owner);
	const firstClaimed = await claimOpinion(credential);
	assert.equal(firstClaimed.turn.id, created.turn.id);
	assert.equal(
		(
			await complete(credential, {
				kind: "failed",
				claim_id: firstClaimed.claim_id,
				provider: firstOpinion.provider,
			})
		).status,
		204,
	);
	const secondClaimed = await claimOpinion(credential);
	assert.equal(secondClaimed.turn.id, opinionAsk.turn.id);
	assert.equal(
		(
			await complete(credential, {
				kind: "answered",
				claim_id: secondClaimed.claim_id,
				provider: firstOpinion.provider,
				answer: refusal,
			})
		).status,
		204,
	);
	const opinionKey = randomUUID();
	const queuedOpinion = await send(
		`/turns/${opinionAsk.turn.id}/second-opinion`,
		202,
		{ idempotency_key: opinionKey, model: secondOpinion },
	);

	// Queue a third turn that stays queued while mailbox membership is removed.
	const thirdAsk = {
		idempotency_key: randomUUID(),
		question: "Will this still show after revocation?",
		context: {
			kind: "email" as const,
			id: emailId,
			quote: secretSpan,
			deal_id: deal.ref.id,
		},
	};
	const thirdCreated = await send("/turns", 202, thirdAsk);

	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		delete from email_mailbox using stamp where user_id = $1 and activity_id = any($2::uuid[])`,
		[owner, [emailId, secondEmailId]],
	);

	const assertNoLeak = (payload: unknown) => {
		const raw = JSON.stringify(payload);
		for (const forbidden of [
			secretSpan,
			emailId,
			secondEmailId,
			deal.ref.id,
			"/deals?deal=",
			subject,
			"Private Broker",
		]) {
			assert.ok(!raw.includes(forbidden), `Leaked ${forbidden} in ${raw}`);
		}
	};

	const replayed = await send("/turns", 202, thirdAsk);
	assert.deepEqual(replayed.turn.context, { kind: "email", unavailable: true });
	assertNoLeak(replayed);

	const reloaded = await send(
		`/conversations/${thirdCreated.conversation_id}`,
		200,
	);
	assert.deepEqual(reloaded.turns[0]?.context, {
		kind: "email",
		unavailable: true,
	});
	assertNoLeak(reloaded);

	const reloadedOpinion = await send(
		`/conversations/${opinionAsk.conversation_id}`,
		200,
	);
	assert.deepEqual(reloadedOpinion.turns[0]?.context, {
		kind: "email",
		unavailable: true,
	});
	assert.deepEqual(reloadedOpinion.turns[1]?.context, {
		kind: "email",
		unavailable: true,
	});
	assertNoLeak(reloadedOpinion);

	const replayedOpinion = await send(
		`/turns/${opinionAsk.turn.id}/second-opinion`,
		202,
		{ idempotency_key: opinionKey, model: secondOpinion },
	);
	assert.deepEqual(replayedOpinion.turn.context, {
		kind: "email",
		unavailable: true,
	});
	assertNoLeak(replayedOpinion);

	// Retrying the failed turn after access loss is refused.
	assert.equal((await send("/turns", 404, ask)).error, "not_found");

	// Claiming the queued second opinion and the queued turn both withhold quote and source link.
	const claimedOpinion = await claimOpinion(credential);
	assert.equal(claimedOpinion.turn.id, queuedOpinion.turn.id);
	assert.partialDeepStrictEqual(claimedOpinion.turn.context, {
		kind: "email",
		unavailable: true,
	});
	assertNoLeak(claimedOpinion);
	assert.equal(
		(
			await complete(credential, {
				kind: "answered",
				claim_id: claimedOpinion.claim_id,
				provider: secondOpinion.provider,
				answer: refusal,
			})
		).status,
		204,
	);

	const claimedQueued = await claimOpinion(credential);
	assert.equal(claimedQueued.turn.id, thirdCreated.turn.id);
	assert.deepEqual(claimedQueued.turn.context, {
		kind: "email",
		unavailable: true,
	});
	assertNoLeak(claimedQueued);
});

type CapturedQuery = { text: string; values: unknown[] };

async function captureQueries<T>(
	run: () => Promise<T>,
): Promise<{ result: T; queries: CapturedQuery[] }> {
	const original = pg.Client.prototype.query;
	const queries: CapturedQuery[] = [];
	const wrapped = function (this: pg.Client, ...args: unknown[]) {
		const first = args[0];
		if (typeof first === "string") {
			queries.push({
				text: first,
				values: Array.isArray(args[1]) ? args[1] : [],
			});
		} else if (
			first &&
			typeof first === "object" &&
			"text" in first &&
			typeof first.text === "string"
		) {
			const values =
				"values" in first && Array.isArray(first.values) ? first.values : [];
			queries.push({ text: first.text, values });
		}
		return Reflect.apply(original, this, args);
	};
	pg.Client.prototype.query = wrapped as typeof pg.Client.prototype.query;
	try {
		return { result: await run(), queries };
	} finally {
		pg.Client.prototype.query = original;
	}
}

type PlanNode = {
	"Node Type"?: string;
	"Relation Name"?: string;
	"Actual Loops"?: number;
	Plans?: PlanNode[];
};

function sumPlanLoops(
	node: PlanNode,
	match: (node: PlanNode) => boolean,
): number {
	const own = match(node) ? (node["Actual Loops"] ?? 0) : 0;
	return (
		own +
		(node.Plans?.reduce(
			(total, child) => total + sumPlanLoops(child, match),
			0,
		) ?? 0)
	);
}

async function explainAsOwner(query: CapturedQuery): Promise<PlanNode> {
	await db.query("begin");
	try {
		await db.query("set local role engine");
		await db.query("select set_config('engine.user_id', $1, true)", [owner]);
		const { rows } = await db.query<{ "QUERY PLAN": [{ Plan: PlanNode }] }>(
			`explain (analyze, format json) ${query.text}`,
			query.values,
		);
		const plan = rows[0]?.["QUERY PLAN"][0]?.Plan;
		assert.ok(plan);
		return plan;
	} finally {
		await db.query("rollback");
	}
}

test("limits conversation list pages before expanding branch history and avoids recursive cursor probes", async () => {
	const total = 50;
	const baseMs = Date.parse("2026-01-10T00:00:00.000Z");
	const ownerChats: string[] = [];
	const proposalAnswer = {
		kind: "answer",
		text: "Ready to save.",
		sources: [],
		proposal: {
			kind: "note",
			target: {
				ref: { kind: "deal", id: randomUUID() },
				label: "Example",
				href: "/deals",
			},
			text: "Example note",
		},
	};
	const clarificationAnswer = {
		kind: "clarification",
		text: "Which deal?",
		matches: [],
		sources: [],
		proposal: null,
	};
	for (let i = 0; i < total; i++) {
		const chatId = randomUUID();
		ownerChats.push(chatId);
		const createdAt = new Date(baseMs + i * 60_000).toISOString();
		const isNewestQueued = i === total - 1;
		const isClarification = i === total - 2;
		await db.query(
			`with stamp as (select set_config('engine.job', 'old_system', true)),
			chat as (insert into doc_conversation (id, owner_user_id, created_at)
				select $1::uuid, $2::uuid, $3::timestamptz from stamp returning id)
			insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key,
				request_hash, question, state, answer, created_at)
			select id, $2::uuid, 1, gen_random_uuid(), 'example', $4, $5, $6::jsonb, $3::timestamptz from chat`,
			[
				chatId,
				owner,
				createdAt,
				`Conversation question ${i}`,
				isNewestQueued ? "queued" : "answered",
				isNewestQueued
					? null
					: JSON.stringify(isClarification ? clarificationAnswer : refusal),
			],
		);
	}
	// Fork one conversation in page 1 from an ancestor turn that carries an unconfirmed proposal.
	const ancestorChat = ownerChats[total - 5];
	const forkedChat = randomUUID();
	assert.ok(ancestorChat);
	const {
		rows: [anchorTurn],
	} = await db.query<{ id: string }>(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key,
			request_hash, question, state, answer, created_at)
		select $1::uuid, $2::uuid, 2, gen_random_uuid(), 'example', 'Follow up', 'answered',
			$3::jsonb, $4::timestamptz from stamp returning id`,
		[
			ancestorChat,
			owner,
			JSON.stringify(refusal),
			new Date(baseMs + (total - 5) * 60_000 + 1000).toISOString(),
		],
	);
	assert.ok(anchorTurn);
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		update doc_turn set answer = $1::jsonb from stamp
		where conversation_id = $2::uuid and position = 1`,
		[JSON.stringify(proposalAnswer), ancestorChat],
	);
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true)),
		chat as (insert into doc_conversation (id, owner_user_id, forked_from_turn_id, forked_from_conversation_id, created_at)
			select $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::timestamptz from stamp returning id)
		insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key,
			request_hash, question, state, answer, created_at)
		select id, $2::uuid, 2, gen_random_uuid(), 'example', 'Revised follow up', 'answered',
			$6::jsonb, $5::timestamptz from chat`,
		[
			forkedChat,
			owner,
			anchorTurn.id,
			ancestorChat,
			new Date(baseMs + (total - 3) * 60_000 + 30_000).toISOString(),
			JSON.stringify(refusal),
		],
	);
	for (let i = 0; i < 4; i++) {
		const otherChat = randomUUID();
		await db.query(
			`with stamp as (select set_config('engine.job', 'old_system', true)),
			chat as (insert into doc_conversation (id, owner_user_id, created_at)
				select $1::uuid, $2::uuid, $3::timestamptz from stamp returning id)
			insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key,
				request_hash, question, state, answer, created_at)
			select id, $2::uuid, 1, gen_random_uuid(), 'example', $4, 'answered', $5::jsonb, $3::timestamptz from chat`,
			[
				otherChat,
				other,
				new Date(baseMs + (total + i) * 60_000).toISOString(),
				`Other partner question ${i}`,
				JSON.stringify(refusal),
			],
		);
	}

	const send = client();
	const firstPage = await captureQueries(() => send("/conversations", 200));
	assert.equal(firstPage.result.conversations.length, 30);
	assert.ok(firstPage.result.next_before);
	const byId = new Map(
		firstPage.result.conversations.map((chat) => [chat.id, chat]),
	);
	const newestQueued = ownerChats[total - 1];
	const newestClarification = ownerChats[total - 2];
	const plainAnswered = ownerChats[total - 4];
	assert.ok(newestQueued && newestClarification && plainAnswered);
	assert.equal(byId.get(newestQueued)?.state, "working");
	assert.equal(byId.get(newestClarification)?.state, "waiting_ok");
	assert.equal(byId.get(forkedChat)?.state, "waiting_ok");
	assert.equal(byId.get(ancestorChat)?.state, "waiting_ok");
	assert.equal(byId.get(plainAnswered)?.state, null);

	const listQuery = firstPage.queries.find((q) =>
		q.text.includes("from doc_conversation"),
	);
	assert.ok(listQuery);
	const listPlan = await explainAsOwner(listQuery);
	const recursiveLoops = sumPlanLoops(
		listPlan,
		(node) => node["Node Type"] === "Recursive Union",
	);
	assert.equal(
		recursiveLoops,
		1,
		`expected 1 batched recursive branch CTE over the limited page, got ${recursiveLoops}`,
	);
	const limitLoops = sumPlanLoops(
		listPlan,
		(node) => node["Node Type"] === "Limit",
	);
	// 1 outer/page limit + (total + 1) latest lookups + 31 first-turn lookups for the page only.
	assert.ok(
		limitLoops <= total + 1 + 32,
		`expected first-turn lateral to run only for the 31-row page, got ${limitLoops} Limit loops`,
	);

	const secondPage = await captureQueries(() =>
		send(`/conversations?before=${firstPage.result.next_before}`, 200),
	);
	assert.equal(secondPage.result.conversations.length, total + 1 - 30);
	assert.equal(secondPage.result.next_before, null);
	const allListedIds = new Set([
		...firstPage.result.conversations.map(({ id }) => id),
		...secondPage.result.conversations.map(({ id }) => id),
	]);
	assert.equal(allListedIds.size, total + 1);
	for (const id of [...ownerChats, forkedChat]) {
		assert.ok(allListedIds.has(id));
	}

	const cursorProbeQueries = secondPage.queries.filter((q) =>
		q.text.includes("and c.id = $"),
	);
	assert.equal(cursorProbeQueries.length, 1);
	assert.ok(
		!cursorProbeQueries[0]?.text.includes("with recursive branch"),
		"before cursor validation should not run recursive branch history",
	);

	const otherListing = await client("dell")("/conversations", 200);
	assert.equal(otherListing.conversations.length, 4);
});

test("reloads a multi-turn conversation with hoisted docLinkState, batched email quotes, and no idle approval probe", async () => {
	await addApprovals();
	const deal = await sharedDeal("Example Batched Reload Deal");
	const email1 = await seedDealEmail({
		dealId: deal.ref.id,
		subject: "First Deal Offer",
		body: "Clause one: $40/SF base rent. Clause two: 5 year term.",
		senderName: "Broker One",
		happenedAt: "2026-01-06T10:00:00Z",
	});
	const email2 = await seedDealEmail({
		dealId: deal.ref.id,
		subject: "Second Deal Offer",
		body: "Tenant improvement allowance is $55/SF.",
		senderName: "Broker Two",
		happenedAt: "2026-01-06T11:00:00Z",
	});
	const reviewEmail = await replyEmail();
	const draftId = await storeJobDraft(reviewEmail);
	const plainInboxEmail = await replyEmail();
	const revokedSecret = "Revoked secret terms $99/SF";
	const revokedEmail = await seedDealEmail({
		dealId: deal.ref.id,
		subject: "Revoked Offer",
		body: `Private: ${revokedSecret}.`,
		senderName: "Revoked Broker",
		happenedAt: "2026-01-06T13:00:00Z",
	});

	const credential = await issue(owner);
	const resetsAt = "2100-01-01T00:05:00+00:00";
	assert.equal(
		(
			await mac.request(
				"/claim",
				{
					method: "POST",
					headers: {
						Authorization: `Bearer ${credential}`,
						"Doc-Link-Prompt-Boundary": docLinkPromptBoundary,
						"Doc-Link-Backend": "claude",
					},
					body: JSON.stringify({
						providers: [
							{
								provider: "claude",
								readiness: "plan_limited",
								mail_readiness: "ready",
								resets_at: resetsAt,
								models: [],
							},
						],
					}),
				},
				{ DATABASE_WRITER: { connectionString } },
			)
		).status,
		204,
	);

	const send = client();
	const { conversation_id } = await send("/turns", 202, {
		idempotency_key: randomUUID(),
		question: "Check clause one",
		context: {
			kind: "email",
			id: email1,
			quote: "Clause one: $40/SF base rent.",
			deal_id: deal.ref.id,
		},
	});
	const extraTurns: Array<{
		question: string;
		context: unknown;
		state: "answered" | "queued";
	}> = [
		{
			question: "Check TI allowance",
			context: {
				kind: "email",
				id: email2,
				quote: "Tenant improvement allowance is $55/SF.",
			},
			state: "answered",
		},
		{
			question: "Check review email",
			context: {
				kind: "email",
				id: reviewEmail,
				quote: "When can you meet?",
			},
			state: "answered",
		},
		{
			question: "Check market update",
			context: {
				kind: "email",
				id: plainInboxEmail,
				quote: "When can you meet?",
			},
			state: "answered",
		},
		{
			question: "Check revoked email",
			context: {
				kind: "email",
				id: revokedEmail,
				quote: revokedSecret,
				deal_id: deal.ref.id,
			},
			state: "answered",
		},
		{
			question: "Check clause two on email 1",
			context: {
				kind: "email",
				id: email1,
				quote: "Clause two: 5 year term.",
				deal_id: deal.ref.id,
			},
			state: "answered",
		},
		{
			question: "General follow-up without email quote",
			context: null,
			state: "answered",
		},
		{
			question: "Queued final question with email quote",
			context: {
				kind: "email",
				id: email2,
				quote: "Tenant improvement allowance is $55/SF.",
				deal_id: deal.ref.id,
			},
			state: "queued",
		},
	];
	// Mark turn 1 answered and seed turns 2..8 in one conversation.
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		update doc_turn set state = 'answered', answer = $1::jsonb from stamp
		where conversation_id = $2::uuid and position = 1`,
		[JSON.stringify(refusal), conversation_id],
	);
	for (const [offset, turn] of extraTurns.entries()) {
		await db.query(
			`with stamp as (select set_config('engine.job', 'old_system', true))
			insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key,
				request_hash, question, context, state, answer)
			select $1::uuid, $2::uuid, $3, gen_random_uuid(), 'example', $4, $5::jsonb, $6, $7::jsonb
			from stamp`,
			[
				conversation_id,
				owner,
				offset + 2,
				turn.question,
				turn.context ? JSON.stringify(turn.context) : null,
				turn.state,
				turn.state === "answered" ? JSON.stringify(refusal) : null,
			],
		);
	}
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		delete from email_mailbox using stamp where user_id = $1 and activity_id = $2`,
		[owner, revokedEmail],
	);

	const reload = await captureQueries(() =>
		send(`/conversations/${conversation_id}`, 200),
	);
	assert.equal(reload.result.turns.length, 8);
	assert.partialDeepStrictEqual(reload.result.turns[0]?.context, {
		kind: "email",
		id: email1,
		deal_id: deal.ref.id,
		source: { href: `/deals?deal=${deal.ref.id}&email=${email1}` },
	});
	assert.partialDeepStrictEqual(reload.result.turns[1]?.context, {
		kind: "email",
		id: email2,
		source: { href: `/deals?deal=${deal.ref.id}&email=${email2}` },
	});
	assert.partialDeepStrictEqual(reload.result.turns[2]?.context, {
		kind: "email",
		id: reviewEmail,
		source: {
			href: `/inbox/card/${encodeURIComponent(`reply_draft:${draftId}`)}`,
		},
	});
	assert.partialDeepStrictEqual(reload.result.turns[3]?.context, {
		kind: "email",
		id: plainInboxEmail,
		source: { href: "" },
	});
	assert.deepEqual(reload.result.turns[4]?.context, {
		kind: "email",
		unavailable: true,
	});
	assert.partialDeepStrictEqual(reload.result.turns[5]?.context, {
		kind: "email",
		id: email1,
		quote: "Clause two: 5 year term.",
		deal_id: deal.ref.id,
		source: { href: `/deals?deal=${deal.ref.id}&email=${email1}` },
	});
	assert.equal(reload.result.turns[6]?.context, null);
	assert.equal(reload.result.turns[7]?.state, "queued");
	assert.equal(reload.result.turns[7]?.waiting_reason_code, "doc_plan_limit");
	assert.equal(reload.result.turns[7]?.waiting_provider, "claude");
	assert.equal(reload.result.turns[7]?.waiting_resets_at, resetsAt);
	assert.equal(reload.result.turns[7]?.backend, "claude");

	const rawReload = JSON.stringify(reload.result);
	for (const forbidden of [
		revokedSecret,
		revokedEmail,
		"Revoked Offer",
		"Revoked Broker",
	]) {
		assert.ok(!rawReload.includes(forbidden), `Leaked ${forbidden}`);
	}
	assert.equal(
		(await client("dell")(`/conversations/${conversation_id}`, 404)).error,
		"not_found",
	);

	const turnsQuery = reload.queries.find((q) =>
		q.text.includes("waiting_reason_code"),
	);
	assert.ok(turnsQuery);
	const docLinkMentions =
		turnsQuery.text.match(/left join doc_link\b/g)?.length ?? 0;
	assert.equal(
		docLinkMentions,
		1,
		`expected docLinkState hoisted once in turns query, saw ${docLinkMentions}`,
	);
	const turnsPlan = await explainAsOwner(turnsQuery);
	const docLinkLoops = sumPlanLoops(
		turnsPlan,
		(node) => node["Relation Name"] === "doc_link",
	);
	assert.equal(
		docLinkLoops,
		1,
		`expected doc_link scanned once per reload, got ${docLinkLoops} loops`,
	);

	const quoteQueries = reload.queries.filter(
		(q) => q.text.includes("from email e") && q.text.includes("email_mailbox"),
	);
	assert.equal(
		quoteQueries.length,
		1,
		`expected 1 batched email quote query across 7 quoted turns, got ${quoteQueries.length}`,
	);

	const reviewLinkQueries = reload.queries.filter(
		(q) =>
			q.text.includes("from reply_draft where email_activity_id") &&
			q.text.includes("from proposal where activity_id"),
	);
	assert.equal(
		reviewLinkQueries.length,
		1,
		`expected 1 batched review link query across non-deal quoted emails, got ${reviewLinkQueries.length}`,
	);

	const approvalProbes = reload.queries.filter((q) =>
		q.text.includes("doc_approval_request"),
	);
	assert.equal(
		approvalProbes.length,
		0,
		`expected no doc_approval_request probe when no turn is working, got ${approvalProbes.length}`,
	);

	// A working turn still loads its pending approval on reload.
	const workingTurn = reload.result.turns[7];
	assert.ok(workingTurn);
	const claimId = randomUUID();
	const approvalId = randomUUID();
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		update doc_turn set state = 'working', claim_id = $1::uuid,
			claim_until = clock_timestamp() + interval '5 minutes',
			claim_state = '{"reads":0,"sources":{},"prompt_released":true}'::jsonb
		from stamp where id = $2::uuid`,
		[claimId, workingTurn.id],
	);
	await db.query(
		`insert into doc_approval_request (id, owner_user_id, turn_id, claim_id, capability, target, limits)
		values ($1, $2, $3, $4, 'file_write', '/fixture/check.txt', 'Write once')`,
		[approvalId, owner, workingTurn.id, claimId],
	);
	const workingReload = await send(`/conversations/${conversation_id}`, 200);
	assert.deepEqual(workingReload.turns[7]?.approval, {
		id: approvalId,
		capability: "file_write",
		target: "/fixture/check.txt",
		limits: "Write once",
	});
});

test("Ask Doc validates and preserves a filed clause UTF-16 range over astral characters, reopens the original extraction after re-extraction, rejects split surrogates and mismatched sources, and withholds unavailable text", async () => {
	const deal = await sharedDeal("Example Clause Doc Deal");
	const otherDeal = await sharedDeal("Other Clause Doc Deal");
	const documentId = randomUUID();
	const otherDocId = randomUUID();
	const privateDocId = randomUUID();
	const firstExtraction = randomUUID();
	const secondExtraction = randomUUID();
	const docHash = "e".repeat(64);
	const otherHash = "f".repeat(64);
	const page1 = "Clause 📄 Tenant receives $55/SF TI for 🦷 dental buildout.";
	const page1Shifted =
		"NEW HEADER SHIFT\nClause 📄 Tenant receives $55/SF TI for 🦷 dental buildout.";

	await db.query(`begin; set local engine.job = 'old_system';
		insert into document_kind (slug, label) values ('loi', 'LOI') on conflict do nothing;
		insert into document (id, deal_id, name, r2_key, r2_bucket, content_type, sha256, bytes, kind) values
			('${documentId}', '${deal.ref.id}', 'Clause-LOI.pdf', 'sha256/${docHash}', 'deal_documents', 'application/pdf', '${docHash}', 120, 'loi'),
			('${otherDocId}', '${otherDeal.ref.id}', 'Other-LOI.pdf', 'sha256/${otherHash}', 'deal_documents', 'application/pdf', '${otherHash}', 120, 'loi');
		insert into document (id, name, r2_key, r2_bucket, content_type, sha256, bytes) values
			('${privateDocId}', 'Private-File.pdf', 'example/doc-private', 'deal_documents', 'application/pdf', repeat('9', 64), 40);`);
	await db.query(
		`insert into document_extraction
			(id, document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
		values ($1, $2, $3, '2026-01-02T10:00:00Z', 'text_layer', 'v1', 'page-text.v1', 'produced', array[$4::text])`,
		[firstExtraction, documentId, deal.ref.id, page1],
	);
	await db.query("commit");

	const quote = "Clause 📄 Tenant receives $55/SF TI for 🦷";
	const start = page1.indexOf(quote);
	const end = start + quote.length;
	const emojiStart = page1.indexOf("📄");
	const send = client();

	// Reject split UTF-16 surrogate pair at start or end, mismatched hash, mismatched extraction, mismatched quote, and private/other-deal document.
	for (const bad of [
		{
			expectedStatus: 400,
			expectedFields: ["context"],
			clause: {
				document_id: documentId,
				content_hash: docHash,
				extraction_id: firstExtraction,
				page: 1,
				start: 0,
				end: emojiStart + 1,
				quote: page1.slice(0, emojiStart + 1),
			},
		},
		{
			expectedStatus: 422,
			expectedFields: ["context.clause.range"],
			clause: {
				document_id: documentId,
				content_hash: docHash,
				extraction_id: firstExtraction,
				page: 1,
				start: emojiStart + 1,
				end: emojiStart + 8,
				quote: " Tenant",
			},
		},
		{
			expectedStatus: 422,
			expectedFields: ["context.clause.content_hash"],
			clause: {
				document_id: documentId,
				content_hash: otherHash,
				extraction_id: firstExtraction,
				page: 1,
				start,
				end,
				quote,
			},
		},
		{
			expectedStatus: 422,
			expectedFields: ["context.clause.quote"],
			clause: {
				document_id: documentId,
				content_hash: docHash,
				extraction_id: firstExtraction,
				page: 1,
				start,
				end,
				quote: "Wrong text",
			},
		},
		{
			expectedStatus: 404,
			clause: {
				document_id: privateDocId,
				content_hash: "9".repeat(64),
				extraction_id: firstExtraction,
				page: 1,
				start,
				end,
				quote,
			},
		},
		{
			expectedStatus: 404,
			clause: {
				document_id: otherDocId,
				content_hash: otherHash,
				extraction_id: firstExtraction,
				page: 1,
				start,
				end,
				quote,
			},
		},
	]) {
		const refused = await send("/turns", bad.expectedStatus, {
			idempotency_key: randomUUID(),
			question: "Is this TI allowance standard?",
			context: { kind: "deal", id: deal.ref.id, clause: bad.clause },
		});
		if (bad.expectedFields)
			assert.deepEqual(refused.fields, bad.expectedFields);
	}

	// Valid astral-character UTF-16 range creates a sourced Ask Doc turn.
	const created = await send("/turns", 202, {
		idempotency_key: randomUUID(),
		question: "Is this TI allowance standard?",
		context: {
			kind: "deal",
			id: deal.ref.id,
			clause: {
				document_id: documentId,
				content_hash: docHash,
				extraction_id: firstExtraction,
				page: 1,
				start,
				end,
				quote,
			},
		},
	});
	assert.deepEqual(created.turn.context, {
		kind: "deal",
		id: deal.ref.id,
		clause: {
			document_id: documentId,
			content_hash: docHash,
			extraction_id: firstExtraction,
			page: 1,
			start,
			end,
			quote,
		},
		source: {
			ref: { kind: "document", id: documentId },
			label: "Clause-LOI.pdf",
			href: `/deals?deal=${deal.ref.id}&document=${documentId}&extraction=${firstExtraction}&page=1`,
			deal_id: deal.ref.id,
			document_id: documentId,
			content_hash: docHash,
			extraction_id: firstExtraction,
			page: 1,
			open_text_href: `/api/engine/deals/${deal.ref.id}/documents/${documentId}/text?extraction_id=${firstExtraction}`,
		},
	});

	// Add a second extraction with shifted text; reloading the conversation still opens firstExtraction with exact quote.
	await db.query("begin; set local engine.job = 'old_system';");
	await db.query(
		`insert into document_extraction
			(id, document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
		values ($1, $2, $3, '2026-01-10T10:00:00Z', 'text_layer', 'v2', 'page-text.v1', 'produced', array[$4::text])`,
		[secondExtraction, documentId, deal.ref.id, page1Shifted],
	);
	await db.query("commit");
	const reloaded = await send(`/conversations/${created.conversation_id}`, 200);
	assert.deepEqual(reloaded.turns[0]?.context, created.turn.context);

	// Claim turn and verify Doc MCP read_document_text reads firstExtraction and validates citation.
	const credential = await issue(owner);
	const claimed = await claim(credential);
	assert.equal(
		(claimed.turn.context as { clause: { quote: string } }).clause.quote,
		quote,
	);
	const readDocResult = await opinionTool(
		credential,
		claimed.claim_id,
		"read_document_text",
		{ document_id: documentId, extraction_id: firstExtraction },
	);
	assert.equal(readDocResult.isError, undefined);
	const readDoc = JSON.parse(readDocResult.content[0]?.text ?? "null");
	assert.equal(readDoc.extraction_id, firstExtraction);
	assert.deepEqual(readDoc.pages, [page1]);
	const validatedResult = await opinionTool(
		credential,
		claimed.claim_id,
		"validate_answer",
		{
			kind: "answer",
			text: "$55/SF TI is in line for a dental buildout.",
			sources: [`document:${documentId}`],
		},
	);
	assert.equal(validatedResult.isError, undefined);
	const validated = JSON.parse(validatedResult.content[0]?.text ?? "null");
	assert.deepEqual(validated.sources, [
		{
			ref: { kind: "document", id: documentId },
			label: "Clause-LOI.pdf",
			href: `/deals?deal=${deal.ref.id}&document=${documentId}&extraction=${firstExtraction}&page=1`,
		},
	]);
	assert.equal(
		(
			await complete(credential, {
				kind: "answered",
				claim_id: claimed.claim_id,
				answer: validated,
			})
		).status,
		204,
	);

	// When the extraction becomes unavailable, reloading withholds the quote and retrying a failed clause turn is refused.
	const retryAsk = {
		idempotency_key: randomUUID(),
		question: "Should we push back on TI?",
		context: {
			kind: "deal" as const,
			id: deal.ref.id,
			clause: {
				document_id: documentId,
				content_hash: docHash,
				extraction_id: firstExtraction,
				page: 1,
				start,
				end,
				quote,
			},
		},
	};
	const failedTurn = await send("/turns", 202, retryAsk);
	await db.query("begin; set local engine.job = 'old_system';");
	await db.query(`update doc_turn set state = 'failed' where id = $1`, [
		failedTurn.turn.id,
	]);
	await db.query(
		`update document_extraction set status = 'unavailable', pages = '{}' where id = $1`,
		[firstExtraction],
	);
	await db.query("commit");
	await send("/turns", 404, retryAsk);
	const afterUnavailable = await send(
		`/conversations/${created.conversation_id}`,
		200,
	);
	assert.deepEqual(afterUnavailable.turns[0]?.context, {
		kind: "deal",
		id: deal.ref.id,
		clause: { unavailable: true },
	});
});

test("Ask Doc projects documentClauseContext on claim and second-opinion claim and excludes it from promoteWaiting preferences", async () => {
	const deal = await sharedDeal("Example Clause Claim Deal");
	const documentId = randomUUID();
	const extractionId = randomUUID();
	const docHash = "d".repeat(64);
	const pageText = "Clause text for claim projection and second-opinion test.";
	const quote = "claim projection and second-opinion";
	const start = pageText.indexOf(quote);
	const end = start + quote.length;

	await db.query(`begin; set local engine.job = 'old_system';
		insert into document_kind (slug, label) values ('loi', 'LOI') on conflict do nothing;
		insert into document (id, deal_id, name, r2_key, r2_bucket, content_type, sha256, bytes, kind) values
			('${documentId}', '${deal.ref.id}', 'Claim-LOI.pdf', 'sha256/${docHash}', 'deal_documents', 'application/pdf', '${docHash}', 120, 'loi');`);
	await db.query(
		`insert into document_extraction
			(id, document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
		values ($1, $2, $3, '2026-01-05T10:00:00Z', 'text_layer', 'v1', 'page-text.v1', 'produced', array[$4::text])`,
		[extractionId, documentId, deal.ref.id, pageText],
	);
	await db.query("commit");

	const send = client();
	const credential = await issue(owner);
	const clauseContext = {
		kind: "deal" as const,
		id: deal.ref.id,
		clause: {
			document_id: documentId,
			content_hash: docHash,
			extraction_id: extractionId,
			page: 1,
			start,
			end,
			quote,
		},
	};

	// 1. promoteWaiting must not auto-answer a waiting clause turn with a preference proposal.
	const first = await send("/turns", 202, {
		idempotency_key: randomUUID(),
		question: "First turn holding the conversation active.",
		context: clauseContext,
	});
	const waiting = await send("/turns", 202, {
		conversation_id: first.conversation_id,
		idempotency_key: randomUUID(),
		question: "Remember that I prefer short email drafts.",
		context: clauseContext,
	});
	assert.equal(waiting.turn.state, "waiting");

	const firstClaim = await claimOpinion(credential);
	assert.equal(firstClaim.turn.id, first.turn.id);
	assert.equal(
		(
			await complete(credential, {
				kind: "answered",
				claim_id: firstClaim.claim_id,
				provider: firstClaim.run_with.provider,
				answer: { kind: "answer", text: "Done.", sources: [] },
			})
		).status,
		204,
	);

	// After completing first, waiting must be promoted to queued (NOT answered with a preference proposal).
	const afterPromote = await send(
		`/conversations/${first.conversation_id}`,
		200,
	);
	const promotedTurn = afterPromote.turns.find(
		(t: { id: string }) => t.id === waiting.turn.id,
	);
	assert.equal(promotedTurn?.state, "queued");
	assert.equal(promotedTurn?.answer, null);

	const opinionSource = await send("/turns", 202, {
		idempotency_key: randomUUID(),
		question: "Clause turn for second-opinion claim check.",
		context: clauseContext,
	});
	const queuedWaitingClaim = await claim(credential);
	assert.equal(queuedWaitingClaim.turn.id, waiting.turn.id);
	assert.equal(
		(
			await complete(credential, {
				kind: "answered",
				claim_id: queuedWaitingClaim.claim_id,
				answer: { kind: "answer", text: "Promoted turn done.", sources: [] },
			})
		).status,
		204,
	);
	const opinionSourceClaim = await claimOpinion(credential);
	assert.equal(opinionSourceClaim.turn.id, opinionSource.turn.id);
	assert.equal(
		(
			await complete(credential, {
				kind: "answered",
				claim_id: opinionSourceClaim.claim_id,
				provider: opinionSourceClaim.run_with.provider,
				answer: { kind: "answer", text: "First opinion.", sources: [] },
			})
		).status,
		204,
	);

	// Queue one normal clause turn and one second-opinion clause turn BEFORE marking extraction unavailable.
	const pendingNormal = await send("/turns", 202, {
		idempotency_key: randomUUID(),
		question: "Queued clause turn before revocation.",
		context: clauseContext,
	});
	const opinion = await send(
		`/turns/${opinionSource.turn.id}/second-opinion`,
		202,
		{
			idempotency_key: randomUUID(),
			model: secondOpinion,
		},
	);

	// Mark the extraction unavailable BEFORE claiming the queued normal turn and the second-opinion turn.
	await db.query("begin; set local engine.job = 'old_system';");
	await db.query(
		`update document_extraction set status = 'unavailable', pages = '{}' where id = $1`,
		[extractionId],
	);
	await db.query("commit");

	// Claiming the queued normal turn must project documentClauseContext and withhold raw quote.
	const normalClaim = await claim(credential);
	assert.equal(normalClaim.turn.id, pendingNormal.turn.id);
	assert.deepEqual(normalClaim.turn.context, {
		kind: "deal",
		id: deal.ref.id,
		clause: { unavailable: true },
	});
	assert.equal(
		(
			await complete(credential, {
				kind: "answered",
				claim_id: normalClaim.claim_id,
				answer: { kind: "answer", text: "Unavailable.", sources: [] },
			})
		).status,
		204,
	);

	// Claiming the second-opinion turn must also project documentClauseContext and withhold raw quote.
	const opinionClaim = await claimOpinion(credential);
	assert.equal(opinionClaim.turn.id, opinion.turn.id);
	const opinionClause = (
		opinionClaim.turn.context as { clause: Record<string, unknown> }
	).clause;
	assert.deepEqual(opinionClause, { unavailable: true });
	assert.equal("quote" in opinionClause, false);
});
