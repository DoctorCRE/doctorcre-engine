import type { Context } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { Refusal, refuse } from "../../answer.ts";
import {
	lockWebsiteDeal,
	readWebsitePhoto,
	releaseWebsiteRevision,
} from "../../client-portal/websites.ts";
import { nextTransaction } from "../../next-connection.ts";
import type { DB } from "../../next-database.d.ts";
import type { PartnerSessionEnv } from "../../partner-session.ts";
import { isUuid } from "../../uuid.ts";

type ParityEnv = PartnerSessionEnv & {
	Bindings: {
		DATABASE_WRITER?: { connectionString: string };
		DEAL_DOCUMENTS?: R2Bucket;
	};
};

export function websiteParityDraft(tx: Transaction<DB>, deal: string) {
	return tx
		.selectFrom("portal_website_redirect as destination")
		.innerJoin("deal_client_website as w", (join) =>
			join
				.onRef("w.slug", "=", "destination.legacy_slug")
				.onRef("w.deal_id", "=", "destination.deal_id"),
		)
		.innerJoin("deal_client_website_revision as v", "v.slug", "w.slug")
		.select(["w.slug", "v.revision", "destination.id"])
		.where("w.deal_id", "=", deal)
		.where("v.published_at", "is", null)
		.where((eb) =>
			eb.not(
				eb.exists(
					eb
						.selectFrom("deal_client_website_revision as another")
						.select("another.revision")
						.whereRef("another.slug", "=", "w.slug")
						.where("another.published_at", "is", null)
						.whereRef("another.revision", "!=", "v.revision"),
				),
			),
		)
		.where("destination.disabled_at", "is", null)
		.where("destination.migrated_at", "is", null)
		.where("w.disabled_at", "is", null);
}

async function approveWebsiteParity(
	tx: Transaction<DB>,
	deal: string,
	revision: number,
	broker: string,
) {
	if (!(await lockWebsiteDeal(tx, deal))) return;
	const draft = await websiteParityDraft(tx, deal)
		.where("v.revision", "=", revision)
		.executeTakeFirst();
	if (!draft) {
		return tx
			.selectFrom("portal_website_redirect as destination")
			.innerJoin("portal_release as r", (join) =>
				join
					.onRef("r.deal_id", "=", "destination.deal_id")
					.onRef("r.website_slug", "=", "destination.legacy_slug"),
			)
			.select("destination.id")
			.where("destination.deal_id", "=", deal)
			.where("destination.parity_checked_at", "is not", null)
			.where("destination.migrated_at", "is not", null)
			.where("destination.disabled_at", "is", null)
			.where("r.kind", "=", "website_revision")
			.where("r.withdrawn_at", "is", null)
			.where("r.website_revision", "=", revision)
			.executeTakeFirst();
	}
	await releaseWebsiteRevision(tx, {
		deal,
		revision,
		slug: draft.slug,
		broker,
	});
	await tx
		.updateTable("portal_website_redirect")
		.set({
			parity_checked_at: sql<string>`statement_timestamp()`,
			migrated_at: sql<string>`statement_timestamp()`,
		})
		.where("id", "=", draft.id)
		.execute();
	return { id: draft.id };
}

export async function partnerWebsiteParity(c: Context<ParityEnv>) {
	const deal = c.req.param("deal");
	const version = c.req.param("revision") ?? "";
	const photoId = c.req.param("photo");
	const revision = Number(version);
	const notFound = () => refuse(c, new Refusal(404, "not_found"));
	if (
		!isUuid(deal) ||
		!/^[1-9][0-9]{0,9}$/.test(version) ||
		revision > 2_147_483_647 ||
		(photoId && !isUuid(photoId))
	)
		return notFound();
	const connection = c.env.DATABASE_WRITER?.connectionString;
	if (!connection) return refuse(c, new Refusal(503, "database_unavailable"));
	if (c.req.method === "POST") {
		const approved = z
			.strictObject({ decision: z.literal("matches") })
			.safeParse(await c.req.json().catch(() => undefined)).success;
		if (!approved) return c.json({ error: "invalid_arguments" }, 400);
		const result = await nextTransaction(connection, "save", (tx) =>
			approveWebsiteParity(
				tx,
				deal,
				revision,
				c.get("partnerSession").appUserId,
			),
		);
		return result ? c.json({ href: `/w/${result.id}` }) : notFound();
	}

	const draft = await nextTransaction(connection, "job", async (tx) => {
		const draft = await websiteParityDraft(tx, deal)
			.where("v.revision", "=", revision)
			.executeTakeFirst();
		if (!draft) return;
		const photos = tx
			.selectFrom("deal_client_website_photo_approval")
			.select(["property_id", "photo_url"])
			.where("slug", "=", draft.slug)
			.where("revision", "=", revision);
		if (photoId) {
			const photo = await photos
				.where("property_id", "=", photoId)
				.executeTakeFirst();
			return photo ? { photo: photo.photo_url } : undefined;
		}

		const [properties, approvedPhotos, reactions] = await Promise.all([
			tx
				.selectFrom("deal_client_website_property")
				.select(["property_id", "name", "address", "size_sf", "rate"])
				.where("slug", "=", draft.slug)
				.where("revision", "=", revision)
				.orderBy("position")
				.execute(),
			photos.execute(),
			tx
				.selectFrom("portal_property_reaction as r")
				.leftJoin("party as p", "p.id", "r.party_id")
				.select([
					"r.property_id",
					"r.reaction",
					"r.note",
					"r.tags",
					"r.legacy_provenance",
					"p.name as author",
				])
				.where("r.deal_id", "=", deal)
				.where("r.legacy_website_slug", "=", draft.slug)
				.where("r.legacy_website_revision", "=", revision)
				.orderBy("r.property_id")
				.orderBy("r.party_id")
				.execute(),
		]);
		const photoIds = new Set(
			approvedPhotos.map(({ property_id }) => property_id),
		);
		return {
			revision,
			legacy_slug: draft.slug,
			reactions,
			properties: properties.map((property) => ({
				...property,
				photo_href: photoIds.has(property.property_id)
					? `/api/engine/deals/${deal}/client-portal/websites/${revision}/photos/${property.property_id}`
					: null,
			})),
		};
	});
	if (!draft) return notFound();
	return "photo" in draft && draft.photo
		? readWebsitePhoto(c.env.DEAL_DOCUMENTS, draft.photo)
		: c.json(draft);
}
