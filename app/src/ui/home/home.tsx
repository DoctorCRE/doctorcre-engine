import { keepPreviousData, QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { BrowserRouter, Route, Routes, useLocation, useNavigate, useParams } from "react-router";
import type { DraftText } from "../../../../shared/doc.ts";
import type { HomeDocNoteTarget } from "../../../../shared/home-doc-note.ts";
import { openMountedDoc } from "../doc-companion.ts";
import type { DocLinkRequest } from "../doc-link";
import type { WatchForNote } from "../doc-watches.tsx";
import { createBoundedRoot } from "../error-boundary.tsx";
import { reportAppFailure } from "../failure-report.ts";
import { TOUCH_LAYOUT } from "../js/touch-layout.ts";
import { mountQuietLiveRefresh } from "../live-channel";
import { formatClock } from "../primitives/formatters.ts";
import type { mountRecordPanel } from "../record-panel";
import { CoverMenuItem, HomeActions } from "./actions";
import { cardObjectives, type ReviewDisplay, selectObjective } from "./card-triage.ts";
import { useComingUpDates } from "./coming-up-tile";
import { useDailyOutreach } from "./daily-outreach-card.tsx";
import {
  callListBeyondMoves,
  dashboardWeek,
  deskRowMatches,
  queueCount,
  rankedDeskRows,
  readDailyCallList,
  readDashboard,
  readPartnerAskCard,
} from "./dashboard-read";
import { useHomeDealContext } from "./deal-context-read.ts";
import type { DocWorkNotice } from "./doc-strip.tsx";
import { askedByDocWork, readDocStrip, readHomeRanking, readRankedDesk } from "./doc-work-client.ts";
import { createDraftEdits, type DraftEdits, type TextDraft } from "./draft-edits.ts";
import { DropReason } from "./drop-reason.tsx";
import { dropCategoryForItem } from "./drop-reasons.ts";
import type { EmailMemory } from "./email-composer.tsx";
import { draftReference, proposalIds } from "./engine-review.ts";
import { HomeEvidencePanel } from "./evidence-panel.tsx";
import {
  act as actHomeCommand,
  clearOlderSuggestions as clearOlderHomeSuggestions,
  type HomeCommandRunnerPorts,
  type Pending,
  rowNeighbours as readRowNeighbours,
  run as runHomeCommand,
} from "./home-command-runner.ts";
import { rankingKey, readHomeCount } from "./home-count.ts";
import { CoveredHome, LinkedReview } from "./home-covered-review.tsx";
import { homeDocTargetKey } from "./home-doc-note.ts";
import {
  cardTitle,
  EMPTY_ITEMS,
  errorMessage,
  HOME_QUIET_MS,
  inboxRefusal,
  liveReads,
  liveTileKeys,
  markHomeReady,
  moveShortcut,
  pageRelease,
  queryKey,
  rowControls,
  SAVED,
  savedMessage,
  snapshotNotes,
  snapshotPreps,
  snapshotQuiet,
  snapshotWarmReplies,
  UNDO_MS,
  type Undo,
  undoable,
  visibleRow,
} from "./home-inbox-helpers.ts";
import { type InboxRowPorts, renderInboxRow } from "./home-inbox-row.tsx";
import type { MoveFocusPorts, NoteAttempt, Save } from "./home-move-focus-views.tsx";
import { AskDocLaunch } from "./home-move-panes.tsx";
import { type MoveRowPorts, renderMove, renderMoveGroup, renderRankedRow } from "./home-move-rows.tsx";
import { createHomeReviewReconcile, nextMove } from "./home-review-reconcile.ts";
import { createHomeSaveActions, type ObjectiveSelection, type RefusedNote } from "./home-save-actions.ts";
import { createHomeSnapshotGate, readHomeSnapshot, saveHomeSnapshot } from "./home-snapshot.ts";
import { HomeWorkspaceView } from "./home-workspace-view.tsx";
import {
  type Action,
  askRecordUrl,
  askResultUrl,
  currentInboxItems,
  dropCommand,
  type InboxClient,
  type InboxItem,
  type ItemResult,
  shelves,
  type TaskReceipt,
} from "./inbox";
import { readMeetings, useMeetingOutcomes } from "./meetings";
import { type GroupSwitcherItem, MoveGroupSwitcher } from "./move-focus.tsx";
import {
  decisionQueue,
  fieldNotesLocation,
  groupDeskRows,
  groupQueueMoves,
  leadMove,
  type MoveFilter,
  moveGroupIdentity,
  moveGroups,
  moveMatches,
  moveNoteTarget,
  moveTone,
  nextMemberInGroup,
  type QueueMove,
  queueMoves,
  subtractHomeNotes,
  urgentMailCount,
} from "./move-queue.ts";
import type { PaneEdits } from "./outreach-draft.tsx";
import { ReviewEvidence } from "./review-card";
import {
  CardTile,
  cardKey,
  dashboardCards,
  day,
  HomeGrid,
  PlaceholderTile,
  tileOf,
  useStacked,
  useTileRows,
} from "./sections";
import { SnoozeMenu } from "./snooze-menu.tsx";
import { snoozeUntil } from "./snooze-times.ts";
import { sourceExcerptText } from "./source-excerpt.ts";
import { useHomeTabBadge } from "./tab-badge.ts";
import { useMeetingRows, useTodayTours } from "./today-meetings.tsx";
import { clearVendorSession, tuesday, useVendorFocus } from "./vendor-focus.tsx";
import { weeklyAudienceLabel } from "./weekly-email.tsx";

export { inboxRefusal, markHomeReady } from "./home-inbox-helpers.ts";

type SnoozePreview = Readonly<{ items: readonly InboxItem[]; error: string }>;

type InboxProps = {
  client: InboxClient;
  docLinkRequest: DocLinkRequest | undefined;
  drafts: DraftEdits;
  actor?: "joe" | "dell" | null | undefined;
  readOnly?: boolean;
  snapshotStore?: TextDraft | undefined;
};

function Inbox({
  client,
  docLinkRequest,
  drafts,
  coverPartner,
  actor,
  readOnly = false,
  snapshotStore,
}: InboxProps & { coverPartner?: (() => void) | undefined }) {
  const route = useLocation();
  const home = route.pathname === "/";
  const engineHome = document.documentElement.hasAttribute("data-home-today-from-engine");
  const redesigned = home && engineHome;
  const partner = actor === "joe" ? "Dell" : actor === "dell" ? "Joe" : "partner";
  const [filter, setFilter] = useState<MoveFilter | "leads">("all");
  const [homeId, setHomeId] = useState<string | null>(null);
  const [vendorId, setVendorId] = useState<string | null>(null);
  const savedScroll = useRef(0);
  const [phone, setPhone] = useState(() => matchMedia(TOUCH_LAYOUT).matches);
  const [sheetOpen, setSheetOpen] = useState(false);
  const outreach = useDailyOutreach({ enabled: redesigned, readOnly });
  const sheetOpener = useRef<HTMLElement | null>(null);
  const focusDetails = useRef(false);
  const focusSurvivingReview = useRef<string | null>(null);
  useEffect(() => {
    const layout = matchMedia(TOUCH_LAYOUT);
    const update = () => {
      setPhone(layout.matches);
      setSheetOpen(false);
    };
    layout.addEventListener("change", update);
    return () => layout.removeEventListener("change", update);
  }, []);
  const recordPanel = useRef<ReturnType<typeof mountRecordPanel>>(null);
  const workspace = useRef<HTMLDivElement>(null);
  const reopenEvidence = useRef<HTMLButtonElement>(null);
  const readHomeEvidence = useCallback(
    async (itemId: string, signal: AbortSignal) => {
      if (itemId.startsWith("partner_ask:")) {
        const { item, ask, author } = await readPartnerAskCard(itemId, signal);
        if ("proposalHref" in ask) return { title: item.title, content: <a href={ask.proposalHref}>Open proposal</a> };
        const note = ask.source.kind === "note";
        return {
          title: item.context_label ?? item.title,
          content: (
            <>
              <p>{note ? `Note from ${author}` : `Step assigned by ${author}`}</p>
              <blockquote>{sourceExcerptText(item.title)}</blockquote>
              <a href={askResultUrl(ask.target, ask.source)}>{note ? "Open source note" : "Open assigned step"}</a>
              <a href={askRecordUrl(ask.target)}>Open record</a>
            </>
          ),
        };
      }
      const result = await client.linkedReview.read(itemId, signal);
      if (result.state !== "active") return null;
      const review = await client.linkedReview.client.load(result.item, signal);
      return { title: result.item.title, content: <ReviewEvidence review={review} /> };
    },
    [client],
  );
  const { item_id: inboxItemId } = useParams();
  const item_id = home ? new URLSearchParams(route.search).get("card") || undefined : inboxItemId;
  const cache = useQueryClient();
  const ownDesk = redesigned && !new URLSearchParams(route.search).has("cover");
  const callListRead = useQuery({
    queryKey: ["home-call-list", actor],
    queryFn: ({ signal }) => readDailyCallList(signal),
    enabled: ownDesk,
  });
  const callList = callListRead.isError ? [] : (callListRead.data ?? []);
  const [snapshot] = useState(() => {
    if (!ownDesk || !snapshotStore || !actor) return null;
    const viewer = { actor, release: pageRelease() };
    return { store: snapshotStore, viewer, saved: readHomeSnapshot(snapshotStore, viewer) };
  });
  const [snapshotGate] = useState(createHomeSnapshotGate);
  const deskKey = ["home-ranked-desk", actor] as const;
  const desk = useQuery({
    queryKey: deskKey,
    queryFn: async ({ signal }) => {
      const clean = snapshotGate.beginRead();
      const read = await readRankedDesk(
        signal,
        cache.getQueryData<Awaited<ReturnType<typeof readRankedDesk>>>(deskKey),
      );
      if (snapshot && clean()) saveHomeSnapshot(snapshot.store, snapshot.viewer, { desk: read });
      return read;
    },
    initialData: snapshot?.saved?.desk,
    initialDataUpdatedAt: 0,
    enabled: ownDesk,
    // eslint-disable-next-line no-restricted-syntax -- Query clears the minute clock on unmount. Ready work can arrive without a live notice.
    refetchInterval: (query) => (query.state.data?.supported ? 60_000 : false),
  });
  const strip = useQuery({
    queryKey: ["home-doc-strip", actor],
    queryFn: ({ signal }) => readDocStrip(signal),
    enabled: ownDesk,
    // eslint-disable-next-line no-restricted-syntax -- Query clears the minute clock on unmount. Mac work counts change without a live notice.
    refetchInterval: (query) => (query.state.data?.status ? 60_000 : false),
  });
  const [docWorkNotice, setDocWorkNotice] = useState<DocWorkNotice | null>(null);
  const [staleWork, setStaleWork] = useState<Extract<
    ReturnType<typeof rankedDeskRows>[number],
    { kind: "doc_work" }
  > | null>(null);

  // Saves in flight, read synchronously; `saving` mirrors it so the refresh schedule pauses and resumes with it.
  const inFlight = useRef(new Map<Save, number>());
  const [saving, setSaving] = useState<ReadonlyMap<Save, number>>(() => new Map());
  const mounted = useRef(true);
  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      if (!(home && engineHome)) return client.read(signal);
      const clean = snapshotGate.beginRead();
      const dashboard = await readDashboard(signal, readOnly);
      if (snapshot && clean()) saveHomeSnapshot(snapshot.store, snapshot.viewer, { dashboard });
      return dashboard;
    },
    initialData: snapshot?.saved?.dashboard,
    initialDataUpdatedAt: 0,
    refetchOnWindowFocus: () => !inFlight.current.has("note"),
    // eslint-disable-next-line no-restricted-syntax -- The standalone Inbox has no live subscription. Query clears its minute clock on unmount.
    refetchInterval: () =>
      !redesigned && navigator.onLine && document.visibilityState === "visible" && !saving.size ? 60_000 : false,
  });
  const inboxRank = useQuery({
    queryKey: rankingKey(actor),
    queryFn: ({ signal }) => readHomeRanking(signal),
    // The ranking reads beside the list; it applies only once the list proves it carries Engine marks.
    enabled: !home && engineHome,
    // eslint-disable-next-line no-restricted-syntax -- Refresh the shelf once a minute alongside Inbox while no save is in flight.
    refetchInterval: (query) => (query.state.data && !saving.size ? 60_000 : false),
  });
  const inboxRanking = query.data ? inboxRank.data : undefined;
  const older = home ? desk.data?.older : inboxRanking?.older_suggestions;
  // Each fresh list, after a save or on its minute clock, earns a fresh count.
  const homeCountRead = useQuery({
    queryKey: ["home-count", actor, cache.getQueryState(queryKey)?.dataUpdateCount],
    queryFn: ({ signal }) => readHomeCount(cache, actor, readOnly, signal),
    enabled: !home && engineHome && query.isSuccess,
    placeholderData: keepPreviousData,
  });
  const meetings = useQuery({
    queryKey: ["home-meetings"],
    queryFn: ({ signal }) => readMeetings(signal),
    enabled: home && engineHome,
  });
  const [, tickMinute] = useState(0);
  const [meetingDay, setMeetingDay] = useState(() => day(new Date()));
  const dealContext = useHomeDealContext(redesigned);
  const lastGroup = useRef<{ key: string; ids: string[]; activeId: string } | null>(null);
  const comingUpDates = useComingUpDates(redesigned, meetingDay, actor);
  // The ribbon follows the Engine's agenda day, which rolls to tomorrow once today's meetings are done.
  const agenda = meetings.data?.agenda;
  const scheduleDay = agenda?.day === "tomorrow" ? agenda.date : meetingDay;
  const scheduleTomorrow = scheduleDay !== meetingDay;
  // Tours wait for the agenda day, so an evening rollover reads one day, not today then tomorrow.
  const todayTours = useTodayTours(redesigned && !(meetings.isPending && meetings.isFetching), scheduleDay);
  const [handledMeetings, setHandledMeetings] = useState<ReadonlySet<string>>(() => new Set());
  const finishMeeting = useCallback((key: string, message: string) => {
    setHandledMeetings((handled) => new Set([...handled, key]));
    setNoticeAlert(false);
    setNotice(message);
  }, []);
  const meetingOutcomes = useMeetingOutcomes(meetings.data, meetingDay, handledMeetings);
  const quietFollowUps = snapshotQuiet(query.data);
  const meetingPreps = snapshotPreps(query.data);
  const incomplete = query.data && "grouped" in query.data ? query.data.incomplete : undefined;
  const queueKnown =
    query.isSuccess &&
    !query.isFetching &&
    !incomplete?.length &&
    meetings.isSuccess &&
    !meetings.isFetching &&
    !meetings.data.incomplete &&
    comingUpDates.loaded &&
    !comingUpDates.isError &&
    (!ownDesk || !desk.isPending);
  // Draw once the dashboard is known; later reads merge in place, and the latch keeps open reviews mounted.
  const settledOnce = useRef(false);
  if (!query.isPending) settledOnce.current = true;
  const settled = settledOnce.current;
  const scheduleRows = useMeetingRows(meetings.isError ? undefined : meetings.data, scheduleDay);
  useEffect(() => {
    if (!redesigned) return;
    const reads = liveReads(cache);
    const unmount = liveTileKeys.map(([key, keyForDay]) =>
      mountQuietLiveRefresh(
        document,
        key === queryKey[0] ? [key, "doc-turn"] : [key],
        HOME_QUIET_MS,
        async (notice, heardAt) => {
          const today = day(new Date());
          if (key === "home-tours" && (!notice || notice.topic === "day")) setMeetingDay(today);
          const filters = { queryKey: keyForDay?.(today) ?? [key], exact: true, type: "active" } as const;
          if (key === queryKey[0]) {
            if (!reads.shows(filters, heardAt)) snapshotGate.invalidate(snapshot?.store);
            if (inFlight.current.has("note")) return;
          }
          await reads.refresh(filters, heardAt);
        },
      ),
    );
    if (ownDesk)
      unmount.push(
        mountQuietLiveRefresh(document, ["home-inbox", "doc-turn"], HOME_QUIET_MS, async (_notice, heardAt) => {
          await Promise.all(
            [
              ["home-ranked-desk", actor],
              ["home-doc-strip", actor],
            ].map((key) => reads.refresh({ queryKey: key, exact: true, type: "active" }, heardAt)),
          );
        }),
      );
    return () => {
      for (const unsubscribe of unmount) unsubscribe();
      reads.stop();
    };
  }, [actor, cache, ownDesk, redesigned, snapshot, snapshotGate]);
  useEffect(() => {
    const host = document.getElementById("homeRoot");
    if (home && !query.isPending && host) markHomeReady(host);
  }, [home, query.isPending]);
  const [reviewing, setReviewing] = useState<InboxItem | null>(null);
  const [openedDraftId, setOpenedDraftId] = useState<string | null>(null);
  const filingDismiss = useRef<() => void>(null);
  const [canDeclineFiling, setCanDeclineFiling] = useState(false);
  const [reviewSender, setReviewSender] = useState<string | null>(null);
  const ordinaryObjective = useState<ObjectiveSelection>(null);
  const focusObjective = useState<ObjectiveSelection>(null);
  const [reviewDisplay, setReviewDisplay] = useState<ReviewDisplay | null>(null);
  const editingReview = reviewDisplay?.editing;
  const [reviewRevision, setReviewRevision] = useState(0);
  const reviewFocus = useRef<{
    opener: HTMLElement;
    tile: Element | null;
    preceding: Set<HTMLElement>;
    scrollY: number;
  }>(null);
  // Below three columns an opened item covers the screen, and Back returns to the list where it was.
  const stacked = useStacked();
  const covering = home && stacked;
  const [switchingBlocked, blockSwitching] = useState(false);
  const openedLink = useRef<string | null>(null);
  useLayoutEffect(() => {
    const focus = reviewFocus.current;
    if (redesigned || reviewing || !focus) return;
    const { opener, preceding } = focus;
    const tile = focus.tile?.isConnected ? focus.tile : null;
    const links = Array.from(tile?.querySelectorAll<HTMLElement>(`[data-inbox-row] ${cardTitle}`) ?? []).filter(
      visibleRow,
    );
    const target = visibleRow(opener)
      ? opener
      : (links.find((link) => !preceding.has(link)) ??
        links.at(-1) ??
        Array.from(root.current?.querySelectorAll<HTMLElement>(`[data-inbox-row] ${cardTitle}`) ?? []).find(
          visibleRow,
        ) ??
        tile?.querySelector<HTMLElement>("h2") ??
        root.current?.querySelector<HTMLElement>(".home-slice h2"));
    (target || root.current)?.focus({ preventScroll: true });
    if (covering) scrollTo({ top: focus.scrollY });
    reviewFocus.current = null;
  }, [reviewing, covering, redesigned]);
  const [pending, setPending] = useState<Pending | null>(null);
  const busy = saving.has("card") || saving.has("note");
  const [notice, setNotice] = useState("");
  const [noticeAlert, setNoticeAlert] = useState(false);
  const [noteAttempt, setNoteAttempt] = useState<NoteAttempt>();
  const [refusedNotes, setRefusedNotes] = useState(() => new Map<string, RefusedNote>());
  const [savedNote, setSavedNote] = useState<string>();
  const [watchNote, setWatchNote] = useState<WatchForNote | null>(null);
  const showNotice = useCallback((text: string, alert = false) => {
    setSavedNote(undefined);
    setNoticeAlert(alert);
    setNotice(text);
  }, []);
  const [failures, setFailures] = useState<ItemResult[]>([]);
  const [undo, setUndo] = useState<Undo[]>([]);
  const automaticUndoKeys = useRef(new Map<string, string>());
  const [dropping, setDropping] = useState<{ item: InboxItem; opener: HTMLButtonElement } | null>(null);
  const [snooze, setSnooze] = useState<SnoozePreview | null>(null);
  const [online, setOnline] = useState(navigator.onLine);
  const root = useRef<HTMLElement>(null);
  const gesture = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const host = root.current;
    if (!host || redesigned) return;
    let unbind: (() => void) | undefined;
    let gone = false;
    // The menu opens on a long press or right-click, never on first paint, so it loads after.
    void import("../card-quick-menu")
      .then(({ bindCardQuickMenu }) => {
        if (gone) return;
        unbind = bindCardQuickMenu(host, {
          card: "[data-inbox-row]",
          // An open review is for reading and copying.
          exclude: ".home-inline-review",
          // A row's title link covers the row, so a right-click there still opens the row's menu.
          rowLink: "[data-row-opens] > .inbox-copy > h3 > a",
          name: (row) => row.querySelector("h3")?.textContent ?? "",
          actions: (row) => {
            // Only the row's own buttons: an open review card has actions of its own.
            const buttons = Array.from(row.querySelectorAll<HTMLInputElement | HTMLButtonElement>(rowControls))
              .filter((button) => !button.disabled)
              .map((button) => ({
                label: button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "",
                control: button,
              }));
            const title = row.querySelector<HTMLElement>("h3 a");
            return buttons.length || !title ? buttons : [{ label: "Open", control: title }];
          },
          focusTarget: (row) =>
            row.querySelector<HTMLElement>("h3 a") ??
            Array.from(row.querySelectorAll<HTMLInputElement | HTMLButtonElement>(rowControls)).find(
              (button) => !button.disabled,
            ) ??
            null,
        });
      })
      .catch((error: unknown) => {
        if (!gone) reportAppFailure("Could not mount the Home quick menu.", error);
      });
    return () => {
      gone = true;
      unbind?.();
    };
  }, [redesigned]);
  useEffect(() => {
    mounted.current = true;
    let lastRefresh = -Infinity;
    const refresh = () => {
      if (home && engineHome) setMeetingDay(day(new Date()));
      if (
        !navigator.onLine ||
        document.visibilityState !== "visible" ||
        inFlight.current.size ||
        cache.getQueryState(queryKey)?.fetchStatus === "fetching" ||
        Date.now() - lastRefresh < 1000
      )
        return;
      lastRefresh = Date.now();
      void cache.invalidateQueries({ queryKey: ["home-marketing"] });
      void query.refetch({ cancelRefetch: false });
      if (redesigned) void meetings.refetch({ cancelRefetch: false });
    };
    const update = () => {
      setOnline(navigator.onLine);
      if (navigator.onLine) refresh();
    };
    // eslint-disable-next-line no-restricted-syntax -- At most one read per 1000ms only on focus; overlapping reads and writes suppress it.
    addEventListener("focus", refresh);
    // eslint-disable-next-line no-restricted-syntax -- At most one read per 1000ms only on visible return; hidden and offline views send none.
    document.addEventListener("visibilitychange", refresh);
    // eslint-disable-next-line no-restricted-syntax -- At most one read per 1000ms only on reconnect; never runs a mutation.
    addEventListener("online", update);
    addEventListener("offline", update);
    return () => {
      mounted.current = false;
      removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      removeEventListener("online", update);
      removeEventListener("offline", update);
    };
  }, [cache, engineHome, home, meetings.refetch, query.refetch, redesigned]);
  const undoNotice = useRef("");
  const toastUndo = useRef<(entry: Undo) => void>(() => {});
  const toast = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!undo.length) return;
    // eslint-disable-next-line no-restricted-syntax -- One Undo window, restarted by each save and cleared on unmount.
    const timer = window.setTimeout(() => {
      setUndo([]);
      setNotice((current) => (current === undoNotice.current ? "" : current));
    }, UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [undo]);
  useEffect(() => {
    if (!home || !engineHome) return;
    let timer: number;
    function updateDay() {
      tickMinute((n) => n + 1);
      setMeetingDay(day(new Date()));
      // Central midnight falls on a UTC minute boundary, even across DST.
      // eslint-disable-next-line no-restricted-syntax -- One local clock timer, cleared on leaving Home.
      timer = window.setTimeout(updateDay, 60_000 - (Date.now() % 60_000));
    }
    updateDay();
    return () => window.clearTimeout(timer);
  }, [engineHome, home]);
  const snoozeOpener = useRef<HTMLElement | null>(null);
  const [snoozeCancelled, setSnoozeCancelled] = useState(0);
  function openSnooze(items: readonly InboxItem[]) {
    if (inFlight.current.size || pending) return;
    setSnooze({ items, error: "" });
  }
  function cancelSnooze() {
    setSnooze(null);
    setSnoozeCancelled((value) => value + 1);
  }
  useLayoutEffect(() => {
    if (snoozeCancelled) snoozeOpener.current?.focus();
  }, [snoozeCancelled]);
  const [focusTargets, setFocusTargets] = useState<{ preferred: string[] | "list" } | null>(null);
  function focusRow(preferred: string[] | "list" = []) {
    setFocusTargets({ preferred });
  }
  useLayoutEffect(() => {
    if (!focusTargets) return;
    const links = Array.from(root.current?.querySelectorAll<HTMLElement>(`[data-inbox-row] ${cardTitle}`) || []).filter(
      visibleRow,
    );
    const { preferred } = focusTargets;
    const row =
      preferred === "list"
        ? undefined
        : (preferred
            .map((id) => links.find((node) => node.closest<HTMLElement>("[data-inbox-row]")?.dataset.inboxRow === id))
            .find(Boolean) ?? links[0]);
    const target =
      row ??
      root.current?.querySelector<HTMLElement>(".vendor-band h2, .home-queue h2, .home-slice h2") ??
      document.querySelector<HTMLElement>("#inboxCommands button") ??
      root.current;
    target?.focus();
    target?.scrollIntoView({ block: "center" });
  }, [focusTargets]);
  const dashboardItems = useMemo(
    () =>
      currentInboxItems(
        query.data?.items ?? EMPTY_ITEMS,
        new Set([...(older ?? []).map((item) => item.id), ...askedByDocWork(desk.data)]),
      ),
    [query.data, older, desk.data],
  );
  // Until the next attention sweep the same conversation can still show only the incoming suggestion.
  const heldReply =
    openedDraftId &&
    reviewing &&
    draftReference(reviewing)?.id === openedDraftId &&
    !dashboardItems.some((row) => draftReference(row)?.id === openedDraftId)
      ? reviewing
      : null;
  if (openedDraftId && !heldReply) setOpenedDraftId(null);
  const items = useMemo(
    () =>
      heldReply ? [...dashboardItems.filter((row) => cardKey(row) !== cardKey(heldReply)), heldReply] : dashboardItems,
    [dashboardItems, heldReply],
  );
  const today = day(new Date(query.dataUpdatedAt || Date.now()));
  const pinnedTile = reviewing && tileOf(reviewing);
  const tiles = useMemo(() => {
    const placed = dashboardCards(items, today);
    for (const tile of ["reminders", "inbox", "waiting"] as const)
      if (!redesigned && reviewing && tile !== pinnedTile)
        placed[tile] = placed[tile].filter((item) => cardKey(item) !== cardKey(reviewing));
    return placed;
  }, [items, today, reviewing, pinnedTile, redesigned]);
  const decisionRead = query.data && "grouped" in query.data && !query.isError ? query.data.deal_decisions : null;
  const workbench = useMemo(
    () => decisionQueue(tiles, redesigned ? decisionRead : undefined),
    [tiles, decisionRead, redesigned],
  );
  const docNotes = snapshotNotes(query.data);
  const directionFor = (target: HomeDocNoteTarget | undefined) =>
    target &&
    docNotes?.directions.find((direction) => homeDocTargetKey(direction.target) === homeDocTargetKey(target))?.text;
  const workTiles = useMemo(() => subtractHomeNotes(workbench.tiles, docNotes?.cleared), [workbench.tiles, docNotes]);
  const decisionCoverage = workbench.decisions.length > 0 || !!decisionRead?.withdrawn.length;
  const pinnedReminder = !redesigned && pinnedTile === "reminders" && !reviewing?.covered_by_meeting ? reviewing : null;
  const drawn = {
    reminders: useTileRows(workTiles.reminders, pinnedReminder, true),
    inbox: useTileRows(workTiles.inbox, !redesigned && pinnedTile === "inbox" ? reviewing : null),
    waiting: useTileRows(workTiles.waiting, !redesigned && pinnedTile === "waiting" ? reviewing : null),
  };
  const homeLoaded = query.data != null;
  const moves = queueMoves(
    drawn,
    comingUpDates.rows,
    meetingOutcomes,
    quietFollowUps,
    meetingDay,
    partner,
    meetingPreps,
    snapshotWarmReplies(query.data),
    workbench.decisions,
    redesigned && homeLoaded ? dashboardWeek(meetingDay) : undefined,
    docNotes?.cleared,
  );
  const writable = redesigned && !readOnly && actor && !new URLSearchParams(route.search).has("cover") ? actor : null;
  const now = Date.now();
  const focus = useVendorFocus({
    actor: writable,
    now,
    updated: settled ? (cache.getQueryState(queryKey)?.dataUpdateCount ?? 0) : 0,
    blocked: !!(
      saving.size ||
      pending ||
      editingReview ||
      switchingBlocked ||
      dropping ||
      snooze ||
      outreach.busy ||
      outreach.edit ||
      noteAttempt ||
      sheetOpen ||
      watchNote
    ),
    direct: !!item_id,
    announce: showNotice,
    switchView() {
      const queue = workspace.current?.querySelector(".home-queue");
      if (!visit) savedScroll.current = queue?.scrollTop ?? 0;
      setSheetOpen(false);
      setWatchNote(null);
      setReviewing(null);
      sheetOpener.current = null;
      if (!outreach.edit) outreach.pick(null);
    },
  });
  const visit = focus.visit;
  const active = !!visit;
  const [pickedObjective, pickObjective] = active ? focusObjective : ordinaryObjective;
  const moveId = active ? vendorId : homeId;
  const setMoveId = active ? setVendorId : setHomeId;
  const projection = visit && tuesday.project(moves, visit.read, visit.depth);
  const urgent =
    query.isError || decisionRead === null || workbench.stale ? null : active ? urgentMailCount(tiles.inbox, moves) : 0;
  useLayoutEffect(() => {
    const queue = workspace.current?.querySelector(".home-queue");
    if (queue) queue.scrollTop = active ? 0 : savedScroll.current;
  }, [active]);
  const leadsOnly = !active && filter === "leads";
  const showOutreach = active || filter === "all" || leadsOnly;
  const visibleMoves =
    projection?.rows ?? (filter === "leads" ? [] : moves.filter((move) => moveMatches(move, filter)));
  const deskRows =
    !active && desk.data?.ranked.length ? rankedDeskRows(moves, desk.data.ready, desk.data.ranked) : null;
  const rankedVisible = deskRows?.filter((row) => deskRowMatches(row, filter));
  const groupedDesk = useMemo(() => (rankedVisible ? groupDeskRows(rankedVisible) : null), [rankedVisible]);
  const groupedMoves = useMemo(() => {
    if (active || rankedVisible) return null;
    const ordered = moveGroups.flatMap((bucket) => {
      const rows = visibleMoves.filter((move) => move.group === bucket);
      const lead = bucket === "Today" ? leadMove(rows, meetingDay)?.move : undefined;
      return lead ? [lead, ...rows.filter((move) => move !== lead)] : rows;
    });
    return groupQueueMoves(ordered);
  }, [active, rankedVisible, visibleMoves, meetingDay]);
  const selectedDesk = rankedVisible?.find(({ id }) => id === moveId) ?? (staleWork?.id === moveId ? staleWork : null);
  const selectedMove = (active && focus.review?.move) || visibleMoves.find(({ id }) => id === moveId);
  const firstDesk = groupedDesk?.find(
    ({ primary }) => primary.kind !== "move" || primary.move.kind !== "weekly_review",
  );
  const firstMove = groupedMoves?.find(({ primary }) => primary.kind !== "weekly_review");
  const chosenDesk = selectedDesk ?? (selectedMove ? null : (firstDesk?.primary ?? null));
  const chosenWork =
    chosenDesk?.kind === "doc_work"
      ? (chosenDesk.work ?? (staleWork?.id === chosenDesk.id ? staleWork.work : undefined))
      : undefined;
  const chosenMove =
    chosenDesk?.kind === "move"
      ? chosenDesk.move
      : chosenDesk
        ? undefined
        : (selectedMove ?? firstMove?.primary ?? nextMove(visibleMoves, active, meetingDay));
  const rankLead = deskRows?.[0]?.rank;
  const [recoverable] = useState(() => new Map<string, DraftText>());
  const [emailEdits] = useState(() => new Map<string, PaneEdits & { email: EmailMemory }>());
  const homeEdits = useRef<PaneEdits>({});
  const vendorEdits = useRef<PaneEdits>({});
  const edits = active ? vendorEdits : homeEdits;
  const noteSelection = useRef("");
  const selectedNoteSource = watchNote
    ? [watchNote.id, watchNote.version]
    : chosenMove?.kind === "item"
      ? [chosenMove.id, chosenMove.item.base_version, pickedObjective?.id, reviewDisplay?.suggestionEdit]
      : chosenMove && moveNoteTarget(chosenMove);
  const selection = JSON.stringify([selectedNoteSource, active, filter, sheetOpen]);
  noteSelection.current = selection;
  const briefingMoves =
    query.data && !query.isError
      ? moves.filter(
          (move) => !(meetings.isError && move.kind === "meeting") && !(comingUpDates.isError && move.kind === "date"),
        )
      : undefined;
  const queue = redesigned
    ? visibleMoves.flatMap((move) => (move.kind === "item" ? [move.item] : []))
    : reviewing
      ? drawn[tileOf(reviewing)]
      : [];
  const {
    updateAfterSave,
    moveOn,
    advanceMove,
    nextSiblingMove,
    movesFrom,
    selectAfterSave,
    advanceAfterReview,
    refreshSavedReview,
    refreshDraft,
    reconcileReview,
  } = createHomeReviewReconcile({
    cache,
    query,
    linkedReview: client.linkedReview,
    home,
    redesigned,
    phone,
    filter,
    partner,
    meetingDay,
    dates: comingUpDates.rows,
    meetingOutcomes,
    visit,
    queue,
    chosenMove,
    openedDraftId,
    lastGroup,
    focusSurvivingReview,
    sheetOpener,
    setMoveId,
    setReviewing,
    setOpenedDraftId,
    setSheetOpen,
    focusRow,
    showNotice,
  });
  const chosenItem = chosenMove?.kind === "item" ? chosenMove.item : null;
  const {
    beginSave,
    endSave,
    saveNote,
    undoAutomatic,
    saveCovers,
    finish,
    changeStepItem,
    confirmSave,
    undoChange,
    submitDrop,
    dropMeeting,
  } = createHomeSaveActions({
    cache,
    query,
    snapshotStore: snapshot?.store,
    snapshotGate,
    inFlight,
    mounted,
    redesigned,
    chosenMove,
    docLinkRequest,
    readOnly,
    online,
    actor,
    meetingDay,
    visit,
    noteSelection,
    emailEdits,
    edits,
    focus,
    automaticUndoKeys,
    pending,
    editingReview,
    meetingActor: meetings.data?.actor,
    toast,
    toastUndo,
    setSaving,
    setMoveId,
    setNotice,
    showNotice,
    setNoteAttempt,
    setRefusedNotes,
    setSavedNote,
    setWatchNote,
    setReviewDisplay,
    pickObjective,
    movesFrom,
    nextSiblingMove,
    selectAfterSave,
    blockSwitching,
    setReviewing,
    setUndo,
    finishMeeting,
    run,
    act,
  });
  const commandPorts: HomeCommandRunnerPorts = {
    root,
    cache,
    mounted,
    inFlight,
    drafts,
    chosenItem,
    redesigned,
    home,
    client,
    reviewing,
    undo,
    undoNotice,
    meetingDay,
    pending,
    older,
    readOnly,
    online,
    beginSave,
    endSave,
    showNotice,
    confirmSave,
    setPending,
    setUndo,
    setFailures,
    setReviewRevision,
    focusRow,
    moveOn,
    advanceMove,
    advanceAfterReview,
    refreshSavedReview,
    updateAfterSave,
    refetchQuery: (options) => query.refetch(options),
    refetchRanking: (options) => inboxRank.refetch(options),
  };
  function rowNeighbours(id: string) {
    return readRowNeighbours(id, root.current);
  }
  function run(operation: Pending) {
    return runHomeCommand(operation, commandPorts);
  }
  function act(
    action: Action | "complete" | "reopen",
    items: readonly InboxItem[],
    until?: string,
    undoing = false,
    receipt?: TaskReceipt,
  ) {
    actHomeCommand(commandPorts, action, items, until, undoing, receipt);
  }
  function clearOlderSuggestions() {
    return clearOlderHomeSuggestions(commandPorts);
  }
  const refreshDecisions = () => query.refetch();
  const coveredWatchIds = workbench.coveredWatchIds;
  const paneShown = !phone || sheetOpen;
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const host = workspace.current;
    if (!phone || !sheetOpen || !viewport || !host) return;
    const resize = () => {
      const inset = viewport.scale === 1 ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0;
      host.style.setProperty("--home-note-keyboard-inset", `${inset}px`);
    };
    resize();
    viewport.addEventListener("resize", resize);
    viewport.addEventListener("scroll", resize);
    return () => {
      viewport.removeEventListener("resize", resize);
      viewport.removeEventListener("scroll", resize);
      host.style.removeProperty("--home-note-keyboard-inset");
    };
  }, [phone, sheetOpen]);
  useLayoutEffect(() => {
    const id = chosenDesk?.id ?? chosenMove?.id;
    if (redesigned && settled && paneShown && id && !moveId && (!ownDesk || !desk.isPending)) setMoveId(id);
  }, [chosenDesk, chosenMove, desk.isPending, moveId, ownDesk, paneShown, redesigned, settled, setMoveId]);
  useLayoutEffect(() => {
    if (!redesigned || (phone && !sheetOpen) || saving.size) return;
    const item = chosenItem;
    setReviewing((current) => {
      if (!item || !current || cardKey(current) !== cardKey(item)) return item;
      const basis = (row: InboxItem) =>
        JSON.stringify([row.item_id, row.base_version, draftReference(row), cardObjectives(row)]);
      return basis(item) === basis(current) ? current : item;
    });
  }, [chosenItem, phone, redesigned, saving, sheetOpen]);
  function position(open: InboxItem) {
    const at = queue.findIndex((item) => cardKey(item) === cardKey(open));
    if (at < 0) return undefined;
    const next = queue[at + 1] ?? (at > 0 ? queue[0] : undefined);
    return { at: at + 1, of: queue.length, next: next && !openingLocked ? () => setReviewing(next) : undefined };
  }
  const finishedElsewhere =
    home &&
    reviewing !== null &&
    !items.some(
      (item) =>
        (redesigned ? cardKey(item) === cardKey(reviewing) : item.item_id === reviewing.item_id) &&
        item.section !== "done",
    );
  const availableUndo = undo.filter((entry) => undoable(entry, items));
  // Like the top-notice Undo, the toast's waits while another save is in flight or unresolved.
  const undoLocked = saving.size > 0 || !!pending;
  useEffect(() => {
    const button = toast.current?.querySelector<HTMLButtonElement>(".receipt-undo");
    if (button) button.disabled = undoLocked;
  });
  toastUndo.current = (entry) =>
    undoable(entry, items)
      ? undoChange(entry)
      : showNotice("This card changed after the save. Undo is unavailable; nothing was changed.", true);
  const exactLinked =
    redesigned && item_id?.startsWith("suggestion:")
      ? workTiles.inbox.find((item) => proposalIds(item).includes(item_id.slice("suggestion:".length)))
      : undefined;
  const placed = shelves(items, item_id);
  if (exactLinked) placed.current = exactLinked;
  const SHELF_LABELS = {
    working: "Dr. CRE is working",
    held: "Held",
    done: "Done",
    snoozed: "Snoozed",
  } as const;
  const visibleShelves = ["working", "held", "done", "snoozed"] as const;
  const openingLocked =
    (active && focus.saving) ||
    saving.size > 0 ||
    !!pending ||
    switchingBlocked ||
    !!dropping ||
    !!snooze ||
    editingReview === "decision";
  const { drafts: outreachDrafts, pick: pickOutreach, picked: pickedOutreach } = outreach;
  const outreachDraftCount = outreachDrafts.length;
  const queueRows = deskRows ?? moves.map((move) => ({ id: move.id, kind: "move" as const, move }));
  const filterCount = (value: MoveFilter | "leads") => queueCount(queueRows, value, outreachDraftCount, callList);
  // Home's badge, tab title, Doc's read and All tab share one count of visible rows; Inbox keeps that count on the badge.
  const homeCount = home ? (settled ? filterCount("all") : undefined) : homeCountRead.data;
  useEffect(() => {
    if (homeCount !== undefined) document.dispatchEvent(new CustomEvent("doctorcre:home-count", { detail: homeCount }));
  }, [homeCount]);
  useHomeTabBadge(home, homeCount ?? null);
  const firstDraftId = outreachDrafts[0]?.enrollment_id;
  useLayoutEffect(() => {
    if (leadsOnly && !phone && !openingLocked && !pickedOutreach && firstDraftId) pickOutreach(firstDraftId);
  }, [firstDraftId, leadsOnly, openingLocked, phone, pickOutreach, pickedOutreach]);
  const clearReview = focus.setReview;
  const closeSheet = useCallback(() => {
    clearReview(undefined);
    setWatchNote(null);
    setSheetOpen(false);
    setReviewing(null);
  }, [clearReview]);
  if (redesigned && moveId && !selectedMove && !selectedDesk && !saving.size) {
    const prior = lastGroup.current;
    const nextInDesk =
      prior && groupedDesk
        ? (() => {
            const match = groupedDesk.find((group) => group.key === prior.key);
            return match ? nextMemberInGroup(prior.ids, prior.activeId, match.rows) : undefined;
          })()
        : undefined;
    const nextInMoves =
      prior && !groupedDesk && groupedMoves
        ? (() => {
            const match = groupedMoves.find((group) => group.key === prior.key);
            return match ? nextMemberInGroup(prior.ids, prior.activeId, match.moves) : undefined;
          })()
        : undefined;
    const nextGroupMember = nextInDesk ?? nextInMoves;
    if (nextGroupMember) {
      setMoveId(nextGroupMember.id);
      const nextItem =
        "kind" in nextGroupMember && nextGroupMember.kind === "move"
          ? nextGroupMember.move.kind === "item"
            ? nextGroupMember.move.item
            : null
          : "kind" in nextGroupMember && nextGroupMember.kind === "item"
            ? nextGroupMember.item
            : null;
      setReviewing(nextItem);
    } else {
      setMoveId(null);
      if (sheetOpen && !chosenMove && !watchNote && !(showOutreach && pickedOutreach)) {
        closeSheet();
        if (active) focusRow("list");
      }
    }
  }
  useLayoutEffect(() => {
    if (sheetOpen || !sheetOpener.current) return;
    const opener = sheetOpener.current;
    sheetOpener.current = null;
    if (opener.isConnected) opener.focus();
  }, [sheetOpen]);
  const openCard = useCallback(
    (item: InboxItem, opener: HTMLElement | null, moveKey = cardKey(item)) => {
      if (redesigned) {
        setMoveId(moveKey);
        if (phone) {
          sheetOpener.current = opener;
          setSheetOpen(true);
        }
      } else if (opener) {
        const tile = opener.closest(".home-slice");
        const links = Array.from(tile?.querySelectorAll<HTMLElement>(`[data-inbox-row] ${cardTitle}`) ?? []);
        const index = links.findIndex(
          (link) => link.closest("[data-inbox-row]") === opener.closest("[data-inbox-row]"),
        );
        reviewFocus.current = { opener, tile, preceding: new Set(links.slice(0, Math.max(0, index))), scrollY };
      }
      setReviewing(item);
    },
    [phone, redesigned, setMoveId],
  );
  useLayoutEffect(() => {
    const item = placed.current;
    if (!home || !item || openingLocked || openedLink.current === route.key) return;
    const opener = root.current?.querySelector<HTMLElement>(`[data-current="true"] ${cardTitle}`);
    if (!opener && !redesigned) return;
    openedLink.current = route.key;
    const filing = visibleMoves.find(
      (move) =>
        move.kind === "item" &&
        cardKey(move.item) === cardKey(item) &&
        `suggestion:${move.filingObjective}` === item_id,
    );
    const linkedObjective = item_id?.split(":")[1];
    pickObjective(linkedObjective ? { card: filing?.id ?? cardKey(item), id: linkedObjective } : null);
    openCard(item, opener ?? root.current, filing?.id);
  }, [home, item_id, openCard, openingLocked, placed.current, redesigned, route.key, visibleMoves, pickObjective]);
  function objectivesFor(item: InboxItem) {
    const objectives = cardObjectives(item);
    const draft = draftReference(item);
    const anchor = item.item_id.startsWith("suggestion:") ? item.source_id : null;
    const delivery = draft && (draft.status !== "pending" || draft.delivery) ? draft.id : null;
    const move = chosenMove?.kind === "item" && cardKey(chosenMove.item) === cardKey(item) ? chosenMove : null;
    const choice =
      pickedObjective?.card === (move?.id ?? cardKey(item))
        ? pickedObjective.id
        : (move?.filingObjective ?? anchor ?? delivery);
    const selected = choice && choice === delivery ? undefined : selectObjective(objectives, choice, anchor);
    return { objectives, selected, delivery };
  }
  const inboxRow: InboxRowPorts = {
    home,
    redesigned,
    openingLocked,
    online,
    busy,
    editingReview: !!editingReview,
    snoozeOpener,
    openSnooze,
    submitDrop,
    setDropping,
    items,
    reviewing,
    itemId: item_id,
    today,
    pending: !!pending,
    hasActor: !!actor,
    readOnly,
    finishedElsewhere,
    savingReview: saving.has("review"),
    gesture,
    docLinkRequest,
    drafts,
    act,
    finish,
    changeStepItem,
    openCard,
    openEvidence: (item, opener) =>
      void recordPanel.current?.openBeside({ parent: { kind: "home_item", id: item.item_id } }, opener.id),
    undoAutomatic,
    checkingAutomaticUndo: (id) => automaticUndoKeys.current.has(id),
    review: {
      client: client.review,
      revision: reviewRevision,
      decisionCoverage,
      covering,
      sender: reviewSender,
      canDeclineFiling,
      objectivesFor,
      triage: {
        canSave: () => !inFlight.current.size && !pending,
        filingDismiss,
        filingReady: setCanDeclineFiling,
        sender: setReviewSender,
        filed: (label) => showNotice(`Email filed to ${label}.`),
        refresh: () => void query.refetch(),
        async openDraft(id, unsaved) {
          if (unsaved) recoverable.set(id, unsaved);
          const { item: current, heldId } = await refreshDraft(id);
          if (!mounted.current || selection !== noteSelection.current) return;
          const card = cardKey(current);
          setOpenedDraftId(heldId);
          pickObjective({ card, id });
          setMoveId(card);
          setReviewing(current);
        },
        readback: reconcileReview,
        display: setReviewDisplay,
      },
      directionFor,
      unsavedDraft: (id) => recoverable.get(id),
      select: (item, id) => pickObjective({ card: chosenMove?.id ?? cardKey(item), id }),
      position,
      close: () => {
        if (switchingBlocked) return;
        if (redesigned) closeSheet();
        else setReviewing(null);
      },
      clear: () => setReviewing(null),
      finished: moveOn,
      blockSwitching,
      busy: (value) => (value ? void beginSave("review") : endSave("review")),
      confirmed: async (current, receipt, snapshot, keepOpen) => {
        await updateAfterSave(snapshot, current ? [current] : []);
        if (!mounted.current) return;
        if (!current) {
          // A confirmed inbox read moves on in finished.
          if (!snapshot) setReviewing(null);
          return;
        }
        if (keepOpen) {
          setReviewing((open) => (open && cardKey(open) === cardKey(current) ? current : open));
        }
        if (receipt)
          confirmSave(savedMessage(SAVED.complete, [current]), { action: "reopen", items: [current], receipt });
      },
      askUpdated: (remove) => {
        if (remove) {
          setReviewing(null);
          if (redesigned) setMoveId(null);
        }
        void query.refetch();
      },
    },
  };
  const row = (item: InboxItem) => renderInboxRow(item, inboxRow);
  const refusedNoteDetails = Array.from(refusedNotes, ([key, { label, text }]) => (
    <details key={key} className="home-refused-note">
      <summary>Unsent note for {label}</summary>
      <p>{text}</p>
    </details>
  ));
  const noticeBanner =
    notice || noteAttempt || (phone && refusedNotes.size > 0) ? (
      <div className="inbox-notice" role={noticeAlert ? "alert" : "status"}>
        {notice && <p>{notice}</p>}
        {savedNote && (
          <button
            type="button"
            onClick={(event) => {
              const opener = event.currentTarget;
              void openMountedDoc(savedNote, {}, () => opener.isConnected, opener).then((opened) => {
                if (!opened && opener.isConnected) setNotice("Doc couldn’t open here. Try again.");
              });
            }}
          >
            Open in Ask Doc
          </button>
        )}
        {noteAttempt && (
          <button type="button" disabled={saving.size > 0 || !online} onClick={() => void saveNote(noteAttempt)}>
            Check outcome
          </button>
        )}
        {phone && refusedNoteDetails}
        {failures.map(
          (result) =>
            !result.ok && (
              <p key={result.item_id}>
                {items.find((item) => item.item_id === result.item_id)?.title || result.item_id} ·{" "}
                {inboxRefusal(result.error)}
              </p>
            ),
        )}
        {pending && (
          <>
            <button type="button" disabled={busy || !online} onClick={() => void run(pending)}>
              {pending.request.action === "cover"
                ? "Retry the rest"
                : pending.request.action === "drop" && pending.request.target.kind === "card"
                  ? "Check outcome"
                  : "Retry same request"}
            </button>
            <button
              type="button"
              disabled={busy || (redesigned ? switchingBlocked : !!reviewing)}
              onClick={() => {
                setPending(null);
                setFailures([]);
                showNotice("Request dismissed. Refresh to check canonical state before another action.");
                void query.refetch();
              }}
            >
              Dismiss and refresh
            </button>
          </>
        )}
        {!pending &&
          !savedNote &&
          !noteAttempt &&
          availableUndo.map((previous) => (
            <button
              type="button"
              key={previous.items[0]?.item_id}
              disabled={busy || (redesigned ? switchingBlocked : !!reviewing)}
              onClick={() => undoChange(previous)}
            >
              {availableUndo.length === 1 ? "Undo" : `Undo ${previous.items[0]?.title}`}
            </button>
          ))}
      </div>
    ) : null;

  function focusMoveTitle() {
    if (!focusDetails.current || phone) return;
    focusDetails.current = false;
    const heading = root.current?.querySelector<HTMLElement>(".home-focus-host .v2-pane-title");
    if (heading) {
      heading.tabIndex = -1;
      heading.focus();
    }
  }
  useLayoutEffect(focusMoveTitle);

  const chosenId = chosenDesk?.id ?? chosenMove?.id;
  const activeDeskGroup =
    groupedDesk && chosenId
      ? groupedDesk.find((group) => group.rows.length > 1 && group.rows.some((row) => row.id === chosenId))
      : undefined;
  const activeMoveGroup =
    !groupedDesk && groupedMoves && chosenId
      ? groupedMoves.find((group) => group.moves.length > 1 && group.moves.some((move) => move.id === chosenId))
      : undefined;
  if (activeDeskGroup && chosenId) {
    lastGroup.current = {
      key: activeDeskGroup.key,
      ids: activeDeskGroup.rows.map((row) => row.id),
      activeId: chosenId,
    };
  } else if (activeMoveGroup && chosenId) {
    lastGroup.current = {
      key: activeMoveGroup.key,
      ids: activeMoveGroup.moves.map((move) => move.id),
      activeId: chosenId,
    };
  } else if (!moveId || selectedMove || selectedDesk) {
    lastGroup.current = null;
  }
  const weeklyMoveId = visibleMoves.find((move) => move.kind === "weekly_review")?.id;

  useLayoutEffect(() => {
    if (!focusSurvivingReview.current || focusSurvivingReview.current !== chosenId) return;
    const review = root.current?.querySelector<HTMLElement>(".home-focus-host .home-embedded-review");
    if (!review) return;
    focusSurvivingReview.current = null;
    review.focus({ preventScroll: true });
  });

  useLayoutEffect(() => {
    if (!redesigned || !settled || !weeklyMoveId) return;
    const { weeklyReview, ...entry } = history.state ?? {};
    if (weeklyReview?.id !== weeklyMoveId || weeklyReview.actor !== actor) return;
    history.replaceState(entry, "");
    setMoveId(weeklyMoveId);
    setSheetOpen(matchMedia(TOUCH_LAYOUT).matches);
    root.current
      ?.querySelector<HTMLElement>(`[data-inbox-row="${CSS.escape(weeklyMoveId)}"] .home-move-row`)
      ?.focus({ preventScroll: true });
  }, [actor, redesigned, settled, weeklyMoveId, setMoveId]);

  function openPhoneSheet(opener: HTMLElement, fromSwitcher: boolean) {
    if (!phone) return;
    if (!fromSwitcher) sheetOpener.current = opener;
    setSheetOpen(true);
  }
  function selectMove(move: QueueMove, opener: HTMLElement, keyboard: boolean, fromSwitcher = false) {
    if (openingLocked) return;
    setStaleWork(null);
    if (move.id !== chosenId) edits.current = {};
    if (active) focus.setReview(undefined);
    setWatchNote(null);
    if (move.kind === "item" && move.filingObjective) pickObjective(null);
    focusDetails.current = keyboard && !phone;
    // Reselecting the open move can leave React with no state change to commit.
    if (move.id === chosenId) focusMoveTitle();
    outreach.pick(null);
    if (move.kind === "item" && !redesigned) {
      openCard(move.item, opener, move.id);
      return;
    }
    setMoveId(move.id);
    setReviewing(move.kind === "item" ? move.item : null);
    openPhoneSheet(opener, fromSwitcher);
  }
  function selectDeskRow(
    row: ReturnType<typeof rankedDeskRows>[number],
    opener: HTMLElement,
    keyboard: boolean,
    fromSwitcher = false,
  ) {
    if (row.kind === "move") {
      selectMove(row.move, opener, keyboard, fromSwitcher);
      return;
    }
    if (openingLocked) return;
    if (row.id !== chosenId) setStaleWork(null);
    setMoveId(row.id);
    setWatchNote(null);
    setReviewing(null);
    outreach.pick(null);
    focusDetails.current = keyboard && !phone;
    if (phone) {
      if (!fromSwitcher) sheetOpener.current = opener;
      setSheetOpen(true);
    } else if (row.id === chosenId) focusMoveTitle();
  }
  function switcherItemForMove(move: QueueMove): GroupSwitcherItem {
    const due = move.group === "Today" ? move.due?.replace(/^Today(?: · )?/, "") || null : move.due;
    return {
      id: move.id,
      title: move.title,
      category: move.category,
      due,
      tone: moveTone(move),
      overdue: move.group === "Overdue",
    };
  }
  function switcherItemForDeskRow(row: ReturnType<typeof rankedDeskRows>[number]): GroupSwitcherItem {
    if (row.kind === "move") return switcherItemForMove(row.move);
    const category =
      row.work?.kind === "weekly_update" && row.work.weekly_update
        ? weeklyAudienceLabel(row.work.weekly_update.audience, row.work.weekly_update.role)
        : "Doc work";
    return {
      id: row.id,
      title: fieldNotesLocation(row.work) ?? row.work?.title ?? row.rank.record.label,
      category,
      due: null,
      tone: "deal",
      overdue: false,
    };
  }
  const activeGroupSwitcher: ReactNode = activeDeskGroup ? (
    <MoveGroupSwitcher
      kind={activeDeskGroup.kind}
      label={activeDeskGroup.label}
      items={activeDeskGroup.rows.map(switcherItemForDeskRow)}
      activeId={chosenId}
      locked={openingLocked}
      onSelect={(id, opener, keyboard) => {
        const target = activeDeskGroup.rows.find((row) => row.id === id);
        if (target) selectDeskRow(target, opener, keyboard, true);
      }}
    />
  ) : activeMoveGroup ? (
    <MoveGroupSwitcher
      kind={activeMoveGroup.kind}
      label={activeMoveGroup.label}
      items={activeMoveGroup.moves.map(switcherItemForMove)}
      activeId={chosenId}
      locked={openingLocked}
      onSelect={(id, opener, keyboard) => {
        const target = activeMoveGroup.moves.find((move) => move.id === id);
        if (target) selectMove(target, opener, keyboard, true);
      }}
    />
  ) : null;
  function savingCard(value: boolean) {
    if (value) void beginSave("card");
    else endSave("card");
  }
  const quickDisabled = openingLocked || saving.size > 0 || outreach.busy || !online;
  const decisionSave = { disabled: quickDisabled, saving: savingCard, canSave: () => !inFlight.current.size };
  const moveRows: MoveRowPorts = {
    readOnly,
    quickDisabled,
    dropMeeting,
    decisionSave,
    rowNeighbours,
    refreshDecisions,
    focusRow,
    inboxRow,
    openingLocked,
    selectMove,
    selectDeskRow,
    paneShown,
    outreachPicked: Boolean(pickedOutreach),
    chosenId,
    moveId,
  };
  async function refreshDocWork() {
    const [ranked] = await Promise.all([desk.refetch(), strip.refetch(), query.refetch()]);
    return ranked.data;
  }

  function selectWeeklyFollowUp(stepId: string) {
    const id = `next_action:${stepId}`;
    const followUp = visibleMoves.find((move) => move.id === id);
    if (!followUp) return;
    const groupKey = moveGroupIdentity(followUp)?.key;
    const opener =
      root.current?.querySelector<HTMLButtonElement>(`[data-inbox-row="${CSS.escape(id)}"] .home-move-row`) ??
      (groupKey
        ? root.current?.querySelector<HTMLButtonElement>(`[data-move-group="${CSS.escape(groupKey)}"] .home-move-row`)
        : null) ??
      root.current?.querySelector<HTMLElement>(".home-queue") ??
      root.current;
    if (opener) selectMove(followUp, opener, true);
  }

  const moveFocus: MoveFocusPorts = {
    actor,
    writable,
    phone,
    readOnly,
    online,
    openingLocked,
    noticeBanner,
    docLinkRequest,
    activeGroupSwitcher,
    closeSheet,
    directionFor,
    docNotes,
    watchNote,
    noteAttempt,
    refusedNotes,
    inFlight,
    saving,
    outreach,
    noteSelection,
    saveNote,
    emailEdits,
    edits,
    renderRow: (item, options) => renderInboxRow(item, inboxRow, options),
    meetings: meetings.data,
    finishMeeting,
    savingCard,
    quickDisabled,
    linkedReview: client.linkedReview,
    drafts,
    refreshDocWork,
    decisionSave,
    refreshDecisions,
    focus,
    active,
    dealContext: dealContext.data,
    reviewing,
    moveId,
    objectivesFor,
    reviewDisplay,
    today,
    briefingMoves,
    meetingDay,
    selectWeeklyFollowUp,
  };

  const [sheetBand, setSheetBand] = useState<Element | null>(null);
  useLayoutEffect(() => {
    const band = active && phone ? workspace.current?.querySelector("dialog[open] .v2-pane-band") : null;
    const close = band?.querySelector('button[aria-label="Close"]');
    if (close) {
      close.textContent = "Back";
      close.setAttribute("aria-label", "Back");
    }
    setSheetBand(band ?? null);
  });
  const inboxError = query.isError && !query.data && (
    <div className="inbox-empty" role="alert">
      <h2>{home ? "Reminders and Inbox unavailable" : "Inbox unavailable"}</h2>
      <p>{errorMessage(query.error)}</p>
      {home ? (
        <button type="button" disabled={!online || query.isFetching} onClick={() => void query.refetch()}>
          Retry
        </button>
      ) : (
        <p>Refresh to try again.</p>
      )}
    </div>
  );
  const readStatus = home && ((query.isError && query.data) || !online) && (
    <p className="home-read-status" role="status">
      <span>{!online ? "Offline. Showing the last available update." : "Reminders and Inbox unavailable."}</span>
      {online && (
        <>
          {" "}
          <button type="button" disabled={query.isFetching} onClick={() => void query.refetch()}>
            Retry
          </button>
        </>
      )}
    </p>
  );
  const commandsSlot = !home && document.getElementById("inboxCommands");
  const freshnessSlot = !home && document.getElementById("inboxFreshness");
  return (
    <section
      aria-label="Inbox cards"
      className={redesigned ? "home-inbox home-v2" : home ? "home-inbox" : undefined}
      data-home-doc-notes={docNotes ? "" : undefined}
      data-home-visible-count={homeCount}
      ref={root}
      tabIndex={home ? -1 : undefined}
      onKeyDown={(event) => {
        if (redesigned && !openingLocked && moveShortcut(event)) return;
        if (
          !["ArrowDown", "ArrowUp"].includes(event.key) ||
          !(event.target instanceof HTMLElement) ||
          !event.target.matches(`[data-inbox-row] ${cardTitle}`)
        )
          return;
        const links = Array.from(
          root.current?.querySelectorAll<HTMLElement>(`[data-inbox-row] ${cardTitle}`) || [],
        ).filter(visibleRow);
        const index = links.indexOf(event.target);
        const next = links[index + (event.key === "ArrowDown" ? 1 : -1)];
        if (next) {
          event.preventDefault();
          next.focus();
        }
      }}
    >
      {redesigned && (
        <div className="home-surface">
          <HomeActions
            today={meetingDay}
            updatedAt={query.dataUpdatedAt}
            refreshing={query.isFetching}
            refresh={() => {
              if (inFlight.current.has("note")) return;
              void query.refetch();
              void meetings.refetch();
              if (ownDesk) {
                void desk.refetch();
                void strip.refetch();
              }
              void cache.refetchQueries({ queryKey: ["home-coming-up"], exact: true, type: "active" });
              void cache.refetchQueries({ queryKey: ["home-daily-outreach"], exact: true, type: "active" });
              void cache.refetchQueries({ queryKey: ["home-deals"], exact: true, type: "active" });
              void cache.refetchQueries({ queryKey: ["home-partner-activity"], exact: true, type: "active" });
            }}
          />
          <AskDocLaunch />
          {coverPartner && <CoverMenuItem partner={partner} disabled={openingLocked} cover={coverPartner} />}
        </div>
      )}
      {home && !redesigned && <h1 className="sr-only">Home</h1>}
      {commandsSlot &&
        createPortal(
          <>
            <h2>Needs your attention{query.data && <span> {placed.inbox.length}</span>}</h2>
            <button
              type="button"
              className="v2-btn v2-btn--secondary"
              disabled={query.isFetching || busy || !!pending || !online}
              onClick={() => {
                void query.refetch();
                if (query.data) void inboxRank.refetch();
              }}
            >
              Refresh inbox
            </button>
          </>,
          commandsSlot,
        )}
      {freshnessSlot &&
        query.dataUpdatedAt > 0 &&
        createPortal(
          <time dateTime={new Date(query.dataUpdatedAt).toISOString()}>
            Updated {formatClock(new Date(query.dataUpdatedAt))}
          </time>,
          freshnessSlot,
        )}
      {!home && (
        <div className="inbox-health" role="status">
          {!online
            ? "Offline · Inbox changes unavailable. Nothing will replay automatically."
            : query.isFetching && query.data
              ? "Updating inbox…"
              : query.isError && query.data
                ? "Update unavailable"
                : query.isStale && query.data
                  ? "Snapshot may be stale · Refresh before acting."
                  : null}
        </div>
      )}
      {(!redesigned || (phone && !sheetOpen)) && noticeBanner}
      {query.isPending ? (
        <p className={home ? "sr-only" : "inbox-empty"} role="status">
          Loading your inbox…
        </p>
      ) : query.isError && !query.data ? (
        (!redesigned || phone) && inboxError
      ) : (
        <>
          {item_id && !placed.current && <p role="status">This card is not in your current inbox snapshot.</p>}
          {query.data && "truncated" in query.data && query.data.truncated && (
            <p role="status">First 1,000 cards shown.</p>
          )}
          {!home && (
            <>
              <section className="inbox-section" aria-label="Inbox">
                {placed.inbox.length ? placed.inbox.map(row) : <p className="inbox-empty">You’re all caught up.</p>}
              </section>
              {older && older.length > 0 && (
                <details className="inbox-shelf">
                  <summary>
                    <span>Older suggestions</span>
                    <span>{older.length}</span>
                  </summary>
                  <div className="inbox-actions">
                    <p className="inbox-why">These suggestions have been open for at least 21 days.</p>
                    {!readOnly && (
                      <button
                        type="button"
                        className="v2-btn v2-btn--secondary"
                        disabled={!!saving.size || !online || !!pending}
                        onClick={() => void clearOlderSuggestions()}
                      >
                        Clear all
                      </button>
                    )}
                  </div>
                  {older.map(({ id, title }) => (
                    <article className="inbox-row" key={id}>
                      <div className="inbox-copy">
                        <h3>
                          <a href={`/inbox/card/suggestion%3A${id}?exact=1`}>{title}</a>
                        </h3>
                      </div>
                    </article>
                  ))}
                </details>
              )}
              {visibleShelves.map((shelf) => (
                <details className="inbox-shelf" key={shelf} open={placed.current?.section === shelf || undefined}>
                  <summary>
                    <span>{SHELF_LABELS[shelf]}</span>
                    <span>{placed[shelf].length}</span>
                  </summary>
                  {placed[shelf].length ? (
                    placed[shelf].map(row)
                  ) : (
                    <p className="inbox-shelf-empty">Nothing here right now.</p>
                  )}
                </details>
              ))}
            </>
          )}
        </>
      )}
      {redesigned && (
        <HomeWorkspaceView
          {...{ workspace, reopenEvidence, sheetOpener, cache, deskKey }}
          {...{ scheduleRows, scheduleDay, scheduleTomorrow, todayTours, meetings, comingUpDates }}
          {...{ desk, incomplete, queueKnown, rankedVisible, settled, ownDesk }}
          inboxFailed={query.isError}
          inquiryCount={query.data && "inquiry_count" in query.data ? query.data.inquiry_count : undefined}
          {...{ projection, urgent, sheetBand }}
          stripData={strip.data}
          {...{ docWorkNotice, setDocWorkNotice, refreshDocWork, decisionRead, workbench }}
          {...{ coveredWatchIds, refusedNoteDetails, rankLead, filter, filterCount }}
          clearLastGroup={() => {
            lastGroup.current = null;
          }}
          {...{ setFilter, setStaleWork, setMoveId, setWatchNote, setSheetOpen, setReviewing }}
          {...{ outreach, leadsOnly, showOutreach, groupedDesk, groupedMoves }}
          callList={leadsOnly ? callList : callListBeyondMoves(queueRows, callList)}
          renderVendorMove={(move) => renderMove(move, moveRows)}
          renderRankedRow={(row, group) => renderRankedRow(row, moveRows, group)}
          renderMoveGroup={(group) => renderMoveGroup(group, moveRows)}
          {...{ moveFocus, paneShown, chosenMove, chosenDesk, chosenWork, activeDeskGroup, inboxError, readStatus }}
        />
      )}
      {redesigned && (
        <HomeEvidencePanel
          hostRef={workspace}
          reopenRef={reopenEvidence}
          controller={recordPanel}
          partner={actor ?? null}
          readItem={readHomeEvidence}
        />
      )}
      {home && !redesigned && (
        <HomeGrid snapshot={query.data}>
          <div className="home-column">
            {query.isPending && <PlaceholderTile />}
            <CardTile
              title="Reminders"
              grouped
              rows={drawn.reminders}
              count={tiles.reminders.length}
              pinned={pinnedReminder}
              current={reviewing?.item_id || item_id}
              row={row}
            />
          </div>
          <div className="home-column">
            {query.isPending && <PlaceholderTile />}
            <CardTile
              title="Inbox"
              rows={drawn.inbox}
              count={tiles.inbox.length}
              pinned={pinnedTile === "inbox" ? reviewing : null}
              current={reviewing?.item_id || item_id}
              row={row}
            />
            <CardTile
              title="In motion and waiting"
              rows={drawn.waiting}
              count={tiles.waiting.length}
              pinned={pinnedTile === "waiting" ? reviewing : null}
              current={reviewing?.item_id || item_id}
              row={row}
            />
          </div>
        </HomeGrid>
      )}
      {(!redesigned || phone) && readStatus}
      {dropping && (
        <DropReason
          title={dropping.item.title}
          draft={drafts.dropReason(dropping.item.item_id)}
          category={dropCategoryForItem(dropping.item)}
          cancel={() => {
            flushSync(() => setDropping(null));
            dropping.opener.focus();
          }}
          confirm={(reason) => {
            const item = dropping.item;
            setDropping(null);
            if (item.covers) saveCovers(item, { change: "drop", reason });
            else void run({ request: dropCommand(item, reason), before: [item] });
          }}
        />
      )}
      {snooze && (
        <SnoozeMenu
          count={snooze.items.length}
          error={snooze.error}
          cancel={cancelSnooze}
          choose={(day) => {
            const until = snoozeUntil(day);
            if (Date.parse(until) <= Date.now()) {
              setSnooze({ ...snooze, error: "That day's 8:00 AM has passed. Choose a later day." });
              return;
            }
            const rows = snooze.items;
            setSnooze(null);
            const [only] = rows;
            if (rows.length === 1 && only?.covers) saveCovers(only, { change: "snooze", until });
            else act("snooze", rows, until);
          }}
        />
      )}
      {!home && (
        <footer className="inbox-footer">
          Use ↑ ↓ to move between cards. On your phone, swipe right to wake a snoozed card, left to snooze.
        </footer>
      )}
    </section>
  );
}
function Home(props: InboxProps) {
  const { search } = useLocation();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const query = new URLSearchParams(search);
  const covering = query.get("cover") === "other";
  const engineHome = document.documentElement.hasAttribute("data-home-today-from-engine");
  function switchHome(cover: boolean) {
    const next = new URLSearchParams(search);
    next.delete("card");
    if (cover) {
      void cache.invalidateQueries({ queryKey, refetchType: "none" });
      next.set("cover", "other");
    } else next.delete("cover");
    void navigate({ search: next.toString() }, { replace: !cover });
  }
  useLayoutEffect(() => {
    if (covering || props.readOnly) {
      clearVendorSession();
      cache.removeQueries({ queryKey: ["home-marketing"] });
    }
  }, [covering, props.readOnly, cache]);
  if (covering && engineHome) {
    const itemId = query.get("card");
    return <CoveredHome key={itemId} search={search} itemId={itemId} returnHome={() => switchHome(false)} />;
  }
  return <Inbox key={props.actor} {...props} coverPartner={engineHome ? () => switchHome(true) : undefined} />;
}

