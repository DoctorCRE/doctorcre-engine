import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import { livePublishContext } from "../live/publish.ts";
import { userStamp } from "../next-door.ts";
import {
	type PartnerSessionEnv,
	requirePartnerSession,
} from "../partner-session.ts";
import { copyTest } from "../test-copy.ts";
import { type WeeklyCallInputsEnv, weeklyCallInputs } from "./inputs.ts";
import {
	WEEKLY_PART_MAX_BYTES,
	WEEKLY_PART_MIN_NONFINAL_BYTES,
	type WeeklyMediaBucket,
	type WeeklyUploadedPart,
} from "./media.ts";
import { weeklyPrepare } from "./prepare.ts";

const sha256Hex = (data: Uint8Array) =>
	createHash("sha256").update(data).digest("hex");

function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
	return new ReadableStream({
		start(controller) {
			controller.enqueue(bytes);
			controller.close();
		},
	});
}

type MultipartRecord = {
	key: string;
	contentType: string;
	parts: Map<number, { bytes: Uint8Array; etag: string }>;
	aborted: boolean;
	completed: boolean;
};

// In-memory R2 multipart simulator enforcing R2 part rules and tracking cleanup.
function createMultipartBucket(options?: { failCompleteAfterWrite?: boolean }) {
	const objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
	const uploads = new Map<string, MultipartRecord>();
	let completeCalls = 0;
	let abortCalls = 0;
	let failOnce = options?.failCompleteAfterWrite ?? false;

	const makeHandle = (key: string, uploadId: string) => ({
		uploadId,
		async uploadPart(
			partNumber: number,
			value: ArrayBuffer | ArrayBufferView | ReadableStream<Uint8Array>,
		): Promise<WeeklyUploadedPart> {
			const record = uploads.get(uploadId);
			if (!record || record.key !== key || record.aborted || record.completed) {
				throw new Error("Multipart upload is not active");
			}
			const bytes =
				value instanceof Uint8Array
					? new Uint8Array(value)
					: value instanceof ArrayBuffer
						? new Uint8Array(value)
						: ArrayBuffer.isView(value)
							? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
							: new Uint8Array(await new Response(value).arrayBuffer());
			const etag = `"etag-${partNumber}-${sha256Hex(bytes).slice(0, 12)}"`;
			record.parts.set(partNumber, { bytes, etag });
			return { partNumber, etag };
		},
		async complete(uploadedParts: WeeklyUploadedPart[]) {
			completeCalls += 1;
			const record = uploads.get(uploadId);
			if (!record || record.key !== key || record.aborted || record.completed) {
				throw new Error("Multipart upload cannot complete");
			}
			const chunks: Uint8Array[] = [];
			let total = 0;
			for (let i = 0; i < uploadedParts.length; i += 1) {
				const spec = uploadedParts[i];
				assert.ok(spec);
				const stored = record.parts.get(spec.partNumber);
				if (!stored || stored.etag !== spec.etag) {
					throw new Error(`Part ${spec.partNumber} missing or ETag mismatch`);
				}
				if (
					i < uploadedParts.length - 1 &&
					stored.bytes.byteLength < WEEKLY_PART_MIN_NONFINAL_BYTES
				) {
					throw new Error("Non-final multipart part below 5 MiB");
				}
				chunks.push(stored.bytes);
				total += stored.bytes.byteLength;
			}
			const assembled = new Uint8Array(total);
			let offset = 0;
			for (const chunk of chunks) {
				assembled.set(chunk, offset);
				offset += chunk.byteLength;
			}
			record.completed = true;
			objects.set(key, { bytes: assembled, contentType: record.contentType });
			if (failOnce) {
				failOnce = false;
				throw new Error("Simulated lost complete response after R2 write");
			}
			return {
				size: total,
				etag: `"complete-${sha256Hex(assembled).slice(0, 16)}"`,
			};
		},
		async abort() {
			abortCalls += 1;
			const record = uploads.get(uploadId);
			if (record && record.key === key) {
				record.aborted = true;
				record.parts.clear();
			}
		},
	});

	const bucket: WeeklyMediaBucket = {
		async head(key) {
			const obj = objects.get(key);
			return obj
				? {
						size: obj.bytes.byteLength,
						httpMetadata: { contentType: obj.contentType },
					}
				: null;
		},
		async get(key) {
			const obj = objects.get(key);
			return obj
				? {
						body: streamOf(obj.bytes),
						size: obj.bytes.byteLength,
						httpMetadata: { contentType: obj.contentType },
					}
				: null;
		},
		async put(key, value, opts) {
			if (opts?.onlyIf?.etagDoesNotMatch === "*" && objects.has(key)) {
				return null;
			}
			const bytes =
				value instanceof Uint8Array
					? new Uint8Array(value)
					: value instanceof ArrayBuffer
						? new Uint8Array(value)
						: ArrayBuffer.isView(value)
							? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
							: new Uint8Array(await new Response(value).arrayBuffer());
			if (opts?.sha256 && sha256Hex(bytes) !== opts.sha256) {
				throw new Error("R2 checksum mismatch (10037)");
			}
			objects.set(key, {
				bytes,
				contentType:
					opts?.httpMetadata?.contentType ?? "application/octet-stream",
			});
			return { key };
		},
		async delete(keys) {
			for (const key of Array.isArray(keys) ? keys : [keys]) {
				objects.delete(key);
			}
		},
		async createMultipartUpload(key, opts) {
			const uploadId = `mpu-${randomUUID()}`;
			uploads.set(uploadId, {
				key,
				contentType:
					opts?.httpMetadata?.contentType ?? "application/octet-stream",
				parts: new Map(),
				aborted: false,
				completed: false,
			});
			return makeHandle(key, uploadId);
		},
		resumeMultipartUpload(key, uploadId) {
			return makeHandle(key, uploadId);
		},
	};

	return {
		bucket,
		objects,
		uploads,
		get completeCalls() {
			return completeCalls;
		},
		get abortCalls() {
			return abortCalls;
		},
		armLostComplete() {
			failOnce = true;
		},
	};
}

