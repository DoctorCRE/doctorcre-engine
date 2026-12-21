import { createHash } from "node:crypto";
import {
	type Expression,
	type RawBuilder,
	sql,
	type Transaction,
} from "kysely";
import { jsonObjectFrom } from "kysely/helpers/postgres";
import type { DealDecisions } from "../shared/doc-deal-decisions.ts";
import type { HomeDisplayDeal, HomeTaskCategory } from "../shared/home.ts";
import { callFollowUpFor } from "./activity/call-recorder.ts";
import {
	filedDealRequest,
	filingChoices,
	filingReviewEvidence,
	filingReviewTitle,
	filingScope,
} from "./activity/filing-evidence.ts";
import { lockEmail } from "./activity/next-record.ts";
import { isoMillis, Refusal } from "./answer.ts";
import {
	attentionReleaseAllows,
	type ReleasedAttentionItem,
} from "./attention-sweeps.ts";
import {
	decisionPosition,
	decisionSource,
	mailGroup,
	readHomeEmailThread,
	repliedFromOutlook,
	replyDraftNeedsMailbox,
	senderLabel,
	sourceInMailbox,
} from "./home-email-thread.ts";
import {
	currentEmailSummary,
	emailSuggestionTitle,
	filingEmailTitle,
	savedEmailAction,
	savedEmailTitle,
} from "./home-email-title.ts";
import {
	type HomeActivity,
	homeContactLabel,
	homeDay,
	homeDisplayText,
	homeStepText,
	homeTaskCategory,
	homeWhy,
} from "./home-steps.ts";
import { homeTitle } from "./home-title.ts";
import { nextTransaction, setNextReadViewer } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { callSuggestionCurrentStep } from "./open-step.ts";
import { activityDay, activityWhen, emailTopic } from "./plain-activity.ts";
import { pendingProposalReviewEligible } from "./proposal-review-eligibility.ts";
import { replacedDraftReason } from "./reply-dismissal.ts";
import { affiliationOn } from "./vendors/meetings-calendar.ts";

function standaloneReplyDraft(
	approvedWork: readonly string[] | "owner-session" = [],
) {
	const approved =
		approvedWork === "owner-session"
			? sql`exists (select from doc_work w where w.id = r.doc_work_id and w.owner_user_id = r.owner_user_id and w.state = 'approved')`
			: sql`r.doc_work_id = any(${approvedWork}::uuid[])`;
	return sql<boolean>`(r.doc_work_id is null or ${approved})`;
}

export function approvedReplyWorkSql(
	owner: string | Expression<string>,
	draftId?: string,
) {
	return sql<{ id: string }>`
		select distinct w.id from doc_work w join reply_draft r on r.doc_work_id = w.id
		where w.owner_user_id = ${owner} and w.state = 'approved' and r.owner_user_id = ${owner}
		${draftId ? sql`and r.id = ${draftId}` : sql``}
	`;
}

export async function readApprovedReplyWork(
	tx: Transaction<DB>,
	owner: string,
	draftId?: string,
) {
	const { rows } = await approvedReplyWorkSql(owner, draftId).execute(tx);
	return rows.map(({ id }) => id);
}

// The protected reader cannot see Doc work. Fetch only approvals under the mailbox owner's RLS session.
export function approvedReplyWork(
	writer: string | undefined,
	owner: string,
	draftId?: string,
) {
	return writer
		? nextTransaction(writer, "job", async (tx) => {
				await setNextReadViewer(tx, owner);
				return readApprovedReplyWork(tx, owner, draftId);
			})
		: Promise.resolve([]);
}

type FilingReference = SuggestionReference & {
	activity_id: string;
	subject: string;
	scope: string | null;
	mailbox: string | null;
	groupable: boolean;
};

type ReviewRow = {
	filing_members: FilingReference[] | null;
	id: string;
	source_version: string;
	source_change_id: string;
	activity_at: string;
	context_label: string | null;
	open_url: string | null;
	mail_card_id: string | null;
};

type DraftStatus = "pending" | "approved" | "failed" | "sent";

type DealMailMember = { id: string; flagged: boolean };

type EmailContext = {
	vendor_party_id?: string | null;
	deal_mail_members?: DealMailMember[] | null;
	display_deal: HomeDisplayDeal | null;
	reference_party_id: string | null;
	party_facts: PartyFacts | null;
	email_sender: string | null;
	email_at: string | null;
	email_summary: string | null;
	email_action_title: string | null;
	email_quote: string | null;
};

type Draft = ReviewRow &
	EmailContext & {
		status: DraftStatus;
		mail_group: string;
		member_ids: string[] | null;
		suggestions: SuggestionReference[] | null;
		due_on: string | null;
		late_target: boolean;
		sent_at: string | null;
		sent_confirmed: boolean;
		schedule_waiting: boolean;
		failure_reason: string | null;
		email_activity_id: string;
		email_at: string;
		deal_id: string | null;
	};

type SuggestionReference = {
	id: string;
	kind: keyof typeof emailActions;
	activity_id: string | null;
	activity_kind: "email" | "call" | "meeting" | null;
	deal_id: string | null;
	party_id: string | null;
	property_id: string | null;
	candidate_id: string | null;
	partner_ask_id: string | null;
} & ProposalRouting;

type ProposalRouting = {
	ball_user_id: string;
	ball_display_name: string;
	routing_revision: string;
};

export const authorizedProposalRoutes = sql<
	ProposalRouting & { proposal_id: string; deal_id: string | null }
>`(
	select route.proposal_id, route.deal_id, route.ball_user_id,
		case when holder_user.is_account_partner and holder_user.slug in ('joe', 'dell')
			and lower(split_part(btrim(holder.name), ' ', 1)) = holder_user.slug
			then initcap(holder_user.slug) else holder.name end as ball_display_name,
		route.routing_revision::text as routing_revision
	from attention_proposal_routes() route
	join party holder on holder.id = route.ball_user_id
	join app_user holder_user on holder_user.id = route.ball_user_id
)`;

const isAuthorizedProposalHolder = (
	proposalId: Expression<string>,
	userId: string | Expression<string>,
) => sql<boolean>`
	${proposalId} in (select proposal_id from attention_proposal_routes()
		where ball_user_id = ${userId}::uuid)
`;

type Suggestion = ReviewRow &
	EmailContext &
	ProposalRouting &
	Pick<SuggestionReference, "activity_kind" | "kind"> & {
		partner_ask_id: string | null;
		activity_id: string | null;
		source_at: string | null;
		contact_name: string | null;
		source_summary: string | null;
		evidence: string | null;
		filing_scope: string | null;
		unfiled_sender: string | null;
		email_subject: string | null;
		decision_label: string | null;
		suggestion_title: string | null;
		due_on: string | null;
		late_target: boolean;
		fallback_reply_draft: {
			id: string;
			version: string;
			status: "approved" | "failed" | "sent";
			failure_reason: string | null;
		} | null;
		suggestions: SuggestionReference[];
		member_ids: string[];
	};

type PartyFacts = {
	role: string | null;
	vendor: boolean;
	prospect: boolean;
	warm: boolean;
};

export function homeVendorParty(
	party: Expression<unknown>,
	day: RawBuilder<unknown>,
) {
	return sql<string | null>`case when ${party} is not null then (
		select coalesce(
			(select r.party_id from party_role r
				where r.role = 'vendor' and r.party_id = (
					select min(pc.company_id::text)::uuid from party_company pc
					where pc.person_id = p.id and ${affiliationOn(day)}
					having count(distinct pc.company_id) = 1
				)),
			(select r.party_id from party_role r where r.role = 'vendor' and r.party_id = p.id)
		)
		from party p where p.id = coalesce(
			(select survivor_id from merged_party where id = ${party}), ${party}
		)
	) end`;
}

export const replacedStepReason =
	"Replaced by the accepted next step for this person";
const mailSource = sql<
	string | null
>`coalesce(${mailGroup}, 'conversation:' || lead_email.conversation_id)`;
const sourceKey = decisionSource("p", mailSource);

// Change rows are read under row security, which keeps a correlated `record = ...` lookup off the change_record index, so materialize once and hash-join.
const changeVersions = (table: string, records: RawBuilder<unknown>) => sql`
	with keys as materialized (
		select distinct jsonb_build_object('id', id) as record from ${records}
	), scoped_change as materialized (
		select c.record, c.id
		from change c
		where c.table_name = ${table}
			and exists (select from keys)
	)
	select (c.record ->> 'id')::uuid as record_id, max(c.id) as change_id
	from scoped_change c
	join keys on keys.record = c.record
	group by c.record
`;

const senderPartySql = (senders: RawBuilder<unknown>) => sql`
	select pe.address, min(p.name) as party_name, min(partner.slug) as partner_slug
	from party_email pe, party p
	left join app_user partner on partner.id = p.id
		and partner.is_account_partner and partner.slug in ('joe', 'dell')
	where p.id = pe.party_id
		and pe.address = any(array(${senders}))
	group by pe.address
	having count(*) = 1
`;

function resolvedSenderLabel(
	sender: Expression<string | null>,
	senderNameExpr: Expression<string | null>,
	spAlias: string,
	fallbackToAddress = true,
) {
	const senderName = sql`nullif(btrim(${senderNameExpr}), '')`;
	const spAddr = sql.ref(`${spAlias}.address`);
	const partyName = sql.ref(`${spAlias}.party_name`);
	const partnerSlug = sql.ref(`${spAlias}.partner_slug`);
	const resolvedName = sql`coalesce(${senderName}, ${partyName})`;
	return sql<string | null>`coalesce(
		case when ${spAddr} is not null then
			case when lower(split_part(btrim(${resolvedName}), ' ', 1)) = ${partnerSlug}
				then initcap(${partnerSlug}) else ${resolvedName} end
		end,
		${senderName}, ${fallbackToAddress ? sender : null}::text
	)`;
}

