import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, test } from "node:test";
import { type Env, Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { Refusal, refuse } from "./answer.ts";
import type { StagedQuestionFiles } from "./doc-attachments.ts";
import { conversationTitleLength } from "./doc-chat-list.ts";
import { expireDocTurns } from "./doc-queue.ts";
import {
	createDocSkillSessionHandlers,
	createSkillConversation,
	type DocSkillContext,
	type DocSkillSessionPorts,
	docSkillContext,
	launchSkill,
	lockSkillSession,
	skillSessionStatus,
	skillTitles,
} from "./doc-skill-sessions.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { ACTING_USER, stampNextSave } from "./next-save.ts";
import { SaveRefusal } from "./save.ts";
import { isArguments } from "./save-door.ts";
import { copyTest } from "./test-copy.ts";
import { isUuid } from "./uuid.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const joe = randomUUID();
const dell = randomUUID();
const dealId = randomUUID();
const catchUpDealId = randomUUID();
const leadId = randomUUID();
const vendorId = randomUUID();
const vendorContactId = randomUUID();
const heldContactId = randomUUID();
const blockedVendorId = randomUUID();
const blockedVendorContactId = randomUUID();
const noEmailVendorId = randomUUID();
const longVendorId = randomUUID();
const longVendorName = `${"🏢".repeat(40)} ${"ExampleLongVendorName".repeat(4)}`;

const transact = <T>(
	run: Parameters<typeof nextTransaction<T>>[2],
	user = "joe",
) =>
	nextTransaction(connectionString, "save", async (tx) => {
		await stampNextSave(tx, { user });
		return run(tx);
	});

type TestAsk = {
	key: string;
	args: {
		question: string;
		conversation_id?: string;
		context?: unknown;
	};
};

type ReserveCall = {
	request: TestAsk;
	options?:
		| {
				skillLaunch?: "button" | "composer";
				staged?: StagedQuestionFiles | undefined;
		  }
		| undefined;
};

async function insertTurn(
	tx: Transaction<DB>,
	{
		conversationId,
		position,
		state,
		question = "Example question",
		context = null,
		answer = null,
		confirmationKey = null,
		cancelledWhileWaiting = false,
		idempotencyKey = randomUUID(),
	}: {
		conversationId: string;
		position: number;
		state:
			| "queued"
			| "working"
			| "waiting"
			| "answered"
			| "failed"
			| "cancelled";
		question?: string;
		context?: unknown;
		answer?: unknown;
		confirmationKey?: string | null;
		cancelledWhileWaiting?: boolean;
		idempotencyKey?: string;
	},
) {
	const working = state === "working";
	const claimId = working ? randomUUID() : null;
	const claimUntil = working ? "2027-01-01T00:00:00Z" : null;
	const claimState = working ? "{}" : null;
	const {
		rows: [turn],
	} = await sql<{ id: string }>`
		insert into doc_turn (
			conversation_id, owner_user_id, position, idempotency_key,
			request_hash, question, context, state, answer,
			claim_id, claim_until, claim_state,
			confirmation_key, cancelled_while_waiting
		) values (
			${conversationId}, ${ACTING_USER}, ${position}, ${idempotencyKey},
			'example-hash', ${question}, ${context ? JSON.stringify(context) : null}::jsonb,
			${state}, ${answer ? JSON.stringify(answer) : null}::jsonb,
			${claimId}, ${claimUntil}, ${claimState}::jsonb,
			${confirmationKey}, ${cancelledWhileWaiting}
		) returning id
	`.execute(tx);
	assert.ok(turn);
	return turn.id;
}

async function isSkillLockHeld(
	tx: Transaction<DB>,
	{ skill, id }: Pick<DocSkillContext, "skill" | "id">,
) {
	const {
		rows: [lock],
	} = await sql<{ held: boolean }>`
		select exists (
			select from pg_locks where locktype = 'advisory' and granted
			and pid = pg_backend_pid() and objsubid = 1
			and ((classid::bigint << 32) | objid::bigint) =
				hashtextextended('doc-skill:' || ${ACTING_USER}::text || ':' || ${skill} || ':' || ${id}, 0)
		) as held
	`.execute(tx);
	return lock?.held === true;
}

async function reserveTurnInDb(
	tx: Transaction<DB>,
	request: TestAsk,
	_options?: ReserveCall["options"],
) {
	const conversation_id =
		request.args.conversation_id ??
		(
			await tx
				.insertInto("doc_conversation")
				.values({ owner_user_id: ACTING_USER })
				.returning("id")
				.executeTakeFirstOrThrow()
		).id;
	const {
		rows: [pos],
	} = await sql<{ next: number }>`
		select coalesce(max(position), 0) + 1 as next from doc_turn
		where conversation_id = ${conversation_id} and owner_user_id = ${ACTING_USER}
	`.execute(tx);
	const turnId = await insertTurn(tx, {
		conversationId: conversation_id,
		position: pos?.next ?? 1,
		state: "queued",
		question: request.args.question,
		context: request.args.context ?? null,
		idempotencyKey: request.key,
	});
	return { conversation_id, turn_id: turnId };
}

function skillSessionRoutes(options?: {
	user?: string;
	calls?: ReserveCall[];
	onReserve?: (
		tx: Transaction<DB>,
		request: TestAsk,
		opts?: ReserveCall["options"],
	) => Promise<void>;
}) {
	const calls = options?.calls ?? [];
	const user = options?.user ?? "joe";
	const ports: DocSkillSessionPorts<
		Env,
		TestAsk,
		{ conversation_id: string; turn_id: string }
	> = {
		reject(status, error, fields) {
			throw new SaveRefusal(new Refusal(status, error, fields && { fields }));
		},
		transact: (_c, action) => transact(action, user),
		transactWithExpiry: (_c, action) =>
			transact(async (tx) => {
				await expireDocTurns(tx, ACTING_USER);
				return action(tx);
			}, user),
		reserve: async (tx, request, opts) => {
			calls.push({ request, options: opts });
			await options?.onReserve?.(tx, request, opts);
			return reserveTurnInDb(tx, request, opts);
		},
	};
	const handlers = createDocSkillSessionHandlers(ports);
	const app = new Hono()
		.onError((error, c) => {
			if (error instanceof SaveRefusal) return refuse(c, error.refusal);
			throw error;
		})
		.get("/skill-sessions/:kind/:id/:skill", (c) =>
			handlers.skillSession(c, false),
		)
		.post("/skill-sessions/:kind/:id/:skill", (c) =>
			handlers.skillSession(c, true),
		)
		.post("/skill-sessions/vendor/:id/vendor_outreach/recipient", (c) =>
			handlers.recheckVendorRecipient(c, c.req.param("id")),
		);
	return { app, handlers, calls };
}

async function expectRefusal(
	response: Response,
	status: number,
	error: string,
	extra?: Record<string, unknown>,
) {
	assert.equal(response.status, status);
	const body = await response.json();
	assert.ok(isArguments(body));
	assert.equal(body.error, error);
	if (extra) {
		for (const [key, value] of Object.entries(extra)) {
			assert.deepEqual(body[key], value);
		}
	}
}

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example One'),
			('${dell}', 'person', 'Example Two'),
			('${leadId}', 'company', 'Example Lead Co'),
			('${vendorId}', 'company', 'Example Vendor Co'),
			('${vendorContactId}', 'person', 'Example Ready Contact'),
			('${heldContactId}', 'person', 'Example Held Contact'),
			('${blockedVendorId}', 'company', 'Example Blocked Vendor'),
			('${blockedVendorContactId}', 'person', 'Example Blocked Contact'),
			('${noEmailVendorId}', 'company', 'Example Silent Vendor'),
			('${longVendorId}', 'person', '${longVendorName}');
		insert into app_user (id, slug, is_account_partner) values
			('${joe}', 'joe', true),
			('${dell}', 'dell', true);
		insert into role (slug, label) values
			('lead', 'Lead'),
			('vendor', 'Vendor'),
			('client', 'Client')
		on conflict do nothing;
		insert into stage (role, slug, label) values
			('lead', 'qualified', 'Qualified')
		on conflict do nothing;
		insert into how_found (slug, label) values ('referral', 'Referral')
		on conflict do nothing;
		update party set how_found = 'referral' where id = '${leadId}';
		insert into party_role (party_id, role, stage) values
			('${leadId}', 'lead', 'qualified'),
			('${vendorId}', 'vendor', null),
			('${blockedVendorId}', 'vendor', null),
			('${noEmailVendorId}', 'vendor', null),
			('${longVendorId}', 'vendor', null);
		insert into party_company (person_id, company_id) values
			('${vendorContactId}', '${vendorId}'),
			('${heldContactId}', '${vendorId}'),
			('${blockedVendorContactId}', '${blockedVendorId}');
		insert into party_email (party_id, address, label, is_primary) values
			('${vendorContactId}', 'ready@example.test', 'work', true),
			('${heldContactId}', 'held@example.test', 'work', true),
			('${blockedVendorContactId}', 'blocked@example.test', 'work', true),
			('${longVendorId}', 'long@example.test', 'work', true);
		insert into do_not_contact (party_id, reason) values
			('${heldContactId}', 'Contact opted out'),
			('${blockedVendorId}', 'Firm requested no email');
		insert into deal (id, name, owner_user_id) values
			('${dealId}', 'Example Oak Deal', '${joe}'),
			('${catchUpDealId}', 'Example Birch Deal', '${joe}');
		commit;`);
});

afterEach(() =>
	db.query(`begin; set local engine.job = 'old_system';
		delete from activity_about;
		delete from activity;
		delete from doc_skill_session;
		delete from doc_turn;
		delete from doc_conversation;
		delete from save_receipt where verb = 'example-confirm';
		commit;`),
);

after(cleanup);

test("skillSessionStatus tracks deal, lead, and vendor states while ignoring non-primary turns", async () => {
	const dealCtx: DocSkillContext = {
		kind: "deal",
		id: dealId,
		skill: "client_website",
	};
	assert.deepEqual(await transact((tx) => skillSessionStatus(tx, dealCtx)), {
		conversation_id: null,
		state: "not_started",
		completed_at: null,
	});

	const chatId = await transact((tx) => createSkillConversation(tx, dealCtx));
	assert.ok(isUuid(chatId));

	for (const activeState of ["queued", "working", "waiting"] as const) {
		await db.query(
			`with stamp as (select set_config('engine.job', 'old_system', true))
			delete from doc_turn using stamp where conversation_id = $1`,
			[chatId],
		);
		await transact(async (tx) => {
			await insertTurn(tx, {
				conversationId: chatId,
				position: 1,
				state: activeState,
			});
		});
		assert.deepEqual(await transact((tx) => skillSessionStatus(tx, dealCtx)), {
			conversation_id: chatId,
			state: "working",
			completed_at: null,
		});
	}

	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		delete from doc_turn using stamp where conversation_id = $1`,
		[chatId],
	);
	await transact(async (tx) => {
		await insertTurn(tx, {
			conversationId: chatId,
			position: 1,
			state: "answered",
			answer: {
				kind: "clarification",
				text: "Which suites?",
				sources: [],
				proposal: null,
			},
		});
	});
	assert.deepEqual(await transact((tx) => skillSessionStatus(tx, dealCtx)), {
		conversation_id: chatId,
		state: "waiting_on_you",
		completed_at: null,
	});

	await transact(async (tx) => {
		await insertTurn(tx, {
			conversationId: chatId,
			position: 2,
			state: "answered",
			answer: {
				kind: "answer",
				text: "Proposed update",
				sources: [],
				proposal: { kind: "save_plan", lines: [] },
			},
		});
	});
	assert.deepEqual(await transact((tx) => skillSessionStatus(tx, dealCtx)), {
		conversation_id: chatId,
		state: "waiting_on_you",
		completed_at: null,
	});

	const confirmKey = randomUUID();
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into save_receipt (idempotency_key, verb, request_hash, answer)
		select $1, 'example-confirm', 'example-hash', '{"ok":true}'::jsonb from stamp`,
		[confirmKey],
	);
	await transact(async (tx) => {
		await insertTurn(tx, {
			conversationId: chatId,
			position: 3,
			state: "answered",
			answer: {
				kind: "answer",
				text: "Confirmed update",
				sources: [],
				proposal: { kind: "save_plan", lines: [] },
			},
			confirmationKey: confirmKey,
		});
	});
	assert.deepEqual(await transact((tx) => skillSessionStatus(tx, dealCtx)), {
		conversation_id: chatId,
		state: "not_started",
		completed_at: null,
	});

	const previewSavedAt = "2026-12-01T15:00:00Z";
	await transact(async (tx) => {
		await insertTurn(tx, {
			conversationId: chatId,
			position: 4,
			state: "answered",
			answer: {
				kind: "answer",
				text: "Preview ready",
				sources: [],
				proposal: null,
				skill_preview_saved_at: previewSavedAt,
			},
		});
	});
	assert.deepEqual(await transact((tx) => skillSessionStatus(tx, dealCtx)), {
		conversation_id: chatId,
		state: "done",
		completed_at: previewSavedAt,
	});

	await transact(async (tx) => {
		await insertTurn(tx, {
			conversationId: chatId,
			position: 5,
			state: "cancelled",
			cancelledWhileWaiting: true,
		});
		await insertTurn(tx, {
			conversationId: chatId,
			position: 6,
			state: "queued",
			context: { second_opinion_of: randomUUID() },
		});
	});
	assert.deepEqual(await transact((tx) => skillSessionStatus(tx, dealCtx)), {
		conversation_id: chatId,
		state: "done",
		completed_at: previewSavedAt,
	});
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		update doc_turn set state = 'answered', answer = '{"kind":"answer","text":"Done","sources":[],"proposal":null}'::jsonb
		from stamp where conversation_id = $1 and position = 6`,
		[chatId],
	);
	await transact(async (tx) => {
		await insertTurn(tx, {
			conversationId: chatId,
			position: 7,
			state: "working",
			context: { standing_job: true },
		});
	});
	assert.deepEqual(await transact((tx) => skillSessionStatus(tx, dealCtx)), {
		conversation_id: chatId,
		state: "done",
		completed_at: previewSavedAt,
	});

	const tourSavedAt = "2026-12-02T16:30:00Z";
	const tourCtx: DocSkillContext = {
		kind: "deal",
		id: catchUpDealId,
		skill: "catch_me_up",
	};
	const tourChat = await transact(async (tx) => {
		const id = await createSkillConversation(tx, tourCtx);
		await insertTurn(tx, {
			conversationId: id,
			position: 1,
			state: "answered",
			answer: {
				kind: "answer",
				text: "Tour saved",
				sources: [],
				proposal: null,
				tour_saved_at: tourSavedAt,
			},
		});
		return id;
	});
	assert.deepEqual(await transact((tx) => skillSessionStatus(tx, tourCtx)), {
		conversation_id: tourChat,
		state: "done",
		completed_at: tourSavedAt,
	});

	const leadCtx: DocSkillContext = {
		kind: "lead",
		id: leadId,
		skill: "lead_outreach",
	};
	const completedAt = "2026-12-03T18:00:00Z";
	const leadChat = await transact(async (tx) => {
		const id = await createSkillConversation(tx, leadCtx);
		await insertTurn(tx, {
			conversationId: id,
			position: 1,
			state: "answered",
			answer: { kind: "answer", text: "Done", sources: [], proposal: null },
		});
		await sql`update doc_skill_session set completed_position = 1, completed_at = ${completedAt}
			where conversation_id = ${id}`.execute(tx);
		return id;
	});
	const leadDone = await transact((tx) => skillSessionStatus(tx, leadCtx));
	assert.equal(leadDone.conversation_id, leadChat);
	assert.equal(leadDone.state, "done");
	assert.equal(
		new Date(leadDone.completed_at ?? "").toISOString(),
		"2026-12-03T18:00:00.000Z",
	);
	assert.deepEqual(
		await transact((tx) => skillSessionStatus(tx, leadCtx), "dell"),
		{ conversation_id: null, state: "not_started", completed_at: null },
	);

	const vendorCtx: DocSkillContext = {
		kind: "vendor",
		id: vendorId,
		skill: "vendor_outreach",
	};
	assert.deepEqual(await transact((tx) => skillSessionStatus(tx, vendorCtx)), {
		state: "idle",
		conversation_id: null,
		completed_at: null,
	});
	const vendorChat = await transact(async (tx) => {
		const id = await createSkillConversation(tx, vendorCtx);
		await insertTurn(tx, {
			conversationId: id,
			position: 1,
			state: "queued",
		});
		return id;
	});
	assert.deepEqual(await transact((tx) => skillSessionStatus(tx, vendorCtx)), {
		conversation_id: vendorChat,
		state: "working",
		completed_at: null,
	});
});

