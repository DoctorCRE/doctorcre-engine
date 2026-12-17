import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { notifyManager } from "@tanstack/react-query";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import { act, type ComponentProps, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { WatchChoice, WatchItem } from "../../shared/doc-watches.ts";

const moduleUrl = new URL("../src/ui/doc-watches.tsx", import.meta.url);
const hook = registerHooks({
  load(url, context, next) {
    if (url !== moduleUrl.href) return next(url, context);
    return {
      format: "module",
      source: transformSync(readFileSync(moduleUrl, "utf8"), { loader: "tsx", jsx: "automatic" }).code,
      shortCircuit: true,
    };
  },
});
const { DocWatches } = await import("../src/ui/doc-watches.tsx");
hook.deregister();
notifyManager.setScheduler(queueMicrotask);

const legacy = "/api/engine/doc/watches";
const expanded = `${legacy}?view=decisions`;
const choose = `${expanded}&choose=1`;
const command = "/api/engine/doc/deal-decisions/watch";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const basis = "a".repeat(64);
const deal = id(1);
type FixtureChoice = Omit<WatchChoice, "kind"> & { kind: "stalled" | "deadline" | "thread"; basis?: string };
type FixtureItem = Omit<WatchItem, "choice"> & { choice: FixtureChoice | null };

const stalled: FixtureChoice = {
  kind: "stalled",
  key: `stalled:${deal}`,
  title: "Sample stalled deal",
  source: "No activity for 14 days",
  href: `/deals?deal=${deal}`,
  scope: [deal],
  basis,
};
const deadline: FixtureChoice = {
  ...stalled,
  kind: "deadline",
  key: `deadline:${deal}:${id(2)}`,
  title: "Sample deadline",
  source: "Late by 2 days",
};
const thread: FixtureChoice = {
  kind: "thread",
  key: `thread:${id(3)}`,
  title: "Sample mail thread",
  source: "Mailbox thread",
  href: `/doc-chats?email=${id(3)}`,
  scope: [id(3)],
};
const item = (n: number, choice: FixtureChoice | null): FixtureItem => ({
  id: id(n),
  version: 4,
  state: "ready",
  choice,
  summary: "Review the next step",
  draft: null,
  note: null,
  stale: false,
  checked: null,
  snoozed: null,
  docOnly: false,
  history: [],
});

async function mount(
  t: TestContext,
  props: Omit<ComponentProps<typeof DocWatches>, "request"> = {},
  items = [item(4, stalled), item(5, thread)],
) {
  const { window } = new JSDOM("<main></main>");
  const host = window.document.body;
  const root = createRoot(host);
  const globals = {
    window,
    document: window.document,
    CustomEvent: window.CustomEvent,
    FormData: window.FormData,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.assign(globalThis, globals);
  window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  t.after(async () => {
    await act(async () => root.unmount());
    window.close();
    for (const [key, value] of previous) {
      if (value) Object.defineProperty(globalThis, key, value);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  const reads: string[] = [];
  const writes: { path: string; body: string }[] = [];
  const fixture = {
    items,
    choices: [stalled, deadline, thread],
    status: 200,
    write: () => Response.json({ ok: true }),
  };
  const request = async (path: string, init: RequestInit) => {
    if (init.method === "POST") {
      writes.push({ path, body: String(init.body) });
      return fixture.write();
    }
    reads.push(path);
    return Response.json(
      { items: fixture.items, choices: path.includes("choose=1") ? fixture.choices : [] },
      { status: fixture.status },
    );
  };
  const render = (next = props) => act(async () => root.render(createElement(DocWatches, { ...next, request })));
  const click = (label: string, within: ParentNode = host) =>
    act(async () => {
      const button = [...within.querySelectorAll("button")].find((button) => button.textContent?.trim() === label);
      assert.ok(button, `Missing button: ${label}`);
      assert.equal(button.matches(":disabled"), false, `Disabled button: ${label}`);
      button.click();
    });
  const select = (value: string) =>
    act(async () => {
      const picker = host.querySelector("select");
      assert.ok(picker);
      picker.value = value;
      picker.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
  const openControls = (within: ParentNode = host) =>
    act(async () => {
      const summary = [...within.querySelectorAll("summary")].find(
        (summary) => summary.textContent === "Activity and controls" || summary.textContent === "Watch controls",
      );
      assert.ok(summary);
      summary.click();
    });
  await render();
  return { host, fixture, reads, writes, click, select, render, openControls };
}

const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
function expectWrite(
  writes: { path: string; body: string }[],
  target: string,
  action: string,
  watch: { id: string; version: number } | null,
) {
  const write = writes.at(-1);
  assert.ok(write);
  assert.equal(write.path, command);
  const body = JSON.parse(write.body);
  assert.match(body.idempotency_key, uuidV4);
  assert.deepEqual(body, { idempotency_key: body.idempotency_key, target, basis, action, watch });
  return body.idempotency_key;
}

test("Doc reads expanded watches and only asks for choices when opened", async (t) => {
  const { host, reads, click } = await mount(t);
  assert.deepEqual(reads, [expanded]);
  await click("Ready for reviewSample stalled deal · Review the next step");
  assert.deepEqual(reads, [expanded, choose]);
  assert.match(host.querySelector("article")?.textContent ?? "", /Sample stalled deal/u);
  assert.match(host.querySelector("select")?.textContent ?? "", /Deadline · Sample deadline · Late by 2 days/u);
  assert.match(host.textContent, /Sample mail thread/u);
});

test("Home skips covered watch IDs in the highlight and Doc still shows them", async (t) => {
  const { host, render } = await mount(t, { home: true, coveredWatchIds: new Set([id(4)]) });
  assert.match(host.querySelector(".watch-launch")?.textContent ?? "", /Sample mail thread/u);
  await render({ home: true, coveredWatchIds: [id(4), id(5)] });
  assert.equal(host.querySelector(".watch-launch"), null);
  await render({ coveredWatchIds: [id(4)] });
  assert.match(host.querySelector(".watch-launch")?.textContent ?? "", /Sample stalled deal/u);
});

const launchCases: [string, Omit<ComponentProps<typeof DocWatches>, "request">, FixtureItem[], string | null][] = [
  ["no watch and no record in view", {}, [], null],
  ["a record in view", { scope: deal }, [], "Watch thisAsk Doc to keep track"],
  ["a Home move", { move: true }, [], "Watch thisAsk Doc to keep track"],
  ["a saved watch", {}, [{ ...item(4, stalled), state: "paused" }], "Watch this1 private watch"],
];
for (const [name, props, items, expected] of launchCases)
  test(`Doc's Watch this launcher with ${name}`, async (t) => {
    const { host } = await mount(t, props, items);
    assert.equal(host.querySelector(".watch-launch")?.textContent ?? null, expected);
  });

test("a deadline can be snoozed as its first control", async (t) => {
  const { click, writes, openControls } = await mount(t, { move: true });
  await click("Watch thisAsk Doc to keep track");
  await openControls();
  await click("Snooze 1 hour");
  expectWrite(writes, deadline.key, "snooze", null);
});

test("an ended decision watch can be started again explicitly", async (t) => {
  const { host, click, writes, fixture } = await mount(t, { move: true });
  fixture.items = [{ ...item(6, deadline), state: "ended" }];
  fixture.choices = [deadline];
  await click("Watch thisAsk Doc to keep track");
  assert.doesNotMatch(host.textContent, /Pause|Snooze 1 hour|Doc only/u);
  await click("Start watching");
  expectWrite(writes, deadline.key, "create", null);
});

test("saved decision controls use the visible ID and version, and legacy controls stay unkeyed", async (t) => {
  const { host, click, fixture, writes, openControls } = await mount(t, { move: true });
  await click("Watch thisAsk Doc to keep track");
  const original = item(4, stalled);
  const [card, legacyCard] = host.querySelectorAll("article");
  assert.ok(card && legacyCard);
  await openControls(card);
  await openControls(legacyCard);
  await click("Pause", card);
  const pause = expectWrite(writes, stalled.key, "pause", { id: original.id, version: 4 });
  fixture.items = [{ ...original, state: "paused", version: 5 }, item(5, thread)];
  await click("Refresh");
  await click("Resume", card);
  assert.notEqual(expectWrite(writes, stalled.key, "resume", { id: original.id, version: 5 }), pause);
  fixture.items = [original, item(5, thread)];
  await click("Refresh");
  await click("Snooze 1 hour", card);
  expectWrite(writes, stalled.key, "snooze", { id: original.id, version: 4 });
  await click("Doc only", card);
  expectWrite(writes, stalled.key, "delivery", { id: original.id, version: 4 });
  await click("End watch", card);
  await click("End and keep saved drafts", card);
  expectWrite(writes, stalled.key, "end", { id: original.id, version: 4 });
  await click("Pause", legacyCard);
  assert.deepEqual(writes.at(-1), { path: legacy, body: JSON.stringify({ id: id(5), version: 4, action: "pause" }) });
});

test("retry repeats the frozen request after the watch refreshes; changed intent gets a fresh key", async (t) => {
  const { host, click, fixture, writes, openControls } = await mount(t, { move: true });
  await click("Watch thisAsk Doc to keep track");
  const card = host.querySelector("article");
  assert.ok(card);
  await openControls(card);
  fixture.write = () => {
    fixture.items = [{ ...item(4, stalled), version: 5, state: "paused" }];
    throw Error("Response lost");
  };
  await click("Pause", card);
  const first = writes.at(-1);
  const pause = expectWrite(writes, stalled.key, "pause", { id: id(4), version: 4 });
  fixture.write = () => Response.json({ ok: true });
  await click("Retry watch change");
  assert.deepEqual(writes.at(-1), first);
  await click("Resume", card);
  assert.notEqual(expectWrite(writes, stalled.key, "resume", { id: id(4), version: 5 }), pause);
});

test("a different control after an unconfirmed save gets a new UUID", async (t) => {
  const { click, fixture, writes, openControls } = await mount(t, { move: true });
  await click("Watch thisAsk Doc to keep track");
  await openControls();
  fixture.write = () => new Response(null, { status: 503 });
  await click("Snooze 1 hour");
  const snooze = expectWrite(writes, deadline.key, "snooze", null);
  fixture.write = () => Response.json({ ok: true });
  await click("Doc only");
  assert.notEqual(expectWrite(writes, deadline.key, "delivery", null), snooze);
});

test("409 refreshes the watch and requires a new intent against the current version", async (t) => {
  const { host, click, fixture, reads, writes, openControls } = await mount(t, { move: true });
  await click("Watch thisAsk Doc to keep track");
  const card = host.querySelector("article");
  assert.ok(card);
  await openControls(card);
  fixture.write = () => {
    fixture.items = [{ ...item(4, stalled), version: 6 }];
    return Response.json({ error: "version_conflict" }, { status: 409 });
  };
  const before = reads.length;
  await click("Pause", card);
  const oldKey = expectWrite(writes, stalled.key, "pause", { id: id(4), version: 4 });
  assert.ok(reads.slice(before).includes(choose));
  assert.match(
    host.querySelector('[role="alert"]')?.textContent ?? "",
    /This watch changed. Review the latest source/u,
  );
  assert.doesNotMatch(host.textContent, /Retry watch change/u);
  fixture.write = () => Response.json({ ok: true });
  await click("Pause", card);
  assert.notEqual(expectWrite(writes, stalled.key, "pause", { id: id(4), version: 6 }), oldKey);
});

test("revoking the current choice removes its private source, draft and controls", async (t) => {
  const { host, click, select, fixture, writes } = await mount(t, { move: true });
  fixture.items = [{ ...item(4, stalled), draft: "Synthetic private draft", note: "Synthetic private note" }];
  await click("Watch thisAsk Doc to keep track");
  await select(deadline.key);
  await click("Review draft");
  assert.equal(host.querySelector("textarea")?.value, "Synthetic private note");
  fixture.items = [
    {
      ...item(4, null),
      state: "unavailable",
      summary: "Source unavailable",
      draft: "Synthetic private draft",
      note: "Synthetic private note",
    },
  ];
  fixture.choices = [thread];
  await click("Refresh");
  assert.doesNotMatch(host.textContent, /Sample deadline|Sample stalled deal|Synthetic private/u);
  assert.equal(host.querySelector("textarea"), null);
  assert.equal(host.querySelector("select")?.value, "");
  assert.doesNotMatch(host.textContent, /Pause|Start watching/u);
  assert.deepEqual(writes, []);
  fixture.status = 403;
  await click("Refresh");
  assert.match(host.textContent, /Sign in again to view private watches/u);
  assert.equal(host.querySelector("article"), null);
});
