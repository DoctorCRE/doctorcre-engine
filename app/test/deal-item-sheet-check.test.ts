import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

type DealItemSheetModule = {
  mountDealItemSheet: (options: {
    document: Document;
    read: (deal: string) => Promise<unknown>;
    send: (key: string, request: { args: Record<string, unknown> }) => Promise<unknown>;
    refresh: () => unknown;
  }) => { open: (deal: string, item: string) => void; close: () => void; dispose: () => void };
};
const dealItemSheetModule: unknown = await import(import.meta.resolve("../src/ui/js/deal-item-sheet.ts"));
// The check types only the exports it exercises.
const { mountDealItemSheet } = dealItemSheetModule as DealItemSheetModule;

test("an open engine item without a version uses the unavailable item state", async () => {
  const { window } = new JSDOM("<body></body>");
  const { document } = window;
  window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  const item = { id: "example-item", title: "Review the floor plan", status: "open" };
  let version: number | undefined;
  const writes: unknown[] = [];
  const sheet = mountDealItemSheet({
    document,
    read: async () => ({
      items: [item],
      next_actions: [{ id: item.id, change_id: version }],
      next_deal_saves: true,
    }),
    send: async (_key, { args }) => {
      writes.push(args);
    },
    refresh() {},
  });

  sheet.open("example-deal", item.id);
  await Promise.resolve();
  assert.equal(required(document.querySelector('[role="status"]')).textContent, "Item unavailable.");
  assert.equal(document.querySelector("[data-complete-item]"), null);
  assert.deepEqual(writes, []);

  version = 0;
  required(document.querySelector<HTMLButtonElement>("[data-retry-item]")).click();
  await Promise.resolve();
  required(document.querySelector<HTMLButtonElement>("[data-complete-item]")).click();
  assert.deepEqual(writes, [{ deal: "example-deal", item_id: item.id, base_version: 0 }]);
});

test("a completion conflict reloads the item before it can be marked done", async () => {
  const { window } = new JSDOM("<body></body>");
  const { document } = window;
  window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  const item = { id: "checklist-item", title: "Review the sample checklist", status: "open" };
  const results = [{ status: "failed", code: "version_conflict" }, { status: "ok" }];
  const sheet = mountDealItemSheet({
    document,
    read: async () => ({ items: [item] }),
    send: async () => results.shift(),
    refresh() {},
  });
  const click = async (selector: string) => {
    required(document.querySelector<HTMLButtonElement>(selector)).click();
    await Promise.resolve();
    await Promise.resolve();
  };
  sheet.open("sample-deal", item.id);
  await Promise.resolve();
  await click("[data-complete-item]");
  assert.equal(document.querySelector("[data-complete-item]"), null);
  assert.equal(required(document.querySelector("[data-retry-item]")).textContent, "Reload item");
  await click("[data-retry-item]");
  await click("[data-complete-item]");
  assert.equal(required(document.querySelector("[data-item-status]")).textContent, "Item marked done");
});

function required<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
  return value;
}
