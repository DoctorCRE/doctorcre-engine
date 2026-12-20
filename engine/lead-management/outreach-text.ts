import { createHash } from "node:crypto";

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

export const OUTREACH_SUBJECT_MAX = 200;
export const OUTREACH_BODY_MAX = 4000;

const PLACEHOLDER_PATTERNS = [
	/\{\{[\s\S]*?\}\}/,
	/\[[^\]\n]{1,60}\]/,
	/<(?:first[_ ]?name|last[_ ]?name|practice[_ ]?name|city|county|state|date|name|company|phone|email|link|insert\b[^>\n]{0,40})>/i,
	/\b(?:TBD|TODO|FIXME|PLACEHOLDER)\b/,
];

// Keep retired brokerage branding out of fresh DoctorCRE outreach copy.
const BROKERAGE_CONFLATION =
	/\bcarr\s+(?:healthcare|realty|commercial)\b|\bcarr\.us\b/i;

export function outreachBodySha256(body: string) {
	return createHash("sha256").update(body).digest("hex");
}

export type OutreachDraftValidation =
	| { ok: true; subject: string; body: string; body_sha256: string }
	| {
			ok: false;
			reason:
				| "invalid_chars"
				| "empty_subject"
				| "empty_body"
				| "subject_too_long"
				| "body_too_long"
				| "placeholder"
				| "brokerage_conflation";
	  };

function hasPlaceholder(text: string) {
	return PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(text));
}

function hasBrokerageConflation(text: string) {
	return /\bCARR\b/.test(text) || BROKERAGE_CONFLATION.test(text);
}

export function validateOutreachDraft(
	draft: { subject: string; body: string },
	partner = "",
): OutreachDraftValidation {
	if (
		draft.subject.includes("\0") ||
		draft.body.includes("\0") ||
		/[\r\n]/.test(draft.subject)
	)
		return { ok: false, reason: "invalid_chars" };
	const subject = withoutEmphasis(draft.subject).trim();
	const body = plainBody(draft.body, partner);
	if (!subject) return { ok: false, reason: "empty_subject" };
	if (!body) return { ok: false, reason: "empty_body" };
	if (subject.length > OUTREACH_SUBJECT_MAX)
		return { ok: false, reason: "subject_too_long" };
	if (body.length > OUTREACH_BODY_MAX)
		return { ok: false, reason: "body_too_long" };
	if (hasPlaceholder(subject) || hasPlaceholder(body))
		return { ok: false, reason: "placeholder" };
	if (hasBrokerageConflation(subject) || hasBrokerageConflation(body))
		return { ok: false, reason: "brokerage_conflation" };
	return { ok: true, subject, body, body_sha256: outreachBodySha256(body) };
}
