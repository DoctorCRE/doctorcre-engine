import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { JSDOM } from "jsdom";
import { type InvoiceSnapshot, invoiceTrackerFixture } from "../src/ui/js/invoice-tracker-fixture.ts";
import { openDom } from "./jsdom-harness.ts";
import { moduleExports, required } from "./test-values.ts";

type DealRead = { deal?: { client_name?: unknown } };
type InvoiceClient = {
  getInvoiceTracker(): Promise<InvoiceSnapshot>;
  markInvoicePaid(): Promise<unknown>;
  getDeal(deal: string): Promise<DealRead>;
};
const { mountInvoiceTracker } = moduleExports<{
  mountInvoiceTracker(options: {
    document: Document;
    window: JSDOM["window"];
    client: InvoiceClient;
    today(): string;
  }): { ready: Promise<unknown>; refresh(): Promise<unknown>; dispose(): void };
}>(await import("../src/ui/js/invoice-tracker.ts"), { mountInvoiceTracker: "function" });

const today = "2026-10-02";
const turn = () => new Promise((resolve) => setImmediate(resolve));

async function mount(payload: InvoiceSnapshot, getDeal: (deal: string) => Promise<DealRead>) {
  const dom = openDom(await readFile(new URL("../invoices.html", import.meta.url), "utf8"), {
    url: "https://example.test/invoices",
    pretendToBeVisual: true,
  });
  const d = dom.window.document;
  const deals: string[] = [];
  globalThis.document = d;
  const app = mountInvoiceTracker({
    document: d,
    window: dom.window,
    client: {
      getInvoiceTracker: async () => structuredClone(payload),
      markInvoicePaid: async () => ({}),
      getDeal: (deal) => {
        deals.push(deal);
        return getDeal(deal);
      },
    },
    today: () => today,
  });
  await app.ready;
  const client = () => required(d.getElementById("invoiceClient"));
  return {
    app,
    deals,
    select(name: string) {
      const row = [...d.querySelectorAll<HTMLElement>("[data-invoice]")].find((node) =>
        node.textContent?.includes(name),
      );
      required(row).click();
    },
    shown: () => (client().hidden ? null : client().textContent),
    close() {
      app.dispose();
      Reflect.deleteProperty(globalThis, "document");
    },
  };
}

test("ledger client names show on every selected invoice without a deal read", async () => {
  const payload = invoiceTrackerFixture(today);
  required(payload.entries[1]).client_name = null;
  const page = await mount(payload, async () => ({ deal: { client_name: "Demo Deal Read Client" } }));
  try {
    for (const [row, name] of [
      ["Demo Harbor Renewal", "Demo Client 1"],
      ["Demo Oak Purchase", null],
      ["Demo Cedar Expansion", "Demo Client 4"],
    ] as const) {
      page.select(row);
      assert.equal(page.shown(), name, row);
    }
    assert.deepEqual(page.deals, []);
  } finally {
    page.close();
  }
});

test("a refreshed ledger with client names wins over an older Engine's pending deal read", async () => {
  const payload = invoiceTrackerFixture(today);
  const names = payload.entries.map((entry) => entry.client_name);
  for (const entry of payload.entries) delete entry.client_name;
  const dealRead = Promise.withResolvers<DealRead>();
  const page = await mount(payload, () => dealRead.promise);
  try {
    page.select("Demo Harbor Renewal");
    assert.deepEqual(page.deals, ["demo-invoice-deal-1"]);
    for (const [n, entry] of payload.entries.entries()) entry.client_name = names[n] ?? null;
    await page.app.refresh();
    assert.equal(page.shown(), "Demo Client 1");
    dealRead.resolve({ deal: { client_name: "Demo Deal Read Client" } });
    await dealRead.promise;
    await turn();
    assert.equal(page.shown(), "Demo Client 1");
  } finally {
    page.close();
  }
});

test("an older Engine's ledger clears the previous client while the next deal read is pending", async () => {
  const payload = invoiceTrackerFixture(today);
  for (const entry of payload.entries) delete entry.client_name;
  const reads = new Map<string, PromiseWithResolvers<DealRead>>();
  const page = await mount(payload, (deal) => {
    const read = Promise.withResolvers<DealRead>();
    reads.set(deal, read);
    return read.promise;
  });
  try {
    page.select("Demo Harbor Renewal");
    const first = required(reads.get("demo-invoice-deal-1"));
    first.resolve({ deal: { client_name: "Demo Deal Read Client" } });
    await first.promise;
    await turn();
    assert.equal(page.shown(), "Demo Deal Read Client");
    page.select("Demo Oak Purchase");
    assert.deepEqual(page.deals, ["demo-invoice-deal-1", "demo-invoice-deal-2"]);
    assert.equal(page.shown(), null);
  } finally {
    page.close();
  }
});
