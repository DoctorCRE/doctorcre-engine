import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { JSDOM } from "jsdom";
import { FORM_ENTRY, uiBundle } from "../scripts/ui-bundle.ts";

type RetainedCommands = {
  send(
    key: string,
    args: Record<string, unknown>,
    send: (args: Record<string, unknown>) => Promise<unknown>,
  ): Promise<unknown>;
};
type NationalClient = {
  getBoard(): Promise<unknown>;
  setNationalAccountOwner(args: { owner: string }): Promise<unknown>;
};
type Schema = {
  type?: string;
  minimum?: number;
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, Schema>;
  items?: Schema;
};
type Evidence = {
  sources: { url: string; observed_at: string }[];
  field_evidence: Record<string, number[]>;
  discrepancies: unknown[];
};
type Args = Record<string, unknown> & { research_evidence?: Evidence };
type Reply = (name: string, args: Args, count: number) => object | Promise<object>;
type Actions = {
  addAccountForm(): void;
  addMarketDealForm(): void;
  marketAgentForm(id: string): void;
  accountOwnerForm(): void;
};
function isFormModule(
  value: unknown,
): value is Pick<typeof import("../src/ui/deal-room-forms.tsx"), "mountDealRoomForm"> {
  return (
    typeof value === "object" &&
    value !== null &&
    "mountDealRoomForm" in value &&
    typeof value.mountDealRoomForm === "function"
  );
}
function isActions(value: unknown): value is Actions {
  return (
    typeof value === "object" &&
    value !== null &&
    "addAccountForm" in value &&
    typeof value.addAccountForm === "function" &&
    "addMarketDealForm" in value &&
    typeof value.addMarketDealForm === "function" &&
    "marketAgentForm" in value &&
    typeof value.marketAgentForm === "function" &&
    "accountOwnerForm" in value &&
    typeof value.accountOwnerForm === "function"
  );
}
type CommandFeedbackModule = {
  beginCommand: (state: object, command: object) => unknown;
  settleCommand: (state: object, key: string, outcome: unknown) => unknown;
  classifyCommandOutcome: (outcome: object) => unknown;
  commandMessage: (outcome: unknown, subject: string) => string | null;
};
function isCommandFeedbackModule(value: unknown): value is CommandFeedbackModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "beginCommand" in value &&
    typeof value.beginCommand === "function" &&
    "settleCommand" in value &&
    typeof value.settleCommand === "function" &&
    "classifyCommandOutcome" in value &&
    typeof value.classifyCommandOutcome === "function" &&
    "commandMessage" in value &&
    typeof value.commandMessage === "function"
  );
}
const commandFeedbackModule: unknown = await import(import.meta.resolve("../src/ui/js/command-feedback.ts"));
if (!isCommandFeedbackModule(commandFeedbackModule))
  throw new Error("Missing expected exports from ../src/ui/js/command-feedback.ts");
const { beginCommand, settleCommand, classifyCommandOutcome, commandMessage } = commandFeedbackModule;

const bundle = await uiBundle((path) => readFile(new URL(`../${path}`, import.meta.url), "utf8"), FORM_ENTRY);
const bundledForm: unknown = await import(`data:text/javascript;base64,${bundle.toString("base64")}`);
if (!isFormModule(bundledForm)) throw new Error("Missing bundled deal form");
const { mountDealRoomForm } = bundledForm;

type FixtureClientModule = {
  createFixtureClient: (options: { seedUrl: string }) => Promise<{
    createNationalMarketDeal(args: object): Promise<{ ok: boolean; deal_id: string; account_client_id: string }>;
  }>;
};
function isFixtureClientModule(value: unknown): value is FixtureClientModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createFixtureClient" in value &&
    typeof value.createFixtureClient === "function"
  );
}
const fixtureClientModule: unknown = await import(import.meta.resolve("../src/ui/js/fixture-client.ts"));
if (!isFixtureClientModule(fixtureClientModule))
  throw new Error("Missing expected exports from ../src/ui/js/fixture-client.ts");
const { createFixtureClient } = fixtureClientModule;

