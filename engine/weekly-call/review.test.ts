import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import { docWorkWeeklyMediaType } from "../../shared/doc-work.ts";
import {
	changeDocEmail,
	docEmailRewriteRestriction,
	readDocEmailCard,
	requireDocEmailRevision,
	saveDocEmailResult,
} from "../doc-email.ts";
import { docLinkOwnerTransaction } from "../doc-link.ts";
import type { readRankedHome } from "../doc-rank.ts";
import { claimDocWork, docWorkRoutes } from "../doc-work.ts";
import type { listReadyDocWork } from "../doc-work-decisions.ts";
import { docWorkDecisionRoutes } from "../doc-work-routes.ts";
import { nextTransaction } from "../next-connection.ts";
import { type NextSaveEnv, userStamp } from "../next-door.ts";
import { stampNextSave } from "../next-save.ts";
import type { DatabaseEnv } from "../reader.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { exampleReplySender } from "../test-worker.ts";
import { weeklyPrepare } from "./prepare.ts";
import { retireUnsentWeeklyUpdate, weeklyReview } from "./review.ts";
import { readDocStrip, readRankedDesk } from "./test-home.ts";

const JOE = "00000000-0000-4000-8000-000000000001";
const DELL = "00000000-0000-4000-8000-000000000002";
const CASEY = "00000000-0000-4000-8000-000000000003";
const LENDER = "00000000-0000-4000-8000-000000000004";
const BANKER = "00000000-0000-4000-8000-000000000005";
const DEAL = "00000000-0000-4000-8000-000000000010";
const OTHER_DEAL = "00000000-0000-4000-8000-000000000011";
const PROPERTY = "00000000-0000-4000-8000-000000000016";
const CALL = "00000000-0000-4000-8000-000000000020";
const PARTNER_CC = "riley@example.test";
const CLIENT_EMAIL = "casey@example.test";
const BANKER_EMAIL = "morgan@example.test";

type Body = Record<string, unknown>;

