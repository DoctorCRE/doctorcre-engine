import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	DEAL_EMAIL_DRAFT_SOURCES,
	type DealEmailDraftReceipt,
	type DealEmailDraftRequest,
} from "../../shared/deals.ts";
import { Refusal } from "../answer.ts";
import type { JsonObject } from "../database.d.ts";
import { recipientHolds } from "../doc-email.ts";
import { createDocEmailDraft, docEmailValues } from "../doc-email-draft.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { ACTING_USER } from "../next-save.ts";
import type { DatabaseEnv } from "../reader.ts";
import { isStoredText } from "../request-shape.ts";
import { SaveRefusal, sortedHash } from "../save.ts";
import { isUuid } from "../uuid.ts";

const uuid = z
	.string()
	.refine(isUuid)
	.transform((value) => value.toLowerCase());

const labelText = z
	.string()
	.transform((value) => value.trim())
	.refine(
		(value) =>
			isStoredText(value) && value.isWellFormed() && [...value].length <= 160,
	);

const normalizedRecipients = z
	.array(
		z
			.string()
			.transform((value) => value.trim().toLowerCase())
			.pipe(docEmailValues.shape.recipients.element),
	)
	.min(1)
	.max(50)
	.refine((list) => new Set(list).size === list.length);

const emailSubject = z
	.string()
	.transform((value) => value.trim())
	.refine(
		(value) =>
			isStoredText(value) && value.isWellFormed() && [...value].length <= 998,
	);

const emailBody = z
	.string()
	.refine((value) => isStoredText(value) && value.isWellFormed());

const emailDraftBody = z.strictObject({
	idempotency_key: uuid,
	source_kind: z.enum(DEAL_EMAIL_DRAFT_SOURCES),
	label: labelText,
	recipients: normalizedRecipients,
	subject: emailSubject,
	body: emailBody,
}) satisfies z.ZodType<DealEmailDraftRequest>;

function parseBody(body: JsonObject, deal: string) {
	if (!isUuid(deal)) return new Refusal(404, "not_found");
	const parsed = emailDraftBody.safeParse(body);
	if (parsed.success) return parsed.data;
	const fields = [
		...new Set(
			parsed.error.issues.flatMap((issue) =>
				issue.code === "unrecognized_keys"
					? issue.keys
					: issue.path.length
						? [issue.path.join(".")]
						: [],
			),
		),
	];
	return new Refusal(
		400,
		"invalid_field_value",
		fields.length ? { fields } : undefined,
	);
}

async function actingUserId(tx: Transaction<DB>) {
	const {
		rows: [actor],
	} = await sql<{ id: string }>`select ${ACTING_USER} as id`.execute(tx);
	if (!actor?.id) throw new SaveRefusal(new Refusal(422, "unauthenticated"));
	return actor.id;
}

export const dealEmailDraft = new Hono<DatabaseEnv & NextSaveEnv>().post(
	"/deals/:deal/email-draft",
	(c) => {
		const deal = c.req.param("deal");
		const dealId = deal.toLowerCase();
		return answerNextSave(
			c,
			"prepare-deal-document-email",
			(body) => parseBody(body, deal),
			async (tx, input) => {
				const actorId = await actingUserId(tx);
				const dealRow = await tx
					.selectFrom("deal")
					.select(["id", "name"])
					.where("id", "=", dealId)
					.forKeyShare()
					.executeTakeFirst();
				if (!dealRow) throw new SaveRefusal(new Refusal(404, "not_found"));

				const {
					rows: [held],
				} = await recipientHolds(
					{ target_kind: "deal", target_id: dealId },
					input.recipients,
				).execute(tx);
				if (held)
					throw new SaveRefusal(
						new Refusal(409, "draft_changed", {
							reason: "recipient_blocked",
							hold_reason: held.reason,
						}),
					);

				const draftFields = docEmailValues.safeParse({
					recipients: input.recipients,
					subject: input.subject,
					body: input.body,
				});
				if (!draftFields.success)
					throw new SaveRefusal(new Refusal(400, "invalid_field_value"));

				const conversation = await tx
					.insertInto("doc_conversation")
					.values({ owner_user_id: actorId })
					.returning("id")
					.executeTakeFirstOrThrow();

				// Omit `skill` so the existing doc_email_draft origin trigger accepts a
				// deal-scoped mailbox draft without a schema change.
				const turnContext = {
					kind: "deal",
					id: dealId,
					source_kind: input.source_kind,
					label: input.label,
				};
				const target = {
					ref: { kind: "deal", id: dealId },
					label: dealRow.name,
					href: `/deals?deal=${dealId}`,
				};
				const turnAnswer = {
					kind: "answer",
					text: `Prepared ${input.label} email draft.`,
					sources: [target],
					proposal: {
						kind: "new_email",
						target,
						...draftFields.data,
					},
				};
				const turn = await tx
					.insertInto("doc_turn")
					.values({
						conversation_id: conversation.id,
						owner_user_id: actorId,
						position: 1,
						idempotency_key: crypto.randomUUID(),
						request_hash: sortedHash({
							deal_id: dealId,
							source_kind: input.source_kind,
							label: input.label,
							...draftFields.data,
						}),
						question: `Prepare ${input.label} email for ${dealRow.name}`,
						context: turnContext,
						state: "answered",
						answer: turnAnswer,
						answered_by: null,
					})
					.returning("id")
					.executeTakeFirstOrThrow();

				await createDocEmailDraft(
					tx,
					{ id: turn.id, conversation_id: conversation.id },
					{ kind: "deal", id: dealId },
					draftFields.data,
				);

				const {
					rows: [destination],
				} = await sql<{ live: boolean; known: boolean }>`
					select doc_email_destination(d) as live,
						doc_email_known_recipients(d, ${draftFields.data.recipients}::text[]) is true as known
					from doc_email_draft d
					where d.id = ${turn.id}
				`.execute(tx);
				if (!destination?.live)
					throw new SaveRefusal(
						new Refusal(409, "draft_changed", {
							reason: "destination_unavailable",
						}),
					);
				if (!destination.known)
					throw new SaveRefusal(
						new Refusal(409, "draft_changed", {
							reason: "recipient_blocked",
							hold_reason: null,
						}),
					);

				const receipt: DealEmailDraftReceipt = {
					draft_id: turn.id,
					conversation_id: conversation.id,
					turn_id: turn.id,
					version: 1,
					state: "pending",
					approved: false,
					mailbox_user_id: actorId,
					target: { kind: "deal", id: dealId },
					recipients: draftFields.data.recipients,
					subject: draftFields.data.subject,
					body: draftFields.data.body,
					review_href: `/api/engine/doc/email-drafts/${turn.id}`,
				};
				return receipt;
			},
			201,
			(input) => ({ ...input, deal_id: dealId }),
			{ partnerReceipt: true },
		);
	},
);
