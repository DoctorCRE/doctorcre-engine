import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import type {
  DealFilter,
  DealListColumn,
  DealsBoardControlsHandlers,
  DealsBoardControlsState,
} from "../src/ui/deals-board-controls.tsx";
import { type BoardStatus, HEALTH, SYNC_STATES } from "../src/ui/js/board-sync.ts";
import { createDealBoardCards } from "../src/ui/js/deal-board-cards.ts";
import {
  type BoardViewDeal,
  boardHeld,
  createDealBoardView,
  isBoardFilter,
  isListGroup,
} from "../src/ui/js/deal-board-view.ts";
import type { RecordDetail } from "../src/ui/primitives/index.ts";
import { required } from "./test-values.ts";

type Ports = Parameters<typeof createDealBoardView<BoardViewDeal>>[0];
type State = Ports["state"];

const TODAY = "2026-06-15";
const sampleTimeline: NonNullable<BoardViewDeal["timeline"]> = {
  rows: [],
  arrows: [],
  expected_signing_on: null,
  stale: null,
  phase_spans: [],
  at_risk_count: 0,
  dates: [],
};

function makeDeal(overrides: Partial<BoardViewDeal> = {}): BoardViewDeal {
  return {
    id: "deal-1",
    name: "Example Practice — Northside",
    phase: "Research",
    owner: "joe",
    operating_state: "active",
    ...overrides,
  };
}