async function setupWorld(t: TestContext) {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const { db, writerUrl, readerUrl } = door;
	await db.query(await readSchema("add-doc-preferences.sql"));
	const tourId = randomUUID();
	const meetingId = randomUUID();
	const clientStepId = randomUUID();
	const lenderStepId = randomUUID();
	await db.query(`
		begin; set local engine.job = 'old_system';
		insert into role (slug, label) values ('client', 'Client'), ('lender', 'Lender') on conflict do nothing;
		insert into phase (slug, label) values ('research', 'Research') on conflict do nothing;
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into party (id, kind, name) values
			('${JOE}', 'person', 'Jordan Example'),
			('${DELL}', 'person', 'Riley Example'),
			('${LENDER}', 'company', 'Example Lending'),
			('${BANKER}', 'person', 'Morgan Example');
		insert into party (id, kind, name, how_found) values ('${CASEY}', 'person', 'Casey Example', 'referral');
		insert into app_user (id, slug, is_account_partner) values
			('${JOE}', 'joe', true), ('${DELL}', 'dell', true);
		insert into party_role (party_id, role) values ('${CASEY}', 'client');
		insert into client (party_id) values ('${CASEY}');
		insert into party_email (party_id, address, label, is_primary) values
			('${JOE}', 'jordan@example.test', 'work', true),
			('${DELL}', '${PARTNER_CC}', 'work', true),
			('${CASEY}', '${CLIENT_EMAIL}', 'work', true),
			('${BANKER}', '${BANKER_EMAIL}', 'work', true);
		insert into party_company (person_id, company_id) values ('${BANKER}', '${LENDER}');
		insert into deal (id, name, owner_user_id) values
			('${DEAL}', 'Example Clinic', '${JOE}'),
			('${OTHER_DEAL}', 'Example Dental', '${DELL}');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${DEAL}', '2026-11-01', 'research'),
			('${OTHER_DEAL}', '2026-11-01', 'research');
		set local session_replication_role = replica;
		update deal_phase_change set changed_at = '2026-11-01T00:00Z';
		set local session_replication_role = origin;
		insert into deal_party (deal_id, party_id, role) values
			('${DEAL}', '${CASEY}', 'client'),
			('${DEAL}', '${LENDER}', 'lender'),
			('${OTHER_DEAL}', '${CASEY}', 'client');
		insert into property (id, address) values ('${PROPERTY}', '1 Example Way');
		insert into deal_property (deal_id, property_id) values ('${DEAL}', '${PROPERTY}');
		insert into weekly_call (id, week_of, opened_by_user_id, started_at)
			values ('${CALL}', '2026-12-14', '${JOE}', '2026-12-14T15:00Z');
		update weekly_call set ended_at = '2026-12-14T16:00Z', window_start = '2026-12-07T16:00Z', revision = 2
			where id = '${CALL}';
		insert into activity (id, kind, happened_at) values ('${meetingId}', 'meeting', '2026-12-11T15:00Z');
		insert into tour_plan (id, deal_id, planned_on) values ('${tourId}', '${DEAL}', '2026-12-11');
		insert into tour_stop (tour_plan_id, property_id, position) values ('${tourId}', '${PROPERTY}', 1);
		update tour_plan set completed_activity_id = '${meetingId}' where id = '${tourId}';
		insert into next_step (id, what, deal_id, owner_party_id, due_on) values
			('${clientStepId}', 'Confirm suite choice', '${DEAL}', '${CASEY}', '2026-12-18'),
			('${lenderStepId}', 'Send term sheet', '${DEAL}', '${LENDER}', '2026-12-22');
		set local session_replication_role = replica;
		update tour_plan set changed_at = '2026-12-11T16:00Z' where id = '${tourId}';
		update next_step set changed_at = '2026-12-10T15:00Z' where id in ('${clientStepId}', '${lenderStepId}');
		set local session_replication_role = origin;
		commit;
	`);

	const app = new Hono<DatabaseEnv & NextSaveEnv>()
		.use(async (c, next) => {
			const slug = c.req.header("x-partner") ?? "joe";
			c.set("partner", { slug, display: slug });
			await next();
		})
		.use(userStamp)
		.route("/", weeklyPrepare)
		.route("/", weeklyReview)
		.route("/doc", docWorkRoutes)
		.route("/doc", docWorkDecisionRoutes)
		.post("/doc/email-drafts/:id/edit", changeDocEmail("edit"))
		.post("/doc/email-drafts/:id/approval", changeDocEmail("approve"))
		.get("/doc/email-drafts/:id", async (c) => {
			const card = await nextTransaction(writerUrl, "job", async (tx) => {
				await stampNextSave(tx, c.get("stamp"));
				return readDocEmailCard(tx, c.req.param("id"));
			});
			return c.json(card);
		});

	const env = (extra: Record<string, unknown> = {}) => ({
		DATABASE: { connectionString: readerUrl },
		DATABASE_WRITER: { connectionString: writerUrl },
		OUTLOOK_REPLY_SENDER: exampleReplySender,
		...extra,
	});

	const call = async (
		method: string,
		path: string,
		{
			slug = "joe",
			body,
			headers = {},
			envExtra = {},
		}: {
			slug?: string;
			body?: Body;
			headers?: Record<string, string>;
			envExtra?: Record<string, unknown>;
		} = {},
	): Promise<[number, Body, Headers]> => {
		const res = await app.request(
			path,
			{
				method,
				headers: {
					"x-partner": slug,
					...(body ? { "content-type": "application/json" } : {}),
					...headers,
				},
				...(body ? { body: JSON.stringify(body) } : {}),
			},
			env(envExtra),
		);
		return [res.status, (await res.json()) as Body, res.headers];
	};

	const prepare = async () => {
		const {
			rows: [callRow],
		} = await db.query<{ revision: number }>(
			"select revision from weekly_call where id = $1",
			[CALL],
		);
		assert.ok(callRow);
		const [status, body] = await call("POST", `/weekly-calls/${CALL}/prepare`, {
			body: {
				idempotency_key: randomUUID(),
				revision: callRow.revision,
				facts: [],
			},
		});
		assert.equal(status, 200, JSON.stringify(body));
		const prep = body.preparation as {
			deal_id: string;
			copies: { update_id: string; contact_id: string; revision: number }[];
		}[];
		const copies = prep.find((p) => p.deal_id === DEAL)?.copies ?? [];
		const clientCopy = copies.find((c) => c.contact_id === CASEY);
		const lenderCopy = copies.find((c) => c.contact_id === BANKER);
		assert.ok(clientCopy && lenderCopy);
		return { clientCopy, lenderCopy };
	};

	const validClientMessage = {
		subject: "Weekly update",
		body: [
			"Hi Casey,",
			"",
			"Your tour took place on December 11, 2026.",
			"We need your decision by December 18, 2026.",
			"",
			"Thanks,",
			"Jordan Example",
		].join("\n"),
	};

	const createWeeklyDraft = async (
		updateId: string,
		recipient = CLIENT_EMAIL,
		message = validClientMessage,
		documentIds?: string[],
	) => {
		const chatId = randomUUID();
		const turnId = randomUUID();
		const proposal = {
			kind: "new_email",
			target: {
				ref: { kind: "deal", id: DEAL },
				label: "Example Clinic",
				href: `/deals?deal=${DEAL}`,
			},
			recipients: [recipient],
			subject: message.subject,
			body: message.body,
			...(documentIds && { document_ids: documentIds }),
		};
		await db.query("begin");
		await db.query("set local engine.job = 'old_system'");
		await db.query(
			"insert into doc_conversation (id, owner_user_id) values ($1, $2)",
			[chatId, JOE],
		);
		await db.query(
			`insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state, context, answer)
			values ($1, $2, $3, 1, $1, 'hash', 'Draft weekly update', 'answered', $4, $5)`,
			[
				turnId,
				chatId,
				JOE,
				JSON.stringify({ kind: "deal", id: DEAL }),
				JSON.stringify({ kind: "answer", text: "Review draft.", proposal }),
			],
		);
		await db.query("update weekly_update set turn_id = $1 where id = $2", [
			turnId,
			updateId,
		]);
		await db.query("commit");
		await docLinkOwnerTransaction(writerUrl, JOE, (tx) =>
			saveDocEmailResult(tx, { id: turnId, conversation_id: chatId }, proposal),
		);
		const {
			rows: [row],
		} = await db.query<{ event_id: string | null; work_id: string | null }>(
			`select u.event_id, w.id as work_id from weekly_update u
			left join doc_work w on w.event_id = u.event_id
			where u.id = $1`,
			[updateId],
		);
		return {
			chatId,
			turnId,
			eventId: row?.event_id ?? null,
			workId: row?.work_id ?? null,
		};
	};

	const seedOrdinaryReady = async (
		ids: { mailId: string; eventId: string; workId: string; propId: string } = {
			mailId: randomUUID(),
			eventId: randomUUID(),
			workId: randomUUID(),
			propId: randomUUID(),
		},
	) => {
		const { mailId, eventId, workId, propId } = ids;
		await db.query(`
			begin; set local engine.job = 'old_system';
			insert into activity (id, kind, happened_at) values ('${mailId}', 'email', now());
			insert into email (activity_id, message_id, sender, subject, body)
				values ('${mailId}', '${mailId}@example.test', 'other@example.test', 'Ordinary subject', 'Ordinary body');
			insert into email_mailbox (activity_id, user_id) values ('${mailId}', '${JOE}');
			insert into activity_about (activity_id, deal_id) values ('${mailId}', '${DEAL}');
			insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
			values ('${eventId}', 'ordinary:${eventId}', 'email_unanswered', '${JOE}', 'email', '${mailId}',
				(select max(id)::text from change where table_name = 'email' and record = jsonb_build_object('activity_id', '${mailId}'::uuid)));
			insert into doc_work (id, event_id, owner_user_id, state, run_ceiling_seconds, spend_ceiling_cents, title, why_now, finished_at)
			values ('${workId}', '${eventId}', '${JOE}', 'ready', 1200, 25, 'Follow up on email', 'Reply needed', now());
			set local engine.job = 'doc_work';
			insert into proposal (id, kind, activity_id, activity_kind, deal_id, what, evidence, ball_user_id, owner_party_id, proposed_by_job, doc_work_id)
			values ('${propId}', 'next_step', '${mailId}', 'email', '${DEAL}', 'Call back sender', 'Ordinary body', '${JOE}', '${JOE}', 'doc_work', '${workId}');
			commit;
		`);
		return { mailId, eventId, workId, propId };
	};

	const seedFailedWeeklyExtraction = async () => {
		const inputId = randomUUID();
		const attemptId = randomUUID();
		const eventId = randomUUID();
		const workId = randomUUID();
		await db.query(`
			begin; set local engine.job = 'old_system';
			insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version, job_id)
			values ('${eventId}', 'weekly_call:${inputId}', 'weekly_call', '${JOE}', 'weekly_call_input', '${inputId}', '${"a".repeat(64)}', '${workId}');
			insert into doc_work (id, event_id, owner_user_id, state, run_ceiling_seconds, spend_ceiling_cents, failure, finished_at)
			values ('${workId}', '${eventId}', '${JOE}', 'failed', 1200, 25, 'no_speech', now());
			insert into weekly_call_input (id, call_id, attempt_id, source_kind, consented_by_user_id, expires_at, object_key)
			values ('${inputId}', '${CALL}', '${attemptId}', 'text', '${JOE}', '2999-01-01T00:00Z', 'weekly-calls/${inputId.replaceAll("-", "")}');
			update weekly_call_input set status = 'sealed', content_sha256 = '${"a".repeat(64)}', byte_count = 42, extraction_work_id = '${workId}'
			where id = '${inputId}';
			commit;
		`);
		return { inputId, workId };
	};

	// Home's own reads ask for /api/engine/doc/...; this app serves /doc/... directly.
	const answerHome = (t: TestContext) =>
		t.mock.method(
			globalThis,
			"fetch",
			(path: RequestInfo | URL, init?: RequestInit) =>
				app.request(String(path).replace(/^\/api\/engine/, ""), init, env()),
		);

	return {
		db,
		writerUrl,
		readerUrl,
		answerHome,
		call,
		prepare,
		createWeeklyDraft,
		seedOrdinaryReady,
		seedFailedWeeklyExtraction,
		validClientMessage,
	};
}