function draftRows(
	userId: string,
	mailGroups: RawBuilder<unknown> | undefined,
	draftId: string | undefined,
	at: string | undefined,
	releasedIds?: string[],
	requireMailbox = false,
	approvedWork?: readonly string[] | "owner-session",
) {
	const sender = resolvedSenderLabel(
		sql.ref("e.sender"),
		sql.ref("e.sender_name"),
		"sp",
	);
	return sql`
		with candidate_drafts as materialized (
			select r.id, r.status, r.sent_at, r.failure_reason, r.revision, r.changed_at, r.created_at,
				r.owner_user_id, r.email_activity_id, r.evidence, r.to_address, r.decided_at,
				release.outcome,
				delivery.sent_confirmed,
				coalesce(release.scheduled_for = release.ready_at and release.dispatched_at is null
					and release.review_required_at is null and release.outcome = 'pending', false) as schedule_waiting
			from reply_draft r
			left join reply_draft_release release on release.draft_id = r.id
				and release.approved_revision = r.revision
			cross join lateral (select r.status = 'sent' and release.outcome is not distinct from 'confirmed_sent' as sent_confirmed) delivery
			where r.owner_user_id = ${userId}::uuid
				and ${standaloneReplyDraft(approvedWork)}
				${at ? sql`and (r.status <> 'pending' or ${attentionReleaseAllows(userId, "reply_draft", sql.ref("r.id"), at)})` : sql``}
				${draftId ? sql`and r.id = ${draftId}` : sql``}
				${releasedIds ? sql`and r.id = any(${releasedIds}::uuid[])` : sql``}
				and ${sourceInMailbox(sql.ref("r.email_activity_id"), userId, {
					requireMailbox: requireMailbox || replyDraftNeedsMailbox,
				})}
				and r.status in ('pending', 'approved', 'failed', 'sent')
				and not (r.status = 'sent' and delivery.sent_confirmed and not coalesce(r.sent_at >= now() - interval '7 days', false))
		),
		draft_emails as materialized (
			select distinct on (e.activity_id) e.activity_id, e.conversation_id, e.sender, e.sender_name, e.body, a.happened_at
			from candidate_drafts cd
			join email e on e.activity_id = cd.email_activity_id
			join activity a on a.id = e.activity_id
			order by e.activity_id
		),
		draft_sender_party as (
			${senderPartySql(sql`select distinct sender from draft_emails where sender is not null`)}
		),
		${
			!draftId
				? sql`dismissed_drafts as materialized (
			select newer.conversation_id, source.happened_at, source.id, dismissed.decided_at
			from reply_draft dismissed
			join email newer on newer.activity_id = dismissed.email_activity_id
			join activity source on source.id = newer.activity_id
			where exists (select from candidate_drafts where status = 'pending')
				and dismissed.owner_user_id = ${userId}::uuid
				and dismissed.status = 'dismissed' and dismissed.changed_by_job is null
				and newer.conversation_id is not null
				and ${sourceInMailbox(sql.ref("newer.activity_id"), userId, { requireMailbox })}
		),`
				: sql``
		}
		draft_deals as (
			select about.activity_id, (array_agg(about.deal_id))[1] as deal_id
			from activity_about about
			where about.activity_id in (select email_activity_id from candidate_drafts)
				and about.deal_id is not null
			group by about.activity_id
			having count(*) = 1
		),
		drafts as (
			select r.id, r.status, r.sent_at, r.sent_confirmed, r.failure_reason, r.revision::text as source_version,
				r.schedule_waiting,
				${mailGroup} as mail_group, 'email:' || md5(${mailGroup}) as mail_card_id,
				${repliedFromOutlook} as replaced,
				(dropped_mark.item_id is not null) as dropped,
				coalesce(r.sent_at, r.changed_at) as activity_at, e.activity_id as email_activity_id, d.id as deal_id,
				e.happened_at as email_at, ${sender} as email_sender,
				case when strpos(e.body, r.evidence) > 0 then r.evidence end as email_quote,
				coalesce(d.name, ${sender}) as context_label,
				'/deals?deal=' || d.id as open_url,
				row_number() over (
					partition by r.sent_confirmed, e.conversation_id,
						case when e.conversation_id is null or r.sent_confirmed then e.activity_id end
					order by (r.outcome is not distinct from 'confirmed_sent'), (r.status = 'sent'), (r.status = 'approved') desc,
						e.happened_at desc, e.activity_id desc
				) as position
			from candidate_drafts r
			join draft_emails e on e.activity_id = r.email_activity_id
			left join home_mark dropped_mark on dropped_mark.user_id = r.owner_user_id
				and dropped_mark.item_kind = 'reply_draft' and dropped_mark.item_id = r.id
				and dropped_mark.disposition = 'dropped'
			left join draft_sender_party sp on sp.address = e.sender
			left join draft_deals dd on dd.activity_id = e.activity_id
			left join deal d on d.id = dd.deal_id
			where true
				${mailGroups ? sql`and ${mailGroup} in (${mailGroups})` : sql``}
				${
					!draftId
						? sql`and not exists (
					select from dismissed_drafts dismissed
					where r.status = 'pending'
						and dismissed.conversation_id = e.conversation_id
						and (dismissed.happened_at, dismissed.id) > (e.happened_at, e.activity_id)
						-- A draft created after the dismissal is fresh work, even on earlier mail.
						and dismissed.decided_at >= r.created_at
				)`
						: sql``
				}
		),
		-- A replaced or dropped draft keeps its rank so an older draft in the same conversation stays hidden.
		shown as materialized (select * from drafts where position = 1 and not replaced and not dropped)
		select shown.*, coalesce(version.change_id, 0) as draft_change_id
		from shown left join (${changeVersions("reply_draft", sql`shown`)}) version on version.record_id = shown.id
	`;
}

export const visibleSuggestion = (
	userId: string | Expression<string>,
	isHolder = isAuthorizedProposalHolder(sql.ref("p.id"), userId),
) => sql<boolean>`
	case
		when p.kind = 'workflow_step' then false
		when p.status = 'pending' then ${pendingProposalReviewEligible("p")} and ${isHolder}
		when p.decided_by_user_id = ${userId}::uuid then true
		when p.kind = 'next_step' and p.owner_party_id is not null then p.owner_party_id = ${userId}::uuid
		when p.kind = 'email_lead' then p.changed_for_user_id = ${userId}::uuid
		-- A call's follow-up goes to whoever recorded the call, whoever edited it since.
		when p.kind = 'log_call' or p.activity_kind = 'call' then ${callFollowUpFor(userId)}
		else p.changed_for_user_id = ${userId}::uuid
			or (p.status <> 'pending' and exists (
				select from change where table_name = 'proposal' and action = 'insert'
					and record = jsonb_build_object('id', p.id) and changed_for_user_id = ${userId}::uuid
			))
			or exists (select from email_mailbox m where m.activity_id = a.id and m.user_id = ${userId}::uuid)
			or (p.activity_kind = 'meeting' and ${userId}::uuid in (a.changed_by_user_id, a.changed_for_user_id))
	end
`;

export const visibleProposalDetail = (
	userId: string,
	requireMailbox = false,
) => sql<boolean>`
	p.status = 'pending'
	and ${sourceInMailbox(sql.ref("p.activity_id"), userId, { requireMailbox })}
	and case when p.kind = 'next_step_done'
		then step.owner_party_id = ${userId}::uuid and step.status = 'open'
		when p.kind = 'workflow_step'
		then ${isAuthorizedProposalHolder(sql.ref("p.id"), userId)}
		else ${visibleSuggestion(userId)} end
`;

export const mailFilingKinds = ["file_to_deal", "possible_new_deal"];

const mailFilingScope = (userId: string) => sql<string | null>`
	coalesce(${filingScope("p")}, case when p.activity_kind = 'email'
		and p.kind in (${sql.join(mailFilingKinds)})
		and ${sourceInMailbox(sql.ref("p.activity_id"), userId, { requireMailbox: true })}
		then 'deal' end)
`;

