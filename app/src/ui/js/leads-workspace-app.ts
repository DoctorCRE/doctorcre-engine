import { bindCardQuickMenu, dismissCardQuickMenu } from "../card-quick-menu.ts";
import { mountEngineDirectorySelection } from "../directory-selection.ts";
import { openDoc } from "../doc-companion.ts";
import { type Child, dom } from "../dom.ts";
import { createReopenLastRecord } from "../keyboard-shortcuts.ts";
import { leadAttention, mountLeadGuidance } from "../lead-guidance.tsx";
import { mountLeadInquiries } from "../lead-inquiries.ts";
import { parseOpportunityTiming, renderTiming } from "../lead-opportunity-timing.ts";
import { parseReachability } from "../lead-reachability.ts";
import { mountLeadResearch } from "../lead-research.tsx";
import { mountLiveRefresh as subscribeLive } from "../live-channel.ts";
import { emailActivity, isEmailActivity, recentDay } from "../plain-activity.ts";
import { icon } from "../primitives/index.ts";
import { openQuickAddDealForm, quickAddParty } from "../quick-add.ts";
import { linkedRecordNodes } from "../record-links.ts";
import { filedSendOutcome } from "../send-outcome.ts";
import { mountPartyStep, repeatMark } from "../step-repeat.ts";
import { mountAutoRefresh, mountLiveRefresh, updatedLabel } from "./auto-refresh.ts";
import { dealsSaveToEngine, resolveDealroomBoot } from "./boot-mode.ts";
import { BUSINESS_TIME_ZONE, businessDay } from "./business-date.ts";
import { shortDay, toDay } from "./calendar-model.ts";
import { onDialogClosed } from "./dialog-lifecycle.ts";
import { observeDocRead, pageDocContext, publishDocRead, selectDocRecord, setDocFilters } from "./doc-context.ts";
import { stepOriginLabel } from "./email-source-line.ts";
import { callOpenerQuestion, projectCallList, renderCallList, renderCallOpener } from "./leads-call-list.ts";
import {
  createLeadBoardClient,
  hasLeadVersion,
  type QuietProposal,
  validateLeadDetail as validateDetail,
  validateLeadWorkspace as validateWorkspace,
} from "./leads-client.ts";
import {
  automaticMove,
  BOARD_STAGES,
  eligibleLead,
  FILTER_STAGES,
  LANE_STAGES,
  type LeadCorrespondenceEntry,
  type LeadRecord,
  type LeadStageMove,
  leadMarket,
  leadReachability,
  leadTitle,
  marketCounts,
  marketKey,
  normalizedStage,
  ownerOrder,
  quietFollowUp,
  quietLeadIndex,
  specialtyKey,
  stageLabel,
  stageReview,
  undoReview,
  visibleLeads,
} from "./leads-model.ts";
import { mountTerritoryCoverage, mountTerritoryMap, renderLeadLocation } from "./leads-territory-map.ts";
import { clearPrivateTextDrafts, privateSession, privateTextDraft, sessionFetch } from "./private-session.ts";
import { engagementStorage, engagementWriterFor } from "./prospect-engagement.ts";
import { createPageBudget } from "./read-budget.ts";
import { TOUCH_LAYOUT } from "./touch-layout.ts";
import { formatCalendarDate, partnerName, phoneLabel, withoutRecordCodes } from "./visual-system.ts";

type HistoryKind = "correspondence" | "stage_history";
type LinkedStepRead = { focused_step?: unknown } | null;
type HistoryPage = { total?: number; has_more?: boolean; next_cursor?: unknown };
type CorrespondenceEntry = LeadCorrespondenceEntry & {
  id: string;
  occurred_at: string;
  summary?: string | null;
  detail?: string | null;
  send_outcome?: unknown;
};
type StageHistoryEntry = {
  event_id: string;
  occurred_at: string;
  prior_stage?: string | null;
  stage?: string | null;
  reason?: string | null;
};
type StageMoveFacts = LeadStageMove & {
  reason?: string | null;
  evidence_date?: string | null;
  occurred_at?: string | null;
  idempotency_key?: string | null;
};
type LeadResearch = Parameters<typeof mountLeadResearch>[1];
type ResearchAttention = NonNullable<NonNullable<Parameters<typeof mountLeadResearch>[4]>["attention"]>;
type FocusedStep = {
  id?: string;
  party_id?: string;
  what?: string;
  status?: string;
  repeat_cadence?: unknown;
  set_by?: string | null;
  set_at?: string | null;
  set_from?: string | null;
};
type NoteEntry = { id?: string; summary?: unknown; occurred_at?: string; author_name?: string };
type LeadView = "board" | "list" | "calls";
const leadView = (value: string | null | undefined): LeadView =>
  value === "list" || value === "calls" ? value : "board";

/** A board row as validateLeadWorkspace accepts it. */
type Lead = LeadRecord & {
  last_stage_move?: StageMoveFacts | null | undefined;
  revision?: string | null;
  base_version?: number;
  prospect_client_version?: number;
  new_from_email?: boolean | null;
  new_inquiry?: unknown;
  inquiry?: unknown;
  next_action_date?: unknown;
  possible_clients?: { client_id: string; name: string }[];
  opportunity_timing?: ReturnType<typeof parseOpportunityTiming>;
};
/** A lead's detail as validateLeadDetail accepts it. */
type LeadDetail = Lead & {
  phone?: string | null;
  email?: string | null;
  notes?: string | null;
  plans?: string | null;
  est_lease_event?: string | null;
  owner_label?: string | null;
  correspondence: CorrespondenceEntry[];
  stage_history: StageHistoryEntry[];
  correspondence_page?: HistoryPage | undefined;
  stage_history_page?: HistoryPage | undefined;
  note_entries?: unknown;
  research?: LeadResearch;
  source_email?: { summary?: string | null; detail?: string | null; occurred_at?: string } | null;
  focused_step?: FocusedStep | null;
  doc_results?: unknown;
  record_links?: unknown;
};
type LeadBoard = {
  generated_at: string;
  last_search_at?: unknown;
  left_out?: number;
  leads: Lead[];
  suggested_targets?: unknown;
};
type Filters = {
  quiet: boolean;
  reachability: string;
  search: string;
  owner: string;
  stage: string;
  market: string;
  specialty: string;
};
type TextFilterKey = Exclude<keyof Filters, "quiet">;
type FocusIdentity = {
  container?: string;
  attr?: string;
  value?: string | null;
  client?: string | undefined;
  id?: string;
};
type ReviewDraft = {
  id: string;
  target: string;
  undoEventId: string | null;
  actor: string | null;
  question: string | null | undefined;
  answer: string;
};
type StageReview = {
  evidence: CorrespondenceEntry[];
  question: string | null | undefined;
  reason: string | null | undefined;
};
type StageReviewRequest = {
  reason?: string | null | undefined;
  evidence_ids?: unknown[];
  undo_event_id?: string;
  human_quote?: string;
};
type PendingIntent =
  | { kind: "link"; lead: Lead; clientId: string | undefined }
  | { kind: "claim"; lead: Lead }
  | { kind: "stage"; lead: Lead; stage: string; review: StageReviewRequest };
type Pending = PendingIntent & { key: string; actor: string | null; attempted?: boolean };
type EngagementIntent = { kind: "engagement"; lead: Lead; reason: string };
type DetailIntent = {
  historyTails: Partial<Record<HistoryKind, unknown>>;
  actor: string | null;
  id: string;
  scroll: number;
  expanded: (string | undefined)[];
};
type HistoryRequest = {
  kind: HistoryKind;
  epoch: number;
  actor: string | null;
  detail: LeadDetail;
  done?: Promise<void>;
};
type QuietState = { rows?: Map<string, QuietProposal>; error?: string };
type LeadWorkspaceState = {
  board: LeadBoard | null;
  readFailed: boolean;
  actor: string | null;
  epoch: number;
  detailEpoch: number;
  reviewEpoch: number;
  quietEpoch: number;
  quiet: QuietState | null;
  openedRequestedLead: boolean;
  view: LeadView;
  filters: Filters;
  historyRequest: HistoryRequest | null;
  historyError: { kind: HistoryKind } | null;
  selectedId: string | null;
  detail: LeadDetail | null;
  detailId: string | null;
  resumeDetail: DetailIntent | null;
  resumeReview: ReviewDraft | null;
  commandFeedback: string | null;
  connectionFeedback: string | null;
  proposal: {
    lead: LeadDetail;
    target: string;
    review: StageReview;
    actor: string | null;
    undoEventId: string | null;
  } | null;
  reviewTarget: ReviewDraft | null;
  pending: Pending | null;
  writing: boolean;
  identityReady: boolean;
  trigger: FocusIdentity | null;
  drag: string | null;
  map: Awaited<ReturnType<typeof mountTerritoryMap>> | null;
};
type DetailRead = {
  open?: boolean;
  intent?: DetailIntent | null;
  resolvedDetail?: LeadDetail | null;
  focusStage?: boolean;
  linkedEmail?: string | null;
  viewMode?: string;
  allowMissing?: boolean;
  updateUrl?: boolean;
  trigger?: Element | null;
  savedTrigger?: FocusIdentity | null;
};
type LeadError = { code?: unknown; status?: unknown; name?: unknown };
type LeadBoardClient = ReturnType<typeof createLeadBoardClient>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const leadError = (error: unknown): LeadError => (isRecord(error) ? error : {});
const canFocus = (node: Element | null | undefined): node is HTMLElement =>
  isRecord(node) && "focus" in node && typeof node.focus === "function";
const historyKeys = { correspondence: "id", stage_history: "event_id" } as const;
// historyKeys is keyed by exactly the history kinds.
const historyKinds = Object.keys(historyKeys) as HistoryKind[];
const historyTail = (detail: LeadDetail | null | undefined, kind: HistoryKind): unknown => {
  const entries: readonly Record<string, unknown>[] | undefined = detail?.[kind];
  return entries?.at(-1)?.[historyKeys[kind]];
};

// The workspace and detail reads are validated here; their rows follow the lead contract.
const validateLeadWorkspace = (value: unknown): LeadBoard & Record<string, unknown> => {
  const board = validateWorkspace(value, parseOpportunityTiming);
  // validateWorkspace checked every lead row this page reads.
  return Object.assign(board, { leads: board.leads as Lead[] });
};
const validateLeadDetail = (value: unknown, id: string) =>
  // validateDetail checked the lead detail fields this page reads.
  validateDetail(value, id, parseOpportunityTiming) as LeadDetail;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const yearIfNeeded = (date: Date) =>
  businessDay(date).slice(0, 4) !== businessDay().slice(0, 4) ? "numeric" : undefined;
const shortDate = (value: unknown, calendarDate = false) => {
  const day =
    (calendarDate && toDay(value)) ||
    (Number.isFinite(Date.parse(String(value))) && businessDay(new Date(String(value))));
  return day ? shortDay(day, businessDay()) : "Date pending";
};
const stamp = (value: unknown) =>
  Number.isFinite(Date.parse(String(value)))
    ? new Date(String(value)).toLocaleString("en-US", {
        timeZone: BUSINESS_TIME_ZONE,
        month: "short",
        day: "numeric",
        year: yearIfNeeded(new Date(String(value))),
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      })
    : "—";
const summary = (value: unknown) =>
  String(value || "")
    .split(/\n\s*\n/)[0]
    ?.slice(0, 230);
const ownerName = (owner: unknown) => (owner ? partnerName(owner) : "Unclaimed");
type El = ReturnType<typeof dom>["el"];
const claimButton = (el: El, lead: Lead) =>
  !lead.owner && normalizedStage(lead) !== "archived"
    ? el("button", { class: "v2-btn v2-btn--secondary", type: "button", "data-claim": lead.id }, "Claim")
    : "";
// Opportunity and qualified leads hand off to the Prospects lane's Add deal, the same conversion it runs.
const turnIntoDealLink = (el: El, lead: Lead) =>
  ["opportunity", "qualified"].includes(String(normalizedStage(lead))) && UUID.test(lead.party_id ?? "")
    ? el(
        "a",
        {
          class: "v2-btn v2-btn--secondary",
          href: `/deals?${new URLSearchParams({ prospect: String(lead.party_id), convert: "1" })}`,
        },
        "Convert to deal",
      )
    : "";
const readOnlyMessage = "Can't edit right now. Refresh to try again.";
const LANE_LIMIT = 5;
const skeletonCard = (el: El) =>
  el(
    "div",
    { class: "v2-card lead-skeleton", "aria-hidden": "true" },
    el("span", { class: "skeleton-line" }),
    el("span", { class: "skeleton-line" }),
  );
const options = (el: El, rows: readonly (readonly [string, string])[], selected: string, all: string) => [
  el("option", { value: "" }, all),
  rows.map(([key, text]) => el("option", { value: key, ...(key === selected ? { selected: "" } : null) }, text)),
];
const emptyFilters = (): Filters => ({
  quiet: false,
  reachability: "",
  search: "",
  owner: "",
  stage: "",
  market: "",
  specialty: "",
});
const leadFilters = ({ quiet: _quiet, ...filters }: Filters) => filters;

export const sharedNotesOn = (doc = document) =>
  dealsSaveToEngine(doc) && doc.documentElement.hasAttribute("data-home-today-from-engine");

export const sharedNoteForm = (doc = document) => {
  const { el } = dom(doc);
  return el(
    "form",
    { class: "activity-note" },
    el(
      "label",
      null,
      el("span", { "data-activity-label": "" }, "Note"),
      " ",
      el("textarea", { name: "text", rows: "2", maxlength: "10000", required: "" }),
    ),
    " ",
    el("button", { class: "btn", type: "submit" }, "Add note"),
    el("p", { role: "status" }),
  );
};

function noteText(form: HTMLFormElement): HTMLTextAreaElement {
  const field = form.querySelector<HTMLTextAreaElement>('textarea[name="text"]');
  if (!field) throw new Error("Missing shared note text");
  return field;
}
function noteStatus(form: HTMLFormElement): HTMLElement {
  const status = form.querySelector<HTMLElement>('[role="status"]');
  if (!status) throw new Error("Missing shared note status");
  return status;
}

type NoteTarget = { kind: string; id: unknown };
type NoteAttempt = { summary: string; kind: string; addressed: boolean; key: string; partner?: string };

export function createSharedNote(
  target: NoteTarget,
  actor: string | null,
  onSaved: () => void,
  { callPartyId }: { callPartyId?: string | undefined } = {},
) {
  let value = "",
    typedAt: number | null = null,
    confirmedPrefix: string | null = null,
    attempt: NoteAttempt | null = null,
    saving = false,
    message = "";
  const forms = new Map<HTMLFormElement, HTMLButtonElement>();
  const other = actor === "joe" ? "Dell" : actor === "dell" ? "Joe" : null;
  async function addressedPartner(): Promise<string> {
    const response = await sessionFetch("/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6&cover=other", {
      signal: AbortSignal.timeout(10_000),
    });
    const body: unknown = await response.json();
    const cover = isRecord(body) && isRecord(body.cover) ? body.cover : undefined;
    const userId = cover?.user_id;
    if (!response.ok || typeof userId !== "string" || !UUID.test(userId))
      throw Error(`Couldn’t find ${other}. Try again.`);
    return userId;
  }

  async function saveActivity(kind: string, summary: string, addressed: boolean) {
    const session = await privateSession()?.verify({ fresh: true });
    if (!session || session.actor.slug !== actor) throw Error(`Sign in again to save this ${kind}.`);
    if (attempt?.summary !== summary || attempt.kind !== kind || attempt.addressed !== addressed)
      attempt = { summary, kind, addressed, key: crypto.randomUUID() };
    if (addressed && !attempt.partner) attempt.partner = await addressedPartner();
    const filing =
      kind === "call"
        ? { about: [{ party_id: callPartyId }] }
        : {
            target,
            ...(attempt.partner && { addressed_partner_id: attempt.partner }),
          };
    const response = await sessionFetch("/api/engine/activities", {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({ kind, summary, idempotency_key: attempt.key, ...filing }),
    });
    const receipt: unknown = await response.json();
    const saved = isRecord(receipt) ? receipt : {};
    return (
      response.ok &&
      UUID.test(String(saved.activity_id ?? "")) &&
      (!addressed || UUID.test(String(saved.partner_ask_id ?? "")))
    );
  }

  function paint() {
    for (const [mounted, picker] of forms) {
      if (!mounted.isConnected) {
        forms.delete(mounted);
        continue;
      }
      picker.hidden = true;
      const text = noteText(mounted);
      text.value = value;
      text.disabled = saving;
      const button = mounted.querySelector<HTMLButtonElement>('button[type="submit"]');
      if (button) button.disabled = saving;
      const label = mounted.querySelector("[data-activity-label]");
      if (label) {
        const call = mounted.dataset.activityKind === "call";
        label.textContent = call ? "Call summary" : "Note";
        // A labelled note form always carries its submit button.
        (button as HTMLButtonElement).textContent = call ? "Log a call" : "Add note";
      }
      noteStatus(mounted).textContent = message;
    }
  }

  function open(form: HTMLFormElement, kind: string) {
    if (saving || kind === (form.dataset.activityKind ?? "note")) return;
    form.dataset.activityKind = kind;
    typedAt = null;
    confirmedPrefix = null;
    message = "";
    paint();
  }

  function mount(form: HTMLFormElement | null | undefined) {
    if (!form || form.dataset.sharedNote) return;
    form.dataset.sharedNote = "true";
    const field = noteText(form);
    const status = noteStatus(form);
    const mention = form.ownerDocument.createElement("button");
    mention.type = "button";
    mention.className = "btn";
    mention.hidden = true;
    mention.textContent = `Ask ${other}`;
    status.before(mention);
    forms.set(form, mention);

    paint();
    field.addEventListener("beforeinput", () => {
      if (confirmedPrefix && (field.selectionStart ?? 0) < confirmedPrefix.length) {
        confirmedPrefix = null;
        message = "";
        status.textContent = "";
      }
    });
    field.addEventListener("input", (event) => {
      value = field.value;
      if (form.dataset.activityKind === "call") return;
      if (confirmedPrefix && (!value.startsWith(confirmedPrefix) || /^\w/.test(value.slice(confirmedPrefix.length)))) {
        confirmedPrefix = null;
        message = "";
        status.textContent = "";
      }
      for (const [mounted, picker] of forms) {
        if (mounted !== form) {
          picker.hidden = true;
          noteText(mounted).value = value;
          noteStatus(mounted).textContent = message;
        }
      }
      const end = field.selectionStart ?? 0;
      const inputType = "inputType" in event ? event.inputType : undefined;
      const data = "data" in event ? event.data : undefined;
      if (inputType === "insertText" && data === "@" && (end === 1 || /\s/.test(String(value[end - 2]))))
        typedAt = end - 1;
      else if (
        typedAt !== null &&
        (inputType !== "insertText" ||
          !other ||
          !`@${other.toLowerCase()}`.startsWith(value.slice(typedAt, end).toLowerCase()))
      )
        typedAt = null;
      mention.hidden =
        !other ||
        typedAt === null ||
        value.slice(typedAt, end).toLowerCase() !== `@${other.toLowerCase()}` ||
        /^\w/.test(value.slice(end));
    });
    mention.addEventListener("click", () => {
      if (mention.hidden) return;
      const end = (typedAt ?? 0) + (other ?? "").length + 1;
      confirmedPrefix = value.slice(0, end);
      typedAt = null;
      mention.hidden = true;
      message = `${other} will get this ask.`;
      status.textContent = message;
      field.focus();
      field.setSelectionRange(end, end);
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const summary = value.trim();
      if (!summary || saving) return;
      const kind = form.dataset.activityKind === "call" ? "call" : "note";
      const activityName = kind === "call" ? "Call" : "Note";
      const addressed = kind === "note" && confirmedPrefix !== null;
      saving = true;
      typedAt = null;
      message = `Saving ${kind}…`;
      paint();
      try {
        if (!(await saveActivity(kind, summary, addressed)))
          throw Error(`${activityName} couldn’t be confirmed. Retry to check the save.`);
        value = "";
        confirmedPrefix = null;
        attempt = null;
        delete form.dataset.activityKind;
        message = addressed ? `Note saved. ${other} has the ask.` : `${activityName} saved.`;
        onSaved();
      } catch (error) {
        message =
          error instanceof Error ? error.message : `${activityName} couldn’t be confirmed. Retry to check the save.`;
      } finally {
        saving = false;
        paint();
        if (field.isConnected && form.ownerDocument.activeElement === form.ownerDocument.body) field.focus();
      }
    });
  }
  function preserve(root: ParentNode | null | undefined) {
    const form = root?.querySelector<HTMLFormElement>("form.activity-note[data-shared-note]");
    if (!form || !forms.has(form)) return null;
    const focused = form.ownerDocument.activeElement;
    const active = form.contains(focused) ? focused : null;
    return (slot: Element) => {
      slot.replaceWith(form);
      if (canFocus(active)) active.focus({ preventScroll: true });
    };
  }
  return { mount, open, preserve, unmount: () => forms.clear() };
}

