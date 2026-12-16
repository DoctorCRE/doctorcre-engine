import { z } from "zod";
import type { Fact } from "../../../../shared/presentation.ts";
import {
	PARCEL_ADAPTER_VERSION,
	type ParcelGeometry,
	type ParcelSourceStatus,
	type ResearchEvidence,
	readBoundedJson,
} from "./contract.ts";

const TRAVIS_COUNTY_FIPS = "48453";
const AUSTIN_ZONING_PROVIDER = "City of Austin Zoning GIS";
const AUSTIN_ZONING_DATASET = `austin-zoning-gis@${PARCEL_ADAPTER_VERSION}`;
const DEFAULT_AUSTIN_ZONING_URL =
	"https://maps.austintexas.gov/gis/rest/services/Shared/Zoning_1/MapServer/0/query";

const AUSTIN_OUT_FIELDS = [
	"ZONING_ZTYPE",
	"ZONING_BASE",
	"ORDINANCE_NUMBER",
	"EFF_DATE",
] as const;

const zoningFeatureSchema = z.object({
	attributes: z.record(z.string(), z.unknown()),
});

const zoningResponseSchema = z.object({
	error: z.unknown().optional(),
	features: z.array(zoningFeatureSchema).optional(),
});

export type AustinZoningResult =
	| {
			status: "matched";
			source: ParcelSourceStatus;
			zoning: Extract<Fact<string[]>, { state: "sourced" }>;
	  }
	| {
			status: "no_match" | "unsupported" | "unavailable";
			source: ParcelSourceStatus;
			reason: string;
	  };

