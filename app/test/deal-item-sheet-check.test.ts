import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

type DealItemSheetModule = {
  mountDealItemSheet: (options: {
    document: Document;
    read: (deal: string) => Promise<unknown>;
    send: (key: string, request: { args: Record<string, unknown> }) => Promise<unknown>;
    refresh: () => unknown;
    textDraft?: (deal: string, itemId: string) => ReturnType<typeof privateTextDraft>;
  }) => { open: (deal: string, item: string) => void; close: () => void; dispose: () => void };
};
const dealItemSheetModule: unknown = await import(import.meta.resolve("../js/deal-item-sheet.js"));
// The legacy deal-item-sheet.js module has no types for these exports.
const { mountDealItemSheet } = dealItemSheetModule as DealItemSheetModule;

type PrivateSessionModule = {
  privateTextDraft: (
    window: Pick<Window, "sessionStorage">,
    actor: string,
    ...scope: string[]
  ) => { get: () => string; set: (value: string) => void; clear: () => void };
};
const privateSessionModule: unknown = await import(import.meta.resolve("../src/ui/js/private-session.ts"));
// The legacy private-session.js module has no types for these exports.
const { privateTextDraft } = privateSessionModule as PrivateSessionModule;

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test("Tell Dr. CRE keeps the draft and does not submit", async () => {
  const { window } = new JSDOM("<body></body>");
  const { document } = window;
  window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  let writes = 0;
  const sheet = mountDealItemSheet({
    document,
    read: async () => ({
      items: [{ id: "demo", title: "Demo", status: "open", bullets: [{ kind: "status", text: "Earlier history" }] }],
    }),
    send: async () => {
      writes++;
    },
    refresh() {},
  });
  sheet.open("deal", "demo");
  await tick();
  const input = document.querySelector("textarea");
  required(input).value = "Synthetic draft";
  assert.equal(required(document.querySelector<HTMLButtonElement>('[type="submit"]')).disabled, true);
  assert.match(
    required(required(document.querySelector("form")).textContent),
    /Not submitted\. This control cannot send a request to Dr\. CRE\./,
  );
  required(document.querySelector("form")).dispatchEvent(
    new window.Event("submit", { bubbles: true, cancelable: true }),
  );
  await tick();
  assert.equal(required(input).value, "Synthetic draft");
  assert.equal(writes, 0);
  assert.match(document.body.textContent, /Earlier history/);
});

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

test("deal item text stays with its item and clears on cancel or confirmed completion", async () => {
  const { window } = new JSDOM("<body></body>", { url: "https://app.example.test/deals" });
  const { document } = window;
  window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new window.Event("close"));
  };
  const item = { id: "checklist-item", title: "Review the sample checklist", status: "open" };
  const text = "Check the sample plan before replying.";
  const draft = () => document.querySelector("textarea");
  let result: { status: string; code?: string } = { status: "failed", code: "version_conflict" };
  let sheet: ReturnType<typeof mountDealItemSheet> | undefined;
  function mount() {
    document.body.replaceChildren();
    sheet = mountDealItemSheet({
      document,
      read: async () => ({ items: [item, { ...item, id: "other-item" }] }),
      send: async () => result,
      refresh() {},
      textDraft: (deal, itemId) => privateTextDraft(window, "joe", "deal-item", deal, itemId),
    });
  }
  async function open(deal: string, itemId = item.id) {
    required(sheet).open(deal, itemId);
    await Promise.resolve();
  }
  function type() {
    required(draft()).value = text;
    required(draft()).dispatchEvent(new window.Event("input", { bubbles: true }));
  }

  mount();
  await open("sample-deal");
  type();
  mount();
  await open("other-deal");
  assert.equal(required(draft()).value, "");
  await open("sample-deal", "other-item");
  assert.equal(required(draft()).value, "");
  await open("sample-deal");
  assert.equal(required(draft()).value, text);

  required(document.querySelector<HTMLButtonElement>("[data-close-item]")).click();
  await open("sample-deal");
  assert.equal(required(draft()).value, "");

  type();
  required(document.querySelector<HTMLButtonElement>("[data-complete-item]")).click();
  await Promise.resolve();
  required(document.querySelector<HTMLButtonElement>("[data-retry-item]")).click();
  await Promise.resolve();
  assert.equal(required(draft()).value, text);

  result = { status: "ok" };
  required(document.querySelector<HTMLButtonElement>("[data-complete-item]")).click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(required(draft()).value, "");
  mount();
  await open("sample-deal");
  assert.equal(required(draft()).value, "");
});

function required<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
  return value;
}