test("lockSkillSession acquires the exact advisory lock key", async () => {
	const ctx: DocSkillContext = {
		kind: "deal",
		id: dealId,
		skill: "compare_lois",
	};
	const held = await transact(async (tx) => {
		assert.equal(await isSkillLockHeld(tx, ctx), false);
		await lockSkillSession(tx, ctx);
		return isSkillLockHeld(tx, ctx);
	});
	assert.equal(held, true);
});

test("launchSkill creates once, returns existing without rerun, and reuses chat on rerun", async () => {
	const ctx: DocSkillContext = {
		kind: "deal",
		id: dealId,
		skill: "requirement_email",
	};
	const calls: ReserveCall[] = [];
	const reserve: Parameters<typeof launchSkill>[0] = async (
		tx,
		request,
		options,
	) => {
		calls.push({ request, options });
		return reserveTurnInDb(tx, request, options);
	};

	const firstKey = randomUUID();
	const launched = await transact((tx) =>
		launchSkill(reserve, tx, ctx, { key: firstKey, rerun: false }),
	);
	assert.ok(launched.conversation_id);
	assert.equal(launched.state, "working");
	assert.equal(calls.length, 1);
	assert.deepEqual(calls[0], {
		request: {
			key: firstKey,
			args: {
				question: `${skillTitles.requirement_email} for this deal`,
				conversation_id: launched.conversation_id,
				context: ctx,
			},
		},
		options: { skillLaunch: "button" },
	});

	const existing = await transact((tx) =>
		launchSkill(reserve, tx, ctx, { key: randomUUID(), rerun: false }),
	);
	assert.deepEqual(existing, launched);
	assert.equal(calls.length, 1);

	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		update doc_turn set state = 'answered', answer = '{"kind":"answer","text":"Done","sources":[],"proposal":null}'::jsonb
		from stamp where conversation_id = $1`,
		[launched.conversation_id],
	);
	const rerunKey = randomUUID();
	const rerun = await transact((tx) =>
		launchSkill(reserve, tx, ctx, {
			key: rerunKey,
			rerun: true,
			question: "Custom rerun prompt",
		}),
	);
	assert.equal(rerun.conversation_id, launched.conversation_id);
	assert.equal(rerun.state, "working");
	assert.equal(calls.length, 2);
	assert.deepEqual(calls[1], {
		request: {
			key: rerunKey,
			args: {
				question: "Custom rerun prompt",
				conversation_id: launched.conversation_id,
				context: ctx,
			},
		},
		options: { skillLaunch: "button" },
	});
});

test("reserveComposerTurn passes through non-skill or existing-chat asks and locks/validates skill asks", async () => {
	const calls: ReserveCall[] = [];
	const locksObserved: boolean[] = [];
	const { handlers } = skillSessionRoutes({
		calls,
		onReserve: async (tx, request) => {
			const parsed = docSkillContext.safeParse(request.args.context).data;
			if (parsed) locksObserved.push(await isSkillLockHeld(tx, parsed));
		},
	});
	const fakeStaged: StagedQuestionFiles = {
		expires_at: "2026-12-23T00:00:00.000Z",
		files: [],
		filed: false,
	};

	const existingChat = randomUUID();
	const plainKey = randomUUID();
	await transact((tx) =>
		handlers.reserveComposerTurn(
			tx,
			{
				key: plainKey,
				args: {
					question: "Plain ask",
					context: { kind: "deal", id: dealId },
				},
			},
			fakeStaged,
		),
	);
	assert.equal(calls.length, 1);
	assert.deepEqual(calls[0]?.options, { staged: fakeStaged });

	const existingChatId = await transact(async (tx) => {
		const row = await tx
			.insertInto("doc_conversation")
			.values({ id: existingChat, owner_user_id: ACTING_USER })
			.returning("id")
			.executeTakeFirstOrThrow();
		return row.id;
	});
	await transact((tx) =>
		handlers.reserveComposerTurn(
			tx,
			{
				key: randomUUID(),
				args: {
					question: "Follow up in existing chat",
					conversation_id: existingChatId,
					context: { kind: "deal", id: dealId, skill: "presentation" },
				},
			},
			fakeStaged,
		),
	);
	assert.equal(calls.length, 2);
	assert.deepEqual(calls[1]?.options, { staged: fakeStaged });
	assert.equal(calls[1]?.request.args.conversation_id, existingChatId);

	for (const missingContext of [
		{ kind: "deal", id: randomUUID(), skill: "presentation" },
		{ kind: "lead", id: randomUUID(), skill: "lead_outreach" },
		{ kind: "vendor", id: randomUUID(), skill: "vendor_outreach" },
	]) {
		await assert.rejects(
			() =>
				transact((tx) =>
					handlers.reserveComposerTurn(tx, {
						key: randomUUID(),
						args: { question: "Missing target", context: missingContext },
					}),
				),
			(error: unknown) =>
				error instanceof SaveRefusal &&
				error.refusal.status === 404 &&
				error.refusal.error === "not_found",
		);
	}

	await assert.rejects(
		() =>
			transact((tx) =>
				handlers.reserveComposerTurn(tx, {
					key: randomUUID(),
					args: {
						question: "Blocked vendor",
						context: {
							kind: "vendor",
							id: blockedVendorId,
							skill: "vendor_outreach",
						},
					},
				}),
			),
		(error: unknown) =>
			error instanceof SaveRefusal &&
			error.refusal.status === 409 &&
			error.refusal.error === "target_changed" &&
			isArguments(error.refusal.extra) &&
			error.refusal.extra.readiness === "blocked" &&
			error.refusal.extra.hold_reason === "Firm requested no email",
	);

	await assert.rejects(
		() =>
			transact((tx) =>
				handlers.reserveComposerTurn(tx, {
					key: randomUUID(),
					args: {
						question: "No email vendor",
						context: {
							kind: "vendor",
							id: noEmailVendorId,
							skill: "vendor_outreach",
						},
					},
				}),
			),
		(error: unknown) =>
			error instanceof SaveRefusal &&
			error.refusal.status === 409 &&
			error.refusal.error === "target_changed" &&
			isArguments(error.refusal.extra) &&
			error.refusal.extra.readiness === "no_email",
	);

	locksObserved.length = 0;
	const firstComposer = await transact((tx) =>
		handlers.reserveComposerTurn(
			tx,
			{
				key: randomUUID(),
				args: {
					question: "First composer skill ask",
					context: { kind: "deal", id: dealId, skill: "presentation" },
				},
			},
			fakeStaged,
		),
	);
	assert.deepEqual(locksObserved, [true]);
	assert.equal(calls.at(-1)?.options?.skillLaunch, "composer");
	assert.equal(calls.at(-1)?.options?.staged, fakeStaged);
	assert.equal(
		calls.at(-1)?.request.args.conversation_id,
		firstComposer.conversation_id,
	);

	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		update doc_turn set state = 'answered', answer = '{"kind":"answer","text":"Done","sources":[],"proposal":null}'::jsonb
		from stamp where conversation_id = $1`,
		[firstComposer.conversation_id],
	);
	const secondComposer = await transact((tx) =>
		handlers.reserveComposerTurn(tx, {
			key: randomUUID(),
			args: {
				question: "Second composer skill ask",
				context: { kind: "deal", id: dealId, skill: "presentation" },
			},
		}),
	);
	assert.equal(secondComposer.conversation_id, firstComposer.conversation_id);
	assert.equal(calls.at(-1)?.options?.skillLaunch, "composer");
});

