import { type RawBuilder, sql, type Transaction } from "kysely";
import { PARTNERS } from "../../shared/directory.ts";
import { partyRoles } from "../../shared/relationships-core.ts";
import type { Origin } from "../../shared/relationships-origin.ts";
import type {
	RefBody,
	RefBookQuery,
	SourceKind,
} from "../../shared/relationships-ref.ts";
import { chicagoDay } from "../leads/follow-up-reads.ts";
import type { DB } from "../next-database.d.ts";
import { uniqueAddressOwner } from "../vendors/meetings-calendar.ts";
import { type Affiliated, firmsOf, today } from "./candidates.ts";
import { touches } from "./contact-evidence.ts";
import type { StripEvent } from "./ledger-strip.ts";
import type { Referral } from "./lineage.ts";
import { readOrigins } from "./origin.ts";

/** The order of the book, and the role a source with several is listed under. */
export const sourceKinds: SourceKind[] = [
	"vendor",
	"client",
	"lead",
	"contact",
];
const BUILDING = 1;

type DatedDeal = { id: string; on: string };

/** A deal entered late opened no later than its first recorded phase. */
const openedAt = sql`least(d.created_at, (
	select min(moved.happened_at) from deal_phase_change moved where moved.deal_id = d.id))`;

const referralOf =
	(days: ReadonlyMap<string, string>) =>
	({ deal, client, source }: Origin): Referral[] => {
		const on = days.get(deal.id);
		return source && client && on ? [{ source, deal, client, on }] : [];
	};

/** Every credited deal, oldest first, and how many unanswered deals each source is named on. */
export async function readCredit(db: Transaction<DB>) {
	const { rows: deals } = await sql<DatedDeal>`
		select d.id, coalesce(i.introduced_on, ${chicagoDay(openedAt)})::text as "on"
		from deal_party c join deal d on d.id = c.deal_id
		left join deal_origin o on o.deal_id = d.id
		left join introduction i on i.id = o.introduction_id
		where c.role = 'client'
		order by "on", d.name collate "C", d.id
	`.execute(db);
	const origins = await readOrigins(
		db,
		deals.map(({ id }) => id),
	);
	const toConfirm = new Map<string, number>();
	for (const { source } of origins.flatMap((origin) => origin.suggestions))
		toConfirm.set(source.id, (toConfirm.get(source.id) ?? 0) + 1);
	return {
		referrals: origins.flatMap(
			referralOf(new Map(deals.map(({ id, on }) => [id, on]))),
		),
		toConfirm,
	};
}

// Every time a name was offered. A client's own provider is not a choice from our offer.
const offered = sql`(
	select n.provider_party_id as party_id, o.deal_id, o.service, o.offered_on,
		case when a.deal_id is not null then greatest(a.answered_on, o.offered_on) end as chosen_on
	from deal_service_offer o join deal_service_offer_name n on n.offer_id = o.id
	left join deal_service_answer a on a.answer = 'wants_names'
		and (a.deal_id, a.service, a.client_party_id, a.provider_party_id)
			= (o.deal_id, o.service, o.client_party_id, n.provider_party_id)
)`;

export type Source = Affiliated &
	Omit<RefBody["source"], "counts" | keyof Affiliated> & {
		kind: SourceKind;
		offered: number;
		chosen: number;
	};

async function readSources(
	db: Transaction<DB>,
	kinds: SourceKind[],
	matching: RawBuilder<unknown>,
) {
	const { rows } = await sql<Source>`
		with held as (
			select party_id, role, owner_user_id, relationship_level
			from party_role where role = any(${partyRoles}::text[])
			union all
			select p.id, 'contact', null, null from party p
			where not exists (select from party_role r where r.party_id = p.id and r.role = any(${partyRoles}::text[]))
		), listed as (
			select distinct on (party_id) * from held where role = any(${kinds}::text[])
			order by party_id, array_position(${kinds}::text[], role)
		), seats as (
			select party_id, count(distinct (deal_id, service))::int as offered,
				(count(distinct (deal_id, service)) filter (where chosen_on is not null))::int as chosen
			from ${offered} offered group by party_id
		)
		select p.id, p.name, r.role as kind, owner.slug as owner, r.relationship_level as level,
			exists (select from party_role v where v.party_id = p.id and v.off_system) as off_system,
			${firmsOf(sql.ref("p.id"), sql.ref("p.kind"))} as firms,
			coalesce(seats.offered, 0) as offered, coalesce(seats.chosen, 0) as chosen
		from listed r join party p on p.id = r.party_id
		left join client c on c.party_id = p.id and r.role = 'client'
		left join app_user owner on owner.id = coalesce(r.owner_user_id, c.owner_user_id)
			and owner.is_account_partner and owner.slug = any(${PARTNERS}::text[])
		left join seats on seats.party_id = p.id
		where ${matching}
	`.execute(db);
	return rows;
}

