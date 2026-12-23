import { sql, type Transaction } from "kysely";
import type { DealDecisions } from "../shared/doc-deal-decisions.ts";
import { mailGroup, senderLabel } from "./home-email-thread.ts";
import {
	homeReviewGroups,
	markedDocMailGroups,
	type ProposalRouting,
	standaloneReplyDraft,
} from "./home-inbox-review.ts";
import {
	type DraftStatus,
	type ReviewMark,
	unconfirmedDelivery,
} from "./home-inbox-review-copy.ts";
import { homeDisplayText } from "./home-steps.ts";
import type { DB } from "./next-database.d.ts";

type MailReview = {
	item_id: string;
	suggestion: string;
	due_on: string | null;
	review_activity_id: string;
	review_happened_at: string;
	sender: string;
	subject: string;
};

type MailPriority = MailReview & {
	base_version: string;
	conversation_id: string | null;
} & (
		| {
				kind: "next_step" | "file_to_deal" | "possible_new_deal" | "phase_move";
				proposal_id: string;
				reply_draft_id: null;
				routing: ProposalRouting & { partner_ask_id: string | null };
		  }
		| {
				kind: "reply_draft";
				proposal_id: null;
				reply_draft_id: string;
				routing: null;
		  }
	);

const mailPriorityKinds = sql`('next_step', 'file_to_deal', 'possible_new_deal', 'phase_move')`;

type DocMailGroup = Pick<ReviewMark, "snoozed_until" | "waiting_reason"> & {
	draft_status: DraftStatus | null;
	failure_reason: string | null;
};

export async function readDocPriorityReviews(
	db: Transaction<DB>,
	userId: string,
) {
	const groups = homeReviewGroups(userId, { dashboard: true });
	const { drafts, suggestions } = markedDocMailGroups(userId);
	const { rows } = await sql<MailReview & { home_group: DocMailGroup }>`
		${groups}, mail_groups as (
			select mail_group, snoozed_until, waiting_reason, status as draft_status, failure_reason
			from (${drafts}) draft
			union all
			select mail_group, snoozed_until, waiting_reason, null, fallback_reply_draft->>'failure_reason'
			from (${suggestions}) suggestion
		), pending_reviews as (
			select id, 'suggestion:' || id as item_id, mail_group,
				activity_id, due_on, suggestion_title as suggestion, false as is_draft
			from visible_suggestions
			where status = 'pending' and activity_kind = 'email' and kind in ${mailPriorityKinds}
			union all
			select r.id, 'reply_draft:' || r.id, ${mailGroup},
				r.email_activity_id, null, 'Review reply draft', true
			from reply_draft r
			join email e on e.activity_id = r.email_activity_id
			where r.owner_user_id = ${userId}::uuid and r.status = 'pending'
				and ${standaloneReplyDraft()}
		), ranked as (
			select review.mail_group, review.item_id, review.suggestion, e.activity_id as review_activity_id,
				a.happened_at as review_happened_at, ${senderLabel("e")} as sender,
				coalesce(nullif(btrim(e.subject), ''), 'No subject') as subject,
				min(review.due_on) over (partition by e.activity_id) as due_on,
				row_number() over (partition by e.activity_id
					order by review.is_draft desc, review.due_on nulls last, review.id) as position
			from pending_reviews review
			join email e on e.activity_id = review.activity_id
			join activity a on a.id = e.activity_id
			join email_mailbox m on (m.activity_id, m.user_id) = (e.activity_id, ${userId}::uuid)
			where not exists (
				select from party_email pe join app_user u on u.id = pe.party_id where pe.address = e.sender
			)
		)
		select item_id, suggestion, due_on, review_activity_id, review_happened_at, sender, subject,
			to_jsonb(g) as home_group
		from ranked
		join mail_groups g using (mail_group)
		where position = 1
		order by due_on nulls last, review_happened_at, item_id
	`.execute(db);
	return rows
		.filter(
			({ home_group: group }) =>
				!group.snoozed_until &&
				!homeDisplayText(group.waiting_reason) &&
				group.draft_status !== "approved" &&
				!unconfirmedDelivery(group.failure_reason),
		)
		.slice(0, 10);
}

