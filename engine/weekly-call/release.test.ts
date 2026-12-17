import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import {
	changeDocEmail,
	readDocEmailCard,
	saveDocEmailResult,
} from "../doc-email.ts";
import { docLinkOwnerTransaction } from "../doc-link.ts";
import { nextTransaction } from "../next-connection.ts";
import { jobStamp, type NextSaveEnv, userStamp } from "../next-door.ts";
import { stampNextSave } from "../next-save.ts";
import type { DatabaseEnv } from "../reader.ts";
import { replyDrafts, replyJobs } from "../reply-drafts.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { exampleReplySender } from "../test-worker.ts";
import { weeklyPrepare } from "./prepare.ts";

const JOE = "00000000-0000-4000-8000-000000000001";
const DELL = "00000000-0000-4000-8000-000000000002";
const CASEY = "00000000-0000-4000-8000-000000000003";
const LENDER = "00000000-0000-4000-8000-000000000004";
const BANKER = "00000000-0000-4000-8000-000000000005";
const DEAL = "00000000-0000-4000-8000-000000000010";
const PROPERTY = "00000000-0000-4000-8000-000000000016";
const CALL = "00000000-0000-4000-8000-000000000020";
const PARTNER_CC = "riley@example.test";
const CLIENT_EMAIL = "casey@example.test";

type Body = Record<string, unknown>;

