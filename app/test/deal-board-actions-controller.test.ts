import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { createDealBoardActionsController } from "../src/ui/js/deal-board-actions-controller.ts";
import { TOUR_DRAFT_KEYS } from "../src/ui/js/offline-tour-session.ts";
import { required } from "./test-values.ts";

type Deal = {
  id: string;
  name: string;
  phase?: string | null;
  seen?: number;
  client_id?: string | null;
  client_version?: number;
  operating_state?: string | null;
};
type Detail = {
  deal: Deal;
  next_deal_saves?: boolean;
};
type Client = {
  getDeal: (id: string) => Promise<{
    deal: {
      client_id?: string | null;
      prospect_engagement_status?: string | null;
      client_version?: number;
    };
  }>;
  setProspectEngagementStatus: (request: Readonly<Record<string, unknown>>) => Promise<unknown>;
};
type Ports = Parameters<typeof createDealBoardActionsController<Deal, Detail, Client>>[0];
type FieldWriteResult = Awaited<ReturnType<Ports["sendFieldWrite"]>>;

const fieldWriteResult = (overrides: Partial<FieldWriteResult> = {}): FieldWriteResult => ({
  status: "ok",
  sent: true,
  retry: false,
  replayed: false,
  superseded: false,
  reason: null,
  code: null,
  hint: null,
  http_status: 200,
  event_id: null,
  event_recorded_at: null,
  conflict: null,
  request: { idempotency_key: "key-1" },
  pending: null,
  message: "",
  response: null,
  ...overrides,
});

const sampleDeal: Deal = {
  id: "deal-1",
  name: "Sample Dental Suite",
  phase: "On Deck",
  seen: 5,
  client_id: "client-1",
  client_version: 3,
  operating_state: "active",
};

const flushMicrotasks = async (turns = 4) => {
  for (let i = 0; i < turns; i++) await Promise.resolve();
};

