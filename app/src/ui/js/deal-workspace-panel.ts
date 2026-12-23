import type * as ClientPortal from "../deal-client-portal.ts";
import type * as OverviewSide from "../deal-overview-side.ts";
import type { PropertySheetOffer, PropertySheetProperty } from "../deal-property-sheet.tsx";
import type { DealDocument } from "../deal-upload-queue.ts";
import { type Child, dom, sameChildren } from "../dom.ts";
import { updatedLabel } from "./auto-refresh.ts";
import { type CommandState, pendingCommand } from "./command-feedback.ts";
import { evidenceNodes, loadEvidence } from "./correspondence.ts";
import type { ReviewedStep, StepArgs } from "./deal-move-controller.ts";
import { namedControl } from "./deal-suggestions.ts";
import { askDateReason, dateCaption } from "./deal-timeline.ts";
import {
  type DealActionRow,
  type DealDocumentRow,
  isEngineDealDetail,
  nextStepKey,
  partnerDealStep,
} from "./local-deals-model.ts";
import { dealName } from "./pipeline-model.ts";

export type DealToursPanel = {
  load(): Promise<void>;
  refresh(): unknown;
  hasUnsavedChanges(): boolean;
  confirmLeave(): boolean | Promise<boolean>;
  dispose(): void;
};

export type DealDocumentsPanel = {
  load(): Promise<void>;
  refresh(): unknown;
  loadAnalysis(): Promise<void>;
  hasUnsavedChanges(): boolean;
  confirmLeave(): boolean;
  dispose(): void;
};

type PanelRead = { id: string; sequence: number; again: boolean; promise: Promise<boolean> };
type ToursMount = {
  refresh?: () => unknown;
  hasUnsavedChanges(): boolean;
  confirmLeave(): boolean | Promise<boolean>;
  dispose(): void;
};
type DealDocumentUploadHandle = {
  update(documents: (DealDocumentRow & DealDocument)[]): void;
  hasUnsavedChanges(): boolean;
  confirmLeave(): boolean;
  dispose(): void;
};
type DealDocumentsListHandle = {
  refresh(): unknown;
  dispose(): void;
};
type DealOfferRoundsHandle = {
  update(
    offers: readonly unknown[],
    meta?: { propertyLabels: ReadonlyMap<string, string>; documentNames: ReadonlyMap<string, string> },
  ): void;
  dispose(): void;
};
type DealRfpLoiHandle = {
  refresh(revision?: number): unknown;
  dispose(): void;
};
type HeldInvoicePorts = Parameters<typeof OverviewSide.mountHeldInvoices>[1];
type FollowUpStep = { verb: string; args: StepArgs; summary: string };
type FollowUpOutcome = { status: string; message?: string | null };

type WorkspacePanelDeal = {
  id: string;
  name: string;
  kind?: string | null | undefined;
  owner?: string | null | undefined;
  seen?: number | undefined;
  client_portal_url?: string | null | undefined;
};

export type WorkspacePanelDetail = {
  deal: WorkspacePanelDeal;
  next_deal_saves?: boolean | undefined;
  next_actions?: readonly DealActionRow[] | null | undefined;
  activities?: unknown;
  email_threads?: readonly { subject?: string | null; latest_message_at: string }[] | null;
  checklist?: { workflow?: { state?: string } | null | undefined } | undefined;
  client_copy?: { latest_released?: { snapshot_id?: unknown } | null | undefined } | undefined;
  properties?: readonly PropertySheetProperty[] | undefined;
  documents: (DealDocumentRow & DealDocument)[];
  offers?: readonly (PropertySheetOffer & { property_id?: string | null })[] | undefined;
  email_follow_ups?: readonly unknown[] | undefined;
};

export type WorkspaceUpdateDraft = {
  id: string;
  text: string;
  date: string;
  reviewed: ReviewedStep;
  conflict?: boolean;
  sending?: boolean;
};

type WorkspacePrivateSession = {
  readonly engineSignIn?: boolean | undefined;
  readonly fetch: (path: string, init?: RequestInit) => Promise<Response>;
  readonly verify: (options?: { fresh?: boolean }) => Promise<unknown>;
};

type WorkspacePanelClient = Parameters<typeof ClientPortal.mountClientCopy>[2] & {
  getHeldInvoices?: (deal: string, signal: AbortSignal) => Promise<unknown>;
  applyHeldInvoice: (
    deal: string,
    ...args: Parameters<HeldInvoicePorts["apply"]>
  ) => ReturnType<HeldInvoicePorts["apply"]>;
};

type WorkspaceWindow = Pick<Window, "location" | "history"> &
  Pick<
    typeof globalThis,
    | "HTMLElement"
    | "SVGElement"
    | "HTMLTextAreaElement"
    | "HTMLInputElement"
    | "HTMLSelectElement"
    | "HTMLFormElement"
    | "HTMLDetailsElement"
    | "HTMLTimeElement"
  >;

