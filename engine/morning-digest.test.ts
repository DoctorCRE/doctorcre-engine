import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import type { AttentionSweepPush } from "./attention-sweeps.ts";
import { runContractDateWarnings } from "./deals/date-warnings.ts";
import {
	DEFAULT_MORNING_DIGEST_DELIVERY_TIME,
	dispatchMorningDigestPushes,
	formatContractWarningLine,
	MORNING_DIGEST_CUTOFF_TIME,
	type MorningDigestPushPayload,
	type MorningDigestPushSender,
	morningDigestDedupeKey,
	runMorningDigest,
} from "./morning-digest.ts";
import { readSchema } from "./test-copy.ts";
import { workingDocTurn } from "./test-doc-skill-update.ts";
import { doorTest } from "./test-door.ts";

const joeCaller = { user: "partner_a" };
const dellCaller = { user: "partner_b" };
const digestJob = { job: "morning_digest" };

async function digestFixture(t: TestContext) {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const partnerA = randomUUID();
	const partnerB = randomUUID();
	const deal = randomUUID();
	const dealTwo = randomUUID();
	const dellDeal = randomUUID();
	await door.db.query(`begin;
		set local engine.job = 'old_system';
		insert into phase (slug, label) values ('negotiation', 'Negotiating'), ('closed', 'Closed');
		insert into deal_kind (slug, label) values ('lease', 'Lease');
		insert into party (id, kind, name) values
			('${partnerA}', 'person', 'Example Partner A'),
			('${partnerB}', 'person', 'Example Partner B');
		insert into app_user (id, slug, is_account_partner) values
			('${partnerA}', 'partner_a', true),
			('${partnerB}', 'partner_b', true);
		insert into deal (id, name, kind, owner_user_id) values
			('${deal}', 'Example Clinic Lease', 'lease', '${partnerA}'),
			('${dealTwo}', 'Example Dental Expansion', 'lease', '${partnerA}'),
			('${dellDeal}', 'Example Surgery Center', 'lease', '${partnerB}');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${deal}', '2026-01-01T12:00:00Z', 'negotiation'),
			('${dealTwo}', '2026-01-01T12:00:00Z', 'negotiation'),
			('${dellDeal}', '2026-01-01T12:00:00Z', 'negotiation');
		commit;`);

	const setPushPreference = async (
		userId: string,
		{
			pushToDevice,
			quietFrom = null,
			quietUntil = null,
			timeZone = "America/Chicago",
		}: {
			pushToDevice: boolean;
			quietFrom?: string | null;
			quietUntil?: string | null;
			timeZone?: string;
		},
	) => {
		await door.db.query("begin");
		try {
			await door.db.query("select set_config('engine.user_id', $1, true)", [
				userId,
			]);
			await door.db.query(
				`insert into user_preference (user_id, time_zone, quiet_from, quiet_until, push_to_device)
				values ($1, $2, $3, $4, $5)
				on conflict (user_id) do update set
					time_zone = excluded.time_zone,
					quiet_from = excluded.quiet_from,
					quiet_until = excluded.quiet_until,
					push_to_device = excluded.push_to_device`,
				[userId, timeZone, quietFrom, quietUntil, pushToDevice],
			);
			await door.db.query("commit");
		} catch (error) {
			await door.db.query("rollback");
			throw error;
		}
	};

	const setMorningPreference = async (
		caller: typeof joeCaller,
		{
			enabled,
			deliveryTime = DEFAULT_MORNING_DIGEST_DELIVERY_TIME,
			expectedRevision,
		}: {
			enabled: boolean;
			deliveryTime?: string;
			expectedRevision?: number;
		},
	) => {
		const [status, body] = await door.save(
			caller,
			"preferences/morning-summary",
			{
				idempotency_key: randomUUID(),
				enabled,
				delivery_time: deliveryTime,
				...(expectedRevision !== undefined && {
					expected_revision: expectedRevision,
				}),
			},
		);
		assert.equal(status, 200, JSON.stringify(body));
		return body;
	};

	const seedAgenda = async (
		userId: string,
		observedAt: string,
		meetings: { start: string; end: string; title: string }[],
	) => {
		const snapshot = {
			schema: "carr-calendar-agenda.v1",
			observed_at: observedAt,
			items: meetings.map((item) => ({
				...item,
				organizer: { name: "Example Host", email: "host@example.test" },
				attendees: [],
			})),
			follow_up_reviews: [],
			warnings: [],
		};
		await door.db.query("begin");
		try {
			await door.db.query("set local engine.job = 'mail_capture'");
			await door.db.query("select set_config('engine.user_id', $1, true)", [
				userId,
			]);
			await door.db.query(
				`insert into calendar_agenda (user_id, observed_at, snapshot)
				values ($1, $2::timestamptz, $3::json)
				on conflict (user_id) do update set observed_at = excluded.observed_at, snapshot = excluded.snapshot`,
				[userId, observedAt, JSON.stringify(snapshot)],
			);
			await door.db.query("commit");
		} catch (error) {
			await door.db.query("rollback");
			throw error;
		}
	};

	const addDeal = async (name: string, ownerId: string) => {
		const dealId = randomUUID();
		await door.db.query("begin");
		try {
			await door.db.query("set local engine.job = 'old_system'");
			await door.db.query(
				`insert into deal (id, name, kind, owner_user_id) values ($1, $2, 'lease', $3)`,
				[dealId, name, ownerId],
			);
			await door.db.query(
				`insert into deal_phase_change (deal_id, happened_at, phase) values ($1, '2026-01-01T12:00:00Z', 'negotiation')`,
				[dealId],
			);
			await door.db.query("commit");
		} catch (error) {
			await door.db.query("rollback");
			throw error;
		}
		return dealId;
	};

	const addStep = async ({
		dealId,
		ownerId,
		what,
		dueOn,
		holdUntil = null,
		snoozedUntil = null,
		dropped = false,
	}: {
		dealId: string;
		ownerId: string;
		what: string;
		dueOn: string;
		holdUntil?: string | null;
		snoozedUntil?: string | null;
		dropped?: boolean;
	}) => {
		const stepId = randomUUID();
		await door.db.query("begin");
		try {
			await door.db.query("set local engine.job = 'old_system'");
			if (dropped) {
				const callId = randomUUID();
				await door.db.query(
					`insert into activity (id, kind, happened_at) values ($1, 'call', '2026-06-06T12:00:00Z')`,
					[callId],
				);
				await door.db.query(
					`insert into activity_about (activity_id, deal_id) values ($1, $2)`,
					[callId, dealId],
				);
				await door.db.query(
					`insert into next_step (id, deal_id, owner_party_id, what, due_on, hold_until, call_activity_id, call_evidence_quote)
					values ($1, $2, $3, $4, $5::date, $6::date, $7, 'Example quote')`,
					[stepId, dealId, ownerId, what, dueOn, holdUntil, callId],
				);
				await door.db.query(
					`insert into home_mark (user_id, call_follow_up_id, disposition, drop_reason)
					values ($1, $2, 'dropped', 'Already handled')`,
					[ownerId, stepId],
				);
			} else {
				await door.db.query(
					`insert into next_step (id, deal_id, owner_party_id, what, due_on, hold_until)
					values ($1, $2, $3, $4, $5::date, $6::date)`,
					[stepId, dealId, ownerId, what, dueOn, holdUntil],
				);
				if (snoozedUntil) {
					await door.db.query(
						`insert into home_mark (user_id, next_step_id, disposition, snoozed_until)
						values ($1, $2, 'snoozed', $3::timestamptz)`,
						[ownerId, stepId, snoozedUntil],
					);
				}
			}
			await door.db.query("commit");
		} catch (error) {
			await door.db.query("rollback");
			throw error;
		}
		return stepId;
	};

	const addPendingReplyDraft = async ({
		ownerId,
		dealId,
		happenedAt,
		subject,
		dismissed = false,
	}: {
		ownerId: string;
		dealId: string;
		happenedAt: string;
		subject: string;
		dismissed?: boolean;
	}) => {
		const emailId = randomUUID();
		const draftId = randomUUID();
		await door.db.query("begin");
		try {
			await door.db.query("set local engine.job = 'old_system'");
			await door.db.query(
				`insert into activity (id, kind, happened_at) values ($1, 'email', $2::timestamptz)`,
				[emailId, happenedAt],
			);
			await door.db.query(
				`insert into email (activity_id, message_id, sender, subject, body)
				values ($1, $2, 'contact@example.test', $3, 'Example message body')`,
				[emailId, `<${emailId}@example.test>`, subject],
			);
			await door.db.query(
				`insert into email_mailbox (activity_id, user_id) values ($1, $2)`,
				[emailId, ownerId],
			);
			await door.db.query(
				`insert into activity_about (activity_id, deal_id) values ($1, $2)`,
				[emailId, dealId],
			);
			await door.db.query(
				`insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
				values ($1, $2, $3, 'old_system', $4, 'Example reply body', 'Example message body')`,
				[draftId, emailId, ownerId, `Re: ${subject}`],
			);
			if (dismissed) {
				await door.db.query("set local engine.job = ''");
				await door.db.query("select set_config('engine.user_id', $1, true)", [
					ownerId,
				]);
				await door.db.query(
					`update reply_draft set status = 'dismissed', decided_at = $2::timestamptz, dismiss_reason = 'Already replied' where id = $1`,
					[draftId, happenedAt],
				);
			}
			await door.db.query("commit");
		} catch (error) {
			await door.db.query("rollback");
			throw error;
		}
		return draftId;
	};

	const addConfirmedDate = async (
		dealId: string,
		kind: string,
		dueOn: string,
		caller = joeCaller,
	) => {
		const [status, body] = await door.save(
			caller,
			`deals/${dealId}/critical-dates`,
			{
				idempotency_key: randomUUID(),
				kind,
				due_on: dueOn,
				source: "Example executed lease",
			},
		);
		assert.equal(status, 201, JSON.stringify(body));
		return body.critical_date_id as string;
	};

	const runAt = (iso: string, sender?: MorningDigestPushSender) =>
		runMorningDigest(
			{
				DATABASE: { connectionString: door.readerUrl },
				DATABASE_WRITER: { connectionString: door.writerUrl },
				...(sender && { MORNING_DIGEST_PUSH: sender }),
			},
			new Date(iso),
		);

	const sweepWarningsAt = (iso: string) =>
		runContractDateWarnings(
			{ DATABASE_WRITER: { connectionString: door.writerUrl } },
			new Date(iso),
		);

	return {
		...door,
		partnerA,
		partnerB,
		deal,
		dealTwo,
		dellDeal,
		setPushPreference,
		setMorningPreference,
		seedAgenda,
		addDeal,
		addStep,
		addPendingReplyDraft,
		addConfirmedDate,
		runAt,
		sweepWarningsAt,
	};
}