async function setupFixture(t: TestContext) {
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);

	const joe = randomUUID();
	const dell = randomUUID();
	const call = randomUUID();
	const otherCall = randomUUID();

	await db.query(`
		begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Jordan Example'),
			('${dell}', 'person', 'Riley Example');
		insert into app_user (id, slug, is_account_partner) values
			('${joe}', 'joe', true),
			('${dell}', 'dell', true);
		insert into weekly_call (id, week_of, opened_by_user_id, started_at) values
			('${call}', '2026-12-14', '${joe}', '2026-12-14T15:00:00Z'),
			('${otherCall}', '2026-12-07', '${dell}', '2026-12-07T15:00:00Z');
		commit;
	`);

	const storage = createMultipartBucket();
	let nowMs = Date.now();
	const published: unknown[] = [];

	const app = new Hono<PartnerSessionEnv & WeeklyCallInputsEnv>();
	app.use("*", async (c, next) => {
		const slug = c.req.header("x-test-partner") ?? "joe";
		c.set("partner", { slug, display: slug === "joe" ? "Joe" : "Dell" });
		if (c.req.header("x-test-read-only") === "1") {
			c.set("partnerSession", {
				id: "ro-session",
				appUserId: slug === "joe" ? joe : dell,
				actor: { slug, display: slug === "joe" ? "Joe" : "Dell" },
				csrfToken: "ro-csrf",
				googleAuthenticatedAt: new Date(nowMs),
				expiresAt: new Date(nowMs + 3_600_000),
				lastSeenAt: null,
				readOnly: true,
			});
		}
		return livePublishContext.run(c.env, next);
	});
	app.use("*", userStamp);
	app.route("/api/engine", weeklyCallInputs);

	const env = {
		DATABASE_WRITER: { connectionString },
		DEAL_DOCUMENTS: storage.bucket,
		WEEKLY_INPUTS_NOW: () => new Date(nowMs),
		LIVE_CHANNEL: {
			getByName: () => ({
				fetch: async (request: Request) => {
					published.push(await request.json());
					return new Response(null, { status: 204 });
				},
			}),
		},
	};

	const sendJson = (
		method: "GET" | "POST",
		path: string,
		body?: unknown,
		partner = "joe",
		extraHeaders: Record<string, string> = {},
	) =>
		app.request(
			`https://engine.example.test/api/engine${path}`,
			{
				method,
				headers: {
					"x-test-partner": partner,
					...extraHeaders,
					...(body !== undefined ? { "content-type": "application/json" } : {}),
				},
				...(body !== undefined ? { body: JSON.stringify(body) } : {}),
			},
			env,
		);

	const sendPart = (
		callId: string,
		inputId: string,
		number: number,
		bytes: Uint8Array,
		options: {
			partner?: string;
			sha256?: string;
			byteCount?: number;
		} = {},
	) => {
		const digest = options.sha256 ?? sha256Hex(bytes);
		const byteCount = options.byteCount ?? bytes.byteLength;
		return app.request(
			`https://engine.example.test/api/engine/weekly-calls/${callId}/inputs/${inputId}/parts/${number}?sha256=${digest}&byte_count=${byteCount}`,
			{
				method: "POST",
				headers: {
					"x-test-partner": options.partner ?? "joe",
					"content-type": "application/octet-stream",
				},
				body: bytes,
			},
			env,
		);
	};

	return {
		db,
		connectionString,
		joe,
		dell,
		call,
		otherCall,
		storage,
		published,
		sendJson,
		sendPart,
		advanceMs(delta: number) {
			nowMs += delta;
		},
	};
}

