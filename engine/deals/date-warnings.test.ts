import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, type TestContext, test } from "node:test";
import { readReleasedAttention } from "../attention-sweeps.ts";
import type { NoticeInput } from "../live/core.ts";
import { livePublishContext } from "../live/publish.ts";
import { nextPartnerRead, nextTransaction } from "../next-connection.ts";
import { stampNextSave } from "../next-save.ts";
import { isArguments } from "../save-door.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { readNextCalendarDates } from "./calendar.ts";
import {
	type ContractDateWarningPushPayload,
	type ContractDateWarningPushSender,
	contractDateWarningDedupeKey,
	currentContractWarningPush,
	dispatchContractDateWarningPushes,
	INITIAL_WARNING_OFFSETS,
	runContractDateWarnings,
	transitionPushState,
} from "./date-warnings.ts";

const joeCaller = { user: "partner_a" };
const dellCaller = { user: "partner_b" };
const warningJob = { job: "contract_date_warnings" };

const template = copyTest();
const partnerA = randomUUID();
const partnerB = randomUUID();
const deal = randomUUID();
const dealTwo = randomUUID();
const parkedDeal = randomUUID();
const closedDeal = randomUUID();
const lostDeal = randomUUID();

before(async () => {
	await template.setup();
	await template.db.query(`begin;
		set local engine.job = 'old_system';
		insert into phase (slug, label) values ('negotiation', 'Negotiating'), ('closed', 'Closed'), ('dead', 'Dead');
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
			('${lostDeal}', 'Example Lost Deal', 'lease', '${partnerA}'),
			('${closedDeal}', 'Example Closed Deal', 'lease', '${partnerA}');
		set local engine.user_id = '${partnerA}';
		insert into deal (id, name, kind, owner_user_id, parking_reason) values
			('${parkedDeal}', 'Example Parked Deal', 'lease', '${partnerA}', 'client_paused');
		set local engine.user_id = '';
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${deal}', '2026-01-01T12:00:00Z', 'negotiation'),
			('${dealTwo}', '2026-01-01T12:00:00Z', 'negotiation'),
			('${parkedDeal}', '2026-01-01T12:00:00Z', 'negotiation'),
			('${closedDeal}', '2026-01-01T12:00:00Z', 'negotiation'),
			('${closedDeal}', '2026-01-02T12:00:00Z', 'closed');
		insert into deal_phase_change (deal_id, happened_at, phase, reason)
			values ('${lostDeal}', '2026-01-02', 'dead', 'Example withdrawal');
		commit;`);
	await template.db.end();
});
after(template.cleanup);

async function warningFixture(t: TestContext) {
	const door = doorTest({ template: template.database });
	await door.setup();
	t.after(door.cleanup);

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
		assert.equal(typeof body.critical_date_id, "string");
		return body.critical_date_id as string;
	};

	const addProposedDate = async (
		dealId: string,
		kind: string,
		dueOn: string,
	) => {
		const id = randomUUID();
		await door.db.query(`begin;
			set local engine.job = 'old_system';
			insert into critical_date (id, deal_id, kind, due_on, source)
			values ('${id}', '${dealId}', '${kind}', '${dueOn}', 'Example draft');
			commit;`);
		return id;
	};

	const runAt = (iso: string, sender?: ContractDateWarningPushSender) =>
		runContractDateWarnings(
			{
				DATABASE_WRITER: { connectionString: door.writerUrl },
				...(sender && { CONTRACT_DATE_WARNING_PUSH: sender }),
			},
			new Date(iso),
		);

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

	const readHomeReminders = async (caller = joeCaller) => {
		const response = await door.request(
			caller,
			"home/inbox?view=dashboard&contract=home-inbox.v6",
			{ method: "GET" },
			{},
		);
		assert.equal(response.status, 200);
		const body: unknown = await response.json();
		assert.ok(
			isArguments(body) &&
				isArguments(body.reminders) &&
				Array.isArray(body.reminders.items),
		);
		return body.reminders.items.filter(isArguments);
	};

	return {
		...door,
		partnerA,
		partnerB,
		deal,
		dealTwo,
		parkedDeal,
		closedDeal,
		addConfirmedDate,
		addProposedDate,
		runAt,
		setPushPreference,
		readHomeReminders,
	};
}

test("the sweep warns on a current document date and skips a confirmed date from a replaced document", async (t) => {
	const fx = await warningFixture(t);
	const old = randomUUID();
	const current = randomUUID();
	const [oldDate, currentDate] = [randomUUID(), randomUUID()];
	await fx.db.query(`begin; set local engine.job = 'old_system';
		insert into document_kind values ('loi', 'LOI');
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind) values
			('${old}', '${fx.deal}', 'Example terms.pdf', 'example/old', 'application/pdf', repeat('a', 64), 42, 'loi'),
			('${current}', '${fx.dealTwo}', 'Example other terms.pdf', 'example/current', 'application/pdf', repeat('b', 64), 42, 'loi');
		insert into critical_date (id, deal_id, document_id, kind, due_on, source) values
			('${oldDate}', '${fx.deal}', '${old}', 'loi_expiry', '2026-06-10', 'Filed terms'),
			('${currentDate}', '${fx.dealTwo}', '${current}', 'loi_expiry', '2026-06-10', 'Filed terms');
		commit;`);
	for (const id of [oldDate, currentDate]) {
		const [status, body] = await fx.save(
			joeCaller,
			`critical-dates/${id}/confirm`,
			{ idempotency_key: randomUUID() },
		);
		assert.equal(status, 200, JSON.stringify(body));
	}
	await fx.db.query(`begin; set local engine.job = 'old_system';
		insert into document (deal_id, name, r2_key, content_type, sha256, bytes, kind, version, supersedes_id)
		values ('${fx.deal}', 'Example revised terms.pdf', 'example/revised', 'application/pdf', repeat('c', 64), 42, 'loi', 2, '${old}');
		commit;`);
	assert.equal((await fx.runAt("2026-06-07T14:00:00Z")).sweep.created, 1);
	assert.deepEqual(
		(await fx.db.query("select critical_date_id from contract_date_warning"))
			.rows,
		[{ critical_date_id: currentDate }],
	);
});

test("a queued warning stops pushing and leaves Calendar once its confirmed date's document is replaced", async (t) => {
	const fx = await warningFixture(t);
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });
	const [old, current] = [randomUUID(), randomUUID()];
	const [replacedDate, currentDate] = [randomUUID(), randomUUID()];
	await fx.db.query(`begin; set local engine.job = 'old_system';
		insert into document_kind values ('loi', 'LOI');
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind) values
			('${old}', '${fx.deal}', 'Example terms.pdf', 'example/old', 'application/pdf', repeat('a', 64), 42, 'loi'),
			('${current}', '${fx.dealTwo}', 'Example other terms.pdf', 'example/current', 'application/pdf', repeat('b', 64), 42, 'loi');
		insert into critical_date (id, deal_id, document_id, kind, due_on, source) values
			('${replacedDate}', '${fx.deal}', '${old}', 'loi_expiry', '2026-06-10', 'Filed terms'),
			('${currentDate}', '${fx.dealTwo}', '${current}', 'loi_expiry', '2026-06-10', 'Filed terms');
		commit;`);
	for (const id of [replacedDate, currentDate]) {
		const [status, body] = await fx.save(
			joeCaller,
			`critical-dates/${id}/confirm`,
			{ idempotency_key: randomUUID() },
		);
		assert.equal(status, 200, JSON.stringify(body));
	}
	const manualDate = await fx.addConfirmedDate(fx.deal, "other", "2026-06-14");

	const delivered: ContractDateWarningPushPayload[] = [];
	const sender: ContractDateWarningPushSender = {
		deliver: async (payload) => {
			delivered.push(payload);
			return { status: "delivered" };
		},
	};
	assert.equal(
		(await fx.runAt("2026-06-07T12:00:00Z", sender)).sweep.created,
		3,
	);
	await fx.db.query(`begin; set local engine.job = 'old_system';
		insert into document (deal_id, name, r2_key, content_type, sha256, bytes, kind, version, supersedes_id)
		values ('${fx.deal}', 'Example revised terms.pdf', 'example/revised', 'application/pdf', repeat('c', 64), 42, 'loi', 2, '${old}');
		commit;`);

	const { rows: warnings } = await fx.db.query<{
		id: string;
		critical_date_id: string;
	}>("select id, critical_date_id from contract_date_warning");
	const stillCurrent = Object.fromEntries(
		await Promise.all(
			warnings.map(async (w) => [
				w.critical_date_id,
				await nextTransaction(fx.writerUrl, "save", (tx) =>
					currentContractWarningPush(
						tx,
						w.id,
						fx.partnerA,
						"2026-06-07T12:30:00Z",
					),
				),
			]),
		),
	);
	assert.deepEqual(stillCurrent, {
		[replacedDate]: false,
		[currentDate]: true,
		[manualDate]: true,
	});

	const calendar = await nextTransaction(fx.readerUrl, "read", (tx) =>
		readNextCalendarDates(tx, fx.partnerA, "2026-06-07T12:30:00Z"),
	);
	assert.ok("date_warnings" in calendar);
	assert.deepEqual(
		calendar.date_warnings.map((w) => w.critical_date_id),
		[currentDate, manualDate],
	);

	const at8am = await fx.runAt("2026-06-07T13:00:00Z", sender);
	assert.equal(at8am.push.delivered, 2);
	assert.equal(at8am.push.cancelled, 1);
	assert.deepEqual(
		delivered.map((payload) => payload.critical_date_id).sort(),
		[currentDate, manualDate].sort(),
	);
});

