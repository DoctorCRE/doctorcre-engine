import { AsyncLocalStorage } from "node:async_hooks";
import { type RawBuilder, sql, type Transaction } from "kysely";
import type {
	DealAudience,
	DealDraft,
	DecisionReview,
} from "../shared/doc-deal-decisions.ts";
import type { NudgeTarget } from "../shared/doc-watches.ts";
import { Refusal } from "./answer.ts";
import { heldEmails } from "./contact-holds.ts";
import {
	type PrepareDealEmail,
	readDealDigest,
	type ValidateDealSource,
} from "./doc-deal-contract.ts";
import {
	checkDocEmailDestination,
	draftRow,
	editDecisionDocEmail,
	saveDocEmailResult,
} from "./doc-email.ts";
import { docEmailValues } from "./doc-email-draft.ts";
import { claimGuidance } from "./doc-task-guidance.ts";
import { findUnfilledTemplateSlots } from "./email-templates/template.ts";
import { lockReplyReviewConversation } from "./home-email-thread.ts";
import { recordDocTurnChange } from "./live/doc-notices.ts";
import type { DB } from "./next-database.d.ts";
import { ACTING_USER } from "./next-save.ts";
import { SaveRefusal, sortedHash } from "./save.ts";

type Tx = Transaction<DB>;
type Source = Parameters<ValidateDealSource>[1];
type Phase = Parameters<ValidateDealSource>[3];
type Message = Parameters<PrepareDealEmail>[3];

const validation = new AsyncLocalStorage<ValidateDealSource>();
export const withDealMailValidation = <T>(
	validate: ValidateDealSource,
	run: () => T,
) => validation.run(validate, run);

const stale = { kind: "refused", reason: "source_changed" } as const;
const unavailable = {
	kind: "refused",
	reason: "recipient_unavailable",
} as const;
const needsReview = { kind: "refused", reason: "review_required" } as const;

async function dealRecipient(
	tx: Tx,
	source: Source,
	audience: DealAudience,
	fields: Message,
) {
	const roles =
		audience === "client"
			? ["client", "client_contact"]
			: ["listing_agent", "landlord_rep"];
	const query = tx
		.selectFrom("deal as d")
		.innerJoin("deal_state as s", "s.deal_id", "d.id")
		.innerJoin("deal_party as p", "p.deal_id", "d.id")
		.innerJoin("party_email as e", "e.party_id", "p.party_id")
		.select("d.name")
		.distinct()
		.where("d.id", "=", source.deal_id)
		.where("d.owner_user_id", "=", source.owner_user_id)
		.where("d.owner_user_id", "=", ACTING_USER)
		.where("s.cohort", "=", "open")
		.where("s.parked", "=", false)
		.where("p.party_id", "=", fields.recipient_party_id)
		.where("e.address", "=", fields.recipient);
	return (
		source.kind === "debrief" ? query : query.where("p.role", "in", roles)
	).executeTakeFirst();
}

