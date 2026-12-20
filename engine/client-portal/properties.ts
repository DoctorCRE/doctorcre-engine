import { sql } from "kysely";
import { z } from "zod";
import { portalViewer } from "./home.ts";
import { announcePortalActivity } from "./notices.ts";
import type { PortalRouteContext } from "./router.ts";
import { portalNotFound, readForm, redirectPortal } from "./session.ts";

const reactionInput = z.object({
	reaction: z.enum(["love", "maybe", "pass"]),
	note: z.string().trim().nullish(),
	tags: z.array(z.string().trim().min(1)).optional(),
});

export async function portalProperties(ctx: PortalRouteContext) {
	const { db, deal, session } = ctx;
	if (!deal) return portalNotFound();
	const access = await db
		.selectFrom("portal_deals")
		.select("deal_id")
		.where("deal_id", "=", deal)
		.select(sql<boolean>`portal_can_write(${deal}::uuid)`.as("writable"))
		.executeTakeFirst();
	if (!access) return portalNotFound();

	const properties = await db
		.selectFrom("portal_properties")
		.select([
			"release_id",
			"property_id",
			"name",
			"address",
			"suite_label",
			"cost_as_of_on",
			"build_out_contribution",
			"parking_summary",
			"space_notes",
		])
		.select([
			sql<
				string | null
			>`round((base_rent_psf_year + estimated_opex_psf_year) * rentable_sq_ft / 12)::text`.as(
				"estimated_monthly_cost",
			),
			sql<boolean>`photo_object_key is not null`.as("has_photo"),
		])
		.where("deal_id", "=", deal)
		.orderBy("name")
		.orderBy("address")
		.orderBy("property_id")
		.execute();
	const reactions = await db
		.selectFrom("portal_reactions")
		.select(["property_id", "author", "mine", "reaction", "note", "tags"])
		.where("deal_id", "=", deal)
		.orderBy("author")
		.orderBy("party_id")
		.execute();
	const writable = session.kind === "client" && access.writable;
	return Response.json({
		viewer: await portalViewer(ctx),
		deal,
		writable,
		preview: session.kind === "preview",
		csrf: writable ? session.csrf : null,
		properties: properties.map((property) => ({
			...property,
			reactions: reactions.filter(
				(reaction) => reaction.property_id === property.property_id,
			),
		})),
	});
}

export async function portalReaction({
	db,
	deal,
	env,
	id,
	request,
	session,
}: PortalRouteContext) {
	if (!deal || !id) return portalNotFound();
	const form = await readForm(request);
	const rawTags = form?.get("tags");
	const input = reactionInput.safeParse(
		form
			? {
					reaction: form.get("reaction"),
					note: form.get("note"),
					tags:
						typeof rawTags === "string"
							? rawTags
									.split(",")
									.map((tag) => tag.trim())
									.filter(Boolean)
							: undefined,
				}
			: await request.json().catch(() => undefined),
	);
	if (!input.success)
		return Response.json({ error: "invalid_request" }, { status: 400 });
	const { reaction, note, tags } = input.data;
	const {
		rows: [saved],
	} = await sql<{
		reaction: string;
		activity_id: string | null;
		changed: boolean;
	}>`
		select reaction, activity_id, changed
		from portal_record_reaction(
			${session.digest}, ${deal}::uuid, ${id}::uuid, ${reaction},
			${note ?? null}, ${note !== undefined},
			${tags ?? null}::text[], ${tags !== undefined}
		) limit 1
	`.execute(db);
	if (!saved) return portalNotFound();
	const response = form
		? redirectPortal(`/deals/${deal}/properties`)
		: Response.json({ reaction: saved.reaction });
	return {
		response,
		afterCommit: () =>
			saved.changed && saved.activity_id
				? announcePortalActivity(env, saved.activity_id, { phonePush: false })
				: Promise.resolve(),
	};
}
