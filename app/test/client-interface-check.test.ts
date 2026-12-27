import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import seedFixture from "../data/board-seed.json" with { type: "json" };

type ProspectEngagementModule = {
  confirmedEngagementRefusal: (error: unknown) => boolean;
  engagementWriterFor: (
    client: Client,
  ) => ((args: Args) => Promise<{ ok: boolean }>) & { get: (id: string, actor: string) => unknown };
};
const prospectEngagementModule: unknown = await import(import.meta.resolve("../src/ui/js/prospect-engagement.ts"));
// The legacy prospect-engagement.mjs module has no types for these exports.
const { confirmedEngagementRefusal, engagementWriterFor } = prospectEngagementModule as ProspectEngagementModule;

type LiveClientModule = {
  createLiveClient: (options: {
    fetchImpl: MockFetch;
    selfActor?: string;
    readTimeoutMs?: number;
    docContext?: boolean;
  }) => Client;
};
const liveClientModule: unknown = await import(import.meta.resolve("../src/ui/js/live-client.ts"));
// The check types only the exports it exercises.
const { createLiveClient } = liveClientModule as LiveClientModule;

type FixtureClientModule = {
  createFixtureClient: (options: { seedUrl: string; docContext?: boolean }) => Promise<Client>;
};
const fixtureClientModule: unknown = await import(import.meta.resolve("../src/ui/js/fixture-client.ts"));
// Dynamically imported fixture-client.ts is typed via the test fixture interface below.
const { createFixtureClient } = fixtureClientModule as FixtureClientModule;
type Args = Record<string, unknown>;
type TransportInit = {
  body: string;
  credentials: string;
  signal: AbortSignal;
  method: string;
  headers: Record<string, string>;
};
type TestResponse = Pick<Response, "ok"> & Partial<Pick<Response, "status" | "json" | "text">>;
type MockFetch = (path: string, init: TransportInit) => Promise<TestResponse>;
type Deal = {
  id: string;
  name: string;
  vendors: unknown;
  phase_started_on: unknown;
  client_version: number;
  prospect_engagement_status: string;
};
type Client = {
  [method: string]: unknown;
  mode: string;
  getBoard: () => Promise<{ deals: Deal[]; closed_deals: Deal[]; lost_deals: Deal[] }>;
  getDeal: (id: string) => Promise<{ deal: Deal; record_links: unknown; thread: unknown; history: unknown }>;
  setProspectEngagementStatus: (args: Args) => Promise<{ ok: boolean; client_version: number }>;
  morningBrief: (options?: { signal?: AbortSignal; fresh?: boolean }) => Promise<unknown>;
  readDocConversation: Read;
  listDocConversations: Read;
  find: Read;
  findAndCatchUp: Read;
  createDeal: (args: Args) => Promise<unknown>;
  saveDealCommission(id: string, body: Args): Promise<unknown>;
  savePartnerRecordOnce: (path: string, resultKey: string, args: Args) => Promise<unknown>;
};
type Read = (args: Args, options?: { signal?: AbortSignal }) => Promise<unknown>;
type RpcParams = { name: string; arguments: Args };
function rpcParams(body: string): RpcParams {
  const parsed: unknown = JSON.parse(body);
  if (
    !isRecord(parsed) ||
    !isRecord(parsed.params) ||
    typeof parsed.params.name !== "string" ||
    !isRecord(parsed.params.arguments)
  ) {
    throw new Error("Expected an RPC request");
  }
  return { name: parsed.params.name, arguments: parsed.params.arguments };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const requiredMethods = [
  "listPracticeOrigination",
  "setProspectEngagementStatus",
  "getInvoiceTracker",
  "markInvoicePaid",
  "getBoard",
  "getDeal",
  "getChanges",
  "patchDealField",
  "resolveConflict",
  "addDealNote",
  "setNextStep",
  "addCriticalDate",
  "createDeal",
  "updatesCount",
  "readDocConversation",
  "listDocConversations",
  "createDocConversation",
  "renameDocConversation",
  "shareDocConversation",
];

test("live board, archived rows and detail preserve explicit vendor cards", async () => {
  const vendors = [
    {
      party_id: "demo-vendor",
      role: "attorney",
      company: { id: "demo-company", name: "Demo Legal" },
      contact: { id: "demo-contact", name: "Demo Contact", email: null, phone: null },
      note: null,
      updated_at: "2026-10-01T12:00:00Z",
    },
  ];
  const row = { id: "demo-deal", name: "Demo Deal", phase: "legal", vendors };
  const client = createLiveClient({
    fetchImpl: async (_path, init) => {
      const verb = rpcParams(init.body).name;
      const payload =
        verb === "deal-room-board"
          ? { deals: [row], closed_deals: [row], lost_deals: [row] }
          : { ...row, deal_id: row.id };
      return new Response(JSON.stringify({ result: { content: [{ text: JSON.stringify(payload) }] } }));
    },
  });
  const board = await client.getBoard();
  for (const key of ["deals", "closed_deals", "lost_deals"] as const)
    assert.deepEqual(required(board[key][0]).vendors, vendors);
  assert.deepEqual((await client.getDeal(row.id)).deal.vendors, vendors);
});

test("live detail keeps where each named record in its notes opens", async () => {
  const record_links = [{ text: "Demo Dental", url: "/relationships?node=party:demo-party" }];
  const client = createLiveClient({
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          result: {
            content: [
              {
                text: JSON.stringify({ deal_id: "demo-deal", name: "Demo Deal", phase: "legal", record_links }),
              },
            ],
          },
        }),
      ),
  });
  assert.deepEqual((await client.getDeal("demo-deal")).record_links, record_links);
});

