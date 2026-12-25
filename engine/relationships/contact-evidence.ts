import { type RawBuilder, sql, type Transaction } from "kysely";
import { PARTNERS, type Partner } from "../../shared/directory.ts";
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

const isPartner = (user: string) =>
	sql`${sql.ref(`${user}.is_account_partner`)} and ${sql.ref(`${user}.slug`)} = any(${PARTNERS}::text[])`;

/** A partner who wrote an email is its partner, whichever partner's mailbox kept it. */
export function touches(ids: RawBuilder<unknown>) {
	return sql<Touch & { mailbox: Partner | null }>`
		select a.id as activity_id, a.kind, ${chicagoDay(sql.ref("a.happened_at"))}::text as "on",
			a.happened_at, coalesce(mail.partner, recorder.slug) as partner, mail.mailbox,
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
			select u.slug as partner, holder.slug as mailbox, author.sent
			from email_mailbox m
			join app_user holder on holder.id = m.user_id and ${isPartner("holder")}
			join app_user u on ${isPartner("u")}
			cross join lateral (
				select coalesce(a.from_party_id = u.id, false) or exists (
					select from party_email pe
					where pe.party_id = u.id and pe.address = e.sender and ${addressHasOneParty}
				) as sent
			) author
			where m.activity_id = e.activity_id and (author.sent or u.id = holder.id)
			order by author.sent desc, exists (
				select from email_recipient r join party_email pe on pe.address = r.address
				where r.activity_id = e.activity_id and r.kind = 'to'
					and pe.party_id = u.id and ${addressHasOneParty}
			) desc, u.slug, u.id = holder.id desc
			limit 1
		) mail on true
		left join app_user recorder
			on a.kind in ('call', 'meeting')
			and recorder.id = coalesce(a.call_owner_user_id, a.calendar_review_user_id, a.changed_for_user_id,
				a.changed_by_user_id)
			and ${isPartner("recorder")}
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

const partnerNames: Record<Partner, string> = { joe: "Joe", dell: "Dell" };

function sentence({
	kind,
	direction,
	partner,
}: Pick<Touch, "kind" | "direction" | "partner">) {
	const name = partnerNames[partner];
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

/** A note is no contact, so it never counts as one. A link to it still opens its words. */
async function readNote(
	db: Transaction<DB>,
	activityId: string,
): Promise<Evidence | Refusal> {
	const {
		rows: [note],
	} = await sql<{
		sentence: string;
		on: string;
		author: string | null;
		partner: Partner | null;
	}>`
		select a.summary as sentence, ${chicagoDay(sql.ref("a.happened_at"))}::text as "on",
			author.name as author, case when ${isPartner("u")} then u.slug end as partner
		from activity a
		left join party author on author.id = coalesce(a.from_party_id, a.changed_by_user_id)
		left join app_user u on u.id = author.id
		where a.id = ${activityId} and a.kind = 'note' and a.summary is not null
			and exists (select from activity_about where activity_id = a.id and party_id is not null)
	`.execute(db);
	if (!note) return new Refusal(404, "not_found");
	const { author, ...written } = note;
	return {
		id: `contact:${activityId}`,
		...written,
		precision: "day",
		trust: "recorded",
		provenance: author ? `Note by ${author}` : "Recorded note",
		disagreement: null,
		corrections: [],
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
	if (!contact) return readNote(db, activityId);
	const { mailbox, on, partner } = contact;
	return {
		id: `contact:${activityId}`,
		sentence: sentence(contact),
		on,
		precision: "day",
		trust: "observed",
		partner,
		provenance: mailbox
			? `${partnerNames[mailbox]}'s mailbox`
			: "Recorded activity",
		disagreement: null,
		corrections: [],
	};
}
