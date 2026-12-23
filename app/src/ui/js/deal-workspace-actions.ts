import type * as CommandCenter from "../deal-command-center.tsx";
import type { PropertySheetOffer, PropertySheetProperty } from "../deal-property-sheet.tsx";
import { type Child, dom } from "../dom.ts";
import type { dealToursFromEngine } from "./boot-mode.ts";
import { type CommandState, pendingCommand, type performCommand } from "./command-feedback.ts";
import type { CommandSender, createDealMoveController } from "./deal-move-controller.ts";
import { openUnansweredEmail as openDealUnansweredEmail, readOverviewJson } from "./deal-overview-reply.ts";
import { type DealActionRow, dealStepVersion } from "./local-deals-model.ts";
import type { createSharedNote } from "./shared-notes.ts";
import { formatCalendarDate } from "./visual-system.ts";

type ReplyPorts = Parameters<typeof openDealUnansweredEmail>[2];
type MountDealPropertySheet = typeof CommandCenter.mountDealPropertySheet;
type SharedNote = Pick<ReturnType<typeof createSharedNote>, "mount" | "unmount">;
type WorkspaceDetail = {
  deal: { id: string; proposal_titles?: Readonly<Record<string, string>> | undefined };
  next_deal_saves?: boolean;
  next_actions?: readonly DealActionRow[] | null | undefined;
  proposal_ball_holders?: unknown;
  correspondence?: ReturnType<ReplyPorts["getCorrespondence"]>;
  properties?: readonly PropertySheetProperty[] | undefined;
  offers?: readonly (PropertySheetOffer & { property_id?: string | null })[] | undefined;
};

type WorkspaceActionsPorts = Pick<
  ReplyPorts,
  "document" | "emailConversation" | "loadDealAsk" | "mountDealReplySteering"
> & {
  location: Pick<Location, "href">;
  $: <T extends HTMLElement = HTMLElement>(id: string) => T;
  requiredChild: <T extends Element = HTMLElement>(root: ParentNode, selector: string) => T;
  requiredClosest: <T extends Element = HTMLElement>(node: Element, selector: string) => T;
  field: (value: unknown, key: string) => unknown;
  state: { panelDetail: WorkspaceDetail | null; panelDeal: string | null; selfActor: string | null };
  closeActivityFind: () => void;
  getWorkspaceTab: () => string;
  selectWorkspaceTab: (tab: string) => void;
  placeFreshness: (tab: string) => void;
  focusedOpener: () => HTMLElement | null;
  overviewDialogHtml: ReplyPorts["openDealOverlay"];
  openOverviewDialog: (id: string) => void;
  dealProposalHolders: (value: unknown) => ReadonlyMap<string, { display_name: string }>;
  writePropertyHistory: (url: URL) => void;
  engineSignIn: () => boolean | undefined;
  dealToursFromEngine: typeof dealToursFromEngine;
  dealAskLoaded: boolean;
  mountDealPropertySheet: MountDealPropertySheet | undefined;
  bindPropertyBackdrop: (dialog: HTMLDialogElement) => void;
  sessionFetch: NonNullable<ReplyPorts["sessionFetch"]>;
  getCommandState: () => CommandState;
  setCommandState: (state: CommandState) => void;
  newKey: () => string;
  performCommand: typeof performCommand;
  completeStep: CommandSender;
  sendStepCommand: CommandSender;
  refreshBoard: (reason: "after-write" | "deal-update") => void;
  refreshPanel: (options: { changed?: boolean; fresh?: boolean }) => Promise<boolean>;
  escapeSelector: (value: string) => string;
  sharedNotesOn: () => boolean;
  bindDraftActor: (actor: string) => void;
  clearNoteDraft: (id: string) => void;
  createSharedNote: (target: { kind: "deal"; id: string }, actor: string, onSaved: () => void) => SharedNote;
  resolvedDealDate: (input: HTMLInputElement) => string | null | undefined;
  setDealDate: (input: HTMLInputElement, value: string) => void;
  runFollowUp: ReturnType<typeof createDealMoveController>["runFollowUp"];
  showToast: (message: string) => void;
};

type TourDebrief = {
  stops: readonly {
    property_id: string;
    notes?: readonly { note?: string | null }[];
    reactions?: readonly {
      respondent?: string | null;
      reaction?: string | null;
      note?: string | null;
      tags?: readonly string[] | null;
    }[];
  }[];
};
type StepUndo = {
  dealId: string;
  actor: string | null;
  id: string;
  base_version: number;
  successor: string | null;
  successorVersion?: number | null | undefined;
};