export async function readProposal(
	db: Transaction<DB>,
	userId: string,
	id: string,
	filingDealId?: string,
	mailActivityId?: string,
) {
	const visible = db
		.selectFrom("proposal as p")
		.leftJoin("activity as a", "a.id", "p.activity_id")
		.leftJoin("next_step as step", "step.id", "p.next_step_id")
		.innerJoin(authorizedProposalRoutes.as("route"), (join) =>
			join
				.onRef("route.proposal_id", "=", "p.id")
				.on("route.ball_user_id", "=", userId),
		)
		.where("p.id", "=", id)
		.where(visibleProposalDetail(userId, mailActivityId !== undefined));
	if (filingDealId) {
		const preview = await visible
			.innerJoin("email as e", "e.activity_id", "p.activity_id")
			.innerJoin("deal as selected", (join) =>
				join.on("selected.id", "=", filingDealId),
			)
			.where("p.activity_kind", "=", "email")
			.where(mailFilingScope(userId), "in", ["deal", "both"])
			.where((eb) =>
				mailActivityId ? eb("p.activity_id", "=", mailActivityId) : eb.and([]),
			)
			.where(sql<boolean>`coalesce((
				select phase from deal_phase_change where deal_id = selected.id
				order by happened_at desc limit 1
			), '') not in ('closed', 'dead')`)
			.select([
				"selected.name as deal_name",
				"route.ball_user_id",
				"route.ball_display_name",
				"route.routing_revision",
				sql<string>`coalesce(nullif(p.evidence, ${filingReviewEvidence}), left(e.body, 2000))`.as(
					"evidence",
				),
				sql<
					"another_deal" | "different_client" | null
				>`deal_filing_reason(p.activity_id, selected.id)`.as("reason"),
			])
			.executeTakeFirst();
		if (!preview) return new Refusal(404, "not_found");
		const hints = {
			another_deal:
				"This email is already filed to another deal. Explain why you are moving it.",
			different_client:
				"This deal's client isn't linked to this email. Explain why it belongs on this deal.",
		};
		const { reason, ...target } = preview;
		return {
			reason_required: reason !== null,
			hint: reason ? hints[reason] : null,
			...(mailActivityId && target),
		};
	}
	const proposal = await visible
		.leftJoin("partner_ask as ask", (join) =>
			join
				.onRef("ask.proposal_id", "=", "p.id")
				.on("ask.resolved_at", "is", null),
		)
		.leftJoin("candidate", "candidate.id", "p.candidate_id")
		.leftJoin("deal as d", "d.id", "p.deal_id")
		.leftJoin("party", "party.id", "p.party_id")
		.leftJoin("property", "property.id", "p.property_id")
		.select([
			"p.id as proposal_id",
			"route.ball_user_id",
			"route.ball_display_name",
			"route.routing_revision",
			"ask.id as partner_ask_id",
			"p.kind",
			"p.next_step_id",
			"p.deal_id",
			"p.party_id",
			"p.property_id",
			"p.owner_party_id",
			"p.from_phase",
			"p.to_phase",
			"p.phase_on",
			"p.from_stage",
			"p.to_stage",
			"p.how_found",
			"p.strength",
			"p.reason",
		])
		.select((eb) => [
			mailFilingScope(userId).as("filing_scope"),
			callSuggestionCurrentStep(userId).as("step_review"),
			"p.evidence",
			sql<
				string | null
			>`case when p.activity_kind = 'email' then p.activity_id end`.as(
				"email_source_id",
			),
			eb.fn.coalesce("p.what", "step.what").as("what"),
			eb.fn.coalesce("p.due_on", "step.due_on").as("due_on"),
			eb.fn
				.coalesce(
					"d.name",
					"party.name",
					"property.name",
					"property.address",
					"candidate.name",
				)
				.as("target_name"),
			sql<
				string | null
			>`candidate.source_row #>> '{reading,evidence_quote}'`.as(
				"evidence_quote",
			),
			sql<string | null>`candidate.source_row #>> '{reading,applies_to}'`.as(
				"applies_to",
			),
			sql`case when candidate.id is not null then json_build_object(
					'kind', 'email', 'id', null, 'summary', null, 'subject', null, 'body', null,
					'sender', candidate.source_row->>'address', 'sender_name', candidate.name,
					'happened_at', candidate.source_row->>'first_seen_at'
				) else ${jsonObjectFrom(
					eb
						.selectFrom("activity as source")
						.leftJoin("email as e", "e.activity_id", "source.id")
						.whereRef("source.id", "=", "a.id")
						.select((source) => [
							"source.id",
							"source.kind",
							"source.summary",
							"e.sender",
							senderLabel("e", false).as("sender_name"),
							"e.subject",
							"e.body",
							isoMillis(source.ref("source.happened_at")).as("happened_at"),
						]),
				)} end`.as("source_activity"),
		])
		.executeTakeFirst();
	if (!proposal) return new Refusal(404, "not_found");
	const { email_source_id, filing_scope, step_review, ...detail } = proposal;
	if (!email_source_id) return { ...detail, ...step_review };
	const { thread, sourceActivity, sourceSummary } = await readHomeEmailThread(
		db,
		userId,
		email_source_id,
	);
	return {
		...detail,
		...step_review,
		...(filing_scope && { filing_choices: filingChoices(filing_scope) }),
		source_activity: sourceActivity
			? { ...sourceActivity, summary: sourceSummary }
			: detail.source_activity,
		thread,
	};
}

function visibleSuggestions(
	userId: string,
	mailGroups: RawBuilder<unknown> | undefined,
	at: string | undefined,
	releasedIds?: string[],
	requireMailbox = false,
) {
	const sender = resolvedSenderLabel(
		sql.ref("r.raw_sender"),
		sql.ref("r.raw_sender_name"),
		"sp",
	);
	return sql`
		with raw_suggestions as materialized (
			select p.id, p.kind, p.status, a.id as activity_id,
				route.ball_user_id, route.ball_display_name, route.routing_revision, ask.id as partner_ask_id,
				case when lead_email.activity_id is not null then 'email' else coalesce(a.kind, p.activity_kind) end as activity_kind,
				p.created_at as activity_at, p.due_on,
				p.deal_id is not null or exists (
					select from party_role where party_id = p.party_id and role = 'vendor'
				) as late_target,
				contact.name as contact_name,
				a.summary as source_summary,
				p.evidence,
				case when p.kind = 'possible_new_deal' then ${filingScope("p")} end as filing_scope,
				coalesce(phase.label, lead_stage.label) as decision_label,
				coalesce(d.name, party.name, property.name, property.address, candidate.name) as base_context_label,
				case when p.activity_kind = 'call' then '/calls?session=' || a.id
					when d.id is not null then '/deals?deal=' || d.id
					when party.id is not null then '/relationships?node=party:' || party.id end as open_url,
				case
					when p.kind in ('next_step', 'log_call') then p.what
					when p.kind = 'phase_move' and a.kind in ('call', 'meeting')
						then 'Move ' || d.name || ' to ' || phase.label
					when p.kind = 'lead_stage_move' and a.kind in ('call', 'meeting')
						then 'Move ' || party.name || ' to ' || lead_stage.label
					when p.kind = 'new_lead' and a.kind in ('call', 'meeting')
						then 'Add ' || party.name || ' as a lead'
					when p.kind = 'phase_move' then 'Move to ' || phase.label
					when p.kind = 'file_to_deal' then 'File email to ' || d.name
					when p.kind = 'possible_new_deal' and ${filingScope("p")} is not null
						then ${filingReviewTitle}
					when p.kind = 'possible_new_deal' then 'Review possible new deal'
					when p.kind = 'lead_stage_move' then 'Review lead stage'
					when p.kind = 'email_lead' then candidate.name || ' · Possible lead'
					else 'Review new lead'
				end as suggestion_title,
				e.sender as raw_sender,
				e.sender_name as raw_sender_name,
				candidate.name as raw_candidate_name,
				candidate.source_row->>'address' as raw_candidate_address,
				e.subject as email_subject,
				case when p.kind in ('file_to_deal', 'possible_new_deal') and p.activity_kind = 'email' then
					jsonb_build_object('subject', e.subject, 'scope', ${mailFilingScope(userId)},
						'mailbox', p.changed_for_user_id, 'groupable', e.conversation_id is not null and ask.id is null
							and not exists (select from activity_about filed where filed.activity_id = p.activity_id and filed.deal_id is not null))
				end as filing,
				case when p.kind in ('file_to_deal', 'possible_new_deal') and not exists (
					select from activity_about where activity_id = e.activity_id and deal_id is not null
				) then e.sender end as unfiled_sender,
				case when strpos(e.body, p.evidence) > 0 then p.evidence end as email_quote,
				a.happened_at as source_at,
				coalesce(a.happened_at::text, candidate.source_row->>'first_seen_at') as email_at,
				${mailSource} as mail_group,
				${sourceKey} as source_key,
				${decisionPosition("p", sourceKey)} as decision_position,
				'email:' || md5(${mailGroup}) as mail_card_id,
				coalesce(lead_email.activity_id, a.id) as group_activity_id,
				coalesce(lead_email.happened_at, a.happened_at) as group_source_at,
				jsonb_build_object(
					'id', p.id, 'kind', p.kind, 'activity_id', p.activity_id,
					'activity_kind', p.activity_kind, 'deal_id', p.deal_id, 'party_id', p.party_id,
					'property_id', p.property_id, 'candidate_id', p.candidate_id,
					'ball_user_id', route.ball_user_id, 'ball_display_name', route.ball_display_name,
					'routing_revision', route.routing_revision, 'partner_ask_id', ask.id
				) as reference
			from proposal p
			left join ${authorizedProposalRoutes} route on route.proposal_id = p.id
				and route.ball_user_id = ${userId}::uuid
			left join partner_ask ask on ask.proposal_id = p.id and ask.resolved_at is null
			left join candidate on candidate.id = p.candidate_id
			left join lateral (
				select matched.activity_id, matched.conversation_id, mail.happened_at,
					matched.message_id = candidate.source_row->>'message_id' as exact_message
				from email matched
				join email_mailbox m on m.activity_id = matched.activity_id and m.user_id = ${userId}::uuid
				join activity mail on mail.id = matched.activity_id
				where p.kind = 'email_lead' and (
					matched.message_id = candidate.source_row->>'message_id'
					or matched.conversation_id = candidate.source_row->>'conversation_id'
				)
				order by exact_message desc nulls last, mail.happened_at desc, matched.activity_id
				limit 1
			) lead_email on true
			left join activity a on a.id = coalesce(p.activity_id,
				case when lead_email.exact_message then lead_email.activity_id end)
			left join email e on e.activity_id = a.id
			left join party contact on contact.id = a.from_party_id
			left join deal d on d.id = p.deal_id
			left join party on party.id = p.party_id
			left join property on property.id = p.property_id
			left join phase on phase.slug = p.to_phase
			left join stage lead_stage on lead_stage.role = 'lead' and lead_stage.slug = p.to_stage
			where p.kind <> 'next_step_done'
				${releasedIds ? sql`and p.id = any(${releasedIds}::uuid[])` : sql``}
				${at ? sql`and (p.status <> 'pending' or ${attentionReleaseAllows(userId, "proposal", sql.ref("p.id"), at)})` : sql``}
				${mailGroups ? sql`and ${mailSource} in (${mailGroups})` : sql``}
				and ${visibleSuggestion(userId, sql<boolean>`route.proposal_id is not null`)}
				and ${sourceInMailbox(sql.ref("p.activity_id"), userId, {
					requireMailbox:
						requireMailbox &&
						sql<boolean>`p.activity_kind is not distinct from 'email'`,
				})}
		),
		suggestion_sender_party as (
			${senderPartySql(sql`select distinct raw_sender from raw_suggestions where raw_sender is not null`)}
		)
		select r.id, r.kind, r.status, r.activity_id,
			r.ball_user_id, r.ball_display_name, r.routing_revision, r.partner_ask_id,
			r.activity_kind, r.activity_at, r.due_on, r.late_target,
			r.contact_name, r.source_summary, r.evidence, r.filing_scope, r.decision_label,
			coalesce(r.base_context_label, ${sender}) as context_label,
			r.open_url, r.suggestion_title,
			coalesce(${sender}, nullif(btrim(r.raw_candidate_name), ''), r.raw_candidate_address) as email_sender,
			r.email_subject, r.filing, r.unfiled_sender, r.email_quote, r.source_at, r.email_at,
			r.mail_group, r.source_key, r.decision_position, r.mail_card_id,
			r.group_activity_id, r.group_source_at, r.reference
		from raw_suggestions r
		left join suggestion_sender_party sp on sp.address = r.raw_sender
	`;
}

