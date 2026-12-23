import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { createCommandDock } from "../src/ui/js/command-dock.ts";
import { type CommandRequest, type CommandState, performCommand } from "../src/ui/js/command-feedback.ts";
import { createDealMoveController } from "../src/ui/js/deal-move-controller.ts";
import { cellKey, createPhaseObserver, performFieldWrite } from "../src/ui/js/field-write-reconciliation.ts";
import { createLiveClient } from "../src/ui/js/live-client.ts";
import { moveIntent } from "../src/ui/js/pipeline-model.ts";
import { required } from "./test-values.ts";

const markup = readFileSync(new URL("../pipeline.html", import.meta.url), "utf8");
const deal = { id: "example-deal", name: "Example Practice", phase: "Negotiation", seen: 7 };
const phaseCell = cellKey(deal.id, "phase");
const move = (to = "legal", engine = true) => required(moveIntent(engine ? deal : { ...deal, seen: null }, to));
const outcome = { verb: "update-deal", args: { deal: deal.id, fields: { outcome: "won" } }, summary: "Record outcome" };
const note = { verb: "add-deal-note", args: { deal: deal.id, text: "Example note" }, summary: "Deal note" };
const closing = { outcome: "won", closedOn: "2026-12-21", wonValue: "42" };
const refuse = (error: string, hint: string) => ({ status: 409, payload: { error, hint } });

type Ports = Parameters<typeof createDealMoveController>[0];
type Client = ReturnType<Ports["requireClient"]>;

function fixture(t: TestContext, options: Partial<Client> = {}) {
  const { window } = new JSDOM(markup);
  t.after(() => window.close());
  const { document } = window;
  const find = <T extends HTMLElement = HTMLElement>(selector: string) => required(document.querySelector<T>(selector));
  const dialog = find<HTMLDialogElement>("#completionDialog");
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
    find("#completionDismiss").blur();
  };
  const state: { -readonly [Key in keyof Ports["state"]]: Ports["state"][Key] } = {
    deals: new Map([[deal.id, { ...deal }]]),
    fieldWrites: {},
    selfActor: "joe",
    nextDealSaves: true,
    panelDeal: null,
    panelDetail: null,
    boardSync: null,
    intent: null,
    lifted: null,
    target: null,
  };
  const effects: unknown[] = [];
  const receipts: [string, Parameters<Ports["recordReceipt"]>[1]][] = [];
  const toasts: Parameters<Ports["showToast"]>[] = [];
  const writes: [verb: string, request: Readonly<CommandRequest>][] = [];
  const send = (verb: string) => async (request: Readonly<CommandRequest>) => {
    writes.push([verb, request]);
    return { ok: true };
  };
  const client: Client = {
    getDeal: async () => ({ deal: { ...deal, version: 12 }, next_actions: [] }),
    addDealNote: send("note"),
    setNextStep: send("step"),
    completeDealItem: send("complete-item"),
    recordDealItem: send("item"),
    addCriticalDate: send("date"),
    confirmCriticalDate: send("confirm-date"),
    resolveCriticalDate: send("resolve-date"),
    decideDealEmail: send("email"),
    updateDeal: send("update"),
    undoInvoiceClose: send("undo-invoice"),
    ...options,
  };
  let commands: CommandState = {};
  let key = 0;
  const newKey = () => `example-key-${++key}`;
  const phaseObserver = createPhaseObserver();
  const boardSync = {
    requestRefresh: (reason: string) => effects.push(["board refresh", reason]),
  };
  state.boardSync = boardSync;
  const patch = t.mock.fn(async (request: CommandRequest): Promise<unknown> => {
    writes.push(["field", request]);
    return { ok: true, change_id: 8 };
  });
  const controller = createDealMoveController({
    document,
    state,
    requireClient: () => client,
    requireBoardSync: () => boardSync,
    readCurrentStepDeal: async () => ({ deal, next_actions: [] }),
    getCommandState: () => commands,
    setCommandState: (next) => {
      commands = next;
    },
    newKey,
    performCommand,
    sendFieldWrite: (id, field, value, extra) =>
      performFieldWrite({
        deal: id,
        field,
        value,
        extra: extra ?? null,
        phaseObserver,
        fallbackPhase: deal.phase,
        getState: () => state.fieldWrites,
        setState: (next) => {
          state.fieldWrites = next;
        },
        newKey,
        patch,
      }),
    recordReceipt: (id, receipt) => {
      receipts.push([id, receipt]);
      dock.record(id, receipt);
    },
    confirmLocalWrite: (id, changes) => effects.push(["confirm", id, changes]),
    renderBoard: () => effects.push("render"),
    refreshPanel: async (options) => effects.push(["panel refresh", options]),
    refusePanelDetail: (error) => effects.push(["panel refused", error]),
    syncUpdateForm: () => effects.push("sync update form"),
    showToast: (...args) => toasts.push(args),
    announce: (message) => effects.push(["announce", message]),
    say: (message) => effects.push(["say", message]),
    escapeSelector: (value) => value,
  });
  const dock = createCommandDock({
    root: find("#receiptDock"),
    onDispatch: controller.reconcileOperation,
    onReconcile: controller.reconcileOperation,
  });
  dock.mount();
  return { controller, client, state, effects, receipts, writes, patch, phaseObserver, toasts, find, dialog, document };
}

