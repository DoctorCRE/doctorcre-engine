import { z } from "zod";
import type {
	TourBrokerResponse,
	TourClientResponse,
	TourPlanningOptions,
} from "../../shared/tours.ts";
import { type PlanningStop, stopFingerprint } from "./tour-plan.ts";
import { planningOptions } from "./tour-plan-input.ts";

const listing = z.object({
	date: z.string(),
	time_zone: z.string(),
	stops: z.array(
		z.object({
			property_id: z.uuid(),
			time: z.string().nullable(),
			address: z.string(),
			suite: z.string().nullable(),
			note: z.string().nullable(),
			invitation: z.string().optional(),
			brokers_confirmed: z.array(z.guid()).optional(),
		}),
	),
	planning: planningOptions.optional(),
});

export function publishedItinerary(value: unknown) {
	return listing.safeParse(value).data;
}

type Itinerary = z.infer<typeof listing>;
type PublishedStop = Itinerary["stops"][number];
type Stop = PlanningStop & { suite_label: string | null };
type Plan = {
	planned_on: string;
	planned_start_time: string | null;
	stops: Stop[];
};

function invitationFingerprint(
	base: string,
	zone: string,
	suite: string | null,
	note: string | null,
) {
	return JSON.stringify([base, zone, suite, note]);
}

function savedStopFingerprint(
	itinerary: Itinerary,
	stop: PublishedStop,
	index: number,
) {
	const position = index + 1;
	return stopFingerprint(
		{ planned_on: itinerary.date, planned_start_time: null },
		{
			...itinerary.planning?.stops?.[position],
			position,
			name: null,
			property_id: stop.property_id,
			address: stop.address,
			planned_start_time: stop.time,
		},
	);
}

function savedFingerprint(
	itinerary: Itinerary,
	stop: PublishedStop,
	index: number,
) {
	return invitationFingerprint(
		savedStopFingerprint(itinerary, stop, index),
		itinerary.time_zone,
		stop.suite,
		stop.note,
	);
}

export function itineraryOptions(
	stops: Stop[],
	previous: Itinerary | undefined,
): TourPlanningOptions {
	const options = previous?.planning;
	if (!options) return {};
	const settings = Object.fromEntries(
		stops.flatMap((stop, index) => {
			const prior = previous.stops[index];
			const entry = options.stops?.[stop.position];
			if (!entry || prior?.property_id !== stop.property_id) return [];
			const { travel_minutes, ...window } = entry;
			const previousStop = stops[index - 1];
			return [
				[
					stop.position,
					{
						...window,
						travel_minutes:
							previousStop?.property_id ===
							previous.stops[index - 1]?.property_id
								? travel_minutes
								: undefined,
					},
				],
			];
		}),
	);
	return { buffer_minutes: options.buffer_minutes, stops: settings };
}

function compareItinerary(
	plan: Plan,
	previous: Itinerary | undefined,
	index: number,
	suite: string | null,
	note: string | null,
	zone: string,
) {
	const stop = plan.stops[index];
	const prior = previous?.stops[index];
	return Boolean(
		stop &&
			previous &&
			prior &&
			savedFingerprint(previous, prior, index) ===
				invitationFingerprint(stopFingerprint(plan, stop), zone, suite, note),
	);
}

