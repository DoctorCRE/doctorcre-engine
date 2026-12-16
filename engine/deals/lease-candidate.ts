import { z } from "zod";
import {
	leaseDocumentKinds,
	versionsExistingLease,
} from "../../shared/lease-review.ts";
import { isCalendarDate } from "../calendar-date.ts";
import { groundField } from "./evidence-grounding.ts";

const termFields = [
	"executed_on",
	"commencement_on",
	"commencement_estimate_on",
	"delivery_on",
	"expiration_on",
	"rent_starts_on",
	"rent_days_after_delivery",
	"term_months",
	"rent_per_sf_yr",
	"nnn_per_sf_yr",
	"premises_address",
	"suite_label",
] as const;
const optionFields = [
	"option_kind",
	"option_notice_on",
	"option_notice_days_before_expiration",
	"option_window_opens_on",
	"option_window_closes_on",
	"option_terms",
] as const;
const documentKind = z.enum(leaseDocumentKinds);
const optionKind = z.enum(["renewal", "expansion", "early_termination"]);
type TermField = (typeof termFields)[number];
type OptionField = (typeof optionFields)[number];

export const leaseReading = z.strictObject({
	field: z.enum([
		"document_type",
		"signature",
		"draft",
		...termFields,
		...optionFields,
	]),
	value: z.string(),
	option_number: z.number().optional(),
	page: z.number(),
	start: z.number(),
	end: z.number(),
	method: z.enum(["pdf_text", "structured_extraction"]),
	confidence: z.number().optional(),
});
type LeaseReading = z.infer<typeof leaseReading>;
type LeaseField = LeaseReading["field"];
type Citation = Pick<LeaseReading, "page" | "start" | "end" | "method">;
type CitedValue = { value: string; citations: Citation[] };
export type FieldValue =
	| ({ status: "found" } & CitedValue)
	| { status: "missing" }
	| { status: "contradictory"; values: CitedValue[] };

type Source = { pages: readonly string[]; readings: readonly LeaseReading[] };
type GroundedReading = Omit<LeaseReading, "confidence">;
export type GroundedEvidence = {
	readings: GroundedReading[];
	problems: string[];
};
type Document = { document_id: string; sha256: string };
export type LeaseCandidate = Document & {
	document_type: z.infer<typeof documentKind>;
	executed: boolean;
	terms: Record<TermField, FieldValue>;
	options: {
		number: number;
		kind: FieldValue;
		notice_on: FieldValue;
		notice_days_before_expiration: FieldValue;
		window_opens_on: FieldValue;
		window_closes_on: FieldValue;
		terms: FieldValue;
	}[];
	problems: string[];
	savable: boolean;
};

const months = [
	"january",
	"february",
	"march",
	"april",
	"may",
	"june",
	"july",
	"august",
	"september",
	"october",
	"november",
	"december",
];

function isoDay(year: string, month: string, day: string) {
	const value = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
	return year !== "0000" && isCalendarDate(value) ? value : undefined;
}

export function dateOf(value: string) {
	if (isCalendarDate(value) && !value.startsWith("0000-")) return value;
	const numeric = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
	if (numeric) {
		const [, month = "", day = "", year = ""] = numeric;
		return isoDay(year, month, day);
	}
	const named = /^([a-z]+) (\d{1,2}),[ \t]+(\d{4})$/i.exec(value);
	if (!named) return;
	const [, name = "", day = "", year = ""] = named;
	const month = months.indexOf(name.toLowerCase()) + 1;
	if (month) return isoDay(year, String(month), day);
}

const integerOf = (value: string, min: number) =>
	/^\d+$/.test(value) && Number(value) >= min && Number(value) <= 2147483647
		? String(Number(value))
		: undefined;

function moneyOf(value: string) {
	const amount = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(value);
	if (!amount) return;
	const [, whole, cents = ""] = amount;
	return `${Number(whole)}.${cents.padEnd(2, "0")}`;
}

const storedText = (value: string) =>
	value && !value.includes("\0") ? value : undefined;
const normalizedKind = (value: string) => {
	const kind = optionKind.safeParse(value.toLowerCase().replace(/[ -]+/g, "_"));
	return kind.success ? kind.data : undefined;
};