async function releaseWorld(t: TestContext) {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const { db, writerUrl, readerUrl } = door;
	await db.query(await readSchema("add-doc-preferences.sql"));
	const tourId = randomUUID();
	const meetingId = randomUUID();
	const stepId = randomUUID();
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
		insert into app_user (id, slug, is_account_partner) values ('${JOE}', 'joe', true), ('${DELL}', 'dell', true);
		insert into party_role (party_id, role) values ('${CASEY}', 'client');
		insert into client (party_id) values ('${CASEY}');
		insert into party_email (party_id, address, label, is_primary) values
			('${JOE}', 'jordan@example.test', 'work', true),
			('${DELL}', '${PARTNER_CC}', 'work', true),
			('${CASEY}', '${CLIENT_EMAIL}', 'work', true),
			('${BANKER}', 'morgan@example.test', 'work', true);
		insert into party_company (person_id, company_id) values ('${BANKER}', '${LENDER}');
		insert into deal (id, name, owner_user_id) values ('${DEAL}', 'Example Clinic', '${JOE}');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${DEAL}', '2026-11-01', 'research');
		set local session_replication_role = replica;
		update deal_phase_change set changed_at = '2026-11-01T00:00Z';
		set local session_replication_role = origin;
		insert into deal_party (deal_id, party_id, role) values ('${DEAL}', '${CASEY}', 'client');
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
		insert into next_step (id, what, deal_id, owner_party_id, due_on)
			values ('${stepId}', 'Confirm suite choice', '${DEAL}', '${CASEY}', '2026-12-18');
		set local session_replication_role = replica;
		update tour_plan set changed_at = '2026-12-11T16:00Z' where id = '${tourId}';
		update next_step set changed_at = '2026-12-10T15:00Z' where id = '${stepId}';
		set local session_replication_role = origin;
		commit;
	`);

	const partnerApp = new Hono<DatabaseEnv & NextSaveEnv>()
		.use(async (c, next) => {
			const slug = c.req.header("x-partner") ?? "joe";
			c.set("partner", { slug, display: slug });
			await next();
		})
		.use(userStamp)
		.route("/", weeklyPrepare)
		.route("/", replyDrafts)
		.post("/doc/email-drafts/:id/approval", changeDocEmail("approve"))
		.get("/doc/email-drafts/:id", async (c) => {
			const card = await nextTransaction(writerUrl, "job", async (tx) => {
				await stampNextSave(tx, c.get("stamp"));
				return readDocEmailCard(tx, c.req.param("id"));
			});
			return c.json(card);
		});

	const jobApp = new Hono<DatabaseEnv & NextSaveEnv>()
		.use(jobStamp)
		.route("/", replyJobs);

	const env = (extra: Record<string, unknown> = {}) => ({
		DATABASE: { connectionString: readerUrl },
		DATABASE_WRITER: { connectionString: writerUrl },
		OUTLOOK_REPLY_SENDER: exampleReplySender,
		...extra,
	});

	const partner = async (
		method: string,
		path: string,
		body?: Body,
		envExtra: Record<string, unknown> = {},
	): Promise<[number, Body]> => {
		const res = await partnerApp.request(
			path,
			{
				method,
				headers: {
					"x-partner": "joe",
					...(body ? { "content-type": "application/json" } : {}),
				},
				...(body ? { body: JSON.stringify(body) } : {}),
			},
			env(envExtra),
		);
		return [res.status, (await res.json()) as Body];
	};

	const job = async (
		method: string,
		path: string,
		body?: Body,
		envExtra: Record<string, unknown> = {},
	): Promise<[number, Body]> => {
		const res = await jobApp.request(
			path,
			{
				method,
				headers: {
					"Engine-Job": "mail_capture",
					"Engine-For-User": "joe",
					...(body ? { "content-type": "application/json" } : {}),
				},
				...(body ? { body: JSON.stringify(body) } : {}),
			},
			env(envExtra),
		);
		return [res.status, (await res.json()) as Body];
	};

	const message = {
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

	const approveWeekly = async () => {
		const {
			rows: [callRow],
		} = await db.query<{ revision: number }>(
			"select revision from weekly_call where id = $1",
			[CALL],
		);
		assert.ok(callRow);
		const [ps, pb] = await partner("POST", `/weekly-calls/${CALL}/prepare`, {
			idempotency_key: randomUUID(),
			revision: callRow.revision,
			facts: [],
		});
		assert.equal(ps, 200, JSON.stringify(pb));
		const updateId = (
			pb.preparation as {
				copies: { update_id: string; contact_id: string }[];
			}[]
		)[0]?.copies.find((c) => c.contact_id === CASEY)?.update_id;
		assert.ok(updateId);
		const chatId = randomUUID();
		const turnId = randomUUID();
		const proposal = {
			kind: "new_email",
			target: {
				ref: { kind: "deal", id: DEAL },
				label: "Example Clinic",
				href: `/deals?deal=${DEAL}`,
			},
			recipients: [CLIENT_EMAIL],
			...message,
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
		const [as, card] = await partner(
			"POST",
			`/doc/email-drafts/${turnId}/approval`,
			{
				idempotency_key: randomUUID(),
				version: 1,
				recipients: [CLIENT_EMAIL],
				cc: PARTNER_CC,
				...message,
			},
		);
		assert.equal(as, 200, JSON.stringify(card));
		const [copy] = card.copies as { draft_id: string; version: number }[];
		assert.ok(copy);
		return { updateId, turnId, copyId: copy.draft_id, version: copy.version };
	};

	const claim = async (copyId: string, version: number) => {
		const [status, lease] = await job("POST", `/reply-drafts/${copyId}/claim`, {
			idempotency_key: randomUUID(),
			version,
		});
		assert.equal(status, 200, JSON.stringify(lease));
		return {
			version,
			claim_token: lease.claim_token as string,
			manifest_sha256: lease.manifest_sha256 as string,
			attempt_id: randomUUID(),
		};
	};

	const readRelease = (copyId: string, version: number) =>
		db
			.query(
				"select outcome, dispatched_at, review_required_at, claim_token, attempt_id, binding_id, sent_item_id, confirmed_at, failure_reason from reply_draft_release where draft_id = $1 and approved_revision = $2",
				[copyId, version],
			)
			.then(({ rows: [row] }) => row);

	return {
		db,
		writerUrl,
		partner,
		job,
		approveWeekly,
		claim,
		readRelease,
		message,
	};
}

test("pre-dispatch refusal on hold, ended relationship, or basis change goes to review_required_at with no send", async (t) => {
	for (const mutation of [
		{
			name: "contact hold after claim",
			sql: `insert into do_not_contact (party_id, reason) values ('${CASEY}', 'Hold requested')`,
		},
		{
			name: "ended relationship after claim",
			sql: `delete from deal_party where deal_id = '${DEAL}' and party_id = '${CASEY}'`,
		},
		{
			name: "weekly basis change after claim",
			sql: `update next_step set due_on = '2026-12-20' where deal_id = '${DEAL}' and owner_party_id = '${CASEY}'`,
		},
		{
			name: "partner CC change after claim",
			sql: `update party_email set address = 'new-riley@example.test' where party_id = '${DELL}' and is_primary`,
		},
	]) {
		const w = await releaseWorld(t);
		const { updateId, copyId, version } = await w.approveWeekly();
		const lease = await w.claim(copyId, version);
		await w.db.query(
			`begin; set local engine.job = 'old_system'; ${mutation.sql}; commit;`,
		);
		const [status, body] = await w.job(
			"POST",
			`/reply-drafts/${copyId}/dispatch`,
			{
				idempotency_key: randomUUID(),
				...lease,
			},
		);
		assert.equal(status, 409, `${mutation.name}: ${JSON.stringify(body)}`);
		const row = await w.readRelease(copyId, version);
		assert.equal(row.outcome, "pending", mutation.name);
		assert.equal(row.dispatched_at, null, mutation.name);
		assert.equal(row.claim_token, null, mutation.name);
		assert.ok(
			row.review_required_at,
			`${mutation.name} must set review_required_at`,
		);

		// Conclusively unsent stopped release allows retiring the weekly_update.
		await w.db.query("begin");
		await w.db.query("set local engine.job = 'old_system'");
		await w.db.query(
			"update weekly_update set retired_at = now() where id = $1",
			[updateId],
		);
		await w.db.query("commit");
	}
});

test("release vs contact hold race during sender check stops with review_required_at and zero send", async (t) => {
	const w = await releaseWorld(t);
	const { copyId, version } = await w.approveWeekly();
	const lease = await w.claim(copyId, version);
	const [status, body] = await w.job(
		"POST",
		`/reply-drafts/${copyId}/dispatch`,
		{ idempotency_key: randomUUID(), ...lease },
		{
			OUTLOOK_REPLY_SENDER: {
				async profiles(mailbox: string) {
					await w.db.query(
						`begin; set local engine.job = 'old_system';
						insert into do_not_contact (party_id, reason) values ('${CASEY}', 'Race hold');
						commit;`,
					);
					return exampleReplySender.profiles(mailbox);
				},
			},
		},
	);
	assert.equal(status, 409, JSON.stringify(body));
	const row = await w.readRelease(copyId, version);
	assert.equal(row.dispatched_at, null);
	assert.equal(row.outcome, "pending");
	assert.ok(row.review_required_at);
});

test("uncertain dispatch stays pending (never retried), and only confirmed_sent counts as sent", async (t) => {
	const w = await releaseWorld(t);
	const { updateId, turnId, copyId, version } = await w.approveWeekly();
	const lease = await w.claim(copyId, version);

	// Dispatch granted -> pending (uncertain until confirmed_sent).
	const [dStatus, dBody] = await w.job(
		"POST",
		`/reply-drafts/${copyId}/dispatch`,
		{
			idempotency_key: randomUUID(),
			...lease,
		},
	);
	assert.equal(dStatus, 200, JSON.stringify(dBody));
	assert.equal(dBody.granted, true);

	// Repeat dispatch returns granted: false (never sends twice).
	const [d2Status, d2Body] = await w.job(
		"POST",
		`/reply-drafts/${copyId}/dispatch`,
		{
			idempotency_key: randomUUID(),
			...lease,
		},
	);
	assert.equal(d2Status, 200);
	assert.equal(d2Body.granted, false);

	// Cannot retry an uncertain pending dispatch.
	const [retryStatus] = await w.partner(
		"POST",
		`/reply-drafts/${copyId}/retry`,
		{
			idempotency_key: randomUUID(),
			version,
			attempt_id: randomUUID(),
			previous_attempt_id: lease.attempt_id,
		},
	);
	assert.equal(retryStatus, 409);

	// Cannot retire an unresolved dispatched weekly_update.
	await assert.rejects(async () => {
		await w.db.query("begin");
		try {
			await w.db.query("set local engine.job = 'old_system'");
			await w.db.query(
				"update weekly_update set retired_at = now() where id = $1",
				[updateId],
			);
			await w.db.query("commit");
		} catch (error) {
			await w.db.query("rollback");
			throw error;
		}
	});

	// Bind + reconcile Sent capture -> confirmed_sent.
	const bindingId = `binding-${randomUUID()}`;
	const sentItemId = `sent-${randomUUID()}`;
	const sentActivityId = randomUUID();
	await w.db.query(`
		begin; set local engine.job = 'old_system';
		insert into activity (id, kind, happened_at) values ('${sentActivityId}', 'email', now());
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${sentActivityId}', '<${sentItemId}@example.test>', 'jordan@example.test', '${w.message.subject}', '${w.message.body}');
		insert into email_recipient (activity_id, kind, address, position) values
			('${sentActivityId}', 'to', '${CLIENT_EMAIL}', 1),
			('${sentActivityId}', 'cc', '${PARTNER_CC}', 2);
		insert into email_mailbox (activity_id, user_id) values ('${sentActivityId}', '${JOE}');
		insert into reply_draft_sent_capture (mailbox_user_id, sent_item_id, binding_id, sent_at, email_activity_id)
			values ('${JOE}', '${sentItemId}', '${bindingId}', now(), '${sentActivityId}');
		commit;
	`);
	const [bStatus] = await w.job("POST", `/reply-drafts/${copyId}/binding`, {
		idempotency_key: randomUUID(),
		version,
		attempt_id: lease.attempt_id,
		binding_id: bindingId,
	});
	assert.equal(bStatus, 200);
	const confirmed = await w.readRelease(copyId, version);
	assert.equal(confirmed.outcome, "confirmed_sent");
	assert.ok(confirmed.confirmed_at);
	const [, card] = await w.partner("GET", `/doc/email-drafts/${turnId}`);
	assert.equal(
		(card.copies as { outcome: string }[])[0]?.outcome,
		"confirmed_sent",
	);
});

test("definite failure supports attempt-specific retry, deduplicates concurrent retries, and refuses retry after hold", async (t) => {
	const w = await releaseWorld(t);
	const { copyId, version } = await w.approveWeekly();
	const lease = await w.claim(copyId, version);

	// Definite pre-send failure.
	const [fStatus] = await w.job("POST", `/reply-drafts/${copyId}/failure`, {
		idempotency_key: randomUUID(),
		version,
		attempt_id: lease.attempt_id,
		claim_token: lease.claim_token,
		kind: "not_submitted",
		reason: "Outlook draft failed before submit",
		failed_at: "2026-12-14T17:00:00Z",
	});
	assert.equal(fStatus, 200);

	// Wrong previous_attempt_id is refused.
	const [wrongRetry] = await w.partner(
		"POST",
		`/reply-drafts/${copyId}/retry`,
		{
			idempotency_key: randomUUID(),
			version,
			attempt_id: randomUUID(),
			previous_attempt_id: randomUUID(),
		},
	);
	assert.equal(wrongRetry, 409);

	// Duplicated concurrent retry with same previous_attempt_id creates exactly one successor release.
	const retryResults = await Promise.all([
		w.partner("POST", `/reply-drafts/${copyId}/retry`, {
			idempotency_key: randomUUID(),
			version,
			attempt_id: randomUUID(),
			previous_attempt_id: lease.attempt_id,
		}),
		w.partner("POST", `/reply-drafts/${copyId}/retry`, {
			idempotency_key: randomUUID(),
			version,
			attempt_id: randomUUID(),
			previous_attempt_id: lease.attempt_id,
		}),
	]);
	assert.deepEqual(
		retryResults.map(([s]) => s),
		[200, 200],
	);
	assert.equal(
		retryResults[0]?.[1].attempt_id,
		retryResults[1]?.[1].attempt_id,
	);
	assert.equal(retryResults[0]?.[1].version, version + 1);
	const { rowCount } = await w.db.query(
		"select 1 from reply_draft_release where draft_id = $1",
		[copyId],
	);
	assert.equal(rowCount, 2);

	// Fail the retry attempt, add a contact hold, then confirm retry is refused.
	const lease2 = await w.claim(copyId, version + 1);
	const attempt2 = retryResults[0]?.[1].attempt_id as string;
	await w.job("POST", `/reply-drafts/${copyId}/failure`, {
		idempotency_key: randomUUID(),
		version: version + 1,
		attempt_id: attempt2,
		claim_token: lease2.claim_token,
		kind: "not_submitted",
		reason: "Second failure",
		failed_at: "2026-12-14T17:05:00Z",
	});
	await w.db.query(
		`begin; set local engine.job = 'old_system';
		insert into do_not_contact (party_id, reason) values ('${CASEY}', 'Hold before retry');
		commit;`,
	);
	const [heldRetry, heldBody] = await w.partner(
		"POST",
		`/reply-drafts/${copyId}/retry`,
		{
			idempotency_key: randomUUID(),
			version: version + 1,
			attempt_id: randomUUID(),
			previous_attempt_id: attempt2,
		},
	);
	assert.equal(heldRetry, 409, JSON.stringify(heldBody));
	const { rowCount: countAfter } = await w.db.query(
		"select 1 from reply_draft_release where draft_id = $1",
		[copyId],
	);
	assert.equal(countAfter, 2);
});

test("retry refuses a weekly basis change and sender unavailability stops dispatch without sending", async (t) => {
	const w = await releaseWorld(t);
	const { copyId, version } = await w.approveWeekly();

	// Sender unavailability stops claim and dispatch with 422 and zero send.
	const [noSenderClaim, claimBody] = await w.job(
		"POST",
		`/reply-drafts/${copyId}/claim`,
		{ idempotency_key: randomUUID(), version },
		{ OUTLOOK_REPLY_SENDER: undefined },
	);
	assert.equal(noSenderClaim, 422, JSON.stringify(claimBody));
	assert.equal(claimBody.error, "managed_transport_unavailable");

	const lease = await w.claim(copyId, version);
	const [noSenderDispatch, dispatchBody] = await w.job(
		"POST",
		`/reply-drafts/${copyId}/dispatch`,
		{ idempotency_key: randomUUID(), ...lease },
		{ OUTLOOK_REPLY_SENDER: undefined },
	);
	assert.equal(noSenderDispatch, 422, JSON.stringify(dispatchBody));
	assert.equal((await w.readRelease(copyId, version)).dispatched_at, null);

	// Fail attempt, change weekly basis, verify retry is refused without creating a successor.
	await w.job("POST", `/reply-drafts/${copyId}/failure`, {
		idempotency_key: randomUUID(),
		version,
		attempt_id: lease.attempt_id,
		claim_token: lease.claim_token,
		kind: "not_submitted",
		reason: "Transient failure",
		failed_at: "2026-12-14T17:10:00Z",
	});
	await w.db.query(
		`begin; set local engine.job = 'old_system';
		update next_step set due_on = '2026-12-24' where deal_id = '${DEAL}' and owner_party_id = '${CASEY}';
		commit;`,
	);
	const [basisRetry, retryBody] = await w.partner(
		"POST",
		`/reply-drafts/${copyId}/retry`,
		{
			idempotency_key: randomUUID(),
			version,
			attempt_id: randomUUID(),
			previous_attempt_id: lease.attempt_id,
		},
	);
	assert.equal(basisRetry, 409, JSON.stringify(retryBody));
	assert.equal(retryBody.reason, "weekly_basis_changed");
	assert.equal(
		(
			await w.db.query(
				"select 1 from reply_draft_release where draft_id = $1",
				[copyId],
			)
		).rowCount,
		1,
	);
});

test("ordinary mail controls continue to approve with edited copy and dispatch normally", async (t) => {
	const w = await releaseWorld(t);
	const chatId = randomUUID();
	const turnId = randomUUID();
	const proposal = {
		kind: "new_email",
		target: {
			ref: { kind: "deal", id: DEAL },
			label: "Example Clinic",
			href: `/deals?deal=${DEAL}`,
		},
		recipients: [CLIENT_EMAIL],
		subject: "Ordinary subject",
		body: "Original ordinary body.",
	};
	await w.db.query("begin");
	await w.db.query("set local engine.job = 'old_system'");
	await w.db.query(
		"insert into doc_conversation (id, owner_user_id) values ($1, $2)",
		[chatId, JOE],
	);
	await w.db.query(
		`insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state, context, answer)
		values ($1, $2, $3, 1, $1, 'hash', 'Draft ordinary email', 'answered', $4, $5)`,
		[
			turnId,
			chatId,
			JOE,
			JSON.stringify({ kind: "deal", id: DEAL }),
			JSON.stringify({ kind: "answer", text: "Review.", proposal }),
		],
	);
	await w.db.query("commit");
	await docLinkOwnerTransaction(w.writerUrl, JOE, (tx) =>
		saveDocEmailResult(tx, { id: turnId, conversation_id: chatId }, proposal),
	);
	// Ordinary draft approval still permits edited subject/body in the approval request.
	const [as, card] = await w.partner(
		"POST",
		`/doc/email-drafts/${turnId}/approval`,
		{
			idempotency_key: randomUUID(),
			version: 1,
			recipients: [CLIENT_EMAIL],
			cc: PARTNER_CC,
			subject: "Edited at approval",
			body: "Edited ordinary body at approval.",
		},
	);
	assert.equal(as, 200, JSON.stringify(card));
	const [copy] = card.copies as { draft_id: string; version: number }[];
	assert.ok(copy);
	const lease = await w.claim(copy.draft_id, copy.version);
	const [ds, db] = await w.job(
		"POST",
		`/reply-drafts/${copy.draft_id}/dispatch`,
		{
			idempotency_key: randomUUID(),
			...lease,
		},
	);
	assert.equal(ds, 200, JSON.stringify(db));
	assert.equal(db.granted, true);
});
