import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, afterEach, before, test } from "node:test";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { parseSync } from "oxc-parser";
import type { Refusal } from "./answer.ts";
import {
	chatPageSize,
	chatTitle,
	conversationTitleLength,
	createDocChatListHandlers,
} from "./doc-chat-list.ts";
import {
	branchHistory,
	branchTurnFilter,
	turnsOnBranch,
} from "./doc-history.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { ACTING_USER, stampNextSave } from "./next-save.ts";
import type { PartnerSession } from "./partner-auth.ts";
import { copyTest } from "./test-copy.ts";

class TestRejection extends Error {
	readonly status: Refusal["status"];
	readonly error: Refusal["error"];
	readonly fields: string[] | undefined;

	constructor(
		status: Refusal["status"],
		error: Refusal["error"],
		fields?: string[],
	) {
		super(error);
		this.status = status;
		this.error = error;
		this.fields = fields;
	}
}

function testReject(
	status: Refusal["status"],
	error: Refusal["error"],
	fields?: string[],
): never {
	throw new TestRejection(status, error, fields);
}

function makeSession(appUserId: string, readOnly: boolean): PartnerSession {
	const now = new Date("2026-06-15T12:00:00.000Z");
	return {
		id: randomUUID(),
		appUserId,
		actor: { slug: "joe", display: "Joe" },
		csrfToken: "0".repeat(64),
		googleAuthenticatedAt: now,
		expiresAt: new Date(now.getTime() + 60_000),
		lastSeenAt: now,
		readOnly,
	};
}

const { db, setup, cleanup, connectionString } = copyTest();
const owner = randomUUID();
const other = randomUUID();
const ownerSession = makeSession(owner, false);
const readOnlySession = makeSession(owner, true);
const sampleAnswer = {
	kind: "answer" as const,
	text: "Sample baseline answer.",
	sources: [],
	proposal: null,
};

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example Partner One'),
			('${other}', 'person', 'Example Partner Two');
		insert into app_user (id, slug, is_account_partner) values
			('${owner}', 'joe', true),
			('${other}', 'dell', true);
		commit;`);
});

afterEach(async () => {
	await db.query(`begin; set local engine.job = 'old_system';
		set constraints doc_conversation_forked_from_turn deferred;
		delete from doc_turn;
		delete from doc_conversation;
		commit;`);
});

after(cleanup);

function runAs<T>(
	slug: "joe" | "dell",
	action: (tx: Transaction<DB>) => Promise<T>,
) {
	return nextTransaction(connectionString, "save", async (tx) => {
		await stampNextSave(tx, { user: slug });
		return action(tx);
	});
}

type TestEnv = { Variables: { actor: "joe" | "dell" } };

function makeHandlers(recorded: string[] = []) {
	return createDocChatListHandlers<TestEnv>({
		reject: testReject,
		transact: (c, action) => runAs(c.get("actor"), action),
		recordDocTurnChange: (_tx, id) => {
			recorded.push(id);
		},
		branchHistory,
		branchTurnFilter,
		turnsOnBranch,
		actingUser: ACTING_USER,
	});
}

function makeTitleApp(
	handlers: ReturnType<typeof makeHandlers>,
	actor: "joe" | "dell" = "joe",
) {
	return new Hono<TestEnv>()
		.onError((error, c) => {
			if (error instanceof TestRejection)
				return c.json(
					{
						error: error.error,
						...(error.fields && { fields: error.fields }),
					},
					error.status,
				);
			throw error;
		})
		.use("*", async (c, next) => {
			c.set("actor", actor);
			await next();
		})
		.post(
			"/conversations/:id/title",
			handlers.changeChat(chatTitle, ({ title }) => sql`title = ${title}`),
		);
}

async function seedChat(options: {
	id?: string;
	ownerId?: string;
	createdAt?: string;
	title?: string | null;
	pinnedAt?: string | null;
	archivedAt?: string | null;
	seenAt?: string | null;
	forkedFromTurnId?: string | null;
	forkedFromConversationId?: string | null;
	turns?: Array<{
		id?: string;
		position: number;
		createdAt: string;
		question: string;
		state:
			| "queued"
			| "working"
			| "waiting"
			| "failed"
			| "answered"
			| "cancelled";
		answer?: object | null;
		answeredAt?: string | null;
		context?: object | null;
		cancelledWhileWaiting?: boolean;
	}>;
}) {
	const id = options.id ?? randomUUID();
	const ownerId = options.ownerId ?? owner;
	const createdAt = options.createdAt ?? "2026-06-01T10:00:00.000Z";
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into doc_conversation (
			id, owner_user_id, created_at, title, pinned_at, archived_at, seen_at,
			forked_from_turn_id, forked_from_conversation_id
		)
		select $1::uuid, $2::uuid, $3::timestamptz, $4, $5::timestamptz, $6::timestamptz, $7::timestamptz,
			$8::uuid, $9::uuid from stamp`,
		[
			id,
			ownerId,
			createdAt,
			options.title ?? null,
			options.pinnedAt ?? null,
			options.archivedAt ?? null,
			options.seenAt ?? null,
			options.forkedFromTurnId ?? null,
			options.forkedFromConversationId ?? null,
		],
	);
	const turnIds: string[] = [];
	for (const turn of options.turns ?? []) {
		const turnId = turn.id ?? randomUUID();
		turnIds.push(turnId);
		await db.query(
			`with stamp as (select set_config('engine.job', 'old_system', true))
			insert into doc_turn (
				id, conversation_id, owner_user_id, position, created_at,
				idempotency_key, request_hash, question, state, answer,
				answered_at, context, cancelled_while_waiting
			)
			select $1::uuid, $2::uuid, $3::uuid, $4, $5::timestamptz,
				gen_random_uuid(), 'example', $6, $7, $8::jsonb,
				$9::timestamptz, $10::jsonb, $11 from stamp`,
			[
				turnId,
				id,
				ownerId,
				turn.position,
				turn.createdAt,
				turn.question,
				turn.state,
				turn.answer ? JSON.stringify(turn.answer) : null,
				turn.answeredAt ?? null,
				turn.context ? JSON.stringify(turn.context) : null,
				turn.cancelledWhileWaiting ?? false,
			],
		);
	}
	return { id, turnIds };
}

