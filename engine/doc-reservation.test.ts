import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { type Context, Hono } from "hono";
import { type Selectable, sql } from "kysely";
import { z } from "zod";
import type { DocTurn } from "../shared/doc.ts";
import { WEEKLY_FIRST_DRAFT } from "../shared/weekly-update-wire.ts";
import { Refusal, refuse } from "./answer.ts";
import { validateDocumentClauseContext } from "./deals/document-comments.ts";
import {
	parseQuestionFiles,
	type StagedQuestionFiles,
} from "./doc-attachments.ts";
import { createDocChatListHandlers } from "./doc-chat-list.ts";
import { readDebriefReview } from "./doc-debrief.ts";
import {
	branchHistory,
	branchTurnFilter,
	turnsOnBranch,
} from "./doc-history.ts";
import { validateEmailQuoteContext } from "./doc-mail.ts";
import {
	createDocReservationHandlers,
	DocTurnConflict,
} from "./doc-reservation.ts";
import { createDocTurnProjector } from "./doc-turn-projection.ts";
import { recordDocTurnChange } from "./live/doc-notices.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { type NextSaveEnv, userStamp } from "./next-door.ts";
import { ACTING_USER, stampNextSave } from "./next-save.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";
import { SaveRefusal, sortedHash } from "./save.ts";
import { copyTest } from "./test-copy.ts";
import { weeklyCompose } from "./weekly-call/composition.ts";
import { weeklyPrepare } from "./weekly-call/prepare.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const joe = randomUUID();
const dell = randomUUID();
const former = randomUUID();
const partner = { slug: "joe", display: "Example Partner" };
const env = { DATABASE_WRITER: { connectionString } };
type TestEnv = PartnerSessionEnv & {
	Variables: Partial<NextSaveEnv["Variables"]>;
};
type Turn = Pick<
	DocTurn,
	"id" | "state" | "position" | "question" | "has_question_files"
