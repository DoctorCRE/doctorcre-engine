import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";

import { showToast } from "../src/ui/js/toast.ts";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

function documentFor(t: TestContext) {
  const dom = new JSDOM("<!doctype html><body></body>");
  const previous = globalThis.document;
  globalThis.document = dom.window.document;
  t.after(() => {
    required(
      required(showToast("Cleanup", { error: true })).querySelector<HTMLButtonElement>("[data-toast-close]"),
    ).click();
    dom.window.close();
    if (previous === undefined) Reflect.deleteProperty(globalThis, "document");
    else globalThis.document = previous;
  });
  return dom.window.document;
}

test("success toast holds, then fades out and is gone five seconds after it appears", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const doc = documentFor(t);
  const toast = required(showToast("Saved"));

  assert.equal(toast.getAttribute("role"), "status");
  assert.equal(toast.dataset.transient, "", "the shared CSS can target lifecycle-managed toasts");
  assert.equal(toast.textContent, "Saved");
  t.mock.timers.tick(4909);
  assert.equal(toast.classList.contains("is-leaving"), false);
  t.mock.timers.tick(1);
  assert.equal(toast.classList.contains("is-leaving"), true);
  t.mock.timers.tick(89);
  assert.equal(toast.isConnected, true);
  t.mock.timers.tick(1);
  assert.equal(toast.isConnected, false);
  assert.equal(doc.querySelectorAll(".toast").length, 0);
});

test("Undo toast uses the same hold and stays usable throughout its fade", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const doc = documentFor(t);
  const toast = required(showToast("Moved to Legal", { eventId: "event-7" }));
  const undo = required(toast.querySelector<HTMLButtonElement>("button[data-undo]"));

  assert.equal(undo.dataset.undo, "event-7");
  assert.equal(undo.disabled, false);
  t.mock.timers.tick(4909);
  assert.equal(undo.disabled, false);
  t.mock.timers.tick(1);
  assert.equal(undo.disabled, false);
  assert.equal(toast.classList.contains("is-leaving"), true);
  t.mock.timers.tick(90);
  assert.equal(doc.querySelector(".toast"), null);
});

test("errors stay visible until closed, and replacing a toast leaves only the newest one", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const doc = documentFor(t);
  const prior = required(showToast("Saved"));
  t.mock.timers.tick(1000);
  const error = required(showToast("Could not save", { error: true }));

  assert.equal(prior.isConnected, false);
  assert.equal(error.getAttribute("role"), "alert");
  assert.equal(doc.querySelectorAll(".toast").length, 1);
  t.mock.timers.tick(10_000);
  assert.equal(error.isConnected, true);
  required(error.querySelector<HTMLButtonElement>("button[data-toast-close]")).click();
  assert.equal(error.isConnected, false);
});

test("quick successes replace each other and old timers never remove the newest toast", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const doc = documentFor(t);
  const first = required(showToast("First update"));
  t.mock.timers.tick(4100);
  const latest = required(showToast("Second update"));
  assert.equal(first.isConnected, false);
  t.mock.timers.tick(900);
  assert.equal(doc.querySelectorAll(".toast").length, 1);
  assert.equal(latest.classList.contains("is-leaving"), false);
  t.mock.timers.tick(4010);
  t.mock.timers.tick(90);
  assert.equal(doc.querySelectorAll(".toast").length, 0);
});

test("follow-up success keeps the move action and original deadline; a new move replaces it", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const doc = documentFor(t);
  const move = required(showToast("Moved to Legal", { eventId: "event-8" }));
  t.mock.timers.tick(1000);
  assert.equal(showToast("Evidence saved", { preserveUndo: true }), move);
  assert.equal(showToast("Next step saved", { preserveUndo: true }), move);
  assert.equal(required(move.querySelector<HTMLButtonElement>("[data-undo]")).dataset.undo, "event-8");
  assert.equal(move.textContent, "Moved to LegalUndo");
  t.mock.timers.tick(3910);
  assert.equal(move.classList.contains("is-leaving"), true);
  assert.equal(required(move.querySelector<HTMLButtonElement>("[data-undo]")).disabled, false);
  const next = required(showToast("Moved to Closing", { eventId: "event-9", preserveUndo: true }));
  assert.equal(move.isConnected, false);
  assert.equal(required(next.querySelector<HTMLButtonElement>("[data-undo]")).dataset.undo, "event-9");
  t.mock.timers.tick(90);
  assert.equal(doc.querySelector(".toast"), next, "the previous fade cannot remove the new move");
});

test("Undo result and errors replace move Undo, while expired Undo does not swallow a new confirmation", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const doc = documentFor(t);
  showToast("Moved", { eventId: "event-10" });
  showToast("Change undone");
  assert.equal(doc.querySelector("[data-undo]"), null);
  showToast("Moved", { eventId: "event-11" });
  const error = required(showToast("Could not save", { error: true, preserveUndo: true }));
  assert.equal(doc.querySelector("[data-undo]"), null);
  assert.equal(error.getAttribute("role"), "alert");
  required(error.querySelector<HTMLButtonElement>("[data-toast-close]")).click();
  showToast("Moved", { eventId: "event-12" });
  t.mock.timers.tick(4910);
  t.mock.timers.tick(90);
  const late = required(showToast("Evidence saved", { preserveUndo: true }));
  assert.equal(late.textContent, "Evidence saved");
  t.mock.timers.tick(4910);
  t.mock.timers.tick(90);
  assert.equal(doc.querySelector(".toast"), null);
});

test("a caller Undo runs once, takes the toast down, and is announced with the message", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const doc = documentFor(t);
  const calls: string[] = [];
  const toast = required(showToast("Snoozed: Synthetic card.", { onUndo: () => calls.push("undo") }));
  assert.equal(toast.getAttribute("role"), "status");
  assert.equal(toast.getAttribute("aria-atomic"), "true");
  const undo = required(toast.querySelector("button"));
  assert.equal(undo.textContent, "Undo");
  assert.equal(undo.dataset.undo, undefined, "a caller Undo is not a change-receipt Undo");
  undo.click();
  undo.click();
  assert.deepEqual(calls, ["undo"]);
  assert.equal(doc.querySelector(".toast"), null);
});
