import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { JSDOM } from "jsdom";
import { beginCommand, classifyCommandOutcome, commandMessage, settleCommand } from "../src/ui/js/command-feedback.ts";
import { createFixtureClient } from "../src/ui/js/fixture-client.ts";
import { createLiveClient } from "../src/ui/js/live-client.ts";
import { domChildren, domElements } from "../src/ui/js/navigation.ts";
import { createRetainedCommands } from "../src/ui/js/retained-commands.ts";
import { nameMatchDetails } from "../src/ui/name-match.ts";

type Args = Record<string, unknown>;
type Reply = (name: string, args: Args, count: number) => object | Promise<object>;
type Actions = {
  addAccountForm(): void;
  addMarketDealForm(): void;
  marketAgentForm(id: string): void;
  accountOwnerForm(): void;
};
function isActions(value: unknown): value is Actions {
  return (
    typeof value === "object" &&
    value !== null &&
    ["addAccountForm", "addMarketDealForm", "marketAgentForm", "accountOwnerForm"].every(
      (name) => typeof Reflect.get(value, name) === "function",
    )
  );
}

const app = stripTypeScriptTypes(await readFile(new URL("../src/ui/js/app.ts", import.meta.url), "utf8"));
const forms = app.slice(app.indexOf("function renderNationalCandidateRows("), app.indexOf("async function openDeal("));
const open = app.slice(app.indexOf("let formView"), app.indexOf("function buildNextStepRequest("));

