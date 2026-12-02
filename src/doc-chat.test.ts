import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtempDisposable } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { URL } from "node:url";
import { Hono } from "hono";
import { sql } from "kysely";
import { z } from "zod";
import { prepareDocFileWrite } from "../scripts/doc-file-write.ts";
import { docRoutes } from "./doc.ts";
import {
	captureDocReadEvidence,
	type DocObservation,
} from "./doc-continuity.ts";
import { docLinkOwnerTransaction, withDocLink } from "./doc-link.ts";
import { docLinkPromptBoundary } from "./doc-prompt.ts";
import {
	claimDocWork,
	type DocTurnClaim,
	type DocTurnClaimState,
	finishDocTurn,
	retryDocTurnFresh,
} from "./doc-queue.ts";
import { copyTest, readSchema } from "./test-copy.ts";
import {
	addApprovals,
	answeredProposal,
	askDoc,
	chatPath,
	chatTurn,
	claim,
	client,
	complete,
	connectionString,
	db,
	docEmailValues,
	expire,
	followUp,
	issue,
	mac,
	mailQuote,
	nonPartner,
	opinionMailRead,
	opinionTool,
	other,
	owner,
	poll,
	question,
	queueMailJudgment,
	refusal,
	reply,
	replyEmail,
	sharedDeal,
	sharePreview,
	storeJobDraft,
	type Turn,
	tick,
} from "./test-doc.ts";
import worker from "./worker.ts";

test("chat waits for the reported startup blocker and excludes an isolated legacy poll", async (t) => {
	await addApprovals();
	const credential = await issue(owner);
	await db.query(
		"insert into doc_model_choice (owner_user_id, first_provider) values ($1, 'codex')",
		[owner],
	);
	t.after(() =>
		db.query("delete from doc_model_choice where owner_user_id = $1", [owner]),
	);
	const { conversation_id } = await askDoc();
	const report = (
		readiness: "ready" | "plan_limited" | null,
		details: object = {},
	) =>
		mac.request(
			"/claim",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${credential}`,
					"Doc-Link-Prompt-Boundary": "4",
					"Doc-Link-Backend": "codex",
				},
				body: JSON.stringify({
					providers: [
						{
							provider: "codex",
							readiness,
							mail_readiness: "ready",
							resets_at: null,
							models: [],
							...details,
						},
					],
				}),
			},
			{ DATABASE_WRITER: { connectionString } },
		);
	const reason = "Doc link needs a Mac without managed Codex settings.";
	assert.equal(
		(await report(null, { unavailable_reason: reason })).status,
		204,
	);
	const paused = await chatTurn(conversation_id);
	assert.equal(paused?.waiting_reason, reason);
	assert.equal(paused?.waiting_reason_code, "doc_unavailable");
	assert.equal(paused?.waiting_provider, "codex");
	const resets_at = "2100-01-01T00:05:00+00:00";
	assert.equal((await report("plan_limited", { resets_at })).status, 204);
	const limited = await chatTurn(conversation_id);
	assert.equal(limited?.waiting_provider, "codex");
	assert.equal(limited?.waiting_resets_at, resets_at);

	await db.query(
		"update doc_link_provider set readiness = 'ready', resets_at = null where owner_user_id = $1",
		[owner],
	);
	assert.equal(
		(await poll(credential, "ready", undefined, "codex", "1")).status,
		204,
	);
	assert.equal(
		(await chatTurn(conversation_id))?.waiting_reason,
		"Update Doc on this Mac",
	);
	const fetch = t.mock.method(globalThis, "fetch", async () => reply());
	await tick();
	assert.equal(fetch.mock.callCount(), 1);
	assert.equal((await chatTurn(conversation_id))?.answered_by, "backup");
});

async function approvalFixture(turn: Turn, credential: string) {
	const work = await claim(credential);
	assert.equal(work.turn.id, turn.id);
	assert.equal(
		(await complete(credential, { kind: "started", claim_id: work.claim_id }))
			.status,
		204,
	);
	const scope = {
		id: randomUUID(),
		capability: "file_write",
		target: "/fixture/marker.txt",
		limits: "Write the example marker",
	};
	await db.query(
		`insert into doc_approval_request (id, owner_user_id, turn_id, claim_id, capability, target, limits)
		 values ($1, $2, $3, $4, $5, $6, $7)`,
		[
			scope.id,
			owner,
			turn.id,
			work.claim_id,
			scope.capability,
			scope.target,
			scope.limits,
		],
	);
	return { work, scope, path: `/approvals/${scope.id}/decision` as const };
}

test("the F6 HTTP route accepts a full JSON-escaped preview and rejects larger decoded text", async () => {
	await addApprovals();
	const credential = await issue(owner);
	await askDoc();
	const work = await claim(credential);
	assert.equal(
		(await complete(credential, { claim_id: work.claim_id, kind: "started" }))
			.status,
		204,
	);
	const preview = (text: string) =>
		worker.request(
			"/api/engine/doc/link/file-write",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${credential}`,
					"Doc-Link-Prompt-Boundary": "4",
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					kind: "request",
					claim_id: work.claim_id,
					target: "/fixture/preview.txt",
					binding: {
						file: { kind: "missing", device: "1", inode: "2" },
						byte_count: Buffer.byteLength(text),
						sha256: createHash("sha256").update(text).digest("hex"),
						text,
					},
				}),
			},
			{ DATABASE_WRITER: { connectionString } },
		);
	const text = "\n".repeat(256 * 1024);
	assert.equal((await preview(text)).status, 201);
	assert.equal((await preview(`é${text.slice(1)}`)).status, 400);
});

