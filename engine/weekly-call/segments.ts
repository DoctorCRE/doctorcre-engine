import { Buffer } from "node:buffer";
import { type Context, Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { weeklySegment } from "../../shared/weekly-call.ts";
import { withDocLink } from "../doc-link.ts";
import { docLinkCredential } from "../doc-link-routes.ts";
import { failureKind, sqlState } from "../failure.ts";
import type { DB } from "../next-database.d.ts";
import { isUuid } from "../uuid.ts";
import { verifyAttributionSpans } from "./attribution.ts";
import {
	findClaimedWeeklySource,
	isWeeklyObjectKey,
	type WeeklyMediaBucket,
	type WeeklyMediaLinkEnv,
	weeklyObjectExpired,
} from "./media.ts";
import { readRoster } from "./roster.ts";

const NO_STORE = { "Cache-Control": "no-store" } as const;
const MAX_SEGMENT_BODY_BYTES = 512 * 1024;
const MAX_SEGMENT_NUMBER = 10_000;

const storedSegmentSchema = z.strictObject({
	number: z.int().positive(),
	start_offset: z.int().nonnegative(),
	end_offset: z.int().positive(),
	text: z.string().min(1),
	time: z
		.strictObject({
			start_ms: z.int().nonnegative(),
			end_ms: z.int().positive(),
		})
		.nullable(),
});
type StoredSegment = z.infer<typeof storedSegmentSchema>;

const segmentIndexSchema = z.strictObject({
	segments: z.array(
		z.strictObject({
			number: z.int().positive(),
			start_offset: z.int().nonnegative(),
			end_offset: z.int().positive(),
		}),
	),
});
type SegmentIndex = z.infer<typeof segmentIndexSchema>;

export function weeklySegmentObjectKey(
	objectKey: string,
	number: number,
): string {
	if (
		!isWeeklyObjectKey(objectKey) ||
		!Number.isSafeInteger(number) ||
		number < 1 ||
		number > MAX_SEGMENT_NUMBER
	) {
		throw new Error("Invalid weekly segment key");
	}
	return `${objectKey}/segments/${number}.json`;
}

function weeklySegmentsIndexKey(objectKey: string): string {
	if (!isWeeklyObjectKey(objectKey)) {
		throw new Error("Invalid weekly object key");
	}
	return `${objectKey}/segments/index.json`;
}

async function readJsonObject<T>(
	bucket: Pick<WeeklyMediaBucket, "get">,
	key: string,
	schema: z.ZodType<T>,
): Promise<T | null> {
	const obj = await bucket.get(key);
	if (!obj) return null;
	const text = await new Response(obj.body).text();
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return null;
	}
	const parsed = schema.safeParse(value);
	return parsed.success ? parsed.data : null;
}

type ExcerptSpan = {
	object_key: string;
	start_offset: number;
	end_offset: number;
	expires_at: string;
};

// The words of many excerpts, reading each input's index and each segment once.
export async function readExcerptTexts(
	bucket: Pick<WeeklyMediaBucket, "get">,
	spans: readonly ExcerptSpan[],
	now = new Date(),
): Promise<(string | null)[]> {
	const indexes = new Map<
		string,
		Promise<z.infer<typeof segmentIndexSchema> | null>
	>();
	const segments = new Map<
		string,
		Promise<z.infer<typeof storedSegmentSchema> | null>
	>();
	return Promise.all(
		spans.map(async ({ object_key, start_offset, end_offset, expires_at }) => {
			if (
				!isWeeklyObjectKey(object_key) ||
				weeklyObjectExpired(expires_at, now)
			)
				return null;
			if (!indexes.has(object_key))
				indexes.set(
					object_key,
					readJsonObject(
						bucket,
						weeklySegmentsIndexKey(object_key),
						segmentIndexSchema,
					),
				);
			const entry = (await indexes.get(object_key))?.segments.find(
				(seg) =>
					seg.start_offset <= start_offset && end_offset <= seg.end_offset,
			);
			if (!entry) return null;
			const key = weeklySegmentObjectKey(object_key, entry.number);
			if (!segments.has(key))
				segments.set(key, readJsonObject(bucket, key, storedSegmentSchema));
			const stored = await segments.get(key);
			const slice = stored?.text.slice(
				start_offset - stored.start_offset,
				end_offset - stored.start_offset,
			);
			return slice?.length === end_offset - start_offset ? slice : null;
		}),
	);
}

export async function readExcerptText(
	bucket: Pick<WeeklyMediaBucket, "get">,
	objectKey: string,
	startOffset: number,
	endOffset: number,
	expiresAt: string,
	now = new Date(),
): Promise<string | null> {
	if (
		!Number.isSafeInteger(startOffset) ||
		!Number.isSafeInteger(endOffset) ||
		startOffset < 0 ||
		endOffset <= startOffset
	)
		return null;
	const [text] = await readExcerptTexts(
		bucket,
		[
			{
				object_key: objectKey,
				start_offset: startOffset,
				end_offset: endOffset,
				expires_at: expiresAt,
			},
		],
		now,
	);
	return text ?? null;
}

