import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import vm from "node:vm";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

type Method = "setNextStep" | "setMarketAgent" | "setNationalAccountOwner";
const methods: Method[] = ["setNextStep", "setMarketAgent", "setNationalAccountOwner"];
type Writes = Record<Method, (request: Record<string, unknown>) => Promise<unknown>>;
type Commands = { send(op: string, args: Record<string, unknown>, send: Writes[Method]): Promise<unknown> };
type OpenForm = { onSubmit(input: Map<string, string>): Promise<unknown> };
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

type FixtureClientModule = {
  createFixtureClient: (options: { seedUrl: string }) => Promise<
    Writes & {
      getBoard(): Promise<{
        deals: { id: string; version: number }[];
        accounts: { account_client_id: string; base_version: number }[];
      }>;
    }
  >;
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
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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
const source = stripTypeScriptTypes(readFileSync(new URL("../src/ui/js/app.ts", import.meta.url), "utf8"));
const formSource = source.slice(
  source.indexOf("function buildNextStepRequest("),
  source.indexOf("async function openDeal("),
);
function forms({ lost = false } = {}) {
  let options: OpenForm | undefined,
    reads = 0;
  const writes: Record<string, unknown>[] = [],
    nodes = new Map<string, { value: string; disabled: boolean; textContent: string; options: unknown[] }>();
  const deal = { id: "synthetic-deal", name: "Demo replacement", seen: 1, market_agent: "Prior agent" };
  const account = {
    account_client_id: "synthetic-account",
    account_name: "Demo account",
    base_version: 1,
    account_owner: "joe",
  };
  const state: {
    selfActor: string;
    deals: Map<string, typeof deal>;
    accounts: (typeof account)[];
    nextStepRequests: Map<string, unknown>;
    nextStepInFlight: Set<string>;
    boardSync: { requestRefresh(): void };
    client?: Writes & { getDeal(): Promise<unknown> };
    commands?: Commands;
  } = {
    selfActor: "joe",
    deals: new Map([[deal.id, deal]]),
    accounts: [account],
    nextStepRequests: new Map(),
    nextStepInFlight: new Set(),
    boardSync: { requestRefresh() {} },
  };
  const send = (method: Method) => async (request: Record<string, unknown>) => {
    writes.push(structuredClone(request));
    if (lost) {
      lost = false;
      throw new Error("timeout after commit");
    }
    return method === "setMarketAgent" ? { ok: true, deal_id: deal.id } : { ok: true };
  };
  state.client = {
    getDeal: async () => {
      reads++;
      return { deal: { ...deal, seen: 5 }, next_actions: [] };
    },
    setNextStep: send("setNextStep"),
    setMarketAgent: send("setMarketAgent"),
    setNationalAccountOwner: send("setNationalAccountOwner"),
  };
  const $ = (key: string) => {
    if (!nodes.has(key)) nodes.set(key, { value: "", disabled: false, textContent: "", options: [] });
    return nodes.get(key);
  };
  const context = vm.createContext({
    state,
    $,
    el: () => ({}),
    actorName: String,
    openForm: (value: OpenForm) => {
      options = value;
    },
    account: () => state.accounts[0],
    structuredClone,
    classifyCommandOutcome,
    commandMessage,
    dealStepVersion,
    partnerDealStep,
    businessDay: () => "2026-10-01",
    uuidv4: () => crypto.randomUUID(),
    loadHome: async () => {},
    renderBoardOnly() {},
    showToast() {},
    appWrite: (op: string, args: Record<string, unknown>, sendWrite: Writes[Method]) => {
      state.commands ??= createRetainedCommands({ scope: () => state.selfActor });
      return state.commands.send(op, args, sendWrite);
    },
  });
  vm.runInContext(`${formSource}\nObject.assign(globalThis,{nextStepForm,marketAgentForm,accountOwnerForm});`, context);
  return {
    open: async (method: string) => {
      const open: unknown = context[method];
      if (typeof open !== "function") throw new Error(`Expected form ${method}`);
      await open.call(context, deal.id);
      return required(options);
    },
    writes,
    get reads() {
      return reads;
    },
  };
}
const input = () =>
  new Map([
    ["text", "New step"],
    ["next_date", "2026-11-01"],
    ["agent_party_id", "synthetic-party"],
    ["owner", "dell"],
  ]);
const expected: Record<string, { request: Record<string, unknown>; reads: number }> = {
  nextStepForm: {
    request: {
      deal: "synthetic-deal",
      text: "New step",
      next_date: "2026-11-01",
      seen_change_id: 5,
      seen_current_step: null,
    },
    reads: 1,
  },
  marketAgentForm: {
    request: { deal: "synthetic-deal", agent_party_id: "synthetic-party", seen_change_id: 1 },
    reads: 0,
  },
  accountOwnerForm: {
    request: { account_client_id: "synthetic-account", owner: "dell", base_version: 1, next_deal_save: true },
    reads: 0,
  },
};
for (const [method, { request, reads }] of Object.entries(expected)) {
  test(`S2 ${method} sends the Engine version it reviewed`, async () => {
    const h = forms();
    await (await h.open(method)).onSubmit(input());
    assert.equal(h.writes.length, 1);
    const { idempotency_key, ...sent } = required(h.writes[0]);
    assert.match(String(idempotency_key), uuid);
    assert.deepEqual(sent, request);
    assert.equal(h.reads, reads);
  });
  test(`S2 ${method} never rereads or rebases an uncertain retry`, async () => {
    const h = forms({ lost: true });
    await assert.rejects((await h.open(method)).onSubmit(input()));
    const readsBefore = h.reads;
    await (await h.open(method)).onSubmit(new Map());
    assert.equal(h.reads, readsBefore);
    assert.deepEqual(h.writes[1], h.writes[0]);
  });
}

test("S2 fixture replacement contracts match producer CAS and receipt replay", async () => {
  const seed = readFileSync(new URL("../data/board-seed.json", import.meta.url), "utf8");
  const client = await createFixtureClient({
    seedUrl: `data:application/json;base64,${Buffer.from(seed).toString("base64")}`,
  });
  for (const method of methods) {
    const board = await client.getBoard(),
      deal = required(board.deals[0]),
      account = required(board.accounts[0]);
    const args =
      method === "setNationalAccountOwner"
        ? { account_client_id: account.account_client_id, owner: "joe", base_version: account.base_version }
        : {
            deal: deal.id,
            base_version: deal.version,
            ...(method === "setNextStep"
              ? { text: "Synthetic new step", next_date: null }
              : { agent_name: "Synthetic agent", source: "Synthetic stated", market: "Demo city" }),
          };
    assert.ok(Number.isSafeInteger(args.base_version));
    const request = { ...args, idempotency_key: `synthetic-${method}` };
    const result = await client[method](request);
    assert.deepEqual(await client[method](request), result);
    await assert.rejects(
      client[method]({ ...args, idempotency_key: `stale-${method}` }),
      (error: unknown) => isRecord(error) && isRecord(error.payload) && error.payload.error === "version_conflict",
    );
  }
});
