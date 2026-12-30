import { dom } from "../dom.ts";
import { dealPlaceholder, dealTabs, requestedDealTab } from "../page-placeholders.ts";
import { stepUnavailable, type takeQuickAdd } from "../quick-add.ts";
import type { openEngineClientWebsite } from "./client-portal-link.ts";
import type { createDealActivityPane } from "./deal-activity-pane.ts";
import type { OpenFiledDocumentTextOptions } from "./deal-filed-documents.ts";
import type { createDealMoveController } from "./deal-move-controller.ts";
import { type createDealSuggestions, namedControl, type SuggestionRow } from "./deal-suggestions.ts";
import type { mountActivityAttribution } from "./deal-timeline.ts";
import { isEngineDealDetail } from "./local-deals-model.ts";
import { columnBySlug, dealName } from "./pipeline-model.ts";
import type { SessionBoundary } from "./private-session.ts";
import { dealsPageOrigin, returnToDealsPage } from "./routes.ts";
import { pageScroller } from "./touch-layout.ts";
import { formatCalendarDate } from "./visual-system.ts";

type QuickAddAction = NonNullable<ReturnType<typeof takeQuickAdd>>;
type DealRecordAction = Extract<QuickAddAction, { deal: string }>;
const isDealRecordAction = (action: QuickAddAction): action is DealRecordAction =>
  action.kind !== "deal" && action.kind !== "prospect";

type NavigationWindow = Pick<
  Window & typeof globalThis,
  | "document"
  | "history"
  | "location"
  | "Element"
  | "HTMLInputElement"
  | "HTMLSelectElement"
  | "MutationObserver"
  | "ResizeObserver"
  | "innerHeight"
  | "addEventListener"
