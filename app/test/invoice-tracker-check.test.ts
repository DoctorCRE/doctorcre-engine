import assert from "node:assert/strict";
import test from "node:test";
import type { InvoiceEntry } from "../src/ui/js/invoice-tracker-fixture.ts";
import { invoiceTrackerFixture } from "../src/ui/js/invoice-tracker-fixture.ts";
import {
  daysPastDue,
  invoiceDocPrompts,
  projectInvoices as projectTypedInvoices,
  validInvoiceTracker,
} from "../src/ui/js/invoice-tracker-model.ts";

type InvoiceTrackerFixtureModule = {
  createInvoiceFixture: (options: { today(): string }) => {
    getInvoiceTracker(): ReturnType<
      ReturnType<typeof import("../src/ui/js/invoice-tracker-fixture.ts").createInvoiceFixture>["getInvoiceTracker"]
    >;
    markInvoicePaid(args: {
      commission_id: string;
      base_version: number | null;
      received_on: string;
      idempotency_key: string | undefined;
    }): Promise<unknown>;
  };
};
function isInvoiceTrackerFixtureModule(value: unknown): value is InvoiceTrackerFixtureModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createInvoiceFixture" in value &&
    typeof value.createInvoiceFixture === "function"
  );
}
const invoiceTrackerFixtureModule: unknown = await import(
  import.meta.resolve("../src/ui/js/invoice-tracker-fixture.ts")
);
if (!isInvoiceTrackerFixtureModule(invoiceTrackerFixtureModule))
  throw new Error("Missing expected exports from ../js/invoice-tracker-fixture.js");
const { createInvoiceFixture } = invoiceTrackerFixtureModule;

type MutableSnapshot = { entries: Partial<InvoiceEntry>[]; [key: string]: unknown };
type ProjectedInvoice = {
  status: string;
  age: number | null;
  overdue: boolean;
  canMarkPaid: boolean;
  key: string;
  deal_id: string;
  amount: number | null;
  suggestedAmount: number | null;
  bucket: number | null;
  owner: string;
  splitLabel: string;
  national: boolean;
};
type InvoiceInit = { body: string; signal: AbortSignal; credentials: string };
type HomeDashboardModelModule = {
  readHomeDashboard: (
    client: { getBoard(): Promise<unknown>; getLeadBoard(): Promise<unknown>; getInvoiceTracker(): Promise<unknown> },
    clock: { now(): number },
  ) => Promise<{ reads: { invoices: { state: string } }; invoices: unknown }>;
};
function isHomeDashboardModelModule(value: unknown): value is HomeDashboardModelModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "readHomeDashboard" in value &&
    typeof value.readHomeDashboard === "function"
  );
}
const homeDashboardModelModule: unknown = await import(import.meta.resolve("../src/ui/js/home-dashboard-model.ts"));
if (!isHomeDashboardModelModule(homeDashboardModelModule))
  throw new Error("Missing expected exports from ../js/home-dashboard-model.js");
const { readHomeDashboard } = homeDashboardModelModule;

type LiveClientModule = {
  createLiveClient: (options: {
    writeTimeoutMs?: number;
    fetchImpl(path: string, init: InvoiceInit): Promise<{ ok: boolean; json(): Promise<unknown> }>;
  }) => {
    getInvoiceTracker(options: { signal: AbortSignal }): Promise<unknown>;
    markInvoicePaid(args: object): Promise<unknown>;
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

type InvoiceTrackerModelModule = {
  projectInvoices: (payload: unknown, options: { today: string; scope?: string }) => ProjectedInvoice[] | null;
  invoiceSummary: (entries: ProjectedInvoice[]) => {
    buckets: { unknown: number; amount: number }[];
    owed: number;
    unknown: number;
    awaiting: number;
    paid: number;
  };
  invoiceHref: (id: string) => string;
};
function isInvoiceTrackerModelModule(value: unknown): value is InvoiceTrackerModelModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "projectInvoices" in value &&
    typeof value.projectInvoices === "function" &&
    "invoiceSummary" in value &&
    typeof value.invoiceSummary === "function" &&
    "invoiceHref" in value &&
    typeof value.invoiceHref === "function"
  );
}
const invoiceTrackerModelModule: unknown = await import(import.meta.resolve("../src/ui/js/invoice-tracker-model.ts"));
if (!isInvoiceTrackerModelModule(invoiceTrackerModelModule))
  throw new Error("Missing expected exports from ../js/invoice-tracker-model.js");
