import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  loadFixtureClient,
  loadHomeDashboard,
  loadLiveClient,
  moduleExports,
  type ReadOptions,
  required,
  rpcRequest,
  type Scope,
} from "./home-check-support.ts";

const { agendaSnapshot, dealSnapshot, readHomeDashboard } = await loadHomeDashboard();
const { createFixtureClient } = await loadFixtureClient();
const { createLiveClient } = await loadLiveClient();

const now = () => Date.parse("2026-10-01T15:00:00Z");
const fixture = async () =>
  createFixtureClient({
    seedUrl: `data:application/json;base64,${Buffer.from(await readFile(new URL("../data/board-seed.json", import.meta.url))).toString("base64")}`,
  });

test("Home model preserves legacy fixture agenda membership for team and mine without opening records", async () => {
  const client = await fixture();
  const board = await client.getBoard();
  const details = new Map(
    await Promise.all(
      board.deals.map(
        async (d) => [d.id, await client.getDeal(d.id)] satisfies [string, Awaited<ReturnType<typeof client.getDeal>>],
      ),
    ),
  );
  client.getDeal = async () => assert.fail("Home must not open complete records");
  const result = await readHomeDashboard(client, { now });
  assert.equal(result.reads.board.state, "read");
  for (const scope of ["team", "mine"] satisfies Scope[])
    assert.deepEqual(
      agendaSnapshot(result.board, result.details, { scope, today: "2026-10-01" }),
      agendaSnapshot(board, details, { scope, today: "2026-10-01" }),
    );
});

test("Home uses the agenda contract on initial load and refresh and keeps full detail explicit", async () => {
  const fixtureClient = await fixture();
  const payload = await fixtureClient.getHomeAgenda();
  const calls: string[] = [];
  const live = createLiveClient({
    fetchImpl: async (_url, options) => {
      const rpc = rpcRequest(options);
      calls.push(rpc.params.name);
      return new Response(JSON.stringify({ result: { content: [{ type: "text", text: JSON.stringify(payload) }] } }));
    },
  });
  const client = {
    ...fixtureClient,
    getHomeAgenda: (options: ReadOptions) => live.getHomeAgenda(options),
    getDeal: () => assert.fail("eager detail"),
  };
  for (let i = 0; i < 2; i++) assert.equal((await readHomeDashboard(client, { now })).reads.board.state, "read");
  assert.deepEqual(calls, ["read-home-agenda", "read-home-agenda"]);
  assert.equal((await fixtureClient.getDeal(required(payload.deals[0]).id)).deal.id, required(payload.deals[0]).id);
});

test("agenda holds resume on their date and preserve owner, parked, closed, national and undated rules", () => {
  const deals = [
    { id: "local", owner: "joe", name: "Demo Local" },
    {
      id: "national",
      owner: "joe",
      name: "Demo National",
      workspace_kind: "national_account",
      account_client_id: "demo-account",
    },
    { id: "parked", owner: "joe", operating_state: "parked" },
    { id: "closed", owner: "joe", phase: "Closed" },
    { id: "outcome", owner: "joe", outcome: "lost" },
    { id: "invoice", owner: "joe", invoiced_on: "2026-09-01" },
    { id: "other", owner: "dell" },
  ];
  const tasks = [
    { id: "held", status: "open", owner: "joe", hold_until: "2026-10-02" },
    { id: "resumed", status: "open", owner: "joe", hold_until: "2026-10-01" },
    { id: "past", status: "open", owner: "joe", hold_until: "2026-09-30" },
    { id: "done", status: "done", owner: "joe" },
    { id: "other-owner", status: "open", owner: "dell" },
  ];
  const details = new Map(
    deals.map((d) => [
      d.id,
      {
        critical_dates: [
          { id: `date-${d.id}`, due_on: "2026-10-03", status: "open" },
          { id: `bad-${d.id}`, due_on: "bad" },
        ],
        next_actions: tasks.map((t) => ({ ...t, id: `${d.id}-${t.id}` })),
      },
    ]),
  );
  const mine = required(agendaSnapshot({ actor: "joe", deals }, details, { scope: "mine", today: "2026-10-01" }));
  assert.deepEqual(
    mine.entries.map((e) => e.key).sort(),
    [
      "date-local",
      "date-national",
      "task:local-past",
      "task:local-resumed",
      "task:national-past",
      "task:national-resumed",
    ].sort(),
  );
  assert.equal(mine.undated.length, 2);
});

test("Home agenda remains available to Doc through the same authorized read", async () => {
  const { createDocContext } = moduleExports<{
    createDocContext(options: { page: string; now(): number }): {
      begin(method: string): unknown;
      finish(ticket: unknown, payload: unknown): boolean;
      snapshot(): { records: { id: string }[] };
    };
  }>(await import(import.meta.resolve("../src/ui/js/doc-context-model.ts")), { createDocContext: "function" });
  const context = createDocContext({ page: "home", now });
  const payload = await (await fixture()).getHomeAgenda();
  assert.equal(context.finish(context.begin("getHomeAgenda"), payload), true);
  assert.equal(
    context.snapshot().records.some((row) => row.id === required(payload.deals[0]).id),
    true,
  );
});

