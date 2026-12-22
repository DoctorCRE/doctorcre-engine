import type { mountNationalAccountRollup } from "../client-deals.tsx";
import { mountDealDate } from "../deal-overview-side.ts";
import { type AgendaProps, mountDealRoomAgenda } from "../deal-room-agenda.tsx";
import { mountDealRoomBoard } from "../deal-room-board.tsx";
import { type DealRoomForm, mountDealRoomForm } from "../deal-room-forms.tsx";
import { mountLiveRefresh } from "../live-channel.ts";
import { nameMatchDetails } from "../name-match.ts";
import { bindNoteBullets } from "../note-bullets.ts";
import { updatedLabel } from "./auto-refresh.ts";
import {
  type BoardRow,
  type BoardSnapshot,
  type BoardStatus,
  batchTouchesBoard,
  type ChangePollOutcome,
  createBoardSync,
  HEALTH,
  resolveCurrentRow,
  SYNC_STATES,
} from "./board-sync.ts";
import { dealsSaveToEngine, deploymentIdentity, resolveDealroomBoot } from "./boot-mode.ts";
import { businessDay } from "./business-date.ts";
import { daysBetween, toDay } from "./calendar-model.ts";
import { CALL_MODE_HEADER, CALL_MODE_URL, createCallMode } from "./call-mode.ts";
import {
  type ChangeReceipt,
  createFeedProgress,
  type FeedProgress,
  fieldLabel,
  ingestChangeEvents,
  observeChangeBatch,
  parkingReasonLabel,
  performUndo,
  REVERTIBLE_FIELDS,
  readableValue,
  receiptsAnnouncement,
  receiptsSignature,
  receiptViews,
  type UndoEntry,
} from "./change-receipts.ts";
import { ACTOR_LABEL, createClient, PHASES, phaseLabel } from "./client.ts";
import {
  beginCommand,
  type CommandOutcome,
  type CommandRequest,
  type CommandState,
  classifyCommandOutcome,
  commandMessage,
  pendingCommand,
  performCommand,
  settleCommand,
} from "./command-feedback.ts";
import {
  dealDueDate,
  dealItemRows,
  dealLastCaption,
  dealNextCaption,
  type ItemDeal,
  renderEndedDealList,
} from "./deal-items.ts";
import { attentionReason, requireReviewReceipt } from "./deal-review-model.ts";
import { onDialogClosed } from "./dialog-lifecycle.ts";
import { publishDocRead, selectDocRecord, setDocFilters } from "./doc-context.ts";
import {
  type CellBase,
  cellKey,
  fieldWriteMessage,
  nextCellBase,
  performFieldWrite,
  prepareAutomaticPhaseUndo,
  unresolvedFieldWrites,
} from "./field-write-reconciliation.ts";
import { dealTypeLabel, fetchRead } from "./live-client.ts";
import { type DealActionRow, dealStepVersion, nationalMarketLabel, partnerDealStep } from "./local-deals-model.ts";
import { domChildren as childNodes, type DomChild, domElements, paintChangedChildren } from "./navigation.ts";
import { boardColumnLabel, CLOSED_SLUG, columnByValue, groupByColumn } from "./pipeline-model.ts";
import { createPostCallClient } from "./post-call-review-client.ts";
import { createRetainedCommands } from "./retained-commands.ts";
import { showToast } from "./toast.ts";
import { todayMove } from "./today-moves.ts";
import { TOUCH_LAYOUT } from "./touch-layout.ts";
import { uuidv4 } from "./uuid.ts";
import { mountVisibilityPoll } from "./visibility-poll.ts";
import { formatCalendarDate } from "./visual-system.ts";
import { type WorkCardNodeElement, workCardNode } from "./work-card.ts";

type DealRecord = BoardRow &
  ItemDeal & {
    id: string;
    name: string;
    phase: string;
    owner?: string | null;
    type?: string | null;
    market?: string | null;
    market_agent?: string | null;
    segment?: string | null;
    next_step?: string | null;
    next_date?: string | null;
    last_touch?: string | null;
    last_review_at?: string | null;
    operating_state?: string;
    parking_reason?: string | null;
    parking_note?: string | null;
    parked_at?: string | null;
    parked_by?: string | null;
    workspace_kind?: string;
    account_client_id?: string | null;
    account_name?: string | null;
    client_name?: string | null;
    invoiced_on?: string | null;
    seen?: number;
    version?: number;
    base_version?: number;
    client_version?: number;
    field_base?: Record<string, CellBase>;
    attention?: { reason?: unknown } | null | undefined;
  };

type AccountSummary = {
  account_client_id: string;
  account_client_ref?: string | null;
  account_name?: string | null;
  account_owner?: string | null;
  base_version?: number;
  version?: number;
  client_version?: number;
  open_deals?: number;
  attention_deals?: number;
  overdue_deals?: number;
  stale_deals?: number;
  parked_deals?: number;
  last_review_at?: string | null;
  next_action?: DealRecord | undefined;
};

type PresenceLease = {
  deal_id: string;
  actor: string;
  field: string;
  expires_at: string;
};

type CaptureSession = {
  state: string;
};

type ConfirmProposal = {
  id: string;
  label: string;
};

type ReviewState = {
  sessionId: string;
  deals: DealRecord[];
  index: number;
  reviewed: number;
  skipped: number;
  title: string;
  advancing?: boolean;
};

type FormDraftConflict = {
  current: unknown;
  message: string;
};

type FormDraft = {
  values: Record<string, string>;
  reviewed?: unknown;
  conflict?: FormDraftConflict;
};

type NationalCandidate = {
  id: string;
  name: string;
  is_national_account?: boolean;
  unavailable?: boolean;
  [field: string]: unknown;
};

type NationalConfirmation = {
  request: CommandRequest;
  candidates: NationalCandidate[];
  hint?: string | undefined;
};

type NextStepRequest = {
  deal: string;
  text: string;
  next_date: string | null;
  idempotency_key: string;
  base_version?: number;
  seen_change_id?: number;
  seen_current_step?: unknown;
};

type OperatingStatePatch = { state: "active" } | { state: "parked"; reason: string; note: string | null };

type ConflictSide = {
  actor: string;
  value: unknown;
};

type FieldConflict = {
  conflict_id: string;
  field: string;
  a: ConflictSide;
  b: ConflictSide;
};

type DealRoomBoardResult = Omit<BoardSnapshot, "deals"> & {
  next_deal_saves?: boolean;
  board_from_engine?: boolean;
  actor?: string;
  deals?: DealRecord[];
  accounts?: AccountSummary[];
  closed_deals?: DealRecord[];
};

type ChangeEvent = {
  id: string;
  recorded_at?: string | null;
  actor?: string | null;
  verb?: string | null;
  subject_type?: string | null;
  subject_id: string;
  field?: string | null;
  old_value?: unknown;
  new_value?: unknown;
};

type DealRoomClientLike = {
  selfActor?: string | null;
  changeFeedEnabled?: boolean;
  getBoard(args?: Record<string, unknown>): Promise<DealRoomBoardResult>;
  getChanges(cursor: string | null): Promise<{
    events?: ChangeEvent[];
    presence?: PresenceLease[];
    capture_sessions?: CaptureSession[];
    cursor?: string | null;
  }>;
  getDeal(dealId: string): Promise<{
    deal?: DealRecord;
    next_actions?: readonly DealActionRow[] | null | undefined;
    [field: string]: unknown;
  }>;
  patchDealField(request: CommandRequest): Promise<unknown>;
  revertDealField(request: CommandRequest): Promise<unknown>;
  setNextStep(request: NextStepRequest): Promise<unknown>;
  resolveConflict(request: { conflict_id: string; winner: string; idempotency_key: string }): Promise<unknown>;
  getPendingConfirms?(): Promise<{ proposals?: ConfirmProposal[] }>;
  searchPeople(query: string, signal?: AbortSignal): Promise<[string, string][]>;
  getMarketDealChoices(accountId: string): Promise<{ markets: [string, string][]; locations: [string, string][] }>;
  setMarketAgent(request: CommandRequest): Promise<Record<string, unknown>>;
  createNationalAccount(request: CommandRequest): Promise<Record<string, unknown>>;
  createNationalMarketDeal(request: CommandRequest): Promise<Record<string, unknown>>;
  setNationalAccountOwner(request: CommandRequest): Promise<Record<string, unknown>>;
  startReview(request: CommandRequest): Promise<Record<string, unknown>>;
  reviewDeal(request: CommandRequest): Promise<Record<string, unknown>>;
  endReview(request: CommandRequest): Promise<Record<string, unknown>>;
  resolveConfirm(request: CommandRequest): Promise<Record<string, unknown>>;
  undoAutomaticPhaseMove(request: {
    deal: string;
    event_id: string;
    seen_change_id: number;
    idempotency_key: string;
  }): Promise<unknown>;
  undoInvoiceClose(request: {
    deal: string;
    invoice_id: string;
    seen_change_id: number;
    idempotency_key: string;
  }): Promise<unknown>;
  getCallContext(args: { deal_ids: string[] }): Promise<unknown>;
  resolvePostCallCandidate(args: { candidate_id: string; accept: boolean; idempotency_key: string }): Promise<unknown>;
  readCallOutcomes(): Promise<unknown>;
  undoCallChange(args: { candidate_id: string }): Promise<unknown>;
  reviewCallOutcome(args: { session_id: string }): Promise<unknown>;
  [method: string]: unknown;
};

type CallModeUi = ReturnType<typeof createCallMode>;
type BoardSyncHandle = ReturnType<typeof createBoardSync>;
type RetainedCommandsHandle = ReturnType<typeof createRetainedCommands<string | null>>;
type AccountRollupHandle = ReturnType<typeof mountNationalAccountRollup>;
type DealRoomBoardHandle = ReturnType<typeof mountDealRoomBoard>;
type DealRoomFormHandle = ReturnType<typeof mountDealRoomForm>;
type DealRoomAgendaHandle = ReturnType<typeof mountDealRoomAgenda>;
type DealDateHandle = ReturnType<typeof mountDealDate>;

type FieldWriteResult = Awaited<ReturnType<typeof performFieldWrite>>;

type FormControlElement = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

type AppState = {
  client: DealRoomClientLike | null;
  selfActor: string | null;
  deals: Map<string, DealRecord>;
  accounts: AccountSummary[];
  closedDeals: DealRecord[] | null;
  accountView: "open" | "closed" | "locations";
  boardSync: BoardSyncHandle | null;
  boardSnapshot: number;
  mode: "fixture" | "live";
  accountId: string | null;
  filter: string;
  query: string;
  changed: Set<string>;
  fieldBase: Map<string, CellBase>;
  fieldWrites: CommandState;
  nextStepRequests: Map<string, NextStepRequest>;
  nextStepInFlight: Set<string>;
  nationalCreations: CommandState;
  nationalConfirmations: Record<string, NationalConfirmation>;
  presence: PresenceLease[];
  captureSessions: CaptureSession[];
  confirms: ConfirmProposal[];
  confirmError?: "denied" | "unavailable" | null;
  review: ReviewState | null;
  receipts: ChangeReceipt[];
  undo: Record<string, UndoEntry>;
  feed: FeedProgress;
  receiptSignature: string | null;
  receiptFocus: string | null;
  receiptAnnounced: string[] | null;
  pendingSignature: string | null;
  callModeUi: CallModeUi | null;
  nextDealSaves?: boolean;
  boardFromEngine?: boolean;
  accessDenied?: boolean;
  commands?: RetainedCommandsHandle;
  formDrafts?: Map<string, FormDraft>;
};

const { el } = domElements();
const state: AppState = {
  client: null,
  selfActor: null,
  deals: new Map(),
  accounts: [],
  closedDeals: null,
  accountView: "open",
  // Every displayed value comes from a board snapshot this coordinator applied;
  // the changes feed drives receipts, presence and capture, and asks for a new
  // snapshot, but never writes a value. See board-sync.ts.
  boardSync: null,
  // Which applied snapshot is on screen; the account's locations read again on each new one.
  boardSnapshot: 0,
  mode: "fixture",
  accountId: null,
  filter: "active",
  query: "",
  changed: new Set(),
  // Per cell, the newest event this session has SEEN for it — `{id, recorded_at}`
  // — which is the base its next write will send. THREE sources and one rule:
  // the authoritative board read, which now carries each editable cell's latest
  // committed event beside its value; the changes feed; and the answer to a write
  // this board made. All of them go through noteCellBase, which only ever moves a
  // base forward, so a read that was already open when a write was confirmed
  // cannot walk it back onto the event that write superseded.
  //
  // A cell with no history has no entry, and its write correctly sends null —
  // which the record layer reads as "any prior event conflicts", and on a cell
  // with no prior event that is simply no conflict. Nothing here is invented: an
  // absent base is absent, never a guess.
  fieldBase: new Map(),
  // One entry per edited cell, and only while its write is unanswered: the
  // request as it was sent — value, base and idempotency key — so a retry is the
  // SAME operation and not a second one. Never a value store; the board's values
  // come from a snapshot. See field-write-reconciliation.ts.
  fieldWrites: {},
  nextStepRequests: new Map(),
  nextStepInFlight: new Set(),
  nationalCreations: {},
  nationalConfirmations: {},
  presence: [],
  captureSessions: [],
  confirms: [],
  review: null,
  // Recent changes are session memory only: bounded, never stored, and never
  // a substitute for the deal's own Change history. The feed cursor starts at
  // the beginning of the log, so nothing is shown until it reaches the present.
  receipts: [],
  undo: {},
  feed: createFeedProgress(),
  receiptSignature: null,
  receiptFocus: null,
  receiptAnnounced: null,
  // What the unconfirmed-changes bar last drew, so a poll does not rewrite it —
  // a render memo, exactly like receiptSignature. The operations themselves live
  // in fieldWrites and nowhere else.
  pendingSignature: null,
  // The Call Mode controller (src/ui/js/call-mode.ts) owns every piece of call state.
  callModeUi: null,
};

function $<T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document): T | null {
  // Known DOM control selectors narrow to their concrete HTML element type.
  return root.querySelector(selector) as T | null;
}
function $$<T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document): T[] {
  // Known DOM control selectors narrow to their concrete HTML element array type.
  return [...root.querySelectorAll(selector)] as T[];
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
function errorProp(error: unknown, key: string): unknown {
  return isRecord(error) ? Reflect.get(error, key) : undefined;
}
function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  const message = errorProp(error, "message");
  return typeof message === "string" ? message : String(error);
}
function requireClient(): DealRoomClientLike {
  if (!state.client) throw new Error("Deal Room client is not initialized.");
  return state.client;
}
function requireBoardSync(): BoardSyncHandle {
  if (!state.boardSync) throw new Error("Board sync coordinator is not initialized.");
  return state.boardSync;
}

const today = () => new Date(new Date().toDateString());
const engineToday = () => (state.boardFromEngine ? businessDay() : undefined);
const actorName = (slug: string | null | undefined) => (slug ? ACTOR_LABEL[slug] || slug : "Unassigned");
const account = () => state.accounts.find((item) => item.account_client_id === state.accountId) || null;
const automaticPhase = prepareAutomaticPhaseUndo({
  state: {
    get nextDealSaves() {
      return Boolean(state.nextDealSaves);
    },
    get selfActor() {
      return state.selfActor;
    },
    get client() {
      return state.client;
    },
    get boardSync() {
      return state.boardSync;
    },
  },
  // prepareAutomaticPhaseUndo threads its own Record<string, unknown> command state to performCommand.
  performCommand: performCommand as unknown as Parameters<typeof prepareAutomaticPhaseUndo>[0]["performCommand"],
  newKey: uuidv4,
  render: renderBoardOnly,
  report: (message) => showToast(message),
  refreshedMessage: "The row was refreshed.",
  refreshDetail: async () => false,
  renderDetail: () => {},
});

function daysFromNow(value: string | null | undefined, centralToday?: string): number | null {
  if (!value) return null;
  if (centralToday) {
    const day = toDay(value);
    return day ? daysBetween(centralToday, day) : null;
  }
  const baseline = today();
  baseline.setHours(12);
  return Math.round((new Date(`${value}T12:00:00`).getTime() - baseline.getTime()) / 864e5);
}

