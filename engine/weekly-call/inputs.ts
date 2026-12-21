import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { type Context, Hono } from "hono";
import { sql, type Transaction } from "kysely";
import pg from "pg";
import { z } from "zod";
import { WEEKLY_EXCERPT_UNRESOLVED } from "../../shared/weekly-call-wire.ts";
import { checkFields, isoMillis, Refusal, refuse } from "../answer.ts";
import type { JsonObject } from "../database.d.ts";
import { recordDocEvents, weeklyCallEvent } from "../doc-events.ts";
import { failureKind, sqlState } from "../failure.ts";
import type { NoticeInput } from "../live/core.ts";
import { type LivePublishEnv, publishLiveNotices } from "../live/publish.ts";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { ACTING_USER, stampNextSave } from "../next-save.ts";
import { SaveRefusal } from "../save.ts";
import { isArguments } from "../save-door.ts";
import { isUuid } from "../uuid.ts";
import {
	WEEKLY_MAX_PARTS,
	WEEKLY_MEDIA_MAX_BYTES,
	WEEKLY_PART_MAX_BYTES,
	WEEKLY_PART_MIN_NONFINAL_BYTES,
	WEEKLY_RETENTION_MS,
	WEEKLY_TEXT_MAX_BYTES,
	type WeeklyMediaBucket,
	weeklyObjectExpired,
	weeklyObjectKey,
} from "./media.ts";

const RECORDER_LEASE_MS = 45_000;

export type WeeklyCallInputsEnv = NextSaveEnv & {
	Bindings: LivePublishEnv & {
		DEAL_DOCUMENTS?: WeeklyMediaBucket;
		WEEKLY_INPUTS_NOW?: () => Date;
	};
};

const sha256Pattern = /^[0-9a-f]{64}$/;
const sha256Schema = z.string().regex(sha256Pattern);
const sourceKindSchema = z.enum(["recording", "media", "text"]);
const contentTypeSchema = z
	.string()
	.trim()
	.min(1)
	.max(128)
	.regex(/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(?:;\s*[^;\r\n]+)*$/i);

const createInputSchema = z.strictObject({
	idempotency_key: z.uuid(),
	attempt_id: z.uuid(),
	source_kind: sourceKindSchema,
	consent_confirmed: z.literal(true),
	content_type: contentTypeSchema.optional(),
	text: z.string().optional(),
});

const recordingCommandSchema = z.strictObject({
	action: z.enum(["renew", "stop", "incomplete"]).default("renew"),
});

const completeInputSchema = z.strictObject({
	idempotency_key: z.uuid(),
	content_sha256: sha256Schema,
	byte_count: z.int().positive().max(WEEKLY_MEDIA_MAX_BYTES),
	part_count: z.int().min(1).max(WEEKLY_MAX_PARTS).optional(),
	text: z.string().optional(),
});

const discardInputSchema = z.strictObject({
	idempotency_key: z.uuid(),
});

const sha256Hex = (data: Uint8Array) =>
	createHash("sha256").update(data).digest("hex");

function nowOf(c: Context<WeeklyCallInputsEnv>): Date {
	return c.env.WEEKLY_INPUTS_NOW ? c.env.WEEKLY_INPUTS_NOW() : new Date();
}

function rejectReadOnly(c: Context<WeeklyCallInputsEnv>): Response | null {
	const session: unknown = Reflect.get(c.var, "partnerSession");
	if (
		typeof session === "object" &&
		session !== null &&
		"readOnly" in session &&
		session.readOnly === true
	) {
		return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
	}
	return null;
}

function validateTextInput(text: string): {
	bytes: Uint8Array;
	sha256: string;
} | null {
	if (!text.trim() || text.includes("\0")) return null;
	const bytes = Buffer.from(text, "utf8");
	if (bytes.byteLength === 0 || bytes.byteLength > WEEKLY_TEXT_MAX_BYTES) {
		return null;
	}
	return { bytes, sha256: sha256Hex(bytes) };
}

async function actingPartnerId(tx: Transaction<DB>): Promise<string> {
	const {
		rows: [row],
	} = await sql<{ id: string | null }>`
		select knowledge_partner() as id
	`.execute(tx);
	if (!row?.id)
		throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
	return row.id;
}

async function asDocWorkJob<T>(
	tx: Transaction<DB>,
	run: () => Promise<T>,
): Promise<T> {
	await stampNextSave(tx, { job: "doc_work" });
	try {
		return await run();
	} finally {
		await sql`select set_config('engine.job', '', true)`.execute(tx);
	}
}

async function queueWeeklyExtraction(
	tx: Transaction<DB>,
	input: {
		id: string;
		consented_by_user_id: string;
		content_sha256: string;
		expires_at: string;
	},
	now: Date,
): Promise<string> {
	return asDocWorkJob(tx, async () => {
		const event = weeklyCallEvent(input);
		await recordDocEvents(tx, [event], now);
		const row = await tx
			.selectFrom("doc_event")
			.select("job_id")
			.where("occurrence_key", "=", event.occurrence_key)
			.executeTakeFirst();
		if (!row?.job_id) {
			throw new SaveRefusal(
				new Refusal(409, "version_conflict", {
					reason: "extraction_queue_unavailable",
				}),
			);
		}
		return row.job_id;
	});
}

async function assertOwnedInput(
	tx: Transaction<DB>,
	callId: string,
	inputId: string,
	ownerId: string,
): Promise<void> {
	const found = await tx
		.selectFrom("weekly_call_input")
		.select("consented_by_user_id")
		.where("id", "=", inputId)
		.where("call_id", "=", callId)
		.executeTakeFirst();
	if (!found) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (found.consented_by_user_id !== ownerId) {
		throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
	}
}

async function expireOwnRecorders(
	tx: Transaction<DB>,
	callId: string,
	ownerId: string,
	now: Date,
): Promise<void> {
	await sql`
		update weekly_call_input
		set status = 'incomplete', recorder_until = null
		where call_id = ${callId}::uuid
			and consented_by_user_id = ${ownerId}::uuid
			and source_kind = 'recording'
			and status = 'open'
			and recorder_until is not null
			and recorder_until <= ${now.toISOString()}::timestamptz
	`.execute(tx);
}

