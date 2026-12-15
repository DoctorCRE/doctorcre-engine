import assert from "node:assert/strict";
import test from "node:test";
import { meetingTime } from "../js/business-date.js";
import { moduleExports, required } from "./home-check-support.ts";

type Meeting = { title: string; start: string; all_day: boolean; attendee_count?: number; location?: string | null };
type WeekRow = { key: string; label: string; time?: string };
type WeekDay = { day: string; dated: WeekRow[]; timed: WeekRow[]; allDay: WeekRow[] };
const { homeWeek } = moduleExports<{
  homeWeek(options: {
    agenda?: { entries: { key: string; type: string; day: string | null; label: string }[] };
    calendar: { state: string; items: Meeting[] } | null;
    today: string;
    timeZone?: string;
  }): WeekDay[];
}>(await import(import.meta.resolve("../js/home-week.js")), { homeWeek: "function" });

const agenda = {
  entries: [
    { key: "task:undated", type: "task", day: null, label: "Synthetic social setup" },
    {
      key: "task:due",
      type: "task",
      day: "2026-11-01",
      label: "Synthetic contract review",
      deal_id: "synthetic-deal",
      deal_name: "Synthetic practice",
    },
    { key: "date:later", type: "date", day: "2026-11-03", label: "Synthetic lease date", deal_id: "synthetic-deal" },
  ],
};
const calendar = {
  state: "ready",
  items: [
    {
      title: "Synthetic second 1 AM",
      start: "2026-11-01T07:30:00Z",
      all_day: false,
      location: "Synthetic conference room",
      attendee_count: 2,
    },
    { title: "Synthetic first 1 AM", start: "2026-11-01T06:30:00Z", all_day: false, location: null, attendee_count: 1 },
    { title: "Synthetic all-day event", start: "2026-11-02T00:00:00Z", all_day: true, attendee_count: 0 },
    { title: "Synthetic previous day", start: "2026-11-01T04:30:00Z", all_day: false, attendee_count: 0 },
  ],
};

test("Home week assigns dated work and orders repeated DST hours by their actual instant", () => {
  const days = homeWeek({ agenda, calendar, today: "2026-11-01" });
  assert.equal(days.length, 7);
  assert.equal(required(days[0]).day, "2026-11-01");
  assert.deepEqual(
    required(days[0]).dated.map((row) => row.label),
    ["Synthetic contract review"],
  );
  assert.notEqual(required(required(days[0]).dated[0]).time, "All day");
  assert.deepEqual(
    required(days[0]).timed.map((row) => [row.label, row.time]),
    [
      ["Synthetic first 1 AM", "1:30 AM"],
      ["Synthetic second 1 AM", "1:30 AM"],
    ],
  );
  assert.deepEqual(
    required(days[1]).allDay.map((row) => row.label),
    ["Synthetic all-day event"],
  );
  assert.deepEqual(
    required(days[2]).dated.map((row) => row.label),
    ["Synthetic lease date"],
  );
  assert.equal(JSON.stringify(days).includes("Synthetic social setup"), false);
  assert.equal(JSON.stringify(days).includes("Synthetic previous day"), false);
});

test("a clock time names its zone only when it is not Central", () => {
  for (const instant of ["2026-01-15T15:00:00Z", "2026-07-15T14:00:00Z"]) {
    assert.equal(meetingTime(instant, "America/Chicago"), "9:00 AM");
    assert.equal(
      meetingTime(instant, "America/Chicago", { date: true }),
      instant.startsWith("2026-01") ? "Jan 15, 9:00 AM" : "Jul 15, 9:00 AM",
    );
  }
  assert.equal(meetingTime("2026-01-15T15:00:00Z", "America/New_York"), "10:00 AM EST");
  assert.equal(meetingTime("2026-07-15T14:00:00Z", "America/Los_Angeles"), "7:00 AM PDT");
});

test("repeated Central clock labels reuse their formatter", () => {
  const original = Intl.DateTimeFormat;
  let constructions = 0;
  Intl.DateTimeFormat = new Proxy(original, {
    construct(target, args) {
      constructions += 1;
      return Reflect.construct(target, args);
    },
  });
  try {
    assert.deepEqual(
      ["2026-03-08T07:30:00Z", "2026-03-08T08:05:00Z", "2026-11-01T07:30:00Z"].map((instant) =>
        meetingTime(instant, "America/Chicago"),
      ),
      ["1:30 AM", "3:05 AM", "1:30 AM"],
    );
    assert.equal(constructions, 0);
  } finally {
    Intl.DateTimeFormat = original;
  }
});