const values: Record<LeaseField, (value: string) => string | undefined> = {
	document_type: (value) => documentKind.safeParse(value).data,
	draft: (value) => (value === "draft" ? value : undefined),
	signature: (value) => (/^(landlord|tenant)$/.test(value) ? value : undefined),
	executed_on: dateOf,
	commencement_on: dateOf,
	commencement_estimate_on: dateOf,
	delivery_on: dateOf,
	expiration_on: dateOf,
	rent_starts_on: dateOf,
	rent_days_after_delivery: (value) => integerOf(value, 0),
	term_months: (value) => integerOf(value, 1),
	rent_per_sf_yr: moneyOf,
	nnn_per_sf_yr: moneyOf,
	premises_address: storedText,
	suite_label: storedText,
	option_kind: normalizedKind,
	option_notice_on: dateOf,
	option_notice_days_before_expiration: (value) => integerOf(value, 0),
	option_window_opens_on: dateOf,
	option_window_closes_on: dateOf,
	option_terms: storedText,
};

const labels = new Map<string, TermField>([
	["execution date", "executed_on"],
	["date of execution", "executed_on"],
	["commencement date", "commencement_on"],
	["lease commencement date", "commencement_on"],
	["confirmed commencement date", "commencement_on"],
	["actual commencement date", "commencement_on"],
	["delivery date", "delivery_on"],
	["possession date", "delivery_on"],
	["date of possession", "delivery_on"],
	["rent start date", "rent_starts_on"],
	["rent start", "rent_starts_on"],
	["expiration date", "expiration_on"],
	["rent commencement date", "rent_starts_on"],
	["rent commencement", "rent_starts_on"],
	["rent days after delivery", "rent_days_after_delivery"],
	["term", "term_months"],
	["base rent", "rent_per_sf_yr"],
	["nnn", "nnn_per_sf_yr"],
	["operating expenses", "nnn_per_sf_yr"],
	["premises", "premises_address"],
	["suite", "suite_label"],
]);
const optionLabels = new Map<string, OptionField>([
	["kind", "option_kind"],
	["notice date", "option_notice_on"],
	["notice", "option_notice_on"],
	["window opens", "option_window_opens_on"],
	["window closes", "option_window_closes_on"],
	["notice days before expiration", "option_notice_days_before_expiration"],
	["terms", "option_terms"],
]);
const title =
	/^[ \t]*(LEASE(?: AGREEMENT)?|(?:[A-Z\d-]+[ \t]+){0,2}AMENDMENT(?:[ \t]+TO(?:[ \t]+THE)?[ \t]+LEASE(?: AGREEMENT)?)?|(?:LEASE[ \t]+)?COMMENCEMENT[ \t]+(?:DATE[ \t]+)?(?:LETTER|AGREEMENT|CERTIFICATE)|(?:TENANT[ \t]+)?ESTOPPEL(?:[ \t]+CERTIFICATE)?|LETTER OF INTENT)[ \t]*\r?$/dgim;
const draftTitle =
	/^[ \t]*(DRAFT(?:[ \t]+[^\r\n]+)?|UNEXECUTED|UNSIGNED)[ \t]*\r?$/dgim;
export const estimated =
	/\b(?:estimat(?:e|ed)|project(?:ed|ion)|anticipat(?:ed|ion)|unconfirmed|tentative|approximate|expected|proposed|subject to confirmation|on or about)\b/i;

function documentType(heading: string) {
	if (heading === "LETTER OF INTENT") return "loi";
	if (heading.includes("AMENDMENT")) return "amendment";
	if (heading.includes("COMMENCEMENT")) return "commencement_letter";
	if (heading.includes("ESTOPPEL")) return "estoppel";
	return "lease";
}

const signature =
	/^[ \t]*((LANDLORD|TENANT):[^\r\n]*\r?\n[ \t]*By:[ \t]*([^\r\n]*?))[ \t]*\r?$/dgim;
const labeled = /^[ \t]*([^:\s][^:\r\n]*):[ \t]*([^\r\n]*?)[ \t]*\r?$/dgim;

