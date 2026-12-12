import assert from "node:assert/strict";
import test from "node:test";
import { cardDueLabel, cardPill } from "../src/ui/card-due.ts";

test("a board card names its due day plainly and marks today and late", () => {
  assert.deepEqual(cardDueLabel("2026-11-23", "2026-11-23"), { text: "Due today", tone: "today" });
  assert.deepEqual(cardDueLabel("2026-11-18", "2026-11-23"), { text: "Due Nov 18", tone: "late" });
  assert.deepEqual(cardDueLabel("2026-12-04", "2026-11-23"), { text: "Due Dec 4", tone: "" });
  assert.deepEqual(cardDueLabel("2027-01-05", "2026-11-23"), { text: "Due Jan 5, 2027", tone: "" });
});

test("a board card pill keeps the engine's wording, distinguishes dates from replies, and marks a passed date as danger", () => {
  const reason = "Critical date due 2026-11-20.";
  assert.deepEqual(cardPill({ label: "Date overdue", reason }), {
    label: "Date overdue",
    reason,
    status: "danger",
    icon: "clock",
  });
  for (const label of ["Date today", "Date in 3d"])
    assert.deepEqual(cardPill({ label, reason }), { label, reason, status: "warn", icon: "clock" });
  const reply = { label: "Reply due", reason: "An email is unanswered." };
  assert.deepEqual(cardPill(reply), { ...reply, status: "warn", icon: "mail" });
  assert.equal(cardPill(null), null);
});
