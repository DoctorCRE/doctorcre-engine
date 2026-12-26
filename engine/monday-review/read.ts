import { Hono } from "hono";
import { type Expression, sql, type Transaction } from "kysely";
import {
	type InsightSubject,
	insightSubjectKey,
} from "../../shared/record-insight.ts";
import { answerNextRead, checkFields, Refusal, refuse } from "../answer.ts";
import { attempt } from "../calendar/snapshot.ts";
import { isCalendarDate } from "../calendar-date.ts";
import {
	checkInNextStep,
	isOpenBoardDeal,
	OPEN_BOARD_PHASES,
} from "../deals/next-board.ts";
import { ENDED_PHASES } from "../deals/shared.ts";
import type { DB } from "../next-database.d.ts";
import { readOldRecordNames } from "../old-record-names.ts";
import {
	readOpenDeals,
	readOpenDealsDay,
	readOpenDealsDefinition,
	reviewWeekEnd,
	selectReviewDeals,
} from "../ontology/open-deals.ts";
import { centralWeek } from "../opportunities/timing.ts";
import { isOpenOrdinaryUnlinkedCallStep } from "../ordinary-step.ts";
import { type FollowUp, prospectQuery, titled } from "../prospects/read.ts";
import type { DatabaseEnv } from "../reader.ts";
import { readRecordInsights } from "../record-insights/read.ts";
import { readRelationshipOutcomes } from "../relationships/next-network-outcomes.ts";

export const isMonday = (day: unknown): day is string =>
	isCalendarDate(day) &&
	// PostgreSQL dates have no year zero.
	!day.startsWith("0000") &&
	new Date(`${day}T00:00:00Z`).getUTCDay() === 1;

export function reviewVersion(
	week: Expression<unknown>,
	deal: Expression<unknown>,
	prospect: Expression<unknown>,
) {
	const target = sql`jsonb_strip_nulls(jsonb_build_object('week_of', ${week}::date,
		'deal_id', ${deal}::uuid, 'party_id', ${prospect}::uuid))`;
	return sql<number>`(select coalesce(max(id), 0)::float8 from change
		where table_name = 'weekly_review' and (new_value @> ${target} or old_value @> ${target}))`;
}

