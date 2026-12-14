/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import type { RadarCard, RadarFeed, RadarItem, RadarSnapshot } from "../../../../shared/territory-radar-wire.ts";
import {
  askDocHref,
  askDocQuestion,
  corridorLabel,
  DEFAULT_RADAR_FILTERS,
  feedQuery,
  filtersActive,
  filtersFromParams,
  findSignal,
  formatCentralDate,
  formatCentralDateTime,
  formatWeekOf,
  parseRadarFeed,
  parseRadarSnapshot,
  parseRadarStateResponse,
  RADAR_FEED_STATES,
  type RadarFeedState,
  type RadarSnapshotView,
  radarCardVisible,
  radarCollapsedKey,
  radarWeekOf,
  safeSourceUrl,
  signalFromCard,
  signalFromItem,
  snapshotCards,
  withFilters,
} from "./model.ts";

// Synthetic Gulf Coast signals; no real client, contact, deal, address or person appears here.
const SIGNAL_A = "00000000-0000-4000-8000-00000000a001";
const SIGNAL_B = "00000000-0000-4000-8000-00000000a002";
const SIGNAL_C = "00000000-0000-4000-8000-00000000a003";
const SIGNAL_D = "00000000-0000-4000-8000-00000000a004";

const item = (overrides: Partial<RadarItem> = {}): RadarItem => ({
  id: SIGNAL_A,
  story_key: "a".repeat(64),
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
  relevance: 88,
  title: "Westside Outpatient Surgery Center site plan review",
  summary: "Development review committee set a hearing for a synthetic outpatient surgery center site plan.",
  location_text: "Synthetic Parkway corridor",
  source_url: "https://example.test/agenda/101",
  source_name: "Escambia Development Review Committee",
  published_at: "2026-12-04T18:00:00Z",
  detected_at: "2026-12-06T02:00:00Z",
  my_state: null,
  ...overrides,
});

const card = (overrides: Partial<RadarCard> = {}): RadarCard => ({
  item_id: SIGNAL_A,
  title: "Westside Outpatient Surgery Center site plan review",
  summary: "Development review committee set a hearing for a synthetic outpatient surgery center site plan.",
  corridor: "pensacola",
  category: "medical",
  stage: "hearing_scheduled",
  previous_stage: "filed",
  confidence: "official",
  signal_tier: 1,
  relevance: 88,
  source_name: "Escambia Development Review Committee",
  source_url: "https://example.test/agenda/101",
  published_at: "2026-12-04T18:00:00Z",
  my_state: null,
  corroborations: 2,
  ...overrides,
});

const snapshot = (): RadarSnapshot => ({
  schema_version: "territory-radar-snapshot.v1",
  week_of: "2026-12-07",
  window: { from: "2026-11-30T12:30:00Z", to: "2026-12-07T12:30:00Z" },
  collector: { last_run_finished_at: "2026-12-07T02:14:00Z", missing: false },
  top: [card()],
  corridors: [
    {
      corridor: "pensacola",
      label: "Pensacola · Escambia",
      group: "core",
      items: [card()],
      more: 0,
    },
    {
      corridor: "eastern-shore",
      label: "Eastern Shore · Daphne · Fairhope · Spanish Fort",
      group: "core",
      items: [
        card({
          item_id: SIGNAL_B,
          title: "Bayfront Commons Phase II retail and office pad",
          corridor: "eastern-shore",
          category: "mixed_use",
          stage: "announced",
          previous_stage: null,
          confidence: "reported",
          signal_tier: 4,
          my_state: "pinned",
          corroborations: 0,
        }),
      ],
      more: 3,
    },
  ],
  rumor_watch: [
    card({
      item_id: SIGNAL_C,
      title: "Drive-thru coffee concept rumored near the State Road 85 corridor",
      corridor: "okaloosa",
      category: "restaurant",
      stage: "rumored",
      previous_stage: null,
      confidence: "rumor",
      signal_tier: 4,
      corroborations: 0,
    }),
  ],
  counts: { stories: 7, items: 9, stage_changes: 2 },
});

