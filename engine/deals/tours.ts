import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import type {
	CancelTourPlan,
	CompleteTourPlan,
	CreateTourPlan,
	DealTours,
	EditTourPlan,
	TourCancellationReceipt,
	TourCompletionReceipt,
	TourPlanDetail,
	TourPlanningOptions,
	TourPlanSnapshot,
	TourStop,
	TourStopList,
} from "../../shared/tours.ts";
import { recordActivity } from "../activity/next-record.ts";
import {
	answerNextRead,
	checkFields,
	isoMillis,
	Refusal,
	refuse,
} from "../answer.ts";
import { isCalendarDate } from "../calendar-date.ts";
import type { JsonObject } from "../database.d.ts";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { stampNextSave } from "../next-save.ts";
import type { DatabaseEnv } from "../reader.ts";
import {
	type Check,
	clearable,
	fit,
	fitting,
	isChangeId,
	isInstant,
	isStoredText,
	isUuid,
	optional,
} from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";
import { tourDebrief } from "./tour-debrief.ts";
import { planningFor, planTour } from "./tour-plan.ts";
import { planningOptions } from "./tour-plan-input.ts";
import { planningStops } from "./tour-plan-query.ts";

const existingProperty = { property_id: isUuid };
const newProperty = { address: isStoredText, name: clearable(isStoredText) };
const planningTime = {
	planned_start_time: clearable(
		(value: unknown): value is string =>
			typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value),
	),
};
const changed_at = sql<string>`now()`;
const stopsOf =
	<A, B>(existing: Check<A>, added: Check<B>) =>
	(value: unknown): value is (A | B)[] =>
		Array.isArray(value) &&
		value.length > 0 &&
		value.every((stop) => existing(stop) || added(stop));

const planFields = {
	idempotency_key: isUuid,
	planned_on: (value: unknown): value is string =>
		isCalendarDate(value) && !value.startsWith("0000-"),
	...planningTime,
	notes: clearable(isStoredText),
	stops: stopsOf(
		fitting({ ...existingProperty, ...planningTime }),
		fitting({ ...newProperty, ...planningTime }),
	),
};
const required = ["idempotency_key", "planned_on", "stops"] as const;
const isRevision = (value: unknown): value is number =>
	isChangeId(value) && value > 0;
const revisionFields = { idempotency_key: isUuid, revision: isRevision };
const completionFields = {
	...revisionFields,
	happened_at: (value: unknown): value is string =>
		isInstant(value) && /T(?:[01]\d|2[0-3]):[0-5]\d/.test(value),
	visited_stops: stopsOf(fitting(existingProperty), fitting(newProperty)),
	party_ids: optional(
		(value: unknown): value is string[] =>
			Array.isArray(value) && value.every(isUuid),
	),
};

function onTour<T>(params: { deal: string; tour: string }, input: T | Refusal) {
	const { deal, tour } = params;
	if (!isUuid(deal) || !isUuid(tour)) return new Refusal(404, "not_found");
	return input instanceof Refusal
		? input
		: { ...input, deal_id: deal, tour_id: tour };
}

type PlanSave = { deal_id: string } & (
	| CreateTourPlan
	| (EditTourPlan & { tour_id: string })
);

function parsePlan(
	body: JsonObject,
	deal_id: string,
	tour_id?: string,
): PlanSave | Refusal {
	if (!isUuid(deal_id) || (tour_id !== undefined && !isUuid(tour_id)))
		return new Refusal(404, "not_found");
	if (tour_id === undefined) {
		const plan = fit(body, planFields, required);
		return plan instanceof Refusal ? plan : { ...plan, deal_id };
	}
	return onTour(
		{ deal: deal_id, tour: tour_id },
		fit(body, { ...planFields, ...revisionFields }, [...required, "revision"]),
	);
}

type Db = Transaction<DB>;

const findDeal = (db: Db, id: string) =>
	db.selectFrom("deal").select("id").where("id", "=", id);

const planOnDeal = (db: Db, deal: string, tour: string) =>
	db.selectFrom("tour_plan").where("deal_id", "=", deal).where("id", "=", tour);

export async function lockTourDeal(db: Db, id: string) {
	const deal = await findDeal(db, id).forUpdate().executeTakeFirst();
	if (!deal) throw new SaveRefusal(new Refusal(404, "not_found"));
}