test("G02 exercises all initial offsets on deterministic Central dates and skips proposals, parked deals, and lost deals", async (t) => {
	const fx = await warningFixture(t);
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });

	const optionId = await fx.addConfirmedDate(
		fx.deal,
		"option_notice",
		"2026-12-01",
	);
	const leaseEndId = await fx.addConfirmedDate(
		fx.deal,
		"lease_end",
		"2027-06-01",
	);
	const loiId = await fx.addConfirmedDate(fx.deal, "loi_expiry", "2026-06-10");
	const ddId = await fx.addConfirmedDate(
		fx.deal,
		"due_diligence",
		"2026-06-20",
	);
	const commencementId = await fx.addConfirmedDate(
		fx.deal,
		"lease_commencement",
		"2026-06-21",
	);
	const rentStartId = await fx.addConfirmedDate(
		fx.deal,
		"rent_start",
		"2026-06-22",
	);
	const phaseDateId = await fx.addConfirmedDate(
		fx.deal,
		"phase_effective_date",
		"2026-06-23",
	);
	const otherId = await fx.addConfirmedDate(fx.deal, "other", "2026-06-24");

	await fx.addProposedDate(fx.deal, "loi_expiry", "2026-06-10");
	await fx.addConfirmedDate(fx.parkedDeal, "loi_expiry", "2026-06-10");
	await fx.addConfirmedDate(lostDeal, "loi_expiry", "2026-06-10");

	const expectedHits: [string, string, number, string][] = [
		// option_notice: 180, 90, 30 before 2026-12-01
		["2026-06-04", optionId, 180, "2026-12-01"],
		["2026-09-02", optionId, 90, "2026-12-01"],
		["2026-11-01", optionId, 30, "2026-12-01"],
		// lease_end: 365, 180, 90 before 2027-06-01
		["2026-06-01", leaseEndId, 365, "2027-06-01"],
		["2026-12-03", leaseEndId, 180, "2027-06-01"],
		["2027-03-03", leaseEndId, 90, "2027-06-01"],
		// loi_expiry: 3, 1 before 2026-06-10
		["2026-06-07", loiId, 3, "2026-06-10"],
		["2026-06-09", loiId, 1, "2026-06-10"],
		// other kinds: 7 before due_on
		["2026-06-13", ddId, 7, "2026-06-20"],
		["2026-06-14", commencementId, 7, "2026-06-21"],
		["2026-06-15", rentStartId, 7, "2026-06-22"],
		["2026-06-16", phaseDateId, 7, "2026-06-23"],
		["2026-06-17", otherId, 7, "2026-06-24"],
	];

	assert.deepEqual(INITIAL_WARNING_OFFSETS, {
		option_notice: [180, 90, 30],
		lease_end: [365, 180, 90],
		loi_expiry: [3, 1],
		other: [7],
	});

	const delivered: ContractDateWarningPushPayload[] = [];
	const sender: ContractDateWarningPushSender = {
		deliver: async (payload) => {
			delivered.push(payload);
			return { status: "delivered" };
		},
	};

	// Non-warning day before the earliest milestone yields zero warnings
	const offDay = await fx.runAt("2026-05-31T14:00:00Z", sender);
	assert.equal(offDay.sweep.created, 0);
	assert.equal(delivered.length, 0);

	const chronologicalHits = [...expectedHits].sort((a, b) =>
		a[0].localeCompare(b[0]),
	);
	for (const [
		warningOn,
		criticalDateId,
		offsetDays,
		dueOn,
	] of chronologicalHits) {
		const previousDelivered: number = delivered.length;
		// 15:00Z is 9:00 AM CST / 10:00 AM CDT, always after 8:00 AM Central.
		const run = await fx.runAt(`${warningOn}T15:00:00Z`, sender);
		assert.equal(
			run.sweep.created,
			1,
			`expected 1 warning on ${warningOn} for offset ${offsetDays}`,
		);
		assert.equal(delivered.length, previousDelivered + 1);
		const last = delivered.at(-1);
		assert.ok(last);
		assert.equal(last.critical_date_id, criticalDateId);
		assert.equal(last.offset_days, offsetDays);
		assert.equal(last.due_on, dueOn);
		assert.equal(last.warning_on, warningOn);
		assert.equal(last.user_id, fx.partnerA);
		assert.equal(
			last.dedupe_key,
			contractDateWarningDedupeKey({
				critical_date_id: criticalDateId,
				applicable_due_on: dueOn,
				offset_days: offsetDays,
				owner_id: fx.partnerA,
			}),
		);
		if (warningOn === "2026-06-07") {
			const betweenDay = await fx.runAt("2026-06-08T14:00:00Z", sender);
			assert.equal(betweenDay.sweep.created, 0);
			assert.equal(delivered.length, previousDelivered + 1);
		}
	}
	assert.equal(delivered.length, expectedHits.length);
});

test("a win warns only for its upcoming lease-lifecycle dates, even with a legacy parking reason", async (t) => {
	const fx = await warningFixture(t);
	await fx.setPushPreference(partnerA, { pushToDevice: true });
	const optionNotice = await fx.addConfirmedDate(
		closedDeal,
		"option_notice",
		"2026-07-02",
	);
	const leaseEnd = await fx.addConfirmedDate(
		closedDeal,
		"lease_end",
		"2026-09-08",
	);
	await fx.addConfirmedDate(closedDeal, "lease_commencement", "2026-06-09");
	await fx.addConfirmedDate(closedDeal, "rent_start", "2026-06-17");
	await fx.addConfirmedDate(closedDeal, "option_notice", "2026-06-01");
	await fx.addProposedDate(closedDeal, "lease_end", "2026-09-08");
	for (const resolution of ["done", "dropped"]) {
		const id = await fx.addConfirmedDate(closedDeal, "lease_end", "2026-09-08");
		const [status] = await fx.save(joeCaller, `critical-dates/${id}/resolve`, {
			idempotency_key: randomUUID(),
			resolution,
			reason: "Example resolution",
		});
		assert.equal(status, 200);
	}
	const openPast = await fx.addConfirmedDate(deal, "rent_start", "2026-06-01");
	const openCommencement = await fx.addConfirmedDate(
		deal,
		"lease_commencement",
		"2026-06-17",
	);
	await fx.addConfirmedDate(fx.parkedDeal, "lease_end", "2026-09-08");
	await fx.addConfirmedDate(lostDeal, "lease_end", "2026-09-08");
	await fx.db.query(`begin;
		set local engine.user_id = '${partnerA}';
		update deal set parking_reason = 'client_paused' where id = '${closedDeal}';
		commit;`);

	const delivered: string[] = [];
	const sender: ContractDateWarningPushSender = {
		deliver: async (payload) => {
			delivered.push(payload.critical_date_id);
			return { status: "delivered" };
		},
	};
	const now = "2026-06-10T14:00:00Z";
	assert.equal(
		(await fx.runAt("2026-06-02T14:00:00Z", sender)).sweep.created,
		2,
	);
	assert.equal((await fx.runAt(now, sender)).sweep.created, 2);
	assert.equal((await fx.runAt(now, sender)).sweep.existing, 2);
	assert.equal(
		(await fx.runAt("2026-06-15T14:00:00Z", sender)).sweep.created,
		0,
	);
	assert.deepEqual(
		delivered.slice(0, 2).sort(),
		[optionNotice, leaseEnd].sort(),
	);
	assert.deepEqual(
		delivered.slice(2).sort(),
		[leaseEnd, openCommencement].sort(),
	);
	const { rows: reminders } = await fx.db.query(
		"select checklist_item_ref from home_update order by checklist_item_ref",
	);
	assert.deepEqual(
		reminders.map((row) => row.checklist_item_ref),
		[
			`contract-date-warning:${leaseEnd}:180`,
			`contract-date-warning:${leaseEnd}:90`,
			`contract-date-warning:${openCommencement}:7`,
			`contract-date-warning:${optionNotice}:30`,
			`critical-date:${openCommencement}`,
		].sort(),
	);

	const calendar = await nextTransaction(fx.readerUrl, "read", (tx) =>
		readNextCalendarDates(tx, partnerA, now),
	);
	assert.ok("date_warnings" in calendar);
	assert.deepEqual(
		calendar.critical_dates.map((date) => date.id),
		[openPast, openCommencement, optionNotice, leaseEnd],
	);
	assert.deepEqual(
		calendar.date_warnings.map((warning) => [
			warning.critical_date_id,
			warning.offset_days,
		]),
		[
			[leaseEnd, 180],
			[optionNotice, 30],
			[openCommencement, 7],
			[leaseEnd, 90],
		],
	);
});

test("a deal won after its warnings are created cancels execution-date pushes and keeps lease-lifecycle pushes", async (t) => {
	const fx = await warningFixture(t);
	await fx.setPushPreference(partnerA, { pushToDevice: true });
	const rentStart = await fx.addConfirmedDate(
		dealTwo,
		"rent_start",
		"2026-06-17",
	);
	const leaseEnd = await fx.addConfirmedDate(
		dealTwo,
		"lease_end",
		"2026-09-08",
	);
	assert.equal((await fx.runAt("2026-06-10T12:00:00Z")).sweep.created, 2);
	await fx.db.query(`begin;
		set local engine.job = 'old_system';
		insert into deal_phase_change (deal_id, happened_at, phase)
			values ('${dealTwo}', '2026-06-10T12:30:00Z', 'closed');
		commit;`);

	const calendar = await nextTransaction(fx.readerUrl, "read", (tx) =>
		readNextCalendarDates(tx, partnerA, "2026-06-10T12:45:00Z"),
	);
	assert.ok("date_warnings" in calendar);
	assert.deepEqual(
		calendar.date_warnings.map((warning) => warning.critical_date_id),
		[leaseEnd],
	);
	const delivered: string[] = [];
	const sender: ContractDateWarningPushSender = {
		deliver: async (payload) => {
			delivered.push(payload.critical_date_id);
			return { status: "delivered" };
		},
	};
	const at8am = await fx.runAt("2026-06-10T13:00:00Z", sender);
	assert.equal(at8am.push.delivered, 1);
	assert.equal(at8am.push.cancelled, 1);
	assert.deepEqual(delivered, [leaseEnd]);
	const { rows } = await fx.db.query(
		"select push_state from contract_date_warning where critical_date_id = $1",
		[rentStart],
	);
	assert.deepEqual(rows, [{ push_state: "cancelled" }]);
});

test("won deals release only date reminders to Updates and immediate attention", async (t) => {
	const fx = await warningFixture(t);
	const [, current] = await fx.save(
		joeCaller,
		"preferences/contract-date-warnings",
		{},
		"GET",
	);
	const [saved] = await fx.save(
		joeCaller,
		"preferences/contract-date-warnings",
		{
			idempotency_key: randomUUID(),
			base_version: current.base_version,
			offsets: { ...INITIAL_WARNING_OFFSETS, option_notice: [3] },
		},
	);
	assert.equal(saved, 200);
	await fx.db.query(
		"update contract_date_warning_preference set effective_from = '2026-12-01T00:00:00Z' where user_id = $1",
		[partnerA],
	);
	const warning = await fx.addConfirmedDate(
		closedDeal,
		"option_notice",
		"2026-12-05",
	);
	const deadline = await fx.addConfirmedDate(
		closedDeal,
		"lease_end",
		"2026-12-04",
	);
	const step = randomUUID();
	const update = randomUUID();
	await fx.db.query(`begin;
		set local engine.job = 'old_system';
		insert into next_step (id, deal_id, what, item_title, source_ref)
			values ('${step}', '${closedDeal}', 'Review survey', 'Site survey', 'example-survey');
		insert into home_update (id, user_id, deal_id, what, checklist_item_ref, due_on)
			values ('${update}', '${partnerA}', '${closedDeal}', 'Review survey', 'deal-item:${step}', '2026-12-04');
		insert into attention_release_assignment (recipient_id, source_kind, source_id, tier)
			values ('${partnerA}', 'home_update', '${update}', 1);
		commit;`);
	const now = "2026-12-02T14:00:00Z";
	await fx.runAt(now);
	const [status, body] = await fx.save(joeCaller, "updates", {}, "GET");
	assert.equal(status, 200);
	assert.ok(Array.isArray(body.updates));
	const updates = body.updates.filter(isArguments);
	const released = await nextPartnerRead(fx.readerUrl, joeCaller.user, (tx) =>
		readReleasedAttention(tx, partnerA, now, 1),
	);
	assert.deepEqual(updates.map((row) => row.checklist_item_ref).sort(), [
		`contract-date-warning:${warning}:3`,
		`critical-date:${deadline}`,
	]);
	assert.equal(body.unread_count, 2);
	assert.deepEqual(
		released.map((row) => row.source_id).sort(),
		updates.map((row) => row.source_id).sort(),
	);
});

