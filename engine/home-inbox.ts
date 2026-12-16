import { type Context, Hono } from "hono";
import { sql, type Transaction } from "kysely";
import type { StepPurpose } from "../shared/deals.ts";
import {
	type HomeCardGroup,
	type HomeDashboard,
	type HomeDashboardCard,
	type HomeDealStakes,
	type HomeInbox,
	type HomeQuietFollowUp,
	type HomeWarmReply,
	homeStepDirection,
} from "../shared/home.ts";
import {
	answerNextRead,
	checkFields,
	Refusal,
	refuse,
	type Verb,
} from "./answer.ts";
import {
	attentionReleaseAllows,
	attentionSweepCard,
	type ReleasedAttentionItem,
	readActionableDocAttention,
	releasedAttentionRows,
	visibleAttention,
} from "./attention-sweeps.ts";
import { isCalendarDate } from "./calendar-date.ts";
import { failureKind } from "./failure.ts";
import { homeDisplayDeal } from "./home-deal-context.ts";
import { draftSendOutcome, type SendOutcome } from "./home-email-thread.ts";
import {
	approvedReplyWork,
	type HomeReviewLink,
	homeVendorParty,
	readHomeDealDecisions,
	readHomeMailPriorities,
	readHomeReviewCards,
	readHomeReviewDisposition,
	vendorPartyField,
} from "./home-inbox-review.ts";
import {
	type CompletionReview,
	completionReviewCard,
	completionReviewText,
	readHomeUpdates,
	readPartnerAsks,
} from "./home-inbox-reviews-updates.ts";
import { isKnowledgeReviewKind, readHomeKnowledge } from "./home-knowledge.ts";
import { dealStakesById, noPreps } from "./home-meeting-prep.ts";
import {
	type HomeActivity,
	type HomeStep,
	type HomeStepTarget,
	type HomeTile,
	homeDay,
	homeDayAt,
	homeDisplayText,
	homeStepCopy,
	homeStepEligible,
	homeStepTarget,
	homeTaskCategory,
	homeWhy,
	lateLabel,
	leadReminderCopy,
	opportunityStepFields,
	type StepItem,
	stepItemFields,
	stepItemId,
	stepOnHeldDeal,
	stepOpenUrl,
	stepTargetFields,
} from "./home-steps.ts";
import { readAgendaPreps } from "./home-today.ts";
import {
	formatWarmReply,
	partnerWarmRepliesSql,
} from "./lead-management/warm-replies.ts";
import { contactSummary } from "./leads/follow-up-reads.ts";
import { partnerQuietFollowUps } from "./leads/quiet-follow-ups.ts";
import { pendingInquiryCount } from "./marketing/inquiries/policy.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import type { NextSaveEnv } from "./next-door.ts";
import { ACTING_USER, stampNextSave } from "./next-save.ts";
import { ordinarySharedStep, repeatUndoEligible } from "./next-steps.ts";
import { type OldRecordNames, readOldRecordNames } from "./old-record-names.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";
import type { ActivityContact } from "./plain-activity.ts";
import type { DatabaseEnv } from "./reader.ts";
import { isUuid } from "./request-shape.ts";
import { SaveRefusal } from "./save.ts";

const LIMIT = 1000;
const QUIET_LIMIT = 10;

interface Step extends HomeStep, HomeStepTarget {
	party_role?: string | null;
	vendor_party_id?: string | null;
	vendor_warm?: boolean;
	id: string;
	party_id: string | null;
	prospect: boolean;
	created_at: string;
	set_by: string | null;
	source_ref: string | null;
	activity_at: string;
	completed_at: string | null;
	snoozed_until: string | null;
	waiting_reason: string | null;
	step_version: string;
	repeat_cadence: string | null;
	purpose: StepPurpose | null;
	step_items: StepItem[];
	undo_completion: boolean;
	mark_version: string | null;
	call_follow_up: boolean;
	call_id: string | null;
	call_summary: string | null;
	call_quote: string | null;
	source_id: string | null;
	source_kind: "call" | "email" | "meeting" | null;
	source_evidence: string | null;
	source_at: string | null;
}

type DraftDelivery = {
	id: string;
	source_activity_id: string;
	confirmed_at: string | null;
	review_required_at: string | null;
	schedule_waiting: boolean;
	scheduled_for: string | null;
	send_outcome: SendOutcome | null;
};

function stepHistoryCtes(cover: { stepId?: string } | undefined) {
	return sql`
		-- Scope step and mark audit history to only the visible steps instead of materializing all step history.
		step_history as materialized (
			select c.id, c.record ->> 'id' as step_id, c.action, c.changed_by_user_id, c.old_value, c.new_value
			from change c
			where c.table_name = 'next_step'
				and exists (select from visible_steps)
				and c.record = any(array(select jsonb_build_object('id', id) from visible_steps))
		),
		mark_history as (
			select c.record, max(c.id) as id
			from change c
			where ${cover === undefined}
				and c.table_name = 'home_mark'
				and exists (select from visible_steps)
				and c.record = any(array(
					select jsonb_build_object('user_id', owner_party_id, 'item_id', id,
						'item_kind', case when call_activity_id is null then 'next_step' else 'call_follow_up' end)
					from visible_steps
				))
			group by c.record
		)
	`;
}