async function homeMailPriorityRows(
	db: Transaction<DB>,
	userId: string,
	limit: number,
	approvedWork?: readonly string[],
) {
	const { rows } = await sql<MailPriority>`
		${homeReviewGroups(userId, { approvedWork })}, pending_drafts as (
			select id, mail_group, source_change_id, email_activity_id
			from draft_cards where status = 'pending'
		), cards as (
			select coalesce('reply_draft:' || draft.id, 'suggestion:' || card.id) as item_id,
				coalesce(draft.source_change_id, standalone.source_change_id) as source_change_id,
				coalesce(draft.id, standalone.id) as mark_id,
				case when draft.id is not null then 'reply_draft' else 'proposal' end as mark_kind,
				case when draft.id is not null then array[draft.id] else standalone.member_ids end as mark_members,
				coalesce(draft.email_activity_id, card.latest_activity_id) as title_activity_id,
				case when draft.id is null then ref.id end as proposal_id,
				draft.id as reply_draft_id,
				case when draft.id is not null then 'reply_draft' else ref.kind end as kind,
				ref.activity_id, coalesce(draft.email_activity_id, ref.activity_id) as review_activity_id,
				ref.due_on,
				case when draft.id is null then jsonb_build_object(
					'ball_user_id', ref.ball_user_id, 'ball_display_name', ref.ball_display_name,
					'routing_revision', ref.routing_revision, 'partner_ask_id', ref.partner_ask_id
				) end as routing,
				case when draft.id is not null then 'Review reply draft' else ref.suggestion_title end as suggestion
			from suggestion_groups card
			join visible_suggestions ref using (activity_kind, source_key)
			left join pending_drafts draft on draft.mail_group = card.mail_group
			left join suggestion_cards standalone on standalone.id = card.id
			where card.activity_kind = 'email'
				and ref.status = 'pending'
				and ref.decision_position = 1
				and ref.kind in ${mailPriorityKinds}
			union all
			select 'reply_draft:' || card.id, card.source_change_id, card.id, 'reply_draft', array[card.id],
				card.email_activity_id, null, card.id, 'reply_draft', card.email_activity_id, card.email_activity_id, null, null, 'Review reply draft'
			from pending_drafts card
		), eligible as (
			select cards.*, e.conversation_id, a.happened_at, review.happened_at as review_happened_at,
				title_email.sender, title_email.sender_name, title_email.subject
			from cards
			join email e on e.activity_id = cards.activity_id
			join email title_email on title_email.activity_id = cards.title_activity_id
			join activity a on a.id = e.activity_id
			join activity review on review.id = cards.review_activity_id
			where not exists (
				select from party_email pe join app_user u on u.id = pe.party_id where pe.address = e.sender
			)
		), mark_targets as (
			select distinct mark_kind, mark_id, mark_members from eligible where mark_id is not null
		), latest_marks as (
			select distinct on (target.mark_kind, target.mark_id)
				target.mark_kind, target.mark_id, member.item_id, h.id as mark_version
			from mark_targets target
			cross join lateral unnest(target.mark_members) member(item_id)
			join change h on h.table_name = 'home_mark'
				and h.record = jsonb_build_object('user_id', ${userId}::uuid, 'item_kind', target.mark_kind, 'item_id', member.item_id)
			order by target.mark_kind, target.mark_id, h.id desc
		), ranked as (
			select eligible.*, history.mark_version,
				row_number() over (
					partition by conversation_id, case when conversation_id is null then activity_id end
					order by due_on nulls last, happened_at, coalesce(eligible.proposal_id, eligible.reply_draft_id)
				) as position
			from eligible
			left join latest_marks history using (mark_kind, mark_id)
			left join home_mark m on m.user_id = ${userId}::uuid
				and m.item_kind = eligible.mark_kind and m.item_id = coalesce(history.item_id, eligible.mark_id)
			where (m.snoozed_until > now()) is not true
		), picked as (
			select * from ranked where position = 1
			order by due_on nulls last, happened_at, item_id limit ${limit}
		)
		select item_id, source_change_id || ':' || coalesce(mark_version, 0) || ':inbox' as base_version,
			proposal_id, reply_draft_id, kind, suggestion, due_on, routing,
			conversation_id, ${senderLabel("title_email")} as sender,
			coalesce(nullif(btrim(subject), ''), 'No subject') as subject, review_activity_id, review_happened_at
		from picked title_email
		order by due_on nulls last, happened_at, item_id
	`.execute(db);
	return rows;
}

export async function readHomeMailPriorities(
	db: Transaction<DB>,
	userId: string,
	approvedWork?: readonly string[],
) {
	const limit = 25;
	const rows = await homeMailPriorityRows(db, userId, limit + 1, approvedWork);
	return {
		ok: true,
		schema_version: "home-mail-priorities.v1",
		items: rows
			.slice(0, limit)
			.map(
				({
					review_activity_id,
					review_happened_at,
					sender,
					subject,
					routing,
					...row
				}) => ({
					...row,
					...routing,
					title: `${sender} · ${subject}`,
					sender,
					subject,
					source_activity: {
						kind: "email",
						id: review_activity_id,
						happened_at: new Date(review_happened_at).toISOString(),
					},
				}),
			),
		more: rows.length > limit,
	};
}

export async function readHomeDealDecisions(
	tx: Transaction<DB>,
	owner: string,
	now: string,
): Promise<DealDecisions> {
	const { readInboundDecisions } = await import("./deals/inbound-decision.ts");
	const { readNudges } = await import("./deals/nudge.ts");
	const inbound = await readInboundDecisions(tx, owner);
	const nudges = await readNudges(tx, owner, now);
	return {
		decisions: [...inbound.decisions, ...nudges.decisions],
		withdrawn: [...inbound.withdrawn, ...nudges.withdrawn],
		handled: inbound.handled,
	};
}
