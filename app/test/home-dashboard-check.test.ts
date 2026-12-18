import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { relationshipNetworkFixture } from "../src/ui/js/relationship-network-fixture.ts";
import {
  loadFixtureClient,
  loadHomeDashboard,
  loadLiveClient,
  type ReadOptions,
  required,
  type Scope,
} from "./home-check-support.ts";

const { agendaSnapshot, dealHref, dealSnapshot, HIDDEN_HOME_WIDGETS, readHomeDashboard, topNewLeads } =
  await loadHomeDashboard();
const { createFixtureClient } = await loadFixtureClient();
const { createLiveClient } = await loadLiveClient();

const NOW = Date.parse("2026-10-01T15:00:00Z");
const board = {
  schema_version: "home-agenda.v1",
  actor: "joe",
  deals: [
    {
      id: "demo-a",
      name: "Demo A",
      owner: "joe",
      attention: true,
      next_step: "Confirm synthetic step",
      next_date: "2026-09-30",
      phase: "Research",
    },
    {
      id: "demo-b",
      name: "Demo B",
      owner: "dell",
      attention: true,
      next_step: "Confirm synthetic step",
      next_date: "2026-09-30",
      account_client_id: "demo-account",
      phase: "Legal",
    },
    { id: "demo-c", name: "Demo C", owner: "joe", attention: true, operating_state: "parked" },
    { id: "demo-d", name: "Demo D", owner: "joe", attention: true, phase: "Closed" },
  ],
};
test("Home checks relationship freshness when the feed arrives and stamps successful reads", async () => {
  const relationships = relationshipNetworkFixture("2026-10-01T14:00:00.000Z");
  const expiry = Date.parse(relationships.valid_until);
  const response = Promise.withResolvers();
  let now = expiry - 1;
  const client = { getHomeAgenda: async () => board, getRelationshipNetwork: () => response.promise };
  const read = readHomeDashboard(client, { now: () => now });
  now = expiry;
  response.resolve(relationships);
  const expired = await read;
  assert.equal(expired.relationships, null);
  assert.equal(expired.reads.relationships.code, "invalid_payload");
  assert.equal(expired.updatedAt, relationships.valid_until);

  const fresh = await readHomeDashboard(client, { now: () => expiry - 1 });
  assert.equal(fresh.relationships, relationships);
  assert.equal(fresh.updatedAt, new Date(expiry - 1).toISOString());
});
test("Home overdue list matches local board scope; team headline counts retain national accounts", () => {
  const details = new Map(
    board.deals.map((deal) => [
      deal.id,
      {
        critical_dates: [],
        next_actions: [{ id: `old-${deal.id}`, status: "open", owner: deal.owner, due_on: "2026-09-30" }],
      },
    ]),
  );
  const team = dealSnapshot(board, "team", agendaSnapshot(board, details, { today: "2026-10-01" }));
  assert.deepEqual(
    [
      required(team).active,
      required(team).national,
      required(team).inMarket,
      required(required(team).flagged).map((row) => row.id),
    ],
    [2, 1, null, ["demo-a"]],
  );
  const mine = dealSnapshot(board, "mine", agendaSnapshot(board, details, { scope: "mine", today: "2026-10-01" }));
  assert.deepEqual(
    [required(mine).active, required(mine).national, required(required(mine).flagged).map((row) => row.id)],
    [1, 0, ["demo-a"]],
  );
  assert.equal(dealSnapshot({ ...board, actor: null }, "mine"), null);
  assert.equal(dealSnapshot(null), null);
  assert.equal(required(dealSnapshot({ deals: board.deals.map((row) => ({ ...row, in_market: true })) })).inMarket, 2);
  assert.equal(dealHref("demo/a?x=1"), "/deals?deal=demo%2Fa%3Fx%3D1");
});
test("recent arrivals rank eligible leads with finite scores added in seven days, ties deterministic", () => {
  const lead = (id: string, score: number | null, created_at = "2026-10-01T12:00:00Z", owner = "joe") => ({
    id,
    score,
    created_at,
    owner,
    stage: "new",
  });
  const payload = {
    leads: [
      lead("demo-1", 80),
      { ...lead("demo-2", 99), suppressed: true },
      lead("demo-3", 90, undefined, "dell"),
      lead("demo-4", 79),
      lead("old", 100, "2026-09-24T14:59:59Z"),
      lead("unknown", null),
      lead("bad", NaN),
      lead("future", 100, "2026-10-02T00:00:00Z"),
    ],
  };
  assert.deepEqual(
    topNewLeads(payload, { now: NOW }).map((row) => row.id),
    ["demo-3", "demo-1", "demo-4"],
  );
  assert.deepEqual(
    topNewLeads(payload, { now: NOW, scope: "mine", actor: "joe" }).map((row) => row.id),
    ["demo-1", "demo-4"],
  );
  assert.deepEqual(topNewLeads(payload, { now: NOW, scope: "mine" }), []);
  assert.deepEqual(
    topNewLeads({ leads: [lead("boundary", 1, "2026-09-24T15:00:00Z")] }, { now: NOW }).map((row) => row.id),
    ["boundary"],
  );
  assert.deepEqual(
    topNewLeads({ leads: [lead("b", 2), lead("a", 2)] }, { now: NOW }).map((row) => row.id),
    ["a", "b"],
  );
});
test("Home recent arrivals reuse Leads lifecycle eligibility without claiming to be the whole queue", () => {
  const recent = { score: 99, created_at: "2026-10-01T12:00:00Z", owner: "joe", stage: "new" };
  const excluded = [
    "suppressed",
    "merged_into",
    "deleted_at",
    "client_id",
    "linked_client",
    "is_client",
    "is_past_client",
    "is_deal",
    "deal_id",
  ].map((flag) => ({ ...recent, id: flag, [flag]: true }));
  const payload = {
    leads: [
      ...excluded,
      { ...recent, id: "converted", stage: "closed_won" },
      { ...recent, id: "active-deal", stage: "active_deal" },
      { ...recent, id: "archived", stage: "archived" },
      { ...recent, id: "dnc", do_not_contact: true },
      { ...recent, id: "eligible", score: 10 },
      {
        ...recent,
        id: "returned",
        score: 9,
        stage: "nurture_drip",
        client_id: "synthetic-client",
        prospect_client_id: "synthetic-client",
        prospect_engagement_status: "inactive",
      },
      { ...recent, id: "older-eligible", score: 100, created_at: "2026-09-01T12:00:00Z" },
    ],
  };
  assert.deepEqual(
    topNewLeads(payload, { now: NOW }).map((row) => row.id),
    ["eligible", "returned"],
  );
});
test("agenda preserves open dates and tasks, owner scope, future dates, invalid dates and failed details stay distinct", () => {
  const details = new Map([
    [
      "demo-a",
      {
        critical_dates: [
          { id: "date", due_on: "2026-10-03", kind: "tour", status: "open" },
          { due_on: "2026-10-05", status: "done" },
          { due_on: "invalid" },
        ],
        next_actions: [
          { id: "task", description: "Demo task", due_on: "2026-10-01", owner: "joe", status: "open" },
          { id: "other", due_on: "2026-10-02", owner: "dell", status: "open" },
          { id: "completed", due_on: "2026-10-03", status: "done" },
          { id: "future", due_on: "2027-02-01", status: "open", owner: "joe" },
        ],
      },
    ],
  ]);
  const all = agendaSnapshot(board, details, { today: "2026-10-01" });
  assert.equal(required(all).entries.length, 4);
  assert.equal(required(required(all).entries.find((row) => row.day === "2026-10-01")).type, "task");
  assert.deepEqual(required(all).failed, ["demo-b"]);
  assert.equal(required(all).undated.length, 1);
  assert.equal(required(required(all).upcoming.at(-1)).day, "2027-02-01");
  const mine = agendaSnapshot(board, details, { scope: "mine", today: "2026-10-01" });
  assert.equal(required(mine).entries.length, 3);
  assert.deepEqual(required(mine).failed, []);
  assert.equal(agendaSnapshot(null, details, { today: "2026-10-01" }), null);
});
test("held deal tasks stay out of every Home agenda until the hold date", () => {
  const tasks = [
    { id: "held", status: "open", due_on: "2026-09-30", hold_until: "2027-01-01", owner: "joe" },
    { id: "released", status: "open", due_on: "2026-09-30", hold_until: "2026-10-01", owner: "joe" },
    { id: "expired", status: "open", due_on: null, hold_until: "2026-09-30", owner: "joe" },
    { id: "post-call", status: "open", due_on: "2026-10-02", hold_until: null, owner: "joe" },
  ];
  const details = new Map([["demo-a", { critical_dates: [], next_actions: tasks }]]);
  for (const scope of ["team", "mine"] satisfies Scope[]) {
    const view = agendaSnapshot(board, details, { scope, today: "2026-10-01" });
    assert.deepEqual(
      required(view).entries.map((row) => row.key),
      ["task:released", "task:expired", "task:post-call"],
    );
    assert.ok(!required(view).upcoming.some((row) => row.key === "task:held"));
  }
  assert.equal(required(required(details.get("demo-a")).next_actions[0]).hold_until, "2027-01-01");
  assert.ok(
    required(agendaSnapshot(board, details, { today: "2027-01-01" })).entries.some((row) => row.key === "task:held"),
  );
});
async function fixtureClient() {
  const client = await createFixtureClient({
    seedUrl: `data:application/json;base64,${Buffer.from(await readFile(new URL("../data/board-seed.json", import.meta.url))).toString("base64")}`,
  });
  client.getRelationshipNetwork = async () => relationshipNetworkFixture(new Date(NOW).toISOString());
  return client;
}
test("Home refuses malformed or mixed board and lead reads before publishing success", async (t) => {
  for (const [name, values] of [
    [
      "board",
      [
        {},
        { deals: {} },
        { deals: [{ name: "Missing identity" }] },
        { deals: [board.deals[0], null] },
        { deals: [board.deals[0], { id: " " }] },
      ],
    ],
    [
      "leads",
      [{}, { leads: {} }, { leads: [{ score: 90 }] }, { leads: [{ id: "demo-lead" }, null] }, { leads: [{ id: " " }] }],
    ],
  ] satisfies ["board" | "leads", unknown[]][])
    for (const value of values)
      await t.test(`${name}: ${JSON.stringify(value)}`, async () => {
        const client = await fixtureClient();
        Object.assign(client, { getHomeAgenda: async () => (name === "board" ? value : board) });
        client.getLeadBoard = async () => (name === "leads" ? value : { leads: [] });
        const publications: string[] = [];
        const result = await readHomeDashboard(client, {
          now: () => NOW,
          onUpdate: (result) => publications.push(result.reads[name].state),
        });
        assert.equal(result.reads[name].state, "error");
        assert.equal(result.reads[name].code, "malformed_response");
        assert.equal(result[name], null);
        assert.ok(!publications.includes("read"), "malformed values never become successful publications");
        assert.equal(result.loading, false);
        if (name === "board") assert.equal(result.details.size, 0);
      });
});