test("G15 defaults off and sends independently at each partner's chosen Central time with exact Home destination and counts", async (t) => {
	const fx = await digestFixture(t);
	assert.equal(DEFAULT_MORNING_DIGEST_DELIVERY_TIME, "07:30");
	assert.equal(MORNING_DIGEST_CUTOFF_TIME, "12:00");

	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });
	await fx.setPushPreference(fx.partnerB, { pushToDevice: true });

	const delivered: MorningDigestPushPayload[] = [];
	const sender: MorningDigestPushSender = {
		deliver: async (payload) => {
			delivered.push(payload);
			return { status: "delivered" };
		},
	};

	// Both partners start default OFF: zero rows created, zero pushes sent.
	const defaultOff = await fx.runAt("2026-06-10T13:00:00Z", sender);
	assert.deepEqual(defaultOff.sweep, { created: 0, existing: 0 });
	assert.equal(defaultOff.push.delivered, 0);
	assert.equal(delivered.length, 0);

	// Enable Partner A at 07:30 Central and Partner B at 08:15 Central on 2026-06-09 (effective before 2026-06-10).
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-06-09T15:00:00Z"),
	});
	await fx.setMorningPreference(joeCaller, {
		enabled: true,
		deliveryTime: "07:30",
	});
	await fx.setMorningPreference(dellCaller, {
		enabled: true,
		deliveryTime: "08:15",
	});

	// Seed Partner A's authorized Home facts for 2026-06-10 (CDT, UTC-5):
	// - 2 meetings today (1 tomorrow should NOT count)
	// - 1 late step (due 2026-06-08), 1 due today (2026-06-10), 1 future (2026-06-12), 1 held, 1 snoozed, 1 dropped
	// - 1 pending reply draft (1 dropped reply draft should NOT count)
	await fx.seedAgenda(fx.partnerA, "2026-06-10T11:00:00Z", [
		{
			start: "2026-06-10T14:00:00Z",
			end: "2026-06-10T14:30:00Z",
			title: "Example site tour",
		},
		{
			start: "2026-06-10T19:00:00Z",
			end: "2026-06-10T19:30:00Z",
			title: "Example broker call",
		},
		{
			start: "2026-06-11T15:00:00Z",
			end: "2026-06-11T15:30:00Z",
			title: "Tomorrow meeting",
		},
	]);
	await fx.addStep({
		dealId: fx.deal,
		ownerId: fx.partnerA,
		what: "Send revised LOI",
		dueOn: "2026-06-08",
	});
	await fx.addStep({
		dealId: fx.dealTwo,
		ownerId: fx.partnerA,
		what: "Confirm tour time",
		dueOn: "2026-06-10",
	});
	await fx.addStep({
		dealId: await fx.addDeal("Example Future Deal", fx.partnerA),
		ownerId: fx.partnerA,
		what: "Future follow-up",
		dueOn: "2026-06-12",
	});
	await fx.addStep({
		dealId: await fx.addDeal("Example Held Deal", fx.partnerA),
		ownerId: fx.partnerA,
		what: "Held step",
		dueOn: "2026-06-07",
		holdUntil: "2026-06-15",
	});
	await fx.addStep({
		dealId: await fx.addDeal("Example Snoozed Deal", fx.partnerA),
		ownerId: fx.partnerA,
		what: "Snoozed step",
		dueOn: "2026-06-07",
		snoozedUntil: "2026-06-11T14:00:00Z",
	});
	await fx.addStep({
		dealId: await fx.addDeal("Example Dropped Deal", fx.partnerA),
		ownerId: fx.partnerA,
		what: "Dropped step",
		dueOn: "2026-06-07",
		dropped: true,
	});
	await fx.addPendingReplyDraft({
		ownerId: fx.partnerA,
		dealId: fx.deal,
		happenedAt: "2026-06-10T10:00:00Z",
		subject: "Lease comments",
	});
	await fx.addPendingReplyDraft({
		ownerId: fx.partnerA,
		dealId: fx.deal,
		happenedAt: "2026-06-10T10:05:00Z",
		subject: "Dismissed draft",
		dismissed: true,
	});

	// Partner B has 0 meetings, 1 late step on dellDeal, and 0 waiting replies (Partner A's facts must never leak to Partner B).
	await fx.addStep({
		dealId: fx.dellDeal,
		ownerId: fx.partnerB,
		what: "Call attorney",
		dueOn: "2026-06-09",
	});

	// 2026-06-10 07:29 CDT (12:29Z): sweeps both, sends neither yet.
	const beforeJoe = await fx.runAt("2026-06-10T12:29:00Z", sender);
	assert.deepEqual(beforeJoe.sweep, { created: 2, existing: 0 });
	assert.equal(beforeJoe.push.delivered, 0);

	// 2026-06-10 07:30 CDT (12:30Z): Partner A sends; Partner B still waits for 08:15.
	const atJoe = await fx.runAt("2026-06-10T12:30:00Z", sender);
	assert.deepEqual(atJoe.sweep, { created: 0, existing: 2 });
	assert.equal(atJoe.push.delivered, 1);
	assert.equal(delivered.length, 1);
	assert.deepEqual(delivered[0], {
		dedupe_key: morningDigestDedupeKey(fx.partnerA, "2026-06-10"),
		delivery_id: delivered[0]?.delivery_id,
		user_id: fx.partnerA,
		summary_on: "2026-06-10",
		scheduled_for: "2026-06-10T12:30:00.000Z",
		title: "Morning summary",
		body: "2 meetings today, 1 late step, 1 step due today, 1 waiting reply.",
		open_url: "/",
		counts: {
			meetings_today: 2,
			late_steps: 1,
			due_today_steps: 1,
			waiting_replies: 1,
			contract_warnings_due_today: 0,
		},
		contract_warning_line: null,
	});

	// Repeated tick at 07:31 CDT: Partner A is never sent twice.
	const repeatJoe = await fx.runAt("2026-06-10T12:31:00Z", sender);
	assert.equal(repeatJoe.push.delivered, 0);
	assert.equal(delivered.length, 1);

	// 2026-06-10 08:15 CDT (13:15Z): Partner B sends with only Partner B's authorized facts.
	const atDell = await fx.runAt("2026-06-10T13:15:00Z", sender);
	assert.equal(atDell.push.delivered, 1);
	assert.equal(delivered.length, 2);
	assert.equal(delivered[1]?.user_id, fx.partnerB);
	assert.equal(delivered[1]?.open_url, "/");
	assert.deepEqual(delivered[1]?.counts, {
		meetings_today: 0,
		late_steps: 1,
		due_today_steps: 0,
		waiting_replies: 0,
		contract_warnings_due_today: 0,
	});
	assert.equal(delivered[1]?.contract_warning_line, null);
});

