import type { mountCallReview, mountEngineCallReview } from "../call-review.tsx";
import { dealsSaveToEngine } from "./boot-mode.ts";
import { callChangeText, dayLabel } from "./call-change-words.ts";
import { compareInstants } from "./change-receipts.ts";
import { PHASE_BY_SLUG, phaseLabel } from "./client.ts";
import type { CommandRequest } from "./command-feedback.ts";
import { CALL_MODE_HEADER, CALL_MODE_STATES, CALL_MODE_URL, requestCompanion } from "./post-call-client.ts";
import { privateSession } from "./private-session.ts";
import { createPageBudget } from "./read-budget.ts";
import { createRetainedCommands } from "./retained-commands.ts";
import { mountLocalTicker, mountVisibilityPoll, type VisibilityPollHandle } from "./visibility-poll.ts";

export { CALL_MODE_HEADER, CALL_MODE_URL };
/** get-call-context refuses more than this many deal ids in one request. */
export const CALL_CONTEXT_BATCH = 50;
const CALL_MODES: readonly string[] = Object.freeze(["weekly_deal_call", "other_call"]);
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const TIMER_WORDS: Record<string, string> = {
  idle: "Ready",
  transcribing: "Processing",
  ready_to_extract: "Transcript ready",
  awaiting_context: "Processing",
  ready_review: "Ready for review",
  held_review: "Waiting for your review",
  blocked: "Needs attention",
  needs_attention: "Needs attention",
  filed: "Summary saved",
  state_unknown: "Check call recorder status",
};
const STATE_WORDS: Record<string, string> = {
  transcribing: "Processing this call",
  ready_to_extract: "Transcript ready for extraction",
  awaiting_context: "Processing this call",
  ready_review: "Call summary ready for review",
  held_review: "An earlier recording is waiting for your review. You can start another call.",
  blocked: "This call needs attention",
  needs_attention: "This call needs attention",
  filed: "Call summary saved",
  state_unknown: "Recorder state needs attention",
};
const POST_CALL_STATUS_WORDS: Record<string, string> = { ready_review: "review_ready", blocked: "failed" };

type CallReviewOptions = Parameters<typeof mountCallReview>[1];
type EngineReviewOptions = Parameters<typeof mountEngineCallReview>[1];
type AppliedEffect = NonNullable<EngineReviewOptions["applied"]>[number];
type CallReviewView = ReturnType<typeof mountCallReview> | ReturnType<typeof mountEngineCallReview>;
type CompanionPayload = Record<string, unknown>;
// createPostCallClient(...), as Call Mode calls it: a session is passed through as the page holds it.
type PostCallClient = {
  publishCallContext(context: unknown, native?: boolean): Promise<unknown>;
  getStatus(session: string | null | undefined): Promise<CompanionPayload>;
  syncStatus(session: string | null): Promise<unknown>;
  getNativeStatus(session: string | null, current?: () => boolean): Promise<CompanionPayload>;
  createOutlookDraft(session: string | null, draftId: string, contentHash: string): Promise<CompanionPayload>;
  getCaptureReview(session: string): Promise<unknown>;
  dismissDraft(session: string, draft: string, contentHash: string | undefined): Promise<void>;
  approveAndCreateDraft(
    source: string | undefined,
    session: string | null,
    draft: string,
    contentHash: string,
    current?: () => boolean,
  ): Promise<CompanionPayload>;
  undoCaptureEffect(session: string, effect: string): Promise<void>;
  resolveQuestion(session: string | null, questionId: string, resolution: string): Promise<CompanionPayload>;
};
type CompanionFetch = (url: string, init: RequestInit & { targetAddressSpace?: string }) => Promise<Response>;
type SaveResult = { ok: boolean; pending?: boolean | undefined };

/** The Deal Room client methods Call Mode and its review panels call. */
export type CallModeClient = ReturnType<CallReviewOptions["client"]> &
  EngineReviewOptions["client"] & {
    selfActor?: string | null | undefined;
    getCallContext?(args: { deal_ids: string[] }): Promise<unknown>;
    savePartnerRecord?(
      path: string,
      key: string,
      receipt: string,
      args?: Record<string, unknown> | null,
    ): Promise<SaveResult>;
    resolvePostCallCandidate(request: Readonly<CommandRequest>): Promise<unknown>;
    resolveConfirm(request: Readonly<CommandRequest>): Promise<unknown>;
  };

export type AgendaDeal = { id: string; name?: string | undefined };

type CallModeTimers = Pick<WindowOrWorkerGlobalScope, "setInterval" | "clearInterval" | "setTimeout" | "clearTimeout">;
export type CallModeDeps = { [Timer in keyof CallModeTimers]?: CallModeTimers[Timer] | undefined } & {
  root: Document;
  client: () => CallModeClient | null | undefined;
  postCallClient: PostCallClient;
  fetchImpl?: CompanionFetch | undefined;
  agendaDeals: () => readonly AgendaDeal[];
  scope: () => { workspace_kind: string; account_client_id?: string | undefined };
  dealName?: ((id: string | undefined) => string | undefined) | undefined;
  dateLabel?: ((value: string) => string) | undefined;
  toast?: ((message: string) => void) | undefined;
  startAgenda?: (() => unknown) | undefined;
  onConfirmed?: (() => unknown) | undefined;
  now?: (() => number) | undefined;
  eligibilityTimeoutMs?: number | undefined;
  requestTimeoutMs?: number | undefined;
};

type CallContextDeal = {
  id?: unknown;
  name?: unknown;
  owner?: unknown;
  operating_state?: unknown;
  participants?: unknown;
};
type CallParticipant = { party_id: string; ref: string; name: string; email: string; role: string };
type CallModeSnapshot = {
  state: string;
  session?: string | null | undefined;
  mode?: string | undefined;
  started_at?: string | undefined;
  speaker_labels?: { mic?: string | undefined; system?: string | undefined } | undefined;
};
type ItemChecks = { unavailable?: boolean; flagged?: boolean; reasons?: unknown };
type ProposalItem = {
  candidate_id?: string | undefined;
  candidate_status?: string | undefined;
  status?: string | undefined;
  applied_automatically?: boolean | undefined;
  review_reason?: string | undefined;
  text?: string | undefined;
  next_date?: string | undefined;
  value?: string | undefined;
  started_on?: string | undefined;
};
type ReportItem = ProposalItem & {
  deal_id?: string | undefined;
  deal_name?: string | undefined;
  action?: string | undefined;
  title?: string | undefined;
  summary?: string | undefined;
  update?: string | undefined;
  due_on?: string | undefined;
  checks?: ItemChecks | undefined;
  candidate_kind?: string | undefined;
  kind?: string | undefined;
  candidate_table?: string | undefined;
  next_step?: ProposalItem | null | undefined;
  phase_move?: ProposalItem | null | undefined;
  occurred_at?: unknown;
  at?: unknown;
  created_at?: unknown;
  recorded_at?: unknown;
};
type DraftProposal = {
  draft_id: string;
  candidate_id?: string | undefined;
  candidate_status?: string | undefined;
  status?: string | undefined;
  idempotent?: boolean | undefined;
  deal_id?: string | undefined;
  deal_name?: string | undefined;
  recipient_name?: string | undefined;
  recipient_email?: string | undefined;
  subject?: string | undefined;
  body?: string | undefined;
  content_hash?: string | undefined;
  checks?: ItemChecks | undefined;
};
type QuestionOption = string | { label?: string | undefined; text?: string | undefined };
type QuestionItem =
  | string
  | {
      id?: string | undefined;
      question?: string | undefined;
      text?: string | undefined;
      summary?: string | undefined;
      options?: QuestionOption[] | undefined;
      resolved?: boolean | undefined;
      resolution?: string | undefined;
    };
type EngineCallReceipt = {
  outcome?: string | undefined;
  activity_id?: unknown;
  about?: unknown;
  local_session?: unknown;
  source_session_id?: unknown;
};
type PostCallEnvelope = {
  report?: { summary?: string | undefined; open_questions?: QuestionItem[] | undefined } | undefined;
  joe_tasks?: ReportItem[] | undefined;
  dell_tasks?: ReportItem[] | undefined;
  deal_updates?: ReportItem[] | undefined;
  deals?: ReportItem[] | undefined;
  review_questions?: QuestionItem[] | undefined;
  questions?: QuestionItem[] | undefined;
  draft_proposals?: DraftProposal[] | undefined;
  drafts?: DraftProposal[] | undefined;
  automatic?: { finished_at?: unknown; applied?: unknown; kept_for_review?: unknown } | undefined;
  engine_call?: EngineCallReceipt | undefined;
};
type CaptureEffect = AppliedEffect & { content_hash?: string | undefined };
type CaptureReview = { activity_id: string; effects: CaptureEffect[]; source: string };
type QuestionEdit = { text: string; busy?: boolean; error?: string | null };
type PostCallState = {
  status: string;
  session: string | null;
  weekly: boolean;
  report: PostCallEnvelope | null;
  error: string | null;
  contextReady: boolean;
  contextAttempted: boolean;
  draftErrors: Map<string, string>;
  questionEdits: Map<string, QuestionEdit>;
  errorAction?: "report" | "context";
  readyAt?: number | null;
  applyTimedOut?: boolean;
  engineFilingFinished?: boolean;
  captureReview?: CaptureReview | null;
};
type ContextSlot = { session: string; generation: number; promise?: Promise<boolean> };
type CallModeState = {
  callMode: CallModeSnapshot;
  postCall: PostCallState;
  pollTimer: VisibilityPollHandle | null;
  tickTimer: { dispose(): void } | null;
  contextInFlight: ContextSlot | null;
  eligibility: "unknown" | "checking" | "available" | "unavailable";
  eligibilityInFlight: Promise<boolean> | null;
  recorderUncertain?: boolean;
  callGeneration?: number;
  statusSequence?: number;
  statusInFlight?: { session: string; sequence: number } | null;
  uncertainDrafts?: Map<string, { session: string | null; hash: string | undefined }>;
};
type Child = Node | string | null | undefined;
// What the companion and Engine clients reject with: Errors, some carrying a status or outcome flag.
type RecordError = Error & { status?: number; outcomeUnknown?: boolean; pendingRequest?: unknown };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isElement = (target: EventTarget | null | undefined): target is Element =>
  isRecord(target) && "closest" in target && typeof target.closest === "function";