function reviewItems(db: Transaction<DB>, week: string) {
	const board = selectReviewDeals(db).select([
		"p.happened_at as phase_at",
		"p.changed_at as phase_saved_at",
	]);
	const prospects = prospectQuery(db, {
		includeDropped: true,
		additionalActive: sql<boolean>`(exists (select from weekly_review mark
			where mark.week_of = ${week}::date and mark.party_id = p.id)
			or exists (select from review_changes history
				where history.item_key = 'party:' || p.id))`,
	});
	return sql`
		with bounds as (
			select day, day::timestamp at time zone 'America/Chicago' as starts_at,
				${reviewWeekEnd(sql`day`)} as ends_at
			from (select ${week}::date as day) week
		), deal_items as (
			select board.*, prior.monday_phase, w.starts_at, w.ends_at,
				case when ${isOpenBoardDeal} then 'open'
					when outcome = 'lost' or board.phase = 'dead' then 'lost' else 'closed' end as state,
				-- A lone terminal phase can be a copied observation, with no known date for the move.
				board.phase_saved_at >= w.starts_at and board.phase_saved_at < w.ends_at
					and board.phase in (${sql.join(ENDED_PHASES)})
					and exists (select from deal_phase_change earlier where earlier.deal_id = board.id
						and earlier.happened_at < board.phase_at
						and earlier.phase not in (${sql.join(ENDED_PHASES)})) as ended_this_week
			from (${board}) board cross join bounds w
			left join lateral (
				select phase as monday_phase from deal_phase_change
				where deal_id = board.id and happened_at < w.starts_at and changed_at < w.starts_at
				order by happened_at desc limit 1
			) prior on true
			where board.arrived_at < w.ends_at
		), active_deals as (
			select d.*
			from deal_items d cross join bounds w
			where d.state = 'open' or ((d.monday_phase is null or d.monday_phase not in (${sql.join(ENDED_PHASES)}))
				and (d.ended_this_week or d.closed_on::date between w.day and w.day + 6
					or d.invoiced_on::date between w.day and w.day + 6))
		)
		select d.id as deal_id, null::uuid as party_id, d.state, d.name,
			coalesce(converted.party_id, d.id) as sort_id,
			case when converted.party_id is not null then converted.entered_at else d.arrived_at end as arrived_at,
			case when converted.party_id is not null then
				case when converted.entered_at >= d.starts_at then 3 else 2 end
				when d.operating_state = 'parked' then 4 when d.arrived_at >= d.starts_at then 3 else 1 end as section,
			array_position(array[${sql.join(OPEN_BOARD_PHASES)}]::text[], d.monday_phase) as phase_order,
			to_jsonb(d) - array['id','arrived_at','phase_at','phase_saved_at','starts_at','ends_at',
				'monday_phase','state','ended_this_week'] as fields,
				converted.party_id as lead_id
		from active_deals d cross join bounds w
		-- Conversion creates the client or client-contact link in the deal's own save.
		left join lateral (
			select link.party_id, entry.entered_at
			from deal_party link
			join party_role lead on lead.party_id = link.party_id and lead.role = 'lead'
			left join lateral (
				select c.new_value->>'stage' as stage,
					coalesce((c.new_value->>'created_at')::timestamptz, c.changed_at) as entered_at
				from change c where c.table_name = 'party_role'
					and c.record = jsonb_build_object('party_id', link.party_id, 'role', 'lead')
					and c.new_value ? 'stage' and c.changed_at <= d.arrived_at
				order by c.id desc limit 1
			) entry on true
			where d.arrived_at >= d.starts_at and link.deal_id = d.id
				and link.role in ('client', 'client_contact') and link.created_at = d.arrived_at
				and coalesce(entry.stage, lead.stage) = 'opportunity'
				and not exists (select from deal_party earlier where earlier.party_id = link.party_id
					and earlier.created_at < d.arrived_at)
			order by link.role desc, link.party_id limit 1
		) converted on true
		union all
		select null, p.party_id, case when p.dropped is null then 'open' else 'dropped' end,
			p.name, p.party_id, p.entered_at, case when p.entered_at >= w.starts_at then 3 else 2 end, null,
			(to_jsonb(p) - array['notes', 'entered_at', 'dropped', 'completed_follow_up'])
				|| jsonb_build_object('latest_note', (p.notes->0) - 'activity_id')
				|| case when p.dropped is null then '{}'::jsonb else jsonb_build_object('dropped', p.dropped) end,
				p.party_id
		from (${prospects}) p cross join bounds w
		where (p.entered_at is null or p.entered_at < w.ends_at)
			and (p.dropped is null or ((p.dropped->>'at')::timestamptz >= w.starts_at
				and (p.dropped->>'at')::timestamptz < w.ends_at))
			and (p.dropped is not null or not exists (select from deal_party link join active_deals d on d.id = link.deal_id
				where link.party_id = p.party_id))
	`;
}

const inPartnerMailbox = (
	activity: string,
) => sql`exists (select from email_mailbox m
	where m.activity_id = ${sql.ref(activity)} and m.user_id = knowledge_partner())`;
const parked = sql`i.fields->>'operating_state' = 'parked'`;
const held = sql`step.hold_until > (now() at time zone 'America/Chicago')::date`;

function countedHighlight(column: string, one: string, many: string) {
	const count = sql.ref(column);
	return sql`case when ${count} > 0 then ${count}::text || ' ' ||
		case when ${count} = 1 then ${one}::text else ${many}::text end end`;
}