test("G15 formats 0, 1, and multiple same-day contract date warnings per Q24 and respects DST boundaries", async (t) => {
	const fx = await digestFixture(t);
	assert.equal(formatContractWarningLine([]), null);
	assert.equal(
		formatContractWarningLine([
			{ kind: "option_notice", deal_name: "Example Clinic", offset_days: 30 },
		]),
		"Option notice — Example Clinic in 30 days",
	);
	assert.equal(
		formatContractWarningLine([
			{ kind: "option_notice", deal_name: "Example Clinic", offset_days: 30 },
			{ kind: "loi_expiry", deal_name: "Example Dental", offset_days: 1 },
		]),
		"2 contract date warnings due today",
	);

	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-03-07T15:00:00Z"),
	});
	await fx.setMorningPreference(joeCaller, {
		enabled: true,
		deliveryTime: "07:30",
	});

	const delivered: MorningDigestPushPayload[] = [];
	const sender: MorningDigestPushSender = {
		deliver: async (payload) => {
			delivered.push(payload);
			return { status: "delivered" };
		},
	};

	// Spring-forward DST day 2026-03-08 (CDT, UTC-5): 07:30 Central = 12:30Z.
	// 1 contract warning due today (due 2026-03-11, loi_expiry offset 3 -> warning_on 2026-03-08).
	await fx.addConfirmedDate(fx.deal, "loi_expiry", "2026-03-11");
	await fx.sweepWarningsAt("2026-03-08T12:29:00Z");

	const beforeSpring = await fx.runAt("2026-03-08T12:29:00Z", sender);
	assert.equal(beforeSpring.push.delivered, 0);
	const atSpring = await fx.runAt("2026-03-08T12:30:00Z", sender);
	assert.equal(atSpring.push.delivered, 1);
	assert.equal(delivered[0]?.counts.contract_warnings_due_today, 1);
	assert.equal(
		delivered[0]?.contract_warning_line,
		"LOI expiry — Example Clinic Lease in 3 days",
	);
	assert.ok(
		delivered[0]?.body.includes(
			"\nLOI expiry — Example Clinic Lease in 3 days",
		),
	);

	// Fall-back DST day 2026-11-01 (CST, UTC-6): 07:30 Central = 13:30Z (NOT 12:30Z).
	// 2 contract warnings due today (due 2026-11-08, other offset 7 -> 2026-11-01; and loi_expiry due 2026-11-02 offset 1 -> 2026-11-01).
	await fx.addConfirmedDate(fx.deal, "other", "2026-11-08");
	await fx.addConfirmedDate(fx.dealTwo, "loi_expiry", "2026-11-02");
	await fx.sweepWarningsAt("2026-11-01T12:30:00Z");

	const tooEarlyFall = await fx.runAt("2026-11-01T12:30:00Z", sender);
	assert.equal(tooEarlyFall.push.delivered, 0);
	const atFall = await fx.runAt("2026-11-01T13:30:00Z", sender);
	assert.equal(atFall.push.delivered, 1);
	assert.equal(delivered[1]?.counts.contract_warnings_due_today, 2);
	assert.equal(
		delivered[1]?.contract_warning_line,
		"2 contract date warnings due today",
	);
	assert.ok(
		delivered[1]?.body.includes("\n2 contract date warnings due today"),
	);

	// Resolved critical date warnings are excluded from the warning line on 2026-11-10.
	const resolvedDateId = await fx.addConfirmedDate(
		fx.deal,
		"other",
		"2026-11-17",
	);
	await fx.addConfirmedDate(fx.dealTwo, "loi_expiry", "2026-11-11");
	await fx.sweepWarningsAt("2026-11-10T12:00:00Z");
	const [resolvedStatus] = await fx.save(
		joeCaller,
		`critical-dates/${resolvedDateId}/resolve`,
		{
			idempotency_key: randomUUID(),
			resolution: "done",
			reason: "Resolved before morning summary",
		},
	);
	assert.equal(resolvedStatus, 200);
	const afterResolve = await fx.runAt("2026-11-10T13:30:00Z", sender);
	assert.equal(afterResolve.push.delivered, 1);
	assert.equal(delivered[2]?.counts.contract_warnings_due_today, 1);
	assert.equal(
		delivered[2]?.contract_warning_line,
		"LOI expiry — Example Dental Expansion in 1 day",
	);
});

