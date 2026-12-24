import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { sql } from "kysely";
import {
	docWorkClaimMediaType,
	docWorkClaimPayload,
	docWorkContextHeader,
	docWorkContextVersion,
	docWorkList,
} from "../../shared/doc-work.ts";
import { DAILY_OUTREACH_FOLLOWUP_CAP, sweepDocEvents } from "../doc-events.ts";
import { docLinkOwnerTransaction, issueDocLink } from "../doc-link.ts";
import { listWork } from "../doc-work.ts";
import { listReadyDocWork } from "../doc-work-decisions.ts";
import { nextTransaction } from "../next-connection.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import worker from "../worker.ts";
import {
	canReleaseOutreachStep,
	dueOutreach,
	outreachQueue,
	setOutreachControl,
} from "./campaigns.ts";
import {
	OUTREACH_FOLLOWUP_SWEEP_LIMIT,
	saveOutreachFollowupDraft,
} from "./outreach-followup.ts";
import { campaignRosters } from "./rosters.ts";

const NOW = new Date("2026-12-21T16:00:00Z");

async function fixture(t: TestContext) {
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);
	const owner = randomUUID();
	const other = randomUUID();
	await db.query(await readSchema("add-doc-preferences.sql"));
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example Partner'),
			('${other}', 'person', 'Other Partner');
		insert into app_user (id, slug, is_account_partner) values
			('${owner}', 'joe', true),
			('${other}', 'dell', true);
		insert into party_email (party_id, address, label) values
			('${owner}', 'partner@example.test', 'work'),
			('${other}', 'other@example.test', 'work');
		commit;
	`);
	const token = (
		await docLinkOwnerTransaction(connectionString, owner, (tx) =>
			issueDocLink(tx, owner),
		)
	).credential;
	const otherToken = (
		await docLinkOwnerTransaction(connectionString, other, (tx) =>
			issueDocLink(tx, other),
		)
	).credential;
	const env = { DATABASE_WRITER: { connectionString } };

	const mac = async (
		action: string,
		body: object = {},
		credential = token,
		status = 200,
		headers: Record<string, string> = {
			Accept: docWorkClaimMediaType,
			[docWorkContextHeader]: docWorkContextVersion,
		},
	) => {
		const response = await worker.request(
			`/api/engine/doc/link/work/${action}`,
			{
				method: "POST",
				headers: {
					...headers,
					Authorization: `Bearer ${credential}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify(body),
			},
			env,
		);
		assert.equal(response.status, status, await response.clone().text());
		return response.json<Record<string, unknown>>();
	};

	const sequenceId = (
		await db.query<{ id: string }>(
			"select id from lead_sequence where slug = 'startup-practices'",
		)
	).rows[0]?.id;
	assert.ok(sequenceId);

	type SeedOptions = {
		ownerId?: string;
		email: string;
		contactName?: string;
		practiceName?: string;
		city?: string;
		county?: string;
		state?: string;
		specialty?: string;
		websiteUrl?: string;
		candidateStatus?: "unreviewed" | "declined" | "suppressed";
		enrollmentStatus?:
			| "active"
			| "paused"
			| "stopped_reply"
			| "stopped_bounce"
			| "stopped_dnc"
			| "stopped_manual"
			| "draft_batch";
		dncEmail?: boolean;
		walkInNote?: string;
		signalSummary?: string;
		steps: {
			step_order: number;
			status:
				| "queued"
				| "dispatched"
				| "sent"
				| "cancelled"
				| "bounced"
				| "failed";
			scheduled_for: string;
			subject?: string;
			body?: string;
			sent_at?: string | null;
			sent_item_id?: string | null;
			sent_message_id?: string | null;
			personalized_at?: string | null;
		}[];
	};

	const seedEnrollment = async (options: SeedOptions) => {
		const ownerId = options.ownerId ?? owner;
		const candidateId = randomUUID();
		const enrollmentId = randomUUID();
		const sourceRow = {
			email: options.email,
			practice_name: options.practiceName ?? "Harbor Smile Dental",
			city: options.city ?? "Pensacola",
			county: options.county ?? "Escambia",
			state: options.state ?? "FL",
			specialty: options.specialty ?? "Dental",
			segment: "New formations",
			...(options.websiteUrl && { website_url: options.websiteUrl }),
		};
		const status = options.candidateStatus ?? "unreviewed";
		const enrollmentStatus = options.enrollmentStatus ?? "active";
		await db.query("begin");
		try {
			await db.query(
				"select set_config('engine.job', 'lead_radar', true), set_config('engine.user_id', $1, true)",
				[ownerId],
			);
			await db.query(
				`insert into candidate (id, source, source_key, source_row, name, qualification, status, reason)
				 values ($1, 'sunbiz-fl-daily', $2, $3::jsonb, $4, 'New dental startup filing', $5, $6)`,
				[
					candidateId,
					`key-${candidateId}`,
					JSON.stringify(sourceRow),
					options.contactName ?? "Dr. Avery Example",
					status,
					status === "unreviewed" ? null : "Not a fit",
				],
			);
			if (options.signalSummary) {
				await db.query(
					`insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary, source_url)
					 values ($1, 'sunbiz-fl-daily', 'entity_formed', '2026-12-01', $2, 'https://example.test/filing')`,
					[candidateId, options.signalSummary],
				);
			}
			await db.query(
				`insert into candidate_email_check (email, status, provider, checked_at)
				 values ($1, 'verified', 'zerobounce', now())
				 on conflict (email) do nothing`,
				[options.email],
			);
			await db.query(
				"select set_config('engine.job', 'lead_outreach', true), set_config('engine.user_id', $1, true)",
				[ownerId],
			);
			await db.query(
				`insert into lead_sequence_enrollment (id, sequence_id, candidate_id, owner_user_id, recipient_email,
					status, approved_by_user_id, approved_at, batch_id)
				 values ($1, $2, $3, $4, $5, $6, $7, $8, gen_random_uuid())`,
				[
					enrollmentId,
					sequenceId,
					candidateId,
					ownerId,
					options.email,
					enrollmentStatus,
					enrollmentStatus === "draft_batch" ? null : ownerId,
					enrollmentStatus === "draft_batch" ? null : "2026-12-01T15:00:00Z",
				],
			);
			if (options.walkInNote) {
				await db.query(
					`insert into lead_walkin_log (candidate_id, owner_user_id, visited_at, outcome, notes)
					 values ($1, $2, '2026-12-10T16:00:00Z', 'spoke_staff', $3)`,
					[candidateId, ownerId, options.walkInNote],
				);
			}
			if (options.dncEmail) {
				const dncParty = randomUUID();
				await db.query(
					"insert into party (id, kind, name) values ($1, 'person', 'Opted Out Contact')",
					[dncParty],
				);
				await db.query(
					"insert into party_email (party_id, address, label) values ($1, $2, 'work')",
					[dncParty, options.email],
				);
				await db.query(
					"insert into do_not_contact (party_id, reason) values ($1, 'Requested opt-out')",
					[dncParty],
				);
			}
			const sendIds = new Map<number, string>();
			for (const step of options.steps) {
				const sendId = randomUUID();
				const body = step.body ?? `Template body for touch ${step.step_order}`;
				const sha = createHash("sha256").update(body).digest("hex");
				await db.query(
					`insert into lead_outreach_send (id, enrollment_id, step_order, owner_user_id, recipient_email,
						subject, body, scheduled_for, status, sent_at, sent_item_id, sent_message_id, body_sha256, personalized_at)
					 values ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9, $10::timestamptz, $11, $12, $13, $14::timestamptz)`,
					[
						sendId,
						enrollmentId,
						step.step_order,
						ownerId,
						options.email,
						step.subject ?? `Template subject ${step.step_order}`,
						body,
						step.scheduled_for,
						step.status,
						step.sent_at ?? null,
						step.sent_item_id ?? null,
						step.sent_message_id ?? null,
						sha,
						step.personalized_at ?? null,
					],
				);
				sendIds.set(step.step_order, sendId);
			}
			await db.query("commit");
			return { candidateId, enrollmentId, sendIds };
		} catch (error) {
			await db.query("rollback");
			throw error;
		}
	};

	const sweep = (at = NOW) =>
		nextTransaction(connectionString, "save", async (tx) => {
			await sql`set local engine.job = 'doc_work'`.execute(tx);
			return sweepDocEvents(tx, at, []);
		});

	return {
		db,
		connectionString,
		owner,
		other,
		token,
		otherToken,
		mac,
		seedEnrollment,
		sweep,
	};
}

