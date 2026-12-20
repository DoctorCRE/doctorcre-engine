/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type {
  RadarCard,
  RadarEditionRead,
  RadarFeed,
  RadarItem,
  RadarPartnerState,
  RadarSnapshot,
  RadarStateResponse,
  RadarWeeks,
} from "../../../../shared/territory-radar-wire.ts";
import { createRadarClient, type RadarClient, type RadarOutcome } from "./client.ts";
import type { RadarSnapshotView } from "./model.ts";
import {
  createRadarSession,
  type RadarEvent,
  type RadarNotice,
  type RadarSession,
  type RadarSessionState,
  READ_TRANSITIONS,
  type ReadPhase,
  readTransition,
  SESSION_TRANSITIONS,
  type SessionPhase,
  sessionTransition,
} from "./session-store.ts";

// Synthetic Gulf Coast signals only.
const SIGNAL_A = "00000000-0000-4000-8000-00000000a001";
const SIGNAL_B = "00000000-0000-4000-8000-00000000a002";
const SIGNAL_D = "00000000-0000-4000-8000-00000000a004";

const item = (id: string, overrides: Partial<RadarItem> = {}): RadarItem => ({
  id,
  story_key: "b".repeat(64),
  source_id: "baldwin-planning",
  corridor: "south-baldwin",
  market_id: null,
  jurisdiction: "Baldwin County",
  category: "land_sale",
  stage: "land_sold",
  previous_stage: null,
  stage_changed_at: null,
  signal_tier: 3,
  confidence: "official",
  relevance: 70,
  title: `Synthetic signal ${id.slice(-4)}`,
  summary: "A synthetic commercial tract record.",
  location_text: null,
  source_url: "https://example.test/records/1",
  source_name: "Synthetic county records",
  published_at: null,
  detected_at: "2026-12-06T02:00:00Z",
  my_state: null,
  ...overrides,
});

const card = (id: string, overrides: Partial<RadarCard> = {}): RadarCard => ({
  item_id: id,
  title: `Synthetic signal ${id.slice(-4)}`,
  summary: "A synthetic commercial tract record.",
  corridor: "south-baldwin",
  category: "land_sale",
  stage: "land_sold",
  previous_stage: null,
  confidence: "official",
  signal_tier: 3,
  relevance: 70,
  source_name: "Synthetic county records",
  source_url: "https://example.test/records/1",
  published_at: null,
  my_state: null,
  corroborations: 0,
  ...overrides,
});

const snapshot = (cards: RadarCard[] = [card(SIGNAL_A)]): RadarSnapshot => ({
  schema_version: "territory-radar-snapshot.v1",
  week_of: "2026-12-07",
  window: { from: "2026-11-30T12:30:00Z", to: "2026-12-07T12:30:00Z" },
  collector: { last_run_finished_at: "2026-12-07T02:14:00Z", missing: false },
  top: cards,
  corridors: [
    { corridor: "south-baldwin", label: "Orange Beach · Gulf Shores · Foley", group: "core", items: cards, more: 0 },
  ],
  rumor_watch: [],
  counts: { stories: cards.length, items: cards.length, stage_changes: 0 },
});

const feed = (items: RadarItem[] = [item(SIGNAL_A)], next: string | null = null): RadarFeed => ({
  schema_version: "territory-radar-feed.v1",
  items,
  next_before: next,
  sources: { enabled: 54, ok_last_run: 52, failed_last_run: 2, last_run_finished_at: "2026-12-07T02:14:00Z" },
});

const saved = (id: string, state: RadarPartnerState | null): RadarOutcome<RadarStateResponse> => ({
  kind: "ok",
  data: { item_id: id, state, updated_at: "2026-12-07T13:00:00Z" },
});

type Pending<Data, Args> = { args: Args; signal: AbortSignal; reply: (outcome: RadarOutcome<Data>) => void };

