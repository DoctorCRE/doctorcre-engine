import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { transformSync } from "esbuild";
import { meetingRows } from "../src/ui/home/today-lines.ts";
import { meetingPrep } from "./fixtures/home-meeting-prep.ts";
import { homeReminder } from "./fixtures/home-reminder.ts";

const uiSource = new URL("../src/ui/", import.meta.url).href;
const hook = registerHooks({
  load(url, context, next) {
    if (!url.startsWith(uiSource) || !url.endsWith(".tsx")) return next(url, context);
    return {
      format: "module",
      source: transformSync(readFileSync(new URL(url), "utf8"), { loader: "tsx", jsx: "automatic" }).code,
      shortCircuit: true,
    };
  },
});
const { docsRead, stakesInPlay } = await import("../src/ui/home/briefing.ts");
const { parseEngineDashboardCard } = await import("../src/ui/home/inbox.tsx");
const { queueMoves } = await import("../src/ui/home/move-queue.ts");
test.after(() => hook.deregister());

const today = "2026-12-14";
const now = Date.parse("2026-12-14T14:05:00Z");
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const card = (n: number, fields: Record<string, unknown>) =>
  parseEngineDashboardCard(
    {
      ...homeReminder,
      card_id: `next_action:${uuid(n)}`,
      item_id: `next_action:${uuid(n)}`,
      source_id: uuid(n),
      action_id: uuid(n),
      merged_source_ids: [uuid(n)],
      due_on: today,
      ...fields,
    },
    {},
  );
const harborview = card(1, {
  context_label: "Harborview Family Dental",
  deal_id: uuid(11),
  estimated_fee: 18_400,
});
const brightwater = card(2, {
  context_label: "Brightwater Pediatrics",
  deal_id: null,
  display_deal: { id: uuid(12), name: "Brightwater Pediatrics" },
  estimated_fee: 54_200,
});
const cypress = card(3, {
  context_label: "Cypress Ridge Dermatology",
  deal_id: uuid(13),
  estimated_fee: 62_400,
  section: "working",
  tile: "waiting",
});
const noFee = card(4, {
  title: "Confirm vendor availability",
  context_label: null,
  deal_id: null,
});
const prep = {
  ...meetingPrep,
  meeting_id: "expansion",
  subject: "Expansion call",
  deal_id: uuid(13),
  deal_name: "Cypress Ridge Dermatology",
  estimated_fee: 62_400,
  day_label: "Today",
  start_at: "2026-12-14T16:30:00Z",
  end_at: "2026-12-14T17:15:00Z",
};
const rows = meetingRows(
  {
    items: [{ key: prep.meeting_id, title: prep.subject, start: prep.start_at, end: prep.end_at }],
    reviews: [],
  },
  today,
  0,
  [],
);
const feed = (reminders: (typeof harborview)[], waiting = [cypress], preps: (typeof prep)[] = []) =>
  queueMoves({ reminders, inbox: [], waiting }, [], [], [], today, "Dell", preps);

test("Doc's read names the highest-fee actionable deal, then updates after it leaves the feed", () => {
  assert.equal(
    docsRead(feed([harborview, brightwater, noFee]), today, now, rows),
    "4 moves. Start with Brightwater Pediatrics: largest fee today. Next meeting 10:30 AM.",
  );
  assert.equal(
    docsRead(feed([harborview, noFee]), today, now, rows),
    "3 moves. Start with Harborview Family Dental: largest fee today. Next meeting 10:30 AM.",
  );
});

test("Doc's read gives the lead prep time once when it is for the next meeting", () => {
  assert.equal(
    docsRead(feed([harborview, brightwater, noFee], [cypress], [prep]), today, now, rows),
    "5 moves. Start with Cypress Ridge Dermatology: 10:30 AM prep.",
  );
});

test("Doc's read handles one unnamed overdue move and an agenda with no meeting ahead", () => {
  const late = card(5, { title: "Confirm access", context_label: null, due_on: "2026-12-13", days_late: 1 });
  assert.equal(
    docsRead(feed([late], []), today, Date.parse(prep.end_at), rows),
    "1 move. Start with Confirm access: 1 day late.",
  );
  assert.equal(docsRead(feed([], [cypress]), today, now), "1 move.");
});

test("Doc's read waits for the dashboard and omits the meeting line when its read is unavailable", () => {
  assert.equal(docsRead(undefined, today, now, rows), null);
  assert.equal(
    docsRead(feed([brightwater], []), today, now),
    "1 move. Start with Brightwater Pediatrics: largest fee today.",
  );
  assert.equal(docsRead([], today, now), null);
});

test("Stakes in play includes work in motion, counts a deal once, and updates after a completed move leaves", () => {
  const duplicate = card(6, { deal_id: uuid(12), estimated_fee: 54_200 });
  const nullFee = card(7, { deal_id: uuid(14), estimated_fee: null });
  const missingFee = card(8, { deal_id: uuid(15) });
  assert.deepEqual(
    stakesInPlay(feed([harborview, brightwater, duplicate, noFee, nullFee, missingFee], [cypress], [prep])),
    {
      estimatedFee: 135_000,
      dealCount: 3,
      overdueCount: 0,
    },
  );
  assert.deepEqual(stakesInPlay(feed([harborview, noFee])), { estimatedFee: 80_800, dealCount: 2, overdueCount: 0 });
});

test("Stakes in play waits for the dashboard and counts overdue moves separately from today's fees", () => {
  const late = card(9, { deal_id: uuid(16), due_on: "2026-12-12", days_late: 2, estimated_fee: 42_000 });
  const later = card(10, { deal_id: uuid(17), due_on: "2026-12-16", estimated_fee: 52_000 });
  assert.equal(stakesInPlay(undefined), null);
  assert.deepEqual(stakesInPlay(feed([late, later, harborview], [])), {
    estimatedFee: 18_400,
    dealCount: 1,
    overdueCount: 1,
  });
  assert.deepEqual(stakesInPlay([]), { estimatedFee: 0, dealCount: 0, overdueCount: 0 });
});