test("sweepDocEvents detects upcoming un-personalized Touch 2 and Touch 3 follow-ups and skips ineligible rows", async (t) => {
	const f = await fixture(t);

	const dueTouch2 = await f.seedEnrollment({
		email: "due-touch2@example.test",
		steps: [
			{
				step_order: 1,
				status: "sent",
				scheduled_for: "2026-12-07T15:00:00Z",
				sent_at: "2026-12-07T15:05:00Z",
				sent_item_id: "item-1",
				sent_message_id: "touch1@example.test",
			},
			{
				step_order: 2,
				status: "queued",
				scheduled_for: "2026-12-22T15:00:00Z",
			},
			{
				step_order: 3,
				status: "queued",
				scheduled_for: "2026-12-23T15:00:00Z",
			},
		],
	});

	const dueTouch3 = await f.seedEnrollment({
		email: "due-touch3@example.test",
		steps: [
			{
				step_order: 1,
				status: "sent",
				scheduled_for: "2026-11-20T15:00:00Z",
				sent_at: "2026-11-20T15:02:00Z",
				sent_item_id: "item-3-1",
			},
			{
				step_order: 2,
				status: "sent",
				scheduled_for: "2026-12-04T15:00:00Z",
				sent_at: "2026-12-04T15:02:00Z",
				sent_item_id: "item-3-2",
				personalized_at: "2026-12-03T15:00:00Z",
			},
			{
				step_order: 3,
				status: "queued",
				scheduled_for: "2026-12-20T15:00:00Z",
			},
		],
	});

	await f.seedEnrollment({
		email: "far-future@example.test",
		steps: [
			{
				step_order: 1,
				status: "sent",
				scheduled_for: "2026-12-18T15:00:00Z",
				sent_at: "2026-12-18T15:02:00Z",
				sent_item_id: "item-future",
			},
			{
				step_order: 2,
				status: "queued",
				scheduled_for: "2027-01-04T15:00:00Z",
			},
		],
	});

	await f.seedEnrollment({
		email: "touch1-unsent@example.test",
		steps: [
			{
				step_order: 1,
				status: "queued",
				scheduled_for: "2026-12-21T15:00:00Z",
			},
			{
				step_order: 2,
				status: "queued",
				scheduled_for: "2026-12-22T15:00:00Z",
			},
		],
	});

	await f.seedEnrollment({
		email: "already-personalized@example.test",
		steps: [
			{
				step_order: 1,
				status: "sent",
				scheduled_for: "2026-12-07T15:00:00Z",
				sent_at: "2026-12-07T15:02:00Z",
				sent_item_id: "item-pers",
			},
			{
				step_order: 2,
				status: "queued",
				scheduled_for: "2026-12-22T15:00:00Z",
				personalized_at: "2026-12-20T12:00:00Z",
			},
		],
	});

	for (const enrollmentStatus of [
		"paused",
		"stopped_reply",
		"stopped_bounce",
		"stopped_dnc",
	] as const) {
		await f.seedEnrollment({
			email: `${enrollmentStatus}@example.test`,
			enrollmentStatus,
			steps: [
				{
					step_order: 1,
					status: "sent",
					scheduled_for: "2026-12-07T15:00:00Z",
					sent_at: "2026-12-07T15:02:00Z",
					sent_item_id: `item-${enrollmentStatus}`,
				},
				{
					step_order: 2,
					status: "queued",
					scheduled_for: "2026-12-22T15:00:00Z",
				},
			],
		});
	}

	await f.seedEnrollment({
		email: "declined@example.test",
		candidateStatus: "declined",
		steps: [
			{
				step_order: 1,
				status: "sent",
				scheduled_for: "2026-12-07T15:00:00Z",
				sent_at: "2026-12-07T15:02:00Z",
				sent_item_id: "item-declined",
			},
			{
				step_order: 2,
				status: "queued",
				scheduled_for: "2026-12-22T15:00:00Z",
			},
		],
	});

	await f.seedEnrollment({
		email: "dnc-held@example.test",
		dncEmail: true,
		steps: [
			{
				step_order: 1,
				status: "sent",
				scheduled_for: "2026-12-07T15:00:00Z",
				sent_at: "2026-12-07T15:02:00Z",
				sent_item_id: "item-dnc",
			},
			{
				step_order: 2,
				status: "queued",
				scheduled_for: "2026-12-22T15:00:00Z",
			},
		],
	});

	const first = await f.sweep();
	assert.deepEqual(
		first
			.filter(({ occurrence_key }) =>
				occurrence_key.startsWith("outreach_followup_draft:"),
			)
			.sort((a, b) => a.occurrence_key.localeCompare(b.occurrence_key)),
		[
			{
				occurrence_key: `outreach_followup_draft:${dueTouch2.sendIds.get(2)}`,
				result: "queued",
			},
			{
				occurrence_key: `outreach_followup_draft:${dueTouch3.sendIds.get(3)}`,
				result: "queued",
			},
		].sort((a, b) => a.occurrence_key.localeCompare(b.occurrence_key)),
	);

	const second = await f.sweep();
	assert.deepEqual(
		second.filter(({ occurrence_key }) =>
			occurrence_key.startsWith("outreach_followup_draft:"),
		),
		[],
	);
});

