import type { Context } from "hono";
import { type Expression, sql, type Transaction } from "kysely";
import { z } from "zod";
import { optionalWaitUntil, Refusal } from "./answer.ts";
import type { Json, JsonObject } from "./database.d.ts";
import {
	type FilingReadBindings,
	readAfterFiling,
} from "./deals/document-reading.ts";
import { checkReplyEdits, workbench } from "./doc-compose.ts";
import {
	debriefEdits,
	debriefProposal,
	projectDebriefConfirmation,
	saveDebrief,
} from "./doc-debrief.ts";
import {
	knowledgeDraftAction,
	knowledgeDraftEdits,
	knowledgeDraftProposal,
	saveKnowledgeDraftConfirmation,
	withoutKnowledgeDraftContext,
} from "./doc-knowledge-draft.ts";
import { decideLocalFiling, recordDocDealRefusal } from "./doc-local-filing.ts";
import {
	type DocMailExcerpt,
	docMailExcerpt,
	readCanonicalDocMail,
} from "./doc-mail.ts";
import { playbookChoiceField } from "./doc-playbook-choice.ts";
import { learnDraft } from "./doc-preference-learning.ts";
import { preferenceAnswer, writeDocPreference } from "./doc-preferences.ts";
import {
	docPlanLineId,
	docRecordEdits,
	docSavePlanAnswer,
	docSavePlanEdits,
	readDocEdits,
	saveDocPlan,
	saveDocRecord,
	undoDocPlanLine,
} from "./doc-record-save.ts";
import {
	assertDraftReadable,
	docEvidenceAccess,
	needsDocEvidenceAccess,
	replyBasis,
	replyTarget,
} from "./doc-reply-evidence.ts";
import {
	applyDocSkillPresentationEdit,
	completeDocArtifact,
	type DocSkillBindings,
	fileDocSkillSheet,
	fileDocTemplateArtifact,
	publishDocSkillWebsite,
	readDocSkillBytes,
	skillEdits,
	storeDocSkillFile,
} from "./doc-skill-results.ts";
import { currentProposalGuidance } from "./doc-task-guidance.ts";
import { workbenchMail } from "./doc-writing.ts";
import { failureKind } from "./failure.ts";
import { DocNotices } from "./live/doc-notices.ts";
import type { LiveChannelBinding } from "./live/session.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "./next-door.ts";
import { ACTING_USER, stampNextSave } from "./next-save.ts";
import { changePendingDraft, storeReplyDraft } from "./reply-drafts.ts";
import { fit, isStoredText } from "./request-shape.ts";
import { SaveRefusal } from "./save.ts";
import { isArguments } from "./save-door.ts";
import { isUuid } from "./uuid.ts";

const uuid = z.string().refine(isUuid);
const version = z.int().positive();
const ref = z.object({ kind: z.literal("reply_draft"), id: uuid });
export const draftReference = ref
	.strict()
	.extend({ version, ...playbookChoiceField });
export const draftContext = draftReference.extend({
	activity_id: uuid,
	mailbox_user_id: uuid,
});
type DraftTarget =
	| { id: string; version: number | undefined }
	| z.infer<typeof draftContext>;
const draftText = z
	.string()
	.refine((value) => isStoredText(value) && value.isWellFormed());
export const revisionEdits = z.strictObject({
	subject: draftText.refine((value) => [...value].length <= 998).optional(),
	body: draftText.optional(),
});
const replyAnswer = z.object({
	proposal: z.discriminatedUnion("kind", [
		revisionEdits.extend({
			kind: z.literal("reply_revision"),
			target: z.object({ ref, version }),
		}),
		revisionEdits.required().extend({
			kind: z.literal("reply_draft"),
			basis: replyBasis.optional(),
			target: z.object({
				ref: z.object({ kind: z.literal("email"), id: uuid }),
			}),
		}),
	]),
});
export const draftHref = (id: string) =>
	`/inbox/card/${encodeURIComponent(`reply_draft:${id}`)}`;