type LiveClientModule = {
  createLiveClient: (options: {
    docContext: false;
    online(): boolean;
    fetchImpl(path: string, init: { body: string }): Promise<{ ok: boolean; json(): Promise<unknown> }>;
  }) => NationalClient;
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

type RetainedCommandsModule = {
  createRetainedCommands: (options: { scope(): string }) => RetainedCommands;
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

const fixture: unknown = JSON.parse(
  await readFile(new URL("./fixtures/national-account-schemas.json", import.meta.url), "utf8"),
);
const schemas = field(fixture, "schemas");
const app = stripTypeScriptTypes(await readFile(new URL("../src/ui/js/app.ts", import.meta.url), "utf8"));
const forms = app.slice(app.indexOf("function nationalResearchEvidence("), app.indexOf("function showConflict("));
const open = app.slice(app.indexOf("let formView"), app.indexOf("async function nextStepForm("));

// Validate the published schema, including extra top-level arguments rejected
// by CARR's mutation dispatcher even where inputSchema omits that constraint.
function validate(schema: Schema, value: unknown, path = "arguments") {
  if (schema.type === "integer") {
    assert.ok(Number.isSafeInteger(value), path);
    if (schema.minimum != null) assert.ok(typeof value === "number" && value >= schema.minimum, path);
  } else assert.equal(Array.isArray(value) ? "array" : typeof value, schema.type, path);
  if (schema.enum) assert.ok(schema.enum.includes(value), path);
  if (schema.type === "object") {
    assert.notEqual(value, null, path);
    const record = fixtureRecord(value);
    for (const key of schema.required || []) assert.ok(Object.hasOwn(record, key), `${path}.${key} required`);
    if (path === "arguments")
      for (const key of Object.keys(record)) assert.ok(schema.properties?.[key], `${key} not accepted`);
    for (const [key, child] of Object.entries(schema.properties || {}))
      if (Object.hasOwn(record, key)) validate(child, record[key], `${path}.${key}`);
  }
  const items = schema.items;
  if (items) {
    if (!Array.isArray(value)) throw new Error(`Expected array at ${path}`);
    value.forEach((item: unknown, index) => {
      validate(items, item, `${path}[${index}]`);
    });
  }
}

function evidenceGate(evidence: Evidence | undefined) {
  assert.ok(evidence?.sources.length, "Research evidence is required for a new sub-client");
  for (const source of evidence.sources) {
    assert.equal(new URL(source.url).protocol, "https:");
    assert.ok(
      Number.isFinite(Date.parse(source.observed_at)) &&
        Date.parse(source.observed_at) <= Date.parse("2026-10-23T00:00:00Z") + 300000,
    );
  }
  for (const field of ["name", "company", "phone", "specialty", "market"]) {
    const indices: number[] | undefined = evidence.field_evidence[field];
    assert.ok(indices?.length, `evidence for ${field}`);
    assert.ok(indices.every((index) => Number.isInteger(index) && index >= 0 && index < evidence.sources.length));
  }
  assert.ok(Array.isArray(evidence.discrepancies));
}

function harness(
  reply: Reply = () => ({ ok: true, account_client_id: "demo-account", deal_id: "demo-deal" }),
  { online = () => true, loadHome = async () => {} }: { online?: () => boolean; loadHome?: () => Promise<void> } = {},
) {
  const dom = new JSDOM(
    '<dialog id="formDialog"><form id="dialogForm"><span id="dialogContext"></span><h2 id="dialogTitle"></h2><div id="dialogBody"></div><p id="formError" hidden></p><button id="dialogSubmit"></button></form></dialog>',
  );
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });
  const document = dom.window.document;
  function $<T extends Element>(selector: string) {
    return document.querySelector<T>(selector);
  }
  const dialog = required($<HTMLDialogElement>("#formDialog"));
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
  };
  const sent: { name: string; args: Args }[] = [],
    toasts: string[] = [];
  let commands: RetainedCommands | undefined;
  const client = createLiveClient({
    docContext: false,
    online,
    fetchImpl: async (path, init) => {
      if (path === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-session" });
      const { name, arguments: rpcArgs } = rpcParams(init.body);
      if (!isArgs(rpcArgs)) throw new Error("Expected research evidence shape");
      const args = rpcArgs;
      if (name === "get-deal-room")
        return Response.json({
          result: { content: [{ type: "text", text: JSON.stringify({ deal_id: args.deal, version: 1 }) }] },
        });
      sent.push({ name, args });
      try {
        const schema = field(schemas, name);
        if (!isSchema(schema)) throw new Error("Expected command schema");
        validate(schema, args);
        if (
          name === "create-national-account" ||
          (name === "create-national-market-deal" && args.client_name !== "Demo Existing")
        )
          evidenceGate(args.research_evidence);
        const payload = await reply(name, args, sent.length);
        return {
          ok: true,
          json: async () => ({ result: { content: [{ type: "text", text: JSON.stringify(payload) }] } }),
        };
      } catch (error) {
        if (field(error, "message") === "lost reply") throw error;
        return {
          ok: true,
          json: async () => ({
            result: {
              isError: true,
              content: [
                { type: "text", text: JSON.stringify({ error: "missing_required", hint: field(error, "message") }) },
              ],
            },
          }),
        };
      }
    },
  });
  const state = {
    selfActor: "joe",
    nationalCreations: {},
    nationalConfirmations: {},
    deals: new Map([["demo-deal", { id: "demo-deal", name: "Demo deal", version: 1 }]]),
    client,
  };
  let keys = 0;
  const account = {
    account_name: "Demo Account",
    account_client_id: "demo-account",
    account_owner: "joe",
    base_version: 1,
  };
  const bindings = {
    state,
    document,
    mountDealRoomForm,
    appWrite: (key: string, args: Record<string, unknown>, send: Parameters<RetainedCommands["send"]>[2]) => {
      commands ||= createRetainedCommands({ scope: () => state.selfActor });
      return commands.send(key, args, send);
    },
    FormData: dom.window.FormData,
    $,
    $$: (selector: string) => [...document.querySelectorAll(selector)],
    esc: (value: unknown) =>
      String(value ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll('"', "&quot;"),
    actorName: String,
    uuidv4: () => `demo-key-${++keys}`,
    account: () => account,
    loadHome,
    showToast: (text: string) => toasts.push(text),
    setTimeout: () => {},
    confirmLocalWrite: () => ({}),
    renderBoardOnly: () => {},
    beginCommand,
    settleCommand,
    classifyCommandOutcome,
    commandMessage,
  };
  const actions: unknown = new Function(
    ...Object.keys(bindings),
    `${open}\n${forms}\nreturn {addAccountForm,addMarketDealForm,marketAgentForm,accountOwnerForm};`,
  )(...Object.values(bindings));
  if (!isActions(actions)) throw new Error("Missing national account actions");
  const fill = (values: Record<string, string>) => {
    for (const [name, value] of Object.entries(values)) {
      const field = document.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
        `[name="${name}"]`,
      );
      if (field) {
        field.value = value;
        field.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
      }
    }
  };
  return {
    actions,
    fill,
    sent,
    toasts,
    document,
    state,
    dialog,
    account,
    error: () => (required($<HTMLElement>("#formError")).hidden ? "" : required(required($("#formError")).textContent)),
    submit: (): unknown => {
      const form = required($<HTMLFormElement>("#dialogForm"));
      return Reflect.apply(required(form.onsubmit), form, [{ preventDefault() {}, currentTarget: form }]);
    },
  };
}

