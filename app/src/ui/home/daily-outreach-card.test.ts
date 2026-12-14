/// <reference types="node" />
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { LeadDailyOutreach } from "../../../../shared/lead-management-wire.ts";
import { createLeadClient } from "../lead-management/client.ts";

type CardModule = typeof import("./daily-outreach-card.tsx");

const require = createRequire(import.meta.url);
// Query ships separate ESM and CommonJS builds; the CommonJS bundle below must see this same QueryClient context.
const query = require("@tanstack/react-query") as typeof import("@tanstack/react-query");
const { QueryClient, QueryClientProvider, notifyManager } = query;

const compiled = await build({
  entryPoints: [new URL("./daily-outreach-card.tsx", import.meta.url).pathname],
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
// Built directly from app/src/ui/home/daily-outreach-card.tsx in this checkout.
const { DailyOutreachCard } = moduleBag.exports as CardModule;

// eslint-disable-next-line no-restricted-syntax -- Query runs each notice once on a microtask instead of a timer, so answers settle before assertions.
notifyManager.setScheduler((callback) => queueMicrotask(callback));
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://app.example.invalid/" });
for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node"] as const) {
  Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true });
}

const api = "/api/engine/lead-management/outreach/daily-batch";
const fingerprint = "a".repeat(64);

function draft(n: number, name: string): LeadDailyOutreach["drafts"][number] {
  return {
    enrollment_id: `00000000-0000-4000-8000-00000000030${n}`,
    profile_id: `00000000-0000-4000-8000-00000000040${n}`,
    name,
    vertical: "dental",
    city: "Example City",
    sequence_name: "Dental and Optometry Associates",
    reason: "Associate planning a first office · verified email",
    touches: [1, 2, 3].map((step_order) => ({
      step_order,
      delay_days: (step_order - 1) * 7,
      subject: `Example subject ${step_order}`,
      body: `Example note ${step_order} for ${name}.`,
    })),
  };
}

function batch(patch: Partial<LeadDailyOutreach> = {}): LeadDailyOutreach {
  return {
    schema_version: "lead-daily-outreach.v1",
    date: "2026-12-15",
    state: "ready",
    preview_fingerprint: fingerprint,
    approved: 0,
    drafts: [draft(1, "Avery Example"), draft(2, "Blair Example")],
    ...patch,
  };
}

type Reply = { status: number; body: unknown };
type Call = { path: string; method: string; body: unknown };

async function flush(work: () => unknown = () => {}): Promise<void> {
  await act(async () => {
    await work();
    // Event-loop turns only, no clock: the answer, its body read, Query's notice and the mutation settle.
    const turn = () => new Promise((resolve) => setImmediate(resolve));
    await turn();
    await turn();
    await turn();
    await turn();
  });
}