const causeMessage = (error: Error): unknown => (isRecord(error.cause) ? error.cause.message : undefined);

/**
 * The index the companion's validate_context accepts, from get-call-context's
 * answer: string owner/name/state, and only participants that are an exact,
 * addressable party (the partners' own "lead" rows carry no party and are not
 * someone a draft can go to). Nothing is looked up by name.
 */
export function shapeCallContextDeals(deals: readonly CallContextDeal[]) {
  const text = (value: unknown) => (value == null ? "" : String(value));
  return deals.map((deal) => {
    const participants = shapeCallParticipants(deal.participants, text);
    return {
      id: String(deal.id),
      name: text(deal.name),
      owner: text(deal.owner),
      operating_state: text(deal.operating_state),
      participants,
    };
  });
}

function shapeCallParticipants(parties: unknown, text: (value: unknown) => string): CallParticipant[] {
  const seen = new Map<string, CallParticipant>();
  const list: readonly unknown[] = Array.isArray(parties) ? parties : [];
  for (const party of list) {
    if (!isRecord(party) || party.party_id == null) continue;
    const partyId = String(party.party_id);
    const ref = text(party.ref).trim() || (UUID.test(partyId) ? partyId : "");
    if (!ref) continue;
    const role = text(party.role);
    const prior = seen.get(partyId);
    if (!prior) {
      seen.set(partyId, { party_id: partyId, ref, name: text(party.name), email: text(party.email), role });
      continue;
    }
    if (!role || prior.role.split(", ").includes(role)) continue;
    prior.role = prior.role ? `${prior.role}, ${role}` : role;
  }
  return [...seen.values()];
}

/**
 * Read the exact context for these agenda deals, in batches the verb accepts.
 * Throws with a sentence a partner can act on; never returns a partial index.
 */
export async function readCallContextIndex(
  client: CallModeClient | null | undefined,
  agenda: readonly { id: string }[],
) {
  if (!client?.getCallContext) throw new Error("The exact call-context index is not available for this account.");
  if (!agenda.length)
    throw new Error("This weekly agenda has no active deals. Open Deals (the team pipeline) and try again.");
  const allowed = new Set(agenda.map((deal) => deal.id));
  const ids = [...allowed];
  const known: ReadonlySet<unknown> = allowed;
  const exact: CallContextDeal[] = [];
  const takePage = createPageBudget();
  // eslint-disable-next-line no-restricted-syntax -- Call context batches consume takePage before each batch; a max of 100 batches per explicit context load.
  for (let start = 0; start < ids.length; start += CALL_CONTEXT_BATCH) {
    takePage();
    const answer = await client.getCallContext({ deal_ids: ids.slice(start, start + CALL_CONTEXT_BATCH) });
    const deals = isRecord(answer) ? answer.deals : undefined;
    if (!Array.isArray(deals)) throw new Error("The call-context index returned an invalid response.");
    exact.push(...deals);
  }
  const active = exact.filter((deal) => known.has(deal.id) && deal.operating_state === "active");
  if (!active.length) throw new Error("The call-context index returned no active agenda work.");
  for (const deal of active) {
    if (!deal.id || !deal.name || !Array.isArray(deal.participants))
      throw new Error("The call-context index is missing exact deal or participant metadata.");
  }
  return shapeCallContextDeals(active);
}