const feed = (): RadarFeed => ({
  schema_version: "territory-radar-feed.v1",
  items: [item()],
  next_before: "2026-12-06T02:00:00Z|00000000-0000-4000-8000-00000000a001",
  sources: { enabled: 54, ok_last_run: 52, failed_last_run: 2, last_run_finished_at: "2026-12-07T02:14:00Z" },
});

test("the Weekly Edition parses with its cited cards, which the reading pane finds first", () => {
  const tower = card({ item_id: SIGNAL_D, title: "Harbor Regional Hospital patient tower" });
  const story = {
    headline: "Harbor Regional Hospital goes vertical",
    kicker: "Pensacola · Medical",
    corridor: "pensacola",
    category: "medical",
    writeup: "A four-story tower is coming.",
    why_it_matters: "More beds bring more staff to nearby offices.",
    sources: [tower],
  } as const;
  const edition = {
    masthead: "Gulf Coast Development Dispatch",
    editors_note: "A tall week.",
    lead_story: story,
    briefs: [],
    corridor_dispatches: [],
    rumor_mill: [],
    composed_by: "editorial",
    composed_at: "2026-12-07T03:00:00Z",
  } as const;
  const parsed = parseRadarSnapshot({ ...snapshot(), edition });
  assert.deepEqual(parsed?.edition, edition);
  assert.ok(parsed);
  assert.deepEqual(
    snapshotCards(parsed).map(({ item_id }) => item_id),
    [SIGNAL_D, SIGNAL_A, SIGNAL_B, SIGNAL_C],
  );
  assert.equal(findSignal(SIGNAL_D, parsed, null, "snapshot")?.title, "Harbor Regional Hospital patient tower");
  assert.equal(
    parseRadarSnapshot({ ...snapshot(), edition: { ...edition, lead_story: { ...story, sources: [] } } }),
    null,
  );
  assert.equal(parseRadarSnapshot({ ...snapshot(), edition: { ...edition, composed_by: "ghostwriter" } }), null);
});

test("snapshot parsing is jitless, strict about the contract, and keeps the shared corridor labels", () => {
  assert.equal(z.config().jitless, true);
  const parsed = parseRadarSnapshot(snapshot());
  assert.ok(parsed);
  assert.equal(parsed.corridors[1]?.label, "Eastern Shore · Daphne · Fairhope · Spanish Fort");
  assert.equal(parsed.corridors[1]?.more, 3);
  const unlabelled = { ...snapshot(), corridors: [{ corridor: "mobile", items: [], more: 0 }] };
  assert.deepEqual(parseRadarSnapshot(unlabelled)?.corridors[0], {
    corridor: "mobile",
    label: "Mobile",
    group: "core",
    items: [],
    more: 0,
  });

  assert.equal(parseRadarSnapshot({ ...snapshot(), schema_version: "territory-radar-snapshot.v2" }), null);
  assert.equal(parseRadarSnapshot({ ...snapshot(), week_of: "next monday" }), null);
  assert.equal(parseRadarSnapshot({ ...snapshot(), counts: { stories: -1, items: 0, stage_changes: 0 } }), null);
  assert.equal(parseRadarSnapshot({ ...snapshot(), top: [{ ...card(), stage: "demolished" }] }), null);
  assert.equal(parseRadarSnapshot({ ...snapshot(), top: [{ ...card(), corridor: "atlantis" }] }), null);
  assert.equal(parseRadarSnapshot({ ...snapshot(), rumor_watch: [{ ...card(), my_state: "starred" }] }), null);
  assert.equal(parseRadarSnapshot({ ...snapshot(), collector: { missing: "yes" } }), null);
  assert.equal(parseRadarSnapshot(null), null);
  assert.equal(parseRadarSnapshot("<html>"), null);
});

