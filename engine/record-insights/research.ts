import { sql } from "kysely";
import { leadCallRadarSource } from "../../shared/leads.ts";
import {
	compareRecordInsights,
	decodeRecordInsight,
	type RecordInsight,
	recordInsightPriority,
} from "../../shared/record-insight.ts";
import {
	warmReplyLastSentStep,
	warmReplyUnanswered,
} from "../lead-management/warm-replies.ts";
import { centralDay, shiftDay } from "../opportunities/timing.ts";
import {
	registrySignalKey,
	registrySignalKinds,
} from "../opportunities/week.ts";
import type { Reader } from "../reader.ts";

export type ResearchInsightCandidate = {
	partyId: string;
	insight: Extract<RecordInsight, { kind: "warm_reply" | "public_research" }>;
};

type WarmReplyRow = {
	party_id: string;
	source_id: string;
	event_date: string;
	sequence_name: string;
	last_sent_step: number | null;
};

type RegistryRow = {
	party_id: string;
	source_id: string;
	event_date: string;
	registry_source_id: string;
	source_label: string;
	source_url: string;
};

function decodeResearchCandidate(
	partyId: string,
	raw: unknown,
): ResearchInsightCandidate | null {
	const insight = decodeRecordInsight(raw);
	if (
		!insight ||
		(insight.kind !== "warm_reply" && insight.kind !== "public_research")
	)
		return null;
	return { partyId, insight };
}

function publicHttpsUrl(value: string | null | undefined): string | null {
	if (!value) return null;
	const trimmed = value.trim();
	if (!trimmed || /[\t\r\n]/.test(trimmed)) return null;
	return leadCallRadarSource(trimmed);
}

async function readWarmReplyCandidates(
	db: Pick<Reader, "getExecutor">,
	viewer: string,
	ids: readonly string[],
	windowStart: string,
	asOf: string,
): Promise<ResearchInsightCandidate[]> {
	// Filtering status = 'promoted' lets PostgreSQL use candidate's status indexes instead of scanning unpromoted rows.
	const { rows } = await sql<WarmReplyRow>`
		with promoted_candidates as (
			select c.id, c.promoted_party_id
			from candidate c
			where c.status = 'promoted'
				and c.promoted_party_id = any(${ids}::uuid[])
		),
		matched_enrollments as (
			select e.id, e.sequence_id, e.stopped_at, e.party_id as resolved_party_id
			from lead_sequence_enrollment e
			left join candidate c on c.id = e.candidate_id
			where e.party_id = any(${ids}::uuid[])
				and coalesce(c.promoted_party_id, e.party_id) = e.party_id
				and e.owner_user_id = ${viewer}::uuid
				and e.status = 'stopped_reply'
				and e.stopped_at >= (${windowStart}::timestamp at time zone 'America/Chicago')
				and e.stopped_at <= ${asOf}::timestamptz
			union
			select e.id, e.sequence_id, e.stopped_at, pc.promoted_party_id as resolved_party_id
			from promoted_candidates pc
			join lead_sequence_enrollment e on e.candidate_id = pc.id
			where coalesce(e.party_id, pc.promoted_party_id) = pc.promoted_party_id
				and e.owner_user_id = ${viewer}::uuid
				and e.status = 'stopped_reply'
				and e.stopped_at >= (${windowStart}::timestamp at time zone 'America/Chicago')
				and e.stopped_at <= ${asOf}::timestamptz
		)
		select
			e.resolved_party_id as party_id,
			e.id::text as source_id,
			(to_jsonb(e.stopped_at at time zone 'UTC')#>>'{}') || 'Z' as event_date,
			q.name as sequence_name,
			touch.step_order as last_sent_step
		from matched_enrollments e
		join lead_sequence q on q.id = e.sequence_id
		left join lateral (${warmReplyLastSentStep(sql.ref("e.id"), sql.ref("e.stopped_at"))}) touch on true
		where ${warmReplyUnanswered(sql.ref("e.resolved_party_id"), sql.ref("e.stopped_at"), viewer)}
		order by e.resolved_party_id, e.stopped_at desc, e.id asc
	`.execute(db);

	const candidates: ResearchInsightCandidate[] = [];
	for (const row of rows) {
		const candidate = decodeResearchCandidate(row.party_id, {
			kind: "warm_reply",
			source_id: row.source_id,
			priority: recordInsightPriority.warm_reply,
			headline: "Reply recorded",
			event_date: row.event_date,
			date_basis: "stopped",
			link_reason: "Same saved contact",
			evidence: {
				sequence_name: row.sequence_name.trim(),
				...(row.last_sent_step !== null
					? { last_sent_step: row.last_sent_step }
					: {}),
			},
		});
		if (candidate) candidates.push(candidate);
	}
	return candidates;
}

