import {
	type Expression,
	type RawBuilder,
	sql,
	type Transaction,
} from "kysely";
import type { DealCardAttention } from "../../shared/deals.ts";
import { autoReply, type MailDirection } from "../commitments.ts";
import type { DB } from "../next-database.d.ts";
import { documentProposal } from "./date-review.ts";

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
	where cd.deal_id = ${dealId} and (cd.status = 'open' or (cd.status = 'proposed' and cd.document_id is null))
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
		end,
		(select jsonb_build_object('label', 'Date proposed', 'reason', concat('Review ', cd.due_on, ' from ', d.name, '.'))
			from critical_date cd join document d on d.id = cd.document_id
			where cd.deal_id = ${dealId} and ${documentProposal}
			order by cd.due_on, cd.id limit 1)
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
const awaitedDealMail = waitingMail(dealMail, inDeal, "sent");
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

const overdueInvoice = sql`
	select 7 as rank, 'Invoice overdue' as reason, (min(p.due_on) + 1)::text as since
	from commission_payment p
	where p.deal_id = d.id and p.invoiced_on is not null and p.received_on is null
		and p.due_on is not null and p.due_on < days.today
	having min(p.due_on) is not null
`;

type Attention = { reason: string; since: string } | null;

const firstAttention = (
	active: Expression<boolean>,
	...reasons: Expression<unknown>[]
) => sql<Attention>`case when ${active} then (
	select jsonb_build_object('reason', hit.reason, 'since', hit.since)
	from (select ${today} as today) days
	cross join lateral (${sql.join(reasons, sql` union all `)}) hit
	order by hit.rank
	limit 1
) end`;

type AttentionInputs = {
	lastActivity?: Expression<unknown>;
	lastPhase?: Expression<unknown>;
	unansweredDue?: Expression<unknown>;
	oldestPendingDay?: Expression<unknown>;
};

const workflowReasons = ({
	lastActivity = sql`(select max(a.happened_at) from activity_about ab
		join activity a on a.id = ab.activity_id where ab.deal_id = d.id)`,
	lastPhase = sql`(state.phase_events[1]).happened_at`,
	unansweredDue = sql`(select min(waiting.due) from (${unansweredDealMail}) waiting)`,
	oldestPendingDay,
}: AttentionInputs) => {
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
	return sql`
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
		`;
};

export const attentionFrom = (inputs: AttentionInputs = {}) => sql<Attention>`
	coalesce(
		${firstAttention(activeOpenDeal, workflowReasons(inputs), overdueInvoice)},
		${firstAttention(sql<boolean>`state.cohort = 'closed_won'`, overdueInvoice)}
	)
`;

export const dealAttention = attentionFrom();

export const filingAttention = firstAttention(
	sql<boolean>`d.parking_reason is null`,
	workflowReasons({
		lastPhase: sql`(select max(happened_at) from deal_phase_change where deal_id = d.id)`,
	}),
);

export async function quietHolds(
	tx: Transaction<DB>,
	ownerIds: string[],
	now: Date,
): Promise<Map<string, string | null>> {
	const { rows } = await sql<{
		owner_user_id: string;
		held_until: string | null;
	}>`
		select owners.owner_user_id,
			${quietUntil(sql.ref("owners.owner_user_id"), sql`${now.toISOString()}::timestamptz`)}::text as held_until
		from unnest(${ownerIds}::uuid[]) as owners(owner_user_id) limit ${ownerIds.length}
		`.execute(tx);
	return new Map(rows.map((row) => [row.owner_user_id, row.held_until]));
}

