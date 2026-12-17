import { randomBytes } from "node:crypto";
import { type Context, Hono } from "hono";
import { sql, type Transaction } from "kysely";
import type { z } from "zod";
import { weeklyCallSource } from "../../shared/weekly-call.ts";
import { isoMillis } from "../answer.ts";
import { withDocLink } from "../doc-link.ts";
import { docLinkCredential } from "../doc-link-routes.ts";
import { failureKind } from "../failure.ts";
import type { DB } from "../next-database.d.ts";
import type { WriterEnv } from "../save.ts";
import { isUuid } from "../uuid.ts";

export const WEEKLY_MEDIA_PREFIX = "weekly-calls/";
export const WEEKLY_MEDIA_MAX_BYTES = 2 * 1024 ** 3;
export const WEEKLY_TEXT_MAX_BYTES = 2 * 1024 ** 2;
export const WEEKLY_PART_MAX_BYTES = 8 * 1024 * 1024;
export const WEEKLY_PART_MIN_NONFINAL_BYTES = 5 * 1024 * 1024;
export const WEEKLY_MAX_PARTS = 10_000;
export const WEEKLY_RETENTION_DAYS = 7;
export const WEEKLY_RETENTION_MS = WEEKLY_RETENTION_DAYS * 24 * 60 * 60 * 1000;

const WEEKLY_OBJECT_KEY = /^weekly-calls\/[0-9a-f]{32}$/;
const NO_STORE = { "Cache-Control": "no-store" } as const;

export type WeeklyCallSource = z.infer<typeof weeklyCallSource>;

export type WeeklyUploadedPart = {
	partNumber: number;
	etag: string;
};

export type WeeklyMultipartUpload = {
	uploadId: string;
	uploadPart(
		partNumber: number,
		value: ArrayBuffer | ArrayBufferView | ReadableStream<Uint8Array>,
	): Promise<WeeklyUploadedPart>;
	complete(
		uploadedParts: WeeklyUploadedPart[],
	): Promise<{ size: number; etag: string }>;
	abort(): Promise<void>;
};

export type WeeklyMediaHead = {
	size: number;
	httpMetadata?: { contentType?: string };
};

export type WeeklyMediaObject = {
	body: ReadableStream<Uint8Array>;
	size?: number;
	httpMetadata?: { contentType?: string };
};

export type WeeklyMediaBucket = {
	head(key: string): Promise<WeeklyMediaHead | null>;
	get(key: string): Promise<WeeklyMediaObject | null>;
	put(
		key: string,
		value: ArrayBuffer | ArrayBufferView | ReadableStream<Uint8Array>,
		options?: {
			httpMetadata?: { contentType?: string };
			onlyIf?: { etagDoesNotMatch: "*" };
			sha256?: string;
		},
	): Promise<object | null>;
	delete(keys: string | string[]): Promise<void>;
	createMultipartUpload(
		key: string,
		options?: { httpMetadata?: { contentType?: string } },
	): Promise<WeeklyMultipartUpload>;
	resumeMultipartUpload(key: string, uploadId: string): WeeklyMultipartUpload;
};

export type WeeklyMediaLinkEnv = WriterEnv & {
	Bindings: {
		DEAL_DOCUMENTS?: WeeklyMediaBucket;
		WEEKLY_MEDIA_NOW?: () => Date;
	};
};

export type ClaimedWeeklySource = {
	work_id: string;
	object_key: string;
	source: WeeklyCallSource;
};

export type WeeklyMediaReadResult =
	| {
			status: "ok";
			body: ReadableStream<Uint8Array>;
			content_type: string;
			byte_count: number;
			sha256: string;
			source: WeeklyCallSource;
	  }
	| { status: "expired" | "missing" | "invalid_key" | "size_mismatch" };

export function isWeeklyObjectKey(key: string): boolean {
	return WEEKLY_OBJECT_KEY.test(key);
}

export function weeklyObjectKey(): string {
	return `${WEEKLY_MEDIA_PREFIX}${randomBytes(16).toString("hex")}`;
}

export function weeklyObjectExpired(
	expiresAt: string,
	now = new Date(),
): boolean {
	const cutoff = Date.parse(expiresAt);
	return !Number.isFinite(cutoff) || now.getTime() >= cutoff;
}

