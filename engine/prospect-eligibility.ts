import { type RawBuilder, sql } from "kysely";
import { contactHolds, heldParties, refusedPhone } from "./contact-holds.ts";

const RECENT_CONTACT_DAYS = 30;

export type ProspectBlock =
	| "do_not_contact"
	| "existing_client"
	| "archived_lead"
	| "recently_contacted"
	| "existing_party"
	| "shared_phone";

const clientRelationship = (party: RawBuilder<unknown>) =>
	sql`(exists (select from client where party_id = ${party})
		or exists (select from deal_party dp join deal_state ds using (deal_id)
			where dp.party_id = ${party} and dp.role in ('client', 'client_contact')
				and (ds.cohort = 'closed_won' or (ds.cohort = 'open' and not ds.parked)))
		or exists (select from party_role where party_id = ${party} and role = 'lead' and lead_client_id is not null))`;

const archivedLead = (party: RawBuilder<unknown>) =>
	sql`exists (select from party_role where party_id = ${party} and role = 'lead' and stage = 'archived')`;

// An uncorrelated IN list is hashed once per query, not rescanned per row.
export const held = (party: RawBuilder<unknown>) =>
	sql`coalesce(${party} in (select party_id from (${heldParties}) h), false)`;

export const isProspect = (party: RawBuilder<unknown>) =>
	sql<boolean>`not ${clientRelationship(party)} and not ${archivedLead(party)} and not ${held(party)}`;

export const sharedActivity = (
	id: RawBuilder<unknown>,
	kind: RawBuilder<unknown>,
) => sql<boolean>`(${kind} <> 'email' or not exists (
	select from app_user u where u.is_account_partner and not exists (
		select from email_mailbox box where box.activity_id = ${id} and box.user_id = u.id
	)
))`;

// Outreach sends are not a partner's own contact.
export const recentPartnerContact = (
	party: RawBuilder<unknown>,
	scope: "all" | "shared" = "all",
) =>
	sql`exists (select from activity_about link join activity a on a.id = link.activity_id
		where link.party_id = ${party} and a.kind in ('email', 'call', 'meeting')
			and a.happened_at > now() - make_interval(days => ${RECENT_CONTACT_DAYS})
			and a.changed_by_job is distinct from 'lead_outreach'
			and (a.changed_by_user_id is not null or a.from_party_id in (select id from app_user))
			${scope === "shared" ? sql`and ${sharedActivity(sql.ref("a.id"), sql.ref("a.kind"))}` : sql``})`;

// The same E.164 form as contactPhone, so a source phone finds a saved one.
const e164 = (phone: RawBuilder<unknown>) =>
	sql<string | null>`(select case when raw like '+%' then '+' || digits
		when length(digits) = 10 then '+1' || digits
		when length(digits) = 11 and digits like '1%' then '+' || digits end
	from (select btrim(r) as raw, nullif(regexp_replace(r, '\\D', '', 'g'), '') as digits
		from (values (${phone}::text)) v(r)) p)`;

// Every character String.prototype.trim strips; btrim alone strips only spaces.
const jsWhitespace =
	"\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
export const trimmed = (value: RawBuilder<unknown>) =>
	sql<string>`btrim(${value}, ${sql.lit(jsWhitespace)})`;

// candidate_field, written out because the partner reader cannot execute it.
// A plain expression, not a subquery, so a join on it can hash.
export function candidateField(row: RawBuilder<unknown>, keys: string[]) {
	const sources = [row, sql`(${row} -> 'pool')`, sql`(${row} -> 'row')`];
	const text = (facts: RawBuilder<unknown>, key: string) =>
		sql`case when jsonb_typeof(${facts} -> ${sql.lit(key)}) = 'string'
			then nullif(${trimmed(sql`${facts} ->> ${sql.lit(key)}`)}, '') end`;
	const values = sources.flatMap((facts) =>
		keys.map((key) => text(facts, key)),
	);
	return sql<string | null>`coalesce(${sql.join(values)})`;
}