test("saveDocEmailResult binds ready weekly work without leaving a claimable intermediate row or orphan on failure", async (t) => {
	const w = await setupWorld(t);
	const { clientCopy, lenderCopy } = await w.prepare();
	const created = await w.createWeeklyDraft(clientCopy.update_id);
	assert.ok(created.eventId);
	assert.ok(created.workId);

	const {
		rows: [work],
	} = await w.db.query<{
		state: string;
		title: string;
		why_now: string;
		finished_at: string | null;
	}>("select state, title, why_now, finished_at from doc_work where id = $1", [
		created.workId,
	]);
	assert.equal(work?.state, "ready");
	assert.ok(work?.title && work.why_now && work.finished_at);

	// No generic runner can claim the weekly_update work row.
	const claimed = await docLinkOwnerTransaction(w.writerUrl, JOE, (tx) =>
		claimDocWork(tx, JOE, "mac"),
	);
	assert.deepEqual(claimed, { claim: null });

	// A failed transaction (e.g. forbidden attachment) rolls back completely and leaves zero ready orphan.
	const docId = randomUUID();
	await w.db.query(`
		begin; set local engine.job = 'old_system';
		insert into document_kind (slug, label) values ('other', 'Other') on conflict do nothing;
		insert into document (id, deal_id, kind, name, r2_bucket, r2_key, content_type, sha256, bytes)
		values ('${docId}', '${DEAL}', 'other', 'Secret.pdf', 'deal_documents', 'deals/${DEAL}/${docId}', 'application/pdf', '${"b".repeat(64)}', 10);
		commit;
	`);
	await assert.rejects(() =>
		w.createWeeklyDraft(
			lenderCopy.update_id,
			BANKER_EMAIL,
			{
				subject: "Weekly update",
				body: "Hi Morgan,\n\nWe need the requested item from you by December 22, 2026.\n\nThanks,\nJordan Example",
			},
			[docId],
		),
	);
	const {
		rows: [lenderAfter],
	} = await w.db.query<{ event_id: string | null }>(
		"select event_id from weekly_update where id = $1",
		[lenderCopy.update_id],
	);
	assert.equal(lenderAfter?.event_id, null);
	const { rowCount: orphanCount } = await w.db.query(
		"select 1 from doc_event where occurrence_key = $1",
		[`weekly_update:${lenderCopy.update_id}`],
	);
	assert.equal(orphanCount, 0);
});

