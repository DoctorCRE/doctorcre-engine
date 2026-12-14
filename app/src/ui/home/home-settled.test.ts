import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { transformSync } from "esbuild";
import { meetingPrep } from "../../../test/fixtures/home-meeting-prep.ts";
import { homeReminder } from "../../../test/fixtures/home-reminder.ts";

const uiSource = new URL("../", import.meta.url).href;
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
const { docActivity, docsTake, docWork } = await import("./briefing.ts");
const { parseEngineDashboardCard } = await import("./inbox.tsx");
const { moveTone, queueMoves } = await import("./move-queue.ts");
const { startsIn } = await import("./today-lines.ts");
test.after(() => hook.deregister());

const today = "2026-12-14";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const card = (n: number, fields: Record<string, unknown> = {}) =>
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
const draft = (n: number, fields: Record<string, unknown> = {}) =>
  Object.assign(
    card(n, {
      context_label: "Brightwater Pediatrics",
      deal_id: uuid(20 + n),
      estimated_fee: 54_200,
      ...fields,
    }),
    { reply_draft_id: uuid(n), reply_draft_status: "pending" },
  );
const step = card(1, { context_label: "Harborview Family Dental", estimated_fee: 18_400 });
const pending = draft(2);
const sending = draft(3, { section: "working", tile: "waiting", context_label: "Cypress Ridge Dermatology" });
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
const feed = (reminders: (typeof step)[], inbox: (typeof step)[] = [], waiting: (typeof step)[] = [], preps = [prep]) =>
  queueMoves({ reminders, inbox, waiting }, [], [], [], today, "Dell", preps);

test("Doc's activity counts the drafts, briefs and sends Doc prepared, and stays quiet when there are none", () => {
  assert.equal(docActivity(feed([step], [pending], [sending])), "Doc prepared · 1 draft · 1 prep · 1 in motion");
  assert.equal(docActivity(feed([step], [pending, draft(4)], [], [])), "Doc prepared · 2 drafts");
  assert.equal(docActivity(feed([step], [], [], [])), null);
  assert.equal(docActivity(undefined), null);
});

test("Doc's work ignores failed, approved, and sent fallback reply drafts", () => {
  const fallback = (n: number, status: "failed" | "approved" | "sent") =>
    Object.assign(card(n, { context_label: "Brightwater Pediatrics", deal_id: uuid(40 + n) }), {
      fallback_reply_draft: { id: uuid(n), version: "v1", status },
    });
  const moves = feed([step], [fallback(7, "failed"), fallback(8, "approved"), fallback(9, "sent")], [], []);
  for (const id of [uuid(7), uuid(8), uuid(9)]) {
    const move = moves.find((candidate) => candidate.id.includes(id));
    assert.ok(move);
    assert.equal(docWork(move), null);
    assert.equal(docsTake(move, moves, today), null);
  }
  assert.equal(docActivity(moves), null);
});

test("Doc's take says what Doc did for the move and why it leads, and nothing for a plain step", () => {
  const moves = feed([step], [pending], [sending], []);
  const move = (id: string) => moves.find((candidate) => candidate.id.includes(id));
  const lead = move(uuid(2));
  const plain = move(uuid(1));
  const inMotion = move(uuid(3));
  assert.ok(lead && plain && inMotion);
  assert.equal(
    docsTake(lead, moves, today),
    "Doc drafted this reply. Check it, then send. Start here: largest fee today.",
  );
  assert.equal(docsTake(inMotion, moves, today), "Doc's reply is already in motion.");
  assert.equal(docsTake(plain, moves, today), null);
  const withPrep = feed([step], [pending]);
  const brief = withPrep.find((candidate) => candidate.kind === "prep");
  assert.ok(brief);
  assert.equal(docsTake(brief, withPrep, today), "Doc built this meeting brief. Start here: 10:30 AM prep.");
  const overdueWithWhy = card(6, {
    due_on: "2026-12-12",
    days_late: 2,
  });
  const overdueMoves = feed([overdueWithWhy, step], [], [], []);
  const overdueLead = overdueMoves[0];
  assert.ok(overdueLead);
  assert.equal(
    docsTake(overdueLead, overdueMoves, today),
    "Clear this first to keep the deal moving, or ask Doc below to draft an update.",
  );
  assert.equal(
    docsTake(overdueLead, overdueMoves, today, "Send counter LOI after Thursday showing"),
    "Clear this first so you can send counter LOI after Thursday showing, or ask Doc to draft it.",
  );
});

test("A move's dot marks late work first, then its line of work", () => {
  const late = card(5, { due_on: "2026-12-12", days_late: 2 });
  const [overdue, ...rest] = feed([late, step], [], [], [prep]);
  assert.equal(overdue && moveTone(overdue), "danger");
  assert.deepEqual(
    rest.map((move) => moveTone(move)),
    ["prep", "deal"],
  );
});

test("The ribbon's cue counts down in minutes, then hours and minutes", () => {
  const start = "2026-12-14T16:30:00Z";
  assert.equal(startsIn(start, Date.parse("2026-12-14T15:40:00Z")), "50m");
  assert.equal(startsIn(start, Date.parse("2026-12-14T15:25:00Z")), "1h 5m");
  assert.equal(startsIn(start, Date.parse("2026-12-14T14:30:00Z")), "2h");
  assert.equal(startsIn(start, Date.parse("2026-12-14T16:29:30Z")), "1m");
});