async function sealOrDeduplicate(
	tx: Transaction<DB>,
	input: {
		id: string;
		call_id: string;
		consented_by_user_id: string;
		expires_at: string;
		object_key: string;
	},
	contentSha256: string,
	byteCount: number,
	now: Date,
	notices: NoticeInput[],
	cleanupKeys: string[],
): Promise<JsonObject> {
	await sql`select pg_advisory_xact_lock(hashtextextended('weekly_call_content:' || ${input.call_id}::text || ':' || ${contentSha256}, 0))`.execute(
		tx,
	);
	const existing = await tx
		.selectFrom("weekly_call_input")
		.select("id")
		.where("call_id", "=", input.call_id)
		.where("status", "=", "sealed")
		.where("content_sha256", "=", contentSha256)
		.where("id", "!=", input.id)
		.executeTakeFirst();
	if (existing) {
		await finishInput(tx, input.id, {
			status: "excluded",
			content_sha256: contentSha256,
			byte_count: String(byteCount),
		});
		cleanupKeys.push(input.object_key);
		notices.push({
			topic: "weekly_call",
			id: input.call_id,
			version: null,
			audience: { kind: "tabs" },
		});
		return {
			input_id: input.id,
			call_id: input.call_id,
			status: "excluded",
			duplicate: true,
			content_sha256: contentSha256,
			byte_count: byteCount,
			extraction_work_id: null,
			expires_at: input.expires_at,
		};
	}

	const workId = await queueWeeklyExtraction(
		tx,
		{
			id: input.id,
			consented_by_user_id: input.consented_by_user_id,
			content_sha256: contentSha256,
			expires_at: input.expires_at,
		},
		now,
	);
	await finishInput(tx, input.id, {
		status: "sealed",
		content_sha256: contentSha256,
		byte_count: String(byteCount),
		extraction_work_id: workId,
	});
	notices.push(
		{
			topic: "weekly_call",
			id: input.call_id,
			version: null,
			audience: { kind: "tabs" },
		},
		{
			topic: "doc_work",
			id: workId,
			version: null,
			audience: { kind: "user_mac", userId: input.consented_by_user_id },
		},
	);
	return {
		input_id: input.id,
		call_id: input.call_id,
		status: "sealed",
		duplicate: false,
		content_sha256: contentSha256,
		byte_count: byteCount,
		extraction_work_id: workId,
		expires_at: input.expires_at,
	};
}

async function readBoundedBytes(
	stream: ReadableStream<Uint8Array> | null,
	expectedLength: number,
): Promise<Uint8Array | "length_mismatch"> {
	if (!stream) return "length_mismatch";
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > expectedLength) {
				await reader.cancel().catch(() => undefined); // Best-effort: the refused length is the answer either way.
				return "length_mismatch";
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	if (total !== expectedLength) return "length_mismatch";
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return out;
}

type FinishedInput =
	| { status: "incomplete" | "discarded" | "excluded" }
	| {
			status: "excluded";
			content_sha256: string;
			byte_count: string;
	  }
	| {
			status: "sealed";
			content_sha256: string;
			byte_count: string;
			extraction_work_id: string;
	  };

// An input that leaves open always gives up its recorder reservation.
function finishInput(tx: Transaction<DB>, id: string, end: FinishedInput) {
	return tx
		.updateTable("weekly_call_input")
		.set({ ...end, recorder_until: null })
		.where("id", "=", id)
		.execute();
}

async function cleanupR2(
	bucket: WeeklyMediaBucket | undefined,
	keys: readonly string[],
	uploads: readonly { key: string; uploadId: string }[],
): Promise<void> {
	if (!bucket) return;
	for (const { key, uploadId } of uploads) {
		await bucket
			.resumeMultipartUpload(key, uploadId)
			.abort()
			.catch(() => undefined); // Best-effort cleanup: the weekly-calls/ lifecycle rule expires anything left.
	}
	if (keys.length) {
		await bucket.delete([...keys]).catch(() => undefined); // Best-effort cleanup, as above.
	}
}

async function runPartnerTx<T>(
	c: Context<WeeklyCallInputsEnv>,
	run: (tx: Transaction<DB>, ownerId: string) => Promise<T>,
): Promise<T | Response> {
	const writer = c.env.DATABASE_WRITER;
	if (!writer) return refuse(c, new Refusal(503, "database_unavailable"));
	try {
		return await nextTransaction(
			writer.connectionString,
			"save",
			async (tx) => {
				await stampNextSave(tx, c.get("stamp"));
				const ownerId = await actingPartnerId(tx);
				return run(tx, ownerId);
			},
		);
	} catch (error) {
		if (error instanceof SaveRefusal) return refuse(c, error.refusal);
		console.warn("weekly call input operation failed:", failureKind(error));
		if (
			error instanceof pg.DatabaseError &&
			sqlState(error)?.startsWith("23")
		) {
			return refuse(
				c,
				new Refusal(409, "version_conflict", {
					rule: error.constraint ?? null,
				}),
			);
		}
		return refuse(c, new Refusal(503, "database_unavailable"));
	}
}

function parsePartQuery(
	params: URLSearchParams,
): { sha256: string; byteCount: number } | Refusal {
	const check = checkFields(params, ["sha256", "byte_count"]);
	if (check) return check;
	const hashes = params.getAll("sha256");
	const counts = params.getAll("byte_count");
	if (hashes.length !== 1 || counts.length !== 1) {
		return new Refusal(400, "missing_required", {
			fields: [
				...(hashes.length !== 1 ? ["sha256"] : []),
				...(counts.length !== 1 ? ["byte_count"] : []),
			],
		});
	}
	const sha256 = hashes[0] ?? "";
	const rawCount = counts[0] ?? "";
	if (!sha256Pattern.test(sha256)) {
		return new Refusal(400, "invalid_field_value", { fields: ["sha256"] });
	}
	if (!/^[1-9]\d*$/.test(rawCount)) {
		return new Refusal(400, "invalid_field_value", {
			fields: ["byte_count"],
		});
	}
	const byteCount = Number(rawCount);
	if (
		!Number.isSafeInteger(byteCount) ||
		byteCount < 1 ||
		byteCount > WEEKLY_PART_MAX_BYTES
	) {
		return new Refusal(422, "invalid_field_value", {
			fields: ["byte_count"],
		});
	}
	return { sha256, byteCount };
}

function parseCreateRequest(callId: string, body: JsonObject) {
	const parsed = createInputSchema.safeParse(body);
	if (!parsed.success) {
		const fields = [
			...new Set(parsed.error.issues.map(({ path }) => String(path[0]))),
		];
		return new Refusal(422, "invalid_field_value", { fields });
	}
	const { source_kind, text } = parsed.data;
	if (text !== undefined && source_kind !== "text") {
		return new Refusal(422, "invalid_field_value", { fields: ["text"] });
	}
	if (text !== undefined && !validateTextInput(text)) {
		return new Refusal(422, "invalid_field_value", { fields: ["text"] });
	}
	return {
		call_id: callId,
		idempotency_key: parsed.data.idempotency_key.toLowerCase(),
		attempt_id: parsed.data.attempt_id.toLowerCase(),
		source_kind,
		consent_confirmed: true as const,
		...(parsed.data.content_type !== undefined && {
			content_type: parsed.data.content_type,
		}),
		...(text !== undefined && { text }),
	};
}