test("Home week retains partial meeting rows but never presents unavailable rows as current work", () => {
  const partial = homeWeek({ agenda, calendar: { ...calendar, state: "partial" }, today: "2026-11-01" });
  assert.equal(required(partial[0]).timed.length, 2);
  assert.deepEqual(required(partial[0]).timed[1], {
    ...calendar.items[0],
    key: required(required(partial[0]).timed[1]).key,
    type: "meeting",
    day: "2026-11-01",
    label: "Synthetic second 1 AM",
    time: "1:30 AM",
  });
  for (const source of [null, { ...calendar, state: "unavailable" }, { state: "empty", items: [] }]) {
    const days = homeWeek({ agenda, calendar: source, today: "2026-11-01" });
    assert.equal(days.flatMap((day) => day.timed).length, 0);
    assert.deepEqual(
      required(days[0]).dated.map((row) => row.label),
      ["Synthetic contract review"],
    );
  }
});

test("Home week keeps cross-midnight meetings on the Chicago day across spring DST", () => {
  const days = homeWeek({
    today: "2026-03-07",
    calendar: {
      state: "ready",
      items: [
        { title: "Synthetic after spring jump", start: "2026-03-08T08:05:00Z", all_day: false },
        { title: "Synthetic before spring jump", start: "2026-03-08T07:30:00Z", all_day: false },
        { title: "Synthetic late previous evening", start: "2026-03-08T05:30:00Z", all_day: false },
      ],
    },
  });
  assert.deepEqual(
    required(days[0]).timed.map((row) => [row.label, row.time]),
    [["Synthetic late previous evening", "11:30 PM"]],
  );
  assert.deepEqual(
    required(days[1]).timed.map((row) => [row.label, row.time]),
    [
      ["Synthetic before spring jump", "1:30 AM"],
      ["Synthetic after spring jump", "3:05 AM"],
    ],
  );
});

test("Home week retains every coincident meeting and keeps their keys across unrelated source reordering", () => {
  const meeting = {
    title: "Synthetic coincident meeting",
    start: "2026-11-01T06:30:00Z",
    all_day: false,
    attendee_count: 1,
  };
  const other = {
    title: "Synthetic earlier meeting",
    start: "2026-11-01T05:30:00Z",
    all_day: false,
    attendee_count: 0,
  };
  const entries = (items: Meeting[]) =>
    required(homeWeek({ today: "2026-11-01", calendar: { state: "ready", items } })[0]).timed;
  const first = entries([meeting, other, { ...meeting }]);
  const reordered = entries([other, meeting, { ...meeting }]);
  assert.equal(first.length, 3);
  assert.equal(new Set(first.map((row) => row.key)).size, 3);
  assert.deepEqual(
    first.map((row) => row.key),
    reordered.map((row) => row.key),
  );
});

test("Home week uses the chosen meeting timezone without moving date-only commitments", () => {
  const days = homeWeek({ agenda, calendar, today: "2026-11-01", timeZone: "America/New_York" });
  assert.deepEqual(
    required(days[0]).timed.map((row) => [row.label, row.time]),
    [
      ["Synthetic previous day", "12:30 AM EDT"],
      ["Synthetic first 1 AM", "1:30 AM EST"],
      ["Synthetic second 1 AM", "2:30 AM EST"],
    ],
  );
  assert.deepEqual(
    required(days[0]).dated.map((row) => row.label),
    ["Synthetic contract review"],
  );
  assert.deepEqual(
    required(days[1]).allDay.map((row) => row.label),
    ["Synthetic all-day event"],
  );
  const pacific = homeWeek({ agenda, calendar, today: "2026-10-31", timeZone: "America/Los_Angeles" });
  assert.deepEqual(
    required(pacific[0]).timed.map((row) => [row.label, row.time]),
    [
      ["Synthetic previous day", "9:30 PM PDT"],
      ["Synthetic first 1 AM", "11:30 PM PDT"],
    ],
  );
  assert.deepEqual(
    required(pacific[1]).timed.map((row) => [row.label, row.time]),
    [["Synthetic second 1 AM", "12:30 AM PDT"]],
  );
  assert.deepEqual(
    required(pacific[1]).dated.map((row) => row.label),
    ["Synthetic contract review"],
  );
  assert.deepEqual(
    required(pacific[2]).allDay.map((row) => row.label),
    ["Synthetic all-day event"],
  );
});

test("Home week follows the selected timezone through spring DST without inventing the missing hour", () => {
  const days = homeWeek({
    today: "2026-03-08",
    timeZone: "America/New_York",
    calendar: {
      state: "ready",
      items: [
        { title: "Synthetic after spring jump", start: "2026-03-08T07:05:00Z", all_day: false },
        { title: "Synthetic before spring jump", start: "2026-03-08T06:30:00Z", all_day: false },
      ],
    },
  });
  assert.deepEqual(
    required(days[0]).timed.map((row) => [row.label, row.time]),
    [
      ["Synthetic before spring jump", "1:30 AM EST"],
      ["Synthetic after spring jump", "3:05 AM EDT"],
    ],
  );
});
