import { sql, type Transaction } from "kysely";
import type { SourceHealth, SourceReading } from "../shared/source-health.ts";
import { isoMillis } from "./answer.ts";
import { leadRadarSourceStatus } from "./lead-management/ingest.ts";
import type { DB } from "./next-database.d.ts";

type Stamp = string | null;
export type DocHealth = { last_seen_at: Stamp; online: boolean };
const hour = 3_600_000;

export function freshness(
	checked: number,
	last: Stamp,
	window: number,
	quiet: SourceReading["status"] = "behind",
	oldest: Stamp = null,
): SourceReading {
	const age = last ? checked - Date.parse(last) : -1;
	return {
		status: oldest
			? "behind"
			: age < 0
				? "unknown"
				: age <= window
					? "current"
					: quiet,
		last_success_at: last,
		oldest_unresolved_at: oldest,
	};
}

export type MailHeartbeat = {
	last_ok_at: Stamp;
	last_outcome: "ok" | "failed";
	expected_interval_minutes: number | null;
};

// A quiet mailbox is only provably current once the collector reports its checks.
export function mailFreshness(
	checked: number,
	saved: Stamp,
	beat: MailHeartbeat | null,
): SourceReading {
	if (!beat) return freshness(checked, saved, 24 * hour, "unknown");
	const minutes = Math.max(30, (beat.expected_interval_minutes ?? 10) * 1.5);
	const reading = freshness(checked, beat.last_ok_at, minutes * 60_000);
	return beat.last_outcome === "failed"
		? { ...reading, status: "behind" }
		: reading;
}

// Daily lead radar jobs run Mon-Sat at 07:00 Central, so a Saturday run covers through Monday.
export const leadRadarDueAt = sql`
	case cadence
		when 'daily' then (last_ok_at at time zone 'America/Chicago'
			+ case when extract(isodow from last_ok_at at time zone 'America/Chicago') = 6
				then interval '2 days' else interval '1 day' end) at time zone 'America/Chicago'
		when 'weekly' then last_ok_at + interval '7 days'
		when 'quarterly' then last_ok_at + interval '3 months'
	end
`;

const radar = (at: ReturnType<typeof sql>) => sql`
	with feeds as (
		select 'lead' as radar, last_ok_at, ${leadRadarSourceStatus} as last_status,
			${leadRadarDueAt} as due_at
		from lead_radar_source source where enabled and cadence <> 'manual'
		union all
		select 'territory', last_ok_at, last_status, last_ok_at + interval '7 days'
		from territory_radar_source where enabled
	)
	select radar, case
		when bool_or(last_status in ('failed', 'returned_nothing') or due_at < ${at}) then 'behind'
		when bool_or(last_ok_at is null or last_ok_at > ${at} or last_status is distinct from 'ok') then 'unknown'
		else 'current' end as status,
		${isoMillis(sql`max(last_ok_at)`)} as last_success_at,
		${isoMillis(sql`min(due_at) filter (where due_at < ${at})`)} as oldest_unresolved_at,
		array_remove(array[
			case when bool_or(last_status = 'failed') then 'failed' end,
			case when bool_or(last_status = 'returned_nothing') then 'returned_nothing' end
		], null) as outcomes
	from feeds group by radar limit 2
`;

export async function readSourceHealth(
	db: Transaction<DB>,
	outlook: {
		id: string;
		mail: Stamp;
		mail_heartbeat: MailHeartbeat | null;
		calendar: Stamp;
	},
	doc: DocHealth,
	includeLeadOutcomes: boolean,
	at?: Date,
): Promise<SourceHealth> {
	const clock = at ? sql`${at.toISOString()}::timestamptz` : sql`now()`;
	const {
		rows: [signals],
	} = await sql<{
		nightly: Stamp;
		calls: Stamp;
		published: Stamp;
		unpublished: Stamp;
		extracted: Stamp;
		unread: Stamp;
		radars: { lead?: SourceReading; territory?: SourceReading } | null;
		lead_outcomes: SourceReading["outcomes"] | null;
	}>`
		with pdf as (
			select d.created_at, max(e.extracted_at) filter (where e.status = 'produced') as extracted
			from document d left join document_extraction e on e.document_id = d.id
			where d.deal_id is not null and d.content_type = 'application/pdf' and d.bytes > 0
				and not exists (select from document newer where newer.supersedes_id = d.id)
			group by d.id
		), feeds as (${radar(clock)})
		select
			${isoMillis(sql`(select max(created_at) from save_receipt where verb = 'queue-checklist-reminders')`)} as nightly,
			-- Accepting a call log restamps the call, so its capture time comes from the insert's history.
			${isoMillis(sql`(select max(changed_at) from change where table_name = 'activity' and action = 'insert'
				and changed_by_job = 'call_capture' and changed_for_user_id = ${outlook.id}::uuid
				and new_value ->> 'kind' = 'call')`)} as calls,
			${isoMillis(sql`(select max(published_at) from post where status = 'published')`)} as published,
			${isoMillis(sql`(select min(scheduled_at) from post where status in ('scheduled','publishing')
				and scheduled_at < ${clock} - interval '15 minutes')`)} as unpublished,
			${isoMillis(sql`(select max(extracted) from pdf)`)} as extracted,
			${isoMillis(sql`(select min(created_at) from pdf where extracted is null)`)} as unread,
			(select jsonb_object_agg(radar, to_jsonb(feeds) - 'radar' - 'outcomes') from feeds) as radars,
			(select outcomes from feeds where radar = 'lead') as lead_outcomes
	`.execute(db);
	if (!signals) throw Error("Missing source readings");
	const now = at?.getTime() ?? Date.now();
	// An old save alone cannot distinguish a quiet mailbox or phone from a stopped collector.
	const event = (last: Stamp, oldest: Stamp = null) =>
		freshness(now, last, 24 * hour, "unknown", oldest);
	return {
		checked_at: new Date(now).toISOString(),
		sources: {
			mail: mailFreshness(now, outlook.mail, outlook.mail_heartbeat),
			calendar: freshness(now, outlook.calendar, 18 * hour),
			doc: doc.online
				? {
						status: "current",
						last_success_at: doc.last_seen_at,
						oldest_unresolved_at: null,
					}
				: freshness(now, doc.last_seen_at, 30_000),
			calls: event(signals.calls),
			nightly: freshness(now, signals.nightly, 36 * hour),
			lead_radar: {
				...(signals.radars?.lead ?? event(null)),
				...(includeLeadOutcomes && signals.lead_outcomes?.length
					? { outcomes: signals.lead_outcomes }
					: {}),
			},
			territory_radar: signals.radars?.territory ?? event(null),
			documents: freshness(
				now,
				signals.extracted,
				Infinity,
				"unknown",
				signals.unread,
			),
			publisher: event(signals.published, signals.unpublished),
		},
	};
}