test("an exact file approval admits only the bound action on the originating live claim", async () => {
	await addApprovals();
	const credential = await issue(owner);
	const foreign = await issue(other);
	const { conversation_id, turn } = await askDoc();
	const work = await claim(credential);
	await using scratch = await mkdtempDisposable(
		join(process.cwd(), ".scratch."),
	);
	const target = join(scratch.path, "doc-marker.txt");
	const gate = prepareDocFileWrite(target, Buffer.from("DOC-TRACE-OK"));
	const request = {
		kind: "request",
		claim_id: work.claim_id,
		...gate.action,
	};
	const file = (body: object, key = credential) =>
		mac.request(
			"/file-write",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${key}`,
					"Doc-Link-Prompt-Boundary": "4",
					"Content-Type": "application/json",
				},
				body: JSON.stringify(body),
			},
			{ DATABASE_WRITER: { connectionString } },
		);
	assert.equal((await file(request)).status, 404);
	assert.equal(
		(await complete(credential, { claim_id: work.claim_id, kind: "started" }))
			.status,
		204,
	);
	assert.equal((await file(request, foreign)).status, 404);
	const { text: _text, ...digestOnly } = request.binding;
	assert.equal((await file({ ...request, binding: digestOnly })).status, 400);
	assert.equal(
		(
			await file({
				...request,
				binding: { ...request.binding, text: "Changed preview" },
			})
		).status,
		400,
	);
	const pending = await file(request);
	assert.equal(pending.status, 201, await pending.clone().text());
	const { id } = await pending.json<{ id: string }>();
	const check = { ...request, kind: "check", id };
	let writes = 0;
	const dispatch = () =>
		gate.dispatch(
			async (action) => (await file({ ...check, ...action })).status === 204,
			(path, contents) => {
				writeFileSync(path, contents, { flag: "wx" });
				writes++;
			},
		);
	assert.equal(await dispatch(), false);
	assert.equal(existsSync(target), false);
	assert.deepEqual((await chatTurn(conversation_id))?.approval, {
		id,
		capability: "file_write",
		target: request.target,
		limits: "Later writes may replace the contents of this exact file.",
		file_write: {
			byte_count: 12,
			sha256: request.binding.sha256,
			text: "DOC-TRACE-OK",
		},
	});
	const grant = `/approvals/${id}/decision` as const;
	const decision = { idempotency_key: randomUUID(), decision: "approve" };
	await client()(grant, 200, decision);
	const changed = prepareDocFileWrite(target, Buffer.from("Changed bytes"));
	assert.equal(
		(
			await file({
				...check,
				...changed.action,
			})
		).status,
		404,
	);
	assert.equal(
		(await file({ ...check, target: "/fixture/other.txt" })).status,
		404,
	);
	assert.equal((await file(check, foreign)).status, 404);
	assert.equal(await dispatch(), true);
	assert.equal(readFileSync(target, "utf8"), "DOC-TRACE-OK");
	assert.equal(await dispatch(), false);
	assert.equal(writes, 1);
	const binary = Buffer.from([0x50, 0x4b, 3, 4, 0, 0xff]);
	const later = prepareDocFileWrite(target, binary);
	assert.equal(later.action.target, gate.action.target);
	assert.equal((await file({ ...check, ...later.action })).status, 404);
	const next = await file({ ...request, ...later.action });
	assert.equal(next.status, 201);
	const { id: nextId } = await next.json<{ id: string }>();
	assert.partialDeepStrictEqual((await chatTurn(conversation_id))?.approval, {
		id: nextId,
		file_write: {
			base64: binary.toString("base64"),
			byte_count: binary.length,
		},
	});
	await client()(`/approvals/${nextId}/decision`, 200, {
		idempotency_key: randomUUID(),
		decision: "deny",
	});
	assert.equal(
		(await file({ ...check, ...later.action, id: nextId })).status,
		404,
	);
	await db.query(
		"update doc_turn set claim_until = clock_timestamp() + interval '10 seconds' where id = $1",
		[turn.id],
	);
	assert.equal((await file(check)).status, 404);
	await db.query(
		"update doc_turn set claim_until = clock_timestamp() + interval '60 seconds' where id = $1",
		[turn.id],
	);
	assert.equal((await file(check)).status, 204);
	await client()(`/turns/${turn.id}/cancel`, 200, {});
	assert.equal((await file(check)).status, 404);
	assert.equal((await file(request)).status, 404);
	await client()(`/grants/${id}/revoke`, 200, {
		idempotency_key: randomUUID(),
	});
	assert.equal((await file(check)).status, 404);
	await expire(turn.id);
	assert.equal((await file(check)).status, 404);
	assert.equal((await client()(grant, 200, decision)).replayed, true);
});

test("Doc grants belong to the deciding partner and can be revoked", async () => {
	await addApprovals();
	const credential = await issue(owner);
	const { turn, conversation_id } = await askDoc();
	const { work, scope, path } = await approvalFixture(turn, credential);
	const send = client();
	const foreign = client("dell");
	const approval = { idempotency_key: randomUUID(), decision: "approve" };
	assert.deepEqual((await chatTurn(conversation_id))?.approval, scope);
	assert.deepEqual((await send("/grants", 200)).grants, []);
	await foreign(path, 404, approval);
	await send(path, 422, { ...approval, target: "/fixture/other.txt" });
	const receipt = await send(path, 200, approval);
	assert.deepEqual(receipt, { result: { id: scope.id, decision: "approve" } });
	assert.deepEqual((await send("/grants", 200)).grants, [scope]);
	assert.deepEqual((await foreign("/grants", 200)).grants, []);
	assert.equal((await chatTurn(conversation_id))?.approval, undefined);
	assert.equal(
		(await send(path, 409, { ...approval, decision: "deny" })).error,
		"key_reuse",
	);
	assert.equal(
		(await send(path, 409, { ...approval, idempotency_key: randomUUID() }))
			.error,
		"doc_approval_decided",
	);

	await expire(turn.id);
	const { turn: retried } = await send("/turns", 202, {
		...question,
		idempotency_key: turn.idempotency_key,
	});
	assert.equal(retried.id, turn.id);
	assert.notEqual((await claim(credential)).claim_id, work.claim_id);
	assert.deepEqual(await send(path, 200, approval), {
		...receipt,
		replayed: true,
	});
	assert.deepEqual((await send("/grants", 200)).grants, [scope]);

	const revokePath = `/grants/${scope.id}/revoke` as const;
	const revoke = { idempotency_key: randomUUID() };
	await foreign(revokePath, 404, revoke);
	assert.deepEqual(await send(revokePath, 200, revoke), {
		result: { id: scope.id },
	});
	assert.deepEqual((await send("/grants", 200)).grants, []);
	assert.deepEqual(await send(path, 200, approval), {
		...receipt,
		replayed: true,
	});
});

test("Denying a Doc action closes its card without a grant", async () => {
	await addApprovals();
	const credential = await issue(owner);
	const { turn, conversation_id } = await askDoc();
	const { path, scope } = await approvalFixture(turn, credential);
	const send = client();
	assert.deepEqual(
		await send(path, 200, { idempotency_key: randomUUID(), decision: "deny" }),
		{
			result: { id: scope.id, decision: "deny" },
		},
	);
	assert.deepEqual((await send("/grants", 200)).grants, []);
	assert.equal((await chatTurn(conversation_id))?.approval, undefined);
});

for (const expiry of [
	"model window",
	"lease",
	"replaced claim",
	"accepted Stop",
] as const) {
	test(`A first approval after ${expiry} saves no decision`, async () => {
		await addApprovals();
		const credential = await issue(owner);
		const { turn, conversation_id } = await askDoc();
		const { path, scope, work } = await approvalFixture(turn, credential);
		const send = client();
		if (expiry === "accepted Stop")
			await send(`/turns/${turn.id}/cancel`, 200, {});
		else if (expiry === "model window")
			await db.query(
				"update doc_turn set claim_until = now() + interval '10 seconds' where id = $1",
				[turn.id],
			);
		else await expire(turn.id);
		if (expiry === "replaced claim") {
			await send("/turns", 202, {
				...question,
				idempotency_key: turn.idempotency_key,
			});
			assert.notEqual((await claim(credential)).claim_id, work.claim_id);
		}
		const key = randomUUID();
		const decision = await send(path, 409, {
			idempotency_key: key,
			decision: "approve",
		});
		assert.equal(decision.error, "doc_approval_expired");
		assert.equal((await chatTurn(conversation_id))?.approval, undefined);
		assert.deepEqual((await send("/grants", 200)).grants, []);
		const { rows } = await db.query(
			`select decision, exists (select from save_receipt where idempotency_key = $2) as receipt
			 from doc_approval_request where id = $1`,
			[scope.id, key],
		);
		assert.deepEqual(rows, [{ decision: null, receipt: false }]);
		if (expiry === "model window")
			assert.equal(
				(
					await complete(credential, {
						kind: "failed",
						claim_id: work.claim_id,
					})
				).status,
				204,
			);
		assert.equal(
			(await chatTurn(conversation_id))?.state,
			expiry === "replaced claim" || expiry === "accepted Stop"
				? "working"
				: "failed",
		);
	});
}

test("A Doc link that cannot isolate chat continues to claim tool-less mail", async () => {
	await addApprovals();
	const credential = await issue(owner);
	const { turn } = await askDoc();
	await queueMailJudgment();
	const response = await poll(credential, "ready", "judgment", "codex", "1");
	assert.equal(response.status, 200);
	assert.equal((await response.json<{ kind: string }>()).kind, "email_summary");
	const { rows } = await db.query("select state from doc_turn where id = $1", [
		turn.id,
	]);
	assert.deepEqual(rows, [{ state: "queued" }]);
});

test("A Doc action grant leaves an exact reply pending and requires separate confirmation", async () => {
	await addApprovals();
	const id = await storeJobDraft(await replyEmail());
	const send = client();
	const { turn } = await send("/turns", 202, {
		...question,
		context: { kind: "reply_draft", id, version: 1 },
	});
	const credential = await issue(owner);
	const { path } = await approvalFixture(turn, credential);
	const draft = `/reply-drafts/${id}` as const;
	const pending = await send(draft, 200);
	await send(path, 200, { idempotency_key: randomUUID(), decision: "approve" });
	assert.deepEqual(await send(draft, 200), pending);
	await send(`/turns/${turn.id}/confirmation`, 409, {
		idempotency_key: randomUUID(),
		edits: {},
	});
	assert.partialDeepStrictEqual(await send(draft, 200), {
		status: "pending",
		version: 1,
	});
});

test("the Doc-stop migration can run twice on saved turns and restores the fresh schema and grants", async (t) => {
	const prior = copyTest();
	await prior.setup();
	t.after(prior.cleanup);
	const catalog = () =>
		prior.db.query<{ name: string; definition: string }>(`
			select attname as name,
				concat_ws(':', format_type(atttypid, atttypmod), attnotnull,
					pg_get_expr(adbin, adrelid), attacl) as definition
			from pg_attribute left join pg_attrdef on adrelid = attrelid and adnum = attnum
			where attrelid = 'doc_turn'::regclass and attnum > 0 and not attisdropped
			union all
			select conname, pg_get_constraintdef(oid) from pg_constraint
			where conrelid = 'doc_turn'::regclass
			union all
			select indexname, indexdef from pg_indexes where schemaname = 'next' and tablename = 'doc_turn'
			union all
			select proname, concat_ws(':', pg_get_functiondef(oid), proacl) from pg_proc
			where oid = 'check_doc_waiting_question()'::regprocedure
			union all
			select tgname, pg_get_triggerdef(oid) from pg_trigger
			where tgrelid = 'doc_turn'::regclass and not tgisinternal
			order by name, definition
		`);
	const fresh = (await catalog()).rows;
	await prior.db.query(`
		revoke update (question, request_hash) on doc_turn from engine;
		drop function vendor_outreach_session(uuid);
		drop trigger check_doc_waiting_question on doc_turn;
		drop function check_doc_waiting_question();
		drop index doc_turn_one_waiting;
		alter table doc_turn
			drop constraint doc_turn_progress,
			drop column cancelled_while_waiting,
			drop constraint doc_turn_claim_state,
			add constraint doc_turn_claim_state check (
				(state = 'working' and claim_id is not null and claim_until is not null
					and answer is null and claim_state is not null and jsonb_typeof(claim_state) = 'object')
				or (state in ('queued', 'failed', 'answered') and claim_id is null and claim_until is null
					and claim_state is null and ((state = 'answered') = (answer is not null)))
			);
	`);
	await prior.db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Partner');
		insert into app_user (id, slug) values ('${owner}', 'joe');
		with chat as (insert into doc_conversation (owner_user_id) values ('${owner}') returning id)
		insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state, answer)
		select id, '${owner}', 1, gen_random_uuid(), 'example', 'Example answered question', 'answered', '{"kind":"answer"}'
		from chat;
		commit;`);
	const savedTurns = () =>
		prior.db.query<{ turn: unknown }>(
			"select to_jsonb(doc_turn) - 'cancelled_while_waiting' as turn from doc_turn",
		);
	const original = (await savedTurns()).rows;
	const migration = await readSchema("add-doc-stop.sql");
	await prior.db.query(migration);
	await prior.db.query(migration);
	assert.deepEqual((await catalog()).rows, fresh);
	assert.deepEqual((await savedTurns()).rows, original);

	// The first Doc-stop version granted question updates but left request_hash read-only.
	await prior.db.query("revoke update (request_hash) on doc_turn from engine");
	await prior.db.query(migration);
	assert.deepEqual((await catalog()).rows, fresh);
	assert.deepEqual((await savedTurns()).rows, original);
});

