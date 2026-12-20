import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
	type PresentationReviewRequest,
	presentationDigestSchema,
	reviewTargetSchema,
} from "../../../shared/presentation.ts";
import { Refusal, refuse } from "../../answer.ts";
import {
	type NoticeBindings,
	noticeAfterCommit,
	type PortalNotice,
	sendTourPublishedNotices,
	sendWebsitePublishedNotices,
} from "../../client-portal/notices.ts";
import type { JsonObject } from "../../database.d.ts";
import {
	guidanceBodySchema,
	presentationGuidanceReader,
} from "../../knowledge/presentation.ts";
import { nextTransaction } from "../../next-connection.ts";
import { runNextSave, stampNextSave, userId } from "../../next-save.ts";
import { tourItineraryInput } from "../client-portal/tours.ts";
import { currentCentralDate } from "./doc-context.ts";
import {
	readPresentationLessons,
	stagePresentationLesson,
} from "./doc-guidance.ts";
import { type PresentationEnv, presentationRoute } from "./draft-route.ts";
import { publishTour, publishWebsite, verifyPacket } from "./publish.ts";
import { publicationState, reviewTour, reviewWebsite } from "./release.ts";
import { readPresentationDeal } from "./store.ts";

type PublishEnv = PresentationEnv & { Bindings: NoticeBindings };

const [websiteTarget, tourTarget] = reviewTargetSchema.options;
const id = z.uuid().transform((value) => value.toLowerCase());
const timeZone = tourItineraryInput.shape.time_zone.optional();
const reviewRequest = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("website") }),
	z.strictObject({
		kind: z.literal("tour"),
		pdf: presentationDigestSchema,
		timeZone,
	}),
]) satisfies z.ZodType<PresentationReviewRequest>;
const publishRequest = z.union([
	z.strictObject({
		idempotencyKey: id,
		target: websiteTarget,
		sharing: z
			.strictObject({
				propertyIds: z.array(id).max(100),
				audience: z.array(id).max(500),
			})
			.optional(),
	}),
	z.strictObject({ idempotencyKey: id, target: tourTarget, timeZone }),
]);
const guidanceRequest = z.strictObject({
	idempotencyKey: id,
	scope: z.enum(["personal", "shared"]),
	body: guidanceBodySchema,
});

const invalid = new Refusal(422, "invalid_field_value", {
	fields: ["presentation"],
});
const unavailable = new Refusal(503, "database_unavailable");

async function body<T extends z.ZodType>(c: Context, schema: T) {
	const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
	return parsed.success ? parsed.data : undefined;
}

const portalOrigin = (c: Context<PublishEnv>) => {
	const origin = URL.parse(c.env.CLIENT_PORTAL_ORIGIN ?? "");
	return origin?.protocol === "https:" ? origin.origin : null;
};

function publishedNotice(
	deal: string,
	{ kind, itineraryId, releaseId }: JsonObject,
): PortalNotice | undefined {
	if (kind === "tour" && typeof itineraryId === "string")
		return (env) => sendTourPublishedNotices(env, deal, itineraryId);
	if (kind === "website" && typeof releaseId === "string")
		return (env) => sendWebsitePublishedNotices(env, deal, releaseId);
}

const limit = bodyLimit({ maxSize: 64 * 1024 });

export const presentationPublishing = new Hono<PublishEnv>()
	.get("/publication", (c) =>
		presentationRoute(c, c.req.param("deal"), async (scope) =>
			c.json(
				await readPresentationDeal(
					scope.database,
					scope.user,
					scope.deal,
					(tx) => publicationState(tx, scope.deal, portalOrigin(c)),
				),
			),
		),
	)
	.post("/review", limit, (c) =>
		presentationRoute(c, c.req.param("deal"), async (scope) => {
			const request = await body(c, reviewRequest);
			const origin = portalOrigin(c);
			const bucket = c.env.DEAL_DOCUMENTS;
			if (!request) return refuse(c, invalid);
			if (!origin || !bucket) return refuse(c, unavailable);
			const { database, user, deal } = scope;
			if (request.kind === "website")
				return c.json(
					await readPresentationDeal(database, user, deal, (tx) =>
						reviewWebsite(tx, deal, origin),
					),
				);
			await verifyPacket(bucket, deal, request.pdf);
			const { review } = await readPresentationDeal(
				database,
				user,
				deal,
				(tx) => reviewTour(tx, deal, request),
			);
			return c.json(review);
		}),
	)
	.post("/publish", limit, (c) =>
		presentationRoute(c, c.req.param("deal"), async (scope) => {
			const request = await body(c, publishRequest);
			const origin = portalOrigin(c);
			const bucket = c.env.DEAL_DOCUMENTS;
			if (!request) return refuse(c, invalid);
			if (!origin || !bucket) return refuse(c, unavailable);
			const { idempotencyKey, target } = request;
			const published =
				target.kind === "tour"
					? await publishTour(scope, bucket, {
							idempotencyKey,
							target,
							timeZone: "timeZone" in request ? request.timeZone : undefined,
						})
					: await publishWebsite(
							scope,
							{ bucket, origin },
							{
								idempotencyKey,
								target,
								sharing: "sharing" in request ? request.sharing : undefined,
							},
						);
			noticeAfterCommit(c, publishedNotice(scope.deal, published));
			return c.json(published);
		}),
	)
	.get("/guidance", (c) =>
		presentationRoute(
			c,
			c.req.param("deal"),
			async ({ database, user, deal }) => {
				const { lessons, partnerId } = await nextTransaction(
					database,
					"save",
					async (tx) => {
						await stampNextSave(tx, { user });
						return {
							lessons: await readPresentationLessons(tx),
							partnerId: await userId(tx, user),
						};
					},
				);
				const current = await presentationGuidanceReader(database)({
					dealId: deal,
					partnerId,
					effectiveOn: currentCentralDate(),
				});
				return c.json({ ...lessons, current });
			},
		),
	)
	.post("/guidance", limit, (c) =>
		presentationRoute(
			c,
			c.req.param("deal"),
			async ({ database, user, deal }) => {
				const request = await body(c, guidanceRequest);
				if (!request) return refuse(c, invalid);
				const { idempotencyKey, scope, body: guidance } = request;
				return c.json(
					await runNextSave(
						database,
						{
							stamp: { user },
							verb: "stagePresentationLesson",
							args: {
								idempotency_key: idempotencyKey,
								deal,
								scope,
								body: guidance,
							},
							partnerReceipt: true,
						},
						(tx) =>
							stagePresentationLesson(tx, {
								dealId: deal,
								scope,
								body: guidance,
							}),
					),
				);
			},
		),
	);
