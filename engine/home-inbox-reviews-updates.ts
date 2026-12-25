import { type RawBuilder, sql, type Transaction } from "kysely";
import { Refusal } from "./answer.ts";
import {
	contractDateCalendarUrl,
	contractDateOpenUrl,
	parseContractDateWarningRef,
	selectDateDeals,
} from "./deals/date-warnings.ts";
import {
	type DocSkillEvent,
	docSkillDestination,
	docSkillTarget,
} from "./doc-skill-updates.ts";
import {
	dealStepUrl,
	type HomeTile,
	homeDate,
	homeDay,
	homeDisplayText,
	homeStepText,
	homeWhy,
} from "./home-steps.ts";
import { homeTitle, shortHomeTitle } from "./home-title.ts";
import { stagePartnerPing } from "./live/partner-ping.ts";
import { mailReviewId, reviewEmail, reviewStep } from "./mail-guidance.ts";
import type { DB } from "./next-database.d.ts";
import { ACTING_USER } from "./next-save.ts";
import { isOrdinaryStep } from "./ordinary-step.ts";
import { activityWhen, capitalize } from "./plain-activity.ts";
import { askedProposalCurrent } from "./proposal-review-eligibility.ts";
import { type Fitted, fitting, isUuid } from "./request-shape.ts";
import { SaveRefusal } from "./save.ts";

type DealNotice = {
	id: string;
	deal_id: string;
	deal_name: string;
	title: string;
	due_on: string | null;
	activity_at: string;
};

function noticeCard(
	notice: Omit<DealNotice, "deal_id"> & { deal_id: string | null },
	{
		item_id,
		open_url,
		kind_label,
		tile,
		source_version,
		snoozed_until = null,
	}: {
		item_id: string;
		open_url: string;
		kind_label: "Task" | "Update" | "Tour feedback" | "Client portal";
		tile: HomeTile;
		source_version: string;
		snoozed_until?: string | null;
	},
) {
	const disposition = snoozed_until ? "snoozed" : "inbox";
	return {
		item_id,
		source_type: "notification",
		source_id: notice.id,
		source_version,
		source_state: "needs_attention",
		title: notice.title,
		activity_at: new Date(notice.activity_at).toISOString(),
		completed_at: null,
		hold_until: null,
		due_on: notice.due_on,
		snoozed_until: snoozed_until ? new Date(snoozed_until).toISOString() : null,
		disposition,
		section: disposition,
		unseen: true,
		context_label: notice.deal_name,
		open_url,
		kind_label,
		tile,
		action_id: null,
		action_version: null,
		deal_id: notice.deal_id,
		merged_source_ids: [notice.id],
		waiting_version: 0,
		waiting_on: null,
	};
}

export type CompletionReview = Omit<DealNotice, "title"> & {
	routing_revision: string;
	what: string;
	next_step_id: string;
	can_resolve: boolean;
	activity_id: string | null;
	activity_kind: "note" | "call" | "meeting" | null;
	happened_at: string | null;
	summary: string | null;
	evidence: string | null;
};

export async function readCompletionReviews(
	db: Transaction<DB>,
	stepIds: string[],
	today: string,
) {
	const { rows } = await sql<CompletionReview>`
		with latest as (
			select distinct on (p.next_step_id) p.*
			from proposal p
			where p.kind = 'next_step_done' and p.next_step_id = any(${stepIds}::uuid[])
			order by p.next_step_id, p.created_at desc, p.id desc
		)
		select p.id, p.next_step_id, p.deal_id, d.name as deal_name, route.routing_revision::text as routing_revision,
			s.what, s.due_on, p.created_at as activity_at,
			s.changed_at = p.step_seen_at as can_resolve,
			a.id as activity_id, a.kind as activity_kind, a.happened_at, a.summary,
			case when a.id is not null then p.evidence end as evidence
		from latest p
		join attention_proposal_routes() route on route.proposal_id = p.id and route.ball_user_id = knowledge_partner()
		join next_step s on s.id = p.next_step_id
		join deal d on d.id = p.deal_id
		left join activity a on a.id = p.activity_id
		where p.status = 'pending'
	`.execute(db);
	return new Map(
		rows.map((review) => [
			review.next_step_id,
			{ ...review, ...completionReviewText(review, today) },
		]),
	);
}

