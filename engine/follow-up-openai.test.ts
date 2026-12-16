import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { type TestContext, test } from "node:test";
import { sql, type Transaction } from "kysely";
import { recordEmail } from "./activity/next-record.ts";
import {
	type MailDirection,
	readCommitment,
	resolveDue,
} from "./commitments.ts";
import { readNudges, validateNudgeSource } from "./deals/nudge.ts";
import { dispatchDocBackup } from "./doc-backup.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { readDocMailPriorities } from "./doc-mail.ts";
import { dispatchFollowUp } from "./follow-up-openai.ts";
import { claimFollowUp, finishFollowUp } from "./follow-up-queue.ts";
import { readHomeUpdates } from "./home-inbox-reviews-updates.ts";
import { nextPartnerRead, nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { doorTest } from "./test-door.ts";
import { countDriverCalls } from "./test-driver-calls.ts";
import {
	followUpAnswer,
	followUpBindings,
	openAiReply,
	quietDeal,
	quietEmail,
	seedLegacyFollowUps,
} from "./test-follow-up.ts";

async function fixture(t: TestContext) {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const {
		rows: [owner],
	} = await door.db.query<{ id: string }>(
		`with stamp as (select set_config('engine.job', 'old_system', true)),
		p as (insert into party (kind, name) select 'person', 'Joe Example' from stamp returning id)
		insert into app_user (id, slug, is_account_partner) select id, 'joe', true from p returning id`,
	);
	assert.ok(owner);
	const deal = await quietDeal(door.db, owner.id);
	const sweep = async () => {
		const [status, body] = await door.save(
			{ job: "attention_alerts" },
			"deals/attention-alerts",
			{
				idempotency_key: crypto.randomUUID(),
			},
		);
		assert.equal(status, 200, JSON.stringify(body));
		await seedLegacyFollowUps(door.db);
	};
	const tick = () =>
		dispatchDocBackup({
			...followUpBindings(door.connectionString),
			DOC_BACKUP: "true",
			DOC_BACKUP_API_KEY: "fixture-claude",
			DOC_BACKUP_MODEL: "fixture-claude-model",
			DATABASE: { connectionString: door.connectionString },
		});
	const state = async (activity: string) => {
		const {
			rows: [row],
		} = await door.db.query(
			"select state, result from doc_judgment_job where kind = 'follow_up_draft' and activity_id = $1",
			[activity],
		);
		return row;
	};
	return { ...door, owner: owner.id, deal, sweep, tick, state };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
const noGuidance = async () => false;

async function revokeMailbox({ db, owner }: Fixture, activity: string) {
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		delete from email_mailbox using stamp where activity_id = $1 and user_id = $2`,
		[activity, owner],
	);
}

test("a follow-up requests a terse subject and body with concrete facts and a verbatim quote", async (t) => {
	const { db, deal, owner, sweep, tick } = await fixture(t);
	await quietEmail(db, deal, owner, "Example lease follow-up");
	await sweep();
	const fetch = t.mock.method(
		globalThis,
		"fetch",
		async (_input: RequestInfo | URL, _init?: RequestInit) => openAiReply(),
	);
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
	const request = fetch.mock.calls[0]?.arguments[1]?.body;
	assert.ok(typeof request === "string");
	const { messages } = JSON.parse(request);
	const prompt = messages.find(
		(message: { role: string }) => message.role === "system",
	)?.content;
	assert.match(prompt, /Use the fewest possible words in subject and body/);
	assert.match(prompt, /Drop implied filler grammar/);
	assert.match(prompt, /property, dates, amounts, and the specific ask/);
	assert.match(prompt, /Quote the supplied subject or body verbatim/);
});

test("a follow-up rate limit delays later ticks without pausing the prepaid project", async (t) => {
	const { db, deal, owner, sweep, tick, state } = await fixture(t);
	const mail = await quietEmail(db, deal, owner, "Example retry");
	await sweep();
	const usage = t.mock.method(console, "info", () => {});
	const fetch = t.mock.method(globalThis, "fetch", async () => openAiReply());
	fetch.mock.mockImplementationOnce(async () =>
		Response.json(
			{ error: { code: "rate_limit_exceeded" } },
			{
				status: 429,
				headers: { "Retry-After": "600" },
			},
		),
	);
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
	assert.equal(usage.mock.callCount(), 1);
	assert.equal(
		JSON.parse(String(usage.mock.calls[0]?.arguments[0])).outcome,
		"rate_limited",
	);
	assert.deepEqual(await state(mail), { state: "queued", result: null });
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
	assert.deepEqual(
		(await db.query("select paused from follow_up_dispatch")).rows,
		[{ paused: false }],
	);
	await db.query(
		"update follow_up_dispatch set retry_at = clock_timestamp() - interval '1 second'",
	);
	await tick();
	assert.equal(fetch.mock.callCount(), 2);
	assert.equal((await state(mail))?.state, "answered");
});

test("credit exhaustion preserves the warning and blocks the prepaid lane across ticks", async (t) => {
	const { db, deal, owner, sweep, tick, state } = await fixture(t);
	const first = await quietEmail(db, deal, owner, "Example quota");
	await sweep();
	const usage = t.mock.method(console, "info", () => {});
	const fetch = t.mock.method(globalThis, "fetch", async () => openAiReply());
	fetch.mock.mockImplementationOnce(async () =>
		Response.json(
			{ error: { type: "insufficient_quota", code: "insufficient_quota" } },
			{ status: 429 },
		),
	);
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
	assert.equal(usage.mock.callCount(), 1);
	assert.equal(
		JSON.parse(String(usage.mock.calls[0]?.arguments[0])).outcome,
		"credit_exhausted",
	);
	assert.deepEqual(await state(first), { state: "failed", result: null });
	assert.equal(
		(
			await db.query("select from deal_attention_alert where deal_id = $1", [
				deal,
			])
		).rowCount,
		1,
	);
	const other = await quietEmail(db, deal, owner, "Example after quota");
	await sweep();
	await tick();
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
	assert.deepEqual(await state(other), { state: "queued", result: null });
	assert.equal((await db.query("select from reply_draft")).rowCount, 0);
	await db.query("update follow_up_dispatch set paused = false");
	await tick();
	assert.equal(fetch.mock.callCount(), 2);
	assert.equal((await state(other))?.state, "answered");
});

test("a follow-up provider redirect fails the draft without pausing the prepaid project", async (t) => {
	const { db, deal, owner, sweep, tick, state } = await fixture(t);
	const mail = await quietEmail(db, deal, owner, "Example redirect");
	await sweep();
	const fetch = t.mock.method(globalThis, "fetch", async () =>
		Response.json(
			{ error: { type: "insufficient_quota", code: "insufficient_quota" } },
			{ status: 302, headers: { Location: "https://redirect.example.test" } },
		),
	);
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
	assert.deepEqual(await state(mail), { state: "failed", result: null });
	assert.deepEqual(
		(await db.query("select paused from follow_up_dispatch")).rows,
		[{ paused: false }],
	);
});

test("credit exhaustion pauses the prepaid lane after the mailbox deletes the claimed job", async (t) => {
	const f = await fixture(t);
	const first = await quietEmail(f.db, f.deal, f.owner, "Revoked mailbox copy");
	await f.sweep();
	const other = await quietEmail(
		f.db,
		f.deal,
		f.owner,
		"Remaining mailbox copy",
	);
	await f.sweep();
	const fetch = t.mock.method(globalThis, "fetch", async () => openAiReply());
	fetch.mock.mockImplementationOnce(async () => {
		await revokeMailbox(f, first);
		await f.tick();
		return Response.json(
			{ error: { code: "insufficient_quota" } },
			{ status: 429 },
		);
	});

	await f.tick();
	assert.equal(fetch.mock.callCount(), 1);
	assert.equal(await f.state(first), undefined);
	await f.tick();
	assert.equal(fetch.mock.callCount(), 1);
	assert.deepEqual(await f.state(other), { state: "queued", result: null });
	await f.db.query("update follow_up_dispatch set paused = false");
	await f.tick();
	assert.equal(fetch.mock.callCount(), 2);
	assert.equal((await f.state(other))?.state, "answered");
});

test("a queued follow-up skips an older email when another deal gets newer mail in the same conversation", async (t) => {
	const { db, deal, owner, sweep, tick, state } = await fixture(t);
	const otherDeal = await quietDeal(db, owner);
	const older = await quietEmail(db, deal, owner, "Cross-deal conversation");
	await sweep();
	await quietEmail(db, otherDeal, owner, "Cross-deal conversation", { age: 0 });
	const fetch = t.mock.method(globalThis, "fetch", async () => openAiReply());

	await tick();
	assert.equal(fetch.mock.callCount(), 0);
	assert.deepEqual(await state(older), { state: "failed", result: null });
});

test("a claim batches stale jobs, skips locked jobs, and leaves later jobs queued", async (t) => {
	const { db, owner, sweep, state, writerUrl } = await fixture(t);
	const jobs = [];
	for (const conversation of [
		"Stale one",
		"Locked",
		"Stale two",
		"Eligible",
		"Later",
	]) {
		const deal = await quietDeal(db, owner);
		const mail = await quietEmail(db, deal, owner, conversation);
		await sweep();
		jobs.push({ deal, mail, conversation });
	}
	const [first, locked, second, eligible, later] = jobs;
	assert.ok(first && locked && second && eligible && later);
	await quietEmail(db, first.deal, owner, first.conversation, { age: 0 });
	await quietEmail(db, second.deal, owner, second.conversation, { age: 0 });
	const claim = () =>
		nextTransaction(writerUrl, "save", async (tx) => {
			await sql`set local engine.job = 'follow_up_draft';
				set local lock_timeout = '1s'`.execute(tx);
			return claimFollowUp(tx);
		});
	await db.query("begin");
	const { result, calls } = await countDriverCalls(t, writerUrl, async () => {
		try {
			await db.query(
				"select from doc_judgment_job where activity_id = $1 for update",
				[locked.mail],
			);
			return await claim();
		} finally {
			await db.query("rollback");
		}
	});
	assert.equal(result?.activity_id, eligible.mail);
	assert.equal((await state(first.mail))?.state, "failed");
	assert.equal((await state(second.mail))?.state, "failed");
	assert.equal((await state(locked.mail))?.state, "queued");
	assert.equal((await state(later.mail))?.state, "queued");
	assert.equal(await claim(), null);
	assert.ok(calls <= 10, `Claim sent ${calls} driver calls`);
});

test("a live follow-up saves only the latest mailbox email across deals", async (t) => {
	const { db, deal, owner, sweep, tick, state } = await fixture(t);
	const otherDeal = await quietDeal(db, owner);
	const older = await quietEmail(db, deal, owner, "Cross-deal conversation");
	await sweep();
	let newer: string | undefined;
	const fetch = t.mock.method(globalThis, "fetch", async () => openAiReply());
	fetch.mock.mockImplementationOnce(async () => {
		newer = await quietEmail(db, otherDeal, owner, "Cross-deal conversation", {
			age: 6,
		});
		await sweep();
		return openAiReply();
	});

	await tick();
	assert.ok(newer);
	assert.deepEqual(await state(older), { state: "failed", result: null });
	assert.equal((await db.query("select from reply_draft")).rowCount, 0);
	await tick();
	assert.equal(fetch.mock.callCount(), 2);
	assert.deepEqual(
		(await db.query("select email_activity_id from reply_draft")).rows,
		[{ email_activity_id: newer }],
	);
});

for (const alreadyStored of [false, true]) {
	test(`completion waits for capture of a ${alreadyStored ? "stored" : "new"} email into the mailbox on another deal`, async (t) => {
		const f = await fixture(t);
		const otherDeal = await quietDeal(f.db, f.owner);
		const conversation = "Capture during follow-up completion";
		const older = await quietEmail(f.db, f.deal, f.owner, conversation);
		const stored = alreadyStored
			? await quietEmail(f.db, otherDeal, f.owner, conversation, { age: 0 })
			: null;
		if (stored) await revokeMailbox(f, stored);
		await f.sweep();
		t.mock.method(globalThis, "fetch", async () => openAiReply());
		await f.db.query(`
		create function hold_draft_insert() returns trigger language plpgsql as $$
		begin
			perform pg_advisory_xact_lock(1761);
			return new;
		end $$;
		create trigger hold_draft_insert before insert on reply_draft
			for each row execute function hold_draft_insert()
	`);
		const ready = Promise.withResolvers<number>();
		const commit = Promise.withResolvers<void>();
		const capture = nextTransaction(f.writerUrl, "save", async (tx) => {
			await sql`set local engine.job = 'mail_capture'`.execute(tx);
			await sql`select set_config('engine.user_id', ${f.owner}, true),
				pg_advisory_xact_lock(1761)`.execute(tx);
			await recordEmail(
				tx,
				{
					kind: "email",
					happened_at: sql<string>`now()`,
					summary: null,
					from_party_id: null,
					reached: null,
				},
				[{ deal_id: otherDeal }],
				{
					message_id: `${stored ?? crypto.randomUUID()}@example.test`,
					conversation_id: conversation,
					sender: `${otherDeal}@example.test`,
					sender_name: null,
					recipients: [],
					subject: "A newer email",
					body: "A later question about the site.",
				},
			);
			const {
				rows: [backend],
			} = await sql<{ pid: number }>`
				select pg_backend_pid() as pid
			`.execute(tx);
			assert.ok(backend);
			ready.resolve(backend.pid);
			await commit.promise;
		});
		void capture.catch(ready.reject);
		let completion: ReturnType<typeof f.tick> | undefined;
		try {
			const blocker = await ready.promise;
			completion = f.tick();
			const deadline = AbortSignal.timeout(5000);
			let blocked = false;
			while (!deadline.aborted && !blocked) {
				const { rowCount } = await f.db.query(
					"select from pg_locks where not granted and $1 = any(pg_blocking_pids(pid))",
					[blocker],
				);
				blocked = (rowCount ?? 0) > 0;
			}
			assert.ok(
				blocked,
				"completion should wait for the capturing transaction",
			);
		} finally {
			commit.resolve();
			await Promise.all([capture, completion]);
		}

		assert.deepEqual(await f.state(older), { state: "failed", result: null });
		assert.equal((await f.db.query("select from reply_draft")).rowCount, 0);
	});
}

for (const [name, result] of [
	[
		"a quote absent from the evidence",
		{ ...followUpAnswer, quote: "An invented quote" },
	],
	[
		"model-supplied recipients",
		{ ...followUpAnswer, to: "wrong@example.test" },
	],
] as const) {
	test(`a follow-up rejects ${name}`, async (t) => {
		const { db, deal, owner, sweep, tick, state } = await fixture(t);
		const mail = await quietEmail(db, deal, owner, null);
		await sweep();
		const fetch = t.mock.method(globalThis, "fetch", async () =>
			openAiReply(result),
		);
		await tick();
		assert.equal(fetch.mock.callCount(), 1);
		assert.deepEqual(await state(mail), { state: "failed", result: null });
		assert.equal((await db.query("select from reply_draft")).rowCount, 0);
	});
}

test("expired leases are reclaimed, a stale result cannot save, and one live result replays", async (t) => {
	const { db, deal, owner, sweep, connectionString } = await fixture(t);
	const mail = await quietEmail(db, deal, owner, null);
	await sweep();
	const run = <T>(operation: (tx: Transaction<DB>) => Promise<T>) =>
		nextTransaction(connectionString, "save", async (tx) => {
			await sql`set local engine.job = 'follow_up_draft'`.execute(tx);
			return operation(tx);
		});
	const stale = await run(claimFollowUp);
	assert.ok(stale);
	assert.equal(await run(claimFollowUp), null);
	await db.query(
		"update doc_judgment_job set claim_until = '-infinity' where id = $1",
		[stale.id],
	);
	await db.query("update follow_up_dispatch set retry_at = '-infinity'");
	const current = await run(claimFollowUp);
	assert.ok(current);
	assert.equal(current.id, stale.id);
	assert.notEqual(current.claim_id, stale.claim_id);
	const outcome = { kind: "answered", reply: followUpAnswer } as const;
	await run((tx) =>
		finishFollowUp(tx, stale, { kind: "credits_exhausted" }, noGuidance),
	);
	assert.deepEqual(
		(await db.query("select paused from follow_up_dispatch")).rows,
		[{ paused: false }],
	);
	assert.equal(
		await run((tx) => finishFollowUp(tx, stale, outcome, noGuidance)),
		null,
	);
	assert.equal((await db.query("select from reply_draft")).rowCount, 0);
	const saved = await run((tx) =>
		finishFollowUp(tx, current, outcome, noGuidance),
	);
	assert.ok(saved && !("none" in saved));
	assert.deepEqual(
		await run((tx) => finishFollowUp(tx, current, outcome, noGuidance)),
		saved,
	);
	assert.deepEqual(
		(
			await db.query(
				`select email_activity_id, owner_user_id, changed_for_user_id, changed_by_job,
			status, evidence, to_address, revision from reply_draft where id = $1`,
				[saved.draft_id],
			)
		).rows,
		[
			{
				email_activity_id: mail,
				owner_user_id: owner,
				changed_for_user_id: owner,
				changed_by_job: "follow_up_draft",
				status: "pending",
				evidence: followUpAnswer.quote,
				to_address: null,
				revision: 1,
			},
		],
	);
	assert.equal((await db.query("select from reply_draft_release")).rowCount, 0);
});

for (const [name, change] of [
	[
		"the deal gets a later answer",
		async ({ db, deal, owner }: Fixture) => {
			await db.query(
				`with stamp as (select set_config('engine.job', 'old_system', true))
			insert into party_email (party_id, address, label, is_primary)
			select $1, 'partner@example.test', 'work', true from stamp`,
				[owner],
			);
			await quietEmail(db, deal, owner, "Different thread", {
				age: 0,
				sender: "partner@example.test",
			});
		},
	],
	[
		"the deal changes owner",
		async ({ db, deal }: Fixture) => {
			await db.query(
				`with stamp as (select set_config('engine.job', 'old_system', true)),
			p as (insert into party (kind, name) select 'person', 'Dell Example' from stamp returning id),
			u as (insert into app_user (id, slug, is_account_partner) select id, 'dell', true from p returning id)
			update deal set owner_user_id = u.id from u where deal.id = $1`,
				[deal],
			);
		},
	],
	["the mailbox removes access", revokeMailbox],
	[
		"the source text changes",
		async ({ db }: Fixture, activity: string) => {
			await db.query(
				`with stamp as (select set_config('engine.job', 'old_system', true))
				update email set body = body || ' An added sentence.' from stamp where activity_id = $1`,
				[activity],
			);
		},
	],
] as const) {
	test(`a live follow-up saves no draft when ${name}`, async (t) => {
		const f = await fixture(t);
		const mail = await quietEmail(f.db, f.deal, f.owner, null);
		await f.sweep();
		const fetch = t.mock.method(globalThis, "fetch", async () => {
			await change(f, mail);
			return openAiReply();
		});
		await f.tick();
		assert.equal(fetch.mock.callCount(), 1);
		await fetch.mock.calls[0]?.result;
		assert.equal((await f.db.query("select from reply_draft")).rowCount, 0);
		const final = await f.state(mail);
		assert.deepEqual(
			final,
			name === "the mailbox removes access"
				? undefined
				: { state: "failed", result: null },
		);
	});
}

test("overlapping scheduled ticks make only one prepaid request", async (t) => {
	const { db, deal, owner, sweep, tick, state } = await fixture(t);
	const mail = await quietEmail(db, deal, owner, null);
	await sweep();
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<Response>();
	const fetch = t.mock.method(globalThis, "fetch", async (_target: unknown) =>
		openAiReply(),
	);
	fetch.mock.mockImplementationOnce(async (target: unknown) => {
		started.resolve();
		assert.equal(String(target), "https://api.openai.com/v1/chat/completions");
		return release.promise;
	});
	const first = tick();
	try {
		await Promise.race([started.promise, first]);
		assert.equal(fetch.mock.callCount(), 1);
		await tick();
		assert.equal(fetch.mock.callCount(), 1);
	} finally {
		release.resolve(openAiReply());
		await first;
	}
	assert.equal((await state(mail))?.state, "answered");
});

test("the database guards follow-up deduplication and job-lane access", async (t) => {
	const { db, deal, owner, sweep } = await fixture(t);
	const mail = await quietEmail(db, deal, owner, null);
	await sweep();
	const enqueue = `insert into doc_judgment_job
		(owner_user_id, activity_id, kind, idempotency_key, follow_up_deal_id)
		values ($1, $2, $3, gen_random_uuid(), $4)`;
	await assert.rejects(
		db.query(enqueue, [owner, mail, "follow_up_draft", deal]),
		{ code: "23505", constraint: "doc_judgment_job_one_follow_up" },
	);
	await db.query("begin; set local role engine");
	try {
		await db.query("select set_config('engine.user_id', $1, true)", [owner]);
		assert.equal((await db.query("select from doc_judgment_job")).rowCount, 0);
		assert.equal(
			(await db.query("select from follow_up_dispatch")).rowCount,
			0,
		);
		await assert.rejects(
			db.query(enqueue, [owner, mail, "email_summary", null]),
			{ code: "42501" },
		);
	} finally {
		await db.query("rollback");
	}
});

const budgetPromise = "I will send the budget Friday";
const budgetRequest = "Please send the budget Friday";
const budgetReply = (quote: string, overrides: object = {}) => ({
	subject: "Re: Budget",
	body: "Budget status?",
	quote,
	speech: quote === budgetPromise ? "promise" : "request",
	what: "Send the budget",
	due: "Friday",
	covered_step_id: null,
	...overrides,
});

function answerFromSource(t: TestContext, overrides: object = {}) {
	return t.mock.method(
		globalThis,
		"fetch",
		async (_input: RequestInfo | URL, init?: RequestInit) => {
			const { messages } = JSON.parse(String(init?.body));
			const { body } = JSON.parse(messages[1].content);
			return openAiReply(budgetReply(body, overrides));
		},
	);
}

async function partnerMail(f: Fixture) {
	const address = `${f.owner}@partner.example.test`;
	await f.db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into party_email (party_id, address, label, is_primary)
		select $1, $2, 'work', true from stamp`,
		[f.owner, address],
	);
	return (
		conversation: string,
		body: string,
		{ age = 12, deal = f.deal } = {},
	) =>
		quietEmail(f.db, deal, f.owner, conversation, {
			sender: address,
			to: [`${deal}@example.test`],
			subject: "Budget",
			body,
			age,
		});
}

const inbound = (f: Fixture, conversation: string, body: string, age = 12) =>
	quietEmail(f.db, f.deal, f.owner, conversation, {
		subject: "Budget",
		body,
		age,
	});

test("follow-ups observe provider usage once and keep system bytes stable across source changes", async (t) => {
	const f = await fixture(t);
	const sent = await partnerMail(f);
	const logs = t.mock.method(console, "info", () => {});
	const none = { none: true };
	const completion = (usage?: unknown, content = JSON.stringify(none)) =>
		Response.json({
			id: "private-completion-id",
			choices: [{ finish_reason: "stop", message: { content } }],
			usage,
		});
	const known = {
		prompt_tokens: 31,
		prompt_tokens_details: { cached_tokens: 12 },
		completion_tokens: 23,
		completion_tokens_details: { reasoning_tokens: 17 },
	};
	const unknownCounts = {
		prompt_tokens: null,
		input_tokens: null,
		cache_read_input_tokens: null,
		cache_creation_input_tokens: null,
		output_tokens: null,
		reasoning_tokens: null,
	};
	const knownCounts = {
		...unknownCounts,
		prompt_tokens: 31,
		input_tokens: 19,
		cache_read_input_tokens: 12,
		output_tokens: 23,
		reasoning_tokens: 17,
	};
	const cases = [
		{ response: () => completion(known), outcome: "ok", counts: knownCounts },
		{
			response: () =>
				completion({
					prompt_tokens: 0,
					prompt_tokens_details: { cached_tokens: 0 },
					completion_tokens: 0,
					completion_tokens_details: { reasoning_tokens: 0 },
				}),
			outcome: "ok",
			counts: {
				...unknownCounts,
				prompt_tokens: 0,
				input_tokens: 0,
				cache_read_input_tokens: 0,
				output_tokens: 0,
				reasoning_tokens: 0,
			},
		},
		{ response: () => completion(), outcome: "ok", counts: unknownCounts },
		{ response: () => completion(null), outcome: "ok", counts: unknownCounts },
		{
			response: () =>
				completion({ prompt_tokens: 15, completion_tokens: "private-token" }),
			outcome: "ok",
			counts: { ...unknownCounts, prompt_tokens: 15 },
		},
		{
			response: () => completion(known, "{private-malformed-content"),
			outcome: "invalid_response",
			counts: knownCounts,
		},
		{
			response: () => new Response("{private-malformed-response"),
			outcome: "invalid_response",
			counts: unknownCounts,
		},
		{
			response: () =>
				Response.json(
					{ error: { message: "private-http-error" } },
					{ status: 500 },
				),
			outcome: "http_error",
			counts: unknownCounts,
		},
		{
			response: () => {
				throw Error("private-fetch-error");
			},
			outcome: "request_failed",
			counts: unknownCounts,
		},
	];
	const expected = [];
	const ids = new Set<string>();
	const sources = [];
	for (const [index, entry] of cases.entries()) {
		const deal = index === 0 ? f.deal : await quietDeal(f.db, f.owner);
		const body = `Private body ${index}`;
		const subject = index === 1 ? "Budget" : `Private subject ${index}`;
		if (index === 1)
			await f.db.query(
				`with stamp as (select set_config('engine.job', 'old_system', true))
				delete from next_step using stamp where deal_id = $1`,
				[deal],
			);
		const activity =
			index === 1
				? await sent("Sent usage", body, { age: 16, deal })
				: await quietEmail(f.db, deal, f.owner, `Inbound usage ${index}`, {
						body,
						subject,
					});
		await f.sweep();
		const failedRequest = entry.outcome === "request_failed";
		const model = failedRequest ? "private@example.test" : "gpt-example";
		const fetch = t.mock.method(
			globalThis,
			"fetch",
			async (_input: RequestInfo | URL, _init?: RequestInit) =>
				entry.response(),
		);
		const tick = () =>
			dispatchFollowUp({
				...followUpBindings(f.connectionString),
				FOLLOW_UP_OPENAI_MODEL: model,
			});
		await tick();
		await tick();
		fetch.mock.restore();
		assert.equal(fetch.mock.callCount(), 1);
		assert.equal(
			(await f.state(activity))?.state,
			entry.outcome === "ok" ? "answered" : "failed",
		);
		const { messages } = JSON.parse(
			String(fetch.mock.calls[0]?.arguments[1]?.body),
		);
		assert.deepEqual(
			messages.map((message: { role: string }) => message.role),
			["system", "user"],
		);
		assert.equal(
			createHash("sha256").update(messages[0].content).digest("hex"),
			"e9271d5a508ea94db8d1dd20de41abd9abe4ea56a3d9888129153cfff8aa6da5",
		);
		const source = JSON.parse(messages[1].content);
		assert.equal(source.subject, subject);
		assert.equal(source.body, body);
		assert.equal(source.direction, index === 1 ? "sent" : "inbound");
		assert.equal(source.open_steps.length, index === 1 ? 0 : 1);
		sources.push(source);
		expected.push({
			event: "doc_usage",
			job: "follow_up_draft",
			provider: "openai",
			model: failedRequest ? null : model,
			mode: "api",
			outcome: entry.outcome,
			...entry.counts,
		});
		ids.add(deal);
		ids.add(activity);
	}
	assert.notEqual(sources[0].sent_on, sources[1].sent_on);
	assert.equal((await f.db.query("select from reply_draft")).rowCount, 0);
	assert.equal((await f.db.query("select from proposal")).rowCount, 0);
	const seen = new Set<string>();
	const observed = logs.mock.calls.map(({ arguments: [line] }) => {
		const { correlation_id, elapsed_ms, ...row } = JSON.parse(String(line));
		assert.match(
			correlation_id,
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
		);
		assert.ok(!seen.has(correlation_id));
		seen.add(correlation_id);
		assert.ok(Number.isInteger(elapsed_ms) && elapsed_ms >= 0);
		assert.doesNotMatch(String(line), /private|example\.test|fixture-openai/i);
		for (const id of ids) assert.ok(!String(line).includes(id));
		return row;
	});
	assert.deepEqual(observed, expected);
});

async function followUps(f: Fixture, sources: Record<string, string>) {
	const moves: Record<string, unknown> = {};
	for (const [name, id] of Object.entries(sources)) {
		const job = await f.state(id);
		moves[name] = job?.result && [
			job.result.owes,
			job.result.move,
			job.result.draft_id ? "drafted" : "no draft",
		];
	}
	return moves;
}

test("a promise and a request for the same budget put opposite owners on the hook in both directions", async (t) => {
	const f = await fixture(t);
	const sent = await partnerMail(f);
	const sources = {
		inboundPromise: await inbound(f, "Inbound promise", budgetPromise),
		inboundRequest: await inbound(f, "Inbound request", budgetRequest),
		sentPromise: await sent("Sent promise", budgetPromise),
		sentRequest: await sent("Sent request", budgetRequest),
	};
	await f.sweep();
	answerFromSource(t);
	for (const _ of Object.keys(sources)) await f.tick();
	assert.deepEqual(await followUps(f, sources), {
		inboundPromise: ["counterparty", "chase", "drafted"],
		inboundRequest: ["partner", "answer", "drafted"],
		sentPromise: ["partner", "answer", "drafted"],
		sentRequest: ["counterparty", "chase", "drafted"],
	});
	const draft = (await f.state(sources.sentRequest))?.result.draft_id;
	const [status, review] = await f.save(
		{ user: "joe" },
		`reply-drafts/${draft}`,
		{},
		"GET",
	);
	assert.equal(status, 200, JSON.stringify(review));
	assert.equal(
		review.to,
		`${f.deal}@example.test`,
		"a chase on Sent mail goes to its recipient",
	);
});

test("a model reading that contradicts the quote's wording saves no follow-up", async (t) => {
	const f = await fixture(t);
	const mail = await inbound(f, "Misread promise", budgetPromise);
	await f.sweep();
	answerFromSource(t, { speech: "request" });
	await f.tick();
	assert.deepEqual(await f.state(mail), { state: "failed", result: null });
	assert.equal((await f.db.query("select from reply_draft")).rowCount, 0);
});

test("a chase holds until the promised date passes, then drafts once released", async (t) => {
	const f = await fixture(t);
	const promise = "I will send the budget next week";
	const mail = await inbound(f, "Held promise", promise, 4);
	await f.sweep();
	const fetch = answerFromSource(t, { speech: "promise", due: "next week" });
	await f.tick();
	const held = await f.state(mail);
	assert.equal(held?.state, "answered");
	assert.equal(held?.result.move, "chase");
	assert.ok(held?.result.hold_until > held?.result.due.on);
	assert.equal((await f.db.query("select from reply_draft")).rowCount, 0);
	await f.tick();
	assert.equal(fetch.mock.callCount(), 1, "a held chase is not asked again");

	await f.db.query(
		`update doc_judgment_job set result = jsonb_set(result, '{hold_until}', to_jsonb(current_date - 1))
		where activity_id = $1`,
		[mail],
	);
	fetch.mock.mockImplementation(async () =>
		openAiReply(budgetReply(promise, { speech: "promise", due: null })),
	);
	await f.tick();
	assert.equal(fetch.mock.callCount(), 2);
	assert.ok((await f.state(mail))?.result.draft_id);
});

test("an out-of-office reply never settles a promise or a waiting request in either direction", async (t) => {
	const f = await fixture(t);
	const sent = await partnerMail(f);
	const request = await sent("Away contact", budgetRequest);
	await quietEmail(f.db, f.deal, f.owner, "Away contact", {
		subject: "Automatic reply: Budget",
		body: "I am currently out of the office.",
		age: 11,
	});
	const promise = await inbound(f, "Away partner", budgetPromise);
	await quietEmail(f.db, f.deal, f.owner, "Away partner", {
		sender: `${f.owner}@partner.example.test`,
		subject: "Out of Office: Budget",
		body: "Back Monday.",
		age: 11,
	});
	const away = await quietEmail(f.db, f.deal, f.owner, "Auto only", {
		subject: "Auto-reply: Site tour",
		body: "This is an automatic reply.",
	});
	await f.sweep();
	answerFromSource(t);
	await f.tick();
	await f.tick();
	await f.tick();
	assert.deepEqual(await followUps(f, { request, promise, away }), {
		request: ["counterparty", "chase", "drafted"],
		promise: ["counterparty", "chase", "drafted"],
		away: undefined,
	});
});

test("a later answer or a later filed document cancels the chase", async (t) => {
	const f = await fixture(t);
	const sent = await partnerMail(f);
	const filedDeal = await quietDeal(f.db, f.owner);
	const answered = await sent("Answered", budgetRequest);
	const open = await sent("Still open", budgetRequest);
	const filed = await sent("Filed", budgetRequest, { deal: filedDeal });
	await f.sweep();
	await quietEmail(f.db, f.deal, f.owner, "Answered", {
		subject: "Re: Budget",
		body: "Budget attached.",
		age: 1,
	});
	await f.db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true)),
		kind as (insert into document_kind (slug, label) select 'budget', 'Budget' from stamp on conflict do nothing)
		insert into document (name, r2_key, r2_bucket, content_type, deal_id, kind, sha256, bytes)
		select 'Budget.pdf', 'sha256/' || md5($1::text), 'deal_documents', 'application/pdf', $1::uuid, 'budget',
			encode(sha256(convert_to($1::text, 'UTF8')), 'hex'), 10 from stamp`,
		[filedDeal],
	);
	answerFromSource(t);
	for (const _ of [answered, open, filed]) await f.tick();
	assert.deepEqual(await followUps(f, { answered, open, filed }), {
		answered: null,
		open: ["counterparty", "chase", "drafted"],
		filed: null,
	});
});

test("an open step that already covers the action merges instead of drafting a duplicate", async (t) => {
	const f = await fixture(t);
	const covered = await inbound(f, "Covered", budgetRequest);
	await f.sweep();
	const {
		rows: [step],
	} = await f.db.query<{ id: string }>(
		"select id from next_step where deal_id = $1",
		[f.deal],
	);
	const fetch = answerFromSource(t, { covered_step_id: step?.id });
	await f.tick();
	const invented = await inbound(f, "Invented step", budgetRequest);
	await f.sweep();
	fetch.mock.mockImplementation(async () =>
		openAiReply(
			budgetReply(budgetRequest, { covered_step_id: crypto.randomUUID() }),
		),
	);
	await f.tick();
	assert.equal((await f.state(covered))?.result.merged_step_id, step?.id);
	assert.deepEqual(await f.state(invented), { state: "failed", result: null });
	assert.equal((await f.db.query("select from reply_draft")).rowCount, 0);
});

test("a do-not-contact hold or a parked deal stops the follow-up", async (t) => {
	const f = await fixture(t);
	const sent = await partnerMail(f);
	const held = await inbound(f, "Held contact", budgetRequest);
	await f.db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into do_not_contact (party_id, reason)
		select party_id, 'Asked for no contact' from party_email, stamp where address = $1`,
		[`${f.deal}@example.test`],
	);
	const parkedDeal = await quietDeal(f.db, f.owner);
	const parked = await sent("Parked", budgetRequest, { deal: parkedDeal });
	await f.db.query(
		`with stamp as (select set_config('engine.user_id', $2, true))
		update deal set parking_reason = 'client_paused' from stamp where id = $1`,
		[parkedDeal, f.owner],
	);
	const open = await sent("Open", budgetRequest, {
		deal: await quietDeal(f.db, f.owner),
	});
	await f.sweep();
	assert.deepEqual(
		[await f.state(held), await f.state(parked), (await f.state(open))?.state],
		[undefined, undefined, "queued"],
	);
});