test("synthetic and live adapters satisfy the same DealRoomClient interface", async () => {
  const fixtureText = await readFile(new URL("../data/board-seed.json", import.meta.url), "utf8");
  const fixture = await createFixtureClient({
    seedUrl: `data:application/json;base64,${Buffer.from(fixtureText).toString("base64")}`,
  });
  const live = createLiveClient({
    fetchImpl: async () =>
      new Response(JSON.stringify({ result: { content: [{ text: JSON.stringify({ actor: "joe", deals: [] }) }] } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  });
  for (const adapter of [fixture, live])
    for (const method of requiredMethods) assert.equal(typeof adapter[method], "function", `${adapter.mode}.${method}`);
  assert.equal(fixture.mode, "fixture");
  assert.equal(live.mode, "live");
  assert.ok((await fixture.getBoard()).deals.every((deal) => deal.name.startsWith("Demo ")));
  assert.deepEqual((await live.getBoard()).deals, []);
});

test("the live adapter uses the pinned MCP seam rather than a database", async () => {
  const calls: { path: string; init: TransportInit }[] = [];
  const live = createLiveClient({
    fetchImpl: async (path, init) => {
      calls.push({ path, init });
      return new Response(
        JSON.stringify({ result: { content: [{ text: JSON.stringify({ actor: "joe", deals: [] }) }] } }),
        { status: 200 },
      );
    },
  });
  await live.getBoard();
  assert.equal(required(calls[0]).path, "/mcp");
  assert.equal(rpcParams(required(calls[0]).init.body).name, "deal-room-board");
  assert.equal(required(calls[0]).init.credentials, "same-origin");
});

for (const method of ["readDocConversation", "find"] as const)
  test(`${method} bounds the response body and aborts on expiry`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let signal: AbortSignal | undefined;
    const live = createLiveClient({
      fetchImpl: async (_path, init) => {
        signal = init.signal;
        return { ok: true, json: () => new Promise(() => {}) };
      },
    });
    const read = live[method]({});
    const rejected = assert.rejects(read, (error) => isRecord(error) && error.code === "read_timeout");
    await Promise.resolve();
    t.mock.timers.tick(10001);
    await rejected;
    assert.equal(required(signal).aborted, true);
  });

for (const method of ["readDocConversation", "listDocConversations", "find", "findAndCatchUp"] as const)
  test(`${method} uses the shared read deadline and caller cancellation`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let signal: AbortSignal | undefined;
    const live = createLiveClient({
      readTimeoutMs: 25,
      fetchImpl: async (_path, init) => {
        signal = init.signal;
        return new Promise(() => {});
      },
    });
    const controller = new AbortController();
    const pending = live[method]({}, { signal: controller.signal });
    const rejected = assert.rejects(pending, (error) => isRecord(error) && error.code === "read_timeout");
    controller.abort();
    assert.equal(required(signal).aborted, true, "caller cancellation reaches the transport");
    await rejected;
    const expired = assert.rejects(live[method]({}), (error) => isRecord(error) && error.code === "read_timeout");
    t.mock.timers.tick(26);
    await expired;
    assert.equal(required(signal).aborted, true, "configured deadline cancels the transport");
  });

test("confirmed authentication denial survives a stalled error body", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const live = createLiveClient({
    fetchImpl: async () => ({ ok: false, status: 401, text: () => new Promise(() => {}) }),
  });
  const read = live.readDocConversation({});
  const rejected = assert.rejects(read, (error) => isRecord(error) && error.status === 401);
  await Promise.resolve();
  t.mock.timers.tick(10001);
  await rejected;
});

