/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import type {
  RadarCard,
  RadarEditionRead,
  RadarFeed,
  RadarItem,
  RadarLiveMatches,
  RadarPartnerState,
} from "../../../../shared/territory-radar-wire.ts";
import type { mountTerritoryRadar as Mount } from "../territory-radar.tsx";
import type { RadarSnapshotView } from "./model.ts";

// Synthetic Gulf Coast signals from the drawing's verification scenario; nothing here is a real record.
const SIGNAL_A = "00000000-0000-4000-8000-00000000a001";
const SIGNAL_B = "00000000-0000-4000-8000-00000000a002";
const SIGNAL_C = "00000000-0000-4000-8000-00000000a003";
const SIGNAL_D = "00000000-0000-4000-8000-00000000a004";

const card = (id: string, overrides: Partial<RadarCard> = {}): RadarCard => ({
  item_id: id,
  title: "Westside Outpatient Surgery Center site plan review",
  summary: "Development review committee set a hearing for a synthetic outpatient surgery center.",
  corridor: "pensacola",
  category: "medical",
  stage: "hearing_scheduled",
  previous_stage: "filed",
  confidence: "official",
  signal_tier: 1,
  relevance: 90,
  source_name: "Escambia Development Review Committee",
  source_url: "https://example.test/agenda/101",
  published_at: "2026-12-04T18:00:00Z",
  my_state: null,
  corroborations: 2,
  ...overrides,
});

const signalB = card(SIGNAL_B, {
  title: "Bayfront Commons Phase II retail and office pad",
  corridor: "eastern-shore",
  category: "mixed_use",
  stage: "announced",
  previous_stage: null,
  confidence: "reported",
  signal_tier: 4,
  my_state: "pinned",
  corroborations: 0,
  source_url: "javascript:alert(1)",
  source_name: "Synthetic regional business journal",
});
const signalC = card(SIGNAL_C, {
  title: "Drive-thru coffee concept rumored near the State Road 85 corridor",
  corridor: "okaloosa",
  category: "restaurant",
  stage: "rumored",
  previous_stage: null,
  confidence: "rumor",
  signal_tier: 4,
  corroborations: 0,
});

const leadMatches: RadarLiveMatches = {
  targets: [
    {
      kind: "space_need",
      id: "00000000-0000-4000-8000-00000000d001",
      name: "Synthetic Surgery Suite Search",
      segment: null,
      constraints: [{ kind: "use", text: "Surgery" }],
      next_move: "research",
    },
  ],
  sources: [
    {
      name: "Escambia Development Review Committee",
      url: "https://example.test/agenda/101",
      at: "2026-12-04T18:00:00Z",
      date_kind: "published",
      stage: "hearing_scheduled",
      area: null,
      delivery: null,
      use: "Surgery",
    },
  ],
  conflicts: [],
};

const edition = (cards: { a: RadarCard; b: RadarCard; c: RadarCard }): RadarEditionRead => ({
  masthead: "Gulf Coast Development Dispatch",
  editors_note: "Surgery suites and a waterfront pad led a busy week along the Gulf Coast.",
  lead_story: {
    headline: "Westside surgery center heads to its hearing",
    kicker: "Pensacola · Medical",
    corridor: "pensacola",
    category: "medical",
    writeup: "The review committee set a hearing for a new outpatient surgery center on the west side.",
    why_it_matters: "Outpatient surgery brings daily patients and staff past every office on the block.",
    sources: [{ ...cards.a, live_matches: leadMatches }],
  },
  briefs: [
    {
      headline: "Bayfront Commons adds shops and offices",
      kicker: "Eastern Shore · Mixed use",
      corridor: "eastern-shore",
      category: "mixed_use",
      writeup: "Phase II adds a retail and office pad by the water.",
      why_it_matters: "Shops and offices together keep the corner busy into the evening.",
      sources: [cards.b],
    },
  ],
  corridor_dispatches: [
    {
      corridor: "eastern-shore",
      headline: "Eastern Shore keeps building",
      writeup: "Bayfront Commons leads a steady week of filings.",
      sources: [cards.b],
    },
  ],
  rumor_mill: [
    {
      headline: "Drive-thru coffee may land near State Road 85",
      corridor: "okaloosa",
      writeup: "Talk of a drive-thru coffee concept near the corridor.",
      sources: [cards.c],
    },
  ],
  composed_by: "editorial",
  composed_at: "2026-12-07T03:00:00Z",
});

/** Applies one card change everywhere a snapshot shows that card, as the Engine would. */
const everyCard = (base: RadarSnapshotView, change: (entry: RadarCard) => RadarCard): RadarSnapshotView => {
  const sourced = <Story extends { sources: RadarCard[] }>(stories: Story[]) =>
    stories.map((story) => ({ ...story, sources: story.sources.map(change) }));
  return {
    ...base,
    top: base.top.map(change),
    corridors: base.corridors.map((corridor) => ({ ...corridor, items: corridor.items.map(change) })),
    rumor_watch: base.rumor_watch.map(change),
    ...(base.edition && {
      edition: {
        ...base.edition,
        lead_story: base.edition.lead_story && {
          ...base.edition.lead_story,
          sources: base.edition.lead_story.sources.map(change),
        },
        briefs: sourced(base.edition.briefs),
        corridor_dispatches: sourced(base.edition.corridor_dispatches),
        rumor_mill: sourced(base.edition.rumor_mill),
      },
    }),
  };
};

const snapshot = (overrides: Partial<RadarSnapshotView> = {}): RadarSnapshotView => ({
  schema_version: "territory-radar-snapshot.v1",
  week_of: "2026-12-07",
  window: { from: "2026-11-30T12:30:00Z", to: "2026-12-07T12:30:00Z" },
  collector: { last_run_finished_at: "2026-12-07T02:14:00Z", missing: false },
  top: [card(SIGNAL_A)],
  corridors: [
    {
      corridor: "eastern-shore",
      label: "Eastern Shore · Daphne · Fairhope · Spanish Fort",
      group: "core",
      items: [signalB],
      more: 3,
    },
    { corridor: "dothan", label: "Dothan · Houston County", group: "extended", items: [], more: 0 },
    { corridor: "pensacola", label: "Pensacola · Escambia", group: "core", items: [card(SIGNAL_A)], more: 0 },
  ],
  rumor_watch: [signalC],
  counts: { stories: 7, items: 9, stage_changes: 2 },
  edition: edition({ a: card(SIGNAL_A), b: signalB, c: signalC }),
  ...overrides,
});

const item = (id: string, overrides: Partial<RadarItem> = {}): RadarItem => ({
  id,
  story_key: "c".repeat(64),
  source_id: "escambia-drc",
  corridor: "pensacola",
  market_id: null,
  jurisdiction: "Escambia County",
  category: "medical",
  stage: "hearing_scheduled",
  previous_stage: "filed",
  stage_changed_at: "2026-12-05T15:00:00Z",
  signal_tier: 1,
  confidence: "official",
  relevance: 90,
  title: "Westside Outpatient Surgery Center site plan review",
  summary: "Development review committee set a hearing for a synthetic outpatient surgery center.",
  location_text: "Synthetic Parkway corridor",
  source_url: "https://example.test/agenda/101",
  source_name: "Escambia Development Review Committee",
  published_at: "2026-12-04T18:00:00Z",
  detected_at: "2026-12-06T02:00:00Z",
  my_state: null,
  ...overrides,
});

const signalD = item(SIGNAL_D, {
  title: "14-acre commercial tract closing on Highway 59",
  corridor: "south-baldwin",
  category: "land_sale",
  stage: "land_sold",
  previous_stage: null,
  jurisdiction: "Baldwin County",
  location_text: null,
  detected_at: "2026-11-20T02:00:00Z",
});

const feed = (items: RadarItem[] = [item(SIGNAL_A)], next: string | null = null): RadarFeed => ({
  schema_version: "territory-radar-feed.v1",
  items,
  next_before: next,
  sources: { enabled: 54, ok_last_run: 52, failed_last_run: 2, last_run_finished_at: "2026-12-07T02:14:00Z" },
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Handler = (path: string, init: RequestInit) => Response | Promise<Response>;
type Call = { path: string; method: string; body: unknown };

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://app.example.test/territory-radar",
});
test.after(() => dom.window.close());
const phoneMedia = { matches: false };
for (const [name, value] of Object.entries({
  window: dom.window,
  document: dom.window.document,
  location: dom.window.location,
  history: dom.window.history,
  HTMLElement: dom.window.HTMLElement,
  HTMLInputElement: dom.window.HTMLInputElement,
  matchMedia: (query: string) => ({
    matches: phoneMedia.matches && (query === "(max-width:1023px)" || query.includes("max-width:760px")),
    addEventListener() {},
    removeEventListener() {},
  }),
}))
  Reflect.set(globalThis, name, value);