test("chatTitle validates Unicode codepoint length, NUL bytes, whitespace trimming, and strict keys", () => {
	assert.equal(chatPageSize, 30);
	assert.equal(conversationTitleLength, 80);

	assert.deepEqual(chatTitle.parse({ title: "  Oak Clinic Lease  " }), {
		title: "Oak Clinic Lease",
	});
	assert.deepEqual(chatTitle.parse({ title: "   \t\n  " }), { title: null });
	assert.deepEqual(chatTitle.parse({ title: "" }), { title: null });
	assert.deepEqual(chatTitle.parse({ title: null }), { title: null });

	const maxUnicode = "📋".repeat(120);
	assert.equal(maxUnicode.length, 240);
	assert.deepEqual(chatTitle.parse({ title: maxUnicode }), {
		title: maxUnicode,
	});
	assert.equal(chatTitle.safeParse({ title: "📋".repeat(121) }).success, false);
	assert.equal(chatTitle.safeParse({ title: "Lease\0note" }).success, false);
	assert.equal(
		chatTitle.safeParse({ title: "Valid", extra: true }).success,
		false,
	);
	assert.equal(chatTitle.safeParse({ title: 42 }).success, false);
});

test("changeChat rejects invalid id, malformed JSON, and invalid or extra fields before opening a transaction", async () => {
	let transactCalls = 0;
	const handlers = createDocChatListHandlers<TestEnv>({
		reject: testReject,
		transact: async () => {
			transactCalls += 1;
			throw new Error("transact should not be called");
		},
		recordDocTurnChange: () => {},
		branchHistory,
		branchTurnFilter,
		turnsOnBranch,
		actingUser: ACTING_USER,
	});
	const app = makeTitleApp(handlers);
	const validId = randomUUID();

	const badId = await app.request("/conversations/not-a-uuid/title", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ title: "Valid" }),
	});
	assert.equal(badId.status, 404);
	assert.deepEqual(await badId.json(), { error: "not_found" });

	for (const body of ["{not json", "null", '"text"', "42", '["x"]']) {
		const response = await app.request(`/conversations/${validId}/title`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body,
		});
		assert.equal(response.status, 400);
		assert.deepEqual(await response.json(), { error: "invalid_json" });
	}

	const tooLong = await app.request(`/conversations/${validId}/title`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ title: "a".repeat(121) }),
	});
	assert.equal(tooLong.status, 400);
	assert.deepEqual(await tooLong.json(), {
		error: "invalid_field_value",
		fields: ["title"],
	});

	const extraKey = await app.request(`/conversations/${validId}/title`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ title: "Valid", extra_field: true }),
	});
	assert.equal(extraKey.status, 400);
	assert.deepEqual(await extraKey.json(), {
		error: "invalid_field_value",
		fields: ["extra_field"],
	});

	assert.equal(transactCalls, 0);
});

