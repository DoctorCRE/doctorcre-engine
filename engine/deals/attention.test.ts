import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { nextPartnerRead, nextTransaction } from "../next-connection.ts";
import { copyTest } from "../test-copy.ts";
import { readNextBoard } from "./next-board.ts";
import { readNextDealDetail, readNextDealPage } from "./next-detail.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const joe = id(1);
const dell = id(2);
const clinic = id(3);
const broker = id(4);
const fresh = () => randomUUID();

const centralToday = () =>
	new Intl.DateTimeFormat("en-CA", {
		timeZone: "America/Chicago",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(new Date());

const addDays = (day: string, count: number) => {
	const [year, month, date] = day.split("-").map(Number);
	return new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, (date ?? 1) + count))
		.toISOString()
		.slice(0, 10);
};

const weekday = (day: string) => {
	const [year, month, date] = day.split("-").map(Number);
	const index = new Date(
		Date.UTC(year ?? 0, (month ?? 1) - 1, date ?? 1),
	).getUTCDay();
	return index === 0 ? 7 : index;
};

// The second Monday–Friday strictly after the email's Central day.
const secondWorkingDayAfter = (day: string) => {
	let cursor = day;
	let found = 0;
	while (found < 2) {
		cursor = addDays(cursor, 1);
		if (weekday(cursor) < 6) found += 1;
	}
	return cursor;
};

const at = (day: string) => `'${day} 12:00:00 America/Chicago'`;

const { db, setup, cleanup, connectionString } = copyTest();
const today = centralToday();