Reflect.set(dom.window.HTMLDialogElement.prototype, "showModal", function showModal(this: HTMLDialogElement) {
  this.setAttribute("open", "");
});
Reflect.set(dom.window.HTMLDialogElement.prototype, "close", function close(this: HTMLDialogElement) {
  this.removeAttribute("open");
});

async function loadScreen(): Promise<typeof Mount> {
  const result = await build({
    entryPoints: [fileURLToPath(new URL("../territory-radar.tsx", import.meta.url))],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    packages: "external",
    jsx: "automatic",
    logLevel: "silent",
  });
  const file = result.outputFiles[0];
  assert.ok(file, "esbuild produced the screen bundle");
  const screen = { exports: {} };
  new Function("require", "module", "exports", file.text)(createRequire(import.meta.url), screen, screen.exports);
  // The CJS bundle comes directly from the typed src/ui/territory-radar.tsx entry above.
  const { mountTerritoryRadar } = screen.exports as { mountTerritoryRadar?: typeof Mount };
  assert.ok(mountTerritoryRadar);
  return mountTerritoryRadar;
}
const mountTerritoryRadar = await loadScreen();
const { createRadarClient } = await import("./client.ts");
const { findSignal } = await import("./model.ts");
const { mountKeyboardShortcuts } = await import("../keyboard-shortcuts.ts");

const settle = async (rounds = 6): Promise<void> => {
  await new Promise<void>((resolve) => setImmediate(resolve));
  if (rounds > 1) await settle(rounds - 1);
};

function open(t: TestContext, address: string, handler: Handler, phone = false) {
  phoneMedia.matches = phone;
  dom.window.history.replaceState(null, "", address);
  const body = dom.window.document.body;
  body.innerHTML = '<div id="header"></div><div id="tabs"></div><div id="host"></div>';
  const host = dom.window.document.getElementById("host");
  assert.ok(host);
  const calls: Call[] = [];
  const client = createRadarClient(async (path, init) => {
    calls.push({ path, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : null });
    return handler(path, init);
  });
  const screen = mountTerritoryRadar(
    host,
    { header: dom.window.document.getElementById("header"), tabs: dom.window.document.getElementById("tabs") },
    client,
  );
  t.after(() => screen.dispose());
  return { calls, host };
}

const routes =
  (answers: {
    snapshot?: (week: string | null) => Response | Promise<Response>;
    weeks?: () => Response | Promise<Response>;
    feed?: (query: URLSearchParams) => Response | Promise<Response>;
    save?: Handler;
  }): Handler =>
  (path, init) => {
    const url = new URL(path, "https://app.example.test");
    if (url.pathname.endsWith("/snapshot"))
      return answers.snapshot?.(url.searchParams.get("week_of")) ?? json(200, snapshot());
    if (url.pathname.endsWith("/weeks")) return answers.weeks?.() ?? json(503, {});
    if (url.pathname.endsWith("/state")) return answers.save?.(path, init) ?? json(503, {});
    return answers.feed?.(url.searchParams) ?? json(200, feed());
  };

const $ = (selector: string) => dom.window.document.querySelector<HTMLElement>(selector);
const $$ = (selector: string) => [...dom.window.document.querySelectorAll<HTMLElement>(selector)];
const text = (selector: string) => $(selector)?.textContent ?? "";
const signal = (id: string) => $(`#host [data-signal-id="${id}"]`);
const buttonNamed = (label: string, scope = "body") =>
  $$(`${scope} button`).find((node) => node.textContent?.trim() === label);
/** jsdom moves through history on a later task, so wait for its popstate. */
async function traverse(step: () => void) {
  const moved = new Promise((resolve) => dom.window.addEventListener("popstate", resolve, { once: true }));
  step();
  await moved;
  await settle();
}
const feedCalls = (calls: Call[]) =>
  calls.filter(({ path }) => /\/territory-radar\?/.test(path)).map(({ path }) => new URL(path, "https://x.test"));

