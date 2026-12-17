import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { Compose, Question } from "../shared/doc-writing.ts";
import { Refusal } from "./answer.ts";
import { docEmailValues, targetRef } from "./doc-email-draft.ts";
import { emailDeals } from "./doc-knowledge-gates.ts";
import { docEvidenceAccess, replyTarget } from "./doc-reply-evidence.ts";
import {
	emailInput,
	question,
	rewriteText,
	validCopy,
} from "./doc-rewrite-prompt.ts";
import type { compositionSources, DocClaimState } from "./doc-tools.ts";
import {
	firstReply,
	mandatoryTemplate,
	newEmail,
	replySource,
} from "./doc-writing.ts";
import { lockReplyReviewConversation } from "./home-email-thread.ts";
import { nextTransaction, setNextReadViewer } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { SaveRefusal, sortedHash } from "./save.ts";
import {
	checkWeeklyText,
	type WeeklyComposition,
	type WeeklyContext,
	weeklyWriting,
} from "./weekly-call/composition.ts";

type Tx = Transaction<DB>;
const target = z.strictObject({
	kind: z.literal("email"),
	id: z.guid().lowercase(),
	workflow: z.literal("email_reply"),
});
const recipient = docEmailValues.shape.recipients.element;
const record = targetRef.strict();
export const compose = z.strictObject({
	idempotency_key: z.guid().lowercase(),
	target: z.union([target, record.extend({ recipient })]),
	instruction: emailInput.shape.instruction,
}) satisfies z.ZodType<Compose>;
export const workbench = target.extend({
	email_workbench: z.strictObject({ basis: z.string() }),
});
export const compositionContext = z.union([
	workbench,
	record.extend({
		email_workbench: z.strictObject({ basis: z.string(), recipient }),
	}),
]);
type Context = z.infer<typeof compositionContext>;
const missing = new Refusal(404, "not_found");
const changed = new Refusal(409, "draft_changed");
const unsafe = new Refusal(422, "invalid_field_value");

async function pending(tx: Tx, owner: string, id: string) {
	const { rows } = await sql<{ id: string; status: string }>`
		select d.id, d.status from reply_draft d
		join email e on e.activity_id = d.email_activity_id
		join email_mailbox m on m.activity_id = e.activity_id and m.user_id = d.owner_user_id
		where d.owner_user_id = ${owner}
		and (e.activity_id = ${id}
			or (d.status = 'pending' and e.conversation_id = (select conversation_id from email where activity_id = ${id})))
		limit 2`.execute(tx);
	if (rows.length > 1 || rows.some((d) => d.status !== "pending"))
		return changed;
	return rows[0]?.id ?? null;
}

export async function offerReply(tx: Tx, owner: string, id: string) {
	const source = await replySource(tx, owner, id);
	if (
		source instanceof Refusal ||
		!source.latest ||
		!source.exact.authored ||
		(await emailDeals(tx, id)).length > 1
	)
		throw new SaveRefusal(missing);
	const draft_id = await pending(tx, owner, id);
	if (draft_id instanceof Refusal) throw new SaveRefusal(missing);
	return {
		sender: source.sender,
		cc: source.cc,
		ask: source.exact.authored,
		draft_id,
	};
}

const questions: Record<Question["need"], string> = {
	time: "What time should I include?",
	amount: "What amount should I use?",
	recipient: "Who is this for?",
	commitment: "What can I promise?",
	context: "What should the email say?",
};
function clarification(need: Question["need"]) {
	return {
		kind: "clarification",
		text: questions[need],
		sources: [],
		proposal: null,
	};
}