async function readRegistryCandidates(
	db: Pick<Reader, "getExecutor">,
	ids: readonly string[],
	windowStart: string,
	today: string,
): Promise<ResearchInsightCandidate[]> {
	// Collapse identical registry keys before applying the lower window bound so unchanged re-imports retain their original date.
	const { rows } = await sql<RegistryRow>`
		with promoted_candidates as (
			select c.id, c.promoted_party_id
			from candidate c
			where c.status = 'promoted'
				and c.promoted_party_id = any(${ids}::uuid[])
		),
		collapsed_registry as (
			select distinct on (pc.promoted_party_id, ${registrySignalKey("g")})
				pc.promoted_party_id as party_id,
				g.id::text as source_id,
				g.signal_date,
				source.id as registry_source_id,
				source.name as source_label,
				g.source_url
			from promoted_candidates pc
			join candidate_signal g on g.candidate_id = pc.id
			join lead_radar_source source on source.id = g.source_id
			where g.signal_kind in ${registrySignalKinds}
				and g.signal_date <= ${today}::date
				and g.source_url ~* '^https://'
			order by pc.promoted_party_id, ${registrySignalKey("g")}, g.signal_date, g.id
		)
		select
			party_id,
			source_id,
			signal_date::text as event_date,
			registry_source_id,
			source_label,
			source_url
		from collapsed_registry
		where signal_date >= ${windowStart}::date
		order by party_id, signal_date desc, source_id asc
	`.execute(db);

	const candidates: ResearchInsightCandidate[] = [];
	for (const row of rows) {
		const sourceUrl = publicHttpsUrl(row.source_url);
		if (!sourceUrl) continue;
		const candidate = decodeResearchCandidate(row.party_id, {
			kind: "public_research",
			source_id: row.source_id,
			priority: recordInsightPriority.public_research,
			headline: "Registry updated",
			event_date: row.event_date,
			date_basis: "event",
			link_reason: "Saved practice promotion",
			evidence: {
				registry_source_id: row.registry_source_id.trim(),
				source_label: row.source_label.trim(),
				source_url: sourceUrl,
			},
		});
		if (candidate) candidates.push(candidate);
	}
	return candidates;
}

export async function readResearchInsights(
	db: Pick<Reader, "getExecutor">,
	viewer: string,
	partyIds: readonly string[],
	asOf: string,
): Promise<ResearchInsightCandidate[]> {
	if (partyIds.length === 0) return [];
	const ids = [...new Set(partyIds)];
	const today = centralDay(asOf);
	const windowStart = shiftDay(today, -29);
	const warmReplies = await readWarmReplyCandidates(
		db,
		viewer,
		ids,
		windowStart,
		asOf,
	);
	const registryEvents = await readRegistryCandidates(
		db,
		ids,
		windowStart,
		today,
	);
	return [...warmReplies, ...registryEvents].sort(
		(a, b) =>
			(a.partyId === b.partyId ? 0 : a.partyId < b.partyId ? -1 : 1) ||
			compareRecordInsights(a.insight, b.insight),
	);
}
