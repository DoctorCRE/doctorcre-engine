import {
	compareRecordInsights,
	decodeRecordInsight,
	isSafeSourceLabel,
	publicInsightUrl,
	type RadarEvidence,
	type RecordInsight,
	recordInsightOpeners,
	recordInsightPriority,
} from "../../shared/record-insight.ts";
import {
	RADAR_CATEGORY_LABELS,
	type RadarCategory,
} from "../../shared/territory-radar.ts";
import { centralDay } from "../opportunities/timing.ts";
import type { MatchInputs } from "../territory-radar/match-read.ts";
import {
	closedDevelopment,
	type LiveMatchSignalDetail,
	type LiveMatchTargetDetail,
	type MatchSignal,
	projectLiveMatchDetails,
} from "../territory-radar/matches.ts";

type LocalContextInsight = Extract<RecordInsight, { kind: "local_context" }>;

export type LocalContextCandidate = {
	partyId: string;
	insight: LocalContextInsight;
	radarItemTitle: string;
	category: string;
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
	return publicInsightUrl(trimmed);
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

const CATEGORY_USES: Record<RadarCategory, string> = {
	medical: "medical use",
	mixed_use: "mixed use",
	restaurant: "restaurant use",
	retail: "retail use",
	hospitality: "hospitality use",
	multifamily: "housing use",
	industrial: "industrial use",
	office: "office use",
	infrastructure: "compatible use",
	land_sale: "compatible use",
	other: "compatible use",
};

/** Words local context from the story's own category, never from the matched record's specialty. */
export function localContextInsight(
	{ signal, source, placeKind, timing }: LiveMatchSignalDetail,
	asOf: string,
	windowStart: string,
	today: string,
	allowOpener = false,
): LocalContextInsight | null {
	if (!isCredibleLocalStage(source.stage)) return null;
	const sourceUrl = publicHttpsUrl(signal.source_url);
	const dated = radarEventDate(signal, asOf, windowStart, today);
	const sourceLabel = cleanRadarLine(signal.source_name);
	if (!sourceUrl || !dated || !isSafeSourceLabel(sourceLabel)) return null;

	const title = cleanRadarLine(signal.title);
	const category =
		signal.category === "other"
			? "Local"
			: RADAR_CATEGORY_LABELS[signal.category];
	const scope = placeKind === "market" ? "Market" : "Corridor";
	const use = CATEGORY_USES[signal.category];
	const decoded = decodeRecordInsight({
		kind: "local_context",
		source_id: signal.id,
		priority: recordInsightPriority.local_context,
		headline: `Local context · ${category} ${LOCAL_STAGE_PHRASES[source.stage]}`,
		event_date: dated.eventDate,
		date_basis: dated.dateBasis,
		link_reason: timing
			? `${scope}, ${use}, and timing match`
			: `${scope} and ${use} match`,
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
	return decoded?.kind === "local_context" ? decoded : null;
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
	const insight = localContextInsight(
		entry,
		asOf,
		windowStart,
		today,
		allowOpener,
	);
	if (!insight) return null;
	const { signal } = entry;
	return {
		partyId: detail.target.id,
		insight,
		radarItemTitle: cleanRadarLine(signal.title),
		category: signal.category,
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

export function buildLocalContextInsights(
	inputs: MatchInputs,
	asOf: string,
	windowStart: string,
	today: string,
	openerAllowedPartyIds?: ReadonlySet<string>,
): LocalContextCandidate[] {
	if (!inputs.needs.length || !inputs.signals.length) return [];

	const stories = Map.groupBy(inputs.signals, (signal) => signal.story_key);
	const byPartyStory = new Map<string, LocalContextCandidate>();
	for (const [storyKey, group] of stories) {
		if (closedDevelopment(group)) continue;
		const details = projectLiveMatchDetails(group, inputs.needs);
		if (!details || details.conflicts.length > 0) continue;

		for (const detail of details.targets) {
			const candidate = bestLocalContextForDetail(
				detail,
				openerAllowedPartyIds,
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
