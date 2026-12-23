import type { mountCommissionInstallment } from "../commission-installment.ts";
import type { mountDealChecklist } from "../deal-checklist.tsx";
import type { CommandCenterPorts, mountDealCommandCenter } from "../deal-command-center.tsx";
import type { CommandCenterInput } from "../deal-command-center-model.ts";
import { pathQuestion } from "../deal-path.ts";
import type { signingCaption } from "../deal-plan.tsx";
import { openDoc } from "../doc-companion.ts";
import { dom, revealHorizontalChild } from "../dom.ts";
import { workspaceTabs } from "../page-placeholders.ts";
import { linkedRecordNodes } from "../record-links.ts";
import { fieldLabel, readableValue } from "./change-receipts.ts";
import {
  closeFiledDocumentText as closeDealFiledDocumentText,
  type OpenFiledDocumentTextOptions,
  openFiledDocumentText as openDealFiledDocumentText,
  filedDocumentsHtml as renderFiledDocumentsHtml,
} from "./deal-filed-documents.ts";
import { dealTypeFacts, type ItemDeal } from "./deal-items.ts";
import type { createDealMoveController } from "./deal-move-controller.ts";
import { type DealReviewRow, isClosedDeal } from "./deal-review-model.ts";
import { calendarDay, dateCaption, dealTimeline } from "./deal-timeline.ts";
import { actorName } from "./deal-workspace-views.ts";
import type { invoiceInstallmentVersion, projectInvoices } from "./invoice-tracker-model.ts";
import { dealTypeLabel } from "./live-client.ts";
import {
  type DealActionRow,
  type DealDocumentRow,
  invoiceClose,
  isEngineDealDetail,
  nationalMarketLabel,
} from "./local-deals-model.ts";
import { columnBySlug, columnByValue, dealName, moveIntent, noteText } from "./pipeline-model.ts";
import { pageScroller } from "./touch-layout.ts";

type UnansweredEmail = CommandCenterInput["unanswered_email"];
type OverviewDeal = ItemDeal &
  Pick<DealReviewRow, "operating_state" | "workspace_kind" | "account_client_id" | "invoiced_on"> & {
    name: string;
    market?: string | null | undefined;
    market_id?: string | null | undefined;
    closing_market_id?: unknown;
    client_id?: string | null;
    client_name?: string | null;
    outcome?: "won" | "lost" | null;
    proposal_titles?: Readonly<Record<string, string>> | undefined;
    unanswered_email?: UnansweredEmail;
  };
