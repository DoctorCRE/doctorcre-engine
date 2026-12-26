import { leadCallRadarSource } from "../../shared/leads.ts";
import {
	compareRecordInsights,
	decodeRecordInsight,
	type RadarEvidence,
	type RecordInsight,
	recordInsightOpeners,
	recordInsightPriority,
} from "../../shared/record-insight.ts";
import { centralDay, shiftDay } from "../opportunities/timing.ts";
import type { Reader } from "../reader.ts";
import { leadRadarMatchInputs } from "../territory-radar/match-read.ts";
import {
	closedDevelopment,
	type LiveMatchSignalDetail,
	type LiveMatchTargetDetail,
	type MatchSignal,
	projectLiveMatchDetails,
} from "../territory-radar/matches.ts";

export type LocalContextCandidate = {
	partyId: string;
	insight: Extract<RecordInsight, { kind: "local_context" }>;
	radarItemTitle: string;
	corridor: string | null;
	marketName: string | null;
};

type CredibleLocalStage = Exclude<RadarEvidence["radar_stage"], "land_sold">;

const LOCAL_STAGE_PHRASES: Record<CredibleLocalStage, string> = {
	announced: "project announced",
	pre_application: "early look",
	filed: "permit filed",
	hearing_scheduled: "hearing scheduled",
	approved: "project approved",
	permitted: "permit issued",
	under_construction: "project under construction",
};

const isCredibleLocalStage = (stage: string): stage is CredibleLocalStage =>
	Object.hasOwn(LOCAL_STAGE_PHRASES, stage);

export function cleanRadarLine(value: string | null | undefined): string {
	return value?.replace(/\s+/g, " ").trim() ?? "";
}

export function publicHttpsUrl(
	value: string | null | undefined,
): string | null {
	if (!value) return null;
	const trimmed = value.trim();
	if (!trimmed || /[\t\r\n]/.test(trimmed)) return null;
	return leadCallRadarSource(trimmed);
}

// Date.parse has millisecond precision, while PostgreSQL timestamps can carry microseconds.
const fractionalRemainder = (date: string) =>
	Number(`0.${date.match(/\.\d{3}(\d+)/)?.[1] ?? "0"}`);

function normalizeTimestamp(raw: string | null | undefined): string | null {
	if (!raw) return null;
	const trimmed = raw.trim();
	if (!trimmed) return null;
	const iso = trimmed.includes("T") ? trimmed : trimmed.replace(" ", "T");
	const withZone = /[+-]\d{2}$/.test(iso) ? `${iso}:00` : iso;
	return Number.isFinite(Date.parse(withZone)) ? withZone : null;
}

function isAfterInstant(a: string, b: string): boolean {
	const aMs = Date.parse(a);
	const bMs = Date.parse(b);
	if (!Number.isFinite(aMs) || !Number.isFinite(bMs)) return true;
	return (
		aMs > bMs ||
		(aMs === bMs && fractionalRemainder(a) > fractionalRemainder(b))
	);
}

export function radarEventDate(
	signal: Pick<MatchSignal, "published_at" | "detected_at">,
	asOf: string,
	windowStart: string,
	today: string,
): { eventDate: string; dateBasis: "published" | "detected" } | null {
	const hasPublished = signal.published_at != null;
	const raw = hasPublished ? signal.published_at : signal.detected_at;
	const eventDate = normalizeTimestamp(raw);
	if (!eventDate || isAfterInstant(eventDate, asOf)) return null;
	const eventDay = centralDay(eventDate);
	if (eventDay < windowStart || eventDay > today) return null;
	return {
		eventDate,
		dateBasis: hasPublished ? "published" : "detected",
	};
}

function localContextHeadline(use: string, stage: CredibleLocalStage): string {
	const cleanUse = cleanRadarLine(use);
	const useLabel = cleanUse
		? `${cleanUse.charAt(0).toUpperCase()}${cleanUse.slice(1).toLowerCase()}`
		: "Local";
	return `Local context · ${useLabel} ${LOCAL_STAGE_PHRASES[stage]}`;
}

function localContextLinkReason(
	placeKind: "market" | "corridor",
	use: string,
	hasTiming: boolean,
): string {
	const scope = placeKind === "market" ? "Market" : "Corridor";
	const useLabel = cleanRadarLine(use).toLowerCase();
	if (!useLabel) {
		return hasTiming
			? `${scope} and timing match`
			: `${scope} local context match`;
	}
	return hasTiming
		? `${scope}, ${useLabel} use, and timing match`
		: `${scope} and ${useLabel} use match`;
}

