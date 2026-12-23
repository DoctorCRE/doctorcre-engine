import { bindCardQuickMenu } from "../card-quick-menu.ts";
import type * as ClientPortal from "../deal-client-portal.ts";
import type { DealViewMode } from "../deals-board-controls.tsx";
import { readBoardSnapshot } from "../deals-snapshot.ts";
import { dom } from "../dom.ts";
import { submitOnEnter } from "../keyboard-input.ts";
import { popover } from "../primitives/index.ts";
import { showScrollThumbs } from "../scroll-thumb.ts";
import { type BoardStatus, HEALTH } from "./board-sync.ts";
import { businessDay } from "./business-date.ts";
import { createCommandDock, type DockEntry } from "./command-dock.ts";
import { type CommandState, pendingCommand } from "./command-feedback.ts";
import type * as ItemSheet from "./deal-item-sheet.ts";
import { type createDealMoveController, fieldPatch, todayIso } from "./deal-move-controller.ts";
import { askDateReason } from "./deal-timeline.ts";
import { PROSPECT_PENDING } from "./deal-workspace-views.ts";
import { cellKey, fieldWriteMessage, type performFieldWrite } from "./field-write-reconciliation.ts";
import { isEngineDealDetail, PARKING_REASONS } from "./local-deals-model.ts";
import { TOUR_DRAFT_KEYS } from "./offline-tour-session.ts";
import {
  COLUMNS,
  columnBySlug,
  columnByValue,
  columnLabel,
  dealName,
  keyboardTarget,
  type MoveIntent,
  moveIntent,
  OPEN_COLUMNS,
} from "./pipeline-model.ts";
import type { SessionBoundary, TextDraft } from "./private-session.ts";
import { type EngagementClient, type EngagementRow, engagementWriterFor } from "./prospect-engagement.ts";

type QuickAction = ReturnType<Parameters<typeof bindCardQuickMenu>[1]["actions"]>[number];
type FieldWriteResult = Awaited<ReturnType<typeof performFieldWrite>>;
type MoveController = ReturnType<typeof createDealMoveController>;
type CommandDock = Pick<ReturnType<typeof createCommandDock>, "record" | "mount" | "render" | "forget"> &
  Partial<Pick<ReturnType<typeof createCommandDock>, "entries">>;
type TourSession = Pick<SessionBoundary, "revoked" | "verify">;
type SavedTourWrite = {
  create?: unknown;
  composer?: { tourId?: unknown; rows?: unknown; endpointDraft?: unknown };
  sheet?: { draft?: unknown };
  action?: { path?: unknown; body?: unknown };
};
type TourDraftFile = [label: string, filename: string, blob: Blob];

type BoardActionDeal = {
  id: string;
  name: string;
  phase?: string | null | undefined;
  seen?: number | undefined;
  client_id?: string | null | undefined;
  client_version?: number | undefined;
  operating_state?: string | null | undefined;
};
type BoardActionDetail<Deal extends BoardActionDeal> = {
  deal: Deal;
  next_deal_saves?: boolean | undefined;
  email_follow_ups?: unknown;
};
type BoardActionClient = EngagementClient & {
  getDeal(id: string): Promise<{
    deal: {
      client_id?: unknown;
      prospect_engagement_status?: unknown;
      client_version?: unknown;
    };
  }>;
};
type BoardActionState<Deal extends BoardActionDeal, Detail extends BoardActionDetail<Deal>> = {
  deals: Map<string, Deal>;
  selfActor: string | null;
  view: DealViewMode;
  paneOn: boolean;
  parkedOpen: boolean;
  closedOpen: boolean;
  boardFolds: Set<string>;
  list: { folds: Set<string>; parkedOpen: boolean };
  lifted: string | null;
  target: string | null;
  panelDeal: string | null;
  panelDetail: Detail | null;
  intent: MoveIntent | null;
  nextDealSaves: boolean;
  boardFromEngine: boolean;
  boardRead: boolean;
  paintDeferred?: boolean;
};
type BoardActionWindow = Pick<
  Window & typeof globalThis,
  | "document"
  | "location"
  | "navigator"
  | "innerWidth"
  | "innerHeight"
  | "addEventListener"
  | "sessionStorage"
  | "indexedDB"
  | "Element"
  | "Node"
  | "HTMLTextAreaElement"
  | "HTMLInputElement"
  | "HTMLSelectElement"
  | "HTMLFormElement"
  | "HTMLButtonElement"
  | "FormData"
> & {
  CSS: Pick<typeof CSS, "escape">;
  URL: Pick<typeof URL, "createObjectURL" | "revokeObjectURL">;
};
type BoardActionPorts<
  Deal extends BoardActionDeal,
  Detail extends BoardActionDetail<Deal>,
  Client extends BoardActionClient,