export type SharedNote = ReturnType<typeof createSharedNote>;

export function mountLeadsWorkspace(
  doc = document,
  client: LeadBoardClient = createLeadBoardClient(),
  {
    mapFactory = mountTerritoryMap,
    locationFactory = renderLeadLocation,
  }: { mapFactory?: typeof mountTerritoryMap; locationFactory?: typeof renderLeadLocation } = {},
) {
  const { el, fragment } = dom(doc);
  const win = doc.defaultView || globalThis.window;
  const $ = (id: string) => doc.getElementById(id);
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
  const buttonNode = (id: string) => nodeAs(id, win.HTMLButtonElement);
  const fieldNode = (id: string) => nodeAs(id, win.HTMLInputElement);
  const selectNode = (id: string) => nodeAs(id, win.HTMLSelectElement);
  // The primitives draw icons in the global document; a page mounted in another window (a unit test) goes without them.
  // The pane band and actions stay put; only the body scrolls.
  const paneBody = () => {
    const body = node("leadDetail").querySelector<HTMLElement>(".v2-pane-body");
    if (!body) throw new Error("Missing lead pane body");
    return body;
  };
  const glyph = (name: Parameters<typeof icon>[0]) => (globalThis.document ? doc.importNode(icon(name), true) : "");
  const parseLeadRoute = (search: string) => {
    const query = new URLSearchParams(search || "");
    const nativeRef = query.get("lead") ?? query.get("id");
    if (nativeRef) return { id: nativeRef, mode: query.get("record-view") === "page" ? "page" : "native" };
    const besideRaw = query.get("beside") || "";
    if (besideRaw.startsWith("lead:") && besideRaw.length > 5) return { id: besideRaw.slice(5), mode: "beside" };
    return null;
  };
  const params = new URL(win.location.href).searchParams;
  const groupLabels = new Map([
    ["hot-leads", "Hot Leads"],
    ["engaged", "Engaged"],
    ["etl-sent", "ETL Sent"],
  ]);
  const routeGroup = () => {
    const key = new URLSearchParams(win.location.search).get("group");
    return key !== null && groupLabels.has(key) ? key : null;
  };
  let group = routeGroup();
  const initialRoute = parseLeadRoute(win.location.search);
  const leadRef = initialRoute?.id ?? null,
    activity = params.get("activity"),
    step = params.get("step");
  const stepId = step && UUID.test(step) ? step.toLowerCase() : null;
  const activityId = !stepId && activity && UUID.test(activity) ? activity.toLowerCase() : null;
  let linkedLeadId: string | null = null;
  const phoneLeads = win.matchMedia?.(TOUCH_LAYOUT) ?? null;
  let detailMode: string | null = null;
  let switchingDialog = false;
  let closingSilently = false;
  let closingFromPopstate = false;
  let reopenLastRecord: ReturnType<
    typeof createReopenLastRecord<{ id: string; trigger: FocusIdentity | null }>
  > | null = null;
  node("detailTitle").tabIndex = -1;
  const setLeadUrl = (id: string | null, mode: string | null, { replace = false } = {}) => {
    const next = new URL(win.location.href);
    for (const key of ["lead", "id", "beside", "record-view"]) next.searchParams.delete(key);
    if (id && mode === "beside") next.searchParams.set("beside", `lead:${id}`);
    else if (id && mode === "page") {
      next.searchParams.set("lead", id);
      next.searchParams.set("record-view", "page");
    }
    const href = `${next.pathname}${next.search}`;
    if (href !== `${win.location.pathname}${win.location.search}`) {
      win.history[replace ? "replaceState" : "pushState"](win.history.state, "", href);
    }
  };
  const closeDetailSilently = () => {
    if (!dialogNode("leadDetail").open) return;
    closingSilently = true;
    dialogNode("leadDetail").close();
    closingSilently = false;
  };
  const settleBoard = () => {
    const root = doc.documentElement;
    if (root.dataset.motion === "reduced" || win.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const style = win.getComputedStyle(root);
    doc.querySelector(".lead-main")?.animate?.([{ opacity: 0.72 }, { opacity: 1 }], {
      duration: parseFloat(style.getPropertyValue("--duration-panel")),
      easing: style.getPropertyValue("--ease-move").trim(),
    });
  };
  const openDetailDialog = (mode: string | null) => {
    const dialog = dialogNode("leadDetail");
    const wasClosed = !dialog.open;
    detailMode = mode;
    dialog.dataset.view = String(mode);
    doc.body.dataset.leadView = String(mode);
    // A computer docks the lead beside the board; a phone raises it as a sheet; a page fills the sheet.
    const wantModal = mode !== "page" && Boolean(phoneLeads?.matches);
    dialog.classList.toggle("v2-sheet", wantModal);
    dialog.classList.toggle("v2-pane", !wantModal);
    if (dialog.open && dialog.matches(":modal") !== wantModal) {
      switchingDialog = true;
      dialog.close();
      switchingDialog = false;
    }
    if (!dialog.open) {
      if (wantModal) dialog.showModal();
      else {
        // show() would pull focus into the docked pane; the lead's own reader moves focus only when asked.
        const keep = doc.activeElement;
        dialog.show();
        if (wasClosed && mode !== "page") settleBoard();
        if (keep instanceof win.HTMLElement && keep !== doc.body) keep.focus({ preventScroll: true });
        else if (dialog.contains(doc.activeElement) && canFocus(doc.activeElement)) doc.activeElement.blur();
      }
    }
  };
  const onPhoneChange = () => {
    if (dialogNode("leadDetail").open && detailMode !== "page") openDetailDialog(detailMode);
    render();
  };
  phoneLeads?.addEventListener("change", onPhoneChange);
  const board = node("leadBoard");
  const selectionOn =
    resolveDealroomBoot(win.location).mode === "live" && doc.documentElement.hasAttribute("data-directory-selection");
  const selectionHost = doc.createElement("section");
  const selectionPanel = doc.createElement("div");
  if (selectionOn) {
    selectionHost.append(selectionPanel);
    selectionHost.hidden = true;
    board.before(selectionHost);
  }
  let selection: ReturnType<typeof mountEngineDirectorySelection> | null = null;
  function clearSelection() {
    selection?.dispose();
    selection = null;
    selectionHost.hidden = true;
  }
  const quietFilter = buttonNode("quietFilter");
  quietFilter.hidden = typeof client.getQuietFollowUps !== "function";
  const engagement = engagementWriterFor(client, engagementStorage(win));
  let researchView: ReturnType<typeof mountLeadResearch> | null = null,
    researchSubject: string | null = null,
    researchKind = "",
    researchAttention: ResearchAttention = "";
  function clearResearch() {
    researchView?.dispose();
    researchView = null;
    researchSubject = null;
    researchKind = "";
    researchAttention = "";
  }
  let guidance: ReturnType<typeof mountLeadGuidance> | null = null;
  function clearGuidance() {
    guidance?.dispose();
    guidance = null;
    clearResearch();
  }
  const engagementChecks = new Set<string>();
  const expandedStages = new Set<string>();
  let renderedQuiet: QuietState | null | undefined;
  let drawerEmailAttempted = false;
  const emailAcknowledgements = new Map<string, symbol | "cleared">();
  const state: LeadWorkspaceState = {
    board: null,
    readFailed: false,
    actor: null,
    epoch: 0,
    detailEpoch: 0,
    reviewEpoch: 0,
    quietEpoch: 0,
    quiet: null,
    openedRequestedLead: false,
    view: leadView(params.get("view")),
    filters: emptyFilters(),
    historyRequest: null,
    historyError: null,
    selectedId: null,
    detail: null,
    detailId: null,
    resumeDetail: null,
    resumeReview: null,
    commandFeedback: null,
    connectionFeedback: null,
    proposal: null,
    reviewTarget: null,
    pending: null,
    writing: false,
    identityReady: false,
    trigger: null,
    drag: null,
    map: null,
  };
  const live = resolveDealroomBoot(win.location).mode === "live";
  if (doc === globalThis.document)
    quickAddParty.forms = {
      activeRecord() {
        if (!dialogNode("leadDetail").open || !state.detailId) return null;
        const partyId = state.detail?.party_id;
        const actor = state.actor;
        const canSave =
          live && UUID.test(partyId ?? "") && state.identityReady && (actor === "joe" || actor === "dell");
        return {
          kind: "lead",
          id: partyId ?? state.detailId,
          label: String(node("detailTitle").textContent),
          ...(canSave
            ? { actor }
            : {
                disabledReason: live
                  ? "Wait for the lead to load before adding to it."
                  : "Lead saves are unavailable on this page.",
              }),
        };
      },
      refresh() {
        void readDetail(String(state.detailId), { open: false });
      },
    };
  const leadById = (id: string | null | undefined) =>
    state.board?.leads.find((lead) => lead.id === id && eligibleLead(lead));
  let callDraft: { id: string; question: string; href: string } | null = null;
  $("leadView")?.after(node("showInquiries"));
  const inquiries = mountLeadInquiries({
    trigger: buttonNode("showInquiries"),
    leadDialog: dialogNode("leadDetail"),
    request: sessionFetch,
    leadId: (partyId) => state.board?.leads.find((lead) => lead.party_id === partyId && eligibleLead(lead))?.id,
    openLead: (id, trigger) => {
      void readDetail(id, { trigger, viewMode: "beside", updateUrl: true });
    },
    refreshLeads: () => {
      void refresh();
    },
  });
  const canEditLead = (lead: Lead | null | undefined): lead is Lead =>
    hasLeadVersion(lead) && hasLeadVersion(leadById(lead.id));
  const reviewComplete = (lead: Lead, target: string, undoEventId: string | null | undefined) =>
    (undoEventId ? lead.stage : normalizedStage(lead)) === target;
  const reviewAnswer = (actor: string | null, id: string, target: string, undoEventId: string | null | undefined) =>
    privateTextDraft(win, actor, "lead-review", id, target, undoEventId);
  function clearReviewAnswer(pending: Pending) {
    if (pending.kind === "stage")
      reviewAnswer(pending.actor, pending.lead.id, pending.stage, pending.review.undo_event_id ?? null).write("");
  }
  function captureReviewDraft() {
    const draft = state.reviewTarget,
      input = node("stageQuestions").querySelector("textarea");
    if (draft && input) draft.answer = input.value;
    return draft;
  }
  const followUp = (lead: Lead) => (state.quiet?.rows ? quietFollowUp(state.quiet.rows, lead) : undefined);
  function paintDetailFollowUp() {
    const lead = leadById(state.detailId);
    const row = lead && followUp(lead);
    const target = node("detailFollowUp");
    target.hidden = !row;
    if (!row) {
      target.textContent = "";
      return;
    }
    const { last_contact_on: lastContact = row.basis === "last_contact" ? row.anchor_on : null } = row;
    const basis = lastContact
      ? `Last contact ${shortDate(lastContact, true)}.`
      : `No contact recorded. Added ${shortDate(row.anchor_on, true)}.`;
    target.textContent = `${basis} Follow-up due ${shortDate(row.due_on, true)}.`;
  }
  const outreachKeys = new Map<string, string>();
  let outreach: { id: string; pending: boolean } | null = null;
  const outreachMessage = (id: string | undefined) => {
    const current = outreach;
    return current && current.id === id
      ? current.pending
        ? "Opening Ask Doc…"
        : "Couldn’t open Ask Doc. Try again."
      : "";
  };

  function reachOutButton(lead: Lead): Child {
    if (doc.documentElement.dataset.partnerSignIn !== "engine" || !UUID.test(lead.id)) return "";
    // Reach out stays neutral: no lead carries a ready draft yet, and orange is kept for a ready decision.
    return [
      el(
        "button",
        {
          class: "v2-btn v2-btn--secondary",
          type: "button",
          "data-reach-out": lead.id,
          "aria-disabled": Boolean(outreach?.pending),
        },
        "Reach out",
      ),
      el("span", { class: "outreach-status", role: "status" }, outreachMessage(lead.id)),
    ];
  }

  function paintOutreach() {
    for (const button of doc.querySelectorAll<HTMLElement>("[data-reach-out]")) {
      button.setAttribute("aria-disabled", String(Boolean(outreach?.pending)));
      const status = button.nextElementSibling;
      if (!status) throw new Error("Missing outreach status");
      status.textContent = outreachMessage(button.dataset.reachOut);
    }
  }

  function outreachConversation(result: unknown, party: string) {
    const record = isRecord(result) && isRecord(result.record) ? result.record : undefined;
    const ref = isRecord(record?.ref) ? record.ref : undefined;
    const conversation = isRecord(result) ? result.conversation_id : undefined;
    if (
      !isRecord(result) ||
      result.skill !== "lead_outreach" ||
      ref?.kind !== "lead" ||
      ref.id !== party ||
      typeof conversation !== "string" ||
      !UUID.test(conversation)
    )
      throw new Error("Outreach response does not match this lead");
    return conversation;
  }

  async function openOutreach(id: string | undefined) {
    if (!state.identityReady || outreach?.pending || !id || state.detail?.id !== id) return;
    // A migrated lead's board address can differ from the party Doc reads.
    const party = state.detail.party_id ?? id;
    if (!UUID.test(party)) return;
    const actor = state.actor;
    const session = privateSession();
    if (!session) return;
    const attempt = { id, pending: true };
    outreach = attempt;
    paintOutreach();
    const idempotency_key = outreachKeys.get(party) ?? win.crypto.randomUUID();
    outreachKeys.set(party, idempotency_key);
    const signal = AbortSignal.timeout(12_000);
    try {
      const verified = await session.verify({ fresh: true, waitForBudget: true });
      if (verified.actor.slug !== actor || outreach !== attempt) throw new Error("Lead session changed");
      const response = await session.fetch(
        `/api/engine/doc/skill-sessions/lead/${party}/lead_outreach`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ idempotency_key }),
          signal,
        },
        { waitForBudget: true },
      );
      if (!response.ok) throw new Error("Lead outreach unavailable");
      const conversation = outreachConversation(await response.json(), party);
      const current = await session.verify({ fresh: true, waitForBudget: true });
      if (outreach !== attempt || current.actor.slug !== actor || state.actor !== actor || !state.identityReady)
        throw new Error("Lead session changed");
      const query = new URLSearchParams({ chat: conversation });
      if (new URLSearchParams(win.location.search).get("mode") === "live") query.set("mode", "live");
      outreach = null;
      paintOutreach();
      if (state.detail?.id === id && (state.detail.party_id ?? id) === party)
        openDoc(`/doc-chats?${query}`, { label: leadTitle(state.detail) });
    } catch {
      if (outreach === attempt) {
        attempt.pending = false;
        paintOutreach();
      }
    }
  }

  const canSelectLead = (lead: Lead) =>
    eligibleLead(lead) &&
    !lead.owner &&
    BOARD_STAGES.some(([stage]) => stage === normalizedStage(lead)) &&
    typeof lead.revision === "string" &&
    Boolean(lead.revision) &&
    UUID.test(lead.id);
  function selectionControl(lead: Lead) {
    return selectionOn && state.identityReady && canSelectLead(lead)
      ? el(
          "label",
          { class: "directory-select" },
          el("input", {
            type: "checkbox",
            id: `select-${lead.id}`,
            "data-select-lead": lead.id,
            "aria-label": `Select ${leadTitle(lead)}`,
          }),
        )
      : "";
  }
  type AttentionBadge = { label: string; tone: string };
  // The v2 tag's markup, built on this page's document so a mounted test document works too.
  const badge = (label: string, status: string | null | undefined, id: string | null | undefined) =>
    el(
      "span",
      { class: "v2-tag lead-badge", "data-status": status ?? null, id: id ?? null },
      status ? el("span", { class: "v2-status-glyph", "aria-hidden": "true" }) : "",
      label,
    );
  // A state, not an action: an outlined tag that never reads as the filled Claim button.
  const unclaimedTag = (id?: string) =>
    el("span", { class: "v2-tag lead-unclaimed", id: id ?? null, title: "Unclaimed" }, "Unclaimed");
  const leadStatus = (status: AttentionBadge | null | undefined, id: string) =>
    status ? badge(status.label, status.tone, id) : "";
  const leadSource = (lead: Lead): Child[] => {
    const offer = inquiries.card(lead);
    if (offer) return [offer];
    const specialty = lead.specialty || lead.vertical,
      place = leadMarket(lead);
    return [
      specialty && el("span", { class: "lead-specialty" }, specialty),
      specialty && place ? " " : "",
      place && el("span", { class: "lead-place" }, place),
    ].filter(Boolean);
  };
  function ownerMark(lead: Lead, id = `lead-owner-${lead.id}`) {
    if (lead.owner) {
      const name = ownerName(lead.owner);
      return el(
        "span",
        { class: "lead-owner", id: id ?? null },
        el("span", { class: "v2-avatar", "aria-hidden": "true" }, name.slice(0, 1)),
        el("span", { class: "sr-only" }, name),
      );
    }
    return claimButton(el, lead) || unclaimedTag(id);
  }
  function card(lead: Lead, attentionBadge: AttentionBadge | null | undefined) {
    const editable = hasLeadVersion(lead);
    const selected = lead.id === state.selectedId;
    const source = leadSource(lead);
    const owner = ownerMark(lead, `lead-owner-${lead.id}`);
    const status = leadStatus(attentionBadge, `lead-status-${lead.id}`);
    const select = selectionControl(lead);
    const tags = select || status ? el("div", { class: "lead-tags" }, status, select) : "";
    const sourceId = `lead-source-${lead.id}`;
    // Claim has no ID and stays a separate control.
    const describedBy =
      [status ? status.id : "", owner.id, source.length && sourceId].filter(Boolean).join(" ") || null;
    return el(
      "article",
      {
        class: `v2-card lead-card${selected ? " is-selected" : ""}`,
        "data-lead-id": lead.id,
        "data-shortcut-card": "",
        draggable: editable,
        "data-status": attentionBadge?.tone === "danger" ? "danger" : null,
      },
      tags,
      el(
        "h3",
        { class: "v2-card-title" },
        el(
          "button",
          {
            type: "button",
            class: "lead-open",
            "data-open": lead.id,
            "data-shortcut-open": "",
            "aria-pressed": selected,
            "aria-describedby": describedBy,
          },
          el("span", { id: `lead-name-${lead.id}`, "data-lead-name": "" }, leadTitle(lead)),
        ),
      ),
      el("div", { class: "v2-card-meta" }, owner),
      source.length ? el("p", { class: "lead-source", id: sourceId }, ...source) : "",
      editable ? "" : el("p", { class: "lead-source" }, readOnlyMessage),
    );
  }
  // As on a card, an unclaimed lead shows Claim or the Unclaimed tag, never both.
  function row(lead: Lead, attentionBadge: AttentionBadge | null | undefined, stageName = "") {
    const selected = lead.id === state.selectedId;
    const source = leadSource(lead);
    const claim = claimButton(el, lead);
    const status = leadStatus(attentionBadge, `lead-status-${lead.id}`);
    return el(
      "li",
      { class: "lead-row", "data-lead-id": lead.id, "data-shortcut-card": "" },
      status,
      el(
        "button",
        {
          type: "button",
          class: `v2-row lead-open${selected ? " is-selected" : ""}`,
          "data-open": lead.id,
          "data-shortcut-open": "",
          "aria-pressed": selected,
          "aria-describedby": [status ? status.id : "", `lead-meta-${lead.id}`].filter(Boolean).join(" "),
        },
        el("span", { class: "v2-row-title", "data-lead-name": "" }, leadTitle(lead)),
      ),
      el(
        "span",
        { class: "v2-row-meta", id: `lead-meta-${lead.id}` },
        ...[
          stageName ? el("span", { class: "lead-row-stage" }, stageName) : "",
          lead.owner ? el("span", { class: "lead-owner-name" }, ownerName(lead.owner)) : claim ? "" : unclaimedTag(),
          source.length ? el("span", { class: "lead-source" }, ...source) : "",
        ]
          .filter(Boolean)
          .flatMap((part, index) => (index ? [" ", part] : [part])),
      ),
      selectionControl(lead),
      claim,
    );
  }
  function focusIdentity(focused: Element | null | undefined): FocusIdentity | null {
    const container = focused?.closest?.(
      "#leadBoard, #detailBody, #leadPaneActions, #marketCounts, #territoryMapFrame, #ownerScope, #leadChips",
    );
    if (focused && container) {
      for (const attr of [
        "data-reach-out",
        "data-draft-opener",
        "data-select-lead",
        "data-claim",
        "data-not-fit",
        "data-undo",
        "data-link",
        "data-open",
        "data-lead-id",
        "data-market",
        "data-owner",
        "data-chip",
        "data-expand-stage",
        "data-map-lead",
        "data-map-marker",
      ]) {
        if (focused.hasAttribute(attr))
          return {
            container: container.id,
            attr,
            value: focused.getAttribute(attr),
            client: focused.getAttribute("data-client-id") ?? undefined,
          };
      }
    }
    return focused?.id ? { id: focused.id } : null;
  }
  function restoreFocus(identity: FocusIdentity | null) {
    if (!identity) return;
    const target = identity.id
      ? $(identity.id)
      : [...node(String(identity.container)).querySelectorAll<HTMLElement>(`[${identity.attr}]`)].find(
          (candidate) =>
            candidate.getAttribute(String(identity.attr)) === identity.value &&
            candidate.dataset.clientId === identity.client,
        );
    (
      target ||
      node(
        ["detailBody", "leadPaneActions"].includes(String(identity.container))
          ? "closeDetail"
          : identity.container === "leadChips"
            ? "leadFilter"
            : "refreshBoard",
      )
    ).focus({ preventScroll: true });
  }
  function paintBoardStatus(shown: readonly Lead[], resultsReady: boolean) {
    const loading = !state.board && !state.readFailed;
    node("leadBoard").toggleAttribute("data-unavailable", !state.board && state.readFailed);
    const count = `${shown.length} ${shown.length === 1 ? "lead" : "leads"}`;
    const quietStatus = node("quietStatus");
    quietStatus.textContent =
      state.quiet?.error || (resultsReady && state.filters.quiet ? `Showing ${count} needing attention` : "");
    quietStatus.hidden = !quietStatus.textContent;
    node("leadCount").textContent = resultsReady ? count : loading ? "Loading leads…" : "";
    buttonNode("leadPaneToggle").disabled = !resultsReady || (!shown.length && !dialogNode("leadDetail").open);
    node("filterSummary").textContent = resultsReady
      ? `${shown.length} matching ${shown.length === 1 ? "lead" : "leads"}`
      : "";
    return loading;
  }

  type Attention = ReturnType<typeof attentionFor>;
  type Ranked = { lead: Lead; attention: Attention };

  function stageLane(shown: readonly Ranked[], key: string, text: string) {
    const rows = shown.filter(({ lead }) => normalizedStage(lead) === key),
      expanded = expandedStages.has(key);
    const more = rows.length - LANE_LIMIT;
    return el(
      "section",
      {
        class: "v2-lane stage-column",
        "data-stage": key,
        "aria-labelledby": `lane-${key}`,
        ...(rows.length ? null : { "data-empty": "" }),
      },
      el(
        "h2",
        { class: "v2-lane-heading", id: `lane-${key}` },
        text,
        " ",
        el("span", { class: "v2-count" }, rows.length),
      ),
      el(
        "div",
        { class: "lead-stack", id: `leads-${key}` },
        rows.length
          ? (expanded ? rows : rows.slice(0, LANE_LIMIT)).map(({ lead, attention }) => card(lead, attention.badge))
          : el("p", { class: "stage-empty" }, "No leads"),
        more > 0
          ? el(
              "button",
              {
                class: "v2-btn v2-btn--ghost",
                type: "button",
                "data-expand-stage": key,
                "aria-expanded": expanded,
                "aria-controls": `leads-${key}`,
                "aria-label": expanded ? `Show fewer ${text} leads` : `Show all ${rows.length} ${text} leads`,
              },
              expanded ? "Show fewer" : `Show all ${rows.length}`,
            )
          : "",
      ),
    );
  }
  // A phone keeps each stage to the board's five leads too, so the first screen reaches past New.
  function stageGroup(shown: readonly Ranked[], key: string, text: string) {
    const rows = shown.filter(({ lead }) => normalizedStage(lead) === key),
      expanded = expandedStages.has(key);
    const more = phoneLeads?.matches && !state.filters.stage ? rows.length - LANE_LIMIT : 0;
    return rows.length
      ? el(
          "section",
          { class: "lead-group", "data-stage": key, "aria-labelledby": `group-${key}` },
          el(
            "h2",
            { class: "lead-group-heading", id: `group-${key}` },
            text,
            " ",
            el("span", { class: "v2-count" }, rows.length),
          ),
          el(
            "ul",
            { class: "lead-rows", role: "list", id: `leads-${key}` },
            (more > 0 && !expanded ? rows.slice(0, LANE_LIMIT) : rows).map(({ lead, attention }) =>
              row(lead, attention.badge),
            ),
          ),
          more > 0
            ? el(
                "button",
                {
                  class: "v2-btn v2-btn--ghost lead-group-more",
                  type: "button",
                  "data-expand-stage": key,
                  "aria-expanded": expanded,
                  "aria-controls": `leads-${key}`,
                  "aria-label": expanded ? `Show fewer ${text} leads` : `Show all ${rows.length} ${text} leads`,
                },
                expanded ? "Show fewer" : `Show all ${rows.length}`,
              )
            : "",
        )
      : "";
  }
  const listView = () =>
    Boolean(group) || state.view !== "board" || Boolean(state.filters.stage) || Boolean(phoneLeads?.matches);
  // The board's five lanes leave Nurture to List and the Stage filter, so the board counts only what it shows.
  const viewLeads = (shown: readonly Lead[]) =>
    group || state.view !== "board" || state.filters.stage
      ? [...shown]
      : shown.filter((lead) => LANE_STAGES.some(([key]) => key === normalizedStage(lead)));

  const attentionFor = (lead: Lead, today: string) =>
    // leadAttention reads both flags by truth; the board leaves them nullable.
    leadAttention(
      { ...lead, new_from_email: lead.new_from_email === true, new_inquiry: lead.new_inquiry === true },
      {
        quiet: followUp(lead),
        emailAcknowledged: emailAcknowledgements.get(lead.id) === "cleared",
        nextActionDay: toDay(lead.next_action_date),
        today,
      },
    );

  function rankedRows(ordered: readonly Ranked[]) {
    return ordered.length
      ? el(
          "ul",
          { class: "lead-rows", role: "list" },
          ordered.map(({ lead, attention }) => row(lead, attention.badge, stageLabel(String(normalizedStage(lead))))),
        )
      : "";
  }

  function stageList(ordered: readonly Ranked[]) {
    if (state.filters.quiet) return rankedRows(ordered);
    const urgent = state.filters.stage ? [] : ordered.filter(({ attention }) => attention.urgent);
    const remaining = ordered.slice(urgent.length);
    return [rankedRows(urgent), ...FILTER_STAGES.map(([key, text]) => stageGroup(remaining, key, text))];
  }

  function paintBoardRows(
    shown: readonly Lead[],
    { loading, resultsReady }: { loading: boolean; resultsReady: boolean },
    attentionById: ReadonlyMap<string, Attention>,
    calls: ReturnType<typeof scopedCalls>,
  ) {
    const board = node("leadBoard");
    if (calls && resultsReady) return paintCalls(calls);
    board.dataset.view = listView() ? "list" : "board";
    if (loading) {
      board.replaceChildren(
        fragment([
          el("span", { class: "sr-only", role: "status" }, "Loading leads…"),
          el(
            "div",
            { class: "stage-columns", "aria-hidden": "true" },
            LANE_STAGES.map(() =>
              el(
                "section",
                { class: "v2-lane stage-column" },
                el("div", { class: "v2-lane-heading" }, el("span", { class: "skeleton-line" })),
                el("div", { class: "lead-stack" }, skeletonCard(el), skeletonCard(el)),
              ),
            ),
          ),
        ]),
      );
    } else if (!resultsReady) {
      board.replaceChildren();
    } else if (!shown.length && Object.values(state.filters).some(Boolean)) {
      board.replaceChildren(
        fragment(
          el(
            "div",
            { class: "filtered-empty" },
            el("p", null, "No leads match these filters."),
            el("button", { id: "resetFilters", class: "v2-btn v2-btn--secondary", type: "button" }, "Reset filters"),
          ),
        ),
      );
      node("resetFilters").addEventListener("click", resetFilters);
    } else if (!shown.length && group) {
      board.replaceChildren(
        fragment(el("div", { class: "filtered-empty" }, el("p", null, `No leads in ${groupLabels.get(group)}.`))),
      );
    } else if (!shown.length) {
      board.replaceChildren(
        fragment(
          el(
            "div",
            { class: "filtered-empty" },
            el("p", null, "No active leads are on the board."),
            el(
              "button",
              { id: "refreshEmptyBoard", class: "v2-btn v2-btn--secondary", type: "button" },
              "Refresh leads",
            ),
          ),
        ),
      );
      node("refreshEmptyBoard").addEventListener("click", () => refresh());
    } else {
      const ordered = shown
        .map((lead) => ({ lead, attention: attentionOf(attentionById, lead) }))
        .sort(
          ({ attention: a }, { attention: b }) => a.priority - b.priority || a.commitment.localeCompare(b.commitment),
        );
      if (listView()) {
        board.replaceChildren(fragment(el("div", { class: "lead-list" }, stageList(ordered))));
      } else {
        board.replaceChildren(
          fragment(
            el(
              "div",
              { class: "stage-columns" },
              LANE_STAGES.map(([key, text]) => stageLane(ordered, key, text)),
            ),
          ),
        );
      }
    }
  }
  function attentionOf(attentionById: ReadonlyMap<string, Attention>, lead: Lead): Attention {
    const attention = attentionById.get(lead.id);
    if (!attention) throw new TypeError(`Missing attention for lead ${lead.id}`);
    return attention;
  }

  function bindLeadSelection(leads: readonly Lead[], shown: readonly Lead[]) {
    if (selectionOn && state.identityReady && state.board) {
      selection ??= mountEngineDirectorySelection(selectionPanel, {
        dataset: "leads",
        request: sessionFetch,
        refresh: () => void refresh(),
      });
      selection.bind(
        shown.flatMap((lead) => {
          const control = $(`select-${lead.id}`);
          return control instanceof win.HTMLInputElement
            ? [{ control, record: { id: lead.id, revision: String(lead.revision), label: leadTitle(lead) } }]
            : [];
        }),
        leads.filter((lead) => !canSelectLead(lead)).map((lead) => lead.id),
      );
      selectionHost.hidden = false;
    } else {
      selectionHost.hidden = true;
      selectionHost.querySelector<HTMLDialogElement>("dialog[open]")?.close();
      selection?.bind([]);
    }
  }

  function keepVisibleLeadSelected(leads: readonly Lead[], shown: readonly Lead[]) {
    if (!shown.some((lead) => lead.id === state.selectedId)) state.selectedId = null;
    if (
      state.detailId &&
      leads.some((lead) => lead.id === state.detailId) &&
      !shown.some((lead) => lead.id === state.detailId)
    ) {
      clearGuidance();
      ++state.detailEpoch;
      state.detailId = null;
      state.detail = null;
      closeDetailSilently();
    }
  }

  function paintMarketFilters(cohort: readonly Lead[], owners: string[], markets: string[], specialties: string[]) {
    node("ownerScope").replaceChildren(
      fragment(
        [["", "All"], ...owners.map((k) => [k, ownerName(k)]), ["unclaimed", "Unclaimed"]].map(([key, text]) =>
          el(
            "button",
            { class: "v2-segment", type: "button", "data-owner": key, "aria-pressed": state.filters.owner === key },
            text,
          ),
        ),
      ),
    );
    const groups = marketCounts(cohort, leadFilters(state.filters), state.map?.locate, followUp);
    node("marketFilter").replaceChildren(
      fragment(
        options(
          el,
          markets.map((k) => [k, k]),
          state.filters.market,
          "All markets",
        ),
      ),
    );
    node("specialtyFilter").replaceChildren(
      fragment(
        options(
          el,
          specialties.map((k) => [k, k]),
          state.filters.specialty,
          "All specialties",
        ),
      ),
    );
    node("clearMarket").hidden = !state.filters.market;
    const marketsContent = groups.length
      ? groups.map((g) =>
          el(
            "button",
            {
              class: "v2-btn v2-btn--secondary",
              type: "button",
              "data-market": g.key,
              "aria-pressed": g.key === state.filters.market,
            },
            el("span", null, g.key),
            el("span", { class: "v2-count" }, g.count),
          ),
        )
      : state.board
        ? [el("p", { class: "empty" }, "No leads in these markets")]
        : [];
    node("marketCounts").replaceChildren(...marketsContent);
    foldMarkets();
    state.map?.update(groups, state.selectedId ?? "");
  }

  // Chosen filters show as chips in the band; each one clears with its own remove button.
  function paintFilterChips() {
    const chosen = (
      [
        ["group", group === null ? undefined : groupLabels.get(group)],
        ["market", state.filters.market],
        ["specialty", state.filters.specialty],
        ["stage", state.filters.stage && stageLabel(state.filters.stage)],
        [
          "reachability",
          state.filters.reachability && (state.filters.reachability === "reachable" ? "Reachable" : "Research"),
        ],
      ] as const
    ).filter(([, label]) => label);
    node("leadChips").replaceChildren(
      fragment(
        chosen.map(([key, label]) =>
          el(
            "span",
            { class: "v2-chip" },
            label,
            el("button", { type: "button", "data-chip": key, "aria-label": `Remove filter: ${label}` }, glyph("close")),
          ),
        ),
      ),
    );
    node("leadFilter").setAttribute("aria-pressed", String(chosen.length > 0));
  }

  function paintBoardFreshness() {
    // The time states the snapshot on screen, as Deals does: a failed refresh
    // that keeps the board keeps its time beside the reconnecting line, and
    // only a failed read with nothing to show is "Unavailable".
    const updated = nodeAs("boardUpdated", win.HTMLTimeElement);
    updated.textContent = state.board
      ? updatedLabel(state.board.generated_at, BUSINESS_TIME_ZONE)
      : state.readFailed
        ? "Unavailable"
        : "Updating…";
    updated.dateTime = state.board?.generated_at || "";
    node("searchUpdated").textContent = state.board?.last_search_at
      ? `New-lead search ${stamp(state.board.last_search_at)}`
      : "";
  }

  function filterOptions(leads: Lead[]) {
    const owners = ownerOrder([
      ...leads.filter(eligibleLead).map((l) => l.owner),
      group && state.filters.owner !== "unclaimed" && state.filters.owner ? state.filters.owner : undefined,
    ]);
    const markets = [
      ...new Set([...leads.filter(eligibleLead).map(marketKey), group && state.filters.market].filter(isText)),
    ].sort();
    const specialties = [
      ...new Set([...leads.filter(eligibleLead).map(specialtyKey), state.filters.specialty].filter(isText)),
    ].sort();
    if (state.board && state.filters.owner !== "unclaimed" && !owners.includes(state.filters.owner))
      state.filters.owner = "";
    if (state.board && !markets.includes(state.filters.market)) state.filters.market = "";
    return { owners, markets, specialties };
  }

  function paintQuietFilter(attentionCount: number | null) {
    quietFilter.replaceChildren(
      el("span", { class: "v2-status-glyph", "data-status": "warn", "aria-hidden": "true" }),
      "Needs attention",
      ...(attentionCount === null ? [] : [" ", el("span", { class: "v2-count" }, String(attentionCount))]),
    );
    quietFilter.setAttribute(
      "aria-label",
      attentionCount === null ? "Needs attention" : `Needs attention, ${attentionCount}`,
    );
    quietFilter.setAttribute("aria-pressed", String(state.filters.quiet));
    quietFilter.disabled = attentionCount === null && !state.filters.quiet;
  }

  function paintReachabilityFilter(cohort: Lead[]) {
    const contactCohort = visibleLeads(cohort, { ...leadFilters(state.filters), reachability: "" });
    const hasReachability = (classification: string) =>
      contactCohort.some((lead) => leadReachability(lead) === classification);
    const reachability = selectNode("reachabilityFilter");
    reachability.value = state.filters.reachability;
    const reachabilityField = reachability.parentElement;
    if (!reachabilityField) throw new Error("Missing reachability field");
    reachabilityField.hidden =
      !state.filters.reachability && !(hasReachability("reachable") && hasReachability("research"));
  }

  function resetFilters() {
    state.filters = emptyFilters();
    fieldNode("leadSearch").value = "";
    render();
    node("leadSearch").focus({ preventScroll: true });
  }

  function changeView(view: LeadView) {
    state.view = view;
    const next = new URL(win.location.href);
    if (view === "board") next.searchParams.delete("view");
    else next.searchParams.set("view", view);
    win.history.replaceState(win.history.state, "", next);
    render();
  }

  function paintCalls(entries: ReturnType<typeof projectCallList<Lead>>) {
    const board = node("leadBoard");
    const scroll = board.querySelector(".lead-calls")?.scrollTop ?? 0;
    const content = renderCallList(el, entries, {
      selectedId: state.selectedId,
      owner: ownerMark,
      filtered: Object.values(state.filters).some(Boolean),
      reset: resetFilters,
      showBoard: () => changeView("board"),
      draft({ lead, target }, trigger) {
        if (!state.identityReady) return;
        void readDetail(lead.id, { trigger, viewMode: "beside", updateUrl: true });
        callDraft = {
          id: lead.id,
          href: `/doc-chats?${new URLSearchParams({ lead: lead.party_id ?? lead.id })}`,
          question: callOpenerQuestion({ lead, target }),
        };
        const docTab = node("leadPaneTabs").querySelector<HTMLButtonElement>('[data-pane-tab="doc"]');
        docTab?.click();
        docTab?.focus({ preventScroll: true });
      },
    });
    board.dataset.view = "calls";
    board.replaceChildren(content);
    content.scrollTop = scroll;
  }

  function scopedCalls(leads: readonly Lead[], needsAttention: (lead: Lead) => boolean) {
    return group || state.view !== "calls"
      ? null
      : projectCallList(
          state.board?.suggested_targets,
          new Map(leads.map((lead) => [lead.id, lead])),
          leadFilters(state.filters),
          state.filters.quiet ? needsAttention : undefined,
        );
  }

  function paintStageFilter(cohort: readonly Lead[], resultsReady: boolean) {
    const stageCount = (stage: string) =>
      resultsReady ? ` · ${visibleLeads(cohort, { ...leadFilters(state.filters), stage }).length}` : "";
    node("stageFilter").replaceChildren(
      fragment(
        options(
          el,
          FILTER_STAGES.map(([key, label]) => [key, label + stageCount(key)] as const),
          state.filters.stage,
          `All stages${stageCount("")}`,
        ),
      ),
    );
  }

  function render({ filterSelectedLead = false } = {}) {
    dismissCardQuickMenu(node("leadBoard"));
    renderedQuiet = state.quiet;
    const focused = focusIdentity(doc.activeElement);
    const boardScroll = node("leadBoard").querySelector(".stage-columns")?.scrollLeft || 0;
    const laneScroll = new Map(
      [...node("leadBoard").querySelectorAll<HTMLElement>(".stage-column[data-stage]")].map((lane) => [
        lane.dataset.stage,
        lane.scrollTop,
      ]),
    );
    const leads = state.board?.leads || [];
    const { owners, markets, specialties } = filterOptions(leads);
    const today = businessDay();
    const attentionById = new Map(leads.map((lead) => [lead.id, attentionFor(lead, today)]));
    const needsAttention = (lead: Lead) => attentionOf(attentionById, lead).needsAttention;
    const scoped = visibleLeads(leads, leadFilters(state.filters));
    const attention = scoped.filter(needsAttention);
    const matching = state.filters.quiet ? attention : scoped;
    const calls = scopedCalls(leads, needsAttention);
    const shown = calls?.map(({ lead }) => lead) ?? viewLeads(matching);
    const quietReady = Boolean(state.quiet?.rows);
    const attentionCount = quietReady || attention.length ? viewLeads(attention).length : null;
    paintQuietFilter(attentionCount);
    // Reading the last signal can remove its row from Needs attention while the partner is still reading the lead.
    keepVisibleLeadSelected(leads, filterSelectedLead ? shown : viewLeads(scoped));
    paintDetailFollowUp();
    const cohort = state.filters.quiet ? leads.filter(needsAttention) : leads;
    paintReachabilityFilter(cohort);
    if (state.identityReady) {
      setDocFilters(state.filters);
      if (state.board) publishDocRead("getWorkspace", { ...state.board, leads: matching });
    }
    const resultsReady = Boolean(state.board) && (!state.filters.quiet || quietReady || attention.length > 0);
    const loading = paintBoardStatus(shown, resultsReady);
    // Markets and the map count what the board shows, so the board's lanes leave Nurture out of them too.
    paintMarketFilters(viewLeads(cohort), owners, markets, specialties);
    paintStageFilter(cohort, resultsReady);
    node("territoryMap").setAttribute("aria-busy", String(loading));
    paintBoardRows(shown, { loading, resultsReady }, attentionById, calls);
    const nurture = calls ? 0 : matching.length - shown.length;
    node("showNurture").hidden = !resultsReady || !nurture;
    node("showNurture").textContent = `${nurture} in Nurture`;
    node("leadView").hidden = Boolean(group);
    for (const control of node("leadView").querySelectorAll<HTMLElement>("[data-lead-view]"))
      control.setAttribute("aria-pressed", String(control.dataset.leadView === state.view));
    paintFilterChips();

    bindLeadSelection(leads, shown);

    paintBoardFreshness();
    paintWriteControls();
    const columns = node("leadBoard").querySelector(".stage-columns");
    if (columns) columns.scrollLeft = boardScroll;
    for (const lane of node("leadBoard").querySelectorAll<HTMLElement>(".stage-column[data-stage]"))
      lane.scrollTop = laneScroll.get(lane.dataset.stage) || 0;
    if (focused?.container) restoreFocus(focused);
  }
  function paintWriteControls() {
    const disabled =
      !state.identityReady || state.writing || Boolean(state.pending) || privateSession()?.readOnly === true;
    const detailEditable = canEditLead(state.detail);
    for (const control of node("leadBoard").querySelectorAll<HTMLButtonElement>("[data-claim]")) {
      control.disabled = disabled || !hasLeadVersion(leadById(control.dataset.claim));
    }
    for (const control of [
      ...node("detailBody").querySelectorAll<HTMLButtonElement>("[data-link], [data-undo], #detailStage"),
      ...node("leadPaneActions").querySelectorAll<HTMLButtonElement>("[data-claim], [data-not-fit]"),
    ]) {
      control.disabled = disabled || !detailEditable;
    }
    const note = $("leadReadOnly");
    if (note) note.hidden = detailEditable;
    const activationForm = activationNode();
    if (activationForm) {
      activationReason(activationForm).disabled = !detailEditable;
      activationButton(activationForm).disabled =
        !state.identityReady ||
        !detailEditable ||
        Boolean(engagement.get(String(state.detail?.prospect_client_id), state.actor)?.sending);
    }
    buttonNode("checkDetailPending").disabled = state.writing;
  }
  function activationNode() {
    const form = $("activateProspect");
    return form instanceof win.HTMLFormElement ? form : null;
  }
  function activationReason(form: HTMLFormElement) {
    const reason = form.querySelector<HTMLInputElement>('[name="reason"]');
    if (!reason) throw new Error("Missing activation reason");
    return reason;
  }
  function activationButton(form: HTMLFormElement) {
    const button = form.querySelector("button");
    if (!button) throw new Error("Missing activation button");
    return button;
  }
  function paintCommandFeedback() {
    paintWriteControls();
    const box = node("leadBoardError");
    const pending = state.pending;
    node("leadDetailRecovery").hidden = !(
      dialogNode("leadDetail").open &&
      pending &&
      pending.kind !== "stage" &&
      pending.lead.id === state.detailId
    );
    const command = state.pending
      ? [
          "Confirmation pending ",
          el("button", { type: "button", class: "v2-btn v2-btn--secondary", id: "checkPending" }, "Check outcome"),
        ]
      : state.commandFeedback;
    const engagements = engagement.values(state.actor).map((pending) => [
      leadTitle(
        state.board?.leads.find((lead) => lead.prospect_client_id === pending.request.client_id) || {
          name: "Prospect",
        },
      ),
      ": Confirmation pending ",
      el(
        "button",
        { "data-check-engagement": pending.request.client_id, ...(pending.sending ? { disabled: "" } : null) },
        "Check outcome",
      ),
    ]);
    const leftOut = state.board?.left_out;
    const leftOutNote = leftOut ? `${leftOut} ${leftOut === 1 ? "lead" : "leads"} couldn't be shown` : "";
    box.hidden =
      !state.pending && !engagements.length && !state.commandFeedback && !state.connectionFeedback && !leftOut;
    box.replaceChildren(
      fragment(
        [command, ...engagements, state.connectionFeedback, leftOutNote]
          .filter(Boolean)
          .flatMap((item, index) => [index ? " · " : "", item]),
      ),
    );
    if (!state.actor && state.connectionFeedback === "Sign-in required")
      box.append(
        fragment([
          " · ",
          el(
            "a",
            { href: `/auth/login?return_to=${encodeURIComponent(win.location.pathname + win.location.search)}` },
            "Sign in",
          ),
        ]),
      );
    if (state.readFailed && state.connectionFeedback && state.connectionFeedback !== "Sign-in required") {
      box.append(
        fragment([
          " ",
          el("button", { type: "button", class: "v2-btn v2-btn--secondary", id: "retryLeadRead" }, "Retry"),
        ]),
      );
      node("retryLeadRead").addEventListener("click", () => auto.refresh());
    }
    $("checkPending")?.addEventListener("click", executePending);
    for (const button of box.querySelectorAll<HTMLElement>("[data-check-engagement]"))
      button.addEventListener("click", () =>
        executeEngagement(engagement.get(String(button.dataset.checkEngagement), state.actor)?.request),
      );
    const form = activationNode(),
      activation = engagement.get(String(state.detail?.prospect_client_id), state.actor);
    if (form) {
      const reason = activationReason(form);
      reason.readOnly = Boolean(activation);
      if (activation) reason.value = String(activation.request.reason);
      activationButton(form).textContent = activation ? "Check outcome" : "Mark active";
    }
    if (state.pending && dialogNode("stageDialog").open) {
      buttonNode("saveStage").textContent = "Check outcome";
      buttonNode("saveStage").disabled = state.writing;
      for (const input of node("stageQuestions").querySelectorAll("textarea")) input.disabled = true;
    }
  }
  function clearPrivateView() {
    clearCallDraft();
    inquiries.clear();
    reopenLastRecord?.clear();
    clearSelection();
    clearPrivateTextDrafts(win, state.actor);
    sharedNote = null;
    emailAcknowledgements.clear();
    outreachKeys.clear();
    outreach = null;
    clearGuidance();
    clearQuiet();
    expandedStages.clear();
    pageDocContext?.clear();
    state.historyRequest = null;
    state.historyError = null;
    state.selectedId = null;
    state.commandFeedback = null;
    state.connectionFeedback = null;
    state.board = null;
    state.detailId = null;
    state.detail = null;
    state.proposal = null;
    state.reviewTarget = null;
    state.resumeReview = null;
    state.resumeDetail = null;
    state.pending = null;
    state.filters = emptyFilters();
    state.trigger = null;
    state.drag = null;
    fieldNode("leadSearch").value = "";
    node("detailTitle").textContent = "";
    node("stageTitle").textContent = "";
    node("stageError").textContent = "";
    node("moveAnnouncement").textContent = "";
    buttonNode("saveStage").disabled = true;
    ++state.detailEpoch;
    ++state.reviewEpoch;
    closeDetailSilently();
    dialogNode("stageDialog").close();
    node("detailBody").replaceChildren();
    node("stageContext").replaceChildren();
    node("stageQuestions").replaceChildren();
    render();
  }
  function authorizationFailure(caught: unknown) {
    const error = leadError(caught);
    if (
      !["unauthorized", "not_authenticated", "forbidden"].includes(String(error.code)) &&
      ![401, 403].includes(Number(error.status))
    )
      return false;
    ++state.epoch;
    state.readFailed = true;
    state.identityReady = false;
    clearPrivateView();
    state.actor = null;
    node("leadBoard").setAttribute("aria-busy", "false");
    state.connectionFeedback = "Sign-in required";
    paintCommandFeedback();
    return true;
  }
  // Resolves false when the read failed for a reason other than sign-in, so
  // background refresh retries soon; a superseded read resolves undefined.
  const sessionDenied = (caught: unknown) => {
    const error = leadError(caught);
    return (
      ["unauthorized", "not_authenticated"].includes(String(error.code)) || [401, 403].includes(Number(error.status))
    );
  };
  function reportLeadFailure(operation: string, caught: unknown) {
    const error = leadError(caught);
    if (disposed || sessionDenied(caught) || error.name === "AbortError") return;
    console.warn("Lead operation failed", { operation, name: error.name });
  }
  function clearQuiet() {
    ++state.quietEpoch;
    state.quiet = null;
  }
  function startQuietRead(boardEpoch: number) {
    if (quietFilter.hidden) return;
    const epoch = ++state.quietEpoch;
    const current = () => epoch === state.quietEpoch && boardEpoch === state.epoch;
    const paint = () => {
      if (state.board && node("leadBoard").getAttribute("aria-busy") === "false" && !state.drag) render();
    };
    client.getQuietFollowUps().then(
      (payload) => {
        if (!current()) return;
        state.quiet = { rows: quietLeadIndex(payload.proposals) };
        paint();
      },
      (error: unknown) => {
        if (!current() || (sessionDenied(error) && authorizationFailure(error))) return;
        state.quiet = { error: "Quiet leads unavailable. Refresh to try again." };
        paint();
      },
    );
  }
  function openLinkedLead(lead: Lead, resolvedDetail?: LeadDetail) {
    linkedLeadId = lead.id;
    return readDetail(lead.id, {
      resolvedDetail: resolvedDetail ?? null,
      linkedEmail: params.get("email"),
      viewMode: initialRoute?.mode ?? "native",
    });
  }
  async function openRequestedLead() {
    if (state.openedRequestedLead || !state.board || !leadRef) return;
    const ref = leadRef;
    state.openedRequestedLead = true;
    const lead = state.board.leads.find((row) => row.registry_ref === ref || row.id === ref);
    if (lead) {
      if (eligibleLead(lead)) void openLinkedLead(lead);
      return;
    }
    if (initialRoute && (initialRoute.mode === "beside" || initialRoute.mode === "page")) {
      void readDetail(ref, { viewMode: initialRoute.mode, allowMissing: true });
      return;
    }
    if (!UUID.test(ref)) return;
    const { actor, detailEpoch } = state;
    try {
      const { detail } = detailRead(await client.getLeadDetail({ id: ref }));
      if (detailEpoch !== state.detailEpoch || actor !== state.actor || !state.identityReady || !detail?.party_id)
        return;
      // The engine echoes the requested UUID; party_id identifies the board record.
      const row = state.board?.leads.find((lead) => lead.party_id === detail.party_id && eligibleLead(lead));
      if (row && eligibleLead(detail)) void openLinkedLead(row, { ...detail, id: row.id });
    } catch (error) {
      if (detailEpoch === state.detailEpoch && actor === state.actor) authorizationFailure(error);
    }
  }
  function reconcilePendingLead(leads: readonly Lead[]) {
    const pending = state.pending;
    if (pending) {
      const current = leads.find((l) => l.id === pending.lead.id);
      const move = current?.last_stage_move;
      if (
        (pending.kind === "link" && current?.client_id === pending.clientId) ||
        (pending.kind === "stage" && move?.idempotency_key === pending.key) ||
        (pending.kind === "claim" && current?.owner === pending.actor)
      ) {
        clearReviewAnswer(pending);
        state.pending = null;
        state.commandFeedback = null;
        dialogNode("stageDialog").close();
      }
    }
  }

  function restoreStageReview() {
    const resumeReview = state.resumeReview;
    state.resumeReview = null;
    if (resumeReview?.actor === state.actor && !state.pending) {
      return openReview(resumeReview.id, resumeReview.target, {
        undoEventId: resumeReview.undoEventId,
        draft: resumeReview,
      });
    }
    if (!resumeReview && state.reviewTarget && dialogNode("stageDialog").open && !state.writing && !state.pending) {
      const { id, target, undoEventId } = state.reviewTarget,
        current = leadById(id);
      if (!hasLeadVersion(current) || reviewComplete(current, target, undoEventId)) dialogNode("stageDialog").close();
      else return openReview(id, target, { updating: true, undoEventId });
    }
  }

  async function refreshOpenLead(epoch: number, detailFocus: FocusIdentity | null) {
    const detailEpoch = state.detailEpoch,
      dialog = dialogNode("leadDetail");
    const history = state.historyRequest;
    if (history?.epoch === detailEpoch) await history.done;
    if (epoch !== state.epoch) return;
    if (detailEpoch === state.detailEpoch && dialog.open) {
      await readDetail(String(state.detailId), { open: false });
      if (
        dialog.open &&
        detailFocus?.container === "detailBody" &&
        detailFocus.value === state.detailId &&
        (doc.activeElement === doc.body || doc.activeElement === dialog)
      )
        restoreFocus(detailFocus);
    }
    await openRequestedLead();
    return true;
  }

  function clearMissingLead(leads: readonly Lead[]) {
    if (group || leads.some((lead) => lead.id === state.detailId)) {
      if (group) {
        clearGuidance();
        ++state.detailEpoch;
        state.detailId = null;
        if (parseLeadRoute(win.location.search)) setLeadUrl(null, null, { replace: true });
      }
      state.detail = null;
      closeDetailSilently();
      return;
    }
    clearGuidance();
    state.detail = null;
    ++state.detailEpoch;
    node("detailTitle").textContent = "Lead unavailable";
    node("detailBody").replaceChildren(fragment(el("p", { class: "empty" }, "Unavailable")));
  }

  function applyLeadWorkspace(response: unknown) {
    const next = validateLeadWorkspace(response);
    const leads = next.leads.map((lead) => {
      try {
        parseReachability(lead.reachability);
      } catch (error) {
        if (leadError(error).code !== "invalid_projection") throw error;
        return { ...lead, reachability: null };
      }
      return lead;
    });
    state.connectionFeedback = null;
    state.readFailed = false;
    state.board = { ...next, leads };
    void inquiries.refresh();
    for (const lead of leads)
      engagement.confirm(
        {
          client_id: lead.prospect_client_id ?? undefined,
          status: lead.prospect_engagement_status ?? undefined,
          version: lead.prospect_client_version,
        },
        state.actor,
      );
    reconcilePendingLead(leads);
    render();
    paintCommandFeedback();
    return leads;
  }

  function showLeadRefreshFailure(error: unknown) {
    state.readFailed = true;
    if (authorizationFailure(error)) return;
    // A refused verification/read cannot leave the previous private snapshot visible, nor a board read that ran beside it.
    if (!state.identityReady) {
      state.board = null;
      pageDocContext?.clear();
    }
    state.identityReady = false;
    state.detail = null;
    state.detailId = null;
    ++state.detailEpoch;
    state.trigger = null;
    clearGuidance();
    closeDetailSilently();
    node("detailTitle").textContent = "";
    node("detailBody").replaceChildren();
    render();
    state.connectionFeedback =
      leadError(error).code === "invalid_projection"
        ? `Leads couldn't be loaded.${state.board ? " Showing the last update." : ""}`
        : state.board
          ? "Connection interrupted · Source stale · reconnecting…"
          : "Connection interrupted · reconnecting…";
    paintCommandFeedback();
    return false;
  }

  function readResumableLead() {
    const resume = state.resumeDetail;
    if (resume && (resume.actor !== state.actor || !leadById(resume.id))) state.resumeDetail = null;
    return state.resumeDetail;
  }

  function finishLeadRefresh(epoch: number) {
    if (epoch === state.epoch) {
      node("leadBoard").setAttribute("aria-busy", "false");
      if (state.board && state.identityReady && renderedQuiet !== state.quiet && !state.drag) render();
    }
    paintWriteControls();
  }

  async function refresh(): Promise<boolean | undefined> {
    if (disposed) return false;
    const detailFocus = focusIdentity(doc.activeElement);
    pageDocContext?.clear();
    const epoch = ++state.epoch;
    startQuietRead(epoch);
    state.identityReady = false;
    paintWriteControls();
    node("leadBoard").setAttribute("aria-busy", "true");
    // The board read rides the same session cookie, so it starts beside the identity check; nothing renders until both agree.
    const workspace = client.getWorkspace(group ?? undefined).then(
      (response) => ({ response }),
      (error: unknown) => ({ error }),
    );
    try {
      const actor = await client.getActor();
      if (epoch !== state.epoch) return;
      if (!actor) throw Object.assign(new Error("Sign-in required"), { code: "unauthorized" });
      if (state.actor && actor !== state.actor) {
        clearPrivateView();
        startQuietRead(epoch);
      }
      state.actor = actor;
      state.identityReady = true;
      const response = await observeDocRead("getWorkspace", [], async () => {
        const result = await workspace;
        if ("error" in result) throw result.error;
        return result.response;
      });
      if (epoch !== state.epoch) return;
      const leads = applyLeadWorkspace(response);
      const review = restoreStageReview();
      if (review) await review;
      const resumeDetail = readResumableLead();
      if (resumeDetail) await readDetail(resumeDetail.id, { intent: resumeDetail });
      else if (state.detailId && dialogNode("leadDetail").open) {
        if (leadById(state.detailId)) return await refreshOpenLead(epoch, detailFocus);
        clearMissingLead(leads);
      }
      await openRequestedLead();
      return true;
    } catch (error) {
      if (epoch !== state.epoch) return;
      return showLeadRefreshFailure(error);
    } finally {
      finishLeadRefresh(epoch);
    }
  }
  function loadGroup(nextGroup: string | null) {
    group = nextGroup;
    state.board = null;
    state.readFailed = false;
    const loaded = refresh();
    render();
    return loaded;
  }
  function historySummary(detail: LeadDetail, kind: HistoryKind): Child {
    const page = detail[`${kind}_page`];
    if (!page) return el("p", null, "History counts unavailable");
    const count = detail[kind].length;
    const entries = kind === "correspondence" ? "captured entries" : "stage changes";
    const counts = el(
      "p",
      null,
      "Showing ",
      count,
      " of ",
      page.total,
      " ",
      entries,
      page.has_more ? ". Newest entries first." : ".",
    );
    if (!page.has_more) return counts;
    const unavailable =
      state.historyError?.kind === kind ? el("p", { role: "status" }, "Older entries unavailable. Try again.") : "";
    const label =
      state.historyRequest?.kind === kind
        ? "Loading…"
        : kind === "correspondence"
          ? "Load older correspondence"
          : "Load older stage changes";
    return [
      counts,
      unavailable,
      el(
        "button",
        {
          type: "button",
          id: `load-${kind}`,
          "data-load-history": kind,
          ...(state.historyRequest ? { disabled: "" } : null),
        },
        label,
      ),
    ];
  }
  function docResults(results: unknown): Child {
    if (!Array.isArray(results)) return "";
    const entries = results.filter(
      (entry): entry is { text: string; job_id: string } =>
        entry &&
        typeof entry.text === "string" &&
        typeof entry.job_id === "string" &&
        /^[0-9a-f-]{36}$/i.test(entry.job_id) &&
        entry.href === `/api/engine/doc/child-jobs/${entry.job_id}`,
    );
    if (!entries.length) return "";
    return el(
      "section",
      { class: "detail-panel lead-doc", "aria-label": "Doc results" },
      el("h3", null, "Doc results"),
      el(
        "ul",
        { class: "lead-doc-results" },
        entries.map(({ job_id, text }) =>
          el("li", null, el("p", null, text), el("a", { href: `/doc-chats?job=${job_id}` }, "Open in Doc chat")),
        ),
      ),
    );
  }

  let sharedNote: (SharedNote & { detailId: string; actor: string | null }) | null = null;
  let leadSinceLastVisit: {
    id: string;
    handle: ReturnType<typeof import("../since-last-visit.tsx").mountSinceLastVisit> | null;
  } | null = null;
  let leadSinceLastVisitGen = 0;
  function disposeLeadSinceLastVisit() {
    ++leadSinceLastVisitGen;
    leadSinceLastVisit?.handle?.dispose();
    leadSinceLastVisit = null;
    const host = $("leadSinceLastVisit");
    if (host) {
      host.replaceChildren();
      host.hidden = true;
    }
  }
  function syncLeadSinceLastVisit(detail: LeadDetail | null) {
    const host = $("leadSinceLastVisit");
    const partyId = detail?.party_id;
    const open = Boolean(leadDialog()?.open);
    if (!host || !open || doc.documentElement.dataset.partnerSignIn !== "engine" || !partyId || !UUID.test(partyId)) {
      disposeLeadSinceLastVisit();
      return;
    }
    const mode = detailMode === "page" ? "overview" : "beside";
    const readOnly = Boolean(privateSession()?.readOnly);
    if (leadSinceLastVisit?.id === partyId) {
      leadSinceLastVisit.handle?.update({ mode, visible: open, readOnly });
      return;
    }
    disposeLeadSinceLastVisit();
    const gen = ++leadSinceLastVisitGen;
    leadSinceLastVisit = { id: partyId, handle: null };
    void import("../since-last-visit.tsx")
      .then(({ mountSinceLastVisit }) => {
        if (gen !== leadSinceLastVisitGen || !leadDialog()?.open || state.detail?.party_id !== partyId) return;
        host.hidden = false;
        leadSinceLastVisit = {
          id: partyId,
          handle: mountSinceLastVisit(host, {
            recordKind: "lead",
            recordId: partyId,
            mode,
            visible: Boolean(leadDialog()?.open),
            readOnly: Boolean(privateSession()?.readOnly),
            request: sessionFetch,
          }),
        };
      })
      .catch((error: unknown) => {
        if (gen !== leadSinceLastVisitGen) return;
        host.hidden = true;
        reportLeadFailure("open visit history", error);
      });
  }
  function leadDialog() {
    const dialog = $("leadDetail");
    return dialog instanceof win.HTMLDialogElement ? dialog : null;
  }
  win.addEventListener("doctorcre-session-invalidated", disposeLeadSinceLastVisit);
  function leadContactPanel(detail: LeadDetail) {
    const fields: [string, Child][] = [
      ["Owner", ownerName(detail.owner_label || detail.owner)],
      ["Phone", detail.phone && el("a", { href: `tel:${detail.phone}` }, phoneLabel(detail.phone))],
      ["Email", detail.email && el("a", { href: `mailto:${detail.email}` }, detail.email)],
      ["Market", leadMarket(detail)],
      ["Vertical", detail.specialty || detail.vertical],
    ];
    return el(
      "section",
      { class: "detail-panel" },
      el("h3", null, "Contact"),
      el(
        "dl",
        null,
        fields.filter(([, value]) => value).map(([label, value]) => [el("dt", null, label), el("dd", null, value)]),
      ),
    );
  }

  function leadReasonPanel(reason: Attention["reason"]) {
    if (reason.confidence === "unknown") return "";
    const evidence = reason.evidence;
    const evidenceLabel = evidence.kind === "segment" ? "Recorded segment" : "Estimated lease date";
    const value =
      evidence.kind === "segment"
        ? evidence.value
        : el("time", { datetime: evidence.date }, shortDate(evidence.date, true));
    return el(
      "section",
      { class: "detail-panel" },
      el("h3", null, reason.label),
      el(
        "dl",
        evidence.kind === "lease_estimate" ? { class: "plan-window" } : null,
        el("dt", null, evidenceLabel),
        el("dd", null, value),
        evidence.kind === "lease_estimate" && evidence.confidence
          ? [el("dt", null, "Estimate confidence"), el("dd", null, evidence.confidence)]
          : "",
      ),
    );
  }

  function leadNotes(detail: LeadDetail) {
    const plans = (detail.plans ?? detail.notes ?? "")
      .split(/\n\s*\n/)
      .map((text) => withoutRecordCodes(text.replace(/\bT\d+\s+(?:open|closed)\b[.]?/gi, "")))
      .filter(Boolean);
    const notes: readonly NoteEntry[] = Array.isArray(detail.note_entries) ? detail.note_entries : [];
    // The engine's Plans text is a cleaned copy of the newest note with a summary.
    const latestNote = notes.find(({ summary }) => typeof summary === "string");
    const [plan, ...planDetails] = latestNote ? [] : plans;
    const noteHistory = notes.length
      ? el(
          "ol",
          { class: "correspondence lead-notes" },
          notes.map((note) => {
            const linked = detail.id === linkedLeadId && note.id === activityId;
            const text = note === latestNote && plans.length ? plans.join("\n\n") : note.summary;
            return el(
              "li",
              { ...(linked ? { id: `lead-note-${note.id}`, "data-linked-entry": "", tabindex: "-1" } : null) },
              el("time", { datetime: note.occurred_at }, stamp(note.occurred_at)),
              note.author_name ? el("small", null, " · ", note.author_name) : "",
              "\n        ",
              el("div", { class: "original-entry" }, linkedRecordNodes(doc, text, detail.record_links)),
            );
          }),
        )
      : "";
    return { plan, planDetails, noteHistory, notes };
  }

  function linkedLeadStep(detail: LeadDetail) {
    const linkedStep = detail.focused_step;
    const stepOrigin = stepOriginLabel(linkedStep);
    const linkedRepeat = repeatMark(linkedStep?.repeat_cadence);
    return linkedStep
      ? el(
          "section",
          { class: "detail-panel" },
          el("h3", null, linkedStep.status === "done" ? "Completed step" : "Next step"),
          el(
            "p",
            { id: "lead-linked-step", class: "original-entry", "data-linked-entry": "", tabindex: "-1" },
            linkedStep.what,
            stepOrigin ? el("small", null, " · ", stepOrigin) : "",
            linkedRepeat ? el("small", null, " · ", linkedRepeat) : "",
          ),
        )
      : "";
  }

  function leadPlansPanel(
    detail: LeadDetail,
    plan: string | undefined,
    planDetails: string[],
    leaseDate: string | null,
  ) {
    return plan || leaseDate
      ? el(
          "section",
          { class: "detail-panel" },
          el("h3", null, "Plans"),
          plan ? el("p", null, linkedRecordNodes(doc, plan, detail.record_links)) : "",
          planDetails.length
            ? el(
                "details",
                { class: "plan-details", "data-entry-key": "plans" },
                el("summary", null, "More about these plans"),
                el(
                  "div",
                  { class: "original-entry" },
                  linkedRecordNodes(doc, planDetails.join("\n\n"), detail.record_links),
                ),
              )
            : "",
          leaseDate
            ? el(
                "dl",
                { class: "plan-window" },
                el("dt", null, "Estimated lease date"),
                el("dd", null, el("time", { datetime: leaseDate }, shortDate(leaseDate, true))),
              )
            : "",
        )
      : "";
  }

  function leadSourceEmail(detail: LeadDetail) {
    const source = detail.source_email;
    const sourceExcerpt = source && summary(source.summary?.trim() || source.detail?.trim());
    return source
      ? el(
          "section",
          { class: "detail-panel" },
          el("h3", null, "Source email"),
          el("time", null, stamp(source.occurred_at)),
          sourceExcerpt ? el("p", null, sourceExcerpt) : "",
          source.detail?.trim()
            ? el(
                "details",
                { "data-entry-key": "source-email" },
                el("summary", null, "Details"),
                el("div", { class: "original-entry" }, source.detail),
              )
            : "",
        )
      : "";
  }

  function correspondenceRow(entry: CorrespondenceEntry, detail: LeadDetail) {
    const mail = isEmailActivity(entry.kind);
    const line = mail
      ? emailActivity({
          summary: entry.summary ?? null,
          contacts: [{ name: detail.name ?? detail.doctor_name ?? null, email: detail.email ?? null, role: "lead" }],
        })
      : entry.summary;
    return el(
      "li",
      null,
      el("p", null, summary(line), " ", el("time", { datetime: entry.occurred_at }, recentDay(entry.occurred_at))),
      entry.kind === "email" ? filedSendOutcome(doc, entry.send_outcome, entry.id) : "",
      el(
        "details",
        { "data-entry-key": entry.id },
        el("summary", null, "Details"),
        el("time", { datetime: entry.occurred_at }, stamp(entry.occurred_at)),
        mail && entry.detail && entry.summary ? el("p", null, entry.summary) : "",
        el("div", { class: "original-entry" }, entry.detail || entry.summary),
      ),
    );
  }

  function leadHistoryPanels(detail: LeadDetail) {
    return el(
      "div",
      { class: "detail-columns" },
      el(
        "section",
        { class: "detail-panel" },
        el("h3", null, "Captured correspondence"),
        el("p", null, "Other communication may not have been captured."),
        historySummary(detail, "correspondence"),
        el(
          "ol",
          { class: "correspondence" },
          detail.correspondence?.length
            ? detail.correspondence.map((entry) => correspondenceRow(entry, detail))
            : el("li", { class: "empty" }, "No captured correspondence"),
        ),
      ),
      el(
        "section",
        { class: "detail-panel" },
        el("h3", null, "Stage history"),
        historySummary(detail, "stage_history"),
        el(
          "ol",
          { class: "history" },
          detail.stage_history?.length
            ? detail.stage_history.map((entry) =>
                el(
                  "li",
                  null,
                  el("time", null, stamp(entry.occurred_at)),
                  stageLabel(String(entry.prior_stage)),
                  " → ",
                  stageLabel(String(entry.stage)),
                  entry.reason ? [el("br", null), el("small", null, summary(entry.reason))] : "",
                ),
              )
            : el("li", { class: "empty" }, "No stage changes"),
        ),
      ),
    );
  }

  function mountDetailNotes(detail: LeadDetail, stepHost: HTMLElement | null) {
    const stepSlot = node("detailBody").querySelector<HTMLElement>("[data-step-slot]");
    if (stepSlot) {
      if (stepHost && stepHost.dataset.partyStep === detail.party_id) stepSlot.replaceWith(stepHost);
      else mountPartyStep(stepSlot, String(detail.party_id), formatCalendarDate);
    }
    const noteForm = node("detailBody").querySelector<HTMLFormElement>("form.activity-note");
    if (noteForm) {
      if (sharedNote?.detailId !== detail.id || sharedNote.actor !== state.actor) {
        const { id } = detail;
        sharedNote = {
          detailId: id,
          actor: state.actor,
          ...createSharedNote({ kind: "lead", id: detail.party_id }, state.actor, () => {
            if (dialogNode("leadDetail").open && state.detailId === id) void readDetail(id, { open: false });
          }),
        };
      }
      sharedNote.mount(noteForm);
    }
  }

  function bindDetailControls(detail: LeadDetail) {
    for (const button of node("detailBody").querySelectorAll<HTMLElement>("[data-load-history]"))
      button.addEventListener("click", () => loadHistory(button.dataset.loadHistory));
    const stage = selectNode("detailStage");
    stage.addEventListener("change", () => openReview(detail.id, stage.value));
    const activation = activationNode();
    activation?.addEventListener("submit", (event) => {
      event.preventDefault();
      const reason = activationReason(activation).value.trim();
      if (reason) void command({ kind: "engagement", lead: detail, reason });
    });
  }

  function mountDetailGuidance(
    detail: LeadDetail,
    becameDeal: boolean,
    selectedKind: string,
    selectedAttention: ResearchAttention,
  ) {
    researchSubject = detail.id;
    researchKind = detail.research?.evidence.some((item) => item.kind === selectedKind) ? selectedKind : "";
    researchAttention = selectedAttention;
    researchView = mountLeadResearch(
      node("leadResearch"),
      detail.research,
      researchKind,
      (kind) => {
        researchKind = kind;
      },
      {
        attention: researchAttention,
        onAttention: (attention) => {
          researchAttention = attention;
        },
      },
    );
    if (!becameDeal || detail.do_not_contact || detail.suppressed)
      guidance = mountLeadGuidance(node("leadGuidance"), detail);
  }

  function restoreDetailView({
    expanded,
    focusedId,
    focusedEntry,
    focusedAction,
    scroll,
  }: {
    expanded: ReadonlySet<string | undefined>;
    focusedId: string | null;
    focusedEntry: string | null | undefined;
    focusedAction: FocusIdentity | null;
    scroll: number;
  }) {
    for (const details of node("detailBody").querySelectorAll<HTMLDetailsElement>("details"))
      details.open = expanded.has(details.dataset.entryKey);
    const focused = focusedId
      ? $(focusedId)
      : [...node("detailBody").querySelectorAll<HTMLElement>("details")]
          .find((details) => details.dataset.entryKey === focusedEntry)
          ?.querySelector<HTMLElement>("summary");
    if (focusedAction?.container === "detailBody") restoreFocus(focusedAction);
    else focused?.focus({ preventScroll: true });
    paneBody().scrollTop = scroll;
  }

  // Stage, score and the actions available now share one bar at the top of the lead.
  function leadCommandBar(detail: LeadDetail, move: unknown, undo: unknown) {
    return el(
      "section",
      { class: "detail-summary" },
      el(
        "label",
        { class: "detail-stage" },
        "Stage",
        el(
          "select",
          { id: "detailStage", class: "v2-field" },
          FILTER_STAGES.filter(([key]) => key !== "do_not_contact").map(([key, text]) =>
            el("option", { value: key, ...(normalizedStage(detail) === key ? { selected: "" } : null) }, text),
          ),
        ),
      ),
      detail.score == null
        ? ""
        : el(
            "div",
            { class: "detail-score-box" },
            el("h3", null, "Lead score"),
            el("div", { class: "detail-score" }, Math.round(Number(detail.score)), el("span", null, "/ 100")),
          ),
      leadDetailActions(detail, move, undo),
    );
  }

  // The location picture is drawn once per lead and market and kept across repaints.
  let leadLocation: { key: string; node: Element; observer?: IntersectionObserver } | null = null;
  function mountLeadLocation(detail: LeadDetail) {
    const slot = node("detailBody").querySelector("[data-lead-location]");
    const key = [detail.id, detail.city, detail.state, detail.market?.name].join("|");
    if (slot && leadLocation?.key === key) {
      slot.replaceWith(leadLocation.node);
      return;
    }
    leadLocation?.observer?.disconnect();
    leadLocation = slot ? { key, node: slot } : null;
    if (!slot || !leadLocation) return;
    const body = slot.querySelector<HTMLElement>(".lead-location-body");
    if (!body) throw new Error("Missing lead location body");
    const draw = () =>
      locationFactory(body, detail).catch(() => {
        body.replaceChildren(fragment(el("p", { class: "empty" }, "Map unavailable")));
        if (leadLocation?.node === slot) leadLocation = null;
      });
    // The picture reads its map data once half of it is on screen, so a phone that opens a lead to call never pays for it.
    const Observer = doc.defaultView?.IntersectionObserver;
    if (!Observer) return void draw();
    leadLocation.observer = new Observer(
      (entries, observer) => {
        if (!entries.some((entry) => entry.intersectionRatio >= 0.5)) return;
        observer.disconnect();
        void draw();
      },
      { threshold: 0.5 },
    );
    leadLocation.observer.observe(body);
  }

  function leadDetailActions(detail: LeadDetail, move: unknown, undo: unknown) {
    const facts = detail.last_stage_move;
    return el(
      "div",
      { class: "detail-actions" },
      move && facts
        ? el(
            "p",
            { class: "auto-move" },
            "Moved automatically: ",
            facts.reason || "stage updated",
            " ",
            shortDate(facts.evidence_date || facts.occurred_at, !!facts.evidence_date),
            undo ? el("button", { class: "v2-btn v2-btn--ghost", type: "button", "data-undo": detail.id }, "Undo") : "",
          )
        : "",
      (detail.possible_clients ?? []).map((match) =>
        el(
          "button",
          {
            class: "v2-btn v2-btn--secondary client-hint",
            type: "button",
            "data-link": detail.id,
            "data-client-id": match.client_id,
          },
          "Link to client ",
          match.name,
        ),
      ),
    );
  }
  // The pane's one action bar: what a partner does with this lead now.
  function paintPaneActions(detail: LeadDetail | null) {
    const open = detail && normalizedStage(detail) !== "archived";
    node("leadPaneActions").replaceChildren(
      fragment(
        detail
          ? [
              reachOutButton(detail),
              claimButton(el, detail),
              turnIntoDealLink(el, detail),
              open
                ? el(
                    "button",
                    { class: "v2-btn v2-btn--quiet", type: "button", "data-not-fit": detail.id },
                    "Not a fit",
                  )
                : "",
            ]
          : [],
      ),
    );
  }
  function paintPaneDoc(detail: LeadDetail | null) {
    const lead = String(detail?.party_id ?? detail?.id);
    const opener = callDraft?.id === detail?.id ? callDraft : null;
    node("leadPaneDoc").replaceChildren(
      fragment(
        detail
          ? [
              docResults(detail.doc_results),
              opener
                ? renderCallOpener(el, opener)
                : el(
                    "a",
                    { class: "v2-btn v2-btn--secondary", href: `/doc-chats?${new URLSearchParams({ lead })}` },
                    "Ask Doc about this lead",
                  ),
            ]
          : [],
      ),
    );
  }

  function detailView(intent: DetailIntent | null) {
    const active = doc.activeElement;
    const focusedEntry = active?.matches("summary")
      ? active.closest<HTMLElement>("#detailBody details")?.dataset.entryKey
      : null;
    const focusedId = active && node("detailBody").contains(active) ? active.id : null;
    const focusedAction = focusIdentity(active);
    const expanded = new Set(
      intent?.expanded ??
        [...node("detailBody").querySelectorAll<HTMLElement>("details[open]")].map((open) => open.dataset.entryKey),
    );
    const scroll = intent?.scroll ?? paneBody().scrollTop;
    return { expanded, focusedId, focusedEntry, focusedAction, scroll };
  }

  function prospectActivation(detail: LeadDetail) {
    return !dealsSaveToEngine(doc) && detail.prospect_client_id && detail.prospect_engagement_status === "inactive"
      ? el(
          "form",
          { id: "activateProspect" },
          el("label", null, "Reason", el("input", { name: "reason", maxlength: "1000", required: "" })),
          el("button", { type: "submit" }, "Mark active"),
        )
      : "";
  }

  function paintDetail(detail: LeadDetail, intent: DetailIntent | null = null) {
    const view = detailView(intent);
    node("detailTitle").textContent = leadTitle(detail);
    node("detailEyebrow").textContent = stageLabel(String(normalizedStage(detail)));
    const contact = leadContactPanel(detail);
    const { plan, planDetails, noteHistory, notes } = leadNotes(detail);
    const addNote = sharedNotesOn(doc) && UUID.test(detail.party_id ?? "");
    const stepHost = node("detailBody").querySelector<HTMLElement>("[data-party-step]");
    const leaseDate = toDay(detail.est_lease_event);
    const { reason } = attentionFor(detail, businessDay());
    const planLeaseDate = "evidence" in reason && reason.evidence.kind === "lease_estimate" ? null : leaseDate;
    const lastArchive = detail.stage_history.find((entry) => entry.stage === "archived");
    const becameDeal =
      normalizedStage(detail) === "archived" && lastArchive?.reason === "became a deal in the old system";
    const move = automaticMove(detail),
      undo = undoReview(detail);
    const selectedKind = researchSubject === detail.id ? researchKind : "";
    const selectedAttention = researchSubject === detail.id ? researchAttention : "";
    clearGuidance();
    node("detailBody").replaceChildren(
      fragment([
        leadCommandBar(detail, move, undo),
        becameDeal ? el("p", { class: "detail-archive-reason" }, "Became a deal.") : "",
        el("p", { id: "leadReadOnly", hidden: "" }, readOnlyMessage),
        linkedLeadStep(detail),
        addNote ? el("section", { class: "detail-panel", "data-step-slot": "" }) : "",
        el(
          "div",
          { class: "detail-overview" },
          contact,
          leadReasonPanel(reason),
          leadPlansPanel(detail, plan, planDetails, planLeaseDate),
          leadMarket(detail)
            ? el(
                "section",
                { class: "detail-panel lead-location", "data-lead-location": "" },
                el("h3", null, "Where"),
                el("div", { class: "lead-location-body" }),
              )
            : "",
        ),
        leadSourceEmail(detail),
        renderTiming(doc, detail.opportunity_timing, true, !!leaseDate),
        el("div", { id: "leadGuidance" }),
        el("div", { id: "leadResearch" }),
        addNote || noteHistory
          ? el(
              "section",
              { class: "detail-panel" },
              el("h3", null, notes.length ? "Shared notes" : "Shared note"),
              addNote ? sharedNoteForm(doc) : "",
              noteHistory,
            )
          : "",
        prospectActivation(detail),
        inquiries.detail(detail),
        leadHistoryPanels(detail),
      ]),
    );
    paintPaneActions(detail);
    paintPaneDoc(detail);
    mountLeadLocation(detail);
    mountDetailNotes(detail, stepHost);
    mountDetailGuidance(detail, becameDeal, selectedKind, selectedAttention);
    bindDetailControls(detail);
    restoreDetailView(view);
    syncLeadSinceLastVisit(detail);
    paintCommandFeedback();
  }
  function appendHistory(detail: LeadDetail, nextDetail: LeadDetail, kind: HistoryKind): LeadDetail {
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
    const request: HistoryRequest = { kind, epoch: state.detailEpoch, actor: state.actor, detail };
    state.historyRequest = request;
    state.historyError = null;
    request.done = readHistoryPage(request, page.next_cursor);
  }
  async function readHistoryPage(request: HistoryRequest, cursor: unknown) {
    const { kind, detail } = request;
    paintDetail(detail);
    const current = () =>
      request.epoch === state.detailEpoch &&
      request.actor === state.actor &&
      state.detail === detail &&
      state.detailId === detail.id &&
      dialogNode("leadDetail").open;
    try {
      const response = detailRead(await client.getLeadDetail(detail, { [`${kind}_cursor`]: cursor }));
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
  async function acknowledgeDrawerEmail(lead: LeadDetail | null, actor: string | null) {
    if (
      !canEditLead(lead) ||
      !lead.new_from_email ||
      drawerEmailAttempted ||
      emailAcknowledgements.has(lead.id) ||
      privateSession()?.readOnly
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
    }: Required<Pick<DetailRead, "intent" | "viewMode" | "updateUrl" | "trigger" | "savedTrigger" | "focusStage">>,
  ) {
    clearCallDraft();
    inquiries.close();
    const replacingBeside = dialogNode("leadDetail").open && detailMode === "beside" && viewMode === "beside";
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
    if (detailMode === "beside" && !listView()) {
      [...node("leadBoard").querySelectorAll<HTMLElement>("[data-lead-id]")]
        .find((card) => card.dataset.leadId === id)
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
    node("leadPaneToggle").setAttribute("aria-pressed", "true");
    if (!focusStage) node("detailTitle").focus({ preventScroll: true });
    reopenLastRecord?.refresh();
  }

  function focusLoadedLead(
    id: string,
    actor: string | null,
    email: string | null,
    { open, intent, focusStage }: { open: boolean; intent: DetailIntent | null; focusStage: boolean },
  ) {
    const linkedEntry =
      open && !intent && id === linkedLeadId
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
    detail: LeadDetail,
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

  function clearResolvedHistoryError(detail: LeadDetail) {
    const failedKind = state.historyError?.kind;
    if (failedKind && !detail[`${failedKind}_page`]?.has_more) state.historyError = null;
  }

  async function restoreAndShowLeadDetail(
    response: { detail: LeadDetail },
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
    const budgets = new Map(historyKinds.map((kind) => [kind, createPageBudget({ document: doc })]));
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
      const older = detailRead(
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

  function canShowLeadDetail(detail: LeadDetail | null | undefined, id: string, allowMissing: boolean) {
    return detail && detail.id === id && eligibleLead(detail) && (allowMissing || leadById(id));
  }

  function readLinkedLeadStep(id: string, current: () => boolean): Promise<LinkedStepRead> | null {
    return id === linkedLeadId && stepId
      ? import("./live-client.ts")
          .then(({ createLiveClient }) => {
            const read = createLiveClient().getRelationshipNetwork({ step: stepId });
            // The relationships read is untyped JSON; only its focused step is read here.
            return read as Promise<LinkedStepRead>;
          })
          .catch((error: unknown) => {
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
    detail: LeadDetail,
    id: string,
    actor: string | null,
    email: string | null,
    { open, intent, focusStage }: { open: boolean; intent: DetailIntent | null; focusStage: boolean },
  ) {
    const unchanged = JSON.stringify(state.detail) === JSON.stringify(detail);
    state.detail = detail;
    if (!unchanged || !researchView) paintDetail(detail, intent);
    focusLoadedLead(id, actor, email, { open, intent, focusStage });
  }

  function withFocusedLeadStep(detail: LeadDetail, focusedStep: unknown): LeadDetail {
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

  // getLeadDetail validates its detail; the rows follow the lead contract.
  function detailRead(response: unknown): { detail?: LeadDetail | null | undefined } {
    // validateLeadDetail checks this detail before the page reads it.
    return isRecord(response) ? { detail: response.detail as LeadDetail | null | undefined } : {};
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
    }: DetailRead = {},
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
      const response = detailRead(raw);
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
  function paintStageReview(
    draft: ReviewDraft,
    detail: LeadDetail,
    review: StageReview,
    undo: unknown,
    updating: boolean,
    priorQuestion: string | null | undefined,
  ) {
    const { actor, id, target, undoEventId } = draft;
    if (review.question !== priorQuestion) {
      draft.answer = !updating && review.question ? reviewAnswer(actor, id, target, undoEventId).read() : "";
    }
    draft.question = review.question;
    state.proposal = { lead: detail, target, review, actor, undoEventId };
    node("stageContext").replaceChildren(
      fragment([
        el(
          "div",
          { class: "stage-proposal" },
          stageLabel(String(normalizedStage(detail))),
          " ",
          el("span", null, "→"),
          " ",
          stageLabel(target),
        ),
        el(
          "ul",
          { class: "stage-evidence" },
          review.evidence.length
            ? review.evidence.map((entry) =>
                el("li", null, el("b", null, summary(entry.summary)), " · ", shortDate(entry.occurred_at)),
              )
            : el("li", null, "No supporting mail or calendar entry"),
        ),
      ]),
    );
    if (!updating || review.question !== priorQuestion) {
      node("stageQuestions").replaceChildren(
        fragment(
          review.question
            ? el(
                "label",
                null,
                review.question,
                el("textarea", { name: "answer", required: "", maxlength: "1000", autofocus: "" }),
              )
            : "",
        ),
      );
      const input = node("stageQuestions").querySelector("textarea");
      if (input) input.value = draft.answer;
    }
    for (const input of node("stageQuestions").querySelectorAll("textarea")) input.disabled = false;
    const save = buttonNode("saveStage");
    save.disabled = false;
    save.textContent = undo
      ? "Restore stage"
      : target === "archived"
        ? "Archive lead"
        : `Confirm ${stageLabel(target)}`;
    if (!updating || review.question !== priorQuestion) node("stageQuestions").querySelector("textarea")?.focus();
  }

  function validateReviewLead(
    detail: LeadDetail | null | undefined,
    id: string,
    target: string,
    undoEventId: string | null,
  ) {
    if (
      !canEditLead(detail) ||
      detail.id !== id ||
      !eligibleLead(detail) ||
      reviewComplete(detail, target, undoEventId)
    ) {
      state.proposal = null;
      dialogNode("stageDialog").close();
      return;
    }
    validateLeadDetail(detail, id);
    const undo = undoEventId ? undoReview(detail) : null;
    if (undoEventId && (undo?.stage_review.undo_event_id !== undoEventId || undo.stage !== target)) {
      dialogNode("stageDialog").close();
      return;
    }
    return { detail, undo };
  }

  async function openReview(
    id: string | undefined,
    target: string | undefined,
    {
      updating = false,
      undoEventId = null,
      draft = null,
    }: { updating?: boolean; undoEventId?: string | null; draft?: ReviewDraft | null } = {},
  ) {
    const lead = leadById(id);
    if (
      !id ||
      target === undefined ||
      !hasLeadVersion(lead) ||
      !state.identityReady ||
      state.writing ||
      state.pending ||
      reviewComplete(lead, target, undoEventId) ||
      (!undoEventId && !FILTER_STAGES.some(([key]) => key === target))
    )
      return;
    if (updating) draft = captureReviewDraft();
    if (
      !draft ||
      draft.actor !== state.actor ||
      draft.id !== id ||
      draft.target !== target ||
      draft.undoEventId !== undoEventId
    ) {
      draft = { id, target, undoEventId, actor: state.actor, question: null, answer: "" };
    }
    const priorQuestion = draft.question;
    state.proposal = null;
    if (!updating) {
      if (!dialogNode("leadDetail").open) state.trigger = focusIdentity(doc.activeElement);
      ++state.detailEpoch;
      closeDetailSilently();
    }
    selectDocRecord("lead", id);
    state.reviewTarget = draft;
    const epoch = ++state.reviewEpoch,
      actor = state.actor;
    node("stageTitle").textContent = `Doc · ${leadTitle(lead)}`;
    if (!updating) {
      node("stageContext").replaceChildren(fragment(el("p", { class: "empty" }, "Checking correspondence…")));
      node("stageQuestions").replaceChildren();
      dialogNode("stageDialog").showModal();
    }
    buttonNode("saveStage").disabled = true;
    node("stageError").hidden = true;
    try {
      const response = detailRead(await client.getLeadDetail(lead));
      if (
        epoch !== state.reviewEpoch ||
        actor !== state.actor ||
        state.reviewTarget !== draft ||
        !dialogNode("stageDialog").open
      )
        return;
      const checked = validateReviewLead(response.detail, id, target, undoEventId);
      if (!checked) return;
      const { detail, undo } = checked;
      const review: StageReview = undo
        ? { evidence: [], question: undo.question, reason: undo.stage_review.reason }
        : stageReview(detail, target);
      paintStageReview(draft, detail, review, undo, updating, priorQuestion);
    } catch (error) {
      if (epoch !== state.reviewEpoch || authorizationFailure(error)) return;
      node("stageError").textContent = "Correspondence unavailable · reconnecting…";
      node("stageError").hidden = false;
    }
  }
  async function command(intent: PendingIntent | EngagementIntent) {
    if (!state.identityReady || !canEditLead(intent.lead)) return;
    if (intent.kind === "engagement") {
      const clientId = intent.lead.prospect_client_id;
      return executeEngagement({
        client_id: String(clientId),
        base_version: Number(intent.lead.prospect_client_version),
        status: "active",
        reason: intent.reason,
        human_quote: intent.reason,
        expected_actor: state.actor,
      });
    }
    if (state.writing || state.pending) return;
    state.commandFeedback = null;
    state.pending = { ...intent, key: win.crypto.randomUUID(), actor: state.actor };
    return executePending();
  }
  type EngagementArgs = Parameters<typeof engagement>[0];
  function canChangeEngagement(current: LeadDetail, args: EngagementArgs) {
    return (
      canEditLead(current) &&
      current.prospect_client_id === args.client_id &&
      current.prospect_client_version === args.base_version
    );
  }

  function showChangedEngagementLead(args: EngagementArgs) {
    const form = activationNode();
    if (form && state.detail?.prospect_client_id === args.client_id) activationReason(form).value = String(args.reason);
    state.commandFeedback =
      "This prospect changed. Review the current record and your kept reason before confirming again.";
    paintCommandFeedback();
  }

  async function executeEngagement(args: EngagementArgs | undefined) {
    if (!args || engagement.get(args.client_id, state.actor)?.sending || engagementChecks.has(args.client_id)) return;
    if (!engagement.get(args.client_id, state.actor)) {
      engagementChecks.add(args.client_id);
      try {
        const lead = state.board?.leads.find((lead) => lead.prospect_client_id === args.client_id);
        if (!lead) throw new Error("Prospect unavailable");
        const current = validateLeadDetail(detailRead(await client.getLeadDetail(lead)).detail, lead.id);
        if (state.actor !== args.expected_actor) return;
        if (!canChangeEngagement(current, args)) {
          await refresh();
          showChangedEngagementLead(args);
          return;
        }
      } catch (error) {
        if (authorizationFailure(error)) return;
        state.commandFeedback = "Change not sent. The current prospect could not be verified.";
        paintCommandFeedback();
        return;
      } finally {
        engagementChecks.delete(args.client_id);
      }
    }
    return sendEngagement(args);
  }

  async function sendEngagement(args: EngagementArgs) {
    const status = engagement.get(args.client_id, state.actor)?.request.status || args.status;
    state.commandFeedback = null;
    const operation = engagement(args, {
      readBack: async () => {
        if ((await refresh()) !== true) return null;
        const lead = state.board?.leads.find((lead) => lead.prospect_client_id === args.client_id);
        return {
          client_id: lead?.prospect_client_id ?? undefined,
          status: lead?.prospect_engagement_status ?? undefined,
          version: lead?.prospect_client_version,
        };
      },
      beforeSend: async (request) => {
        const actor = await client.getActor();
        if (actor !== request.expected_actor) {
          clearPrivateView();
          state.actor = actor;
          await refresh();
          throw Object.assign(new Error("Account changed"), { code: "account_changed" });
        }
      },
    });
    paintCommandFeedback();
    try {
      await operation;
      if (state.actor !== args.expected_actor) return;
      node("moveAnnouncement").textContent =
        status === "active" ? "Prospect returned to the deal board" : "Prospect returned to Leads";
      await refresh();
    } catch (error) {
      if (state.actor !== args.expected_actor || authorizationFailure(error)) return;
      if (!engagement.get(args.client_id, state.actor))
        state.commandFeedback = leadError(error).code === "version_conflict" ? "Lead updated" : "Change unavailable";
      await refresh();
    } finally {
      paintCommandFeedback();
    }
  }
  function showChangedPendingLead() {
    const message = "This lead changed. Review the current record before confirming again.";
    state.commandFeedback = message;
    node("stageError").textContent = message;
    node("stageError").hidden = false;
    paintCommandFeedback();
  }

  function confirmPendingLead(pending: Pending, claim: unknown) {
    clearReviewAnswer(pending);
    if (isRecord(claim) && claim.lead_id === pending.lead.id && leadById(pending.lead.id)?.new_from_email)
      clearEmailBadge(pending.lead.id);
    state.pending = null;
    state.commandFeedback = null;
    dialogNode("stageDialog").close();
    node("moveAnnouncement").textContent =
      pending.kind === "link"
        ? "Client linked"
        : pending.kind === "claim"
          ? "Lead claimed"
          : pending.review.undo_event_id
            ? "Stage restored"
            : `Moved to ${stageLabel(pending.stage)}`;
  }

  function showLeadWriteFailure(caught: unknown) {
    const refusals: Record<string, string> = {
      lead_not_claimable: "This lead is no longer available to claim. Reload to see its current status.",
      lead_not_linkable: "This lead cannot be linked to a client now. Reload to see its current status.",
      client_not_found: "That client could not be found. Reload and choose an existing client.",
      client_not_suggested:
        "That client isn't one of this lead's matches. Reload and pick one of the suggested clients.",
      account_changed: "Your account changed. Reload Leads before saving again.",
    };
    const code = String(leadError(caught).code);
    const message =
      code === "unknown_outcome"
        ? "Confirmation pending · checking current stage…"
        : ["version_conflict", "undo_changed"].includes(code)
          ? "Lead updated"
          : refusals[code] || "Change unavailable";
    state.commandFeedback = message;
    node("stageError").textContent = message;
    node("stageError").hidden = false;
    paintCommandFeedback();
  }

  function canSendPendingLead(actor: string | null, pending: Pending): actor is string {
    return Boolean(actor) && actor === pending.actor;
  }

  function currentPendingLead(pending: Pending, epoch: number) {
    return epoch === state.epoch && state.pending === pending;
  }

  function pendingLeadAccountChanged(actor: string | null) {
    if (!actor) {
      authorizationFailure({ code: "unauthorized" });
      return;
    }
    clearPrivateView();
    state.actor = actor;
    return refresh();
  }

  function recoverLeadWrite(error: unknown, mutationAttempted: boolean) {
    const code = leadError(error).code;
    if (mutationAttempted && code !== "unknown_outcome") state.pending = null;
    showLeadWriteFailure(error);
    if (code !== "unknown_outcome") state.writing = false;
  }

  async function executePending() {
    if (state.writing || !state.pending) return;
    state.writing = true;
    paintWriteControls();
    buttonNode("saveStage").disabled = true;
    const pending = state.pending,
      epoch = state.epoch;
    let mutationAttempted = false;
    try {
      const actor = await client.getActor();
      if (epoch !== state.epoch) return;
      if (!canSendPendingLead(actor, pending)) {
        const refreshAccount = pendingLeadAccountChanged(actor);
        if (refreshAccount) await refreshAccount;
        return;
      }
      // A review can remain open while a partner edits. Check the exact lead
      // once before sending; an unanswered write keeps its reviewed request.
      if (!pending.attempted) {
        const current = detailRead(await client.getLeadDetail(pending.lead)).detail;
        if (!currentPendingLead(pending, epoch)) return;
        const checked = validateLeadDetail(current, pending.lead.id);
        if (checked.base_version !== pending.lead.base_version) {
          state.pending = null;
          state.writing = false;
          await refresh();
          showChangedPendingLead();
          return;
        }
        pending.attempted = true;
      }
      mutationAttempted = true;
      let claim: unknown;
      if (pending.kind === "link") await client.linkClient(pending.lead, String(pending.clientId), pending.key, actor);
      else if (pending.kind === "claim") claim = await client.claimLead(pending.lead, pending.key, actor);
      else await client.recordStage(pending.lead, pending.stage, pending.review, pending.key, actor);
      if (state.pending !== pending || state.actor !== actor) return;
      confirmPendingLead(pending, claim);
      await refresh();
    } catch (error) {
      if (state.pending !== pending) return;
      if (authorizationFailure(error)) return;
      recoverLeadWrite(error, mutationAttempted);
      await refresh(); // Read only. An unknown write is never sent again automatically.
      paintCommandFeedback();
    } finally {
      state.writing = false;
      paintCommandFeedback();
    }
  }
  const reopenSlot = $("appTabsSlot") || node("leadChips").parentElement;
  const reopenButton = doc.createElement("button");
  reopenButton.id = "reopenLastRecord";
  reopenButton.className = "reopen-record v2-btn v2-btn--quiet";
  reopenSlot?.append(reopenButton);
  reopenLastRecord = createReopenLastRecord<{ id: string; trigger: FocusIdentity | null }>({
    doc,
    button: reopenButton,
    hostKey: () => "leads",
    isOpen: () => dialogNode("leadDetail").open || dialogNode("stageDialog").open,
    canReopen: () => state.identityReady && !state.pending && !state.writing,
    reopen: ({ id, trigger }) => {
      void readDetail(id, { viewMode: "beside", allowMissing: true, updateUrl: true, savedTrigger: trigger });
    },
  });
  const reachabilityFilter = $("reachabilityFilter");
  reachabilityFilter?.addEventListener("change", () => {
    state.filters.reachability = selectNode("reachabilityFilter").value;
    render();
  });
  quietFilter.addEventListener("click", () => {
    state.filters.quiet = !state.filters.quiet;
    render({ filterSelectedLead: true });
  });
  // Markets past the strip's one line fold into a "+N" chip; folded chips leave the tab order.
  function foldMarkets() {
    const strip = node("marketCounts"),
      more = node("moreMarkets");
    const open = more.getAttribute("aria-expanded") === "true";
    const bounds = strip.getBoundingClientRect();
    const chips = [...strip.querySelectorAll<HTMLElement>("[data-market]")];
    for (const chip of chips) {
      chip.inert = !open && chip.getBoundingClientRect().top >= bounds.bottom;
      // The native tip, as Calendar's chips use, names a truncated market in full.
      const name = chip.firstElementChild;
      if (!name) throw new Error("Missing market name");
      chip.title = name.scrollWidth > name.clientWidth ? String(chip.dataset.market) : "";
    }
    const folded = chips.filter((chip) => chip.inert).length;
    const lastVisible = [...chips].reverse().find((chip) => !chip.inert);
    more.style.setProperty(
      "--market-remainder",
      lastVisible ? `${bounds.right - lastVisible.getBoundingClientRect().right}px` : "0px",
    );
    more.hidden = !open && !folded;
    more.textContent = open ? "Fewer" : `+${folded}`;
    if (open || folded) more.setAttribute("aria-label", open ? "Show fewer markets" : `Show ${folded} more markets`);
    else more.removeAttribute("aria-label");
  }
  function selectMarket(key: string | undefined) {
    state.filters.market = state.filters.market === key ? "" : String(key);
    render();
  }
  for (const [id, key] of [
    ["leadSearch", "search"],
    ["marketFilter", "market"],
    ["specialtyFilter", "specialty"],
    ["stageFilter", "stage"],
  ] as const) {
    const control = node(id);
    // eslint-disable-next-line no-restricted-syntax -- Registers input/change handlers for only 4 filter controls; 0 lifecycle reads.
    control.addEventListener(id === "leadSearch" ? "input" : "change", () => {
      state.filters[key] =
        control instanceof win.HTMLInputElement || control instanceof win.HTMLSelectElement ? control.value : "";
      render();
    });
  }
  node("ownerScope").addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof win.Element)) return;
    const control = target.closest<HTMLElement>("[data-owner]");
    if (control) {
      state.filters.owner = String(control.dataset.owner);
      render();
    }
  });
  node("leadView").addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof win.Element)) return;
    const control = target.closest<HTMLElement>("[data-lead-view]");
    if (control) changeView(leadView(control.dataset.leadView));
  });
  node("leadChips").addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof win.Element)) return;
    const control = target.closest<HTMLElement>("[data-chip]");
    if (!control) return;
    const key = control.dataset.chip;
    if (key === "group") {
      const next = new URL(win.location.href);
      next.searchParams.delete("group");
      win.history.replaceState(win.history.state, "", next);
      void loadGroup(null);
    } else {
      if (isTextFilter(key)) state.filters[key] = "";
      render();
    }
    node("leadFilter").focus({ preventScroll: true });
  });
  node("showNurture").addEventListener("click", () => {
    state.filters.stage = "nurture_drip";
    render();
  });
  node("addLead").prepend(glyph("plus"));
  node("addLead").addEventListener("click", () => openQuickAddDealForm({ kind: "prospect" }));
  node("leadFilter").prepend(glyph("filter"));
  node("leadSearch").before(glyph("search"));
  node("leadPaneToggle").append(glyph("pane"));
  node("refreshBoard").append(glyph("refresh"));
  node("closeDetail").append(glyph("close"));
  node("closeStage").append(glyph("close"));
  // The Filter popover opens under its button, inside the window.
  const filterPanel = node("leadFilterPanel");
  filterPanel.addEventListener("toggle", (event) => {
    if (!("newState" in event) || event.newState !== "open") return;
    const anchor = node("leadFilter").getBoundingClientRect();
    filterPanel.style.left = `${Math.max(8, Math.min(anchor.left, doc.documentElement.clientWidth - filterPanel.offsetWidth - 8))}px`;
    filterPanel.style.top = `${anchor.bottom + 4}px`;
  });
  node("leadPaneToggle").addEventListener("click", () => {
    if (dialogNode("leadDetail").open) {
      closeDetailFromUser();
      return;
    }
    const id =
      leadById(state.selectedId)?.id ?? node("leadBoard").querySelector<HTMLElement>("[data-lead-id]")?.dataset.leadId;
    if (id) void readDetail(id, { viewMode: "beside", updateUrl: true });
  });
  node("leadPaneTabs").addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof win.Element)) return;
    const control = target.closest<HTMLElement>("[data-pane-tab]");
    if (!control) return;
    const docTab = control.dataset.paneTab === "doc";
    for (const tab of node("leadPaneTabs").querySelectorAll("[data-pane-tab]"))
      tab.setAttribute("aria-pressed", String(tab === control));
    node("leadPaneDetails").hidden = docTab;
    node("leadPaneDoc").hidden = !docTab;
    node("leadPaneActions").hidden = docTab;
  });
  node("openLeadPage").addEventListener("click", (event) => {
    if (!state.detailId || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void readDetail(state.detailId, { viewMode: "page", allowMissing: true, updateUrl: true });
  });
  node("clearMarket").addEventListener("click", () => {
    state.filters.market = "";
    render();
  });
  node("marketCounts").addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof win.Element)) return;
    const button = target.closest<HTMLElement>("[data-market]");
    if (button) selectMarket(button.dataset.market);
  });
  const moreMarkets = node("moreMarkets");
  moreMarkets.addEventListener("click", () => {
    moreMarkets.setAttribute("aria-expanded", String(moreMarkets.getAttribute("aria-expanded") !== "true"));
    foldMarkets();
  });
  if (win.ResizeObserver) new win.ResizeObserver(foldMarkets).observe(node("marketCounts"));
  // A late web font rewraps the chips without resizing the strip.
  void doc.fonts?.ready.then(foldMarkets);
  node("refreshBoard").addEventListener("click", () => {
    void refresh();
  });
  node("checkDetailPending").addEventListener("click", executePending);
  const closeDetailFromUser = () => {
    if (!dialogNode("leadDetail").open) return;
    if (!closingSilently && !closingFromPopstate && parseLeadRoute(win.location.search)) {
      setLeadUrl(null, null, { replace: true });
    }
    dialogNode("leadDetail").close();
  };
  node("closeDetail").addEventListener("click", closeDetailFromUser);
  node("closeStage").addEventListener("click", () => dialogNode("stageDialog").close());
  function clearCallDraft() {
    if (!callDraft) return;
    callDraft = null;
    paintPaneDoc(null);
    node("leadPaneTabs").querySelector<HTMLButtonElement>('[data-pane-tab="details"]')?.click();
  }
  function retireLeadDetail() {
    clearCallDraft();
    const closedId = state.detailId;
    const closedMode = detailMode;
    const closedTrigger = state.trigger;
    detailMode = null;
    delete node("leadDetail").dataset.view;
    delete doc.body.dataset.leadView;
    clearGuidance();
    disposeLeadSinceLastVisit();
    ++state.detailEpoch;
    if (state.detailId) state.resumeDetail = null;
    state.detailId = null;
    state.detail = null;
    if (closedId && !closingSilently && closedMode !== "page") {
      reopenLastRecord?.remember({ id: closedId, trigger: closedTrigger }, "leads");
    }
    if (!closingSilently && !closingFromPopstate && parseLeadRoute(win.location.search)) {
      setLeadUrl(null, null, { replace: true });
    }
    closingFromPopstate = false;
  }

  for (const id of ["leadDetail", "stageDialog"])
    onDialogClosed(dialogNode(id), () => {
      if (id === "leadDetail" && switchingDialog) return;
      if (id === "stageDialog") {
        ++state.reviewEpoch;
        state.reviewTarget = null;
        state.proposal = null;
      } else {
        if (detailMode !== "page" && node("leadDetail").classList.contains("v2-pane")) settleBoard();
        retireLeadDetail();
        node("leadPaneToggle").setAttribute("aria-pressed", "false");
      }
      paintCommandFeedback();
      reopenLastRecord?.refresh();
      if (!dialogNode("leadDetail").open && !dialogNode("stageDialog").open) {
        selectDocRecord("lead", null);
        pageDocContext?.release("getLeadDetail");
        if (doc.activeElement === doc.body || node(id).contains(doc.activeElement)) restoreFocus(state.trigger);
      }
    });
  const onNonModalEscape = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.key !== "Escape") return;
    const dialog = dialogNode("leadDetail");
    if (
      !dialog.open ||
      dialog.matches(":modal") ||
      dialogNode("stageDialog").open ||
      doc.querySelector("dialog:modal") ||
      board.dataset.quickMenuOpen
    )
      return;
    event.preventDefault();
    closeDetailFromUser();
  };
  doc.addEventListener("keydown", onNonModalEscape);
  const onPopstate = async () => {
    const view = leadView(new URLSearchParams(win.location.search).get("view"));
    if (view !== state.view) {
      state.view = view;
      render();
    }
    const nextGroup = routeGroup();
    if (nextGroup !== group) await loadGroup(nextGroup);
    const route = parseLeadRoute(win.location.search);
    if (!route) {
      if (dialogNode("leadDetail").open) {
        closingFromPopstate = true;
        dialogNode("leadDetail").close();
      }
      return;
    }
    if (
      state.identityReady &&
      (route.id !== state.detailId || route.mode !== detailMode || !dialogNode("leadDetail").open)
    ) {
      void readDetail(route.id, { viewMode: route.mode, allowMissing: true });
    }
  };
  win.addEventListener("popstate", onPopstate);
  node("stageQuestions").addEventListener("input", () => {
    const draft = captureReviewDraft();
    if (draft?.question) reviewAnswer(draft.actor, draft.id, draft.target, draft.undoEventId).write(draft.answer);
  });
  const stageForm = nodeAs("stageForm", win.HTMLFormElement);
  stageForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (state.pending) {
      void executePending();
      return;
    }
    const p = state.proposal;
    if (!p || p.actor !== state.actor || buttonNode("saveStage").disabled) return;
    const answer = String(new win.FormData(stageForm).get("answer") || "").trim();
    if (p.review.question && !answer) return;
    const undone = p.undoEventId ? undoReview(p.lead, answer) : null;
    if (p.undoEventId && !undone) throw new TypeError("Undo review unavailable");
    void command({
      kind: "stage",
      lead: p.lead,
      stage: p.target,
      review: undone
        ? undone.stage_review
        : {
            reason: p.review.reason || answer,
            evidence_ids: p.review.evidence.map((entry) => entry.id),
            ...(answer ? { human_quote: answer } : {}),
          },
    });
  });
  function clickLeadAction(action: HTMLElement) {
    if (action.hasAttribute("data-undo")) {
      const lead = state.detail,
        review = lead && undoReview(lead);
      if (lead && review) void openReview(lead.id, review.stage, { undoEventId: review.stage_review.undo_event_id });
      return;
    }
    if (action.hasAttribute("data-link")) {
      const lead = state.detail;
      if (lead) void command({ kind: "link", lead, clientId: action.dataset.clientId });
      return;
    }
    if (action.hasAttribute("data-claim")) {
      const lead = node("leadDetail").contains(action) ? state.detail : leadById(action.dataset.claim);
      if (lead) void command({ kind: "claim", lead });
    }
  }

  function clickLead(event: Event) {
    const target = event.target;
    if (!(target instanceof win.Element)) return;
    if (target.closest<HTMLElement>(".directory-select")) return;
    const notFit = target.closest<HTMLElement>("[data-not-fit]");
    if (notFit) {
      if (!(notFit instanceof win.HTMLButtonElement && notFit.disabled))
        void openReview(notFit.dataset.notFit, "archived");
      return;
    }
    const expand = target.closest<HTMLElement>("[data-expand-stage]");
    if (expand) {
      const key = String(expand.dataset.expandStage);
      const expanding = !expandedStages.has(key);
      if (expanding) expandedStages.add(key);
      else expandedStages.delete(key);
      render();
      if (expanding) {
        node("leadBoard")
          .querySelector<HTMLElement>(`#leads-${key} > li:nth-child(${LANE_LIMIT + 1}) [data-open]`)
          ?.focus();
      }
      return;
    }
    const reachOut = target.closest<HTMLElement>("[data-reach-out]");
    if (reachOut) {
      void openOutreach(reachOut.dataset.reachOut);
      return;
    }
    const action =
      target.closest<HTMLElement>("[data-undo]") ||
      target.closest<HTMLElement>("[data-link]") ||
      target.closest<HTMLElement>("[data-claim]");
    if (action) {
      clickLeadAction(action);
      return;
    }
    const card = target.closest<HTMLElement>("[data-lead-id]");
    if (card)
      void readDetail(String(card.dataset.leadId), {
        viewMode: "beside",
        updateUrl: true,
        trigger: card.querySelector("[data-open]"),
      });
  }
  node("detailBody").addEventListener("click", clickLead);
  node("leadPaneActions").addEventListener("click", clickLead);
  const quickMenuStatus = doc.createElement("p");
  quickMenuStatus.setAttribute("role", "status");
  quickMenuStatus.hidden = true;
  board.before(quickMenuStatus);
  const unbindQuickMenu = bindCardQuickMenu(board, {
    card: "[data-lead-id]",
    exclude: ".directory-select, [data-claim]",
    rowLink: "[data-open]",
    name: (card) => leadTitle(leadById(card.dataset.leadId) ?? {}),
    focusTarget: (card) => card.querySelector<HTMLElement>("[data-open]"),
    actions: (card) => {
      const control = card.querySelector<HTMLElement>("[data-open]");
      if (!control) return [];
      const id = String(card.dataset.leadId);
      const actions = [
        {
          label: "Open beside",
          control,
          run: () => {
            void readDetail(id, { viewMode: "beside", allowMissing: true, updateUrl: true, trigger: control });
          },
        },
        {
          label: "Open as page",
          control,
          run: () => {
            void readDetail(id, { viewMode: "page", allowMissing: true, updateUrl: true, trigger: control });
          },
        },
        {
          label: "Copy link",
          control,
          run: async () => {
            quickMenuStatus.hidden = false;
            quickMenuStatus.textContent = "";
            try {
              await win.navigator.clipboard.writeText(leadLink(id));
              quickMenuStatus.textContent = "Link copied";
            } catch {
              quickMenuStatus.textContent = "Could not copy link.";
            }
          },
        },
      ];
      if (state.identityReady && !state.pending && !state.writing && hasLeadVersion(leadById(id))) {
        actions.push({ label: "Move phase", control, run: () => readDetail(id, { focusStage: true }) });
      }
      return actions;
    },
  });
  board.addEventListener("click", clickLead);
  board.addEventListener("keydown", (event) => {
    const target = event.target;
    if (!(target instanceof win.Element)) return;
    if (target.closest<HTMLElement>("button:not([data-open]), .directory-select")) return;
    const card = target.closest<HTMLElement>("[data-lead-id]");
    if (!card) return;
    if (event.altKey && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
      event.preventDefault();
      const lead = leadById(card.dataset.leadId);
      const index = LANE_STAGES.findIndex(([key]) => key === (lead ? normalizedStage(lead) : undefined));
      const next = index < 0 ? null : LANE_STAGES[index + (event.key === "ArrowRight" ? 1 : -1)];
      if (next && lead) void openReview(lead.id, next[0]);
    }
  });
  board.addEventListener("dragstart", (event) => {
    const target = event.target;
    if (!(target instanceof win.Element)) return;
    const card = target.closest<HTMLElement>("[data-lead-id][draggable='true']");
    if (!card || state.pending || target.closest<HTMLElement>(".directory-select")) {
      event.preventDefault();
      return;
    }
    state.drag = String(card.dataset.leadId);
    event.dataTransfer?.setData("text/plain", state.drag);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
    card.setAttribute("aria-grabbed", "true");
  });
  board.addEventListener("dragover", (event) => {
    const target = event.target;
    if (!(target instanceof win.Element)) return;
    const column = target.closest<HTMLElement>(".stage-column[data-stage]");
    if (column && state.drag) {
      event.preventDefault();
      column.dataset.dropActive = "true";
    }
  });
  board.addEventListener("dragleave", (event) => {
    const target = event.target;
    if (!(target instanceof win.Element)) return;
    const column = target.closest<HTMLElement>(".stage-column[data-stage]");
    const related = event.relatedTarget;
    if (column && !(related instanceof win.Node && column.contains(related))) delete column.dataset.dropActive;
  });
  board.addEventListener("drop", (event) => {
    event.preventDefault();
    const target = event.target;
    if (!(target instanceof win.Element)) return;
    const column = target.closest<HTMLElement>(".stage-column[data-stage]");
    if (column && state.drag) void openReview(state.drag, column.dataset.stage);
    state.drag = null;
  });
  board.addEventListener("dragend", () => {
    state.drag = null;
    render();
  });
  const retireDetail = () => {
    clearGuidance();
    ++state.detailEpoch;
  };
  win.addEventListener("pagehide", retireDetail);
  render();
  let disposed = false;
  // The map loads on its first opening and is kept; later clicks only show or hide it.
  let territoryLoaded = false;
  const coverageRoot = el("div", null);
  coverageRoot.hidden = true;
  node("territoryMap").after(coverageRoot);
  const coverage = mountTerritoryCoverage(coverageRoot, sessionFetch, () => ({
    market: String(selectNode("marketFilter").value.split(",")[0]),
    specialty: selectNode("specialtyFilter").value,
  }));
  function showTerritoryMap(open: boolean) {
    const button = node("showTerritory");
    button.setAttribute("aria-expanded", String(open));
    button.textContent = open ? "Hide territory" : "Show territory";
    node("territoryMap").hidden = !open;
    coverageRoot.hidden = !open;
    if (!open) coverage.close();
  }
  node("showTerritory").addEventListener("click", async () => {
    const button = buttonNode("showTerritory"),
      root = node("territoryMap");
    if (disposed || button.disabled) return;
    if (territoryLoaded) {
      const open = root.hidden !== false;
      showTerritoryMap(open);
      // A map drawn while hidden has no size, so it measures again on showing.
      if (open) state.map?.resize();
      return;
    }
    button.disabled = true;
    button.textContent = "Loading territory…";
    button.setAttribute("aria-expanded", "true");
    root.hidden = false;
    try {
      const map = await mapFactory(root, readDetail, { describeLead: (id) => leadTitle(leadById(id) || {}) });
      if (disposed) {
        map?.dispose();
        return;
      }
      state.map = map;
      if (!state.drag) render();
    } catch {
      if (disposed) return;
      root.replaceChildren(
        fragment(el("p", { class: "empty", role: "status" }, "Map unavailable. Use the Market filter to find leads.")),
      );
    }
    territoryLoaded = true;
    button.disabled = false;
    showTerritoryMap(true);
    if (params.get("coverage") === "1") coverage.open();
  });
  function suspendPrivateView() {
    coverage.close();
    inquiries.clear();
    emailAcknowledgements.clear();
    outreachKeys.clear();
    outreach = null;
    clearQuiet();
    pageDocContext?.clear();
    if (state.reviewTarget && dialogNode("stageDialog").open) state.resumeReview = captureReviewDraft();
    if (state.detailId && dialogNode("leadDetail").open && !state.resumeDetail)
      state.resumeDetail = {
        historyTails: Object.fromEntries(historyKinds.map((kind) => [kind, historyTail(state.detail, kind)])),
        actor: state.actor,
        id: state.detailId,
        scroll: paneBody().scrollTop,
        expanded: [...node("detailBody").querySelectorAll<HTMLElement>("details[open]")].map(
          (open) => open.dataset.entryKey,
        ),
      };
    clearGuidance();
    ++state.epoch;
    ++state.detailEpoch;
    ++state.reviewEpoch;
    state.identityReady = false;
    state.selectedId = null;
    state.board = null;
    state.detail = null;
    state.detailId = null;
    state.proposal = null;
    state.reviewTarget = null;
    state.trigger = null;
    state.drag = null;
    closeDetailSilently();
    dialogNode("stageDialog").close();
    for (const id of [
      "detailTitle",
      "detailBody",
      "stageTitle",
      "stageContext",
      "stageQuestions",
      "stageError",
      "moveAnnouncement",
    ])
      node(id).replaceChildren();
    render();
  }
  function invalidatePrivateView() {
    reopenLastRecord?.clear();
    clearSelection();
    suspendPrivateView();
  }
  win.addEventListener("doctorcre-session-invalidated", invalidatePrivateView);
  const shouldRefresh = () => !state.writing && !state.drag;
  const liveRefresh = mountLiveRefresh({
    document: doc,
    subscribe: subscribeLive,
    keys: ["leads"],
    shouldRefresh,
    refresh: async () => {
      if (shouldRefresh() && (await refresh()) === false) throw new Error("Lead board read failed");
    },
  });
  const auto = mountAutoRefresh({
    document: doc,
    window: win,
    refresh: liveRefresh.refresh,
    shouldRefresh,
    periodic: false,
    onResume: () => {
      suspendPrivateView();
      liveRefresh.invalidate();
    },
  });
  const resume = () => {
    if (doc.visibilityState === "hidden") {
      clearQuiet();
      clearResearch();
      pageDocContext?.clear();
      state.identityReady = false;
      ++state.epoch;
      ++state.detailEpoch;
      ++state.reviewEpoch;
      render();
    }
  };
  // eslint-disable-next-line no-restricted-syntax -- Hidden-state events only clear lead identity, document context, and drag state; they perform no HTTP reads.
  doc.addEventListener("visibilitychange", resume);
  void auto.refresh();
  if (params.get("coverage") === "1") node("showTerritory").click();
  return {
    state,
    refresh,
    openReview,
    readDetail,
    dispose() {
      if (disposed) return;
      disposed = true;
      invalidatePrivateView();
      coverage.dispose();
      coverageRoot.remove();
      inquiries.dispose();
      disposeLeadSinceLastVisit();
      reopenLastRecord?.dispose();
      unbindQuickMenu();
      liveRefresh.dispose();
      auto.dispose();
      phoneLeads?.removeEventListener("change", onPhoneChange);
      doc.removeEventListener("keydown", onNonModalEscape);
      win.removeEventListener("popstate", onPopstate);
      win.removeEventListener("doctorcre-session-invalidated", disposeLeadSinceLastVisit);
      win.removeEventListener("doctorcre-session-invalidated", invalidatePrivateView);
      state.map?.dispose();
      win.removeEventListener("pagehide", retireDetail);
      doc.removeEventListener("visibilitychange", resume);
    },
  };
}

const isText = (value: unknown): value is string => typeof value === "string" && Boolean(value);
const isTextFilter = (key: string | undefined): key is TextFilterKey =>
  key === "reachability" ||
  key === "search" ||
  key === "owner" ||
  key === "stage" ||
  key === "market" ||
  key === "specialty";

if (typeof document !== "undefined" && document.getElementById("leadBoard")) mountLeadsWorkspace();
