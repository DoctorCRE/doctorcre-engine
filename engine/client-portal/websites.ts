import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { Refusal } from "../answer.ts";
import { isWebsiteSlug } from "../deals/client-website.ts";
import {
	clientPresentation,
	presentationCropKey,
	releaseAsset,
} from "../deals/presentation/client-projection.ts";
import type { DB } from "../next-database.d.ts";
import { SaveRefusal } from "../save.ts";
import { isUuid } from "../uuid.ts";
import { portalBase, portalViewer } from "./home.ts";
import type { PortalRouteContext } from "./router.ts";
import { portalNotFound, redirectPortal } from "./session.ts";
import { portalTransaction } from "./transaction.ts";

const releasedWebsite = ({
	db,
	deal,
}: Pick<PortalRouteContext, "db" | "deal">) =>
	db
		.selectFrom("portal_websites")
		.select(["release_id", "deal_id"])
		.where("deal_id", "=", deal ?? null)
		.executeTakeFirst();

export async function portalWebsite(ctx: PortalRouteContext) {
	const { db, deal, env } = ctx;
	const website = await releasedWebsite(ctx);
	if (!website) return portalNotFound();

	const [properties, viewer, presentation] = await Promise.all([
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
		portalViewer(ctx),
		db
			.selectFrom("portal_presentation_releases")
			.select("projection")
			.where("release_id", "=", website.release_id)
			.executeTakeFirst(),
	]);
	const release = website.release_id;
	const structured = Response.json({
		deal_id: deal,
		viewer,
		release_id: release,
		presentation:
			presentation && release
				? clientPresentation(presentation.projection, release, (crop) =>
						presentationMediaHref(ctx, crop, release),
					)
				: null,
		properties: properties.map(({ photo_url, ...property }) => ({
			...property,
			photo_href: photo_url
				? `${portalBase(ctx)}/deals/${deal}/website/photos/${property.property_id}?release=${website.release_id}`
				: null,
		})),
	});
	return async () =>
		(await objectExists(
			env.DEAL_DOCUMENTS,
			`website-bundles/${website.deal_id}/index.html`,
		))
			? redirectPortal(`${portalBase(ctx)}/deals/${deal}/website/`)
			: structured;
}

export const presentationMediaHref = (
	ctx: Pick<PortalRouteContext, "session" | "deal">,
	crop: string,
	release: string,
) => `${portalBase(ctx)}/deals/${ctx.deal}/media/${crop}?release=${release}`;

export async function portalPresentationMedia({
	db,
	deal,
	id,
	env,
	url,
}: Pick<PortalRouteContext, "db" | "deal" | "id" | "url"> & {
	env: { DEAL_DOCUMENTS?: PhotoBucket };
}) {
	const release = url.searchParams.get("release");
	if (!isUuid(release) || !deal) return portalNotFound();
	const row = await db
		.selectFrom("portal_presentation_releases")
		.select("projection")
		.where("deal_id", "=", deal)
		.where("release_id", "=", release)
		.executeTakeFirst();
	const asset = row && releaseAsset(row.projection, id);
	return asset
		? readWebsitePhoto(
				env.DEAL_DOCUMENTS,
				`/${presentationCropKey(deal, asset.sha256)}`,
			)
		: portalNotFound();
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
	head?(key: string): Promise<unknown>;
	get(key: string): Promise<Pick<R2ObjectBody, "body" | "httpMetadata"> | null>;
};

async function objectExists(bucket: PhotoBucket | undefined, key: string) {
	if (bucket?.head) return Boolean(await bucket.head(key));
	const object = await bucket?.get(key);
	await object?.body.cancel();
	return Boolean(object);
}

const bundleTypes = new Map([
	[".html", "text/html; charset=utf-8"],
	[".css", "text/css; charset=utf-8"],
	[".js", "text/javascript; charset=utf-8"],
	[".mjs", "text/javascript; charset=utf-8"],
	[".json", "application/json; charset=utf-8"],
	[".geojson", "application/geo+json; charset=utf-8"],
	[".png", "image/png"],
	[".jpg", "image/jpeg"],
	[".jpeg", "image/jpeg"],
	[".webp", "image/webp"],
	[".gif", "image/gif"],
	[".svg", "image/svg+xml"],
	[".ttf", "font/ttf"],
	[".woff2", "font/woff2"],
	[".pdf", "application/pdf"],
	[".ico", "image/x-icon"],
]);
const bundlePath =
	/^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;

/** The App shell reads and removes the marker, then leaves the response unwrapped. */
const bundleHeaders = { "X-DoctorCRE-Website-Bundle": "1" };

const bundleJson = (body: object, status = 200) =>
	Response.json(body, { status, headers: bundleHeaders });

