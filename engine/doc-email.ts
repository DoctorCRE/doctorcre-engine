import type { Context } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { DealDraft } from "../shared/doc-deal-decisions.ts";
import { Refusal } from "./answer.ts";
import {
	type AttachmentEnv,
	checkedAttachments,
	type ReplyAttachment,
} from "./attachments.ts";
import { heldEmails } from "./contact-holds.ts";
import type { JsonObject } from "./database.d.ts";
import {
	isClauseCommentsUnavailable,
	projectClauseEmailDraftComments,
} from "./deals/document-comments.ts";
import {
	checkDecisionDraft,
	decisionDraftRefusal,
	reviewDecisionCopies,
} from "./doc-deal-mail.ts";
import {
	createDocEmailDraft,
	type DocEmailDraft,
	docEmailValues,
	draftRow,
	emailRecord,
	lockDraftAdvisory,
	targetRef,
	uuid,
} from "./doc-email-draft.ts";
import { playbookChoiceField } from "./doc-playbook-choice.ts";
import { learnDraft } from "./doc-preference-learning.ts";
import { currentProposalGuidance } from "./doc-task-guidance.ts";
import { findUnfilledTemplateSlots } from "./email-templates/template.ts";
import { type SendOutcome, sendOutcome } from "./home-email-thread.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave } from "./next-door.ts";
import { ACTING_USER } from "./next-save.ts";
import { otherPartnerEmail, readOtherPartnerEmail } from "./partner-email.ts";
import { type ReplySenderBindings, senderHold } from "./reply-sender.ts";
import { SaveRefusal, sortedHash } from "./save.ts";
import { isArguments } from "./save-door.ts";
import { readVendorOutreach, vendorOutreachReadiness } from "./vendors/read.ts";
import {
	bindWeeklyUpdateWork,
	checkWeeklyDraftApproval,
	checkWeeklyDraftEdit,
	checkWeeklyRewrite,
	findWeeklyUpdateForDraft,
	settleWeeklyWorkApproved,
} from "./weekly-call/review.ts";

export { createDocEmailDraft, type DocEmailDraft, docEmailValues, draftRow };

const version = z.int().positive().max(2147483647);
const edits = docEmailValues
	.partial()
	.refine((value) => Object.keys(value).length > 0);
const approval = docEmailValues.extend({
	cc: docEmailValues.shape.recipients.element,
});
const emailField = z.enum(["recipients", "subject", "body"]);
const docEmailRevision = z.strictObject({
	draft_id: uuid,
	version,
	fields: z
		.array(emailField)
		.min(1)
		.max(3)
		.refine((list) => new Set(list).size === list.length),
});
type Revision = z.infer<typeof docEmailRevision>;
const docEmailSkill = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("deal"),
		id: uuid,
		skill: z.literal("requirement_email"),
	}),
	z.object({
		kind: z.literal("lead"),
		id: uuid,
		skill: z.literal("lead_outreach"),
	}),
	z.object({
		kind: z.literal("vendor"),
		id: uuid,
		skill: z.literal("vendor_outreach"),
	}),
]);
export const docEmailContext = docEmailSkill.and(
	z.object({ email_revision: docEmailRevision, ...playbookChoiceField }),
);

export const documentIds = z
	.array(uuid)
	.max(10)
	.refine((list) => new Set(list).size === list.length);
const newEmail = docEmailValues.extend({
	kind: z.literal("new_email"),
	source: z.string().optional(),
	target: z.unknown().optional(),
	document_ids: documentIds.optional(),
});
const reviseEmail = edits.safeExtend({ kind: z.literal("new_email_revision") });
const storedNewEmail = newEmail.omit({ source: true, target: true }).extend({
	target: z.object({ ref: targetRef, label: z.string(), href: z.string() }),
});
export const newDocEmailResult = (payload: unknown) =>
	storedNewEmail.safeParse(payload).data;
// A chat with no skill or revision in its context may still propose a one-off email to a record it read.
const chatContext = (context: unknown) =>
	context == null ||
	(typeof context === "object" &&
		!("skill" in context) &&
		!("email_revision" in context));