function filingMembers(card: ReviewRow) {
	if (!card.filing_members) return {};
	const candidates = new Map<string, string[]>();
	for (const member of card.filing_members) {
		const options = candidates.get(member.activity_id) ?? [];
		options.push(JSON.stringify([member.kind, member.deal_id, member.scope]));
		candidates.set(member.activity_id, options);
	}
	return {
		filing_members: card.filing_members.map(
			({ id, scope, mailbox, groupable, ...member }) => ({
				...member,
				proposal_id: id,
				filing_choices: filingChoices(scope),
				...(groupable &&
					mailbox &&
					card.mail_card_id && {
						display_group: createHash("sha256")
							.update(
								JSON.stringify([
									mailbox,
									card.mail_card_id,
									member.kind,
									member.deal_id,
									scope,
									candidates.get(member.activity_id)?.sort(),
								]),
							)
							.digest("hex"),
					}),
			}),
		),
	};
}

function suggestionRows(dashboard: boolean) {
	return sql`
		with grouped as (
			select visible.*,
				first_value(group_activity_id) over latest_source as latest_activity_id,
				row_number() over same_source as position,
				coalesce(version.change_id, 0) as proposal_version,
				max(coalesce(version.change_id, 0)) over source_group as suggestion_change_id,
				array_agg(id) over all_members as member_ids,
				array_agg(id) filter (where status = 'pending' and kind <> 'email_lead') over all_members as pending_member_ids,
				md5(string_agg(id::text, ':') filter (where status = 'pending') over all_members) as source_version,
				jsonb_agg(reference || filing) filter (where status = 'pending' and filing is not null) over all_members as filing_members,
				jsonb_agg(reference)
					filter (where status = 'pending' and decision_position = 1 ${dashboard ? sql`and kind <> 'email_lead'` : sql``}) over all_members as suggestions
			from visible_suggestions visible
			left join (${changeVersions("proposal", sql`visible_suggestions`)}) version on version.record_id = visible.id
			window source_group as (partition by activity_kind, source_key), latest_source as (source_group order by (status = 'pending') desc, group_source_at desc, group_activity_id desc),
			same_source as (source_group order by (status = 'pending') desc, (kind = 'email_lead'), activity_at desc, id),
			all_members as (same_source rows between unbounded preceding and unbounded following)
		)
		select * from grouped where position = 1 and status = 'pending'
	`;
}

function homeReviewGroups(
	userId: string,
	{
		dashboard = false,
		emailActivityIds,
		draftId,
		at,
		released,
		requireMailbox,
		urgentDealContext,
		dealContext,
		approvedWork,
	}: {
		dashboard?: boolean;
		emailActivityIds?: string[] | undefined;
		draftId?: string | undefined;
		at?: string | undefined;
		released?: readonly ReleasedAttentionItem[] | undefined;
		requireMailbox?: boolean | undefined;
		urgentDealContext?: boolean | undefined;
		dealContext?: boolean | undefined;
		approvedWork?: readonly string[] | "owner-session" | undefined;
	} = {},
) {
	const mailGroups =
		emailActivityIds &&
		sql`select ${mailGroup} from email e where e.activity_id = any(${emailActivityIds}::uuid[])`;
	const needDealState = Boolean(dealContext || urgentDealContext);
	return sql`
		with draft_groups as (${draftRows(
			userId,
			mailGroups,
			draftId,
			at,
			released
				?.filter((item) => item.source_kind === "reply_draft")
				.map((item) => item.source_id),
			requireMailbox,
			approvedWork,
		)}),
		visible_suggestions as (${visibleSuggestions(
			userId,
			mailGroups,
			at,
			released
				?.filter((item) => item.source_kind === "proposal")
				.map((item) => item.source_id),
			requireMailbox,
		)}),
		suggestion_groups as (${suggestionRows(dashboard)}),
		${
			needDealState
				? sql`review_deal_state as materialized (
			select d.id, d.name::text as name, state.cohort, state.parked,
				(state.cohort = 'open' and not state.parked) as active,
				d.needs_attention
			from deal d, deal_state state
			where state.deal_id = d.id
		),
		review_source_deals as materialized (
			select about.activity_id,
				jsonb_build_object('deal',
					case when count(*) = 1 and bool_and(d.active)
						then jsonb_build_object('id', min(d.id::text), 'name', min(d.name)) end
				) as decision
			from activity_about about
			join review_deal_state d on d.id = about.deal_id
			where about.activity_id in (
				select email_activity_id from draft_groups
				union select activity_id from visible_suggestions where activity_id is not null
			)
			group by about.activity_id
		),`
				: sql``
		}
		${
			urgentDealContext
				? sql`mail_filings as materialized (
			select f.activity_id, case when count(*) = 1 and bool_and(d.active)
				then bool_or(d.needs_attention) end as flagged
			from (
				select activity_id from visible_suggestions where activity_kind = 'email' and status = 'pending'
				union select email_activity_id from draft_groups
			) mail
			join activity_about f using (activity_id)
			left join review_deal_state d on d.id = f.deal_id
			where f.deal_id is not null
			group by f.activity_id
		),`
				: sql``
		}
		draft_cards as (
			select d.*, greatest(d.draft_change_id, s.suggestion_change_id)::text as source_change_id,
				s.suggestions, s.filing_members, s.member_ids, s.pending_member_ids, s.due_on, coalesce(s.late_target, false) as late_target
			from draft_groups d
			left join suggestion_groups s on s.mail_group = d.mail_group and not d.sent_confirmed
			where d.status = 'pending' or s.id is null
				${dashboard ? sql`or s.kind = 'email_lead'` : sql``}
		), suggestion_cards as (
			select s.*, greatest(s.suggestion_change_id, d.draft_change_id)::text as source_change_id,
				case when d.id is not null then jsonb_build_object('id', d.id, 'version', d.source_version,
					'status', d.status, 'failure_reason', d.failure_reason) end as fallback_reply_draft
			from suggestion_groups s
			left join draft_groups d on d.mail_group = s.mail_group and not d.sent_confirmed
			where d.status is distinct from 'pending'
		)
	`;
}

const summaryFields = sql`summary.text as email_summary, ${savedEmailAction} as email_action_title`;

const cardSummary = (activityId: string) =>
	sql`left join lateral ${currentEmailSummary(sql.ref(activityId))} summary on true`;

const draftOrder = sql`sent_confirmed, activity_at desc, id`;
const suggestionOrder = sql`activity_at desc, id`;

const cardDeal = (reference: string) => (field: string) =>
	sql<string | null>`(${sql.ref(reference)}->>${field})::uuid`;

// What the draft's own email's suggestions name. A suggestion on another email in the thread is not evidence,
// and an open filing question is the doubt itself rather than an answer. Two distinct values already mean doubt.
const draftEvidence = (
	field: string,
	source: Expression<string | null> = sql.ref("card.email_activity_id"),
) => sql`
	select distinct (ref->>${field})::uuid from jsonb_array_elements(coalesce(card.suggestions, '[]')) ref
	where (ref->>'activity_id')::uuid = ${source} and ref->>${field} is not null
		and ref->>'kind' not in ('file_to_deal', 'possible_new_deal')
	limit 2`;

const mailDay = (at: string) =>
	sql`(${at}::timestamptz at time zone 'America/Chicago')::date`;

const reviewDecide = (
	from: RawBuilder<unknown>,
	sure = sql<boolean>`true`,
) => sql<unknown>`(
	select case when count(*) > 0 then jsonb_build_object('deal',
		case when count(*) = 1 and bool_and(c.active) and ${sure}
			then jsonb_build_object('id', min(c.id::text), 'name', min(c.name)) end) end
	from (${from} limit 2) c
)`;

const dealDecision = (sure: RawBuilder<unknown> = sql`true`) => sql`
	jsonb_build_object('deal',
		case when count(*) = 1 and bool_and(d.active) and ${sure}
			then jsonb_build_object('id', min(d.id::text), 'name', min(d.name)) end
	) as decision`;

const inRefParties = (col: string) =>
	sql`exists (select from ref_parties) and ${sql.ref(col)} in (select party_id from ref_parties)`;

function replyDisplayDeal(source: Expression<string | null>) {
	const unlinked = sql<boolean>`exists (
		select from change removed
		where ${source} is not null and removed.table_name = 'activity_about' and removed.action = 'delete'
			and removed.changed_by_user_id is not null
			and removed.old_value ->> 'activity_id' = ${source}::text
			and removed.old_value ->> 'deal_id' is not null
	)`;
	return sql<HomeDisplayDeal | null>`nullif(coalesce(
		case when card.suggestions is not null then ${reviewDecide(sql`
			select d.id, d.name, d.active from (${draftEvidence("deal_id", source)}) ev(id)
			join review_deal_state d on d.id = ev.id
		`)} end,
		case when card.suggestions is not null then ${reviewDecide(sql`
			select d.id, d.name, d.active from (${draftEvidence("property_id", source)}) ev(id)
			join deal_property dp on dp.property_id = ev.id
			join review_deal_state d on d.id = dp.deal_id and d.cohort = 'open'
		`)} end,
		case when ${source} is not null then ${reviewDecide(sql`
			select d.id, d.name, d.active from activity_about about
			join review_deal_state d on d.id = about.deal_id where about.activity_id = ${source}
		`)} end,
		case when card.suggestions is not null then ${reviewDecide(
			sql`
			select d.id, d.name, d.active from (${draftEvidence("party_id", source)}) ev(id)
			join deal_party dp on dp.party_id = ev.id and dp.role = 'client'
			join review_deal_state d on d.id = dp.deal_id and d.cohort = 'open'
		`,
			sql`not ${unlinked}`,
		)} end
	) -> 'deal', 'null'::jsonb)`;
}