function namedSignature(text: string) {
	const parts = text.replace(/^\/s\/[ \t]*/i, "").split(",");
	return parts.length <= 2 && parts.every((part) => signerPart(part.trim()));
}

function signerPart(name: string) {
	if (!/^\p{L}[\p{L}\p{M}.'’ -]+$/u.test(name)) return false;
	const words = name.toLowerCase().replaceAll(".", "").replace(/ +/g, " ");
	return !/\b(?:tbd|tba|pending|placeholder|unsigned|none|not signed|not applicable|to be|signature|sign here|print name)\b|^(?:na|name|x+)$/.test(
		words,
	);
}

export function leaseReadingsOf(pages: readonly string[]): LeaseReading[] {
	return pages.flatMap((text, page) => {
		const readings: LeaseReading[] = [];
		for (const match of text.matchAll(title)) {
			const heading = match[1];
			const span = match.indices?.[1];
			if (span && heading)
				readings.push(
					pdfReading(
						"document_type",
						documentType(heading.toUpperCase()),
						page,
						span,
					),
				);
		}
		for (const match of text.matchAll(draftTitle)) {
			const span = match.indices?.[1];
			if (span) readings.push(pdfReading("draft", "draft", page, span));
		}
		for (const match of text.matchAll(signature)) {
			const span = match.indices?.[1];
			if (span && match[2] && match[3] && namedSignature(match[3]))
				readings.push(
					pdfReading("signature", match[2].toLowerCase(), page, span),
				);
		}
		for (const match of text.matchAll(labeled)) {
			const span = match.indices?.[2];
			if (match[1] && match[2] && span) {
				const reading = labeledReading(
					match[1].trimEnd().toLowerCase(),
					match[2],
					page,
					span,
				);
				if (reading) readings.push(reading);
			}
		}
		return readings.sort((left, right) => left.start - right.start);
	});
}

function pdfReading(
	field: LeaseField,
	value: string,
	page: number,
	[start, end]: [number, number],
): LeaseReading {
	return { field, value, page, start, end, method: "pdf_text" };
}

function labeledReading(
	label: string,
	text: string,
	page: number,
	span: [number, number],
): LeaseReading | undefined {
	const option = /^option (\d+) (.+)$/.exec(label);
	if (option) {
		let field = optionLabels.get(option[2] ?? "");
		const offset = /^([0-9]+) days? before (?:lease )?expiration$/i.exec(
			text,
		)?.[1];
		if (field === "option_notice_on" && offset)
			field = "option_notice_days_before_expiration";
		const number = Number(option[1]);
		const value = field && values[field](offset ?? text);
		if (field && value && validOptionNumber(number))
			return { ...pdfReading(field, value, page, span), option_number: number };
		return;
	}
	const field =
		label.includes("commencement") && estimated.test(label)
			? "commencement_estimate_on"
			: labels.get(label);
	if (field) return termReading(field, text, page, span);
}

function termReading(
	field: TermField,
	text: string,
	page: number,
	span: [number, number],
) {
	let raw = text;
	if (field === "commencement_on" && estimated.test(text))
		field = "commencement_estimate_on";
	if (field === "commencement_estimate_on") {
		const citedDates = [...text.matchAll(calendarDates)];
		const [first] = citedDates;
		if (citedDates.length !== 1 || !first) return;
		raw = first[0];
	}
	if (field === "rent_starts_on" || field === "rent_days_after_delivery") {
		const days = /^(\d+)(?: days? after delivery)?$/i.exec(text);
		if (days?.[1]) {
			field = "rent_days_after_delivery";
			raw = days[1];
		}
	}
	if (field === "term_months") {
		const term = /^(\d+)(?:[ \t]+(months?|years?))?$/i.exec(text);
		if (!term) return;
		raw = String(
			Number(term[1]) * (term[2]?.toLowerCase().startsWith("year") ? 12 : 1),
		);
	}
	if (field === "rent_per_sf_yr" || field === "nnn_per_sf_yr") {
		const amount =
			/^\$?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)(?:[ \t]*\/[ \t]*|[ \t]+per[ \t]+)(?:sf|square foot)(?:[ \t]*\/[ \t]*|[ \t]+per[ \t]+)(?:yr|year)$/i.exec(
				text,
			);
		if (!amount?.[1]) return;
		raw = amount[1].replaceAll(",", "");
	}
	const value = values[field](raw);
	if (value !== undefined) return pdfReading(field, value, page, span);
}

const validOptionNumber = (value: number | undefined): value is number =>
	value !== undefined && Number.isInteger(value) && value > 0 && value <= 32767;

export const calendarDates =
	/\b(?:\d{4}-\d\d-\d\d|\d\d\/\d\d\/\d{4}|[a-z]+ \d{1,2},[ \t]+\d{4})\b/gi;
const rate =
	/(?<![\d.,])\$?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)(?:[ \t]*\/[ \t]*|[ \t]+(?:per[ \t]+)?)(?:rentable[ \t]+)?(?:sf|sq\.?[ \t]*ft|square foot|rsf|psf)\b\.?/dgi;
