import { randomUUID } from "node:crypto";
import type {
	Candidate,
	Presentation,
	Stop,
} from "../../../../shared/presentation.ts";
import type {
	TourCoordinate,
	TourItineraryLegProjection,
	TourItineraryProjection,
	TourItineraryStopProjection,
	TourMapBounds,
	TourMapManifest,
	TourMapPin,
	TourPlanningOptions,
	TourRouteFetchOutcome,
	TourRouteResult,
} from "../../../../shared/tours.ts";
import {
	type EvaluatedTourPlan,
	evaluateTourPlan,
	isRouteBoundToStops,
	type PlanningStop,
	planningFor,
	routeBindingKey,
} from "../../tour-plan.ts";
import type { EditableTourPlan } from "../../tour-plan-query.ts";
import { fetchOsrmDrivingRoute, type OsrmRouteRequest } from "./osrm.ts";

const TIGERWEB_ATTRIBUTION = "U.S. Census Bureau TIGERweb Transportation";
const TIGERWEB_EXPORT_BASE =
	"https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer/export";

type ResolvedTourTarget = {
	date: string;
	timeZone: string;
	sourcePlan: { planId: string; baseRevision: number } | null;
	plannedStartTime?: string | null | undefined;
	brokersByPropertyId?: Record<string, PlanningStop["brokers"]> | undefined;
};

type PresentationRouteState =
	| TourRouteFetchOutcome
	| { status: "reordered"; staleRoute?: TourRouteResult | undefined };

type ResolvedStop = {
	stop: Stop;
	candidate: Candidate;
	reviewed: Extract<Stop["destination"], { state: "reviewed" }> | null;
	address: string;
	planningStop: PlanningStop;
};

function formatCandidateAddress(candidate: Candidate): string {
	const { street, city, region, postalCode } = candidate.identity.address;
	const locality = [city, region].filter(Boolean).join(", ");
	const tail = [locality, postalCode].filter(Boolean).join(" ");
	return [street, tail].filter(Boolean).join(", ");
}

function formatCandidateLabel(candidate: Candidate): string {
	const { street } = candidate.identity.address;
	return candidate.identity.suite
		? `${street}, Suite ${candidate.identity.suite}`
		: street;
}

function googleMapsDirectionsUrl(address: string): string {
	return `https://www.google.com/maps/search/?${new URLSearchParams({ api: "1", query: address })}`;
}

function formatMiles(meters: number): string {
	const miles = meters / 1609.344;
	return miles < 10 ? miles.toFixed(1) : String(Math.round(miles));
}

export function buildTourFromExistingPlan(
	presentation: Presentation,
	plan: Pick<EditableTourPlan, "id" | "revision" | "stops">,
): NonNullable<Presentation["tour"]> {
	const orderedCandidates = presentation.websiteOrder
		.map((id) => presentation.candidates[id])
		.filter((candidate): candidate is Candidate => candidate !== undefined);
	const stops: Stop[] = [];
	for (const stop of plan.stops) {
		const matched = orderedCandidates.find(
			(candidate) => candidate.propertyId === stop.property_id,
		);
		if (!matched) continue;
		const destination: Stop["destination"] =
			matched.locator?.precision === "reviewed_destination"
				? {
						state: "reviewed",
						point: matched.locator.point,
						address: formatCandidateAddress(matched),
						source: matched.locator.source,
					}
				: { state: "pending" };
		stops.push({
			id: randomUUID(),
			candidateId: matched.id,
			...(stop.planned_start_time
				? { appointmentLocal: stop.planned_start_time }
				: {}),
			destination,
		});
	}
	return {
		target: { planId: plan.id, baseRevision: plan.revision },
		stops,
	};
}

function computeBounds(
	points: readonly TourCoordinate[],
): TourMapBounds | null {
	if (points.length === 0) return null;
	let west = Infinity;
	let south = Infinity;
	let east = -Infinity;
	let north = -Infinity;
	for (const [lon, lat] of points) {
		if (lon < west) west = lon;
		if (lon > east) east = lon;
		if (lat < south) south = lat;
		if (lat > north) north = lat;
	}
	const lonSpan = Math.max(east - west, 0.004);
	const latSpan = Math.max(north - south, 0.004);
	const midLon = (west + east) / 2;
	const midLat = (south + north) / 2;
	return {
		west: Math.max(-180, midLon - lonSpan * 0.62),
		south: Math.max(-90, midLat - latSpan * 0.62),
		east: Math.min(180, midLon + lonSpan * 0.62),
		north: Math.min(90, midLat + latSpan * 0.62),
	};
}

