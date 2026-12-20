import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { html } from "hono/html";
import { sql } from "kysely";
import { z } from "zod";
import { releaseProjectionSchema } from "../../shared/presentation-release.ts";
import { clientPresentation } from "../deals/presentation/client-projection.ts";
import {
	packetFilename,
	packetObjectKey,
} from "../deals/presentation/packet/model.ts";
import { isUuid } from "../uuid.ts";
import { portalBase, portalViewer } from "./home.ts";
import { announcePortalActivity } from "./notices.ts";
import type { PortalRouteContext } from "./router.ts";
import { portalNotFound, readForm, redirectPortal } from "./session.ts";
import { presentationMediaHref } from "./websites.ts";

const responseInput = z.object({
	tour_revision_id: z.uuid(),
	response: z.enum(["confirmed", "needs_reschedule"]),
	note: z.string().trim().nullish(),
	stop_notes: z
		.record(z.string().regex(/^[1-9]\d*$/), z.string().trim())
		.optional(),
});

const stopList = z.object({ stops: z.array(z.unknown()) });
const stopTimes = z.object({
	stops: z.array(
		z.object({ time: z.string().nullable(), address: z.string().nullable() }),
	),
});

export async function portalTours(ctx: PortalRouteContext) {
	const { db, deal, session } = ctx;
	if (!deal) return portalNotFound();
	const access = await db
		.selectFrom("portal_deals")
		.select("deal_id")
		.where("deal_id", "=", deal)
		.select(sql<boolean>`portal_can_write(${deal}::uuid)`.as("writable"))
		.executeTakeFirst();
	if (!access) return portalNotFound();
	const tours = await db
		.selectFrom("portal_tours")
		.select(["id", "tour_plan_id", "plan_revision", "itinerary"])
		.where("deal_id", "=", deal)
		.distinctOn("tour_plan_id")
		.orderBy("tour_plan_id")
		.orderBy("plan_revision", "desc")
		.execute();
	const ids = tours.flatMap(({ id }) => (id ? [id] : []));
	const responses = ids.length
		? await db
				.selectFrom("portal_tour_responses")
				.select([
					"tour_revision_id",
					"author",
					"mine",
					"response",
					"note",
					"stop_notes",
				])
				.where("tour_revision_id", "in", ids)
				.orderBy("author")
				.orderBy("party_id")
				.execute()
		: [];
	const byRevision = new Map<string, typeof responses>();
	for (const response of responses) {
		if (!response.tour_revision_id) continue;
		const replies = byRevision.get(response.tour_revision_id) ?? [];
		replies.push(response);
		byRevision.set(response.tour_revision_id, replies);
	}
	const packets = await tourPackets(ctx, deal);
	const writable = session.kind === "client" && access.writable;
	return Response.json({
		viewer: await portalViewer(ctx),
		deal,
		writable,
		preview: session.kind === "preview",
		csrf: writable ? session.csrf : null,
		tours: tours.map((tour) => ({
			...tour,
			responses: (tour.id && byRevision.get(tour.id)) || [],
			presentation: (tour.id && packets.get(tour.id)) || null,
		})),
	});
}

async function tourPackets(ctx: PortalRouteContext, deal: string) {
	const releases = await ctx.db
		.selectFrom("portal_presentation_releases")
		.select(["release_id", "projection"])
		.where("deal_id", "=", deal)
		.where("kind", "=", "tour_revision")
		.execute();
	return new Map(
		releases.flatMap(({ release_id, projection }) => {
			const parsed = releaseProjectionSchema.parse(projection);
			if (parsed.kind !== "tour" || !release_id) return [];
			const { itineraryId, pdf } = parsed;
			return [
				[
					itineraryId,
					{
						...clientPresentation(projection, release_id, (crop) =>
							presentationMediaHref(ctx, crop, release_id),
						),
						packet_href: `${portalBase(ctx)}/deals/${deal}/tours/${itineraryId}/packet?pdf=${pdf}`,
					},
				],
			];
		}),
	);
}

const tourDate = z.object({ date: z.iso.date() });

