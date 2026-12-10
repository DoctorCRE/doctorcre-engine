import { sql } from "kysely";
import { hasThumbnail } from "../../shared/deals.ts";
import { portalBase, portalViewer } from "./home.ts";
import type { PortalRouteContext } from "./router.ts";
import { portalNotFound } from "./session.ts";

export async function portalDocuments(ctx: PortalRouteContext) {
	const { db, deal, session } = ctx;
	if (!deal) return portalNotFound();
	const access = await db
		.selectFrom("portal_deals")
		.select("deal_id")
		.where("deal_id", "=", deal)
		.select(sql<boolean>`portal_can_write(${deal}::uuid)`.as("writable"))
		.executeTakeFirst();
	if (!access) return portalNotFound();

	const requests = await db
		.selectFrom("portal_requests")
		.selectAll()
		.where("deal_id", "=", deal)
		.orderBy("due_on", "asc")
		.orderBy("id")
		.execute();
	const uploads = await db
		.selectFrom("portal_uploads")
		.select(["id", "request_id", "state"])
		.where("deal_id", "=", deal)
		.distinctOn("request_id")
		.orderBy("request_id")
		.orderBy("created_at", "desc")
		.orderBy("id", "desc")
		.execute();
	const documents = await db
		.selectFrom("portal_documents")
		.selectAll()
		.where("deal_id", "=", deal)
		.orderBy("version_at", "desc")
		.orderBy("release_id")
		.execute();
	const latest = new Map(uploads.map((upload) => [upload.request_id, upload]));
	return Response.json({
		viewer: await portalViewer(ctx),
		deal,
		preview: session.kind === "preview",
		writable: session.kind === "client" && access.writable,
		csrf: session.kind === "client" && access.writable ? session.csrf : null,
		requests: requests.map((request) => ({
			...request,
			upload: latest.get(request.id) ?? null,
		})),
		documents: documents.map((document) => ({
			...document,
			thumbnail_url:
				document.release_id && hasThumbnail(document.content_type)
					? `${portalBase(ctx)}/files/${encodeURIComponent(document.release_id)}`
					: null,
		})),
	});
}

