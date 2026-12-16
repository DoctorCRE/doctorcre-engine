import { z } from "zod";
import type { ListingFacts } from "../../../../shared/presentation.ts";
import {
	normalizeSitusStreet,
	PARCEL_ADAPTER_VERSION,
	type ParcelChoice,
	type ParcelGeometry,
	type ParcelSourceStatus,
	type ResearchEvidence,
	readBoundedJson,
} from "./contract.ts";

const STRATMAP_PROVIDER = "Texas StratMap";
const STRATMAP_DATASET = `stratmap_land_parcels_48_most_recent@${PARCEL_ADAPTER_VERSION}`;
const DEFAULT_STRATMAP_URL =
	"https://feature.geographic.texas.gov/arcgis/rest/services/Parcels/stratmap_land_parcels_48_most_recent/MapServer/0/query";

// Explicitly exclude mail_addr, mail_line1, mail_city, mail_stat, mail_zip, and care_of.
const STRATMAP_OUT_FIELDS = [
	"prop_id",
	"geo_id",
	"fips",
	"county",
	"owner_name",
	"situs_addr",
	"situs_num",
	"situs_stre",
	"situs_city",
	"situs_stat",
	"situs_zip",
	"tax_year",
	"mkt_value",
	"legal_area",
	"gis_area",
	"lgl_area_unit",
	"gis_area_unit",
	"year_built",
	"stat_land_use",
	"loc_land_use",
] as const;

const SAFE_ID_PATTERN = /^[A-Za-z0-9._\-\s]{1,64}$/;
const SAFE_SITUS_PATTERN = /^[A-Z0-9\s\-/]{1,160}$/;

const ringPointSchema = z.tuple([
	z.number().min(-180).max(180),
	z.number().min(-90).max(90),
]);
const geometrySchema = z.object({
	rings: z.array(z.array(ringPointSchema).min(3)).min(1),
});

const rawFeatureSchema = z.object({
	attributes: z.record(z.string(), z.unknown()),
	geometry: z.unknown().optional(),
});

const arcgisResponseSchema = z.object({
	error: z.unknown().optional(),
	features: z.array(rawFeatureSchema).optional(),
});

type StratMapQuery = {
	countyFips: string;
	parcelId?: string | undefined;
	geoId?: string | undefined;
	situsStreet: string;
};

export type StratMapResult =
	| {
			status: "matched";
			source: ParcelSourceStatus;
			parcelId: string;
			geoId?: string | undefined;
			situsAddress?: string | undefined;
			facts: ListingFacts;
			geometry?: ParcelGeometry | undefined;
	  }
	| {
			status: "ambiguous";
			source: ParcelSourceStatus;
			matches: [ParcelChoice, ParcelChoice, ...ParcelChoice[]];
	  }
	| {
			status: "no_match" | "unavailable";
			source: ParcelSourceStatus;
			reason: string;
	  };

