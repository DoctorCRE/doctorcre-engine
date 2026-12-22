import type { mountNationalAccountRollup } from "../client-deals.tsx";
import { mountDealDate } from "../deal-overview-side.ts";
import { mountDealRoomBoard } from "../deal-room-board.tsx";
import { type DealRoomForm, mountDealRoomForm } from "../deal-room-forms.tsx";
import { mountLiveRefresh } from "../live-channel.ts";
import { nameMatchDetails } from "../name-match.ts";
import { bindNoteBullets } from "../note-bullets.ts";
import { updatedLabel } from "./auto-refresh.ts";
import { type BoardRow, type BoardSnapshot, type BoardStatus, createBoardSync, SYNC_STATES } from "./board-sync.ts";
import { deploymentIdentity, resolveDealroomBoot } from "./boot-mode.ts";
import { businessDay } from "./business-date.ts";
import { daysBetween, toDay } from "./calendar-model.ts";
import { CALL_MODE_HEADER, CALL_MODE_URL, createCallMode } from "./call-mode.ts";
import { fieldLabel, parkingReasonLabel } from "./change-receipts.ts";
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
import { attentionReason } from "./deal-review-model.ts";
import { publishDocRead, setDocFilters } from "./doc-context.ts";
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
    field_base?: Record<string, CellBase>;
    attention?: { reason?: unknown } | null | undefined;
  };

type AccountSummary = {
  account_client_id: string;
  account_name?: string | null;
  account_owner?: string | null;
  base_version?: number;
  open_deals?: number;
  attention_deals?: number;
  overdue_deals?: number;
  stale_deals?: number;
  parked_deals?: number;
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
  seen_change_id: number;
  seen_current_step: unknown;
};

type OperatingStatePatch = { state: "active" } | { state: "parked"; reason: string; note: string | null };

type DealRoomBoardResult = Omit<BoardSnapshot, "deals"> & {
  actor?: string;
  deals?: DealRecord[];
  accounts?: AccountSummary[];
  closed_deals?: DealRecord[];
};

