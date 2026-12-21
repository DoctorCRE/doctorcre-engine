import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { MeetingPrepBrief } from "../shared/home.ts";
import { readHomeInbox } from "./home-inbox.ts";
import { readHomeToday } from "./home-today.ts";
import { doorTest } from "./test-door.ts";
import { readWithPlans } from "./test-read-plan.ts";

const { db, setup, cleanup, readerUrl } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const joe = id(1);
const dell = id(2);
const deal = id(7);
const quietDeal = id(8);
const parkedDeal = id(9);
const pausedDeal = id(11);
const deadDeal = id(12);
const genericDeal = id(15);
const checkIn = id(21);
const quietStep = id(22);
const callFollowUp = id(23);
const parkedStep = id(24);
const partnerNote = "Confirm the corner suite has two exam rooms.";

// Central time in January is UTC-6.
const central = (day: string, time: string) =>
	new Date(`2026-01-${day}T${time}:00-06:00`).toISOString();
const meeting = (
	day: string,
	from: string,
	to: string,
	title: string,
	key: string,
	attendees = [{ name: "Pat Contact", email: "pat.contact@example.test" }],
) => ({
	key,
	start: central(day, from),
	end: central(day, to),
	title,
	location: "Example Suite 100",
	organizer: { name: "Example Partner", email: "partner@example.test" },
	attendees,
});
const morning = meeting(
	"13",
	"09:00",
	"10:00",
	"Morning planning",
	"a000000000000001",
	[],
);
const evening = meeting(
	"13",
	"17:00",
	"18:30",
	"Evening walkthrough",
	"a000000000000002",
	[],
);
const visit = meeting(
	"14",
	"10:00",
	"11:00",
	"Example Dental site visit",
	"a000000000000003",
);
const intro = meeting(
	"07",
	"13:00",
	"13:30",
	"Intro call with Pat Contact",
	"a000000000000004",
);
const dellVisit = { ...visit, key: "b000000000000003" };
// Sam works on both deals, so this meeting preps neither.
const shared = meeting(
	"15",
	"09:00",
	"09:30",
	"Vendor check-in",
	"a000000000000005",
	[{ name: "Sam Shared", email: "sam.shared@example.test" }],
);

const agenda = (observedAt: string, ...items: object[]) =>
	JSON.stringify({
		schema: "carr-calendar-agenda.v1",
		observed_at: observedAt,
		warnings: [],
		follow_up_reviews: [],
		items,
	});
async function storeAgendaObservedAt(
	user: string,
	observedAt: string,
	...items: object[]
) {
	await db.query(
		"begin; select set_config('engine.job', 'mail_capture', true)",
	);
	await db.query(
		`insert into calendar_agenda (user_id, observed_at, snapshot) values ($1, $2, $3)
		on conflict (user_id) do update set snapshot = excluded.snapshot`,
		[user, observedAt, agenda(observedAt, ...items)],
	);
	await db.query("commit");
}
const storeAgenda = (user: string, ...items: object[]) =>
	storeAgendaObservedAt(user, central("13", "08:00"), ...items);