test("the morning summary keeps warnings on won deals and excludes those on lost deals", async (t) => {
	const fx = await digestFixture(t);
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-03-07T15:00:00Z"),
	});
	await fx.setMorningPreference(joeCaller, {
		enabled: true,
		deliveryTime: "07:30",
	});
	const delivered: MorningDigestPushPayload[] = [];
	const sender: MorningDigestPushSender = {
		deliver: async (payload) => {
			delivered.push(payload);
			return { status: "delivered" };
		},
	};

	await fx.addConfirmedDate(fx.deal, "loi_expiry", "2026-03-11");
	await fx.addConfirmedDate(fx.dealTwo, "loi_expiry", "2026-03-11");
	await fx.sweepWarningsAt("2026-03-08T12:29:00Z");
	await fx.db.query(`begin;
		set local engine.job = 'old_system';
		insert into phase (slug, label) values ('dead', 'Dead');
		insert into deal_phase_change (deal_id, happened_at, phase, reason) values
			('${fx.deal}', '2026-03-08T12:29:30Z', 'closed', null),
			('${fx.dealTwo}', '2026-03-08T12:29:30Z', 'dead', 'Example withdrawal');
		commit;`);

	const summary = await fx.runAt("2026-03-08T12:30:00Z", sender);
	assert.equal(summary.push.delivered, 1);
	assert.equal(delivered[0]?.counts.contract_warnings_due_today, 1);
	assert.equal(
		delivered[0]?.contract_warning_line,
		"LOI expiry — Example Clinic Lease in 3 days",
	);
});

test("G15 holds during quiet hours before noon Central and expires cleanly at 12:00 Central cutoff", async (t) => {
	const fx = await digestFixture(t);
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-06-14T15:00:00Z"),
	});
	// Partner A: quiet hours 22:00-09:00 (ends before noon -> delayed delivery at 09:00 CDT).
	await fx.setPushPreference(fx.partnerA, {
		pushToDevice: true,
		quietFrom: "22:00",
		quietUntil: "09:00",
	});
	await fx.setMorningPreference(joeCaller, {
		enabled: true,
		deliveryTime: "07:30",
	});
	// Partner B: quiet hours 22:00-13:00 (extends past noon -> expires at 12:00 CDT and NEVER sends).
	await fx.setPushPreference(fx.partnerB, {
		pushToDevice: true,
		quietFrom: "22:00",
		quietUntil: "13:00",
	});
	await fx.setMorningPreference(dellCaller, {
		enabled: true,
		deliveryTime: "07:30",
	});

	const delivered: MorningDigestPushPayload[] = [];
	const sender: MorningDigestPushSender = {
		deliver: async (payload) => {
			delivered.push(payload);
			return { status: "delivered" };
		},
	};

	// 2026-06-15 07:30 CDT (12:30Z): both held by quiet hours.
	const at730 = await fx.runAt("2026-06-15T12:30:00Z", sender);
	assert.equal(at730.push.held_quiet, 2);
	assert.equal(at730.push.delivered, 0);

	// 2026-06-15 09:00 CDT (14:00Z): Partner A's quiet hours end before noon -> Partner A delivers; Partner B still held.
	const at900 = await fx.runAt("2026-06-15T14:00:00Z", sender);
	assert.equal(at900.push.delivered, 1);
	assert.equal(at900.push.held_quiet, 1);
	assert.equal(delivered.length, 1);
	assert.equal(delivered[0]?.user_id, fx.partnerA);

	// 2026-06-15 11:59 CDT (16:59Z): Partner B still held.
	const at1159 = await fx.runAt("2026-06-15T16:59:00Z", sender);
	assert.equal(at1159.push.held_quiet, 1);
	assert.equal(at1159.push.skipped_expired, 0);

	// 2026-06-15 12:00 CDT (17:00Z): noon cutoff expires Partner B cleanly!
	const atNoon = await fx.runAt("2026-06-15T17:00:00Z", sender);
	assert.equal(atNoon.push.skipped_expired, 1);
	assert.equal(atNoon.push.delivered, 0);

	// 2026-06-15 13:05 CDT (18:05Z): after quiet hours end in afternoon, Partner B is NEVER sent.
	const afternoon = await fx.runAt("2026-06-15T18:05:00Z", sender);
	assert.equal(afternoon.push.delivered, 0);
	assert.equal(delivered.length, 1);

	const {
		rows: [dellRow],
	} = await fx.db.query<{ push_state: string; push_error: string | null }>(
		`select push_state, push_error from morning_digest_delivery where user_id = $1 and summary_on = '2026-06-15'`,
		[fx.partnerB],
	);
	assert.deepEqual(dellRow, {
		push_state: "skipped",
		push_error: "noon_cutoff",
	});

	// Outage past noon on next day (2026-06-16): first tick at 12:05 CDT skips cleanly without sending.
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });
	const outageRun = await fx.runAt("2026-06-16T17:05:00Z", sender);
	assert.equal(outageRun.push.skipped_expired, 2);
	assert.equal(outageRun.push.delivered, 0);
	assert.equal(delivered.length, 1);
});