test("date reminders leave Home at Central midnight after their date while a late step stays late", async (t) => {
	const fx = await warningFixture(t);
	const loi = await fx.addConfirmedDate(deal, "loi_expiry", "2026-12-05");
	const leaseEnd = await fx.addConfirmedDate(
		closedDeal,
		"lease_end",
		"2026-12-04",
	);
	const step = randomUUID();
	await fx.db.query(`begin;
		set local engine.job = 'old_system';
		insert into next_step (id, deal_id, owner_party_id, what, due_on)
			values ('${step}', '${deal}', '${partnerA}', 'Send the survey', '2026-12-03');
		commit;`);
	await fx.runAt("2026-12-02T14:00:00Z");
	const dateRefs = [
		`contract-date-warning:${loi}:3`,
		`critical-date:${leaseEnd}`,
	];
	const readAt = async (iso: string) => {
		t.mock.timers.enable({ apis: ["Date"], now: Date.parse(iso) });
		try {
			return await fx.readHomeReminders();
		} finally {
			t.mock.timers.reset();
		}
	};
	const onDueDay = await readAt("2026-12-06T05:59:59Z");
	assert.deepEqual(
		onDueDay
			.filter((item) => dateRefs.includes(String(item.checklist_item_ref)))
			.map((item) => [item.checklist_item_ref, item.days_late]),
		[[dateRefs[0], null]],
	);
	const afterMidnight = await readAt("2026-12-06T06:00:00Z");
	assert.deepEqual(
		afterMidnight.filter((item) =>
			dateRefs.includes(String(item.checklist_item_ref)),
		),
		[],
	);
	assert.partialDeepStrictEqual(
		afterMidnight.find((item) => item.item_id === `next_action:${step}`),
		{ days_late: 3, late_label: "3 days late" },
	);
});

test("G02 respects DST spring-forward and fall-back 8 AM Central boundaries cleanly", async (t) => {
	const fx = await warningFixture(t);
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });

	// Spring forward: 2026-03-08 (CDT starts at 02:00, so 08:00 CDT = 13:00Z)
	// 2026-03-15 minus 7 calendar days = 2026-03-08
	const springId = await fx.addConfirmedDate(fx.deal, "other", "2026-03-15");
	// Fall back: 2026-11-01 (CST resumes at 02:00, so 08:00 CST = 14:00Z)
	const fallId = await fx.addConfirmedDate(fx.deal, "other", "2026-11-08");

	const delivered: ContractDateWarningPushPayload[] = [];
	const sender: ContractDateWarningPushSender = {
		deliver: async (payload) => {
			delivered.push(payload);
			return { status: "delivered" };
		},
	};

	// 2026-03-08T05:59:59Z is still 2026-03-07 23:59:59 CST -> not warning day yet
	const beforeSpringDay = await fx.runAt("2026-03-08T05:59:59Z", sender);
	assert.equal(beforeSpringDay.sweep.created, 0);
	assert.equal(delivered.length, 0);

	// 2026-03-08T12:59:59Z is 07:59:59 CDT -> warning created for Home, push waits for 08:00 CDT
	const beforeSpring8am = await fx.runAt("2026-03-08T12:59:59Z", sender);
	assert.equal(beforeSpring8am.sweep.created, 1);
	assert.equal(delivered.length, 0);

	// 2026-03-08T13:00:00Z is exact 08:00:00 CDT -> push delivers!
	const atSpring8am = await fx.runAt("2026-03-08T13:00:00Z", sender);
	assert.equal(atSpring8am.sweep.created, 0);
	assert.equal(atSpring8am.push.delivered, 1);
	assert.equal(delivered.length, 1);
	assert.equal(delivered[0]?.critical_date_id, springId);
	assert.equal(delivered[0]?.scheduled_for, "2026-03-08T13:00:00.000Z");

	// Fall back: 2026-11-01T04:59:59Z is still 2026-10-31 23:59:59 CDT -> not warning day yet
	const beforeFallDay = await fx.runAt("2026-11-01T04:59:59Z", sender);
	assert.equal(beforeFallDay.sweep.created, 0);

	// 2026-11-01T13:59:59Z is 07:59:59 CST (would already be 08:59 under CDT!) -> push waits for 14:00Z
	const beforeFall8am = await fx.runAt("2026-11-01T13:59:59Z", sender);
	assert.equal(beforeFall8am.sweep.created, 1);
	assert.equal(delivered.length, 1);

	// 2026-11-01T14:00:00Z is exact 08:00:00 CST -> push delivers!
	const atFall8am = await fx.runAt("2026-11-01T14:00:00Z", sender);
	assert.equal(atFall8am.push.delivered, 1);
	assert.equal(delivered.length, 2);
	assert.equal(delivered[1]?.critical_date_id, fallId);
	assert.equal(delivered[1]?.scheduled_for, "2026-11-01T14:00:00.000Z");
});

test("G02 handles two same-day critical dates distinctly and replays without duplication across Home, Updates, Calendar, and Push", async (t) => {
	const fx = await warningFixture(t);
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });

	const firstDate = await fx.addConfirmedDate(
		fx.deal,
		"due_diligence",
		"2026-07-15",
	);
	const secondDate = await fx.addConfirmedDate(fx.deal, "other", "2026-07-15");

	const delivered: ContractDateWarningPushPayload[] = [];
	const sender: ContractDateWarningPushSender = {
		deliver: async (payload) => {
			delivered.push(payload);
			return { status: "delivered" };
		},
	};

	// Warning day is 2026-07-08; 13:00Z = 08:00 CDT
	const firstRun = await fx.runAt("2026-07-08T13:00:00Z", sender);
	assert.equal(firstRun.sweep.created, 2);
	assert.equal(firstRun.push.delivered, 2);
	assert.equal(delivered.length, 2);
	assert.deepEqual(
		delivered.map((p) => p.critical_date_id).sort(),
		[firstDate, secondDate].sort(),
	);
	assert.notEqual(delivered[0]?.dedupe_key, delivered[1]?.dedupe_key);

	// Replay & concurrent sweep never duplicate warnings, Home reminders, or pushes
	const [replay1, replay2] = await Promise.all([
		fx.runAt("2026-07-08T13:05:00Z", sender),
		fx.runAt("2026-07-08T13:05:00Z", sender),
	]);
	assert.equal(replay1.sweep.created, 0);
	assert.equal(replay2.sweep.created, 0);
	assert.equal(delivered.length, 2);

	// Job endpoint replay also produces zero duplicates
	const [jobStatus, jobBody] = await fx.save(
		warningJob,
		"deals/contract-date-warnings",
		{ idempotency_key: randomUUID() },
	);
	assert.equal(jobStatus, 200, JSON.stringify(jobBody));

	// Home Reminders shows both distinct warnings with exact critical date & calendar links
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-07-08T14:00:00Z"),
	});
	const reminders = await fx.readHomeReminders(joeCaller);
	const warningCards = reminders.filter((item) =>
		isArguments(item.contract_date_warning),
	);
	assert.equal(warningCards.length, 2);
	assert.deepEqual(
		warningCards
			.map(
				(card) =>
					(card.contract_date_warning as Record<string, unknown>)
						.critical_date_id,
			)
			.sort(),
		[firstDate, secondDate].sort(),
	);
	for (const card of warningCards) {
		const meta = card.contract_date_warning as Record<string, unknown>;
		assert.equal(card.tile, "reminders");
		assert.equal(card.due_on, "2026-07-15");
		assert.equal(
			card.open_url,
			`/deals?deal=${fx.deal}&critical_date=${meta.critical_date_id}`,
		);
		assert.equal(
			meta.calendar_url,
			`/calendar?day=2026-07-15&critical_date=${meta.critical_date_id}`,
		);
	}

	// Updates lists both warnings and unread_count = 2
	const [updatesStatus, updatesBody] = await fx.save(
		joeCaller,
		"updates",
		{},
		"GET",
	);
	assert.equal(updatesStatus, 200);
	assert.equal(updatesBody.unread_count, 2);

	// Marking one warning read via /updates/read clears it from Home Reminders and decrements unread_count
	assert.ok(Array.isArray(updatesBody.updates));
	const firstUpdate = updatesBody.updates.find(isArguments);
	assert.ok(firstUpdate && typeof firstUpdate.source_id === "string");
	const [readStatus, readBody] = await fx.save(joeCaller, "updates/read", {
		idempotency_key: randomUUID(),
		update_ids: [firstUpdate.source_id],
	});
	assert.equal(readStatus, 200);
	assert.equal(readBody.unread_count, 1);
	const remainingReminders = (await fx.readHomeReminders(joeCaller)).filter(
		(item) => isArguments(item.contract_date_warning),
	);
	assert.equal(remainingReminders.length, 1);

	// Calendar surfaces both distinct date_warnings linking to exact critical dates
	const calendar = await nextTransaction(fx.readerUrl, "read", (tx) =>
		readNextCalendarDates(tx, fx.partnerA, "2026-07-08T14:00:00Z"),
	);
	assert.ok("date_warnings" in calendar);
	assert.equal(calendar.date_warnings.length, 2);
	assert.deepEqual(
		calendar.date_warnings.map((w) => w.critical_date_id).sort(),
		[firstDate, secondDate].sort(),
	);
	assert.ok(
		calendar.date_warnings.every(
			(w) =>
				w.owner === "partner_a" &&
				w.due_on === "2026-07-15" &&
				w.offset_days === 7 &&
				w.warning_on === "2026-07-08" &&
				w.open_url ===
					`/deals?deal=${fx.deal}&critical_date=${w.critical_date_id}` &&
				w.calendar_url ===
					`/calendar?day=2026-07-15&critical_date=${w.critical_date_id}`,
		),
	);
});

test("G02 handles deal reassignment and deadline resolution cleanly", async (t) => {
	const fx = await warningFixture(t);
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });
	await fx.setPushPreference(fx.partnerB, { pushToDevice: true });

	const optionId = await fx.addConfirmedDate(
		fx.deal,
		"option_notice",
		"2026-12-01",
	);
	const loiId = await fx.addConfirmedDate(
		fx.dealTwo,
		"loi_expiry",
		"2026-09-05",
	);

	const delivered: ContractDateWarningPushPayload[] = [];
	const sender: ContractDateWarningPushSender = {
		deliver: async (payload) => {
			delivered.push(payload);
			return { status: "delivered" };
		},
	};

	// Day 1 (90 days before 2026-12-01 = 2026-09-02): Partner A owns deal -> Partner A gets 90-day warning & push.
	// Also 2026-09-02 is 3 days before 2026-09-05 (loiId) -> pending before 8 AM!
	const earlyRun = await fx.runAt("2026-09-02T12:00:00Z", sender); // 07:00 CDT (before 8 AM)
	assert.equal(earlyRun.sweep.created, 2);
	assert.equal(delivered.length, 0);

	// Resolve loiId BEFORE 8 AM push fires -> pending push cancelled, removed from Home/Calendar!
	const [resolvedStatus] = await fx.save(
		joeCaller,
		`critical-dates/${loiId}/resolve`,
		{
			idempotency_key: randomUUID(),
			resolution: "done",
			reason: "Signed LOI returned",
		},
	);
	assert.equal(resolvedStatus, 200);

	// Reassign deal from Partner A to Partner B BEFORE 8 AM push fires!
	await fx.db.query(`begin;
		set local engine.user_id = '${fx.partnerA}';
		update deal set owner_user_id = '${fx.partnerB}' where id = '${fx.deal}';
		commit;`);

	// At 08:00 CDT (13:00Z):
	// - Partner A's pending push for optionId is cancelled (no longer owner)
	// - Partner A's pending push for loiId is cancelled (resolved)
	// - Partner B (new owner) gets fresh 90-day warning & push for optionId!
	const at8am = await fx.runAt("2026-09-02T13:00:00Z", sender);
	assert.equal(at8am.sweep.created, 1);
	assert.equal(at8am.push.delivered, 1);
	assert.equal(delivered.length, 1);
	assert.equal(delivered[0]?.user_id, fx.partnerB);
	assert.equal(delivered[0]?.critical_date_id, optionId);

	// Partner A sees ZERO active warnings on Home; Partner B sees optionId's warning!
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-09-02T14:00:00Z"),
	});
	const joeReminders = (await fx.readHomeReminders(joeCaller)).filter((item) =>
		isArguments(item.contract_date_warning),
	);
	const dellReminders = (await fx.readHomeReminders(dellCaller)).filter(
		(item) => isArguments(item.contract_date_warning),
	);
	assert.equal(joeReminders.length, 0);
	assert.equal(dellReminders.length, 1);

	// Next offset (30 days before 2026-12-01 = 2026-11-01): only Partner B gets it; loiId 1-day offset never fires!
	const loi1Day = await fx.runAt("2026-09-04T14:00:00Z", sender);
	assert.equal(loi1Day.sweep.created, 0);
	assert.equal(delivered.length, 1);

	const option30Day = await fx.runAt("2026-11-01T14:00:00Z", sender);
	assert.equal(option30Day.sweep.created, 1);
	assert.equal(option30Day.push.delivered, 1);
	assert.equal(delivered.length, 2);
	assert.equal(delivered[1]?.user_id, fx.partnerB);
	assert.equal(delivered[1]?.offset_days, 30);
});

