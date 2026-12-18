import assert from "node:assert/strict";
import test from "node:test";
import { detail, workspace } from "./leads-workspace-fixture.ts";

type LeadInit = {
  headers?: HeadersInit;
  body: string;
  method?: string;
  credentials: RequestCredentials;
  cache?: RequestCache;
  signal: AbortSignal;
};
type LeadFetch = (
  path: string,
  init: LeadInit,
) => Promise<{ ok: boolean; status?: number; headers?: Headers; json(): Promise<unknown>; text?(): Promise<string> }>;
type Lead = { id: string; base_version?: number; registry_ref?: string };
type LeadClient = {
  getLeadBoard(options?: { signal: AbortSignal }): Promise<{ leads: Lead[] }>;
  getActor(): Promise<string | null>;
  getWorkspace(): Promise<{ leads: Lead[] }>;
  getLeadDetail(lead: Lead): Promise<unknown>;
  claimLead(lead: Lead, key: string, actor?: string | null): Promise<unknown>;
  linkClient(lead: Lead, clientId: string, key: string, actor: string): Promise<unknown>;
  recordStage(lead: Lead, stage: string, review: object, key: string, actor: string): Promise<unknown>;
  setProspectEngagementStatus(request: object): Promise<unknown>;
};
type WorkerModule = {
  default: { fetch(request: Request, bindings: object): Promise<Response> };
};
function isWorkerModule(value: unknown): value is WorkerModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "default" in value &&
    typeof value.default === "object" &&
    value.default !== null &&
    "fetch" in value.default &&
    typeof value.default.fetch === "function"
  );
}
const workerModule: unknown = await import(import.meta.resolve("../src/worker.ts"));
if (!isWorkerModule(workerModule)) throw new Error("Missing expected exports from ../src/worker.ts");
const { default: worker } = workerModule;

type PrivateSessionModule = {
  createSessionBoundary: (options: { invalidate: () => void; fetchImpl: LeadFetch }) => { fetch: LeadFetch };
};
function isPrivateSessionModule(value: unknown): value is PrivateSessionModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createSessionBoundary" in value &&
    typeof value.createSessionBoundary === "function"
  );
}
const privateSessionModule: unknown = await import(import.meta.resolve("../src/ui/js/private-session.ts"));
if (!isPrivateSessionModule(privateSessionModule))
  throw new Error("Missing expected exports from ../src/ui/js/private-session.ts");
const { createSessionBoundary } = privateSessionModule;

type LeadsClientModule = {
  createLeadBoardClient: (options: { fetchImpl: LeadFetch; docContext?: false; timeoutMs?: number }) => LeadClient;
};
function isLeadsClientModule(value: unknown): value is LeadsClientModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createLeadBoardClient" in value &&
    typeof value.createLeadBoardClient === "function"
  );
}
const leadsClientModule: unknown = await import(import.meta.resolve("../src/ui/js/leads-client.ts"));
if (!isLeadsClientModule(leadsClientModule))
  throw new Error("Missing expected exports from ../src/ui/js/leads-client.ts");
const { createLeadBoardClient } = leadsClientModule;

function jsonResponse(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body, text: async () => JSON.stringify(body) };
}

test("getLeadBoard uses same-origin cookie-authenticated MCP JSON-RPC", async () => {
  const calls: { path: string; init: LeadInit }[] = [];
  const client = createLeadBoardClient({
    fetchImpl: async (path, init) => {
      calls.push({ path, init });
      return jsonResponse({
        jsonrpc: "2.0",
        id: 1,
        result: {
          content: [
            { type: "text", text: JSON.stringify({ generated_at: "2026-08-24T12:00:00Z", stages: [], leads: [] }) },
          ],
        },
      });
    },
  });
  const board = await client.getLeadBoard();
  assert.equal(board.leads.length, 0);
  assert.equal(required(calls[0]).path, "/mcp");
  assert.equal(required(calls[0]).init.credentials, "same-origin");
  assert.deepEqual(JSON.parse(required(calls[0]).init.body), {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "lead-board", arguments: {} },
  });
});