const { projectInvoices, invoiceSummary, invoiceHref } = invoiceTrackerModelModule;

const today = "2026-10-02";
const payload = (): MutableSnapshot => invoiceTrackerFixture(today);
test("due dates count calendar days before, on, and after today", () => {
  const dates: [string | null, number | null][] = [
    ["2026-09-01", 31],
    [today, 0],
    ["2026-10-04", -2],
    [null, null],
  ];
  for (const [due_on, days] of dates) {
    assert.equal(daysPastDue({ due_on }, today), days);
  }
});
test("aging buckets retain unknown amounts separately from confirmed zero", () => {
  const data = payload();
  data.entries = [
    { ...data.entries[0], gross_amount: null },
    { ...data.entries[1], gross_amount: "0" },
  ];
  const summary = invoiceSummary(required(projectInvoices(data, { today })));
  assert.equal(required(summary.buckets[0]).unknown, 1);
  assert.equal(required(summary.buckets[0]).amount, 0);
  assert.equal(required(summary.buckets[1]).unknown, 0);
  assert.equal(required(summary.buckets[1]).amount, 0);
});
test("fixture binds receipt keys to the immutable request and requires a key", async () => {
  const adapter = createInvoiceFixture({ today: () => today }),
    data = await adapter.getInvoiceTracker();
  const args = {
    commission_id: required(required(data.entries[0]).commission_id),
    base_version: 1,
    received_on: today,
    idempotency_key: "K",
  };
  await assert.rejects(
    adapter.markInvoicePaid({ ...args, idempotency_key: undefined }),
    (error: unknown) => errorField(error, "error") === "missing_idempotency_key",
  );
  const receipt = await adapter.markInvoicePaid(args);
  for (const changed of [
    { commission_id: required(required(data.entries[1]).commission_id) },
    { received_on: "2026-10-01" },
    { base_version: 2 },
  ])
    await assert.rejects(
      adapter.markInvoicePaid({ ...args, ...changed }),
      (error: unknown) => errorField(error, "error") === "key_reuse",
    );
  assert.deepEqual(await adapter.markInvoicePaid({ ...args }), receipt);
  assert.equal(required((await adapter.getInvoiceTracker()).entries[1]).status, "invoiced");
});
test("invoice dates use the shared calendar rule with strict date-only inputs", async () => {
  for (const day of ["0099-01-01", "2026-02-30", "2026-10-01T00:00:00Z"]) {
    const data = payload();
    required(data.entries[0]).due_on = day;
    assert.equal(validInvoiceTracker(data), false, day);
    const adapter = createInvoiceFixture({ today: () => today });
    await assert.rejects(
      adapter.markInvoicePaid({
        commission_id: required(required(data.entries[0]).commission_id),
        base_version: 1,
        received_on: day,
        idempotency_key: day,
      }),
      (error: unknown) => errorField(error, "error") === "invalid_received_on",
      day,
    );
  }
});
test("receipt transport bounds a hung fetch and hung body without replay", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const phase of ["fetch", "body"]) {
    let writes = 0;
    let signal: AbortSignal | undefined;
    const bodyStarted = Promise.withResolvers<void>();
    const client = createLiveClient({
      writeTimeoutMs: 20,
      fetchImpl: async (_, init) => {
        writes++;
        signal = init.signal;
        return phase === "fetch"
          ? new Promise(() => {})
          : {
              ok: true,
              json: () => {
                bodyStarted.resolve();
                return new Promise(() => {});
              },
            };
      },
    });
    const pending = client.markInvoicePaid({
      commission_id: "demo",
      base_version: 1,
      received_on: today,
      idempotency_key: "hung",
    });
    if (phase === "body") await bodyStarted.promise;
    t.mock.timers.tick(20);
    await assert.rejects(pending);
    assert.equal(writes, 1);
    assert.equal(required(signal).aborted, true);
  }
});
test("awaiting is a normal closed-deal state; commission amounts remain separate from benefits", () => {
  const data = payload();
  required(data.entries[0]).won_value = 9999999;
  const rows = required(projectInvoices(data, { today }));
  const waiting = required(rows.find((row) => row.status === "awaiting"));
  assert.equal(waiting.age, null);
  assert.equal(waiting.amount, null);
  assert.equal(waiting.canMarkPaid, false);
  assert.equal(invoiceSummary(rows).owed, 47600);
  assert.equal(required(rows.find((row) => row.deal_id === "demo-invoice-deal-1")).amount, 12500);
  assert.equal(invoiceSummary(rows).awaiting, 1);
  assert.equal(invoiceSummary(rows).paid, 1);
});
test("awaiting excludes a deal without a closing date even when its commission is known", () => {
  const data = payload();
  const undated = required(data.entries.find((row) => !row.commission_id));
  Object.assign(undated, { closed_on: null, deal_commission: "4250.50" });
  assert.equal(invoiceSummary(required(projectInvoices(data, { today }))).awaiting, 0);
  Object.assign(undated, { closed_on: "2025-12-31" });
  assert.equal(invoiceSummary(required(projectInvoices(data, { today }))).awaiting, 1);
});