test("Doc-stop storage keeps one editable waiting turn and clears cancelled claims", async () => {
	const {
		rows: [storage],
	} = await db.query<{ installed: boolean }>(
		"select to_regclass('next.doc_turn_one_waiting') is not null as installed",
	);
	if (!storage?.installed) await db.query(await readSchema("add-doc-stop.sql"));
	const credential = await issue(owner);
	const { conversation_id, turn } = await askDoc();
	const work = await claim(credential);
	const waiting = randomUUID();
	const reserveWaiting = (id: string, position: number) =>
		db.query(
			`insert into doc_turn
				(id, conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state)
			values ($1, $2, $3, $4, $1, 'fixture', 'Check the next record', 'waiting')`,
			[id, conversation_id, owner, position],
		);
	await reserveWaiting(waiting, 2);
	await assert.rejects(reserveWaiting(randomUUID(), 3), {
		code: "23505",
		constraint: "doc_turn_one_waiting",
	});

	const edit = (id: string) =>
		docLinkOwnerTransaction(connectionString, owner, (tx) =>
			sql`update doc_turn set question = 'Check the earlier record' where id = ${id}`.execute(
				tx,
			),
		);
	await edit(waiting);
	await assert.rejects(edit(turn.id), {
		code: "23514",
		constraint: "doc_turn_waiting_question",
	});
	await db.query(
		"update doc_turn set state = 'cancelled', cancelled_while_waiting = true where id = $1",
		[waiting],
	);
	const successor = randomUUID();
	await reserveWaiting(successor, 3);

	const progress = (text: string) =>
		db.query(
			`update doc_turn set claim_state = claim_state || jsonb_build_object(
				'progress', jsonb_build_object('text', $2::text, 'step', 'Looking up records'),
				'cancel_requested', true
			) where claim_id = $1`,
			[work.claim_id, text],
		);
	await progress("x".repeat(8_000));
	await assert.rejects(progress("x".repeat(8_001)), {
		code: "23514",
		constraint: "doc_turn_progress",
	});
	await assert.rejects(
		db.query("update doc_turn set state = 'cancelled' where id = $1", [
			turn.id,
		]),
		{ code: "23514", constraint: "doc_turn_claim_state" },
	);
	await assert.rejects(
		db.query("update doc_turn set state = 'queued' where id = $1", [successor]),
		{ code: "23505", constraint: "doc_turn_one_pending" },
	);

	await db.query("begin");
	try {
		await db.query(
			`update doc_turn set state = 'cancelled', claim_id = null,
				claim_until = null, claim_state = null where id = $1`,
			[turn.id],
		);
		await db.query("update doc_turn set state = 'queued' where id = $1", [
			successor,
		]);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
	await assert.rejects(edit(successor), {
		code: "23514",
		constraint: "doc_turn_waiting_question",
	});
	const { rows } = await db.query(
		`select state, question, claim_id, claim_until, claim_state, answer,
			cancelled_while_waiting, requeued_at is not null as has_fresh_queue_time
		from doc_turn where conversation_id = $1 order by position`,
		[conversation_id],
	);
	const settled = {
		claim_id: null,
		claim_until: null,
		claim_state: null,
		answer: null,
	};
	assert.deepEqual(rows, [
		{
			...settled,
			state: "cancelled",
			question: question.question,
			cancelled_while_waiting: false,
			has_fresh_queue_time: false,
		},
		{
			...settled,
			state: "cancelled",
			question: "Check the earlier record",
			cancelled_while_waiting: true,
			has_fresh_queue_time: false,
		},
		{
			...settled,
			state: "queued",
			question: "Check the next record",
			cancelled_while_waiting: false,
			has_fresh_queue_time: true,
		},
	]);
	const late = { claim_id: work.claim_id, kind: "answered", answer: refusal };
	assert.equal((await complete(await issue(other), late)).status, 404);
	assert.equal((await complete(credential, late)).status, 404);
	const next = await claim(credential);
	assert.equal(next.turn.id, successor);
	assert.notEqual(next.claim_id, work.claim_id);
});

const editPath = (chat: string, turn: string) =>
	`${chatPath(chat)}/turns/${turn}/edit` as const;

const revisedQuestion = () => ({
	question: "What should I review first?",
	idempotency_key: randomUUID(),
});

async function appendAnswered(
	conversation_id: string,
	question: string,
	answer: object = refusal,
) {
	const { turn } = await client()("/turns", 202, {
		conversation_id,
		question,
		idempotency_key: randomUUID(),
	});
	await db.query(
		"update doc_turn set state = 'answered', answer = $2 where id = $1",
		[turn.id, answer],
	);
	return turn;
}

test("historical edit keeps both branches and confirmed saves, and sends only the retained prefix", async () => {
	const target = await sharedDeal();
	const { id, path, conversation_id } = await answeredProposal({
		kind: "note",
		target,
		text: "Example note stays saved",
	});
	const send = client();
	const { result } = await send(path, 200, {
		idempotency_key: randomUUID(),
		edits: {},
	});
	assert.ok(result);
	await db.query("update doc_turn set share_sources = $2 where id = $1", [
		id,
		JSON.stringify([target.ref]),
	]);
	const selected = await appendAnswered(conversation_id, "Original question");
	const later = await appendAnswered(
		conversation_id,
		"Later completed question",
		{
			kind: "answer",
			text: "Proposed later save",
			sources: [],
			proposal: {
				kind: "note",
				text: "Example note on the original branch",
				target,
			},
		},
	);
	const laterReceipt = await send(`/turns/${later.id}/confirmation`, 200, {
		idempotency_key: randomUUID(),
		edits: {},
	});
	const original = await send(chatPath(conversation_id), 200);
	const edit = editPath(conversation_id, selected.id);
	const request = revisedQuestion();
	const branch = await send(edit, 202, request);
	assert.notEqual(branch.conversation_id, conversation_id);
	assert.equal(branch.turn.position, 2);
	assert.equal(branch.turn.question, request.question);
	assert.deepEqual(await send(edit, 202, request), branch);
	assert.equal(
		(await send(edit, 409, { ...request, question: "Different question" }))
			.error,
		"key_reuse",
	);
	assert.deepEqual(await send(chatPath(conversation_id), 200), original);
	const revised = await send(chatPath(branch.conversation_id), 200);
	assert.deepEqual(revised.forked_from, {
		conversation_id,
		turn_id: selected.id,
		revised_turn_id: branch.turn.id,
	});
	assert.deepEqual(
		revised.turns.map((turn) => turn.id),
		[id, branch.turn.id],
	);
	assert.deepEqual(revised.turns[0]?.confirmation, result);
	assert.deepEqual(original.turns.at(-1)?.confirmation, laterReceipt.result);
	for (const [receipt, summary] of [
		[result, "Example note stays saved"],
		[laterReceipt.result, "Example note on the original branch"],
	] as const) {
		assert.ok(receipt && typeof receipt === "object" && "id" in receipt);
		const { rows } = await db.query(
			"select summary from activity where id = $1",
			[receipt.id],
		);
		assert.deepEqual(rows, [{ summary }]);
	}
	const listing = await send("/conversations", 200);
	assert.deepEqual(
		listing.conversations.map(({ id }) => id),
		[branch.conversation_id, conversation_id],
	);

	const credential = await issue(owner);
	const work = await claim(credential);
	assert.equal(work.turn.id, branch.turn.id);
	assert.deepEqual(
		work.history.map(({ question }) => question),
		["Sample"],
	);
	assert.equal(
		(
			await complete(credential, {
				claim_id: work.claim_id,
				kind: "answered",
				answer: refusal,
			})
		).status,
		204,
	);
	const nestedEdit = editPath(branch.conversation_id, id);
	const nestedRequest = revisedQuestion();
	const second = await send(nestedEdit, 202, nestedRequest);
	const nested = await send(chatPath(second.conversation_id), 200);
	assert.deepEqual(
		nested.turns.map((turn) => turn.id),
		[second.turn.id],
	);
	assert.deepEqual(nested.forked_from, {
		conversation_id: branch.conversation_id,
		turn_id: id,
		revised_turn_id: second.turn.id,
	});
	await db.query("update doc_turn set state = 'failed' where id = $1", [
		second.turn.id,
	]);
	const retried = await send(
		editPath(nested.forked_from.conversation_id, nested.forked_from.turn_id),
		202,
		nestedRequest,
	);
	assert.equal(retried.turn.id, second.turn.id);
	assert.equal(retried.turn.state, "queued");

	const dell = client("dell");
	assert.equal(
		(await dell(chatPath(branch.conversation_id), 404)).error,
		"not_found",
	);
	assert.equal(
		(await dell(editPath(branch.conversation_id, id), 404, revisedQuestion()))
			.error,
		"not_found",
	);
	assert.equal((await dell(edit, 404, revisedQuestion())).error, "not_found");
	assert.equal(
		(
			await send(
				editPath(branch.conversation_id, selected.id),
				404,
				revisedQuestion(),
			)
		).error,
		"not_found",
	);
});

test("historical edit reviews working and waiting questions, rejects stale review, and retires both", async () => {
	const target = await sharedDeal();
	const { id, path, conversation_id } = await answeredProposal({
		kind: "note",
		target,
		text: "Example note before retirement",
	});
	const send = client();
	const { result } = await send(path, 200, {
		idempotency_key: randomUUID(),
		edits: {},
	});
	const selected = await appendAnswered(conversation_id, "Original question");
	const past = await appendAnswered(
		conversation_id,
		"Later completed question",
	);
	const { turn } = await send("/turns", 202, {
		conversation_id,
		question: "Still working",
		idempotency_key: randomUUID(),
	});
	const credential = await issue(owner);
	const work = await claim(credential);
	assert.equal(work.turn.id, turn.id);
	const waiting = randomUUID();
	await db.query(
		`insert into doc_turn (id, conversation_id, owner_user_id, position,
			idempotency_key, request_hash, question, state)
		values ($1, $2, $3, $4, $1, 'fixture', 'Waiting for its turn', 'waiting')`,
		[waiting, conversation_id, owner, turn.position + 1],
	);
	const edit = editPath(conversation_id, selected.id);
	const request = revisedQuestion();
	const review = await send(edit, 409, request);
	assert.equal(review.error, "turn_in_progress");
	assert.ok(review.review_token);
	assert.deepEqual(review.pending_turns, [
		{ id: turn.id, state: "working", question: "Still working" },
		{ id: waiting, state: "waiting", question: "Waiting for its turn" },
	]);
	const dell = client("dell");
	assert.equal((await dell(chatPath(conversation_id), 404)).error, "not_found");
	assert.equal(
		(await dell(edit, 404, { ...request, review_token: review.review_token }))
			.error,
		"not_found",
	);

	await db.query(
		"update doc_turn set question = 'Changed waiting question' where id = $1",
		[waiting],
	);
	const stale = await send(edit, 409, {
		...request,
		review_token: review.review_token,
	});
	assert.equal(stale.error, "version_conflict");
	assert.ok(stale.review_token);
	assert.notEqual(stale.review_token, review.review_token);
	assert.deepEqual(stale.pending_turns, [
		{ id: turn.id, state: "working", question: "Still working" },
		{ id: waiting, state: "waiting", question: "Changed waiting question" },
	]);
	assert.equal((await send("/conversations", 200)).conversations.length, 1);
	assert.deepEqual(
		(await send(chatPath(conversation_id), 200)).turns
			.slice(-2)
			.map(({ state }) => state),
		["working", "waiting"],
	);

	const branch = await send(edit, 202, {
		...request,
		review_token: stale.review_token,
	});
	const late = { claim_id: work.claim_id, kind: "answered", answer: refusal };
	assert.equal((await complete(credential, late)).status, 404);
	assert.equal((await claim(credential)).turn.id, branch.turn.id);
	const old = await send(chatPath(conversation_id), 200);
	assert.deepEqual(
		old.turns.map(({ id, state }) => ({ id, state })),
		[
			{ id, state: "answered" },
			{ id: selected.id, state: "answered" },
			{ id: past.id, state: "answered" },
			{ id: turn.id, state: "cancelled" },
		],
	);
	assert.deepEqual(old.turns[0]?.confirmation, result);
	const revised = await send(chatPath(branch.conversation_id), 200);
	assert.deepEqual(
		revised.turns.map((turn) => turn.id),
		[id, branch.turn.id],
	);
	assert.deepEqual(revised.turns[0]?.confirmation, result);
	const { turn: resumed } = await send("/turns", 202, {
		conversation_id,
		question: "Resume this older branch",
		idempotency_key: randomUUID(),
	});
	assert.equal(resumed.position, turn.position + 2);
});

test("historical edit migration is repeatable on populated storage and matches the fresh schema", async () => {
	const send = client();
	const target = await sharedDeal();
	const { id, path, conversation_id } = await answeredProposal({
		kind: "note",
		text: "Example pre-migration note",
		target,
	});
	const { result } = await send(path, 200, {
		idempotency_key: randomUUID(),
		edits: {},
	});
	const original = await send(chatPath(conversation_id), 200);
	const catalog = () =>
		db.query(`
		select attname as name, format_type(atttypid, atttypmod) || ':' || attnotnull as definition
		from pg_attribute
		where attrelid = 'next.doc_conversation'::regclass and attnum > 0 and not attisdropped
		union all
		select conname, pg_get_constraintdef(oid) from pg_constraint
		where conrelid = 'next.doc_conversation'::regclass
		union all
		select indexname, indexdef from pg_indexes where schemaname = 'next' and tablename = 'doc_conversation'
		order by name, definition
	`);
	const fresh = await catalog();
	await db.query(`alter table doc_conversation
		drop column forked_from_turn_id, drop column forked_from_conversation_id`);
	const migration = await readSchema("add-doc-chat-branches.sql");
	await db.query(migration);
	await db.query(migration);
	assert.deepEqual((await catalog()).rows, fresh.rows);
	assert.deepEqual(await send(chatPath(conversation_id), 200), original);
	assert.deepEqual(original.turns[0]?.confirmation, result);
	const { conversation_id: otherChat, turn: otherTurn } = await askDoc("dell");
	const insertFork = (chat: string, turn: string) =>
		db.query(
			`insert into doc_conversation (owner_user_id, forked_from_conversation_id, forked_from_turn_id)
		values ($1, $2, $3)`,
			[owner, chat, turn],
		);
	await assert.rejects(insertFork(otherChat, id), {
		code: "23503",
		constraint: "doc_conversation_forked_from_chat",
	});
	await assert.rejects(insertFork(conversation_id, otherTurn.id), {
		code: "23503",
		constraint: "doc_conversation_forked_from_turn",
	});
	const { conversation_id: branch, turn } = await send(
		editPath(conversation_id, id),
		202,
		revisedQuestion(),
	);
	assert.deepEqual((await send(chatPath(branch), 200)).forked_from, {
		conversation_id,
		turn_id: id,
		revised_turn_id: turn.id,
	});
});

test("Doc share storage binds the chat owner and recipient and closes access on revoke", async () => {
	const {
		rows: [storage],
	} = await db.query<{ installed: boolean }>(
		"select to_regclass('next.doc_chat_share') is not null as installed",
	);
	if (!storage?.installed)
		await db.query(await readSchema("add-doc-shared-chats.sql"));
	const question = "Use the private mail details I mentioned earlier.";
	const origin = await client()("/turns", 202, {
		question,
		idempotency_key: randomUUID(),
	});
	const share = randomUUID();
	const path = `/conversations/${origin.conversation_id}` as const;
	const insertShare = (id: string, actor: string, from: string, to: string) =>
		docLinkOwnerTransaction(connectionString, actor, (tx) =>
			sql`insert into doc_chat_share (id, conversation_id, owner_user_id, recipient_user_id)
				values (${id}, ${origin.conversation_id}, ${from}, ${to})`.execute(tx),
		);
	await assert.rejects(insertShare(randomUUID(), other, owner, other), {
		code: "42501",
	});
	await assert.rejects(insertShare(randomUUID(), other, other, owner), {
		code: "23503",
		constraint: "doc_chat_share_owner_chat",
	});
	await assert.rejects(insertShare(randomUUID(), owner, owner, nonPartner), {
		code: "23503",
		constraint: "doc_chat_share_recipient",
	});
	await assert.rejects(insertShare(randomUUID(), owner, owner, owner), {
		code: "23514",
	});
	await insertShare(share, owner, owner, other);

	const view = (actor: string) =>
		docLinkOwnerTransaction(connectionString, actor, async (tx) => {
			const { rows } = await sql<{ id: string; revoked: boolean }>`
				select id, revoked_at is not null as revoked from doc_chat_share where id = ${share}
			`.execute(tx);
			return rows;
		});
	const revoke = (actor: string) =>
		docLinkOwnerTransaction(connectionString, actor, async (tx) => {
			const { rows } =
				await sql`update doc_chat_share set revoked_at = clock_timestamp()
				where id = ${share} returning id`.execute(tx);
			return rows;
		});
	assert.deepEqual(await view(owner), [{ id: share, revoked: false }]);
	assert.deepEqual(await view(other), [{ id: share, revoked: false }]);
	assert.deepEqual(await view(nonPartner), []);
	await assert.rejects(
		docLinkOwnerTransaction(connectionString, other, (tx) =>
			sql`select approved_history from doc_chat_share where id = ${share}`.execute(
				tx,
			),
		),
		{ code: "42501" },
	);
	await client("dell")(path, 404);
	assert.deepEqual(await revoke(other), []);
	assert.deepEqual(await revoke(owner), [{ id: share }]);
	assert.deepEqual(await revoke(owner), []);
	assert.deepEqual(await view(other), []);
	assert.deepEqual(await view(owner), [{ id: share, revoked: true }]);
	await client("dell")(path, 404);
	const original = await client()(path, 200);
	assert.equal(original.turns[0]?.id, origin.turn.id);
});

const shareCreate = (chat: string) => `${chatPath(chat)}/shares` as const;
const sharePath = (id: string) => `/shares/${id}` as const;

async function shareFixture(name: string) {
	const deal = {
		...(await sharedDeal(name)),
		label: "Example Deal",
	};
	const mail = await replyEmail();
	const email = {
		ref: { kind: "email", id: mail },
		label: "Example mail",
		href: "/inbox/card/example",
	};
	const send = client();
	const recipient = client("dell");
	const first = await send("/turns", 202, {
		question: "Review the deal",
		idempotency_key: randomUUID(),
	});
	const chat = first.conversation_id;
	const finish = (id: string, answer: object, evidence: object[]) =>
		db
			.query(
				`update doc_turn set state = 'working', claim_id = gen_random_uuid(),
			claim_until = now() + interval '1 minute',
			claim_state = jsonb_build_object('reads', $2::int, 'sources', $3::jsonb)
			where id = $1`,
				[
					id,
					evidence.length,
					Object.fromEntries(evidence.map((source, i) => [i, source])),
				],
			)
			.then(() =>
				db.query(
					`update doc_turn set state = 'answered', claim_id = null, claim_until = null,
			claim_state = null, answer = $2 where id = $1`,
					[id, answer],
				),
			);
	const dealAnswer = {
		kind: "answer",
		text: "The example deal is ready.",
		sources: [deal],
		proposal: { kind: "note", target: deal, text: "Example note" },
	};
	await finish(first.turn.id, dealAnswer, [deal]);
	const receiptKey = randomUUID();
	await send(`/turns/${first.turn.id}/confirmation`, 200, {
		idempotency_key: receiptKey,
		edits: {},
	});
	const { turn: second } = await send("/turns", 202, {
		conversation_id: chat,
		question: "What did the email say?",
		idempotency_key: randomUUID(),
		context: { kind: "email", workflow: "email_reply", id: mail },
	});
	const mailText =
		"A private example detail embedded in ordinary answer prose.";
	await finish(
		second.id,
		{
			kind: "answer",
			text: mailText,
			sources: [email],
			proposal: null,
		},
		[email],
	);
	const { turn: third } = await send("/turns", 202, {
		conversation_id: chat,
		question: "Review that deal and today's mail",
		idempotency_key: randomUUID(),
	});
	await finish(
		third.id,
		{
			kind: "answer",
			text: mailText,
			sources: [deal],
			proposal: null,
		},
		[deal, email],
	);

	const preview = () =>
		send(sharePreview(chat), 200, { recipient_user_id: other });
	const create = async () => {
		const { review_token } = await preview();
		return send(shareCreate(chat), 201, {
			recipient_user_id: other,
			review_token,
		});
	};
	const receipts = async () =>
		(
			await db.query("select * from save_receipt where idempotency_key = $1", [
				receiptKey,
			])
		).rows;
	return {
		send,
		recipient,
		chat,
		deal,
		mail,
		first: first.turn,
		second,
		third,
		mailText,
		preview,
		create,
		receipts,
	};
}

test("Doc share preview withholds whole private turns and strips actions from the approved copy", async () => {
	const {
		send,
		recipient,
		chat,
		first,
		second,
		third,
		mailText,
		preview,
		create,
	} = await shareFixture("Example Preview Deal");
	const view = await preview();
	await recipient(sharePreview(chat), 404, { recipient_user_id: owner });
	assert.deepEqual(
		view.turns.map(({ id }) => id),
		[first.id],
	);
	assert.equal(view.withheld_turn_count, 2);
	for (const hidden of [
		second.question,
		third.question,
		mailText,
		"Example note",
	])
		assert.ok(!JSON.stringify(view).includes(hidden));
	assert.deepEqual(view.turns[0]?.answer, {
		kind: "answer",
		text: "The example deal is ready.",
		sources: view.turns[0]?.answer.sources,
		proposal: null,
	});
	const { share_id } = await create();
	const active = await recipient(sharePath(share_id), 200);
	assert.deepEqual(active.turns, view.turns);
	assert.equal(
		Object.hasOwn(active.turns[0] ?? {}, "has_question_files"),
		false,
	);
	const outgoing = await send(shareCreate(chat), 200);
	assert.deepEqual(outgoing.recipients, [{ id: other, name: "Example Two" }]);
	assert.deepEqual(
		outgoing.shares.map((share) => share.share_id),
		[share_id],
	);
	const incoming = await recipient("/shares", 200);
	assert.deepEqual(
		incoming.shares.map((share) => share.share_id),
		[share_id],
	);
	assert.equal(active.read_only, true);
	await recipient(chatPath(chat), 404);
	await client("former_partner")(sharePath(share_id), 404);
	await recipient(`/turns/${first.id}/confirmation`, 404, {
		idempotency_key: randomUUID(),
		edits: {},
	});
	await send(shareCreate(chat), 409, {
		recipient_user_id: other,
		review_token: "0".repeat(64),
	});
});

test("Doc proposes a reply without revealing the existing draft ID", async () => {
	const mail = await replyEmail();
	const draft = await storeJobDraft(mail);
	const credential = await issue(owner);
	await client()("/turns", 202, {
		question: "Write a reply to this email.",
		idempotency_key: randomUUID(),
		context: { kind: "email", workflow: "email_reply", id: mail },
	});
	const { claim_id } = await claim(credential);
	const message = await opinionMailRead(credential, claim_id, mail);
	assert.ok(message);
	const proposed = await opinionTool(credential, claim_id, "propose_save", {
		kind: "reply_draft",
		source: message.source,
		subject: "Re: Example email",
		body: "Thanks for the update.",
	});
	assert.ok(!proposed.isError, JSON.stringify(proposed));
	assert.ok(!JSON.stringify(proposed).includes(draft));
});

for (const review of ["suggestion", "reply draft"] as const) {
	test(`Doc shares the email but withholds the owner's private ${review} priority`, async () => {
		const mail = await replyEmail();
		const suggestion =
			review === "suggestion"
				? "Ask for the example revised floor plan"
				: "Review reply draft";
		await db.query(
			`with stamp as (select set_config('engine.job', 'old_system', true))
			insert into email_mailbox select $1::uuid, $2::uuid from stamp`,
			[mail, other],
		);
		let reviewId: string;
		let reviewKind: "reply_draft" | "suggestion";
		if (review === "reply draft") {
			reviewKind = "reply_draft";
			reviewId = await storeJobDraft(mail);
		} else {
			reviewKind = "suggestion";
			const { ref } = await sharedDeal();
			const {
				rows: [proposal],
			} = await db.query<{ id: string }>(
				`with stamp as (select set_config('engine.job', 'old_system', true))
				insert into proposal (kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, owner_party_id, due_on)
				select 'next_step', $1, 'email', 'Example evidence', 'old_system', $2, $3, $4, '2026-01-01' from stamp
				returning id`,
				[mail, ref.id, suggestion, owner],
			);
			assert.ok(proposal);
			reviewId = proposal.id;
		}
		const reviewHref = `/inbox/card/${encodeURIComponent(`${reviewKind}:${reviewId}`)}`;

		const send = client();
		const recipient = client("dell");
		const credential = await issue(owner);
		const first = await send("/turns", 202, {
			question: "What does the example email say?",
			idempotency_key: randomUUID(),
		});
		const chat = first.conversation_id;
		const ordinary = await claim(credential);
		assert.equal(ordinary.turn.id, first.turn.id);
		const exactMail = await opinionMailRead(
			credential,
			ordinary.claim_id,
			mail,
		);
		assert.ok(exactMail);
		assert.ok(
			!JSON.stringify(exactMail).includes(reviewId),
			"The ordinary mail read exposed the private review ID",
		);
		const validated = await opinionTool(
			credential,
			ordinary.claim_id,
			"validate_answer",
			{
				kind: "answer",
				text: mailQuote,
				sources: [exactMail.source],
			},
		);
		assert.ok(!validated.isError, JSON.stringify(validated));
		assert.ok(!JSON.stringify(validated).includes(reviewId));
		const finish = async (claim_id: string, text: string, source: string) =>
			assert.equal(
				(
					await complete(credential, {
						claim_id,
						kind: "answered",
						answer: { kind: "answer", text, sources: [source] },
					})
				).status,
				204,
			);
		await finish(ordinary.claim_id, mailQuote, exactMail.source);
		const original = await send(chatPath(chat), 200);
		assert.partialDeepStrictEqual(original.turns[0]?.answer, {
			sources: [{ ref: { kind: "email", id: mail }, href: reviewHref }],
		});

		const privateQuestion = "What is pending in my review for that message?";
		const { turn } = await send("/turns", 202, {
			conversation_id: chat,
			question: privateQuestion,
			idempotency_key: randomUUID(),
		});
		const priority = await claim(credential);
		assert.equal(priority.turn.id, turn.id);
		assert.ok(!JSON.stringify(priority.history).includes(reviewId));
		const result = await opinionTool(
			credential,
			priority.claim_id,
			"mail_priorities",
			{},
		);
		assert.ok(!result.isError, JSON.stringify(result));
		const facts = JSON.parse(result.content[0]?.text ?? "null") as {
			ref: { id: string };
			suggestion: string;
		}[];
		assert.equal(
			facts.find(({ ref }) => ref.id === mail)?.suggestion,
			suggestion,
		);
		const citedMail = await opinionMailRead(
			credential,
			priority.claim_id,
			mail,
		);
		assert.ok(citedMail);
		await finish(priority.claim_id, suggestion, citedMail.source);

		const preview = await send(sharePreview(chat), 200, {
			recipient_user_id: other,
		});
		const { share_id } = await send(shareCreate(chat), 201, {
			recipient_user_id: other,
			review_token: preview.review_token,
		});
		const shared = await recipient(sharePath(share_id), 200);
		for (const view of [preview, shared]) {
			assert.deepEqual(
				view.turns.map(({ id }) => id),
				[first.turn.id],
			);
			assert.equal(view.withheld_turn_count, 1);
			assert.equal(view.turns[0]?.answer.text, mailQuote);
			assert.partialDeepStrictEqual(view.turns[0]?.answer.sources, [
				{ ref: { kind: "email", id: mail }, href: "" },
			]);
			assert.ok(!JSON.stringify(view).includes(suggestion));
			assert.ok(!JSON.stringify(view).includes(privateQuestion));
		}
	});
}

test("Doc active share drops newly inaccessible turns and rejects stale continuation", async () => {
	const { recipient, mail, first, second, third, mailText, create } =
		await shareFixture("Example Live Share Deal");
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into email_mailbox select $1::uuid, $2::uuid from stamp`,
		[mail, other],
	);
	const { share_id } = await create();
	const path = sharePath(share_id);
	const viewed = await recipient(path, 200);
	assert.deepEqual(
		viewed.turns.map(({ id }) => id),
		[first.id, second.id, third.id],
	);
	assert.ok(JSON.stringify(viewed).includes(mailText));
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		delete from email_mailbox using stamp where activity_id = $1 and user_id = $2`,
		[mail, other],
	);
	await recipient(`${path}/continue`, 409, {
		review_token: viewed.review_token,
	});
	const fresh = await recipient(path, 200);
	assert.deepEqual(
		fresh.turns.map(({ id }) => id),
		[first.id],
	);
	assert.ok(!JSON.stringify(fresh).includes(mailText));
	assert.ok(!JSON.stringify(fresh).includes(mail));
});