test("Home accepts verified empty feeds without treating them as malformed", async () => {
  const client = await fixtureClient();
  client.getHomeAgenda = async () => ({ schema_version: "home-agenda.v1", actor: "joe", deals: [] });
  client.getLeadBoard = async () => ({ leads: [] });
  const result = await readHomeDashboard(client, { now: () => NOW });
  assert.equal(result.reads.board.state, "read");
  assert.equal(result.reads.leads.state, "read");
  assert.equal(required(dealSnapshot(result.board)).active, 0);
  assert.deepEqual(topNewLeads(result.leads, { now: NOW }), []);
});

test("PR124 R2 malformed Home boards never publish a successful read or authoritative counts", async () => {
  const client = await fixtureClient();
  const valid = await client.getHomeAgenda();
  let detailReads = 0;
  Object.assign(client, {
    getDeal: async () => {
      detailReads++;
      return { critical_dates: [], next_actions: [] };
    },
  });
  for (const invalid of [
    null,
    {},
    { deals: {} },
    { deals: [null] },
    { deals: [[]] },
    { deals: [{ name: "Demo missing ID" }] },
    { deals: [{ id: "" }] },
    { deals: [{ id: "  " }] },
    { ...valid, deals: [...valid.deals, { name: "Demo missing ID" }] },
  ]) {
    Object.assign(client, { getHomeAgenda: async () => invalid });
    const published: string[] = [];
    const result = await readHomeDashboard(client, {
      now: () => NOW,
      onUpdate: (result) => published.push(result.reads.board.state),
    });
    assert.equal(result.reads.board.state, "error", JSON.stringify(invalid));
    assert.equal(result.board, null);
    assert.equal(dealSnapshot(invalid), null);
    assert.equal(agendaSnapshot(invalid, new Map(), { today: "2026-10-01" }), null);
    assert.ok(!published.includes("read"));
  }
  assert.equal(detailReads, 0, "malformed identities cannot start detail reads");
  client.getHomeAgenda = async () => ({ ...valid, deals: [] });
  const empty = await readHomeDashboard(client, { now: () => NOW });
  assert.equal(empty.reads.board.state, "read");
  assert.equal(required(dealSnapshot(empty.board)).active, 0, "validated empty boards retain zero counts");
});
test("malformed board identity is unavailable, never a verified empty workload", async (t) => {
  const fixture = await fixtureClient();
  for (const deals of [[{}], [{ id: "" }], [{ id: "  " }], [null], [board.deals[0], {}]]) {
    await t.test(JSON.stringify(deals), async () => {
      const payload = { actor: "joe", deals };
      const live = createLiveClient({
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              result: { content: [{ type: "text", text: JSON.stringify(payload) }] },
            }),
          ),
      });
      const client = {
        ...fixture,
        getHomeAgenda: (options: ReadOptions) => live.getHomeAgenda(options),
        getLeadBoard: async () => ({ leads: [] }),
      };
      const result = await readHomeDashboard(client, { now: () => NOW });
      assert.equal(result.board, null);
      assert.equal(result.reads.board.state, "error");
      assert.equal(result.details.size, 0);
      assert.equal(dealSnapshot(payload), null);
      assert.equal(agendaSnapshot(payload, new Map(), { today: "2026-10-01" }), null);
      assert.equal(result.reads.leads.state, "read", "independent reads remain available");
    });
  }
  const empty = { schema_version: "home-agenda.v1", actor: "joe", deals: [] };
  const result = await readHomeDashboard(
    { ...fixture, getHomeAgenda: async () => empty, getLeadBoard: async () => ({ leads: [] }) },
    { now: () => NOW },
  );
  assert.equal(result.reads.board.state, "read");
  assert.deepEqual(dealSnapshot(result.board), { active: 0, inMarket: 0, national: 0, flagged: [] });
});
test("Home publishes independent ready data with one agenda read and never invents failed data", {
  timeout: 1000,
}, async (t) => {
  let boardReads = 0;
  const seen: boolean[] = [];
  const client = {
    getHomeAgenda: async (_options: ReadOptions) => {
      boardReads++;
      return board;
    },
    getLeadBoard: async () => ({ leads: [] }),
    getDeal: async () => assert.fail("no eager complete records"),
  };
  const result = await readHomeDashboard(client, {
    now: () => NOW,
    onUpdate: (result) => seen.push(Boolean(result.board)),
  });
  assert.equal(boardReads, 1);
  assert.ok(seen.includes(true));
  assert.deepEqual(required(agendaSnapshot(result.board, result.details, { today: "2026-10-01" })).failed, [
    "demo-a",
    "demo-b",
  ]);
  client.getHomeAgenda = async () => {
    throw Object.assign(Error("Signed out"), { status: 401 });
  };
  assert.equal((await readHomeDashboard(client, { now: () => NOW })).unauthorized, true);
  const started = Promise.withResolvers<AbortSignal>();
  client.getHomeAgenda = ({ signal }) => {
    started.resolve(signal);
    return new Promise(() => {});
  };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const read = readHomeDashboard(client, { now: () => NOW, timeoutMs: 10 });
  const signal = await started.promise;
  t.mock.timers.tick(9);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  const timedOut = await read;
  assert.equal(signal.aborted, true);
  assert.equal(timedOut.board, null);
  assert.equal(timedOut.reads.board.state, "error");
  assert.deepEqual(Object.keys(HIDDEN_HOME_WIDGETS), ["vendors", "listings", "capture"]);
});

