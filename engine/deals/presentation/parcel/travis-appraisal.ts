import { z } from "zod";
import type { ListingFacts } from "../../../../shared/presentation.ts";
import {
	PARCEL_ADAPTER_VERSION,
	type ParcelSourceStatus,
	type ParcelTaxSummary,
	type ResearchEvidence,
	type RollStatus,
	readBoundedJson,
	rollStatusSchema,
} from "./contract.ts";

const TRAVIS_COUNTY_FIPS = "48453";
const TCAD_PROVIDER = "Travis Central Appraisal District";
const TRAVIS_TAX_PROVIDER = "Travis County Tax Office";

const travisAppraisalPayloadSchema = z.strictObject({
	schemaVersion: z.literal(1),
	countyFips: z.literal(TRAVIS_COUNTY_FIPS),
	accountId: z.string().trim().min(1).max(64),
	geoId: z.string().trim().min(1).max(64).optional(),
	taxYear: z.int().min(1900).max(2200),
	rollStatus: rollStatusSchema,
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
	sourceUrl: z.httpUrl().max(2048).optional(),
});

const travisTaxPayloadSchema = z.strictObject({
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
	sourceUrl: z.httpUrl().max(2048).optional(),
});

// Allowlist only non-mailing appraisal fields at the HTTP boundary.
const APPRAISAL_ALLOWLIST = [
	"schemaVersion",
	"countyFips",
	"accountId",
	"geoId",
	"taxYear",
	"rollStatus",
	"asOf",
	"dataset",
	"situsAddress",
	"ownerOfRecord",
	"assessedValueUsd",
	"marketValueUsd",
	"taxableValueUsd",
	"improvementSqFt",
	"landArea",
	"yearBuilt",
	"landUseCode",
	"landUseDescription",
	"sourceUrl",
] as const;

const TAX_ALLOWLIST = [
	"schemaVersion",
	"countyFips",
	"accountId",
	"taxYear",
	"billedAmountUsd",
	"paidAmountUsd",
	"delinquent",
	"delinquentAmountUsd",
	"asOf",
	"dataset",
	"sourceUrl",
] as const;

function pickAllowlisted(
	raw: unknown,
	keys: readonly string[],
): Record<string, unknown> | null {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		return null;
	}
	const allowed = new Set(keys);
	const picked: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (allowed.has(key) && value !== undefined) picked[key] = value;
	}
	return picked;
}

export type TravisAppraisalResult =
	| {
			status: "matched";
			source: ParcelSourceStatus;
			accountId: string;
			geoId?: string | undefined;
			situsAddress?: string | undefined;
			rollStatus: RollStatus;
			facts: ListingFacts;
	  }
	| {
			status: "no_match" | "unsupported" | "unavailable";
			source: ParcelSourceStatus;
			reason: string;
	  };

export type TravisTaxResult =
	| {
			status: "matched";
			source: ParcelSourceStatus;
			taxSummary: ParcelTaxSummary;
	  }
	| {
			status: "no_match" | "unsupported" | "unavailable";
			source: ParcelSourceStatus;
			reason: string;
	  };

function tcadEvidence(
	accountId: string,
	field: string,
	dataset: string,
	asOf: string,
	retrievedOn: string,
	sourceUrl?: string,
): ResearchEvidence {
	return {
		kind: "research",
		provider: TCAD_PROVIDER,
		recordKey: `${TRAVIS_COUNTY_FIPS}:${accountId}`,
		field,
		asOf,
		retrievedOn,
		dataset: `${dataset}@${PARCEL_ADAPTER_VERSION}`,
		...(sourceUrl && { sourceUrl }),
	};
}