function reviewPartyContextCtes(urgencyAt?: string) {
	return sql`
		party_role_single as (
			select r.party_id, min(r.role) as role from party_role r
			where ${inRefParties("r.party_id")}
				and r.role in (select slug from role where category_of is null)
			group by r.party_id having count(*) = 1
		),
		party_vendor_set as (
			select distinct party_id from (
				select r.party_id from party_role r
				where ${inRefParties("r.party_id")} and r.role = 'vendor'
				union all
				select pc.person_id from party_company pc
				join party_role r on r.party_id = pc.company_id and r.role = 'vendor'
				where ${inRefParties("pc.person_id")}
					and (pc.started_on is null or pc.started_on <= ${homeDay})
					and (pc.ended_on is null or pc.ended_on > ${homeDay})
			) v
		),
		party_prospect_set as (
			select r.party_id from party_role r
			where ${inRefParties("r.party_id")}
				and r.role = 'lead' and r.stage = 'opportunity'
				and not exists (select from deal_party dp where dp.party_id = r.party_id)
		),
		party_warm_set as (
			select distinct party_id from (
				select r.party_id from party_role r
				where ${inRefParties("r.party_id")} and r.role = 'vendor' and r.relationship_level >= 2
				union all
				select link.party_id from activity_about link join activity a on a.id = link.activity_id
				where ${inRefParties("link.party_id")} and a.kind in ('email', 'call', 'meeting')
			) w
		),
		${
			urgencyAt
				? sql`vendor_contact_parties as materialized (
			select rp.party_id, p.id as contact_id
			from ref_parties rp
			left join merged_party mp on mp.id = rp.party_id
			join party p on p.id = coalesce(mp.survivor_id, rp.party_id)
		),
		party_vendor_target as materialized (
			select rp.party_id,
				coalesce(aff_vendor.party_id, direct_vendor.party_id) as vendor_party_id
			from vendor_contact_parties rp
			left join (
				select pc.person_id, min(pc.company_id::text)::uuid as company_id
				from party_company pc
				where pc.person_id in (select contact_id from vendor_contact_parties)
					and ${affiliationOn(mailDay(urgencyAt))}
				group by pc.person_id
				having count(distinct pc.company_id) = 1
			) aff on aff.person_id = rp.contact_id
			left join party_role aff_vendor on aff_vendor.role = 'vendor' and aff_vendor.party_id = aff.company_id
			left join party_role direct_vendor on direct_vendor.role = 'vendor' and direct_vendor.party_id = rp.contact_id
		),`
				: sql``
		}
		-- Build one row per reference party before the card join to avoid nested rescans of the role sets.
		party_context as materialized (
			select rp.party_id,
				${urgencyAt ? sql`pvt.vendor_party_id,` : sql`null::uuid as vendor_party_id,`}
				jsonb_build_object(
					'role', prs.role,
					'vendor', pvs.party_id is not null,
					'prospect', pps.party_id is not null,
					'warm', pws.party_id is not null
				) as party_facts
			from ref_parties rp
			left join party_role_single prs on prs.party_id = rp.party_id
			left join party_vendor_set pvs on pvs.party_id = rp.party_id
			left join party_prospect_set pps on pps.party_id = rp.party_id
			left join party_warm_set pws on pws.party_id = rp.party_id
			${urgencyAt ? sql`left join party_vendor_target pvt on pvt.party_id = rp.party_id` : sql``}
		)`;
}

function dealMailMembersCtes(draft: boolean) {
	const ref = cardDeal("member");
	return sql`,
		card_members as materialized (
			select card.id as card_id, ${ref("id")} as member_id, ${ref("activity_id")} as activity_id
			from filtered card
			cross join lateral jsonb_array_elements(coalesce(card.suggestions, '[]') || coalesce(card.filing_members, '[]')) member
			where member ->> 'activity_kind' = 'email' and member ->> 'activity_id' is not null
			${
				draft
					? sql`union select card.id, card.id, card.email_activity_id
				from filtered card where card.status in ('pending', 'approved', 'failed')`
					: sql`union select card.id, r.id, r.email_activity_id
				from filtered card
				join reply_draft r on r.id = (card.fallback_reply_draft ->> 'id')::uuid
				where card.fallback_reply_draft is not null and r.status in ('approved', 'failed')`
			}
		),
		card_member_activities as materialized (
			select distinct card_id, activity_id from card_members
		),
		unfiled_member_activities as materialized (
			select ma.card_id, ma.activity_id
			from card_member_activities ma
			left join mail_filings filed on filed.activity_id = ma.activity_id
			where filed.activity_id is null
		),
		unfiled_member_deals as materialized (
			select u.card_id, u.activity_id,
				(${replyDisplayDeal(sql.ref("u.activity_id"))} ->> 'id')::uuid as deal_id
			from unfiled_member_activities u
			join filtered card on card.id = u.card_id
		),
		card_mail_members as materialized (
			select m.card_id,
				jsonb_agg(jsonb_build_object('id', m.member_id, 'flagged', f.flagged)) as deal_mail_members
			from card_members m
			join (
				select ma.card_id, ma.activity_id, filed.flagged
				from card_member_activities ma
				join mail_filings filed on filed.activity_id = ma.activity_id
				where filed.flagged is not null
				union all
				select u.card_id, u.activity_id, d.needs_attention as flagged
				from unfiled_member_deals u
				join review_deal_state d on d.id = u.deal_id
				where d.needs_attention is not null
			) f on f.card_id = m.card_id and f.activity_id = m.activity_id
			group by m.card_id
		)`;
}

function unlinkedSourcesCte() {
	return sql`
		unlinked_change_rows as materialized (
			select removed.old_value ->> 'activity_id' as source_id
			from change removed
			where exists (select from party_ev where source_id is not null)
				and removed.table_name = 'activity_about' and removed.action = 'delete'
				and removed.changed_by_user_id is not null
				and removed.old_value ->> 'deal_id' is not null
		),
		unlinked_sources as (
			select distinct r.source_id
			from unlinked_change_rows r
			join (select distinct source_id::text as id_text from party_ev where source_id is not null) s
				on r.source_id = s.id_text
		)`;
}

function reviewCards<Row>(
	kind: "draft" | "suggestion",
	limit: number | null,
	filter?: RawBuilder<boolean>,
	urgencyAt?: string,
) {
	const isDraft = kind === "draft";
	const sourceTable = isDraft ? sql`draft_cards` : sql`suggestion_cards`;
	const order = isDraft ? draftOrder : suggestionOrder;
	const activityCol = isDraft
		? sql`card.email_activity_id`
		: sql`card.activity_id`;
	const evRef = cardDeal(isDraft ? "ref" : "card.reference");
	return sql<Row>`
		select * from (
		with filtered as materialized (
			select card.*
			from ${sourceTable} card
			${filter ? sql`where ${filter}` : sql``}
			order by ${order} limit ${limit}
		),
		card_ev as materialized (
			select card.id as card_id,
				${evRef("deal_id")} as deal_id,
				${evRef("property_id")} as property_id,
				${evRef("party_id")} as party_id
			from filtered card
			${
				isDraft
					? sql`cross join lateral jsonb_array_elements(coalesce(card.suggestions, '[]')) ref
			where card.suggestions is not null
				and (ref->>'activity_id')::uuid = card.email_activity_id
				and ref->>'kind' not in ('file_to_deal', 'possible_new_deal')`
					: sql``
			}
		),
		explicit_deals as materialized (
			select ev.card_id, ${dealDecision()}
			from (select distinct card_id, deal_id from card_ev where deal_id is not null) ev
			join review_deal_state d on d.id = ev.deal_id
			group by ev.card_id
		),
		building_ev as materialized (
			select distinct ev.card_id, ev.property_id
			from card_ev ev
			left join explicit_deals ed on ed.card_id = ev.card_id
			where ev.property_id is not null and ed.card_id is null
		),
		building_deals as materialized (
			select ev.card_id, ${dealDecision()}
			from building_ev ev
			join deal_property dp on dp.property_id = ev.property_id
			join review_deal_state d on d.id = dp.deal_id and d.cohort = 'open'
			where exists (select from building_ev)
			group by ev.card_id
		),
		party_ev as materialized (
			select distinct ev.card_id, ev.party_id, ${activityCol} as source_id
			from card_ev ev
			join filtered card on card.id = ev.card_id
			left join explicit_deals ed on ed.card_id = ev.card_id
			left join building_deals bd on bd.card_id = ev.card_id
			left join review_source_deals sd on sd.activity_id = ${activityCol}
			where ev.party_id is not null and ed.card_id is null and bd.card_id is null and sd.activity_id is null
		),
		${unlinkedSourcesCte()},
		party_deals as materialized (
			select ev.card_id, ${dealDecision(sql`bool_and(ul.source_id is null)`)}
			from party_ev ev
			join deal_party dp on dp.party_id = ev.party_id and dp.role = 'client'
			join review_deal_state d on d.id = dp.deal_id and d.cohort = 'open'
			left join unlinked_sources ul on ul.source_id = ev.source_id::text
			where exists (select from party_ev)
			group by ev.card_id
		),
		card_ref_party as materialized (
			select card_id, min(party_id::text)::uuid as reference_party_id
			from card_ev
			where party_id is not null
			group by card_id
			having count(distinct party_id) = 1
		),
		ref_parties as materialized (
			select distinct reference_party_id as party_id from card_ref_party
		),
		${reviewPartyContextCtes(urgencyAt)}
		${urgencyAt ? dealMailMembersCtes(isDraft) : sql``}
		select card.*, ${summaryFields},
			nullif(coalesce(ed.decision, bd.decision, sd.decision, pd.decision) -> 'deal', 'null'::jsonb) as display_deal,
			${
				urgencyAt
					? sql`
				pc.vendor_party_id,
				mm.deal_mail_members,`
					: sql``
			}
			rp.reference_party_id,
			pc.party_facts
		from filtered card
		${cardSummary(isDraft ? "card.email_activity_id" : "card.activity_id")}
		left join explicit_deals ed on ed.card_id = card.id
		left join building_deals bd on bd.card_id = card.id
		left join review_source_deals sd on sd.activity_id = ${activityCol}
		left join party_deals pd on pd.card_id = card.id
		left join card_ref_party rp on rp.card_id = card.id
		left join party_context pc on pc.party_id = rp.reference_party_id
		${urgencyAt ? sql`left join card_mail_members mm on mm.card_id = card.id` : sql``}
		order by ${order}
		) card_rows
	`;
}

