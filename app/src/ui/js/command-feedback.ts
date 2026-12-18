import { FEEDBACK_STATES, type FeedbackState, feedbackLabel } from "../../../js/visual-system.js";
import { escapeText } from "./change-receipts.ts";

/** Codes that mean the server BROKE, not that it declined. */
const SERVER_FAULT_CODES = new Set([
  "unhandled_verb_failure",
  "internal_error",
  "carr_unavailable",
  "wire_unavailable",
]);

/** Refusals that are really "the version you read is not the version there is". */
const BASE_VERSION_CODES = new Set(["missing_base_version", "invalid_base_version"]);

/**
 * Statuses that are a DECISION about this request rather than a failure around
 * it. 401 and 403 are taken at the door, before the verb runs.
 */
const DEFINITIVE_HTTP = new Set([401, 403]);

const AUTH_CODES = new Set([
  "unauthorized",
  "not_authenticated",
  "forbidden",
  "AUTHORIZATION_REFUSED",
  "AUTHENTICATION_REQUIRED",
]);

const COMMAND_SENTENCE: Readonly<Record<string, string>> = Object.freeze({
  offline: "was not sent — this device is offline. Reconnect and review it before saving.",
  superseded:
    "was recorded. Something newer has since landed on this record, so the page is showing what it holds now rather than applying this one.",
  no_answer:
    "could not be confirmed — nothing came back from the server. It may already be saved: use Check outcome on the command dock, or open the record to check, before changing it again.",
  server_error:
    "could not be confirmed — the server reported an error instead of confirming it. It may already be saved: use Check outcome on the command dock, or open the record to check, before changing it again.",
  unauthorized:
    "was not saved — this session is not signed in, or is not allowed to make it. Sign in again, re-open the record, and make the change from what it holds now.",
  key_reuse:
    "was already sent under the same safety key for a different request, so the server refused it. Open the record and check what it holds now.",
  version_conflict:
    "was not saved — the record changed since you read it. Re-open it and decide from what it holds now.",
  needs_confirm: "needs a confirmation before it is saved. Open the record and confirm it.",
  base_version: "was not saved — the record's version was missing or stale. Re-open it and try from what it holds now.",
  unresolved:
    "has an earlier change that was never confirmed. Use Check outcome on the command dock, or open the record, before making a different change here.",
  in_flight: "is still being sent. Wait for the server to answer before changing it again.",
});

const PORTAL_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  portal_slug_taken: "That website name is already taken.",
  portal_slug_invalid: "Enter a valid website name.",
  portal_password_invalid: "Enter a valid password.",
  portal_password_differs: "That password does not match the existing website password.",
  portal_deal_already_registered: "This deal already has a client website.",
});

const SLUG = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

export type CommandRequest = Record<string, unknown> & { idempotency_key: string };

export type CommandEntry = {
  operationKey: string;
  status: "pending" | "unknown";
  request: Readonly<CommandRequest>;
  attempts: number;
  since: number;
  reason: string | null;
  code: string | null;
  hint: string | null;
  message: string | null;
  cell?: string | undefined;
};

export type CommandState = Record<string, CommandEntry>;

export type CommandOutcome = {
  status: string;
  reason?: string | null | undefined;
  code?: string | null | undefined;
  hint?: string | null | undefined;
  http_status?: number | null | undefined;
  replayed?: boolean | undefined;
  superseded?: boolean | undefined;
  event_id?: string | null | undefined;
  event_recorded_at?: string | null | undefined;
  conflict?: unknown;
};

export type BeginCommandClaim =
  | {
      state: CommandState;
      started: false;
      status: "in_flight" | "blocked";
      reason: "in_flight" | "unresolved";
      request: null;
      pending: CommandEntry;
      retry: false;
    }
  | {
      state: CommandState;
      started: true;
      status: "sending";
      reason: null;
      request: Readonly<CommandRequest>;
      pending: null;
      retry: boolean;
    };

export type PerformCommandOptions = {
  operationKey: string;
  args?: Record<string, unknown> | undefined;
  getState: () => CommandState | null | undefined;
  setState: (state: CommandState) => void;
  newKey: () => string;
  call: (request: Readonly<CommandRequest>) => Promise<unknown>;
  supersededBy?: ((request: Readonly<CommandRequest>, outcome: CommandOutcome) => boolean) | null | undefined;
};

