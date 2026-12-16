import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Hono } from "hono";
import { sql } from "kysely";
import { z } from "zod";
import type { HomeDocBinding } from "../shared/home-doc-note.ts";
import { dispatchClaudeBackup } from "./doc-backup.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { claimDocLink } from "./doc-link-routes.ts";
import { docLinkPromptBoundary } from "./doc-prompt.ts";
import { finishDocTurn, stopDocTurn } from "./doc-queue.ts";
import { withDocTools } from "./doc-tool-session.ts";
import { lockHomeDocSource } from "./home-doc-source.ts";
import { readHomeReviewCards } from "./home-inbox-review.ts";
import {
	askDoc,
	backupEnv,
	complete,
	connectionString,
	db,
	expire,
	issue,
	owner,
	poll,
	reply,
} from "./test-doc.ts";

const mac = new Hono().post("/claim", claimDocLink);
const run = <T>(fn: Parameters<typeof docLinkOwnerTransaction<T>>[2]) =>
	docLinkOwnerTransaction(connectionString, owner, fn);
const model = { provider: "claude", model: "claude-sonnet-5-5", effort: null };
const initialText = "Check the original plans.";
const newText = "Check the revised plans.";
const action = { kind: "answer", action: { kind: "step", what: newText } };

async function claimHome(credential: string) {
	return mac.request(
		"/claim",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Doc-Link-Prompt-Boundary": docLinkPromptBoundary,
				"Doc-Link-Work": "continuity, draft_rewrite, home_notes",
			},
			body: JSON.stringify({
				providers: [
					{
						provider: "claude",
						readiness: "ready",
						mail_readiness: "ready",
						resets_at: null,
						models: [],
					},
				],
			}),
		},
		backupEnv,
	);
}

async function readClaim(response: Response) {
	assert.equal(response.status, 200);
	return z
		.object({
			claim_id: z.uuid(),
			turn: z.object({ id: z.uuid(), context: z.unknown() }),
			mode: z.string().optional(),
			calendar: z.object({ asked_on: z.iso.date() }),
			history: z.array(z.unknown()).optional(),
		})
		.parse(await response.json());
}

async function storeHomeNote(binding: HomeDocBinding, instruction: string) {
	const id = randomUUID();
	const conversation_id = randomUUID();
	await db.query(
		`with chat as (insert into doc_conversation (id,owner_user_id) values ($2,$3) returning id)
		insert into doc_turn (id,conversation_id,owner_user_id,position,idempotency_key,request_hash,question,context,state,created_at)
		select $1,id,$3,1,$1,'synthetic',$4,$5,'queued','2026-12-15 02:00Z' from chat`,
		[id, conversation_id, owner, instruction, { home_note: binding }],
	);
	return { id, conversation_id };
}

async function stepNote(instruction = newText) {
	const deal = randomUUID();
	const step = randomUUID();
	await db.query(`begin; set local engine.user_id='${owner}';
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example project ${deal}', '${owner}');
		insert into next_step (id, deal_id, what, due_on) values ('${step}', '${deal}', '${initialText}', current_date - 1);
		commit`);
	const [row] = (
		await db.query<{ version: string }>(
			"select max(id)::text version from change where table_name='next_step' and record=jsonb_build_object('id',$1::uuid)",
			[step],
		)
	).rows;
	assert.ok(row);
	const binding = await run(
		async (tx) =>
			(
				await lockHomeDocSource(
					tx,
					{
						kind: "step",
						item_id: `next_action:${step}`,
						base_version: `${row.version}:0:inbox`,
					},
					new Date().toISOString(),
				)
			).binding,
	);
	return { step, binding, ...(await storeHomeNote(binding, instruction)) };
}

async function stepWhat(id: string) {
	return (await db.query("select what from next_step where id=$1", [id]))
		.rows[0]?.what;
}
async function storedTurn(id: string) {
	const [turn] = (
		await db.query(
			"select state, answered_by, answer from doc_turn where id=$1",
			[id],
		)
	).rows;
	assert.ok(turn);
	return turn;
}
const submit = (
	credential: string,
	claim_id: string,
	answer: object = action,
) =>
	complete(credential, {
		claim_id,
		kind: "answered",
		provider: model.provider,
		answer,
	});