> & { CSS: Pick<typeof CSS, "escape"> };
type NavigationDeal = { id: string; name: string; seen?: number | undefined };
type NavigationDetail = {
  deal: NavigationDeal;
  next_deal_saves?: boolean | undefined;
  email_follow_ups?: readonly SuggestionRow[] | undefined;
};
type NavigationState<Detail> = {
  deals: ReadonlyMap<string, NavigationDeal>;
  boardRead: boolean;
  nextDealSaves: boolean;
  selfActor: string | null;
  view: string;
  pickedForDoc: string | null;
  panelDeal: string | null;
  panelDetail: Detail | null;
  panelStepId: string | null;
  panelReturnTo: string | null;
};
type PanelMount = { refresh(): Promise<void>; dispose(): void };
type CallReviewOptions<Client> = {
  dealIds: string[];
  client: Client;
  dateLabel(value: string): string | null;
  phaseLabel(value: string): string;
  onChange(): void;
};
type EmailFollowupsOptions<Client> = {
  container: HTMLElement;
  client: Client;
  deal: string;
  onChange(): void;
};
type WorkspacePanel = {
  getDocumentsPanel(): { confirmLeave(): boolean } | null | undefined;
  getToursPanel(): { confirmLeave(): boolean | Promise<boolean> } | null | undefined;
  disposeSubPanels(): void;
  invalidateReads(): void;
};
type NavigationPorts<Detail extends NavigationDetail, Client> = {
  window: NavigationWindow;
  $<T extends HTMLElement = HTMLElement>(id: string): T;
  incomingScope: URLSearchParams;
  state: NavigationState<Detail>;
  tabs: { current: string; pending: string | null; timelineType: string };
  requiredChild<T extends Element = HTMLElement>(root: ParentNode, selector: string): T;
  requireClient(): Client;
  getSession(): Pick<SessionBoundary, "revoked" | "engineSignIn"> | null;
  showToast(message: string, options: { error: true }): void;
  getPanel(): WorkspacePanel;
  activity: Pick<
    ReturnType<typeof createDealActivityPane<Detail>>,
    | "closeFind"
    | "reset"
    | "showActivityFind"
    | "chooseFilter"
    | "showActivityItem"
    | "loadActivityThread"
    | "toggleFullEmails"
  >;
  suggestions: Pick<
    ReturnType<typeof createDealSuggestions>,
    "suggestionChanged" | "handoffProposal" | "suggestionOwnerEdit" | "setSuggestionEdit" | "closeSuggestionEdit"
  >;
  disposeDealPlan(): void;
  disposeOverviewPanels(): void;
  closeWorkflowTodo(): void;
  closeFiledDocumentText(): void;
  openFiledDocumentText(id: string, options: Omit<OpenFiledDocumentTextOptions, "documentId">): void;
  openOverviewProperty(id: string): void;
  unmountDealSharedNote(id: string | null): void;
  selectDocRecord(kind: "deal", id: string | null): void;
  releaseDealRead(): void;
  showPanelTitle(name: string): void;
  fitPanelTitle(): void;
  revealOverviewControl<T extends Element>(node: T | null | undefined): T | null | undefined;
  selectWorkspaceTab(tab: string): void;
  closePathQuestion(options: { focus: boolean }): void;
  resetUpdateDraft(): void;
  resolvedDealDate(input: HTMLInputElement): string | null | undefined;
  canEditOwnDealStep(detail: Detail | null): boolean;
  openAddDeal(): Promise<unknown>;
  runFollowUp: ReturnType<typeof createDealMoveController>["runFollowUp"];
  refusePanelDetail(error: unknown): void;
  refreshPanel(options?: { changed?: boolean; fresh?: boolean }): Promise<boolean>;
  openEngineClientWebsite: typeof openEngineClientWebsite;
  mountActivityAttribution: typeof mountActivityAttribution;
  loadCallReview(): Promise<{
    mountEngineCallReview(container: HTMLElement, options: CallReviewOptions<Client>): PanelMount;
  }>;
  loadEmailFollowups(): Promise<{ mountEmailFollowups(options: EmailFollowupsOptions<Client>): PanelMount }>;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

export function createDealWorkspaceNavigationController<Detail extends NavigationDetail, Client>({
  window,
  $,
  incomingScope,
  state,
  tabs,
  requiredChild,
  requireClient,
  getSession,
  showToast,
  getPanel,
  activity,
  suggestions,
  disposeDealPlan,
  disposeOverviewPanels,
  closeWorkflowTodo,
  closeFiledDocumentText,
  openFiledDocumentText,
  openOverviewProperty,
  unmountDealSharedNote,
  selectDocRecord,
  releaseDealRead,
  showPanelTitle,
  fitPanelTitle,
  revealOverviewControl,
  selectWorkspaceTab,
  closePathQuestion,
  resetUpdateDraft,
  resolvedDealDate,
  canEditOwnDealStep,
  openAddDeal,
  runFollowUp,
  refusePanelDetail,
  refreshPanel,
  openEngineClientWebsite,
  mountActivityAttribution,
  loadCallReview,
  loadEmailFollowups,
}: NavigationPorts<Detail, Client>) {
  const { document, history, location } = window;
  const { el, fragment } = dom(document);

  let pendingActivityFocus = false;
  let boardScroll = 0;
  history.scrollRestoration = "manual";
  let workspaceHistory: unknown = history.state;
  function writeWorkspaceHistory(data: unknown, url: string | URL, push = false) {
    const index =
      Number((isRecord(workspaceHistory) ? workspaceHistory.doctorcreWorkspaceIndex : undefined) ?? 0) + Number(push);
    workspaceHistory = { ...(isRecord(data) ? data : null), doctorcreWorkspaceIndex: index };
    history[push ? "pushState" : "replaceState"](workspaceHistory, "", url);
  }
  writeWorkspaceHistory(history.state, location.href);

  async function openWorkspace(
    dealId: string,
    trigger?: Element | null,
    { fromHistory = false }: { fromHistory?: boolean } = {},
  ) {
    closeWorkflowTodo();
    const documentsPanel = getPanel().getDocumentsPanel();
    if (!fromHistory && documentsPanel && !documentsPanel.confirmLeave()) return;
    const toursPanel = getPanel().getToursPanel();
    if (!fromHistory && toursPanel && !(await toursPanel.confirmLeave())) return;
    disposeDealPanels();
    closeFiledDocumentText();
    selectDocRecord("deal", dealId);
    disposeActivityAttribution();
    disposePanelCallReview();
    disposePanelEmailFollowups();
    if (!state.panelDeal) boardScroll = history.state?.boardScroll ?? pageScroller(document).scrollTop;
    const scope = new URLSearchParams(location.search);
    const link = workspaceLink(scope, dealId);
    state.panelStepId = link.focusStep ? scope.get("step") : null;
    resetDealActivity(link);
    getPanel().invalidateReads();
    $<HTMLDialogElement>("dealUnansweredDialog")?.close();
    state.panelDeal = dealId;
    state.panelDetail = null;
    resetUpdateDraft();
    if (!fromHistory) pushWorkspaceUrl(dealId);
    showWorkspaceShell(dealId, trigger, link);
    await refreshPanel();
    openWorkspaceLinks(dealId, scope, link);
    if (link.focusStep && state.panelDeal === dealId) await focusLinkedStep(dealId);
  }
  function disposeDealPanels() {
    disposeDealPlan();
    disposeOverviewPanels();
    getPanel().disposeSubPanels();
  }
  type WorkspaceLink = ReturnType<typeof workspaceLink>;
  // What a deal link asks the workspace to open: a tab, an activity item, a property, a document or a step.
  function workspaceLink(scope: URLSearchParams, dealId: string) {
    const matchesDeal = scope.get("deal") === dealId;
    const activity = matchesDeal ? scope.get("activity") : null;
    const linkedNote = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(activity ?? "") ? activity : null;
    const linkedActivity =
      matchesDeal &&
      !scope.has("property") &&
      (linkedNote || ["activity", "timeline", "correspondence"].includes(scope.get("tab") ?? ""));
    const linkedPage = matchesDeal ? Number(scope.get("page")) : NaN;
    return {
      focusStep: matchesDeal && scope.get("focus") === "next-step",
      matchesDeal,
      linkedNote,
      linkedTab: matchesDeal ? requestedDealTab(scope) : "overview",
      linkedActivity,
      linkedEmail: linkedActivity ? scope.get("email") : null,
      linkedProperty: matchesDeal && scope.get("property"),
      linkedDocument: matchesDeal ? scope.get("document") : null,
      linkedExtraction: matchesDeal ? scope.get("extraction") : null,
      linkedPage: Number.isInteger(linkedPage) && linkedPage >= 1 ? linkedPage : undefined,
    };
  }
  function resetDealActivity({ linkedNote, linkedEmail }: WorkspaceLink) {
    tabs.timelineType = "";
    activity.closeFind();
    unmountDealSharedNote(state.panelDeal);
    activity.reset(linkedNote ? `notes:${linkedNote}` : linkedEmail ? `emails:${linkedEmail}` : null);
  }
  function pushWorkspaceUrl(dealId: string) {
    const url = new URL(location.href);
    if (url.searchParams.get("deal") === dealId) return;
    for (const key of [...url.searchParams.keys()]) {
      if (!["owner", "view", "mode"].includes(key)) url.searchParams.delete(key);
    }
    url.searchParams.set("deal", dealId);
    writeWorkspaceHistory({ ...history.state, boardScroll: pageScroller(document).scrollTop }, location.href);
    writeWorkspaceHistory({ doctorcreDealWorkspace: true }, url, true);
  }
  function showWorkspaceShell(dealId: string, trigger: Element | null | undefined, link: WorkspaceLink) {
    state.panelReturnTo = trigger?.closest<HTMLElement>(".kanban-card")?.dataset.id || dealId;
    showPanelTitle(state.deals.get(dealId)?.name || "Deal");
    document.title = "Deal · DoctorCRE";
    $("panelBody").replaceChildren(dealPlaceholder(document));
    $("workspaceFacts").replaceChildren();
    $("workspaceSigning").replaceChildren();
    $("workspaceTabs").replaceChildren(
      ...dealTabs(document, link.linkedTab).map((tab) => {
        tab.classList.add("v2-tab");
        return tab;
      }),
    );
    tabs.current = requiredChild($("workspaceTabs"), '[aria-selected="true"]').dataset.workspaceTab ?? link.linkedTab;
    tabs.pending = link.linkedTab;
    pendingActivityFocus = Boolean(link.linkedActivity);
    disposeDealPlan();
    $("main").hidden = true;
    $("recordPanel").hidden = false;
    document.body.classList.add("workspace-open");
    fitPanelTitle();
    pageScroller(document).scrollTo({ top: 0, behavior: "instant" });
    $("panelTitle").focus({ preventScroll: true });
  }
  function openWorkspaceLinks(dealId: string, scope: URLSearchParams, link: WorkspaceLink) {
    if (state.panelDeal === dealId && link.linkedProperty) openOverviewProperty(link.linkedProperty);
    if (
      state.panelDeal === dealId &&
      link.matchesDeal &&
      !link.linkedActivity &&
      !link.linkedProperty &&
      scope.has("tab") &&
      scope.get("tab") !== link.linkedTab
    ) {
      const canonical = new URL(location.href);
      canonical.searchParams.set("tab", link.linkedTab);
      writeWorkspaceHistory(workspaceHistory, canonical);
    }
    const proposal = link.matchesDeal && scope.get("proposal");
    if (proposal && state.panelDeal === dealId) {
      const selected = revealOverviewControl(document.getElementById(`suggestion-${proposal}`));
      selected?.focus({ preventScroll: true });
      selected?.scrollIntoView({ block: "center" });
    }
    if (state.panelDeal === dealId && history.state?.doctorcreDocumentText) {
      openFiledDocumentText(history.state.doctorcreDocumentText, { fromHistory: true });
    } else if (state.panelDeal === dealId && link.linkedDocument) {
      openFiledDocumentText(link.linkedDocument, {
        fromUrl: true,
        initialExtractionId: link.linkedExtraction,
        ...(link.linkedPage === undefined ? {} : { initialPage: link.linkedPage }),
      });
    }
  }
  // A link to the next step waits for the page and its fonts, then keeps the step in view while the panel settles.
  async function focusLinkedStep(dealId: string) {
    if (document.readyState !== "complete")
      await new Promise((resolve) => window.addEventListener("load", resolve, { once: true }));
    await document.fonts.ready;
    if (state.panelDeal !== dealId) return;
    const current = new URL(location.href);
    const step = state.panelStepId;
    const selector = step === null ? "" : window.CSS.escape(step);
    const target =
      step === null
        ? $<HTMLTextAreaElement>("dealUpdateStep")
        : $("panelBody").querySelector<HTMLElement>(
            `[data-detail-focus="next-step-${selector}"], [data-deal-item="${selector}"]`,
          );
    if (target) {
      revealOverviewControl(target);
      if (step === null) $<HTMLDetailsElement>("detailNextStepEditor").open = true;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "center", behavior: "instant" });
      const observer = new window.ResizeObserver(() => {
        if (document.activeElement !== target) return observer.disconnect();
        const rect = target.getBoundingClientRect();
        if (rect.bottom > window.innerHeight || rect.top < 0)
          target.scrollIntoView({ block: "center", behavior: "instant" });
      });
      observer.observe($("recordPanel"));
      target.addEventListener("blur", () => observer.disconnect(), { once: true });
    }
    current.searchParams.delete("focus");
    current.searchParams.delete("step");
    writeWorkspaceHistory(history.state, current);
  }
  async function closeWorkspace({ fromHistory = false }: { fromHistory?: boolean } = {}) {
    const documentsPanel = getPanel().getDocumentsPanel();
    if (!fromHistory && documentsPanel && !documentsPanel.confirmLeave()) return;
    const toursPanel = getPanel().getToursPanel();
    if (!fromHistory && toursPanel && !(await toursPanel.confirmLeave())) return;
    disposeDealPanels();
    if (!fromHistory && history.state?.doctorcreDealWorkspace) {
      history.back();
      return;
    }
    if (!fromHistory && incomingScope.has("deal")) {
      const origin = dealsPageOrigin("review") || dealsPageOrigin("national");
      if (origin) {
        returnToDealsPage(origin);
        return;
      }
    }
    activity.closeFind();
    selectDocRecord("deal", state.pickedForDoc);
    releaseDealRead();
    getPanel().invalidateReads();
    const id = state.panelReturnTo;
    disposeActivityAttribution();
    disposePanelCallReview();
    disposePanelEmailFollowups();
    if (!fromHistory) {
      const url = new URL(location.href);
      for (const key of [
        "deal",
        "checklist",
        "property",
        "tab",
        "tour",
        "focus",
        "step",
        "item",
        "email",
        "document",
        "extraction",
        "page",
      ])
        url.searchParams.delete(key);
      writeWorkspaceHistory({}, url, true);
    }
    closeFiledDocumentText();
    $<HTMLDialogElement>("dealUnansweredDialog")?.close();
    $("recordPanel").hidden = true;
    $("main").hidden = false;
    document.body.classList.remove("workspace-open");
    document.title = "Deals · DoctorCRE";
    unmountDealSharedNote(state.panelDeal);
    tabs.pending = null;
    pendingActivityFocus = false;
    state.panelDeal = null;
    state.panelStepId = null;
    state.panelDetail = null;
    pageScroller(document).scrollTo(0, history.state?.boardScroll ?? boardScroll);
    state.panelReturnTo = null;
    if (id)
      document
        .querySelector<HTMLElement>(`.kanban-card[data-id="${window.CSS.escape(id)}"]`)
        ?.focus({ preventScroll: true });
  }

  let activityAttribution: ReturnType<typeof mountActivityAttribution> | null = null;
  function disposeActivityAttribution() {
    activityAttribution?.dispose();
    activityAttribution = null;
  }
  function mountPanelActivityAttribution() {
    disposeActivityAttribution();
    const root = $("panelBody").querySelector<HTMLElement>(".deal-updates");
    if (root?.querySelector("[data-attribution-id]"))
      activityAttribution = mountActivityAttribution(root, {
        engineSignIn: getSession()?.engineSignIn,
        onDenied: refusePanelDetail,
      });
  }
  let panelCallReview: PanelMount | null = null;
  function disposePanelCallReview() {
    panelCallReview?.dispose();
    panelCallReview = null;
    $("callReviewBody").replaceChildren();
    if ($<HTMLDialogElement>("callReviewDialog").open) $<HTMLDialogElement>("callReviewDialog").close();
  }
  // Review calls reads in a full-screen dialog; closing it drops the review so the next open reads afresh.
  async function openPanelCallReview(opener: HTMLElement) {
    const dialog = $<HTMLDialogElement>("callReviewDialog"),
      container = $("callReviewBody"),
      id = state.panelDeal;
    if (dialog.open) return;
    dialog.showModal();
    dialog.addEventListener(
      "close",
      () => {
        disposePanelCallReview();
        if (opener.isConnected) opener.focus({ preventScroll: true });
      },
      { once: true },
    );
    try {
      const { mountEngineCallReview } = await loadCallReview();
      if (!dialog.open || panelCallReview || state.panelDeal !== id) return;
      panelCallReview = mountEngineCallReview(container, {
        dealIds: [String(id)],
        client: requireClient(),
        dateLabel: formatCalendarDate,
        phaseLabel: (phase) => columnBySlug(phase)?.label || phase,
        onChange: () => void refreshPanel({ changed: true }),
      });
      void panelCallReview.refresh();
    } catch {
      if (dialog.open) container.textContent = "Could not open call review. Close and try again.";
    }
  }
  let panelEmailFollowups: PanelMount | null = null;
  let emailMountSequence = 0;
  function disposePanelEmailFollowups() {
    emailMountSequence++;
    panelEmailFollowups?.dispose();
    panelEmailFollowups = null;
  }
  async function mountPanelEmailFollowups(id: string) {
    if (isEngineDealDetail(state.panelDetail)) return;
    const container = $("panelEmailFollowups"),
      sequence = ++emailMountSequence;
    try {
      const { mountEmailFollowups } = await loadEmailFollowups();
      if (sequence !== emailMountSequence || state.panelDeal !== id || !container?.isConnected) return;
      panelEmailFollowups = mountEmailFollowups({
        container,
        client: requireClient(),
        deal: id,
        onChange: () => {
          if (state.panelDeal === id) void refreshPanel({ changed: true });
        },
      });
      void panelEmailFollowups.refresh();
    } catch {
      if (sequence === emailMountSequence && container?.isConnected)
        container.replaceChildren(
          fragment([
            el("p", { role: "status" }, "Could not load email follow-ups."),
            el("button", { class: "btn", type: "button", "data-refresh-detail": "" }, "Retry email follow-ups"),
          ]),
        );
    }
  }
  function refreshPanelEmailFollowups() {
    if (panelEmailFollowups) void panelEmailFollowups.refresh();
    else if (state.panelDetail && state.panelDeal) void mountPanelEmailFollowups(state.panelDeal);
  }
  // A click outside the path's open phase list or move question closes it.
  function dismissPathPopovers(event: Event) {
    const target = event.target;
    if (!(target instanceof window.Element)) return;
    const more = $("panelBody")?.querySelector<HTMLDetailsElement>(".deal-path-more[open]");
    if (more && (target.closest("[data-path-less]") || !more.contains(target))) {
      const restoreFocus = target.closest("[data-path-less]") || document.activeElement === document.body;
      more.open = false;
      if (restoreFocus) requiredChild(more, "summary").focus();
    }
    if ($("panelBody")?.querySelector(".deal-path-ask") && !target.closest(".deal-path-ask, button[data-path-phase]")) {
      const interactive = target.closest(
        'button, a, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])',
      );
      closePathQuestion({ focus: !interactive });
    }
  }
  async function openClientWebsiteFrom(website: HTMLButtonElement) {
    const id = String(website.dataset.openClientWebsite);
    const onDealPage = $("panelBody").contains(website);
    website.disabled = true;
    const message = await openEngineClientWebsite(id, website.dataset.openClientWebsiteUrl);
    website.disabled = false;
    if (message && (!onDealPage || state.panelDeal === id)) showToast(message, { error: true });
  }
  function activityClick(event: MouseEvent) {
    const target = event.target;
    if (!(target instanceof window.Element)) return;
    if (target.closest("[data-activity-find]")) activity.showActivityFind();
    const chip = target.closest<HTMLElement>("[data-activity-filter]");
    if (chip && $("workspace-activity")?.contains(chip)) {
      activity.chooseFilter($("workspace-activity"), String(chip.dataset.activityFilter));
    }
    const opener = target.closest<HTMLElement>("[data-activity-open]");
    if (opener) activity.showActivityItem(opener.dataset.activityOpen ?? null);
    if (target.closest("[data-activity-close]")) activity.showActivityItem(null);
    const handoff = target.closest<HTMLButtonElement>("[data-proposal-handoff]");
    if (handoff) void suggestions.handoffProposal(handoff);
    if (target.closest("[data-activity-retry]") && state.panelDetail)
      void activity.loadActivityThread(state.panelDetail);
    if (target.closest("[data-activity-full]") && state.panelDetail) activity.toggleFullEmails(state.panelDetail);
  }
  async function decideSuggestion(
    suggestion: HTMLFormElement,
    form: FormData,
    id: string,
    proposal: string,
    choice: string,
  ) {
    if (suggestions.suggestionChanged(suggestion)) {
      showToast("This suggestion changed while you were editing.", { error: true });
      return;
    }
    let edits: Record<string, unknown> | undefined;
    const owner = namedControl(suggestion, "owner_party_id", window.HTMLSelectElement);
    const what = namedControl(suggestion, "what", window.HTMLInputElement);
    const dueOnInput = namedControl(suggestion, "due_on", window.HTMLInputElement);
    const ownerEdit = suggestions.suggestionOwnerEdit(owner);
    if (choice === "accept" && form.has("what")) {
      const step = String(form.get("what")).trim();
      if (!step) {
        showToast("Enter a next step before accepting.", { error: true });
        suggestions.setSuggestionEdit(suggestion, true);
        return;
      }
      const dueOn = dueOnInput && resolvedDealDate(dueOnInput);
      if (dueOn === undefined) {
        dueOnInput?.reportValidity();
        return;
      }
      edits = { what: step, due_on: dueOn, ...(ownerEdit && { owner_party_id: ownerEdit }) };
    }
    const result = await runFollowUp(`deal-email:${id}:${proposal}`, {
      verb: "decide-engine-deal-email",
      args: { deal: id, proposal_id: proposal, decision: choice, ...(edits && { edits }) },
      summary: "Deal suggestion",
    });
    if (
      result?.status === "ok" &&
      suggestion.isConnected &&
      what?.value === form.get("what") &&
      dueOnInput?.value === form.get("due_on") &&
      suggestions.suggestionOwnerEdit(owner) === ownerEdit
    )
      suggestions.closeSuggestionEdit(suggestion, false);
  }

  function dealTarget(deal: NavigationDeal) {
    return { kind: "deal" as const, id: deal.id, label: dealName(deal.name) };
  }

  function canAddDealDate(detail: Detail | null) {
    return detail?.next_deal_saves === true && Number.isSafeInteger(detail.deal.seen);
  }

  function quickAddDisabledReason(kind: QuickAddAction["kind"]) {
    if (kind === "deal") return state.boardRead ? null : "Deal creation is unavailable. Wait for Deals to load.";
    if (kind === "prospect" && (!state.nextDealSaves || $("prospectRecords")?.hidden !== false))
      return "Prospect creation is unavailable.";
    if (kind === "step" && !state.nextDealSaves && !canEditOwnDealStep(state.panelDetail)) return stepUnavailable;
    if (kind === "critical-date" && !state.nextDealSaves && !canAddDealDate(state.panelDetail))
      return "Critical date saves are unavailable.";
    if (!state.selfActor) return "Sign in to add to a record.";
    return null;
  }

  function openDealEditor({ kind, deal }: DealRecordAction) {
    if (state.panelDetail?.deal.id !== deal || !state.selfActor) return false;
    selectWorkspaceTab("overview");
    if (kind === "critical-date") {
      const add = revealOverviewControl(
        $("workspace-overview").querySelector<HTMLElement>('[popovertarget="addDatePanel"]'),
      );
      if (!add) return false;
      add.click();
      $<HTMLSelectElement>("criticalDateKind").focus();
      return true;
    }
    if (kind === "step") {
      const step = $<HTMLTextAreaElement>("dealUpdateStep");
      if (!canEditOwnDealStep(state.panelDetail) || !step || step.disabled) return false;
      revealOverviewControl(step);
      $<HTMLDetailsElement>("detailNextStepEditor").open = true;
      step.focus();
      return true;
    }
    const note = revealOverviewControl($<HTMLTextAreaElement>("overviewNote") ?? $<HTMLTextAreaElement>("dealUpdate"));
    if (!note || note.disabled) return false;
    for (const id of ["detailNextStepEditor", "detailNoteEditor"]) {
      const disclosure = $<HTMLDetailsElement>(id);
      if (disclosure?.contains(note)) disclosure.open = true;
    }
    note.focus();
    return true;
  }

  function openProspectFromQuickAdd() {
    const lane = $("prospectsLane");
    if (!lane || lane.hidden || state.panelDeal || !["board", "list"].includes(state.view)) return false;
    const toggle = requiredChild<HTMLButtonElement>(lane, "[data-collapse-stage]");
    if (toggle.getAttribute("aria-expanded") === "false") toggle.click();
    const open = () => {
      if (!lane.isConnected || getSession()?.revoked || state.panelDeal) return true;
      const editor = lane.querySelector<HTMLInputElement>('.prospect-add input[aria-label="Prospect name"]');
      if (editor) editor.focus();
      const button = lane.querySelector<HTMLButtonElement>('button[aria-label="Add prospect"]');
      button?.click();
      return Boolean(editor || button);
    };
    if (!open()) {
      const waiting = new AbortController();
      const observer = new window.MutationObserver(() => {
        if (!open()) return;
        observer.disconnect();
        waiting.abort();
      });
      AbortSignal.timeout(5000).addEventListener(
        "abort",
        () => {
          observer.disconnect();
          if (lane.isConnected && !state.panelDeal && !getSession()?.revoked)
            showToast("Could not open Add prospect. Try again.", { error: true });
        },
        { once: true, signal: waiting.signal },
      );
      observer.observe(lane, { childList: true, subtree: true });
    }
    return true;
  }

  function openQuickAddForm(action: QuickAddAction) {
    if (quickAddDisabledReason(action.kind) || getSession()?.revoked) return false;
    if (!isDealRecordAction(action)) {
      if (action.kind === "deal") {
        void openAddDeal();
        return true;
      }
      return openProspectFromQuickAdd();
    }
    if (state.panelDeal === action.deal) return openDealEditor(action);
    void openWorkspace(action.deal, document.activeElement).then(() => {
      if (state.panelDeal === action.deal && !openDealEditor(action))
        showToast("This form is unavailable for the selected deal.", { error: true });
    });
    return true;
  }

  function consumePendingActivityFocus() {
    if (!pendingActivityFocus) return false;
    pendingActivityFocus = false;
    return true;
  }

  return {
    get workspaceHistory() {
      return workspaceHistory;
    },
    set workspaceHistory(value: unknown) {
      workspaceHistory = value;
    },
    writeWorkspaceHistory,
    openWorkspace,
    closeWorkspace,
    consumePendingActivityFocus,
    disposeActivityAttribution,
    mountPanelActivityAttribution,
    disposePanelCallReview,
    openPanelCallReview,
    disposePanelEmailFollowups,
    mountPanelEmailFollowups,
    refreshPanelEmailFollowups,
    dismissPathPopovers,
    openClientWebsiteFrom,
    activityClick,
    decideSuggestion,
    dealTarget,
    canAddDealDate,
    quickAddDisabledReason,
    openQuickAddForm,
  };
}
