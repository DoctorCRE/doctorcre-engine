import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { responseCard, responseSchema } from "./inquiry-response.ts";

test("the inquiry action records the selected manual outcome only when confirmed", async () => {
  const window = new JSDOM("<body></body>").window;
  const card = responseSchema.parse({
    revision: 1,
    owner: "Example",
    actions: ["zone", "email", "prepared"],
    next: "Verify the time zone.",
    zone: null,
    target_at: "2027-01-01T15:05:00Z",
    first_attempt_at: null,
    late: false,
    deliverable: "Check the lease.",
    draft: "Confirm the lease.",
    evidence: null,
    stage: "Requested",
  });
  const saved: string[] = [];
  const form = responseCard(window.document, card, async (action, detail) => {
    saved.push(action, detail ?? "");
  });
  window.document.body.append(form);
  assert.match(form.textContent, /Check the lease/);
  assert.doesNotMatch(form.textContent, /Log a call/);
  const action = form.querySelector("select");
  assert.ok(action);
  action.value = "prepared";
  action.dispatchEvent(new window.Event("change"));
  const evidence = form.querySelector("input");
  assert.ok(evidence?.required);
  evidence.value = "Example source";
  assert.deepEqual(saved, []);
  form.querySelector("button")?.click();
  assert.deepEqual(saved, ["prepared", "Example source"]);
  window.close();
});
