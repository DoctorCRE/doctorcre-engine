import assert from "node:assert/strict";
import test from "node:test";
import { boardGates, boardSteps, phaseAdvisories } from "../src/ui/deal-playbook-model.ts";
import { examplePlaybook } from "./fixtures/deal-playbook.synthetic.ts";

test("search and role filters apply to the matching kind and the follow-ups keep their track", () => {
  const graph = examplePlaybook();
  const matches = boardSteps(graph, { kind: "lease", owner: "client", search: "spare log" });
  assert.deepEqual(
    matches.map(({ step, placement }) => [step.todo_key, placement.track]),
    [
      ["example_keys", "main"],
      ["example_call", "after_close"],
    ],
  );
  assert.deepEqual(boardSteps(graph, { kind: "purchase", owner: "client", search: "" }), []);
  assert.deepEqual(boardGates(graph, "purchase", "research"), []);
  assert.equal(boardGates(graph, "all", "research").length, 1);
});

test("the overlay uses the live placement and lists the open advisories a move crosses", () => {
  const graph = examplePlaybook(true, "skipped");
  assert.ok(graph.deal);
  const entries = boardSteps(graph, { kind: "all", owner: "", search: "" });
  assert.equal(entries.find(({ step }) => step.todo_key === "example_keys")?.status, "skipped");
  assert.equal(entries.find(({ step }) => step.todo_key === "example_inspection")?.status, null);
  assert.deepEqual(phaseAdvisories(graph, "pending"), []);
  assert.deepEqual(
    phaseAdvisories(graph, "legal").map(({ gate_key }) => gate_key),
    ["key_count"],
  );
});