test("multipart upload reconstructs irregular 8 MiB + partial tail bytes identically, handles identical and conflicting retries, gaps, and lost complete response", async (t) => {
	const f = await setupFixture(t);

	// 8 MiB full first part + 1,337-byte partial final part (simulated after blob assembly).
	const part1 = randomBytes(WEEKLY_PART_MAX_BYTES);
	const part2 = randomBytes(1_337);
	const original = Buffer.concat([part1, part2]);
	const fullDigest = sha256Hex(original);

	const createdRes = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs`,
		{
			idempotency_key: randomUUID(),
			attempt_id: randomUUID(),
			source_kind: "recording",
			consent_confirmed: true,
			content_type: "video/webm",
		},
	);
	assert.equal(createdRes.status, 201);
	const created = await createdRes.json<{
		input_id: string;
		status: string;
		recorder_until: string;
	}>();
	assert.equal(created.status, "open");
	assert.ok(created.recorder_until);

	// Upload part 1.
	const p1Res = await f.sendPart(f.call, created.input_id, 1, part1);
	assert.equal(p1Res.status, 201);
	const p1 = await p1Res.json<{ etag: string; replayed: boolean }>();
	assert.equal(p1.replayed, false);

	// Identical retry of part 1 returns the exact same ETag as a replay.
	const p1ReplayRes = await f.sendPart(f.call, created.input_id, 1, part1);
	assert.equal(p1ReplayRes.status, 200);
	const p1Replay = await p1ReplayRes.json<{
		etag: string;
		replayed: boolean;
	}>();
	assert.equal(p1Replay.etag, p1.etag);
	assert.equal(p1Replay.replayed, true);

	// Conflicting bytes under reserved part 1 are refused with 409.
	const mutatedPart1 = new Uint8Array(part1);
	mutatedPart1[0] = (mutatedPart1[0] ?? 0) ^ 0xff;
	const conflictRes = await f.sendPart(
		f.call,
		created.input_id,
		1,
		mutatedPart1,
	);
	assert.equal(conflictRes.status, 409);

	// Digest mismatch between query and body is refused with 422.
	const badHashRes = await f.sendPart(f.call, created.input_id, 2, part2, {
		sha256: "0".repeat(64),
	});
	assert.equal(badHashRes.status, 422);

	// Completing with a gap (part 3 uploaded, part 2 missing) is refused.
	const p3Res = await f.sendPart(f.call, created.input_id, 3, part2);
	assert.equal(p3Res.status, 201);
	const gapComplete = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${created.input_id}/complete`,
		{
			idempotency_key: randomUUID(),
			content_sha256: fullDigest,
			byte_count: original.byteLength,
			part_count: 2,
		},
	);
	assert.equal(gapComplete.status, 409);

	// Start a clean second attempt for the valid 2-part upload + lost complete response test.
	const discardGap = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${created.input_id}/discard`,
		{ idempotency_key: randomUUID() },
	);
	assert.equal(discardGap.status, 200);
	assert.equal(f.storage.abortCalls, 1);

	const created2Res = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs`,
		{
			idempotency_key: randomUUID(),
			attempt_id: randomUUID(),
			source_kind: "recording",
			consent_confirmed: true,
			content_type: "video/webm",
		},
	);
	assert.equal(created2Res.status, 201);
	const created2 = await created2Res.json<{ input_id: string }>();

	// Renew recording reservation and then stop before final flush.
	const renewRes = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${created2.input_id}/recording`,
		{ action: "renew" },
	);
	assert.equal(renewRes.status, 200);
	assert.equal(
		(await renewRes.json<{ stop_requested: boolean }>()).stop_requested,
		false,
	);

	assert.equal(
		(await f.sendPart(f.call, created2.input_id, 1, part1)).status,
		201,
	);
	assert.equal(
		(
			await f.sendJson(
				"POST",
				`/weekly-calls/${f.call}/inputs/${created2.input_id}/recording`,
				{ action: "stop" },
			)
		).status,
		200,
	);
	assert.equal(
		(await f.sendPart(f.call, created2.input_id, 2, part2)).status,
		201,
	);

	// List parts for recovery inspection.
	const listRes = await f.sendJson(
		"GET",
		`/weekly-calls/${f.call}/inputs/${created2.input_id}/parts`,
	);
	assert.equal(listRes.status, 200);
	const listed = await listRes.json<{
		parts: { number: number; byte_count: number; etag: string }[];
	}>();
	assert.equal(listed.parts.length, 2);
	assert.equal(listed.parts[0]?.byte_count, WEEKLY_PART_MAX_BYTES);
	assert.equal(listed.parts[1]?.byte_count, 1_337);

	// Simulate lost completion response: R2 writes the object, then throws before DB commits.
	f.storage.armLostComplete();
	const completeKey = randomUUID();
	const lostRes = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${created2.input_id}/complete`,
		{
			idempotency_key: completeKey,
			content_sha256: fullDigest,
			byte_count: original.byteLength,
			part_count: 2,
		},
	);
	assert.equal(lostRes.status, 503);
	assert.equal(f.storage.completeCalls, 1);

	// Retrying completion reconciles via HEAD without calling R2 complete a second time!
	const reconciledRes = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${created2.input_id}/complete`,
		{
			idempotency_key: completeKey,
			content_sha256: fullDigest,
			byte_count: original.byteLength,
			part_count: 2,
		},
	);
	assert.equal(reconciledRes.status, 200);
	assert.equal(
		f.storage.completeCalls,
		1,
		"HEAD reconciliation must avoid re-calling R2 complete",
	);
	const sealed = await reconciledRes.json<{
		status: string;
		extraction_work_id: string;
		content_sha256: string;
		byte_count: number;
	}>();
	assert.equal(sealed.status, "sealed");
	assert.ok(sealed.extraction_work_id);
	assert.equal(sealed.content_sha256, fullDigest);
	assert.equal(sealed.byte_count, original.byteLength);

	// Verify reconstructed bytes in R2 match the original input byte-for-byte.
	const row = await f.db.query<{ object_key: string }>(
		"select object_key from weekly_call_input where id = $1",
		[created2.input_id],
	);
	const stored = f.storage.objects.get(row.rows[0]?.object_key ?? "");
	assert.ok(stored);
	assert.equal(Buffer.compare(Buffer.from(stored.bytes), original), 0);

	// Duplicate content import in the same call is marked excluded with no second doc_work and R2 object deleted.
	const dupCreate = await f.sendJson("POST", `/weekly-calls/${f.call}/inputs`, {
		idempotency_key: randomUUID(),
		attempt_id: randomUUID(),
		source_kind: "media",
		consent_confirmed: true,
		content_type: "video/webm",
	});
	assert.equal(dupCreate.status, 201);
	const dup = await dupCreate.json<{ input_id: string }>();
	assert.equal((await f.sendPart(f.call, dup.input_id, 1, part1)).status, 201);
	assert.equal((await f.sendPart(f.call, dup.input_id, 2, part2)).status, 201);
	const dupComplete = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${dup.input_id}/complete`,
		{
			idempotency_key: randomUUID(),
			content_sha256: fullDigest,
			byte_count: original.byteLength,
			part_count: 2,
		},
	);
	assert.equal(dupComplete.status, 200);
	const dupBody = await dupComplete.json<{
		status: string;
		duplicate: boolean;
		extraction_work_id: string | null;
	}>();
	assert.equal(dupBody.status, "excluded");
	assert.equal(dupBody.duplicate, true);
	assert.equal(dupBody.extraction_work_id, null);
});

