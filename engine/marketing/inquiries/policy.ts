import { sql } from "kysely";
import { contactHolds } from "../../contact-holds.ts";

const claimedBy = sql`select responder_id from marketing_inquiry_response
	where inquiry_id = i.id and revision = first_revision`;

// A conflicting current assignment cannot silently transfer an earlier claim.
export const responseOwners = sql`cross join lateral (
	select min(u.id::text)::uuid as id, min(u.slug) as name,
		count(*) > 1 or count(*) filter (where not u.is_account_partner) > 0 as conflict
	from (
		select owner_user_id as id from party_role where party_id = i.party_id and owner_user_id is not null
		union select owner_user_id from client where party_id = i.party_id and owner_user_id is not null
		union ${claimedBy}
	) assignments join app_user u on u.id = assignments.id
) owners`;

export const held = sql`(coalesce(i.email in (select address from holds where address is not null), false)
	or coalesce(i.party_id in (select party_id from holds where party_id is not null),false)
	or exists (select from party_phone phone join holds h using (party_id) where phone.number = i.phone))`;

export const disputed = sql`(exists (select from party_email where address = i.email and party_id <> i.party_id)
	or exists (select from party_phone where number = i.phone and party_id <> i.party_id))`;

// A newly submitted address is not on the party yet, so its filed reply carries no sender party.
export const replied = sql`exists (select from activity a where a.kind = 'email' and a.happened_at > i.received_at
	and (a.from_party_id = i.party_id or exists (select from email e join activity_about about using (activity_id)
		where e.activity_id = a.id and e.sender = i.email and about.party_id = i.party_id)))`;

export function pendingFirstAttempt(userId: string) {
	return sql`i.party_id is not null and not owners.conflict
		and (owners.id is null or owners.id = ${userId}::uuid)
		and not ${held} and not ${replied} and not ${disputed}
		and not exists (select from marketing_inquiry_response r where r.inquiry_id = i.id
			and r.action in ('call','email','text','reached','replied','opt_out','delivered'))`;
}

export function pendingInquiryCount(userId: string) {
	return sql`(
		with holds as materialized (${contactHolds})
		select count(*)::int from marketing_inquiry i ${responseOwners}
		where ${pendingFirstAttempt(userId)}
	)`;
}