function attachmentDisposition(label: string) {
	const name =
		Array.from(label.toWellFormed().replace(/[\p{Cc}\p{Cf}<>:"/\\|?*]/gu, "_"))
			.slice(0, 180)
			.join("")
			.trim()
			.replace(/^\.+/, "") || "download";
	const fallback = name.replace(/[^\x20-\x7e]/gu, "_");
	const utf8 = encodeURIComponent(name).replace(
		/['()*]/g,
		(character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
	);
	return `attachment; filename="${fallback}"; filename*=UTF-8''${utf8}`;
}

function parseRange(value: string, size: number) {
	const match = /^bytes=(\d*)-(\d*)$/i.exec(value);
	if (!match || (!match[1] && !match[2]) || size === 0) return;
	const start = match[1]
		? Number(match[1])
		: Math.max(0, size - Number(match[2]));
	const end =
		match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
	if (start >= size || end < start) return;
	return { offset: start, length: end - start + 1 };
}

function downloadHeaders() {
	return new Headers({
		"Cache-Control": "private, no-store",
		"X-Content-Type-Options": "nosniff",
		"Accept-Ranges": "bytes",
	});
}

function setAttachment(headers: Headers, label: string) {
	headers.set("Content-Disposition", attachmentDisposition(label));
	// A shared file can only be rendered as active content after it is opened outside the portal.
	headers.set("Content-Security-Policy", "sandbox; default-src 'none'");
}

function snapshotAttachment(request: Request, label: string, content: string) {
	const headers = downloadHeaders();
	const data = new TextEncoder().encode(content);
	const requested = request.headers.get("range");
	const range = requested ? parseRange(requested, data.length) : undefined;
	if (requested && !range) {
		headers.set("Content-Range", `bytes */${data.length}`);
		return new Response(null, { status: 416, headers });
	}
	setAttachment(headers, label);
	headers.set("Content-Type", "text/plain; charset=utf-8");
	headers.set("Content-Length", String(range?.length ?? data.length));
	if (range)
		headers.set(
			"Content-Range",
			`bytes ${range.offset}-${range.offset + range.length - 1}/${data.length}`,
		);
	const body = range
		? data.subarray(range.offset, range.offset + range.length)
		: data;
	return new Response(request.method === "HEAD" ? null : body, {
		status: range ? 206 : 200,
		headers,
	});
}

type PortalObjectMetadata = {
	label: string;
	mime: string | null;
	photo?: true;
};

export type PortalObject = PortalObjectMetadata & {
	bucket: Pick<R2Bucket, "get" | "head">;
	key: string;
};

export async function streamPortalObject(
	request: Request,
	bucket: PortalObject["bucket"],
	key: string,
	file: PortalObjectMetadata,
) {
	const headers = downloadHeaders();
	const rangeHeader = request.headers.get("range");
	const metadata =
		rangeHeader || request.method === "HEAD"
			? await bucket.head(key)
			: undefined;
	if (metadata === null) return portalNotFound();
	const range =
		rangeHeader && metadata
			? parseRange(rangeHeader, metadata.size)
			: undefined;
	if (rangeHeader && !range && metadata) {
		headers.set("Content-Range", `bytes */${metadata.size}`);
		return new Response(null, { status: 416, headers });
	}
	const data =
		request.method === "HEAD"
			? null
			: await bucket.get(key, range ? { range } : undefined);
	const object = request.method === "HEAD" ? metadata : data;
	if (!object) return portalNotFound();
	const mime =
		file.mime ??
		object.httpMetadata?.contentType?.split(";")[0] ??
		"application/octet-stream";
	if (file.photo) {
		if (!["image/jpeg", "image/png", "image/webp", "image/avif"].includes(mime))
			return portalNotFound();
	} else {
		setAttachment(headers, file.label);
	}
	headers.set("Content-Type", mime);
	headers.set("Content-Length", String(range?.length ?? object.size));
	if (range)
		headers.set(
			"Content-Range",
			`bytes ${range.offset}-${range.offset + range.length - 1}/${object.size}`,
		);
	const body = data?.body ?? null;
	return new Response(body, { status: range ? 206 : 200, headers });
}

export async function portalFile({
	db,
	id,
	env,
	request,
	url,
}: PortalRouteContext): Promise<Response | PortalObject> {
	if (!id) return portalNotFound();
	if (url.searchParams.get("photo") === "1") {
		const photo = await db
			.selectFrom("portal_properties")
			.select("photo_object_key")
			.where("release_id", "=", id)
			.executeTakeFirst();
		return photo?.photo_object_key &&
			!photo.photo_object_key.startsWith("portal-quarantine/") &&
			env.DEAL_DOCUMENTS
			? {
					bucket: env.DEAL_DOCUMENTS,
					key: photo.photo_object_key,
					label: "Property photo",
					mime: null,
					photo: true,
				}
			: portalNotFound();
	}
	const file = await db
		.selectFrom("portal_files")
		.select(["label", "r2_key", "r2_bucket", "content_type", "snapshot_text"])
		.where("id", "=", id)
		.executeTakeFirst();
	if (!file?.label) return portalNotFound();
	if (file.snapshot_text !== null)
		return snapshotAttachment(request, file.label, file.snapshot_text);
	if (!file.r2_key) return portalNotFound();
	const bucket =
		file.r2_bucket === "deal_documents"
			? env.DEAL_DOCUMENTS
			: file.r2_bucket === "post_media" &&
					"POST_MEDIA" in env &&
					isBucket(env.POST_MEDIA)
				? env.POST_MEDIA
				: undefined;
	return bucket
		? { bucket, key: file.r2_key, label: file.label, mime: file.content_type }
		: portalNotFound();
}

function isBucket(value: unknown): value is Pick<R2Bucket, "get" | "head"> {
	return (
		typeof value === "object" &&
		value !== null &&
		"get" in value &&
		typeof value.get === "function" &&
		"head" in value &&
		typeof value.head === "function"
	);
}