test("a deal parked after its warning is created gets no push or Calendar warning while another deal stays open", async (t) => {
	const fx = await warningFixture(t);
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });
	const openDateId = await fx.addConfirmedDate(
		fx.deal,
		"loi_expiry",
		"2026-06-10",
	);
	await fx.addConfirmedDate(fx.dealTwo, "loi_expiry", "2026-06-10");

	const delivered: ContractDateWarningPushPayload[] = [];
	const sender: ContractDateWarningPushSender = {
		deliver: async (payload) => {
			delivered.push(payload);
			return { status: "delivered" };
		},
	};
	const beforePush = await fx.runAt("2026-06-07T12:00:00Z", sender);
	assert.equal(beforePush.sweep.created, 2);

	await fx.db.query(`begin;
		set local engine.user_id = '${fx.partnerA}';
		update deal set parking_reason = 'client_paused' where id = '${fx.dealTwo}';
		commit;`);

	const calendar = await nextTransaction(fx.readerUrl, "read", (tx) =>
		readNextCalendarDates(tx, fx.partnerA, "2026-06-07T12:30:00Z"),
	);
	assert.ok("date_warnings" in calendar);
	assert.deepEqual(
		calendar.date_warnings.map((w) => w.critical_date_id),
		[openDateId],
	);

	const at8am = await fx.runAt("2026-06-07T13:00:00Z", sender);
	assert.equal(at8am.push.delivered, 1);
	assert.equal(at8am.push.cancelled, 1);
	assert.deepEqual(
		delivered.map((payload) => payload.critical_date_id),
		[openDateId],
	);
});

test("G02 respects quiet hours, opted-out delivery, and leaves unreserved when no push sender is bound", async (t) => {
	const fx = await warningFixture(t);
	// Partner A: opted in, quiet hours 22:00 to 09:30 Central
	await fx.setPushPreference(fx.partnerA, {
		pushToDevice: true,
		quietFrom: "22:00",
		quietUntil: "09:30",
	});
	// Partner B: opted out (default push_to_device = false)
	await fx.setPushPreference(fx.partnerB, { pushToDevice: false });
	await fx.db.query(`begin;
		set local engine.user_id = '${fx.partnerA}';
		update deal set owner_user_id = '${fx.partnerB}' where id = '${fx.dealTwo}';
		commit;`);

	const joeDate = await fx.addConfirmedDate(fx.deal, "other", "2026-08-17");
	const dellDate = await fx.addConfirmedDate(
		fx.dealTwo,
		"other",
		"2026-08-17",
		dellCaller,
	);

	// Without a push sender bound, occurrences stay pending/unreserved while Home reminders exist.
	const noSenderRun = await fx.runAt("2026-08-10T13:00:00Z"); // 08:00 CDT
	assert.equal(noSenderRun.sweep.created, 2);
	const { rows: unreserved } = await fx.db.query<{
		critical_date_id: string;
		push_state: string;
	}>(
		"select critical_date_id, push_state from contract_date_warning order by critical_date_id",
	);
	assert.deepEqual(
		unreserved.map((r) => r.push_state),
		["pending", "pending"],
	);

	const delivered: ContractDateWarningPushPayload[] = [];
	const sender: ContractDateWarningPushSender = {
		deliver: async (payload) => {
			delivered.push(payload);
			return { status: "delivered" };
		},
	};

	// At 08:30 CDT (13:30Z): Partner A is still in quiet hours (until 09:30); Partner B is opted out -> skipped!
	const duringQuiet = await fx.runAt("2026-08-10T13:30:00Z", sender);
	assert.equal(duringQuiet.push.held_quiet, 1);
	assert.equal(duringQuiet.push.skipped_opted_out, 1);
	assert.equal(delivered.length, 0);

	// Even if Partner B opts in later at 09:30 CDT, Partner B's already-skipped push does NOT backfill!
	await fx.setPushPreference(fx.partnerB, { pushToDevice: true });

	// At 09:30 CDT (14:30Z): Partner A's quiet hours end -> Partner A's push delivers; Partner B's stays skipped!
	const afterQuiet = await fx.runAt("2026-08-10T14:30:00Z", sender);
	assert.equal(afterQuiet.push.delivered, 1);
	assert.equal(delivered.length, 1);
	assert.equal(delivered[0]?.user_id, fx.partnerA);
	assert.equal(delivered[0]?.critical_date_id, joeDate);

	// Partner B still sees their Home reminder even though phone push was opted out!
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-08-10T15:00:00Z"),
	});
	const dellReminders = (await fx.readHomeReminders(dellCaller)).filter(
		(item) => isArguments(item.contract_date_warning),
	);
	assert.equal(dellReminders.length, 1);
	const dellWarning = dellReminders[0]?.contract_date_warning;
	assert.ok(isArguments(dellWarning));
	assert.equal(dellWarning.critical_date_id, dellDate);

	// Missed-day rollover: a warning held through quiet hours past Central midnight is skipped next day.
	await fx.setPushPreference(fx.partnerA, {
		pushToDevice: true,
		quietFrom: "00:00",
		quietUntil: "23:59",
	});
	await fx.addConfirmedDate(fx.deal, "other", "2026-08-19");
	const quietAllDay = await fx.runAt("2026-08-12T13:00:00Z", sender);
	assert.equal(quietAllDay.sweep.created, 1);
	assert.equal(quietAllDay.push.held_quiet, 1);
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });
	const nextDay = await fx.runAt("2026-08-13T13:00:00Z", sender);
	assert.equal(nextDay.push.skipped_missed, 1);
	assert.equal(nextDay.push.delivered, 0);
	assert.equal(delivered.length, 1);
});

test("G02 sender boundary handles pre-dispatch refusal, uncertain outcomes, and reconciliation without duplicate sends", async (t) => {
	const fx = await warningFixture(t);
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });

	const retryDate = await fx.addConfirmedDate(fx.deal, "other", "2026-08-20");
	const uncertainDeliveredDate = await fx.addConfirmedDate(
		fx.deal,
		"due_diligence",
		"2026-08-20",
	);
	const uncertainNotSentDate = await fx.addConfirmedDate(
		fx.deal,
		"rent_start",
		"2026-08-20",
	);

	// 1) Pre-dispatch refusal -> retry_ready -> next dispatch resends with exact same dedupe_key & frozen payload
	const attempts: ContractDateWarningPushPayload[] = [];
	const firstSender: ContractDateWarningPushSender = {
		deliver: async (payload) => {
			attempts.push(payload);
			if (payload.critical_date_id === retryDate) {
				return { status: "pre_dispatch_refusal", reason: "rate_limited" };
			}
			if (payload.critical_date_id === uncertainDeliveredDate) {
				throw new Error("connection reset after write");
			}
			return { status: "uncertain", reason: "gateway_timeout" };
		},
	};

	const run1 = await fx.runAt("2026-08-13T13:00:00Z", firstSender);
	assert.equal(run1.sweep.created, 3);
	assert.equal(run1.push.retry_ready, 1);
	assert.equal(run1.push.held_uncertain, 2);
	assert.equal(attempts.length, 3);

	// 2) Without a reconciler, uncertain reserved rows are HELD and NOT resent! Only retry_ready retries.
	const secondAttempts: ContractDateWarningPushPayload[] = [];
	const noReconcileSender: ContractDateWarningPushSender = {
		deliver: async (payload) => {
			secondAttempts.push(payload);
			return { status: "delivered" };
		},
	};
	const run2 = await fx.runAt("2026-08-13T13:05:00Z", noReconcileSender);
	assert.equal(run2.push.delivered, 1);
	assert.equal(secondAttempts.length, 1);
	assert.equal(secondAttempts[0]?.critical_date_id, retryDate);
	const initialRetryPayload = attempts.find(
		(a) => a.critical_date_id === retryDate,
	);
	assert.deepEqual(secondAttempts[0], initialRetryPayload);

	// 3) With reconcile: unknown stays held, delivered settles without resending, not_sent retries with exact key!
	const thirdAttempts: ContractDateWarningPushPayload[] = [];
	const reconciledKeys: string[] = [];
	const deliveredKey = contractDateWarningDedupeKey({
		critical_date_id: uncertainDeliveredDate,
		applicable_due_on: "2026-08-20",
		offset_days: 7,
		owner_id: fx.partnerA,
	});
	const notSentKey = contractDateWarningDedupeKey({
		critical_date_id: uncertainNotSentDate,
		applicable_due_on: "2026-08-20",
		offset_days: 7,
		owner_id: fx.partnerA,
	});

	const unknownSender: ContractDateWarningPushSender = {
		deliver: async (payload) => {
			thirdAttempts.push(payload);
			return { status: "delivered" };
		},
		reconcile: async (key) => {
			reconciledKeys.push(key);
			if (key === deliveredKey) {
				throw Object.assign(
					new Error("example@example.test private deal details"),
					{
						code: "EXAMPLE_SECRET",
						name: "ExampleSecret",
					},
				);
			}
			return { status: "unknown" };
		},
	};
	const warnings: unknown[][] = [];
	t.mock.method(console, "warn", (...args: unknown[]) => warnings.push(args));
	const runUnknown = await dispatchContractDateWarningPushes(
		{
			DATABASE_WRITER: { connectionString: fx.writerUrl },
			CONTRACT_DATE_WARNING_PUSH: unknownSender,
		},
		new Date("2026-08-13T13:10:00Z"),
	);
	assert.equal(runUnknown.delivered, 0);
	assert.equal(thirdAttempts.length, 0);
	assert.deepEqual(reconciledKeys.sort(), [deliveredKey, notSentKey].sort());
	assert.deepEqual(warnings, [
		[
			{
				message: "Contract date warning push reconciliation failed",
				name: "Error",
			},
		],
	]);

	const reconcileSender: ContractDateWarningPushSender = {
		deliver: async (payload) => {
			thirdAttempts.push(payload);
			return { status: "delivered" };
		},
		reconcile: async (key) =>
			key === deliveredKey ? { status: "delivered" } : { status: "not_sent" },
	};
	const runReconcile = await dispatchContractDateWarningPushes(
		{
			DATABASE_WRITER: { connectionString: fx.writerUrl },
			CONTRACT_DATE_WARNING_PUSH: reconcileSender,
		},
		new Date("2026-08-13T13:15:00Z"),
	);
	assert.equal(runReconcile.reconciled_delivered, 1);
	assert.equal(runReconcile.delivered, 1);
	assert.equal(thirdAttempts.length, 1);
	assert.equal(thirdAttempts[0]?.dedupe_key, notSentKey);
	const originalNotSentPayload = attempts.find(
		(a) => a.critical_date_id === uncertainNotSentDate,
	);
	assert.deepEqual(thirdAttempts[0], originalNotSentPayload);
});

