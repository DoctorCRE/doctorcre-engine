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
  return calendarAsOf(read.outlook, now);
};
const emptyTours = { state: "empty", reason: null, items: [] };

test("Calendar shows the oldest Outlook sync only after one hour", async () => {
  assert.equal(
    await label(
      section("joe", { observed_at: "2026-12-21T16:48:00Z", window_end: "2027-01-05T05:30:00Z", stale: false }),
      section("dell", { observed_at: "2026-12-21T16:55:00Z", window_end: "2027-01-06T15:00:00Z", stale: false }),
    ),
    "",
  );
  assert.equal(
    await label(section("joe", { observed_at: "2026-12-21T14:00:00Z", window_end: null, stale: false })),
    "Outlook synced 3 hr ago",
  );
  assert.equal(
    await label(section("joe", { observed_at: "2026-12-21T16:59:40Z", window_end: null, stale: false })),
    "",
  );
});

test("Calendar stays quiet at exactly one hour", async () => {
  assert.equal(await label(section("joe", { observed_at: "2026-12-21T16:00:00Z" })), "");
  assert.equal(await label(section("joe", { observed_at: "2026-12-21T15:59:59Z" })), "Outlook synced 1 hr ago");
});

test("Calendar leads with the partner whose Outlook is behind or not synced", async () => {
  assert.equal(
    await label(
      section("joe", { observed_at: "2026-12-21T16:48:00Z", window_end: null, stale: false }),
      section("dell", { state: "partial", observed_at: "2026-12-18T04:00:00Z", window_end: null, stale: true }),
    ),
    "Dell's Outlook behind (last synced Dec 17)",
  );
  assert.equal(
    await label(
      section("joe", { state: "unavailable", observed_at: null, window_end: null, stale: false }),
      section("dell", { observed_at: "2026-12-21T16:48:00Z", window_end: null, stale: false }),
    ),
    "Joe's Outlook not synced",
  );
});

test("Calendar says nothing about Outlook when meetings are off or could not be read", async () => {
  assert.equal(calendarAsOf([], now), "");
  const read = await readMeetings({}, range);
  assert.deepEqual(read.outlook, []);
});