export async function findClaimedWeeklySource(
	tx: Transaction<DB>,
	ownerUserId: string,
	claimId: string,
	now = new Date(),
): Promise<ClaimedWeeklySource | null> {
	if (!isUuid(ownerUserId) || !isUuid(claimId)) return null;
	const {
		rows: [prior],
	} = await sql<{ user_id: string; job: string }>`
		select coalesce(current_setting('engine.user_id', true), '') as user_id,
			coalesce(current_setting('engine.job', true), '') as job
	`.execute(tx);
	// Run under doc_work with no partner user_id so weekly_call_input_claim RLS governs the read.
	await sql`select set_config('engine.user_id', '', true), set_config('engine.job', 'doc_work', true)`.execute(
		tx,
	);
	try {
		const {
			rows: [row],
		} = await sql<{
			work_id: string;
			call_id: string;
			input_id: string;
			source_kind: string;
			byte_count: number;
			sha256: string;
			expires_at: string;
			object_key: string;
		}>`
			select w.id as work_id, i.call_id, i.id as input_id, i.source_kind,
				i.byte_count::float8 as byte_count, i.content_sha256 as sha256,
				${isoMillis(sql.ref("i.expires_at"))} as expires_at,
				i.object_key
			from doc_work w
			join doc_event e on e.id = w.event_id
			join weekly_call_input i on i.id = e.record_id and i.extraction_work_id = w.id
			where w.owner_user_id = ${ownerUserId}::uuid
				and w.claim_id = ${claimId}::uuid
				and w.state = 'working'
				and w.claim_until > ${now.toISOString()}::timestamptz
				and e.kind = 'weekly_call'
				and e.record_kind = 'weekly_call_input'
				and e.owner_user_id = ${ownerUserId}::uuid
				and i.consented_by_user_id = ${ownerUserId}::uuid
				and i.status = 'sealed'
				and i.expires_at > ${now.toISOString()}::timestamptz
			limit 1
		`.execute(tx);
		if (!row || !isWeeklyObjectKey(row.object_key)) return null;
		const parsed = weeklyCallSource.safeParse({
			call_id: row.call_id,
			input_id: row.input_id,
			source_kind: row.source_kind,
			byte_count: row.byte_count,
			sha256: row.sha256,
			expires_at: row.expires_at,
		});
		if (!parsed.success) return null;
		return {
			work_id: row.work_id,
			object_key: row.object_key,
			source: parsed.data,
		};
	} finally {
		await sql`select set_config('engine.user_id', ${prior?.user_id ?? ""}, true),
			set_config('engine.job', ${prior?.job ?? ""}, true)`.execute(tx);
	}
}

export async function readClaimedWeeklyMedia(
	bucket: Pick<WeeklyMediaBucket, "get">,
	claimed: ClaimedWeeklySource,
	now = new Date(),
): Promise<WeeklyMediaReadResult> {
	if (!isWeeklyObjectKey(claimed.object_key)) return { status: "invalid_key" };
	if (weeklyObjectExpired(claimed.source.expires_at, now)) {
		return { status: "expired" };
	}
	const object = await bucket.get(claimed.object_key);
	if (!object) return { status: "missing" };
	if (object.size !== undefined && object.size !== claimed.source.byte_count) {
		await object.body.cancel().catch(() => undefined); // Best-effort: the size mismatch is the answer either way.
		return { status: "size_mismatch" };
	}
	return {
		status: "ok",
		body: object.body,
		content_type:
			object.httpMetadata?.contentType ??
			(claimed.source.source_kind === "text"
				? "text/plain; charset=utf-8"
				: "application/octet-stream"),
		byte_count: claimed.source.byte_count,
		sha256: claimed.source.sha256,
		source: claimed.source,
	};
}

export async function readWeeklyCallLinkSource(
	c: Context<WeeklyMediaLinkEnv>,
): Promise<Response> {
	if (c.req.header("Origin") !== undefined) return c.body(null, 403, NO_STORE);
	const linkToken = docLinkCredential(c);
	if (!linkToken) {
		return c.json({ error: "unauthorized" }, 401, NO_STORE);
	}
	const claimId = c.req.param("claim");
	if (!claimId || !isUuid(claimId)) return c.body(null, 404, NO_STORE);
	const writer = c.env.DATABASE_WRITER;
	const bucket = c.env.DEAL_DOCUMENTS;
	if (!writer || !bucket) {
		return c.json({ error: "doc_link_unavailable" }, 503, NO_STORE);
	}
	const now = c.env.WEEKLY_MEDIA_NOW ? c.env.WEEKLY_MEDIA_NOW() : new Date();
	let lookup: { claimed: ClaimedWeeklySource | null } | null;
	try {
		lookup = await withDocLink(
			writer.connectionString,
			linkToken,
			async (tx, owner) => ({
				claimed: await findClaimedWeeklySource(tx, owner, claimId, now),
			}),
		);
	} catch (error) {
		console.warn("Weekly call media lookup failed", failureKind(error));
		return c.json({ error: "doc_link_unavailable" }, 503, NO_STORE);
	}
	if (!lookup) return c.json({ error: "unauthorized" }, 401, NO_STORE);
	if (!lookup.claimed) return c.body(null, 404, NO_STORE);
	const media = await readClaimedWeeklyMedia(bucket, lookup.claimed, now);
	if (media.status !== "ok") return c.body(null, 404, NO_STORE);
	return new Response(media.body, {
		status: 200,
		headers: {
			...NO_STORE,
			"Content-Type": media.content_type,
			"Content-Length": String(media.byte_count),
			"Content-Disposition": "attachment",
			"X-Content-Type-Options": "nosniff",
		},
	});
}

export const weeklyMediaLinkRoutes = new Hono<WeeklyMediaLinkEnv>().get(
	"/:claim/source",
	readWeeklyCallLinkSource,
);