function readText(
	attrs: Record<string, unknown>,
	key: string,
): string | undefined {
	const value = attrs[key];
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function readDate(
	attrs: Record<string, unknown>,
	key: string,
): string | undefined {
	const value = attrs[key];
	if (typeof value === "string") {
		const match = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
		if (match?.[1]) return match[1];
	}
	if (typeof value === "number" && Number.isFinite(value) && value > 0) {
		const parsed = new Date(value);
		if (!Number.isNaN(parsed.getTime())) {
			return parsed.toISOString().slice(0, 10);
		}
	}
	return undefined;
}

export async function queryAustinZoning(
	query: {
		countyFips: string;
		parcelId: string;
		geometry?: ParcelGeometry | undefined;
	},
	options: {
		fetchImpl?: typeof fetch;
		endpointUrl?: string | undefined;
		retrievedOn: string;
		timeoutMs?: number;
		maxBytes?: number;
	},
): Promise<AustinZoningResult> {
	if (query.countyFips !== TRAVIS_COUNTY_FIPS) {
		const reason =
			"Municipal zoning GIS is only configured for Austin in Travis County";
		return {
			status: "unsupported",
			source: {
				source: "austin_zoning",
				provider: AUSTIN_ZONING_PROVIDER,
				status: "unsupported",
				dataset: AUSTIN_ZONING_DATASET,
				retrievedOn: options.retrievedOn,
				reason,
			},
			reason,
		};
	}
	if (!query.geometry) {
		const reason = "Parcel geometry is required to join City of Austin zoning";
		return {
			status: "unavailable",
			source: {
				source: "austin_zoning",
				provider: AUSTIN_ZONING_PROVIDER,
				status: "unavailable",
				dataset: AUSTIN_ZONING_DATASET,
				retrievedOn: options.retrievedOn,
				reason,
			},
			reason,
		};
	}

	const endpoint = options.endpointUrl ?? DEFAULT_AUSTIN_ZONING_URL;
	const url = new URL(endpoint);
	url.searchParams.set(
		"geometry",
		JSON.stringify({ rings: query.geometry.rings }),
	);
	url.searchParams.set("geometryType", "esriGeometryPolygon");
	url.searchParams.set("inSR", "4326");
	url.searchParams.set("spatialRel", "esriSpatialRelIntersects");
	url.searchParams.set("outFields", AUSTIN_OUT_FIELDS.join(","));
	url.searchParams.set("returnGeometry", "false");
	url.searchParams.set("resultRecordCount", "25");
	url.searchParams.set("f", "json");

	const fetchImpl = options.fetchImpl ?? globalThis.fetch;
	let payload: unknown;
	try {
		const response = await fetchImpl(url.href, {
			method: "GET",
			headers: { Accept: "application/json" },
			signal: AbortSignal.timeout(options.timeoutMs ?? 6000),
		});
		if (!response.ok) {
			const reason = `City of Austin Zoning GIS returned HTTP ${response.status}`;
			return {
				status: "unavailable",
				source: {
					source: "austin_zoning",
					provider: AUSTIN_ZONING_PROVIDER,
					status: "unavailable",
					dataset: AUSTIN_ZONING_DATASET,
					retrievedOn: options.retrievedOn,
					reason,
				},
				reason,
			};
		}
		payload = await readBoundedJson(response, options.maxBytes ?? 256 * 1024);
	} catch {
		const reason = "City of Austin Zoning GIS lookup timed out or failed";
		return {
			status: "unavailable",
			source: {
				source: "austin_zoning",
				provider: AUSTIN_ZONING_PROVIDER,
				status: "unavailable",
				dataset: AUSTIN_ZONING_DATASET,
				retrievedOn: options.retrievedOn,
				reason,
			},
			reason,
		};
	}

	const parsed = zoningResponseSchema.safeParse(payload);
	if (!parsed.success || parsed.data.error !== undefined) {
		const reason = "City of Austin Zoning GIS returned an invalid payload";
		return {
			status: "unavailable",
			source: {
				source: "austin_zoning",
				provider: AUSTIN_ZONING_PROVIDER,
				status: "unavailable",
				dataset: AUSTIN_ZONING_DATASET,
				retrievedOn: options.retrievedOn,
				reason,
			},
			reason,
		};
	}

	const zones = new Set<string>();
	let latestAsOf: string | undefined;
	for (const feature of parsed.data.features ?? []) {
		const zone =
			readText(feature.attributes, "ZONING_ZTYPE") ??
			readText(feature.attributes, "ZONING_BASE");
		if (zone) zones.add(zone);
		const effDate = readDate(feature.attributes, "EFF_DATE");
		if (effDate && (!latestAsOf || effDate > latestAsOf)) {
			latestAsOf = effDate;
		}
	}

	const sorted = [...zones].sort((a, b) => a.localeCompare(b)).slice(0, 20);
	if (sorted.length === 0) {
		const reason = "Parcel is outside City of Austin zoning coverage";
		return {
			status: "no_match",
			source: {
				source: "austin_zoning",
				provider: AUSTIN_ZONING_PROVIDER,
				status: "no_match",
				dataset: AUSTIN_ZONING_DATASET,
				retrievedOn: options.retrievedOn,
				reason,
			},
			reason,
		};
	}

	const ref: ResearchEvidence = {
		kind: "research",
		provider: AUSTIN_ZONING_PROVIDER,
		recordKey: `${TRAVIS_COUNTY_FIPS}:${query.parcelId}`,
		field: "ZONING_ZTYPE",
		...(latestAsOf && { asOf: latestAsOf }),
		retrievedOn: options.retrievedOn,
		dataset: AUSTIN_ZONING_DATASET,
		sourceUrl: endpoint,
	};

	return {
		status: "matched",
		source: {
			source: "austin_zoning",
			provider: AUSTIN_ZONING_PROVIDER,
			status: "matched",
			dataset: AUSTIN_ZONING_DATASET,
			...(latestAsOf && { asOf: latestAsOf }),
			retrievedOn: options.retrievedOn,
		},
		zoning: {
			state: "sourced",
			value: sorted,
			evidence: [ref],
		},
	};
}
