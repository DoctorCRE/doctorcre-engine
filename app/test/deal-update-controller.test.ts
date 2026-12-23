import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { type CommandRequest, type CommandState, performCommand } from "../src/ui/js/command-feedback.ts";
import { createDealUpdateController } from "../src/ui/js/deal-update-controller.ts";
import { privateTextDraft } from "../src/ui/js/private-session.ts";
import { required } from "./test-values.ts";

type Ports = Parameters<typeof createDealUpdateController>[0];
const id = "deal-1";
const today = "2026-12-23";
const overdue = "2026-12-22";
const step = { id: "step-1", owner: "joe", description: "Read offer", due_on: overdue, change_id: 6 };

function fixture(t: TestContext, overrides: Partial<Ports> = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-23T18:00:00Z") });
  const { window } = new JSDOM(
    `<div id="workspaceFacts"></div><main id="panelBody">
      <details id="detailNextStepEditor"><summary>Edit step</summary>
        <form id="detailUpdateForm">
          <label><textarea name="text" id="dealUpdate"></textarea></label>
          <textarea name="step" id="dealUpdateStep"></textarea>
          <fieldset><input name="date" type="text"><input type="date"></fieldset>
          <label id="dealStepRepeatLabel">Repeat</label>
          <select name="cadence"><option value="">None</option><option value="weekly">Weekly</option></select>
          <p id="detailUpdateDateHint" hidden>Overdue</p>
          <p id="detailUpdateStatus" role="status"></p>
          <button type="submit"></button>
          <button type="button" data-review-update-step hidden>Review current next step</button>
          <button type="button" data-discard-update hidden>Discard draft</button>
        </form>
      </details>
      <form id="overviewNoteForm"><textarea id="overviewNote"></textarea><p role="status"></p></form>
      <form id="activityNoteForm"><textarea id="activityNote"></textarea><p role="status"></p></form>
    </main>`,
    { url: "https://app.example.test/deals" },
  );
  t.after(() => window.close());
  const { document } = window;
  const $: Ports["$"] = <T extends HTMLElement = HTMLElement>(elementId: string) =>
    // The fixture declares the element type for each ID, as the page does.
    required(document.getElementById(elementId)) as T;
  const detail: NonNullable<Ports["state"]["panelDetail"]> = {
    deal: { seen: 2, next_step: "Old instruction" },
    next_actions: [step],
  };
  const state: { -readonly [Key in keyof Ports["state"]]: Ports["state"][Key] } = {
    selfActor: "joe",
    panelDeal: id,
    panelDetail: detail,
    nextDealSaves: true,
  };
  const calls: [string, Parameters<Ports["runFollowUp"]>[1]][] = [];
  const steps: Readonly<CommandRequest>[] = [];
  const board: string[] = [];
  const panel: unknown[] = [];
  const forgotten: string[] = [];
  let commands: CommandState = {};
  let key = 0;
  const controller = createDealUpdateController({
    $,
    document,
    window,
    state,
    requiredChild: (root, selector) => required(root.querySelector(selector)),
    field: (value, name) => (typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined),
    readPanelDetail: async () => detail,
    getCommandState: () => commands,
    setCommandState: (next) => {
      commands = next;
    },
    forgetUpdate: (operation) => forgotten.push(operation),
    closeActivityFind: () => {},
    clearSharedNotes: () => {},
    resetDeniedPanel: () => {},
    disposeDeniedActivity: () => {},
    showPanelTitle: () => {},
    mountDealDate: (field) => ({
      field,
      get day() {
        return field.validity.valid ? field.value || null : undefined;
      },
      setValue: (value) => {
        field.value = value;
      },
      setDisabled: (disabled) => {
        required(field.closest("fieldset")).disabled = disabled;
      },
    }),
    repeatDateMessage: "Repeat needs a due date.",
    newKey: () => `key-${++key}`,
    performCommand,
    sendStepCommand: async (request) => {
      steps.push(request);
      return { ok: true };
    },
    runFollowUp: async (...args) => {
      calls.push(args);
      return { status: "ok" };
    },
    refreshBoard: (reason) => board.push(reason),
    refreshPanel: async (options) => {
      panel.push(options);
    },
    clearStepUndoForSuccessor: () => {},
    ...overrides,
  });
  $("detailUpdateStatus").scrollIntoView = () => {};
  const form = $<HTMLFormElement>("detailUpdateForm");
  const text = $<HTMLTextAreaElement>("dealUpdate");
  const instruction = $<HTMLTextAreaElement>("dealUpdateStep");
  const date = required(form.querySelector<HTMLInputElement>('[name="date"]'));
  const cadence = required(form.querySelector<HTMLSelectElement>('select[name="cadence"]'));
  return {
    controller,
    $,
    document,
    window,
    state,
    detail,
    calls,
    steps,
    board,
    panel,
    forgotten,
    text,
    instruction,
    date,
    cadence,
    setCommands: (next: CommandState) => {
      commands = next;
    },
    calendar: required(form.querySelector<HTMLInputElement>('input[type="date"]')),
    editor: $<HTMLDetailsElement>("detailNextStepEditor"),
    submit: required(form.querySelector<HTMLButtonElement>('button[type="submit"]')),
    review: required(form.querySelector<HTMLButtonElement>("[data-review-update-step]")),
    discard: required(form.querySelector<HTMLButtonElement>("[data-discard-update]")),
    status: $("detailUpdateStatus"),
    activityStatus: required($("activityNoteForm").querySelector('[role="status"]')),
  };
}