test("Home rejects incompatible agenda versions, missing actors and duplicate deal identities", async () => {
  const client = await fixtureClient();
  const valid = await client.getHomeAgenda();
  for (const invalid of [
    { ...valid, schema_version: "home-agenda.v2" },
    { ...valid, actor: null },
    { ...valid, deals: [valid.deals[0], valid.deals[0]] },
  ]) {
    Object.assign(client, { getHomeAgenda: async () => invalid });
    const result = await readHomeDashboard(client, { now: () => NOW });
    assert.equal(result.reads.board.state, "error");
    assert.equal(result.board, null);
    assert.equal(result.details.size, 0);
  }
});

test("Home reads business feeds without reading Control Room queues", async () => {
  const client = await fixtureClient();
  client.getLeadBoard = async () => ({ leads: [] });
  const systemReads: string[] = [];
  for (const method of [
    "incidentBoard",
    "currentWorkItem",
    "currentWorkRequests",
    "readResourceDashboard",
    "scheduleBoard",
  ]) {
    Object.assign(client, {
      [method]: async () => {
        systemReads.push(method);
        throw Error("System data unavailable");
      },
    });
  }
  const result = await readHomeDashboard(client, { now: () => NOW });
  assert.deepEqual(systemReads, []);
  for (const key of ["board", "leads", "invoices", "relationships"] satisfies (keyof typeof result.reads)[])
    assert.equal(result.reads[key].state, "read", key);
  assert.equal(result.unauthorized, false);
});

