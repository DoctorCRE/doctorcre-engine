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
