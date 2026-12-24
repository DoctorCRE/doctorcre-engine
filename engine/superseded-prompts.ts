import { type Expression, sql } from "kysely";
import { ENDED_PHASES } from "./deals/shared.ts";

// Doc raises these again whenever its evidence changes, so only the newest result for a record or thread stands.
const repeatedWorkKinds = [
	"deal_quiet",
	"deal_no_next_step",
	"email_unanswered",
];
const resultStates = ["ready", "approved", "rejected", "nothing_to_do"];
// A prompt that also names a delivery, a second task or a second person outlives the reply or payment that settles the rest.
const otherTask = String.raw`\m(and|then|(deliver|send|forward|execut|sign|submit|pay|wir|review|prepar|draft)(e|t?ing)?)\M`;
// "Reply with the survey" delivers something, so a plain reply does not settle it.
const replyAsk = String.raw`^([^:]*: *)?((reply|respond|answer)\M(?!.*\mwith\M)|(follow up|check in|circle back|touch base)\M)`;
const commissionPayment = String.raw`\m(commissions?( splits?)?( (is|was|were|has|have|been))* (payments?|invoices?|invoiced|paid|received|arrived|collected|owed|outstanding)|(payments?|paid|received|collect|collected|invoiced?|owed|outstanding)( (of|for|on|the|our|your|full))* commissions?|payouts?|split payments?)\M`;
const otherObligation = String.raw`\m(rent|agreement|legal|attorney|escrow|deposit|retainer|architect|contractor|landlord|tenant improvement)s?\M`;

export function docEventDeal(event: string) {
	const kind = sql.ref(`${event}.record_kind`);
	const record = sql.ref<string>(`${event}.record_id`);
	return sql<string | null>`case
		when ${kind} = 'deal' then ${record}
		when ${kind} = 'critical_date' then (select dated.deal_id from critical_date dated where dated.id = ${record})
		when ${kind} = 'activity' then (
			select case when count(distinct filed.deal_id) = 1 then min(filed.deal_id::text)::uuid end
			from activity_about filed
			where filed.activity_id = ${record} and filed.deal_id is not null
		)
	end`;
}

// Only a partner's later reply addressed to the person who asked answers them; a forward, a copy or a note to self does not.
export function partnerAnsweredAfter(activity: Expression<string | null>) {
	return sql<boolean>`exists (
		select from email source
		join activity sourced on sourced.id = source.activity_id
		join email reply on reply.conversation_id = source.conversation_id
		join activity replied on replied.id = reply.activity_id and replied.happened_at > sourced.happened_at
			and reply.subject !~* '^\\s*fwd?\\s*:'
		join party_email reply_address on reply_address.address = reply.sender
		join app_user reply_partner on reply_partner.id = reply_address.party_id and reply_partner.is_account_partner
		join email_recipient asker on (asker.activity_id, asker.address, asker.kind) = (reply.activity_id, source.sender, 'to')
		where source.activity_id = ${activity}
	)`;
}

// An unrecorded gross leaves the comparison unknown, so the commission is not known to be paid.
function commissionPaidInFull(deal: Expression<string | null>) {
	return sql<boolean>`coalesce((
		select bool_and(installment.received_on is not null) and sum(installment.amount) >= max(owed.gross)
		from commission_payment installment join commission owed on owed.deal_id = installment.deal_id
		where installment.deal_id = ${deal}
	), false)`;
}

const settledPaymentPrompt = (
	text: Expression<string | null>,
	deal: Expression<string | null>,
) =>
	sql<boolean>`(${text} ~* ${commissionPayment} and ${text} !~* ${otherObligation} and ${text} !~* ${otherTask}
		and ${commissionPaidInFull(deal)})`;

// A close or invoice can carry an earlier day than the save that recorded it, and work Doc raised in between is stale too.
const endingRecordedAt = sql<string | null>`coalesce((
		select min(ending.changed_at) from unnest(state.phase_events) ending
		where ending.happened_at > all (
			select live.happened_at from unnest(state.phase_events) live where live.phase <> all(${ENDED_PHASES}::text[]))
	), (select min(invoice.recorded_at) from deal_invoice invoice where invoice.deal_id = state.deal_id))`;

export function docWorkSuperseded(work: string, event: string) {
	const w = (column: string) => sql.ref<string | null>(`${work}.${column}`);
	const e = (column: string) => sql.ref<string | null>(`${event}.${column}`);
	return sql<boolean>`(
		(${e("kind")} = any(${repeatedWorkKinds}::text[]) and exists (
			select from doc_event newer_event
			join doc_work newer on newer.event_id = newer_event.id and newer.owner_user_id = newer_event.owner_user_id
			where newer_event.owner_user_id = ${e("owner_user_id")} and newer_event.kind = ${e("kind")}
				and newer.state = any(${resultStates}::text[])
				and (newer.created_at, newer.id) > (${w("created_at")}, ${w("id")})
				and ((newer_event.record_kind, newer_event.record_id) = (${e("record_kind")}, ${e("record_id")})
					or (newer_event.record_kind, ${e("record_kind")}) = ('activity', 'activity') and exists (
						select from email older_mail, email newer_mail
						where older_mail.activity_id = ${e("record_id")} and newer_mail.activity_id = newer_event.record_id
							and older_mail.conversation_id = newer_mail.conversation_id
					))
		))
		or (${e("record_kind")} = 'activity' and ${partnerAnsweredAfter(e("record_id"))})
		or (${e("kind")} = 'deal_quiet' and exists (
			select from deal_state state cross join lateral (select coalesce(state.closed_on, state.invoiced_on) as day) ended
			where state.deal_id = ${e("record_id")} and (
				${w("created_at")} < ended.day::timestamp at time zone 'America/Chicago'
				or ${w("created_at")} <= coalesce(${endingRecordedAt}, (ended.day + 1)::timestamp at time zone 'America/Chicago'))
		))
		or ${settledPaymentPrompt(w("title"), docEventDeal(event))}
	)`;
}

// A partner's own next step can outlive the reply, and so can Doc's step that asks for more than the reply.
export function proposalSuperseded(proposal: string) {
	const p = (column: string) => sql.ref<string | null>(`${proposal}.${column}`);
	return sql<boolean>`(${p("kind")} = 'next_step' and (
		(${p("proposed_by_job")} = 'doc_work' and ${p("activity_kind")} = 'email'
			and ${p("what")} ~* ${replyAsk} and ${p("what")} !~* ${otherTask}
			and ${partnerAnsweredAfter(p("activity_id"))})
		or ${settledPaymentPrompt(p("what"), p("deal_id"))}
	))`;
}