type CreateInputRequest = Exclude<
	ReturnType<typeof parseCreateRequest>,
	Refusal
>;

// R2 holds the object before the save opens, so no transaction waits on storage.
type StagedInput = {
	objectKey: string;
	uploadId: string | null;
	text: { bytes: Uint8Array; sha256: string } | null;
};

async function stageInputObject(
	bucket: WeeklyMediaBucket,
	req: CreateInputRequest,
): Promise<StagedInput | Refusal> {
	const objectKey = weeklyObjectKey();
	try {
		if (req.source_kind !== "text") {
			const { uploadId } = await bucket.createMultipartUpload(objectKey, {
				httpMetadata: {
					contentType: req.content_type ?? "application/octet-stream",
				},
			});
			return { objectKey, uploadId, text: null };
		}
		const text = req.text === undefined ? null : validateTextInput(req.text);
		if (!text) return { objectKey, uploadId: null, text };
		const stored = await bucket.put(objectKey, text.bytes, {
			httpMetadata: {
				contentType: req.content_type ?? "text/plain; charset=utf-8",
			},
			onlyIf: { etagDoesNotMatch: "*" },
			sha256: text.sha256,
		});
		if (!stored) return new Refusal(503, "database_unavailable");
		return { objectKey, uploadId: null, text };
	} catch (error) {
		console.warn("Weekly call input staging failed:", failureKind(error));
		return new Refusal(503, "database_unavailable");
	}
}

function discardStaged(
	bucket: WeeklyMediaBucket,
	staged: StagedInput | Refusal,
): Promise<void> {
	if (staged instanceof Refusal) return Promise.resolve();
	const { objectKey: key, uploadId } = staged;
	return cleanupR2(
		bucket,
		staged.text ? [key] : [],
		uploadId ? [{ key, uploadId }] : [],
	);
}

async function assertInputAllowed(
	tx: Transaction<DB>,
	req: CreateInputRequest,
	ownerId: string,
	now: Date,
): Promise<void> {
	const call = await tx
		.selectFrom("weekly_call")
		.select(["id", "ended_at"])
		.where("id", "=", req.call_id)
		.forShare()
		.executeTakeFirst();
	if (!call) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (req.source_kind !== "recording") return;
	if (call.ended_at !== null) {
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { reason: "call_ended" }),
		);
	}
	await expireOwnRecorders(tx, req.call_id, ownerId, now);
	const active = await tx
		.selectFrom("weekly_call_input")
		.select(["id", "consented_by_user_id"])
		.where("call_id", "=", req.call_id)
		.where("recorder_until", "is not", null)
		.executeTakeFirst();
	if (active) {
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { reason: "recorder_active" }),
		);
	}
}

async function insertInput(
	tx: Transaction<DB>,
	req: CreateInputRequest,
	staged: StagedInput,
	now: Date,
) {
	const consentedAt = now.toISOString();
	const expiresAt = new Date(now.getTime() + WEEKLY_RETENTION_MS).toISOString();
	const recorderUntil =
		req.source_kind === "recording"
			? new Date(now.getTime() + RECORDER_LEASE_MS).toISOString()
			: null;
	const {
		rows: [inserted],
	} = await sql<{
		id: string;
		expires_at: string;
		recorder_until: string | null;
	}>`
		insert into weekly_call_input (
			call_id, attempt_id, source_kind, consented_by_user_id,
			consented_at, expires_at, recorder_until, object_key, upload_id
		) values (
			${req.call_id}::uuid, ${req.attempt_id}::uuid, ${req.source_kind},
			${ACTING_USER}, ${consentedAt}::timestamptz, ${expiresAt}::timestamptz,
			${recorderUntil}::timestamptz, ${staged.objectKey}, ${staged.uploadId}
		)
		returning id, ${isoMillis(sql.ref("expires_at"))} as expires_at,
			case when recorder_until is not null then ${isoMillis(sql.ref("recorder_until"))} end as recorder_until
	`.execute(tx);
	if (!inserted) {
		throw new SaveRefusal(new Refusal(503, "database_unavailable"));
	}
	return inserted;
}

async function createInput(
	tx: Transaction<DB>,
	req: CreateInputRequest,
	staged: StagedInput | Refusal,
	now: Date,
	notices: NoticeInput[],
	duplicateDeleteKeys: string[],
): Promise<JsonObject> {
	const ownerId = await actingPartnerId(tx);
	await assertInputAllowed(tx, req, ownerId, now);
	if (staged instanceof Refusal) throw new SaveRefusal(staged);
	const inserted = await insertInput(tx, req, staged, now);
	if (staged.text) {
		return sealOrDeduplicate(
			tx,
			{
				id: inserted.id,
				call_id: req.call_id,
				consented_by_user_id: ownerId,
				expires_at: inserted.expires_at,
				object_key: staged.objectKey,
			},
			staged.text.sha256,
			staged.text.bytes.byteLength,
			now,
			notices,
			duplicateDeleteKeys,
		);
	}
	notices.push({
		topic: "weekly_call",
		id: req.call_id,
		version: null,
		audience: { kind: "tabs" },
	});
	return {
		input_id: inserted.id,
		call_id: req.call_id,
		source_kind: req.source_kind,
		status: "open",
		expires_at: inserted.expires_at,
		recorder_until: inserted.recorder_until,
		part_max_bytes: WEEKLY_PART_MAX_BYTES,
	};
}

// Store only opaque references in save_receipt; never persist raw transcript text.
function createReceipt(req: CreateInputRequest): JsonObject {
	const textInfo = req.text !== undefined ? validateTextInput(req.text) : null;
	return {
		idempotency_key: req.idempotency_key,
		call_id: req.call_id,
		attempt_id: req.attempt_id,
		source_kind: req.source_kind,
		consent_confirmed: req.consent_confirmed,
		...(req.content_type !== undefined && {
			content_type: req.content_type,
		}),
		...(textInfo !== null && {
			text_sha256: textInfo.sha256,
			text_bytes: textInfo.bytes.byteLength,
		}),
	};
}

export const weeklyCallInputs = new Hono<WeeklyCallInputsEnv>();