test("controller construction leaves blocked browser storage untouched", (t) => {
  let reads = 0;
  const { controller, text } = fixture(t, {
    window: {
      get sessionStorage(): Storage {
        reads++;
        throw new DOMException("Storage unavailable", "SecurityError");
      },
    },
  });
  assert.equal(reads, 0);
  t.mock.method(console, "warn", () => {});
  controller.syncUpdateForm();
  assert.equal(text.value, "");
  assert.equal(reads, 1);
});

test("drafts reopen per deal, discard removes storage, and an actor change clears private drafts", (t) => {
  const { controller, window, state, text, instruction, forgotten, setCommands } = fixture(t);
  const first = privateTextDraft(window, "joe", "deal-update", id);
  const other = privateTextDraft(window, "dell", "deal-update", id);
  first.write("Stored update");
  other.write("Other partner update");
  controller.syncUpdateForm();
  assert.equal(text.value, "Stored update");
  controller.writeUpdateDraft("step", "Check the floor plan");
  controller.resetUpdateDraft();
  state.panelDeal = "deal-2";
  controller.syncUpdateForm();
  assert.equal(text.value, "");
  state.panelDeal = id;
  controller.syncUpdateForm();
  assert.equal(instruction.value, "Check the floor plan");
  controller.discardUpdate(id);
  controller.syncUpdateForm();
  assert.equal(first.read(), "");
  assert.equal(instruction.value, "Read offer");

  controller.writeUpdateDraft("text", "Private update");
  controller.writeUpdateDraft("step", "Private instruction");
  controller.writeActivityNoteDraft(id, "Private activity note");
  setCommands({
    "deal-update:joe:deal-1": pendingEntry("deal-update:joe:deal-1", "unknown"),
    "next-step:deal-1": pendingEntry("next-step:deal-1", "unknown"),
  });
  controller.bindDraftActor("joe");
  assert.equal(text.value, "Private update");
  assert.equal(first.read(), "Private update");
  state.selfActor = "dell";
  controller.bindDraftActor("dell");
  controller.syncUpdateForm();
  assert.equal(first.read(), "");
  assert.equal(text.value, "Other partner update");
  assert.equal(instruction.value, "");
  assert.equal(controller.getNoteDraft(id), "");
  assert.deepEqual(forgotten, ["deal-update:joe:deal-1"]);
});

function pendingEntry(operationKey: string, status: "pending" | "unknown"): CommandState[string] {
  return {
    operationKey,
    status,
    request: { idempotency_key: "earlier-key", text: "Original note" },
    attempts: 1,
    since: 1,
    reason: null,
    code: null,
    hint: null,
    message: null,
  };
}

