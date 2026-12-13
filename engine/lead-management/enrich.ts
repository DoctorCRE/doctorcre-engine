import { sql, type Transaction } from "kysely";
import type { LeadRadarEnrich } from "../../shared/lead-management.ts";
import type { DB } from "../next-database.d.ts";
import {
	candidateIdentity,
	clearedCandidate,
	type ProspectBlock,
	prospectBlock,
} from "../prospect-eligibility.ts";
import { saveEmailChecks } from "./campaigns.ts";
import { setCandidateStatus } from "./hub.ts";

export async function pendingEnrichment(tx: Transaction<DB>, limit: number) {
	const { rows } = await sql<{ id: string; website_url: string }>`
		select c.id, c.source_row->>'website_url' as website_url
		from candidate c
		where c.status = 'unreviewed' and c.action_channel <> 'email' and ${clearedCandidate}
			and c.source_row->>'website_url' like 'https://%'
			and not exists (
				select from candidate_signal s
				where s.candidate_id = c.id and s.signal_kind = 'contact_enriched'
					and s.signal_date >= current_date - 90
			)
		order by c.id limit ${limit}
	`.execute(tx);
	return { candidates: rows };
}

export async function enrichContacts(
	tx: Transaction<DB>,
	{ items }: LeadRadarEnrich,
) {
	const { rows } = await sql<{
		enriched: number;
		checks: NonNullable<LeadRadarEnrich["items"][number]["check"]>[];
		blocked: { id: string; reason: ProspectBlock }[];
	}>`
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
				and i."check"->>'status' <> 'invalid', false) as email) found
			where c.status = 'unreviewed' order by c.id for update of c
		), updated as (
			update candidate c set source_row = c.source_row || jsonb_build_object(
				'email', e.email, 'email_source', 'practice_website', 'email_found_on', e.found_on_url
			)
			from eligible e where c.id = e.candidate_id and e.found
			returning c.id, e."check" || jsonb_build_object('email', e.email) as "check"
		), signalled as (
			insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary, source_url)
			select candidate_id, 'practice-website', 'contact_enriched', current_date,
				case when e.found then 'Found a practice email'
					when e."check"->>'status' = 'invalid' then 'Practice email failed verification'
					else 'No new practice email' end,
				coalesce(e.found_on_url, e.website_url)
			from eligible e
			on conflict do nothing
		)
		select (select count(*)::int from eligible) as enriched,
			coalesce((select jsonb_agg(updated."check") from updated), '[]') as checks,
			coalesce((select jsonb_agg(jsonb_build_object('id', candidate_id, 'reason', block))
				from eligible where block is not null), '[]') as blocked
	`.execute(tx);
	const result = rows[0];
	const checks = result?.checks ?? [];
	if (checks.length) await saveEmailChecks(tx, { checks });
	for (const { id, reason } of result?.blocked ?? [])
		await setCandidateStatus(tx, { id, status: "suppressed", reason });
	return {
		enriched: result?.enriched ?? 0,
		updated: checks.length,
		skipped: items.length - (result?.enriched ?? 0),
	};
}