export function createDealWorkspaceActions(ports: WorkspaceActionsPorts) {
  const {
    $,
    document,
    location,
    state,
    requiredChild,
    requiredClosest,
    field,
    focusedOpener,
    placeFreshness,
    selectWorkspaceTab,
    overviewDialogHtml,
    openOverviewDialog,
    dealProposalHolders,
    dealToursFromEngine,
    loadDealAsk,
    emailConversation,
    mountDealReplySteering,
    sessionFetch,
    getCommandState,
    setCommandState,
    performCommand,
    newKey,
    sendStepCommand,
    refreshPanel,
    sharedNotesOn,
    bindDraftActor,
    createSharedNote,
    resolvedDealDate,
    setDealDate,
    runFollowUp,
    showToast,
  } = ports;
  const { el } = dom(document);
  const dealSharedNotes = new Map<string, SharedNote>();
  let stepUndo: StepUndo | undefined;
  const completeStepKey = (id: string) => `complete-step:${state.selfActor}:${id}`;
  const stepUndoKey = (undo: StepUndo) => `undo-step:${undo.actor}:${undo.id}:${undo.base_version}`;

  function stepUndoHtml(detail: WorkspaceDetail) {
    const undo = stepUndo;
    if (!undo || undo.dealId !== detail.deal.id || undo.actor !== state.selfActor) return "";
    const steps = detail.next_actions ?? [];
    if (undo.successor) {
      const successor = steps.find((step) => step.id === undo.successor);
      if (!successor) return "";
      if (undo.successorVersion !== undefined && successor.change_id !== undo.successorVersion) {
        stepUndo = undefined;
        return "";
      }
    } else if (steps.some((step) => step.id === undo.id && (step.status === "open" || step.status === undefined))) {
      stepUndo = undefined;
      return "";
    }
    const pending = pendingCommand(getCommandState(), stepUndoKey(undo));
    return [
      undo.successor ? el("span", null, "Repeating step marked done. ") : "",
      el(
        "button",
        {
          type: "button",
          class: "btn",
          "data-undo-step": "",
          "data-detail-focus": "undo-step",
          disabled: pending?.status === "pending" ? "" : null,
        },
        pending?.status === "unknown" ? "Check outcome" : "Undo",
      ),
    ];
  }

  function openDealActivity() {
    const dialog = $<HTMLDialogElement>("dealActivityDialog");
    if (!dialog || dialog.open) return;
    const opener = focusedOpener();
    dialog.addEventListener(
      "close",
      () => {
        ports.closeActivityFind();
        const url = new URL(location.href);
        if (
          ["activity", "timeline", "correspondence"].includes(url.searchParams.get("tab") ?? "") ||
          url.searchParams.has("activity")
        )
          selectWorkspaceTab(ports.getWorkspaceTab());
        placeFreshness(ports.getWorkspaceTab());
        if (opener?.isConnected) opener.focus({ preventScroll: true });
      },
      { once: true },
    );
    dialog.showModal();
    placeFreshness("activity");
    const evidence = $<HTMLDetailsElement>("panelEvidenceSection");
    if (evidence) evidence.open = true;
  }

  function openDealOverlay(id: string, title: string | null | undefined, ...body: Child[]) {
    const opener = focusedOpener();
    const dialog = overviewDialogHtml(id, title, ...body);
    $("panelBody").append(dialog);
    dialog.addEventListener(
      "close",
      () => {
        dialog.remove();
        if (opener?.isConnected) opener.focus({ preventScroll: true });
      },
      { once: true },
    );
    dialog.showModal();
    return dialog;
  }

  function openOverviewProposal(id: string) {
    const heading = $(`suggestion-${id}`);
    if (heading) {
      openOverviewDialog("dealSuggestionsDialog");
      heading.focus();
      return;
    }
    const detail = state.panelDetail;
    const holder = dealProposalHolders(detail?.proposal_ball_holders).get(id);
    if (!detail || !holder) return;
    const title = detail.deal.proposal_titles?.[id] ?? "Proposal to review";
    openDealOverlay("dealRoutedProposal", title, el("p", null, `Waiting on ${holder.display_name}`));
  }

  function openOverviewStep(id: string) {
    const step = displayedDealStep(id);
    if (!step) return;
    const title = step.display_title || step.title || step.description;
    openDealOverlay(
      "dealOverviewStep",
      title,
      step.display_instruction && step.display_instruction !== title ? el("p", null, step.display_instruction) : "",
      step.due_on ? el("p", null, `Due ${formatCalendarDate(step.due_on)}`) : "",
    );
  }

  function propertyFacts(pairs: readonly (readonly [string, unknown])[]) {
    return el(
      "dl",
      { class: "deal-property-facts" },
      pairs
        .filter(([, value]) => value != null && value !== "")
        .map(([label, value]) => el("div", null, el("dt", null, label), el("dd", null, String(value)))),
    );
  }

  function openOverviewProperty(id: string) {
    const detail = state.panelDetail;
    if (!detail || $<HTMLDialogElement>("dealPropertyDialog")?.open) return;
    const property = detail.properties?.find((item) => item.id.toLowerCase() === id.toLowerCase());
    const url = new URL(location.href);
    url.searchParams.set("tab", "overview");
    url.searchParams.set("property", id);
    url.searchParams.delete("tour");
    ports.writePropertyHistory(url);
    const cleanupUrl = () => {
      const current = new URL(location.href);
      if (current.searchParams.get("deal") !== detail.deal.id || current.searchParams.get("property") !== id) return;
      current.searchParams.delete("property");
      ports.writePropertyHistory(current);
    };
    if (!property) {
      const dialog = openDealOverlay(
        "dealPropertyDialog",
        "Property",
        el("p", null, "This property is no longer on this deal."),
      );
      dialog.addEventListener("close", cleanupUrl, { once: true });
      if (!ports.engineSignIn()) void loadLegacyProperty(dialog, id);
      return;
    }
    const opener = focusedOpener();
    const offers = (detail.offers ?? []).filter((offer) => offer.property_id === property.id).reverse();
    const photoUrl = property.has_photo
      ? `/api/engine/deals/${detail.deal.id}/client-website/photos/${property.id}`
      : null;
    const host = el("div", { class: "dps-host" });
    const dialog = el(
      "dialog",
      {
        id: "dealPropertyDialog",
        class: "dialog deal-dialog deal-overview-dialog deal-property-sheet-dialog",
        "aria-labelledby": "dealPropertyDialogTitle",
      },
      host,
    );
    $("panelBody").append(dialog);
    let sheet: ReturnType<MountDealPropertySheet> | null = null;
    const loadDebrief =
      property.last_tour_id && dealToursFromEngine()
        ? async (signal: AbortSignal) => {
            // The tour debrief route answers its stops in this shape.
            const data = (await readOverviewJson(
              `/api/engine/deals/${detail.deal.id}/tours/${property.last_tour_id}/debrief`,
              signal,
              { sessionFetch },
            )) as TourDebrief;
            const stop = data.stops.find((entry) => entry.property_id === property.id);
            if (!stop) return null;
            return {
              notes: (stop.notes ?? []).map(({ note }) => note).filter((note): note is string => Boolean(note)),
              reactions: (stop.reactions ?? []).map(({ respondent, reaction, note, tags }) => ({
                respondent: respondent ?? null,
                reaction: reaction ?? "",
                note: note ?? null,
                tags: Array.isArray(tags) ? tags : [],
              })),
            };
          }
        : undefined;
    const mount = () => {
      const { mountDealPropertySheet } = ports;
      if (!dialog.isConnected || !mountDealPropertySheet) return;
      sheet = mountDealPropertySheet(host, {
        titleId: "dealPropertyDialogTitle",
        property,
        offers,
        photoUrl,
        onClose: () => dialog.close(),
        ...(loadDebrief ? { loadDebrief } : {}),
      });
    };
    ports.bindPropertyBackdrop(dialog);
    dialog.addEventListener(
      "close",
      () => {
        sheet?.dispose();
        sheet = null;
        dialog.remove();
        cleanupUrl();
        if (opener?.isConnected) opener.focus({ preventScroll: true });
      },
      { once: true },
    );
    if (ports.dealAskLoaded) {
      mount();
      dialog.showModal();
    } else {
      dialog.showModal();
      void loadDealAsk().then(() => {
        if (dialog.open) mount();
      });
    }
  }

  async function loadLegacyProperty(dialog: HTMLDialogElement, property: string) {
    const status = requiredChild(dialog, ".dialog-body > p");
    status.textContent = "Loading property…";
    const controller = new AbortController();
    dialog.addEventListener("close", () => controller.abort(), { once: true });
    try {
      const params = new URLSearchParams({ property_id: property, as_of: new Date().toISOString() });
      const [{ propertyPanelView }, read] = await Promise.all([
        import("../tours/property-panel.ts"),
        readOverviewJson(`/api/tours/property-evidence/v1?${params}`, controller.signal, { sessionFetch }),
      ]);
      const data = field(read, "data");
      if (field(data, "schema") !== "tour-property-evidence.v1" || field(data, "property_id") !== property)
        throw Error("Property unavailable");
      const facts = propertyPanelView(data).filter((fact) => fact.status === "reviewed");
      if (facts.length) status.replaceWith(propertyFacts(facts.map((fact) => [fact.label, fact.value])));
      else status.textContent = "No reviewed property details are recorded.";
    } catch {
      if (!controller.signal.aborted) status.textContent = "Property details are unavailable.";
    }
  }

  function openUnansweredEmail(activityId: string, draftId: string | null) {
    return openDealUnansweredEmail(activityId, draftId, {
      document,
      getPanelDeal: () => state.panelDeal,
      getCorrespondence: () => state.panelDetail?.correspondence,
      openDealOverlay,
      emailConversation: (read) => emailConversation(read),
      loadDealAsk,
      mountDealReplySteering: (host) => mountDealReplySteering(host),
      sessionFetch,
    });
  }

  function displayedDealStep(id: string) {
    return state.panelDetail?.next_actions?.find(
      (row) => row.id === id && (row.status === "open" || row.status === undefined),
    );
  }

  const completingSteps = new Set<string>();
  async function completeDealStep(id: string) {
    const detail = state.panelDetail;
    const step = displayedDealStep(id);
    const version = dealStepVersion(step);
    const notice = $("detailStepStatus");
    if (!detail?.next_deal_saves || !step || !version) {
      if (notice) notice.textContent = "This step can no longer be marked done here. Open Plan to review it.";
      return;
    }
    if (completingSteps.has(step.id)) return;
    completingSteps.add(step.id);
    try {
      await saveStepDone(detail, step, version, notice);
    } finally {
      completingSteps.delete(step.id);
    }
  }
  async function saveStepDone(
    detail: WorkspaceDetail,
    step: DealActionRow,
    version: NonNullable<ReturnType<typeof dealStepVersion>>,
    notice: HTMLElement,
  ) {
    const operationKey = completeStepKey(step.id);
    const actor = state.selfActor;
    notice.textContent = "Saving…";
    const pending = pendingCommand(getCommandState(), operationKey);
    const result = await performCommand({
      operationKey,
      args: pending?.request ?? { next_step_id: step.id, base_version: version.change_id },
      getState: getCommandState,
      setState: setCommandState,
      newKey,
      call: ports.completeStep,
    });
    if (actor !== state.selfActor) return;
    const saved = result.status === "ok";
    const changed = ["version_conflict", "step_ended", "not_found"].includes(result.code ?? "");
    const undo =
      saved && state.panelDeal === detail.deal.id ? keepStepUndo(detail, step, actor, result.response) : undefined;
    if (saved) {
      ports.refreshBoard("after-write");
    }
    if (!notice.isConnected) return;
    if (saved || changed) await refreshPanel({ changed: true });
    if (!notice.isConnected) return;
    if (undo?.successor && stepUndo === undo)
      undo.successorVersion = state.panelDetail?.next_actions?.find((item) => item.id === undo.successor)?.change_id;
    notice.textContent = stepDoneText(saved, changed, result.status);
  }
  function keepStepUndo(detail: WorkspaceDetail, step: DealActionRow, actor: string | null, receipt: unknown) {
    const base_version = field(receipt, "change_id");
    const successor = field(field(receipt, "successor"), "next_step_id");
    const successorId = typeof successor === "string" && successor ? successor : null;
    stepUndo =
      typeof base_version === "number" && (!step.repeat_cadence || successorId)
        ? {
            dealId: detail.deal.id,
            actor,
            id: step.id,
            base_version,
            successor: step.repeat_cadence ? successorId : null,
          }
        : undefined;
    return stepUndo;
  }
  function stepDoneText(saved: boolean, changed: boolean, status: string) {
    if (saved)
      return $("detailReadStatus").textContent ? "Step marked done. Refresh to update this deal." : "Step marked done.";
    if (changed) return "This step changed. Review the latest version.";
    return status === "unknown"
      ? "Could not confirm this step is done. Choose Mark done again to check."
      : "Could not mark this step done. Try again.";
  }

  async function undoDealStep(button: HTMLButtonElement) {
    const undo = stepUndo;
    if (!undo || undo.dealId !== state.panelDeal || undo.actor !== state.selfActor || button.disabled) return;
    const { dealId, actor, id, base_version } = undo;
    const operationKey = stepUndoKey(undo);
    button.disabled = true;
    const result = await performCommand({
      operationKey,
      args: { id, action: "reopen", base_version },
      getState: getCommandState,
      setState: setCommandState,
      newKey,
      call: sendStepCommand,
    });
    const currentPanel = state.panelDeal === dealId && state.selfActor === actor;
    const undoRow = currentPanel ? $("panelBody").querySelector('[data-detail-read="step-undo"]') : null;
    if (result.status === "unknown") {
      if (stepUndo !== undo || !undoRow) return;
      const control = undoRow.querySelector<HTMLButtonElement>("[data-undo-step]");
      if (control) {
        control.disabled = false;
        control.textContent = "Check outcome";
      }
      $("detailStepStatus").textContent = "Could not confirm Undo. Check outcome.";
      return;
    }
    if (stepUndo === undo) {
      stepUndo = undefined;
      undoRow?.replaceChildren();
    }
    ports.refreshBoard("after-write");
    if (!currentPanel) return;
    const notice = $("detailStepStatus");
    await refreshPanel({ fresh: true });
    if (!notice?.isConnected || state.selfActor !== actor || stepUndo) return;
    notice.textContent = result.status === "ok" ? "Step reopened." : "This completion changed. Check the latest steps.";
    if (result.status === "ok")
      $("panelBody")
        .querySelector<HTMLElement>(`[data-detail-focus="next-step-${ports.escapeSelector(id)}"]`)
        ?.focus({ preventScroll: true });
  }

  function mountDealSharedNote(detail: WorkspaceDetail) {
    const actor = state.selfActor;
    if (!sharedNotesOn() || !detail.next_deal_saves || !actor) return;
    bindDraftActor(actor);
    const { id } = detail.deal;
    let note = dealSharedNotes.get(id);
    if (!note) {
      const created = createSharedNote({ kind: "deal", id }, actor, () => {
        if (dealSharedNotes.get(id) !== created) return;
        ports.clearNoteDraft(id);
        ports.refreshBoard("deal-update");
        if (state.panelDeal === id) void refreshPanel({ changed: true });
      });
      dealSharedNotes.set(id, created);
      note = created;
    }
    for (const formId of ["activityNoteForm", "overviewNoteForm"]) note.mount($(formId));
  }
  async function addCriticalDate(deal: string, form: HTMLFormElement, values: FormData) {
    if (!state.panelDetail?.next_deal_saves) return;
    const dueOnInput = requiredChild<HTMLInputElement>(form, '[name="due_on"]');
    const dueOn = resolvedDealDate(dueOnInput);
    if (!dueOn) {
      dueOnInput.reportValidity();
      return;
    }
    const source = String(values.get("source")).trim();
    const status = requiredChild(form, '[role="status"]');
    if (!source) {
      status.textContent = "Enter where the date came from.";
      requiredChild(form, '[name="source"]').focus();
      return;
    }
    const note = String(values.get("note")).trim();
    for (const control of form.elements) if ("disabled" in control) control.disabled = true;
    status.textContent = "Saving…";
    try {
      const result = await runFollowUp(`add-critical-date:${deal}`, {
        verb: "add-critical-date",
        args: { deal, kind: values.get("kind"), due_on: dueOn, source, note: note || undefined },
        summary: "Add critical date",
      });
      if (result?.status !== "ok") {
        status.textContent = result?.hint || result?.message || "The date could not be confirmed.";
        return;
      }
      if (!form.isConnected) return;
      form.reset();
      setDealDate(dueOnInput, "");
      status.textContent = "";
      requiredClosest(form, "[popover]").hidePopover();
      showToast("Critical date added");
    } finally {
      for (const control of form.elements) if ("disabled" in control) control.disabled = false;
    }
  }

  return {
    stepUndoHtml,
    openDealActivity,
    openOverviewProposal,
    openOverviewStep,
    openOverviewProperty,
    openUnansweredEmail,
    completeDealStep,
    undoDealStep,
    clearStepUndoForSuccessor(id: string | undefined) {
      if (stepUndo?.successor && id === stepUndo.successor) stepUndo = undefined;
    },
    mountDealSharedNote,
    clearSharedNotes: () => dealSharedNotes.clear(),
    unmountDealSharedNote: (id: string | null) => dealSharedNotes.get(id ?? "")?.unmount(),
    addCriticalDate,
  };
}