type Draft = {
	id: string;
	activity_id: string;
	mailbox_user_id: string;
	revision: number;
	status: string;
	subject: string;
	body: string;
	email: DocMailExcerpt & { subject: string; sender_name: string | null };
};
export async function readDocDraft(
	tx: Transaction<DB>,
	target: DraftTarget,
	owner: string | Expression<string>,
	lock = false,
) {
	const {
		rows: [draft],
	} = await sql<Draft>`
		select d.id, m.activity_id, m.user_id as mailbox_user_id, d.revision, d.status, d.subject, d.body,
			jsonb_build_object('subject', e.subject, 'sender_name', e.sender_name) || ${docMailExcerpt} as email
		from reply_draft d join email_mailbox m on (m.activity_id, m.user_id) = (d.email_activity_id, d.owner_user_id)
		join email e on e.activity_id = m.activity_id
		where d.id = ${target.id} and m.user_id = ${owner}
		${lock ? sql`for update of d` : sql``}
	`.execute(tx);
	if (
		"activity_id" in target &&
		(draft?.activity_id !== target.activity_id ||
			draft.mailbox_user_id !== target.mailbox_user_id)
	)
		return undefined;
	return draft;
}

export async function requirePendingDocDraft(
	tx: Transaction<DB>,
	target: DraftTarget,
) {
	const draft = await readDocDraft(tx, target, ACTING_USER, true);
	if (!draft) throw new SaveRefusal(new Refusal(404, "not_found"));
	const current = { version: draft.revision };
	if (draft.status !== "pending")
		throw new SaveRefusal(new Refusal(409, "draft_changed", current));
	if (target.version !== undefined && target.version !== draft.revision)
		throw new SaveRefusal(new Refusal(409, "version_conflict", current));
	return draft;
}

const fail = (status: 404 | 409, error: Refusal["error"]): never => {
	throw new SaveRefusal(new Refusal(status, error));
};

const acceptedReply = revisionEdits.extend({ rewrite_id: uuid.nullish() });
const editsSchema = z.union([
	acceptedReply,
	docRecordEdits,
	docSavePlanEdits,
	debriefEdits,
	skillEdits,
]);
const confirmation = {
	idempotency_key: isUuid,
	edits: (value: unknown): value is z.infer<typeof editsSchema> | undefined =>
		editsSchema.optional().safeParse(value).success,
};
const knowledgeConfirmation = {
	idempotency_key: isUuid,
	action: (value: unknown): value is z.infer<typeof knowledgeDraftAction> =>
		knowledgeDraftAction.safeParse(value).success,
	edits: (
		value: unknown,
	): value is z.infer<typeof knowledgeDraftEdits> | undefined =>
		knowledgeDraftEdits.optional().safeParse(value).success,
};