test("getActor reads a fresh authenticated session without loading deals", async () => {
  const calls: { path: string; init: LeadInit }[] = [];
  let slug = "joe";
  const client = createLeadBoardClient({
    fetchImpl: async (path, init) => {
      calls.push({ path, init });
      return Response.json({ actor: { slug } });
    },
  });
  assert.equal(await client.getActor(), "joe");
  slug = "dell";
  assert.equal(await client.getActor(), "dell");
  assert.deepEqual(
    calls.map(({ path }) => path),
    ["/auth/session", "/auth/session"],
  );
  for (const { init } of calls) {
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.cache, "no-store");
    assert.equal(init.body, undefined);
  }
  const missing = createLeadBoardClient({ fetchImpl: async () => Response.json({}) });
  assert.equal(await missing.getActor(), null);
});

test("a Leads claim uses the actor from the engine cookie without asking System Work", async () => {
  const origin = "https://app.doctorcre.com";
  const cookie = "__Host-doctorcre_session=synthetic";
  const session = { actor: { slug: "fixture-partner" }, csrf_token: "synthetic-csrf" };
  const leadId = "00000000-0000-4000-8000-000000000010";
  const key = "00000000-0000-4000-8000-000000000012";
  const browserPaths: string[] = [];
  const carrPaths: string[] = [];
  const saves: unknown[] = [];
  const env = {
    PARTNER_SIGN_IN: "engine",
    ENGINE_ROUTING: {
      get: async (name: string) => (["leads-from-engine", "deals-saves-from-engine"].includes(name) ? "on" : null),
    },
    CARR: {
      fetch: async (request: Request) => {
        carrPaths.push(new URL(request.url).pathname);
        return new Response(null, { status: 503 });
      },
    },
    PARTNER_APP: {
      fetch: async (request: Request) => {
        assert.equal(request.headers.get("cookie"), cookie);
        const path = new URL(request.url).pathname;
        if (path === "/auth/session") return Response.json(session);
        assert.equal(path, `/api/engine/leads/${leadId}/changes`);
        assert.equal(request.headers.get("x-carr-csrf"), session.csrf_token);
        saves.push(await request.json());
        return Response.json({ ok: true, lead_id: leadId });
      },
    },
  };
  const boundary = createSessionBoundary({
    invalidate() {
      assert.fail("The engine session should stay valid");
    },
    fetchImpl(path, init) {
      browserPaths.push(path);
      const headers = new Headers(init.headers);
      headers.set("cookie", cookie);
      if (init.method === "POST") {
        headers.set("origin", origin);
        headers.set("sec-fetch-site", "same-origin");
      }
      return worker.fetch(new Request(origin + path, { ...init, headers }), env);
    },
  });
  const client = createLeadBoardClient({ docContext: false, fetchImpl: boundary.fetch });
  const actor = await client.getActor();
  assert.equal(actor, "fixture-partner");
  assert.deepEqual(await client.claimLead({ id: leadId, registry_ref: "L-1", base_version: 42 }, key, actor), {
    ok: true,
    lead_id: leadId,
  });
  assert.deepEqual(browserPaths, ["/auth/session", "/mcp"]);
  assert.deepEqual(carrPaths, []);
  assert.deepEqual(saves, [
    {
      action: "claim",
      base_version: 42,
      expected_actor: "fixture-partner",
      idempotency_key: key,
    },
  ]);
});

test("typed tool errors preserve code and payload", async () => {
  const client = createLeadBoardClient({
    fetchImpl: async () =>
      jsonResponse({
        jsonrpc: "2.0",
        id: 1,
        result: {
          isError: true,
          content: [
            { type: "text", text: JSON.stringify({ error: "not_authenticated", message: "Sign in required." }) },
          ],
        },
      }),
  });
  await assert.rejects(client.getLeadBoard(), (error: unknown) => {
    assert.equal(field(error, "code"), "not_authenticated");
    assert.equal(field(field(error, "payload"), "message"), "Sign in required.");
    return true;
  });
});