test("older Links skip Home notes and the released Mac commits the bound action once", async () => {
	const note = await stepNote();
	const ordinary = await askDoc();
	const credential = await issue(owner);
	const legacy = await poll(credential);
	assert.equal(legacy.status, 200);
	const legacyClaim = await readClaim(legacy);
	assert.equal(legacyClaim.turn.id, ordinary.turn.id);
	const ordinaryAnswer = {
		kind: "answer",
		text: "Review the plans.",
		sources: [],
		proposal: null,
	};
	assert.equal(
		(
			await complete(credential, {
				claim_id: legacyClaim.claim_id,
				kind: "answered",
				answer: ordinaryAnswer,
			})
		).status,
		204,
	);
	assert.equal(
		(await storedTurn(ordinary.turn.id)).answer.text,
		ordinaryAnswer.text,
	);

	const competing = await Promise.all([
		claimHome(credential),
		claimHome(credential),
	]);
	assert.deepEqual(competing.map(({ status }) => status).sort(), [200, 204]);
	const response = competing.find(({ status }) => status === 200);
	assert.ok(response);
	const claim = await readClaim(response);
	assert.equal(claim.turn.id, note.id);
	assert.equal(claim.mode, undefined);
	assert.deepEqual(claim.history, []);
	assert.equal(claim.calendar.asked_on, "2026-12-14");
	const {
		home_note: { exchange },
	} = z
		.object({
			home_note: z.object({
				exchange: z.tuple([z.object({ instruction: z.string() })]),
			}),
		})
		.parse(claim.turn.context);
	assert.equal(exchange[0].instruction, newText);
	assert.match(JSON.stringify(claim.turn.context), /Check the original plans/);
	assert.equal(
		await run((tx) =>
			withDocTools(
				tx,
				owner,
				claim.claim_id,
				connectionString,
				"local",
				async () => assert.fail("Home tools were exposed"),
			),
		),
		undefined,
	);
	assert.equal((await submit(credential, claim.claim_id)).status, 422);
	assert.equal(await stepWhat(note.step), initialText);
	await db.query(
		"update doc_turn set claim_state=claim_state-'prompt_released' where id=$1",
		[note.id],
	);
	assert.equal((await submit(credential, claim.claim_id)).status, 422);
	assert.equal(await stepWhat(note.step), initialText);
	assert.equal(
		(await complete(credential, { claim_id: claim.claim_id, kind: "started" }))
			.status,
		204,
	);
	for (const answer of [
		ordinaryAnswer,
		{ ...action, text: "Done" },
		{ kind: "answer", action: { ...action.action, id: note.step } },
		{ kind: "answer", action: { kind: "approve" } },
		{ kind: "clarification", text: "Which plan?", tool_calls: [] },
	])
		assert.equal(
			(await submit(credential, claim.claim_id, answer)).status,
			422,
		);
	assert.equal(await stepWhat(note.step), initialText);
	const completions = await Promise.all([
		submit(credential, claim.claim_id),
		submit(credential, claim.claim_id),
	]);
	assert.deepEqual(completions.map(({ status }) => status).sort(), [204, 404]);
	assert.equal(await stepWhat(note.step), newText);
	const { answer, state, answered_by } = await storedTurn(note.id);
	assert.equal(state, "answered");
	assert.equal(answered_by, "claude");
	assert.equal(answer.kind, "answer");
	assert.deepEqual(answer.sources, []);
	assert.equal(answer.proposal, null);
	assert.equal(answer.home_effect.result_id, note.step);
	assert.deepEqual(answer.home_effect.action, action.action);
	assert.notEqual(answer.home_effect.version, note.binding.version);
});

