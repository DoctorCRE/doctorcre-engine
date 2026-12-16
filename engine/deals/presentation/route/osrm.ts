import { z } from "zod";
import type {
	TourCoordinate,
	TourRouteFetchOutcome,
	TourRouteLeg,
	TourRouteResult,
} from "../../../../shared/tours.ts";
import { roadSecondsToMinutes, routeBindingKey } from "../../tour-plan.ts";

type OsrmRouteStop = {
	stopId: string;
	point: TourCoordinate;
};

export type OsrmRouteRequest = {
	baseUrl: string;
	stops: readonly OsrmRouteStop[];
	provider?: string | undefined;
	fetchImpl?: typeof fetch | undefined;
	timeoutMs?: number | undefined;
	maxResponseBytes?: number | undefined;
	maxSnapMeters?: number | undefined;
	now?: (() => string) | undefined;
};

const MAX_STOPS = 100;
const MAX_DURATION_SECONDS = 24 * 60 * 60;
const MAX_DISTANCE_METERS = 5_000_000;
const MAX_GEOMETRY_POINTS = 25_000;
const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_MAX_BYTES = 1_048_576;
const DEFAULT_MAX_SNAP_METERS = 500;

const coordSchema = z.tuple([
	z.number().finite().min(-180).max(180),
	z.number().finite().min(-90).max(90),
]);

const lineStringSchema = z.object({
	type: z.literal("LineString"),
	coordinates: z.array(coordSchema).min(2).max(MAX_GEOMETRY_POINTS),
});

const osrmResponseSchema = z.object({
	code: z.literal("Ok"),
	data_version: z.string().trim().min(1).max(120).optional(),
	waypoints: z.array(
		z.object({
			location: coordSchema,
			distance: z.number().finite().min(0).optional(),
		}),
	),
	routes: z
		.array(
			z.object({
				duration: z.number().finite().min(0).max(MAX_DURATION_SECONDS),
				distance: z.number().finite().min(0).max(MAX_DISTANCE_METERS),
				geometry: lineStringSchema,
				legs: z.array(
					z.object({
						duration: z.number().finite().min(0).max(MAX_DURATION_SECONDS),
						distance: z.number().finite().min(0).max(MAX_DISTANCE_METERS),
						geometry: lineStringSchema.optional(),
						steps: z
							.array(
								z.object({
									geometry: lineStringSchema.optional(),
								}),
							)
							.optional(),
					}),
				),
			}),
		)
		.min(1),
});

type ParsedOsrmResponse = z.infer<typeof osrmResponseSchema>;

function haversineMeters(a: TourCoordinate, b: TourCoordinate): number {
	const radians = Math.PI / 180;
	const dLat = (b[1] - a[1]) * radians;
	const dLon = (b[0] - a[0]) * radians;
	const s =
		Math.sin(dLat / 2) ** 2 +
		Math.cos(a[1] * radians) *
			Math.cos(b[1] * radians) *
			Math.sin(dLon / 2) ** 2;
	return 2 * 6_371_000 * Math.asin(Math.sqrt(Math.min(1, s)));
}

function validCoordinate(point: TourCoordinate): boolean {
	return (
		Number.isFinite(point[0]) &&
		Number.isFinite(point[1]) &&
		point[0] >= -180 &&
		point[0] <= 180 &&
		point[1] >= -90 &&
		point[1] <= 90
	);
}

function buildOsrmEndpoint(
	rawBaseUrl: string,
	stops: readonly OsrmRouteStop[],
): string | null {
	let base: URL;
	try {
		base = new URL(rawBaseUrl);
	} catch {
		return null;
	}
	if (
		(base.protocol !== "https:" && base.protocol !== "http:") ||
		base.username ||
		base.password
	) {
		return null;
	}
	// Only numeric lon,lat pairs leave the Engine; client names, addresses, and notes never do.
	const coordinates = stops
		.map(({ point }) => `${point[0]},${point[1]}`)
		.join(";");
	const endpoint = new URL(
		`${base.pathname.replace(/\/$/, "")}/route/v1/driving/${coordinates}`,
		base.origin,
	);
	endpoint.search =
		"overview=full&geometries=geojson&steps=true&annotations=false";
	return endpoint.toString();
}

async function readBoundedJson(
	response: Response,
	maxBytes: number,
): Promise<
	{ ok: true; data: ParsedOsrmResponse } | { ok: false; reason: string }
> {
	const contentLength = response.headers.get("content-length");
	if (contentLength && Number(contentLength) > maxBytes) {
		return {
			ok: false,
			reason: "Routing provider response exceeded size limit.",
		};
	}
	const buffer = await response.arrayBuffer();
	if (buffer.byteLength > maxBytes) {
		return {
			ok: false,
			reason: "Routing provider response exceeded size limit.",
		};
	}
	let raw: unknown;
	try {
		raw = JSON.parse(new TextDecoder().decode(buffer));
	} catch {
		return { ok: false, reason: "Routing provider returned malformed JSON." };
	}
	const parsed = osrmResponseSchema.safeParse(raw);
	if (!parsed.success) {
		return {
			ok: false,
			reason: "Routing provider returned an invalid route payload.",
		};
	}
	return { ok: true, data: parsed.data };
}

