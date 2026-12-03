import { type Expression, sql, type Transaction } from "kysely";
import type { LegacyFind } from "../../shared/search.ts";
import { selectNextDeals } from "../deals/next-board.ts";
import type { DB } from "../next-database.d.ts";

type Kind = "client" | "lead" | "vendor" | "party";
type Contact = {
	id: string;
	name: string;
	kind: Kind;
	ref: string;
};
type RankedContact = Contact & {
	city: string | null;
	specialty: string | null;
	org_name: string | null;
	displayed_role: boolean;
};

const rolePrefix = sql<string>`case r.role when 'client' then 'C-%'
	when 'lead' then 'L-%' when 'vendor' then '[VT]-%' else 'P-%' end`;
const copiedContactRef = (id: Expression<string>, prefix: Expression<string>) =>
	sql<string | null>`(select min(o.value) from outside_id o
		where o.party_id = ${id} and o.source = 'old_system_ref'
		and o.value similar to ${prefix} having count(*) = 1)`;
const contactRef = (id: Expression<string>, prefix: Expression<string>) =>
	sql<string>`coalesce(${copiedContactRef(id, prefix)}, ${id}::text)`;

const named = (name: Expression<string>, query: string) =>
	sql<boolean>`${name} ilike ${`%${query}%`}`;

const contactOrder = sql`exact_ref desc, relevance desc, lower(name), ref, kind`;

function contactMatches(query: string, fuzzy: boolean) {
	const fuzzyName = fuzzy ? sql`or p.name operator(public.%) ${query}` : sql``;
	const relevance = fuzzy
		? sql`public.similarity(p.name, ${query})`
		: sql`lower(p.name) = lower(${query})`;
	return sql`
		select p.id, p.name, p.city, coalesce(r.role, 'party') as kind, refs.ref,
			refs.exact_ref, ${relevance} as relevance
		from party p left join party_role r on r.party_id = p.id and r.role in ('client', 'lead', 'vendor')
		cross join lateral (select ${contactRef(sql.ref("p.id"), rolePrefix)} as ref,
			(p.id::text = lower(${query}) or exists (
				select from outside_id o where o.party_id = p.id and lower(o.value) = lower(${query})
				and (o.source = 'old_system' or (o.source = 'old_system_ref' and o.value similar to ${rolePrefix}))
			)) as exact_ref) refs
		where refs.exact_ref or ${named(sql.ref("p.name"), query)} ${fuzzyName} or exists (
			select from party_email e where e.party_id = p.id and e.address = lower(btrim(${query})))`;
}

export async function matchingContacts(db: Transaction<DB>, query: string) {
	return (
		await sql<Contact & { exact_ref: boolean }>`
			select id, name, kind, ref, exact_ref
			from (${contactMatches(query, false)}) matches order by ${contactOrder}
		`.execute(db)
	).rows;
}

const findContacts = (db: Transaction<DB>, query: string) =>
	sql<RankedContact>`
		with ranked as materialized (
			select *, row_number() over (order by ${contactOrder}) as rank
			from (${contactMatches(query, true)}) matches
		), displayed_roles as (
			select rank from ranked where kind <> 'party' order by rank limit 10
		), displayed_names as (
			select name from ranked where kind = 'party'
			group by name order by min(rank) limit 5
		)
		select p.id, p.name, p.kind, p.ref, p.city,
			r.rank is not null as displayed_role,
			case when r.rank is not null then (
				select string_agg(s.label, ', ' order by s.label, s.slug)
				from party_specialty ps join specialty s on s.slug = ps.specialty
				where ps.person_id = p.id) end as specialty,
			case when r.rank is not null then (
				select company.name from party_company pc join party company on company.id = pc.company_id
				where pc.person_id = p.id and (pc.started_on is null or pc.started_on <= current_date)
					and (pc.ended_on is null or pc.ended_on > current_date)
				order by pc.started_on desc nulls last, company.id limit 1) end as org_name
		from ranked p left join displayed_roles r using (rank)
		where r.rank is not null or p.name in (select name from displayed_names)
		order by p.rank
	`.execute(db);

const dealRefMatch = (
	query: string,
) => sql<boolean>`d.id::text = lower(${query}) or exists (
	select from outside_id where source = 'old_system' and deal_id = d.id and value = lower(${query}))`;

const matchingDeals = (db: Transaction<DB>, query: string) =>
	db
		.selectFrom("deal as d")
		.where((eb) =>
			eb.or([named(eb.ref("d.name"), query), dealRefMatch(query)]),
		);

export const matchingDealSubjects = (db: Transaction<DB>, query: string) =>
	matchingDeals(db, query)
		.select([
			"d.id",
			"d.name",
			sql.lit("deal").as("kind"),
			dealRefMatch(query).as("exact_ref"),
			sql<string>`coalesce((select min(value) from outside_id
			where source = 'old_system' and deal_id = d.id), d.id::text)`.as("ref"),
		])
		.orderBy("exact_ref", "desc")
		.orderBy(sql`lower(d.name)`)
		.orderBy("d.id")
		.execute();

export const matchingDealFiles = (db: Transaction<DB>, pattern: string) =>
	db
		.selectFrom("document as doc")
		.innerJoin("deal as d", "d.id", "doc.deal_id")
		.select(["doc.id", "doc.name", "d.id as deal_id", "d.name as deal_name"])
		.where("doc.name", "ilike", pattern)
		.orderBy(sql`lower(doc.name)`)
		.orderBy("doc.id")
		.limit(15);