async function coPartner(f: Fixture) {
	const {
		rows: [dell],
	} = await f.db.query<{ id: string }>(
		`with stamp as (select set_config('engine.job', 'old_system', true)),
		p as (insert into party (kind, name) select 'person', 'Dell Example' from stamp returning id),
		u as (insert into app_user (id, slug, is_account_partner) select id, 'dell', true from p returning id),
		mail as (insert into party_email (party_id, address, label, is_primary)
			select id, id || '@partner.example.test', 'work', true from u)
		select id from u`,
	);
	assert.ok(dell);
	return { id: dell.id, address: `${dell.id}@partner.example.test` };
}

test("only the owner's own Sent mail starts a chase, and an answer to the other partner settles it", async (t) => {
	const f = await fixture(t);
	const sent = await partnerMail(f);
	const dell = await coPartner(f);
	const contact = `${f.deal}@example.test`;
	const fromDell = await quietEmail(f.db, f.deal, f.owner, "Dell asked", {
		sender: dell.address,
		to: [contact],
		subject: "Budget",
		body: budgetRequest,
	});
	const answered = await sent("Answered to Dell", budgetRequest);
	await quietEmail(f.db, f.deal, dell.id, "Answered to Dell", {
		subject: "Re: Budget",
		body: "Budget attached.",
		age: 1,
	});
	const open = await sent("Still open", budgetRequest);
	await f.sweep();
	assert.deepEqual(
		[
			await f.state(fromDell),
			await f.state(answered),
			(await f.state(open))?.state,
		],
		[undefined, undefined, "queued"],
	);
});