export function completionReviewText(review: CompletionReview, today: string) {
	return {
		title: homeTitle("next_step_done", homeDisplayText(review.deal_name)),
		why: homeWhy(
			homeDisplayText(review.evidence) || homeDisplayText(review.summary),
			review.happened_at && review.activity_kind
				? `${capitalize(review.activity_kind)} ${activityWhen(review.happened_at, today)}`
				: null,
			homeStepText(review.what),
		),
	};
}

export function completionReviewCard(
	review: CompletionReview & { title: string; why: string },
	step: {
		item_id: string;
		base_version: string;
		source_version: string;
		action_version: number;
	},
) {
	const { item_id, base_version, source_version, action_version } = step;
	return {
		...noticeCard(review, {
			item_id,
			open_url: dealStepUrl(review.deal_id, review.next_step_id),
			kind_label: "Task",
			tile: "inbox",
			source_version,
		}),
		base_version,
		action_version,
		why: review.why,
		primary_action: "Review completion",
		completion_review: {
			proposal_id: review.id,
			routing_revision: review.routing_revision,
			next_step_id: review.next_step_id,
			can_resolve: review.can_resolve,
		},
		source_activity:
			review.activity_id && review.happened_at
				? {
						kind: review.activity_kind,
						id: review.activity_id,
						happened_at: new Date(review.happened_at).toISOString(),
						summary: review.summary,
						quote: review.evidence,
					}
				: null,
	};
}

type HomeUpdate = Omit<DealNotice, "deal_id"> & {
	mail_review_id: string | null;
	checklist_item_ref: string | null;
	checklist_item_title: string | null;
	dashboard_eligible: boolean;
	property_id: string | null;
	property_label: string | null;
	source_version: string;
	mark_version: string;
	snoozed_until: string | null;
	waiting_reason: string | null;
	read_at: string | null;
	page_time: string;
} & (
		| { kind: "update" | "tour_feedback"; deal_id: string }
		| (DocSkillEvent & { deal_id: string | null })
	);

type UpdateFilter = HomeUpdate["kind"] | "client_portal";
export type UpdatePosition = { time: string; id: string };
type UpdatePage = { before?: UpdatePosition | undefined; unreadOnly?: boolean };

function afterUpdatePosition(alias: "u" | "a", before?: UpdatePosition) {
	if (!before) return sql``;
	const time = sql.ref(`${alias}.created_at`);
	const id = sql.ref(`${alias}.id`);
	return sql`and (${time} < ${before.time}::timestamptz
		or (${time} = ${before.time}::timestamptz and ${id} > ${before.id}::uuid))`;
}

