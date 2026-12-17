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
	"https://services.arcgis.com/0L95CJ0VTaxqcmED/arcgis/rest/services/PLANNINGCADASTRE_zoning_small_map_scale/FeatureServer/0/query";

const AUSTIN_OUT_FIELDS = ["ZONING_ZTYPE", "ZONING_BASE"] as const;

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

function statusResult(
	status: "no_match" | "unsupported" | "unavailable",
	retrievedOn: string,
	reason: string,
): AustinZoningResult {
	return {
		status,
		source: {
			source: "austin_zoning",
			provider: AUSTIN_ZONING_PROVIDER,
			status,
			dataset: AUSTIN_ZONING_DATASET,
			retrievedOn,
			reason,
		},
		reason,
	};
}

const GEOMETRY_EPSILON = 1e-12;

function ringAreaAndCentroid(
	ring: readonly [number, number][],
): { absArea: number; cx: number; cy: number } | undefined {
	let twiceArea = 0;
	let cxSum = 0;
	let cySum = 0;
	for (let i = 0; i < ring.length; i++) {
		const a = ring[i];
		const b = ring[(i + 1) % ring.length];
		if (!a || !b) continue;
		const cross = a[0] * b[1] - b[0] * a[1];
		twiceArea += cross;
		cxSum += (a[0] + b[0]) * cross;
		cySum += (a[1] + b[1]) * cross;
	}
	const absArea = Math.abs(twiceArea) / 2;
	if (absArea <= 1e-16) return undefined;
	return {
		absArea,
		cx: cxSum / (3 * twiceArea),
		cy: cySum / (3 * twiceArea),
	};
}

function isPointOnSegment(
	px: number,
	py: number,
	ax: number,
	ay: number,
	bx: number,
	by: number,
): boolean {
	const dx = bx - ax;
	const dy = by - ay;
	const length = Math.hypot(dx, dy);
	if (length <= GEOMETRY_EPSILON) {
		return Math.hypot(px - ax, py - ay) <= GEOMETRY_EPSILON;
	}
	const cross = Math.abs(dx * (py - ay) - dy * (px - ax));
	if (cross > GEOMETRY_EPSILON * length) return false;
	return (
		px >= Math.min(ax, bx) - GEOMETRY_EPSILON &&
		px <= Math.max(ax, bx) + GEOMETRY_EPSILON &&
		py >= Math.min(ay, by) - GEOMETRY_EPSILON &&
		py <= Math.max(ay, by) + GEOMETRY_EPSILON
	);
}

function ringRayState(
	px: number,
	py: number,
	ring: readonly [number, number][],
): "on_edge" | "odd" | "even" {
	let odd = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
		const a = ring[j];
		const b = ring[i];
		if (!a || !b) continue;
		if (isPointOnSegment(px, py, a[0], a[1], b[0], b[1])) return "on_edge";
		if (b[1] > py === a[1] > py) continue;
		const intersectX = b[0] + ((py - b[1]) * (a[0] - b[0])) / (a[1] - b[1]);
		if (px < intersectX) odd = !odd;
	}
	return odd ? "odd" : "even";
}

function isStrictlyInsideRings(
	px: number,
	py: number,
	rings: readonly [number, number][][],
): boolean {
	let inside = false;
	for (const ring of rings) {
		const state = ringRayState(px, py, ring);
		if (state === "on_edge") return false;
		if (state === "odd") inside = !inside;
	}
	return inside;
}

function scanlineIntersections(
	y: number,
	rings: readonly [number, number][][],
): number[] {
	const xs: number[] = [];
	for (const ring of rings) {
		for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
			const a = ring[j];
			const b = ring[i];
			if (!a || !b) continue;
			if (b[1] > y !== a[1] > y) {
				xs.push(b[0] + ((y - b[1]) * (a[0] - b[0])) / (a[1] - b[1]));
			}
		}
	}
	return xs.sort((left, right) => left - right);
}