test("skillSession HTTP handler validates inputs, serves catch_me_up tours, and handles vendor readiness and title truncation", async () => {
	const calls: ReserveCall[] = [];
	const lockChecks: boolean[] = [];
	const { app } = skillSessionRoutes({
		calls,
		onReserve: async (tx, request) => {
			const parsed = docSkillContext.safeParse(request.args.context).data;
			if (parsed) lockChecks.push(await isSkillLockHeld(tx, parsed));
		},
	});
	const post = (path: string, body: unknown) =>
		app.request(path, { method: "POST", body: JSON.stringify(body) });

	await expectRefusal(
		await app.request(`/skill-sessions/lead/${leadId}/client_website`),
		400,
		"invalid_field_value",
		{ fields: ["skill", "kind", "id"] },
	);
	await expectRefusal(
		await app.request("/skill-sessions/deal/not-a-uuid/client_website"),
		400,
		"invalid_field_value",
		{ fields: ["skill", "kind", "id"] },
	);
	await expectRefusal(
		await app.request(`/skill-sessions/deal/${dealId}/client_website`, {
			method: "POST",
			body: "{",
		}),
		400,
		"invalid_json",
	);
	await expectRefusal(
		await post(`/skill-sessions/deal/${dealId}/client_website`, {
			idempotency_key: randomUUID(),
			unexpected: true,
		}),
		400,
		"unregistered_operation_fields",
		{ fields: ["unexpected"] },
	);
	await expectRefusal(
		await post(`/skill-sessions/deal/${dealId}/client_website`, {
			idempotency_key: randomUUID(),
			rerun: "yes",
		}),
		400,
		"invalid_field_value",
		{ fields: ["rerun"] },
	);
	await expectRefusal(
		await app.request(`/skill-sessions/deal/${randomUUID()}/client_website`),
		404,
		"not_found",
	);
	await expectRefusal(
		await app.request(`/skill-sessions/vendor/${randomUUID()}/vendor_outreach`),
		404,
		"not_found",
	);

	const blockedGet = await app.request(
		`/skill-sessions/vendor/${blockedVendorId}/vendor_outreach`,
	);
	assert.equal(blockedGet.status, 200);
	assert.partialDeepStrictEqual(await blockedGet.json(), {
		skill: "vendor_outreach",
		readiness: "blocked",
		hold_reason: "Firm requested no email",
		eligible_contacts: [],
		state: "idle",
		conversation_id: null,
	});
	await expectRefusal(
		await post(`/skill-sessions/vendor/${blockedVendorId}/vendor_outreach`, {
			idempotency_key: randomUUID(),
		}),
		409,
		"target_changed",
		{ readiness: "blocked", hold_reason: "Firm requested no email" },
	);

	const upperKey = randomUUID().toUpperCase();
	const expectedTitle = [...`Email to ${longVendorName}`]
		.slice(0, conversationTitleLength)
		.join("");
	assert.equal([...expectedTitle].length, conversationTitleLength);
	const vendorLaunch = await post(
		`/skill-sessions/vendor/${longVendorId.toUpperCase()}/vendor_outreach`,
		{ idempotency_key: upperKey },
	);
	assert.equal(vendorLaunch.status, 200);
	const vendorBody = await vendorLaunch.json();
	assert.partialDeepStrictEqual(vendorBody, {
		skill: "vendor_outreach",
		title: expectedTitle,
		readiness: "ready",
		hold_reason: null,
		state: "working",
		record: {
			ref: { kind: "vendor", id: longVendorId },
			label: longVendorName,
			href: `/vendors?record=${longVendorId}`,
		},
	});
	assert.equal(calls.at(-1)?.request.key, upperKey.toLowerCase());
	assert.equal(calls.at(-1)?.request.args.question, expectedTitle);
	assert.deepEqual(lockChecks, [true]);

	const catchUpBefore = await app.request(
		`/skill-sessions/deal/${catchUpDealId}/catch_me_up`,
	);
	assert.equal(catchUpBefore.status, 200);
	const beforeJson = await catchUpBefore.json();
	assert.ok(isArguments(beforeJson));
	assert.equal(beforeJson.tour, null);
	assert.equal(beforeJson.title, "Catch me up for Example Birch Deal");

	const nonTour = await app.request(
		`/skill-sessions/deal/${dealId}/client_website`,
	);
	assert.equal(nonTour.status, 200);
	const nonTourJson = await nonTour.json();
	assert.ok(isArguments(nonTourJson));
	assert.equal("tour" in nonTourJson, false);

	const savedAt = "2026-12-05T12:00:00Z";
	const tourTurnId = await transact(async (tx) => {
		const chat = await createSkillConversation(tx, {
			kind: "deal",
			id: catchUpDealId,
			skill: "catch_me_up",
		});
		return insertTurn(tx, {
			conversationId: chat,
			position: 1,
			state: "answered",
			answer: {
				kind: "answer",
				text: "Summary",
				sources: [],
				proposal: null,
				tour_saved_at: savedAt,
				stops: [
					{
						kind: "status",
						text: "Deal is active.",
						sources: [
							{
								ref: { kind: "deal", id: catchUpDealId },
								label: "Example Birch Deal",
								href: `/deals?deal=${catchUpDealId}`,
							},
						],
					},
				],
			},
		});
	});
	const catchUpAfter = await app.request(
		`/skill-sessions/deal/${catchUpDealId}/catch_me_up`,
	);
	assert.equal(catchUpAfter.status, 200);
	assert.partialDeepStrictEqual(await catchUpAfter.json(), {
		state: "done",
		completed_at: savedAt,
		tour: {
			turn_id: tourTurnId,
			saved_at: savedAt,
			rewrite_suggested: false,
			stops: [
				{
					kind: "status",
					text: "Deal is active.",
					ask_about_this: {
						kind: "deal",
						id: catchUpDealId,
						tour_turn_id: tourTurnId,
						tour_stop: "status",
					},
				},
			],
		},
	});
});