test("Weekly Edition opens by default as a newspaper with every section and one reading action per story", async (t) => {
  const { host } = open(t, "/territory-radar", routes({}));
  await settle();
  assert.equal($("#radar-tab-snapshot")?.textContent, "Weekly Edition");
  assert.equal($("#radar-tab-snapshot")?.getAttribute("aria-selected"), "true");
  assert.equal($("#radar-tab-all")?.getAttribute("aria-selected"), "false");
  assert.equal(text(".radar-masthead-title"), "Gulf Coast Development Dispatch");
  assert.equal(text(".radar-masthead h2"), "Week of Dec 7");
  assert.equal(text(".radar-masthead .radar-muted"), "7 stories");
  assert.match(text(".radar-editors-note"), /^Editor's NoteSurgery suites and a waterfront pad/);

  const lead = $('[aria-labelledby="radar-lead-heading"] .radar-lead');
  assert.equal(lead?.querySelector("h3.radar-headline")?.textContent, "Westside surgery center heads to its hearing");
  assert.equal(lead?.querySelector(".radar-kicker")?.textContent, "Pensacola · Medical");
  assert.match(lead?.querySelector(".radar-why")?.textContent ?? "", /^Why it matters Outpatient surgery/);
  assert.equal(lead?.querySelector(".radar-story-matches")?.textContent, "Space need · Synthetic Surgery Suite Search");
  // Broker listing reference codes stay out of compact story pills while keeping normal names.
  const coded = everyCard(snapshot(), (entry) =>
    entry.item_id === SIGNAL_A
      ? {
          ...entry,
          live_matches: {
            ...leadMatches,
            targets: [
              ...leadMatches.targets,
              {
                kind: "lead" as const,
                id: "00000000-0000-4000-8000-000000000599",
                name: "Synthetic Pediatric Dental (PARAGON, code ALSYN01)",
                segment: "transition",
                next_move: "research" as const,
                constraints: [{ kind: "use" as const, text: "Dental" }],
              },
              {
                kind: "lead" as const,
                id: "00000000-0000-4000-8000-000000000598",
                name: "Synthetic Clinic (Example ref. SYN123)",
                segment: "transition",
                next_move: "research" as const,
                constraints: [{ kind: "use" as const, text: "Dental" }],
              },
              {
                kind: "lead" as const,
                id: "00000000-0000-4000-8000-000000000597",
                name: "Synthetic Office (Example Listing #9082)",
                segment: "transition",
                next_move: "research" as const,
                constraints: [{ kind: "use" as const, text: "Dental" }],
              },
            ],
          },
        }
      : entry,
  );
  open(t, "/territory-radar", routes({ snapshot: () => json(200, coded) }));
  await settle();
  assert.deepEqual(
    $$(".radar-lead .radar-story-matches .v2-tag").map((node) => node.textContent),
    [
      "Space need · Synthetic Surgery Suite Search",
      "Lead · Synthetic Pediatric Dental",
      "Lead · Synthetic Clinic",
      "Lead · Synthetic Office",
    ],
  );
  open(t, "/territory-radar", routes({}));
  await settle();
  for (const story of $$(".radar-paper .radar-story"))
    assert.deepEqual(
      [...story.querySelectorAll(".radar-story-actions :is(a, button)")].map((node) => node.textContent),
      ["Read source & matches"],
      "Watch, Pin and Ask Doc live in the reading pane",
    );

  const brief = $('[aria-labelledby="radar-briefs-heading"] .radar-story');
  assert.equal(brief?.querySelector("h4")?.textContent, "Bayfront Commons adds shops and offices");
  assert.equal(brief?.querySelector(".radar-mine")?.textContent, "Pinned", "the partner's choice still shows");

  assert.deepEqual(
    $$(".radar-dispatch h4").map((node) => node.textContent),
    ["Eastern Shore keeps building"],
  );
  assert.equal(text(".radar-dispatch .radar-kicker"), "Eastern Shore · Daphne · Fairhope · Spanish Fort");
  assert.equal(text(".radar-dispatch .radar-writeup"), "Bayfront Commons leads a steady week of filings.");
  const sources = $(".radar-dispatch details.radar-dispatch-sources");
  assert.equal(sources?.hasAttribute("open"), false, "the dispatch's source list waits behind a disclosure");
  assert.equal(sources?.querySelector("summary")?.textContent, "Sources");
  assert.ok(sources?.querySelector(`[data-signal-id="${SIGNAL_B}"]`));
  assert.ok(buttonNamed("View all in All Signals", ".radar-dispatch")?.closest("details") === null);

  const rumors = $('[aria-labelledby="radar-rumor-heading"]');
  assert.match(rumors?.textContent ?? "", /Unconfirmed: rumors are talk, not filings/);
  const rumor = rumors?.querySelector<HTMLElement>(".radar-rumor");
  assert.ok(rumor?.hasAttribute("data-rumor"));
  assert.match(rumor?.textContent ?? "", /Unconfirmed rumor/);
  assert.equal(rumor?.querySelector(".radar-confidence")?.getAttribute("data-status"), "warn");
  assert.ok(signal(SIGNAL_C));

  const pill = $(".radar-freshness-pill");
  assert.equal(pill?.textContent, "2 sources missed this week");
  assert.equal(pill?.getAttribute("data-status"), "warn");
  pill?.click();
  await settle(2);
  assert.equal($("#radar-freshness-note"), null);
  assert.equal(host.querySelectorAll("[style]").length, 0);
});

test("a harvest timestamp alone never reports healthy sources", async (t) => {
  let release: (response: Response) => void = () => {};
  const pending = new Promise<Response>((resolve) => {
    release = resolve;
  });
  open(t, "/territory-radar", routes({ feed: () => pending }));
  try {
    await settle();
    assert.ok($(".radar-masthead"), "the snapshot reached the screen before the source counts");
    assert.equal(Boolean($('.radar-freshness-pill[data-status="ok"]')), false);
  } finally {
    release(json(200, feed()));
  }
  await settle();
  assert.equal($(".radar-freshness-pill")?.getAttribute("data-status"), "warn");
});

test("Past weeks lists every stored edition by year, opens one by its Monday, and returns to the latest", async (t) => {
  const weeks = [
    { week_of: "2026-12-07", stories: 7 },
    { week_of: "2026-11-30", stories: 1 },
    { week_of: "2025-12-29", stories: 0 },
  ];
  const { calls } = open(
    t,
    "/territory-radar",
    routes({
      weeks: () => json(200, { weeks }),
      snapshot: (week) => json(200, { ...snapshot(), week_of: week ?? "2026-12-07" }),
    }),
  );
  await settle();
  assert.equal($("#radar-tab-weeks")?.textContent, "Past weeks");
  $("#radar-tab-weeks")?.click();
  await settle();
  assert.equal(dom.window.location.search, "?view=weeks");
  assert.deepEqual(
    $$(".radar-weeks h3").map((node) => node.textContent),
    ["2026", "2025"],
  );
  const rows = $$(".radar-week-list a");
  assert.deepEqual(
    rows.map((row) => [row.textContent, row.getAttribute("aria-label"), row.getAttribute("href")]),
    [
      ["Week of Dec 77 stories", "Week of Dec 7, 2026, 7 stories", "/territory-radar?week=2026-12-07"],
      ["Week of Nov 301 story", "Week of Nov 30, 2026, 1 story", "/territory-radar?week=2026-11-30"],
      ["Week of Dec 290 stories", "Week of Dec 29, 2025, 0 stories", "/territory-radar?week=2025-12-29"],
    ],
  );
  assert.equal(rows[0]?.getAttribute("aria-current"), "page", "the edition on screen is marked");

  rows[1]?.click();
  await settle();
  assert.equal(dom.window.location.search, "?week=2026-11-30");
  assert.equal($("#radar-tab-weeks")?.getAttribute("aria-selected"), "true");
  assert.equal($(".radar-panel")?.getAttribute("aria-labelledby"), "radar-tab-weeks");
  assert.equal(text(".radar-masthead h2"), "Week of Nov 30, 2026");
  assert.equal(calls.filter(({ path }) => path.endsWith("/snapshot?week_of=2026-11-30")).length, 1);

  buttonNamed("Latest edition")?.click();
  await settle();
  assert.equal(dom.window.location.search, "");
  assert.equal($("#radar-tab-snapshot")?.getAttribute("aria-selected"), "true");
  assert.equal(text(".radar-masthead h2"), "Week of Dec 7");
  assert.equal(buttonNamed("Latest edition"), undefined);
});

test("the archive returns every stored Monday past two years, and Back and Forward keep the date and the tab", async (t) => {
  const mondays = Array.from({ length: 106 }, (_, index) => ({
    week_of: new Date(Date.UTC(2026, 11, 7) - index * 7 * 86_400_000).toISOString().slice(0, 10),
    stories: index % 3,
  }));
  open(
    t,
    "/territory-radar?view=weeks",
    routes({
      weeks: () => json(200, { weeks: mondays }),
      snapshot: (week) => json(200, { ...snapshot(), week_of: week ?? "2026-12-07" }),
    }),
  );
  await settle();
  assert.equal($$(".radar-week-list a").length, 106, "week 105 and older stay listed");
  assert.deepEqual(
    $$(".radar-weeks h3").map((node) => node.textContent),
    ["2026", "2025", "2024"],
  );
  assert.equal($$(".radar-week-list a").at(-1)?.getAttribute("aria-label"), "Week of Dec 2, 2024, 0 stories");

  $$(".radar-week-list a")[1]?.click();
  await settle();
  assert.equal(dom.window.location.search, "?week=2026-11-30");
  $("#radar-tab-weeks")?.click();
  await settle();
  assert.equal(dom.window.location.search, "?week=2026-11-30&view=weeks");
  assert.equal($$(".radar-week-list a")[1]?.getAttribute("aria-current"), "page");
  $$(".radar-week-list a")[2]?.click();
  await settle();
  assert.equal(text(".radar-masthead h2"), "Week of Nov 23, 2026");

  await traverse(() => dom.window.history.back());
  assert.equal(dom.window.location.search, "?week=2026-11-30&view=weeks");
  assert.equal($("#radar-tab-weeks")?.getAttribute("aria-selected"), "true");
  assert.equal($$(".radar-week-list a")[1]?.getAttribute("aria-current"), "page", "Back returns to the marked date");
  await traverse(() => dom.window.history.forward());
  assert.equal(dom.window.location.search, "?week=2026-11-23");
  assert.equal(text(".radar-masthead h2"), "Week of Nov 23, 2026");

  dom.window.dispatchEvent(new dom.window.Event("doctorcre-session-invalidated"));
  await settle();
  assert.ok(!$(".radar-paper"), "signing out clears the paper");
  assert.ok(!$(".radar-week-list"), "signing out clears the archive");
});

test("a dated link opens that exact paper after a later issue exists, quiet and laid-out papers included", async (t) => {
  const quiet = snapshot({
    week_of: "2026-11-30",
    top: [],
    corridors: [],
    rumor_watch: [],
    counts: { stories: 0, items: 0, stage_changes: 0 },
    edition: {
      ...edition({ a: card(SIGNAL_A), b: signalB, c: signalC }),
      editors_note: "A quiet week on the public record.",
      lead_story: null,
      briefs: [],
      corridor_dispatches: [],
      rumor_mill: [],
      composed_by: "fallback",
    },
  });
  const laidOut = snapshot({
    week_of: "2026-11-23",
    edition: { ...edition({ a: card(SIGNAL_A), b: signalB, c: signalC }), composed_by: "fallback" },
  });
  const stored = new Map([
    ["2026-11-30", quiet],
    ["2026-11-23", laidOut],
  ]);
  const archivedEditions = routes({
    weeks: () =>
      json(200, {
        weeks: [snapshot(), quiet, laidOut].map(({ week_of, counts }) => ({ week_of, stories: counts.stories })),
      }),
    snapshot: (week) => json(200, (week && stored.get(week)) ?? snapshot()),
  });
  const { calls } = open(t, "/territory-radar?week=2026-11-30", archivedEditions);
  await settle();
  assert.equal(text(".radar-masthead h2"), "Week of Nov 30, 2026");
  assert.equal(text(".radar-masthead .radar-muted"), "0 stories");
  assert.match(text(".radar-paper"), /Quiet week — no new signals/);
  assert.deepEqual(
    calls.filter(({ path }) => path.includes("/snapshot")).map(({ path }) => path),
    ["/api/engine/territory-radar/snapshot?week_of=2026-11-30"],
  );

  open(t, "/territory-radar?week=2026-11-23", archivedEditions);
  await settle();
  assert.equal(text(".radar-masthead h2"), "Week of Nov 23, 2026");
  assert.match(text(".radar-lead .radar-why"), /^What to watch /, "a laid-out paper names its grounded next step");
});

test("Refresh moves a dated edition into Past weeks after a newer edition arrives", async (t) => {
  let weeks = [{ week_of: "2026-12-07", stories: 4 }];
  open(t, "/territory-radar?week=2026-12-07", routes({ weeks: () => json(200, { weeks }) }));
  await settle();
  assert.equal($("#radar-tab-snapshot")?.getAttribute("aria-selected"), "true");
  assert.equal(text(".radar-masthead h2"), "Week of Dec 7");
  assert.ok(!buttonNamed("Latest edition"));

  weeks = [{ week_of: "2026-12-14", stories: 1 }, ...weeks];
  buttonNamed("Refresh")?.click();
  await settle();
  assert.equal($("#radar-tab-weeks")?.getAttribute("aria-selected"), "true");
  assert.equal(text(".radar-masthead h2"), "Week of Dec 7, 2026");
  assert.equal(dom.window.location.search, "?week=2026-12-07");
});

test("a missing dated issue offers Try again, Latest edition and Past weeks, and shows the issue at the same address once it arrives", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-07T15:00:00Z") });
  let arrived = false;
  const { calls } = open(
    t,
    "/territory-radar?week=2026-11-23",
    routes({
      snapshot: (week) =>
        week === "2026-11-23" && !arrived
          ? json(404, { error: "not_found" })
          : json(200, { ...snapshot(), week_of: week ?? "2026-12-07" }),
    }),
  );
  await settle();
  const missing = $(".radar-missing");
  assert.equal(missing?.querySelector("h2")?.textContent, "Week of Nov 23, 2026");
  assert.match(missing?.textContent ?? "", /This week's edition has not arrived yet\./);
  assert.deepEqual(
    [...(missing?.querySelectorAll("button") ?? [])].map((node) => node.textContent),
    ["Try again", "Latest edition", "Past weeks"],
  );
  assert.equal($$("button").filter((button) => button.textContent === "Latest edition").length, 1);
  buttonNamed("Try again", ".radar-missing")?.click();
  await settle();
  assert.ok($(".radar-missing"), "still missing");
  assert.equal(calls.filter(({ path }) => path.endsWith("/snapshot?week_of=2026-11-23")).length, 2);

  arrived = true;
  buttonNamed("Refresh")?.click();
  await settle();
  assert.equal(dom.window.location.search, "?week=2026-11-23");
  assert.equal(text(".radar-masthead h2"), "Week of Nov 23, 2026");

  arrived = false;
  open(
    t,
    "/territory-radar?week=2026-11-23",
    routes({ snapshot: (week) => (week ? json(404, {}) : json(200, snapshot())) }),
  );
  await settle();
  buttonNamed("Past weeks", ".radar-missing")?.click();
  await settle();
  assert.equal($("#radar-tab-weeks")?.getAttribute("aria-selected"), "true");
  await traverse(() => dom.window.history.back());
  buttonNamed("Latest edition", ".radar-missing")?.click();
  await settle();
  assert.equal(dom.window.location.search, "");
  assert.equal(text(".radar-masthead h2"), "Week of Dec 7");
});

test("a failed dated read shows an outage with Try again and renders the issue at the same address", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-07T15:00:00Z") });
  let failing = true;
  open(
    t,
    "/territory-radar?week=2026-11-30",
    routes({
      snapshot: (week) =>
        failing ? json(503, { error: "database_unavailable" }) : json(200, { ...snapshot(), week_of: week }),
    }),
  );
  await settle();
  assert.match(text('[role="alert"]'), /Weekly Edition unavailable\./);
  assert.ok(!$(".radar-missing"), "an outage is not a missing issue");
  failing = false;
  buttonNamed("Try again", '[role="alert"]')?.click();
  await settle();
  assert.equal(dom.window.location.search, "?week=2026-11-30");
  assert.equal(text(".radar-masthead h2"), "Week of Nov 30, 2026");

  let phase: "missing" | "outage" = "missing";
  open(
    t,
    "/territory-radar?week=2026-12-21",
    routes({
      snapshot: () =>
        phase === "missing" ? json(404, { error: "not_found" }) : json(503, { error: "database_unavailable" }),
    }),
  );
  await settle();
  assert.ok($(".radar-missing"));
  phase = "outage";
  buttonNamed("Try again", ".radar-missing")?.click();
  await settle();
  assert.match(text('[role="alert"]'), /Weekly Edition unavailable\./);
  assert.ok(!$(".radar-missing"), "an outage on retry replaces the missing-issue view");
});

