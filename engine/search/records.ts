import {
	type Expression,
	type RawBuilder,
	sql,
	type Transaction,
} from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import {
	SEARCH_RECORDS_VERSION,
	type SearchEmail,
	type SearchRecords,
	type SearchRecordsResponse,
} from "../../shared/search.ts";
import { isoMillis } from "../answer.ts";
import { notEndedPhase } from "../deals/shared.ts";
import type { DB } from "../next-database.d.ts";
import { matchingDealFiles } from "./next-find.ts";

// Keep the domain labels in step with the email_address constraint.
const emailDomain =
	/^@?((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]*[a-z])$/;
const emailAddress = /^[^\s@]+@[^\s@]+$/;
const phoneQuery = /^[0-9+\-().\s]+$/;

function phoneSearchPattern(query: string): string | null {
	if (!phoneQuery.test(query)) return null;
	const digits = query.replace(/[^0-9]/g, "");
	return digits.length >= 4 && digits.length <= 15 ? `%${digits}%` : null;
}

type SearchMatchTerms = {
	input: string;
	query: string;
	lower: string;
	pattern: string;
	byEmail: boolean;
	bareDomain: boolean;
	addressMatch: RawBuilder<unknown>;
	exactName: RawBuilder<unknown>;
	exactRef: boolean;
};

function partyMatchSql(terms: SearchMatchTerms) {
	if (terms.exactRef) return sql`p.id::text = ${terms.input}`;
	if (terms.byEmail) {
		return sql`p.id in (select party_id from party_email where ${terms.addressMatch})
			or (${terms.bareDomain} and ${terms.exactName})`;
	}
	const phonePattern = phoneSearchPattern(terms.query);
	const phoneClause = phonePattern
		? sql` or p.id in (
				select party_id from party_phone
				where regexp_replace(number, '[^0-9]', '', 'g') like ${phonePattern}
			)`
		: sql``;
	return sql`p.id::text = ${terms.lower} or p.id in (
		select party_id from outside_id
		where source in ('old_system', 'old_system_ref', 'old_system_lead') and lower(value) = ${terms.lower}
	) or p.name ilike ${terms.pattern} or p.name operator(public.%) ${terms.query}${phoneClause}`;
}

function dealMatchSql(terms: SearchMatchTerms) {
	if (terms.exactRef) return sql`d.id::text = ${terms.input}`;
	return sql`(${terms.bareDomain} and lower(d.name) = ${terms.lower})
		or (${Boolean(terms.query) && !terms.byEmail} and (
			d.name ilike ${terms.pattern}
			or d.id::text = ${terms.lower}
			or d.id in (select deal_id from outside_id where source = 'old_system' and value = ${terms.lower})
			or exists (
				select from deal_property dp
				join property prop on prop.id = dp.property_id
				where dp.deal_id = d.id
					and (prop.address ilike ${terms.pattern} or prop.name ilike ${terms.pattern})
			)
		))`;
}

const matchingEmails = (pattern: string) => sql<SearchEmail[]>`coalesce((
	select jsonb_agg(to_jsonb(result) - 'happened_at' order by result.happened_at desc, result.id desc)
	from (
		select
			e.activity_id as id,
			e.subject,
			${isoMillis(sql.ref("a.happened_at"))} as received_at,
			linked_deal.id as deal_id,
			linked_deal.name as deal_name,
			a.happened_at
		from email e
		join activity a on a.id = e.activity_id
		join lateral (
			select d.id, d.name
			from activity_about ab
			join deal d on d.id = ab.deal_id
			where ab.activity_id = e.activity_id and ab.deal_id is not null
			order by ab.created_at desc, d.id
			limit 1
		) linked_deal on true
		where btrim(e.subject) <> ''
			and e.subject ilike ${pattern}
		order by a.happened_at desc, e.activity_id desc
		limit 15
	) result
), '[]'::jsonb)`;

export const searchableLead = sql<boolean>`r.role = 'lead'
	and r.stage not in ('active_deal', 'closed_won') and r.lead_client_id is null
	and not exists (select from client where party_id = r.party_id)
	and not exists (select from deal_party where party_id = r.party_id and role in ('client', 'client_contact'))`;

const currentCompanyLink = sql`(pc.started_on is null or pc.started_on <= current_date)
	and (pc.ended_on is null or pc.ended_on > current_date)`;

export const partySearchDealIds = (id: string | RawBuilder<unknown>) => sql`
	select deal_id from deal_party where party_id = ${id}
	union all
	select dp.deal_id from party_company pc
	join deal_party dp on dp.party_id = pc.company_id and dp.role = 'client'
	where pc.person_id = ${id} and ${currentCompanyLink}`;

const partyCompanies = sql`, coalesce((
	select jsonb_agg(jsonb_build_object('id', company.id, 'name', company.name)
		order by lower(company.name), company.id)
	from party company
	where btrim(company.name) <> '' and company.id in (
		select pc.company_id from party_company pc
		where pc.person_id = p.id and ${currentCompanyLink}
	)
), '[]') as companies`;

