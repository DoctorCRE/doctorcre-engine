import assert from "node:assert/strict";
import test from "node:test";
import { type BoardRules, comingUp, dealContext, parseCriticalDates } from "../src/ui/home/deal-tiles.ts";

const rules: BoardRules = {
  ...(await import("../js/" + "deal-review-model.js")),
  ...(await import("../js/" + "pipeline-model.js")),
};

const TODAY = "2026-11-25";
const date = (id: string, due_on: string, deal_name = "Example Dental") => ({
  id,
  deal_id: `deal-${id}`,
  deal_name,
  kind: "Due diligence ends",
  due_on,
  done: false,
});
const read = (rows: unknown[]) => ({ schema_version: "calendar-critical-dates.v1", critical_dates: rows });

test("Coming up holds today through 14 days later and leaves passed dates out", () => {
  const dates = parseCriticalDates(
    read([
      date("late", "2026-12-10"),
      date("past", "2026-11-24"),
      date("last", "2026-12-09"),
      date("today", TODAY),
      date("long-past", "2026-10-02"),
      date("tomorrow-b", "2026-11-26", "Sample Vision"),
      date("tomorrow-a", "2026-11-26", "Example Dental"),
    ]),
  );
  assert.deepEqual(
    comingUp(dates, TODAY).map(({ id }) => id),
    ["today", "tomorrow-a", "tomorrow-b", "last"],
  );
});

test("Coming up leaves out done dates and refuses a malformed read", () => {
  assert.deepEqual(parseCriticalDates(read([{ ...date("done", TODAY), done: true }])), []);
  assert.throws(() => parseCriticalDates(read([{ ...date("bad", TODAY), due_on: "2026-11-25T00:00:00Z" }])));
  assert.throws(() => parseCriticalDates({ schema_version: "calendar-critical-dates.v0", critical_dates: [] }));
});

const deal = (id: string, fields: Record<string, unknown> = {}) => ({
  id,
  name: `Example ${id}`,
  owner: "joe",
  phase: "Research",
  attention: null,
  open_actions: [{ id: `step-${id}`, owner: "joe", due_on: "2026-11-01", description: "Call the landlord" }],
  ...fields,
});

test("Home gets move context from the open Local Deals columns", () => {
  const glance = dealContext(
    {
      deals: [
        deal("site", {
          phase: "Site selection",
          open_actions: [
            null,
            { description: " " },
            { description: "Call the landlord", due_on: "2026-11-27" },
            { description: "Send the plans" },
          ],
          last_step: { summary: "Reviewed the plans.", occurred_at: "2026-11-25T02:30:00Z" },
          last_touch: "2026-11-21",
        }),
        deal("prospect", {
          phase: "On Deck",
          open_actions: [{ description: "Send the plans", due_on: "tomorrow" }],
          last_step: { summary: {}, occurred_at: null },
          last_touch: "2026-11-20",
        }),
        deal("legal", { phase: "Legal", open_actions: [], last_touch: "unknown" }),
        deal("parked", { operating_state: "parked" }),
        deal("closed", { phase: "Closed" }),
        deal("national", { workspace_kind: "national_account" }),
      ],
    },
    rules,
  );
  assert.deepEqual(glance, {
    site: {
      stage: "Site Selection",
      next: { text: "Call the landlord", due: "2026-11-27" },
      last: { text: "Reviewed the plans.", day: "2026-11-24" },
    },
    prospect: {
      stage: "Prospective Client",
      next: { text: "Send the plans", due: null },
      last: { text: null, day: "2026-11-20" },
    },
    legal: { stage: "Legal", next: null, last: null },
  });
});

test("Coming up keeps earlier commitments first and breaks same-day ties for the viewer", () => {
  const rows = parseCriticalDates(
    read([
      { ...date("tomorrow", "2026-11-26"), owner: "example" },
      { ...date("other", TODAY, "A Sample"), owner: "other" },
      { ...date("mine", TODAY, "B Sample"), owner: "example" },
    ]),
  );
  assert.deepEqual(
    comingUp(rows, TODAY, "example").map(({ id }) => id),
    ["mine", "other", "tomorrow"],
  );
});