test("the synthetic board and detail carry the authoritative phase-date projection", async () => {
  const text = await readFile(new URL("../data/board-seed.json", import.meta.url), "utf8");
  const fixture = await createFixtureClient({
    seedUrl: `data:application/json;base64,${Buffer.from(text).toString("base64")}`,
  });
  const board = await fixture.getBoard();
  assert.deepEqual(required(board.deals.find((d) => d.id === "d14")).phase_started_on, { legal: "2026-01-10" });
  assert.deepEqual((await fixture.getDeal("d14")).deal.phase_started_on, { legal: "2026-01-10" });
  assert.deepEqual((await fixture.getDeal("d05")).deal.phase_started_on, {});
});

test("prospect engagement writes require acknowledged success and retain uncertain outcomes", async () => {
  for (const payload of [{ ok: true }, {}]) {
    const calls: unknown[] = [];
    const live = createLiveClient({
      fetchImpl: async (_path, init) => {
        calls.push(rpcParams(init.body));
        return new Response(JSON.stringify({ result: { content: [{ text: JSON.stringify(payload) }] } }), {
          status: 200,
        });
      },
    });
    const args = {
      client_id: "synthetic-client",
      base_version: 7,
      status: "inactive",
      reason: "Synthetic deferral",
      idempotency_key: "synthetic-key",
    };
    if (payload.ok) await live.setProspectEngagementStatus(args);
    else await assert.rejects(live.setProspectEngagementStatus(args), { code: "unknown_outcome" });
    assert.deepEqual(calls, [{ name: "set-prospect-engagement-status", arguments: args }]);
  }
});

for (const failure of ["network", "json", "http", "rpc", "tool"])
  test(`prospect engagement classifies ${failure} as uncertain and permits same-key replay`, async () => {
    const calls: unknown[] = [];
    const client = createLiveClient({
      docContext: false,
      fetchImpl: async (_path, init) => {
        calls.push(rpcParams(init.body).arguments);
        if (calls.length > 1) return new Response(JSON.stringify({ result: { content: [{ text: '{"ok":true}' }] } }));
        if (failure === "network") throw new TypeError("Synthetic network failure");
        if (failure === "json") return new Response("invalid JSON");
        if (failure === "http") return new Response("Unavailable", { status: 503 });
        if (failure === "rpc") return new Response(JSON.stringify({ error: { message: "Synthetic uncertain error" } }));
        return new Response(
          JSON.stringify({ result: { isError: true, content: [{ text: '{"error":"internal_error"}' }] } }),
        );
      },
    });
    const args = {
      client_id: "synthetic-client",
      base_version: 7,
      status: "inactive",
      reason: "Synthetic deferral",
      idempotency_key: "same-key",
    };
    await assert.rejects(client.setProspectEngagementStatus(args), { code: "unknown_outcome" });
    await client.setProspectEngagementStatus(args);
    assert.deepEqual(calls, [args, args]);
  });