type WorkspaceBoardSync = { requestRefresh(reason: string): unknown };
type TourPlansModule = {
  mountDealTourPlans(
    host: Element,
    options: {
      dealId: string;
      properties?: unknown;
      request: (path: string, init?: RequestInit) => Promise<Response>;
      initialTourId?: string | null;
      tourSaved: () => void;
    },
  ): ToursMount;
};
type ToursModule<Planner> = {
  mountDealTours(
    host: Element,
    options: {
      dealId: string;
      client: Planner;
      readOnly?: boolean;
      initialTourId?: string | null;
      navigate: (url: URL, push: boolean) => void;
    },
  ): ToursMount;
};
type PlannerClientModule<Planner> = {
  createPlannerClient(): Planner;
};
type DocumentsModule<Client> = {
  mountDealDocumentUpload(
    element: HTMLElement,
    props: {
      dealId: string;
      dealKind: string | null;
      documents: (DealDocumentRow & DealDocument)[];
      request: (path: string, init?: RequestInit) => Promise<Response>;
      refreshDocuments: () => Promise<(DealDocumentRow & DealDocument)[]>;
    },
  ): DealDocumentUploadHandle;
  mountDealDocuments(
    element: Element,
    options: {
      dealId: string;
      client: Client;
    },
  ): DealDocumentsListHandle;
  mountDealOfferRounds(
    element: Element,
    options: {
      dealId: string;
      dealName?: string;
      offers: readonly unknown[];
      propertyLabels?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
      documentNames?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
      onSaveDealNote?: (payload: { text: string }) => void | Promise<void>;
      onOpenDocument?: (documentId: string, version: number) => void;
    },
  ): DealOfferRoundsHandle;
  mountDealRfpLoi(
    element: HTMLElement,
    options: {
      dealId: string;
      request: (path: string, init?: RequestInit) => Promise<Response>;
      revision?: number;
    },
  ): DealRfpLoiHandle;
};

type DealWorkspacePanelState<Detail> = {
  readonly selfActor: string | null;
  readonly panelDeal: string | null;
  panelDetail: Detail | null;
};

type DealWorkspacePanelPorts<
  Detail extends WorkspacePanelDetail,
  Draft extends WorkspaceUpdateDraft = WorkspaceUpdateDraft,
  Client extends WorkspacePanelClient = WorkspacePanelClient,
  Planner = unknown,
> = {
  readonly document: Document;
  readonly window: WorkspaceWindow;
  readonly state: DealWorkspacePanelState<Detail>;
  readonly escapeSelector: (value: string) => string;
  readonly readPanelDetail: (id: string) => Promise<Detail>;
  readonly loadDealPane: () => Promise<void>;
  readonly refusePanelDetail: (error: unknown) => boolean;
  readonly recordDocContext: (id: string, detail: Detail) => void;
  readonly workspaceHtml: (detail: Detail, engineMode?: boolean | undefined) => Child;
  readonly showPanelTitle: (name: string) => void;
  readonly renderWorkspaceFacts: (detail: Detail) => void;
  readonly syncUpdateForm: () => void;
  readonly getUpdateDraft: () => Draft | null;
  readonly updateStepChanged: (draft: Draft, day: string | null | undefined) => boolean;
  readonly resolvedDealDate: (input: HTMLInputElement) => string | null | undefined;
  readonly getCommandState: () => CommandState;
  readonly discardUpdate: (id: string) => void;
  readonly enhanceDealDate: (input: HTMLInputElement | null, label: string, changed?: (raw: string) => void) => void;
  readonly mountDealSharedNote: (detail: Detail) => void;
  readonly mountClientCopy: typeof ClientPortal.mountClientCopy;
  readonly mountCommandCenter: (detail: Detail, engineMode: boolean | undefined) => void;
  readonly updateCommandCenter: (detail: Detail) => void;
  readonly getWorkspaceTab: () => string;
  readonly getPendingWorkspaceTab: () => string | null;
  readonly selectWorkspaceTab: (id: string, options?: { updateUrl?: boolean }) => void;
  readonly renderPlan: (detail: Detail) => void;
  readonly disposeDealPlan: () => void;
  readonly disposeOverviewPanels: () => void;
  readonly disposePanelCallReview: () => void;
  readonly disposeActivityAttribution: () => void;
  readonly mountPanelActivityAttribution: () => void;
  readonly disposePanelEmailFollowups: () => void;
  readonly mountPanelEmailFollowups: (dealId: string) => Promise<unknown>;
  readonly disposeActivityPane: () => void;
  readonly mountActivityPane: (detail: Detail) => void;
  readonly focusOpenActivityItem: () => void;
  readonly openDealActivity: () => void;
  readonly consumePendingActivityFocus: () => boolean;
  readonly focusedChecklistItem: (dealId: string) => string | null;
  readonly revealOverviewControl: (node: Element | null | undefined) => unknown;
  readonly revealCurrentPhase: () => void;
  readonly mountChecklist: (detail: Detail) => void;
  readonly updateChecklist: (detail: Detail) => void;
  readonly mountDealInstallment: (detail: Detail) => void;
  readonly refreshDealInstallment: () => unknown;
  readonly mountClientPortal: () => void;
  readonly patchSuggestions: (current: HTMLElement, fresh: HTMLElement) => void;
  readonly loadSuggestionEmails: (detail: Detail) => void;
  readonly readProposalAsks: (detail: Detail) => void;
  readonly mountHeldInvoices: typeof OverviewSide.mountHeldInvoices;
  readonly mountDealSkills: typeof OverviewSide.mountDealSkills;
  readonly getPrivateSession: () => WorkspacePrivateSession | null | undefined;
  readonly requireClient: () => Client;
  readonly requireBoardSync: () => WorkspaceBoardSync;
  readonly dealFetch: (path: string, init?: RequestInit) => Promise<Response>;
  readonly planTours: () => boolean;
  readonly dealsSaveToEngine: () => boolean;
  readonly writeWorkspaceHistory: (data: unknown, url: string | URL, push?: boolean) => void;
  readonly runFollowUp: (operationKey: string, step: FollowUpStep) => Promise<FollowUpOutcome | null>;
  readonly openFiledDocumentText: (documentId: string) => void;
  readonly now?: () => Date;
  readonly loadEvidence?: typeof loadEvidence;
  readonly loadTourPlans: () => Promise<TourPlansModule>;
  readonly loadTours: () => Promise<readonly [ToursModule<NoInfer<Planner>>, PlannerClientModule<Planner>]>;
  readonly loadDocuments: () => Promise<DocumentsModule<NoInfer<Client>>>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const holdsInvoices = (
  client: WorkspacePanelClient,
): client is WorkspacePanelClient & Required<Pick<WorkspacePanelClient, "getHeldInvoices">> =>
  Boolean(client.getHeldInvoices);

function requiredChild<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
  const child = root.querySelector<T>(selector);
  if (!child) throw new TypeError(`Missing ${selector}`);
  return child;
}

