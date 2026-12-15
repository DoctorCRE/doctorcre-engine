import { sql, type Transaction } from "kysely";
import {
	type LeadRadarEnrich,
	NON_PRACTICE_DOMAINS,
	type PendingContactEnrichment,
} from "../../shared/lead-management.ts";
import { contactHolds, practiceContactHeld } from "../contact-holds.ts";
import type { DB } from "../next-database.d.ts";
import {
	candidateEmail,
	candidateField,
	candidateIdentity,
	clearedCandidate,
	isProspect,
	type ProspectBlock,
	prospectBlock,
	prospectPhoneFields,
} from "../prospect-eligibility.ts";
import { saveEmailChecks } from "./campaigns.ts";
import { setCandidateStatus } from "./hub.ts";

const sourceRow = sql.ref("c.source_row");
const website = candidateField(sourceRow, ["website_url"]);
const workedWebsite = sql`case when ${website} ~* '^https?://' then ${website} end`;
const partyId = sql.ref("p.id");
const recentlyChecked = sql` s.signal_kind = 'contact_enriched' and s.signal_date >= current_date - 90 `;
const candidateCooldown = sql`not exists (
	select from candidate_signal s where s.candidate_id = c.id and ${recentlyChecked}
)`;
const partyCooldown = sql`not exists (
	select from candidate_signal s join candidate linked on linked.id = s.candidate_id
	where linked.promoted_party_id = p.id and ${recentlyChecked}
)`;
const workedEligible = sql`r.role = 'lead' and r.stage <> 'archived'
	and ${isProspect(partyId)} and not ${practiceContactHeld(partyId)}
	and not exists (select from party_email e where e.party_id = p.id and e.is_primary)
	and ${partyCooldown}`;

export async function pendingEnrichment(tx: Transaction<DB>, limit: number) {
	type Candidate = PendingContactEnrichment["candidates"][number];
	type WorkedLead = PendingContactEnrichment["worked_leads"][number];
	const { rows } = await sql<{ target: Candidate | WorkedLead }>`
		with linked as materialized (
			select id, promoted_party_id, source_row, city, state from candidate where promoted_party_id is not null
		), worked as (
			select distinct on (p.id) c.id as candidate_id, p.id as party_id, p.name,
				coalesce(p.city, c.city) as city, coalesce(county.state, c.state) as state,
				coalesce((select number::text from party_phone where party_id = p.id
					order by is_primary desc, number limit 1), ${candidateField(sourceRow, prospectPhoneFields)}) as phone,
				${workedWebsite} as website_url,
				hints.email_domains
			from linked c join party p on p.id = c.promoted_party_id
			join party_role r on r.party_id = p.id
			left join census_county county on county.county_fips = p.county_fips
			cross join lateral (
				select array(select distinct domain from (
					select split_part(address::text, '@', 2) as domain from party_email where party_id = p.id
					union all select split_part(${candidateEmail(sql.ref("linked.source_row"))}, '@', 2)
					from linked where promoted_party_id = p.id
				) hints where domain ~ '^[a-z0-9.-]+[.][a-z][a-z0-9-]*$'
					and not exists (select from unnest(${NON_PRACTICE_DOMAINS}::text[]) excluded(host)
						where domain = host or domain like '%.' || host)
				order by domain) as email_domains
			) hints
			where ${workedEligible} and (${workedWebsite} is not null or cardinality(hints.email_domains) = 1)
			order by p.id, (${workedWebsite} is not null) desc, (${website} like 'https://%') desc nulls last, c.id
		)
		select jsonb_build_object('id', c.id, 'website_url', ${website}) as target, c.id as id
		from candidate c
		where c.status = 'unreviewed' and c.action_channel <> 'email' and ${clearedCandidate}
			and ${website} like 'https://%' and ${candidateCooldown}
		union all
		select to_jsonb(worked), candidate_id from worked
		order by id limit ${limit}
	`.execute(tx);
	const result: PendingContactEnrichment = { candidates: [], worked_leads: [] };
	for (const { target } of rows) {
		if ("party_id" in target) result.worked_leads.push(target);
		else result.candidates.push(target);
	}
	return result;
}

export async function enrichContacts(
	tx: Transaction<DB>,
	{ items }: LeadRadarEnrich,
) {
	const worked = items.filter((item) => "party_id" in item);
	const candidates = items.filter((item) => !("party_id" in item));
	const result = candidates.length
		? await enrichCandidates(tx, candidates)
		: undefined;
	const partyResult = worked.length
		? await enrichWorkedLeads(tx, worked)
		: undefined;
	const checks = [...(result?.checks ?? []), ...(partyResult?.checks ?? [])];
	if (checks.length) await saveEmailChecks(tx, { checks });
	for (const { id, reason } of result?.blocked ?? [])
		await setCandidateStatus(tx, { id, status: "suppressed", reason });
	const enriched = (result?.enriched ?? 0) + (partyResult?.enriched ?? 0);
	return { enriched, updated: checks.length, skipped: items.length - enriched };
}

