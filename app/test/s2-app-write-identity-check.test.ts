import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { FORM_ENTRY, uiBundle } from "../scripts/ui-bundle.ts";
import { mountDealDate } from "../src/ui/deal-overview-side.ts";

function isSubmitForm(value: unknown): value is SubmitForm {
  return typeof value === "function";
}

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

const bundle = await uiBundle((path) => readFile(new URL(`../${path}`, import.meta.url), "utf8"), FORM_ENTRY);
function callParams(body: RequestInit["body"]): { name: string; arguments: Record<string, unknown> } {
  if (typeof body !== "string") throw new Error("Expected MCP request body");
  const value: unknown = JSON.parse(body);
  if (
    typeof value !== "object" ||
    value === null ||
    !("params" in value) ||
    typeof value.params !== "object" ||
    value.params === null ||
    !("name" in value.params) ||
    typeof value.params.name !== "string" ||
    !("arguments" in value.params) ||
    !isRecord(value.params.arguments)
  ) {
    throw new Error("Expected MCP command parameters");
  }
  return { name: value.params.name, arguments: value.params.arguments };
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

type DealRoomFormModule = {
  mountDealRoomForm: typeof import("../src/ui/deal-room-forms.tsx").mountDealRoomForm;
};
function isDealRoomFormModule(value: unknown): value is DealRoomFormModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "mountDealRoomForm" in value &&
    typeof value.mountDealRoomForm === "function"
  );
}
const dealRoomFormModule: unknown = await import(`data:text/javascript;base64,${bundle.toString("base64")}`);
if (!isDealRoomFormModule(dealRoomFormModule)) throw new Error("Missing expected exports from deal room form bundle");
const { mountDealRoomForm } = dealRoomFormModule;

type SubmitForm = (event: { preventDefault(): void; currentTarget: HTMLFormElement }) => unknown;

type LiveClientModule = {
  createLiveClient: (options: { fetchImpl(path: string, init: RequestInit): Promise<Response> }) => {
    startReview(request: Record<string, unknown>): Promise<{ session_id: string }>;
  };
};
function isLiveClientModule(value: unknown): value is LiveClientModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createLiveClient" in value &&
    typeof value.createLiveClient === "function"
  );
}
const liveClientModule: unknown = await import(import.meta.resolve("../src/ui/js/live-client.ts"));
if (!isLiveClientModule(liveClientModule)) throw new Error("Missing expected exports from ../src/ui/js/live-client.ts");
const { createLiveClient } = liveClientModule;

type CommandFeedback = {
  classifyCommandOutcome: (...args: unknown[]) => unknown;
  commandMessage: (...args: unknown[]) => string;
};
function isCommandFeedback(value: unknown): value is CommandFeedback {
  return (
    typeof value === "object" &&
    value !== null &&
    "classifyCommandOutcome" in value &&
    typeof value.classifyCommandOutcome === "function" &&
    "commandMessage" in value &&
    typeof value.commandMessage === "function"
  );
}
const commandFeedback: unknown = await import(import.meta.resolve("../src/ui/js/command-feedback.ts"));
if (!isCommandFeedback(commandFeedback))
  throw new Error("Missing expected exports from ../src/ui/js/command-feedback.ts");
const { classifyCommandOutcome, commandMessage } = commandFeedback;
const { dealStepVersion, partnerDealStep } = await import("../src/ui/js/local-deals-model.ts");

type RetainedCommandsModule = {
  createRetainedCommands: (options: { scope(): string }) => unknown;
};
function isRetainedCommandsModule(value: unknown): value is RetainedCommandsModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createRetainedCommands" in value &&
    typeof value.createRetainedCommands === "function"
  );
}
const retainedCommandsModule: unknown = await import(import.meta.resolve("../src/ui/js/retained-commands.ts"));
if (!isRetainedCommandsModule(retainedCommandsModule))
  throw new Error("Missing expected exports from ../src/ui/js/retained-commands.ts");
const { createRetainedCommands } = retainedCommandsModule;

