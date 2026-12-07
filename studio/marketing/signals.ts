import { z } from "zod";
import { postTextLinks } from "../../engine/marketing/identifier-scan.ts";

const text = z.string().trim().min(1);
const httpsUrl = z.url({ protocol: /^https$/ });
const timestamp = z.iso.datetime({ offset: true });
const spikeKeyPattern = /^[a-f0-9]{64}$/;

export const territorySignal = z.strictObject({
	corridor: text,
	category: text,
	stage: text,
	confidence: z.enum(["official", "reported", "rumor"]),
	relevance: z.number().min(0).max(100),
	title: text,
	summary: text,
	source_url: httpsUrl,
	detected_at: timestamp,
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

const categoryWeight = new Map([
	["healthcare", 24],
	["retail", 16],
	["mixed use", 12],
	["office", 8],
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
	if (url?.protocol !== "https:") return undefined;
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
			links,
			idea,
			citation_sources,
		} = parsed.data;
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
	return { topics, sources };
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
				corridor: first.corridor,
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
		...territory.map((signal) => ({
			signal: { ...signal, source_type: "territory" } satisfies FreshSignal,
			score:
				signal.relevance +
				confidenceWeight[signal.confidence] +
				weight(signal.category) +
				recency(signal.detected_at, clock),
			title: signal.title,
			source: signal.source_url,
		})),
		...external.map((signal) => ({
			signal: { ...signal, source_type: "external" } satisfies FreshSignal,
			score: 45 + weight(signal.category) + recency(signal.published_at, clock),
			title: signal.title,
			source: signal.url,
		})),
		...spikes.map((signal) => ({
			signal: { ...signal, source_type: "spike" } satisfies FreshSignal,
			score: 45 + recency(`${signal.month}-01`, clock),
			title: signal.signal,
			source: signal.spike_key,
		})),
	];
	const { topics, sources } = recentKeys(recentPosts);
	const fresh_signals: FreshSignal[] = [];
	for (const { signal, title, source } of candidates.sort(
		(a, b) => b.score - a.score,
	)) {
		const topic = normalized(title);
		const key = sourceKey(source);
		if (topics.has(topic) || (key && sources.has(key))) continue;
		if (key) sources.add(key);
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
]);
type Presentation = z.infer<typeof presentation>;
const photoFormats: readonly Presentation[] = [
	"chart",
	"corridor_map",
	"lease_redline",
	"ledger",
] as const;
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
	platform: "linkedin" | "instagram" | "facebook" | "x";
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
		presentationMatches("photo", format),
	);
	const start = latest ? photoFormats.indexOf(latest) + 1 : 0;
	const cycle = [...photoFormats.slice(start), ...photoFormats.slice(0, start)];
	return cycle.toSorted((a, b) => recency(a) - recency(b))[0];
}