export async function queryTravisAppraisal(
	query: { countyFips: string; accountId: string },
	options: {
		fetchImpl?: typeof fetch;
		baseUrl?: string | undefined;
		retrievedOn: string;
		timeoutMs?: number;
		maxBytes?: number;
	},
): Promise<TravisAppraisalResult> {
	if (query.countyFips !== TRAVIS_COUNTY_FIPS) {
		const reason =
			"Direct appraisal extract is only supported for Travis County";
		return {
			status: "unsupported",
			source: {
				source: "travis_cad",
				provider: TCAD_PROVIDER,
				status: "unsupported",
				retrievedOn: options.retrievedOn,
				reason,
			},
			reason,
		};
	}
	if (!options.baseUrl) {
		const reason = "Travis appraisal extract source is not configured";
		return {
			status: "unavailable",
			source: {
				source: "travis_cad",
				provider: TCAD_PROVIDER,
				status: "unavailable",
				retrievedOn: options.retrievedOn,
				reason,
			},
			reason,
		};
	}

	const endpoint = `${options.baseUrl.replace(/\/+$/, "")}/${encodeURIComponent(query.accountId)}.json`;
	const fetchImpl = options.fetchImpl ?? globalThis.fetch;
	let raw: unknown;
	try {
		const response = await fetchImpl(endpoint, {
			method: "GET",
			headers: { Accept: "application/json" },
			signal: AbortSignal.timeout(options.timeoutMs ?? 6000),
		});
		if (response.status === 404) {
			const reason = "No Travis appraisal extract record found for account";
			return {
				status: "no_match",
				source: {
					source: "travis_cad",
					provider: TCAD_PROVIDER,
					status: "no_match",
					retrievedOn: options.retrievedOn,
					reason,
				},
				reason,
			};
		}
		if (!response.ok) {
			const reason = `Travis appraisal extract returned HTTP ${response.status}`;
			return {
				status: "unavailable",
				source: {
					source: "travis_cad",
					provider: TCAD_PROVIDER,
					status: "unavailable",
					retrievedOn: options.retrievedOn,
					reason,
				},
				reason,
			};
		}
		raw = await readBoundedJson(response, options.maxBytes ?? 128 * 1024);
	} catch {
		const reason = "Travis appraisal extract lookup failed";
		return {
			status: "unavailable",
			source: {
				source: "travis_cad",
				provider: TCAD_PROVIDER,
				status: "unavailable",
				retrievedOn: options.retrievedOn,
				reason,
			},
			reason,
		};
	}

	const picked = pickAllowlisted(raw, APPRAISAL_ALLOWLIST);
	const parsed = travisAppraisalPayloadSchema.safeParse(picked);
	if (!parsed.success || parsed.data.accountId !== query.accountId) {
		const reason = "Travis appraisal extract payload failed validation";
		return {
			status: "unavailable",
			source: {
				source: "travis_cad",
				provider: TCAD_PROVIDER,
				status: "unavailable",
				retrievedOn: options.retrievedOn,
				reason,
			},
			reason,
		};
	}

	const record = parsed.data;
	const sourceUrl = record.sourceUrl ?? endpoint;
	const makeRef = (field: string) =>
		tcadEvidence(
			record.accountId,
			field,
			record.dataset,
			record.asOf,
			options.retrievedOn,
			sourceUrl,
		);

	const facts: ListingFacts = {
		parcelId: {
			state: "sourced",
			value: record.accountId,
			evidence: [makeRef("prop_id")],
		},
	};
	if (record.ownerOfRecord) {
		facts.ownerOfRecord = {
			state: "sourced",
			value: record.ownerOfRecord,
			evidence: [makeRef("owner_name")],
		};
	}
	if (record.assessedValueUsd !== undefined) {
		facts.assessedValue = {
			state: "sourced",
			value: {
				amount: record.assessedValueUsd,
				unit: "USD",
				taxYear: record.taxYear,
			},
			evidence: [makeRef("assessed_val")],
		};
	}
	if (record.marketValueUsd !== undefined) {
		facts.marketValue = {
			state: "sourced",
			value: {
				amount: record.marketValueUsd,
				unit: "USD",
				taxYear: record.taxYear,
			},
			evidence: [makeRef("market_val")],
		};
	}
	if (record.taxableValueUsd !== undefined) {
		facts.taxableValue = {
			state: "sourced",
			value: {
				amount: record.taxableValueUsd,
				unit: "USD",
				taxYear: record.taxYear,
			},
			evidence: [makeRef("taxable_val")],
		};
	}
	if (record.improvementSqFt !== undefined) {
		facts.buildingArea = {
			state: "sourced",
			value: { amount: record.improvementSqFt, unit: "sq_ft" },
			evidence: [makeRef("imp_sqft")],
		};
	}
	if (record.landArea) {
		facts.landArea = {
			state: "sourced",
			value: record.landArea,
			evidence: [makeRef("land_area")],
		};
	}
	if (record.yearBuilt !== undefined) {
		facts.yearBuilt = {
			state: "sourced",
			value: record.yearBuilt,
			evidence: [makeRef("year_built")],
		};
	}
	const landUse = [record.landUseCode, record.landUseDescription]
		.filter((part): part is string => Boolean(part))
		.join(" - ");
	if (landUse) {
		facts.landUse = {
			state: "sourced",
			value: landUse,
			evidence: [makeRef("land_use_code")],
		};
	}

	return {
		status: "matched",
		source: {
			source: "travis_cad",
			provider: TCAD_PROVIDER,
			status: "matched",
			dataset: `${record.dataset}@${PARCEL_ADAPTER_VERSION}`,
			rollStatus: record.rollStatus,
			taxYear: record.taxYear,
			asOf: record.asOf,
			retrievedOn: options.retrievedOn,
		},
		accountId: record.accountId,
		...(record.geoId && { geoId: record.geoId }),
		...(record.situsAddress && { situsAddress: record.situsAddress }),
		rollStatus: record.rollStatus,
		facts,
	};
}