function draftCards(
	limit: number | null,
	filter?: RawBuilder<boolean>,
	urgencyAt?: string,
) {
	return reviewCards<Draft>("draft", limit, filter, urgencyAt);
}

function suggestionCards(
	limit: number | null,
	filter?: RawBuilder<boolean>,
	urgencyAt?: string,
) {
	return reviewCards<Suggestion>("suggestion", limit, filter, urgencyAt);
}

export function vendorPartyField(
	category: HomeTaskCategory | undefined,
	card: {
		vendor_party_id?: string | null | undefined;
		display_deal?: HomeDisplayDeal | null | undefined;
	},
) {
	const id = card.vendor_party_id;
	return id &&
		!card.display_deal &&
		(category === "Vendor Hunt" || category === "Vendor Nurture")
		? { vendor_party_id: id }
		: {};
}

function reviewPartyCategory(
	card: Pick<
		EmailContext,
		"display_deal" | "reference_party_id" | "party_facts" | "vendor_party_id"
	>,
) {
	const party_id = card.reference_party_id;
	const facts = card.party_facts;
	if (!party_id || !facts || card.display_deal) return {};
	const task_category = homeTaskCategory({
		deal_id: null,
		building_deal_id: null,
		property_id: null,
		party_id,
		party_role: facts.role,
		has_vendor_role: facts.vendor,
		prospect: facts.prospect,
		vendor_warm: facts.warm,
	});
	return task_category === "Task"
		? {}
		: {
				task_category,
				...vendorPartyField(task_category, card),
			};
}

type ReviewSource = "email_proposal" | "capture_session" | "notification";
type ReviewState = "working" | "failed" | "needs_attention" | "done";
type ReviewKind = "proposal" | "reply_draft";
type ReviewMark = {
	mark_item_id: string;
	mark_version: string | null;
	snoozed_until: string | null;
	waiting_reason: string | null;
};

function markedReviews<Row extends ReviewRow>(
	rows: RawBuilder<Row>,
	userId: string,
	kind: ReviewKind,
) {
	// A filing question the email has since answered leaves the card, but a snooze it carried still holds the card.
	const cardMembers =
		kind === "proposal"
			? sql`card.member_ids || coalesce(ans.ids, '{}'::uuid[])`
			: sql`array[card.id]`;
	return sql<Row & ReviewMark>`select * from (
		with cards as materialized (${rows}), answered as materialized (
			select ${mailGroup} as mail_group, array_agg(answered.id) as ids
			from proposal answered, email e
			where e.activity_id = answered.activity_id
				and ${kind} = 'proposal' and exists (select from cards)
				and answered.status = 'pending'
				and answered.kind in ('file_to_deal', 'possible_new_deal') and ${filedDealRequest("answered")}
			group by ${mailGroup}
		), card_member_list as materialized (
			select card.id as card_id, member.item_id
			from cards card
			${
				kind === "proposal"
					? sql`left join answered ans on card.activity_kind = 'email' and ans.mail_group = card.mail_group`
					: sql``
			}
			cross join unnest(${cardMembers}) member(item_id)
		), mark_keys as materialized (
			select distinct jsonb_build_object('user_id', ${userId}::uuid, 'item_kind', ${kind}::text, 'item_id', item_id) as record
			from card_member_list
		), mark_change_rows as materialized (
			select h.record, h.id
			from change h
			where exists (select from mark_keys)
				and h.table_name = 'home_mark'
		), marks as materialized (
			select (h.record ->> 'item_id')::uuid as item_id, max(h.id) as mark_version
			from mark_change_rows h
			join mark_keys k on k.record = h.record
			group by h.record
		), card_history as (
			select distinct on (cml.card_id) cml.card_id, marks.item_id, marks.mark_version
			from card_member_list cml
			join marks on marks.item_id = cml.item_id
			order by cml.card_id, marks.mark_version desc
		)
		select card.*, history.mark_version::text, coalesce(history.item_id, card.id) as mark_item_id,
			case when m.snoozed_until > now() then m.snoozed_until end as snoozed_until,
			m.waiting_reason
		from cards card
		left join card_history history on history.card_id = card.id
		left join home_mark m on m.user_id = ${userId}::uuid
			and m.item_kind = ${kind} and m.item_id = coalesce(history.item_id, card.id)
	) marked`;
}

export function homeFilingIsMarked(
	userId: string,
	proposalId: Expression<string>,
	activityId: string,
	at: string,
) {
	const groups = homeReviewGroups(userId, {
		dashboard: true,
		emailActivityIds: [activityId],
		at,
		requireMailbox: true,
	});
	const member = sql`${proposalId}::uuid = any(pending_member_ids)`;
	const drafts = markedReviews(
		sql<Draft>`select * from draft_cards where status = 'pending' and ${member} limit 1`,
		userId,
		"reply_draft",
	);
	const suggestions = markedReviews(
		sql<Suggestion>`select * from suggestion_cards where ${member} limit 1`,
		userId,
		"proposal",
	);
	return sql<boolean>`exists (
		${groups}
		select from home_mark m
		where m.user_id = ${userId}::uuid
			and (m.disposition = 'dropped' or m.snoozed_until > now() or m.waiting_on_party_id is not null)
			and (m.item_kind, m.item_id) in (
				select 'proposal', ${proposalId}::uuid
				union all
				select 'proposal', mark_item_id from (${suggestions}) suggestion
				union all
				select 'reply_draft', mark_item_id from (${drafts}) draft
			)
	)`;
}

export async function lockHomeDocReview(
	tx: Transaction<DB>,
	userId: string,
	kind: ReviewKind,
	id: string,
	now: string,
) {
	const groups = homeReviewGroups(userId, {
		dashboard: true,
		at: now,
		requireMailbox: true,
		approvedWork: "owner-session",
	});
	const member =
		kind === "proposal"
			? sql`${id}::uuid=any(pending_member_ids)`
			: sql`id=${id}::uuid`;
	const {
		rows: [card],
	} = await sql<{
		draft: string | null;
		activity: string | null;
		members: string[];
	}>`
 ${groups}
 select id draft,email_activity_id activity,coalesce(member_ids,'{}'::uuid[]) members from draft_cards where status='pending' and ${member}
 union all
 select (fallback_reply_draft->>'id')::uuid,null,member_ids from suggestion_cards where ${kind}='proposal' and ${member}
 limit 1`.execute(tx);
	if (!card) return false;
	const { rows } = await sql<{
		key: string;
	}>`select coalesce(message_id,activity_id::text) as key from email
 where activity_id in (select activity_id from proposal where id=any(${card.members}::uuid[])
 union select email_activity_id from reply_draft where id=${card.draft})`.execute(
		tx,
	);
	for (const key of rows.map((r) => r.key).sort()) await lockEmail(tx, key);
	if (card.activity) {
		const { lockDraftConversation } = await import("./reply-drafts.ts");
		await lockDraftConversation(tx, {
			activity_id: card.activity,
			owner_user_id: userId,
		});
	}
	await lockMembers(tx, card.draft, card.members);
	return true;
}

async function lockMembers(
	tx: Transaction<DB>,
	draftId: string | null | undefined,
	members: string[] | null,
) {
	if (draftId)
		await tx
			.selectFrom("reply_draft")
			.select("id")
			.where("id", "=", draftId)
			.forNoKeyUpdate()
			.execute();
	if (members?.length)
		await tx
			.selectFrom("proposal")
			.select("id")
			.where("id", "in", members)
			.orderBy("id")
			.limit(members.length)
			.forNoKeyUpdate()
			.execute();
}

export async function lockHomeReview(
	tx: Transaction<DB>,
	kind: ReviewKind,
	id: string,
	userId: string,
) {
	const groups = homeReviewGroups(userId, {
		dashboard: kind === "reply_draft",
		dealContext: true,
		approvedWork: "owner-session",
	});
	const query =
		kind === "reply_draft"
			? draftCards(1, sql`id = ${id} and status <> 'sent'`)
			: suggestionCards(1, sql`id = ${id}`);
	const {
		rows: [group],
	} = await sql<Draft | Suggestion>`${groups} ${query}`.execute(tx);
	if (!group) return;
	const draftId =
		"fallback_reply_draft" in group ? group.fallback_reply_draft?.id : group.id;
	await lockMembers(tx, draftId, group.member_ids);
	const {
		rows: [card],
	} = await sql<ReviewRow & ReviewMark>`
		${groups} ${markedReviews<ReviewRow>(query, userId, kind)}
	`.execute(tx);
	return (
		card && {
			source_version: card.source_change_id,
			mark_item_id: card.mark_item_id,
		}
	);
}