export function currentItinerary(
	plan: Plan,
	time_zone: string,
	previous: Itinerary | undefined,
	details: Record<
		string,
		{ suite?: string | null | undefined; note?: string | null | undefined }
	>,
	confirmations: Record<string, string[]>,
	options: TourPlanningOptions,
): Itinerary {
	const stops = plan.stops.map((stop, index) => {
		const prior = previous?.stops[index];
		const sameProperty =
			prior?.property_id === stop.property_id ? prior : undefined;
		const detail = details[stop.position];
		const suite = detail?.suite ?? sameProperty?.suite ?? stop.suite_label;
		const note = detail ? detail.note || null : (sameProperty?.note ?? null);
		const same = compareItinerary(
			plan,
			previous,
			index,
			suite,
			note,
			time_zone,
		);
		const allowed = new Set(stop.brokers?.map(({ party_id }) => party_id));
		const sameBrokerStop =
			previous &&
			prior &&
			prior.suite === suite &&
			savedStopFingerprint(previous, prior, index) ===
				stopFingerprint(plan, stop);
		const brokers_confirmed = [
			...new Set([
				...(sameBrokerStop ? (prior.brokers_confirmed ?? []) : []),
				...(confirmations[stop.position] ?? []),
			]),
		]
			.filter((party) => allowed.has(party))
			.sort();
		return {
			property_id: stop.property_id,
			time:
				stop.planned_start_time ??
				(index === 0 ? plan.planned_start_time : null),
			address: stop.address,
			suite,
			note,
			invitation: same
				? (prior?.invitation ??
					(previous && prior
						? savedFingerprint(previous, prior, index)
						: undefined))
				: crypto.randomUUID(),
			brokers_confirmed: brokers_confirmed.length
				? brokers_confirmed
				: undefined,
		};
	});
	const settings = Object.fromEntries(
		Object.entries(options.stops ?? {}).map(
			([position, { access_note: _, ...rules }]) => [position, rules],
		),
	);
	const planning =
		options.buffer_minutes !== undefined || Object.keys(settings).length
			? { buffer_minutes: options.buffer_minutes, stops: settings }
			: undefined;
	return { date: plan.planned_on, time_zone, stops, planning };
}

type Answer = Pick<TourClientResponse, "name" | "response" | "note"> & {
	party_id: string;
};
type Revision = {
	itinerary: Itinerary | undefined;
	responses: Answer[];
	release_id: string | null;
};
const invitation = (itinerary: Itinerary, stop: PublishedStop, index: number) =>
	stop.invitation ?? savedFingerprint(itinerary, stop, index);

export function clientInvitationStatus(
	plan: Plan,
	revisions: Revision[],
	contacts: Pick<Answer, "party_id" | "name">[],
) {
	const live = revisions.find((rev) => rev.release_id)?.itinerary;
	const client_responses: TourClientResponse[] = contacts.map(
		({ party_id, name }) => {
			const latest = revisions.find((rev) =>
				rev.responses.some((answer) => answer.party_id === party_id),
			);
			const reply = latest?.responses.find(
				(answer) => answer.party_id === party_id,
			);
			const published = latest?.itinerary;
			const response = reply?.response ?? null;
			return {
				name,
				response,
				note: reply?.note ?? null,
				stops: plan.stops.map(({ position }, index) => {
					const prior = published?.stops[index];
					const active = live?.stops[index];
					const unchanged =
						live &&
						active &&
						compareItinerary(
							plan,
							live,
							index,
							active.suite,
							active.note,
							live.time_zone,
						);
					const sameInvitation =
						unchanged &&
						published &&
						prior &&
						invitation(live, active, index) ===
							invitation(published, prior, index);
					const status =
						sameInvitation && response
							? response
							: prior && response
								? "needs_reconfirmation"
								: unchanged
									? "awaiting_response"
									: "not_invited";
					return { position, status };
				}),
			};
		},
	);
	const broker_responses: TourBrokerResponse[] = plan.stops.flatMap(
		(stop, index) => {
			const active = live?.stops[index];
			const unchanged =
				live &&
				active &&
				savedStopFingerprint(live, active, index) ===
					stopFingerprint(plan, stop);
			return (stop.brokers ?? []).flatMap<TourBrokerResponse>(
				({ party_id }) => {
					if (unchanged && active.brokers_confirmed?.includes(party_id))
						return [{ position: stop.position, party_id, status: "confirmed" }];
					const earlier = revisions.some(({ itinerary }) =>
						itinerary?.stops.some(
							(prior) =>
								prior.property_id === stop.property_id &&
								prior.brokers_confirmed?.includes(party_id),
						),
					);
					return earlier
						? [
								{
									position: stop.position,
									party_id,
									status: "needs_reconfirmation",
								},
							]
						: [];
				},
			);
		},
	);
	return { client_responses, broker_responses };
}
