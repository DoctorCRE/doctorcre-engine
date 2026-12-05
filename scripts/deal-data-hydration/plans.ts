import { z } from "zod";
import {
	type Candidate,
	day,
	hydrationUuid,
	reviewedFact,
	sourceKey,
	uuid,
} from "./reconcile.ts";

const text = z.string().trim().min(1);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const facts = z.discriminatedUnion("kind", [
	z.strictObject({
		...reviewedFact,
		kind: z.literal("space_need"),
		id: uuid,
		mappedDeal: uuid.nullable(),
		name: text,
		minSf: z.number().positive().nullable(),
		maxSf: z.number().positive().nullable(),
		spaceType: text.nullable(),
		market: uuid.nullable(),
		rate: z.number().nonnegative().nullable(),
		mustHaves: text.nullable(),
		vendor: z
			.strictObject({
				id: uuid,
				reviewedDeal: uuid,
				ref: sourceKey,
				revision: sourceKey,
				applicability: text,
			})
			.nullable(),
	}),
	z.strictObject({
		...reviewedFact,
		kind: z.literal("tour"),
		id: uuid.nullable(),
		approved: text.nullable(),
		plannedOn: day,
		start: time.nullable(),
		timeZone: text.nullable(),
		notes: text.nullable(),
		stops: z.array(z.strictObject({ property: uuid, start: time.nullable() })),
	}),
]);

export function planCandidates(value: unknown): Candidate[] {
	const row = facts.parse(value);
	const { deal, source, vacancy } = row;
	if (row.kind === "space_need") {
		const key = { id: row.id };
		return [
			{
				table: "space_need",
				deal,
				source,
				key,
				vacancy,
				after: {
					...key,
					deal_id: deal,
					name: row.name,
					min_sf: row.minSf,
					max_sf: row.maxSf,
					space_type: row.spaceType,
					market_id: row.market,
					max_rate_sf_yr: row.rate,
					must_haves: row.mustHaves,
					vendor_id: row.vendor?.id ?? null,
					source_ref: row.vendor?.ref ?? null,
					source_revision: row.vendor?.revision ?? null,
					applicability: row.vendor?.applicability ?? null,
				},
				check: async (tx) => {
					if (
						row.mappedDeal !== deal ||
						(row.vendor && row.vendor.reviewedDeal !== deal)
					) {
						return {
							state: "unresolved",
							issue: "ambiguous_match",
							reason: "space need requires exactly one applicable deal",
						};
					}
					if (
						row.vendor &&
						!(await tx
							.selectFrom("party_role")
							.select("party_id")
							.where("party_id", "=", row.vendor.id)
							.where("role", "=", "vendor")
							.executeTakeFirst())
					)
						return {
							state: "unresolved",
							issue: "missing_identity",
							reason: "vendor requirement has no mapped vendor",
						};
				},
			},
		];
	}
	const key = { id: row.id ?? hydrationUuid("tour_plan", source) };
	const atomic = `tour:${key.id}`;
	return [
		{
			table: "tour_plan",
			deal,
			source,
			key,
			vacancy,
			atomic,
			slots: [{ deal_id: deal, planned_on: row.plannedOn }],
			after: {
				...key,
				deal_id: deal,
				planned_on: row.plannedOn,
				planned_start_time: row.start,
				notes: row.notes,
				revision: 1 + row.stops.length,
			},
			dependencies: row.stops.map(({ property }) => ({
				table: "deal_property",
				key: { deal_id: deal, property_id: property },
			})),
			check: async (tx) => {
				const existing = await tx
					.selectFrom("tour_plan")
					.select(["revision", "cancelled_at", "completed_activity_id"])
					.where("id", "=", key.id)
					.where("deal_id", "=", deal)
					.executeTakeFirst();
				if (
					existing &&
					(existing.revision !== 1 + row.stops.length ||
						existing.cancelled_at ||
						existing.completed_activity_id)
				) {
					return {
						state: "protected",
						reason: "existing tour was revised, completed or cancelled",
					};
				}
				if (!row.approved || !row.stops.length)
					return {
						state: "unresolved",
						issue: "unverified_source",
						reason: "a tour requires a reviewed, nonempty itinerary",
					};
				if (
					(row.start || row.stops.some((stop) => stop.start)) &&
					row.timeZone !== "America/Chicago"
				) {
					return {
						state: "unresolved",
						issue: "unverified_source",
						reason: "itinerary time lacks an exact Central time",
					};
				}
			},
		},
		...row.stops.map(({ property, start }, index): Candidate => {
			const stop = { tour_plan_id: key.id, position: index + 1 };
			return {
				table: "tour_stop",
				deal,
				source: { ...source, record: `${source.record}/stop:${index + 1}` },
				key: stop,
				vacancy,
				atomic,
				after: { ...stop, property_id: property, planned_start_time: start },
				dependencies: [{ table: "tour_plan", key }],
			};
		}),
	];
}