test("G15 honors same-day delivery_time edits, future-only effective_from, opt-out, and unconfigured push sender", async (t) => {
	const fx = await digestFixture(t);
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });
	await fx.setPushPreference(fx.partnerB, { pushToDevice: true });
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-07-09T15:00:00Z"),
	});
	await fx.setMorningPreference(joeCaller, {
		enabled: true,
		deliveryTime: "07:30",
	});
	await fx.setMorningPreference(dellCaller, {
		enabled: true,
		deliveryTime: "07:30",
	});

	const delivered: MorningDigestPushPayload[] = [];
	const sender: MorningDigestPushSender = {
		deliver: async (payload) => {
			delivered.push(payload);
			return { status: "delivered" };
		},
	};

	// Sweep at 00:01 CDT on 2026-07-10 creates pending rows for both partners.
	const midnight = await fx.runAt("2026-07-10T05:01:00Z", sender);
	assert.equal(midnight.sweep.created, 2);

	// At 07:00 CDT (12:00Z):
	// - Partner A moves delivery_time 07:30 -> 09:00 (future slot: must wait until 09:00 CDT).
	// - Partner B moves delivery_time 07:30 -> 06:00 (passed slot < effective_from 07:00: must skip).
	t.mock.timers.setTime(Date.parse("2026-07-10T12:00:00Z"));
	await fx.setMorningPreference(joeCaller, {
		enabled: true,
		deliveryTime: "09:00",
		expectedRevision: 1,
	});
	await fx.setMorningPreference(dellCaller, {
		enabled: true,
		deliveryTime: "06:00",
		expectedRevision: 1,
	});

	// At 07:30 CDT: Partner A must NOT send yet; Partner B's passed 06:00 slot is skipped.
	const at730 = await fx.runAt("2026-07-10T12:30:00Z", sender);
	assert.equal(at730.push.delivered, 0);
	assert.equal(at730.push.skipped_expired, 1);

	// No push sender bound at 09:00 CDT: leaves Partner A's row unreserved (pending).
	const noSender = await fx.runAt("2026-07-10T14:00:00Z");
	assert.equal(noSender.push.delivered, 0);

	// With push sender at 09:00 CDT: Partner A delivers with updated scheduled_for (09:00 CDT = 14:00Z).
	const at900 = await fx.runAt("2026-07-10T14:00:00Z", sender);
	assert.equal(at900.push.delivered, 1);
	assert.equal(delivered.length, 1);
	assert.equal(delivered[0]?.user_id, fx.partnerA);
	assert.equal(delivered[0]?.scheduled_for, "2026-07-10T14:00:00.000Z");

	// Next day 2026-07-11: Partner A disables before delivery -> skipped_opted_out while Partner B's future 06:00 slot delivers.
	await fx.runAt("2026-07-11T05:01:00Z", sender);
	t.mock.timers.setTime(Date.parse("2026-07-11T13:00:00Z"));
	await fx.setMorningPreference(joeCaller, {
		enabled: false,
		deliveryTime: "09:00",
		expectedRevision: 2,
	});
	const optedOut = await fx.runAt("2026-07-11T14:00:00Z", sender);
	assert.equal(optedOut.push.skipped_opted_out, 1);
	assert.equal(optedOut.push.delivered, 1);
	assert.equal(delivered[1]?.user_id, fx.partnerB);

	const {
		rows: [joeOptOutRow],
	} = await fx.db.query<{ push_state: string; push_error: string | null }>(
		`select push_state, push_error from morning_digest_delivery where user_id = $1 and summary_on = '2026-07-11'`,
		[fx.partnerA],
	);
	assert.deepEqual(joeOptOutRow, {
		push_state: "skipped",
		push_error: "opted_out",
	});

	// Device-level push_to_device = false also skips delivery cleanly on 2026-07-12.
	await fx.setPushPreference(fx.partnerB, { pushToDevice: false });
	const deviceOff = await fx.runAt("2026-07-12T11:00:00Z", sender);
	assert.equal(deviceOff.push.skipped_opted_out, 1);
	assert.equal(deviceOff.push.delivered, 0);
});