test("a non-Monday week opens the latest edition", async (t) => {
  const { calls } = open(t, "/territory-radar?week=2026-11-24", routes({}));
  await settle();
  assert.deepEqual(
    calls.filter(({ path }) => path.includes("/snapshot")).map(({ path }) => path),
    ["/api/engine/territory-radar/snapshot"],
  );
});

test("a dispatch's All Signals link opens All Signals filtered to that corridor", async (t) => {
  const { calls } = open(t, "/territory-radar", routes({}));
  await settle();
  buttonNamed("View all in All Signals")?.click();
  await settle();
  assert.equal(dom.window.location.search, "?view=all&corridor=eastern-shore");
  assert.equal($("#radar-tab-all")?.getAttribute("aria-selected"), "true");
  const last = feedCalls(calls).at(-1);
  assert.equal(last?.searchParams.get("corridor"), "eastern-shore");
  assert.equal(last?.searchParams.get("state"), "active");
  assert.equal(dom.window.document.querySelector<HTMLSelectElement>("select")?.value, "eastern-shore");
});

test("the reading pane holds Watch, Pin and Ask Doc and opens each surviving source of a multi-source story", async (t) => {
  const saves: unknown[] = [];
  const second = card(SIGNAL_D, { title: "Westside surgery center rezoning notice", source_name: "Synthetic Gazette" });
  const gone = card("00000000-0000-4000-8000-00000000a005", { source_name: "Dismissed Desk", my_state: "dismissed" });
  const base = snapshot();
  const lead = base.edition?.lead_story;
  assert.ok(base.edition && lead);
  const multi = {
    ...base,
    edition: { ...base.edition, lead_story: { ...lead, sources: [...lead.sources, second, gone] } },
  };
  open(
    t,
    "/territory-radar",
    routes({
      snapshot: () => json(200, multi),
      save: (path, init) => {
        const sent: { state: RadarPartnerState | null } = JSON.parse(String(init.body));
        saves.push([path.split("/").at(-2), sent.state]);
        return json(200, { item_id: path.split("/").at(-2), state: sent.state, updated_at: "2026-12-07T13:00:00Z" });
      },
    }),
  );
  await settle();
  assert.ok(!$(`.radar-lead [data-signal-id="${SIGNAL_D}"]`), "other sources leave the story's action row");
  buttonNamed("Read source & matches", ".radar-lead")?.click();
  await settle();
  const pane = () => $("aside.radar-pane");
  const others = () =>
    [...(pane()?.querySelectorAll<HTMLElement>(".radar-pane-sources button") ?? [])].map((node) => node.textContent);
  assert.deepEqual(others(), ["Synthetic Gazette · Hearing set"], "a dismissed citation stays out");
  assert.match(pane()?.querySelector("a.radar-ask")?.getAttribute("href") ?? "", /^\/doc-chats#/);
  buttonNamed("Watch", ".radar-pane")?.click();
  await settle();
  assert.deepEqual(saves, [[SIGNAL_A, "watching"]]);

  buttonNamed("Synthetic Gazette · Hearing set", ".radar-pane")?.click();
  await settle();
  assert.equal(new URLSearchParams(dom.window.location.search).get("item"), SIGNAL_D);
  assert.equal(text(".radar-pane .v2-pane-title"), "Westside surgery center rezoning notice");
  assert.equal(dom.window.document.activeElement, $(".radar-pane .v2-pane-title"));
  assert.deepEqual(others(), ["Escambia Development Review Committee · Hearing set"]);
  buttonNamed("Pin", ".radar-pane")?.click();
  await settle();
  assert.deepEqual(saves.at(-1), [SIGNAL_D, "pinned"]);
});

test("a brief sharing the lead's primary citation keeps its own citations and Escape restores the originating control", async (t) => {
  const leadExtraId = "00000000-0000-4000-8000-00000000a006";
  const sharedSecondaryId = "00000000-0000-4000-8000-00000000a007";
  const leadExtra = card(leadExtraId, {
    title: "Westside surgery center traffic study",
    source_name: "Lead Traffic Desk",
    stage: "filed",
    my_state: null,
  });
  const sharedSecondary = card(sharedSecondaryId, {
    title: "Westside surgery center county agenda",
    source_name: "Shared Agenda Desk",
    stage: "announced",
    my_state: null,
  });
  const briefExtra = card(SIGNAL_D, {
    title: "Westside surgery center utility permit",
    source_name: "Brief Utility Desk",
    stage: "approved",
    my_state: null,
  });
  const base = snapshot();
  const lead = base.edition?.lead_story;
  const [firstBrief] = base.edition?.briefs ?? [];
  assert.ok(base.edition && lead && firstBrief);
  const sharedPrimary = lead.sources[0];
  assert.ok(sharedPrimary);
  const shared = {
    ...base,
    edition: {
      ...base.edition,
      lead_story: { ...lead, sources: [sharedPrimary, sharedSecondary, leadExtra] },
      briefs: [{ ...firstBrief, sources: [sharedPrimary, sharedSecondary, briefExtra] }],
    },
  };
  open(t, "/territory-radar", routes({ snapshot: () => json(200, shared) }));
  await settle();

  const leadButton = buttonNamed("Read source & matches", ".radar-lead");
  const briefButton = buttonNamed("Read source & matches", '[aria-labelledby="radar-briefs-heading"]');
  assert.ok(leadButton && briefButton && leadButton !== briefButton);
  const others = () =>
    [...($("aside.radar-pane")?.querySelectorAll<HTMLElement>(".radar-pane-sources button") ?? [])].map(
      (node) => node.textContent,
    );

  briefButton.focus();
  briefButton.click();
  await settle();
  assert.deepEqual(others(), ["Shared Agenda Desk · Announced", "Brief Utility Desk · Approved"]);

  // Following a citation shared with the lead still keeps the brief's own third citation in the pane.
  buttonNamed("Shared Agenda Desk · Announced", ".radar-pane")?.click();
  await settle();
  assert.equal(new URLSearchParams(dom.window.location.search).get("item"), sharedSecondaryId);
  assert.deepEqual(others(), ["Escambia Development Review Committee · Hearing set", "Brief Utility Desk · Approved"]);

  buttonNamed("Brief Utility Desk · Approved", ".radar-pane")?.click();
  await settle();
  assert.equal(new URLSearchParams(dom.window.location.search).get("item"), SIGNAL_D);
  assert.deepEqual(others(), ["Escambia Development Review Committee · Hearing set", "Shared Agenda Desk · Announced"]);

  dom.window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape" }));
  await settle();
  assert.ok(!$("aside.radar-pane"));
  assert.ok(dom.window.document.activeElement === briefButton, "Escape returns focus to the brief's opener");

  leadButton.focus();
  leadButton.click();
  await settle();
  assert.deepEqual(others(), ["Shared Agenda Desk · Announced", "Lead Traffic Desk · Filed"]);
  buttonNamed("Lead Traffic Desk · Filed", ".radar-pane")?.click();
  await settle();
  assert.equal(new URLSearchParams(dom.window.location.search).get("item"), leadExtraId);
  dom.window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape" }));
  await settle();
  assert.ok(!$("aside.radar-pane"));
  assert.ok(dom.window.document.activeElement === leadButton, "Escape returns focus to the lead's opener");

  briefButton.click();
  await settle();
  assert.deepEqual(others(), ["Shared Agenda Desk · Announced", "Brief Utility Desk · Approved"]);
  leadButton.click();
  await settle();
  assert.deepEqual(others(), ["Shared Agenda Desk · Announced", "Lead Traffic Desk · Filed"]);
  dom.window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape" }));
  await settle();
  assert.ok(dom.window.document.activeElement === leadButton, "Escape returns focus to the switched opener");
});

test("reopening a story after dismissing a secondary citation restores that citation in the open pane on Undo", async (t) => {
  const leadExtraId = "00000000-0000-4000-8000-00000000a006";
  const leadExtra = card(leadExtraId, {
    title: "Westside surgery center traffic study",
    source_name: "Lead Traffic Desk",
    stage: "filed",
    my_state: null,
  });
  const briefExtra = card(SIGNAL_D, {
    title: "Westside surgery center utility permit",
    source_name: "Brief Utility Desk",
    stage: "approved",
    my_state: null,
  });
  const base = snapshot();
  const lead = base.edition?.lead_story;
  const [firstBrief] = base.edition?.briefs ?? [];
  assert.ok(base.edition && lead && firstBrief);
  const sharedPrimary = lead.sources[0];
  assert.ok(sharedPrimary);

  const runUndoScenario = async (omitDismissedOnReload: boolean) => {
    let briefExtraState: RadarPartnerState | null = null;
    const currentSnapshot = () => {
      const briefSources =
        omitDismissedOnReload && briefExtraState === "dismissed"
          ? [sharedPrimary]
          : [sharedPrimary, { ...briefExtra, my_state: briefExtraState }];
      return {
        ...base,
        edition: {
          ...base.edition,
          lead_story: { ...lead, sources: [sharedPrimary, leadExtra] },
          briefs: [{ ...firstBrief, sources: briefSources }],
        },
      };
    };
    open(
      t,
      "/territory-radar",
      routes({
        snapshot: () => json(200, currentSnapshot()),
        save: (path, init) => {
          const itemId = path.split("/").at(-2);
          const sent: { state: RadarPartnerState | null } = JSON.parse(String(init.body));
          if (itemId === SIGNAL_D) briefExtraState = sent.state;
          return json(200, { item_id: itemId, state: sent.state, updated_at: "2026-12-07T13:00:00Z" });
        },
      }),
    );
    await settle();

    const briefButton = () => buttonNamed("Read source & matches", '[aria-labelledby="radar-briefs-heading"]');
    const others = () =>
      [...($("aside.radar-pane")?.querySelectorAll<HTMLElement>(".radar-pane-sources button") ?? [])].map(
        (node) => node.textContent,
      );

    briefButton()?.click();
    await settle();
    assert.deepEqual(others(), ["Brief Utility Desk · Approved"]);

    buttonNamed("Brief Utility Desk · Approved", ".radar-pane")?.click();
    await settle();
    buttonNamed("Dismiss", ".radar-pane")?.click();
    await settle();
    assert.equal(text(".radar-live"), "Signal dismissed.");
    if (!omitDismissedOnReload) {
      assert.deepEqual(others(), ["Escambia Development Review Committee · Hearing set"]);
    }

    buttonNamed("Close", ".radar-pane")?.click();
    await settle();
    assert.ok(!$("aside.radar-pane"));

    briefButton()?.click();
    await settle();
    assert.deepEqual(others(), [], "dismissed citation stays hidden before Undo");

    buttonNamed("Undo", ".radar-notice")?.click();
    await settle();
    assert.equal(text(".radar-live"), "Signal cleared.");
    assert.deepEqual(
      others(),
      ["Brief Utility Desk · Approved"],
      `restored citation reappears in the open pane (${omitDismissedOnReload ? "engine reload" : "client filter"})`,
    );
  };

  await runUndoScenario(false);
  await runUndoScenario(true);
});

test("a rumor keeps its possible matches and unconfirmed label, and a story whose sources are dismissed leaves the paper", async (t) => {
  const rumorMatches = everyCard(snapshot(), (entry) =>
    entry.item_id === SIGNAL_C ? { ...entry, live_matches: leadMatches } : entry,
  );
  open(t, "/territory-radar", routes({ snapshot: () => json(200, rumorMatches) }));
  await settle();
  const rumor = $(".radar-rumor");
  assert.match(rumor?.querySelector(".radar-kicker")?.textContent ?? "", /^Unconfirmed rumor/);
  assert.equal(
    rumor?.querySelector(".radar-story-matches")?.textContent,
    "Space need · Synthetic Surgery Suite Search",
  );
  assert.ok(rumor?.querySelector(`[data-signal-id="${SIGNAL_C}"]`));

  open(
    t,
    "/territory-radar",
    routes({
      snapshot: () =>
        json(
          200,
          everyCard(snapshot(), (entry) => (entry.item_id === SIGNAL_A ? { ...entry, my_state: "dismissed" } : entry)),
        ),
    }),
  );
  await settle();
  assert.ok(!signal(SIGNAL_A), "the dismissed lead leaves this partner's paper");
  assert.equal(text(".radar-lead .radar-headline"), "Bayfront Commons adds shops and offices");
  assert.ok(!$('[aria-labelledby="radar-briefs-heading"]'));

  open(t, "/territory-radar", routes({ snapshot: () => json(200, { ...snapshot(), edition: undefined }) }));
  await settle();
  assert.equal(text(".radar-masthead-title"), "Weekly Edition");
  assert.equal(text(".radar-masthead h2"), "Week of Dec 7");
});

test("the snapshot's missed harvest, quiet week, first run and outage states stay calm", async (t) => {
  const missed = open(
    t,
    "/territory-radar",
    routes({
      snapshot: () =>
        json(200, snapshot({ collector: { last_run_finished_at: "2026-11-30T02:00:00Z", missing: true } })),
    }),
  );
  await settle();
  assert.match(
    text('.radar-banner[data-status="warn"]'),
    /Sunday harvest did not report on schedule\. Last finished Sun, Nov 29/,
  );
  assert.ok(signal(SIGNAL_A), "healthy signals stay visible");
  assert.match(text(".radar-freshness-pill"), /Sunday harvest missed/);
  assert.equal($("button.radar-freshness-pill")?.hasAttribute("disabled"), true, "there is no source list to open");
  assert.equal(missed.calls.length, 2);

  open(
    t,
    "/territory-radar",
    routes({
      snapshot: () =>
        json(
          200,
          snapshot({
            top: [],
            corridors: [],
            rumor_watch: [],
            counts: { stories: 0, items: 0, stage_changes: 0 },
            edition: {
              ...edition({ a: card(SIGNAL_A), b: signalB, c: signalC }),
              lead_story: null,
              briefs: [],
              corridor_dispatches: [],
              rumor_mill: [],
            },
          }),
        ),
    }),
  );
  await settle();
  assert.match(text(".radar-paper"), /Quiet week — no new signals/);

  open(t, "/territory-radar", routes({ snapshot: () => json(404, { error: "not_found" }) }));
  await settle();
  assert.match(text("#host"), /No Weekly Edition yet\. All Signals has every live signal\./);
  buttonNamed("Browse All Signals")?.click();
  await settle();
  assert.equal(dom.window.location.search, "?view=all");

  let answer = json(200, snapshot());
  open(t, "/territory-radar", routes({ snapshot: () => answer }));
  await settle();
  answer = json(503, { error: "database_unavailable" });
  buttonNamed("Refresh")?.click();
  await settle();
  assert.match(text('.radar-banner[data-status="danger"]'), /Weekly Edition may be out of date/);
  assert.ok(signal(SIGNAL_A), "the last snapshot stays on screen");
});

test("All Signals syncs filters with the address and Engine, searches after typing stops, and pages by cursor", async (t) => {
  const { calls } = open(
    t,
    "/territory-radar?view=all&confidence=official&state=watching",
    routes({
      feed: (query) =>
        query.get("before")
          ? json(200, feed([item(SIGNAL_A), signalD]))
          : json(200, feed([item(SIGNAL_A)], "2026-12-06T02:00:00Z|00000000-0000-4000-8000-00000000a001")),
    }),
  );
  await settle();
  const first = feedCalls(calls).at(-1);
  assert.equal(first?.searchParams.get("confidence"), "official");
  assert.equal(first?.searchParams.get("state"), "watching");
  assert.equal(first?.searchParams.get("limit"), "50");
  assert.match(text(".radar-live"), /^1 signal shown$/);

  const category = dom.window.document.querySelectorAll<HTMLSelectElement>("select")[1];
  assert.ok(category);
  category.value = "land_sale";
  category.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  await settle();
  assert.equal(dom.window.location.search, "?view=all&confidence=official&state=watching&category=land_sale");
  assert.equal(feedCalls(calls).at(-1)?.searchParams.get("category"), "land_sale");

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const search = dom.window.document.querySelector<HTMLInputElement>("input[type=search]");
  assert.ok(search);
  const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set;
  setValue?.call(search, "hwy 59");
  search.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  await settle(2);
  const before = feedCalls(calls).length;
  t.mock.timers.tick(249);
  await settle(2);
  assert.equal(feedCalls(calls).length, before, "no search before 250ms");
  t.mock.timers.tick(1);
  await settle();
  assert.equal(feedCalls(calls).at(-1)?.searchParams.get("q"), "hwy 59");
  assert.match(dom.window.location.search, /q=hwy\+59/);
  t.mock.timers.reset();

  buttonNamed("Clear filters", ".radar-band")?.click();
  await settle();
  assert.equal(dom.window.location.search, "?view=all");
  assert.equal(search.value, "");

  buttonNamed("Load more signals")?.click();
  await settle();
  const page = feedCalls(calls).at(-1);
  assert.equal(page?.searchParams.get("before"), "2026-12-06T02:00:00Z|00000000-0000-4000-8000-00000000a001");
  assert.deepEqual(
    $$(".radar-row").map((row) => row.dataset.signalId),
    [SIGNAL_A, SIGNAL_D],
  );
  assert.ok(!buttonNamed("Load more signals"));
});

test("unrecognized filters in a link fall back to defaults with a notice", async (t) => {
  const { calls } = open(t, "/territory-radar?view=all&corridor=atlantis&state=all", routes({}));
  await settle();
  assert.equal(dom.window.location.search, "?view=all");
  assert.match(text(".radar-live"), /not recognized, so they were cleared/);
  assert.ok(feedCalls(calls).every((url) => !url.searchParams.has("corridor")));
  assert.ok(feedCalls(calls).every((url) => url.searchParams.get("state") === "active"));
});

test("the reading pane shows full evidence, a safe source link and Ask Doc, and Escape returns focus", async (t) => {
  open(t, "/territory-radar", routes({}));
  await settle();
  const trigger = signal(SIGNAL_A);
  trigger?.focus();
  trigger?.click();
  await settle();
  assert.equal(new URLSearchParams(dom.window.location.search).get("item"), SIGNAL_A);
  const pane = $("aside.v2-pane.radar-pane");
  assert.ok(pane);
  assert.equal(dom.window.document.activeElement?.textContent, "Westside Outpatient Surgery Center site plan review");
  assert.match(pane.textContent ?? "", /Development review committee set a hearing/);
  assert.match(pane.textContent ?? "", /JurisdictionEscambia County/);
  assert.match(pane.textContent ?? "", /LocationSynthetic Parkway corridor/);
  assert.match(pane.textContent ?? "", /Hearing set, moved from Filed on Sat, Dec 5/);
  assert.match(pane.textContent ?? "", /Source typeAgendas and review committees/);
  assert.match(pane.textContent ?? "", /Corroboration2 more sources/);
  const link = pane.querySelector("a[target]");
  assert.equal(link?.getAttribute("href"), "https://example.test/agenda/101");
  assert.equal(link?.getAttribute("rel"), "noopener noreferrer");
  assert.equal(link?.getAttribute("target"), "_blank");
  const ask = pane.querySelector<HTMLAnchorElement>("a.radar-ask");
  const askUrl = new URL(ask?.getAttribute("href") ?? "", "https://app.example.test");
  assert.equal(askUrl.pathname, "/doc-chats");
  assert.equal(askUrl.search, "");
  assert.match(new URLSearchParams(askUrl.hash.slice(1)).get("question") ?? "", /Westside Outpatient Surgery Center/);
  assert.equal(ask?.textContent, "Ask Doc about this signal");

  dom.window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape" }));
  await settle();
  assert.ok(!$("aside.radar-pane"));
  assert.equal(new URLSearchParams(dom.window.location.search).has("item"), false);
  assert.ok(dom.window.document.activeElement === signal(SIGNAL_A), "focus returns to the opening card");

  signal(SIGNAL_B)?.click();
  await settle();
  const withheld = $("aside.radar-pane");
  assert.ok(!withheld?.querySelector("a[target]"), "a javascript: source is never a link");
  assert.match(withheld?.textContent ?? "", /SourceSynthetic regional business journal/);
});

test("a deep link opens its signal once the reads land, and a phone gets a closable bottom sheet", async (t) => {
  open(t, `/territory-radar?item=${SIGNAL_C}`, routes({}), true);
  await settle();
  const sheet = $("dialog.v2-sheet.radar-sheet");
  assert.ok(sheet?.hasAttribute("open"));
  assert.ok(!$("aside.radar-pane"));
  assert.match(sheet?.textContent ?? "", /Unconfirmed rumor\. Verify before acting on it\./);
  sheet?.dispatchEvent(new dom.window.Event("cancel", { cancelable: true }));
  await settle();
  assert.ok(!$("dialog.radar-sheet"));
  assert.equal(new URLSearchParams(dom.window.location.search).has("item"), false);
});

test("Watch saves privately, Dismiss hides the card with Undo, and a failed Pin rolls back", async (t) => {
  const saves: { state: RadarPartnerState | null }[] = [];
  let failNext = false;
  let saved: RadarPartnerState | null = null;
  const mine = (entry: RadarCard) => (entry.item_id === SIGNAL_A ? { ...entry, my_state: saved } : entry);
  const { calls } = open(
    t,
    `/territory-radar?item=${SIGNAL_A}`,
    routes({
      snapshot: () => json(200, everyCard(snapshot(), mine)),
      save: (_path, init) => {
        const sent: { state: RadarPartnerState | null } = JSON.parse(String(init.body));
        saves.push(sent);
        if (failNext) return json(503, { error: "database_unavailable" });
        saved = sent.state;
        return json(200, { item_id: SIGNAL_A, state: sent.state, updated_at: "2026-12-07T13:00:00Z" });
      },
    }),
  );
  await settle();
  buttonNamed("Watch", ".radar-pane")?.click();
  await settle();
  assert.deepEqual(saves.at(-1), { state: "watching" });
  assert.equal(buttonNamed("Watch", ".radar-pane")?.getAttribute("aria-pressed"), "true");
  assert.match(text(".radar-lead"), /Watching/, "the paper's badge follows the pane");
  assert.equal(text(".radar-live"), "Watching this signal.");

  failNext = true;
  buttonNamed("Pin", ".radar-pane")?.click();
  await settle();
  assert.deepEqual(saves.at(-1), { state: "pinned" });
  assert.equal(buttonNamed("Pin", ".radar-pane")?.getAttribute("aria-pressed"), "false");
  assert.equal(buttonNamed("Watch", ".radar-pane")?.getAttribute("aria-pressed"), "true", "rolled back to Watching");
  assert.match(text(".radar-live"), /Couldn't save that change/);
  assert.ok(buttonNamed("Try again", ".radar-notice"));

  failNext = false;
  const snapshotsBefore = calls.filter(({ path }) => path.endsWith("/snapshot")).length;
  buttonNamed("Dismiss", ".radar-pane")?.click();
  await settle();
  assert.deepEqual(saves.at(-1), { state: "dismissed" });
  assert.ok(!signal(SIGNAL_A), "dismissed signals leave the active snapshot");
  assert.equal(text(".radar-live"), "Signal dismissed.");
  assert.equal(calls.filter(({ path }) => path.endsWith("/snapshot")).length, snapshotsBefore + 1);
  buttonNamed("Undo", ".radar-notice")?.click();
  await settle();
  assert.deepEqual(saves.at(-1), { state: "watching" });
  assert.ok(signal(SIGNAL_A), "Undo restores the signal");
  assert.ok(calls.every(({ method, path }) => method === "GET" || path.endsWith(`/items/${SIGNAL_A}/state`)));
});

test("sign-out mid-read hides private state, closes the pane and ignores the late answer", async (t) => {
  let release: (response: Response) => void = () => {};
  let hold = false;
  const { calls } = open(
    t,
    `/territory-radar?view=all&item=${SIGNAL_A}`,
    routes({
      feed: () =>
        hold
          ? new Promise<Response>((resolve) => {
              release = resolve;
            })
          : json(200, feed([item(SIGNAL_A, { my_state: "pinned" })])),
    }),
  );
  await settle();
  assert.ok($("aside.radar-pane"));
  assert.match($$(".radar-row")[0]?.textContent ?? "", /Pinned/);
  hold = true;
  buttonNamed("Refresh")?.click();
  await settle();
  const reads = calls.length;

  dom.window.dispatchEvent(new dom.window.Event("doctorcre-session-invalidated"));
  await settle();
  assert.ok(!$("aside.radar-pane"));
  assert.equal($$(".radar-row").length, 0);
  assert.ok(!$(".radar-freshness-pill"));
  assert.ok(!$("#radar-tab-all"));
  assert.match(text(".radar-live"), /Your session ended\. Sign in again/);
  assert.equal(new URLSearchParams(dom.window.location.search).has("item"), false);
  release(json(200, feed([item(SIGNAL_A, { my_state: "pinned" })])));
  await settle();
  assert.equal($$(".radar-row").length, 0, "no late answer repaints");
  assert.equal(calls.length, reads, "a retired screen starts no read");
});

test("pressing '/' in All Signals focuses the search field instead of opening the app-shell quick switcher", async (t) => {
  let quickSwitcherOpened = 0;
  const shortcuts = mountKeyboardShortcuts({
    root: dom.window.document,
    openSearch: () => {
      quickSwitcherOpened += 1;
    },
  });
  t.after(() => shortcuts.dispose());

  open(t, "/territory-radar?view=all", routes({}));
  await settle();
  const search = dom.window.document.querySelector<HTMLInputElement>("input.radar-search[type=search]");
  assert.ok(search);
  assert.equal(search.hasAttribute("data-slash-search"), true);
  // jsdom has no layout engine, so stub a non-empty rect matching a visible input on screen.
  search.getClientRects = () => ({ length: 1 }) as unknown as DOMRectList;

  dom.window.document.body.focus();
  dom.window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "/", cancelable: true }));
  assert.equal(dom.window.document.activeElement, search);
  assert.equal(quickSwitcherOpened, 0);
});