function requiredClosest<T extends Element = HTMLElement>(node: Element, selector: string): T {
  const ancestor = node.closest<T>(selector);
  if (!ancestor) throw new TypeError(`Missing ${selector}`);
  return ancestor;
}

// A read whose controls the partner may be using stays when only its contents moved.
export function keepsDetailRead(current: HTMLElement, fresh: HTMLElement) {
  const read = fresh.dataset.detailRead;
  if (read === "path" && current.querySelector(".deal-path-ask")) return true;
  if (
    ["board-controls", "add-critical-date"].includes(read ?? "") &&
    current.dataset.available === fresh.dataset.available
  )
    return true;
  if (read === "overview-note" && current.dataset.canNote === fresh.dataset.canNote) return true;
  return (
    read === "parking" &&
    fresh.dataset.parked === "false" &&
    current.dataset.parked === "false" &&
    current.dataset.nextParking === fresh.dataset.nextParking &&
    current.dataset.available === fresh.dataset.available
  );
}

export function emptyOfferRounds(document: Document) {
  const { el } = dom(document);
  return el(
    "section",
    { class: "offer-rounds", "aria-label": "Filed offer rounds" },
    el(
      "div",
      { class: "offer-rounds-header" },
      el("h2", null, "Filed offer rounds"),
      el("p", null, "No offer rounds filed for this deal."),
    ),
  );
}

export function retryButton(document: Document, label: string, retry: () => void) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn";
  button.textContent = label;
  button.addEventListener("click", retry);
  return button;
}

export function createDealWorkspacePanel<
  Detail extends WorkspacePanelDetail,
  Draft extends WorkspaceUpdateDraft = WorkspaceUpdateDraft,
  Client extends WorkspacePanelClient = WorkspacePanelClient,
  Planner = unknown,
