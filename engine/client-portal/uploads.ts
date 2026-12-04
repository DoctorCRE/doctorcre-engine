import { createHash } from "node:crypto";
import { sql } from "kysely";
import { publishLiveNotices } from "../live/publish.ts";
import type { LiveChannelBinding } from "../live/session.ts";
import { nextTransaction } from "../next-connection.ts";
import { admitPhonePush } from "../phone-push/outbox.ts";
import { phonePushConfig } from "../phone-push/web-push.ts";
import { isUuid } from "../uuid.ts";
import {
	checkFile,
	FILE_LIMIT,
	FILE_TYPE_MESSAGE,
	isFileType,
	matchesFileName,
} from "./file-check.ts";
import type { PortalRouteContext } from "./router.ts";
import { portalNotFound } from "./session.ts";

class FileTooLarge extends Error {}
class FileIncomplete extends Error {}

const tooLarge = () =>
	Response.json({ error: "file_too_large" }, { status: 413 });
const typeRefused = () =>
	Response.json(
		{ error: "file_type_refused", message: FILE_TYPE_MESSAGE },
		{ status: 415 },
	);

const PART_SIZE = 5 * 1024 * 1024;

async function quarantine(
	bucket: R2Bucket,
	key: string,
	body: ReadableStream<Uint8Array>,
	mime: string,
	declared: number | null,
) {
	const upload = await bucket.createMultipartUpload(key, {
		httpMetadata: { contentType: mime },
	});
	const reader = body.getReader();
	const parts: R2UploadedPart[] = [];
	const buffer = new Uint8Array(PART_SIZE);
	let bytes = 0;
	let filled = 0;
	try {
		for (;;) {
			const chunk = await reader.read();
			if (chunk.done) break;
			bytes += chunk.value.byteLength;
			if (bytes > FILE_LIMIT) throw new FileTooLarge();
			for (let offset = 0; offset < chunk.value.byteLength; ) {
				const length = Math.min(
					PART_SIZE - filled,
					chunk.value.byteLength - offset,
				);
				buffer.set(chunk.value.subarray(offset, offset + length), filled);
				filled += length;
				offset += length;
				if (filled === PART_SIZE) {
					parts.push(await upload.uploadPart(parts.length + 1, buffer));
					filled = 0;
				}
			}
		}
		if (!bytes || (declared !== null && bytes !== declared))
			throw new FileIncomplete();
		if (filled)
			parts.push(
				await upload.uploadPart(parts.length + 1, buffer.subarray(0, filled)),
			);
		await upload.complete(parts);
	} catch (error) {
		await Promise.allSettled([reader.cancel(), upload.abort()]);
		throw error;
	} finally {
		reader.releaseLock();
	}
}

type UploadNotice = {
	upload_id: string;
	activity_id: string;
	deal_id: string;
	owner_user_id: string;
	created: boolean;
};
type ScanVerdict = (file: {
	key: string;
	mime: string;
	sha256: string;
}) => Promise<"clean" | "checking" | "refused">;

async function notifyUpload(
	env: PortalRouteContext["env"] & { LIVE_CHANNEL?: LiveChannelBinding },
	upload: UploadNotice,
) {
	const now = new Date();
	const writer = env.DATABASE_WRITER?.connectionString;
	const live = publishLiveNotices(env, [
		{
			topic: "activity",
			id: upload.activity_id,
			version: null,
			audience: { kind: "tabs" },
		},
		{
			topic: "home_update",
			id: upload.deal_id,
			version: null,
			audience: { kind: "user_tabs", userId: upload.owner_user_id },
		},
	]);
	const push = async () => {
		const target = await phonePushConfig(env);
		if (!writer || !target) return;
		await nextTransaction(writer, "save", (db) =>
			admitPhonePush(
				db,
				{ id: upload.upload_id, userId: upload.owner_user_id, targetRef: null },
				target.origin,
				target.keyVersion,
				now,
			),
		);
		await publishLiveNotices(env, [], undefined, now.getTime());
	};
	await Promise.all([live, push()]);
}