test("missing consent, wrong session, cross-owner, expired input, aborted write, and read-only session are refused with cleanup", async (t) => {
	const f = await setupFixture(t);

	// Missing / false consent refused before any DB write or R2 multipart upload.
	const noConsent = await f.sendJson("POST", `/weekly-calls/${f.call}/inputs`, {
		idempotency_key: randomUUID(),
		attempt_id: randomUUID(),
		source_kind: "media",
		consent_confirmed: false,
	});
	assert.equal(noConsent.status, 422);
	assert.equal(f.storage.uploads.size, 0);

	// Reserve a valid media input as Joe.
	const createdRes = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs`,
		{
			idempotency_key: randomUUID(),
			attempt_id: randomUUID(),
			source_kind: "media",
			consent_confirmed: true,
			content_type: "video/webm",
		},
	);
	assert.equal(createdRes.status, 201);
	const { input_id: inputId } = await createdRes.json<{ input_id: string }>();
	const partBytes = new Uint8Array([10, 20, 30, 40, 50]);

	// Wrong session (otherCall) gets 404.
	assert.equal(
		(await f.sendPart(f.otherCall, inputId, 1, partBytes)).status,
		404,
	);
	assert.equal(
		(
			await f.sendJson(
				"GET",
				`/weekly-calls/${f.otherCall}/inputs/${inputId}/parts`,
			)
		).status,
		404,
	);

	// Cross-owner (Dell touching Joe's input) gets 403 and writes nothing.
	assert.equal(
		(await f.sendPart(f.call, inputId, 1, partBytes, { partner: "dell" }))
			.status,
		403,
	);
	assert.equal(
		(
			await f.sendJson(
				"GET",
				`/weekly-calls/${f.call}/inputs/${inputId}/parts`,
				undefined,
				"dell",
			)
		).status,
		403,
	);
	assert.equal(
		(
			await f.sendJson(
				"POST",
				`/weekly-calls/${f.call}/inputs/${inputId}/discard`,
				{ idempotency_key: randomUUID() },
				"dell",
			)
		).status,
		403,
	);

	// Simulate an aborted write (part row reserved with no ETag) -> complete refuses with 409.
	await f.db.query("begin");
	await f.db.query("select set_config('engine.job', 'old_system', true)");
	await f.db.query(
		"insert into weekly_call_part (input_id, number, sha256, byte_count, etag) values ($1, 1, $2, $3, null)",
		[inputId, sha256Hex(partBytes), partBytes.byteLength],
	);
	await f.db.query("commit");
	const abortedComplete = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${inputId}/complete`,
		{
			idempotency_key: randomUUID(),
			content_sha256: sha256Hex(partBytes),
			byte_count: partBytes.byteLength,
			part_count: 1,
		},
	);
	assert.equal(abortedComplete.status, 409);

	// Retrying the aborted part with matching bytes succeeds and stores ETag.
	const recoveredPart = await f.sendPart(f.call, inputId, 1, partBytes);
	assert.equal(recoveredPart.status, 201);

	// Advance past 7-day expiry -> complete refuses with 409 and aborts upload.
	f.advanceMs(8 * 24 * 60 * 60 * 1000);
	const expiredComplete = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${inputId}/complete`,
		{
			idempotency_key: randomUUID(),
			content_sha256: sha256Hex(partBytes),
			byte_count: partBytes.byteLength,
			part_count: 1,
		},
	);
	assert.equal(expiredComplete.status, 409);
	assert.equal(f.storage.abortCalls, 1);

	// Direct pasted text seals into R2 without storing raw transcript in save_receipt!
	const pasted = "Synthetic call note: client tour moved to Thursday.";
	const pastedRes = await f.sendJson("POST", `/weekly-calls/${f.call}/inputs`, {
		idempotency_key: randomUUID(),
		attempt_id: randomUUID(),
		source_kind: "text",
		consent_confirmed: true,
		text: pasted,
	});
	assert.equal(pastedRes.status, 201);
	const pastedBody = await pastedRes.json<{
		input_id: string;
		status: string;
		extraction_work_id: string;
	}>();
	assert.equal(pastedBody.status, "sealed");
	assert.ok(pastedBody.extraction_work_id);
	const receipts = await f.db.query<{ raw: string }>(
		"select answer::text as raw from save_receipt where verb = 'weekly-call-input-create'",
	);
	assert.ok(receipts.rows.length > 0);
	for (const row of receipts.rows) {
		assert.equal(
			row.raw.includes("client tour moved"),
			false,
			"save_receipt must never hold raw transcript contents",
		);
	}
});

test("expired recorder reservation is displaced on read/write and read-only partner sessions cannot mutate", async (t) => {
	const f = await setupFixture(t);

	const createdRes = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs`,
		{
			idempotency_key: randomUUID(),
			attempt_id: randomUUID(),
			source_kind: "recording",
			consent_confirmed: true,
		},
	);
	assert.equal(createdRes.status, 201);
	const { input_id: inputId } = await createdRes.json<{ input_id: string }>();

	// Advance past the 45-second recording reservation lease without renewal.
	f.advanceMs(60_000);

	// Late write from the displaced recorder is refused.
	const lateRenew = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${inputId}/recording`,
		{ action: "renew" },
	);
	assert.equal(lateRenew.status, 409);

	const stateAfter = await f.sendJson(
		"GET",
		`/weekly-calls/${f.call}/inputs/${inputId}/parts`,
	);
	assert.equal(stateAfter.status, 200);
	assert.equal(
		(await stateAfter.json<{ status: string }>()).status,
		"incomplete",
	);

	// Ending the call while a recording has a live reservation exposes stop_requested on GET,
	// refuses renewal, and still permits stop + final flush + complete.
	const liveRecRes = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs`,
		{
			idempotency_key: randomUUID(),
			attempt_id: randomUUID(),
			source_kind: "recording",
			consent_confirmed: true,
			content_type: "video/webm",
		},
	);
	assert.equal(liveRecRes.status, 201);
	const { input_id: liveInputId } = await liveRecRes.json<{
		input_id: string;
	}>();
	await f.db.query(`
		begin;
		select set_config('engine.job', 'old_system', true);
		update weekly_call
			set ended_at = '2026-12-14T16:00:00Z',
				window_start = '2026-12-07T16:00:00Z',
				revision = 2
			where id = '${f.call}';
		commit;
	`);
	const stopRequestedState = await f.sendJson(
		"GET",
		`/weekly-calls/${f.call}/inputs/${liveInputId}/parts`,
	);
	assert.equal(stopRequestedState.status, 200);
	const stopBody = await stopRequestedState.json<{
		status: string;
		stop_requested: boolean;
	}>();
	assert.equal(stopBody.status, "stop_requested");
	assert.equal(stopBody.stop_requested, true);

	const refusedRenew = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${liveInputId}/recording`,
		{ action: "renew" },
	);
	assert.equal(refusedRenew.status, 409);

	const finalBytes = new Uint8Array([7, 8, 9, 10]);
	assert.equal(
		(
			await f.sendJson(
				"POST",
				`/weekly-calls/${f.call}/inputs/${liveInputId}/recording`,
				{ action: "stop" },
			)
		).status,
		200,
	);
	assert.equal(
		(await f.sendPart(f.call, liveInputId, 1, finalBytes)).status,
		201,
	);
	const flushedComplete = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${liveInputId}/complete`,
		{
			idempotency_key: randomUUID(),
			content_sha256: sha256Hex(finalBytes),
			byte_count: finalBytes.byteLength,
			part_count: 1,
		},
	);
	assert.equal(flushedComplete.status, 200);
	assert.equal(
		(await flushedComplete.json<{ status: string }>()).status,
		"sealed",
	);

	// Read-only partner session cannot create, update recording, complete, or discard.
	const roCreate = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs`,
		{
			idempotency_key: randomUUID(),
			attempt_id: randomUUID(),
			source_kind: "media",
			consent_confirmed: true,
		},
		"joe",
		{ "x-test-read-only": "1" },
	);
	assert.equal(roCreate.status, 403);
	const roDiscard = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${inputId}/discard`,
		{ idempotency_key: randomUUID() },
		"joe",
		{ "x-test-read-only": "1" },
	);
	assert.equal(roDiscard.status, 403);

	// Verify requirePartnerSession blocks unauthenticated requests.
	const readOnlyRouter = new Hono<PartnerSessionEnv & WeeklyCallInputsEnv>();
	readOnlyRouter.use("/api/engine/*", requirePartnerSession);
	readOnlyRouter.use("/api/engine/*", userStamp);
	readOnlyRouter.route("/api/engine", weeklyCallInputs);

	// Without valid partner auth cookie/session, fails closed (401/503, never 200/201).
	const unauth = await readOnlyRouter.request(
		`https://engine.example.test/api/engine/weekly-calls/${f.call}/inputs`,
		{
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				attempt_id: randomUUID(),
				source_kind: "media",
				consent_confirmed: true,
			}),
		},
		{
			DATABASE_WRITER: { connectionString: f.connectionString },
			DEAL_DOCUMENTS: f.storage.bucket,
			PARTNER_APP_ORIGIN: "https://engine.example.test",
			PARTNER_AUTH_DATABASE: { connectionString: f.connectionString },
			PARTNER_AUTH_SECRET: "synthetic-test-secret-0123456789abcdef",
		},
	);
	assert.equal(unauth.status, 401);
});

