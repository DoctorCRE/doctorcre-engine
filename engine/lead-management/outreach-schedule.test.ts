import assert from "node:assert/strict";
import { test } from "node:test";
import {
	DummyDriver,
	Kysely,
	PostgresAdapter,
	PostgresIntrospector,
	PostgresQueryCompiler,
	sql,
} from "kysely";
import {
	OUTREACH_GAP_MAX_MINUTES,
	OUTREACH_GAP_MIN_MINUTES,
	OUTREACH_HARD_CAP,
} from "../../shared/lead-management.ts";
import * as campaigns from "./campaigns.ts";
import {
	CENTRAL,
	canReleaseOutreachStep,
	inOutreachWindow,
	outreachSendHoldReason,
	scheduleStaggeredSends,
} from "./outreach-schedule.ts";

const pgCompiler = new Kysely<Record<string, never>>({
	dialect: {
		createAdapter: () => new PostgresAdapter(),
		createDriver: () => new DummyDriver(),
		createIntrospector: (db) => new PostgresIntrospector(db),
		createQueryCompiler: () => new PostgresQueryCompiler(),
	},
});

function formatInZone(iso: string, timeZone = CENTRAL) {
	const parts = new Map(
		new Intl.DateTimeFormat("en-CA", {
			timeZone,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			weekday: "short",
			hourCycle: "h23",
		})
			.formatToParts(new Date(iso))
			.map(({ type, value }) => [type, value]),
	);
	const day = `${parts.get("year")}-${parts.get("month")}-${parts.get("day")}`;
	const minuteOfDay =
		Number(parts.get("hour")) * 60 + Number(parts.get("minute"));
	const utcOffsetMinutes = Math.round(
		(Date.UTC(
			Number(parts.get("year")),
			Number(parts.get("month")) - 1,
			Number(parts.get("day")),
			Number(parts.get("hour")),
			Number(parts.get("minute")),
		) -
			Date.parse(iso)) /
			60_000,
	);
	return {
		day,
		weekday: parts.get("weekday") ?? "",
		minuteOfDay,
		utcOffsetMinutes,
	};
}

function makeTouches(count: number, stepOrder = 1, delayDays = 0) {
	return Array.from({ length: count }, (_, index) => ({
		enrollment_id: `fixture-${index.toString().padStart(2, "0")}`,
		step_order: stepOrder,
		delay_days: delayDays,
	}));
}

test("inOutreachWindow checks weekday Central morning and afternoon-evening boundaries", () => {
	const inside: readonly [string, string][] = [
		["2026-12-07T13:45:00Z", "Mon 07:45 CST"],
		["2026-12-07T17:15:00Z", "Mon 11:15 CST"],
		["2026-12-07T19:30:00Z", "Mon 13:30 CST"],
		["2026-12-08T03:00:00Z", "Mon 21:00 CST"],
		["2026-12-19T02:59:00Z", "Fri 20:59 CST"],
		["2026-07-06T12:45:00Z", "Mon 07:45 CDT"],
		["2026-07-07T02:00:00Z", "Mon 21:00 CDT"],
	];
	for (const [iso, label] of inside) {
		assert.equal(
			inOutreachWindow(new Date(iso)),
			true,
			`expected inside (${label}): ${iso}`,
		);
	}

	const outside: readonly [string, string][] = [
		["2026-12-07T13:44:00Z", "Mon 07:44 CST"],
		["2026-12-07T17:16:00Z", "Mon 11:16 CST"],
		["2026-12-07T18:30:00Z", "Mon 12:30 CST"],
		["2026-12-07T19:29:00Z", "Mon 13:29 CST"],
		["2026-12-08T03:01:00Z", "Mon 21:01 CST"],
		["2026-07-06T12:44:00Z", "Mon 07:44 CDT"],
		["2026-12-12T15:00:00Z", "Sat 09:00 CST"],
		["2026-12-13T20:00:00Z", "Sun 14:00 CST"],
		["2026-12-21T05:59:00Z", "Sun 23:59 CST"],
	];
	for (const [iso, label] of outside) {
		assert.equal(
			inOutreachWindow(new Date(iso)),
			false,
			`expected outside (${label}): ${iso}`,
		);
	}
});

