import assert from "node:assert/strict";
import test from "node:test";
import { boardGates, boardSteps, phaseAdvisories, representationNotice } from "../src/ui/deal-playbook-model.ts";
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

test("the representation notice tells a sent agreement from a signed one and warns before outreach", () => {
  const file = { document_id: "00000000-0000-4000-8000-000000000001", version: 1 };
  const sent = { ...file, name: "Example sent.pdf" };
  const signed = { ...file, name: "Example signed.pdf" };
  const warning = "Confirm who we represent and any exclusivity before contacting a landlord or broker.";
  assert.deepEqual(
    representationNotice({ agreement: { status: "none" }, skip_reason: null, outreach: "unconfirmed" }),
    ["No representation agreement is filed.", warning],
  );
  assert.deepEqual(
    representationNotice({ agreement: { status: "sent", sent }, skip_reason: null, outreach: "unconfirmed" }),
    ["Sent, not yet signed: Example sent.pdf.", warning],
  );
  assert.deepEqual(
    representationNotice({ agreement: { status: "executed", signed }, skip_reason: null, outreach: "clear" }),
    ["Signed: Example signed.pdf."],
  );
  assert.deepEqual(
    representationNotice({
      agreement: { status: "replacement_sent", signed, sent },
      skip_reason: null,
      outreach: "unconfirmed",
    }),
    [
      "A replacement is out for signature: Example sent.pdf. The signed version on file is Example signed.pdf.",
      warning,
    ],
  );
  assert.deepEqual(
    representationNotice({ agreement: { status: "none" }, skip_reason: "Example waiver", outreach: "clear" }),
    ["No representation agreement is filed.", "Skipped: Example waiver"],
  );
});