export async function confirmDocSave(
	c: Context<
		NextSaveEnv & {
			Bindings: DocSkillBindings &
				FilingReadBindings & { LIVE_CHANNEL?: LiveChannelBinding };
		}
	>,
) {
	const body = await c.req.json().catch(() => undefined);
	const id = c.req.param("id");
	const parsed = z
		.strictObject({ idempotency_key: uuid, edits: skillEdits })
		.safeParse(body).data;
	if (isUuid(id) && parsed?.edits.kind === "website_publish")
		return publishDocSkillWebsite(
			c,
			id.toLowerCase(),
			parsed.idempotency_key.toLowerCase(),
			parsed.edits,
		);
	if (isUuid(id) && parsed?.edits.kind === "presentation_edit")
		return applyDocSkillPresentationEdit(
			c,
			id.toLowerCase(),
			parsed.idempotency_key.toLowerCase(),
			parsed.edits,
		);
	const [artifact] =
		isUuid(id) && parsed
			? await Promise.allSettled([
					readDocSkillBytes(c.env, id.toLowerCase(), parsed.edits.sha256),
				])
			: [];
	const writer = c.env.DATABASE_WRITER;
	const stored =
		artifact &&
		writer &&
		isUuid(id) &&
		parsed &&
		parsed.edits.kind !== "website_publish" &&
		parsed.edits.kind !== "presentation_edit"
			? await storeDocSkillFile(
					writer.connectionString,
					c.get("stamp"),
					artifact,
					id.toLowerCase(),
					parsed.edits,
				)
			: undefined;
	const live = new DocNotices(c.env.LIVE_CHANNEL);
	let combined: Parameters<typeof recordDocDealRefusal>[1] | undefined;
	let filed: string | undefined;
	const response = await answerNextSave(
		c,
		"doc-confirmation",
		(body) => {
			const id = c.req.param("id");
			if (!isUuid(id)) return new Refusal(404, "not_found");
			const args = Object.hasOwn(body, "action")
				? fit(body, knowledgeConfirmation, ["idempotency_key", "action"])
				: fit(body, confirmation, ["idempotency_key"]);
			if (args instanceof Refusal) return args;
			return {
				...args,
				turn_id: id.toLowerCase(),
				idempotency_key: args.idempotency_key.toLowerCase(),
			};
		},
		live.watch(async (tx, request) => {
			const { turn_id, idempotency_key, edits } = request;
			const {
				rows: [turn],
			} = await sql<{
				answer: Json;
				context: Json;
				question: string;
				conversation_id: string;
				owner_user_id: string;
				confirmation_key: string | null;
				share_sources: unknown;
				state: string;
			}>`
				select answer, context, question, conversation_id, owner_user_id, confirmation_key, share_sources, state from doc_turn
				where id = ${turn_id} and owner_user_id = ${ACTING_USER} for update
			`.execute(tx);
			if (!turn) return fail(404, "not_found");
			if (turn.confirmation_key) return fail(409, "already_confirmed");
			const workbenchContext = workbench.safeParse(turn.context).data;
			if (workbenchContext) {
				if (replyTarget(turn.answer) !== workbenchContext.id)
					return fail(409, "no_proposal");
				await checkReplyEdits(
					tx,
					turn.owner_user_id,
					workbenchContext,
					turn.question,
					edits,
				);
			}
			if (
				needsDocEvidenceAccess(turn.answer) &&
				!(await docEvidenceAccess(tx, turn.owner_user_id, turn)).safe
			)
				return fail(404, "not_found");
			if (
				turn.state === "answered" &&
				isArguments(turn.answer) &&
				isArguments(turn.answer.proposal) &&
				turn.answer.proposal.kind !== "knowledge_draft" &&
				!(await currentProposalGuidance(
					tx,
					turn_id,
					withoutKnowledgeDraftContext(turn.context),
					turn.answer.proposal,
					turn.answer.guidance_digest,
				))
			)
				return fail(409, "guidance_changed");
			const markConfirmed = async () => {
				await sql`update doc_turn set confirmation_key = ${idempotency_key}
				where id = ${turn_id} and owner_user_id = ${ACTING_USER}`.execute(tx);
			};
			const confirm = async (result: JsonObject) => {
				await markConfirmed();
				return { result };
			};
			const knowledge =
				isArguments(turn.answer) &&
				isArguments(turn.answer.proposal) &&
				turn.answer.proposal.kind === "knowledge_draft";
			if ("action" in request) {
				const proposal =
					turn.state === "answered" &&
					isArguments(turn.answer) &&
					turn.answer.kind === "answer"
						? knowledgeDraftProposal.safeParse(turn.answer.proposal).data
						: undefined;
				if (!proposal) return fail(409, "no_proposal");
				return confirm(
					await saveKnowledgeDraftConfirmation(
						tx,
						proposal,
						request.action,
						request.edits,
					),
				);
			}
			if (knowledge || edits === undefined)
				throw new SaveRefusal(
					new Refusal(400, "missing_required", {
						fields: [knowledge ? "action" : "edits"],
					}),
				);
			const skill = skillEdits.safeParse(edits).data;
			if (skill?.kind === "document_template") {
				if (skill.mode === "both")
					combined = {
						turn: turn_id,
						approval: skill.approval_id,
					};
				const result = await fileDocTemplateArtifact(
					tx,
					artifact ?? fail(409, "target_changed"),
					stored,
					turn_id,
					skill,
				);
				filed = result.document_id;
				await completeDocArtifact(tx, turn_id);
				if (skill.mode === "both") {
					const local = await decideLocalFiling(
						tx,
						skill.approval_id,
						"approve",
						{
							turn: turn_id,
							sha256: skill.sha256,
							deal: result,
						},
					);
					if (!local) return fail(409, "doc_approval_expired");
					return confirm({ ...result, operation_id: local.operation_id });
				}
				return confirm(result);
			}
			if (skill?.kind === "loi_comparison") {
				const result = await fileDocSkillSheet(
					tx,
					artifact ?? fail(409, "target_changed"),
					stored,
					turn_id,
					skill,
				);
				filed = result.document_id;
				await completeDocArtifact(tx, turn_id);
				return confirm(result);
			}
			const debrief =
				turn.state === "answered" &&
				isArguments(turn.answer) &&
				debriefProposal.safeParse(turn.answer.proposal).data;
			if (debrief) {
				const accepted = readDocEdits(debriefEdits, edits);
				const result = await saveDebrief(
					tx,
					{
						id: turn_id,
						owner: turn.owner_user_id,
						key: idempotency_key,
						question: turn.question,
						context: turn.context,
					},
					debrief,
					accepted,
				);
				await markConfirmed();
				return result;
			}
			const plan = docSavePlanAnswer.safeParse(turn.answer).data?.proposal;
			if (plan) {
				await markConfirmed();
				const result = await saveDocPlan(tx, plan, edits, {
					id: turn_id,
					conversation_id: turn.conversation_id,
					confirmation_key: idempotency_key,
				});
				return { result };
			}
			const preference = preferenceAnswer.safeParse(turn.answer).data?.proposal;
			if (preference) {
				readDocEdits(z.strictObject({}), edits);
				await writeDocPreference(tx, preference);
				return confirm({ kind: preference.kind });
			}
			const proposal = replyAnswer.safeParse(turn.answer).data?.proposal;
			if (!proposal)
				return confirm(
					await saveDocRecord(tx, turn.answer, edits, idempotency_key),
				);
			if (proposal.kind === "reply_draft") {
				const { subject, body, rewrite_id } = readDocEdits(
					acceptedReply,
					edits,
				);
				const accepted = {
					subject: subject ?? proposal.subject,
					body: body ?? proposal.body,
				};
				// The draft's origin trigger checks the turn's key before the insert.
				await markConfirmed();
				const { id, existing, revision } = await storeReplyDraft(
					tx,
					{
						activity_id: proposal.target.ref.id,
						owner_user_id: turn.owner_user_id,
					},
					{
						confirmed_doc_turn_id: turn_id,
						...accepted,
					},
				);
				if (!existing)
					await learnDraft(
						tx,
						{ kind: "local", editor_id: turn_id, draft_id: id },
						revision,
						proposal,
						accepted,
						rewrite_id,
					);
				return {
					result: { kind: proposal.kind, id, existing, href: draftHref(id) },
				};
			}
			const context = draftContext.safeParse(
				withoutKnowledgeDraftContext(turn.context),
			).data;
			if (
				!context ||
				proposal.target.ref.id !== context.id ||
				proposal.target.version !== context.version
			)
				return fail(409, "no_proposal");
			const { id, version } = context;
			const draft = await readDocDraft(tx, context, ACTING_USER, true);
			if (!draft) return fail(404, "not_found");
			const { subject, body, rewrite_id } = readDocEdits(acceptedReply, edits);
			const baseline = {
				subject: proposal.subject ?? draft.subject,
				body: proposal.body ?? draft.body,
			};
			const accepted = {
				subject: subject ?? baseline.subject,
				body: body ?? baseline.body,
			};
			const saved = await changePendingDraft(tx, draft, {
				version,
				...accepted,
			});
			if (body !== undefined)
				await learnDraft(
					tx,
					{ kind: "reply", draft_id: id, version },
					saved.version,
					baseline,
					accepted,
					rewrite_id,
				);
			return confirm({
				kind: "reply_revision",
				id,
				version: saved.version,
				href: draftHref(id),
			});
		}),
		200,
		undefined,
		{ partnerReceipt: true },
		async (tx, { turn_id }, response) => {
			const { result } = response;
			if (isArguments(result) && result.kind === "debrief")
				return projectDebriefConfirmation(tx, turn_id, response);
			if (
				!isArguments(result) ||
				result.kind !== "reply_draft" ||
				!isUuid(result.id)
			)
				return response;
			const turn = await tx
				.selectFrom("doc_turn")
				.select(["answer", "owner_user_id", "context"])
				.where("id", "=", turn_id)
				.where("owner_user_id", "=", ACTING_USER)
				.executeTakeFirst();
			const target = replyTarget(turn?.answer);
			if (
				!turn ||
				!target ||
				!(await (workbench.safeParse(turn.context).success
					? workbenchMail
					: readCanonicalDocMail)(tx, turn.owner_user_id, target)) ||
				!(await assertDraftReadable(tx, turn.owner_user_id, result.id))
			)
				return fail(404, "not_found");
			return response;
		},
	);
	if (response.ok) {
		await live.publish();
		readAfterFiling(optionalWaitUntil(c), c.env, filed);
	} else if (combined && c.env.DATABASE_WRITER) {
		const attempt = combined;
		const refusal = new DocNotices(c.env.LIVE_CHANNEL);
		// The failed Deal transaction has rolled back. A committed receipt still wins if the response was lost.
		await refusal
			.afterCommit(
				nextTransaction(
					c.env.DATABASE_WRITER.connectionString,
					"save",
					refusal.watch(async (tx) => {
						await stampNextSave(tx, c.get("stamp"));
						await recordDocDealRefusal(tx, attempt);
					}),
				),
			)
			.catch((error: unknown) =>
				console.warn("doc_deal_refusal_failed", failureKind(error)),
			);
	}
	return response;
}