export async function portalWebsiteFile(ctx: PortalRouteContext) {
	const { pathname } = ctx.url;
	const root = "/website/";
	const path =
		pathname.slice(pathname.indexOf(root) + root.length) || "index.html";
	const type = bundleTypes.get(path.slice(path.lastIndexOf(".")));
	if (!type || !bundlePath.test(path) || path.includes(".."))
		return portalNotFound();
	const website = await releasedWebsite(ctx);
	if (!website) return portalNotFound();
	return async () => {
		const object = await ctx.env.DEAL_DOCUMENTS?.get(
			`website-bundles/${website.deal_id}/${path}`,
		);
		return object
			? new Response(object.body, {
					headers: { ...bundleHeaders, "Content-Type": type },
				})
			: portalNotFound();
	};
}

export async function portalWebsiteStatus(ctx: PortalRouteContext) {
	return (await releasedWebsite(ctx))
		? bundleJson({ authenticated: true, csrf_token: ctx.session.csrf })
		: portalNotFound();
}

export async function portalWebsiteSelection(ctx: PortalRouteContext) {
	if (!(await releasedWebsite(ctx))) return portalNotFound();
	// Site templates differ on which of the two note fields they require.
	return bundleJson({
		version: 0,
		selected_ids: [],
		notes_by_property: {},
		property_notes: {},
		updated_at: null,
		csrf_token: ctx.session.csrf,
	});
}

export const previewSelectionRefused = () =>
	bundleJson({ error: "preview_read_only" }, 403);

export async function refuseWebsiteSelection(ctx: PortalRouteContext) {
	return (await releasedWebsite(ctx))
		? bundleJson(
				{
					error: "selection_read_only",
					message: "Use your portal Shortlist tab to share property feedback.",
				},
				403,
			)
		: portalNotFound();
}

export async function portalWebsiteSignOut(ctx: PortalRouteContext) {
	return (await releasedWebsite(ctx))
		? new Response(null, { status: 204, headers: bundleHeaders })
		: portalNotFound();
}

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
export const websitePhoto = z.strictObject({
	type: z.enum(websitePhotoTypes),
	content_base64: z.base64().min(4),
});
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
			photo: websitePhoto.optional(),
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

export async function nextWebsiteRevision(tx: Transaction<DB>, slug: string) {
	const { revision } = await tx
		.selectFrom("deal_client_website_revision")
		.select(({ fn }) => fn.max<number>("revision").as("revision"))
		.where("slug", "=", slug)
		.executeTakeFirstOrThrow();
	return (revision ?? 0) + 1;
}

type WebsitePhotos = ReadonlyMap<string, { key: string; sha256: string }>;

export async function recordWebsiteRevision(
	tx: Transaction<DB>,
	{
		slug,
		revision,
		properties,
		photos,
	}: {
		slug: string;
		revision: number;
		properties: WebsiteProperty[];
		photos: WebsitePhotos;
	},
) {
	if ((await nextWebsiteRevision(tx, slug)) !== revision)
		throw new SaveRefusal(new Refusal(409, "target_changed"));
	await tx
		.insertInto("deal_client_website_revision")
		.values({ slug, revision })
		.execute();
	await tx
		.insertInto("deal_client_website_property")
		.values(
			properties.map(
				({ property_id, name, address, size_sf, rate }, position) => ({
					property_id,
					name,
					address,
					size_sf,
					rate,
					slug,
					revision,
					position: position + 1,
				}),
			),
		)
		.execute();
	if (photos.size)
		await tx
			.insertInto("deal_client_website_photo_approval")
			.values(
				[...photos].map(([property_id, { key, sha256 }]) => ({
					slug,
					revision,
					property_id,
					photo_url: `/${key}`,
					approval_ref: sha256,
				})),
			)
			.execute();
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
	const revision = await nextWebsiteRevision(tx, slug);
	const photos = new Map<string, { key: string; sha256: string }>();
	for (const { property_id, photo } of properties) {
		if (!photo) continue;
		const sha256 = Buffer.from(
			await crypto.subtle.digest(
				"SHA-256",
				Buffer.from(photo.content_base64, "base64"),
			),
		).toString("hex");
		const key = `website-assets/${slug}/${revision}/${property_id}/${sha256}`;
		await storePhoto(key, photo);
		photos.set(property_id, { key, sha256 });
	}
	await recordWebsiteRevision(tx, { slug, revision, properties, photos });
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
	const { id } = await tx
		.insertInto("portal_release")
		.values({
			kind: "website_revision",
			deal_id: deal,
			website_slug: slug,
			website_revision: revision,
			released_by: broker,
		})
		.returning("id")
		.executeTakeFirstOrThrow();
	return id;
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
