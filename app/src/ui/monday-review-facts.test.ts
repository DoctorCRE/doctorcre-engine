import assert from "node:assert/strict";
import test from "node:test";
import { parseReviewFacts, reviewFactLines } from "./monday-review-facts.ts";

test("the review line uses weekly highlights and falls back to counts during rollout", () => {
  const labels = { person: () => "Joe", date: () => null };
  const since = { reviewed_before: true, activities: 2, phase_moves: 1 };
  const lines = (since_review: Record<string, unknown>) => reviewFactLines(parseReviewFacts({ since_review }), labels);
  assert.deepEqual(lines({ ...since, status: "changed", highlights: ["Moved to Research", "2 emails"] }), [
    "Changed: Moved to Research · 2 emails",
  ]);
  assert.deepEqual(lines({ ...since, status: "changed" }), ["Changed: 2 touches, 1 phase move"]);
  assert.deepEqual(lines(since), ["Since the last review: 2 touches, 1 phase move"]);
});