const invalid = () =>
	Response.json({ error: "invalid_request" }, { status: 400 });

export async function portalUpload(
	ctx: PortalRouteContext,
	scan_verdict?: ScanVerdict,
) {
	const { db, env, request, url, id, deal, session } = ctx;
	if (!id || !deal || session.kind !== "client") return portalNotFound();
	const attempt = url.searchParams.get("attempt");
	const extension = url.searchParams.get("extension");
	if (!isUuid(attempt)) return invalid();
	const header = request.headers.get("content-length");
	if (header !== null && !/^\d+$/.test(header)) return invalid();
	const declared = header === null ? null : Number(header);
	if (declared !== null && declared > FILE_LIMIT) return tooLarge();

	const target = await db
		.selectFrom("portal_requests")
		.select(["state", "accepted_types"])
		.where("id", "=", id)
		.where("deal_id", "=", deal)
		.where(sql<boolean>`portal_can_write(${deal}::uuid)`)
		.executeTakeFirst();
	if (!target) return portalNotFound();
	const mime = request.headers.get("content-type")?.toLowerCase();
	if (
		!isFileType(mime) ||
		!extension ||
		!matchesFileName(`upload.${extension}`, mime) ||
		!target.accepted_types?.includes(mime)
	)
		return typeRefused();
	const bucket = env.DEAL_DOCUMENTS;
	if (!bucket)
		return Response.json({ error: "portal_unavailable" }, { status: 503 });

	const hex = createHash("sha256")
		.update(`${id.toLowerCase()}/${attempt.toLowerCase()}`)
		.digest("hex");
	const key = `portal-quarantine/${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
	await sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`.execute(
		db,
	);
	const prior = await db
		.selectFrom("portal_files")
		.innerJoin("portal_uploads", "portal_uploads.id", "portal_files.id")
		.select(["portal_files.id", "portal_uploads.state"])
		.where("portal_files.r2_key", "=", key)
		.where("portal_uploads.request_id", "=", id)
		.executeTakeFirst();
	if (prior) return Response.json({ upload_id: prior.id, state: prior.state });
	if (target.state !== "requested") return portalNotFound();

	let keep = false;
	try {
		if (request.body)
			await quarantine(bucket, key, request.body, mime, declared);
		const object = await bucket.get(key);
		if (!object) return typeRefused();
		if (object.size > FILE_LIMIT) return tooLarge();
		if (object.httpMetadata?.contentType !== mime) return typeRefused();
		const bytes = Buffer.from(await object.arrayBuffer());
		if (bytes.length !== object.size || !checkFile(bytes, mime))
			return typeRefused();
		const sha256 = createHash("sha256").update(bytes).digest("hex");
		const verdict = scan_verdict
			? await scan_verdict({ key, mime, sha256 }).catch(() => "checking")
			: "clean";
		if (verdict === "refused") return typeRefused();
		if (verdict === "checking") {
			const visible = await db
				.selectFrom("portal_requests")
				.select("id")
				.where("id", "=", id)
				.where("state", "=", "requested")
				.where(sql<boolean>`portal_can_write(${deal}::uuid)`)
				.executeTakeFirst();
			if (!visible) return portalNotFound();
			keep = true;
			return Response.json(
				{ state: "checking", message: "Uploaded — checking file" },
				{ status: 202 },
			);
		}

		const {
			rows: [saved],
		} = await sql<UploadNotice>`
			select * from portal_record_upload(${session.digest}, ${id}::uuid, ${attempt}::uuid,
				${key}, ${bytes.length}, ${sha256}, ${mime})
		`.execute(db);
		if (!saved) return portalNotFound();
		keep = true;
		const response = Response.json(
			{ upload_id: saved.upload_id, state: "in_review" },
			{ status: saved.created ? 201 : 200 },
		);
		return saved.created
			? { response, afterCommit: () => notifyUpload(env, saved) }
			: response;
	} catch (error) {
		if (error instanceof FileTooLarge) return tooLarge();
		if (error instanceof FileIncomplete) return typeRefused();
		throw error;
	} finally {
		if (!keep) await bucket.delete(key);
	}
}
