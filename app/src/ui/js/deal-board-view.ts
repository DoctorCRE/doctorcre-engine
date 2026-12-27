import type * as CommandCenter from "../deal-command-center.tsx";
import { disclosureChevron } from "../deal-path.ts";
import type * as DealPlanModule from "../deal-plan.tsx";
import type { DealTimeline } from "../deal-plan-model.ts";
import type {
  DealFilter,
  DealListColumn,
  DealListGroup,
  DealsBoardControlsState,
  DealViewMode,
  mountDealsBoardControls,
} from "../deals-board-controls.tsx";
import { dom } from "../dom.ts";
import { boardPlaceholder } from "../page-placeholders.ts";
import type { pane as recordPane } from "../primitives/index.ts";
import { preserveBoardFocus } from "./board-focus.ts";
import type { BoardStatus } from "./board-sync.ts";
import { ACTOR_LABEL } from "./client.ts";
import {
  type BoardCardDeal,
  boardPill,
  type createDealBoardCards,
  type DealGroup,
  isListColumn,
} from "./deal-board-cards.ts";
import { boardReadFailed, boardStatusMessage, filteredBoardDeals, visibleBoardDeals } from "./deals-board-status.ts";
import { dealsNeedingAttention, PHASE_TRIGGERS, urgencyOrder } from "./local-deals-model.ts";
import { OWNER_FILTERS } from "./owner-filters.ts";
import { columnByValue, columnLabel, dealName, groupByColumn } from "./pipeline-model.ts";
import { formatCalendarDate } from "./visual-system.ts";

export type BoardViewDeal = BoardCardDeal & {
  timeline?: DealTimeline["timeline"] | null | undefined;
};

type GroupedDeals<Deal extends BoardViewDeal> = ReturnType<typeof groupByColumn<Deal>>;
type Attributes = Parameters<ReturnType<typeof dom>["el"]>[1];
type AskOptions = Parameters<Parameters<ReturnType<typeof CommandCenter.mountDealPaneAsk>["update"]>[2]>[1];

type DealBoardViewState<Deal extends BoardViewDeal> = {
  selfActor: string | null;
  deals: Map<string, Deal>;
  timelineAvailable: boolean;
  timelineLoaded: boolean;
  filter: string;
  personalScope: boolean;
  attention: boolean;
  filters: Set<DealFilter>;
  view: DealViewMode;
  paneOn: boolean;
  selected: string | null;
  pickedForDoc: string | null;
  parkedOpen: boolean;
  closedOpen: boolean;
  boardFolds: Set<string>;
  lifted: string | null;
  target: string | null;
  list: {
    groupBy: DealListGroup;
    folds: Set<string>;
    columns: Set<DealListColumn>;
    parkedOpen: boolean;
  };
  panelDeal: string | null;
  panelDetail: unknown;
  nextDealSaves: boolean;
  boardRead: boolean;
  openDealCount: number | null | undefined;
  unplaced: number;
  paintDeferred?: boolean;
};