function stepSelect(
	db: Transaction<DB>,
	today: typeof homeDay,
	view: HomeView,
	cover?: { stepId?: string },
	now?: ReturnType<typeof sql>,
) {
	return sql`
		select s.id, s.what, s.item_title, s.source_ref, s.status, s.deal_id, s.party_id, s.property_id,
			${now ? opportunityStepFields(db, now) : stepTargetFields(db, today)},
			case when s.party_id is not null then ${homeDisplayDeal({
				source: sql`coalesce(s.call_activity_id, accepted.activity_id)`,
				party: sql.ref("s.party_id"),
			})} end as display_deal,
			${
				view === "home-inbox.v6"
					? sql`target.party_role,
			${!cover ? sql`${homeVendorParty(sql.ref("s.party_id"), today)} as vendor_party_id,` : sql``}
			coalesce(s.party_id in (
				select link.party_id from activity_about link join activity a on a.id = link.activity_id
				where a.kind in ('email', 'call', 'meeting')
				union all
				select r.party_id from party_role r where r.role = 'vendor' and r.relationship_level >= 2
			), false) as vendor_warm,`
					: sql``
			}
			s.due_on, s.repeat_cadence, s.purpose, items.step_items, s.created_at,
			case when setter_user.is_account_partner and setter_user.slug in ('joe', 'dell')
				and lower(split_part(btrim(setter.name), ' ', 1)) = setter_user.slug
				then initcap(setter_user.slug) else setter.name end as set_by,
			coalesce(s.done_at, s.changed_at) as activity_at, s.done_at as completed_at,
			case when s.hold_until > ${today}
				then s.hold_until::timestamp at time zone 'America/Chicago' end as hold_until,
			s.snoozed_until, s.waiting_reason,
			coalesce(step_change.id, 0)::text as step_version, mark_change.id::text as mark_version,
			coalesce(s.status = 'done' and step_change.changed_by_user_id = s.owner_party_id
				and step_change.old_value @> '{"resolution":null}'
				and step_change.new_value @> '{"resolution":"done"}'
				and ${repeatUndoEligible}
				and not exists (
					select from proposal p where p.next_step_id = s.id and p.kind = 'next_step_done'
						and p.status = 'accepted' and p.decided_at = s.done_at
				), false) as undo_completion,
			s.call_activity_id is not null as call_follow_up, c.id as call_id, c.happened_at as call_at, contact.name as call_contact,
			c.summary as call_summary, case when c.id is not null then s.call_evidence_quote end as call_quote,
			accepted.activity_id as source_id, accepted.activity_kind as source_kind,
			accepted.evidence as source_evidence, source.happened_at as source_at
		from visible_steps s
		join next_partner.next_step_items items on items.id = s.id
		left join deal d on d.id = s.deal_id
		left join party p on p.id = s.party_id
		${
			view === "home-inbox.v6"
				? sql`left join (
			select party_id, min(role) as party_role from party_role
			where party_id in (select party_id from visible_steps)
				and role in (select slug from role where category_of is null)
			group by party_id having count(*) = 1
		) target on target.party_id = s.party_id`
				: sql``
		}
		left join property on property.id = s.property_id
		left join activity c on c.id = s.call_activity_id
		left join party contact on c.id is not null and contact.id = coalesce(s.call_contact_party_id, c.from_party_id)
		left join proposal accepted on accepted.id = s.id and accepted.kind = 'next_step'
			and accepted.status = 'accepted'
			${cover ? sql`and accepted.activity_kind in ('call', 'meeting')` : sql``}
		left join activity source on source.id = accepted.activity_id
		left join (
			select distinct on (step_id) step_id, changed_by_user_id from step_history
			where action = 'insert' order by step_id, id
		) origin on origin.step_id = s.id::text
		left join party setter on setter.id = origin.changed_by_user_id
		left join app_user setter_user on setter_user.id = setter.id
		left join (
			select distinct on (step_id) step_id, id, changed_by_user_id, old_value, new_value
			from step_history order by step_id, id desc
		) step_change on step_change.step_id = s.id::text
		left join mark_history mark_change on ${cover === undefined}
			and mark_change.record = jsonb_build_object('user_id', s.owner_party_id, 'item_id', s.id,
				'item_kind', case when s.call_activity_id is null then 'next_step' else 'call_follow_up' end)
	`;
}

const iso = (timestamp: string) => new Date(timestamp).toISOString();
const optionalIso = (timestamp: string | null) =>
	timestamp === null ? null : iso(timestamp);

const recordId = (step: Step) =>
	step.deal_id ?? step.party_id ?? step.property_id;

const monthDay = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
	timeZone: "America/Chicago",
});

type Copies = [Step, ...Step[]];

// Copies share a card only in one Home state, so a snooze, hold or review on one never hides or finishes another.
function copyKeys(step: Step, reviewed: boolean) {
	if (
		step.status !== "open" ||
		reviewed ||
		step.lead_reminder ||
		step.step_items.length
	)
		return [step.id];
	const state = [
		step.item_title,
		step.source_ref,
		step.what,
		step.due_on,
		step.repeat_cadence,
		step.purpose,
		step.snoozed_until,
		step.hold_until,
		step.waiting_reason,
	];
	const sources = [`record:${recordId(step)}`];
	// Only an accepted suggestion records its meeting, so only it joins copies across records.
	if (step.source_kind === "meeting") sources.push(`meeting:${step.source_id}`);
	return sources.map((source) => JSON.stringify([source, ...state]));
}

const newestFirst = (a: Step, b: Step) =>
	iso(b.created_at).localeCompare(iso(a.created_at)) ||
	a.id.localeCompare(b.id);

function groupCopies(steps: Step[], reviewed: (step: Step) => boolean) {
	const keys = new Map(
		steps.map((step) => [step, copyKeys(step, reviewed(step))]),
	);
	const groupOf = new Map<string, Copies>();
	for (const [step, stepKeys] of keys) {
		const joined = new Set(stepKeys.flatMap((key) => groupOf.get(key) ?? []));
		const group: Copies = [step, ...joined];
		for (const copy of group)
			for (const key of keys.get(copy) ?? []) groupOf.set(key, group);
	}
	return [...new Set(groupOf.values())].map((group) => group.sort(newestFirst));
}

function meetingHeading(copies: Copies) {
	const [step] = copies;
	if (copies.every((copy) => recordId(copy) === recordId(step)))
		return undefined;
	const meetings = new Map(
		copies.flatMap(({ source_kind, source_id, source_at }) =>
			source_kind === "meeting" && source_at ? [[source_id, source_at]] : [],
		),
	);
	const [at, ...others] = meetings.values();
	return at && others.length === 0
		? `Follow up on the ${monthDay.format(new Date(at))} meeting`
		: undefined;
}

const stepDisposition = (step: Step) =>
	step.status !== "done" && step.snoozed_until ? "snoozed" : "inbox";