function fixture(
  t: TestContext,
  {
    url = "https://example.test/deals",
    deniedStorage = false,
    partnerSignIn = "engine",
    overrides = {},
  }: {
    url?: string;
    deniedStorage?: boolean;
    partnerSignIn?: string;
    overrides?: Partial<Ports>;
  } = {},
) {
  const jsdom = new JSDOM(
    `<!doctype html><html data-partner-sign-in="${partnerSignIn}"><body>
      <div id="receiptDock"></div>
      <div id="kanban">
        <section class="kanban-column" data-column="on-deck">
          <button data-jump-phase="on-deck">On Deck</button>
          <button data-collapse-stage="on-deck">Collapse</button>
          <article class="kanban-card deal-row" data-id="deal-1" draggable="true" tabindex="0">
            <a class="card-open" href="/deals?deal=deal-1">Sample Dental Suite</a>
          </article>
          <article class="kanban-card" data-id="deal-locked" tabindex="0">
            <button class="card-open" type="button">Locked Deal</button>
          </article>
        </section>
        <section class="kanban-column" data-column="legal"></section>
      </div>
      <aside id="dealPane" hidden></aside>
      <div id="panelBody">
        <div id="workspace-activity">
          <div data-event-type="note">Note row</div>
          <div data-event-type="email">Email row</div>
        </div>
        <select id="timelineType"><option value="">All</option><option value="note">Note</option></select>
        <select id="detailOwner"><option value="joe">Joe</option><option value="dell">Dell</option></select>
        <form id="detailInactiveForm">
          <input name="reason" value="" />
          <span data-prospect-status></span>
          <button type="submit">Mark inactive</button>
        </form>
        <form id="detailUpdateForm">
          <textarea name="text" id="dealUpdate"></textarea>
          <textarea name="step" id="dealUpdateStep"></textarea>
          <button type="submit">Save</button>
        </form>
        <form id="overviewNoteForm">
          <textarea id="overviewNote"></textarea>
          <button type="submit">Save note</button>
        </form>
        <form id="detailAddDateForm">
          <input name="kind" value="closing" />
        </form>
      </div>
      <dialog id="dealActivityDialog"></dialog>
      <form id="completionForm">
        <input id="completionReason" value="Client ready" />
        <input id="completionClosedOn" value="2026-10-15" />
        <input id="completionWonValue" value="42000" />
        <input id="completionLostReason" value="" />
        <div id="completionErrors" hidden></div>
        <button id="completionConfirm" type="submit">Confirm</button>
      </form>
      <button id="retryHistory" type="button">Retry</button>
      <section id="oldToursRecovery" hidden>
        <p id="oldToursMoved" hidden></p>
        <button id="recoverTourDrafts" type="button" hidden>Recover</button>
        <p id="tourDraftStatus" hidden></p>
        <ul id="tourDraftDownloads" hidden></ul>
      </section>
    </body></html>`,
    { url },
  );
  t.after(() => jsdom.window.close());
  const { window } = jsdom;
  const { document } = window;
  const storageError = new window.DOMException("Storage is denied", "SecurityError");
  let storageReads = 0;
  if (deniedStorage) {
    Object.defineProperties(window, {
      localStorage: {
        get() {
          storageReads += 1;
          throw storageError;
        },
      },
      sessionStorage: {
        get() {
          storageReads += 1;
          throw storageError;
        },
      },
    });
  }
  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  const clipboard = { writeText: t.mock.fn(async (_text: string) => {}) };
  Object.defineProperty(window.navigator, "clipboard", { value: clipboard, configurable: true });
  const urlPort = {
    createObjectURL: (blob: Blob) => {
      const next = `blob:test/${createdUrls.length + 1}:${blob.size}`;
      createdUrls.push(next);
      return next;
    },
    revokeObjectURL: (href: string) => {
      revokedUrls.push(href);
    },
  };
  Object.defineProperty(window, "URL", { value: urlPort, configurable: true });
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const actionWindow = Object.assign(window, {
    CSS: { escape: (value: string) => value },
    innerWidth: 1024,
    innerHeight: 768,
  });

  // The fixture declares the concrete element type for every element id, matching pipeline.html.
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => required(document.getElementById(id)) as T;
  const requiredChild = <T extends Element = HTMLElement>(root: ParentNode, selector: string) =>
    required(root.querySelector<T>(selector));
  const requiredClosest = <T extends Element = HTMLElement>(node: Element, selector: string) =>
    required(node.closest<T>(selector));
  const field = (value: unknown, key: string): unknown =>
    typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;

  const state: Ports["state"] = {
    deals: new Map([[sampleDeal.id, { ...sampleDeal }]]),
    selfActor: "joe",
    view: "board",
    paneOn: false,
    parkedOpen: false,
    closedOpen: false,
    boardFolds: new Set(),
    list: { folds: new Set(), parkedOpen: false },
    lifted: null,
    target: null,
    panelDeal: "deal-1",
    panelDetail: { deal: { ...sampleDeal }, next_deal_saves: true },
    intent: null,
    nextDealSaves: true,
    boardFromEngine: false,
    boardRead: false,
  };
  const tabs = { current: "overview", pending: null, timelineType: "" };

  const client: Client = {
    getDeal: t.mock.fn(async () => ({
      deal: {
        client_id: "client-1",
        prospect_engagement_status: "inactive",
        client_version: 4,
      },
    })),
    setProspectEngagementStatus: t.mock.fn(async () => ({ status: "ok", version: 4 })),
  };

  const boardSync = {
    status: t.mock.fn(() => ({ board_health: "ok" as const })),
    requestRefresh: t.mock.fn(),
    refreshBoard: t.mock.fn(async () => {}),
  };

  const toasts: Array<{ message: string; options?: { error?: boolean } | undefined }> = [];
  const announcements: string[] = [];
  const calls: Array<[string, ...unknown[]]> = [];
  const track =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
    };

  const itemSheetOpen = t.mock.fn();
  const mountDealItemSheet = t.mock.fn((options: Parameters<Ports["mountDealItemSheet"]>[0]) => {
    calls.push(["mountDealItemSheet", options]);
    return { open: itemSheetOpen };
  });

  const confirmLocalWrite = t.mock.fn<Ports["confirmLocalWrite"]>();
  const recordFieldReceipt = t.mock.fn<Ports["recordFieldReceipt"]>();
  const reconcileFieldWrite = t.mock.fn<Ports["reconcileFieldWrite"]>(async () => {});
  const reconcileOperation = t.mock.fn<Ports["reconcileOperation"]>();
  const renderBoard = t.mock.fn<Ports["renderBoard"]>();
  const renderPendingWrites = t.mock.fn<Ports["renderPendingWrites"]>();
  const loadBoard = t.mock.fn<Ports["loadBoard"]>(async () => {});
  const refreshPanel = t.mock.fn<Ports["refreshPanel"]>(async () => true);
  const closeWorkspace = t.mock.fn<Ports["closeWorkspace"]>(async () => {});
  const openWorkspace = t.mock.fn<Ports["openWorkspace"]>(async () => {});
  const openCompletion = t.mock.fn<Ports["openCompletion"]>();
  const closeCompletion = t.mock.fn<Ports["closeCompletion"]>();
  const runMove = t.mock.fn<Ports["runMove"]>(async () => ({ ok: true, errors: [], reload: false }));
  const runFollowUp = t.mock.fn<Ports["runFollowUp"]>(async () => ({ status: "ok" }));
  const ensureArchiveCohort = t.mock.fn<Ports["ensureArchiveCohort"]>(async () => {});
  const saveBoardFold = t.mock.fn<Ports["saveBoardFold"]>();
  const saveDealListPreferences = t.mock.fn<Ports["saveDealListPreferences"]>();
  const jumpToPhase = t.mock.fn<Ports["jumpToPhase"]>();
  const selectCard = t.mock.fn<Ports["selectCard"]>();
  const showWorkflowTodo = t.mock.fn<Ports["showWorkflowTodo"]>(async () => {});
  const askPathMove = t.mock.fn<Ports["askPathMove"]>();
  const closePathQuestion = t.mock.fn<Ports["closePathQuestion"]>();
  const movePathPhase = t.mock.fn<Ports["movePathPhase"]>(async () => {});
  const decideSuggestion = t.mock.fn<Ports["decideSuggestion"]>(async () => {});
  const addCriticalDate = t.mock.fn<Ports["addCriticalDate"]>(async () => {});
  const saveActivityNote = t.mock.fn<Ports["saveActivityNote"]>(async () => {});
  const saveUpdate = t.mock.fn<Ports["saveUpdate"]>(async () => {});
  const writeActivityNoteDraft = t.mock.fn<Ports["writeActivityNoteDraft"]>();
  const writeUpdateDraft = t.mock.fn<Ports["writeUpdateDraft"]>();
  const copyClientLink = t.mock.fn<Ports["copyClientLink"]>();
  const readPanelDetail = t.mock.fn<Ports["readPanelDetail"]>(async () => ({ deal: sampleDeal }));
  const applyBoardSnapshot = t.mock.fn<Ports["applyBoardSnapshot"]>();
  const sendFieldWrite = t.mock.fn<Ports["sendFieldWrite"]>(async (_id, _field, value) =>
    fieldWriteResult({ request: { idempotency_key: "key-1", value } }),
  );
  const showActivityItem = t.mock.fn<(id: string | null) => void>();
  const setSuggestionEdit = t.mock.fn<(form: HTMLFormElement | null, open: boolean) => void>();
  const closeSuggestionEdit = t.mock.fn<(form: HTMLFormElement) => void>();

  const ports: Ports = {
    window: actionWindow,
    $,
    field,
    requiredChild,
    requiredClosest,
    state,
    tabs,
    requireClient: () => client,
    requireBoardSync: () => boardSync,
    getCommandState: () => ({}),
    getPrivateSession: () => null,
    boardSnapshotStore: () => undefined,
    pageRelease: () => "rel-1",
    applyBoardSnapshot,
    sendFieldWrite,
    confirmLocalWrite,
    recordFieldReceipt,
    reconcileFieldWrite,
    reconcileOperation,
    renderBoard,
    renderPendingWrites,
    loadBoard,
    refreshPanel,
    closeWorkspace,
    openWorkspace,
    openCompletion,
    closeCompletion,
    chosenOutcome: () => "won",
    runMove,
    runFollowUp,
    ensureArchiveCohort,
    saveBoardFold,
    saveDealListPreferences,
    jumpToPhase,
    selectCard,
    showWorkflowTodo,
    suggestions: {
      setSuggestionEdit,
      closeSuggestionEdit,
    },
    askPathMove,
    closePathQuestion,
    movePathPhase,
    decideSuggestion,
    addCriticalDate,
    saveActivityNote,
    saveUpdate,
    writeActivityNoteDraft,
    writeUpdateDraft,
    activityPane: {
      hasOpenItem: () => false,
      showActivityItem,
    },
    copyClientLink,
    readPanelDetail,
    mountDealItemSheet,
    hasTourDrafts: () => {
      try {
        return ["doctorcre-tour-day-session-v1", TOUR_DRAFT_KEYS.route, TOUR_DRAFT_KEYS.other].some(
          (name) => window.sessionStorage.getItem(name) !== null,
        );
      } catch {
        return false;
      }
    },
    legacyTourDraftScope: (actor) => {
      try {
        const saved: unknown = JSON.parse(window.sessionStorage.getItem("doctorcre-tour-day-session-v1") ?? "null");
        const scope = field(saved, "scope");
        return actor && field(saved, "userRef") === actor && typeof scope === "string" && /^[a-f0-9]{64}$/.test(scope)
          ? scope
          : null;
      } catch {
        return null;
      }
    },
    loadDayStore: async () => ({
      createDayStore: () => ({
        list: async () => [],
        close: async () => {},
      }),
    }),
    announce: (text) => announcements.push(text),
    showToast: (message, options) => toasts.push({ message, options }),
    reportDealFailure: track("reportDealFailure"),
    reportDealStorageFailure: track("reportDealStorageFailure"),
    ...overrides,
  };

  const controller = createDealBoardActionsController(ports);
  return {
    window: actionWindow,
    document,
    $,
    state,
    tabs,
    client,
    boardSync,
    toasts,
    announcements,
    calls,
    createdUrls,
    revokedUrls,
    clipboard,
    itemSheetOpen,
    mountDealItemSheet,
    mocks: {
      confirmLocalWrite,
      recordFieldReceipt,
      reconcileFieldWrite,
      reconcileOperation,
      renderBoard,
      renderPendingWrites,
      loadBoard,
      refreshPanel,
      closeWorkspace,
      openWorkspace,
      openCompletion,
      closeCompletion,
      runMove,
      runFollowUp,
      ensureArchiveCohort,
      saveBoardFold,
      saveDealListPreferences,
      jumpToPhase,
      selectCard,
      showWorkflowTodo,
      askPathMove,
      closePathQuestion,
      movePathPhase,
      decideSuggestion,
      addCriticalDate,
      saveActivityNote,
      saveUpdate,
      writeActivityNoteDraft,
      writeUpdateDraft,
      copyClientLink,
      readPanelDetail,
      applyBoardSnapshot,
      sendFieldWrite,
      showActivityItem,
      setSuggestionEdit,
      closeSuggestionEdit,
    },
    controller,
    getStorageReads: () => storageReads,
  };
}