function reviewCard(
	row: ReviewRow & ReviewMark,
	kind: ReviewKind,
	source_type: ReviewSource,
	source_state: ReviewState,
	completed_at: string | null = null,
) {
	const snoozed_until =
		row.snoozed_until && !completed_at
			? new Date(row.snoozed_until).toISOString()
			: null;
	const disposition = snoozed_until ? "snoozed" : "inbox";
	const section =
		source_state === "done"
			? "done"
			: source_state === "working"
				? "working"
				: disposition;
	return {
		item_id: `${kind === "proposal" ? "suggestion" : kind}:${row.id}`,
		source_type,
		source_id: row.id,
		source_version: row.source_version,
		source_state,
		base_version: `${row.source_change_id}:${row.mark_version ?? "0"}:${disposition}`,
		activity_at: new Date(row.activity_at).toISOString(),
		completed_at: completed_at ? new Date(completed_at).toISOString() : null,
		hold_until: null,
		snoozed_until,
		disposition,
		section,
		unseen: false,
		context_label: row.context_label,
		open_url: row.open_url,
		tile: "inbox" as const,
		action_id: null,
		action_version: null,
		waiting_version: 0,
		waiting_on: null,
	};
}

function conversationReviewText(
	suggestion: Suggestion,
	kind: "Call" | "Meeting",
	activity: HomeActivity,
) {
	const contact = homeContactLabel(suggestion.contact_name, activity);
	const when = activityWhen(suggestion.source_at, activity.today);
	const proposed = homeDisplayText(suggestion.suggestion_title);
	const evidence =
		homeDisplayText(suggestion.evidence) ||
		homeDisplayText(suggestion.source_summary);
	const count = suggestion.suggestions.length;
	return {
		title: homeTitle(
			suggestion.kind,
			homeDisplayText(suggestion.context_label) || contact,
			homeDisplayText(suggestion.decision_label),
		),
		why: homeWhy(
			evidence || proposed || "Source details unavailable",
			when ? `${kind}${contact ? ` with ${contact}` : ""} ${when}` : null,
			proposed &&
				evidence &&
				evidence.replace(/\.$/, "") !== proposed.replace(/\.$/, "")
				? `Proposed: ${proposed}`
				: null,
			count > 1 ? `${count} decisions to review` : null,
		),
		primary_action: "Review suggestions",
	};
}

const requestStart =
	/^(?:please (?!note\b|see attached\b)|(?:can|could|would|will) you\b|(?:i|we) (?:need|would like)\b|(?:asked|requested|review|confirm|send|call|check|schedule)\b)/i;
const calendarDate =
	/\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?) \d{1,2}\b/i;
const scheduleDecision =
	/\b(?:works?|confirmed|scheduled|set for|available)\b/i;

function shortEmailExcerpt(evidence: string | null) {
	const [body = ""] = (evidence ?? "").split(
		/^\s*(?:>|--|from:|sent:|to:|subject:|on .+ wrote:|(?:best|regards|thanks|thank you|sincerely)[,.!]?\s*$)/im,
	);
	let request = "";
	let fact = "";
	for (const sentence of body.split(/(?<=[.!?])\s+|\r?\n/)) {
		const text = homeDisplayText(sentence);
		if (
			!/[.!?]$/.test(text) ||
			/\b(?:From|Sent|Subject|To):|(?:\d[ ().+-]*){10}/i.test(text)
		)
			continue;
		if (requestStart.test(text)) {
			if (!request || text.length < request.length) request = text;
		} else if (
			((calendarDate.test(text) && scheduleDecision.test(text)) ||
				/\b(?:arrived|was received)\.$/i.test(text)) &&
			(!fact || text.length < fact.length)
		) {
			fact = text;
		}
	}
	return request || fact;
}

function emailRequest(email: EmailContext) {
	return (
		homeDisplayText(emailTopic(email.email_summary, [])) ||
		shortEmailExcerpt(email.email_quote)
	);
}

function receivedEmail(
	email: EmailContext,
	request: string,
	activity: HomeActivity,
) {
	const sender = homeContactLabel(email.email_sender, activity);
	const from =
		sender && !request.startsWith(`${sender} `) ? ` from ${sender}` : "";
	const at = email.email_at;
	const when =
		at && Number.isFinite(Date.parse(at))
			? activityWhen(at, activity.today)
			: "";
	return [`Email${from}`, when].filter(Boolean).join(" ");
}

const emailActions = {
	next_step: "Review follow-up",
	file_to_deal: "Choose deal",
	possible_new_deal: "Choose deal",
	phase_move: "Review phase change",
	new_lead: "Review lead",
	email_lead: "Review lead",
	lead_stage_move: "Review lead stage",
	log_call: "Review call note",
} as const;

function suggestionCardTitle(
	suggestion: Suggestion & ReviewMark,
	filingReview: boolean,
) {
	if (filingReview) return filingEmailTitle({ ...suggestion, review: true });
	const saved = savedEmailTitle(suggestion.email_action_title);
	if (saved) return saved;
	return suggestion.kind === "file_to_deal" ||
		suggestion.kind === "possible_new_deal"
		? filingEmailTitle({ ...suggestion, review: false })
		: emailSuggestionTitle(suggestion);
}

function emailDecisionCount(card: Draft | Suggestion) {
	const ids = new Set(card.suggestions?.map(({ id }) => id));
	for (const member of card.filing_members ?? []) ids.add(member.id);
	if (
		card.filing_members?.length &&
		"email_activity_id" in card &&
		card.status === "pending"
	)
		ids.add(card.id);
	return ids.size;
}

function emailSuggestionText(
	suggestion: Suggestion & ReviewMark,
	activity: HomeActivity,
) {
	const target = homeDisplayText(suggestion.context_label);
	const destination = homeDisplayText(suggestion.decision_label);
	const proposed = homeStepText(suggestion.suggestion_title ?? "");
	const evidence =
		suggestion.email_quote || suggestion.kind === "next_step"
			? ""
			: homeDisplayText(emailTopic(suggestion.evidence, []));
	const request =
		emailRequest(suggestion) ||
		evidence ||
		homeDisplayText(emailTopic(suggestion.email_subject, []));
	const choices = filingChoices(suggestion.filing_scope);
	const action =
		choices.length > 1
			? "Review filing"
			: (choices[0]?.label ?? emailActions[suggestion.kind]);
	const details = {
		next_step: proposed && `Proposed follow-up: ${proposed}`,
		file_to_deal: target && `Suggested deal is ${target}`,
		possible_new_deal: null,
		phase_move: destination && `Proposed phase is ${destination}`,
		new_lead: target && `Proposed lead is ${target}`,
		email_lead: "Review the possible lead",
		lead_stage_move: destination && `Proposed lead stage is ${destination}`,
		log_call: proposed,
	}[suggestion.kind];
	const count = emailDecisionCount(suggestion);
	const filingReview = choices.length > 0;
	return {
		title: suggestionCardTitle(suggestion, filingReview),
		why: homeWhy(
			request,
			receivedEmail(suggestion, request, activity),
			evidence !== request ? evidence : null,
			details || (request ? null : action),
			count > 1 ? `${count} decisions to review` : null,
		),
		primary_action: suggestion.snoozed_until ? null : action,
		...(choices.length > 0 && { filing_choices: choices }),
	};
}

const unconfirmedDelivery = (reason: string | null) =>
	/^unconfirmed_after_\d+$/.test(reason ?? "");

function deliveryWhy(reason: string | null) {
	switch (reason) {
		case "aborted_before_dispatch":
			return "The send stopped before the reply went out.";
		case "submission_recipients_invalid":
			return "The reply's recipients were invalid.";
		case "submission_hash_mismatch":
			return "The reply did not match the approved draft.";
		case "submission_attachment_mismatch":
			return "The attachments did not match the approved draft.";
		case "attachment_missing":
			return "An attachment could not be found.";
		case "attachment_settings_missing":
		case "attachment_root_missing":
			return "The attachment folder was unavailable.";
		case "attachment_path_not_absolute":
		case "attachment_outside_root":
		case "attachment_not_regular_file":
		case "attachment_unreadable":
			return "An attachment could not be opened.";
		case "attachments_too_large":
			return "The attachments were too large to send.";
		case "invalid_submission":
			return "Outlook received an invalid reply submission.";
		case "failed:abort_cleanup_failed":
			return "Outlook could not clean up the interrupted send.";
		default:
			if (unconfirmedDelivery(reason))
				return "Outlook could not confirm that the reply was sent.";
			if (
				/^(?:failed:|refused:|draft:|[a-z]+(?:_[a-z]+)+:|[a-z\d]+(?:_[a-z\d]+)+$)/.test(
					reason ?? "",
				)
			)
				return "Outlook reported a delivery failure.";
			return homeWhy(
				homeDisplayText(reason) || "No delivery reason was recorded",
			);
	}
}

function draftReviewText(
	draft: Draft & ReviewMark,
	dashboard: boolean,
	activity: HomeActivity,
) {
	const status =
		draft.status === "sent" && !draft.sent_confirmed
			? "approved"
			: draft.status;
	const sender = homeDisplayText(draft.email_sender);
	const target = draft.deal_id ? homeDisplayText(draft.context_label) : "";
	const request = emailRequest(draft);
	const decisions = dashboard ? emailDecisionCount(draft) : 0;
	const why = homeWhy(
		request,
		receivedEmail(draft, request, activity),
		!request && draft.status === "pending" ? "Review the drafted reply" : null,
		decisions > 1 ? `${decisions} decisions to review` : null,
	);
	const action =
		draft.status === "pending"
			? "Review reply"
			: draft.status === "failed"
				? "Review delivery"
				: null;
	return {
		title:
			(draft.status === "pending" &&
				savedEmailTitle(draft.email_action_title)) ||
			homeTitle(
				draft.schedule_waiting ? "reply_scheduled" : `reply_${status}`,
				sender,
				target,
			),
		why: draft.status === "failed" ? deliveryWhy(draft.failure_reason) : why,
		primary_action: draft.snoozed_until ? null : action,
	};
}

export type HomeReviewLink = { kind: "reply_draft" | "suggestion"; id: string };

async function reviewApprovalScope(db: Transaction<DB>) {
	const {
		rows: [access],
	} = await sql<{ can_read_work: boolean }>`
		select has_table_privilege('next.doc_work', 'select') as can_read_work
	`.execute(db);
	return access?.can_read_work ? ("owner-session" as const) : undefined;
}

