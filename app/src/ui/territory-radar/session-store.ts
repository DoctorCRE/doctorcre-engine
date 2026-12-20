import type { RadarCard, RadarFeed, RadarPartnerState, RadarWeeks } from "../../../../shared/territory-radar-wire.ts";
import type { RadarClient } from "./client.ts";
import { hasRadarItem, type RadarSnapshotView, snapshotCards } from "./model.ts";

/** app/docs/statecharts/radar-watch-management.mmd, region Read. */
export type ReadPhase = "reading" | "confirmed" | "unavailable" | "hidden";
/** app/docs/statecharts/radar-watch-management.mmd, region Session. */
export type SessionPhase = "signed_in" | "retired";
export type RadarEvent = "confirm" | "fail" | "refresh" | "sign_out" | "late_read";

export const READ_TRANSITIONS: Record<ReadPhase, Partial<Record<RadarEvent, ReadPhase>>> = {
  reading: { confirm: "confirmed", fail: "unavailable", refresh: "reading", sign_out: "hidden" },
  confirmed: { refresh: "reading", sign_out: "hidden" },
  unavailable: { refresh: "reading", sign_out: "hidden" },
  hidden: { late_read: "hidden" },
};
export const SESSION_TRANSITIONS: Record<SessionPhase, Partial<Record<RadarEvent, SessionPhase>>> = {
  signed_in: { sign_out: "retired" },
  retired: { late_read: "retired" },
};

/** An event the chart does not draw from a phase leaves that phase unchanged. */
export const readTransition = (phase: ReadPhase, event: RadarEvent): ReadPhase =>
  READ_TRANSITIONS[phase][event] ?? phase;
export const sessionTransition = (phase: SessionPhase, event: RadarEvent): SessionPhase =>
  SESSION_TRANSITIONS[phase][event] ?? phase;

export type RadarNotice =
  | { kind: "saved"; itemId: string; state: RadarPartnerState | null; undo: RadarPartnerState | null }
  | { kind: "save_failed"; itemId: string; state: RadarPartnerState | null }
  | null;

export type RadarSessionState = {
  session: SessionPhase;
  epoch: number;
  /** The edition shown: the latest stored week, or the archived week the address names. */
  snapshot: { read: ReadPhase; data: RadarSnapshotView | null; absent: boolean; week: string | null };
  weeks: { read: ReadPhase; data: RadarWeeks["weeks"] | null };
  feed: {
    read: ReadPhase;
    data: RadarFeed | null;
    /** The query the shown rows answer; rows for another query are never shown under the current filters. */
    dataQuery: string;
    query: string;
    refused: boolean;
    more: "idle" | "loading" | "failed";
  };
  saving: ReadonlySet<string>;
  notice: RadarNotice;
};

export type RadarSession = {
  getState(): RadarSessionState;
  subscribe(listener: () => void): () => void;
  /** Omitting the week reloads the edition already shown. */
  loadSnapshot(week?: string | null): Promise<void>;
  loadWeeks(): Promise<void>;
  loadFeed(query: URLSearchParams): Promise<void>;
  loadMore(): Promise<void>;
  saveState(itemId: string, state: RadarPartnerState | null): Promise<void>;
  clearNotice(): void;
  retire(): void;
  dispose(): void;
};

function patchSnapshot(
  snapshot: RadarSnapshotView,
  itemId: string,
  state: RadarPartnerState | null,
): RadarSnapshotView {
  const cards = (list: RadarCard[]) =>
    list.map((card) => (hasRadarItem(card, itemId) ? { ...card, my_state: state } : card));
  const sourced = <Story extends { sources: RadarCard[] }>(stories: Story[]) =>
    stories.map((story) => ({ ...story, sources: cards(story.sources) }));
  const { edition } = snapshot;
  return {
    ...snapshot,
    ...(edition && {
      edition: {
        ...edition,
        lead_story: edition.lead_story && { ...edition.lead_story, sources: cards(edition.lead_story.sources) },
        briefs: sourced(edition.briefs),
        corridor_dispatches: sourced(edition.corridor_dispatches),
        rumor_mill: sourced(edition.rumor_mill),
      },
    }),
    top: cards(snapshot.top),
    corridors: snapshot.corridors.map((corridor) => ({ ...corridor, items: cards(corridor.items) })),
    rumor_watch: cards(snapshot.rumor_watch),
  };
}

function patchFeed(feed: RadarFeed, itemId: string, state: RadarPartnerState | null): RadarFeed {
  return {
    ...feed,
    items: feed.items.map((item) => (hasRadarItem(item, itemId) ? { ...item, my_state: state } : item)),
  };
}

const reorders = (state: RadarPartnerState | null | undefined) => state === "pinned" || state === "dismissed";