function tigerwebExportUrl(bounds: TourMapBounds): string {
	const params = new URLSearchParams({
		bbox: `${bounds.west.toFixed(6)},${bounds.south.toFixed(6)},${bounds.east.toFixed(6)},${bounds.north.toFixed(6)}`,
		bboxSR: "4326",
		imageSR: "4326",
		size: "640,360",
		format: "png",
		transparent: "true",
		f: "image",
	});
	return `${TIGERWEB_EXPORT_BASE}?${params}`;
}

function buildTourMapManifest(
	pins: readonly TourMapPin[],
	routeStatus: TourMapManifest["route_status"],
	boundRoute?: TourRouteResult,
): TourMapManifest {
	const verifiedPoints = pins
		.map((pin) => pin.point)
		.filter((point): point is TourCoordinate => point !== null);
	if (verifiedPoints.length === 0) {
		return {
			mode: "no_pin_fallback",
			bounds: null,
			pins,
			route_geometry: null,
			route_status: routeStatus,
			basemap: {
				kind: "tigerweb_transportation",
				attribution: TIGERWEB_ATTRIBUTION,
				export_url: null,
			},
		};
	}
	const routeGeometry =
		boundRoute && (routeStatus === "road" || routeStatus === "manual")
			? boundRoute.geometry
			: null;
	const bounds = computeBounds(
		routeGeometry ? [...verifiedPoints, ...routeGeometry] : verifiedPoints,
	);
	return {
		mode: "mapped",
		bounds,
		pins,
		route_geometry: routeGeometry,
		route_status: routeStatus,
		...(boundRoute
			? {
					provider: boundRoute.provider,
					retrieved_at: boundRoute.retrieved_at,
					...(boundRoute.map_data_version
						? { map_data_version: boundRoute.map_data_version }
						: {}),
				}
			: {}),
		basemap: {
			kind: "tigerweb_transportation",
			attribution: TIGERWEB_ATTRIBUTION,
			export_url: bounds ? tigerwebExportUrl(bounds) : null,
		},
	};
}

function resolveTourStops(
	presentation: Presentation,
	resolvedTarget: ResolvedTourTarget,
): ResolvedStop[] {
	const rawStops = presentation.tour?.stops ?? [];
	return rawStops.map((stop, index) => {
		const candidate = presentation.candidates[stop.candidateId];
		if (!candidate) {
			throw new Error(`Tour stop ${stop.id} references missing candidate.`);
		}
		const reviewed =
			stop.destination.state === "reviewed" ? stop.destination : null;
		const address = reviewed?.address ?? formatCandidateAddress(candidate);
		const brokers = candidate.propertyId
			? resolvedTarget.brokersByPropertyId?.[candidate.propertyId]
			: undefined;
		const planningStop: PlanningStop = {
			stop_id: stop.id,
			position: index + 1,
			property_id: candidate.propertyId ?? candidate.id,
			name: candidate.identity.suite
				? `Suite ${candidate.identity.suite}`
				: null,
			address,
			planned_start_time: stop.appointmentLocal ?? null,
			...(stop.visitMinutes !== undefined
				? { duration_minutes: stop.visitMinutes }
				: {}),
			// Never promote an approximate locator or centroid into route coordinates.
			latitude: reviewed ? reviewed.point[1] : null,
			longitude: reviewed ? reviewed.point[0] : null,
			...(brokers ? { brokers } : {}),
		};
		return { stop, candidate, reviewed, address, planningStop };
	});
}