test("Today isolates dated work for the current day while All retains overdue, undated and future work", () => {
  const board = { actor: "joe", deals: [{ id: "demo", name: "Demo clinic", owner: "joe" }] };
  const task = (id: string, due_on: string | null, extra = {}) => ({
    id,
    due_on,
    status: "open",
    owner: "joe",
    ...extra,
  });
  const details = new Map([
    [
      "demo",
      {
        critical_dates: [
          { id: "date-today", due_on: "2026-10-01", status: "open" },
          { id: "date-future", due_on: "2026-10-02", status: "open" },
        ],
        next_actions: [
          task("overdue", "2026-09-30"),
          task("today", "2026-10-01"),
          task("future", "2026-10-02"),
          task("undated", null),
          task("held", "2026-09-29", { hold_until: "2026-10-02" }),
          task("done", "2026-09-28", { status: "done" }),
          task("partner", "2026-10-01", { owner: "dell" }),
        ],
      },
    ],
  ]);
  const team = required(agendaSnapshot(board, details, { today: "2026-10-01" }));
  assert.deepEqual(
    team.dueToday.map((row) => row.key),
    ["date-today", "task:partner", "task:today"],
  );
  assert.deepEqual(
    team.upcoming.map((row) => row.key),
    ["task:overdue", "date-today", "task:partner", "task:today", "task:undated", "date-future", "task:future"],
  );
  assert.deepEqual(
    required(agendaSnapshot(board, details, { scope: "mine", today: "2026-10-01" })).dueToday.map((row) => row.key),
    ["date-today", "task:today"],
  );
});

test("Overdue isolates missed dates and tasks while preserving holds, completion and ownership", () => {
  const board = { actor: "joe", deals: [{ id: "demo", name: "Demo clinic", owner: "joe" }] };
  const task = (id: string, due_on: string | null, extra = {}) => ({
    id,
    due_on,
    status: "open",
    owner: "joe",
    ...extra,
  });
  const details = new Map([
    [
      "demo",
      {
        critical_dates: [
          { id: "date-overdue", due_on: "2026-09-29", status: "open" },
          { id: "date-settled", due_on: "2026-09-28", status: "done" },
          { id: "date-today", due_on: "2026-10-01", status: "open" },
        ],
        next_actions: [
          task("overdue", "2026-09-30"),
          task("today", "2026-10-01"),
          task("future", "2026-10-02"),
          task("undated", null),
          task("held", "2026-09-27", { hold_until: "2026-10-02" }),
          task("resumed", "2026-09-30", { hold_until: "2026-10-01" }),
          task("done", "2026-09-26", { status: "done" }),
          task("partner", "2026-09-30", { owner: "dell" }),
        ],
      },
    ],
  ]);
  const team = required(agendaSnapshot(board, details, { today: "2026-10-01" }));
  assert.deepEqual(
    team.overdue.map((row) => row.key),
    ["date-overdue", "task:overdue", "task:partner", "task:resumed"],
  );
  assert.deepEqual(
    required(agendaSnapshot(board, details, { scope: "mine", today: "2026-10-01" })).overdue.map((row) => row.key),
    ["date-overdue", "task:overdue", "task:resumed"],
  );
  assert.deepEqual(required(agendaSnapshot(board, details, { today: "2026-09-29" })).overdue, []);
});

test("Home counts unique local deals using the agenda overdue membership and marks incomplete local reads unknown", () => {
  const task = (id: string, due_on: string | null, extra = {}) => ({
    id,
    due_on,
    status: "open",
    owner: "joe",
    ...extra,
  });
  const deals = [
    { id: "local", name: "Demo overdue local", owner: "joe", next_date: "2026-10-02" },
    { id: "partner", name: "Demo partner", owner: "dell" },
    { id: "national", owner: "joe", account_client_id: "demo-account" },
    { id: "held", owner: "joe", next_step: "Stale next step", next_date: "2026-08-01" },
    { id: "parked", owner: "joe", operating_state: "parked" },
    { id: "closed", owner: "joe", phase: "Closed" },
  ];
  const board = { actor: "joe", deals };
  const details = new Map(
    deals.map((deal) => [deal.id, { critical_dates: [], next_actions: [task(`${deal.id}-old`, "2026-08-20")] }]),
  );
  required(details.get("local")).next_actions.push(
    task("another-old", "2026-09-16"),
    task("done", "2026-08-01", { status: "done" }),
  );
  required(details.get("held")).next_actions = [
    task("held-old", "2026-08-01", { hold_until: "2026-10-02" }),
    task("today", "2026-10-01"),
    task("done-old", "2026-08-01", { status: "done" }),
    task("undated", null),
  ];
  const summary = (scope: Scope) =>
    required(dealSnapshot(board, scope, agendaSnapshot(board, details, { scope, today: "2026-10-01" })));
  assert.deepEqual(
    required(summary("team").flagged).map((row) => row.id),
    ["local", "partner"],
  );
  assert.deepEqual(
    required(summary("mine").flagged).map((row) => row.id),
    ["local"],
  );
  required(details.get("local")).next_actions = [task("other-owner", "2026-08-20", { owner: "dell" })];
  assert.deepEqual(
    summary("mine").flagged,
    [],
    "stale overdue next_date does not override completed, held, undated or today agenda work",
  );
  details.delete("national");
  assert.deepEqual(
    required(summary("team").flagged).map((row) => row.id),
    ["local", "partner"],
  );
  details.delete("local");
  assert.equal(summary("team").flagged, null);
  assert.equal(summary("team").active, 4);
});

test("brief includes undated and held open tasks but excludes completed tasks", () => {
  const board = { actor: "joe", deals: [{ id: "demo", name: "Demo practice", owner: "joe" }] };
  const details = new Map([
    [
      "demo",
      {
        critical_dates: [],
        next_actions: [
          { id: "setup", description: "Set up", status: "open", owner: "joe" },
          { id: "held", description: "Held task", status: "open", owner: "joe", hold_until: "2026-11-01" },
          { id: "done", description: "Finished", status: "done", owner: "joe" },
        ],
      },
    ],
  ]);
  const brief = required(agendaSnapshot(board, details, { today: "2026-10-01" })).briefTasks;
  assert.deepEqual(
    brief.map((task) => task.label),
    ["Held task", "Set up"],
  );
  assert.ok(brief.every((task) => task.day === null));
});