test("initializing the controller never touches storage eagerly even when storage is denied", (t) => {
  const ctx = fixture(t, { deniedStorage: true });
  assert.equal(ctx.getStorageReads(), 0);
  ctx.controller.mountTourDraftRecovery();
  assert.equal(ctx.controller.savedTourWrite(TOUR_DRAFT_KEYS.route, "a".repeat(64)), null);
  assert.ok(ctx.calls.some(([name, op]) => name === "reportDealStorageFailure" && op === "read saved tour draft"));
});

test("setOperatingState confirms local write, handles version conflict, and reports failures", async (t) => {
  const ctx = fixture(t);
  await ctx.controller.setOperatingState("deal-1", { state: "parked", reason: "client_paused", note: "Wait" });
  assert.equal(ctx.mocks.confirmLocalWrite.mock.callCount(), 1);
  assert.equal(ctx.mocks.closeWorkspace.mock.callCount(), 1);
  assert.equal(ctx.toasts[0]?.message, "Deal parked");
  assert.equal(ctx.mocks.renderPendingWrites.mock.callCount(), 1);

  const conflict = fixture(t, {
    overrides: {
      sendFieldWrite: t.mock.fn(async () =>
        fieldWriteResult({
          status: "conflict",
          code: "version_conflict",
          request: { idempotency_key: "key-1", seen_change_id: 5 },
        }),
      ),
    },
  });
  await conflict.controller.setOperatingState("deal-1", { state: "active" });
  assert.equal(conflict.mocks.recordFieldReceipt.mock.callCount(), 1);
  assert.equal(conflict.toasts.length, 0);

  const failed = fixture(t, {
    overrides: {
      sendFieldWrite: t.mock.fn(async () =>
        fieldWriteResult({
          status: "failed",
          reason: "server_error",
        }),
      ),
    },
  });
  await failed.controller.setOperatingState("deal-1", { state: "active" });
  assert.equal(failed.toasts[0]?.options?.error, true);
  assert.equal(failed.boardSync.requestRefresh.mock.callCount(), 1);
});