test("feed and state responses parse only the published shapes", () => {
  const parsed = parseRadarFeed({ ...feed(), items: [{ ...item(), surplus: "dropped" }] });
  assert.ok(parsed);
  assert.equal(parsed.items[0]?.id, SIGNAL_A);
  assert.equal("surplus" in (parsed.items[0] ?? {}), false);
  assert.equal(parsed.sources.failed_last_run, 2);
  assert.equal(parseRadarFeed({ ...feed(), schema_version: "territory-radar-snapshot.v1" }), null);
  assert.equal(parseRadarFeed({ ...feed(), items: [{ ...item(), signal_tier: 6 }] }), null);
  assert.equal(parseRadarFeed({ ...feed(), items: [{ ...item(), confidence: "certain" }] }), null);
  assert.equal(parseRadarFeed({ ...feed(), next_before: 7 }), null);
  assert.equal(parseRadarFeed({ ...feed(), sources: { enabled: 54 } }), null);

  assert.deepEqual(
    parseRadarStateResponse({ item_id: SIGNAL_A, state: "pinned", updated_at: "2026-12-07T13:00:00Z" }),
    {
      item_id: SIGNAL_A,
      state: "pinned",
      updated_at: "2026-12-07T13:00:00Z",
    },
  );
  assert.deepEqual(parseRadarStateResponse({ item_id: SIGNAL_A, state: null, updated_at: null }), {
    item_id: SIGNAL_A,
    state: null,
    updated_at: null,
  });
  assert.equal(parseRadarStateResponse({ item_id: SIGNAL_A, state: "archived", updated_at: null }), null);
  assert.equal(parseRadarStateResponse({ state: "pinned", updated_at: null }), null);
});

test("only absolute http and https source links are rendered", () => {
  assert.equal(safeSourceUrl("https://example.test/agenda/101"), "https://example.test/agenda/101");
  assert.equal(safeSourceUrl("http://example.test/notice?id=7"), "http://example.test/notice?id=7");
  assert.equal(safeSourceUrl("HTTPS://EXAMPLE.TEST/A"), "HTTPS://EXAMPLE.TEST/A");
  for (const unsafe of [
    "javascript:alert(1)",
    " javascript:alert(1)",
    "data:text/html,hi",
    "vbscript:msgbox",
    "ftp://example.test/file",
    "//example.test/agenda",
    "/territory-radar",
    "https:/missing-slash",
    "https://",
    "",
  ])
    assert.equal(safeSourceUrl(unsafe), null, unsafe);
});

test("the Monday card window runs Monday 06:30 through Wednesday 23:59 Central across daylight saving", () => {
  const visible = (iso: string) => radarCardVisible(new Date(iso));
  // December is Central Standard Time (UTC-6).
  assert.equal(visible("2026-12-07T12:29:00Z"), false, "Monday 06:29 CST");
  assert.equal(visible("2026-12-07T12:30:00Z"), true, "Monday 06:30 CST");
  assert.equal(visible("2026-12-08T18:00:00Z"), true, "Tuesday noon CST");
  assert.equal(visible("2026-12-10T05:59:00Z"), true, "Wednesday 23:59 CST");
  assert.equal(visible("2026-12-10T06:00:00Z"), false, "Thursday 00:00 CST");
  assert.equal(visible("2026-12-13T18:00:00Z"), false, "Sunday CST");
  assert.equal(visible("2026-12-07T05:59:00Z"), false, "Sunday 23:59 CST is Monday in UTC");
  // March 15, 2027 is the first Monday of Central Daylight Time (UTC-5).
  assert.equal(visible("2027-03-15T11:29:00Z"), false, "Monday 06:29 CDT");
  assert.equal(visible("2027-03-15T11:30:00Z"), true, "Monday 06:30 CDT");
  assert.equal(visible("2027-03-18T04:59:00Z"), true, "Wednesday 23:59 CDT");
  assert.equal(visible("2027-03-18T05:00:00Z"), false, "Thursday 00:00 CDT");
  // November 2, 2026 is the first Monday back on standard time.
  assert.equal(visible("2026-11-02T12:29:00Z"), false, "Monday 06:29 CST after fall back");
  assert.equal(visible("2026-11-02T12:30:00Z"), true, "Monday 06:30 CST after fall back");
});

