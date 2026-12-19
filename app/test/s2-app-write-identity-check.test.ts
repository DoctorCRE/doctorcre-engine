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

type Commands = { pending(operation: string): unknown };
type DraftCase = [method: string, values: Record<string, string>, currentText: string];
type ReviewState = {
  selfActor: string;
  accountId: null;
  client: { startReview(request: Record<string, unknown>): Promise<unknown> };
  review?: { sessionId: string };
  commands?: Commands;
};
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
  performCommand: (...args: unknown[]) => Promise<unknown>;
  pendingCommand: (...args: unknown[]) => unknown;
  commandMessage: (...args: unknown[]) => string;
};
function isCommandFeedback(value: unknown): value is CommandFeedback {
  return (
    typeof value === "object" &&
    value !== null &&
    "performCommand" in value &&
    typeof value.performCommand === "function" &&
    "pendingCommand" in value &&
    typeof value.pendingCommand === "function" &&
    "commandMessage" in value &&
    typeof value.commandMessage === "function"
  );
}
const commandFeedback: unknown = await import(import.meta.resolve("../src/ui/js/command-feedback.ts"));
if (!isCommandFeedback(commandFeedback))
  throw new Error("Missing expected exports from ../src/ui/js/command-feedback.ts");
const { performCommand, pendingCommand, commandMessage } = commandFeedback;