const stepWrite = (step: Step) => ({
	item_id: stepItemId(step),
	action_id: step.id,
	action_version: Number(step.step_version),
	base_version: `${step.step_version}:${step.mark_version ?? "0"}:${stepDisposition(step)}`,
});

function homeActivity(today: string, steps: Step[]): HomeActivity {
	const parties = new Map<string, ActivityContact>();
	for (const { party_id, context_label, party_role } of steps) {
		if (party_id && party_role !== undefined)
			parties.set(party_id, {
				name: context_label,
				email: null,
				role: party_role,
			});
	}
	return { today, contacts: [...parties.values()] };
}

function stepPresentation(
	copy: ReturnType<typeof homeStepCopy>,
	lead: Step["lead_reminder"],
) {
	if (!lead) return copy;
	const reminder = leadReminderCopy(lead);
	return { ...reminder, why: homeWhy(reminder.why, copy.title, copy.why) };
}

function stepCard(
	copies: Copies,
	names: OldRecordNames,
	tile: HomeTile,
	activity: HomeActivity,
) {
	const [step] = copies;
	const completed_at = optionalIso(step.completed_at);
	const done = step.status === "done";
	const snoozed_until = done ? null : optionalIso(step.snoozed_until);
	const hold_until = done ? null : optionalIso(step.hold_until);
	const disposition = stepDisposition(step);
	const covers = copies.map((copy) => ({
		...stepWrite(copy),
		record_name: homeDisplayText(copy.context_label),
	}));
	const { item_id, action_id, action_version, base_version } = stepWrite(step);
	const heading = meetingHeading(copies);
	const task_category =
		step.party_role !== undefined ? homeTaskCategory(step) : undefined;
	const copy = homeStepCopy(
		step,
		step,
		names,
		activity,
		heading,
		task_category,
	);
	const section = done
		? "done"
		: disposition === "inbox" && hold_until
			? "held"
			: disposition;
	const source_type = step.call_follow_up
		? "capture_post_call_action"
		: "next_action";
	const source_version = step.step_version;
	const open_url = stepOpenUrl(step);

	return {
		item_id,
		source_type,
		source_id: step.id,
		source_version,
		source_state: done ? "done" : "needs_attention",
		base_version,
		...stepPresentation(copy, step.lead_reminder),
		...(task_category && { task_category, contact: null }),
		...vendorPartyField(task_category, step),
		...(step.display_deal && { display_deal: step.display_deal }),
		primary_action: done ? "Open" : "Mark done",
		activity_at: iso(step.activity_at),
		completed_at,
		hold_until,
		due_on: step.due_on,
		...(step.repeat_cadence && { repeat_cadence: step.repeat_cadence }),
		...homeStepDirection(step.purpose),
		...stepItemFields(step.step_items),
		snoozed_until,
		disposition,
		section,
		unseen: false,
		context_label: step.context_label,
		open_url,
		kind_label: step.call_follow_up ? "Call follow-up" : "Task",
		tile,
		action_id,
		action_version,
		covers,
		undo_completion: step.undo_completion,
		deal_id: step.deal_id,
		merged_source_ids: covers.map((cover) => cover.action_id),
		waiting_version: 0,
		waiting_on: null,
		source_activity:
			step.call_id && step.call_at
				? {
						kind: "call",
						id: step.call_id,
						happened_at: iso(step.call_at),
						contact: step.call_contact,
						summary: step.call_summary,
						quote: step.call_quote,
					}
				: step.source_id && step.source_kind
					? { kind: step.source_kind, id: step.source_id }
					: null,
	};
}

async function readHomeDay(db: Transaction<DB>, day = homeDay) {
	const { today } = await db
		.selectNoFrom(sql<string>`${day}::text`.as("today"))
		.executeTakeFirstOrThrow();
	return today;
}

type HomeCardTiming = {
	item_id: string;
	snoozed_until: string | null;
	hold_until: string | null;
	section: string;
	due_on: string | null;
	late_target?: boolean;
	card_id?: string;
	waiting_reason?: string | null;
	scheduled_for?: string;
};

function homeCardTiming<Item extends HomeCardTiming>(
	item: Item,
	today: string,
) {
	const {
		late_target = false,
		card_id = item.item_id,
		waiting_reason = null,
		...card
	} = item;
	const reason = card.snoozed_until
		? "Snoozed"
		: card.hold_until
			? "On hold"
			: card.section === "working"
				? (waiting_reason ?? "Waiting for Outlook to confirm delivery")
				: waiting_reason;
	const { due_on } = card;
	const days_late =
		!reason &&
		card.section !== "done" &&
		late_target &&
		isCalendarDate(due_on) &&
		due_on < today
			? (Date.parse(today) - Date.parse(due_on)) / 86_400_000
			: null;
	return { card, card_id, reason, days_late };
}

function dashboardCard<
	Item extends HomeCardTiming & { primary_action?: string | null },
>(item: Item, today: string) {
	const { card, card_id, reason, days_late } = homeCardTiming(item, today);
	const { primary_action, ...details } = card;
	const returns_at =
		[card.snoozed_until, card.hold_until]
			.filter((at) => at !== null)
			.sort()
			.at(-1) ?? null;
	return {
		...details,
		primary_action:
			reason && (!card.scheduled_for || card.snoozed_until || card.hold_until)
				? null
				: primary_action,
		card_id,
		waiting_reason: reason,
		returns_at,
		days_late,
		late_label: days_late === null ? null : lateLabel(days_late),
	};
}

type HomeView = "list" | "home-inbox.v5" | "home-inbox.v6";

const homeViews: Partial<Record<string, { view: HomeView; verb: Verb }>> = {
	"null:null": { view: "list", verb: "read-home-inbox-v5" },
	"dashboard:null": { view: "home-inbox.v5", verb: "read-home-inbox-v5" },
	"dashboard:home-inbox.v6": {
		view: "home-inbox.v6",
		verb: "read-home-inbox-v6",
	},
};

const group = <Card>(items: Card[]): HomeCardGroup<Card> => ({
	count: items.length,
	items,
});

