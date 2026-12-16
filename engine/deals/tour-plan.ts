import type {
	TourCoordinate,
	TourPlanning,
	TourPlanningIssue,
	TourPlanningOptions,
	TourRouteLeg,
	TourRouteResult,
	TourStopPlanning,
} from "../../shared/tours.ts";

export type PlanningStop = TourStopPlanning & {
	stop_id?: string | undefined;
	position: number;
	property_id: string;
	name: string | null;
	address: string;
	planned_start_time: string | null;
	latitude?: number | null | undefined;
	longitude?: number | null | undefined;
	brokers?: { party_id: string; name: string; email: string | null }[];
};

type Plan = {
	planned_on: string;
	planned_start_time: string | null;
	buffer_minutes?: number | undefined;
	stops: PlanningStop[];
	route?: TourRouteResult | undefined;
};

const visitMinutes = (stop: TourStopPlanning) => stop.duration_minutes ?? 30;
const minutes = (time: string) =>
	Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const formatLocalMinutes = (total: number) => {
	const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.floor(total)));
	const hours = String(Math.floor(clamped / 60)).padStart(2, "0");
	const mins = String(clamped % 60).padStart(2, "0");
	return `${hours}:${mins}`;
};
const scheduled = (
	plan: Pick<Plan, "planned_start_time">,
	stop: PlanningStop,
) =>
	stop.planned_start_time ??
	(stop.position === 1 ? plan.planned_start_time : null);
const stopName = ({ name, address }: PlanningStop) =>
	name ? `${name}, ${address}` : address;

const roundCoord = (value: number) => Math.round(value * 1e6) / 1e6;

export function roadSecondsToMinutes(seconds: number): number {
	return Math.max(0, Math.ceil(seconds / 60));
}

function stopRouteKey(
	stop: Pick<PlanningStop, "stop_id" | "property_id" | "position">,
): string {
	return stop.stop_id ?? `${stop.position}:${stop.property_id}`;
}

export function routeBindingKey(
	stops: readonly { stop_id: string; point: TourCoordinate | null }[],
	provider: string,
	profile: "driving" = "driving",
): string {
	return JSON.stringify([
		provider,
		profile,
		stops.map(({ stop_id, point }) => [
			stop_id,
			point ? [roundCoord(point[0]), roundCoord(point[1])] : null,
		]),
	]);
}

function stopPoint(stop: PlanningStop): TourCoordinate | null {
	return stop.longitude != null && stop.latitude != null
		? [stop.longitude, stop.latitude]
		: null;
}

function samePoint(left: TourCoordinate, right: TourCoordinate): boolean {
	return (
		Math.abs(left[0] - right[0]) <= 1e-5 && Math.abs(left[1] - right[1]) <= 1e-5
	);
}

export function isRouteBoundToStops(
	route: TourRouteResult | undefined,
	stops: readonly PlanningStop[],
): route is TourRouteResult {
	if (!route || route.legs.length !== Math.max(0, stops.length - 1))
		return false;
	const expected = routeBindingKey(
		stops.map((stop) => ({
			stop_id: stopRouteKey(stop),
			point: stopPoint(stop),
		})),
		route.provider,
		route.profile,
	);
	return route.binding_key === expected;
}

export function stopFingerprint(
	plan: Pick<Plan, "planned_on" | "planned_start_time">,
	stop: PlanningStop,
) {
	return JSON.stringify([
		plan.planned_on,
		stop.position,
		stop.property_id,
		stop.address,
		scheduled(plan, stop),
		visitMinutes(stop),
	]);
}

type EvaluatedLeg =
	| { minutes: number; source: "entered" }
	| {
			minutes: number;
			source: "road";
			provider: string;
			leg: TourRouteLeg;
	  }
	| { minutes: number; source: "estimated" };