test("changeChat updates owned chats, notifies the latest non-cancelled turn, and returns 404 for missing or other-partner chats", async () => {
	const recorded: string[] = [];
	const handlers = makeHandlers(recorded);
	const app = makeTitleApp(handlers);

	const owned = await seedChat({
		turns: [
			{
				position: 1,
				createdAt: "2026-06-01T10:00:00.000Z",
				question: "First question",
				state: "answered",
				answer: sampleAnswer,
			},
			{
				position: 2,
				createdAt: "2026-06-01T10:05:00.000Z",
				question: "Second question",
				state: "answered",
				answer: sampleAnswer,
			},
			{
				position: 3,
				createdAt: "2026-06-01T10:10:00.000Z",
				question: "Cancelled turn",
				state: "cancelled",
				cancelledWhileWaiting: true,
			},
		],
	});
	const noActiveTurn = await seedChat({
		turns: [
			{
				position: 1,
				createdAt: "2026-06-01T10:00:00.000Z",
				question: "Cancelled only",
				state: "cancelled",
				cancelledWhileWaiting: true,
			},
		],
	});
	const otherChat = await seedChat({
		ownerId: other,
		turns: [
			{
				position: 1,
				createdAt: "2026-06-01T10:00:00.000Z",
				question: "Other partner chat",
				state: "answered",
				answer: sampleAnswer,
			},
		],
	});

	const updated = await app.request(`/conversations/${owned.id}/title`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ title: "  Renamed Lease Review  " }),
	});
	assert.equal(updated.status, 200);
	assert.deepEqual(await updated.json(), { id: owned.id });
	assert.deepEqual(recorded, [owned.turnIds[1]]);

	const {
		rows: [savedRow],
	} = await db.query<{ title: string | null }>(
		"select title from doc_conversation where id = $1",
		[owned.id],
	);
	assert.equal(savedRow?.title, "Renamed Lease Review");

	const updatedWithoutActiveTurn = await app.request(
		`/conversations/${noActiveTurn.id}/title`,
		{
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ title: "Empty active turns" }),
		},
	);
	assert.equal(updatedWithoutActiveTurn.status, 200);
	assert.deepEqual(recorded, [owned.turnIds[1]]);

	for (const missingId of [randomUUID(), otherChat.id]) {
		const missing = await app.request(`/conversations/${missingId}/title`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ title: "Nope" }),
		});
		assert.equal(missing.status, 404);
		assert.deepEqual(await missing.json(), { error: "not_found" });
	}
	assert.deepEqual(recorded, [owned.turnIds[1]]);
});

test("listChats validates ids, q, and before inputs before querying", async () => {
	const handlers = makeHandlers();
	const validId = randomUUID();

	await runAs("joe", async (tx) => {
		for (const query of [
			{
				ids: Array.from({ length: chatPageSize + 1 }, () => validId).join(","),
			},
			{ ids: `${validId},not-a-uuid` },
			{ ids: validId, before: validId },
		]) {
			await assert.rejects(
				() => handlers.listChats(tx, query, ownerSession),
				(error: unknown) => {
					assert.ok(error instanceof TestRejection);
					assert.equal(error.status, 400);
					assert.equal(error.error, "invalid_field_value");
					assert.deepEqual(error.fields, ["ids"]);
					return true;
				},
			);
		}

		for (const query of [{ q: "📋".repeat(201) }, { q: "lease\0term" }]) {
			await assert.rejects(
				() => handlers.listChats(tx, query, ownerSession),
				(error: unknown) => {
					assert.ok(error instanceof TestRejection);
					assert.equal(error.status, 400);
					assert.equal(error.error, "invalid_field_value");
					assert.deepEqual(error.fields, ["q"]);
					return true;
				},
			);
		}

		await assert.rejects(
			() => handlers.listChats(tx, { before: "not-a-uuid" }, ownerSession),
			(error: unknown) => {
				assert.ok(error instanceof TestRejection);
				assert.equal(error.status, 404);
				assert.equal(error.error, "not_found");
				return true;
			},
		);
	});
});