test("phone layout keeps freshness pill outside the clipped tabbar and enforces 44px touch targets for pill and sheet links", async (t) => {
  open(
    t,
    `/territory-radar?item=${SIGNAL_A}`,
    routes({
      snapshot: () =>
        json(200, {
          ...snapshot(),
          source_issues: [
            {
              name: "Example County Agendas",
              jurisdiction: "Example County",
              last_status: "failed",
              last_error_kind: "timeout",
              last_ok_at: null,
            },
          ],
        }),
    }),
    true,
  );
  await settle();

  const tabs = $("#tabs");
  const subbar = $("#host .radar-panel > .radar-subbar");
  assert.ok(tabs?.querySelector("#radar-tab-snapshot"));
  assert.ok(tabs?.querySelector("#radar-tab-all"));
  assert.ok(tabs?.querySelector(".radar-refresh"));
  assert.equal(tabs?.querySelector(".radar-freshness-pill"), null, "freshness pill is not squeezed inside #tabs");

  const pill = subbar?.querySelector<HTMLButtonElement>(".radar-freshness-pill");
  assert.ok(pill, "freshness pill renders in its dedicated non-clipped subbar on phone");
  pill.click();
  await settle(2);
  assert.ok(subbar?.querySelector("#radar-freshness-note"), "freshness popover opens inside the unclipped subbar");
  assert.equal(tabs?.querySelector("#radar-freshness-note"), null);

  const sheetLink = $("dialog.v2-sheet.radar-sheet .radar-facts a[target='_blank']");
  assert.equal(sheetLink?.getAttribute("href"), "https://example.test/agenda/101");

  const css = readFileSync(new URL("../../../css/territory-radar.css", import.meta.url), "utf8");
  const touchBlock = css.slice(css.indexOf("@media (max-width: 760px)"));
  assert.match(touchBlock, /\.radar-freshness-pill\s*\{[^}]*min-inline-size:\s*44px/);
  assert.match(touchBlock, /\.radar-freshness-note\s*\{[^}]*inset-inline-start:\s*0;\s*inset-inline-end:\s*auto/);
  assert.match(
    touchBlock,
    /\.radar-sheet a:not\(\.v2-btn\)\s*\{[^}]*display:\s*inline-flex;[^}]*align-items:\s*center;[^}]*min-block-size:\s*44px/,
  );
});

