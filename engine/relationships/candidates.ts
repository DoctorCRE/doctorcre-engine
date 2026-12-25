import { type RawBuilder, sql, type Transaction } from "kysely";
import type { Exclusions, Named } from "../../shared/relationships-core.ts";
import type { FirmSummary } from "../../shared/relationships-intro.ts";
import type { Candidate, Candidates } from "../../shared/relationships-team.ts";
import { contactHolds, refusedPhone } from "../contact-holds.ts";
import type { DB } from "../next-database.d.ts";
import type { SeatKey } from "./team-seats.ts";

export const today = sql<string>`(now() at time zone 'America/Chicago')::date`;

export const firmsOf = (
	party: RawBuilder<unknown>,
	kind: RawBuilder<unknown>,
) =>
	sql<
		Named[]
	>`(select coalesce(jsonb_agg(jsonb_build_object('id', firm.id, 'name', firm.name)
		order by firm.name collate "C", firm.id), '[]'::jsonb)
		from party firm join (
			select ${party} as id where ${kind} = 'company'
			union
			select pc.company_id from party_company pc where pc.person_id = ${party}
				and daterange(pc.started_on, pc.ended_on) @> ${today}
		) current_firm on current_firm.id = firm.id)`;

export type Affiliated = Named & { firms: Named[] };

type CandidateFacts = Affiliated & {
	has_service: boolean;
	market_id: string | null;
	imported_place: string | null;
	in_territory: boolean;
	reviewed: boolean;
	worked_on: string | null;
};

/** Unedited imported place for a deal with no canonical market, ignoring source placeholders. */
export const importedPlaceSql = sql<string | null>`
	case when d.market_id is null
		and imported.deal_id is not null
		and nullif(btrim(imported.city), '') is not null
		and lower(btrim(imported.city)) not in ('market unspecified', 'market unspecified in source')
		and not exists (
			select from change ch where ch.table_name = 'deal'
				and ch.record = jsonb_build_object('id', d.id)
				and ch.action = 'update' and ch.new_value ? 'market_id'
		)
	then btrim(imported.city) end`;

const activeCoverage = sql`
	select count(*) > 0 as in_territory, count(r.party_territory_id) > 0 as reviewed
	from party_territory pt left join party_territory_review r on r.party_territory_id = pt.id
	where pt.party_id = p.id and daterange(pt.started_on, pt.ended_on) @> ${today}
		and exists (select from territory_piece piece where piece.territory_id = pt.territory_id and (
			piece.market_id = subject.market_id
			or exists (select from market_county mc where mc.market_id = subject.market_id
				and left(mc.county_fips, 2) = piece.state_fips)
		))`;

const comparableWork = sql`
		select subject.id as deal_id, subject.service, worked.party_id, max(worked.on)::text as worked_on
		from subject join (
			select dp.deal_id, dp.party_id, dp.role, d.market_id,
				(dp.created_at at time zone 'America/Chicago')::date as "on"
			from deal_party dp join deal d on d.id = dp.deal_id
			where exists (select from change c where c.table_name = 'deal_party' and c.action = 'insert'
					and c.record = jsonb_build_object('deal_id', dp.deal_id, 'party_id', dp.party_id, 'role', dp.role)
					and c.changed_by_job is distinct from 'old_system'
					and (c.new_value->>'created_at')::timestamptz = dp.created_at)
			union all
			select dp.deal_id, dp.party_id, dp.role, d.market_id,
				(dp.ended_at at time zone 'America/Chicago')::date
			from imported_deal_party dp join deal d on d.id = dp.deal_id
		) worked on worked.market_id = subject.market_id and worked.role = subject.service
			and worked.deal_id <> subject.id
		where worked.on between ${today} - interval '24 months' and ${today}
		group by subject.id, subject.service, worked.party_id`;

/** The contact hold query uses current_date for firm membership and expiry. */
export async function onCentralDay<T>(
	db: Transaction<DB>,
	read: () => Promise<T>,
): Promise<T> {
	const { zone } = await db
		.selectNoFrom(sql<string>`current_setting('TimeZone')`.as("zone"))
		.executeTakeFirstOrThrow();
	await sql`set local time zone 'America/Chicago'`.execute(db);
	const answer = await read();
	await sql`select set_config('TimeZone', ${zone}, true)`.execute(db);
	return answer;
}

/** The `with` tables behind `held`, the parties `isHeld` and `mayBeNamed` look in. */
export const heldTables = sql`holds as materialized (${contactHolds}), held as materialized (
	select party_id from holds where party_id is not null
	union
	select e.party_id from party_email e join holds h on h.address = e.address
	union
	select ph.party_id from party_phone ph where ${refusedPhone(sql.ref("ph.number"))}
)`;

/** A hold on a party or on any firm they belong to today. */
export const isHeld = (party: RawBuilder<unknown>) => sql<boolean>`(
	${party} in (select party_id from held) or exists (
		select from party_company pc where pc.person_id = ${party}
			and daterange(pc.started_on, pc.ended_on) @> ${today}
			and pc.company_id in (select party_id from held)
	))`;

/** Whether we may name or ask this party for anyone, whatever role brought them up. */
export const mayBeNamed = (party: RawBuilder<unknown>) => sql<boolean>`(
	not ${isHeld(party)}
	and not exists (select from client c where c.party_id = ${party} and c.status = 'paused')
	and not exists (select from party_role v where v.party_id = ${party} and v.disposition is not null))`;

