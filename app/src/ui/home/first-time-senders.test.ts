/// <reference types="node" />
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import type { FirstTimeSenderEmail, FirstTimeSenders } from "../../../../shared/first-time-senders.ts";

type SendersModule = typeof import("./first-time-senders.tsx");

const require = createRequire(import.meta.url);
// Query ships separate ESM and CommonJS builds; the CommonJS bundle below must see this same QueryClient context.
const query = require("@tanstack/react-query") as typeof import("@tanstack/react-query");
const { QueryClient, QueryClientProvider, notifyManager } = query;

const compiled = await build({
  entryPoints: [new URL("./first-time-senders.tsx", import.meta.url).pathname],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  packages: "external",
  jsx: "automatic",
  logLevel: "silent",
});
const output = compiled.outputFiles[0];
assert.ok(output);
const moduleBag: { exports: unknown } = { exports: {} };
new Function("require", "module", "exports", output.text)(createRequire(import.meta.url), moduleBag, moduleBag.exports);
// Built directly from app/src/ui/home/first-time-senders.tsx in this checkout.
const { FirstTimeSenders: Line, leadName, newSendersLine } = moduleBag.exports as SendersModule;

// eslint-disable-next-line no-restricted-syntax -- Query runs each notice once on a microtask instead of a timer, so answers settle before assertions.
notifyManager.setScheduler((callback) => queueMicrotask(callback));
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://app.example.invalid/" });
for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node"] as const) {
  Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true });
}
const { createRoot } = await import("react-dom/client");

const api = "/api/engine/home/first-time-senders";

function email(n: number, patch: Partial<FirstTimeSenderEmail> = {}): FirstTimeSenderEmail {
  return {
    message_id: `message-${n}@example.invalid`,
    sender: `sender${n}@example.invalid`,
    sender_name: `Sender ${n}`,
    subject: `Clinic space question ${n}`,
    preview: `We need about ${n},000 square feet.`,
    received_at: "2026-12-15T15:30:00.000Z",
    ...patch,
  };
}
const feed = (items: FirstTimeSenderEmail[]): FirstTimeSenders => ({ day: "2026-12-15", count: items.length, items });

type Call = { path: string; method: string; body: Record<string, unknown> | undefined };

async function flush(work: () => unknown = () => {}): Promise<void> {
  await act(async () => {
    await work();
    // Event-loop turns only, no clock: the answer, its body read and Query's notice settle.
    const turn = () => new Promise((resolve) => setImmediate(resolve));
    await turn();
    await turn();
    await turn();
    await turn();
  });
}

