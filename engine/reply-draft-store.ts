import type { Context } from "hono";
import {
	type Expression,
	sql,
	type Transaction,
	type Updateable,
} from "kysely";
import { storedSelfNote } from "./activity/filing-evidence.ts";
import { Refusal } from "./answer.ts";
import { assignAttentionRelease } from "./attention-sweeps.ts";
import { partnerAddress } from "./deals/attention.ts";
import { checkDecisionDraft, decisionDraftRefusal } from "./doc-deal-mail.ts";
import { learnDraft } from "./doc-preference-learning.ts";
import {
	lockReplyReviewConversation,
	sourceInMailbox,
} from "./home-email-thread.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB, ReplyDraft } from "./next-database.d.ts";
import type { NextSaveEnv } from "./next-door.ts";
import { answeredDraftReason, replacedDraftReason } from "./reply-dismissal.ts";
import { SaveRefusal } from "./save.ts";

export const fail = (refusal: Refusal): never => {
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

export function moveDraft(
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

export async function owner(tx: Transaction<DB>, c: Context<NextSaveEnv>) {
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
export async function locked(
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

export async function lockedForReview(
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

export type LockedDraft = Awaited<ReturnType<typeof locked>>;

const conversationKey = (
	ownerUserId: string,
	conversation: string | Expression<string>,
) =>
	sql<string>`'reply draft ' || ${ownerUserId}::text || ' ' || ${conversation}`;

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
				else ${conversationKey(owner_user_id, sql.ref("conversation_id"))} end, 0))
		from email where activity_id = ${activity_id}
	`.execute(tx);
	return source?.conversation_id ?? null;
}

export async function lockConversationDrafts(
	tx: Transaction<DB>,
	ownerUserId: string,
	conversation: string,
) {
	await sql`select pg_advisory_xact_lock(
		hashtextextended(${conversationKey(ownerUserId, conversation)}, 0))`.execute(
		tx,
	);
}

export async function requireReplySource(
	tx: Transaction<DB>,
	activityId: string,
) {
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
	if (conversation) await dismissOlderDrafts(tx, owner_user_id, conversation);
	return { ...draft, existing: false };
}

export async function dismissOlderDrafts(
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
	await dismissDrafts(tx, older, replacedDraftReason);
}

// A follow-up is drafted on the partner's own email, for the first outside person it went to.
export const pendingReplyTo = (draft: "r" | "d", source: "e" | "source") =>
	sql<string>`coalesce((
		select er.address from email_recipient er
		where er.activity_id = ${sql.ref(`${source}.activity_id`)} and er.kind = 'to' and exists (
			select from party_email pe
			where pe.party_id = ${sql.ref(`${draft}.owner_user_id`)} and pe.address = ${sql.ref(`${source}.sender`)})
			and not ${partnerAddress("er.address")}
		order by er.position limit 1
	), ${sql.ref(`${source}.sender`)})`;

// A forward, a copy or a note to someone else leaves the person the draft is for still waiting.
export async function dismissAnsweredDrafts(
	tx: Transaction<DB>,
	ownerUserId: string,
	conversation: string,
	outboundActivityId: string,
) {
	await lockConversationDrafts(tx, ownerUserId, conversation);
	const { rows } = await sql<PendingReply>`
		select d.id, d.revision, d.status from reply_draft d
		join email source on source.activity_id = d.email_activity_id
		join activity asked on asked.id = source.activity_id
		join activity outbound on outbound.id = ${outboundActivityId}
		where d.owner_user_id = ${ownerUserId} and d.status = 'pending'
			and source.conversation_id = ${conversation}
			and asked.happened_at <= outbound.happened_at
			and exists (
				select from email_recipient answered
				where answered.activity_id = outbound.id and answered.kind = 'to'
					-- A cancelled send keeps the recipient its owner chose.
					and answered.address = coalesce((
						select history.manifest ->> 'to' from reply_draft_release history
						where history.draft_id = d.id and history.cancelled_at is not null
						order by history.approved_revision desc limit 1
					), ${pendingReplyTo("d", "source")})
			)
		order by d.id
	`.execute(tx);
	await dismissDrafts(tx, rows, answeredDraftReason);
}

async function dismissDrafts(
	tx: Transaction<DB>,
	drafts: PendingReply[],
	dismiss_reason: string,
) {
	for (const draft of drafts)
		await moveDraft(tx, draft, "dismissed", { dismiss_reason }).execute();
}

export function learnReply(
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

export const draftChanged = (version: number, reason?: string) =>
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

export async function readClosedReview(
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