test("Home overdue flags carry their oldest overdue day and sort most overdue first", () => {
  const deals = [
    { id: "demo-recent", name: "Demo Recent", owner: "joe", phase: "Research" },
    { id: "demo-oldest", name: "Demo Oldest", owner: "joe", phase: "Legal" },
    { id: "demo-middle", name: "Demo Middle", owner: "dell", phase: "Research" },
  ];
  const due = new Map([
    ["demo-recent", ["2026-09-30"]],
    ["demo-oldest", ["2026-09-20", "2026-09-28"]],
    ["demo-middle", ["2026-09-25"]],
  ]);
  const details = new Map(
    deals.map((deal) => [
      deal.id,
      {
        critical_dates: [],
        next_actions: required(due.get(deal.id)).map((due_on, i) => ({
          id: `${deal.id}-${i}`,
          status: "open",
          owner: deal.owner,
          due_on,
        })),
      },
    ]),
  );
  const flagged = required(
    dealSnapshot(
      { actor: "joe", deals },
      "team",
      agendaSnapshot({ actor: "joe", deals }, details, { today: "2026-10-01" }),
    ),
  ).flagged;
  assert.deepEqual(
    required(flagged).map((row) => [row.id, row.overdue_since]),
    [
      ["demo-oldest", "2026-09-20"],
      ["demo-middle", "2026-09-25"],
      ["demo-recent", "2026-09-30"],
    ],
  );
});