async function mount(answer: (call: Call) => { status: number; body: unknown }, readOnly = false) {
  const calls: Call[] = [];
  const request = async (path: string, init: RequestInit = {}) => {
    const call = {
      path,
      method: init.method ?? "GET",
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const reply = answer(call);
    return Response.json(reply.body, { status: reply.status });
  };
  const host = dom.window.document.createElement("div");
  dom.window.document.body.append(host);
  const queries = new QueryClient({
    // eslint-disable-next-line no-restricted-syntax -- Matches Home's client: a failed read stops after one attempt and schedules no retry timer.
    defaultOptions: { queries: { retry: false, gcTime: Number.POSITIVE_INFINITY } },
  });
  const root = createRoot(host);
  const element = createElement(Line, { show: true, phone: false, readOnly, request });
  await flush(() => root.render(createElement(QueryClientProvider, { client: queries }, element)));
  return {
    calls,
    text: () => host.textContent ?? "",
    all: (selector: string) => [...host.querySelectorAll<HTMLElement>(selector)],
    async click(selector: string) {
      const target = host.querySelector<HTMLElement>(selector);
      assert.ok(target, `${selector} is shown`);
      await flush(() => target.click());
    },
    async press(label: string, index = 0) {
      const target = [...host.querySelectorAll<HTMLButtonElement>("button")].filter(
        (control) => control.textContent === label,
      )[index];
      assert.ok(target, `${label} is shown`);
      await flush(() => target.click());
    },
    async unmount() {
      await flush(() => root.unmount());
      queries.clear();
      host.remove();
    },
  };
}

test("the line names the seven-day count and a lead starts from the sender's name", () => {
  assert.equal(newSendersLine(1), "1 email from new senders in the last 7 days");
  assert.equal(newSendersLine(4), "4 emails from new senders in the last 7 days");
  assert.equal(leadName({ sender: "pat@example.invalid", sender_name: " Pat Example " }), "Pat Example");
  assert.equal(leadName({ sender: "pat@example.invalid", sender_name: null }), "pat");
});

test("Home shows nothing when there are no recent new senders", async () => {
  const home = await mount(() => ({ status: 200, body: feed([]) }));
  assert.equal(home.text(), "");
  await home.unmount();
});

test("one quiet line opens the list, each email opens to its preview, and Not ours clears its sender", async () => {
  let items = [email(1), email(2)];
  const home = await mount(({ path, method, body }) => {
    if (method === "GET" && path === api) return { status: 200, body: feed(items) };
    if (path === `${api}/not-ours`) {
      assert.equal(body?.message_id, "message-2@example.invalid");
      assert.equal(typeof body?.idempotency_key, "string");
      items = [email(1)];
      return {
        status: 200,
        body: { message_id: body?.message_id, sender: "sender2@example.invalid", state: "not_ours", party_id: null },
      };
    }
    throw new Error(`unexpected ${method} ${path}`);
  });
  assert.equal(home.all(".home-handled-trigger").length, 1, "one line, not a card per email");
  assert.match(home.text(), /^2 emails from new senders in the last 7 days/);
  assert.equal(home.all("[hidden]").length, 1, "the list starts closed");
  await home.click(".home-handled-trigger");
  assert.equal(home.all("[hidden]").length, 0);
  assert.equal(home.all("li").length, 2);
  assert.match(home.text(), /We need about 2,000 square feet\./);
  assert.match(home.text(), /Sender 2 · sender2@example\.invalid/);
  await home.press("Not ours", 1);
  assert.equal(home.all("li").length, 1);
  assert.match(home.text(), /^1 email from new senders in the last 7 days/);
  await home.unmount();
});

test("Start a lead sends the edited name and links the new lead", async () => {
  let items = [email(3, { sender_name: null })];
  const home = await mount(({ path, method, body }) => {
    if (method === "GET" && path === api) return { status: 200, body: feed(items) };
    if (path === `${api}/lead`) {
      assert.equal(body?.name, "sender3");
      items = [];
      return {
        status: 201,
        body: { message_id: body?.message_id, sender: "sender3@example.invalid", state: "kept", party_id: "party-3" },
      };
    }
    throw new Error(`unexpected ${method} ${path}`);
  });
  await home.click(".home-handled-trigger");
  await home.press("Start a lead");
  assert.match(home.text(), /Lead started\. Open sender3/);
  assert.equal(home.all('a[href="/leads/party-3"]').length, 1);
  await home.unmount();
});

test("a known address is refused in plain words and the email stays", async () => {
  const home = await mount(({ path, method }) => {
    if (method === "GET" && path === api) return { status: 200, body: feed([email(4)]) };
    return { status: 409, body: { error: "sender_known" } };
  });
  await home.click(".home-handled-trigger");
  await home.press("Start a lead");
  assert.match(home.text(), /This address already belongs to a contact\./);
  assert.equal(home.all("li").length, 1);
  await home.unmount();
});

test("a read-only session sees the emails without decision controls", async () => {
  const home = await mount(() => ({ status: 200, body: feed([email(5)]) }), true);
  await home.click(".home-handled-trigger");
  assert.equal(home.all("li").length, 1);
  assert.equal(home.all("button").length, 1, "only the line itself");
  assert.equal(home.all("input").length, 0);
  await home.unmount();
});