test("chat names keep a complete sentence or the last whole word of a long question", async () => {
	const handlers = makeHandlers();
	const topic =
		"Compare the proposed renewal terms with the current agreement before the next";
	for (const [question, expected] of [
		["First contact. " + topic, "First contact."],
		[topic + " meeting with the team", topic],
		[
			"What is the estimate? Include fees.",
			"What is the estimate? Include fees.",
		],
	] as const) {
		const { id } = await seedChat({
			turns: [
				{
					position: 1,
					createdAt: "2026-06-15T12:00:00Z",
					question,
					state: "queued",
				},
			],
		});
		const { conversations } = await runAs("joe", (tx) =>
			handlers.listChats(tx, { ids: id }, ownerSession),
		);
		assert.equal(conversations[0]?.title, expected);
	}
});

test("listChats orders pinned and unpinned chats, paginates cleanly via before cursor, and filters archived and ids", async () => {
	const handlers = makeHandlers();
	const pinnedNew = await seedChat({
		title: "Pinned newer",
		pinnedAt: "2026-06-10T12:00:00.000Z",
		seenAt: "2026-06-10T12:00:00.000Z",
		turns: [
			{
				position: 1,
				createdAt: "2026-06-01T08:00:00.000Z",
				question: "Pinned question one",
				state: "answered",
				answer: sampleAnswer,
				answeredAt: "2026-06-01T08:01:00.000Z",
			},
		],
	});
	const pinnedOld = await seedChat({
		pinnedAt: "2026-06-09T12:00:00.000Z",
		turns: [
			{
				position: 1,
				createdAt: "2026-06-02T08:00:00.000Z",
				question: "Fallback title question",
				state: "answered",
				answer: sampleAnswer,
				answeredAt: "2026-06-02T08:01:00.000Z",
			},
		],
	});
	const unpinnedNew = await seedChat({
		turns: [
			{
				position: 1,
				createdAt: "2026-06-12T08:00:00.000Z",
				question: "Unpinned newer",
				state: "queued",
			},
		],
	});
	const unpinnedOld = await seedChat({
		turns: [
			{
				position: 1,
				createdAt: "2026-06-05T08:00:00.000Z",
				question: "Unpinned older",
				state: "answered",
				answer: {
					kind: "clarification",
					text: "Which clinic?",
					sources: [],
					proposal: null,
				},
				answeredAt: "2026-06-05T08:01:00.000Z",
			},
		],
	});
	const archivedChat = await seedChat({
		archivedAt: "2026-06-08T12:00:00.000Z",
		turns: [
			{
				position: 1,
				createdAt: "2026-06-15T08:00:00.000Z",
				question: "Archived question",
				state: "answered",
				answer: sampleAnswer,
			},
		],
	});

	const listed = await runAs("joe", (tx) =>
		handlers.listChats(tx, {}, ownerSession),
	);
	assert.deepEqual(
		listed.conversations.map(({ id, title, unseen, state }) => ({
			id,
			title,
			unseen,
			state,
		})),
		[
			{
				id: pinnedNew.id,
				title: "Pinned newer",
				unseen: false,
				state: null,
			},
			{
				id: pinnedOld.id,
				title: "Fallback title question",
				unseen: true,
				state: null,
			},
			{
				id: unpinnedNew.id,
				title: "Unpinned newer",
				unseen: false,
				state: "working",
			},
			{
				id: unpinnedOld.id,
				title: "Unpinned older",
				unseen: true,
				state: "waiting_ok",
			},
		],
	);
	assert.equal(listed.next_before, null);

	const afterFirstPinned = await runAs("joe", (tx) =>
		handlers.listChats(tx, { before: pinnedNew.id }, ownerSession),
	);
	assert.deepEqual(
		afterFirstPinned.conversations.map(({ id }) => id),
		[pinnedOld.id, unpinnedNew.id, unpinnedOld.id],
	);

	const afterSecondPinned = await runAs("joe", (tx) =>
		handlers.listChats(tx, { before: pinnedOld.id }, ownerSession),
	);
	assert.deepEqual(
		afterSecondPinned.conversations.map(({ id }) => id),
		[unpinnedNew.id, unpinnedOld.id],
	);

	for (const archivedFlag of ["1", "true"]) {
		const archived = await runAs("joe", (tx) =>
			handlers.listChats(tx, { archived: archivedFlag }, ownerSession),
		);
		assert.deepEqual(
			archived.conversations.map(({ id }) => id),
			[archivedChat.id],
		);
	}

	const byIds = await runAs("joe", (tx) =>
		handlers.listChats(
			tx,
			{ ids: `${archivedChat.id},${unpinnedOld.id}` },
			ownerSession,
		),
	);
	assert.deepEqual(
		byIds.conversations.map(({ id }) => id),
		[archivedChat.id, unpinnedOld.id],
	);

	await assert.rejects(
		() =>
			runAs("joe", (tx) =>
				handlers.listChats(tx, { before: randomUUID() }, ownerSession),
			),
		(error: unknown) => {
			assert.ok(error instanceof TestRejection);
			assert.equal(error.status, 404);
			assert.equal(error.error, "not_found");
			return true;
		},
	);
});