async function readCoveredBundle(
	db: Transaction<DB>,
	actorId: string,
	now: string,
	cover: { stepId?: string },
) {
	const day = homeDayAt(sql`${now}::timestamptz`);
	const {
		rows: [bundle],
	} = await sql<{
		cover: { user_id: string; name: string } | null;
		today: string;
		steps: Step[];
		deal_stakes: Record<string, HomeDealStakes>;
	}>`
		with target as materialized (
			select u.id as user_id, p.name
			from app_user u
			join party p on p.id = u.id
			where u.is_account_partner = true
				and u.id <> ${actorId}::uuid
				and exists (
					select from app_user actor
					where actor.id = ${actorId}::uuid and actor.is_account_partner = true
				)
			limit 1
		),
		visible_steps as materialized (
			select s.*, null::timestamptz as snoozed_until, null::text as waiting_reason
			from target t
			join next_step s on s.owner_party_id = t.user_id
			where ${ordinarySharedStep}
				${cover.stepId ? sql`and s.id = ${cover.stepId}` : sql``}
				and s.status = 'open' and not ${stepOnHeldDeal}
		),
		${stepHistoryCtes(cover)},
		move_deals as materialized (
			select distinct deal_id from visible_steps where deal_id is not null
		)
		select
			(select to_jsonb(target) from target) as cover,
			${day}::text as today,
			${dealStakesById("move_deals")} as deal_stakes,
			coalesce((
				select jsonb_agg(to_jsonb(step) order by (step.status = 'done'), step.activity_at desc, step.id)
				from (${stepSelect(db, day, "home-inbox.v5", cover)}) step
			), '[]'::jsonb) as steps
	`.execute(db);
	if (!bundle?.cover) return null;
	const steps = bundle.steps.filter((step) =>
		homeStepEligible(step, bundle.today),
	);
	const names = await readOldRecordNames(
		db,
		steps.map(({ what }) => what),
	);
	const activity = homeActivity(bundle.today, steps);
	const cards = groupCopies(steps, () => false).map((copies) => {
		const [step] = copies;
		return dashboardCard(
			{
				...stepCard(copies, names, "reminders", activity),
				...(step.deal_id && bundle.deal_stakes[step.deal_id]),
				primary_action: "Take this",
				late_target: ["deal", "vendor"].includes(homeStepTarget(step)),
			},
			bundle.today,
		);
	});
	return { cover: bundle.cover, cards };
}

export async function readCoveredHome(
	db: Transaction<DB>,
	actorId: string,
	now: string,
) {
	const covered = await readCoveredBundle(db, actorId, now, {});
	if (!covered) return new Refusal(404, "not_found");
	const { cover, cards } = covered;
	return {
		ok: true,
		schema_version: "home-inbox.v6",
		cover,
		home_mark_drop: false,
		home_proposal_drop: false,
		reminders: group(cards.filter((card) => !card.waiting_reason)),
		inbox: group([]),
		waiting: group(cards.filter((card) => card.waiting_reason)),
	} satisfies HomeDashboard<HomeDashboardCard>;
}

async function readHomeMailCards(
	db: Transaction<DB>,
	userId: string,
	options: {
		limit: number | null;
		dashboard: boolean;
		approvedWork: readonly string[];
		link?: HomeReviewLink;
		preloadedDeliveries?: ReadonlyMap<string, DraftDelivery>;
		at?: string | undefined;
		requireMailbox?: boolean;
		activity?: HomeActivity;
	},
) {
	const {
		limit,
		dashboard,
		approvedWork,
		link,
		preloadedDeliveries,
		at,
		requireMailbox,
		activity,
	} = options;
	const cards = await readHomeReviewCards(
		db,
		userId,
		limit,
		dashboard,
		link,
		at,
		undefined,
		requireMailbox,
		activity,
		approvedWork,
	);
	const draftIds = cards.flatMap((card) => {
		if ("reply_draft_id" in card) return [card.reply_draft_id];
		return card.fallback_reply_draft ? [card.fallback_reply_draft.id] : [];
	});
	if (!draftIds.length) return cards;
	const missingIds = preloadedDeliveries
		? draftIds.filter((id) => !preloadedDeliveries.has(id))
		: draftIds;
	const deliveries = missingIds.length
		? await db
				.selectFrom("reply_draft as r")
				.leftJoin("reply_draft_release as release", (join) =>
					join
						.onRef("release.draft_id", "=", "r.id")
						.onRef("release.approved_revision", "=", "r.revision"),
				)
				.select([
					"r.id",
					"r.email_activity_id as source_activity_id",
					"release.confirmed_at",
					"release.review_required_at",
					sql<boolean>`coalesce(release.ready_at = release.scheduled_for, false)`.as(
						"schedule_waiting",
					),
					sql<
						string | null
					>`case when release.dispatched_at is null and release.review_required_at is null
						and release.outcome = 'pending' then release.scheduled_for end`.as(
						"scheduled_for",
					),
					draftSendOutcome.as("send_outcome"),
				])
				.where("r.owner_user_id", "=", userId)
				.where("r.id", "in", missingIds)
				.execute()
		: [];
	const byDraft = new Map<string, DraftDelivery>(preloadedDeliveries);
	for (const delivery of deliveries) byDraft.set(delivery.id, delivery);
	return cards.flatMap<
		(typeof cards)[number] & {
			send_outcome?: SendOutcome;
			review_required?: boolean;
			scheduled_for?: string;
		}
	>((card) => {
		if (!("reply_draft_id" in card)) {
			const fallback = card.fallback_reply_draft;
			const delivery = fallback && byDraft.get(fallback.id);
			if (
				!fallback ||
				!delivery ||
				(!delivery.send_outcome && !delivery.review_required_at)
			)
				return [card];
			return [
				{
					...card,
					fallback_reply_draft: {
						...fallback,
						source_activity_id: delivery.source_activity_id,
						...(delivery.send_outcome && {
							send_outcome: delivery.send_outcome,
						}),
						...(delivery.review_required_at && { review_required: true }),
						...(delivery.scheduled_for && {
							scheduled_for: new Date(delivery.scheduled_for).toISOString(),
						}),
					},
				},
			];
		}
		const delivery = byDraft.get(card.reply_draft_id);
		if (delivery?.review_required_at)
			return [
				{
					...card,
					review_required: true,
					source_state: "needs_attention",
					section: card.disposition,
					primary_action: "Review reply",
				},
			];
		const send_outcome = delivery?.send_outcome;
		if (!send_outcome) return [card];
		switch (send_outcome.outcome) {
			case "confirmed_sent":
				return dashboard && !link
					? []
					: [
							{
								...card,
								send_outcome,
								source_state: "done",
								section: "done",
								completed_at: delivery?.confirmed_at
									? new Date(delivery.confirmed_at).toISOString()
									: null,
							},
						];
			case "failed":
				return [
					{
						...card,
						send_outcome,
						source_state: "failed",
						section: card.disposition,
						primary_action: "Review delivery",
						failure_reason: send_outcome.failure_reason,
						why:
							send_outcome.failure_reason === "reply_attachment_unavailable"
								? "An approved attachment is unavailable. The reply was not sent."
								: (send_outcome.failure_reason ?? card.why),
					},
				];
			default:
				return [
					{
						...card,
						send_outcome,
						...(delivery?.scheduled_for && {
							scheduled_for: new Date(delivery.scheduled_for).toISOString(),
							primary_action: card.snoozed_until ? null : "Review reply",
							waiting_reason: delivery.schedule_waiting
								? "Scheduled to send"
								: "Preparing to send",
						}),
					},
				];
		}
	});
}