test("fixture deal commission persists and rejects a stale edit", async () => {
  const client = await createFixtureClient({
    seedUrl: `data:application/json,${encodeURIComponent(JSON.stringify(seedFixture))}`,
  });
  const draft = { gross: "400", expected: null, closing_share: null, agent_share: null, base_version: null };
  assert.partialDeepStrictEqual(await client.saveDealCommission("d05", draft), { ok: true });
  assert.partialDeepStrictEqual(await client.saveDealCommission("d05", { ...draft, gross: "100" }), {
    ok: false,
    problem: { error: "version_conflict" },
  });
  assert.partialDeepStrictEqual(await client.getDeal("d05"), { commission: { ...draft, base_version: 1 } });
});

test("fixture engagement preserves deal history, shares client state and replays the same key", async () => {
  const seed = structuredClone(seedFixture);
  for (const deal of seed.deals.filter((d) => ["d14", "d20"].includes(d.id)))
    Object.assign(deal, { client_id: "demo-client", client_status: "prospect", client_version: 7, invoiced_on: null });
  const client = await createFixtureClient({
    seedUrl: `data:application/json;base64,${Buffer.from(JSON.stringify(seed)).toString("base64")}`,
    docContext: false,
  });
  const before = await client.getDeal("d14");
  const args = {
    client_id: "demo-client",
    base_version: 7,
    status: "inactive",
    reason: "Synthetic deferral",
    expected_actor: "joe",
    idempotency_key: "synthetic-fixture-inactive",
  };
  const result = await client.setProspectEngagementStatus(args);
  assert.deepEqual(await client.setProspectEngagementStatus(args), result);
  assert.equal(
    (await client.getBoard()).deals.some((d) => ["d14", "d20"].includes(d.id)),
    false,
  );
  const hidden = await client.getDeal("d14");
  assert.equal(hidden.deal.prospect_engagement_status, "inactive");
  assert.deepEqual(hidden.thread, before.thread);
  assert.deepEqual(hidden.history, before.history);
  await assert.rejects(
    client.setProspectEngagementStatus({ ...args, status: "active", idempotency_key: "synthetic-stale" }),
  );
  await client.setProspectEngagementStatus({
    ...args,
    status: "active",
    base_version: result.client_version,
    idempotency_key: "synthetic-fixture-active",
  });
  const restored = (await client.getBoard()).deals.filter((d) => ["d14", "d20"].includes(d.id));
  assert.equal(restored.length, 2);
  assert.ok(restored.every((d) => d.client_version === 9 && d.prospect_engagement_status === "active"));
});