function dateLabel(value: string | null | undefined, centralToday?: string): string {
  if (!value) return "Not set";
  if (centralToday) {
    const due = dealDueDate(value, centralToday);
    return due ? `Due ${due.date}${due.late ? ` · ${due.late}` : ""}` : "Not set";
  }
  const days = daysFromNow(value);
  const date = new Date(`${value}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  if (days !== null && days < 0) return `${date} · ${Math.abs(days)}d overdue`;
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  return `${date} · ${days}d`;
}

function relative(value: string | null | undefined): string {
  if (!value) return "not captured";
  const days = Math.round((Date.now() - new Date(value).getTime()) / 864e5);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return `${days} days ago`;
}

function isStale(deal: DealRecord): boolean {
  if (!deal.last_touch) return true;
  return (Date.now() - new Date(`${deal.last_touch}T12:00:00`).getTime()) / 864e5 >= 14;
}

function reasonFor(deal: DealRecord): string {
  if (deal.operating_state === "parked") return parkingReasonLabel(deal.parking_reason);
  const days = daysFromNow(deal.next_date, engineToday());
  const attention = attentionReason(deal);
  if (attention) return attention;
  if (days !== null && days < 0) return `${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"} overdue`;
  if (!deal.next_step) return "No next step";
  if (isStale(deal)) return deal.last_touch ? `Gone quiet ${relative(deal.last_touch)}` : "No recent touch captured";
  if (!deal.market_agent && deal.workspace_kind === "national_account") return "Market agent unassigned";
  return `Ready for review · ${phaseLabel(deal.phase)}`;
}

function priority(deal: DealRecord): number {
  const days = daysFromNow(deal.next_date, engineToday());
  return (
    (attentionReason(deal) ? 10000 : 0) +
    (days !== null && days < 0 ? 7000 + Math.abs(days) : 0) +
    (!deal.next_step ? 4000 : 0) +
    (isStale(deal) ? 2000 : 0) +
    (deal.workspace_kind === "national_account" && !deal.market_agent ? 1000 : 0)
  );
}

function syncLabel(status: BoardStatus): string {
  if (status.state === SYNC_STATES.OFFLINE) return "Offline";
  if (status.state === SYNC_STATES.ERROR) return "Board view error";
  if (status.state === SYNC_STATES.RECONNECTING) return "Reconnecting";
  if (status.feed_health === HEALTH.FAILED) return "Activity temporarily unavailable";
  return status.state === SYNC_STATES.READY ? "" : "Syncing…";
}

function setSync(status: BoardStatus): void {
  const badge = $("#syncStatus");
  const label = syncLabel(status);
  if (badge) {
    badge.classList.toggle(
      "offline",
      status.state === SYNC_STATES.OFFLINE ||
        status.state === SYNC_STATES.RECONNECTING ||
        status.state === SYNC_STATES.ERROR,
    );
    if (badge.textContent !== label) badge.textContent = label;
    badge.hidden = !label;
  }
  const stamp = $<HTMLTimeElement>("#nationalUpdated");
  if (!stamp) return;
  stamp.hidden = !status.last_read_at;
  if (status.last_read_at) {
    stamp.dateTime = new Date(status.last_read_at).toISOString();
    stamp.textContent = updatedLabel(status.last_read_at);
  }
}

/**
 * A failed read leaves the previous values on screen and says so in the badge —
 * except on the very first load, where there is nothing to leave: an empty
 * board would read as "no deals", which is a different claim from "the
 * board could not be read", so that one is raised.
 */
async function loadHome(): Promise<void> {
  const sync = requireBoardSync();
  const outcome = await sync.refreshBoard({ reason: "load-home" });
  if (!outcome.applied && sync.status().snapshots === 0) {
    throw outcome.error || new Error("The board did not answer.");
  }
  await pollOnce(true);
  render();
}

function applyBoardSnapshot(home: DealRoomBoardResult): void {
  if (state.accessDenied) return;
  const previousActor = state.selfActor;
  const previousSaveSwitch = Boolean(state.nextDealSaves);
  state.nextDealSaves = home.next_deal_saves === true;
  state.boardFromEngine = home.board_from_engine === true;
  state.selfActor = home.actor || state.client?.selfActor || state.selfActor;
  if (previousActor !== state.selfActor || previousSaveSwitch !== state.nextDealSaves) automaticPhase.clear();
  state.deals = new Map(
    (home.deals || []).map((deal): [string, DealRecord] => [
      deal.id,
      {
        ...deal,
        workspace_kind:
          typeof deal.workspace_kind === "string" && deal.workspace_kind
            ? deal.workspace_kind
            : deal.account_client_id
              ? "national_account"
              : "team",
      },
    ]),
  );
  // The base for each editable cell, from the same read as the values — so the
  // FIRST edit of a session sends what the record layer actually holds instead
  // of nothing, which that layer reads as "any prior event conflicts".
  //
  // Through noteCellBase, which is forward-only, because a snapshot is not
  // always the newest thing this page knows: a read that was already open when a
  // write was confirmed carries that cell's OLDER base, and its value is being
  // held over on the row for the same reason. Taking it would walk this cell's
  // base backwards and make the next edit collide with our own committed one.
  for (const deal of state.deals.values()) {
    for (const [field, seen] of Object.entries(deal.field_base || {})) {
      noteCellBase(cellKey(deal.id, field), seen);
    }
  }
  state.accounts = home.accounts || [];
  for (const deal of state.deals.values()) if (!deal.last_review_at) state.changed.add(deal.id);
  const avatar = $("#selfAvatar");
  if (avatar) avatar.textContent = state.selfActor === "dell" ? "D" : state.selfActor === "joe" ? "J" : "?";
  document.dispatchEvent(new CustomEvent("doctorcre:partner", { detail: state.selfActor }));
}

function applyChangeBatch(batch: readonly ChangeEvent[], announce: boolean): void {
  for (const event of batch) {
    // The base for the NEXT write to this cell. It never rewrites a write that
    // is already out and unanswered: that request is a statement about what was
    // on screen when the person acted, and replay depends on it unchanged.
    if (event.field) noteCellBase(cellKey(event.subject_id, event.field), event);
    const deal = state.deals.get(event.subject_id);
    if (!deal) continue;
    if (!deal.last_review_at || String(event.recorded_at) > String(deal.last_review_at)) state.changed.add(deal.id);
    // NO VALUE IS TAKEN FROM AN EVENT. The feed is an ascending cursor over the
    // whole log, so an early page holds values that are months old; writing them
    // onto a deal put history back on the board. What an event does is mark the
    // record as changed, name the base for the next write, and — below — ask for
    // a fresh authoritative snapshot.
    if (announce && event.actor === state.selfActor && event.field && REVERTIBLE_FIELDS.includes(event.field)) {
      showToast(`${deal.name} updated`, { eventId: event.id });
    } else if (announce && event.actor !== state.selfActor && event.field) {
      showToast(`${actorName(event.actor)} updated ${deal.name}`);
    }
  }
}

async function pollOnce(initial = false, { force = false } = {}): Promise<void> {
  if (state.accessDenied) return;
  const sync = requireBoardSync();
  const outcome: ChangePollOutcome = await sync.pollChanges({ force });
  if (outcome.reason === "disabled" && (state.boardFromEngine || state.client?.changeFeedEnabled === false)) {
    if (state.client?.getPendingConfirms) await loadConfirms();
    return;
  }
  // Skipped (a poll was already open) or superseded (the answer stopped being
  // current before it arrived). Neither is news and neither moves the cursor.
  if (!outcome.applied) {
    if (outcome.reason === "read_failed") console.warn("Deal Room poll failed", outcome.error);
    return;
  }
  if (state.accessDenied) return;
  const result = isRecord(outcome.changes) ? outcome.changes : null;
  // Poll changes come from client.getChanges in this module's wire shape.
  state.presence = (Array.isArray(result?.presence) ? result.presence : []) as PresenceLease[];
  // Capture sessions come from client.getChanges in this module's wire shape.
  state.captureSessions = (Array.isArray(result?.capture_sessions) ? result.capture_sessions : []) as CaptureSession[];
  renderCaptureStatus();
  // Change events come from client.getChanges in this module's wire shape.
  const batch = (Array.isArray(result?.events) ? result.events : []) as ChangeEvent[];
  state.feed = observeChangeBatch(state.feed, batch);
  // Until the cursor reaches the present, these are pages of history, not
  // news: no toast announces them and the panel stays closed.
  const announce = !initial && state.feed.caught_up;
  applyChangeBatch(batch, announce);
  // News, not history: once the cursor is current, anything about a deal — including
  // one this board has never seen, which is what a new record looks like to an
  // empty board — is a reason to re-read the board. Requests coalesce into one
  // read, so a burst of partner edits costs one refresh, not one per event.
  if (!initial && state.feed.caught_up && batchTouchesBoard(batch)) void sync.requestRefresh("change-feed");
  // Same events, kept instead of discarded once the toast fades. No second
  // read: this is the batch the board just consumed.
  state.receipts = ingestChangeEvents(state.receipts, batch, {
    dealName: (dealId) => state.deals.get(dealId)?.name || null,
    actorLabel: actorName,
  });
  renderReceipts();
  if (state.client?.getPendingConfirms) await loadConfirms();
  if (!userIsEditing()) renderPreservingFocus(renderBoardOnly);
}

function userIsEditing(): boolean {
  return Boolean(document.querySelector("dialog[open]") || document.activeElement?.matches("input,textarea,select"));
}

function renderPreservingFocus(paint = render): void {
  const active = document.activeElement;
  const root = active?.closest("#accountGrid, #accountKanban, #emptyState, #closedDealsList");
  const attribute = ["data-account", "data-add-account", "data-open-deal", "data-clear-search"].find((key) =>
    active?.hasAttribute(key),
  );
  const value = attribute ? (active?.getAttribute(attribute) ?? null) : null;
  const selector = root && attribute && value !== null ? `#${root.id} [${attribute}="${CSS.escape(value)}"]` : null;
  paint();
  if (selector && document.activeElement === document.body) $(selector)?.focus({ preventScroll: true });
}

function workspaceDeals(): DealRecord[] {
  let deals = [...state.deals.values()];
  if (state.accountId) deals = deals.filter((deal) => deal.account_client_id === state.accountId);
  else if (!state.query) return [];
  if (state.query) {
    const query = state.query.toLowerCase();
    deals = deals.filter((deal) =>
      [
        deal.name,
        deal.client_name,
        deal.account_name,
        deal.market,
        deal.market_agent,
        deal.next_step,
        deal.segment,
      ].some((value) =>
        String(value || "")
          .toLowerCase()
          .includes(query),
      ),
    );
  }
  if (state.filter === "parked") deals = deals.filter((deal) => deal.operating_state === "parked");
  else deals = deals.filter((deal) => (deal.operating_state || "active") === "active");
  if (state.filter === "mine") deals = deals.filter((deal) => deal.owner === state.selfActor);
  if (state.filter === "attention") deals = deals.filter((deal) => attentionReason(deal) !== null);
  if (state.filter === "stale") deals = deals.filter(isStale);
  if (state.filter === "missing") deals = deals.filter((deal) => !deal.next_step);
  if (state.filter === "delta") deals = deals.filter((deal) => state.changed.has(deal.id));
  return deals.sort((a, b) => priority(b) - priority(a) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

function render(): void {
  renderChrome();
  renderAccounts();
  renderBoardOnly();
}

function renderChrome(): void {
  const dealFilter = $<HTMLSelectElement>("#dealFilter");
  if (dealFilter) dealFilter.value = state.filter;
  const selected = account();
  const isAccountHome = !state.accountId && !state.query;
  const open = accountView() === "open";
  const accountBack = $("#accountBack");
  if (accountBack) accountBack.hidden = !state.accountId;
  const title = $("#workspaceTitle");
  if (title) {
    title.textContent = selected?.account_name || (state.query ? "Search results" : "National Accounts");
    title.classList.toggle("repeats-page", isAccountHome);
  }
  const addButton = $("#stickyAddButton");
  if (addButton) addButton.hidden = !selected;
  const ownerButton = $("#ownerButton");
  if (ownerButton) {
    ownerButton.hidden = !selected;
    ownerButton.textContent = selected ? `Owned by ${actorName(selected.account_owner)}` : "";
  }
  renderAgendaView();
  const grid = $("#accountGrid");
  if (grid) grid.hidden = !isAccountHome;
  const views = $("#accountDealViews");
  if (views) views.hidden = !(state.boardFromEngine && selected);
  for (const button of $$("#accountDealViews button")) {
    button.setAttribute("aria-pressed", String(button.dataset.accountView === accountView()));
  }
  if (dealFilter) dealFilter.hidden = isAccountHome || !open;
  const searchWrap = $("#search")?.closest<HTMLElement>(".search-wrap");
  if (searchWrap) searchWrap.hidden = !open;
  const boardSection = $("#boardSection");
  if (boardSection) boardSection.hidden = isAccountHome;
}

const accountView = (): "open" | "closed" | "locations" =>
  state.accountId && state.boardFromEngine ? state.accountView : "open";

function linkedAccountView(params: URLSearchParams): "open" | "closed" | "locations" {
  const view = params.get("account_view");
  return view === "closed" || view === "locations" ? view : "open";
}

function openNationalAccount(id: string | null, view: "open" | "closed" | "locations" = "open"): void {
  state.accountId = id;
  resetClosedRead();
  setAccountDealView(view);
  const closedSearch = $<HTMLInputElement>("#closedSearch");
  if (closedSearch) closedSearch.value = "";
  state.query = "";
  const search = $<HTMLInputElement>("#search");
  if (search) search.value = "";
  render();
}

function linkedNationalAccount(params: URLSearchParams): string | null {
  const id = params.get("account");
  return id && state.accounts.some((item) => item.account_client_id === id) ? id : null;
}

function setAccountDealView(view: "open" | "closed" | "locations"): void {
  state.accountView = view;
  const url = new URL(location.href);
  url.searchParams.set("view", "national");
  if (state.accountId) url.searchParams.set("account", state.accountId);
  else url.searchParams.delete("account");
  if (view !== "open") url.searchParams.set("account_view", view);
  else url.searchParams.delete("account_view");
  history.replaceState(history.state, "", url);
  if (view === "closed") void readAccountClosedDeals();
}

const closedRead = { generation: 0, loading: false, inFlight: new Map<string, Promise<unknown>>() };

// A read from an earlier account visit never paints, even when the partner returns to that account.
function resetClosedRead(): void {
  closedRead.generation++;
  closedRead.loading = false;
  state.closedDeals = null;
}

// Only the newest read, for the account still open, paints.
async function readAccountClosedDeals(): Promise<void> {
  const accountId = state.accountId;
  const generation = ++closedRead.generation;
  closedRead.loading = Boolean(accountId);
  if (!accountId) return;
  // The client shares a same-account read still in flight, whose answer predates this change.
  const earlier = closedRead.inFlight.get(accountId);
  if (earlier) await earlier;
  const read = requireClient()
    .getBoard({ workspace: "national_account", account_client_id: accountId, include: "closed" })
    .then((board) => (Array.isArray(board.closed_deals) ? board.closed_deals : null))
    .catch((error: unknown) => {
      console.warn("Could not read the account's closed deals", { name: errorProp(error, "name") });
      return null;
    });
  closedRead.inFlight.set(accountId, read);
  const closed = await read;
  if (closedRead.inFlight.get(accountId) === read) closedRead.inFlight.delete(accountId);
  if (generation !== closedRead.generation || state.accountId !== accountId) return;
  closedRead.loading = false;
  state.closedDeals = closed;
  renderAccountDealCounts();
  if (accountView() === "closed") renderNationalClosedDeals();
}

const accountClosedDeals = () => state.closedDeals?.filter((deal) => deal.account_client_id === state.accountId);

function renderAccountDealCounts(): void {
  if ($("#accountDealViews")?.hidden) return;
  const openCount = [...state.deals.values()].filter(
    (deal) => deal.account_client_id === state.accountId && (deal.operating_state || "active") === "active",
  ).length;
  const openCountNode = $('[data-account-view="open"] small');
  if (openCountNode) openCountNode.textContent = String(openCount);
  const closedCountNode = $('[data-account-view="closed"] small');
  if (closedCountNode) closedCountNode.textContent = String(accountClosedDeals()?.length ?? "");
}

function renderNationalClosedDeals(): void {
  const view = $("#closedDealsView");
  if (!view) return;
  renderEndedDealList(view, {
    rows: accountClosedDeals() ?? [],
    dealTypeLabel,
    canUndo: Boolean(state.nextDealSaves),
    feedback: (deal) => automaticPhase.feedback(deal) ?? null,
    unavailable: state.closedDeals === null,
    ...(closedRead.loading ? { unavailableMessage: "Loading closed deals." } : {}),
  });
}

function nextAccountDeal(deals: DealRecord[]): DealRecord | undefined {
  return deals.sort(
    (a, b) =>
      (a.next_date || "9999-12-31").localeCompare(b.next_date || "9999-12-31") ||
      a.name.localeCompare(b.name) ||
      a.id.localeCompare(b.id),
  )[0];
}

function accountPulse(item: AccountSummary, count: number, overdue: number): string {
  if (overdue > 0) return "overdue";
  if (Number(item.attention_deals) > 0 || Number(item.stale_deals) > 0) return "attention";
  return count > 0 ? "healthy" : "dormant";
}

// One initial in the round owner mark; the full name stays for screen readers and the tooltip.
const ownerMark = (owner: string, caption: string) =>
  el(
    "span",
    { class: "account-owner", title: caption },
    el("span", { "aria-hidden": "true" }, owner === "Unassigned" ? "?" : owner.slice(0, 1)),
    el("span", { class: "sr-only" }, caption),
  );

const accountMetric = (label: string, count: number, alert = false) =>
  el("div", { class: alert ? "is-alert" : null }, el("b", null, count), el("span", null, label));

type AccountCardHelpers = {
  relative: (value: string | null | undefined) => string;
  actorName: (slug: string | null | undefined) => string;
  dateLabel: (value: string | null | undefined) => string;
  engine: boolean;
};

function engineAccountCard(
  item: AccountSummary,
  attrs: Record<string, string | boolean | null>,
  name: string,
  owner: string,
  count: number,
  overdue: number,
) {
  const parked = Number(item.parked_deals || 0);
  return [
    "\n      ",
    el(
      "button",
      attrs,
      "\n        ",
      el("header", null, el("h2", null, name), ownerMark(owner, `Owned by ${owner}`)),
      "\n        ",
      el(
        "div",
        { class: "account-metrics" },
        "\n          ",
        accountMetric(count === 1 ? "Open deal" : "Open deals", count),
        "\n          ",
        accountMetric(overdue === 1 ? "Late deal" : "Late deals", overdue, overdue > 0),
        "\n          ",
        accountMetric(parked === 1 ? "Parked deal" : "Parked deals", parked),
        "\n        ",
      ),
      "\n      ",
    ),
  ];
}

function portfolioNextAction(
  next: DealRecord | undefined,
  count: number,
  overdue: number,
  formatDate: (value: string | null | undefined) => string,
) {
  if (!next?.next_step) {
    const summary = overdue ? `${overdue} overdue dates` : count ? `${count} active deals` : "No active deals";
    return el("p", { class: "account-next-action" }, el("strong", null, summary));
  }
  return el(
    "div",
    { class: "account-next-action" },
    el("span", { class: overdue ? "is-alert" : null }, overdue ? "Oldest overdue action" : "Next step"),
    el("strong", null, next.next_step),
    el("span", null, next.name, next.next_date ? ` · ${formatDate(next.next_date)}` : ""),
  );
}

function portfolioCard(
  item: AccountSummary,
  attrs: Record<string, string | boolean | null>,
  name: string,
  owner: string,
  count: number,
  overdue: number,
  helpers: AccountCardHelpers,
) {
  const initial = item.account_owner === "dell" ? "D" : item.account_owner === "joe" ? "J" : "?";
  return [
    "\n    ",
    el(
      "button",
      attrs,
      "\n      ",
      el(
        "header",
        null,
        el(
          "div",
          null,
          el("h2", null, name),
          el("p", { class: "account-ref" }, item.account_client_ref || "National account"),
        ),
        "\n        ",
        el("span", { class: "account-owner", title: `Owned by ${owner}` }, initial),
      ),
      "\n      ",
      portfolioNextAction(item.next_action, count, overdue, helpers.dateLabel),
      "\n      ",
      el(
        "div",
        { class: "account-metrics" },
        accountMetric("Active work", count),
        "\n        ",
        accountMetric("Attention", Number(item.attention_deals || 0)),
        "\n        ",
        accountMetric("Overdue", overdue, overdue > 0),
        "\n        ",
        accountMetric("Gone quiet", Number(item.stale_deals || 0)),
      ),
      "\n      ",
      el(
        "div",
        { class: "account-flow-labels", "aria-label": "Account structure" },
        ["Account", "Sub-clients", "Market deals"].map((label) => el("span", null, label)),
      ),
      "\n      ",
      el(
        "p",
        { class: "account-summary" },
        `${Number(item.parked_deals || 0)} parked · Last account review: ${helpers.relative(item.last_review_at) ?? ""} · `,
        el("span", { class: "account-open" }, "Open account"),
      ),
      "\n    ",
    ),
  ];
}

function accountCards(accounts: AccountSummary[], helpers: AccountCardHelpers) {
  return accounts.map((item) => {
    const name = item.account_name || "National account";
    const count = Number(item.open_deals || 0);
    const overdue = Number(item.overdue_deals || 0);
    const owner = helpers.actorName(item.account_owner) ?? "";
    const attrs = {
      type: "button",
      class: "account-card",
      "data-account": item.account_client_id ?? "",
      "aria-pressed": item.account_client_id === state.accountId,
      "data-pulse": accountPulse(item, count, overdue),
    };
    return helpers.engine
      ? engineAccountCard(item, attrs, name, owner, count, overdue)
      : portfolioCard(item, attrs, name, owner, count, overdue, helpers);
  });
}

function renderAccounts(): void {
  const grid = $("#accountGrid");
  if (!grid) return;
  paintChangedChildren(grid, [
    accountCards(
      state.accounts.map((item) => ({
        ...item,
        next_action: nextAccountDeal(
          [...state.deals.values()].filter(
            (deal) =>
              deal.account_client_id === item.account_client_id &&
              (deal.operating_state || "active") === "active" &&
              !deal.invoiced_on,
          ),
        ),
      })),
      {
        relative,
        actorName,
        dateLabel: (value) => dateLabel(value, engineToday()),
        engine: Boolean(state.nextDealSaves),
      },
    ),
    el(
      "button",
      {
        type: "button",
        class: "account-card account-add",
        "data-add-account": "",
        "aria-label": "Add national account",
      },
      el("span", { "aria-hidden": "true" }, "+"),
    ),
  ]);
}

/**
 * Where an unconfirmed change can always be found.
 *
 * The row's own Retry is the natural place for one, and it is the place a filter,
 * a search or a workspace switch takes away — so the sentence that says "send it
 * again" was pointing at a control the person might not be able to see. This bar
 * is the answer to that: one line per operation this page has not had an answer
 * to, above the workspace, outside every filter, naming the actual record and the
 * actual cell, carrying the SAME deliberate retry as everywhere else.
 *
 * Built here rather than in the markup, the way the freshness detail is: it is
 * the one control whose existence depends on something having gone wrong.
 */
function pendingWritesNode(): HTMLElement | null {
  const existing = $("#pendingWrites");
  if (existing) return existing;
  const main = $("#main");
  if (!main) return null;
  const node = document.createElement("section");
  node.id = "pendingWrites";
  node.className = "parking-banner";
  // A status region, not an alert: it is a standing list, and it is only rewritten
  // when the set of unconfirmed operations actually changes — so a background
  // poll neither re-announces it nor destroys the button under a finger.
  node.setAttribute("role", "status");
  node.setAttribute("aria-label", "Unconfirmed changes");
  main.insertAdjacentElement("afterbegin", node);
  return node;
}

function resendFieldButton(cell: string | undefined, caption: string, description: string | null = null) {
  const button = el("button", { type: "button", class: "park-button", "aria-label": description }, caption);
  button.dataset.retryWrite = cell ?? "";
  return button;
}

function renderPendingWrites(): void {
  const node = pendingWritesNode();
  if (!node) return;
  const pending = unresolvedFieldWrites(state.fieldWrites);
  node.hidden = pending.length === 0;
  const signature = JSON.stringify(
    pending.map((entry) => [entry.cell, state.deals.get(String(entry.deal ?? ""))?.name || ""]),
  );
  if (signature === state.pendingSignature) return;
  state.pendingSignature = signature;
  if (!pending.length) {
    node.replaceChildren();
    return;
  }
  node.replaceChildren(
    ...childNodes([
      el("b", null, "Unconfirmed changes · ", pending.length),
      pending.map((entry) => {
        // The record as this board actually knows it. A deal the last snapshot did
        // not return is not given a borrowed name: the cell is still nameable and
        // the operation is still re-sendable, and Open record still reaches it,
        // because a detail read asks the record layer by id.
        const dealId = String(entry.deal ?? "");
        const field = typeof entry.field === "string" ? entry.field : null;
        const deal = state.deals.get(dealId);
        const name = deal?.name || "a record this board is not showing right now";
        return el(
          "span",
          null,
          String(fieldLabel(field) ?? ""),
          " on ",
          String(name ?? ""),
          " — not confirmed\n        ",
          resendFieldButton(
            entry.cell,
            "Send again",
            `Send the unconfirmed ${fieldLabel(field)} change on ${name} again`,
          ),
          "\n        ",
          el(
            "button",
            {
              type: "button",
              class: "park-button",
              "data-open-deal": dealId,
              "aria-label": `Open ${name ?? ""} and check what it holds`,
            },
            "Open record",
          ),
        );
      }),
    ]),
  );
}

function nationalDealCard(deal: DealRecord) {
  const owner = actorName(deal.owner);
  const reason = attentionReason(deal);
  // domElements().el accepts DomChild varargs compatible with WorkCardNodeElement.
  const cardEl = el as unknown as WorkCardNodeElement<HTMLElement>;
  return workCardNode(cardEl, {
    variant: "tile",
    className: "account-deal-card",
    heading: "h4",
    attributes: { "data-shortcut-card": "" },
    title: el(
      "button",
      { type: "button", class: "card-open", "data-open-deal": deal.id, "data-shortcut-open": "" },
      deal.name,
    ),
    meta: ownerMark(owner, `Owner: ${owner}`),
    body: [
      el("p", null, nationalMarketLabel(deal.market)),
      reason ? el("span", { class: "account-attention", title: reason }, "Needs attention") : null,
      el(
        "button",
        {
          type: "button",
          class: "agent-button",
          "data-market-agent": deal.id,
          title: "Market agent",
          disabled: deal.operating_state === "parked" ? "" : null,
        },
        deal.market_agent || "Assign agent…",
      ),
    ],
  });
}

function renderAccountKanban(deals: DealRecord[]): void {
  const { columns, parked, unplaced } = groupByColumn(deals);
  const loneLane = state.filter === "parked";
  const stages: { slug: string; value: string; label: string; deals: DealRecord[] }[] = loneLane
    ? [{ slug: "parked", value: "Parked", label: "Parked", deals: parked }]
    : columns.map((column) => ({ ...column }));
  if (unplaced.length)
    stages.push({ slug: "unplaced", value: "Unplaced", label: "Phase not recorded", deals: unplaced });
  const board = $("#accountKanban");
  if (!board) return;
  board.classList.toggle("account-kanban-parked", loneLane);
  paintChangedChildren(
    board,
    stages.map((column) =>
      el(
        "section",
        { class: "account-stage", "data-column": column.slug },
        el("h3", null, boardColumnLabel(column), el("small", null, column.deals.length)),
        column.deals.map(nationalDealCard),
      ),
    ),
  );
}

let boardRows: DealRoomBoardHandle | null = null;
// Props for the open account's rollup, or null; each queued step brings the island to the latest.
type RollupProps = Parameters<typeof mountNationalAccountRollup>[1];
let rollupWanted: RollupProps | null = null;
let accountRollup: Promise<AccountRollupHandle | null> = Promise.resolve(null);
// A partner's Refresh still reading the board; the open account's copy waits for it.
let manualBoardRead: Promise<unknown> | null = null;

async function readEngine(path: string, signal?: AbortSignal): Promise<unknown> {
  const response = await fetchRead(`/api/engine/${path}`, {
    headers: { accept: "application/json" },
    cache: "no-store",
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new Error(`Engine read answered ${response.status}`);
  return response.json();
}

async function settleAccountRollup(handle: AccountRollupHandle | null): Promise<AccountRollupHandle | null> {
  if (!rollupWanted) {
    handle?.dispose();
    return null;
  }
  if (handle) {
    handle.update(rollupWanted);
    return handle;
  }
  const { mountNationalAccountRollup: mountRollup } = await import("../client-deals.tsx");
  const host = $("#accountRollup");
  // Leaving the account while the bundle loaded means there is nothing to mount.
  return rollupWanted && host ? mountRollup(host, rollupWanted) : null;
}

// The open account's locations, deal owners, territory flags and brand update come from the engine.
function syncAccountRollup(): void {
  const accountId = accountView() === "locations" ? state.accountId : null;
  const host = $("#accountRollup");
  if (!host) return;
  host.hidden = !accountId;
  rollupWanted = accountId
    ? {
        accountId,
        read: readEngine,
        boardSnapshot: state.boardSnapshot,
        boardReading: Boolean(manualBoardRead),
      }
    : null;
  accountRollup = accountRollup.then(settleAccountRollup).catch(() => {
    host.textContent = "Couldn't load locations.";
    return null;
  });
}

function syncBoardViewVisibility(view: string, accountBoard: boolean, showTable: boolean): void {
  const kanban = $("#accountKanban");
  if (kanban) kanban.hidden = !accountBoard;
  const closedView = $("#closedDealsView");
  if (closedView) closedView.hidden = view !== "closed";
  syncAccountRollup();
  renderAccountDealCounts();
  const tableFrame = $("#tableFrame");
  if (tableFrame) tableFrame.hidden = !showTable;
  const stickyHeader = $(".sticky-table-header");
  if (stickyHeader) stickyHeader.hidden = !showTable;
  const stats = $("#stats");
  if (stats) stats.hidden = !showTable;
  const focusStrip = $("#focusStrip");
  if (focusStrip) focusStrip.hidden = !showTable;
}

function renderBoardEmptyState(deals: DealRecord[]): void {
  const emptySearch = Boolean(state.query && !deals.length);
  const table = $("#tableFrame table");
  if (table) table.hidden = emptySearch;
  const stickyHeader = $(".sticky-table-header");
  if (stickyHeader) stickyHeader.hidden = emptySearch;
  const emptyState = $("#emptyState");
  if (!emptyState) return;
  emptyState.hidden = deals.length > 0;
  emptyState.replaceChildren(
    ...childNodes(
      emptySearch
        ? [
            el("strong", null, "No deals match “", String(state.query ?? ""), "”"),
            el("p", null, "Try another name, market, or next step."),
            el("button", { type: "button", class: "secondary", "data-clear-search": "" }, "Clear search"),
          ]
        : state.filter === "parked"
          ? "No parked deals."
          : "No active work matches this filter.",
    ),
  );
}

function renderBoardOnly(): void {
  // Before the board's own visibility is considered: an unconfirmed change
  // belongs to the page, not to whichever workspace or filter is showing.
  renderPendingWrites();
  const view = accountView();
  const accountBoard = Boolean(state.accountId && view === "open" && !state.query);
  const showTable = view === "open" && !accountBoard;
  syncBoardViewVisibility(view, accountBoard, showTable);
  if (view === "closed") renderNationalClosedDeals();
  if (view !== "open" || $("#boardSection")?.hidden) return;

  const deals = workspaceDeals();
  setDocFilters({ workspace: "national_account", account: state.accountId, filter: state.filter, query: state.query });
  if (state.boardSync?.status().board_health === "ok" && !state.boardSync.status().board_read_in_flight) {
    publishDocRead("getBoard", { deals }, []);
  }
  if (accountBoard) {
    renderAccountKanban(deals);
    return;
  }
  const stats = $("#stats");
  if (stats) stats.hidden = !deals.length;
  renderStats(deals);
  renderFocus(deals);
  const rows = $<HTMLTableSectionElement>("#rows");
  if (!rows) return;
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const undoDeal = active?.dataset.undoPhase;
  boardRows ||= mountDealRoomBoard(rows);
  boardRows.render({
    rows: deals.map(boardRow),
    phases: PHASES.map((value) => ({ value, label: phaseLabel(value) })),
    nationalAccountRows: false,
  });
  if (undoDeal && document.activeElement === document.body) {
    const id = CSS.escape(undoDeal);
    ($(`[data-undo-phase="${id}"]`, rows) || $(`[data-open-deal="${id}"]`, rows))?.focus({ preventScroll: true });
  }
  $("#tableFrame")?.classList.toggle(
    "has-deal-summaries",
    deals.length > 0 && deals.every((deal) => deal.workspace_kind === "national_account"),
  );
  renderBoardEmptyState(deals);
}

function renderStats(deals: DealRecord[]): void {
  const stats = $("#stats");
  if (!stats) return;
  const stat = (label: string, count: number, risk = false) => [
    state.filter === "parked" ? "\n      " : "\n    ",
    el("div", { class: risk ? "stat risk" : "stat" }, el("strong", null, count), el("span", null, label)),
  ];
  if (state.filter === "parked") {
    const reason = (value: string) => deals.filter((deal) => deal.parking_reason === value).length;
    stats.replaceChildren(
      ...[
        stat("Parked records", deals.length),
        stat("Never activated", reason("prospect_never_active")),
        stat("Client paused", reason("client_paused")),
        stat("Other reason", reason("other")),
      ].flat(),
    );
    return;
  }
  const overdue = deals.filter((deal) => (daysFromNow(deal.next_date, engineToday()) ?? 0) < 0).length;
  const clarity = deals.filter((deal) => !deal.next_step || isStale(deal)).length;
  stats.replaceChildren(
    ...[
      stat("Active work", deals.length),
      stat("At closing", deals.filter((deal) => deal.phase === "Closing").length),
      stat("Overdue dates", overdue, overdue > 0),
      stat("Need clarity", clarity),
    ].flat(),
  );
}

function renderFocus(deals: DealRecord[]): void {
  const strip = $("#focusStrip");
  if (!strip) return;
  if (state.filter === "parked") {
    strip.replaceChildren();
    return;
  }
  const items = deals.filter((deal) => priority(deal) > 0).slice(0, 4);
  strip.replaceChildren(
    ...childNodes(
      items.length
        ? [
            el("span", { class: "focus-label" }, "Focus first"),
            items.map((deal) => [
              "\n    ",
              el(
                "button",
                { type: "button", class: "focus-item", "data-open-deal": deal.id ?? "" },
                el("b", null, String(deal.name ?? "")),
                el("span", null, String(reasonFor(deal) ?? "")),
              ),
            ]),
          ]
        : "",
    ),
  );
}

function boardRowMeta(
  deal: DealRecord,
  parked: boolean,
  attention: boolean,
  presence: PresenceLease[],
): [string, string][] {
  const market = state.boardFromEngine && deal.account_client_id ? nationalMarketLabel(deal.market) : deal.market;
  const firstPresence = presence[0];
  const entries: [string, string | null | undefined][] = [
    ["attention", attention ? "Needs attention" : null],
    ["market", market],
    ["type", deal.type],
    ["account", state.accountId ? null : deal.account_name],
    ["parking", parked ? parkingReasonLabel(deal.parking_reason) : null],
    ["presence", firstPresence ? `${actorName(firstPresence.actor)} is editing` : null],
  ];
  return entries.filter((entry): entry is [string, string] => Boolean(entry[1]));
}

function boardRowStep(deal: DealRecord, todayDay: string) {
  if (deal.workspace_kind === "national_account") {
    const rawNext = dealNextCaption(deal, { today: todayDay, viewer: state.selfActor ?? undefined, actorName });
    const rawLast = dealLastCaption(deal.last_step);
    return {
      kind: "national" as const,
      next: rawNext ? { ...rawNext, date: rawNext.date ?? "" } : null,
      last: rawLast ? { ...rawLast, when: typeof rawLast.when === "string" ? rawLast.when : null } : null,
      items: dealItemRows(deal, { today: todayDay, board: true }),
      agent: deal.market_agent || "Assign agent…",
    };
  }
  return {
    kind: "local" as const,
    text: deal.next_step || "Set the next step…",
    empty: !deal.next_step,
    owner: deal.owner || "",
  };
}

function boardRow(deal: DealRecord) {
  const days = daysFromNow(deal.next_date, engineToday());
  const parked = deal.operating_state === "parked";
  const presence = state.presence.filter(
    (lease) => lease.deal_id === deal.id && lease.actor !== state.selfActor && new Date(lease.expires_at) > new Date(),
  );
  const todayDay = state.boardFromEngine ? businessDay() : new Date().toLocaleDateString("en-CA");
  const attention = attentionReason(deal) !== null;
  const latestPresence = presence.at(-1);
  return {
    id: deal.id,
    name: deal.name,
    parked,
    attention,
    phase: deal.phase,
    phaseMove: null,
    classes: [parked ? "parked" : "", attention ? "attention" : "", days !== null && days < 0 ? "overdue" : ""].join(
      " ",
    ),
    meta: boardRowMeta(deal, parked, attention, presence),
    title: latestPresence ? `${actorName(latestPresence.actor)} is editing ${latestPresence.field}` : "",
    due: dateLabel(deal.next_date, engineToday()),
    dueClass: days !== null && days < 0 ? "over" : days !== null && days <= 3 ? "soon" : "",
    retries: unresolvedFieldWrites(state.fieldWrites, deal.id).map((entry) => ({
      cell: entry.cell ?? "",
      label: fieldLabel(typeof entry.field === "string" ? entry.field : null) ?? "",
    })),
    step: boardRowStep(deal, todayDay),
  };
}

function renderCaptureStatus(): void {
  const active = state.captureSessions.find(
    (session) => !["done", "completed", "failed", "cancelled"].includes(session.state),
  );
  const badge = $("#captureStatus");
  if (!badge) return;
  badge.hidden = !active;
  if (active) badge.textContent = `Capture: ${String(active.state).replaceAll("_", " ")}`;
}

/**
 * Deal Room Call Mode lives in src/ui/js/call-mode.ts (restored per decision 7dc47eea):
 * record Joe and Dell's pipeline call through the local call recorder, then
 * review a post-call pack in which every item waits for a partner's approval.
 * This shell only builds the controller and forwards clicks to it.
 */
function installCallMode(): CallModeUi {
  state.callModeUi = createCallMode({
    root: document,
    // CallModeClient matches DealRoomClientLike once state.client is populated during boot.
    client: () => state.client as unknown as ReturnType<Parameters<typeof createCallMode>[0]["client"]>,
    postCallClient: createPostCallClient({ loopbackUrl: CALL_MODE_URL, postHeaders: CALL_MODE_HEADER }),
    agendaDeals,
    scope: () => ({
      workspace_kind: "national_account",
      ...(state.accountId ? { account_client_id: state.accountId } : {}),
    }),
    dealName: (id) => (id ? state.deals.get(id)?.name : undefined),
    dateLabel: (value) => dateLabel(value, engineToday()),
    toast: (message) => showToast(message ?? ""),
    get startAgenda() {
      return state.nextDealSaves ? undefined : startAgenda;
    },
    onConfirmed: loadHome,
  });
  state.callModeUi.render();
  return state.callModeUi;
}

type ScreenActionEntry = {
  args: Record<string, unknown>;
  label: string;
  run: () => Promise<boolean | undefined>;
  message?: string;
  denied?: boolean;
};

let screenCommands: CommandState = {};
const screenActions = new Map<string, ScreenActionEntry>();
function screenStatusNode(): HTMLElement | null {
  let node = $("#screenActionStatus");
  if (!node) {
    node = document.createElement("div");
    node.id = "screenActionStatus";
    node.className = "state-block";
  }
  const host = state.review ? $("#agendaPanel") : $("#main");
  if (host && node.parentElement !== host) host.prepend(node);
  return node;
}
function screenActionButton(key: string, pending: ReturnType<typeof pendingCommand>) {
  const button = el("button", { type: "button" }, pending ? "Check outcome" : "Retry");
  button.dataset.screenRetry = key;
  return button;
}

function renderScreenActions(): void {
  const node = screenStatusNode();
  if (!node) return;
  node.hidden = !screenActions.size;
  node.replaceChildren(
    ...childNodes(
      [...screenActions.entries()].map(([key, entry]) => {
        const pending = pendingCommand(screenCommands, key);
        const busy = pending?.status === "pending";
        return el(
          "div",
          { "data-screen-outcome": key ?? "", role: "status" },
          el(
            "p",
            null,
            String(entry.label ?? ""),
            ": ",
            busy
              ? "Saving…"
              : String(entry.message || "Outcome unknown. Check the original request before changing it."),
          ),
          entry.denied ? el("a", { href: "/auth/login" }, "Sign in") : busy ? null : screenActionButton(key, pending),
        );
      }),
    ),
  );
  renderAgendaView();
}
function refuseScreenAccess(): void {
  state.accessDenied = true;
  automaticPhase.clear();
  screenCommands = {};
  state.review = null;
  state.confirms = [];
  state.deals.clear();
  renderAgendaView();
  boardRows?.dispose();
  boardRows = null;
  $("#rows")?.replaceChildren();
  $("#accountKanban")?.replaceChildren();
  selectDocRecord(null, null);
}
async function runScreenAction(
  key: string,
  args: Record<string, unknown>,
  method: string,
  label: string,
  accepted: (response: Record<string, unknown>) => Promise<unknown>,
): Promise<boolean> {
  if (state.accessDenied) return false;
  const held = screenActions.get(key);
  if (pendingCommand(screenCommands, key) && held && held.args !== args) {
    renderScreenActions();
    return false;
  }
  const entry: ScreenActionEntry =
    pendingCommand(screenCommands, key) && held
      ? held
      : { args, label, run: () => runScreenAction(key, args, method, label, accepted) };
  screenActions.set(key, entry);
  const result = await performCommand({
    operationKey: key,
    args,
    newKey: uuidv4,
    getState: () => screenCommands,
    setState: (next) => {
      screenCommands = next;
      renderScreenActions();
    },
    call: async (request) => {
      return appWrite(key, request, async (retained) => {
        const client = state.client;
        const operation = client ? Reflect.get(client, method) : undefined;
        if (typeof operation !== "function") throw new Error(`Missing client method ${method}`);
        // Dynamic client method invocation preserves the screen-action dispatcher contract.
        const response = (await Reflect.apply(operation, client, [retained])) as Record<string, unknown> | undefined;
        if (response?.ok === false) throw Object.assign(new Error("Action refused"), { payload: response });
        if (method === "startReview") requireReviewReceipt(response);
        return response;
      });
    },
  });
  if (state.accessDenied) return false;
  if (result.status !== "ok") {
    const message = commandMessage(result, label);
    entry.message = (message ?? "").replace("on the command dock, or open the record to check", "below");
    entry.denied = result.http_status === 401 || result.http_status === 403;
    if (entry.denied) refuseScreenAccess();
    renderScreenActions();
    return false;
  }
  screenActions.delete(key);
  renderScreenActions();
  try {
    // Verified ok responses carry the object returned by the client method.
    await accepted((result.response ?? {}) as Record<string, unknown>);
  } catch {
    entry.message = "Change confirmed. The board refresh is unavailable.";
    entry.run = async () => {
      try {
        await loadHome();
        screenActions.delete(key);
        renderScreenActions();
      } catch {
        renderScreenActions();
      }
    };
    screenActions.set(key, entry);
    renderScreenActions();
  }
  return true;
}
async function loadConfirms(): Promise<void> {
  if (state.nextDealSaves || dealsSaveToEngine()) {
    renderConfirms();
    return;
  }
  if (state.accessDenied) return;
  try {
    const pending = await state.client?.getPendingConfirms?.();
    if (state.accessDenied) return;
    if (!Array.isArray(pending?.proposals)) throw new Error("Invalid capture queue");
    state.confirms = pending.proposals;
    state.confirmError = null;
  } catch (error) {
    const status = errorProp(error, "status");
    state.confirmError = status === 401 || status === 403 ? "denied" : "unavailable";
    if (state.confirmError === "denied") refuseScreenAccess();
  }
  renderConfirms();
}
function renderConfirms(): void {
  renderAgendaView();
}

let agendaView: DealRoomAgendaHandle | null = null;
function agendaAction(action: "start" | "reviewed" | "skipped" | "completed" | "abandoned"): void {
  const work =
    action === "start"
      ? startAgenda
      : action === "reviewed" || action === "skipped"
        ? () => advanceAgenda(action)
        : () => finishAgenda(action);
  Promise.resolve()
    .then(work)
    .catch((error: unknown) =>
      showToast(
        errorProp(error, "pendingRequest")
          ? "Outcome unknown. Repeat the same agenda action to check its original request."
          : errorMessage(error),
      ),
    );
}
function buildAgendaReviewProp(review: AppState["review"]): AgendaProps["review"] {
  if (!review) return null;
  const captured = review.deals[review.index] || review.deals.at(-1) || null;
  const deal = captured ? resolveCurrentRow(captured, state.deals) : null;
  if (!deal) return null;
  return {
    title: review.title,
    index: review.index,
    total: review.deals.length,
    deal: {
      id: deal.id,
      name: deal.name,
      context: deal.market || deal.client_name || "",
      reason: reasonFor(deal),
      phase: phaseLabel(deal.phase),
      nextStep: deal.next_step || "Not set",
      nextDate: dateLabel(deal.next_date, engineToday()),
      marketAgent: deal.workspace_kind === "national_account" ? deal.market_agent || "Unassigned" : null,
    },
  };
}

function renderAgendaView(): void {
  const button = $<HTMLButtonElement>("#agendaButton");
  const panel = $("#agendaPanel");
  const dock = $("#confirmDock");
  if (!button || !panel || !dock) return;
  agendaView ||= mountDealRoomAgenda({ button, panel, dock }, agendaAction);
  const mondayLink = $("#mondayReviewLink");
  if (mondayLink) mondayLink.hidden = !state.nextDealSaves || Boolean(state.accessDenied);
  const engineSaves = Boolean(state.nextDealSaves || dealsSaveToEngine());
  const props: AgendaProps = {
    buttonHidden: Boolean(state.nextDealSaves || (!state.accountId && !state.query)),
    disabled:
      Boolean(state.accessDenied) || Object.values(screenCommands).some((command) => command.status === "pending"),
    review: buildAgendaReviewProp(state.review),
    confirms: engineSaves ? [] : state.confirms.map(({ id, label }) => ({ id, label })),
    confirmError: engineSaves ? null : state.confirmError || null,
  };
  agendaView.render(props);
}

function renderReceipts(): void {
  const panel = $("#receiptsPanel");
  if (!panel) return;
  const list = $("#receiptsList");
  const jump = $("#receiptsJump");
  if (!list || !jump) return;
  // Nothing is shown while the cursor is still working through history: an old
  // page is not "recent", and its newest row is not safely undoable.
  const views = state.feed.caught_up
    ? receiptViews(state.receipts, { selfActor: state.selfActor, undo: state.undo, now: Date.now() })
    : [];
  panel.hidden = views.length === 0;
  // The board is long. A counted control sits with the other board controls so
  // the panel below the table is findable without scrolling for it.
  jump.hidden = views.length === 0;
  const countNode = $("#receiptsCount");
  if (countNode) countNode.textContent = String(views.length);
  jump.setAttribute("aria-label", `Go to recent changes — ${views.length} seen in this session`);
  // Read the focus request whether or not this render proceeds, so a skipped
  // render cannot leave it to be spent on an unrelated one later.
  const active = document.activeElement;
  const keep =
    state.receiptFocus ||
    (active && list.contains(active) ? active.closest<HTMLElement>("[data-receipt]")?.dataset.receipt : null) ||
    null;
  state.receiptFocus = null;
  const signature = receiptsSignature(views);
  if (signature === state.receiptSignature) return;
  state.receiptSignature = signature;
  // Re-render only on a real change, so an Undo button under the partner's
  // finger keeps its focus. The list is NOT a live region — announcing it
  // wholesale would read all 25 rows back for one change — so what actually
  // arrived is named on its own short status line.
  // Renders while the list is closed hold no news and leave the baseline
  // unset, so the render that finally opens it announces nothing either.
  const opened = views.length > 0;
  const announcement = opened ? receiptsAnnouncement(state.receiptAnnounced, views) : "";
  if (opened) state.receiptAnnounced = views.map((view) => view.event_id);
  const live = $("#receiptsLive");
  if (live) live.textContent = announcement;
  list.replaceChildren(...views.map(receiptRow));
  if (keep) focusReceipt(keep);
}

type ReceiptView = ReturnType<typeof receiptViews>[number];

function receiptRow(view: ReceiptView) {
  const actorText =
    view.actor === "joe" ? "Joe" : view.actor === "dell" ? "Dell" : view.actor === "doc" ? "Doc" : "Team member";
  return el(
    "li",
    { class: view.superseded ? "receipt superseded" : "receipt", "data-receipt": view.event_id, tabindex: "-1" },
    "\n    ",
    el(
      "p",
      { class: "receipt-line" },
      el("button", { type: "button", class: "receipt-deal", "data-open-deal": view.deal_id }, view.deal_name),
      el("span", { class: "receipt-action" }, todayMove(view).action),
    ),
    "\n    ",
    el(
      "p",
      { class: "receipt-meta" },
      el("span", { class: "receipt-actor" }, actorText),
      el("span", { "aria-hidden": "true" }, "·"),
      el("time", { class: "receipt-time", datetime: view.recorded_at || "" }, view.time_label),
      view.badge ? el("span", { class: `receipt-badge ${view.undo_status ?? ""}` }, view.badge) : null,
    ),
    "\n    ",
    view.undo_status === "pending"
      ? el(
          "div",
          { class: "receipt-actions" },
          el("button", { type: "button", class: "receipt-undo", disabled: "" }, "Undoing…"),
        )
      : null,
    view.message ? el("p", { class: `receipt-message ${view.message_tone || ""}` }, view.message) : null,
    "\n  ",
  );
}

/**
 * Land the keyboard somewhere sensible after a row is rebuilt. The Undo button
 * is gone once the change is undone or refused, and is disabled while pending,
 * so the row itself is the next best position; the panel heading is the last
 * resort when the row has fallen off the end of the list.
 */
function focusReceipt(eventId: string): void {
  const list = $("#receiptsList");
  if (!list) return;
  const target =
    $(`[data-undo="${CSS.escape(eventId)}"]`, list) ||
    $(`[data-receipt="${CSS.escape(eventId)}"]`, list) ||
    $("#receiptsTitle");
  // Restoring focus must not yank the page: this runs on poll-driven renders.
  target?.focus({ preventScroll: true });
}

function goToReceipts(): void {
  const panel = $("#receiptsPanel");
  if (!panel || panel.hidden) return;
  document.dispatchEvent(new Event("doctorcre:open-today"));
  if (!document.getElementById("appToday")) panel.scrollIntoView({ block: "start" });
  $("#receiptsTitle")?.focus({ preventScroll: true });
}

/**
 * A write the server has already confirmed, applied to the page.
 *
 * Four things happen together, and the order is the point:
 *   1. the value lands on the CURRENT board row, looked up now — a row captured
 *      before a snapshot arrived is no longer the object being rendered;
 *   2. it is HELD, so a board read that was already open when the write was
 *      confirmed cannot put the old value back when it answers;
 *   3. the record is marked as changed for the delta filter;
 *   4. a fresh authoritative read is REQUESTED, never awaited — acknowledgement
 *      is immediate and the re-read follows it.
 *
 * @returns the live deal row, or null if the board does not hold it.
 */
function confirmLocalWrite(dealId: string, patch: Record<string, unknown>): DealRecord | null {
  const deal = state.deals.get(dealId) || null;
  if (deal) Object.assign(deal, patch);
  const sync = requireBoardSync();
  sync.noteLocalWrite(dealId, patch);
  state.changed.add(dealId);
  void sync.requestRefresh("after-write");
  return deal;
}

/**
 * One undo, one event, one in-flight request, one idempotency key.
 *
 * Nothing about the deal is changed here before the server answers, and the
 * row is marked undone only on a confirmed success. A refusal stays on the
 * row; an unconfirmed answer is left unconfirmed rather than retried.
 */
async function runUndo(eventId: string | undefined, trigger: Node | null = null): Promise<void> {
  if (!eventId) return;
  const client = requireClient();
  // Focus is only moved when the click came from the list itself; a toast Undo
  // must not drag the keyboard down the page.
  const fromList = Boolean(trigger && $("#receiptsList")?.contains(trigger));
  const result = await performUndo({
    eventId,
    getState: () => state.undo,
    setState: (next) => {
      state.undo = next;
      if (fromList) state.receiptFocus = eventId;
      renderReceipts();
    },
    newKey: uuidv4,
    revert: (request) => client.revertDealField(request),
  });
  if (!result.started) return;
  if (result.outcome.status === "succeeded") {
    await loadHome();
    showToast("Change undone");
    return;
  }
  showToast(result.outcome.message ?? "Could not undo change", { error: true });
}

/**
 * Send one cell change — or put the one that was never answered back out.
 *
 * The key is minted per intended action, not per attempt, and the retained
 * request is sent unchanged: same value, same base, same key. That is what makes
 * a retry a replay at the server instead of a second write that collides with
 * the first one and manufactures a conflict between a person and themselves.
 * Nothing here decides anything about the deal; the answer does.
 */
async function sendCellWrite(dealId: string, field: string, value: unknown): Promise<FieldWriteResult> {
  const client = requireClient();
  const cell = cellKey(dealId, field);
  const deal = state.deals.get(dealId);
  const extra =
    deal && Number.isSafeInteger(deal.seen)
      ? {
          seen_change_id: deal.seen,
          ...(field === "phase" && { phase_from: columnByValue(deal.phase)?.slug ?? null }),
        }
      : null;
  const result: FieldWriteResult = await performFieldWrite({
    deal: dealId,
    field,
    value,
    extra,
    base: state.fieldBase.get(cell)?.id || null,
    // Read AGAIN when the answer lands. If the base moved while the request was
    // out, the answer — a replayed one especially — is the recorded result of an
    // operation the board has since learned something newer about, and its value
    // must not be painted over what it learned.
    baseNow: () => state.fieldBase.get(cell)?.id || null,
    getState: () => state.fieldWrites,
    setState: (next) => {
      state.fieldWrites = next;
    },
    newKey: uuidv4,
    patch: (request) => client.patchDealField(request),
  });
  // The base for the NEXT write to this cell, taken from the record's own answer
  // about this one instead of waiting a poll for the feed to say the same thing.
  // That wait is what made a second, different edit inside the poll window send a
  // base its own first edit had already superseded — a conflict with itself.
  //
  // Only an accepted answer names an event. `superseded` is checked as well as
  // ordered against: an answer replayed from an older operation must not reset
  // the base even if the record layer sent no time to order it by.
  if (result.status === "ok" && !result.superseded && result.event_id) {
    noteCellBase(cell, { id: result.event_id, recorded_at: result.event_recorded_at });
  }
  return result;
}

/**
 * Record the newest event seen for one cell.
 *
 * One home for the rule, because there are now two sources: the changes feed —
 * partner events, and this board's own arriving late — and the answer to a write
 * this board made. `nextCellBase` keeps whichever is newer by `(recorded_at, id)`,
 * the record layer's own ordering, so an old page of catch-up history and a
 * replayed answer about an older operation both leave a newer base alone.
 */
function noteCellBase(cell: string, event: CellBase | null | undefined): void {
  if (!event?.id) return;
  // Identity and time only. A feed event carries values too, and none of them
  // belong in this map — the board's values come from a snapshot, and this is a
  // base, not a value.
  const seen = { id: event.id, recorded_at: event.recorded_at ?? null };
  const merged = nextCellBase(state.fieldBase.get(cell) || null, seen);
  if (merged) state.fieldBase.set(cell, merged);
}

/** The cell, named the way a person reading a toast about it would name it. */
function cellSubject(dealId: string, field: string): string {
  return `${fieldLabel(field)} on ${state.deals.get(dealId)?.name || "this record"}`;
}

/** Where an answer must appear: inside the modal the control was pressed in. */
function writeSurfaceFor(trigger: Node | null): "dialog" | "toast" {
  const dialog = $<HTMLDialogElement>("#dealDialog");
  return trigger && dialog?.open && dialog.contains(trigger) ? "dialog" : "toast";
}

/**
 * Put the answer where the person is actually looking.
 *
 * A dialog opened with showModal() is in the top layer — above every z-index and
 * behind its own backdrop — so a toast raised while #dealDialog is open is
 * dimmed, blurred and unreadable, and the row control that would act on it is
 * behind the same backdrop. The sentence goes INSIDE the dialog instead, and
 * carries the same deliberate retry the row carries: the same operation, the
 * same key, never a fresh one. It takes the keyboard because it is the answer to
 * what was just pressed here.
 *
 * It belongs to the dialog's own content: re-opening a record rebuilds it away,
 * and every settled answer on this path closes the dialog, so nothing has to
 * remember to take it down.
 *
 * @returns true when the notice was placed; false when no deal dialog is open
 *   and the caller should say it the ordinary way.
 */
function showDealDialogNotice(message: string, retryCell: string | null = null): boolean {
  const dialog = $<HTMLDialogElement>("#dealDialog");
  if (!dialog?.open) return false;
  const host = $(".deal-content", dialog) || $("#dealDetail");
  if (!host) return false;
  let notice = $("#dealNotice", dialog);
  if (!notice) {
    notice = document.createElement("div");
    notice.id = "dealNotice";
    notice.className = "parking-banner";
    notice.setAttribute("role", "alert");
    notice.setAttribute("tabindex", "-1");
    host.prepend(notice);
  }
  notice.replaceChildren(
    ...childNodes([
      el("b", null, String(message ?? "")),
      retryCell ? resendFieldButton(retryCell, "Send this change again") : null,
    ]),
  );
  ($("[data-retry-write]", notice) || notice).focus({ preventScroll: true });
  return true;
}

/**
 * Say what happened to a change — and only what is known — where it can be read.
 *
 * A refusal names the server's own reason; an unanswered write says it could not
 * be confirmed and stays retryable under its own key; a cell whose earlier write
 * is still unresolved says so rather than quietly taking a different intent; an
 * answer that arrived after the feed moved says which value the board is showing.
 *
 * Three surfaces, because a modal changes what "visible" means: a form owns its
 * own error line and keeps its draft, a control pressed inside the deal dialog is
 * answered inside that dialog, and everything else is the toast. Whatever the
 * surface, an operation still unresolved carries its retry with it.
 *
 * The board is redrawn first — deliberately without the `userIsEditing()` guard
 * the feed path uses, because the edit being corrected is the one the person just
 * made: a select left showing a value the server never took is the failure this
 * slice exists to remove, and the row's Retry has to appear with the sentence.
 */
function reportCellWrite(
  dealId: string,
  field: string,
  result: FieldWriteResult,
  { surface = "toast" }: { surface?: "toast" | "dialog" | "inline" } = {},
): FieldWriteResult {
  renderBoardOnly();
  if (state.nextDealSaves && result.code === "version_conflict") {
    const focused = document.activeElement;
    void requireBoardSync()
      .requestRefresh("conflict")
      .then(({ applied }) => {
        if (applied && focused === document.activeElement && focused?.matches("#rows select")) renderBoardOnly();
      });
  }
  if (surface === "inline" && result.status !== "ok") return result;
  const message = fieldWriteMessage(result, cellSubject(dealId, field));
  if (!message) return result;
  const retryCell = result.status === "unknown" || result.status === "blocked" ? result.pending?.cell || null : null;
  if (surface === "dialog" && showDealDialogNotice(message, retryCell)) return result;
  showToast(message, { error: result.status !== "ok" });
  return result;
}

/**
 * The server accepted this operation, and the board has since learned something
 * newer about the same cell.
 *
 * The request's value is NOT written to the row. This cell's base has moved past
 * the one the operation was built on, to an event that operation did not commit —
 * its own event arriving on the feed is recognised and does not come here — so
 * applying the value, and HOLDING it against the next snapshot the way
 * confirmLocalWrite does, would put a stale value on the board and then defend it
 * against the truth.
 *
 * What happens instead is what the board does anywhere else it does not know:
 * mark the record changed, ask for an authoritative read, and say plainly which
 * value is on screen. No event id is invented, nothing is inferred about who
 * wrote what, and the read — not this function — decides what the cell holds.
 */
function reconcileNewerState(
  dealId: string,
  field: string,
  result: FieldWriteResult,
  options: { surface?: "toast" | "dialog" | "inline" } = {},
): FieldWriteResult {
  state.changed.add(dealId);
  void requireBoardSync().requestRefresh("after-write");
  return reportCellWrite(dealId, field, result, options);
}

/**
 * Send an unconfirmed cell change again, exactly as it was sent.
 *
 * Deliberate and person-driven: nothing on a timer re-sends a write nobody asked
 * to re-send. It goes back through the ordinary write path, which is what keeps
 * the key, the base and the value identical.
 */
async function retryCellWrite(cell: string | undefined, trigger: Node | null = null) {
  if (!cell) {
    renderBoardOnly();
    return null;
  }
  const entry = pendingCommand(state.fieldWrites, cell);
  if (!entry) {
    renderBoardOnly();
    return null;
  }
  const deal = String(entry.request.deal ?? "");
  const field = String(entry.request.field ?? "");
  const value = entry.request.value;
  // The retry is answered on the surface it was asked from: a Retry pressed in
  // the deal dialog is answered in the deal dialog, not under its backdrop.
  const options = { surface: writeSurfaceFor(trigger) };
  // Retained operating_state writes always hold an OperatingStatePatch payload.
  if (field === "operating_state") return patchOperatingState(deal, value as OperatingStatePatch, options);
  return patchField(deal, field, value, options);
}

async function patchField(
  dealId: string,
  field: string,
  value: unknown,
  options: { surface?: "toast" | "dialog" | "inline" } = {},
) {
  const result = await sendCellWrite(dealId, field, value);
  if (result.status === "conflict" && isRecord(result.conflict)) {
    // Conflict payloads from patchDealField carry conflict_id, field, a, and b.
    showConflict(result.conflict as unknown as FieldConflict);
    return result;
  }
  if (result.status !== "ok") return reportCellWrite(dealId, field, result, options);
  if (result.superseded) return reconcileNewerState(dealId, field, result, options);
  const deal = confirmLocalWrite(dealId, { [field]: value });
  renderBoardOnly();
  showToast(`${deal?.name || "Deal"} updated`);
  return result;
}

async function patchOperatingState(
  dealId: string,
  value: OperatingStatePatch,
  options: { surface?: "toast" | "dialog" | "inline" } = {},
) {
  const result = await sendCellWrite(dealId, "operating_state", value);
  if (result.status === "conflict" && isRecord(result.conflict)) {
    // Conflict payloads from patchDealField carry conflict_id, field, a, and b.
    showConflict(result.conflict as unknown as FieldConflict);
    return result;
  }
  if (result.status !== "ok") return reportCellWrite(dealId, "operating_state", result, options);
  if (result.superseded) {
    // An answer is an answer: the dialog closes exactly as it does on the plain
    // ok path. Only the value is withheld, because the board knows something
    // newer about this record's active-work state than this operation does.
    const dealDialog = $<HTMLDialogElement>("#dealDialog");
    if (dealDialog?.open) dealDialog.close();
    return reconcileNewerState(dealId, "operating_state", result, options);
  }
  const deal = confirmLocalWrite(dealId, {
    operating_state: value.state,
    parking_reason: value.state === "parked" ? value.reason : null,
    parking_note: value.state === "parked" ? value.note || null : null,
    parked_at: value.state === "parked" ? new Date().toISOString() : null,
    parked_by: value.state === "parked" ? state.selfActor : null,
  });
  const dealDialog = $<HTMLDialogElement>("#dealDialog");
  if (dealDialog?.open) dealDialog.close();
  render();
  showToast(
    value.state === "parked" ? `${deal?.name || "Deal"} parked` : `${deal?.name || "Deal"} restored to active work`,
  );
  return result;
}

function appWrite(
  operationKey: string,
  args: Record<string, unknown>,
  send: (retained: Readonly<CommandRequest>, binding: string | null) => Promise<unknown>,
) {
  state.commands ||= createRetainedCommands({ scope: () => state.selfActor });
  return state.commands.send(operationKey, args, send);
}

type OpenFormOptions = {
  context?: string;
  title: string;
  submit?: string;
  form: DealRoomForm | DomChild[];
  national?: { name: string | null; disabled: boolean };
  onSubmit: (data: FormData) => Promise<unknown>;
  operationKey?: string | null;
  draftKey?: string | null;
  reviewed?: unknown;
};

let formView: DealRoomFormHandle | null = null;
function mountOpenFormBody(
  form: DealRoomForm | DomChild[],
  national: { name: string | null; disabled: boolean } | undefined,
): void {
  const body = $("#dialogBody");
  if (!body) return;
  formView?.dispose();
  if (Array.isArray(form)) {
    body.replaceChildren(
      ...childNodes(
        national
          ? [
              national.name
                ? el(
                    "p",
                    null,
                    "Check creation outcome for ",
                    String(national.name ?? ""),
                    " before starting another record.",
                  )
                : "",
              "\n        ",
              el("fieldset", { id: "nationalCreationFields", disabled: national.disabled ? "" : null }, form),
            ]
          : form,
      ),
    );
    formView = null;
  } else {
    formView = mountDealRoomForm(body, form, national);
  }
  if (!Array.isArray(form) && form.kind === "park") {
    const note = $<HTMLTextAreaElement>("#parkingNote");
    if (note) bindNoteBullets(note);
  }
}

function attachFormDraft(
  draftKey: string | null,
  reviewed: unknown,
  form: DealRoomForm | DomChild[],
  stepDate: DealDateHandle | null,
): FormDraft | null {
  if (!draftKey) return null;
  state.formDrafts ||= new Map();
  const draft: FormDraft = state.formDrafts.get(draftKey) || { values: {}, reviewed };
  state.formDrafts.set(draftKey, draft);
  const isPendingNextStep = !Array.isArray(form) && form.kind === "next-step" && form.pending;
  for (const control of $$<FormControlElement>("#dialogBody [name]")) {
    if (control === stepDate?.field) {
      if (!isPendingNextStep && Object.hasOwn(draft.values, control.name)) {
        stepDate.setValue(draft.values[control.name] ?? "");
      }
      continue;
    }
    if (Object.hasOwn(draft.values, control.name)) control.value = draft.values[control.name] ?? "";
    control.addEventListener("input", () => {
      draft.values[control.name] = control.value;
    });
  }
  return draft;
}

function renderFormReviewConflict(draft: FormDraft | null): void {
  $("#reviewCurrentValues")?.remove();
  if (!draft?.conflict) return;
  const conflict = draft.conflict;
  const formError = $("#formError");
  if (!formError) return;
  formError.textContent = conflict.message;
  formError.hidden = false;
  const review = document.createElement("button");
  review.id = "reviewCurrentValues";
  review.type = "button";
  review.textContent = "Review current values";
  review.onclick = () => {
    draft.reviewed = conflict.current;
    delete draft.conflict;
    review.remove();
    formError.hidden = true;
  };
  formError.after(review);
}

function renderFormPendingState(operationKey: string | null, submit: string): void {
  if (!operationKey) return;
  const request = state.commands?.pending(operationKey);
  const submitButton = $("#dialogSubmit");
  if (!request) {
    for (const control of $$<FormControlElement>("#dialogBody input, #dialogBody textarea, #dialogBody select")) {
      control.disabled = false;
    }
    if (submitButton) submitButton.textContent = submit;
    return;
  }
  for (const control of $$<FormControlElement>("#dialogBody input, #dialogBody textarea, #dialogBody select")) {
    if (control.name && Object.hasOwn(request, control.name)) {
      const value = request[control.name];
      control.value = value == null ? "" : String(value);
    }
    control.disabled = true;
  }
  if (submitButton) submitButton.textContent = "Check outcome";
}

function formErrorDetail(error: unknown, hasRetained: boolean): string {
  if (hasRetained) {
    return "Outcome unknown. Check outcome replays the original request. Keep this tab open until it is confirmed.";
  }
  const payload =
    typeof error === "object" &&
    error !== null &&
    "payload" in error &&
    typeof error.payload === "object" &&
    error.payload !== null
      ? error.payload
      : null;
  const hint = payload && "hint" in payload && typeof payload.hint === "string" ? payload.hint : null;
  const code = payload && "error" in payload && typeof payload.error === "string" ? payload.error : null;
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
        ? error.message
        : String(error);
  return hint || code || message;
}

function applyFormSubmitError(
  error: unknown,
  draft: FormDraft | null,
  operationKey: string | null,
  submit: string,
  stepDate: ReturnType<typeof mountDealDate> | null,
): void {
  const formError = $("#formError");
  const hasRetained = Boolean(operationKey && state.commands?.pending(operationKey));
  if (formError) {
    formError.textContent = formErrorDetail(error, hasRetained);
    formError.hidden = false;
  }
  if (
    draft &&
    typeof error === "object" &&
    error !== null &&
    "replacementConflict" in error &&
    typeof error.replacementConflict === "object" &&
    error.replacementConflict !== null
  ) {
    // replacementConflict is attached by reviewedReplacementVersion / nextStepForm conflict paths.
    draft.conflict = error.replacementConflict as FormDraftConflict;
    renderFormReviewConflict(draft);
  }
  renderFormPendingState(operationKey, submit);
  if (stepDate) {
    stepDate.setValue(stepDate.field.value);
    stepDate.setDisabled(stepDate.field.disabled);
  }
}

function captureFormSubmitData(
  event: SubmitEvent,
  dialogForm: HTMLFormElement,
  draft: FormDraft | null,
  stepDate: ReturnType<typeof mountDealDate> | null,
): FormData | null {
  const targetForm =
    typeof HTMLFormElement !== "undefined" && event.currentTarget instanceof HTMLFormElement
      ? event.currentTarget
      : dialogForm;
  if (draft) {
    draft.values = Object.fromEntries(
      [...new FormData(targetForm).entries()].map(([key, value]) => [key, typeof value === "string" ? value : ""]),
    );
  }
  const data = new FormData(targetForm, event.submitter ?? undefined);
  if (stepDate && data.has("next_date")) {
    if (stepDate.day === undefined) {
      stepDate.field.reportValidity();
      return null;
    }
    data.set("next_date", stepDate.day ?? "");
  }
  return data;
}

function openForm({
  context = "Deal Room",
  title,
  submit = "Save",
  form,
  national,
  onSubmit,
  operationKey = null,
  draftKey = null,
  reviewed = undefined,
}: OpenFormOptions): void {
  const dialog = $<HTMLDialogElement>("#formDialog");
  const contextNode = $("#dialogContext");
  if (contextNode) contextNode.textContent = context;
  const titleNode = $("#dialogTitle");
  if (titleNode) titleNode.textContent = title;
  const submitNode = $<HTMLButtonElement>("#dialogSubmit");
  if (submitNode) {
    submitNode.textContent = submit;
    submitNode.classList.replace("secondary", "primary");
  }
  mountOpenFormBody(form, national);
  const formError = $("#formError");
  if (formError) formError.hidden = true;
  let draft: FormDraft | null = null;
  const stepDateInput = !Array.isArray(form) && form.kind === "next-step" ? $<HTMLInputElement>("#stepDate") : null;
  const stepDate = stepDateInput
    ? mountDealDate(stepDateInput, "When?", (raw) => {
        if (draft) draft.values.next_date = raw;
      })
    : null;
  draft = attachFormDraft(draftKey, reviewed, form, stepDate);
  renderFormReviewConflict(draft);
  renderFormPendingState(operationKey, submit);
  const dialogForm = $<HTMLFormElement>("#dialogForm");
  if (dialogForm) {
    dialogForm.onsubmit = async (event) => {
      event.preventDefault();
      if (draft?.conflict) {
        renderFormReviewConflict(draft);
        return;
      }
      const data = captureFormSubmitData(event, dialogForm, draft, stepDate);
      if (!data) return;
      const button = $<HTMLButtonElement>("#dialogSubmit");
      if (button) button.disabled = true;
      if (formError) formError.hidden = true;
      try {
        if ((await onSubmit(data)) !== false) {
          if (draftKey) state.formDrafts?.delete(draftKey);
          dialog?.close();
        }
      } catch (error) {
        applyFormSubmitError(error, draft, operationKey, submit, stepDate);
      } finally {
        if (button) button.disabled = false;
      }
    };
  }
  // One dialog element serves every form, so a form raised FROM a form — the
  // conflict chooser opened while the park form is still up — is a content
  // swap, not a second opening. showModal() on an already-open dialog throws,
  // and that exception used to land on the error line the submit handler had
  // just cleared: the person got the conflict chooser with a browser message
  // above it. The body and the submit handler are already replaced above; this
  // only has to make the dialog visible when it is not.
  if (dialog && !dialog.open) dialog.showModal();
  // eslint-disable-next-line no-restricted-syntax -- A single focus callback runs after each dialog opens and performs no reads.
  if (dialog) setTimeout(() => $("input,textarea,select", dialog)?.focus(), 0);
}

function reviewedReplacementVersion(
  reviewed: Record<string, unknown> | undefined,
  current: Record<string, unknown>,
  fields: readonly string[],
  draftKey: string,
): number {
  const version = (record: unknown): unknown => {
    if (typeof record !== "object" || record === null) return undefined;
    const obj = record;
    const base = "base_version" in obj ? obj.base_version : undefined;
    const ver = "version" in obj ? obj.version : undefined;
    const clientVer = "client_version" in obj ? obj.client_version : undefined;
    return base ?? ver ?? clientVer;
  };
  const expected = version(state.formDrafts?.get(draftKey)?.reviewed || reviewed);
  const fresh = version(current);
  if (
    typeof expected !== "number" ||
    typeof fresh !== "number" ||
    !Number.isSafeInteger(expected) ||
    !Number.isSafeInteger(fresh) ||
    expected < 1 ||
    fresh < 1
  ) {
    throw new Error("The current version is unavailable. Reopen this record before saving.");
  }
  if (fresh !== expected) {
    const detail = fields
      .map((field) => `${field.replaceAll("_", " ")}: ${current[field] ?? "Not recorded"}`)
      .join("; ");
    const message = `This record changed. Current ${detail}. Your draft is kept. Review current values before saving.`;
    throw Object.assign(new Error(message), {
      payload: { error: "version_conflict", hint: message },
      replacementConflict: { current, message },
    });
  }
  return fresh;
}

type EngineStepSnapshot = {
  seen: number;
  currentStep: ReturnType<typeof partnerDealStep>;
};

async function buildNextStepRequest(
  dealId: string,
  deal: DealRecord,
  data: FormData,
  actor: string | null,
  fromEngine: boolean,
  draftKey: string,
  reviewed: EngineStepSnapshot | undefined,
): Promise<NextStepRequest> {
  let version: { seen_change_id: number; seen_current_step: unknown } | { base_version: number };
  if (fromEngine) {
    // Engine next-step drafts store an EngineStepSnapshot as their reviewed value.
    const snapshot = (state.formDrafts?.get(draftKey)?.reviewed ?? reviewed) as EngineStepSnapshot | undefined;
    const seen_current_step = dealStepVersion(snapshot?.currentStep);
    if (state.selfActor !== actor || !snapshot || seen_current_step === undefined) {
      throw new Error("The current next step could not be verified. Reopen the deal and try again.");
    }
    version = { seen_change_id: snapshot.seen, seen_current_step };
  } else {
    const current = (await state.client?.getDeal(dealId))?.deal;
    if (current?.id !== dealId) throw new Error("The current record could not be verified. No write was sent.");
    state.deals.set(dealId, { ...deal, ...current });
    version = { base_version: reviewedReplacementVersion(deal, current, ["next_step", "next_date"], draftKey) };
  }
  const rawDate = data.get("next_date");
  return {
    deal: dealId,
    text: String(data.get("text") || "").trim(),
    next_date: typeof rawDate === "string" && rawDate ? rawDate : null,
    ...version,
    idempotency_key: uuidv4(),
  };
}

function setNextStepControlsLocked(request: NextStepRequest | null): void {
  const stepText = $<HTMLTextAreaElement>("#stepText");
  const stepDate = $<HTMLInputElement>("#stepDate");
  const submitButton = $("#dialogSubmit");
  if (request) {
    if (stepText) {
      stepText.value = request.text;
      stepText.disabled = true;
    }
    if (stepDate) {
      stepDate.value = request.next_date || "";
      stepDate.disabled = true;
    }
    if (submitButton) submitButton.textContent = "Check outcome";
    return;
  }
  if (stepText) stepText.disabled = false;
  if (stepDate) stepDate.disabled = false;
  if (submitButton) submitButton.textContent = "Set next step";
}

function nextStepErrorMeta(error: unknown): {
  pendingRequest: unknown;
  code: unknown;
  status: unknown;
  payloadError: unknown;
} {
  if (typeof error !== "object" || error === null) {
    return { pendingRequest: undefined, code: undefined, status: undefined, payloadError: undefined };
  }
  const payload =
    "payload" in error && typeof error.payload === "object" && error.payload !== null ? error.payload : null;
  return {
    pendingRequest: "pendingRequest" in error ? error.pendingRequest : undefined,
    code: "code" in error ? error.code : undefined,
    status: "status" in error ? error.status : undefined,
    payloadError: payload && "error" in payload ? payload.error : undefined,
  };
}

async function handleNextStepSubmitError(
  error: unknown,
  dealId: string,
  request: NextStepRequest | undefined,
  checking: boolean,
  fromEngine: boolean,
  readStep: () => Promise<EngineStepSnapshot>,
): Promise<never> {
  if (!request) throw error;
  const outcome = classifyCommandOutcome({ error });
  const meta = nextStepErrorMeta(error);
  const keepPending =
    Boolean(meta.pendingRequest) ||
    meta.code === "session_changed" ||
    (outcome.status === "unknown" && (checking || outcome.reason !== "offline")) ||
    (checking && (meta.status === 401 || meta.status === 403));
  if (keepPending) {
    // The write may have landed. Keep its text, date and key intact until
    // CARR answers a deliberate replay of that same request.
    setNextStepControlsLocked(request);
    throw new Error(commandMessage(outcome, "Next step") ?? "Next step could not be confirmed.");
  }
  state.nextStepRequests.delete(dealId); // Definitive refusal or a local offline no-send.
  setNextStepControlsLocked(null);
  if (fromEngine && (meta.payloadError ?? meta.code) === "version_conflict") {
    const current = await readStep();
    const dueOn = typeof current.currentStep?.due_on === "string" ? current.currentStep.due_on : null;
    const message = `The next step changed. Current next step: ${current.currentStep?.description || "None"} (${formatCalendarDate(dueOn) || "no date"}). Review it before saving again.`;
    throw Object.assign(new Error(message), { replacementConflict: { current, message } });
  }
  throw error;
}

async function nextStepForm(dealId: string): Promise<void> {
  const deal = state.deals.get(dealId);
  if (!deal) return;
  const pending = state.nextStepRequests.get(dealId);
  const actor = state.selfActor;
  const fromEngine = Boolean(state.nextDealSaves && Number.isSafeInteger(deal.seen));
  const draftKey = fromEngine ? `next-step:${actor}:${dealId}` : `next-step:${dealId}`;
  const readStep = async (): Promise<EngineStepSnapshot> => {
    const detail = await state.client?.getDeal(dealId);
    if (
      detail?.deal?.id !== dealId ||
      typeof detail.deal.seen !== "number" ||
      !Number.isSafeInteger(detail.deal.seen) ||
      !actor ||
      state.selfActor !== actor
    ) {
      throw new Error("The current next step could not be read. Reopen the deal and try again.");
    }
    return { seen: detail.deal.seen, currentStep: partnerDealStep(detail, actor) };
  };
  const reviewed = fromEngine && !pending ? await readStep() : undefined;
  const kept = state.formDrafts?.get(draftKey);
  if (reviewed && kept && !kept.conflict && Object.keys(kept.values).length === 0) {
    state.formDrafts?.delete(draftKey);
  }
  // Engine next-step drafts store an EngineStepSnapshot as their reviewed value.
  const reviewedSnapshot = (state.formDrafts?.get(draftKey)?.reviewed ?? reviewed) as EngineStepSnapshot | undefined;
  const step = reviewedSnapshot?.currentStep;
  const stepDue = typeof step?.due_on === "string" ? step.due_on : "";
  const date = fromEngine ? (stepDue >= businessDay() ? stepDue : "") : (deal.next_date ?? "");
  openForm({
    draftKey,
    reviewed,
    title: `Next step — ${deal.name}`,
    submit: pending ? "Check outcome" : "Set next step",
    form: {
      kind: "next-step",
      text: pending?.text ?? (fromEngine ? String(step?.description ?? "") : (deal.next_step ?? "")),
      date: pending ? (pending.next_date ?? "") : date,
      pending: Boolean(pending),
    },
    onSubmit: async (data) => {
      if (state.nextStepInFlight.has(dealId)) {
        throw new Error("Next step is still being sent. Wait for the server to answer.");
      }
      const checking = state.nextStepRequests.has(dealId);
      let request = state.nextStepRequests.get(dealId);
      state.nextStepInFlight.add(dealId);
      try {
        if (!request) {
          request = await buildNextStepRequest(dealId, deal, data, actor, fromEngine, draftKey, reviewed);
          state.nextStepRequests.set(dealId, request);
        }
        await state.client?.setNextStep(request);
      } catch (error) {
        await handleNextStepSubmitError(error, dealId, request, checking, fromEngine, readStep);
      } finally {
        state.nextStepInFlight.delete(dealId);
      }
      state.nextStepRequests.delete(dealId);
      // A replay can confirm an older action after a partner made a newer one.
      // Read the current board instead of painting the replay over it.
      const current =
        checking || fromEngine || !request
          ? state.deals.get(dealId)
          : confirmLocalWrite(dealId, { next_step: request.text, next_date: request.next_date });
      if (checking || fromEngine) void state.boardSync?.requestRefresh("after-write");
      showToast(`Next step confirmed on ${current?.name || deal.name}`);
      renderBoardOnly();
    },
  });
}

function parkDealForm(dealId: string): void {
  const deal = state.deals.get(dealId);
  if (!deal) return;
  openForm({
    context: "Active work",
    title: `Park — ${deal.name}`,
    submit: "Park record",
    form: { kind: "park" },
    onSubmit: async (data) => {
      const result = await patchOperatingState(
        dealId,
        {
          state: "parked",
          reason: String(data.get("reason")),
          note: String(data.get("note") || "").trim() || null,
        },
        { surface: "inline" },
      );
      // Only a parked record closes this form. An answer that did not park it —
      // refused, or never confirmed — keeps the reason and the note the partner
      // typed, and says why on the form's own error line instead of in a toast
      // over a dialog that has already thrown the draft away.
      if (result.status !== "ok") {
        const resultMessage = "message" in result && typeof result.message === "string" ? result.message : null;
        throw new Error(result.hint || resultMessage || "This record was not parked.");
      }
    },
  });
}

// Producer tools.js@804a3794: typed HTTPS sources and non-future observations,
// with source indexes for all five required fields. Never invent research.
function nationalResearchEvidence(data: FormData) {
  const observed = new Date(String(data.get("research_observed_at") || ""));
  if (!Number.isFinite(observed.getTime()) || observed.getTime() > Date.now() + 300000) {
    throw new Error("Enter when you reviewed the research sources; the time cannot be in the future.");
  }
  const sources: { url: string; observed_at: string }[] = [];
  const field_evidence: Record<string, number[]> = {};
  for (const field of ["name", "company", "phone", "specialty", "market"]) {
    const url = parseHttpsResearchUrl(String(data.get(`research_${field}`) || "").trim(), field);
    let index = sources.findIndex((source) => source.url === url.href);
    if (index < 0) {
      index = sources.length;
      sources.push({ url: url.href, observed_at: observed.toISOString() });
    }
    field_evidence[field] = [index];
  }
  return {
    sources,
    field_evidence,
    discrepancies: String(data.get("research_discrepancies") || "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  };
}

function parseHttpsResearchUrl(raw: string, field: string): URL {
  let url: URL | undefined;
  try {
    url = new URL(raw);
  } catch (error) {
    if (!(error instanceof TypeError)) {
      const name = typeof error === "object" && error !== null && "name" in error ? error.name : undefined;
      console.warn("Could not parse the research source URL", { name });
    }
  }
  if (url?.protocol !== "https:") {
    throw new Error(
      `Research evidence needs an HTTPS source for ${field}. Review and link that source before creating the record.`,
    );
  }
  return url;
}

type NationalCreationFormOptions = {
  operationKey: string;
  context: string;
  title: string;
  submit: string;
  form: DealRoomForm | DomChild[];
  request: (data: FormData) => Record<string, unknown>;
  send: (args: Readonly<CommandRequest>) => Promise<Record<string, unknown>>;
  receiptId: string;
  success: string;
  accountId?: string;
  separate?: string;
  chooseCompany?: boolean;
};

function renderNationalCandidateRows(
  confirmation: NationalConfirmation,
  pending: CommandState[string] | undefined,
  held: boolean,
) {
  return confirmation.candidates.map((candidate, index) => {
    const { id, name, is_national_account, unavailable } = candidate;
    const description = `nationalCompanyName${index}`;
    const details = nameMatchDetails(candidate);
    const status =
      pending?.request.company_id === id
        ? "Checking creation outcome."
        : unavailable
          ? "This company is no longer available."
          : "";
    const disabled = { disabled: held || unavailable ? "" : null };
    return el(
      "li",
      null,
      el("span", { id: description }, String([name, details].filter(Boolean).join(" · ") ?? "")),
      "\n        ",
      status ? el("small", { role: "status" }, status) : "",
      "\n        ",
      is_national_account === true
        ? el(
            "button",
            {
              class: "secondary",
              type: "button",
              "data-open-candidate": id ?? "",
              "aria-describedby": description,
              ...disabled,
            },
            "Open account",
          )
        : el(
            "button",
            {
              class: "primary",
              type: "submit",
              name: "company_id",
              value: id ?? "",
              "aria-describedby": description,
              formnovalidate: "",
              ...disabled,
            },
            "\n            Make this company a national account",
          ),
      "\n      ",
    );
  });
}

function wireNationalCandidatesPanel(key: string, onEdit: () => void): void {
  const panel = $("#nationalCandidates");
  if (panel) {
    panel.onclick = async (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const button = target.closest<HTMLButtonElement>("[data-open-candidate]");
      if (!button || button.disabled) return;
      const id = button.dataset.openCandidate ?? null;
      const hasAccount = () => state.accounts.some((item) => item.account_client_id === id);
      if (!hasAccount()) {
        await loadHome().catch((error: unknown) => {
          const name = typeof error === "object" && error !== null && "name" in error ? error.name : undefined;
          if (!state.accessDenied && name !== "AbortError") {
            console.warn("Could not refresh the board to open an account", { name });
          }
        });
      }
      const formDialog = $<HTMLDialogElement>("#formDialog");
      if (!button.isConnected || !formDialog?.open || state.nationalCreations[key]) return;
      if (!hasAccount()) {
        const formError = $("#formError");
        if (formError) {
          formError.textContent = "This account could not be opened. Try again.";
          formError.hidden = false;
        }
        return;
      }
      delete state.nationalConfirmations[key];
      formDialog.close();
      openNationalAccount(id);
      $("#accountBack")?.focus();
    };
  }
  const editButton = $("#nationalEditDetails");
  if (editButton) editButton.onclick = onEdit;
}

function hydrateNationalCreationFields(retained: Readonly<CommandRequest> | undefined): void {
  if (!retained) return;
  const values: Record<string, unknown> = { ...retained, client_mode: retained.research_evidence ? "new" : "existing" };
  const rawEvidence = retained.research_evidence;
  if (
    typeof rawEvidence === "object" &&
    rawEvidence !== null &&
    "sources" in rawEvidence &&
    "field_evidence" in rawEvidence
  ) {
    // Retained research_evidence comes directly from nationalResearchEvidence().
    const evidence = rawEvidence as ReturnType<typeof nationalResearchEvidence>;
    for (const [field, indexes] of Object.entries(evidence.field_evidence)) {
      const firstIndex = indexes[0];
      if (firstIndex !== undefined) values[`research_${field}`] = evidence.sources[firstIndex]?.url ?? "";
    }
    const firstSource = evidence.sources[0];
    if (firstSource) {
      const observed = new Date(firstSource.observed_at);
      values.research_observed_at = new Date(observed.getTime() - observed.getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16);
    }
    values.research_discrepancies = evidence.discrepancies.join("\n");
  }
  for (const [name, value] of Object.entries(values)) {
    const input = $<FormControlElement>(`#nationalCreationFields [name="${name}"]`);
    if (input) input.value = value == null ? "" : String(value);
  }
}

function isNationalCandidateList(value: unknown): value is NationalCandidate[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (candidate) =>
        typeof candidate === "object" &&
        candidate !== null &&
        "id" in candidate &&
        typeof candidate.id === "string" &&
        "name" in candidate &&
        typeof candidate.name === "string",
    )
  );
}

function needsNationalConfirmation(
  separate: string | undefined,
  result: Record<string, unknown> | null | undefined,
  startedRequest: Readonly<CommandRequest>,
): result is Record<string, unknown> & { candidates: NationalCandidate[]; hint?: string } {
  return Boolean(
    separate &&
      result?.needs_confirm === true &&
      result.ok !== false &&
      !result.error &&
      !result.conflict &&
      !startedRequest.force_new &&
      !startedRequest.company_id &&
      isNationalCandidateList(result.candidates),
  );
}

function validateNationalCreationReceipt(
  result: Record<string, unknown> | null | undefined,
  receiptId: string,
  accountId: string | undefined,
  startedRequest: Readonly<CommandRequest>,
): void {
  const receiptValue = result ? result[receiptId] : undefined;
  if (
    result?.ok !== true ||
    result.needs_confirm ||
    result.error ||
    result.conflict ||
    typeof receiptValue !== "string" ||
    !receiptValue.trim() ||
    (accountId && !startedRequest.next_deal_save && result.account_client_id !== accountId)
  ) {
    if (result?.ok === false || result?.error) {
      const hint = typeof result.hint === "string" ? result.hint : undefined;
      const errCode = typeof result.error === "string" ? result.error : "creation_refused";
      throw Object.assign(new Error(hint || "Creation was refused. Review the fields before trying again."), {
        payload: { error: errCode, hint },
      });
    }
    throw new Error("Creation could not be confirmed. Check creation outcome before starting another record.");
  }
}

function extractPayloadRefusal(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("payload" in error)) return undefined;
  const payload = error.payload;
  if (typeof payload !== "object" || payload === null || !("error" in payload)) return undefined;
  return typeof payload.error === "string" ? payload.error : undefined;
}

function updateNationalCandidatesOnFailure(
  confirmation: NationalConfirmation | null | undefined,
  startedRequest: Readonly<CommandRequest>,
  chooseCompany: boolean | undefined,
  refusal: string | undefined,
  unknown: boolean,
  renderCandidates: () => void,
): void {
  if (chooseCompany) {
    const rejected = confirmation?.candidates.find(({ id }) => id === startedRequest.company_id);
    if (rejected && refusal === "not_found") rejected.unavailable = true;
    if (rejected && refusal === "already_national_account") rejected.is_national_account = true;
    renderCandidates();
    return;
  }
  for (const button of $$<HTMLButtonElement>("#nationalCandidates button")) button.disabled = unknown;
  const confirm = $<HTMLInputElement>('[name="confirm_separate"]');
  if (confirm) {
    confirm.disabled = unknown;
    if (!unknown) confirm.checked = false;
  }
}

function handleNationalCreationFailure(
  error: unknown,
  key: string,
  pending: CommandState[string] | undefined,
  startedRequest: Readonly<CommandRequest>,
  confirmation: NationalConfirmation | null | undefined,
  chooseCompany: boolean | undefined,
  separate: string | undefined,
  submit: string,
  renderCandidates: () => void,
): never {
  const classified = classifyCommandOutcome({ error });
  const outcome: CommandOutcome = classified.reason === "offline" && pending ? pending : classified;
  const unknown = outcome.status === "unknown" && outcome.reason !== "offline";
  state.nationalCreations = settleCommand(state.nationalCreations, key, unknown ? outcome : { status: "refused" });
  const fieldsNode = $<HTMLFieldSetElement>("#nationalCreationFields");
  if (fieldsNode) fieldsNode.disabled = unknown || Boolean(confirmation);
  const refusal = extractPayloadRefusal(error);
  updateNationalCandidatesOnFailure(confirmation, startedRequest, chooseCompany, refusal, unknown, renderCandidates);
  const submitNode = $("#dialogSubmit");
  if (submitNode) {
    submitNode.textContent = unknown ? "Check creation outcome" : confirmation ? `Create ${separate}` : submit;
  }
  if (unknown) throw new Error(commandMessage(outcome, "Creation") ?? "Creation could not be confirmed.");
  if (refusal === "research_evidence_required") {
    throw new Error(
      "Research evidence is required: the sub-client name did not match an existing client under this account. Choose New sub-client and provide reviewed sources.",
    );
  }
  throw error;
}

function resolveNationalCreationArgs(
  data: FormData,
  pending: CommandState[string] | undefined,
  confirmation: NationalConfirmation | null | undefined,
  chooseCompany: boolean | undefined,
  separate: string | undefined,
  request: (data: FormData) => Record<string, unknown>,
): Record<string, unknown> | null {
  const company = chooseCompany ? confirmation?.candidates.find(({ id }) => id === data.get("company_id")) : undefined;
  if (company?.unavailable || company?.is_national_account === true) return null;
  if (!pending && confirmation && !company && data.get("confirm_separate") !== "on") {
    throw new Error(`Confirm this is a ${separate} before creating it.`);
  }
  if (pending?.request) return pending.request;
  if (confirmation) {
    return { ...confirmation.request, ...(company ? { company_id: company.id } : { force_new: true }) };
  }
  return request(data);
}

function nationalCreationForm({
  operationKey,
  context,
  title,
  submit,
  form,
  request,
  send,
  receiptId,
  success,
  accountId,
  separate,
  chooseCompany,
}: NationalCreationFormOptions): void {
  const actor = state.selfActor;
  const key = `${actor}:${operationKey}`;
  const held = state.nationalCreations[key];
  let resolvedForm = form;
  if (!Array.isArray(resolvedForm) && resolvedForm.kind === "market-deal") {
    resolvedForm = { ...resolvedForm, existing: Boolean(held && !held.request.research_evidence) };
  }
  let confirmation: NationalConfirmation | null | undefined = state.nationalConfirmations[key];
  const renderCandidates = () => {
    const onEdit = () => {
      delete state.nationalConfirmations[key];
      confirmation = null;
      renderCandidates();
      const fieldsNode = $<HTMLFieldSetElement>("#nationalCreationFields");
      if (fieldsNode) fieldsNode.disabled = false;
      const submitNode = $("#dialogSubmit");
      if (submitNode) submitNode.textContent = submit;
      const formError = $("#formError");
      if (formError) formError.hidden = true;
    };
    const pending = state.nationalCreations[key];
    const isHeld = Boolean(pending);
    if (formView) {
      formView.candidates(
        confirmation
          ? {
              ...(confirmation.hint !== undefined ? { hint: confirmation.hint } : {}),
              candidates: confirmation.candidates,
              held: isHeld,
              onEdit,
            }
          : null,
      );
      return;
    }
    const separateButton = $("#dialogSubmit");
    if (separateButton) {
      separateButton.classList.toggle("primary", !confirmation || isHeld);
      separateButton.classList.toggle("secondary", Boolean(confirmation) && !isHeld);
    }
    $("#nationalCandidates")?.remove();
    if (!confirmation) return;
    const candidateRows = renderNationalCandidateRows(confirmation, pending, isHeld);
    $("#dialogBody")?.append(
      ...childNodes(
        el(
          "div",
          { id: "nationalCandidates" },
          "\n      ",
          el("p", null, String(confirmation.hint ?? "")),
          "\n      ",
          el("ul", { class: "national-company-choices" }, candidateRows),
          "\n      ",
          el(
            "div",
            { class: "field" },
            el(
              "label",
              null,
              el("input", {
                type: "checkbox",
                name: "confirm_separate",
                required: "",
                checked: pending?.request.force_new ? "" : null,
                disabled: isHeld ? "" : null,
              }),
              "\n        This is a separate company.",
            ),
          ),
          "\n      ",
          el(
            "button",
            { type: "button", class: "text-button", id: "nationalEditDetails", disabled: isHeld ? "" : null },
            "Edit account details",
          ),
          "\n    ",
        ),
      ),
    );
    wireNationalCandidatesPanel(key, onEdit);
  };
  const heldName = held ? String(held.request.name || held.request.deal_name || "") || null : null;
  openForm({
    context,
    title,
    submit: held ? "Check creation outcome" : confirmation ? `Create ${separate}` : submit,
    form: resolvedForm,
    national: { name: heldName, disabled: Boolean(held || confirmation) },
    onSubmit: async (data) => {
      if (state.selfActor !== actor || (accountId && account()?.account_client_id !== accountId)) {
        throw new Error(
          "The account or signed-in partner changed. Reopen this form in its original account and session.",
        );
      }
      const pending = state.nationalCreations[key];
      const args = resolveNationalCreationArgs(data, pending, confirmation, chooseCompany, separate, request);
      if (!args) return false;
      const started = beginCommand(state.nationalCreations, { operationKey: key, args, newKey: uuidv4 });
      if (!started.started) throw new Error("Creation is still being sent. Wait for the server to answer.");
      state.nationalCreations = started.state;
      const fieldsNode = $<HTMLFieldSetElement>("#nationalCreationFields");
      if (fieldsNode) fieldsNode.disabled = true;
      if (chooseCompany) renderCandidates();
      else for (const button of $$<HTMLButtonElement>("#nationalCandidates button")) button.disabled = true;
      try {
        const result = await send(started.request);
        if (needsNationalConfirmation(separate, result, started.request)) {
          state.nationalCreations = settleCommand(state.nationalCreations, key, { status: "conflict" });
          confirmation = {
            request: started.request,
            candidates: result.candidates,
            ...(typeof result.hint === "string" ? { hint: result.hint } : {}),
          };
          state.nationalConfirmations[key] = confirmation;
          renderCandidates();
          const submitNode = $("#dialogSubmit");
          if (submitNode) submitNode.textContent = `Create ${separate}`;
          $("#nationalCandidates li button")?.focus();
          return false;
        }
        validateNationalCreationReceipt(result, receiptId, accountId, started.request);
      } catch (error) {
        handleNationalCreationFailure(
          error,
          key,
          pending,
          started.request,
          confirmation,
          chooseCompany,
          separate,
          submit,
          renderCandidates,
        );
      }
      state.nationalCreations = settleCommand(state.nationalCreations, key, { status: "ok" });
      delete state.nationalConfirmations[key];
      // Creation is confirmed independently of whether the subsequent read works.
      showToast(success);
      try {
        await loadHome();
      } catch {
        showToast("Creation confirmed. The board could not refresh; reload to see the current records.");
      }
      return true;
    },
  });
  renderCandidates();
  hydrateNationalCreationFields(held?.request || confirmation?.request);
}

function marketAgentPicker(optional = false) {
  return [
    el(
      "div",
      { class: "field" },
      el("label", { for: "agentSearch" }, "Search people"),
      "\n    ",
      el("input", { id: "agentSearch", maxlength: "100" }),
      "\n    ",
      el("button", { id: "agentFind", type: "button", class: "btn" }, "Find people"),
      "\n    ",
      el("small", { id: "agentSearchStatus", role: "status" }),
    ),
    "\n    ",
    el(
      "div",
      { class: "field" },
      el("label", { for: "agentPerson" }, "Market agent", optional ? " (optional)" : ""),
      "\n    ",
      el(
        "select",
        { id: "agentPerson", name: "agent_party_id", required: optional ? null : "" },
        el("option", { value: "" }, optional ? "No market agent" : "Choose a person"),
      ),
    ),
  ];
}

function wireMarketAgentPicker(): void {
  const input = $<HTMLInputElement>("#agentSearch");
  const people = $<HTMLSelectElement>("#agentPerson");
  const status = $("#agentSearchStatus");
  const findButton = $("#agentFind");
  if (!input || !people || !status || !findButton) return;
  let search: AbortController | undefined;
  const placeholder = people.options[0];
  const clear = () => {
    search?.abort();
    if (placeholder) people.replaceChildren(placeholder);
    else people.replaceChildren();
    people.value = "";
    status.textContent = "";
  };
  input.oninput = clear;
  findButton.onclick = async () => {
    clear();
    const query = input.value.trim();
    if (!query) {
      status.textContent = "Enter a name to find people.";
      return;
    }
    const request = new AbortController();
    search = request;
    status.textContent = "Finding people…";
    try {
      const matches = (await state.client?.searchPeople(query, request.signal)) ?? [];
      if (request.signal.aborted) return;
      people.append(...matches.map(([id, name]) => new Option(name, id)));
      status.textContent = matches.length ? "" : "No people matched that name.";
    } catch {
      if (!request.signal.aborted) status.textContent = "People could not be loaded, so try again.";
    }
  };
}

function marketAgentForm(dealId: string): void {
  const operationKey = `market-agent:${dealId}`;
  const deal = state.deals.get(dealId);
  if (!deal) return;
  const next = Boolean(state.nextDealSaves);
  const form: DealRoomForm | DomChild[] = next
    ? [el("p", null, "Current agent: ", String(deal.market_agent || "Unassigned")), marketAgentPicker()]
    : { kind: "market-agent", agent: deal.market_agent || "", market: deal.market || "" };
  openForm({
    operationKey,
    draftKey: next ? null : operationKey,
    title: `${next ? "Market agent" : "Market assignment"} — ${deal.name}`,
    submit: next ? "Save market agent" : "Save assignment",
    form,
    onSubmit: async (data) => {
      let request: Record<string, unknown> | null | undefined = state.commands?.pending(operationKey);
      if (!request && next) {
        const party = data.get("agent_party_id");
        if (!party) throw new Error("Choose an existing person as the market agent.");
        request = { deal: dealId, agent_party_id: party, seen_change_id: deal.seen };
      } else if (!request) {
        const current = (await state.client?.getDeal(dealId))?.deal;
        if (current?.id !== dealId) throw new Error("The current record could not be verified. No write was sent.");
        state.deals.set(dealId, { ...deal, ...current });
        request = {
          deal: dealId,
          agent_name: data.get("agent_name"),
          ...(String(data.get("market") || "").trim() ? { market: String(data.get("market")).trim() } : {}),
          source: "partner stated in Deal Room",
          base_version: reviewedReplacementVersion(deal, current, ["market_agent", "market"], operationKey),
        };
      }
      await appWrite(operationKey, request, async (args) => {
        const result = await state.client?.setMarketAgent(args);
        if (result?.ok !== true || result.error || result.needs_confirm || result.deal_id !== dealId) {
          throw Object.assign(new Error("Market assignment receipt is incomplete. Check outcome before changing it."), {
            code: "unknown_outcome",
          });
        }
        return result;
      });
      await loadHome();
      showToast(`Market agent confirmed on ${deal.name}`);
    },
  });
  if (next) wireMarketAgentPicker();
}

function accountOwnerField(id: string, owner: string | null | undefined) {
  return el(
    "div",
    { class: "field" },
    el("label", { for: id }, "Account owner"),
    el(
      "select",
      { id, name: "owner" },
      "\n    ",
      ["joe", "dell"].map((partner) =>
        el("option", { value: partner, selected: owner === partner ? "" : null }, actorName(partner)),
      ),
      "\n  ",
    ),
  );
}

function addAccountForm(): void {
  const engine = state.nextDealSaves === true;
  const self = state.selfActor || "joe";
  const owners: [string, string][] = [self, self === "joe" ? "dell" : "joe"].map((value) => [value, actorName(value)]);
  const form: DealRoomForm | DomChild[] = engine
    ? [
        el(
          "div",
          { class: "field" },
          el("label", { for: "accountName" }, "Company name"),
          el("input", { id: "accountName", name: "name", required: "" }),
        ),
        "\n    ",
        accountOwnerField("accountOwner", state.selfActor),
      ]
    : { kind: "account", owners };
  nationalCreationForm({
    operationKey: "account",
    context: "National accounts",
    title: "Add national account",
    submit: "Create account",
    form,
    separate: engine ? "separate company" : "separate brand",
    chooseCompany: engine,
    request: (data) => ({
      name: String(data.get("name") || "").trim(),
      owner: String(data.get("owner")),
      ...(engine
        ? { next_deal_save: true }
        : { vertical: String(data.get("vertical") || "").trim(), research_evidence: nationalResearchEvidence(data) }),
    }),
    send: async (args) => {
      if (!state.client) throw new Error("Deal Room client is not initialized.");
      return state.client.createNationalAccount(args);
    },
    receiptId: "account_client_id",
    success: "National account created",
  });
}

function engineMarketDealForm(selected: AccountSummary): void {
  const accountId = selected.account_client_id;
  const form = [
    el(
      "div",
      { class: "field" },
      el("label", { for: "marketDealName" }, "Deal name"),
      el("input", { id: "marketDealName", name: "name", required: "" }),
    ),
    "\n    ",
    el(
      "div",
      { class: "field" },
      el("label", { for: "marketChoice" }, "Market"),
      "\n      ",
      el(
        "select",
        { id: "marketChoice", name: "market_id", required: "" },
        el("option", { value: "" }, "Choose a market"),
      ),
      "\n      ",
      el("small", { id: "marketChoicesStatus", role: "status" }),
      "\n      ",
      el("button", { id: "marketChoicesReload", type: "button", class: "btn", hidden: "" }, "Reload choices"),
    ),
    "\n    ",
    el(
      "div",
      { class: "field" },
      el("label", { for: "marketLocationMode" }, "Location"),
      el(
        "select",
        { id: "marketLocationMode", name: "location_mode" },
        "\n      ",
        el("option", { value: "existing" }, "Existing location"),
        el("option", { value: "new" }, "New location"),
      ),
    ),
    "\n    ",
    el(
      "div",
      { class: "field", id: "existingMarketLocation" },
      el("label", { for: "marketLocation" }, "Existing location"),
      "\n      ",
      el(
        "select",
        { id: "marketLocation", name: "client_id", required: "" },
        el("option", { value: "" }, "Choose a location"),
      ),
    ),
    "\n    ",
    el(
      "fieldset",
      { id: "newMarketLocation", hidden: "", disabled: "" },
      "\n      ",
      el(
        "div",
        { class: "field" },
        el("label", { for: "marketLocationKind" }, "Location type"),
        el(
          "select",
          { id: "marketLocationKind", name: "location_kind", required: "" },
          "\n        ",
          el("option", { value: "" }, "Choose a type"),
          el("option", { value: "person" }, "Person"),
          el("option", { value: "company" }, "Company"),
        ),
      ),
      "\n      ",
      el(
        "div",
        { class: "field" },
        el("label", { for: "marketLocationName" }, "Name"),
        el("input", { id: "marketLocationName", name: "location_name", required: "" }),
      ),
      "\n    ",
    ),
    "\n    ",
    marketAgentPicker(true),
  ];
  const owner = state.selfActor;
  nationalCreationForm({
    operationKey: `market:${accountId}`,
    accountId,
    context: selected.account_name || "National account",
    title: "Add market deal",
    submit: "Create market deal",
    form,
    request: (data) => {
      const name = String(data.get("name") || "").trim();
      const market_id = data.get("market_id");
      const market_agent_id = data.get("agent_party_id");
      const isNew = data.get("location_mode") === "new";
      const newLocationName = String(data.get("location_name") || "").trim();
      const newLocationKind = data.get("location_kind");
      const clientId = data.get("client_id");
      const location = isNew
        ? { new_location: { name: newLocationName, kind: newLocationKind } }
        : { client_id: clientId };
      if (!name || !market_id || !(isNew ? newLocationName && newLocationKind : clientId)) {
        throw new Error("Enter a deal name and choose a market and location.");
      }
      return {
        next_deal_save: true,
        account_client_id: accountId,
        name,
        market_id,
        owner,
        phase: "pending",
        reason: "start_up",
        ...location,
        ...(market_agent_id ? { market_agent_id } : {}),
      };
    },
    send: async (args) => {
      if (!state.client) throw new Error("Deal Room client is not initialized.");
      return state.client.createNationalMarketDeal(args);
    },
    receiptId: "deal_id",
    success: `Market deal added to ${selected.account_name}`,
  });
  wireMarketAgentPicker();
  const mode = $<HTMLSelectElement>("#marketLocationMode");
  const existing = $("#existingMarketLocation");
  const added = $<HTMLFieldSetElement>("#newMarketLocation");
  const market = $<HTMLSelectElement>("#marketChoice");
  const locationSelect = $<HTMLSelectElement>("#marketLocation");
  const status = $("#marketChoicesStatus");
  const reload = $("#marketChoicesReload");
  if (!mode || !existing || !added || !market || !locationSelect || !status || !reload) return;
  const updateMode = () => {
    const creating = mode.value === "new";
    existing.hidden = creating;
    locationSelect.disabled = creating;
    added.hidden = !creating;
    added.disabled = !creating;
  };
  mode.onchange = updateMode;
  const loadChoices = async () => {
    reload.hidden = true;
    status.textContent = "Loading markets and locations…";
    try {
      const choices = await state.client?.getMarketDealChoices(accountId);
      if (!choices) throw new Error("No choices available");
      market.append(...choices.markets.map(([id, name]) => new Option(name, id)));
      locationSelect.append(...choices.locations.map(([id, name]) => new Option(name, id)));
      const firstOption = mode.options[0];
      if (firstOption) firstOption.disabled = !choices.locations.length;
      if (!choices.locations.length) mode.value = "new";
      updateMode();
      status.textContent = choices.markets.length ? "" : "No markets are available.";
    } catch {
      status.textContent = "Markets and locations could not be loaded.";
      reload.hidden = false;
    }
  };
  reload.onclick = loadChoices;
  void loadChoices();
}

function addMarketDealForm(): void {
  const selected = account();
  if (!selected) return;
  if (state.nextDealSaves) {
    engineMarketDealForm(selected);
    return;
  }
  nationalCreationForm({
    operationKey: `market:${selected.account_client_id}`,
    accountId: selected.account_client_id,
    context: selected.account_name || "National account",
    title: "Add market transaction",
    submit: "Create market deal",
    form: { kind: "market-deal", accountName: selected.account_name || "", existing: false },
    request: (data) => ({
      account_client_id: selected.account_client_id,
      ...Object.fromEntries(
        ["client_name", "deal_name", "market", "state", "agent_name", "segment"].map((field) => [
          field,
          String(data.get(field) || "").trim(),
        ]),
      ),
      deal_type: "startup",
      phase: "pending",
      ...(data.get("client_mode") === "existing" ? {} : { research_evidence: nationalResearchEvidence(data) }),
    }),
    send: async (args) => {
      if (!state.client) throw new Error("Deal Room client is not initialized.");
      return state.client.createNationalMarketDeal(args);
    },
    receiptId: "deal_id",
    success: `Market deal added to ${selected.account_name}`,
  });
}

function accountOwnerForm(): void {
  const selected = account();
  if (!selected) return;
  const operationKey = `national-owner:${selected.account_client_id}`;
  const engine = state.nextDealSaves === true;
  const form: DealRoomForm | DomChild[] = engine
    ? [accountOwnerField("newAccountOwner", selected.account_owner)]
    : { kind: "account-owner", owner: selected.account_owner || "" };
  openForm({
    operationKey,
    draftKey: operationKey,
    context: selected.account_name || "National account",
    title: "Change account owner",
    submit: "Save owner",
    form,
    onSubmit: async (data) => {
      let request: Record<string, unknown> | null | undefined = state.commands?.pending(operationKey);
      if (!request && engine) {
        const version = selected.base_version;
        if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0) {
          throw new Error("Reload Deals before saving the account owner.");
        }
        request = {
          account_client_id: selected.account_client_id,
          owner: data.get("owner"),
          base_version: version,
          next_deal_save: true,
        };
      } else if (!request) {
        const board = await state.client?.getBoard({ workspace: "national_account" });
        if (board?.actor !== state.selfActor) throw new Error("Session changed. Reopen this account before saving.");
        const current = board.accounts?.find((row) => row.account_client_id === selected.account_client_id);
        if (!current) throw new Error("The current account could not be verified. No write was sent.");
        state.accounts = board.accounts ?? [];
        request = {
          account_client_id: selected.account_client_id,
          owner: data.get("owner"),
          base_version: reviewedReplacementVersion(selected, current, ["account_owner"], operationKey),
        };
      }
      await appWrite(operationKey, request, async (args) => {
        if (!state.client) throw new Error("Deal Room client is not initialized.");
        return state.client.setNationalAccountOwner(args);
      });
      try {
        await loadHome();
        showToast(`${selected.account_name} owner updated`);
      } catch {
        showToast("Owner saved. Reload Deals to see the current owner.");
      }
    },
  });
}

function showConflict(conflict: FieldConflict): void {
  // Keep the request whole after an unanswered send. A second click must ask
  // about the same choice under the same key, never create a second decision.
  let request: { conflict_id: string; winner: string; idempotency_key: string } | null = null;
  const sides: readonly ["a" | "b", string][] = [
    ["a", "Previously recorded value"],
    ["b", "Your proposed value"],
  ];
  openForm({
    context: "Two edits crossed",
    title: `Choose the ${fieldLabel(conflict.field)} value`,
    submit: "Keep selected value",
    form: {
      kind: "conflict",
      choices: sides.map(([side, caption]) => ({
        side,
        caption,
        actor: actorName(conflict[side].actor),
        value: readableValue(conflict.field, conflict[side].value, { actorLabel: actorName }),
      })),
    },
    onSubmit: async (data) => {
      if (!request) {
        request = {
          conflict_id: conflict.conflict_id,
          winner: String(data.get("winner") ?? ""),
          idempotency_key: uuidv4(),
        };
      }
      // Once a resolution may have reached CARR, changing sides would reuse a
      // key with different arguments. Hold the selected side for reconciliation.
      for (const radio of $$<HTMLInputElement>('#dialogBody input[name="winner"]')) radio.disabled = true;
      try {
        await state.client?.resolveConflict(request);
        await loadHome();
        showToast("Conflict resolved with both values preserved in history");
      } catch (error) {
        const outcome = classifyCommandOutcome({ error });
        if (outcome.status !== "unknown" || outcome.reason === "offline") {
          request = null; // The server refused, or the client never sent it.
          for (const radio of $$<HTMLInputElement>('#dialogBody input[name="winner"]')) radio.disabled = false;
        } else {
          const submitNode = $("#dialogSubmit");
          if (submitNode) submitNode.textContent = "Check outcome";
        }
        throw error;
      }
    },
  });
}

async function openDeal(dealId: string | undefined, { close = false } = {}): Promise<void> {
  if (!dealId) return;
  const params = new URLSearchParams({ deal: dealId });
  if (close) params.set("close", "1");
  const mode = new URLSearchParams(location.search).get("mode");
  if (mode) params.set("mode", mode);
  location.assign(`/deals?${params}`);
}

function agendaDeals(): DealRecord[] {
  let deals = [...state.deals.values()].filter((deal) => (deal.operating_state || "active") === "active");
  if (state.accountId) deals = deals.filter((deal) => deal.account_client_id === state.accountId);
  else deals = [];
  return deals.sort((a, b) => priority(b) - priority(a) || a.name.localeCompare(b.name));
}

async function startAgenda(): Promise<boolean | undefined> {
  if (state.review) {
    renderAgendaView();
    return true;
  }
  const deals = agendaDeals();
  if (!deals.length) {
    showToast("No active work in this agenda");
    return undefined;
  }
  const title = account()?.account_name || "National account";
  return runScreenAction(
    "agenda-start",
    {
      workspace_kind: "national_account",
      ...(state.accountId ? { account_client_id: state.accountId } : {}),
    },
    "startReview",
    "Start agenda",
    async (result) => {
      state.review = {
        sessionId: String(result.session_id ?? ""),
        deals,
        index: 0,
        reviewed: 0,
        skipped: 0,
        title,
      };
      renderAgenda();
      $("#agendaTitle")?.focus();
    },
  );
}

function renderAgenda(): void {
  const review = state.review;
  if (!review) return;
  const current = review.deals[review.index];
  if (!current || !resolveCurrentRow(current, state.deals)) {
    void finishAgenda();
    return;
  }
  renderAgendaView();
}

async function advanceAgenda(disposition: "reviewed" | "skipped"): Promise<boolean | undefined> {
  const review = state.review;
  const deal = review?.deals[review.index];
  if (!review || !deal || review.advancing) return;
  review.advancing = true;
  try {
    return await runScreenAction(
      `agenda:${review.sessionId}`,
      { session_id: review.sessionId, deal: deal.id, disposition },
      "reviewDeal",
      "Review record",
      async () => {
        if (state.review !== review) return;
        review[disposition === "reviewed" ? "reviewed" : "skipped"] += 1;
        review.index += 1;
        renderAgenda();
      },
    );
  } finally {
    review.advancing = false;
  }
}

async function finishAgenda(status = "completed"): Promise<boolean | undefined> {
  if (!state.review) return;
  const review = state.review;
  return runScreenAction(
    `agenda:${review.sessionId}`,
    { session_id: review.sessionId, status },
    "endReview",
    "Finish agenda",
    async (result) => {
      state.review = null;
      renderAgendaView();
      await loadHome();
      showToast(
        status === "completed"
          ? `Agenda finished · ${result.reviewed ?? review.reviewed} records reviewed`
          : "Agenda closed without changing the review clock",
      );
    },
  );
}

function handleClearSearchClick(): void {
  state.query = "";
  const search = $<HTMLInputElement>("#search");
  if (search) search.value = "";
  render();
  const target = state.accountId
    ? $("#workspaceTitle")
    : $("#accountGrid:not([hidden]) [data-account]") || $("#rows .deal-link") || $("#workspaceTitle");
  target?.focus({ preventScroll: true });
}

async function handleOperatingClick(operating: HTMLElement): Promise<void> {
  const dealId = operating.dataset.deal;
  if (!dealId) return;
  // Restore from the open deal dialog is answered inside that dialog: the
  // modal's backdrop dims and covers a toast, and the row's Retry with it.
  if (operating.dataset.operatingState === "active") {
    await patchOperatingState(dealId, { state: "active" }, { surface: writeSurfaceFor(operating) });
    return;
  }
  const dealDialog = $<HTMLDialogElement>("#dealDialog");
  if (dealDialog?.open) dealDialog.close();
  parkDealForm(dealId);
}

async function handleNextStepClick(step: HTMLElement): Promise<void> {
  const dealId = step.dataset.nextStep || step.dataset.agendaStep;
  if (!dealId) return;
  try {
    await nextStepForm(dealId);
  } catch (error) {
    showToast(errorMessage(error), { error: true });
  }
}

async function handleConfirmClick(confirmButton: HTMLElement): Promise<void> {
  const proposal_id = confirmButton.closest<HTMLElement>("[data-proposal]")?.dataset.proposal;
  if (!proposal_id) return;
  const accept = confirmButton.dataset.confirm === "yes";
  await runScreenAction(`confirm:${proposal_id}`, { proposal_id, accept }, "resolveConfirm", "Suggestion", async () => {
    state.confirms = state.confirms.filter((p) => p.id !== proposal_id);
    renderConfirms();
    if (accept) await loadHome();
    showToast(accept ? "Suggestion confirmed" : "Suggestion skipped");
  });
}

function showClickError(error: unknown): void {
  showToast(
    errorProp(error, "pendingRequest")
      ? "Outcome unknown. Repeat the same action to check its original request."
      : errorMessage(error),
  );
}

function handleAccountNavigationClick(target: Element): boolean {
  if (target.closest("[data-clear-search]")) {
    handleClearSearchClick();
    return true;
  }
  if (target.closest("[data-add-account]")) {
    addAccountForm();
    return true;
  }
  const accountButton = target.closest<HTMLElement>("[data-account]");
  if (accountButton) {
    openNationalAccount(accountButton.dataset.account ?? null);
    $("#workspaceTitle")?.focus({ preventScroll: true });
    return true;
  }
  const viewButton = target.closest<HTMLElement>("[data-account-view]");
  if (viewButton) {
    const nextView = viewButton.dataset.accountView;
    setAccountDealView(nextView === "closed" || nextView === "locations" ? nextView : "open");
    render();
    return true;
  }
  return false;
}

async function handleDealCardActionClick(target: Element): Promise<boolean> {
  const retryWrite = target.closest<HTMLElement>("[data-retry-write]");
  if (retryWrite) {
    // eslint-disable-next-line no-restricted-syntax -- Only an explicit retry-button click reconciles the retained cell-write request with its original idempotency key.
    await retryCellWrite(retryWrite.dataset.retryWrite, retryWrite);
    return true;
  }
  const operating = target.closest<HTMLElement>("[data-operating-state]");
  if (operating) {
    await handleOperatingClick(operating);
    return true;
  }
  const phaseUndo = target.closest<HTMLButtonElement>("[data-undo-phase], #closedDealsView [data-undo-invoice]");
  if (phaseUndo) {
    await automaticPhase.undo(phaseUndo);
    return true;
  }
  const agent = target.closest<HTMLElement>("[data-market-agent]");
  if (agent) {
    if (agent.dataset.marketAgent) marketAgentForm(agent.dataset.marketAgent);
    return true;
  }
  const open =
    target.closest<HTMLElement>("[data-open-deal]") ||
    target.closest<HTMLElement>(".account-deal-card")?.querySelector<HTMLElement>("[data-open-deal]");
  if (open) {
    await openDeal(open.dataset.openDeal);
    return true;
  }
  return false;
}

async function handlePostOpenClick(target: Element): Promise<boolean> {
  const step = target.closest<HTMLElement>("[data-next-step],[data-agenda-step]");
  if (step) {
    await handleNextStepClick(step);
    return true;
  }
  if (target.closest("[data-close-deal]")) {
    $<HTMLDialogElement>("#dealDialog")?.close();
    return true;
  }
  const undoButton = target.closest<HTMLElement>("[data-undo]");
  if (undoButton) {
    await runUndo(undoButton.dataset.undo, undoButton);
    return true;
  }
  const retry = target.closest<HTMLElement>("[data-screen-retry]");
  if (retry) {
    if (retry.dataset.screenRetry) await screenActions.get(retry.dataset.screenRetry)?.run();
    return true;
  }
  if (target.closest("[data-confirms-retry]")) {
    await loadConfirms();
    return true;
  }
  const confirm = target.closest<HTMLElement>("[data-confirm]");
  if (confirm) {
    await handleConfirmClick(confirm);
    return true;
  }
  if (state.callModeUi && (await state.callModeUi.handleClick(target))) return true;
  if (target.closest("[data-dialog-cancel]")) {
    $<HTMLDialogElement>("#formDialog")?.close();
    return true;
  }
  return false;
}

function wireDocumentClicks(): void {
  document.addEventListener("click", async (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    try {
      if (handleAccountNavigationClick(target)) return;
      if (await handleDealCardActionClick(target)) return;
      await handlePostOpenClick(target);
    } catch (error) {
      showClickError(error);
    }
  });
}

function wireDocumentChanges(): void {
  document.addEventListener("change", async (event) => {
    const target = event.target;
    if (!(target instanceof HTMLSelectElement)) return;
    if (target.matches("[data-phase]")) {
      const id = target.dataset.phase;
      if (!id) return;
      const phase = target.value;
      if (columnByValue(phase)?.slug === CLOSED_SLUG) {
        target.value = state.deals.get(id)?.phase || "";
        await openDeal(id, { close: true });
      } else {
        await patchField(id, "phase", phase);
      }
    }
    if (target.id === "dealFilter") {
      state.filter = target.value;
      renderBoardOnly();
    }
    if (target.matches("[data-owner]") && target.dataset.owner) {
      await patchField(target.dataset.owner, "owner", target.value || null);
    }
  });
}

function wireControlHandlers(): void {
  const search = $<HTMLInputElement>("#search");
  search?.addEventListener("input", (event) => {
    if (event.target instanceof HTMLInputElement) {
      state.query = event.target.value.trim();
      render();
    }
  });
  $("#closedSearch")?.addEventListener("input", renderNationalClosedDeals);
  const accountBack = $("#accountBack");
  if (accountBack) {
    accountBack.onclick = () => {
      const accountId = state.accountId;
      state.accountId = null;
      resetClosedRead();
      setAccountDealView("open");
      state.query = "";
      if (search) search.value = "";
      render();
      if (accountId) $(`[data-account="${CSS.escape(accountId)}"]`)?.focus({ preventScroll: true });
    };
  }
  const addButton = $("#stickyAddButton");
  if (addButton) addButton.onclick = addMarketDealForm;
  const refreshButton = $("#nationalRefresh");
  if (refreshButton) {
    refreshButton.onclick = async () => {
      const read = requireBoardSync().refreshBoard({ reason: "manual" });
      manualBoardRead = read;
      syncAccountRollup();
      try {
        await read;
      } finally {
        if (manualBoardRead === read) manualBoardRead = null;
        syncAccountRollup();
      }
    };
  }
  const receiptsJump = $("#receiptsJump");
  if (receiptsJump) receiptsJump.onclick = goToReceipts;
  const ownerButton = $("#ownerButton");
  if (ownerButton) ownerButton.onclick = accountOwnerForm;
  const callModeButton = $("#callModeButton");
  if (callModeButton) callModeButton.onclick = () => state.callModeUi?.open();
  const callModeStop = $("#callModeStop");
  if (callModeStop) callModeStop.onclick = () => state.callModeUi?.stop();
  const postCallRefresh = $("#postCallRefresh");
  if (postCallRefresh) postCallRefresh.onclick = () => state.callModeUi?.refreshPostCall();

  // Coming back is not the same as being current: BOTH reads start again from
  // scratch, and `force` supersedes whatever was left hanging when the
  // connection went away rather than queueing behind it. Without the forced
  // poll, a feed read that never answers would leave every later tick skipping
  // as "already polling" for the rest of the session.
  // eslint-disable-next-line no-restricted-syntax -- Online events only update offline banner and board-sync connectivity; the shared poller owns subsequent reads.
  window.addEventListener("online", () => {
    const offlineBanner = $("#offlineBanner");
    if (offlineBanner) offlineBanner.hidden = true;
    state.boardSync?.setOnline(true);
  });
  window.addEventListener("offline", () => {
    const offlineBanner = $("#offlineBanner");
    if (offlineBanner) offlineBanner.hidden = false;
    state.boardSync?.setOnline(false);
  });
}

function wireEvents(): void {
  wireDocumentClicks();
  wireDocumentChanges();
  wireControlHandlers();
}

async function boot(): Promise<void> {
  // Theme and Color Assist live on <html>, set before paint by js/theme-boot.js
  // and kept current by the shell; this page reads them through css/tokens.css.
  const bootConfig = resolveDealroomBoot(location);
  const params = new URLSearchParams(location.search);
  const mondayReviewLink = $<HTMLAnchorElement>("#mondayReviewLink");
  if (params.get("mode") === "live" && mondayReviewLink) mondayReviewLink.href = "/deals?view=review&mode=live";
  window.addEventListener("popstate", () => {
    const current = new URLSearchParams(location.search);
    const id = linkedNationalAccount(current);
    if (id) {
      openNationalAccount(id, linkedAccountView(current));
      return;
    }
    state.accountId = null;
    resetClosedRead();
    render();
  });
  const identity = deploymentIdentity(bootConfig.mode);
  state.mode = bootConfig.mode;
  const badge = $("#deploymentBadge");
  if (badge) {
    badge.textContent = identity.label;
    badge.dataset.mode = identity.mode;
    badge.title = identity.detail;
    badge.setAttribute("aria-label", identity.detail);
  }
  const bootOptions: Record<string, unknown> = { ...bootConfig.options };
  // Both live and fixture clients satisfy DealRoomClientLike's methods.
  state.client = (await createClient(bootConfig.mode, bootOptions)) as unknown as DealRoomClientLike;
  state.boardSync = createBoardSync({
    readBoard: () => requireClient().getBoard({ workspace: "national_account", include: "open", defer_timeline: true }),
    readChanges: (cursor) => requireClient().getChanges(cursor),
    usesChangeFeed: () => !state.boardFromEngine && !state.nextDealSaves && state.client?.changeFeedEnabled !== false,
    // Only a snapshot that is still current reaches this callback, and it
    // already carries any value a confirmed local write is holding.
    applyBoard: (board, { snapshot }) => {
      state.boardSnapshot = snapshot;
      // Board snapshots from readBoard carry the DealRoomBoardResult fields.
      applyBoardSnapshot(board as unknown as DealRoomBoardResult);
      // Closed deals load with their tab and stay current once their count shows or their read is pending.
      if (state.accountId && (state.accountView === "closed" || state.closedDeals || closedRead.loading))
        void readAccountClosedDeals();
      // Editing defers the board's repaint, never the open account's locations.
      if (userIsEditing()) syncAccountRollup();
      else renderPreservingFocus();
    },
    onStatus: setSync,
  });
  installCallMode();
  wireEvents();
  // The phone's tab row leaves the connection controls in the toolbar.
  const touch = matchMedia(TOUCH_LAYOUT);
  const placeStatus = () => {
    const dealStatus = $(".deal-status");
    const slot = touch.matches ? $("#openDealToolbar") : $("#appTabsSlot");
    if (dealStatus && slot) slot.append(dealStatus);
  };
  placeStatus();
  touch.addEventListener("change", placeStatus);
  await loadHome();
  const linkedAccount = linkedNationalAccount(params);
  if (linkedAccount) openNationalAccount(linkedAccount, linkedAccountView(params));
  const linkedDeal = params.get("deal");
  const live = bootConfig.mode === "live";
  // A tick that arrives while the last poll is still open is dropped by the
  // coordinator rather than run alongside it, so a slow answer cannot land
  // after a newer one. Outside live mode both clocks run once a minute
  // (MIN_POLL_MS) and sleep while the tab is hidden or idle; live mode reads on
  // return and on live notices instead.
  mountVisibilityPoll({
    periodic: !live,
    lifecycle: true,
    poll: () => {
      return pollOnce().catch((error) => {
        console.error("Deal Room poll failed to render", error);
        return false;
      });
    },
  });
  // The backstop for what the feed cannot promise. A change whose commit landed
  // out of order with its recorded time can slip past the cursor, and a board
  // that only re-reads on news would then hold that wrong value for as long as
  // the page stayed open. This asks anyway. It coalesces with the feed-driven
  // and post-write refreshes through the same single-read queue, so it adds one
  // read per interval at most and none while another is already running. It
  // bounds how long the board goes without asking, never how old a value is.
  mountVisibilityPoll({
    periodic: !live,
    lifecycle: true,
    poll: () => requireBoardSync().requestRefresh(live ? "return" : "periodic"),
  });
  if (live) {
    const unsubscribe = mountLiveRefresh(document, ["pipeline", "national-accounts"], () => {
      void requireBoardSync().requestRefresh("live-notice");
    });
    window.addEventListener("doctorcre-session-invalidated", unsubscribe, { once: true });
    window.addEventListener("pagehide", (event) => {
      if (!event.persisted) unsubscribe();
    });
  }
  if (linkedDeal && state.deals.has(linkedDeal)) {
    try {
      await openDeal(linkedDeal);
    } catch (error) {
      $("#dealDetail")?.replaceChildren(
        ...childNodes(
          el(
            "header",
            null,
            el("h2", null, "Deal details unavailable."),
            el(
              "button",
              { type: "button", class: "icon-button", "data-close-deal": "", "aria-label": "Close details" },
              "×",
            ),
          ),
        ),
      );
      const dealDialog = $<HTMLDialogElement>("#dealDialog");
      if (dealDialog) {
        dealDialog.dataset.dealId = linkedDeal;
        dealDialog.showModal();
      }
      console.error("Linked deal details unavailable", error);
    }
  }
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    void navigator.serviceWorker.register("/sw.js").catch((error: unknown) => {
      if (errorProp(error, "name") !== "AbortError") {
        console.warn("Could not register the app service worker", { name: errorProp(error, "name") });
      }
    });
  }
}

/**
 * The shell starts itself only when it is actually in its own page: `#rows` is
 * the board's root element. A harness that imports this module gets the
 * functions and none of the timers, reads or listeners.
 */
if (typeof document !== "undefined" && document.getElementById("rows")) {
  boot().catch((error: unknown) => {
    console.error(error);
    document.body.prepend(
      ...childNodes(el("div", { class: "offline" }, "Deal Room could not start: ", errorMessage(error))),
    );
  });
}

if (typeof document !== "undefined") {
  const dealDialog = document.getElementById("dealDialog");
  onDialogClosed(dealDialog instanceof HTMLDialogElement ? dealDialog : null, () => selectDocRecord(null, null));
}