test("G15 sender boundary prevents overlapping double-sends, preserves frozen payloads on retry, and reconciles stale leases with CAS", async (t) => {
	const fx = await digestFixture(t);
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-08-09T15:00:00Z"),
	});
	await fx.setMorningPreference(joeCaller, {
		enabled: true,
		deliveryTime: "07:30",
	});

	// 1) Pre-dispatch refusal moves to retry_ready and reuses the EXACT frozen payload & dedupe_key.
	let attempt = 0;
	const seenPayloads: MorningDigestPushPayload[] = [];
	const retrySender: MorningDigestPushSender = {
		deliver: async (payload) => {
			attempt += 1;
			seenPayloads.push(payload);
			return attempt === 1
				? { status: "pre_dispatch_refusal", reason: "rate_limited" }
				: { status: "delivered" };
		},
	};
	const firstTry = await fx.runAt("2026-08-10T12:30:00Z", retrySender);
	assert.equal(firstTry.push.retry_ready, 1);
	assert.equal(firstTry.push.delivered, 0);
	// Add a new late step AFTER refusal — retry MUST still send the frozen payload!
	await fx.addStep({
		dealId: fx.deal,
		ownerId: fx.partnerA,
		what: "Late step added after payload froze",
		dueOn: "2026-08-01",
	});
	const secondTry = await fx.runAt("2026-08-10T12:31:00Z", retrySender);
	assert.equal(secondTry.push.delivered, 1);
	assert.equal(seenPayloads.length, 2);
	assert.deepEqual(seenPayloads[1], seenPayloads[0]);

	// 2) Overlapping in-flight ticks on 2026-08-11: Tick 2 must not reconcile or re-deliver Tick 1's active reservation.
	let overlapDelivers = 0;
	let overlapReconciles = 0;
	let signalStarted!: () => void;
	const started = new Promise<void>((resolve) => {
		signalStarted = resolve;
	});
	let releaseFirst!: (outcome: { status: "delivered" }) => void;
	const firstResult = new Promise<{ status: "delivered" }>((resolve) => {
		releaseFirst = resolve;
	});
	const overlapSender: MorningDigestPushSender = {
		deliver: async () => {
			overlapDelivers += 1;
			if (overlapDelivers === 1) {
				signalStarted();
				return firstResult;
			}
			return { status: "delivered" };
		},
		reconcile: async () => {
			overlapReconciles += 1;
			return { status: "not_sent" };
		},
	};
	const tick1Promise = fx.runAt("2026-08-11T12:30:00Z", overlapSender);
	await started;
	try {
		const tick2 = await fx.runAt("2026-08-11T12:31:00Z", overlapSender);
		assert.equal(overlapReconciles, 0);
		assert.equal(overlapDelivers, 1);
		assert.equal(tick2.push.delivered, 0);
	} finally {
		releaseFirst({ status: "delivered" });
		await tick1Promise;
	}
	const tick1 = await tick1Promise;
	assert.equal(tick1.push.delivered, 1);
	assert.equal(overlapDelivers, 1);

	// 3) Stale 5-minute lease recovery + CAS protection against late stuck writer on 2026-08-12.
	let staleDelivers = 0;
	let staleReconciles = 0;
	let signalStuck!: () => void;
	const stuckStarted = new Promise<void>((resolve) => {
		signalStuck = resolve;
	});
	let releaseStuck!: (outcome: {
		status: "pre_dispatch_refusal";
		reason: string;
	}) => void;
	const stuckResult = new Promise<{
		status: "pre_dispatch_refusal";
		reason: string;
	}>((resolve) => {
		releaseStuck = resolve;
	});
	let signalRecovery!: () => void;
	const recoveryStarted = new Promise<void>((resolve) => {
		signalRecovery = resolve;
	});
	let releaseRecovery!: (outcome: { status: "delivered" }) => void;
	const recoveryResult = new Promise<{ status: "delivered" }>((resolve) => {
		releaseRecovery = resolve;
	});
	const staleSender: MorningDigestPushSender = {
		deliver: async () => {
			staleDelivers += 1;
			if (staleDelivers === 1) {
				signalStuck();
				return stuckResult;
			}
			signalRecovery();
			return recoveryResult;
		},
		reconcile: async () => {
			staleReconciles += 1;
			return { status: "not_sent" };
		},
	};
	const stuckPromise = fx.runAt("2026-08-12T12:30:00Z", staleSender);
	await stuckStarted;
	try {
		const at4m59s = await fx.runAt("2026-08-12T12:34:59Z", staleSender);
		assert.equal(staleReconciles, 0);
		assert.equal(staleDelivers, 1);
		assert.equal(at4m59s.push.delivered, 0);

		const recoveryPromise = fx.runAt("2026-08-12T12:35:00Z", staleSender);
		await recoveryStarted;
		try {
			assert.equal(staleReconciles, 1);
			assert.equal(staleDelivers, 2);

			// Late writer completes while attempt 2 is reserved: CAS guard refuses to overwrite attempt 2.
			releaseStuck({ status: "pre_dispatch_refusal", reason: "late_timeout" });
			const stuckOutcome = await stuckPromise;
			assert.equal(stuckOutcome.push.retry_ready, 0);
		} finally {
			releaseRecovery({ status: "delivered" });
			await recoveryPromise;
		}
		const recoveryOutcome = await recoveryPromise;
		assert.equal(recoveryOutcome.push.delivered, 1);
	} finally {
		releaseStuck({ status: "pre_dispatch_refusal", reason: "late_timeout" });
		await stuckPromise;
	}

	const {
		rows: [staleRow],
	} = await fx.db.query<{
		push_state: string;
		push_error: string | null;
		push_attempt_count: number;
	}>(
		`select push_state, push_error, push_attempt_count
		from morning_digest_delivery
		where user_id = $1 and summary_on = '2026-08-12'`,
		[fx.partnerA],
	);
	assert.deepEqual(staleRow, {
		push_state: "delivered",
		push_error: null,
		push_attempt_count: 2,
	});

	// 4) Uncertain outcome reconciled after noon Central: not_sent expires cleanly without sending!
	const uncertainSender: MorningDigestPushSender = {
		deliver: async () => ({ status: "uncertain", reason: "network_timeout" }),
	};
	const uncertainRun = await fx.runAt("2026-08-13T16:58:00Z", uncertainSender);
	assert.equal(uncertainRun.push.held_uncertain, 1);
	const warnings: unknown[][] = [];
	t.mock.method(console, "warn", (...args: unknown[]) => warnings.push(args));
	const failedReconcile = await fx.runAt("2026-08-13T16:59:00Z", {
		deliver: async () => assert.fail("Uncertain push must remain reserved"),
		reconcile: async () => {
			const error = new Error("example@example.test private deal details");
			error.name = "ExampleSecret";
			throw error;
		},
	});
	assert.equal(failedReconcile.push.reconciled_delivered, 0);
	assert.deepEqual(warnings, [
		[{ message: "Morning summary push reconciliation failed", name: "Error" }],
	]);

	let afternoonDeliverCalls = 0;
	const afterNoonReconcile = await dispatchMorningDigestPushes(
		{
			DATABASE: { connectionString: fx.readerUrl },
			DATABASE_WRITER: { connectionString: fx.writerUrl },
			MORNING_DIGEST_PUSH: {
				deliver: async () => {
					afternoonDeliverCalls += 1;
					return { status: "delivered" };
				},
				reconcile: async () => ({ status: "not_sent" }),
			},
		},
		new Date("2026-08-13T17:01:00Z"),
	);
	assert.equal(afterNoonReconcile.skipped_expired, 1);
	assert.equal(afterNoonReconcile.delivered, 0);
	assert.equal(afternoonDeliverCalls, 0);

	// 5) Uncertain outcome reconciled as delivered marks row delivered without resending.
	const uncertainDeliveredRun = await fx.runAt(
		"2026-08-14T12:30:00Z",
		uncertainSender,
	);
	assert.equal(uncertainDeliveredRun.push.held_uncertain, 1);
	let reconcileDeliverCalls = 0;
	const reconciledDelivered = await dispatchMorningDigestPushes(
		{
			DATABASE: { connectionString: fx.readerUrl },
			DATABASE_WRITER: { connectionString: fx.writerUrl },
			MORNING_DIGEST_PUSH: {
				deliver: async () => {
					reconcileDeliverCalls += 1;
					return { status: "delivered" };
				},
				reconcile: async () => ({ status: "delivered" }),
			},
		},
		new Date("2026-08-14T12:31:00Z"),
	);
	assert.equal(reconciledDelivered.reconciled_delivered, 1);
	assert.equal(reconciledDelivered.delivered, 0);
	assert.equal(reconcileDeliverCalls, 0);

	// 6) Past-day pending row expires as missed_day on rollover without sending.
	await fx.runAt("2026-08-15T05:01:00Z", retrySender);
	const rollover = await dispatchMorningDigestPushes(
		{
			DATABASE: { connectionString: fx.readerUrl },
			DATABASE_WRITER: { connectionString: fx.writerUrl },
			MORNING_DIGEST_PUSH: {
				deliver: async () => {
					reconcileDeliverCalls += 1;
					return { status: "delivered" };
				},
			},
		},
		new Date("2026-08-16T05:05:00Z"),
	);
	assert.equal(rollover.skipped_expired, 1);
	assert.equal(reconcileDeliverCalls, 0);
	const {
		rows: [missedRow],
	} = await fx.db.query<{ push_state: string; push_error: string | null }>(
		`select push_state, push_error from morning_digest_delivery where user_id = $1 and summary_on = '2026-08-15'`,
		[fx.partnerA],
	);
	assert.deepEqual(missedRow, {
		push_state: "skipped",
		push_error: "missed_day",
	});
});