type OverviewDetail = {
  deal: OverviewDeal;
  documents: readonly DealDocumentRow[];
  next_deal_saves?: boolean;
  checklist?: Parameters<typeof mountDealChecklist>[1]["checklist"];
  plan?: Parameters<typeof signingCaption>[0];
  next_actions?: readonly DealActionRow[] | null | undefined;
  items?: readonly { due_on?: unknown; title?: unknown }[] | null | undefined;
  history?: readonly {
    id?: string;
    recorded_at?: string | null;
    summary?: unknown;
    field?: string | null;
    new_value?: unknown;
  }[];
  record_links?: unknown;
  email_follow_ups?: unknown;
  unanswered_email?: UnansweredEmail;
};
type WorkspaceFact = { label: string | null; value: string; href?: string; note?: string; tag?: string };
type OverviewClient = Parameters<typeof mountCommissionInstallment>[1]["client"] & {
  getInvoiceTracker?: (options?: { signal?: AbortSignal }) => Promise<unknown>;
  saveDealCommission: NonNullable<CommandCenterPorts["saveCommission"]>;
};
type FiledDocumentRender = Parameters<typeof renderFiledDocumentsHtml>[1];
type WorkspaceMove = ReturnType<typeof createDealMoveController>;
export type OverviewPanels = {
  getHeldInvoicePanel(): { refresh(): unknown } | null;
  getDealSkillsPanel(): { refresh(): unknown } | null;
  getDocumentsPanel(): { load(): unknown; loadAnalysis(): unknown } | null;
  getToursPanel(): { load(): unknown } | null;
  disposeOverviewSubPanels(): void;
};
type OverviewPorts<Detail extends OverviewDetail> = {
  document: Document;
  window: Pick<Window, "location" | "history"> & Pick<typeof globalThis, "HTMLElement">;
  state: {
    panelDetail: Detail | null;
    panelDeal: string | null;
    panelStepId: string | null;
    selected: string | null;
    selfActor: string | null;
    nextDealSaves: boolean;
  };
  tabs: { current: string; pending: string | null; timelineType: string };
  businessDay: () => string;
  escapeSelector: (value: string) => string;
  getWorkspaceHistory: () => unknown;
  writeWorkspaceHistory: Parameters<typeof openDealFiledDocumentText>[1]["writeWorkspaceHistory"];
  restoreDetailFocus: (root: Element, focused: Element | null) => void;
  getPanels: () => OverviewPanels;
  requireClient: () => OverviewClient;
  signingCaption: typeof signingCaption;
  mountCommissionInstallment: typeof mountCommissionInstallment;
  invoiceInstallmentVersion: typeof invoiceInstallmentVersion;
  projectInvoices: typeof projectInvoices;
  mountDealCommandCenter: typeof mountDealCommandCenter;
  documentView: FiledDocumentRender["documentView"];
  documentThumb: FiledDocumentRender["documentThumb"];
  loadDocumentViewer: Parameters<typeof openDealFiledDocumentText>[1]["loadViewer"];
  renderPlan: (detail: Detail | null) => void;
  refreshPanel: (options: { changed?: boolean; fresh?: boolean }) => Promise<boolean>;
  dealFetch: NonNullable<CommandCenterPorts["mailReview"]>["request"];
  dealRequest: NonNullable<CommandCenterPorts["request"]>;
  completeDealStep: (id: string) => unknown;
  isWorkflowTodo: (detail: Detail | null, id: string) => boolean;
  showWorkflowTodo: (id: string, opener: HTMLElement) => unknown;
  openOverviewProperty: CommandCenterPorts["openProperty"];
  openUnansweredEmail: CommandCenterPorts["openUnanswered"];
  openOverviewProposal: CommandCenterPorts["openProposal"];
  openOverviewStep: CommandCenterPorts["openStep"];
  openDealActivity: CommandCenterPorts["showActivity"];
  openPanelCallReview: (opener: HTMLElement) => unknown;
  showWorkflowAdvisories: WorkspaceMove["showWorkflowAdvisories"];
  runMove: WorkspaceMove["runMove"];
  forgetCommand: (key: string) => void;
  runFollowUp: WorkspaceMove["runFollowUp"];
  refreshBoardAfterNote: () => void;
};

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;

function requiredChild<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
  const child = root.querySelector<T>(selector);
  if (!child) throw new TypeError(`Missing ${selector}`);
  return child;
}

export function workspaceFacts(detail: Pick<OverviewDetail, "deal" | "email_follow_ups">): WorkspaceFact[] {
  const d = detail.deal;
  const fromEngine = isEngineDealDetail(detail);
  const parked = fromEngine && !isClosedDeal(d) && d.operating_state === "parked";
  return [
    clientFact(d, fromEngine),
    { label: "Phase", value: `${phaseFactLabel(d, fromEngine)}${parked ? " · Parked" : ""}`, tag: "phase" },
    { label: "Owner", value: actorName(d.owner) || "Unassigned", tag: "owner" },
    ...(fromEngine ? dealTypeFacts(d, dealTypeLabel) : []),
    fromEngine ? marketFact(d) : null,
  ].filter((fact) => fact !== null);
}
// A deal named for its client says the name once, in its title; the client stays one click away in Deal contacts.
function clientFact(d: OverviewDeal, fromEngine: boolean): WorkspaceFact | null {
  const client = d.client_name || d.client_ref;
  if (!client || dealName(d.name).toLowerCase().includes(client.toLowerCase())) return null;
  return {
    label: "Client",
    value: client,
    href: fromEngine && d.client_id ? `/clients?record=${encodeURIComponent(d.client_id)}` : "",
  };
}
function phaseFactLabel(d: OverviewDeal, fromEngine: boolean) {
  const column = columnByValue(d.phase);
  if (fromEngine && d.outcome === "lost") return "Lost";
  return column?.slug === "pending" ? "Prospect" : column?.label || d.phase || "Not recorded";
}
function marketFact(d: OverviewDeal): WorkspaceFact | null {
  const national = d.workspace_kind === "national_account" || d.account_client_id;
  const marketId = d.closing_market_id ?? d.market_id;
  const recordedMarket = national ? nationalMarketLabel(d.market) : d.market;
  const market = (marketId === d.market_id && recordedMarket) || (d.closing_market_id ? "Closing market" : "");
  if (!market && !marketId) return null;
  return {
    label: "Market",
    value: market || "Market knowledge",
    href: marketId
      ? `/api/engine/markets/${encodeURIComponent(String(marketId))}/knowledge?deal_id=${encodeURIComponent(d.id)}`
      : "",
  };
}

