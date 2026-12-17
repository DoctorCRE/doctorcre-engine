import { createHash } from "node:crypto";
import { type Context, Hono } from "hono";
import { sql, type Transaction, type Updateable } from "kysely";
import { jsonArrayFrom, jsonObjectFrom } from "kysely/helpers/postgres";
import { z } from "zod";
import type { DealDraft } from "../shared/doc-deal-decisions.ts";
import type { ReplyDraftReceipt } from "../shared/home.ts";
import { storedSelfNote } from "./activity/filing-evidence.ts";
import {
	checkTypedMail,
	isTypedMail,
	mailPartner,
	mailStillReadable,
} from "./activity/mail-task.ts";
import { answerNextRead, isoMillis, Refusal, refuse } from "./answer.ts";
import {
	type AttachmentEnv,
	checkedAttachments,
	documentDisposition,
	isReplyAttachments,
	type ReplyAttachment,
	replyAttachment,
	replyAttachmentAccess,
	replyAttachmentBytes,
} from "./attachments.ts";
import { assignAttentionRelease } from "./attention-sweeps.ts";
import type { JsonObject } from "./database.d.ts";
import { partnerAddress } from "./deals/attention.ts";
import {
	checkDecisionDraft,
	decisionDraftRefusal,
	noRecipientHold,
} from "./doc-deal-mail.ts";
import {
	checkDocEmailDestination,
	currentDocEmailGuidance,
	freezeDocEmailCopy,
	liveDocEmailDestination,
	lockDocEmailCopy,
	requireFilledEmail,
} from "./doc-email.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import {
	learnDraft,
	recordSignal,
	replyDrop,
} from "./doc-preference-learning.ts";
import { sqlState } from "./failure.ts";
import {
	draftSendOutcome,
	lockReplyReviewConversation,
	readHomeEmailThread,
	replyDraftNeedsMailbox,
	senderLabel,
	sourceInMailbox,
} from "./home-email-thread.ts";
import { approvedReplyWork } from "./home-inbox-review.ts";
import { livePublishContext } from "./live/publish.ts";
import { reconcileReplyDeadline } from "./live/reply-delivery.ts";
import {
	needsDocReview,
	projectMailReview,
	routeMailReview,
} from "./mail-guidance.ts";
import { nextTransaction, setNextReadViewer } from "./next-connection.ts";
import type { DB, ReplyDraft } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "./next-door.ts";
import { stampNextSave } from "./next-save.ts";
import { otherPartnerEmail, readOtherPartnerEmail } from "./partner-email.ts";
import { defaultPartnerTimeZone } from "./preferences.ts";
import { replacedDraftReason } from "./reply-dismissal.ts";
import { resolveReplySchedule } from "./reply-schedule.ts";
import {
	type ReplySenderBindings,
	replySender,
	senderHold,
} from "./reply-sender.ts";
import {
	clearable,
	type Fitted,
	fit,
	isChangeId,
	isInstant,
	isStoredText,
	isText,
	isUuid,
	optional,
	type Shape,
} from "./request-shape.ts";
import { SaveRefusal, sortedHash } from "./save.ts";
import { isArguments } from "./save-door.ts";
import {
	checkWeeklyRelease,
	ownerWeeklyReleaseCheck,
} from "./weekly-call/release.ts";

type ReplyEnv = AttachmentEnv & { Bindings: ReplySenderBindings };

async function requireSender(env: ReplySenderBindings, mailboxUserId: string) {
	const hold = await senderHold(env, mailboxUserId);
	if (hold) fail(hold);
}

const text = { subject: isText, body: isText };
const draftVersion = { idempotency_key: isUuid, version: isChangeId };
const create = {
	idempotency_key: isUuid,
	activity_id: isUuid,
	...text,
	evidence: isText,
	mail: optional(isTypedMail),
};
const submission = {
	rewrite_id: clearable(isUuid),
	to: isText,
	cc: isText,
	delivery_contract: optional((v: unknown): v is "managed" => v === "managed"),
	review_activity_id: optional(isUuid),
	scheduled_for: optional(isInstant),
	...draftVersion,
	...text,
	document_ids: (v: unknown): v is string[] =>
		Array.isArray(v) && v.every(isUuid),
};
const isDigest = (v: unknown): v is string =>
	typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const delivery = {
	idempotency_key: isUuid,
	version: isChangeId,
	sha256: isDigest,
	status: (v: unknown): v is "sent" | "failed" =>
		v === "sent" || v === "failed",
	sent_item_id: optional(isText),
	sent_at: optional(isInstant),
	reason: optional(isText),
};
const digest = ({ subject, body }: { subject: string; body: string }) =>
	createHash("sha256")
		.update(JSON.stringify({ subject, body }), "utf8")
		.digest("hex");
const fail = (refusal: Refusal): never => {
	throw new SaveRefusal(refusal);
};

type DraftStatus = "pending" | "dismissed" | "approved" | "sent" | "failed";
// The database rule reply_draft_sent_once decides the finer cases, such as which failure reasons allow a retry.
const draftMoves: ReadonlyMap<string, readonly DraftStatus[]> = new Map(
	Object.entries({
		pending: ["approved", "dismissed"],
		approved: ["approved", "sent", "failed"],
		failed: ["approved", "sent", "failed"],
		sent: [],
		dismissed: [],
	} satisfies Record<DraftStatus, readonly DraftStatus[]>),
);

function moveDraft(
	tx: Transaction<DB>,
	draft: { id: string; revision: number; status: string },
	to: DraftStatus,
	values: Omit<Updateable<ReplyDraft>, "status">,
) {
	if (!draftMoves.get(draft.status)?.includes(to))
		fail(new Refusal(409, "draft_changed", { version: draft.revision }));
	return tx
		.updateTable("reply_draft")
		.set({ ...values, status: to })
		.where("id", "=", draft.id)
		.where("status", "=", draft.status);
}

// A repeated key is ambiguous, so it is refused rather than read as its first value.
function readQuery<S extends z.ZodType>(
	c: Context,
	schema: S,
): z.output<S> | undefined {
	const parsed = schema.safeParse(c.req.query());
	const single = Object.values(c.req.queries()).every(
		(values) => values.length === 1,
	);
	return parsed.success && single ? parsed.data : undefined;
}
const digits = z.string().regex(/^\d+$/).transform(Number);
const uuid = z.string().refine(isUuid);
const listQuery = z.object({
	after: uuid.optional(),
	limit: digits.pipe(z.int().min(1).max(100)).default(100),
	unconfirmed: z.literal("true").optional(),
});
const scheduleQuery = z.union([
	z.object({
		choice: z.literal("pick"),
		local_time: z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/),
	}),
	z
		.object({
			choice: z.enum(["tomorrow", "monday"]),
			local_time: z.never().optional(),
		})
		.transform(({ choice }) => ({ choice })),
]);
const attachmentQuery = z.object({
	version: digits.refine(isChangeId),
	claim_token: uuid,
});

type PendingDraftEdit = { version: number } & (
	| { subject: string; body: string }
	| { reason: string }
);
type PendingReply = { id: string; revision: number; status: string };

export async function changePendingDraft(
	tx: Transaction<DB>,
	draft: PendingReply &
		({ owner_user_id: string } | { mailbox_user_id: string }),
	request: PendingDraftEdit,
) {
	if (!("reason" in request)) {
		const owner =
			"owner_user_id" in draft ? draft.owner_user_id : draft.mailbox_user_id;
		const ref = {
			kind: "reply",
			id: draft.id,
			revision: draft.revision,
		} as const;
		const refusal = decisionDraftRefusal(
			await checkDecisionDraft(tx, ref, owner, "edit"),
			ref,
		);
		if (refusal) fail(refusal);
	}
	return saveReviewedReplyText(tx, draft, request);
}

export function saveReviewedReplyText(
	tx: Transaction<DB>,
	draft: PendingReply,
	request: PendingDraftEdit,
) {
	const current = { version: draft.revision };
	if (request.version !== draft.revision)
		fail(new Refusal(409, "version_conflict", current));
	if (draft.status !== "pending")
		fail(new Refusal(409, "draft_changed", current));
	return (
		"reason" in request
			? moveDraft(tx, draft, "dismissed", {
					dismiss_reason: request.reason.trim(),
				})
			: tx
					.updateTable("reply_draft")
					.set({ subject: request.subject, body: request.body })
					.where("id", "=", draft.id)
	)
		.returning(["id as draft_id", "revision as version", "status"])
		.executeTakeFirstOrThrow();
}

async function owner(tx: Transaction<DB>, c: Context<NextSaveEnv>) {
	const stamp = c.get("stamp");
	if ("job" in stamp && stamp.job !== "mail_capture")
		fail(new Refusal(403, "unknown_job"));
	const slug = stamp.user !== undefined ? stamp.user : stamp.for_user;
	if (!slug) return fail(new Refusal(403, "not_mailbox_owner"));
	const user = await tx
		.selectFrom("app_user")
		.select("id")
		.where("slug", "=", slug)
		.executeTakeFirst();
	if (!user) return fail(new Refusal(422, "actor_not_provisioned"));
	return { id: user.id, slug };
}
async function locked(
	tx: Transaction<DB>,
	c: Context<NextSaveEnv>,
	draft_id: string,
) {
	const user = await owner(tx, c);
	const draft = await tx
		.selectFrom("reply_draft")
		.selectAll()
		.where("id", "=", draft_id)
		.forUpdate()
		.executeTakeFirst();
	if (!draft) return fail(new Refusal(404, "not_found"));
	if (draft.owner_user_id !== user.id)
		fail(new Refusal(403, "not_mailbox_owner"));
	return draft;
}

