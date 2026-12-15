import assert from "node:assert/strict";
import test from "node:test";

type McpResponse = { ok: boolean; status?: number; json?(): Promise<unknown>; text?(): Promise<string> };
type McpInit = { body: string; headers: Record<string, string>; credentials: string; signal: AbortSignal };
type McpFetch = (path: string, init: McpInit) => Promise<McpResponse>;
type LiveMcp = {
  getChanges(cursor: string): Promise<unknown>;
  createDocConversation(args: { title: string; idempotency_key: string }): Promise<unknown>;
  patchDealField(args: {
    deal: string;
    field: string;
    value: string;
    idempotency_key: string;
  }): Promise<{ status: string }>;
  find(args: { query: string }, options: { signal: AbortSignal }): Promise<unknown>;
  findAndCatchUp(args: { query: string; limit: number }, options: { signal: AbortSignal }): Promise<unknown>;
  getBoard(options: { workspace: string; signal: AbortSignal }): Promise<unknown>;
  readDealFilingOptions(options: { signal: AbortSignal }): Promise<unknown>;
  setNextStep(args: { deal: string; text: string; base_version: number; idempotency_key: string }): Promise<unknown>;
};
type LeadsClientModule = {
  createLeadBoardClient: (options: { docContext: false; fetchImpl: McpFetch }) => {
    claimLead(lead: { id: string; base_version: number }, key: string): Promise<unknown>;
  };
};
function isLeadsClientModule(value: unknown): value is LeadsClientModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createLeadBoardClient" in value &&
    typeof value.createLeadBoardClient === "function"
  );
}
const leadsClientModule: unknown = await import(import.meta.resolve("../js/leads-client.js"));
if (!isLeadsClientModule(leadsClientModule)) throw new Error("Missing expected exports from ../js/leads-client.js");
const { createLeadBoardClient } = leadsClientModule;

type LiveClientModule = {
  createLiveClient: (options: { docContext: false; fetchImpl: McpFetch }) => LiveMcp;
};
function isLiveClientModule(value: unknown): value is LiveClientModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createLiveClient" in value &&
    typeof value.createLiveClient === "function"
  );
}
const liveClientModule: unknown = await import(import.meta.resolve("../js/live-client.js"));
if (!isLiveClientModule(liveClientModule)) throw new Error("Missing expected exports from ../js/live-client.js");
const { createLiveClient } = liveClientModule;

type McpRequestsModule = {
  createMcpRequests: (options: {
    fetchImpl: McpFetch;
    clock?: { setTimeout(callback: () => void): number; clearTimeout(): void };
  }) => (
    verb: string,
    args?: object,
    options?: { timeoutMs: number },
  ) => Promise<{ kind: string; reason?: string; cause?: { code: string } }>;
};
function isMcpRequestsModule(value: unknown): value is McpRequestsModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createMcpRequests" in value &&
    typeof value.createMcpRequests === "function"
  );
}
const mcpRequestsModule: unknown = await import(import.meta.resolve("../js/mcp-requests.mjs"));
if (!isMcpRequestsModule(mcpRequestsModule)) throw new Error("Missing expected exports from ../js/mcp-requests.mjs");
const { createMcpRequests } = mcpRequestsModule;

test("MCP reports unreadable HTTP diagnostics by status and keeps plain text errors usable", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const request = createMcpRequests({
    fetchImpl: async () => ({
      ok: false,
      status: 502,
      text: async () => {
        throw new TypeError("synthetic diagnostic details");
      },
    }),
  });
  assert.deepEqual(await request("synthetic-read"), {
    kind: "unconfirmed",
    reason: "http",
    status: 502,
    body: "",
    payload: undefined,
  });
  const plain = createMcpRequests({ fetchImpl: async () => new Response("Synthetic outage", { status: 502 }) });
  assert.deepEqual(await plain("synthetic-read"), {
    kind: "unconfirmed",
    reason: "http",
    status: 502,
    body: "Synthetic outage",
    payload: undefined,
  });
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments),
    [["Could not read the MCP error response", { status: 502 }]],
  );
});

