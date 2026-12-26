import {
	RADAR_CATEGORY_LABELS,
	RADAR_CORRIDORS,
	RADAR_MATCH_KINDS,
	RADAR_STAGE_LABELS,
	type RadarItem,
	type RadarLiveMatches,
	type RadarMatchSource,
} from "../../shared/territory-radar-wire.ts";

export type MatchSignal = Pick<
	RadarItem,
	| "id"
	| "story_key"
	| "corridor"
	| "market_id"
	| "category"
	| "stage"
	| "confidence"
	| "title"
	| "summary"
	| "source_name"
	| "source_url"
	| "published_at"
	| "detected_at"
>;

export type LiveMatchTarget = RadarLiveMatches["targets"][number];

export type LiveMatchSignalDetail = {
	signal: MatchSignal;
	source: RadarMatchSource;
	place: string;
	placeKind: "market" | "corridor";
	timing: string | null;
};

export type LiveMatchTargetDetail = {
	target: LiveMatchTarget;
	need: LiveNeed;
	signal: MatchSignal;
	source: RadarMatchSource;
	place: string;
	placeKind: "market" | "corridor";
	qualifyingSignals: LiveMatchSignalDetail[];
};

export type LiveMatchDetails = {
	targets: LiveMatchTargetDetail[];
	sources: RadarMatchSource[];
	conflicts: RadarLiveMatches["conflicts"];
};

export type LiveNeed = {
	id: string;
	name: string;
	kind: LiveMatchTarget["kind"];
	market_id: string | null;
	market_name: string | null;
	places: string[];
	use: string | null;
	due: string | null;
	segment: string | null;
};

export const corridorPlaces = RADAR_CORRIDORS.flatMap(({ corridor, label }) =>
	label.split(" · ").map((place) => ({ corridor, place: place.toLowerCase() })),
);

const terminal = "withdrawn|denied|cancell?ed|superseded";
const project = "project|development|application|permit|proposal";
const closedProject = new RegExp(
	`\\b(?:${project})(?: (?:has been|was|is))? (?:${terminal})\\b|^(?:${terminal}) (?:${project})\\b`,
	"i",
);

export function developmentStage({
	title,
	summary,
	stage,
}: Pick<MatchSignal, "title" | "summary" | "stage">) {
	return [title, summary].some((text) => closedProject.test(text))
		? "withdrawn"
		: stage;
}

const specialties =
	/\b(?:dental|dentistry|orthodont\w*|optometr\w*|chiropract\w*|physical therapy|therapy|behavioral(?: health)?|podiatr\w*|veterinar\w*|aprn)\b/i;
const medical =
	/\b(?:medical|clinic|health ?care|hospital|outpatient|surgery|primary care|dermatology|cardiology|wound care|nephrology|pediatrics|internal medicine|family medicine|urgent care|oncology|orthopedics|ophthalmology|neurology)\b/i;
const standardUse =
	/\b(?:office|retail|industrial|restaurant|hospitality|multifamily|mixed[ -]use)\b/i;

function useKey(text: string) {
	const specialty = text.match(specialties)?.[0].toLowerCase();
	if (specialty) {
		if (specialty === "dentistry" || specialty.startsWith("orthodont"))
			return "dental";
		if (specialty.startsWith("optometr")) return "optometry";
		if (specialty.startsWith("chiropract")) return "chiropractic";
		if (specialty.startsWith("podiatr")) return "podiatry";
		if (specialty.startsWith("veterinar")) return "veterinary";
		if (specialty.endsWith("therapy")) return "therapy";
		if (specialty.startsWith("behavioral")) return "behavioral";
		return specialty;
	}
	return medical.test(text)
		? "medical"
		: (standardUse.exec(text)?.[0].toLowerCase().replace(" ", "-") ?? null);
}

const delivery =
	/\b(?:delivery|completion|opening|(?:deliver|complete|open)(?:s|ed)?)\s*(?:expected\s*)?(?:[:–-]\s*|(?:by|in|on|for)\s+)?(20\d\d-\d\d-\d\d|Q[1-4]\s+20\d\d|20\d\d)\b/i;