function updatePageTime(alias: "u" | "a") {
	return sql`to_char(${sql.ref(`${alias}.created_at`)} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

const viewFilters = {
	inbox: sql`and u.read_at is null`,
	dashboard: sql`and u.read_at is null and dashboard.eligible`,
	updates: sql``,
};

export const dateReminderRef = sql<boolean>`coalesce(u.checklist_item_ref, '') ~ '^(contract-date-warning|critical-date):'`;

export function homeUpdateDealEligible(db: Transaction<DB>) {
	return sql<boolean>`exists (
		select from (${selectDateDeals(db).select(["d.id", "state.cohort"])}) eligible
		where eligible.id = u.deal_id and (eligible.cohort = 'open' or ${dateReminderRef})
	)`;
}

const dealItemRef =
	"^deal-item:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";
const criticalDateRef =
	"^critical-date:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";
const contractDateWarningRef =
	"^contract-date-warning:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[1-9][0-9]*$";

const portalUpdatePrefix = "client-portal:";
const portalUpdateRef = sql<boolean>`u.checklist_item_ref like ${`${portalUpdatePrefix}%`}`;

export function homeUpdateAvailable(db: Transaction<DB>) {
	return sql`(u.held_until is null or u.held_until <= now())
		and (u.checklist_item_ref is null or ${portalUpdateRef} or (
			${homeUpdateDealEligible(db)}
			and coalesce(
				case when u.checklist_item_ref ~ ${dealItemRef} then (
					select status = 'open' from next_step
					where id = split_part(u.checklist_item_ref, ':', 2)::uuid
						and deal_id = u.deal_id and item_title is not null
				) end,
				case when u.checklist_item_ref ~ ${criticalDateRef} then (
					select status = 'open' from critical_date
					where id = split_part(u.checklist_item_ref, ':', 2)::uuid
						and deal_id = u.deal_id
				) end,
				case when u.checklist_item_ref ~ ${contractDateWarningRef} then (
					select cd.status = 'open' and cd.due_on = u.due_on and d.owner_user_id = u.user_id
					from critical_date cd
					join deal d on d.id = cd.deal_id
					where cd.id = split_part(u.checklist_item_ref, ':', 2)::uuid
						and cd.deal_id = u.deal_id
				) end,
				not exists (select from change where table_name = 'home_update'
					and record = jsonb_build_object('id', u.id) and action = 'insert'
					and changed_by_job in ('nightly_checklist', 'contract_date_warnings'))
			)
		))`;
}

export function homeUpdateScope(
	db: Transaction<DB>,
	user: RawBuilder<string>,
	kind?: UpdateFilter,
) {
	return sql`u.user_id = ${user}
		and ${homeUpdateAvailable(db)}
		and not exists (select from home_mark m
			where (m.user_id, m.item_kind, m.item_id) = (u.user_id, 'home_update', u.id)
				and m.disposition = 'dropped')
		${
			kind === "client_portal"
				? sql`and (u.kind = 'tour_feedback' or ${portalUpdateRef})`
				: kind
					? sql`and u.kind = ${kind}`
					: sql``
		}`;
}

function updateText(
	update: HomeUpdate,
	warning: ReturnType<typeof parseContractDateWarningRef>,
	clientPortal: boolean,
) {
	if (clientPortal) return {};
	const text = homeDisplayText(update.title);
	const deal = homeDisplayText(update.deal_name);
	if (update.kind === "tour_feedback") {
		const property = homeDisplayText(update.property_label);
		return {
			title: homeTitle("tour_feedback", deal, property),
			why: homeWhy(text, `Recorded ${homeDate(update.activity_at)}`),
			primary_action: "Review feedback",
		};
	}
	if (warning) {
		const label = text.split(" is ")[0] || "Critical date";
		return {
			title: shortHomeTitle(deal ? `${label} for ${deal}` : label),
			why: homeWhy(text),
			primary_action: "Open critical date",
		};
	}
	if (update.checklist_item_ref || update.due_on) {
		const item = homeStepText(update.checklist_item_title ?? update.title);
		return {
			title: homeTitle("checklist", deal),
			why: homeWhy(item),
			primary_action: "Open checklist item",
		};
	}
	return {};
}

// The change view is a security barrier, so materialize scoped rows once and hash-join.
function scopedUpdateChangeCtes(userId: string) {
	return sql`,
		update_change_keys as materialized (
			select distinct jsonb_build_object('id', id) as record from scoped_updates
		),
		update_change_rows as materialized (
			select c.record, c.id from change c
			where exists (select from update_change_keys) and c.table_name = 'home_update'
		),
		update_change as (
			select change.record, max(change.id) as id
			from update_change_rows change
			join update_change_keys keys on keys.record = change.record
			group by change.record
		),
		mark_change_keys as materialized (
			select distinct jsonb_build_object('user_id', ${userId}::uuid, 'item_kind', 'home_update', 'item_id', id) as record
			from scoped_updates
		),
		mark_change_rows as materialized (
			select c.record, c.id from change c
			where exists (select from mark_change_keys) and c.table_name = 'home_mark'
		),
		mark_change as (
			select change.record, max(change.id) as id
			from mark_change_rows change
			join mark_change_keys keys on keys.record = change.record
			group by change.record
		)`;
}

export type HomeUpdateRow = HomeUpdate;

export function homeUpdatesSql(
	db: Transaction<DB>,
	userId: string,
	limit: number | null,
	view: keyof typeof viewFilters,
	today = homeDay,
	page: UpdatePage & { kind?: UpdateFilter | undefined } = {},
) {
	// A critical date is a calendar date, not a task: once it passes, its reminders leave Home.
	const where = sql`
		where ${homeUpdateScope(db, sql`${userId}::uuid`, page.kind)}
			${viewFilters[view]}
			${view === "updates" ? sql`` : sql`and not (${dateReminderRef} and u.due_on < ${today})`}
			${page.unreadOnly ? sql`and u.read_at is null` : sql``}
			${afterUpdatePosition("u", page.before)}
	`;
	const order = sql`order by u.created_at desc, u.id`;
	const pageFirst = view === "updates" && limit !== null;
	const source = pageFirst
		? sql`(select u.* from next_partner.home_update u ${where} ${order} limit ${limit})`
		: sql`next_partner.home_update`;
	return sql<HomeUpdate>`
		with scoped_updates as materialized (
			select u.id, u.user_id, u.deal_id, u.lead_id, u.vendor_id, u.kind, u.what, u.due_on,
				u.event_key, u.doc_conversation_id, u.doc_turn_id, u.doc_child_job_id,
				u.created_at, u.checklist_item_ref, u.property_id, u.read_at,
				item.item_title as checklist_item_title,
				dashboard.eligible as dashboard_eligible
			from ${source} u
			left join next_partner.next_step item on item.deal_id = u.deal_id
				and item.id = case when u.checklist_item_ref ~ ${dealItemRef}
					then split_part(u.checklist_item_ref, ':', 2)::uuid end
			cross join lateral (
				select (u.kind <> 'update' or u.checklist_item_ref is not null)
					and case
						when item.due_on > ${today} then ${isOrdinaryStep("item")}
						when item.status = 'open' and item.owner_party_id = u.user_id then exists (
							select from home_mark step_mark
							where (step_mark.user_id, step_mark.item_kind, step_mark.item_id) =
								(u.user_id, 'call_follow_up', item.home_call_follow_up_id)
								and step_mark.disposition = 'dropped'
						)
						else true
					end as eligible
			) dashboard
			${pageFirst ? order : sql`${where} ${order} limit ${limit}`}
		)${scopedUpdateChangeCtes(userId)}
		select u.id, u.deal_id, coalesce(d.name, p.name) as deal_name, u.kind, u.what as title, u.due_on,
			u.event_key, u.doc_conversation_id, u.doc_turn_id, u.doc_child_job_id, ${docSkillTarget},
			u.created_at as activity_at, u.checklist_item_ref, u.property_id,
			u.checklist_item_title,
			null::uuid as mail_review_id,
			u.dashboard_eligible,
			coalesce(property.name, property.address) as property_label,
			coalesce(update_change.id, 0)::text as source_version,
			coalesce(mark_change.id, 0)::text as mark_version,
			case when m.snoozed_until > now() then m.snoozed_until end as snoozed_until,
			m.waiting_reason, u.read_at, ${updatePageTime("u")} as page_time
		from scoped_updates u
		left join deal d on d.id = u.deal_id
		left join party p on p.id = coalesce(u.lead_id, u.vendor_id)
		left join property on property.id = u.property_id
		left join home_mark m on (m.user_id, m.item_kind, m.item_id) = (u.user_id, 'home_update', u.id)
		left join update_change on update_change.record = jsonb_build_object('id', u.id)
		left join mark_change on mark_change.record = jsonb_build_object('user_id', u.user_id, 'item_kind', 'home_update', 'item_id', u.id)
		order by u.created_at desc, u.id
	`;
}

export async function formatHomeUpdates(
	db: Transaction<DB>,
	userId: string,
	rows: HomeUpdate[],
	view: keyof typeof viewFilters,
) {
	const reviews = rows.filter(
		(row) => row.title === reviewEmail || row.title === reviewStep,
	);
	if (reviews.length) {
		const { rows: matches } = await sql<{ id: string; activity_id: string }>`
			select u.id, m.activity_id from next_partner.home_update u
			join email_mailbox m on m.user_id = u.user_id and u.id = ${mailReviewId}
			join activity_about a on a.activity_id = m.activity_id and a.deal_id = u.deal_id
			where u.user_id = ${userId} and u.id = any(${reviews.map((row) => row.id)}::uuid[])
		`.execute(db);
		const links = new Map(matches.map((row) => [row.id, row.activity_id]));
		for (const review of reviews) {
			review.mail_review_id = links.get(review.id) ?? null;
			if (review.mail_review_id) review.dashboard_eligible = true;
		}
	}
	return rows.map((update) => {
		const tourFeedback = update.kind === "tour_feedback";
		const portalUrl =
			update.deal_id &&
			update.checklist_item_ref?.startsWith(portalUpdatePrefix)
				? `/deals?deal=${update.deal_id}&tab=client-portal`
				: null;
		const warning =
			update.kind === "update"
				? parseContractDateWarningRef(update.checklist_item_ref)
				: null;
		const doc =
			update.kind === "doc_skill_question" || update.kind === "doc_skill_result"
				? docSkillDestination(update)
				: null;
		const mail =
			update.mail_review_id &&
			(update.title === reviewEmail
				? `/doc-chats?email=${update.mail_review_id}&workflow=email_reply`
				: `/doc-chats?email=${update.mail_review_id}#question=What+next+step+does+this+email+support%3F`);
		const card = noticeCard(update, {
			item_id: `notification:${update.id}`,
			open_url:
				mail ??
				doc?.open_url ??
				portalUrl ??
				(warning && update.deal_id
					? contractDateOpenUrl(update.deal_id, warning.critical_date_id)
					: tourFeedback && update.property_id
						? `/deals?deal=${update.deal_id}&property=${update.property_id}`
						: `/deals?deal=${update.deal_id}`),
			kind_label: portalUrl
				? "Client portal"
				: tourFeedback
					? "Tour feedback"
					: "Update",
			tile: portalUrl || tourFeedback || doc || mail ? "inbox" : "reminders",
			source_version: update.source_version,
			snoozed_until: update.snoozed_until,
		});
		const disposition = update.read_at ? "done" : card.disposition;
		return {
			...card,
			...updateText(update, warning, portalUrl !== null),
			...(doc && { doc_skill: doc.doc_skill }),
			...(warning &&
				update.due_on && {
					contract_date_warning: {
						critical_date_id: warning.critical_date_id,
						offset_days: warning.offset_days,
						due_on: update.due_on,
						calendar_url: contractDateCalendarUrl(
							update.due_on,
							warning.critical_date_id,
						),
					},
				}),
			kind: update.kind,
			base_version: `${update.source_version}:${update.mark_version}:${disposition}`,
			checklist_item_ref: update.checklist_item_ref,
			...(view !== "updates" && {
				waiting_reason: homeDisplayText(update.waiting_reason) || null,
				late_target:
					!portalUrl &&
					!tourFeedback &&
					update.checklist_item_ref !== null &&
					update.dashboard_eligible,
			}),
			...(update.property_id && { property_id: update.property_id }),
			...(view === "updates" && {
				unseen: !update.read_at,
				read_at: update.read_at && new Date(update.read_at).toISOString(),
				page_time: update.page_time,
			}),
		};
	});
}

