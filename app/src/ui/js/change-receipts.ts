import { todayMove } from "./today-moves.ts";

/**
 * Recent change receipts for the Deal Room board.
 *
 * Session memory only: nothing is written to browser storage. Undo eligibility
 * here is a hint drawn from the events this session has seen; `revert-deal-field`
 * on the server is the gate.
 */

export const REVERTIBLE_FIELDS: readonly string[] = Object.freeze([
  "phase",
  "owner",
  "attention",
  "next_date",
  "operating_state",
]);

/** How many receipts the session keeps. Oldest fall off first. */
const RECEIPT_LIMIT = 25;

/** Longest value string rendered inline; the deal record holds the full text. */
const VALUE_MAX = 140;

const FIELD_LABEL: Readonly<Record<string, string>> = Object.freeze({
  phase: "Phase",
  owner: "Owner",
  kind: "Deal kind",
  reason: "Deal reason",
  attention: "Attention flag",
  next_date: "Next date",
  next_step: "Next step",
  operating_state: "Active work",
  note: "Note",
  market_agent: "Market agent",
});

const PARKING_REASON_LABEL: Readonly<Record<string, string>> = Object.freeze({
  prospect_never_active: "Prospect never became active work",
  client_paused: "Client paused activity",
  other: "Not active right now",
});

// Fallback wording, used ONLY when a decline arrives without a hint of its own
// (key_reuse travels bare). Anything the server says about this request is
// shown instead of these, verbatim — see declineOutcome.
const REFUSAL_MESSAGE: Readonly<Record<string, string>> = Object.freeze({
  newer_change_exists:
    "A newer change to this field came first, so the server refused this undo. Open the deal and review the current value.",
  event_not_revertible: "The server does not undo this kind of change.",
  // A safety stop, not a decline of the value: the same key already carried a
  // different request. Terminal on purpose — re-sending is what it prevents.
  key_reuse:
    "This undo was already sent under the same safety key for a different request. Open the deal and check its current value.",
});

// Codes that mean the SERVER broke, not that it declined. Treating them as a
// refusal would hide a potentially committed write and close the row to retry.
const SERVER_FAULT_CODES = new Set(["unhandled_verb_failure", "internal_error"]);

const UNKNOWN_MESSAGE = Object.freeze({
  offline: "Undo was not sent — this device is offline. Reconnect and review the change before trying again.",
  fault:
    "Undo could not be confirmed — the server hit an error before it answered. Open the deal to check before trying again.",
  silent: "Undo could not be confirmed — no answer from the server. Open the deal to check before trying again.",
});