export function searchRecordsQuery(
	db: Transaction<DB>,
	input: string,
	connector?: { limit: number; exactRef?: boolean },
) {
	const query = input.trim();
	const lower = query.toLowerCase();
	const domain = emailDomain.exec(lower)?.[1];
	const address = emailAddress.test(query) ? lower : null;
	const addressMatch = domain
		? sql`split_part(address, '@', 2) = ${domain}`
		: sql`address = ${address}`;
	const byEmail = Boolean(domain || address);
	const bareDomain = Boolean(domain && !query.startsWith("@"));
	const exactName = sql`lower(p.name) = ${lower}`;
	const pattern = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
	const files: Expression<SearchRecords["files"]> =
		query && !connector
			? jsonArrayFrom(matchingDealFiles(db, pattern))
			: sql<SearchRecords["files"]>`'[]'::jsonb`;
	const emails: Expression<SearchEmail[]> =
		query && !connector
			? matchingEmails(pattern)
			: sql<SearchEmail[]>`'[]'::jsonb`;
	const terms: SearchMatchTerms = {
		input,
		query,
		lower,
		pattern,
		byEmail,
		bareDomain,
		addressMatch,
		exactName,
		exactRef: Boolean(connector?.exactRef),
	};
	const partyMatch = partyMatchSql(terms);
	const similarity = byEmail
		? sql`0`
		: sql`public.similarity(p.name, ${query})`;
	const dealMatch = dealMatchSql(terms);
	const dealRefs = connector
		? sql``
		: sql`, deal_refs as materialized (
			select deal_id, min(value) as ref from outside_id
			where deal_id is not null
				and value !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
			group by deal_id
		)`;
	const dealRefJson = (id: Expression<string>) =>
		connector
			? sql``
			: sql` || coalesce((
				select jsonb_build_object('ref', ref) from deal_refs where deal_id = ${id}
			), '{}'::jsonb)`;

	return sql<SearchRecords>`
		with matched_parties as materialized (
			select p.id, p.kind, p.name, p.city, ${exactName} as exact_name, ${similarity} as score
			from party p
			where btrim(p.name) <> '' and ${Boolean(query)} and (${partyMatch})
			order by exact_name desc, score desc, lower(p.name), p.id limit ${connector?.limit ?? 15}
		),
		candidate_deals as materialized (
			select d.id, d.name, d.owner_user_id
			from deal d
			where ${dealMatch}
		),
		matched_deals as materialized (
			select d.id, d.name, state.phase, owner.slug as owner,
				(lower(d.name) = ${lower}) as exact_name,
				case
					when state.cohort = 'open' and ${notEndedPhase(sql`state.phase`)} and not state.parked then 2
					when state.cohort = 'open' and ${notEndedPhase(sql`state.phase`)} then 1
					else 0
				end as open_rank,
				(select max(a.happened_at)
					from activity_about ab join activity a on a.id = ab.activity_id
					where ab.deal_id = d.id) as last_activity_at
			from candidate_deals d
			join app_user owner on owner.id = d.owner_user_id
			join deal_state state on state.deal_id = d.id
			order by exact_name desc, open_rank desc, last_activity_at desc nulls last, lower(d.name), d.id
			limit ${connector?.limit ?? 15}
		) ${dealRefs}
		select coalesce((
			select jsonb_agg(to_jsonb(result) - '{exact_name,score}'::text[]
				order by result.exact_name desc, result.score desc, lower(result.name), result.id) from (
				select p.*, array(
					select r.role from party_role r where r.party_id = p.id
						and (r.role = 'vendor' or ${searchableLead} or
							(r.role = 'client' and exists (select from client where party_id = p.id)))
					order by r.role
				) as roles, (
					select coalesce((
						select min(value) from outside_id where party_id = p.id and source = 'old_system_lead'
					), p.id::text)
					from party_role r where r.party_id = p.id and ${searchableLead}
				) as lead_id, coalesce((
					select jsonb_agg(to_jsonb(link) ${dealRefJson(sql.ref("link.id"))}
						order by lower(link.name), link.id) from (
						select d.id, d.name
						from deal d where d.id in (${partySearchDealIds(sql`p.id`)})
						order by lower(d.name), d.id limit ${connector?.limit ?? 20}
					) link
				), '[]') as deals${connector ? sql`` : partyCompanies}
				from matched_parties p
			) result
		), '[]') as parties, coalesce((
			select jsonb_agg((to_jsonb(result) - '{exact_name,open_rank,last_activity_at}'::text[]) ${dealRefJson(sql.ref("result.id"))}
				order by result.exact_name desc, result.open_rank desc, result.last_activity_at desc nulls last, lower(result.name), result.id)
			from matched_deals result
		), '[]') as deals, ${files} as files, ${emails} as emails
	`;
}

export async function readSearchRecords(db: Transaction<DB>, query: string) {
	const {
		rows: [result],
	} = await searchRecordsQuery(db, query).execute(db);
	if (!result) throw new Error("Search records query returned no row");
	return {
		schema_version: SEARCH_RECORDS_VERSION,
		parties: result.parties,
		deals: result.deals,
		files: result.files,
		emails: result.emails ?? [],
	} satisfies SearchRecordsResponse;
}