export async function readHomeUpdates(
	db: Transaction<DB>,
	userId: string,
	limit: number | null,
	view: keyof typeof viewFilters,
	today = homeDay,
	page: UpdatePage & { kind?: UpdateFilter | undefined } = {},
) {
	const { rows } = await homeUpdatesSql(
		db,
		userId,
		limit,
		view,
		today,
		page,
	).execute(db);
	return formatHomeUpdates(db, userId, rows, view);
}

type AskKind = "deal" | "lead" | "vendor";
const askTargetFields = {
	kind: (value: unknown): value is AskKind =>
		value === "deal" || value === "lead" || value === "vendor",
	id: isUuid,
};
export const isAskTarget = fitting(askTargetFields);
export type AskTarget = Fitted<typeof askTargetFields>;
type AskSource =
	| { kind: "note"; activity_id: string }
	| { kind: "assignment"; next_step_id: string; change_id: number };
export type AskResolution =
	| { kind: "reply"; activity_id: string }
	| { kind: "step"; next_step_id: string; change_id: number };

export function askRecord(target: AskTarget) {
	return target.kind === "deal"
		? { deal_id: target.id }
		: { party_id: target.id };
}

export async function requireAskTarget(tx: Transaction<DB>, target: AskTarget) {
	const record =
		target.kind === "deal"
			? await tx
					.selectFrom("deal")
					.select("id")
					.where("id", "=", target.id)
					.forKeyShare()
					.executeTakeFirst()
			: await tx
					.selectFrom("party_role")
					.select("party_id")
					.where("party_id", "=", target.id)
					.where("role", "=", target.kind)
					.forKeyShare()
					.executeTakeFirst();
	if (!record) throw new SaveRefusal(new Refusal(404, "not_found"));
}