const MONTHS = Object.freeze(["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]);
const SLUG = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const TIMESTAMP = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)(?:\.(\d+))?\s*([Zz]|[+-]\d{2}(?::?\d{2})?)?$/;

const ESCAPE_MAP: Readonly<Record<string, string>> = Object.freeze({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
});

const NO_UNDO_BADGE: Readonly<Record<string, string>> = Object.freeze({
  undone: "Undone",
  pending: "Undoing…",
  refused: "Refused",
  superseded: "Superseded",
  unconfirmed: "Not confirmed",
});

const RECEIPT_ACTORS: Readonly<Record<string, string>> = Object.freeze({
  joe: "Joe",
  dell: "Dell",
  doc: "Doc",
});

export type ChangeReceipt = {
  event_id: string;
  deal_id: string;
  deal_name: string;
  actor: string | null;
  actor_label: string;
  recorded_at: string | null;
  verb: string | null;
  field: string | null;
  kind: "note" | "field" | "activity";
  action: string;
  before: string | null;
  after: string | null;
  move_value: unknown;
  move_name: unknown;
  revertible_field: boolean;
};

export type FeedProgress = {
  page_size: number;
  caught_up: boolean;
  pages: number;
};

export type UndoEntry = {
  status: string;
  idempotency_key: string;
  message: string | null;
  code: string | null;
};

export type UndoState = Record<string, UndoEntry>;

export type UndoOutcome = {
  status: "succeeded" | "refused" | "unknown";
  code: string | null;
  message: string | null;
};

export type UndoStatus =
  | "undone"
  | "pending"
  | "refused"
  | "unsupported"
  | "partner"
  | "superseded"
  | "unconfirmed"
  | "available";

export type ReceiptView = {
  event_id: string;
  deal_id: string;
  deal_name: string;
  actor: string | null;
  actor_label: string;
  recorded_at: string | null;
  time_label: string;
  kind: "note" | "field" | "activity";
  field: string | null;
  action: string;
  before: string | null;
  after: string | null;
  move_value: unknown;
  move_name: unknown;
  own: boolean;
  superseded: boolean;
  undo_status: UndoStatus;
  can_undo: boolean;
  badge: string | null;
  message: string | null;
  message_tone: "refused" | "unknown" | null;
};

export type NormalizeOptions = {
  dealName?: ((dealId: string) => string | null | undefined) | undefined;
  actorLabel?: ((slug: string) => string | null | undefined) | undefined;
};

export type PerformUndoOptions = {
  eventId: string;
  getState: () => UndoState | null | undefined;
  setState: (state: UndoState) => void;
  newKey: () => string;
  revert: (request: { event_id: string; idempotency_key: string }) => Promise<unknown>;
};

export type ReceiptViewsOptions = {
  undo?: UndoState | null | undefined;
  selfActor?: string | null | undefined;
  now?: number | undefined;
};

type ElementFactory<NodeResult> = (
  tag: string,
  attrs: Record<string, string>,
  ...children: (NodeResult | string)[]
) => NodeResult;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const ownString = (table: Readonly<Record<string, string>>, key: unknown): string | undefined =>
  typeof key === "string" && Object.hasOwn(table, key) ? table[key] : undefined;

/** Escape for HTML text and attribute contexts. app.js uses this as its `esc`. */
export function escapeText(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ESCAPE_MAP[char] ?? char);
}

/** Why a deal is parked. Single home; app.js imports this. */
export function parkingReasonLabel(reason: unknown): string {
  return ownString(PARKING_REASON_LABEL, reason) || "Parked";
}