function projectTourLeg(
	fromItem: ResolvedStop,
	toItem: ResolvedStop,
	index: number,
	evaluated: EvaluatedTourPlan,
	options: TourPlanningOptions,
	staleRejected: boolean,
): TourItineraryLegProjection {
	const evaluatedLeg = evaluated.legs[index - 1] ?? null;
	const manualMinutes = options.stops?.[String(index + 1)]?.travel_minutes;
	const bufferMinutes = evaluated.planning.buffer_minutes;
	const base = {
		from_stop_id: fromItem.stop.id,
		to_stop_id: toItem.stop.id,
		from_position: index,
		to_position: index + 1,
		buffer_minutes: bufferMinutes,
		distance_meters: null,
		duration_seconds: null,
	};

	if (manualMinutes !== undefined) {
		return {
			...base,
			status: "manual",
			source: "manual",
			minutes: manualMinutes,
			label: `${manualMinutes} min (manual)`,
		};
	}
	if (!fromItem.reviewed || !toItem.reviewed) {
		return {
			...base,
			status: "missing_coordinates",
			source: "unavailable",
			minutes: null,
			label: "Travel time unavailable (unverified destination)",
		};
	}
	if (evaluatedLeg?.source === "road") {
		const miles = formatMiles(evaluatedLeg.leg.distance_meters);
		return {
			...base,
			status: "road",
			source: "road",
			minutes: evaluatedLeg.minutes,
			distance_meters: evaluatedLeg.leg.distance_meters,
			duration_seconds: evaluatedLeg.leg.duration_seconds,
			label: `${evaluatedLeg.minutes} min driving (${miles} mi · ${evaluatedLeg.provider})`,
		};
	}
	const fallbackMinutes = evaluatedLeg?.minutes ?? null;
	const fallbackSource =
		fallbackMinutes !== null ? "straight_line_fallback" : "unavailable";
	const prefix = staleRejected
		? "Route needs refresh after reorder"
		: "Road route unavailable";
	return {
		...base,
		status: staleRejected ? "reordered" : "provider_unavailable",
		source: fallbackSource,
		minutes: fallbackMinutes,
		label:
			fallbackMinutes !== null
				? `${prefix} (${fallbackMinutes} min straight-line estimate)`
				: prefix,
	};
}

function deriveOverallRouteStatus(
	legs: readonly TourItineraryLegProjection[],
	staleRejected: boolean,
	boundRoute: TourRouteResult | undefined,
): TourMapManifest["route_status"] {
	if (legs.length === 0) return "none";
	if (legs.some((leg) => leg.status === "missing_coordinates")) {
		return "missing_coordinates";
	}
	if (staleRejected) return "reordered";
	if (legs.every((leg) => leg.status === "manual")) return "manual";
	return boundRoute ? "road" : "provider_unavailable";
}

function projectTourStops(
	resolvedStops: readonly ResolvedStop[],
	evaluated: EvaluatedTourPlan,
	options: TourPlanningOptions,
): TourItineraryStopProjection[] {
	return resolvedStops.map(({ stop, candidate, reviewed, address }, index) => {
		const visit = evaluated.visits[index];
		const stopOption = options.stops?.[String(index + 1)];
		const planningRow = evaluated.planning.stops[index];
		return {
			stop_id: stop.id,
			candidate_id: candidate.id,
			property_id: candidate.propertyId ?? null,
			position: index + 1,
			label: formatCandidateLabel(candidate),
			address,
			suite: candidate.identity.suite ?? null,
			appointment_local: stop.appointmentLocal ?? null,
			scheduled_start_local: visit?.scheduledStartLocal ?? null,
			scheduled_end_local: visit?.scheduledEndLocal ?? null,
			visit_minutes: visit?.visitMinutes ?? stop.visitMinutes ?? 30,
			opens_at: stopOption?.opens_at ?? null,
			closes_at: stopOption?.closes_at ?? null,
			access_note: stopOption?.access_note ?? null,
			destination_state: stop.destination.state,
			destination_point: reviewed ? reviewed.point : null,
			directions_url: reviewed
				? googleMapsDirectionsUrl(reviewed.address)
				: null,
			fingerprint: planningRow?.fingerprint ?? "",
		};
	});
}

export type ProjectPresentationTourInput = {
	presentation: Presentation;
	resolvedTarget: ResolvedTourTarget;
	planningOptions?: TourPlanningOptions | undefined;
	routeOutcome?: PresentationRouteState | undefined;
};

