import { type RawBuilder, sql, type Transaction } from "kysely";
import type {
	Exclusions,
	Named,
	Service,
} from "../../shared/relationships-core.ts";
import type { Candidate, Candidates } from "../../shared/relationships-team.ts";
import { contactHolds, refusedPhone } from "../contact-holds.ts";
import type { DB } from "../next-database.d.ts";

export const today = sql<string>`(now() at time zone 'America/Chicago')::date`;

export const firmsOf = (
	party: RawBuilder<unknown>,
	kind: RawBuilder<unknown>,
) =>
	sql<
		Named[]
	>`(select coalesce(jsonb_agg(jsonb_build_object('id', firm.id, 'name', firm.name)
		order by firm.name collate "C", firm.id), '[]'::jsonb)
		from party firm where firm.id = case when ${kind} = 'company' then ${party} end
			or firm.id in (select pc.company_id from party_company pc where pc.person_id = ${party}
				and daterange(pc.started_on, pc.ended_on) @> ${today}))`;

type CandidateFacts = Named & {
	firms: Named[];
	has_service: boolean;
	market_id: string | null;
	in_territory: boolean;
	reviewed: boolean;
	worked_on: string | null;
};

const practiceFit = sql`exists (
	select from vendor_vertical v where v.party_id = p.id and (
		exists (select from client_vertical c where c.party_id = subject.client_id
			and lower(btrim(c.vertical)) = lower(btrim(v.vertical)))
		or exists (select from party_specialty ps join specialty s on s.slug = ps.specialty
			where ps.person_id = subject.client_id and lower(btrim(s.label)) = lower(btrim(v.vertical)))
	))`;

const activeCoverage = sql`
	select count(*) > 0 as in_territory, count(r.party_territory_id) > 0 as reviewed
	from party_territory pt left join party_territory_review r on r.party_territory_id = pt.id
	where pt.party_id = p.id and daterange(pt.started_on, pt.ended_on) @> ${today}
		and exists (select from territory_piece piece where piece.territory_id = pt.territory_id and (
			piece.market_id = subject.market_id
			or exists (select from market_county mc where mc.market_id = subject.market_id
				and left(mc.county_fips, 2) = piece.state_fips)
		))`;

function comparableWork(service: Service) {
	return sql`
		select max(worked.on)::text as worked_on
		from (
			select (dp.created_at at time zone 'America/Chicago')::date as "on"
			from deal_party dp join deal d on d.id = dp.deal_id
			where dp.party_id = p.id and dp.role = ${service}
				and d.market_id = subject.market_id and d.id <> subject.id
				and exists (select from change c where c.table_name = 'deal_party' and c.action = 'insert'
					and c.record = jsonb_build_object('deal_id', dp.deal_id, 'party_id', dp.party_id, 'role', dp.role)
					and c.changed_by_job is distinct from 'old_system'
					and (c.new_value->>'created_at')::timestamptz = dp.created_at)
			union all
			select (dp.ended_at at time zone 'America/Chicago')::date
			from imported_deal_party dp join deal d on d.id = dp.deal_id
			where dp.party_id = p.id and dp.role = ${service}
				and d.market_id = subject.market_id and d.id <> subject.id
		) worked
		where worked.on between ${today} - interval '24 months' and ${today}`;
}

export async function readCandidateFacts(
	db: Transaction<DB>,
	{ deal_id, service }: { deal_id: string; service: Service },
) {
	// The contact hold query uses current_date for firm membership and expiry.
	const { zone } = await db
		.selectNoFrom(sql<string>`current_setting('TimeZone')`.as("zone"))
		.executeTakeFirstOrThrow();
	await sql`set local time zone 'America/Chicago'`.execute(db);
	const { rows } = await sql<CandidateFacts>`
		with subject as (
			select d.id, d.market_id, c.party_id as client_id
			from deal d left join deal_party c on c.deal_id = d.id and c.role = 'client'
			where d.id = ${deal_id}
		), holds as materialized (${contactHolds}), held as materialized (
			select party_id from holds where party_id is not null
			union
			select e.party_id from party_email e join holds h on h.address = e.address
			union
			select ph.party_id from party_phone ph where ${refusedPhone(sql.ref("ph.number"))}
		)
		select p.id, p.name, subject.market_id, ${firmsOf(sql.ref("p.id"), sql.ref("p.kind"))} as firms,
			exists (select from party_role r where r.party_id = p.id and r.role = ${service}) as has_service,
			coverage.in_territory, coverage.reviewed, work.worked_on
		from subject cross join party_role v join party p on p.id = v.party_id
		cross join lateral (${activeCoverage}) coverage
		cross join lateral (${comparableWork(service)}) work
		where v.role = 'vendor' and v.disposition is null
			and p.id is distinct from subject.client_id
			and p.id not in (select party_id from held)
			and not exists (select from client c where c.party_id = p.id and c.status = 'paused')
			and not exists (
				select from party_company pc where pc.person_id = p.id
					and daterange(pc.started_on, pc.ended_on) @> ${today}
					and pc.company_id in (select party_id from held)
			)
		order by has_service desc, coverage.in_territory desc, ${practiceFit} desc,
			work.worked_on desc nulls last, p.name collate "C", p.id
	`.execute(db);
	await sql`select set_config('TimeZone', ${zone}, true)`.execute(db);
	return rows;
}

function missingCriteria(row: CandidateFacts) {
	const missing: string[] = [];
	if (!row.has_service) missing.push("Service role unconfirmed");
	if (!row.market_id) missing.push("Market unknown");
	else if (!row.in_territory) missing.push("Territory unconfirmed");
	else if (!row.reviewed && !row.worked_on)
		missing.push("Local work or territory review needed");
	return missing;
}

export function candidatesFrom(
	rows: CandidateFacts[],
	exclusions: Exclusions,
): Candidates {
	const people = new Set(exclusions.people.map((id) => id.toLowerCase()));
	const firms = new Set(exclusions.firms.map((id) => id.toLowerCase()));
	const eligible: Candidate[] = [];
	const check_first: Candidate[] = [];
	const knownFirms = new Set<string>();
	let uncertain = 0;
	for (const row of rows) {
		if (people.has(row.id) || row.firms.some((firm) => firms.has(firm.id)))
			continue;
		const missing = missingCriteria(row);
		const candidate = {
			id: row.id,
			name: row.name,
			firms: row.firms,
			facts: [],
			missing,
		};
		if (missing.length) {
			check_first.push(candidate);
			continue;
		}
		eligible.push(candidate);
		const [firm] = row.firms;
		if (row.firms.length === 1 && firm) knownFirms.add(firm.id);
		else uncertain++;
	}
	return {
		people: eligible.length,
		known_firms: knownFirms.size,
		uncertain,
		shown: eligible.slice(0, 3),
		rest: eligible.slice(3),
		check_first,
	};
}

/** @public */
export async function readCandidates(
	db: Transaction<DB>,
	seat: { deal_id: string; service: Service },
	exclusions: Exclusions,
): Promise<Candidates> {
	return candidatesFrom(await readCandidateFacts(db, seat), exclusions);
}
