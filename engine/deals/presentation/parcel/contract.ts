import { z } from "zod";
import {
	type Candidate,
	candidateSchema,
	type EvidenceRef,
	listingFactsSchema,
} from "../../../../shared/presentation.ts";

export const PARCEL_ADAPTER_VERSION = "parcel-v1";

const label = z.string().trim().min(1).max(300);
const id = z.uuid().transform((value) => value.toLowerCase());
const fips = z.string().regex(/^\d{5}$/);
const isoDate = z.iso.date();

export type ResearchEvidence = Extract<EvidenceRef, { kind: "research" }>;

const parcelOutcomeSchema = z.enum([
	"matched",
	"ambiguous",
	"no_match",
	"unsupported",
	"unavailable",
]);

export const rollStatusSchema = z.enum([
	"certified",
	"preliminary",
	"supplemental",
]);
export type RollStatus = z.infer<typeof rollStatusSchema>;

export type CountyJurisdiction = {
	fips: string;
	countyName: string | null;
	state: "TX";
	stratmap: true;
	directAppraisal: "travis_cad" | null;
	directTax: "travis_tax" | null;
	municipalZoning: "austin_gis" | null;
};

const SEEDED_TX_COUNTIES: Readonly<Record<string, CountyJurisdiction>> = {
	"48453": {
		fips: "48453",
		countyName: "Travis County",
		state: "TX",
		stratmap: true,
		directAppraisal: "travis_cad",
		directTax: "travis_tax",
		municipalZoning: "austin_gis",
	},
	"48491": {
		fips: "48491",
		countyName: "Williamson County",
		state: "TX",
		stratmap: true,
		directAppraisal: null,
		directTax: null,
		municipalZoning: null,
	},
	"48029": {
		fips: "48029",
		countyName: "Bexar County",
		state: "TX",
		stratmap: true,
		directAppraisal: null,
		directTax: null,
		municipalZoning: null,
	},
	"48113": {
		fips: "48113",
		countyName: "Dallas County",
		state: "TX",
		stratmap: true,
		directAppraisal: null,
		directTax: null,
		municipalZoning: null,
	},
	"48201": {
		fips: "48201",
		countyName: "Harris County",
		state: "TX",
		stratmap: true,
		directAppraisal: null,
		directTax: null,
		municipalZoning: null,
	},
};

export function resolveJurisdiction(
	countyFips: string | undefined,
): CountyJurisdiction | null {
	if (!countyFips || !/^\d{5}$/.test(countyFips)) return null;
	const seeded = SEEDED_TX_COUNTIES[countyFips];
	if (seeded) return seeded;
	if (countyFips.startsWith("48")) {
		return {
			fips: countyFips,
			countyName: null,
			state: "TX",
			stratmap: true,
			directAppraisal: null,
			directTax: null,
			municipalZoning: null,
		};
	}
	return null;
}

const STREET_ABBREVIATIONS: Readonly<Record<string, string>> = {
	AVENUE: "AVE",
	BOULEVARD: "BLVD",
	CIRCLE: "CIR",
	COURT: "CT",
	DRIVE: "DR",
	EAST: "E",
	EXPRESSWAY: "EXPY",
	FREEWAY: "FWY",
	HIGHWAY: "HWY",
	LANE: "LN",
	NORTH: "N",
	NORTHEAST: "NE",
	NORTHWEST: "NW",
	PARKWAY: "PKWY",
	PLACE: "PL",
	ROAD: "RD",
	SOUTH: "S",
	SOUTHEAST: "SE",
	SOUTHWEST: "SW",
	STREET: "ST",
	TERRACE: "TER",
	TRAIL: "TRL",
	WAY: "WAY",
	WEST: "W",
};