const research = {
  research_name: "https://example.com/demo/name",
  research_company: "https://example.com/demo/company",
  research_phone: "https://example.com/demo/phone",
  research_specialty: "https://example.com/demo/specialty",
  research_market: "https://example.com/demo/market",
  research_observed_at: "2026-10-22T10:00",
  research_discrepancies: "Phone not published",
};
const accountFields = { name: "Demo New Account", owner: "joe", vertical: "Dental", ...research };
const marketFields = {
  client_name: "Demo New",
  deal_name: "Demo market deal",
  market: "Demo City",
  client_mode: "new",
  ...research,
};

test("a saved account owner change stays confirmed when Deals cannot reload", async () => {
  const view = harness(undefined, {
    loadHome: async () => {
      throw Error("Board unavailable");
    },
  });
  const owners: string[] = [];
  view.state.client.getBoard = async () => ({ actor: "joe", accounts: [view.account] });
  view.state.client.setNationalAccountOwner = async (args) => {
    owners.push(args.owner);
    return { ok: true, account_client_id: view.account.account_client_id, owner: args.owner };
  };
  view.actions.accountOwnerForm();
  view.fill({ owner: "dell" });
  await view.submit();
  assert.deepEqual(owners, ["dell"]);
  assert.equal(view.dialog.open, false);
  assert.deepEqual(view.toasts, ["Owner saved. Reload Deals to see the current owner."]);
});