async function lockedForReview(
	tx: Transaction<DB>,
	c: Context<NextSaveEnv>,
	id: string,
) {
	const user = await owner(tx, c);
	const first = await tx
		.selectFrom("reply_draft")
		.select(["email_activity_id", "owner_user_id"])
		.where("id", "=", id)
		.executeTakeFirst();
	if (!first) return fail(new Refusal(404, "not_found"));
	if (first.owner_user_id !== user.id)
		return fail(new Refusal(403, "not_mailbox_owner"));
	await lockReplyReviewConversation(tx, first.email_activity_id);
	const draft = await locked(tx, c, id);
	if (draft.email_activity_id !== first.email_activity_id)
		return fail(draftChanged(draft.revision));
	return draft;
}

type DraftEmail = { activity_id: string; owner_user_id: string };

export async function lockDraftConversation(
	tx: Transaction<DB>,
	{ activity_id, owner_user_id }: DraftEmail,
) {
	const {
		rows: [source],
	} = await sql<{ conversation_id: string | null }>`
		select conversation_id, pg_advisory_xact_lock(
			hashtextextended(case when conversation_id is null
				then 'reply draft email ' || ${owner_user_id}::text || ' ' || activity_id::text
				else 'reply draft ' || ${owner_user_id}::text || ' ' || conversation_id end, 0))
		from email where activity_id = ${activity_id}
	`.execute(tx);
	return source?.conversation_id ?? null;
}

async function requireReplySource(tx: Transaction<DB>, activityId: string) {
	const { self_note } = await tx
		.selectNoFrom(storedSelfNote(sql.val(activityId)).as("self_note"))
		.executeTakeFirstOrThrow();
	if (self_note)
		fail(new Refusal(422, "invalid_field_value", { fields: ["activity_id"] }));
}

export async function storeReplyDraft(
	tx: Transaction<DB>,
	source: DraftEmail,
	reply: { subject: string; body: string } & (
		| { proposed_by_job: "mail_capture" | "follow_up_draft"; evidence: string }
		| { confirmed_doc_turn_id: string }
	),
) {
	const { activity_id, owner_user_id } = source;
	const conversation = await lockDraftConversation(tx, source);
	await requireReplySource(tx, activity_id);
	const canReuseConversationDraft =
		!("proposed_by_job" in reply) ||
		reply.proposed_by_job !== "follow_up_draft";
	let evidence: string;
	if ("evidence" in reply) evidence = reply.evidence;
	else {
		const {
			rows: [email],
		} = await sql<{ evidence: string }>`
			select case when left(e.body, 2000) ~ '\\S'
				then left(e.body, 2000) else e.sender::text end as evidence
			from email e
			where e.activity_id = ${activity_id}
			and ${sourceInMailbox(sql.ref("e.activity_id"), owner_user_id, { requireMailbox: true })}
			for key share of e
		`.execute(tx);
		if (!email) return fail(new Refusal(404, "not_found"));
		evidence = email.evidence;
	}
	// Read in a new statement so it sees the previous lock holder's commit.
	const {
		rows: [existing],
	} = await sql<{ id: string; revision: number }>`
		select d.id, d.revision from reply_draft d
		join email e on e.activity_id = d.email_activity_id
		join activity a on a.id = e.activity_id
		where d.owner_user_id = ${owner_user_id}
		and (d.email_activity_id = ${activity_id} or (
			${canReuseConversationDraft} and e.conversation_id = ${conversation} and d.status = 'pending'
			and ${sourceInMailbox(sql.ref("d.email_activity_id"), owner_user_id, { requireMailbox: true })}
			and (${!("proposed_by_job" in reply)} or d.confirmed_doc_turn_id is not null)
		))
		order by (d.email_activity_id = ${activity_id}) desc, a.happened_at desc, a.id desc
		limit 1
	`.execute(tx);
	if (existing) return { ...existing, existing: true };
	const { created_at, ...draft } = await tx
		.insertInto("reply_draft")
		.values({
			email_activity_id: activity_id,
			owner_user_id,
			...reply,
			evidence,
			changed_at: sql<string>`now()`,
		})
		.returning(["id", "revision", "created_at"])
		.executeTakeFirstOrThrow();
	const partner = await tx
		.selectFrom("app_user")
		.select("id")
		.where("id", "=", owner_user_id)
		.where("is_account_partner", "=", true)
		.executeTakeFirst();
	if (partner)
		await assignAttentionRelease(
			tx,
			owner_user_id,
			{
				kind: "reply_draft",
				id: draft.id,
				tier: "confirmed_doc_turn_id" in reply ? 1 : 2,
			},
			new Date(created_at),
		);
	const observed = await replyEvidence(tx, draft.id);
	await tx
		.insertInto("reply_draft_review_basis")
		.values({
			draft_id: draft.id,
			review_activity_id: observed.activity_id,
			review_happened_at: observed.happened_at,
		})
		.execute();
	if (
		"proposed_by_job" in reply &&
		reply.proposed_by_job === "mail_capture" &&
		conversation
	)
		await dismissOlderDrafts(tx, owner_user_id, conversation);
	return { ...draft, existing: false };
}

async function dismissOlderDrafts(
	tx: Transaction<DB>,
	owner_user_id: string,
	conversation: string,
) {
	const older = await tx
		.selectFrom("reply_draft as pending")
		.innerJoin("email", "email.activity_id", "pending.email_activity_id")
		.innerJoin("activity", "activity.id", "email.activity_id")
		.select(["pending.id", "pending.revision", "pending.status"])
		.where("email.conversation_id", "=", conversation)
		.where("pending.owner_user_id", "=", owner_user_id)
		.where("pending.status", "=", "pending")
		.orderBy("activity.happened_at", "desc")
		.orderBy("activity.id", "desc")
		.offset(1)
		.execute();
	for (const draft of older)
		await moveDraft(tx, draft, "dismissed", {
			dismiss_reason: replacedDraftReason,
		}).execute();
}

function learnReply(
	tx: Transaction<DB>,
	draft: LockedDraft,
	request: { body: string; subject: string; rewrite_id?: string | null },
	revision: number,
) {
	if (draft.status === "pending")
		return learnDraft(
			tx,
			{ kind: "reply", draft_id: draft.id, version: draft.revision },
			revision,
			draft,
			request,
			request.rewrite_id,
		);
}

function savePendingDraft(
	c: Context<NextSaveEnv>,
	action: "edit" | "dismissal",
) {
	return answerNextSave(
		c,
		`reply-draft-${action}`,
		(body) => {
			const draft_id = c.req.param("id");
			if (!isUuid(draft_id)) return new Refusal(404, "not_found");
			const parsed =
				action === "edit"
					? fit(
							body,
							{ ...draftVersion, ...text, rewrite_id: clearable(isUuid) },
							["idempotency_key", "version", "subject", "body"],
						)
					: fit(
							body,
							{
								...draftVersion,
								reason: (v: unknown): v is string =>
									isText(v) && v.length <= 500,
							},
							["idempotency_key", "version", "reason"],
						);
			return parsed instanceof Refusal ? parsed : { ...parsed, draft_id };
		},
		async (tx, request) => {
			const draft = await locked(tx, c, request.draft_id);
			const saved = await changePendingDraft(tx, draft, request);
			if ("reason" in request)
				await recordSignal(
					tx,
					replyDrop(request.reason),
					`drop_reply/${draft.id}/${saved.version}`,
				);
			else await learnReply(tx, draft, request, saved.version);
			return saved;
		},
	);
}

async function checkLegacyApproval(
	tx: Transaction<DB>,
	draft: LockedDraft,
	request: Fitted<typeof submission>,
) {
	if (request.scheduled_for !== undefined)
		fail(
			new Refusal(400, "invalid_field_value", { fields: ["scheduled_for"] }),
		);
	if (
		request.review_activity_id ||
		(await hasManagedRelease(tx, draft.id)) ||
		draft.status === "dismissed"
	)
		fail(draftChanged(draft.revision));
}

function replyNeedsDocReview(reader: string | undefined, draft: LockedDraft) {
	return (
		(draft.proposed_by_job === "mail_capture" ||
			draft.proposed_by_job === "follow_up_draft") &&
		needsDocReview(reader, {
			owner_user_id: draft.owner_user_id,
			activity_id: draft.email_activity_id,
			kind: "reply_draft",
			follow_up: draft.proposed_by_job === "follow_up_draft",
		})
	);
}

