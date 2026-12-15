/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { RadarCard, RadarSnapshot } from "../../../../shared/territory-radar-wire.ts";
import { createRadarClient } from "../territory-radar/client.ts";

type CardModule = typeof import("./territory-radar-card.tsx");
type CardProps = Parameters<CardModule["TerritoryRadarHomeCard"]>[0];

const require = createRequire(import.meta.url);
// Query ships separate ESM and CommonJS builds; the CommonJS bundle below must see this same QueryClient context.
const query = require("@tanstack/react-query") as typeof import("@tanstack/react-query");
const { QueryClient, QueryClientProvider, notifyManager } = query;

const compiled = await build({
  entryPoints: [new URL("./territory-radar-card.tsx", import.meta.url).pathname],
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
// Built directly from app/src/ui/home/territory-radar-card.tsx in this checkout.
const { TerritoryRadarHomeCard } = moduleBag.exports as CardModule;

// eslint-disable-next-line no-restricted-syntax -- Query runs each notice once on a microtask instead of a timer, so answers settle before assertions.
notifyManager.setScheduler((callback) => queueMicrotask(callback));
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://app.example.invalid/" });
for (const key of ["window", "document", "navigator", "HTMLElement", "HTMLIFrameElement", "Element", "Node"] as const) {
  Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true });
}

// Synthetic Gulf Coast signals only.
const SIGNAL_A = "00000000-0000-4000-8000-00000000a001";
const SIGNAL_B = "00000000-0000-4000-8000-00000000a002";
const SIGNAL_C = "00000000-0000-4000-8000-00000000a003";
const SIGNAL_D = "00000000-0000-4000-8000-00000000a004";

// Monday Dec 7 2026, 07:15 Central (CST).
const MONDAY_MORNING = "2026-12-07T13:15:00Z";

function card(item_id: string, title: string, patch: Partial<RadarCard> = {}): RadarCard {
  return {
    item_id,
    title,
    summary: "Synthetic public notice for testing.",
    corridor: "pensacola",
    category: "medical",
    stage: "hearing_scheduled",
    previous_stage: null,
    confidence: "official",
    signal_tier: 1,
    relevance: 80,
    source_name: "Example County Planning Board",
    source_url: "https://planning.example.gov/agenda",
    published_at: "2026-12-04T15:00:00Z",
    my_state: null,
    corroborations: 0,
    ...patch,
  };
}

function snapshotOf(patch: Partial<RadarSnapshot> = {}): RadarSnapshot {
  const top = [
    card(SIGNAL_A, "Westside Outpatient Surgery Center site plan review", { previous_stage: "filed" }),
    card(SIGNAL_B, "Bayfront Commons Phase II retail and office pad", {
      corridor: "eastern-shore",
      category: "mixed_use",
      stage: "announced",
      confidence: "reported",
      my_state: "pinned",
    }),
    card(SIGNAL_C, "Drive-thru coffee concept near the State Road 85 corridor", {
      corridor: "okaloosa",
      category: "restaurant",
      stage: "rumored",
      confidence: "rumor",
      my_state: "watching",
    }),
    card(SIGNAL_D, "Fourteen-acre commercial tract on Highway 59", {
      corridor: "south-baldwin",
      category: "land_sale",
      stage: "land_sold",
    }),
  ];
  return {
    schema_version: "territory-radar-snapshot.v1",
    week_of: "2026-12-07",
    window: { from: "2026-11-30T06:00:00Z", to: "2026-12-07T06:00:00Z" },
    collector: { last_run_finished_at: "2026-12-07T02:14:00Z", missing: false },
    top,
    corridors: [],
    rumor_watch: [],
    counts: { stories: 7, items: 9, stage_changes: 2 },
    ...patch,
  };
}

type Reply = { status: number; body: unknown } | "network";

async function flush(work: () => unknown = () => {}): Promise<void> {
  await act(async () => {
    await work();
    // Event-loop turns only, no clock: the scripted answer's body read and Query's notice settle before React renders.
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  });
}