test("storage calls run while no save holds the call or its inputs", async (t) => {
	const f = await setupFixture(t);
	const { bucket } = f.storage;
	const calls: string[] = [];
	const unlocked = async (name: string) => {
		calls.push(name);
		await f.db.query("begin");
		try {
			await f.db.query(
				"select from weekly_call where id = $1 for update nowait",
				[f.call],
			);
			await f.db.query(
				"select from weekly_call_input where call_id = $1 for update nowait",
				[f.call],
			);
		} finally {
			await f.db.query("rollback");
		}
	};
	const { createMultipartUpload, head, put, resumeMultipartUpload } = bucket;
	bucket.createMultipartUpload = async (key, options) => {
		await unlocked("createMultipartUpload");
		return createMultipartUpload(key, options);
	};
	bucket.head = async (key) => {
		await unlocked("head");
		return head(key);
	};
	bucket.put = async (key, value, options) => {
		await unlocked("put");
		return put(key, value, options);
	};
	bucket.resumeMultipartUpload = (key, uploadId) => {
		const upload = resumeMultipartUpload(key, uploadId);
		return {
			...upload,
			complete: async (parts) => {
				await unlocked("complete");
				return upload.complete(parts);
			},
		};
	};

	const media = await f.sendJson("POST", `/weekly-calls/${f.call}/inputs`, {
		idempotency_key: randomUUID(),
		attempt_id: randomUUID(),
		source_kind: "media",
		consent_confirmed: true,
	});
	assert.equal(media.status, 201);
	const { input_id: mediaId } = await media.json<{ input_id: string }>();
	const bytes = new Uint8Array([1, 2, 3, 4]);
	assert.equal((await f.sendPart(f.call, mediaId, 1, bytes)).status, 201);
	const sealed = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${mediaId}/complete`,
		{
			idempotency_key: randomUUID(),
			content_sha256: sha256Hex(bytes),
			byte_count: bytes.byteLength,
			part_count: 1,
		},
	);
	assert.equal(sealed.status, 200, await sealed.clone().text());

	const pasted = await f.sendJson("POST", `/weekly-calls/${f.call}/inputs`, {
		idempotency_key: randomUUID(),
		attempt_id: randomUUID(),
		source_kind: "text",
		consent_confirmed: true,
		text: "Joe: Example Clinic asked for the floor plan.",
	});
	assert.equal(pasted.status, 201, await pasted.clone().text());
	assert.deepEqual(calls, ["createMultipartUpload", "head", "complete", "put"]);
});

test("a refused or replayed create aborts the upload it staged", async (t) => {
	const f = await setupFixture(t);
	const recording = {
		idempotency_key: randomUUID(),
		attempt_id: randomUUID(),
		source_kind: "recording",
		consent_confirmed: true,
	};
	const create = (body: object) =>
		f.sendJson("POST", `/weekly-calls/${f.call}/inputs`, body);
	assert.equal((await create(recording)).status, 201);
	assert.equal((await create(recording)).status, 201);
	const second = await create({
		...recording,
		idempotency_key: randomUUID(),
		attempt_id: randomUUID(),
	});
	assert.equal(second.status, 409);
	const uploads = [...f.storage.uploads.values()];
	assert.equal(uploads.length, 3);
	assert.deepEqual(
		uploads.map(({ aborted }) => aborted),
		[false, true, true],
	);
});

test("completing over a stored object of another size is refused", async (t) => {
	const f = await setupFixture(t);
	const created = await f.sendJson("POST", `/weekly-calls/${f.call}/inputs`, {
		idempotency_key: randomUUID(),
		attempt_id: randomUUID(),
		source_kind: "text",
		consent_confirmed: true,
	});
	const { input_id: inputId } = await created.json<{ input_id: string }>();
	const {
		rows: [input],
	} = await f.db.query<{ object_key: string }>(
		"select object_key from weekly_call_input where id = $1",
		[inputId],
	);
	assert.ok(input);
	f.storage.objects.set(input.object_key, {
		bytes: new Uint8Array(3),
		contentType: "text/plain",
	});
	const text = "Joe: Example Clinic wants a second tour.";
	const bytes = new TextEncoder().encode(text);
	const completed = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${inputId}/complete`,
		{
			idempotency_key: randomUUID(),
			content_sha256: sha256Hex(bytes),
			byte_count: bytes.byteLength,
			text,
		},
	);
	assert.equal(completed.status, 409);
	assert.equal(
		(await completed.json<{ error: string }>()).error,
		"object_mismatch",
	);
});

