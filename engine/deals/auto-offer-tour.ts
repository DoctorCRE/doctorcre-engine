import { type Context, Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { answerNextRead, Refusal, refuse } from "../answer.ts";
import { isCalendarDate } from "../calendar-date.ts";
import type { JsonObject } from "../database.d.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { ACTING_USER } from "../next-save.ts";
import type { DatabaseEnv } from "../reader.ts";
import { isStoredText, isUuid } from "../request-shape.ts";
import { SaveRefusal, sortedHash } from "../save.ts";
import { comparison, offerRounds, tourPlans } from "./mail-comparison.ts";
import { savePlan } from "./tours.ts";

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
type Tour = z.output<typeof tour> & OnDeal;
type Report = Offer | Tour;
type Targets = Awaited<ReturnType<typeof offerRounds>>;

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

async function appendOffer(tx: Db, request: Offer, happenedAt: string) {
	const { deal_id, answers_round, status } = request;

	const offeredAt = request.offered_at ?? happenedAt;
	const offers = tx.selectFrom("offer").where("deal_id", "=", deal_id);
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
	if (status === "open" && request.expires_on) {
		await sql`insert into critical_date (deal_id, kind, due_on, source, offer_id)
			values (${deal_id}, 'loi_expiry', ${request.expires_on}, 'Offer round', ${offer_id})
			on conflict do nothing`.execute(tx);
	}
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

async function fileReport(
	tx: Db,
	report: Report,
	happenedAt: string,
	replace?: Targets[number],
) {
	if ("property_id" in report) return appendOffer(tx, report, happenedAt);
	const plan = await savePlan(tx, {
		...report,
		planned_start_time: report.planned_start_time ?? null,
		notes:
			report.notes ??
			(typeof replace?.fields.notes === "string" ? replace.fields.notes : null),
		stops: report.stops.map((stop) => ({
			property_id: stop.property_id,
			planned_start_time: stop.planned_start_time ?? null,
		})),
		...(replace ? { tour_id: replace.id, revision: replace.revision } : {}),
	});
	return {
		status: "saved",
		deal_id: report.deal_id,
		tour_plan_id: plan.id,
		stop_count: plan.stops.length,
	};
}

function terms({
	idempotency_key: _key,
	deal_id: _deal,
	activity_id: _mail,
	evidence: _quote,
	...fields
}: Report) {
	if ("offered_at" in fields && fields.offered_at)
		fields.offered_at = new Date(fields.offered_at).toISOString();
	return fields;
}

function candidates(tx: Db, report: Report, happenedAt: string) {
	return "property_id" in report
		? offerRounds(tx, report, happenedAt)
		: tourPlans(tx, report);
}

async function validateLinks(tx: Db, report: Report) {
	if ("property_id" in report) {
		const party = await tx
			.selectFrom("deal_party")
			.select("party_id")
			.where("deal_id", "=", report.deal_id)
			.where("party_id", "=", report.from_party_id)
			.where("role", "=", report.from_role)
			.executeTakeFirst();
		if (!party) reject("party_not_on_deal");
		await requireProperties(tx, report.deal_id, [report.property_id]);
	} else
		await requireProperties(
			tx,
			report.deal_id,
			report.stops.map((s) => s.property_id),
		);
}

async function replayReport(
	tx: Db,
	{ deal_id, activity_id }: Report,
	kind: string,
	report_hash: string,
): Promise<JsonObject | undefined> {
	const known = await tx
		.selectFrom("deal_mail_change")
		.select(["id", "decision", "offer_id", "tour_plan_id"])
		.where("deal_id", "=", deal_id)
		.where("activity_id", "=", activity_id)
		.where("kind", "=", kind)
		.where("report_hash", "=", report_hash)
		.executeTakeFirst();
	if (!known) return undefined;
	if (known.decision === "pending")
		return { status: "pending", deal_id, change_id: known.id };
	if (known.tour_plan_id)
		return {
			status: "already_present",
			deal_id,
			tour_plan_id: known.tour_plan_id,
		};
	if (known.offer_id) {
		const prior = await tx
			.selectFrom("offer")
			.select("round")
			.where("id", "=", known.offer_id)
			.executeTakeFirstOrThrow();
		return {
			status: "already_present",
			deal_id,
			offer_id: known.offer_id,
			round: prior.round,
		};
	}
	return { status: "dismissed", deal_id, change_id: known.id };
}

function receiptTarget(
	saved: { offer_id: string } | { tour_plan_id: string } | null,
) {
	return {
		offer_id: saved && "offer_id" in saved ? saved.offer_id : null,
		tour_plan_id: saved && "tour_plan_id" in saved ? saved.tour_plan_id : null,
	};
}

function duplicateTarget(
	deal_id: string,
	kind: string,
	match: Targets[number],
) {
	const target =
		kind === "offer"
			? { offer_id: match.id, round: match.revision }
			: { tour_plan_id: match.id };
	return { status: "already_present", deal_id, ...target };
}

async function capture(tx: Db, request: Report): Promise<JsonObject> {
	const { deal_id, activity_id, evidence } = request;
	const happenedAt = await lockDealAndGroundEmail(tx, request);
	await validateLinks(tx, request);
	const report = terms(request);
	const kind = "property_id" in request ? "offer" : "tour";
	const report_hash = sortedHash(report);
	const replay = await replayReport(tx, request, kind, report_hash);
	if (replay) return replay;
	const targets = await candidates(tx, request, happenedAt);
	const match = targets.find((item) => sortedHash(item.fields) === report_hash);
	const review =
		!match &&
		(targets.length > 0 ||
			("status" in request && request.status === "accepted"));
	const saved = match
		? duplicateTarget(deal_id, kind, match)
		: review
			? null
			: await fileReport(tx, request, happenedAt);
	const { id } = await tx
		.insertInto("deal_mail_change")
		.values({
			deal_id,
			activity_id,
			evidence,
			kind,
			report,
			report_hash,
			original: match ?? targets[0] ?? null,
			decision: match ? "duplicate" : review ? "pending" : "filed",
			...receiptTarget(saved),
		})
		.returning("id")
		.executeTakeFirstOrThrow();
	return saved ?? { status: "pending", deal_id, change_id: id };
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
	.post("/deals/:deal/auto-offers", mailSave("auto-offer", offer, capture))
	.post(
		"/deals/:deal/auto-tour-plans",
		mailSave("auto-tour-plan", tour, capture),
	);

const records = (tx: Db, deal: string) =>
	tx
		.selectFrom("deal_mail_change as c")
		.innerJoin("email as e", "e.activity_id", "c.activity_id")
		.innerJoin("activity as a", "a.id", "c.activity_id")
		.select([
			"c.id",
			"c.kind",
			"c.created_at",
			"c.activity_id",
			"c.deal_id",
			"c.evidence",
			"c.report",
			"c.decision",
			"e.sender",
			"e.subject",
			"a.happened_at",
		])
		.where("c.deal_id", "=", deal);

type Entry = Awaited<ReturnType<ReturnType<typeof records>["execute"]>>[number];
function parseReport(row: Entry) {
	const source = {
		activity_id: row.activity_id,
		evidence: row.evidence,
		idempotency_key: row.id,
	};
	const report = {
		...z.record(z.string(), z.unknown()).parse(row.report),
		...source,
	};
	return {
		...(row.kind === "offer" ? offer : tour).parse(report),
		deal_id: row.deal_id,
	};
}

async function review(tx: Db, deal: string) {
	const entries = await records(tx, deal)
		.where("c.decision", "=", "pending")
		.orderBy("c.created_at")
		.orderBy("c.id")
		.execute();
	if (!entries.length) return { changes: [] };
	const properties = await tx
		.selectFrom("deal_property as d")
		.innerJoin("property as p", "p.id", "d.property_id")
		.select(["p.id", "p.address"])
		.where("d.deal_id", "=", deal)
		.execute();
	const addresses = new Map(properties.map((p) => [p.id, p.address]));
	const changes = [];
	for (const row of entries) {
		const report = parseReport(row);
		const targets = await candidates(tx, report, row.happened_at);
		const prior = targets[0];
		const title =
			"property_id" in report
				? `${prior ? `Round ${prior.revision}` : "Offer"} · ${addresses.get(report.property_id) ?? "Unlinked property"}`
				: `Tour · ${report.planned_on}`;
		changes.push({
			id: row.id,
			kind: row.kind,
			subject: `${row.subject} · ${row.sender}`,
			evidence: row.evidence,
			received_at: row.happened_at,
			created_at: row.created_at,
			title,
			reported_acceptance: "status" in report && report.status === "accepted",
			...comparison(terms(report), targets, addresses),
		});
	}
	return { changes };
}

const decision = z.strictObject({
	idempotency_key: uuid,
	version: z.string().regex(/^[a-f0-9]{64}$/),
	action: z.enum(["dismiss", "round", "replace", "separate"]),
});
type Choice = z.output<typeof decision> & OnDeal & { id: string };
async function resolve(tx: Db, { deal_id, id, action, version }: Choice) {
	await sql`select from deal where id=${deal_id} for update`.execute(tx);
	const row = await records(tx, deal_id)
		.where("c.id", "=", id)
		.forUpdate("c")
		.executeTakeFirst();
	if (!row) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (row.decision !== "pending")
		throw new SaveRefusal(new Refusal(409, "version_conflict"));
	const report = parseReport(row);
	const happenedAt = await lockDealAndGroundEmail(tx, report);
	const targets = await candidates(tx, report, happenedAt);
	const current = comparison(terms(report), targets, new Map());
	if (current.version !== version || !current.actions.includes(action))
		throw new SaveRefusal(new Refusal(409, "version_conflict"));
	if (action !== "dismiss") await validateLinks(tx, report);
	const saved =
		action === "dismiss"
			? null
			: await fileReport(
					tx,
					report,
					happenedAt,
					action === "replace" ? targets[0] : undefined,
				);
	await tx
		.updateTable("deal_mail_change")
		.set({
			decision: action,
			decided_by: ACTING_USER,
			decided_at: sql<string>`now()`,
			...receiptTarget(saved),
		})
		.where("id", "=", id)
		.returning("id")
		.executeTakeFirstOrThrow();
	return saved ?? { status: "dismissed", deal_id };
}

const path = "/deals/:deal/mail-changes";
export const mailChanges = new Hono<DatabaseEnv & NextSaveEnv>()
	.get(path, async (c) => {
		const deal = c.req.param("deal");
		if (!isUuid(deal)) return refuse(c, new Refusal(404, "not_found"));
		return answerNextRead(c, "read-proposal", (tx) => review(tx, deal));
	})
	.post(`${path}/:id/decision`, async (c) => {
		const { deal, id } = c.req.param();
		if (!isUuid(deal) || !isUuid(id))
			return refuse(c, new Refusal(404, "not_found"));
		return answerNextSave(
			c,
			"review-deal-mail-change",
			(body) => {
				const parsed = decision.safeParse(body);
				return parsed.success
					? { ...parsed.data, deal_id: deal, id }
					: new Refusal(400, "invalid_field_value");
			},
			resolve,
		);
	});