test("morning digest reservation retries serialization failures before sending", async (t) => {
	const fx = await digestFixture(t);
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });
	await fx.db.query(
		"insert into morning_digest_preference (user_id, enabled) values ($1, true)",
		[fx.partnerA],
	);
	const now = new Date("2026-08-10T12:30:00Z");
	await fx.runAt(now.toISOString());
	await fx.db.query(`
		create function refuse_digest_claim() returns trigger language plpgsql as $$
		begin raise exception 'Synthetic serialization failure' using errcode = '40001'; end
		$$;
		create trigger refuse_digest_claim before update on morning_digest_delivery
			for each row execute function refuse_digest_claim()
	`);
	const delays: number[] = [];
	let sends = 0;
	const result = await dispatchMorningDigestPushes(
		{
			DATABASE: { connectionString: fx.readerUrl },
			DATABASE_WRITER: { connectionString: fx.writerUrl },
			MORNING_DIGEST_PUSH: {
				deliver: async () => {
					sends += 1;
				},
			},
		},
		now,
		{
			random: () => 0.5,
			sleep: async (ms: number) => {
				delays.push(ms);
				await fx.db.query(
					"drop trigger refuse_digest_claim on morning_digest_delivery",
				);
			},
		},
	);
	assert.deepEqual(delays, [50]);
	assert.equal(result.delivered, 1);
	assert.equal(sends, 1);
});

test("G15 job route enforces morning_digest job identity and schema/add-morning-digest.sql is idempotent", async (t) => {
	const fx = await digestFixture(t);
	const [forbiddenStatus, forbidden] = await fx.save(
		{ job: "contract_date_warnings" },
		"morning-summary",
		{ idempotency_key: randomUUID() },
	);
	assert.equal(forbiddenStatus, 403);
	assert.equal(forbidden.error, "unknown_job");

	const [okStatus, swept] = await fx.save(digestJob, "morning-summary", {
		idempotency_key: randomUUID(),
	});
	assert.equal(okStatus, 200, JSON.stringify(swept));
	assert.deepEqual(swept, { created: 0, existing: 0 });

	const migration = await readSchema("add-morning-digest.sql");
	await fx.db.query(migration);
	await fx.db.query(migration);
});

