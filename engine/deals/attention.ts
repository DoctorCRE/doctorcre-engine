import { type Expression, sql } from "kysely";
import type { DealCardAttention } from "../../shared/deals.ts";
import { autoReply } from "../commitments.ts";

// The deal and board queries join deal_state under the same alias.
export const activeOpenDeal = sql<boolean>`state.cohort = 'open' and not state.parked`;

const central = (at: ReturnType<typeof sql>) =>
	sql`(${at} at time zone 'America/Chicago')::date`;
const today = central(sql`now()`);
const unansweredReason = "Email unanswered · 2d";

const urgentCriticalDate = (
	dealId: Expression<string>,
	day: Expression<unknown>,
) => sql`
	(select min(cd.due_on) from critical_date cd
	where cd.deal_id = ${dealId} and cd.status in ('proposed', 'open')
		and cd.due_on between ${day} and ${day} + 7)
`;

export const boardCardAttention = (
	dealId: Expression<string>,
) => sql<DealCardAttention | null>`
	case when not board.parked then coalesce(
		(select jsonb_build_object(
			'label', case
				when critical.due = ${today} then 'Date today'
				else concat('Date in ', critical.due - ${today}, 'd')
			end,
			'reason', concat('Critical date due ', critical.due, '.')
		)
		from (select ${urgentCriticalDate(dealId, today)} as due) critical
		where critical.due is not null),
		case when unanswered.due <= ${today}
			then jsonb_build_object('label', 'Reply due', 'reason', ${unansweredReason}::text)
		end
	) end
`;

const dealMail = sql`
	select ab.deal_id, a.id, a.happened_at
	from activity_about ab join activity a on a.id = ab.activity_id
	where a.kind = 'email'
`;

export const partnerAddress = (address: string) => sql<boolean>`exists (
	select from app_user u join party_email pe on pe.party_id = u.id
	where pe.address = ${sql.ref(address)} and u.is_account_partner
)`;

const counterpartyRoles = sql`('client', 'client_contact', 'listing_agent', 'landlord_rep')`;

const fromCounterparty = sql<boolean>`exists (
	select from deal_party dp
	join party_email pe on pe.party_id = dp.party_id
	where pe.address = e.sender
		and dp.deal_id = a.deal_id
		and dp.role in ${counterpartyRoles}
) and not ${partnerAddress("e.sender")}`;

// Sent mail is the deal owner's own, so the deal row must be in scope as d.
const ownerToCounterparty = sql<boolean>`exists (
	select from party_email pe where pe.party_id = d.owner_user_id and pe.address = e.sender
) and exists (
	select from email_recipient r
	join party_email pe on pe.address = r.address
	join deal_party dp on dp.party_id = pe.party_id
	where r.activity_id = a.id and r.kind = 'to'
		and dp.deal_id = a.deal_id and dp.role in ${counterpartyRoles}
)`;

/** Deal mail still waiting on the reader: a partner for inbound mail, the other side for sent mail. */
function waitingMail(
	mail: Expression<unknown>,
	inScope: Expression<boolean>,
	direction: "inbound" | "sent",
) {
	const answer = partnerAddress("reply_email.sender");
	return sql`
	select a.deal_id, a.id as activity_id, a.happened_at, e.conversation_id, (
		select (${central(sql`a.happened_at`)} + walked.n)::date
		from generate_series(1, 21) as walked(n)
		where extract(isodow from ${central(sql`a.happened_at`)} + walked.n) < 6
		offset 1 limit 1
	) as due, ${direction}::text as direction
	from (${mail}) a join email e on e.activity_id = a.id
	where ${inScope}
		and not ${autoReply("e")}
		and ${direction === "inbound" ? fromCounterparty : ownerToCounterparty}
		and not exists (
			select from (${mail}) reply
			join email reply_email on reply_email.activity_id = reply.id
			where reply.deal_id = a.deal_id and reply.happened_at > a.happened_at
				and ${direction === "inbound" ? answer : sql`not ${answer}`}
				and not ${autoReply("reply_email")}
				and (e.conversation_id is null or reply_email.conversation_id = e.conversation_id)
		)
`;
}

