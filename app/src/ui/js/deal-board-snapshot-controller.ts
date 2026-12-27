import { disclosureChevron } from "../deal-path.ts";
import type { DealFilter, DealListColumn, DealListGroup, DealViewMode } from "../deals-board-controls.tsx";
import type { BoardSnapshot as SavedBoard } from "../deals-snapshot.ts";
import { type Child, dom } from "../dom.ts";
import type { BoardSnapshot, BoardStatus, createBoardSync } from "./board-sync.ts";
import { businessDay } from "./business-date.ts";
import { type DealGroup, isListColumn } from "./deal-board-cards.ts";
import { type BoardViewDeal, isListGroup } from "./deal-board-view.ts";
import { keepsDetailRead } from "./deal-workspace-panel.ts";
import { type CellBase, cellKey } from "./field-write-reconciliation.ts";
import { urgencyOrder } from "./local-deals-model.ts";
import { OPEN_COLUMNS } from "./pipeline-model.ts";

export type ArchiveCohort = "closed" | "lost";
type ClosedCounts = { all?: number; by_owner?: Record<string, number> } | null;
type ListPreferences = {
  groupBy: DealListGroup;
  folds: Set<string>;
  columns: Set<DealListColumn>;
  parkedOpen: boolean;
};
type SnapshotDeal = BoardViewDeal & { field_base?: Record<string, CellBase> | undefined };
type SnapshotDetail = { next_deal_saves?: boolean };
type BoardSnapshotClient<Deal> = {
  selfActor?: string | null;
  getBoard(args: { workspace: string; include?: ArchiveCohort; defer_timeline?: boolean }): Promise<BoardRead<Deal>>;
};

export type BoardRead<Deal> = Omit<BoardSnapshot, "deals"> & {
  actor?: string | null;
  next_deal_saves?: boolean;
  board_from_engine?: boolean;
  engine_prospects?: boolean;
  timeline_available?: boolean;
  open_deals?: { count?: number };
  closed_counts?: ClosedCounts;
  deals?: Deal[];
  closed_deals?: Deal[];
  lost_deals?: Deal[];
};

export type BoardSnapshotState<Deal, Detail> = {
  client: BoardSnapshotClient<Deal> | null;
  selfActor: string | null;
  /** Rows by id, replaced wholesale by every applied snapshot. */
  deals: Map<string, Deal>;
  timelineAvailable: boolean;
  timelineLoaded: boolean;
  boardSync: Pick<ReturnType<typeof createBoardSync>, "status" | "refreshBoard"> | null;
  filter: string;
  personalScope: boolean;
  attention: boolean;
  filters: Set<DealFilter>;
  view: DealViewMode;
  /** The reading pane beside the board: off by default, remembered per partner. */
  paneOn: boolean;
  pickedForDoc: string | null;
  closedDeals: Deal[] | null;
  lostDeals: Deal[] | null;
  closedCounts: ClosedCounts;
  closedOpen: boolean;
  boardFolds: Set<string>;
  list: ListPreferences;
  lifted: string | null;
  target: string | null;
  panelDeal: string | null;
  panelDetail: Detail | null;
  nextDealSaves: boolean;
  boardFromEngine: boolean;
  boardRead: boolean;
  openDealCount: number | null | undefined;
  prospectCount: number | null;
};

type ArchiveSlot = {
  inFlight: Promise<void> | null;
  generation: number;
  loadedGeneration: number;
  failed: boolean;
  actor: string | null;
};

type ProspectLane = {
  show(owner: string, attention: boolean, actor: string | null, canSave: boolean, variant: "row" | "tile"): void;
  refresh(): void;
  dispose(): void;
};
type MountProspects = (host: HTMLElement, count: (value: number | null) => void) => ProspectLane;