const yearly =
	/^(?:[ \t]*\/[ \t]*|[ \t]+(?:per[ \t]+)?)(?:yr|year|annual(?:ly)?|annum)\b/i;

function supportsRate(
	quote: string,
	line: string,
	offset: number,
	value: string,
) {
	const exact = /^\$?[\d,]+(?:\.\d{1,2})?$/.test(quote);
	const end = offset + quote.length;
	for (const match of line.matchAll(rate)) {
		const amount = match[1];
		const span = match.indices?.[1];
		if (!span || span[0] < offset || span[1] > end) continue;
		if (!amount || moneyOf(amount.replaceAll(",", "")) !== value) continue;
		const unitEnd = match.index + match[0].length;
		if (!exact && unitEnd > end) continue;
		const after = line.slice(unitEnd, exact ? undefined : end);
		if (yearly.test(after)) return true;
		const before = line.slice(exact ? 0 : offset, match.index);
		if (
			/\bannual\b[^$\d\n]*$/i.test(before) &&
			!/^[ \t/]*(?:per )?(?:mo|month|monthly)\b/i.test(after)
		)
			return true;
	}
	return false;
}

const smallNumbers =
	"zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
		" ",
	);
const tens = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const duration = new RegExp(
	String.raw`\b(\d+|(?:${tens.join("|")})(?:[ -](?:${smallNumbers.slice(1, 10).join("|")}))?|${smallNumbers.join("|")})\b(?:\s*\((\d+)\))?(?:[ \t-]+(years?|months?|days?)\b)?`,
	"dgi",
);

function numberOf(text: string) {
	if (/^\d+$/.test(text)) return Number(text);
	const [first = "", last] = text.toLowerCase().split(/[ -]/);
	const ten = tens.indexOf(first);
	return ten < 0
		? smallNumbers.indexOf(first)
		: (ten + 2) * 10 + (last ? smallNumbers.indexOf(last) : 0);
}

function supportsDuration(
	line: string,
	offset: number,
	length: number,
	field: LeaseField,
	value: string,
) {
	for (const match of line.matchAll(duration)) {
		const cited = match.indices
			?.slice(1, 3)
			.some((span) => span && span[0] >= offset && span[1] <= offset + length);
		if (!cited) continue;
		const count = numberOf(match[1] ?? "");
		if (match[2] && Number(match[2]) !== count) continue;
		const unit =
			match[3] ??
			line
				.slice(0, match.index)
				.match(
					/\b(years?|months?|days?|term)\b(?: after delivery)?[ ):]*$/i,
				)?.[1];
		if (!unit || (field !== "term_months") !== /^day/i.test(unit)) continue;
		if (count * (/^year/i.test(unit) ? 12 : 1) === Number(value)) return true;
	}
	return false;
}