before(async () => {
	await setup();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into role (slug, label) values ('client', 'Client'), ('vendor', 'Vendor');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into phase (slug, label) values ('touring', 'Touring');
		insert into party (id, kind, name, how_found) values ('${joe}', 'person', 'Example Partner One', null),
			('${dell}', 'person', 'Example Partner Two', null), ('${id(3)}', 'company', 'Example Dental', 'referral'),
			('${id(4)}', 'person', 'Pat Contact', null), ('${id(5)}', 'company', 'Quiet Clinic', 'referral'),
			('${id(6)}', 'person', 'Sam Shared', null);
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into party_email (party_id, address, label) values ('${id(4)}', 'pat.contact@example.test', 'work'),
			('${id(6)}', 'sam.shared@example.test', 'work'), ('${joe}', 'partner@example.test', 'work');
		insert into party_company (person_id, company_id) values ('${id(4)}', '${id(3)}');
		insert into party_role (party_id, role, stage) values ('${id(3)}', 'client', null), ('${id(5)}', 'client', null);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Dental, Springfield', '${joe}'),
			('${quietDeal}', 'Quiet Clinic, Austin', '${joe}');
		select set_config('engine.user_id', '${joe}', true);
		insert into deal (id, name, owner_user_id, parking_reason) values
			('${parkedDeal}', 'Example Dental, Shelbyville', '${joe}', 'client_paused');
		insert into deal_party (deal_id, party_id, role) values ('${parkedDeal}', '${id(3)}', 'client');
		insert into party_role (party_id, role, stage) values ('${id(6)}', 'vendor', null);
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${id(3)}', 'client'), ('${quietDeal}', '${id(5)}', 'client'),
			('${deal}', '${id(6)}', 'vendor'), ('${quietDeal}', '${id(6)}', 'vendor');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${deal}', '2026-01-02', 'touring');
		insert into commission (deal_id, expected) values ('${deal}', 25000.5);
		insert into space_need (id, deal_id, name, created_at, min_sf, max_sf) values
			('${id(61)}', '${deal}', 'Earlier tie', '2026-01-02', 1200, 2000),
			('${id(62)}', '${deal}', 'Selected range', '2026-01-02', null, 2750.5),
			('${id(63)}', '${deal}', 'Unspecified size', '2026-01-03', null, null);
		insert into party_email (party_id, address, label) values ('${id(5)}', 'quiet@example.test', 'work');
		insert into property (id, address, name) values ('${id(10)}', '100 Example Way', 'Example Plaza');
		insert into deal_property (deal_id, property_id) values ('${deal}', '${id(10)}');
		insert into tour_plan (id, deal_id, planned_on) values ('${id(30)}', '${deal}', '2026-01-08');
		insert into tour_stop (tour_plan_id, property_id, position) values ('${id(30)}', '${id(10)}', 1);
		insert into property (id, address, name) values ('${id(13)}', '2200 Willow Bend Ave', null),
			('${id(14)}', '410 Cedar Crest Dr', null);
		insert into deal_property (deal_id, property_id) values ('${quietDeal}', '${id(13)}');
		insert into tour_plan (id, deal_id, planned_on) values ('${id(31)}', '${quietDeal}', '2026-01-14');
		insert into tour_stop (tour_plan_id, property_id, position) values ('${id(31)}', '${id(14)}', 1);
		insert into property (id, address, name) values ('${id(18)}', '77 Birch Hollow Ln', null),
			('${id(19)}', '88 Aspen Ridge Rd', null);
		insert into tour_plan (id, deal_id, planned_on) values
			('${id(32)}', '${quietDeal}', '2026-01-14'), ('${id(33)}', '${quietDeal}', '2026-01-05');
		insert into tour_stop (tour_plan_id, property_id, position) values ('${id(32)}', '${id(18)}', 1),
			('${id(33)}', '${id(19)}', 1);
		update tour_plan set cancelled_at = '2026-01-12' where id = '${id(32)}';
		insert into phase (slug, label) values ('dead', 'Dead');
		insert into party (id, kind, name, how_found) values ('${id(16)}', 'company', 'Juniper Orthodontics', 'referral'),
			('${id(17)}', 'company', 'Larkspur Pediatrics', 'referral');
		insert into party_role (party_id, role, stage) values ('${id(16)}', 'client', null), ('${id(17)}', 'client', null);
		insert into deal (id, name, owner_user_id, parking_reason) values
			('${pausedDeal}', 'Juniper Orthodontics, Austin', '${joe}', 'client_paused'),
			('${deadDeal}', 'Larkspur Pediatrics, Austin', '${joe}', null),
			('${genericDeal}', 'Dental Office Lease', '${joe}', null);
		insert into party (id, kind, name, how_found) values ('${id(25)}', 'person', 'Jamie Call', 'referral');
		insert into party_role (party_id, role, stage) values ('${id(25)}', 'client', null);
		insert into deal_party (deal_id, party_id, role) values ('${pausedDeal}', '${id(16)}', 'client'),
			('${deadDeal}', '${id(17)}', 'client'), ('${genericDeal}', '${id(25)}', 'client');
		insert into property (id, address, name) values ('${id(26)}', '123 Main St, Austin, TX', 'Oakwood Plaza'),
			('${id(27)}', '456 Oak Ave, Fort Worth TX 76102', null);
		insert into deal_property (deal_id, property_id) values ('${genericDeal}', '${id(26)}'), ('${genericDeal}', '${id(27)}');
		insert into deal_phase_change (deal_id, happened_at, phase, reason) values ('${deadDeal}', '2026-01-02', 'dead', 'Example lost reason');
		insert into activity (id, kind, happened_at, summary) values
			('${id(40)}', 'email', '2026-01-12T15:00:00Z', null), ('${id(41)}', 'email', '2026-01-12T16:00:00Z', null),
			('${id(45)}', 'call', '2026-01-11T18:00:00Z', 'Pat Contact wants two exam rooms more than the last suite.'),
			('${id(46)}', 'note', '2026-01-12T14:00:00Z', 'Example old system note');
		alter table activity disable trigger stamp_change;
		insert into activity (id, kind, happened_at, summary, changed_by_user_id, changed_at)
		values ('${id(47)}', 'note', '2026-01-12T15:00:00Z', 'Example attributed import', '${joe}', now());
		alter table activity enable trigger stamp_change;
		set local engine.job = 'mail_capture';
		insert into activity (id, kind, happened_at, summary)
		values ('${id(48)}', 'note', '2026-01-12T16:00:00Z', 'Links from matched email');
		set local engine.job = 'agent';
		insert into activity (id, kind, happened_at, summary)
		values ('${id(49)}', 'note', '2026-01-12T17:00:00Z', 'Example agent note');
		set local engine.job = '';
		insert into activity (id, kind, happened_at, summary) values
			('${id(42)}', 'note', '2026-01-09T15:00:00Z', '${partnerNote}'),
			('${id(43)}', 'note', '2026-01-10T15:00:00Z', '${partnerNote}'),
			('${id(44)}', 'note', '2026-01-11T15:00:00Z', '${partnerNote}');
		set local engine.job = 'old_system';
		insert into email (activity_id, message_id, sender, subject, body) values
			('${id(40)}', 'joe-mail@example.test', 'pat.contact@example.test', 'Suite questions', 'Can we see the plan?'),
			('${id(41)}', 'dell-mail@example.test', 'pat.contact@example.test', 'Private pricing', 'Only for Dell.');
		insert into email_mailbox (activity_id, user_id) values ('${id(40)}', '${joe}'), ('${id(41)}', '${dell}');
		insert into email_summary (activity_id, source_activity_id, source_hash, generator_version, status, text, provenance, recorded_at)
		values ('${id(40)}', '${id(40)}', 'sha256:' || repeat('a', 64), 'example.v1', 'available',
				'Pat Contact asked for the suite floor plan.', '{}', '2026-01-12T15:05:00Z'),
			('${id(41)}', '${id(41)}', 'sha256:' || repeat('b', 64), 'example.v1', 'available',
				'Pat Contact shared a private budget with Dell.', '{}', '2026-01-12T16:05:00Z');
		insert into activity_about (activity_id, deal_id)
		select unnest(array[${[40, 41, 42, 43, 44, 45, 46, 47, 48, 49].map((n) => `'${id(n)}'`).join(", ")}]::uuid[]), '${deal}';
		insert into next_step (id, deal_id, owner_party_id, what, due_on, call_activity_id, call_evidence_quote) values
			('${checkIn}', '${deal}', '${joe}', 'Check in with Pat Contact', '2026-01-10', null, null),
			('${quietStep}', '${quietDeal}', '${joe}', 'Send the Quiet Clinic comps', '2026-01-10', null, null),
			('${callFollowUp}', '${deal}', '${joe}', 'Send the exam room count', '2026-01-11', '${id(45)}', 'Two exam rooms.'),
			('${parkedStep}', '${parkedDeal}', '${joe}', 'Revisit the paused Shelbyville search', '2026-01-10', null, null);
		commit;`);
	await storeAgenda(joe, intro, morning, visit, shared);
	await storeAgenda(dell, dellVisit);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

async function today(viewer: string, at: string) {
	const { result, queries } = await readWithPlans(
		readerUrl,
		viewer,
		(tx) => readHomeToday(tx, viewer, "all", at),
		() => false,
	);
	assert.ok("meetings" in result);
	return { body: result, queries: queries.map((q) => q.sql) };
}

async function inbox(viewer: string, at: string) {
	const { result, queries } = await readWithPlans(
		readerUrl,
		viewer,
		(tx) => readHomeInbox(tx, viewer, "home-inbox.v6", at),
		() => false,
	);
	assert.ok(result.schema_version === "home-inbox.v6" && "inbox" in result);
	return { body: result, queries: queries.map((q) => q.sql) };
}

const afternoon = central("13", "15:00");
const centralDay = (at: string) =>
	new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(
		new Date(at),
	);
const coveredByVisit = {
	key: visit.key,
	title: visit.title,
	start: visit.start,
	end: visit.end,
};
const asOldStep = (change: string) =>
	db.query(
		`begin; select set_config('engine.job', 'old_system', true); ${change}; commit;`,
	);

test("the meetings rail rolls to tomorrow at 5 PM Central or after the last meeting ends", async (t) => {
	const rail = async (at: string) => {
		const { meetings } = (await today(joe, at)).body;
		const onDay = (day: string) =>
			meetings.items
				.filter((item) => centralDay(item.start) === day)
				.map((item) => item.title);
		// Today's app filters by today and the rollover app by agenda_date; both must see their day.
		assert.deepEqual(
			[...onDay("2026-01-13"), ...onDay(meetings.agenda_date)].filter(
				(title, i, all) => all.indexOf(title) === i,
			),
			meetings.items.map((item) => item.title),
		);
		return {
			day: meetings.agenda_day,
			date: meetings.agenda_date,
			titles: meetings.items.map((item) => item.title),
		};
	};
	await t.test("before 5 PM shows today's meetings", async () => {
		assert.deepEqual(await rail(afternoon), {
			day: "today",
			date: "2026-01-13",
			titles: [morning.title],
		});
	});
	await t.test("at 5:30 PM with nothing later shows tomorrow", async () => {
		assert.deepEqual(await rail(central("13", "17:30")), {
			day: "tomorrow",
			date: "2026-01-14",
			titles: [morning.title, visit.title],
		});
	});
	await storeAgenda(joe, intro, morning, evening, visit, shared);
	t.after(() => storeAgenda(joe, intro, morning, visit, shared));
	await t.test("a meeting still running at 5:30 PM keeps today", async () => {
		assert.deepEqual(await rail(central("13", "17:30")), {
			day: "today",
			date: "2026-01-13",
			titles: [morning.title, evening.title],
		});
	});
	await t.test(
		"after the evening meeting ends the rail rolls over",
		async () => {
			assert.deepEqual(await rail(central("13", "18:35")), {
				day: "tomorrow",
				date: "2026-01-14",
				titles: [morning.title, evening.title, visit.title],
			});
		},
	);
});

test("an overdue check-in covered by tomorrow's meeting stays in Your Moves tagged with the meeting and joins the prep", async () => {
	const [{ body: home }, { body: day }] = await Promise.all([
		inbox(joe, afternoon),
		today(joe, afternoon),
	]);
	const coveredBy = (items: { covered_by_meeting?: unknown }[]) =>
		items.map((item) => item.covered_by_meeting ?? null);
	const moves = new Map(
		home.reminders.items.map((card) => [card.source_id, card]),
	);
	assert.deepEqual(
		coveredBy(
			[checkIn, quietStep, callFollowUp].map((step) => moves.get(step) ?? {}),
		),
		[coveredByVisit, null, null],
	);
	assert.ok(moves.has(quietStep) && moves.has(callFollowUp));
	const late = new Map(day.reminders.late.map((item) => [item.id, item]));
	assert.ok(late.has(quietStep) && late.has(callFollowUp));
	assert.deepEqual(
		coveredBy(
			[checkIn, quietStep, callFollowUp].map((step) => late.get(step) ?? {}),
		),
		[coveredByVisit, null, null],
	);
	assert.deepEqual(
		home.meeting_preps?.map((prep) => prep.talking_points),
		[
			[
				{
					step_id: checkIn,
					what: "Check in with Pat Contact",
					due_on: "2026-01-10",
				},
			],
		],
	);
	const { rows } = await db.query(
		"select status from next_step where id = $1",
		[checkIn],
	);
	assert.deepEqual(rows, [{ status: "open" }]);
});

test("a stale or future calendar snapshot preps no meeting and covers no step", async (t) => {
	t.after(() => storeAgenda(joe, intro, morning, visit, shared));
	for (const [label, observedAt] of [
		["observed more than 18 hours ago", central("12", "20:00")],
		["observed after now", central("13", "16:00")],
	] as const) {
		await t.test(label, async () => {
			await storeAgendaObservedAt(
				joe,
				observedAt,
				intro,
				morning,
				visit,
				shared,
			);
			const { body } = await inbox(joe, afternoon);
			assert.deepEqual(body.meeting_preps, []);
			assert.ok(
				body.reminders.items.every((card) => !("covered_by_meeting" in card)),
			);
		});
	}
});

test("a step due after the meeting is not a talking point", async () => {
	const due = (day: string) =>
		db.query(`begin; select set_config('engine.job', 'old_system', true);
			update next_step set due_on = '${day}' where id = '${checkIn}'; commit;`);
	await due("2026-01-16");
	try {
		const { body } = await inbox(joe, afternoon);
		assert.deepEqual(
			body.meeting_preps?.map((prep) => prep.talking_points),
			[[]],
		);
		assert.ok(
			body.reminders.items.every((card) => !("covered_by_meeting" in card)),
		);
	} finally {
		await due("2026-01-10");
	}
});

test("cancelled or moved occurrences cannot hide steps, and a second mailbox cannot change the brief", async () => {
	try {
		await asOldStep(`insert into calendar_occurrence (user_id, key, revision, status, starts_at, ends_at, observed_at)
			values ('${dell}', '${visit.key}', 2, 'cancelled', '${visit.start}', '${visit.end}', '${central("13", "08:00")}')`);
		assert.equal((await inbox(joe, afternoon)).body.meeting_preps?.length, 1);
		await asOldStep(`insert into calendar_occurrence (user_id, key, revision, status, starts_at, ends_at, observed_at)
			values ('${joe}', '${visit.key}', 2, 'cancelled', '${visit.start}', '${visit.end}', '${central("13", "08:00")}')`);
		const { body } = await inbox(joe, afternoon);
		assert.deepEqual(body.meeting_preps, []);
		assert.ok(
			body.reminders.items.every((card) => !("covered_by_meeting" in card)),
		);
		await asOldStep(`update calendar_occurrence set status = 'moved', starts_at = starts_at + interval '10 minutes'
			where user_id = '${joe}' and key = '${visit.key}'`);
		assert.deepEqual((await inbox(joe, afternoon)).body.meeting_preps, []);
		await storeAgenda(joe, { ...visit, start: "2026-01-14T11:10:00-05:00" });
		const [rescheduled] =
			(await inbox(joe, afternoon)).body.meeting_preps ?? [];
		assert.equal(rescheduled?.start_at, central("14", "10:10"));
		assert.ok(rescheduled?.summary.includes("10:10 AM Central"));
	} finally {
		await asOldStep(
			`delete from calendar_occurrence where key = '${visit.key}'`,
		);
		await storeAgenda(joe, intro, morning, visit, shared);
	}
});

test("the current occurrence shows confirmed deadlines, private recorded outcomes and calendar uncertainty", async () => {
	const overlap = meeting(
		"14",
		"10:55",
		"11:30",
		"Private calendar title",
		"a000000000000054",
		[],
	);
	await storeAgenda(joe, { ...visit, time_changed: true }, overlap);
	try {
		await db.query(`begin; set local engine.user_id = '${joe}';
			insert into activity (id, kind, happened_at, summary, calendar_review_key, calendar_review_user_id)
			values ('${id(70)}', 'meeting', '2026-01-09T19:00Z', 'Chose the corner suite.', '1000000000000001', '${joe}');
			insert into activity_about (activity_id, deal_id) values ('${id(70)}', '${deal}');
			set local engine.user_id = '${dell}';
			insert into activity (id, kind, happened_at, summary, calendar_review_key, calendar_review_user_id)
			values ('${id(71)}', 'meeting', '2026-01-10T19:00Z', 'Other private decision', '1000000000000002', '${dell}');
			insert into activity_about (activity_id, deal_id) values ('${id(71)}', '${deal}');
			insert into critical_date (id, deal_id, kind, due_on, source) values
				('${id(72)}', '${deal}', 'loi_expiry', '2026-01-15', 'Example contract'),
				('${id(73)}', '${deal}', 'rent_start', '2026-01-14', 'Unconfirmed source'),
				('${id(74)}', '${deal}', 'lease_commencement', '2026-01-12', 'Example contract');
			update critical_date set status = 'open' where id in ('${id(72)}', '${id(74)}');
			update critical_date set confirmed_at = '2026-01-12T17:30Z' where id in ('${id(72)}', '${id(74)}');
			commit;`);
		const [prep] = (await inbox(joe, afternoon)).body.meeting_preps ?? [];
		assert.ok(prep);
		assert.deepEqual(prep.deadlines, [
			{ id: id(72), label: "LOI expiry", due_on: "2026-01-15" },
		]);
		assert.equal(prep.meeting_outcomes?.[0]?.text, "Chose the corner suite.");
		assert.equal(prep.meeting_outcomes?.length, 1);
		assert.ok(prep.checks?.some((text) => text.includes("overlap")));
		assert.ok(prep.checks?.some((text) => text.includes("changed")));
		assert.ok(prep.checks?.some((text) => text.includes("availability")));
		assert.ok(!JSON.stringify(prep).includes("Private calendar title"));
		assert.ok(!JSON.stringify(prep).includes("Other private decision"));
	} finally {
		await db.query("rollback");
		await storeAgenda(joe, intro, morning, visit, shared);
	}
});

test("a meeting prep brief connects the tour, calendar, mailbox email, notes, properties and steps", async () => {
	const { body } = await inbox(joe, afternoon);
	const [prep] = body.meeting_preps ?? [];
	assert.ok(prep);
	assert.partialDeepStrictEqual(prep, {
		meeting_id: visit.key,
		subject: visit.title,
		start_at: visit.start,
		end_at: visit.end,
		location: visit.location,
		day_label: "Tomorrow",
		attendees: [
			{
				name: "Example Partner",
				email: "partner@example.test",
				role: "organizer",
			},
			{
				name: "Pat Contact",
				email: "pat.contact@example.test",
				role: "attendee",
			},
		],
		deal_id: deal,
		deal_name: "Example Dental, Springfield",
		phase: "Touring",
		estimated_fee: 25000.5,
		target_size_min_sf: null,
		target_size_max_sf: 2750.5,
		client_name: "Example Dental",
		recent_events: [
			{ kind: "tour", title: "Toured Example Plaza", at: "2026-01-08" },
			{ kind: "meeting", title: intro.title, at: intro.start },
		],
		recent_emails: [
			{
				activity_id: id(40),
				subject: "Suite questions",
				at: "2026-01-12T15:00:00.000Z",
				summary: "Pat Contact asked for the suite floor plan.",
			},
		],
		properties: [
			{
				property_id: id(10),
				address: "100 Example Way",
				name: "Example Plaza",
			},
		],
	} satisfies Partial<MeetingPrepBrief>);
	const sentences = prep.summary.split(/(?<=\.)\s+/);
	assert.ok(sentences.length >= 2 && sentences.length <= 3, prep.summary);
	for (const fact of [
		"tomorrow",
		"Tour planned for Example Plaza on Thursday",
		"floor plan (email yesterday)",
		"last suite (call on Sunday)",
		"floor plan",
		"Check in with Pat Contact",
	])
		assert.ok(prep.summary.includes(fact), `${fact} in ${prep.summary}`);
	const { body: day } = await today(joe, afternoon);
	assert.equal(
		day.meetings.items.find((item) => item.title === morning.title)?.prep,
		null,
	);
});

test("meeting prep hides imported and automated notes while keeping native notes and calls", async () => {
	const { body } = await inbox(joe, afternoon);
	const [prep] = body.meeting_preps ?? [];
	assert.ok(prep);
	assert.deepEqual(prep.recent_notes, [
		{
			activity_id: id(45),
			kind: "call",
			at: "2026-01-11T18:00:00.000Z",
			text: "Pat Contact wants two exam rooms more than the last suite.",
		},
		{
			activity_id: id(44),
			kind: "note",
			at: "2026-01-11T15:00:00.000Z",
			text: partnerNote,
		},
	]);
});

test("each partner's prep uses only their own calendar and mailbox", async () => {
	const { body } = await inbox(dell, afternoon);
	const [prep] = body.meeting_preps ?? [];
	assert.ok(prep);
	assert.deepEqual(prep.meeting_id, dellVisit.key);
	assert.deepEqual(
		prep.recent_emails.map((email) => email.activity_id),
		[id(41)],
	);
	assert.ok(!JSON.stringify(prep).includes("suite floor plan"));
	assert.deepEqual(
		prep.recent_events.map((event) => event.kind),
		["tour"],
	);
	assert.deepEqual(prep.talking_points, []);
	const { body: joeHome } = await inbox(joe, afternoon);
	assert.ok(!JSON.stringify(joeHome.meeting_preps).includes("private budget"));
});

test("a second deal in meeting prep adds no database calls and shows unset stakes as null", async () => {
	const { queries } = await inbox(joe, afternoon);
	const followUp = meeting(
		"14",
		"13:00",
		"14:00",
		"Quiet deal review",
		"a000000000000006",
		[{ name: "Example Contact", email: "quiet@example.test" }],
	);
	await storeAgenda(joe, intro, morning, visit, shared, followUp);
	try {
		const { body, queries: twoDealQueries } = await inbox(joe, afternoon);
		assert.equal(twoDealQueries.length, queries.length);
		assert.partialDeepStrictEqual(
			body.meeting_preps?.find((prep) => prep.deal_id === quietDeal),
			{
				phase: null,
				estimated_fee: null,
				target_size_min_sf: null,
				target_size_max_sf: null,
			},
		);
	} finally {
		await storeAgenda(joe, intro, morning, visit, shared);
	}
});

test("a partner with no upcoming deal meeting pays no extra queries", async () => {
	const later = central("20", "15:00");
	const counts = async () => {
		const [home, day] = await Promise.all([
			inbox(joe, later),
			today(joe, later),
		]);
		return { home, counts: [home.queries.length, day.queries.length] };
	};
	const pastOnly = await counts();
	assert.deepEqual(pastOnly.home.body.meeting_preps, []);
	assert.ok(
		pastOnly.home.body.reminders.items.some(
			(card) => card.source_id === checkIn,
		),
	);
	await db.query(`begin; select set_config('engine.job', 'mail_capture', true);
		delete from calendar_agenda where user_id = '${joe}'; commit;`);
	try {
		assert.deepEqual(pastOnly.counts, (await counts()).counts);
	} finally {
		await storeAgenda(joe, intro, morning, visit, shared);
	}
});

test("a parked deal neither blocks nor joins a meeting prep", async (t) => {
	await t.test("an active and a parked deal prep the active deal", async () => {
		const { body } = await inbox(joe, afternoon);
		assert.deepEqual(
			body.meeting_preps?.map((prep) => [
				prep.deal_id,
				prep.talking_points.map((p) => p.step_id),
			]),
			[[deal, [checkIn]]],
		);
		assert.ok(!JSON.stringify(body.meeting_preps).includes("Shelbyville"));
	});
	const park = (reason: string) =>
		asOldStep(`select set_config('engine.user_id', '${joe}', true);
			update deal set parking_reason = ${reason} where id = '${deal}'`);
	await park("'client_paused'");
	t.after(() => park("null"));
	await t.test(
		"a contact whose only open deal is parked gets no prep",
		async () => {
			const [{ body: home }, { body: day }] = await Promise.all([
				inbox(joe, afternoon),
				today(joe, afternoon),
			]);
			// Sam's vendor meeting now points only at Quiet Clinic; Pat's visit preps nothing.
			assert.deepEqual(
				home.meeting_preps?.map((prep) => [
					prep.meeting_id,
					prep.talking_points.map((point) => point.step_id),
				]),
				[[shared.key, [quietStep]]],
			);
			assert.deepEqual(
				home.reminders.items.flatMap((card) =>
					"covered_by_meeting" in card ? [card.source_id] : [],
				),
				[quietStep],
			);
			assert.deepEqual(
				day.reminders.late.flatMap((item) =>
					"covered_by_meeting" in item ? [item.id] : [],
				),
				[quietStep],
			);
		},
	);
});

test("an inbound invite names the external organizer, not the viewing partner", async () => {
	const pat = { name: "Pat Contact", email: "pat.contact@example.test" };
	const inbound = {
		...visit,
		organizer: pat,
		attendees: [
			{ name: "Example Partner", email: "partner@example.test" },
			pat,
		],
	};
	await storeAgenda(joe, intro, morning, inbound, shared);
	try {
		const { body } = await inbox(joe, afternoon);
		const [prep] = body.meeting_preps ?? [];
		assert.ok(prep);
		assert.deepEqual(prep.attendees, [
			{ ...pat, role: "organizer" },
			{
				name: "Example Partner",
				email: "partner@example.test",
				role: "attendee",
			},
		]);
		assert.ok(prep.summary.includes(" with Pat Contact on "), prep.summary);
		assert.ok(!prep.summary.includes("Example Partner"), prep.summary);
	} finally {
		await storeAgenda(joe, intro, morning, visit, shared);
	}
});

test("prep shortens only the caption of a known property email", async () => {
	const subject = "Re: Fwd: 100 Example Way - LOI timing";
	await asOldStep(`update email set subject = '${subject}' where activity_id = '${id(40)}';
		update email_summary set status = 'unavailable', text = null where activity_id = '${id(40)}'`);
	try {
		const { body } = await inbox(joe, afternoon);
		const [prep] = body.meeting_preps ?? [];
		assert.ok(prep);
		assert.match(prep.summary, /LOI timing \(email yesterday\)/);
		assert.doesNotMatch(prep.summary, /Re:|Fwd:|100 Example Way/);
		assert.partialDeepStrictEqual(prep.recent_emails, [
			{ subject, at: "2026-01-12T15:00:00.000Z" },
		]);
	} finally {
		await asOldStep(`update email set subject = 'Suite questions' where activity_id = '${id(40)}';
			update email_summary set status = 'available', text = 'Pat Contact asked for the suite floor plan.' where activity_id = '${id(40)}'`);
	}
});

test("the prep summary keeps titled names and street abbreviations and never doubles a period", async () => {
	const summary = (text: string) =>
		asOldStep(
			`update email_summary set text = '${text}' where activity_id = '${id(40)}'`,
		);
	await summary(
		"Dr. Pat Contact asked for the 100 Main St. Suite 200 plan. Then lunch.",
	);
	await asOldStep(
		`update next_step set what = 'Check in with Pat Contact.' where id = '${checkIn}'`,
	);
	try {
		const { body } = await inbox(joe, afternoon);
		const [prep] = body.meeting_preps ?? [];
		assert.ok(prep);
		assert.ok(
			prep.summary.includes(
				"Dr. Pat Contact asked for the 100 Main St. Suite 200 plan (email yesterday);",
			),
			prep.summary,
		);
		assert.ok(
			prep.summary.endsWith("Bring up: Check in with Pat Contact."),
			prep.summary,
		);
		assert.ok(!prep.summary.includes(".."), prep.summary);
	} finally {
		await summary("Pat Contact asked for the suite floor plan.");
		await asOldStep(
			`update next_step set what = 'Check in with Pat Contact' where id = '${checkIn}'`,
		);
	}
});

test("a stale or cancelled meeting releases its reminder exactly once and never revives a parked step", async (t) => {
	t.after(() => storeAgenda(joe, intro, morning, visit, shared));
	const assertReleased = async (at: string) => {
		const [{ body: home }, { body: day }] = await Promise.all([
			inbox(joe, at),
			today(joe, at),
		]);
		assert.deepEqual(home.meeting_preps, []);
		for (const cards of [
			home.reminders.items.map((item) => ({
				id: item.source_id,
				covered: "covered_by_meeting" in item,
			})),
			day.reminders.late.map((item) => ({
				id: item.id,
				covered: "covered_by_meeting" in item,
			})),
		]) {
			assert.deepEqual(
				cards.filter(({ id }) => id === checkIn || id === parkedStep),
				[{ id: checkIn, covered: false }],
			);
		}
	};
	// The saved Outlook observation is over 18 hours old even though the visit is still upcoming.
	await assertReleased(central("14", "09:00"));
	for (const replay of [1, 2]) {
		await storeAgenda(joe, intro, morning, shared);
		await assertReleased(afternoon);
		assert.equal(
			(await db.query("select status from next_step where id=$1", [checkIn]))
				.rows[0].status,
			"open",
			String(replay),
		);
	}
});

test("a deferred step stays in Waiting, outside meeting prep and today's actions", async (t) => {
	t.after(() =>
		asOldStep(`delete from home_mark where next_step_id = '${checkIn}'`),
	);
	await asOldStep(`insert into home_mark (user_id, next_step_id, waiting_on_party_id, waiting_reason)
		values ('${joe}', '${checkIn}', '${dell}', 'Awaiting the new terms')`);
	const [home, day] = await Promise.all([
		inbox(joe, afternoon),
		today(joe, afternoon),
	]);
	assert.ok(home.body.waiting.items.some((card) => card.source_id === checkIn));
	assert.deepEqual(
		home.body.meeting_preps?.map((brief) => brief.talking_points),
		[[]],
	);
	assert.ok(!day.body.reminders.late.some((item) => item.id === checkIn));
});

test("Home and meeting prep use the same snooze return instant", async (t) => {
	t.after(() =>
		asOldStep(`delete from home_mark where next_step_id = '${checkIn}'`),
	);
	const returns = central("13", "16:00");
	await asOldStep(`insert into home_mark (user_id, next_step_id, disposition, snoozed_until)
		values ('${joe}', '${checkIn}', 'snoozed', '${returns}')`);
	const held = (await inbox(joe, afternoon)).body;
	assert.equal(
		held.waiting.items.find((row) => row.source_id === checkIn)?.returns_at,
		returns,
	);
	assert.deepEqual(
		held.meeting_preps?.map((brief) => brief.talking_points),
		[[]],
	);
	const open = (await inbox(joe, returns)).body;
	assert.equal(
		open.waiting.items.some((row) => row.source_id === checkIn),
		false,
	);
	assert.deepEqual(
		open.meeting_preps?.flatMap((brief) =>
			brief.talking_points.map((p) => p.step_id),
		),
		[checkIn],
	);
});

test("a meeting no attendee links preps the one active deal its title or location names", async (t) => {
	const unattended = (key: string, title: string, location: string | null) => ({
		...meeting("13", "16:00", "16:45", title, key, []),
		location,
	});
	const preppedDeals = async (...items: object[]) => {
		await storeAgenda(joe, ...items);
		const [{ body: home }, { body: day }] = await Promise.all([
			inbox(joe, afternoon),
			today(joe, afternoon),
		]);
		const rail = day.meetings.items.flatMap((item) =>
			item.prep ? [[item.key, item.prep.deal_id]] : [],
		);
		const preps = (home.meeting_preps ?? []).map((prep) => [
			prep.meeting_id,
			prep.deal_id,
		]);
		assert.deepEqual(rail, preps);
		return { preps, briefs: home.meeting_preps ?? [] };
	};
	t.after(() => storeAgenda(joe, intro, morning, visit, shared));
	await t.test("a title naming the client", async () => {
		const titled = unattended(
			"c000000000000001",
			"Quiet Clinic walkthrough",
			null,
		);
		const { preps, briefs } = await preppedDeals(titled);
		assert.deepEqual(preps, [[titled.key, quietDeal]]);
		assert.partialDeepStrictEqual(briefs[0], {
			deal_name: "Quiet Clinic, Austin",
			client_name: "Quiet Clinic",
			attendees: [
				{
					name: "Example Partner",
					email: "partner@example.test",
					role: "organizer",
				},
			],
			talking_points: [
				{
					step_id: quietStep,
					what: "Send the Quiet Clinic comps",
					due_on: "2026-01-10",
				},
			],
		} satisfies Partial<MeetingPrepBrief>);
		assert.ok(briefs[0]?.summary.includes("on Quiet Clinic, Austin"));
	});
	await t.test(
		"a location at a deal's property or upcoming tour stop",
		async () => {
			const site = unattended(
				"c000000000000002",
				"Site walk",
				"2200 Willow Bend Avenue, Suite 5",
			);
			const stop = unattended(
				"c000000000000003",
				"Walkthrough",
				"410 Cedar Crest Drive",
			);
			assert.deepEqual((await preppedDeals(site)).preps, [
				[site.key, quietDeal],
			]);
			assert.deepEqual((await preppedDeals(stop)).preps, [
				[stop.key, quietDeal],
			]);
		},
	);
	await t.test("a cancelled or past tour stop names no deal", async () => {
		const cancelled = unattended(
			"c000000000000011",
			"Walkthrough",
			"77 Birch Hollow Lane",
		);
		const past = unattended(
			"c000000000000012",
			"Walkthrough",
			"88 Aspen Ridge Road",
		);
		assert.deepEqual((await preppedDeals(cancelled, past)).preps, []);
	});
	await t.test("a title naming two active deals links neither", async () => {
		const both = unattended(
			"c000000000000004",
			"Quiet Clinic and Example Dental planning",
			null,
		);
		assert.deepEqual((await preppedDeals(both)).preps, []);
	});
	await t.test(
		"attendees on two deals outrank a title naming one",
		async () => {
			const vendor = {
				...shared,
				key: "c000000000000005",
				title: "Quiet Clinic vendor check-in",
				location: null,
			};
			// An unlinked meeting alongside makes the title match run at all.
			const planning = unattended("c000000000000013", "Planning", null);
			assert.deepEqual((await preppedDeals(vendor, planning)).preps, []);
		},
	);
	await t.test(
		"a title naming a parked or closed deal links nothing",
		async () => {
			const paused = unattended(
				"c000000000000006",
				"Juniper Orthodontics planning",
				null,
			);
			const dead = unattended(
				"c000000000000007",
				"Larkspur Pediatrics tour",
				null,
			);
			assert.deepEqual((await preppedDeals(paused, dead)).preps, []);
			const unpark = (reason: string) =>
				asOldStep(`select set_config('engine.user_id', '${joe}', true);
				update deal set parking_reason = ${reason} where id = '${pausedDeal}'`);
			await unpark("null");
			try {
				assert.deepEqual((await preppedDeals(paused, dead)).preps, [
					[paused.key, pausedDeal],
				]);
			} finally {
				await unpark("'client_paused'");
			}
		},
	);
	await t.test("generic words never name a deal", async () => {
		const generic = [
			unattended("c000000000000008", "Call", "Tour"),
			unattended("c000000000000009", "Dental office lease call", "Suite 100"),
		];
		assert.deepEqual((await preppedDeals(...generic)).preps, []);
	});
	const linksAlone = async (title: string, location: string | null) => {
		const only = unattended("c000000000000014", title, location);
		const { preps } = await preppedDeals(only);
		return preps.length === 1 && preps[0]?.[1];
	};
	await t.test("a client's surname alone names no deal", async () => {
		assert.equal(await linksAlone("Call", null), false);
		assert.equal(await linksAlone("Jamie Call", null), genericDeal);
		assert.equal(await linksAlone("Call with Jamie Call", null), genericDeal);
	});
	await t.test("a building answers only to its full name", async () => {
		assert.equal(await linksAlone("Walkthrough", "Oakwood Library"), false);
		assert.equal(await linksAlone("Walkthrough", "Oakwood Plaza"), genericDeal);
	});
	await t.test("an address in another city names no deal", async () => {
		assert.equal(
			await linksAlone("Walkthrough", "123 Main St, Dallas, TX"),
			false,
		);
		assert.equal(
			await linksAlone("Walkthrough", "123 Main Street, Austin, TX"),
			genericDeal,
		);
		assert.equal(
			await linksAlone(
				"Walkthrough",
				"Location: 123 Main Street, Suite B, Austin TX",
			),
			genericDeal,
		);
	});
	await t.test("the city of an address in the title must match", async () => {
		assert.equal(
			await linksAlone("Walkthrough at 123 Main Street, Dallas, TX", null),
			false,
		);
		assert.equal(
			await linksAlone("Walkthrough at 123 Main Street, Austin, TX", null),
			genericDeal,
		);
		assert.equal(
			await linksAlone(
				"Walkthrough at 123 Main Street, Dallas TX 75201 (meet in lobby)",
				null,
			),
			false,
		);
		assert.equal(
			await linksAlone(
				"Walkthrough at 123 Main Street, Austin Texas (meet in lobby)",
				null,
			),
			genericDeal,
		);
		assert.equal(
			await linksAlone(
				"Walkthrough at 123 Main Street, Austin (meet in lobby)",
				null,
			),
			genericDeal,
		);
		assert.equal(
			await linksAlone("Walkthrough at 123 Main Street, Miami FL", null),
			false,
		);
		assert.equal(
			await linksAlone("Walkthrough at 123 Main St (meet in lobby)", null),
			genericDeal,
		);
	});
	await t.test("a city matches only by its whole name", async () => {
		const linked = {
			"123 Main Street, Dallas TX 75201": false,
			"123 Main Street, Dallas TX 75201-1234": false,
			"123 Main Street, 2nd Floor, Dallas TX": false,
			"123 Main Street, Austin Lake Hills, TX": false,
			"123 Main Street, North Austin, TX": false,
			"123 Main St., Suite 200, Austin TX 78701": genericDeal,
			"123 Main Street, Austin Texas 78701": genericDeal,
			"456 Oak Ave, Fort Worth, TX": genericDeal,
			"456 Oak Ave, Fort Worth TX 76102": genericDeal,
			"123 Main St, 2nd Floor, Austin TX": genericDeal,
			"123 Main Street, 2nd Floor, Austin TX 78701": genericDeal,
			"123 Main Street, 2nd Fl, Austin TX 78701": genericDeal,
			"123 Main Street, Ground Floor, Austin TX": genericDeal,
			"123 Main Street, Miami FL": false,
			"123 Main Street, Pensacola FL": false,
			"123 Main St": genericDeal,
			"123 Main St, Suite 200": genericDeal,
			"123 Main St, Austin 78701": genericDeal,
			"456 Oak Ave, Fort  Worth TX": genericDeal,
			"123 Main St, , Dallas TX": false,
			"2200 Willow Bend Avenue, Dallas TX": quietDeal,
		};
		for (const [location, deal] of Object.entries(linked))
			assert.equal(await linksAlone("Walkthrough", location), deal, location);
	});
});

test("only a meeting no attendee links pays for the title and location match", async () => {
	const named = (queries: string[]) =>
		queries.filter((sql) => sql.includes("named_deal")).length;
	try {
		assert.equal(named((await inbox(joe, afternoon)).queries), 0);
		await storeAgenda(joe, visit, shared, {
			...meeting(
				"14",
				"15:00",
				"15:30",
				"Quiet Clinic walkthrough",
				"c000000000000010",
				[],
			),
			location: null,
		});
		assert.equal(named((await inbox(joe, afternoon)).queries), 1);
	} finally {
		await storeAgenda(joe, intro, morning, visit, shared);
	}
});
