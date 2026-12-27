import type { renderOverviewNoteForm } from "../deal-activity.ts";
import type { clientPortalNodes, documentViewToggle } from "../deal-client-portal.ts";
import type { dealInvoiceSection, invoiceStarted } from "../deal-overview-side.ts";
import { dealPath, disclosureChevron } from "../deal-path.ts";
import { type Child, dom } from "../dom.ts";
import { linkedRecordNodes } from "../record-links.ts";
import type { repeatOptionNodes } from "../step-repeat.ts";
import { ACTOR_LABEL, authorLabel } from "./client.ts";
import { clientPortalLink } from "./client-portal-link.ts";
import {
  type BoardCardDeal,
  type createDealBoardCards,
  dealOwnerFirstSteps,
  parkingNoteText,
} from "./deal-board-cards.ts";
import {
  automaticMoveNode,
  type DealItem,
  dealDueDate,
  dealFactNodes,
  dealItemButton,
  dealItemNodes,
  dealNextStep,
  invoiceCloseNodes,
  lossReasonLabel,
} from "./deal-items.ts";
import { isClosedDeal } from "./deal-review-model.ts";
import {
  CRITICAL_DATE_OPTIONS,
  calendarDay,
  criticalDateNodes,
  dateCaption,
  dealTimelineNodes,
  dealUpdateNodes,
  type TimelineDetail,
} from "./deal-timeline.ts";
import { dealVendorNodes } from "./deal-vendors.ts";
import { sourceTime } from "./email-source-line.ts";
import { concise, type DealDetailInput, type DealDocumentRow, isEngineDealDetail } from "./local-deals-model.ts";
import type { domElements } from "./navigation.ts";
import { COLUMNS, columnByValue, noteText } from "./pipeline-model.ts";
import type { EngagementEntry } from "./prospect-engagement.ts";
import { formatCalendarDate } from "./visual-system.ts";

type WorkspaceDeal = BoardCardDeal &
  TimelineDetail["deal"] & {
    market_agent?: string | null | undefined;
    outcome?: "won" | "lost" | null | undefined;
    closed_value?: number | null | undefined;
  };

export type WorkspaceDetail = Omit<TimelineDetail, "deal" | "thread"> &
  Pick<DealDetailInput, "items" | "next_actions" | "thread"> & {
    deal: WorkspaceDeal;
    next_deal_saves?: boolean | undefined;
    checklist?: unknown;
    record_links?: unknown;
    invoice?: unknown;
    documents: readonly DealDocumentRow[];
  };

type DealWorkspacePorts<Detail extends WorkspaceDetail> = {
  readonly document: Document;
  readonly state: {
    readonly nextDealSaves: boolean;
    readonly deals: ReadonlyMap<string, Pick<BoardCardDeal, "client_id" | "client_status">>;
    readonly selfActor: string | null;
  };
  readonly engineSignIn: () => boolean | undefined;
  readonly isReadOnly: () => boolean;
  readonly planTours: () => boolean;
  readonly canEditOwnDealStep: (detail: Detail) => boolean;
  readonly canAddDealDate: (detail: Detail) => boolean;
  readonly businessDay: () => string;
  readonly todayIso: () => string;
  readonly parking: Pick<
    ReturnType<typeof createDealBoardCards<Detail["deal"]>>,
    "parkingAttributionHtml" | "parkingDetailsHtml" | "parkFormHtml"
  >;
  readonly focusedChecklistItem: (dealId: string) => string | null;
  readonly dealsSaveToEngine: () => boolean;
  readonly getPendingProspect: (
    clientId: string,
    actor: string | null,
  ) => { request: Pick<EngagementEntry["request"], "reason"> } | undefined;
  readonly getNoteDraft: (dealId: string) => string;
  readonly stepUndoHtml: (detail: Detail) => Child;
  readonly invoiceStarted: typeof invoiceStarted;
  readonly dealInvoiceSection: typeof dealInvoiceSection;
  readonly canTrackInvoice: () => boolean;
  readonly renderOverviewNoteForm: typeof renderOverviewNoteForm;
  readonly dealSuggestionsHtml: (
    detail: Detail,
    steps: ReturnType<typeof dealOwnerFirstSteps>,
    today: string | undefined,
  ) => Child;
  readonly documentViewToggle: typeof documentViewToggle;
  readonly filedDocumentsHtml: (documents: readonly DealDocumentRow[]) => Child;
  readonly clientPortalNodes: typeof clientPortalNodes;
  readonly activityPanel: (detail: Detail, planTours: boolean) => Child;
  readonly workspaceEventsHtml: (detail: Detail, nextItem: unknown) => Child;
  readonly repeatOptionNodes: typeof repeatOptionNodes;
};