const searchDeals = (db: Transaction<DB>, withDealLinks: boolean) =>
	db
		.selectFrom(selectNextDeals(db).as("deals"))
		.select([
			"name",
			"phase",
			"owner",
			"invoiced_on",
			"closed_on",
			"outcome",
			contactRef(sql.ref("client_id"), sql.lit("C-%")).as("client_ref"),
			sql<string>`case workspace_kind when 'national_account' then 'national' else 'territory' end`.as(
				"lane",
			),
		])
		.$if(withDealLinks, (query) =>
			query
				.leftJoin(
					db
						.selectFrom("outside_id")
						.select(({ fn }) => ["deal_id", fn.min("value").as("ref")])
						.where("deal_id", "is not", null)
						.where(
							sql<boolean>`value !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'`,
						)
						.groupBy("deal_id")
						.as("deal_refs"),
					"deal_refs.deal_id",
					"deals.id",
				)
				.select(["deals.id", "deal_refs.ref"]),
		);

const connectionEndpoint = (id: Expression<string>) =>
	sql`select p.name, coalesce(copied.ref, p.id::text) as ref
		from party p left join party_role r on r.party_id = p.id and r.role in ('client', 'lead', 'vendor')
		cross join lateral (select ${copiedContactRef(sql.ref("p.id"), rolePrefix)} as ref) copied
		where p.id = ${id}
		order by copied.ref is null, r.role limit 1`;

const connections = (db: Transaction<DB>, ids: string[]) =>
	sql<
		LegacyFind["connections"][number]
	>`select f.ref as from_ref, f.name as from_name, l.kind,
		t.ref as to_ref, t.name as to_name, l.note
		from party_link l
		cross join lateral (${connectionEndpoint(sql.ref("l.party_id"))}) f
		cross join lateral (${connectionEndpoint(sql.ref("l.other_party_id"))}) t
		where l.party_id = any(${ids}::uuid[]) or l.other_party_id = any(${ids}::uuid[])
		order by l.created_at desc, l.id limit 12`.execute(db);

const leadClientLinks = (db: Transaction<DB>, ids: string[]) =>
	sql<LegacyFind["lead_client_links"][number] & { client_id: string }>`
		with pairs (lead_id, client_id) as (
			select r.party_id, c.party_id
			from party_role r join client c on c.party_id = r.party_id
			where r.role = 'lead' and r.party_id = any(${ids}::uuid[])
			union
			select pc.person_id, pc.company_id
			from party_company pc
			join party_role r on r.party_id = pc.person_id and r.role = 'lead'
			join client c on c.party_id = pc.company_id
			where (pc.person_id = any(${ids}::uuid[]) or pc.company_id = any(${ids}::uuid[]))
				and (pc.started_on is null or pc.started_on <= current_date)
				and (pc.ended_on is null or pc.ended_on > current_date)
		)
		select lead.name as lead_name, client.name as client_name,
			${contactRef(sql.ref("lead.id"), sql.lit("L-%"))} as lead_ref,
			${contactRef(sql.ref("client.id"), sql.lit("C-%"))} as client_ref,
			case when lead.id = client.id then 'same_party' else 'same_org' end as link_basis,
			false as either_merged, client.id as client_id
		from pairs
		join party lead on lead.id = pairs.lead_id
		join party client on client.id = pairs.client_id
		order by link_basis desc, lead_ref, client_ref limit 20`.execute(db);

export async function readNextFind(
	db: Transaction<DB>,
	query: string,
	withDealLinks = false,
) {
	const { rows: contacts } = await findContacts(db, query);
	const names = [
		...new Set(contacts.filter((p) => p.kind === "party").map((p) => p.name)),
	];
	const organizations = names.map((name) => {
		const group = contacts.filter((p) => p.name === name);
		const refs = group.filter((p) => p.kind === "party").map((p) => p.ref);
		const role_refs = group.filter((p) => p.kind !== "party").map((p) => p.ref);
		return {
			name,
			refs,
			live_rows: refs.length,
			role_refs,
			live_as_role: role_refs.length,
			retired_aliases: 0,
			retired_refs: [],
			retired_refs_truncated: false,
			all_retired: false,
		};
	});
	const ids = [...new Set(contacts.map((p) => p.id))];
	const dealRows = searchDeals(db, withDealLinks);
	const deals = dealRows
		.where("deals.id", "in", matchingDeals(db, query).select("d.id"))
		.orderBy("name")
		.orderBy("deals.id")
		.limit(5);
	const [matchedDeals, links, related] = await Promise.all([
		deals.execute(),
		ids.length ? leadClientLinks(db, ids).then(({ rows }) => rows) : [],
		ids.length ? connections(db, ids).then(({ rows }) => rows) : [],
	]);
	const clients = [...new Set(links.map((link) => link.client_id))];
	return {
		parties: contacts
			.filter((p) => p.displayed_role)
			.map(({ id: _id, displayed_role: _displayed, ...p }) => ({
				...p,
				merged: false,
			})),
		deals: matchedDeals,
		connections: related,
		organizations,
		lead_client_links: links.map(({ client_id: _id, ...link }) => link),
		deals_via_link:
			ids.length === 0
				? []
				: await dealRows
						.where((eb) =>
							eb.or([
								sql<boolean>`client_id = any(${clients}::uuid[])`,
								eb(
									"deals.id",
									"in",
									db
										.selectFrom("deal_party")
										.select("deal_id")
										.where("role", "=", "client_contact")
										.where("party_id", "in", ids),
								),
							]),
						)
						.where(
							"deals.id",
							"not in",
							matchingDeals(db, query).select("d.id"),
						)
						.orderBy("client_ref")
						.orderBy("name")
						.orderBy("deals.id")
						.limit(20)
						.execute(),
		note: "Search shows current records.",
	} satisfies LegacyFind;
}
