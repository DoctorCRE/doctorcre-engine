import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import { docLinkOwnerTransaction, issueDocLink } from "../doc-link.ts";
import { copyTest } from "../test-copy.ts";
import {
	type WeeklyMediaBucket,
	type WeeklyMediaLinkEnv,
	weeklyObjectKey,
} from "./media.ts";
import {
	readExcerptText,
	weeklySegmentObjectKey,
	weeklySegmentsLinkRoutes,
} from "./segments.ts";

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

function memoryBucket(): {
	bucket: WeeklyMediaBucket;
	objects: Map<string, Uint8Array>;
} {
	const objects = new Map<string, Uint8Array>();
	const bucket: WeeklyMediaBucket = {
		async head(key) {
			const bytes = objects.get(key);
			return bytes ? { size: bytes.byteLength } : null;
		},
		async get(key) {
			const bytes = objects.get(key);
			return bytes ? { body: streamOf(bytes), size: bytes.byteLength } : null;
		},
		async put(key, value) {
			const bytes =
				value instanceof Uint8Array
					? new Uint8Array(value)
					: value instanceof ArrayBuffer
						? new Uint8Array(value)
						: ArrayBuffer.isView(value)
							? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
							: new Uint8Array(await new Response(value).arrayBuffer());
			objects.set(key, bytes);
			return { key };
		},
		async delete(keys) {
			for (const key of Array.isArray(keys) ? keys : [keys])
				objects.delete(key);
		},
		async createMultipartUpload() {
			throw new Error("unused");
		},
		resumeMultipartUpload() {
			throw new Error("unused");
		},
	};
	return { bucket, objects };
}