test("the radar week and Home collapse key follow the Central Monday", () => {
  assert.equal(radarWeekOf(new Date("2026-12-14T05:30:00Z")), "2026-12-07", "Sunday 23:30 CST");
  assert.equal(radarWeekOf(new Date("2026-12-14T06:10:00Z")), "2026-12-14", "Monday 00:10 CST");
  assert.equal(radarWeekOf(new Date("2026-12-10T05:59:00Z")), "2026-12-07", "Wednesday 23:59 CST");
  assert.equal(radarCollapsedKey("2026-12-07"), "doctorcre.home.radarCollapsed:2026-12-07");
});

test("dates read in Central time and fail quietly on an unreadable timestamp", () => {
  assert.equal(formatWeekOf("2026-12-07"), "Week of Dec 7");
  assert.equal(formatCentralDate("2026-12-07T02:14:00Z"), "Dec 6, 2026");
  assert.match(formatCentralDateTime("2026-12-07T02:14:00Z") ?? "", /^Sun, Dec 6, 8:14\sPM CST$/);
  assert.match(formatCentralDateTime("2027-03-15T11:30:00Z") ?? "", /6:30\sAM CDT$/);
  assert.equal(formatCentralDate("not a date"), null);
  assert.equal(formatCentralDateTime(null), null);
});

test("Ask Doc opens with the signal question in the fragment and never in the query", () => {
  const signal = findSignal(SIGNAL_A, snapshot(), feed());
  assert.ok(signal);
  const href = askDocHref(signal);
  const url = new URL(href, "https://app.example.test");
  assert.equal(url.pathname, "/doc-chats");
  assert.equal(url.search, "");
  const question = new URLSearchParams(url.hash.slice(1)).get("question");
  assert.equal(question, askDocQuestion(signal));
  assert.match(question ?? "", /"Westside Outpatient Surgery Center site plan review"/);
  assert.match(question ?? "", /Pensacola · Escambia/);
  assert.match(question ?? "", /Synthetic Parkway corridor, Escambia County/);
  assert.match(question ?? "", /Hearing set stage as of Dec 4, 2026/);

  const awkward = { ...signal, title: 'Pier & Plaza #2 "Phase" 100% + more?', location_text: null, jurisdiction: null };
  const awkwardQuestion = new URLSearchParams(new URL(askDocHref(awkward), "https://app.example.test").hash.slice(1));
  assert.equal(awkwardQuestion.get("question"), askDocQuestion(awkward));
  assert.equal([...awkwardQuestion.keys()].length, 1);
});

test("snapshot cards merge with feed rows into one fullest signal", () => {
  const data = snapshot();
  data.top.push(card({ item_id: SIGNAL_B }));
  assert.deepEqual(
    snapshotCards(data).map(({ item_id }) => item_id),
    [SIGNAL_A, SIGNAL_B, SIGNAL_C],
  );
  const merged = findSignal(SIGNAL_A, data, feed());
  assert.equal(merged?.corroborations, 2);
  assert.equal(merged?.jurisdiction, "Escambia County");
  assert.equal(merged?.detected_at, "2026-12-06T02:00:00Z");
  assert.deepEqual(findSignal(SIGNAL_A, null, feed()), signalFromItem(item()));
  assert.equal(signalFromItem(item({ jurisdiction: "" })).jurisdiction, null);
  assert.equal(corridorLabel("dothan"), "Dothan · Houston County");
  const cardOnly = findSignal(SIGNAL_C, data, feed());
  assert.deepEqual(cardOnly, signalFromCard(data.rumor_watch[0] ?? card()));
  assert.equal(findSignal("00000000-0000-4000-8000-0000000000ff", data, feed()), null);
});

