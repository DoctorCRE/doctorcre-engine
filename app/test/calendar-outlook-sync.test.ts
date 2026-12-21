import assert from "node:assert/strict";
import test from "node:test";
import { calendarAsOf, readMeetings } from "../src/ui/js/calendar-model.ts";

const now = Date.parse("2026-12-21T17:00:00Z");
const range = { from: "2026-12-20", to: "2026-12-26" };
const section = (partner: string, fields: Record<string, unknown>) => ({
  partner,
  name: `${partner === "joe" ? "Joe" : "Dell"} Example`,
  state: "ready",
  reason: null,
  notes: [],
  items: [],
  ...fields,
});
const label = async (...meetings: object[]) => {
  const read = await readMeetings(
    { getCalendarMeetings: async () => ({ schema_version: "calendar-meetings.v1", meetings, tours: emptyTours }) },
    range,
  );
  return calendarAsOf("Updated 11:00 AM", read.outlook, now);
};
const emptyTours = { state: "empty", reason: null, items: [] };

test("Calendar says how long ago Outlook synced and how far ahead it reaches, in Central time", async () => {
  assert.equal(
    await label(
      section("joe", { observed_at: "2026-12-21T16:48:00Z", window_end: "2027-01-05T05:30:00Z", stale: false }),
      section("dell", { observed_at: "2026-12-21T16:55:00Z", window_end: "2027-01-06T15:00:00Z", stale: false }),
    ),
    "Updated 11:00 AM · Outlook synced 12 min ago · through Jan 4",
  );
  assert.equal(
    await label(section("joe", { observed_at: "2026-12-21T14:00:00Z", window_end: null, stale: false })),
    "Updated 11:00 AM · Outlook synced 3 hr ago",
  );
  assert.equal(
    await label(section("joe", { observed_at: "2026-12-21T16:59:40Z", window_end: null, stale: false })),
    "Updated 11:00 AM · Outlook synced just now",
  );
});

test("Calendar's reach names the last Central day the stored agenda covers, not its exclusive cutoff", async () => {
  // Cutoffs as studio/mail/agenda.py writes them: Central midnight fourteen days after the sync's Central day.
  const reach = async (window_end: string) =>
    label(section("joe", { observed_at: "2026-12-21T16:48:00Z", window_end, stale: false }));
  const cutoffs: [string, string][] = [
    ["2027-01-04T06:00:00+00:00", "Jan 3"],
    ["2027-01-04T06:00:00Z", "Jan 3"],
    ["2027-06-15T05:00:00+00:00", "Jun 14"],
    ["2027-03-15T05:00:00+00:00", "Mar 14"],
    ["2027-11-08T06:00:00+00:00", "Nov 7"],
    ["2027-01-04T05:59:59.999Z", "Jan 3"],
    ["2027-01-04T06:00:00.001Z", "Jan 4"],
  ];
  for (const [cutoff, day] of cutoffs) {
    assert.equal(await reach(cutoff), `Updated 11:00 AM · Outlook synced 12 min ago · through ${day}`, cutoff);
  }
});

test("Calendar leads with the partner whose Outlook is behind or not synced", async () => {
  assert.equal(
    await label(
      section("joe", { observed_at: "2026-12-21T16:48:00Z", window_end: null, stale: false }),
      section("dell", { state: "partial", observed_at: "2026-12-18T04:00:00Z", window_end: null, stale: true }),
    ),
    "Dell's Outlook behind (last synced Dec 17) · Updated 11:00 AM",
  );
  assert.equal(
    await label(
      section("joe", { state: "unavailable", observed_at: null, window_end: null, stale: false }),
      section("dell", { observed_at: "2026-12-21T16:48:00Z", window_end: null, stale: false }),
    ),
    "Joe's Outlook not synced · Updated 11:00 AM",
  );
});

test("Calendar says nothing about Outlook when meetings are off or could not be read", async () => {
  assert.equal(calendarAsOf("Updated 11:00 AM", [], now), "Updated 11:00 AM");
  const read = await readMeetings({}, range);
  assert.deepEqual(read.outlook, []);
});