export function projectPresentationTour(
	input: ProjectPresentationTourInput,
): TourItineraryProjection {
	const options = input.planningOptions ?? {};
	const resolvedStops = resolveTourStops(
		input.presentation,
		input.resolvedTarget,
	);
	const basePlan = planningFor(
		{
			planned_on: input.resolvedTarget.date,
			planned_start_time: input.resolvedTarget.plannedStartTime ?? null,
			stops: resolvedStops.map((item) => item.planningStop),
		},
		options,
	);

	const candidateRoute =
		input.routeOutcome?.status === "ok" ? input.routeOutcome.route : undefined;
	const allVerified = resolvedStops.every((item) => item.reviewed !== null);
	const routeMatches =
		allVerified && isRouteBoundToStops(candidateRoute, basePlan.stops);
	const staleRejected =
		input.routeOutcome?.status === "reordered" ||
		(candidateRoute !== undefined && !routeMatches);
	const boundRoute = routeMatches ? candidateRoute : undefined;

	const evaluated = evaluateTourPlan({
		...basePlan,
		...(boundRoute ? { route: boundRoute } : {}),
	});

	const bindingKey = routeBindingKey(
		resolvedStops.map(({ stop, reviewed }) => ({
			stop_id: stop.id,
			point: reviewed ? reviewed.point : null,
		})),
		boundRoute?.provider ?? "osrm",
		"driving",
	);

	const stops = projectTourStops(resolvedStops, evaluated, options);
	const legs = resolvedStops.slice(1).flatMap((toItem, idx) => {
		const fromItem = resolvedStops[idx];
		if (!fromItem) return [];
		return [
			projectTourLeg(
				fromItem,
				toItem,
				idx + 1,
				evaluated,
				options,
				staleRejected,
			),
		];
	});
	const routeStatus = deriveOverallRouteStatus(legs, staleRejected, boundRoute);
	const pins: TourMapPin[] = stops.map((stop) => ({
		stop_id: stop.stop_id,
		candidate_id: stop.candidate_id,
		position: stop.position,
		label: stop.label,
		address: stop.address,
		destination_state: stop.destination_state,
		point: stop.destination_point,
		...(stop.destination_state === "pending"
			? { reason: "Unverified destination — pin withheld until reviewed" }
			: {}),
	}));

	return {
		schema_version: 1,
		date: input.resolvedTarget.date,
		time_zone: input.resolvedTarget.timeZone,
		source_plan: input.resolvedTarget.sourcePlan
			? {
					plan_id: input.resolvedTarget.sourcePlan.planId,
					base_revision: input.resolvedTarget.sourcePlan.baseRevision,
				}
			: null,
		buffer_minutes: evaluated.planning.buffer_minutes,
		can_finalize: evaluated.planning.can_finalize,
		issues: evaluated.planning.issues,
		suggested_order: evaluated.planning.suggested_order,
		route_binding_key: bindingKey,
		route_status: routeStatus,
		route_provider: boundRoute?.provider ?? null,
		route_retrieved_at: boundRoute?.retrieved_at ?? null,
		route_map_data_version: boundRoute?.map_data_version ?? null,
		stops,
		legs,
		map: buildTourMapManifest(pins, routeStatus, boundRoute),
		map_sheet: evaluated.planning.map_sheet,
		client_itinerary: evaluated.planning.client_itinerary,
	};
}

export type PreparePresentationTourInput = {
	presentation: Presentation;
	resolvedTarget: ResolvedTourTarget;
	planningOptions?: TourPlanningOptions | undefined;
	routing?: Omit<OsrmRouteRequest, "stops"> | undefined;
};

export async function preparePresentationTour(
	input: PreparePresentationTourInput,
): Promise<{
	routeOutcome: TourRouteFetchOutcome;
	projection: TourItineraryProjection;
}> {
	const stops = input.presentation.tour?.stops ?? [];
	let routeOutcome: TourRouteFetchOutcome;
	if (stops.length < 2) {
		routeOutcome = { status: "insufficient_stops" };
	} else {
		const missing = stops
			.filter((stop) => stop.destination.state !== "reviewed")
			.map((stop) => stop.id);
		if (missing.length > 0) {
			routeOutcome = {
				status: "missing_coordinates",
				missing_stop_ids: missing,
			};
		} else if (!input.routing) {
			routeOutcome = {
				status: "provider_unavailable",
				reason: "Routing provider is not configured.",
				retrieved_at: new Date().toISOString(),
			};
		} else {
			routeOutcome = await fetchOsrmDrivingRoute({
				...input.routing,
				stops: stops.map((stop) => {
					if (stop.destination.state !== "reviewed") {
						throw new Error("Expected reviewed stop destination");
					}
					return { stopId: stop.id, point: stop.destination.point };
				}),
			});
		}
	}
	return {
		routeOutcome,
		projection: projectPresentationTour({
			presentation: input.presentation,
			resolvedTarget: input.resolvedTarget,
			planningOptions: input.planningOptions,
			routeOutcome,
		}),
	};
}