test("Doc independent continuation preserves approved history and leaves original and receipts untouched on revoke", async () => {
	const { send, recipient, chat, deal, first, create, receipts } =
		await shareFixture("Example Continuation Deal");
	const original = await send(chatPath(chat), 200);
	const originalReceipts = await receipts();
	assert.equal(originalReceipts.length, 1);
	const { share_id } = await create();
	const path = sharePath(share_id);
	const { review_token } = await recipient(path, 200);
	await recipient(`${path}/continue`, 422, {
		review_token,
		attachments: [randomUUID()],
	});
	const { conversation_id } = await recipient(`${path}/continue`, 201, {
		review_token,
	});
	assert.notEqual(conversation_id, chat);
	const copied = await recipient(chatPath(conversation_id), 200);
	assert.equal(copied.forked_from, null);
	assert.equal(copied.turns.length, 1);
	assert.notEqual(copied.turns[0]?.id, first.id);
	assert.equal(copied.turns[0]?.question, first.question);
	assert.equal(copied.turns[0]?.confirmation, null);
	await send(chatPath(conversation_id), 404);
	const credential = await issue(other);
	const { turn } = await recipient("/turns", 202, {
		conversation_id,
		question: "What changed on the example deal?",
		idempotency_key: randomUUID(),
	});
	const claimed = await claim(credential);
	assert.equal(claimed.turn.id, turn.id);
	assert.deepEqual(claimed.history, [
		{
			question: first.question,
			answer: copied.turns[0]?.answer,
		},
	]);
	const ownAnswer = {
		kind: "answer",
		text: "An independent example note.",
		sources: [deal],
		proposal: { kind: "note", target: deal, text: "Independent note" },
	};
	await db.query(
		`update doc_turn set state = 'answered', claim_id = null, claim_until = null,
		claim_state = null, answer = $2 where id = $1`,
		[turn.id, ownAnswer],
	);
	const ownKey = randomUUID();
	const ownSave = await recipient(`/turns/${turn.id}/confirmation`, 200, {
		idempotency_key: ownKey,
		edits: {},
	});
	const beforeRevoke = await recipient(chatPath(conversation_id), 200);
	assert.deepEqual(beforeRevoke.turns[1]?.confirmation, ownSave.result);
	await recipient(`${path}/revoke`, 404, {});
	const revoked = await send(`${path}/revoke`, 200, {});
	assert.deepEqual(await send(`${path}/revoke`, 200, {}), revoked);
	assert.deepEqual((await recipient("/shares", 200)).shares, []);
	assert.deepEqual((await send(shareCreate(chat), 200)).shares, []);
	await recipient(path, 404);
	await recipient(`${path}/continue`, 404, { review_token });
	assert.deepEqual(
		await recipient(chatPath(conversation_id), 200),
		beforeRevoke,
	);
	assert.deepEqual(await send(chatPath(chat), 200), original);
	assert.deepEqual(await receipts(), originalReceipts);
});

