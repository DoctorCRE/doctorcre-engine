import { dom } from "../dom.ts";
import { publishDocRead as defaultPublishDocRead, selectDocRecord as defaultSelectDocRecord } from "./doc-context.ts";
import { type BoardLead, type FocusIdentity, focusIdentity } from "./leads-board-views.ts";
import type { LeadRef } from "./leads-client.ts";
import type { DetailIntent, DetailLead, HistoryKind } from "./leads-detail-views.ts";
import { eligibleLead, leadTitle, normalizedStage, stageLabel } from "./leads-model.ts";
import { privateSession, sessionFetch } from "./private-session.ts";
import { createPageBudget } from "./read-budget.ts";

export type LinkedStepRead = { focused_step?: unknown } | null;

export type HistoryRequest<Detail extends DetailLead = DetailLead> = {
  kind: HistoryKind;
  epoch: number;
  actor: string | null;
  detail: Detail;
  done?: Promise<void>;
};

type DetailRead<Detail extends DetailLead = DetailLead> = {
  open?: boolean;
  intent?: DetailIntent | null;
  resolvedDetail?: Detail | null;
  focusStage?: boolean;
  linkedEmail?: string | null;
  viewMode?: string;
  allowMissing?: boolean;
  updateUrl?: boolean;
  trigger?: Element | null;
  savedTrigger?: FocusIdentity | null;
};

export type LeadsDetailLoaderState<Detail extends DetailLead = DetailLead> = {
  readonly identityReady: boolean;
  readonly actor: string | null;
  readonly drag: string | null;
  detailEpoch: number;
  historyRequest: HistoryRequest<Detail> | null;
  historyError: { kind: HistoryKind } | null;
  selectedId: string | null;
  detail: Detail | null;
  detailId: string | null;
  resumeDetail: DetailIntent | null;
  trigger: FocusIdentity | null;
};

type LeadsDetailLoaderClient = {
  getLeadDetail: (
    lead: { id: string },
    cursors?: { correspondence_cursor?: unknown; stage_history_cursor?: unknown },
  ) => Promise<unknown>;
  acknowledgeLeadEmail: (lead: LeadRef, key: string, actor: string) => Promise<Record<string, unknown>>;
};

type LeadsDetailLoaderPorts<Lead extends BoardLead, Detail extends DetailLead> = {
  readonly doc: Document;
  readonly state: LeadsDetailLoaderState<Detail>;
  readonly client: LeadsDetailLoaderClient;
  readonly emailAcknowledgements: Map<string, symbol | "cleared">;
  readonly getDetailMode: () => string | null;
  readonly getLinkedLeadId: () => string | null;
  readonly stepId: string | null;
  readonly leadById: (id: string | null | undefined) => Lead | undefined;
  readonly canEditLead: (lead: Detail | null | undefined) => boolean;
  readonly validateLeadDetail: (value: unknown, id: string) => Detail;
  readonly render: () => void;
  readonly paintDetail: (detail: Detail, intent?: DetailIntent | null) => void;
  readonly paintDetailFollowUp: () => void;
  readonly paintPaneActions: (detail: Detail | null) => void;
  readonly paintPaneDoc: (detail: Detail | null) => void;
  readonly clearGuidance: () => void;
  readonly hasResearchView: () => boolean;
  readonly closeInquiries: () => void;
  readonly setLeadUrl: (id: string | null, mode: string | null, options?: { replace?: boolean }) => void;
  readonly openDetailDialog: (mode: string | null) => void;
  readonly closeDetailSilently: () => void;
  readonly listView: () => boolean;
  readonly refreshReopenLastRecord: () => void;
  readonly authorizationFailure: (caught: unknown) => boolean;
  readonly reportLeadFailure: (operation: string, caught: unknown) => void;
  readonly isReadOnly?: () => boolean;
  readonly loadLinkedStep?: (step: string) => Promise<LinkedStepRead>;
  readonly createBudget?: typeof createPageBudget;
  readonly publishDocRead?: typeof defaultPublishDocRead;
  readonly selectDocRecord?: typeof defaultSelectDocRecord;
};

type LeadError = { code?: unknown; status?: unknown; name?: unknown };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const leadError = (error: unknown): LeadError => (isRecord(error) ? error : {});
const historyKeys = { correspondence: "id", stage_history: "event_id" } as const;

// historyKeys is keyed by exactly the history kinds.
export const historyKinds = Object.keys(historyKeys) as HistoryKind[];