export function validateDocEmail(
	payload: unknown,
	context: unknown,
	source: (key: unknown) => { ref: { kind: string } } | undefined,
) {
	const proposalKind = isArguments(payload) ? payload.kind : undefined;
	if (proposalKind === "new_email_revision") {
		const update = reviseEmail.parse(payload);
		const revision = docEmailContext.safeParse(context).data?.email_revision;
		const { kind, ...changes } = update;
		if (
			revision &&
			Object.keys(changes).length &&
			Object.keys(changes).every((key) =>
				revision.fields.some((field) => field === key),
			)
		)
			return { kind, ...changes };
	} else if (proposalKind === "new_email") {
		const proposal = newEmail.parse(payload);
		const skill = docEmailSkill.safeParse(context).data;
		const allowed = skill
			? !docEmailContext.safeParse(context).success
			: chatContext(context);
		if (allowed) {
			const { source: key, target: candidate, ...content } = proposal;
			const target = storedNewEmail.shape.target.safeParse(
				source(key ?? candidate),
			).data;
			const read = (content.document_ids ?? []).every(
				(id) => source(`document:${id}`)?.ref.kind === "document",
			);
			if (
				target &&
				read &&
				(!skill ||
					(target.ref.kind === skill.kind && target.ref.id === skill.id))
			)
				return { ...content, target };
		}
	}
	throw new Error(
		"A Doc email needs its exact skill or a target and documents read this turn, or the requested revision fields",
	);
}

const fail = (
	status: 404 | 409,
	error: Refusal["error"],
	details?: JsonObject,
): never => {
	throw new SaveRefusal(new Refusal(status, error, details));
};

export function requireFilledEmail(
	content: Parameters<typeof findUnfilledTemplateSlots>[0],
	version: number,
) {
	const slots = findUnfilledTemplateSlots(content);
	if (slots.length)
		fail(409, "invalid_field_value", {
			error: "unfilled_template_slots",
			hint: "Fill the listed template slots before approving.",
			slots,
			version,
		});
}

const exactVersion = (draft: DocEmailDraft, wanted: number) => {
	if (draft.version !== wanted)
		fail(409, "version_conflict", { version: draft.version });
	if (draft.approval_id) fail(409, "draft_changed", { version: draft.version });
};

async function lockDraft(tx: Transaction<DB>, id: string) {
	await lockDraftAdvisory(tx, id);
	const draft = await draftRow(tx, id);
	return draft ?? fail(404, "not_found");
}

export async function requireDocEmailRevision(
	tx: Transaction<DB>,
	context: z.infer<typeof docEmailContext>,
	conversation: string,
	result?: { recipients: string[] | undefined },
) {
	const revision = context.email_revision;
	const draft = await lockDraft(tx, revision.draft_id);
	if (
		draft.conversation_id !== conversation ||
		draft.target_kind !== context.kind ||
		draft.target_id !== context.id
	)
		fail(404, "not_found");
	exactVersion(draft, revision.version);
	if (await findWeeklyUpdateForDraft(tx, draft.id))
		fail(409, "draft_changed", {
			reason: "weekly_review_required",
			version: draft.version,
		});
	const ref = {
		kind: "doc_email",
		turn_id: draft.id,
		version: draft.version,
	} as const;
	const checked = await checkDecisionDraft(
		tx,
		ref,
		draft.owner_user_id,
		result ? "result" : "claim",
		result?.recipients ?? draft.recipients,
	);
	const refusal = decisionDraftRefusal(checked, ref);
	if (refusal) throw new SaveRefusal(refusal);
	return draft;
}

export async function docEmailRevisionInput(
	tx: Transaction<DB>,
	revision: Revision,
) {
	const draft = await draftRow(tx, revision.draft_id);
	if (!draft || draft.approval_id || draft.version !== revision.version)
		return revision;
	const { recipients, subject, body } = draft;
	return { ...revision, recipients, subject, body };
}

export async function saveDocEmailResult(
	tx: Transaction<DB>,
	turn: { id: string; conversation_id: string },
	payload: unknown,
) {
	const proposal = newDocEmailResult(payload);
	if (!proposal) return;
	const {
		target: { ref },
		kind: _kind,
		...fields
	} = proposal;
	await createDocEmailDraft(tx, turn, ref, fields);
	await bindWeeklyUpdateWork(tx, turn, fields);
}