test("the direct route and quick switcher register Territory Radar in the v2 shell", async () => {
  const { routeContract, routeEntries, switcherUtilityPages } = await import("../js/routes.ts");
  assert.equal(routeContract.routes["/territory-radar"], "territory-radar.html");
  assert.deepEqual(
    routeEntries.find(([path]) => path === "/territory-radar"),
    ["/territory-radar", "territory-radar.html", "/business"],
  );
  assert.deepEqual(
    switcherUtilityPages.find(({ href }) => href === "/territory-radar"),
    { label: "Territory Radar", href: "/territory-radar" },
  );
  const bundle = readFileSync(new URL("../../../scripts/ui-bundle.ts", import.meta.url), "utf8");
  assert.match(bundle, /"ui-territory-radar": "territory-radar",/);
  const page = readFileSync(new URL("../../../territory-radar.html", import.meta.url), "utf8");
  for (const sheet of ["tokens", "primitives", "system", "app-shell", "territory-radar"])
    assert.match(page, new RegExp(`<link rel="stylesheet" href="/css/${sheet}\\.css">`));
  assert.match(
    page,
    /<div id="appShell"><\/div><script type="module" src="\/js\/ui-app-shell\.generated\.js"><\/script>/,
  );
  assert.match(page, /<script type="module" src="\/js\/ui-territory-radar\.generated\.js" data-page-entry><\/script>/);
  assert.match(page, /<a class="skip" href="#main">/);
  assert.match(page, /data-layout-slot="title"/);
});

