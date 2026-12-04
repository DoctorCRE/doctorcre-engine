import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { Refusal } from "../answer.ts";
import { isWebsiteSlug } from "../deals/client-website.ts";
import type { DB } from "../next-database.d.ts";
import { SaveRefusal } from "../save.ts";
import { isUuid } from "../uuid.ts";
import type { PortalRouteContext } from "./router.ts";
import { portalNotFound, redirectPortal } from "./session.ts";
import { portalTransaction } from "./transaction.ts";

export async function portalWebsite({
	db,
	deal,
	env,
	session,
}: PortalRouteContext) {
	const website = await db
		.selectFrom("portal_websites")
		.select(["release_id", "published_at"])
		.where("deal_id", "=", deal ?? null)
		.executeTakeFirst();
	if (!website) return portalNotFound();

	const [properties, deals, identity] = await Promise.all([
		db
			.selectFrom("portal_website_properties")
			.select([
				"property_id",
				"name",
				"address",
				"size_sf",
				"rate",
				"photo_url",
			])
			.where("release_id", "=", website.release_id)
			.orderBy("position")
			.execute(),
		db
			.selectFrom("portal_deals")
			.select(["deal_id", "name"])
			.orderBy("name")
			.orderBy("deal_id")
			.execute(),
		db.selectFrom("portal_identity").select("name").executeTakeFirst(),
	]);
	return Response.json({
		deal_id: deal,
		deals,
		release_id: website.release_id,
		properties: properties.map(({ photo_url, ...property }) => ({
			...property,
			photo_href: photo_url
				? `${session.kind === "preview" ? "/preview" : ""}/deals/${deal}/website/photos/${property.property_id}?release=${website.release_id}`
				: null,
		})),
		preview:
			session.kind === "preview"
				? { contact: identity?.name, app_origin: env.PARTNER_APP_ORIGIN }
				: null,
	});
}

export async function portalWebsiteLink({
	db,
	id,
	session,
}: PortalRouteContext) {
	const destination = await db
		.selectFrom("portal_website_destinations")
		.select("deal_id")
		.where("id", "=", id ?? null)
		.executeTakeFirst();
	return destination?.deal_id
		? redirectPortal(
				`${session.kind === "preview" ? "/preview" : ""}/deals/${destination.deal_id}/website`,
			)
		: portalNotFound();
}

type PhotoBucket = {
	get(key: string): Promise<Pick<R2ObjectBody, "body" | "httpMetadata"> | null>;
};

export async function portalWebsitePhoto({
	db,
	deal,
	id,
	env,
	url,
}: Pick<PortalRouteContext, "db" | "deal" | "id" | "url"> & {
	env: { DEAL_DOCUMENTS?: PhotoBucket };
}) {
	const release = url.searchParams.get("release");
	if (!isUuid(release) || !env.DEAL_DOCUMENTS) return portalNotFound();
	const photo = await db
		.selectFrom("portal_website_properties")
		.select("photo_url")
		.where("deal_id", "=", deal ?? null)
		.where("release_id", "=", release)
		.where("property_id", "=", id ?? null)
		.executeTakeFirst();
	if (!photo?.photo_url) return portalNotFound();
	return readWebsitePhoto(env.DEAL_DOCUMENTS, photo.photo_url);
}

export async function readWebsitePhoto(
	bucket: PhotoBucket | undefined,
	path: string,
) {
	const object = await bucket?.get(path.slice(1));
	const type = object?.httpMetadata?.contentType;
	if (!object || !websitePhotoTypes.some((allowed) => allowed === type))
		return portalNotFound();
	return new Response(object.body, {
		headers: {
			"Content-Type": type ?? "",
			"X-Content-Type-Options": "nosniff",
			"Cache-Control": "private, no-store",
		},
	});
}

export async function websiteRedirect(connection: string, slug: string) {
	if (!isWebsiteSlug(slug)) return null;
	return portalTransaction(connection, "client", null, async (db) => {
		const {
			rows: [row],
		} = await sql<{ route: string; website_id: string | null }>`
			select route, website_id from portal_website_redirect(${slug})
		`.execute(db);
		if (!row) return null;
		return row.route === "redirect" && isUuid(row.website_id)
			? `/w/${row.website_id}`
			: "unavailable";
	});
}

export const websitePhotoTypes = [
	"image/jpeg",
	"image/png",
	"image/webp",
	"image/gif",
] as const;
const websiteText = z
	.string()
	.trim()
	.min(1)
	.max(2048)
	.refine((text) => text.isWellFormed() && !text.includes("\0"));
