import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { mountDateInput } from "../src/ui/date-input.ts";
import { businessDateChoices, businessDay, meetingTime, parseBusinessDate } from "../src/ui/js/business-date.ts";

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Expected a value");
  return value;
}
type BusinessDate = {
  overnightCutoff: (now: Date) => string;
};
function isBusinessDate(value: unknown): value is BusinessDate {
  return (
    typeof value === "object" &&
    value !== null &&
    "overnightCutoff" in value &&
    typeof value.overnightCutoff === "function"
  );
}
const businessDate: unknown = await import(import.meta.resolve("../src/ui/js/business-date.ts"));
if (!isBusinessDate(businessDate)) throw new Error("Missing expected exports from ../src/ui/js/business-date.ts");
const { overnightCutoff } = businessDate;
type CalendarModel = {
  localToday: (now: Date) => string;
  toDay: (date: string) => string;
};
function isCalendarModel(value: unknown): value is CalendarModel {
  return (
    typeof value === "object" &&
    value !== null &&
    "localToday" in value &&
    typeof value.localToday === "function" &&
    "toDay" in value &&
    typeof value.toDay === "function"
  );
}
const calendarModel: unknown = await import(import.meta.resolve("../src/ui/js/calendar-model.ts"));
if (!isCalendarModel(calendarModel)) throw new Error("Missing expected exports from ../src/ui/js/calendar-model.ts");
const { localToday, toDay } = calendarModel;

const boundaries: [string, string, string][] = [
  ["2026-10-24T04:59:59Z", "2026-10-23", "2026-10-22T22:00:00.000Z"],
  ["2026-10-24T05:00:00Z", "2026-10-24", "2026-10-23T22:00:00.000Z"],
  ["2026-01-24T05:59:59Z", "2026-01-23", "2026-01-22T23:00:00.000Z"],
  ["2026-01-24T06:00:00Z", "2026-01-24", "2026-01-23T23:00:00.000Z"],
  ["2026-03-08T07:59:59Z", "2026-03-08", "2026-03-07T23:00:00.000Z"],
  ["2026-03-08T08:00:00Z", "2026-03-08", "2026-03-07T23:00:00.000Z"],
  ["2026-03-09T13:00:00Z", "2026-03-09", "2026-03-08T22:00:00.000Z"],
  ["2026-11-01T06:59:59Z", "2026-11-01", "2026-10-31T22:00:00.000Z"],
  ["2026-11-01T07:00:00Z", "2026-11-01", "2026-10-31T22:00:00.000Z"],
  ["2026-11-02T14:00:00Z", "2026-11-02", "2026-11-01T23:00:00.000Z"],
];
for (const [instant, day, cutoff] of boundaries)
  test(`Chicago calendar and overnight boundary at ${instant}`, () => {
    const now = new Date(instant);
    assert.equal(businessDay(now), day);
    assert.equal(businessDay(now), day);
    assert.equal(localToday(now), day);
    assert.equal(overnightCutoff(now), cutoff);
  });

test("Central meeting labels reuse both formats across daylight saving changes", (t) => {
  const zone = "America/Chicago";
  meetingTime("2026-01-01T06:00:00Z", zone);
  meetingTime("2026-01-01T06:00:00Z", zone, { date: true });
  const formatter = t.mock.method(Intl, "DateTimeFormat");
  for (const [instant, day, time] of [
    ["2026-01-01T05:59:00Z", "Dec 31", "11:59 PM"],
    ["2026-01-01T06:00:00Z", "Jan 1", "12:00 AM"],
    ["2026-03-08T07:59:59Z", "Mar 8", "1:59 AM"],
    ["2026-03-08T08:00:00Z", "Mar 8", "3:00 AM"],
    ["2026-07-15T17:00:00Z", "Jul 15", "12:00 PM"],
    ["2026-11-01T06:59:59Z", "Nov 1", "1:59 AM"],
    ["2026-11-01T07:00:00Z", "Nov 1", "1:00 AM"],
  ] as const) {
    assert.equal(meetingTime(instant, zone), time);
    assert.equal(meetingTime(instant, zone, { date: true }), `${day}, ${time}`);
  }
  assert.equal(formatter.mock.callCount(), 0);
});

test("Regina meeting labels name CST only when Chicago observes daylight time", () => {
  assert.equal(meetingTime("2026-01-15T15:05:00Z", "America/Regina", { date: true }), "Jan 15, 9:05 AM");
  assert.equal(meetingTime("2026-07-15T15:05:00Z", "America/Regina", { date: true }), "Jul 15, 9:05 AM CST");
});

test("date-only and serialized DATE values keep their day while due eligibility uses Chicago", () => {
  function section<T>(items: T[]) {
    return { state: items.length ? "ready" : "empty", items };
  }
  const data = {
    sponsor: "joe",
    sections: {
      today: section([
        {
          id: "demo-action",
          item_kind: "next_action",
          subject_type: "person",
          what: "Demo midnight action",
          due_on: "2026-10-24T00:00:00.000Z",
        },
      ]),
      deals: section([]),
      loops: section([]),
    },
  };
  assert.equal(toDay(required(data.sections.today.items[0]).due_on), "2026-10-24");
});