test("preceding App requests exclude weekly work while v2 Accept exposes owner's weekly card and matching rank", async (t) => {
	const control = await setupWorld(t);
	const mixed = await setupWorld(t);
	const ordinaryIds = {
		mailId: randomUUID(),
		eventId: randomUUID(),
		workId: randomUUID(),
		propId: randomUUID(),
	};
	const controlOrdinary = await control.seedOrdinaryReady(ordinaryIds);
	const mixedOrdinary = await mixed.seedOrdinaryReady(ordinaryIds);

	const { clientCopy } = await mixed.prepare();
	const weekly = await mixed.createWeeklyDraft(clientCopy.update_id);
	await mixed.seedFailedWeeklyExtraction();

	type Ready = Awaited<ReturnType<typeof listReadyDocWork>>;
	type Ranked = Awaited<ReturnType<typeof readRankedHome>>;

	const stripIds = (ready: Ready) =>
		ready.items.map(({ kind, title, why_now, proposals, drafts }) => ({
			kind,
			title,
			why_now,
			proposals: proposals.length,
			drafts: drafts.length,
		}));
	const stripRanked = (ranked: Ranked) =>
		ranked.items.map(({ kind, record: { label, href }, rank_reason }) => ({
			kind,
			label,
			href,
			rank_reason,
		}));

	for (const headers of [
		{},
		{ Accept: "*/*" },
		{ Accept: "application/json" },
		{ Accept: `${docWorkWeeklyMediaType};q=0` },
	] as Record<string, string>[]) {
		const [, cReady] = await control.call("GET", "/doc/work/ready", {
			headers,
		});
		const [, mReady] = await mixed.call("GET", "/doc/work/ready", { headers });
		assert.deepEqual(
			stripIds(mReady as Ready),
			stripIds(cReady as Ready),
			`ready mismatch for Accept=${headers.Accept ?? "<absent>"}`,
		);
		assert.ok(
			!(mReady as Ready).items.some((item) => item.id === weekly.workId),
		);

		const [, cRanked] = await control.call("GET", "/doc/work/ranked", {
			headers,
		});
		const [, mRanked] = await mixed.call("GET", "/doc/work/ranked", {
			headers,
		});
		assert.deepEqual(
			stripRanked(mRanked as Ranked),
			stripRanked(cRanked as Ranked),
			`ranked mismatch for Accept=${headers.Accept ?? "<absent>"}`,
		);
		assert.ok(
			!(mRanked as Ranked).items.some(
				(item) => item.record.ref.id === weekly.workId,
			),
		);
	}

	// Explicit v2 media type returns the owner's weekly reference and matching rank by work ID.
	const v2 = { Accept: docWorkWeeklyMediaType };
	const [readyStatus, readyBody, readyHeaders] = await mixed.call(
		"GET",
		"/doc/work/ready",
		{
			headers: v2,
		},
	);
	assert.equal(readyStatus, 200);
	assert.match(
		readyHeaders.get("Content-Type") ?? "",
		/vnd\.doctorcre\.doc-work\.v2\+json/,
	);
	const readyItems = (readyBody as Ready).items;
	assert.ok(readyItems.some((item) => item.id === mixedOrdinary.workId));

	// Home reads the Engine's own answers through its own reads and parsers.
	mixed.answerHome(t);
	const desk = await readRankedDesk(AbortSignal.timeout(10_000));
	assert.deepEqual(desk.unavailable, []);
	const strip = await readDocStrip(AbortSignal.timeout(10_000));
	assert.equal(strip.unavailable, false);
	assert.ok(desk.ranked.some((row) => row.record.ref.id === weekly.workId));
	const weeklyCard = desk.ready.find((item) => item.id === weekly.workId);
	assert.ok(weeklyCard, "owner sees weekly ready card under v2");
	assert.equal(weeklyCard.kind, "weekly_update");
	assert.deepEqual(weeklyCard.proposals, []);
	assert.deepEqual(weeklyCard.drafts, []);
	assert.deepEqual(weeklyCard.weekly_update, {
		call_id: CALL,
		update_id: clientCopy.update_id,
		deal_id: DEAL,
		deal_name: "Example Clinic",
		conversation_id: weekly.chatId,
		turn_id: weekly.turnId,
		draft_version: 1,
		revision: clientCopy.revision,
		audience: "client",
		role: "client",
		recipient_name: "Casey Example",
		address: CLIENT_EMAIL,
	});

	const [rankedStatus, rankedBody] = await mixed.call(
		"GET",
		"/doc/work/ranked",
		{
			headers: v2,
		},
	);
	assert.equal(rankedStatus, 200);
	const rankedItems = (rankedBody as Ranked).items;
	assert.ok(
		rankedItems.some(
			(row) => row.kind === "doc_work" && row.record.ref.id === weekly.workId,
		),
		"owner sees matching ranked row by work ID under v2",
	);

	// The other partner (and Cover) never see the owner's weekly work under v2 or default.
	for (const headers of [{}, v2]) {
		const [, peerReady] = await mixed.call("GET", "/doc/work/ready", {
			slug: "dell",
			headers,
		});
		const [, peerRanked] = await mixed.call(
			"GET",
			"/doc/work/ranked?cover=other",
			{
				slug: "dell",
				headers,
			},
		);
		assert.equal(
			JSON.stringify([peerReady, peerRanked]).includes(weekly.workId ?? ""),
			false,
		);
		assert.equal(
			JSON.stringify([peerReady, peerRanked]).includes(clientCopy.update_id),
			false,
		);
	}
	assert.ok(controlOrdinary.workId);
});