test("a deal commission suggests an unrecorded invoice amount without counting it as owed", () => {
  const data = payload();
  const imported = required(data.entries.find((row) => !row.commission_id));
  Object.assign(imported, { invoiced_on: "2026-09-20", suggested_amount: "4250.50" });
  const rows = required(projectInvoices(data, { today }));
  const unpaid = required(rows.find((row) => row.deal_id === imported.deal_id));
  assert.equal(unpaid.status, "unpaid");
  assert.equal(unpaid.amount, null);
  assert.equal(unpaid.suggestedAmount, 4250.5);
  assert.equal(invoiceSummary(rows).owed, 47600);
  assert.equal(invoiceSummary(rows).unknown, 1);
  assert.equal(required(invoiceSummary(rows).buckets[0]).amount, 12500);
  assert.equal(required(required(projectInvoices(payload(), { today }))[0]).suggestedAmount, null);
  for (const suggested_amount of ["0", "-5", "NaN", "12.345", 7]) {
    Object.assign(imported, { suggested_amount });
    assert.equal(validInvoiceTracker(data), false, String(suggested_amount));
  }
  for (const suggested_amount of [null, undefined]) {
    Object.assign(imported, { suggested_amount });
    assert.equal(validInvoiceTracker(data), true);
  }
});
test("Doc is asked to find a missing invoice amount before drafting its reminder", () => {
  const data = payload();
  const imported = required(data.entries.find((row) => !row.commission_id));
  Object.assign(imported, { invoiced_on: "2026-09-20", suggested_amount: "4250.50" });
  const rows = required(projectTypedInvoices(data, { today }));
  const missing = invoiceDocPrompts(required(rows.find((row) => row.deal_id === imported.deal_id)), null);
  assert.equal(missing.subject, "the invoice (unpaid, invoiced Sep 20, 2026, 12 days open)");
  assert.equal(
    missing.reminder,
    "The amount for the invoice (unpaid, invoiced Sep 20, 2026, 12 days open) is not recorded. " +
      "Check the deal's commission terms, filed documents and emails to confirm it. " +
      "The deal commission shows $4,250.50. Help me record the installment, then draft a payment reminder.",
  );
  assert.deepEqual(
    missing.suggestions.map(({ label }) => label),
    ["Find amount & draft reminder", "Check payment history"],
  );
  assert.equal(required(missing.suggestions[0]).question, missing.reminder);
  Object.assign(imported, { suggested_amount: null });
  const unknown = required(projectTypedInvoices(data, { today })).find((row) => row.deal_id === imported.deal_id);
  assert.doesNotMatch(invoiceDocPrompts(required(unknown), null).reminder, /deal commission shows/);

  const recorded = invoiceDocPrompts(required(rows.find((row) => row.deal_id === "demo-invoice-deal-1")), 2);
  assert.equal(recorded.subject, "the installment 2 invoice for $12,500.00 due Oct 20, 2026 (unpaid)");
  assert.equal(recorded.reminder, `Draft a payment reminder for ${recorded.subject}.`);
  assert.deepEqual(
    recorded.suggestions.map(({ label }) => label),
    ["Check payment history", "Draft a reminder"],
  );
});
test("unpaid invoices precede paid invoices and retain descending age within each status", () => {
  const data = payload();
  const [newerUnpaid, olderUnpaid, , olderPaid, newerPaid, awaiting] = data.entries;
  Object.assign(required(newerUnpaid), { due_on: null });
  Object.assign(required(olderUnpaid), { due_on: null });
  Object.assign(required(olderPaid), { status: "received", received_on: today });
  data.entries = [
    required(newerPaid),
    required(awaiting),
    required(olderPaid),
    required(newerUnpaid),
    required(olderUnpaid),
  ];
  assert.deepEqual(
    required(projectInvoices(data, { today })).map(({ status, age }) => [status, age]),
    [
      ["unpaid", 44],
      ["unpaid", 12],
      ["paid", 104],
      ["paid", 16],
      ["awaiting", null],
    ],
  );
});
test("age buckets cover boundaries; overdue requires an explicit past due date; paid age freezes", () => {
  const buckets: [number, number][] = [
    [0, 0],
    [30, 0],
    [31, 1],
    [60, 1],
    [61, 2],
    [90, 2],
    [91, 3],
  ];
  for (const [age, bucket] of buckets) {
    const data = payload();
    data.entries = [required(data.entries[0])];
    required(data.entries[0]).commission_invoiced_on = new Date(Date.parse(today) - age * 86400000)
      .toISOString()
      .slice(0, 10);
    required(data.entries[0]).due_on = null;
    const row = required(required(projectInvoices(data, { today }))[0]);
    assert.equal(row.age, age);
    assert.equal(row.bucket, bucket);
    assert.equal(row.overdue, false);
  }
  const rows = required(projectInvoices(payload(), { today }));
  assert.equal(rows.filter((row) => row.overdue).length, 3);
  const paid = required(rows.find((row) => row.status === "paid"));
  assert.equal(paid.age, 16);
  assert.equal(
    required(required(projectInvoices(payload(), { today: "2026-10-12" })).find((row) => row.key === paid.key)).age,
    16,
  );
});
test("one commission identity per installment; expected installments do not start aging", () => {
  const data = payload();
  const row = data.entries[0];
  data.entries.push({
    ...row,
    commission_id: "demo-second-installment",
    status: "expected",
    commission_invoiced_on: null,
    due_on: null,
    gross_amount: "3000",
  });
  const rows = required(projectInvoices(data, { today }));
  assert.equal(rows.length, 7);
  assert.equal(required(rows.find((row) => row.key === "demo-second-installment")).status, "awaiting");
  assert.equal(invoiceSummary(rows).owed, 47600);
  assert.equal(
    required(required(projectInvoices(data, { today, scope: "mine" }))).some((row) => row.owner === "dell"),
    false,
  );
});
test("invalid or incomplete snapshots remain unavailable rather than false zero", () => {
  const changes: ((d: MutableSnapshot) => unknown)[] = [
    (d) => (d.schema_version = "unversioned"),
    (d) => delete d.observed_at,
    (d) => delete required(d.entries[0]).commission_invoiced_on,
    (d) => (required(d.entries[0]).gross_amount = "NaN"),
    (d) => delete required(d.entries[0]).invoiced_on,
    (d) => d.entries.push(required(d.entries[0])),
    (d) => (required(d.entries[0]).received_on = "2026-02-30"),
    (d) => (required(d.entries[0]).status = "received"),
  ];
  for (const change of changes) {
    const data = payload();
    change(data);
    assert.equal(validInvoiceTracker(data), false);
    assert.equal(projectInvoices(data, { today }), null);
  }
  assert.equal(required(required(projectInvoices({ ...payload(), entries: [] }, { today }))).length, 0);
});
test("fixture receipt changes one commission, guards date/version and replays the same key", async () => {
  const adapter = createInvoiceFixture({ today: () => today });
  const before = await adapter.getInvoiceTracker();
  const first = required(before.entries[0]);
  const args = {
    commission_id: required(first.commission_id),
    base_version: first.base_version,
    received_on: today,
    idempotency_key: "demo-pay",
  };
  await assert.rejects(
    adapter.markInvoicePaid({ ...args, base_version: 9 }),
    (error: unknown) => errorField(error, "error") === "version_conflict",
  );
  await assert.rejects(
    adapter.markInvoicePaid({ ...args, received_on: "2026-02-30" }),
    (error: unknown) => errorField(error, "error") === "invalid_received_on",
  );
  await assert.rejects(
    adapter.markInvoicePaid({ ...args, received_on: "2026-10-03" }),
    (error: unknown) => errorField(error, "error") === "payment_date_out_of_range",
  );
  const receipt = await adapter.markInvoicePaid(args);
  assert.deepEqual(await adapter.markInvoicePaid(args), receipt);
  const after = await adapter.getInvoiceTracker();
  assert.equal(required(after.entries[0]).status, "received");
  assert.equal(required(after.entries[0]).received_on, today);
  assert.deepEqual(after.entries.slice(1), before.entries.slice(1));
  assert.equal(required(after.entries[0]).gross_amount, first.gross_amount);
});
test("live snapshot uses authenticated MCP and caller cancellation; receipt preserves its explicit identity", async () => {
  const calls: { path: string; init: InvoiceInit }[] = [];
  const live = createLiveClient({
    fetchImpl: async (path, init) => {
      calls.push({ path, init });
      return new Response(JSON.stringify({ result: { content: [{ text: JSON.stringify(payload()) }] } }));
    },
  });
  const signal = new AbortController().signal;
  await live.getInvoiceTracker({ signal });
  const args = { commission_id: "demo", base_version: 1, received_on: today, idempotency_key: "demo-intent" };
  await live.markInvoicePaid(args);
  assert.deepEqual(
    calls.map((call) => rpcParams(call.init.body).name),
    ["read-invoice-tracker", "record-commission-receipt"],
  );
  assert.deepEqual(rpcParams(required(calls[1]).init.body).arguments, args);
  assert.ok(calls.every((call) => call.path === "/mcp" && call.init.credentials === "same-origin"));
  assert.ok(required(calls[0]).init.signal);
});
test("Home reads the same invoice snapshot and fails closed when it is malformed", async () => {
  const client: Parameters<typeof readHomeDashboard>[0] = {
    getBoard: async () => ({ actor: "joe", deals: [] }),
    getLeadBoard: async () => ({ leads: [] }),
    getInvoiceTracker: async () => payload(),
  };
  const result = await readHomeDashboard(client, { now: () => Date.parse("2026-10-01T15:00:00Z") });
  assert.equal(result.reads.invoices.state, "read");
  assert.equal(required(required(projectInvoices(result.invoices, { today }))).filter((row) => row.overdue).length, 3);
  client.getInvoiceTracker = async () => ({ entries: [] });
  const bad = await readHomeDashboard(client, { now: () => Date.parse("2026-10-01T15:00:00Z") });
  assert.equal(bad.invoices, null);
  assert.equal(bad.reads.invoices.state, "error");
  assert.equal(invoiceHref("demo 1"), "/invoices?invoice=demo%201");
});
test("the App routes invoices to the invoice tracker", async () => {
  const routes = (await import("../src/ui/js/routes.ts")).routeContract;
  assert.equal(routes.routes["/invoices"], "invoices.html");
});