function scanlineInteriorPoint(
	rings: readonly [number, number][][],
): [number, number] | undefined {
	const ys = [
		...new Set(rings.flatMap((ring) => ring.map((point) => point[1]))),
	].sort((left, right) => left - right);
	let bestWidth = GEOMETRY_EPSILON;
	let bestPoint: [number, number] | undefined;
	for (let i = 0; i + 1 < ys.length; i++) {
		const y0 = ys[i];
		const y1 = ys[i + 1];
		if (y0 === undefined || y1 === undefined || y1 - y0 <= GEOMETRY_EPSILON) {
			continue;
		}
		const y = (y0 + y1) / 2;
		const xs = scanlineIntersections(y, rings);
		for (let k = 0; k + 1 < xs.length; k += 2) {
			const x0 = xs[k];
			const x1 = xs[k + 1];
			if (x0 === undefined || x1 === undefined) continue;
			const width = x1 - x0;
			if (width > bestWidth) {
				bestWidth = width;
				bestPoint = [(x0 + x1) / 2, y];
			}
		}
	}
	return bestPoint;
}

// Query an interior point instead of the full parcel boundary so shared lot lines
// never pull in adjacent neighbor zoning districts.
function interiorPointOfPolygon(
	geometry: ParcelGeometry,
): [number, number] | undefined {
	let largest: { absArea: number; cx: number; cy: number } | undefined;
	for (const ring of geometry.rings) {
		const stats = ringAreaAndCentroid(ring);
		if (stats && (!largest || stats.absArea > largest.absArea)) {
			largest = stats;
		}
	}
	if (!largest) return undefined;
	if (isStrictlyInsideRings(largest.cx, largest.cy, geometry.rings)) {
		return [largest.cx, largest.cy];
	}
	return scanlineInteriorPoint(geometry.rings);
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
		return statusResult(
			"unsupported",
			options.retrievedOn,
			"Municipal zoning GIS is only configured for Austin in Travis County",
		);
	}
	if (!query.geometry) {
		return statusResult(
			"unavailable",
			options.retrievedOn,
			"Parcel geometry is required to join City of Austin zoning",
		);
	}
	const interiorPoint = interiorPointOfPolygon(query.geometry);
	if (!interiorPoint) {
		return statusResult(
			"unavailable",
			options.retrievedOn,
			"Parcel geometry has no interior area for City of Austin zoning lookup",
		);
	}

	const endpoint = options.endpointUrl ?? DEFAULT_AUSTIN_ZONING_URL;
	const formBody = new URLSearchParams({
		geometry: JSON.stringify({ x: interiorPoint[0], y: interiorPoint[1] }),
		geometryType: "esriGeometryPoint",
		inSR: "4326",
		spatialRel: "esriSpatialRelIntersects",
		outFields: AUSTIN_OUT_FIELDS.join(","),
		returnGeometry: "false",
		resultRecordCount: "25",
		f: "json",
	});

	const fetchImpl = options.fetchImpl ?? globalThis.fetch;
	let payload: unknown;
	try {
		const response = await fetchImpl(endpoint, {
			method: "POST",
			headers: {
				Accept: "application/json",
				"Content-Type": "application/x-www-form-urlencoded",
			},
			body: formBody.toString(),
			signal: AbortSignal.timeout(options.timeoutMs ?? 6000),
		});
		if (!response.ok) {
			return statusResult(
				"unavailable",
				options.retrievedOn,
				`City of Austin Zoning GIS returned HTTP ${response.status}`,
			);
		}
		payload = await readBoundedJson(response, options.maxBytes ?? 256 * 1024);
	} catch {
		return statusResult(
			"unavailable",
			options.retrievedOn,
			"City of Austin Zoning GIS lookup timed out or failed",
		);
	}

	const parsed = zoningResponseSchema.safeParse(payload);
	if (!parsed.success || parsed.data.error !== undefined) {
		return statusResult(
			"unavailable",
			options.retrievedOn,
			"City of Austin Zoning GIS returned an invalid payload",
		);
	}

	const zones = new Set<string>();
	for (const feature of parsed.data.features ?? []) {
		const zone =
			readText(feature.attributes, "ZONING_ZTYPE") ??
			readText(feature.attributes, "ZONING_BASE");
		if (zone) zones.add(zone);
	}

	const sorted = [...zones].sort((a, b) => a.localeCompare(b)).slice(0, 20);
	if (sorted.length === 0) {
		return statusResult(
			"no_match",
			options.retrievedOn,
			"Parcel is outside City of Austin zoning coverage",
		);
	}

	const ref: ResearchEvidence = {
		kind: "research",
		provider: AUSTIN_ZONING_PROVIDER,
		recordKey: `${TRAVIS_COUNTY_FIPS}:${query.parcelId}`,
		field: "ZONING_ZTYPE",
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
			retrievedOn: options.retrievedOn,
		},
		zoning: {
			state: "sourced",
			value: sorted,
			evidence: [ref],
		},
	};
}
