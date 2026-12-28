import { hasDevelopmentEvidence } from "../../engine/territory-radar/noise.ts";
import type {
	RadarCategory,
	RadarIngestItem,
	RadarSource,
	RadarStage,
} from "../../shared/territory-radar.ts";

const categories: readonly [RadarCategory, number, RegExp][] = [
	[
		"medical",
		30,
		/\b(?:medical|clinics?|hospitals?|surgery center|surgical|ambulatory|urgent care|dental|dentists?|dialysis|physicians?|health ?care|emergency department|freestanding emergency)\b/i,
	],
	["mixed_use", 15, /\bmixed[- ]use\b/i],
	[
		"restaurant",
		10,
		/\b(?:restaurant|drive-(?:thru|through)|coffee|cafe|eatery|brewery|breweries|taprooms?|brewpub)\b/i,
	],
	[
		"retail",
		15,
		/\b(?:retail|shopping center|store|grocery|outparcels?|pad site|convenience|bowling|entertainment (?:venue|center|complex)|movie theat(?:er|re)s?|cinemas?|pickleball|amusement)\b/i,
	],
	["hospitality", 5, /\b(?:hotel|motel|resort|inn|short-term rental)\b/i],
	[
		"multifamily",
		5,
		/\b(?:apartments?|multi-?family|townhomes?|townhouses?|condominiums?|condos?|subdivision|dwelling units|residential units)\b/i,
	],
	[
		"industrial",
		5,
		/\b(?:industrial|warehouse|distribution|manufacturing|flex space|logistics)\b/i,
	],
	["office", 15, /\boffices?\b/i],
	[
		"infrastructure",
		5,
		/\b(?:widening|interchange|sewer|water main|stormwater facility|lift station|bridge)\b/i,
	],
	[
		"land_sale",
		10,
		/\b(?:\d[\d,]*(?:\.\d+)?\s+acres\b[^.!?]*\b(?:sale|sold|purchase|purchased|bought)|land sale)\b/i,
	],
];

const stages: readonly [RadarStage, RegExp][] = [
	["withdrawn", /\b(?:withdrawn|withdraws|denied|denies)\b/i],
	[
		"under_construction",
		/\b(?:under construction|groundbreaking|broke ground|breaks ground)\b/i,
	],
	["permitted", /\b(?:permit issued|permitted)\b/i],
	["approved", /\b(?:approved|approves|approval granted)\b/i],
	[
		"hearing_scheduled",
		/\b(?:public hearing|hearing scheduled|first reading|second reading)\b/i,
	],
	[
		"pre_application",
		/\b(?:pre-app(?:lication)?|site preview|technical review|concept review)\b/i,
	],
	[
		"filed",
		/\b(?:application|notice of receipt|filed|submitted|rezoning request|site plan|letter of intent)\b/i,
	],
	["land_sold", /\b(?:sold|sale closed|purchased|acquired)\b/i],
	["announced", /\b(?:announced|announces|plans|planned|proposed|coming)\b/i],
];

const rumor =
	/\b(?:rumors?|rumored|reportedly|sources say|could be coming|might be|speculation)\b/i;
const municipalNotice =
	/\b(?:(?:certificate of need|permits?|licenses?)\s+for\s+(?:an?\s+)?(?:dumpsters?|solid[- ]waste|alcohol|liquor|noise|signs?)|(?:dumpster|solid[- ]waste|alcohol(?:ic beverage)?|liquor|noise|sign)\s+(?:service|franchise|permits?|licenses?))\b/i;
const tierBase = { 1: 40, 2: 35, 3: 25, 4: 15, 5: 10 };

function largeSite(text: string) {
	for (const [, amount = "", unit] of text.matchAll(
		/\b(\d[\d,]*(?:\.\d+)?)\s*(acres?|sq\.?\s*ft|square feet|sf)\b/gi,
	)) {
		const minimum = unit?.toLowerCase().startsWith("acre") ? 5 : 10_000;
		if (Number(amount.replaceAll(",", "")) >= minimum) return true;
	}
	return false;
}

type Classification = Pick<
	RadarIngestItem,
	"category" | "stage" | "confidence" | "relevance"
>;

export function classifySignal({
	source,
	title,
	summary,
	published_at,
	detected_at,
	changed_this_week = false,
	corroborations = 0,
	category: recordedCategory,
	stage: recordedStage,
}: {
	source: Pick<RadarSource, "adapter" | "default_confidence" | "signal_tier">;
	title: string;
	summary: string;
	published_at?: string | undefined;
	detected_at?: string;
	changed_this_week?: boolean;
	corroborations?: number;
	category?: RadarCategory;
	stage?: RadarStage;
}): Classification {
	const text = `${title} ${summary}`;
	const preferredCategory =
		source.adapter === "shpda-http" ? "medical" : recordedCategory;
	const [category, weight] = categories.find(([name, , pattern]) => {
		if (name === "medical" && municipalNotice.test(title)) return false;
		if (preferredCategory !== undefined) return name === preferredCategory;
		if (name === "medical" && source.adapter === "rss" && title.includes(";"))
			return text.split(";").some((story) => {
				const headline = story.replace(/\bhealth ?care access\b/gi, "");
				return (
					pattern.test(headline) && hasDevelopmentEvidence({ title: headline })
				);
			});
		return pattern.test(text);
	}) ?? ["other", 0];
	const confidence =
		source.default_confidence !== "official" && rumor.test(text)
			? "rumor"
			: source.default_confidence;
	const matchedStage =
		recordedStage ?? stages.find(([, pattern]) => pattern.test(text))?.[0];
	const stage =
		confidence === "rumor" &&
		(matchedStage === undefined || matchedStage === "announced")
			? "rumored"
			: (matchedStage ?? (confidence === "official" ? "filed" : "announced"));
	const relevance = !hasDevelopmentEvidence({
		title,
		summary,
		published_at,
		detected_at,
		confidence,
		adapter: source.adapter,
	})
		? 0
		: Math.min(
				100,
				tierBase[source.signal_tier] +
					weight +
					(changed_this_week ? 15 : 0) +
					(corroborations >= 2 ? 10 : 0) +
					(largeSite(text) ? 5 : 0),
			);
	return { category, stage, confidence, relevance };
}