export function historyTail<Detail extends DetailLead>(detail: Detail | null | undefined, kind: HistoryKind): unknown {
  const entries: readonly Record<string, unknown>[] | undefined = detail?.[kind];
  return entries?.at(-1)?.[historyKeys[kind]];
}

// getLeadDetail validates its detail; the rows follow the lead contract.
export function detailRead<Detail extends DetailLead = DetailLead>(
  response: unknown,
): { detail?: Detail | null | undefined } {
  // validateLeadDetail checks this detail before the page reads it.
  return isRecord(response) ? { detail: response.detail as Detail | null | undefined } : {};
}

const defaultLoadLinkedStep = async (id: string): Promise<LinkedStepRead> => {
  const response = await sessionFetch(`/api/engine/next-steps/${encodeURIComponent(id)}`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw Object.assign(new Error("Next step unavailable"), { status: response.status });
  const step: unknown = await response.json();
  return isRecord(step) && isRecord(step.party)
    ? { focused_step: { ...step, party_id: step.party.id, repeat_cadence: step.cadence } }
    : null;
};

export function createLeadsDetailLoader<Lead extends BoardLead, Detail extends DetailLead>({
  doc,
  state,
  client,
  emailAcknowledgements,
  getDetailMode,
  getLinkedLeadId,
  stepId,
  leadById,
  canEditLead,
  validateLeadDetail,
  render,
  paintDetail,
  paintDetailFollowUp,
  paintPaneActions,
  paintPaneDoc,
  clearGuidance,
  hasResearchView,
  closeInquiries,
  setLeadUrl,
  openDetailDialog,
  closeDetailSilently,
  listView,
  refreshReopenLastRecord,
  authorizationFailure,
  reportLeadFailure,
  isReadOnly = () => privateSession()?.readOnly === true,
  loadLinkedStep = defaultLoadLinkedStep,
  createBudget = createPageBudget,
  publishDocRead = defaultPublishDocRead,
  selectDocRecord = defaultSelectDocRecord,
}: LeadsDetailLoaderPorts<Lead, Detail>) {
  const { el, fragment } = dom(doc);
  const win = doc.defaultView || globalThis.window;

  function node(id: string): HTMLElement {
    const found = doc.getElementById(id);
    if (!found) throw new Error(`Missing lead workspace element #${id}`);
    return found;
  }

  function nodeAs<E extends HTMLElement>(id: string, type: { new (): E; prototype: E }): E {
    const found = node(id);
    if (!(found instanceof type)) throw new Error(`Unexpected lead workspace element #${id}`);
    return found;
  }

  const dialogNode = (id: string) => nodeAs(id, win.HTMLDialogElement);

  let drawerEmailAttempted = false;

  function appendHistory(detail: Detail, nextDetail: Detail, kind: HistoryKind): Detail {
    const page = detail[`${kind}_page`],
      next = nextDetail[`${kind}_page`];
    if (!next || (next.has_more && JSON.stringify(next.next_cursor) === JSON.stringify(page?.next_cursor)))
      throw new Error("History did not advance");
    const key = historyKeys[kind];
    const current: readonly Record<string, unknown>[] = detail[kind];
    const entries = new Map(current.map((entry) => [entry[key], entry]));
    // History entries are plain rows keyed by their history id.
    for (const entry of nextDetail[kind] as readonly Record<string, unknown>[]) entries.set(entry[key], entry);
    if (entries.size === detail[kind].length && next.has_more) throw new Error("History did not advance");
    return { ...detail, [kind]: [...entries.values()], [`${kind}_page`]: next };
  }

  function loadHistory(kind: string | undefined) {
    if (kind !== "correspondence" && kind !== "stage_history") return;
    const detail = state.detail,
      page = detail?.[`${kind}_page`];
    if (!state.identityReady || !detail || !page?.has_more || !page.next_cursor || state.historyRequest) return;
    const request: HistoryRequest<Detail> = { kind, epoch: state.detailEpoch, actor: state.actor, detail };
    state.historyRequest = request;
    state.historyError = null;
    request.done = readHistoryPage(request, page.next_cursor);
  }

  async function readHistoryPage(request: HistoryRequest<Detail>, cursor: unknown) {
    const { kind, detail } = request;
    paintDetail(detail);
    const current = () =>
      request.epoch === state.detailEpoch &&
      request.actor === state.actor &&
      state.detail === detail &&
      state.detailId === detail.id &&
      dialogNode("leadDetail").open;
    try {
      const response = detailRead<Detail>(await client.getLeadDetail(detail, { [`${kind}_cursor`]: cursor }));
      if (!current()) return;
      if (!response.detail || !leadById(detail.id) || !eligibleLead(response.detail)) {
        state.detail = null;
        dialogNode("leadDetail").close();
        return;
      }
      validateLeadDetail(response.detail, detail.id);
      state.detail = appendHistory(detail, response.detail, kind);
    } catch (error) {
      if (!current() || authorizationFailure(error)) return;
      state.historyError = { kind };
    } finally {
      if (state.historyRequest === request) {
        state.historyRequest = null;
        if (
          request.epoch === state.detailEpoch &&
          request.actor === state.actor &&
          state.detail &&
          dialogNode("leadDetail").open
        )
          paintDetail(state.detail);
      }
    }
  }

  function clearEmailBadge(id: string) {
    emailAcknowledgements.set(id, "cleared");
    if (!state.drag) render();
  }

  async function acknowledgeDrawerEmail(lead: Detail | null, actor: string | null) {
    if (
      !lead ||
      !canEditLead(lead) ||
      !lead.new_from_email ||
      drawerEmailAttempted ||
      emailAcknowledgements.has(lead.id) ||
      isReadOnly()
    )
      return;
    drawerEmailAttempted = true;
    const attempt = Symbol();
    emailAcknowledgements.set(lead.id, attempt);
    try {
      const saved = await client.acknowledgeLeadEmail(lead, crypto.randomUUID(), String(actor));
      if (saved.lead_id === lead.id && emailAcknowledgements.get(lead.id) === attempt) clearEmailBadge(lead.id);
    } catch (error) {
      if (emailAcknowledgements.get(lead.id) === attempt) reportLeadFailure("acknowledge email", error);
    } finally {
      if (emailAcknowledgements.get(lead.id) === attempt) emailAcknowledgements.delete(lead.id);
    }
  }

  const leadLink = (id: string) => `${win.location.origin}/leads?lead=${encodeURIComponent(id)}`;

  function showDetailLoading(
    id: string,
    lead: Lead | undefined,
    {
      intent,
      viewMode,
      updateUrl,
      trigger,
      savedTrigger,
      focusStage,
    }: Required<
      Pick<DetailRead<Detail>, "intent" | "viewMode" | "updateUrl" | "trigger" | "savedTrigger" | "focusStage">
    >,
  ) {
    closeInquiries();
    const replacingBeside = dialogNode("leadDetail").open && getDetailMode() === "beside" && viewMode === "beside";
    if (updateUrl && (viewMode === "beside" || viewMode === "page")) {
      setLeadUrl(id, viewMode, { replace: replacingBeside });
    }
    clearGuidance();
    state.resumeDetail = intent;
    // Name the opener before the board repaints its selection and replaces it.
    state.trigger = savedTrigger ?? focusIdentity(trigger ?? doc.activeElement);
    state.selectedId = id;
    render();
    selectDocRecord("lead", id);
    state.detailId = id;
    state.detail = null;
    paintDetailFollowUp();
    node("detailTitle").textContent = lead ? leadTitle(lead) : "Loading record";
    node("detailEyebrow").textContent = lead ? stageLabel(String(normalizedStage(lead))) : "";
    const page = nodeAs("openLeadPage", win.HTMLAnchorElement);
    page.href = `/leads?${new URLSearchParams({ lead: id, "record-view": "page" })}`;
    page.hidden = viewMode === "page";
    node("detailBody").replaceChildren(fragment(el("p", { class: "empty" }, "Updating…")));
    paintPaneActions(null);
    paintPaneDoc(null);
    openDetailDialog(viewMode);
    if (getDetailMode() === "beside" && !listView()) {
      [...node("leadBoard").querySelectorAll<HTMLElement>("[data-lead-id]")]
        .find((card) => card.dataset.leadId === id)
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
    node("leadPaneToggle").setAttribute("aria-pressed", "true");
    if (!focusStage) node("detailTitle").focus({ preventScroll: true });
    refreshReopenLastRecord();
  }

  function focusLoadedLead(
    id: string,
    actor: string | null,
    email: string | null,
    { open, intent, focusStage }: { open: boolean; intent: DetailIntent | null; focusStage: boolean },
  ) {
    const linkedEntry =
      open && !intent && id === getLinkedLeadId()
        ? node("detailBody").querySelector<HTMLElement>("[data-linked-entry]")
        : null;
    const emailEntry = email
      ? node("detailBody").querySelector<HTMLDetailsElement>(
          `.correspondence details[data-entry-key="${CSS.escape(email)}"]`,
        )
      : null;
    // Centered, the linked entry keeps room for the panels above it that are still loading.
    if (linkedEntry) {
      linkedEntry.focus({ preventScroll: true });
      linkedEntry.scrollIntoView({ block: "center" });
    }
    if (emailEntry) {
      emailEntry.open = true;
      emailEntry.querySelector<HTMLElement>("summary")?.focus();
    } else if (!linkedEntry && open && !focusStage) {
      node("detailTitle").focus({ preventScroll: true });
    }
    state.resumeDetail = null;
    if (focusStage) node("detailStage").focus();
    if (dialogNode("leadDetail").open && state.identityReady) void acknowledgeDrawerEmail(state.detail, actor);
  }

  function missingLeadHistory(
    detail: Detail,
    {
      open,
      intent,
      searchOlderEmail,
      email,
    }: { open: boolean; intent: DetailIntent | null; searchOlderEmail: boolean; email: string | null },
  ) {
    return historyKinds.find((kind) => {
      if (!detail[`${kind}_page`]?.has_more) return false;
      const tail = intent?.historyTails[kind] ?? historyTail(open ? null : state.detail, kind);
      const entries: readonly Record<string, unknown>[] = detail[kind];
      const missing = (target: unknown) => target && !entries.some((entry) => entry[historyKeys[kind]] === target);
      return missing(tail) || (kind === "correspondence" && searchOlderEmail && missing(email));
    });
  }

  function clearResolvedHistoryError(detail: Detail) {
    const failedKind = state.historyError?.kind;
    if (failedKind && !detail[`${failedKind}_page`]?.has_more) state.historyError = null;
  }

  async function restoreAndShowLeadDetail(
    response: { detail: Detail },
    record: Lead | { id: string },
    {
      id,
      open,
      intent,
      email,
      current,
      stepRead,
      actor,
      focusStage,
    }: {
      id: string;
      open: boolean;
      intent: DetailIntent | null;
      email: string | null;
      current: () => boolean;
      stepRead: Promise<LinkedStepRead> | null;
      actor: string | null;
      focusStage: boolean;
    },
  ) {
    let searchOlderEmail = Boolean(email);
    const budgets = new Map(historyKinds.map((kind) => [kind, createBudget({ document: doc })]));
    // eslint-disable-next-line no-restricted-syntax -- Max 100 continuation reads per history kind.
    for (;;) {
      if (state.historyRequest) {
        await state.historyRequest.done;
        if (!current()) return;
      }
      const kind = missingLeadHistory(response.detail, { open, intent, searchOlderEmail, email });
      if (!kind) break;
      // budgets holds a page budget for every history kind.
      const remaining = (budgets.get(kind) as () => number)();
      if (kind === "correspondence" && remaining === 0) searchOlderEmail = false;
      const older = detailRead<Detail>(
        await client.getLeadDetail(record, {
          [`${kind}_cursor`]: response.detail[`${kind}_page`]?.next_cursor,
        }),
      );
      if (!current()) return;
      if (!older.detail || !eligibleLead(older.detail)) {
        closeDetailSilently();
        state.detail = null;
        return;
      }
      validateLeadDetail(older.detail, id);
      response.detail = appendHistory(response.detail, older.detail, kind);
    }
    clearResolvedHistoryError(response.detail);
    let detail = response.detail;
    if (stepRead) {
      const focusedStep = (await stepRead)?.focused_step;
      if (!current()) return;
      detail = withFocusedLeadStep(detail, focusedStep);
    }
    showLeadDetail(detail, id, actor, email, { open, intent, focusStage });
  }

  function showLeadUnavailable(focusStage: boolean) {
    clearGuidance();
    state.resumeDetail = null;
    state.detail = null;
    node("detailTitle").textContent = "Record unavailable";
    node("detailBody").replaceChildren(fragment(el("p", { class: "empty", role: "alert" }, "Record unavailable.")));
    if (!focusStage) node("detailTitle").focus({ preventScroll: true });
  }

  function showLeadDetailFailure(caught: unknown, epoch: number, focusStage: boolean) {
    if (epoch !== state.detailEpoch) return;
    const error = leadError(caught);
    if (error.status === 404 || error.code === "not_found" || error.code === "lead_not_found") {
      showLeadUnavailable(focusStage);
      return;
    }
    if (authorizationFailure(caught)) return;
    clearGuidance();
    state.detail = null;
    const unreachable = error.code === "network_error" || error.code === "read_timeout";
    node("detailBody").replaceChildren(
      fragment(
        el(
          "p",
          { class: "empty", role: "alert" },
          unreachable ? "Connection interrupted · reconnecting…" : "Lead details were refused.",
        ),
      ),
    );
  }

  function canShowLeadDetail(detail: Detail | null | undefined, id: string, allowMissing: boolean) {
    return detail && detail.id === id && eligibleLead(detail) && (allowMissing || leadById(id));
  }

  function readLinkedLeadStep(id: string, current: () => boolean): Promise<LinkedStepRead> | null {
    return id === getLinkedLeadId() && stepId
      ? loadLinkedStep(stepId).catch((error: unknown) => {
          if (current()) reportLeadFailure("read linked step", error);
          return null;
        })
      : null;
  }

  function clearUnavailableDetail(allowMissing: boolean, viewMode: string, focusStage: boolean) {
    if (allowMissing || viewMode === "beside" || viewMode === "page") {
      showLeadUnavailable(focusStage);
      return;
    }
    state.resumeDetail = null;
    closeDetailSilently();
    state.detail = null;
  }

  function showLeadDetail(
    detail: Detail,
    id: string,
    actor: string | null,
    email: string | null,
    { open, intent, focusStage }: { open: boolean; intent: DetailIntent | null; focusStage: boolean },
  ) {
    const unchanged = JSON.stringify(state.detail) === JSON.stringify(detail);
    state.detail = detail;
    if (!unchanged || !hasResearchView()) paintDetail(detail, intent);
    focusLoadedLead(id, actor, email, { open, intent, focusStage });
  }

  function withFocusedLeadStep(detail: Detail, focusedStep: unknown): Detail {
    if (
      isRecord(focusedStep) &&
      focusedStep.id === stepId &&
      focusedStep.party_id === detail.party_id &&
      typeof focusedStep.what === "string"
    ) {
      return { ...detail, focused_step: focusedStep };
    }
    return detail;
  }

  async function readDetail(
    id: string,
    {
      open = true,
      intent = null,
      resolvedDetail = null,
      focusStage = false,
      linkedEmail = null,
      viewMode = "native",
      allowMissing = false,
      updateUrl = false,
      trigger = null,
      savedTrigger = null,
    }: DetailRead<Detail> = {},
  ) {
    const lead = leadById(id),
      epoch = ++state.detailEpoch,
      actor = state.actor;
    state.historyRequest = null;
    if (open) state.historyError = null;
    if (!state.identityReady || (!lead && !allowMissing)) return;
    if (open && !intent) drawerEmailAttempted = false;
    if (open) {
      showDetailLoading(id, lead, { intent, viewMode, updateUrl, trigger, savedTrigger, focusStage });
    }
    const current = () =>
      epoch === state.detailEpoch && actor === state.actor && state.detailId === id && dialogNode("leadDetail").open;
    const stepRead = readLinkedLeadStep(id, current);
    try {
      const raw = resolvedDetail ? { detail: resolvedDetail } : await client.getLeadDetail(lead ?? { id });
      const response = detailRead<Detail>(raw);
      if (!current()) return;
      if (!canShowLeadDetail(response.detail, id, allowMissing) || !response.detail) {
        clearUnavailableDetail(allowMissing, viewMode, focusStage);
        return;
      }
      validateLeadDetail(response.detail, id);
      if (resolvedDetail) publishDocRead("getLeadDetail", raw, [lead ?? { id }]);
      selectDocRecord("lead", id);
      const email = linkedEmail && UUID.test(linkedEmail) ? linkedEmail.toLowerCase() : null;
      await restoreAndShowLeadDetail({ detail: response.detail }, lead ?? { id }, {
        id,
        open,
        intent,
        email,
        current,
        stepRead,
        actor,
        focusStage,
      });
    } catch (error) {
      showLeadDetailFailure(error, epoch, focusStage);
    }
  }

  return {
    appendHistory,
    loadHistory,
    readHistoryPage,
    clearEmailBadge,
    acknowledgeDrawerEmail,
    leadLink,
    missingLeadHistory,
    clearResolvedHistoryError,
    withFocusedLeadStep,
    readDetail,
  };
}
