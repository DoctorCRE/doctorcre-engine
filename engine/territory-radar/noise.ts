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