export async function queryTravisTax(
	query: { countyFips: string; accountId: string },
	options: {
		fetchImpl?: typeof fetch;
		baseUrl?: string | undefined;
		retrievedOn: string;
		timeoutMs?: number;
		maxBytes?: number;
	},
): Promise<TravisTaxResult> {
	if (query.countyFips !== TRAVIS_COUNTY_FIPS) {
		const reason =
			"Direct tax roll extract is only supported for Travis County";
		return {
			status: "unsupported",
			source: {
				source: "travis_tax",
				provider: TRAVIS_TAX_PROVIDER,
				status: "unsupported",
				retrievedOn: options.retrievedOn,
				reason,
			},
			reason,
		};
	}
	if (!options.baseUrl) {
		const reason = "Travis tax roll extract source is not configured";
		return {
			status: "unavailable",
			source: {
				source: "travis_tax",
				provider: TRAVIS_TAX_PROVIDER,
				status: "unavailable",
				retrievedOn: options.retrievedOn,
				reason,
			},
			reason,
		};
	}

	const endpoint = `${options.baseUrl.replace(/\/+$/, "")}/${encodeURIComponent(query.accountId)}.json`;
	const fetchImpl = options.fetchImpl ?? globalThis.fetch;
	let raw: unknown;
	try {
		const response = await fetchImpl(endpoint, {
			method: "GET",
			headers: { Accept: "application/json" },
			signal: AbortSignal.timeout(options.timeoutMs ?? 6000),
		});
		if (response.status === 404) {
			const reason = "No Travis tax roll record available for account";
			return {
				status: "no_match",
				source: {
					source: "travis_tax",
					provider: TRAVIS_TAX_PROVIDER,
					status: "no_match",
					retrievedOn: options.retrievedOn,
					reason,
				},
				reason,
			};
		}
		if (!response.ok) {
			const reason = `Travis tax roll extract returned HTTP ${response.status}`;
			return {
				status: "unavailable",
				source: {
					source: "travis_tax",
					provider: TRAVIS_TAX_PROVIDER,
					status: "unavailable",
					retrievedOn: options.retrievedOn,
					reason,
				},
				reason,
			};
		}
		raw = await readBoundedJson(response, options.maxBytes ?? 64 * 1024);
	} catch {
		const reason = "Travis tax roll extract lookup failed";
		return {
			status: "unavailable",
			source: {
				source: "travis_tax",
				provider: TRAVIS_TAX_PROVIDER,
				status: "unavailable",
				retrievedOn: options.retrievedOn,
				reason,
			},
			reason,
		};
	}

	const picked = pickAllowlisted(raw, TAX_ALLOWLIST);
	const parsed = travisTaxPayloadSchema.safeParse(picked);
	if (!parsed.success || parsed.data.accountId !== query.accountId) {
		const reason = "Travis tax roll payload failed validation";
		return {
			status: "unavailable",
			source: {
				source: "travis_tax",
				provider: TRAVIS_TAX_PROVIDER,
				status: "unavailable",
				retrievedOn: options.retrievedOn,
				reason,
			},
			reason,
		};
	}

	const record = parsed.data;
	const evidence: ResearchEvidence = {
		kind: "research",
		provider: TRAVIS_TAX_PROVIDER,
		recordKey: `${TRAVIS_COUNTY_FIPS}:${record.accountId}`,
		field: "tax_roll",
		asOf: record.asOf,
		retrievedOn: options.retrievedOn,
		dataset: `${record.dataset}@${PARCEL_ADAPTER_VERSION}`,
		sourceUrl: record.sourceUrl ?? endpoint,
	};

	return {
		status: "matched",
		source: {
			source: "travis_tax",
			provider: TRAVIS_TAX_PROVIDER,
			status: "matched",
			dataset: `${record.dataset}@${PARCEL_ADAPTER_VERSION}`,
			taxYear: record.taxYear,
			asOf: record.asOf,
			retrievedOn: options.retrievedOn,
		},
		taxSummary: {
			taxYear: record.taxYear,
			...(record.billedAmountUsd !== undefined && {
				billedAmountUsd: record.billedAmountUsd,
			}),
			...(record.paidAmountUsd !== undefined && {
				paidAmountUsd: record.paidAmountUsd,
			}),
			delinquent: record.delinquent,
			...(record.delinquentAmountUsd !== undefined && {
				delinquentAmountUsd: record.delinquentAmountUsd,
			}),
			evidence,
		},
	};
}