test("fixture stale-version refusal clears pending engagement and corrected resubmit gets a new key", async () => {
  const seed = structuredClone(seedFixture);
  Object.assign(required(seed.deals.find((deal) => deal.id === "d14")), {
    client_id: "synthetic-prospect",
    client_status: "prospect",
    client_version: 7,
  });
  const client = await createFixtureClient({
    seedUrl: `data:application/json;base64,${Buffer.from(JSON.stringify(seed)).toString("base64")}`,
    docContext: false,
  });
  const sent: Args[] = [];
  const send = client.setProspectEngagementStatus.bind(client);
  client.setProspectEngagementStatus = (args) => {
    sent.push(args);
    return send(args);
  };
  const write = engagementWriterFor(client);
  const args = {
    client_id: "synthetic-prospect",
    base_version: 6,
    status: "inactive",
    reason: "Synthetic deferral",
    expected_actor: "joe",
  };
  let refusal: unknown;
  await assert.rejects(write(args), (error) => {
    refusal = error;
    return true;
  });
  assert.equal(write.get(args.client_id, "joe"), undefined);
  if (!isRecord(refusal) || !isRecord(refusal.payload)) throw new Error("Expected engagement refusal");
  assert.equal(refusal.payload.error, "version_conflict");
  const result = await write({ ...args, base_version: 7 });
  assert.equal(result.ok, true);
  assert.notEqual(required(sent[1]).idempotency_key, required(sent[0]).idempotency_key);
  assert.equal((await client.getDeal("d14")).deal.client_version, 8);
  assert.equal(write.get(args.client_id, "joe"), undefined);
});

const engagementCases: [string, Args, boolean][] = [
  ["not_a_prospect", { client_id: "missing-prospect" }, true],
  ["invalid_engagement_status", { status: "invalid" }, true],
  ["invalid_engagement_status", { reason: "" }, true],
  ["account_changed", { expected_actor: "dell" }, false],
];
for (const [code, patch, confirmed] of engagementCases) {
  test(`fixture engagement ${code} carries the production refusal shape for ${JSON.stringify(patch)}`, async () => {
    const seed = structuredClone(seedFixture);
    Object.assign(required(seed.deals.find((deal) => deal.id === "d14")), {
      client_id: "synthetic-prospect",
      client_status: "prospect",
      client_version: 7,
    });
    const client = await createFixtureClient({
      seedUrl: `data:application/json;base64,${Buffer.from(JSON.stringify(seed)).toString("base64")}`,
      docContext: false,
    });
    await assert.rejects(
      client.setProspectEngagementStatus({
        client_id: "synthetic-prospect",
        base_version: 7,
        status: "inactive",
        reason: "Synthetic deferral",
        expected_actor: "joe",
        idempotency_key: "synthetic-refusal",
        ...patch,
      }),
      (error) => {
        if (!isRecord(error) || !isRecord(error.payload)) throw new Error("Expected engagement refusal");
        assert.equal(error.payload.error, code);
        assert.equal(confirmedEngagementRefusal(error), confirmed);
        return true;
      },
    );
    assert.equal((await client.getDeal("d14")).deal.client_version, 7);
  });
}

test("concurrent identical page reads share one request and are not cached afterwards", async () => {
  let requests = 0;
  const fetchImpl = async () => {
    requests++;
    await new Promise((resolve) => setTimeout(resolve));
    return new Response(
      JSON.stringify({ result: { content: [{ text: JSON.stringify({ sponsor: "joe", n: requests }) }] } }),
    );
  };
  const [first, second] = [createLiveClient({ fetchImpl }), createLiveClient({ fetchImpl })];
  const [a, b] = await Promise.all([first.morningBrief(), second.morningBrief()]);
  assert.equal(requests, 1);
  assert.deepEqual(a, b);
  assert.notEqual(a, b);
  await first.morningBrief();
  assert.equal(requests, 2);
});

test("a shared page read honours each caller's own cancellation", async () => {
  const fetchImpl = async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return new Response(JSON.stringify({ result: { content: [{ text: '{"ok":true}' }] } }));
  };
  const live = createLiveClient({ fetchImpl }),
    controller = new AbortController();
  const cancelled = live.morningBrief({ signal: controller.signal }),
    kept = live.morningBrief();
  controller.abort();
  await assert.rejects(cancelled);
  assert.deepEqual(await kept, { ok: true });
});

test("shared reads respect each client deadline", async () => {
  const fetchImpl = async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    return new Response(JSON.stringify({ result: { content: [{ text: '{"ok":true}' }] } }));
  };
  const short = createLiveClient({ fetchImpl, readTimeoutMs: 10 });
  const long = createLiveClient({ fetchImpl, readTimeoutMs: 200 });
  const first = short.morningBrief();
  const second = long.morningBrief();
  await assert.rejects(first);
  assert.deepEqual(await second, { ok: true });
});