test("uncertain decision result can be retried with the same key and exact payload", async () => {
  const calls: unknown[] = [];
  const client = createLeadBoardClient({
    fetchImpl: async (_path, init) => {
      calls.push(rpcParams(init.body));
      if (calls.length === 1) throw new Error("connection lost");
      return jsonResponse({ result: { content: [{ type: "text", text: '{"ok":true}' }] } });
    },
  });
  const candidate = { id: "synthetic-lead", base_version: 4 };
  await assert.rejects(client.claimLead(candidate, "same-key", "example-partner"), { code: "unknown_outcome" });
  await client.claimLead(candidate, "same-key", "example-partner");
  assert.deepEqual(calls[0], calls[1]);
});

test("mutation requires explicit success and keeps authoritative business refusal distinct", async () => {
  const candidate = { id: "synthetic-lead", base_version: 4 };
  const missingSuccess = createLeadBoardClient({
    fetchImpl: async () => jsonResponse({ result: { content: [{ type: "text", text: "{}" }] } }),
  });
  await assert.rejects(missingSuccess.claimLead(candidate, "same-key", "example-partner"), { code: "unknown_outcome" });
  const refusal = createLeadBoardClient({
    fetchImpl: async () =>
      jsonResponse({ result: { isError: true, content: [{ type: "text", text: '{"error":"version_conflict"}' }] } }),
  });
  await assert.rejects(refusal.claimLead(candidate, "same-key", "example-partner"), { code: "version_conflict" });
});

test("Leads workspace transports exact reviewed stage, undo, claim and link intents without outward effects", async () => {
  const calls: { path: string; body: { params: ReturnType<typeof rpcParams> } }[] = [];
  const client = createLeadBoardClient({
    fetchImpl: async (path, init) => {
      const params = rpcParams(init.body);
      calls.push({ path, body: { params } });
      return jsonResponse({
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                params.name === "lead-board" ? { ...workspace(), detail: detail(workspace().leads[0]) } : { ok: true },
              ),
            },
          ],
        },
      });
    },
  });
  const lead = { id: "30000000-0000-0000-0000-000000000001", registry_ref: "L-1", base_version: 3 };
  await client.getWorkspace();
  await client.getLeadDetail(lead);
  const review = { reason: "Undo automatic stage move", evidence_ids: [], undo_event_id: "synthetic-event" };
  await client.recordStage(lead, "new", review, "same-key", "example-partner");
  await client.claimLead(lead, "claim-key", "example-partner");
  await client.linkClient(lead, "30000000-0000-0000-0000-000000000002", "link-key", "example-partner");
  assert.deepEqual(
    calls.map((c) => c.body.params.name),
    ["lead-board", "lead-board", "update-lead", "claim-lead", "link-lead-client"],
  );
  assert.deepEqual(required(calls[2]).body.params.arguments.stage_review, review);
  assert.equal(required(calls[2]).body.params.arguments.idempotency_key, "same-key");
  assert.equal(required(calls[4]).body.params.arguments.confirmed, true);
  assert.ok(calls.slice(2).every((c) => c.body.params.arguments.expected_actor === "example-partner"));
  assert.ok(calls.every((c) => c.path === "/mcp"));
  for (const { body } of calls.slice(2)) {
    assert.equal(body.params.arguments.lead_id, lead.id);
    assert.equal(body.params.arguments.lead, lead.registry_ref);
  }
});
test("Leads read and mutation deadlines stop indefinite loading and classify mutation as unknown", async () => {
  const c = createLeadBoardClient({ timeoutMs: 15, fetchImpl: () => new Promise(() => {}) });
  await assert.rejects(
    () => c.getWorkspace(),
    (error: unknown) => field(error, "code") === "read_timeout",
  );
  await assert.rejects(
    () => c.claimLead({ id: "synthetic-lead", base_version: 1 }, "same-key"),
    (error: unknown) => field(error, "code") === "unknown_outcome",
  );
});

