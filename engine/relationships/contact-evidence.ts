import { type RawBuilder, sql, type Transaction } from "kysely";
import { PARTNERS } from "../../shared/directory.ts";
import type { Evidence, Fact } from "../../shared/relationships-core.ts";
import type { ContactEvidence } from "../../shared/relationships-record.ts";
import { Refusal } from "../answer.ts";
import { chicagoDay } from "../leads/follow-up-reads.ts";
import type { DB } from "../next-database.d.ts";
import { uniqueAddressOwner } from "../vendors/meetings-calendar.ts";

type Touch = Omit<ContactEvidence, "count" | "id"> & { activity_id: string };

const addressHasOneParty = uniqueAddressOwner(
	sql.ref("pe.address"),
	sql.ref("pe.party_id"),
);

export function touches(ids: RawBuilder<unknown>) {
	return sql<Touch>`
		select a.id as activity_id, a.kind, ${chicagoDay(sql.ref("a.happened_at"))}::text as "on",
			a.happened_at, coalesce(mail.partner, recorder.slug) as partner,
			case a.kind
				when 'meeting' then 'together'
				when 'email' then case when mail.sent then 'from_us' else 'from_them' end
				else case when a.from_party_id is null or a.from_party_id = recorder.id
					then 'from_us' else 'from_them' end
			end as direction
		from (${ids}) matched
		join activity a on a.id = matched.activity_id
		left join email e on e.activity_id = a.id
		left join lateral (
			select u.slug as partner,
				coalesce(a.from_party_id = u.id, false) or exists (
					select from party_email pe
					where pe.party_id = u.id and pe.address = e.sender and ${addressHasOneParty}
				) as sent
			from email_mailbox m
			join app_user u on u.id = m.user_id and u.is_account_partner and u.slug = any(${PARTNERS}::text[])
			where m.activity_id = e.activity_id
			order by sent desc, exists (
				select from email_recipient r join party_email pe on pe.address = r.address
				where r.activity_id = e.activity_id and r.kind = 'to'
					and pe.party_id = u.id and ${addressHasOneParty}
			) desc, u.slug
			limit 1
		) mail on true
		left join app_user recorder
			on a.kind in ('call', 'meeting')
			and recorder.id = coalesce(a.call_owner_user_id, a.calendar_review_user_id, a.changed_for_user_id,
				a.changed_by_user_id)
			and recorder.is_account_partner and recorder.slug = any(${PARTNERS}::text[])
		where knowledge_partner() is not null and coalesce(mail.partner, recorder.slug) is not null
	`;
}

export async function readLastContact(
	db: Transaction<DB>,
	partyId: string,
): Promise<ContactEvidence | null> {
	const matched = sql`
		with addresses as materialized (
			select pe.address from party_email pe where pe.party_id = ${partyId} and ${addressHasOneParty}
		)
		select activity_id from activity_about where party_id = ${partyId}
		union
		select e.activity_id from email e join addresses ad on ad.address = e.sender
		union
		select r.activity_id from email_recipient r join addresses ad using (address)
	`;
	const {
		rows: [row],
	} = await sql<Touch & { count: number }>`
		select activity_id, kind, "on", partner, direction, count(*) over ()::int as count
		from (${touches(matched)}) contacts
		order by happened_at desc, activity_id
		limit 1
	`.execute(db);
	if (!row) return null;
	const { activity_id, ...contact } = row;
	return { id: `contact:${activity_id}`, ...contact };
}

function sentence({
	kind,
	direction,
	partner,
}: Pick<Touch, "kind" | "direction" | "partner">) {
	const name = partner === "joe" ? "Joe" : "Dell";
	if (kind === "email") {
		return direction === "from_us"
			? `${name} sent an email.`
			: `${name} received an email.`;
	}
	return kind === "meeting"
		? `${name} took part in a meeting.`
		: `${name} recorded a call.`;
}

export function contactFact(contact: Omit<ContactEvidence, "count">): Fact {
	return {
		id: contact.id,
		text: sentence(contact),
		on: contact.on,
		precision: "day",
		trust: "observed",
		partner: contact.partner,
	};
}

export async function readContactEvidence(
	db: Transaction<DB>,
	activityId: string,
): Promise<Evidence | Refusal> {
	const matched = sql`
		select ${activityId}::uuid as activity_id
		where exists (select from activity_about where activity_id = ${activityId} and party_id is not null)
			or exists (
				select from (
					select sender as address from email where activity_id = ${activityId}
					union all
					select address from email_recipient where activity_id = ${activityId}
				) involved
				join party_email pe using (address)
				where ${addressHasOneParty} and not exists (select from app_user where id = pe.party_id)
			)
	`;
	const {
		rows: [contact],
	} = await touches(matched).execute(db);
	if (!contact) return new Refusal(404, "not_found");
	const { kind, on, partner } = contact;
	const name = partner === "joe" ? "Joe" : "Dell";
	return {
		id: `contact:${activityId}`,
		sentence: sentence(contact),
		on,
		precision: "day",
		trust: "observed",
		partner,
		provenance: kind === "email" ? `${name}'s mailbox` : "Recorded activity",
		disagreement: null,
		corrections: [],
	};
}
