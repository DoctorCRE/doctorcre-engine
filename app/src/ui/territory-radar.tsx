import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import type {
  RadarFeed,
  RadarPartnerState,
  RadarSnapshot,
  RadarSourceIssue,
} from "../../../shared/territory-radar-wire.ts";
import { createBoundedRoot } from "./error-boundary.tsx";
import { markPageEntryLoaded, resolveDealroomBoot } from "./js/boot-mode.ts";
import { businessDay } from "./js/business-date.ts";
import { TOUCH_LAYOUT } from "./js/touch-layout.ts";
import { createRadarClient, type RadarClient } from "./territory-radar/client.ts";
import { FeedView, shownItems } from "./territory-radar/feed-view.tsx";
import {
  DEFAULT_RADAR_FILTERS,
  feedQuery,
  filtersFromParams,
  findSignal,
  type RadarFilters,
  sourceIssueText,
  withFilters,
} from "./territory-radar/model.ts";
import { ReadingPane, ReadingSheet } from "./territory-radar/reading-pane.tsx";
import { createRadarSession, type RadarSession, type RadarSessionState } from "./territory-radar/session-store.ts";
import { type OpenSignal, otherSources, SnapshotView, type StoryOrigin } from "./territory-radar/snapshot-view.tsx";
import { mondayOf, weekFromParams } from "./territory-radar/week.ts";
import { WeeksView } from "./territory-radar/weeks-view.tsx";

// The drawing docks the 400px pane from 1024px up and uses the bottom sheet below it.
const SHEET_LAYOUT = "(max-width:1023px)";
const VIEWS = [
  { view: "snapshot", label: "Weekly Edition" },
  { view: "all", label: "All Signals" },
  { view: "weeks", label: "Past weeks" },
] as const;
type View = (typeof VIEWS)[number]["view"];
export type RadarHosts = { header: HTMLElement | null; tabs: HTMLElement | null };

const runClock = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  weekday: "short",
  hour: "numeric",
  minute: "2-digit",
});
const runTime = (value: string | null) => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? runClock.format(date).replace(",", "") : null;
};

const SAVED: Record<RadarPartnerState | "cleared", string> = {
  watching: "Watching this signal.",
  pinned: "Signal pinned.",
  dismissed: "Signal dismissed.",
  cleared: "Signal cleared.",
};

function useMedia(query: string) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const change = () => setMatches(media.matches);
    change();
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, [query]);
  return matches;
}

