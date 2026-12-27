import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import {
  type BoardRead,
  type BoardSnapshotState,
  createDealBoardSnapshotController,
} from "../src/ui/js/deal-board-snapshot-controller.ts";
import { required } from "./test-values.ts";

type Deal = { id: string; name: string; field_base?: { phase: { id: string } } };
type Detail = { next_deal_saves?: boolean };
type Ports = Parameters<typeof createDealBoardSnapshotController<Deal, Detail>>[0];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const row: Deal = { id: "deal-1", name: "Sample clinic", field_base: { phase: { id: "event-1" } } };
const group = { slug: "pending", label: "Prospects", deals: [row] };

function fixture(t: TestContext, url = "https://fixture.test/deals", deniedStorage = false) {
  const { window } = new JSDOM(
    '<div id="kanban"></div><button id="paneToggle"></button><a id="mondayReviewLink"></a><aside id="recordPanel"></aside><div id="panelBody"></div>',
    { url },
  );
  t.after(() => window.close());
  const storageError = new window.DOMException("Denied", "SecurityError");
  if (deniedStorage)
    Object.defineProperty(window, "localStorage", {
      get() {
        throw storageError;
      },
    });
  const { document } = window;
  const node = (id: string) => required(document.getElementById(id));
  const read = t.mock.fn<NonNullable<BoardSnapshotState<Deal, Detail>["client"]>["getBoard"]>(async () => ({
    closed_deals: [],
    lost_deals: [],
  }));
  const state: BoardSnapshotState<Deal, Detail> = {
    client: { selfActor: "joe", getBoard: read },
    selfActor: "joe",
    deals: new Map(),
    timelineAvailable: false,
    timelineLoaded: false,
    boardSync: null,
    filter: "all",
    personalScope: false,
    attention: false,
    filters: new Set(),
    view: "board",
    paneOn: false,
    pickedForDoc: null,
    closedDeals: null,
    lostDeals: null,
    closedCounts: null,
    closedOpen: false,
    boardFolds: new Set(),
    list: { groupBy: "phase", folds: new Set(), columns: new Set(), parkedOpen: false },
    lifted: null,
    target: null,
    panelDeal: null,
    panelDetail: null,
    nextDealSaves: false,
    boardFromEngine: false,
    boardRead: false,
    openDealCount: undefined,
    prospectCount: null,
  };
  const renderCard = (deal: Deal) => {
    const card = document.createElement("div");
    card.textContent = deal.name;
    return card;
  };
  const prospects = { show: t.mock.fn(), refresh: t.mock.fn(), dispose: t.mock.fn() };
  const mounted = deferred<void>();
  const ports = {
    document,
    window,
    state,
    incomingScope: new URL(url).searchParams,
    requireClient: () => required(state.client),
    requireBoardSync: () => required(state.boardSync),
    readPanePreference: t.mock.fn((actor: string | null) => actor === "dell"),
    bindDraftActor: t.mock.fn<(actor: string | null) => void>(),
    automaticPhase: { clear: t.mock.fn() },
    resetActorPanels: t.mock.fn(() => {
      state.panelDetail = null;
    }),
    observeBoard: t.mock.fn<(deals: Deal[]) => void>(),
    noteCellBase: t.mock.fn<Ports["noteCellBase"]>(),
    syncBoardControls: t.mock.fn(),
    renderBoard: t.mock.fn(),
    renderHistoryStatus: t.mock.fn(),
    renderBoardMessage: t.mock.fn(),
    renderBoardPlaceholder: t.mock.fn(),
    say: t.mock.fn(),
    syncUpdateForm: t.mock.fn(),
    mountDealSharedNote: t.mock.fn(),
    renderPlan: t.mock.fn(),
    workspaceHtml: () => "",
    updateCommandCenter: t.mock.fn<(detail: Detail) => void>(),
    revealCurrentPhase: t.mock.fn(),
    refreshPanel: t.mock.fn<(options?: { changed?: boolean }) => void>(),
    writeHistory: (next: URL) => window.history.replaceState({}, "", next),
    dealBoardCards: { cardHtml: renderCard, rowHtml: renderCard },
    loadProspects: (ready) => {
      queueMicrotask(() =>
        ready((_host, count) => {
          count(2);
          mounted.resolve();
          return prospects;
        }),
      );
    },
    reportDealFailure: t.mock.fn(),
    reportDealStorageFailure: t.mock.fn(),
  } satisfies Ports;
  const controller = createDealBoardSnapshotController(ports);
  function apply(board: BoardRead<Deal>, reason = "load-board") {
    controller.applyBoardSnapshot(board, { ticket: { reason } });
  }
  return { window, node, state, ports, read, controller, apply, prospects, mounted: mounted.promise, storageError };
}