export const quietUntil = (
	owner: Expression<unknown>,
	instant: Expression<unknown>,
) => sql`(
select case
				when p.quiet_from is null or p.quiet_until is null then null
				when p.quiet_from < p.quiet_until
					and local_clock.local_now::time >= p.quiet_from
					and local_clock.local_now::time < p.quiet_until
					then nullif(greatest((local_clock.local_now::date + p.quiet_until) at time zone clock.zone, clock.now_at), clock.now_at)
				when p.quiet_from > p.quiet_until
					and local_clock.local_now::time >= p.quiet_from
					then nullif(greatest(((local_clock.local_now::date + 1) + p.quiet_until) at time zone clock.zone, clock.now_at), clock.now_at)
				when p.quiet_from > p.quiet_until
					and local_clock.local_now::time < p.quiet_until
					then nullif(greatest((local_clock.local_now::date + p.quiet_until) at time zone clock.zone, clock.now_at), clock.now_at)
			end from user_preference p
cross join lateral (
			select coalesce(p.time_zone, 'America/Chicago') as zone,
				${instant} as now_at
		) clock
		cross join lateral (
			select clock.now_at at time zone clock.zone as local_now
		) local_clock
	 where p.user_id=${owner})`;

export function nudgeEvidence(
	tx: Transaction<DB>,
	now: RawBuilder<unknown>,
	dealIds?: RawBuilder<string[]>,
) {
	return tx
		.selectFrom("deal as d")
		.innerJoin("app_user as owner", "owner.id", "d.owner_user_id")
		.innerJoin("deal_state as state", "state.deal_id", "d.id")
		.crossJoinLateral(
			sql`(${unansweredDealMail} union all ${awaitedDealMail})`.as("quiet"),
		)
		.crossJoinLateral(
			sql`(
select bool_or(dp.role in ('listing_agent','landlord_rep')) as broker,
 case when count(*)=1 and min(dp.role) in ('listing_agent','landlord_rep') then min(r.address::text) end as broker_address,
 (array_agg(r.address::text order by r.position))[1] as first_to
 from email_recipient r left join party_email pe on pe.address=r.address
 left join deal_party dp on dp.deal_id=d.id and dp.party_id=pe.party_id
 where r.activity_id=quiet.activity_id and r.kind='to' and not ${partnerAddress("r.address")}
)`.as("audience"),
		)
		.select([
			sql<string>`quiet.due::text`.as("due_on"),
			sql<boolean>`quiet.direction='sent' and coalesce(audience.broker,false)`.as(
				"broker",
			),
			sql<
				string | null
			>`case when audience.broker then audience.broker_address else audience.first_to end`.as(
				"destination",
			),
			"d.id as deal_id",
			"d.owner_user_id",
			sql<string>`quiet.activity_id`.as("activity_id"),
			sql<string>`quiet.happened_at`.as("happened_at"),
			sql<string | null>`quiet.conversation_id`.as("conversation_id"),
			sql<MailDirection>`quiet.direction`.as("direction"),
		])
		.where(activeOpenDeal)
		.where("owner.is_account_partner", "=", true)
		.where(sql<boolean>`quiet.due <= ${central(now)}`)
		.where(sql<boolean>`exists (
			select from email_mailbox m where m.activity_id = quiet.activity_id and m.user_id = d.owner_user_id
		)`)
		.where(sql<boolean>`not exists (
			select from email e
			join email_mailbox m on m.activity_id = e.activity_id and m.user_id = d.owner_user_id
			join activity a on a.id = e.activity_id
			where e.conversation_id = quiet.conversation_id
				and (a.happened_at, a.id) > (quiet.happened_at, quiet.activity_id)
				and not ${autoReply("e")}
		)`)
		.where(sql<boolean>`not exists (
			select from document filed where filed.deal_id = d.id and filed.created_at > quiet.happened_at
		)`)
		.where(sql<boolean>`not exists (
			select from active_do_not_contact held
			join party_email pe on pe.party_id = held.party_id
			where pe.address in (
				select e.sender from email e where e.activity_id = quiet.activity_id
				union all
				select r.address from email_recipient r where r.activity_id = quiet.activity_id and r.kind = 'to'
			)
		)`)
		.$if(dealIds !== undefined, (query) =>
			query.where(sql<boolean>`d.id = any(${dealIds}::uuid[])`),
		);
}