export const replyDrafts = new Hono<ReplyEnv>().post(
	"/reply-drafts/:id/submission",
	async (c) => {
		const response = await answerNextSave(
			c,
			"reply-submission",
			(body) => {
				const draft_id = c.req.param("id");
				if (!isUuid(draft_id)) return new Refusal(404, "not_found");
				const parsed = fit(body, submission, [
					"idempotency_key",
					"version",
					"to",
					"cc",
					"subject",
					"body",
					"document_ids",
				]);
				return parsed instanceof Refusal ? parsed : { ...parsed, draft_id };
			},
			async (tx, request) => {
				const draft = await lockedForReview(tx, c, request.draft_id);
				const managed = request.delivery_contract === "managed";
				if (!managed) await checkLegacyApproval(tx, draft, request);
				if (draft.revision !== request.version)
					fail(
						new Refusal(409, "version_conflict", { version: draft.revision }),
					);
				const ref = decisionRef(draft);
				const checked = await checkDecisionDraft(
					tx,
					ref,
					draft.owner_user_id,
					"approval",
					[request.to],
				);
				const refusal = decisionDraftRefusal(checked, ref);
				if (refusal) fail(refusal);
				if (checked.kind === "current" && !managed)
					fail(draftChanged(draft.revision, "review_required"));
				if (managed && draft.status !== "pending") {
					const release = await currentRelease(tx, draft);
					if (!release?.review_required_at || !request.review_activity_id)
						fail(draftChanged(draft.revision));
				}
				if (
					(draft.status === "pending" || checked.kind === "current") &&
					(await replyNeedsDocReview(c.env.DATABASE?.connectionString, draft))
				)
					fail(draftChanged(draft.revision, "review_in_doc"));
				requireFilledEmail(request, draft.revision);
				if (
					!request.cc ||
					request.cc !== (await readOtherPartnerEmail(tx, draft.owner_user_id))
				)
					fail(draftChanged(draft.revision, "partner_cc_changed"));
				if (managed) {
					const receipt = await approveRelease(tx, draft, request, c.env);
					await learnReply(tx, draft, request, receipt.version);
					return receipt;
				}
				// Attachments must change while the database still sees the editable draft.
				await tx
					.deleteFrom("reply_draft_document")
					.where("reply_draft_id", "=", draft.id)
					.execute();
				if (request.document_ids.length)
					await tx
						.insertInto("reply_draft_document")
						.values(
							[...new Set(request.document_ids)].map((document_id) => ({
								reply_draft_id: draft.id,
								document_id,
								changed_at: sql<string>`now()`,
							})),
						)
						.execute();
				const approved = await moveDraft(tx, draft, "approved", {
					subject: request.subject,
					body: request.body,
					to_address: request.to,
					cc_address: request.cc,
					failure_reason: null,
				})
					.returning("revision")
					.executeTakeFirstOrThrow();
				await learnReply(tx, draft, request, approved.revision);
				return {
					draft_id: draft.id,
					version: approved.revision,
					sha256: digest(request),
					status: "approved",
				};
			},
		);
		const live = livePublishContext.getStore();
		if (response.ok && live?.LIVE_CHANNEL) {
			const receipt: unknown = await response.clone().json();
			if (
				isArguments(receipt) &&
				receipt.replayed === true &&
				isInstant(receipt.scheduled_for) &&
				isUuid(receipt.draft_id) &&
				isChangeId(receipt.version)
			)
				await reconcileReplyDeadline(
					c.env.DATABASE_WRITER?.connectionString,
					live,
					{ draftId: receipt.draft_id, revision: receipt.version },
				);
		}
		return response;
	},
);

replyDrafts
	.get("/reply-drafts/sender", (c) =>
		answerNextRead(c, "read-reply-draft", (_, userId) =>
			replySender(c.env, userId),
		),
	)
	.get("/reply-drafts/:id/schedule-preview", async (c) => {
		const id = c.req.param("id");
		if (!isUuid(id)) return refuse(c, new Refusal(404, "not_found"));
		const query = readQuery(c, scheduleQuery);
		if (!query)
			return refuse(
				c,
				new Refusal(400, "invalid_field_value", {
					fields: ["choice", "local_time"],
				}),
			);
		return answerNextRead(c, "read-reply-draft", async (db, userId) => {
			const draft = await db
				.selectFrom("reply_draft")
				.select(["owner_user_id", "doc_work_id"])
				.where("id", "=", id)
				.executeTakeFirst();
			if (!draft) return new Refusal(404, "not_found");
			if (draft.owner_user_id !== userId)
				return new Refusal(403, "not_mailbox_owner");
			if (
				draft.doc_work_id &&
				!(
					await approvedReplyWork(
						c.env.DATABASE_WRITER?.connectionString,
						userId,
						id,
					)
				).includes(draft.doc_work_id)
			)
				return new Refusal(404, "not_found");
			const hold = await senderHold(c.env, userId);
			if (hold) return hold;
			const preference = await db
				.selectFrom("user_preference")
				.select("time_zone")
				.where("user_id", "=", userId)
				.executeTakeFirst();
			return resolveReplySchedule(
				query,
				preference?.time_zone ?? defaultPartnerTimeZone,
				Date.now(),
			);
		});
	})
	.get("/reply-drafts/:id", async (c) => {
		const id = c.req.param("id");
		if (!isUuid(id)) return refuse(c, new Refusal(404, "not_found"));
		return answerNextRead(c, "read-reply-draft", async (db, userId) => {
			const draft = await db
				.selectFrom("reply_draft as r")
				.innerJoin("email as e", "e.activity_id", "r.email_activity_id")
				.leftJoin("reply_draft_release as release", (join) =>
					join
						.onRef("release.draft_id", "=", "r.id")
						.onRef("release.approved_revision", "=", "r.revision"),
				)
				.leftJoinLateral(
					(eb) =>
						eb
							.selectFrom("reply_draft_release as history")
							.select("history.manifest")
							.whereRef("history.draft_id", "=", "r.id")
							.where("history.cancelled_at", "is not", null)
							.where("r.status", "=", "pending")
							.orderBy("history.approved_revision", "desc")
							.limit(1)
							.as("cancelled"),
					(join) => join.onTrue(),
				)
				.select([
					sql<
						ReplyAttachment[] | null
					>`coalesce(release.manifest, cancelled.manifest) -> 'attachments'`.as(
						"frozen_attachments",
					),
					draftSendOutcome.as("send_outcome"),
					"r.id as draft_id",
					"r.doc_work_id",
					"r.owner_user_id",
					"r.email_activity_id",
					"r.status",
					"r.failure_reason",
					"r.revision as version",
					"r.subject",
					"r.body",
					sql<
						string | null
					>`coalesce(cancelled.manifest ->> 'to', case when r.status = 'pending' then coalesce((
						select er.address from email_recipient er
						where er.activity_id = e.activity_id and er.kind = 'to' and exists (
							select from party_email pe where pe.party_id = r.owner_user_id and pe.address = e.sender)
							and not ${partnerAddress("er.address")}
						order by er.position limit 1
					), e.sender) else r.to_address end)`.as("to"),
					sql<
						string | null
					>`coalesce(cancelled.manifest ->> 'cc', case when r.status = 'pending' or release.review_required_at is not null then
						${otherPartnerEmail(sql.ref("r.owner_user_id"))} else r.cc_address end)`.as(
						"cc",
					),
				])
				.select((eb) => [
					sourceInMailbox(eb.ref("e.activity_id"), userId, {
						requireMailbox: sql<boolean>`${replyDraftNeedsMailbox} or cancelled.manifest is not null`,
					}).as("source_visible"),
					jsonObjectFrom(
						eb
							.selectFrom("activity as a")
							.whereRef("a.id", "=", "e.activity_id")
							.select([
								"a.id",
								"a.kind",
								"e.sender",
								senderLabel("e", false).as("sender_name"),
								"e.subject",
								"e.body",
							])
							.select((source) =>
								isoMillis(source.ref("a.happened_at")).as("happened_at"),
							),
					).as("source_activity"),
					jsonObjectFrom(
						eb
							.selectFrom("reply_draft_release as release")
							.whereRef("release.draft_id", "=", "r.id")
							.whereRef("release.approved_revision", "=", "r.revision")
							.select([
								"attempt_id",
								"outcome",
								"ready_at",
								isoMillis(sql.ref("scheduled_for")).as("scheduled_for"),
								isoMillis(sql.ref("dispatched_at")).as("dispatched_at"),
								"review_required_at",
								"failure_reason",
								"failed_at",
								"sent_item_id",
								"sent_at",
								"confirmed_at",
								"email_activity_id",
							]),
					).as("release"),
					jsonArrayFrom(
						eb
							.selectFrom("reply_draft_document as attachment")
							.innerJoin("document as d", "d.id", "attachment.document_id")
							.whereRef("attachment.reply_draft_id", "=", "r.id")
							.select(["d.id as document_id", "d.name", "d.content_type"])
							.orderBy("d.id"),
					).as("attachments"),
				])
				.where("r.id", "=", id)
				.executeTakeFirst();
			if (!draft) return new Refusal(404, "not_found");
			const {
				owner_user_id,
				doc_work_id,
				email_activity_id,
				source_visible,
				release,
				send_outcome,
				frozen_attachments,
				...detail
			} = draft;
			if (owner_user_id !== userId)
				return new Refusal(403, "not_mailbox_owner");
			if (!source_visible) return new Refusal(404, "not_found");
			if (
				doc_work_id &&
				!(
					await approvedReplyWork(
						c.env.DATABASE_WRITER?.connectionString,
						userId,
						id,
					)
				).includes(doc_work_id)
			)
				return new Refusal(404, "not_found");
			const { thread, sourceActivity } = await readHomeEmailThread(
				db,
				userId,
				email_activity_id,
			);
			let attachments = frozen_attachments ?? detail.attachments;
			if (frozen_attachments?.length) {
				const visible = await db
					.selectFrom("document as d")
					.select("d.id")
					.where(
						"d.id",
						"in",
						frozen_attachments.map((file) => file.document_id),
					)
					.where(replyAttachmentAccess(userId))
					.execute();
				const visibleIds = new Set(visible.map(({ id }) => id));
				attachments = frozen_attachments.filter((file) =>
					visibleIds.has(file.document_id),
				);
			}
			return {
				...detail,
				managed_sender: await replySender(c.env, userId),
				attachments,
				...(release && { release }),
				...(send_outcome && { send_outcome }),
				...(release?.review_required_at &&
					(await readClosedReview(
						db,
						id,
						email_activity_id,
						c.env.DATABASE_WRITER?.connectionString,
					))),
				source_activity: sourceActivity ?? detail.source_activity,
				thread,
			};
		});
	})
	.post("/reply-drafts/:id/edit", (c) => savePendingDraft(c, "edit"))
	.post("/reply-drafts/:id/dismissal", (c) => savePendingDraft(c, "dismissal"))
	.post("/reply-drafts/:id/retry", saveRetry)
	.post("/reply-drafts/:id/send-now", (c) => changeSchedule(c, "send-now"))
	.post("/reply-drafts/:id/cancel", (c) => changeSchedule(c, "cancel"));