test("scheduleStaggeredSends returns empty for non-positive dailyCap or empty sends", () => {
	const startAt = new Date("2026-12-07T13:45:00Z");
	assert.deepEqual(
		scheduleStaggeredSends({ sends: makeTouches(3), dailyCap: 0, startAt }),
		[],
	);
	assert.deepEqual(
		scheduleStaggeredSends({ sends: makeTouches(3), dailyCap: -5, startAt }),
		[],
	);
	assert.deepEqual(
		scheduleStaggeredSends({ sends: [], dailyCap: 5, startAt }),
		[],
	);
});

test("scheduleStaggeredSends clamps to OUTREACH_HARD_CAP, avoids :00/:30, and honors min/max same-window gaps", () => {
	const request = {
		sends: makeTouches(OUTREACH_HARD_CAP + 4).map((touch, idx) => ({
			...touch,
			label: `item-${idx}`,
		})),
		dailyCap: OUTREACH_HARD_CAP + 10,
		startAt: new Date("2026-12-07T13:00:00Z"),
	};
	const first = scheduleStaggeredSends(request);
	assert.deepEqual(first, scheduleStaggeredSends(request));
	assert.equal(first.length, OUTREACH_HARD_CAP + 4);
	assert.equal(first[0]?.label, "item-0");

	const formatted = first.map((send) => formatInZone(send.scheduled_for));
	const byDay = Map.groupBy(formatted, (slot) => slot.day);
	assert.deepEqual(
		[...byDay.entries()].map(([day, slots]) => [day, slots.length]),
		[
			["2026-12-07", OUTREACH_HARD_CAP],
			["2026-12-08", 4],
		],
	);

	for (const daySlots of byDay.values()) {
		for (const [index, slot] of daySlots.entries()) {
			assert.notEqual(slot.minuteOfDay % 30, 0, "must avoid :00 and :30");
			assert.ok(
				(slot.minuteOfDay >= 465 && slot.minuteOfDay <= 675) ||
					(slot.minuteOfDay >= 810 && slot.minuteOfDay <= 1260),
				`minute ${slot.minuteOfDay} outside windows`,
			);
			const prev = daySlots[index - 1];
			if (prev && prev.minuteOfDay < 810 === slot.minuteOfDay < 810) {
				const gap = slot.minuteOfDay - prev.minuteOfDay;
				assert.ok(
					gap >= OUTREACH_GAP_MIN_MINUTES && gap <= OUTREACH_GAP_MAX_MINUTES,
					`gap ${gap} outside [${OUTREACH_GAP_MIN_MINUTES}, ${OUTREACH_GAP_MAX_MINUTES}]`,
				);
			}
		}
	}
});

test("scheduleStaggeredSends shifts off :00 and :30 start times and rolls past 21:00 Central", () => {
	const [halfHourStart] = scheduleStaggeredSends({
		sends: makeTouches(1),
		dailyCap: 5,
		startAt: new Date("2026-12-07T19:30:00Z"),
	});
	assert.ok(halfHourStart);
	const halfHourSlot = formatInZone(halfHourStart.scheduled_for);
	assert.equal(halfHourSlot.day, "2026-12-07");
	assert.notEqual(halfHourSlot.minuteOfDay % 30, 0);
	assert.ok(halfHourSlot.minuteOfDay >= 811);

	const [windowEndStart] = scheduleStaggeredSends({
		sends: makeTouches(1),
		dailyCap: 5,
		startAt: new Date("2026-12-08T03:00:00Z"),
	});
	assert.ok(windowEndStart);
	const rolledSlot = formatInZone(windowEndStart.scheduled_for);
	assert.equal(rolledSlot.day, "2026-12-08");
	assert.ok(rolledSlot.minuteOfDay >= 465 && rolledSlot.minuteOfDay <= 675);
});