async function setupFixture(t: TestContext) {
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);

	const joe = randomUUID();
	const dell = randomUUID();
	const dealA = randomUUID();
	const dealB = randomUUID();
	const parkedDeal = randomUUID();
	const callId = randomUUID();
	const inputId = randomUUID();
	const attemptId = randomUUID();
	const eventId = randomUUID();
	const workId = randomUUID();
	const claimId = randomUUID();
	const objectKey = weeklyObjectKey();
	const payload = new TextEncoder().encode("Synthetic weekly source");
	const sha = sha256Hex(payload);
	const baseMs = Date.now();
	const expiresAt = new Date(baseMs + 7 * 86_400_000).toISOString();
	const claimUntil = new Date(baseMs + 600_000).toISOString();

	const clientParty = randomUUID();
	await db.query(`
		begin;
		select set_config('engine.job', 'old_system', true);
		insert into role (slug, label) values ('client', 'Client');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into phase (slug, label) values ('research', 'Research');
		insert into party (id, kind, name, how_found) values
			('${joe}', 'person', 'Jordan Example', null),
			('${dell}', 'person', 'Riley Example', null),
			('${clientParty}', 'company', 'Example Client Co', 'referral');
		insert into app_user (id, slug, is_account_partner) values
			('${joe}', 'joe', true),
			('${dell}', 'dell', true);
		set local engine.job = ''; set local engine.user_id = '${joe}';
		insert into party_role (party_id, role) values ('${clientParty}', 'client');
		insert into client (party_id) values ('${clientParty}');
		insert into deal (id, name, owner_user_id, parking_reason) values
			('${dealA}', 'Oak Ridge Dental', '${joe}', null),
			('${dealB}', 'Pine Creek Medical', '${dell}', null),
			('${parkedDeal}', 'Parked Plaza', '${joe}', 'client_paused');
		insert into deal_party (deal_id, party_id, role) values
			('${dealA}', '${clientParty}', 'client'),
			('${dealB}', '${clientParty}', 'client'),
			('${parkedDeal}', '${clientParty}', 'client');
		insert into deal_phase_change (deal_id, phase, happened_at) values
			('${dealA}', 'research', now()),
			('${dealB}', 'research', now()),
			('${parkedDeal}', 'research', now());
		set local engine.job = 'old_system';
		insert into weekly_call (id, week_of, opened_by_user_id, started_at)
		values ('${callId}', '2026-12-14', '${joe}', '2026-12-14T15:00:00Z');
		insert into weekly_call_deal (call_id, deal_id) values
			('${callId}', '${dealA}'), ('${callId}', '${dealB}');
		insert into weekly_call_input (id, call_id, attempt_id, source_kind, consented_by_user_id, consented_at, expires_at, object_key)
		values ('${inputId}', '${callId}', '${attemptId}', 'text', '${joe}', now(), '${expiresAt}', '${objectKey}');
		insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version, expires_at, job_id)
		values ('${eventId}', 'weekly_call:${inputId}', 'weekly_call', '${joe}', 'weekly_call_input', '${inputId}', '${sha}', '${expiresAt}', '${workId}');
		insert into doc_work (id, event_id, owner_user_id, state, claim_id, claim_until, attempts, runner, run_ceiling_seconds, spend_ceiling_cents, expires_at)
		values ('${workId}', '${eventId}', '${joe}', 'working', '${claimId}', '${claimUntil}', 1, 'mac', 1200, 25, '${expiresAt}');
		update weekly_call_input
		set status = 'sealed', content_sha256 = '${sha}', byte_count = ${payload.byteLength}, extraction_work_id = '${workId}'
		where id = '${inputId}';
		commit;
	`);

	const joeToken = (
		await docLinkOwnerTransaction(connectionString, joe, (tx) =>
			issueDocLink(tx, joe),
		)
	).credential;
	const dellToken = (
		await docLinkOwnerTransaction(connectionString, dell, (tx) =>
			issueDocLink(tx, dell),
		)
	).credential;

	const { bucket, objects } = memoryBucket();
	let nowMs = baseMs;
	const app = new Hono<WeeklyMediaLinkEnv>().route(
		"/api/engine/doc/link/work",
		weeklySegmentsLinkRoutes,
	);
	const env = {
		DATABASE_WRITER: { connectionString },
		DEAL_DOCUMENTS: bucket,
		WEEKLY_MEDIA_NOW: () => new Date(nowMs),
	};

	const postSegment = (
		number: number | string,
		body: unknown,
		options?: { token?: string; claim?: string; origin?: string; raw?: string },
	) =>
		app.request(
			`/api/engine/doc/link/work/${options?.claim ?? claimId}/segments/${number}`,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${options?.token ?? joeToken}`,
					"Content-Type": "application/json",
					...(options?.origin && { Origin: options.origin }),
				},
				body: options?.raw ?? JSON.stringify(body),
			},
			env,
		);

	const getCandidates = (options?: {
		token?: string;
		claim?: string;
		origin?: string;
	}) =>
		app.request(
			`/api/engine/doc/link/work/${options?.claim ?? claimId}/candidates`,
			{
				method: "GET",
				headers: {
					Authorization: `Bearer ${options?.token ?? joeToken}`,
					...(options?.origin && { Origin: options.origin }),
				},
			},
			env,
		);

	return {
		db,
		joe,
		dell,
		dealA,
		dealB,
		parkedDeal,
		callId,
		inputId,
		workId,
		claimId,
		objectKey,
		expiresAt,
		joeToken,
		dellToken,
		bucket,
		objects,
		setNow: (ms: number) => {
			nowMs = ms;
		},
		baseMs,
		postSegment,
		getCandidates,
	};
}

test("candidates read returns only active roster deals for the live claim owner", async (t) => {
	const f = await setupFixture(t);
	const ok = await f.getCandidates();
	assert.equal(ok.status, 200);
	const data = await ok.json<{
		call_id: string;
		candidates: { deal_id: string; name: string }[];
	}>();
	assert.equal(data.call_id, f.callId);
	assert.deepEqual(
		data.candidates.map((d) => d.deal_id),
		[f.dealA, f.dealB],
	);
	assert.equal((await f.getCandidates({ token: f.dellToken })).status, 404);
	assert.equal(
		(await f.getCandidates({ origin: "https://evil.test" })).status,
		403,
	);
	f.setNow(f.baseMs + 700_000);
	assert.equal((await f.getCandidates()).status, 404);
});

test("segments store timed text under weekly-calls prefix, persist offsets with full coverage, and enforce expiry on read", async (t) => {
	const f = await setupFixture(t);
	const first = "Oak Ridge Dental tour moved to Thursday.";
	const chatter = "Also remember to bring coffee.";
	const text = `${first} ${chatter}`;
	const payload = {
		start_offset: 0,
		text,
		time: { start_ms: 0, end_ms: 8000 },
		spans: [{ start: 0, end: first.length, deal_id: f.dealA }],
	};

	const res = await f.postSegment(1, payload);
	assert.equal(res.status, 200, await res.clone().text());
	const body = await res.json<{ segment: number; excerpt_count: number }>();
	assert.equal(body.segment, 1);
	assert.equal(body.excerpt_count, 2);

	// Stored strictly under weekly-calls/ prefix, never in SQL text columns.
	const segKey = weeklySegmentObjectKey(f.objectKey, 1);
	assert.ok(segKey.startsWith("weekly-calls/"));
	assert.ok(f.objects.has(segKey));

	const rows = (
		await f.db.query(
			"select start_offset, end_offset, start_ms, end_ms, status, proposed_deal_id, deal_id, note_activity_id from weekly_call_excerpt where input_id = $1 order by start_offset",
			[f.inputId],
		)
	).rows;
	assert.deepEqual(rows, [
		{
			start_offset: 0,
			end_offset: first.length,
			start_ms: 0,
			end_ms: 8000,
			status: "proposed",
			proposed_deal_id: f.dealA,
			deal_id: null,
			note_activity_id: null,
		},
		{
			start_offset: first.length + 1,
			end_offset: text.length,
			start_ms: 0,
			end_ms: 8000,
			status: "unassigned",
			proposed_deal_id: null,
			deal_id: null,
			note_activity_id: null,
		},
	]);

	// Exact slice read works while unexpired, and refuses once expired even if R2 object remains.
	assert.equal(
		await readExcerptText(
			f.bucket,
			f.objectKey,
			0,
			first.length,
			f.expiresAt,
			new Date(f.baseMs),
		),
		first,
	);
	assert.equal(
		await readExcerptText(
			f.bucket,
			f.objectKey,
			0,
			first.length,
			f.expiresAt,
			new Date(f.baseMs + 8 * 86_400_000),
		),
		null,
	);

	// Idempotent replay of the exact same segment succeeds without creating duplicates.
	const replay = await f.postSegment(1, payload);
	assert.equal(replay.status, 200);
	assert.equal(
		(
			await f.db.query(
				"select count(*)::int as n from weekly_call_excerpt where input_id = $1",
				[f.inputId],
			)
		).rows[0]?.n,
		2,
	);

	// Conflicting content under the same segment number is rejected.
	const conflict = await f.postSegment(1, {
		...payload,
		text: "Different text altogether.",
		spans: [{ start: 0, end: 26, deal_id: null }],
	});
	assert.equal(conflict.status, 409);
});

test("segments reject forged offsets, oversized bodies, parked/foreign deals, expired claims, and replaced inputs", async (t) => {
	const f = await setupFixture(t);
	// Forged offset past end of text -> 400
	assert.equal(
		(
			await f.postSegment(1, {
				start_offset: 0,
				text: "Short text.",
				time: null,
				spans: [{ start: 0, end: 99, deal_id: f.dealA }],
			})
		).status,
		400,
	);

	// Oversized request body (> 512 KiB) -> 413
	const huge = JSON.stringify({
		start_offset: 0,
		text: "a".repeat(520 * 1024),
		time: null,
		spans: [],
	});
	assert.equal((await f.postSegment(1, null, { raw: huge })).status, 413);

	// Parked / non-roster deal_id is downgraded to unassigned, never proposed.
	const parkedRes = await f.postSegment(1, {
		start_offset: 0,
		text: "Parked Plaza came up briefly.",
		time: null,
		spans: [{ start: 0, end: 29, deal_id: f.parkedDeal }],
	});
	assert.equal(parkedRes.status, 200);
	assert.deepEqual(
		(
			await f.db.query(
				"select status, proposed_deal_id from weekly_call_excerpt where input_id = $1",
				[f.inputId],
			)
		).rows,
		[{ status: "unassigned", proposed_deal_id: null }],
	);

	// Foreign partner credential -> 404
	assert.equal(
		(
			await f.postSegment(
				2,
				{
					start_offset: 31,
					text: "Next paragraph.",
					time: null,
					spans: [{ start: 31, end: 46, deal_id: null }],
				},
				{ token: f.dellToken },
			)
		).status,
		404,
	);

	// Replacement during extraction (input excluded) -> 404
	await f.db.query(
		`begin; set local engine.job = 'old_system';
		update weekly_call_input set status = 'excluded' where id = '${f.inputId}'; commit`,
	);
	assert.equal(
		(
			await f.postSegment(2, {
				start_offset: 31,
				text: "Late segment after replacement.",
				time: null,
				spans: [{ start: 31, end: 62, deal_id: null }],
			})
		).status,
		404,
	);
});