/** The one of these two who keeps us from asking the connector about the target. */
export async function readHeldParty(
	db: Transaction<DB>,
	connector: string,
	target: string,
): Promise<string | null> {
	const connectorId = sql`${connector}::uuid`;
	const targetId = sql`${target}::uuid`;
	const query = sql<{ held_party_id: string | null }>`
		with ${heldTables}
		select case when not ${mayBeNamed(connectorId)} then ${connectorId}
			when ${isHeld(targetId)} then ${targetId} end as held_party_id`;
	const { rows } = await onCentralDay(db, () => query.execute(db));
	return rows[0]?.held_party_id ?? null;
}

export async function readCandidateFacts(db: Transaction<DB>, seat: SeatKey) {
	return readCandidateFactsForSeats(db, [seat]);
}

export async function readCandidateFactsForSeats(
	db: Transaction<DB>,
	seats: readonly SeatKey[],
) {
	if (!seats.length) return [];
	const query = sql<CandidateFacts & SeatKey>`
		with subject as (
			select d.id, s.service, d.market_id, c.party_id as client_id, ${importedPlaceSql} as imported_place
			from jsonb_to_recordset(${JSON.stringify(seats)}::jsonb) as s(deal_id uuid, service text)
			join deal d on d.id = s.deal_id
			left join deal_party c on c.deal_id = d.id and c.role = 'client'
			left join imported_deal_board imported on imported.deal_id = d.id
		), ${heldTables}, providers as materialized (
			select p.id, p.name, ${firmsOf(sql.ref("p.id"), sql.ref("p.kind"))} as firms
			from party_role v join party p on p.id = v.party_id
			where v.role = 'vendor' and ${mayBeNamed(sql.ref("p.id"))}
		), fits as (
			select distinct subject.client_id, v.party_id
			from subject join (
				select party_id, lower(btrim(vertical)) as vertical from client_vertical
				union all
				select ps.person_id, lower(btrim(s.label))
				from party_specialty ps join specialty s on s.slug = ps.specialty
			) practice on practice.party_id = subject.client_id
			join vendor_vertical v on lower(btrim(v.vertical)) = practice.vertical
		), work as (${comparableWork})
		select subject.id as deal_id, subject.service, p.id, p.name, p.firms,
			subject.market_id, subject.imported_place, r.party_id is not null as has_service,
			coverage.in_territory, coverage.reviewed, work.worked_on
		from subject cross join providers p
		left join party_role r on r.party_id = p.id and r.role = subject.service
		left join fits on fits.client_id = subject.client_id and fits.party_id = p.id
		left join work on (work.deal_id, work.service, work.party_id) = (subject.id, subject.service, p.id)
		cross join lateral (${activeCoverage}) coverage
		where p.id is distinct from subject.client_id
		order by subject.id, subject.service, has_service desc, coverage.in_territory desc, (fits.party_id is not null) desc,
			work.worked_on desc nulls last, p.name collate "C", p.id
	`;
	return (await onCentralDay(db, () => query.execute(db))).rows;
}

function missingCriteria(row: CandidateFacts) {
	const missing: string[] = [];
	if (!row.has_service) missing.push("Service role unconfirmed");
	if (!row.market_id)
		missing.push(
			row.imported_place
				? `Outside our markets (${row.imported_place})`
				: "Market unknown",
		);
	else if (!row.in_territory) missing.push("Territory unconfirmed");
	else if (!row.reviewed && !row.worked_on)
		missing.push("Local work or territory review needed");
	return missing;
}

/** An excluded firm leaves out everyone who belongs to it today, whatever else they belong to. */
export function notExcluded(exclusions: Exclusions) {
	const people = new Set(exclusions.people.map((id) => id.toLowerCase()));
	const firms = new Set(exclusions.firms.map((id) => id.toLowerCase()));
	return (row: Affiliated) =>
		!people.has(row.id) && !row.firms.some((firm) => firms.has(firm.id));
}

export function firmSummary(rows: readonly Affiliated[]): FirmSummary {
	const known = new Set<string>();
	let uncertain = 0;
	for (const { firms } of rows) {
		const [firm] = firms;
		if (firms.length === 1 && firm) known.add(firm.id);
		else uncertain++;
	}
	return { people: rows.length, known_firms: known.size, uncertain };
}

export function candidatesFrom(
	rows: CandidateFacts[],
	exclusions: Exclusions,
): Candidates {
	const eligible: Candidate[] = [];
	const check_first: Candidate[] = [];
	for (const row of rows.filter(notExcluded(exclusions))) {
		const missing = missingCriteria(row);
		(missing.length ? check_first : eligible).push({
			id: row.id,
			name: row.name,
			firms: row.firms,
			facts: [],
			missing,
		});
	}
	return {
		...firmSummary(eligible),
		shown: eligible.slice(0, 3),
		rest: eligible.slice(3),
		check_first,
	};
}

/** @public */
export async function readCandidates(
	db: Transaction<DB>,
	seat: SeatKey,
	exclusions: Exclusions,
): Promise<Candidates> {
	return candidatesFrom(await readCandidateFacts(db, seat), exclusions);
}