test("reversed payment chronology refuses the snapshot while genuine same-day payment remains zero", () => {
  const data = payload(),
    paid = required(data.entries.find((row) => row.status === "received"));
  paid.received_on = required(paid.commission_invoiced_on);
  assert.equal(validInvoiceTracker(data), true);
  assert.equal(
    required(required(projectInvoices(data, { today })).find((row) => row.key === paid.commission_id)).age,
    0,
  );
  paid.received_on = "2026-03-01";
  paid.commission_invoiced_on = "2026-03-05";
  assert.equal(validInvoiceTracker(data), false);
  assert.equal(projectInvoices(data, { today }), null);
});

test("each viewer sees the same deal take on both installments, including zero and pending", () => {
  const data = payload();
  const first = required(data.entries[0]);
  const id = dealId(first);
  data.entries = [first, { ...first, commission_id: "second", gross_amount: "123.45" }];
  for (const [actor, take, label] of [
    ["joe", "4125.00", "Your take $4,125.00"],
    ["dell", "2500.00", "Your take $2,500.00"],
    ["joe", "0.00", "Your take $0.00"],
    ["dell", null, "Split pending"],
  ] as const) {
    data.actor = actor;
    data.your_take_by_deal = { [id]: take };
    assert.deepEqual(
      required(projectInvoices(data, { today })).map((row) => row.splitLabel),
      [label, label],
    );
  }
});