function extractLegGeometry(
	leg: ParsedOsrmResponse["routes"][number]["legs"][number],
	fromWaypoint: TourCoordinate,
	toWaypoint: TourCoordinate,
): TourCoordinate[] {
	if (leg.geometry && leg.geometry.coordinates.length >= 2) {
		return leg.geometry.coordinates;
	}
	const points: TourCoordinate[] = [];
	for (const step of leg.steps ?? []) {
		for (const coord of step.geometry?.coordinates ?? []) {
			const last = points.at(-1);
			if (!last || last[0] !== coord[0] || last[1] !== coord[1]) {
				points.push(coord);
			}
		}
	}
	return points.length >= 2 ? points : [fromWaypoint, toWaypoint];
}

function validateWaypointsAndBuildLegs(
	stops: readonly OsrmRouteStop[],
	parsed: ParsedOsrmResponse,
	maxSnapMeters: number,
):
	| { ok: true; legs: TourRouteLeg[]; geometry: TourCoordinate[] }
	| { ok: false; reason: string } {
	const primary = parsed.routes[0];
	if (
		!primary ||
		parsed.waypoints.length !== stops.length ||
		primary.legs.length !== stops.length - 1
	) {
		return {
			ok: false,
			reason:
				"Routing provider waypoints or legs did not match the requested stops.",
		};
	}

	for (const [index, stop] of stops.entries()) {
		const waypoint = parsed.waypoints[index];
		if (!waypoint) {
			return { ok: false, reason: "Routing provider omitted a stop waypoint." };
		}
		const snapped = haversineMeters(stop.point, waypoint.location);
		if (
			snapped > maxSnapMeters ||
			(waypoint.distance !== undefined && waypoint.distance > maxSnapMeters)
		) {
			return {
				ok: false,
				reason: `Stop ${index + 1} snapped too far from the road network.`,
			};
		}
	}

	const legs: TourRouteLeg[] = [];
	for (const [index, leg] of primary.legs.entries()) {
		const from = stops[index];
		const to = stops[index + 1];
		const fromWaypoint = parsed.waypoints[index]?.location;
		const toWaypoint = parsed.waypoints[index + 1]?.location;
		if (!from || !to || !fromWaypoint || !toWaypoint) {
			return { ok: false, reason: "Routing provider omitted a stop leg." };
		}
		legs.push({
			from_stop_id: from.stopId,
			to_stop_id: to.stopId,
			from_point: from.point,
			to_point: to.point,
			duration_seconds: leg.duration,
			distance_meters: leg.distance,
			drive_minutes: roadSecondsToMinutes(leg.duration),
			geometry: extractLegGeometry(leg, fromWaypoint, toWaypoint),
		});
	}
	return { ok: true, legs, geometry: primary.geometry.coordinates };
}

export async function fetchOsrmDrivingRoute(
	request: OsrmRouteRequest,
): Promise<TourRouteFetchOutcome> {
	const retrievedAt = (request.now ?? (() => new Date().toISOString()))();
	const provider = request.provider ?? "osrm";
	const unavailable = (reason: string): TourRouteFetchOutcome => ({
		status: "provider_unavailable",
		reason,
		retrieved_at: retrievedAt,
	});

	if (request.stops.length < 2) return { status: "insufficient_stops" };
	if (request.stops.length > MAX_STOPS) {
		return unavailable("Too many tour stops for one driving route request.");
	}

	const invalidStops = request.stops
		.filter(({ point }) => !validCoordinate(point))
		.map(({ stopId }) => stopId);
	if (invalidStops.length > 0) {
		return { status: "missing_coordinates", missing_stop_ids: invalidStops };
	}

	const endpoint = buildOsrmEndpoint(request.baseUrl, request.stops);
	if (!endpoint) return unavailable("Routing provider URL is not configured.");

	let response: Response;
	try {
		response = await (request.fetchImpl ?? fetch)(endpoint, {
			method: "GET",
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(request.timeoutMs ?? DEFAULT_TIMEOUT_MS),
		});
	} catch {
		return unavailable("Routing provider could not be reached.");
	}
	if (!response.ok) {
		return unavailable(`Routing provider returned HTTP ${response.status}.`);
	}

	const payload = await readBoundedJson(
		response,
		request.maxResponseBytes ?? DEFAULT_MAX_BYTES,
	);
	if (!payload.ok) return unavailable(payload.reason);

	const built = validateWaypointsAndBuildLegs(
		request.stops,
		payload.data,
		request.maxSnapMeters ?? DEFAULT_MAX_SNAP_METERS,
	);
	if (!built.ok) return unavailable(built.reason);

	const mapVersion =
		response.headers.get("x-osrm-data-version")?.trim() ||
		payload.data.data_version ||
		undefined;
	const route: TourRouteResult = {
		binding_key: routeBindingKey(
			request.stops.map(({ stopId, point }) => ({ stop_id: stopId, point })),
			provider,
			"driving",
		),
		provider,
		profile: "driving",
		retrieved_at: retrievedAt,
		...(mapVersion ? { map_data_version: mapVersion } : {}),
		geometry: built.geometry,
		legs: built.legs,
	};
	return { status: "ok", route };
}