test("scheduleStaggeredSends respects occupied slots, anchors to prior same-day sends, and rolls over full days", () => {
	const occupied = ["2026-12-07T14:05:00Z", "2026-12-07T14:40:00Z"];
	const sends = scheduleStaggeredSends({
		sends: makeTouches(3),
		dailyCap: 3,
		startAt: new Date("2026-12-07T14:45:00Z"),
		occupied,
	});
	const slots = sends.map((send) => formatInZone(send.scheduled_for));
	assert.deepEqual(
		slots.map((slot) => slot.day),
		["2026-12-07", "2026-12-08", "2026-12-08"],
	);
	const firstGapMinutes =
		(Date.parse(sends[0]?.scheduled_for ?? "") -
			Date.parse(occupied[1] ?? "")) /
		60_000;
	assert.ok(
		firstGapMinutes >= OUTREACH_GAP_MIN_MINUTES &&
			firstGapMinutes <= OUTREACH_GAP_MAX_MINUTES,
		`expected gap from previous occupied slot, got ${firstGapMinutes}m`,
	);

	const futureOccupied = ["2026-12-07T14:25:00Z"];
	const aroundFuture = scheduleStaggeredSends({
		sends: makeTouches(4),
		dailyCap: 5,
		startAt: new Date("2026-12-07T13:45:00Z"),
		occupied: futureOccupied,
	});
	const futureMs = Date.parse(futureOccupied[0] ?? "");
	for (const send of aroundFuture) {
		const diffMin =
			Math.abs(Date.parse(send.scheduled_for) - futureMs) / 60_000;
		assert.ok(
			diffMin >= OUTREACH_GAP_MIN_MINUTES,
			`slot ${send.scheduled_for} collided with occupied ${futureOccupied[0]}`,
		);
	}
	assert.ok(
		aroundFuture.some((send) => Date.parse(send.scheduled_for) < futureMs),
		"earlier slot before future occupied reservation should remain usable",
	);
});

test("scheduleStaggeredSends skips weekends on start and rollover", () => {
	const weekendStart = scheduleStaggeredSends({
		sends: makeTouches(2),
		dailyCap: 5,
		startAt: new Date("2026-12-12T15:00:00Z"),
	});
	for (const send of weekendStart) {
		const slot = formatInZone(send.scheduled_for);
		assert.equal(slot.day, "2026-12-14");
		assert.equal(slot.weekday, "Mon");
	}

	const rollover = scheduleStaggeredSends({
		sends: makeTouches(2),
		dailyCap: 1,
		startAt: new Date("2026-12-11T15:00:00Z"),
	});
	assert.deepEqual(
		rollover.map((send) => formatInZone(send.scheduled_for).day),
		["2026-12-11", "2026-12-14"],
	);
});

test("scheduleStaggeredSends orders multi-step delay_days and breaks ties by step_order then enrollment_id", () => {
	const sends = scheduleStaggeredSends({
		sends: [
			{ enrollment_id: "enroll-z", step_order: 2, delay_days: 3 },
			{ enrollment_id: "enroll-z", step_order: 1, delay_days: 0 },
			{ enrollment_id: "enroll-a", step_order: 2, delay_days: 3 },
			{ enrollment_id: "enroll-a", step_order: 1, delay_days: 0 },
			{ enrollment_id: "enroll-m", step_order: 1, delay_days: 0 },
		],
		dailyCap: 5,
		startAt: new Date("2026-12-07T14:00:00Z"),
	});
	assert.deepEqual(
		sends.map(
			({ enrollment_id, step_order }) => `${enrollment_id}:${step_order}`,
		),
		["enroll-a:1", "enroll-m:1", "enroll-z:1", "enroll-a:2", "enroll-z:2"],
	);
	assert.deepEqual(
		sends.map((send) => formatInZone(send.scheduled_for).day),
		["2026-12-07", "2026-12-07", "2026-12-07", "2026-12-10", "2026-12-10"],
	);

	const stepTie = scheduleStaggeredSends({
		sends: [
			{ enrollment_id: "enroll-a", step_order: 2, delay_days: 0 },
			{ enrollment_id: "enroll-z", step_order: 1, delay_days: 0 },
		],
		dailyCap: 5,
		startAt: new Date("2026-12-07T14:00:00Z"),
	});
	assert.deepEqual(
		stepTie.map(
			({ enrollment_id, step_order }) => `${enrollment_id}:${step_order}`,
		),
		["enroll-z:1", "enroll-a:2"],
	);
});