test("contract warning reservation caps deadlock retries without sending", async (t) => {
	const fx = await warningFixture(t);
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });
	await fx.addConfirmedDate(fx.deal, "other", "2026-08-20");
	const now = new Date("2026-08-13T13:00:00Z");
	await fx.runAt(now.toISOString());
	await fx.db.query(`
		create function refuse_warning_claim() returns trigger language plpgsql as $$
		begin raise exception 'Synthetic deadlock' using errcode = '40P01'; end
		$$;
		create trigger refuse_warning_claim before update on contract_date_warning
			for each row execute function refuse_warning_claim()
	`);
	const delays: number[] = [];
	const jitter = [0.5, 0.75];
	await assert.rejects(
		dispatchContractDateWarningPushes(
			{
				DATABASE_WRITER: { connectionString: fx.writerUrl },
				CONTRACT_DATE_WARNING_PUSH: {
					deliver: async () => assert.fail("No push was reserved"),
				},
			},
			now,
			{
				random: () => jitter.shift() ?? assert.fail("Retry budget exceeded"),
				sleep: async (ms: number) => {
					delays.push(ms);
				},
			},
		),
		{ code: "40P01" },
	);
	assert.deepEqual(delays, [50, 150]);
	const { rows } = await fx.db.query(
		"select push_state, push_attempt_count from contract_date_warning",
	);
	assert.deepEqual(rows, [{ push_state: "pending", push_attempt_count: 0 }]);
});

test("a delivered contract warning cannot transition to skipped", async (t) => {
	const fx = await warningFixture(t);
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });
	await fx.addConfirmedDate(fx.deal, "other", "2026-08-20");
	await fx.runAt("2026-08-13T13:00:00Z", { deliver: async () => {} });
	const {
		rows: [warning],
	} = await fx.db.query<{ id: string }>("select id from contract_date_warning");
	assert.ok(warning);
	await nextTransaction(fx.writerUrl, "save", async (tx) => {
		await stampNextSave(tx, warningJob);
		const updated = await transitionPushState(
			tx,
			"contract_date_warning",
			warning.id,
			{
				state: "skipped",
				error: "missed_day",
			},
		);
		assert.equal(updated.length, 0);
	});
	const { rows } = await fx.db.query(
		"select push_state from contract_date_warning",
	);
	assert.deepEqual(rows, [{ push_state: "delivered" }]);
});

test("G02 Q23 applies schedule edits to future occurrences only and leaves missed days unsent", async (t) => {
	const fx = await warningFixture(t);
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });

	// Read default contract-date warning preferences
	const [readStatus, defaults] = await fx.save(
		joeCaller,
		"preferences/contract-date-warnings",
		{},
		"GET",
	);
	assert.equal(readStatus, 200);
	assert.deepEqual(defaults, {
		offsets: INITIAL_WARNING_OFFSETS,
		delivery_time: "08:00",
		push_enabled: true,
		push_to_device: true,
		effective_from: null,
		base_version: 0,
	});

	// Validation: rejects duplicates, zero, out-of-range
	const [badDupStatus, badDup] = await fx.save(
		joeCaller,
		"preferences/contract-date-warnings",
		{
			idempotency_key: randomUUID(),
			base_version: 0,
			offsets: { ...INITIAL_WARNING_OFFSETS, other: [7, 7] },
		},
	);
	assert.equal(badDupStatus, 400);
	assert.equal(badDup.error, "invalid_field_value");

	const [badZeroStatus] = await fx.save(
		joeCaller,
		"preferences/contract-date-warnings",
		{
			idempotency_key: randomUUID(),
			base_version: 0,
			offsets: { ...INITIAL_WARNING_OFFSETS, other: [0] },
		},
	);
	assert.equal(badZeroStatus, 400);

	// Deadlines relative to 2026-06-10:
	// - missedDate due 2026-06-18 (offset 10 -> 2026-06-08 missed past day; offset 7 -> 2026-06-11 future!)
	// - todayPassedSlotDate due 2026-06-20 (offset 10 -> 2026-06-10 at 08:00 CDT = 13:00Z)
	// - tomorrowDate due 2026-06-21 (offset 10 -> 2026-06-11 at 08:00 CDT = 13:00Z)
	const missedDate = await fx.addConfirmedDate(fx.deal, "other", "2026-06-18");
	await fx.addConfirmedDate(fx.deal, "due_diligence", "2026-06-20");
	const tomorrowDate = await fx.addConfirmedDate(
		fx.deal,
		"rent_start",
		"2026-06-21",
	);

	// Edit schedule at 10:00 AM CDT on 2026-06-10 (AFTER 08:00 AM CDT slot passed!)
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-06-10T15:00:00Z"),
	});
	const [saveStatus, saved] = await fx.save(
		joeCaller,
		"preferences/contract-date-warnings",
		{
			idempotency_key: randomUUID(),
			base_version: 0,
			offsets: {
				...INITIAL_WARNING_OFFSETS,
				other: [7, 10], // unsorted input normalized to [10, 7]
			},
			delivery_time: "08:00",
			push_enabled: true,
		},
	);
	assert.equal(saveStatus, 200, JSON.stringify(saved));
	assert.deepEqual((saved.offsets as Record<string, unknown>).other, [10, 7]);
	assert.equal(saved.base_version, 1);
	assert.equal(saved.effective_from, "2026-06-10T15:00:00.000Z");

	// Partner preference isolation: Partner B still sees default offsets.
	const [dellPrefStatus, dellPref] = await fx.save(
		dellCaller,
		"preferences/contract-date-warnings",
		{},
		"GET",
	);
	assert.equal(dellPrefStatus, 200);
	assert.deepEqual(dellPref.offsets, INITIAL_WARNING_OFFSETS);
	assert.equal(dellPref.base_version, 0);

	// Version conflict check
	const [conflictStatus, conflict] = await fx.save(
		joeCaller,
		"preferences/contract-date-warnings",
		{
			idempotency_key: randomUUID(),
			base_version: 0,
			offsets: INITIAL_WARNING_OFFSETS,
		},
	);
	assert.equal(conflictStatus, 409);
	assert.equal(conflict.current_version, 1);

	const delivered: ContractDateWarningPushPayload[] = [];
	const sender: ContractDateWarningPushSender = {
		deliver: async (payload) => {
			delivered.push(payload);
			return { status: "delivered" };
		},
	};

	// Sweep at 10:05 AM CDT on 2026-06-10:
	// - missedDate (2026-06-08) is NOT backfilled!
	// - todayPassedSlotDate (2026-06-10 08:00 CDT < effective_from 10:00 CDT) is NOT sent!
	const todayRun = await fx.runAt("2026-06-10T15:05:00Z", sender);
	assert.equal(todayRun.sweep.created, 0);
	assert.equal(delivered.length, 0);

	// Tomorrow at 08:00 AM CDT (2026-06-11T13:00:00Z):
	// - tomorrowDate (2026-06-21, offset 10 -> 2026-06-11 >= effective_from) FIRES!
	// - missedDate (2026-06-18) fires ONLY its future 7-day offset on 2026-06-11, NEVER its missed 10-day offset!
	// - todayPassedSlotDate's passed 10-day offset does NOT catch up!
	const tomorrowRun = await fx.runAt("2026-06-11T13:00:00Z", sender);
	assert.equal(tomorrowRun.sweep.created, 2);
	assert.equal(tomorrowRun.push.delivered, 2);
	assert.deepEqual(
		delivered
			.map((p) => [p.critical_date_id, p.offset_days] as const)
			.sort((a, b) => a[0].localeCompare(b[0])),
		[[missedDate, 7] as const, [tomorrowDate, 10] as const].sort((a, b) =>
			a[0].localeCompare(b[0]),
		),
	);

	// Per-feature push_enabled = false disables contract-date pushes while keeping Home reminders!
	t.mock.timers.setTime(Date.parse("2026-06-12T12:00:00Z"));
	const [optOutStatus] = await fx.save(
		joeCaller,
		"preferences/contract-date-warnings",
		{
			idempotency_key: randomUUID(),
			base_version: 1,
			offsets: { ...INITIAL_WARNING_OFFSETS, other: [10, 7] },
			delivery_time: "08:00",
			push_enabled: false,
		},
	);
	assert.equal(optOutStatus, 200);
	const silentDate = await fx.addConfirmedDate(fx.deal, "other", "2026-06-22");
	const silentRun = await fx.runAt("2026-06-12T13:00:00Z", sender);
	assert.equal(silentRun.sweep.created, 1);
	assert.equal(silentRun.push.skipped_opted_out, 1);
	assert.equal(delivered.length, 2);
	const reminders = await fx.readHomeReminders(joeCaller);
	assert.ok(
		reminders.some(
			(card) =>
				isArguments(card.contract_date_warning) &&
				card.contract_date_warning.critical_date_id === silentDate,
		),
	);
});

test("schema/add-contract-date-warnings.sql is idempotent", async (t) => {
	const fx = await warningFixture(t);
	const migration = await readSchema("add-contract-date-warnings.sql");
	await fx.db.query(migration);
	await fx.db.query(migration);
});

