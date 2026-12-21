/// <reference types="node" />
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import type { PartnerActivityFeed, PartnerActivityItem } from "../../../../shared/partner-activity.ts";

type ActivityModule = typeof import("./partner-activity.tsx");

const require = createRequire(import.meta.url);
// Query ships separate ESM and CommonJS builds; the CommonJS bundle below must see this same QueryClient context.
const query = require("@tanstack/react-query") as typeof import("@tanstack/react-query");
const { QueryClient, QueryClientProvider, notifyManager } = query;

const compiled = await build({
  entryPoints: [new URL("./partner-activity.tsx", import.meta.url).pathname],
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
// Built directly from app/src/ui/home/partner-activity.tsx in this checkout.
const { PartnerActivity, formatActivityTime } = moduleBag.exports as ActivityModule;

// eslint-disable-next-line no-restricted-syntax -- Query runs each notice once on a microtask instead of a timer, so answers settle before assertions.
notifyManager.setScheduler((callback) => queueMicrotask(callback));
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://app.example.invalid/" });
for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node"] as const) {
  Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true });
}
const { createRoot } = await import("react-dom/client");

const api = "/api/engine/home/partner-activity";

function item(n: number, patch: Partial<PartnerActivityItem> = {}): PartnerActivityItem {
  return {
    id: `activity-${n}`,
    kind: "phase_move",
    partner_name: "Dell",
    deal_id: `deal-${n}`,
    deal_name: `Northstar Suite ${n}`,
    summary: `Moved to Negotiation ${n}`,
    occurred_at: "2026-12-21T14:30:00.000Z",
    ...patch,
  };
}

const feed = (items: PartnerActivityItem[], total = items.length): PartnerActivityFeed => ({ total, items });

async function flush(work: () => unknown = () => {}): Promise<void> {
  await act(async () => {
    await work();
    const turn = () => new Promise((resolve) => setImmediate(resolve));
    await turn();
    await turn();
    await turn();
    await turn();
  });
}

async function mount(reply: { status: number; body: unknown }, show = true) {
  const calls: string[] = [];
  const request = async (path: string) => {
    calls.push(path);
    return Response.json(reply.body, { status: reply.status });
  };
  const host = dom.window.document.createElement("div");
  dom.window.document.body.append(host);
  const queries = new QueryClient({
    // eslint-disable-next-line no-restricted-syntax -- Matches Home's client: a failed read stops after one attempt and schedules no retry timer.
    defaultOptions: { queries: { retry: false, gcTime: Number.POSITIVE_INFINITY } },
  });
  const root = createRoot(host);
  await flush(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queries },
        createElement(PartnerActivity, { show, request, now: () => new Date("2026-12-21T15:00:00.000Z") }),
      ),
    ),
  );
  return {
    calls,
    html: () => host.innerHTML,
    text: () => host.textContent ?? "",
    all: (selector: string) => [...host.querySelectorAll<HTMLElement>(selector)],
    async press(label: string) {
      const target = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
        (control) => control.textContent === label,
      );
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

test("formatActivityTime renders relative recent times and Central clock times for earlier updates", () => {
  const now = new Date("2026-12-21T18:00:00.000Z");
  assert.equal(formatActivityTime("2026-12-21T17:59:30.000Z", now), "Just now");
  assert.equal(formatActivityTime("2026-12-21T17:35:00.000Z", now), "25m ago");
  assert.equal(formatActivityTime("2026-12-21T15:00:00.000Z", now), "3h ago");
  assert.match(formatActivityTime("2026-12-20T21:15:00.000Z", now), /^Yesterday · /);
});

test("renders nothing in the DOM when empty or when show is false", async () => {
  const empty = await mount({ status: 200, body: feed([]) });
  assert.deepEqual(empty.calls, [api]);
  assert.equal(empty.html(), "");
  await empty.unmount();

  const hidden = await mount({ status: 200, body: feed([item(1)]) }, false);
  assert.deepEqual(hidden.calls, []);
  assert.equal(hidden.html(), "");
  await hidden.unmount();
});

test("shows up to 3 lines by default with deal links and toggles Show N more / Show fewer", async () => {
  const items = [1, 2, 3, 4, 5].map((n) => item(n));
  const home = await mount({ status: 200, body: feed(items) });

  assert.match(home.text(), /Since you were last here/);
  assert.equal(home.all("li").length, 3);
  assert.equal(home.all('a[href="/deals?deal=deal-1"]').length, 1);
  assert.equal(home.all('a[href="/deals?deal=deal-4"]').length, 0);

  await home.press("Show 2 more");
  assert.equal(home.all("li").length, 5);
  assert.equal(home.all('a[href="/deals?deal=deal-4"]').length, 1);
  assert.equal(home.all('a[href="/deals?deal=deal-5"]').length, 1);

  await home.press("Show fewer");
  assert.equal(home.all("li").length, 3);
  assert.equal(home.all('a[href="/deals?deal=deal-4"]').length, 0);
  await home.unmount();
});

test("omits disclosure toggle when 3 or fewer items exist", async () => {
  const home = await mount({ status: 200, body: feed([item(1), item(2), item(3)]) });
  assert.equal(home.all("li").length, 3);
  assert.equal(home.all("button").length, 0);
  await home.unmount();
});