export async function eligibleAskRecipient(
	tx: Transaction<DB>,
	recipient: string,
) {
	const {
		rows: [row],
	} = await sql<{ eligible: boolean }>`
		select knowledge_partner() is not null and exists (
			select from app_user where id = ${recipient} and is_account_partner
				and id <> ${ACTING_USER}
		) as eligible
	`.execute(tx);
	return row?.eligible === true;
}

export async function savePartnerAsk(
	tx: Transaction<DB>,
	target: AskTarget,
	recipient: string,
	source: AskSource,
) {
	const id = crypto.randomUUID();
	await sql`
		insert into partner_ask (id, author_id, recipient_id, target_kind, deal_id, party_id,
			note_id, step_id, assignment_change_id)
		values (${id}, ${ACTING_USER}, ${recipient}, ${target.kind},
			${target.kind === "deal" ? target.id : null}, ${target.kind === "deal" ? null : target.id},
			${source.kind === "note" ? source.activity_id : null},
			${source.kind === "assignment" ? source.next_step_id : null},
			${source.kind === "assignment" ? source.change_id : null})
	`.execute(tx);
	await stagePartnerPing(tx, { id, recipient });
	return id;
}

export type PartnerAskRow = {
	id: string;
	author_id: string;
	recipient_id: string;
	target_kind: AskKind | "proposal";
	target_id: string | null;
	proposal_id: string | null;
	routing_revision: string | null;
	deal_id: string | null;
	party_id: string | null;
	note_id: string | null;
	step_id: string | null;
	assignment_change_id: string | null;
	first_read_at: string | null;
	resolved_at: string | null;
	reply_id: string | null;
	result_step_id: string | null;
	result_step_change_id: string | null;
	created_at: string;
	page_time: string;
	record_name: string | null;
	title: string;
};