type DealBoardSnapshotPorts<Deal extends SnapshotDeal, Detail extends SnapshotDetail> = {
  document: Document;
  window: Pick<Window, "localStorage" | "location">;
  state: BoardSnapshotState<Deal, Detail>;
  incomingScope: URLSearchParams;
  requireClient: () => BoardSnapshotClient<Deal>;
  requireBoardSync: () => NonNullable<BoardSnapshotState<Deal, Detail>["boardSync"]>;
  readPanePreference: (actor: string | null) => boolean;
  bindDraftActor: (actor: string | null) => void;
  automaticPhase: { clear(): void };
  resetActorPanels: (board: BoardRead<Deal>) => void;
  observeBoard: (deals: Deal[]) => void;
  noteCellBase: (cell: string, seen: CellBase | null | undefined) => void;
  syncBoardControls: () => void;
  renderBoard: () => void;
  renderHistoryStatus: (status?: BoardStatus) => void;
  renderBoardMessage: () => void;
  renderBoardPlaceholder: () => void;
  say: (text: string) => void;
  syncUpdateForm: () => void;
  mountDealSharedNote: (detail: Detail) => void;
  renderPlan: (detail: Detail) => void;
  workspaceHtml: (detail: Detail) => Child;
  updateCommandCenter: (detail: Detail) => void;
  revealCurrentPhase: () => void;
  refreshPanel: (options?: { changed?: boolean }) => void;
  writeHistory: (url: URL) => void;
  dealBoardCards: { cardHtml: (deal: Deal) => Node; rowHtml: (deal: Deal) => Node };
  loadProspects: (ready: (mount: MountProspects) => void, failed: (error: unknown) => void) => void;
  reportDealFailure: (operation: string, error: unknown) => void;
  reportDealStorageFailure: (operation: string, error: unknown) => void;
};

// Device layout preferences survive sign-out, like dealroom-theme.
const boardFoldKey = (actor: string, phase: string) => `dealroom-board-fold:${actor}:${phase}`;

