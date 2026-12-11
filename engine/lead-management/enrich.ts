import { sql, type Transaction } from "kysely";
import type { LeadRadarEnrich } from "../../shared/lead-management.ts";
import type { DB } from "../next-database.d.ts";
import { saveEmailChecks } from "./campaigns.ts";

export async function pendingEnrichment(tx: Transaction<DB>, limit: number) {
	const { rows } = await sql<{ id: string; website_url: string }>`
		select c.id, c.source_row->>'website_url' as website_url
		from candidate c
		where c.status = 'unreviewed' and c.action_channel <> 'email'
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
	}>`
		with input as (
			select distinct on (candidate_id) candidate_id, lower(email) as email,
				website_url, found_on_url, "check"
			from jsonb_to_recordset(${JSON.stringify(items)}::jsonb)
			as i(candidate_id uuid, email text, website_url text, found_on_url text, "check" jsonb)
			order by candidate_id, ("check"->>'checked_at')::timestamptz desc nulls last, email, found_on_url, website_url
		), eligible as (
			select i.*, c.action_channel from input i join candidate c on c.id = i.candidate_id
			where c.status = 'unreviewed' order by c.id for update of c
		), updated as (
			update candidate c set source_row = c.source_row || jsonb_build_object(
				'email', e.email, 'email_source', 'practice_website', 'email_found_on', e.found_on_url
			)
			from eligible e where c.id = e.candidate_id and e.action_channel <> 'email'
				and e.email is not null and e."check"->>'status' <> 'invalid'
			returning c.id, e."check" || jsonb_build_object('email', e.email) as "check"
		), signalled as (
			insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary, source_url)
			select candidate_id, 'practice-website', 'contact_enriched', current_date,
				case when u.id is not null then 'Found a practice email'
					when e."check"->>'status' = 'invalid' then 'Practice email failed verification'
					else 'No new practice email' end,
				coalesce(e.found_on_url, e.website_url)
			from eligible e left join updated u on u.id = e.candidate_id
			on conflict do nothing
		)
		select (select count(*)::int from eligible) as enriched,
			coalesce((select jsonb_agg(updated."check") from updated), '[]') as checks
	`.execute(tx);
	const result = rows[0];
	const checks = result?.checks ?? [];
	if (checks.length) await saveEmailChecks(tx, { checks });
	return {
		enriched: result?.enriched ?? 0,
		updated: checks.length,
		skipped: items.length - (result?.enriched ?? 0),
	};
}