export const replyJobs = new Hono<ReplyEnv>()
	.post("/reply-drafts", async (c) => {
		const response = await answerNextSave(
			c,
			"reply-draft",
			(body) =>
				fit(body, create, [
					"idempotency_key",
					"activity_id",
					"subject",
					"body",
					"evidence",
				]),
			async (tx, request) => {
				const user = await owner(tx, c);
				const { activity_id, evidence, subject, body, mail } = request;
				const source = { activity_id, owner_user_id: user.id };
				await requireReplySource(tx, activity_id);
				if (mail)
					await checkTypedMail(tx, {
						activity_id,
						evidence,
						mail,
						user_id: await mailPartner(tx, c.get("stamp")),
						kind: "reply_draft",
					});
				if (
					await needsDocReview(c.env.DATABASE?.connectionString, {
						owner_user_id: user.id,
						activity_id,
						kind: "reply_draft",
					})
				)
					return routeMailReview(tx, activity_id, "reply_draft");
				const { id, revision, existing } = await storeReplyDraft(tx, source, {
					proposed_by_job: "mail_capture",
					evidence,
					subject,
					body,
				});
				return {
					draft_id: id,
					version: revision,
					...(existing && { existing }),
				} satisfies ReplyDraftReceipt;
			},
			200,
			undefined,
			undefined,
			async (tx, request, result) => {
				if (request.mail)
					await mailStillReadable(tx, c.get("stamp"), request.activity_id);
				return projectMailReview(tx, request, result);
			},
		);
		if (!response.ok) return response;
		const body: JsonObject = await response.json();
		return c.json(
			body,
			body.existing || body.status === "review_in_doc" ? 200 : 201,
		);
	})
	.post("/reply-drafts/:id/delivery", (c) =>
		answerNextSave(
			c,
			"reply-delivery",
			(body) => {
				const draft_id = c.req.param("id");
				if (!isUuid(draft_id)) return new Refusal(404, "not_found");
				const parsed = fit(body, delivery, [
					"idempotency_key",
					"version",
					"sha256",
					"status",
					...(body.status === "sent"
						? (["sent_item_id", "sent_at"] as const)
						: (["reason"] as const)),
				]);
				if (parsed instanceof Refusal) return parsed;
				if (
					parsed.status === "sent"
						? parsed.reason !== undefined
						: parsed.sent_item_id !== undefined || parsed.sent_at !== undefined
				)
					return new Refusal(400, "invalid_field_value");
				return { ...parsed, draft_id };
			},
			async (tx, request) => {
				const draft = await locked(tx, c, request.draft_id);
				if (
					draft.revision !== request.version ||
					(await hasManagedRelease(tx, draft.id)) ||
					digest(draft) !== request.sha256
				)
					fail(new Refusal(409, "draft_changed", { version: draft.revision }));
				if (draft.status === "sent" && request.status === "sent") {
					if (draft.sent_item_id !== request.sent_item_id)
						fail(
							new Refusal(409, "already_sent", {
								sent_item_id: draft.sent_item_id,
							}),
						);
				} else {
					await moveDraft(tx, draft, request.status, {
						sent_item_id: request.sent_item_id ?? null,
						sent_at: request.sent_at ?? null,
						failure_reason: request.reason ?? null,
					}).execute();
				}
				return {
					draft_id: draft.id,
					version: draft.revision,
					status: request.status,
				};
			},
		),
	)
	.get("/reply-drafts", async (c) => {
		const query = readQuery(c, listQuery);
		if (!query) return refuse(c, new Refusal(400, "invalid_field_value"));
		const { after, limit, unconfirmed } = query;
		const reader = c.env.DATABASE;
		if (!reader) return refuse(c, new Refusal(503, "database_unavailable"));
		try {
			return c.json(
				await nextTransaction(reader.connectionString, "read", async (tx) => {
					const user = await owner(tx, c);
					await setNextReadViewer(tx, user.id);
					let query = tx
						.selectFrom("reply_draft")
						.selectAll()
						.select((eb) =>
							jsonArrayFrom(
								eb
									.selectFrom("reply_draft_document")
									.select("document_id")
									.whereRef("reply_draft_id", "=", "reply_draft.id")
									.orderBy("document_id"),
							).as("documents"),
						)
						.where("owner_user_id", "=", user.id)
						.where("status", "=", unconfirmed ? "failed" : "approved")
						.where(({ not, exists, selectFrom }) =>
							not(
								exists(
									selectFrom("reply_draft_release")
										.select("draft_id")
										.whereRef("draft_id", "=", "reply_draft.id"),
								),
							),
						);
					if (unconfirmed)
						query = query.where(
							sql<boolean>`failure_reason ~ '^unconfirmed_after_[0-9]+$'`,
						);
					if (after) query = query.where("id", ">", after);
					const rows = await query
						.orderBy("id")
						.limit(limit + 1)
						.execute();
					const page = rows.slice(0, limit);
					const drafts = page.map((d) => ({
						draft_id: d.id,
						version: d.revision,
						to: d.to_address,
						cc: d.cc_address,
						subject: d.subject,
						body: d.body,
						sha256: digest(d),
						document_ids: d.documents.map((r) => r.document_id),
					}));
					return {
						owner: user.slug,
						drafts,
						next_cursor: rows.length > page.length ? page.at(-1)?.id : null,
					};
				}),
			);
		} catch (error) {
			return refuse(
				c,
				error instanceof SaveRefusal
					? error.refusal
					: new Refusal(503, "database_unavailable"),
			);
		}
	});

replyJobs
	.get("/reply-draft-releases", (c) => listReleases(c, false))
	.get("/doc-email-releases", (c) => listReleases(c, true))
	.get("/reply-drafts/:id/documents/:document", fetchReleaseAttachment)
	.post("/reply-drafts/:id/claim", claimRelease)
	.post("/reply-drafts/:id/dispatch", dispatchRelease)
	.post("/reply-drafts/:id/binding", bindRelease)
	.post("/reply-drafts/:id/failure", failRelease);

type LockedDraft = Awaited<ReturnType<typeof locked>>;
type ReleaseDraft =
	| LockedDraft
	| NonNullable<Awaited<ReturnType<typeof lockDocEmailCopy>>>;

async function lockManagedDraft(
	tx: Transaction<DB>,
	c: Context<NextSaveEnv>,
	id: string,
	review = false,
) {
	await owner(tx, c);
	return (
		(await lockDocEmailCopy(tx, id)) ??
		(review ? lockedForReview(tx, c, id) : locked(tx, c, id))
	);
}

function decisionRef(draft: ReleaseDraft): DealDraft {
	return "doc" in draft
		? { kind: "doc_email", turn_id: draft.doc.id, version: draft.doc.version }
		: { kind: "reply", id: draft.id, revision: draft.revision };
}
const draftChanged = (version: number, reason?: string) =>
	new Refusal(409, "draft_changed", { version, ...(reason && { reason }) });

export async function replyEvidence(
	tx: Transaction<DB>,
	draftId: string,
	basis: "observed" | "release" | "writing" = "observed",
) {
	const observed = basis !== "release";
	const writing = basis === "writing";
	const {
		rows: [evidence],
	} = await sql<{
		conversation_id: string | null;
		source_visible: boolean;
		source_happened_at: string;
		same_conversation: boolean;
		activity_id: string | null;
		happened_at: string | null;
		after_source: boolean | null;
		newer: boolean | null;
		visible: boolean | null;
		body: string | null;
	}>`
		select source.conversation_id, a.happened_at::text as source_happened_at,
			${sourceInMailbox(sql.ref("source.activity_id"), sql.ref("d.owner_user_id"), { requireMailbox: true })} as source_visible,
			(r.draft_id is null or source.conversation_id = r.manifest ->> 'conversation_id') as same_conversation,
			reply.id as activity_id, reply.happened_at::text,
			reply.after_source, reply.newer, reply.visible, reply.body
		from reply_draft d
		${
			writing
				? sql`left join (email source join email_mailbox sm on sm.activity_id=source.activity_id and sm.user_id=knowledge_partner())
			on source.activity_id=d.email_activity_id and sm.user_id=d.owner_user_id
			left join activity a on a.id=source.activity_id`
				: sql`join email source on source.activity_id = d.email_activity_id
		join activity a on a.id = source.activity_id`
		}
		${observed ? sql`left join reply_draft_review_basis basis on basis.draft_id = d.id` : sql``}
		left join lateral (
			select release.* from reply_draft_release release where release.draft_id = d.id
				and (release.approved_revision = d.revision or (d.status = 'pending' and release.cancelled_at is not null))
			order by release.approved_revision desc limit 1
		) r on true
		left join lateral (
			select observed.id, observed.happened_at, access.visible, ${writing ? sql`null::text` : sql`case when access.visible then e.body end`} as body,
				(observed.happened_at, observed.id) > (a.happened_at, a.id) as after_source,
				(observed.happened_at, observed.id) > (a.happened_at, a.id) and
				(observed.happened_at, observed.id) > (
					coalesce((r.manifest ->> 'review_happened_at')::timestamptz, ${observed ? sql.ref("basis.review_happened_at") : null}::timestamptz, a.happened_at),
					coalesce((r.manifest ->> 'review_activity_id')::uuid, ${observed ? sql.ref("basis.review_activity_id") : null}::uuid, a.id)
				) as newer
			from email e join activity observed on observed.id = e.activity_id
			${writing ? sql`join email_mailbox m on m.activity_id=e.activity_id and m.user_id=knowledge_partner() and m.user_id=d.owner_user_id` : sql``}
			cross join lateral (
				select ${sourceInMailbox(sql.ref("e.activity_id"), sql.ref("d.owner_user_id"), { requireMailbox: true })} as visible
			) access
			where e.conversation_id = source.conversation_id and exists (
				select from party_email pe join app_user u on u.id = pe.party_id
				where pe.address = e.sender and u.is_account_partner and u.id <> d.owner_user_id
			)
				and not ${storedSelfNote(sql.ref("e.activity_id"))}
			order by observed.happened_at desc, observed.id desc
			limit 1
		) reply on true
		where d.id = ${draftId}
	`.execute(tx);
	if (!evidence) throw new Error("Reply draft source missing");
	return evidence;
}