const area =
	/\b(\d[\d,]*(?:\.\d+)?)\s*[- ]?\s*(?:sf|sq\.?\s*ft\.?|square[- ]f(?:ee|oo)t)\b/i;

function latestDelivery(value: string) {
	if (/^20\d\d$/.test(value)) return `${value}-12-31`;
	const quarter = /^Q([1-4])\s+(20\d\d)$/i.exec(value);
	if (quarter)
		return `${quarter[2]}-${["03-31", "06-30", "09-30", "12-31"][Number(quarter[1]) - 1]}`;
	const at = new Date(value);
	return Number.isNaN(at.valueOf()) || at.toISOString().slice(0, 10) !== value
		? null
		: value;
}

function sourceFacts(signal: MatchSignal): RadarMatchSource {
	const text = `${signal.title}\n${signal.summary}`;
	const statedUse = /\b(?:permitted|proposed) use\s*:\s*([^.;\n]+)/i
		.exec(text)?.[1]
		?.trim();
	const size = area.exec(text)?.[1];
	const date = delivery.exec(text)?.[1];
	return {
		name: signal.source_name,
		url: signal.source_url,
		at: new Date(signal.published_at ?? signal.detected_at).toISOString(),
		date_kind: signal.published_at ? "published" : "detected",
		stage: developmentStage(signal),
		area: size
			? `${Number(size.replaceAll(",", "")).toLocaleString("en-US")} sf`
			: null,
		delivery: date && latestDelivery(date) ? date.toUpperCase() : null,
		use:
			statedUse ||
			useKey(text) ||
			(useKey(RADAR_CATEGORY_LABELS[signal.category])
				? RADAR_CATEGORY_LABELS[signal.category]
				: null),
	};
}

function matchesPlace(
	need: LiveNeed,
	signal: MatchSignal,
): { place: string; placeKind: "market" | "corridor" } | null {
	if (signal.market_id) {
		return signal.market_id === need.market_id && need.market_name
			? { place: need.market_name, placeKind: "market" }
			: null;
	}
	const place = corridorPlaces.find(
		(entry) =>
			entry.corridor === signal.corridor &&
			need.places.some((name) => name.trim().toLowerCase() === entry.place),
	);
	if (!place) return null;
	const label = RADAR_CORRIDORS.find(
		({ corridor }) => corridor === place.corridor,
	)?.label;
	return label ? { place: label, placeKind: "corridor" } : null;
}

const humanSpecialty = (use: string) =>
	use !== "veterinary" && specialties.test(use);

function matchesUse(need: string, reported: string) {
	const wanted = useKey(need);
	const [permitted, ...excluded] = reported.split(
		/\b(?:no|not|except|excluding)\b/i,
	);
	const found = permitted ? useKey(permitted) : null;
	if (!wanted || !found) return false;
	const forbidden = excluded.flatMap((tail) =>
		tail.split(/[,/;&]|\b(?:and|or)\b/i).map(useKey),
	);
	return (
		!forbidden.includes(wanted) &&
		!(humanSpecialty(wanted) && forbidden.includes("medical")) &&
		(wanted === found ||
			(wanted === "medical" && humanSpecialty(found)) ||
			(found === "medical" && humanSpecialty(wanted)))
	);
}

function timingConstraint(need: LiveNeed, source: RadarMatchSource) {
	if (!need.due || !source.delivery) return null;
	const end = latestDelivery(source.delivery);
	if (!end || end > need.due) return null;
	const deadline = {
		space_need: "move-in target",
		renewal: "lease expiration",
		lead: "estimated lease date",
	}[need.kind];
	return `Reported delivery ${source.delivery} by ${deadline} ${need.due}`;
}