async function lockPlan(db: Db, { deal_id, tour_id }: TourRevision) {
	const plan = await planOnDeal(db, deal_id, tour_id)
		.select(["id", "revision", "completed_activity_id", "cancelled_at"])
		.forUpdate()
		.executeTakeFirst();
	if (!plan) throw new SaveRefusal(new Refusal(404, "not_found"));
	return plan;
}

function requireOpenRevision(
	plan: Awaited<ReturnType<typeof lockPlan>>,
	revision: number,
) {
	const finalized =
		plan.completed_activity_id !== null || plan.cancelled_at !== null;
	if (finalized || plan.revision !== revision)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", {
				current_revision: plan.revision,
				hint: finalized
					? "This tour has already ended."
					: "Reload the tour before saving it.",
			}),
		);
}

async function listPlans(db: Db, deal: string): Promise<DealTours | Refusal> {
	if (!(await findDeal(db, deal).executeTakeFirst()))
		return new Refusal(404, "not_found");
	const plans = db.selectFrom("tour_plan").where("deal_id", "=", deal);
	const tours = await plans
		.select(["id", "planned_on", "planned_start_time"])
		.where("completed_activity_id", "is", null)
		.where("cancelled_at", "is", null)
		.orderBy("planned_on")
		.orderBy("id")
		.execute();
	const past_tours = await plans
		.innerJoin("activity", "activity.id", "completed_activity_id")
		.select((eb) => [
			"tour_plan.id",
			"activity.id as activity_id",
			isoMillis(eb.ref("activity.happened_at")).as("happened_at"),
			jsonArrayFrom(
				eb
					.selectFrom("activity_about")
					.innerJoin("property", "property.id", "property_id")
					.select(["property.id as property_id", "address", "name"])
					.whereRef("activity_id", "=", "activity.id")
					.orderBy("address")
					.orderBy("property_id"),
			).as("properties"),
		])
		.orderBy("activity.happened_at", "desc")
		.orderBy("tour_plan.id", "desc")
		.execute();
	return { tours, past_tours };
}

export const planSnapshot = (db: Db, deal: string, tour: string) =>
	planOnDeal(db, deal, tour)
		.select(["id", "revision", "planned_on", "planned_start_time", "notes"])
		.select((eb) =>
			jsonArrayFrom(
				eb
					.selectFrom("tour_stop")
					.innerJoin("property", "property.id", "tour_stop.property_id")
					.select([
						"property_id",
						"position",
						"address",
						"name",
						"tour_stop.planned_start_time",
					])
					.whereRef("tour_plan_id", "=", "tour_plan.id")
					.orderBy("position"),
			).as("stops"),
		);

async function readPlan(
	db: Db,
	deal: string,
	tour: string,
	options: TourPlanningOptions,
): Promise<TourPlanDetail | Refusal> {
	const saved = await planOnDeal(db, deal, tour)
		.select([
			"id",
			"revision",
			"planned_on",
			"planned_start_time",
			"notes",
			"deal_id",
			"completed_activity_id",
			"cancelled_at",
		])
		.select((eb) =>
			jsonArrayFrom(
				planningStops(db).where("s.tour_plan_id", "=", eb.ref("tour_plan.id")),
			).as("stops"),
		)
		.executeTakeFirst();
	if (!saved) return new Refusal(404, "not_found");
	return {
		...saved,
		stops: saved.stops.map(
			({ property_id, position, address, name, planned_start_time }) => ({
				property_id,
				position,
				address,
				name,
				planned_start_time,
			}),
		),
		planning: planTour(planningFor(saved, options)),
	};
}

export async function savePlan(
	db: Db,
	request: PlanSave,
): Promise<TourPlanSnapshot> {
	const { deal_id, planned_on, planned_start_time, notes, stops } = request;
	await lockTourDeal(db, deal_id);
	const fields = {
		planned_on,
		planned_start_time: planned_start_time ?? null,
		notes: notes ?? null,
	};
	let id: string;
	if ("tour_id" in request) {
		id = request.tour_id;
		requireOpenRevision(await lockPlan(db, request), request.revision);
		await db
			.updateTable("tour_plan")
			.set(fields)
			.where("id", "=", id)
			.execute();
		await db.deleteFrom("tour_stop").where("tour_plan_id", "=", id).execute();
	} else {
		({ id } = await db
			.insertInto("tour_plan")
			.values({ deal_id, ...fields, changed_at })
			.returning("id")
			.executeTakeFirstOrThrow());
	}

	const orderedStops = [];
	for (const [index, stop] of stops.entries()) {
		orderedStops.push({
			tour_plan_id: id,
			property_id: await propertyForStop(db, stop),
			position: index + 1,
			planned_start_time: stop.planned_start_time ?? null,
			changed_at,
		});
	}
	await db.insertInto("tour_stop").values(orderedStops).execute();
	return planSnapshot(db, deal_id, id).executeTakeFirstOrThrow();
}