test("Doc claim carries practice facts and prior sent touches, stays hidden from older links and Home cards, and retires stale rows", async (t) => {
	const f = await fixture(t);
	const seeded = await f.seedEnrollment({
		email: "context-check@example.test",
		contactName: "Dr. Jordan Example",
		practiceName: "Emerald Coast Smiles",
		city: "Pensacola",
		county: "Escambia",
		state: "FL",
		specialty: "Dental",
		websiteUrl: "https://emeraldsmiles.example.test",
		walkInNote: "Front desk said Dr. Example is reviewing build-out bids.",
		signalSummary: "New LLC registered in Escambia County.",
		steps: [
			{
				step_order: 1,
				status: "sent",
				scheduled_for: "2026-11-20T15:00:00Z",
				sent_at: "2026-11-20T15:05:00Z",
				sent_item_id: "item-c-1",
				sent_message_id: "c1@example.test",
				subject: "Pensacola dental office plans",
				body: "Jordan, good to connect about your new Pensacola dental office.",
			},
			{
				step_order: 2,
				status: "sent",
				scheduled_for: "2026-12-04T15:00:00Z",
				sent_at: "2026-12-04T15:05:00Z",
				sent_item_id: "item-c-2",
				sent_message_id: null,
				subject: "Re: Pensacola dental office plans",
				body: "Jordan, following up on my November note about Pensacola build-out numbers.",
				personalized_at: "2026-12-03T15:00:00Z",
			},
			{
				step_order: 3,
				status: "queued",
				scheduled_for: "2026-12-22T15:00:00Z",
			},
		],
	});
	await f.sweep();

	const legacyClaim = await f.mac("claim", {
		runner: "mac",
		supports: ["weekly_call"],
	});
	assert.deepEqual(legacyClaim, { claim: null });
	assert.deepEqual(
		await f.mac(
			"claim",
			{
				runner: "mac",
				supports: ["weekly_call", "outreach_followup_draft"],
			},
			f.otherToken,
		),
		{ claim: null },
	);

	const listed = await nextTransaction(
		f.connectionString,
		"save",
		async (tx) => {
			await sql`select set_config('engine.user_id', ${f.owner}, true)`.execute(
				tx,
			);
			return {
				ordinary: docWorkList.parse(await listWork(tx, false)),
				ready: await listReadyDocWork(tx, { includeWeekly: true }),
			};
		},
	);
	assert.deepEqual(listed.ordinary.items, []);
	assert.deepEqual(listed.ready.items, []);

	const claimed = docWorkClaimPayload.parse(
		await f.mac("claim", {
			runner: "mac",
			supports: ["weekly_call", "outreach_followup_draft"],
		}),
	);
	assert.equal(claimed.event.kind, "outreach_followup_draft");
	assert.equal(claimed.event.record_kind, "lead_outreach_send");
	assert.equal(claimed.event.record_id, seeded.sendIds.get(3));

	const followup = claimed.context.outreach_followup;
	assert.ok(followup);
	assert.equal(followup.send_id, seeded.sendIds.get(3));
	assert.equal(followup.enrollment_id, seeded.enrollmentId);
	assert.equal(followup.step_order, 3);
	assert.equal(followup.sequence_slug, "startup-practices");
	assert.equal(followup.practice.contact_name, "Dr. Jordan Example");
	assert.equal(followup.practice.practice_name, "Emerald Coast Smiles");
	assert.equal(followup.practice.city, "Pensacola");
	assert.equal(followup.practice.county, "Escambia");
	assert.equal(followup.practice.vertical, "dental");
	assert.equal(
		followup.practice.website_url,
		"https://emeraldsmiles.example.test",
	);
	assert.ok(
		followup.practice.notes.some((note) =>
			note.includes("reviewing build-out bids"),
		),
	);
	assert.ok(
		followup.practice.signals.some((signal) =>
			signal.summary.includes("New LLC registered"),
		),
	);
	assert.deepEqual(
		followup.prior_touches.map(
			({ step_order, subject, body, has_message_id }) => ({
				step_order,
				subject,
				body,
				has_message_id,
			}),
		),
		[
			{
				step_order: 1,
				subject: "Pensacola dental office plans",
				body: "Jordan, good to connect about your new Pensacola dental office.",
				has_message_id: true,
			},
			{
				step_order: 2,
				subject: "Re: Pensacola dental office plans",
				body: "Jordan, following up on my November note about Pensacola build-out numbers.",
				has_message_id: false,
			},
		],
	);
	assert.match(followup.drafting_guidance, /Touch 1/);

	const cancelled = await f.seedEnrollment({
		email: "cancelled-before-claim@example.test",
		steps: [
			{
				step_order: 1,
				status: "sent",
				scheduled_for: "2026-12-07T15:00:00Z",
				sent_at: "2026-12-07T15:02:00Z",
				sent_item_id: "item-stale-1",
			},
			{
				step_order: 2,
				status: "queued",
				scheduled_for: "2026-12-22T15:00:00Z",
			},
		],
	});
	await f.mac("finish", {
		claim_id: claimed.claim_id,
		outcome: "nothing_to_do",
		source_version: claimed.event.source_version,
		reason: "Done checking context",
	});
	await f.sweep();
	await f.db.query(`
		begin;
		set local engine.job = 'lead_outreach';
		update lead_outreach_send set status = 'cancelled', failure_reason = 'stopped_reply'
		where id = '${cancelled.sendIds.get(2)}';
		commit;
	`);
	assert.deepEqual(
		await f.mac("claim", {
			runner: "mac",
			supports: ["weekly_call", "outreach_followup_draft"],
		}),
		{ claim: null },
	);
	const retired = await f.db.query<{ state: string; why_now: string }>(
		`select w.state, w.why_now from doc_work w join doc_event e on e.id = w.event_id
		 where e.record_id = $1`,
		[cancelled.sendIds.get(2)],
	);
	assert.deepEqual(retired.rows, [
		{ state: "nothing_to_do", why_now: "source_unavailable" },
	]);
});