// What the signed-in partner needs to decide on an item, read through their own mailbox and asks only.
function reviewFacts(week: string) {
	const weekEnd = reviewWeekEnd(sql`${week}::date`);
	const inWindow = (at: string) =>
		sql`${sql.ref(at)} > since.at and ${sql.ref(at)} < ${weekEnd}`;
	const noteFiled = sql`greatest(a.changed_at, ab.changed_at)`;
	return sql`
			left join lateral (
				select max(r.changed_at) as at from weekly_review r
				where r.week_of < ${week}::date and (r.deal_id = i.deal_id or r.party_id = i.lead_id)
			) previous on true
			cross join lateral (
				select coalesce(previous.at, (${week}::date - 7)::timestamp at time zone 'America/Chicago') as at
			) since
			left join lateral (
				select s.hold_until, owner.slug as owner
				from next_step s join app_user owner on owner.id = s.owner_party_id
				where (s.deal_id = i.deal_id or s.party_id = i.party_id) and ${isOpenOrdinaryUnlinkedCallStep("s")}
				order by s.created_at desc, s.id desc limit 1
			) step on true
			left join lateral (
				select route.kind, route.ball from decisions route where route.deal_id = i.deal_id
				order by route.created_at, route.id limit 1
			) decision on true
			left join lateral (
				select jsonb_build_object('ask_id', ask.id, 'from', author.slug, 'what', s.what, 'due_on', s.due_on) as handoff
				from partner_ask ask
				join next_step s on s.id = ask.step_id and s.status = 'open' and s.owner_party_id = ask.recipient_id
				join app_user author on author.id = ask.author_id
				where ask.resolved_at is null
					and (ask.deal_id = i.deal_id or ask.party_id = i.party_id)
				order by ask.created_at desc, ask.id limit 1
			) handoff on true
			cross join lateral (
				select count(*) filter (where a.kind = 'email' and ${inPartnerMailbox("a.id")})::int as emails,
					count(*) filter (where a.kind = 'meeting')::int as meetings,
					count(*) filter (where a.kind = 'call' and a.reached)::int as calls,
					count(*) filter (where a.kind = 'note')::int as notes
				from activity_about ab join activity a on a.id = ab.activity_id
				where (ab.deal_id = i.deal_id or ab.party_id = i.party_id)
					and ((a.kind in ('email', 'meeting', 'call') and ${inWindow("a.happened_at")})
						or (a.kind = 'note' and i.deal_id is not null
							and ${noteFiled} > since.at and ${noteFiled} < ${weekEnd}))
			) touches
			cross join lateral (
				select count(*)::int as moves,
					(array_agg(label.label order by move.changed_at desc, move.happened_at desc))[1] as latest
				from deal_phase_change move join phase label on label.slug = move.phase
				where move.deal_id = i.deal_id and ${inWindow("move.changed_at")}
			) phases
			cross join lateral (
				select count(*) filter (where ${inWindow("s.created_at")}) as added,
					count(*) filter (where ${inWindow("s.done_at")}) as completed
				from next_step s
				where s.deal_id = i.deal_id and (${inWindow("s.created_at")} or ${inWindow("s.done_at")})
			) step_changes
			cross join lateral (
				select count(*) as offers from offer o where o.deal_id = i.deal_id
					and (${inWindow("o.offered_at")} or ${inWindow("o.changed_at")})
			) offer_changes
			cross join lateral (
				select count(*) as proposals from proposal p where p.deal_id = i.deal_id
					and (${inWindow("p.created_at")} or ${inWindow("p.changed_at")})
					and (p.activity_kind is distinct from 'email' or ${inPartnerMailbox("p.activity_id")})
					and can_read_proposal_ask(p.id, true)
			) proposal_changes
			cross join lateral (
				select array_remove(array[
					'Moved to ' || phases.latest,
					nullif(concat_ws(', ',
						${countedHighlight("touches.emails", "email", "emails")},
						${countedHighlight("touches.meetings", "meeting", "meetings")},
						${countedHighlight("touches.calls", "reached call", "reached calls")}), ''),
					${countedHighlight("touches.notes", "deal note", "deal notes")},
					nullif(concat_ws(', ',
						${countedHighlight("step_changes.added", "step added", "steps added")},
						${countedHighlight("step_changes.completed", "step completed", "steps completed")}), ''),
					nullif(concat_ws(', ',
						${countedHighlight("offer_changes.offers", "offer changed", "offers changed")},
						${countedHighlight("proposal_changes.proposals", "proposal changed", "proposals changed")}), '')
				], null) as changes,
				array_remove(array[
					case when decision.kind is not null then 'Decision waiting' end,
					case when handoff.handoff is not null then 'Open handoff' end,
					case when ${parked} then 'Deal parked' when ${held} then 'Next step on hold' end
				], null) as attention
			) highlights`;
}

const reviewFactFields = sql`jsonb_build_object(
	'since_review', jsonb_build_object('since', since.at, 'reviewed_before', previous.at is not null,
		'activities', touches.emails + touches.meetings + touches.calls, 'phase_moves', phases.moves)
		|| case when i.deal_id is null then '{}'::jsonb else jsonb_build_object(
			'status', case when cardinality(highlights.changes) + cardinality(highlights.attention) > 0
				then 'changed' else 'quiet' end,
			'highlights', case when cardinality(highlights.changes) > 0 then highlights.changes[1:4]
				else highlights.attention end) end,
	'ball', coalesce(decision.ball, step.owner, i.fields->>'owner'),
	'blocker', case when ${parked} then jsonb_build_object('kind', 'parked',
			'reason', i.fields->'parking_reason', 'note', i.fields->'parking_note')
		when ${held}
			then jsonb_build_object('kind', 'held', 'until', step.hold_until) end,
	'next_decision', case when decision.kind is not null
		then jsonb_build_object('kind', decision.kind, 'ball', decision.ball) end,
	'handoff', handoff.handoff)`;