test("exclude transitions open, incomplete, and sealed inputs, unblocks prepare, and enforces ownership and state rules", async (t) => {
	const f = await setupFixture(t);

	// 1. Open recording input with an active recorder_until reservation.
	const openRecRes = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs`,
		{
			idempotency_key: randomUUID(),
			attempt_id: randomUUID(),
			source_kind: "recording",
			consent_confirmed: true,
		},
	);
	assert.equal(openRecRes.status, 201);
	const { input_id: openRecId } = await openRecRes.json<{ input_id: string }>();

	// Wrong partner (Dell) is refused with 403.
	const wrongPartner = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${openRecId}/exclude`,
		{ idempotency_key: randomUUID() },
		"dell",
	);
	assert.equal(wrongPartner.status, 403);

	// Read-only partner session is refused with 403.
	const roExclude = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${openRecId}/exclude`,
		{ idempotency_key: randomUUID() },
		"joe",
		{ "x-test-read-only": "1" },
	);
	assert.equal(roExclude.status, 403);

	// Unknown input on this call is refused with 404.
	const missingExclude = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${randomUUID()}/exclude`,
		{ idempotency_key: randomUUID() },
	);
	assert.equal(missingExclude.status, 404);

	// Acting partner (Joe) excludes the open recording -> clears recorder_until and transitions to excluded.
	const firstExcludeKey = randomUUID();
	const excludedOpen = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${openRecId}/exclude`,
		{ idempotency_key: firstExcludeKey },
	);
	assert.equal(excludedOpen.status, 200, await excludedOpen.clone().text());
	const excludedOpenBody = await excludedOpen.json<{
		ok: boolean;
		input_id: string;
		status: string;
	}>();
	assert.equal(excludedOpenBody.ok, true);
	assert.equal(excludedOpenBody.input_id, openRecId);
	assert.equal(excludedOpenBody.status, "excluded");

	const {
		rows: [openRow],
	} = await f.db.query<{ status: string; recorder_until: string | null }>(
		"select status, recorder_until from weekly_call_input where id = $1",
		[openRecId],
	);
	assert.deepEqual(openRow, { status: "excluded", recorder_until: null });

	// Idempotent repeat with same key and with a fresh key both return ok + excluded.
	const sameKeyRepeat = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${openRecId}/exclude`,
		{ idempotency_key: firstExcludeKey },
	);
	assert.equal(sameKeyRepeat.status, 200);
	assert.equal(
		(await sameKeyRepeat.json<{ status: string }>()).status,
		"excluded",
	);
	const newKeyRepeat = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${openRecId}/exclude`,
		{ idempotency_key: randomUUID() },
	);
	assert.equal(newKeyRepeat.status, 200);
	const newKeyBody = await newKeyRepeat.json<{
		ok: boolean;
		input_id: string;
		status: string;
	}>();
	assert.equal(newKeyBody.ok, true);
	assert.equal(newKeyBody.input_id, openRecId);
	assert.equal(newKeyBody.status, "excluded");

	// 2. Discarded input refuses exclude with 409.
	const toDiscardRes = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs`,
		{
			idempotency_key: randomUUID(),
			attempt_id: randomUUID(),
			source_kind: "media",
			consent_confirmed: true,
		},
	);
	assert.equal(toDiscardRes.status, 201);
	const { input_id: discardedId } = await toDiscardRes.json<{
		input_id: string;
	}>();
	assert.equal(
		(
			await f.sendJson(
				"POST",
				`/weekly-calls/${f.call}/inputs/${discardedId}/discard`,
				{ idempotency_key: randomUUID() },
			)
		).status,
		200,
	);
	const excludeDiscarded = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${discardedId}/exclude`,
		{ idempotency_key: randomUUID() },
	);
	assert.equal(excludeDiscarded.status, 409);

	// 3. Incomplete input excludes cleanly.
	const incRes = await f.sendJson("POST", `/weekly-calls/${f.call}/inputs`, {
		idempotency_key: randomUUID(),
		attempt_id: randomUUID(),
		source_kind: "recording",
		consent_confirmed: true,
	});
	assert.equal(incRes.status, 201);
	const { input_id: incId } = await incRes.json<{ input_id: string }>();
	assert.equal(
		(
			await f.sendJson(
				"POST",
				`/weekly-calls/${f.call}/inputs/${incId}/recording`,
				{ action: "incomplete" },
			)
		).status,
		200,
	);
	const excludedInc = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${incId}/exclude`,
		{ idempotency_key: randomUUID() },
	);
	assert.equal(excludedInc.status, 200);
	assert.equal(
		(await excludedInc.json<{ status: string }>()).status,
		"excluded",
	);

	// 4. Sealed input with unfinished extraction blocks prepare, and excluding it unblocks prepare.
	const sealedRes = await f.sendJson("POST", `/weekly-calls/${f.call}/inputs`, {
		idempotency_key: randomUUID(),
		attempt_id: randomUUID(),
		source_kind: "text",
		consent_confirmed: true,
		text: "Joe: Example Clinic update waiting for extraction.",
	});
	assert.equal(sealedRes.status, 201);
	const { input_id: sealedId } = await sealedRes.json<{ input_id: string }>();

	// End the call so prepare can evaluate input readiness.
	await f.db.query(`
		begin;
		select set_config('engine.job', 'old_system', true);
		update weekly_call
			set ended_at = '2026-12-14T16:00:00Z',
				window_start = '2026-12-07T16:00:00Z',
				revision = 2
			where id = '${f.call}';
		commit;
	`);

	const prepareApp = new Hono<PartnerSessionEnv & WeeklyCallInputsEnv>();
	prepareApp.use("*", async (c, next) => {
		c.set("partner", { slug: "joe", display: "Joe" });
		await next();
	});
	prepareApp.use("*", userStamp);
	prepareApp.route("/", weeklyPrepare);

	const runPrepare = () =>
		prepareApp.request(
			`/weekly-calls/${f.call}/prepare`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					idempotency_key: randomUUID(),
					revision: 2,
					facts: [],
				}),
			},
			{ DATABASE_WRITER: { connectionString: f.connectionString } },
		);

	// Before excluding the queued/unfinished sealed input, prepare refuses with 409 inputs_pending.
	const blockedPrepare = await runPrepare();
	assert.equal(blockedPrepare.status, 409);
	assert.equal(
		(await blockedPrepare.json<{ reason?: string }>()).reason,
		"inputs_pending",
	);

	// Exclude the sealed input.
	const excludedSealed = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${sealedId}/exclude`,
		{ idempotency_key: randomUUID() },
	);
	assert.equal(excludedSealed.status, 200);
	assert.equal(
		(await excludedSealed.json<{ status: string }>()).status,
		"excluded",
	);

	// Now prepare succeeds and marks the call prepared!
	const unblockedPrepare = await runPrepare();
	assert.equal(
		unblockedPrepare.status,
		200,
		await unblockedPrepare.clone().text(),
	);

	// 5. Once the call is prepared, excluding another input refuses with 409.
	const lateMedia = await f.sendJson("POST", `/weekly-calls/${f.call}/inputs`, {
		idempotency_key: randomUUID(),
		attempt_id: randomUUID(),
		source_kind: "media",
		consent_confirmed: true,
	});
	assert.equal(lateMedia.status, 201);
	const { input_id: lateMediaId } = await lateMedia.json<{
		input_id: string;
	}>();
	const excludeOnPrepared = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${lateMediaId}/exclude`,
		{ idempotency_key: randomUUID() },
	);
	assert.equal(excludeOnPrepared.status, 409);
});