const quietFollowUpsColumn = (view: HomeView, userId: string) =>
	view === "home-inbox.v6"
		? sql`(${partnerQuietFollowUps(userId, QUIET_LIMIT)})`
		: sql`'[]'::jsonb`;

const warmRepliesColumn = (view: HomeView, userId: string, now: string) =>
	view === "home-inbox.v6"
		? partnerWarmRepliesSql(userId, QUIET_LIMIT, now)
		: sql`'[]'::jsonb`;

async function inboxDraftApprovals(
	userId: string,
	deliveries: (DraftDelivery & { doc_work_id: string | null })[],
	writer: string | undefined,
	approvedWork: readonly string[] | undefined,
) {
	const approvals =
		approvedWork ??
		(deliveries.some((draft) => draft.doc_work_id)
			? await approvedReplyWork(writer, userId)
			: []);
	const held = new Set(
		deliveries.flatMap(({ id, doc_work_id }) =>
			doc_work_id && !approvals.includes(doc_work_id) ? [id] : [],
		),
	);
	return { approvals, held };
}

async function readInboxSnapshot(
	db: Transaction<DB>,
	userId: string,
	view: HomeView,
	now: string,
	writer?: string,
	requireMailbox = false,
	hidden?: ReadonlySet<string>,
	approvedWork?: readonly string[],
) {
	const dashboard = view !== "list";
	const at = sql`${now}::timestamptz`;
	const day = homeDayAt(at);
	const {
		rows: [bundle],
	} = await sql<{
		today: string;
		steps: Step[];
		deal_stakes: Record<string, HomeDealStakes>;
		completion_reviews: CompletionReview[];
		draft_deliveries: (DraftDelivery & { doc_work_id: string | null })[];
		attention: ReleasedAttentionItem[];
		agenda: unknown;
		quiet_follow_ups: Omit<HomeQuietFollowUp, "open_url">[];
		inquiry_count: number;
		warm_replies: Omit<HomeWarmReply, "open_url">[];
	}>`
		with visible_steps as materialized (
			select s.*,
				case when m.snoozed_until > ${now}::timestamptz then m.snoozed_until end as snoozed_until,
				m.waiting_reason
			from next_step s
			left join home_mark m on m.user_id = ${userId}::uuid
				and m.item_id = s.id
				and m.item_kind = case when s.call_activity_id is null then 'next_step' else 'call_follow_up' end
			where s.owner_party_id = ${userId}::uuid
				and m.disposition is distinct from 'dropped'
				and not ${stepOnHeldDeal}
				and (s.status = 'open' ${
					dashboard
						? sql``
						: sql`or
					(s.status = 'done' and s.done_at >= now() - interval '7 days')`
				})
			order by (s.status = 'done'), coalesce(s.done_at, s.changed_at) desc, s.id
			${dashboard ? sql`` : sql`limit ${LIMIT + 1}`}
		),
		${stepHistoryCtes(undefined)},
		latest_completion_review as (
			select distinct on (p.next_step_id) p.*
			from proposal p
			where p.kind = 'next_step_done'
				and p.next_step_id in (select id from visible_steps where status = 'open')
			order by p.next_step_id, p.created_at desc, p.id desc
		),
		move_deals as materialized (
			select deal_id from visible_steps where deal_id is not null
			union select deal_id from latest_completion_review where status = 'pending' and deal_id is not null
			union select deal_id from next_partner.home_update where user_id = ${userId}::uuid and deal_id is not null
			union select deal_id from partner_ask where recipient_id = ${userId}::uuid
				and resolved_at is null and deal_id is not null
		)
		select
			${day}::text as today,
			coalesce((
				select jsonb_agg(to_jsonb(step) order by (step.status = 'done'), step.activity_at desc, step.id)
				from (${stepSelect(db, day, view, undefined, view === "home-inbox.v6" ? at : undefined)}) step
			), '[]'::jsonb) as steps,
			coalesce((
				select jsonb_agg(to_jsonb(review))
				from (
					select p.id, p.next_step_id, p.deal_id, d.name as deal_name, route.routing_revision::text as routing_revision,
						s.what, s.due_on, p.created_at as activity_at,
						s.changed_at = p.step_seen_at as can_resolve,
						a.id as activity_id, a.kind as activity_kind, a.happened_at, a.summary,
						case when a.id is not null then p.evidence end as evidence
					from latest_completion_review p
					join attention_proposal_routes() route on route.proposal_id = p.id and route.ball_user_id = ${userId}::uuid
					join visible_steps s on s.id = p.next_step_id
					join deal d on d.id = p.deal_id
					left join activity a on a.id = p.activity_id
					where p.status = 'pending'
						${view === "home-inbox.v6" ? sql`and ${attentionReleaseAllows(userId, "proposal", sql.ref("p.id"), now)}` : sql``}
				) review
			), '[]'::jsonb) as completion_reviews,
			${dealStakesById("move_deals")} as deal_stakes,
			coalesce((
				select jsonb_agg(to_jsonb(delivery))
				from (
					select r.id, r.doc_work_id, r.email_activity_id as source_activity_id,
						release.confirmed_at, release.review_required_at,
						coalesce(release.ready_at = release.scheduled_for, false) as schedule_waiting,
						case when release.dispatched_at is null and release.review_required_at is null
							and release.outcome = 'pending' then release.scheduled_for end as scheduled_for,
						${draftSendOutcome} as send_outcome
					from reply_draft r
					left join reply_draft_release release on release.draft_id = r.id
						and release.approved_revision = r.revision
					where r.owner_user_id = ${userId}::uuid
						and (
							r.status in ('pending', 'approved', 'failed')
							or (r.status = 'sent' and (release.outcome is distinct from 'confirmed_sent' or r.sent_at >= now() - interval '7 days'))
						)
				) delivery
			), '[]'::jsonb) as draft_deliveries,
			${
				view === "home-inbox.v6"
					? sql`coalesce((select jsonb_agg(a) from (${releasedAttentionRows(db, userId, now)}) a), '[]'::jsonb)`
					: sql`'[]'::jsonb`
			} as attention,
			${
				view === "home-inbox.v6"
					? sql`(select a.snapshot from calendar_agenda a where a.user_id = ${userId}::uuid)`
					: sql`null`
			} as agenda,
			${quietFollowUpsColumn(view, userId)} as quiet_follow_ups,
			${view === "home-inbox.v6" ? pendingInquiryCount(userId) : sql`0`} as inquiry_count,
			${warmRepliesColumn(view, userId, now)} as warm_replies
	`.execute(db);
	const {
		today = "",
		steps: rows = [],
		deal_stakes = {},
		completion_reviews = [],
		draft_deliveries = [],
		attention: released = [],
		agenda = null,
		quiet_follow_ups = [],
		warm_replies = [],
	} = bundle ?? {};
	const { approvals, held } = await inboxDraftApprovals(
		userId,
		draft_deliveries,
		writer,
		approvedWork,
	);
	const preps =
		view === "home-inbox.v6" && agenda
			? await readAgendaPreps(db, userId, agenda, now)
			: noPreps;
	const doc =
		view === "home-inbox.v6" && writer
			? await readActionableDocAttention(writer, userId, now)
			: undefined;
	const cleared = doc?.cleared ?? hidden ?? new Set<string>();
	const attention = visibleAttention(
		released.filter(
			(item) => item.source_kind !== "reply_draft" || !held.has(item.source_id),
		),
		cleared,
	);
	const eligibleSteps = dashboard
		? rows
				.filter((step) => !cleared.has(stepItemId(step)))
				.filter((step) =>
					step.lead_reminder
						? Boolean(
								step.due_on &&
									(step.due_on <= today || step.lead_reminder.early),
							)
						: homeStepEligible(step, today),
				)
		: rows;
	const openStepIds = new Set(
		eligibleSteps
			.filter((step) => step.status === "open")
			.map((step) => step.id),
	);
	const reviews = new Map(
		completion_reviews
			.filter((review) => openStepIds.has(review.next_step_id))
			.map((review) => [
				review.next_step_id,
				{ ...review, ...completionReviewText(review, today) },
			]),
	);
	const preloadedDeliveries = new Map(
		draft_deliveries
			.filter(({ id }) => !held.has(id))
			.map((delivery) => [delivery.id, delivery]),
	);
	const names = await readOldRecordNames(
		db,
		eligibleSteps.map(({ what }) => what),
	);
	const activity = homeActivity(today, rows);
	const steps = groupCopies(eligibleSteps, (step) => reviews.has(step.id)).map(
		(copies) => {
			const [step] = copies;
			const review = reviews.get(step.id);
			const card = stepCard(
				copies,
				names,
				review ? "inbox" : "reminders",
				activity,
			);
			const waiting = dashboard && (step.hold_until || step.waiting_reason);
			const [coveredBy] = copies.flatMap(
				(copy) => preps.covered.get(copy.id) ?? [],
			);
			const visible =
				review && !step.snoozed_until && !waiting
					? completionReviewCard(review, card)
					: card;
			return {
				...visible,
				waiting_reason: homeDisplayText(step.waiting_reason) || null,
				late_target:
					!step.hold_until &&
					!step.lead_reminder &&
					["deal", "vendor"].includes(homeStepTarget(step)),
				...(coveredBy && { covered_by_meeting: coveredBy }),
			};
		},
	);
	const limit = dashboard ? null : LIMIT + 1;
	const updates = await readHomeUpdates(
		db,
		userId,
		limit,
		dashboard ? "dashboard" : "inbox",
		day,
	);
	const mail = await readHomeMailCards(db, userId, {
		limit,
		dashboard,
		preloadedDeliveries,
		at: view === "home-inbox.v6" ? now : undefined,
		requireMailbox,
		activity,
		approvedWork: approvals,
	});
	const docAttention = doc?.rows ?? [];
	const attentionByItem = new Map(
		attention.map((item) => [
			item.proposal_id ? `suggestion:${item.proposal_id}` : item.item_id,
			item,
		]),
	);
	const urgentReleases = new Set(
		attention.flatMap((item) =>
			item.tier !== 1
				? []
				: item.proposal_id
					? [item.proposal_id]
					: item.source_kind === "reply_draft" ||
							item.source_kind === "proposal"
						? [item.source_id]
						: [],
		),
	);
	const mailProposals = new Set(mail.flatMap((card) => card.merged_source_ids));
	const asks = await readPartnerAsks(db, userId, { home: true, limit });
	const items = [
		...steps,
		...updates.filter((item) => !cleared.has(item.item_id)),
		...asks.filter(
			(ask) => !("proposal_id" in ask) || !mailProposals.has(ask.proposal_id),
		),
		...mail
			.filter(
				(card) =>
					!card.merged_source_ids.length ||
					("fallback_reply_draft" in card && card.fallback_reply_draft) ||
					card.filing_members?.some(
						(m) => !cleared.has(`suggestion:${m.proposal_id}`),
					) ||
					card.merged_source_ids.some(
						(id) =>
							!cleared.has(`suggestion:${id}`) &&
							!cleared.has(`reply_draft:${id}`),
					),
			)
			.map(({ deal_mail_members, ...card }) => {
				const fallback =
					"fallback_reply_draft" in card ? card.fallback_reply_draft : null;
				const waitingDraft =
					fallback?.status === "approved" && !urgentReleases.has(fallback.id)
						? fallback.id
						: null;
				const urgent_mail_ids =
					card.section === "inbox" &&
					!card.waiting_reason &&
					card.source_state !== "working"
						? (deal_mail_members ?? [])
								.filter(
									({ id, flagged }) =>
										(flagged || urgentReleases.has(id)) &&
										id !== waitingDraft &&
										!cleared.has(`suggestion:${id}`) &&
										!cleared.has(`reply_draft:${id}`),
								)
								.map(({ id }) => id)
						: [];
				const released = [
					attentionByItem.get(card.item_id),
					...card.merged_source_ids.map((id) =>
						attentionByItem.get(`suggestion:${id}`),
					),
				];
				const ask = released.find(
					(item) => item?.source_kind === "partner_ask",
				);
				return {
					...card,
					unseen: released.some((item) => item?.unseen) || card.unseen,
					...(ask && { partner_ask_id: ask.source_id }),
					...(urgent_mail_ids.length && { urgent_mail_ids }),
				};
			}),
		...docAttention
			.filter(
				(item) =>
					item.source_kind === "doc_child_job" ||
					item.source_kind === "doc_note",
			)
			.map((item) => ({
				item_id: item.item_id,
				source_id: item.source_id,
				source_type: "notification",
				kind: item.source_kind,
				title:
					item.source_kind === "doc_child_job"
						? "Doc follow-up needs a retry"
						: "Doc needs your attention",
				...(item.source_kind === "doc_note" && {
					doc_note: doc?.notices.get(item.source_id),
				}),
				activity_at: iso(item.created_at),
				open_url: item.open_url,
				unseen: item.unseen,
				source_version: "0",
				base_version: "0:0:inbox",
				disposition: "inbox",
				completed_at: null,
				context_label: null,
				kind_label: "Update",
				action_id: null,
				action_version: null,
				deal_id: null,
				merged_source_ids: [item.source_id],
				waiting_version: 0,
				waiting_on: null,
				tile: "inbox" as const,
				section: "inbox",
				source_state: "needs_attention",
				due_on: null,
				snoozed_until: null,
				hold_until: null,
				primary_action: "Open",
			})),
		...(view === "home-inbox.v6" ? await readHomeKnowledge(db, userId) : []),
	].sort(
		(a, b) =>
			Number(a.source_state === "done") - Number(b.source_state === "done") ||
			b.activity_at.localeCompare(a.activity_at) ||
			a.item_id.localeCompare(b.item_id),
	);
	return {
		items: items.map((item) => ({
			...item,
			...(item.deal_id && deal_stakes[item.deal_id]),
		})),
		attention,
		today,
		stepRows: rows,
		preps: preps.briefs,
		doc_notes: doc?.notes,
		quiet: quiet_follow_ups
			.filter((q) => !cleared.has(`quiet:${q.subject_type}:${q.party_id}`))
			.map(quietFollowUp),
		inquiry_count: bundle?.inquiry_count ?? 0,
		warmReplies: warm_replies.map(formatWarmReply),
	};
}