function boundRoadLeg(
	route: TourRouteResult | undefined,
	fromIndex: number,
	from: PlanningStop,
	to: PlanningStop,
): Extract<EvaluatedLeg, { source: "road" }> | null {
	if (!route || to.position !== from.position + 1) return null;
	const leg = route.legs[fromIndex];
	const fromPt = stopPoint(from);
	const toPt = stopPoint(to);
	if (!leg || !fromPt || !toPt) return null;
	if (
		leg.from_stop_id !== stopRouteKey(from) ||
		leg.to_stop_id !== stopRouteKey(to) ||
		!samePoint(leg.from_point, fromPt) ||
		!samePoint(leg.to_point, toPt)
	)
		return null;
	return {
		minutes: roadSecondsToMinutes(leg.duration_seconds),
		source: "road",
		provider: route.provider,
		leg,
	};
}

function travel(
	from: PlanningStop,
	to: PlanningStop,
	route?: TourRouteResult,
	fromIndex?: number,
): EvaluatedLeg | null {
	if (to.travel_minutes !== undefined && to.position === from.position + 1)
		return { minutes: to.travel_minutes, source: "entered" };
	if (route && fromIndex !== undefined) {
		const road = boundRoadLeg(route, fromIndex, from, to);
		if (road) return road;
	}
	if (
		from.latitude == null ||
		from.longitude == null ||
		to.latitude == null ||
		to.longitude == null
	)
		return null;
	const radians = Math.PI / 180;
	const lat = (to.latitude - from.latitude) * radians;
	const lon = (to.longitude - from.longitude) * radians;
	const a =
		Math.sin(lat / 2) ** 2 +
		Math.cos(from.latitude * radians) *
			Math.cos(to.latitude * radians) *
			Math.sin(lon / 2) ** 2;
	const miles = 7918 * Math.asin(Math.sqrt(Math.min(1, a)));
	return { minutes: Math.ceil((miles * 60) / 25), source: "estimated" };
}

type Visit = {
	stop: PlanningStop;
	start: number;
	end: number;
	anchored: boolean;
};
type OrderReview = {
	issues: TourPlanningIssue[];
	knownTravel: number;
	unknownLegs: number;
	visits: Visit[];
	legs: (EvaluatedLeg | null)[];
};

function scheduleVisit(
	stop: PlanningStop,
	time: string | null,
	earliest: number,
	tourStart: number,
	priorAnchored = false,
) {
	const opens = Math.max(tourStart, stop.opens_at ? minutes(stop.opens_at) : 0);
	const closes = stop.closes_at ? minutes(stop.closes_at) : 24 * 60;
	const start = time ? minutes(time) : Math.max(earliest, opens);
	const visit: Visit = {
		stop,
		start,
		end: start + visitMinutes(stop),
		anchored: time !== null || priorAnchored,
	};
	return { visit, outsideWindow: start < opens || visit.end > closes };
}

function legConflict(
	previous: Visit,
	next: Visit,
	needed: number,
): TourPlanningIssue | undefined {
	const gap = next.start - previous.end;
	const from = previous.stop.position;
	const to = next.stop.position;
	const first = stopName(previous.stop);
	const second = stopName(next.stop);
	if (gap < 0)
		return {
			kind: "overlap",
			from,
			to,
			message: `${first} and ${second} overlap or are out of time order.`,
		};
	if (gap < needed)
		return {
			kind: "travel",
			from,
			to,
			message: `${first} to ${second} has ${gap} min available and needs ${needed} min with buffer.`,
		};
}

function overlappingVisits(
	scheduled: Visit[],
	next: Visit,
	previous: Visit | undefined,
): TourPlanningIssue[] {
	return scheduled
		.filter(
			(visit) =>
				visit !== previous && next.start < visit.end && visit.start < next.end,
		)
		.map(({ stop }) => ({
			kind: "overlap",
			from: stop.position,
			to: next.stop.position,
			message: `${stopName(stop)} and ${stopName(next.stop)} overlap.`,
		}));
}

function recordVisit(
	review: OrderReview,
	scheduled: Visit[],
	visit: Visit,
	previous: Visit | undefined,
	outsideWindow: boolean,
	time: string | null,
) {
	if (outsideWindow)
		review.issues.push({
			kind: "access",
			from: null,
			to: visit.stop.position,
			message: `${stopName(visit.stop)} is outside its access window or tour hours.`,
		});
	if (!time) return;
	review.issues.push(...overlappingVisits(scheduled, visit, previous));
	scheduled.push(visit);
}