export async function applyDocEmailRevision(
	tx: Transaction<DB>,
	turn: { conversation_id: string; context: unknown },
	payload: unknown,
) {
	const proposal = reviseEmail.safeParse(payload).data;
	if (!proposal) return true;
	const context = docEmailContext.safeParse(turn.context).data;
	if (!context) return false;
	const { kind: _kind, ...changes } = proposal;
	const draft = await requireDocEmailRevision(
		tx,
		context,
		turn.conversation_id,
		{
			recipients: changes.recipients,
		},
	).catch((error: unknown) => {
		if (error instanceof SaveRefusal) return null;
		throw error;
	});
	if (!draft) return false;
	await tx
		.updateTable("doc_email_draft")
		.set({ ...changes, version: draft.version + 1 })
		.where("id", "=", draft.id)
		.execute();
	return true;
}

type Copy = SendOutcome & {
	recipient: string;
	refusal_reason: string | null;
	review_required_at: string | null;
};
type Card = Omit<
	DocEmailDraft,
	"owner_user_id" | "approval_id" | "plan_line_key" | "document_ids"
> & {
	mailbox_user_id: string;
	unavailable?: true;
	approved: boolean;
	cc: string | null;
	attachments: { document_id: string; name: string; bytes: number }[];
	copies: Copy[];
};
export async function readDocEmailCards(
	tx: Transaction<DB>,
	turnIds: string[],
) {
	if (!turnIds.length) return new Map<string, Card>();
	const { rows } = await sql<
		Card & { original_subject: string | null; original_body: string | null }
	>`
		select d.id, d.conversation_id, d.owner_user_id as mailbox_user_id,
			d.target_kind, d.target_id, d.recipients::text[], d.subject, d.body, d.version,
			t.answer #>> '{proposal,subject}' original_subject, t.answer #>> '{proposal,body}' original_body,
			d.approval_id is not null as approved,
			case when d.approval_id is null then ${otherPartnerEmail(sql.ref("d.owner_user_id"))} end as cc,
			coalesce((
				select jsonb_agg(jsonb_build_object('document_id', doc.id, 'name', doc.name, 'bytes', doc.bytes)
					order by attached.position)
				from unnest(d.document_ids) with ordinality attached(id, position)
				join document doc on doc.id = attached.id
			), '[]'::jsonb) as attachments,
			coalesce((
				select jsonb_agg(${sendOutcome()} || jsonb_build_object(
					'recipient', recipient.address, 'refusal_reason', release.doc_refusal_reason,
					'review_required_at', release.review_required_at)
					order by recipient.position)
				from unnest(d.recipients) with ordinality recipient(address, position)
				join lateral (
					select * from reply_draft_release r
					where r.doc_email_draft_id = d.id and r.manifest ->> 'to' = recipient.address
					order by r.approved_revision desc limit 1
				) release on true
			), '[]'::jsonb) as copies
		from doc_email_draft d join doc_turn t on t.id = d.id
		where d.id = any(${turnIds}::uuid[]) and d.owner_user_id = ${ACTING_USER}
	`.execute(tx);
	const cards = new Map<string, Card>();
	for (const { original_subject, original_body, ...card } of rows) {
		cards.set(card.id, card);
		if (card.target_kind !== "deal") continue;
		const verdict = await checkDecisionDraft(
			tx,
			{ kind: "doc_email", turn_id: card.id, version: card.version },
			card.mailbox_user_id,
			"edit",
			card.recipients,
		);
		if (verdict.kind !== "refused") continue;
		card.unavailable = true;
		if (card.subject === original_subject) card.subject = "";
		if (card.body === original_body) card.body = "";
	}
	return cards;
}

export async function readDocEmailCard(tx: Transaction<DB>, id: string) {
	return (await readDocEmailCards(tx, [id])).get(id) ?? fail(404, "not_found");
}