test("Home cancellation aborts the bounded lead transport and preserves HTTP status", async () => {
  let transportSignal: AbortSignal | undefined;
  const client = createLeadBoardClient({
    fetchImpl: (_path, init) => {
      transportSignal = init.signal;
      return new Promise(() => {});
    },
  });
  const controller = new AbortController();
  const pending = client.getLeadBoard({ signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { code: "read_timeout" });
  assert.equal(required(transportSignal).aborted, true);
  const refused = createLeadBoardClient({
    fetchImpl: async () => jsonResponse({ error: { code: "not_authenticated" } }, false, 401),
  });
  await assert.rejects(
    refused.getLeadBoard(),
    (error: unknown) => field(error, "code") === "not_authenticated" && field(error, "status") === 401,
  );
});

test("blocking 13: shared workspace reads reject invalid consumed projections and recover on valid data", async () => {
  const { workspace, detail } = await import("./leads-workspace-fixture.ts");
  let payload: unknown = workspace();
  const c = createLeadBoardClient({
    fetchImpl: async () => jsonResponse({ result: { content: [{ type: "text", text: JSON.stringify(payload) }] } }),
  });
  for (const invalid of [
    { schema_version: "lead-workspace.v1", leads: [null] },
    { ...workspace(), leads: [{ id: "partial" }] },
  ]) {
    payload = invalid;
    await assert.rejects(c.getWorkspace(), { code: "invalid_projection" });
  }
  const valid = workspace();
  payload = valid;
  assert.equal((await c.getWorkspace()).leads.length, valid.leads.length);
  for (const invalid of [
    { id: required(valid.leads[0]).id },
    { ...detail(required(valid.leads[0])), correspondence: [null] },
  ]) {
    payload = { schema_version: "lead-workspace.v1", detail: invalid };
    await assert.rejects(c.getLeadDetail({ id: required(invalid.id) }), { code: "invalid_projection" });
  }
});

test("blocking 2: HTTP authorization headers reject reads and writes before a stalled body", async () => {
  for (const status of [401, 403]) {
    let bodyReads = 0;
    const client = createLeadBoardClient({
      timeoutMs: 20,
      fetchImpl: async () => ({
        ok: false,
        status,
        json: () => {
          bodyReads++;
          return new Promise(() => {});
        },
      }),
    });
    for (const request of [
      () => client.getActor(),
      () => client.getWorkspace(),
      () => client.getLeadDetail({ id: "synthetic-lead" }),
      () => client.claimLead({ id: "synthetic-lead", base_version: 1 }, "same-key", "example-partner"),
    ]) {
      await assert.rejects(request, { code: status === 401 ? "not_authenticated" : "forbidden", status });
    }
    assert.equal(bodyReads, 0);
  }
});

for (const code of ["version_conflict", "not_a_prospect", "not_authenticated", "forbidden"])
  test(`Leads activation preserves confirmed ${code} refusal`, async () => {
    const client = createLeadBoardClient({
      docContext: false,
      fetchImpl: async () =>
        jsonResponse({
          result: { isError: true, content: [{ type: "text", text: JSON.stringify({ ok: false, error: code }) }] },
        }),
    });
    await assert.rejects(
      client.setProspectEngagementStatus({
        client_id: "synthetic-client",
        base_version: 7,
        status: "active",
        reason: "Synthetic renewed interest",
        expected_actor: "example-partner",
        idempotency_key: "synthetic-key",
      }),
      { code },
    );
  });

test("Leads client owns the pending request when a caller supplies a replacement key", async () => {
  const sent: unknown[] = [];
  const client = createLeadBoardClient({
    docContext: false,
    fetchImpl: async (_path, init) => {
      sent.push(rpcParams(init.body).arguments);
      if (sent.length === 1) throw new TypeError("Synthetic lost reply");
      return jsonResponse({ result: { content: [{ type: "text", text: '{"ok":true}' }] } });
    },
  });
  const args = {
    client_id: "synthetic-client",
    base_version: 7,
    status: "active",
    reason: "Synthetic renewed interest",
    expected_actor: "joe",
    idempotency_key: "original-key",
  };
  await assert.rejects(client.setProspectEngagementStatus(args), { code: "unknown_outcome" });
  await client.setProspectEngagementStatus({ ...args, idempotency_key: "replacement-key", reason: "Changed draft" });
  assert.deepEqual(sent, [args, args]);
});

for (const stalled of ["headers", "body"])
  test(`session identity deadline covers stalled ${stalled}`, async () => {
    const client = createLeadBoardClient({
      timeoutMs: 15,
      fetchImpl: async () =>
        stalled === "headers"
          ? new Promise(() => {})
          : { ok: true, headers: new Headers(), json: () => new Promise(() => {}) },
    });
    await assert.rejects(client.getActor(), { code: "read_timeout" });
  });

test("detail clock rejects malformed correspondence, history and cursor and recovers through production parser", async () => {
  const { validateLeadDetail, validateLeadWorkspace } = await import("../src/ui/js/leads-client.ts");
  const row = required(workspace().leads[0]);
  for (const occurred_at of [
    "2026-02-31T12:00:00Z",
    "2026-03-01T12:00:00",
    "2026-03-01",
    "2026-03-01T24:00:00Z",
    "2026-03-01T12:00:00Z\n",
    null,
    0,
  ]) {
    for (const field of ["correspondence", "stage_history", "cursor"]) {
      const d = detail(row);
      if (field === "cursor")
        d.correspondence_page = { total: 3, has_more: true, next_cursor: { id: "synthetic", occurred_at } };
      else setOccurrence(d[field], occurred_at);
      assert.throws(() => validateLeadDetail(d, row.id), { code: "invalid_projection" }, field + String(occurred_at));
    }
    assert.throws(() => validateLeadWorkspace({ ...workspace(), generated_at: occurred_at }), {
      code: "invalid_projection",
    });
  }
  for (const occurred_at of [
    "2024-02-29T12:00:00.123456Z",
    "2000-02-29T06:00:00-06:00",
    "0099-01-01T00:00:00Z",
    "2026-03-10T12:00:01Z",
  ]) {
    const d = detail(row);
    setOccurrence(d.correspondence, occurred_at);
    setOccurrence(d.stage_history, occurred_at);
    d.correspondence_page = { total: 3, has_more: true, next_cursor: { id: "synthetic", occurred_at } };
    assert.equal(validateLeadDetail(d, row.id), d);
  }
});

test("stage clock leaves the exact reviewed write and retry request frozen", async () => {
  const calls: unknown[] = [];
  const c = createLeadBoardClient({
    docContext: false,
    fetchImpl: async (_path, init) => {
      calls.push(rpcParams(init.body).arguments);
      if (calls.length === 1) throw Error("Synthetic lost reply");
      return jsonResponse({ result: { content: [{ type: "text", text: '{"ok":true}' }] } });
    },
  });
  const row = required(workspace().leads[0]),
    review = { reason: "Human confirmed contact", evidence_ids: [], human_quote: "Human confirmed contact" };
  await assert.rejects(c.recordStage(row, "engaged", review, "frozen-key", "example-partner"), {
    code: "unknown_outcome",
  });
  await c.recordStage(row, "engaged", review, "frozen-key", "example-partner");
  assert.deepEqual(calls[0], {
    lead: field(row, "registry_ref"),
    lead_id: row.id,
    base_version: field(row, "base_version"),
    expected_actor: "example-partner",
    fields: { stage: "engaged" },
    stage_review: review,
    idempotency_key: "frozen-key",
  });
  assert.deepEqual(calls[1], calls[0]);
});

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && key in value ? Reflect.get(value, key) : undefined;
}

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

function setOccurrence(entries: unknown, value: unknown) {
  if (!Array.isArray(entries)) throw new Error("Expected fixture entries");
  const entry: unknown = entries[0];
  if (typeof entry !== "object" || entry === null || !("occurred_at" in entry))
    throw new Error("Expected fixture timestamp");
  entry.occurred_at = value;
}

function required<T>(value: T): NonNullable<T> {
  if (value == null) throw new Error("Expected fixture value");
  return value;
}