const named = (q: string) => {
	const match = (column: string) =>
		sql`strpos(lower(${sql.ref(column)}), lower(${q})) > 0`;
	return sql`(${match("p.name")} or exists (
		select from party_company pc join party f on f.id = pc.company_id
		where pc.person_id = p.id and daterange(pc.started_on, pc.ended_on) @> ${today} and ${match("f.name")}
	))`;
};

/** Who has talked, met or written to us. Reaching out alone does not count. */
const answeredUs = sql`(
	select about.party_id from activity_about about join activity a on a.id = about.activity_id
	where about.party_id is not null and (a.kind = 'meeting' or (a.kind = 'call' and a.reached is not false))
	union
	select pe.party_id from party_email pe join email e on e.sender = pe.address
	where ${uniqueAddressOwner(sql.ref("pe.address"), sql.ref("pe.party_id"))}
)`;

/** Everyone credited, named on a deal, offered or introduced, and every vendor we know or have heard from. */
export const readMatchingSources = (
	db: Transaction<DB>,
	{ q, kind, owner, include_contacts }: RefBookQuery,
	credited: string[],
) =>
	readSources(
		db,
		sourceKinds.filter(
			(listed) =>
				(!kind || listed === kind) &&
				(include_contacts || listed !== "contact"),
		),
		sql`(
			p.id = any(${credited}::uuid[]) or seats.offered > 0 or r.relationship_level >= ${BUILDING}
			or (r.role = 'vendor' and p.id in ${answeredUs})
			or exists (select from party_role v where v.party_id = p.id and v.off_system)
			or exists (select from introduction i where i.vendor_id = p.id and i.confirmed and i.made_by <> 'client')
		)
		${owner ? sql`and owner.slug = ${owner}` : sql``}
		${q ? sql`and ${named(q)}` : sql``}`,
	);

export async function readSource(
	db: Transaction<DB>,
	id: string,
	kind: SourceKind,
): Promise<Source | undefined> {
	const [source] = await readSources(db, [kind], sql`p.id = ${id}`);
	return source;
}

/** The days each party was in touch with either partner, matched as `readLastContact` matches them. */
export async function readContactDays(db: Transaction<DB>, parties: string[]) {
	const { rows } = await sql<{ party_id: string; on: string; count: number }>`
		with address as materialized (
			select pe.party_id, pe.address from party_email pe where pe.party_id = any(${parties}::uuid[])
				and ${uniqueAddressOwner(sql.ref("pe.address"), sql.ref("pe.party_id"))}
		), involved as materialized (
			select party_id, activity_id from activity_about where party_id = any(${parties}::uuid[])
			union
			select address.party_id, e.activity_id from email e join address on address.address = e.sender
			union
			select address.party_id, r.activity_id from email_recipient r join address using (address)
		)
		select involved.party_id, contact."on", count(*)::int as count
		from involved join (${touches(sql`select distinct activity_id from involved`)}) contact using (activity_id)
		group by involved.party_id, contact."on"
		order by contact."on" desc, involved.party_id
	`.execute(db);
	return rows;
}

export async function readOfferEvents(
	db: Transaction<DB>,
	id: string,
): Promise<StripEvent[]> {
	const { rows } = await sql<StripEvent>`
		select 'offer' as kind, offered_on::text as "on", count(*)::int as count
		from ${offered} offered where party_id = ${id} group by offered_on
		union all
		select 'choice', chosen_on::text, count(*)::int from (
			select min(chosen_on) as chosen_on from ${offered} offered
			where party_id = ${id} and chosen_on is not null group by deal_id, service
		) choice group by chosen_on
	`.execute(db);
	return rows;
}