test("saved boards paint before observing write bases or requesting archive rows", async (t) => {
  const f = fixture(t);
  f.state.closedOpen = true;
  const board = { deals: [row] };
  f.apply(board, "snapshot");
  assert.equal(f.state.deals.get(row.id), row);
  assert.equal(f.ports.renderBoard.mock.callCount(), 1);
  assert.equal(f.ports.observeBoard.mock.callCount(), 0);
  assert.equal(f.ports.noteCellBase.mock.callCount(), 0);
  assert.equal(f.controller.archiveCohortSlot("closed")?.inFlight, null);

  f.apply(board);
  assert.deepEqual(f.ports.observeBoard.mock.calls[0]?.arguments, [[row]]);
  assert.equal(f.ports.noteCellBase.mock.calls[0]?.arguments[1], row.field_base?.phase);
  await f.controller.ensureArchiveCohort("closed");
  assert.deepEqual(f.read.mock.calls[0]?.arguments, [{ workspace: "team", include: "closed" }]);
});

test("the live board replacing a saved board skips the redundant prospects refresh", async (t) => {
  const f = fixture(t);
  const board = { engine_prospects: true };
  f.apply(board, "snapshot");
  await f.mounted;
  f.apply(board);
  assert.equal(f.prospects.refresh.mock.callCount(), 0);
  f.apply(board);
  assert.equal(f.prospects.refresh.mock.callCount(), 1);
});

test("switching partners restores the new partner's layout and invalidates the open workspace and archives", async (t) => {
  const f = fixture(t, "https://fixture.test/deals?prospect=sample");
  f.window.localStorage.setItem("dealroom-board-fold:dell:pending", "true");
  f.window.localStorage.setItem("dealroom-board-fold:dell:research", "true");
  f.window.localStorage.setItem("dealroom-list-preferences:dell", '{"folds":["pending","legal"],"parkedOpen":true}');
  f.state.pickedForDoc = row.id;
  f.state.panelDeal = row.id;
  f.state.panelDetail = {};
  f.state.personalScope = true;
  f.state.closedDeals = [row];
  f.state.lostDeals = [row];
  f.state.closedCounts = { all: 1 };
  const stale = deferred<BoardRead<Deal>>();
  f.read.mock.mockImplementationOnce(() => stale.promise);
  const pending = f.controller.ensureArchiveCohort("closed");
  await Promise.resolve();

  f.apply({ actor: "dell", deals: [row] });
  assert.deepEqual(f.ports.readPanePreference.mock.calls[0]?.arguments, ["dell"]);
  assert.deepEqual(f.ports.bindDraftActor.mock.calls[0]?.arguments, ["dell"]);
  assert.equal(f.node("paneToggle").getAttribute("aria-pressed"), "true");
  assert.deepEqual([...f.state.boardFolds], ["research"]);
  assert.deepEqual([...f.state.list.folds], ["legal"]);
  assert.equal(f.state.list.parkedOpen, true);
  assert.equal(f.state.filter, "dell");
  assert.equal(f.ports.automaticPhase.clear.mock.callCount(), 1);
  assert.equal(f.ports.resetActorPanels.mock.callCount(), 1);
  assert.equal(f.state.pickedForDoc, null);
  assert.equal(f.state.panelDetail, null);
  assert.equal(f.state.closedDeals, null);
  assert.equal(f.state.lostDeals, null);
  assert.equal(f.state.closedCounts, null);
  assert.deepEqual(f.ports.refreshPanel.mock.calls[0]?.arguments, []);
  assert.equal(f.controller.archiveCohortSlot("closed")?.inFlight, null);

  await f.controller.ensureArchiveCohort("closed");
  stale.resolve({ actor: "joe", closed_deals: [row] });
  await pending;
  assert.deepEqual(f.state.closedDeals, []);
});

test("a throwing localStorage getter does not stop layout reads or saves", (t) => {
  const f = fixture(t, undefined, true);
  f.state.boardFolds.add("pending");
  f.state.list.parkedOpen = true;
  f.apply({});
  assert.deepEqual([...f.state.boardFolds], []);
  assert.deepEqual(f.state.list, { groupBy: "phase", folds: new Set(), columns: new Set(), parkedOpen: false });
  f.controller.saveDealListPreferences();
  assert.deepEqual(
    f.ports.reportDealStorageFailure.mock.calls.map(({ arguments: args }) => args),
    [
      ["read board layout", f.storageError],
      ["read list layout", f.storageError],
      ["save list layout", f.storageError],
    ],
  );
});