function InboxCard({ client, docLinkRequest, drafts }: InboxProps) {
  const { item_id } = useParams();
  const exact = new URLSearchParams(useLocation().search).get("exact") === "1";
  if (item_id?.startsWith("suggestion:") || item_id?.startsWith("reply_draft:"))
    return (
      <LinkedReview
        key={item_id}
        itemId={item_id}
        exact={exact}
        client={client.linkedReview}
        docLinkRequest={docLinkRequest}
        drafts={drafts}
      />
    );
  return <Inbox client={client} docLinkRequest={docLinkRequest} drafts={drafts} />;
}

export function mountInbox(
  host: HTMLElement,
  client: InboxClient,
  docLinkRequest?: DocLinkRequest,
  drafts = createDraftEdits(),
  actor?: InboxProps["actor"],
  readOnly = false,
) {
  const query = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60_000,
        gcTime: 0,
        // eslint-disable-next-line no-restricted-syntax -- Single refresh lifecycle owns automatic reads; Query retries and built-in focus/reconnect reads are disabled.
        retry: false,
        refetchOnWindowFocus: false,
        // eslint-disable-next-line no-restricted-syntax -- Single refresh lifecycle owns automatic reads; Query retries and built-in focus/reconnect reads are disabled.
        refetchOnReconnect: false,
        networkMode: "always",
      },
      // eslint-disable-next-line no-restricted-syntax -- Single refresh lifecycle owns automatic reads; Query retries and built-in focus/reconnect reads are disabled.
      mutations: { retry: false, networkMode: "always" },
    },
  });
  const root = createBoundedRoot(host, "home");
  let retired = false;
  addEventListener(
    "doctorcre-session-invalidated",
    () => {
      retired = true;
      query.clear();
      root.unmount();
    },
    { once: true },
  );
  void homeSnapshotStore(readOnly).then((snapshotStore) => {
    if (retired) return;
    const props = { client, docLinkRequest, drafts, actor, readOnly, snapshotStore };
    const inbox: ReactNode = <Inbox {...props} />;
    root.render(
      <QueryClientProvider client={query}>
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<Home {...props} />} />
            <Route path="/inbox" element={inbox} />
            <Route path="/inbox.html" element={inbox} />
            <Route path="/inbox/card/:item_id" element={<InboxCard {...props} />} />
          </Routes>
        </BrowserRouter>
      </QueryClientProvider>,
    );
  });
}

// Boot has already loaded and verified the session, so this resolves before the first render needs it.
async function homeSnapshotStore(readOnly: boolean): Promise<TextDraft | undefined> {
  if (readOnly) return undefined;
  try {
    const { privateSession } = await import(new URL("./ui-private-session.generated.js", import.meta.url).href);
    return privateSession()?.deviceTextDraft("home-snapshot");
  } catch (error) {
    reportAppFailure("Could not open the saved Home.", error);
  }
}
