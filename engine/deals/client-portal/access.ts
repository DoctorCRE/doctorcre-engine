import type { Context } from "hono";
import { sql, type Transaction } from "kysely";
import { randomToken, tokenDigest } from "../../client-portal/session.ts";
import { nextTransaction } from "../../next-connection.ts";
import type { DB } from "../../next-database.d.ts";
import type { PartnerSessionEnv } from "../../partner-session.ts";
import { isUuid } from "../../uuid.ts";

export type PartnerPortalEnv = PartnerSessionEnv & {
	Bindings: {
		DATABASE_WRITER?: { connectionString: string };
		CLIENT_PORTAL_ORIGIN?: string;
	};
};
export type PartnerPortalContext = Context<PartnerPortalEnv>;

export const notFound = (c: PartnerPortalContext) =>
	c.json({ error: "not_found" }, 404);
export const unavailable = (c: PartnerPortalContext) =>
	c.json({ error: "portal_unavailable" }, 503);

/** The deal and writer for a partner portal request, or nothing when either is missing. */
export function partnerPortalRequest(c: PartnerPortalContext) {
	const deal = c.req.param("deal");
	const connection = c.env.DATABASE_WRITER?.connectionString;
	const origin = c.env.CLIENT_PORTAL_ORIGIN;
	if (!isUuid(deal) || !connection || !origin) return;
	return { deal, connection, origin, user: c.get("partnerSession").appUserId };
}

export async function readJson(c: PartnerPortalContext) {
	const body: unknown = await c.req.json().catch(() => undefined);
	return body && typeof body === "object" && !Array.isArray(body)
		? new Map(Object.entries(body))
		: new Map<string, unknown>();
}

/** Matches the portal_websites view, which shows rows only to a portal session. */
const publishedWebsite = (db: Transaction<DB>, deal: string) =>
	db
		.selectFrom("portal_release as r")
		.innerJoin("deal_client_website as w", (join) =>
			join
				.onRef("w.slug", "=", "r.website_slug")
				.onRef("w.deal_id", "=", "r.deal_id"),
		)
		.innerJoin("deal_client_website_revision as v", (join) =>
			join
				.onRef("v.slug", "=", "w.slug")
				.onRef("v.revision", "=", "r.website_revision"),
		)
		.select("r.id")
		.where("r.deal_id", "=", deal)
		.where("r.kind", "=", "website_revision")
		.where("r.withdrawn_at", "is", null)
		.where("v.published_at", "is not", null)
		.executeTakeFirst();

/**
 * PV-1. Mints a 60-second one-use grant for viewing an enrolled contact's portal. A website request may leave the
 * contact out: it opens as the deal's client, or its earliest enrolled contact.
 */
export async function partnerPortalAccess(c: PartnerPortalContext) {
	const portal = partnerPortalRequest(c);
	if (!portal) return unavailable(c);
	const body = await readJson(c);
	const section = body.get("section");
	const website = section === "website";
	const requested = body.get("party");
	const party = isUuid(requested) ? requested : undefined;
	if (section !== undefined && !website) return notFound(c);
	if (!party && !(website && requested === undefined)) return notFound(c);
	const grant = randomToken(32);
	const digest = await tokenDigest(grant);
	const refusal = await nextTransaction(
		portal.connection,
		"save",
		async (db) => {
			if (website && !(await publishedWebsite(db, portal.deal)))
				return "not_found";
			const { numInsertedOrUpdatedRows } = await db
				.insertInto("portal_preview_grant")
				.columns([
					"digest",
					"partner_user_id",
					"partner_session_ref",
					"party_id",
					"deal_id",
				])
				.expression(
					db
						.selectFrom("portal_enrollment as e")
						.innerJoin("portal_contact as p", "p.party_id", "e.party_id")
						.select([
							sql`${digest}::text`.as("digest"),
							sql`${portal.user}::uuid`.as("partner_user_id"),
							sql`${c.get("partnerSession").id}::text`.as(
								"partner_session_ref",
							),
							"e.party_id",
							"e.deal_id",
						])
						.where("e.deal_id", "=", portal.deal)
						.$if(party !== undefined, (query) =>
							query.where("e.party_id", "=", party ?? null),
						)
						.where("e.revoked_at", "is", null)
						.where("p.revoked_at", "is", null)
						.orderBy(sql`e.deal_party_role = 'client'`, "desc")
						.orderBy("e.enrolled_at")
						.orderBy("e.party_id")
						.limit(1),
				)
				.executeTakeFirst();
			if (Number(numInsertedOrUpdatedRows) === 1) return;
			return party ? "not_found" : "no_portal_contact";
		},
	);
	if (refusal === "not_found") return notFound(c);
	if (refusal) return c.json({ error: refusal }, 409);
	c.header("Cache-Control", "private, no-store");
	return c.json({
		grant,
		exchange: `${portal.origin}/preview/exchange`,
		...(website && { section }),
	});
}