async function readBoundedText(
	request: Request,
	maxBytes: number,
): Promise<string | "too_large"> {
	const declared = request.headers.get("Content-Length");
	if (declared !== null) {
		const parsed = Number(declared);
		if (Number.isFinite(parsed) && parsed > maxBytes) return "too_large";
	}
	if (!request.body) return "";
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel().catch(() => undefined); // Best-effort: the size refusal is the answer either way.
				return "too_large";
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	return Buffer.concat(chunks).toString("utf8");
}

async function asDocWork<T>(tx: Transaction<DB>, run: () => Promise<T>) {
	const {
		rows: [prior],
	} = await sql<{ user_id: string; job: string }>`
		select coalesce(current_setting('engine.user_id', true), '') as user_id,
			coalesce(current_setting('engine.job', true), '') as job
	`.execute(tx);
	await sql`select set_config('engine.user_id', '', true), set_config('engine.job', 'doc_work', true)`.execute(
		tx,
	);
	try {
		return await run();
	} finally {
		await sql`select set_config('engine.user_id', ${prior?.user_id ?? ""}, true),
			set_config('engine.job', ${prior?.job ?? ""}, true)`.execute(tx);
	}
}

async function readCandidates(c: Context<WeeklyMediaLinkEnv>) {
	if (c.req.header("Origin") !== undefined) return c.body(null, 403, NO_STORE);
	const linkToken = docLinkCredential(c);
	if (!linkToken) return c.json({ error: "unauthorized" }, 401, NO_STORE);
	const claimId = c.req.param("claim");
	if (!claimId || !isUuid(claimId)) return c.body(null, 404, NO_STORE);
	const writer = c.env.DATABASE_WRITER;
	if (!writer) return c.json({ error: "doc_link_unavailable" }, 503, NO_STORE);
	const now = c.env.WEEKLY_MEDIA_NOW ? c.env.WEEKLY_MEDIA_NOW() : new Date();
	try {
		const lookup = await withDocLink(
			writer.connectionString,
			linkToken,
			async (tx, owner) => {
				const claimed = await findClaimedWeeklySource(tx, owner, claimId, now);
				if (!claimed) return { found: false as const };
				const candidates = await readRoster(tx);
				return {
					found: true as const,
					call_id: claimed.source.call_id,
					candidates,
				};
			},
		);
		if (!lookup) return c.json({ error: "unauthorized" }, 401, NO_STORE);
		if (!lookup.found) return c.body(null, 404, NO_STORE);
		return c.json(
			{ call_id: lookup.call_id, candidates: lookup.candidates },
			200,
			NO_STORE,
		);
	} catch (error) {
		console.warn("Weekly call candidates lookup failed", failureKind(error));
		return c.json({ error: "doc_link_unavailable" }, 503, NO_STORE);
	}
}