type Identity = Record<"email" | "phone" | "npi", RawBuilder<unknown>>;
export const prospectPhoneFields = [
	"phone",
	"telephone",
	"contact_phone",
	"tenant_phone",
];

// The one recipient every outreach step reads, in classifyCandidate's order.
export const candidateEmail = (row: RawBuilder<unknown>) =>
	sql<
		string | null
	>`lower(${candidateField(row, ["email", "email_address", "address"])})`;

export const candidateIdentity = (row: RawBuilder<unknown>): Identity => ({
	email: candidateEmail(row),
	phone: e164(candidateField(row, prospectPhoneFields)),
	npi: candidateField(row, ["npi"]),
});

// A phone that names one person identifies them; a phone several people
// share names none of them, so its holds and relationships stay theirs.
const identityMatches = ({ email, phone, npi }: Identity) =>
	sql`(select party_id, true as definite from party_email where address = ${email} limit 100)
		union all (select id, true from party where npi = ${npi} limit 100)
		union all select any_value(party_id), count(distinct party_id) = 1
			from party_phone where number = ${phone} having count(*) > 0`;

// Hashed once per query, so a prospect who names nobody skips the per-row match lookup.
const namesSomeone = ({ email, phone, npi }: Identity) =>
	sql`(${email} in (select address::text from party_email)
		or ${npi} in (select npi::text from party where npi is not null)
		or ${phone} in (select number::text from party_phone))`;

const clientAtAddress = (email: RawBuilder<unknown>) =>
	sql`exists (select from party_email o where o.address = ${email} and ${clientRelationship(sql.ref("o.party_id"))})`;

const prospect = {
	party: sql.ref("prospect.party"),
	email: sql.ref("prospect.email"),
	phone: sql.ref("prospect.phone"),
	npi: sql.ref("prospect.npi"),
};

// A prospect with its own party is judged by that party, and by any client
// sharing its address, since holds already follow the address. One without is
// judged by whoever its email, phone or NPI already names; a phone that
// names several people is a shared line someone has to review.
export const prospectBlock = (
	{ party, ...identity }: { party: RawBuilder<unknown> } & Identity,
	contactScope: "all" | "shared" = "all",
) => sql<ProspectBlock | null>`(
	select case
		when coalesce(${prospect.email} in (select address from (${contactHolds}) h where address is not null), false)
			then 'do_not_contact'
		when ${prospect.party} is null and ${refusedPhone(prospect.phone)}
			then 'do_not_contact'
		when ${prospect.party} is not null then case
			when ${held(prospect.party)} then 'do_not_contact'
			when ${clientRelationship(prospect.party)} or ${clientAtAddress(prospect.email)} then 'existing_client'
			when ${archivedLead(prospect.party)} then 'archived_lead'
			when ${recentPartnerContact(prospect.party, contactScope)} then 'recently_contacted' end
		when ${namesSomeone(prospect)} then (
			select case
				when bool_or(m.definite and ${held(sql.ref("m.party_id"))}) then 'do_not_contact'
				when bool_or(m.definite) then 'existing_party'
				when count(*) > 0 then 'shared_phone' end
			from (${identityMatches(prospect)}) m
		)
	end
	-- offset 0 keeps each identity computed once, not once per mention.
	from (select ${party}::uuid as party, ${identity.email}::text as email,
		${identity.phone}::text as phone, ${identity.npi}::text as npi offset 0) prospect
)`;

export const candidateBlock = prospectBlock({
	party: sql.ref("c.promoted_party_id"),
	...candidateIdentity(sql.ref("c.source_row")),
});

export const clearedCandidate = sql<boolean>`${candidateBlock} is null`;

// A shared inbox can be held through another party: offer the person without it.
export const offeredContact = (contact: RawBuilder<unknown>) =>
	sql`(select case when offered->>'email' in (select address from (${contactHolds}) h where address is not null)
		then jsonb_set(offered, '{email}', 'null') else offered end
	from (values (${contact}::jsonb)) v(offered))`;