test("nextStepForm preserves an unsent draft across a version conflict, review and reopen", async (t) => {
  const source = stripTypeScriptTypes(await readFile(new URL("../src/ui/js/app.ts", import.meta.url), "utf8"));
  const dom = new JSDOM(
    '<dialog id="formDialog"><p id="dialogContext"></p><h2 id="dialogTitle"></h2><form id="dialogForm"><div id="dialogBody"></div><p id="formError"></p><button id="dialogSubmit"></button></form></dialog>',
  );
  Object.assign(globalThis, { window: dom.window });
  globalThis.document = dom.window.document;
  const priorInput = globalThis.HTMLInputElement,
    priorEvent = globalThis.Event;
  globalThis.HTMLInputElement = dom.window.HTMLInputElement;
  globalThis.Event = dom.window.Event;
  t.after(() => {
    globalThis.HTMLInputElement = priorInput;
    globalThis.Event = priorEvent;
  });
  const document = dom.window.document,
    dialog = required(document.querySelector("dialog"));
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
  };
  const deal = { id: "synthetic-deal", name: "Synthetic deal", seen: 1 };
  const step = (description: string, change_id: number) => ({
    id: "synthetic-step",
    owner: "joe",
    description,
    change_id,
    due_on: null,
  });
  let current = { seen: 1, next_actions: [step("Prior step", 1)] };
  const writes: Record<string, unknown>[] = [];
  const state = {
    selfActor: "joe",
    deals: new Map([[deal.id, deal]]),
    nextStepRequests: new Map(),
    nextStepInFlight: new Set(),
    boardSync: { requestRefresh() {} },
    client: {
      getDeal: async () => ({ deal: { ...deal, seen: current.seen }, next_actions: current.next_actions }),
      setNextStep: async (args: Record<string, unknown>) => {
        writes.push(structuredClone(args));
        if (writes.length === 1) {
          current = { seen: 2, next_actions: [step("Partner step", 2)] };
          throw Object.assign(new Error("Refused"), { payload: { error: "version_conflict" } });
        }
        return { ok: true };
      },
    },
  };
  const context = vm.createContext({
    document,
    state,
    mountDealRoomForm,
    mountDealDate,
    createRetainedCommands,
    classifyCommandOutcome,
    commandMessage,
    dealStepVersion,
    partnerDealStep,
    businessDay: () => "2026-11-01",
    formatCalendarDate: String,
    uuidv4: randomUUID,
    FormData: dom.window.FormData,
    $: (selector: string, root = document) => root.querySelector(selector),
    $$: (selector: string, root = document) => [...root.querySelectorAll(selector)],
    setTimeout: () => 0,
    showToast() {},
    renderBoardOnly() {},
  });
  vm.runInContext(
    `${source.slice(source.indexOf("function appWrite("), source.indexOf("function parkDealForm("))}
globalThis.open = () => nextStepForm('synthetic-deal');`,
    context,
  );
  const form = required(document.querySelector<HTMLFormElement>("#dialogForm"));
  const submit = () => {
    const onSubmit: unknown = form.onsubmit;
    if (!isSubmitForm(onSubmit)) throw new Error("Expected deal form submit handler");
    return onSubmit.call(form, { preventDefault() {}, currentTarget: form });
  };
  const open: unknown = context.open;
  if (typeof open !== "function") throw new Error("Expected deal editor open function");
  const values = { text: "Synthetic unsent step", next_date: "2026-11-12" };
  await open();
  for (const [name, value] of Object.entries(values)) {
    const input = required(document.querySelector<HTMLInputElement>(`[name="${name}"]`));
    input.value = value;
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  }
  await submit();
  assert.equal(writes.length, 1);
  assert.equal(required(writes[0]).seen_change_id, 1);
  assert.match(required(required(document.querySelector("#formError")).textContent), /Partner step/);
  dialog.close();
  await open();
  for (const [name, value] of Object.entries(values))
    assert.equal(required(document.querySelector<HTMLInputElement>(`[name="${name}"]`)).value, value);
  await submit();
  assert.equal(writes.length, 1, "reopening alone does not approve the new version");
  const review = [...document.querySelectorAll("button")].find((node) => node.textContent === "Review current values");
  assert.ok(review, "the current values require explicit review");
  review.click();
  await submit();
  assert.equal(writes.length, 2);
  assert.equal(required(writes[1]).seen_change_id, 2);
  assert.deepEqual(required(writes[1]).seen_current_step, { next_step_id: "synthetic-step", change_id: 2 });
  for (const [name, value] of Object.entries(values)) assert.equal(required(writes[1])[name], value);
  dom.window.close();
});

test("the live agenda client itself retains the key after a malformed successful receipt", async () => {
  const requests: Record<string, unknown>[] = [];
  const client = createLiveClient({
    fetchImpl: async (path, init) => {
      if (path === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-session" });
      requests.push(callParams(init.body).arguments);
      const payload = requests.length === 1 ? { ok: true } : { ok: true, session_id: "synthetic-review" };
      return Response.json({ result: { content: [{ type: "text", text: JSON.stringify(payload) }] } });
    },
  });
  await assert.rejects(client.startReview({ workspace_kind: "team" }), { code: "unknown_outcome" });
  assert.equal((await client.startReview({ workspace_kind: "team" })).session_id, "synthetic-review");
  assert.deepEqual(requests[1], requests[0]);
});