function humanizeSlug(text: unknown): string {
  const value = String(text);
  if (!SLUG.test(value)) return value;
  const spaced = value.replace(/_/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function truncate(text: unknown): string {
  const value = String(text);
  return value.length > VALUE_MAX ? `${value.slice(0, VALUE_MAX - 1)}…` : value;
}

export function fieldLabel(field: string | null | undefined): string | null {
  if (!field) return null;
  return ownString(FIELD_LABEL, field) || humanizeSlug(field);
}

function verbLabel(verb: unknown): string {
  if (!verb) return "Change recorded";
  const spaced = String(verb).replace(/-/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** What one recorded event did, in words. Receipts and Updates share it. */
export function changeAction(event: unknown): string {
  const field = isRecord(event) && typeof event.field === "string" && event.field ? event.field : null;
  if (field === "note") return "Note added";
  if (field) return fieldLabel(field) ?? verbLabel(undefined);
  return verbLabel(isRecord(event) ? event.verb : undefined);
}

/**
 * One side of a change, as a person can read it. Never a score, never a guess:
 * an absent value reads "(empty)" and an unknown shape falls back to its JSON.
 */
export function readableValue(
  field: string | null | undefined,
  value: unknown,
  options: { actorLabel?: ((slug: string) => string | null | undefined) | undefined } = {},
): string {
  const actorLabel = options.actorLabel || ((slug: string) => slug);
  if (value === null || value === undefined || value === "") return "(empty)";
  if (field === "operating_state" && isRecord(value)) {
    return value.state === "parked" ? `Parked — ${parkingReasonLabel(value.reason)}` : "Active work";
  }
  if (typeof value === "boolean") {
    if (field === "attention") return value ? "Flagged" : "Not flagged";
    return value ? "Yes" : "No";
  }
  if (typeof value === "number") return String(value);
  if (field === "owner" && typeof value === "string") return actorLabel(value) || value;
  if (typeof value === "string") return truncate(humanizeSlug(value));
  return truncate(JSON.stringify(value));
}

function optionalText(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function receiptValues(
  kind: "note" | "field" | "activity",
  field: string | null,
  event: Record<string, unknown>,
  actorLabel: (slug: string) => string | null | undefined,
): { before: string | null; after: string | null } {
  if (kind !== "field" || !("old_value" in event || "new_value" in event)) return { before: null, after: null };
  return {
    before: readableValue(field, event.old_value, { actorLabel }),
    after: readableValue(field, event.new_value, { actorLabel }),
  };
}

function normalizeChangeEvent(event: unknown, options: NormalizeOptions = {}): ChangeReceipt | null {
  if (!isRecord(event)) return null;
  const eventId = optionalText(event.id);
  const dealId = optionalText(event.subject_id);
  if (!eventId || !dealId) return null;
  if (event.subject_type && event.subject_type !== "deal") return null;
  const dealName = options.dealName ? options.dealName(dealId) : null;
  // The board is the scope. A record this session cannot name is left out
  // rather than narrated as "unknown deal".
  if (!dealName) return null;

  const actorLabel = options.actorLabel || ((slug: string) => slug);
  const field = optionalText(event.field);
  const kind: "note" | "field" | "activity" = field === "note" ? "note" : field ? "field" : "activity";
  const actor = optionalText(event.actor);
  const { before, after } = receiptValues(kind, field, event, actorLabel);
  return {
    event_id: eventId,
    deal_id: dealId,
    deal_name: String(dealName),
    actor,
    actor_label: actor ? actorLabel(actor) || actor : "Unattributed",
    recorded_at: typeof event.recorded_at === "string" ? event.recorded_at : null,
    verb: typeof event.verb === "string" ? event.verb : null,
    field,
    kind,
    // A note receipt says a note was added and links to the record. The note
    // text itself is not copied here; it belongs in the deal's thread.
    action: changeAction(event),
    before,
    after,
    move_value: event.new_value,
    move_name: event.move_name,
    revertible_field: Boolean(field) && REVERTIBLE_FIELDS.includes(field ?? ""),
  };
}

function receiptInstant(recordedAt: unknown): { ms: number; sub: number } | null {
  const text = String(recordedAt ?? "").trim();
  if (!text) return null;
  const parsed = TIMESTAMP.exec(text);
  if (!parsed) {
    const loose = Date.parse(text);
    return Number.isFinite(loose) ? { ms: loose, sub: 0 } : null;
  }
  const [, date = "", clock = "", fraction = "", zone = ""] = parsed;
  const time = clock.length === 5 ? `${clock}:00` : clock;
  // Right-pad to nanoseconds so ".5", ".123456" and ".123456789" are one scale;
  // anything finer than a nanosecond is beyond what the record layer stores.
  const nanos = Number(`${fraction}000000000`.slice(0, 9));
  let offset = "";
  if (zone) {
    if (zone.length === 1) offset = "Z";
    else {
      const digits = zone.slice(1).replace(":", "");
      offset = `${zone[0] ?? ""}${digits.slice(0, 2)}:${digits.slice(2) || "00"}`;
    }
  }
  const ms = Date.parse(`${date}T${time}.${String(Math.floor(nanos / 1e6)).padStart(3, "0")}${offset}`);
  return Number.isFinite(ms) ? { ms, sub: nanos % 1e6 } : null;
}

export function compareInstants(a: unknown, b: unknown): number {
  const at = receiptInstant(a);
  const bt = receiptInstant(b);
  if (at && bt) {
    if (at.ms !== bt.ms) return bt.ms - at.ms;
    if (at.sub !== bt.sub) return bt.sub - at.sub;
  } else if (at || bt) {
    return at ? -1 : 1;
  }
  return 0;
}

/**
 * Newest first on the instant alone, including sub-millisecond precision.
 * Rows with equal instants keep the order the record layer returned them in.
 */
export function newestFirst<T>(rows: Iterable<T>, instantOf: (row: T) => unknown): T[] {
  return [...rows].sort((a, b) => compareInstants(instantOf(a), instantOf(b)));
}

function compareReceipts(
  a: { recorded_at?: unknown; event_id?: unknown } | null | undefined,
  b: { recorded_at?: unknown; event_id?: unknown } | null | undefined,
): number {
  const order = compareInstants(a?.recorded_at, b?.recorded_at);
  if (order) return order;
  const ai = String(a?.event_id || "");
  const bi = String(b?.event_id || "");
  return ai < bi ? 1 : ai > bi ? -1 : 0;
}

export function ingestChangeEvents(
  receipts: readonly ChangeReceipt[] | null | undefined,
  events: readonly unknown[] | null | undefined,
  options: NormalizeOptions = {},
): ChangeReceipt[] {
  const byId = new Map<string, ChangeReceipt>();
  for (const existing of Array.isArray(receipts) ? receipts : []) {
    if (existing && typeof existing.event_id === "string") byId.set(existing.event_id, existing);
  }
  for (const event of Array.isArray(events) ? events : []) {
    const receipt = normalizeChangeEvent(event, options);
    if (!receipt || byId.has(receipt.event_id)) continue;
    byId.set(receipt.event_id, receipt);
  }
  return [...byId.values()].sort(compareReceipts).slice(0, RECEIPT_LIMIT);
}

export function createFeedProgress(): FeedProgress {
  return { page_size: 0, caught_up: false, pages: 0 };
}

export function observeChangeBatch(
  progress: Partial<FeedProgress> | null | undefined,
  batch: readonly unknown[] | null | undefined,
): FeedProgress {
  const current = progress || createFeedProgress();
  const size = Array.isArray(batch) ? batch.length : 0;
  const pageSize = Math.max(current.page_size || 0, size);
  return {
    page_size: pageSize,
    caught_up: Boolean(current.caught_up) || size === 0 || size < pageSize,
    pages: (current.pages || 0) + 1,
  };
}

export function receiptsAnnouncement(
  previousIds: readonly string[] | null | undefined,
  views: readonly ReceiptView[] | null | undefined,
): string {
  if (!Array.isArray(previousIds)) return "";
  const known = new Set(previousIds);
  const fresh = (Array.isArray(views) ? views : []).filter((view) => !known.has(view.event_id));
  if (!fresh.length) return "";
  const first = fresh[0];
  if (fresh.length === 1 && first) return `1 new change · ${first.deal_name} · ${todayMove(first).action}`;
  return `${fresh.length} new changes`;
}

/** Clock time for today's changes, dated for anything older. Never "3 minutes ago", which goes stale in a list that is only re-rendered when it changes. */
function receiptTimeLabel(recordedAt: unknown, now = Date.now()): string {
  const instant = receiptInstant(recordedAt);
  if (!instant) return "time not recorded";
  const at = new Date(instant.ms);
  const clock = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  if (new Date(now).toDateString() === at.toDateString()) return clock;
  return `${MONTHS[at.getMonth()] ?? ""} ${at.getDate()} · ${clock}`;
}

type UndoClaim =
  | { state: UndoState; started: false; request: null; reason: string }
  | { state: UndoState; started: true; request: { event_id: string; idempotency_key: string }; reason: null };

function beginUndo(state: UndoState | null | undefined, eventId: string, newKey: () => string): UndoClaim {
  const undo = state || {};
  const current = undo[eventId] || null;
  if (current && ["pending", "succeeded", "refused"].includes(current.status)) {
    return { state: undo, started: false, request: null, reason: current.status };
  }
  const idempotencyKey = current?.idempotency_key || newKey();
  return {
    state: { ...undo, [eventId]: { status: "pending", idempotency_key: idempotencyKey, message: null, code: null } },
    started: true,
    request: { event_id: eventId, idempotency_key: idempotencyKey },
    reason: null,
  };
}

function settleUndo(
  state: UndoState | null | undefined,
  eventId: string,
  outcome: UndoOutcome | null | undefined,
): UndoState {
  const undo = state || {};
  const current = undo[eventId];
  if (!current) return undo;
  return {
    ...undo,
    [eventId]: {
      ...current,
      status: outcome?.status || "unknown",
      message: outcome?.message || null,
      code: outcome?.code || null,
    },
  };
}

function declineOutcome(code: string | null, hint: string | null | undefined): UndoOutcome {
  if (code && SERVER_FAULT_CODES.has(code)) {
    // Deliberately NOT the server's hint: that text is written for whoever
    // maintains the verb, and it is not a statement about this deal.
    return { status: "unknown", code, message: UNKNOWN_MESSAGE.fault };
  }
  return {
    status: "refused",
    code: code || null,
    // The server's own hint FIRST, verbatim; table below is fallback for bare codes.
    message:
      hint ||
      (code
        ? ownString(REFUSAL_MESSAGE, code) || `The server refused this undo: ${humanizeSlug(code)}.`
        : "The server refused this undo."),
  };
}

function classifyUndoError(error: unknown): UndoOutcome {
  const payload = isRecord(error) && isRecord(error.payload) ? error.payload : null;
  const code = optionalText(payload?.error);
  const hint = typeof payload?.hint === "string" ? payload.hint : undefined;
  if (code === "offline") return { status: "unknown", code, message: UNKNOWN_MESSAGE.offline };
  if (code) return declineOutcome(code, hint);
  return { status: "unknown", code: null, message: UNKNOWN_MESSAGE.silent };
}

function classifyUndoOutcome({
  response = null,
  error = null,
}: {
  response?: unknown;
  error?: unknown;
} = {}): UndoOutcome {
  if (error) return classifyUndoError(error);
  if (isRecord(response) && response.ok === true) {
    return { status: "succeeded", code: null, message: null };
  }
  if (isRecord(response) && response.ok === false) {
    const code = optionalText(response.error);
    const hint = typeof response.hint === "string" ? response.hint : undefined;
    return declineOutcome(code, hint);
  }
  return { status: "unknown", code: null, message: UNKNOWN_MESSAGE.silent };
}

export async function performUndo({ eventId, getState, setState, newKey, revert }: PerformUndoOptions) {
  const claim = beginUndo(getState(), eventId, newKey);
  setState(claim.state);
  if (!claim.started) return { started: false as const, outcome: null, reason: claim.reason };
  let response: unknown = null;
  let error: unknown = null;
  try {
    response = await revert({ event_id: claim.request.event_id, idempotency_key: claim.request.idempotency_key });
  } catch (caught) {
    error = caught;
  }
  const outcome = classifyUndoOutcome({ response, error });
  setState(settleUndo(getState(), eventId, outcome));
  return { started: true as const, outcome, reason: null, idempotency_key: claim.request.idempotency_key };
}

function deriveUndoStatus(status: string, revertible: boolean, own: boolean, superseded: boolean): UndoStatus {
  if (status === "succeeded") return "undone";
  if (status === "pending") return "pending";
  if (status === "refused") return "refused";
  if (!revertible) return "unsupported";
  if (!own) return "partner";
  if (superseded) return "superseded";
  if (status === "unknown") return "unconfirmed";
  return "available";
}

function messageTone(status: string): "refused" | "unknown" | null {
  if (status === "refused") return "refused";
  if (status === "unknown") return "unknown";
  return null;
}

function receiptUndoMeta(
  receipt: ChangeReceipt,
  entry: UndoEntry | null,
  latestEventId: string | undefined,
  selfActor: string | null,
) {
  const status = entry?.status || "idle";
  const own = Boolean(selfActor) && receipt.actor === selfActor;
  const superseded = receipt.revertible_field && latestEventId !== receipt.event_id;
  const undoStatus = deriveUndoStatus(status, receipt.revertible_field, own, superseded);
  return {
    own,
    superseded,
    undo_status: undoStatus,
    // Only "available" and "unconfirmed" offer the control. "unconfirmed"
    // keeps the same idempotency key, so a deliberate second attempt cannot
    // become a second write.
    can_undo: undoStatus === "available" || undoStatus === "unconfirmed",
    badge: ownString(NO_UNDO_BADGE, undoStatus) || null,
    message: entry?.message || null,
    message_tone: messageTone(status),
  };
}

function buildReceiptView(
  receipt: ChangeReceipt,
  undo: UndoState,
  latestForField: ReadonlyMap<string, string>,
  selfActor: string | null,
  now: number,
): ReceiptView {
  const meta = receiptUndoMeta(
    receipt,
    undo[receipt.event_id] || null,
    latestForField.get(`${receipt.deal_id}|${receipt.field}`),
    selfActor,
  );
  return {
    event_id: receipt.event_id,
    deal_id: receipt.deal_id,
    deal_name: receipt.deal_name,
    actor: receipt.actor,
    actor_label: receipt.actor_label,
    recorded_at: receipt.recorded_at,
    time_label: receiptTimeLabel(receipt.recorded_at, now),
    kind: receipt.kind,
    field: receipt.field,
    action: receipt.action,
    before: receipt.before,
    after: receipt.after,
    move_value: receipt.move_value,
    move_name: receipt.move_name,
    ...meta,
  };
}

export function receiptViews(
  receipts: readonly ChangeReceipt[] | null | undefined,
  options: ReceiptViewsOptions = {},
): ReceiptView[] {
  const list = (Array.isArray(receipts) ? [...receipts] : []).sort(compareReceipts);
  const undo = options.undo || {};
  const selfActor = options.selfActor || null;
  const now = options.now ?? Date.now();

  const latestForField = new Map<string, string>();
  for (const receipt of list) {
    if (!receipt.revertible_field) continue;
    const key = `${receipt.deal_id}|${receipt.field}`;
    if (!latestForField.has(key)) latestForField.set(key, receipt.event_id);
  }

  return list.map((receipt) => buildReceiptView(receipt, undo, latestForField, selfActor, now));
}

export function receiptsSignature(views: readonly ReceiptView[] | null | undefined): string {
  return (Array.isArray(views) ? views : [])
    .map((view) => `${view.event_id}:${view.undo_status}:${view.superseded ? 1 : 0}:${view.message ? 1 : 0}`)
    .join("|");
}

function receiptRowNode<NodeResult>(el: ElementFactory<NodeResult>, view: ReceiptView): NodeResult {
  const badge = view.badge ? el("span", { class: `receipt-badge ${view.undo_status}` }, view.badge) : "";
  const undoControl = view.can_undo
    ? el(
        "button",
        { type: "button", class: "receipt-undo", "data-undo": view.event_id },
        view.undo_status === "unconfirmed" ? "Try undo again" : "Undo",
      )
    : view.undo_status === "pending"
      ? el("button", { type: "button", class: "receipt-undo", disabled: "" }, "Undoing…")
      : "";
  const message = view.message ? el("p", { class: `receipt-message ${view.message_tone || ""}` }, view.message) : "";
  // Restore focus to the row when the Undo button is replaced or removed.
  return el(
    "li",
    { class: `receipt${view.superseded ? " superseded" : ""}`, "data-receipt": view.event_id, tabindex: "-1" },
    el(
      "p",
      { class: "receipt-line" },
      el("button", { type: "button", class: "receipt-deal", "data-open-deal": view.deal_id }, view.deal_name),
      el("span", { class: "receipt-action" }, todayMove(view).action),
    ),
    el(
      "p",
      { class: "receipt-meta" },
      el("span", { class: "receipt-actor" }, ownString(RECEIPT_ACTORS, view.actor) || "Team member"),
      el("span", { "aria-hidden": "true" }, "·"),
      el("time", { class: "receipt-time", datetime: view.recorded_at || "" }, view.time_label),
      badge,
    ),
    "\n    ",
    undoControl ? el("div", { class: "receipt-actions" }, undoControl) : "",
    message,
    "\n  ",
  );
}

export function receiptListNodes<NodeResult>(
  el: ElementFactory<NodeResult>,
  views: readonly ReceiptView[] | null | undefined,
): NodeResult[] {
  return (Array.isArray(views) ? views : []).map((view) => receiptRowNode(el, view));
}