function makeStatus(overrides: Partial<BoardStatus> = {}): BoardStatus {
  return {
    state: SYNC_STATES.READY,
    online: true,
    generation: 1,
    snapshots: 1,
    board_health: HEALTH.OK,
    board_error: null,
    board_error_code: null,
    board_read_in_flight: false,
    last_read_at: Date.parse("2026-06-15T12:00:00Z"),
    last_error: null,
    refresh_pending: false,
    held_fields: 0,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fixture(
  t: TestContext,
  options: {
    state?: Partial<State>;
    status?: Partial<BoardStatus>;
    compact?: boolean;
    linkedColumn?: string | null;
    closedDeals?: BoardViewDeal[] | null;
    closedCount?: number;
    dealPaneLoaded?: boolean;
    dealAskLoaded?: boolean;
    storage?: Pick<Storage, "getItem" | "setItem">;
    getStorage?: () => Pick<Storage, "getItem" | "setItem">;
    ports?: Partial<Ports>;
  } = {},
) {
  const jsdom = new JSDOM(
    `<!doctype html>
    <html>
      <body>
        <div id="dealsBoardControls"></div>
        <button id="paneToggle" type="button" aria-pressed="false">Pane</button>
        <div id="boardSummary"></div>
        <p id="boardNote" hidden></p>
        <div id="boardTimelineTools" hidden></div>
        <div id="boardTimeline" hidden></div>
        <div id="kanban"></div>
        <div id="closedDealsView" hidden></div>
        <aside id="dealPane" hidden></aside>
      </body>
    </html>`,
    { url: "https://app.example.test/deals" },
  );
  t.after(() => jsdom.window.close());
  const { window } = jsdom;
  const { document } = window;

  const store = new Map<string, string>();
  const storage: Pick<Storage, "getItem" | "setItem"> = options.storage ?? {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
  };

  let compact = options.compact ?? false;
  let dealPaneLoaded = options.dealPaneLoaded ?? false;
  let dealAskLoaded = options.dealAskLoaded ?? false;
  let status: BoardStatus = makeStatus(options.status);
  let closedDeals: BoardViewDeal[] | null = options.closedDeals ?? null;
  let closedCount = options.closedCount ?? 0;

  const scroller = { scrollTop: 0 };
  const calls: [string, ...unknown[]][] = [];
  let controlsHandlers: DealsBoardControlsHandlers | null = null;
  const controlsUpdates: DealsBoardControlsState[] = [];
  const timelineUpdates: Parameters<ReturnType<Ports["mountDealPlan"]>["update"]>[0][] = [];
  let timelineDisposals = 0;
  let paneAskDisposals = 0;
  let paneAskHost: HTMLElement | null = null;
  let paneAskInput: HTMLInputElement | null = null;
  const paneAskUpdates: [string, string, Parameters<ReturnType<Ports["mountDealPaneAsk"]>["update"]>[2]][] = [];

  const state: State = {
    selfActor: "joe",
    deals: new Map(),
    timelineAvailable: false,
    timelineLoaded: false,
    filter: "all",
    personalScope: false,
    attention: false,
    filters: new Set<DealFilter>(),
    view: "board",
    paneOn: false,
    selected: null,
    pickedForDoc: null,
    parkedOpen: false,
    closedOpen: false,
    boardFolds: new Set<string>(),
    lifted: null,
    target: null,
    list: {
      groupBy: "phase",
      folds: new Set<string>(),
      columns: new Set<DealListColumn>(),
      parkedOpen: false,
    },
    panelDeal: null,
    panelDetail: null,
    nextDealSaves: true,
    boardRead: true,
    openDealCount: undefined,
    unplaced: 0,
    ...options.state,
  };

  const dealBoardCards = createDealBoardCards<BoardViewDeal>({
    document,
    state: {
      boardFromEngine: true,
      nextDealSaves: state.nextDealSaves,
      get attention() {
        return state.attention;
      },
      get paneOn() {
        return state.paneOn;
      },
      get selected() {
        return state.selected;
      },
      get lifted() {
        return state.lifted;
      },
      fieldWrites: {},
      get closedOpen() {
        return state.closedOpen;
      },
      list: state.list,
    },
    closedLaneCount: () => closedCount,
    businessDay: () => TODAY,
    todayIso: () => TODAY,
  });

  const prospectsLane = document.createElement("section");
  prospectsLane.className = "kanban-column v2-lane";
  prospectsLane.dataset.column = "pending";
  prospectsLane.id = "prospectsColumn";

  const focusCalls: { element: HTMLElement; options: unknown }[] = [];
  const origFocus = window.HTMLElement.prototype.focus;
  window.HTMLElement.prototype.focus = function focus(opts?: FocusOptions) {
    focusCalls.push({ element: this, options: opts });
    origFocus.call(this, opts);
  };
  window.Element.prototype.scrollIntoView = function scrollIntoView(arg?: unknown) {
    calls.push(["scrollIntoView", this.getAttribute("data-jump-phase") ?? this.getAttribute("data-column"), arg]);
  };

  const ports: Ports = {
    document,
    window,
    getStorage: options.getStorage ?? (() => storage),
    state,
    initialLinkedColumn: options.linkedColumn ?? null,
    isCompactBoard: () => compact,
    escapeSelector: (value) => value.replace(/["\\]/g, "\\$&"),
    pageScroller: () => scroller,
    businessDay: () => TODAY,
    ownerScope: () => (state.personalScope ? state.selfActor : state.filter),
    requireBoardSync: () => ({ status: () => status }),
    boardSyncStatus: () => status,
    dealBoardCards,
    visibleClosedDeals: () => closedDeals,
    closedLaneCount: () => closedCount,
    ensureProspectsLane: () => prospectsLane,
    renderProspectsColumn: (pending, list) => calls.push(["renderProspectsColumn", pending?.slug ?? null, list]),
    showProspects: () => calls.push(["showProspects"]),
    renderClosedDeals: () => calls.push(["renderClosedDeals"]),
    renderPendingWrites: () => calls.push(["renderPendingWrites"]),
    say: (text) => calls.push(["say", text]),
    announce: (text) => calls.push(["announce", text]),
    setDocFilters: (filters) => calls.push(["setDocFilters", filters]),
    publishDocRead: (method, payload, args) => calls.push(["publishDocRead", method, payload, args]),
    selectDocRecord: (kind, id) => calls.push(["selectDocRecord", kind, id]),
    mountDealsBoardControls: (_host, initial, handlers) => {
      controlsUpdates.push(initial);
      controlsHandlers = handlers;
      return {
        update(next) {
          controlsUpdates.push(next);
        },
        unmount() {
          calls.push(["controls.unmount"]);
        },
      };
    },
    recordPane: ({ record, docTab, onClose }) => {
      calls.push(["recordPane", record.title, docTab]);
      const aside = document.createElement("aside");
      aside.className = "v2-pane";
      const header = document.createElement("header");
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.setAttribute("aria-label", "Close");
      closeBtn.addEventListener("click", onClose);
      header.append(closeBtn);
      const body = document.createElement("div");
      body.className = "v2-pane-body";
      record.renderDetails?.(body);
      const actions = document.createElement("footer");
      actions.className = "v2-pane-actions";
      for (const action of record.actions?.secondary ?? []) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = action.label;
        btn.disabled = Boolean(action.disabled);
        btn.addEventListener("click", () => void action.run());
        actions.append(btn);
      }
      aside.append(header, body, actions);
      return aside;
    },
    isDealPaneLoaded: () => dealPaneLoaded,
    loadDealPane: async () => {
      calls.push(["loadDealPane"]);
      dealPaneLoaded = true;
    },
    mountDealPlan: (host) => {
      calls.push(["mountDealPlan", host.id]);
      return {
        update(inputs) {
          timelineUpdates.push(inputs);
        },
        dispose() {
          timelineDisposals += 1;
        },
      };
    },
    dealRequest: async () => new Response("{}"),
    loadBoard: async () => {
      calls.push(["loadBoard"]);
    },
    isDealAskLoaded: () => dealAskLoaded,
    loadDealAsk: async () => {
      calls.push(["loadDealAsk"]);
      dealAskLoaded = true;
    },
    mountDealPaneAsk: () => {
      calls.push(["mountDealPaneAsk"]);
      const host = document.createElement("div");
      host.className = "pane-ask-host";
      const input = document.createElement("input");
      host.append(input);
      paneAskHost = host;
      paneAskInput = input;
      return {
        host,
        update(key, prompt, onAsk) {
          paneAskUpdates.push([key, prompt, onAsk]);
        },
        dispose() {
          paneAskDisposals += 1;
        },
      };
    },
    askDocAboutDeal: (question, opts, deal) => calls.push(["askDocAboutDeal", question, opts, deal.id]),
    openWorkspace: async (id, opener) => {
      calls.push(["openWorkspace", id, opener?.getAttribute("data-id") ?? null]);
    },
    openMoveMenu: (dealId, anchor) => calls.push(["openMoveMenu", dealId, anchor?.textContent ?? null]),
    openQuickAddForm: (action) => calls.push(["openQuickAddForm", action]),
    changeView: (view) => calls.push(["changeView", view]),
    writeDealFilters: () => calls.push(["writeDealFilters"]),
    ensureArchiveCohort: async (cohort) => {
      calls.push(["ensureArchiveCohort", cohort]);
    },
    saveDealListPreferences: () => calls.push(["saveDealListPreferences"]),
    reportDealFailure: (action, error) => calls.push(["reportDealFailure", action, error]),
    reportDealStorageFailure: (action, error) => calls.push(["reportDealStorageFailure", action, error]),
    ...options.ports,
  };

  const view = createDealBoardView<BoardViewDeal>(ports);
  return {
    document,
    window,
    state,
    store,
    scroller,
    prospectsLane,
    calls,
    focusCalls,
    controlsUpdates,
    timelineUpdates,
    paneAskUpdates,
    view,
    getControlsHandlers: () => required(controlsHandlers),
    getTimelineDisposals: () => timelineDisposals,
    getPaneAskDisposals: () => paneAskDisposals,
    getPaneAskHost: () => paneAskHost,
    getPaneAskInput: () => paneAskInput,
    setCompact: (next: boolean) => {
      compact = next;
    },
    setStatus: (patch: Partial<BoardStatus>) => {
      status = makeStatus(patch);
    },
    setClosedDeals: (deals: BoardViewDeal[] | null, count = deals?.length ?? 0) => {
      closedDeals = deals;
      closedCount = count;
    },
    setDealPaneLoaded: (loaded: boolean) => {
      dealPaneLoaded = loaded;
    },
    setDealAskLoaded: (loaded: boolean) => {
      dealAskLoaded = loaded;
    },
  };
}

test("isBoardFilter and isListGroup validate only known board filter and list group keys", () => {
  assert.equal(isBoardFilter("no-next-step"), true);
  assert.equal(isBoardFilter("date"), true);
  assert.equal(isBoardFilter("reply"), true);
  assert.equal(isBoardFilter("unknown"), false);

  assert.equal(isListGroup("phase"), true);
  assert.equal(isListGroup("owner"), true);
  assert.equal(isListGroup("market"), true);
  assert.equal(isListGroup("client"), true);
  assert.equal(isListGroup("stage"), false);
  assert.equal(isListGroup(null), false);
});

test("boardHeld detects pressed, quickMenuOpen, or dragging state and defers renderBoard", (t) => {
  const f = fixture(t);
  const board = required(f.document.getElementById("kanban"));
  f.state.deals.set("d1", makeDeal({ id: "d1", name: "Alpha Clinic", phase: "Research" }));

  assert.equal(boardHeld(board), false);

  board.dataset.pressed = "true";
  assert.equal(boardHeld(board), true);
  f.view.renderBoard();
  assert.equal(f.state.paintDeferred, true);
  assert.equal(board.children.length, 0, "does not repaint while pressed");
  assert.equal(
    f.calls.some(([name]) => name === "publishDocRead"),
    false,
  );
  delete board.dataset.pressed;

  board.dataset.quickMenuOpen = "true";
  assert.equal(boardHeld(board), true);
  delete board.dataset.quickMenuOpen;

  const card = f.document.createElement("article");
  card.dataset.dragging = "true";
  board.append(card);
  assert.equal(boardHeld(board), true);
  card.remove();

  assert.equal(boardHeld(board), false);
  f.view.renderBoard();
  assert.equal(f.state.paintDeferred, false);
  assert.ok(board.querySelector('.kanban-card[data-id="d1"]'));
});

test("renderBoard handles archive, placeholder, and timeline loading/loaded modes", async (t) => {
  const d1 = makeDeal({
    id: "d1",
    name: "Timeline Clinic",
    phase: "Site selection",
    timeline: sampleTimeline,
  });
  const d2 = makeDeal({ id: "d2", name: "No Timeline Clinic", phase: "Research", timeline: null });
  const paneDeferred = deferred<void>();
  const f = fixture(t, {
    state: {
      view: "closed",
      boardRead: false,
      deals: new Map([
        [d1.id, d1],
        [d2.id, d2],
      ]),
    },
    ports: {
      loadDealPane: () => {
        f.calls.push(["loadDealPane"]);
        return paneDeferred.promise;
      },
    },
  });
  f.view.mountBoardControls();

  // Archive mode (closed & lost)
  f.view.renderBoard();
  assert.equal(required(f.document.getElementById("closedDealsView")).hidden, false);
  assert.equal(required(f.document.getElementById("kanban")).hidden, true);
  assert.equal(required(f.document.getElementById("boardSummary")).hidden, true);
  assert.equal(required(f.document.getElementById("boardTimeline")).hidden, true);
  assert.ok(f.calls.some(([name]) => name === "renderClosedDeals"));

  f.calls.length = 0;
  f.state.view = "lost";
  f.view.renderBoard();
  assert.equal(required(f.document.getElementById("closedDealsView")).hidden, false);
  assert.ok(f.calls.some(([name]) => name === "renderClosedDeals"));

  // Placeholder mode (!boardRead)
  f.state.view = "board";
  f.state.boardRead = false;
  f.setStatus({ online: true, board_health: HEALTH.OK });
  f.view.renderBoard();
  const kanban = required(f.document.getElementById("kanban"));
  assert.equal(kanban.hidden, false);
  assert.equal(kanban.getAttribute("aria-busy"), "true");
  assert.ok(kanban.childElementCount > 0, "renders placeholder while reading");

  f.setStatus({ online: false, board_health: HEALTH.FAILED });
  f.view.renderBoard();
  assert.equal(kanban.getAttribute("aria-busy"), "false");
  assert.equal(kanban.childElementCount, 0, "clears placeholder when offline/failed");

  // Timeline loading (!timelineLoaded)
  f.state.view = "timeline";
  f.state.timelineLoaded = false;
  f.setStatus({ online: true, board_health: HEALTH.OK, board_read_in_flight: true });
  f.view.renderBoard();
  const timelineHost = required(f.document.getElementById("boardTimeline"));
  assert.equal(timelineHost.hidden, false);
  assert.equal(required(f.document.getElementById("boardTimelineTools")).hidden, true);
  assert.equal(timelineHost.getAttribute("aria-busy"), "true");
  assert.equal(timelineHost.textContent, "Loading timeline…");

  f.setStatus({ online: false, board_health: HEALTH.FAILED, board_read_in_flight: false });
  f.view.renderTimelineLoading();
  assert.equal(timelineHost.getAttribute("aria-busy"), "false");
  assert.equal(timelineHost.textContent, "Timeline unavailable. Refresh to try again.");

  // Timeline loaded but lazy deal pane not yet loaded
  f.state.boardRead = true;
  f.state.timelineLoaded = true;
  f.setStatus({ online: true, board_health: HEALTH.OK, board_read_in_flight: false });
  f.view.renderBoard();
  assert.equal(required(f.document.getElementById("boardTimelineTools")).hidden, false);
  assert.equal(timelineHost.getAttribute("aria-busy"), "true");
  assert.ok(f.calls.some(([name]) => name === "loadDealPane"));

  // Resolve lazy load -> mounts and updates board timeline
  f.setDealPaneLoaded(true);
  paneDeferred.resolve();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(timelineHost.hasAttribute("aria-busy"), false);
  assert.equal(f.timelineUpdates.length, 1);
  const update = required(f.timelineUpdates[0]);
  assert.equal(update.mode, "board");
  assert.equal(update.today, TODAY);
  assert.deepEqual(
    update.deals.map((d) => [d.id, d.phase]),
    [["d1", "site_selection"]],
  );

  // Calling renderTimelineLoading again disposes mounted timeline instance
  f.view.renderTimelineLoading(makeStatus({ online: false, board_health: HEALTH.FAILED }));
  assert.equal(f.getTimelineDisposals(), 1);
});

test("renderBoardTimeline reports lazy load rejection and clears aria-busy", async (t) => {
  const err = new Error("chunk failed");
  const f = fixture(t, {
    state: {
      view: "timeline",
      boardRead: true,
      timelineLoaded: true,
    },
    dealPaneLoaded: false,
    ports: {
      loadDealPane: async () => {
        throw err;
      },
    },
  });
  f.view.renderBoardTimeline([]);
  await new Promise((r) => setTimeout(r, 0));
  const host = required(f.document.getElementById("boardTimeline"));
  assert.equal(host.hasAttribute("aria-busy"), false);
  assert.equal(host.textContent, "Timeline unavailable. Reload to try again.");
  assert.ok(
    f.calls.some(([name, action, e]) => name === "reportDealFailure" && action === "load the timeline" && e === err),
  );
});

test("renderBoard paints board lanes with extra closed/parked lanes, unplaced note, scroll, focus, and doc context", (t) => {
  const active = makeDeal({ id: "d-act", name: "Active Clinic", phase: "Site selection", owner: "joe" });
  const parked = makeDeal({ id: "d-park", name: "Parked Clinic", phase: "Research", operating_state: "parked" });
  const unplaced = makeDeal({ id: "d-unp", name: "Unplaced Clinic", phase: "UnknownPhase" });
  const closed = makeDeal({ id: "d-cls", name: "Closed Clinic", phase: "Closed", closed_on: "2026-06-01" });

  const f = fixture(t, {
    linkedColumn: "site_selection",
    closedDeals: [closed],
    closedCount: 1,
    state: {
      view: "board",
      boardRead: true,
      closedOpen: true,
      parkedOpen: true,
      attention: true,
      filters: new Set<DealFilter>(["reply"]),
      panelDeal: "d-act",
      panelDetail: { deal: active },
      deals: new Map([
        [
          active.id,
          {
            ...active,
            attention: { reason: "Needs reply" },
            card_attention: { label: "Reply due", reason: "Unanswered" },
          },
        ],
        [
          parked.id,
          {
            ...parked,
            attention: { reason: "Needs reply" },
            card_attention: { label: "Reply due", reason: "Unanswered" },
          },
        ],
        [
          unplaced.id,
          {
            ...unplaced,
            attention: { reason: "Needs reply" },
            card_attention: { label: "Reply due", reason: "Unanswered" },
          },
        ],
      ]),
    },
  });

  const board = required(f.document.getElementById("kanban"));
  f.scroller.scrollTop = 120;
  board.scrollTop = 45;
  board.scrollLeft = 80;

  f.view.renderBoard();

  assert.equal(f.state.unplaced, 1);
  const note = required(f.document.getElementById("boardNote"));
  assert.equal(note.hidden, false);
  assert.equal(note.textContent, "1 deals need a phase");

  // Extra lanes rendered
  assert.ok(board.querySelector('.kanban-column[data-column="closed"] .kanban-card[data-id="d-cls"]'));
  assert.ok(board.querySelector('.kanban-column[data-column="parked"] .kanban-card[data-id="d-park"]'));
  assert.ok(board.querySelector(".deals-phase-jump"));

  // Scroll restored
  assert.equal(f.scroller.scrollTop, 120);
  assert.equal(board.scrollTop, 45);
  assert.equal(board.scrollLeft, 80);

  // Initial linked column focused once without preventScroll (since focusedStage was null)
  const lastFocus = f.focusCalls.at(-1);
  assert.equal(lastFocus?.element.getAttribute("data-collapse-stage"), "site_selection");
  assert.deepEqual(lastFocus?.options, { preventScroll: false });

  // Doc context published with filters and panel deal
  assert.ok(
    f.calls.some(
      ([name, payload]) =>
        name === "setDocFilters" &&
        JSON.stringify(payload) === JSON.stringify({ owner: "all", filter: "flagged,reply" }),
    ),
  );
  assert.ok(f.calls.some(([name, kind, id]) => name === "selectDocRecord" && kind === "deal" && id === "d-act"));
  assert.ok(f.calls.some(([name, method]) => name === "publishDocRead" && method === "getDeal"));
  assert.ok(f.calls.some(([name, method]) => name === "publishDocRead" && method === "getBoard"));

  // On second render, focused stage button keeps preventScroll: true unless revealFocusedStage: true
  const stageBtn = required(board.querySelector<HTMLElement>('[data-collapse-stage="site_selection"]'));
  stageBtn.focus();
  f.focusCalls.length = 0;
  f.view.renderBoard();
  assert.deepEqual(f.focusCalls.at(-1)?.options, { preventScroll: true });

  f.focusCalls.length = 0;
  f.view.renderBoard({ revealFocusedStage: true });
  assert.deepEqual(f.focusCalls.at(-1)?.options, { preventScroll: false });
});

test("renderBoard paints list view with prospects lane placement depending on groupBy", (t) => {
  const deal = makeDeal({ id: "d1", name: "List Clinic", phase: "Searching" });
  const f = fixture(t, {
    state: {
      view: "list",
      boardRead: true,
      paneOn: true,
      selected: null,
      deals: new Map([[deal.id, deal]]),
    },
  });

  f.view.renderBoard();
  const board = required(f.document.getElementById("kanban"));
  const listFrame = required(board.querySelector(".deal-list"));
  assert.equal(listFrame.children[0]?.className, "deal-list-head");
  assert.equal(listFrame.children[1], f.prospectsLane, "phase grouping inserts prospects lane right after header");
  assert.equal(f.state.selected, null, "list view does not run keepSelection");

  f.state.list.groupBy = "owner";
  f.view.renderBoard();
  const ownerFrame = required(board.querySelector(".deal-list"));
  assert.equal(ownerFrame.lastElementChild, f.prospectsLane, "non-phase grouping appends prospects lane at end");
});

test("phaseJumpHtml hides empty non-pending stages and remembers jumpedPhase across renders", (t) => {
  const f = fixture(t);
  const cols = [
    { slug: "pending", label: "Pending", deals: [] },
    { slug: "searching", label: "Searching", deals: [] },
    { slug: "touring", label: "Touring", deals: [makeDeal({ id: "d1", phase: "Touring" })] },
    { slug: "legal", label: "Legal", deals: [makeDeal({ id: "d2", phase: "Legal" })] },
  ];

  const nav = f.view.phaseJumpHtml(cols);
  const chips = [...nav.querySelectorAll<HTMLButtonElement>("[data-jump-phase]")];
  assert.equal(chips.length, 4);
  assert.equal(chips[0]?.hidden, false, "pending is shown even when empty");
  assert.equal(chips[0]?.querySelector(".deals-jump-pill > span")?.textContent, "Prospects");
  assert.equal(chips[0]?.getAttribute("aria-current"), "location", "first shown stage is current by default");
  assert.equal(chips[1]?.hidden, true, "empty non-pending stage is hidden");
  assert.equal(chips[2]?.hidden, false);
  assert.equal(chips[2]?.getAttribute("aria-current"), null);

  // Clicking jumpToPhase updates aria-current and persists jumpedPhase
  const board = required(f.document.getElementById("kanban"));
  board.append(nav);
  const legalCol = f.document.createElement("section");
  legalCol.className = "kanban-column";
  legalCol.dataset.column = "legal";
  board.append(legalCol);

  f.view.jumpToPhase(board, required(chips[3]));
  assert.equal(chips[3]?.getAttribute("aria-current"), "location");
  assert.equal(chips[0]?.getAttribute("aria-current"), null);

  const rerendered = f.view.phaseJumpHtml(cols);
  assert.equal(
    rerendered.querySelector('[data-jump-phase="legal"]')?.getAttribute("aria-current"),
    "location",
    "remembers jumpedPhase when still shown",
  );

  // If remembered phase becomes empty/hidden, falls back to first shown stage
  const withoutLegal = f.view.phaseJumpHtml(cols.map((c) => (c.slug === "legal" ? { ...c, deals: [] } : c)));
  assert.equal(withoutLegal.querySelector('[data-jump-phase="pending"]')?.getAttribute("aria-current"), "location");
});

test("boardControlsState normalizes invalid owner, computes timeline/lanes/attention, and mountBoardControls wires callbacks", (t) => {
  const active = makeDeal({
    id: "d1",
    phase: "Research",
    attention: { reason: "Late step" },
    timeline: sampleTimeline,
  });
  const parked = makeDeal({ id: "d2", phase: "Searching", operating_state: "parked" });
  const f = fixture(t, {
    closedCount: 3,
    state: {
      view: "board",
      boardRead: true,
      filter: "bogus-owner",
      deals: new Map([
        [active.id, active],
        [parked.id, parked],
      ]),
    },
  });

  const ctrlState = f.view.boardControlsState();
  assert.equal(ctrlState.owner, "all", "invalid owner falls back to all");
  assert.equal(f.state.filter, "all");
  assert.equal(ctrlState.timelineEnabled, true, "enabled when any deal carries a timeline");
  assert.equal(ctrlState.attentionCount, 1);
  assert.deepEqual(ctrlState.lanes, {
    parked: { count: 1, shown: false },
    closed: { count: 3, shown: false },
  });
  assert.equal(ctrlState.listOptionsVisible, false);

  f.state.view = "list";
  const listCtrl = f.view.boardControlsState();
  assert.equal(listCtrl.lanes, null, "lanes omitted when not on board view");
  assert.equal(listCtrl.listOptionsVisible, true);

  f.state.boardRead = false;
  const unreadCtrl = f.view.boardControlsState();
  assert.equal(unreadCtrl.attentionCount, 0);
  assert.equal(unreadCtrl.lanes, null);
  assert.equal(unreadCtrl.listOptionsVisible, false);

  // Mount and exercise every handler callback
  f.state.view = "board";
  f.state.boardRead = true;
  f.state.personalScope = true;
  f.view.mountBoardControls();
  const h = f.getControlsHandlers();

  h.onOwnerChange("dell");
  assert.equal(f.state.personalScope, false);
  assert.equal(f.state.filter, "dell");
  assert.equal(f.calls.at(-1)?.[0], "writeDealFilters");

  h.onViewChange("list");
  assert.deepEqual(f.calls.at(-1), ["changeView", "list"]);

  h.onAttentionToggle(true);
  assert.equal(f.state.attention, true);
  assert.equal(f.calls.at(-1)?.[0], "writeDealFilters");

  f.calls.length = 0;
  h.onFilterChange("reply", true);
  assert.equal(f.state.filters.has("reply"), true);
  Reflect.apply(h.onFilterChange, null, ["not-a-filter", true]);
  assert.equal(f.state.filters.size, 1, "ignores unknown filter");
  h.onFilterChange("reply", false);
  assert.equal(f.state.filters.has("reply"), false);

  f.state.filters.add("date");
  h.onClearFilters();
  assert.equal(f.state.filters.size, 0);

  h.onLaneToggle("parked", true);
  assert.equal(f.state.parkedOpen, true);
  assert.equal(
    f.calls.some(([name]) => name === "ensureArchiveCohort"),
    false,
  );

  h.onLaneToggle("closed", true);
  assert.equal(f.state.closedOpen, true);
  assert.ok(f.calls.some(([name, cohort]) => name === "ensureArchiveCohort" && cohort === "closed"));

  f.calls.length = 0;
  h.onLaneToggle("closed", false);
  assert.equal(f.state.closedOpen, false);
  assert.equal(
    f.calls.some(([name]) => name === "ensureArchiveCohort"),
    false,
  );

  h.onGroupByChange("market");
  assert.equal(f.state.list.groupBy, "market");
  assert.ok(f.calls.some(([name]) => name === "saveDealListPreferences"));
  Reflect.apply(h.onGroupByChange, null, ["bogus"]);
  assert.equal(f.state.list.groupBy, "market", "ignores unknown groupBy");

  h.onColumnChange("critical", true);
  assert.equal(f.state.list.columns.has("critical"), true);
  Reflect.apply(h.onColumnChange, null, ["bogus", true]);
  assert.equal(f.state.list.columns.size, 1, "ignores unknown column");
  h.onColumnChange("critical", false);
  assert.equal(f.state.list.columns.has("critical"), false);
});

test("readPanePreference and setPane persist per actor and report storage errors", (t) => {
  const f = fixture(t);
  assert.equal(f.view.readPanePreference(null), false);
  assert.equal(f.view.readPanePreference("joe"), false);

  f.view.setPane(true);
  assert.equal(f.state.paneOn, true);
  assert.equal(f.store.get("dealroom-pane:joe"), "on");
  assert.equal(required(f.document.getElementById("paneToggle")).getAttribute("aria-pressed"), "true");
  assert.equal(f.view.readPanePreference("joe"), true);

  f.view.setPane(false);
  assert.equal(f.store.get("dealroom-pane:joe"), "off");
  assert.equal(f.view.readPanePreference("joe"), false);

  const storageErr = new Error("quota exceeded");
  const failing = fixture(t, {
    storage: {
      getItem: () => {
        throw storageErr;
      },
      setItem: () => {
        throw storageErr;
      },
    },
  });
  assert.equal(failing.view.readPanePreference("joe"), false);
  assert.ok(
    failing.calls.some(
      ([name, action, e]) =>
        name === "reportDealStorageFailure" && action === "read pane preference" && e === storageErr,
    ),
  );
  failing.view.setPane(true);
  assert.ok(
    failing.calls.some(
      ([name, action, e]) =>
        name === "reportDealStorageFailure" && action === "save pane preference" && e === storageErr,
    ),
  );

  // A throwing storage getter must not fail factory construction and must be caught inside read/write.
  const getterErr = new Error("SecurityError: storage denied");
  let getterCalls = 0;
  const denied = fixture(t, {
    getStorage: () => {
      getterCalls += 1;
      throw getterErr;
    },
  });
  assert.equal(getterCalls, 0, "does not evaluate storage getter during factory construction");
  assert.equal(denied.view.readPanePreference("joe"), false);
  assert.equal(getterCalls, 1);
  assert.ok(
    denied.calls.some(
      ([name, action, e]) =>
        name === "reportDealStorageFailure" && action === "read pane preference" && e === getterErr,
    ),
  );
  denied.view.setPane(true);
  assert.equal(getterCalls, 2);
  assert.equal(denied.state.paneOn, true);
  assert.ok(
    denied.calls.some(
      ([name, action, e]) =>
        name === "reportDealStorageFailure" && action === "save pane preference" && e === getterErr,
    ),
  );
});

test("keepSelection and selectCard maintain card selection and aria-current", (t) => {
  const late = makeDeal({
    id: "d-late",
    name: "Late Deal",
    open_actions: [{ id: "a1", status: "open", owner: "joe", description: "Chase", due_on: "2026-06-10" }],
  });
  const normal = makeDeal({ id: "d-normal", name: "Normal Deal" });

  const f = fixture(t, {
    state: {
      paneOn: false,
      selected: null,
      deals: new Map([
        [normal.id, normal],
        [late.id, late],
      ]),
    },
  });

  // No-op when pane is off
  f.view.keepSelection([{ deals: [normal, late] }]);
  assert.equal(f.state.selected, null);

  // Picks first urgency-ordered deal when pane is on and selection is absent
  f.state.paneOn = true;
  f.view.keepSelection([{ deals: [normal, late] }]);
  assert.equal(f.state.selected, "d-late");

  // Keeps valid selection across repaints
  f.state.selected = "d-normal";
  f.view.keepSelection([{ deals: [normal, late] }]);
  assert.equal(f.state.selected, "d-normal");

  // Clears to null when view is empty
  f.view.keepSelection([{ deals: [] }]);
  assert.equal(f.state.selected, null);

  // selectCard updates DOM selection classes, aria-current, pickedForDoc, and renders pane
  const board = required(f.document.getElementById("kanban"));
  board.innerHTML = `
    <article class="kanban-card v2-card" data-id="d-late"></article>
    <article class="kanban-card v2-card is-selected" data-id="d-normal" aria-current="true"></article>
  `;
  f.view.selectCard("d-late");
  assert.equal(f.state.selected, "d-late");
  assert.equal(f.state.pickedForDoc, "d-late");
  const lateCard = required(board.querySelector('[data-id="d-late"]'));
  const normalCard = required(board.querySelector('[data-id="d-normal"]'));
  assert.equal(lateCard.classList.contains("is-selected"), true);
  assert.equal(lateCard.getAttribute("aria-current"), "true");
  assert.equal(normalCard.classList.contains("is-selected"), false);
  assert.equal(normalCard.hasAttribute("aria-current"), false);
  assert.equal(required(f.document.getElementById("dealPane")).hidden, false);
});

test("dealRecord builds prompts, disables Move phase when parked, and lazy-loads Ask Doc", async (t) => {
  const askDeferred = deferred<void>();
  const normal = makeDeal({
    id: "d-norm",
    name: "Normal Clinic",
    phase: "Site selection",
    owner: "joe",
    market: "Austin",
    next_critical_date: { label: "LOI due", due_on: "2026-06-20" },
    last_touch: "2026-06-14",
    open_actions: [{ id: "a1", status: "open", owner: "joe", description: "Send tour list", due_on: "2026-06-18" }],
  });
  const overdue = makeDeal({
    id: "d-late",
    name: "Overdue Clinic",
    phase: "Research",
    open_actions: [{ id: "a2", status: "open", owner: "joe", description: "Call landlord", due_on: "2026-06-10" }],
  });
  const parked = makeDeal({
    id: "d-park",
    name: "Parked Clinic",
    phase: "Research",
    operating_state: "parked",
    parking_reason: "client_paused",
  });

  const f = fixture(t, {
    dealAskLoaded: false,
    state: {
      paneOn: true,
      selected: normal.id,
      deals: new Map([
        [normal.id, normal],
        [overdue.id, overdue],
        [parked.id, parked],
      ]),
    },
    ports: {
      loadDealAsk: () => {
        f.calls.push(["loadDealAsk"]);
        return askDeferred.promise;
      },
    },
  });

  const normRec: RecordDetail = f.view.dealRecord(normal);
  assert.equal(normRec.eyebrow, "Site Selection");
  assert.equal(normRec.openHref, "/deals?deal=d-norm");
  assert.equal(normRec.actions?.secondary?.[1]?.disabled, false);

  const body = f.document.createElement("div");
  f.document.body.append(body);
  normRec.renderDetails?.(body);
  assert.ok(f.calls.some(([name]) => name === "loadDealAsk"));
  assert.equal(f.paneAskUpdates.length, 0);

  f.setDealAskLoaded(true);
  askDeferred.resolve();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(f.paneAskUpdates.length, 1);
  assert.equal(f.paneAskUpdates[0]?.[0], "joe:d-norm");
  assert.equal(f.paneAskUpdates[0]?.[1], "What should I do next on this deal?");

  // Ask callback fires only when panelDeal is closed and deal is still selected
  f.paneAskUpdates[0]?.[2]("Next step?", { send: true });
  assert.ok(f.calls.some(([name, q, , id]) => name === "askDocAboutDeal" && q === "Next step?" && id === "d-norm"));

  // Overdue prompt
  const lateRec = f.view.dealRecord(overdue);
  lateRec.renderDetails?.(body);
  assert.equal(f.paneAskUpdates.at(-1)?.[1], "What is blocking the overdue step?");

  // Parked prompt and Move phase disabled
  const parkRec = f.view.dealRecord(parked);
  assert.equal(parkRec.eyebrow, "Parked · Client paused");
  assert.equal(parkRec.actions?.secondary?.[1]?.disabled, true);
  parkRec.renderDetails?.(body);
  assert.equal(f.paneAskUpdates.at(-1)?.[1], "What would make this deal worth reopening?");

  // Secondary actions invoke workspace, move menu, and quick add
  f.view.renderPane();
  const pane = required(f.document.getElementById("dealPane"));
  const buttons = [...pane.querySelectorAll<HTMLButtonElement>(".v2-pane-actions button")];
  buttons[0]?.click();
  buttons[1]?.click();
  buttons[2]?.click();
  assert.ok(f.calls.some(([name, id]) => name === "openWorkspace" && id === "d-norm"));
  assert.ok(
    f.calls.some(([name, id, anchor]) => name === "openMoveMenu" && id === "d-norm" && anchor === "Move phase"),
  );
  assert.ok(
    f.calls.some(
      ([name, action]) =>
        name === "openQuickAddForm" && JSON.stringify(action) === JSON.stringify({ kind: "note", deal: "d-norm" }),
    ),
  );
});

test("renderPane hides on compact/list/unread, shows empty message, and preserves editing focus across repaints", (t) => {
  const deal = makeDeal({ id: "d1", name: "Focus Clinic", phase: "Searching" });
  const f = fixture(t, {
    dealAskLoaded: true,
    state: {
      paneOn: true,
      boardRead: true,
      view: "board",
      selected: deal.id,
      pickedForDoc: deal.id,
      deals: new Map([[deal.id, deal]]),
    },
  });

  const host = required(f.document.getElementById("dealPane"));
  f.view.renderPane();
  assert.equal(host.hidden, false);
  const input = required(f.getPaneAskInput());
  input.focus();
  assert.equal(f.document.activeElement, input);

  // Re-rendering while focused inside paneAsk keeps focus with preventScroll
  f.focusCalls.length = 0;
  f.view.renderPane();
  assert.equal(f.document.activeElement, input);
  assert.deepEqual(f.focusCalls.at(-1)?.options, { preventScroll: true });

  // Empty message when selected deal is missing
  f.state.selected = null;
  f.view.renderPane();
  assert.equal(host.hidden, false);
  assert.equal(host.querySelector(".deals-pane-empty")?.textContent, "No deals match this view.");
  assert.equal(f.getPaneAskDisposals(), 1);
  assert.equal(f.state.pickedForDoc, null);

  // Hidden on compact layout
  f.state.selected = deal.id;
  f.setCompact(true);
  f.view.renderPane();
  assert.equal(host.hidden, true);
  assert.equal(host.childElementCount, 0);

  // Hidden on list view
  f.setCompact(false);
  f.state.view = "list";
  f.view.renderPane();
  assert.equal(host.hidden, true);

  // Hidden when board not yet read
  f.state.view = "board";
  f.state.boardRead = false;
  f.view.renderPane();
  assert.equal(host.hidden, true);
});

test("laneHtml reflects collapsed state, drop highlight, empty attribute, and collapsible flag", (t) => {
  const f = fixture(t, {
    state: {
      boardFolds: new Set(["research"]),
      lifted: "d1",
      target: "research",
    },
  });
  const card = f.document.createElement("article");
  const collapsed = f.view.laneHtml({ slug: "research", label: "Research", cards: [card] });
  assert.equal(collapsed.getAttribute("data-collapsed"), "true");
  assert.equal(collapsed.getAttribute("data-drop"), "true");
  assert.equal(collapsed.hasAttribute("data-empty"), false);
  assert.equal(collapsed.querySelector("article"), null, "omits cards when collapsed");
  assert.equal(collapsed.getAttribute("aria-label"), "Research, 1 card");
  assert.equal(required(collapsed.querySelector("button[data-collapse-stage]")).getAttribute("aria-expanded"), "false");

  const empty = f.view.laneHtml({ slug: "closed", label: "Closed", cards: [], collapsible: false });
  assert.equal(empty.getAttribute("data-collapsed"), "false");
  assert.equal(empty.hasAttribute("data-empty"), true);
  assert.equal(empty.getAttribute("aria-label"), "Closed, 0 cards");
  assert.equal(empty.querySelector("button[data-collapse-stage]"), null);
});