test("finishing Doc work saves fresh subject, body, body_sha256, and personalized_at, validates text, and refuses protected rows", async (t) => {
	const f = await fixture(t);
	const seeded = await f.seedEnrollment({
		email: "finish-save@example.test",
		steps: [
			{
				step_order: 1,
				status: "sent",
				scheduled_for: "2026-12-07T15:00:00Z",
				sent_at: "2026-12-07T15:05:00Z",
				sent_item_id: "item-fin-1",
				sent_message_id: "fin1@example.test",
				subject: "Pensacola startup space",
				body: "Avery, glad to share Pensacola dental build-out numbers.",
			},
			{
				step_order: 2,
				status: "queued",
				scheduled_for: "2026-12-22T15:00:00Z",
				subject: "Static template subject",
				body: "Static template body",
			},
		],
	});
	await f.sweep();
	const sendId = seeded.sendIds.get(2);
	assert.ok(sendId);

	const claimed = docWorkClaimPayload.parse(
		await f.mac("claim", {
			runner: "mac",
			supports: ["weekly_call", "outreach_followup_draft"],
		}),
	);

	for (const bad of [
		{
			outcome: "ready",
			source_version: claimed.event.source_version,
			title: "Missing followup",
			why_now: "Due soon",
		},
		{
			outcome: "ready",
			source_version: claimed.event.source_version,
			title: "Placeholder",
			why_now: "Due soon",
			outreach_followup: {
				subject: "Re: Pensacola startup space",
				body: "Hi [First Name], following up on my note.",
			},
		},
		{
			outcome: "ready",
			source_version: claimed.event.source_version,
			title: "Conflation",
			why_now: "Due soon",
			outreach_followup: {
				subject: "Re: Pensacola startup space",
				body: "Following up from CARR on your Pensacola space.",
			},
		},
	]) {
		await f.mac("finish", { claim_id: claimed.claim_id, ...bad }, f.token, 400);
	}

	const untouched = (
		await f.db.query<{ subject: string; personalized_at: string | null }>(
			"select subject, personalized_at from lead_outreach_send where id = $1",
			[sendId],
		)
	).rows[0];
	assert.deepEqual(untouched, {
		subject: "Static template subject",
		personalized_at: null,
	});

	const freshBody =
		"Avery,\n\nCircling back on my note about Pensacola dental build-out budgets. Happy to share recent turnkey numbers whenever helpful.\n\nBest regards,\nExample Partner";
	const expectedBody =
		"Avery,\n\nCircling back on my note about Pensacola dental build-out budgets. Happy to share recent turnkey numbers whenever helpful.";
	const expectedSha = createHash("sha256").update(expectedBody).digest("hex");

	const finished = await f.mac("finish", {
		claim_id: claimed.claim_id,
		outcome: "ready",
		source_version: claimed.event.source_version,
		title: "Drafted Touch 2 for Dr. Avery Example",
		why_now: "Touch 2 is scheduled within 3 days",
		outreach_followup: {
			subject: "Re: Pensacola startup space",
			body: freshBody,
		},
	});
	assert.equal(finished.state, "nothing_to_do");
	assert.equal(finished.outcome, "drafted");

	const saved = (
		await f.db.query<{
			subject: string;
			body: string;
			body_sha256: string;
			status: string;
			personalized_at: string | null;
			changed_by_job: string | null;
			changed_for_user_id: string | null;
		}>(
			`select subject, body, body_sha256, status, personalized_at::text, changed_by_job, changed_for_user_id
			 from lead_outreach_send where id = $1`,
			[sendId],
		)
	).rows[0];
	assert.ok(saved);
	assert.equal(saved.subject, "Re: Pensacola startup space");
	assert.equal(saved.body, expectedBody);
	assert.equal(saved.body_sha256, expectedSha);
	assert.equal(saved.status, "queued");
	assert.ok(saved.personalized_at);
	assert.equal(saved.changed_by_job, "doc_work");
	assert.equal(saved.changed_for_user_id, f.owner);

	const sentRow = await f.seedEnrollment({
		email: "sent-row@example.test",
		steps: [
			{
				step_order: 1,
				status: "sent",
				scheduled_for: "2026-12-01T15:00:00Z",
				sent_at: "2026-12-01T15:02:00Z",
				sent_item_id: "p1",
			},
			{
				step_order: 2,
				status: "sent",
				scheduled_for: "2026-12-15T15:00:00Z",
				sent_at: "2026-12-15T15:02:00Z",
				sent_item_id: "p2",
			},
		],
	});
	const cancelledRow = await f.seedEnrollment({
		email: "cancelled-row@example.test",
		steps: [
			{
				step_order: 1,
				status: "sent",
				scheduled_for: "2026-12-01T15:00:00Z",
				sent_at: "2026-12-01T15:02:00Z",
				sent_item_id: "p3",
			},
			{
				step_order: 2,
				status: "cancelled",
				scheduled_for: "2026-12-15T15:00:00Z",
			},
		],
	});
	const otherOwnerRow = await f.seedEnrollment({
		email: "other-owner@example.test",
		ownerId: f.other,
		steps: [
			{
				step_order: 1,
				status: "sent",
				scheduled_for: "2026-12-01T15:00:00Z",
				sent_at: "2026-12-01T15:02:00Z",
				sent_item_id: "p4",
			},
			{
				step_order: 2,
				status: "queued",
				scheduled_for: "2026-12-22T15:00:00Z",
			},
		],
	});

	await nextTransaction(f.connectionString, "save", async (tx) => {
		await sql`select set_config('engine.job', 'doc_work', true), set_config('engine.user_id', ${f.owner}, true)`.execute(
			tx,
		);
		for (const targetId of [
			sendId,
			sentRow.sendIds.get(2),
			cancelledRow.sendIds.get(2),
			otherOwnerRow.sendIds.get(2),
		]) {
			assert.ok(targetId);
			const attempt = await saveOutreachFollowupDraft(tx, f.owner, targetId, {
				subject: "Attempted overwrite",
				body: "Should never overwrite protected rows.",
			});
			assert.equal(attempt.status, "not_eligible");
		}
	});

	const stillOriginal = (
		await f.db.query<{ subject: string }>(
			"select subject from lead_outreach_send where id = $1",
			[sendId],
		)
	).rows[0];
	assert.equal(stillOriginal?.subject, "Re: Pensacola startup space");

	const otherOwnerStillOriginal = (
		await f.db.query<{ subject: string; personalized_at: string | null }>(
			"select subject, personalized_at from lead_outreach_send where id = $1",
			[otherOwnerRow.sendIds.get(2)],
		)
	).rows[0];
	assert.deepEqual(otherOwnerStillOriginal, {
		subject: "Template subject 2",
		personalized_at: null,
	});
});