test("new account sends source-backed evidence in the exact producer schema", async () => {
  const view = harness();
  view.actions.addAccountForm();
  view.fill(accountFields);
  await view.submit();
  assert.equal(view.error(), "");
  assert.equal(view.dialog.open, false);
  assert.equal(view.sent.length, 1);
  evidenceGate(required(view.sent[0]).args.research_evidence);
  assert.deepEqual(required(required(view.sent[0]).args.research_evidence).discrepancies, ["Phone not published"]);
  assert.deepEqual(view.toasts, ["National account created"]);
});

test("missing or invalid research stays actionable without sending or claiming success", async () => {
  for (const change of [
    { research_phone: "" },
    { research_market: "http://example.com/demo" },
    { research_observed_at: "2999-01-01T10:00" },
  ]) {
    const view = harness();
    view.actions.addAccountForm();
    view.fill({ ...accountFields, ...change });
    await view.submit();
    assert.ok(view.error());
    assert.equal(view.dialog.open, true);
    assert.equal(view.sent.length, 0);
    assert.deepEqual(view.toasts, []);
  }
});

test("duplicate candidates require a deliberate separate-brand confirmation and a new key", async () => {
  const view = harness((_, args) =>
    args.force_new
      ? { ok: true, account_client_id: "demo-created" }
      : {
          needs_confirm: true,
          candidates: [{ id: "demo-existing", name: "Demo Existing <brand>" }],
          hint: "Review the existing organization.",
        },
  );
  view.actions.addAccountForm();
  view.fill(accountFields);
  await view.submit();
  assert.equal(view.dialog.open, true);
  assert.deepEqual(view.toasts, []);
  assert.match(
    required(required(view.document.querySelector<HTMLElement>("#dialogBody")).textContent),
    /Demo Existing <brand>/,
  );
  await view.submit();
  assert.equal(view.sent.length, 1);
  required(view.document.querySelector<HTMLInputElement>('[name="confirm_separate"]')).checked = true;
  await view.submit();
  assert.equal(required(view.sent[1]).args.force_new, true);
  assert.notEqual(required(view.sent[1]).args.idempotency_key, required(view.sent[0]).args.idempotency_key);
  assert.deepEqual(required(view.sent[1]).args.research_evidence, required(view.sent[0]).args.research_evidence);
  assert.equal(view.toasts.length, 1);
});

test("a lost separate-brand reply can be checked after reopening without another confirmation", async () => {
  const view = harness((_, args, count) => {
    if (!args.force_new) return { needs_confirm: true, candidates: [{ id: "demo-existing", name: "Demo Existing" }] };
    if (count === 2) throw Error("lost reply");
    return { ok: true, account_client_id: "demo-created" };
  });
  view.actions.addAccountForm();
  view.fill(accountFields);
  await view.submit();
  required(view.document.querySelector<HTMLInputElement>('[name="confirm_separate"]')).checked = true;
  await view.submit();
  view.actions.addAccountForm();
  assert.equal(required(view.document.querySelector<HTMLFormElement>("#dialogForm")).checkValidity(), true);
  await view.submit();
  assert.deepEqual(view.sent[2], view.sent[1]);
  assert.equal(view.toasts.length, 1);
});

test("duplicate review can return to editable details before a separate-brand send", async () => {
  const view = harness((_, args) =>
    args.name === "Demo Corrected Brand"
      ? { ok: true, account_client_id: "demo-corrected" }
      : { needs_confirm: true, candidates: [{ id: "demo-existing", name: "Demo Existing" }] },
  );
  view.actions.addAccountForm();
  view.fill(accountFields);
  await view.submit();
  required(view.document.querySelector<HTMLElement>("#nationalEditDetails")).click();
  view.fill({ name: "Demo Corrected Brand" });
  await view.submit();
  assert.equal(view.error(), "");
  assert.equal(required(view.sent[1]).args.name, "Demo Corrected Brand");
  assert.equal(Object.hasOwn(required(view.sent[1]).args, "force_new"), false);
  assert.equal(view.toasts.length, 1);
});

test("new and reused sub-clients send distinct valid market requests", async () => {
  for (const mode of ["new", "existing"]) {
    const view = harness();
    view.actions.addMarketDealForm();
    view.fill({ ...marketFields, client_mode: mode, client_name: mode === "existing" ? "Demo Existing" : "Demo New" });
    await view.submit();
    assert.equal(view.error(), "");
    assert.equal(view.toasts.length, 1);
    if (mode === "new") evidenceGate(required(view.sent[0]).args.research_evidence);
    else assert.equal(Object.hasOwn(required(view.sent[0]).args, "research_evidence"), false);
  }
});

