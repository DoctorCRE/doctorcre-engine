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
		/\b(?:medical|clinic|hospital|surgery center|surgical|ambulatory|urgent care|dental|dentist|physicians?|health ?care|emergency department|freestanding emergency|certificate of need)\b/i,
	],
	["mixed_use", 15, /\bmixed[- ]use\b/i],
	[
		"restaurant",
		10,
		/\b(?:restaurant|drive-(?:thru|through)|coffee|cafe|eatery|brewery|breweries|taproom)\b/i,
	],
	[
		"retail",
		15,
		/\b(?:retail|shopping center|store|grocery|outparcels?|pad site|convenience|bowling|entertainment (?:venue|center|complex)|movie theaters?|cinemas?|pickleball|amusement)\b/i,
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

const announced = /\b(?:announced|announces|plans|planned|proposed|coming)\b/i;
// Applications to volunteer, program, camp, job or grant notices are sign-ups, not development filings.
const program =
	"\\b(?:volunteers?|programs?|scholarships?|jobs?|camps?|grants?|internships?|events?|employment|fellowships?)\\b";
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
		new RegExp(
			`\\b(?:(?<!${program}\\s)application(?![^.!?;]*${program})|notice of receipt|filed|submitted|rezoning request|site plan|letter of intent)\\b`,
			"i",
		),
	],
	["land_sold", /\b(?:sold|sale closed|purchased|acquired)\b/i],
	["announced", announced],
];

// Event words name what a notice is about, while nearby words often only place or qualify a project.
const event =
	/\b(?:parades?|festivals?|(?:toy|food|coat|blood|supply) drives?|charity|fundraisers?|donat\w*|giveaways?|free(?![- ]?standing)|volunteers?|holiday|christmas|santa|registration|enrollment)\b/i;
const nearby =
	/\b(?:school|students?|football|basketball|baseball|tournaments?|police|sheriff|crash|traffic)\b/i;
const developmentAction =
	/\b(?:expan\w*|construction|develop\w*|leases?|leased|permits?|acqui\w*|(?:opens|opened|opening|(?:to|will) open)\b(?!(?:\s+\w+){0,2}\s+(?:registration|enrollment|applications?|sign-?ups?)\b)|groundbreaking|rezon\w*|site plan|acres|square feet|sold|sale|purchased)\b/i;
const proceduralWords =
	/\b(?:agenda|minutes|packets?|meetings?|notices?|public|hearings?|regular|special|workshop|city|county|council|commission|board|committee|planning|zoning|call|to|order|roll|consent|adjournment|approval|of|the|and|january|february|march|april|may|june|july|august|september|october|november|december)\b|[^\p{L}]+/giu;
const heading = /:\s*$|^\s*(?:section|article|chapter)\s+\d/i;
// Building codes number clauses three levels deep (449.2.2) or past two digits (118.4); agenda items never do.
const codeNumber = /^\s*(?:\d+\.\d+\.\d+|\d{3,}\.\d|§|sec\.\s*\d+-\d+)/i;
const codeHeading = /\b(?:(?:building|fgi) code|code of ordinances|statut\w*)/i;
const projectAction =
	/\b(?:site plan|rezon\w*|permits?|expan\w*|groundbreaking|broke ground)\b/i;

// A real project that only cites a code as context keeps its action word.
export function isCodeClause(text: string) {
	return (
		codeNumber.test(text) ||
		(codeHeading.test(text) && !projectAction.test(text))
	);
}

export function mentionsDevelopment(text: string) {
	return (
		categories.some(([, , pattern]) => pattern.test(text)) ||
		stages.some(([, pattern]) => pattern.test(text))
	);
}

export function isProcedural(text: string) {
	return text.replace(proceduralWords, "") === "";
}

export function isDevelopmentSignal({
	title,
	summary = "",
}: {
	title: string;
	summary?: string;
}) {
	const text = `${title} ${summary}`;
	if (isCodeClause(title) || heading.test(title) || isProcedural(text))
		return false;
	if (
		developmentAction.test(text) ||
		stages.some(
			([stage, pattern]) => stage !== "announced" && pattern.test(text),
		)
	)
		return true;
	if (event.test(text)) return false;
	return (
		!nearby.test(text) ||
		(announced.test(text) &&
			categories.some(([, , pattern]) => pattern.test(text)))
	);
}

const rumor =
	/\b(?:rumors?|rumored|reportedly|sources say|could be coming|might be|speculation)\b/i;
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
	changed_this_week = false,
	corroborations = 0,
	category: recordedCategory,
	stage: recordedStage,
}: {
	source: Pick<RadarSource, "adapter" | "default_confidence" | "signal_tier">;
	title: string;
	summary: string;
	changed_this_week?: boolean;
	corroborations?: number;
	category?: RadarCategory;
	stage?: RadarStage;
}): Classification {
	const text = `${title} ${summary}`;
	const preferredCategory =
		source.adapter === "shpda-http" ? "medical" : recordedCategory;
	const [category, weight] = categories.find(([name, , pattern]) =>
		preferredCategory === undefined
			? pattern.test(text)
			: name === preferredCategory,
	) ?? ["other", 0];
	const confidence =
		source.default_confidence !== "official" && rumor.test(text)
			? "rumor"
			: source.default_confidence;
	const matchedStage =
		recordedStage ?? stages.find(([, pattern]) => pattern.test(text))?.[0];
	// A press mention without an action is a personnel or event note, while an official record is itself the filing.
	const substantive =
		confidence === "official" ||
		matchedStage !== undefined ||
		developmentAction.test(text);
	const stage =
		confidence === "rumor" &&
		(matchedStage === undefined || matchedStage === "announced")
			? "rumored"
			: (matchedStage ?? (confidence === "official" ? "filed" : "announced"));
	const relevance = Math.min(
		100,
		tierBase[source.signal_tier] +
			(substantive ? weight : 0) +
			(changed_this_week ? 15 : 0) +
			(corroborations >= 2 ? 10 : 0) +
			(largeSite(text) ? 5 : 0),
	);
	return { category, stage, confidence, relevance };
}