type RetainedCommandsModule = {
  createRetainedCommands: (options: { scope(): string }) => Commands;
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

const drafts: DraftCase[] = [
  ["nextStepForm", { text: "Synthetic unsent step", next_date: "2026-11-12" }, "Partner step"],
  ["marketAgentForm", { agent_name: "Synthetic unsent agent", market: "Synthetic unsent city" }, "Partner agent"],
  ["accountOwnerForm", { owner: "joe" }, "dell"],
];
for (const [method, values, currentText] of drafts)
  test(`${method} preserves an unsent draft across conflict, review and reopen`, async (t) => {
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
    const deal = {
      id: "synthetic-deal",
      name: "Synthetic deal",
      version: 1,
      next_step: "Prior step",
      next_date: null,
      market_agent: "Prior agent",
      market: "Prior city",
    };
    const selected = {
      account_client_id: "synthetic-account",
      account_name: "Synthetic account",
      base_version: 1,
      account_owner: "joe",
    };
    const writes: Record<string, unknown>[] = [];
    const send = async (args: Record<string, unknown>) => {
      writes.push(structuredClone(args));
      return { ok: true, deal_id: deal.id };
    };
    const state = {
      selfActor: "joe",
      deals: new Map([[deal.id, deal]]),
      accounts: [selected],
      nextStepRequests: new Map(),
      nextStepInFlight: new Set(),
      client: {
        getDeal: async () => ({
          deal: { ...deal, version: 2, next_step: "Partner step", market_agent: "Partner agent" },
        }),
        getBoard: async () => ({ actor: "joe", accounts: [{ ...selected, base_version: 2, account_owner: "dell" }] }),
        setNextStep: send,
        setMarketAgent: send,
        setNationalAccountOwner: send,
      },
    };
    const context = vm.createContext({
      document,
      state,
      mountDealRoomForm,
      mountDealDate,
      createRetainedCommands,
      uuidv4: randomUUID,
      FormData: dom.window.FormData,
      $: (selector: string, root = document) => root.querySelector(selector),
      $$: (selector: string, root = document) => [...root.querySelectorAll(selector)],
      esc: String,
      actorName: String,
      setTimeout: () => 0,
      account: () => state.accounts[0],
      loadHome: async () => {},
      showToast() {},
      renderBoardOnly() {},
      confirmLocalWrite: () => deal,
    });
    vm.runInContext(
      source.slice(source.indexOf("function appWrite("), source.indexOf("function accountOwnerField(")) +
        source.slice(source.indexOf("function accountOwnerForm("), source.indexOf("function showConflict(")) +
        `\nglobalThis.open = () => ${method}('synthetic-deal');`,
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
    await open();
    for (const [name, value] of Object.entries(values)) {
      const input = required(document.querySelector<HTMLInputElement>(`[name="${name}"]`));
      input.value = value;
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    }
    await submit();
    assert.equal(writes.length, 0);
    assert.match(required(required(document.querySelector("#formError")).textContent), new RegExp(currentText));
    dialog.close();
    await open();
    for (const [name, value] of Object.entries(values))
      assert.equal(required(document.querySelector<HTMLInputElement>(`[name="${name}"]`)).value, value);
    await submit();
    assert.equal(writes.length, 0, "reopening alone does not approve the new version");
    const review = [...document.querySelectorAll("button")].find(
      (node) => node.textContent === "Review current values",
    );
    assert.ok(review, "the current values require explicit review");
    review.click();
    await submit();
    assert.equal(writes.length, 1);
    assert.equal(required(writes[0]).base_version, 2);
    for (const [name, value] of Object.entries(values)) assert.equal(required(writes[0])[name], value);
    dom.window.close();
  });

for (const live of [true, false])
  test(`agenda start retains its exact request until a complete receipt arrives (${live ? "live MCP" : "injected client"})`, async () => {
    const source = stripTypeScriptTypes(await readFile(new URL("../src/ui/js/app.ts", import.meta.url), "utf8"));
    const reviewModel: unknown = await import(import.meta.resolve("../src/ui/js/deal-review-model.ts"));
    if (!isRecord(reviewModel)) throw new Error("Expected deal review model exports");
    const requests: Record<string, unknown>[] = [];
    let renders = 0;
    const receipt = () => (requests.length === 1 ? { ok: true } : { ok: true, session_id: "synthetic-review-session" });
    const client = live
      ? createLiveClient({
          fetchImpl: async (path, init) => {
            if (path === "/auth/session")
              return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-session" });
            requests.push(callParams(init.body).arguments);
            return Response.json({ result: { content: [{ type: "text", text: JSON.stringify(receipt()) }] } });
          },
        })
      : {
          startReview: async (request: Record<string, unknown>) => {
            requests.push(structuredClone(request));
            return receipt();
          },
        };
    const state: ReviewState = { selfActor: "joe", accountId: null, client };
    const screenActions = new Map<string, { run(): Promise<unknown> }>();
    const context = vm.createContext({
      state,
      createRetainedCommands,
      ...reviewModel,
      performCommand,
      pendingCommand,
      commandMessage,
      screenCommands: {},
      screenActions,
      renderScreenActions() {},
      uuidv4: randomUUID,
      account: () => null,
      agendaDeals: () => [{ id: "synthetic-deal" }],
      $: () => ({ hidden: true, focus() {} }),
      showToast() {},
      renderAgenda() {
        renders++;
      },
    });
    vm.runInContext(
      source.slice(source.indexOf("function appWrite("), source.indexOf("function openForm(")) +
        source.slice(
          source.indexOf("async function runScreenAction("),
          source.indexOf("async function loadConfirms("),
        ) +
        source.slice(source.indexOf("async function startAgenda("), source.indexOf("function renderAgenda(")) +
        "\nglobalThis.start = startAgenda;",
      context,
    );
    const start: unknown = context.start;
    if (typeof start !== "function") throw new Error("Expected agenda start function");
    assert.equal(await start.call(context), false);
    assert.equal(renders, 0);
    const initialReview = state.review;
    assert.equal(initialReview, undefined);
    assert.ok(required(state.commands).pending("agenda-start"));
    assert.equal(await start.call(context), false);
    assert.equal(requests.length, 1, "Start cannot replace an unresolved request");
    await required(screenActions.get("agenda-start")).run();
    assert.deepEqual(requests[1], requests[0]);
    assert.equal(required(state.review).sessionId, "synthetic-review-session");
    assert.equal(renders, 1);
    assert.equal(required(state.commands).pending("agenda-start"), null);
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