export function leaseDateTerm(term: string) {
	if (
		/^(?:base )?rent (?:(?:shall |will )?(?:begin|start|commence)s? on|(?:start|commencement)(?: date)? is)$/.test(
			term,
		) ||
		/^(?:tenant )?(?:shall |will )?(?:commence|begin|start) paying (?:base )?rent on$/.test(
			term,
		) ||
		/^(?:base )?rent (?:is |shall be |will be )?payable (?:on|from|(?:beginning|commencing)(?: on)?)$/.test(
			term,
		)
	)
		return "rent_starts_on";
	if (
		/^(?:lease (?:shall |will )?(?:begin|start|commence)s? on|(?:lease )?commencement date is)$/.test(
			term,
		)
	)
		return "commencement_on";
	if (
		/^(?:lease (?:shall |will )?(?:end|expire)s? on|(?:lease )?expiration date is)$/.test(
			term,
		)
	)
		return "expiration_on";
	if (
		/^option(?: \d+)? notice (?:(?:is |shall be )?due )?(?:on|by)$/.test(term)
	)
		return "option_notice_on";
}

function citedDateField(prefix: string): LeaseField | undefined {
	const term =
		prefix
			.split(/[.;\r\n]/)
			.at(-1)
			?.trim()
			.toLowerCase()
			.replace(/^(?:the|this) /, "")
			.replace(/:$/, "") ?? "";
	const label = labels.get(term) ?? leaseDateTerm(term);
	if (label) return label;
	if (
		/^(?:lease date|made and entered into as of|(?:lease )?(?:executed|signed) on)$/.test(
			term,
		)
	)
		return "executed_on";
	if (/^(?:lease end|lease expiration(?: date)?|expires on)$/.test(term))
		return "expiration_on";
	if (
		/^(?:estimated|projected|anticipated) (?:lease )?commencement date$/.test(
			term,
		)
	)
		return "commencement_estimate_on";
	if (/^(?:notice by|.*\boption with notice by)$/.test(term))
		return "option_notice_on";
	return optionLabels.get(term.replace(/^option(?: \d+)? /, ""));
}

function supportedReading(
	text: string,
	quote: string,
	reading: LeaseReading,
	value: string,
) {
	const { field, start, end, option_number } = reading;
	const lineStart = text.lastIndexOf("\n", start - 1) + 1;
	const lineEnd = text.indexOf("\n", end);
	const line = text
		.slice(lineStart, lineEnd < 0 ? undefined : lineEnd)
		.trimEnd();
	const offset = start - lineStart;

	if (field === "signature") {
		const blockStart = text.lastIndexOf("\n", lineStart - 2) + 1;
		const block = text.slice(blockStart, lineStart + line.length);
		return block.matchAll(signature).some((match) => {
			const span = match.indices?.[3];
			return (
				span &&
				blockStart + span[0] >= start &&
				blockStart + span[1] <= end &&
				match[2]?.toLowerCase() === value &&
				namedSignature(match[3] ?? "")
			);
		});
	}
	if (field === "document_type" && /[\r\n]/.test(quote)) return false;
	if (
		field === "document_type" ||
		field === "draft" ||
		reading.method === "pdf_text"
	) {
		return leaseReadingsOf([line]).some(
			(source) =>
				source.field === field &&
				source.option_number === option_number &&
				source.value === value &&
				source.start >= offset &&
				source.end <= offset + quote.length,
		);
	}

	const label = /^([^:\n]+):/.exec(line)?.[1]?.trim().toLowerCase();
	const known = label && labels.get(label);
	if (
		known &&
		known !== field &&
		!(known === "premises_address" && field === "suite_label") &&
		!(known === "rent_starts_on" && field === "rent_days_after_delivery") &&
		!(known === "commencement_on" && field === "commencement_estimate_on")
	)
		return false;
	const option = /\boption\s+(\d+)\b/i.exec(line);
	if (
		field.startsWith("option_") &&
		option &&
		Number(option[1]) !== option_number
	)
		return false;

	switch (field) {
		case "executed_on":
		case "commencement_on":
		case "commencement_estimate_on":
		case "delivery_on":
		case "option_window_opens_on":
		case "option_window_closes_on":
		case "expiration_on":
		case "rent_starts_on":
		case "option_notice_on":
			return quote.matchAll(calendarDates).some((match) => {
				if (dateOf(match[0]) !== value) return false;
				const cited = citedDateField(line.slice(0, offset + match.index));
				return (
					cited === field ||
					(cited === "commencement_on" && field === "commencement_estimate_on")
				);
			});
		case "rent_per_sf_yr":
		case "nnn_per_sf_yr":
			return supportsRate(quote, line, offset, value);
		case "option_notice_days_before_expiration":
			return (
				/\bday(?:s)? before (?:lease )?expiration\b/i.test(line) &&
				supportsDuration(line, offset, quote.length, field, value)
			);
		case "term_months":
		case "rent_days_after_delivery":
			return supportsDuration(line, offset, quote.length, field, value);
		case "option_kind":
			return containsTerm(
				quote.replace(/[_-]/g, " "),
				value.replaceAll("_", " "),
			);
		case "premises_address":
		case "suite_label":
		case "option_terms":
			return containsTerm(quote, value);
	}
}