export const websiteProperties = z
	.array(
		z.strictObject({
			property_id: z.uuid().transform((id) => id.toLowerCase()),
			name: websiteText.nullable(),
			address: websiteText,
			size_sf: z.number().int().positive().max(2_147_483_647).nullable(),
			rate: websiteText.nullable(),
			photo: z
				.strictObject({
					type: z.enum(websitePhotoTypes),
					content_base64: z.base64().min(4),
				})
				.optional(),
		}),
	)
	.min(1)
	.refine(
		(properties) =>
			new Set(properties.map(({ property_id }) => property_id)).size ===
			properties.length,
	);

export type WebsiteProperty = z.infer<typeof websiteProperties>[number];

export async function lockWebsiteDeal(tx: Transaction<DB>, deal: string) {
	return tx
		.selectFrom("deal")
		.select("id")
		.where("id", "=", deal)
		.forUpdate()
		.executeTakeFirst();
}

export async function createWebsiteRevision(
	tx: Transaction<DB>,
	{
		slug,
		properties,
		storePhoto,
	}: {
		slug: string;
		properties: WebsiteProperty[];
		storePhoto: (
			path: string,
			photo: NonNullable<WebsiteProperty["photo"]>,
		) => Promise<void>;
	},
) {
	const previous = await tx
		.selectFrom("deal_client_website_revision")
		.select(({ fn }) => fn.max<number>("revision").as("revision"))
		.where("slug", "=", slug)
		.executeTakeFirstOrThrow();
	const revision = (previous.revision ?? 0) + 1;
	await tx
		.insertInto("deal_client_website_revision")
		.values({ slug, revision })
		.execute();
	await tx
		.insertInto("deal_client_website_property")
		.values(
			properties.map(({ photo: _photo, ...property }, position) => ({
				...property,
				slug,
				revision,
				position: position + 1,
			})),
		)
		.execute();
	for (const { property_id, photo } of properties) {
		if (!photo) continue;
		const hash = Buffer.from(
			await crypto.subtle.digest(
				"SHA-256",
				Buffer.from(photo.content_base64, "base64"),
			),
		).toString("hex");
		const photo_url = `/website-assets/${slug}/${revision}/${property_id}/${hash}`;
		await storePhoto(photo_url.slice(1), photo);
		await tx
			.insertInto("deal_client_website_photo_approval")
			.values({ slug, revision, property_id, photo_url, approval_ref: hash })
			.execute();
	}
	return revision;
}

export async function releaseWebsiteRevision(
	tx: Transaction<DB>,
	{
		deal,
		slug,
		revision,
		broker,
	}: {
		deal: string;
		slug: string;
		revision: number;
		broker: string;
	},
) {
	const published = await tx
		.updateTable("deal_client_website_revision")
		.set({ published_at: sql<string>`statement_timestamp()` })
		.where("slug", "=", slug)
		.where("revision", "=", revision)
		.where("published_at", "is", null)
		.returning("revision")
		.executeTakeFirst();
	if (!published) throw new SaveRefusal(new Refusal(409, "target_changed"));
	await tx
		.updateTable("portal_release")
		.set({ withdrawn_at: sql<string>`statement_timestamp()` })
		.where("deal_id", "=", deal)
		.where("kind", "=", "website_revision")
		.where("withdrawn_at", "is", null)
		.execute();
	await tx
		.insertInto("portal_release")
		.values({
			kind: "website_revision",
			deal_id: deal,
			website_slug: slug,
			website_revision: revision,
			released_by: broker,
		})
		.execute();
}

export async function registerPortalWebsite(
	tx: Transaction<DB>,
	deal: string,
	slug: string,
) {
	const client = await tx
		.selectFrom("deal_party")
		.select("party_id")
		.where("deal_id", "=", deal)
		.where("role", "=", "client")
		.orderBy("party_id")
		.executeTakeFirst();
	if (!client) throw new SaveRefusal(new Refusal(404, "portal_deal_not_found"));
	await tx
		.insertInto("deal_client_website")
		.values({
			slug,
			deal_id: deal,
			client_party_id: client.party_id,
			password_hash: disabledWebsiteHash,
			disabled_at: sql<string>`statement_timestamp()`,
			changed_at: sql<string>`statement_timestamp()`,
		})
		.onConflict((conflict) => conflict.column("slug").doNothing())
		.execute();
	const registration = await tx
		.selectFrom("deal_client_website")
		.select(["deal_id", "client_party_id"])
		.where("slug", "=", slug)
		.executeTakeFirstOrThrow();
	if (
		registration.deal_id !== deal ||
		registration.client_party_id !== client.party_id
	)
		throw new SaveRefusal(new Refusal(409, "portal_slug_taken"));
}

// Bcrypt's final checksum character has two padding bits. "B" is never emitted.
export const disabledWebsiteHash = `$2b$12$${".".repeat(52)}B`;