test("dueOutreach still holds personalized follow-ups and canReleaseOutreachStep requires personalized_at", async (t) => {
	const f = await fixture(t);
	t.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2026-12-21T16:00:00Z"),
	});

	const held = await f.seedEnrollment({
		email: "held-personalized@example.test",
		steps: [
			{
				step_order: 1,
				status: "sent",
				scheduled_for: "2026-12-01T15:00:00Z",
				sent_at: "2026-12-01T15:05:00Z",
				sent_item_id: "h1",
				sent_message_id: "h1@example.test",
			},
			{
				step_order: 2,
				status: "queued",
				scheduled_for: "2026-12-20T15:00:00Z",
				subject: "Fresh Touch 2",
				body: "Avery, fresh follow-up referencing Touch 1.",
				personalized_at: "2026-12-20T14:00:00Z",
			},
		],
	});
	await f.db.query(`
		begin;
		set local engine.job = 'lead_outreach';
		update lead_outreach_send
		set scheduled_for = date_trunc('day', now(), 'America/Chicago') + interval '15 hours'
		where id = '${held.sendIds.get(2)}';
		commit;
	`);

	const { due, queue, rosters, releaseCheck } = await nextTransaction(
		f.connectionString,
		"save",
		async (tx) => {
			await sql`select set_config('engine.user_id', ${f.owner}, true)`.execute(
				tx,
			);
			await setOutreachControl(tx, f.owner, { daily_cap: 5, paused: false });
			const due = await dueOutreach(tx, f.owner, 10);
			const queue = await outreachQueue(tx, f.owner);
			const rosters = await campaignRosters(tx, {
				offset: 0,
				contract: "lead-campaign-rosters.v2",
			});
			const releaseCheck = (
				await sql<{
					step1: boolean;
					step2_personalized: boolean;
					step2_unpersonalized: boolean;
				}>`
					select
						(${canReleaseOutreachStep(sql`1`, sql`null::timestamptz`)}) as step1,
						(${canReleaseOutreachStep(sql`2`, sql`now()`)}) as step2_personalized,
						(${canReleaseOutreachStep(sql`2`, sql`null::timestamptz`)}) as step2_unpersonalized
				`.execute(tx)
			).rows[0];
			return { due, queue, rosters, releaseCheck };
		},
	);

	assert.deepEqual(due.sends, []);
	assert.deepEqual(releaseCheck, {
		step1: true,
		step2_personalized: false,
		step2_unpersonalized: false,
	});
	const queuedFollowup = queue.queue.find(
		({ recipient_email, step_order }) =>
			recipient_email === "held-personalized@example.test" && step_order === 2,
	);
	assert.ok(queuedFollowup);
	assert.equal(
		queuedFollowup.hold_reason,
		"Held: follow-ups wait until they can be sent as a reply in the original conversation",
	);
	const rosterPerson = rosters.sequences
		.flatMap(({ people }) => people)
		.find(({ name }) => name === "Dr. Avery Example");
	assert.ok(rosterPerson?.next_send && "hold_reason" in rosterPerson.next_send);
	assert.equal(
		rosterPerson.next_send.hold_reason,
		"Held: follow-ups wait until they can be sent as a reply in the original conversation",
	);
});