async function mount(answer: (call: Call) => Reply, seed: Record<string, string> = {}) {
  const calls: Call[] = [];
  const client = createLeadClient(async (path, init) => {
    const call = {
      path,
      method: init.method ?? "GET",
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const reply = answer(call);
    return Response.json(reply.body, { status: reply.status });
  });
  const values = new Map(Object.entries(seed));
  const store = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
  const host = dom.window.document.createElement("div");
  dom.window.document.body.append(host);
  const queries = new QueryClient({
    // eslint-disable-next-line no-restricted-syntax -- Matches Home's client: a failed read stops after one attempt and schedules no retry timer.
    defaultOptions: { queries: { retry: false, gcTime: Number.POSITIVE_INFINITY } },
  });
  const root = createRoot(host);
  const element = createElement(DailyOutreachCard, { enabled: true, client, store });
  await flush(() => root.render(createElement(QueryClientProvider, { client: queries }, element)));
  return {
    calls,
    values,
    text: () => host.textContent ?? "",
    all: (selector: string) => [...host.querySelectorAll<HTMLElement>(selector)],
    async click(selector: string) {
      const target = host.querySelector<HTMLElement>(selector);
      assert.ok(target, `${selector} is shown`);
      await flush(() => target.click());
    },
    async refresh() {
      await flush(() => queries.refetchQueries({ queryKey: ["home-daily-outreach"] }));
    },
    async unmount() {
      await flush(() => root.unmount());
      queries.clear();
      host.remove();
    },
  };
}

test("Home shows today's drafts with previews, skips one, then approves the rest in one tap", async () => {
  let current = batch();
  const home = await mount(({ path, method, body }) => {
    if (method === "GET" && path === api) return { status: 200, body: current };
    if (path === `${api}/skip`) {
      assert.deepEqual(body, { enrollment_id: draft(2, "").enrollment_id });
      current = batch({ drafts: [draft(1, "Avery Example")], preview_fingerprint: "b".repeat(64) });
      return { status: 200, body: current };
    }
    if (path === `${api}/approve`) {
      assert.deepEqual(body, { preview_fingerprint: "b".repeat(64) });
      return {
        status: 200,
        body: {
          batch_id: draft(9, "").enrollment_id,
          approved: 1,
          sends_queued: 3,
          first_scheduled_at: "2026-12-15T14:05:00Z",
          excluded: [],
        },
      };
    }
    throw new Error(`unexpected ${method} ${path}`);
  });
  assert.match(home.text(), /Today’s outreach \(2 ready\)/);
  assert.match(home.text(), /Avery Example.*Dental · Example City · Dental and Optometry Associates/);
  assert.match(home.text(), /Associate planning a first office · verified email/);
  assert.equal(home.all("input[type=checkbox]").length, 0);
  assert.deepEqual(
    home.all(".home-outreach-name").map((link) => link.getAttribute("href")),
    [`/leads/${draft(1, "").profile_id}`, `/leads/${draft(2, "").profile_id}`],
  );
  const preview = home.all("details.home-outreach-preview")[0];
  assert.equal(preview?.querySelector("summary")?.textContent, "Preview Touch 1");
  assert.match(preview?.textContent ?? "", /Example subject 1Example note 1 for Avery Example\./);
  assert.equal(home.all(".home-outreach-approve")[0]?.textContent, "Approve & send 2");

  await home.click("[aria-label='Skip Blair Example']");
  assert.match(home.text(), /\(1 ready\)/);
  assert.doesNotMatch(home.text(), /Blair Example/);

  await home.click(".home-outreach-approve");
  assert.match(home.text(), /1 approved\. Touch 1 starts today through Outlook; Touch 2 and 3 follow automatically\./);
  assert.equal(home.all(".home-outreach-approve").length, 0);
  assert.equal(home.all("a[href='/leads?tab=campaigns']").length, 1);
  assert.deepEqual(
    home.calls.map(({ method, path }) => `${method} ${path.slice(api.length) || "/"}`),
    ["GET /", "POST /skip", "POST /approve"],
  );
  await home.unmount();
});

test("Home drafts today's batch once a day and stays quiet when a read-only session cannot", async () => {
  const drafted = await mount(({ method }) =>
    method === "GET"
      ? { status: 200, body: batch({ state: "unprepared", preview_fingerprint: null, drafts: [] }) }
      : { status: 200, body: batch() },
  );
  assert.deepEqual(
    drafted.calls.map(({ method, path }) => `${method} ${path}`),
    [`GET ${api}`, `POST ${api}/prepare`],
  );
  assert.match(drafted.text(), /\(2 ready\)/);
  assert.equal(drafted.values.get("doctorcre-daily-outreach:2026-12-15"), "1");
  await drafted.unmount();

  const unprepared = batch({ state: "unprepared", preview_fingerprint: null, drafts: [] });
  const asked = await mount(() => ({ status: 200, body: unprepared }), { "doctorcre-daily-outreach:2026-12-15": "1" });
  assert.deepEqual(
    asked.calls.map(({ method }) => method),
    ["GET"],
  );
  assert.equal(asked.text(), "");
  await asked.unmount();

  const readOnly = await mount(({ method }) =>
    method === "GET" ? { status: 200, body: unprepared } : { status: 403, body: { error: "read_only_session" } },
  );
  assert.deepEqual(
    readOnly.calls.map(({ method }) => method),
    ["GET", "POST"],
  );
  assert.equal(readOnly.text(), "");
  await readOnly.unmount();
});

test("Home shows nothing for a settled, paused or unavailable batch and keeps a changed batch for review", async () => {
  const quiet = async (reply: Reply) => {
    const home = await mount(() => reply);
    assert.equal(home.text(), "");
    await home.unmount();
  };
  await quiet({ status: 200, body: batch({ state: "settled", preview_fingerprint: null, drafts: [], approved: 5 }) });
  await quiet({ status: 200, body: batch({ state: "paused", preview_fingerprint: null, drafts: [] }) });
  await quiet({ status: 503, body: { error: "database_unavailable" } });

  const changed = await mount(({ method }) =>
    method === "GET" ? { status: 200, body: batch() } : { status: 409, body: { error: "batch_preview_changed" } },
  );
  await changed.click(".home-outreach-approve");
  assert.match(changed.text(), /Today’s outreach changed\. Review the refreshed drafts and approve again\./);
  assert.deepEqual(
    changed.calls.map(({ method }) => method),
    ["GET", "POST", "GET"],
  );
  assert.equal(changed.all(".home-outreach-approve").length, 1);
  await changed.unmount();
});

test("a late same-day approval says Touch 1 starts today without promising the whole batch goes out today", async () => {
  const home = await mount(({ method }) =>
    method === "GET"
      ? { status: 200, body: batch() }
      : {
          status: 200,
          // 4:01 PM Central approval; one Touch 1 goes today and the rest spill into the next day.
          body: {
            batch_id: draft(9, "").enrollment_id,
            approved: 5,
            sends_queued: 15,
            first_scheduled_at: "2026-12-15T22:01:00Z",
            excluded: [],
          },
        },
  );
  await home.click(".home-outreach-approve");
  assert.match(home.text(), /5 approved\. Touch 1 starts today through Outlook;/);
  assert.doesNotMatch(home.text(), /across today[’']s send window/);
  assert.doesNotMatch(home.text(), /next send window/);
  await home.unmount();
});

test("a late approval names the next send window and a new day's batch replaces yesterday's confirmation", async () => {
  let current = batch();
  const home = await mount(({ method, path }) => {
    if (method === "GET") return { status: 200, body: current };
    if (path === `${api}/approve`)
      return {
        status: 200,
        // 5:00 PM Central approval; the first send is Wednesday morning.
        body: {
          batch_id: draft(9, "").enrollment_id,
          approved: 2,
          sends_queued: 6,
          first_scheduled_at: "2026-12-16T13:50:00Z",
          excluded: [],
        },
      };
    throw new Error(`unexpected ${method} ${path}`);
  });
  await home.click(".home-outreach-approve");
  assert.match(home.text(), /2 approved\. Touch 1 goes out through Outlook in the next send window, Wed, Dec 16;/);
  assert.doesNotMatch(home.text(), /today’s send window/);

  current = batch({ date: "2026-12-16", drafts: [draft(3, "Casey Example")], preview_fingerprint: "c".repeat(64) });
  await home.refresh();
  assert.match(home.text(), /Today’s outreach \(1 ready\)/);
  assert.match(home.text(), /Casey Example/);
  assert.doesNotMatch(home.text(), /approved\./);
  await home.unmount();
});