export async function portalTourPacket({
	db,
	deal,
	id,
	url,
	env,
}: PortalRouteContext) {
	const pdf = url.searchParams.get("pdf");
	const bucket = env.DEAL_DOCUMENTS;
	if (!deal || !id || !pdf || !/^[0-9a-f]{64}$/.test(pdf) || !bucket)
		return portalNotFound();
	const bound = await db
		.selectFrom("portal_presentation_releases")
		.select("release_id")
		.where("deal_id", "=", deal)
		.where("kind", "=", "tour_revision")
		.where(sql<string>`projection ->> 'itineraryId'`, "=", id)
		.where(sql<string>`projection ->> 'pdf'`, "=", pdf)
		.executeTakeFirst();
	const tour = await db
		.selectFrom("portal_tours")
		.select("itinerary")
		.where("id", "=", id)
		.where("deal_id", "=", deal)
		.executeTakeFirst();
	if (!bound || !tour) return portalNotFound();
	const object = await bucket.get(packetObjectKey(deal, pdf));
	if (!object) return portalNotFound();
	const bytes = Buffer.from(await object.arrayBuffer());
	if (createHash("sha256").update(bytes).digest("hex") !== pdf)
		return portalNotFound();
	const date = tourDate.safeParse(tour.itinerary).data?.date ?? "";
	return new Response(bytes, {
		headers: {
			"Cache-Control": "private, no-store",
			"Content-Type": "application/pdf",
			"Content-Length": String(bytes.byteLength),
			"Content-Disposition": `attachment; filename="${packetFilename(date)}"`,
			"X-Content-Type-Options": "nosniff",
		},
	});
}

async function formatResponseInput(request: Request) {
	const form = await readForm(request);
	const input = responseInput.safeParse(
		form
			? {
					tour_revision_id: form.get("tour_revision_id"),
					response: form.get("response"),
					note: form.get("note"),
					stop_notes: Object.fromEntries(
						[...form]
							.filter(([key]) => key.startsWith("stop."))
							.map(([key, value]) => [key.slice(5), value]),
					),
				}
			: await request.json().catch(() => undefined),
	);
	return { form, input };
}

function staleTour(
	deal: string,
	current: { id: string | null; itinerary: unknown },
	browser: boolean,
) {
	const message = "Tour changed — please confirm again";
	if (!browser)
		return Response.json(
			{ error: "stale_revision", message, current },
			{ status: 409 },
		);
	const itinerary = stopTimes.safeParse(current.itinerary);
	const stops = itinerary.data?.stops.map(
		({ time, address }) =>
			html`<li>${time ?? "Time to be arranged"}${address ? ` · ${address}` : ""}</li>`,
	);
	return new Response(
		html`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${message}</title><link rel="stylesheet" href="/css/tokens.css"><link rel="stylesheet" href="/css/portal.css"><main class="portal-content"><h1>${message}</h1><ol>${stops}</ol><a class="portal-primary" href="/deals/${deal}/tours">See the updated tour</a></main></html>`.toString(),
		{
			status: 409,
			headers: { "Content-Type": "text/html; charset=utf-8" },
		},
	);
}

export async function portalTourResponse({
	db,
	deal,
	env,
	id,
	request,
	session,
}: PortalRouteContext) {
	if (!deal || !id) return portalNotFound();
	const { input, form } = await formatResponseInput(request);
	if (!input.success)
		return Response.json({ error: "invalid_request" }, { status: 400 });
	const { tour_revision_id, response, note, stop_notes } = input.data;
	const published = db.selectFrom("portal_tours").where("deal_id", "=", deal);
	const addressed = await published
		.select("tour_plan_id")
		.where(({ or, eb }) => or([eb("tour_plan_id", "=", id), eb("id", "=", id)]))
		.executeTakeFirst();
	if (!isUuid(addressed?.tour_plan_id)) return portalNotFound();

	const plan = addressed.tour_plan_id;
	await sql`select pg_advisory_xact_lock(hashtextextended(${`portal-tour:${plan}`}, 0))`.execute(
		db,
	);
	const current = await published
		.select(["id", "itinerary"])
		.where("tour_plan_id", "=", plan)
		.where(sql<boolean>`portal_can_write(${deal}::uuid)`)
		.orderBy("plan_revision", "desc")
		.executeTakeFirst();
	if (!current) return portalNotFound();
	if (current.id !== tour_revision_id)
		return staleTour(deal, current, Boolean(form));

	const itinerary = stopList.safeParse(current.itinerary);
	if (
		!itinerary.success ||
		Object.keys(stop_notes ?? {}).some(
			(key) => Number(key) > itinerary.data.stops.length,
		)
	)
		return Response.json({ error: "invalid_request" }, { status: 400 });
	const notes = Object.fromEntries(
		Object.entries(stop_notes ?? {}).filter(([, text]) => text),
	);
	const {
		rows: [saved],
	} = await sql<{
		response: string;
		activity_id: string | null;
		changed: boolean;
	}>`
		select response, activity_id, changed
		from portal_record_tour_response(
			${session.digest}, ${tour_revision_id}::uuid, ${response},
			${note || null}, ${JSON.stringify(notes)}::jsonb
		) limit 1
	`.execute(db);
	if (!saved) return portalNotFound();
	const reply = form
		? redirectPortal(`/deals/${deal}/tours`)
		: Response.json({ response: saved.response });
	return {
		response: reply,
		afterCommit: () =>
			saved.changed && saved.activity_id
				? announcePortalActivity(env, saved.activity_id, { phonePush: false })
				: Promise.resolve(),
	};
}
