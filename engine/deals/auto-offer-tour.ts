import { type Context, Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { Refusal, refuse } from "../answer.ts";
import { isCalendarDate } from "../calendar-date.ts";
import type { JsonObject } from "../database.d.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { isStoredText, isUuid } from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";

const uuid = z.string().refine(isUuid).toLowerCase();
const time = z.string().regex(/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/);
const date = z
	.string()
	.refine((value) => isCalendarDate(value) && !value.startsWith("0000"));
const instant = z
	.union([
		z.iso.datetime({ offset: true }),
		z.iso.datetime({ offset: true, precision: -1 }),
	])
	.refine((value) => !value.startsWith("0000"));
const note = z
	.string()
	.trim()
	.max(2000)
	.refine((value) => !value.includes("\0"));
const source = {
	idempotency_key: uuid,
	activity_id: uuid,
	evidence: z.string().trim().min(10).max(2000).refine(isStoredText),
};
const amount = z.number().min(0).max(99999999.99);
const nonnegativeInt = z.int32().nonnegative();
const offer = z
	.strictObject({
		...source,
		property_id: uuid,
		from_party_id: uuid,
		from_role: z.string().trim().refine(isStoredText),
		status: z
			.enum([
				"open",
				"countered",
				"accepted",
				"rejected",
				"withdrawn",
				"superseded",
			])
			.default("open"),
		offered_at: instant.optional(),
		answers_round: z.int().positive().optional(),
		expires_on: date.optional(),
		rent_per_sf_yr: z
			.union([
				z.number(),
				z
					.string()
					.trim()
					.regex(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i)
					.transform(Number),
			])
			.pipe(amount)
			.optional(),
		nnn_per_sf_yr: amount.optional(),
		term_months: nonnegativeInt.optional(),
		ti_per_sf: amount.optional(),
		free_rent_months: z.number().min(0).max(999.9).optional(),
		escalation_pct: z.number().min(0).max(999.99).optional(),
		commencement_on: date.optional(),
		commencement_days_after_delivery: nonnegativeInt.optional(),
		other_terms: note.optional(),
	})
	.refine(
		({ commencement_on, commencement_days_after_delivery }) =>
			commencement_on === undefined ||
			commencement_days_after_delivery === undefined,
		{ path: ["commencement_on"] },
	);

const tour = z.strictObject({
	...source,
	planned_on: date,
	planned_start_time: time.optional(),
	notes: note.optional(),
	stops: z
		.array(
			z.strictObject({
				property_id: uuid,
				planned_start_time: time.optional(),
			}),
		)
		.min(1)
		.max(20)
		.refine(
			(stops) =>
				new Set(stops.map((stop) => stop.property_id)).size === stops.length,
		),
});

type Db = Transaction<DB>;
type OnDeal = { deal_id: string };
type Source = OnDeal & { activity_id: string; evidence: string };
type Offer = z.output<typeof offer> & OnDeal;

function reject(error: string, status: 409 | 422 = 422): never {
	throw new SaveRefusal(new Refusal(status, "invalid_field_value", { error }));
}

async function lockDealAndGroundEmail(
	tx: Db,
	{ deal_id, activity_id, evidence }: Source,
) {
	const deal = await tx
		.selectFrom("deal")
		.select("id")
		.where("id", "=", deal_id)
		.forUpdate()
		.executeTakeFirst();
	if (!deal) throw new SaveRefusal(new Refusal(404, "not_found"));
	const email = await tx
		.selectFrom("email as e")
		.innerJoin("activity_about as aa", "aa.activity_id", "e.activity_id")
		.innerJoin("activity as a", "a.id", "e.activity_id")
		.select([
			"e.subject",
			"e.body",
			sql<string>`a.happened_at::text`.as("happened_at"),
		])
		.where("e.activity_id", "=", activity_id)
		.where("aa.deal_id", "=", deal_id)
		.executeTakeFirst();
	if (!email) reject("email_not_on_deal");
	if (!email.subject.includes(evidence) && !email.body.includes(evidence))
		reject("evidence_not_in_email");
	return email.happened_at;
}

async function requireProperties(tx: Db, deal: string, properties: string[]) {
	const linked = await tx
		.selectFrom("deal_property")
		.select("property_id")
		.where("deal_id", "=", deal)
		.where("property_id", "in", properties)
		.execute();
	if (linked.length !== properties.length) reject("property_not_on_deal");
}

async function saveOffer(tx: Db, request: Offer) {
	const {
		deal_id,
		property_id,
		from_party_id,
		from_role,
		answers_round,
		status,
	} = request;
	const happenedAt = await lockDealAndGroundEmail(tx, request);
	await requireProperties(tx, deal_id, [property_id]);
	const party = await tx
		.selectFrom("deal_party")
		.select("party_id")
		.where("deal_id", "=", deal_id)
		.where("party_id", "=", from_party_id)
		.where("role", "=", from_role)
		.executeTakeFirst();
	if (!party) reject("party_not_on_deal");

	const offeredAt = request.offered_at ?? happenedAt;
	const offers = tx.selectFrom("offer").where("deal_id", "=", deal_id);
	const existing = await offers
		.select(["id as offer_id", "round"])
		.where("property_id", "=", property_id)
		.where("from_party_id", "=", from_party_id)
		.where(sql<boolean>`(offered_at at time zone 'America/Chicago')::date =
			(${offeredAt}::timestamptz at time zone 'America/Chicago')::date`)
		.orderBy("round")
		.executeTakeFirst();
	if (existing) return { status: "already_present", deal_id, ...existing };
	if (
		status === "accepted" &&
		(await offers
			.select("id")
			.where("status", "=", "accepted")
			.executeTakeFirst())
	)
		reject("accepted_offer_already_exists", 409);
	const latest = await offers
		.select("round")
		.orderBy("round", "desc")
		.limit(1)
		.executeTakeFirst();
	const round = (latest?.round ?? 0) + 1;
	if (
		answers_round !== undefined &&
		(answers_round >= round ||
			!(await offers
				.select("round")
				.where("round", "=", answers_round)
				.executeTakeFirst()))
	)
		reject("invalid_answers_round");

	const offer_id = await insertOffer(tx, {
		...request,
		offered_at: offeredAt,
		round,
	});
	return { status: "saved", deal_id, offer_id, round };
}

async function insertOffer(
	tx: Db,
	request: Offer & { offered_at: string; round: number },
) {
	const {
		rows: [saved],
	} = await sql<{ offer_id: string }>`
		insert into offer (
			deal_id, property_id, from_party_id, from_role, offered_at, round, answers_round, status,
			expires_on, rent_per_sf_yr, nnn_per_sf_yr, term_months, ti_per_sf, free_rent_months,
			escalation_pct, commencement_on, commencement_days_after_delivery, other_terms
		) values (
			${request.deal_id}, ${request.property_id}, ${request.from_party_id}, ${request.from_role},
			${request.offered_at}, ${request.round}, ${request.answers_round ?? null}, ${request.status},
			${request.expires_on ?? null}, ${request.rent_per_sf_yr ?? null}, ${request.nnn_per_sf_yr ?? null},
			${request.term_months ?? null}, ${request.ti_per_sf ?? null}, ${request.free_rent_months ?? null},
			${request.escalation_pct ?? null}, ${request.commencement_on ?? null},
			${request.commencement_days_after_delivery ?? null}, ${request.other_terms ?? null}
		) returning id as offer_id
	`.execute(tx);
	if (!saved) throw new Error("The offer insert returned no row");
	return saved.offer_id;
}

async function saveTour(tx: Db, request: z.output<typeof tour> & OnDeal) {
	const { deal_id, planned_on, planned_start_time, notes, stops } = request;
	await lockDealAndGroundEmail(tx, request);
	await requireProperties(
		tx,
		deal_id,
		stops.map((stop) => stop.property_id),
	);
	const existing = await tx
		.selectFrom("tour_plan")
		.select("id as tour_plan_id")
		.where("deal_id", "=", deal_id)
		.where("planned_on", "=", planned_on)
		.where("cancelled_at", "is", null)
		.orderBy("id")
		.executeTakeFirst();
	if (existing) return { status: "already_present", deal_id, ...existing };

	const changed_at = sql<string>`now()`;
	const { tour_plan_id } = await tx
		.insertInto("tour_plan")
		.values({
			deal_id,
			planned_on,
			planned_start_time,
			notes,
			changed_at,
		})
		.returning("id as tour_plan_id")
		.executeTakeFirstOrThrow();
	await tx
		.insertInto("tour_stop")
		.values(
			stops.map((stop, index) => ({
				...stop,
				tour_plan_id,
				position: index + 1,
				changed_at,
			})),
		)
		.execute();
	return { status: "saved", deal_id, tour_plan_id, stop_count: stops.length };
}

function mailSave<Fields extends JsonObject>(
	verb: string,
	schema: z.ZodType<Fields>,
	change: (tx: Db, request: Fields & OnDeal) => Promise<JsonObject>,
) {
	return (c: Context<NextSaveEnv>): Promise<Response> | Response => {
		const stamp = c.get("stamp");
		if (stamp?.job !== "mail_capture" || !stamp.for_user)
			return refuse(c, new Refusal(403, "unknown_job"));
		const deal = c.req.param("deal");
		if (!isUuid(deal)) return refuse(c, new Refusal(404, "not_found"));
		// A captured email may be routed independently from two mailboxes.
		c.set("stamp", { job: "mail_capture" });
		return answerNextSave(
			c,
			verb,
			(body) => {
				const parsed = schema.safeParse(body);
				if (!parsed.success)
					return new Refusal(400, "invalid_field_value", {
						fields: parsed.error.issues.flatMap((issue) =>
							issue.path.map(String),
						),
					});
				return { ...parsed.data, deal_id: deal.toLowerCase() };
			},
			change,
		);
	};
}

export const autoOfferTour = new Hono<NextSaveEnv>()
	.post("/deals/:deal/auto-offers", mailSave("auto-offer", offer, saveOffer))
	.post(
		"/deals/:deal/auto-tour-plans",
		mailSave("auto-tour-plan", tour, saveTour),
	);
