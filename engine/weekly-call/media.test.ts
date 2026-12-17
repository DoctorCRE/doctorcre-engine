import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import { type AttachmentEnv, attachmentFiles } from "../attachments.ts";
import { readStoredDocumentBytes } from "../deals/document-files.ts";
import { docLinkOwnerTransaction, issueDocLink } from "../doc-link.ts";
import { nextTransaction } from "../next-connection.ts";
import { userStamp } from "../next-door.ts";
import { copyTest } from "../test-copy.ts";
import {
	findClaimedWeeklySource,
	isWeeklyObjectKey,
	readClaimedWeeklyMedia,
	WEEKLY_MEDIA_PREFIX,
	type WeeklyMediaBucket,
	weeklyMediaLinkRoutes,
	weeklyObjectExpired,
	weeklyObjectKey,
} from "./media.ts";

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

type StoredEntry = {
	bytes: Uint8Array;
	contentType: string;
	createdAtMs: number;
};

// Disposable bucket supporting prefix lifecycle expiry without touching production R2.
function createDisposableBucket(lifecycleRule?: {
	prefix: string;
	maxAgeMs: number;
}) {
	const objects = new Map<string, StoredEntry>();
	let nowMs = Date.parse("2026-12-14T16:00:00.000Z");

	const sweepExpired = () => {
		if (!lifecycleRule) return;
		for (const [key, entry] of objects) {
			if (
				key.startsWith(lifecycleRule.prefix) &&
				nowMs - entry.createdAtMs >= lifecycleRule.maxAgeMs
			) {
				objects.delete(key);
			}
		}
	};

	const bucket: WeeklyMediaBucket = {
		async head(key) {
			sweepExpired();
			const entry = objects.get(key);
			return entry
				? {
						size: entry.bytes.byteLength,
						httpMetadata: { contentType: entry.contentType },
					}
				: null;
		},
		async get(key) {
			sweepExpired();
			const entry = objects.get(key);
			return entry
				? {
						body: streamOf(entry.bytes),
						size: entry.bytes.byteLength,
						httpMetadata: { contentType: entry.contentType },
					}
				: null;
		},
		async put(key, value, options) {
			sweepExpired();
			if (options?.onlyIf?.etagDoesNotMatch === "*" && objects.has(key)) {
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
			if (options?.sha256 && sha256Hex(bytes) !== options.sha256) {
				throw new Error("R2 checksum mismatch (10037)");
			}
			objects.set(key, {
				bytes,
				contentType:
					options?.httpMetadata?.contentType ?? "application/octet-stream",
				createdAtMs: nowMs,
			});
			return { key };
		},
		async delete(keys) {
			for (const key of Array.isArray(keys) ? keys : [keys]) {
				objects.delete(key);
			}
		},
		async createMultipartUpload() {
			throw new Error("Not used in media reader tests");
		},
		resumeMultipartUpload() {
			throw new Error("Not used in media reader tests");
		},
	};

	return {
		bucket,
		objects,
		advanceMs(delta: number) {
			nowMs += delta;
			sweepExpired();
		},
		now: () => new Date(nowMs),
	};
}

async function setupFixture(t: TestContext) {
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);

	const joe = randomUUID();
	const dell = randomUUID();
	const deal = randomUUID();
	const call = randomUUID();
	const input = randomUUID();
	const attempt = randomUUID();
	const eventId = randomUUID();
	const workId = randomUUID();
	const claimId = randomUUID();
	const key = weeklyObjectKey();
	const payload = new TextEncoder().encode(
		"WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nSynthetic weekly call transcript.",
	);
	const digest = sha256Hex(payload);

	const baseNowMs = Date.now();
	const consentedIso = new Date(baseNowMs).toISOString();
	const expiresIso = new Date(
		baseNowMs + 7 * 24 * 60 * 60 * 1000,
	).toISOString();
	const claimUntilIso = new Date(baseNowMs + 10 * 60 * 1000).toISOString();

	await db.query(`
		begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Jordan Example'),
			('${dell}', 'person', 'Riley Example');
		insert into app_user (id, slug, is_account_partner) values
			('${joe}', 'joe', true),
			('${dell}', 'dell', true);
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Example Clinic', '${joe}');
		insert into weekly_call (id, week_of, opened_by_user_id, started_at) values
			('${call}', '2026-12-14', '${joe}', '${consentedIso}');
		insert into weekly_call_input (
			id, call_id, attempt_id, source_kind, consented_by_user_id, consented_at, expires_at, object_key
		) values (
			'${input}', '${call}', '${attempt}', 'text', '${joe}',
			'${consentedIso}', '${expiresIso}', '${key}'
		);
		insert into doc_event (
			id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version, job_id
		) values (
			'${eventId}', 'weekly_call:${input}', 'weekly_call', '${joe}',
			'weekly_call_input', '${input}', '${digest}', '${workId}'
		);
		insert into doc_work (
			id, event_id, owner_user_id, state, claim_id, claim_until, runner, run_ceiling_seconds, spend_ceiling_cents
		) values (
			'${workId}', '${eventId}', '${joe}', 'working', '${claimId}',
			'${claimUntilIso}', 'mac', 1200, 25
		);
		update weekly_call_input
			set status = 'sealed', content_sha256 = '${digest}',
				byte_count = ${payload.byteLength}, extraction_work_id = '${workId}'
			where id = '${input}';
		commit;
	`);

	const joeLink = await docLinkOwnerTransaction(connectionString, joe, (tx) =>
		issueDocLink(tx, joe),
	);
	const dellLink = await docLinkOwnerTransaction(connectionString, dell, (tx) =>
		issueDocLink(tx, dell),
	);

	return {
		db,
		connectionString,
		joe,
		dell,
		deal,
		call,
		input,
		workId,
		claimId,
		key,
		payload,
		digest,
		baseNowMs,
		joeToken: joeLink.credential,
		dellToken: dellLink.credential,
	};
}