type DealBoardViewPorts<Deal extends BoardViewDeal> = {
  document: Document;
  window: Pick<typeof globalThis, "HTMLElement">;
  getStorage: () => Pick<Storage, "getItem" | "setItem">;
  state: DealBoardViewState<Deal>;
  initialLinkedColumn?: string | null;
  isCompactBoard: () => boolean;
  escapeSelector: (value: string) => string;
  pageScroller: () => { scrollTop: number };
  businessDay: () => string;
  ownerScope: () => string | null;
  requireBoardSync: () => { status: () => BoardStatus };
  boardSyncStatus: () => BoardStatus | undefined;
  dealBoardCards: Pick<
    ReturnType<typeof createDealBoardCards<Deal>>,
    "cardHtml" | "closedCardHtml" | "dealListHtml" | "listNextStep"
  >;
  visibleClosedDeals: () => Deal[] | null;
  closedLaneCount: () => number;
  ensureProspectsLane: () => HTMLElement;
  renderProspectsColumn: (pending: DealGroup<Deal> | undefined, list: boolean) => void;
  showProspects: () => void;
  renderClosedDeals: () => void;
  renderPendingWrites: () => void;
  say: (text: string) => void;
  announce: (text: string) => void;
  setDocFilters: (filters: Record<string, unknown>) => void;
  publishDocRead: (method: string, payload: unknown, args?: unknown[]) => unknown;
  selectDocRecord: (kind: string | null, id: string | null) => void;
  mountDealsBoardControls: typeof mountDealsBoardControls;
  recordPane: typeof recordPane;
  isDealPaneLoaded: () => boolean;
  loadDealPane: () => Promise<void>;
  mountDealPlan: typeof DealPlanModule.mountDealPlan;
  dealRequest: typeof fetch;
  loadBoard: () => Promise<unknown>;
  isDealAskLoaded: () => boolean;
  loadDealAsk: () => Promise<void>;
  mountDealPaneAsk: typeof CommandCenter.mountDealPaneAsk;
  askDocAboutDeal: (question: string, options: AskOptions, deal: Deal) => void;
  openWorkspace: (id: string, opener?: HTMLElement | null) => Promise<unknown>;
  openMoveMenu: (dealId: string, anchor: HTMLElement | null | undefined) => void;
  openQuickAddForm: (action: { kind: "note"; deal: string }) => unknown;
  changeView: (view: DealViewMode) => void;
  writeDealFilters: () => void;
  ensureArchiveCohort: (cohort: "closed" | "lost") => Promise<void>;
  saveDealListPreferences: () => void;
  reportDealFailure: (action: string, error: unknown) => void;
  reportDealStorageFailure: (action: string, error: unknown) => void;
};

const boardFilters: ReadonlySet<string> = new Set<DealFilter>(["no-next-step", "date", "reply"]);
export const isBoardFilter = (value: string): value is DealFilter => boardFilters.has(value);
const listGrouping: ReadonlySet<unknown> = new Set<DealListGroup>(["phase", "owner", "market", "client"]);
export const isListGroup = (value: unknown): value is DealListGroup => listGrouping.has(value);

const actorName = (slug: string | null | undefined) => (slug && ACTOR_LABEL[slug]) || slug || "Unassigned";
const dealTitle = (deal: Pick<BoardViewDeal, "name">) => dealName(deal.name);
const paneKey = (actor: string | null) => `dealroom-pane:${actor}`;

// A press, open quick menu or drag holds the paint until it ends.
export function boardHeld(board: HTMLElement) {
  return (
    board.dataset.pressed === "true" ||
    board.dataset.quickMenuOpen === "true" ||
    Boolean(board.querySelector('[data-dragging="true"]'))
  );
}