function signedOut(previous: RadarSessionState): RadarSessionState {
  const { snapshot, weeks, feed } = previous;
  return {
    session: sessionTransition("signed_in", "sign_out"),
    epoch: previous.epoch + 1,
    snapshot: { read: readTransition(snapshot.read, "sign_out"), data: null, absent: false, week: null },
    weeks: { read: readTransition(weeks.read, "sign_out"), data: null },
    feed: {
      read: readTransition(feed.read, "sign_out"),
      data: null,
      dataQuery: "",
      query: "",
      refused: false,
      more: "idle",
    },
    saving: new Set(),
    notice: null,
  };
}

/**
 * The screen's private radar state. Reads and saves carry the epoch they started in; once the session
 * retires, no read starts and every late answer is dropped, so private choices never repaint.
 */
export function createRadarSession(client: RadarClient, events: EventTarget): RadarSession {
  let state: RadarSessionState = {
    session: "signed_in",
    epoch: 0,
    snapshot: { read: "reading", data: null, absent: false, week: null },
    weeks: { read: "reading", data: null },
    feed: { read: "reading", data: null, dataQuery: "", query: "", refused: false, more: "idle" },
    saving: new Set(),
    notice: null,
  };
  let disposed = false;
  const listeners = new Set<() => void>();
  const controllers = new Set<AbortController>();
  const latest = { snapshot: 0, weeks: 0, feed: 0 };
  const current: Record<"snapshot" | "weeks" | "feed" | "more", AbortController | null> = {
    snapshot: null,
    weeks: null,
    feed: null,
    more: null,
  };
  // The newest save per signal, the confirmed state to restore if it fails, and the state it shows meanwhile.
  const mutations = new Map<string, { seq: number; base: RadarPartnerState | null; shown: RadarPartnerState | null }>();
  let mutationSeq = 0;

  const update = (next: Partial<RadarSessionState>) => {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  };
  const live = (epoch: number) => !disposed && state.session === "signed_in" && state.epoch === epoch;
  const lease = (slot: keyof typeof current) => {
    if (disposed || state.session === "retired") return null;
    current[slot]?.abort();
    const controller = new AbortController();
    current[slot] = controller;
    controllers.add(controller);
    return { controller, epoch: state.epoch };
  };
  const release = (controller: AbortController) => controllers.delete(controller);
  // A read that lands while a save is in flight keeps showing the pending choice.
  function withPending<Data>(data: Data, patch: (data: Data, id: string, state: RadarPartnerState | null) => Data) {
    return [...mutations].reduce((result, [id, { shown }]) => patch(result, id, shown), data);
  }
  const shownState = (itemId: string): RadarPartnerState | null | undefined => {
    const item = state.feed.data?.items.find((entry) => hasRadarItem(entry, itemId));
    if (item) return item.my_state;
    const card = state.snapshot.data && snapshotCards(state.snapshot.data).find((entry) => hasRadarItem(entry, itemId));
    return card ? card.my_state : undefined;
  };
  const noticeState = (itemId: string): RadarPartnerState | null | undefined => {
    if (state.notice?.itemId !== itemId) return undefined;
    return state.notice.kind === "saved" ? state.notice.state : null;
  };
  const show = (itemId: string, value: RadarPartnerState | null) => ({
    snapshot: { ...state.snapshot, data: state.snapshot.data && patchSnapshot(state.snapshot.data, itemId, value) },
    feed: { ...state.feed, data: state.feed.data && patchFeed(state.feed.data, itemId, value) },
  });
  const saving = (itemId: string, active: boolean) => {
    const next = new Set(state.saving);
    if (active) next.add(itemId);
    else next.delete(itemId);
    return next;
  };

  function retire() {
    if (state.session === "retired") return;
    for (const controller of controllers) controller.abort();
    controllers.clear();
    mutations.clear();
    state = signedOut(state);
    for (const listener of listeners) listener();
  }

  async function loadSnapshot(week: string | null = state.snapshot.week) {
    const started = lease("snapshot");
    if (!started) return;
    const token = ++latest.snapshot;
    const read = readTransition(state.snapshot.read, "refresh");
    // Another week's edition never shows under this week's address.
    update({
      snapshot: week === state.snapshot.week ? { ...state.snapshot, read } : { read, data: null, absent: false, week },
    });
    const outcome = await client.snapshot(started.controller.signal, week);
    release(started.controller);
    // Hidden --> Hidden and Retired --> Retired: a late read is ignored.
    if (!live(started.epoch) || token !== latest.snapshot) return;
    if (outcome.kind === "unauthenticated") {
      retire();
      return;
    }
    if (outcome.kind === "ok" || outcome.kind === "not_found") {
      const data = outcome.kind === "ok" ? withPending(outcome.data, patchSnapshot) : null;
      update({
        snapshot: { read: readTransition(state.snapshot.read, "confirm"), data, absent: data === null, week },
      });
      return;
    }
    update({ snapshot: { ...state.snapshot, read: readTransition(state.snapshot.read, "fail") } });
  }

  async function loadWeeks() {
    const started = lease("weeks");
    if (!started) return;
    const token = ++latest.weeks;
    update({ weeks: { ...state.weeks, read: readTransition(state.weeks.read, "refresh") } });
    const outcome = await client.weeks(started.controller.signal);
    release(started.controller);
    if (!live(started.epoch) || token !== latest.weeks) return;
    if (outcome.kind === "unauthenticated") {
      retire();
      return;
    }
    update({
      weeks:
        outcome.kind === "ok"
          ? { read: readTransition(state.weeks.read, "confirm"), data: outcome.data.weeks }
          : { ...state.weeks, read: readTransition(state.weeks.read, "fail") },
    });
  }

  async function loadFeed(query: URLSearchParams) {
    const started = lease("feed");
    if (!started) return;
    current.more?.abort();
    const token = ++latest.feed;
    const key = query.toString();
    update({
      feed: {
        ...state.feed,
        read: readTransition(state.feed.read, "refresh"),
        query: key,
        refused: false,
        more: "idle",
      },
    });
    const outcome = await client.feed(query, started.controller.signal);
    release(started.controller);
    if (!live(started.epoch) || token !== latest.feed) return;
    if (outcome.kind === "unauthenticated") {
      retire();
      return;
    }
    if (outcome.kind === "ok") {
      const data = withPending(outcome.data, patchFeed);
      update({ feed: { ...state.feed, read: readTransition(state.feed.read, "confirm"), data, dataQuery: key } });
      return;
    }
    update({
      feed: { ...state.feed, read: readTransition(state.feed.read, "fail"), refused: outcome.kind === "refused" },
    });
  }

  async function loadMore() {
    const { data, dataQuery, query, more } = state.feed;
    if (!data?.next_before || dataQuery !== query || more === "loading") return;
    const started = lease("more");
    if (!started) return;
    const token = latest.feed;
    const page = new URLSearchParams(query);
    page.set("before", data.next_before);
    update({ feed: { ...state.feed, more: "loading" } });
    const outcome = await client.feed(page, started.controller.signal);
    release(started.controller);
    if (!live(started.epoch) || token !== latest.feed || state.feed.dataQuery !== query) return;
    if (outcome.kind === "unauthenticated") {
      retire();
      return;
    }
    const shown = state.feed.data;
    if (outcome.kind !== "ok" || !shown) {
      update({ feed: { ...state.feed, more: "failed" } });
      return;
    }
    const seen = new Set(shown.items.map(({ id }) => id));
    const items = [...shown.items, ...outcome.data.items.filter(({ id }) => !seen.has(id))];
    update({ feed: { ...state.feed, data: withPending({ ...outcome.data, items }, patchFeed), more: "idle" } });
  }

  async function saveState(itemId: string, next: RadarPartnerState | null) {
    if (disposed || state.session === "retired") return;
    const fromLists = shownState(itemId);
    const previous = fromLists !== undefined ? fromLists : noticeState(itemId);
    if (previous === undefined) return;
    const controller = new AbortController();
    controllers.add(controller);
    const epoch = state.epoch;
    const seq = ++mutationSeq;
    const pending = mutations.get(itemId);
    mutations.set(itemId, { seq, base: pending ? pending.base : previous, shown: next });
    update({ ...show(itemId, next), saving: saving(itemId, true), notice: null });
    const outcome = await client.saveState(itemId, next, controller.signal);
    release(controller);
    if (!live(epoch)) return;
    if (outcome.kind === "unauthenticated") {
      retire();
      return;
    }
    const entry = mutations.get(itemId);
    if (entry?.seq !== seq) {
      // A newer choice for this signal owns the screen; a confirmed older save only moves the restore point.
      if (entry && outcome.kind === "ok") entry.base = outcome.data.state;
      return;
    }
    mutations.delete(itemId);
    if (outcome.kind === "ok") {
      const saved = outcome.data.state;
      update({
        ...show(itemId, saved),
        saving: saving(itemId, false),
        notice: { kind: "saved", itemId, state: saved, undo: previous },
      });
      if (state.snapshot.data && (reorders(saved) || reorders(entry.base) || fromLists === undefined)) {
        void loadSnapshot();
      }
      return;
    }
    update({
      ...show(itemId, entry.base),
      saving: saving(itemId, false),
      notice: { kind: "save_failed", itemId, state: next },
    });
  }

  events.addEventListener("doctorcre-session-invalidated", retire);
  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    loadSnapshot,
    loadWeeks,
    loadFeed,
    loadMore,
    saveState,
    clearNotice: () => update({ notice: null }),
    retire,
    dispose() {
      disposed = true;
      events.removeEventListener("doctorcre-session-invalidated", retire);
      for (const controller of controllers) controller.abort();
      controllers.clear();
      listeners.clear();
    },
  };
}