type DealRoomClientLike = {
  selfActor?: string | null;
  getBoard(args?: Record<string, unknown>): Promise<DealRoomBoardResult>;
  getDeal(dealId: string): Promise<{
    deal?: DealRecord;
    next_actions?: readonly DealActionRow[] | null | undefined;
    [field: string]: unknown;
  }>;
  patchDealField(request: CommandRequest): Promise<unknown>;
  setNextStep(request: NextStepRequest): Promise<unknown>;
  searchPeople(query: string, signal?: AbortSignal): Promise<[string, string][]>;
  getMarketDealChoices(accountId: string): Promise<{ markets: [string, string][]; locations: [string, string][] }>;
  setMarketAgent(request: CommandRequest): Promise<Record<string, unknown>>;
  createNationalAccount(request: CommandRequest): Promise<Record<string, unknown>>;
  createNationalMarketDeal(request: CommandRequest): Promise<Record<string, unknown>>;
  setNationalAccountOwner(request: CommandRequest): Promise<Record<string, unknown>>;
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
type DealDateHandle = ReturnType<typeof mountDealDate>;

type FieldWriteResult = Awaited<ReturnType<typeof performFieldWrite>>;
type WriteOptions = { surface?: "toast" | "inline" };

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
  pendingSignature: string | null;
  callModeUi: CallModeUi | null;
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
  // Every displayed value comes from a board snapshot this coordinator applied. See board-sync.ts.
  boardSync: null,
  // Which applied snapshot is on screen; the account's locations read again on each new one.
  boardSnapshot: 0,
  accountId: null,
  filter: "active",
  query: "",
  changed: new Set(),
  // Per cell, the newest event this session has SEEN for it — `{id, recorded_at}`
  // — which is the base its next write will send. Two sources and one rule:
  // the authoritative board read, which carries each editable cell's latest
  // committed event beside its value, and the answer to a write this board
  // made. Both go through noteCellBase, which only ever moves a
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
  // What the unconfirmed-changes bar last drew, so a refresh does not rewrite it.
  // The operations themselves live in fieldWrites and nowhere else.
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

const actorName = (slug: string | null | undefined) => (slug ? ACTOR_LABEL[slug] || slug : "Unassigned");
const account = () => state.accounts.find((item) => item.account_client_id === state.accountId) || null;
const automaticPhase = prepareAutomaticPhaseUndo({
  state: {
    nextDealSaves: true,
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

function daysFromNow(value: string | null | undefined): number | null {
  const day = value ? toDay(value) : null;
  return day ? daysBetween(businessDay(), day) : null;
}

function dateLabel(value: string | null | undefined): string {
  const due = value ? dealDueDate(value, businessDay()) : null;
  return due ? `Due ${due.date}${due.late ? ` · ${due.late}` : ""}` : "Not set";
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
  const days = daysFromNow(deal.next_date);
  const attention = attentionReason(deal);
  if (attention) return attention;
  if (days !== null && days < 0) return `${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"} overdue`;
  if (!deal.next_step) return "No next step";
  if (isStale(deal)) return deal.last_touch ? `Gone quiet ${relative(deal.last_touch)}` : "No recent touch captured";
  if (!deal.market_agent && deal.workspace_kind === "national_account") return "Market agent unassigned";
  return `Ready for review · ${phaseLabel(deal.phase)}`;
}

function priority(deal: DealRecord): number {
  const days = daysFromNow(deal.next_date);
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
  render();
}

function applyBoardSnapshot(home: DealRoomBoardResult): void {
  const previousActor = state.selfActor;
  state.selfActor = home.actor || state.client?.selfActor || state.selfActor;
  if (previousActor !== state.selfActor) automaticPhase.clear();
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
  const grid = $("#accountGrid");
  if (grid) grid.hidden = !isAccountHome;
  const views = $("#accountDealViews");
  if (views) views.hidden = !selected;
  for (const button of $$("#accountDealViews button")) {
    button.setAttribute("aria-pressed", String(button.dataset.accountView === accountView()));
  }
  if (dealFilter) dealFilter.hidden = isAccountHome || !open;
  const searchWrap = $("#search")?.closest<HTMLElement>(".search-wrap");
  if (searchWrap) searchWrap.hidden = !open;
  const boardSection = $("#boardSection");
  if (boardSection) boardSection.hidden = isAccountHome;
}

const accountView = (): "open" | "closed" | "locations" => (state.accountId ? state.accountView : "open");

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
    canUndo: true,
    feedback: (deal) => automaticPhase.feedback(deal) ?? null,
    unavailable: state.closedDeals === null,
    ...(closedRead.loading ? { unavailableMessage: "Loading closed deals." } : {}),
  });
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

function accountCard(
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

function accountCards(accounts: AccountSummary[]) {
  return accounts.map((item) => {
    const name = item.account_name || "National account";
    const count = Number(item.open_deals || 0);
    const overdue = Number(item.overdue_deals || 0);
    const owner = actorName(item.account_owner);
    const attrs = {
      type: "button",
      class: "account-card",
      "data-account": item.account_client_id ?? "",
      "aria-pressed": item.account_client_id === state.accountId,
      "data-pulse": accountPulse(item, count, overdue),
    };
    return accountCard(item, attrs, name, owner, count, overdue);
  });
}

function renderAccounts(): void {
  const grid = $("#accountGrid");
  if (!grid) return;
  paintChangedChildren(grid, [
    accountCards(state.accounts),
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
  // refresh neither re-announces it nor destroys the button under a finger.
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
  const overdue = deals.filter((deal) => (daysFromNow(deal.next_date) ?? 0) < 0).length;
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

function boardRowMeta(deal: DealRecord, parked: boolean, attention: boolean): [string, string][] {
  const entries: [string, string | null | undefined][] = [
    ["attention", attention ? "Needs attention" : null],
    ["market", deal.account_client_id ? nationalMarketLabel(deal.market) : deal.market],
    ["type", deal.type],
    ["account", state.accountId ? null : deal.account_name],
    ["parking", parked ? parkingReasonLabel(deal.parking_reason) : null],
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
  const days = daysFromNow(deal.next_date);
  const parked = deal.operating_state === "parked";
  const attention = attentionReason(deal) !== null;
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
    meta: boardRowMeta(deal, parked, attention),
    title: "",
    due: dateLabel(deal.next_date),
    dueClass: days !== null && days < 0 ? "over" : days !== null && days <= 3 ? "soon" : "",
    retries: unresolvedFieldWrites(state.fieldWrites, deal.id).map((entry) => ({
      cell: entry.cell ?? "",
      label: fieldLabel(typeof entry.field === "string" ? entry.field : null) ?? "",
    })),
    step: boardRowStep(deal, businessDay()),
  };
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
    dateLabel,
    toast: (message) => showToast(message ?? ""),
    onConfirmed: loadHome,
  });
  state.callModeUi.render();
  return state.callModeUi;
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
  // about this one, so a second, different edit before the next board read does
  // not send a base its own first edit already superseded — a conflict with itself.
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
 * One home for the rule, because there are two sources: the board read and the
 * answer to a write this board made. `nextCellBase` keeps whichever is newer by
 * `(recorded_at, id)`, the record layer's own ordering, so an older read and a
 * replayed answer about an older operation both leave a newer base alone.
 */
function noteCellBase(cell: string, event: CellBase | null | undefined): void {
  if (!event?.id) return;
  const seen = { id: event.id, recorded_at: event.recorded_at ?? null };
  const merged = nextCellBase(state.fieldBase.get(cell) || null, seen);
  if (merged) state.fieldBase.set(cell, merged);
}

/** The cell, named the way a person reading a toast about it would name it. */
function cellSubject(dealId: string, field: string): string {
  return `${fieldLabel(field)} on ${state.deals.get(dealId)?.name || "this record"}`;
}

/**
 * Say what happened to a change — and only what is known — where it can be read.
 *
 * A refusal names the server's own reason; an unanswered write says it could not
 * be confirmed and stays retryable under its own key; a cell whose earlier write
 * is still unresolved says so rather than quietly taking a different intent; an
 * answer that arrived after the board moved says which value the board is showing.
 *
 * Two surfaces: a form owns its own error line and keeps its draft, and
 * everything else is the toast.
 *
 * The board is redrawn first — deliberately without the `userIsEditing()` guard
 * snapshot repaints use, because the edit being corrected is the one the person just
 * made: a select left showing a value the server never took is the failure this
 * slice exists to remove, and the row's Retry has to appear with the sentence.
 */
function reportCellWrite(
  dealId: string,
  field: string,
  result: FieldWriteResult,
  { surface = "toast" }: WriteOptions = {},
): FieldWriteResult {
  renderBoardOnly();
  if (result.code === "version_conflict") {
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
  showToast(message, { error: result.status !== "ok" });
  return result;
}

/**
 * The server accepted this operation, and the board has since learned something
 * newer about the same cell.
 *
 * The request's value is NOT written to the row. This cell's base has moved past
 * the one the operation was built on, to an event that operation did not commit, so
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
  options: WriteOptions = {},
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
async function retryCellWrite(cell: string | undefined) {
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
  // Retained operating_state writes always hold an OperatingStatePatch payload.
  if (field === "operating_state") return patchOperatingState(deal, value as OperatingStatePatch);
  return patchField(deal, field, value);
}

async function patchField(dealId: string, field: string, value: unknown, options: WriteOptions = {}) {
  const result = await sendCellWrite(dealId, field, value);
  if (result.status !== "ok") return reportCellWrite(dealId, field, result, options);
  if (result.superseded) return reconcileNewerState(dealId, field, result, options);
  const deal = confirmLocalWrite(dealId, { [field]: value });
  renderBoardOnly();
  showToast(`${deal?.name || "Deal"} updated`);
  return result;
}

async function patchOperatingState(dealId: string, value: OperatingStatePatch, options: WriteOptions = {}) {
  const result = await sendCellWrite(dealId, "operating_state", value);
  if (result.status !== "ok") return reportCellWrite(dealId, "operating_state", result, options);
  if (result.superseded) return reconcileNewerState(dealId, "operating_state", result, options);
  const deal = confirmLocalWrite(dealId, {
    operating_state: value.state,
    parking_reason: value.state === "parked" ? value.reason : null,
    parking_note: value.state === "parked" ? value.note || null : null,
    parked_at: value.state === "parked" ? new Date().toISOString() : null,
    parked_by: value.state === "parked" ? state.selfActor : null,
  });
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
    // replacementConflict is attached by the next-step version_conflict path.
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
  // One dialog element serves every form, so a form raised from a form is a
  // content swap; showModal() on an already-open dialog throws.
  if (dialog && !dialog.open) dialog.showModal();
  // eslint-disable-next-line no-restricted-syntax -- A single focus callback runs after each dialog opens and performs no reads.
  if (dialog) setTimeout(() => $("input,textarea,select", dialog)?.focus(), 0);
}

type EngineStepSnapshot = {
  seen: number;
  currentStep: ReturnType<typeof partnerDealStep>;
};

function buildNextStepRequest(
  dealId: string,
  data: FormData,
  actor: string | null,
  draftKey: string,
  reviewed: EngineStepSnapshot | undefined,
): NextStepRequest {
  // Next-step drafts store an EngineStepSnapshot as their reviewed value.
  const snapshot = (state.formDrafts?.get(draftKey)?.reviewed ?? reviewed) as EngineStepSnapshot | undefined;
  const seen_current_step = dealStepVersion(snapshot?.currentStep);
  if (state.selfActor !== actor || !snapshot || seen_current_step === undefined) {
    throw new Error("The current next step could not be verified. Reopen the deal and try again.");
  }
  const rawDate = data.get("next_date");
  return {
    deal: dealId,
    text: String(data.get("text") || "").trim(),
    next_date: typeof rawDate === "string" && rawDate ? rawDate : null,
    seen_change_id: snapshot.seen,
    seen_current_step,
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
  if ((meta.payloadError ?? meta.code) === "version_conflict") {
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
  const draftKey = `next-step:${actor}:${dealId}`;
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
  const reviewed = pending ? undefined : await readStep();
  const kept = state.formDrafts?.get(draftKey);
  if (reviewed && kept && !kept.conflict && Object.keys(kept.values).length === 0) {
    state.formDrafts?.delete(draftKey);
  }
  // Next-step drafts store an EngineStepSnapshot as their reviewed value.
  const reviewedSnapshot = (state.formDrafts?.get(draftKey)?.reviewed ?? reviewed) as EngineStepSnapshot | undefined;
  const step = reviewedSnapshot?.currentStep;
  const stepDue = typeof step?.due_on === "string" ? step.due_on : "";
  openForm({
    draftKey,
    reviewed,
    title: `Next step — ${deal.name}`,
    submit: pending ? "Check outcome" : "Set next step",
    form: {
      kind: "next-step",
      text: pending?.text ?? String(step?.description ?? ""),
      date: pending ? (pending.next_date ?? "") : stepDue >= businessDay() ? stepDue : "",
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
          request = buildNextStepRequest(dealId, data, actor, draftKey, reviewed);
          state.nextStepRequests.set(dealId, request);
        }
        await state.client?.setNextStep(request);
      } catch (error) {
        await handleNextStepSubmitError(error, dealId, request, checking, readStep);
      } finally {
        state.nextStepInFlight.delete(dealId);
      }
      state.nextStepRequests.delete(dealId);
      // A replay can confirm an older action after a partner made a newer one.
      // Read the current board instead of painting the replay over it.
      void state.boardSync?.requestRefresh("after-write");
      showToast(`Next step confirmed on ${state.deals.get(dealId)?.name || deal.name}`);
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

type NationalCreationFormOptions = {
  operationKey: string;
  context: string;
  title: string;
  submit: string;
  form: DomChild[];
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
          if (name !== "AbortError") console.warn("Could not refresh the board to open an account", { name });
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
  for (const [name, value] of Object.entries(retained ?? {})) {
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

function validateNationalCreationReceipt(result: Record<string, unknown> | null | undefined, receiptId: string): void {
  const receiptValue = result ? result[receiptId] : undefined;
  if (
    result?.ok !== true ||
    result.needs_confirm ||
    result.error ||
    result.conflict ||
    typeof receiptValue !== "string" ||
    !receiptValue.trim()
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
    form,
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
        validateNationalCreationReceipt(result, receiptId);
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
  openForm({
    operationKey,
    title: `Market agent — ${deal.name}`,
    submit: "Save market agent",
    form: [el("p", null, "Current agent: ", String(deal.market_agent || "Unassigned")), marketAgentPicker()],
    onSubmit: async (data) => {
      let request: Record<string, unknown> | null | undefined = state.commands?.pending(operationKey);
      if (!request) {
        const party = data.get("agent_party_id");
        if (!party) throw new Error("Choose an existing person as the market agent.");
        request = { deal: dealId, agent_party_id: party, seen_change_id: deal.seen };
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
  wireMarketAgentPicker();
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
  nationalCreationForm({
    operationKey: "account",
    context: "National accounts",
    title: "Add national account",
    submit: "Create account",
    form: [
      el(
        "div",
        { class: "field" },
        el("label", { for: "accountName" }, "Company name"),
        el("input", { id: "accountName", name: "name", required: "" }),
      ),
      "\n    ",
      accountOwnerField("accountOwner", state.selfActor),
    ],
    separate: "separate company",
    chooseCompany: true,
    request: (data) => ({
      name: String(data.get("name") || "").trim(),
      owner: String(data.get("owner")),
      next_deal_save: true,
    }),
    send: async (args) => {
      if (!state.client) throw new Error("Deal Room client is not initialized.");
      return state.client.createNationalAccount(args);
    },
    receiptId: "account_client_id",
    success: "National account created",
  });
}

function addMarketDealForm(): void {
  const selected = account();
  if (!selected) return;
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

function accountOwnerForm(): void {
  const selected = account();
  if (!selected) return;
  const operationKey = `national-owner:${selected.account_client_id}`;
  openForm({
    operationKey,
    draftKey: operationKey,
    context: selected.account_name || "National account",
    title: "Change account owner",
    submit: "Save owner",
    form: [accountOwnerField("newAccountOwner", selected.account_owner)],
    onSubmit: async (data) => {
      let request: Record<string, unknown> | null | undefined = state.commands?.pending(operationKey);
      if (!request) {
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
  if (operating.dataset.operatingState === "active") {
    await patchOperatingState(dealId, { state: "active" });
    return;
  }
  parkDealForm(dealId);
}

async function handleNextStepClick(step: HTMLElement): Promise<void> {
  const dealId = step.dataset.nextStep;
  if (!dealId) return;
  try {
    await nextStepForm(dealId);
  } catch (error) {
    showToast(errorMessage(error), { error: true });
  }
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
    await retryCellWrite(retryWrite.dataset.retryWrite);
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
  const step = target.closest<HTMLElement>("[data-next-step]");
  if (step) {
    await handleNextStepClick(step);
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
  const ownerButton = $("#ownerButton");
  if (ownerButton) ownerButton.onclick = accountOwnerForm;
  const callModeButton = $("#callModeButton");
  if (callModeButton) callModeButton.onclick = () => state.callModeUi?.open();
  const callModeStop = $("#callModeStop");
  if (callModeStop) callModeStop.onclick = () => state.callModeUi?.stop();
  const postCallRefresh = $("#postCallRefresh");
  if (postCallRefresh) postCallRefresh.onclick = () => state.callModeUi?.refreshPostCall();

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
    // board-sync requires a feed reader; National Accounts never polls the retired change feed.
    readChanges: async () => null,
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
  // Outside live mode the board re-reads once a minute (MIN_POLL_MS) and sleeps
  // while the tab is hidden or idle; live mode reads on return and on live
  // notices instead. Refreshes coalesce with post-write reads in one queue.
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
  if (linkedDeal && state.deals.has(linkedDeal)) await openDeal(linkedDeal);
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