weeklyCallInputs.post("/weekly-calls/:id/inputs", async (c) => {
	const ro = rejectReadOnly(c);
	if (ro) return ro;
	const callId = c.req.param("id");
	if (!isUuid(callId)) return refuse(c, new Refusal(404, "not_found"));
	const bucket = c.env.DEAL_DOCUMENTS;
	if (!bucket) return refuse(c, new Refusal(503, "database_unavailable"));

	const now = nowOf(c);
	const notices: NoticeInput[] = [];
	const duplicateDeleteKeys: string[] = [];
	const body: unknown = await c.req.json().catch(() => undefined);
	const request = isArguments(body) && parseCreateRequest(callId, body);
	// answerNextSave refuses a body that fails here, so createInput never sees this placeholder.
	const staged =
		request && !(request instanceof Refusal)
			? await stageInputObject(bucket, request)
			: new Refusal(400, "invalid_json");
	let committed = false;

	const response = await answerNextSave(
		c,
		"weekly-call-input-create",
		(json) => parseCreateRequest(callId, json),
		async (tx, req) => {
			const created = await createInput(
				tx,
				req,
				staged,
				now,
				notices,
				duplicateDeleteKeys,
			);
			committed = true;
			return created;
		},
		201,
		createReceipt,
		{ partnerReceipt: true },
	);

	if (!committed || response.status >= 400) {
		await discardStaged(bucket, staged);
		return response;
	}
	await cleanupR2(bucket, duplicateDeleteKeys, []);
	await publishLiveNotices(c.env, notices);
	return response;
});

weeklyCallInputs.post(
	"/weekly-calls/:id/inputs/:input/recording",
	async (c) => {
		const ro = rejectReadOnly(c);
		if (ro) return ro;
		const callId = c.req.param("id");
		const inputId = c.req.param("input");
		if (!isUuid(callId) || !isUuid(inputId)) {
			return refuse(c, new Refusal(404, "not_found"));
		}
		const rawBody: unknown = await c.req.json().catch(() => undefined);
		const parsed = recordingCommandSchema.safeParse(
			typeof rawBody === "undefined" ? {} : rawBody,
		);
		if (!parsed.success) {
			return refuse(
				c,
				new Refusal(422, "invalid_field_value", { fields: ["action"] }),
			);
		}
		const now = nowOf(c);
		const notices: NoticeInput[] = [];
		const outcome = await runPartnerTx(c, async (tx, ownerId) => {
			await assertOwnedInput(tx, callId, inputId, ownerId);
			const {
				rows: [row],
			} = await sql<{
				id: string;
				call_id: string;
				source_kind: string;
				consented_by_user_id: string;
				status: string;
				expires_at: string;
				recorder_until: string | null;
				call_ended: boolean;
			}>`
			select i.id, i.call_id, i.source_kind, i.consented_by_user_id, i.status,
				${isoMillis(sql.ref("i.expires_at"))} as expires_at,
				case when i.recorder_until is not null then ${isoMillis(sql.ref("i.recorder_until"))} end as recorder_until,
				c.ended_at is not null as call_ended
			from weekly_call_input i
			join weekly_call c on c.id = i.call_id
			where i.id = ${inputId}::uuid and i.call_id = ${callId}::uuid
			for update of i
		`.execute(tx);
			if (!row) throw new SaveRefusal(new Refusal(404, "not_found"));
			if (row.consented_by_user_id !== ownerId) {
				throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
			}
			if (row.source_kind !== "recording") {
				throw new SaveRefusal(
					new Refusal(422, "invalid_field_value", { fields: ["source_kind"] }),
				);
			}
			if (weeklyObjectExpired(row.expires_at, now)) {
				throw new SaveRefusal(
					new Refusal(409, "version_conflict", { reason: "input_expired" }),
				);
			}
			const { action } = parsed.data;
			if (action === "incomplete") {
				if (row.status !== "open" && row.status !== "incomplete") {
					throw new SaveRefusal(new Refusal(409, "version_conflict"));
				}
				await finishInput(tx, inputId, { status: "incomplete" });
				notices.push({
					topic: "weekly_call",
					id: callId,
					version: null,
					audience: { kind: "tabs" },
				});
				return {
					input_id: inputId,
					call_id: callId,
					status: "incomplete",
					recorder_until: null,
					stop_requested: true,
				};
			}
			if (row.status !== "open") {
				throw new SaveRefusal(new Refusal(409, "version_conflict"));
			}
			if (action === "stop") {
				await tx
					.updateTable("weekly_call_input")
					.set({ recorder_until: null })
					.where("id", "=", inputId)
					.execute();
				notices.push({
					topic: "weekly_call",
					id: callId,
					version: null,
					audience: { kind: "tabs" },
				});
				return {
					input_id: inputId,
					call_id: callId,
					status: "open",
					recorder_until: null,
					stop_requested: true,
				};
			}
			// action === "renew"
			if (
				row.recorder_until === null ||
				Date.parse(row.recorder_until) <= now.getTime()
			) {
				await finishInput(tx, inputId, { status: "incomplete" });
				return { expired: true as const };
			}
			if (row.call_ended) {
				throw new SaveRefusal(
					new Refusal(409, "version_conflict", { reason: "stop_requested" }),
				);
			}
			const nextUntil = new Date(
				now.getTime() + RECORDER_LEASE_MS,
			).toISOString();
			await tx
				.updateTable("weekly_call_input")
				.set({ recorder_until: nextUntil })
				.where("id", "=", inputId)
				.execute();
			return {
				input_id: inputId,
				call_id: callId,
				status: "open",
				recorder_until: nextUntil,
				stop_requested: false,
			};
		});
		if (outcome instanceof Response) return outcome;
		if ("expired" in outcome) {
			await publishLiveNotices(c.env, [
				{
					topic: "weekly_call",
					id: callId,
					version: null,
					audience: { kind: "tabs" },
				},
			]);
			return refuse(
				c,
				new Refusal(409, "version_conflict", { reason: "recorder_expired" }),
			);
		}
		await publishLiveNotices(c.env, notices);
		return c.json(outcome, 200, { "Cache-Control": "private, no-store" });
	},
);