test("weekly object keys stay opaque under the weekly-calls prefix and enforce expiry", () => {
	const key = weeklyObjectKey();
	assert.ok(key.startsWith(WEEKLY_MEDIA_PREFIX));
	assert.equal(isWeeklyObjectKey(key), true);
	for (const bad of [
		"sha256/" + "a".repeat(64),
		"doc-questions/1234/abc",
		"weekly-calls/../sha256/abc",
		"weekly-calls/" + "A".repeat(32),
		"weekly-calls/" + "a".repeat(31),
		"weekly-calls/" + "a".repeat(33),
		"weekly-calls/sub/" + "a".repeat(32),
	]) {
		assert.equal(isWeeklyObjectKey(bad), false, bad);
	}
	assert.equal(
		weeklyObjectExpired(
			"2026-12-21T15:00:00.000Z",
			new Date("2026-12-21T14:59:59.000Z"),
		),
		false,
	);
	assert.equal(
		weeklyObjectExpired(
			"2026-12-21T15:00:00.000Z",
			new Date("2026-12-21T15:00:00.000Z"),
		),
		true,
	);
	assert.equal(
		weeklyObjectExpired("not-a-date", new Date("2026-12-14T16:00:00.000Z")),
		true,
	);
});

test("disposable bucket prefix lifecycle removes only weekly-calls objects after 7 days", async () => {
	const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
	const disposable = createDisposableBucket({
		prefix: WEEKLY_MEDIA_PREFIX,
		maxAgeMs: sevenDaysMs,
	});
	const weeklyKey = weeklyObjectKey();
	const dealDocKey = `sha256/${"b".repeat(64)}`;
	const weeklyBytes = new TextEncoder().encode("private call recording");
	const docBytes = new TextEncoder().encode("%PDF-1.7 deal document");

	await disposable.bucket.put(weeklyKey, weeklyBytes, {
		httpMetadata: { contentType: "video/webm" },
	});
	await disposable.bucket.put(dealDocKey, docBytes, {
		httpMetadata: { contentType: "application/pdf" },
	});

	disposable.advanceMs(sevenDaysMs - 1_000);
	assert.ok(await disposable.bucket.head(weeklyKey));
	assert.ok(await disposable.bucket.head(dealDocKey));

	disposable.advanceMs(1_000);
	assert.equal(await disposable.bucket.head(weeklyKey), null);
	assert.ok(
		await disposable.bucket.head(dealDocKey),
		"deal document prefix must stay intact",
	);
});

