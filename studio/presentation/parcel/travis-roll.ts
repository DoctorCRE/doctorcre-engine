import { z } from "zod";

const TRAVIS_COUNTY_FIPS = "48453";

const travisRollStatusSchema = z.enum([
	"certified",
	"preliminary",
	"supplemental",
]);
type TravisRollStatus = z.infer<typeof travisRollStatusSchema>;

const travisAppraisalExtractRecordSchema = z.strictObject({
	schemaVersion: z.literal(1),
	countyFips: z.literal(TRAVIS_COUNTY_FIPS),
	accountId: z.string().trim().min(1).max(64),
	geoId: z.string().trim().min(1).max(64).optional(),
	taxYear: z.int().min(1900).max(2200),
	rollStatus: travisRollStatusSchema,
	asOf: z.iso.date(),
	dataset: z.string().trim().min(1).max(160),
	situsAddress: z.string().trim().min(1).max(300).optional(),
	ownerOfRecord: z.string().trim().min(1).max(300).optional(),
	assessedValueUsd: z.number().nonnegative().optional(),
	marketValueUsd: z.number().nonnegative().optional(),
	taxableValueUsd: z.number().nonnegative().optional(),
	improvementSqFt: z.number().positive().optional(),
	landArea: z
		.strictObject({
			amount: z.number().positive(),
			unit: z.enum(["sq_ft", "acre"]),
		})
		.optional(),
	yearBuilt: z.int().min(1800).max(2100).optional(),
	landUseCode: z.string().trim().min(1).max(64).optional(),
	landUseDescription: z.string().trim().min(1).max(200).optional(),
});
type TravisAppraisalExtractRecord = z.infer<
	typeof travisAppraisalExtractRecordSchema
>;

const travisTaxExtractRecordSchema = z.strictObject({
	schemaVersion: z.literal(1),
	countyFips: z.literal(TRAVIS_COUNTY_FIPS),
	accountId: z.string().trim().min(1).max(64),
	taxYear: z.int().min(1900).max(2200),
	billedAmountUsd: z.number().nonnegative().optional(),
	paidAmountUsd: z.number().nonnegative().optional(),
	delinquent: z.boolean(),
	delinquentAmountUsd: z.number().nonnegative().optional(),
	asOf: z.iso.date(),
	dataset: z.string().trim().min(1).max(160),
});
type TravisTaxExtractRecord = z.infer<typeof travisTaxExtractRecordSchema>;

type AppraisalRollDictionary = {
	accountId: string;
	geoId?: string;
	taxYear: string;
	ownerOfRecord: string;
	situsAddress: string;
	assessedValueUsd: string;
	marketValueUsd: string;
	taxableValueUsd: string;
	improvementSqFt: string;
	landAcres?: string;
	landSqFt?: string;
	yearBuilt?: string;
	landUseCode?: string;
	landUseDescription?: string;
};

const DEFAULT_TRAVIS_APPRAISAL_DICTIONARY: AppraisalRollDictionary = {
	accountId: "prop_id",
	geoId: "geo_id",
	taxYear: "tax_year",
	ownerOfRecord: "owner_name",
	situsAddress: "situs_addr",
	assessedValueUsd: "assessed_val",
	marketValueUsd: "market_val",
	taxableValueUsd: "taxable_val",
	improvementSqFt: "imp_sqft",
	landAcres: "land_acres",
	landSqFt: "land_sqft",
	yearBuilt: "year_built",
	landUseCode: "land_use_code",
	landUseDescription: "land_use_desc",
};

const REQUIRED_APPRAISAL_KEYS: readonly (keyof AppraisalRollDictionary)[] = [
	"accountId",
	"taxYear",
	"ownerOfRecord",
	"situsAddress",
	"assessedValueUsd",
	"marketValueUsd",
	"taxableValueUsd",
	"improvementSqFt",
];

type TaxRollDictionary = {
	accountId: string;
	taxYear: string;
	billedAmountUsd: string;
	paidAmountUsd: string;
	delinquentFlag: string;
	delinquentAmountUsd: string;
};

const DEFAULT_TRAVIS_TAX_DICTIONARY: TaxRollDictionary = {
	accountId: "account_id",
	taxYear: "tax_year",
	billedAmountUsd: "billed_amount",
	paidAmountUsd: "paid_amount",
	delinquentFlag: "delinquent_flag",
	delinquentAmountUsd: "delinquent_amount",
};

function normalizeHeader(value: string) {
	return value.trim().toLowerCase();
}

