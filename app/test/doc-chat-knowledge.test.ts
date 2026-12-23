import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import { act, type ComponentType, createElement, type ReactElement, useState } from "react";
import type { z } from "zod";

type KnowledgeRow = Record<string, string | null | undefined>;
type KnowledgeStatus = "draft" | "approved" | "reference";
type KnowledgeReceipt = ReturnType<typeof receiptFor>;
type CardProps = {
  turnId: string;
  proposal: Omit<typeof proposal, "knowledge_kind"> & { knowledge_kind: "company_rule" | "lesson" };
  storage: ReturnType<typeof storageWith>;
  docFetch: <T>(
    path: string,
    schema: z.ZodType<T>,
    options?: { body?: object; signal?: AbortSignal; boundRead?: boolean },
  ) => Promise<T>;
  primaryClass: string;
  onSaved: (result: KnowledgeReceipt) => void;
  onReload: () => void;
};
type KnowledgeComponents = {
  KnowledgeDraftCard: ComponentType<CardProps>;
  KnowledgeRows: ComponentType<{
    field: "scopes" | "sources";
    rows: KnowledgeRow[];
    invalid: (path: string) => boolean;
    onChange: (rows: KnowledgeRow[]) => void;
  }>;
  SavedKnowledgeDraft: ComponentType<{ receipt: KnowledgeReceipt; storage: CardProps["storage"] }>;
};

const uiSource = new URL("../src/ui/", import.meta.url).href;
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(uiSource) && specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) {
      const base = new URL(specifier, context.parentURL);
      for (const ext of [".tsx", ".ts"]) {
        const candidate = new URL(`${base.href}${ext}`);
        if (existsSync(candidate)) return { url: candidate.href, shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.startsWith(uiSource) || !url.endsWith(".tsx")) return next(url, context);
    return {
      format: "module",
      source: transformSync(readFileSync(new URL(url), "utf8"), { loader: "tsx", jsx: "automatic" }).code,
      shortCircuit: true,
    };
  },
});

const { window } = new JSDOM("<main></main>");
Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true });
const { createRoot } = await import("react-dom/client");
const require = createRequire(import.meta.url);
const {
  KnowledgeDraftCard,
  KnowledgeRows,
  SavedKnowledgeDraft,
}: KnowledgeComponents = require("../src/ui/doc-chat-knowledge.tsx");
const {
  DocRequestFailed,
}: { DocRequestFailed: new (status: number, payload: unknown) => Error } = require("../src/ui/doc-email-card.tsx");
test.after(() => {
  window.close();
  hook.deregister();
});

const turnId = "00000000-0000-4000-8000-000000000001";
const itemId = "00000000-0000-4000-8000-000000000002";
const href = `/knowledge?item=${itemId}&version=2`;
const proposal = {
  kind: "knowledge_draft" as const,
  knowledge_kind: "company_rule" as const,
  revision: { title: "Review example plans", notes: "Check the proposed layout.", amount: 10 },
  scopes: [{ deal_kind: "example_deal" }],
  sources: [{ locator: "Example briefing" }],
  topics: ["site_review"],
  gate_on: ["advisory"],
};

function storageWith(text = "") {
  return {
    read: () => text,
    write(next: string) {
      text = next;
    },
  };
}

function receiptFor(status: KnowledgeStatus) {
  return {
    kind: "knowledge_draft",
    action: status === "draft" ? "save_draft" : "approve_live",
    status,
    item_id: itemId,
    version: 2,
    href,
  };
}

async function mount(t: TestContext, child: ReactElement) {
  const host = window.document.querySelector("main");
  assert.ok(host);
  const root = createRoot(host);
  t.after(() => act(() => root.unmount()));
  const render = (element: ReactElement) => act(async () => root.render(element));
  await render(child);
  return { host, render };
}

function button(host: Element, name: string) {
  const result = [...host.querySelectorAll("button")].find((entry) => entry.textContent === name);
  assert.ok(result, `Missing button ${name}`);
  return result;
}

function field(host: Element, name: string) {
  const label = [...host.querySelectorAll("label")].find((entry) => entry.firstChild?.textContent === name);
  const input = label?.querySelector("input, textarea");
  assert.ok(input instanceof window.HTMLInputElement || input instanceof window.HTMLTextAreaElement, name);
  return input;
}

async function edit(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set;
  assert.ok(setter);
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}

function RowsEditor({ kind, path, initial }: { kind: "scopes" | "sources"; path: string; initial: string }) {
  const [rows, setRows] = useState<KnowledgeRow[]>([{ [path]: initial }]);
  return createElement(KnowledgeRows, {
    field: kind,
    rows,
    invalid: (name) => name === `${kind}.1.${path}`,
    onChange: setRows,
  });
}

