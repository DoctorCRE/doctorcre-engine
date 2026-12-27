import { sql } from "kysely";
import type { RadarAdapter, RadarItem } from "../../shared/territory-radar.ts";

export const codeClause =
	/^\s*(?:§|sec\.?\s*\d+-\d+\b|\d+\.\d+\.\d+|\d{3,}\.\d+)/i;
const listPrefix = /^\s*(?:\d{1,2}(?:\.\d{1,2})?|[a-z])[.)]\s+/i;

const meetingWords =
	"(?:(?:regular|special|joint|public|work|workshop|session|city|county|town|village|planning|zoning|and|of|the|adjustment|commission(?:ers)?|council|board|committee|authority)\\s+)*";
const bodyNouns = "(?:board|commission|council|committee|authority)s?";
const month = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
const meetingDate = `(?:${month}\\s+\\d{1,2},?\\s+\\d{4}|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/-]\\d{1,2}[/-]\\d{2,4})`;
const headingPrefix = "^\\s*(?:(?:\\d+(?:\\.\\d+)*|[a-z])[.)]?\\s+)?";
const genericHeading = new RegExp(
	`${headingPrefix}(?:(?:[a-z]+\\s+){0,3}${bodyNouns}\\s+)?${meetingWords}(?:meeting|agenda|minutes|packet|pdf|notice|document)s?(?:\\s+(?:agenda|minutes|packet))*(?:(?:\\s*[-–—:,]\\s*|\\s+)${meetingDate})?\\s*:?\\s*$`,
	"i",
);
const dateOnlyTitle = new RegExp(`${headingPrefix}${meetingDate}\\s*$`, "i");
const ordinanceClause =
	/^\s*\d{1,3}[.)]?\s+(?:(?:failure to|discharges? of|violations?|penalt(?:y|ies)|enforcement|prohibited|unlawful|severability|repeal)\b|[^:]*\bshall\b)/i;

/** Building-code clauses, ordinance text and bare meeting links with nothing under them describe no development. */
export function structuralNoise({
	title,
	summary,
}: {
	title: string;
	summary?: string | undefined;
}) {
	return (
		codeClause.test(title.replace(listPrefix, "")) ||
		genericHeading.test(title) ||
		dateOnlyTitle.test(title) ||
		ordinanceClause.test(title) ||
		(/:\s*$/.test(title) && !summary?.trim())
	);
}

const structuredSources = [
	"nwfwmd-notices-of-receipt",
	"fdep-erp-nwd",
	"floridagio-cadastral",
];
const wasteService =
	/(?:dumpsters?|solid[- ]waste|waste[- ](?:services?|management)|(?:garbage|trash) collection|sanitation|wreckers?|towing)/;