weeklyCallInputs.get("/weekly-calls/:id/inputs/:input/parts", async (c) => {
	const callId = c.req.param("id");
	const inputId = c.req.param("input");
	if (!isUuid(callId) || !isUuid(inputId)) {
		return refuse(c, new Refusal(404, "not_found"));
	}
	const now = nowOf(c);
	const result = await runPartnerTx(c, async (tx, ownerId) => {
		await expireOwnRecorders(tx, callId, ownerId, now);
		const {
			rows: [input],
		} = await sql<{
			id: string;
			call_id: string;
			source_kind: string;
			consented_by_user_id: string;
			status: string;
			expires_at: string;
			recorder_until: string | null;
			content_sha256: string | null;
			byte_count: number | null;
			extraction_work_id: string | null;
			call_ended: boolean;
		}>`
			select i.id, i.call_id, i.source_kind, i.consented_by_user_id, i.status,
				${isoMillis(sql.ref("i.expires_at"))} as expires_at,
				case when i.recorder_until is not null then ${isoMillis(sql.ref("i.recorder_until"))} end as recorder_until,
				i.content_sha256, i.byte_count::float8 as byte_count, i.extraction_work_id,
				c.ended_at is not null as call_ended
			from weekly_call_input i
			join weekly_call c on c.id = i.call_id
			where i.id = ${inputId}::uuid and i.call_id = ${callId}::uuid
		`.execute(tx);
		if (!input) throw new SaveRefusal(new Refusal(404, "not_found"));
		if (input.consented_by_user_id !== ownerId) {
			throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
		}
		const stopRequested =
			input.source_kind === "recording" &&
			input.status === "open" &&
			input.recorder_until !== null &&
			Date.parse(input.recorder_until) > now.getTime() &&
			input.call_ended;
		const effectiveStatus = stopRequested ? "stop_requested" : input.status;
		const parts = await tx
			.selectFrom("weekly_call_part")
			.select(["number", "sha256", "byte_count", "etag"])
			.where("input_id", "=", inputId)
			.orderBy("number", "asc")
			.execute();
		return {
			input_id: input.id,
			call_id: input.call_id,
			source_kind: input.source_kind,
			status: effectiveStatus,
			stop_requested: stopRequested,
			expires_at: input.expires_at,
			expired: weeklyObjectExpired(input.expires_at, now),
			recorder_until: input.recorder_until,
			content_sha256: input.content_sha256,
			byte_count: input.byte_count,
			extraction_work_id: input.extraction_work_id,
			parts,
		};
	});
	if (result instanceof Response) return result;
	return c.json(result, 200, { "Cache-Control": "private, no-store" });
});

type PartTarget = { callId: string; inputId: string; number: number };
type PartQuery = { sha256: string; byteCount: number };
type PendingPart = { replayed: false; object_key: string; upload_id: string };

async function readWritableUpload(
	tx: Transaction<DB>,
	target: PartTarget,
	ownerId: string,
	now: Date,
): Promise<PendingPart> {
	await assertOwnedInput(tx, target.callId, target.inputId, ownerId);
	const {
		rows: [input],
	} = await sql<{
		source_kind: string;
		consented_by_user_id: string;
		status: string;
		expires_at: string;
		recorder_until: string | null;
		object_key: string;
		upload_id: string | null;
	}>`
		select source_kind, consented_by_user_id, status,
			${isoMillis(sql.ref("expires_at"))} as expires_at,
			case when recorder_until is not null then ${isoMillis(sql.ref("recorder_until"))} end as recorder_until,
			object_key, upload_id
		from weekly_call_input
		where id = ${target.inputId}::uuid and call_id = ${target.callId}::uuid
		for share
	`.execute(tx);
	if (!input) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (input.consented_by_user_id !== ownerId) {
		throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
	}
	if (input.source_kind === "text" || !input.upload_id) {
		throw new SaveRefusal(
			new Refusal(422, "invalid_field_value", { fields: ["source_kind"] }),
		);
	}
	if (input.status !== "open" && input.status !== "incomplete") {
		throw new SaveRefusal(new Refusal(409, "version_conflict"));
	}
	if (weeklyObjectExpired(input.expires_at, now)) {
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { reason: "input_expired" }),
		);
	}
	if (
		input.source_kind === "recording" &&
		input.status === "open" &&
		input.recorder_until !== null &&
		Date.parse(input.recorder_until) <= now.getTime()
	) {
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { reason: "recorder_expired" }),
		);
	}
	return {
		replayed: false,
		object_key: input.object_key,
		upload_id: input.upload_id,
	};
}

// A reserved part must carry the same bytes; its ETag means the upload already landed.
function reservedPart(
	part: { sha256: string; byte_count: number; etag: string | null },
	query: PartQuery,
): { replayed: true; etag: string } | null {
	if (part.sha256 !== query.sha256 || part.byte_count !== query.byteCount) {
		throw new SaveRefusal(
			new Refusal(409, "object_mismatch", { reason: "part_conflict" }),
		);
	}
	return part.etag === null ? null : { replayed: true, etag: part.etag };
}

async function reservePart(
	tx: Transaction<DB>,
	target: PartTarget,
	query: PartQuery,
	ownerId: string,
	now: Date,
): Promise<{ replayed: true; etag: string } | PendingPart> {
	const pending = await readWritableUpload(tx, target, ownerId, now);
	const findPart = tx
		.selectFrom("weekly_call_part")
		.select(["sha256", "byte_count", "etag"])
		.where("input_id", "=", target.inputId)
		.where("number", "=", target.number);
	const existing = await findPart.executeTakeFirst();
	if (existing) return reservedPart(existing, query) ?? pending;

	const {
		rows: [totals],
	} = await sql<{ total_bytes: number }>`
		select coalesce(sum(byte_count), 0)::float8 as total_bytes
		from weekly_call_part
		where input_id = ${target.inputId}::uuid
	`.execute(tx);
	if ((totals?.total_bytes ?? 0) + query.byteCount > WEEKLY_MEDIA_MAX_BYTES) {
		throw new SaveRefusal(new Refusal(422, "too_large"));
	}

	const inserted = await tx
		.insertInto("weekly_call_part")
		.values({
			input_id: target.inputId,
			number: target.number,
			sha256: query.sha256,
			byte_count: query.byteCount,
		})
		.onConflict((oc) => oc.columns(["input_id", "number"]).doNothing())
		.returning(["number"])
		.executeTakeFirst();
	if (inserted) return pending;
	return (
		reservedPart(await findPart.executeTakeFirstOrThrow(), query) ?? pending
	);
}