test("a Sent chase goes to the other side even when a partner is listed first", async (t) => {
	const f = await fixture(t);
	const dell = await coPartner(f);
	const address = `${f.owner}@partner.example.test`;
	await f.db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into party_email (party_id, address, label, is_primary)
		select $1, $2, 'work', true from stamp`,
		[f.owner, address],
	);
	const contact = `${f.deal}@example.test`;
	const mail = await quietEmail(f.db, f.deal, f.owner, "Partner first", {
		sender: address,
		to: [dell.address, contact],
		subject: "Budget",
		body: budgetRequest,
	});
	await f.sweep();
	const run = <T>(operation: (tx: Transaction<DB>) => Promise<T>) =>
		nextTransaction(f.connectionString, "save", async (tx) => {
			await sql`set local engine.job = 'follow_up_draft'`.execute(tx);
			return operation(tx);
		});
	const claim = await run(claimFollowUp);
	assert.ok(claim);
	assert.equal(claim.input.recipient, contact);
	await run((tx) =>
		finishFollowUp(
			tx,
			claim,
			{
				kind: "answered",
				reply: budgetReply(claim.input.body),
			},
			noGuidance,
		),
	);
	const draft = (await f.state(mail))?.result.draft_id;
	assert.ok(draft);
	const [status, review] = await f.save(
		{ user: "joe" },
		`reply-drafts/${draft}`,
		{},
		"GET",
	);
	assert.equal(status, 200, JSON.stringify(review));
	assert.equal(review.to, contact);
	assert.equal(review.cc, dell.address);
});

test("a Sent email with no open promise or request settles without a draft or another model call", async (t) => {
	const f = await fixture(t);
	const sent = await partnerMail(f);
	const closing = await sent("Closing note", "Thanks, got it.");
	await f.sweep();
	const fetch = t.mock.method(
		globalThis,
		"fetch",
		async (_input: RequestInfo | URL, _init?: RequestInit) =>
			openAiReply({ none: true }),
	);
	await f.tick();
	await f.tick();
	assert.equal(fetch.mock.callCount(), 1);
	const job = await f.state(closing);
	assert.equal(job?.state, "answered");
	assert.equal(job?.result.none, true);
	assert.equal((await f.db.query("select from reply_draft")).rowCount, 0);
	const request = JSON.parse(String(fetch.mock.calls[0]?.arguments[1]?.body));
	assert.match(request.messages[0].content, /none/);
});

const monday = "2026-12-07";
const wednesday = "2026-12-09";
const promise = "I will send the budget Friday";
const request = "Please send the budget Friday";

function read(direction: MailDirection, quote: string, today = wednesday) {
	return readCommitment(
		{ direction, sentOn: monday, today },
		{
			speech: quote === promise ? "promise" : "request",
			what: "Send the budget",
			quote,
			due: "Friday",
		},
	);
}

test("a promise and a request for the same budget put opposite parties on the hook in both directions", () => {
	assert.deepEqual(
		[read("inbound", promise), read("inbound", request)].map((c) => [
			c?.owes,
			c?.move,
		]),
		[
			["counterparty", "chase"],
			["partner", "answer"],
		],
	);
	assert.deepEqual(
		[read("sent", promise), read("sent", request)].map((c) => [
			c?.owes,
			c?.move,
		]),
		[
			["partner", "answer"],
			["counterparty", "chase"],
		],
	);
});

test("a stated speech that contradicts the quote's wording is refused", () => {
	const said = { what: "Send the budget", due: "Friday" };
	const mail = {
		direction: "inbound",
		sentOn: monday,
		today: wednesday,
	} as const;
	assert.equal(
		readCommitment(mail, { ...said, speech: "request", quote: promise }),
		null,
	);
	assert.equal(
		readCommitment(mail, { ...said, speech: "promise", quote: request }),
		null,
	);
	assert.equal(
		readCommitment(mail, {
			...said,
			speech: "promise",
			quote: "I will send the budget soon",
		}),
		null,
		"a date absent from the quote is refused",
	);
});

test("a chase holds until the day after the promised date, and an answer owed never holds", () => {
	assert.equal(read("inbound", promise)?.hold_until, "2026-12-12");
	assert.equal(
		read("inbound", promise, "2026-12-11")?.hold_until,
		"2026-12-12",
	);
	assert.equal(read("inbound", promise, "2026-12-14")?.hold_until, null);
	assert.equal(read("inbound", request)?.hold_until, null);
	assert.equal(read("sent", promise)?.hold_until, null);
});

test("relative dates resolve from the Central day the email was sent", () => {
	const due = (phrase: string, sentOn = monday) => resolveDue(phrase, sentOn);
	assert.deepEqual(due("Friday"), { on: "2026-12-11" });
	assert.deepEqual(due("by this Fri."), { on: "2026-12-11" });
	assert.deepEqual(due("tomorrow"), { on: "2026-12-08" });
	assert.deepEqual(due("today"), { on: monday });
	assert.deepEqual(due("end of the week"), { on: "2026-12-11" });
	assert.deepEqual(due("next week"), { on: "2026-12-18" });
	assert.deepEqual(due("Monday", "2026-12-11"), { on: "2026-12-14" });
	assert.deepEqual(due("Dec 18th"), { on: "2026-12-18" });
	assert.deepEqual(due("1/5"), { on: "2027-01-05" });
	assert.deepEqual(due("2026-12-21"), { on: "2026-12-21" });
});

test("an ambiguous date is kept to ask about instead of guessed", () => {
	for (const phrase of ["Monday", "next Friday", "soon", "Feb 30", "this week"])
		assert.deepEqual(
			resolveDue(phrase, phrase === "this week" ? "2026-12-12" : monday),
			{
				ask: phrase,
			},
		);
});

test("an explicit date with a year resolves to that exact day", () => {
	for (const phrase of [
		"December 15, 2026",
		"Dec 15, 2026",
		"by 12/15/2026",
		"Dec 15th, 2026",
	])
		assert.deepEqual(resolveDue(phrase, monday), { on: "2026-12-15" });
	assert.deepEqual(resolveDue("1/5/2026", monday), { on: "2026-01-05" });
	assert.deepEqual(resolveDue("Feb 29, 2027", monday), { ask: "Feb 29, 2027" });
	assert.equal(
		readCommitment(
			{ direction: "inbound", sentOn: monday, today: wednesday },
			{
				speech: "promise",
				what: "Send the budget",
				quote: "I will send the budget by December 15, 2026",
				due: "December 15, 2026",
			},
		)?.hold_until,
		"2026-12-16",
	);
});

async function addMailRule(f: Fixture, target: string) {
	const id = crypto.randomUUID();
	await f.db.query(`
		begin;
		set local engine.user_id = '${f.owner}';
		insert into knowledge_item (id, kind) values ('${id}', 'company_rule');
		insert into knowledge_revision (item_id, version, title, notes, gate_on)
			values ('${id}', 1, 'Site tour review', 'Private review instructions.', array['email_draft', 'deal_save']);
		insert into knowledge_source (item_id, version, locator) values ('${id}', 1, 'Example guide');
		insert into knowledge_scope (item_id, version, deal_id) values ('${id}', 1, '${target}');
		insert into knowledge_topic (slug, label) values ('example_tour', 'Tour') on conflict do nothing;
		insert into knowledge_revision_topic (item_id, version, topic) values ('${id}', 1, 'example_tour');
		select decide_knowledge_revision('${id}', 1, 'draft', 'proposed');
		select decide_knowledge_revision('${id}', 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day());
		commit;
	`);
}

test("current deal rules send replies and suggested steps to Doc without sharing the rule with a job", async (t) => {
	const f = await fixture(t);
	const activity_id = await quietEmail(f.db, f.deal, f.owner, "Guided reply");
	await addMailRule(f, f.deal);
	const job = { job: "mail_capture", for_user: "joe" };
	const common = { activity_id, evidence: followUpAnswer.quote };
	for (const [path, candidate] of [
		["reply-drafts", { subject: "Re: Site tour", body: "I can make it." }],
		[
			"proposals",
			{ kind: "next_step", deal_id: f.deal, what: "Confirm the tour" },
		],
	] as const) {
		const [status, answer] = await f.save(job, path, {
			idempotency_key: crypto.randomUUID(),
			...common,
			...candidate,
		});
		assert.equal(status, 200, JSON.stringify(answer));
		assert.deepEqual(answer, { status: "review_in_doc" });
	}
	const updates = await nextPartnerRead(f.connectionString, "joe", (db) =>
		readHomeUpdates(db, f.owner, 20, "updates"),
	);
	assert.equal(updates.length, 1);
	assert.equal(
		updates[0]?.open_url,
		`/doc-chats?email=${activity_id}&workflow=email_reply`,
	);
	assert.ok(!JSON.stringify(updates).includes("Private review instructions."));
	await f.sweep();
	const fetch = t.mock.method(globalThis, "fetch", async () => openAiReply());
	await f.tick();
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal((await f.db.query("select from reply_draft")).rowCount, 0);
	assert.equal((await f.db.query("select from proposal")).rowCount, 0);
});

test("another deal's rule cannot block a draft, but approval for this deal during the request prevents saving it", async (t) => {
	const f = await fixture(t);
	await quietEmail(f.db, f.deal, f.owner, "Late guidance");
	await addMailRule(f, await quietDeal(f.db, f.owner));
	await f.sweep();
	const fetch = t.mock.method(globalThis, "fetch", async () => {
		await addMailRule(f, f.deal);
		return openAiReply();
	});
	await f.tick();
	assert.equal(fetch.mock.callCount(), 1);
	await fetch.mock.calls[0]?.result;
	assert.equal((await f.db.query("select from reply_draft")).rowCount, 0);
});

test("approving a new rule between preview and acceptance blocks pending machine suggestions", async (t) => {
	const f = await fixture(t);
	const activity_id = await quietEmail(f.db, f.deal, f.owner, "Late rule");
	const job = { job: "mail_capture", for_user: "joe" };
	const common = { activity_id, evidence: followUpAnswer.quote };
	const [draftStatus, draft] = await f.save(job, "reply-drafts", {
		idempotency_key: crypto.randomUUID(),
		...common,
		subject: "Re: Site tour",
		body: "Tomorrow works.",
	});
	assert.equal(draftStatus, 201, JSON.stringify(draft));
	const [stepStatus, step] = await f.save(job, "proposals", {
		idempotency_key: crypto.randomUUID(),
		...common,
		kind: "next_step",
		deal_id: f.deal,
		what: "Confirm the tour",
	});
	assert.equal(stepStatus, 201, JSON.stringify(step));
	await addMailRule(f, f.deal);
	const partner = { user: "joe" };
	const [status, refusal] = await f.save(
		partner,
		`reply-drafts/${draft.draft_id}/submission`,
		{
			idempotency_key: crypto.randomUUID(),
			version: 1,
			to: `${f.deal}@example.test`,
			cc: "partner@example.test",
			subject: "Re: Site tour",
			body: "Tomorrow works.",
			document_ids: [],
		},
	);
	assert.equal(status, 409, JSON.stringify(refusal));
	assert.equal(refusal.reason, "review_in_doc");
	const path = `proposals/${step.proposal_id}/decision`;
	const [decision, error] = await f.save(partner, path, {
		idempotency_key: crypto.randomUUID(),
		decision: "accept",
	});
	assert.equal(decision, 409, JSON.stringify(error));
	assert.equal(error.reason, "review_in_doc");
	assert.equal(
		(
			await f.save(partner, path, {
				idempotency_key: crypto.randomUUID(),
				decision: "dismiss",
			})
		)[0],
		200,
	);
	assert.equal(
		(await f.db.query("select from reply_draft where status = 'approved'"))
			.rowCount,
		0,
	);
});

test("an ambiguous mail review stays in the exact partner's Doc priorities until mailbox access changes", async (t) => {
	const f = await fixture(t);
	const activity_id = await quietEmail(f.db, f.deal, f.owner, "Uncertain deal");
	const other = await quietDeal(f.db, f.owner);
	await f.db.query(`begin; set local engine.job = 'old_system';
		insert into activity_about (activity_id, deal_id) values ('${activity_id}', '${other}');
		commit;`);
	const [status, answer] = await f.save(
		{ job: "mail_capture", for_user: "joe" },
		"reply-drafts",
		{
			idempotency_key: crypto.randomUUID(),
			activity_id,
			evidence: followUpAnswer.quote,
			subject: "Re: Site tour",
			body: "Tomorrow works.",
		},
	);
	assert.equal(status, 200, JSON.stringify(answer));
	assert.deepEqual(answer, { status: "review_in_doc" });
	const priorities = () =>
		nextPartnerRead(f.connectionString, "joe", (db) =>
			readDocMailPriorities(db, f.owner),
		);
	assert.deepEqual(
		(await priorities()).map((item) => item.record.ref.id),
		[activity_id],
	);
	await revokeMailbox(f, activity_id);
	assert.deepEqual(await priorities(), []);
});

async function brokerMail(t: TestContext) {
	const f = await fixture(t);
	await partnerMail(f);
	const partner = await coPartner(f);
	await f.db.query(`begin; set local engine.job='old_system';
 insert into role(slug,label) values ('listing_agent','Listing agent') on conflict do nothing;
 update deal_party set role='listing_agent' where deal_id='${f.deal}';
 insert into critical_date(deal_id,kind,due_on,source) values ('${f.deal}','other',current_date+3,'Fixture');commit;`);
	const sender = f.owner + "@partner.example.test",
		recipient = f.deal + "@example.test";
	const mail = await quietEmail(f.db, f.deal, f.owner, "Broker", {
		sender,
		to: [partner.address, recipient],
	});
	const run = <T>(fn: (tx: Transaction<DB>) => Promise<T>) =>
		nextTransaction(f.connectionString, "save", async (tx) => {
			await sql`set local engine.job='follow_up_draft'`.execute(tx);
			return fn(tx);
		});
	return { ...f, mail, recipient, sender, partner, run };
}

test("a broker listed second binds the verified digest and recipient, mixed audiences stay internal", async (t) => {
	const f = await brokerMail(t);
	const mixed = await quietEmail(f.db, f.deal, f.owner, "Mixed", {
		sender: f.sender,
		to: ["client@example.test", f.recipient],
	});
	await f.sweep();
	assert.equal(await f.state(mixed), undefined);
	const claim = await f.run(claimFollowUp);
	assert.ok(claim);
	assert.equal(claim.input.recipient, f.recipient);
	await f.run((tx) =>
		finishFollowUp(
			tx,
			claim,
			{ kind: "answered", reply: followUpAnswer },
			noGuidance,
		),
	);
	const result = (await f.state(f.mail))?.result;
	assert.ok(result.draft_id);
	assert.equal(result.recipient, f.recipient);
	assert.equal(result.digest, claim.input.hash.toString("hex"));
	const { rows } = await f.run(async (tx) =>
		sql`select matches from doc_nudge_controls(${f.deal},${"thread:" + f.mail},now(),${result.draft_id},${result.digest},${result.recipient})`.execute(
			tx,
		),
	);
	assert.deepEqual(rows, [{ matches: true }]);
});

test("a paused source is skipped before claim and a mid-request snooze returns the lease to queued", async (t) => {
	const f = await brokerMail(t);
	await f.sweep();
	await f.db.query(
		`insert into doc_watch(owner_user_id,target,settings,paused) values ('${f.owner}','thread:${f.mail}','{"key":"thread:${f.mail}"}',true)`,
	);
	assert.equal(await f.run(claimFollowUp), null);
	assert.equal((await f.state(f.mail))?.state, "queued");
	await f.db.query("update doc_watch set paused=false");
	const claim = await f.run(claimFollowUp);
	assert.ok(claim);
	await f.db.query(
		"update doc_watch set snoozed_until=now()+interval '1 hour'",
	);
	await f.run((tx) =>
		finishFollowUp(
			tx,
			claim,
			{ kind: "answered", reply: followUpAnswer },
			noGuidance,
		),
	);
	assert.deepEqual(await f.state(f.mail), { state: "queued", result: null });
	assert.equal((await f.db.query("select from reply_draft")).rowCount, 0);
});

type BrokerFixture = Awaited<ReturnType<typeof brokerMail>>;
const changes = {
	answer: (f: BrokerFixture) =>
		quietEmail(f.db, f.deal, f.owner, "Broker", { age: 0, body: "Confirmed." }),
	file: (f: BrokerFixture) =>
		f.db.query(`begin;set local engine.job='old_system';insert into document_kind(slug,label) values ('offer','Offer') on conflict do nothing;
 insert into document(name,r2_key,deal_id,kind,content_type,sha256,bytes) values ('New.pdf','new','${f.deal}','offer','application/pdf',repeat('a',64),20);commit;`),
	date: (f: BrokerFixture) =>
		f.db.query(
			"begin;set local engine.job='old_system';update critical_date set due_on=current_date+20;commit",
		),
	hold: (f: BrokerFixture) =>
		f.db.query(
			"begin;set local engine.job='old_system';insert into do_not_contact(party_id,reason) select party_id,'Hold' from deal_party;commit",
		),
	company: (f: BrokerFixture) =>
		f.db.query(`begin;set local engine.job='old_system';
 insert into party(kind,name) values ('company','Example Company');
 insert into party_company(person_id,company_id) select dp.party_id,p.id from deal_party dp cross join party p where p.kind='company';
 insert into do_not_contact(party_id,reason) select id,'Hold' from party where kind='company';commit;`),
	reassignment: (f: BrokerFixture) =>
		f.db.query(
			`begin;set local engine.job='old_system';update deal set owner_user_id='${f.partner.id}';commit`,
		),
	closure: (f: BrokerFixture) =>
		f.db.query(`begin;set local engine.job='old_system';insert into phase(slug,label) values ('closed','Closed') on conflict do nothing;
 insert into deal_phase_change(deal_id,phase,happened_at) values ('${f.deal}','closed',now());commit`),
	draft: async (f: BrokerFixture) => {
		const prior = await quietEmail(f.db, f.deal, f.owner, "Broker", {
			age: 18,
		});
		await f.db.query(`begin;set local engine.job='mail_capture';
 insert into reply_draft(email_activity_id,owner_user_id,proposed_by_job,evidence,subject,body)
 values ('${prior}','${f.owner}','mail_capture','Tour','Other','Keep this draft');commit`);
	},
};
for (const [change, apply] of Object.entries(changes)) {
	for (const stage of ["claim", "completion", "approval"]) {
		test(`a broker follow-up rechecks ${change} before ${stage}`, async (t) => {
			const f = await brokerMail(t);
			await f.sweep();
			if (stage === "claim") {
				await apply(f);
				assert.equal(await f.run(claimFollowUp), null);
			} else {
				const claim = await f.run(claimFollowUp);
				assert.ok(claim);
				if (stage === "completion") await apply(f);
				await f.run((tx) =>
					finishFollowUp(
						tx,
						claim,
						{ kind: "answered", reply: followUpAnswer },
						noGuidance,
					),
				);
				if (stage === "approval") {
					const { draft_id, digest } = (await f.state(f.mail))?.result ?? {};
					assert.ok(draft_id);
					const check = () =>
						docLinkOwnerTransaction(f.connectionString, f.owner, (tx) =>
							validateNudgeSource(
								tx,
								{
									kind: "nudge",
									owner_user_id: f.owner,
									deal_id: f.deal,
									target: `thread:${f.mail}`,
									digest,
								},
								{ kind: "reply", id: draft_id, revision: 1 },
								"approval",
							),
						);
					assert.equal((await check()).kind, "current");
					await apply(f);
					assert.equal((await check()).kind, "refused");
					const home = await docLinkOwnerTransaction(
						f.connectionString,
						f.owner,
						(tx) => readNudges(tx, f.owner, new Date().toISOString()),
					);
					assert.equal(
						home.decisions
							.flatMap((d) => d.effects)
							.some(
								(e) =>
									e.kind === "draft" &&
									e.draft.kind === "reply" &&
									e.draft.id === draft_id,
							),
						false,
					);
					if (change !== "reassignment")
						assert.deepEqual(home.withdrawn, [
							{ kind: "reply", id: draft_id, revision: 1 },
						]);
					assert.equal(
						(await f.db.query("select from reply_draft_release")).rowCount,
						0,
					);
					return;
				}
			}
			assert.equal(
				(
					await f.db.query(
						"select from reply_draft where proposed_by_job='follow_up_draft'",
					)
				).rowCount,
				0,
			);
			if (change === "draft")
				assert.equal(
					(await f.db.query("select body from reply_draft")).rows[0]?.body,
					"Keep this draft",
				);
		});
	}
}