test("generic Approve and Reject refuse weekly work under both representations without mutation or signal", async (t) => {
	const w = await setupWorld(t);
	const ordinary = await w.seedOrdinaryReady();
	const { clientCopy } = await w.prepare();
	const weekly = await w.createWeeklyDraft(clientCopy.update_id);

	const [, readyV2] = await w.call("GET", "/doc/work/ready", {
		headers: { Accept: docWorkWeeklyMediaType },
	});
	const items = (readyV2 as { items: { id: string; version: string }[] }).items;
	const weeklyItem = items.find((item) => item.id === weekly.workId);
	const ordinaryItem = items.find((item) => item.id === ordinary.workId);
	assert.ok(weeklyItem && ordinaryItem);

	for (const headers of [{}, { Accept: docWorkWeeklyMediaType }] as Record<
		string,
		string
	>[]) {
		for (const action of ["approve", "reject"] as const) {
			const [status, body] = await w.call(
				"POST",
				`/doc/work/${weeklyItem.id}/${action}`,
				{
					headers,
					body: {
						idempotency_key: randomUUID(),
						version: weeklyItem.version,
						...(action === "reject" ? { reason: "not_needed" } : {}),
					},
				},
			);
			assert.equal(
				status,
				409,
				`${action} must refuse: ${JSON.stringify(body)}`,
			);
			assert.equal(
				body.reason,
				"weekly_review_required",
				`${action} must refuse via locked event kind before any work mutation`,
			);
		}
	}

	// Verify zero mutation, zero settlement, zero preference signal, zero release.
	const {
		rows: [workState],
	} = await w.db.query("select state, decided_at from doc_work where id = $1", [
		weeklyItem.id,
	]);
	assert.deepEqual(workState, { state: "ready", decided_at: null });
	assert.equal(
		(await w.db.query("select from doc_preference_signal")).rowCount,
		0,
	);
	assert.equal(
		(await w.db.query("select from reply_draft_release")).rowCount,
		0,
	);
	const {
		rows: [draft],
	} = await w.db.query(
		"select version, approval_id from doc_email_draft where id = $1",
		[weekly.turnId],
	);
	assert.deepEqual(draft, { version: 1, approval_id: null });

	// Ordinary approve still works as a control.
	const [ordStatus] = await w.call(
		"POST",
		`/doc/work/${ordinaryItem.id}/approve`,
		{
			body: { idempotency_key: randomUUID(), version: ordinaryItem.version },
		},
	);
	assert.equal(ordStatus, 200);
});