function elapsedTime(startedAt: string | undefined, now: () => number) {
  if (!startedAt) return "0:00";
  const seconds = Math.max(0, Math.floor((now() - Date.parse(startedAt)) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function reportText(value: unknown) {
  return String(value || "")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu, "unmatched record")
    .replace(/\bP-\d+\b/giu, "unmatched participant");
}

function postCallItemStatus(item: ProposalItem | DraftProposal) {
  return item.candidate_status || item.status || (item.candidate_id ? "pending" : "needs_review");
}

const idlePostCall = (): PostCallState => ({
  status: "idle",
  session: null,
  weekly: false,
  report: null,
  error: null,
  contextReady: false,
  contextAttempted: false,
  draftErrors: new Map(),
  questionEdits: new Map(),
});

// The companion's post-call payloads follow its report contract; only their state is checked here.

function isCaptureReview(value: unknown, activityId: string): value is Omit<CaptureReview, "source"> {
  return isRecord(value) && value.activity_id === activityId && Array.isArray(value.effects);
}

/**
 * Call Mode for one page (document in the browser). The client is the current
 * DealRoomClient; postCallClient is createPostCallClient(...); agendaDeals is
 * the active agenda the weekly call covers; startAgenda opens the weekly
 * agenda; onConfirmed reloads after a confirmed item.
 */
export function createCallMode(deps: CallModeDeps) {
  const candidateCommands = createRetainedCommands({ scope: () => deps.client()?.selfActor || null });
  const root = deps.root;
  function element<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    attributes: Record<string, unknown>,
    ...children: Child[]
  ): HTMLElementTagNameMap[K] {
    const node = root.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value ?? ""));
    node.append(...children.map((child) => (child == null ? "" : child)));
    return node;
  }
  const paragraph = (text: Child, attributes: Record<string, unknown> = {}) => element("p", attributes, text);
  const button = (label: string, className: string, attributes: Record<string, unknown> = {}) =>
    element("button", { type: "button", class: className, ...attributes }, label);
  function paint(target: Element, ...children: (Node | string)[]) {
    const fragment = root.createDocumentFragment();
    fragment.append(...children);
    fragment.normalize();
    target.replaceChildren(fragment);
  }
  const $ = <E extends Element = HTMLElement>(selector: string) => root.querySelector<E>(selector);
  function required<E extends Element = HTMLElement>(selector: string): E {
    const node = $<E>(selector);
    if (!node) throw new Error(`Missing Call Mode element ${selector}`);
    return node;
  }
  const engineSaves = dealsSaveToEngine(root);
  const engineSignIn = () => privateSession()?.engineSignIn === true;
  if (engineSaves) {
    const weekly = $('[data-call-mode-start="weekly_deal_call"]');
    if (weekly) weekly.hidden = true;
    const detail = $("#callModeDetail");
    if (detail) detail.hidden = true;
  }
  const fetchImpl: CompanionFetch =
    deps.fetchImpl || ((url, init) => fetch(url, { ...init, signal: init.signal ?? null }));
  const now = deps.now || (() => Date.now());
  const toast = deps.toast || (() => {});
  const dealName = deps.dealName || (() => undefined);
  const dateLabel = deps.dateLabel || dayLabel;
  const timers = {
    setInterval:
      deps.setInterval ||
      // eslint-disable-next-line no-restricted-syntax -- Timer adapter used only by mountLocalTicker; ceil(30 minutes / intervalMs) ticks. Local repaint only; callback error stops the clock without retry The owning mountLocalTicker stops hidden, after 30-minute idle, or on disposal
      ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => setInterval(handler, timeout, ...args)),
    clearInterval: deps.clearInterval || ((h?: number) => clearInterval(h)),
    setTimeout:
      deps.setTimeout ||
      // eslint-disable-next-line no-restricted-syntax -- Post-call poll adapter is limited by mountVisibilityPoll to a max of 20 attempts, with hidden/idle stops and failure backoff.
      ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => setTimeout(handler, timeout, ...args)),
    clearTimeout: deps.clearTimeout || ((h?: number) => clearTimeout(h)),
  };
  const reviewClient = (): CallModeClient => {
    const client = deps.client();
    if (!client) throw new Error("The Deal Room client is not available.");
    return client;
  };
  let disposed = false;
  let manualLog: HTMLDetailsElement | undefined;
  const unsettledLogs = new Map<string | null, HTMLDetailsElement>();
  const state: CallModeState = {
    callMode: { state: "idle" },
    postCall: idlePostCall(),
    pollTimer: null,
    tickTimer: null,
    contextInFlight: null,
    eligibility: "unknown",
    eligibilityInFlight: null,
  };

  function manualLogDeal() {
    const location = root.defaultView?.location;
    if (location?.pathname !== "/deals") return null;
    const deal = new URLSearchParams(location.search).get("deal");
    return UUID.test(deal || "") ? deal : null;
  }

  function mountManualLog(dialog: HTMLDialogElement | null) {
    const deal = manualLogDeal();
    if (manualLog?.dataset.deal === deal) return;
    manualLog?.remove();
    manualLog = unsettledLogs.get(deal);
    if (!deal || !dialog) return;
    const actions = dialog.querySelector(".call-mode-actions");
    if (manualLog) {
      actions?.after(manualLog);
      return;
    }
    const client = deps.client();
    if (!client?.savePartnerRecord) return;
    const log = root.createElement("details");
    manualLog = log;
    log.className = "call-mode-actions";
    log.dataset.deal = deal;
    const kindField = element(
      "select",
      { name: "kind" },
      element("option", { value: "call" }, "Call"),
      element("option", { value: "meeting" }, "Meeting"),
    );
    const summaryField = element("textarea", { name: "summary", rows: "3", maxlength: "10000", required: "" });
    const fields = element(
      "fieldset",
      {},
      "\n          ",
      element("label", { class: "field" }, "Activity type", kindField),
      "\n          ",
      element("label", { class: "field" }, "Summary", summaryField),
      "\n        ",
    );
    const button = element("button", { type: "submit", class: "primary" }, "Save activity");
    const status = paragraph("", { role: "status" });
    const form = element("form", {}, "\n        ", fields, "\n        ", button, "\n        ", status, "\n      ");
    paint(log, element("summary", {}, "Log a call or meeting"), "\n      ", form);
    actions?.after(log);
    let pending = false;
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (disposed || button.disabled || deal !== manualLogDeal()) return;
      const kind = kindField.value;
      const summary = summaryField.value.trim();
      if (kind !== "call" && kind !== "meeting") return;
      if (!summary) {
        status.textContent = "Enter a summary.";
        summaryField.focus();
        return;
      }
      button.disabled = fields.disabled = true;
      unsettledLogs.set(deal, log);
      status.textContent = pending ? "Checking outcome…" : "Saving…";
      const result = await client.savePartnerRecord?.(
        "/api/engine/activities",
        `manual-activity:${deal}`,
        "activity_id",
        pending ? undefined : { kind, summary, about: [{ deal_id: deal }] },
      );
      if (disposed || !result) return;
      pending = Boolean(result.pending);
      if (!pending) unsettledLogs.delete(deal);
      button.disabled = false;
      fields.disabled = pending;
      button.textContent = pending ? "Check outcome" : "Save activity";
      if (!result.ok) {
        status.textContent = pending
          ? "Could not confirm the save. Check its outcome before making changes."
          : "Could not save this activity. Check the deal and try again.";
        return;
      }
      form.reset();
      status.textContent = kind === "call" ? "Call saved." : "Meeting saved.";
      const view = root.defaultView;
      if (deal === manualLogDeal() && view)
        root.dispatchEvent(new view.CustomEvent("doctorcre:deal-activity-saved", { detail: deal }));
    });
  }

  // Only a read of the companion can establish eligibility. Abort the request
  // and bound the whole response (including JSON) even if a transport hangs.
  function checkEligibility() {
    if (disposed) return Promise.resolve(false);
    if (state.eligibilityInFlight) return state.eligibilityInFlight;
    state.eligibility = "checking";
    render();
    const probe = (async () => {
      try {
        const snapshot = await api("state", null, deps.eligibilityTimeoutMs ?? 1200);
        if (disposed) return false;
        state.callMode = snapshot;
        state.eligibility = "available";
        return true;
      } catch {
        state.eligibility = "unavailable";
        stopPolling();
        if (state.tickTimer) state.tickTimer.dispose();
        state.tickTimer = null;
        return false;
      } finally {
        state.eligibilityInFlight = null;
        render();
      }
    })();
    state.eligibilityInFlight = probe;
    return probe;
  }

  const callModeActive = (snapshot: CallModeSnapshot = state.callMode) => snapshot?.state === "recording";
  const postCallDealName = (item: ReportItem | DraftProposal) => item.deal_name || dealName(item.deal_id) || "Deal";

  // The companion's recorder snapshots follow its state contract; only the state name is checked here.
  async function api(
    path: string,
    body: Record<string, unknown> | null = null,
    timeoutMs = deps.requestTimeoutMs,
  ): Promise<CallModeSnapshot> {
    const options = body
      ? {
          method: "POST",
          headers: { "content-type": "application/json", ...CALL_MODE_HEADER },
          body: JSON.stringify(body),
          targetAddressSpace: "loopback",
        }
      : { method: "GET", targetAddressSpace: "loopback" };
    const payload = await requestCompanion(`${CALL_MODE_URL}/api/${path}`, options, { fetchImpl, timeoutMs });
    if (typeof payload.state !== "string" || !CALL_MODE_STATES.includes(payload.state)) {
      throw Object.assign(new Error("Local Call Mode response unavailable. Check local state before retrying."), {
        outcomeUnknown: Boolean(body),
      });
    }
    // The local recorder answered with its snapshot; its fields are read as optional.
    return payload as CallModeSnapshot;
  }
  function showFailure(error: RecordError) {
    const notice = $("#callModePermission");
    if (notice) {
      notice.textContent = error.message;
      notice.hidden = false;
    }
    toast(error.message);
  }
  async function reconcileRecorder() {
    if (!state.recorderUncertain) return false;
    const snapshot = await api("state");
    if (snapshot.state === "state_unknown")
      throw new Error("Recorder outcome unknown. Check call recorder status before another action.");
    state.recorderUncertain = false;
    const notice = $("#callModePermission");
    if (notice) notice.hidden = true;
    await refresh({ snapshot });
    toast("Local recorder state refreshed. Review it before another recording action.");
    return true;
  }

  function renderRecorderButton(recording: boolean) {
    const toolbarButton = $("#callModeButton");
    if (toolbarButton) {
      toolbarButton.classList.toggle("recording", recording);
      const elapsed = recording ? elapsedTime(state.callMode.started_at, now) : "";
      paint(
        toolbarButton,
        element("span", { "aria-hidden": "true" }, recording ? "●" : "☎"),
        "Call recorder",
        element("span", { class: "app-shell-recorder-status" }, recording ? `Recording ${elapsed}` : "Connected"),
      );
      toolbarButton.setAttribute("aria-label", recording ? `Call Mode recording ${elapsed}` : "Call mode");
    }
  }

  function renderRecorderAvailability(eligible: boolean, recording: boolean) {
    renderRecorderButton(recording);
    $("#callModeStage")?.classList.toggle("recording", recording);
    const availability = $("#callModeAvailability");
    if (availability) {
      availability.hidden = eligible;
      availability.textContent =
        state.eligibility === "unknown" ? "Not connected" : state.eligibility === "checking" ? "Checking…" : "Offline";
    }
    for (const id of ["callModeButton", "callModeStandalone"]) {
      const element = $(`#${id}`);
      if (element) element.hidden = !eligible || (id === "callModeStandalone" && engineSignIn());
    }
    const recheck = $<HTMLButtonElement>("#callModeRetry");
    if (recheck) {
      recheck.hidden = eligible;
      recheck.disabled = state.eligibility === "checking";
    }
  }

  function renderRecorderOffline() {
    for (const id of [
      "callModeStarts",
      "callModeConsentRow",
      "callModeStop",
      "callModeSpeakers",
      "postCallPanel",
      "callModePermission",
    ]) {
      const element = $(`#${id}`);
      if (element) element.hidden = true;
    }
    const callState = $("#callModeState");
    if (callState) callState.textContent = "Call recorder offline";
    const timer = $("#callModeTimer");
    if (timer) timer.textContent = "";
    const detail = $("#callModeDetail");
    if (detail) detail.textContent = "";
  }

  function render() {
    const eligible = !disposed && state.eligibility === "available";
    const recording = eligible && !state.recorderUncertain && callModeActive();
    renderRecorderAvailability(eligible, recording);
    if (!eligible) {
      renderRecorderOffline();
      return;
    }
    const snapshot = state.callMode || { state: "idle" };
    const processing = ["transcribing", "ready_to_extract", "filed"].includes(snapshot.state);
    const stage = $("#callModeStage");
    if (!stage) return;
    stage.classList.toggle("processing", processing);
    // A finished call (transcript ready or filed) must not block the next one.
    const busy = recording || snapshot.state === "transcribing";
    required("#callModeStarts").hidden = busy;
    required("#callModeConsentRow").hidden = busy;
    required("#callModeStop").hidden = !recording;
    required("#callModeTimer").textContent = recording
      ? elapsedTime(snapshot.started_at, now)
      : TIMER_WORDS[snapshot.state] || "Ready";
    required("#callModeState").textContent = recording
      ? "Recording live"
      : STATE_WORDS[snapshot.state] || "Ready to record";
    const labels = snapshot.speaker_labels || {};
    const speakers = required("#callModeSpeakers");
    speakers.hidden = !labels.mic;
    speakers.textContent = labels.mic
      ? `${labels.mic} on microphone · ${labels.system || "Other participant"} on system audio`
      : "";
    renderPostCall();
  }

  // ------------------------------------------------------------ review pack

  /**
   * The visible signal from post_call_jev.py's RIGHT DEAL / RIGHT SPEAKER /
   * RIGHT DETAILS checks (decision 008d682a): a flagged item shows its
   * plain-English reasons, and an item the checks never reached shows a neutral
   * note. Never hides or removes the item either way -- Joe and Dell still
   * approve or reject every candidate by hand.
   */
  function checksNote(item: ReportItem | DraftProposal): Child {
    const checks = item?.checks;
    if (!checks) return "";
    if (checks.unavailable) {
      return paragraph("Automatic checks did not run for this item.", {
        class: "post-call-checks post-call-checks-unavailable",
      });
    }
    if (checks.flagged) {
      const reasons: readonly unknown[] = Array.isArray(checks.reasons) ? checks.reasons : [];
      return element(
        "div",
        { class: "post-call-checks post-call-checks-flagged", role: "alert" },
        element("b", {}, "⚠ Flagged for review"),
        reasons.length ? element("ul", {}, ...reasons.map((reason) => element("li", {}, reportText(reason)))) : "",
      );
    }
    return "";
  }

  const cardHead = (title: string | Node, status: string) =>
    element(
      "div",
      { class: "post-call-card-head" },
      typeof title === "string" ? element("b", {}, title) : title,
      element("span", { class: `post-call-badge ${status}` }, status.replaceAll("_", " ")),
    );
  const cardActions = (...buttons: Node[]) => element("div", { class: "post-call-card-actions" }, ...buttons);
  const confirmations = (id: string | undefined, resolver: string, confirm: string, skip = "Skip") =>
    cardActions(
      button(confirm, "primary", { "data-post-call-confirm": id, "data-candidate-resolver": resolver }),
      button(skip, "secondary", { "data-post-call-skip": id, "data-candidate-resolver": resolver }),
    );
  const candidateCard = (item: ReportItem, ...children: Child[]) =>
    element("article", { class: "post-call-card", "data-post-call-item": item.candidate_id || "" }, ...children);

  function taskCard(item: ReportItem, owner: string) {
    const status = postCallItemStatus(item);
    const text = item.action || item.title || item.text || item.summary || "Action needs review";
    return candidateCard(
      item,
      "\n    ",
      cardHead(postCallDealName(item), status),
      "\n    ",
      paragraph(reportText(text)),
      item.due_on ? element("small", {}, `Due ${dateLabel(item.due_on) ?? ""}`) : "",
      "\n    ",
      checksNote(item),
      "\n    ",
      status === "pending" ? confirmations(item.candidate_id, "post_call", `Confirm ${owner} task`) : "",
      "\n  ",
    );
  }

  // The companion appends each change to the summary as raw lines
  // ("Phase moved to: due_diligence (started 2026-10-20)", "Next date:
  // 2026-11-03"; carr-system post_call.report_for_deal_room). The card shows
  // those changes formatted in their own sections, so drop the raw copies.
  const RAW_CHANGE_LINE = /^(Phase moved to|Move phase to|Next step set to|Replace next step with|Next date):/u;
  function cardSummary(text: string) {
    return String(text)
      .split("\n")
      .filter((line) => !RAW_CHANGE_LINE.test(line.trim()))
      .join("\n")
      .trim();
  }

  function dealUpdateCard(item: ReportItem) {
    const status = postCallItemStatus(item);
    const pending = status === "pending";
    const summary =
      cardSummary(item.update || item.summary || item.text || item.action || "") || "Deal update needs review";
    const resolver =
      ["assigned_action", "email_draft"].includes(item.candidate_kind || item.kind || "") ||
      item.candidate_table === "capture_post_call_candidate"
        ? "post_call"
        : "legacy";
    const step = item.next_step?.applied_automatically ? null : item.next_step;
    const phase = item.phase_move?.applied_automatically ? null : item.phase_move;
    const phaseSection = phase
      ? proposalSection("Proposed phase", phase, "phase", [
          paragraph(callChangeText({ kind: "phase_move", payload: phase }).replace("Phase moved to", "Move to")),
        ])
      : "";
    const stepSection = step
      ? proposalSection("Proposed next step", step, "next step", [
          paragraph(reportText(step.text)),
          element(
            "small",
            {},
            step.next_date
              ? `Next date: ${dateLabel(step.next_date) ?? ""}`
              : "No next date. Confirming clears the current date.",
          ),
        ])
      : "";
    return candidateCard(
      item,
      "\n    ",
      cardHead(postCallDealName(item), status),
      "\n    ",
      paragraph(reportText(summary)),
      "\n    ",
      checksNote(item),
      "\n    ",
      pending ? confirmations(item.candidate_id, resolver, "Confirm update") : "",
      "\n    ",
      phaseSection,
      "\n    ",
      stepSection,
      "\n  ",
    );
  }

  function proposalSection(title: string, item: ProposalItem, noun: string, body: Node[]) {
    const status = postCallItemStatus(item);
    const pending = status === "pending";
    return element(
      "section",
      { "aria-label": title },
      "\n      ",
      cardHead(title, status),
      "\n      ",
      ...body,
      "\n      ",
      item.review_reason && pending ? paragraph(reportText(item.review_reason), { class: "post-call-checks" }) : "",
      "\n      ",
      pending && item.candidate_id ? confirmations(item.candidate_id, "legacy", `Confirm ${noun}`, `Skip ${noun}`) : "",
      "\n    ",
    );
  }

  function questionCard(item: QuestionItem) {
    const record = typeof item === "string" ? undefined : item;
    const question = record ? record.question || record.text || record.summary || "Needs review" : item;
    const options: readonly QuestionOption[] = Array.isArray(record?.options) ? record.options : [];
    const edit = state.postCall.questionEdits.get(record?.id ?? "");
    const card = element(
      "article",
      { class: "post-call-card question" },
      paragraph(reportText(question)),
      options.length
        ? element(
            "div",
            { class: "post-call-options", "aria-label": "Possible answers" },
            ...options.map((option) =>
              element("span", {}, reportText(typeof option === "string" ? option : option.label || option.text)),
            ),
          )
        : "",
      "\n      ",
      edit?.error ? paragraph(edit.error, { class: "post-call-inline-error", role: "alert" }) : "",
      "\n      ",
    );
    if (record?.resolved === true) {
      card.append(element("p", {}, element("b", {}, "Resolved"), ` · ${record.resolution || ""}`));
    } else if (record?.id) {
      const field = element(
        "textarea",
        { rows: "3", "data-question-resolution": record.id, ...(edit?.busy ? { disabled: "" } : {}) },
        (edit?.text || "").replace(/^\r?\n/, ""),
      );
      const disabled = !edit?.text?.trim() || edit?.busy;
      const resolve = button(edit?.busy ? "Resolving…" : "Resolve", "primary", {
        "data-resolve-question": record.id,
        ...(disabled ? { disabled: "" } : {}),
      });
      card.append(
        "\n      ",
        element("div", { class: "field" }, element("label", {}, "Resolution ", field)),
        "\n      ",
        cardActions(resolve),
        "\n      ",
      );
    }
    return card;
  }

  function questionInput(event: Event) {
    const target = event.target;
    if (!isElement(target)) return;
    const field = target.closest<HTMLTextAreaElement>("[data-question-resolution]");
    if (!field) return;
    const id = field.dataset.questionResolution ?? "";
    state.postCall.questionEdits.set(id, { text: field.value });
    const resolve = field.closest("article")?.querySelector<HTMLButtonElement>("[data-resolve-question]");
    if (resolve) resolve.disabled = !field.value.trim();
  }
  if (!engineSaves) root.addEventListener("input", questionInput);

  function questionResolutionError(error: RecordError) {
    return error.status === 404
      ? "This question could not be found. Refresh the report."
      : error.status === 400
        ? "Enter a resolution before trying again."
        : error.status === 409
          ? String(causeMessage(error) || error.message)
          : error.message;
  }

  async function resolveQuestion(button: HTMLElement) {
    const id = button.dataset.resolveQuestion ?? "";
    const edit = state.postCall.questionEdits.get(id);
    if (!edit?.text?.trim() || edit.busy) return;
    const session = state.postCall.session,
      generation = state.callGeneration;
    const current = () => state.postCall.session === session && state.callGeneration === generation;
    edit.busy = true;
    edit.error = null;
    state.statusSequence = (state.statusSequence || 0) + 1;
    state.statusInFlight = null;
    renderPostCall();
    try {
      const result = await deps.postCallClient.resolveQuestion(session, id, edit.text.trim());
      if (!current()) return;
      // A call report is read field by field, each optional, as the companion sends it.
      const report = (isRecord(result.report) ? result.report : undefined) as PostCallEnvelope | undefined;
      if (!Array.isArray(report?.review_questions))
        throw new Error("The updated questions could not be read. Refresh the report to check the resolution.");
      state.statusSequence = (state.statusSequence || 0) + 1;
      state.statusInFlight = null;
      state.postCall.report = report;
      const status = isRecord(result.status) ? result.status.state : result.status;
      state.postCall.status =
        POST_CALL_STATUS_WORDS[String(status)] || (status ? String(status) : "") || state.postCall.status;
      state.postCall.questionEdits.delete(id);
    } catch (caught) {
      if (!current()) return;
      // Companion and Engine clients reject with Errors that may carry status flags.
      const error = caught as RecordError;
      if (
        error.status === 409 &&
        (causeMessage(error) === "already_resolved" ||
          causeMessage(error) === "Call Mode could not verify the post-call review state")
      ) {
        edit.error = "Already resolved";
        await refreshPostCall();
      } else {
        edit.error = questionResolutionError(error);
      }
    } finally {
      if (current()) {
        edit.busy = false;
        renderPostCall();
      }
    }
  }

  function draftApprovalLabel(
    id: string,
    {
      created,
      skipped,
      needsAttention,
      awaitingReceipt,
      busyError,
    }: {
      created: boolean;
      skipped: boolean;
      needsAttention: boolean;
      awaitingReceipt: boolean;
      busyError: string | undefined;
    },
  ) {
    if (created) return "Created in Outlook";
    if (skipped) return "Skipped";
    if (needsAttention) return "Check Outlook for this draft";
    if (awaitingReceipt) return "Preparing draft…";
    if (state.uncertainDrafts?.has(id)) return "Check draft outcome";
    return busyError ? "Retry Outlook draft" : "Approve and create Outlook draft";
  }

  function draftCard(draft: DraftProposal, native: unknown = false) {
    const status = draft.status || draft.candidate_status || "pending";
    const created = ["created", "already_created", "draft_created"].includes(status) || draft.idempotent === true;
    const skipped = status === "skipped";
    const needsAttention = status === "needs_attention";
    const awaitingReceipt = !draft.candidate_id && !created;
    const busyError = state.postCall.draftErrors.get(draft.draft_id);
    const recipient = draft.recipient_name || "Recipient needs review";
    const approval = draftApprovalLabel(draft.draft_id, {
      created,
      skipped,
      needsAttention,
      awaitingReceipt,
      busyError,
    });
    const create = button(approval, "primary create-draft", {
      "data-create-outlook-draft": draft.draft_id,
      "data-draft-candidate": draft.candidate_id || "",
      "data-draft-status": status,
      "data-content-hash": draft.content_hash || "",
      ...(created || skipped || awaitingReceipt || needsAttention ? { disabled: "" } : {}),
    });
    const skip =
      status === "pending" && draft.candidate_id
        ? [
            button(
              "Skip",
              "secondary",
              native
                ? { "data-dismiss-native-draft": draft.draft_id }
                : { "data-post-call-skip": draft.candidate_id, "data-candidate-resolver": "post_call" },
            ),
          ]
        : [];
    const identity = element(
      "div",
      {},
      element("b", {}, postCallDealName(draft)),
      element("small", {}, `${recipient}${draft.recipient_email ? ` · ${draft.recipient_email}` : ""}`),
    );
    return element(
      "article",
      { class: "post-call-card vendor-draft", "data-post-call-draft-card": draft.draft_id },
      "\n    ",
      cardHead(identity, status),
      "\n    ",
      element("h5", {}, reportText(draft.subject || "Deal update")),
      paragraph(reportText(draft.body || ""), { class: "draft-body" }),
      "\n    ",
      checksNote(draft),
      "\n    ",
      busyError
        ? paragraph(`${busyError} Check the report before retrying.`, {
            class: "post-call-inline-error",
            role: "alert",
          })
        : "",
      "\n    ",
      cardActions(create, ...skip),
      "\n    ",
      element("small", { class: "human-gate" }, "Creates a draft only. Joe or Dell reviews and sends it in Outlook."),
      "\n  ",
    );
  }

  function reportSection<T>(title: string, items: readonly T[], renderItem: (item: T) => Node, empty: string) {
    return element(
      "section",
      { class: "post-call-group" },
      element("h4", {}, title),
      items.length
        ? element("div", { class: "post-call-cards" }, ...items.map(renderItem))
        : paragraph(empty, { class: "post-call-empty" }),
    );
  }

  let outcomes: CallReviewView | null = null;
  let outcomesLoading: Promise<[typeof import("../call-review.tsx"), typeof import("./call-outcomes.ts")]> | null =
      null,
    engineReviewScope: string | undefined;
  let engineReportVisible = false;
  function retireOutcomes() {
    outcomes?.dispose();
    outcomes = null;
    engineReviewScope = undefined;
    engineReportVisible = false;
    const node = $("#postCallOutcomes");
    if (node) {
      node.replaceChildren();
      node.hidden = true;
    }
  }
  function reportCandidateIds(report: PostCallEnvelope = state.postCall.report || {}) {
    return (["deal_updates", "joe_tasks", "dell_tasks", "draft_proposals", "drafts"] as const).flatMap((field) => {
      const items: readonly (ReportItem | DraftProposal)[] = Array.isArray(report[field]) ? report[field] : [];
      return items.flatMap((item) =>
        [
          item.candidate_id,
          "next_step" in item ? item.next_step?.candidate_id : undefined,
          "phase_move" in item ? item.phase_move?.candidate_id : undefined,
        ].filter((id): id is string => Boolean(id)),
      );
    });
  }
  async function reviewCapturedCall(receipt: EngineCallReceipt) {
    const activityId = receipt?.activity_id;
    const about: readonly unknown[] = Array.isArray(receipt?.about) ? receipt.about : [];
    const dealIds = [
      ...new Set(
        about
          .map((link) => (isRecord(link) ? link.deal_id : undefined))
          .filter((id): id is string => typeof id === "string" && Boolean(id)),
      ),
    ];
    if (typeof activityId !== "string" || !activityId || !dealIds.length) {
      retireOutcomes();
      return;
    }
    const session = state.postCall.session;
    const generation = state.callGeneration;
    const source = receipt.source_session_id;
    const sourceId = typeof source === "string" && UUID.test(source) ? source : null;
    const review =
      receipt.local_session === session && sourceId
        ? await deps.postCallClient.getCaptureReview(sourceId).catch((caught: unknown) => {
            const error = isRecord(caught) ? caught : {};
            if (
              !disposed &&
              generation === state.callGeneration &&
              state.postCall.session === session &&
              error.name !== "AbortError" &&
              ![401, 403, 404].includes(Number(error.status))
            )
              console.warn("Could not read the call capture review", { name: error.name });
            return null;
          })
        : null;
    if (disposed || generation !== state.callGeneration || state.postCall.session !== session) return;
    const scopedReview = sourceId && isCaptureReview(review, activityId) ? { ...review, source: sourceId } : null;
    const scope = JSON.stringify([activityId, dealIds, scopedReview?.effects]);
    state.postCall.captureReview = scopedReview;
    if (engineReviewScope !== scope) retireOutcomes();
    engineReviewScope = scope;
    const { mountEngineCallReview } = await import("../call-review.tsx");
    if (disposed || generation !== state.callGeneration || engineReviewScope !== scope) return;
    const node = $("#postCallOutcomes"),
      client = deps.client();
    if (!node || !client) return;
    outcomes ||= mountEngineCallReview(node, {
      dealIds,
      activityId,
      client,
      dateLabel,
      phaseLabel: (value) => phaseLabel(PHASE_BY_SLUG[value] || value),
      ...(scopedReview
        ? {
            applied: scopedReview.effects.filter((effect) => effect.applied),
            undo: (effect: string) => deps.postCallClient.undoCaptureEffect(scopedReview.source, effect),
          }
        : {}),
      onVisibilityChange(visible) {
        engineReportVisible = visible;
        renderPostCall();
      },
    });
    await outcomes.refresh();
  }
  async function callOutcomes() {
    const node = $("#postCallOutcomes");
    if (!node || !deps.client()?.readCallOutcomes) return null;
    if (outcomes) return outcomes;
    const generation = state.callGeneration || 0,
      session = state.postCall.session;
    outcomesLoading ||= Promise.all([import("../call-review.tsx"), import("./call-outcomes.ts")]);
    const [{ mountCallReview }, { undoRefusal }] = await outcomesLoading;
    if (state.postCall.session !== session || (state.callGeneration || 0) !== generation) return null;
    outcomes ||= mountCallReview(node, {
      client: reviewClient,
      filter: reportCandidateIds,
      describe: callChangeText,
      undoRefusal,
      dateLabel,
      onChange: () => refreshPostCall({ quiet: true }),
    });
    return outcomes;
  }

  // The companion writes report.automatic only after the call's plainly
  // stated changes have been applied (or refused) through the record layer.
  // Until then nothing is claimed as applied.
  const APPLY_WAIT_MS = 3 * 60 * 1000;
  const automaticSettled = (report: PostCallEnvelope | null | undefined) =>
    !report || Boolean(report.automatic?.finished_at);
  function reviewReadyLabel(post: PostCallState) {
    const automatic = post.report?.automatic;
    if (!automaticSettled(post.report)) {
      return post.applyTimedOut
        ? "Call processed, but the plainly stated changes have not been confirmed as applied yet. Press Refresh to check again."
        : "Call processed. Applying the changes stated plainly…";
    }
    const applied = Number(automatic?.applied) || 0;
    const held = Number(automatic?.kept_for_review) || 0;
    const appliedText = applied
      ? `${applied} change${applied === 1 ? "" : "s"} applied and listed with Undo`
      : "Nothing was applied automatically";
    return `Call processed. ${appliedText}${held ? `; ${held} held change${held === 1 ? " waits" : "s wait"} for Joe or Dell below` : ""}.`;
  }

  function nativeDrafts() {
    const review = state.postCall.captureReview;
    if (!engineReportVisible || !review) return [];
    const effects = new Map(review.effects.map((effect) => [effect.effect_key, effect]));
    const drafts = state.postCall.report?.draft_proposals;
    return (Array.isArray(drafts) ? drafts : []).filter((draft) => {
      const effect = effects.get(draft.draft_id);
      return effect !== undefined && effect.deal_id === draft.deal_id && effect.content_hash === draft.content_hash;
    });
  }

  function renderEnginePostCall(post: PostCallState, reviewInEngine: boolean) {
    const summary = (!reviewInEngine || engineReportVisible) && post.report?.report?.summary;
    const finished = reviewInEngine
      ? post.engineFilingFinished
      : ["filed", "review_ready", "awaiting_context", "failed"].includes(post.status);
    required("#postCallStatus").textContent =
      post.error || (summary ? "" : finished ? "No call summary is available." : "Preparing the call summary…");
    const drafts = nativeDrafts();
    paint(
      required("#postCallReport"),
      summary ? paragraph(reportText(summary), { class: "post-call-summary" }) : "",
      "\n        ",
      drafts.length ? reportSection("Outlook drafts", drafts, (item) => draftCard(item, true), "") : "",
    );
  }

  function renderPostCallProgress(post: PostCallState) {
    const labels: Record<string, string> = {
      context_loading: "Preparing the weekly deal context…",
      context_ready: "Deal context ready. Recording continues locally.",
      awaiting_context: "Preparing the weekly deal context…",
      waiting_for_transcript: "Recording stopped. Transcribing on this Mac…",
      distilling: "Pulling out the weekly updates and next actions…",
      review_ready: reviewReadyLabel(post),
      filed: "Post-call report filed. Outlook drafts still require a person to send them.",
      failed: "The post-call report needs attention.",
    };
    const retry =
      post.errorAction === "report"
        ? (["Retry report", "data-refresh-post-call"] as const)
        : (["Retry deal context", "data-retry-call-context"] as const);
    const status = required("#postCallStatus");
    paint(
      status,
      element("span", { class: "post-call-spinner", "aria-hidden": "true" }),
      element("b", {}, labels[post.status] || "Post-call workflow ready."),
      ...(post.error
        ? [element("small", { role: "alert" }, post.error), button(retry[0], "secondary", { [retry[1]]: "" })]
        : []),
    );
    status.classList.toggle("failed", Boolean(post.error) || post.status === "failed");
  }

  function reportItems<T>(value: readonly T[] | undefined): readonly T[] {
    return Array.isArray(value) ? value : [];
  }

  function renderPostCallReport(post: PostCallState) {
    const envelope = post.report || {};
    const core = envelope.report || {};
    const joe = reportItems(envelope.joe_tasks);
    const dell = reportItems(envelope.dell_tasks);
    const updates = [
      ...(Array.isArray(envelope.deal_updates) ? envelope.deal_updates : reportItems(envelope.deals)),
    ].sort((a, b) =>
      compareInstants(
        a.occurred_at || a.at || a.created_at || a.recorded_at,
        b.occurred_at || b.at || b.created_at || b.recorded_at,
      ),
    );
    const questions = [
      ...reportItems(envelope.review_questions),
      ...reportItems(core.open_questions),
      ...reportItems(envelope.questions),
    ];
    const drafts = Array.isArray(envelope.draft_proposals) ? envelope.draft_proposals : reportItems(envelope.drafts);
    const hasReport =
      post.status === "review_ready" ||
      post.status === "filed" ||
      joe.length ||
      dell.length ||
      updates.length ||
      questions.length ||
      drafts.length;
    const reportNode = required("#postCallReport");
    const focused = [...reportNode.querySelectorAll<HTMLTextAreaElement>("[data-question-resolution]")].find(
      (node) => node === root.activeElement,
    );
    const focusedId = focused?.dataset.questionResolution;
    const selection = focused
      ? ([focused.selectionStart, focused.selectionEnd, focused.selectionDirection] as const)
      : null;
    paint(
      reportNode,
      ...(hasReport
        ? [
            core.summary ? paragraph(reportText(core.summary), { class: "post-call-summary" }) : "",
            "\n    ",
            reportSection("Deal by deal", updates, dealUpdateCard, "No deal updates were identified."),
            "\n    ",
            reportSection("Joe this week", joe, (item) => taskCard(item, "Joe"), "No Joe tasks were identified."),
            "\n    ",
            reportSection("Dell this week", dell, (item) => taskCard(item, "Dell"), "No Dell tasks were identified."),
            "\n    ",
            reportSection("Questions to resolve", questions, questionCard, "No unresolved questions."),
            "\n    ",
            reportSection(
              "What clients and vendors need to know · email drafts",
              drafts,
              draftCard,
              "No client or vendor emails are needed from this call.",
            ),
          ]
        : []),
    );
    if (focusedId) {
      const field = [...reportNode.querySelectorAll<HTMLTextAreaElement>("[data-question-resolution]")].find(
        (node) => node.dataset.questionResolution === focusedId,
      );
      if (field && !field.disabled) {
        field.focus();
        if (selection) field.setSelectionRange(selection[0], selection[1], selection[2] ?? undefined);
      }
    }
  }

  function renderPostCall() {
    if (state.eligibility !== "available") {
      const hiddenPanel = $("#postCallPanel");
      if (hiddenPanel) hiddenPanel.hidden = true;
      return;
    }
    const panel = $("#postCallPanel");
    if (!panel) return;
    const post = state.postCall;
    panel.hidden = !post.session && post.status === "idle";
    if (panel.hidden) return;
    const reviewInEngine = engineSignIn();
    if (engineSaves || reviewInEngine) {
      renderEnginePostCall(post, reviewInEngine);
      return;
    }
    renderPostCallProgress(post);
    renderPostCallReport(post);
  }

  // --------------------------------------------------------- context index

  async function publishWeeklyCallContext(session: string | null | undefined, selectedDeal?: string) {
    if (engineSaves && !selectedDeal) return false;
    if (!session) throw new Error("The recorder did not return a recording session.");
    const generation = state.callGeneration || 0;
    if (state.postCall.session && state.postCall.session !== session) return false;
    if (state.contextInFlight?.session === session && state.contextInFlight.generation === generation)
      return state.contextInFlight.promise;
    const slot: ContextSlot = { session, generation };
    const current = () =>
      state.postCall.session === session &&
      (state.callGeneration || 0) === generation &&
      state.contextInFlight === slot;
    state.contextInFlight = slot;
    const run = (async () => {
      state.postCall = {
        ...state.postCall,
        status: "context_loading",
        session,
        weekly: !selectedDeal,
        error: null,
        contextReady: false,
        contextAttempted: true,
      };
      renderPostCall();
      const deals = await readCallContextIndex(
        deps.client(),
        selectedDeal ? [{ id: selectedDeal }] : deps.agendaDeals(),
      );
      if (!current()) return false;
      const scope: ReturnType<CallModeDeps["scope"]> = selectedDeal ? { workspace_kind: "all" } : deps.scope();
      await deps.postCallClient.publishCallContext(
        {
          session,
          workspace_kind: scope.workspace_kind,
          ...(scope.account_client_id ? { account_client_id: scope.account_client_id } : {}),
          generated_at: new Date(now()).toISOString(),
          deals,
        },
        engineSignIn(),
      );
      if (!current()) return false;
      state.postCall = { ...state.postCall, status: "context_ready", contextReady: true, error: null };
      renderPostCall();
      return true;
    })();
    slot.promise = run;
    try {
      return await run;
    } finally {
      if (state.contextInFlight === slot) state.contextInFlight = null;
    }
  }

  async function publishOrRecord(session: string | null | undefined, selectedDeal?: string) {
    const generation = state.callGeneration || 0;
    try {
      return await publishWeeklyCallContext(session, selectedDeal);
    } catch (error) {
      if (state.postCall.session !== session || (state.callGeneration || 0) !== generation) return false;
      // Stop polling so the reason stays on screen: the next poll would read
      // awaiting_context again and quietly replace it. Retry resumes.
      stopPolling();
      state.postCall = {
        ...state.postCall,
        status: "failed",
        session: session ?? null,
        weekly: !selectedDeal,
        // Companion and Engine clients reject with Errors that may carry status flags.
        error: (error as RecordError).message,
        errorAction: "context",
      };
      renderPostCall();
      return false;
    }
  }

  // ----------------------------------------------------------- report poll

  function stopPolling() {
    state.pollTimer?.dispose();
    state.pollTimer = null;
  }

  async function refreshPostCall({ quiet = false } = {}) {
    const session = state.postCall.session;
    if (!session) return;
    if (state.statusInFlight?.session === session) return;
    const sequence = (state.statusSequence || 0) + 1;
    state.statusSequence = sequence;
    const current = () => state.postCall.session === session && state.statusSequence === sequence;
    const read = { session, sequence };
    state.statusInFlight = read;
    const reviewInEngine = engineSignIn();
    if (reviewInEngine && engineReportVisible) {
      engineReportVisible = false;
      renderPostCall();
    }
    try {
      const payload = reviewInEngine
        ? await deps.postCallClient.getNativeStatus(session, () => !disposed && engineSignIn() && current())
        : await deps.postCallClient.getStatus(session);
      if (!current()) return;
      const { status, reason, report } = callReportStatus(payload);
      if (reviewInEngine) {
        const receipt = applyEnginePostCallStatus(session, payload, { status, report, reason });
        if (receipt) await reviewCapturedCall(receipt);
        return;
      }
      applyLocalPostCallStatus(session, sequence, { status, report, reason });
      // The stall this closes: a weekly recording whose companion never got
      // the context index. Supply it now, once per session unless a partner
      // presses Retry; the companion processes the transcript it already has.
      if (!engineSaves && status === "awaiting_context" && state.postCall.weekly && !state.postCall.contextAttempted) {
        await publishOrRecord(session);
      }
    } catch (error) {
      if (!current()) return;
      // Companion and Engine clients reject with Errors that may carry status flags.
      showPostCallReadFailure(error as RecordError, reviewInEngine, quiet);
    } finally {
      if (state.statusInFlight === read) state.statusInFlight = null;
    }
  }

  function showPostCallReadFailure(error: RecordError, reviewInEngine: boolean, quiet: boolean) {
    stopPolling();
    if (reviewInEngine) retireOutcomes();
    state.postCall = {
      ...state.postCall,
      status: state.postCall.report ? state.postCall.status : "failed",
      error: error.message,
      errorAction: "report",
    };
    renderPostCall();
    if (!quiet) toast(error.message);
  }

  type ReportStatus = ReturnType<typeof callReportStatus>;

  function applyEnginePostCallStatus(
    session: string,
    payload: Record<string, unknown>,
    { status, report, reason }: ReportStatus,
  ) {
    const receipt = report?.engine_call;
    const engineFilingFinished =
      Boolean(receipt?.outcome || payload.outcome) || ["failed", "needs_attention", "held_review"].includes(status);
    state.postCall = {
      ...state.postCall,
      status,
      report,
      engineFilingFinished,
      error: reason ? `Local processing stopped: ${reason}` : null,
    };
    if (engineFilingFinished) stopPolling();
    else if (!state.pollTimer) startPolling(session, { immediate: false });
    const reviewable = receipt?.outcome === "stored" || receipt?.outcome === "existing";
    if (!reviewable) retireOutcomes();
    renderPostCall();
    return reviewable ? receipt : null;
  }

  function refreshCandidateOutcomes(session: string, sequence: number, status: string, applying: boolean) {
    if (!["review_ready", "filed"].includes(status) || applying) return;
    const review = !engineSaves && reportCandidateIds().length ? callOutcomes().then((view) => view?.refresh()) : null;
    review?.catch(() => {
      if (state.postCall.session !== session || state.statusSequence !== sequence) return;
      const node = $("#postCallOutcomes");
      if (node) {
        node.hidden = false;
        node.textContent = "Call review unavailable. Refresh the report to try again.";
      }
      outcomesLoading = null;
    });
  }

  function applyLocalPostCallStatus(session: string, sequence: number, { status, report, reason }: ReportStatus) {
    // review_ready arrives before the companion has filed and applied the
    // call; keep reading until report.automatic says the apply finished.
    const readyAt = status === "review_ready" ? (state.postCall.readyAt ?? now()) : null;
    const applying = !engineSaves && status === "review_ready" && !automaticSettled(report);
    const applyTimedOut = applying && now() - Number(readyAt) >= APPLY_WAIT_MS;
    state.postCall = {
      ...state.postCall,
      status,
      report,
      readyAt,
      applyTimedOut,
      error: reason ? `Local processing stopped: ${reason}` : null,
    };
    if (
      ["filed", "failed"].includes(status) ||
      (status === "review_ready" && (!applying || applyTimedOut)) ||
      (engineSaves && status === "awaiting_context")
    )
      stopPolling();
    else if (!state.pollTimer) startPolling(session, { immediate: false });
    refreshCandidateOutcomes(session, sequence, status, applying);
    renderPostCall();
  }

  function callReportStatus(payload: Record<string, unknown>) {
    // An object status carries a state and reason; a null one throws on read, as the companion never sends it.
    const fields = payload.status as Record<string, unknown>;
    const rawStatus =
      (typeof payload.status === "object" ? fields.state : payload.status) || payload.state || "waiting_for_transcript";
    const words: Record<string, string> = { ready_review: "review_ready", blocked: "failed" };
    const status = String(words[String(rawStatus)] || rawStatus);
    const reason = typeof payload.status === "object" && rawStatus === "blocked" ? fields.reason : null;
    // A call report is read field by field, each optional, as the companion sends it.
    const report = (payload.report || null) as PostCallEnvelope | null;
    return { status, reason, report };
  }

  function startPolling(session: string, { weekly = false, immediate = true } = {}) {
    stopPolling();
    const newCall = state.postCall.session !== session;
    if (newCall) {
      retireOutcomes();
      state.callGeneration = (state.callGeneration || 0) + 1;
    }
    state.postCall = {
      ...state.postCall,
      session,
      weekly: weekly || state.postCall.weekly,
      ...(newCall ? { readyAt: null, applyTimedOut: false } : {}),
    };
    // The companion writes this report after filing the activity, with no engine notice for the local write.
    const pollTimer = mountVisibilityPoll({
      document: root,
      window: root.defaultView ?? undefined,
      now,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
      poll: () => refreshPostCall({ quiet: true }),
    });
    state.pollTimer = pollTimer;
    if (immediate) void pollTimer.refresh();
  }

  // ------------------------------------------------------ per-item approval

  async function resolveCandidate(candidateId: string | undefined, accept: boolean, button: HTMLButtonElement) {
    if (!candidateId) return;
    button.disabled = true;
    try {
      const client = deps.client();
      if (button.dataset.candidateResolver === "post_call") {
        await candidateCommands.send(`post-call:${candidateId}`, { candidate_id: candidateId, accept }, (request) =>
          reviewClientOf(client).resolvePostCallCandidate(request),
        );
      } else {
        await candidateCommands.send(`candidate:${candidateId}`, { proposal_id: candidateId, accept }, (request) =>
          reviewClientOf(client).resolveConfirm(request),
        );
      }
      await deps.postCallClient.syncStatus(state.postCall.session);
      toast(accept ? "Post-call item confirmed." : "Post-call item skipped.");
      await refreshPostCall();
      if (accept && deps.onConfirmed) await deps.onConfirmed();
    } catch (caught) {
      // Companion and Engine clients reject with Errors that may carry status flags.
      const error = caught as RecordError;
      toast(
        error.pendingRequest
          ? "Outcome unknown. Repeat the same decision to check its original request."
          : error.message,
      );
    } finally {
      button.disabled = false;
    }
  }

  function readDraftOutcome(payload: Record<string, unknown>, draftId: string | undefined) {
    const { report } = callReportStatus(payload);
    const drafts = report?.draft_proposals || report?.drafts;
    if (!Array.isArray(drafts)) throw new Error("Draft outcome unknown. Refresh the report before retrying.");
    const draft = drafts.find((item) => item.draft_id === draftId);
    if (!draft) throw new Error("Draft outcome unknown. Keep this report open and check again.");
    return ["created", "already_created", "draft_created"].includes(String(draft.status));
  }

  function markOutlookDraftCreated(draftId: string | undefined, created: Record<string, unknown>) {
    const report = state.postCall.report;
    for (const draft of report?.draft_proposals || report?.drafts || []) {
      if (draft.draft_id === draftId) {
        draft.status = created.idempotent ? "already_created" : String(created.status || "created");
        draft.idempotent = Boolean(created.idempotent);
      }
    }
  }

  function recordDraftFailure(
    draftId: string,
    session: string | null,
    contentHash: string | undefined,
    error: RecordError,
  ) {
    if (error.outcomeUnknown) {
      state.uncertainDrafts ||= new Map();
      state.uncertainDrafts.set(draftId, { session, hash: contentHash });
    }
    state.postCall.draftErrors.set(draftId, error.message);
  }

  function matchesNativeDraft(draftId: string | undefined, contentHash: string | undefined) {
    return nativeDrafts().some((draft) => draft.draft_id === draftId && draft.content_hash === contentHash);
  }

  function needsDraftCandidateApproval(native: boolean, uncertain: unknown, status: string | undefined) {
    return (
      !native && !uncertain && !["confirmed", "created", "already_created", "draft_created"].includes(String(status))
    );
  }

  function verifyDraftContent(button: HTMLElement, uncertain: { hash: string | undefined }) {
    if (button.dataset.contentHash !== uncertain.hash) {
      throw new Error("Draft changed. Check the original draft outcome before approving new content.");
    }
  }

  function approveDraftCandidate(candidateId: string | undefined) {
    if (!candidateId) throw new Error("This email draft still needs a matched metadata candidate.");
    return candidateCommands.send(`post-call:${candidateId}`, { candidate_id: candidateId, accept: true }, (request) =>
      reviewClientOf(deps.client()).resolvePostCallCandidate(request),
    );
  }

  async function createDraft(button: HTMLButtonElement) {
    // The click delegate routes only buttons drawn with a draft id and content hash.
    const draftId = button.dataset.createOutlookDraft as string;
    const candidateId = button.dataset.draftCandidate;
    const session = state.postCall.session,
      // The click delegate routes only draft buttons, which always carry a content hash.
      contentHash = button.dataset.contentHash as string;
    const status = button.dataset.draftStatus;
    const native = engineSignIn();
    const source = state.postCall.captureReview?.source;
    if (native && !matchesNativeDraft(draftId, contentHash)) return;
    button.disabled = true;
    const uncertain = state.uncertainDrafts?.get(draftId);
    state.postCall.draftErrors.delete(draftId);
    try {
      if (uncertain) {
        if (uncertain.session !== session)
          throw new Error("Check the original call report before retrying this draft.");
        const payload = native
          ? await deps.postCallClient.getNativeStatus(uncertain.session)
          : await deps.postCallClient.getStatus(uncertain.session);
        if (readDraftOutcome(payload, draftId)) {
          state.uncertainDrafts?.delete(draftId);
          await refreshPostCall();
          return;
        }
        verifyDraftContent(button, uncertain);
      }
      // Pressing this button IS the partner's approval of this one draft: the
      // candidate is confirmed first, then the companion creates an Outlook
      // draft. Nothing is ever sent.
      if (needsDraftCandidateApproval(native, uncertain, status)) await approveDraftCandidate(candidateId);
      if (state.postCall.session !== session) return;
      let created: Record<string, unknown>;
      if (native) {
        created = await deps.postCallClient.approveAndCreateDraft(
          source,
          session,
          draftId,
          contentHash,
          () => !disposed && engineSignIn() && state.postCall.session === session,
        );
      } else {
        await deps.postCallClient.syncStatus(session);
        if (state.postCall.session !== session) return;
        created = await deps.postCallClient.createOutlookDraft(session, draftId, contentHash);
      }
      if (state.postCall.session !== session) return;
      state.uncertainDrafts?.delete(draftId);
      await refreshPostCall();
      markOutlookDraftCreated(draftId, created);
      renderPostCall();
      toast("Outlook draft created. Nothing was sent.");
    } catch (error) {
      if (state.postCall.session !== session) return;
      // Companion and Engine clients reject with Errors that may carry status flags.
      recordDraftFailure(draftId, session, contentHash, error as RecordError);
      renderPostCall();
    } finally {
      button.disabled = false;
    }
  }

  // ------------------------------------------------------- recorder control

  function pollStoppedRecorder(session: string, weekly: boolean, changed: boolean) {
    if (
      changed ||
      ["idle", "context_ready", "context_loading"].includes(state.postCall.status) ||
      (state.postCall.status === "failed" && state.postCall.errorAction === "context")
    ) {
      state.postCall = {
        ...state.postCall,
        status: "waiting_for_transcript",
        session,
        weekly,
        error: null,
        contextAttempted: state.postCall.contextReady,
      };
      renderPostCall();
      startPolling(session, { weekly });
    }
  }

  async function refresh({
    snapshot: suppliedSnapshot = null,
  }: {
    quiet?: boolean;
    snapshot?: CallModeSnapshot | null;
  } = {}) {
    try {
      const next = suppliedSnapshot || (await api("state"));
      if (disposed) return;
      state.callMode = next;
      const notice = $("#callModePermission");
      if (notice) notice.hidden = true;
      const snapshot = state.callMode;
      const session = snapshot.session || state.postCall.session;
      const changed = state.postCall.session !== session;
      const weekly = snapshot.mode === "weekly_deal_call" || (!changed && state.postCall.weekly);
      if (changed) {
        stopPolling();
        retireOutcomes();
        state.callGeneration = (state.callGeneration || 0) + 1;
        state.postCall = { ...idlePostCall(), session, weekly };
      }
      render();
      if (!session || !(weekly || state.postCall.contextReady || engineSignIn())) return;
      if (callModeActive(snapshot)) {
        if (!engineSaves && changed && weekly) await publishOrRecord(session);
      } else {
        pollStoppedRecorder(session, weekly, changed);
      }
    } catch (error) {
      state.eligibility = "unavailable";
      render();
      // Companion and Engine clients reject with Errors that may carry status flags.
      showFailure(error as RecordError);
    }
  }

  function startTicker() {
    if (disposed || state.tickTimer) return;
    state.tickTimer = mountLocalTicker({
      document: root,
      window: root.defaultView ?? undefined,
      setInterval: timers.setInterval,
      clearInterval: timers.clearInterval,
      intervalMs: 250,
      tick: () => {
        if (callModeActive()) render();
      },
    });
  }

  async function matchLocalCallSession(session: string, local: string) {
    try {
      const payload = await deps.postCallClient.getStatus(local);
      const ids = new Set(reportCandidateIds(callReportStatus(payload).report || {}));
      const answer = await reviewClientOf(deps.client()).readCallOutcomes();
      if (answer == null) throw new TypeError("Call outcomes were not returned.");
      const calls = isRecord(answer) && Array.isArray(answer.calls) ? answer.calls : undefined;
      const matching: unknown = calls?.find((call) => isRecord(call) && call.session_id === session);
      if (isRecord(matching)) {
        const items: readonly unknown[] = [
          ...(Array.isArray(matching.applied) ? matching.applied : []),
          ...(Array.isArray(matching.open_cards) ? matching.open_cards : []),
        ];
        if (items.some((item) => isRecord(item) && ids.has(String(item.candidate_id)))) return local;
      }
    } catch {
      toast("Could not match this call to a local report. Refresh before continuing.");
    }
    return session;
  }

  async function open({
    session = null,
    signal,
  }: {
    session?: string | null | undefined;
    signal?: AbortSignal | undefined;
  } = {}) {
    if (disposed || signal?.aborted) return false;
    const dialog = $<HTMLDialogElement>("#callModeDialog");
    mountManualLog(dialog);
    if (dialog && typeof dialog.showModal === "function" && !dialog.open) dialog.showModal();
    if (!(await checkEligibility())) return false;
    if (signal?.aborted) {
      close();
      return false;
    }
    startTicker();
    const openingGeneration = state.callGeneration || 0;
    const local = state.callMode.session;
    if (
      !engineSaves &&
      !engineSignIn() &&
      session &&
      /^[0-9a-f]{8}-[0-9a-f-]{27}$/iu.test(session) &&
      local &&
      session !== local
    ) {
      session = await matchLocalCallSession(session, local);
      if (signal?.aborted || (state.callGeneration || 0) !== openingGeneration) return false;
    }
    if (session && session === state.postCall.session) {
      await refreshPostCall();
      return true;
    }
    if (session) {
      stopPolling();
      retireOutcomes();
      state.callGeneration = (state.callGeneration || 0) + 1;
      state.postCall = { ...idlePostCall(), session, status: "waiting_for_transcript" };
      const generation = state.callGeneration;
      signal?.addEventListener(
        "abort",
        () => {
          if (state.postCall.session !== session || state.callGeneration !== generation) return;
          state.statusSequence = (state.statusSequence || 0) + 1;
          stopPolling();
          state.postCall = idlePostCall();
          retireOutcomes();
          required("#postCallReport").replaceChildren();
          required("#postCallStatus").replaceChildren();
          renderPostCall();
          close();
        },
        { once: true },
      );
      renderPostCall();
      await refreshPostCall();
      return !signal?.aborted;
    }
    await refresh({ quiet: true, snapshot: state.callMode });
    return true;
  }

  function close() {
    const dialog = $<HTMLDialogElement>("#callModeDialog");
    if (dialog?.open) dialog.close();
  }

  async function openWeeklyCallAgenda() {
    const ok = await publishOrRecord(state.callMode.session || null);
    if (!ok) toast(`Recording started, but the weekly deal context needs attention: ${state.postCall.error}`);
    try {
      if (deps.startAgenda) {
        if ((await deps.startAgenda()) === false) throw new Error("Agenda unavailable");
        toast("Weekly deal call is recording. The agenda is open.");
      } else toast("Weekly deal call is recording.");
    } catch (error) {
      console.error("Could not start the weekly agenda", error);
      toast("Weekly deal call is recording. The agenda could not open.");
    }
  }

  async function start(mode: string | undefined) {
    if (!mode || !CALL_MODES.includes(mode) || (engineSaves && mode === "weekly_deal_call")) return false;
    const consent = $<HTMLInputElement>("#callModeConsent");
    if (!consent?.checked) {
      toast("Confirm everyone agreed to recording and a recap before starting.");
      consent?.focus?.();
      return false;
    }
    if (state.eligibility === "unavailable") return false;
    if (state.callMode.state === "state_unknown") state.recorderUncertain = true;
    if (state.eligibility !== "available" && !(await checkEligibility())) return false;
    const button = root.querySelector<HTMLButtonElement>(`[data-call-mode-start="${mode}"]`);
    if (button) button.disabled = true;
    try {
      if (await reconcileRecorder()) return false;
      state.callMode = await api("start", { mode, consent_confirmed: true, consent: "all_participants" });
      stopPolling();
      state.postCall = idlePostCall();
      render();
      startTicker();
      if (mode === "weekly_deal_call") {
        await openWeeklyCallAgenda();
      } else {
        const selectedDeal = new URLSearchParams(root.defaultView?.location?.search).get("deal");
        if (engineSignIn() && selectedDeal && UUID.test(selectedDeal))
          await publishOrRecord(state.callMode.session, selectedDeal);
        toast("Call is recording.");
      }
      return true;
    } catch (caught) {
      // Companion and Engine clients reject with Errors that may carry status flags.
      const error = caught as RecordError;
      if (error.outcomeUnknown) state.recorderUncertain = true;
      render();
      showFailure(error);
      return false;
    } finally {
      if (button) button.disabled = false;
      // A recording needs a fresh confirmation every time.
      if (consent) consent.checked = false;
    }
  }

  async function stop() {
    if (state.eligibility !== "available") return;
    const button = $<HTMLButtonElement>("#callModeStop");
    if (button) button.disabled = true;
    try {
      if (await reconcileRecorder()) return;
      await refresh({ snapshot: await api("stop", {}) });
      toast("Recording stopped. Processing the call.");
    } catch (caught) {
      // Companion and Engine clients reject with Errors that may carry status flags.
      const error = caught as RecordError;
      if (error.outcomeUnknown) state.recorderUncertain = true;
      render();
      showFailure(error);
    } finally {
      if (button) button.disabled = false;
    }
  }

  /**
   * One delegated click handler for everything the dialog draws. Returns true
   * when it handled the click. Only an element carrying one of these data
   * attributes (and so only a partner pressing it) can reach a write.
   */
  async function dismissNativeDraft(skip: HTMLButtonElement) {
    const review = state.postCall.captureReview;
    const draft = nativeDrafts().find((item) => item.draft_id === skip.dataset.dismissNativeDraft);
    if (!draft || !review) return;
    skip.disabled = true;
    try {
      await deps.postCallClient.dismissDraft(review.source, draft.draft_id, draft.content_hash);
      await refreshPostCall();
    } catch (error) {
      // Companion and Engine clients reject with Errors that may carry status flags.
      toast((error as RecordError).message);
    } finally {
      skip.disabled = false;
    }
  }

  type Hit = (selector: string) => HTMLButtonElement | null;

  function legacyReviewAction(hit: Hit) {
    const confirm = hit("[data-post-call-confirm]");
    if (confirm) return resolveCandidate(confirm.dataset.postCallConfirm, true, confirm);
    const skip = hit("[data-post-call-skip]");
    if (skip) return resolveCandidate(skip.dataset.postCallSkip, false, skip);
    const draft = hit("[data-create-outlook-draft]");
    if (draft) return createDraft(draft);
    const question = hit("[data-resolve-question]");
    if (question) return resolveQuestion(question);
    const retry = hit("[data-retry-call-context]");
    return retry ? resumeWeeklyCallContext(retry) : null;
  }

  async function resumeWeeklyCallContext(retry: HTMLButtonElement) {
    retry.disabled = true;
    try {
      const session = state.postCall.session || state.callMode.session;
      if ((await publishOrRecord(session)) && !callModeActive() && session) startPolling(session, { weekly: true });
    } finally {
      retry.disabled = false;
    }
  }

  async function handleClick(target: EventTarget | null) {
    const hit: Hit = (selector) => (isElement(target) ? target.closest<HTMLButtonElement>(selector) : null);
    const recheck = hit("#callModeRetry");
    if (recheck) {
      const hadFocus = root.activeElement === recheck;
      if (
        (await checkEligibility()) &&
        hadFocus &&
        (root.activeElement === recheck || root.activeElement === root.body)
      )
        $("#callModeButton")?.focus();
      return true;
    }
    if (hit("[data-refresh-post-call]")) {
      await refreshPostCall();
      return true;
    }
    if (engineSignIn()) {
      const draft = hit("[data-create-outlook-draft]");
      if (draft) {
        await createDraft(draft);
        return true;
      }
      const skip = hit("[data-dismiss-native-draft]");
      if (skip) {
        await dismissNativeDraft(skip);
        return true;
      }
    } else if (!engineSaves) {
      const review = legacyReviewAction(hit);
      if (review) {
        await review;
        return true;
      }
    }
    const startButton = hit("[data-call-mode-start]");
    if (startButton) {
      await start(startButton.dataset.callModeStart);
      return true;
    }
    if (hit("#callModeClose")) {
      close();
      return true;
    }
    return false;
  }

  return {
    state,
    open,
    close,
    start,
    stop,
    refresh,
    refreshPostCall,
    render,
    handleClick,
    checkEligibility,
    startPolling,
    stopPolling,
    publishWeeklyCallContext,
    dispose() {
      disposed = true;
      manualLog?.remove();
      unsettledLogs.clear();
      state.eligibility = "unknown";
      state.postCall = idlePostCall();
      render();
      state.callGeneration = (state.callGeneration || 0) + 1;
      retireOutcomes();
      root.removeEventListener("input", questionInput);
      stopPolling();
      if (state.tickTimer) state.tickTimer.dispose();
      state.tickTimer = null;
    },
  };
}

export type CallModeController = ReturnType<typeof createCallMode>;

function reviewClientOf(client: CallModeClient | null | undefined): CallModeClient {
  if (!client) throw new TypeError("The Deal Room client is not available.");
  return client;
}