test("an existing sub-client name that does not match stays open with evidence guidance", async () => {
  const view = harness();
  view.actions.addMarketDealForm();
  view.fill({ ...marketFields, client_mode: "existing" });
  await view.submit();
  assert.match(view.error(), /Research evidence/);
  assert.equal(view.dialog.open, true);
  assert.deepEqual(view.toasts, []);
});

test("unconfirmed, refused and incomplete replies never close creation or announce success", async () => {
  for (const payload of [
    { ok: false, error: "refused" },
    {},
    { ok: true },
    { ok: true, needs_confirm: true, candidates: [] },
  ]) {
    for (const kind of ["account", "market"]) {
      const view = harness(() => payload);
      view.actions[kind === "account" ? "addAccountForm" : "addMarketDealForm"]();
      view.fill(kind === "account" ? accountFields : marketFields);
      await view.submit();
      assert.equal(view.dialog.open, true);
      assert.ok(view.error());
      assert.deepEqual(view.toasts, []);
    }
  }
});

test("lost creation replies retain exact request and key across reopen", async () => {
  for (const kind of ["account", "market"]) {
    const view = harness((_, args, count) => {
      if (count === 1) throw Error("lost reply");
      return { ok: true, account_client_id: args.account_client_id || "demo-created", deal_id: "demo-deal" };
    });
    const action = kind === "account" ? "addAccountForm" : "addMarketDealForm";
    view.actions[action]();
    view.fill(kind === "account" ? accountFields : marketFields);
    await view.submit();
    assert.equal(view.dialog.open, true);
    assert.deepEqual(view.toasts, []);
    view.actions[action]();
    assert.equal(
      required(view.document.querySelector<HTMLInputElement>(`[name="${kind === "account" ? "name" : "deal_name"}"]`))
        .value,
      kind === "account" ? accountFields.name : marketFields.deal_name,
    );
    await view.submit();
    assert.equal(view.error(), "");
    assert.deepEqual(view.sent[1], view.sent[0]);
    assert.equal(view.toasts.length, 1);
  }
});

test("blank optional market assignment is omitted rather than sent as null", async () => {
  const view = harness();
  view.actions.marketAgentForm("demo-deal");
  view.fill({ agent_name: "Demo Agent", market: "  " });
  await view.submit();
  assert.equal(view.error(), "");
  assert.equal(Object.hasOwn(required(view.sent[0]).args, "market"), false);
});

test("fixture market creation supplies the producer receipt and replays the same deal", async () => {
  const seed = await readFile(new URL("../data/board-seed.json", import.meta.url), "utf8");
  const client = await createFixtureClient({
    seedUrl: `data:application/json;base64,${Buffer.from(seed).toString("base64")}`,
  });
  const args = {
    account_client_id: "demo-account-001",
    client_name: "Demo Existing",
    deal_name: "Demo New Market",
    market: "Demo City",
    idempotency_key: "demo-market-key",
  };
  const result = await client.createNationalMarketDeal(args);
  assert.equal(result.ok, true);
  assert.equal(typeof result.deal_id, "string");
  assert.equal(result.account_client_id, args.account_client_id);
  assert.deepEqual(await client.createNationalMarketDeal(args), result);
});

for (const kind of ["account", "market", "separate brand"]) {
  test(`${kind} retains an unresolved creation through offline checks and reconnect`, async () => {
    let online = true;
    let lost = false;
    const view = harness(
      (_, args) => {
        if (kind === "separate brand" && !args.force_new)
          return { needs_confirm: true, candidates: [{ id: "demo-existing", name: "Demo Existing" }] };
        if (!lost) {
          lost = true;
          throw Error("lost reply");
        }
        return { ok: true, account_client_id: args.account_client_id || "demo-created", deal_id: "demo-deal" };
      },
      { online: () => online },
    );
    const action = kind === "market" ? "addMarketDealForm" : "addAccountForm";
    view.actions[action]();
    view.fill(kind === "market" ? marketFields : accountFields);
    await view.submit();
    if (kind === "separate brand") {
      required(view.document.querySelector<HTMLInputElement>('[name="confirm_separate"]')).checked = true;
      await view.submit();
    }
    const original = view.sent.at(-1);
    online = false;
    view.actions[action]();
    await view.submit();
    assert.equal(Object.keys(view.state.nationalCreations).length, 1);
    assert.equal(
      required(view.document.querySelector<HTMLElement>("#dialogSubmit")).textContent,
      "Check creation outcome",
    );
    assert.equal(required(view.document.querySelector<HTMLFieldSetElement>("#nationalCreationFields")).disabled, true);
    assert.deepEqual(view.toasts, []);
    online = true;
    view.actions[action]();
    await view.submit();
    assert.deepEqual(view.sent.at(-1), original);
    assert.equal(view.toasts.length, 1);
  });
}

