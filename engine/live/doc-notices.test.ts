import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import { activityDoor } from "../activity/next-record.ts";
import { childClaim } from "../doc-child-protocol.ts";
import { docFileBytes } from "../doc-file-binding.ts";
import { jobStamp, type NextSaveEnv } from "../next-door.ts";
import { readSchema } from "../test-copy.ts";
import {
	addApprovals,
	backupEnv,
	client,
	connectionString,
	db,
	docClientRequest,
	exampleLead,
	expire,
	issue,
	other,
	owner,
	refusal,
	reply,
	sharedDeal,
	tick,
} from "../test-doc.ts";
import worker from "../worker.ts";
import {
	createChannelState,
	macTags,
	type NoticeInput,
	publishNotices,
	tabTags,
} from "./core.ts";
import type { LiveChannelBinding } from "./session.ts";
import { type TimerRequest, timerRequests } from "./timers.ts";

const turn = (userId: string, id: string): NoticeInput => ({
	topic: "doc_turn",
	id,
	version: null,
	audience: { kind: "user_tabs", userId },
});
const work = (userId: string, id: string): NoticeInput => ({
	topic: "doc_work",
	id,
	version: null,
	audience: { kind: "user_mac", userId },
});

function fixture() {
	const state = createChannelState("doc-test");
	let now = 0;
	let seq = 0;
	const notices: NoticeInput[] = [];
	const committed: unknown[] = [];
	const scheduled: TimerRequest[] = [];
	const sockets = [owner, other].flatMap((userId) =>
		[tabTags(userId, "session"), macTags(userId, "link")].map((tags) => {
			const frames: unknown[] = [];
			return {
				tags,
				frames,
				send: (message: string) => frames.push(JSON.parse(message)),
			};
		}),
	);
	const hub = {
		getWebSockets: (tag?: string) =>
			sockets.filter(({ tags }) => !tag || tags.some((value) => value === tag)),
		getTags: (socket: { send(message: string): void }) =>
			sockets.find((candidate) => candidate === socket)?.tags ?? [],
	};
	const binding: LiveChannelBinding = {
		getByName(name) {
			assert.equal(name, "partners");
			return {
				async fetch(request) {
					const { pathname } = new URL(request.url);
					if (pathname === "/timers") {
						scheduled.push(...timerRequests.parse(await request.json()));
						return new Response(null, { status: 204 });
					}
					assert.equal(pathname, "/publish");
					assert.equal(request.method, "POST");
					const payload: { notices: NoticeInput[] } = await request.json();
					assert.deepEqual(Object.keys(payload), ["notices"]);
					const docNotices = payload.notices.filter(
						({ topic }) => topic === "doc_turn" || topic === "doc_work",
					);
					for (const notice of docNotices) {
						const {
							rows: [row],
						} = await db.query<{
							owner_user_id: string;
							state: string;
							progress: string | null;
						}>(
							`select owner_user_id, state, claim_state #>> '{progress,text}' as progress from doc_turn where id = $1
							union all select owner_user_id, state, null from doc_judgment_job where id = $1
							union all select owner_user_id, state, null from doc_child_job where id = $1`,
							[notice.id],
						);
						committed.push(
							row?.progress === null
								? { owner_user_id: row.owner_user_id, state: row.state }
								: row,
						);
					}
					notices.push(...docNotices);
					now += 1000;
					publishNotices(state, hub, docNotices, now);
					return new Response(null, { status: 204 });
				},
			};
		},
	};
	return {
		env: { LIVE_CHANNEL: binding },
		timers: () => scheduled.splice(0),
		expect(expected: NoticeInput[], ordered = true) {
			const sent = notices.splice(0);
			const byKey = (a: NoticeInput, b: NoticeInput) =>
				`${a.topic}:${a.id}`.localeCompare(`${b.topic}:${b.id}`);
			assert.deepEqual(
				ordered ? sent : sent.toSorted(byKey),
				ordered ? expected : expected.toSorted(byKey),
			);
			const deliveries = sent.map(({ topic, id, version, audience }) => ({
				audience,
				frame: { type: "notice", seq: ++seq, topic, id, version },
			}));
			for (const { tags, frames } of sockets) {
				assert.deepEqual(
					frames.splice(0),
					deliveries.flatMap(({ audience, frame }) =>
						"userId" in audience &&
						tags.some((tag) => tag === `user:${audience.userId}`) &&
						tags.some(
							(tag) => tag === (audience.kind === "user_tabs" ? "tab" : "mac"),
						)
							? [frame]
							: [],
					),
					tags.join(", "),
				);
			}
			return committed.splice(0);
		},
	};
}