test("G02 does not double-send during overlapping cron ticks and still reconciles stale and past-day reservations", async (t) => {
	const fx = await warningFixture(t);
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });

	// 1) Overlapping in-flight delivery: Tick 2 must not reconcile or re-deliver Tick 1's active reservation.
	await fx.addConfirmedDate(fx.deal, "other", "2026-08-20");
	let deliverCalls = 0;
	let reconcileCalls = 0;
	let signalFirstDeliverStarted!: () => void;
	const firstDeliverStarted = new Promise<void>((resolve) => {
		signalFirstDeliverStarted = resolve;
	});
	let releaseFirstDeliver!: (outcome: { status: "delivered" }) => void;
	const firstDeliverResult = new Promise<{ status: "delivered" }>((resolve) => {
		releaseFirstDeliver = resolve;
	});

	const overlapSender: ContractDateWarningPushSender = {
		deliver: async () => {
			deliverCalls += 1;
			if (deliverCalls === 1) {
				signalFirstDeliverStarted();
				return firstDeliverResult;
			}
			return { status: "delivered" };
		},
		reconcile: async () => {
			reconcileCalls += 1;
			return { status: "not_sent" };
		},
	};

	const tick1Promise = fx.runAt("2026-08-13T13:00:00Z", overlapSender);
	await firstDeliverStarted;

	const tick2 = await fx.runAt("2026-08-13T13:01:00Z", overlapSender);
	assert.equal(reconcileCalls, 0);
	assert.equal(deliverCalls, 1);
	assert.equal(tick2.push.delivered, 0);

	releaseFirstDeliver({ status: "delivered" });
	const tick1 = await tick1Promise;
	assert.equal(tick1.push.delivered, 1);
	assert.equal(deliverCalls, 1);

	// 2) Stale reservation recovery (5-minute lease) plus CAS protection against a late in-flight writer.
	const staleDateId = await fx.addConfirmedDate(
		fx.deal,
		"due_diligence",
		"2026-08-21",
	);
	let staleDeliverCalls = 0;
	let staleReconcileCalls = 0;
	let signalStuckStarted!: () => void;
	const stuckStarted = new Promise<void>((resolve) => {
		signalStuckStarted = resolve;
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
	let signalRecoveryStarted!: () => void;
	const recoveryStarted = new Promise<void>((resolve) => {
		signalRecoveryStarted = resolve;
	});
	let releaseRecovery!: (outcome: { status: "delivered" }) => void;
	const recoveryResult = new Promise<{ status: "delivered" }>((resolve) => {
		releaseRecovery = resolve;
	});

	const staleSender: ContractDateWarningPushSender = {
		deliver: async () => {
			staleDeliverCalls += 1;
			if (staleDeliverCalls === 1) {
				signalStuckStarted();
				return stuckResult;
			}
			signalRecoveryStarted();
			return recoveryResult;
		},
		reconcile: async () => {
			staleReconcileCalls += 1;
			return { status: "not_sent" };
		},
	};

	const stuckTickPromise = fx.runAt("2026-08-14T13:00:00Z", staleSender);
	await stuckStarted;

	// Still inside the 5-minute lease window at +4m59s: do not reconcile yet.
	const beforeStale = await fx.runAt("2026-08-14T13:04:59Z", staleSender);
	assert.equal(staleReconcileCalls, 0);
	assert.equal(staleDeliverCalls, 1);
	assert.equal(beforeStale.push.delivered, 0);

	// At +5m00s the abandoned reservation is stale: reconcile recovers and claims attempt 2.
	const afterStalePromise = fx.runAt("2026-08-14T13:05:00Z", staleSender);
	await recoveryStarted;
	assert.equal(staleReconcileCalls, 1);
	assert.equal(staleDeliverCalls, 2);

	// Late stuck tick finishes while attempt 2 is still reserved: CAS guard must not clobber attempt 2.
	releaseStuck({ status: "pre_dispatch_refusal", reason: "late_timeout" });
	const stuckTick = await stuckTickPromise;
	assert.equal(stuckTick.push.retry_ready, 0);

	releaseRecovery({ status: "delivered" });
	const afterStale = await afterStalePromise;
	assert.equal(afterStale.push.delivered, 1);
	const {
		rows: [staleRow],
	} = await fx.db.query<{
		push_state: string;
		push_error: string | null;
		push_attempt_count: number;
	}>(
		`select push_state, push_error, push_attempt_count
		from contract_date_warning
		where critical_date_id = $1`,
		[staleDateId],
	);
	assert.deepEqual(staleRow, {
		push_state: "delivered",
		push_error: null,
		push_attempt_count: 2,
	});

	// 3) Past-day uncertain reservations settle cleanly after Central midnight rollover.
	const rolloverDeliveredId = await fx.addConfirmedDate(
		fx.deal,
		"rent_start",
		"2026-08-22",
	);
	const rolloverNotSentId = await fx.addConfirmedDate(
		fx.deal,
		"lease_commencement",
		"2026-08-22",
	);
	const uncertainLateSender: ContractDateWarningPushSender = {
		deliver: async () => ({ status: "uncertain", reason: "midnight_timeout" }),
	};
	// 2026-08-16T04:55:00Z is 2026-08-15 23:55 CDT (5 minutes before Central midnight).
	const beforeMidnight = await fx.runAt(
		"2026-08-16T04:55:00Z",
		uncertainLateSender,
	);
	assert.equal(beforeMidnight.push.held_uncertain, 2);

	const deliveredRolloverKey = contractDateWarningDedupeKey({
		critical_date_id: rolloverDeliveredId,
		applicable_due_on: "2026-08-22",
		offset_days: 7,
		owner_id: fx.partnerA,
	});
	const rolloverReconcileDelivered: ContractDateWarningPushPayload[] = [];
	const rolloverSender: ContractDateWarningPushSender = {
		deliver: async (payload) => {
			rolloverReconcileDelivered.push(payload);
			return { status: "delivered" };
		},
		reconcile: async (key) =>
			key === deliveredRolloverKey
				? { status: "delivered" }
				: { status: "not_sent" },
	};
	// 2026-08-16T05:05:00Z is 2026-08-16 00:05 CDT (next Central day).
	const afterMidnight = await dispatchContractDateWarningPushes(
		{
			DATABASE_WRITER: { connectionString: fx.writerUrl },
			CONTRACT_DATE_WARNING_PUSH: rolloverSender,
		},
		new Date("2026-08-16T05:05:00Z"),
	);
	assert.equal(afterMidnight.reconciled_delivered, 1);
	assert.equal(afterMidnight.skipped_missed, 1);
	assert.equal(afterMidnight.delivered, 0);
	assert.equal(rolloverReconcileDelivered.length, 0);

	const { rows: settled } = await fx.db.query<{
		critical_date_id: string;
		push_state: string;
	}>(
		`select critical_date_id, push_state
		from contract_date_warning
		where critical_date_id in ($1, $2)
		order by push_state`,
		[rolloverDeliveredId, rolloverNotSentId],
	);
	assert.deepEqual(settled, [
		{ critical_date_id: rolloverDeliveredId, push_state: "delivered" },
		{ critical_date_id: rolloverNotSentId, push_state: "skipped" },
	]);
});

test("G02 honors same-day delivery_time edits made before delivery while enforcing Q23", async (t) => {
	const fx = await warningFixture(t);
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });
	await fx.setPushPreference(fx.partnerB, { pushToDevice: true });
	await fx.db.query(`begin;
		set local engine.user_id = '${fx.partnerA}';
		update deal set owner_user_id = '${fx.partnerB}' where id = '${fx.dealTwo}';
		commit;`);

	// Warning day is 2026-09-13 (CDT, UTC-5): 06:00 = 11:00Z, 07:30 = 12:30Z, 08:00 = 13:00Z, 10:00 = 15:00Z.
	const joeDateId = await fx.addConfirmedDate(fx.deal, "other", "2026-09-20");
	const dellDateId = await fx.addConfirmedDate(
		fx.dealTwo,
		"other",
		"2026-09-20",
		dellCaller,
	);

	const delivered: ContractDateWarningPushPayload[] = [];
	const sender: ContractDateWarningPushSender = {
		deliver: async (payload) => {
			delivered.push(payload);
			return { status: "delivered" };
		},
	};

	// Sweep right after midnight at 00:01 CDT inserts both pending warnings at default 08:00 CDT.
	const midnightSweep = await fx.runAt("2026-09-13T05:01:00Z", sender);
	assert.equal(midnightSweep.sweep.created, 2);
	assert.equal(delivered.length, 0);

	// At 07:30 CDT (before 08:00 delivery):
	// - Partner A moves delivery_time 08:00 -> 10:00 (future slot: must wait until 10:00 CDT).
	// - Partner B moves delivery_time 08:00 -> 06:00 (passed slot < effective_from 07:30: must skip under Q23).
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-09-13T12:30:00Z"),
	});
	const [joeSaveStatus] = await fx.save(
		joeCaller,
		"preferences/contract-date-warnings",
		{
			idempotency_key: randomUUID(),
			base_version: 0,
			offsets: INITIAL_WARNING_OFFSETS,
			delivery_time: "10:00",
			push_enabled: true,
		},
	);
	assert.equal(joeSaveStatus, 200);

	const [dellSaveStatus] = await fx.save(
		dellCaller,
		"preferences/contract-date-warnings",
		{
			idempotency_key: randomUUID(),
			base_version: 0,
			offsets: INITIAL_WARNING_OFFSETS,
			delivery_time: "06:00",
			push_enabled: true,
		},
	);
	assert.equal(dellSaveStatus, 200);

	// At 08:00 CDT: Partner A must NOT send yet; Partner B's passed 06:00 slot is skipped under Q23.
	const at8am = await fx.runAt("2026-09-13T13:00:00Z", sender);
	assert.equal(at8am.push.delivered, 0);
	assert.equal(at8am.push.skipped_missed, 1);
	assert.equal(delivered.length, 0);

	// At 09:59 CDT: Partner A still waits.
	const at959am = await fx.runAt("2026-09-13T14:59:00Z", sender);
	assert.equal(at959am.push.delivered, 0);
	assert.equal(delivered.length, 0);

	// At 10:00 CDT: Partner A delivers with updated scheduled_for (10:00 CDT = 15:00Z); Partner B never delivers.
	const at10am = await fx.runAt("2026-09-13T15:00:00Z", sender);
	assert.equal(at10am.push.delivered, 1);
	assert.equal(delivered.length, 1);
	assert.equal(delivered[0]?.user_id, fx.partnerA);
	assert.equal(delivered[0]?.critical_date_id, joeDateId);
	assert.equal(delivered[0]?.scheduled_for, "2026-09-13T15:00:00.000Z");

	const {
		rows: [dellRow],
	} = await fx.db.query<{ push_state: string }>(
		`select push_state from contract_date_warning where critical_date_id = $1`,
		[dellDateId],
	);
	assert.equal(dellRow?.push_state, "skipped");
});

test("G02 Home reminder filter ignores malformed contract-date-warning refs without throwing", async (t) => {
	const fx = await warningFixture(t);
	await fx.addConfirmedDate(fx.deal, "other", "2026-09-20");
	await fx.db.query(`begin;
		set local engine.job = 'old_system';
		insert into home_update (user_id, deal_id, checklist_item_ref, due_on, what)
		values ('${fx.partnerA}', '${fx.deal}', 'contract-date-warning:------------------------------------:7', '2026-09-20', 'Malformed warning ref');
		commit;`);

	const [updatesStatus] = await fx.save(joeCaller, "updates", {}, "GET");
	assert.equal(updatesStatus, 200);
	const reminders = await fx.readHomeReminders(joeCaller);
	assert.ok(Array.isArray(reminders));
});

for (const entry of ["scheduled job", "HTTP job route"] as const) {
	test(`the ${entry} publishes new warnings after commit and skips repeat sweeps`, async (t) => {
		const fx = await warningFixture(t);
		const criticalDate = await fx.addConfirmedDate(
			deal,
			"option_notice",
			"2026-04-04",
		);
		const now = new Date("2026-03-05T12:00:00Z");
		const notices: { notice: NoticeInput; committed: number }[] = [];
		let publishRequests = 0;
		const bindings = {
			LIVE_CHANNEL: {
				getByName: () => ({
					async fetch(req: Request) {
						publishRequests++;
						const batch = await req.json<{ notices: NoticeInput[] }>();
						const warnings = batch.notices.filter(
							({ topic }) => topic === "critical_date",
						);
						if (warnings.length === 0)
							return new Response(null, { status: 204 });
						const committed = await fx.db.query(
							"select id from contract_date_warning where critical_date_id = $1",
							[criticalDate],
						);
						for (const notice of warnings)
							notices.push({ notice, committed: committed.rows.length });
						return new Response(null, {
							status: entry === "scheduled job" ? 204 : 503,
						});
					},
				}),
			},
		};
		t.mock.method(console, "error", () => {});
		t.mock.timers.enable({ apis: ["Date"], now });
		const requestSweep = () =>
			fx.request(
				warningJob,
				"deals/contract-date-warnings",
				{
					method: "POST",
					body: JSON.stringify({ idempotency_key: randomUUID() }),
				},
				bindings,
			);
		const sweep = async () => {
			if (entry === "scheduled job")
				return (
					await livePublishContext.run(bindings, () =>
						fx.runAt(now.toISOString()),
					)
				).sweep;
			const response = await requestSweep();
			assert.equal(response.status, 200);
			return response.json();
		};

		if (entry === "HTTP job route") {
			await fx.db.query(`alter table save_receipt add constraint reject_sweep
				check (verb <> 'sweep-contract-date-warnings')`);
			t.mock.method(console, "warn", () => {});
			assert.equal((await requestSweep()).status, 422);
			assert.equal(publishRequests, 0);
			await fx.db.query(
				"alter table save_receipt drop constraint reject_sweep",
			);
		}

		assert.deepEqual(await sweep(), { created: 1, existing: 0 });
		assert.deepEqual(
			notices,
			Array.from({ length: entry === "scheduled job" ? 1 : 3 }, () => ({
				notice: {
					topic: "critical_date",
					id: criticalDate,
					version: null,
					audience: { kind: "tabs" },
				},
				committed: 1,
			})),
		);
		const afterInsert = publishRequests;
		assert.deepEqual(await sweep(), { created: 0, existing: 1 });
		assert.equal(publishRequests, afterInsert);
	});
}