export function normalizeSitusStreet(street: string): string {
	const cleaned = street
		.toUpperCase()
		.replace(/[.,#]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	if (!cleaned) return "";
	return cleaned
		.split(" ")
		.map((token) => STREET_ABBREVIATIONS[token] ?? token)
		.join(" ");
}

function normalizeOptional(value: string | undefined): string {
	return value ? value.trim().toUpperCase().replace(/\s+/g, " ") : "";
}

export function candidateIdentityKey(
	candidateId: string,
	identity: Candidate["identity"],
	offering: Candidate["offering"],
): string {
	return JSON.stringify([
		candidateId.toLowerCase(),
		normalizeSitusStreet(identity.address.street),
		normalizeOptional(identity.address.city),
		normalizeOptional(identity.address.region),
		normalizeOptional(identity.address.postalCode),
		normalizeOptional(identity.suite),
		normalizeOptional(identity.listingKey),
		offering,
	]);
}

export type ParcelGeometry = {
	rings: [number, number][][];
};

export const parcelLookupRequestSchema = z.strictObject({
	candidateId: id,
	baseRevision: z.int().min(0).max(2_147_483_646),
	identity: candidateSchema.shape.identity,
	offering: candidateSchema.shape.offering,
	countyFips: fips.optional(),
	parcelId: z.string().trim().min(1).max(64).optional(),
	geoId: z.string().trim().min(1).max(64).optional(),
});
export type ParcelLookupRequest = z.infer<typeof parcelLookupRequestSchema>;

const parcelChoiceSchema = z.strictObject({
	parcelKey: label,
	countyFips: fips,
	parcelId: z.string().trim().min(1).max(64),
	geoId: z.string().trim().min(1).max(64).optional(),
	situsAddress: label.optional(),
	ownerOfRecord: label.optional(),
	taxYear: z.int().min(1900).max(2200).optional(),
	marketValueUsd: z.number().nonnegative().optional(),
	landUse: label.optional(),
	provider: label,
	asOf: isoDate.optional(),
});
export type ParcelChoice = z.infer<typeof parcelChoiceSchema>;

const researchEvidenceSchema = z.strictObject({
	kind: z.literal("research"),
	provider: label,
	recordKey: label,
	field: label,
	asOf: isoDate.optional(),
	retrievedOn: isoDate,
	dataset: label,
	sourceUrl: z.httpUrl().max(2048).optional(),
}) satisfies z.ZodType<ResearchEvidence>;

const parcelTaxSummarySchema = z.strictObject({
	taxYear: z.int().min(1900).max(2200),
	billedAmountUsd: z.number().nonnegative().optional(),
	paidAmountUsd: z.number().nonnegative().optional(),
	delinquent: z.boolean(),
	delinquentAmountUsd: z.number().nonnegative().optional(),
	evidence: researchEvidenceSchema,
});
export type ParcelTaxSummary = z.infer<typeof parcelTaxSummarySchema>;

const parcelSourceStatusSchema = z.strictObject({
	source: z.enum(["stratmap", "travis_cad", "travis_tax", "austin_zoning"]),
	provider: label,
	status: parcelOutcomeSchema,
	dataset: label.optional(),
	rollStatus: rollStatusSchema.optional(),
	taxYear: z.int().min(1900).max(2200).optional(),
	asOf: isoDate.optional(),
	retrievedOn: isoDate,
	reason: label.optional(),
});
export type ParcelSourceStatus = z.infer<typeof parcelSourceStatusSchema>;

const matchedParcelSchema = z.strictObject({
	parcelKey: label,
	countyFips: fips,
	parcelId: z.string().trim().min(1).max(64),
	geoId: z.string().trim().min(1).max(64).optional(),
	situsAddress: label.optional(),
	rollStatus: rollStatusSchema.optional(),
	facts: listingFactsSchema,
	taxSummary: parcelTaxSummarySchema.optional(),
});

const baseLookupFields = {
	candidateId: id,
	baseRevision: z.int().min(0).max(2_147_483_646),
	identityKey: z.string().min(1).max(1500),
	countyFips: fips.nullable(),
	adapterVersion: label,
	retrievedOn: isoDate,
	sources: z.array(parcelSourceStatusSchema).max(12),
};

export const parcelLookupResultSchema = z.discriminatedUnion("status", [
	z.strictObject({
		...baseLookupFields,
		status: z.literal("matched"),
		parcel: matchedParcelSchema,
	}),
	z.strictObject({
		...baseLookupFields,
		status: z.literal("ambiguous"),
		matches: z
			.tuple([parcelChoiceSchema, parcelChoiceSchema], parcelChoiceSchema)
			.refine((items) => items.length <= 10),
	}),
	z.strictObject({
		...baseLookupFields,
		status: z.literal("no_match"),
		reason: label,
	}),
	z.strictObject({
		...baseLookupFields,
		status: z.literal("unsupported"),
		reason: label,
	}),
	z.strictObject({
		...baseLookupFields,
		status: z.literal("unavailable"),
		reason: label,
	}),
]);
export type ParcelLookupResult = z.infer<typeof parcelLookupResultSchema>;

export const parcelApplyRequestSchema = z.strictObject({
	candidateId: id,
	baseRevision: z.int().min(0).max(2_147_483_646),
	idempotencyKey: id,
	identityKey: z.string().min(1).max(1500),
	includeOwnerOfRecord: z.boolean(),
	lookup: parcelLookupResultSchema,
});

export function todayIsoDate(now = new Date()): string {
	return now.toISOString().slice(0, 10);
}

export async function readBoundedJson(
	response: Response,
	maxBytes: number,
): Promise<unknown> {
	const raw = await response.text();
	if (new TextEncoder().encode(raw).byteLength > maxBytes) {
		throw new Error("Upstream parcel payload exceeded byte limit");
	}
	return JSON.parse(raw);
}
