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

test("the review row leaves out empty and catch-all parking reasons", () => {
  const labels = { person: () => "Joe", date: () => null };
  for (const reason of ["other", "", "  ", null]) {
    assert.deepEqual(reviewFactLines(parseReviewFacts({ blocker: { kind: "parked", reason } }), labels), ["Parked"]);
  }
});

test("the review row names the decision in partner language", () => {
  const labels = { person: () => "Joe", date: () => null };
  for (const [kind, label] of [
    ["next_step", "next step"],
    ["next_step_done", "complete a step"],
    ["phase_move", "move to another stage"],
    ["new_lead", "add a lead"],
    ["lead_stage_move", "move a lead to another stage"],
    ["file_to_deal", "file an email"],
    ["possible_new_deal", "start a deal"],
    ["email_lead", "add a lead from email"],
    ["log_call", "log a call"],
    ["workflow_step", "playbook step"],
  ]) {
    assert.deepEqual(reviewFactLines(parseReviewFacts({ next_decision: { kind } }), labels), [`Decision: ${label}`]);
  }
});

test("a decision without other changes only shows the decision and who is up", () => {
  const facts = parseReviewFacts({
    since_review: { status: "changed", highlights: [] },
    ball: "joe",
    next_decision: { kind: "workflow_step" },
  });
  assert.deepEqual(reviewFactLines(facts, { person: () => "Joe", date: () => null }), [
    "Waiting on Joe",
    "Joe's call: playbook step",
  ]);
});