export function verifyTravisAppraisalDictionary(
	headers: readonly string[],
	dictionary: AppraisalRollDictionary = DEFAULT_TRAVIS_APPRAISAL_DICTIONARY,
):
	| { ok: true; columns: Map<string, number> }
	| { ok: false; missing: string[] } {
	const columns = new Map<string, number>();
	for (let index = 0; index < headers.length; index++) {
		const header = headers[index];
		if (header !== undefined) columns.set(normalizeHeader(header), index);
	}
	const missing: string[] = [];
	for (const key of REQUIRED_APPRAISAL_KEYS) {
		const columnName = dictionary[key];
		if (!columnName || !columns.has(normalizeHeader(columnName))) {
			missing.push(columnName ?? key);
		}
	}
	return missing.length ? { ok: false, missing } : { ok: true, columns };
}

function splitDelimited(text: string, delimiter: string) {
	const lines = text
		.replace(/\r\n/g, "\n")
		.split("\n")
		.filter((line) => line.trim().length > 0);
	return lines.map((line) => line.split(delimiter));
}

function cell(
	row: readonly string[],
	columns: ReadonlyMap<string, number>,
	columnName: string | undefined,
): string | undefined {
	if (!columnName) return undefined;
	const index = columns.get(normalizeHeader(columnName));
	if (index === undefined) return undefined;
	const raw = row[index]?.trim();
	return raw && raw.length > 0 ? raw : undefined;
}

function parseNonNegativeNumber(raw: string | undefined): number | undefined {
	if (!raw) return undefined;
	const cleaned = raw.replace(/[$,\s]/g, "");
	if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return undefined;
	const value = Number(cleaned);
	return Number.isFinite(value) && value >= 0 ? value : undefined;
}

function parsePositiveNumber(raw: string | undefined): number | undefined {
	const value = parseNonNegativeNumber(raw);
	return value !== undefined && value > 0 ? value : undefined;
}

function parseIntInRange(
	raw: string | undefined,
	min: number,
	max: number,
): number | undefined {
	if (!raw || !/^\d{4}$/.test(raw.trim())) return undefined;
	const value = Number.parseInt(raw.trim(), 10);
	return Number.isInteger(value) && value >= min && value <= max
		? value
		: undefined;
}

function parseDelinquent(raw: string | undefined): boolean | undefined {
	if (!raw) return undefined;
	const normalized = raw.trim().toLowerCase();
	if (
		normalized === "y" ||
		normalized === "yes" ||
		normalized === "true" ||
		normalized === "1"
	) {
		return true;
	}
	if (
		normalized === "n" ||
		normalized === "no" ||
		normalized === "false" ||
		normalized === "0"
	) {
		return false;
	}
	return undefined;
}

function parseAppraisalRollRow(
	row: readonly string[],
	columns: Map<string, number>,
	dictionary: AppraisalRollDictionary,
	meta: { dataset: string; rollStatus: TravisRollStatus; asOf: string },
): TravisAppraisalExtractRecord | undefined {
	const accountId = cell(row, columns, dictionary.accountId);
	const taxYear = parseIntInRange(
		cell(row, columns, dictionary.taxYear),
		1900,
		2200,
	);
	if (!accountId || taxYear === undefined) return undefined;
	const acres = parsePositiveNumber(cell(row, columns, dictionary.landAcres));
	const landSqFt = parsePositiveNumber(cell(row, columns, dictionary.landSqFt));
	const landArea =
		acres !== undefined
			? ({ amount: acres, unit: "acre" } as const)
			: landSqFt !== undefined
				? ({ amount: landSqFt, unit: "sq_ft" } as const)
				: undefined;
	const geoId = cell(row, columns, dictionary.geoId);
	const situsAddress = cell(row, columns, dictionary.situsAddress);
	const ownerOfRecord = cell(row, columns, dictionary.ownerOfRecord);
	const assessedValueUsd = parseNonNegativeNumber(
		cell(row, columns, dictionary.assessedValueUsd),
	);
	const marketValueUsd = parseNonNegativeNumber(
		cell(row, columns, dictionary.marketValueUsd),
	);
	const taxableValueUsd = parseNonNegativeNumber(
		cell(row, columns, dictionary.taxableValueUsd),
	);
	const improvementSqFt = parsePositiveNumber(
		cell(row, columns, dictionary.improvementSqFt),
	);
	const yearBuilt = parseIntInRange(
		cell(row, columns, dictionary.yearBuilt),
		1800,
		2100,
	);
	const landUseCode = cell(row, columns, dictionary.landUseCode);
	const landUseDescription = cell(row, columns, dictionary.landUseDescription);
	const parsed = travisAppraisalExtractRecordSchema.safeParse({
		schemaVersion: 1,
		countyFips: TRAVIS_COUNTY_FIPS,
		accountId,
		...(geoId && { geoId }),
		taxYear,
		rollStatus: meta.rollStatus,
		asOf: meta.asOf,
		dataset: meta.dataset,
		...(situsAddress && { situsAddress }),
		...(ownerOfRecord && { ownerOfRecord }),
		...(assessedValueUsd !== undefined && { assessedValueUsd }),
		...(marketValueUsd !== undefined && { marketValueUsd }),
		...(taxableValueUsd !== undefined && { taxableValueUsd }),
		...(improvementSqFt !== undefined && { improvementSqFt }),
		...(landArea && { landArea }),
		...(yearBuilt !== undefined && { yearBuilt }),
		...(landUseCode && { landUseCode }),
		...(landUseDescription && { landUseDescription }),
	});
	return parsed.success ? parsed.data : undefined;
}

