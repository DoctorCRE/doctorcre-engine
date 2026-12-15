import { type RawBuilder, sql } from "kysely";

// An uncorrelated IN list is hashed once per query, not rescanned per row.
export function refusedPhone(phone: RawBuilder<unknown>) {
	return sql`coalesce(${phone} in (
		select inquiry.phone from marketing_inquiry inquiry join marketing_inquiry_response r on r.inquiry_id = inquiry.id
		where r.action = 'opt_out'
	), false)`;
}

// Keep an address stop even before promotion. Only a known or unambiguous
// owner can carry it to other addresses. A shared inbox is not an identity.
const restrictions = sql`
	with stopped as (
		select e.recipient_email as address, coalesce(c.promoted_party_id, e.party_id) as party_id, e.candidate_id
		from lead_sequence_enrollment e left join candidate c on c.id = e.candidate_id
		where e.status = 'stopped_dnc'
	), refusals as (
		select address, party_id from stopped
		-- A phone match can introduce an address outside the saved contact.
		union all select i.email::text, i.party_id
		from marketing_inquiry i join marketing_inquiry_response r on r.inquiry_id = i.id
		where r.action = 'opt_out'
		-- An unreviewed prospect's source can refresh before promotion.
		union all
		select lower(btrim(facts ->> key, E' \\t\\r\\n')), c.promoted_party_id
		from candidate c
		cross join lateral (values (c.source_row), (c.source_row->'pool'), (c.source_row->'row')) source(facts)
		cross join unnest(array['email','email_address','address']) field(key)
		where ((c.status = 'suppressed' and c.reason = 'do_not_contact') or c.id in (select candidate_id from stopped))
			and facts ->> key like '%@%'
	), direct_holds as (
		select party_id from active_do_not_contact
		union select party_id from refusals where party_id is not null
		union select e.party_id from refusals r join party_email e on e.address = r.address
			where r.party_id is null
				and (select count(*) from party_email owners where owners.address = e.address) = 1
	), held as (
		select party_id from direct_holds
		union select p.person_id from party_company p join direct_holds d on d.party_id = p.company_id
			where (p.started_on is null or p.started_on <= current_date) and (p.ended_on is null or p.ended_on > current_date)
	)
`;

export const heldParties = sql`${restrictions} select party_id from held`;

export const contactHolds = sql`
	${restrictions}
	select h.party_id, e.address::text from held h left join party_email e using (party_id)
	union all select party_id, address from refusals
	-- The address on a pending send can predate an edit to the party's email.
	union all select h.party_id, e.recipient_email
	from lead_sequence_enrollment e left join candidate c on c.id = e.candidate_id
	join held h on h.party_id = coalesce(c.promoted_party_id, e.party_id)
	where e.status in ('draft_batch', 'active', 'paused')
`;

export const practiceContactHeld = (party: RawBuilder<unknown>) =>
	sql<boolean>`coalesce(${party} in (
		select party_id from (${heldParties}) h where party_id is not null
		union
		select e.party_id from party_email e where e.address in (
			select address from (${contactHolds}) h where address is not null
		)
	), false)`;

export function heldEmails(recipients: string[]) {
	return sql<{ address: string }>`
		select distinct address from (${contactHolds}) h where address = any(${recipients}::text[])
		limit ${recipients.length}
	`;
}