test("beginMove, toggleStage, and moveCardByKey handle board moves, folds, and keyboard navigation", (t) => {
  const ctx = fixture(t);
  ctx.state.lifted = "deal-1";
  ctx.state.target = "legal";
  ctx.controller.beginMove("deal-1", "legal", undefined, { wonOrLost: true });
  assert.equal(ctx.state.lifted, null);
  assert.equal(ctx.state.target, null);
  assert.equal(ctx.mocks.openCompletion.mock.callCount(), 1);
  assert.match(ctx.announcements[0] ?? "", /Reviewing Sample Dental Suite/);

  // Same-column move produces no intent and re-renders board without opening completion.
  ctx.controller.beginMove("deal-1", "pending");
  assert.equal(ctx.mocks.openCompletion.mock.callCount(), 1);
  assert.equal(ctx.mocks.renderBoard.mock.callCount(), 1);

  // toggleStage covers parked, closed, board folds, and list folds.
  ctx.controller.toggleStage("parked");
  assert.equal(ctx.state.parkedOpen, true);
  ctx.controller.toggleStage("closed");
  assert.equal(ctx.state.closedOpen, true);
  assert.equal(ctx.mocks.ensureArchiveCohort.mock.callCount(), 1);
  ctx.controller.toggleStage("pending");
  assert.equal(ctx.state.boardFolds.has("pending"), true);
  assert.equal(ctx.mocks.saveBoardFold.mock.callCount(), 1);
  ctx.state.view = "list";
  ctx.controller.toggleStage("parked");
  assert.equal(ctx.state.list.parkedOpen, true);
  ctx.controller.toggleStage("legal");
  assert.equal(ctx.state.list.folds.has("legal"), true);
  assert.equal(ctx.mocks.saveDealListPreferences.mock.callCount(), 2);

  // Keyboard navigation: Enter lifts, ArrowRight moves target, Escape cancels, Enter drops.
  const deal = required(ctx.state.deals.get("deal-1"));
  const key = (k: string) => new ctx.window.KeyboardEvent("keydown", { key: k, cancelable: true });
  ctx.controller.moveCardByKey(key("Enter"), "deal-1", deal);
  assert.equal(ctx.state.lifted, "deal-1");
  assert.equal(ctx.state.target, "pending");
  ctx.controller.moveCardByKey(key("ArrowRight"), "deal-1", deal);
  assert.notEqual(ctx.state.target, "pending");
  const movedTarget = ctx.state.target;
  ctx.controller.moveCardByKey(key("Escape"), "deal-1", deal);
  assert.equal(ctx.state.lifted, null);
  assert.equal(ctx.state.target, null);

  ctx.controller.moveCardByKey(key(" "), "deal-1", deal);
  ctx.controller.moveCardByKey(key("ArrowRight"), "deal-1", deal);
  assert.equal(ctx.state.target, movedTarget);
  ctx.controller.moveCardByKey(key("Enter"), "deal-1", deal);
  assert.equal(ctx.mocks.openCompletion.mock.callCount(), 2);
});