> &
	Pick<Selectable<DB["doc_turn"]>, "answer" | "context"> & {
		confirmation: null;
	};

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug, label) values ('client', 'Client') on conflict do nothing;
		insert into phase (slug, label) values ('research', 'Research') on conflict do nothing;
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example One'), ('${dell}', 'person', 'Example Two'),
			('${former}', 'person', 'Example Three');
		insert into app_user (id, slug, is_account_partner)
			values ('${joe}', 'joe', true), ('${dell}', 'dell', true), ('${former}', 'former', false);
		insert into party_email (party_id, address, label, is_primary)
			values ('${dell}', 'partner-copy@example.test', 'work', true);
		commit`);
});
after(cleanup);

function asPartner<T>(
	action: Parameters<typeof nextTransaction<T>>[2],
	user = "joe",
) {
	return nextTransaction(connectionString, "save", async (tx) => {
		await stampNextSave(tx, { user });
		return action(tx);
	});
}

function reject(
	status: Refusal["status"],
	error: Refusal["error"],
	fields?: string[],
): never {
	throw new SaveRefusal(new Refusal(status, error, fields && { fields }));
}

function refused(status: number, code: string) {
	return (error: unknown) =>
		error instanceof SaveRefusal &&
		error.refusal.status === status &&
		error.refusal.error === code;
}

const projector = createDocTurnProjector({
	reject,
	actingUser: ACTING_USER,
	readDebriefReview,
	validateEmailQuoteContext,
	validateDocumentClauseContext,
});

function reservations(afterHomeWrite?: () => Promise<void>) {
	const transact = <T>(
		c: Context<TestEnv>,
		action: Parameters<typeof nextTransaction<T>>[2],
	) =>
		asPartner(async (tx) => {
			const result = await action(tx);
			await afterHomeWrite?.();
			return result;
		}, c.get("partner").slug);
	const { lockChat } = createDocChatListHandlers({
		reject,
		transact,
		actingUser: ACTING_USER,
		recordDocTurnChange,
		branchHistory,
		branchTurnFilter,
		turnsOnBranch,
	});
	return createDocReservationHandlers<TestEnv, Turn>({
		...projector,
		reject,
		transact,
		lockChat,
		forkChat: async () => assert.fail("Unexpected historical edit"),
		actingLink: sql`link as (select 1)`,
		turnFields: sql`t.*, null as confirmation`,
	});
}

const { reserve, reserveWeekly } = reservations();
const ask = (
	question = "What are the next steps?",
	conversation_id?: string,
) => ({
	key: randomUUID(),
	args: { question, ...(conversation_id && { conversation_id }) },
});

async function tryReservationLocks(key: string) {
	const { rows } = await db.query(
		`select pg_try_advisory_xact_lock(hashtextextended('doc queue ' || $1::uuid::text, 0)) as queue,
			pg_try_advisory_xact_lock(hashtextextended('doc:' || $1::uuid::text || ':' || $2, 0)) as reservation`,
		[joe, key],
	);
	return rows[0];
}

test("reserve locks the partner queue and key until commit and replays an identical ask", async () => {
	const request = ask();
	const first = await asPartner(async (tx) => {
		const result = await reserve(tx, request);
		assert.deepEqual(await tryReservationLocks(request.key), {
			queue: false,
			reservation: false,
		});
		return result;
	});
	assert.deepEqual(await tryReservationLocks(request.key), {
		queue: true,
		reservation: true,
	});
	assert.equal(first.turn.state, "queued");
	assert.equal(first.turn.position, 1);
	assert.equal(first.turn.question, request.args.question);
	assert.deepEqual(await asPartner((tx) => reserve(tx, request)), first);
	await assert.rejects(
		asPartner((tx) =>
			reserve(tx, { ...request, args: { question: "Different question" } }),
		),
		refused(409, "key_reuse"),
	);
	assert.deepEqual(
		(
			await db.query(
				"select request_hash from doc_turn where idempotency_key = $1",
				[request.key],
			)
		).rows,
		[{ request_hash: sortedHash(request.args) }],
	);
});

test("reserve queues one waiting turn behind an active turn and refuses a third", async () => {
	const first = await asPartner((tx) => reserve(tx, ask()));
	const request = ask(
		"Remember Detailed as my draft length",
		first.conversation_id,
	);
	const waiting = await asPartner((tx) => reserve(tx, request));
	assert.equal(waiting.conversation_id, first.conversation_id);
	assert.equal(waiting.turn.state, "waiting");
	assert.equal(waiting.turn.position, 2);
	assert.equal(waiting.turn.answer, null);
	assert.deepEqual(await asPartner((tx) => reserve(tx, request)), waiting);
	await assert.rejects(
		asPartner((tx) =>
			reserve(tx, ask("Another question", first.conversation_id)),
		),
		(error) =>
			error instanceof DocTurnConflict && error.code === "turn_waiting",
	);
});

test("reserve answers an explicit preference without assigning a runner", async () => {
	const request = ask("Remember Detailed as my draft length");
	const { turn } = await asPartner((tx) => reserve(tx, request));
	assert.equal(turn.state, "answered");
	assert.partialDeepStrictEqual(turn.answer, {
		proposal: { kind: "preference", key: "draft_length", value: "detailed" },
	});
	assert.deepEqual(
		(
			await db.query(
				"select answered_by, claim_id from doc_turn where id = $1",
				[turn.id],
			)
		).rows,
		[{ answered_by: null, claim_id: null }],
	);
});

async function questionFiles(contents = "%PDF-example") {
	const form = new FormData();
	form.append(
		"files",
		new File([contents], "Example.pdf", { type: "application/pdf" }),
	);
	return parseQuestionFiles(form);
}

test("reserve files staged attachments and hashes their metadata on replay", async () => {
	const files = await questionFiles();
	const [file] = files;
	assert.ok(file);
	const id = randomUUID();
	const staged: StagedQuestionFiles = {
		files: [
			{ ...file.metadata, id, r2_key: `doc-questions/2000000000000/${id}` },
		],
		expires_at: "2033-05-18T03:33:20.000Z",
		filed: false,
	};
	const request = { ...ask("Remember Detailed as my draft length"), files };
	const first = await asPartner((tx) => reserve(tx, request, { staged }));
	assert.equal(first.turn.state, "queued");
	assert.equal(first.turn.has_question_files, true);
	assert.equal(staged.filed, true);
	assert.deepEqual(
		(
			await db.query(
				"select id, position, name, sha256 from doc_turn_attachment where turn_id = $1",
				[first.turn.id],
			)
		).rows,
		[{ id, position: 1, name: "Example.pdf", sha256: file.metadata.sha256 }],
	);
	assert.deepEqual(await asPartner((tx) => reserve(tx, request)), first);
	const changed = await questionFiles("%PDF-changed");
	await assert.rejects(
		asPartner((tx) => reserve(tx, { ...request, files: changed })),
		refused(409, "key_reuse"),
	);
});

test("reserve returns 503 and rolls back a turn whose files were never staged", async () => {
	const request = { ...ask(), files: await questionFiles() };
	await assert.rejects(
		asPartner((tx) => reserve(tx, request)),
		refused(503, "database_unavailable"),
	);
	assert.equal(
		(
			await db.query("select from doc_turn where idempotency_key = $1", [
				request.key,
			])
		).rowCount,
		0,
	);
});

test("reserve retries a failed latest ask in place and refuses a superseded retry", async () => {
	const request = ask();
	const first = await asPartner((tx) => reserve(tx, request));
	const fail = () =>
		db.query("update doc_turn set state = 'failed' where id = $1", [
			first.turn.id,
		]);
	await fail();
	const retry = await asPartner((tx) => reserve(tx, request));
	assert.equal(retry.turn.id, first.turn.id);
	assert.equal(retry.turn.state, "queued");
	await fail();
	await asPartner((tx) =>
		reserve(tx, ask("A newer question", first.conversation_id)),
	);
	await assert.rejects(
		asPartner((tx) => reserve(tx, request)),
		refused(409, "turn_superseded"),
	);
});

async function homeTarget() {
	const deal = randomUUID();
	const step = randomUUID();
	await db.query(`begin; set local engine.user_id = '${joe}';
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Site ${deal}', '${joe}');
		insert into next_step (id, deal_id, what, due_on) values ('${step}', '${deal}', 'Inspect the site', '2001-01-01');
		commit`);
	const {
		rows: [row],
	} = await db.query<{ version: string }>(
		"select max(id)::text as version from change where table_name = 'next_step' and record = jsonb_build_object('id', $1::uuid)",
		[step],
	);
	assert.ok(row);
	return {
		kind: "step",
		item_id: `next_action:${step}`,
		base_version: `${row.version}:0:inbox`,
	};
}

function homeApp(afterHomeWrite?: () => Promise<void>) {
	const { submitHomeNote } = reservations(afterHomeWrite);
	return new Hono<TestEnv>()
		.onError((error, c) => {
			if (error instanceof SaveRefusal) return refuse(c, error.refusal);
			throw error;
		})
		.use(async (c, next) => {
			const actor = c.req.header("test-actor");
			if (actor !== "missing")
				c.set("partner", {
					...partner,
					slug: actor === "former" ? "former" : "joe",
				});
			if (actor === "job")
				c.set("stamp", { job: "old_system", for_user: "joe" });
			if (actor === "readonly") {
				const instant = new Date("2026-01-01");
				c.set("partnerSession", {
					actor: partner,
					id: randomUUID(),
					appUserId: joe,
					csrfToken: "",
					googleAuthenticatedAt: instant,
					expiresAt: instant,
					lastSeenAt: null,
					readOnly: true,
				});
			}
			await next();
		})
		.post("/home-notes", submitHomeNote);
}

const noteIds = z.object({ conversation_id: z.uuid(), turn_id: z.uuid() });

function submit(
	app: ReturnType<typeof homeApp>,
	body: unknown,
	headers: HeadersInit = {},
	query = "",
) {
	const requestHeaders = new Headers(headers);
	if (!requestHeaders.has("content-type"))
		requestHeaders.set("content-type", "application/json");
	return app.request(`/home-notes${query}`, {
		method: "POST",
		headers: requestHeaders,
		body: JSON.stringify(body),
	});
}

test("a Home leave creates a queued chat and retry locks and appends to that chat", async () => {
	const target = await homeTarget();
	const command = {
		action: "leave",
		target,
		idempotency_key: randomUUID(),
		question: "Check the date.",
	};
	const app = homeApp();
	const response = await submit(app, command);
	assert.equal(response.status, 202, await response.clone().text());
	const note = noteIds.parse(await response.json());
	const replay = await submit(app, {
		...command,
		question: `  ${command.question}  `,
	});
	assert.equal(replay.status, 202);
	assert.deepEqual(await replay.json(), { ...note, replayed: true });

	await db.query("update doc_turn set state = 'failed' where id = $1", [
		note.turn_id,
	]);
	const retry = homeApp(async () => {
		await assert.rejects(
			db.query(
				"select id from doc_conversation where id = $1 for no key update nowait",
				[note.conversation_id],
			),
			{ code: "55P03" },
		);
	});
	const next = await submit(retry, {
		...note,
		action: "retry",
		idempotency_key: randomUUID(),
	});
	assert.equal(next.status, 202, await next.clone().text());
	const followup = noteIds.parse(await next.json());
	assert.equal(followup.conversation_id, note.conversation_id);
	assert.notEqual(followup.turn_id, note.turn_id);
	assert.deepEqual(
		(
			await db.query(
				"select id, position, state, context #>> '{home_note,previous_turn_id}' as previous from doc_turn where conversation_id = $1 order by position",
				[note.conversation_id],
			)
		).rows,
		[
			{ id: note.turn_id, position: 1, state: "failed", previous: null },
			{
				id: followup.turn_id,
				position: 2,
				state: "queued",
				previous: note.turn_id,
			},
		],
	);
});

test("Home notes refuse missing, read-only, job and cover requests", async () => {
	const command = {
		action: "leave",
		target: await homeTarget(),
		idempotency_key: randomUUID(),
		question: "Check the date.",
	};
	const app = homeApp();
	const refusedRequests: { headers?: HeadersInit; query?: string }[] = [
		{ headers: { "test-actor": "missing" } },
		{ headers: { "test-actor": "readonly" } },
		{ headers: { "test-actor": "job" } },
		{ headers: { "test-actor": "former" } },
		{ headers: { "Engine-Job": "" } },
		{ query: "?cover" },
	];
	for (const { headers, query } of refusedRequests) {
		const response = await submit(app, command, headers, query);
		assert.equal(response.status, 403, await response.clone().text());
		assert.partialDeepStrictEqual(await response.json(), {
			error: "AUTHORIZATION_REFUSED",
		});
	}
	assert.equal(
		(
			await db.query("select from doc_turn where idempotency_key = $1", [
				command.idempotency_key,
			])
		).rowCount,
		0,
	);
});

test("Home notes reject invalid bodies, content types and unknown query parameters", async () => {
	const app = homeApp();
	const command = {
		action: "leave",
		target: await homeTarget(),
		idempotency_key: randomUUID(),
		question: "Check the date.",
	};
	for (const [response, error] of [
		[
			await submit(app, { ...command, action: "invalid" }),
			"invalid_field_value",
		],
		[await submit(app, { ...command, question: "  " }), "invalid_field_value"],
		[
			await submit(app, command, { "Content-Type": "text/plain" }),
			"invalid_json",
		],
		[await submit(app, command, {}, "?extra=1"), "invalid_json"],
	] as const) {
		assert.equal(response.status, 400);
		assert.partialDeepStrictEqual(await response.json(), { error });
	}
	assert.equal(
		(
			await db.query("select from doc_turn where idempotency_key = $1", [
				command.idempotency_key,
			])
		).rowCount,
		0,
	);
});

async function preparedWeeklyCopy() {
	const call = randomUUID(),
		deal = randomUUID(),
		client = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name, how_found) values ('${client}', 'person', 'Example Client', 'referral');
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into client (party_id) values ('${client}');
		insert into party_email (party_id, address, label, is_primary)
			values ('${client}', 'client@example.test', 'work', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Clinic', '${joe}');
		insert into deal_phase_change (deal_id, happened_at, phase)
			values ('${deal}', '2026-12-10T16:00Z', 'research');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${client}', 'client');
		insert into next_step (deal_id, what, owner_party_id, due_on)
			values ('${deal}', 'Choose a site', '${client}', '2026-12-18');
		set local session_replication_role = replica;
		update deal_phase_change set changed_at = '2026-12-10T16:00Z' where deal_id = '${deal}';
		update next_step set changed_at = '2026-12-10T16:00Z' where deal_id = '${deal}';
		set local session_replication_role = origin;
		insert into weekly_call (id, week_of, opened_by_user_id, started_at)
			values ('${call}', '2026-12-14', '${joe}', '2026-12-14T15:00Z');
		update weekly_call set ended_at = '2026-12-14T16:00Z', revision = 2,
			window_start = '2026-12-07T16:00Z' where id = '${call}';
		commit`);
	const app = new Hono<NextSaveEnv & TestEnv>()
		.use(async (c, next) => {
			c.set("partner", partner);
			await next();
		})
		.use(userStamp)
		.route("/", weeklyPrepare);
	const response = await app.request(
		`/weekly-calls/${call}/prepare`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				revision: 2,
				facts: [],
			}),
		},
		env,
	);
	assert.equal(response.status, 200, await response.clone().text());
	const {
		rows: [copy],
	} = await db.query<{ id: string; revision: number }>(
		"select id, revision from weekly_update where call_id = $1 and deal_id = $2",
		[call, deal],
	);
	assert.ok(copy, await response.text());
	return weeklyCompose.parse({
		idempotency_key: randomUUID(),
		target: { ...copy, kind: "weekly_update" },
		instruction: WEEKLY_FIRST_DRAFT,
	});
}

