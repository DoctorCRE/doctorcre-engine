import type { Context } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	type NoticeBindings,
	type NoticedSave,
	noticeAfterCommit,
	sendTourPublishedNotices,
} from "../../client-portal/notices.ts";
import { portalNotFound } from "../../client-portal/session.ts";
import { nextTransaction } from "../../next-connection.ts";
import type { DB } from "../../next-database.d.ts";
import { stampNextSave } from "../../next-save.ts";
import type { PartnerSessionEnv } from "../../partner-session.ts";
import { isUuid } from "../../uuid.ts";
import { planningFor, planTour, stopFingerprint } from "../tour-plan.ts";
import { planningOptions } from "../tour-plan-input.ts";
import {
	clientInvitationStatus,
	currentItinerary,
	itineraryOptions,
	publishedItinerary,
} from "../tour-plan-invitations.ts";
import { planningStops } from "../tour-plan-query.ts";

type PartnerToursEnv = PartnerSessionEnv & { Bindings: NoticeBindings };
type Db = Transaction<DB>;

export const tourItineraryInput = z
	.object({
		time_zone: z.string().refine((zone) => {
			try {
				new Intl.DateTimeFormat("en-US", { timeZone: zone });
				return !/^[+-]/.test(zone);
			} catch (error) {
				if (!(error instanceof RangeError)) throw error;
				return false;
			}
		}),
		revision: z.int().positive().optional(),
		review_fingerprints: z.array(z.string()).optional(),
		planning: planningOptions.optional(),
		broker_confirmations: z
			.record(
				z.string().regex(/^[1-9]\d*$/),
				z.array(z.object({ party_id: z.uuid(), fingerprint: z.string() })),
			)
			.optional(),
		stops: z
			.record(
				z.string().regex(/^[1-9]\d*$/),
				z
					.object({
						suite: z.string().trim().nullish(),
						note: z.string().trim().nullish(),
					})
					.strict(),
			)
			.default({}),
	})
	.strict();

const plannedTours = (db: Db, deal: string) =>
	db
		.selectFrom("tour_plan")
		.where("deal_id", "=", deal)
		.where("completed_activity_id", "is", null)
		.where("cancelled_at", "is", null);

const stopsOnDeal = (db: Db, deal: string) =>
	planningStops(db)
		.leftJoin("portal_release as r", (join) =>
			join
				.onRef("r.deal_id", "=", "t.deal_id")
				.onRef("r.subject_id", "=", "s.property_id")
				.on("r.kind", "=", "property")
				.on("r.withdrawn_at", "is", null),
		)
		.select("r.suite_label")
		.where("t.deal_id", "=", deal);

const publishedTours = (db: Db, deal: string) =>
	db
		.selectFrom("portal_tour_revision as v")
		.innerJoin("tour_plan as p", "p.id", "v.tour_plan_id")
		.leftJoin("portal_release as r", (join) =>
			join
				.onRef("r.deal_id", "=", "p.deal_id")
				.onRef("r.subject_id", "=", "v.id")
				.on("r.kind", "=", "tour_revision")
				.on("r.withdrawn_at", "is", null),
		)
		.select([
			"v.id",
			"v.tour_plan_id",
			"v.plan_revision",
			"v.itinerary",
			"r.id as release_id",
		])
		.where("p.deal_id", "=", deal);