test("recheckVendorRecipient validates inputs and reports missing, ineligible, blocked, and ready contacts", async () => {
	const { app } = skillSessionRoutes();
	const post = (id: string, body: unknown) =>
		app.request(`/skill-sessions/vendor/${id}/vendor_outreach/recipient`, {
			method: "POST",
			body: JSON.stringify(body),
		});

	await expectRefusal(
		await post("not-a-uuid", {
			contact_id: vendorContactId,
			email: "ready@example.test",
		}),
		404,
		"not_found",
	);
	await expectRefusal(
		await app.request(
			`/skill-sessions/vendor/${vendorId}/vendor_outreach/recipient`,
			{ method: "POST", body: "{" },
		),
		400,
		"invalid_field_value",
		{ fields: ["contact_id", "email"] },
	);
	await expectRefusal(
		await post(vendorId, {
			contact_id: vendorContactId,
			email: "ready@example.test",
			extra: 1,
		}),
		400,
		"invalid_field_value",
		{ fields: ["contact_id", "email"] },
	);
	await expectRefusal(
		await post(vendorId, {
			contact_id: "bad-uuid",
			email: "ready@example.test",
		}),
		400,
		"invalid_field_value",
		{ fields: ["contact_id", "email"] },
	);
	await expectRefusal(
		await post(vendorId, { contact_id: vendorContactId, email: "   " }),
		400,
		"invalid_field_value",
		{ fields: ["contact_id", "email"] },
	);

	await expectRefusal(
		await post(randomUUID(), {
			contact_id: vendorContactId,
			email: "ready@example.test",
		}),
		404,
		"not_found",
	);
	await expectRefusal(
		await post(vendorId, {
			contact_id: randomUUID(),
			email: "ready@example.test",
		}),
		400,
		"invalid_field_value",
		{ fields: ["contact_id", "email"] },
	);
	await expectRefusal(
		await post(vendorId, {
			contact_id: vendorContactId,
			email: "wrong@example.test",
		}),
		400,
		"invalid_field_value",
		{ fields: ["contact_id", "email"] },
	);

	await expectRefusal(
		await post(vendorId, {
			contact_id: heldContactId,
			email: "held@example.test",
		}),
		409,
		"target_changed",
		{ readiness: "blocked", hold_reason: "Contact opted out" },
	);
	await expectRefusal(
		await post(blockedVendorId, {
			contact_id: blockedVendorContactId,
			email: "blocked@example.test",
		}),
		409,
		"target_changed",
		{ readiness: "blocked", hold_reason: "Firm requested no email" },
	);

	const ready = await post(vendorId.toUpperCase(), {
		contact_id: vendorContactId.toUpperCase(),
		email: "  READY@EXAMPLE.TEST  ",
	});
	assert.equal(ready.status, 200);
	assert.deepEqual(await ready.json(), {
		readiness: "ready",
		hold_reason: null,
	});
});