function memoryStorage(seed: Record<string, string> = {}) {
  const values = new Map(Object.entries(seed));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

/** Mounts the card against a scripted Engine; each request waits until the test answers it. */
async function mount(props: Partial<CardProps> = {}, seed: Record<string, string> = {}) {
  const requests: { path: string; signal: AbortSignal | null | undefined; answer: (reply: Reply) => void }[] = [];
  const client = createRadarClient(
    (path, init) =>
      new Promise<Response>((resolve, reject) => {
        requests.push({
          path,
          signal: init.signal,
          answer: (reply) =>
            reply === "network"
              ? reject(new TypeError("Network unavailable"))
              : resolve(Response.json(reply.body, { status: reply.status })),
        });
      }),
  );
  const events = new EventTarget();
  const storage = memoryStorage(seed);
  const host = dom.window.document.createElement("div");
  dom.window.document.body.append(host);
  let answers = 0;
  const queries = new QueryClient({
    // eslint-disable-next-line no-restricted-syntax -- Matches Home's client: a failed read stops after one attempt and schedules no retry timer.
    defaultOptions: { queries: { retry: false, gcTime: Number.POSITIVE_INFINITY } },
  });
  const root = createRoot(host);
  const element = createElement(TerritoryRadarHomeCard, {
    enabled: true,
    client,
    now: () => new Date(MONDAY_MORNING),
    events,
    storage,
    ...props,
  });
  await flush(() => root.render(createElement(QueryClientProvider, { client: queries }, element)));
  return {
    host,
    requests,
    events,
    storage,
    queries,
    async answer(reply: Reply) {
      const request = requests[answers];
      assert.ok(request, "a snapshot request is waiting");
      answers += 1;
      await flush(() => request.answer(reply));
    },
    async refetch() {
      await flush(() => {
        void queries.refetchQueries();
      });
    },
    text: () => host.textContent ?? "",
    async click(selector: string) {
      const target = host.querySelector<HTMLElement>(selector);
      assert.ok(target, `${selector} is shown`);
      await flush(() => target.click());
    },
    async unmount() {
      await flush(() => root.unmount());
      queries.clear();
      host.remove();
    },
  };
}

const VISIBLE_AT = {
  "Mon 06:30 CST": "2026-12-07T12:30:00Z",
  "Tue noon CST": "2026-12-08T18:00:00Z",
  "Wed 23:59 CST": "2026-12-10T05:59:00Z",
  "Mon 06:30 CDT": "2026-06-01T11:30:00Z",
  "Wed 23:59 CDT": "2026-06-04T04:59:00Z",
};
const HIDDEN_AT = {
  "Mon 06:29 CST": "2026-12-07T12:29:00Z",
  "Thu 00:00 CST": "2026-12-10T06:00:00Z",
  "Fri noon CST": "2026-12-11T18:00:00Z",
  "Sat noon CST": "2026-12-12T18:00:00Z",
  "Sun noon CST": "2026-12-13T18:00:00Z",
  "Mon 06:29 CDT": "2026-06-01T11:29:00Z",
  "Thu 00:00 CDT": "2026-06-04T05:00:00Z",
};

Object.entries(VISIBLE_AT).forEach(([label, at]) => {
  test(`the card reads and shows at ${label}`, async () => {
    const card = await mount({ now: () => new Date(at) });
    assert.deepEqual(
      card.requests.map(({ path }) => path),
      ["/api/engine/territory-radar/snapshot"],
    );
    await card.answer({ status: 200, body: snapshotOf() });
    assert.match(card.text(), /Territory Radar/);
    await card.unmount();
  });
});

Object.entries(HIDDEN_AT).forEach(([label, at]) => {
  test(`the card stays hidden and never reads at ${label}`, async () => {
    const card = await mount({ now: () => new Date(at) });
    assert.equal(card.requests.length, 0);
    assert.equal(card.host.innerHTML, "");
    await card.unmount();
  });
});

test("the card stays hidden on the earlier Home layout", async () => {
  const off = await mount({ enabled: false });
  assert.equal(off.requests.length, 0);
  assert.equal(off.host.innerHTML, "");
  await off.unmount();
});

test("a fresh snapshot shows the week, top count, three highlights and one-click jumps", async () => {
  const card = await mount();
  assert.equal(card.host.innerHTML, "", "nothing shows while the first read is in flight");
  await card.answer({ status: 200, body: snapshotOf() });
  const text = card.text();
  assert.match(text, /Week of Dec 7/);
  assert.match(text, /Top Don't-Miss 4/);
  assert.match(text, /7 stories · 2 moved stage/);
  assert.doesNotMatch(text, /Sunday harvest/);

  const rows = [...card.host.querySelectorAll<HTMLAnchorElement>(".home-radar-row")];
  assert.deepEqual(
    rows.map((row) => row.getAttribute("href")),
    [SIGNAL_A, SIGNAL_B, SIGNAL_C].map((id) => `/territory-radar?item=${id}`),
  );
  assert.doesNotMatch(text, /Fourteen-acre/, "only three highlights show");
  const [first, second, third] = rows.map((row) => row.textContent ?? "");
  assert.match(first ?? "", /Pensacola/);
  assert.match(first ?? "", /Moved from Filed/);
  assert.match(first ?? "", /Official/);
  assert.doesNotMatch(first ?? "", /Pinned|Watching/);
  assert.match(second ?? "", /Pinned/);
  assert.doesNotMatch(second ?? "", /Moved from/);
  assert.match(second ?? "", /Reported/);
  assert.match(third ?? "", /Watching/);
  assert.match(third ?? "", /Rumor/);

  const open = card.host.querySelector<HTMLAnchorElement>(".home-radar-open");
  assert.equal(open?.textContent, "Open Territory Radar");
  assert.equal(open?.getAttribute("href"), "/territory-radar");
  assert.ok(open?.classList.contains("v2-btn--primary"));
  await card.unmount();
});

test("the Weekly Edition's written headlines lead the card instead of raw agenda titles", async () => {
  const snapshot = snapshotOf();
  const [westside, bayfront, coffee, tract] = snapshot.top;
  assert.ok(westside && bayfront && coffee && tract);
  const story = (headline: string, sources: RadarCard[]) => ({
    headline,
    kicker: "Medical",
    corridor: sources[0]?.corridor ?? "pensacola",
    category: "medical" as const,
    writeup: "Synthetic writeup.",
    why_it_matters: "Synthetic reason.",
    sources,
  });
  const radar = await mount();
  await radar.answer({
    status: 200,
    body: {
      ...snapshot,
      top: [card(SIGNAL_D, "12/07/2026 Board of County Commissioners Agenda"), ...snapshot.top],
      edition: {
        masthead: "Gulf Coast Weekly",
        editors_note: "A quiet week.",
        lead_story: story("Outpatient surgery center heads to site review", [westside]),
        briefs: [
          story("Dismissed story stays off Home", [{ ...tract, my_state: "dismissed" }]),
          story("Bayfront Commons adds an office pad", [bayfront]),
          story("Coffee drive-thru eyes State Road 85", [coffee]),
          story("A fourth headline waits on Territory Radar", [tract]),
        ],
        corridor_dispatches: [],
        rumor_mill: [],
        composed_by: "editorial",
        composed_at: "2026-12-07T05:00:00Z",
      },
    },
  });
  const rows = [...radar.host.querySelectorAll<HTMLAnchorElement>(".home-radar-row")];
  assert.deepEqual(
    rows.map((row) => [row.querySelector(".v2-row-title")?.textContent, row.getAttribute("href")]),
    [
      ["Outpatient surgery center heads to site review", `/territory-radar?item=${SIGNAL_A}`],
      ["Bayfront Commons adds an office pad", `/territory-radar?item=${SIGNAL_B}`],
      ["Coffee drive-thru eyes State Road 85", `/territory-radar?item=${SIGNAL_C}`],
    ],
  );
  assert.match(rows[0]?.textContent ?? "", /Moved from Filed/);
  assert.match(rows[1]?.textContent ?? "", /Pinned/);
  assert.doesNotMatch(radar.text(), /Board of County Commissioners Agenda|Dismissed story/);
  await radar.unmount();
});

test("a missed Sunday harvest shows a warning above the highlights, with the last finish when known", async () => {
  const card = await mount();
  await card.answer({
    status: 200,
    body: snapshotOf({ collector: { last_run_finished_at: "2026-11-30T02:14:00Z", missing: true } }),
  });
  const warning = card.host.querySelector(".home-radar-warning");
  assert.ok(warning);
  assert.equal(warning.getAttribute("data-status"), "warn");
  assert.ok(warning.querySelector(".v2-status-glyph"), "the warning carries a shape, not color alone");
  assert.match(
    warning.textContent ?? "",
    /Sunday harvest did not report on schedule\. Last finished Sun, Nov 29, 8:14 PM CST/,
  );
  const list = card.host.querySelector(".home-radar-list");
  assert.ok(list);
  assert.ok(warning.compareDocumentPosition(list) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
  await card.unmount();

  const never = await mount();
  await never.answer({ status: 200, body: snapshotOf({ collector: { last_run_finished_at: null, missing: true } }) });
  assert.match(never.text(), /Sunday harvest did not report on schedule/);
  assert.doesNotMatch(never.text(), /Last finished/);
  await never.unmount();
});

test("a quiet week shows one line and a link to All Signals, under any harvest warning", async () => {
  const card = await mount();
  await card.answer({
    status: 200,
    body: snapshotOf({
      top: [],
      counts: { stories: 0, items: 0, stage_changes: 0 },
      collector: { last_run_finished_at: null, missing: true },
    }),
  });
  const text = card.text();
  assert.match(text, /Quiet week — no new signals/);
  assert.ok(text.indexOf("Sunday harvest") < text.indexOf("Quiet week"));
  assert.equal(card.host.querySelector(".home-radar-link")?.getAttribute("href"), "/territory-radar?view=all");
  assert.equal(card.host.querySelector(".home-radar-row"), null);
  assert.equal(card.host.querySelector(".home-radar-open"), null);
  assert.doesNotMatch(text, /Top Don't-Miss/);
  await card.unmount();
});

test("collapsing is remembered for that week only in sessionStorage", async () => {
  const key = "doctorcre.home.radarCollapsed:2026-12-07";
  const card = await mount();
  await card.answer({ status: 200, body: snapshotOf() });
  const toggle = () => card.host.querySelector<HTMLButtonElement>(".home-radar-toggle");
  const body = () => card.host.querySelector<HTMLElement>(".home-radar-body");
  assert.equal(toggle()?.getAttribute("aria-expanded"), "true");
  assert.equal(toggle()?.getAttribute("aria-controls"), body()?.id);
  assert.equal(body()?.hidden, false);

  await card.click(".home-radar-toggle");
  assert.equal(card.storage.values.get(key), "1");
  assert.equal(toggle()?.getAttribute("aria-expanded"), "false");
  assert.equal(toggle()?.getAttribute("aria-label"), "Expand Territory Radar");
  assert.equal(body()?.hidden, true);
  assert.ok(card.host.querySelector(".home-radar h2 a[href='/territory-radar']"), "the heading line stays");

  await card.click(".home-radar-toggle");
  assert.equal(card.storage.values.has(key), false);
  assert.equal(body()?.hidden, false);
  await card.unmount();

  const remembered = await mount({}, { [key]: "1" });
  await remembered.answer({ status: 200, body: snapshotOf() });
  assert.equal(remembered.host.querySelector<HTMLElement>(".home-radar-body")?.hidden, true);
  await remembered.unmount();

  const nextWeek = await mount({}, { "doctorcre.home.radarCollapsed:2026-11-30": "1" });
  await nextWeek.answer({ status: 200, body: snapshotOf() });
  assert.equal(nextWeek.host.querySelector<HTMLElement>(".home-radar-body")?.hidden, false);
  await nextWeek.unmount();
});

test("no stored snapshot leaves Home silent", async () => {
  const card = await mount();
  await card.answer({ status: 404, body: { error: "not_found" } });
  assert.equal(card.host.innerHTML, "");
  await card.unmount();
});

const OUTAGES = {
  "database unavailable": { status: 503, body: { error: "database_unavailable" } },
  "network error": "network",
} satisfies Record<string, Reply>;
const UNREADABLE = { status: 200, body: { ...snapshotOf(), schema_version: "territory-radar-snapshot.v0" } };

Object.entries({ ...OUTAGES, "an unreadable snapshot": UNREADABLE }).forEach(([label, failure]) => {
  test(`${label} without a snapshot shows one line and Retry reads again`, async () => {
    const card = await mount();
    await card.answer(failure);
    assert.match(card.text(), /Territory Radar unavailable\./);
    assert.doesNotMatch(card.text(), /Week of/);
    assert.equal(card.host.querySelector(".home-radar-toggle"), null);
    await card.click(".home-radar-retry");
    assert.equal(card.requests.length, 2);
    await card.answer({ status: 200, body: snapshotOf() });
    assert.match(card.text(), /Week of Dec 7/);
    assert.doesNotMatch(card.text(), /unavailable|out of date/);
    assert.equal(card.host.querySelector(".home-radar-retry"), null);
    await card.unmount();
  });
});

Object.entries(OUTAGES).forEach(([label, failure]) => {
  test(`${label} after a snapshot keeps it visible, marked out of date, with Retry`, async () => {
    const card = await mount();
    await card.answer({ status: 200, body: snapshotOf() });
    await card.refetch();
    await card.answer(failure);
    assert.match(card.text(), /Westside Outpatient Surgery Center/);
    assert.match(card.text(), /Radar snapshot may be out of date\./);
    assert.doesNotMatch(card.text(), /Territory Radar unavailable/);
    await card.click(".home-radar-retry");
    await card.answer({ status: 200, body: snapshotOf({ counts: { stories: 8, items: 10, stage_changes: 3 } }) });
    assert.match(card.text(), /8 stories · 3 moved stage/);
    assert.doesNotMatch(card.text(), /out of date/);
    await card.unmount();
  });
});

test("an unauthenticated answer retires the card and starts no further read", async () => {
  const fresh = await mount();
  await fresh.answer({ status: 422, body: { error: "unauthenticated" } });
  assert.equal(fresh.host.innerHTML, "");
  await fresh.refetch();
  assert.equal(fresh.requests.length, 1);
  await fresh.unmount();

  const shown = await mount();
  await shown.answer({ status: 200, body: snapshotOf() });
  await shown.refetch();
  await shown.answer({ status: 422, body: { error: "unauthenticated" } });
  assert.equal(shown.host.innerHTML, "", "the loaded snapshot is cleared");
  assert.equal(shown.queries.getQueryData(["home-territory-radar"]), undefined);
  await shown.refetch();
  assert.equal(shown.requests.length, 2);
  await shown.unmount();
});

test("sign-out hides the card at once, aborts the read and drops its late answer", async () => {
  const inFlight = await mount();
  assert.equal(inFlight.requests.length, 1);
  await flush(() => inFlight.events.dispatchEvent(new Event("doctorcre-session-invalidated")));
  assert.equal(inFlight.requests[0]?.signal?.aborted, true);
  await inFlight.answer({ status: 200, body: snapshotOf() });
  assert.equal(inFlight.host.innerHTML, "");
  assert.equal(inFlight.queries.getQueryData(["home-territory-radar"]), undefined);
  await inFlight.refetch();
  assert.equal(inFlight.requests.length, 1, "a retired card never reads again");
  await inFlight.unmount();

  const shown = await mount();
  await shown.answer({ status: 200, body: snapshotOf() });
  assert.match(shown.text(), /Pinned/);
  await shown.refetch();
  await flush(() => shown.events.dispatchEvent(new Event("doctorcre-session-invalidated")));
  assert.equal(shown.host.innerHTML, "");
  assert.equal(shown.requests[1]?.signal?.aborted, true);
  await shown.answer({ status: 200, body: snapshotOf() });
  assert.equal(shown.host.innerHTML, "");
  assert.equal(shown.queries.getQueryData(["home-territory-radar"]), undefined);
  await shown.unmount();
});

test("Home's active radar query refetch triggers stale-snapshot state when active and skips hidden cards", async () => {
  const active = await mount();
  await active.answer({ status: 200, body: snapshotOf() });
  await flush(() => {
    void active.queries.refetchQueries({ queryKey: ["home-territory-radar"], exact: true, type: "active" });
  });
  assert.equal(active.requests.length, 2, "active card refetches on Home refresh");
  await active.answer({ status: 503, body: { error: "database_unavailable" } });
  assert.match(active.text(), /Radar snapshot may be out of date\./);
  await active.unmount();

  // Thursday noon CST: outside Mon 06:30–Wed 23:59 Central window.
  const hidden = await mount({ now: () => new Date("2026-12-10T18:00:00Z") });
  await flush(() => {
    void hidden.queries.refetchQueries({ queryKey: ["home-territory-radar"], exact: true, type: "active" });
  });
  assert.equal(hidden.requests.length, 0, "hidden card starts no read on Home refresh");
  await hidden.unmount();

  const homeSource = readFileSync(new URL("./home.tsx", import.meta.url), "utf8");
  const radarRefetches = homeSource.match(
    /cache\.refetchQueries\(\s*\{\s*queryKey:\s*\["home-territory-radar"\],\s*exact:\s*true,\s*type:\s*"active"\s*\}/g,
  );
  assert.equal(radarRefetches?.length, 2, "both Home refresh paths refetch active home-territory-radar");
});