export function undoDocSave(c: Context<NextSaveEnv>) {
	return answerNextSave(
		c,
		"doc-save-plan-undo",
		(body) => {
			const id = c.req.param("id");
			const line = docPlanLineId.safeParse(c.req.param("line"));
			if (!isUuid(id) || !line.success) return new Refusal(404, "not_found");
			const args = fit(body, { idempotency_key: isUuid }, ["idempotency_key"]);
			return args instanceof Refusal
				? args
				: {
						turn_id: id.toLowerCase(),
						line_id: line.data,
						idempotency_key: args.idempotency_key.toLowerCase(),
					};
		},
		async (tx, { turn_id, line_id, idempotency_key }) => {
			const {
				rows: [saved],
			} = await sql<{ undo: Json }>`
				select receipt.answer -> 'undo' as undo
				from doc_turn t
				join save_receipt plan on plan.idempotency_key = t.confirmation_key
				cross join lateral jsonb_array_elements(case when plan.answer #>> '{result,kind}' = 'save_plan'
					then plan.answer #> '{result,lines}' else '[]'::jsonb end) line
				join save_receipt receipt on receipt.idempotency_key = (line ->> 'idempotency_key')::uuid
				where t.id = ${turn_id} and t.owner_user_id = ${ACTING_USER}
					and line ->> 'line_id' = ${line_id} and receipt.verb = 'doc-save-plan-line'
				for update of t
			`.execute(tx);
			const reverted = await undoDocPlanLine(tx, saved?.undo, idempotency_key);
			return { result: { kind: "save_plan_undo", line_id, ...reverted } };
		},
		200,
		undefined,
		{ partnerReceipt: true },
	);
}