test("weekly Skip settles once, replays idempotently, rejects stale version and non-owner, and blocks later edits/approval", async (t) => {
	const w = await setupWorld(t);
	const { clientCopy } = await w.prepare();
	const weekly = await w.createWeeklyDraft(clientCopy.update_id);
	const skipPath = `/weekly-calls/${CALL}/updates/${clientCopy.update_id}/skip`;

	// Non-owner refused without mutation.
	const [foreignStatus] = await w.call("POST", skipPath, {
		slug: "dell",
		body: { idempotency_key: randomUUID(), version: 1 },
	});
	assert.equal(foreignStatus, 404);

	// Stale version refused.
	const [staleStatus] = await w.call("POST", skipPath, {
		body: { idempotency_key: randomUUID(), version: 2 },
	});
	assert.equal(staleStatus, 409);

	// Valid skip settles work as rejected.
	const skipKey = randomUUID();
	const [skipStatus, skipBody] = await w.call("POST", skipPath, {
		body: { idempotency_key: skipKey, version: 1 },
	});
	assert.equal(skipStatus, 200, JSON.stringify(skipBody));
	assert.equal(skipBody.state, "skipped");
	assert.equal(skipBody.work_state, "rejected");

	// Idempotent replay returns prior result.
	const [replayStatus, replayBody] = await w.call("POST", skipPath, {
		body: { idempotency_key: skipKey, version: 1 },
	});
	assert.equal(replayStatus, 200);
	assert.deepEqual(replayBody, { replayed: true, ...skipBody });

	// Second skip with fresh key is refused.
	const [secondSkip] = await w.call("POST", skipPath, {
		body: { idempotency_key: randomUUID(), version: 1 },
	});
	assert.equal(secondSkip, 409);

	// Later edit, rewrite, and approval through Doc are refused, and zero releases exist.
	const rewriteBlocked = await docLinkOwnerTransaction(w.writerUrl, JOE, (tx) =>
		docEmailRewriteRestriction(tx, weekly.turnId, 1, "claim"),
	);
	assert.ok(rewriteBlocked && rewriteBlocked.status === 409);

	const [editAfterSkip] = await w.call(
		"POST",
		`/doc/email-drafts/${weekly.turnId}/edit`,
		{
			body: {
				idempotency_key: randomUUID(),
				version: 1,
				subject: "This week's update",
			},
		},
	);
	assert.equal(editAfterSkip, 409);

	const [approveAfterSkip] = await w.call(
		"POST",
		`/doc/email-drafts/${weekly.turnId}/approval`,
		{
			body: {
				idempotency_key: randomUUID(),
				version: 1,
				recipients: [CLIENT_EMAIL],
				cc: PARTNER_CC,
				...w.validClientMessage,
			},
		},
	);
	assert.equal(approveAfterSkip, 409);
	assert.equal(
		(await w.db.query("select from reply_draft_release")).rowCount,
		0,
	);
	assert.equal(
		(await w.db.query("select from doc_preference_signal")).rowCount,
		0,
	);
});