test("Live change polling keeps its bounded GET interface and normalized events", async () => {
  const sent: { path: string; init: McpInit }[] = [];
  const client = createLiveClient({
    docContext: false,
    fetchImpl: async (path, init) => {
      sent.push({ path, init });
      return {
        ok: true,
        json: async () => ({
          cursor: "next",
          events: [{ field: "phase", old_value: { phase: "due_diligence" }, new_value: { phase: "closed" } }],
        }),
      };
    },
  });
  const result = await client.getChanges("synthetic-cursor");
  assert.equal(required(sent[0]).path, "/pipeline/changes?cursor=synthetic-cursor");
  assert.equal(required(sent[0]).init.credentials, "same-origin");
  assert.ok(required(sent[0]).init.signal instanceof AbortSignal);
  assert.deepEqual(result, {
    cursor: "next",
    events: [{ field: "phase", old_value: "Diligence", new_value: "Closed" }],
  });
});

test("MCP requests return decoded outcomes and retain exact request arguments", async () => {
  const sent: { path: string; init: McpInit }[] = [];
  const request = createMcpRequests({
    fetchImpl: async (path, init) => {
      sent.push({ path, init });
      return {
        ok: true,
        json: async () => ({
          result: { content: [{ type: "text", text: '{"ok":true,"event_id":"synthetic-event"}' }] },
        }),
      };
    },
  });
  const args = { idempotency_key: "same-key", expected_actor: "example-partner" };
  assert.deepEqual(await request("synthetic-command", args), {
    kind: "payload",
    payload: { ok: true, event_id: "synthetic-event" },
    isError: false,
  });
  assert.equal(required(sent[0]).path, "/mcp");
  assert.equal(required(sent[0]).init.credentials, "same-origin");
  assert.deepEqual(JSON.parse(required(sent[0]).init.body), {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "synthetic-command", arguments: args },
  });
});

test("a missing MCP result is an unknown mutation outcome through both domain clients", async () => {
  const fetchImpl = async () => ({ ok: true, json: async () => ({ jsonrpc: "2.0", id: 1 }) });
  const live = createLiveClient({ fetchImpl, docContext: false });
  const leads = createLeadBoardClient({ fetchImpl, docContext: false });
  await assert.rejects(live.createDocConversation({ title: "Synthetic chat", idempotency_key: "same-key" }), {
    code: "unknown_outcome",
  });
  await assert.rejects(leads.claimLead({ id: "synthetic-lead", base_version: 1 }, "same-key"), {
    code: "unknown_outcome",
  });
});

test("authorization is decided from headers without touching a stalled body", async () => {
  for (const status of [401, 403]) {
    const request = createMcpRequests({
      fetchImpl: async () => ({
        ok: false,
        status,
        json() {
          assert.fail("authorization body read");
        },
      }),
    });
    assert.deepEqual(await request("synthetic-command"), { kind: "authorization", status });
  }
});

test("malformed and failed MCP replies carry uncertainty facts, never business refusals", async () => {
  const cases: [McpResponse, string][] = [
    [
      {
        ok: true,
        json: async () => {
          throw Error("broken JSON");
        },
      },
      "envelope",
    ],
    [{ ok: true, json: async () => ({ result: { content: [null] } }) }, "content"],
    [{ ok: true, json: async () => ({ result: { content: { find: 1 } } }) }, "content"],
    [{ ok: true, json: async () => ({ result: { content: [] } }) }, "missing"],
    [{ ok: true, json: async () => ({ result: { content: [{ type: "text", text: "broken" }] } }) }, "payload"],
    [{ ok: true, json: async () => ({ error: { message: "synthetic fault" } }) }, "rpc"],
    [{ ok: false, status: 503, text: async () => "synthetic gateway failure" }, "http"],
  ];
  for (const [response, reason] of cases) {
    const request = createMcpRequests({ fetchImpl: async () => response });
    const outcome = await request("synthetic-command");
    assert.equal(outcome.kind, "unconfirmed");
    assert.equal(outcome.reason, reason);
  }
});

test("MCP deadlines bound decoding and abort transport even when it ignores cancellation", async () => {
  for (const phase of ["request", "body"]) {
    let expire: (() => void) | undefined, signal: AbortSignal | undefined;
    const request = createMcpRequests({
      clock: {
        setTimeout(fn) {
          expire = fn;
          return 1;
        },
        clearTimeout() {},
      },
      fetchImpl: async (_, init) => {
        signal = init.signal;
        if (phase === "request") return new Promise(() => {});
        return { ok: true, json: () => new Promise(() => {}) };
      },
    });
    const pending = request("synthetic-command", {}, { timeoutMs: 10 });
    await Promise.resolve();
    required(expire)();
    const outcome = await pending;
    assert.equal(outcome.reason, "deadline");
    assert.equal(required(outcome.cause).code, "read_timeout");
    assert.equal(required(signal).aborted, true);
  }
});