export async function checkDocEmailDestination(
	tx: Transaction<DB>,
	draft: DocEmailDraft,
	recipients: string[],
) {
	const {
		rows: [destination],
	} = await sql<{ live: boolean; known: boolean; workbench: boolean }>`
		select doc_email_destination(d) as live,
			exists(select from doc_turn t where t.id = d.id and t.context ? 'email_workbench') as workbench,
			doc_email_known_recipients(d, ${recipients}::text[]) is true as known
		from doc_email_draft d where id = ${draft.id}
	`.execute(tx);
	if (!destination?.live) return { reason: "destination_unavailable" };
	if (!destination.known)
		return { reason: "recipient_blocked", hold_reason: null };
	if (destination.workbench)
		return checkWorkbenchRecipients(tx, draft, recipients);
	if (draft.target_kind === "deal") {
		const comments = await projectClauseEmailDraftComments(tx, draft.id);
		if (comments && isClauseCommentsUnavailable(comments))
			return { reason: "destination_unavailable" };
	}
	if (draft.target_kind === "vendor") {
		const vendor = await readVendorOutreach(tx, draft.target_id);
		if (!vendor) return { reason: "destination_unavailable" };
		const { eligible_contacts } = vendorOutreachReadiness(vendor);
		if (
			recipients.some(
				(address) => !eligible_contacts.some(({ email }) => email === address),
			)
		)
			return {
				reason: "recipient_blocked",
				hold_reason: vendor.firm_hold
					? vendor.firm_hold.reason
					: (vendor.contacts.find(
							({ email, hold_reason }) =>
								hold_reason && recipients.includes(email),
						)?.hold_reason ?? null),
			};
	}
	const {
		rows: [held],
	} = await recipientHolds(draft, recipients).execute(tx);
	return held
		? { reason: "recipient_blocked", hold_reason: held.reason }
		: null;
}

async function checkWorkbenchRecipients(
	tx: Transaction<DB>,
	draft: DocEmailDraft,
	recipients: string[],
) {
	const ref = targetRef.parse({ kind: draft.target_kind, id: draft.target_id });
	const record = await emailRecord(tx, draft.owner_user_id, ref);
	if (!record) return { reason: "destination_unavailable" };
	if (
		!record.cc ||
		recipients.some(
			(address) => !record.contacts.some((c) => c.address === address),
		)
	)
		return { reason: "recipient_blocked", hold_reason: null };
	return null;
}

export function recipientHolds(
	draft: Pick<DocEmailDraft, "target_kind" | "target_id">,
	recipients: string[],
) {
	return sql<{ reason: string | null }>`
		with parties as (
			select party_id from party_email where address = any(${recipients}::text[])
			union select ${draft.target_id}::uuid where ${draft.target_kind} <> 'deal'
		), direct_hold as (
			select case when visible.id is not null then h.reason end as reason
			from active_do_not_contact h
			left join party visible on visible.id = h.party_id
			where h.party_id in (
				select party_id from parties
				union select company_id from party_company link join parties p on p.party_id = link.person_id
				where (started_on is null or started_on <= current_date) and (ended_on is null or ended_on > current_date)
			) order by h.party_id limit 1
		)
		select (select reason from direct_hold) as reason
		where exists (select from direct_hold) or exists (${heldEmails(recipients)})
	`;
}

export function liveDocEmailDestination(
	draft: DocEmailDraft,
	recipient: string,
) {
	const recipients = [recipient];
	return sql<boolean>`exists (
		select from doc_email_draft d where id = ${draft.id} and owner_user_id = ${draft.owner_user_id}
			and doc_email_destination(d) and doc_email_known_recipients(d, ${recipients}::text[])
	) and not exists (${recipientHolds(draft, recipients)})`;
}

export async function editDecisionDocEmail(
	tx: Transaction<DB>,
	ref: Extract<DealDraft, { kind: "doc_email" }>,
	content: { subject: string; body: string } | undefined,
) {
	const draft = await lockDraft(tx, ref.turn_id);
	if (draft.version !== ref.version)
		fail(409, "version_conflict", { version: draft.version });
	if (draft.approval_id) {
		if (
			content &&
			(content.subject !== draft.subject || content.body !== draft.body)
		)
			fail(409, "draft_changed", { version: draft.version });
		await reviewDecisionCopies(
			tx,
			sql<boolean>`doc_email_draft_id = ${draft.id}::uuid`,
		);
		return;
	}
	if (!content) fail(409, "draft_changed", { version: draft.version });
	await tx
		.updateTable("doc_email_draft")
		.set({ ...content, version: draft.version + 1 })
		.where("id", "=", draft.id)
		.execute();
}