function escapeSql(value: string): string {
	return value.replace(/'/g, "''");
}

function buildWhereClause(query: StratMapQuery): string | null {
	if (!/^\d{5}$/.test(query.countyFips)) return null;
	if (query.parcelId) {
		const trimmed = query.parcelId.trim();
		if (!SAFE_ID_PATTERN.test(trimmed)) return null;
		return `fips = '${query.countyFips}' AND prop_id = '${escapeSql(trimmed)}'`;
	}
	if (query.geoId) {
		const trimmed = query.geoId.trim();
		if (!SAFE_ID_PATTERN.test(trimmed)) return null;
		return `fips = '${query.countyFips}' AND geo_id = '${escapeSql(trimmed)}'`;
	}
	const situs = normalizeSitusStreet(query.situsStreet);
	if (!situs || !SAFE_SITUS_PATTERN.test(situs)) return null;
	return `fips = '${query.countyFips}' AND UPPER(situs_addr) = '${escapeSql(situs)}'`;
}

function readString(
	attrs: Record<string, unknown>,
	key: string,
): string | undefined {
	const value = attrs[key];
	if (typeof value === "number" && Number.isFinite(value)) return String(value);
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function readNumber(
	attrs: Record<string, unknown>,
	key: string,
): number | undefined {
	const value = attrs[key];
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string") {
		const cleaned = value.trim().replace(/[$,]/g, "");
		if (/^\d+(?:\.\d+)?$/.test(cleaned)) {
			const parsed = Number(cleaned);
			return Number.isFinite(parsed) ? parsed : undefined;
		}
	}
	return undefined;
}

function readIntInRange(
	attrs: Record<string, unknown>,
	key: string,
	min: number,
	max: number,
): number | undefined {
	const value = readNumber(attrs, key);
	if (value === undefined || !Number.isInteger(value)) return undefined;
	return value >= min && value <= max ? value : undefined;
}

function parseAreaUnit(raw: string | undefined): "acre" | "sq_ft" | undefined {
	const unit = raw?.toUpperCase();
	if (!unit) return undefined;
	if (unit === "AC" || unit === "ACRE" || unit === "ACRES") return "acre";
	if (
		unit === "SF" ||
		unit === "SQFT" ||
		unit === "SQ_FT" ||
		unit === "SQ FT" ||
		unit === "SQUARE FEET" ||
		unit === "SQUARE FOOT"
	) {
		return "sq_ft";
	}
	return undefined;
}

function readLandArea(
	attrs: Record<string, unknown>,
): { amount: number; unit: "acre" | "sq_ft"; field: string } | undefined {
	const legalArea = readNumber(attrs, "legal_area");
	const legalUnit = parseAreaUnit(readString(attrs, "lgl_area_unit"));
	if (legalArea !== undefined && legalArea > 0 && legalUnit) {
		return { amount: legalArea, unit: legalUnit, field: "legal_area" };
	}
	const gisArea = readNumber(attrs, "gis_area");
	const gisUnit = parseAreaUnit(readString(attrs, "gis_area_unit"));
	if (gisArea !== undefined && gisArea > 0 && gisUnit) {
		return { amount: gisArea, unit: gisUnit, field: "gis_area" };
	}
	return undefined;
}

function readSitus(attrs: Record<string, unknown>): string | undefined {
	const direct = readString(attrs, "situs_addr");
	if (direct) return direct;
	const parts = [
		readString(attrs, "situs_num"),
		readString(attrs, "situs_stre"),
	].filter((part): part is string => Boolean(part));
	return parts.length ? parts.join(" ") : undefined;
}

function readLandUse(
	attrs: Record<string, unknown>,
): { value: string; field: string } | undefined {
	const local = readString(attrs, "loc_land_use");
	const state = readString(attrs, "stat_land_use");
	if (local && state && local !== state) {
		return { value: `${state} / ${local}`, field: "stat_land_use" };
	}
	if (state) return { value: state, field: "stat_land_use" };
	if (local) return { value: local, field: "loc_land_use" };
	return undefined;
}

function evidence(
	recordKey: string,
	field: string,
	retrievedOn: string,
	sourceUrl: string,
): ResearchEvidence {
	return {
		kind: "research",
		provider: STRATMAP_PROVIDER,
		recordKey,
		field,
		retrievedOn,
		dataset: STRATMAP_DATASET,
		sourceUrl,
	};
}

function extractGeometry(raw: unknown): ParcelGeometry | undefined {
	const parsed = geometrySchema.safeParse(raw);
	return parsed.success ? { rings: parsed.data.rings } : undefined;
}

function toChoice(
	countyFips: string,
	parcelId: string,
	attrs: Record<string, unknown>,
): ParcelChoice {
	const geoId = readString(attrs, "geo_id");
	const situsAddress = readSitus(attrs);
	const ownerOfRecord = readString(attrs, "owner_name");
	const taxYear = readIntInRange(attrs, "tax_year", 1900, 2200);
	const marketValueUsd = readNumber(attrs, "mkt_value");
	const landUse = readLandUse(attrs)?.value;
	return {
		parcelKey: `${countyFips}:${parcelId}`,
		countyFips,
		parcelId,
		...(geoId && { geoId }),
		...(situsAddress && { situsAddress }),
		...(ownerOfRecord && { ownerOfRecord }),
		...(taxYear !== undefined && { taxYear }),
		...(taxYear !== undefined &&
			marketValueUsd !== undefined &&
			marketValueUsd >= 0 && { marketValueUsd }),
		...(landUse && { landUse }),
		provider: STRATMAP_PROVIDER,
	};
}

type StratMapEntry = {
	attrs: Record<string, unknown>;
	geometry?: ParcelGeometry | undefined;
};

function groupStratMapFeatures(
	features: readonly z.infer<typeof rawFeatureSchema>[],
	countyFips: string,
): Map<string, StratMapEntry> {
	const byParcel = new Map<string, StratMapEntry>();
	for (const feature of features) {
		const parcelId = readString(feature.attributes, "prop_id");
		if (!parcelId) continue;
		const featureFips = readString(feature.attributes, "fips");
		if (featureFips && featureFips !== countyFips) continue;
		if (!byParcel.has(parcelId)) {
			byParcel.set(parcelId, {
				attrs: feature.attributes,
				geometry: extractGeometry(feature.geometry),
			});
		}
	}
	return byParcel;
}

function buildStratMapFacts(
	parcelId: string,
	recordKey: string,
	attrs: Record<string, unknown>,
	retrievedOn: string,
	endpoint: string,
): { facts: ListingFacts; taxYear: number | undefined } {
	const taxYear = readIntInRange(attrs, "tax_year", 1900, 2200);
	const mktValue = readNumber(attrs, "mkt_value");
	const owner = readString(attrs, "owner_name");
	const landArea = readLandArea(attrs);
	const yearBuilt = readIntInRange(attrs, "year_built", 1800, 2100);
	const landUse = readLandUse(attrs);

	const facts: ListingFacts = {
		parcelId: {
			state: "sourced",
			value: parcelId,
			evidence: [evidence(recordKey, "prop_id", retrievedOn, endpoint)],
		},
	};
	if (owner) {
		facts.ownerOfRecord = {
			state: "sourced",
			value: owner,
			evidence: [evidence(recordKey, "owner_name", retrievedOn, endpoint)],
		};
	}
	// Tax year and market value appear together only when both are supported by evidence.
	if (taxYear !== undefined && mktValue !== undefined && mktValue >= 0) {
		facts.marketValue = {
			state: "sourced",
			value: { amount: mktValue, unit: "USD", taxYear },
			evidence: [evidence(recordKey, "mkt_value", retrievedOn, endpoint)],
		};
	}
	if (landArea) {
		facts.landArea = {
			state: "sourced",
			value: { amount: landArea.amount, unit: landArea.unit },
			evidence: [evidence(recordKey, landArea.field, retrievedOn, endpoint)],
		};
	}
	if (yearBuilt !== undefined) {
		facts.yearBuilt = {
			state: "sourced",
			value: yearBuilt,
			evidence: [evidence(recordKey, "year_built", retrievedOn, endpoint)],
		};
	}
	if (landUse) {
		facts.landUse = {
			state: "sourced",
			value: landUse.value,
			evidence: [evidence(recordKey, landUse.field, retrievedOn, endpoint)],
		};
	}
	return { facts, taxYear };
}

function buildStratMapMatch(
	countyFips: string,
	parcelId: string,
	entry: StratMapEntry,
	retrievedOn: string,
	endpoint: string,
): StratMapResult {
	const { attrs, geometry } = entry;
	const geoId = readString(attrs, "geo_id");
	const situsAddress = readSitus(attrs);
	const recordKey = `${countyFips}:${parcelId}`;
	const { facts, taxYear } = buildStratMapFacts(
		parcelId,
		recordKey,
		attrs,
		retrievedOn,
		endpoint,
	);
	return {
		status: "matched",
		source: {
			source: "stratmap",
			provider: STRATMAP_PROVIDER,
			status: "matched",
			dataset: STRATMAP_DATASET,
			...(taxYear !== undefined && { taxYear }),
			retrievedOn,
		},
		parcelId,
		...(geoId && { geoId }),
		...(situsAddress && { situsAddress }),
		facts,
		...(geometry && { geometry }),
	};
}

export async function queryStratMap(
	query: StratMapQuery,
	options: {
		fetchImpl?: typeof fetch;
		endpointUrl?: string;
		retrievedOn: string;
		timeoutMs?: number;
		maxBytes?: number;
	},
): Promise<StratMapResult> {
	const endpoint = options.endpointUrl ?? DEFAULT_STRATMAP_URL;
	const where = buildWhereClause(query);
	if (!where) {
		return noMatch(
			options.retrievedOn,
			"No valid situs or parcel identifier to query StratMap",
		);
	}

	const url = new URL(endpoint);
	url.searchParams.set("where", where);
	url.searchParams.set("outFields", STRATMAP_OUT_FIELDS.join(","));
	url.searchParams.set("returnGeometry", "true");
	url.searchParams.set("outSR", "4326");
	url.searchParams.set("geometryPrecision", "6");
	url.searchParams.set("resultRecordCount", "10");
	url.searchParams.set("f", "json");

	const fetchImpl = options.fetchImpl ?? globalThis.fetch;
	let payload: unknown;
	try {
		const response = await fetchImpl(url.href, {
			method: "GET",
			headers: { Accept: "application/json" },
			signal: AbortSignal.timeout(options.timeoutMs ?? 8000),
		});
		if (!response.ok) {
			return unavailable(
				options.retrievedOn,
				`StratMap returned HTTP ${response.status}`,
			);
		}
		payload = await readBoundedJson(response, options.maxBytes ?? 512 * 1024);
	} catch {
		return unavailable(
			options.retrievedOn,
			"StratMap lookup timed out or failed",
		);
	}

	const parsed = arcgisResponseSchema.safeParse(payload);
	if (!parsed.success || parsed.data.error !== undefined) {
		return unavailable(
			options.retrievedOn,
			"StratMap returned an invalid payload",
		);
	}

	const byParcel = groupStratMapFeatures(
		parsed.data.features ?? [],
		query.countyFips,
	);
	if (byParcel.size === 0) {
		return noMatch(
			options.retrievedOn,
			"No matching parcel found in Texas StratMap",
		);
	}
	if (byParcel.size > 1) {
		const choices = [...byParcel.entries()]
			.sort(([left], [right]) => left.localeCompare(right))
			.slice(0, 10)
			.map(([parcelId, entry]) =>
				toChoice(query.countyFips, parcelId, entry.attrs),
			);
		const [first, second, ...rest] = choices;
		if (!first || !second) {
			return unavailable(
				options.retrievedOn,
				"Unexpected empty ambiguous choices",
			);
		}
		return {
			status: "ambiguous",
			source: {
				source: "stratmap",
				provider: STRATMAP_PROVIDER,
				status: "ambiguous",
				dataset: STRATMAP_DATASET,
				retrievedOn: options.retrievedOn,
				reason: "Multiple parcels matched in Texas StratMap",
			},
			matches: [first, second, ...rest],
		};
	}

	const firstEntry = [...byParcel.entries()][0];
	if (!firstEntry) {
		return unavailable(options.retrievedOn, "Missing StratMap match entry");
	}
	const [parcelId, entry] = firstEntry;
	return buildStratMapMatch(
		query.countyFips,
		parcelId,
		entry,
		options.retrievedOn,
		endpoint,
	);
}

function noMatch(retrievedOn: string, reason: string): StratMapResult {
	return {
		status: "no_match",
		source: {
			source: "stratmap",
			provider: STRATMAP_PROVIDER,
			status: "no_match",
			dataset: STRATMAP_DATASET,
			retrievedOn,
			reason,
		},
		reason,
	};
}

function unavailable(retrievedOn: string, reason: string): StratMapResult {
	return {
		status: "unavailable",
		source: {
			source: "stratmap",
			provider: STRATMAP_PROVIDER,
			status: "unavailable",
			dataset: STRATMAP_DATASET,
			retrievedOn,
			reason,
		},
		reason,
	};
}
