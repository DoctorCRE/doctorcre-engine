import { disposeAnswerBlocks, mountAnswerBlocks } from "../answer-blocks.tsx";
import { mountAutoRefresh, readWithDeadline } from "./auto-refresh.ts";
import { resolveDealroomBoot } from "./boot-mode.ts";
import { createCommandDock } from "./command-dock.ts";
import { type CommandState, performCommand } from "./command-feedback.ts";
import {
  accessRows,
  archiveOperationKey,
  type ConversationListRow,
  type ConversationRoute,
  classifyReadFailure,
  conversationRoute,
  conversationState,
  createArgs,
  createOperationKey,
  type DocConversationPayload,
  EXPOSURE_STATEMENT,
  identityHeader,
  idFromSearch,
  LIST_EMPTY,
  LIST_SCOPE,
  listArgs,
  listPagingState,
  listRows,
  PARTNER_SLUGS,
  pagingState,
  pinOperationKey,
  renameArgs,
  renameOperationKey,
  SHARING_CAVEAT,
  shareArgs,
  shareCandidates,
  shareOperationKey,
  TITLE_HISTORY_UNREADABLE,
  turnRows,
  visibleCountLine,
} from "./conversations-model.ts";
import { selectDocRecord } from "./doc-context.ts";
import { createLiveClient } from "./live-client.ts";
import { domChildren as childNodes, domElements } from "./navigation.ts";
import { createPageBudget } from "./read-budget.ts";
import { mountPrefs } from "./shell.ts";
import { uuidv4 } from "./uuid.ts";
import { formatClock } from "./visual-system.ts";

type ConversationCatchup = {
  payload: DocConversationPayload;
  pages: number;
};

type ConversationReadState =
  | { state: "pending" | "malformed" | "refused"; refreshing?: boolean; catchup?: ConversationCatchup }
  | {
      state: "read";
      payload: DocConversationPayload;
      observed_at: string;
      refreshing?: boolean;
      catchup?: ConversationCatchup;
    }
  | { state: string; sentence?: string; refreshing?: boolean; catchup?: ConversationCatchup };

type DocConversationListPayload = {
  conversations: unknown[];
  more?: boolean;
  next_cursor?: string | null;
  visible_conversation_count?: number;
  [key: string]: unknown;
};

type ListReadState =
  | { state: "pending"; payload: null; rows: ConversationListRow[] }
  | { state: "read"; payload: DocConversationListPayload; rows: ConversationListRow[] }
  | { state: "unavailable"; payload: null; rows: ConversationListRow[]; sentence: string };