test("domain clients preserve distinct command knowledge for the same confirmed payload", async () => {
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({
      result: { content: [{ type: "text", text: '{"ok":false,"conflict":{"id":"synthetic-conflict"}}' }] },
    }),
  });
  const live = createLiveClient({ fetchImpl, docContext: false });
  const leads = createLeadBoardClient({ fetchImpl, docContext: false });
  assert.equal(
    (await live.patchDealField({ deal: "synthetic-deal", field: "owner", value: "joe", idempotency_key: "same-key" }))
      .status,
    "conflict",
  );
  await assert.rejects(leads.claimLead({ id: "synthetic-lead", base_version: 1 }, "same-key"), { code: "tool_error" });
});

test("Live retains its first-item content contract while Leads requires typed text content", async () => {
  const fetchImpl = async () => ({ ok: true, json: async () => ({ result: { content: [{ text: '{"ok":true}' }] } }) });
  assert.deepEqual(
    await createLiveClient({ fetchImpl, docContext: false }).createDocConversation({
      title: "Synthetic chat",
      idempotency_key: "same-key",
    }),
    { ok: true },
  );
  await assert.rejects(
    createLeadBoardClient({ fetchImpl, docContext: false }).claimLead(
      { id: "synthetic-lead", base_version: 1 },
      "same-key",
    ),
    { code: "unknown_outcome" },
  );
});

test("Live read methods carry the caller signal to transport and leave MCP arguments unchanged", async () => {
  const calls: [string, (client: LiveMcp) => (signal: AbortSignal) => Promise<unknown>, object][] = [
    ["find", (client) => (signal) => client.find({ query: "synthetic" }, { signal }), { query: "synthetic" }],
    [
      "find-and-catch-up",
      (client) => (signal) => client.findAndCatchUp({ query: "synthetic", limit: 3 }, { signal }),
      { query: "synthetic", limit: 3 },
    ],
    ["deal-room-board", (client) => (signal) => client.getBoard({ workspace: "all", signal }), { workspace: "all" }],
    ["read-deal-filing-options", (client) => (signal) => client.readDealFilingOptions({ signal }), {}],
  ];
  for (const [verb, call, args] of calls) {
    let sent: McpInit | undefined;
    const client = createLiveClient({
      docContext: false,
      fetchImpl: async (_path, init) => {
        sent = init;
        return new Promise(() => {}); // a held read that only the caller can end
      },
    });
    const caller = new AbortController();
    const pending = call(client)(caller.signal);
    await new Promise((resolve) => setImmediate(resolve));
    const params = rpcParams(required(sent).body);
    assert.equal(params.name, verb);
    assert.deepEqual(params.arguments, args, `${verb} sends only its MCP arguments`);
    assert.equal(required(sent).signal.aborted, false);
    caller.abort();
    assert.equal(required(sent).signal.aborted, true, `${verb} aborts its transport with the caller`);
    await assert.rejects(pending, (error: unknown) => field(error, "code") === "read_timeout");
  }
});

test("S2 MCP writes transmit the verified session token with the retained operation", async () => {
  let binding = "synthetic-session-a",
    lost = true;
  const sent: { args: object; csrf: string | undefined }[] = [];
  const client = createLiveClient({
    docContext: false,
    fetchImpl: async (path, init) => {
      if (path === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: binding });
      sent.push({ args: rpcParams(init.body).arguments, csrf: init.headers["x-carr-csrf"] });
      if (lost) {
        lost = false;
        throw new Error("timeout after commit");
      }
      return Response.json({
        result: { content: [{ type: "text", text: JSON.stringify({ ok: true, replayed: true }) }] },
      });
    },
  });
  const args = { deal: "demo", text: "Original step", base_version: 1, idempotency_key: "original-operation" };
  await assert.rejects(client.setNextStep(args));
  assert.equal(required(sent[0]).csrf, "synthetic-session-a");
  binding = "synthetic-session-b";
  await assert.rejects(client.setNextStep(args), /session/i);
  assert.equal(sent.length, 1);
  binding = "synthetic-session-a";
  await client.setNextStep(args);
  assert.deepEqual(sent[1], sent[0]);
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

function required<T>(value: T): NonNullable<T> {
  if (value == null) throw new Error("Expected fixture value");
  return value;
}