function reviewOrder(
	plan: Plan,
	stops: PlanningStop[],
	buffer: number,
): OrderReview {
	const review: OrderReview = {
		issues: [],
		knownTravel: 0,
		unknownLegs: 0,
		visits: [],
		legs: [],
	};
	const boundRoute = isRouteBoundToStops(plan.route, stops)
		? plan.route
		: undefined;
	const tourStart = plan.planned_start_time
		? minutes(plan.planned_start_time)
		: 0;
	const scheduledVisits: Visit[] = [];
	let previous: Visit | undefined;
	for (const [index, stop] of stops.entries()) {
		const leg = previous
			? travel(previous.stop, stop, boundRoute, index - 1)
			: null;
		if (previous) review.legs.push(leg);
		const needed = (leg?.minutes ?? 0) + (previous ? buffer : 0);
		const time =
			stop.planned_start_time ?? (index === 0 ? plan.planned_start_time : null);
		const { visit, outsideWindow } = scheduleVisit(
			stop,
			time,
			(previous?.end ?? tourStart) + needed,
			tourStart,
			previous?.anchored,
		);
		review.visits.push(visit);
		if (leg) review.knownTravel += leg.minutes;
		else if (previous) review.unknownLegs++;
		const conflict = previous && legConflict(previous, visit, needed);
		if (conflict) review.issues.push(conflict);
		recordVisit(review, scheduledVisits, visit, previous, outsideWindow, time);
		previous = visit;
	}
	return review;
}

function deadline(stop: PlanningStop) {
	if (stop.planned_start_time) return minutes(stop.planned_start_time);
	return stop.closes_at
		? minutes(stop.closes_at) - visitMinutes(stop)
		: Infinity;
}

function suggestOrder(plan: Plan, buffer: number, saved: OrderReview) {
	const pending = [...plan.stops];
	const order: PlanningStop[] = [];
	while (pending.length) {
		const prior = order.at(-1);
		pending.sort(
			(a, b) =>
				deadline(a) - deadline(b) ||
				(prior
					? (travel(prior, a)?.minutes ?? Infinity) -
						(travel(prior, b)?.minutes ?? Infinity)
					: 0) ||
				a.position - b.position,
		);
		const next = pending.shift();
		if (next) order.push(next);
	}
	const opening = (stop: PlanningStop) => {
		const time = stop.planned_start_time ?? stop.opens_at;
		return time ? minutes(time) : 0;
	};
	const early = [...plan.stops].sort(
		(a, b) =>
			opening(a) - opening(b) ||
			deadline(a) - deadline(b) ||
			a.position - b.position,
	);
	const candidates = [
		{ order: plan.stops, review: saved },
		{ order, review: reviewOrder(plan, order, buffer) },
		{ order: early, review: reviewOrder(plan, early, buffer) },
	];
	candidates.sort(
		(a, b) =>
			a.review.issues.length - b.review.issues.length ||
			a.review.unknownLegs - b.review.unknownLegs ||
			a.review.knownTravel - b.review.knownTravel,
	);
	return (candidates[0]?.order ?? plan.stops).map(({ position }) => position);
}

function routeLeg(leg: EvaluatedLeg | null, buffer: number) {
	const drive = !leg
		? "Travel time to check"
		: leg.source === "road"
			? `${leg.minutes} min driving (${leg.provider})`
			: `${leg.minutes} min travel${leg.source === "estimated" ? " (straight-line estimate)" : ""}`;
	return `  ${drive} + ${buffer} min buffer`;
}

type BrokerDrafts = Map<string, TourPlanning["broker_drafts"][number]>;

function draftBrokerConfirmations(
	drafts: BrokerDrafts,
	day: string,
	stop: PlanningStop,
	visit: string,
) {
	for (const broker of stop.brokers ?? []) {
		const draft = drafts.get(broker.party_id) ?? {
			...broker,
			positions: [],
			text: `Please confirm access for the following tour stop(s) on ${day}:\n`,
		};
		draft.positions.push(stop.position);
		draft.text += `\n${visit}`;
		drafts.set(broker.party_id, draft);
	}
}