const availableAsk = sql`not exists (
	select from home_mark m where m.user_id = a.recipient_id and m.disposition = 'dropped'
		and ((m.item_id = a.step_id and m.item_kind in ('next_step', 'call_follow_up'))
			or (a.resolved_at is null and m.item_id = a.proposal_id and m.item_kind = 'proposal'))
)`;

function askScope(user: RawBuilder<string>) {
	return sql`a.recipient_id = ${user} and ${availableAsk}`;
}

const unreadAsk = sql`a.first_read_at is null and (a.proposal_id is null or a.resolved_at is null)`;

export async function unreadAskCount(db: Transaction<DB>, userId: string) {
	const count = await sql<{ count: number }>`
		select count(*)::int as count from partner_ask a
		where ${askScope(sql`${userId}::uuid`)} and ${unreadAsk}
	`.execute(db);
	return count.rows[0]?.count ?? 0;
}

export async function markPartnerAsksRead(tx: Transaction<DB>) {
	const result = await sql`
		update partner_ask a set first_read_at = now()
		where ${askScope(ACTING_USER)} and ${unreadAsk} and a.created_at <= now()
	`.execute(tx);
	return Number(result.numAffectedRows ?? 0);
}

// Home in an App released before #4358 refuses the whole page unless this is the address it builds itself.
function askDestination(target: AskTarget, result: AskSource | AskResolution) {
	const url =
		target.kind === "deal"
			? `/deals?deal=${target.id}`
			: target.kind === "lead"
				? `/leads?lead=${target.id}`
				: `/relationships?node=party:${target.id}`;
	return "activity_id" in result
		? {
				target,
				activity_id: result.activity_id,
				open_url: `${url}&activity=${result.activity_id}`,
			}
		: {
				target,
				next_step_id: result.next_step_id,
				open_url:
					target.kind === "deal"
						? dealStepUrl(target.id, result.next_step_id)
						: `${url}&step=${result.next_step_id}`,
			};
}