async function readClosedReview(
	db: Transaction<DB>,
	draftId: string,
	sourceId: string,
	writer?: string,
) {
	// Verifying the sender's self note also checks their private Sent release records.
	const evidence = writer
		? await nextTransaction(writer, "job", (tx) =>
				replyEvidence(tx, draftId, "release"),
			)
		: await replyEvidence(db, draftId, "release");
	const review_required = true;
	if (
		!evidence.conversation_id ||
		!evidence.same_conversation ||
		!evidence.source_visible
	)
		return {
			review_required,
			review_block: { reason: "review_evidence_unavailable" },
		};
	if (!evidence.after_source)
		return { review_required, review_activity_id: sourceId };
	const exact = evidence.visible && {
		review_activity_id: evidence.activity_id,
	};
	return {
		review_required,
		...exact,
		...((evidence.newer || !evidence.visible) &&
			evidence.happened_at && {
				review_block: {
					reason: "newer_partner_reply",
					review_happened_at: new Date(evidence.happened_at).toISOString(),
					...exact,
					...(evidence.visible && { review_body: evidence.body }),
				},
			}),
	};
}

async function checkReview(
	tx: Transaction<DB>,
	draft: LockedDraft,
	refreshed?: string,
) {
	const evidence = await replyEvidence(tx, draft.id);
	const {
		conversation_id,
		activity_id,
		happened_at,
		source_visible,
		same_conversation,
	} = evidence;
	if (!conversation_id || !source_visible || (!same_conversation && !refreshed))
		return draftChanged(draft.revision, "review_evidence_unavailable");
	const exactReview = evidence.after_source
		? activity_id
		: draft.email_activity_id;
	if (
		(evidence.after_source && !evidence.visible) ||
		((evidence.newer || refreshed !== undefined) && refreshed !== exactReview)
	)
		return new Refusal(409, "draft_changed", {
			version: draft.revision,
			reason: "newer_partner_reply",
			review_activity_id: activity_id,
			review_happened_at: happened_at,
			...(evidence.visible && { review_body: evidence.body }),
		});
	return {
		conversation_id,
		review_activity_id:
			evidence.after_source || refreshed !== undefined ? exactReview : null,
		review_happened_at: evidence.after_source
			? happened_at
			: refreshed === undefined
				? null
				: evidence.source_happened_at,
	};
}

function currentRelease(
	tx: Transaction<DB>,
	draft: ReleaseDraft,
	revision = draft.revision,
) {
	return tx
		.selectFrom("reply_draft_release")
		.selectAll()
		.select([
			sql<boolean>`ready_at <= clock_timestamp()`.as("due"),
			sql<boolean>`coalesce(claim_expires_at > clock_timestamp(), false)`.as(
				"lease_live",
			),
		])
		.where("draft_id", "=", draft.id)
		.where("approved_revision", "=", revision)
		.executeTakeFirst();
}

function hasManagedRelease(tx: Transaction<DB>, draftId: string) {
	return tx
		.selectFrom("reply_draft_release")
		.select("draft_id")
		.where("draft_id", "=", draftId)
		.limit(1)
		.executeTakeFirst();
}

async function requireRelease(
	tx: Transaction<DB>,
	draft: ReleaseDraft,
	version: number,
) {
	if (draft.revision !== version) fail(draftChanged(draft.revision));
	const release = await currentRelease(tx, draft);
	if (!release) return fail(draftChanged(draft.revision));
	return release;
}

function changeRelease(tx: Transaction<DB>, draft: ReleaseDraft) {
	return tx
		.updateTable("reply_draft_release")
		.where("draft_id", "=", draft.id)
		.where("approved_revision", "=", draft.revision);
}

async function freezeRelease(
	tx: Transaction<DB>,
	draft: LockedDraft,
	values: { subject: string; body: string; to: string; cc: string },
	review: Exclude<Awaited<ReturnType<typeof checkReview>>, Refusal>,
	options: {
		attachments: ReplyAttachment[];
		scheduled_for?: string;
		retry?: { attempt_id: string; previous_attempt_id: string };
	},
) {
	const { subject, body, to, cc } = values;
	const { attachments, scheduled_for, retry } = options;
	const approved = await moveDraft(tx, draft, "approved", {
		subject,
		body,
		to_address: to,
		cc_address: cc,
		failure_reason: null,
	})
		.returning(["revision", "to_address", "cc_address"])
		.executeTakeFirstOrThrow();
	const manifest = {
		draft_id: draft.id,
		approved_revision: approved.revision,
		mailbox_user_id: draft.owner_user_id,
		source_activity_id: draft.email_activity_id,
		...review,
		subject,
		body,
		to: approved.to_address,
		cc: approved.cc_address,
		attachments,
	};
	const manifest_sha256 = sortedHash(manifest);
	await tx
		.insertInto("reply_draft_release")
		.values({
			draft_id: draft.id,
			approved_revision: approved.revision,
			mailbox_user_id: draft.owner_user_id,
			manifest,
			manifest_sha256,
			...(scheduled_for && { scheduled_for, ready_at: scheduled_for }),
			...retry,
		})
		.execute();
	return {
		draft_id: draft.id,
		version: approved.revision,
		sha256: digest(values),
		manifest_sha256,
		status: "approved",
		...(scheduled_for && { scheduled_for }),
		...(retry && { attempt_id: retry.attempt_id }),
	};
}

async function approveRelease(
	tx: Transaction<DB>,
	draft: LockedDraft,
	request: Fitted<typeof submission>,
	env: ReplyEnv["Bindings"],
) {
	const scheduled_for =
		request.scheduled_for && new Date(request.scheduled_for).toISOString();
	if (scheduled_for && Date.parse(scheduled_for) <= Date.now())
		fail(new Refusal(422, "pick_another_send_time"));
	const review = await checkReview(tx, draft, request.review_activity_id);
	if (review instanceof Refusal) return fail(review);
	if (
		new Set(request.document_ids.map((id) => id.toLowerCase())).size !==
		request.document_ids.length
	)
		fail(new Refusal(422, "invalid_field_value", { fields: ["document_ids"] }));
	const attachments = await checkedAttachments(
		tx,
		env,
		draft.owner_user_id,
		request.document_ids,
	);
	await requireSender(env, draft.owner_user_id);
	return freezeRelease(tx, draft, request, review, {
		attachments,
		...(scheduled_for && { scheduled_for }),
	});
}

function releaseRequest<S extends Shape>(
	c: Context<NextSaveEnv>,
	body: JsonObject,
	shape: S,
	required: readonly (keyof (S & typeof draftVersion) & string)[],
) {
	const draft_id = c.req.param("id");
	if (!isUuid(draft_id)) return new Refusal(404, "not_found");
	const parsed = fit(body, { ...shape, ...draftVersion }, [
		"idempotency_key",
		"version",
		...required,
	]);
	return parsed instanceof Refusal ? parsed : { ...parsed, draft_id };
}

const mailboxLock = (tx: Transaction<DB>, mailbox: string) =>
	sql`select lock_reply_sent_mailbox(${mailbox}::uuid)`.execute(tx);

async function retryDocEmailRelease(
	tx: Transaction<DB>,
	draft: Extract<ReleaseDraft, { doc: unknown }>,
	release: Release,
	cc: string,
	request: { attempt_id: string; previous_attempt_id: string },
	env: ReplyEnv["Bindings"],
) {
	const weekly = await checkWeeklyRelease(tx, draft.doc, release);
	if (weekly.kind === "refused") return fail(weekly.refusal);
	if (
		weekly.kind === "current" &&
		!(await currentDocEmailGuidance(tx, draft.doc))
	)
		return fail(new Refusal(409, "guidance_changed"));
	const refusal = await checkDocEmailDestination(tx, draft.doc, [
		draft.recipient,
	]);
	if (refusal)
		return fail(
			new Refusal(409, "draft_changed", {
				version: draft.revision,
				...refusal,
			}),
		);
	await requireSender(env, draft.owner_user_id);
	const copy = await freezeDocEmailCopy(
		tx,
		draft.doc,
		{
			id: draft.id,
			version: draft.revision + 1,
			recipient: draft.recipient,
			cc,
			attachments:
				weekly.kind === "current"
					? []
					: await checkFrozenAttachments(tx, env, release),
		},
		{
			attempt_id: request.attempt_id,
			previous_attempt_id: request.previous_attempt_id,
		},
	);
	return { ...copy, status: "approved", sha256: digest(draft.doc) };
}