test("an initial offline creation releases unsent fields for correction", async () => {
  const view = harness(undefined, { online: () => false });
  view.actions.addAccountForm();
  view.fill(accountFields);
  await view.submit();
  assert.equal(view.sent.length, 0);
  assert.deepEqual(view.state.nationalCreations, {});
  assert.equal(required(view.document.querySelector<HTMLFieldSetElement>("#nationalCreationFields")).disabled, false);
});

test("a refused reopened separate-brand replay allows deliberate reconfirmation", async () => {
  const view = harness((_, args, count) => {
    if (!args.force_new) return { needs_confirm: true, candidates: [{ id: "demo-existing", name: "Demo Existing" }] };
    if (count === 2) throw Error("lost reply");
    if (count === 3) return { ok: false, error: "invalid_request" };
    return { ok: true, account_client_id: "demo-created" };
  });
  view.actions.addAccountForm();
  view.fill(accountFields);
  await view.submit();
  required(view.document.querySelector<HTMLInputElement>('[name="confirm_separate"]')).checked = true;
  await view.submit();
  view.actions.addAccountForm();
  await view.submit();
  const confirm = required(view.document.querySelector<HTMLInputElement>('[name="confirm_separate"]'));
  assert.equal(confirm.disabled, false);
  assert.equal(confirm.checked, false);
  await view.submit();
  assert.equal(view.sent.length, 3);
  confirm.checked = true;
  await view.submit();
  assert.equal(view.error(), "");
  assert.equal(view.sent.length, 4);
  assert.notEqual(required(view.sent[3]).args.idempotency_key, required(view.sent[2]).args.idempotency_key);
  assert.equal(view.toasts.length, 1);
});

function rpcParams(body: string) {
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
    typeof value.params.arguments !== "object" ||
    value.params.arguments === null
  ) {
    throw new Error("Expected MCP request");
  }
  return {
    ...value.params,
    name: value.params.name,
    arguments: Object.fromEntries<unknown>(Object.entries(value.params.arguments)),
  };
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && key in value ? Reflect.get(value, key) : undefined;
}

function isArgs(args: Record<string, unknown>): args is Args {
  const evidence = args.research_evidence;
  if (evidence === undefined) return true;
  const sources = field(evidence, "sources");
  const indices = field(evidence, "field_evidence");
  return (
    Array.isArray(sources) &&
    sources.every(
      (source: unknown) => typeof field(source, "url") === "string" && typeof field(source, "observed_at") === "string",
    ) &&
    typeof indices === "object" &&
    indices !== null &&
    Object.values(indices).every(
      (value: unknown) => Array.isArray(value) && value.every((index: unknown) => typeof index === "number"),
    )
  );
}
function isSchema(value: unknown): value is Schema {
  if (typeof value !== "object" || value === null) return false;
  const type = field(value, "type");
  const minimum = field(value, "minimum");
  const allowed = field(value, "enum");
  const keys = field(value, "required");
  const properties = field(value, "properties");
  const items = field(value, "items");
  return (
    (type === undefined || typeof type === "string") &&
    (minimum === undefined || typeof minimum === "number") &&
    (allowed === undefined || Array.isArray(allowed)) &&
    (keys === undefined || (Array.isArray(keys) && keys.every((key: unknown) => typeof key === "string"))) &&
    (properties === undefined ||
      (typeof properties === "object" && properties !== null && Object.values(properties).every(isSchema))) &&
    (items === undefined || isSchema(items))
  );
}
function fixtureRecord(value: unknown) {
  if (typeof value !== "object" || value === null) throw new Error("Expected an object in the schema fixture");
  return Object.fromEntries<unknown>(Object.entries(value));
}

function required<T>(value: T): NonNullable<T> {
  if (value == null) throw new Error("Expected fixture value");
  return value;
}