export async function prepareComposition(
	tx: Tx,
	owner: string,
	{ target, instruction }: Compose | WeeklyComposition,
) {
	if (target.kind === "weekly_update") {
		const { id, revision, facts } = target;
		const current = await weeklyWriting(tx, owner, target, instruction);
		if (current instanceof Refusal) throw new SaveRefusal(current);
		if (current.clarify) throw new SaveRefusal(changed);
		return {
			context: {
				kind: target.kind,
				id,
				email_workbench: { basis: current.basis, revision, facts },
			} satisfies WeeklyContext,
			answer: null,
		};
	}
	if (target.kind !== "email") {
		const { recipient, ...ref } = target;
		const current = await newEmail(tx, owner, ref, recipient, instruction);
		if (current instanceof Refusal) throw new SaveRefusal(current);
		return {
			context: { ...ref, email_workbench: { basis: current.basis, recipient } },
			answer: current.clarify ? clarification("context") : null,
		};
	}
	await lockReplyReviewConversation(tx, target.id);
	const current = await firstReply(tx, owner, target, instruction);
	if (current instanceof Refusal) throw new SaveRefusal(current);
	if (await pending(tx, owner, target.id)) throw new SaveRefusal(changed);
	return {
		context: { ...target, email_workbench: { basis: current.basis } },
		answer: current.clarify ? clarification("context") : null,
	};
}

async function resolveComposition(
	tx: Tx,
	owner: string,
	context: Context,
	instruction: string,
	claim = false,
) {
	const current =
		context.kind === "email"
			? await firstReply(
					tx,
					owner,
					{ kind: "email", id: context.id, workflow: context.workflow },
					instruction,
					claim,
				)
			: await newEmail(
					tx,
					owner,
					{ kind: context.kind, id: context.id },
					context.email_workbench.recipient,
					instruction,
					claim,
				);
	if (current instanceof Refusal) return current;
	if (current.clarify || current.basis !== context.email_workbench.basis)
		return changed;
	return current;
}

async function resolveWeekly(
	tx: Tx,
	owner: string,
	{ id, email_workbench: { basis, revision, facts } }: WeeklyContext,
	instruction: string,
	claim = false,
) {
	const current = await weeklyWriting(
		tx,
		owner,
		{ id, revision, facts },
		instruction,
		claim,
	);
	if (current instanceof Refusal) return current;
	return current.clarify || current.basis !== basis ? changed : current;
}

// A weekly copy locks its prepared projection, so it resolves in the claim's own transaction.
export async function claimComposition(
	tx: Tx,
	register: typeof compositionSources,
	writer: string,
	owner: string,
	context: Context | WeeklyContext,
	instruction: string,
) {
	if (context.kind === "weekly_update") {
		const current = await resolveWeekly(tx, owner, context, instruction, true);
		if (current instanceof Refusal) return current;
		const state = await register(
			tx,
			{ record: current.source },
			current.guidance,
		);
		return state ? { state, writing: current.writing } : changed;
	}
	return nextTransaction(writer, "job", async (tx) => {
		await setNextReadViewer(tx, owner);
		const current = await resolveComposition(
			tx,
			owner,
			context,
			instruction,
			true,
		);
		if (current instanceof Refusal) return current;
		const state = await register(
			tx,
			"mail" in current
				? { mail: current.mail, deals: current.deals.ids }
				: { record: current.source },
			current.guidance,
		);
		if (!state) return changed;
		return { state, writing: current.writing };
	});
}