test("runMove validates closing fields before writing", async (t) => {
  const { controller, writes, receipts } = fixture(t);
  assert.deepEqual(await controller.runMove(move("closed"), {}), { ok: false, errors: ["Choose Won or Lost."] });
  assert.deepEqual(await controller.runMove(move("closed"), { ...closing, wonValue: "-2" }), {
    ok: false,
    errors: ["Enter a positive closed value or leave it blank."],
  });
  assert.deepEqual(writes, []);
  assert.deepEqual(receipts, []);
});

test("runMove closes an engine deal in one command and reports a refused or stale outcome", async (t) => {
  const { controller, client, writes, receipts, toasts } = fixture(t);
  const closed = move("closed");
  assert.deepEqual(await controller.runMove(closed, { ...closing, changeReason: "Example terms agreed" }), {
    ok: true,
    errors: [],
  });
  assert.deepEqual(writes, [
    [
      "update",
      {
        deal: deal.id,
        seen_change_id: 7,
        phase_from: "negotiation",
        fields: { outcome: "won", closed_on: "2026-12-21", won_value: 42 },
        change_reason: "Example terms agreed",
        idempotency_key: "example-key-1",
      },
    ],
  ]);
  assert.equal(receipts.at(-1)?.[0], `close-deal:${deal.id}`);
  assert.deepEqual(toasts, [["Deal marked won"]]);

  client.updateDeal = async () => {
    throw refuse("version_conflict", "Read the latest deal.");
  };
  assert.deepEqual(await controller.runMove(closed, closing), { ok: false, errors: [], reload: true });
  client.updateDeal = async () => {
    throw refuse("invalid_field_value", "Choose an earlier date.");
  };
  assert.deepEqual(await controller.runMove(closed, closing), {
    ok: false,
    errors: ["Choose an earlier date."],
    inlineRefusal: `close-deal:${deal.id}`,
  });
});

test("runMove sends the reviewed phase and offers Undo from the saved change", async (t) => {
  const { controller, writes, effects, toasts, receipts } = fixture(t);
  assert.deepEqual(await controller.runMove(move(), { changeReason: "Example terms agreed" }), {
    ok: true,
    errors: [],
  });
  assert.deepEqual(writes[0], [
    "field",
    {
      deal: deal.id,
      field: "phase",
      value: "Legal",
      base_event_id: null,
      seen_change_id: 7,
      phase_from: "negotiation",
      change_reason: "Example terms agreed",
      idempotency_key: "example-key-2",
    },
  ]);
  assert.deepEqual(effects, ["render", ["confirm", deal.id, { phase: "Legal" }], "render"]);
  assert.equal(receipts.at(-1)?.[1].status, "ok");
  assert.equal(toasts[0]?.[0], "Example Practice moved to Legal");
  required(toasts[0]?.[1]?.onUndo)();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(writes[1], [
    "field",
    {
      deal: deal.id,
      field: "phase",
      value: "Negotiation",
      base_event_id: null,
      seen_change_id: 8,
      phase_from: "legal",
      idempotency_key: "example-key-3",
    },
  ]);
  assert.deepEqual(toasts.at(-1), ["Example Practice moved back to Negotiating"]);
});