test("Doc-stop retries the edited waiting question with the same key and context", async () => {
	const send = client();
	const credential = await issue(owner);
	const first = await askDoc();
	const ask = {
		...followUp(first.conversation_id),
		context: { kind: "deal", id: randomUUID() },
	};
	const { turn } = await send("/turns", 202, ask);
	assert.equal(turn.state, "waiting");
	const changed = { question: "Check the earlier record." };
	await send(`/turns/${turn.id}/question`, 200, changed);
	await send(`/turns/${first.turn.id}/cancel`, 200, {});
	const work = await claim(credential);
	assert.partialDeepStrictEqual(work.turn, { id: turn.id, ...changed });
	assert.equal(
		(await complete(credential, { claim_id: work.claim_id, kind: "failed" }))
			.status,
		204,
	);
	const retry = { ...ask, ...changed };
	const requeued = (await send("/turns", 202, retry)).turn;
	assert.partialDeepStrictEqual(requeued, {
		id: turn.id,
		idempotency_key: ask.idempotency_key,
		question: changed.question,
		context: ask.context,
		state: "queued",
	});
	for (const different of [
		ask,
		{ ...retry, question: "Check another record." },
		{ ...retry, context: { kind: "deal", id: randomUUID() } },
	])
		assert.equal((await send("/turns", 409, different)).error, "key_reuse");
});

for (const mode of ["sent", "edited"] as const) {
	test(`Doc-stop answers a waiting preference without claiming a model slot (${mode})`, async () => {
		const send = client();
		const credential = await issue(owner);
		const preference = "Remember Detailed as my draft length";
		const idle = await send("/turns", 200, {
			idempotency_key: randomUUID(),
			question: preference,
		});
		assert.partialDeepStrictEqual(idle.turn.answer, {
			proposal: { kind: "preference", key: "draft_length", value: "detailed" },
		});
		const first = await askDoc();
		const ask = followUp(first.conversation_id);
		const { turn } = await send("/turns", 202, {
			...ask,
			question: mode === "sent" ? preference : ask.question,
		});
		assert.equal(turn.state, "waiting");
		if (mode === "sent") {
			await send(`/turns/${first.turn.id}/cancel`, 200, {});
		} else {
			await send(`/turns/${turn.id}/question`, 200, { question: preference });
			const work = await claim(credential);
			assert.equal(work.turn.id, first.turn.id);
			const result = {
				claim_id: work.claim_id,
				kind: "answered",
				answer: refusal,
			};
			assert.equal((await complete(credential, result)).status, 204);
		}
		const { turns } = await send(
			`/conversations/${first.conversation_id}`,
			200,
		);
		assert.partialDeepStrictEqual(turns[1], {
			id: turn.id,
			question: preference,
			state: "answered",
			answer: idle.turn.answer,
			answered_by: null,
		});
		assert.equal((await poll(credential)).status, 204);
	});
}

test("Doc-stop queues one editable question and removes it from reloads", async () => {
	const send = client();
	const foreign = client("dell");
	const first = await askDoc();
	const chat = `/conversations/${first.conversation_id}` as const;
	const ask = followUp(first.conversation_id);
	const replies = await Promise.all([
		send("/turns", [202, 409], ask),
		send("/turns", [202, 409], followUp(first.conversation_id)),
	]);
	assert.equal(
		replies.filter(({ error }) => error === "turn_waiting").length,
		1,
	);
	assert.deepEqual(
		replies.find(({ error }) => error),
		{ error: "turn_waiting" },
	);
	const waiting = replies.find(({ turn }) => turn)?.turn;
	assert.ok(waiting);
	assert.equal(waiting.state, "waiting");
	assert.equal(waiting.progress, null);
	const edit = `/turns/${waiting.id}/question` as const;
	const remove = `/turns/${waiting.id}/cancel` as const;
	const changed = { question: "Check the earlier record." };
	await foreign(edit, 404, changed);
	await foreign(remove, 404, {});
	assert.deepEqual((await send(chat, 200)).turns, [first.turn, waiting]);
	assert.equal(
		(await send(edit, 200, changed)).turn.question,
		changed.question,
	);
	const removed = (await send(remove, 200, {})).turn;
	assert.equal(removed.state, "cancelled");
	assert.deepEqual((await send(remove, 200, {})).turn, removed);
	assert.deepEqual((await send(chat, 200)).turns, [first.turn]);
	assert.equal(
		(await send("/turns", 202, followUp(first.conversation_id))).turn.state,
		"waiting",
	);
});

