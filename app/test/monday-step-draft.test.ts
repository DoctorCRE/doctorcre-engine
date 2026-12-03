import assert from "node:assert/strict";
import test from "node:test";
import { mondayStepDraft } from "../src/ui/monday-step-draft.ts";

function draftStore() {
  let value = "";
  return {
    read: () => value,
    write: (text: string) => {
      value = text;
    },
  };
}

test("a Monday review draft is restored only for the step and version it edited", () => {
  const store = draftStore();
  const step = { id: "step-1", change_id: 4 };
  mondayStepDraft(store, step).write("Call about parking");
  assert.equal(mondayStepDraft(store, step).read(), "Call about parking");
  assert.equal(mondayStepDraft(store, { ...step, change_id: 5 }).read(), null);
  assert.equal(mondayStepDraft(store, step).read(), null);

  mondayStepDraft(store, null).write("Ask about access");
  assert.equal(mondayStepDraft(store, null).read(), "Ask about access");
  assert.equal(mondayStepDraft(store, { id: "step-2", change_id: 1 }).read(), null);
});

test("a blank Monday review edit can still be restored and discarded", () => {
  const store = draftStore();
  const edit = mondayStepDraft(store, { id: "step-1", change_id: 4 });
  edit.write("");
  assert.equal(edit.read(), "");
  store.write("");
  assert.equal(edit.read(), null);
});