function saveRetry(c: Context<ReplyEnv>) {
	return answerNextSave(
		c,
		"reply-release-retry",
		(body) =>
			releaseRequest(
				c,
				body,
				{
					attempt_id: isUuid,
					previous_attempt_id: isUuid,
					review_activity_id: optional(isUuid),
				},
				["attempt_id", "previous_attempt_id"],
			),
		async (tx, request) => {
			const draft = await lockManagedDraft(tx, c, request.draft_id, true);
			const ref = decisionRef(draft);
			const recipient = "doc" in draft ? draft.recipient : draft.to_address;
			const checked = await checkDecisionDraft(
				tx,
				ref,
				draft.owner_user_id,
				"retry",
				recipient ? [recipient] : [],
			);
			const decisionRefusal = decisionDraftRefusal(checked, ref);
			if (decisionRefusal) return fail(decisionRefusal);
			if (
				"doc" in draft &&
				checked.kind === "current" &&
				!(await currentDocEmailGuidance(tx, draft.doc))
			)
				return fail(new Refusal(409, "guidance_changed"));
			const successor = await tx
				.selectFrom("reply_draft_release")
				.select([
					"approved_revision as version",
					"attempt_id",
					"manifest_sha256",
					sql<string>`manifest ->> 'subject'`.as("subject"),
					sql<string>`manifest ->> 'body'`.as("body"),
				])
				.where("draft_id", "=", draft.id)
				.where("approved_revision", "=", request.version + 1)
				.where("previous_attempt_id", "=", request.previous_attempt_id)
				.executeTakeFirst();
			if (successor) {
				const { subject, body, ...receipt } = successor;
				return {
					draft_id: draft.id,
					status: "approved",
					sha256: digest({ subject, body }),
					...receipt,
				};
			}

			const release = await requireRelease(tx, draft, request.version);
			if (
				release.outcome !== "failed" ||
				release.attempt_id !== request.previous_attempt_id
			)
				return fail(draftChanged(draft.revision));
			const cc = await currentFrozenCc(tx, release);
			if (!cc) return fail(draftChanged(draft.revision, "partner_cc_changed"));
			if ("doc" in draft)
				return retryDocEmailRelease(tx, draft, release, cc, request, c.env);
			if (
				checked.kind === "current" &&
				(await replyNeedsDocReview(c.env.DATABASE?.connectionString, draft))
			)
				return fail(draftChanged(draft.revision, "review_in_doc"));
			if (draft.to_address === null) return fail(draftChanged(draft.revision));
			const review = await checkReview(tx, draft, request.review_activity_id);
			if (review instanceof Refusal) return fail(review);
			const attachments = await checkFrozenAttachments(tx, c.env, release);
			await requireSender(c.env, draft.owner_user_id);
			return freezeRelease(
				tx,
				draft,
				{
					subject: draft.subject,
					body: draft.body,
					to: draft.to_address,
					cc,
				},
				review,
				{
					attachments,
					retry: {
						attempt_id: request.attempt_id,
						previous_attempt_id: request.previous_attempt_id,
					},
				},
			);
		},
	);
}

function waitingRelease(release: Awaited<ReturnType<typeof requireRelease>>) {
	return (
		release.outcome === "pending" &&
		release.due &&
		!release.cancelled_at &&
		!release.dispatched_at &&
		!release.review_required_at
	);
}

type Release = Awaited<ReturnType<typeof requireRelease>>;

const currentReleaseCc = sql<boolean>`manifest ->> 'cc' = ${otherPartnerEmail(sql.ref("mailbox_user_id"))}`;

async function currentFrozenCc(tx: Transaction<DB>, release: Release) {
	const cc = isArguments(release.manifest) ? release.manifest.cc : undefined;
	return typeof cc === "string" &&
		cc &&
		cc === (await readOtherPartnerEmail(tx, release.mailbox_user_id))
		? cc
		: null;
}

const sameAttachments = (a: ReplyAttachment[], b: ReplyAttachment[]) =>
	sortedHash({ attachments: a }) === sortedHash({ attachments: b });

function frozenAttachments(release: Release) {
	const { manifest } = release;
	if (
		!isArguments(manifest) ||
		!isReplyAttachments(manifest.attachments) ||
		sortedHash(manifest) !== release.manifest_sha256
	)
		return fail(draftChanged(release.approved_revision));
	return manifest.attachments;
}

async function checkFrozenAttachments(
	tx: Transaction<DB>,
	env: AttachmentEnv["Bindings"],
	release: Release,
	expected = frozenAttachments(release),
) {
	const current = await checkedAttachments(
		tx,
		env,
		release.mailbox_user_id,
		expected.map((file) => file.document_id),
	);
	if (!sameAttachments(expected, current))
		return fail(new Refusal(422, "reply_attachment_unavailable"));
	return expected;
}

function closeForReview(tx: Transaction<DB>, draft: ReleaseDraft) {
	return changeRelease(tx, draft)
		.set({
			review_required_at: sql<string>`clock_timestamp()`,
			claim_token: null,
			claim_expires_at: null,
		})
		.execute();
}

async function rescheduleReview(
	tx: Transaction<DB>,
	draft: LockedDraft,
	reader: string | undefined,
) {
	const ref = decisionRef(draft);
	const checked = await checkDecisionDraft(
		tx,
		ref,
		draft.owner_user_id,
		"reschedule",
		draft.to_address ? [draft.to_address] : [],
	);
	const guidanceChanged =
		checked.kind === "current" && (await replyNeedsDocReview(reader, draft));
	const review =
		decisionDraftRefusal(checked, ref) ??
		(guidanceChanged ? draftChanged(draft.revision, "review_in_doc") : null) ??
		(await checkReview(tx, draft));
	if (!(review instanceof Refusal)) return;
	await closeForReview(tx, draft);
	const refusal = {
		state: "review_required",
		status: review.status,
		error: review.error,
		version: draft.revision,
	};
	const {
		reason,
		review_activity_id: blocked_activity_id,
		review_happened_at: blocked_at,
	} = review.extra;
	if (reason !== "newer_partner_reply")
		return {
			...refusal,
			reason:
				typeof reason === "string" ? reason : "review_evidence_unavailable",
		};
	if (!isUuid(blocked_activity_id) || typeof blocked_at !== "string")
		throw new Error("Blocking reply metadata missing");
	return { ...refusal, reason, blocked_activity_id, blocked_at };
}

async function changeSchedule(
	c: Context<ReplyEnv>,
	action: "send-now" | "cancel",
) {
	const response = await answerNextSave(
		c,
		`reply-release-${action}`,
		(body) => releaseRequest(c, body, {}, []),
		async (tx, request) => {
			const draft =
				action === "send-now"
					? await lockedForReview(tx, c, request.draft_id)
					: await locked(tx, c, request.draft_id);
			const release = await currentRelease(tx, draft, request.version);
			if (!release?.scheduled_for) return fail(draftChanged(draft.revision));
			const receipt = {
				draft_id: draft.id,
				version: release.approved_revision,
				attempt_id: release.attempt_id,
			};
			if (release.cancelled_at)
				return {
					...receipt,
					state: "cancelled",
					version: release.approved_revision + 1,
					status: "pending",
				};
			if (release.dispatched_at || release.outcome !== "pending")
				return {
					...receipt,
					state:
						release.dispatched_at && release.outcome === "pending"
							? "started"
							: release.outcome,
				};
			if (draft.revision !== request.version)
				return fail(draftChanged(draft.revision));
			if (action === "cancel") {
				await changeRelease(tx, draft)
					.set({
						cancelled_at: sql<string>`clock_timestamp()`,
						claim_token: null,
						claim_expires_at: null,
					})
					.execute();
				return {
					...receipt,
					state: "cancelled",
					version: draft.revision + 1,
					status: "pending",
				};
			}
			if (release.review_required_at) return fail(draftChanged(draft.revision));
			const review = await rescheduleReview(
				tx,
				draft,
				c.env.DATABASE?.connectionString,
			);
			if (review) return review;
			await requireSender(c.env, draft.owner_user_id);
			if (!release.due)
				await changeRelease(tx, draft)
					.set({ ready_at: sql<string>`least(ready_at, clock_timestamp())` })
					.execute();
			return { ...receipt, state: "ready" };
		},
	);
	if (!response.ok || action === "cancel") return response;
	const result: unknown = await response.clone().json();
	if (!isArguments(result) || result.state !== "review_required")
		return response;
	const { version, reason, blocked_activity_id, blocked_at } = result;
	if (!isChangeId(version))
		return refuse(c, new Refusal(503, "database_unavailable"));
	if (reason !== "newer_partner_reply")
		return refuse(
			c,
			draftChanged(
				version,
				typeof reason === "string" ? reason : "review_evidence_unavailable",
			),
		);
	if (!isUuid(blocked_activity_id) || typeof blocked_at !== "string")
		return refuse(c, draftChanged(version, reason));
	const happenedAt = new Date(blocked_at);
	if (!Number.isFinite(happenedAt.getTime()))
		return refuse(c, draftChanged(version, reason));
	return answerNextRead(c, "read-reply-draft", async (db, userId) => {
		const reply = await db
			.selectFrom("email")
			.select("body as review_body")
			.where("activity_id", "=", blocked_activity_id)
			.where(
				sourceInMailbox(sql.ref("email.activity_id"), userId, {
					requireMailbox: true,
				}),
			)
			.executeTakeFirst();
		return new Refusal(409, "draft_changed", {
			version,
			reason,
			...(reply && {
				review_activity_id: blocked_activity_id,
				review_happened_at: happenedAt.toISOString(),
				...reply,
			}),
		});
	});
}