test("All Signals and the reading pane show the match, competing reports and native links", async (t) => {
  const live: RadarLiveMatches = {
    targets: [
      {
        kind: "space_need",
        id: SIGNAL_B,
        name: "Example Dental Search",
        segment: null,
        next_move: "research",
        constraints: [
          { kind: "place", text: "Example Market" },
          { kind: "use", text: "behavioral" },
          { kind: "stage", text: "Permitted" },
        ],
      },
      {
        kind: "lead",
        id: SIGNAL_C,
        name: "Example Dental Lead",
        segment: "expansion",
        next_move: "visit",
        constraints: [{ kind: "use", text: "Dental" }],
      },
    ],
    conflicts: ["area"],
    sources: [
      {
        name: "Example County",
        url: "https://records.example.test/permit",
        at: "2026-12-04T18:00:00Z",
        date_kind: "published",
        stage: "permitted",
        area: "4,000 sf",
        delivery: null,
        use: "Dental",
      },
      {
        name: "Example Journal",
        url: "https://journal.example.test/project",
        at: "2026-12-05T18:00:00Z",
        date_kind: "detected",
        stage: "permitted",
        area: "5,000 sf",
        delivery: null,
        use: "Dental",
      },
    ],
  };
  const { host } = open(
    t,
    `/territory-radar?view=all&item=${SIGNAL_D}`,
    routes({
      feed: () =>
        json(
          200,
          feed([
            {
              ...item(SIGNAL_A),
              location_text: "Example Outpatient Clinic",
              source_name: "example.test via Google News",
              source_item_ids: [SIGNAL_D],
              live_matches: live,
            },
          ]),
        ),
    }),
  );
  await settle();
  assert.match(host.querySelector(".radar-rows summary")?.textContent ?? "", /2 possible matches/);
  assert.match(
    host.querySelector(".radar-rows .v2-row-meta")?.textContent ?? "",
    /^Pensacola · Escambia · Medical · Example Outpatient Clinic · Dec \d+$/,
  );
  const row = host.querySelector(".radar-rows li");
  const pane = host.querySelector(".radar-pane");
  for (const region of [row, pane]) {
    assert.ok(region);
    assert.match(region.textContent ?? "", /Competing reports.*Size/s);
    assert.match(region.textContent ?? "", /Example Market · Behavioral health/);
    assert.match(region.textContent ?? "", /Published Dec 4, 2026.*Detected Dec 5, 2026/s);
    assert.doesNotMatch(region.textContent ?? "", /Research the reported plans/);
    assert.match(region.textContent ?? "", /Visit the site/);
    assert.equal(region.querySelector('a[href^="/deals?deal="]')?.getAttribute("href"), `/deals?deal=${SIGNAL_B}`);
    assert.ok(region.querySelector(`a[href="/leads/${SIGNAL_C}"]`));
    assert.ok(region.querySelector('a[href="https://journal.example.test/project"]'));
    assert.doesNotMatch(region.textContent ?? "", /available (space|now)|send outreach/i);
  }
  const stored = snapshot({ top: [card(SIGNAL_A, { source_item_ids: [SIGNAL_D] })], edition: undefined });
  const cached = feed([{ ...item(SIGNAL_A), source_item_ids: [SIGNAL_D], live_matches: live }]);
  assert.equal(findSignal(SIGNAL_D, stored, cached, "snapshot")?.live_matches, undefined);
  assert.deepEqual(findSignal(SIGNAL_D, stored, cached, "all")?.live_matches, live);
  assert.equal(host.querySelector(".radar-rows button a, .radar-pane [style], .radar-rows [style]"), null);
});