> = {
  window: BoardActionWindow;
  $<T extends HTMLElement = HTMLElement>(id: string): T;
  field(value: unknown, key: string): unknown;
  requiredChild<T extends Element = HTMLElement>(root: ParentNode, selector: string): T;
  requiredClosest<T extends Element = HTMLElement>(node: Element, selector: string): T;
  state: BoardActionState<Deal, Detail>;
  tabs: { current: string; pending: string | null; timelineType: string };
  requireClient(): Client;
  requireBoardSync(): {
    status(): Pick<BoardStatus, "board_health">;
    requestRefresh(reason: string): unknown;
    refreshBoard(options: { reason: string }): Promise<unknown>;
  };
  getCommandState(): CommandState;
  getPrivateSession(): TourSession | null;
  boardSnapshotStore(): TextDraft | undefined;
  pageRelease(): string;
  applyBoardSnapshot(board: ReturnType<typeof readBoardSnapshot>, meta: { ticket: { reason: string } }): void;
  sendFieldWrite(
    dealId: string,
    fieldName: string,
    value: unknown,
    extra?: Record<string, unknown> | null,
  ): Promise<FieldWriteResult>;
  confirmLocalWrite(dealId: string, patch: Readonly<Record<string, unknown>>): unknown;
  recordFieldReceipt: MoveController["recordFieldReceipt"];
  reconcileFieldWrite: MoveController["reconcileFieldWrite"];
  reconcileOperation: MoveController["reconcileOperation"];
  renderBoard(options?: { revealFocusedStage?: boolean }): void;
  renderPendingWrites(): void;
  loadBoard(options?: { force?: boolean }): Promise<unknown>;
  refreshPanel(options?: { changed?: boolean; fresh?: boolean }): Promise<boolean>;
  closeWorkspace(options?: { fromHistory?: boolean }): Promise<unknown>;
  openWorkspace(dealId: string, trigger?: Element | null): Promise<unknown>;
  openCompletion: MoveController["openCompletion"];
  closeCompletion: MoveController["closeCompletion"];
  chosenOutcome: MoveController["chosenOutcome"];
  runMove: MoveController["runMove"];
  runFollowUp: MoveController["runFollowUp"];
  ensureArchiveCohort(cohort: "closed" | "lost", options?: { force?: boolean }): Promise<unknown>;
  saveBoardFold(slug: string, folded: boolean): void;
  saveDealListPreferences(): void;
  jumpToPhase(board: HTMLElement, trigger: HTMLElement): void;
  selectCard(id: string): void;
  showWorkflowTodo(item: string, opener: HTMLElement): Promise<unknown>;
  suggestions: {
    setSuggestionEdit(form: HTMLFormElement | null, open: boolean): void;
    closeSuggestionEdit(form: HTMLFormElement): void;
  };
  askPathMove(button: HTMLElement): void;
  closePathQuestion(): void;
  movePathPhase(form: HTMLFormElement): Promise<unknown>;
  decideSuggestion(
    target: HTMLFormElement,
    form: FormData,
    id: string,
    proposal: string,
    choice: "accept" | "dismiss",
  ): Promise<unknown>;
  addCriticalDate(id: string, target: HTMLFormElement, form: FormData): Promise<unknown>;
  saveActivityNote(id: string, formId: string): Promise<unknown>;
  saveUpdate(id: string): Promise<unknown>;
  writeActivityNoteDraft(dealId: string, value: string): void;
  writeUpdateDraft(key: "text" | "step" | "cadence", value: string): void;
  activityPane: {
    hasOpenItem(): boolean;
    showActivityItem(id: string | null): void;
  };
  copyClientLink: typeof ClientPortal.copyClientLink;
  readPanelDetail(id: string): Promise<unknown>;
  mountDealItemSheet: typeof ItemSheet.mountDealItemSheet;
  hasTourDrafts(): boolean;
  legacyTourDraftScope(actor: string | null | undefined): string | null;
  loadDayStore(): Promise<{
    createDayStore(indexedDB: IDBFactory | undefined): {
      list(scope: string): Promise<readonly { audio?: unknown; property_name?: unknown }[]>;
      close(): Promise<void>;
    };
  }>;
  announce(text: string): void;
  showToast(message: string, options?: { error?: boolean }): void;
  reportDealFailure(operation: string, error: unknown): void;
  reportDealStorageFailure(operation: string, error: unknown): void;
};

export function createDealBoardActionsController<
  Deal extends BoardActionDeal,
  Detail extends BoardActionDetail<Deal>,
  Client extends BoardActionClient,
