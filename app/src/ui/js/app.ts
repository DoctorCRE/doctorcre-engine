import type { mountNationalAccountRollup } from "../client-deals.tsx";
import { mountDealRoomBoard } from "../deal-room-board.tsx";
import { mountDealRoomForm } from "../deal-room-forms.tsx";
import { mountLiveRefresh } from "../live-channel.ts";
import { updatedLabel } from "./auto-refresh.ts";
import { type BoardRow, type BoardSnapshot, type BoardStatus, createBoardSync, SYNC_STATES } from "./board-sync.ts";
import { deploymentIdentity, resolveDealroomBoot } from "./boot-mode.ts";
import { businessDay } from "./business-date.ts";
import { daysBetween, toDay } from "./calendar-model.ts";
import { CALL_MODE_HEADER, CALL_MODE_URL, createCallMode } from "./call-mode.ts";
import { fieldLabel, parkingReasonLabel } from "./change-receipts.ts";
import { ACTOR_LABEL, createClient, PHASES, phaseLabel } from "./client.ts";
import { type CommandRequest, type CommandState, pendingCommand, performCommand } from "./command-feedback.ts";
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
import { nationalMarketLabel } from "./local-deals-model.ts";
import {
  createFormDialog,
  createNationalAccountForms,
  type NationalAccountFormState,
  type OperatingStatePatch,
} from "./national-account-forms.ts";
import { domChildren as childNodes, domElements, paintChangedChildren } from "./navigation.ts";
import { boardColumnLabel, CLOSED_SLUG, columnByValue, groupByColumn } from "./pipeline-model.ts";
import { createPostCallClient } from "./post-call-review-client.ts";
import { showToast } from "./toast.ts";
import { TOUCH_LAYOUT } from "./touch-layout.ts";
import { uuidv4 } from "./uuid.ts";
import { mountVisibilityPoll } from "./visibility-poll.ts";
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

type DealRoomBoardResult = Omit<BoardSnapshot, "deals"> & {
  actor?: string;
  deals?: DealRecord[];
  accounts?: AccountSummary[];
  closed_deals?: DealRecord[];
};

type DealRoomClientLike = NonNullable<NationalAccountFormState["client"]> & {
  selfActor?: string | null;
  getBoard(args?: Record<string, unknown>): Promise<DealRoomBoardResult>;
  patchDealField(request: CommandRequest): Promise<unknown>;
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
type AccountRollupHandle = ReturnType<typeof mountNationalAccountRollup>;
type DealRoomBoardHandle = ReturnType<typeof mountDealRoomBoard>;

type FieldWriteResult = Awaited<ReturnType<typeof performFieldWrite>>;
type WriteOptions = { surface?: "toast" | "inline" };

type AppState = Omit<NationalAccountFormState, "client" | "deals" | "accounts" | "boardSync"> & {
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
  pendingSignature: string | null;
  callModeUi: CallModeUi | null;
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
const { nextStepForm, parkDealForm, addAccountForm, addMarketDealForm, marketAgentForm, accountOwnerForm } =
  createNationalAccountForms({
    state,
    document: globalThis.document,
    openForm: createFormDialog({ state, document: globalThis.document, mountForm: mountDealRoomForm }),
    account,
    actorName,
    loadHome,
    openNationalAccount,
    patchOperatingState,
    renderBoardOnly,
    showToast,
  });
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