type ReviewItem =
	| { deal_id: string; next_step: string | null }
	| { party_id: string; follow_ups: FollowUp[] };

export async function readReview(db: Transaction<DB>, week: string) {
	const { rows } = await sql<{ item: ReviewItem }>`
		with review_changes as (
			-- One pass over weekly_review history covers inserts, deletes, and conversion updates.
			select case when target.deal_id is not null then 'deal:' || target.deal_id
					else 'party:' || target.party_id end as item_key,
				max(c.id)::float8 as seen_change_id
			from change c
			cross join lateral (
				values
					(c.new_value ->> 'week_of', c.new_value ->> 'deal_id', c.new_value ->> 'party_id'),
					(c.old_value ->> 'week_of', c.old_value ->> 'deal_id', c.old_value ->> 'party_id')
			) as target(week_of, deal_id, party_id)
			where c.table_name = 'weekly_review'
				and target.week_of = (${week}::date)::text
				and coalesce(target.deal_id, target.party_id) is not null
			group by 1
		), items as (
			${reviewItems(db, week)}
		), decisions as materialized (
			select p.id, p.created_at, p.kind, route.deal_id, holder.slug as ball
			from attention_proposal_routes() route
			join proposal p on p.id = route.proposal_id
			join app_user holder on holder.id = route.ball_user_id
			where p.activity_kind is distinct from 'email' or ${inPartnerMailbox("p.activity_id")}
		)
		select i.fields || jsonb_strip_nulls(jsonb_build_object('deal_id', i.deal_id, 'party_id', i.party_id))
			|| ${reviewFactFields}
			|| jsonb_build_object('state', i.state, 'seen_change_id', coalesce(rc.seen_change_id, 0),
				'reviewed', case when mark.id is not null then
					jsonb_build_object('review_id', mark.id, 'by', reviewer.slug, 'at', mark.changed_at) end) as item
		from items i
		${reviewFacts(week)}
		left join review_changes rc on rc.item_key = case when i.deal_id is not null
			then 'deal:' || i.deal_id else 'party:' || i.party_id end
		left join weekly_review mark on mark.week_of = ${week}::date
			and (mark.deal_id = i.deal_id or mark.party_id = i.party_id)
		left join app_user reviewer on reviewer.id = mark.changed_by_user_id
		order by i.section, case when i.section in (1, 4) then i.phase_order end nulls last,
			case when i.section in (2, 3) then i.arrived_at end,
			case when i.section in (1, 4) then i.name end, i.sort_id
	`.execute(db);
	const items = rows.map(({ item }) => item);
	const names = await readOldRecordNames(
		db,
		items.flatMap((item) =>
			"deal_id" in item
				? [item.next_step]
				: item.follow_ups.map(({ what }) => what),
		),
	);
	return {
		items: items.map((item) =>
			"deal_id" in item
				? checkInNextStep(names)(item)
				: { ...item, follow_ups: item.follow_ups.map(titled(names)) },
		),
	};
}

export const mondayReviewReads = new Hono<DatabaseEnv>().get(
	"/weekly-reviews",
	async (c): Promise<Response> => {
		const params = new URL(c.req.url).searchParams;
		const error = checkFields(params, ["week_of"]);
		if (error) return refuse(c, error);
		const [week, extra] = params.getAll("week_of");
		if (extra !== undefined || !isMonday(week))
			return refuse(
				c,
				new Refusal(400, "invalid_field_value", { fields: ["week_of"] }),
			);
		const asOf = new Date().toISOString();
		return answerNextRead(c, "read-weekly-reviews", async (db, viewer) => {
			const review = await readReview(db, week);
			if (week === centralWeek(asOf)) {
				const rows = review.items.map((item) => {
					const subject: InsightSubject =
						"deal_id" in item
							? { kind: "deal", id: item.deal_id }
							: { kind: "lead", id: item.party_id };
					return { item, subject };
				});
				const insights = await readRecordInsights(
					db,
					viewer,
					rows.map(({ subject }) => subject),
					asOf,
				);
				review.items = rows.map(({ item, subject }) => {
					const insight = insights.get(insightSubjectKey(subject));
					return insight ? { ...item, insight } : item;
				});
			}
			const day = await readOpenDealsDay(db);
			if (week !== day.monday) return review;

			const definition = await attempt(db, () => readOpenDealsDefinition(db));
			const open_deals = definition
				? await readOpenDeals(db, { surface: "home" }, definition, day)
				: { status: "unavailable" };
			const relationship_outcomes = await readRelationshipOutcomes(db);
			return { ...review, open_deals, relationship_outcomes };
		});
	},
);