>({
  window,
  $,
  field,
  requiredChild,
  requiredClosest,
  state,
  tabs,
  requireClient,
  requireBoardSync,
  getCommandState,
  getPrivateSession,
  boardSnapshotStore,
  pageRelease,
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
  chosenOutcome,
  runMove,
  runFollowUp,
  ensureArchiveCohort,
  saveBoardFold,
  saveDealListPreferences,
  jumpToPhase,
  selectCard,
  showWorkflowTodo,
  suggestions,
  askPathMove,
  closePathQuestion,
  movePathPhase,
  decideSuggestion,
  addCriticalDate,
  saveActivityNote,
  saveUpdate,
  writeActivityNoteDraft,
  writeUpdateDraft,
  activityPane,
  copyClientLink,
  readPanelDetail,
  mountDealItemSheet,
  hasTourDrafts,
  legacyTourDraftScope,
  loadDayStore,
  announce,
  showToast,
  reportDealFailure,
  reportDealStorageFailure,
}: BoardActionPorts<Deal, Detail, Client>) {
  // Never read sessionStorage or localStorage here; denied-storage sessions must boot cleanly.
  const {
    document,
    location,
    Element,
    Node,
    HTMLTextAreaElement,
    HTMLInputElement,
    HTMLSelectElement,
    HTMLFormElement,
    HTMLButtonElement,
  } = window;
  const { el } = dom(document);
  const dealTitle = (deal: Deal) => dealName(deal.name);

  let dock: CommandDock = { record: () => {}, mount: () => {}, render: () => "", forget: () => {} };
  let itemSheet: ReturnType<typeof ItemSheet.mountDealItemSheet> | undefined;

  async function setOperatingState(id: string, value: Record<string, unknown>) {
    const result = await sendFieldWrite(id, "operating_state", value);
    if (result.status === "ok" && !result.superseded) {
      const accepted = result.request?.value;
      confirmLocalWrite(id, fieldPatch("operating_state", accepted));
      showToast(field(accepted, "state") === "active" ? "Deal revived" : "Deal parked");
      if (state.panelDeal === id) void closeWorkspace();
    } else if (result.code === "version_conflict" && Number.isSafeInteger(result.request?.seen_change_id)) {
      recordFieldReceipt(cellKey(id, "operating_state"), "Park or revive deal", "Operating state", result);
    } else {
      showToast(fieldWriteMessage(result, "Operating state") || "Change not confirmed", { error: true });
      requireBoardSync().requestRefresh("operating-state");
    }
    renderPendingWrites();
  }

  async function markProspectInactive(form: HTMLFormElement, id: string, reason: string) {
    const prospect = state.deals.get(id);
    const clientId = prospect?.client_id;
    if (!prospect || !reason || !clientId) return;
    const engagement = engagementWriterFor(requireClient());
    if (engagement.get(clientId, state.selfActor)?.sending) return;
    const status = engagement.get(clientId, state.selfActor)?.request.status || "inactive";
    requiredChild<HTMLButtonElement>(form, "button").disabled = true;
    try {
      await engagement(
        {
          client_id: clientId,
          // A prospect card always carries its client's version; the engine refuses a stale one.
          base_version: prospect.client_version as number,
          status: "inactive",
          reason,
          human_quote: reason,
          expected_actor: state.selfActor,
        },
        {
          readBack: async () => {
            const { deal } = await requireClient().getDeal(id);
            // The deal read carries its client's id, engagement status and version.
            return {
              client_id: deal.client_id,
              status: deal.prospect_engagement_status,
              version: deal.client_version,
            } as EngagementRow;
          },
        },
      );
      await requireBoardSync().refreshBoard({ reason: "prospect-inactive" });
      if (state.panelDeal === id) void closeWorkspace();
      showToast(status === "inactive" ? "Prospect returned to Leads" : "Prospect returned to the deal board");
    } catch (error) {
      await requireBoardSync().refreshBoard({ reason: "prospect-check" });
      if (state.panelDeal === id) await refreshPanel();
      if (field(error, "code") !== "unknown_outcome")
        showToast("Change unavailable. Refresh and try again.", { error: true });
    } finally {
      syncInactiveFormPending(id, engagement.get(clientId, state.selfActor));
    }
  }

  function syncInactiveFormPending(id: string, pending: { request: { reason?: unknown } } | undefined) {
    const current = $<HTMLFormElement>("detailInactiveForm");
    if (!current || state.panelDeal !== id) return;
    const button = requiredChild<HTMLButtonElement>(current, "button");
    button.disabled = false;
    button.textContent = pending ? "Check outcome" : "Mark inactive";
    const reasonInput = requiredChild<HTMLInputElement>(current, '[name="reason"]');
    reasonInput.readOnly = Boolean(pending);
    if (pending) reasonInput.value = String(pending.request.reason);
    requiredChild(current, "[data-prospect-status]").textContent = pending ? PROSPECT_PENDING : "";
  }

  function beginMove(
    dealId: string,
    toSlug: string | null | undefined,
    deal = state.deals.get(dealId),
    { wonOrLost = false }: { wonOrLost?: boolean } = {},
  ) {
    const intent = moveIntent(deal, toSlug);
    state.lifted = null;
    state.target = null;
    if (!intent) {
      renderBoard();
      return;
    }
    announce(`Reviewing ${intent.name} for ${intent.to_label}. Nothing has been saved yet.`);
    openCompletion({ ...intent, wonOrLost });
  }

  // A non-drag way to move a card (WCAG 2.5.7): choose the phase, then confirm it in the move dialog.
  function openMoveMenu(dealId: string, anchor: HTMLElement | null | undefined) {
    const deal = state.deals.get(dealId);
    if (!deal || !anchor) return;
    const here = columnByValue(deal.phase)?.slug;
    const menu = el(
      "div",
      { role: "menu", "aria-label": `Move ${dealTitle(deal)} to` },
      OPEN_COLUMNS.filter((column) => column.slug !== here).map((column) =>
        el(
          "button",
          { type: "button", class: "v2-menu-item", role: "menuitem", "data-move-to": column.slug },
          column.label,
        ),
      ),
    );
    const { close } = popover(anchor, menu, { align: "end" });
    menu.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const choice = target.closest<HTMLElement>("[data-move-to]");
      if (!choice) return;
      close();
      beginMove(dealId, choice.dataset.moveTo);
    });
    menu.querySelector("button")?.focus();
  }

  function toggleParked() {
    setParked(!(state.view === "list" ? state.list.parkedOpen : state.parkedOpen));
  }

  function setParked(open: boolean) {
    if (state.view === "list") {
      state.list.parkedOpen = open;
      saveDealListPreferences();
    } else state.parkedOpen = open;
    renderBoard();
  }

  function toggleStage(slug: string) {
    if (slug === "parked") {
      toggleParked();
      return;
    }
    if (slug === "closed") {
      state.closedOpen = !state.closedOpen;
      if (state.closedOpen) void ensureArchiveCohort("closed");
      renderBoard({ revealFocusedStage: true });
      return;
    }
    const list = state.view === "list";
    const folds = list ? state.list.folds : state.boardFolds;
    const folded = !folds.has(slug);
    if (folded) folds.add(slug);
    else folds.delete(slug);
    if (list) saveDealListPreferences();
    else saveBoardFold(slug, folded);
    renderBoard({ revealFocusedStage: true });
  }

  const focusCard = (id: string) =>
    document.querySelector<HTMLElement>(`.kanban-card[data-id="${window.CSS.escape(id)}"]`)?.focus();

  // A lifted card moves between columns with the arrow keys and drops with Enter; Escape puts it back.
  function moveCardByKey(event: KeyboardEvent, id: string, deal: Deal) {
    const here = columnByValue(deal.phase);
    if ((event.key === "Enter" || event.key === " ") && state.lifted !== id) {
      event.preventDefault();
      state.lifted = id;
      state.target = here ? here.slug : (COLUMNS[0]?.slug ?? null);
      announce(
        `${dealTitle(deal)} lifted from ${columnLabel(deal.phase)}. Use the arrow keys to choose a column, Enter to drop, Escape to cancel.`,
      );
      renderBoard();
      focusCard(id);
      return;
    }
    if (state.lifted !== id) return;
    if (event.key === "Escape") {
      event.preventDefault();
      state.lifted = null;
      state.target = null;
      announce(`Move cancelled. ${dealTitle(deal)} stays in ${columnLabel(deal.phase)}.`);
      renderBoard();
      focusCard(id);
      return;
    }
    const next = keyboardTarget(state.target, event.key, OPEN_COLUMNS);
    if (next) {
      event.preventDefault();
      state.target = next;
      announce(`${columnBySlug(next)?.label} selected. Enter drops ${dealTitle(deal)} here.`);
      renderBoard();
      focusCard(id);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      beginMove(id, state.target);
    }
  }

  function wireBoardQuickMenu(board: HTMLElement) {
    // Right-click or long-press on a card offers that card's own controls.
    const quickControls: [string, string][] = [
      ["Open", ".card-open"],
      ["Revive", "[data-revive]"],
      ["Undo", "[data-undo-phase]"],
      ["Client portal", "[data-open-client-website]"],
    ];
    bindCardQuickMenu(board, {
      card: ".kanban-card",
      name: (card) => card.querySelector(".card-open")?.textContent?.trim() || "",
      actions: (card) => {
        const actions = (card.classList.contains("deal-row") ? quickControls : quickControls.slice(0, 1))
          .map(([label, selector]) => ({ label, control: card.querySelector<HTMLElement>(selector) }))
          .filter(
            (action): action is QuickAction =>
              Boolean(action.control) && action.control?.getAttribute("aria-disabled") !== "true",
          );
        const open = card.querySelector<HTMLElement>(".card-open");
        if (card.draggable && open)
          actions.push({ label: "Move phase", control: open, run: () => openMoveMenu(String(card.dataset.id), card) });
        return actions;
      },
    });
    board.addEventListener("dblclick", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const card = target.closest<HTMLElement>(".kanban-card");
      if (card?.dataset.id && state.paneOn && !target.closest("a, input, select"))
        void openWorkspace(card.dataset.id, card);
    });
    board.addEventListener("quickmenuclose", () => {
      // eslint-disable-next-line no-restricted-syntax -- 1 deferred board paint after the quick menu closes, only when paintDeferred is set; 0 HTTP reads.
      if (state.paintDeferred) setTimeout(renderBoard);
    });
  }

  function wireBoardDrag(board: HTMLElement) {
    // Columns end after their cards, so the board's empty space below a column still drops into that column.
    const dropLane = '.kanban-column[data-column]:not([data-column="closed"], [data-column="parked"])';
    const dragColumn = ({ target, clientX }: DragEvent) => {
      if (!(target instanceof Element)) return null;
      if (target !== board)
        return target.closest(".kanban-column[data-column]")?.closest<HTMLElement>(dropLane) ?? null;
      return (
        [...board.querySelectorAll<HTMLElement>(`:scope > ${dropLane}`)].find((column) => {
          const box = column.getBoundingClientRect();
          return clientX >= box.left && clientX <= box.right;
        }) ?? null
      );
    };
    const markDropColumn = (active: HTMLElement | null) => {
      for (const column of board.querySelectorAll(".kanban-column[data-drop]")) {
        if (column !== active) column.removeAttribute("data-drop");
      }
      if (active) active.dataset.drop = "true";
    };
    board.addEventListener("dragstart", (event) => {
      const card = event.target instanceof Element ? event.target.closest<HTMLElement>(".kanban-card") : null;
      if (!card?.dataset.id || !event.dataTransfer) return;
      card.dataset.dragging = "true";
      event.dataTransfer.setData("text/plain", card.dataset.id);
      event.dataTransfer.effectAllowed = "move";
    });
    board.addEventListener("dragend", () => {
      board.querySelectorAll('[data-dragging="true"]').forEach((card) => {
        card.removeAttribute("data-dragging");
      });
      markDropColumn(null);
      state.target = null;
      renderBoard();
    });
    board.addEventListener("dragenter", (event) => {
      const column = dragColumn(event);
      if (!column) return;
      event.preventDefault();
      markDropColumn(column);
    });
    board.addEventListener("dragover", (event) => {
      const column = dragColumn(event);
      if (!column) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      markDropColumn(column);
    });
    board.addEventListener("dragleave", (event) => {
      const column = dragColumn(event);
      if (!column || (event.relatedTarget instanceof Node && column.contains(event.relatedTarget))) return;
      column.removeAttribute("data-drop");
    });
    board.addEventListener("drop", (event) => {
      const column = dragColumn(event);
      if (!column) return;
      event.preventDefault();
      markDropColumn(null);
      beginMove(event.dataTransfer?.getData("text/plain") ?? "", column.dataset.column);
    });
  }

  function wireBoardKeyboard(board: HTMLElement) {
    board.addEventListener("keydown", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const card = target.closest<HTMLElement>(".kanban-card");
      const id = card?.dataset.id;
      if (!card || !id) return;
      // A lifted card keeps focus, even from its own controls: j/k would leave the lift and its target column behind.
      if ((event.key === "j" || event.key === "k") && state.lifted && state.lifted === id) {
        event.preventDefault();
        return;
      }
      if (target.closest("button,input,select,a,summary,.deal-vendors")) return;
      if (!card.draggable) {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          void openWorkspace(id, card);
        }
        return;
      }
      const deal = state.deals.get(id);
      if (deal) moveCardByKey(event, id, deal);
    });
  }

  function wireBoard() {
    const board = $("kanban");
    if (!board) return;
    showScrollThumbs(board, ".kanban, .kanban-column, #prospectsCards");

    board.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const jump = target.closest<HTMLElement>("[data-jump-phase]");
      if (jump) {
        jumpToPhase(board, jump);
        return;
      }
      const toggle = target.closest<HTMLElement>("[data-collapse-stage]");
      if (!toggle) return;
      toggleStage(toggle.dataset.collapseStage ?? "");
    });

    board.addEventListener("pointerdown", (event) => {
      if (event.target instanceof Element && event.target.closest(".kanban-card")) board.dataset.pressed = "true";
    });
    const release = () => {
      if (board.dataset.pressed !== "true") return;
      delete board.dataset.pressed;
      // eslint-disable-next-line no-restricted-syntax -- 1 deferred board paint after pointer release, only when paintDeferred is set; 0 HTTP reads.
      if (state.paintDeferred) setTimeout(renderBoard);
    };
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);

    wireBoardQuickMenu(board);
    wireBoardDrag(board);
    wireBoardKeyboard(board);
  }

  function positionPathList(more: Element) {
    const panel = requiredChild(more, ".deal-path-list-panel");
    const tile = requiredClosest(more, ".deal-path-tile").getBoundingClientRect();
    const width = Math.min(window.innerWidth, Math.max(tile.width, 220));
    Object.assign(panel.style, {
      top: `${tile.bottom}px`,
      left: `${Math.max(0, Math.min(tile.left, window.innerWidth - width))}px`,
      width: `${width}px`,
      maxHeight: `${Math.max(0, window.innerHeight - tile.bottom)}px`,
    });
  }

  function copyClientLinkClick(target: Element) {
    const copyLink = target.closest<HTMLButtonElement>("button[data-copy-client-link]");
    if (!copyLink) return false;
    void copyClientLink(copyLink, window.navigator.clipboard);
    return true;
  }

  // A click on one of a deal's records: a checklist item, a step suggestion, a parked deal or the deal path.
  function dealRecordClick(target: Element) {
    const workflowTodo = target.closest<HTMLElement>("[data-workflow-todo]");
    if (workflowTodo) {
      void showWorkflowTodo(workflowTodo.dataset.workflowTodo ?? "", workflowTodo);
      return true;
    }
    const item = target.closest<HTMLElement>("[data-deal-item]");
    if (item) {
      dealItemSheet().open(item.dataset.itemDeal ?? "", item.dataset.dealItem ?? "", item);
      return true;
    }
    const editSuggestion = target.closest<HTMLButtonElement>("button[data-edit-suggestion], button[data-cancel-edit]");
    if (editSuggestion) {
      if (editSuggestion.hasAttribute("data-edit-suggestion")) suggestions.setSuggestionEdit(editSuggestion.form, true);
      else if (editSuggestion.form) suggestions.closeSuggestionEdit(editSuggestion.form);
      return true;
    }
    const revive = target.closest<HTMLElement>("button[data-revive]");
    if (revive) {
      void setOperatingState(revive.dataset.revive ?? "", { state: "active" });
      return true;
    }
    const pathPhase = target.closest<HTMLElement>("button[data-path-phase]");
    if (pathPhase) {
      askPathMove(pathPhase);
      return true;
    }
    if (target.closest("[data-path-cancel]")) {
      closePathQuestion();
      return true;
    }
    return false;
  }

  // Deal-open buttons carry a deal ID; ui-sdk triggers use an empty data-open state flag.
  // With the pane on, a pointer click selects a board card; Enter, a double-click or Open deal opens it.
  function boardCardPick(event: MouseEvent, target: Element) {
    const picked =
      !$("dealPane").hidden &&
      state.view === "board" &&
      event.detail !== 0 &&
      $("kanban").contains(target) &&
      !target.closest("a, input, select, [data-undo-phase], [data-collapse-stage]") &&
      target.closest<HTMLElement>(".kanban-card");
    const id = picked ? picked.dataset.id : undefined;
    if (!picked || !id || !state.deals.has(id) || picked.dataset.dragging === "true") return false;
    selectCard(id);
    return true;
  }

  function dealWriteClick(target: Element) {
    const open = target.closest<HTMLElement>("button[data-open]");
    if (open?.dataset.open) {
      void openWorkspace(open.dataset.open, open);
      return true;
    }
    const retry = target.closest<HTMLElement>("button[data-retry-write]");
    if (retry) {
      void reconcileFieldWrite(retry.dataset.retryWrite ?? "");
      return true;
    }
    return false;
  }

  function dealOpenClick(target: Element) {
    const openDeal = target.closest<HTMLElement>("button[data-open-deal]");
    const card = target.closest<HTMLElement>(".kanban-card");
    if (card && card.dataset.dragging !== "true" && !target.closest("button,input,select,a,summary")) {
      if (card.dataset.id) void openWorkspace(card.dataset.id, card);
      else card.querySelector<HTMLElement>(".card-open")?.click();
      return;
    }
    if (openDeal) {
      void openWorkspace(openDeal.dataset.openDeal ?? "", null);
    }
  }

  function askDate(dateAsk: HTMLButtonElement) {
    const {
      form,
      dataset: { dateAsk: resolution },
    } = dateAsk;
    if (!form) return;
    askDateReason(form, resolution ?? "");
    (resolution ? requiredChild(form, '[name="reason"]') : requiredChild(form, ".date-actions button")).focus();
  }

  // A critical date's form confirms it or resolves it with a reason; true when the missing reason stops the submit.
  async function decideCriticalDate(target: HTMLFormElement, form: FormData, id: string, decision: string | undefined) {
    const date = target.dataset.dateDecision;
    const seen = state.panelDetail?.deal?.seen;
    if (!date || !state.nextDealSaves || !Number.isSafeInteger(seen)) return false;
    const confirm = decision === "confirm" || decision === "replace";
    const reason = String(form.get("reason") || "").trim();
    if (!confirm && (!["done", "dropped", "passed"].includes(decision ?? "") || !reason)) {
      showToast("Enter a reason for changing this date.", { error: true });
      return true;
    }
    const args = {
      deal: id,
      seen_change_id: seen,
      critical_date_id: date,
      ...(!confirm && { resolution: decision, reason }),
      ...(decision === "replace" && { replace_prior: true }),
      ...(decision === "dropped" && target.dataset.proposal === "true" && { expected_status: "proposed" }),
    };
    await runFollowUp(`critical-date:${id}:${date}`, {
      verb: confirm ? "confirm-critical-date" : "resolve-critical-date",
      args,
      summary: "Critical date",
    });
    return false;
  }

  async function parkFromForm(target: HTMLFormElement, form: FormData, id: string) {
    if (target.id !== "detailParkForm") return;
    target.closest("dialog")?.close();
    const reason = String(form.get("reason") || "");
    if (form.has("note")) {
      if (!PARKING_REASONS.has(reason)) return;
      await setOperatingState(id, { state: "parked", reason, note: String(form.get("note")).trim() || null });
    } else {
      await setOperatingState(id, { state: "parked", reason: "other", note: reason });
    }
  }

  async function submitCompletionForm(event: SubmitEvent) {
    event.preventDefault();
    const intent = state.intent;
    const confirm = $<HTMLButtonElement>("completionConfirm");
    if (!intent || confirm.disabled) return;
    confirm.disabled = true;
    try {
      const outcome = await runMove(intent, {
        changeReason: $<HTMLInputElement>("completionReason")?.value,
        outcome: chosenOutcome(),
        closedOn: $<HTMLInputElement>("completionClosedOn")?.value,
        wonValue: $<HTMLInputElement>("completionWonValue")?.value,
        lostReason: $<HTMLInputElement>("completionLostReason")?.value,
      });
      if (state.intent !== intent) return;
      if (outcome.errors.length) {
        const errors = $("completionErrors");
        if (errors) {
          errors.hidden = false;
          errors.textContent = outcome.errors.join(" ");
          errors.focus?.();
        }
        return;
      }
      closeCompletion({ cancelled: false });
      if (!outcome.reload && state.panelDeal === intent.deal) await refreshPanel();
    } finally {
      confirm.disabled = false;
    }
  }

  async function reloadHistoryCohort() {
    const button = $<HTMLButtonElement>("retryHistory");
    button.disabled = true;
    try {
      const status = requireBoardSync().status();
      if (status.board_health === HEALTH.FAILED) await requireBoardSync().refreshBoard({ reason: "retry-history" });
      else if (state.view === "closed" || state.view === "lost") await ensureArchiveCohort(state.view, { force: true });
    } finally {
      button.disabled = false;
    }
  }

  // Escape closes the path's own popover first, also when the path sits in Deal details.
  function handleDocumentEscape(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    const onTop = <T extends Element>(node: T | null | undefined): node is T =>
      Boolean(node) && [...document.querySelectorAll("dialog[open]")].every((dialog) => dialog.contains(node ?? null));
    const more = $("panelBody")?.querySelector<HTMLDetailsElement>(".deal-path-more[open]");
    const ask = $("panelBody")?.querySelector(".deal-path-ask");
    if (onTop(more)) {
      event.preventDefault();
      more.open = false;
      requiredChild(more, "summary").focus();
    } else if (onTop(ask)) {
      event.preventDefault();
      closePathQuestion();
    } else if (
      activityPane.hasOpenItem() &&
      onTop($("workspace-activity")) &&
      $<HTMLDialogElement>("dealActivityDialog")?.open
    ) {
      event.preventDefault();
      activityPane.showActivityItem(null);
    }
  }

  function handlePanelKeydown(event: KeyboardEvent) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (event.key === "Escape" && target.closest("[data-suggestion-edit]")) {
      event.preventDefault();
      event.stopPropagation();
      const form = target.closest("form");
      if (form) suggestions.closeSuggestionEdit(form);
      return;
    }
    if (!(target instanceof HTMLTextAreaElement)) return;
    if (target.id === "overviewNote") return submitOnEnter(event, () => target.form?.requestSubmit());
    if (target.id !== "dealUpdateStep" && target.id !== "activityNote") return;
    const form = target.form;
    const submit = form?.querySelector<HTMLButtonElement>('button[type="submit"]:enabled');
    if (form && submit) submitOnEnter(event, () => form.requestSubmit(submit));
  }

  function handlePanelInput(event: Event) {
    const target = event.target;
    if (
      !(
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      )
    )
      return;
    if (
      state.panelDeal &&
      state.selfActor &&
      ["activityNote", "overviewNote"].includes(target.id) &&
      !target.form?.dataset.sharedNote
    )
      writeActivityNoteDraft(state.panelDeal, target.value);
    const key = target.name;
    if (target.closest("#detailUpdateForm") && (key === "text" || key === "step" || key === "cadence"))
      writeUpdateDraft(key, target.value);
  }

  async function handlePanelChange(event: Event) {
    const target = event.target;
    if (!(target instanceof HTMLSelectElement)) return;
    if (target.id === "timelineType") {
      tabs.timelineType = target.value;
      $("workspace-activity")
        .querySelectorAll<HTMLElement>("[data-event-type]")
        .forEach((row) => {
          row.hidden = Boolean(target.value && row.dataset.eventType !== target.value);
        });
      return;
    }
    const id = state.panelDeal;
    if (target.id !== "detailOwner" || !id) return;
    const result = await sendFieldWrite(id, "owner", target.value || null);
    if (result.status === "ok" && !result.superseded) confirmLocalWrite(id, { owner: result.request?.value });
    else if (result.code === "version_conflict" && Number.isSafeInteger(result.request?.seen_change_id)) {
      recordFieldReceipt(cellKey(id, "owner"), "Change deal owner", "Owner", result);
    } else showToast(fieldWriteMessage(result, "Owner") || "Change not confirmed", { error: true });
    renderPendingWrites();
  }

  async function handlePanelSubmit(event: SubmitEvent) {
    const target = event.target;
    if (!(target instanceof HTMLFormElement)) return;
    if (target.dataset.pathMove) {
      event.preventDefault();
      await movePathPhase(target);
      return;
    }
    event.preventDefault();
    const id = state.panelDeal;
    if (!id) return;
    const form = new window.FormData(target);
    const proposal = target.dataset.suggestionDecision;
    const choice = event.submitter instanceof HTMLButtonElement ? event.submitter.value : undefined;
    if (proposal && state.panelDetail?.next_deal_saves && (choice === "accept" || choice === "dismiss")) {
      await decideSuggestion(target, form, id, proposal, choice);
      return;
    }
    if (target.id === "detailAddDateForm") {
      await addCriticalDate(id, target, form);
      return;
    }
    if (await decideCriticalDate(target, form, id, choice)) return;
    await parkFromForm(target, form, id);
    if (target.id === "detailInactiveForm") await markProspectInactive(target, id, String(form.get("reason")).trim());
    if (["activityNoteForm", "overviewNoteForm"].includes(target.id)) {
      await saveActivityNote(id, target.id);
      return;
    }
    if (target.id === "detailUpdateForm") await saveUpdate(id);
  }

  function mountDock() {
    const root = $("receiptDock");
    if (!root) return;
    dock = createCommandDock({
      root,
      onReload: (operationKey, { request }) => {
        dock.forget(operationKey);
        void loadBoard();
        if (field(request, "deal") === state.panelDeal) void refreshPanel({ changed: true });
      },
      onDispatch: reconcileOperation,
      onReconcile: reconcileOperation,
      onUndo: null,
    });
    dock.mount();
  }

  // A return visit paints the partner's last board once the session is verified; the fresh read then replaces it.
  async function paintBoardSnapshot() {
    const session = getPrivateSession();
    if (!session) throw new TypeError("No partner session is open.");
    const { actor } = await session.verify();
    const store = boardSnapshotStore();
    if (!store) return;
    const board = readBoardSnapshot(store, { actor: actor.slug, release: pageRelease() });
    if (board && !state.boardRead && !["closed", "lost"].includes(state.view))
      applyBoardSnapshot(board, { ticket: { reason: "snapshot" } });
  }

  function readItemDetail(id: string) {
    const detail = readPanelDetail(id);
    // The sheet reads the deal's own items; the local row type keeps item titles loose.
    return detail as ReturnType<ItemSheet.DealItemSheetOptions["read"]>;
  }

  // Item buttons render only inside an open deal, after its pane code has loaded.
  function dealItemSheet() {
    itemSheet ??= mountDealItemSheet({
      document,
      today: () => (state.boardFromEngine || isEngineDealDetail(state.panelDetail) ? businessDay() : todayIso()),
      read: readItemDetail,
      send: runFollowUp,
      pending: (key) => pendingCommand(getCommandState(), key),
      refresh: () => {
        requireBoardSync().requestRefresh("deal-item");
        void refreshPanel();
      },
    });
    return itemSheet;
  }

  function savedTourWrite(key: string, scope: string) {
    try {
      const draft: unknown = JSON.parse(window.sessionStorage.getItem(key) ?? "null");
      // A write bound to this session is one the tour page saved in this shape.
      return field(draft, "sessionBinding") === `sha256:${scope}` ? (draft as SavedTourWrite) : null;
    } catch (error) {
      if (!(error instanceof SyntaxError)) reportDealStorageFailure("read saved tour draft", error);
      return null;
    }
  }

  function tourDraftDownload(urls: string[], [label, filename, blob]: TourDraftFile) {
    const url = window.URL.createObjectURL(blob);
    urls.push(url);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.textContent = label;
    const row = document.createElement("li");
    row.append(link);
    return row;
  }

  function sessionTourDrafts(scope: string): TourDraftFile[] {
    const drafts: TourDraftFile[] = [];
    const route = savedTourWrite(TOUR_DRAFT_KEYS.route, scope);
    const other = savedTourWrite(TOUR_DRAFT_KEYS.other, scope);
    if (route?.create || route?.composer) {
      const contents = route.create ?? {
        tour: route.composer?.tourId,
        stops: route.composer?.rows,
        endpoints: route.composer?.endpointDraft,
      };
      drafts.push([
        "Download saved route draft",
        "tour-draft.json",
        new Blob([JSON.stringify(contents, null, 2)], { type: "application/json" }),
      ]);
    }
    if (typeof other?.sheet?.draft === "string") {
      drafts.push([
        "Download saved tour notes",
        "tour-notes.txt",
        new Blob([other.sheet.draft], { type: "text/plain" }),
      ]);
    }
    if (other?.action?.body) {
      const { path, body } = other.action;
      drafts.push([
        "Download pending tour change",
        "tour-change.json",
        new Blob([JSON.stringify({ path, body }, null, 2)], { type: "application/json" }),
      ]);
    }
    return drafts;
  }

  async function readSavedTourDrafts(scope: string | null) {
    if (!scope) {
      const drafts: TourDraftFile[] = [];
      return { drafts, recordingsUnavailable: false };
    }
    const drafts = sessionTourDrafts(scope);
    let store:
      | {
          list(scope: string): Promise<readonly { audio?: unknown; property_name?: unknown }[]>;
          close(): Promise<void>;
        }
      | undefined;
    try {
      const { createDayStore } = await loadDayStore();
      store = createDayStore(window.indexedDB);
      const recordings = (await store.list(scope)).filter(
        (note): note is { audio: Blob; property_name?: unknown } =>
          note.audio instanceof Blob && Boolean(note.audio.size),
      );
      recordings.forEach(({ audio, property_name }, index) => {
        const extension = /^(?:audio\/)(webm|mp4|ogg)(?:;|$)/.exec(audio.type)?.[1] ?? "audio";
        const label = typeof property_name === "string" && property_name ? ` for ${property_name}` : "";
        drafts.push([
          `Download tour recording ${index + 1}${label}`,
          `tour-recording-${index + 1}.${extension}`,
          audio,
        ]);
      });
      return { drafts, recordingsUnavailable: false };
    } catch {
      return { drafts, recordingsUnavailable: true };
    } finally {
      await store?.close().catch((error) => reportDealFailure("close tour recording storage", error));
    }
  }

  function bindTourRecoveryButton(
    session: TourSession,
    button: HTMLButtonElement,
    status: HTMLElement,
    list: HTMLElement,
    urls: string[],
  ) {
    button.addEventListener("click", async () => {
      button.disabled = true;
      status.hidden = false;
      status.textContent = "Looking for saved drafts on this device…";
      try {
        const { actor } = await session.verify({ fresh: true });
        const { drafts, recordingsUnavailable } = await readSavedTourDrafts(legacyTourDraftScope(actor.slug));
        if (session.revoked) return;
        list.replaceChildren(...drafts.map((draft) => tourDraftDownload(urls, draft)));
        list.hidden = drafts.length === 0;
        status.textContent = recordingsUnavailable
          ? "Saved recordings could not be opened."
          : drafts.length
            ? "Saved drafts from this browser are ready to download."
            : "There are no saved tour drafts this sign-in can verify.";
      } catch {
        status.textContent = "Saved tour drafts could not be opened.";
      } finally {
        button.disabled = !list.hidden;
      }
    });
  }

  function mountTourDraftRecovery() {
    const tourRecovery = document.getElementById("oldToursRecovery");
    if (!tourRecovery || document.documentElement.dataset.partnerSignIn !== "engine") return;
    const note = $("oldToursMoved");
    const button = $<HTMLButtonElement>("recoverTourDrafts");
    const status = $("tourDraftStatus");
    const list = $("tourDraftDownloads");
    const session = getPrivateSession();
    note.hidden = new URLSearchParams(location.search).get("tours-moved") !== "1";
    tourRecovery.hidden = note.hidden;
    if (!session || !hasTourDrafts()) return;
    const urls: string[] = [];
    const revokeDownloads = () => {
      urls.splice(0).forEach((url) => {
        window.URL.revokeObjectURL(url);
      });
    };
    window.addEventListener("pagehide", revokeDownloads, { once: true });
    window.addEventListener("doctorcre-session-invalidated", revokeDownloads, { once: true });
    void session
      .verify()
      .then(() => {
        tourRecovery.hidden = button.hidden = false;
      })
      .catch((error) => {
        if (!session.revoked) reportDealFailure("verify tour draft access", error);
      });
    bindTourRecoveryButton(session, button, status, list, urls);
  }

  return {
    setOperatingState,
    markProspectInactive,
    beginMove,
    openMoveMenu,
    toggleParked,
    setParked,
    toggleStage,
    focusCard,
    moveCardByKey,
    wireBoard,
    positionPathList,
    copyClientLinkClick,
    dealRecordClick,
    boardCardPick,
    dealWriteClick,
    dealOpenClick,
    askDate,
    decideCriticalDate,
    parkFromForm,
    submitCompletionForm,
    reloadHistoryCohort,
    handleDocumentEscape,
    handlePanelKeydown,
    handlePanelInput,
    handlePanelChange,
    handlePanelSubmit,
    mountDock,
    recordCommand: (key: string, receipt: Parameters<CommandDock["record"]>[1]) => dock.record(key, receipt),
    forgetCommand: (key: string) => dock.forget(key),
    dockEntries: (): Map<string, DockEntry> => dock.entries ?? new Map(),
    paintBoardSnapshot,
    readItemDetail,
    dealItemSheet,
    savedTourWrite,
    tourDraftDownload,
    readSavedTourDrafts,
    mountTourDraftRecovery,
  };
}
