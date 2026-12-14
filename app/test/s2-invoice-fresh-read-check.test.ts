import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { JSDOM } from "jsdom";
import { invoiceTrackerFixture } from "../js/invoice-tracker-fixture.js";

type Payment = { base_version: number | null; commission_id: string; received_on: string; idempotency_key: string };
type InvoiceClient = {
  mode: string;
  getInvoiceTracker(): Promise<ReturnType<typeof invoiceTrackerFixture>>;
  markInvoicePaid(args: Payment): Promise<unknown>;
};

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

type InvoiceTrackerModule = {
  mountInvoiceTracker: (options: {
    document: Document;
    window: JSDOM["window"];
    client: InvoiceClient;
    today(): string;
  }) => { ready: Promise<unknown>; refresh(): Promise<unknown>; dispose(): void };
};
function isInvoiceTrackerModule(value: unknown): value is InvoiceTrackerModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "mountInvoiceTracker" in value &&
    typeof value.mountInvoiceTracker === "function"
  );
}
const invoiceTrackerModule: unknown = await import(import.meta.resolve("../js/invoice-tracker.js"));
if (!isInvoiceTrackerModule(invoiceTrackerModule))
  throw new Error("Missing expected exports from ../js/invoice-tracker.js");
const { mountInvoiceTracker } = invoiceTrackerModule;

type JsdomHarnessModule = {
  openDom: (html: string, options: ConstructorParameters<typeof JSDOM>[1]) => JSDOM;
};
function isJsdomHarnessModule(value: unknown): value is JsdomHarnessModule {
  return typeof value === "object" && value !== null && "openDom" in value && typeof value.openDom === "function";
}
const jsdomHarnessModule: unknown = await import(import.meta.resolve("./jsdom-harness.mjs"));
if (!isJsdomHarnessModule(jsdomHarnessModule)) throw new Error("Missing expected exports from ./jsdom-harness.mjs");
const { openDom } = jsdomHarnessModule;
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function setup() {
  const dom = openDom(await readFile(new URL("../invoices.html", import.meta.url), "utf8"), {
      url: "https://example.test/invoices",
      pretendToBeVisual: true,
    }),
    w = dom.window,
    d = w.document;
  const payload = invoiceTrackerFixture("2026-10-02");
  let reads = 0,
    writes: Payment[] = [];
  const client: InvoiceClient = {
    mode: "fixture",
    getInvoiceTracker: async () => {
      reads++;
      return structuredClone(payload);
    },
    markInvoicePaid: async (args) => {
      writes.push(structuredClone(args));
      throw new Error("lost reply");
    },
  };
  globalThis.document = d;
  const app = mountInvoiceTracker({ document: d, window: w, client, today: () => "2026-10-02" });
  await app.ready;
  const selected = required(d.querySelector<HTMLElement>("[data-invoice]")).dataset.invoice;
  required(d.querySelector<HTMLElement>("[data-invoice]")).click();
  required(d.getElementById("openInvoicePayment")).click();
  return {
    dom,
    w,
    d,
    payload,
    app,
    writes,
    row: required(payload.entries.find((row) => row.commission_id === selected)),
    get reads() {
      return reads;
    },
    submit: async () => {
      required(d.getElementById("invoicePayment")).dispatchEvent(new w.Event("submit", { cancelable: true }));
      await tick();
    },
  };
}
test("S2 changed invoice is reread and displayed before another payment intent is allowed", async () => {
  const s = await setup();
  try {
    s.row.base_version = Number(s.row.base_version) + 1;
    s.row.gross_amount = "13000";
    await s.submit();
    assert.equal(s.writes.length, 0);
    assert.ok(s.reads >= 2);
    assert.match(required(required(s.d.getElementById("invoicePaymentNotice")).textContent), /changed.*review/i);
    await s.submit();
    assert.equal(s.writes.length, 1);
    assert.equal(required(s.writes[0]).base_version, 2);
  } finally {
    s.app.dispose();
    Reflect.deleteProperty(globalThis, "document");
  }
});
test("S2 payment retry preserves the original base and key even after a newer read", async () => {
  const s = await setup();
  try {
    await s.submit();
    assert.equal(s.writes.length, 1);
    assert.ok(s.reads >= 3, "initial read, pre-submit read, reconciliation read");
    s.row.base_version = Number(s.row.base_version) + 1;
    await s.app.refresh();
    const reads = s.reads;
    await s.submit();
    assert.deepEqual(s.writes[1], s.writes[0]);
    assert.equal(s.reads, reads + 1, "only reconciliation reads on retry");
  } finally {
    s.app.dispose();
    Reflect.deleteProperty(globalThis, "document");
  }
});