function fakeClient() {
  const snapshots: Pending<RadarSnapshotView, string | null>[] = [];
  const weeks: Pending<RadarWeeks, null>[] = [];
  const feeds: Pending<RadarFeed, string>[] = [];
  const saves: Pending<RadarStateResponse, { itemId: string; state: RadarPartnerState | null }>[] = [];
  function pending<Data, Args>(list: Pending<Data, Args>[], args: Args, signal: AbortSignal) {
    return new Promise<RadarOutcome<Data>>((reply) => {
      list.push({ args, signal, reply });
    });
  }
  const client: RadarClient = {
    snapshot: (signal, week = null) => pending(snapshots, week, signal),
    weeks: (signal) => pending(weeks, null, signal),
    feed: (query, signal) => pending(feeds, query.toString(), signal),
    saveState: (itemId, state, signal) => pending(saves, { itemId, state }, signal),
  };
  return { client, snapshots, weeks, feeds, saves };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function at<Entry>(list: Entry[], index: number): Entry {
  const entry = list[index];
  assert.ok(entry, `call ${index} was made`);
  return entry;
}

async function loaded(
  session: RadarSession,
  fake: ReturnType<typeof fakeClient>,
  data: { snapshot: RadarSnapshotView; feed: RadarFeed } = { snapshot: snapshot(), feed: feed() },
) {
  const reads = [session.loadSnapshot(), session.loadFeed(new URLSearchParams("state=active&limit=50"))];
  at(fake.snapshots, fake.snapshots.length - 1).reply({ kind: "ok", data: data.snapshot });
  at(fake.feeds, fake.feeds.length - 1).reply({ kind: "ok", data: data.feed });
  await Promise.all(reads);
}

const shownStates = (session: RadarSession, id: string) => {
  const { snapshot: shownSnapshot, feed: shownFeed } = session.getState();
  return {
    feed: shownFeed.data?.items.find((entry) => entry.id === id)?.my_state,
    top: shownSnapshot.data?.top.find((entry) => entry.item_id === id)?.my_state,
    corridor: shownSnapshot.data?.corridors[0]?.items.find((entry) => entry.item_id === id)?.my_state,
  };
};

function chart() {
  const source = readFileSync(new URL("../../../docs/statecharts/radar-watch-management.mmd", import.meta.url), "utf8");
  const names: Record<string, ReadPhase | SessionPhase> = {
    Reading: "reading",
    Confirmed: "confirmed",
    Unavailable: "unavailable",
    Hidden: "hidden",
    SignedIn: "signed_in",
    Retired: "retired",
  };
  const events: Record<string, RadarEvent> = {
    "Complete list confirms": "confirm",
    "Read fails or exceeds limit": "fail",
    Refresh: "refresh",
    "Sign out": "sign_out",
    "Ignore late read": "late_read",
  };
  const transitions = { Read: new Set<string>(), Session: new Set<string>() };
  const initial: Record<string, string> = {};
  const never: [string, string][] = [];
  let region: "Read" | "Session" | null = null;
  for (const line of source.split(/\r?\n/)) {
    const opened = /^\s*state (Read|Session) \{/.exec(line);
    if (opened?.[1] === "Read" || opened?.[1] === "Session") region = opened[1];
    const edge = /^\s*(\[\*\]|\w+) --> (\w+)(?:: (.+?))?\s*$/.exec(line);
    if (edge && region) {
      const [, from = "", to = "", label = ""] = edge;
      if (from === "[*]") initial[region] = names[to] ?? to;
      else transitions[region].add(`${names[from]} ${events[label]} ${names[to]}`);
    }
    const invariant = /^\s*%% never \w+: (\w[\w ]+?) & (\w[\w ]+?) --/.exec(line);
    if (invariant) never.push([invariant[1] ?? "", invariant[2] ?? ""]);
  }
  return { transitions, initial, never };
}

const table = (transitions: Record<string, Partial<Record<RadarEvent, string>>>) =>
  new Set(
    Object.entries(transitions).flatMap(([from, edges]) =>
      Object.entries(edges).map(([event, to]) => `${from} ${event} ${to}`),
    ),
  );

test("the session store draws every transition of radar-watch-management.mmd and no other", () => {
  const drawn = chart();
  assert.deepEqual(table(READ_TRANSITIONS), drawn.transitions.Read);
  assert.deepEqual(table(SESSION_TRANSITIONS), drawn.transitions.Session);
  assert.deepEqual(drawn.initial, { Read: "reading", Session: "signed_in" });
  const fake = fakeClient();
  const session = createRadarSession(fake.client, new EventTarget());
  assert.equal(session.getState().snapshot.read, "reading");
  assert.equal(session.getState().feed.read, "reading");
  assert.equal(session.getState().session, "signed_in");
  session.dispose();
});

test("no event sequence reaches RetiredConfirmed or RetiredReading", () => {
  const drawn = chart();
  const labels: Record<string, ReadPhase | SessionPhase> = {
    "Reading watch states": "reading",
    "Confirmed watch states": "confirmed",
    "Sign in again": "retired",
  };
  const forbidden = drawn.never.map(([read, session]) => `${labels[read]} ${labels[session]}`);
  assert.deepEqual(forbidden, ["confirmed retired", "reading retired"]);
  const events: RadarEvent[] = ["confirm", "fail", "refresh", "sign_out", "late_read"];
  const seen = new Set<string>();
  const frontier: [ReadPhase, SessionPhase][] = [["reading", "signed_in"]];
  const visit = ([read, session]: [ReadPhase, SessionPhase]): void => {
    const key = `${read} ${session}`;
    if (seen.has(key)) return;
    seen.add(key);
    assert.equal(forbidden.includes(key), false, key);
    for (const event of events) visit([readTransition(read, event), sessionTransition(session, event)]);
  };
  for (const start of frontier) visit(start);
  assert.deepEqual([...seen].sort(), [
    "confirmed signed_in",
    "hidden retired",
    "reading signed_in",
    "unavailable signed_in",
  ]);
});

test("reads confirm, a missing snapshot is a calm first run, and an outage keeps the last snapshot", async () => {
  const fake = fakeClient();
  const session = createRadarSession(fake.client, new EventTarget());
  await loaded(session, fake);
  assert.equal(session.getState().snapshot.read, "confirmed");
  assert.equal(session.getState().feed.read, "confirmed");
  assert.equal(session.getState().feed.dataQuery, "state=active&limit=50");

  const outage = session.loadSnapshot();
  assert.equal(session.getState().snapshot.read, "reading");
  assert.ok(session.getState().snapshot.data, "a refresh keeps the snapshot on screen");
  at(fake.snapshots, 1).reply({ kind: "unavailable" });
  await outage;
  assert.equal(session.getState().snapshot.read, "unavailable");
  assert.equal(session.getState().snapshot.data?.top[0]?.item_id, SIGNAL_A);

  const firstRun = session.loadSnapshot();
  at(fake.snapshots, 2).reply({ kind: "not_found" });
  await firstRun;
  assert.deepEqual(session.getState().snapshot, { read: "confirmed", data: null, absent: true, week: null });
  session.dispose();
});

test("an archived week loads by its Monday, never shows another week meanwhile, and stays put on revalidation", async () => {
  const fake = fakeClient();
  const session = createRadarSession(fake.client, new EventTarget());
  await loaded(session, fake);
  assert.equal(at(fake.snapshots, 0).args, null, "the latest edition reads without a week");

  const past = session.loadSnapshot("2026-11-30");
  assert.equal(at(fake.snapshots, 1).args, "2026-11-30");
  assert.deepEqual(session.getState().snapshot, { read: "reading", data: null, absent: false, week: "2026-11-30" });
  at(fake.snapshots, 1).reply({ kind: "ok", data: { ...snapshot(), week_of: "2026-11-30" } });
  await past;
  assert.equal(session.getState().snapshot.data?.week_of, "2026-11-30");

  const dismissing = session.saveState(SIGNAL_A, "dismissed");
  at(fake.saves, 0).reply(saved(SIGNAL_A, "dismissed"));
  await dismissing;
  assert.equal(at(fake.snapshots, 2).args, "2026-11-30", "a refill rereads the week on screen");

  const latest = session.loadSnapshot(null);
  assert.equal(session.getState().snapshot.data, null, "the archived paper leaves with its address");
  at(fake.snapshots, 3).reply({ kind: "ok", data: snapshot() });
  await latest;
  assert.equal(session.getState().snapshot.data?.week_of, "2026-12-07");
  session.dispose();
});

test("past weeks confirm, an outage offers retry with the last list kept, and sign-out clears them", async () => {
  const fake = fakeClient();
  const events = new EventTarget();
  const session = createRadarSession(fake.client, events);
  const weeks = [
    { week_of: "2026-12-07", stories: 4 },
    { week_of: "2026-11-30", stories: 1 },
  ];
  const first = session.loadWeeks();
  at(fake.weeks, 0).reply({ kind: "ok", data: { weeks } });
  await first;
  assert.deepEqual(session.getState().weeks, { read: "confirmed", data: weeks });

  const outage = session.loadWeeks();
  at(fake.weeks, 1).reply({ kind: "unavailable" });
  await outage;
  assert.deepEqual(session.getState().weeks, { read: "unavailable", data: weeks });

  events.dispatchEvent(new Event("doctorcre-session-invalidated"));
  assert.deepEqual(session.getState().weeks, { read: "hidden", data: null });
  await session.loadWeeks();
  assert.equal(fake.weeks.length, 2, "a retired session starts no read");
  session.dispose();
});

test("sign-out mid-read aborts it, hides private state, and drops the late answer", async () => {
  const fake = fakeClient();
  const events = new EventTarget();
  const session = createRadarSession(fake.client, events);
  await loaded(session, fake);
  const refresh = session.loadFeed(new URLSearchParams("state=active&limit=50"));
  const read = at(fake.feeds, 1);
  const saving = session.saveState(SIGNAL_A, "watching");
  const save = at(fake.saves, 0);
  const epoch = session.getState().epoch;

  events.dispatchEvent(new Event("doctorcre-session-invalidated"));
  const retired: RadarSessionState = session.getState();
  assert.equal(retired.session, "retired");
  assert.equal(retired.snapshot.read, "hidden");
  assert.equal(retired.feed.read, "hidden");
  assert.equal(retired.epoch, epoch + 1);
  assert.equal(retired.snapshot.data, null);
  assert.equal(retired.feed.data, null);
  assert.equal(retired.saving.size, 0);
  assert.equal(read.signal.aborted, true);
  assert.equal(save.signal.aborted, true);

  read.reply({ kind: "ok", data: feed([item(SIGNAL_A, { my_state: "pinned" })]) });
  save.reply(saved(SIGNAL_A, "watching"));
  await Promise.all([refresh, saving]);
  assert.equal(session.getState(), retired, "late answers change nothing");

  await Promise.all([session.loadSnapshot(), session.loadFeed(new URLSearchParams()), session.loadMore()]);
  await session.saveState(SIGNAL_A, "pinned");
  assert.equal(fake.snapshots.length, 1, "a retired session starts no read");
  assert.equal(fake.feeds.length, 2);
  assert.equal(fake.saves.length, 1, "a retired session sends no save");
  events.dispatchEvent(new Event("doctorcre-session-invalidated"));
  assert.equal(session.getState().epoch, epoch + 1, "retirement happens once");
  session.dispose();
});

(["snapshot", "weeks", "feed", "save"] as const).forEach((source) => {
  test(`422 unauthenticated from the ${source} call retires the session`, async () => {
    const fake = fakeClient();
    const session = createRadarSession(fake.client, new EventTarget());
    if (source === "save") {
      await loaded(session, fake);
      const saving = session.saveState(SIGNAL_A, "pinned");
      at(fake.saves, 0).reply({ kind: "unauthenticated" });
      await saving;
    } else if (source === "weeks") {
      const read = session.loadWeeks();
      at(fake.weeks, 0).reply({ kind: "unauthenticated" });
      await read;
    } else if (source === "snapshot") {
      const read = session.loadSnapshot();
      at(fake.snapshots, 0).reply({ kind: "unauthenticated" });
      await read;
    } else {
      const read = session.loadFeed(new URLSearchParams());
      at(fake.feeds, 0).reply({ kind: "unauthenticated" });
      await read;
    }
    assert.equal(session.getState().session, "retired", source);
    assert.equal(session.getState().notice, null, source);
    session.dispose();
  });
});

test("only the newest feed query lands, and Load more appends unique rows from its cursor", async () => {
  const fake = fakeClient();
  const session = createRadarSession(fake.client, new EventTarget());
  const older = session.loadFeed(new URLSearchParams("corridor=mobile&state=active&limit=50"));
  const newer = session.loadFeed(new URLSearchParams("q=hwy+59&state=active&limit=50"));
  assert.equal(at(fake.feeds, 0).signal.aborted, true);
  at(fake.feeds, 1).reply({ kind: "ok", data: feed([item(SIGNAL_A)], "2026-12-06T02:00:00Z|a001") });
  at(fake.feeds, 0).reply({ kind: "ok", data: feed([item(SIGNAL_B)]) });
  await Promise.all([older, newer]);
  assert.equal(session.getState().feed.dataQuery, "q=hwy+59&state=active&limit=50");
  assert.deepEqual(
    session.getState().feed.data?.items.map(({ id }) => id),
    [SIGNAL_A],
  );

  const more = session.loadMore();
  assert.equal(session.getState().feed.more, "loading");
  assert.equal(at(fake.feeds, 2).args, "q=hwy+59&state=active&limit=50&before=2026-12-06T02%3A00%3A00Z%7Ca001");
  at(fake.feeds, 2).reply({ kind: "ok", data: feed([item(SIGNAL_A), item(SIGNAL_D)], null) });
  await more;
  assert.deepEqual(
    session.getState().feed.data?.items.map(({ id }) => id),
    [SIGNAL_A, SIGNAL_D],
  );
  assert.equal(session.getState().feed.data?.next_before, null);
  await session.loadMore();
  assert.equal(fake.feeds.length, 3, "no cursor, no further page");

  const refused = session.loadFeed(new URLSearchParams("corridor=atlantis"));
  at(fake.feeds, 3).reply({ kind: "refused" });
  await refused;
  assert.equal(session.getState().feed.refused, true);
  assert.equal(session.getState().feed.read, "unavailable");
  session.dispose();
});

test("a page that lands after the filters changed is dropped", async () => {
  const fake = fakeClient();
  const session = createRadarSession(fake.client, new EventTarget());
  const first = session.loadFeed(new URLSearchParams("state=active&limit=50"));
  at(fake.feeds, 0).reply({ kind: "ok", data: feed([item(SIGNAL_A)], "cursor") });
  await first;
  const more = session.loadMore();
  const next = session.loadFeed(new URLSearchParams("state=pinned&limit=50"));
  assert.equal(at(fake.feeds, 1).signal.aborted, true);
  at(fake.feeds, 1).reply({ kind: "ok", data: feed([item(SIGNAL_D)]) });
  at(fake.feeds, 2).reply({ kind: "ok", data: feed([item(SIGNAL_B, { my_state: "pinned" })]) });
  await Promise.all([more, next]);
  assert.deepEqual(
    session.getState().feed.data?.items.map(({ id }) => id),
    [SIGNAL_B],
  );
  session.dispose();
});

test("Watch shows at once everywhere, confirms, and Pin or Dismiss revalidates the snapshot", async () => {
  const fake = fakeClient();
  const session = createRadarSession(fake.client, new EventTarget());
  await loaded(session, fake);
  const watching = session.saveState(SIGNAL_A, "watching");
  assert.deepEqual(shownStates(session, SIGNAL_A), { feed: "watching", top: "watching", corridor: "watching" });
  assert.equal(session.getState().saving.has(SIGNAL_A), true);
  assert.deepEqual(at(fake.saves, 0).args, { itemId: SIGNAL_A, state: "watching" });
  at(fake.saves, 0).reply(saved(SIGNAL_A, "watching"));
  await watching;
  assert.deepEqual(session.getState().notice, { kind: "saved", itemId: SIGNAL_A, state: "watching", undo: null });
  assert.equal(session.getState().saving.size, 0);
  assert.equal(fake.snapshots.length, 1, "Watch does not reorder the snapshot");

  const dismissing = session.saveState(SIGNAL_A, "dismissed");
  at(fake.saves, 1).reply(saved(SIGNAL_A, "dismissed"));
  await dismissing;
  assert.deepEqual(session.getState().notice, {
    kind: "saved",
    itemId: SIGNAL_A,
    state: "dismissed",
    undo: "watching",
  });
  assert.equal(fake.snapshots.length, 2, "Dismiss refreshes the snapshot so the Engine can refill it");
  const refill = snapshot([card(SIGNAL_B)]);
  at(fake.snapshots, 1).reply({ kind: "ok", data: refill });
  await settle();
  assert.equal(session.getState().snapshot.data?.top[0]?.item_id, SIGNAL_B);
  session.dispose();
});

test("a choice shows at once on every Weekly Edition story that cites the signal", async () => {
  const fake = fakeClient();
  const session = createRadarSession(fake.client, new EventTarget());
  const cited = card(SIGNAL_D);
  const story: RadarEditionRead["briefs"][number] = {
    headline: "Synthetic tract changes hands",
    kicker: "Orange Beach · Land sale",
    corridor: "south-baldwin",
    category: "land_sale",
    writeup: "A synthetic tract sold.",
    why_it_matters: "A land sale is often the first sign of what gets built.",
    sources: [cited],
  };
  await loaded(session, fake, {
    snapshot: {
      ...snapshot(),
      edition: {
        masthead: "Gulf Coast Development Dispatch",
        editors_note: "A synthetic week.",
        lead_story: story,
        briefs: [story],
        corridor_dispatches: [
          { corridor: "south-baldwin", headline: "Around Foley", writeup: "One sale.", sources: [cited] },
        ],
        rumor_mill: [
          { headline: "Talk of a pad", corridor: "south-baldwin", writeup: "Unconfirmed.", sources: [cited] },
        ],
        composed_by: "editorial",
        composed_at: "2026-12-07T03:00:00Z",
      },
    },
    feed: feed(),
  });
  const watching = session.saveState(SIGNAL_D, "watching");
  const edition = session.getState().snapshot.data?.edition;
  assert.deepEqual(
    [
      edition?.lead_story,
      ...(edition?.briefs ?? []),
      ...(edition?.corridor_dispatches ?? []),
      ...(edition?.rumor_mill ?? []),
    ].map((entry) => entry?.sources[0]?.my_state),
    ["watching", "watching", "watching", "watching"],
  );
  at(fake.saves, 0).reply(saved(SIGNAL_D, "watching"));
  await watching;
  session.dispose();
});

test("Undo still posts and reloads the snapshot after refill removes a dismissed snapshot-only card", async () => {
  const fake = fakeClient();
  const session = createRadarSession(fake.client, new EventTarget());
  await loaded(session, fake, {
    snapshot: snapshot([card(SIGNAL_A, { my_state: "watching" }), card(SIGNAL_B)]),
    feed: feed([item(SIGNAL_B)]),
  });

  const dismissing = session.saveState(SIGNAL_A, "dismissed");
  at(fake.saves, 0).reply(saved(SIGNAL_A, "dismissed"));
  await dismissing;
  assert.deepEqual(session.getState().notice, {
    kind: "saved",
    itemId: SIGNAL_A,
    state: "dismissed",
    undo: "watching",
  });
  // Engine personalSnapshot omits dismissed cards; SIGNAL_A is also absent from feed.data.
  at(fake.snapshots, 1).reply({ kind: "ok", data: snapshot([card(SIGNAL_B)]) });
  await settle();
  assert.equal(
    session.getState().snapshot.data?.top.some((entry) => entry.item_id === SIGNAL_A),
    false,
  );

  // First Undo attempt fails; Try again must still post and reload the snapshot on 200 OK.
  const failedUndo = session.saveState(SIGNAL_A, "watching");
  assert.deepEqual(at(fake.saves, 1).args, { itemId: SIGNAL_A, state: "watching" });
  at(fake.saves, 1).reply({ kind: "unavailable" });
  await failedUndo;
  assert.deepEqual(session.getState().notice, { kind: "save_failed", itemId: SIGNAL_A, state: "watching" });

  const retryUndo = session.saveState(SIGNAL_A, "watching");
  assert.deepEqual(at(fake.saves, 2).args, { itemId: SIGNAL_A, state: "watching" });
  at(fake.saves, 2).reply(saved(SIGNAL_A, "watching"));
  await retryUndo;
  assert.equal(fake.snapshots.length, 3, "Undo reloads the snapshot so Engine restores the card");
  at(fake.snapshots, 2).reply({
    kind: "ok",
    data: snapshot([card(SIGNAL_A, { my_state: "watching" }), card(SIGNAL_B)]),
  });
  await settle();
  assert.equal(shownStates(session, SIGNAL_A).top, "watching");
  session.dispose();
});

([{ kind: "unavailable" }, { kind: "not_found" }, { kind: "refused" }] as const).forEach((failure) => {
  test(`a ${failure.kind} save restores the prior state and offers it again`, async () => {
    const fake = fakeClient();
    const session = createRadarSession(fake.client, new EventTarget());
    await loaded(session, fake, {
      snapshot: snapshot([card(SIGNAL_A, { my_state: "watching" })]),
      feed: feed([item(SIGNAL_A, { my_state: "watching" })]),
    });
    const pinning = session.saveState(SIGNAL_A, "pinned");
    assert.equal(shownStates(session, SIGNAL_A).feed, "pinned");
    at(fake.saves, 0).reply(failure);
    await pinning;
    assert.deepEqual(shownStates(session, SIGNAL_A), { feed: "watching", top: "watching", corridor: "watching" });
    const notice: RadarNotice = { kind: "save_failed", itemId: SIGNAL_A, state: "pinned" };
    assert.deepEqual(session.getState().notice, notice);
    assert.equal(fake.snapshots.length, 1, failure.kind);
    session.dispose();
  });
});

test("overlapping saves for one signal settle in click order", async () => {
  const fake = fakeClient();
  const session = createRadarSession(fake.client, new EventTarget());
  await loaded(session, fake);
  const watch = session.saveState(SIGNAL_A, "watching");
  const pin = session.saveState(SIGNAL_A, "pinned");
  assert.equal(shownStates(session, SIGNAL_A).feed, "pinned");
  at(fake.saves, 1).reply(saved(SIGNAL_A, "pinned"));
  at(fake.saves, 0).reply(saved(SIGNAL_A, "watching"));
  await Promise.all([watch, pin]);
  assert.equal(shownStates(session, SIGNAL_A).feed, "pinned", "the older answer never overwrites the newer choice");

  const clear = session.saveState(SIGNAL_A, null);
  const dismiss = session.saveState(SIGNAL_A, "dismissed");
  at(fake.saves, 2).reply(saved(SIGNAL_A, null));
  await clear;
  assert.equal(shownStates(session, SIGNAL_A).feed, "dismissed", "the pending newer choice stays on screen");
  at(fake.saves, 3).reply({ kind: "unavailable" });
  await dismiss;
  assert.equal(shownStates(session, SIGNAL_A).feed, null, "a failed newer save restores the last confirmed state");
  session.dispose();
});

test("a read that lands during a save keeps the pending choice on screen", async () => {
  const fake = fakeClient();
  const session = createRadarSession(fake.client, new EventTarget());
  await loaded(session, fake);
  const pinning = session.saveState(SIGNAL_A, "pinned");
  const refresh = session.loadFeed(new URLSearchParams("state=active&limit=50"));
  at(fake.feeds, 1).reply({ kind: "ok", data: feed([item(SIGNAL_A, { my_state: null })]) });
  await refresh;
  assert.equal(shownStates(session, SIGNAL_A).feed, "pinned");
  at(fake.saves, 0).reply(saved(SIGNAL_A, "pinned"));
  await pinning;
  assert.equal(shownStates(session, SIGNAL_A).feed, "pinned");
  session.dispose();
});

test("an unknown signal or a disposed store sends nothing", async () => {
  const fake = fakeClient();
  const events = new EventTarget();
  const session = createRadarSession(fake.client, events);
  await loaded(session, fake);
  await session.saveState("00000000-0000-4000-8000-0000000000ff", "pinned");
  assert.equal(fake.saves.length, 0);
  session.dispose();
  await session.loadSnapshot();
  assert.equal(fake.snapshots.length, 1);
  events.dispatchEvent(new Event("doctorcre-session-invalidated"));
  assert.equal(session.getState().session, "signed_in", "a disposed store no longer listens");
});

type Sent = { path: string; init: RequestInit };
function engine(...answers: (Response | Error)[]) {
  const sent: Sent[] = [];
  const client = createRadarClient(async (path, init) => {
    sent.push({ path, init });
    const answer = answers.shift();
    if (!answer || answer instanceof Error) throw answer ?? Error("No answer");
    return answer;
  });
  return { client, sent };
}
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("the client maps Engine refusals to outcomes and bounds every call", async () => {
  const signal = new AbortController().signal;
  const reads = engine(
    json(200, snapshot()),
    json(404, { error: "not_found" }),
    json(422, { error: "unauthenticated" }),
    json(401, { error: "session_required" }),
    json(503, { error: "database_unavailable" }),
    json(200, { ...snapshot(), schema_version: "territory-radar-snapshot.v0" }),
    new Response("<html>", { status: 200 }),
    new TypeError("Failed to fetch"),
    json(422, { error: "something_else" }),
  );
  const outcomes = [
    (await reads.client.snapshot(signal)).kind,
    (await reads.client.snapshot(signal, "2026-11-30")).kind,
    (await reads.client.snapshot(signal)).kind,
    (await reads.client.snapshot(signal)).kind,
    (await reads.client.snapshot(signal)).kind,
    (await reads.client.snapshot(signal)).kind,
    (await reads.client.snapshot(signal)).kind,
    (await reads.client.snapshot(signal)).kind,
    (await reads.client.snapshot(signal)).kind,
  ];
  assert.deepEqual(outcomes, [
    "ok",
    "not_found",
    "unauthenticated",
    "unauthenticated",
    "unavailable",
    "unavailable",
    "unavailable",
    "unavailable",
    "unavailable",
  ]);
  assert.equal(at(reads.sent, 0).path, "/api/engine/territory-radar/snapshot");
  assert.equal(at(reads.sent, 1).path, "/api/engine/territory-radar/snapshot?week_of=2026-11-30");
  const bounded = at(reads.sent, 0).init.signal;
  assert.ok(bounded && bounded !== signal, "the caller signal is joined with a deadline");

  const pages = engine(json(200, feed()), json(400, { error: "invalid_query" }));
  const query = new URLSearchParams("corridor=mobile&state=active&limit=50");
  assert.equal((await pages.client.feed(query, signal)).kind, "ok");
  assert.equal((await pages.client.feed(query, signal)).kind, "refused");
  assert.equal(at(pages.sent, 0).path, "/api/engine/territory-radar?corridor=mobile&state=active&limit=50");
  assert.equal(at(pages.sent, 0).init.method, undefined);
});

test("the client reads past weeks and refuses a malformed list", async () => {
  const signal = new AbortController().signal;
  const weeks: RadarWeeks = { weeks: [{ week_of: "2026-12-07", stories: 3 }] };
  const reads = engine(json(200, weeks), json(200, { weeks: [{ week_of: "Dec 7", stories: 3 }] }));
  assert.deepEqual(await reads.client.weeks(signal), { kind: "ok", data: weeks });
  assert.equal((await reads.client.weeks(signal)).kind, "unavailable");
  assert.equal(at(reads.sent, 0).path, "/api/engine/territory-radar/weeks");
});

test("the client treats HTTP 204 No Content as not_found", async () => {
  const signal = new AbortController().signal;
  const reads = engine(new Response(null, { status: 204 }));
  assert.deepEqual(await reads.client.snapshot(signal), { kind: "not_found" });
});

test("the client posts the private choice and accepts only its own receipt", async () => {
  const signal = new AbortController().signal;
  const saves = engine(
    json(200, { item_id: SIGNAL_A, state: "pinned", updated_at: "2026-12-07T13:00:00Z" }),
    json(200, { item_id: SIGNAL_B, state: "pinned", updated_at: "2026-12-07T13:00:00Z" }),
    json(400, { error: "invalid_state" }),
    json(200, { item_id: SIGNAL_A, state: null, updated_at: null }),
  );
  assert.deepEqual(await saves.client.saveState(SIGNAL_A, "pinned", signal), saved(SIGNAL_A, "pinned"));
  assert.equal((await saves.client.saveState(SIGNAL_A, "pinned", signal)).kind, "unavailable");
  assert.equal((await saves.client.saveState(SIGNAL_A, "pinned", signal)).kind, "refused");
  assert.deepEqual(await saves.client.saveState(SIGNAL_A, null, signal), {
    kind: "ok",
    data: { item_id: SIGNAL_A, state: null, updated_at: null },
  });
  const sent = at(saves.sent, 0);
  assert.equal(sent.path, `/api/engine/territory-radar/items/${SIGNAL_A}/state`);
  assert.equal(sent.init.method, "POST");
  assert.equal(sent.init.body, JSON.stringify({ state: "pinned" }));
  assert.equal(at(saves.sent, 3).init.body, JSON.stringify({ state: null }));
});
