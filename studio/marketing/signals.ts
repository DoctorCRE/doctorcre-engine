import { z } from "zod";
import { postTextLinks } from "../../engine/marketing/identifier-scan.ts";
import { platform } from "../../shared/marketing-guidance.ts";
import { canDraftFromRadar } from "../../shared/marketing-plan.ts";
import { centralDate } from "./intake.ts";

const text = z.string().trim().min(1);
const httpsUrl = z.url({ protocol: /^https$/ });
const httpUrl = z.url({ protocol: /^https?$/ });
const timestamp = z.iso.datetime({ offset: true });
const spikeKeyPattern = /^[a-f0-9]{64}$/;

export const territorySignal = z.strictObject({
	corridor: text,
	corridor_label: text.optional(),
	jurisdiction: text.optional(),
	source_name: text.optional(),
	story_key: text.optional(),
	signal_tier: z.int().min(1).max(5).optional(),
	category: text,
	stage: text,
	confidence: z.enum(["official", "reported", "rumor"]),
	relevance: z.number().min(0).max(100),
	title: text,
	summary: text,
	source_url: httpUrl,
	detected_at: timestamp,
});
export const territorySignalsResponse = z.strictObject({
	signals: z.array(territorySignal),
});
export const externalSignal = z.strictObject({
	title: text,
	notes: text,
	url: httpsUrl,
	category: text.optional(),
	published_at: z.union([timestamp, z.iso.date()]).optional(),
});
export const externalSignals = z.array(externalSignal);
export type TerritorySignal = z.infer<typeof territorySignal>;

export const marketingSpikes = z.object({
	spikes: z.array(
		z.strictObject({
			spike_key: z.string().regex(spikeKeyPattern),
			kind: z.string(),
			practice_type: z.string().nullable(),
			practice_stage: z.string().nullable(),
			market: z.string().nullable(),
			size_band: z.string().nullable(),
			money_band: z.string().nullable(),
			month: z.string(),
			signal: z.string(),
		}),
	),
});

type ExternalSignal = z.infer<typeof externalSignal>;
type Spike = z.infer<typeof marketingSpikes>["spikes"][number];
type FreshSignal =
	| (TerritorySignal & { source_type: "territory" })
	| (ExternalSignal & { source_type: "external" })
	| (Spike & { source_type: "spike" });

function signalId(signal: FreshSignal) {
	switch (signal.source_type) {
		case "territory":
			return signal.source_url;
		case "external":
			return signal.url;
		case "spike":
			return signal.spike_key;
	}
}

const categoryWeight = new Map([
	["medical", 24],
	["healthcare", 24],
	["retail", 16],
	["mixed use", 12],
	["office", 8],
	["infrastructure", 6],
	["land sale", 6],
]);
const confidenceWeight = { official: 30, reported: 12, rumor: 0 };
const day = 86_400_000;

function normalized(text: string) {
	return text
		.normalize("NFKC")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();
}