test("claim-scoped reader streams only an active owner's unexpired claim and enforces pre-lifecycle expiry", async (t) => {
	const f = await setupFixture(t);
	const disposable = createDisposableBucket();
	await disposable.bucket.put(f.key, f.payload, {
		httpMetadata: { contentType: "text/vtt; charset=utf-8" },
	});

	const activeNow = new Date(f.baseNowMs + 60_000);
	const claimed = await nextTransaction(f.connectionString, "save", (tx) =>
		findClaimedWeeklySource(tx, f.joe, f.claimId, activeNow),
	);
	assert.ok(claimed);
	assert.equal(claimed.object_key, f.key);
	assert.equal(claimed.source.input_id, f.input);
	assert.equal(claimed.source.sha256, f.digest);

	// Wrong owner gets null.
	assert.equal(
		await nextTransaction(f.connectionString, "save", (tx) =>
			findClaimedWeeklySource(tx, f.dell, f.claimId, activeNow),
		),
		null,
	);
	// Wrong claim ID gets null.
	assert.equal(
		await nextTransaction(f.connectionString, "save", (tx) =>
			findClaimedWeeklySource(tx, f.joe, randomUUID(), activeNow),
		),
		null,
	);
	// Expired claim_until gets null.
	assert.equal(
		await nextTransaction(f.connectionString, "save", (tx) =>
			findClaimedWeeklySource(
				tx,
				f.joe,
				f.claimId,
				new Date(f.baseNowMs + 11 * 60 * 1000),
			),
		),
		null,
	);

	// Direct read succeeds before expiry.
	const okRead = await readClaimedWeeklyMedia(
		disposable.bucket,
		claimed,
		activeNow,
	);
	assert.equal(okRead.status, "ok");
	const bytes = new Uint8Array(await new Response(okRead.body).arrayBuffer());
	assert.deepEqual(bytes, f.payload);

	// Even when the object still sits in R2 before lifecycle cleanup, reads fail closed after expires_at!
	const afterExpiry = new Date(f.baseNowMs + 7 * 24 * 60 * 60 * 1000 + 1_000);
	const expiredRead = await readClaimedWeeklyMedia(
		disposable.bucket,
		claimed,
		afterExpiry,
	);
	assert.equal(expiredRead.status, "expired");
	assert.ok(
		await disposable.bucket.head(f.key),
		"object still in bucket before lifecycle",
	);

	// A mutated invalid prefix key is refused before touching R2.
	const invalidKeyRead = await readClaimedWeeklyMedia(
		disposable.bucket,
		{ ...claimed, object_key: `sha256/${f.digest}` },
		activeNow,
	);
	assert.equal(invalidKeyRead.status, "invalid_key");
});

