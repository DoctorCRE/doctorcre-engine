import assert from "node:assert/strict";
import test from "node:test";
import { comingUp, dealContext, parseCriticalDates, parseHomeDeals } from "../src/ui/home/deal-tiles.ts";

const { columnBySlug } = await import("../js/" + "pipeline-model.js");
const columnLabel = (phase: string): string | undefined => columnBySlug(phase)?.label;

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
  phase: "research",
  next: null,
  last: null,
  ...fields,
});

test("Home gets move context for the deals in Local Deals columns, under the board's labels", () => {
  const deals = parseHomeDeals(
    {
      deals: [
        deal("site", {
          phase: "site_selection",
          next: { text: "Call the landlord", due: "2026-11-27" },
          last: { text: "Reviewed the plans.", day: "2026-11-24" },
        }),
        deal("prospect", {
          phase: "pending",
          next: { text: "Send the plans", due: null },
          last: { text: null, day: "2026-11-20" },
        }),
        deal("diligence", { phase: "due_diligence" }),
        deal("national", { phase: null, owner: "dell" }),
      ],
    },
    columnLabel,
  );
  assert.deepEqual(
    deals.map(({ id, stage }) => [id, stage]),
    [
      ["site", "Site Selection"],
      ["prospect", "Prospective Client"],
      ["diligence", "Due Diligence"],
      ["national", null],
    ],
  );
  assert.deepEqual(dealContext(deals), {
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
    diligence: { stage: "Due Diligence", next: null, last: null },
  });
});

test("Home refuses a malformed deals read", () => {
  for (const answer of [null, { deals: null }, { deals: [deal("bad", { next: { text: 1, due: null } })] }])
    assert.throws(() => parseHomeDeals(answer, columnLabel), /Deals unavailable/);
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