export const PROSPECT_PENDING = "Not confirmed yet. Check outcome to retry.";
export const actorName = (slug: string | null | undefined) => (slug && ACTOR_LABEL[slug]) || slug || "Unassigned";

export function createDealWorkspaceViews<Detail extends WorkspaceDetail>(ports: DealWorkspacePorts<Detail>) {
  const { document, state, businessDay, todayIso } = ports;
  const { el, svg, template: templateNode } = dom(document);
  // dom() accepts each shared builder's tags and children.
  const cardEl = el as unknown as ReturnType<typeof domElements>["el"];
  const disclosureSummary = (label: Child) => el("summary", null, disclosureChevron(document), label);
  const callReviewHtml = () =>
    el(
      "button",
      {
        class: "btn",
        type: "button",
        "data-open-call-review": "",
        "aria-haspopup": "dialog",
        "aria-controls": "callReviewDialog",
      },
      "Review calls",
    );
  type WorkspaceView = {
    detail: Detail;
    d: Detail["deal"];
    fromEngine: boolean;
    engineMode: boolean | undefined;
    ownStep: boolean;
    next: ReturnType<typeof dealNextStep> | null;
    ended: boolean;
    stepToday: string | undefined;
    parked: boolean;
    nextParking: boolean;
    controlsAvailable: boolean;
  };
  function workspaceHtml(detail: Detail, engineMode = ports.engineSignIn()) {
    const fromEngine = isEngineDealDetail(detail);
    const planTours = ports.planTours();
    const ownStep = ports.canEditOwnDealStep(detail);
    const d = detail.deal;
    // Engine and local deal items always carry a title; the item rows type it as optional.
    const items = (detail.items || d.items || []) as readonly DealItem[];
    const next = fromEngine ? null : dealNextStep(d, detail.next_actions || [], items);
    const today = fromEngine ? businessDay() : todayIso();
    const ended = isClosedDeal(d);
    const parked = !ended && d.operating_state === "parked";
    const nextParking = detail.next_deal_saves === true;
    const controlsAvailable =
      (state.deals.has(d.id) || (state.nextDealSaves && Number.isSafeInteger(d.seen))) && !ended;
    const view: WorkspaceView = {
      detail,
      d,
      fromEngine,
      engineMode,
      ownStep,
      next,
      ended,
      stepToday: ended ? undefined : today,
      parked,
      nextParking,
      controlsAvailable,
    };
    const stepSummary = fromEngine ? "" : workspaceStepSummary(view);
    const itemOwners = fromEngine
      ? new Map(detail.next_actions?.map((step): [string, string | null | undefined] => [step.id, step.owner]))
      : undefined;
    const parkingSummary = workspaceParkingSummary(view);
    const canAddCriticalDate = ports.canAddDealDate(detail);
    const phaseMove = !fromEngine && !ended ? automaticMoveNode(cardEl, d) : "";
    const snapshotHtml = workspaceSnapshotHtml(view, items, itemOwners);
    const ownerHtml = workspaceOwnerHtml(view, parkingSummary);
    const prospectHtml = workspaceProspectHtml(view);
    const datesHtml = workspaceDatesHtml(view, canAddCriticalDate);
    // The Command Center fills the Engine Overview; what it does not show waits in dialogs its buttons open.
    const pathHtml = workspacePathHtml(view, today);
    const packageRoot = el("div", { id: "dealRfpLoi" });
    // Put packages after the Documents grid's explicit rows on desktop.
    packageRoot.style.gridRow = "-1";
    return [
      fromEngine
        ? workspaceCommandOverview(view, { parkingSummary, pathHtml, datesHtml, snapshotHtml, ownerHtml, prospectHtml })
        : workspaceLocalOverview(view, {
            datesHtml,
            pathHtml,
            steps: workspaceStepsHtml(view, { phaseMove, stepSummary, tail: snapshotHtml }),
            ownerHtml,
            prospectHtml,
          }),
      workspaceDocumentsTab(view, packageRoot),
      workspacePortalTab(view),
      el(
        "section",
        { id: "workspace-analysis", role: "tabpanel", "aria-labelledby": "tab-analysis", hidden: "" },
        el("div", { class: "workspace-tab-heading" }, el("h2", null, "Deal Analysis")),
        el("div", { id: "dealOfferRounds" }),
      ),
      el("section", { id: "workspace-plan", role: "tabpanel", "aria-labelledby": "tab-plan", hidden: "" }),
      workspaceActivityDialog(view, planTours),
    ];
  }
  function workspaceStepSummary({ d, next, ended, stepToday }: WorkspaceView) {
    const nextStep = next?.text;
    const dueOn = next?.dueOn;
    const nextItem = next?.item;
    const otherActions = next?.otherActions ?? [];
    const stepLabel = stepToday && dueOn && dueOn < stepToday ? "Overdue action" : "Next action";
    return [
      "\n    ",
      nextStep
        ? el(
            "p",
            { class: "deal-current-action", "data-overdue": stepLabel === "Overdue action" ? "" : null },
            el("span", null, stepLabel),
            ": ",
            el("strong", null, nextItem ? dealItemButton(el, d.id, nextItem, nextStep, "btn btn-quiet") : nextStep),
            " · ",
            el("span", null, dueDateHtml(dueOn)),
          )
        : el("p", null, "No next step or key date set."),
      "\n    ",
      otherActions.length
        ? [
            ended ? "" : el("p", { class: "deal-items-label" }, "Also open:"),
            el(
              "ul",
              { class: "deal-items", "aria-label": "Other open steps" },
              otherActions.map((action) =>
                el(
                  "li",
                  null,
                  action.description.trim(),
                  " · ",
                  actorName(action.owner),
                  " · ",
                  dueDateHtml(calendarDay(action.due_on), stepToday),
                ),
              ),
            ),
          ]
        : "",
    ];
  }
  function workspaceParkingSummary({ d, fromEngine, parked, nextParking }: WorkspaceView) {
    const parker = fromEngine && parked ? ports.parking.parkingAttributionHtml(d) : "";
    const parkingNote = concise(parkingNoteText(d));
    if (nextParking && parked) return ports.parking.parkingDetailsHtml(d);
    return parkingNote ? [el("p", null, parkingNote), parker] : parker || el("p", null, "Parked");
  }
  function workspaceStepsHtml(
    { d, next, ended, ownStep }: WorkspaceView,
    { phaseMove, stepSummary, tail }: { phaseMove: Child; stepSummary: Child; tail: Child },
  ) {
    const nextStep = next?.text;
    const otherActions = next?.otherActions ?? [];
    return el(
      "section",
      { class: "deal-opening-snapshot", "aria-label": "Deal snapshot" },
      el(
        "div",
        { "data-detail-read": "step-overview" },
        "\n      ",
        invoiceCloseNodes(el, d, state.nextDealSaves),
        "\n      ",
        phaseMove ? el("div", { "data-phase-move": "", "aria-live": "polite" }, phaseMove) : "",
        "\n      ",
        ended && (nextStep || otherActions.length)
          ? el(
              "section",
              { "aria-labelledby": "ended-deal-steps" },
              el("h3", { id: "ended-deal-steps" }, "Open before this deal ended"),
              stepSummary,
            )
          : stepSummary,
        "\n      ",
      ),
      "\n      ",
      ownStep
        ? el(
            "details",
            { id: "detailNextStepEditor", class: "deal-step-editor" },
            disclosureSummary("Add next step"),
            dealUpdateFormHtml(true),
          )
        : "",
      "\n    ",
      tail,
    );
  }
  function workspaceSnapshotHtml(
    { d, next, fromEngine, stepToday }: WorkspaceView,
    items: readonly DealItem[],
    itemOwners: ReadonlyMap<string, string | null | undefined> | undefined,
  ) {
    const nextItem = next?.item;
    return el(
      "div",
      { "data-detail-read": "snapshot" },
      el(
        "div",
        { class: "deal-alert" },
        dealItemNodes(
          el,
          { ...d, items: items.filter((item) => item !== nextItem) },
          { today: stepToday, buttons: true, empty: false, itemOwners },
        ),
      ),
      "\n      ",
      renderSnapshotFacts(d, fromEngine),
      "\n      ",
      !fromEngine && d.client_portal_url
        ? clientPortalLink(cardEl, d.client_portal_url) || el("p", null, "Client portal link is invalid.")
        : "",
      "\n      ",
    );
  }
  function workspaceOwnerHtml(
    { d, fromEngine, parked, nextParking, controlsAvailable }: WorkspaceView,
    parkingSummary: Child,
  ) {
    return el(
      "div",
      { "data-detail-read": "board-controls", "data-available": controlsAvailable },
      controlsAvailable
        ? el(
            "div",
            { class: "detail-actions" },
            el(
              "div",
              { class: "detail-controls" },
              el(
                "label",
                null,
                "Owner",
                el(
                  "select",
                  { id: "detailOwner" },
                  fromEngine ? "" : el("option", { value: "" }, "Unassigned"),
                  ["joe", "dell"].map((owner) =>
                    el("option", { value: owner, ...(owner === d.owner ? { selected: "" } : null) }, actorName(owner)),
                  ),
                ),
              ),
            ),
            fromEngine
              ? ""
              : el(
                  "div",
                  { "data-detail-read": "parking", "data-parked": parked, "data-next-parking": nextParking },
                  parked
                    ? [parkingSummary, el("button", { type: "button", class: "btn", "data-revive": d.id }, "Revive")]
                    : ports.parking.parkFormHtml(nextParking),
                ),
          )
        : "",
    );
  }
  function workspaceProspectHtml({ d, nextParking, controlsAvailable }: WorkspaceView) {
    const prospect = state.deals.get(d.id);
    const pendingProspect = ports.getPendingProspect(prospect?.client_id ?? "", state.selfActor);
    const engineSaves = nextParking || ports.dealsSaveToEngine();
    return el(
      "div",
      { "data-detail-read": "prospect" },
      !engineSaves && controlsAvailable && prospect?.client_status === "prospect"
        ? el(
            "form",
            { id: "detailInactiveForm" },
            el("p", null, "Inactive prospects return to Leads."),
            el(
              "label",
              null,
              "Reason",
              el("input", {
                name: "reason",
                maxlength: "1000",
                required: "",
                value: String(pendingProspect?.request.reason || ""),
                ...(pendingProspect ? { readonly: "" } : null),
              }),
            ),
            el("button", { class: "btn", type: "submit" }, pendingProspect ? "Check outcome" : "Mark inactive"),
            el("p", { role: "status", "data-prospect-status": "" }, pendingProspect ? PROSPECT_PENDING : ""),
          )
        : "",
    );
  }
  function workspaceDatesHtml({ detail, d, fromEngine }: WorkspaceView, canAddCriticalDate: boolean) {
    return [
      criticalDateNodes(
        el,
        detail,
        Date.now(),
        state.nextDealSaves && Number.isSafeInteger(d.seen),
        canAddCriticalDate,
      ),
      "\n    ",
      el(
        "div",
        { "data-detail-read": "add-critical-date", "data-available": canAddCriticalDate },
        canAddCriticalDate ? criticalDateFormHtml() : "",
      ),
      el(
        "div",
        { class: "deal-freshness" },
        fromEngine
          ? el(
              "a",
              {
                class: "btn btn-quiet",
                "data-deal-playbook": "",
                href: `/knowledge?tab=playbook&deal=${encodeURIComponent(d.id)}`,
              },
              "Deal workflow playbook",
            )
          : "",
        el("time", { id: "detailUpdated", title: "Last updated" }),
        el(
          "button",
          {
            class: "btn icon-btn",
            type: "button",
            "data-refresh-detail": "",
            "aria-label": "Refresh deal",
            title: "Refresh deal",
          },
          svg(
            "svg",
            { class: "app-shell-icon app-refresh-icon", viewBox: "0 0 24 24", "aria-hidden": "true" },
            svg("path", { d: "M21 12a9 9 0 1 1-2.64-6.36L21 8" }),
            svg("path", { d: "M21 3v5h-5" }),
          ),
        ),
      ),
    ];
  }
  function workspacePathHtml({ detail, d, fromEngine, parked, controlsAvailable }: WorkspaceView, today: string) {
    return el(
      "div",
      { "data-detail-read": "path" },
      dealPath(document, {
        phases: COLUMNS,
        current: columnByValue(d.phase)?.slug ?? null,
        checklist: detail.checklist,
        showTodos: fromEngine,
        today,
        canMove: controlsAvailable && !parked,
        focusedItem: ports.focusedChecklistItem(d.id),
      }),
    );
  }
  function workspaceCommandOverview(
    { detail, d, engineMode, ownStep, ended, stepToday, parked, nextParking, controlsAvailable }: WorkspaceView,
    {
      parkingSummary,
      pathHtml,
      datesHtml,
      snapshotHtml,
      ownerHtml,
      prospectHtml,
    }: {
      parkingSummary: Child;
      pathHtml: Child;
      datesHtml: Child;
      snapshotHtml: Child;
      ownerHtml: Child;
      prospectHtml: Child;
    },
  ) {
    return el(
      "section",
      { id: "workspace-overview", role: "tabpanel", "aria-labelledby": "tab-overview" },
      el("p", { id: "detailReadStatus", role: "status" }),
      el("p", { id: "detailStepStatus", role: "status" }),
      el("div", { "data-detail-read": "step-undo" }, ports.stepUndoHtml(detail)),
      el(
        "div",
        { class: "deal-parked-line notice", "data-tone": "hold", "data-detail-read": "parked" },
        parked
          ? [
              parkingSummary,
              controlsAvailable ? el("button", { type: "button", class: "btn", "data-revive": d.id }, "Revive") : "",
            ]
          : "",
      ),
      el("div", { "data-detail-read": "invoice-close" }, invoiceCloseNodes(el, d, state.nextDealSaves)),
      engineMode ? el("div", { id: "dealHeldInvoices" }) : "",
      el("div", { id: "dealCommandCenter", class: "deal-command-center" }),
      overviewDialogHtml(
        "dealDetailsDialog",
        "Deal details",
        pathHtml,
        datesHtml,
        snapshotHtml,
        el(
          "div",
          { "data-detail-read": "invoice" },
          ended || ports.invoiceStarted(detail.invoice)
            ? ports.dealInvoiceSection(
                document,
                detail.invoice,
                dateCaption,
                Boolean(engineMode && ports.canTrackInvoice()),
              )
            : "",
        ),
        ownerHtml,
        prospectHtml,
      ),
      overviewDialogHtml(
        "dealUpdateDialog",
        "Log update",
        el(
          "div",
          { "data-detail-read": "overview-note", "data-can-note": Boolean(state.selfActor) },
          ports.renderOverviewNoteForm(document, {
            note: ports.getNoteDraft(d.id),
            canNote: Boolean(state.selfActor),
            readOnly: ports.isReadOnly(),
          }),
        ),
        ownStep
          ? el(
              "details",
              { id: "detailNextStepEditor", class: "deal-step-editor" },
              disclosureSummary("Add step"),
              dealUpdateFormHtml(true, true),
            )
          : dealUpdateFormHtml(false),
      ),
      overviewDialogHtml(
        "dealSuggestionsDialog",
        "Suggested steps",
        el(
          "div",
          { "data-detail-read": "suggested" },
          ports.dealSuggestionsHtml(detail, dealOwnerFirstSteps(d, detail.next_actions), stepToday),
        ),
      ),
      el(
        "div",
        {
          class: "deal-park-line",
          "data-detail-read": "parking",
          "data-parked": parked,
          "data-next-parking": nextParking,
          "data-available": controlsAvailable,
        },
        controlsAvailable && !parked ? ports.parking.parkFormHtml(nextParking, { trigger: false }) : "",
      ),
    );
  }
  function workspaceLocalOverview(
    { detail, d, engineMode, ownStep }: WorkspaceView,
    {
      datesHtml,
      pathHtml,
      steps,
      ownerHtml,
      prospectHtml,
    }: { datesHtml: Child; pathHtml: Child; steps: Child; ownerHtml: Child; prospectHtml: Child },
  ) {
    return el(
      "section",
      { id: "workspace-overview", role: "tabpanel", "aria-labelledby": "tab-overview" },
      datesHtml,
      el("p", { id: "detailReadStatus", role: "status" }),
      "\n    ",
      pathHtml,
      el(
        "div",
        { class: "deal-overview-grid" },
        el(
          "div",
          { class: "deal-overview-primary" },
          el("button", { class: "btn btn-quiet", type: "button", "data-open-deal-activity": "" }, "All activity"),
          steps,
          "\n      ",
          el("div", { "data-detail-read": "checklist" }),
          "\n      ",
          ownStep ? "" : dealUpdateFormHtml(false),
        ),
        el(
          "div",
          { class: "deal-overview-side" },
          el(
            "div",
            { "data-detail-read": "updates" },
            dealUpdateNodes(el, detail, Date.now(), {
              engineSignIn: engineMode ?? false,
              noteNodes: (text) => linkedRecordNodes(document, text, detail.record_links),
            }),
          ),
        ),
        el(
          "div",
          { class: "deal-overview-details" },
          el(
            "section",
            { id: "panelEmailFollowups", "aria-label": "Email follow-ups" },
            el("p", { role: "status" }, "Updating email follow-ups…"),
          ),
          "\n      ",
          engineMode ? [callReviewHtml(), "\n      "] : "",
          el("div", { "data-detail-read": "vendors" }, dealVendorNodes(cardEl, d.vendors)),
          ownerHtml,
          prospectHtml,
        ),
      ),
    );
  }
  function workspaceDocumentsTab({ detail, fromEngine }: WorkspaceView, packageRoot: HTMLElement) {
    return el(
      "section",
      { id: "workspace-documents", role: "tabpanel", "aria-labelledby": "tab-documents", hidden: "" },
      fromEngine
        ? [
            el(
              "div",
              { class: "workspace-tab-heading" },
              el("h2", null, "Documents"),
              ports.documentViewToggle(document, "deal-documents"),
            ),
            el("div", { "data-detail-read": "filed-documents" }, ports.filedDocumentsHtml(detail.documents)),
            detail.next_deal_saves ? el("div", { id: "deal-document-upload" }) : "",
            packageRoot,
          ]
        : "",
    );
  }
  function workspacePortalTab({ d, fromEngine, engineMode }: WorkspaceView) {
    return el(
      "section",
      { id: "workspace-client-portal", role: "tabpanel", "aria-labelledby": "tab-client-portal", hidden: "" },
      fromEngine
        ? [
            el(
              "div",
              { "data-detail-read": "client-website" },
              templateNode(
                ports.clientPortalNodes(document, { deal: d.id, url: d.client_portal_url, clientName: d.client_name }),
              ),
            ),
            engineMode ? el("div", { id: "dealPortalWebsiteSkill" }) : "",
            el("div", { id: "deal-client-copy" }),
          ]
        : "",
      el("div", { id: "workspace-tours" }, el("div", { id: "dealToursContent" })),
    );
  }
  function workspaceActivityDialog({ detail, fromEngine, next }: WorkspaceView, planTours: boolean) {
    const nextItem = next?.item;
    return overviewDialogHtml(
      "dealActivityDialog",
      "Activity",
      el(
        "section",
        { id: "workspace-activity" },
        fromEngine
          ? [
              el(
                "div",
                { class: "workspace-tab-heading" },
                el(
                  "button",
                  {
                    class: "btn btn-quiet",
                    type: "button",
                    "data-activity-find": "",
                    "aria-label": "Find in Activity",
                    title: "Find in Activity",
                  },
                  svg(
                    "svg",
                    { class: "app-shell-icon", viewBox: "0 0 24 24", "aria-hidden": "true" },
                    svg("path", { d: "M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0zm-1.5 4.5L21 21" }),
                  ),
                  el("span", { class: "activity-find-label" }, "Find in Activity"),
                ),
              ),
              ports.activityPanel(detail, planTours),
            ]
          : [
              el("div", { "data-detail-read": "events" }, ports.workspaceEventsHtml(detail, nextItem)),
              dealTimelineNodes(el, detail),
              "\n      ",
              el("h2", null, "Correspondence & notes"),
              el(
                "details",
                { id: "panelEvidenceSection" },
                el("summary", null, "Threads & meetings"),
                el("div", { id: "panelEvidence" }),
              ),
              el("div", { "data-detail-read": "notes" }, workspaceNotesHtml(detail)),
            ],
      ),
    );
  }

  function renderSnapshotFacts(deal: WorkspaceDeal, fromEngine: boolean) {
    const facts: { label: string; value: string }[] = [];
    if (deal.workspace_kind === "national_account" || deal.account_client_id) {
      facts.push({ label: "Market agent", value: deal.market_agent || "Unassigned" });
    }
    if (!fromEngine && deal.type) facts.push({ label: "Type", value: deal.type });
    if (deal.outcome)
      facts.push({ label: "Outcome", value: deal.outcome.charAt(0).toUpperCase() + deal.outcome.slice(1) });
    const lost = deal.outcome === "lost";
    const closeDate = formatCalendarDate(calendarDay(deal.closed_on)) || (lost ? "Close date not recorded" : "");
    if (fromEngine && lost) facts.push({ label: "Reason for loss", value: lossReasonLabel(deal.lost_reason) });
    if (fromEngine && deal.outcome && closeDate) facts.push({ label: "Close date", value: closeDate });

    const value = Number(deal.closed_value);
    const closedValue =
      value > 0 && (!fromEngine || isClosedDeal(deal))
        ? { label: "Closed value", value: value.toLocaleString("en-US", { style: "currency", currency: "USD" }) }
        : null;
    if (fromEngine && closedValue) facts.push(closedValue);
    return [
      el("dl", { class: "deal-snapshot-facts" }, dealFactNodes(el, facts)),
      "\n    ",
      !fromEngine && closedValue ? el("dl", { class: "deal-snapshot-facts" }, dealFactNodes(el, [closedValue])) : "",
    ];
  }

  function workspaceNotesHtml(detail: Detail) {
    return el(
      "section",
      { "aria-label": "Deal notes" },
      el("h3", null, "Deal notes"),
      detail.thread?.length
        ? detail.thread.map((note) =>
            el(
              "article",
              { class: "workspace-note" },
              el("b", null, authorLabel(note.actor)),
              " ",
              el(
                "time",
                { datetime: note.at || note.created_at || note.recorded_at || "" },
                sourceTime(note.at || note.created_at || note.recorded_at, undefined, "Date not recorded"),
              ),
              el(
                "p",
                { class: "note-original" },
                linkedRecordNodes(document, noteText(note.text), detail.record_links),
              ),
            ),
          )
        : el("p", null, "No notes recorded."),
    );
  }

  function overviewDialogHtml(id: string, title: string | null | undefined, ...body: Child[]) {
    return el(
      "dialog",
      { id: id, class: "dialog deal-dialog deal-overview-dialog", "aria-labelledby": `${id}Title` },
      el(
        "article",
        null,
        el(
          "header",
          null,
          el("h2", { id: `${id}Title` }, title),
          el("button", { class: "btn btn-quiet", type: "button", "data-close-overview-dialog": "" }, "Close"),
        ),
        el("div", { class: "dialog-body" }, body),
      ),
    );
  }

  function dealUpdateFormHtml(stepEditor: boolean, engine = false) {
    const stepFields = el(
      "div",
      { class: "deal-next-step-fields" },
      el("label", { for: "dealUpdateStep" }, stepEditor ? "Your next step" : "Next step"),
      el("textarea", { id: "dealUpdateStep", name: "step", maxlength: "10000", autocomplete: "off" }),
      el("label", { for: "dealUpdateDate" }, "Next date"),
      el("input", { id: "dealUpdateDate", name: "date", type: "date", min: businessDay() }),
      el("small", { id: "detailUpdateDateHint", hidden: "" }, "Current next date is overdue."),
    );
    const noteField = [
      el("label", { for: "dealUpdate" }, stepEditor ? "Note" : "Update"),
      el("textarea", {
        id: "dealUpdate",
        name: "text",
        rows: "2",
        maxlength: "10000",
        ...(stepEditor ? null : { required: "" }),
      }),
    ];
    return el(
      "form",
      { id: "detailUpdateForm", class: "deal-update-form", novalidate: "" },
      "\n    ",
      stepEditor
        ? [
            stepFields,
            engine
              ? [
                  el("label", { id: "dealStepRepeatLabel", for: "dealStepRepeat" }, "Repeat"),
                  el("select", { id: "dealStepRepeat", name: "cadence" }, ports.repeatOptionNodes(document)),
                ]
              : "",
            el("details", { id: "detailNoteEditor" }, disclosureSummary("Add a note"), noteField),
          ]
        : [noteField, el("details", { id: "detailNextStepEditor" }, disclosureSummary("Change next step"), stepFields)],
      "\n    ",
      el("button", { class: "btn btn-primary", type: "submit" }, stepEditor ? "Save next step" : "Add update"),
      el(
        "button",
        { class: "btn", type: "button", "data-review-update-step": "", hidden: "" },
        "Review current next step",
      ),
      el("button", { class: "btn btn-quiet", type: "button", "data-discard-update": "", hidden: "" }, "Discard draft"),
      el("p", { id: "detailUpdateStatus", role: "status" }),
    );
  }
  function criticalDateFormHtml() {
    return el(
      "div",
      { popover: "", id: "addDatePanel", class: "date-panel", role: "dialog", "aria-labelledby": "addDateTitle" },
      el("h3", { id: "addDateTitle" }, "Add critical date"),
      el(
        "form",
        { id: "detailAddDateForm" },
        el(
          "div",
          null,
          el("label", { for: "criticalDateKind" }, "Kind"),
          el(
            "select",
            { id: "criticalDateKind", name: "kind", required: "" },
            el("option", { value: "" }, "Choose a kind"),
            "\n        ",
            CRITICAL_DATE_OPTIONS.map(([kind, label]) => el("option", { value: kind }, label)),
            "\n      ",
          ),
        ),
        el("label", null, "Date", el("input", { name: "due_on", type: "date", required: "" })),
        el(
          "label",
          null,
          "Where did this date come from?",
          el("input", { name: "source", maxlength: "1000", required: "" }),
        ),
        el("label", null, "Note (optional)", el("input", { name: "note", maxlength: "1000" })),
        el("button", { class: "btn", type: "submit" }, "Save critical date"),
        el("p", { role: "status" }),
      ),
    );
  }
  function dueDateHtml(day: unknown, today?: string) {
    const due = dealDueDate(day, today);
    return due
      ? ["Due ", el("time", { datetime: due.day }, due.date), due.late ? ` · ${due.late}` : ""]
      : "No due date";
  }

  return { workspaceHtml, overviewDialogHtml, dueDateHtml };
}