test("a cited report opens its own record, not the story row the feed groups it under", () => {
  const permit = card({
    item_id: SIGNAL_D,
    title: "Permit issued for the outpatient surgery center",
    source_url: "https://example.test/permits/104",
    source_item_ids: [SIGNAL_A],
  });
  const data: RadarSnapshotView = {
    ...snapshot(),
    top: [card({ source_item_ids: [SIGNAL_D] })],
    edition: {
      masthead: "Gulf Coast Development Dispatch",
      editors_note: "A permit week.",
      lead_story: {
        headline: "The surgery center gets its permit",
        kicker: "Pensacola · Medical",
        corridor: "pensacola",
        category: "medical",
        writeup: "Work can start.",
        why_it_matters: "Patients and staff arrive soon.",
        sources: [card({ source_item_ids: [SIGNAL_D] }), permit],
      },
      briefs: [],
      corridor_dispatches: [],
      rumor_mill: [],
      composed_by: "editorial",
      composed_at: "2026-12-07T03:00:00Z",
    },
  };
  const grouped: RadarFeed = { ...feed(), items: [item({ source_item_ids: [SIGNAL_D] })] };
  const cited = findSignal(SIGNAL_D, data, grouped, "snapshot");
  assert.equal(cited?.title, "Permit issued for the outpatient surgery center");
  assert.equal(cited?.source_url, "https://example.test/permits/104");
  assert.equal(findSignal(SIGNAL_A, data, grouped)?.source_url, "https://example.test/agenda/101");
  const own = item({
    id: SIGNAL_D,
    title: permit.title,
    source_url: permit.source_url,
    jurisdiction: "Example County",
  });
  const both: RadarFeed = { ...feed(), items: [item({ source_item_ids: [SIGNAL_D] }), own] };
  assert.equal(findSignal(SIGNAL_D, data, both)?.jurisdiction, "Example County");
  assert.equal(findSignal(SIGNAL_D, null, grouped)?.title, "Westside Outpatient Surgery Center site plan review");
});

test("address filters fall back to defaults when the Engine would refuse them", () => {
  const { filters, rejected } = filtersFromParams(
    new URLSearchParams(
      "view=all&corridor=south-baldwin&category=land_sale&confidence=official&state=pinned&q=+hwy 59+",
    ),
  );
  assert.equal(rejected, false);
  assert.deepEqual(filters, {
    corridor: "south-baldwin",
    category: "land_sale",
    confidence: "official",
    state: "pinned",
    q: "hwy 59",
  });
  assert.equal(filtersActive(filters), true);
  assert.equal(filtersActive(DEFAULT_RADAR_FILTERS), false);

  const states: readonly RadarFeedState[] = RADAR_FEED_STATES;
  assert.deepEqual(states, ["active", "watching", "pinned", "dismissed"]);

  const bad = filtersFromParams(new URLSearchParams("corridor=atlantis&category=toString&state=all&confidence=rumor"));
  assert.equal(bad.rejected, true);
  assert.deepEqual(bad.filters, { ...DEFAULT_RADAR_FILTERS, confidence: "rumor" });

  const address = withFilters(new URLSearchParams("view=all&item=x&corridor=mobile"), {
    ...DEFAULT_RADAR_FILTERS,
    category: "retail",
  });
  assert.equal(address.toString(), "view=all&item=x&category=retail");

  assert.equal(feedQuery(DEFAULT_RADAR_FILTERS).toString(), "state=active&limit=50");
  assert.equal(
    feedQuery({ ...filters, state: "active" }, "2026-12-06T02:00:00Z|id").toString(),
    "corridor=south-baldwin&category=land_sale&confidence=official&state=active&q=hwy+59&before=2026-12-06T02%3A00%3A00Z%7Cid&limit=50",
  );
});