function containsTerm(quote: string, value: string) {
	const term = normalized(value);
	return !!term && ` ${normalized(quote)} `.includes(` ${term} `);
}

const foundValue = (field: FieldValue) =>
	field.status === "found" ? field.value : null;

export function leaseCandidateOf({
	document_id,
	sha256,
	pages,
	readings,
}: Document & Source): LeaseCandidate {
	return foldLeaseEvidence({ document_id, sha256 }, [
		groundLeaseReadings(pages, readings),
	]);
}

export function groundLeaseReadings(
	pages: readonly string[],
	readings: readonly LeaseReading[],
): GroundedEvidence {
	const problems = new Set<string>();
	const accepted: GroundedReading[] = [];
	for (const reading of readings) {
		const { value, option_number, page, start, end, method } = reading;
		const text = pages[page];
		const field =
			reading.field === "commencement_on" &&
			text &&
			estimated.test(
				text.slice(
					text.lastIndexOf("\n", start - 1) + 1,
					text.indexOf("\n", end) < 0 ? undefined : text.indexOf("\n", end),
				),
			)
				? "commencement_estimate_on"
				: reading.field;
		const evidence = groundField(text, { start, end }, (quote) => {
			const parsed = values[field](value.trim());
			if (
				text !== undefined &&
				parsed &&
				supportedReading(text, quote, { ...reading, field }, parsed)
			)
				return parsed;
		});
		if (evidence.status === "abstained") {
			problems.add("citation_out_of_range");
			continue;
		}
		const isOption = field.startsWith("option_");
		if (
			evidence.status === "needs_review" ||
			(isOption && !validOptionNumber(option_number))
		) {
			problems.add(`${field}_invalid`);
			continue;
		}
		const citation = { page, start, end, method };
		accepted.push(
			isOption
				? { field, value: evidence.value, option_number, ...citation }
				: { field, value: evidence.value, ...citation },
		);
	}
	return { readings: accepted, problems: [...problems] };
}

function invalidLeaseDates(terms: LeaseCandidate["terms"]) {
	const execution = foundValue(terms.executed_on);
	const commencement = foundValue(terms.commencement_on);
	const expiration = foundValue(terms.expiration_on);
	return (
		expiration &&
		((commencement && expiration <= commencement) ||
			(execution && expiration < execution))
	);
}