export async function freezeDocEmailCopy(
	tx: Transaction<DB>,
	draft: DocEmailDraft,
	copy: {
		id: string;
		version: number;
		recipient: string;
		cc: string;
		attachments: ReplyAttachment[];
	},
	retry?: { attempt_id: string; previous_attempt_id: string },
) {
	const manifest = {
		kind: "doc_new_email",
		draft_id: copy.id,
		approved_revision: copy.version,
		doc_email_draft_id: draft.id,
		mailbox_user_id: draft.owner_user_id,
		approval_id: draft.approval_id,
		target_kind: draft.target_kind,
		target_id: draft.target_id,
		subject: draft.subject,
		body: draft.body,
		to: copy.recipient,
		cc: copy.cc,
		attachments: copy.attachments,
	};
	const manifest_sha256 = sortedHash(manifest);
	await tx
		.insertInto("reply_draft_release")
		.values({
			draft_id: copy.id,
			approved_revision: copy.version,
			doc_email_draft_id: draft.id,
			mailbox_user_id: draft.owner_user_id,
			manifest,
			manifest_sha256,
			...retry,
		})
		.execute();
	return {
		draft_id: copy.id,
		version: copy.version,
		manifest_sha256,
		...retry,
	};
}

export async function lockDocEmailCopy(tx: Transaction<DB>, id: string) {
	const latest = () =>
		tx
			.selectFrom("reply_draft_release")
			.select([
				"doc_email_draft_id",
				"approved_revision",
				sql<string>`manifest ->> 'to'`.as("recipient"),
			])
			.where("draft_id", "=", id)
			.where("doc_email_draft_id", "is not", null)
			.orderBy("approved_revision", "desc")
			.executeTakeFirst();
	const first = await latest();
	if (!first?.doc_email_draft_id) return undefined;
	const doc = await lockDraft(tx, first.doc_email_draft_id);
	const copy = await latest();
	if (!copy) return undefined;
	return {
		id,
		revision: copy.approved_revision,
		owner_user_id: doc.owner_user_id,
		doc,
		recipient: copy.recipient,
	};
}

const change = z.strictObject({
	idempotency_key: uuid,
	version,
	rewrite_id: uuid.nullish(),
});

export async function currentDocEmailGuidance(
	tx: Transaction<DB>,
	draft: DocEmailDraft,
) {
	const turns = await tx
		.selectFrom("doc_turn")
		.select([
			"id",
			"context",
			sql<string | null>`answer->>'guidance_digest'`.as("digest"),
		])
		.where("conversation_id", "=", draft.conversation_id)
		.where("owner_user_id", "=", ACTING_USER)
		.where("state", "=", "answered")
		.where(sql<boolean>`id = ${draft.id} or (
			context #>> '{email_revision,draft_id}' = ${draft.id}
			and answer #>> '{proposal,kind}' = 'new_email_revision'
		)`)
		.orderBy("position")
		.execute();
	if (!turns.some(({ id }) => id === draft.id)) return false;
	for (const origin of turns) {
		if (
			!(await currentProposalGuidance(
				tx,
				origin.id,
				origin.context,
				{
					kind: "new_email",
					target: {
						ref: { kind: draft.target_kind, id: draft.target_id },
					},
				},
				origin.digest,
			))
		)
			return false;
	}
	return true;
}

export async function docEmailRewriteRestriction(
	tx: Transaction<DB>,
	id: string,
	version: number,
	phase: "claim" | "result",
) {
	const draft = await draftRow(tx, id);
	if (!draft) return new Refusal(404, "not_found");
	if (draft.approval_id || draft.version !== version)
		return new Refusal(409, "draft_changed", { version: draft.version });
	const weeklyRefusal = await checkWeeklyRewrite(tx, draft);
	if (weeklyRefusal) return weeklyRefusal;
	const ref = { kind: "doc_email", turn_id: id, version } as const;
	const checked = await checkDecisionDraft(
		tx,
		ref,
		draft.owner_user_id,
		phase,
		draft.recipients,
	);
	const refusal = decisionDraftRefusal(checked, ref);
	if (refusal) return refusal;
	const { live } = await tx
		.selectFrom("doc_email_draft")
		.select(sql<boolean>`doc_email_destination(doc_email_draft)`.as("live"))
		.where("id", "=", id)
		.executeTakeFirstOrThrow();
	if (!live)
		return new Refusal(409, "draft_changed", {
			reason: "destination_unavailable",
		});
	return (await currentDocEmailGuidance(tx, draft))
		? null
		: new Refusal(409, "guidance_changed");
}