export function createDealWorkspaceOverview<Detail extends OverviewDetail>({
  document,
  window,
  state,
  tabs,
  businessDay,
  escapeSelector,
  getWorkspaceHistory,
  writeWorkspaceHistory,
  restoreDetailFocus,
  getPanels,
  requireClient,
  signingCaption,
  mountCommissionInstallment,
  invoiceInstallmentVersion,
  projectInvoices,
  mountDealCommandCenter,
  documentView,
  documentThumb,
  loadDocumentViewer,
  renderPlan,
  refreshPanel,
  dealFetch,
  dealRequest,
  completeDealStep,
  isWorkflowTodo,
  showWorkflowTodo,
  openOverviewProperty,
  openUnansweredEmail,
  openOverviewProposal,
  openOverviewStep,
  openDealActivity,
  openPanelCallReview,
  showWorkflowAdvisories,
  runMove,
  forgetCommand,
  runFollowUp,
  refreshBoardAfterNote,
}: OverviewPorts<Detail>) {
  // The deal page declares the element type for each ID used here.
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const { el, fragment } = dom(document);

  function renderWorkspaceFacts(detail: Detail) {
    const host = $("workspaceFacts");
    const markup = el(
      "dl",
      { class: "workspace-facts" },
      workspaceFacts(detail).map(({ label, value, href, note, tag }) => {
        const text = note ? `${value} · ${note}` : value;
        const factClass = label === "Client" ? "workspace-client" : label === "Market" ? "workspace-market" : null;
        return el(
          "div",
          { class: factClass, "data-fact-tag": tag },
          el("dt", null, label),
          el(
            "dd",
            { title: text },
            href ? el("a", { href: href, "data-detail-focus": `workspace-fact:${label}` }, text) : text,
          ),
        );
      }),
    );
    if (!host.firstChild?.isEqualNode(markup)) {
      const active = document.activeElement;
      const focused = active instanceof window.HTMLElement && host.contains(active) ? active : null;
      host.replaceChildren(markup);
      restoreDetailFocus(host, focused);
    }
    const signing = signingCaption(detail.plan, businessDay());
    if ($("workspaceSigning").textContent !== signing)
      $("workspaceSigning").replaceChildren(
        fragment(
          signing
            ? el(
                "button",
                {
                  class: "btn btn-quiet deal-plan-signing-link",
                  type: "button",
                  "data-open-deal-plan": "",
                  title: signing,
                },
                signing,
              )
            : "",
        ),
      );
  }
  // The updated time follows the dates on Overview and heads every other tab.
  function placeFreshness(id: string) {
    const line = $("panelBody").querySelector<HTMLElement>(".deal-freshness");
    if (!line) return;
    const status = $("detailReadStatus");
    const heading = $(`workspace-${id}`).querySelector(".workspace-tab-heading");
    line.hidden = id === "plan";
    const playbook = line.querySelector<HTMLElement>("[data-deal-playbook]");
    if (playbook) playbook.hidden = id !== "overview";
    if (id === "overview") {
      requiredChild($("workspace-overview"), '[data-detail-read="add-critical-date"]').after(line);
      if ($("dealCommandCenter")) $("workspace-overview").prepend(status);
      else line.after(status);
    } else if (heading) {
      heading.append(line);
      heading.after(status);
    } else $("panelBody").prepend(line, status);
  }
  function mountClientPortal() {
    const template = $("workspace-client-portal")?.querySelector<HTMLTemplateElement>(
      '[data-detail-read="client-website"] > template',
    );
    if (template) template.replaceWith(template.content);
  }
  function writeDealTabUrl(id: string) {
    const url = new URL(window.location.href);
    url.searchParams.set("tab", id);
    const stale = ["property", "email", "activity", "openOffers"];
    if (id !== "client-portal") stale.push("tour");
    if (id !== "documents") stale.push("document", "extraction", "page");
    if (id !== "overview") stale.push("proposal", "focus", "step");
    for (const key of stale) url.searchParams.delete(key);
    writeWorkspaceHistory(getWorkspaceHistory(), url);
  }
  function selectWorkspaceTab(id: string, { updateUrl = true } = {}) {
    tabs.pending = null;
    if ($(`tab-${id}`).hidden) id = "overview";
    tabs.current = id;
    for (const tab of workspaceTabs) {
      const selected = tab.id === id;
      $(`tab-${tab.id}`).setAttribute("aria-selected", String(selected));
      $(`tab-${tab.id}`).tabIndex = selected ? 0 : -1;
      if ($(`workspace-${tab.id}`)) $(`workspace-${tab.id}`).hidden = !selected;
    }
    if (updateUrl) writeDealTabUrl(id);
    revealSelectedTab();
    placeFreshness(id);
    if (id === "overview") {
      void getPanels().getHeldInvoicePanel()?.refresh();
      void dealInstallmentPanel?.refresh();
    }
    if (id === "overview" || id === "client-portal") void getPanels().getDealSkillsPanel()?.refresh();
    if (id === "plan") renderPlan(state.panelDetail);
    if (id === "documents") void getPanels().getDocumentsPanel()?.load();
    if (id === "analysis") void getPanels().getDocumentsPanel()?.loadAnalysis();
    if (id === "client-portal") {
      mountClientPortal();
      void getPanels().getToursPanel()?.load();
    }
  }
  function legacyTimelineEntries(detail: Detail, nextItem: unknown) {
    const view = dealTimeline(detail);
    return [
      ...view.entries
        .filter((e) => e.day)
        .map((e) => ({
          type: e.type,
          day: e.day,
          text: [...new Set([e.summary, e.original].filter(Boolean))].join("\n\n"),
        })),
      ...(detail.items || detail.deal.items || [])
        .filter((e) => e !== nextItem && calendarDay(e.due_on))
        .map((e) => ({ type: "Checklist item", day: calendarDay(e.due_on), text: noteText(e.title) })),
      ...view.dates.map((e) => ({
        type: "Critical date",
        day: e.day,
        text: [e.label, e.original].filter(Boolean).join(" · "),
      })),
      ...view.phases.filter((e) => e.day).map((e) => ({ type: "Phase", day: e.day, text: e.label })),
      ...(detail.next_actions || []).flatMap((e) =>
        [
          ["due_on", "Due"],
          ["hold_until", "Held until"],
        ]
          .filter(([key]) => (key !== "due_on" || e.status === "done") && calendarDay(e[String(key)]))
          .map(([key, label]) => ({
            type: "Next step",
            day: calendarDay(e[String(key)]),
            text: `${label} · ${noteText(e.description)}`,
          })),
      ),
      ...(detail.history || [])
        .filter((e) => calendarDay(e.recorded_at) && !view.entries.some((entry) => entry.id === e.id))
        .map((e) => ({
          type: "Change",
          day: calendarDay(e.recorded_at),
          text: noteText(e.summary) || `${fieldLabel(e.field)} · ${readableValue(e.field, e.new_value)}`,
        })),
    ]
      .sort((a, b) => (b.day ?? "").localeCompare(a.day ?? ""))
      .map(({ type, day, text }) => ({ type, when: day, caption: dateCaption(day), actor: "", text }));
  }
  function workspaceEventsHtml(detail: Detail, nextItem: unknown) {
    const events = legacyTimelineEntries(detail, nextItem).filter((event) => event.text.trim());
    if (!events.some((event) => event.type === tabs.timelineType)) tabs.timelineType = "";
    return [
      el(
        "div",
        { class: "workspace-tab-heading" },
        el("h2", null, "Dated events"),
        el("label", { class: "sr-only", for: "timelineType" }, "Filter by kind"),
        el(
          "select",
          { id: "timelineType" },
          el("option", { value: "" }, "All types"),
          [...new Set(events.map((e) => e.type))].map((type) =>
            el("option", { ...(type === tabs.timelineType ? { selected: "" } : null) }, type),
          ),
        ),
      ),
      el(
        "ol",
        { class: "workspace-events" },
        events.map((e) =>
          el(
            "li",
            {
              "data-event-type": e.type,
              ...(tabs.timelineType && e.type !== tabs.timelineType ? { hidden: "" } : null),
            },
            e.actor ? [el("b", null, e.actor), " "] : "",
            el("time", { datetime: e.when }, e.caption),
            el("small", null, e.type),
            el("p", { class: "note-original" }, linkedRecordNodes(document, e.text, detail.record_links)),
          ),
        ),
      ),
      events.length ? "" : el("p", null, "No dated events recorded."),
    ];
  }
  let dealInstallmentPanel: ReturnType<typeof mountDealInvoiceInstallments> | null = null;
  let checklistPanel: { update(value: Detail): void; dispose(): void } | null = null;
  function mountDealInvoiceInstallments(
    host: HTMLElement,
    {
      client,
      deal,
      today,
      canSave,
      onSaved,
    }: { client: OverviewClient; deal: string; today: () => string; canSave: unknown; onSaved: () => void },
  ) {
    const document = host.ownerDocument;
    const status = document.createElement("p");
    status.className = "deal-invoice-allocation";
    status.hidden = true;
    const formHost = document.createElement("div");
    host.replaceChildren(status, formHost);
    let rows: NonNullable<ReturnType<typeof projectInvoices>> = [];
    let read: AbortController | undefined;
    let disposed = false;

    async function refresh() {
      if (disposed) return;
      read?.abort();
      const controller = new AbortController();
      read = controller;
      try {
        const data = await client.getInvoiceTracker?.({ signal: controller.signal });
        if (controller.signal.aborted) return;
        const projected = projectInvoices(data, { today: today() });
        if (!projected) throw Error("Invalid invoice tracker read");
        rows = projected.filter((row) => row.deal_id === deal);
        status.textContent = rows[0]?.splitLabel ?? "";
        status.toggleAttribute("data-ready", field(field(data, "your_take_by_deal"), deal) != null);
        status.hidden = !status.textContent;
      } catch {
        if (controller.signal.aborted) return;
        console.warn("Deal installment details could not be read.");
        if (!status.textContent) {
          status.textContent = "Installment details unavailable.";
          status.hidden = false;
        }
      }
    }

    if (canSave)
      mountCommissionInstallment(formHost, {
        client,
        deal,
        today,
        // Keep the tracker version intact until the form combines it with any newer saved version.
        baseVersion: () => invoiceInstallmentVersion(rows as Parameters<typeof invoiceInstallmentVersion>[0], deal),
        onSaved: () => {
          if (disposed) return;
          void refresh();
          onSaved();
        },
        onConflict: () => void refresh(),
      });
    return {
      refresh,
      dispose() {
        disposed = true;
        read?.abort();
      },
    };
  }

  function mountDealInstallment(detail: Detail) {
    const installment = $("dealInstallment");
    dealInstallmentPanel?.dispose();
    dealInstallmentPanel =
      installment &&
      mountDealInvoiceInstallments(installment, {
        client: requireClient(),
        deal: detail.deal.id,
        today: businessDay,
        canSave: detail.next_deal_saves && requireClient().recordCommissionInstallment,
        onSaved: () => void refreshPanel({ fresh: true }),
      });
  }

  let commandCenter: ReturnType<typeof mountDealCommandCenter> | null = null;
  function commandCenterInput(detail: Detail) {
    // The deal read's rows are the Command Center's; the shared local row types keep their fields loose.
    return {
      ...detail,
      unanswered_email: detail.deal.unanswered_email ?? detail.unanswered_email,
      proposal_titles: Object.fromEntries([
        ...Object.entries(detail.deal.proposal_titles ?? {}),
        ...[...$("dealSuggestionsDialog").querySelectorAll('h3[id^="suggestion-"]')].map((heading) => [
          heading.id.slice("suggestion-".length),
          heading.textContent,
        ]),
      ]),
      today: businessDay(),
      deal: {
        ...detail.deal,
        phase: isClosedDeal(detail.deal) ? "closed" : (columnByValue(detail.deal.phase)?.slug ?? null),
      },
      can_save: Boolean(detail.next_deal_saves && Number.isSafeInteger(detail.deal.seen)),
      suggested: $("panelBody").querySelectorAll('[data-detail-read="suggested"] .deal-suggestion').length,
      focus_step: state.panelStepId,
      can_park: Boolean($("panelBody").querySelector('#detailParkDialog, [data-detail-read="parked"] [data-revive]')),
      viewer: state.selfActor,
    } as CommandCenterInput;
  }
  // A control the Command Center does not show waits in an Overview dialog; reaching it opens that dialog.
  function revealOverviewControl<T extends Element>(node: T | null | undefined) {
    showOverviewDialog(node?.closest<HTMLDialogElement>("dialog.deal-overview-dialog"));
    return node;
  }
  function openOverviewDialog(id: string, focus?: string) {
    const dialog = $<HTMLDialogElement>(id);
    if (!dialog) return;
    showOverviewDialog(dialog);
    if (focus) dialog.querySelector<HTMLElement>(focus)?.focus();
  }
  function showOverviewDialog(dialog: HTMLDialogElement | null | undefined) {
    if (!dialog || dialog.open) return;
    dialog.showModal();
    if (dialog.contains($("panelBody").querySelector(".deal-path"))) revealCurrentPhase();
  }
  function askDocAboutDeal(
    question: string,
    { skill, send = false }: { skill?: string | undefined; send?: boolean | undefined } = {},
    deal: OverviewDeal | undefined = state.panelDetail?.deal,
  ) {
    if (!deal || deal.id !== (state.panelDeal ?? state.selected)) return;
    const params = new URLSearchParams({ deal: deal.id });
    if (skill) params.set("skill", skill);
    if (new URLSearchParams(window.location.search).get("mode") === "live") params.set("mode", "live");
    openDoc(`/doc-chats?${params}`, { question, send, label: dealName(deal.name) });
  }
  function openWorkspaceTab(id: string) {
    selectWorkspaceTab(id);
    $(`tab-${id}`).focus();
    pageScroller().scrollTo(0, 0);
  }
  const focusedOpener = () =>
    document.activeElement instanceof window.HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : $("dealCommandCenter");
  function commandCenterPorts(engineMode: boolean | undefined): CommandCenterPorts {
    return {
      ...(engineMode
        ? {
            mailReview: {
              request: dealFetch,
              refresh: (deal: string) => {
                if (state.panelDeal === deal) void refreshPanel({ changed: true });
              },
            },
            request: dealRequest,
          }
        : {}),
      async saveCommission(deal, body) {
        const result = await requireClient().saveDealCommission(deal, body);
        if (state.panelDeal === deal && (result.ok || field(result.problem, "error") === "version_conflict")) {
          const refreshed = await refreshPanel({ fresh: true });
          if (!result.ok && !refreshed) return { ok: false, problem: { error: "conflict_reload_failed" } };
        }
        return result;
      },
      editDeal: () => openOverviewDialog("dealDetailsDialog"),
      draftEmail: (prompt) => askDocAboutDeal(prompt),
      logUpdate: () => openOverviewDialog("dealUpdateDialog", "#overviewNote"),
      addNote: () => openOverviewDialog("dealUpdateDialog", "#overviewNote"),
      markDone(target) {
        if (target.kind === "step") return void completeDealStep(target.id);
        if (isWorkflowTodo(state.panelDetail, target.id)) return void showWorkflowTodo(target.id, focusedOpener());
        openWorkspaceTab("plan");
      },
      askDoc: askDocAboutDeal,
      parkDeal() {
        const revive = $("panelBody").querySelector<HTMLElement>('[data-detail-read="parked"] [data-revive]');
        if (revive) return revive.focus();
        $<HTMLDialogElement>("detailParkDialog")?.showModal();
      },
      openProperty: openOverviewProperty,
      openUnanswered: openUnansweredEmail,
      openProposal: openOverviewProposal,
      openStep: openOverviewStep,
      compareOffers: () => openWorkspaceTab("analysis"),
      addContact: () => askDocAboutDeal("Add a contact to this deal: "),
      showActivity: openDealActivity,
      reviewSuggestions: () => openOverviewDialog("dealSuggestionsDialog"),
      ...(engineMode ? { reviewCalls: () => void openPanelCallReview(focusedOpener()) } : {}),
    };
  }
  function mountCommandCenter(detail: Detail, engineMode: boolean | undefined) {
    const host = $("dealCommandCenter");
    if (!host) return;
    commandCenter = mountDealCommandCenter(host, commandCenterPorts(engineMode));
    commandCenter.update(commandCenterInput(detail));
  }

  function disposeOverviewPanels() {
    commandCenter?.dispose();
    commandCenter = null;
    getPanels().disposeOverviewSubPanels();
    dealInstallmentPanel?.dispose();
    dealInstallmentPanel = null;
    checklistPanel?.dispose();
    checklistPanel = null;
  }
  const focusedChecklistItem = (dealId: string) => {
    const params = new URL(window.location.href).searchParams;
    return params.get("deal") === dealId ? params.get("checklist") : null;
  };
  function mountChecklist(detail: Detail) {
    const host = $("panelBody").querySelector<HTMLElement>('[data-detail-read="checklist"]');
    if (!host) return;
    let retired = false,
      mounted: ReturnType<typeof mountDealChecklist> | undefined,
      latest = detail;
    const props = (value: Detail) => ({
      dealId: value.deal.id,
      checklist: value.checklist,
      showProgress: isEngineDealDetail(value),
      focusedItem: focusedChecklistItem(value.deal.id),
    });
    checklistPanel = {
      update(value) {
        latest = value;
        mounted?.update(props(value));
      },
      dispose() {
        retired = true;
        mounted?.dispose();
      },
    };
    void import("../deal-checklist.tsx")
      .then(({ mountDealChecklist }) => {
        if (retired) return;
        mounted = mountDealChecklist(host, props(latest));
      })
      .catch(() => {
        if (!retired) host.textContent = "Checklist unavailable. Reopen the deal to try again.";
      });
  }

  // A phone's sideways tab strip shows the open tab clear of the 24px scroll-cue edges; scrollIntoView would also move the page.
  function revealSelectedTab() {
    const strip = $("workspaceTabs");
    revealHorizontalChild(strip, strip.querySelector('[aria-selected="true"]'), 24);
  }
  // A phone's path scrolls; it opens on the finished phase before the current one, so both read whole.
  function revealCurrentPhase() {
    const path = $("panelBody").querySelector(".deal-path");
    const now = path?.querySelector('[data-place="current"]');
    const lead = now?.previousElementSibling?.matches(".deal-path-tile") ? now.previousElementSibling : now;
    if (path && lead) path.scrollLeft += lead.getBoundingClientRect().left - path.getBoundingClientRect().left;
  }
  function closePathQuestion({ focus = true } = {}) {
    const ask = $("panelBody").querySelector<HTMLElement>(".deal-path-ask");
    const phase = ask
      ?.closest(".deal-path-section")
      ?.querySelector<HTMLElement>(`[data-path-phase="${escapeSelector(ask.dataset.pathMove ?? "")}"]`);
    ask?.remove();
    phase?.setAttribute("aria-expanded", "false");
    if (focus) phase?.focus();
  }
  function askPathMove(button: HTMLElement) {
    const wasOpen = button.getAttribute("aria-expanded") === "true";
    closePathQuestion({ focus: wasOpen });
    if (wasOpen) return;
    const phase = columnBySlug(button.dataset.pathPhase);
    if (!phase) return;
    button.setAttribute("aria-expanded", "true");
    const path = button.closest(".deal-path-section");
    if (!path) return;
    path.append(fragment(pathQuestion(document, phase, businessDay())));
    const ask = requiredChild(path, ".deal-path-ask");
    ask.querySelector("input")?.focus();
    const detail = state.panelDetail;
    const intent = detail && moveIntent(detail.deal, phase.slug);
    if (intent)
      showWorkflowAdvisories(
        intent,
        ask.querySelector("[data-path-advisories]"),
        () => ask.isConnected && state.panelDeal === intent.deal,
      );
  }
  async function movePathPhase(ask: HTMLFormElement) {
    const detail = state.panelDetail;
    const intent = detail && moveIntent(detail.deal, ask.dataset.pathMove);
    const submit = requiredChild<HTMLButtonElement>(ask, 'button[type="submit"]');
    if (!intent || submit.disabled) return;
    const value = (name: string) => field(ask.elements.namedItem(name), "value");
    submit.disabled = true;
    try {
      const outcome = await runMove(intent, {
        changeReason: value("reason"),
        outcome: value("outcome"),
        closedOn: value("closedOn"),
        wonValue: value("wonValue"),
        lostReason: value("lostReason"),
      });
      if (!ask.isConnected) {
        if (outcome.ok && state.panelDeal === intent.deal) await refreshPanel({ changed: true });
        return;
      }
      if (outcome.errors.length) {
        requiredChild(ask, "[data-path-status]").textContent = outcome.errors.join(" ");
        if (outcome.inlineRefusal) forgetCommand(outcome.inlineRefusal);
        return;
      }
      closePathQuestion({ focus: false });
      if (outcome.ok) await refreshPanel({ changed: true });
    } finally {
      submit.disabled = false;
    }
  }

  function undoInvoiceClose() {
    const deal = state.panelDetail?.deal;
    const invoice = invoiceClose(deal);
    if (!state.nextDealSaves || !deal || !invoice) return;
    return runFollowUp(`invoice-undo:${invoice.event_id}`, {
      verb: "undo-invoice-close",
      summary: "Undo invoice close",
      args: { deal: deal.id, invoice_id: invoice.event_id, seen_change_id: deal.seen },
    });
  }

  function filedDocumentsHtml(documents: readonly DealDocumentRow[]) {
    return renderFiledDocumentsHtml(documents, {
      document,
      documentView,
      documentThumb,
    });
  }

  function closeFiledDocumentText() {
    closeDealFiledDocumentText($("panelBody"));
  }

  function openFiledDocumentText(
    documentId: string | null | undefined,
    options: Omit<OpenFiledDocumentTextOptions, "documentId"> = {},
  ) {
    const detail = state.panelDetail;
    if (!detail || !isEngineDealDetail(detail)) return;
    openDealFiledDocumentText(
      { documentId, ...options },
      {
        document,
        window,
        detail,
        workspaceTab: tabs.current,
        panelBody: $("panelBody"),
        documentsHost: $("workspace-documents"),
        analysisHost: $("workspace-analysis"),
        selectWorkspaceTab,
        writeWorkspaceHistory,
        onNoteFiled: () => {
          refreshBoardAfterNote();
          if (state.panelDeal === detail.deal.id) void refreshPanel({ changed: true });
        },
        loadViewer: loadDocumentViewer,
      },
    );
  }

  return {
    renderWorkspaceFacts,
    placeFreshness,
    mountClientPortal,
    selectWorkspaceTab,
    workspaceEventsHtml,
    mountDealInstallment,
    revealOverviewControl,
    openOverviewDialog,
    askDocAboutDeal,
    focusedOpener,
    mountCommandCenter,
    disposeOverviewPanels,
    focusedChecklistItem,
    mountChecklist,
    revealCurrentPhase,
    closePathQuestion,
    askPathMove,
    movePathPhase,
    undoInvoiceClose,
    filedDocumentsHtml,
    closeFiledDocumentText,
    openFiledDocumentText,
    updateCommandCenter: (detail: Detail) => commandCenter?.update(commandCenterInput(detail)),
    updateChecklist: (detail: Detail) => checklistPanel?.update(detail),
    refreshDealInstallment: () => dealInstallmentPanel?.refresh(),
  };
}