export const prepareDealEmail: PrepareDealEmail = async (
	tx,
	source,
	audience,
	fields,
) => {
	if (audience !== (source.kind === "inbound" ? "client" : "broker"))
		return unavailable;
	const { lockDocQueue } = await import("./doc-queue.ts");
	await lockDocQueue(tx, source.owner_user_id);
	const content = docEmailValues.safeParse({
		recipients: [fields.recipient],
		subject: fields.subject,
		body: fields.body,
	});
	if (!content.success || findUnfilledTemplateSlots(content.data).length)
		return needsReview;
	const deal = await dealRecipient(tx, source, audience, fields);
	if (!deal) return unavailable;
	const id = crypto.randomUUID();
	const conversation_id = crypto.randomUUID();
	const draft = { kind: "doc_email", turn_id: id, version: 1 } as const;
	const verdict = await validation.getStore()?.(tx, source, draft, "edit");
	if (!verdict) return needsReview;
	if (verdict.kind === "refused") return verdict;
	if (verdict.audience !== audience || verdict.recipient !== fields.recipient)
		return unavailable;

	const context = { kind: "deal" as const, id: source.deal_id };
	const key = `deal:${context.id}`;
	const question = "Prepare this deal email for review.";
	const guidance = await claimGuidance(tx, context);
	const { DocAnswerRefusal, validateDocAnswerAsync } = await import(
		"./doc-tools.ts"
	);
	let answer: Awaited<ReturnType<typeof validateDocAnswerAsync>>;
	try {
		answer = await validateDocAnswerAsync(
			tx,
			{
				kind: "answer",
				text: "Review the email draft.",
				sources: [key],
				proposal: { kind: "new_email", source: key, ...content.data },
			},
			{
				reads: 1,
				record_reads: [key],
				sources: {
					[key]: {
						ref: context,
						label: deal.name,
						href: `/deals/${context.id}`,
					},
				},
			},
			{
				question: `${question}
${fields.subject}
${fields.body}`,
				context,
				readOnly: false,
				tourDeal: undefined,
			},
		);
	} catch (error) {
		if (!(error instanceof DocAnswerRefusal)) throw error;
		switch (error.body.error) {
			case "representation_unconfirmed":
				return { kind: "refused", reason: "representation_required" };
			case "template_required":
				return { kind: "refused", reason: "template_required" };
			default:
				return needsReview;
		}
	}
	if (answer.proposal?.kind !== "new_email") return needsReview;
	await sql`savepoint prepare_deal_email`.execute(tx);
	await tx
		.insertInto("doc_conversation")
		.values({ id: conversation_id, owner_user_id: ACTING_USER })
		.execute();
	await tx
		.insertInto("doc_turn")
		.values({
			id,
			conversation_id,
			owner_user_id: ACTING_USER,
			position: 1,
			idempotency_key: crypto.randomUUID(),
			request_hash: sortedHash({ source, audience, fields }),
			question,
			context,
			state: "answered",
			answer: { ...answer, guidance_digest: guidance.digest },
			answered_by: null,
		})
		.execute();
	await saveDocEmailResult(tx, { id, conversation_id }, answer.proposal);
	const row = await draftRow(tx, id);
	if (
		!row ||
		(await checkDocEmailDestination(tx, row, content.data.recipients))
	) {
		await sql`rollback to savepoint prepare_deal_email`.execute(tx);
		await sql`release savepoint prepare_deal_email`.execute(tx);
		return unavailable;
	}
	await sql`release savepoint prepare_deal_email`.execute(tx);
	recordDocTurnChange(tx, id, "answered");
	return { kind: "prepared", conversation_id, draft };
};

const draftId = (draft: DealDraft) =>
	draft.kind === "reply" ? draft.id : draft.turn_id;
const versionOf = (draft: DealDraft) =>
	draft.kind === "reply" ? draft.revision : draft.version;