const opening = new Date("2026-12-01T05:59:59Z"); // Still Monday, Nov 30 in Central.

test("the five choices use the Central date across month and year boundaries", () => {
  assert.deepEqual(businessDateChoices(opening), [
    { label: "Today", day: "2026-11-30" },
    { label: "Tomorrow", day: "2026-12-01" },
    { label: "Next Monday", day: "2026-12-07" },
    { label: "In 2 weeks", day: "2026-12-14" },
    { label: "End of month", day: "2026-11-30" },
  ]);
  const yearEnd = new Date("2027-01-01T05:59:59Z");
  assert.equal(required(businessDateChoices(yearEnd)[1]).day, "2027-01-01");
  assert.equal(required(businessDateChoices(new Date("2027-01-01T06:00:00Z"))[0]).day, "2027-01-01");
  assert.equal(required(businessDateChoices(new Date("2026-11-29T15:00:00Z"))[2]).day, "2026-11-30");
  assert.equal(required(businessDateChoices(new Date("2027-03-14T05:59:59Z"))[1]).day, "2027-03-14");
});

test("Q22 resolves bare names within the Central week or year and asks before rollover", () => {
  assert.deepEqual(parseBusinessDate(" Fri ", opening), { status: "ready", day: "2026-12-04" });
  assert.deepEqual(parseBusinessDate("dec 4", opening), { status: "ready", day: "2026-12-04" });
  assert.deepEqual(parseBusinessDate("mon", opening), { status: "ambiguous", needs: "date" });
  const thursday = new Date("2026-12-03T15:00:00Z");
  assert.deepEqual(parseBusinessDate("mon", thursday), { status: "ambiguous", needs: "date" });
  const yearEnd = new Date("2027-01-01T05:59:59Z");
  assert.deepEqual(parseBusinessDate("jan 1", yearEnd), { status: "ambiguous", needs: "year" });
  assert.deepEqual(parseBusinessDate("jan 1 2027", yearEnd), { status: "ready", day: "2027-01-01" });
  assert.deepEqual(parseBusinessDate("1/2", opening), { status: "ambiguous", needs: "date" });
});

test("explicit calendar dates preserve the typed day and impossible dates are refused", () => {
  assert.deepEqual(parseBusinessDate("2024-02-29", opening), { status: "ready", day: "2024-02-29" });
  assert.deepEqual(parseBusinessDate("February 29, 2024", opening), { status: "ready", day: "2024-02-29" });
  for (const text of ["2026-02-29", "Apr 31 2026", "Dec 0", "02/31/2026", "2026-12-04T00:00:00Z", "Friday-ish"]) {
    assert.deepEqual(parseBusinessDate(text, opening), { status: "invalid" }, text);
  }
  assert.deepEqual(parseBusinessDate(" ", opening), { status: "empty" });
});

test("the standalone editor previews selections and keeps invalid input out of the save value", () => {
  const { document, Event } = new JSDOM("<form></form>").window;
  const form = required(document.querySelector("form"));
  const changes: (string | null | undefined)[] = [];
  mountDateInput(form, {
    label: "Due date",
    now: opening,
    allows: (day) => day >= "2026-12-01",
    onChange: (day) => changes.push(day),
  });
  const type = required(form.querySelector<HTMLInputElement>('input[type="text"]'));
  assert.equal(required(required(type.labels)[0]).textContent, "Due date");
  const calendar = required(form.querySelector<HTMLInputElement>('input[type="date"]'));
  const preview = required(form.querySelector("output"));
  const chip = (label: string) =>
    required([...form.querySelectorAll("button")].find((button) => button.textContent === label));
  const enter = (value: string) => {
    type.value = value;
    type.dispatchEvent(new Event("input"));
  };

  assert.equal(chip("Today").disabled, true);
  chip("Tomorrow").click();
  assert.match(preview.textContent, /Dec.*1.*2026/);
  assert.equal(changes.at(-1), "2026-12-01");
  enter("fri");
  assert.equal(changes.at(-1), "2026-12-04");
  enter("mon");
  assert.match(preview.textContent, /specific date/i);
  assert.equal(changes.at(-1), undefined);
  assert.equal(form.checkValidity(), false);
  enter("jan 1");
  assert.match(preview.textContent, /year/i);
  enter("2026-11-29");
  assert.equal(changes.at(-1), undefined);
  assert.equal(form.checkValidity(), false);
  calendar.value = "2026-12-06";
  calendar.dispatchEvent(new Event("input"));
  assert.equal(form.checkValidity(), true);
  assert.equal(changes.at(-1), "2026-12-06");
  enter("");
  assert.equal(changes.at(-1), null);
});