test("listChats sets next_before when more than chatPageSize rows exist and walks the second page", async () => {
	const handlers = makeHandlers();
	const { rows } = await db.query<{ id: string }>(
		`with stamp as (select set_config('engine.job', 'old_system', true)),
		chats as (
			insert into doc_conversation (id, owner_user_id, created_at)
			select gen_random_uuid(), $1::uuid, '2026-06-01T00:00:00Z'::timestamptz
			from stamp, generate_series(1, 32)
			returning id
		),
		turns as (
			insert into doc_turn (
				conversation_id, owner_user_id, position, created_at,
				idempotency_key, request_hash, question, state
			)
			select id, $1::uuid, 1, '2026-06-01T00:00:00Z'::timestamptz,
				gen_random_uuid(), 'example', 'Paged chat', 'failed'
			from chats
		)
		select id from chats order by id desc`,
		[owner],
	);

	const firstPage = await runAs("joe", (tx) =>
		handlers.listChats(tx, {}, ownerSession),
	);
	assert.equal(firstPage.conversations.length, chatPageSize);
	assert.equal(firstPage.next_before, rows[chatPageSize - 1]?.id);

	const secondPage = await runAs("joe", (tx) =>
		handlers.listChats(
			tx,
			{ before: firstPage.next_before ?? undefined },
			ownerSession,
		),
	);
	assert.deepEqual(
		secondPage.conversations.map(({ id }) => id),
		rows.slice(chatPageSize).map(({ id }) => id),
	);
	assert.equal(secondPage.next_before, null);
});