test("eligible backup gets only the selected message and the bound note exchange", async (t) => {
	const deal = randomUUID();
	const thread = randomUUID();
	const selected = randomUUID();
	const sibling = randomUUID();
	const proposal = randomUUID();
	await db.query(`begin; set local engine.user_id='${owner}';
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example project ${deal}', '${owner}');
		set local engine.job='old_system';
		insert into activity(id,kind,happened_at) values ('${selected}','email',now()-interval '1 hour'),('${sibling}','email',now());
		insert into email(activity_id,message_id,conversation_id,sender,subject,body,authored,history) values
		('${selected}','${selected}','${thread}','demo@example.test','Selected message','Selected authored plans.','Selected authored plans.',''),
		('${sibling}','${sibling}','${thread}','demo@example.test','Sibling message','Sibling private text.','Sibling private text.','');
		insert into email_mailbox(activity_id,user_id) values ('${selected}','${owner}'),('${sibling}','${owner}');
		insert into activity_about(activity_id,party_id) values ('${selected}','${owner}'),('${sibling}','${owner}');
		insert into proposal(id,kind,activity_id,activity_kind,deal_id,evidence,proposed_by_job)
		values ('${proposal}','file_to_deal','${selected}','email','${deal}','Selected authored plans.','old_system');
		commit`);
	const now = new Date().toISOString();
	const binding = await run(async (tx) => {
		const cards = await readHomeReviewCards(
			tx,
			owner,
			null,
			true,
			undefined,
			now,
			undefined,
			true,
		);
		const card = cards.find((c) =>
			c.filing_members?.some((m) => m.proposal_id === proposal),
		);
		const member = card?.filing_members?.find(
			(m) => m.proposal_id === proposal,
		);
		assert.ok(card && member);
		return (
			await lockHomeDocSource(
				tx,
				{
					kind: "proposal",
					item_id: card.item_id,
					base_version: card.base_version,
					proposal_id: proposal,
					activity_id: member.activity_id,
					routing_revision: member.routing_revision,
				},
				now,
			)
		).binding;
	});
	const note = await storeHomeNote(binding, "Wait for the plans.");
	await db.query(
		"update doc_turn set state='answered', answer=$2 where id=$1",
		[
			note.id,
			{
				kind: "clarification",
				text: "When should this return?",
				sources: [],
				proposal: null,
			},
		],
	);
	const followup = randomUUID();
	await db.query(
		`insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key, request_hash, question, context, state)
		values ($1,$2,$3,2,$1,'synthetic','Friday morning.', $4,'queued')`,
		[
			followup,
			note.conversation_id,
			owner,
			{ home_note: { ...binding, previous_turn_id: note.id } },
		],
	);
	let request:
		| { tools?: unknown[]; messages: [{ content: string }] }
		| undefined;
	const clarification = {
		kind: "clarification",
		text: "What time Friday morning?",
	};
	t.mock.method(
		globalThis,
		"fetch",
		async (...[, init]: Parameters<typeof fetch>) => {
			request = JSON.parse(String(init?.body));
			return reply(clarification);
		},
	);
	await dispatchClaudeBackup(backupEnv, { owners: [owner], retryErrors: true });
	assert.ok(request);
	assert.deepEqual(request.tools ?? [], []);
	const input = JSON.parse(request.messages[0].content);
	assert.deepEqual(input.history, []);
	const context = JSON.stringify(input.turn.context);
	for (const text of [
		"Selected message",
		"Selected authored plans.",
		"Wait for the plans.",
		"When should this return?",
		"Friday morning.",
	])
		assert.ok(context.includes(text), text);
	assert.doesNotMatch(context, /Sibling/);
	assert.deepEqual(await storedTurn(followup), {
		state: "answered",
		answered_by: "backup",
		answer: { ...clarification, sources: [], proposal: null },
	});
});