test("wireBoard dispatches jump, collapse, keyboard shortcuts, and double-click opening", (t) => {
  const ctx = fixture(t);
  ctx.controller.wireBoard();

  required(ctx.document.querySelector<HTMLButtonElement>("[data-jump-phase]")).click();
  assert.equal(ctx.mocks.jumpToPhase.mock.callCount(), 1);

  required(ctx.document.querySelector<HTMLButtonElement>("[data-collapse-stage]")).click();
  assert.equal(ctx.state.boardFolds.has("on-deck"), true);

  // Double-click opens workspace when reading pane is enabled.
  ctx.state.paneOn = true;
  const card = required(ctx.document.querySelector<HTMLElement>('.kanban-card[data-id="deal-1"]'));
  card.dispatchEvent(new ctx.window.MouseEvent("dblclick", { bubbles: true }));
  assert.equal(ctx.mocks.openWorkspace.mock.callCount(), 1);

  // Non-draggable card opens workspace on Enter.
  const locked = required(ctx.document.querySelector<HTMLElement>('.kanban-card[data-id="deal-locked"]'));
  locked.dispatchEvent(new ctx.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  assert.equal(ctx.mocks.openWorkspace.mock.callCount(), 2);

  // Lifted card suppresses j/k navigation keys.
  ctx.state.lifted = "deal-1";
  const jEvent = new ctx.window.KeyboardEvent("keydown", { key: "j", bubbles: true, cancelable: true });
  card.dispatchEvent(jEvent);
  assert.equal(jEvent.defaultPrevented, true);
});

test("markProspectInactive, decideCriticalDate, askDate, and parkFromForm drive form actions", async (t) => {
  const ctx = fixture(t);
  const inactiveForm = ctx.$<HTMLFormElement>("detailInactiveForm");
  await ctx.controller.markProspectInactive(inactiveForm, "deal-1", "Timing shifted");
  assert.equal(ctx.boardSync.refreshBoard.mock.callCount(), 1);
  assert.equal(ctx.mocks.closeWorkspace.mock.callCount(), 1);
  assert.equal(ctx.toasts[0]?.message, "Prospect returned to Leads");

  // decideCriticalDate rejects missing reason for resolution, accepts confirm and valid resolve.
  const dateForm = ctx.document.createElement("form");
  dateForm.dataset.dateDecision = "cd-1";
  dateForm.dataset.proposal = "true";
  dateForm.innerHTML = `<div class="date-actions"><button type="button" data-date-ask="dropped">Drop</button></div><input name="reason" value="" />`;
  ctx.document.body.append(dateForm);
  const askButton = required(dateForm.querySelector<HTMLButtonElement>("[data-date-ask]"));
  ctx.controller.askDate(askButton);
  assert.equal(ctx.document.activeElement, dateForm.querySelector('[name="reason"]'));

  const blocked = await ctx.controller.decideCriticalDate(
    dateForm,
    new ctx.window.FormData(dateForm),
    "deal-1",
    "dropped",
  );
  assert.equal(blocked, true);
  assert.equal(ctx.toasts.at(-1)?.options?.error, true);

  const reasonInput = required(dateForm.querySelector<HTMLInputElement>('[name="reason"]'));
  reasonInput.value = "Superseded by new lease";
  const resolved = await ctx.controller.decideCriticalDate(
    dateForm,
    new ctx.window.FormData(dateForm),
    "deal-1",
    "dropped",
  );
  assert.equal(resolved, false);
  assert.equal(ctx.mocks.runFollowUp.mock.callCount(), 1);
  const callArgs = required(ctx.mocks.runFollowUp.mock.calls[0]).arguments;
  assert.equal(callArgs[0], "critical-date:deal-1:cd-1");
  assert.equal(callArgs[1].verb, "resolve-critical-date");
  assert.equal(callArgs[1].args.expected_status, "proposed");

  // parkFromForm handles dialog close + validated parking reason and legacy fallback.
  const parkDialog = ctx.document.createElement("dialog");
  parkDialog.open = true;
  const parkForm = ctx.document.createElement("form");
  parkForm.id = "detailParkForm";
  parkForm.innerHTML = `<input name="reason" value="other" /><input name="note" value="  Waiting on financing  " />`;
  parkDialog.append(parkForm);
  ctx.document.body.append(parkDialog);
  await ctx.controller.parkFromForm(parkForm, new ctx.window.FormData(parkForm), "deal-1");
  assert.equal(parkDialog.open, false);
  assert.equal(ctx.mocks.sendFieldWrite.mock.callCount(), 1);
  assert.deepEqual(required(ctx.mocks.sendFieldWrite.mock.calls[0]).arguments.slice(0, 3), [
    "deal-1",
    "operating_state",
    { state: "parked", reason: "other", note: "Waiting on financing" },
  ]);
});

test("panel input, change, submit, completion form, and Escape handlers enforce contract", async (t) => {
  const ctx = fixture(t);

  // Input drafts for note and update fields.
  const targeted = (type: string, target: EventTarget) => {
    const event = new ctx.window.Event(type);
    Object.defineProperty(event, "target", { value: target });
    return event;
  };
  const noteInput = ctx.$<HTMLTextAreaElement>("overviewNote");
  noteInput.value = "Draft note";
  ctx.controller.handlePanelInput(targeted("input", noteInput));
  assert.equal(ctx.mocks.writeActivityNoteDraft.mock.callCount(), 1);
  const updateText = ctx.$<HTMLTextAreaElement>("dealUpdate");
  updateText.value = "Draft update";
  ctx.controller.handlePanelInput(targeted("input", updateText));
  assert.equal(ctx.mocks.writeUpdateDraft.mock.callCount(), 1);

  // Change handler filters timeline rows and writes owner changes.
  const timelineSelect = ctx.$<HTMLSelectElement>("timelineType");
  timelineSelect.value = "note";
  await ctx.controller.handlePanelChange(targeted("change", timelineSelect));
  assert.equal(ctx.tabs.timelineType, "note");
  const emailRow = required(ctx.document.querySelector<HTMLElement>('[data-event-type="email"]'));
  assert.equal(emailRow.hidden, true);

  const ownerSelect = ctx.$<HTMLSelectElement>("detailOwner");
  ownerSelect.value = "dell";
  await ctx.controller.handlePanelChange(targeted("change", ownerSelect));
  assert.equal(ctx.mocks.sendFieldWrite.mock.callCount(), 1);
  assert.equal(ctx.mocks.confirmLocalWrite.mock.callCount(), 1);

  // Panel submit dispatches addCriticalDate, saveActivityNote, and saveUpdate.
  const makeSubmit = (target: HTMLFormElement) => {
    const event = new ctx.window.Event("submit", { cancelable: true });
    Object.defineProperty(event, "target", { value: target });
    // JSDOM does not ship SubmitEvent; the handler reads preventDefault, target, and submitter.
    return event as SubmitEvent;
  };
  await ctx.controller.handlePanelSubmit(makeSubmit(ctx.$<HTMLFormElement>("detailAddDateForm")));
  assert.equal(ctx.mocks.addCriticalDate.mock.callCount(), 1);
  await ctx.controller.handlePanelSubmit(makeSubmit(ctx.$<HTMLFormElement>("overviewNoteForm")));
  assert.equal(ctx.mocks.saveActivityNote.mock.callCount(), 1);
  await ctx.controller.handlePanelSubmit(makeSubmit(ctx.$<HTMLFormElement>("detailUpdateForm")));
  assert.equal(ctx.mocks.saveUpdate.mock.callCount(), 1);

  // Completion form displays errors and closes on clean move.
  ctx.state.intent = {
    deal: "deal-1",
    name: "Sample Dental Suite",
    field: "phase",
    value: "Legal",
    from: "On Deck",
    from_label: "On Deck",
    to: "legal",
    to_label: "Legal",
  };
  await ctx.controller.submitCompletionForm(makeSubmit(ctx.$<HTMLFormElement>("completionForm")));
  assert.equal(ctx.mocks.closeCompletion.mock.callCount(), 1);
  assert.equal(ctx.mocks.refreshPanel.mock.callCount(), 1);

  const errorCtx = fixture(t, {
    overrides: {
      runMove: t.mock.fn(async () => ({ ok: false, errors: ["Closed date is required."], reload: false })),
    },
  });
  errorCtx.state.intent = ctx.state.intent;
  await errorCtx.controller.submitCompletionForm(makeSubmit(errorCtx.$<HTMLFormElement>("completionForm")));
  assert.equal(errorCtx.$("completionErrors").hidden, false);
  assert.equal(errorCtx.$("completionErrors").textContent, "Closed date is required.");

  // Escape closes an open deal-path-more popover first.
  const more = ctx.document.createElement("details");
  more.className = "deal-path-more";
  more.open = true;
  more.innerHTML = "<summary>More</summary>";
  ctx.$("panelBody").append(more);
  ctx.controller.handleDocumentEscape(new ctx.window.KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
  assert.equal(more.open, false);
});

test("card click dispatch helpers, positionPathList, dock, snapshot paint, and item sheet work together", async (t) => {
  const ctx = fixture(t);

  // positionPathList clamps panel geometry to viewport.
  const tile = ctx.document.createElement("div");
  tile.className = "deal-path-tile";
  tile.getBoundingClientRect = () => ({
    x: 900,
    y: 120,
    left: 900,
    top: 120,
    right: 1080,
    bottom: 160,
    width: 180,
    height: 40,
    toJSON: () => ({}),
  });
  const more = ctx.document.createElement("details");
  const panel = ctx.document.createElement("div");
  panel.className = "deal-path-list-panel";
  more.append(panel);
  tile.append(more);
  ctx.document.body.append(tile);
  ctx.controller.positionPathList(more);
  assert.equal(panel.style.top, "160px");
  assert.equal(panel.style.width, "220px");
  assert.equal(panel.style.left, "804px");
  assert.equal(panel.style.maxHeight, "608px");

  // copyClientLinkClick
  const copyBtn = ctx.document.createElement("button");
  copyBtn.dataset.copyClientLink = "https://portal.example.test/1";
  assert.equal(ctx.controller.copyClientLinkClick(copyBtn), true);
  assert.equal(ctx.mocks.copyClientLink.mock.callCount(), 1);

  // dealRecordClick dispatches workflow-todo, deal-item, edit-suggestion, revive, path-phase, path-cancel.
  const todo = ctx.document.createElement("button");
  todo.dataset.workflowTodo = "todo-1";
  assert.equal(ctx.controller.dealRecordClick(todo), true);
  assert.equal(ctx.mocks.showWorkflowTodo.mock.callCount(), 1);

  const itemBtn = ctx.document.createElement("button");
  itemBtn.dataset.dealItem = "item-9";
  itemBtn.dataset.itemDeal = "deal-1";
  assert.equal(ctx.controller.dealRecordClick(itemBtn), true);
  assert.equal(ctx.mountDealItemSheet.mock.callCount(), 1);
  assert.equal(ctx.itemSheetOpen.mock.callCount(), 1);

  const pathCancel = ctx.document.createElement("button");
  pathCancel.dataset.pathCancel = "";
  assert.equal(ctx.controller.dealRecordClick(pathCancel), true);
  assert.equal(ctx.mocks.closePathQuestion.mock.callCount(), 1);

  // boardCardPick selects only when pane is visible and click is pointer-driven.
  const card = required(ctx.document.querySelector<HTMLElement>('.kanban-card[data-id="deal-1"]'));
  assert.equal(ctx.controller.boardCardPick(new ctx.window.MouseEvent("click", { detail: 1 }), card), false);
  ctx.$("dealPane").hidden = false;
  assert.equal(ctx.controller.boardCardPick(new ctx.window.MouseEvent("click", { detail: 0 }), card), false);
  assert.equal(ctx.controller.boardCardPick(new ctx.window.MouseEvent("click", { detail: 1 }), card), true);
  assert.equal(ctx.mocks.selectCard.mock.callCount(), 1);

  // dealWriteClick and dealOpenClick
  const openBtn = ctx.document.createElement("button");
  openBtn.dataset.open = "deal-1";
  assert.equal(ctx.controller.dealWriteClick(openBtn), true);
  const retryBtn = ctx.document.createElement("button");
  retryBtn.dataset.retryWrite = "deal-1:owner";
  assert.equal(ctx.controller.dealWriteClick(retryBtn), true);
  assert.equal(ctx.mocks.reconcileFieldWrite.mock.callCount(), 1);

  ctx.controller.dealOpenClick(card);
  assert.equal(ctx.mocks.openWorkspace.mock.callCount(), 2);

  // mountDock records and forgets entries.
  ctx.controller.mountDock();
  ctx.controller.recordCommand("op-1", { summary: "Move deal", state: "unknown", request: { idempotency_key: "k-1" } });
  assert.equal(ctx.controller.dockEntries().size, 1);
  ctx.controller.forgetCommand("op-1");
  assert.equal(ctx.controller.dockEntries().size, 0);

  // reloadHistoryCohort reloads failed board or archive cohort when viewing closed/lost.
  ctx.state.view = "closed";
  await ctx.controller.reloadHistoryCohort();
  assert.equal(ctx.mocks.ensureArchiveCohort.mock.callCount(), 1);

  // paintBoardSnapshot verifies session and applies saved snapshot.
  const snapshotStore = {
    read: () =>
      JSON.stringify({
        actor: "joe",
        release: "rel-1",
        saved_at: Date.now(),
        deals: [sampleDeal],
      }),
    write: () => {},
  };
  const snapCtx = fixture(t, {
    overrides: {
      getPrivateSession: () => ({
        revoked: false,
        verify: async () => ({ actor: { slug: "joe" }, csrf_token: "tok", expires_at: 0 }),
      }),
      boardSnapshotStore: () => snapshotStore,
    },
  });
  await snapCtx.controller.paintBoardSnapshot();
  assert.equal(snapCtx.mocks.applyBoardSnapshot.mock.callCount(), 1);
});

test("saved tour draft recovery extracts session drafts and IndexedDB recordings and handles errors", async (t) => {
  const scope = "a".repeat(64);
  const audioBlob = new Blob(["audio-bytes"], { type: "audio/webm;codecs=opus" });
  const closedStores: number[] = [];
  const ctx = fixture(t, {
    url: "https://example.test/deals?tours-moved=1",
    overrides: {
      getPrivateSession: () => ({
        revoked: false,
        verify: async () => ({ actor: { slug: "joe" }, csrf_token: "tok", expires_at: 0 }),
      }),
      loadDayStore: async () => ({
        createDayStore: () => ({
          list: async () => [{ audio: audioBlob, property_name: "Oak Plaza" }],
          close: async () => {
            closedStores.push(1);
          },
        }),
      }),
    },
  });

  ctx.window.sessionStorage.setItem("doctorcre-tour-day-session-v1", JSON.stringify({ userRef: "joe", scope }));
  ctx.window.sessionStorage.setItem(
    TOUR_DRAFT_KEYS.route,
    JSON.stringify({ sessionBinding: `sha256:${scope}`, create: { tour: "t1" } }),
  );
  ctx.window.sessionStorage.setItem(
    TOUR_DRAFT_KEYS.other,
    JSON.stringify({
      sessionBinding: `sha256:${scope}`,
      sheet: { draft: "Parking is tight" },
      action: { path: "/tours/1", body: { done: true } },
    }),
  );

  const result = await ctx.controller.readSavedTourDrafts(scope);
  assert.equal(result.recordingsUnavailable, false);
  assert.deepEqual(
    result.drafts.map(([label, filename]) => [label, filename]),
    [
      ["Download saved route draft", "tour-draft.json"],
      ["Download saved tour notes", "tour-notes.txt"],
      ["Download pending tour change", "tour-change.json"],
      ["Download tour recording 1 for Oak Plaza", "tour-recording-1.webm"],
    ],
  );
  assert.equal(closedStores.length, 1);

  // DOM recovery button reveals links and revokes blob URLs on pagehide.
  ctx.controller.mountTourDraftRecovery();
  await flushMicrotasks();
  const button = ctx.$<HTMLButtonElement>("recoverTourDrafts");
  assert.equal(button.hidden, false);
  button.click();
  await flushMicrotasks(8);
  assert.equal(ctx.$("tourDraftDownloads").querySelectorAll("a").length, 4);
  assert.equal(ctx.createdUrls.length, 4);
  ctx.window.dispatchEvent(new ctx.window.Event("pagehide"));
  assert.equal(ctx.revokedUrls.length, 4);

  // Broken day store reports recordingsUnavailable without throwing.
  const broken = fixture(t, {
    overrides: {
      loadDayStore: async () => {
        throw new Error("IndexedDB unavailable");
      },
    },
  });
  const brokenResult = await broken.controller.readSavedTourDrafts(scope);
  assert.equal(brokenResult.recordingsUnavailable, true);
});