async function uploadSegment(c: Context<WeeklyMediaLinkEnv>) {
	if (c.req.header("Origin") !== undefined) return c.body(null, 403, NO_STORE);
	const linkToken = docLinkCredential(c);
	if (!linkToken) return c.json({ error: "unauthorized" }, 401, NO_STORE);
	const claimId = c.req.param("claim");
	if (!claimId || !isUuid(claimId)) return c.body(null, 404, NO_STORE);
	const rawNumber = c.req.param("number");
	if (!rawNumber || !/^[1-9]\d{0,4}$/.test(rawNumber)) {
		return c.json({ error: "invalid_segment_number" }, 400, NO_STORE);
	}
	const segmentNumber = Number(rawNumber);
	if (segmentNumber < 1 || segmentNumber > MAX_SEGMENT_NUMBER) {
		return c.json({ error: "invalid_segment_number" }, 400, NO_STORE);
	}
	const writer = c.env.DATABASE_WRITER;
	const bucket = c.env.DEAL_DOCUMENTS;
	if (!writer || !bucket) {
		return c.json({ error: "doc_link_unavailable" }, 503, NO_STORE);
	}

	const rawBody = await readBoundedText(c.req.raw, MAX_SEGMENT_BODY_BYTES);
	if (rawBody === "too_large") return c.body(null, 413, NO_STORE);
	let jsonBody: unknown;
	try {
		jsonBody = JSON.parse(rawBody);
	} catch {
		return c.json({ error: "invalid_segment" }, 400, NO_STORE);
	}
	const parsed = weeklySegment.safeParse(jsonBody);
	if (!parsed.success) {
		return c.json({ error: "invalid_segment" }, 400, NO_STORE);
	}

	const now = c.env.WEEKLY_MEDIA_NOW ? c.env.WEEKLY_MEDIA_NOW() : new Date();
	const segmentData = parsed.data;
	const endOffset = segmentData.start_offset + segmentData.text.length;

	try {
		const outcome = await withDocLink(
			writer.connectionString,
			linkToken,
			async (tx, owner) => {
				const claimed = await findClaimedWeeklySource(tx, owner, claimId, now);
				if (!claimed || weeklyObjectExpired(claimed.source.expires_at, now)) {
					return { kind: "not_found" as const };
				}
				const roster = await readRoster(tx);
				const verified = verifyAttributionSpans(
					segmentData,
					{ spans: segmentData.spans },
					roster,
				);
				if (!verified.ok) return { kind: "invalid" as const };

				const segKey = weeklySegmentObjectKey(
					claimed.object_key,
					segmentNumber,
				);
				const nextStored: StoredSegment = {
					number: segmentNumber,
					start_offset: segmentData.start_offset,
					end_offset: endOffset,
					text: segmentData.text,
					time: segmentData.time,
				};
				const existing = await readJsonObject(
					bucket,
					segKey,
					storedSegmentSchema,
				);
				if (existing) {
					if (
						existing.start_offset !== nextStored.start_offset ||
						existing.end_offset !== nextStored.end_offset ||
						existing.text !== nextStored.text ||
						JSON.stringify(existing.time) !== JSON.stringify(nextStored.time)
					) {
						return { kind: "conflict" as const };
					}
					return {
						kind: "ok" as const,
						segment: segmentNumber,
						excerpt_count: verified.spans.length,
						start_offset: segmentData.start_offset,
						end_offset: endOffset,
					};
				}

				const indexKey = weeklySegmentsIndexKey(claimed.object_key);
				const currentIndex: SegmentIndex = (await readJsonObject(
					bucket,
					indexKey,
					segmentIndexSchema,
				)) ?? { segments: [] };
				const overlapsOther = currentIndex.segments.some(
					(entry) =>
						entry.number !== segmentNumber &&
						entry.start_offset < endOffset &&
						segmentData.start_offset < entry.end_offset,
				);
				if (overlapsOther) return { kind: "conflict" as const };

				// Persist excerpts first in SQL so overlap/transition errors abort before writing R2.
				try {
					if (verified.spans.length)
						await asDocWork(tx, () =>
							tx
								.insertInto("weekly_call_excerpt")
								.values(
									verified.spans.map((span) => ({
										input_id: claimed.source.input_id,
										call_id: claimed.source.call_id,
										start_offset: span.start,
										end_offset: span.end,
										start_ms: segmentData.time?.start_ms ?? null,
										end_ms: segmentData.time?.end_ms ?? null,
										status: span.deal_id ? "proposed" : "unassigned",
										proposed_deal_id: span.deal_id,
									})),
								)
								.onConflict((conflict) =>
									conflict
										.columns(["input_id", "start_offset", "end_offset"])
										.doNothing(),
								)
								.execute(),
						);
				} catch (error) {
					if (sqlState(error) === "23P01" || sqlState(error) === "23514") {
						return { kind: "conflict" as const };
					}
					throw error;
				}

				await bucket.put(segKey, Buffer.from(JSON.stringify(nextStored)), {
					httpMetadata: { contentType: "application/json; charset=utf-8" },
				});
				const updatedIndex: SegmentIndex = {
					segments: [
						...currentIndex.segments.filter((e) => e.number !== segmentNumber),
						{
							number: segmentNumber,
							start_offset: segmentData.start_offset,
							end_offset: endOffset,
						},
					].sort((a, b) => a.number - b.number),
				};
				await bucket.put(indexKey, Buffer.from(JSON.stringify(updatedIndex)), {
					httpMetadata: { contentType: "application/json; charset=utf-8" },
				});

				return {
					kind: "ok" as const,
					segment: segmentNumber,
					excerpt_count: verified.spans.length,
					start_offset: segmentData.start_offset,
					end_offset: endOffset,
				};
			},
		);

		if (!outcome) return c.json({ error: "unauthorized" }, 401, NO_STORE);
		if (outcome.kind === "not_found") return c.body(null, 404, NO_STORE);
		if (outcome.kind === "invalid")
			return c.json({ error: "invalid_segment" }, 400, NO_STORE);
		if (outcome.kind === "conflict")
			return c.json({ error: "segment_conflict" }, 409, NO_STORE);
		return c.json(
			{
				segment: outcome.segment,
				excerpt_count: outcome.excerpt_count,
				start_offset: outcome.start_offset,
				end_offset: outcome.end_offset,
			},
			200,
			NO_STORE,
		);
	} catch (error) {
		console.warn("Weekly call segment upload failed", failureKind(error));
		return c.json({ error: "doc_link_unavailable" }, 503, NO_STORE);
	}
}

export const weeklySegmentsLinkRoutes = new Hono<WeeklyMediaLinkEnv>()
	.get("/:claim/candidates", readCandidates)
	.post("/:claim/segments/:number", uploadSegment);