test("today's empty queue distinguishes future sends, held follow-ups and no active enrollments", async (t) => {
	const f = await fixture(t);
	const read = () =>
		nextTransaction(f.connectionString, "save", async (tx) => {
			await sql`select set_config('engine.user_id', ${f.owner}, true)`.execute(
				tx,
			);
			return outreachQueue(tx, f.owner);
		});
	assert.deepEqual((await read()).pending, {
		active_enrollments: 0,
		past_due: 0,
		next: null,
		held: [],
	});
	const {
		rows: [days],
	} = await f.db.query<{ next_day: string; later: string }>(`
		select ((now() at time zone 'America/Chicago')::date + 14)::text as next_day,
			((now() at time zone 'America/Chicago')::date + 30)::text as later
	`);
	assert.ok(days);
	for (const [index, day] of [
		days.next_day,
		days.next_day,
		days.later,
	].entries()) {
		await f.seedEnrollment({
			email: `future-${index}@example.test`,
			steps: [
				{ step_order: 1, status: "queued", scheduled_for: `${day}T16:00:00Z` },
			],
		});
	}
	await f.seedEnrollment({
		email: "held@example.test",
		steps: [
			{
				step_order: 2,
				status: "queued",
				scheduled_for: `${days.next_day}T16:00:00Z`,
			},
		],
	});
	await f.seedEnrollment({
		ownerId: f.other,
		email: "other-owner@example.test",
		steps: [
			{
				step_order: 1,
				status: "queued",
				scheduled_for: `${days.next_day}T16:00:00Z`,
			},
		],
	});
	const result = await read();
	assert.deepEqual(result.queue, []);
	assert.deepEqual(result.pending, {
		active_enrollments: 4,
		past_due: 0,
		next: { on: days.next_day, count: 2 },
		held: [
			{
				count: 1,
				reason:
					"Held: follow-ups wait until they can be sent as a reply in the original conversation",
			},
		],
	});
});