test("scheduleStaggeredSends converts Central wall time accurately across spring-forward and fall-back DST transitions", () => {
	const spring = scheduleStaggeredSends({
		sends: makeTouches(2),
		dailyCap: 1,
		startAt: new Date("2026-03-06T14:00:00Z"),
	});
	const springSlots = spring.map((send) => formatInZone(send.scheduled_for));
	assert.deepEqual(
		springSlots.map(({ day, utcOffsetMinutes }) => [day, utcOffsetMinutes]),
		[
			["2026-03-06", -360],
			["2026-03-09", -300],
		],
	);
	const [springBoundary] = scheduleStaggeredSends({
		sends: makeTouches(1),
		dailyCap: 5,
		startAt: new Date("2026-03-10T01:59:00Z"),
	});
	assert.equal(springBoundary?.scheduled_for, "2026-03-10T01:59:00.000Z");

	const fall = scheduleStaggeredSends({
		sends: makeTouches(2),
		dailyCap: 1,
		startAt: new Date("2026-10-30T13:00:00Z"),
	});
	const fallSlots = fall.map((send) => formatInZone(send.scheduled_for));
	assert.deepEqual(
		fallSlots.map(({ day, utcOffsetMinutes }) => [day, utcOffsetMinutes]),
		[
			["2026-10-30", -300],
			["2026-11-02", -360],
		],
	);
	const [fallBoundary] = scheduleStaggeredSends({
		sends: makeTouches(1),
		dailyCap: 5,
		startAt: new Date("2026-11-03T02:59:00Z"),
	});
	assert.equal(fallBoundary?.scheduled_for, "2026-11-03T02:59:00.000Z");
});

test("scheduleStaggeredSends supports explicit timeZone override", () => {
	const [eastern] = scheduleStaggeredSends({
		sends: makeTouches(1),
		dailyCap: 5,
		startAt: new Date("2026-12-07T12:00:00Z"),
		timeZone: "America/New_York",
	});
	assert.ok(eastern);
	const slot = formatInZone(eastern.scheduled_for, "America/New_York");
	assert.equal(slot.day, "2026-12-07");
	assert.equal(slot.utcOffsetMinutes, -300);
	assert.ok(slot.minuteOfDay >= 465 && slot.minuteOfDay <= 675);
});

test("canReleaseOutreachStep gates follow-ups behind threaded release flag and personalized_at", () => {
	const compiled = canReleaseOutreachStep(
		sql.ref("s.step_order"),
		sql.ref("s.personalized_at"),
	).compile(pgCompiler);
	assert.equal(
		compiled.sql,
		'("s"."step_order" = 1 or ($1::boolean and "s"."step_order" > 1 and "s"."personalized_at" is not null))',
	);
	assert.deepEqual(compiled.parameters, [false]);
});

test("outreachSendHoldReason formats held SQL expression with and without status filter", () => {
	const expectedHoldReason =
		"Held: follow-ups wait until they can be sent as a reply in the original conversation";

	const withoutStatus = outreachSendHoldReason(
		sql.ref("step_order"),
		undefined,
		sql.ref("personalized_at"),
	).compile(pgCompiler);
	assert.equal(
		withoutStatus.sql.replace(/\s+/g, " ").trim(),
		'case when "step_order" > 1 then $1 else null end',
	);
	assert.deepEqual(withoutStatus.parameters, [expectedHoldReason]);

	const withStatus = outreachSendHoldReason(
		sql.ref("step_order"),
		sql.ref("status"),
		sql.ref("personalized_at"),
	).compile(pgCompiler);
	assert.equal(
		withStatus.sql.replace(/\s+/g, " ").trim(),
		`case when "status" in ('queued', 'dispatched') and "step_order" > 1 then $1 else null end`,
	);
	assert.deepEqual(withStatus.parameters, [expectedHoldReason]);
});

test("campaigns.ts re-exports public scheduling and step release helpers", () => {
	assert.equal(campaigns.scheduleStaggeredSends, scheduleStaggeredSends);
	assert.equal(campaigns.canReleaseOutreachStep, canReleaseOutreachStep);
	assert.equal(campaigns.outreachSendHoldReason, outreachSendHoldReason);
});