test("form preserves the overdue repeat date and reflects note, pending, and signed-out states", (t) => {
  const {
    controller,
    $,
    state,
    detail,
    text,
    instruction,
    date,
    cadence,
    calendar,
    discard,
    submit,
    status,
    setCommands,
  } = fixture(t);
  detail.next_actions = [{ ...step, repeat_cadence: "weekly", set_from: "call" }];
  controller.enhanceDealDate(date, "Next date");
  controller.syncUpdateForm();
  assert.equal(date.value, overdue);
  assert.equal(controller.resolvedDealDate(date), overdue);
  assert.equal(date.min, overdue);
  assert.equal(calendar.min, overdue);
  assert.equal(cadence.value, "weekly");
  assert.equal(cadence.hidden, true);
  assert.equal($("dealStepRepeatLabel").hidden, true);
  assert.equal($("detailUpdateDateHint").hidden, false);
  assert.equal(date.getAttribute("aria-describedby"), "detailUpdateDateHint");
  assert.equal(discard.hidden, true);

  controller.writeUpdateDraft("text", "Draft update");
  assert.equal(submit.textContent, "Save note");
  assert.equal(status.textContent, "Unsent draft");
  assert.equal(discard.hidden, false);

  const key = "deal-update:joe:deal-1";
  setCommands({ [key]: pendingEntry(key, "pending") });
  controller.syncUpdateForm();
  assert.equal(text.value, "Original note");
  assert.equal(status.textContent, "Saving update…");
  for (const control of [text, instruction, date, cadence, submit, discard]) assert.equal(control.disabled, true);
  assert.equal(date.closest("fieldset")?.disabled, true);

  setCommands({ [key]: { ...pendingEntry(key, "unknown"), message: "Outcome unknown" } });
  controller.syncUpdateForm();
  assert.equal(submit.textContent, "Check outcome");
  assert.equal(submit.disabled, false);
  assert.equal(status.textContent, "Outcome unknown");

  setCommands({});
  detail.deal.phase = "closed";
  state.selfActor = null;
  controller.syncUpdateForm();
  assert.equal($("detailUpdateDateHint").hidden, true);
  assert.equal(date.hasAttribute("aria-describedby"), false);
  assert.equal(calendar.min, today);
  assert.equal(submit.disabled, true);
});

test("step validation opens the editor and focuses the failing input before any write", async (t) => {
  const { controller, document, instruction, date, editor, status, steps, calls } = fixture(t);
  controller.enhanceDealDate(date, "Next date");
  controller.syncUpdateForm();
  assert.equal(date.value, "");
  controller.writeUpdateDraft("step", " ");
  await controller.saveUpdate(id);
  assert.equal(editor.open, true);
  assert.equal(status.textContent, "Enter a next step");
  assert.equal(document.activeElement, instruction);

  controller.writeUpdateDraft("step", "Check the floor plan");
  date.setCustomValidity("Use a calendar date");
  await controller.saveUpdate(id);
  assert.equal(status.textContent, "Use a calendar date");
  assert.equal(document.activeElement, date);

  date.setCustomValidity("");
  controller.writeUpdateDraft("cadence", "weekly");
  await controller.saveUpdate(id);
  assert.equal(status.textContent, "Repeat needs a due date.");
  assert.equal(document.activeElement, date);

  controller.setDealDate(date, overdue);
  await controller.saveUpdate(id);
  assert.equal(status.textContent, "Current next date is overdue. Enter a new date today or later.");
  assert.deepEqual(steps, []);
  assert.deepEqual(calls, []);

  controller.setDealDate(date, today);
  await controller.saveUpdate(id);
  assert.deepEqual(steps, [
    {
      id: step.id,
      action: "changes",
      seen_change_id: 6,
      strict_version: true,
      due_on: today,
      repeat_cadence: "weekly",
      what: "Check the floor plan",
      idempotency_key: "key-1",
    },
  ]);
  assert.equal(status.textContent, "Next step saved.");
  assert.equal(editor.open, false);
});

test("a saved note stays saved when a step conflicts, and review focuses the newer version before retry", async (t) => {
  const requests: Readonly<CommandRequest>[] = [];
  const { controller, document, window, detail, status, text, review, calls, board, panel } = fixture(t, {
    sendStepCommand: async (request) => {
      requests.push(request);
      if (requests.length === 1)
        throw Object.assign(new Error("Newer step"), {
          status: 409,
          payload: { error: "step_ended", hint: "Review the changed step." },
        });
      return { ok: true };
    },
  });
  controller.syncUpdateForm();
  controller.writeUpdateDraft("text", "  Notes from the meeting  ");
  controller.writeUpdateDraft("step", "Read the new offer");
  await controller.saveUpdate(id);
  assert.equal(status.textContent, "Update added; next step not saved. Review the changed step.");
  assert.equal(text.disabled, true);
  assert.equal(privateTextDraft(window, "joe", "deal-update", id).read(), "");
  assert.equal(review.hidden, false);
  assert.equal(document.activeElement, review);
  await controller.saveUpdate(id);
  assert.equal(requests.length, 1);

  detail.next_actions = [{ ...step, change_id: 7 }];
  controller.reviewDraftStep();
  await Promise.resolve();
  assert.equal(review.hidden, true);
  await controller.saveUpdate(id);
  assert.deepEqual(calls, [
    [
      "deal-update:joe:deal-1",
      { verb: "add-deal-note", args: { deal: id, text: "Notes from the meeting" }, summary: "Deal update" },
    ],
  ]);
  assert.equal(requests[1]?.seen_change_id, 7);
  assert.equal(status.textContent, "Update added");
  assert.deepEqual(board, ["deal-update", "deal-update"]);
  assert.deepEqual(panel, [{ changed: true }]);
});