for (const { kind, singular, label, path, initial } of [
  { kind: "scopes", singular: "scope", label: "Deal kind", path: "deal_kind", initial: "example_deal" },
  { kind: "sources", singular: "source", label: "Source name or link", path: "locator", initial: "Example briefing" },
] as const) {
  test(`KnowledgeRows adds, edits and removes ${kind} while retaining the other row`, async (t) => {
    const { host } = await mount(t, createElement(RowsEditor, { kind, path, initial }));
    assert.equal(field(host, label).value, initial);
    assert.equal(field(host, label).getAttribute("aria-invalid"), null);
    await act(async () => button(host, `Add ${singular}`).click());
    const secondRow = host.querySelectorAll("fieldset")[1];
    assert.ok(secondRow);
    assert.equal(host.querySelector("details")?.open, true);
    assert.match(host.querySelector("summary")?.textContent ?? "", /\(2\)$/);
    const second = field(secondRow, label);
    assert.equal(second.value, "");
    assert.equal(second.getAttribute("aria-invalid"), "true");
    await edit(second, "edited_value");
    await act(async () => button(host, `Remove ${singular} 1`).click());
    assert.ok(host.querySelector("fieldset") === secondRow, "The remaining row keeps its DOM identity");
    assert.equal(host.querySelectorAll("fieldset").length, 1);
    assert.equal(field(host, label).value, "edited_value");
    assert.equal(field(host, label).getAttribute("aria-invalid"), null);
    await edit(second, "");
    assert.equal(field(host, label).value, "");
    await act(async () => button(host, `Remove ${singular} 1`).click());
    assert.equal(host.querySelector("details")?.open, false);
  });
}

async function mountCard(t: TestContext, options: Partial<CardProps> = {}) {
  const storage = storageWith();
  const props: CardProps = {
    turnId,
    proposal,
    storage,
    primaryClass: "v2-btn v2-btn--primary",
    docFetch: async () => assert.fail("Unexpected Knowledge request"),
    onSaved: () => assert.fail("Unexpected Knowledge receipt"),
    onReload: () => assert.fail("Unexpected chat reload"),
    ...options,
  };
  const view = await mount(t, createElement(KnowledgeDraftCard, props));
  return {
    ...view,
    storage: props.storage,
    async reopen() {
      await view.render(createElement(KnowledgeDraftCard, { ...props, key: "reopened" }));
    },
    async click(name: string) {
      await act(async () => button(view.host, name).click());
    },
  };
}

test("KnowledgeDraftCard starts with the proposal and restores edits after remount", async (t) => {
  const { host, storage, reopen, click } = await mountCard(t);
  assert.equal(field(host, "Title").value, proposal.revision.title);
  assert.equal(field(host, "Notes").value, proposal.revision.notes);
  assert.equal(field(host, "Amount").value, "10");
  assert.equal(storage.read(), "");
  await edit(field(host, "Title"), "Review the revised layout");
  await edit(field(host, "Source name or link"), "Revised example briefing");
  await click("Not now");
  assert.match(host.textContent ?? "", /Not now · Knowledge draft · Company rule/);
  await click("Review");
  await reopen();
  assert.equal(field(host, "Title").value, "Review the revised layout");
  assert.equal(field(host, "Source name or link").value, "Revised example briefing");
  assert.equal(field(host, "Notes").value, proposal.revision.notes);
});

for (const { status, kind, action, name } of [
  { status: "draft", kind: "company_rule", action: "save_draft", name: "Save draft for review" },
  { status: "approved", kind: "company_rule", action: "approve_live", name: "Approve live now" },
  { status: "reference", kind: "lesson", action: "approve_live", name: "Approve live now" },
] as const) {
  test(`KnowledgeDraftCard submits the selected action and delivers the ${status} receipt`, async (t) => {
    const expected = receiptFor(status);
    const delivered: KnowledgeReceipt[] = [];
    const storage = storageWith();
    const calls: object[] = [];
    const { host, click } = await mountCard(t, {
      proposal: { ...proposal, knowledge_kind: kind },
      storage,
      docFetch: async (path, schema, options) => {
        assert.equal(path, `/turns/${turnId}/confirmation`);
        assert.ok(options?.body && options.signal && !options.signal.aborted);
        assert.deepEqual(JSON.parse(storage.read()), { state: "submitted", command: options.body });
        calls.push(options.body);
        return schema.parse({ result: expected });
      },
      onSaved: (receipt) => delivered.push(receipt),
    });
    if (kind === "lesson") assert.match(host.textContent ?? "", /saves this lesson as a historical reference/);
    await edit(field(host, "Amount"), "-1.5");
    await click(name);
    assert.deepEqual(calls, [
      { action, idempotency_key: assertIdempotencyKey(calls[0]), edits: { revision: { amount: -1.5 } } },
    ]);
    assert.deepEqual(delivered, [expected]);
  });
}