type ConversationsClient = {
  readDocConversation(args: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<unknown>;
  listDocConversations(args: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<unknown>;
  createDocConversation(args: Record<string, unknown>): Promise<unknown>;
  renameDocConversation(args: Record<string, unknown>): Promise<unknown>;
  shareDocConversation(args: Record<string, unknown>): Promise<unknown>;
};

type DockHandle = {
  record: ReturnType<typeof createCommandDock>["record"];
  mount: () => void;
  render: () => void;
};

type OperationEntry = {
  args: Record<string, unknown>;
  summary: string;
  send: (request: Record<string, unknown>) => Promise<unknown>;
};

type BuiltArgs = { ok: true; args: Record<string, unknown> } | { ok: false; message: string };

const { el } = domElements();

function requireElement(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing conversation element #${id}`);
  return node;
}

const errorStatus = (error: unknown): number | undefined =>
  typeof error === "object" && error !== null && "status" in error && typeof error.status === "number"
    ? error.status
    : undefined;

const errorName = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "name" in error && typeof error.name === "string"
    ? error.name
    : undefined;

const errorMessage = (error: unknown): string | undefined => (error instanceof Error ? error.message : undefined);

/** The page of turns this page asks for. */
const LIMIT = 50;
let focusedRoute: ConversationRoute | null = null;
const renderedTurns = new Map<string, { element: HTMLLIElement; host: HTMLElement }>();

/** One place holds what this page believes; nothing else keeps a copy. */
const routeTargetMsgId = (route: ConversationRoute): string | null =>
  route.state === "ok" ? (route.targetMsgId ?? null) : null;

const view: {
  route: ConversationRoute;
  sequence: number;
  conversation: ConversationReadState;
  list: ListReadState;
  includeArchived: boolean;
} = {
  route: { state: "missing", id: null, given: null },
  sequence: 0,
  conversation: { state: "pending" },
  list: { state: "pending", payload: null, rows: [] },
  includeArchived: false,
};

let client: ConversationsClient | null = null;

// A cancelled traversal must settle even if its adapter ignores abort. Live
// reads also forward the signal to the transport, outside the verb arguments.
function readClient(
  method: "readDocConversation" | "listDocConversations",
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  if (!client) return Promise.reject(new Error("Conversations client unavailable"));
  const activeClient = client;
  return signal
    ? readWithDeadline((current) => activeClient[method](args, { signal: current }), { signal })
    : activeClient[method](args);
}

const loadedPages = { conversation: 1, list: 1 };

function invalidateConversations(): void {
  view.sequence++;
  view.conversation = { state: "refused" };
  view.list = { state: "unavailable", payload: null, rows: [], sentence: "Sign in to continue" };
  render();
}
globalThis.addEventListener?.("doctorcre-session-invalidated", invalidateConversations);

let commandState: CommandState = {};
let dock: DockHandle = { record: () => {}, mount: () => {}, render: () => {} };
/** What each open operation would send again: the dock's buttons need it. */
const operations = new Map<string, OperationEntry>();

function announce(text: string): void {
  const live = document.getElementById("conversationLive");
  if (live && text && live.textContent !== text) live.textContent = text;
}

const asOf = (read: ConversationReadState): string =>
  read.state === "read" && "observed_at" in read && formatClock(read.observed_at)
    ? `As of ${formatClock(read.observed_at)}`
    : "unknown";

const payloadOf = (): DocConversationPayload | null =>
  view.conversation.state === "read" && "payload" in view.conversation ? view.conversation.payload : null;

/* -------------------------------------------------------------------- painting */

function renderHero(): void {
  const payload = payloadOf();
  const header = identityHeader(payload);
  const badge = requireElement("visibilityBadge");
  // With no thread selected the hero carries only the page title: no
  // placeholder or unknown-status copy sits above the list.
  const asOfText = asOf(view.conversation);
  const heroPieces = [
    requireElement("conversationId"),
    requireElement("conversationAsOf"),
    badge,
    requireElement("heroFacts"),
    requireElement("titleHistoryLine"),
  ];
  for (const piece of heroPieces) piece.hidden = !header;
  if (!header) {
    requireElement("pageTitle").textContent = "Conversations";
    requireElement("conversationId").textContent = "";
    requireElement("conversationAsOf").textContent = "";
    requireElement("visibilityWord").textContent = "";
    requireElement("heroFacts").replaceChildren();
    return;
  }
  requireElement("conversationAsOf").textContent = asOfText;
  requireElement("pageTitle").textContent = header.title;
  requireElement("conversationId").textContent = header.id;
  badge.setAttribute("data-visibility", header.visibility);
  requireElement("visibilityWord").textContent = header.word;
  const facts = [
    `Version ${header.version}`,
    `Created by ${header.createdBy}`,
    header.pinned ? `Pinned at ${header.pinnedClock}` : "Not pinned",
    header.archived ? `Archived at ${header.archivedClock}` : "Not archived",
  ];
  requireElement("heroFacts").replaceChildren(...childNodes(facts.map((fact) => el("li", null, String(fact ?? "")))));
}

function createTurnItem(): { element: HTMLLIElement; host: HTMLElement } {
  const element = document.createElement("li");
  element.className = "turn";
  element.tabIndex = -1;
  element.replaceChildren(
    ...childNodes([
      el("div", { class: "turn-top" }, el("span", { class: "turn-role" }), el("span", { class: "turn-clock" })),
      el("p", { class: "turn-body" }),
      el("div", { class: "turn-answer" }),
    ]),
  );
  const host = element.querySelector<HTMLElement>(".turn-answer");
  if (!host) throw new Error("Missing .turn-answer host");
  return { element, host };
}

function updateTurnItem(
  turnList: HTMLElement,
  index: number,
  turn: ReturnType<typeof turnRows>[number],
  identity: string,
  targetMsgId: string | null,
): void {
  let item = renderedTurns.get(identity);
  if (!item) {
    item = createTurnItem();
    renderedTurns.set(identity, item);
  }
  const { element, host } = item;
  element.dataset.role = turn.role;
  element.dataset.sequence = String(turn.sequence);
  element.dataset.msgId = turn.msgId ?? "";
  element.dataset.target = String(turn.msgId === targetMsgId);
  for (const [selector, text] of [
    [".turn-role", turn.role],
    [".turn-clock", turn.clock],
    [".turn-body", turn.body],
  ] as const) {
    const node = element.querySelector(selector);
    if (node && node.textContent !== text) node.textContent = text;
  }
  if (turnList.children[index] !== element) turnList.insertBefore(element, turnList.children[index] ?? null);
  mountAnswerBlocks(host, turn.answerBlocks, identity);
}

function conversationOrbState(stateName: string): "healthy" | "urgent" | "still" {
  if (stateName === "ready" || stateName === "empty") return "healthy";
  if (["refused", "unavailable", "not_found", "malformed"].includes(stateName)) return "urgent";
  return "still";
}

function renderTurns(): void {
  const payload = payloadOf();
  const state = conversationState(view.conversation, view.route);
  const block = requireElement("turnsState");
  block.setAttribute("data-state", state.state);
  requireElement("turnsStateTitle").textContent = state.sentence || "";
  block.hidden = state.state === "ready";
  requireElement("conversationOrb").setAttribute("data-state", conversationOrbState(state.state));
  const turns = turnRows(payload);
  const turnList = requireElement("turnList");
  const targetMsgId = routeTargetMsgId(view.route);
  const keep = new Set<string>();
  for (const [index, turn] of turns.entries()) {
    const identity = JSON.stringify([view.route.id, turn.msgId ?? turn.sequence]);
    keep.add(identity);
    updateTurnItem(turnList, index, turn, identity, targetMsgId);
  }
  for (const [identity, item] of renderedTurns) {
    if (keep.has(identity)) continue;
    disposeAnswerBlocks(item.host);
    item.element.remove();
    renderedTurns.delete(identity);
  }
  const paging = pagingState(payload);
  requireElement("pagingBlock").hidden = !paging.more && !view.conversation.catchup;
  requireElement("pagingTitle").textContent = view.conversation.catchup
    ? "Conversation refresh is incomplete. Show more to finish refreshing."
    : "More turns are held";
  if (targetMsgId && view.conversation.state === "read" && !turns.some((turn) => turn.msgId === targetMsgId)) {
    block.hidden = false;
    block.setAttribute("data-state", paging.more ? "target_pending" : "target_missing");
    requireElement("turnsStateTitle").textContent = paging.more
      ? "The linked turn has not been reached. Show more to continue toward it."
      : "The linked turn is unavailable in this conversation.";
  }
}

function renderAccess(): void {
  const payload = payloadOf();
  const rows = accessRows(payload);
  requireElement("accessList").replaceChildren(
    ...childNodes(
      rows.length
        ? rows.map((row) =>
            el(
              "li",
              { class: "work-item", "data-priority": "ordinary", "data-grantee": row.grantee ?? "" },
              "\n    ",
              el(
                "div",
                null,
                el("h3", { class: "access-row" }, String(row.grantee ?? "")),
                "\n    ",
                el(
                  "div",
                  { class: "work-meta" },
                  el("span", null, "granted by ", String(row.grantedBy ?? ""), " · ", String(row.clock ?? "")),
                ),
              ),
              "\n    ",
              el("div", { class: "stack-end" }),
              "\n  ",
            ),
          )
        : payload
          ? el(
              "li",
              { class: "work-item", "data-priority": "ordinary" },
              el(
                "div",
                null,
                el("h3", { class: "access-row" }, "Nobody else can read this conversation"),
                el("div", { class: "work-meta" }, el("span", null)),
              ),
              el("div", { class: "stack-end" }),
            )
          : "",
    ),
  );
  requireElement("shareControls").replaceChildren(
    ...childNodes(
      shareCandidates(payload, PARTNER_SLUGS).map((row) =>
        el(
          "button",
          { class: "btn share-toggle", type: "button", "data-share": row.slug ?? "", "aria-pressed": row.granted },
          row.granted ? "Shared with" : "Not shared with",
          " ",
          String(row.slug ?? ""),
        ),
      ),
    ),
  );
  const header = identityHeader(payload);
  for (const id of ["renameInput", "renameSave", "pinToggle", "archiveToggle"]) {
    const control = document.getElementById(id);
    if (control instanceof HTMLInputElement || control instanceof HTMLButtonElement) control.disabled = !header;
  }
  const pinToggle = requireElement("pinToggle");
  pinToggle.setAttribute("aria-pressed", header ? String(header.pinned) : "false");
  pinToggle.textContent = header?.pinned ? "Unpin this conversation" : "Pin this conversation";
  const archiveToggle = requireElement("archiveToggle");
  archiveToggle.setAttribute("aria-pressed", header ? String(header.archived) : "false");
  archiveToggle.textContent = header?.archived ? "Take this out of the archive" : "Archive this conversation";
}

function renderList(): void {
  const list = requireElement("conversationList");
  const active = document.activeElement;
  const focusedId = active instanceof HTMLElement && list.contains(active) ? (active.dataset.open ?? null) : null;
  const payload = view.list.state === "read" ? view.list.payload : null;
  const countLine = requireElement("visibleCountLine");
  countLine.textContent = visibleCountLine(payload);
  const loading = view.list.state === "pending";
  countLine.hidden = loading;
  const rows = view.list.rows;
  // IN THE VERB'S ORDER. `.map` walks the array as the record layer handed it
  // over; nothing here sorts, filters or regroups, because pinned-first then
  // most-recently-updated is the store's rule and not this page's.
  list.replaceChildren(
    ...childNodes(
      rows.map((row) =>
        el(
          "li",
          {
            class: "work-item",
            "data-priority": row.pinned ? "deadline" : "ordinary",
            "data-conversation": row.id ?? "",
            "data-visibility": row.visibility ?? "",
          },
          "\n    ",
          el(
            "div",
            null,
            "\n      ",
            el("h3", { class: "list-title" }, String(row.title ?? "")),
            "\n      ",
            el(
              "p",
              { class: "list-meta" },
              String(row.visibility === "shared" ? "shared" : "private"),
              row.pinned ? " · pinned" : "",
              row.archived ? " · archived" : "",
              row.latestClock ? [" · last said ", String(row.latestClock ?? "")] : "",
              " · ",
              el("span", { class: "mono" }, String(row.id ?? "")),
            ),
            "\n      ",
            el(
              "div",
              { class: "list-open" },
              el("button", { class: "btn", type: "button", "data-open": row.id ?? "" }, "Open this conversation"),
            ),
            "\n    ",
          ),
          "\n  ",
        ),
      ),
    ),
  );
  if (focusedId) {
    [...list.querySelectorAll<HTMLElement>("[data-open]")]
      .find((button) => button.dataset.open === focusedId)
      ?.focus({ preventScroll: true });
  }
  const archivedToggle = requireElement("archivedToggle");
  archivedToggle.setAttribute("aria-pressed", String(view.includeArchived));
  archivedToggle.textContent = view.includeArchived ? "Hide archived" : "Show archived";
  requireElement("listPagingBlock").hidden = !listPagingState(payload).more;
  const block = requireElement("listState");
  const bare = view.list.state === "read" && rows.length === 0;
  block.hidden = !(loading || bare || view.list.state === "unavailable");
  block.dataset.state = loading
    ? "loading"
    : view.list.state === "unavailable"
      ? "unavailable"
      : bare
        ? "empty"
        : "ready";
  requireElement("listStateTitle").textContent = loading
    ? "Reading conversations…"
    : view.list.state === "unavailable"
      ? view.list.sentence
      : bare
        ? LIST_EMPTY
        : "";
}

function render(): void {
  if (!document.getElementById("listScope")) return;
  renderHero();
  renderTurns();
  renderAccess();
  renderList();
}

/* --------------------------------------------------------------------- reading */

async function readConversationPages(
  args: Record<string, unknown>,
  initial: DocConversationPayload,
  initialPages: number,
  options: { sequence: number; background: boolean; targetMsgId: string | null; signal: AbortSignal | undefined },
): Promise<{ payload: DocConversationPayload; pages: number } | null> {
  let payload = initial;
  let pages = initialPages;
  const takePage = createPageBudget();
  takePage();
  const needsMore = () =>
    pagingState(payload).more &&
    (options.background
      ? pages < loadedPages.conversation
      : Boolean(options.targetMsgId) && !turnRows(payload).some((turn) => turn.msgId === options.targetMsgId));
  // eslint-disable-next-line no-restricted-syntax -- Conversation target traversal has a max of 100 pages; takePage runs before each page read.
  while (needsMore()) {
    try {
      takePage();
    } catch (error) {
      const msg = errorMessage(error);
      if (msg === "page_limit" || msg === "read_paused") break;
      throw error;
    }
    const prevAfter = pagingState(payload).after;
    const rawIncoming = await readClient("readDocConversation", { ...args, after_sequence: prevAfter }, options.signal);
    // The conversation read endpoint returns the DocConversationPayload wire contract checked by conversations-model.
    const incoming = rawIncoming as DocConversationPayload;
    if (view.sequence !== options.sequence || options.signal?.aborted) return null;
    const incomingPaging = pagingState(incoming);
    if (incomingPaging.more && (incomingPaging.after ?? -Infinity) <= (prevAfter ?? -Infinity)) {
      throw new Error("Conversation paging did not advance");
    }
    payload = { ...incoming, turns: [...payload.turns, ...incoming.turns] };
    pages++;
  }
  return { payload, pages };
}

function focusTargetTurn(background: boolean): void {
  const focusTargetMsgId = routeTargetMsgId(view.route);
  if (background || focusedRoute === view.route || !focusTargetMsgId || view.conversation.state !== "read") return;
  const target = [...requireElement("turnList").querySelectorAll<HTMLElement>("[data-msg-id]")].find(
    (node) => node.dataset.msgId === focusTargetMsgId,
  );
  if (!target) return;
  target.focus({ preventScroll: true });
  target.scrollIntoView?.({ block: "center" });
  focusedRoute = view.route;
}

function conversationReadPlan(
  conversationId: string,
  after: number | null,
  background: boolean,
  held: DocConversationPayload | null,
) {
  const args: Record<string, unknown> = { conversation_id: conversationId, limit: LIMIT };
  const catchup = background ? (view.conversation.catchup ?? null) : null;
  const prefix = catchup?.payload || (Number.isInteger(after) ? held : null);
  if (catchup) args.after_sequence = pagingState(catchup.payload).after;
  else if (Number.isInteger(after)) args.after_sequence = after;
  const startPages = catchup ? catchup.pages + 1 : Number.isInteger(after) ? loadedPages.conversation + 1 : 1;
  return { args, prefix, startPages };
}

function recordConversationError(error: unknown): boolean {
  const status = errorStatus(error);
  if (status === 401 || status === 403) {
    invalidateConversations();
    return true;
  }
  const failure = classifyReadFailure(error);
  view.conversation = { state: failure.state, sentence: failure.sentence };
  return false;
}

/**
 * One read, settled on its own. A failure is classified from its STATUS and its
 * CODE, and a read that lands after a newer one was issued is discarded — the
 * page paints the latest picture it asked for, never the last one that arrived.
 */
async function takeConversation({
  after = null,
  background = false,
  signal,
}: {
  after?: number | null;
  background?: boolean;
  signal?: AbortSignal;
} = {}): Promise<void> {
  if (view.route.state !== "ok") {
    view.conversation = view.route.state === "malformed" ? { state: "malformed" } : { state: "pending" };
    render();
    return;
  }
  const sequence = view.sequence;
  const held = payloadOf();
  if (view.conversation.state === "read") view.conversation = { ...view.conversation, refreshing: true };
  render();
  try {
    const { args, prefix, startPages } = conversationReadPlan(view.route.id, after, background, held);
    const rawFirst = await readClient("readDocConversation", args, signal);
    // The conversation read endpoint returns the DocConversationPayload wire contract checked by conversations-model.
    const first = rawFirst as DocConversationPayload;
    if (view.sequence !== sequence || signal?.aborted) return;
    const merged = prefix ? { ...first, turns: [...prefix.turns, ...first.turns] } : first;
    const result = await readConversationPages(args, merged, startPages, {
      sequence,
      background,
      targetMsgId: routeTargetMsgId(view.route),
      signal,
    });
    if (!result) return;
    if (background && result.pages < loadedPages.conversation && pagingState(result.payload).more) {
      view.conversation = { ...view.conversation, refreshing: false, catchup: result };
    } else {
      loadedPages.conversation = result.pages;
      view.conversation = { state: "read", payload: result.payload, observed_at: new Date().toISOString() };
    }
  } catch (error) {
    if (view.sequence !== sequence || signal?.aborted) return;
    if (recordConversationError(error)) return;
  }
  render();
  focusTargetTurn(background);
}

/**
 * The list read. One call, one page, and a cursor that is passed back UNREAD.
 *
 * A `cursor` APPENDS: the verb's order is a single sequence across pages, so
 * the next page continues the one on screen and re-sorting the union would
 * destroy the ordering paging exists to preserve. No cursor means a fresh
 * first page, which is what every write settles into.
 */
async function takeList({
  cursor = null,
  background = false,
  signal,
}: {
  cursor?: string | null;
  background?: boolean;
  signal?: AbortSignal;
} = {}): Promise<void> {
  const sequence = view.sequence;
  const held = cursor ? view.list.rows : [];
  try {
    const rawPayload = await readClient(
      "listDocConversations",
      listArgs({ cursor, includeArchived: view.includeArchived }),
      signal,
    );
    // The list endpoint returns the DocConversationListPayload wire contract validated by listRows/listPagingState.
    let payload = rawPayload as DocConversationListPayload;
    if (view.sequence !== sequence || signal?.aborted) return;
    if (background) {
      const takePage = createPageBudget();
      // eslint-disable-next-line no-restricted-syntax -- Conversation-list catch-up has a max of 100 pages; takePage runs before each retained-page read.
      for (let page = 1; page < loadedPages.list && listPagingState(payload).more; page++) {
        takePage();
        const rawIncoming = await readClient(
          "listDocConversations",
          listArgs({ cursor: listPagingState(payload).cursor, includeArchived: view.includeArchived }),
          signal,
        );
        // The paginated list response carries the same DocConversationListPayload contract.
        const incoming = rawIncoming as DocConversationListPayload;
        if (view.sequence !== sequence || signal?.aborted) return;
        payload = { ...incoming, conversations: [...payload.conversations, ...incoming.conversations] };
      }
    } else {
      loadedPages.list = cursor ? loadedPages.list + 1 : 1;
    }
    view.list = { state: "read", payload, rows: [...held, ...listRows(payload)] };
  } catch (error) {
    const status = errorStatus(error);
    if (status === 401 || status === 403) {
      invalidateConversations();
      return;
    }
    if (view.sequence !== sequence) return;
    const failure = classifyReadFailure(error);
    view.list = { state: "unavailable", payload: null, rows: held, sentence: failure.sentence };
  }
  render();
}

async function load({
  background = false,
  signal,
}: {
  background?: boolean;
  signal?: AbortSignal;
} = {}): Promise<void> {
  selectDocRecord("conversation", view.route.state === "ok" ? view.route.id : null);
  view.sequence += 1;
  const readOptions = signal ? { background, signal } : { background };
  await Promise.all([takeConversation(readOptions), takeList(readOptions)]);
  if (signal?.aborted) return;
  const state = conversationState(view.conversation, view.route);
  announce(state.sentence || visibleCountLine(view.list.state === "read" ? view.list.payload : null));
}

/** Opening one sets `?id=` so Back restores the list this page came from. */
function open(id: string): void {
  selectDocRecord("conversation", id);
  const route = idFromSearch(`?id=${id}`);
  view.route = route;
  view.conversation = { state: "pending" };
  try {
    globalThis.history?.pushState?.({ id }, "", `/doc-chats?id=${id}`);
  } catch (error) {
    const name = errorName(error);
    if (name !== "SecurityError") console.warn("Could not update the conversation address", { name });
  }
  void load();
}

/* --------------------------------------------------------------------- writing */

async function dispatch(
  operationKey: string,
  args: Record<string, unknown>,
  summary: string,
  sendFn: (request: Record<string, unknown>) => Promise<unknown>,
) {
  const result = await performCommand({
    operationKey,
    args,
    getState: () => commandState,
    setState: (next) => {
      commandState = next;
    },
    newKey: uuidv4,
    call: (request) => sendFn(request),
  });
  if (result.started) operations.set(operationKey, { args: result.request || args, summary, send: sendFn });
  dock.record(operationKey, {
    summary,
    status: result.status,
    reason: result.message || null,
    // eslint-disable-next-line no-restricted-syntax -- Conversation command receipt only; 0 automatic attempts, and any retry requires a fresh user action.
    retry: result.retry,
    undo: false,
    request: result.request,
  });
  if (result.message) announce(result.message);
  // Only the record layer knows what the store now holds, so a settled write
  // re-reads it rather than painting the answer this page hoped for.
  //
  // A conflict re-reads for exactly the same reason and for one more: the
  // re-read is the ONLY source of the version the next attempt may carry. The
  // version the refusal named is evidence that something moved, and using it
  // as the next base would overwrite whatever moved it.
  if (result.status === "ok" || result.status === "conflict") {
    const createdId =
      result.status === "ok" &&
      operationKey === createOperationKey() &&
      typeof result.response === "object" &&
      result.response !== null &&
      "conversation_id" in result.response &&
      typeof result.response.conversation_id === "string"
        ? result.response.conversation_id
        : null;
    if (createdId) {
      open(createdId);
      return result;
    }
    await load();
  }
  return result;
}

function send(
  operationKey: string,
  built: BuiltArgs,
  summary: string,
  call: (request: Record<string, unknown>) => Promise<unknown>,
): void {
  if (!built.ok) {
    announce(built.message);
    dock.record(operationKey, { summary, status: "refused", reason: built.message, undo: false });
    return;
  }
  dock.record(operationKey, { summary, status: "sending", undo: false });
  void dispatch(operationKey, built.args, summary, call);
}

function inputValue(id: string): string | undefined {
  const node = document.getElementById(id);
  return node instanceof HTMLInputElement || node instanceof HTMLSelectElement ? node.value : undefined;
}

function create(): void {
  const raw = createArgs({
    title: inputValue("createTitleInput"),
    visibility: inputValue("createVisibility"),
  });
  const built: BuiltArgs = raw.ok ? { ok: true, args: raw.args } : { ok: false, message: raw.message ?? "" };
  const title = built.ok && typeof built.args.title === "string" ? built.args.title : "";
  send(createOperationKey(), built, `Create the conversation "${title}"`, (request) => {
    if (!client) return Promise.reject(new Error("Conversations client unavailable"));
    return client.createDocConversation(request);
  });
}

function rename(change: Record<string, unknown>, operationKey: string, summary: string): void {
  const raw = renameArgs(payloadOf(), change);
  const built: BuiltArgs = raw.ok ? { ok: true, args: raw.args } : { ok: false, message: raw.message ?? "" };
  send(operationKey, built, summary, (request) => {
    if (!client) return Promise.reject(new Error("Conversations client unavailable"));
    return client.renameDocConversation(request);
  });
}

function share(slug: string, granted: boolean): void {
  const header = identityHeader(payloadOf());
  const raw = shareArgs(header?.id, slug, granted);
  const built: BuiltArgs = raw.ok ? { ok: true, args: raw.args } : { ok: false, message: raw.message ?? "" };
  send(
    shareOperationKey(header?.id ?? "", slug),
    built,
    `${granted ? "Share" : "Stop sharing"} this conversation with ${slug}`,
    (request) => {
      if (!client) return Promise.reject(new Error("Conversations client unavailable"));
      return client.shareDocConversation(request);
    },
  );
}

function mountDock(): void {
  const root = document.getElementById("receiptDock");
  if (!root) return;
  dock = createCommandDock({
    root,
    // A refusal is settled: the kernel dropped the entry, so this starts over
    // with the same arguments and a new key, which is the only correct retry.
    onDispatch: (operationKey) => {
      const entry = operations.get(operationKey);
      if (entry?.args) void dispatch(operationKey, entry.args, entry.summary, entry.send);
    },
    // An unknown outcome is reconciled by re-sending the SAME frozen request;
    // the kernel returns the retained one, so the same arguments are passed.
    onReconcile: (operationKey) => {
      const entry = operations.get(operationKey);
      if (entry?.args) void dispatch(operationKey, entry.args, entry.summary, entry.send);
    },
    onUndo: null,
  });
  dock.mount();
}

function wireControls(): void {
  document.getElementById("retryRead")?.addEventListener("click", () => {
    void load();
  });
  document.getElementById("showMore")?.addEventListener("click", () => {
    const paging = pagingState(payloadOf());
    if (view.conversation.catchup) void takeConversation({ background: true });
    else if (paging.more) void takeConversation({ after: paging.after });
  });
  // The toggle is not a filter over rows this page already holds: it is the
  // verb's `include_archived`, so pressing it costs a fresh read and the page
  // shows exactly what the record layer returns for that argument.
  document.getElementById("archivedToggle")?.addEventListener("click", () => {
    view.includeArchived = !view.includeArchived;
    view.sequence += 1;
    void takeList();
  });
  document.getElementById("showMoreConversations")?.addEventListener("click", () => {
    const paging = listPagingState(view.list.state === "read" ? view.list.payload : null);
    if (paging.more) void takeList({ cursor: paging.cursor });
  });
  document.getElementById("conversationList")?.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest("[data-open]");
    const id = button?.getAttribute("data-open");
    if (id) open(id);
  });
  document.getElementById("shareControls")?.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest("[data-share]");
    const slug = button?.getAttribute("data-share");
    if (button && slug) share(slug, button.getAttribute("aria-pressed") !== "true");
  });
  document.getElementById("createSave")?.addEventListener("click", () => create());
  document.getElementById("renameSave")?.addEventListener("click", () => {
    const header = identityHeader(payloadOf());
    rename({ title: inputValue("renameInput") }, renameOperationKey(header?.id ?? ""), "Rename this conversation");
  });
  document.getElementById("pinToggle")?.addEventListener("click", (event) => {
    const current = event.currentTarget;
    if (!(current instanceof Element)) return;
    const header = identityHeader(payloadOf());
    const pressed = current.getAttribute("aria-pressed") === "true";
    rename(
      { pinned: !pressed },
      pinOperationKey(header?.id ?? ""),
      pressed ? "Unpin this conversation" : "Pin this conversation",
    );
  });
  document.getElementById("archiveToggle")?.addEventListener("click", (event) => {
    const current = event.currentTarget;
    if (!(current instanceof Element)) return;
    const header = identityHeader(payloadOf());
    const pressed = current.getAttribute("aria-pressed") === "true";
    rename(
      { archived: !pressed },
      archiveOperationKey(header?.id ?? ""),
      pressed ? "Unarchive this conversation" : "Archive this conversation",
    );
  });
  globalThis.addEventListener?.("popstate", () => {
    view.route = conversationRoute(globalThis.location);
    view.conversation = { state: "pending" };
    void load();
  });
}

/* ------------------------------------------------------------------------ boot */

async function boot(): Promise<void> {
  const listScope = document.getElementById("listScope");
  if (!listScope) return;
  mountPrefs();
  mountDock();
  listScope.textContent = LIST_SCOPE;
  requireElement("sharingCaveat").textContent = SHARING_CAVEAT;
  requireElement("titleHistoryLine").textContent = TITLE_HISTORY_UNREADABLE;
  requireElement("exposureStatement").textContent = EXPOSURE_STATEMENT;
  const location = globalThis.location || { hostname: "", search: "" };
  const params = new URLSearchParams(location.search || "");
  view.route = conversationRoute(location);
  wireControls();
  const boot_ = resolveDealroomBoot(location);
  const outage = params.get("outage");
  client =
    boot_.mode === "live"
      ? createLiveClient()
      : await (await import("../../../js/fixture-client.js")).createFixtureClient({
          ...boot_.options,
          ...(outage ? { outage } : {}),
        });
  if (!listScope.isConnected) return;
  await load();
  if (!listScope.isConnected) return;
  mountAutoRefresh({
    document,
    window: globalThis.window,
    refresh: ({ signal }) => load(signal ? { background: true, signal } : { background: true }),
  });
}

void boot();

export { view };