weeklyCallInputs.post(
	"/weekly-calls/:id/inputs/:input/parts/:number",
	async (c) => {
		const ro = rejectReadOnly(c);
		if (ro) return ro;
		const callId = c.req.param("id");
		const inputId = c.req.param("input");
		const rawNumber = c.req.param("number");
		if (!isUuid(callId) || !isUuid(inputId)) {
			return refuse(c, new Refusal(404, "not_found"));
		}
		if (!/^[1-9]\d*$/.test(rawNumber)) {
			return refuse(
				c,
				new Refusal(400, "invalid_field_value", { fields: ["number"] }),
			);
		}
		const partNumber = Number(rawNumber);
		if (
			!Number.isSafeInteger(partNumber) ||
			partNumber < 1 ||
			partNumber > WEEKLY_MAX_PARTS
		) {
			return refuse(
				c,
				new Refusal(422, "invalid_field_value", { fields: ["number"] }),
			);
		}
		const query = parsePartQuery(new URL(c.req.url).searchParams);
		if (query instanceof Refusal) return refuse(c, query);
		const bucket = c.env.DEAL_DOCUMENTS;
		if (!bucket) return refuse(c, new Refusal(503, "database_unavailable"));

		const bytes = await readBoundedBytes(c.req.raw.body, query.byteCount);
		if (bytes === "length_mismatch") {
			return refuse(
				c,
				new Refusal(422, "invalid_field_value", { fields: ["byte_count"] }),
			);
		}
		if (sha256Hex(bytes) !== query.sha256) {
			return refuse(c, new Refusal(422, "sha256_mismatch"));
		}

		const now = nowOf(c);
		const target = { callId, inputId, number: partNumber };
		const reserved = await runPartnerTx(c, (tx, ownerId) =>
			reservePart(tx, target, query, ownerId, now),
		);

		if (reserved instanceof Response) return reserved;
		if (reserved.replayed) {
			return c.json(
				{
					input_id: inputId,
					number: partNumber,
					sha256: query.sha256,
					byte_count: query.byteCount,
					etag: reserved.etag,
					replayed: true,
				},
				200,
				{ "Cache-Control": "private, no-store" },
			);
		}

		let uploaded: { etag: string };
		try {
			uploaded = await bucket
				.resumeMultipartUpload(reserved.object_key, reserved.upload_id)
				.uploadPart(partNumber, bytes);
		} catch (error) {
			console.warn("Weekly call part upload failed:", failureKind(error));
			return refuse(c, new Refusal(503, "database_unavailable"));
		}

		const saved = await runPartnerTx(c, async (tx, ownerId) => {
			await assertOwnedInput(tx, callId, inputId, ownerId);
			const input = await tx
				.selectFrom("weekly_call_input")
				.select(["consented_by_user_id", "status"])
				.where("id", "=", inputId)
				.where("call_id", "=", callId)
				.forShare()
				.executeTakeFirst();
			if (!input) throw new SaveRefusal(new Refusal(404, "not_found"));
			if (input.consented_by_user_id !== ownerId) {
				throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
			}
			if (input.status !== "open" && input.status !== "incomplete") {
				throw new SaveRefusal(new Refusal(409, "version_conflict"));
			}
			const updated = await tx
				.updateTable("weekly_call_part")
				.set({ etag: uploaded.etag })
				.where("input_id", "=", inputId)
				.where("number", "=", partNumber)
				.where("etag", "is", null)
				.returning(["etag"])
				.executeTakeFirst();
			if (updated?.etag) {
				return { etag: updated.etag, replayed: false };
			}
			const existing = await tx
				.selectFrom("weekly_call_part")
				.select(["sha256", "byte_count", "etag"])
				.where("input_id", "=", inputId)
				.where("number", "=", partNumber)
				.executeTakeFirstOrThrow();
			if (
				existing.sha256 !== query.sha256 ||
				existing.byte_count !== query.byteCount ||
				existing.etag === null
			) {
				throw new SaveRefusal(new Refusal(409, "object_mismatch"));
			}
			return { etag: existing.etag, replayed: true };
		});
		if (saved instanceof Response) return saved;
		return c.json(
			{
				input_id: inputId,
				number: partNumber,
				sha256: query.sha256,
				byte_count: query.byteCount,
				etag: saved.etag,
				replayed: saved.replayed,
			},
			saved.replayed ? 200 : 201,
			{ "Cache-Control": "private, no-store" },
		);
	},
);

function parseCompleteRequest(
	callId: string,
	inputId: string,
	body: JsonObject,
) {
	const parsed = completeInputSchema.safeParse(body);
	if (!parsed.success) {
		const fields = [
			...new Set(parsed.error.issues.map(({ path }) => String(path[0]))),
		];
		return new Refusal(422, "invalid_field_value", { fields });
	}
	return {
		call_id: callId,
		input_id: inputId,
		idempotency_key: parsed.data.idempotency_key.toLowerCase(),
		content_sha256: parsed.data.content_sha256,
		byte_count: parsed.data.byte_count,
		...(parsed.data.part_count !== undefined && {
			part_count: parsed.data.part_count,
		}),
		...(parsed.data.text !== undefined && { text: parsed.data.text }),
	};
}

type CompleteRequest = Exclude<
	ReturnType<typeof parseCompleteRequest>,
	Refusal
>;

type CompletingInput = {
	id: string;
	call_id: string;
	source_kind: string;
	consented_by_user_id: string;
	status: string;
	expires_at: string;
	object_key: string;
	upload_id: string | null;
	content_sha256: string | null;
	byte_count: number | null;
	extraction_work_id: string | null;
};

type Assembly =
	| { objectKey: string; uploadId: null }
	| {
			objectKey: string;
			uploadId: string;
			parts: { partNumber: number; etag: string }[];
	  };

// No plan means the planning read failed or found nothing left to assemble.
type Assembled = "assembled" | "unplanned" | Refusal;

async function readCompletingInput(
	tx: Transaction<DB>,
	req: CompleteRequest,
	ownerId: string,
	forUpdate: boolean,
): Promise<CompletingInput> {
	const {
		rows: [input],
	} = await sql<CompletingInput>`
		select id, call_id, source_kind, consented_by_user_id, status,
			${isoMillis(sql.ref("expires_at"))} as expires_at,
			object_key, upload_id, content_sha256, byte_count::float8 as byte_count,
			extraction_work_id
		from weekly_call_input
		where id = ${req.input_id}::uuid and call_id = ${req.call_id}::uuid
		${forUpdate ? sql`for update` : sql``}
	`.execute(tx);
	if (!input) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (input.consented_by_user_id !== ownerId) {
		throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
	}
	return input;
}

// A finished input answers its own retry, or refuses a different one.
function settledCompletion(
	input: CompletingInput,
	req: CompleteRequest,
): JsonObject | Refusal | null {
	if (input.status === "discarded") return new Refusal(409, "version_conflict");
	if (input.status !== "sealed" && input.status !== "excluded") return null;
	if (
		input.content_sha256 !== req.content_sha256 ||
		input.byte_count !== req.byte_count
	) {
		return new Refusal(409, "version_conflict");
	}
	const sealed = input.status === "sealed";
	return {
		input_id: input.id,
		call_id: input.call_id,
		status: input.status,
		duplicate: !sealed,
		replayed: true,
		content_sha256: input.content_sha256,
		byte_count: input.byte_count,
		extraction_work_id: sealed ? input.extraction_work_id : null,
		expires_at: input.expires_at,
	};
}