/** View, filters and the open signal live in the address so a link reopens the same place. */
function useAddress() {
  const [params, setParams] = useState(() => new URLSearchParams(location.search));
  useEffect(() => {
    const sync = () => setParams(new URLSearchParams(location.search));
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);
  const navigate = useCallback((next: URLSearchParams, mode: "push" | "replace" = "replace") => {
    const search = next.toString();
    const url = `${location.pathname}${search ? `?${search}` : ""}${location.hash}`;
    if (mode === "push") history.pushState(null, "", url);
    else history.replaceState(null, "", url);
    setParams(next);
  }, []);
  return { params, navigate };
}

function SourceIssues({ issues }: { issues: RadarSourceIssue[] }) {
  if (!issues.length) return null;
  return (
    <ul aria-label="Sources without coverage">
      {issues.map((issue) => (
        <li key={`${issue.name}|${issue.jurisdiction}`}>{sourceIssueText(issue)}</li>
      ))}
    </ul>
  );
}

function FreshnessPill({
  sources,
  collector,
  issues,
}: {
  sources: RadarFeed["sources"] | null;
  collector: RadarSnapshot["collector"] | null;
  issues: RadarSourceIssue[];
}) {
  const [open, setOpen] = useState(false);
  const missing = collector?.missing ?? false;
  if (!sources && !missing) return null;
  const failed = sources?.failed_last_run ?? 0;
  const notRun = sources ? Math.max(0, sources.enabled - sources.ok_last_run - failed) : 0;
  const finished = sources?.last_run_finished_at ?? collector?.last_run_finished_at ?? null;
  const label = [
    sources ? `${sources.ok_last_run}/${sources.enabled} sources healthy` : null,
    failed > 0 ? `${failed} failed` : null,
    notRun > 0 ? `${notRun} not run` : null,
    missing ? "Sunday harvest missed" : null,
    runTime(finished),
  ]
    .filter(Boolean)
    .join(" · ");
  const countsNote = sources
    ? notRun > 0
      ? `Territory Radar reads ${sources.enabled} public sources every Sunday evening; ${sources.ok_last_run} succeeded, ${failed} failed, and ${notRun} ${notRun === 1 ? "has" : "have"} not run yet. `
      : `Territory Radar reads ${sources.enabled} public sources every Sunday evening; ${sources.ok_last_run} succeeded and ${failed} failed in the last run. `
    : "";
  return (
    <div className="radar-freshness">
      <button
        type="button"
        className="v2-tag radar-freshness-pill"
        data-status={failed > 0 || notRun > 0 || missing ? "warn" : "ok"}
        aria-expanded={open}
        aria-controls="radar-freshness-note"
        onClick={() => setOpen(!open)}
      >
        <span className="v2-status-glyph" aria-hidden="true" />
        {label}
      </button>
      {open && (
        <div id="radar-freshness-note" className="radar-freshness-note">
          <p>
            {countsNote}
            When one source fails, signals from every healthy source still publish normally.
            {missing
              ? " The Sunday harvest did not report on schedule, so this week's newest signals may be missing."
              : ""}
          </p>
          <SourceIssues issues={issues} />
        </div>
      )}
    </div>
  );
}

const TAB_KEYS: Record<string, (index: number) => number> = {
  ArrowRight: (index) => (index + 1) % VIEWS.length,
  ArrowLeft: (index) => (index + VIEWS.length - 1) % VIEWS.length,
  Home: () => 0,
  End: () => VIEWS.length - 1,
};

function ViewTabs({ view, onView }: { view: View; onView: (view: View) => void }) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector(`#radar-tab-${view}`)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [view]);
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = TAB_KEYS[event.key];
    const next = step && VIEWS[step(VIEWS.findIndex((entry) => entry.view === view))];
    if (!next) return;
    event.preventDefault();
    onView(next.view);
    list.current?.querySelector<HTMLElement>(`#radar-tab-${next.view}`)?.focus();
  };
  return (
    <div ref={list} className="radar-tabs" role="tablist" aria-label="Territory Radar views" onKeyDown={move}>
      {VIEWS.map((entry) => (
        <button
          key={entry.view}
          id={`radar-tab-${entry.view}`}
          type="button"
          role="tab"
          className="v2-tab"
          aria-selected={view === entry.view}
          aria-controls="radar-panel"
          tabIndex={view === entry.view ? 0 : -1}
          onClick={() => onView(entry.view)}
        >
          {entry.label}
        </button>
      ))}
    </div>
  );
}

const portal = (host: HTMLElement | null, node: ReactNode) => host && createPortal(node, host);

type Navigate = ReturnType<typeof useAddress>["navigate"];

/** Clears filters the link named but the Engine would refuse, or that the Engine did refuse, with a notice. */
function useFilterRecovery(
  params: URLSearchParams,
  refused: boolean,
  navigate: Navigate,
  setMessage: (message: string) => void,
) {
  const latest = useRef(params);
  latest.current = params;
  const { rejected } = filtersFromParams(params);
  useEffect(() => {
    if (!rejected) return;
    navigate(withFilters(latest.current, filtersFromParams(latest.current).filters));
    setMessage("Some filters in the link were not recognized, so they were cleared.");
  }, [rejected, navigate, setMessage]);
  useEffect(() => {
    if (!refused) return;
    navigate(withFilters(latest.current, DEFAULT_RADAR_FILTERS));
    setMessage("Those filters could not be used, so they were cleared.");
  }, [refused, navigate, setMessage]);
}