for (const outcome of [
	"answered",
	"failed",
	"queued Stop",
	"working Stop",
	"expired Stop",
] as const) {
	test(`Doc-stop promotes a successor after ${outcome}`, async () => {
		const send = client();
		const foreign = client("dell");
		const credential = await issue(owner);
		const first = await askDoc();
		const chat = `/conversations/${first.conversation_id}` as const;
		const cancel = `/turns/${first.turn.id}/cancel` as const;
		const work =
			outcome === "queued Stop" ? undefined : await claim(credential);
		const waiting = (await send("/turns", 202, followUp(first.conversation_id)))
			.turn;
		assert.equal(waiting.state, "waiting");
		await db.query(
			"update doc_turn set created_at = '2000-01-01' where id = $1",
			[waiting.id],
		);
		await foreign(cancel, 404, {});
		const prior = (await send(chat, 200)).turns[0];
		assert.equal(prior?.state, work ? "working" : "queued");
		const lateAnswer = {
			claim_id: work?.claim_id,
			kind: "answered",
			answer: refusal,
		};
		if (outcome === "answered" || outcome === "failed") {
			const partial = await mac.request(
				"/progress",
				{
					method: "POST",
					headers: { Authorization: `Bearer ${credential}` },
					body: JSON.stringify({
						claim_id: work?.claim_id,
						text: "Still checking.",
					}),
				},
				{ DATABASE_WRITER: { connectionString } },
			);
			assert.equal(partial.status, 200);
			assert.deepEqual((await send(chat, 200)).turns[0]?.progress, {
				text: "Still checking.",
				step: null,
			});
			assert.equal(
				(
					await complete(
						credential,
						outcome === "answered"
							? lateAnswer
							: { claim_id: work?.claim_id, kind: outcome },
					)
				).status,
				204,
			);
			assert.deepEqual(await send(cancel, 409, {}), { error: "turn_finished" });
			const settled = (await send(chat, 200)).turns[0];
			assert.equal(settled?.state, outcome);
			assert.equal(settled.progress, null);
			assert.deepEqual(settled.answer, outcome === "answered" ? refusal : null);
		} else if (outcome === "queued Stop") {
			assert.equal((await send(cancel, 200, {})).turn.state, "cancelled");
		} else {
			const accepted = (await send(cancel, 200, {})).turn;
			assert.equal(accepted.state, "working");
			assert.deepEqual((await send(cancel, 200, {})).turn, accepted);
			assert.equal((await complete(credential, lateAnswer)).status, 404);
			const proposal = await mac.request(
				"/mcp",
				{
					method: "POST",
					headers: {
						Authorization: `Bearer ${credential}`,
						"Doc-Claim-Id": work?.claim_id ?? "",
						"Content-Type": "application/json",
						Accept: "application/json, text/event-stream",
					},
					body: JSON.stringify({
						jsonrpc: "2.0",
						id: 1,
						method: "tools/call",
						params: {
							name: "propose_save",
							arguments: { kind: "note", text: "Late note" },
						},
					}),
				},
				{
					DATABASE_WRITER: { connectionString },
					DATABASE: { connectionString },
				},
			);
			assert.equal(proposal.status, 404);
			assert.equal((await send(chat, 200)).turns[1]?.state, "waiting");
			const ack = { claim_id: work?.claim_id, kind: "cancelled" };
			if (outcome === "expired Stop") {
				await expire(first.turn.id);
				assert.equal((await complete(credential, ack)).status, 404);
				await send(chat, 200);
			} else {
				assert.equal((await complete(credential, ack)).status, 204);
				assert.equal((await complete(credential, ack)).status, 404);
			}
		}

		if (outcome.endsWith("Stop")) {
			const stopped = (await send(chat, 200)).turns[0];
			assert.equal(stopped?.state, "cancelled");
			assert.equal(stopped.answer, null);
			assert.equal(stopped.progress, null);
			assert.deepEqual((await send(cancel, 200, {})).turn, stopped);
		}
		assert.deepEqual(
			(
				await db.query(
					`select old.state, old.claim_id, old.claim_until, old.claim_state,
				next.state as successor, next.requeued_at > (next.created_at + interval '1 day') as fresh
			from doc_turn old cross join doc_turn next where old.id = $1 and next.id = $2`,
					[first.turn.id, waiting.id],
				)
			).rows,
			[
				{
					state: outcome.endsWith("Stop") ? "cancelled" : outcome,
					claim_id: null,
					claim_until: null,
					claim_state: null,
					successor: "queued",
					fresh: true,
				},
			],
		);
		assert.deepEqual(
			await send(`/turns/${waiting.id}/question`, 409, {
				question: "Too late.",
			}),
			{
				error: "turn_started",
			},
		);
		const successor = await claim(credential);
		assert.equal(successor.turn.id, waiting.id);
		assert.equal(successor.turn.question, waiting.question);
		if (work)
			assert.equal((await complete(credential, lateAnswer)).status, 404);
	});
}

test("question attachments reach only the live answering Mac through HTTP and MCP", async () => {
	const binding = { connectionString };
	const files = new Map<string, Uint8Array>();
	const reads: string[] = [];
	const env = {
		DATABASE: binding,
		DATABASE_WRITER: binding,
		DEAL_DOCUMENTS: {
			put: async (key: string, bytes: Uint8Array) => {
				files.set(key, bytes);
				return {};
			},
			get: async (key: string) => {
				reads.push(key);
				const bytes = files.get(key);
				return bytes ? { body: new Response(Buffer.from(bytes)).body } : null;
			},
		},
	};
	const api = docRoutes();
	const app = new Hono<typeof api extends Hono<infer Env> ? Env : never>();
	app.use("*", async (c, next) => {
		c.set("partner", { slug: "joe", display: "Example Partner" });
		await next();
	});
	app.route("/", api);
	const pdf = readFileSync(
		new URL("./fixtures/doc-question.pdf", import.meta.url),
	);
	const photo = readFileSync(
		new URL("./fixtures/doc-question.png", import.meta.url),
	);
	const key = randomUUID();
	const form = (type = "application/pdf", bytes = pdf) => {
		const body = new FormData();
		body.set("ask", JSON.stringify({ ...question, idempotency_key: key }));
		body.append("files", new Blob([bytes], { type }), "question.pdf");
		body.append(
			"files",
			new Blob([photo], { type: "image/png" }),
			"question.png",
		);
		return body;
	};
	const upload = (body: FormData) =>
		app.request("/turns", { method: "POST", body }, env);
	const sent = await upload(form());
	assert.equal(sent.status, 202, await sent.clone().text());
	const { turn, conversation_id } = await sent.json<{
		turn: Turn;
		conversation_id: string;
	}>();
	assert.equal(turn.has_question_files, true);
	const chat = chatPath(conversation_id);
	const reloaded = await client()(chat, 200);
	assert.equal(reloaded.turns[0]?.has_question_files, true);
	await client("dell")(chat, 404);
	assert.equal(files.size, 2);
	assert.equal((await upload(form())).status, 202);
	assert.equal(files.size, 2);
	const changed = form(
		"application/pdf",
		Buffer.concat([pdf, Buffer.from(" changed")]),
	);
	assert.equal((await upload(changed)).status, 409);
	assert.equal((await upload(form("application/pdf", photo))).status, 422);
	assert.equal((await upload(form("text/plain"))).status, 422);
	assert.equal(
		(await upload(form("application/pdf", Buffer.alloc(6 * 1024 * 1024))))
			.status,
		413,
	);
	assert.deepEqual((await db.query("select id from document")).rows, []);

	await docLinkOwnerTransaction(connectionString, owner, async (tx) => {
		assert.equal(await claimDocWork(tx, owner, "backup"), null);
	});
	const credential = await issue(owner);
	const foreign = await issue(other);
	assert.equal(
		(await poll(credential, "ready", undefined, undefined, true, false)).status,
		204,
	);
	const claimed = await continuityClaim(credential);
	assert.equal(claimed.mode, "fresh");
	if (claimed.mode !== "fresh") assert.fail("Expected an isolated file claim");
	assert.equal(claimed.ephemeral, true);
	assert.equal("native_session_id" in claimed, false);
	assert.equal(claimed.turn.id, turn.id);
	const attachments = z
		.array(
			z.object({
				id: z.uuid(),
				name: z.string(),
				content_type: z.string(),
				bytes: z.number(),
			}),
		)
		.length(2)
		.parse(Reflect.get(claimed.turn, "attachments"));
	const file = attachments.find(
		(entry) => entry.content_type === "application/pdf",
	);
	const image = attachments.find((entry) => entry.content_type === "image/png");
	assert.ok(file && image);
	assert.equal(file.name, "question.pdf");
	assert.equal(file.bytes, pdf.length);
	const root = "/api/engine/doc";
	const headers = (token = credential, id = claimed.claim_id) => ({
		Authorization: `Bearer ${token}`,
		"Doc-Claim-Id": id,
	});
	const fetchBytes = (id: string, proof: Record<string, string>) =>
		worker.request(`${root}/link/attachments/${id}`, { headers: proof }, env);
	const tool = (id: string, proof = headers()) =>
		worker.request(
			`${root}/mcp`,
			{
				method: "POST",
				headers: {
					...proof,
					"Content-Type": "application/json",
					Accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: { name: "read_attachment", arguments: { attachment_id: id } },
				}),
			},
			env,
		);

	assert.equal((await fetchBytes(file.id, {})).status, 401);
	assert.equal((await fetchBytes(file.id, headers())).status, 404);
	assert.equal(
		(
			await complete(credential, {
				kind: "started",
				claim_id: claimed.claim_id,
			})
		).status,
		204,
	);
	assert.equal((await fetchBytes(file.id, headers(foreign))).status, 404);
	assert.equal(
		(await fetchBytes(file.id, headers(credential, randomUUID()))).status,
		404,
	);
	assert.equal((await tool(file.id, headers(foreign))).status, 404);
	assert.deepEqual(reads, []);
	const bytes = await fetchBytes(file.id, headers());
	assert.equal(bytes.status, 200);
	assert.equal(bytes.headers.get("Cache-Control"), "no-store");
	assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), pdf);
	const pdfTool = await tool(file.id);
	assert.equal(pdfTool.status, 200);
	assert.partialDeepStrictEqual(await pdfTool.json<object>(), {
		result: {
			content: [
				{
					type: "resource",
					resource: {
						mimeType: "application/pdf",
						blob: pdf.toString("base64"),
					},
				},
			],
		},
	});
	assert.partialDeepStrictEqual(await (await tool(image.id)).json<object>(), {
		result: {
			content: [
				{
					type: "image",
					mimeType: "image/png",
					data: photo.toString("base64"),
				},
			],
		},
	});
	await db.query(
		"update doc_turn_attachment set expires_at = '-infinity' where id = $1",
		[image.id],
	);
	assert.equal((await fetchBytes(image.id, headers())).status, 404);
	assert.equal(
		(
			await complete(credential, {
				kind: "answered",
				provider: "claude",
				claim_id: claimed.claim_id,
				answer: refusal,
			})
		).status,
		204,
	);
	assert.equal((await fetchBytes(file.id, headers())).status, 404);
	assert.equal((await tool(file.id)).status, 404);

	const plain = await client()("/turns", 202, {
		...question,
		idempotency_key: randomUUID(),
		conversation_id,
	});
	assert.equal(plain.turn.has_question_files, false);
	const history = await client()(chat, 200);
	assert.deepEqual(
		history.turns.map((turn) => turn.has_question_files),
		[true, false],
	);
	assert.deepEqual(await nativeRows(conversation_id), []);
	const later = await continuityClaim(credential);
	assert.equal(later.working_state, null);
	assert.equal(
		(await complete(credential, { kind: "started", claim_id: later.claim_id }))
			.status,
		204,
	);
	assert.equal(
		(await fetchBytes(file.id, headers(credential, later.claim_id))).status,
		404,
	);
	assert.deepEqual(later.history, []);
	const preview = await client()(
		`/conversations/${conversation_id}/shares/preview`,
		200,
		{ recipient_user_id: other },
	);
	assert.equal(preview.withheld_turn_count, 1);
	assert.deepEqual(preview.turns, []);
	assert.equal(
		(
			await complete(credential, {
				kind: "failed",
				provider: "claude",
				claim_id: later.claim_id,
			})
		).status,
		204,
	);

	for (const end of ["cancel", "expire", "relink"]) {
		const next = form();
		next.set(
			"ask",
			JSON.stringify({ ...question, idempotency_key: randomUUID() }),
		);
		const sent = await upload(next);
		assert.equal(sent.status, 202);
		const nextTurn = (await sent.json<{ turn: Turn }>()).turn;
		const link = await issue(owner);
		const current = await claim(link);
		const [file] = z
			.array(z.object({ id: z.uuid() }))
			.parse(Reflect.get(current.turn, "attachments"));
		assert.ok(file);
		assert.equal(
			(await complete(link, { kind: "started", claim_id: current.claim_id }))
				.status,
			204,
		);
		assert.equal(
			(await fetchBytes(file.id, headers(link, current.claim_id))).status,
			200,
		);

		let token = link;
		if (end === "cancel") {
			await client()(`/turns/${nextTurn.id}/cancel`, 200, {});
		} else if (end === "relink") {
			token = await issue(owner);
		} else {
			await expire(nextTurn.id);
		}
		const count: number = reads.length;
		assert.equal(
			(await fetchBytes(file.id, headers(token, current.claim_id))).status,
			404,
		);
		assert.equal(reads.length, count);
		if (end === "cancel") {
			assert.equal(
				(await tool(file.id, headers(link, current.claim_id))).status,
				404,
			);
			assert.equal(
				(
					await complete(link, {
						kind: "cancelled",
						claim_id: current.claim_id,
					})
				).status,
				204,
			);
		}
	}
});