const quietFollowUp = (
	row: Omit<HomeQuietFollowUp, "open_url">,
): HomeQuietFollowUp => ({
	...row,
	last_contact_summary: contactSummary(row),
	open_url:
		row.subject_type === "lead"
			? `/leads?lead=${encodeURIComponent(row.subject_id)}`
			: `/relationships?node=party:${encodeURIComponent(row.party_id)}`,
});

export async function readHomeInbox(
	...args: Parameters<typeof readInboxSnapshot>
) {
	const [, , view] = args;
	const {
		items,
		attention,
		today,
		stepRows,
		preps,
		quiet,
		inquiry_count,
		warmReplies: warm_replies,
		doc_notes,
	} = await readInboxSnapshot(...args);
	const contract = {
		ok: true,
		home_mark_drop: true,
		home_proposal_drop: true,
	} as const;
	if (view !== "list") {
		const cards = items.map((item) => dashboardCard(item, today));
		const open = cards.filter((card) => !card.waiting_reason);
		const waiting = group(cards.filter((card) => card.waiting_reason));
		if (view === "home-inbox.v5")
			return {
				...contract,
				schema_version: view,
				reminders: group(open),
				waiting,
			} satisfies HomeDashboard<HomeDashboardCard>;
		return {
			...contract,
			schema_version: view,
			...(doc_notes && { doc_notes }),
			attention_sweep: attentionSweepCard(attention),
			meeting_preps: preps,
			quiet_follow_ups: quiet,
			...(inquiry_count > 0 && { inquiry_count }),
			warm_replies,
			reminders: group(open.filter((card) => card.tile === "reminders")),
			inbox: group(open.filter((card) => card.tile === "inbox")),
			waiting,
		} satisfies HomeDashboard<HomeDashboardCard>;
	}
	return {
		...contract,
		schema_version: "home-inbox.v5",
		items: items.slice(0, LIMIT).map((item) => {
			const { card, days_late } = homeCardTiming(item, today);
			return { ...card, days_late };
		}),
		truncated: stepRows.length > LIMIT || items.length > LIMIT,
		limit: LIMIT,
		working_collapsed: true,
	} satisfies HomeInbox<{ item_id: string }>;
}