test("released expiry and cancellation leave the original step untouched", async () => {
	const note = await stepNote();
	const credential = await issue(owner);
	const claim = await readClaim(await claimHome(credential));
	assert.equal(
		(await complete(credential, { claim_id: claim.claim_id, kind: "started" }))
			.status,
		204,
	);
	await run((tx) => stopDocTurn(tx, owner, note.id));
	assert.equal((await submit(credential, claim.claim_id)).status, 404);
	assert.equal(
		(
			await complete(credential, {
				claim_id: claim.claim_id,
				kind: "cancelled",
			})
		).status,
		204,
	);
	assert.equal((await storedTurn(note.id)).state, "cancelled");
	const second = await storeHomeNote(note.binding, newText);
	const unreleased = await readClaim(await claimHome(credential));
	await expire(second.id);
	const next = await readClaim(await claimHome(credential));
	assert.equal(next.turn.id, second.id);
	assert.notEqual(next.claim_id, unreleased.claim_id);
	assert.equal(
		(await complete(credential, { claim_id: next.claim_id, kind: "started" }))
			.status,
		204,
	);
	await expire(second.id);
	assert.equal((await submit(credential, next.claim_id)).status, 404);
	assert.equal((await claimHome(credential)).status, 204);
	assert.equal((await storedTurn(second.id)).state, "failed");
	assert.equal(await stepWhat(note.step), initialText);
});

test("a valid-looking hold from a mixed request is refused without any effect", async () => {
	const note = await stepNote(
		"Schedule my reply for tomorrow and hold the step until Friday.",
	);
	const credential = await issue(owner);
	const { claim_id } = await readClaim(await claimHome(credential));
	assert.equal(
		(await complete(credential, { claim_id, kind: "started" })).status,
		204,
	);
	assert.equal(
		(
			await submit(credential, claim_id, {
				kind: "answer",
				action: { kind: "step", hold_until: "2099-12-18" },
			})
		).status,
		204,
	);
	const stored = await storedTurn(note.id);
	assert.equal(stored.answer.kind, "refusal");
	assert.equal(stored.answer.home_effect, undefined);
	assert.equal(
		(
			await db.query("select hold_until from next_step where id=$1", [
				note.step,
			])
		).rows[0]?.hold_until,
		null,
	);
});

test("a crash or a lease lost between the effect and completion rolls back the Home effect", async () => {
	const note = await stepNote();
	const credential = await issue(owner);
	const { claim_id } = await readClaim(await claimHome(credential));
	assert.equal(
		(await complete(credential, { claim_id, kind: "started" })).status,
		204,
	);
	const result = {
		claim_id,
		kind: "answered",
		provider: "claude",
		answer: action,
	} as const;
	await assert.rejects(
		run(async (tx) => {
			assert.equal(await finishDocTurn(tx, owner, result), 204);
			throw new Error("Simulated crash before commit");
		}),
		/Simulated crash/,
	);
	assert.equal(await stepWhat(note.step), initialText);
	await db.query(`create function test_expire_home_finish() returns trigger language plpgsql as $$
		begin
			update doc_turn set claim_until='-infinity' where claim_id='${claim_id}';
			return new;
		end $$;
		create trigger test_expire_home_finish after update of what on next_step
			for each row when (old.id='${note.step}') execute function test_expire_home_finish()`);
	try {
		assert.equal(await run((tx) => finishDocTurn(tx, owner, result)), 404);
		assert.equal(await stepWhat(note.step), initialText);
		assert.equal((await storedTurn(note.id)).state, "working");
	} finally {
		await db.query(
			"drop trigger test_expire_home_finish on next_step; drop function test_expire_home_finish()",
		);
	}
	assert.equal(await run((tx) => finishDocTurn(tx, owner, result)), 204);
	assert.equal(await stepWhat(note.step), newText);
});

test("a changed source at claim or completion settles privately without applying an action", async () => {
	for (const when of ["before claim", "after release"]) {
		const note = await stepNote();
		const credential = await issue(owner);
		const claim =
			when === "after release"
				? await readClaim(await claimHome(credential))
				: null;
		if (claim)
			assert.equal(
				(
					await complete(credential, {
						claim_id: claim.claim_id,
						kind: "started",
					})
				).status,
				204,
			);
		await run((tx) =>
			sql`update next_step set what='Partner changed the step.' where id=${note.step}`.execute(
				tx,
			),
		);
		if (claim)
			assert.equal((await submit(credential, claim.claim_id)).status, 204);
		else assert.equal((await claimHome(credential)).status, 204);
		assert.equal(await stepWhat(note.step), "Partner changed the step.");
		const { answer, state } = await storedTurn(note.id);
		assert.equal(state, "answered");
		assert.equal(answer.kind, "refusal");
		assert.equal(answer.home_effect, undefined);
	}
});