test("runMove records a phase version conflict as reloadable", async (t) => {
  const { controller, patch, receipts, effects, toasts } = fixture(t);
  patch.mock.mockImplementation(async () => {
    throw refuse("version_conflict", "Read the latest deal.");
  });
  assert.deepEqual(await controller.runMove(move(), {}), { ok: false, errors: [], reload: true });
  const [key, receipt] = required(receipts.at(-1));
  assert.equal(key, phaseCell);
  assert.equal(receipt.status, "conflict");
  assert.equal(receipt.reload, true);
  assert.equal(receipt.retry, false);
  assert.deepEqual(effects, ["render", "render"]);
  assert.deepEqual(toasts, []);
});

test("runMove refreshes a superseded phase without confirming it or writing its outcome", async (t) => {
  const { controller, patch, phaseObserver, effects, toasts, writes } = fixture(t);
  patch.mock.mockImplementation(async () => {
    phaseObserver.observeBoard([{ ...deal, phase: "Diligence" }]);
    return { ok: true };
  });
  phaseObserver.observeBoard([deal]);
  assert.deepEqual(await controller.runMove(move("closed", false), closing), { ok: true, errors: [] });
  assert.deepEqual(writes, []);
  assert.deepEqual(effects, ["render", ["board refresh", "after-write"], "render"]);
  assert.match(required(toasts[0]?.[0]), /Phase on Example Practice/);
  assert.equal(toasts[0]?.[1]?.onUndo, undefined);
});

test("runOutcomeWrite records the read failure and uses the fresh base version on retry", async (t) => {
  const { controller, client, writes, receipts, effects } = fixture(t, {
    getDeal: async () => {
      throw new Error("Example read failed");
    },
  });
  const key = `update-deal:${deal.id}:example-token`;
  assert.equal(await controller.runOutcomeWrite(key, outcome, move("closed", false)), null);
  assert.deepEqual(receipts.at(-1), [
    key,
    {
      summary: "Record outcome",
      status: "failed",
      retry: true,
      undo: false,
      reason:
        "Example Practice moved, but the record could not be re-read for its version, so the outcome was not written. Nothing was guessed.",
    },
  ]);
  assert.deepEqual(writes, []);
  client.getDeal = async () => ({ deal: { version: 12 } });
  assert.equal((await controller.reconcileOperation(key))?.status, "ok");
  assert.deepEqual(writes, [["update", { ...outcome.args, base_version: 12, idempotency_key: "example-key-1" }]]);
  assert.equal(receipts.at(-1)?.[1].status, "ok");
  assert.deepEqual(effects, [["board refresh", "after-write"]]);
});

test("runOutcomeWrite uses the version exposed by the live client", async (t) => {
  const calls: unknown[] = [];
  const client = createLiveClient({
    fetchImpl: async (_path, init) => {
      calls.push(JSON.parse(String(init?.body)));
      const payload = calls.length === 1 ? { deal_id: deal.id, base_version: 12 } : { ok: true };
      return Response.json({ result: { content: [{ text: JSON.stringify(payload) }] } });
    },
  });
  const { controller } = fixture(t, { getDeal: client.getDeal, updateDeal: client.updateDeal });
  const step = { ...outcome, args: { deal: deal.id, outcome: "won", closed_on: closing.closedOn } };
  assert.equal((await controller.runOutcomeWrite("outcome:example", step, move("closed", false)))?.status, "ok");
  assert.equal(calls.length, 2);
  assert.partialDeepStrictEqual(calls[1], {
    params: { name: "update-deal", arguments: { ...step.args, base_version: 12, idempotency_key: "example-key-1" } },
  });
});

test("the dock resends a closing outcome with the same command key after a lost response", async (t) => {
  const sent: Readonly<CommandRequest>[] = [];
  const { controller, find, receipts } = fixture(t, {
    updateDeal: async (request) => {
      sent.push(request);
      if (sent.length === 1) throw new Error("Example response lost");
      return { ok: true };
    },
  });
  const step = { ...outcome, args: { deal: deal.id, base_version: 12, outcome: "won" } };
  await controller.runFollowUp("outcome:example", step);
  find<HTMLButtonElement>('#receiptDock button[data-event="reconcile"]').click();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0], sent[1]);
  assert.equal(receipts.at(-1)?.[1].status, "ok");
});