async function fetchReleaseAttachment(c: Context<ReplyEnv>) {
	const { id, document } = c.req.param();
	if (!isUuid(id) || !isUuid(document))
		return refuse(c, new Refusal(404, "not_found"));
	const query = readQuery(c, attachmentQuery);
	if (!query)
		return refuse(
			c,
			new Refusal(400, "invalid_field_value", {
				fields: ["version", "claim_token"],
			}),
		);
	const { version, claim_token } = query;
	const writer = c.env.DATABASE_WRITER;
	if (!writer) return refuse(c, new Refusal(503, "database_unavailable"));
	try {
		const { expected, current } = await nextTransaction(
			writer.connectionString,
			"save",
			async (tx) => {
				await stampNextSave(tx, c.get("stamp"));
				const draft = await lockManagedDraft(tx, c, id);
				const release = await requireRelease(tx, draft, version);
				if (
					!waitingRelease(release) ||
					!release.lease_live ||
					release.claim_token !== claim_token
				)
					return fail(draftChanged(draft.revision));
				const expected = frozenAttachments(release).find(
					(file) => file.document_id === document.toLowerCase(),
				);
				if (!expected) return fail(new Refusal(404, "not_found"));
				const current = await replyAttachment(
					tx,
					document,
					draft.owner_user_id,
				);
				if (!current || !sameAttachments([expected], [current.entry]))
					return fail(new Refusal(422, "reply_attachment_unavailable"));
				return { expected, current };
			},
		);
		const body = await replyAttachmentBytes(c.env, current);
		if (!body) return fail(new Refusal(422, "reply_attachment_unavailable"));
		return new Response(body, {
			headers: {
				"Content-Type": expected.content_type,
				"Content-Length": String(expected.bytes),
				"Content-Disposition": documentDisposition(expected.name),
				"X-Content-Type-Options": "nosniff",
				"Cache-Control": "private, no-store",
			},
		});
	} catch (error) {
		return refuse(
			c,
			error instanceof SaveRefusal
				? error.refusal
				: new Refusal(503, "database_unavailable"),
		);
	}
}

function claimRelease(c: Context<ReplyEnv>) {
	return answerNextSave(
		c,
		"reply-release-claim",
		(body) => releaseRequest(c, body, {}, []),
		async (tx, request) => {
			const draft = await lockManagedDraft(tx, c, request.draft_id);
			const release = await requireRelease(tx, draft, request.version);
			if (!waitingRelease(release)) return fail(draftChanged(draft.revision));
			if (!(await currentFrozenCc(tx, release))) {
				await closeForReview(tx, draft);
				return {
					outcome: "review",
					version: draft.revision,
					reason: "partner_cc_changed",
				} as const;
			}
			if (release.lease_live) return fail(draftChanged(draft.revision));
			if ("doc" in draft && c.env.DATABASE_WRITER?.connectionString) {
				const weekly = await ownerWeeklyReleaseCheck(
					c.env.DATABASE_WRITER.connectionString,
					draft.doc,
					release,
				);
				if (weekly.kind === "refused") {
					await closeForReview(tx, draft);
					return {
						outcome: "review",
						version: draft.revision,
						reason: weekly.reason,
					} as const;
				}
			}
			try {
				await checkFrozenAttachments(tx, c.env, release);
			} catch (error) {
				if (
					!(error instanceof SaveRefusal) ||
					error.refusal.error !== "reply_attachment_unavailable"
				)
					throw error;
				await changeRelease(tx, draft)
					.set({
						attempt_id: release.attempt_id ?? crypto.randomUUID(),
						outcome: "failed",
						failure_reason: "reply_attachment_unavailable",
						failed_at: sql<string>`clock_timestamp()`,
						claim_token: null,
						claim_expires_at: null,
					})
					.execute();
				return { outcome: "failed" };
			}
			await requireSender(c.env, draft.owner_user_id);
			const lease = await changeRelease(tx, draft)
				.set({
					claim_token: crypto.randomUUID(),
					claim_expires_at: sql<string>`clock_timestamp() + interval '5 minutes'`,
				})
				.where(currentReleaseCc)
				.returning(["claim_token", "claim_expires_at"])
				.executeTakeFirst();
			if (!lease) {
				await closeForReview(tx, draft);
				return {
					outcome: "review",
					version: draft.revision,
					reason: "partner_cc_changed",
				} as const;
			}
			return {
				...lease,
				manifest: release.manifest,
				manifest_sha256: release.manifest_sha256,
				attempt_id: release.attempt_id,
			};
		},
		(result) => {
			if (result.outcome === "review")
				return new Refusal(409, "draft_changed", {
					version: result.version,
					reason: result.reason,
				});
			return result.outcome === "failed"
				? new Refusal(422, "reply_attachment_unavailable")
				: 200;
		},
	);
}

type DispatchClaim = {
	claim_token: string;
	attempt_id: string;
	manifest_sha256: string;
};

function dispatchWindow(
	tx: Transaction<DB>,
	draft: ReleaseDraft,
	claim: DispatchClaim,
) {
	return changeRelease(tx, draft)
		.where("mailbox_user_id", "=", draft.owner_user_id)
		.where("claim_token", "=", claim.claim_token)
		.where("manifest_sha256", "=", claim.manifest_sha256)
		.where("claim_expires_at", ">", sql<string>`clock_timestamp()`)
		.where("ready_at", "<=", sql<string>`clock_timestamp()`)
		.where("outcome", "=", "pending")
		.where("cancelled_at", "is", null)
		.where("dispatched_at", "is", null)
		.where("review_required_at", "is", null)
		.where((eb) =>
			eb.or([
				eb("attempt_id", "is", null),
				eb("attempt_id", "=", claim.attempt_id),
			]),
		);
}

async function ownerDispatchReview(
	connection: string,
	reader: string | undefined,
	draft: ReleaseDraft,
	release: Release,
	recipient: string,
) {
	const ref = decisionRef(draft);
	return docLinkOwnerTransaction(
		connection,
		draft.owner_user_id,
		async (tx) => {
			const current = await currentRelease(tx, draft);
			if (
				!current ||
				current.mailbox_user_id !== draft.owner_user_id ||
				current.manifest_sha256 !== release.manifest_sha256 ||
				current.claim_token !== release.claim_token ||
				!waitingRelease(current)
			)
				return {
					refusal: draftChanged(draft.revision),
					bound: false,
					weekly: false,
				};
			if ("doc" in draft) {
				const weekly = await checkWeeklyRelease(tx, draft.doc, release);
				if (weekly.kind === "refused")
					return { refusal: weekly.refusal, bound: true, weekly: true };
				if (weekly.kind === "current") {
					if (!(await currentDocEmailGuidance(tx, draft.doc)))
						return {
							refusal: new Refusal(409, "guidance_changed"),
							bound: true,
							weekly: true,
						};
					return { refusal: null, bound: true, weekly: true };
				}
			}
			const checked = await checkDecisionDraft(
				tx,
				ref,
				draft.owner_user_id,
				"dispatch",
				[recipient],
			);
			const refusal = decisionDraftRefusal(checked, ref);
			if (refusal) return { refusal, bound: true, weekly: false };
			const bound = checked.kind === "current";
			if (
				"doc" in draft &&
				bound &&
				!(await currentDocEmailGuidance(tx, draft.doc))
			)
				return {
					refusal: new Refusal(409, "guidance_changed"),
					bound,
					weekly: false,
				};
			if (
				bound &&
				!("doc" in draft) &&
				(await replyNeedsDocReview(reader, draft))
			)
				return {
					refusal: draftChanged(draft.revision, "review_in_doc"),
					bound,
					weekly: false,
				};
			return { refusal: null, bound, weekly: false };
		},
	);
}

async function grantDispatch(
	tx: Transaction<DB>,
	draft: ReleaseDraft,
	claim: DispatchClaim,
	release: Release,
	recipient: string,
	bound: boolean,
) {
	const destination =
		"doc" in draft
			? liveDocEmailDestination(draft.doc, recipient)
			: bound
				? noRecipientHold(recipient)
				: sql<boolean>`true`;
	const window = dispatchWindow(tx, draft, claim);
	const granted = await window
		.set({
			attempt_id: claim.attempt_id,
			dispatched_at: sql<string>`clock_timestamp()`,
		})
		.where(currentReleaseCc)
		.where(destination)
		.where(
			sql<boolean>`doc_release_matches(draft_id, approved_revision, manifest_sha256, claim_token)`,
		)
		.returning("attempt_id")
		.executeTakeFirst();
	if (granted) return granted;
	const cc = await currentFrozenCc(tx, release);
	await window
		.set({
			review_required_at: sql<string>`clock_timestamp()`,
			claim_token: null,
			claim_expires_at: null,
		})
		.execute();
	return draftChanged(
		draft.revision,
		!cc ? "partner_cc_changed" : bound ? "review_required" : undefined,
	);
}