const unrelated = new RegExp(
	[
		/\b(?:sports? (?:results?|scores?|roundup)|standouts?|scoreboard|touchdowns?|football|basketball|baseball|softball|volleyball|playoffs?|championships?|athletes? of the (?:week|month)|students? of the (?:week|month|year)|honor roll|(?:school|student|teacher) awards?|obituar(?:y|ies)|passed away|funeral services?|arrests?|arrested|charged with|crime|suspects?|shootings?|robber(?:y|ies)|burglary|homicide|sheriff[’']s office|office hours|holiday hours|open late|opens? after (?:a )?(?:crash|accident)|lottery ticket|opens? applications|job openings?|opens? (?:an? )?investigation|minutes of|click here|view agenda|meeting calendar)\b/
			.source,
		/\b(?:save\s+\$\d+|\d+%\s*off|coupons?|promo code|price drop|deal of the day|dentist[- ]approved|doctor[- ]recommended|toothbrush(?:es)?|shop now)\b/
			.source,
		String.raw`\b(?:certificate of need(?:\s+application)?|permits?)(?:\s+for\s+|\s*:\s*)(?:(?:a|an|the)\s+)?${wasteService.source}\b`,
		String.raw`\b${wasteService.source}(?:\s+department)?\s+(?:franchise|permits?|(?:requests?|seeks?|application for)\s+(?:a\s+)?certificate of need)\b`,
	].join("|"),
	"i",
);
const propertyUse =
	/\b(?:medical|clinics?|hospitals?|health ?care|health (?:center|pavilion)|emergency department|surgical center|dental|dentist(?:s|ry)?|dialysis|ambulatory|surgery center|urgent care|certificate of need|mixed[- ]use|restaurants?|drive[- ](?:thru|through)|coffee|cafe|eatery|brewer(?:y|ies)|taproom|retail|shopping center|stores?|market|grocery|outparcels?|pad site|bowling|cinema|entertainment venue|movie theater|hotels?|inn|motel|resort|apartments?|multi-?family|townhomes?|townhouses?|condos?|condominiums?|subdivision|dwelling units|residential units|industrial|warehouses?|distribution center|manufacturing|flex space|logistics|offices?(?! of (?:the )?(?:mayor|governor|sheriff|commissioner))|commercial|(?:project|development) (?:withdrawn|denied|cancell?ed)\W+permit [a-z0-9]+-\d+|tower|marina|hangar|interchange|sewer|water main|stormwater facility|lift station|bridge|land sale|parcels?|\d[\d,.]* acres?)\b/i;
const developmentEvent =
	/\b(?:site plan|site preview|pre-application|(?:technical|concept|development) review|public hearing|rezon(?:e|ing)|zoning (?:request|change)|application|letter of intent|filed|filings?|submitted|approved|approves|approval|propos(?:ed|es to)|asks to|planned|plans (?:to build|a new)|coming to|construction|constructs?|groundbreaking|(?:broke|breaks?|breaking) ground|permits?|permitted|expands?|expanding|expansion|relocat(?:e[sd]?|ing|ion)|opens?|opened|opening|builds?|redevelopment|development(?! (?:board|committee|authority|commission|calendar|office|agenda))|adds? (?:an? |a second |another |a new )?location|renovation|widening|upgrade|leased?|acquired|purchased|bought|sold|sells?|land sale|sale closed|withdrawn|denied|(?:project|development|application|permit|proposal) (?:has been |was |is )?cancell?ed|cancell?ed (?:project|development|application|permit|proposal)|rumored (?:site|location|opening)|(?:lanes|site|location) rumored)\b/i;

const openHouse = /\bopen house\b/i;
const communityEvent =
	/\b(?:(?:school|community) open house|open house for (?:the )?(?:school|community|students))\b/i;
const projectAction =
	/\b(?:approved|approves|approval|permits?|permitted|rezon(?:ed?|ing)|site plan|groundbreaking|construction|certificate of need|expansion|building|built|leased?|sale|sold|opening|opens)\b/i;

const archiveAgeDays = 365;
const dayMs = 86_400_000;
const monthNames = [
	"jan(?:uary)?",
	"feb(?:ruary)?",
	"mar(?:ch)?",
	"apr(?:il)?",
	"may",
	"jun(?:e)?",
	"jul(?:y)?",
	"aug(?:ust)?",
	"sep(?:t(?:ember)?)?",
	"oct(?:ober)?",
	"nov(?:ember)?",
	"dec(?:ember)?",
];
const monthPrefixes = monthNames.map((name) => name.slice(0, 3));
const dateSpace = String.raw`[ \t\r\n\f\v\u00a0]`;
const calendarDate = new RegExp(
	String.raw`(?<![a-z0-9_])(${monthNames.join("|")})\.?${dateSpace}+([0-9]{1,2})(?:,${dateSpace}*|${dateSpace}+)((?:19|20)[0-9]{2})(?![a-z0-9_])`,
	"gi",
);

function latestCalendarDate(text: string) {
	let latest: number | undefined;
	for (const [, month, day, year] of text.matchAll(calendarDate)) {
		const date = new Date(
			Date.UTC(
				Number(year),
				monthPrefixes.indexOf(month?.slice(0, 3).toLowerCase() ?? ""),
				Number(day),
			),
		);
		if (date.getUTCDate() === Number(day))
			latest = Math.max(latest ?? date.getTime(), date.getTime());
	}
	return latest;
}

type Evidence = Pick<RadarItem, "title"> &
	Partial<Pick<RadarItem, "summary" | "source_id" | "relevance">> & {
		adapter?: RadarAdapter;
		confidence?: RadarItem["confidence"] | undefined;
		published_at?: RadarItem["published_at"] | undefined;
		detected_at?: string | undefined;
	};

function staleArchive(
	{ confidence, published_at, detected_at }: Evidence,
	text: string,
) {
	if (confidence === "official") return false;
	const detected =
		detected_at === undefined ? Date.now() : Date.parse(detected_at);
	if (published_at != null)
		return Date.parse(published_at) < detected - archiveAgeDays * dayMs;
	const latest = latestCalendarDate(text);
	return (
		latest !== undefined &&
		latest < (Math.floor(detected / dayMs) - archiveAgeDays) * dayMs
	);
}

export function hasDevelopmentEvidence(item: Evidence) {
	if (item.relevance !== undefined && item.relevance <= 0) return false;
	if (
		item.confidence === "official" &&
		(item.adapter === "arcgis-rest" ||
			item.adapter === "nwfwmd-json" ||
			structuredSources.includes(item.source_id ?? ""))
	)
		return true;
	const text = `${item.title} ${item.summary ?? ""}`;
	return (
		!structuralNoise(item) &&
		!unrelated.test(text) &&
		propertyUse.test(text) &&
		(openHouse.test(text)
			? projectAction.test(text) && !communityEvent.test(text)
			: developmentEvent.test(text)) &&
		!staleArchive(item, text)
	);
}

// PostgreSQL spells the JavaScript word boundary \y.
const pgPattern = (pattern: RegExp) => pattern.source.replaceAll("\\b", "\\y");
// Date.parse compares at millisecond precision. Text dates roll from a valid month start before the day is checked.
export function radarItemEvidence(alias: "i" | "e") {
	const col = (name: string) => sql.ref(`${alias}.${name}`);
	const text = sql`(${col("title")} || ' ' || ${col("summary")})`;
	const detectedUtc = sql`(${col("detected_at")} at time zone 'UTC')`;
	const currentReport = sql`case
	when ${col("confidence")} = 'official' then true
	when ${col("published_at")} is not null then
		date_trunc('milliseconds', ${col("published_at")} at time zone 'UTC') >=
		date_trunc('milliseconds', ${detectedUtc}) - make_interval(days => ${archiveAgeDays})
	else coalesce((
		select max(candidate) filter (where extract(day from candidate) = parts[2]::int)
		from regexp_matches(${text} collate "C", ${calendarDate.source}, 'gi') as dates(parts)
		cross join lateral (
			select make_date(parts[3]::int, array_position(${monthPrefixes}::text[], left(lower(parts[1]), 3)), 1)
				+ (parts[2]::int - 1) as candidate
		) as calendar
	) >= ${detectedUtc}::date - ${archiveAgeDays}::int, true)
end`;
	return sql`${col("relevance")} > 0 and ${col("stage")} <> 'withdrawn' and (
	(${col("confidence")}='official' and ${col("source_id")} = any(${structuredSources}::text[])) or (
		${text} ~* ${pgPattern(propertyUse)} and
		case when ${text} ~* ${pgPattern(openHouse)}
			then ${text} ~* ${pgPattern(projectAction)} and ${text} !~* ${pgPattern(communityEvent)}
			else ${text} ~* ${pgPattern(developmentEvent)} end
		and ${text} !~* ${pgPattern(unrelated)}
		and ${col("title")} !~* ${pgPattern(genericHeading)} and ${col("title")} !~* ${pgPattern(dateOnlyTitle)}
		and ${col("title")} !~* ${pgPattern(ordinanceClause)}
		and regexp_replace(${col("title")}, ${pgPattern(listPrefix)}, '', 'i') !~* ${pgPattern(codeClause)}
		and (${col("title")} !~ ':\\s*$' or trim(${col("summary")}) <> '')
		and ${currentReport}
	)
)`;
}
export const radarEvidence = sql`${radarItemEvidence("i")}
	and not exists (select from next.territory_radar_item retired where retired.story_key=i.story_key
		and retired.stage='withdrawn' and retired.confidence <> 'rumor' and retired.relevance>0)`;
export const activeRadar = sql`${radarEvidence} and i.confidence <> 'rumor'`;