test("runFollowUp refreshes the open deal after a versioned note and retains its original request on retry", async (t) => {
  const { controller, client, state, effects, receipts } = fixture(t);
  state.panelDeal = deal.id;
  state.panelDetail = { deal };
  const sent: Readonly<CommandRequest>[] = [];
  client.addDealNote = async (request) => {
    sent.push(request);
    if (sent.length === 1) throw { status: 503 };
    return { ok: true };
  };
  const key = `deal-update:joe:${deal.id}`;
  await controller.runFollowUp(key, note);
  assert.equal(receipts.at(-1)?.[1].status, "unknown");
  state.panelDetail = { deal: { ...deal, seen: 14 } };
  await controller.runFollowUp(key, note);
  assert.equal(sent.length, 2);
  assert.equal(sent[0]?.seen_change_id, 7);
  assert.match(String(sent[0]?.happened_at), /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(sent[0], sent[1]);
  assert.deepEqual(effects, [
    "sync update form",
    ["board refresh", "after-write"],
    ["panel refresh", { changed: true }],
    "sync update form",
  ]);
});

test("runFollowUp chooses stable keys and sends seen versions only for applicable writes", async (t) => {
  const { controller, state, writes, receipts } = fixture(t);
  const args = { deal: deal.id };
  await controller.runFollowUp("item:move-token", { verb: "record-deal-item", args, summary: "New item" });
  await controller.runFollowUp("close:move-token", { verb: "update-deal", args, summary: "Update" });
  state.nextDealSaves = false;
  await controller.runFollowUp("date:move-token", { verb: "add-critical-date", args, summary: "Add date" });
  assert.deepEqual(writes, [
    ["item", { ...args, seen_change_id: 7, idempotency_key: "example-key-1" }],
    ["update", { ...args, idempotency_key: "example-key-2" }],
    ["date", { ...args, idempotency_key: "example-key-3" }],
  ]);
  assert.equal(receipts[0]?.[0], `new-item:${deal.id}`);
});

test("runFollowUp reloads stale next steps and previously decided email receipts", async (t) => {
  const { controller, client, state, receipts, effects } = fixture(t);
  state.panelDeal = deal.id;
  state.panelDetail = { deal };
  client.setNextStep = async (request) => {
    assert.equal(request.seen_change_id, 7);
    assert.equal(request.seen_current_step, null);
    throw refuse("version_conflict", "Review the latest step.");
  };
  client.decideDealEmail = async () => {
    throw refuse("already_decided", "Review the email.");
  };
  await controller.runFollowUp("step:move-token", {
    verb: "set-next-step",
    args: { deal: deal.id, text: "Example step" },
    reviewed: { currentStep: null },
    summary: "Next step",
  });
  const [key, step] = required(receipts.at(-1));
  assert.equal(key, `next-step:${deal.id}`);
  assert.equal(step.reason, "Review the latest step.");
  assert.equal(step.reload, true);
  assert.equal(step.retry, false);
  assert.deepEqual(effects, [["panel refresh", { changed: true }]]);
  await controller.runFollowUp("email:example", {
    verb: "decide-engine-deal-email",
    args: note.args,
    summary: "Email",
  });
  const [, email] = required(receipts.at(-1));
  assert.equal(email.reload, true);
  assert.equal(email.retry, false);
  assert.equal(email.canDispatch, false);
});

test("retryFieldWrite reuses the phase request and resumes its queued outcome once", async (t) => {
  const { controller, patch, receipts, writes, effects } = fixture(t);
  const sent: CommandRequest[] = [];
  patch.mock.mockImplementation(async (request) => {
    sent.push(request);
    if (sent.length === 1) throw { status: 503 };
    return { ok: true };
  });
  assert.deepEqual(await controller.runMove(move("closed", false), closing), { ok: false, errors: [] });
  assert.equal(receipts.at(-1)?.[1].status, "unknown");
  assert.deepEqual(writes, []);

  await controller.reconcileFieldWrite(phaseCell);
  await controller.resumeMoveFollowUps(phaseCell);
  await controller.reconcileFieldWrite(phaseCell);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0], sent[1]);
  assert.equal(receipts.at(-1)?.[0], `update-deal:${deal.id}:example-key-1`);
  assert.deepEqual(writes, [
    [
      "update",
      {
        deal: deal.id,
        fields: { outcome: "won", closed_on: "2026-12-21", won_value: 42 },
        base_version: 12,
        idempotency_key: "example-key-3",
      },
    ],
  ]);
  assert.ok(effects.some((effect) => Array.isArray(effect) && effect[0] === "panel refresh"));
});