function matchTargetDetails(
	need: LiveNeed,
	evidence: { signal: MatchSignal; source: RadarMatchSource }[],
	conflicts: RadarLiveMatches["conflicts"],
): LiveMatchTargetDetail | null {
	const hasAnyDelivery = evidence.some(({ source }) => source.delivery);
	const qualifyingSignals: LiveMatchSignalDetail[] = [];
	for (const { signal, source } of evidence) {
		const matchedPlace = matchesPlace(need, signal);
		if (
			!matchedPlace ||
			!need.use ||
			!source.use ||
			!matchesUse(need.use, source.use)
		)
			continue;
		const timing = timingConstraint(need, source);
		if (need.due && !timing && hasAnyDelivery) continue;
		qualifyingSignals.push({
			signal,
			source,
			place: matchedPlace.place,
			placeKind: matchedPlace.placeKind,
			timing,
		});
	}
	const first = qualifyingSignals[0];
	if (!first || !need.use) return null;
	const target: LiveMatchTarget = {
		id: need.id,
		name: need.name,
		kind: need.kind,
		segment: need.segment,
		constraints: [
			{ kind: "place", text: first.place },
			{ kind: "use", text: need.use },
			...(first.timing
				? [{ kind: "timing" as const, text: first.timing }]
				: []),
			{ kind: "stage", text: RADAR_STAGE_LABELS[first.source.stage] },
		],
		next_move:
			!conflicts.length &&
			first.signal.confidence === "official" &&
			(first.source.stage === "permitted" ||
				first.source.stage === "under_construction")
				? "visit"
				: "research",
	};
	return {
		target,
		need,
		signal: first.signal,
		source: first.source,
		place: first.place,
		placeKind: first.placeKind,
		qualifyingSignals,
	};
}

export function closedDevelopment(signals: MatchSignal[]) {
	return signals.some(
		(signal) =>
			signal.confidence !== "rumor" && developmentStage(signal) === "withdrawn",
	);
}

function storyEvidence(signals: MatchSignal[]) {
	const evidence = signals
		.map((signal) => ({ signal, source: sourceFacts(signal) }))
		.sort(
			(a, b) =>
				a.source.at.localeCompare(b.source.at) ||
				a.signal.id.localeCompare(b.signal.id),
		);
	const sources = evidence.map(({ source }) => source);
	const conflicts = (["area", "delivery", "use", "stage"] as const).filter(
		(field) =>
			new Set(
				sources
					.map((source) =>
						field === "use" && source.use
							? (useKey(source.use) ?? source.use.toLowerCase())
							: source[field],
					)
					.filter(Boolean),
			).size > 1,
	);
	return { evidence, sources, conflicts };
}

export function storyConflicts(
	signals: MatchSignal[],
): RadarLiveMatches["conflicts"] {
	return storyEvidence(signals).conflicts;
}

export function projectLiveMatchDetails(
	signals: MatchSignal[],
	needs: LiveNeed[],
): LiveMatchDetails | undefined {
	const { evidence, sources, conflicts } = storyEvidence(signals);
	const credible = evidence
		.filter(
			({ signal, source }) =>
				signal.confidence !== "rumor" &&
				(
					[
						"announced",
						"pre_application",
						"filed",
						"hearing_scheduled",
						"approved",
						"permitted",
						"under_construction",
					] as const
				).some((stage) => source.stage === stage),
		)
		.toReversed();
	const targets = new Map<string, LiveMatchTargetDetail>();
	for (const need of needs) {
		const detail = matchTargetDetails(need, credible, conflicts);
		const key = `${need.kind}:${need.id}`;
		if (detail && !targets.has(key)) targets.set(key, detail);
	}
	if (!targets.size) return;
	return {
		targets: [...targets.values()].sort(
			(a, b) =>
				RADAR_MATCH_KINDS.indexOf(a.target.kind) -
					RADAR_MATCH_KINDS.indexOf(b.target.kind) ||
				a.target.name.localeCompare(b.target.name) ||
				a.target.id.localeCompare(b.target.id),
		),
		sources,
		conflicts,
	};
}

export function projectLiveMatches(
	signals: MatchSignal[],
	needs: LiveNeed[],
): RadarLiveMatches | undefined {
	const details = projectLiveMatchDetails(signals, needs);
	if (!details) return;
	return {
		targets: details.targets.map(({ target }) => target),
		sources: details.sources,
		conflicts: details.conflicts,
	};
}