type EnrichItem = LeadRadarEnrich["items"][number];
type SavedEnrichment = {
	enriched: number;
	checks: NonNullable<EnrichItem["check"]>[];
};

async function enrichCandidates(tx: Transaction<DB>, items: EnrichItem[]) {
	const { rows } = await sql<
		{
			blocked: { id: string; reason: ProspectBlock }[];
		} & SavedEnrichment
	>`
		with input as (
			select distinct on (candidate_id) candidate_id, lower(email) as email,
				website_url, found_on_url, "check"
			from jsonb_to_recordset(${JSON.stringify(items)}::jsonb)
			as i(candidate_id uuid, email text, website_url text, found_on_url text, "check" jsonb)
			order by candidate_id, ("check"->>'checked_at')::timestamptz desc nulls last, email, found_on_url, website_url
		), eligible as (
			select i.*, found.email as found, ${prospectBlock({
				party: sql`null`,
				...candidateIdentity(
					sql`case when found.email then c.source_row || jsonb_build_object('email', i.email) else c.source_row end`,
				),
			})} as block
			from input i join candidate c on c.id = i.candidate_id
			cross join lateral (select coalesce(c.action_channel <> 'email' and i.email is not null
				and i."check"->>'status' in ('verified', 'mx_ok'), false) as email) found
			where c.status = 'unreviewed' and ${candidateCooldown} order by c.id for update of c
		), signalled as (
			insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary, source_url)
			select candidate_id, 'practice-website', 'contact_enriched', current_date,
				case when e.found then 'Found a practice email'
					when e."check"->>'status' = 'invalid' then 'Practice email failed verification'
					else 'No new practice email' end,
				coalesce(e.found_on_url, e.website_url)
			from eligible e
			on conflict do nothing
			returning candidate_id
		), updated as (
			update candidate c set source_row = c.source_row || jsonb_build_object(
				'website_url', coalesce(${website}, e.website_url),
				'email', e.email, 'email_source', 'practice_website', 'email_found_on', e.found_on_url
			)
			from eligible e join signalled s using (candidate_id)
			where c.id = e.candidate_id and e.found
			returning e."check" || jsonb_build_object('email', e.email) as "check"
		)
		select (select count(*)::int from signalled) as enriched,
			coalesce((select jsonb_agg(updated."check") from updated), '[]') as checks,
			coalesce((select jsonb_agg(jsonb_build_object('id', candidate_id, 'reason', block))
				from eligible join signalled using (candidate_id) where block is not null), '[]') as blocked
	`.execute(tx);
	return rows[0];
}

async function enrichWorkedLeads(tx: Transaction<DB>, items: EnrichItem[]) {
	const { rows } = await sql<SavedEnrichment>`
		with input as (
			select distinct on (party_id) party_id, candidate_id, lower(email) as email,
				website_url, found_on_url, "check"
			from jsonb_to_recordset(${JSON.stringify(items)}::jsonb)
			as i(party_id uuid, candidate_id uuid, email text, website_url text, found_on_url text, "check" jsonb)
			order by party_id, ("check"->>'checked_at')::timestamptz desc nulls last, email, found_on_url, website_url, candidate_id
		), eligible as (
			select i.*, coalesce(i.found_on_url is not null and pg_input_is_valid(i.email, 'email_address')
				and i."check"->>'status' in ('verified', 'mx_ok')
				and i.email not in (select address from (${contactHolds}) h where address is not null), false) as found
			from input i join party p on p.id = i.party_id join party_role r on r.party_id = p.id
			where ${workedEligible} and (
				exists (select from candidate c where c.id = i.candidate_id and c.promoted_party_id = p.id)
				or (i.candidate_id is null and not exists (select from candidate c where c.promoted_party_id = p.id))
			) order by p.id for update of p, r
		), signalled as (
			insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary, source_url)
			select candidate_id, 'practice-website', 'contact_enriched', current_date,
				case when found then 'Found a practice email' else 'No new practice email' end,
				coalesce(found_on_url, website_url)
			from eligible where candidate_id is not null
			on conflict do nothing returning candidate_id
		), found as (
			select e.* from eligible e left join signalled s using (candidate_id)
			where e.found and (s.candidate_id is not null or e.candidate_id is null)
		), promoted as (
			update party_email a set is_primary = true from found e
			where a.party_id = e.party_id and a.address = e.email
			returning a.party_id
		), added as (
			insert into party_email (party_id, address, label, is_primary)
			select party_id, email, 'work', true from found e
			where not exists (select from promoted p where p.party_id = e.party_id)
			on conflict do nothing returning party_id
		), saved as (
			select party_id from promoted union all select party_id from added
		)
		select (select count(*)::int from signalled) +
			(select count(*)::int from found join saved using (party_id) where candidate_id is null) as enriched,
			coalesce((select jsonb_agg(e."check" || jsonb_build_object('email', e.email))
				from found e join saved using (party_id)), '[]') as checks
	`.execute(tx);
	return rows[0];
}