test("split pending is shown only for an installment with a pending Engine allocation", () => {
  const data = payload();
  const payment = required(data.entries[0]),
    ready = required(data.entries[1]);
  const awaiting = required(data.entries.find((row) => !row.commission_id));
  const pending = {
    invoiced_on: null,
    schedule: "unknown",
    received: "none",
    allocation: "pending",
    allocation_label: "split pending",
  };
  data.invoice_status_by_deal = {
    [dealId(payment)]: pending,
    [dealId(ready)]: { ...pending, schedule: "complete", allocation: "ready", allocation_label: null },
    [dealId(awaiting)]: pending,
  };
  const byDeal = new Map(required(projectInvoices(data, { today })).map((row) => [row.deal_id, row]));
  assert.equal(required(byDeal.get(dealId(payment))).splitLabel, "Split pending");
  assert.equal(required(byDeal.get(dealId(ready))).splitLabel, "");
  assert.equal(required(byDeal.get(dealId(awaiting))).splitLabel, "");
  delete data.invoice_status_by_deal;
  assert.equal(
    required(projectInvoices(data, { today })).some((row) => row.splitLabel),
    false,
  );
});

test("the Engine national-account flag decides the scope, else the deal marks Deals uses", () => {
  const data = payload();
  const first = required(data.entries[0]);
  data.entries = [
    { ...first, deal_id: "scope-flag", is_national_account: true },
    { ...first, deal_id: "scope-flag-off", is_national_account: false, workspace_kind: "national_account" },
    { ...first, deal_id: "scope-workspace", workspace_kind: "national_account" },
    { ...first, deal_id: "scope-account", account_client_id: "synthetic-account" },
    { ...first, deal_id: "scope-local" },
  ].map((row, i) => ({ ...row, commission_id: `00000000-0000-4000-8000-00000000000${i}` }));
  const national = Object.fromEntries(
    required(projectInvoices(data, { today })).map((row) => [row.deal_id, row.national]),
  );
  assert.deepEqual(national, {
    "scope-flag": true,
    "scope-flag-off": false,
    "scope-workspace": true,
    "scope-account": true,
    "scope-local": false,
  });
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

function errorField(error: unknown, key: string): unknown {
  return field(field(error, "payload"), key);
}

function dealId(entry: Partial<InvoiceEntry>): string {
  if (typeof entry.deal_id !== "string") throw new Error("Expected invoice deal ID");
  return entry.deal_id;
}

function required<T>(value: T): NonNullable<T> {
  if (value == null) throw new Error("Expected fixture value");
  return value;
}