test("weekly edits enforce approved units, block general Doc revision, and exact-copy approval freezes one manifest and settles work", async (t) => {
	const w = await setupWorld(t);
	const { clientCopy } = await w.prepare();
	const weekly = await w.createWeeklyDraft(clientCopy.update_id);

	// General Doc revision is refused on a weekly draft.
	await assert.rejects(() =>
		docLinkOwnerTransaction(w.writerUrl, JOE, (tx) =>
			requireDocEmailRevision(
				tx,
				{
					kind: "deal",
					id: DEAL,
					skill: "requirement_email",
					email_revision: {
						draft_id: weekly.turnId,
						version: 1,
						fields: ["subject"],
					},
				},
				weekly.chatId,
			),
		),
	);

	// Unsafe edits (confidential wording, invisible char, changed date, reversed meaning, swapped recipient) are refused and preserve last safe copy.
	for (const badEdit of [
		{ body: `${w.validClientMessage.body}\nCommission is 4 percent.` },
		{ subject: "Weekly\u200b update" },
		{
			body: w.validClientMessage.body.replace(
				"December 18, 2026",
				"December 19, 2026",
			),
		},
		{
			body: w.validClientMessage.body.replace(
				"Your tour took place on December 11, 2026.",
				"The tour planned for December 11, 2026 was cancelled.",
			),
		},
		{ recipients: [BANKER_EMAIL] },
	]) {
		const [badStatus] = await w.call(
			"POST",
			`/doc/email-drafts/${weekly.turnId}/edit`,
			{
				body: { idempotency_key: randomUUID(), version: 1, ...badEdit },
			},
		);
		assert.equal(badStatus, 409, JSON.stringify(badEdit));
	}

	// Valid safe edit bumps version to 2.
	const safeSubject = "This week's update";
	const [editStatus, editedCard] = await w.call(
		"POST",
		`/doc/email-drafts/${weekly.turnId}/edit`,
		{
			body: { idempotency_key: randomUUID(), version: 1, subject: safeSubject },
		},
	);
	assert.equal(editStatus, 200, JSON.stringify(editedCard));
	assert.equal(editedCard.version, 2);

	// Sneaking changed copy or wrong recipient or wrong CC into approval is refused.
	for (const badApproval of [
		{
			subject: "Weekly update",
			body: w.validClientMessage.body,
			recipients: [CLIENT_EMAIL],
			cc: PARTNER_CC,
		},
		{
			subject: safeSubject,
			body: `${w.validClientMessage.body}\nSneaked line.`,
			recipients: [CLIENT_EMAIL],
			cc: PARTNER_CC,
		},
		{
			subject: safeSubject,
			body: w.validClientMessage.body,
			recipients: [BANKER_EMAIL],
			cc: PARTNER_CC,
		},
		{
			subject: safeSubject,
			body: w.validClientMessage.body,
			recipients: [CLIENT_EMAIL],
			cc: "wrong@example.test",
		},
	]) {
		const [status] = await w.call(
			"POST",
			`/doc/email-drafts/${weekly.turnId}/approval`,
			{
				body: { idempotency_key: randomUUID(), version: 2, ...badApproval },
			},
		);
		assert.equal(status, 409, JSON.stringify(badApproval));
	}
	assert.equal(
		(await w.db.query("select from reply_draft_release")).rowCount,
		0,
	);

	// Exact-copy approval succeeds, sets approval_id, freezes one manifest with zero attachments, and settles doc_work as approved.
	const approveKey = randomUUID();
	const [okStatus, okCard] = await w.call(
		"POST",
		`/doc/email-drafts/${weekly.turnId}/approval`,
		{
			body: {
				idempotency_key: approveKey,
				version: 2,
				recipients: [CLIENT_EMAIL],
				cc: PARTNER_CC,
				subject: safeSubject,
				body: w.validClientMessage.body,
			},
		},
	);
	assert.equal(okStatus, 200, JSON.stringify(okCard));
	assert.equal(okCard.approved, true);
	const {
		rows: [workAfter],
	} = await w.db.query("select state, decided_at from doc_work where id = $1", [
		weekly.workId,
	]);
	assert.equal(workAfter?.state, "approved");
	assert.ok(workAfter?.decided_at);
	const { rows: releases } = await w.db.query(
		"select manifest from reply_draft_release where doc_email_draft_id = $1",
		[weekly.turnId],
	);
	assert.equal(releases.length, 1);
	assert.partialDeepStrictEqual(releases[0]?.manifest, {
		to: CLIENT_EMAIL,
		cc: PARTNER_CC,
		subject: safeSubject,
		body: w.validClientMessage.body,
		attachments: [],
	});
});