>(ports: DealWorkspacePanelPorts<Detail, Draft, Client, Planner>) {
  const { document, window, state, escapeSelector, loadTourPlans, loadTours, loadDocuments } = ports;
  const { el, fragment } = dom(document);
  const now = ports.now ?? (() => new Date());
  const readEvidence = ports.loadEvidence ?? loadEvidence;

  let panelReadSequence = 0;
  let panelRead: PanelRead | null = null;
  let dealToursPanel: DealToursPanel | null = null;
  let dealDocumentsPanel: DealDocumentsPanel | null = null;
  let heldInvoicePanel: ReturnType<typeof OverviewSide.mountHeldInvoices> | null = null;
  let dealSkillsPanel: ReturnType<typeof OverviewSide.mountDealSkills> | null = null;

  const byId = (id: string) => document.getElementById(id);
  function requiredElement(id: string) {
    const element = byId(id);
    if (!element) throw new TypeError(`Missing #${id}`);
    return element;
  }
  function requirePanelDetail(detail: Detail | null) {
    if (!detail) throw new TypeError("No deal detail is open.");
    return detail;
  }
  const isFocusable = (node: Element | null): node is HTMLElement | SVGElement =>
    node instanceof window.HTMLElement || node instanceof window.SVGElement;

  function restoreDetailFocus(root: Element, focused: Element | null) {
    if (!isFocusable(focused)) return;
    if (root.contains(focused)) {
      focused.focus({ preventScroll: true });
      return;
    }
    const key = focused.dataset.detailFocus;
    const target = key
      ? (root.querySelector<HTMLElement>(`[data-detail-focus="${escapeSelector(key)}"]`) ??
        byId("panelBody")?.querySelector<HTMLElement>(".deal-freshness [data-refresh-detail]"))
      : focused.id
        ? document.getElementById(focused.id)
        : null;
    target?.focus({ preventScroll: true });
  }

  function replaceActivityRead(current: HTMLElement, fresh: HTMLElement, focused: Element | null) {
    const nextNote = fresh.querySelector<HTMLTextAreaElement>("#activityNote:enabled");
    if (focused?.id !== "activityNote" || !(focused instanceof window.HTMLTextAreaElement) || !nextNote) {
      current.replaceWith(fresh);
      return fresh;
    }

    // Detaching the focused note would discard its native undo history.
    const form = focused.form;
    const nextForm = nextNote.form;
    for (const child of [...(form?.parentElement?.children ?? [])]) {
      if (child !== form) child.remove();
    }
    form?.after(...[...(nextForm?.parentElement?.children ?? [])].filter((child) => child !== nextForm));
    current.querySelector(".activity-pane")?.remove();
    const pane = fresh.querySelector(".activity-pane");
    if (pane) current.append(pane);
    current.toggleAttribute("data-open", fresh.hasAttribute("data-open"));
    return current;
  }

  function refreshPanel({ changed = false, fresh = false } = {}) {
    const id = state.panelDeal;
    if (!id) return Promise.resolve(false);
    if (!fresh && panelRead?.id === id && panelRead.sequence === panelReadSequence) {
      if (changed) panelRead.again = true;
      return panelRead.promise;
    }
    const reading = readPanel(id);
    const current: PanelRead = {
      id,
      sequence: panelReadSequence,
      again: false,
      promise: reading.then((applied) => {
        if (panelRead === current) panelRead = null;
        if (current.again && state.panelDeal === id && current.sequence === panelReadSequence) return refreshPanel();
        return applied;
      }),
    };
    panelRead = current;
    return current.promise;
  }

  async function readPanel(id: string) {
    const seq = ++panelReadSequence;
    try {
      const [detail] = await Promise.all([ports.readPanelDetail(id), ports.loadDealPane()]);
      if (state.panelDeal !== id || seq !== panelReadSequence) return false;
      // Let the opening snapshot paint while its queued refresh is pending.
      if (state.panelDetail && panelRead?.again) return false;
      const wasEngineDetail = isEngineDealDetail(state.panelDetail);
      const savesChanged = state.panelDetail?.next_deal_saves !== detail.next_deal_saves;
      state.panelDetail = detail;
      ports.recordDocContext(id, detail);
      updateDetailTimestamp();
      for (const tabId of ["tab-client-portal", "tab-plan", "tab-analysis"]) {
        const tab = byId(tabId);
        if (tab) tab.hidden = false;
      }
      if (
        !requiredElement("panelBody").querySelector(".deal-opening-snapshot, #dealCommandCenter") ||
        wasEngineDetail !== isEngineDealDetail(detail) ||
        savesChanged
      )
        paintPanel(detail);
      else await patchPanel(detail, id, seq);
      if (state.panelDeal !== id || seq !== panelReadSequence) return false;
      return true;
    } catch (error) {
      if (state.panelDeal !== id || seq !== panelReadSequence || ports.refusePanelDetail(error)) return false;
      const message = "Updates temporarily unavailable";
      const status = byId("detailReadStatus");
      if (status) status.textContent = message;
      else
        requiredElement("panelBody").replaceChildren(
          fragment([
            el("p", { role: "status" }, message),
            el("button", { class: "btn", type: "button", "data-refresh-detail": "" }, "Retry"),
          ]),
        );
      return false;
    }
  }

  // A fresh read of the open deal patches each changed read in place, keeping what the partner has open.
  async function patchPanel(detail: Detail, id: string, seq: number) {
    discardStaleStepDraft(detail, id);
    const detailOwner = byId("detailOwner");
    if (detailOwner instanceof window.HTMLSelectElement && document.activeElement !== detailOwner)
      detailOwner.value = detail.deal.owner || "";
    ports.syncUpdateForm();
    const readStatus = byId("detailReadStatus");
    if (readStatus) readStatus.textContent = "";
    ports.showPanelTitle(dealName(detail.deal.name));
    ports.renderWorkspaceFacts(detail);
    const template = document.createElement("div");
    template.replaceChildren(fragment(ports.workspaceHtml(detail)));
    for (const fresh of template.querySelectorAll<HTMLElement>("[data-detail-read]")) patchDetailRead(fresh, detail);
    ports.mountDealSharedNote(detail);
    mountPanelClientCopy(detail);
    ports.updateCommandCenter(detail);
    const workspaceTab = ports.getWorkspaceTab();
    if (byId(`tab-${workspaceTab}`)?.hidden) ports.selectWorkspaceTab("overview");
    ports.renderPlan(detail);
    void dealToursPanel?.refresh();
    void dealDocumentsPanel?.refresh();
    void dealSkillsPanel?.refresh();
    if (workspaceTab === "overview") {
      void heldInvoicePanel?.refresh();
      void ports.refreshDealInstallment();
    }
    ports.readProposalAsks(detail);
    const evidenceSection = byId("panelEvidenceSection");
    if (evidenceSection instanceof window.HTMLDetailsElement && evidenceSection.open)
      await refreshEvidence(detail, id, seq);
  }

  // An untouched step draft follows the step the fresh read shows.
  function discardStaleStepDraft(detail: Detail, id: string) {
    const formEl = byId("detailUpdateForm");
    const form = formEl instanceof window.HTMLFormElement ? formEl : null;
    const date = form && namedControl(form, "date", window.HTMLInputElement);
    const updateDraft = ports.getUpdateDraft();
    if (
      form?.elements.namedItem("cadence") &&
      updateDraft &&
      !updateDraft.sending &&
      !updateDraft.text &&
      !updateDraft.conflict &&
      date &&
      !ports.updateStepChanged(updateDraft, ports.resolvedDealDate(date)) &&
      !pendingCommand(ports.getCommandState(), nextStepKey(id))
    ) {
      const before = updateDraft.reviewed.currentStep;
      const after = partnerDealStep(detail, state.selfActor);
      if (before?.id !== after?.id || before?.change_id !== after?.change_id) ports.discardUpdate(id);
    }
  }

  function patchDetailRead(fresh: HTMLElement, detail: Detail) {
    const read = fresh.dataset.detailRead;
    const current = requiredElement("panelBody").querySelector<HTMLElement>(`[data-detail-read="${read}"]`);
    if (!current) return;
    if (read === "checklist") {
      ports.updateChecklist(detail);
      return;
    }
    if (read === "suggested") {
      ports.patchSuggestions(current, fresh);
      return;
    }
    if (read === "invoice" && current.querySelector("#dealInstallment")) {
      const summary = current.querySelector("[data-invoice-summary]");
      const next = fresh.querySelector("[data-invoice-summary]");
      if (summary && next && !sameChildren(summary, next)) summary.replaceWith(next);
      if (next) return;
    }
    if (keepsDetailRead(current, fresh)) return;
    if (!sameChildren(current, fresh)) replaceDetailRead(current, fresh, detail);
  }

  function replaceDetailRead(current: HTMLElement, fresh: HTMLElement, detail: Detail) {
    const view = detailReadView(current);
    const read = fresh.dataset.detailRead;
    if (read === "updates") ports.disposeActivityAttribution();
    let shown = fresh;
    if (read === "activity") {
      ports.disposeActivityPane();
      shown = replaceActivityRead(current, fresh, view.focused);
    } else current.replaceWith(fresh);
    if (read === "client-website" && ports.getWorkspaceTab() === "client-portal") ports.mountClientPortal();
    if (read === "add-critical-date") {
      const formEl = byId("detailAddDateForm");
      const form = formEl instanceof window.HTMLFormElement ? formEl : null;
      ports.enhanceDealDate(form && namedControl(form, "due_on", window.HTMLInputElement), "Date");
    }
    if (read === "invoice") ports.mountDealInstallment(detail);
    if (read === "updates") ports.mountPanelActivityAttribution();
    if (read === "activity") ports.mountActivityPane(detail);
    restoreDetailReadView(shown, view);
    restoreDetailFocus(shown, view.focused);
  }

  type DetailReadView = ReturnType<typeof detailReadView>;
  // What the partner has open, scrolled or half-answered in a read about to be replaced.
  function detailReadView(current: HTMLElement) {
    return {
      expanded: new Set(
        [...current.querySelectorAll(".deal-note details[open]")].map(
          (n) => requiredClosest(n, ".deal-note").dataset.id,
        ),
      ),
      focused: current.contains(document.activeElement) ? document.activeElement : null,
      historyOpen: current.querySelector<HTMLDetailsElement>(".updates-history")?.open,
      openDate: [...current.querySelectorAll(".date-panel")].find((n) => n.matches(":popover-open"))?.id,
      openMeetings: new Set(
        [...current.querySelectorAll<HTMLElement>("details[data-meeting-id][open]")].map((n) => n.dataset.meetingId),
      ),
      dateAsks: [...current.querySelectorAll("[data-date-decision] .date-reason:not([hidden])")].map(
        (n): [string | undefined, string, string] => [
          requiredClosest(n, "form").dataset.dateDecision,
          requiredChild<HTMLButtonElement>(n, '[type="submit"]').value,
          requiredChild<HTMLInputElement>(n, "input").value,
        ],
      ),
      oldScroll: current.scrollLeft,
      pathScroll: current.querySelector(".deal-path")?.scrollLeft,
      activityScroll: current.querySelector(".activity-list")?.scrollTop ?? null,
      openTodos: new Set(
        [...current.querySelectorAll("[data-todo] > details[open]")].map((n) => n.parentElement?.dataset.todo),
      ),
    };
  }

  function restoreDetailReadView(fresh: HTMLElement, view: DetailReadView) {
    fresh.scrollLeft = view.oldScroll;
    if (view.openDate) document.getElementById(view.openDate)?.showPopover();
    if (view.activityScroll !== null) {
      const list = fresh.querySelector(".activity-list");
      if (list) list.scrollTop = view.activityScroll;
    }
    fresh.querySelectorAll<HTMLDetailsElement>("[data-todo] > details").forEach((n) => {
      n.open ||= view.openTodos.has(n.parentElement?.dataset.todo);
    });
    const path = fresh.querySelector(".deal-path");
    if (path && view.pathScroll !== undefined) path.scrollLeft = view.pathScroll;
    const history = fresh.querySelector<HTMLDetailsElement>(".updates-history");
    if (view.historyOpen && history) history.open = true;
    fresh.querySelectorAll<HTMLElement>(".deal-note").forEach((n) => {
      if (view.expanded.has(n.dataset.id)) requiredChild<HTMLDetailsElement>(n, "details").open = true;
    });
    fresh.querySelectorAll<HTMLDetailsElement>("details[data-meeting-id]").forEach((n) => {
      n.open = view.openMeetings.has(n.dataset.meetingId);
    });
    for (const [id, resolution, reason] of view.dateAsks) {
      const form = fresh.querySelector<HTMLFormElement>(`[data-date-decision="${escapeSelector(String(id))}"]`);
      if (!form?.querySelector(`[data-date-ask="${resolution}"]`)) continue;
      askDateReason(form, resolution);
      requiredChild<HTMLInputElement>(form, '[name="reason"]').value = reason;
    }
  }

  function updateDetailTimestamp() {
    const at = now().toISOString();
    const recordPanel = byId("recordPanel");
    if (recordPanel) recordPanel.dataset.updated = at;
    const time = byId("detailUpdated");
    if (time instanceof window.HTMLTimeElement) {
      time.dateTime = at;
      time.textContent = updatedLabel(at);
    }
  }

  async function refreshEvidence(detail: Detail, id: string, seq = panelReadSequence) {
    const evidence = await readEvidence(detail);
    if (state.panelDeal !== id || seq !== panelReadSequence) return;
    const section = byId("panelEvidenceSection");
    if (!(section instanceof window.HTMLDetailsElement) || !section.open) return;
    const root = requiredElement("panelEvidence");
    const template = document.createElement("div");
    template.replaceChildren(fragment(evidenceNodes(el, evidence)));
    if (sameChildren(root, template)) return;
    const expanded = new Set(
      [...root.querySelectorAll("details[open]")].map((n) => n.querySelector("summary")?.textContent),
    );
    root.replaceChildren(...template.childNodes);
    root.querySelectorAll("details").forEach((n) => {
      if (expanded.has(n.querySelector("summary")?.textContent)) n.open = true;
    });
  }

  function mountPanelClientCopy(detail: Detail) {
    const host = byId("deal-client-copy");
    const canPrepare = detail.checklist?.workflow?.state === "current";
    const snapshot = detail.client_copy?.latest_released?.snapshot_id;
    const latestReleased = typeof snapshot === "string" ? snapshot : null;
    if (host && !host.firstElementChild && (canPrepare || latestReleased)) {
      ports.mountClientCopy(host, { deal: detail.deal.id, canPrepare, latestReleased }, ports.requireClient());
    }
  }

  function paintPanel(detail: Detail) {
    ports.disposeDealPlan();
    ports.showPanelTitle(dealName(detail.deal.name));
    ports.renderWorkspaceFacts(detail);
    ports.disposeOverviewPanels();
    dealDocumentsPanel?.dispose();
    dealDocumentsPanel = null;
    dealToursPanel?.dispose();
    dealToursPanel = null;
    const engineMode = ports.getPrivateSession()?.engineSignIn;
    ports.disposePanelCallReview();
    const panelBody = requiredElement("panelBody");
    panelBody.replaceChildren(fragment(ports.workspaceHtml(detail, engineMode)));
    ports.mountCommandCenter(detail, engineMode);
    // A link to a checklist item opens Deal details, where the Command Center keeps the path.
    if (ports.focusedChecklistItem(detail.deal.id))
      ports.revealOverviewControl(panelBody.querySelector(".deal-path [data-focused]"));
    mountDetailDateEditors();
    mountPanelClientCopy(detail);
    ports.mountChecklist(detail);
    ports.mountDealInstallment(detail);
    mountPanelHeldInvoices(detail);
    mountPanelDealSkills(detail);
    ports.loadSuggestionEmails(detail);
    ports.readProposalAsks(detail);
    ports.mountActivityPane(detail);
    const focusedTodo = panelBody.querySelector<HTMLElement>(".deal-path [data-focused] > summary");
    focusedTodo?.focus({ preventScroll: true });
    focusedTodo?.scrollIntoView?.({ block: "center", inline: "center" });
    if (!focusedTodo) ports.revealCurrentPhase();
    ports.disposeActivityAttribution();
    ports.disposePanelEmailFollowups();
    ports.syncUpdateForm();
    const updateDraft = ports.getUpdateDraft();
    const noteEditor = byId("detailNoteEditor");
    const stepEditor = byId("detailNextStepEditor");
    const updateForm = byId("detailUpdateForm");
    if (
      noteEditor instanceof window.HTMLDetailsElement &&
      stepEditor instanceof window.HTMLDetailsElement &&
      updateForm instanceof window.HTMLFormElement &&
      updateDraft
    ) {
      noteEditor.open = Boolean(updateDraft.text);
      stepEditor.open = !requiredChild(updateForm, "[data-discard-update]").hidden;
    }
    updateDetailTimestamp();
    dealToursPanel = createDealToursPanel(detail, engineMode);
    dealDocumentsPanel = createDealDocumentsPanel(detail);
    ports.selectWorkspaceTab(ports.getPendingWorkspaceTab() ?? ports.getWorkspaceTab(), { updateUrl: false });
    // Focus the deep-linked activity pane on first paint so a racing board refresh cannot delay it.
    if (ports.consumePendingActivityFocus()) {
      ports.openDealActivity();
      ports.focusOpenActivityItem();
    }
    ports.mountPanelActivityAttribution();
    void ports.mountPanelEmailFollowups(detail.deal.id);
  }

  function mountDetailDateEditors() {
    const updateFormEl = byId("detailUpdateForm");
    const updateForm = updateFormEl instanceof window.HTMLFormElement ? updateFormEl : null;
    ports.enhanceDealDate(
      updateForm && namedControl(updateForm, "date", window.HTMLInputElement),
      "Next date",
      (raw) => {
        const updateDraft = ports.getUpdateDraft();
        if (!updateDraft) return;
        updateDraft.date = raw;
        ports.syncUpdateForm();
      },
    );
    const addDateFormEl = byId("detailAddDateForm");
    const addDateForm = addDateFormEl instanceof window.HTMLFormElement ? addDateFormEl : null;
    ports.enhanceDealDate(addDateForm && namedControl(addDateForm, "due_on", window.HTMLInputElement), "Date");
  }

  function mountPanelHeldInvoices(detail: Detail) {
    const heldInvoices = byId("dealHeldInvoices");
    if (!heldInvoices) return;
    const client = ports.requireClient();
    if (!holdsInvoices(client)) return;
    const { id } = detail.deal;
    heldInvoicePanel = ports.mountHeldInvoices(heldInvoices, {
      read: (signal) => client.getHeldInvoices(id, signal),
      apply: (invoice, selection) => client.applyHeldInvoice(id, invoice, selection),
      dateWords: dateCaption,
      onApplied() {
        ports.requireBoardSync().requestRefresh("deal-update");
        if (state.panelDeal === id) void refreshPanel({ fresh: true });
      },
    });
  }

  function mountPanelDealSkills(detail: Detail) {
    const session = ports.getPrivateSession();
    const skillHost = byId("dealPortalWebsiteSkill");
    const websiteSkills = skillHost ? [skillHost] : [];
    if (websiteSkills.length && session) {
      const docRequest = async (path: string, init: RequestInit) => {
        const response = await session.fetch(path, init);
        await session.verify({ fresh: true });
        return response;
      };
      dealSkillsPanel = ports.mountDealSkills(
        websiteSkills,
        detail.deal.id,
        () => Boolean(state.panelDetail?.deal.client_portal_url),
        docRequest,
      );
    }
  }

  function createDealToursPanel(detail: Detail, engineMode: boolean | undefined): DealToursPanel {
    const planTours = ports.planTours();
    if (engineMode && !planTours) byId("workspace-tours")?.setAttribute("data-tours-planner", "unavailable");
    let toursDisposed = false,
      toursLoading = false,
      toursMounted: ToursMount | undefined;
    const panel: DealToursPanel = {
      async load() {
        if (toursDisposed || toursLoading || toursMounted) return;
        toursLoading = true;
        const root = requiredElement("dealToursContent");
        root.textContent = "Loading tours…";
        if (engineMode && !planTours) {
          root.textContent = "Tour planning is unavailable.";
          toursLoading = false;
          return;
        }
        try {
          if (planTours) {
            const { mountDealTourPlans } = await loadTourPlans();
            if (!toursDisposed)
              toursMounted = mountDealTourPlans(root, {
                dealId: detail.deal.id,
                properties: state.panelDetail?.properties,
                request: ports.dealFetch,
                initialTourId: new URLSearchParams(window.location.search).get("tour"),
                tourSaved: () => void refreshPanel({ changed: true }),
              });
            return;
          }
          const [{ mountDealTours }, { createPlannerClient }] = await loadTours();
          if (toursDisposed) return;
          root.replaceChildren();
          toursMounted = mountDealTours(root, {
            dealId: detail.deal.id,
            client: createPlannerClient(),
            readOnly: detail.next_deal_saves === true || ports.dealsSaveToEngine(),
            initialTourId: new URLSearchParams(window.location.search).get("tour"),
            navigate: (url, push) =>
              ports.writeWorkspaceHistory(
                { ...window.history.state, ...(push ? { doctorcreTourWorkspace: detail.deal.id } : {}) },
                url,
                push,
              ),
          });
        } catch {
          if (!toursDisposed) {
            root.textContent = "Tours unavailable. ";
            // eslint-disable-next-line no-restricted-syntax -- Only a click on the failed-load button reloads tours; nothing reloads on its own.
            root.append(retryButton(document, "Retry tours", () => void panel.load()));
          }
        } finally {
          toursLoading = false;
        }
      },
      refresh() {
        return toursMounted && "refresh" in toursMounted ? toursMounted.refresh() : undefined;
      },
      hasUnsavedChanges() {
        return toursMounted?.hasUnsavedChanges() || false;
      },
      confirmLeave() {
        return toursMounted?.confirmLeave() ?? Promise.resolve(true);
      },
      dispose() {
        toursDisposed = true;
        toursMounted?.dispose();
      },
    };
    return panel;
  }

  function createDealDocumentsPanel(detail: Detail): DealDocumentsPanel {
    let documentsDisposed = false,
      documentsLoading = false,
      analysisLoading = false,
      uploadMounted: DealDocumentUploadHandle | undefined,
      listMounted: DealDocumentsListHandle | undefined,
      offerRoundsMounted: DealOfferRoundsHandle | undefined,
      rfpLoiMounted: DealRfpLoiHandle | undefined,
      documentsModule: DocumentsModule<Client> | null = null;
    const documentsMounted = () => uploadMounted ?? listMounted;
    const fromEngine = isEngineDealDetail(detail);
    const currentOffersMeta = () => ({
      propertyLabels: new Map(
        (state.panelDetail?.properties || []).map((prop) => [prop.id, prop.name || prop.address || ""]),
      ),
      documentNames: new Map((state.panelDetail?.documents || []).map((doc) => [doc.id, doc.name])),
    });
    const saveCounterofferNote = async (payload: { text: string }) => {
      const result = await ports.runFollowUp(`offer-note:${detail.deal.id}`, {
        verb: "add-deal-note",
        args: { deal: detail.deal.id, text: payload.text },
        summary: "Counteroffer note",
      });
      if (result?.status !== "ok") throw Error(result?.message || "Note not confirmed");
      ports.requireBoardSync().requestRefresh("deal-update");
      if (state.panelDeal === detail.deal.id) await refreshPanel({ changed: true });
    };
    const syncOfferRounds = () => {
      if (documentsDisposed || !documentsModule) return;
      const offersRoot = byId("dealOfferRounds");
      if (!offersRoot) return;
      const offers = Array.isArray(state.panelDetail?.offers) ? state.panelDetail.offers : [];
      const meta = currentOffersMeta();
      if (offerRoundsMounted) {
        offerRoundsMounted.update(offers, meta);
        return;
      }
      if (!UUID.test(detail.deal.id)) {
        offersRoot.replaceChildren(emptyOfferRounds(document));
        return;
      }
      offersRoot.replaceChildren();
      offerRoundsMounted = documentsModule.mountDealOfferRounds(offersRoot, {
        dealId: detail.deal.id,
        dealName: dealName(detail.deal.name),
        offers,
        propertyLabels: meta.propertyLabels,
        documentNames: meta.documentNames,
        ...(fromEngine
          ? {
              onSaveDealNote: saveCounterofferNote,
              onOpenDocument: (documentId: string) => ports.openFiledDocumentText(documentId),
            }
          : {}),
      });
    };
    const mountDocuments = (module: DocumentsModule<Client>, root: HTMLElement) => {
      root.replaceChildren();
      if (fromEngine)
        uploadMounted = module.mountDealDocumentUpload(root, {
          dealId: detail.deal.id,
          dealKind: detail.deal.kind ?? null,
          documents: requirePanelDetail(state.panelDetail).documents,
          request: ports.dealFetch,
          async refreshDocuments() {
            await refreshPanel({ changed: true });
            return documentsDisposed ? [] : requirePanelDetail(state.panelDetail).documents;
          },
        });
      else listMounted = module.mountDealDocuments(root, { dealId: detail.deal.id, client: ports.requireClient() });
    };
    const mountPackages = (module: DocumentsModule<Client>, packageRoot: HTMLElement) => {
      const revision = requirePanelDetail(state.panelDetail).deal.seen;
      rfpLoiMounted = module.mountDealRfpLoi(packageRoot, {
        dealId: detail.deal.id,
        request: ports.dealFetch,
        ...(revision === undefined ? {} : { revision }),
      });
    };
    // Ready once the upload form or list (when this deal has one) and the packages (when their slot exists) are mounted.
    const documentsReady = (packageRoot: HTMLElement | null) => {
      const needsUpload = !fromEngine || Boolean(detail.next_deal_saves);
      return (!needsUpload || Boolean(documentsMounted())) && (!packageRoot || Boolean(rfpLoiMounted));
    };
    const showDocumentsFailure = (root: HTMLElement) => {
      root.textContent = fromEngine ? "Upload form unavailable. " : "Documents unavailable. ";
      root.append(
        // eslint-disable-next-line no-restricted-syntax -- Only a click on the failed-load button reloads documents; nothing reloads on its own.
        retryButton(document, fromEngine ? "Retry upload form" : "Retry documents", () => void panel.load()),
      );
    };
    const panel: DealDocumentsPanel = {
      async load() {
        if (documentsDisposed || documentsLoading) return;
        const packageRoot = fromEngine ? byId("dealRfpLoi") : null;
        if (documentsReady(packageRoot)) return;
        documentsLoading = true;
        const root = fromEngine ? byId("deal-document-upload") : byId("workspace-documents");
        if (root && !documentsMounted()) root.textContent = fromEngine ? "Loading upload form…" : "Loading documents…";
        try {
          documentsModule ??= await loadDocuments();
          if (documentsDisposed) return;
          if (root && !documentsMounted()) mountDocuments(documentsModule, root);
          if (packageRoot && !rfpLoiMounted) mountPackages(documentsModule, packageRoot);
        } catch {
          if (!documentsDisposed && root && !documentsMounted()) showDocumentsFailure(root);
        } finally {
          documentsLoading = false;
        }
      },
      async loadAnalysis() {
        if (documentsDisposed || analysisLoading || offerRoundsMounted) return;
        const offersRoot = byId("dealOfferRounds");
        if (!offersRoot) return;
        analysisLoading = true;
        offersRoot.textContent = "Loading deal analysis…";
        try {
          documentsModule ??= await loadDocuments();
          if (documentsDisposed) return;
          syncOfferRounds();
        } catch {
          if (!documentsDisposed && !offerRoundsMounted) {
            offersRoot.textContent = "Deal analysis unavailable. ";
            // eslint-disable-next-line no-restricted-syntax -- Only a click on the failed-load button reloads deal analysis; nothing reloads on its own.
            offersRoot.append(retryButton(document, "Retry deal analysis", () => void panel.loadAnalysis()));
          }
        } finally {
          analysisLoading = false;
        }
      },
      refresh() {
        if (fromEngine) {
          uploadMounted?.update(requirePanelDetail(state.panelDetail).documents);
          rfpLoiMounted?.refresh(requirePanelDetail(state.panelDetail).deal.seen);
          if (offerRoundsMounted) syncOfferRounds();
          else if (ports.getWorkspaceTab() === "analysis") void panel.loadAnalysis();
        } else {
          if (offerRoundsMounted) syncOfferRounds();
          return listMounted?.refresh();
        }
      },
      hasUnsavedChanges() {
        return uploadMounted?.hasUnsavedChanges() || false;
      },
      confirmLeave() {
        return uploadMounted?.confirmLeave() ?? true;
      },
      dispose() {
        documentsDisposed = true;
        documentsMounted()?.dispose();
        offerRoundsMounted?.dispose();
        rfpLoiMounted?.dispose();
      },
    };
    return panel;
  }

  return {
    restoreDetailFocus,
    replaceActivityRead,
    refreshPanel,
    readPanel,
    patchPanel,
    discardStaleStepDraft,
    patchDetailRead,
    keepsDetailRead,
    replaceDetailRead,
    detailReadView,
    restoreDetailReadView,
    updateDetailTimestamp,
    refreshEvidence,
    mountPanelClientCopy,
    paintPanel,
    mountDetailDateEditors,
    mountPanelHeldInvoices,
    mountPanelDealSkills,
    createDealToursPanel,
    createDealDocumentsPanel,
    invalidateReads() {
      return ++panelReadSequence;
    },
    readSequence() {
      return panelReadSequence;
    },
    disposeOverviewSubPanels() {
      heldInvoicePanel?.dispose();
      heldInvoicePanel = null;
      dealSkillsPanel?.dispose();
      dealSkillsPanel = null;
    },
    disposeSubPanels() {
      dealDocumentsPanel?.dispose();
      dealDocumentsPanel = null;
      dealToursPanel?.dispose();
      dealToursPanel = null;
    },
    getToursPanel: () => dealToursPanel,
    getDocumentsPanel: () => dealDocumentsPanel,
    getHeldInvoicePanel: () => heldInvoicePanel,
    getDealSkillsPanel: () => dealSkillsPanel,
  };
}