test("Morning summary sends earlier on its own and combines only when the sweep and summary are both due", async (t) => {
	for (const [quietUntil, retryReady] of [
		["07:00", false],
		["08:30", false],
		["08:30", true],
	] as const) {
		await t.test(
			`quiet hours end at ${quietUntil} Central, retry ready ${retryReady}`,
			async (subtest) => {
				const fx = await digestFixture(subtest);
				await fx.setPushPreference(fx.partnerA, {
					pushToDevice: true,
					quietFrom: "22:00",
					quietUntil,
				});
				await fx.db.query(
					`insert into morning_digest_preference (user_id, enabled, delivery_time)
				values ($1, true, '07:30')`,
					[fx.partnerA],
				);
				const doc = await workingDocTurn(
					fx.db,
					fx.writerUrl,
					fx.partnerA,
					"deal",
				);
				assert.equal(await doc.finish("result"), 204);
				await fx.db.query(`begin; set local engine.user_id = '${fx.partnerA}';
				update home_update set created_at = '2026-12-02T07:00:00Z' where event_key = '${doc.turn_id}';
				commit;`);
				const summary: MorningDigestPushPayload[] = [];
				const sweep: AttentionSweepPush[] = [];
				let committed: unknown;
				const tick = (instant: string) =>
					runMorningDigest(
						{
							DATABASE: { connectionString: fx.readerUrl },
							DATABASE_WRITER: { connectionString: fx.writerUrl },
							ATTENTION_SWEEP_PUSH: {
								deliverSummary: async (payload) => {
									summary.push(payload);
									if (quietUntil === "08:30") {
										const { rows } = await fx.db.query(
											`
								select m.push_state, s.window_at = m.sweep_window_at as fenced,
									e.reserved_at = m.push_reserved_at as consumed
								from morning_digest_delivery m
								join attention_sweep_delivery s on s.user_id = m.user_id
								join doc_skill_push_event e on e.user_id = m.user_id
								where m.user_id = $1
							`,
											[fx.partnerA],
										);
										committed = rows;
										return {
											status: "pre_dispatch_refusal",
											reason: "Synthetic refusal",
										};
									}
									return { status: "delivered" };
								},
								deliver: async (payload) => {
									sweep.push(payload);
								},
							},
						},
						new Date(instant),
					);
				await tick("2026-12-02T13:30:00Z");
				assert.equal(summary.length, quietUntil === "07:00" ? 1 : 0);
				assert.deepEqual(sweep, []);
				await tick("2026-12-02T14:00:00Z");
				assert.equal(sweep.length, quietUntil === "07:00" ? 1 : 0);
				if (quietUntil === "08:30") {
					if (retryReady) {
						await fx.db.query(
							`
							update morning_digest_delivery
							set push_state = 'retry_ready', push_attempt_count = 1,
								push_payload = jsonb_build_object(
									'dedupe_key', dedupe_key, 'delivery_id', id, 'user_id', user_id,
									'summary_on', summary_on, 'scheduled_for', scheduled_for,
									'title', 'Morning summary', 'body', 'Example previously prepared summary.',
									'open_url', '/', 'counts', jsonb_build_object(), 'contract_warning_line', null
								)
							where user_id = $1
						`,
							[fx.partnerA],
						);
					}
					const due = "2026-12-02T14:30:00Z";
					if (!retryReady) {
						await fx.db.query(`
							create function refuse_example_sweep() returns trigger language plpgsql as $$
								begin raise exception 'Synthetic reservation refusal'; end
							$$;
							create trigger refuse_example_sweep before update of reserved_at on doc_skill_push_event
								for each row execute function refuse_example_sweep()
						`);
						await assert.rejects(tick(due), /Synthetic reservation refusal/);
						await fx.db.query(
							"drop trigger refuse_example_sweep on doc_skill_push_event; drop function refuse_example_sweep()",
						);
						const { rows } = await fx.db.query(
							`
							select push_state, (select count(*)::int from attention_sweep_delivery where user_id = $1) as sweeps
							from morning_digest_delivery where user_id = $1
						`,
							[fx.partnerA],
						);
						assert.deepEqual(rows, [{ push_state: "pending", sweeps: 0 }]);
						assert.equal(summary.length, 0);
					}

					await Promise.all([tick(due), tick(due)]);
					assert.deepEqual(committed, [
						{ push_state: "combined", fenced: true, consumed: true },
					]);
				}
				await tick("2026-12-02T14:31:00Z");
				assert.equal(summary.length, 1);
				assert.deepEqual(
					summary[0]?.attention_sweep,
					quietUntil === "07:00"
						? undefined
						: { scheduled_at: "2026-12-02T14:00:00.000Z", item_count: 1 },
				);
				assert.equal(sweep.length, quietUntil === "07:00" ? 1 : 0);
			},
		);
	}
});

test("standalone sweep retries a rolled-back reservation before sending", async (t) => {
	const fx = await digestFixture(t);
	await fx.setPushPreference(fx.partnerA, {
		pushToDevice: true,
		quietFrom: "22:00",
		quietUntil: "07:00",
	});
	const doc = await workingDocTurn(fx.db, fx.writerUrl, fx.partnerA, "deal");
	assert.equal(await doc.finish("result"), 204);
	await fx.db.query(`begin; set local engine.user_id = '${fx.partnerA}';
		update home_update set created_at = '2026-12-02T07:00:00Z' where event_key = '${doc.turn_id}';
		commit;
		create function refuse_sweep_claim() returns trigger language plpgsql as $$
		begin raise exception 'Synthetic deadlock' using errcode = '40P01'; end
		$$;
		create trigger refuse_sweep_claim before update of reserved_at on doc_skill_push_event
			for each row execute function refuse_sweep_claim()
	`);
	const delays: number[] = [];
	const sweeps: AttentionSweepPush[] = [];
	await dispatchMorningDigestPushes(
		{
			DATABASE_WRITER: { connectionString: fx.writerUrl },
			ATTENTION_SWEEP_PUSH: {
				deliver: async (payload) => {
					sweeps.push(payload);
				},
			},
		},
		new Date("2026-12-02T14:00:00Z"),
		{
			random: () => 0.25,
			sleep: async (ms: number) => {
				delays.push(ms);
				await fx.db.query(
					"drop trigger refuse_sweep_claim on doc_skill_push_event",
				);
			},
		},
	);
	assert.deepEqual(delays, [25]);
	assert.deepEqual(
		sweeps.map(({ window_at, item_count }) => [window_at, item_count]),
		[["2026-12-02T14:00:00.000Z", 1]],
	);
});

test("An opted-out or expired summary leaves the Morning Sweep independently eligible", async (t) => {
	for (const enabled of [false, true]) {
		await t.test(
			enabled ? "after the Central noon cutoff" : "summary off",
			async (subtest) => {
				const fx = await digestFixture(subtest);
				await fx.setPushPreference(fx.partnerA, {
					pushToDevice: true,
					quietFrom: "22:00",
					quietUntil: "07:00",
				});
				await fx.db.query(
					"insert into morning_digest_preference (user_id, enabled) values ($1, $2)",
					[fx.partnerA, enabled],
				);
				const doc = await workingDocTurn(
					fx.db,
					fx.writerUrl,
					fx.partnerA,
					"deal",
				);
				assert.equal(await doc.finish("result"), 204);
				await fx.db.query(`begin; set local engine.user_id = '${fx.partnerA}';
				update home_update set created_at = '2026-12-02T07:00:00Z' where event_key = '${doc.turn_id}';
				commit;`);
				const summary: MorningDigestPushPayload[] = [];
				const sweep: AttentionSweepPush[] = [];
				await runMorningDigest(
					{
						DATABASE: { connectionString: fx.readerUrl },
						DATABASE_WRITER: { connectionString: fx.writerUrl },
						MORNING_DIGEST_PUSH: {
							deliver: async (payload) => {
								summary.push(payload);
								return undefined;
							},
						},
						ATTENTION_SWEEP_PUSH: {
							deliver: async (payload) => {
								sweep.push(payload);
							},
						},
					},
					new Date(enabled ? "2026-12-02T18:10:00Z" : "2026-12-02T14:00:00Z"),
				);
				assert.deepEqual(summary, []);
				assert.deepEqual(
					sweep.map(({ window_at, item_count }) => [window_at, item_count]),
					[["2026-12-02T14:00:00.000Z", 1]],
				);
				const { rows } = await fx.db.query(
					"select push_state, push_error from morning_digest_delivery where user_id = $1",
					[fx.partnerA],
				);
				assert.deepEqual(
					rows,
					enabled ? [{ push_state: "skipped", push_error: "noon_cutoff" }] : [],
				);
			},
		);
	}
});