test("filters update the board URL without losing the linked deal", (t) => {
  const f = fixture(t, "https://fixture.test/deals?view=attention&deal=sample#board");
  f.state.personalScope = true;
  f.state.attention = true;
  f.state.filters.add("no-next-step");
  f.controller.writeDealFilters();
  assert.deepEqual(Object.fromEntries(new URL(f.window.location.href).searchParams), {
    deal: "sample",
    owner: "me",
    filter: "flagged,no-next-step",
  });
  assert.equal(f.window.location.hash, "#board");
  f.state.personalScope = false;
  f.state.attention = false;
  f.state.filters.clear();
  f.controller.writeDealFilters();
  assert.equal(f.window.location.search, "?deal=sample");
});

test("open deal count preserves missing, valid and unavailable metrics", (t) => {
  const f = fixture(t);
  f.apply({});
  assert.equal(f.state.openDealCount, undefined);
  for (const count of [0, 7, Number.MAX_SAFE_INTEGER]) {
    f.apply({ open_deals: { count } });
    assert.equal(f.state.openDealCount, count);
  }
  for (const open_deals of [
    {},
    { count: -1 },
    { count: 1.5 },
    { count: Number.MAX_SAFE_INTEGER + 1 },
    { count: "7" },
  ]) {
    f.controller.applyBoardSnapshot({ open_deals }, { ticket: { reason: "load-board" } });
    assert.equal(f.state.openDealCount, null);
  }
});

test("an open panel rereads for row changes and save-switch mismatches", (t) => {
  const f = fixture(t);
  f.state.deals.set(row.id, row);
  f.state.panelDeal = row.id;
  f.state.panelDetail = { next_deal_saves: false };
  const changed = { ...row, name: "Sample clinic expansion" };
  f.apply({ deals: [changed] });
  f.apply({ deals: [changed], next_deal_saves: true });
  f.apply({ deals: [changed], next_deal_saves: true });
  assert.deepEqual(
    f.ports.refreshPanel.mock.calls.map(({ arguments: args }) => args),
    [[{ changed: true }], [{ changed: true }]],
  );
});

test("row refresh is suppressed when replacing the snapshot, handling a live notice or the panel is hidden", (t) => {
  const f = fixture(t);
  f.state.panelDeal = row.id;
  f.apply({ deals: [row] }, "snapshot");
  f.apply({ deals: [{ ...row, name: "Fresh read" }] });
  f.apply({ deals: [{ ...row, name: "Live notice" }] }, "live-notice");
  f.node("recordPanel").hidden = true;
  f.apply({ deals: [row] });
  assert.equal(f.ports.refreshPanel.mock.callCount(), 0);
});

test("archive requests share their in-flight read and report a failure for the selected history", async (t) => {
  const f = fixture(t);
  f.state.view = "lost";
  const failed = deferred<BoardRead<Deal>>();
  f.read.mock.mockImplementationOnce(() => failed.promise);
  const first = f.controller.ensureArchiveCohort("lost");
  assert.equal(f.controller.ensureArchiveCohort("lost"), first);
  failed.reject(new Error("Read unavailable"));
  await first;
  assert.equal(f.read.mock.callCount(), 1);
  assert.equal(f.state.lostDeals, null);
  assert.equal(f.controller.archiveCohortSlot("lost")?.failed, true);
  assert.equal(f.controller.archiveCohortSlot("lost")?.inFlight, null);
  assert.equal(f.ports.renderHistoryStatus.mock.callCount(), 2);

  await f.controller.ensureArchiveCohort("lost");
  await f.controller.ensureArchiveCohort("lost");
  assert.equal(f.read.mock.callCount(), 2);
  assert.deepEqual(f.state.lostDeals, []);
  assert.equal(f.controller.archiveCohortSlot("lost")?.failed, false);
});

test("prospect lane counts records and pending deals and hides filtered records", async (t) => {
  const f = fixture(t);
  f.apply({ engine_prospects: true });
  await f.mounted;
  f.controller.renderProspectsColumn(group, false);
  f.controller.showProspects();
  const heading = required(f.node("prospectsLane").querySelector("button"));
  assert.equal(heading.getAttribute("aria-label"), "Prospects · 3");
  assert.equal(f.node("prospectDealCards").textContent, row.name);

  f.state.view = "list";
  f.state.list.folds.add("pending");
  f.state.filters.add("no-next-step");
  f.controller.showProspects();
  f.controller.renderProspectsColumn(group, true);
  assert.equal(f.node("prospectRecords").hidden, true);
  assert.equal(f.node("prospectsLane").hidden, false);
  assert.equal(heading.getAttribute("aria-expanded"), "false");
  assert.equal(heading.getAttribute("aria-label"), "Prospects · 1");
  f.controller.renderProspectsColumn(undefined, true);
  assert.equal(f.node("prospectsLane").hidden, true);

  f.apply({});
  assert.equal(f.prospects.dispose.mock.callCount(), 1);
  assert.equal(f.window.document.getElementById("prospectRecords"), null);
});