test("races: concurrent edits, approve vs skip, and two approvals settle once with zero split state", async (t) => {
	// 1. Concurrent version edits
	{
		const w = await setupWorld(t);
		const { clientCopy } = await w.prepare();
		const weekly = await w.createWeeklyDraft(clientCopy.update_id);
		const results = await Promise.all([
			w.call("POST", `/doc/email-drafts/${weekly.turnId}/edit`, {
				body: {
					idempotency_key: randomUUID(),
					version: 1,
					subject: "This week's update",
				},
			}),
			w.call("POST", `/doc/email-drafts/${weekly.turnId}/edit`, {
				body: {
					idempotency_key: randomUUID(),
					version: 1,
					subject: "Update for the week of December 14, 2026",
				},
			}),
		]);
		assert.deepEqual(results.map(([s]) => s).sort(), [200, 409]);
	}

	// 2. Concurrent approve vs skip
	{
		const w = await setupWorld(t);
		const { clientCopy } = await w.prepare();
		const weekly = await w.createWeeklyDraft(clientCopy.update_id);
		const [approveRes, skipRes] = await Promise.all([
			w.call("POST", `/doc/email-drafts/${weekly.turnId}/approval`, {
				body: {
					idempotency_key: randomUUID(),
					version: 1,
					recipients: [CLIENT_EMAIL],
					cc: PARTNER_CC,
					...w.validClientMessage,
				},
			}),
			w.call(
				"POST",
				`/weekly-calls/${CALL}/updates/${clientCopy.update_id}/skip`,
				{
					body: { idempotency_key: randomUUID(), version: 1 },
				},
			),
		]);
		assert.deepEqual([approveRes[0], skipRes[0]].sort(), [200, 409]);
		const {
			rows: [work],
		} = await w.db.query("select state from doc_work where id = $1", [
			weekly.workId,
		]);
		const { rowCount: releaseCount } = await w.db.query(
			"select 1 from reply_draft_release where doc_email_draft_id = $1",
			[weekly.turnId],
		);
		if (approveRes[0] === 200) {
			assert.equal(work?.state, "approved");
			assert.equal(releaseCount, 1);
		} else {
			assert.equal(work?.state, "rejected");
			assert.equal(releaseCount, 0);
		}
	}

	// 3. Two concurrent approvals
	{
		const w = await setupWorld(t);
		const { clientCopy } = await w.prepare();
		const weekly = await w.createWeeklyDraft(clientCopy.update_id);
		const keys = [randomUUID(), randomUUID()];
		const results = await Promise.all(
			keys.map((key) =>
				w.call("POST", `/doc/email-drafts/${weekly.turnId}/approval`, {
					body: {
						idempotency_key: key,
						version: 1,
						recipients: [CLIENT_EMAIL],
						cc: PARTNER_CC,
						...w.validClientMessage,
					},
				}),
			),
		);
		assert.deepEqual(results.map(([s]) => s).sort(), [200, 409]);
		const { rowCount } = await w.db.query(
			"select 1 from reply_draft_release where doc_email_draft_id = $1",
			[weekly.turnId],
		);
		assert.equal(rowCount, 1);
	}

	// 4. Rejection/skip from another session blocks a stale approval from the first session.
	{
		const w = await setupWorld(t);
		const { clientCopy } = await w.prepare();
		const weekly = await w.createWeeklyDraft(clientCopy.update_id);
		const [, card] = await w.call("GET", `/doc/email-drafts/${weekly.turnId}`);
		assert.equal(card.version, 1);
		const [skipped] = await w.call(
			"POST",
			`/weekly-calls/${CALL}/updates/${clientCopy.update_id}/skip`,
			{ body: { idempotency_key: randomUUID(), version: 1 } },
		);
		assert.equal(skipped, 200);
		const [lateApprove, refusal] = await w.call(
			"POST",
			`/doc/email-drafts/${weekly.turnId}/approval`,
			{
				body: {
					idempotency_key: randomUUID(),
					version: 1,
					recipients: [CLIENT_EMAIL],
					cc: PARTNER_CC,
					...w.validClientMessage,
				},
			},
		);
		assert.equal(lateApprove, 409, JSON.stringify(refusal));
		assert.equal(refusal.reason, "weekly_skipped");
		assert.equal(
			(
				await w.db.query(
					"select 1 from reply_draft_release where doc_email_draft_id = $1",
					[weekly.turnId],
				)
			).rowCount,
			0,
		);
	}
});

test("retireUnsentWeeklyUpdate retires failed turns and unsent drafts while refusing unresolved releases", async (t) => {
	const w = await setupWorld(t);
	const { clientCopy, lenderCopy } = await w.prepare();

	// Failed turn with no draft can be retired cleanly so prepare can issue revision 2.
	const failedChat = randomUUID();
	const failedTurn = randomUUID();
	await w.db.query(`
		begin; set local engine.job = 'old_system';
		insert into doc_conversation (id, owner_user_id) values ('${failedChat}', '${JOE}');
		insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state, context)
		values ('${failedTurn}', '${failedChat}', '${JOE}', 1, '${failedTurn}', 'hash', 'Draft weekly update', 'failed', '{"kind":"deal","id":"${DEAL}"}');
		update weekly_update set turn_id = '${failedTurn}' where id = '${lenderCopy.update_id}';
		commit;
	`);
	const retiredFailed = await docLinkOwnerTransaction(w.writerUrl, JOE, (tx) =>
		retireUnsentWeeklyUpdate(tx, {
			call_id: CALL,
			update_id: lenderCopy.update_id,
		}),
	);
	assert.ok(retiredFailed.retired_at);

	// Approved copy with pending unreviewed release cannot be retired.
	const weekly = await w.createWeeklyDraft(clientCopy.update_id);
	const [approved] = await w.call(
		"POST",
		`/doc/email-drafts/${weekly.turnId}/approval`,
		{
			body: {
				idempotency_key: randomUUID(),
				version: 1,
				recipients: [CLIENT_EMAIL],
				cc: PARTNER_CC,
				...w.validClientMessage,
			},
		},
	);
	assert.equal(approved, 200);
	await assert.rejects(() =>
		docLinkOwnerTransaction(w.writerUrl, JOE, (tx) =>
			retireUnsentWeeklyUpdate(tx, {
				call_id: CALL,
				update_id: clientCopy.update_id,
			}),
		),
	);
});