function askCard(row: PartnerAskRow) {
	const target: AskTarget | null =
		row.target_kind !== "proposal" && row.target_id
			? { kind: row.target_kind, id: row.target_id }
			: null;
	const source: AskSource | { kind: "proposal"; proposal_id: string } | null =
		row.proposal_id
			? { kind: "proposal", proposal_id: row.proposal_id }
			: row.note_id
				? { kind: "note", activity_id: row.note_id }
				: row.step_id && row.assignment_change_id
					? {
							kind: "assignment",
							next_step_id: row.step_id,
							change_id: Number(row.assignment_change_id),
						}
					: null;
	if (!source) throw new Error("Partner ask has no source");
	const resolution: AskResolution | null = row.reply_id
		? { kind: "reply", activity_id: row.reply_id }
		: row.result_step_id
			? {
					kind: "step",
					next_step_id: row.result_step_id,
					change_id: Number(row.result_step_change_id),
				}
			: null;
	const destination =
		source.kind === "proposal"
			? {
					target,
					proposal_id: source.proposal_id,
					open_url: `/api/engine/proposals/${source.proposal_id}`,
				}
			: target && askDestination(target, resolution ?? source);
	const first_read_at =
		row.first_read_at && new Date(row.first_read_at).toISOString();
	const isDone =
		row.resolved_at !== null ||
		resolution !== null ||
		(source.kind === "assignment" && first_read_at !== null);
	const disposition = isDone ? "done" : "inbox";
	return {
		item_id: `partner_ask:${row.id}`,
		source_type: "notification",
		kind: "partner_ask",
		source_id: row.id,
		source_version: "0",
		source_state: isDone ? "done" : "needs_attention",
		base_version: `0:0:${disposition}`,
		title: row.title,
		context_label: row.record_name,
		activity_at: new Date(row.created_at).toISOString(),
		completed_at: row.resolved_at && new Date(row.resolved_at).toISOString(),
		open_url: destination?.open_url ?? null,
		disposition: "inbox",
		section: disposition,
		tile: "inbox" as const,
		kind_label: "Update",
		unseen: first_read_at === null && (row.proposal_id === null || !isDone),
		due_on: null,
		hold_until: null,
		snoozed_until: null,
		action_id: null,
		action_version: null,
		deal_id: row.deal_id,
		party_id: row.party_id,
		merged_source_ids: [row.id],
		waiting_version: 0,
		waiting_on: null,
		...(row.proposal_id && { proposal_id: row.proposal_id }),
		...(row.routing_revision !== null && {
			routing_revision: row.routing_revision,
		}),
		partner_ask: {
			id: row.id,
			author_id: row.author_id,
			recipient_id: row.recipient_id,
			target,
			source,
			first_read_at,
			resolution,
			destination,
		},
	};
}