async function listTours(db: Db, deal: string) {
	const plans = await plannedTours(db, deal)
		.select(["id", "planned_on", "planned_start_time"])
		.orderBy("planned_on")
		.orderBy("id")
		.execute();
	const stops = await stopsOnDeal(db, deal).execute();
	const revisions = await publishedTours(db, deal)
		.orderBy("v.plan_revision", "desc")
		.execute();
	const responses = await db
		.selectFrom("portal_tour_response as a")
		.innerJoin("portal_tour_revision as v", "v.id", "a.tour_revision_id")
		.innerJoin("tour_plan as t", "t.id", "v.tour_plan_id")
		.innerJoin("party as p", "p.id", "a.party_id")
		.where("t.deal_id", "=", deal)
		.select([
			"a.tour_revision_id",
			"a.party_id",
			"p.name",
			"a.response",
			"a.note",
			"a.stop_notes",
		])
		.orderBy("p.name")
		.orderBy("a.party_id")
		.execute();
	const contacts = await db
		.selectFrom("portal_enrollment as e")
		.innerJoin("portal_contact as c", "c.party_id", "e.party_id")
		.innerJoin("party as p", "p.id", "e.party_id")
		.where("e.deal_id", "=", deal)
		.where("e.revoked_at", "is", null)
		.where("c.revoked_at", "is", null)
		.select(["e.party_id", "p.name"])
		.orderBy("p.name")
		.orderBy("e.party_id")
		.execute();
	const reactions = await db
		.selectFrom("portal_property_reaction as r")
		.innerJoin("property as p", "p.id", "r.property_id")
		.leftJoin("party as contact", "contact.id", "r.party_id")
		.where("r.deal_id", "=", deal)
		.select([
			"p.address",
			"p.name as property",
			"contact.name as contact",
			"r.reaction",
			"r.note",
			"r.tags",
		])
		.orderBy("p.address")
		.orderBy("contact.name")
		.orderBy("r.property_id")
		.orderBy("r.party_id")
		.execute();
	return Response.json({
		contacts,
		reactions,
		tours: plans.map((plan) => {
			const current = stops.filter((stop) => stop.tour_plan_id === plan.id);
			const history = revisions
				.filter((revision) => revision.tour_plan_id === plan.id)
				.map((revision) => ({
					...revision,
					responses: responses.filter(
						(response) => response.tour_revision_id === revision.id,
					),
				}));
			const invitations = history.map((item) => ({
				...item,
				itinerary: publishedItinerary(item.itinerary),
				responses: item.responses.map((reply) => ({
					...reply,
					response:
						reply.response === "confirmed"
							? ("confirmed" as const)
							: ("needs_reschedule" as const),
				})),
			}));
			const published = invitations.find((item) => item.release_id)?.itinerary;
			const options = itineraryOptions(current, published);
			return {
				...plan,
				stops: current.map(
					({
						tour_plan_id,
						property_id,
						position,
						address,
						planned_start_time,
						suite_label,
					}) => ({
						tour_plan_id,
						property_id,
						position,
						address,
						planned_start_time,
						suite_label,
					}),
				),
				revisions: history,
				planning_options: options,
				time_zone: published?.time_zone,
				...clientInvitationStatus(
					planningFor({ ...plan, stops: current }, options),
					invitations,
					contacts,
				),
			};
		}),
	});
}

async function publishTour(
	db: Db,
	request: Request,
	deal: string,
	id: string,
): Promise<NoticedSave> {
	const input = tourItineraryInput.safeParse(
		await request.json().catch(() => undefined),
	);
	if (!input.success)
		return {
			response: Response.json({ error: "invalid_request" }, { status: 400 }),
		};
	const published = await publishItinerary(db, deal, id, input.data);
	if ("refused" in published) return { response: published.refused };
	const { tour_revision_id, plan_revision, created } = published;
	return {
		response: Response.json(
			{ tour_revision_id, plan_revision },
			{ status: created ? 201 : 200 },
		),
		notice: (env) => sendTourPublishedNotices(env, deal, tour_revision_id),
	};
}

type TourItinerary = z.output<typeof tourItineraryInput>;