export function extractTravisAppraisalRoll(
	text: string,
	meta: {
		dataset: string;
		rollStatus: TravisRollStatus;
		sourceYear: number;
		asOf: string;
		delimiter?: "\t" | "|" | ",";
		dictionary?: AppraisalRollDictionary;
	},
) {
	const dictionary = meta.dictionary ?? DEFAULT_TRAVIS_APPRAISAL_DICTIONARY;
	const rows = splitDelimited(text, meta.delimiter ?? "\t");
	const header = rows[0] ?? [];
	const verified = verifyTravisAppraisalDictionary(header, dictionary);
	if (!verified.ok) {
		throw new Error(
			`Travis appraisal roll missing required columns: ${verified.missing.join(", ")}`,
		);
	}
	const records: Record<string, TravisAppraisalExtractRecord> = {};
	let acceptedCount = 0;
	let skippedCount = 0;
	let duplicateCount = 0;

	for (const row of rows.slice(1)) {
		const record = parseAppraisalRollRow(
			row,
			verified.columns,
			dictionary,
			meta,
		);
		if (!record) {
			skippedCount++;
			continue;
		}
		if (Object.hasOwn(records, record.accountId)) duplicateCount++;
		records[record.accountId] = record;
		acceptedCount++;
	}

	return {
		schemaVersion: 1 as const,
		countyFips: TRAVIS_COUNTY_FIPS,
		dataset: meta.dataset,
		rollStatus: meta.rollStatus,
		sourceYear: meta.sourceYear,
		asOf: meta.asOf,
		acceptedCount,
		skippedCount,
		duplicateCount,
		records,
	};
}

export function extractTravisTaxRoll(
	text: string,
	meta: {
		dataset: string;
		asOf: string;
		delimiter?: "\t" | "|" | ",";
		dictionary?: TaxRollDictionary;
	},
) {
	const dictionary = meta.dictionary ?? DEFAULT_TRAVIS_TAX_DICTIONARY;
	const rows = splitDelimited(text, meta.delimiter ?? "\t");
	const header = rows[0] ?? [];
	const columns = new Map<string, number>();
	for (let index = 0; index < header.length; index++) {
		const name = header[index];
		if (name !== undefined) columns.set(normalizeHeader(name), index);
	}
	const required = [
		dictionary.accountId,
		dictionary.taxYear,
		dictionary.billedAmountUsd,
		dictionary.paidAmountUsd,
		dictionary.delinquentFlag,
		dictionary.delinquentAmountUsd,
	];
	const missing = required.filter(
		(name) => !columns.has(normalizeHeader(name)),
	);
	if (missing.length) {
		throw new Error(
			`Travis tax roll missing required columns: ${missing.join(", ")}`,
		);
	}

	const records: Record<string, TravisTaxExtractRecord> = {};
	let acceptedCount = 0;
	let skippedCount = 0;

	for (const row of rows.slice(1)) {
		const accountId = cell(row, columns, dictionary.accountId);
		const taxYear = parseIntInRange(
			cell(row, columns, dictionary.taxYear),
			1900,
			2200,
		);
		const delinquent = parseDelinquent(
			cell(row, columns, dictionary.delinquentFlag),
		);
		if (!accountId || taxYear === undefined || delinquent === undefined) {
			skippedCount++;
			continue;
		}
		const billedAmountUsd = parseNonNegativeNumber(
			cell(row, columns, dictionary.billedAmountUsd),
		);
		const paidAmountUsd = parseNonNegativeNumber(
			cell(row, columns, dictionary.paidAmountUsd),
		);
		const delinquentAmountUsd = parseNonNegativeNumber(
			cell(row, columns, dictionary.delinquentAmountUsd),
		);
		const parsed = travisTaxExtractRecordSchema.safeParse({
			schemaVersion: 1,
			countyFips: TRAVIS_COUNTY_FIPS,
			accountId,
			taxYear,
			...(billedAmountUsd !== undefined && { billedAmountUsd }),
			...(paidAmountUsd !== undefined && { paidAmountUsd }),
			delinquent,
			...(delinquentAmountUsd !== undefined && { delinquentAmountUsd }),
			asOf: meta.asOf,
			dataset: meta.dataset,
		});
		if (!parsed.success) {
			skippedCount++;
			continue;
		}
		records[accountId] = parsed.data;
		acceptedCount++;
	}

	return {
		schemaVersion: 1 as const,
		countyFips: TRAVIS_COUNTY_FIPS,
		dataset: meta.dataset,
		asOf: meta.asOf,
		acceptedCount,
		skippedCount,
		records,
	};
}