export async function composeAnswer(
	tx: Tx,
	owner: string,
	context: Context | WeeklyContext,
	instruction: string,
	state: DocClaimState,
	value: unknown,
) {
	if (context.kind === "weekly_update")
		return weeklyAnswer(tx, owner, context, instruction, state, value);
	const answer = z.union([question, rewriteText]).safeParse(value).data;
	if (!answer) return;
	if (context.kind === "email")
		await lockReplyReviewConversation(tx, context.id);
	const current = await resolveComposition(tx, owner, context, instruction);
	if (current instanceof Refusal) return current;
	if ("need" in answer) return clarification(answer.need);
	if (!validCopy(answer, current.writing.facts)) return;
	if (context.kind !== "email")
		return {
			kind: "answer",
			text: "Review the new email.",
			sources: Object.keys(state.sources),
			proposal: {
				kind: "new_email",
				source: context.kind + ":" + context.id,
				recipients: [context.email_workbench.recipient],
				...answer,
			},
		};
	const evidence = Object.values(state.sources).map((source) => ({
		...source.ref,
		...(source.ref.kind === "knowledge" &&
			"version" in source && { version: source.version }),
	}));
	return {
		kind: "answer",
		text: "Review the reply.",
		sources: Object.keys(state.sources),
		proposal: {
			kind: "reply_draft",
			source: "email:" + context.id,
			...answer,
			basis: {
				reason: "You asked for a reply to the selected email.",
				evidence,
			},
		},
	};
}

// A question, an unsafe copy or a changed basis fails the turn, so no draft is saved.
async function weeklyAnswer(
	tx: Tx,
	owner: string,
	context: WeeklyContext,
	instruction: string,
	state: DocClaimState,
	value: unknown,
) {
	const current = await resolveWeekly(tx, owner, context, instruction);
	if (current instanceof Refusal) return current;
	const copy = checkWeeklyText(current.units, value);
	if (!copy) return unsafe;
	return {
		kind: "answer",
		text: "Review the new email.",
		sources: Object.keys(state.sources),
		proposal: {
			kind: "new_email",
			source: "deal:" + current.deal_id,
			recipients: [current.recipient],
			...copy,
		},
	};
}

export async function checkReplyEdits(
	tx: Tx,
	owner: string,
	context: Context,
	instruction: string,
	edits: unknown,
) {
	const copy = rewriteText
		.extend({ rewrite_id: z.guid().nullish() })
		.safeParse(edits).data;
	if (!copy) throw new SaveRefusal(new Refusal(400, "invalid_field_value"));
	await lockReplyReviewConversation(tx, context.id);
	const current = await resolveComposition(tx, owner, context, instruction);
	if (current instanceof Refusal) throw new SaveRefusal(current);
	if (
		!validCopy(copy, current.writing.facts) ||
		(await mandatoryTemplate(tx, context.id, copy, instruction))
	)
		throw new SaveRefusal(new Refusal(422, "invalid_field_value"));
}

export async function proposalBasis(
	tx: Tx,
	owner: string,
	turn_id: string,
	input: z.infer<typeof emailInput>,
	claim: boolean,
) {
	const turn = await tx
		.selectFrom("doc_turn")
		.select([
			"context",
			"question",
			"answer",
			"confirmation_key",
			"share_sources",
		])
		.where("id", "=", turn_id)
		.where("owner_user_id", "=", owner)
		.where("state", "=", "answered")
		.executeTakeFirst();
	const context = workbench.safeParse(turn?.context).data;
	if (!turn || !context || replyTarget(turn.answer) !== context.id)
		return missing;
	if (turn.confirmation_key) return changed;
	if (!(await docEvidenceAccess(tx, owner, turn)).safe) return missing;
	const current = await resolveComposition(tx, owner, context, turn.question);
	if (current instanceof Refusal) return current;
	const { email_workbench: _stamp, ...source } = context;
	const revised = await firstReply(tx, owner, source, input.instruction, claim);
	if (revised instanceof Refusal) return revised;
	const { instruction, ...copy } = input;
	const writing = {
		...revised.writing,
		facts: {
			...revised.writing.facts,
			required: [
				...new Set([
					...current.writing.facts.required,
					...revised.writing.facts.required,
				]),
			],
		},
		mode: "rewrite" as const,
		current: copy,
	};
	return {
		ref: undefined,
		sourceId: context.id,
		writing,
		clarify: revised.clarify,
		stamp: {
			basis: sortedHash({
				turn_id,
				basis: current.basis,
				revised: revised.basis,
			}),
			scope: "proposal",
		},
	};
}