async function continuityClaim(
	credential: string,
	providers: ("claude" | "codex")[] = ["claude"],
) {
	const response = await mac.request(
		"/claim",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Doc-Link-Prompt-Boundary": docLinkPromptBoundary,
				"Doc-Link-Backend": providers[0] ?? "claude",
				"Doc-Link-Work": "continuity, question_files",
			},
			body: JSON.stringify({
				providers: providers.map((provider) => ({
					provider,
					readiness: "ready",
					mail_readiness: "ready",
					resets_at: null,
					models: [],
				})),
			}),
		},
		{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
	);
	assert.equal(response.status, 200, await response.clone().text());
	return response.json<DocTurnClaim>();
}

async function startContinuity(credential: string, claim_id: string) {
	assert.equal(
		(await complete(credential, { kind: "started", claim_id })).status,
		204,
	);
}

async function recordContinuityRead(
	credential: string,
	claim_id: string,
	observed: DocObservation[],
	verified: DocObservation[] = [],
	complete = true,
) {
	await withDocLink(connectionString, credential, async (tx) => {
		const turn = await tx
			.selectFrom("doc_turn")
			.select(["position", sql<DocTurnClaimState>`claim_state`.as("claim")])
			.where("claim_id", "=", claim_id)
			.executeTakeFirstOrThrow();
		const evidence = turn.claim.continuity?.evidence;
		assert.ok(evidence);
		await captureDocReadEvidence(tx, owner, turn.position, evidence, {
			observed,
			verified,
			complete,
			reads: turn.claim.reads + (turn.claim.knowledge_reads ?? 0),
		});
		await tx
			.updateTable("doc_turn")
			.set({ claim_state: sql`${JSON.stringify(turn.claim)}::jsonb` })
			.where("claim_id", "=", claim_id)
			.execute();
	});
}

function finishContinuity(
	credential: string,
	claim_id: string,
	native_session_id?: string,
	answer: unknown = refusal,
) {
	return withDocLink(connectionString, credential, (tx, id) =>
		finishDocTurn(tx, id, {
			kind: "answered",
			claim_id,
			provider: "claude",
			...(native_session_id !== undefined && { native_session_id }),
			answer,
		}),
	);
}

async function nativeRows(conversation_id: string) {
	const { rows } = await db.query(
		`select native_session_id, provider, last_synced_turn_id, observed_sources, expires_at::text, stale_reason
		 from doc_provider_thread where conversation_id = $1 order by provider`,
		[conversation_id],
	);
	return rows;
}

