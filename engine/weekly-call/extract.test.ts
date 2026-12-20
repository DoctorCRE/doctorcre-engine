import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import { docLinkOwnerTransaction, issueDocLink } from "../doc-link.ts";
import { userStamp } from "../next-door.ts";
import { copyTest } from "../test-copy.ts";
import { type WeeklyCallExcerptsEnv, weeklyCallExcerpts } from "./extract.ts";
import {
	type WeeklyMediaBucket,
	type WeeklyMediaLinkEnv,
	weeklyObjectKey,
} from "./media.ts";
import { weeklySegmentsLinkRoutes } from "./segments.ts";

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

function memoryBucket() {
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

async function setupFixture(t: TestContext, { ended = false } = {}) {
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
	const baseMs = Date.now();
	const expiresAt = new Date(baseMs + 7 * 86_400_000).toISOString();
	const claimUntil = new Date(baseMs + 600_000).toISOString();

	const sentenceA = "Oak Ridge Dental tour moved to Thursday.";
	const sentenceB = "Pine Creek Medical lender needs revised drawings.";
	const chatter = "We should grab lunch after.";
	const fullText = `${sentenceA} ${sentenceB} ${chatter}`;
	const sha = sha256Hex(new TextEncoder().encode(fullText));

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
		${
			ended
				? `update weekly_call set ended_at = '2026-12-14T16:00:00Z', window_start = '2026-12-07T16:00:00Z', revision = 2, prepared_revision = 2 where id = '${callId}';`
				: ""
		}
		insert into weekly_call_deal (call_id, deal_id) values
			('${callId}', '${dealA}'), ('${callId}', '${dealB}');
		insert into weekly_call_input (id, call_id, attempt_id, source_kind, consented_by_user_id, consented_at, expires_at, object_key)
		values ('${inputId}', '${callId}', '${attemptId}', 'text', '${joe}', now(), '${expiresAt}', '${objectKey}');
		insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version, expires_at, job_id)
		values ('${eventId}', 'weekly_call:${inputId}', 'weekly_call', '${joe}', 'weekly_call_input', '${inputId}', '${sha}', '${expiresAt}', '${workId}');
		insert into doc_work (id, event_id, owner_user_id, state, claim_id, claim_until, attempts, runner, run_ceiling_seconds, spend_ceiling_cents, expires_at)
		values ('${workId}', '${eventId}', '${joe}', 'working', '${claimId}', '${claimUntil}', 1, 'mac', 1200, 25, '${expiresAt}');
		update weekly_call_input
		set status = 'sealed', content_sha256 = '${sha}', byte_count = ${Buffer.byteLength(fullText)}, extraction_work_id = '${workId}'
		where id = '${inputId}';
		commit;
	`);

	const { bucket } = memoryBucket();
	let nowMs = baseMs;
	const token = (
		await docLinkOwnerTransaction(connectionString, joe, (tx) =>
			issueDocLink(tx, joe),
		)
	).credential;

	const linkApp = new Hono<WeeklyMediaLinkEnv>().route(
		"/api/engine/doc/link/work",
		weeklySegmentsLinkRoutes,
	);
	const linkEnv = {
		DATABASE_WRITER: { connectionString },
		DEAL_DOCUMENTS: bucket,
		WEEKLY_MEDIA_NOW: () => new Date(nowMs),
	};
	const mixedEnd = sentenceA.length + 1 + sentenceB.length;
	const segRes = await linkApp.request(
		`/api/engine/doc/link/work/${claimId}/segments/1`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				start_offset: 0,
				text: fullText,
				time: { start_ms: 0, end_ms: 9000 },
				spans: [
					{ start: 0, end: mixedEnd, deal_id: null },
					{ start: mixedEnd + 1, end: fullText.length, deal_id: null },
				],
			}),
		},
		linkEnv,
	);
	assert.equal(segRes.status, 200, await segRes.clone().text());

	const excerpts = (
		await db.query<{
			id: string;
			start_offset: number;
			end_offset: number;
			status: string;
			revision: number;
		}>(
			"select id, start_offset, end_offset, status, revision from weekly_call_excerpt where input_id = $1 order by start_offset",
			[inputId],
		)
	).rows;

	const published: {
		id: string;
		topic: string;
		version: unknown;
		audience: unknown;
	}[] = [];
	const LIVE_CHANNEL = {
		getByName: () => ({
			async fetch(publish: Request) {
				const { notices } = (await publish.json()) as {
					notices: {
						id: string;
						topic: string;
						version: unknown;
						audience: unknown;
					}[];
				};
				published.push(...notices);
				return new Response(null, { status: 204 });
			},
		}),
	};

	const partnerApp = new Hono<WeeklyCallExcerptsEnv>();
	partnerApp.use("/api/engine/*", userStamp);
	partnerApp.route("/api/engine", weeklyCallExcerpts);

	const decide = async (
		excerptId: string,
		body: object,
		options?: { slug?: string; readOnly?: boolean },
	) => {
		const slug = options?.slug ?? "joe";
		const origin = "https://engine.example.test";
		const app = new Hono<WeeklyCallExcerptsEnv>();
		app.use("/api/engine/*", async (c, next) => {
			c.set("partner", { slug, display: "Example" });
			if (options?.readOnly) {
				c.set("partnerSession", { readOnly: true });
			}
			await next();
		});
		app.use("/api/engine/*", userStamp);
		app.route("/api/engine", weeklyCallExcerpts);
		return app.request(
			`${origin}/api/engine/weekly-calls/${callId}/excerpts/${excerptId}/decision`,
			{
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Cookie: "__Host-example_session=test",
					Origin: origin,
					"Sec-Fetch-Site": "same-origin",
					"x-carr-csrf": "test",
				},
				body: JSON.stringify(body),
			},
			{
				DATABASE_WRITER: { connectionString },
				DEAL_DOCUMENTS: bucket,
				LIVE_CHANNEL,
				WEEKLY_EXTRACT_NOW: () => new Date(nowMs),
				TEST_SESSION: {
					fetch: async () =>
						Response.json({
							actor: { slug, display: "Example" },
							csrf_token: "test",
						}),
				},
			},
		);
	};

	const [mixedExcerpt, chatterExcerpt] = excerpts;
	assert.ok(mixedExcerpt && chatterExcerpt);
	return {
		db,
		joe,
		dell,
		dealA,
		dealB,
		parkedDeal,
		callId,
		inputId,
		sentenceA,
		sentenceB,
		chatter,
		mixedExcerpt,
		chatterExcerpt,
		setNow: (ms: number) => {
			nowMs = ms;
		},
		baseMs,
		decide,
		published,
	};
}

test("split, confirm, and exclude file confirmed spans once and never file excluded or unresolved text", async (t) => {
	const f = await setupFixture(t, { ended: false });

	// Exclude unrelated chatter -> zero notes written.
	const exclRes = await f.decide(f.chatterExcerpt.id, {
		idempotency_key: randomUUID(),
		revision: 1,
		decision: "exclude",
	});
	assert.equal(exclRes.status, 200, await exclRes.clone().text());
	assert.equal((await f.db.query("select from activity")).rowCount, 0);

	// Split the mixed two-deal excerpt -> two unassigned excerpts, zero notes written.
	const splitAt = f.sentenceA.length + 1;
	const splitRes = await f.decide(f.mixedExcerpt.id, {
		idempotency_key: randomUUID(),
		revision: 1,
		decision: "split",
		at: splitAt,
	});
	assert.equal(splitRes.status, 200, await splitRes.clone().text());
	const splitBody = await splitRes.json<{
		excerpts: {
			id: string;
			start_offset: number;
			end_offset: number;
			status: string;
			revision: number;
		}[];
	}>();
	assert.equal(splitBody.excerpts.length, 2);
	assert.ok(splitBody.excerpts.every((e) => e.status === "unassigned"));
	assert.equal((await f.db.query("select from activity")).rowCount, 0);

	const [left, right] = splitBody.excerpts;
	assert.ok(left && right);

	// Confirm the first half on Deal A -> exactly one note written, receipt has no raw text.
	const confirmKey = randomUUID();
	const confirmRes = await f.decide(left.id, {
		idempotency_key: confirmKey,
		revision: left.revision,
		decision: "confirm",
		deal_id: f.dealA,
	});
	assert.equal(confirmRes.status, 200, await confirmRes.clone().text());
	const confirmedText = await confirmRes.clone().text();
	assert.doesNotMatch(confirmedText, /Oak Ridge Dental tour moved/);
	const confirmed = await confirmRes.json<{
		note_activity_id: string;
		deal_id: string;
		status: string;
		revision: number;
	}>();
	assert.equal(confirmed.status, "filed");
	assert.equal(confirmed.deal_id, f.dealA);

	// Idempotent replay produces no second note.
	const replay = await f.decide(left.id, {
		idempotency_key: confirmKey,
		revision: left.revision,
		decision: "confirm",
		deal_id: f.dealA,
	});
	assert.equal(replay.status, 200);

	// Exactly one note exists (left half only; right half still unassigned, chatter excluded).
	const notes = (
		await f.db.query<{
			id: string;
			kind: string;
			summary: string;
			deal_id: string;
		}>(
			"select a.id, a.kind, a.summary, ab.deal_id from activity a join activity_about ab on ab.activity_id = a.id",
		)
	).rows;
	assert.deepEqual(notes, [
		{
			id: confirmed.note_activity_id,
			kind: "note",
			summary: f.sentenceA,
			deal_id: f.dealA,
		},
	]);

	// Save receipts never store raw transcript text.
	const receipts = (
		await f.db.query("select answer::text as text from save_receipt")
	).rows;
	assert.ok(
		receipts.every(
			(r) => !String(r.text).includes("Oak Ridge Dental tour moved"),
		),
	);

	// Excluded excerpt cannot be confirmed later.
	const confirmExcluded = await f.decide(f.chatterExcerpt.id, {
		idempotency_key: randomUUID(),
		revision: 2,
		decision: "confirm",
		deal_id: f.dealA,
	});
	assert.equal(confirmExcluded.status, 409);
});

test("reassignment on an ended/prepared call moves the note link, invalidates both deal bases, and blocks edited notes", async (t) => {
	const f = await setupFixture(t, { ended: true });

	// Confirm the excerpt on Deal A after the call has ended.
	const splitRes = await f.decide(f.mixedExcerpt.id, {
		idempotency_key: randomUUID(),
		revision: 1,
		decision: "split",
		at: f.sentenceA.length + 1,
	});
	assert.equal(splitRes.status, 200);
	const { excerpts } = await splitRes.json<{
		excerpts: { id: string; revision: number }[];
	}>();
	const [left] = excerpts;
	assert.ok(left);

	const confirmRes = await f.decide(left.id, {
		idempotency_key: randomUUID(),
		revision: left.revision,
		decision: "confirm",
		deal_id: f.dealA,
	});
	assert.equal(confirmRes.status, 200, await confirmRes.clone().text());
	const filed = await confirmRes.json<{
		note_activity_id: string;
		revision: number;
	}>();

	const revBefore = new Map(
		(
			await f.db.query<{ deal_id: string; evidence_revision: number }>(
				"select deal_id, evidence_revision from weekly_call_deal where call_id = $1",
				[f.callId],
			)
		).rows.map((r) => [r.deal_id, r.evidence_revision]),
	);

	// Reassign from Deal A to Deal B via correct.
	const moveRes = await f.decide(left.id, {
		idempotency_key: randomUUID(),
		revision: filed.revision,
		decision: "correct",
		deal_id: f.dealB,
	});
	assert.equal(moveRes.status, 200, await moveRes.clone().text());
	const moved = await moveRes.json<{
		status: string;
		deal_id: string;
		note_activity_id: string;
		revision: number;
	}>();
	assert.equal(moved.status, "filed");
	assert.equal(moved.deal_id, f.dealB);
	assert.equal(moved.note_activity_id, filed.note_activity_id);

	// Exactly one activity_about link on Deal B, zero on Deal A.
	const links = (
		await f.db.query<{ deal_id: string }>(
			"select deal_id from activity_about where activity_id = $1",
			[filed.note_activity_id],
		)
	).rows;
	assert.deepEqual(links, [{ deal_id: f.dealB }]);

	// Both Deal A and Deal B shared bases were invalidated (evidence_revision incremented, sources updated).
	const dealsAfter = (
		await f.db.query<{
			deal_id: string;
			evidence_revision: number;
			sources: { id: string }[];
		}>(
			"select deal_id, evidence_revision, sources from weekly_call_deal where call_id = $1",
			[f.callId],
		)
	).rows;
	const rowA = dealsAfter.find((r) => r.deal_id === f.dealA);
	const rowB = dealsAfter.find((r) => r.deal_id === f.dealB);
	assert.ok(rowA && rowB);
	assert.equal(rowA.evidence_revision, (revBefore.get(f.dealA) ?? 0) + 1);
	assert.equal(rowB.evidence_revision, (revBefore.get(f.dealB) ?? 0) + 1);
	assert.equal(
		rowA.sources.some((s) => s.id === filed.note_activity_id),
		false,
	);
	assert.equal(
		rowB.sources.some((s) => s.id === filed.note_activity_id),
		true,
	);

	// Call transitioned from prepared back to review (prepared_revision < revision).
	const [callRow] = (
		await f.db.query<{ revision: number; prepared_revision: number | null }>(
			"select revision, prepared_revision from weekly_call where id = $1",
			[f.callId],
		)
	).rows;
	assert.ok(callRow);
	assert.ok(
		callRow.prepared_revision === null ||
			callRow.prepared_revision < callRow.revision,
	);

	// Editing the filed note blocks silent correction (requires comparison).
	await f.db.query(
		`begin; set local engine.user_id = '${f.joe}';
		update activity set summary = 'Partner edited this note.' where id = '${filed.note_activity_id}'; commit`,
	);
	const blocked = await f.decide(left.id, {
		idempotency_key: randomUUID(),
		revision: moved.revision,
		decision: "correct",
		deal_id: f.dealA,
	});
	assert.equal(blocked.status, 409);
	assert.equal(
		(await blocked.json<{ rule?: string }>()).rule,
		"weekly_call_note_changed",
	);
});

test("excerpt decisions refuse stale revisions, parked deals, expired inputs, and read-only sessions", async (t) => {
	const f = await setupFixture(t, { ended: false });

	// Read-only session -> 403
	assert.equal(
		(
			await f.decide(
				f.chatterExcerpt.id,
				{
					idempotency_key: randomUUID(),
					revision: 1,
					decision: "exclude",
				},
				{ readOnly: true },
			)
		).status,
		403,
	);

	// Stale revision -> 409
	assert.equal(
		(
			await f.decide(f.chatterExcerpt.id, {
				idempotency_key: randomUUID(),
				revision: 99,
				decision: "exclude",
			})
		).status,
		409,
	);

	// Parked deal -> 409
	assert.equal(
		(
			await f.decide(f.chatterExcerpt.id, {
				idempotency_key: randomUUID(),
				revision: 1,
				decision: "confirm",
				deal_id: f.parkedDeal,
			})
		).status,
		409,
	);

	// Expired input -> 409 and zero notes
	f.setNow(f.baseMs + 8 * 86_400_000);
	assert.equal(
		(
			await f.decide(f.chatterExcerpt.id, {
				idempotency_key: randomUUID(),
				revision: 1,
				decision: "confirm",
				deal_id: f.dealA,
			})
		).status,
		409,
	);
	assert.equal((await f.db.query("select from activity")).rowCount, 0);
});

for (const ended of [false, true]) {
	test(`confirming an excerpt on ${ended ? "an ended" : "an active"} call queues deal_note_added triage once and skips duplicates on replay`, async (t) => {
		const f = await setupFixture(t, { ended });
		const triage = async (activityId: unknown) =>
			(
				await f.db.query<{
					occurrence_key: string;
					owner_user_id: string;
					record_kind: string;
					change_version: boolean;
					job_id: string | null;
					state: string | null;
				}>(
					`select e.occurrence_key, e.owner_user_id, e.record_kind,
						e.source_version = (
							select max(id)::text from change
							where table_name = 'activity' and record = jsonb_build_object('id', e.record_id)
						) as change_version,
						e.job_id, w.state
					from doc_event e left join doc_work w on w.id = e.job_id
					where e.kind = 'deal_note_added' and e.record_id = $1
					order by e.occurrence_key`,
					[activityId],
				)
			).rows;

		const exclRes = await f.decide(f.chatterExcerpt.id, {
			idempotency_key: randomUUID(),
			revision: 1,
			decision: "exclude",
		});
		assert.equal(exclRes.status, 200, await exclRes.clone().text());
		assert.equal(
			f.published.filter(({ topic }) => topic === "doc_work").length,
			0,
		);
		assert.equal(
			(await f.db.query("select from doc_event where kind = 'deal_note_added'"))
				.rowCount,
			0,
		);

		f.published.length = 0;
		const confirmKey = randomUUID();
		const confirmRes = await f.decide(
			f.mixedExcerpt.id,
			{
				idempotency_key: confirmKey,
				revision: 1,
				decision: "confirm",
				deal_id: f.dealA,
			},
			{ slug: "dell" },
		);
		assert.equal(confirmRes.status, 200, await confirmRes.clone().text());
		const confirmed = await confirmRes.json<{
			note_activity_id: string;
			deal_id: string;
			status: string;
		}>();
		assert.equal(confirmed.status, "filed");

		const events = await triage(confirmed.note_activity_id);
		assert.equal(events.length, 1);
		assert.ok(events[0]?.job_id);
		assert.deepEqual(events[0], {
			occurrence_key: `deal_note:${confirmed.note_activity_id}:${f.dealA}`,
			owner_user_id: f.dell,
			record_kind: "activity",
			change_version: true,
			job_id: events[0].job_id,
			state: "queued",
		});
		assert.deepEqual(
			f.published.filter(({ topic }) => topic === "doc_work"),
			[
				{
					id: events[0].job_id,
					topic: "doc_work",
					version: null,
					audience: { kind: "user_mac", userId: f.dell },
				},
			],
		);
		assert.deepEqual(
			f.published.filter(({ topic }) => topic === "weekly_call"),
			[
				{
					id: f.callId,
					topic: "weekly_call",
					version: null,
					audience: { kind: "tabs" },
				},
			],
		);

		const replayRes = await f.decide(
			f.mixedExcerpt.id,
			{
				idempotency_key: confirmKey,
				revision: 1,
				decision: "confirm",
				deal_id: f.dealA,
			},
			{ slug: "dell" },
		);
		assert.equal(replayRes.status, 200, await replayRes.clone().text());
		assert.equal(
			(await replayRes.json<{ replayed?: boolean }>()).replayed,
			true,
		);
		assert.deepEqual(await triage(confirmed.note_activity_id), events);
		assert.equal(
			f.published.filter(({ topic }) => topic === "doc_work").length,
			1,
		);
	});
}
