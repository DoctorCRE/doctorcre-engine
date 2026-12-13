import assert from "node:assert/strict";
import test from "node:test";

import { parseReviewFacts, reviewFactLines } from "../src/ui/monday-review-facts.ts";

const labels = {
  person: (slug: string | null) => (slug === "dell" ? "Dell" : slug === "joe" ? "Joe" : "Someone"),
  date: (day: string) => `on ${day}`,
};

test("a review row names the changes, the ball, the blocker, the decision and a handoff", () => {
  const facts = parseReviewFacts({
    since_review: { since: "2026-12-02T15:00:00+00:00", reviewed_before: true, activities: 1, phase_moves: 2 },
    ball: "dell",
    blocker: { kind: "held", until: "2099-01-01" },
    next_decision: { kind: "next_step", ball: "dell" },
    handoff: { ask_id: "ask", from: "joe", what: "Send the buyer packet", due_on: "2026-12-10" },
  });
  assert.deepEqual(reviewFactLines(facts, labels), [
    "Since the last review: 1 touch, 2 phase moves",
    "Ball: Dell",
    "Blocker: Held until on 2099-01-01",
    "Decision waiting: next step",
    "Handed over by Joe: Send the buyer packet · Due on 2026-12-10",
  ]);
});

test("a never-reviewed, quiet, unparked row says so and shows no blocker, decision or handoff", () => {
  const facts = parseReviewFacts({
    since_review: { since: "2026-11-30T06:00:00+00:00", reviewed_before: false, activities: 0, phase_moves: 0 },
    ball: null,
    blocker: null,
    next_decision: null,
    handoff: null,
  });
  assert.deepEqual(reviewFactLines(facts, labels), ["Since last Monday: no changes"]);
  assert.deepEqual(
    reviewFactLines(parseReviewFacts({ blocker: { kind: "parked", reason: "client_paused" } }), labels),
    ["Blocker: Parked: client paused"],
  );
  assert.deepEqual(reviewFactLines(parseReviewFacts({}), labels), []);
});