test("listChats and chatVisibility hide home_note chats and forks in read-only sessions", async () => {
	const handlers = makeHandlers();
	const regular = await seedChat({
		turns: [
			{
				position: 1,
				createdAt: "2026-06-01T10:00:00.000Z",
				question: "Normal chat",
				state: "answered",
				answer: sampleAnswer,
			},
		],
	});
	const homeOrigin = await seedChat({
		turns: [
			{
				position: 1,
				createdAt: "2026-06-02T10:00:00.000Z",
				question: "Home note chat",
				state: "answered",
				answer: sampleAnswer,
				context: { home_note: { kind: "card", id: randomUUID() } },
			},
			{
				position: 2,
				createdAt: "2026-06-02T10:05:00.000Z",
				question: "Follow up on home note",
				state: "answered",
				answer: sampleAnswer,
			},
		],
	});
	const homeFork = await seedChat({
		forkedFromTurnId: homeOrigin.turnIds[1] ?? null,
		forkedFromConversationId: homeOrigin.id,
		turns: [
			{
				position: 2,
				createdAt: "2026-06-03T10:00:00.000Z",
				question: "Forked after home note",
				state: "answered",
				answer: sampleAnswer,
			},
		],
	});

	await runAs("joe", async (tx) => {
		assert.equal(
			handlers.chatVisibility(ownerSession, sql`c.id`).compile(tx).sql,
			"",
		);
		assert.ok(
			handlers
				.chatVisibility(readOnlySession, sql`c.id`)
				.compile(tx)
				.sql.includes("home_note"),
		);
	});

	const normalList = await runAs("joe", (tx) =>
		handlers.listChats(tx, {}, ownerSession),
	);
	assert.deepEqual(
		normalList.conversations.map(({ id }) => id),
		[homeFork.id, homeOrigin.id, regular.id],
	);

	const readOnlyList = await runAs("joe", (tx) =>
		handlers.listChats(tx, {}, readOnlySession),
	);
	assert.deepEqual(
		readOnlyList.conversations.map(({ id }) => id),
		[regular.id],
	);

	await assert.rejects(
		() =>
			runAs("joe", (tx) =>
				handlers.listChats(tx, { before: homeFork.id }, readOnlySession),
			),
		(error: unknown) => {
			assert.ok(error instanceof TestRejection);
			assert.equal(error.status, 404);
			assert.equal(error.error, "not_found");
			return true;
		},
	);
});

test("listChats searches questions, answers, titles, forks that keep matching turns, and escapes LIKE wildcards", async () => {
	const handlers = makeHandlers();
	const parent = await seedChat({
		turns: [
			{
				position: 1,
				createdAt: "2026-06-01T10:00:00.000Z",
				question: "Discuss Cobalt Plaza renewal",
				state: "answered",
				answer: sampleAnswer,
			},
			{
				position: 2,
				createdAt: "2026-06-01T10:05:00.000Z",
				question: "Check Amber Suite options",
				state: "answered",
				answer: {
					...sampleAnswer,
					text: "Amber Suite answer details.",
				},
			},
		],
	});
	const childKeepsTurn1 = await seedChat({
		forkedFromTurnId: parent.turnIds[1] ?? null,
		forkedFromConversationId: parent.id,
		turns: [
			{
				position: 2,
				createdAt: "2026-06-02T10:00:00.000Z",
				question: "Revised turn two",
				state: "answered",
				answer: sampleAnswer,
			},
			{
				position: 3,
				createdAt: "2026-06-02T10:05:00.000Z",
				question: "Turn three on child",
				state: "answered",
				answer: sampleAnswer,
			},
		],
	});
	const grandchildKeepsTurn1 = await seedChat({
		forkedFromTurnId: childKeepsTurn1.turnIds[1] ?? null,
		forkedFromConversationId: childKeepsTurn1.id,
		turns: [
			{
				position: 3,
				createdAt: "2026-06-03T10:00:00.000Z",
				question: "Revised turn three on grandchild",
				state: "answered",
				answer: sampleAnswer,
			},
		],
	});
	const titleMatch = await seedChat({
		title: "Cobalt Plaza Custom Title",
		turns: [
			{
				position: 1,
				createdAt: "2026-06-04T10:00:00.000Z",
				question: "Unrelated body text",
				state: "answered",
				answer: sampleAnswer,
			},
		],
	});
	await seedChat({
		turns: [
			{
				position: 1,
				createdAt: "2026-06-05T10:00:00.000Z",
				question: "Unrelated active turn",
				state: "answered",
				answer: sampleAnswer,
			},
			{
				position: 2,
				createdAt: "2026-06-05T10:05:00.000Z",
				question: "Cobalt Plaza cancelled turn",
				state: "cancelled",
				cancelledWhileWaiting: true,
			},
		],
	});
	const literalWildcard = await seedChat({
		turns: [
			{
				position: 1,
				createdAt: "2026-06-06T10:00:00.000Z",
				question: "Rate is 100%_\\exact for suite",
				state: "answered",
				answer: sampleAnswer,
			},
		],
	});
	await seedChat({
		turns: [
			{
				position: 1,
				createdAt: "2026-06-06T10:05:00.000Z",
				question: "Rate is 100XXYexact for suite",
				state: "answered",
				answer: sampleAnswer,
			},
		],
	});

	const turn1Search = await runAs("joe", (tx) =>
		handlers.listChats(tx, { q: "cobalt plaza" }, ownerSession),
	);
	assert.deepEqual(
		turn1Search.conversations.map(({ id }) => id),
		[titleMatch.id, grandchildKeepsTurn1.id, childKeepsTurn1.id, parent.id],
	);

	const turn2ReplacedSearch = await runAs("joe", (tx) =>
		handlers.listChats(tx, { q: "amber suite answer" }, ownerSession),
	);
	assert.deepEqual(
		turn2ReplacedSearch.conversations.map(({ id }) => id),
		[parent.id],
	);

	const wildcardSearch = await runAs("joe", (tx) =>
		handlers.listChats(tx, { q: "100%_\\exact" }, ownerSession),
	);
	assert.deepEqual(
		wildcardSearch.conversations.map(({ id }) => id),
		[literalWildcard.id],
	);

	const maxUnicodeSearch = await runAs("joe", (tx) =>
		handlers.listChats(tx, { q: "📋".repeat(200) }, ownerSession),
	);
	assert.deepEqual(maxUnicodeSearch.conversations, []);
});