export async function readHomeAttentionInbox(
	db: Transaction<DB>,
	userId: string,
	at: string,
	cleared?: ReadonlySet<string>,
	approvedWork?: readonly string[],
) {
	const { items, attention, today, stepRows } = await readInboxSnapshot(
		db,
		userId,
		"home-inbox.v6",
		at,
		undefined,
		true,
		cleared,
		approvedWork,
	);
	const buildingSteps = new Set(
		stepRows.filter((step) => step.property_id !== null).map((step) => step.id),
	);
	const cards = items.flatMap((item) => {
		const { reason, days_late } = homeCardTiming(item, today);
		if (reason) return [];
		const open_url =
			item.action_id && buildingSteps.has(item.action_id)
				? `/?card=${encodeURIComponent(item.item_id)}`
				: item.open_url;
		return [{ ...item, days_late, open_url }];
	});
	return { cards, attention };
}

export const homeInbox = new Hono<
	DatabaseEnv & {
		Variables: Partial<PartnerSessionEnv["Variables"]>;
		Bindings: {
			HOME_INBOX_READ_SCHEMA?: string;
			DATABASE_WRITER?: { connectionString: string };
		};
	}
>();

homeInbox.get("/home/inbox", (c) => {
	if (c.env.HOME_INBOX_READ_SCHEMA !== "next") return c.notFound();
	const params = new URL(c.req.url).searchParams;
	const refused = checkFields(params, ["view", "contract", "cover"], {
		vocabularies: {
			view: ["dashboard"],
			contract: ["home-inbox.v6"],
			cover: ["other"],
		},
	});
	if (refused) return refuse(c, refused);
	const view = homeViews[`${params.get("view")}:${params.get("contract")}`];
	if (!view)
		return refuse(
			c,
			new Refusal(400, "invalid_field_value", { fields: ["contract"] }),
		);
	const now = new Date().toISOString();
	if (params.has("cover")) {
		if (view.view !== "home-inbox.v6")
			return refuse(
				c,
				new Refusal(400, "invalid_field_value", { fields: ["cover"] }),
			);
		return answerNextRead(c, view.verb, (db, userId) =>
			readCoveredHome(db, userId, now),
		);
	}
	return answerNextRead(c, view.verb, async (db, userId) => {
		const writer = c.env.DATABASE_WRITER?.connectionString;
		const readOnly = c.get("partnerSession")?.readOnly;
		return readHomeInbox(
			db,
			userId,
			view.view,
			now,
			readOnly ? undefined : writer,
			false,
			undefined,
			readOnly ? await approvedReplyWork(writer, userId) : undefined,
		);
	});
});