/** Closing the pane returns focus to the control that opened it, falling back by signal id if detached. */
function useFocusReturn(paneOpen: boolean, selectedId: string | null, openerRef: RefObject<HTMLElement | null>) {
  const wasOpen = useRef(false);
  const openedId = useRef<string | null>(null);
  useEffect(() => {
    if (paneOpen) {
      if (!wasOpen.current) openedId.current = selectedId;
      wasOpen.current = true;
      return;
    }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    const opener = openerRef.current;
    openerRef.current = null;
    const id = openedId.current;
    openedId.current = null;
    if (opener?.isConnected) {
      opener.focus();
      return;
    }
    if (!id) return;
    [...document.querySelectorAll<HTMLElement>("[data-signal-id]")]
      .find((node) => node.dataset.signalId === id)
      ?.focus();
  }, [paneOpen, selectedId, openerRef]);
}

function useEscape(active: boolean, close: () => void) {
  useEffect(() => {
    if (!active) return;
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      close();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [active, close]);
}

function noticeText(notice: RadarSessionState["notice"]) {
  if (notice?.kind === "saved") return SAVED[notice.state ?? "cleared"];
  if (notice?.kind === "save_failed") return "Couldn't save that change. The previous choice is restored.";
  return "";
}

/** One polite live region for result counts and saves, with Undo after a dismissal and Try again after a failure. */
function StatusLine({ state, session, text }: { state: RadarSessionState; session: RadarSession; text: string }) {
  const { notice } = state;
  const retired = state.session === "retired";
  return (
    <div className="radar-notice">
      <p className="radar-live" role="status" aria-live="polite">
        {retired ? "Your session ended. Sign in again to see Territory Radar." : noticeText(notice) || text}
      </p>
      {notice?.kind === "saved" && notice.state === "dismissed" && (
        <button
          type="button"
          className="v2-btn v2-btn--secondary"
          onClick={() => void session.saveState(notice.itemId, notice.undo)}
        >
          Undo
        </button>
      )}
      {notice?.kind === "save_failed" && (
        <button
          type="button"
          className="v2-btn v2-btn--secondary"
          onClick={() => void session.saveState(notice.itemId, notice.state)}
        >
          Try again
        </button>
      )}
    </div>
  );
}

function Controls({
  state,
  view,
  activeTab,
  phone,
  onView,
  onRefresh,
}: {
  state: RadarSessionState;
  view: View;
  activeTab: View;
  phone: boolean;
  onView: (view: View) => void;
  onRefresh: () => void;
}) {
  if (state.session === "retired") return null;
  return (
    <>
      <ViewTabs view={activeTab} onView={onView} />
      {!phone && (
        <FreshnessPill
          key={view}
          sources={state.feed.data?.sources ?? null}
          collector={state.snapshot.data?.collector ?? null}
          issues={state.snapshot.data?.source_issues ?? []}
        />
      )}
      <button type="button" className="v2-btn v2-btn--ghost radar-refresh" onClick={onRefresh}>
        Refresh
      </button>
    </>
  );
}

function RadarSubbar({ state, view, phone }: { state: RadarSessionState; view: View; phone: boolean }) {
  if (!phone || state.session === "retired") return null;
  const sources = state.feed.data?.sources ?? null;
  const collector = state.snapshot.data?.collector ?? null;
  if (!sources && !collector?.missing) return null;
  return (
    <div className="radar-subbar">
      <FreshnessPill
        key={view}
        sources={sources}
        collector={collector}
        issues={state.snapshot.data?.source_issues ?? []}
      />
    </div>
  );
}

function RadarContent({
  view,
  state,
  archived,
  filters,
  selectedId,
  onOpen,
  onShowAll,
  onFilters,
  onMore,
  onWeek,
  onPastWeeks,
  onReloadSnapshot,
  onReloadWeeks,
  onReloadFeed,
}: {
  view: View;
  state: RadarSessionState;
  archived: boolean;
  filters: RadarFilters;
  selectedId: string | null;
  onOpen: OpenSignal;
  onShowAll: (corridor?: RadarFilters["corridor"]) => void;
  onFilters: (next: RadarFilters) => void;
  onMore: () => void;
  onWeek: (week: string | null) => void;
  onPastWeeks: () => void;
  onReloadSnapshot: () => void;
  onReloadWeeks: () => void;
  onReloadFeed: () => void;
}) {
  if (state.session === "retired") return null;
  if (view === "weeks") {
    return (
      <div className="radar-scroll">
        <WeeksView
          weeks={state.weeks}
          shown={state.snapshot.data?.week_of ?? null}
          onWeek={onWeek}
          onReload={onReloadWeeks}
        />
      </div>
    );
  }
  if (view === "snapshot") {
    return (
      <div className="radar-scroll">
        <SnapshotView
          snapshot={state.snapshot}
          archived={archived}
          selectedId={selectedId}
          onOpen={onOpen}
          onCorridorMore={(corridor) => onShowAll(corridor)}
          onBrowseAll={() => onShowAll()}
          onReload={onReloadSnapshot}
          onLatest={() => onWeek(null)}
          onPastWeeks={onPastWeeks}
        />
      </div>
    );
  }
  return (
    <FeedView
      feed={state.feed}
      filters={filters}
      selectedId={selectedId}
      onFilters={onFilters}
      onOpen={onOpen}
      onMore={onMore}
      onReload={onReloadFeed}
    />
  );
}

function buildPaneProps({
  signal,
  view,
  storyOrigin,
  state,
  session,
  onOpen,
  onClose,
}: {
  signal: ReturnType<typeof findSignal>;
  view: View;
  storyOrigin: StoryOrigin | null;
  state: RadarSessionState;
  session: RadarSession;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  return {
    signal,
    related: signal && view === "snapshot" ? otherSources(state.snapshot.data?.edition, signal.id, storyOrigin) : [],
    saving: signal ? state.saving.has(signal.id) : false,
    onOpen,
    onState: (next: RadarPartnerState | null) => {
      if (signal) void session.saveState(signal.id, next);
    },
    onClose,
  };
}

function useArchivedEdition(session: RadarSession, view: View, week: string | null, weeks: RadarSessionState["weeks"]) {
  const datedWeek = view === "snapshot" ? week : null;
  useEffect(() => {
    if (view === "weeks" || datedWeek !== null) void session.loadWeeks();
  }, [session, view, datedWeek]);
  const latestWeek = weeks.data?.[0]?.week_of ?? (weeks.read === "unavailable" ? mondayOf(businessDay()) : null);
  return datedWeek !== null && latestWeek !== null && datedWeek < latestWeek;
}

function TerritoryRadar({ session, hosts }: { session: RadarSession; hosts: RadarHosts }) {
  const state = useSyncExternalStore(session.subscribe, session.getState);
  const { params, navigate } = useAddress();
  const phone = useMedia(TOUCH_LAYOUT);
  const sheet = useMedia(SHEET_LAYOUT);
  const [message, setMessage] = useState("");
  const [storyOrigin, setStoryOrigin] = useState<StoryOrigin | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const latestParams = useRef(params);
  latestParams.current = params;
  const view: View = VIEWS.find((entry) => entry.view === params.get("view"))?.view ?? "snapshot";
  const week = weekFromParams(params);
  const archived = useArchivedEdition(session, view, week, state.weeks);
  const activeTab = archived ? "weeks" : view;
  const { filters } = filtersFromParams(params);
  const query = feedQuery(filters).toString();
  const selectedId = params.get("item");
  const retired = state.session === "retired";

  useEffect(() => {
    void session.loadSnapshot(week);
  }, [session, week]);
  useEffect(() => {
    void session.loadFeed(new URLSearchParams(query));
  }, [session, query]);
  useFilterRecovery(params, state.feed.refused, navigate, setMessage);
  const close = useCallback(() => {
    setStoryOrigin(null);
    const next = new URLSearchParams(latestParams.current);
    next.delete("item");
    navigate(next);
  }, [navigate]);
  useEffect(() => {
    if (retired && latestParams.current.has("item")) close();
  }, [retired, close]);

  const signal = selectedId
    ? findSignal(selectedId, state.snapshot.data, state.feed.data, view === "snapshot" ? "snapshot" : "all")
    : null;
  const settled = state.snapshot.read !== "reading" && state.feed.read !== "reading";
  const paneOpen = selectedId !== null && !retired && (signal !== null || settled);
  useFocusReturn(paneOpen, selectedId, openerRef);
  useEscape(paneOpen && !sheet, close);

  const openRelated = (id: string) => {
    const next = new URLSearchParams(latestParams.current);
    next.set("item", id);
    navigate(next);
  };
  const open: OpenSignal = (id, context) => {
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    openerRef.current = context?.opener ?? (active?.dataset.signalId === id ? active : null);
    setStoryOrigin(context?.story ?? null);
    openRelated(id);
  };
  const showView = (next: View, corridor: RadarFilters["corridor"] = null) => {
    const address = new URLSearchParams(latestParams.current);
    if (next === "snapshot") {
      address.delete("view");
      address.delete("week");
      if (week) address.delete("item");
    } else address.set("view", next);
    setMessage("");
    navigate(corridor ? withFilters(address, { ...DEFAULT_RADAR_FILTERS, corridor }) : address, "push");
  };
  const setFilters = (next: RadarFilters) => {
    setMessage("");
    navigate(withFilters(latestParams.current, next));
  };
  const reloadFeed = () => void session.loadFeed(new URLSearchParams(query));
  const reloadWeeks = () => void session.loadWeeks();
  const reloadSnapshot = () => {
    void session.loadSnapshot();
    if (week) reloadWeeks();
  };
  const refresh = () => {
    if (view === "snapshot") reloadSnapshot();
    if (view === "weeks") reloadWeeks();
    reloadFeed();
  };
  const showWeek = (next: string | null) => {
    setStoryOrigin(null);
    const address = new URLSearchParams(latestParams.current);
    address.delete("view");
    address.delete("item");
    if (next) address.set("week", next);
    else address.delete("week");
    setMessage("");
    navigate(address, "push");
  };
  const items = view === "all" ? shownItems(state.feed, filters.state) : null;
  const results = items ? `${items.length} ${items.length === 1 ? "signal" : "signals"} shown` : "";
  const paneProps = buildPaneProps({
    signal,
    view,
    storyOrigin,
    state,
    session,
    onOpen: openRelated,
    onClose: close,
  });
  const docked = paneOpen && !sheet;
  return (
    <>
      {portal(
        phone ? hosts.tabs : hosts.header,
        <Controls
          state={state}
          view={view}
          activeTab={activeTab}
          phone={phone}
          onView={showView}
          onRefresh={refresh}
        />,
      )}
      <div className={docked ? "radar-body has-pane" : "radar-body"}>
        <div className="radar-panel" id="radar-panel" role="tabpanel" aria-labelledby={`radar-tab-${activeTab}`}>
          <RadarSubbar state={state} view={view} phone={phone} />
          <StatusLine state={state} session={session} text={message || results} />
          <RadarContent
            view={view}
            state={state}
            archived={archived}
            filters={filters}
            selectedId={selectedId}
            onOpen={open}
            onShowAll={(corridor) => showView("all", corridor)}
            onFilters={setFilters}
            onMore={() => void session.loadMore()}
            onWeek={showWeek}
            onPastWeeks={() => showView("weeks")}
            onReloadSnapshot={reloadSnapshot}
            onReloadWeeks={reloadWeeks}
            onReloadFeed={reloadFeed}
          />
        </div>
        {docked && <ReadingPane {...paneProps} />}
      </div>
      {paneOpen && sheet && <ReadingSheet {...paneProps} />}
    </>
  );
}

/** Mounts the screen with its own private session; the returned dispose ends both. */
export function mountTerritoryRadar(host: HTMLElement, hosts: RadarHosts, client: RadarClient = createRadarClient()) {
  const session = createRadarSession(client, window);
  const root = createBoundedRoot(host, "territory-radar");
  root.render(<TerritoryRadar session={session} hosts={hosts} />);
  return {
    session,
    dispose() {
      root.unmount();
      session.dispose();
    },
  };
}

const page = typeof document === "undefined" ? null : document.getElementById("territoryRadar");
if (page) {
  markPageEntryLoaded();
  if (resolveDealroomBoot(location).mode !== "live") {
    page.textContent = "Sign in to the live DoctorCRE app to use Territory Radar.";
  } else {
    mountTerritoryRadar(page, {
      header: document.getElementById("territoryRadarHeader"),
      tabs: document.getElementById("territoryRadarTabs"),
    });
  }
  document.documentElement.removeAttribute("data-first-paint");
}