function harness(
  reply: Reply = () => ({ ok: true, account_client_id: "demo-account", deal_id: "demo-deal" }),
  { online = () => true, loadHome = async () => {} }: { online?: () => boolean; loadHome?: () => Promise<void> } = {},
) {
  const dom = new JSDOM(
    '<dialog id="formDialog"><form id="dialogForm"><span id="dialogContext"></span><h2 id="dialogTitle"></h2><div id="dialogBody"></div><p id="formError" hidden></p><button id="dialogSubmit"></button></form></dialog>',
  );
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, Node: dom.window.Node });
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
  let commands: ReturnType<typeof createRetainedCommands<string>> | undefined;
  const client = createLiveClient({
    docContext: false,
    online,
    fetchImpl: async (path: string, init?: RequestInit) => {
      if (path === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-session" });
      const { name, arguments: args } = rpcParams(String(init?.body));
      sent.push({ name, args });
      const payload = await reply(name, args, sent.length);
      return Response.json({ result: { content: [{ type: "text", text: JSON.stringify(payload) }] } });
    },
  });
  Object.assign(client, {
    getMarketDealChoices: async () => ({
      markets: [["demo-market", "Demo Market"]],
      locations: [["demo-location", "Demo Location"]],
    }),
    searchPeople: async () => [["demo-party", "Demo Agent"]],
  });
  const state = {
    selfActor: "joe",
    nationalCreations: {},
    nationalConfirmations: {},
    deals: new Map([["demo-deal", { id: "demo-deal", name: "Demo deal", seen: 4 }]]),
    accounts: [],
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
    el: domElements(document).el,
    childNodes: domChildren,
    nameMatchDetails,
    Option: dom.window.Option,
    Element: dom.window.Element,
    appWrite: (key: string, args: Args, send: (args: Args) => Promise<unknown>) => {
      commands ||= createRetainedCommands({ scope: () => state.selfActor });
      return commands.send(key, args, send);
    },
    FormData: dom.window.FormData,
    $,
    $$: (selector: string) => [...document.querySelectorAll(selector)],
    actorName: String,
    uuidv4: () => `demo-key-${++keys}`,
    account: () => account,
    loadHome,
    showToast: (text: string) => toasts.push(text),
    setTimeout: () => {},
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
      const field = document.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`);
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
    submit: (submitter?: HTMLElement): unknown => {
      const form = required($<HTMLFormElement>("#dialogForm"));
      return Reflect.apply(required(form.onsubmit), form, [{ preventDefault() {}, currentTarget: form, submitter }]);
    },
  };
}

const settled = () => new Promise((resolve) => setImmediate(resolve));
const accountFields = { name: "Demo New Account", owner: "dell" };
const marketFields = { name: "Demo market deal", market_id: "demo-market", client_id: "demo-location" };
const withoutKey = ({ idempotency_key: _, ...args }: Args) => args;
const confirmSeparate = (view: ReturnType<typeof harness>) => {
  required(view.document.querySelector<HTMLInputElement>('[name="confirm_separate"]')).checked = true;
};
const nameExists: Reply = (_, args) =>
  args.force_new || args.company_id
    ? { ok: true, account_client_id: String(args.company_id || "demo-created"), owner: args.owner }
    : { needs_confirm: true, candidates: [{ id: "demo-existing", name: "Demo Existing <co>" }], hint: "Name on file." };

async function openMarketDeal(view: ReturnType<typeof harness>) {
  view.actions.addMarketDealForm();
  await settled();
}

test("a saved account owner change stays confirmed when Deals cannot reload", async () => {
  const view = harness(undefined, {
    loadHome: async () => {
      throw Error("Board unavailable");
    },
  });
  view.actions.accountOwnerForm();
  view.fill({ owner: "dell" });
  await view.submit();
  assert.equal(required(view.sent[0]).name, "set-national-account-owner");
  assert.deepEqual(withoutKey(required(view.sent[0]).args), {
    account_client_id: "demo-account",
    owner: "dell",
    base_version: 1,
    next_deal_save: true,
  });
  assert.equal(view.dialog.open, false);
  assert.deepEqual(view.toasts, ["Owner saved. Reload Deals to see the current owner."]);
});

test("a new account sends its name, owner and an Engine save", async () => {
  const view = harness();
  view.actions.addAccountForm();
  view.fill(accountFields);
  await view.submit();
  assert.equal(view.error(), "");
  assert.equal(view.dialog.open, false);
  assert.equal(required(view.sent[0]).name, "create-national-account");
  assert.deepEqual(withoutKey(required(view.sent[0]).args), { ...accountFields, next_deal_save: true });
  assert.deepEqual(view.toasts, ["National account created"]);
});

test("a name on file requires a deliberate separate-company confirmation and a new key", async () => {
  const view = harness(nameExists);
  view.actions.addAccountForm();
  view.fill(accountFields);
  await view.submit();
  assert.equal(view.dialog.open, true);
  assert.deepEqual(view.toasts, []);
  assert.match(required(view.document.querySelector("#dialogBody")?.textContent), /Demo Existing <co>/);
  await view.submit();
  assert.equal(view.sent.length, 1);
  confirmSeparate(view);
  await view.submit();
  assert.equal(required(view.sent[1]).args.force_new, true);
  assert.notEqual(required(view.sent[1]).args.idempotency_key, required(view.sent[0]).args.idempotency_key);
  assert.equal(required(view.sent[1]).args.name, accountFields.name);
  assert.equal(view.toasts.length, 1);
});

test("choosing a company on file makes that company the national account", async () => {
  const view = harness(nameExists);
  view.actions.addAccountForm();
  view.fill(accountFields);
  await view.submit();
  const choose = required(view.document.querySelector<HTMLButtonElement>('button[name="company_id"]'));
  await view.submit(choose);
  assert.equal(required(view.sent[1]).args.company_id, "demo-existing");
  assert.equal(Object.hasOwn(required(view.sent[1]).args, "force_new"), false);
  assert.equal(view.dialog.open, false);
  assert.deepEqual(view.toasts, ["National account created"]);
});

test("a lost separate-company reply can be checked after reopening without another confirmation", async () => {
  const view = harness((name, args, count) =>
    count === 2 ? Promise.reject(Error("lost reply")) : nameExists(name, args, count),
  );
  view.actions.addAccountForm();
  view.fill(accountFields);
  await view.submit();
  confirmSeparate(view);
  await view.submit();
  view.actions.addAccountForm();
  assert.equal(required(view.document.querySelector<HTMLFormElement>("#dialogForm")).checkValidity(), true);
  await view.submit();
  assert.deepEqual(view.sent[2], view.sent[1]);
  assert.equal(view.toasts.length, 1);
});

test("a name on file can return to editable details before a separate-company send", async () => {
  const view = harness((name, args, count) =>
    args.name === "Demo Corrected Company"
      ? { ok: true, account_client_id: "demo-corrected" }
      : nameExists(name, args, count),
  );
  view.actions.addAccountForm();
  view.fill(accountFields);
  await view.submit();
  required(view.document.querySelector<HTMLElement>("#nationalEditDetails")).click();
  view.fill({ name: "Demo Corrected Company" });
  await view.submit();
  assert.equal(view.error(), "");
  assert.equal(required(view.sent[1]).args.name, "Demo Corrected Company");
  assert.equal(Object.hasOwn(required(view.sent[1]).args, "force_new"), false);
  assert.equal(view.toasts.length, 1);
});

test("a market deal sends its market and an existing or new location", async () => {
  const base = {
    next_deal_save: true,
    account_client_id: "demo-account",
    name: marketFields.name,
    market_id: "demo-market",
    owner: "joe",
    phase: "pending",
    reason: "start_up",
  };
  for (const [fields, location] of [
    [{}, { client_id: "demo-location" }],
    [
      { location_mode: "new", location_kind: "company", location_name: "Demo New Location" },
      { new_location: { name: "Demo New Location", kind: "company" } },
    ],
  ] as const) {
    const view = harness();
    await openMarketDeal(view);
    view.fill({ ...marketFields, ...fields });
    await view.submit();
    assert.equal(view.error(), "");
    assert.equal(required(view.sent[0]).name, "create-national-market-deal");
    assert.deepEqual(withoutKey(required(view.sent[0]).args), { ...base, ...location });
    assert.deepEqual(view.toasts, ["Market deal added to Demo Account"]);
  }
});

test("a market deal needs a name, market and location before it sends", async () => {
  const view = harness();
  await openMarketDeal(view);
  view.fill({ name: marketFields.name, location_mode: "new" });
  await view.submit();
  assert.match(view.error(), /choose a market and location/);
  assert.equal(view.sent.length, 0);
  assert.equal(view.dialog.open, true);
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
      if (kind === "account") view.actions.addAccountForm();
      else await openMarketDeal(view);
      view.fill(kind === "account" ? accountFields : marketFields);
      await view.submit();
      assert.equal(view.dialog.open, true);
      assert.ok(view.error());
      assert.deepEqual(view.toasts, []);
    }
  }
});

test("lost creation replies retain the exact request and key across reopen", async () => {
  for (const kind of ["account", "market"]) {
    const view = harness((_, args, count) => {
      if (count === 1) throw Error("lost reply");
      return {
        ok: true,
        account_client_id: args.account_client_id || "demo-created",
        deal_id: "demo-deal",
        owner: args.owner,
      };
    });
    if (kind === "account") view.actions.addAccountForm();
    else await openMarketDeal(view);
    view.fill(kind === "account" ? accountFields : marketFields);
    await view.submit();
    assert.equal(view.dialog.open, true);
    assert.deepEqual(view.toasts, []);
    if (kind === "account") view.actions.addAccountForm();
    else await openMarketDeal(view);
    assert.equal(
      required(view.document.querySelector<HTMLInputElement>('[name="name"]')).value,
      kind === "account" ? accountFields.name : marketFields.name,
    );
    await view.submit();
    assert.equal(view.error(), "");
    assert.deepEqual(view.sent[1], view.sent[0]);
    assert.equal(view.toasts.length, 1);
  }
});

test("a market agent is chosen from found people and saved against the board version", async () => {
  const view = harness(() => ({ ok: true, deal_id: "demo-deal" }));
  const agents: Args[] = [];
  Object.assign(view.state.client, {
    setMarketAgent: async (args: Args) => {
      agents.push(args);
      return { ok: true, deal_id: "demo-deal" };
    },
  });
  view.actions.marketAgentForm("demo-deal");
  await view.submit();
  assert.match(view.error(), /Choose an existing person/);
  assert.equal(agents.length, 0);
  view.fill({ agentSearch: "" });
  required(view.document.querySelector<HTMLInputElement>("#agentSearch")).value = "Demo";
  required(view.document.querySelector<HTMLButtonElement>("#agentFind")).click();
  await settled();
  view.fill({ agent_party_id: "demo-party" });
  await view.submit();
  assert.deepEqual(withoutKey(required(agents[0])), {
    deal: "demo-deal",
    agent_party_id: "demo-party",
    seen_change_id: 4,
  });
  assert.deepEqual(view.toasts, ["Market agent confirmed on Demo deal"]);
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

for (const kind of ["account", "market", "separate company"]) {
  test(`${kind} retains an unresolved creation through offline checks and reconnect`, async () => {
    let online = true;
    let lost = false;
    const view = harness(
      (_, args) => {
        if (kind === "separate company" && !args.force_new)
          return { needs_confirm: true, candidates: [{ id: "demo-existing", name: "Demo Existing" }] };
        if (!lost) {
          lost = true;
          throw Error("lost reply");
        }
        return {
          ok: true,
          account_client_id: args.account_client_id || "demo-created",
          deal_id: "demo-deal",
          owner: args.owner,
        };
      },
      { online: () => online },
    );
    const reopen = () => (kind === "market" ? openMarketDeal(view) : view.actions.addAccountForm());
    await reopen();
    view.fill(kind === "market" ? marketFields : accountFields);
    await view.submit();
    if (kind === "separate company") {
      confirmSeparate(view);
      await view.submit();
    }
    const original = view.sent.at(-1);
    online = false;
    await reopen();
    await view.submit();
    assert.equal(Object.keys(view.state.nationalCreations).length, 1);
    assert.equal(
      required(view.document.querySelector<HTMLElement>("#dialogSubmit")).textContent,
      "Check creation outcome",
    );
    assert.equal(required(view.document.querySelector<HTMLFieldSetElement>("#nationalCreationFields")).disabled, true);
    assert.deepEqual(view.toasts, []);
    online = true;
    await reopen();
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

test("a refused reopened separate-company replay allows deliberate reconfirmation", async () => {
  const view = harness((name, args, count) => {
    if (count === 2) throw Error("lost reply");
    if (count === 3) return { ok: false, error: "invalid_request" };
    return nameExists(name, args, count);
  });
  view.actions.addAccountForm();
  view.fill(accountFields);
  await view.submit();
  confirmSeparate(view);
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

function required<T>(value: T): NonNullable<T> {
  if (value == null) throw new Error("Expected fixture value");
  return value;
}