function uploadedParts(
	parts: readonly { number: number; byte_count: number; etag: string | null }[],
	req: CompleteRequest,
): { partNumber: number; etag: string }[] | Refusal {
	if (!parts.length)
		return new Refusal(409, "file_not_uploaded", { reason: "no_parts" });
	if (req.part_count !== undefined && parts.length !== req.part_count) {
		return new Refusal(409, "file_not_uploaded", { reason: "part_gap" });
	}
	let totalBytes = 0;
	const completed: { partNumber: number; etag: string }[] = [];
	for (const [index, part] of parts.entries()) {
		if (part.number !== index + 1) {
			return new Refusal(409, "file_not_uploaded", { reason: "part_gap" });
		}
		if (!part.etag) {
			return new Refusal(409, "file_not_uploaded", { reason: "aborted_part" });
		}
		if (
			index < parts.length - 1 &&
			part.byte_count < WEEKLY_PART_MIN_NONFINAL_BYTES
		) {
			return new Refusal(409, "object_mismatch", {
				reason: "nonfinal_part_too_small",
			});
		}
		totalBytes += part.byte_count;
		completed.push({ partNumber: part.number, etag: part.etag });
	}
	if (totalBytes !== req.byte_count) {
		return new Refusal(409, "object_mismatch", { reason: "length_mismatch" });
	}
	return completed;
}

async function planAssembly(
	tx: Transaction<DB>,
	req: CompleteRequest,
	ownerId: string,
	now: Date,
): Promise<Assembly | Refusal | null> {
	await assertOwnedInput(tx, req.call_id, req.input_id, ownerId);
	const input = await readCompletingInput(tx, req, ownerId, false);
	if (
		settledCompletion(input, req) ||
		weeklyObjectExpired(input.expires_at, now)
	) {
		return null;
	}
	const objectKey = input.object_key;
	if (input.source_kind === "text") {
		return req.byte_count > WEEKLY_TEXT_MAX_BYTES
			? new Refusal(422, "too_large")
			: { objectKey, uploadId: null };
	}
	if (!input.upload_id) return new Refusal(409, "version_conflict");
	const parts = await tx
		.selectFrom("weekly_call_part")
		.select(["number", "byte_count", "etag"])
		.where("input_id", "=", input.id)
		.orderBy("number", "asc")
		.execute();
	const uploaded = uploadedParts(parts, req);
	return uploaded instanceof Refusal
		? uploaded
		: { objectKey, uploadId: input.upload_id, parts: uploaded };
}

async function putCompletedText(
	bucket: WeeklyMediaBucket,
	objectKey: string,
	req: CompleteRequest,
): Promise<Refusal | null> {
	const validated = req.text !== undefined ? validateTextInput(req.text) : null;
	if (
		!validated ||
		validated.bytes.byteLength !== req.byte_count ||
		validated.sha256 !== req.content_sha256
	) {
		return new Refusal(422, "invalid_field_value", { fields: ["text"] });
	}
	const stored = await bucket.put(objectKey, validated.bytes, {
		httpMetadata: { contentType: "text/plain; charset=utf-8" },
		onlyIf: { etagDoesNotMatch: "*" },
		sha256: validated.sha256,
	});
	return stored ? null : new Refusal(503, "database_unavailable");
}

async function assemble(
	bucket: WeeklyMediaBucket,
	assembly: Assembly,
	req: CompleteRequest,
): Promise<Refusal | null> {
	try {
		// Reconcile a lost completion response by HEADing the unique immutable object first.
		const existing = await bucket.head(assembly.objectKey);
		if (existing) {
			return existing.size === req.byte_count
				? null
				: new Refusal(409, "object_mismatch");
		}
		if (assembly.uploadId === null) {
			return await putCompletedText(bucket, assembly.objectKey, req);
		}
		const assembled = await bucket
			.resumeMultipartUpload(assembly.objectKey, assembly.uploadId)
			.complete(assembly.parts);
		return assembled.size === req.byte_count
			? null
			: new Refusal(409, "object_mismatch");
	} catch (error) {
		console.warn("Weekly call input assembly failed:", failureKind(error));
		return new Refusal(503, "database_unavailable");
	}
}

async function assembleCompletion(
	c: Context<WeeklyCallInputsEnv>,
	bucket: WeeklyMediaBucket,
	req: CompleteRequest,
	now: Date,
): Promise<Assembled> {
	const plan = await runPartnerTx(c, (tx, ownerId) =>
		planAssembly(tx, req, ownerId, now),
	);
	if (plan instanceof Response || !plan) return "unplanned";
	if (plan instanceof Refusal) return plan;
	return (await assemble(bucket, plan, req)) ?? "assembled";
}

async function sealCompletion(
	tx: Transaction<DB>,
	req: CompleteRequest,
	assembled: Assembled,
	now: Date,
	notices: NoticeInput[],
	cleanupKeys: string[],
	abortUploads: { key: string; uploadId: string }[],
): Promise<JsonObject> {
	const ownerId = await actingPartnerId(tx);
	await assertOwnedInput(tx, req.call_id, req.input_id, ownerId);
	await sql`select pg_advisory_xact_lock(hashtextextended('weekly_input:' || ${req.input_id}::text, 0))`.execute(
		tx,
	);
	const input = await readCompletingInput(tx, req, ownerId, true);
	const settled = settledCompletion(input, req);
	if (settled instanceof Refusal) throw new SaveRefusal(settled);
	if (settled) return settled;
	if (weeklyObjectExpired(input.expires_at, now)) {
		if (input.upload_id) {
			abortUploads.push({ key: input.object_key, uploadId: input.upload_id });
		}
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { reason: "input_expired" }),
		);
	}
	if (assembled === "unplanned") {
		throw new SaveRefusal(new Refusal(503, "database_unavailable"));
	}
	if (assembled instanceof Refusal) throw new SaveRefusal(assembled);
	return sealOrDeduplicate(
		tx,
		input,
		req.content_sha256,
		req.byte_count,
		now,
		notices,
		cleanupKeys,
	);
}

weeklyCallInputs.post("/weekly-calls/:id/inputs/:input/complete", async (c) => {
	const ro = rejectReadOnly(c);
	if (ro) return ro;
	const callId = c.req.param("id");
	const inputId = c.req.param("input");
	if (!isUuid(callId) || !isUuid(inputId)) {
		return refuse(c, new Refusal(404, "not_found"));
	}
	const bucket = c.env.DEAL_DOCUMENTS;
	if (!bucket) return refuse(c, new Refusal(503, "database_unavailable"));

	const now = nowOf(c);
	const notices: NoticeInput[] = [];
	const cleanupKeys: string[] = [];
	const abortUploads: { key: string; uploadId: string }[] = [];
	const body: unknown = await c.req.json().catch(() => undefined);
	const request =
		isArguments(body) && parseCompleteRequest(callId, inputId, body);
	const assembled =
		request && !(request instanceof Refusal)
			? await assembleCompletion(c, bucket, request, now)
			: "unplanned";

	const response = await answerNextSave(
		c,
		"weekly-call-input-complete",
		(json) => parseCompleteRequest(callId, inputId, json),
		(tx, req) =>
			sealCompletion(
				tx,
				req,
				assembled,
				now,
				notices,
				cleanupKeys,
				abortUploads,
			),
		200,
		(req) => ({
			idempotency_key: req.idempotency_key,
			call_id: req.call_id,
			input_id: req.input_id,
			content_sha256: req.content_sha256,
			byte_count: req.byte_count,
			...(req.part_count !== undefined && { part_count: req.part_count }),
		}),
		{ partnerReceipt: true },
	);

	await cleanupR2(bucket, cleanupKeys, abortUploads);
	if (response.status < 400) {
		await publishLiveNotices(c.env, notices);
	}
	return response;
});