export function partnerAsksSql(
	userId: string,
	{
		home,
		id,
		limit,
		page,
	}: { home?: boolean; id?: string; limit?: number | null; page?: UpdatePage },
) {
	return sql<PartnerAskRow>`
		select a.*, case when a.resolved_at is null then route.routing_revision::text end as routing_revision,
			${updatePageTime("a")} as page_time, coalesce(a.deal_id, a.party_id) as target_id,
			coalesce(d.name, p.name) as record_name,
			coalesce(nullif(btrim(n.summary), ''), s.what, 'Partner ask') as title
		from partner_ask a
		left join attention_proposal_routes() route on route.proposal_id = a.proposal_id and route.ball_user_id = a.recipient_id
		left join activity n on n.id = a.note_id
		left join next_step s on s.id = a.step_id
		left join deal d on d.id = a.deal_id
		left join party p on p.id = a.party_id
		where ${askScope(sql`${userId}::uuid`)}
			${id ? sql`and a.id = ${id}` : sql``}
			${
				home
					? sql`and a.resolved_at is null and (a.proposal_id is not null or a.note_id is not null or a.first_read_at is null)
				and (a.proposal_id is null or ${askedProposalCurrent(sql.ref("a.proposal_id"))})`
					: sql``
			}
			${page?.unreadOnly ? sql`and ${unreadAsk}` : sql``}
			${afterUpdatePosition("a", page?.before)}
		order by a.created_at desc, a.id
		limit ${limit ?? null}
	`;
}

export function formatPartnerAsks(rows: PartnerAskRow[], page?: UpdatePage) {
	return rows.map((row) => ({
		...askCard(row),
		...(page && { page_time: row.page_time }),
	}));
}

export async function readPartnerAsks(
	db: Transaction<DB>,
	userId: string,
	options: {
		home?: boolean;
		id?: string;
		limit?: number | null;
		page?: UpdatePage;
	},
) {
	const { rows } = await partnerAsksSql(userId, options).execute(db);
	return formatPartnerAsks(rows, options.page);
}

export async function lockPartnerAsk(tx: Transaction<DB>, id: string) {
	const {
		rows: [ask],
	} = await sql<
		Pick<PartnerAskRow, "target_kind" | "target_id" | "note_id" | "resolved_at">
	>`
		select a.target_kind, coalesce(a.deal_id, a.party_id) as target_id, a.note_id, a.resolved_at
		from partner_ask a
		where a.id = ${id} and ${askScope(ACTING_USER)}
		for no key update of a
	`.execute(tx);
	if (!ask) throw new SaveRefusal(new Refusal(404, "not_found"));
	return ask;
}

export async function writeAskReadTime(
	tx: Transaction<DB>,
	id: string,
	result?: { resolution: AskResolution; target: AskTarget },
) {
	const resolution = result?.resolution;
	const {
		rows: [saved],
	} = await sql<{ first_read_at: string }>`
		update partner_ask set first_read_at = coalesce(first_read_at, now())
			${
				resolution
					? sql`, resolved_at = now(),
				reply_id = ${resolution.kind === "reply" ? resolution.activity_id : null},
				result_step_id = ${resolution.kind === "step" ? resolution.next_step_id : null},
				result_step_change_id = ${resolution.kind === "step" ? resolution.change_id : null}`
					: sql``
			}
		where id = ${id}
		returning first_read_at
	`.execute(tx);
	if (!saved) throw new Error("Partner ask disappeared during save");
	return {
		notice_id: id,
		first_read_at: new Date(saved.first_read_at).toISOString(),
		...(result && {
			resolution: result.resolution,
			destination: askDestination(result.target, result.resolution),
		}),
	};
}