async function approveContinuityKnowledge(itemId: string, version: number) {
	const source = randomUUID();
	await db.query("begin");
	try {
		await db.query("select set_config('engine.user_id', $1, true)", [owner]);
		if (version === 1)
			await db.query(
				"insert into knowledge_item (id, kind) values ($1, 'doctrine')",
				[itemId],
			);
		await db.query(
			"insert into knowledge_revision (item_id, version, title, notes) values ($1, $2, 'Synthetic guidance', 'Synthetic fixture notes.')",
			[itemId, version],
		);
		await db.query(
			"insert into knowledge_source (id, item_id, version, locator, observed_on) values ($1, $2, $3, 'Synthetic fixture source', knowledge_business_day())",
			[source, itemId, version],
		);
		await db.query(
			"insert into knowledge_revision_topic (item_id, version, topic) values ($1, $2, 'negotiation')",
			[itemId, version],
		);
		await db.query(
			"select decide_knowledge_revision($1, $2, 'draft', 'proposed')",
			[itemId, version],
		);
		await db.query(
			"select decide_knowledge_revision($1, $2, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day())",
			[itemId, version],
		);
		await db.query("commit");
		return source;
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
}

test("Doc freezes authoritative read markers and resumes the exact cursor until startup fails", async () => {
	const credential = await issue(owner);
	const nativeId = randomUUID();
	const { ref } = await sharedDeal("Synthetic Continuity Deal");
	const item = randomUUID();
	const locator = await approveContinuityKnowledge(item, 1);
	const knowledge = { kind: "knowledge", id: item, version: 1 };
	const evidence = [ref, knowledge, { kind: "knowledge_source", id: locator }];
	const send = client();
	const { conversation_id, turn } = await send("/turns", 202, {
		...question,
		context: ref,
	});
	const first = await continuityClaim(credential);
	assert.deepEqual(first.history, []);
	assert.equal(first.mode, "fresh");
	assert.equal(first.working_state, null);
	assert.deepEqual(first.stale_refs, [`deal:${ref.id}`]);
	assert.equal("native_session_id" in first, false);
	await startContinuity(credential, first.claim_id);
	const finding = await opinionTool(credential, first.claim_id, "find", {
		query: "Synthetic Continuity Deal",
		kind: "deal",
	});
	assert.equal(finding.isError, undefined);
	assert.equal(
		(
			await opinionTool(credential, first.claim_id, "read", {
				source: `deal:${ref.id}`,
			})
		).isError,
		undefined,
	);
	const guidance = await opinionTool(
		credential,
		first.claim_id,
		"read_knowledge_items",
		{
			item_ids: [item],
			deal_id: ref.id,
		},
	);
	assert.equal(guidance.isError, undefined);
	assert.partialDeepStrictEqual(
		JSON.parse(guidance.content[0]?.text ?? "null"),
		{
			items: [{ item_id: item, version: 1, sources: [{ id: locator }] }],
		},
	);
	await recordContinuityRead(credential, first.claim_id, evidence, [
		ref,
		knowledge,
	]);

	const ledger = await db.query<{ id: string }>(
		"select id from change where table_name = 'deal' and record ->> 'id' = $1",
		[ref.id],
	);
	const marker = createHash("sha256")
		.update(ledger.rows.map(({ id }) => id).join(","))
		.digest("hex");
	await db.query("select set_config('engine.job', 'old_system', false)");
	try {
		await db.query("update deal set name = $2 where id = $1", [
			ref.id,
			"Synthetic Updated Deal",
		]);
	} finally {
		await db.query("reset engine.job");
	}
	const answer = {
		kind: "answer",
		text: "Synthetic deal verified.",
		sources: [`deal:${ref.id}`, `knowledge:${item}:1`],
	};
	assert.equal(
		await finishContinuity(credential, first.claim_id, nativeId, answer),
		204,
	);
	const {
		rows: [saved],
	} = await db.query(
		"select working_state, answered_by, octet_length(convert_to(working_state::text, 'UTF8')) as bytes from doc_turn where id = $1",
		[turn.id],
	);
	assert.deepEqual(saved, {
		answered_by: "claude",
		bytes: 481,
		working_state: {
			version: 1,
			active_entities: [{ ...ref, last_position: 1 }],
			hypotheses: [],
			verified_refs: [
				{ ...ref, last_position: 1, revision: { change_sha256: marker } },
				{
					kind: "knowledge",
					id: item,
					last_position: 1,
					revision: { version: 1 },
				},
			],
			pending_decisions: [],
		},
	});
	const [pointer] = await nativeRows(conversation_id);
	assert.ok(pointer);
	assert.partialDeepStrictEqual(pointer, {
		native_session_id: nativeId,
		last_synced_turn_id: turn.id,
		observed_sources: evidence.map(({ kind, id }) => ({ kind, id })),
		stale_reason: null,
	});
	assert.equal(
		await finishContinuity(credential, first.claim_id, nativeId, answer),
		404,
	);
	assert.deepEqual(await nativeRows(conversation_id), [pointer]);
	const publicTurn = await chatTurn(conversation_id);
	assert.equal(publicTurn?.answered_by, "claude");
	assert.ok(publicTurn);
	assert.equal("working_state" in publicTurn, false);
	assert.equal(JSON.stringify(publicTurn).includes(nativeId), false);

	await approveContinuityKnowledge(item, 2);
	await send("/turns", 202, { ...followUp(conversation_id), context: ref });
	const warm = await continuityClaim(credential);
	assert.equal(warm.mode, "resume");
	assert.equal(warm.history, undefined);
	if (warm.mode !== "resume") assert.fail("Expected the same native cursor");
	assert.equal(warm.native_session_id, nativeId);
	assert.deepEqual(warm.delta_turns, []);
	assert.deepEqual(
		warm.fallback_history.map(({ question }) => question),
		[first.turn.question],
	);
	assert.deepEqual(warm.stale_refs, [`deal:${ref.id}`, `knowledge:${item}`]);
	assert.deepEqual(warm.working_state, {
		...saved.working_state,
		verified_refs: [],
	});
	assert.equal(
		await withDocLink(connectionString, credential, (tx, id) =>
			retryDocTurnFresh(tx, id, warm.claim_id, nativeId),
		),
		204,
	);
	assert.deepEqual(await nativeRows(conversation_id), []);
	assert.equal(
		await withDocLink(connectionString, credential, (tx, id) =>
			retryDocTurnFresh(tx, id, warm.claim_id, nativeId),
		),
		404,
	);
	await startContinuity(credential, warm.claim_id);
	assert.equal(
		await finishContinuity(credential, warm.claim_id, randomUUID()),
		204,
	);
});

test("uncitable private observations cut off downstream history and evict the selected pointer", async () => {
	const credential = await issue(owner);
	const nativeId = randomUUID();
	const send = client();
	const { conversation_id } = await askDoc();
	const first = await continuityClaim(credential);
	await startContinuity(credential, first.claim_id);
	assert.equal(
		await finishContinuity(credential, first.claim_id, nativeId),
		204,
	);

	const email = await replyEmail();
	const privateTurn = await send("/turns", 202, {
		...followUp(conversation_id),
		question: "Check the synthetic message.",
	});
	const second = await continuityClaim(credential);
	assert.equal(second.mode, "resume");
	await startContinuity(credential, second.claim_id);
	await recordContinuityRead(credential, second.claim_id, [
		{ kind: "email", id: email },
	]);
	const mailCanary = { ...refusal, text: "SYNTH_PRIVATE_EXCERPT" };
	assert.equal(
		await finishContinuity(credential, second.claim_id, nativeId, mailCanary),
		204,
	);

	await send("/turns", 202, followUp(conversation_id));
	const third = await continuityClaim(credential);
	assert.equal(third.mode, "resume");
	await startContinuity(credential, third.claim_id);
	const derivative = { ...refusal, text: "SYNTH_PRIVATE_DERIVATIVE" };
	assert.equal(
		await finishContinuity(credential, third.claim_id, nativeId, derivative),
		204,
	);
	assert.deepEqual((await nativeRows(conversation_id))[0]?.observed_sources, [
		{ kind: "email", id: email },
	]);

	const share = await send(sharePreview(conversation_id), 200, {
		recipient_user_id: other,
	});
	assert.equal(share.withheld_turn_count, 2);
	assert.deepEqual(
		share.turns.map(({ id }) => id),
		[first.turn.id],
	);

	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		delete from email_mailbox using stamp where activity_id = $1 and user_id = $2`,
		[email, owner],
	);
	await send("/turns", 202, followUp(conversation_id));
	const next = await continuityClaim(credential);
	assert.equal(next.mode, "fresh");
	assert.deepEqual(next.history, [
		{ question: first.turn.question, answer: refusal },
	]);
	for (const secret of [email, mailCanary.text, derivative.text]) {
		assert.equal(JSON.stringify(next).includes(secret), false);
	}
	assert.deepEqual(await nativeRows(conversation_id), []);
	const { turns } = await send(chatPath(conversation_id), 200);
	assert.deepEqual(
		turns.find(({ id }) => id === privateTurn.turn.id)?.answer,
		mailCanary,
	);
});

test("resume expiry rejects results and retires its uncertain native cursor", async () => {
	const credential = await issue(owner);
	const nativeId = randomUUID();
	const { conversation_id } = await askDoc();
	const first = await continuityClaim(credential);
	await startContinuity(credential, first.claim_id);
	assert.equal(
		await finishContinuity(credential, first.claim_id, nativeId),
		204,
	);
	const { turn } = await client()("/turns", 202, followUp(conversation_id));
	const next = await continuityClaim(credential);
	assert.equal(next.mode, "resume");
	await startContinuity(credential, next.claim_id);
	await expire(turn.id);
	assert.equal(
		await finishContinuity(credential, next.claim_id, nativeId),
		404,
	);
	const { turns } = await client()(chatPath(conversation_id), 200);
	assert.equal(turns.at(-1)?.state, "failed");
	assert.deepEqual(await nativeRows(conversation_id), []);
	assert.equal(
		(
			await db.query("select working_state from doc_turn where id = $1", [
				turn.id,
			])
		).rows[0]?.working_state,
		null,
	);
});

test("an exact-predecessor edit can fork and an advanced parent cursor uses fresh history", async () => {
	const credential = await issue(owner);
	const parentSession = randomUUID();
	const send = client();
	const { conversation_id } = await askDoc();
	const first = await continuityClaim(credential);
	await startContinuity(credential, first.claim_id);
	assert.equal(
		await finishContinuity(credential, first.claim_id, parentSession),
		204,
	);
	const { turn: anchor } = await send("/turns", 202, followUp(conversation_id));
	const failed = await claim(credential);
	assert.equal(
		(await complete(credential, { kind: "failed", claim_id: failed.claim_id }))
			.status,
		204,
	);
	const original = await nativeRows(conversation_id);
	const branch = await send(
		editPath(conversation_id, anchor.id),
		202,
		revisedQuestion(),
	);
	const fork = await continuityClaim(credential);
	assert.equal(fork.mode, "fork");
	if (fork.mode !== "fork") assert.fail("Expected a native fork");
	assert.equal(fork.native_session_id, parentSession);
	assert.equal(fork.turn.id, branch.turn.id);
	assert.deepEqual(fork.delta_turns, []);
	assert.deepEqual(fork.fallback_history, [
		{ question: first.turn.question, answer: refusal },
	]);
	await startContinuity(credential, fork.claim_id);
	const childSession = randomUUID();
	assert.equal(
		await finishContinuity(credential, fork.claim_id, childSession),
		204,
	);
	assert.deepEqual(await nativeRows(conversation_id), original);
	assert.partialDeepStrictEqual((await nativeRows(branch.conversation_id))[0], {
		native_session_id: childSession,
		last_synced_turn_id: branch.turn.id,
	});

	const { turn: later } = await send("/turns", 202, followUp(conversation_id));
	const resume = await continuityClaim(credential);
	assert.equal(resume.mode, "resume");
	await startContinuity(credential, resume.claim_id);
	assert.equal(
		await finishContinuity(credential, resume.claim_id, parentSession),
		204,
	);
	const advanced = await nativeRows(conversation_id);
	assert.equal(advanced[0]?.last_synced_turn_id, later.id);

	const revised = await send(
		editPath(conversation_id, anchor.id),
		202,
		revisedQuestion(),
	);
	const fresh = await continuityClaim(credential);
	assert.equal(fresh.mode, "fresh");
	assert.equal(fresh.turn.position, fork.turn.position);
	assert.notEqual(fresh.turn.id, fork.turn.id);
	assert.equal(fresh.turn.id, revised.turn.id);
	assert.deepEqual(fresh.history, fork.fallback_history);
	assert.deepEqual(await nativeRows(conversation_id), advanced);
});

test("a stateless backup keeps the Mac cursor and the next Claude claim starts fresh", async () => {
	const credential = await issue(owner);
	const { conversation_id } = await askDoc();
	const first = await continuityClaim(credential);
	await startContinuity(credential, first.claim_id);
	assert.equal(
		await finishContinuity(credential, first.claim_id, randomUUID()),
		204,
	);
	const original = await nativeRows(conversation_id);

	const { turn } = await client()("/turns", 202, followUp(conversation_id));
	await db.query(
		"update doc_turn set created_at = now() - interval '3 minutes' where id = $1",
		[turn.id],
	);
	await docLinkOwnerTransaction(connectionString, owner, async (tx) => {
		const claim = await claimDocWork(
			tx,
			owner,
			"backup",
			undefined,
			undefined,
			false,
			{ boundary: docLinkPromptBoundary },
		);
		assert.equal(claim?.kind, "turn");
		assert.equal(claim.mode, "fresh");
		assert.deepEqual(claim.history, [
			{ question: first.turn.question, answer: refusal },
		]);
		assert.deepEqual(claim.working_state, {
			version: 1,
			active_entities: [],
			hypotheses: [],
			verified_refs: [],
			pending_decisions: [],
		});
		assert.equal(
			await finishDocTurn(tx, owner, {
				kind: "answered",
				claim_id: claim.claim_id,
				answered_by: "backup",
				answer: refusal,
			}),
			204,
		);
	});
	assert.deepEqual(await nativeRows(conversation_id), original);
	assert.equal(
		(await client()(chatPath(conversation_id), 200)).turns.at(-1)?.answered_by,
		"backup",
	);
	await client()("/turns", 202, followUp(conversation_id));
	const returned = await continuityClaim(credential);
	assert.equal(returned.mode, "fresh");
	assert.equal(returned.history?.length, 2);
	assert.deepEqual(await nativeRows(conversation_id), original);
});

for (const invalidation of [
	"TTL",
	"prompt boundary",
	"Link rotation",
	"unknown inventory",
]) {
	test(`a ${invalidation} mismatch deletes the old session before issuing a fresh claim`, async () => {
		let credential = await issue(owner);
		const { conversation_id } = await askDoc();
		const accepted = await continuityClaim(credential);
		assert.equal(
			(
				await complete(credential, {
					kind: "started",
					claim_id: accepted.claim_id,
				})
			).status,
			204,
		);
		assert.equal(
			await finishContinuity(credential, accepted.claim_id, randomUUID()),
			204,
		);
		assert.equal((await nativeRows(conversation_id)).length, 1);
		if (invalidation === "Link rotation") {
			const old = credential;
			credential = await issue(owner);
			assert.equal((await poll(old)).status, 401);
		} else {
			const replacement =
				invalidation === "TTL"
					? "expires_at = '-infinity'"
					: invalidation === "prompt boundary"
						? "prompt_boundary = 'synthetic-old-boundary'"
						: "observed_sources = jsonb_build_array(jsonb_build_object('kind', 'unknown_inventory', 'id', owner_user_id))";
			await db.query(
				`update doc_provider_thread set ${replacement} where conversation_id = $1`,
				[conversation_id],
			);
		}
		await client()("/turns", 202, followUp(conversation_id));
		const fresh = await continuityClaim(credential);
		assert.equal(fresh.mode, "fresh");
		assert.deepEqual(fresh.history, [
			{ question: accepted.turn.question, answer: refusal },
		]);
		assert.equal("native_session_id" in fresh, false);
		assert.deepEqual(await nativeRows(conversation_id), []);
	});
}

test("a modern second opinion leaves the ordinary cursor and history intact", async () => {
	const credential = await issue(owner);
	const { conversation_id } = await askDoc();
	const first = await continuityClaim(credential, ["claude", "codex"]);
	await startContinuity(credential, first.claim_id);
	const nativeId = randomUUID();
	assert.equal(
		await finishContinuity(credential, first.claim_id, nativeId),
		204,
	);
	const original = await nativeRows(conversation_id);
	const send = client();
	const { turn } = await send(`/turns/${first.turn.id}/second-opinion`, 202, {
		idempotency_key: randomUUID(),
		model: { provider: "codex", model: null, effort: null },
	});
	const opinion = await continuityClaim(credential, ["claude", "codex"]);
	assert.equal(opinion.mode, "fresh");
	if (opinion.mode !== "fresh") assert.fail("Expected an isolated opinion");
	assert.equal(opinion.ephemeral, true);
	assert.equal(opinion.turn.id, turn.id);
	assert.deepEqual(opinion.history, []);
	assert.equal(opinion.working_state, null);
	assert.equal("native_session_id" in opinion, false);
	await startContinuity(credential, opinion.claim_id);
	assert.equal(
		(
			await complete(credential, {
				claim_id: opinion.claim_id,
				kind: "answered",
				provider: "codex",
				answer: { ...refusal, text: "Synthetic independent opinion." },
			})
		).status,
		204,
	);
	assert.deepEqual(await nativeRows(conversation_id), original);
	assert.equal(
		(await send(chatPath(conversation_id), 200)).turns.at(-1)?.answered_by,
		"codex",
	);
	await send("/turns", 202, followUp(conversation_id));
	const next = await continuityClaim(credential);
	assert.equal(next.mode, "resume");
	if (next.mode !== "resume") assert.fail("Expected the ordinary cursor");
	assert.equal(next.native_session_id, nativeId);
	assert.deepEqual(next.delta_turns, []);
	assert.deepEqual(next.fallback_history, [
		{ question: first.turn.question, answer: refusal },
	]);
});

test("a superseded draft revision cannot advance the native cursor", async () => {
	const credential = await issue(owner);
	const { ref: deal } = await sharedDeal();
	const { conversation_id } = await client()("/turns", 202, {
		...question,
		context: deal,
	});
	const first = await continuityClaim(credential);
	await startContinuity(credential, first.claim_id);
	const nativeId = randomUUID();
	assert.equal(
		await finishContinuity(credential, first.claim_id, nativeId),
		204,
	);
	await db.query(
		"update doc_turn set context = $2, answer = $3 where id = $1",
		[
			first.turn.id,
			{ ...deal, skill: "requirement_email" },
			{
				kind: "answer",
				text: "Synthetic draft.",
				sources: [],
				proposal: {
					kind: "new_email",
					...docEmailValues,
					target: { ref: deal },
				},
			},
		],
	);
	await db.query(
		`insert into doc_email_draft
		(id, owner_user_id, conversation_id, target_kind, target_id, recipients, subject, body)
		values ($1, $2, $3, 'deal', $4, $5, $6, $7)`,
		[
			first.turn.id,
			owner,
			conversation_id,
			deal.id,
			docEmailValues.recipients,
			docEmailValues.subject,
			docEmailValues.body,
		],
	);

	const send = client();
	const revision = await send("/turns", 202, {
		...followUp(conversation_id),
		question: "Revise the synthetic draft subject.",
		context: {
			...deal,
			skill: "requirement_email",
			email_revision: {
				draft_id: first.turn.id,
				version: 1,
				fields: ["subject"],
			},
		},
	});
	const claim = await continuityClaim(credential);
	assert.equal(claim.mode, "resume");
	await startContinuity(credential, claim.claim_id);
	await db.query("update doc_email_draft set version = 2 where id = $1", [
		first.turn.id,
	]);
	assert.equal(
		await finishContinuity(credential, claim.claim_id, nativeId, {
			kind: "answer",
			text: "I changed the synthetic draft.",
			sources: [],
			proposal: { kind: "new_email_revision", subject: "Synthetic case" },
		}),
		204,
	);
	const {
		rows: [saved],
	} = await db.query(
		"select answer ->> 'text' as message, working_state from doc_turn where id = $1",
		[revision.turn.id],
	);
	assert.deepEqual(saved, {
		message:
			"The email draft changed. Reopen the card to revise its current version.",
		working_state: null,
	});
	assert.deepEqual(await nativeRows(conversation_id), []);
});