test("a warning ID collision rejects the sweep and rolls back its inserts", async (t) => {
	const fx = await warningFixture(t);
	await fx.addConfirmedDate(fx.deal, "other", "2026-12-09");
	await fx.addConfirmedDate(fx.dealTwo, "other", "2026-12-09");
	await fx.db.query(`alter table contract_date_warning
		alter column id set default '${randomUUID()}'::uuid`);

	await assert.rejects(
		fx.runAt("2026-12-02T14:00:00Z"),
		/Unexpected conflict inserting a contract date warning/,
	);
	const { rows } = await fx.db.query("select id from contract_date_warning");
	assert.deepEqual(rows, []);
});

test("overlapping sweeps complete with one warning and one push per occurrence", async (t) => {
	const fx = await warningFixture(t);
	const dateId = await fx.addConfirmedDate(fx.deal, "other", "2026-12-09");
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });
	const sends: ContractDateWarningPushPayload[] = [];
	const sender: ContractDateWarningPushSender = {
		deliver: async (payload) => {
			sends.push(payload);
			return { status: "delivered" };
		},
	};
	const now = "2026-12-02T14:00:00Z";
	const gate = 1866;
	// Index order lets the second sweep insert after the first checks for conflicts.
	await fx.db.query(`
		create sequence warning_insert_order;
		grant usage on sequence warning_insert_order to engine;
		create function pause_first_warning_insert(warning_id uuid) returns uuid
		language plpgsql immutable as $$
		begin
			if nextval('warning_insert_order') = 1 then
				perform pg_advisory_xact_lock(${gate});
			end if;
			return warning_id;
		end $$;
		grant execute on function pause_first_warning_insert(uuid) to engine;
		alter table contract_date_warning drop constraint contract_date_warning_dedupe_key_key,
			drop constraint contract_date_warning_occurrence;
		create index warning_insert_gate on contract_date_warning (pause_first_warning_insert(id));
		alter table contract_date_warning add unique (dedupe_key),
			add constraint contract_date_warning_occurrence
				unique (critical_date_id, applicable_due_on, offset_days, owner_id);
		select pg_advisory_lock(${gate});
	`);
	const [paused, overlapping] = await Promise.allSettled([
		fx.runAt(now, sender),
		(async () => {
			try {
				const deadline = AbortSignal.timeout(15_000);
				while (!deadline.aborted) {
					const { rowCount } = await fx.db.query(`
						select from pg_locks where locktype = 'advisory' and not granted
							and pg_backend_pid() = any(pg_blocking_pids(pid))
					`);
					if (rowCount) return await fx.runAt(now, sender);
				}
				assert.fail("the first sweep did not wait at the index gate");
			} finally {
				await fx.db.query("select pg_advisory_unlock($1)", [gate]);
			}
		})(),
	]);
	if (overlapping.status === "rejected") throw overlapping.reason;
	if (paused.status === "rejected") throw paused.reason;
	assert.deepEqual(overlapping.value.sweep, { created: 1, existing: 0 });
	assert.deepEqual(paused.value.sweep, { created: 0, existing: 1 });
	const { rows } = await fx.db.query(
		"select id, push_state from contract_date_warning where critical_date_id = $1",
		[dateId],
	);
	assert.equal(sends.length, 1);
	assert.deepEqual(rows, [
		{ id: sends[0]?.warning_id, push_state: "delivered" },
	]);
});

test("confirmed warnings at three Central days use the same occurrence for immediate attention and push", async (t) => {
	const fx = await warningFixture(t);
	const urgent = await fx.addConfirmedDate(fx.deal, "loi_expiry", "2026-12-05");
	const longer = await fx.addConfirmedDate(fx.dealTwo, "other", "2026-12-06");
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });
	const [, current] = await fx.save(
		joeCaller,
		"preferences/contract-date-warnings",
		{},
		"GET",
	);
	const [saved] = await fx.save(
		joeCaller,
		"preferences/contract-date-warnings",
		{
			idempotency_key: randomUUID(),
			base_version: current.base_version,
			offsets: {
				option_notice: [30],
				lease_end: [90],
				loi_expiry: [3],
				other: [4],
			},
		},
	);
	assert.equal(saved, 200);
	await fx.db.query(
		"update contract_date_warning_preference set effective_from = '2026-12-01T00:00:00Z' where user_id = $1",
		[fx.partnerA],
	);
	const sends: ContractDateWarningPushPayload[] = [];
	const sender: ContractDateWarningPushSender = {
		deliver: async (payload) => {
			sends.push(payload);
			return { status: "delivered" };
		},
	};
	await Promise.all([
		fx.runAt("2026-12-02T14:00:00Z", sender),
		fx.runAt("2026-12-02T14:00:00Z", sender),
	]);
	await fx.runAt("2026-12-02T14:01:00Z", sender);
	assert.deepEqual(
		sends.map(({ critical_date_id }) => critical_date_id).sort(),
		[urgent, longer].sort(),
	);
	const { rows } = await fx.db.query(
		`
		select u.checklist_item_ref, u.held_until, a.tier
		from attention_release_assignment a join home_update u on u.id = a.source_id
		where a.recipient_id = $1
	`,
		[fx.partnerA],
	);
	assert.deepEqual(rows, [
		{
			checklist_item_ref: `contract-date-warning:${urgent}:3`,
			held_until: null,
			tier: 1,
		},
	]);
});

test("missed initial warnings catch up on today's schedule while keeping warning_on intact", async (t) => {
	const fx = await warningFixture(t);
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });
	const [, current] = await fx.save(
		joeCaller,
		"preferences/contract-date-warnings",
		{},
		"GET",
	);
	const [saved] = await fx.save(
		joeCaller,
		"preferences/contract-date-warnings",
		{
			idempotency_key: randomUUID(),
			base_version: current.base_version,
			offsets: INITIAL_WARNING_OFFSETS,
			delivery_time: "08:00",
			push_enabled: true,
		},
	);
	assert.equal(saved, 200);
	await fx.db.query(
		"update contract_date_warning_preference set effective_from = '2026-07-07T15:00:00Z' where user_id = $1",
		[fx.partnerA],
	);

	// other offset 7 -> warning_on = 2026-07-08 (after effective_from, missed by 2 days)
	const missedId = await fx.addConfirmedDate(fx.deal, "other", "2026-07-15");

	const delivered: ContractDateWarningPushPayload[] = [];
	const sender: ContractDateWarningPushSender = {
		deliver: async (payload) => {
			delivered.push(payload);
			return { status: "delivered" };
		},
	};

	// Before 8 AM Central on 2026-07-10: creates catch-up row scheduled for 8 AM today without pushing yet.
	const early = await fx.runAt("2026-07-10T12:00:00Z", sender);
	assert.equal(early.sweep.created, 1);
	assert.equal(early.push.delivered, 0);
	assert.equal(delivered.length, 0);

	const {
		rows: [stored],
	} = await fx.db.query<{
		id: string;
		warning_on: string;
		scheduled_for: Date;
	}>(
		"select id, warning_on::text, scheduled_for from contract_date_warning where critical_date_id = $1",
		[missedId],
	);
	assert.ok(stored);
	assert.equal(stored.warning_on, "2026-07-08");
	assert.equal(stored.scheduled_for.toISOString(), "2026-07-10T13:00:00.000Z");

	// At 8 AM Central on 2026-07-10: delivers push for the caught-up warning.
	const at8am = await fx.runAt("2026-07-10T13:00:00Z", sender);
	assert.equal(at8am.sweep.created, 0);
	assert.equal(at8am.push.delivered, 1);
	assert.equal(delivered.length, 1);
	assert.equal(delivered[0]?.critical_date_id, missedId);
	assert.equal(delivered[0]?.offset_days, 7);
	assert.equal(delivered[0]?.warning_on, "2026-07-08");
	assert.equal(delivered[0]?.scheduled_for, "2026-07-10T13:00:00.000Z");
	assert.equal(delivered[0]?.body, "Other is 5 days away");

	// Phone push alarm recheck treats the catch-up warning as current today and stale tomorrow.
	const currentToday = await nextTransaction(fx.writerUrl, "save", (tx) =>
		currentContractWarningPush(
			tx,
			stored.id,
			fx.partnerA,
			"2026-07-10T13:05:00Z",
		),
	);
	const currentTomorrow = await nextTransaction(fx.writerUrl, "save", (tx) =>
		currentContractWarningPush(
			tx,
			stored.id,
			fx.partnerA,
			"2026-07-11T13:05:00Z",
		),
	);
	assert.equal(currentToday, true);
	assert.equal(currentTomorrow, false);

	const calendar = await nextTransaction(fx.readerUrl, "read", (tx) =>
		readNextCalendarDates(tx, fx.partnerA, "2026-07-10T14:00:00Z"),
	);
	assert.ok("date_warnings" in calendar);
	assert.deepEqual(
		calendar.date_warnings.map((w) => [w.critical_date_id, w.warning_on]),
		[[missedId, "2026-07-08"]],
	);

	// Catch-up warning held past Central midnight rolls over to skipped_missed next day.
	await fx.setPushPreference(fx.partnerA, {
		pushToDevice: true,
		quietFrom: "00:00",
		quietUntil: "23:59",
	});
	const quietCatchUp = await fx.addConfirmedDate(
		fx.dealTwo,
		"other",
		"2026-07-16",
	);
	const quietDay = await fx.runAt("2026-07-10T14:00:00Z", sender);
	assert.equal(quietDay.sweep.created, 1);
	assert.equal(quietDay.push.held_quiet, 1);
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });
	const rollover = await fx.runAt("2026-07-11T14:00:00Z", sender);
	assert.equal(rollover.sweep.created, 0);
	assert.equal(rollover.push.skipped_missed, 1);
	assert.equal(rollover.push.delivered, 0);
	const {
		rows: [quietRow],
	} = await fx.db.query<{ push_state: string; push_error: string | null }>(
		"select push_state, push_error from contract_date_warning where critical_date_id = $1",
		[quietCatchUp],
	);
	assert.deepEqual(quietRow, {
		push_state: "skipped",
		push_error: "missed_day",
	});
});