/** TR-3. Publishes the plan's current itinerary, or returns the live release when nothing changed. */
export async function publishItinerary(
	db: Db,
	deal: string,
	id: string,
	input: TourItinerary,
) {
	const refused = (response: Response) => ({ refused: response });
	const plan = await plannedTours(db, deal)
		.where("id", "=", id)
		.select(["id", "revision", "planned_on", "planned_start_time"])
		.forUpdate()
		.executeTakeFirst();
	if (!plan) return refused(portalNotFound());
	if (input.revision !== undefined && input.revision !== plan.revision)
		return refused(
			Response.json(
				{ error: "version_conflict", current_revision: plan.revision },
				{ status: 409 },
			),
		);
	await sql`select pg_advisory_xact_lock(hashtextextended(${`portal-tour:${id}`}, 0))`.execute(
		db,
	);

	const stops = await stopsOnDeal(db, deal)
		.where("s.tour_plan_id", "=", id)
		.execute();
	const {
		time_zone,
		planning,
		broker_confirmations = {},
		stops: details,
	} = input;
	const positions = new Map(stops.map((stop) => [String(stop.position), stop]));
	if (
		[
			...Object.keys(details),
			...Object.keys(planning?.stops ?? {}),
			...Object.keys(broker_confirmations),
		].some((position) => !positions.has(position))
	)
		return refused(
			Response.json({ error: "invalid_request" }, { status: 400 }),
		);
	const latest = await publishedTours(db, deal)
		.where("v.tour_plan_id", "=", id)
		.orderBy("v.plan_revision", "desc")
		.executeTakeFirst();
	const previous = publishedItinerary(latest?.itinerary);
	const options = planning ?? itineraryOptions(stops, previous);
	const planningPlan = planningFor({ ...plan, stops }, options);
	const feasibility = planTour(planningPlan);
	const fingerprints = input.review_fingerprints;
	if (
		fingerprints &&
		(fingerprints.length !== feasibility.stops.length ||
			feasibility.stops.some(
				({ fingerprint }, index) => fingerprint !== fingerprints[index],
			))
	)
		return refused(
			Response.json(
				{ error: "version_conflict", current_revision: plan.revision },
				{ status: 409 },
			),
		);
	if (!feasibility.can_finalize)
		return refused(
			Response.json(
				{ error: "tour_infeasible", issues: feasibility.issues },
				{ status: 409 },
			),
		);
	const reviewed = new Map(
		planningPlan.stops.map((stop) => [String(stop.position), stop]),
	);
	if (
		Object.entries(broker_confirmations).some(([position, confirmations]) => {
			const stop = reviewed.get(position);
			return (
				!stop ||
				confirmations.some(
					({ party_id, fingerprint }) =>
						stopFingerprint(plan, stop) !== fingerprint ||
						!stop.brokers.some((broker) => broker.party_id === party_id),
				)
			);
		})
	)
		return refused(
			Response.json(
				{ error: "version_conflict", current_revision: plan.revision },
				{ status: 409 },
			),
		);
	const confirmedBrokers = Object.fromEntries(
		Object.entries(broker_confirmations).map(([position, confirmations]) => [
			position,
			confirmations.map(({ party_id }) => party_id),
		]),
	);
	const data = JSON.stringify(
		currentItinerary(
			planningPlan,
			time_zone,
			previous,
			details,
			confirmedBrokers,
			options,
		),
	);
	if (latest?.release_id && data === JSON.stringify(previous))
		return {
			tour_revision_id: latest.id,
			plan_revision: latest.plan_revision,
			release_id: latest.release_id,
			created: false,
		};
	const revision = await db
		.insertInto("portal_tour_revision")
		.values({
			tour_plan_id: id,
			plan_revision: Math.max(plan.revision, (latest?.plan_revision ?? 0) + 1),
			itinerary: data,
		})
		.returning(["id", "plan_revision"])
		.executeTakeFirstOrThrow();

	await sql`
		update portal_release set withdrawn_at = statement_timestamp()
		where deal_id = ${deal}::uuid and kind = 'tour_revision' and withdrawn_at is null
			and subject_id in (select id from portal_tour_revision where tour_plan_id = ${id}::uuid)
	`.execute(db);
	const release = await db
		.insertInto("portal_release")
		.values({
			deal_id: deal,
			kind: "tour_revision",
			subject_id: revision.id,
			released_by: sql<string>`current_setting('engine.user_id')::uuid`,
		})
		.returning("id")
		.executeTakeFirstOrThrow();
	return {
		tour_revision_id: revision.id,
		plan_revision: revision.plan_revision,
		release_id: release.id,
		created: true,
	};
}

export async function partnerPortalTours(c: Context<PartnerToursEnv>) {
	const deal = c.req.param("deal");
	if (!isUuid(deal)) return portalNotFound();
	const suffix = c.req.path.split("/").slice(7);
	const [id, action] = suffix;
	const request = c.req.raw;
	const connection = c.env.DATABASE_WRITER?.connectionString;
	if (!connection)
		return Response.json({ error: "portal_unavailable" }, { status: 503 });
	const { response, notice } = await nextTransaction(
		connection,
		"save",
		async (db): Promise<NoticedSave> => {
			if (
				!(await db
					.selectFrom("deal")
					.select("id")
					.where("id", "=", deal)
					.executeTakeFirst())
			)
				return { response: portalNotFound() };
			if (
				request.method === "GET" &&
				(!id || id === "list") &&
				suffix.length <= 1
			)
				return { response: await listTours(db, deal) };
			if (
				request.method !== "POST" ||
				!isUuid(id) ||
				action !== "publish" ||
				suffix.length !== 2
			)
				return { response: portalNotFound() };
			await stampNextSave(db, { user: c.get("partner").slug });
			return publishTour(db, request, deal, id);
		},
	);
	noticeAfterCommit(c, notice);
	return response;
}