export function createDealBoardSnapshotController<Deal extends SnapshotDeal, Detail extends SnapshotDetail>({
  document,
  window,
  state,
  incomingScope,
  requireClient,
  requireBoardSync,
  readPanePreference,
  bindDraftActor,
  automaticPhase,
  resetActorPanels,
  observeBoard,
  noteCellBase,
  syncBoardControls,
  renderBoard,
  renderHistoryStatus,
  renderBoardMessage,
  renderBoardPlaceholder,
  say,
  syncUpdateForm,
  mountDealSharedNote,
  renderPlan,
  workspaceHtml,
  updateCommandCenter,
  revealCurrentPhase,
  refreshPanel,
  writeHistory,
  dealBoardCards,
  loadProspects,
  reportDealFailure,
  reportDealStorageFailure,
}: DealBoardSnapshotPorts<Deal, Detail>) {
  // The Deals page and the prospects lane declare the element type for each id.
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const { el, fragment } = dom(document);
  const dealById = (id: string | null) => (id ? state.deals.get(id) : undefined);
  function requiredChild(root: ParentNode, selector: string) {
    const child = root.querySelector<HTMLElement>(selector);
    if (!child) throw new TypeError(`Missing ${selector}`);
    return child;
  }
  let prospects: ProspectLane | undefined;
  let boardFromSnapshot = false;
  const archiveCohorts: Record<ArchiveCohort, ArchiveSlot> = Object.assign(Object.create(null), {
    closed: { inFlight: null, generation: 0, loadedGeneration: -1, failed: false, actor: null },
    lost: { inFlight: null, generation: 0, loadedGeneration: -1, failed: false, actor: null },
  });

  function archiveCohortSlot(cohort: string) {
    if (cohort === "closed") return archiveCohorts.closed;
    if (cohort === "lost") return archiveCohorts.lost;
    return null;
  }

  function ensureArchiveCohort(cohort: ArchiveCohort, { force = false } = {}) {
    const slot = archiveCohortSlot(cohort);
    const client = state.client;
    if (!slot || !client) return Promise.resolve();
    const current = cohort === "lost" ? state.lostDeals : state.closedDeals;
    if (!force && current !== null && slot.loadedGeneration === slot.generation && slot.actor === state.selfActor) {
      return Promise.resolve();
    }
    if (!force && slot.inFlight) return slot.inFlight;
    const requestGen = slot.generation;
    const requestActor = state.selfActor;
    slot.failed = false;
    if (state.view === cohort) renderHistoryStatus(state.boardSync?.status());
    const read = Promise.resolve()
      .then(() => client.getBoard({ workspace: "team", include: cohort }))
      .then((board) => {
        if (slot.inFlight !== read) return;
        if (requestActor && state.selfActor && state.selfActor !== requestActor) return;
        const rows = cohort === "lost" ? board?.lost_deals : board?.closed_deals;
        if (!Array.isArray(rows)) {
          slot.failed = true;
        } else {
          if (cohort === "lost") state.lostDeals = rows;
          else state.closedDeals = rows;
          slot.loadedGeneration = requestGen;
          slot.actor = board.actor || state.selfActor;
          slot.failed = false;
        }
        syncBoardControls();
        renderBoard();
      })
      .catch(() => {
        if (slot.inFlight !== read) return;
        slot.failed = true;
        if (state.view === cohort) renderHistoryStatus(state.boardSync?.status());
      })
      .finally(() => {
        if (slot.inFlight === read) slot.inFlight = null;
      });
    slot.inFlight = read;
    return read;
  }

  function readBoardFolds(actor: string | null) {
    if (actor) {
      try {
        return new Set(
          OPEN_COLUMNS.map(({ slug }) => slug).filter(
            (slug) => window.localStorage.getItem(boardFoldKey(actor, slug)) === "true",
          ),
        );
      } catch (error) {
        reportDealStorageFailure("read board layout", error);
      }
    }
    return new Set<string>();
  }

  const listPreferencesKey = (actor: string) => `dealroom-list-preferences:${actor}`;

  function readDealListPreferences(actor: string | null): ListPreferences {
    let saved: Partial<Record<keyof ListPreferences, unknown>> | null | undefined;
    try {
      if (actor) saved = JSON.parse(String(window.localStorage.getItem(listPreferencesKey(actor))));
    } catch (error) {
      if (!(error instanceof SyntaxError)) reportDealStorageFailure("read list layout", error);
    }
    return {
      groupBy: isListGroup(saved?.groupBy) ? saved.groupBy : "phase",
      parkedOpen: saved?.parkedOpen === true,
      folds: new Set(Array.isArray(saved?.folds) ? saved.folds.filter((value) => typeof value === "string") : []),
      columns: new Set(Array.isArray(saved?.columns) ? saved.columns.filter(isListColumn) : []),
    };
  }

  function saveDealListPreferences() {
    if (!state.selfActor) return;
    const { groupBy, folds, columns, parkedOpen } = state.list;
    try {
      window.localStorage.setItem(
        listPreferencesKey(state.selfActor),
        JSON.stringify({ groupBy, folds: [...folds], columns: [...columns], parkedOpen }),
      );
    } catch (error) {
      reportDealStorageFailure("save list layout", error);
    }
  }

  function saveBoardFold(slug: string, folded: boolean) {
    if (!state.selfActor) return;
    try {
      const key = boardFoldKey(state.selfActor, slug);
      if (folded) window.localStorage.setItem(key, "true");
      else window.localStorage.removeItem(key);
    } catch (error) {
      reportDealStorageFailure("save board layout", error);
    }
  }

  function writeDealFilters() {
    const url = new URL(window.location.href);
    const filters = [...(state.attention ? ["flagged"] : []), ...state.filters].join(",");
    for (const [key, value] of [
      ["owner", state.personalScope ? "me" : state.filter],
      ["filter", filters || "all"],
    ] as const) {
      if (value === "all") url.searchParams.delete(key);
      else url.searchParams.set(key, value);
    }
    if (url.searchParams.get("view") === "attention") url.searchParams.delete("view");
    writeHistory(url);
    syncBoardControls();
    renderBoard();
  }

  function applyBoardSnapshot(
    read: BoardSnapshot | SavedBoard,
    { ticket }: { ticket: { reason: string } },
    deferTimeline = false,
  ) {
    // Board sync and the saved board keep rows loose; both hold the engine's board read.
    const board = read as BoardRead<Deal>;
    const previousPanelRow = dealById(state.panelDeal);
    const previousActor = state.selfActor;
    const firstRead = !state.boardRead;
    const wasSnapshot = boardFromSnapshot;
    boardFromSnapshot = ticket.reason === "snapshot";
    state.boardRead = true;
    const { saveSwitchChanged } = applyBoardFlags(board);
    state.openDealCount = openDealCount(board);
    $<HTMLAnchorElement>("mondayReviewLink").hidden = board.engine_prospects !== true;
    syncProspects(board.engine_prospects === true, { refresh: !(wasSnapshot && ticket.reason === "load-board") });
    const actorChanged = previousActor && previousActor !== state.selfActor;
    if (firstRead || previousActor !== state.selfActor) readActorPreferences();
    bindDraftActor(state.selfActor);
    if (actorChanged || saveSwitchChanged) automaticPhase.clear();
    if (actorChanged) resetForActor(board);
    if (state.personalScope && (state.selfActor === "joe" || state.selfActor === "dell"))
      state.filter = state.selfActor;
    applyArchiveCohorts(board, ticket.reason);
    const deals = board.deals ?? [];
    const hasTimeline = deals.some((deal) => Boolean(deal.timeline));
    state.timelineAvailable = board.timeline_available === true || hasTimeline;
    state.timelineLoaded = !deferTimeline && (ticket.reason !== "snapshot" || hasTimeline);
    state.deals = new Map(deals.map((deal) => [deal.id, deal]));
    // A saved board is only shown; phase moves and write bases come from the fresh read that replaces it.
    if (ticket.reason !== "snapshot") observeBoardBases();
    syncBoardControls();
    renderBoard();
    if (ticket.reason !== "snapshot") loadMissingArchives(board);
    if (actorChanged && state.panelDeal) {
      void refreshPanel();
      return;
    }
    syncOpenPanel({ previousActor, previousPanelRow, wasSnapshot, saveSwitchChanged, reason: ticket.reason });
  }
  function applyBoardFlags(board: BoardRead<Deal>) {
    const saveSwitchChanged = Boolean(state.nextDealSaves) !== (board.next_deal_saves === true);
    state.selfActor = board.actor || requireClient().selfActor || state.selfActor;
    state.nextDealSaves = board.next_deal_saves === true;
    state.boardFromEngine = board.board_from_engine === true;
    return { saveSwitchChanged };
  }
  // The open deal rereads when its board row or save switch changed under it.
  function syncOpenPanel({
    previousActor,
    previousPanelRow,
    wasSnapshot,
    saveSwitchChanged,
    reason,
  }: {
    previousActor: string | null;
    previousPanelRow: Deal | undefined;
    wasSnapshot: boolean;
    saveSwitchChanged: boolean;
    reason: string;
  }) {
    syncUpdateForm();
    if (!previousActor && state.panelDetail) {
      mountDealSharedNote(state.panelDetail);
      renderPlan(state.panelDetail);
    }
    if (!previousPanelRow && state.panelDetail && dealById(state.panelDeal)) replaceBoardSections(state.panelDetail);
    if (!state.panelDeal || $("recordPanel")?.hidden) return;
    const rowChanged =
      !wasSnapshot &&
      reason !== "live-notice" &&
      previousPanelRow &&
      JSON.stringify(previousPanelRow) !== JSON.stringify(dealById(state.panelDeal));
    const panelSaveSwitchChanged =
      saveSwitchChanged &&
      Boolean(state.panelDetail) &&
      (state.panelDetail?.next_deal_saves === true) !== state.nextDealSaves;
    if (panelSaveSwitchChanged || rowChanged) {
      void refreshPanel({ changed: true });
    }
  }
  // Legacy boards do not return a metric; an unavailable metric must not be recomputed.
  function openDealCount(board: BoardRead<Deal>) {
    if (board.open_deals === undefined) return undefined;
    const count = board.open_deals.count;
    return count !== undefined && Number.isSafeInteger(count) && count >= 0 ? count : null;
  }
  function readActorPreferences() {
    state.boardFolds = readBoardFolds(state.selfActor);
    state.list = readDealListPreferences(state.selfActor);
    state.paneOn = readPanePreference(state.selfActor);
    $("paneToggle").setAttribute("aria-pressed", String(state.paneOn));
    if (incomingScope.has("prospect")) {
      state.boardFolds.delete("pending");
      state.list.folds.delete("pending");
    }
  }
  function resetForActor(board: BoardRead<Deal>) {
    state.pickedForDoc = null;
    resetActorPanels(board);
    state.closedDeals = null;
    state.lostDeals = null;
    state.closedCounts = null;
    archiveCohorts.closed.generation++;
    archiveCohorts.closed.loadedGeneration = -1;
    archiveCohorts.closed.failed = false;
    archiveCohorts.closed.inFlight = null;
    archiveCohorts.lost.generation++;
    archiveCohorts.lost.loadedGeneration = -1;
    archiveCohorts.lost.failed = false;
    archiveCohorts.lost.inFlight = null;
  }
  function applyArchiveCohorts(board: BoardRead<Deal>, reason: string) {
    if (Array.isArray(board.lost_deals)) {
      state.lostDeals = board.lost_deals;
      archiveCohorts.lost.loadedGeneration = archiveCohorts.lost.generation;
      archiveCohorts.lost.actor = state.selfActor;
      archiveCohorts.lost.failed = false;
    } else if (reason !== "snapshot") {
      archiveCohorts.lost.generation++;
    }
    if (Array.isArray(board.closed_deals)) {
      state.closedDeals = board.closed_deals;
      state.closedCounts = null;
      archiveCohorts.closed.loadedGeneration = archiveCohorts.closed.generation;
      archiveCohorts.closed.actor = state.selfActor;
      archiveCohorts.closed.failed = false;
    } else {
      state.closedCounts = board.closed_counts ?? null;
      if (reason !== "snapshot") archiveCohorts.closed.generation++;
    }
  }
  function observeBoardBases() {
    observeBoard([...state.deals.values()]);
    for (const deal of state.deals.values()) {
      for (const [field, seen] of Object.entries(deal.field_base || {})) {
        noteCellBase(cellKey(deal.id, field), seen);
      }
    }
  }
  function loadMissingArchives(board: BoardRead<Deal>) {
    if ((state.view === "closed" || state.closedOpen) && !Array.isArray(board.closed_deals)) {
      void ensureArchiveCohort("closed", { force: true });
    }
    if (state.view === "lost" && !Array.isArray(board.lost_deals)) {
      void ensureArchiveCohort("lost", { force: true });
    }
  }
  function replaceBoardSections(detail: Detail) {
    const template = document.createElement("div");
    template.replaceChildren(fragment(workspaceHtml(detail)));
    for (const section of ["path", "board-controls", "prospect", "parked", "parking"]) {
      const selector = `[data-detail-read="${section}"]`;
      const current = $("panelBody").querySelector<HTMLElement>(selector);
      const fresh = template.querySelector<HTMLElement>(selector);
      if (current && fresh && !keepsDetailRead(current, fresh)) current.replaceWith(fresh);
      if (section === "path") revealCurrentPhase();
    }
    updateCommandCenter(detail);
  }

  function ensureProspectsLane() {
    const existing = $("prospectsLane");
    if (existing) return existing;
    const lane = el(
      "section",
      { id: "prospectsLane", "data-column": "pending", "aria-label": "Prospects" },
      el(
        "h3",
        { class: "v2-lane-heading" },
        el(
          "button",
          { type: "button", "data-collapse-stage": "pending", "aria-controls": "prospectsCards" },
          el("span", null, "Prospects"),
          " ",
          el("span", { class: "v2-count" }),
          disclosureChevron(document),
        ),
      ),
      el("div", { id: "prospectsCards", class: "closed-cards" }, el("div", { id: "prospectDealCards" })),
    );
    $("kanban").prepend(lane);
    return lane;
  }

  function updateProspectsCount() {
    const count =
      $("prospectDealCards").childElementCount +
      ($("prospectRecords")?.hidden === false ? (state.prospectCount ?? 0) : 0);
    const toggle = requiredChild($("prospectsLane"), "[data-collapse-stage]");
    requiredChild(toggle, ".v2-count").textContent = String(count);
    toggle.setAttribute("aria-label", `Prospects · ${count}`);
  }

  function renderProspectsColumn(pending: DealGroup<Deal> | undefined, list: boolean) {
    const lane = $("prospectsLane");
    const deals: Deal[] =
      list && state.list.groupBy !== "phase" ? [] : urgencyOrder(pending?.deals ?? [], businessDay());
    const collapsed = (list ? state.list.folds : state.boardFolds).has("pending");
    lane.hidden = list && (!prospects || state.filters.has("no-next-step")) && !deals.length;
    lane.className = list ? "deal-list-phase" : "kanban-column prospects-column v2-lane";
    lane.dataset.collapsed = String(collapsed);
    if (state.lifted && state.target === "pending") lane.dataset.drop = "true";
    else delete lane.dataset.drop;
    requiredChild(lane, "[data-collapse-stage]").setAttribute("aria-expanded", String(!collapsed));
    $("prospectsCards").inert = collapsed;
    $("prospectDealCards").replaceChildren(...deals.map(list ? dealBoardCards.rowHtml : dealBoardCards.cardHtml));
    updateProspectsCount();
  }

  function showProspects() {
    const host = $("prospectRecords");
    if (host) host.hidden = !prospects || state.filters.has("no-next-step");
    prospects?.show(
      state.filter,
      state.attention,
      state.selfActor,
      state.nextDealSaves,
      state.view === "list" ? "row" : "tile",
    );
    if (host) updateProspectsCount();
  }

  function syncProspects(enabled: boolean, { refresh = true } = {}) {
    if (!enabled) {
      prospects?.dispose();
      $("prospectRecords")?.remove();
      prospects = undefined;
      state.prospectCount = null;
      return;
    }
    if ($("prospectRecords")) {
      if (refresh) prospects?.refresh();
      return;
    }
    ensureProspectsLane();
    const host = el("div", { id: "prospectRecords", hidden: "" });
    $("prospectsCards").append(host);
    loadProspects(
      (mountProspects) => {
        if (!host.isConnected) return;
        prospects = mountProspects(host, (count) => {
          if (!host.isConnected) return;
          state.prospectCount = count;
          updateProspectsCount();
          renderBoardMessage();
        });
        renderBoard();
      },
      (error) => reportDealFailure("load prospects", error),
    );
  }

  async function loadBoard({ force = false } = {}) {
    if (state.view === "timeline") renderBoard();
    else renderBoardPlaceholder();
    const outcome = await requireBoardSync().refreshBoard({ reason: "load-board", force });
    if (outcome.reason === "superseded") return;
    if (!outcome.applied && requireBoardSync().status().snapshots === 0) {
      renderBoardPlaceholder();
      say("The board could not be read. Nothing here has been inferred, and no record is shown.");
      return;
    }
  }

  return {
    applyBoardSnapshot,
    archiveCohortSlot,
    ensureArchiveCohort,
    ensureProspectsLane,
    loadBoard,
    renderProspectsColumn,
    saveBoardFold,
    saveDealListPreferences,
    showProspects,
    writeDealFilters,
  };
}
