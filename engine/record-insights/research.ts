import { sql } from "kysely";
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
import { practiceRadar } from "../opportunities/timing.ts";
import {
	registrySignalKey,
	registrySignalKinds,
} from "../opportunities/week.ts";
import { asText } from "../reader.ts";
import {
	closedDevelopment,
	developmentStage,
	type MatchSignal,
	storyConflicts,
} from "../territory-radar/matches.ts";
import { activeRadar } from "../territory-radar/noise.ts";
import { cleanRadarLine, publicHttpsUrl, radarEventDate } from "./radar.ts";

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

type PracticeMatchRow = {
	party_id: string;
	radar_item_id: string;
	story_key: string;
};

export type ResearchBundleRow = {
	warm_replies: WarmReplyRow[];
	registry_events: RegistryRow[];
	practice_matches: PracticeMatchRow[];
	practice_signals: MatchSignal[];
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

function buildWarmReplies(rows: readonly WarmReplyRow[]) {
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

function buildRegistryEvents(rows: readonly RegistryRow[]) {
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

function practiceCandidateForSignal(
	partyId: string,
	signal: MatchSignal,
	asOf: string,
	windowStart: string,
	today: string,
): ResearchInsightCandidate | null {
	if (signal.confidence === "rumor") return null;
	const stage = developmentStage(signal);
	if (stage === "rumored" || stage === "withdrawn") return null;

	const sourceUrl = publicHttpsUrl(signal.source_url);
	const dated = radarEventDate(signal, asOf, windowStart, today);
	const sourceLabel = cleanRadarLine(signal.source_name);
	if (!sourceUrl || !dated || !sourceLabel) return null;

	const title = cleanRadarLine(signal.title);
	return decodeResearchCandidate(partyId, {
		kind: "public_research",
		source_id: signal.id,
		priority: recordInsightPriority.public_research,
		headline: "Possible practice match",
		event_date: dated.eventDate,
		date_basis: dated.dateBasis,
		link_reason: "Saved practice promotion",
		evidence: {
			radar_item_id: signal.id,
			...(title ? { radar_item_title: title } : {}),
			radar_stage: stage,
			source_label: sourceLabel,
			source_url: sourceUrl,
		},
	});
}

function buildPracticeMatches(
	matches: readonly PracticeMatchRow[],
	signals: readonly MatchSignal[],
	asOf: string,
	windowStart: string,
	today: string,
) {
	if (matches.length === 0 || signals.length === 0) return [];
	const stories = Map.groupBy(signals, (signal) => signal.story_key);
	const byPartyStory = new Map<string, ResearchInsightCandidate>();

	for (const match of matches) {
		const group = stories.get(match.story_key);
		// Check the whole story for withdrawals and conflicts before applying the 30-day window.
		if (!group?.length || closedDevelopment(group)) continue;
		if (storyConflicts(group).length > 0) continue;

		const signal = group.find((item) => item.id === match.radar_item_id);
		if (!signal) continue;
		const candidate = practiceCandidateForSignal(
			match.party_id,
			signal,
			asOf,
			windowStart,
			today,
		);
		if (!candidate) continue;

		const collapseKey = `${match.party_id}:${match.story_key}`;
		const existing = byPartyStory.get(collapseKey);
		if (
			!existing ||
			compareRecordInsights(candidate.insight, existing.insight) < 0
		) {
			byPartyStory.set(collapseKey, candidate);
		}
	}
	return [...byPartyStory.values()];
}

// Expects upstream CTE `eligible` (party_id) and produces `promoted_candidates`, `warm_replies`, `registry_events`, and `verified_practice`.
export function researchBaseCtes(
	viewer: string,
	asOf: string,
	windowStart: string,
	today: string,
) {
	return sql`
		promoted_candidates as materialized (
			select c.id, c.promoted_party_id
			from candidate c
			join eligible el on el.party_id = c.promoted_party_id
			where c.status = 'promoted'
		),
		matched_enrollments as (
			select e.id, e.sequence_id, e.stopped_at, e.party_id as resolved_party_id
			from lead_sequence_enrollment e
			join eligible el on el.party_id = e.party_id
			left join candidate c on c.id = e.candidate_id
			where coalesce(c.promoted_party_id, e.party_id) = e.party_id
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
		),
		warm_replies as (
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
		),
		-- Collapse identical registry keys before applying the lower window bound so unchanged re-imports retain their original date.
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
		),
		registry_events as (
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
		),
		matched_practice as (
			select r.promoted_party_id as party_id, r.id as radar_item_id, r.fingerprint
			from (${practiceRadar(sql`any(select promoted_party_id from promoted_candidates)`)}) r
			where exists (select from promoted_candidates)
		),
		verified_practice as materialized (
			select
				mp.party_id,
				i.id as radar_item_id,
				i.story_key
			from matched_practice mp
			join territory_radar_item i on i.id = mp.radar_item_id
			where exists (
				select from promoted_candidates pc
				join candidate_signal signal on signal.candidate_id = pc.id
				where pc.promoted_party_id = mp.party_id
					and signal.signal_kind = 'practice_location_added'
					and signal.payload->>'radar_item_id' = i.id::text
					and signal.source_url = i.source_url
					and signal.payload->>'fingerprint' = i.fingerprint
			)
		)
	`;
}

// Expects upstream CTEs `verified_practice` and `radar_partner_state`.
export function researchPracticeCtes() {
	return sql`
		visible_practice as materialized (
			select vp.party_id, vp.radar_item_id, vp.story_key
			from verified_practice vp
			left join radar_partner_state ps on ps.story_key = vp.story_key
			where ps.state is distinct from 'dismissed'
		),
		practice_signals as (
			select
				i.id,
				i.story_key,
				i.corridor,
				i.market_id,
				i.category,
				i.stage,
				i.confidence,
				i.title,
				i.summary,
				i.source_name,
				i.source_url,
				${asText(sql.ref("i.published_at"))} as published_at,
				${asText(sql.ref("i.detected_at"))} as detected_at
			from territory_radar_item i
			where i.story_key in (select story_key from visible_practice)
				and ${activeRadar}
		)
	`;
}

export function buildResearchInsights(
	bundle: ResearchBundleRow,
	asOf: string,
	windowStart: string,
	today: string,
): ResearchInsightCandidate[] {
	const warmReplies = buildWarmReplies(bundle.warm_replies);
	const registryEvents = buildRegistryEvents(bundle.registry_events);
	const practiceMatches = buildPracticeMatches(
		bundle.practice_matches,
		bundle.practice_signals,
		asOf,
		windowStart,
		today,
	);
	return [...warmReplies, ...registryEvents, ...practiceMatches].sort(
		(a, b) =>
			(a.partyId === b.partyId ? 0 : a.partyId < b.partyId ? -1 : 1) ||
			compareRecordInsights(a.insight, b.insight),
	);
}