function outputs(plan: Plan, buffer: number, legs: (EvaluatedLeg | null)[]) {
	const itinerary = [plan.planned_on];
	const sheet = [plan.planned_on];
	const drafts: BrokerDrafts = new Map();
	for (const [index, stop] of plan.stops.entries()) {
		const time = scheduled(plan, stop) ?? "Time to arrange";
		const visit = `${time} · ${stopName(stop)} · ${visitMinutes(stop)} min`;
		const line = `${stop.position}. ${visit}`;
		itinerary.push(line);
		if (index > 0) sheet.push(routeLeg(legs[index - 1] ?? null, buffer));
		sheet.push(line);
		if (stop.access_note) sheet.push(`  ${stop.access_note}`);
		draftBrokerConfirmations(drafts, plan.planned_on, stop, visit);
	}
	return {
		client_itinerary: itinerary.join("\n"),
		map_sheet: sheet.join("\n"),
		broker_drafts: [...drafts.values()],
	};
}

export type EvaluatedTourPlan = {
	planning: TourPlanning;
	routeBound: boolean;
	visits: {
		stop: PlanningStop;
		scheduledStartLocal: string | null;
		scheduledEndLocal: string | null;
		visitMinutes: number;
	}[];
	legs: (EvaluatedLeg | null)[];
};

export function evaluateTourPlan(plan: Plan): EvaluatedTourPlan {
	const buffer = plan.buffer_minutes ?? 10;
	const routeBound = isRouteBoundToStops(plan.route, plan.stops);
	const saved = reviewOrder(plan, plan.stops, buffer);
	const planning: TourPlanning = {
		buffer_minutes: buffer,
		can_finalize: saved.issues.length === 0,
		suggested_order: suggestOrder(plan, buffer, saved),
		issues: saved.issues,
		stops: plan.stops.map((stop) => ({
			position: stop.position,
			fingerprint: stopFingerprint(plan, stop),
			...(stop.stop_id ? { stop_id: stop.stop_id } : {}),
		})),
		...outputs(plan, buffer, saved.legs),
	};
	return {
		planning,
		routeBound,
		visits: saved.visits.map((visit) => ({
			stop: visit.stop,
			scheduledStartLocal: visit.anchored
				? formatLocalMinutes(visit.start)
				: null,
			scheduledEndLocal: visit.anchored ? formatLocalMinutes(visit.end) : null,
			visitMinutes: visitMinutes(visit.stop),
		})),
		legs: saved.legs,
	};
}

export function planTour(plan: Plan): TourPlanning {
	return evaluateTourPlan(plan).planning;
}

export function planningFor<
	T extends Pick<Plan, "planned_on" | "planned_start_time"> & {
		stops: PlanningStop[];
	},
>(plan: T, options: TourPlanningOptions) {
	return {
		...plan,
		buffer_minutes: options.buffer_minutes,
		stops: plan.stops.map((stop) => ({
			...stop,
			...options.stops?.[String(stop.position)],
		})),
	};
}

export function clearChangedLegOverrides(
	previousStopIds: readonly string[],
	nextStopIds: readonly string[],
	options: TourPlanningOptions,
): TourPlanningOptions {
	const byStopId = new Map<string, TourStopPlanning>();
	const previousPredecessor = new Map<string, string | null>();
	previousStopIds.forEach((stopId, index) => {
		previousPredecessor.set(stopId, previousStopIds[index - 1] ?? null);
		const entry = options.stops?.[String(index + 1)];
		if (entry) byStopId.set(stopId, entry);
	});
	const stops: Record<string, TourStopPlanning> = {};
	nextStopIds.forEach((stopId, index) => {
		const entry = byStopId.get(stopId);
		if (!entry) return;
		const { travel_minutes, ...rest } = entry;
		const unchangedAdjacency =
			index > 0 && previousPredecessor.get(stopId) === nextStopIds[index - 1];
		const cleaned: TourStopPlanning = {
			...rest,
			...(unchangedAdjacency && travel_minutes !== undefined
				? { travel_minutes }
				: {}),
		};
		if (Object.keys(cleaned).length > 0) stops[String(index + 1)] = cleaned;
	});
	return {
		...(options.buffer_minutes !== undefined
			? { buffer_minutes: options.buffer_minutes }
			: {}),
		...(Object.keys(stops).length > 0 ? { stops } : {}),
	};
}