weeklyCallInputs.post("/weekly-calls/:id/inputs/:input/discard", async (c) => {
	const ro = rejectReadOnly(c);
	if (ro) return ro;
	const callId = c.req.param("id");
	const inputId = c.req.param("input");
	if (!isUuid(callId) || !isUuid(inputId)) {
		return refuse(c, new Refusal(404, "not_found"));
	}
	const bucket = c.env.DEAL_DOCUMENTS;
	const notices: NoticeInput[] = [];
	const cleanupKeys: string[] = [];
	const abortUploads: { key: string; uploadId: string }[] = [];

	const response = await answerNextSave(
		c,
		"weekly-call-input-discard",
		(body) => {
			const parsed = discardInputSchema.safeParse(body);
			if (!parsed.success) {
				return new Refusal(400, "invalid_idempotency_key", {
					fields: ["idempotency_key"],
				});
			}
			return {
				call_id: callId,
				input_id: inputId,
				idempotency_key: parsed.data.idempotency_key.toLowerCase(),
			};
		},
		async (tx, req) => {
			const ownerId = await actingPartnerId(tx);
			await assertOwnedInput(tx, req.call_id, req.input_id, ownerId);
			const input = await tx
				.selectFrom("weekly_call_input")
				.select([
					"id",
					"call_id",
					"consented_by_user_id",
					"status",
					"object_key",
					"upload_id",
				])
				.where("id", "=", req.input_id)
				.where("call_id", "=", req.call_id)
				.forUpdate()
				.executeTakeFirst();
			if (!input) throw new SaveRefusal(new Refusal(404, "not_found"));
			if (input.consented_by_user_id !== ownerId) {
				throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
			}
			if (input.status === "discarded" || input.status === "excluded") {
				return {
					input_id: input.id,
					call_id: input.call_id,
					status: input.status,
				};
			}
			const nextStatus = input.status === "sealed" ? "excluded" : "discarded";
			await finishInput(tx, input.id, { status: nextStatus });
			if (input.upload_id) {
				abortUploads.push({
					key: input.object_key,
					uploadId: input.upload_id,
				});
			}
			cleanupKeys.push(input.object_key);
			notices.push({
				topic: "weekly_call",
				id: input.call_id,
				version: null,
				audience: { kind: "tabs" },
			});
			return {
				input_id: input.id,
				call_id: input.call_id,
				status: nextStatus,
			};
		},
		200,
		undefined,
		{ partnerReceipt: true },
	);

	if (response.status < 400) {
		await cleanupR2(bucket, cleanupKeys, abortUploads);
		await publishLiveNotices(c.env, notices);
	}
	return response;
});

weeklyCallInputs.post("/weekly-calls/:id/inputs/:input/exclude", async (c) => {
	const ro = rejectReadOnly(c);
	if (ro) return ro;
	const callId = c.req.param("id");
	const inputId = c.req.param("input");
	if (!isUuid(callId) || !isUuid(inputId)) {
		return refuse(c, new Refusal(404, "not_found"));
	}
	const bucket = c.env.DEAL_DOCUMENTS;
	const notices: NoticeInput[] = [];
	const cleanupKeys: string[] = [];
	const abortUploads: { key: string; uploadId: string }[] = [];

	const response = await answerNextSave(
		c,
		"weekly-call-input-exclude",
		(body) => {
			const parsed = discardInputSchema.safeParse(body);
			if (!parsed.success) {
				return new Refusal(400, "invalid_idempotency_key", {
					fields: ["idempotency_key"],
				});
			}
			return {
				call_id: callId,
				input_id: inputId,
				idempotency_key: parsed.data.idempotency_key.toLowerCase(),
			};
		},
		async (tx, req) => {
			const ownerId = await actingPartnerId(tx);
			await assertOwnedInput(tx, req.call_id, req.input_id, ownerId);
			// Lock call before input to keep lock order aligned with prepare.
			const call = await tx
				.selectFrom("weekly_call")
				.select(["revision", "prepared_revision"])
				.where("id", "=", req.call_id)
				.forShare()
				.executeTakeFirst();
			if (!call) throw new SaveRefusal(new Refusal(404, "not_found"));
			const input = await tx
				.selectFrom("weekly_call_input")
				.select([
					"id",
					"call_id",
					"consented_by_user_id",
					"status",
					"object_key",
					"upload_id",
				])
				.where("id", "=", req.input_id)
				.where("call_id", "=", req.call_id)
				.forUpdate()
				.executeTakeFirst();
			if (!input) throw new SaveRefusal(new Refusal(404, "not_found"));
			if (input.consented_by_user_id !== ownerId) {
				throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
			}
			if (input.status === "discarded") {
				throw new SaveRefusal(
					new Refusal(409, "version_conflict", { reason: "input_discarded" }),
				);
			}
			if (
				call.prepared_revision !== null &&
				call.prepared_revision === call.revision
			) {
				throw new SaveRefusal(
					new Refusal(409, "version_conflict", { reason: "call_prepared" }),
				);
			}
			if (input.status === "excluded") {
				return {
					ok: true,
					input_id: input.id,
					call_id: input.call_id,
					status: "excluded",
				};
			}
			await finishInput(tx, input.id, { status: "excluded" });
			await tx
				.updateTable("weekly_call_excerpt")
				.set({
					status: "excluded",
					deal_id: null,
					decided_by_user_id: ownerId,
					note_activity_id: null,
					revision: sql<number>`revision + 1`,
				})
				.where("call_id", "=", input.call_id)
				.where("input_id", "=", input.id)
				.where("status", "in", WEEKLY_EXCERPT_UNRESOLVED)
				.execute();
			if (input.upload_id) {
				abortUploads.push({
					key: input.object_key,
					uploadId: input.upload_id,
				});
			}
			cleanupKeys.push(input.object_key);
			notices.push({
				topic: "weekly_call",
				id: input.call_id,
				version: null,
				audience: { kind: "tabs" },
			});
			return {
				ok: true,
				input_id: input.id,
				call_id: input.call_id,
				status: "excluded",
			};
		},
		200,
		undefined,
		{ partnerReceipt: true },
	);

	if (response.status < 400) {
		await cleanupR2(bucket, cleanupKeys, abortUploads);
		await publishLiveNotices(c.env, notices);
	}
	return response;
});
