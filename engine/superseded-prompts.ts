import { type Expression, sql } from "kysely";
import { partnerAddress } from "./deals/attention.ts";
import { ENDED_PHASES } from "./deals/shared.ts";

// Doc raises these again whenever its evidence changes, so only the newest result for a record or thread stands.
const repeatedWorkKinds = [
	"deal_quiet",
	"deal_no_next_step",
	"email_unanswered",
];
const resultStates = ["ready", "approved", "rejected", "nothing_to_do"];
const paymentVerb =
	"((check|confirm|verify)( if| whether)?|check on|follow up on|collect|track|invoice|await|wait for)";
const paymentModifier = String.raw`(the|our|your|final|remaining|full|outstanding|broker|deal|#('s)?|\$[0-9][0-9,.]*)`;
const commissionPayment =
	"(commission( split)? (payments?|payout|check|invoice|receipt|status)|payout|split payment)( (is|was|has been|were))?( (paid( in full)?|received|arrived|collected|settled|owed|outstanding|invoiced|status))?";
// Without a payment word a bare "commission split" could mean its terms.
const receivedCommission =
	"(outstanding commission|commission( split)?( (is|was|has been))? (paid( in full)?|received|arrived|collected))";
// Every word has to belong to one payment check, so a second task keeps the prompt on Home. "#" stands for the deal's own name.
const commissionPaymentCheck = `^(#[ :–—-]+)?(${paymentVerb} )?(${paymentModifier} ){0,3}(${commissionPayment}|${receivedCommission})( (for|on) #)?[.?!]?$`;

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

// Mailboxes that send notices and read no reply: the local parts filing treats as automated, plus our own.
const systemSender =
	"^(no-?reply|do-?not-?reply|auto-?reply|mailer-daemon|postmaster|bounce|notifications|alerts|newsletter|bulk|quarantine|digest|salesforceadmin|invoicing)([+._-][^@]*)?@";

/** Mail Doc may propose a reply to: a person outside the partnership wrote it. */
export const replyableSender = (address: string) =>
	sql<boolean>`(${sql.ref(address)} !~ ${systemSender} and not ${partnerAddress(address)})`;

// Only a partner's later email addressed to the person who asked, on that thread or about the same deal, answers them;
// a forward, a copy or a note to self does not.
export function partnerAnsweredAfter(activity: Expression<string | null>) {
	return sql<boolean>`exists (
		select from email source
		join activity sourced on sourced.id = source.activity_id
		cross join lateral (
			select activity_id from email where conversation_id = source.conversation_id
			union all
			select sibling.activity_id from activity_about asked
			join activity_about sibling on sibling.deal_id = asked.deal_id
			where asked.activity_id = source.activity_id
		) later
		join email reply on reply.activity_id = later.activity_id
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

// The word test spares every other prompt the deal lookup.
const settledPaymentPrompt = (
	text: Expression<string | null>,
	deal: Expression<string | null>,
) =>
	sql<boolean>`(${text} ~* '(commission|payout|split payment)' and exists (
		select from deal paid where paid.id = ${deal}
			and replace(lower(${text}), lower(paid.name), '#') ~ ${commissionPaymentCheck}
			and ${commissionPaidInFull(sql.ref("paid.id"))}
	))`;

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
		(select bool_and(part.status <> 'pending') from (
			select status from proposal where doc_work_id = ${w("id")}
			union all
			select status from reply_draft where doc_work_id = ${w("id")}
		) part) is true
		or (${e("kind")} = any(${repeatedWorkKinds}::text[]) and exists (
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

// A reply proves only that the email was answered, so a next step on its thread stays until a partner acts on it.
export function proposalSuperseded(proposal: string) {
	const p = (column: string) => sql.ref<string | null>(`${proposal}.${column}`);
	return sql<boolean>`(${p("kind")} = 'next_step' and ${settledPaymentPrompt(p("what"), p("deal_id"))})`;
}