async function requireDocApproval(
	tx: Transaction<DB>,
	draft: DocEmailDraft,
	approval: {
		cc: string | undefined;
		recipients: string[];
		content: Parameters<typeof requireFilledEmail>[0];
	},
	env: ReplySenderBindings,
	bound: boolean,
) {
	const { cc, recipients, content } = approval;
	const version = draft.version;
	if (!cc || cc !== (await readOtherPartnerEmail(tx, draft.owner_user_id)))
		fail(409, "draft_changed", { reason: "partner_cc_changed", version });
	const refusal = await checkDocEmailDestination(tx, draft, recipients);
	if (refusal) fail(409, "draft_changed", { ...refusal, version });
	if (!(await currentDocEmailGuidance(tx, draft)))
		fail(409, "guidance_changed");
	requireFilledEmail(content, version);
	if (bound) {
		const hold = await senderHold(env, draft.owner_user_id);
		if (hold) throw new SaveRefusal(hold);
	}
}

async function requireDocEdit(
	tx: Transaction<DB>,
	draft: DocEmailDraft,
	content: {
		recipients?: string[] | undefined;
		subject?: string | undefined;
		body?: string | undefined;
	},
	version: number,
) {
	await checkWeeklyDraftEdit(tx, draft, content);
	if (draft.target_kind !== "deal") return;
	const comments = await projectClauseEmailDraftComments(tx, draft.id);
	if (comments && isClauseCommentsUnavailable(comments))
		fail(409, "draft_changed", {
			reason: "destination_unavailable",
			version,
		});
}

export function changeDocEmail(action: "edit" | "approve") {
	return (c: Context<AttachmentEnv & { Bindings: ReplySenderBindings }>) =>
		answerNextSave(
			c,
			`doc-email-${action}`,
			(body) => {
				const id = uuid.safeParse(c.req.param("id")).data;
				if (!id) return new Refusal(404, "not_found");
				const { idempotency_key, version, rewrite_id, ...fields } = body;
				const args = change.safeParse({
					idempotency_key,
					version,
					...(rewrite_id !== undefined && { rewrite_id }),
				});
				const content = (action === "approve" ? approval : edits).safeParse(
					fields,
				);
				if (!args.success || !content.success)
					return new Refusal(400, "invalid_field_value");
				const cc = "cc" in content.data ? content.data.cc : undefined;
				return {
					id,
					...args.data,
					...content.data,
					...(typeof cc === "string" && { cc }),
				};
			},
			async (
				tx,
				{ id, idempotency_key, version, cc, rewrite_id, ...content },
			) => {
				const draft = await lockDraft(tx, id);
				exactVersion(draft, version);
				const ref = { kind: "doc_email", turn_id: id, version } as const;
				const recipients = content.recipients ?? draft.recipients;
				const checked = await checkDecisionDraft(
					tx,
					ref,
					draft.owner_user_id,
					action === "approve" ? "approval" : "edit",
					recipients,
				);
				const decisionRefusal = decisionDraftRefusal(checked, ref);
				if (decisionRefusal) throw new SaveRefusal(decisionRefusal);
				const weekly =
					action === "approve"
						? await checkWeeklyDraftApproval(tx, draft, {
								cc,
								recipients,
								subject: content.subject ?? "",
								body: content.body ?? "",
							})
						: null;
				if (action === "approve") {
					await requireDocApproval(
						tx,
						draft,
						{ cc, recipients, content },
						c.env,
						checked.kind === "current" || Boolean(weekly),
					);
				} else {
					await requireDocEdit(tx, draft, content, version);
				}
				const saved = await tx
					.updateTable("doc_email_draft")
					.set({
						...content,
						version: version + 1,
						...(action === "approve" && { approval_id: idempotency_key }),
					})
					.where("id", "=", draft.id)
					.returningAll()
					.returning(sql<string[]>`recipients::text[]`.as("recipients"))
					.executeTakeFirstOrThrow();
				if (cc) {
					const attachments = weekly
						? []
						: await checkedAttachments(
								tx,
								c.env,
								saved.owner_user_id,
								draft.document_ids,
							);
					for (const recipient of saved.recipients)
						await freezeDocEmailCopy(tx, saved, {
							id: crypto.randomUUID(),
							version: saved.version,
							recipient,
							cc,
							attachments,
						});
				}
				if (weekly) await settleWeeklyWorkApproved(tx, weekly.work_id);
				await learnDraft(
					tx,
					{ kind: "doc_email", draft_id: draft.id, version },
					saved.version,
					draft,
					saved,
					rewrite_id,
				);
				return readDocEmailCard(tx, id);
			},
			200,
			undefined,
			{ partnerReceipt: true },
		);
}