async function draftBinding(tx: Tx, draft: DealDraft, owner: string) {
	const id = draftId(draft);
	const decision = await tx
		.selectFrom("doc_deal_decision")
		.select(["activity_id", "deal_id", "basis_hash", "owner_user_id"])
		.where("owner_user_id", "=", owner)
		.where(draft.kind === "reply" ? "reply_id" : "client_turn_id", "=", id)
		.executeTakeFirst();
	if (decision)
		return {
			audience: draft.kind === "reply" ? "broker" : "client",
			source: {
				kind: "inbound",
				...decision,
				digest: decision.basis_hash ?? "",
			},
		} as const;
	if (draft.kind === "reply") return mailNudgeBinding(tx, draft, owner);
	const nudge = await tx
		.selectFrom("doc_nudge_draft")
		.selectAll()
		.where("owner_user_id", "=", owner)
		.where("draft_turn_id", "=", id)
		.executeTakeFirst();
	if (
		nudge &&
		(nudge.target.startsWith("stalled:") ||
			nudge.target.startsWith("deadline:"))
	)
		return {
			audience: "broker",
			source: {
				kind: "nudge",
				deal_id: nudge.deal_id,
				owner_user_id: owner,
				target: nudge.target as NudgeTarget,
				digest: nudge.basis_hash,
			},
		} as const;
	const line = await tx
		.selectFrom("doc_debrief_draft as l")
		.innerJoin("doc_turn as t", "t.id", "l.debrief_id")
		.innerJoin("doc_email_draft as d", "d.id", "l.draft_turn_id")
		.select([
			"d.target_id",
			"t.confirmation_key",
			"l.debrief_id",
			"l.line_id",
			"l.stop_ids",
			"l.recipient_party_id",
			"l.recipient",
			"l.subject",
			"l.body",
		])
		.where("l.owner_user_id", "=", owner)
		.where("l.draft_turn_id", "=", id)
		.executeTakeFirst();
	if (!line) return;
	const { target_id, confirmation_key, debrief_id, ...reviewed } = line;
	return {
		audience: "broker",
		source: {
			kind: "debrief",
			deal_id: target_id,
			owner_user_id: owner,
			debrief_id,
			confirmation_id: confirmation_key ?? "",
			line_id: reviewed.line_id,
			line_hash: sortedHash(reviewed),
		},
	} as const;
}

async function mailNudgeBinding(
	tx: Tx,
	draft: Extract<DealDraft, { kind: "reply" }>,
	owner: string,
) {
	const {
		rows: [source],
	} = await sql<{
		activity_id: string;
		deal_id: string;
		recipient: string | null;
		bound: boolean;
	}>`
		select r.email_activity_id as activity_id, d.deal_id, (
			select min(a.address::text) from email_recipient a
			where a.activity_id = r.email_activity_id and a.kind = 'to'
				and not exists (select from party_email pe join app_user u on u.id = pe.party_id
					where pe.address = a.address and u.is_account_partner)
			having count(*) = 1
		) as recipient, c.matches as bound
		from reply_draft r
		join lateral (
			select a.deal_id from activity_about a where a.activity_id = r.email_activity_id and a.deal_id is not null
			union
			select (h.record->>'deal_id')::uuid from change h where h.table_name = 'activity_about'
				and h.action = 'delete' and h.record @> jsonb_build_object('activity_id',r.email_activity_id)
				and h.record->>'deal_id' is not null
		) d on true
		cross join lateral doc_nudge_controls(d.deal_id, 'thread:' || r.email_activity_id, statement_timestamp(), r.id, null, null) c
		where r.id = ${draft.id} and r.owner_user_id = ${owner} and r.proposed_by_job = 'follow_up_draft'
			and (c.matches or c.disposition = 'drafted')
		order by c.matches desc, d.deal_id
		limit 1
	`.execute(tx);
	if (!source) return;
	const target = `thread:${source.activity_id}` as const;
	const deal_id = source.deal_id;
	const digest =
		source.recipient &&
		(await readDealDigest(tx, {
			kind: "nudge",
			deal_id,
			target,
			recipient: source.recipient,
		}));
	const {
		rows: [controls],
	} = await sql<{ matches: boolean; current: boolean }>`
		select matches, (matches and not paused and not ended and not snoozed) as current
		from doc_nudge_controls(${deal_id}::uuid,${target},statement_timestamp(),${draft.id}::uuid,${digest},${source.recipient})
		limit 1
	`.execute(tx);
	if (!source.bound && !controls?.matches) return;
	return {
		audience: "broker",
		source: {
			kind: "nudge",
			deal_id,
			owner_user_id: owner,
			target,
			digest: controls?.current ? (digest ?? "") : "",
		},
	} as const;
}

export function noRecipientHold(recipient: string) {
	return sql<boolean>`not exists (${heldEmails([recipient])})`;
}

