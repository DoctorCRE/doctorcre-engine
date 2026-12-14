import { createHash, randomUUID } from "node:crypto";
import { sql } from "kysely";
import { isUuid } from "../uuid.ts";
import {
	checkFile,
	FILE_LIMIT,
	FILE_TYPE_MESSAGE,
	type FileType,
	isFileType,
	matchesFileName,
} from "./file-check.ts";
import { announcePortalActivity } from "./notices.ts";
import type { PortalRouteContext } from "./router.ts";
import {
	type PortalDatabaseTransaction,
	portalNotFound,
	touchSession,
} from "./session.ts";
import { portalTransaction } from "./transaction.ts";

class FileTooLarge extends Error {}
class FileIncomplete extends Error {}
class ReturnedFileUnchecked extends Error {}

const tooLarge = () =>
	Response.json({ error: "file_too_large" }, { status: 413 });
const typeRefused = () =>
	Response.json(
		{ error: "file_type_refused", message: FILE_TYPE_MESSAGE },
		{ status: 415 },
	);

const alreadyReturned = () =>
	Response.json(
		{
			error: "file_already_returned",
			message:
				"This file was already returned for changes. Upload an updated file.",
		},
		{ status: 409 },
	);

const digest = (bytes: Buffer) =>
	createHash("sha256").update(bytes).digest("hex");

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
	created: boolean;
};
type ScanVerdict = (file: {
	key: string;
	mime: string;
	sha256: string;
}) => Promise<"clean" | "checking" | "refused">;

const invalid = () =>
	Response.json({ error: "invalid_request" }, { status: 400 });

function requestUploads(db: PortalDatabaseTransaction, id: string) {
	return db
		.selectFrom("portal_files")
		.innerJoin("portal_uploads", "portal_uploads.id", "portal_files.id")
		.select([
			"portal_files.id",
			"portal_files.r2_key",
			"portal_uploads.state",
			"portal_uploads.bytes",
		])
		.where("portal_uploads.request_id", "=", id)
		.execute();
}
type RequestUpload = Awaited<ReturnType<typeof requestUploads>>[number];

/** Reads each returned file of the same size from R2, outside any transaction; one it cannot read fails closed. */
async function wasReturned(
	bucket: R2Bucket,
	returned: RequestUpload[],
	{ bytes, sha256 }: { bytes: Buffer; sha256: string },
) {
	for (const upload of returned) {
		if (upload.bytes !== bytes.length) continue;
		const stored = upload.r2_key
			? await bucket
					.get(upload.r2_key)
					.then((object) => object?.arrayBuffer())
					.catch((cause) => {
						throw new ReturnedFileUnchecked("Returned file unreadable", {
							cause,
						});
					})
			: undefined;
		if (!stored) throw new ReturnedFileUnchecked();
		if (digest(Buffer.from(stored)) === sha256) return true;
	}
	return false;
}

/** Under the request lock: a file returned of the same size since the R2 comparison was never compared. */
async function returnedSinceCompared(
	db: PortalDatabaseTransaction,
	id: string,
	compared: RequestUpload[],
	bytes: number,
) {
	const checked = new Set(compared.map((upload) => upload.id));
	return (await requestUploads(db, id)).some(
		(upload) =>
			upload.state === "needs_reupload" &&
			upload.bytes === bytes &&
			!checked.has(upload.id),
	);
}

async function hasIdentity(db: PortalDatabaseTransaction) {
	const identity = await db
		.selectFrom("portal_identity")
		.select("party_id")
		.executeTakeFirst();
	return Boolean(identity?.party_id);
}

function writableRequest(
	db: PortalDatabaseTransaction,
	deal: string,
	id: string,
) {
	return db
		.selectFrom("portal_requests")
		.where("id", "=", id)
		.where("deal_id", "=", deal)
		.where(sql<boolean>`portal_can_write(${deal}::uuid)`);
}

async function inspectUpload(
	bucket: R2Bucket,
	key: string,
	mime: FileType,
	scan_verdict?: ScanVerdict,
) {
	const object = await bucket.get(key);
	if (!object) throw new FileIncomplete();
	if (object.size > FILE_LIMIT) throw new FileTooLarge();
	if (object.httpMetadata?.contentType !== mime) throw new FileIncomplete();
	const bytes = Buffer.from(await object.arrayBuffer());
	if (bytes.length !== object.size || !checkFile(bytes, mime))
		throw new FileIncomplete();
	const sha256 = digest(bytes);
	const verdict = scan_verdict
		? await scan_verdict({ key, mime, sha256 }).catch(() => "checking" as const)
		: "clean";
	return { bytes, sha256, verdict };
}

type UploadContext = Omit<PortalRouteContext, "db" | "party">;