test("runMoveBack refreshes the board when Undo is refused", async (t) => {
  const { controller, patch, effects, toasts } = fixture(t);
  patch.mock.mockImplementation(async () => {
    throw refuse("version_conflict", "The deal changed.");
  });
  const back = required(moveIntent({ ...deal, phase: "Legal", seen: 8 }, "negotiation"));
  await controller.runMoveBack(back);
  assert.deepEqual(effects, [["board refresh", "after-undo"], "render"]);
  assert.deepEqual(toasts, [["This deal changed. Reload the deal before saving.", { error: true }]]);
});

test("completion resets its fields and switches between Won and Lost", (t) => {
  const { controller, state, find, dialog } = fixture(t);
  const won = find<HTMLInputElement>('input[value="won"]');
  const lost = find<HTMLInputElement>('input[value="lost"]');
  const closeDate = find<HTMLInputElement>("#completionClosedOn");
  const wonValue = find<HTMLInputElement>("#completionWonValue");
  const reason = find<HTMLInputElement>("#completionReason");
  const errors = find("#completionErrors");
  won.checked = true;
  wonValue.value = "42";
  errors.textContent = "Example error";
  errors.hidden = false;
  reason.value = "Example reason";
  controller.openCompletion(move("closed"));
  assert.equal(dialog.open, true);
  assert.equal(find("#completionTitle").textContent, "Close Example Practice");
  assert.equal(find("#completionConfirm").textContent, "Save outcome");
  assert.equal(find("#completionPaused").hidden, true);
  assert.equal(find("#completionOutcomeField").hidden, false);
  assert.equal(closeDate.max, closeDate.value);
  assert.match(closeDate.value, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(won.checked, false);
  assert.equal(wonValue.value, "");
  assert.equal(reason.value, "");
  assert.equal(errors.hidden, true);
  assert.equal(errors.textContent, "");
  assert.equal(state.intent?.to, "closed");

  won.checked = true;
  controller.renderOutcomeState();
  assert.equal(controller.chosenOutcome(), "won");
  assert.equal(find("#completionWonValueField").hidden, false);
  assert.equal(find("#completionLostReasonField").hidden, true);
  assert.equal(find("#completionMoveDetails").hidden, false);

  lost.checked = true;
  controller.renderOutcomeState();
  assert.equal(controller.chosenOutcome(), "lost");
  assert.equal(find("#completionWonValueField").hidden, true);
  assert.equal(find("#completionLostReasonField").hidden, false);
  assert.equal(find("#completionMoveDetails").hidden, true);
});

test("completion restores focus and only announces a cancellation", (t) => {
  const { controller, state, dialog, find, effects, document } = fixture(t);
  const button = document.createElement("button");
  button.className = "kanban-card";
  button.dataset.id = deal.id;
  document.body.append(button);
  const path = find("#panelBody");
  path.innerHTML = '<div class="deal-path"><button data-path-phase="legal">Legal</button></div>';
  state.lifted = deal.id;
  state.target = "legal";
  controller.openCompletion(move());
  assert.equal(document.activeElement, find("#completionReason"));
  controller.closeCompletion({ cancelled: true });
  assert.equal(dialog.open, false);
  assert.equal(document.activeElement, button);
  assert.deepEqual([state.intent, state.lifted, state.target], [null, null, null]);
  assert.deepEqual(effects, ["render", ["announce", "Move cancelled. Example Practice stays in Negotiating."]]);

  state.panelDeal = deal.id;
  find("#recordPanel").hidden = false;
  controller.openCompletion(move());
  controller.closeCompletion({ cancelled: false });
  assert.equal(document.activeElement, find("[data-path-phase=legal]"));
  assert.deepEqual(effects.slice(2), ["render"]);
});

test("completion shows only advisories through the destination phase", async (t) => {
  const { controller, find } = fixture(t, {
    getDealPlaybook: async () => ({
      deal: {
        kind: "lease",
        advisories: [
          { target_phase: "legal", gate_key: "walk", missing: [{ label: "Example site walk record" }] },
          { target_phase: "closing", gate_key: "handoff", missing: [{ label: "Example handoff record" }] },
        ],
      },
      gates: [{ key: "walk", kind: "lease", label: "Site walk" }],
    }),
  });
  controller.openCompletion(move());
  const host = find("#completionAdvisories");
  assert.equal(host.hidden, false);
  assert.equal(host.textContent, "Checking playbook advisories…");
  await Promise.resolve();
  assert.equal(host.querySelector('[role="status"]')?.textContent, "Advisory only. You can still move this deal.");
  assert.deepEqual(
    [...host.querySelectorAll("li")].map((item) => item.textContent),
    ["Site walk · Example site walk record"],
  );
});