export function foldLeaseEvidence(
	document: Document,
	evidence: readonly GroundedEvidence[],
	executable = true,
): LeaseCandidate {
	const problems = new Set(evidence.flatMap((source) => source.problems));
	type Group = Map<LeaseField, Map<string, Citation[]>>;
	const termsGroup: Group = new Map();
	const optionGroups = new Map<number, Group>();
	for (const reading of evidence.flatMap((source) => source.readings)) {
		const { field, value, option_number, page, start, end, method } = reading;
		let group = termsGroup;
		if (option_number !== undefined) {
			group = optionGroups.get(option_number) ?? new Map();
			optionGroups.set(option_number, group);
		}
		const byValue = group.get(field) ?? new Map<string, Citation[]>();
		group.set(field, byValue);
		const citations = byValue.get(value) ?? [];
		citations.push({ page, start, end, method });
		byValue.set(value, citations);
	}
	const fieldValue = (group: Group, field: LeaseField): FieldValue => {
		const cited = Array.from(group.get(field) ?? [], ([value, citations]) => ({
			value,
			citations,
		}));
		const [first] = cited;
		if (!first) return { status: "missing" };
		if (cited.length === 1) return { status: "found", ...first };
		problems.add(`${field}_contradictory`);
		return { status: "contradictory", values: cited };
	};

	const type = foundValue(fieldValue(termsGroup, "document_type"));
	const document_type = documentKind.safeParse(type).data ?? "other";
	const term = (field: TermField) => fieldValue(termsGroup, field);
	const terms = {
		executed_on: term("executed_on"),
		commencement_on: term("commencement_on"),
		commencement_estimate_on: term("commencement_estimate_on"),
		delivery_on: term("delivery_on"),
		expiration_on: term("expiration_on"),
		rent_starts_on: term("rent_starts_on"),
		rent_days_after_delivery: term("rent_days_after_delivery"),
		term_months: term("term_months"),
		rent_per_sf_yr: term("rent_per_sf_yr"),
		nnn_per_sf_yr: term("nnn_per_sf_yr"),
		premises_address: term("premises_address"),
		suite_label: term("suite_label"),
	};
	const options = Array.from(optionGroups, ([number, group]) => ({
		number,
		kind: fieldValue(group, "option_kind"),
		notice_on: fieldValue(group, "option_notice_on"),
		notice_days_before_expiration: fieldValue(
			group,
			"option_notice_days_before_expiration",
		),
		window_opens_on: fieldValue(group, "option_window_opens_on"),
		window_closes_on: fieldValue(group, "option_window_closes_on"),
		terms: fieldValue(group, "option_terms"),
	})).sort((left, right) => left.number - right.number);

	const signatures = termsGroup.get("signature");
	const execution = foundValue(terms.executed_on);
	const isDraft = termsGroup.has("draft");
	if (isDraft) problems.add("document_draft");
	if (terms.commencement_estimate_on.status !== "missing")
		problems.add("commencement_estimated");
	const executed =
		executable &&
		!isDraft &&
		execution !== null &&
		signatures?.has("landlord") === true &&
		signatures.has("tenant");
	if (!executed) problems.add("document_not_executed");
	const supplemental = versionsExistingLease(document_type);
	if (document_type !== "lease" && !supplemental)
		problems.add("document_not_lease");
	const required = supplemental
		? (["executed_on"] as const)
		: (["executed_on", "commencement_on", "expiration_on"] as const);
	for (const field of required) {
		if (terms[field].status === "missing") problems.add(`${field}_missing`);
	}
	if (invalidLeaseDates(terms)) problems.add("dates_out_of_order");

	return {
		...document,
		document_type,
		executed,
		terms,
		options,
		problems: [...problems],
		savable: problems.size === 0,
	};
}

export type DealLeaseProperty = {
	property_id: string;
	address: string;
	suites: readonly { suite_id: string; label: string | null }[];
};

type LeaseTarget =
	| { status: "resolved"; property_id: string; suite_ids: string[] }
	| { status: "property_unresolved"; choices: string[] };

const normalized = (text: string) =>
	text.toLowerCase().replace(/\p{P}/gu, "").replace(/\s+/g, " ").trim();

export function leaseTargetOf({
	premises_address,
	suite_label,
	deal_properties,
}: {
	premises_address: string | null;
	suite_label: string | null;
	deal_properties: readonly DealLeaseProperty[];
}): LeaseTarget {
	const unresolved = {
		status: "property_unresolved",
		choices: deal_properties.map(({ property_id }) => property_id),
	} as const;
	const properties =
		premises_address === null
			? deal_properties
			: deal_properties.filter(
					({ address }) => normalized(address) === normalized(premises_address),
				);
	const [property] = properties;
	if (properties.length !== 1 || !property) return unresolved;

	const { property_id } = property;
	if (suite_label === null)
		return { status: "resolved", property_id, suite_ids: [] };
	const suites = property.suites.filter(
		({ label }) =>
			label !== null && normalized(label) === normalized(suite_label),
	);
	const [suite] = suites;
	return suites.length === 1 && suite
		? { status: "resolved", property_id, suite_ids: [suite.suite_id] }
		: unresolved;
}
