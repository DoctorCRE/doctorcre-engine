import type {
	TourPlanning,
	TourPlanningIssue,
	TourPlanningOptions,
	TourStopPlanning,
} from "../../shared/tours.ts";

export type PlanningStop = TourStopPlanning & {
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
};

const visitMinutes = (stop: TourStopPlanning) => stop.duration_minutes ?? 30;
const minutes = (time: string) =>
	Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const scheduled = (
	plan: Pick<Plan, "planned_start_time">,
	stop: PlanningStop,
) =>
	stop.planned_start_time ??
	(stop.position === 1 ? plan.planned_start_time : null);
const stopName = ({ name, address }: PlanningStop) =>
	name ? `${name}, ${address}` : address;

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

type Leg = { minutes: number; source: "entered" | "estimated" };

function travel(from: PlanningStop, to: PlanningStop): Leg | null {
	if (to.travel_minutes !== undefined && to.position === from.position + 1)
		return { minutes: to.travel_minutes, source: "entered" };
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

type Visit = { stop: PlanningStop; start: number; end: number };
type OrderReview = {
	issues: TourPlanningIssue[];
	knownTravel: number;
	unknownLegs: number;
};

function scheduleVisit(
	stop: PlanningStop,
	time: string | null,
	earliest: number,
	tourStart: number,
) {
	const opens = Math.max(tourStart, stop.opens_at ? minutes(stop.opens_at) : 0);
	const closes = stop.closes_at ? minutes(stop.closes_at) : 24 * 60;
	const start = time ? minutes(time) : Math.max(earliest, opens);
	const visit = { stop, start, end: start + visitMinutes(stop) };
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
	const review: OrderReview = { issues: [], knownTravel: 0, unknownLegs: 0 };
	const tourStart = plan.planned_start_time
		? minutes(plan.planned_start_time)
		: 0;
	const scheduled: Visit[] = [];
	let previous: Visit | undefined;
	for (const [index, stop] of stops.entries()) {
		const leg = previous ? travel(previous.stop, stop) : null;
		const needed = (leg?.minutes ?? 0) + (previous ? buffer : 0);
		const time =
			stop.planned_start_time ?? (index === 0 ? plan.planned_start_time : null);
		const { visit, outsideWindow } = scheduleVisit(
			stop,
			time,
			(previous?.end ?? tourStart) + needed,
			tourStart,
		);
		if (leg) review.knownTravel += leg.minutes;
		else if (previous) review.unknownLegs++;
		const conflict = previous && legConflict(previous, visit, needed);
		if (conflict) review.issues.push(conflict);
		recordVisit(review, scheduled, visit, previous, outsideWindow, time);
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

function suggestOrder(
	plan: Plan,
	buffer: number,
	saved: ReturnType<typeof reviewOrder>,
) {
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

function routeLeg(from: PlanningStop, to: PlanningStop, buffer: number) {
	const leg = travel(from, to);
	const drive = leg
		? `${leg.minutes} min travel${leg.source === "estimated" ? " (straight-line estimate)" : ""}`
		: "Travel time to check";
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

function outputs(plan: Plan, buffer: number) {
	const itinerary = [plan.planned_on];
	const sheet = [plan.planned_on];
	const drafts: BrokerDrafts = new Map();
	for (const [index, stop] of plan.stops.entries()) {
		const time = scheduled(plan, stop) ?? "Time to arrange";
		const visit = `${time} · ${stopName(stop)} · ${visitMinutes(stop)} min`;
		const line = `${stop.position}. ${visit}`;
		const prior = plan.stops[index - 1];
		itinerary.push(line);
		if (prior) sheet.push(routeLeg(prior, stop, buffer));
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

export function planTour(plan: Plan): TourPlanning {
	const buffer = plan.buffer_minutes ?? 10;
	const saved = reviewOrder(plan, plan.stops, buffer);
	return {
		buffer_minutes: buffer,
		can_finalize: saved.issues.length === 0,
		suggested_order: suggestOrder(plan, buffer, saved),
		issues: saved.issues,
		stops: plan.stops.map((stop) => ({
			position: stop.position,
			fingerprint: stopFingerprint(plan, stop),
		})),
		...outputs(plan, buffer),
	};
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