const inDeal = sql<boolean>`a.deal_id = d.id`;
export const awaitedDealMail = waitingMail(dealMail, inDeal, "sent");
export const unansweredDealMail = waitingMail(dealMail, inDeal, "inbound");
export const unansweredBoardMail = waitingMail(
	sql`select deal_id, id, happened_at from board_activities where kind = 'email'`,
	sql<boolean>`true`,
	"inbound",
);

export const boardPendingSuggestionDays = sql<{ deal_id: string }>`(
	select deal_id, min(${central(sql`created_at`)}) as oldest_day
	from proposal where status = 'pending' and deal_id is not null
	group by deal_id
)`;

export const attentionFrom = ({
	active = activeOpenDeal,
	lastActivity = sql`(select max(a.happened_at) from activity_about ab
		join activity a on a.id = ab.activity_id where ab.deal_id = d.id)`,
	lastPhase = sql`(state.phase_events[1]).happened_at`,
	unansweredDue = sql`(select min(waiting.due) from (${unansweredDealMail}) waiting)`,
	oldestPendingDay,
}: {
	active?: Expression<boolean>;
	lastActivity?: Expression<unknown>;
	lastPhase?: Expression<unknown>;
	unansweredDue?: Expression<unknown>;
	oldestPendingDay?: Expression<unknown>;
} = {}) => {
	const noPendingSuggestion = oldestPendingDay
		? sql`${oldestPendingDay} is null`
		: sql`not exists (
			select from proposal pr where pr.deal_id = d.id and pr.status = 'pending'
		)`;
	const suggestionSince = oldestPendingDay
		? sql`(${oldestPendingDay} + 2)::text
			where ${oldestPendingDay} + 2 <= days.today`
		: sql`(min(${central(sql`pr.created_at`)}) + 2)::text
			from proposal pr
			where pr.deal_id = d.id and pr.status = 'pending'
				and ${central(sql`pr.created_at`)} + 2 <= days.today
			having min(${central(sql`pr.created_at`)}) is not null`;
	return sql<{ reason: string; since: string } | null>`
	case when ${active} then (
		select jsonb_build_object('reason', hit.reason, 'since', hit.since)
		from (select ${today} as today) days
		cross join lateral (
			select 1 as rank, 'Late step' as reason,
				(min(s.due_on) + 1)::text as since
			from next_step s
			where s.deal_id = d.id and s.status = 'open' and s.item_title is null
				and s.due_on < days.today
			having min(s.due_on) is not null
			union all
			select 2, 'Date due within 7d',
				(critical.due - 7)::text
			from (select ${urgentCriticalDate(sql<string>`d.id`, sql`days.today`)} as due) critical
			where critical.due is not null
			union all
			select 3, 'No next step', quiet.since::text
			from (
				select max(day) as since from (
					select ${central(sql`d.created_at`)} as day
					union all
					select ${central(sql`s.done_at`)} from next_step s
					where s.deal_id = d.id and s.item_title is null and s.status <> 'open'
						and s.done_at is not null
					union all
					select ${central(sql`s.resolved_at`)} from next_step s
					where s.deal_id = d.id and s.item_title is null and s.status <> 'open'
						and s.resolved_at is not null
					union all
					select ${central(sql`pr.decided_at`)} from proposal pr
					where pr.deal_id = d.id and pr.status <> 'pending' and pr.decided_at is not null
				) earlier
			) quiet
			where not exists (
				select from next_step s
				where s.deal_id = d.id and s.status = 'open' and s.item_title is null
			) and ${noPendingSuggestion}
			union all
			select 4, ${unansweredReason}::text,
				waiting.due::text
			from (select ${unansweredDue} as due) waiting
			where waiting.due <= days.today
			union all
			select 5, 'Suggestion waiting 2d', ${suggestionSince}
			union all
			select 6, 'Quiet 14d', (quiet.last_on + 14)::text
			from (
				select max(${central(sql`moment`)}) as last_on from (
					select d.created_at as moment
					union all
					select ${lastActivity}
					union all
					select max(s.created_at) from next_step s where s.deal_id = d.id
					union all
					select max(s.done_at) from next_step s where s.deal_id = d.id
					union all
					select ${lastPhase}
				) moments
			) quiet
			where quiet.last_on + 14 <= days.today
		) hit
		order by hit.rank
		limit 1
	) end
`;
};

export const dealAttention = attentionFrom();
