import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { sql, type Transaction } from "kysely";
import { recordEmail } from "./activity/next-record.ts";
import { dispatchDocBackup } from "./doc-backup.ts";
import { readDocMailPriorities } from "./doc-mail.ts";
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
	const fetch = t.mock.method(globalThis, "fetch", async () => openAiReply());
	fetch.mock.mockImplementationOnce(async () =>
		Response.json(
			{ error: { type: "insufficient_quota", code: "insufficient_quota" } },
			{ status: 429 },
		),
	);
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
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
	const noGuidance = async () => false;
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
	assert.ok(saved);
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