before(async () => {
	await setup();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into role (slug, label) values
			('client', 'Client'), ('client_contact', 'Client contact'),
			('listing_agent', 'Listing agent'), ('landlord_rep', 'Landlord rep');
		insert into phase (slug, label) values ('closed', 'Closed'), ('negotiation', 'Negotiation');
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Joe'), ('${dell}', 'person', 'Dell'),
			('${broker}', 'person', 'Example Broker');
		insert into party (id, kind, name, how_found) values
			('${clinic}', 'company', 'Example Clinic', 'referral');
		insert into party_role (party_id, role) values ('${clinic}', 'client');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into party_email (party_id, address, label) values
			('${joe}', 'joe@example.test', 'work'), ('${dell}', 'dell@example.test', 'work'),
			('${clinic}', 'clinic@example.test', 'work'), ('${broker}', 'broker@example.test', 'work');
		commit;`);
});
after(cleanup);

const runSql = async (text: string) => {
	try {
		await db.query(text);
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
};
const job = (text: string) =>
	runSql(
		`begin; select set_config('engine.job', 'old_system', true); ${text} commit;`,
	);
const asJoe = (text: string) =>
	runSql(`begin; select set_config('engine.job', '', true);
		select set_config('engine.user_id', '${joe}', true); ${text} commit;`);

async function deal(name: string, createdOn = today) {
	const dealId = fresh();
	await job(`insert into deal (id, name, owner_user_id, created_at) values
		('${dealId}', '${name}', '${joe}', ${at(createdOn)});
		insert into deal_party (deal_id, party_id, role) values
		('${dealId}', '${clinic}', 'client');`);
	return dealId;
}

async function step(
	dealId: string,
	dueOn: string,
	createdOn = today,
	resolution?: { kind: "done" | "cancelled"; on: string },
	owner = joe,
) {
	const stepId = fresh();
	const ending =
		resolution?.kind === "done"
			? `, resolution, done_at) values ('${stepId}', '${dealId}', '${owner}', 'Send the survey', '${dueOn}', ${at(createdOn)}, 'done', ${at(resolution.on)})`
			: resolution?.kind === "cancelled"
				? `, resolution, resolution_reason, resolved_at) values ('${stepId}', '${dealId}', '${owner}', 'Send the survey', '${dueOn}', ${at(createdOn)}, 'cancelled', 'Example stop', ${at(resolution.on)})`
				: `) values ('${stepId}', '${dealId}', '${owner}', 'Send the survey', '${dueOn}', ${at(createdOn)})`;
	await job(
		`insert into next_step (id, deal_id, owner_party_id, what, due_on, created_at ${ending};`,
	);
}

async function mail(
	dealId: string,
	on: string,
	sender: string,
	conversation: string | null,
) {
	const activityId = fresh();
	const thread = conversation === null ? "null" : `'${conversation}'`;
	await job(`insert into activity (id, kind, happened_at) values
		('${activityId}', 'email', ${at(on)});
		insert into email (activity_id, message_id, conversation_id, sender, subject, body) values
		('${activityId}', '<${activityId}@example.test>', ${thread}, '${sender}', 'Example survey', 'Please send the survey.');
		insert into activity_about (activity_id, deal_id) values ('${activityId}', '${dealId}');`);
	return activityId;
}

async function suggestion(dealId: string, createdAt: string) {
	const activityId = fresh();
	const proposalId = fresh();
	await job(`insert into activity (id, kind, happened_at) values
		('${activityId}', 'meeting', ${createdAt});
		insert into activity_about (activity_id, deal_id) values ('${activityId}', '${dealId}');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, created_at)
		values ('${proposalId}', 'next_step', '${activityId}', 'meeting', 'Example evidence', 'old_system',
			'${dealId}', 'Send the survey', ${createdAt});`);
	return proposalId;
}

async function seen(dealId: string) {
	const page = await nextTransaction(connectionString, "read", (tx) =>
		readNextDealDetail(tx, dealId),
	);
	assert.ok(!("error" in page));
	const board = await nextTransaction(connectionString, "read", (tx) =>
		readNextBoard(tx, { partner: "joe" }),
	);
	const card = board.deals.find((row) => row.id === dealId);
	if (card) assert.deepEqual(card.attention, page.attention);
	return {
		attention: page.attention,
		cardAttention: card?.card_attention,
		onBoard: card !== undefined,
		board,
	};
}

test("a late open step is the reason, and a due-today or checklist step is not", async () => {
	const late = await deal("Example late survey", addDays(today, -30));
	await step(late, addDays(today, -1), addDays(today, -20));
	await step(late, addDays(today, -3), addDays(today, -20), undefined, dell);
	const dueToday = await deal("Example due today");
	await step(dueToday, today);
	const checklist = await deal("Example checklist only");
	await step(checklist, addDays(today, 7));
	await job(`insert into next_step (deal_id, what, item_title, source_ref, due_on) values
		('${checklist}', 'Send the survey', 'Send survey', 'Example checklist', '${addDays(today, -2)}');`);
	const parked = await deal("Example parked late", addDays(today, -30));
	await step(parked, addDays(today, -2), addDays(today, -20));
	await asJoe(
		`update deal set parking_reason = 'other' where id = '${parked}';`,
	);
	const ended = await deal("Example ended late", addDays(today, -30));
	await step(ended, addDays(today, -2), addDays(today, -20));
	await job(`insert into deal_phase_change (deal_id, happened_at, phase) values
		('${ended}', now(), 'closed');`);

	const lateSeen = await seen(late);
	assert.deepEqual(lateSeen.attention, {
		reason: "Late step",
		since: addDays(today, -2),
	});
	assert.equal(lateSeen.onBoard, true);
	assert.equal(lateSeen.cardAttention, null);
	assert.equal((await seen(dueToday)).attention, null);
	assert.equal((await seen(checklist)).attention, null);
	const parkedSeen = await seen(parked);
	assert.equal(parkedSeen.attention, null);
	assert.equal(parkedSeen.onBoard, true);
	const endedSeen = await seen(ended);
	assert.equal(endedSeen.attention, null);
	assert.equal(endedSeen.onBoard, false);
});

test("a critical date inside 7 days is the reason, and a later or dropped one is not", async () => {
	const soon = await deal("Example date soon");
	await step(soon, addDays(today, 14));
	await job(`insert into critical_date (deal_id, kind, due_on, source) values
		('${soon}', 'loi_expiry', '${addDays(today, 7)}', 'Example lease'),
		('${soon}', 'lease_end', '${addDays(today, 3)}', 'Example lease');`);
	const later = await deal("Example date later");
	await step(later, addDays(today, 14));
	const dropped = fresh();
	await job(`insert into critical_date (id, deal_id, kind, due_on, source) values
		('${dropped}', '${later}', 'loi_expiry', '${addDays(today, -1)}', 'Example lease'),
		(gen_random_uuid(), '${later}', 'lease_end', '${addDays(today, 8)}', 'Example lease');`);
	await asJoe(
		`update critical_date set status = 'dropped', resolution_reason = 'Example drop' where id = '${dropped}';`,
	);

	const soonSeen = await seen(soon);
	assert.deepEqual(soonSeen.attention, {
		reason: "Date due within 7d",
		since: addDays(today, -4),
	});
	assert.equal(soonSeen.cardAttention?.label, "Date in 3d");
	const laterSeen = await seen(later);
	assert.equal(laterSeen.attention, null);
	assert.equal(laterSeen.cardAttention, null);
});

test("a passed critical date has passed: no date attention, while a late step still counts", async () => {
	const kinds = [
		"lease_commencement",
		"rent_start",
		"lease_end",
		"loi_expiry",
		"option_notice",
		"due_diligence",
	];
	const passed = await deal("Example passed dates");
	await step(passed, addDays(today, 14));
	const late = await deal("Example passed dates and a late step");
	await step(late, addDays(today, -2));
	for (const id of [passed, late]) {
		await job(`insert into critical_date (deal_id, kind, due_on, source) values
			${kinds.map((kind, n) => `('${id}', '${kind}', '${addDays(today, -1 - n)}', 'Example lease')`).join(",\n")};`);
		await asJoe(
			`update critical_date set status = 'open' where deal_id = '${id}';`,
		);
	}

	const passedSeen = await seen(passed);
	assert.equal(passedSeen.attention, null);
	assert.equal(passedSeen.cardAttention, null);
	const lateSeen = await seen(late);
	assert.deepEqual(lateSeen.attention, {
		reason: "Late step",
		since: addDays(today, -1),
	});
	assert.equal(lateSeen.cardAttention, null);
});

test("a deal with no step and no suggestion is not flagged as Needs attention", async () => {
	const bare = await deal("Example no step");
	const finished = await deal("Example finished step", addDays(today, -30));
	await step(finished, addDays(today, -10), addDays(today, -20), {
		kind: "done",
		on: addDays(today, -4),
	});
	const cancelled = await deal("Example cancelled step", addDays(today, -30));
	await step(cancelled, addDays(today, -10), addDays(today, -20), {
		kind: "cancelled",
		on: addDays(today, -3),
	});
	const covered = await deal("Example has a step");
	await step(covered, addDays(today, 7));

	const bareSeen = await seen(bare);
	assert.equal(bareSeen.attention, null);
	assert.equal(bareSeen.cardAttention, null);
	assert.equal((await seen(finished)).attention, null);
	assert.equal((await seen(cancelled)).attention, null);
	assert.equal((await seen(covered)).attention, null);
});

test("the deal page opens the overdue message with only the reader's own reply draft", async () => {
	const dealId = await deal("Example overdue reply");
	const sentOn = addDays(today, -8);
	const answered = await mail(
		dealId,
		addDays(sentOn, -2),
		"clinic@example.test",
		"example-answered",
	);
	const answer = await mail(
		dealId,
		addDays(sentOn, -1),
		"joe@example.test",
		"example-answered",
	);
	const waiting = await mail(
		dealId,
		sentOn,
		"clinic@example.test",
		"example-waiting",
	);
	const draftId = fresh();
	await job(`
		insert into email_mailbox (activity_id, user_id) values
			('${answered}', '${joe}'), ('${answer}', '${joe}'), ('${waiting}', '${joe}'), ('${waiting}', '${dell}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, evidence, subject, body)
		values ('${draftId}', '${waiting}', '${joe}', 'old_system', 'Example evidence', 'Example reply', 'Example private Joe draft');
	`);
	const read = (viewer: string) =>
		nextPartnerRead(connectionString, viewer, async (tx, user) => {
			assert.ok(user);
			const page = await readNextDealPage(tx, dealId, user);
			assert.ok(!("error" in page));
			assert.doesNotMatch(JSON.stringify(page), /Example private Joe draft/);
			return page.unanswered_email;
		});
	assert.partialDeepStrictEqual(await read("joe"), {
		activity_id: waiting,
		draft_id: draftId,
	});
	assert.partialDeepStrictEqual(await read("dell"), {
		activity_id: waiting,
		draft_id: null,
	});
	await job(
		`delete from email_mailbox where activity_id = '${waiting}' and user_id = '${dell}';`,
	);
	assert.equal(await read("dell"), null);
});

test("an unanswered client or broker email waits two working days", async () => {
	const sentOn = addDays(today, -7);
	const since = secondWorkingDayAfter(sentOn);
	assert.ok(since <= today);
	const waiting = await deal("Example waiting email");
	await step(waiting, addDays(today, 7));
	await mail(waiting, sentOn, "clinic@example.test", "example-thread");
	const fromBroker = await deal("Example broker email");
	await step(fromBroker, addDays(today, 7));
	await job(`insert into deal_party (deal_id, party_id, role) values
		('${fromBroker}', '${broker}', 'listing_agent');`);
	await mail(fromBroker, sentOn, "broker@example.test", "broker-thread");
	const freshMail = await deal("Example fresh email");
	await step(freshMail, addDays(today, 7));
	await mail(freshMail, today, "clinic@example.test", "fresh-thread");
	const stranger = await deal("Example stranger email");
	await step(stranger, addDays(today, 7));
	await mail(stranger, sentOn, "stranger@example.test", "stranger-thread");
	const answered = await deal("Example answered email");
	await step(answered, addDays(today, 7));
	await mail(answered, sentOn, "clinic@example.test", "answered-thread");
	await mail(
		answered,
		addDays(sentOn, 1),
		"dell@example.test",
		"answered-thread",
	);
	const otherThread = await deal("Example other thread");
	await step(otherThread, addDays(today, 7));
	await mail(otherThread, sentOn, "clinic@example.test", "client-thread");
	await mail(
		otherThread,
		addDays(sentOn, 1),
		"dell@example.test",
		"partner-thread",
	);
	const noThread = await deal("Example no thread");
	await step(noThread, addDays(today, 7));
	await mail(noThread, sentOn, "clinic@example.test", null);
	await mail(noThread, addDays(sentOn, 1), "dell@example.test", "some-thread");
	const stillOpen = await deal("Example open no thread");
	await step(stillOpen, addDays(today, 7));
	await mail(stillOpen, sentOn, "clinic@example.test", null);

	const expected = {
		reason: "Email unanswered · 2d",
		since,
	};
	assert.deepEqual((await seen(waiting)).attention, expected);
	assert.deepEqual((await seen(fromBroker)).attention, expected);
	assert.deepEqual((await seen(otherThread)).attention, expected);
	assert.deepEqual((await seen(stillOpen)).attention, expected);
	for (const id of [freshMail, stranger, answered, noThread]) {
		const result = await seen(id);
		assert.equal(result.attention, null);
		assert.equal(result.cardAttention, null);
	}
});

test("a waiting suggestion does not flag Needs attention on its own", async () => {
	const waited = await deal("Example old suggestion");
	await suggestion(waited, at(addDays(today, -2)));
	const recent = await deal("Example new suggestion");
	await suggestion(recent, at(addDays(today, -1)));

	const waitedSeen = await seen(waited);
	assert.equal(waitedSeen.attention, null);
	assert.equal(waitedSeen.cardAttention, null);
	assert.equal((await seen(recent)).attention, null);
});

test("both partners see late-step attention consistently while waiting suggestions stay unflagged", async () => {
	const beforeMidnight = await deal("Example suggestion before midnight");
	const afterMidnight = await deal("Example suggestion after midnight");
	const lateStep = await deal("Example suggestion with late step");
	const midnight = "'2024-03-10T06:00:00Z'";
	await suggestion(beforeMidnight, midnight);
	await suggestion(beforeMidnight, "'2024-03-10T05:59:59Z'");
	await suggestion(afterMidnight, midnight);
	const dismissed = await suggestion(afterMidnight, "'2024-03-01T18:00:00Z'");
	await asJoe(
		`update proposal set status = 'dismissed' where id = '${dismissed}';`,
	);
	await suggestion(lateStep, midnight);
	await step(lateStep, "2024-03-01");

	const expected = [
		[beforeMidnight, null],
		[afterMidnight, null],
		[lateStep, { reason: "Late step", since: "2024-03-02" }],
	] as const;
	for (const partner of ["joe", "dell"]) {
		await nextPartnerRead(connectionString, partner, async (tx, viewer) => {
			assert.equal(viewer, partner === "joe" ? joe : dell);
			const board = await readNextBoard(tx, { partner });
			for (const [id, attention] of expected) {
				assert.deepEqual(
					board.deals.find((deal) => deal.id === id)?.attention,
					attention,
				);
				const page = await readNextDealDetail(tx, id);
				assert.ok(!("error" in page));
				assert.deepEqual(page.attention, attention);
			}
		});
	}
});

test("fourteen quiet days does not flag Needs attention while a late step still sorts first", async () => {
	const quiet = await deal("Example Zebra quiet", addDays(today, -30));
	await step(quiet, addDays(today, 7), addDays(today, -30));
	const activityId = fresh();
	await job(`insert into activity (id, kind, happened_at, summary) values
		('${activityId}', 'note', ${at(addDays(today, -14))}, 'Example note');
		insert into activity_about (activity_id, deal_id) values ('${activityId}', '${quiet}');`);
	const late = await deal("Example Zebra late", addDays(today, -30));
	await step(late, addDays(today, -2), addDays(today, -30));
	const calm = await deal("Example Alpha calm");
	await step(calm, addDays(today, 7));

	const quietSeen = await seen(quiet);
	assert.equal(quietSeen.attention, null);
	assert.equal(quietSeen.cardAttention, null);
	assert.equal((await seen(late)).attention?.reason, "Late step");
	const board = await nextTransaction(connectionString, "read", (tx) =>
		readNextBoard(tx, { partner: "joe" }),
	);
	const lateAt = board.deals.findIndex((row) => row.id === late);
	const calmAt = board.deals.findIndex((row) => row.id === calm);
	assert.ok(lateAt >= 0 && calmAt > lateAt);
});

test("only overdue unpaid invoices need attention, after open-deal urgency reasons", async () => {
	const open = await deal("Example open installments");
	const late = await deal("Example late installments", addDays(today, -20));
	await step(open, today);
	await step(late, addDays(today, -2), addDays(today, -20));
	const sent = addDays(today, -10);
	await job(`insert into commission (deal_id) values ('${open}'), ('${late}');
		insert into commission_payment (deal_id, amount, invoiced_on, due_on, received_on) values
			('${open}', 10, '${sent}', null, null),
			('${open}', 20, '${sent}', '${today}', null),
			('${open}', 30, '${sent}', '${addDays(today, 1)}', null),
			('${open}', 40, '${sent}', '${addDays(today, -5)}', '${today}'),
			('${open}', 50, null, '${addDays(today, -5)}', null);
		delete from deal_invoice where deal_id = '${open}';`);
	const clear = await seen(open);
	assert.equal(clear.onBoard, true);
	assert.equal(clear.attention, null);

	await job(`insert into commission_payment (deal_id, amount, invoiced_on, due_on) values
			('${open}', 60, '${sent}', '${addDays(today, -1)}'),
			('${open}', 70, '${sent}', '${addDays(today, -3)}'),
			('${late}', 80, '${sent}', '${addDays(today, -1)}');
		delete from deal_invoice where deal_id in ('${open}', '${late}');`);
	const overdue = await seen(open);
	assert.deepEqual(overdue.attention, {
		reason: "Invoice overdue",
		since: addDays(today, -2),
	});
	assert.equal(overdue.cardAttention, null);
	assert.equal((await seen(late)).attention?.reason, "Late step");
});

test("a closed-won deal shows its overdue invoice until payment, ignoring late steps and undated invoices", async () => {
	const won = await deal("Example invoiced installments");
	const sent = addDays(today, -10);
	const due = addDays(today, -1);
	await step(won, due);
	await job(`insert into commission (deal_id) values ('${won}');
		insert into commission_payment (deal_id, amount, invoiced_on, due_on) values
			('${won}', 20, '${sent}', '${due}'),
			('${won}', 30, '${sent}', null);`);

	const overdue = await seen(won);
	assert.equal(overdue.onBoard, false);
	assert.deepEqual(overdue.attention, {
		reason: "Invoice overdue",
		since: today,
	});

	await job(`update commission_payment set received_on = '${today}'
		where deal_id = '${won}' and due_on is not null;`);
	assert.equal((await seen(won)).attention, null);
});

test("a hand-set flag is not the deal's attention", async () => {
	const flagged = await deal("Example flagged");
	await step(flagged, addDays(today, 7));
	await asJoe(
		`update deal set needs_attention = true where id = '${flagged}';`,
	);
	const { rows } = await db.query<{ needs_attention: boolean }>(
		"select needs_attention from deal where id = $1",
		[flagged],
	);
	assert.equal(rows[0]?.needs_attention, true);
	assert.equal((await seen(flagged)).attention, null);
});

test("an invoiced deal with a late step answers null", async () => {
	const invoiced = await deal("Example invoiced late", addDays(today, -30));
	await step(invoiced, addDays(today, -2), addDays(today, -20));
	await job(`insert into imported_deal_invoiced (deal_id, invoiced_on) values
		('${invoiced}', '${today}');`);

	const result = await seen(invoiced);
	assert.equal(result.attention, null);
	assert.equal(result.onBoard, false);
});

test("imported history that ends a deal answers null", async () => {
	const ended = await deal("Example imported ended", addDays(today, -30));
	await step(ended, addDays(today, -2), addDays(today, -20));
	const happened = "2020-01-15 15:00:00+00";
	await job(`insert into deal_phase_change (deal_id, happened_at, phase) values
		('${ended}', '${happened}', 'negotiation');
		insert into imported_deal_board (deal_id, phase, phase_at, outcome, closed_on) values
		('${ended}', 'closed', '${happened}', 'won', '2020-01-15');`);

	const result = await seen(ended);
	assert.equal(result.attention, null);
	assert.equal(result.onBoard, false);
});

test("the first matching rule wins when two rules match", async () => {
	const lateAndDated = await deal(
		"Example late and dated",
		addDays(today, -30),
	);
	await step(lateAndDated, addDays(today, -1), addDays(today, -20));
	await job(`insert into critical_date (deal_id, kind, due_on, source) values
		('${lateAndDated}', 'loi_expiry', '${addDays(today, 1)}', 'Example lease');`);
	const dateAndMail = await deal("Example date and unanswered mail");
	await step(dateAndMail, addDays(today, 14));
	await job(`insert into critical_date (deal_id, kind, due_on, source) values
		('${dateAndMail}', 'loi_expiry', '${addDays(today, 2)}', 'Example lease');`);
	await mail(
		dateAndMail,
		addDays(today, -7),
		"clinic@example.test",
		"priority-thread",
	);

	assert.deepEqual((await seen(lateAndDated)).attention, {
		reason: "Late step",
		since: today,
	});
	assert.deepEqual((await seen(dateAndMail)).attention, {
		reason: "Date due within 7d",
		since: addDays(today, -5),
	});
});

const urgentDates = [
	{ offset: 7, label: "Date in 7d" },
	{ offset: 3, label: "Date in 3d" },
	{ offset: 0, label: "Date today" },
];

for (const { offset, label } of urgentDates) {
	test(`the board shows ${label} ahead of an unanswered email and a late step`, async () => {
		const id = await deal(`Example ${label} and unanswered mail`);
		const due = addDays(today, offset);
		await step(id, addDays(today, -1));
		await mail(id, addDays(today, -7), "clinic@example.test", "example-date");
		await job(`insert into critical_date (deal_id, kind, due_on, source) values
			('${id}', 'loi_expiry', '${due}', 'Example lease');`);

		const result = await seen(id);
		assert.equal(result.attention?.reason, "Late step");
		assert.deepEqual(result.cardAttention, {
			label,
			reason: `Critical date due ${due}.`,
		});
	});
}

for (const { sender, role } of [
	{ sender: "clinic@example.test", role: "client" },
	{ sender: "broker@example.test", role: "listing_agent" },
]) {
	test(`the board shows Reply due for a ${role} email despite a late step`, async () => {
		const id = await deal(`Example late step and unanswered ${role} mail`);
		await step(id, addDays(today, -1));
		await job(`insert into deal_party (deal_id, party_id, role) values
			('${id}', '${broker}', 'listing_agent');
			insert into critical_date (deal_id, kind, due_on, source) values
			('${id}', 'loi_expiry', '${addDays(today, 8)}', 'Example lease');`);
		await mail(id, addDays(today, -7), sender, "example-reply");

		const result = await seen(id);
		assert.equal(result.attention?.reason, "Late step");
		assert.deepEqual(result.cardAttention, {
			label: "Reply due",
			reason: "Email unanswered · 2d",
		});
	});
}

test("the board distinguishes a proposed document date and retires its pill on replacement", async () => {
	const id = await deal("Example filed terms");
	await step(id, addDays(today, 14));
	const file = fresh();
	await job(`insert into document_kind values ('loi','LOI') on conflict do nothing;
		insert into document (id,deal_id,name,r2_key,content_type,sha256,bytes,kind)
		values ('${file}','${id}','Example terms.pdf','example/terms','application/pdf',repeat('a',64),42,'loi');
		insert into critical_date (deal_id,document_id,kind,due_on,source)
		values ('${id}','${file}','loi_expiry','${today}','Filed document');`);
	const initial = await seen(id);
	assert.equal(initial.cardAttention?.label, "Date proposed");
	assert.equal(initial.attention, null);
	await job(`insert into document (deal_id,name,r2_key,content_type,sha256,bytes,kind,version,supersedes_id)
		values ('${id}','Example replacement.pdf','example/replacement','application/pdf',repeat('b',64),42,'loi',2,'${file}');`);
	const replaced = await seen(id);
	assert.equal(replaced.cardAttention, null);
	assert.equal(replaced.attention, null);
});

test("only actionable partner urgency flags Needs attention, identically across board and deal detail", async () => {
	const stepless = await deal("Example stepless deal", addDays(today, -10));
	const waitingSuggestion = await deal(
		"Example waiting suggestion",
		addDays(today, -10),
	);
	await step(waitingSuggestion, addDays(today, 14));
	await suggestion(waitingSuggestion, at(addDays(today, -3)));
	const quietDeal = await deal("Example quiet deal", addDays(today, -30));
	await step(quietDeal, addDays(today, 14), addDays(today, -30));
	const quietNote = fresh();
	await job(`insert into activity (id, kind, happened_at, summary) values
		('${quietNote}', 'note', ${at(addDays(today, -20))}, 'Example quiet note');
		insert into activity_about (activity_id, deal_id) values ('${quietNote}', '${quietDeal}');`);

	const lateDeal = await deal("Example actionable late step");
	await step(lateDeal, addDays(today, -2));
	const dateDeal = await deal("Example actionable date soon");
	await step(dateDeal, addDays(today, 14));
	await job(`insert into critical_date (deal_id, kind, due_on, source) values
		('${dateDeal}', 'loi_expiry', '${addDays(today, 4)}', 'Example lease');`);
	const mailDeal = await deal("Example actionable unanswered email");
	await step(mailDeal, addDays(today, 14));
	await mail(
		mailDeal,
		addDays(today, -7),
		"clinic@example.test",
		"actionable-thread",
	);

	assert.equal((await seen(stepless)).attention, null);
	assert.equal((await seen(waitingSuggestion)).attention, null);
	assert.equal((await seen(quietDeal)).attention, null);
	assert.equal((await seen(lateDeal)).attention?.reason, "Late step");
	assert.equal((await seen(dateDeal)).attention?.reason, "Date due within 7d");
	assert.equal(
		(await seen(mailDeal)).attention?.reason,
		"Email unanswered · 2d",
	);
});