export async function checkDecisionDraft(
	tx: Tx,
	draft: DealDraft,
	owner: string,
	phase: Phase,
	recipients?: readonly string[],
) {
	const binding = await draftBinding(tx, draft, owner);
	if (!binding) return { kind: "independent" } as const;
	const { source, audience } = binding;
	const verdict = ("digest" in source ? source.digest : source.confirmation_id)
		? ((await validation.getStore()?.(tx, source, draft, phase)) ?? needsReview)
		: stale;
	if (verdict.kind === "refused") return verdict;
	if (
		verdict.audience !== audience ||
		(recipients &&
			(recipients.length !== 1 || recipients[0] !== verdict.recipient))
	)
		return unavailable;
	const {
		rows: [contact],
	} = await sql<{
		allowed: boolean;
	}>`select ${noRecipientHold(verdict.recipient)} as allowed`.execute(tx);
	return contact?.allowed ? verdict : unavailable;
}

export function decisionDraftRefusal(
	result: Awaited<ReturnType<typeof checkDecisionDraft>>,
	draft: DealDraft,
) {
	return result.kind === "refused"
		? new Refusal(409, "draft_changed", {
				reason: result.reason,
				version: versionOf(draft),
			})
		: null;
}

export async function reviewDecisionCopies(tx: Tx, match: RawBuilder<boolean>) {
	return tx
		.updateTable("reply_draft_release")
		.set({
			review_required_at: sql<string>`clock_timestamp()`,
			claim_token: null,
			claim_expires_at: null,
		})
		.where(match)
		.where("mailbox_user_id", "=", ACTING_USER)
		.where("outcome", "=", "pending")
		.where("cancelled_at", "is", null)
		.where("dispatched_at", "is", null)
		.where("review_required_at", "is", null)
		.executeTakeFirst();
}

export type ReviewedMessage =
	| DecisionReview["drafts"][number]
	| {
			draft: DealDraft;
			audience: DealAudience;
			subject?: never;
			body?: never;
	  };
export async function editDecisionDraft(
	tx: Tx,
	line: ReviewedMessage,
	saveReplyText: typeof import("./reply-draft-store.ts").saveReviewedReplyText,
) {
	const { draft, subject, body } = line;
	const id = draftId(draft);
	const { owner } = await tx
		.selectNoFrom(ACTING_USER.as("owner"))
		.executeTakeFirstOrThrow();
	const binding = owner && (await draftBinding(tx, draft, owner));
	if (!binding || binding.audience !== line.audience)
		throw new SaveRefusal(new Refusal(404, "not_found"));
	if (
		subject !== undefined &&
		!docEmailValues
			.pick({ subject: true, body: true })
			.safeParse({ subject, body }).success
	)
		throw new SaveRefusal(new Refusal(400, "invalid_field_value"));
	if (draft.kind === "doc_email")
		return editDecisionDocEmail(
			tx,
			draft,
			subject === undefined ? undefined : { subject, body },
		);
	if (binding.source.kind !== "inbound")
		throw new SaveRefusal(new Refusal(404, "not_found"));
	await lockReplyReviewConversation(tx, binding.source.activity_id);
	const row = await tx
		.selectFrom("reply_draft")
		.selectAll()
		.where("id", "=", id)
		.where("owner_user_id", "=", owner)
		.forUpdate()
		.executeTakeFirst();
	if (!row) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (row.revision !== draft.revision)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { version: row.revision }),
		);
	if (row.status === "pending" && subject !== undefined) {
		await saveReplyText(tx, row, {
			version: draft.revision,
			subject,
			body,
		});
		return;
	}
	if (
		row.status === "pending" ||
		(subject !== undefined && (subject !== row.subject || body !== row.body))
	)
		throw new SaveRefusal(new Refusal(409, "draft_changed"));
	await reviewDecisionCopies(
		tx,
		sql<boolean>`home_draft_id = ${id}::uuid and approved_revision = ${draft.revision}`,
	);
}