test("an unconfirmed step reuses its original request and idempotency key", async (t) => {
  const requests: Readonly<CommandRequest>[] = [];
  const { controller, submit, status } = fixture(t, {
    sendStepCommand: async (request) => {
      requests.push(request);
      return requests.length === 1 ? null : { ok: true };
    },
  });
  controller.syncUpdateForm();
  controller.writeUpdateDraft("step", "Read the earlier quote");
  await controller.saveUpdate(id);
  assert.equal(submit.textContent, "Check outcome");
  assert.equal(submit.disabled, false);
  assert.match(status.textContent, /could not be confirmed/);
  await controller.saveUpdate(id);
  assert.equal(requests.length, 2);
  assert.equal(required(requests[0]).idempotency_key, "key-1");
  assert.deepEqual(requests[1], requests[0]);
  assert.equal(status.textContent, "Next step saved.");
});

test("an unconfirmed update note leaves its exact text available for retry", async (t) => {
  const { controller, status, window, text, panel } = fixture(t, {
    runFollowUp: async () => ({ status: "refused", message: "Note refused." }),
  });
  controller.syncUpdateForm();
  controller.writeUpdateDraft("text", "Keep this update");
  await controller.saveUpdate(id);
  assert.equal(status.textContent, "Note refused.");
  assert.equal(text.disabled, false);
  assert.equal(text.value, "Keep this update");
  assert.equal(privateTextDraft(window, "joe", "deal-update", id).read(), "Keep this update");
  assert.deepEqual(panel, []);
});

test("checking the outcome of a pending update sends the earlier note request", async (t) => {
  const { controller, calls, panel, status, setCommands } = fixture(t);
  controller.syncUpdateForm();
  const key = "deal-update:joe:deal-1";
  const entry = pendingEntry(key, "unknown");
  setCommands({ [key]: entry });
  controller.syncUpdateForm();
  await controller.saveUpdate(id);
  assert.deepEqual(calls, [[key, { verb: "add-deal-note", args: entry.request, summary: "Deal update" }]]);
  assert.deepEqual(panel, [{ changed: false }]);
  setCommands({});
  controller.syncUpdateForm();
  assert.equal(status.textContent, "Update added");
});

test("activity note mirrors both editors, restores a failed save and clears a confirmed save", async (t) => {
  const requests: unknown[] = [];
  const outcome = Promise.withResolvers<{ status: string }>();
  const { controller, $, panel, board, activityStatus } = fixture(t, {
    runFollowUp: (...args) => {
      requests.push(args);
      return requests.length === 1 ? outcome.promise : Promise.resolve({ status: "ok" });
    },
  });
  const activity = $<HTMLTextAreaElement>("activityNote");
  const overview = $<HTMLTextAreaElement>("overviewNote");
  await controller.saveActivityNote(id, "activityNoteForm");
  assert.equal(activityStatus.textContent, "Enter a note");
  assert.deepEqual(requests, []);

  controller.writeActivityNoteDraft(id, "  Confirm the suite size  ");
  assert.equal(activity.value, overview.value);
  const saving = controller.saveActivityNote(id, "activityNoteForm");
  assert.equal(activity.value, "");
  assert.equal(overview.value, "");
  outcome.resolve({ status: "unknown" });
  await saving;
  assert.equal(activityStatus.textContent, "Note not confirmed");
  assert.equal(activity.value, "  Confirm the suite size  ");
  assert.equal(overview.value, activity.value);

  await controller.saveActivityNote(id, "activityNoteForm");
  assert.deepEqual(
    requests,
    Array(2).fill([
      "activity-note:deal-1",
      { verb: "add-deal-note", args: { deal: id, text: "Confirm the suite size" }, summary: "Deal note" },
    ]),
  );
  assert.equal(controller.getNoteDraft(id), "");
  assert.equal(activity.value, "");
  assert.deepEqual(board, ["deal-update"]);
  assert.deepEqual(panel, [undefined]);
});

test("the refusal of an activity note from a previous actor leaves the new actor's draft alone", async (t) => {
  const outcome = Promise.withResolvers<{ status: string }>();
  const { controller, state, activityStatus } = fixture(t, { runFollowUp: () => outcome.promise });
  controller.bindDraftActor("joe");
  controller.writeActivityNoteDraft(id, "Earlier private note");
  const saving = controller.saveActivityNote(id, "activityNoteForm");
  state.selfActor = "dell";
  controller.bindDraftActor("dell");
  outcome.resolve({ status: "unknown" });
  await saving;
  assert.equal(controller.getNoteDraft(id), "");
  assert.equal(activityStatus.textContent, "");
});
