const ACRONYMS: ReadonlySet<string> = new Set([
	"APRN",
	"CRNA",
	"DDS",
	"DMD",
	"DNP",
	"DO",
	"FNP",
	"MD",
	"NP",
	"OD",
	"PA",
	"RN",
	"LLC",
	"PC",
	"PLLC",
	"II",
	"III",
	"IV",
	"AL",
	"FL",
	"GA",
	"LA",
	"MS",
	"TX",
	"US",
	"NE",
	"NW",
	"SE",
	"SW",
]);
const MINOR_WORDS: ReadonlySet<string> = new Set([
	"and",
	"at",
	"by",
	"for",
	"in",
	"of",
	"on",
	"the",
	"to",
]);

function titleWord(word: string, offset: number) {
	if (ACRONYMS.has(word)) return word;
	const lower = word.toLowerCase();
	if (offset > 0 && MINOR_WORDS.has(lower)) return lower;
	return lower.replace(/^\p{L}|(?<=^\p{L}['’])\p{L}/gu, (letter) =>
		letter.toUpperCase(),
	);
}

// License lists arrive in capitals; mixed case is someone's deliberate spelling.
export function naturalCase(value: string) {
	if (/\p{Ll}/u.test(value)) return value;
	return value.replace(/\p{L}[\p{L}'’]*/gu, titleWord);
}

// Outlook sends plain text, where markdown asterisks show literally.
export function withoutEmphasis(text: string) {
	return text.replace(
		/(^|[\s(["'])(\*{1,2})([\p{L}\p{N}](?:[^*\n]*[^\s*])?)\2(?=$|[\s.,;:!?)\]"'])/gmu,
		"$1$3",
	);
}

const SIGN_OFF = /^Best(?: regards)?,[ \t]*(?:\n[ \t]*(.*?)[ \t]*)?$/;

// Outlook appends the partner's own signature when it sends.
function isPartnerSignOff(paragraph: string, partner: string) {
	const match = SIGN_OFF.exec(paragraph);
	return match !== null && (match[1] ?? "") === partner.trim();
}

export function plainBody(body: string, partner: string) {
	return withoutEmphasis(body.trim())
		.split(/\n{2,}/)
		.filter((paragraph) => !isPartnerSignOff(paragraph, partner))
		.join("\n\n");
}