function openerAllowed(
	partyId: string,
	allowed?: ReadonlySet<string>,
): boolean {
	return Boolean(allowed?.has(partyId) || allowed?.has(partyId.toLowerCase()));
}

function buildLocalContextCandidate(
	detail: LiveMatchTargetDetail,
	entry: LiveMatchSignalDetail,
	allowOpener: boolean,
	asOf: string,
	windowStart: string,
	today: string,
): LocalContextCandidate | null {
	const { signal, source, placeKind, timing } = entry;
	if (!detail.need.use || !isCredibleLocalStage(source.stage)) return null;

	const sourceUrl = publicHttpsUrl(signal.source_url);
	const dated = radarEventDate(signal, asOf, windowStart, today);
	const sourceLabel = cleanRadarLine(signal.source_name);
	if (!sourceUrl || !dated || !sourceLabel) return null;

	const title = cleanRadarLine(signal.title);
	const decoded = decodeRecordInsight({
		kind: "local_context",
		source_id: signal.id,
		priority: recordInsightPriority.local_context,
		headline: localContextHeadline(detail.need.use, source.stage),
		event_date: dated.eventDate,
		date_basis: dated.dateBasis,
		link_reason: localContextLinkReason(
			placeKind,
			detail.need.use,
			timing !== null,
		),
		...(allowOpener
			? { opener_prompt: recordInsightOpeners.local_context }
			: {}),
		evidence: {
			radar_item_id: signal.id,
			...(title ? { radar_item_title: title } : {}),
			radar_stage: source.stage,
			source_label: sourceLabel,
			source_url: sourceUrl,
		},
	});
	if (decoded?.kind !== "local_context") return null;

	return {
		partyId: detail.target.id,
		insight: decoded,
		radarItemTitle: title,
		corridor: signal.corridor ?? null,
		marketName: detail.need.market_name ?? null,
	};
}

function bestLocalContextForDetail(
	detail: LiveMatchTargetDetail,
	openerAllowedPartyIds: ReadonlySet<string> | undefined,
	asOf: string,
	windowStart: string,
	today: string,
): LocalContextCandidate | null {
	if (detail.target.kind !== "lead" || !detail.need.use) return null;
	const allowOpener = openerAllowed(detail.target.id, openerAllowedPartyIds);
	let best: LocalContextCandidate | null = null;
	for (const entry of detail.qualifyingSignals) {
		const candidate = buildLocalContextCandidate(
			detail,
			entry,
			allowOpener,
			asOf,
			windowStart,
			today,
		);
		if (
			candidate &&
			(!best || compareRecordInsights(candidate.insight, best.insight) < 0)
		) {
			best = candidate;
		}
	}
	return best;
}

export async function readLocalContextInsights(
	db: Pick<Reader, "getExecutor">,
	viewer: string,
	partyIds: readonly string[],
	asOf: string,
	options?: { openerAllowedPartyIds?: ReadonlySet<string> },
): Promise<LocalContextCandidate[]> {
	if (partyIds.length === 0 || !Number.isFinite(Date.parse(asOf))) return [];

	const ids = [...new Set(partyIds)];
	const today = centralDay(asOf);
	const windowStart = shiftDay(today, -29);

	const {
		rows: [inputs],
	} = await leadRadarMatchInputs(viewer, ids).execute(db);
	if (!inputs?.needs.length || !inputs.signals.length) return [];

	const stories = Map.groupBy(inputs.signals, (signal) => signal.story_key);
	const byPartyStory = new Map<string, LocalContextCandidate>();
	for (const [storyKey, group] of stories) {
		if (closedDevelopment(group)) continue;
		const details = projectLiveMatchDetails(group, inputs.needs);
		if (!details || details.conflicts.length > 0) continue;

		for (const detail of details.targets) {
			const candidate = bestLocalContextForDetail(
				detail,
				options?.openerAllowedPartyIds,
				asOf,
				windowStart,
				today,
			);
			if (!candidate) continue;
			const collapseKey = `${candidate.partyId}:${storyKey}`;
			const existing = byPartyStory.get(collapseKey);
			if (
				!existing ||
				compareRecordInsights(candidate.insight, existing.insight) < 0
			) {
				byPartyStory.set(collapseKey, candidate);
			}
		}
	}

	return [...byPartyStory.values()].sort(
		(a, b) =>
			(a.partyId === b.partyId ? 0 : a.partyId < b.partyId ? -1 : 1) ||
			compareRecordInsights(a.insight, b.insight),
	);
}