test("an already cancelled shared read does not start a request", async () => {
  let requests = 0;
  const client = createLiveClient({
    fetchImpl: async () => {
      requests++;
      throw new Error("unexpected request");
    },
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(client.morningBrief({ signal: controller.signal }));
  assert.equal(requests, 0);
});

test("a cancelled read cannot remove its replacement from sharing", async () => {
  let requests = 0;
  let finish: (() => void) | undefined;
  const fetchImpl = async () => {
    requests++;
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return Response.json({ result: { content: [{ text: '{"ok":true}' }] } });
  };
  const client = createLiveClient({ fetchImpl });
  const controller = new AbortController();
  const cancelled = client.morningBrief({ signal: controller.signal });
  controller.abort();
  const replacement = client.morningBrief();
  await assert.rejects(cancelled);
  await new Promise((resolve) => setImmediate(resolve));
  const joined = client.morningBrief();
  assert.equal(requests, 2);
  required(finish)();
  assert.deepEqual(await replacement, { ok: true });
  assert.deepEqual(await joined, { ok: true });
});

test("a fresh morning brief does not join an older pending read", async () => {
  let requests = 0;
  let release: (() => void) | undefined;
  const fetchImpl = async () => {
    const number = ++requests;
    if (number === 1)
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    return Response.json({ result: { content: [{ text: JSON.stringify({ number }) }] } });
  };
  const client = createLiveClient({ fetchImpl });
  const older = client.morningBrief();
  assert.deepEqual(await client.morningBrief({ fresh: true }), { number: 2 });
  required(release)();
  assert.deepEqual(await older, { number: 1 });
});

test("a failed shared read fails every waiter and the next read asks again", async () => {
  let requests = 0,
    fail = true;
  const fetchImpl = async () => {
    requests++;
    await new Promise((resolve) => setTimeout(resolve));
    if (fail) throw new Error("offline");
    return Response.json({ result: { content: [{ text: '{"ok":true}' }] } });
  };
  const [first, second] = [createLiveClient({ fetchImpl }), createLiveClient({ fetchImpl })];
  const reads = await Promise.allSettled([first.morningBrief(), second.morningBrief()]);
  assert.equal(requests, 1);
  assert.deepEqual(
    reads.map((read) => read.status),
    ["rejected", "rejected"],
  );
  fail = false;
  assert.deepEqual(await first.morningBrief(), { ok: true });
  assert.equal(requests, 2);
});

test("shared reads never join across signed-in users", async () => {
  const seen: string[] = [];
  const fetchImpl: MockFetch = async (_path, init) => {
    const verb = rpcParams(init.body).name;
    seen.push(verb);
    await new Promise((resolve) => setTimeout(resolve));
    const body = verb === "deal-room-board" ? { actor: seen.length > 2 ? "dell" : "joe", deals: [] } : { ok: true };
    return Response.json({ result: { content: [{ text: JSON.stringify(body) }] } });
  };
  const joe = createLiveClient({ fetchImpl, selfActor: "joe" }),
    dell = createLiveClient({ fetchImpl, selfActor: "dell" });
  await Promise.all([joe.morningBrief(), dell.morningBrief()]);
  assert.deepEqual(seen, ["morning-brief", "morning-brief"]);

  seen.length = 0;
  const changing = createLiveClient({ fetchImpl });
  await changing.getBoard();
  const pending = changing.morningBrief();
  await changing.getBoard();
  const afterChange = changing.morningBrief();
  await Promise.all([pending, afterChange]);
  assert.equal(
    seen.filter((verb) => verb === "morning-brief").length,
    2,
    "the new user must not receive the previous user's pending read",
  );
});

test("note authors never resolve through the object prototype", async () => {
  const module: unknown = await import(import.meta.resolve("../src/ui/js/client.ts"));
  // The legacy client forwards this label helper from its live adapter.
  const { authorLabel } = module as { authorLabel: (slug: string | null | undefined) => string };
  assert.deepEqual(["joe", "dell", "joe-local", "claude", "constructor", "toString"].map(authorLabel), [
    "Joe",
    "Dell",
    "Joe",
    "Doc (assistant)",
    "Doc (assistant)",
    "Doc (assistant)",
  ]);
});

test("a job author says plainly who wrote it, never a partner, and omits old_system migration labels", async () => {
  const module: unknown = await import(import.meta.resolve("../src/ui/js/client.ts"));
  // The legacy client forwards this label helper from its live adapter.
  const { authorLabel, knownAuthor } = module as {
    authorLabel: (slug: string | null | undefined) => string;
    knownAuthor: (slug: unknown) => string | undefined;
  };
  assert.deepEqual(["agent", "old_system", "mail_capture"].map(authorLabel), ["Written by Doc", "", "Mail filing"]);
  assert.deepEqual(["agent", "old_system", "mail_capture"].map(knownAuthor), ["Written by Doc", "", "Mail filing"]);
  assert.equal(authorLabel(null), "Author not recorded");
});

test("one-time partner record saves send a keyed request and return its receipt", async () => {
  const calls: { path: string; init: TransportInit }[] = [];
  const client = createLiveClient({
    selfActor: "joe",
    fetchImpl: async (path, init) => {
      calls.push({ path, init });
      return Response.json(
        path === "/auth/session" ? { actor: { slug: "joe" }, csrf_token: "test-csrf" } : { party_id: "party-1" },
      );
    },
  });
  const result = await client.savePartnerRecordOnce("/api/engine/deals/demo/parties", "party_id", { role: "buyer" });
  assert.equal(calls.length, 2);
  assert.equal(required(calls[1]).path, "/api/engine/deals/demo/parties");
  assert.equal(required(calls[1]).init.method, "POST");
  assert.equal(required(calls[1]).init.headers["x-carr-csrf"], "test-csrf");
  const body: unknown = JSON.parse(required(calls[1]).init.body);
  if (!isRecord(body) || typeof body.idempotency_key !== "string") throw new Error("Expected a keyed record save");
  assert.match(body.idempotency_key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.deepEqual(body, { role: "buyer", idempotency_key: body.idempotency_key });
  assert.deepEqual(result, { ok: true, data: { party_id: "party-1" }, sent: body });
});

const rpc = (payload: unknown) =>
  new Response(JSON.stringify({ result: { content: [{ text: JSON.stringify(payload) }] } }));

test("a lead conversion retries only the interrupted note with its original key", async () => {
  const calls: RpcParams[] = [];
  const client = createLiveClient({
    selfActor: "joe",
    fetchImpl: async (_path, init) => {
      const request = rpcParams(init.body);
      calls.push(request);
      if (request.name === "new-deal") return rpc({ deal_id: "demo", change_id: 7 });
      assert.equal(request.name, "add-deal-note");
      if (calls.length === 2) throw new Error("Interrupted");
      return rpc({ ok: true });
    },
  });
  const request = {
    name: "Example Additional Office",
    client: "Example Group",
    prospect_id: "00000000-0000-4000-8000-000000000002",
    client_id: "00000000-0000-4000-8000-000000000003",
    seen_prospect_change_id: 9,
    notes: "Discuss timing",
    phase: "pending",
    idempotency_key: "00000000-0000-4000-8000-000000000001",
  };
  await assert.rejects(client.createDeal(request));
  assert.deepEqual(await client.createDeal(request), { status: "ok", deal_id: "demo" });
  assert.equal(required(calls[0]).arguments.seen_prospect_change_id, 9);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[1], calls[2]);
});

function required<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
  return value;
}