export async function portalUpload(
	{ env, request, url, id, deal, session, waitUntil }: UploadContext,
	ended: () => Response,
	scan_verdict?: ScanVerdict,
) {
	if (!isUuid(id) || !isUuid(deal) || session.kind !== "client")
		return portalNotFound();
	const attempt = url.searchParams.get("attempt");
	const extension = url.searchParams.get("extension");
	if (!isUuid(attempt)) return invalid();
	const header = request.headers.get("content-length");
	if (header !== null && !/^\d+$/.test(header)) return invalid();
	const declared = header === null ? null : Number(header);
	if (declared !== null && declared > FILE_LIMIT) return tooLarge();
	const mime = request.headers.get("content-type")?.toLowerCase();
	if (
		!isFileType(mime) ||
		!extension ||
		!matchesFileName(`upload.${extension}`, mime)
	)
		return typeRefused();
	const bucket = env.DEAL_DOCUMENTS;
	if (!bucket)
		return Response.json({ error: "portal_unavailable" }, { status: 503 });

	const hex = createHash("sha256")
		.update(`${id.toLowerCase()}/${attempt.toLowerCase()}`)
		.digest("hex");
	const key = `portal-quarantine/${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
	const connection = env.CLIENT_PORTAL_DATABASE.connectionString;
	const preflight = await portalTransaction(
		connection,
		"client",
		session.digest,
		async (db) => {
			if (!(await touchSession(db, session)) || !(await hasIdentity(db)))
				return ended();
			const target = await writableRequest(db, deal, id)
				.select(["state", "accepted_types"])
				.executeTakeFirst();
			if (!target) return portalNotFound();
			if (!target.accepted_types?.includes(mime)) return typeRefused();
			const uploads = await requestUploads(db, id);
			const prior = uploads.find(({ r2_key }) => r2_key === key);
			if (prior)
				return Response.json({ upload_id: prior.id, state: prior.state });
			if (target.state !== "requested") return portalNotFound();
			return uploads.filter(({ state }) => state === "needs_reupload");
		},
	);
	if (preflight instanceof Response) return preflight;

	const body = request.body;
	const stageKey = body ? `portal-quarantine/${randomUUID()}` : null;
	let placed = false;
	let keep = false;
	try {
		if (body && stageKey)
			await quarantine(bucket, stageKey, body, mime, declared);
		let file = await inspectUpload(bucket, stageKey ?? key, mime, scan_verdict);
		if (file.verdict === "refused") return typeRefused();
		if (stageKey) {
			placed =
				(await bucket.put(key, file.bytes, {
					httpMetadata: { contentType: mime },
					onlyIf: { etagDoesNotMatch: "*" },
				})) !== null;
			if (!placed) {
				file = await inspectUpload(bucket, key, mime, scan_verdict);
				if (file.verdict === "refused") return typeRefused();
			}
		}
		if (await wasReturned(bucket, preflight, file)) return alreadyReturned();

		const { bytes, sha256, verdict } = file;
		const result = await portalTransaction(
			connection,
			"client",
			session.digest,
			async (db) => {
				await sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`.execute(
					db,
				);
				if (!(await hasIdentity(db))) return portalNotFound();
				const prior = (await requestUploads(db, id)).find(
					({ r2_key }) => r2_key === key,
				);
				if (prior)
					return {
						response: Response.json({
							upload_id: prior.id,
							state: prior.state,
						}),
					};
				if (verdict === "checking") {
					const visible = await writableRequest(db, deal, id)
						.select("id")
						.where("state", "=", "requested")
						.executeTakeFirst();
					if (!visible) return portalNotFound();
					return {
						response: Response.json(
							{ state: "checking", message: "Uploaded — checking file" },
							{ status: 202 },
						),
					};
				}

				const {
					rows: [saved],
				} = await sql<UploadNotice>`
				select upload_id, activity_id, created from portal_record_upload(${session.digest}, ${id}::uuid, ${attempt}::uuid,
					${key}, ${bytes.length}, ${sha256}, ${mime}) limit 1
			`.execute(db);
				if (!saved) return portalNotFound();
				if (
					saved.created &&
					(await returnedSinceCompared(db, id, preflight, bytes.length))
				)
					throw new ReturnedFileUnchecked();
				return {
					response: Response.json(
						{ upload_id: saved.upload_id, state: "in_review" },
						{ status: saved.created ? 201 : 200 },
					),
					activityId: saved.created ? saved.activity_id : undefined,
				};
			},
		);

		if (result instanceof Response) return result;
		keep = true;
		if (result.activityId)
			waitUntil(
				announcePortalActivity(env, result.activityId).catch(() => {
					console.warn("Portal notice unavailable");
				}),
			);
		return result.response;
	} catch (error) {
		if (error instanceof FileTooLarge) return tooLarge();
		if (error instanceof FileIncomplete) return typeRefused();
		if (error instanceof ReturnedFileUnchecked) {
			// A retry of this attempt may already read or record the placed file.
			keep = true;
			return Response.json({ error: "portal_unavailable" }, { status: 503 });
		}
		throw error;
	} finally {
		const discard = stageKey ? [stageKey] : [];
		if (placed && !keep) discard.push(key);
		if (discard.length) await bucket.delete(discard);
	}
}
