import assert from "node:assert/strict";
import test from "node:test";
import { cardDueLabel, cardPill } from "../src/ui/card-due.ts";

test("a board card names its due day plainly and marks today and late", () => {
  assert.deepEqual(cardDueLabel("2026-11-23", "2026-11-23"), { text: "Due today", tone: "today" });
  assert.deepEqual(cardDueLabel("2026-11-18", "2026-11-23"), { text: "Due Nov 18", tone: "late" });
  assert.deepEqual(cardDueLabel("2026-12-04", "2026-11-23"), { text: "Due Dec 4", tone: "" });
  assert.deepEqual(cardDueLabel("2027-01-05", "2026-11-23"), { text: "Due Jan 5, 2027", tone: "" });
});

test("a board card pill keeps the engine's wording and tones only a passed date as danger", () => {
  const reason = "Critical date due 2026-11-20.";
  assert.deepEqual(cardPill({ label: "Date overdue", reason }), { label: "Date overdue", reason, status: "danger" });
  for (const label of ["Date today", "Date in 3d", "Reply due"])
    assert.equal(cardPill({ label, reason })?.status, "warn");
  assert.equal(cardPill(null), null);
});