test("weekly composition binds one turn per copy and reopens it with either key", async () => {
	const request = await preparedWeeklyCopy();
	await assert.rejects(
		asPartner((tx) => reserveWeekly(tx, request), "dell"),
		refused(404, "not_found"),
	);
	const first = await asPartner((tx) => reserveWeekly(tx, request));
	assert.equal(first.turn.state, "queued");
	assert.deepEqual(await asPartner((tx) => reserveWeekly(tx, request)), first);
	const otherKey = randomUUID();
	const reopened = await asPartner(async (tx) => {
		const result = await reserveWeekly(tx, {
			...request,
			idempotency_key: otherKey,
		});
		assert.deepEqual(await tryReservationLocks(otherKey), {
			queue: false,
			reservation: true,
		});
		return result;
	});
	assert.deepEqual(reopened, first);
	assert.deepEqual(
		(
			await db.query(
				`select c.title, u.turn_id, t.request_hash from weekly_update u
			join doc_turn t on t.id = u.turn_id join doc_conversation c on c.id = t.conversation_id where u.id = $1`,
				[request.target.id],
			)
		).rows,
		[
			{
				title: "Weekly update",
				turn_id: first.turn.id,
				request_hash: sortedHash(request),
			},
		],
	);
	await db.query("update doc_turn set state = 'failed' where id = $1", [
		first.turn.id,
	]);
	const retried = await asPartner((tx) => reserveWeekly(tx, request));
	assert.equal(retried.turn.id, first.turn.id);
	assert.equal(retried.turn.state, "queued");
});
