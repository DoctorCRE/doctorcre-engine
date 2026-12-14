export const FILE_TERM_FIELDS = [
	"rent_per_sf_yr",
	"nnn_per_sf_yr",
	"term_months",
	"ti_per_sf",
	"free_rent_months",
	"escalation_pct",
] as const;
export type FileTermField = (typeof FILE_TERM_FIELDS)[number];
type TermSource = "email" | "file";
export type TermChoices = Partial<Record<FileTermField, TermSource>>;

/** One offer term read from an exact page of an exact version of an attached file. */
type FileTerm = {
	field: FileTermField;
	value: number;
	document_id: string;
	document_name: string;
	version: number;
	page: number;
	quote: string;
};

type TermReading = {
	field: FileTermField;
	email: number | null;
	file: FileTerm;
	disputed: boolean;
};

export type EmailTerms = Partial<Record<FileTermField, number>>;

const NUMBER = /\d[\d,]*(?:\.\d+)?|\.\d+/g;

export function quoteStatesAmount(quote: string, value: number) {
	return (quote.match(NUMBER) ?? []).some(
		(found) => Number(found.replaceAll(",", "")) === value,
	);
}

// The scale and limit of each term's offer column, so a filed value is never rounded.
const COLUMNS: Record<FileTermField, { scale: number; max: number }> = {
	rent_per_sf_yr: { scale: 2, max: 99999999.99 },
	nnn_per_sf_yr: { scale: 2, max: 99999999.99 },
	term_months: { scale: 0, max: 2147483647 },
	ti_per_sf: { scale: 2, max: 99999999.99 },
	free_rent_months: { scale: 1, max: 999.9 },
	escalation_pct: { scale: 2, max: 999.99 },
};

export function fitsOfferColumn(field: FileTermField, value: number) {
	const { scale, max } = COLUMNS[field];
	return value >= 0 && value <= max && Number(value.toFixed(scale)) === value;
}

const plain = (text: string) => text.replace(/\s+/g, " ").trim();
// Digits and separators on both sides of an edge belong to one number, such as 24.|50 or 1,|000.
function splitsNumber(left: string, right: string) {
	const tail = left.match(/[\d.,]*$/)?.[0] ?? "";
	const head = right.match(/^[\d.,]*/)?.[0] ?? "";
	return /\d/.test(tail) && /\d/.test(head);
}

/** Whether a page states the quote whole, never as part of a longer number. */
export function pageStatesQuote(page: string, quote: string) {
	const text = plain(page);
	const words = plain(quote);
	if (!words) return false;
	for (
		let at = text.indexOf(words);
		at !== -1;
		at = text.indexOf(words, at + 1)
	) {
		const before = text.slice(0, at);
		const after = text.slice(at + words.length);
		if (!splitsNumber(before, words) && !splitsNumber(words, after))
			return true;
	}
	return false;
}

export function readTerms(email: EmailTerms, file: readonly FileTerm[]) {
	return file.map(
		(term): TermReading => ({
			field: term.field,
			email: email[term.field] ?? null,
			file: term,
			disputed:
				email[term.field] !== undefined && email[term.field] !== term.value,
		}),
	);
}

export const disputedFields = (readings: readonly TermReading[]) =>
	readings.filter((reading) => reading.disputed).map(({ field }) => field);

/** The terms to file, or the disputed fields a partner has not chosen a source for. */
export function settleTerms(
	email: EmailTerms,
	readings: readonly TermReading[],
	choices: TermChoices = {},
):
	| { settled: true; terms: EmailTerms }
	| { settled: false; unchosen: FileTermField[] } {
	const unchosen = disputedFields(readings).filter((field) => !choices[field]);
	if (unchosen.length) return { settled: false, unchosen };
	const terms = { ...email };
	for (const { field, file, disputed } of readings)
		if (!disputed || choices[field] === "file") terms[field] = file.value;
	return { settled: true, terms };
}

export const FILE_TERM_LABELS: Record<FileTermField, string> = {
	rent_per_sf_yr: "Rent ($/sf/year)",
	nnn_per_sf_yr: "NNN ($/sf/year)",
	term_months: "Term (months)",
	ti_per_sf: "TI ($/sf)",
	free_rent_months: "Free rent (months)",
	escalation_pct: "Annual increase (%)",
};