async function savePartnerPlan(db: Db, request: PlanSave) {
	const plan = await savePlan(db, request);
	await linkTourProperties(
		db,
		request.deal_id,
		plan.stops.map(({ property_id }) => property_id),
	);
	return plan;
}

async function linkTourProperties(
	db: Db,
	deal_id: string,
	propertyIds: Iterable<string>,
) {
	await db
		.insertInto("deal_property")
		.values(
			Array.from(propertyIds, (property_id) => ({
				deal_id,
				property_id,
				changed_at,
			})),
		)
		.onConflict((conflict) =>
			conflict.columns(["deal_id", "property_id"]).doNothing(),
		)
		.execute();
}

const newPropertyDetails = ({
	address,
	name,
}: Extract<TourStop, { address: string }>) => ({
	address: address.trim(),
	name: name?.trim() ?? null,
});

async function propertyForStop(db: Db, stop: TourStop) {
	if ("property_id" in stop) return stop.property_id.toLowerCase();
	const { id } = await db
		.insertInto("property")
		.values({ ...newPropertyDetails(stop), changed_at })
		.returning("id")
		.executeTakeFirstOrThrow();
	return id;
}

type TourRevision = CancelTourPlan & {
	deal_id: string;
	tour_id: string;
};

async function completePlan(
	db: Db,
	request: TourRevision & CompleteTourPlan,
): Promise<TourCompletionReceipt> {
	const {
		deal_id,
		tour_id,
		happened_at,
		visited_stops,
		party_ids = [],
	} = request;
	await lockTourDeal(db, deal_id);
	const plan = await lockPlan(db, request);
	if (plan.completed_activity_id)
		return { id: plan.id, activity_id: plan.completed_activity_id };
	requireOpenRevision(plan, request.revision);

	const visited = new Set<string>();
	const newProperties = new Set<string>();
	for (const stop of visited_stops) {
		if (!("property_id" in stop)) {
			const details = JSON.stringify(newPropertyDetails(stop));
			if (newProperties.has(details)) continue;
			newProperties.add(details);
		}
		visited.add(await propertyForStop(db, stop));
	}
	const client = await db
		.selectFrom("deal_party")
		.select("party_id")
		.where("deal_id", "=", deal_id)
		.where("role", "=", "client")
		.executeTakeFirst();
	const parties = new Set(party_ids.map((id) => id.toLowerCase()));
	if (client) parties.add(client.party_id);
	const { activity_id } = await recordActivity(db, {
		idempotency_key: request.idempotency_key,
		kind: "meeting",
		happened_at,
		summary: "Property tour",
		from_party_id: null,
		reached: null,
		email: null,
		about: [
			{ deal_id },
			...[...visited].map((property_id) => ({ property_id })),
			...[...parties].map((party_id) => ({ party_id })),
		],
	});
	await linkTourProperties(db, deal_id, visited);
	await db
		.updateTable("tour_plan")
		.set({ completed_activity_id: activity_id })
		.where("id", "=", tour_id)
		.execute();
	return { id: plan.id, activity_id };
}

export async function cancelPlan(
	db: Db,
	request: TourRevision,
): Promise<TourCancellationReceipt> {
	requireOpenRevision(await lockPlan(db, request), request.revision);
	return db
		.updateTable("tour_plan")
		.set({ cancelled_at: changed_at })
		.where("id", "=", request.tour_id)
		.returning((eb) => [
			"id",
			"revision",
			eb.ref("cancelled_at").$notNull().as("cancelled_at"),
		])
		.executeTakeFirstOrThrow();
}

const stopListDate = new Intl.DateTimeFormat("en-US", {
	dateStyle: "long",
	timeZone: "UTC",
});

async function copyStops(
	db: Db,
	deal: string,
	tour: string,
): Promise<TourStopList | Refusal> {
	const plan = await planSnapshot(db, deal, tour).executeTakeFirst();
	if (!plan) return new Refusal(404, "not_found");
	const date = stopListDate.format(new Date(plan.planned_on));
	const stops = plan.stops.map(
		({ position, name, address }) =>
			`${position}. ${name ? `${name}, ` : ""}${address}`,
	);
	return { text: [date, "", ...stops].join("\n") };
}

