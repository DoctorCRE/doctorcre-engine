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

type LiveClientModule = {
  createLiveClient: (options: {
    selfActor: string;
    docContext: boolean;
    fetchImpl(path: string, init: RequestInit): Promise<Response>;
  }) => Writes;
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
const reconciliation: unknown = JSON.parse(
  readFileSync(new URL("../contracts/app-write-reconciliation.v1.json", import.meta.url), "utf8"),
);
function expectedField(name: string): string {
  if (!isRecord(reconciliation) || !isRecord(reconciliation.replacements))
    throw new Error("Expected producer replacements");
  const replacement = reconciliation.replacements[name];
  if (!isRecord(replacement) || typeof replacement.expected !== "string")
    throw new Error(`Expected replacement for ${name}`);
  return replacement.expected;
}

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
function forms({ version = 1, lost = false } = {}) {
  let options: OpenForm | undefined,
    reads = 0;
  const writes: Record<string, unknown>[] = [],
    nodes = new Map<string, { value: string; disabled: boolean; textContent: string }>();
  const deal = {
    id: "synthetic-deal",
    name: "Demo replacement",
    version: 1,
    next_step: "Prior step",
    next_date: null,
    market_agent: "Prior agent",
    market: "Demo city",
  };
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
    client?: Writes & { getDeal(): Promise<unknown>; getBoard(): Promise<unknown> };
    commands?: Commands;
  } = {
    selfActor: "joe",
    deals: new Map([[deal.id, deal]]),
    accounts: [account],
    nextStepRequests: new Map(),
    nextStepInFlight: new Set(),
    boardSync: { requestRefresh() {} },
  };
  const live = createLiveClient({
    selfActor: "joe",
    docContext: false,
    fetchImpl: async (path, init) => {
      if (path === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-session-a" });
      assert.equal(path, "/mcp");
      assert.equal(new Headers(init.headers).get("x-carr-csrf"), "synthetic-session-a");
      const { name, arguments: request } = callParams(init.body);
      const expected = expectedField(name);
      assert.ok(Object.hasOwn(request, expected), `pinned producer requires ${expected}`);
      assert.equal(request[expected], 1);
      const key = request.idempotency_key;
      if (typeof key !== "string") throw new Error("Expected a command idempotency key");
      assert.match(key, uuid);
      writes.push(structuredClone(request));
      if (lost) {
        lost = false;
        throw new Error("timeout after commit");
      }
      return Response.json({
        result: { content: [{ type: "text", text: JSON.stringify({ ok: true, deal_id: deal.id }) }] },
      });
    },
  });
  const send = (method: Method) => (request: Record<string, unknown>) => live[method](request);
  state.client = {
    getDeal: async () => {
      reads++;
      return { deal: { ...deal, version, market_agent: version === 1 ? "Prior agent" : "Partner agent" } };
    },
    getBoard: async () => {
      reads++;
      return {
        actor: "joe",
        accounts: [{ ...account, base_version: version, account_owner: version === 1 ? "joe" : "dell" }],
      };
    },
    setNextStep: send("setNextStep"),
    setMarketAgent: send("setMarketAgent"),
    setNationalAccountOwner: send("setNationalAccountOwner"),
  };
  const $ = (key: string) => {
    if (!nodes.has(key)) nodes.set(key, { value: "", disabled: false, textContent: "" });
    return nodes.get(key);
  };
  const context = vm.createContext({
    state,
    $,
    esc: (x: unknown) => x,
    openForm: (value: OpenForm) => {
      options = value;
    },
    account: () => state.accounts[0],
    createRetainedCommands,
    structuredClone,
    classifyCommandOutcome,
    commandMessage,
    uuidv4: () => crypto.randomUUID(),
    loadHome: async () => {},
    confirmLocalWrite: () => deal,
    renderBoardOnly() {},
    showToast() {},
  });
  const helperStart = source.indexOf("function reviewedReplacementVersion(");
  const start = helperStart < 0 ? source.indexOf("function nextStepForm(") : helperStart;
  vm.runInContext(
    source.slice(start, source.indexOf("function accountOwnerField(")) +
      "\nObject.assign(globalThis,{nextStepForm,marketAgentForm});",
    context,
  );
  vm.runInContext(
    source.slice(source.indexOf("function accountOwnerForm("), source.indexOf("function showConflict(")) +
      "\nObject.assign(globalThis,{accountOwnerForm});",
    context,
  );
  context.appWrite = (op: string, args: Record<string, unknown>, send: Writes[Method]) => {
    state.commands ??= createRetainedCommands({ scope: () => state.selfActor });
    return state.commands.send(op, args, send);
  };
  return {
    open: (method: string) => {
      const open: unknown = context[method];
      if (typeof open !== "function") throw new Error(`Expected form ${method}`);
      open.call(context, deal.id);
      return required(options);
    },
    writes,
    get reads() {
      return reads;
    },
  };
}
for (const method of ["nextStepForm", "marketAgentForm", "accountOwnerForm"]) {
  const input = () =>
    new Map([
      ["text", "New step"],
      ["next_date", "2026-11-01"],
      ["agent_name", "New agent"],
      ["market", "Demo city"],
      ["owner", "dell"],
    ]);
  test(`S2 ${method} sends the expected version from a fresh read`, async () => {
    const h = forms();
    await h.open(method).onSubmit(input());
    assert.equal(h.writes.length, 1);
    assert.equal(required(h.writes[0]).base_version, 1);
    assert.equal(h.reads, 1);
  });
  test(`S2 ${method} rejects a changed reviewed version before sending`, async () => {
    const h = forms({ version: 2 });
    await assert.rejects(h.open(method).onSubmit(input()), /changed|review/i);
    assert.equal(h.writes.length, 0);
    assert.equal(h.reads, 1);
  });
  test(`S2 ${method} never rereads or rebases an uncertain retry`, async () => {
    const h = forms({ lost: true });
    await assert.rejects(h.open(method).onSubmit(input()));
    const reads = h.reads;
    await h.open(method).onSubmit(input());
    assert.equal(h.reads, reads);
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