export async function readHomeReviewCards(
	db: Transaction<DB>,
	userId: string,
	limit: number | null,
	dashboard: boolean,
	scope?: HomeReviewLink | { kind: "email_sources"; activityIds: string[] },
	at?: string,
	released?: readonly ReleasedAttentionItem[],
	requireMailbox = false,
	activity: HomeActivity = {
		today: activityDay(at ?? new Date().toISOString()),
		contacts: [],
	},
	approvedWork?: readonly string[],
) {
	const emailActivityIds =
		scope?.kind === "email_sources" ? scope.activityIds : undefined;
	const draftId = scope?.kind === "reply_draft" ? scope.id : undefined;
	const urgencyAt = dashboard && !scope ? at : undefined;
	const groups = homeReviewGroups(userId, {
		dashboard,
		emailActivityIds,
		draftId,
		at,
		released,
		requireMailbox,
		urgentDealContext: urgencyAt !== undefined,
		dealContext: true,
		approvedWork:
			approvedWork ??
			(requireMailbox ? await reviewApprovalScope(db) : undefined),
	});
	const bySuggestion =
		scope?.kind === "suggestion"
			? sql<boolean>`${scope.id}::uuid = any(pending_member_ids)`
			: undefined;
	const drafts = markedReviews(
		draftCards(
			limit,
			emailActivityIds
				? sql`card.email_activity_id = any(${emailActivityIds}::uuid[])`
				: bySuggestion,
			urgencyAt,
		),
		userId,
		"reply_draft",
	);
	const suggestions = markedReviews(
		suggestionCards(
			limit,
			draftId
				? sql`fallback_reply_draft->>'id' = ${draftId}`
				: emailActivityIds
					? sql`card.activity_id = any(${emailActivityIds}::uuid[])`
					: bySuggestion,
			urgencyAt,
		),
		userId,
		"proposal",
	);
	const {
		rows: [
			{ drafts: draftResults, suggestions: suggestionResults } = {
				drafts: [],
				suggestions: [],
			},
		],
	} = await sql<{
		drafts: (Draft & ReviewMark)[];
		suggestions: (Suggestion & ReviewMark)[];
	}>`
		${groups}
		select
			(select coalesce(json_agg(card order by ${draftOrder}), '[]') from (${drafts}) card) as drafts,
			(select coalesce(json_agg(card order by ${suggestionOrder}), '[]') from (${suggestions}) card) as suggestions
	`.execute(db);
	const draftRows = dashboard
		? draftResults.filter(({ sent_confirmed }) => !sent_confirmed)
		: draftResults;
	const suggestionRows = dashboard
		? suggestionResults.filter(({ kind }) => kind !== "email_lead")
		: suggestionResults;
	return [
		...draftRows.map((draft) => ({
			...reviewCard(
				draft,
				"reply_draft",
				"email_proposal",
				draft.sent_confirmed
					? "done"
					: draft.status === "approved" ||
							draft.status === "sent" ||
							(dashboard && unconfirmedDelivery(draft.failure_reason))
						? "working"
						: draft.status === "failed"
							? "failed"
							: "needs_attention",
				draft.sent_confirmed ? draft.sent_at : null,
			),
			...draftReviewText(draft, dashboard, activity),
			late_target:
				draft.late_target &&
				!!draft.suggestions &&
				!unconfirmedDelivery(draft.failure_reason),
			waiting_reason: homeDisplayText(draft.waiting_reason) || null,
			...(dashboard && {
				card_id: draft.mail_card_id ?? `reply_draft:${draft.id}`,
			}),
			kind_label: "Reply draft",
			deal_id: null,
			...(draft.display_deal && { display_deal: draft.display_deal }),
			...reviewPartyCategory(draft),
			...(urgencyAt && { deal_mail_members: draft.deal_mail_members }),
			due_on: dashboard && !draft.suggestions ? null : draft.due_on,
			merged_source_ids: [
				draft.id,
				...(draft.suggestions?.map(({ id }) => id) ?? []),
			],
			...(draft.suggestions && { suggestions: draft.suggestions }),
			...filingMembers(draft),
			reply_draft_id: draft.id,
			reply_draft_status: draft.status,
			failure_reason: draft.failure_reason,
			source_activity: {
				kind: "email",
				id: draft.email_activity_id,
				happened_at: new Date(draft.email_at).toISOString(),
				deal_id: draft.deal_id,
			},
		})),
		...suggestionRows.map((suggestion) => {
			const call = suggestion.activity_kind === "call";
			const meeting = suggestion.activity_kind === "meeting";
			const sourceType = call
				? "capture_session"
				: meeting
					? "notification"
					: "email_proposal";
			const fallback = suggestion.fallback_reply_draft;
			const deliveryUnconfirmed =
				fallback && unconfirmedDelivery(fallback.failure_reason);
			return {
				...reviewCard(
					suggestion,
					"proposal",
					sourceType,
					dashboard && deliveryUnconfirmed ? "working" : "needs_attention",
				),
				late_target: suggestion.late_target && !deliveryUnconfirmed,
				waiting_reason: homeDisplayText(suggestion.waiting_reason) || null,
				...(dashboard && {
					card_id:
						suggestion.mail_card_id ??
						`${suggestion.activity_kind}:${suggestion.activity_id ?? suggestion.id}`,
				}),
				...(call || meeting
					? conversationReviewText(
							suggestion,
							call ? "Call" : "Meeting",
							activity,
						)
					: emailSuggestionText(suggestion, activity)),
				kind_label: call ? "Call" : "Suggestion",
				deal_id: null,
				...(suggestion.display_deal && {
					display_deal: suggestion.display_deal,
				}),
				...reviewPartyCategory(suggestion),
				...(urgencyAt && { deal_mail_members: suggestion.deal_mail_members }),
				due_on: suggestion.due_on,
				proposal_id: suggestion.id,
				ball_user_id: suggestion.ball_user_id,
				ball_display_name: suggestion.ball_display_name,
				routing_revision: suggestion.routing_revision,
				partner_ask_id: suggestion.partner_ask_id,
				merged_source_ids: suggestion.suggestions.map(({ id }) => id),
				suggestions: suggestion.suggestions,
				...filingMembers(suggestion),
				...(fallback && { fallback_reply_draft: fallback }),
				source_activity: suggestion.activity_id
					? {
							kind: suggestion.activity_kind,
							id: suggestion.activity_id,
							...(suggestion.unfiled_sender && {
								sender: suggestion.unfiled_sender,
								sender_name: homeDisplayText(suggestion.email_sender),
								subject: suggestion.email_subject,
							}),
							...(suggestion.source_at
								? {
										happened_at: new Date(suggestion.source_at).toISOString(),
									}
								: {}),
						}
					: null,
			};
		}),
	];
}

export async function readHomeReviewDisposition(
	db: Transaction<DB>,
	userId: string,
	{ kind, id }: HomeReviewLink,
	approvedWork?: readonly string[],
) {
	const item_id = `${kind}:${id}`;
	if (kind === "reply_draft") {
		const draft = await db
			.selectFrom("reply_draft as r")
			.leftJoin("reply_draft_release as release", (join) =>
				join
					.onRef("release.draft_id", "=", "r.id")
					.onRef("release.approved_revision", "=", "r.revision"),
			)
			.leftJoin("home_mark as m", (join) =>
				join
					.onRef("m.reply_draft_id", "=", "r.id")
					.onRef("m.user_id", "=", "r.owner_user_id")
					.on("m.disposition", "=", "dropped"),
			)
			.select([
				"r.status",
				"r.dismiss_reason",
				"m.drop_reason",
				"release.outcome",
				repliedFromOutlook.as("replied"),
			])
			.where("r.id", "=", id)
			.where("r.owner_user_id", "=", userId)
			.where(standaloneReplyDraft(approvedWork))
			.where(
				sourceInMailbox(sql.ref("r.email_activity_id"), userId, {
					requireMailbox: replyDraftNeedsMailbox,
				}),
			)
			.executeTakeFirst();
		if (draft?.status === "sent" && draft.outcome === "confirmed_sent")
			return { item_id, state: "done" };
		if (draft?.drop_reason)
			return { item_id, state: "dropped", reason: draft.drop_reason };
		if (draft?.replied) return { item_id, state: "replaced" };
		if (draft?.status === "dismissed")
			return {
				item_id,
				state:
					draft.dismiss_reason === replacedDraftReason ? "replaced" : "dropped",
				reason: draft.dismiss_reason,
			};
	} else {
		const proposal = await db
			.selectFrom("proposal as p")
			.leftJoin("activity as a", "a.id", "p.activity_id")
			.select([
				"p.status",
				"p.dismiss_reason",
				"p.superseded_reason",
				"p.filing_reason",
			])
			.where("p.id", "=", id)
			.where("p.kind", "not in", ["next_step_done", "email_lead"])
			.where(visibleSuggestion(userId))
			.where(sourceInMailbox(sql.ref("p.activity_id"), userId))
			.executeTakeFirst();
		if (proposal?.status === "accepted")
			return {
				item_id,
				state: "done",
				...(proposal.filing_reason && { reason: proposal.filing_reason }),
			};
		if (proposal?.status === "dismissed")
			return {
				item_id,
				state:
					proposal.dismiss_reason === replacedStepReason
						? "replaced"
						: "dropped",
				...(proposal.dismiss_reason && { reason: proposal.dismiss_reason }),
			};
		if (proposal?.status === "superseded")
			return {
				item_id,
				state: "replaced",
				...(proposal.superseded_reason && {
					reason: proposal.superseded_reason,
				}),
			};
	}
	return new Refusal(404, "not_found");
}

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
	const drafts = markedReviews(
		sql<Draft>`select * from draft_cards where status <> 'sent'`,
		userId,
		"reply_draft",
	);
	const suggestions = markedReviews(
		sql<Suggestion>`select * from suggestion_cards where activity_kind = 'email' and kind <> 'email_lead'`,
		userId,
		"proposal",
	);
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