test("follow-up sweep is bounded and never crowds out website inquiries from the shared daily cap", async (t) => {
	const f = await fixture(t);
	const seededSendIds: string[] = [];
	for (let i = 0; i < 27; i++) {
		const scheduled = new Date(
			Date.parse("2026-12-19T15:00:00Z") + i * 3_600_000,
		).toISOString();
		const seeded = await f.seedEnrollment({
			email: `backlog-${i}@example.test`,
			steps: [
				{
					step_order: 1,
					status: "sent",
					scheduled_for: "2026-12-05T15:00:00Z",
					sent_at: "2026-12-05T15:05:00Z",
					sent_item_id: `backlog-item-${i}`,
				},
				{
					step_order: 2,
					status: "queued",
					scheduled_for: scheduled,
				},
			],
		});
		const sendId = seeded.sendIds.get(2);
		assert.ok(sendId);
		seededSendIds.push(sendId);
	}

	const inquiry1 = randomUUID();
	const inquiry2 = randomUUID();
	await f.db.query(`
		begin;
		set local engine.user_id = '${f.owner}';
		with accounts as (
			insert into social_account (platform, owner_party_id, handle)
			values ('facebook', '${f.owner}', 'example-partner-cap')
			returning id, platform
		), posts as (
			insert into post (social_account_id, platform, format, scheduled_at, status, published_at, platform_post_id)
			select id, platform, 'text', '2026-12-01T00:00Z', 'published', '2026-12-01T00:00Z', 'example-cap-post'
			from accounts
			returning id
		)
		insert into tracked_link (code, post_id, destination, offer)
		select 'sample1', posts.id, 'https://example.test/inquire/sample1', 'lease_timeline_audit'
		from posts;
		insert into marketing_inquiry (id, received_at, link_code, post_id, offer, name, email, outcome)
		select '${inquiry1}'::uuid, '2026-12-21T15:00:00Z', code, post_id, offer, 'Example Prospect One', 'site1@example.test', 'needs_review'
		from tracked_link where code = 'sample1';
		commit;
	`);

	const firstSweep = await f.sweep(NOW);
	assert.deepEqual(
		firstSweep.find(
			({ occurrence_key }) => occurrence_key === `website_inquiry:${inquiry1}`,
		),
		{ occurrence_key: `website_inquiry:${inquiry1}`, result: "queued" },
	);

	const firstFollowups = firstSweep.filter(({ occurrence_key }) =>
		occurrence_key.startsWith("outreach_followup_draft:"),
	);
	assert.equal(firstFollowups.length, OUTREACH_FOLLOWUP_SWEEP_LIMIT);
	assert.equal(
		firstFollowups.filter(({ result }) => result === "queued").length,
		DAILY_OUTREACH_FOLLOWUP_CAP,
	);
	assert.equal(
		firstFollowups.filter(({ result }) => result === "daily_cap_reached")
			.length,
		OUTREACH_FOLLOWUP_SWEEP_LIMIT - DAILY_OUTREACH_FOLLOWUP_CAP,
	);
	for (const lateId of seededSendIds.slice(OUTREACH_FOLLOWUP_SWEEP_LIMIT)) {
		assert.equal(
			firstFollowups.some(
				({ occurrence_key }) =>
					occurrence_key === `outreach_followup_draft:${lateId}`,
			),
			false,
		);
	}

	await f.db.query(`
		begin;
		set local engine.user_id = '${f.owner}';
		insert into marketing_inquiry (id, received_at, link_code, post_id, offer, name, email, outcome)
		select '${inquiry2}'::uuid, '2026-12-21T17:30:00Z', code, post_id, offer, 'Example Prospect Two', 'site2@example.test', 'needs_review'
		from tracked_link where code = 'sample1';
		commit;
	`);

	const sameDaySweep = await f.sweep(new Date("2026-12-21T18:00:00Z"));
	assert.deepEqual(
		sameDaySweep.find(
			({ occurrence_key }) => occurrence_key === `website_inquiry:${inquiry2}`,
		),
		{ occurrence_key: `website_inquiry:${inquiry2}`, result: "queued" },
	);
	const sameDayFollowups = sameDaySweep.filter(({ occurrence_key }) =>
		occurrence_key.startsWith("outreach_followup_draft:"),
	);
	assert.equal(sameDayFollowups.length, 7);
	assert.ok(
		sameDayFollowups.every(({ result }) => result === "daily_cap_reached"),
	);

	const nextDaySweep = await f.sweep(new Date("2026-12-22T06:00:00Z"));
	const nextDayFollowups = nextDaySweep.filter(({ occurrence_key }) =>
		occurrence_key.startsWith("outreach_followup_draft:"),
	);
	assert.equal(nextDayFollowups.length, 7);
	assert.ok(nextDayFollowups.every(({ result }) => result === "queued"));
});