test("the freshness popover names each source without coverage and closes when the view changes", async (t) => {
  const issues = [
    {
      name: "Example County Agendas",
      jurisdiction: "Example County",
      last_status: "failed",
      last_error_kind: "blocked",
      last_ok_at: "2026-12-14T02:40:00Z",
    },
    {
      name: "Sample City Permits",
      jurisdiction: "Sample City",
      last_status: "not_run",
      last_error_kind: null,
      last_ok_at: null,
    },
  ] as const;
  open(t, "/territory-radar", routes({ snapshot: () => json(200, { ...snapshot(), source_issues: issues }) }));
  await settle();
  $(".radar-freshness-pill")?.click();
  await settle(2);
  assert.deepEqual(
    [...document.querySelectorAll("#radar-freshness-note li")].map((item) => item.textContent),
    ["Example County Agendas: last read Dec 13", "Sample City Permits: no successful read yet"],
  );
  assert.doesNotMatch(text("#radar-freshness-note"), /publish normally/);
  const switchTo = async (tab: "weeks" | "all") => {
    $(`#radar-tab-${tab}`)?.click();
    await settle(2);
    assert.equal($("#radar-freshness-note"), null, `switching to ${tab} closes the popover`);
    assert.equal($(".radar-freshness-pill")?.getAttribute("aria-expanded"), "false");
    $(".radar-freshness-pill")?.click();
    await settle(2);
    assert.ok($("#radar-freshness-note"));
  };
  await switchTo("weeks");
  await switchTo("all");
});

test("the source freshness pill shows coverage gaps only", async (t) => {
  const withSources = (sources: RadarFeed["sources"]) =>
    routes({
      feed: () => json(200, { ...feed(), sources }),
    });

  open(
    t,
    "/territory-radar",
    withSources({ enabled: 61, ok_last_run: 49, failed_last_run: 10, last_run_finished_at: "2026-12-07T02:14:00Z" }),
  );
  await settle();
  const both = $(".radar-freshness-pill");
  assert.equal(both?.textContent, "12 sources missed this week");
  assert.equal(both?.getAttribute("data-status"), "warn");
  both?.click();
  await settle(2);

  open(
    t,
    "/territory-radar",
    withSources({ enabled: 61, ok_last_run: 60, failed_last_run: 0, last_run_finished_at: "2026-12-07T02:14:00Z" }),
  );
  await settle();
  const oneUnrun = $(".radar-freshness-pill");
  assert.equal(oneUnrun?.textContent, "1 source missed this week");
  assert.equal(oneUnrun?.getAttribute("data-status"), "warn");
  oneUnrun?.click();
  await settle(2);

  open(
    t,
    "/territory-radar",
    withSources({ enabled: 54, ok_last_run: 54, failed_last_run: 0, last_run_finished_at: "2026-12-07T02:14:00Z" }),
  );
  await settle();
  assert.equal($(".radar-freshness-pill"), null);

  open(
    t,
    "/territory-radar",
    withSources({ enabled: 5, ok_last_run: 4, failed_last_run: 2, last_run_finished_at: "2026-12-07T02:14:00Z" }),
  );
  await settle();
  const clamped = $(".radar-freshness-pill");
  assert.equal(clamped?.textContent, "2 sources missed this week");
  assert.doesNotMatch(clamped?.textContent ?? "", /not run/);
});