function parsePlanningOptions(
	raw: string | null,
): TourPlanningOptions | Refusal {
	try {
		const input = planningOptions.safeParse(
			raw === null ? {} : JSON.parse(raw),
		);
		if (input.success) return input.data;
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
	}
	return new Refusal(400, "invalid_field_value", { fields: ["planning"] });
}

const toursPath = "/deals/:deal/tours";
const tourPath = `${toursPath}/:tour` as const;

export const dealTours = new Hono<DatabaseEnv & NextSaveEnv>()
	.get(toursPath, async (c): Promise<Response> => {
		const deal = c.req.param("deal");
		if (!isUuid(deal)) return refuse(c, new Refusal(404, "not_found"));
		const refused = checkFields(new URL(c.req.url).searchParams, []);
		return refused
			? refuse(c, refused)
			: answerNextRead(c, "list-deal-tours", (db) => listPlans(db, deal));
	})
	.get(tourPath, async (c): Promise<Response> => {
		const { deal, tour } = c.req.param();
		if (!isUuid(deal) || !isUuid(tour))
			return refuse(c, new Refusal(404, "not_found"));
		const params = new URL(c.req.url).searchParams;
		const refused = checkFields(params, ["planning"]);
		if (refused) return refuse(c, refused);
		const options = parsePlanningOptions(params.get("planning"));
		return options instanceof Refusal
			? refuse(c, options)
			: answerNextRead(c, "read-deal-tour", (db) =>
					readPlan(db, deal, tour, options),
				);
	})
	.get(`${tourPath}/debrief`, async (c): Promise<Response> => {
		const { deal, tour } = c.req.param();
		if (!isUuid(deal) || !isUuid(tour))
			return refuse(c, new Refusal(404, "not_found"));
		const params = new URL(c.req.url).searchParams;
		const refused = checkFields(params, ["drop"]);
		if (refused) return refuse(c, refused);
		const drops = params.getAll("drop").map((id) => id.toLowerCase());
		if (!drops.every(isUuid))
			return refuse(
				c,
				new Refusal(400, "invalid_field_value", { fields: ["drop"] }),
			);
		// Only the engine role can read portal responses. Use its read-only transaction.
		const writer = c.env.DATABASE_WRITER;
		if (!writer) return refuse(c, new Refusal(503, "database_unavailable"));
		const result = await nextTransaction(
			writer.connectionString,
			"job",
			async (db) => {
				await stampNextSave(db, c.get("stamp"));
				return tourDebrief(db, deal, tour, drops);
			},
		);
		return result instanceof Refusal ? refuse(c, result) : c.json(result);
	})
	.get(`${tourPath}/stop-list`, async (c): Promise<Response> => {
		const { deal, tour } = c.req.param();
		if (!isUuid(deal) || !isUuid(tour))
			return refuse(c, new Refusal(404, "not_found"));
		const refused = checkFields(new URL(c.req.url).searchParams, []);
		return refused
			? refuse(c, refused)
			: answerNextRead(c, "read-tour-stop-list", (db) =>
					copyStops(db, deal, tour),
				);
	})
	.post(toursPath, (c) =>
		answerNextSave(
			c,
			"create-tour-plan",
			(body) => parsePlan(body, c.req.param("deal")),
			savePartnerPlan,
			201,
		),
	)
	.post(tourPath, (c) =>
		answerNextSave(
			c,
			"edit-tour-plan",
			(body) => parsePlan(body, c.req.param("deal"), c.req.param("tour")),
			savePartnerPlan,
		),
	)
	.post(`${tourPath}/complete`, (c) =>
		answerNextSave(
			c,
			"complete-tour-plan",
			(body) =>
				onTour(
					c.req.param(),
					fit(body, completionFields, [
						"idempotency_key",
						"revision",
						"happened_at",
						"visited_stops",
					]),
				),
			completePlan,
		),
	)
	.post(`${tourPath}/cancel`, (c) =>
		answerNextSave(
			c,
			"cancel-tour-plan",
			(body) =>
				onTour(
					c.req.param(),
					fit(body, revisionFields, ["idempotency_key", "revision"]),
				),
			cancelPlan,
		),
	);