async function checkDispatchTarget(
	tx: Transaction<DB>,
	draft: ReleaseDraft,
	recipient: string,
	attemptId: string,
	weekly: boolean,
) {
	if ("doc" in draft) {
		const refusal = await checkDocEmailDestination(tx, draft.doc, [recipient]);
		if (!refusal) return null;
		if (weekly) await closeForReview(tx, draft);
		else
			await changeRelease(tx, draft)
				.set({
					attempt_id: attemptId,
					outcome: "failed",
					failure_reason: refusal.hold_reason ?? refusal.reason,
					doc_refusal_reason: refusal.reason,
					failed_at: sql<string>`clock_timestamp()`,
				})
				.execute();
		return new Refusal(409, "draft_changed", {
			version: draft.revision,
			...refusal,
		});
	}
	const review = await checkReview(tx, draft);
	if (review instanceof Refusal) {
		await closeForReview(tx, draft);
		return review;
	}
	return null;
}

async function dispatchRelease(c: Context<ReplyEnv>) {
	const body: unknown = await c.req.json().catch(() => undefined);
	if (!isArguments(body)) return refuse(c, new Refusal(400, "invalid_json"));
	const request = releaseRequest(
		c,
		body,
		{
			claim_token: isUuid,
			attempt_id: isUuid,
			manifest_sha256: isDigest,
			staged_attachments: optional(isReplyAttachments),
		},
		["claim_token", "attempt_id", "manifest_sha256"],
	);
	if (request instanceof Refusal) return refuse(c, request);
	const writer = c.env.DATABASE_WRITER;
	if (!writer) return refuse(c, new Refusal(503, "database_unavailable"));
	try {
		const result = await nextTransaction(
			writer.connectionString,
			"save",
			async (tx) => {
				await stampNextSave(tx, c.get("stamp"));
				const draft = await lockManagedDraft(tx, c, request.draft_id, true);
				const release = await requireRelease(tx, draft, request.version);
				if (
					release.manifest_sha256 !== request.manifest_sha256 ||
					release.claim_token !== request.claim_token ||
					(release.attempt_id && release.attempt_id !== request.attempt_id)
				)
					return draftChanged(draft.revision);
				const receipt = {
					draft_id: draft.id,
					version: draft.revision,
					attempt_id: request.attempt_id,
				};
				if (release.dispatched_at) return { ...receipt, granted: false };
				if (!waitingRelease(release) || !release.lease_live)
					return draftChanged(draft.revision);
				if (!(await currentFrozenCc(tx, release))) {
					await closeForReview(tx, draft);
					return draftChanged(draft.revision, "partner_cc_changed");
				}
				const attachments = frozenAttachments(release);
				if (!sameAttachments(attachments, request.staged_attachments ?? []))
					return draftChanged(draft.revision, "attachments_not_staged");
				await checkFrozenAttachments(tx, c.env, release, attachments);
				const recipient = isArguments(release.manifest) && release.manifest.to;
				if (typeof recipient !== "string") return draftChanged(draft.revision);
				const ownerReview = await ownerDispatchReview(
					writer.connectionString,
					c.env.DATABASE?.connectionString,
					draft,
					release,
					recipient,
				);
				if (ownerReview.refusal) {
					await closeForReview(tx, draft);
					return ownerReview.refusal;
				}
				const targetRefusal = await checkDispatchTarget(
					tx,
					draft,
					recipient,
					request.attempt_id,
					ownerReview.weekly,
				);
				if (targetRefusal) return targetRefusal;
				await requireSender(c.env, draft.owner_user_id);
				if (ownerReview.weekly) {
					const postSender = await ownerDispatchReview(
						writer.connectionString,
						c.env.DATABASE?.connectionString,
						draft,
						release,
						recipient,
					);
					if (postSender.refusal) {
						await closeForReview(tx, draft);
						return postSender.refusal;
					}
				}
				const grant = await grantDispatch(
					tx,
					draft,
					request,
					release,
					recipient,
					ownerReview.bound,
				);
				return grant instanceof Refusal ? grant : { ...receipt, granted: true };
			},
		);
		return result instanceof Refusal ? refuse(c, result) : c.json(result);
	} catch (error) {
		if (error instanceof SaveRefusal) return refuse(c, error.refusal);
		if (sqlState(error) === "23505")
			return refuse(c, draftChanged(request.version));
		return refuse(c, new Refusal(503, "database_unavailable"));
	}
}

function bindRelease(c: Context<NextSaveEnv>) {
	return answerNextSave(
		c,
		"reply-release-binding",
		(body) =>
			releaseRequest(
				c,
				body,
				{ attempt_id: isUuid, binding_id: isStoredText },
				["attempt_id", "binding_id"],
			),
		async (tx, request) => {
			const draft = await lockManagedDraft(tx, c, request.draft_id);
			await mailboxLock(tx, draft.owner_user_id);
			const release = await requireRelease(tx, draft, request.version);
			if (
				!release.dispatched_at ||
				release.attempt_id !== request.attempt_id ||
				(release.binding_id !== null &&
					release.binding_id !== request.binding_id) ||
				(release.binding_id === null && release.outcome !== "pending")
			)
				return fail(draftChanged(draft.revision));
			if (!release.binding_id)
				await changeRelease(tx, draft)
					.set({ binding_id: request.binding_id })
					.execute();
			await sql`select reconcile_reply_sent_capture(${draft.owner_user_id}::uuid, ${request.binding_id})`.execute(
				tx,
			);
			return {
				draft_id: draft.id,
				version: draft.revision,
				attempt_id: request.attempt_id,
				binding_id: request.binding_id,
			};
		},
	);
}

function failRelease(c: Context<NextSaveEnv>) {
	return answerNextSave(
		c,
		"reply-release-failure",
		(body) =>
			releaseRequest(
				c,
				body,
				{
					attempt_id: isUuid,
					kind: (v: unknown): v is "not_submitted" | "delivery_report" =>
						v === "not_submitted" || v === "delivery_report",
					reason: optional(isStoredText),
					failed_at: optional(isInstant),
					claim_token: optional(isUuid),
				},
				[
					"attempt_id",
					"kind",
					...(body.kind === "not_submitted"
						? (["reason", "failed_at"] as const)
						: []),
				],
			),
		async (tx, request) => {
			const draft = await lockManagedDraft(tx, c, request.draft_id);
			await mailboxLock(tx, draft.owner_user_id);
			const release = await requireRelease(tx, draft, request.version);
			const exactAttempt = release.attempt_id === request.attempt_id;
			const exactClaim =
				!release.dispatched_at &&
				waitingRelease(release) &&
				release.lease_live &&
				release.claim_token === request.claim_token &&
				(release.attempt_id === null || exactAttempt);
			const receipt = {
				draft_id: draft.id,
				version: draft.revision,
				attempt_id: request.attempt_id,
			};
			if (request.kind === "delivery_report" && exactAttempt)
				return { ...receipt, outcome: release.outcome };
			if (
				request.kind !== "not_submitted" ||
				release.outcome !== "pending" ||
				(!(release.dispatched_at && exactAttempt) && !exactClaim)
			)
				return fail(draftChanged(draft.revision));
			await changeRelease(tx, draft)
				.set({
					attempt_id: request.attempt_id,
					outcome: "failed",
					failure_reason: request.reason,
					failed_at: request.failed_at,
				})
				.execute();
			return { ...receipt, outcome: "failed" };
		},
	);
}

async function listReleases(c: Context<NextSaveEnv>, doc: boolean) {
	const { after } = c.req.query();
	if (after !== undefined && !isUuid(after))
		return refuse(
			c,
			new Refusal(400, "invalid_field_value", { fields: ["after"] }),
		);
	const reader = c.env.DATABASE;
	if (!reader) return refuse(c, new Refusal(503, "database_unavailable"));
	try {
		return c.json(
			await nextTransaction(reader.connectionString, "read", async (tx) => {
				const user = await owner(tx, c);
				await setNextReadViewer(tx, user.id);
				const rows = await tx
					.selectFrom("reply_draft_release as r")
					.where((eb) =>
						doc
							? eb.and([
									eb("r.doc_email_draft_id", "is not", null),
									eb.not(
										eb.exists(
											eb
												.selectFrom("reply_draft_release as newer")
												.select("newer.draft_id")
												.whereRef("newer.draft_id", "=", "r.draft_id")
												.whereRef(
													"newer.approved_revision",
													">",
													"r.approved_revision",
												),
										),
									),
								])
							: eb.exists(
									eb
										.selectFrom("reply_draft as d")
										.select("d.id")
										.whereRef("d.id", "=", "r.home_draft_id")
										.whereRef("d.revision", "=", "r.approved_revision"),
								),
					)
					.select(["r.draft_id", "r.approved_revision as version"])
					.where("r.mailbox_user_id", "=", user.id)
					.where("r.outcome", "=", "pending")
					.where("r.ready_at", "<=", sql<string>`clock_timestamp()`)
					.where("r.dispatched_at", "is", null)
					.where("r.cancelled_at", "is", null)
					.where("r.review_required_at", "is", null)
					.where(
						sql<boolean>`coalesce(r.claim_expires_at <= clock_timestamp(), true)`,
					)
					.$if(after !== undefined, (q) =>
						q.where("r.draft_id", ">", after ?? ""),
					)
					.orderBy("r.draft_id")
					.limit(101)
					.execute();
				return {
					releases: rows.slice(0, 100),
					next_cursor: rows.length === 101 ? rows[99]?.draft_id : null,
				};
			}),
		);
	} catch (error) {
		return refuse(
			c,
			error instanceof SaveRefusal
				? error.refusal
				: new Refusal(503, "database_unavailable"),
		);
	}
}