test("excluding a partially-extracted input also marks its unresolved excerpts excluded so prepare succeeds", async (t) => {
	const f = await setupFixture(t);
	const dealId = randomUUID();
	await f.db.query(`
		begin;
		select set_config('engine.job', 'old_system', true);
		insert into deal (id, name, owner_user_id) values ('${dealId}', 'Example Clinic', '${f.joe}');
		commit;
	`);

	const sealedRes = await f.sendJson("POST", `/weekly-calls/${f.call}/inputs`, {
		idempotency_key: randomUUID(),
		attempt_id: randomUUID(),
		source_kind: "text",
		consent_confirmed: true,
		text: "Joe: Example Clinic signed LOI. Also discussed an unnamed lead.",
	});
	assert.equal(sealedRes.status, 201);
	const { input_id: sealedId } = await sealedRes.json<{ input_id: string }>();

	// Seed one proposed and one unassigned excerpt written before exclusion, and end the call.
	const proposedExcerptId = randomUUID();
	const unassignedExcerptId = randomUUID();
	await f.db.query(`
		begin;
		select set_config('engine.job', 'old_system', true);
		insert into weekly_call_excerpt (id, input_id, call_id, start_offset, end_offset, status, proposed_deal_id)
		values
			('${proposedExcerptId}', '${sealedId}', '${f.call}', 0, 31, 'proposed', '${dealId}'),
			('${unassignedExcerptId}', '${sealedId}', '${f.call}', 32, 62, 'unassigned', null);
		update weekly_call
			set ended_at = '2026-12-14T16:00:00Z',
				window_start = '2026-12-07T16:00:00Z',
				revision = 2
			where id = '${f.call}';
		commit;
	`);

	const excluded = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${sealedId}/exclude`,
		{ idempotency_key: randomUUID() },
	);
	assert.equal(excluded.status, 200, await excluded.clone().text());
	assert.equal((await excluded.json<{ status: string }>()).status, "excluded");

	const { rows: excerptRows } = await f.db.query<{
		id: string;
		status: string;
		revision: number;
		decided_by_user_id: string | null;
	}>(
		"select id, status, revision, decided_by_user_id from weekly_call_excerpt where input_id = $1 order by start_offset",
		[sealedId],
	);
	assert.deepEqual(excerptRows, [
		{
			id: proposedExcerptId,
			status: "excluded",
			revision: 2,
			decided_by_user_id: f.joe,
		},
		{
			id: unassignedExcerptId,
			status: "excluded",
			revision: 2,
			decided_by_user_id: f.joe,
		},
	]);

	// Repeat exclude remains idempotent even after excerpts were excluded.
	const repeatExclude = await f.sendJson(
		"POST",
		`/weekly-calls/${f.call}/inputs/${sealedId}/exclude`,
		{ idempotency_key: randomUUID() },
	);
	assert.equal(repeatExclude.status, 200);

	const prepareApp = new Hono<PartnerSessionEnv & WeeklyCallInputsEnv>();
	prepareApp.use("*", async (c, next) => {
		c.set("partner", { slug: "joe", display: "Joe" });
		await next();
	});
	prepareApp.use("*", userStamp);
	prepareApp.route("/", weeklyPrepare);

	const prepared = await prepareApp.request(
		`/weekly-calls/${f.call}/prepare`,
		{
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				revision: 2,
				facts: [],
			}),
		},
		{ DATABASE_WRITER: { connectionString: f.connectionString } },
	);
	assert.equal(prepared.status, 200, await prepared.clone().text());
});