homeInbox.get("/home/cards/:item_id", (c) => {
	if (c.env.HOME_INBOX_READ_SCHEMA !== "next") return c.notFound();
	const [kind = "", id, extra] = c.req
		.param("item_id")
		.toLowerCase()
		.split(":");
	const params = new URL(c.req.url).searchParams;
	if (params.has("cover")) {
		const refused = checkFields(params, ["cover"], {
			vocabularies: { cover: ["other"] },
		});
		if (refused) return refuse(c, refused);
		if (kind !== "next_action" || !isUuid(id) || extra !== undefined)
			return refuse(c, new Refusal(404, "not_found"));
		const now = new Date().toISOString();
		return answerNextRead(c, "read-home-card", async (db, userId) => {
			const covered = await readCoveredBundle(db, userId, now, { stepId: id });
			return covered?.cards[0] ?? new Refusal(404, "not_found");
		});
	}
	if (
		(kind !== "reply_draft" &&
			kind !== "suggestion" &&
			kind !== "partner_ask" &&
			!isKnowledgeReviewKind(kind)) ||
		!isUuid(id) ||
		extra !== undefined
	)
		return refuse(c, new Refusal(404, "not_found"));
	const refused = checkFields(params, []);
	if (refused) return refuse(c, refused);
	return answerNextRead(c, "read-home-card", async (db, userId) => {
		if (kind === "partner_ask") {
			const [card] = await readPartnerAsks(db, userId, { id });
			return card ?? new Refusal(404, "not_found");
		}
		if (isKnowledgeReviewKind(kind)) {
			const [card] = await readHomeKnowledge(db, userId, { kind, id });
			return card
				? dashboardCard(card, await readHomeDay(db))
				: new Refusal(404, "not_found");
		}
		const link: HomeReviewLink = { kind, id };
		const approvals = await approvedReplyWork(
			c.env.DATABASE_WRITER?.connectionString,
			userId,
			kind === "reply_draft" ? id : undefined,
		);
		const [card] = await readHomeMailCards(db, userId, {
			limit: null,
			dashboard: true,
			link,
			approvedWork: approvals,
		});
		if (!card) return readHomeReviewDisposition(db, userId, link, approvals);
		const requested_item_id = `${kind}:${id}`;
		return {
			...dashboardCard(card, await readHomeDay(db)),
			...(kind === "suggestion" &&
				card.item_id !== requested_item_id && { requested_item_id }),
		};
	});
});

homeInbox.get("/home/mail-priorities", (c) => {
	if (c.env.HOME_INBOX_READ_SCHEMA !== "next") return c.notFound();
	const refused = checkFields(new URL(c.req.url).searchParams, []);
	if (refused) return refuse(c, refused);
	return answerNextRead(c, "read-home-mail-priorities-v1", async (db, userId) =>
		readHomeMailPriorities(
			db,
			userId,
			await approvedReplyWork(c.env.DATABASE_WRITER?.connectionString, userId),
		),
	);
});

export async function homeDealDecisions(c: Context<NextSaveEnv>) {
	const invalid = checkFields(new URL(c.req.url).searchParams, []);
	if (invalid) return refuse(c, invalid);
	const writer = c.env.DATABASE_WRITER;
	if (!writer) return refuse(c, new Refusal(503, "database_unavailable"));
	try {
		const result = await nextTransaction(
			writer.connectionString,
			"job",
			async (tx) => {
				await stampNextSave(tx, c.get("stamp"));
				const { owner } = await tx
					.selectNoFrom(ACTING_USER.as("owner"))
					.executeTakeFirstOrThrow();
				return readHomeDealDecisions(tx, owner, new Date().toISOString());
			},
		);
		return c.json(result, 200, { "Cache-Control": "private, no-store" });
	} catch (error) {
		if (error instanceof SaveRefusal) return refuse(c, error.refusal);
		console.warn("Deal decisions read failed:", failureKind(error));
		return refuse(c, new Refusal(503, "database_unavailable"));
	}
}