test("multiple passed offsets catch up only the latest passed offset and stay idempotent across days", async (t) => {
	const fx = await warningFixture(t);
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });

	// lease_end offsets [365, 180, 90] due 2026-09-18 (100 days after 2026-06-10):
	// 365d = 2025-09-18 (passed), 180d = 2026-03-22 (passed), 90d = 2026-06-20 (future)
	const leaseId = await fx.addConfirmedDate(fx.deal, "lease_end", "2026-09-18");

	const delivered: ContractDateWarningPushPayload[] = [];
	const sender: ContractDateWarningPushSender = {
		deliver: async (payload) => {
			delivered.push(payload);
			return { status: "delivered" };
		},
	};

	const firstRun = await fx.runAt("2026-06-10T14:00:00Z", sender);
	assert.equal(firstRun.sweep.created, 1);
	assert.equal(firstRun.push.delivered, 1);
	assert.equal(delivered.length, 1);
	assert.equal(delivered[0]?.critical_date_id, leaseId);
	assert.equal(delivered[0]?.offset_days, 180);
	assert.equal(delivered[0]?.warning_on, "2026-03-22");
	assert.equal(delivered[0]?.scheduled_for, "2026-06-10T13:00:00.000Z");
	assert.equal(delivered[0]?.body, "Lease end is 100 days away");

	// Replays on the same day and subsequent days never duplicate 180d or resurrect 365d.
	const sameDayReplay = await fx.runAt("2026-06-10T15:00:00Z", sender);
	assert.equal(sameDayReplay.sweep.created, 0);
	assert.equal(sameDayReplay.push.delivered, 0);

	const nextDay = await fx.runAt("2026-06-11T14:00:00Z", sender);
	assert.equal(nextDay.sweep.created, 0);
	assert.equal(nextDay.push.delivered, 0);

	// Marking the caught-up warning read does not re-trigger it on later sweeps.
	const [, updatesBody] = await fx.save(joeCaller, "updates", {}, "GET");
	assert.ok(Array.isArray(updatesBody.updates));
	const caughtUp = updatesBody.updates.find(isArguments);
	assert.ok(caughtUp && typeof caughtUp.source_id === "string");
	const [readStatus] = await fx.save(joeCaller, "updates/read", {
		idempotency_key: randomUUID(),
		update_ids: [caughtUp.source_id],
	});
	assert.equal(readStatus, 200);

	const afterRead = await fx.runAt("2026-06-12T14:00:00Z", sender);
	assert.equal(afterRead.sweep.created, 0);
	assert.equal(afterRead.push.delivered, 0);
	const { rows: storedBefore90 } = await fx.db.query<{ offset_days: number }>(
		"select offset_days from contract_date_warning where critical_date_id = $1 order by offset_days",
		[leaseId],
	);
	assert.deepEqual(storedBefore90, [{ offset_days: 180 }]);

	// Future 90d offset fires normally on 2026-06-20.
	const at90Days = await fx.runAt("2026-06-20T14:00:00Z", sender);
	assert.equal(at90Days.sweep.created, 1);
	assert.equal(at90Days.push.delivered, 1);
	assert.equal(delivered.length, 2);
	assert.equal(delivered[1]?.offset_days, 90);
	assert.equal(delivered[1]?.warning_on, "2026-06-20");
	assert.equal(delivered[1]?.body, "Lease end is 90 days away");
});

test("past-due dates and pre-effective_from milestones do not flood while near-deadline fallback stays intact", async (t) => {
	const fx = await warningFixture(t);
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });
	const [, current] = await fx.save(
		joeCaller,
		"preferences/contract-date-warnings",
		{},
		"GET",
	);
	const [saved] = await fx.save(
		joeCaller,
		"preferences/contract-date-warnings",
		{
			idempotency_key: randomUUID(),
			base_version: current.base_version,
			offsets: INITIAL_WARNING_OFFSETS,
			delivery_time: "08:00",
			push_enabled: true,
		},
	);
	assert.equal(saved, 200);
	await fx.db.query(
		"update contract_date_warning_preference set effective_from = '2026-06-08T00:00:00Z' where user_id = $1",
		[fx.partnerA],
	);

	// Past-due dates (< 2026-06-10) must not generate warnings.
	await fx.addConfirmedDate(fx.deal, "other", "2026-06-05");
	await fx.addConfirmedDate(fx.deal, "lease_end", "2026-06-09");
	// Future date whose passed 30d offset (2026-06-05) fell before effective_from (2026-06-08).
	await fx.addConfirmedDate(fx.deal, "option_notice", "2026-07-05");
	// Near deadline (2 days away) whose offsets [365, 180, 90] all fell before effective_from -> fallback notice only.
	const nearLeaseEnd = await fx.addConfirmedDate(
		fx.deal,
		"lease_end",
		"2026-06-12",
	);

	const delivered: ContractDateWarningPushPayload[] = [];
	const sender: ContractDateWarningPushSender = {
		deliver: async (payload) => {
			delivered.push(payload);
			return { status: "delivered" };
		},
	};

	const run = await fx.runAt("2026-06-10T14:00:00Z", sender);
	assert.equal(run.sweep.created, 0);
	assert.equal(delivered.length, 0);
	const { rows: updates } = await fx.db.query<{ checklist_item_ref: string }>(
		"select checklist_item_ref from home_update order by checklist_item_ref",
	);
	assert.deepEqual(updates, [
		{ checklist_item_ref: `critical-date:${nearLeaseEnd}` },
	]);

	// Even with effective_from unset (Partner B), past-due dates never catch up, while due-today catches up.
	await fx.setPushPreference(fx.partnerB, { pushToDevice: true });
	await fx.db.query(`begin;
		set local engine.user_id = '${fx.partnerA}';
		update deal set owner_user_id = '${fx.partnerB}' where id = '${fx.dealTwo}';
		commit;`);
	await fx.addConfirmedDate(fx.dealTwo, "loi_expiry", "2026-06-09", dellCaller);
	const dueTodayId = await fx.addConfirmedDate(
		fx.dealTwo,
		"loi_expiry",
		"2026-06-10",
		dellCaller,
	);
	const todayRun = await fx.runAt("2026-06-10T14:00:00Z", sender);
	assert.equal(todayRun.sweep.created, 1);
	assert.equal(todayRun.push.delivered, 1);
	assert.equal(delivered.length, 1);
	assert.equal(delivered[0]?.critical_date_id, dueTodayId);
	assert.equal(delivered[0]?.offset_days, 1);
	assert.equal(delivered[0]?.warning_on, "2026-06-09");
	assert.equal(delivered[0]?.body, "LOI expiry is today");
});

test("catch-up warnings within 3 days of due are urgent and suppress the near-deadline fallback", async (t) => {
	const fx = await warningFixture(t);
	await fx.setPushPreference(fx.partnerA, { pushToDevice: true });
	await fx.setPushPreference(fx.partnerB, { pushToDevice: false });
	await fx.db.query(`begin;
		set local engine.user_id = '${fx.partnerA}';
		update deal set owner_user_id = '${fx.partnerB}' where id = '${fx.dealTwo}';
		commit;`);

	const otherNearId = await fx.addConfirmedDate(fx.deal, "other", "2026-06-12");
	const optionAt3Id = await fx.addConfirmedDate(
		fx.deal,
		"option_notice",
		"2026-06-13",
	);
	const otherAt4Id = await fx.addConfirmedDate(fx.deal, "other", "2026-06-14");
	const leaseEndSkippedId = await fx.addConfirmedDate(
		fx.dealTwo,
		"lease_end",
		"2026-06-12",
		dellCaller,
	);

	const delivered: ContractDateWarningPushPayload[] = [];
	const sender: ContractDateWarningPushSender = {
		deliver: async (payload) => {
			delivered.push(payload);
			return { status: "delivered" };
		},
	};

	const day1 = "2026-06-10T14:00:00Z";
	const firstRun = await fx.runAt(day1, sender);
	assert.equal(firstRun.sweep.created, 4);
	assert.equal(firstRun.push.delivered, 3);
	assert.equal(firstRun.push.skipped_opted_out, 1);
	assert.deepEqual(
		delivered.map((p) => [p.critical_date_id, p.offset_days, p.body]).sort(),
		[
			[optionAt3Id, 30, "Option notice is 3 days away"],
			[otherAt4Id, 7, "Other is 4 days away"],
			[otherNearId, 7, "Other is 2 days away"],
		].sort(),
	);

	const readUpdates = async () =>
		(
			await fx.db.query<{
				user_id: string;
				checklist_item_ref: string;
				what: string;
			}>(
				"select user_id, checklist_item_ref, what from home_update order by checklist_item_ref",
			)
		).rows;

	const readUrgentRefs = async (userId: string) =>
		(
			await fx.db.query<{ checklist_item_ref: string; tier: number }>(
				`select u.checklist_item_ref, a.tier
				from attention_release_assignment a
				join home_update u on u.id = a.source_id
				where a.recipient_id = $1
				order by u.checklist_item_ref`,
				[userId],
			)
		).rows;

	assert.deepEqual(
		await readUpdates(),
		[
			{
				user_id: fx.partnerB,
				checklist_item_ref: `contract-date-warning:${leaseEndSkippedId}:90`,
				what: "Lease end is 2 days away",
			},
			{
				user_id: fx.partnerA,
				checklist_item_ref: `contract-date-warning:${optionAt3Id}:30`,
				what: "Option notice is 3 days away",
			},
			{
				user_id: fx.partnerA,
				checklist_item_ref: `contract-date-warning:${otherAt4Id}:7`,
				what: "Other is 4 days away",
			},
			{
				user_id: fx.partnerA,
				checklist_item_ref: `contract-date-warning:${otherNearId}:7`,
				what: "Other is 2 days away",
			},
		].sort((a, b) => a.checklist_item_ref.localeCompare(b.checklist_item_ref)),
	);

	assert.deepEqual(
		await readUrgentRefs(fx.partnerA),
		[
			{
				checklist_item_ref: `contract-date-warning:${optionAt3Id}:30`,
				tier: 1,
			},
			{ checklist_item_ref: `contract-date-warning:${otherNearId}:7`, tier: 1 },
		].sort((a, b) => a.checklist_item_ref.localeCompare(b.checklist_item_ref)),
	);
	assert.deepEqual(await readUrgentRefs(fx.partnerB), [
		{
			checklist_item_ref: `contract-date-warning:${leaseEndSkippedId}:90`,
			tier: 1,
		},
	]);

	const releasedA = await nextPartnerRead(fx.readerUrl, joeCaller.user, (tx) =>
		readReleasedAttention(tx, fx.partnerA, day1, 1),
	);
	assert.equal(releasedA.length, 2);

	const replaySameDay = await fx.runAt("2026-06-10T15:00:00Z", sender);
	assert.equal(replaySameDay.sweep.created, 0);
	assert.equal(delivered.length, 3);
	assert.equal((await readUpdates()).length, 4);

	// Next day (2026-06-11): otherNearId (1d), optionAt3Id (2d), and leaseEndSkippedId (1d) stay covered;
	// otherAt4Id was caught up 4 days out so it now gets the near-deadline fallback at 3 days out.
	const nextDay = await fx.runAt("2026-06-11T14:00:00Z", sender);
	assert.equal(nextDay.sweep.created, 0);
	assert.equal(delivered.length, 3);
	assert.deepEqual(
		(await readUpdates()).map((row) => row.checklist_item_ref),
		[
			`contract-date-warning:${leaseEndSkippedId}:90`,
			`contract-date-warning:${optionAt3Id}:30`,
			`contract-date-warning:${otherAt4Id}:7`,
			`contract-date-warning:${otherNearId}:7`,
			`critical-date:${otherAt4Id}`,
		].sort(),
	);

	const dueDay = await fx.runAt("2026-06-12T14:00:00Z", sender);
	assert.equal(dueDay.sweep.created, 0);
	assert.equal(delivered.length, 3);
	assert.deepEqual(
		(await readUpdates()).map((row) => row.checklist_item_ref),
		[
			`contract-date-warning:${leaseEndSkippedId}:90`,
			`contract-date-warning:${optionAt3Id}:30`,
			`contract-date-warning:${otherAt4Id}:7`,
			`contract-date-warning:${otherNearId}:7`,
			`critical-date:${otherAt4Id}`,
		].sort(),
	);
});