test("lockChat locks owned chats with FOR NO KEY UPDATE and rejects missing or other-partner chats with 404", async () => {
	const handlers = makeHandlers();
	const owned = await seedChat({
		turns: [
			{
				position: 1,
				createdAt: "2026-06-01T10:00:00.000Z",
				question: "Lockable chat",
				state: "answered",
				answer: sampleAnswer,
			},
		],
	});
	const otherChat = await seedChat({
		ownerId: other,
		turns: [
			{
				position: 1,
				createdAt: "2026-06-01T10:00:00.000Z",
				question: "Other chat",
				state: "answered",
				answer: sampleAnswer,
			},
		],
	});

	await runAs("joe", async (tx) => {
		await handlers.lockChat(tx, owned.id);
		await assert.rejects(
			() =>
				db.query(
					"select id from doc_conversation where id = $1 for update nowait",
					[owned.id],
				),
			{ code: "55P03" },
		);
	});

	for (const id of [randomUUID(), otherChat.id]) {
		await assert.rejects(
			() => runAs("joe", (tx) => handlers.lockChat(tx, id)),
			(error: unknown) => {
				assert.ok(error instanceof TestRejection);
				assert.equal(error.status, 404);
				assert.equal(error.error, "not_found");
				return true;
			},
		);
	}
});

test("doc-chat-list has no transitive runtime import back to doc", () => {
	const entry = fileURLToPath(new URL("./doc-chat-list.ts", import.meta.url));
	const doc = fileURLToPath(new URL("./doc.ts", import.meta.url));
	const visited = new Set<string>();
	const queue = [entry];

	while (queue.length) {
		const current = queue.pop();
		if (!current || visited.has(current)) continue;
		assert.notEqual(current, doc);
		visited.add(current);
		const source = readFileSync(current, "utf8");
		const { module } = parseSync(current, source);
		const specifiers = [
			...module.staticImports
				.filter(
					({ entries }) =>
						entries.length === 0 || entries.some((item) => !item.isType),
				)
				.map(({ moduleRequest }) => moduleRequest.value),
			...module.staticExports
				.flatMap(({ entries }) => entries)
				.flatMap(({ isType, moduleRequest }) =>
					!isType && moduleRequest ? [moduleRequest.value] : [],
				),
			...module.dynamicImports.flatMap(({ moduleRequest }) => {
				const raw = source.slice(moduleRequest.start, moduleRequest.end);
				const match = /^["'](\.[^"']+)["']$/.exec(raw);
				return match?.[1] ? [match[1]] : [];
			}),
		];
		for (const specifier of specifiers) {
			if (specifier.startsWith("."))
				queue.push(fileURLToPath(new URL(specifier, pathToFileURL(current))));
		}
	}
});