export type PerformCommandResult = {
  operationKey: string;
  started: boolean;
  sent: boolean;
  status: string;
  reason: string | null;
  code: string | null;
  hint: string | null;
  http_status: number | null;
  replayed: boolean;
  superseded: boolean;
  retry: boolean;
  event_id: string | null;
  event_recorded_at: string | null;
  conflict: unknown;
  request: Readonly<CommandRequest> | null;
  pending: CommandEntry | null;
  message: string | null;
  response: unknown;
};

export type CommandReceiptInput = {
  operationKey?: string | undefined;
  state?: string | undefined;
  status?: string | undefined;
  retry?: boolean | undefined;
  reason?: string | null | undefined;
  message?: string | null | undefined;
  request?: { idempotency_key?: string | undefined } | null | undefined;
  summary?: string | undefined;
  undo?: boolean | undefined;
  reload?: boolean | undefined;
  canDispatch?: boolean | undefined;
};

export type CommandReceiptView = {
  operationKey: string | undefined;
  state: FeedbackState;
  label: string;
  summary: string;
  detail: string;
  undo: boolean;
  reload: boolean;
  canDispatch: boolean;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const isFeedbackState = (value: string): value is FeedbackState => FEEDBACK_STATES.some((state) => state === value);

function humanize(code: unknown): string {
  if (code === null || code === undefined) return "";
  const value = String(code);
  if (!SLUG.test(value)) return value;
  return value.replace(/_/g, " ");
}

/** Stable text for any value an argument can hold, so equality survives a re-render. */
export function stableText(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableText).join(",")}]`;
  const record = value;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableText(Reflect.get(record, key))}`).join(",")}}`;
}

export function sameCommandIntent(
  a: Record<string, unknown> | null | undefined,
  b: Record<string, unknown> | null | undefined,
): boolean {
  const strip = (args: Record<string, unknown> | null | undefined) => {
    const rest: Record<string, unknown> = { ...(args || {}) };
    delete rest.idempotency_key;
    return rest;
  };
  return stableText(strip(a)) === stableText(strip(b));
}

function deepFreeze<T>(value: T): Readonly<T> {
  if (!value || typeof value !== "object") return value;
  Object.freeze(value);
  for (const inner of Object.values(value)) if (!Object.isFrozen(inner)) deepFreeze(inner);
  return value;
}

function nextSince(state: CommandState): number {
  return Object.values(state).reduce((high, entry) => Math.max(high, entry.since || 0), 0) + 1;
}

export function beginCommand(
  state: CommandState | null | undefined,
  { operationKey, args = {}, newKey }: { operationKey: string; args?: Record<string, unknown>; newKey: () => string },
): BeginCommandClaim {
  const commands = state || {};
  const current = commands[operationKey] || null;
  if (current && current.status === "pending") {
    return {
      state: commands,
      started: false,
      status: "in_flight",
      reason: "in_flight",
      request: null,
      pending: current,
      // eslint-disable-next-line no-restricted-syntax -- An in-flight command only returns retry=false metadata and sends no additional request.
      retry: false,
    };
  }
  if (current && !sameCommandIntent(current.request, args)) {
    return {
      state: commands,
      started: false,
      status: "blocked",
      reason: "unresolved",
      request: null,
      pending: current,
      // eslint-disable-next-line no-restricted-syntax -- An unresolved intent only returns retry=false metadata and blocks dispatch.
      retry: false,
    };
  }
  const request: Readonly<CommandRequest> = current
    ? current.request
    : deepFreeze({ ...args, idempotency_key: newKey() });
  const entry: CommandEntry = {
    operationKey,
    status: "pending",
    request,
    attempts: (current?.attempts || 0) + 1,
    since: current?.since || nextSince(commands),
    reason: null,
    code: null,
    hint: null,
    message: null,
  };
  return {
    state: { ...commands, [operationKey]: entry },
    started: true,
    status: "sending",
    reason: null,
    request,
    pending: null,
    // eslint-disable-next-line no-restricted-syntax -- Retry metadata records reuse of the retained request; beginCommand starts a max of 1 dispatch per caller action.
    retry: Boolean(current),
  };
}

export function settleCommand(
  state: CommandState | null | undefined,
  operationKey: string,
  outcome: CommandOutcome | null | undefined,
): CommandState {
  const commands = state || {};
  const current = commands[operationKey];
  if (!current) return commands;
  if (outcome?.status === "unknown") {
    return {
      ...commands,
      [operationKey]: {
        ...current,
        status: "unknown",
        reason: outcome.reason || null,
        code: outcome.code || null,
        hint: outcome.hint || null,
        message: commandMessage(outcome),
      },
    };
  }
  const next = { ...commands };
  delete next[operationKey];
  return next;
}

function classifyErrorCode(code: string, hint: string | null, httpStatus: number | null): CommandOutcome {
  if (code === "version_conflict")
    return { status: "conflict", reason: "version_conflict", code, hint, http_status: httpStatus };
  if (code === "needs_confirm")
    return { status: "conflict", reason: "needs_confirm", code, hint, http_status: httpStatus };
  if (BASE_VERSION_CODES.has(code))
    return { status: "conflict", reason: "base_version", code, hint, http_status: httpStatus };
  if (code === "key_reuse") return { status: "refused", reason: "key_reuse", code, hint, http_status: httpStatus };
  if (SERVER_FAULT_CODES.has(code))
    return { status: "unknown", reason: "server_error", code, hint: null, http_status: httpStatus };
  if (code === "offline") return { status: "unknown", reason: "offline", code, hint: null, http_status: httpStatus };
  return { status: "refused", reason: "declined", code, hint, http_status: httpStatus };
}

function parseErrorFields(error: unknown) {
  const payload = isRecord(error) && isRecord(error.payload) ? error.payload : null;
  const code = payload && typeof payload.error === "string" && payload.error ? payload.error : null;
  const hint = payload && typeof payload.hint === "string" && payload.hint ? payload.hint : null;
  const rawStatus = isRecord(error) ? (error.status ?? error.http_status ?? 0) : 0;
  const httpStatus = Number(rawStatus) || null;
  const errorCode = isRecord(error) && typeof error.code === "string" ? error.code : null;
  return { code, hint, httpStatus, errorCode };
}

function isInconclusiveError(
  code: string | null,
  httpStatus: number | null,
  errorCode: string | null,
  isResend: boolean,
): boolean {
  if (httpStatus !== null && (httpStatus >= 500 || httpStatus === 408 || httpStatus === 429)) return true;
  if (!isResend) return false;
  const authorization =
    (httpStatus !== null && DEFINITIVE_HTTP.has(httpStatus)) || (code !== null && AUTH_CODES.has(code));
  return authorization || code === "offline" || errorCode === "session_changed";
}

function classifyErrorOutcome(error: unknown, isResend: boolean): CommandOutcome {
  const { code, hint, httpStatus, errorCode } = parseErrorFields(error);
  if (isInconclusiveError(code, httpStatus, errorCode, isResend)) {
    return {
      status: "unknown",
      reason: httpStatus ? "server_error" : "no_answer",
      code,
      hint: null,
      http_status: httpStatus,
    };
  }
  if (code) return classifyErrorCode(code, hint, httpStatus);
  if (httpStatus !== null && DEFINITIVE_HTTP.has(httpStatus)) {
    return {
      status: "refused",
      reason: "unauthorized",
      code: `http_${httpStatus}`,
      hint: null,
      http_status: httpStatus,
    };
  }
  if (httpStatus) return { status: "unknown", reason: "server_error", code: null, hint: null, http_status: httpStatus };
  return { status: "unknown", reason: "no_answer", code: null, hint: null, http_status: null };
}

function classifyResponseOutcome(response: unknown): CommandOutcome {
  if (!isRecord(response)) {
    return { status: "unknown", reason: "no_answer", code: null, hint: null, http_status: null };
  }
  if (response.conflict && (response.ok === false || response.status === "conflict")) {
    return { status: "conflict", reason: "version_conflict", code: null, hint: null, conflict: response.conflict };
  }
  if (response.needs_confirm === true && response.ok !== false && !response.error) {
    const hint = typeof response.hint === "string" && response.hint ? response.hint : null;
    return { status: "conflict", reason: "needs_confirm", code: null, hint };
  }
  if (response.ok !== false && (response.ok === true || response.status === "ok")) {
    return {
      status: "ok",
      reason: null,
      code: null,
      hint: null,
      replayed: response.replayed === true,
      event_id: typeof response.event_id === "string" ? response.event_id : null,
      event_recorded_at: typeof response.event_recorded_at === "string" ? response.event_recorded_at : null,
    };
  }
  return { status: "unknown", reason: "no_answer", code: null, hint: null, http_status: null };
}

export function classifyCommandOutcome({
  response = null,
  error = null,
  // eslint-disable-next-line no-restricted-syntax -- Outcome classification only reads the supplied retry flag; it schedules 0 attempts.
  retry = false,
}: {
  response?: unknown;
  error?: unknown;
  retry?: boolean | undefined;
} = {}): CommandOutcome {
  if (error) return classifyErrorOutcome(error, retry);
  return classifyResponseOutcome(response);
}

export function commandMessage(outcome: CommandOutcome | null | undefined, subject = "This change"): string | null {
  if (!outcome) return null;
  if (outcome.status === "ok") {
    return outcome.superseded === true ? `${subject} ${COMMAND_SENTENCE.superseded}` : null;
  }
  if (outcome.reason === "declined") {
    const portalMessage =
      outcome.code && Object.hasOwn(PORTAL_MESSAGES, outcome.code) ? PORTAL_MESSAGES[outcome.code] : undefined;
    if (portalMessage) return portalMessage;
    return `${subject} was refused by the server: ${outcome.hint || `${humanize(outcome.code) || "no reason given"}.`}`;
  }
  const tail =
    (outcome.reason && Object.hasOwn(COMMAND_SENTENCE, outcome.reason)
      ? COMMAND_SENTENCE[outcome.reason]
      : undefined) || COMMAND_SENTENCE.no_answer;
  const status = outcome.http_status ? ` (HTTP ${outcome.http_status})` : "";
  return `${subject} ${tail}${status}`;
}

function mapFeedbackState(status: string | undefined, isResend: boolean): FeedbackState {
  switch (status) {
    case "sending":
      return isResend ? "checking" : "pending";
    case "in_flight":
      return "pending";
    case "ok":
      return "confirmed";
    case "refused":
    case "conflict":
      return "refused";
    case "blocked":
    case "unknown":
      return "unknown";
    case "undone":
      return "undone";
    default:
      return "idle";
  }
}

export function feedbackStateFor({
  status,
  // eslint-disable-next-line no-restricted-syntax -- Feedback mapping uses retry only to select checking versus pending copy; 0 dispatches.
  retry = false,
}: {
  status?: string | undefined;
  retry?: boolean | undefined;
} = {}): FeedbackState {
  const state = mapFeedbackState(status, retry === true);
  if (!FEEDBACK_STATES.includes(state)) throw new TypeError(`${state} is not a feedback state`);
  return state;
}

export function unresolvedCommands(state: CommandState | null | undefined) {
  return Object.values(state || {})
    .filter((entry) => entry.status === "unknown")
    .sort((a, b) => (a.since || 0) - (b.since || 0))
    .map((entry) => ({
      operationKey: entry.operationKey,
      request: entry.request,
      idempotency_key: entry.request.idempotency_key,
      since: entry.since,
    }));
}

export function pendingCommand(state: CommandState | null | undefined, operationKey: string): CommandEntry | null {
  return state?.[operationKey] || null;
}

export async function performCommand({
  operationKey,
  args = {},
  getState,
  setState,
  newKey,
  call,
  supersededBy = null,
}: PerformCommandOptions): Promise<PerformCommandResult> {
  const claim = beginCommand(getState(), { operationKey, args, newKey });
  setState(claim.state);
  if (!claim.started) {
    return {
      operationKey,
      started: false,
      sent: false,
      status: claim.status,
      reason: claim.reason,
      code: null,
      hint: null,
      http_status: null,
      replayed: false,
      superseded: false,
      // eslint-disable-next-line no-restricted-syntax -- A rejected claim only returns retry=false metadata and never sends the request.
      retry: false,
      event_id: null,
      event_recorded_at: null,
      conflict: null,
      request: claim.pending?.request || null,
      pending: claim.pending,
      message: commandMessage({ status: claim.status, reason: claim.reason }),
      response: null,
    };
  }
  let response: unknown = null;
  let error: unknown = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    // eslint-disable-next-line no-restricted-syntax -- One 30-second command-outcome deadline per dispatch; the timer is cleared on completion and timeout never resends the write.
    timer = setTimeout(() => reject(new Error("Command outcome not received")), 30_000);
  });
  try {
    // The deadline bounds the wait, not the server's write. Late transport
    // completion cannot settle this operation after an outcome check begins.
    response = await Promise.race([call(claim.request), deadline]);
  } catch (caught) {
    error = caught;
  } finally {
    clearTimeout(timer);
  }
  // eslint-disable-next-line no-restricted-syntax -- Classification only interprets the received outcome and retained retry flag; it starts no attempts.
  const classified = classifyCommandOutcome({ response, error, retry: claim.retry });
  const outcome: CommandOutcome =
    classified.status === "ok" && typeof supersededBy === "function"
      ? { ...classified, superseded: supersededBy(claim.request, classified) === true }
      : classified;
  setState(settleCommand(getState(), operationKey, outcome));
  return {
    operationKey,
    started: true,
    sent: outcome.reason !== "offline",
    status: outcome.status,
    reason: outcome.reason || null,
    code: outcome.code || null,
    hint: outcome.hint || null,
    http_status: outcome.http_status || null,
    replayed: outcome.replayed === true,
    superseded: outcome.superseded === true,
    // eslint-disable-next-line no-restricted-syntax -- The receipt only copies the retained-request retry flag; it never dispatches a command.
    retry: claim.retry === true,
    event_id: outcome.event_id ?? null,
    event_recorded_at: outcome.event_recorded_at ?? null,
    conflict: outcome.conflict || null,
    request: claim.request,
    pending: pendingCommand(getState(), operationKey),
    message: commandMessage(outcome),
    response,
  };
}

export function commandReceiptView(entry: CommandReceiptInput = {}): CommandReceiptView {
  const state: FeedbackState =
    entry.state && isFeedbackState(entry.state)
      ? entry.state
      : // eslint-disable-next-line no-restricted-syntax -- Dock view maps the receipt retry flag to display state once per render; 0 dispatches.
        feedbackStateFor({ status: entry.status, retry: entry.retry });
  const detail =
    entry.reason ||
    entry.message ||
    (entry.request?.idempotency_key
      ? `safety key ${entry.request.idempotency_key}`
      : `operation ${entry.operationKey}`);
  return {
    operationKey: entry.operationKey,
    state,
    label: feedbackLabel({ state }),
    summary: entry.summary || "",
    detail,
    undo: entry.undo === true,
    reload: entry.reload === true,
    canDispatch: entry.canDispatch !== false,
  };
}

function receiptAction(view: CommandReceiptView): { event: string; text: string; variant: string } | null {
  if (view.reload) return { event: "reload", text: "Reload deal", variant: "btn-quiet" };
  if (view.state === "refused" && view.canDispatch !== false)
    return { event: "dispatch", text: "Try again", variant: "btn-quiet" };
  if (view.state === "unknown") return { event: "reconcile", text: "Check outcome", variant: "btn-secondary" };
  if (view.state === "confirmed" && view.undo === true) return { event: "undo", text: "Undo", variant: "btn-quiet" };
  return null;
}

function commandReceiptHtml(view: CommandReceiptView): string {
  const action = receiptAction(view);
  const button = action
    ? `<button type="button" class="btn ${action.variant}" data-op="${escapeText(view.operationKey)}" data-event="${action.event}">${action.text}</button>`
    : "";
  return (
    `<div class="receipt" role="status" data-state="${escapeText(view.state)}" data-op="${escapeText(view.operationKey)}">` +
    `<span class="receipt-badge">${escapeText(view.label)}</span>` +
    `<div><b>${escapeText(view.summary)}</b><small>${escapeText(view.detail)}</small></div>` +
    `<div>${button}</div>` +
    "</div>"
  );
}

export function commandDockHtml(
  views: readonly CommandReceiptView[] = [],
  { limit = 4 }: { limit?: number } = {},
): string {
  return views.slice(-limit).map(commandReceiptHtml).join("");
}