function canonicalUrl(value: string) {
	const url = URL.parse(value);
	if (url?.protocol !== "https:" && url?.protocol !== "http:") return undefined;
	url.hash = "";
	for (const key of [...url.searchParams.keys()]) {
		if (/^(?:utm_.+|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
	}
	url.searchParams.sort();
	return `${url.origin}${url.pathname.replace(/\/$/, "")}${url.search}`;
}

function sourceKey(value: string) {
	const key = value.trim().toLowerCase();
	return spikeKeyPattern.test(key) ? key : canonicalUrl(value);
}

const recentPost = z.object({
	angle: z.string().nullish(),
	title: z.string().nullish(),
	hook: z.string().nullish(),
	text: z.string().nullish(),
	url: z.string().nullish(),
	source_url: z.string().nullish(),
	story_key: z.string().nullish(),
	citation_sources: z.array(z.string()).nullish(),
	links: z
		.array(z.union([z.string(), z.object({ destination: z.string() })]))
		.nullish(),
	idea: z
		.object({
			angle: z.string().nullish(),
			title: z.string().nullish(),
			hook: z.string().nullish(),
			sources: z
				.array(z.object({ spike_key: z.string().optional() }))
				.nullish(),
		})
		.nullish(),
});

function recentKeys(posts: readonly unknown[]) {
	const topics = new Set<string>();
	const sources = new Set<string>();
	const stories = new Set<string>();
	for (const post of posts) {
		const parsed = recentPost.safeParse(post);
		if (!parsed.success) continue;
		const {
			angle,
			title,
			hook,
			text,
			url,
			source_url,
			story_key,
			links,
			idea,
			citation_sources,
		} = parsed.data;
		if (story_key) stories.add(story_key);
		for (const topic of [
			angle,
			title,
			hook,
			idea?.angle,
			idea?.title,
			idea?.hook,
			text?.split("\n")[0],
		]) {
			if (topic) topics.add(normalized(topic));
		}
		for (const raw of [
			url,
			source_url,
			...(citation_sources ?? []),
			...(idea?.sources ?? []).map(({ spike_key }) => spike_key),
			...(links ?? []).map((link) =>
				typeof link === "string" ? link : link.destination,
			),
			...postTextLinks(text ?? ""),
		]) {
			const key = raw && sourceKey(raw);
			if (key) sources.add(key);
		}
	}
	return { topics, sources, stories };
}

function recency(date: string | undefined, now: number) {
	const timestamp = date ? Date.parse(date) : NaN;
	return Number.isFinite(timestamp) && timestamp <= now
		? Math.max(0, 30 - (now - timestamp) / day)
		: 0;
}

function summarizeCorridors(signals: FreshSignal[]) {
	const groups = new Map<string, TerritorySignal[]>();
	for (const signal of signals) {
		if (signal.source_type !== "territory") continue;
		const key = normalized(signal.corridor);
		const group = groups.get(key) ?? [];
		group.push(signal);
		groups.set(key, group);
	}
	return [...groups.values()].flatMap(([first, ...rest]) => {
		if (!first) return [];
		const signals = [first, ...rest];
		return [
			{
				corridor: first.corridor_label ?? first.corridor,
				count: signals.length,
				top_category: mostCommon(signals.map(({ category }) => category)),
				top_stage: mostCommon(signals.map(({ stage }) => stage)),
				highest_relevance: Math.max(
					...signals.map(({ relevance }) => relevance),
				),
			},
		];
	});
}

function mostCommon(values: string[]) {
	const counts = new Map<string, { value: string; count: number }>();
	for (const value of values) {
		const key = normalized(value);
		const entry = counts.get(key) ?? { value, count: 0 };
		entry.count += 1;
		counts.set(key, entry);
	}
	return [...counts.values()].sort((a, b) => b.count - a.count)[0]?.value;
}

export function rankFreshSignals({
	territory,
	external,
	spikes,
	recentPosts,
	now = new Date(),
}: {
	territory: readonly TerritorySignal[];
	external: readonly ExternalSignal[];
	spikes: readonly Spike[];
	recentPosts: readonly unknown[];
	now?: Date;
}) {
	const clock = now.getTime();
	const weight = (category?: string) =>
		categoryWeight.get(normalized(category ?? "")) ?? 0;
	const candidates = [
		...territory
			.filter(({ confidence, stage }) => canDraftFromRadar(confidence, stage))
			.map((signal) => ({
				signal: { ...signal, source_type: "territory" } satisfies FreshSignal,
				score:
					signal.relevance +
					confidenceWeight[signal.confidence] +
					weight(signal.category) +
					recency(signal.detected_at, clock),
				title: signal.title,
				source: signal.source_url,
				story: signal.story_key,
			})),
		...external.map((signal) => ({
			signal: { ...signal, source_type: "external" } satisfies FreshSignal,
			score: 45 + weight(signal.category) + recency(signal.published_at, clock),
			title: signal.title,
			source: signal.url,
			story: undefined,
		})),
		...spikes.map((signal) => ({
			signal: { ...signal, source_type: "spike" } satisfies FreshSignal,
			score: 45 + recency(`${signal.month}-01`, clock),
			title: signal.signal,
			source: signal.spike_key,
			story: undefined,
		})),
	];
	const { topics, sources, stories } = recentKeys(recentPosts);
	const fresh_signals: FreshSignal[] = [];
	for (const { signal, title, source, story } of candidates.sort(
		(a, b) => b.score - a.score,
	)) {
		const topic = normalized(title);
		const key = sourceKey(source);
		if (
			topics.has(topic) ||
			(key && sources.has(key)) ||
			(story && stories.has(story))
		)
			continue;
		if (key) sources.add(key);
		if (story) stories.add(story);
		if (topic && signal.source_type !== "spike") topics.add(topic);
		fresh_signals.push(signal);
	}
	return { fresh_signals, corridor_summary: summarizeCorridors(fresh_signals) };
}

export const presentation = z.enum([
	"chart",
	"corridor_map",
	"lease_redline",
	"ledger",
	"carousel",
	"video",
	"curve_chart",
	"photo_frame",
]);
type Presentation = z.infer<typeof presentation>;

export { platform };

type Platform = z.infer<typeof platform>;

const hookArchetypes = [
	"self_selection",
	"math_teardown",
	"territory_signal",
	"clause_redline",
	"contrarian_tradeoff",
	"caller_qa",
	"open_question",
	"strategy_postmortem",
] as const;
export const hookArchetype = z.enum(hookArchetypes);
const salesRungs = [
	"rung_1_diagnostic",
	"rung_2_review",
	"rung_3_call",
] as const;
export const offerRung = z.enum(["none", ...salesRungs]);
const clinicVerticals = [
	"dental",
	"optometry",
	"physical_therapy",
	"dermatology",
	"orthodontics",
	"veterinary",
] as const;
const awarenessStages = [
	"unaware",
	"problem_aware",
	"solution_aware",
	"offer_aware",
] as const;
const seasonalTriggers = [
	["Q1", "Annual budgets and lease notice deadlines"],
	["Q2", "Permit lead times and summer buildouts"],
	["Q3", "Fall openings and next-year site searches"],
	["Q4", "Year-end budgets and renewal decisions"],
] as const;

type SlotMemory = {
	hook_archetype?: z.infer<typeof hookArchetype> | undefined;
	offer_rung?: z.infer<typeof offerRung> | undefined;
};

export type SlotTicket = {
	platform: Platform;
	vertical: (typeof clinicVerticals)[number] | "referral_partner";
	awareness_stage: (typeof awarenessStages)[number];
	hook_archetype: z.infer<typeof hookArchetype>;
	presentation_format: Presentation | "text";
	seasonal_quarter: (typeof seasonalTriggers)[number][0];
	quarter_trigger_hint: string;
	offer_rung: z.infer<typeof offerRung>;
	primary_signal_id?: string;
};

function rotate<const Values extends readonly [unknown, ...unknown[]]>(
	values: Values,
	index: number,
): Values[number] {
	return values.at(index % values.length) ?? values[0];
}

export function selectSlotTicket({
	platform,
	scheduled_at,
	social_account_id,
	presentation,
	recordedHistory,
	draftedHistory,
	weekSlotIndex,
	signal,
}: {
	platform: Platform;
	scheduled_at: string;
	social_account_id: string;
	presentation: Presentation | undefined;
	recordedHistory: readonly SlotMemory[];
	draftedHistory: readonly SlotMemory[];
	weekSlotIndex: number;
	signal: FreshSignal | undefined;
}): SlotTicket {
	const accountOffset = [...social_account_id].reduce(
		(hash, character) => (Math.imul(31, hash) + character.charCodeAt(0)) >>> 0,
		0,
	);
	const rotationIndex = weekSlotIndex + accountOffset;
	const history = [...recordedHistory, ...draftedHistory];
	const hooks = history.flatMap(({ hook_archetype }) =>
		hook_archetype ? [hook_archetype] : [],
	);
	const recentSelfSelection = hooks.slice(-4).includes("self_selection");
	const hookRank = (hook: SlotTicket["hook_archetype"]) =>
		hook === hooks.at(-1) || (hook === "self_selection" && recentSelfSelection)
			? Number.POSITIVE_INFINITY
			: hooks.lastIndexOf(hook);
	const hook_archetype = recordedHistory.some(
		({ hook_archetype }) => hook_archetype,
	)
		? hookArchetypes.reduce((best, candidate) =>
				hookRank(candidate) < hookRank(best) ? candidate : best,
			)
		: rotate(hookArchetypes, rotationIndex);
	const offerIndex = recordedHistory.some(({ offer_rung }) => offer_rung)
		? history.length
		: rotationIndex;
	const recentOffer = history
		.slice(-3)
		.some(({ offer_rung }) => offer_rung && offer_rung !== "none");
	const offer_rung =
		(offerIndex + 1) % 4 === 0 && !recentOffer
			? rotate(salesRungs, Math.floor(offerIndex / 4))
			: "none";
	const month = Number(centralDate.format(new Date(scheduled_at)).slice(5, 7));
	const [seasonal_quarter, quarter_trigger_hint] = rotate(
		seasonalTriggers,
		Math.floor((month - 1) / 3),
	);
	return {
		platform,
		vertical:
			platform === "linkedin"
				? "referral_partner"
				: rotate(clinicVerticals, history.length),
		awareness_stage: rotate(awarenessStages, history.length),
		hook_archetype,
		presentation_format: presentation ?? "text",
		seasonal_quarter,
		quarter_trigger_hint,
		offer_rung,
		...(signal && { primary_signal_id: signalId(signal) }),
	};
}
const photoRotation: readonly Presentation[] = [
	"chart",
	"corridor_map",
	"lease_redline",
	"ledger",
];
const photoFormats: readonly Presentation[] = [
	...photoRotation,
	"curve_chart",
	"photo_frame",
];
const fixedPresentation = {
	text: undefined,
	video: "video",
	photo_set: "carousel",
	document: "carousel",
} as const;
type PostFormat = "photo" | keyof typeof fixedPresentation;

export function presentationMatches(
	format: PostFormat,
	presentation: Presentation,
) {
	return format === "photo"
		? photoFormats.some((candidate) => candidate === presentation)
		: fixedPresentation[format] === presentation;
}

export function selectPresentationFormat({
	recentFormats,
	format,
	hasTerritorySignals,
}: {
	recentFormats: readonly Presentation[];
	platform: Platform;
	format: PostFormat;
	hasVideoMedia: boolean;
	hasTerritorySignals: boolean;
}): Presentation | undefined {
	if (format !== "photo") return fixedPresentation[format];
	const recency = (candidate: Presentation) =>
		recentFormats.lastIndexOf(candidate);
	if (hasTerritorySignals && recency("corridor_map") === -1)
		return "corridor_map";
	const latest = recentFormats.findLast((format) =>
		photoRotation.includes(format),
	);
	const start = latest ? photoRotation.indexOf(latest) + 1 : 0;
	const cycle = [
		...photoRotation.slice(start),
		...photoRotation.slice(0, start),
	];
	return cycle.toSorted((a, b) => recency(a) - recency(b))[0];
}