function assertIdempotencyKey(body: object | undefined) {
  assert.ok(body && "idempotency_key" in body && typeof body.idempotency_key === "string");
  assert.match(body.idempotency_key, /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i);
  return body.idempotency_key;
}

test("KnowledgeDraftCard labels the invalid field, keeps the edits and uses a fresh key after correction", async (t) => {
  const calls: object[] = [];
  const { host, click } = await mountCard(t, {
    docFetch: async (_path, schema, options) => {
      assert.ok(options?.body);
      calls.push(options.body);
      if (calls.length === 1) throw new DocRequestFailed(422, { error: "invalid_request", fields: ["edits"] });
      return schema.parse({ result: receiptFor("draft") });
    },
    onSaved: () => {},
  });
  const title = field(host, "Title");
  await edit(title, " ");
  await click("Save draft for review");
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /Check your edits and try again\. Title/);
  assert.equal(title.getAttribute("aria-invalid"), "true");
  assert.equal(field(host, "Notes").getAttribute("aria-invalid"), null);
  assert.equal(title.value, " ");
  await edit(title, "Corrected example plan");
  await click("Save draft for review");
  assert.notEqual(assertIdempotencyKey(calls[0]), assertIdempotencyKey(calls[1]));
  assert.equal(title.getAttribute("aria-invalid"), null);
});

test("KnowledgeDraftCard freezes the request through a remount and retries with the same key and edits", async (t) => {
  const calls: object[] = [];
  const delivered: KnowledgeReceipt[] = [];
  const saved = receiptFor("draft");
  const { host, reopen, click } = await mountCard(t, {
    docFetch: async (_path, schema, options) => {
      assert.ok(options?.body);
      calls.push(options.body);
      if (calls.length === 1) throw new DocRequestFailed(503, {});
      return schema.parse({ result: saved });
    },
    onSaved: (receipt) => delivered.push(receipt),
  });
  await edit(field(host, "Title"), "Keep this title on retry");
  await click("Save draft for review");
  await reopen();
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /Retry the same request or reload the chat/);
  assert.equal(host.querySelector<HTMLFieldSetElement>("section > fieldset")?.disabled, true);
  assert.equal(field(host, "Title").value, "Keep this title on retry");
  await click("Retry");
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], calls[0]);
  assert.deepEqual(delivered, [saved]);
});

test("KnowledgeDraftCard reconciles a conflict by preserving the edits before reloading", async (t) => {
  const storage = storageWith();
  let reloaded = false;
  const { host, click, reopen } = await mountCard(t, {
    storage,
    docFetch: async () => {
      throw new DocRequestFailed(409, { error: "version_conflict" });
    },
    onReload: () => {
      assert.deepEqual(JSON.parse(storage.read()), {
        state: "editing",
        edits: { revision: { title: "Keep this edit" } },
      });
      reloaded = true;
    },
  });
  await edit(field(host, "Title"), "Keep this edit");
  await click("Approve live now");
  await reopen();
  assert.match(
    host.querySelector('[role="alert"]')?.textContent ?? "",
    /Knowledge changed before the draft could save/,
  );
  assert.deepEqual(
    [...host.querySelectorAll(".doc-chat__knowledge-actions button")].map((entry) => entry.textContent),
    ["Reload chat"],
  );
  await click("Reload chat");
  assert.equal(reloaded, true);
});

test("KnowledgeDraftCard keeps the draft editable if the confirmation cannot be stored", async (t) => {
  const { host, click } = await mountCard(t, { storage: { read: () => "", write: () => {} } });
  await click("Save draft for review");
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /couldn’t store this confirmation for retry/);
  assert.equal(button(host, "Save draft for review").disabled, false);
  assert.equal(host.querySelector<HTMLFieldSetElement>("section > fieldset")?.disabled, false);
});

for (const [status, label] of [
  ["draft", "Saved as draft"],
  ["approved", "Approved live"],
  ["reference", "Saved as historical reference"],
] as const) {
  test(`SavedKnowledgeDraft clears storage and links the ${status} revision`, async (t) => {
    const command = { action: receiptFor(status).action, idempotency_key: turnId };
    const storage = storageWith(JSON.stringify({ state: "submitted", command }));
    const { host } = await mount(t, createElement(SavedKnowledgeDraft, { receipt: receiptFor(status), storage }));
    assert.equal(storage.read(), "");
    assert.equal(
      host.querySelector(".doc-chat__saved[data-tone=ok]")?.textContent,
      `${label} · Open Knowledge revision`,
    );
    assert.equal(host.querySelector("a")?.getAttribute("href"), href);
  });
}