test("HTTP link source route serves only the matching owner claim and blocks foreign, browser, expired, and cookie requests", async (t) => {
	const f = await setupFixture(t);
	const disposable = createDisposableBucket();
	await disposable.bucket.put(f.key, f.payload, {
		httpMetadata: { contentType: "text/vtt; charset=utf-8" },
	});

	const route = new Hono();
	route.route("/api/engine/doc/link/work", weeklyMediaLinkRoutes);

	const env = {
		DATABASE_WRITER: { connectionString: f.connectionString },
		DEAL_DOCUMENTS: disposable.bucket,
		WEEKLY_MEDIA_NOW: () => new Date(f.baseNowMs + 60_000),
	};

	const fetchSource = (
		claim: string,
		headers: Record<string, string>,
		overrideEnv = env,
	) =>
		route.request(
			`https://engine.example.test/api/engine/doc/link/work/${claim}/source`,
			{ headers },
			overrideEnv,
		);

	// Valid owner + active claim streams exact bytes.
	const ok = await fetchSource(f.claimId, {
		Authorization: `Bearer ${f.joeToken}`,
	});
	assert.equal(ok.status, 200);
	assert.equal(ok.headers.get("cache-control"), "no-store");
	assert.equal(ok.headers.get("x-content-type-options"), "nosniff");
	assert.deepEqual(new Uint8Array(await ok.arrayBuffer()), f.payload);

	// Browser Origin refused.
	assert.equal(
		(
			await fetchSource(f.claimId, {
				Authorization: `Bearer ${f.joeToken}`,
				Origin: "https://app.doctorcre.com",
			})
		).status,
		403,
	);

	// Cookie header refused.
	assert.equal(
		(
			await fetchSource(f.claimId, {
				Authorization: `Bearer ${f.joeToken}`,
				Cookie: "__Host-doctorcre_session=bad",
			})
		).status,
		401,
	);

	// Foreign partner's Mac link cannot read Joe's claim.
	const foreign = await fetchSource(f.claimId, {
		Authorization: `Bearer ${f.dellToken}`,
	});
	assert.equal(foreign.status, 404);
	assert.equal(await foreign.text(), "");

	// Expired input returns 404 even when the object is still in the bucket.
	const expired = await fetchSource(
		f.claimId,
		{ Authorization: `Bearer ${f.joeToken}` },
		{
			...env,
			WEEKLY_MEDIA_NOW: () => new Date(f.baseNowMs + 8 * 24 * 60 * 60 * 1000),
		},
	);
	assert.equal(expired.status, 404);
	assert.equal(await expired.text(), "");

	// Displaced / completed claim returns 404.
	await f.db.query(
		`begin; select set_config('engine.job', 'old_system', true);
		update doc_work set state = 'ready', claim_id = null, claim_until = null,
			title = 'Done', why_now = 'Extracted', finished_at = now()
		where id = '${f.workId}'; commit`,
	);
	const settled = await fetchSource(f.claimId, {
		Authorization: `Bearer ${f.joeToken}`,
	});
	assert.equal(settled.status, 404);
});

test("existing deal-document file routes and prefix readers cannot read weekly-calls objects", async (t) => {
	const f = await setupFixture(t);
	const disposable = createDisposableBucket();
	await disposable.bucket.put(f.key, f.payload, {
		httpMetadata: { contentType: "video/webm" },
	});

	// Generic deal document reader with sha256/ prefix cannot resolve a weekly-calls key.
	const missingDoc = await readStoredDocumentBytes(
		{ DEAL_DOCUMENTS: disposable.bucket },
		{
			r2_bucket: "deal_documents",
			r2_key: `sha256/${f.digest}`,
			content_type: "video/webm",
			byte_size: f.payload.byteLength,
		},
	);
	assert.equal(missingDoc.status, "missing");

	// Existing attachmentFiles router cannot fetch weekly-calls media via /documents/:id or /files/:sha256.
	const app = new Hono<
		AttachmentEnv & {
			Variables: { partner: { slug: string; display: string } };
		}
	>();
	app.use("*", async (c, next) => {
		c.set("partner", { slug: "joe", display: "Joe" });
		await next();
	});
	app.use("*", userStamp);
	app.route("/", attachmentFiles);

	const env = {
		DATABASE_WRITER: { connectionString: f.connectionString },
		DEAL_DOCUMENTS: disposable.bucket,
	};

	const byInputId = await app.request(
		`https://engine.example.test/documents/${f.input}`,
		{ method: "GET" },
		env,
	);
	assert.equal(byInputId.status, 404);

	const byKeyPath = await app.request(
		`https://engine.example.test/files/${encodeURIComponent(f.key)}`,
		{ method: "GET" },
		env,
	);
	assert.equal(byKeyPath.status, 404);

	// No row in `document` was registered for the weekly call media.
	const docs = await f.db.query(
		"select id from document where r2_key like 'weekly-calls/%'",
	);
	assert.equal(docs.rows.length, 0);
});