export function createDealBoardView<Deal extends BoardViewDeal>(ports: DealBoardViewPorts<Deal>) {
  const { document, window, state, dealBoardCards } = ports;
  // The deals page declares the element type for each ID used here.
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const { el, svg, fragment } = dom(document);
  const dealById = (id: string | null | undefined) => (id ? state.deals.get(id) : undefined);

  let boardTimeline: ReturnType<typeof DealPlanModule.mountDealPlan> | undefined;
  let boardControls: ReturnType<typeof mountDealsBoardControls> | undefined;
  let paneAsk: ReturnType<typeof CommandCenter.mountDealPaneAsk> | null | undefined;
  // On a phone the phases are one grouped list; this strip jumps between them and marks the phase last jumped to, or the first.
  let jumpedPhase: string | null = null;
  /** The phase Home linked to, focused once on the first painted board. */
  let linkedColumn = ports.initialLinkedColumn ?? null;

  function laneHtml({
    slug,
    label,
    cards,
    attributes = null,
    collapsible = true,
  }: {
    slug: string;
    label: string;
    cards: HTMLElement[];
    attributes?: Attributes;
    collapsible?: boolean;
  }) {
    const collapsed = collapsible && state.boardFolds.has(slug);
    return el(
      "section",
      {
        class: "kanban-column v2-lane",
        "data-column": slug,
        "data-collapsed": collapsed,
        "data-empty": cards.length ? null : "",
        "data-drop": state.lifted && state.target === slug ? "true" : null,
        "aria-label": `${label}, ${cards.length} ${cards.length === 1 ? "card" : "cards"}`,
        ...attributes,
      },
      el(
        "h3",
        { class: "v2-lane-heading", title: PHASE_TRIGGERS[slug] },
        collapsible
          ? el(
              "button",
              {
                type: "button",
                "data-collapse-stage": slug,
                "aria-expanded": !collapsed,
                "aria-label": `${collapsed ? "Expand" : "Collapse"} ${label}`,
              },
              el("span", null, label),
              " ",
              el("span", { class: "v2-count" }, cards.length),
              disclosureChevron(document),
            )
          : [el("span", null, label), " ", el("span", { class: "v2-count" }, cards.length)],
      ),
      collapsed ? "" : cards,
    );
  }

  function renderBoardMessage(status = ports.boardSyncStatus()) {
    ports.say(boardStatusMessage(state, status));
  }

  // Until the first snapshot lands the board shows its shape; a failed or offline first read leaves it empty.
  function renderBoardPlaceholder() {
    const board = $("kanban");
    if (state.boardRead || ["closed", "lost"].includes(state.view)) return;
    const status = ports.requireBoardSync().status();
    const reading = status.online && !boardReadFailed(status.board_health);
    board.setAttribute("aria-busy", String(reading));
    board.replaceChildren(fragment(reading ? boardPlaceholder(document, state.view) : ""));
  }

  function renderTimelineLoading(status = ports.requireBoardSync().status()) {
    const host = $("boardTimeline");
    const failed = !status.online || boardReadFailed(status.board_health);
    const reading = status.board_read_in_flight || !failed;
    const message = reading ? "Loading timeline…" : "Timeline unavailable. Refresh to try again.";
    host.setAttribute("aria-busy", String(reading));
    if (host.textContent === message) return;
    boardTimeline?.dispose();
    boardTimeline = undefined;
    host.replaceChildren(el("p", { class: "muted", role: "status" }, message));
  }

  function renderBoardTimeline(rows: Deal[]) {
    renderPane();
    if (!ports.isDealPaneLoaded()) {
      renderTimelineLoading();
      void ports.loadDealPane().then(
        () => {
          if (state.view === "timeline") renderBoard();
        },
        (error) => {
          ports.reportDealFailure("load the timeline", error);
          const host = $("boardTimeline");
          host.removeAttribute("aria-busy");
          host.textContent = "Timeline unavailable. Reload to try again.";
        },
      );
      return;
    }
    $("boardTimeline").removeAttribute("aria-busy");
    boardTimeline ??= ports.mountDealPlan($("boardTimeline"));
    const deals = rows.flatMap((deal): DealTimeline[] => {
      // Pipeline column slugs are the timeline's phase keys.
      const phase = columnByValue(deal.phase)?.slug as DealTimeline["phase"] | undefined;
      // A board row with a timeline carries the timeline's deal fields.
      return phase && deal.timeline ? [{ ...deal, phase } as DealTimeline] : [];
    });
    boardTimeline.update({
      mode: "board",
      deals,
      toolsHost: $("boardTimelineTools"),
      today: ports.businessDay(),
      viewer: state.selfActor,
      request: ports.dealRequest,
      reload: ports.loadBoard,
      canSave: state.nextDealSaves,
    });
  }

  function paintDealList(lane: HTMLElement, grouped: GroupedDeals<Deal>, closed: Deal[] | null) {
    const listRows = dealBoardCards.dealListHtml(grouped, closed);
    lane.before(listRows);
    if (state.list.groupBy === "phase") listRows.firstElementChild?.after(lane);
    else listRows.append(lane);
  }

  function paintDealLanes(lane: HTMLElement, grouped: GroupedDeals<Deal>, closed: Deal[] | null) {
    const [pending, ...stages] = grouped.columns;
    const extra = [
      state.closedOpen && closed?.length
        ? laneHtml({
            slug: "closed",
            label: "Closed",
            collapsible: false,
            cards: closed.map((deal) => dealBoardCards.closedCardHtml(deal, "tile")),
          })
        : "",
      state.parkedOpen && grouped.parked.length
        ? laneHtml({
            slug: "parked",
            label: "Parked",
            collapsible: false,
            cards: grouped.parked.map(dealBoardCards.cardHtml),
          })
        : "",
    ];
    lane.before(phaseJumpHtml(pending ? [pending, ...stages] : stages));
    lane.after(fragment([stages.map(stageColumnHtml), extra]));
  }

  function publishBoardRead(rows: Deal[]) {
    ports.setDocFilters({
      owner: ports.ownerScope(),
      filter: [...(state.attention ? ["flagged"] : []), ...state.filters].join(",") || "all",
    });
    if (state.panelDeal) {
      if (state.panelDetail) ports.publishDocRead("getDeal", state.panelDetail, [state.panelDeal]);
      ports.selectDocRecord("deal", state.panelDeal);
    }
    ports.publishDocRead("getBoard", { deals: rows });
  }

  function renderUnplacedNote() {
    const note = $("boardNote");
    if (!note) return;
    note.hidden = state.unplaced === 0;
    note.textContent = state.unplaced ? `${state.unplaced} deals need a phase` : "";
  }

  // Repainting replaces the columns, so the page, board, phase strip and column scroll positions are put back after.
  function keepBoardScroll(board: HTMLElement) {
    const scroller = ports.pageScroller();
    const pageTop = scroller.scrollTop;
    const boardTop = board.scrollTop;
    const boardLeft = board.scrollLeft;
    const phaseJumpLeft = board.querySelector(".deals-phase-jump")?.scrollLeft ?? 0;
    const columnTops = new Map(
      [...board.querySelectorAll<HTMLElement>(".kanban-column")].map((column) => [
        column.id || column.dataset.column,
        column.scrollTop,
      ]),
    );
    return () => {
      for (const column of board.querySelectorAll<HTMLElement>(".kanban-column"))
        column.scrollTop = columnTops.get(column.id || column.dataset.column) ?? 0;
      board.scrollTop = boardTop;
      board.scrollLeft = boardLeft;
      const phaseJump = board.querySelector(".deals-phase-jump");
      if (phaseJump) phaseJump.scrollLeft = phaseJumpLeft;
      scroller.scrollTop = pageTop;
    };
  }

  function renderBoard({ revealFocusedStage = false } = {}) {
    const board = $("kanban");
    if (!board) return;
    const timeline = state.view === "timeline";
    const list = state.view === "list";
    const archive = ["closed", "lost"].includes(state.view);
    $("boardTimeline").hidden = !timeline;
    $("boardTimelineTools").hidden = !timeline || !state.timelineLoaded;
    board.hidden = timeline || archive;
    $("boardSummary").hidden = archive;
    $("closedDealsView").hidden = !archive;
    syncBoardControls();
    if (archive) {
      renderPane();
      ports.renderClosedDeals();
      return;
    }
    if (timeline && !state.timelineLoaded) {
      renderPane();
      renderTimelineLoading();
      return;
    }
    if (!state.boardRead) {
      renderBoardPlaceholder();
      return;
    }
    board.removeAttribute("aria-busy");
    state.paintDeferred = boardHeld(board);
    if (state.paintDeferred) return;
    const rows = visibleBoardDeals(state);
    publishBoardRead(rows);
    renderBoardMessage();
    if (timeline) {
      renderBoardTimeline(rows);
      return;
    }
    const grouped = groupByColumn(rows);
    const closed = ports.visibleClosedDeals();
    state.unplaced = grouped.unplaced.length;
    if (!list) keepSelection([...grouped.columns, ...(state.parkedOpen ? [{ deals: grouped.parked }] : [])]);
    const active = document.activeElement;
    const focusedStage =
      active instanceof window.HTMLElement && board.contains(active) ? active.dataset.collapseStage : null;
    const lane = ports.ensureProspectsLane();
    const [pending] = grouped.columns;
    const restoreScroll = keepBoardScroll(board);
    preserveBoardFocus({
      board,
      // Board cards and their controls are HTML elements, which focus as FocusDocument expects.
      document: document as Parameters<typeof preserveBoardFocus>[0]["document"],
      announce: ports.announce,
      paint() {
        if (lane.parentElement !== board) board.prepend(lane);
        for (const child of [...board.children]) if (child !== lane) child.remove();
        if (list) paintDealList(lane, grouped, closed);
        else paintDealLanes(lane, grouped, closed);
        ports.renderProspectsColumn(pending, list);
      },
    });
    renderUnplacedNote();
    ports.showProspects();
    renderPane();
    const stage = focusedStage ?? linkedColumn;
    linkedColumn = null;
    restoreScroll();
    if (stage)
      board
        .querySelector<HTMLElement>(`[data-collapse-stage="${ports.escapeSelector(stage)}"]`)
        ?.focus({ preventScroll: Boolean(focusedStage) && !revealFocusedStage });
    ports.renderPendingWrites();
  }

  function stageColumnHtml(column: DealGroup<Deal>) {
    return laneHtml({
      slug: column.slug,
      label: column.label,
      cards: urgencyOrder(column.deals, ports.businessDay()).map(dealBoardCards.cardHtml),
    });
  }

  function phaseJumpHtml(columns: DealGroup<Deal>[]) {
    const shown = columns.filter((column) => column.deals.length || column.slug === "pending");
    const current = shown.some((column) => column.slug === jumpedPhase) ? jumpedPhase : shown[0]?.slug;
    return el(
      "nav",
      { class: "deals-phase-jump", "aria-label": "Jump to phase" },
      columns.map((column) =>
        el(
          "button",
          {
            type: "button",
            class: "v2-tab",
            "data-jump-phase": column.slug,
            hidden: shown.includes(column) ? null : "",
            "aria-current": column.slug === current ? "location" : null,
          },
          el(
            "span",
            { class: "deals-jump-pill" },
            el("span", null, column.slug === "pending" ? "Prospects" : column.label),
            el("span", { class: "v2-count" }, column.deals.length),
          ),
        ),
      ),
      el(
        "span",
        { class: "deals-phase-jump-more", "aria-hidden": "true" },
        svg(
          "svg",
          { class: "v2-icon", viewBox: "0 0 16 16", width: 14, height: 14, "aria-hidden": "true" },
          svg("path", {
            d: "M6 3.5L10.5 8L6 12.5",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": 1.5,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          }),
        ),
      ),
    );
  }

  function jumpToPhase(board: HTMLElement, jump: HTMLElement) {
    jumpedPhase = jump.dataset.jumpPhase ?? null;
    for (const chip of jump.parentElement?.querySelectorAll("[data-jump-phase]") ?? []) {
      if (chip === jump) chip.setAttribute("aria-current", "location");
      else chip.removeAttribute("aria-current");
    }
    jump.scrollIntoView({ block: "nearest", inline: "nearest" });
    board
      .querySelector(`.kanban-column[data-column="${ports.escapeSelector(String(jumpedPhase))}"]`)
      ?.scrollIntoView({ block: "start" });
  }

  function boardControlsState(): DealsBoardControlsState {
    if (!OWNER_FILTERS.some((entry) => entry.value === state.filter)) state.filter = "all";
    const board = state.view === "board" && state.boardRead;
    return {
      owners: OWNER_FILTERS,
      owner: state.filter,
      view: state.view,
      // A timeline link still names its view, so the switcher always shows the view on screen.
      timelineEnabled:
        state.view === "timeline" || state.timelineAvailable || [...state.deals.values()].some((deal) => deal.timeline),
      attention: state.attention,
      attentionCount: state.boardRead ? dealsNeedingAttention(filteredBoardDeals(state)).length : 0,
      filters: [...state.filters],
      lanes: board
        ? {
            parked: { count: groupByColumn(visibleBoardDeals(state)).parked.length, shown: state.parkedOpen },
            closed: { count: ports.closedLaneCount(), shown: state.closedOpen },
          }
        : null,
      listOptionsVisible: state.view === "list" && state.boardRead,
      groupBy: state.list.groupBy,
      columns: [...state.list.columns],
    };
  }

  function syncBoardControls() {
    boardControls?.update(boardControlsState());
  }

  function mountBoardControls() {
    const host = $("dealsBoardControls");
    if (!host) return;
    boardControls = ports.mountDealsBoardControls(host, boardControlsState(), {
      onOwnerChange: (owner) => {
        state.personalScope = false;
        state.filter = owner;
        ports.writeDealFilters();
      },
      onViewChange: ports.changeView,
      onAttentionToggle: (on) => {
        state.attention = on;
        ports.writeDealFilters();
      },
      onFilterChange: (filter, on) => {
        if (!isBoardFilter(filter)) return;
        if (on) state.filters.add(filter);
        else state.filters.delete(filter);
        ports.writeDealFilters();
      },
      onClearFilters: () => {
        state.filters.clear();
        ports.writeDealFilters();
      },
      onLaneToggle: (lane, shown) => {
        if (lane === "parked") state.parkedOpen = shown;
        else {
          state.closedOpen = shown;
          if (shown) void ports.ensureArchiveCohort("closed");
        }
        renderBoard();
      },
      onGroupByChange: (groupBy) => {
        if (!isListGroup(groupBy)) return;
        state.list.groupBy = groupBy;
        ports.saveDealListPreferences();
        renderBoard();
      },
      onColumnChange: (column, checked) => {
        if (!isListColumn(column)) return;
        if (checked) state.list.columns.add(column);
        else state.list.columns.delete(column);
        ports.saveDealListPreferences();
        renderBoard();
      },
    });
  }

  function readPanePreference(actor: string | null) {
    try {
      return Boolean(actor) && ports.getStorage().getItem(paneKey(actor)) === "on";
    } catch (error) {
      ports.reportDealStorageFailure("read pane preference", error);
      return false;
    }
  }

  function setPane(on: boolean) {
    state.paneOn = on;
    if (state.selfActor) {
      try {
        ports.getStorage().setItem(paneKey(state.selfActor), on ? "on" : "off");
      } catch (error) {
        ports.reportDealStorageFailure("save pane preference", error);
      }
    }
    $("paneToggle").setAttribute("aria-pressed", String(on));
    renderBoard();
  }

  function selectCard(id: string | null) {
    state.selected = id;
    state.pickedForDoc = id;
    for (const card of $("kanban").querySelectorAll<HTMLElement>(".kanban-card.v2-card")) {
      const on = card.dataset.id === id;
      card.classList.toggle("is-selected", on);
      if (on) card.setAttribute("aria-current", "true");
      else card.removeAttribute("aria-current");
    }
    renderPane();
  }

  // With the pane on, the selection survives repaints and falls to the board's first card when its deal leaves the view.
  function keepSelection(columns: { deals: Deal[] }[]) {
    if (!state.paneOn) return;
    const shown = columns.flatMap((column) => urgencyOrder(column.deals, ports.businessDay()));
    if (!shown.some((deal) => deal.id === state.selected)) state.selected = shown[0]?.id ?? null;
  }

  function dealRecord(deal: Deal): Parameters<typeof recordPane>[0]["record"] {
    const pill = boardPill(deal);
    const step = dealBoardCards.listNextStep(deal);
    const critical = deal.next_critical_date;
    const parked = deal.operating_state === "parked";
    return {
      eyebrow: [parked ? "Parked" : columnLabel(deal.phase), pill?.label].filter(Boolean).join(" · "),
      title: dealTitle(deal),
      facts: [
        { label: "Owner", value: actorName(deal.owner) },
        { label: "Market", value: deal.market || "Not recorded" },
        {
          label: "Next step",
          value: step.text ? [step.text, formatCalendarDate(step.day)].filter(Boolean).join(" · ") : "No next step",
        },
        {
          label: "Critical date",
          value: critical?.due_on
            ? [critical.label, formatCalendarDate(critical.due_on)].filter(Boolean).join(" · ")
            : "None",
        },
        { label: "Last contact", value: formatCalendarDate(deal.last_touch) || "Not recorded" },
      ],
      openHref: `/deals?deal=${encodeURIComponent(deal.id)}`,
      renderDetails(body: HTMLElement) {
        const prompt = parked
          ? "What would make this deal worth reopening?"
          : step.day && step.day < ports.businessDay()
            ? "What is blocking the overdue step?"
            : "What should I do next on this deal?";
        const mountAsk = () => {
          paneAsk ??= ports.mountDealPaneAsk();
          paneAsk.update(`${state.selfActor}:${deal.id}`, prompt, (question, options) => {
            if (!state.panelDeal && state.selected === deal.id) ports.askDocAboutDeal(question, options, deal);
          });
          body.append(paneAsk.host);
        };
        if (ports.isDealAskLoaded()) mountAsk();
        else
          void ports.loadDealAsk().then(
            () => {
              if (body.isConnected) mountAsk();
            },
            (error) => ports.reportDealFailure("load the deal pane", error),
          );
      },
      actions: {
        secondary: [
          {
            label: "Open deal",
            run: () => {
              void ports.openWorkspace(
                deal.id,
                $("kanban").querySelector<HTMLElement>(`.kanban-card[data-id="${ports.escapeSelector(deal.id)}"]`),
              );
            },
          },
          {
            label: "Move phase",
            disabled: parked,
            run: () =>
              ports.openMoveMenu(
                deal.id,
                [...$("dealPane").querySelectorAll<HTMLElement>(".v2-pane-actions button")].find(
                  (control) => control.textContent === "Move phase",
                ),
              ),
          },
          {
            label: "Add note",
            run: () => {
              ports.openQuickAddForm({ kind: "note", deal: deal.id });
            },
          },
        ],
      },
    };
  }

  function renderPane() {
    const host = $("dealPane");
    const deal = dealById(state.selected);
    const shown = state.paneOn && !ports.isCompactBoard() && state.view === "board" && state.boardRead;
    host.hidden = !shown;
    if (!shown || !deal) {
      paneAsk?.dispose();
      paneAsk = null;
    }
    // The board highlights a default card. Only a deliberate pick changes the shell's Doc context.
    if (!shown || !deal || state.pickedForDoc !== deal.id) state.pickedForDoc = null;
    if (!state.panelDeal) ports.selectDocRecord("deal", state.pickedForDoc);
    if (!shown) {
      host.replaceChildren();
      return;
    }
    if (!deal) {
      host.replaceChildren(el("p", { class: "deals-pane-empty" }, "No deals match this view."));
      return;
    }
    const active = document.activeElement;
    const editing = paneAsk?.host.contains(active);
    host.replaceChildren(ports.recordPane({ record: dealRecord(deal), docTab: false, onClose: () => setPane(false) }));
    if (editing && active instanceof window.HTMLElement && active.isConnected) active.focus({ preventScroll: true });
  }

  function disposePaneAsk() {
    paneAsk?.dispose();
    paneAsk = null;
  }

  return {
    laneHtml,
    renderBoardMessage,
    renderBoardPlaceholder,
    renderTimelineLoading,
    renderBoardTimeline,
    paintDealList,
    paintDealLanes,
    publishBoardRead,
    renderUnplacedNote,
    keepBoardScroll,
    renderBoard,
    stageColumnHtml,
    phaseJumpHtml,
    jumpToPhase,
    boardControlsState,
    syncBoardControls,
    mountBoardControls,
    readPanePreference,
    setPane,
    selectCard,
    keepSelection,
    dealRecord,
    renderPane,
    disposePaneAsk,
  };
}