function ask(env: object, user = "joe") {
	return client(user, connectionString, env);
}

function question() {
	return {
		idempotency_key: randomUUID(),
		question: "Private synthetic question",
	};
}

function mac(credential: string, env: object, requestedWork?: string) {
	return (action: string, body?: object) =>
		worker.request(
			`/api/engine/doc/link/${action}`,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${credential}`,
					"Doc-Link-Readiness": "ready",
					"Doc-Link-Prompt-Boundary": "4",
					...(requestedWork && { "Doc-Link-Work": requestedWork }),
				},
				...(body && { body: JSON.stringify(body) }),
			},
			{
				DATABASE_WRITER: { connectionString },
				DATABASE: { connectionString },
				...env,
			},
		);
}

test("queue, claim, progress and answer reach only the owner's sockets after commit", async () => {
	const live = fixture();
	const send = ask(live.env);
	const request = question();
	const { turn: queued } = await send("/turns", 202, request);
	assert.deepEqual(
		live.expect([turn(owner, queued.id), work(owner, queued.id)])[0],
		{
			owner_user_id: owner,
			state: "queued",
		},
	);
	await send("/turns", 202, request);
	live.expect([]);

	const run = mac(await issue(owner), live.env);
	const claim = await run("claim");
	assert.equal(claim.status, 200);
	const { claim_id } = await claim.json<{ claim_id: string }>();
	const working = { owner_user_id: owner, state: "working" };
	assert.deepEqual(live.expect([turn(owner, queued.id)]), [working]);

	const text = "Private synthetic progress";
	const progress = await run("progress", { claim_id, text });
	assert.deepEqual(await progress.json(), { cancel: false });
	assert.deepEqual(live.expect([turn(owner, queued.id)]), [
		{ ...working, progress: text },
	]);

	const answer = await run("result", {
		claim_id,
		kind: "answered",
		answer: refusal,
	});
	assert.equal(answer.status, 204);
	assert.deepEqual(live.expect([turn(owner, queued.id)]), [
		{ owner_user_id: owner, state: "answered" },
	]);
});

test("failure and cancellation refresh the owning tab, and waiting work wakes its Mac only on promotion", async () => {
	const live = fixture();
	const send = ask(live.env, "dell");
	const run = mac(await issue(other), live.env);
	const { turn: first, conversation_id } = await send(
		"/turns",
		202,
		question(),
	);
	live.expect([turn(other, first.id), work(other, first.id)]);
	const claim = await run("claim");
	assert.equal(claim.status, 200);
	const { claim_id } = await claim.json<{ claim_id: string }>();
	live.expect([turn(other, first.id)]);

	const { turn: waiting } = await send("/turns", 202, {
		...question(),
		conversation_id,
	});
	assert.equal(waiting.state, "waiting");
	live.expect([turn(other, waiting.id)]);
	assert.equal((await run("result", { claim_id, kind: "failed" })).status, 204);
	assert.deepEqual(
		live
			.expect([
				turn(other, first.id),
				turn(other, waiting.id),
				work(other, waiting.id),
			])
			.slice(0, 2),
		[
			{ owner_user_id: other, state: "failed" },
			{ owner_user_id: other, state: "queued" },
		],
	);

	await send(`/turns/${waiting.id}/cancel`, 200, {});
	assert.deepEqual(live.expect([turn(other, waiting.id)]), [
		{ owner_user_id: other, state: "cancelled" },
	]);
	await send(`/turns/${waiting.id}/cancel`, 200, {});
	live.expect([]);

	const { turn: stopping } = await send("/turns", 202, question());
	live.expect([turn(other, stopping.id), work(other, stopping.id)]);
	const next = await run("claim");
	assert.equal(next.status, 200);
	const { claim_id: activeClaim } = await next.json<{ claim_id: string }>();
	live.expect([turn(other, stopping.id)]);
	await send(`/turns/${stopping.id}/cancel`, 200, {});
	live.expect([turn(other, stopping.id)]);
	const response = await run("progress", {
		claim_id: activeClaim,
		text: "Discarded progress",
	});
	assert.deepEqual(await response.json(), { cancel: true });
	live.expect([]);
	assert.equal(
		(await run("result", { claim_id: activeClaim, kind: "cancelled" })).status,
		204,
	);
	assert.deepEqual(live.expect([turn(other, stopping.id)]), [
		{ owner_user_id: other, state: "cancelled" },
	]);
});

test("a waiting question edit refreshes only the owner's tabs", async () => {
	const live = fixture();
	const send = ask(live.env);
	const { turn: first, conversation_id } = await send(
		"/turns",
		202,
		question(),
	);
	live.expect([turn(owner, first.id), work(owner, first.id)]);
	const { turn: waiting } = await send("/turns", 202, {
		...question(),
		conversation_id,
	});
	assert.equal(waiting.state, "waiting");
	live.expect([turn(owner, waiting.id)]);

	const path = `/turns/${waiting.id.toUpperCase()}/question` as const;
	const edit = { question: "Revised synthetic question" };
	await ask(live.env, "dell")(path, 404, edit);
	live.expect([]);
	assert.equal((await send(path, 200, edit)).turn.question, edit.question);
	live.expect([turn(owner, waiting.id)]);
	const { turns } = await send(`/conversations/${conversation_id}`, 200);
	assert.equal(
		turns.find(({ id }) => id === waiting.id)?.question,
		edit.question,
	);
	await send(path, 200, edit);
	live.expect([]);
});

test("an unreleased turn wakes the Mac only if it stays queued after expiry", async () => {
	const live = fixture();
	const { turn: queued, conversation_id } = await ask(live.env)(
		"/turns",
		202,
		question(),
	);
	const ready = [turn(owner, queued.id), work(owner, queued.id)];
	live.expect(ready);
	const run = mac(await issue(owner), live.env);
	const claimed = await run("claim");
	assert.equal(claimed.status, 200);
	const { claim_id } = await claimed.json<{ claim_id: string }>();
	live.expect([turn(owner, queued.id)]);
	assert.equal(
		(await run("result", { claim_id, kind: "startup_failed" })).status,
		204,
	);
	live.expect(ready);

	assert.equal((await run("claim")).status, 200);
	live.expect([turn(owner, queued.id)]);
	await expire(queued.id);

	const reclaimed = await run("claim");
	assert.equal(reclaimed.status, 200);
	const body = await reclaimed.json<{ turn: { id: string } }>();
	assert.equal(body.turn.id, queued.id);
	assert.deepEqual(live.expect([turn(owner, queued.id)]), [
		{ owner_user_id: owner, state: "working" },
	]);

	const { turn: sibling } = await ask(live.env)("/turns", 202, question());
	live.expect([turn(owner, sibling.id), work(owner, sibling.id)]);
	await db.query(
		`update doc_turn set state = 'working', claim_id = gen_random_uuid(),
			claim_until = '-infinity',
			claim_state = (select claim_state from doc_turn where id = $1)
		where id = $2`,
		[queued.id, sibling.id],
	);
	await expire(queued.id);
	const next = await run("claim");
	assert.equal(next.status, 200);
	assert.equal(
		(await next.json<{ turn: { id: string } }>()).turn.id,
		queued.id,
	);
	live.expect(
		[turn(owner, queued.id), turn(owner, sibling.id), work(owner, sibling.id)],
		false,
	);

	await expire(queued.id);
	const chat = await ask(live.env)(`/conversations/${conversation_id}`, 200);
	assert.equal(chat.turns[0]?.state, "queued");
	live.expect(ready);
});

test("the backup publishes its claim and answer to the owner's tab", async (t) => {
	const live = fixture();
	const { turn: queued } = await ask(live.env)("/turns", 202, question());
	live.expect([turn(owner, queued.id), work(owner, queued.id)]);
	const claude = t.mock.method(globalThis, "fetch", async () => reply());
	await tick({ ...backupEnv, ...live.env });
	assert.equal(claude.mock.callCount(), 1);
	assert.deepEqual(
		live.expect([turn(owner, queued.id), turn(owner, queued.id)]),
		[
			{ owner_user_id: owner, state: "working" },
			{ owner_user_id: owner, state: "answered" },
		],
	);
});

test("child job transitions refresh the parent turn only for its owner's tabs", async () => {
	const live = fixture();
	const send = ask(live.env);
	const { turn: parent, conversation_id } = await send(
		"/turns",
		202,
		question(),
	);
	const parentNotice = turn(owner, parent.id);
	const run = mac(await issue(owner), live.env, "lead_children");
	live.expect([parentNotice, work(owner, parent.id)]);
	const parentClaim = await run("claim");
	assert.equal(parentClaim.status, 200);
	const { claim_id: parentClaimId } = await parentClaim.json<{
		claim_id: string;
	}>();
	live.expect([parentNotice]);
	const answerParent = await run("result", {
		claim_id: parentClaimId,
		kind: "answered",
		answer: refusal,
	});
	assert.equal(answerParent.status, 204);
	live.expect([parentNotice]);

	const lead = await exampleLead("Example lead job");
	const path = `/conversations/${conversation_id}/turns/${parent.id}/child-jobs`;
	const jobRequest = (lead_id: string) => ({
		idempotency_key: randomUUID(),
		lead_id,
		prompt: "Private lead question",
	});
	const request = { jobs: [jobRequest(lead.ref.id), jobRequest(lead.ref.id)] };
	const browser = docClientRequest("joe", connectionString, live.env);

	const rolledBack = await browser(path, {
		jobs: [jobRequest(lead.ref.id), jobRequest(randomUUID())],
	});
	assert.equal(rolledBack.status, 404);
	live.expect([]);

	const queued = await browser(path, request);
	assert.equal(queued.status, 202);
	const {
		child_jobs: [first, second],
	} = await queued.json<{ child_jobs: { id: string }[] }>();
	assert.ok(first && second);
	live.expect([parentNotice, work(owner, first.id), work(owner, second.id)]);
	assert.equal((await browser(path, request)).status, 202);
	live.expect([]);

	const claimChild = async (id: string) => {
		const response = await run("claim");
		assert.equal(response.status, 200);
		const claim = childClaim.parse(await response.json());
		assert.equal(claim.job.id, id);
		live.expect([parentNotice]);
		return claim.claim_id;
	};
	const firstPath = `/child-jobs/${first.id}`;
	const claimId = await claimChild(first.id);
	const result = (claim_id: string, outcome: object) =>
		run("result", {
			claim_id,
			kind: "lead_child",
			outcome,
		});
	const clarification = {
		kind: "needs_answer",
		text: "Private timing question",
	};
	assert.equal((await result(claimId, clarification)).status, 204);
	live.expect([parentNotice]);
	assert.equal((await result(claimId, clarification)).status, 204);
	live.expect([]);
	const answer = { question_id: claimId, answer: "Private timing answer" };
	const foreign = docClientRequest("dell", connectionString, live.env);
	assert.equal((await foreign(`${firstPath}/answer`, answer)).status, 404);
	assert.equal(
		(
			await browser(`${firstPath}/answer`, {
				...answer,
				question_id: randomUUID(),
			})
		).status,
		409,
	);
	live.expect([]);
	assert.equal((await browser(`${firstPath}/answer`, answer)).status, 202);
	live.expect([parentNotice, work(owner, first.id)]);

	const resumed = await claimChild(first.id);
	assert.equal((await result(resumed, { kind: "failed" })).status, 204);
	live.expect([parentNotice]);
	const retry = await browser(`${firstPath}/retry`, {
		idempotency_key: randomUUID(),
	});
	assert.equal(retry.status, 202);
	const { id: retriedId } = await retry.json<{ id: string }>();
	live.expect([parentNotice, work(owner, retriedId)]);

	const secondClaim = await claimChild(second.id);
	assert.equal(
		(await result(secondClaim, { kind: "ready", text: "Private lead result" }))
			.status,
		204,
	);
	live.expect([parentNotice]);
	await claimChild(retriedId);
	const retryPath = `/child-jobs/${retriedId}`;
	await db.query(
		"update doc_child_job set claim_until = '-infinity' where id = $1",
		[retriedId],
	);
	const expired = await browser(retryPath);
	assert.equal(expired.status, 200);
	assert.equal((await expired.json<{ state: string }>()).state, "failed");
	live.expect([parentNotice]);
	const last = await browser(`${retryPath}/retry`, {
		idempotency_key: randomUUID(),
	});
	assert.equal(last.status, 202);
	const { id: lastId } = await last.json<{ id: string }>();
	live.expect([parentNotice, work(owner, lastId)]);
	const cancelPath = `/child-jobs/${lastId}/cancel`;
	assert.equal((await browser(cancelPath, {})).status, 200);
	live.expect([parentNotice]);
	assert.equal((await browser(cancelPath, {})).status, 200);
	live.expect([]);
});

test("file approval changes refresh only the owning turn in the owner's tabs", async () => {
	await addApprovals();
	const live = fixture();
	const send = ask(live.env);
	const run = mac(await issue(owner), live.env);
	const { turn: queued, conversation_id } = await send(
		"/turns",
		202,
		question(),
	);
	const refresh = [turn(owner, queued.id)];
	const chat = `/conversations/${conversation_id}` as const;
	live.expect([...refresh, work(owner, queued.id)]);
	const claim = await run("claim");
	assert.equal(claim.status, 200);
	const { claim_id } = await claim.json<{ claim_id: string }>();
	live.expect(refresh);

	const text = "Private synthetic file preview";
	const request = {
		kind: "request",
		claim_id,
		target: "/fixture/approval-notice.txt",
		binding: {
			file: { kind: "missing", device: "1", inode: "2" },
			...docFileBytes(Buffer.from(text)),
			text,
		},
	};
	assert.equal((await run("file-write", request)).status, 404);
	assert.equal(
		(await run("result", { claim_id, kind: "started" })).status,
		204,
	);
	live.expect([]);

	const requestApproval = async () => {
		const response = await run("file-write", request);
		assert.equal(response.status, 201);
		const { id } = await response.json<{ id: string }>();
		live.expect(refresh);
		assert.partialDeepStrictEqual((await send(chat, 200)).turns[0]?.approval, {
			id,
		});
		live.expect([]);
		return `/approvals/${id}/decision` as const;
	};

	for (const decision of ["deny", "approve"] as const) {
		const path = await requestApproval();
		assert.equal((await run("file-write", request)).status, 404);
		const reply = { idempotency_key: randomUUID(), decision };
		await ask(live.env, "dell")(path, 404, reply);
		live.expect([]);
		await send(path, 200, reply);
		live.expect(refresh);
		assert.equal((await send(chat, 200)).turns[0]?.approval, undefined);
		await send(path, 200, reply);
		await send(path, 409, { ...reply, idempotency_key: randomUUID() });
		live.expect([]);
	}

	const stale = await requestApproval();
	await expire(queued.id);
	const rejected = await send(stale, 409, {
		idempotency_key: randomUUID(),
		decision: "deny",
	});
	assert.equal(rejected.error, "doc_approval_expired");
	live.expect([]);
	assert.equal((await send(chat, 200)).turns[0]?.approval, undefined);
	live.expect(refresh);
});

const captureDoor = new Hono<NextSaveEnv>()
	.use("*", jobStamp)
	.route("/", activityDoor);

test("mail capture wakes only the mailbox Mac for newly committed judgment jobs", async () => {
	const migration = await readSchema("add-doc-mail-work-ready.sql");
	await db.query(await readSchema("add-queue-email-summary.sql"));
	await db.query(migration);
	await db.query(migration);
	const live = fixture();
	const deal = await sharedDeal("Example judgment deal");
	const request = {
		idempotency_key: randomUUID(),
		kind: "email",
		happened_at: "2026-01-15T15:00:00Z",
		about: [{ deal_id: deal.ref.id }],
		email: {
			message_id: "doc-notice@example.test",
			sender: "sender@example.test",
			recipients: [{ address: "recipient@example.test", kind: "to" }],
			subject: "Private synthetic subject",
			body: "Private synthetic body",
		},
	};
	const capture = (partner: string, body: object) =>
		captureDoor.request(
			"/activities",
			{
				method: "POST",
				headers: { "Engine-Job": "mail_capture", "Engine-For-User": partner },
				body: JSON.stringify(body),
			},
			{ DATABASE_WRITER: { connectionString }, ...live.env },
		);
	const captured = await capture("joe", request);
	assert.equal(captured.status, 201, await captured.clone().text());
	const { activity_id } = await captured.json<{ activity_id: string }>();
	const jobs = async (user: string) =>
		(
			await db.query<{ id: string }>(
				"select id from doc_judgment_job where activity_id = $1 and owner_user_id = $2 order by id",
				[activity_id, user],
			)
		).rows;
	const first = await jobs(owner);
	assert.equal(first.length, 2);
	assert.deepEqual(
		live.timers().map(({ dueAt: _dueAt, ...timer }) => timer),
		first.map(({ id }) => ({
			kind: "backup",
			queue: "mail",
			userId: owner,
			workId: id,
		})),
	);
	assert.deepEqual(
		live.expect(first.map(({ id }) => work(owner, id))),
		first.map(() => ({ owner_user_id: owner, state: "queued" })),
	);
	assert.equal((await capture("joe", request)).status, 201);
	assert.equal(
		(await capture("joe", { ...request, idempotency_key: randomUUID() }))
			.status,
		201,
	);
	live.expect([]);
	assert.deepEqual(live.timers(), []);

	assert.equal(
		(await capture("dell", { ...request, idempotency_key: randomUUID() }))
			.status,
		201,
	);
	const second = await jobs(other);
	assert.equal(second.length, 1);
	live.expect(second.map(({ id }) => work(other, id)));

	const run = mac(await issue(other), live.env, "judgment");
	const claim = await run("claim");
	assert.equal(claim.status, 200);
	const { claim_id } = await claim.json<{ claim_id: string }>();
	live.expect([]);
	assert.equal(
		(
			await run("result", {
				claim_id,
				kind: "judgment",
				outcome: { kind: "startup_failed" },
			})
		).status,
		204,
	);
	live.expect(second.map(({ id }) => work(other, id)));
});

test("a failed publish leaves the committed turn available", async (t: TestContext) => {
	let attempts = 0;
	const binding: LiveChannelBinding = {
		getByName: () => ({
			async fetch(request) {
				if (new URL(request.url).pathname === "/timers")
					return new Response(null, { status: 204 });
				attempts += 1;
				throw new Error("Private synthetic error");
			},
		}),
	};
	const warn = t.mock.method(console, "warn", () => {});
	const send = ask({ LIVE_CHANNEL: binding });
	const { turn: queued, conversation_id } = await send(
		"/turns",
		202,
		question(),
	);
	assert.equal(attempts, 3);
	assert.equal(warn.mock.callCount(), 1);
	assert.deepEqual(warn.mock.calls[0]?.arguments, [
		"live_publish_failed",
		"Error",
	]);
	assert.equal(
		(await send(`/conversations/${conversation_id}`, 200)).turns[0]?.id,
		queued.id,
	);
});

test("rejected and rolled-back transitions send no notices", async (t) => {
	const live = fixture();
	const { turn: queued } = await ask(live.env)("/turns", 202, question());
	live.expect([turn(owner, queued.id), work(owner, queued.id)]);
	await ask(live.env, "dell")(`/turns/${queued.id}/cancel`, 404, {});
	const run = mac(await issue(owner), live.env);
	assert.equal(
		(
			await run("progress", {
				claim_id: randomUUID(),
				text: "Private synthetic progress",
			})
		).status,
		404,
	);
	live.expect([]);

	await db.query(`
		create function reject_fixture_turn() returns trigger language plpgsql as $$
		begin raise exception 'fixture rollback' using errcode = '23514'; end $$;
		create constraint trigger reject_fixture_turn after insert on doc_turn
		deferrable initially deferred for each row
		when (new.question = 'Roll back this synthetic turn')
		execute function reject_fixture_turn()
	`);
	t.after(() =>
		db.query(
			"drop trigger reject_fixture_turn on doc_turn; drop function reject_fixture_turn()",
		),
	);
	const request = { ...question(), question: "Roll back this synthetic turn" };
	await ask(live.env)("/turns", 503, request);
	live.expect([]);
	assert.deepEqual(
		(
			await db.query("select id from doc_turn where idempotency_key = $1", [
				request.idempotency_key,
			])
		).rows,
		[],
	);
});
