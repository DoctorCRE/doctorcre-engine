import {
  type CommandEntry,
  type CommandOutcome,
  type CommandRequest,
  type CommandState,
  pendingCommand,
  performCommand,
  settleCommand,
  stableText,
} from "./command-feedback.ts";

const OUTCOME_SENTENCE: Readonly<Record<string, string>> = Object.freeze({
  superseded:
    "was recorded. The board has since seen a newer change to this cell, so it is showing the current value rather than applying this one.",
  no_answer:
    "could not be confirmed — nothing came back from the server. It may already be saved: send it again from the Unconfirmed changes bar at the top of the page, or open the deal to check, before changing this cell again.",
  server_error:
    "could not be confirmed — the server reported an error instead of confirming it. It may already be saved: send it again from the Unconfirmed changes bar at the top of the page, or open the deal to check, before changing this cell again.",
  unauthorized:
    "was not saved — this session is not signed in, or is not allowed to change it. Sign in again, re-open the deal, and make the change from what it holds now.",
  key_reuse:
    "was already sent under the same safety key for a different request, so the server refused it. Open the deal and check what it holds now.",
  unresolved:
    "has an earlier change that was never confirmed. Send that one again from the Unconfirmed changes bar at the top of the page, or open the deal to check, before making a different change here.",
  in_flight: "is still being sent. Wait for the server to answer before changing it again.",
});

const SLUG = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

export type CellBase = {
  id?: string | null | undefined;
  recorded_at?: string | null | undefined;
};

export type PhaseObserver = {
  observeBoard(
    deals: readonly { id?: string | null | undefined; phase?: string | null | undefined }[] | null | undefined,
  ): void;
  noteLocalPhase(dealId: string | null | undefined, phase: string | null | undefined): void;
  begin(request: Readonly<CommandRequest> | null | undefined, fallbackPhase?: string | null): void;
  isSuperseded(request: Readonly<CommandRequest> | null | undefined): boolean;
  settle(request: Readonly<CommandRequest> | null | undefined, status: string): void;
};

export type PerformFieldWriteOptions = {
  deal: string;
  field: string;
  value: unknown;
  base?: string | null | undefined;
  extra?: Record<string, unknown> | null | undefined;
  baseNow?: (() => string | null | undefined) | null | undefined;
  phaseObserver?: PhaseObserver | null | undefined;
  fallbackPhase?: string | null | undefined;
  getState: () => CommandState | null | undefined;
  setState: (state: CommandState) => void;
  newKey: () => string;
  patch: (request: CommandRequest) => Promise<unknown>;
};

type UndoState =
  | { status: "idle" }
  | { status: "pending" }
  | { status: "refreshed"; eventId?: string; message: string }
  | { status: "failed"; needsRefresh?: true; code?: string | undefined; eventId?: string; message: string };

type DealUndoView = {
  deal: string;
  state: UndoState;
  refresh: () => Promise<boolean>;
  render: () => void;
};

export type AutomaticPhaseUndoOptions = {
  state: {
    nextDealSaves?: boolean;
    selfActor: string | null;
    client: {
      undoAutomaticPhaseMove: (request: {
        deal: string;
        event_id: string;
        seen_change_id: number;
        idempotency_key: string;
      }) => Promise<unknown>;
      undoInvoiceClose: (request: {
        deal: string;
        invoice_id: string;
        seen_change_id: number;
        idempotency_key: string;
      }) => Promise<unknown>;
    } | null;
    boardSync: { requestRefresh: (reason: string) => Promise<{ applied: boolean }> } | null;
  };
  performCommand: (command: {
    operationKey: string;
    args: { deal: string; event_id: string; seen_change_id: number };
    getState: () => Record<string, unknown>;
    setState: (next: Record<string, unknown>) => void;
    newKey: () => string;
    call: (request: {
      deal: string;
      event_id: string;
      seen_change_id: number;
      idempotency_key: string;
    }) => Promise<unknown>;
  }) => Promise<{ status: string; code?: string; hint?: string }>;
  newKey: () => string;
  render: () => void;
  report: (message: string) => void;
  refreshedMessage: string;
  refreshDetail: () => Promise<boolean>;
  renderDetail: () => void;
};

function humanize(code: unknown): string {
  if (code === null || code === undefined) return "";
  const value = String(code);
  if (!SLUG.test(value)) return value;
  return value.replace(/_/g, " ");
}

export function sameFieldValue(a: unknown, b: unknown): boolean {
  return stableText(a) === stableText(b);
}

export function cellKey(deal: string, field: string): string {
  return `${deal}|${field}`;
}

function intentArgs(
  current: CommandEntry | null,
  {
    deal,
    field,
    value,
    base,
    extra,
  }: { deal: string; field: string; value: unknown; base: string | null; extra: Record<string, unknown> | null },
): Record<string, unknown> {
  if (current && sameFieldValue(current.request.value, value)) return { ...current.request };
  return { deal, field, value, base_event_id: base ?? null, ...(extra || {}) };
}

function settleFieldWrite(state: CommandState | null | undefined, cell: string, outcome: CommandOutcome): CommandState {
  const next = settleCommand(state, cell, outcome);
  const entry = next[cell];
  // The kernel's own sentence is the general one; a cell's row says where its
  // control is, so the retained entry carries the Deal Room's wording.
  if (!entry || entry === state?.[cell]) return next;
  return { ...next, [cell]: { ...entry, cell, message: fieldWriteMessage(outcome) } };
}

export function answerSupersededByFeed(
  request: Record<string, unknown> | null | undefined,
  baseNow: string | null | undefined,
  committedId: string | null = null,
): boolean {
  if (!request) return false;
  const now = baseNow ?? null;
  if (committedId && committedId === now) return false;
  return now !== (request.base_event_id ?? null);
}

export function createPhaseObserver(): PhaseObserver {
  let loaded = false;
  const observed = new Map<string, { phase: string | null; version: number }>();
  const started = new Map<string, { loaded: boolean; phase: string | null; version: number }>();

  function observeDeal(dealId: string, phase: string | null | undefined): void {
    const next = phase ?? null;
    const prev = observed.get(dealId);
    if (!prev) {
      observed.set(dealId, { phase: next, version: loaded ? 1 : 0 });
      return;
    }
    if (prev.phase !== next) {
      observed.set(dealId, { phase: next, version: prev.version + 1 });
    }
  }

  return {
    observeBoard(deals) {
      const present = new Set<string>();
      for (const deal of deals || []) {
        if (!deal?.id) continue;
        present.add(deal.id);
        observeDeal(deal.id, deal.phase);
      }
      if (loaded) {
        for (const [dealId, prev] of observed) {
          if (!present.has(dealId) && prev.phase !== null) {
            observed.set(dealId, { phase: null, version: prev.version + 1 });
          }
        }
      }
      loaded = true;
    },

    noteLocalPhase(dealId, phase) {
      if (dealId) observeDeal(dealId, phase);
    },

    begin(request, fallbackPhase = null) {
      if (request?.field !== "phase" || !request.idempotency_key) return;
      // Retries keep the phase observation from the original attempt.
      if (started.has(request.idempotency_key)) return;
      const deal = typeof request.deal === "string" ? request.deal : "";
      const current = observed.get(deal);
      started.set(
        request.idempotency_key,
        loaded
          ? { loaded: true, phase: current?.phase ?? null, version: current?.version ?? 0 }
          : { loaded: false, phase: fallbackPhase ?? null, version: 0 },
      );
    },

    isSuperseded(request) {
      if (!loaded || !request || request.field !== "phase") return false;
      const start = request.idempotency_key ? started.get(request.idempotency_key) : null;
      if (!start) return false;
      const deal = typeof request.deal === "string" ? request.deal : "";
      const now = observed.get(deal) ?? { phase: null, version: 0 };
      if (!start.loaded) {
        return now.phase !== request.value && (start.phase === null || now.phase !== start.phase);
      }
      if (now.version === start.version) return false;
      return !(now.version === start.version + 1 && now.phase === request.value);
    },

    settle(request, status) {
      if (status !== "unknown" && request?.idempotency_key) {
        started.delete(request.idempotency_key);
      }
    },
  };
}

function instantOf(value: unknown): number {
  if (typeof value !== "string" || !value) return Number.NaN;
  const direct = Date.parse(value);
  if (Number.isFinite(direct)) return direct;
  return Date.parse(value.replace(/(\.\d{3})\d+/, "$1"));
}

export function nextCellBase<T extends CellBase>(
  current: T | null | undefined,
  candidate: T | null | undefined,
): T | null {
  if (!candidate?.id) return current || null;
  if (!current?.id) return candidate;
  if (candidate.id === current.id) return current;
  const next = instantOf(candidate.recorded_at);
  const held = instantOf(current.recorded_at);
  if (!Number.isFinite(next) || !Number.isFinite(held)) return candidate;
  if (next !== held) return next > held ? candidate : current;
  const a = String(candidate.recorded_at ?? "");
  const b = String(current.recorded_at ?? "");
  if (a !== b && a.length === b.length) return a > b ? candidate : current;
  return candidate.id > current.id ? candidate : current;
}

export function fieldWriteMessage(outcome: CommandOutcome | null | undefined, subject = "This change"): string | null {
  if (!outcome) return null;
  if (outcome.status === "ok") {
    return outcome.superseded === true ? `${subject} ${OUTCOME_SENTENCE.superseded}` : null;
  }
  // A conflict that asks the partner to choose a value uses the board dialog.
  if (outcome.status === "conflict") {
    return outcome.code === "version_conflict" ? "This deal changed. Reload the deal before saving." : null;
  }
  if (outcome.reason === "declined") {
    return `${subject} was refused by the server: ${outcome.hint || `${humanize(outcome.code) || "no reason given"}.`}`;
  }
  const tail =
    (outcome.reason && Object.hasOwn(OUTCOME_SENTENCE, outcome.reason)
      ? OUTCOME_SENTENCE[outcome.reason]
      : undefined) || OUTCOME_SENTENCE.no_answer;
  const status = outcome.http_status ? ` (HTTP ${outcome.http_status})` : "";
  return `${subject} ${tail}${status}`;
}

export function unresolvedFieldWrites(state: CommandState | null | undefined, deal: string | null = null) {
  return Object.values(state || {})
    .filter((entry) => entry.status === "unknown" && (!deal || entry.request.deal === deal))
    .map((entry) => ({
      cell: entry.cell || entry.operationKey,
      deal: entry.request.deal,
      field: entry.request.field,
      value: entry.request.value,
      attempts: entry.attempts,
      reason: entry.reason,
      code: entry.code,
      message: entry.message,
    }))
    .sort((a, b) => a.cell.localeCompare(b.cell));
}

export async function performFieldWrite({
  deal,
  field,
  value,
  base = null,
  extra = null,
  baseNow = null,
  phaseObserver = null,
  fallbackPhase = null,
  getState,
  setState,
  newKey,
  patch,
}: PerformFieldWriteOptions) {
  const cell = cellKey(deal, field);
  const current = getState()?.[cell] || null;
  const result = await performCommand({
    operationKey: cell,
    args: intentArgs(current, { deal, field, value, base, extra }),
    getState,
    setState,
    newKey,
    // A copy, so a client that rewrites an argument on its way out cannot touch the retained request.
    call: (request) => {
      phaseObserver?.begin(request, fallbackPhase);
      return patch({ ...request });
    },
    supersededBy: (request, outcome) =>
      answerSupersededByFeed(request, baseNow ? baseNow() : (base ?? null), outcome.event_id ?? null) ||
      phaseObserver?.isSuperseded(request) === true,
  });
  if (result.started) phaseObserver?.settle(result.request, result.status);
  const outcome: CommandOutcome = {
    status: result.status,
    reason: result.reason,
    code: result.code,
    hint: result.hint,
    http_status: result.http_status,
    superseded: result.superseded,
  };
  // The retained entry carries this board's own sentence, not the general one.
  if (result.status === "unknown") setState(settleFieldWrite(getState(), cell, outcome));
  return {
    status: result.status,
    sent: result.sent,
    // eslint-disable-next-line no-restricted-syntax -- Field-write receipt only; 0 automatic attempts, and any retry requires a fresh user action.
    retry: result.retry,
    replayed: result.replayed,
    superseded: result.superseded,
    reason: result.reason,
    code: result.code,
    hint: result.hint,
    http_status: result.http_status,
    event_id: result.event_id,
    event_recorded_at: result.event_recorded_at,
    conflict: result.conflict,
    request: result.request,
    pending: pendingCommand(getState(), cell),
    message: fieldWriteMessage(outcome),
    response: result.response,
  };
}

export function prepareAutomaticPhaseUndo(options: AutomaticPhaseUndoOptions) {
  const stateByDeal = new Map<string, UndoState>();
  const idle: UndoState = { status: "idle" };
  let detail: DealUndoView | undefined;
  let session = 0;
  let loading:
    | Promise<{ undo(button: HTMLButtonElement, view?: DealUndoView): Promise<void> } | null>
    | null
    | undefined;
  const feedback = (state: UndoState | undefined, detailView = false) => {
    if (state?.status === "pending") return { busy: true };
    if (state?.status === "refreshed" || state?.status === "failed") {
      return { ...state, busy: detailView && state.status === "failed" && state.needsRefresh };
    }
    return undefined;
  };
  return {
    feedback: (deal: string) => feedback(stateByDeal.get(deal)),
    detailFeedback: (deal: string) => (detail?.deal === deal ? feedback(detail.state, true) : undefined),
    setOpenDeal(deal: string | null | undefined) {
      if (detail) detail.state = idle;
      detail = deal ? { deal, state: idle, refresh: options.refreshDetail, render: options.renderDetail } : undefined;
    },
    detailReadApplied(deal: string) {
      if (detail?.deal === deal && detail.state.status === "failed" && detail.state.needsRefresh) detail.state = idle;
    },
    clear() {
      session++;
      stateByDeal.clear();
      if (detail) detail.state = idle;
    },
    async undo(button: HTMLButtonElement, onDetail = false) {
      const clickedIn = session;
      const view = onDetail ? detail : undefined;
      if (onDetail && !view) return;
      const previous = view?.state;
      loading ||= import("../automatic-phase-undo.ts")
        .then(({ createAutomaticPhaseUndo }) => createAutomaticPhaseUndo({ ...options, stateByDeal }))
        .catch(() => {
          loading = null;
          return null;
        });
      const controller = await loading;
      if (clickedIn !== session || (view && (view !== detail || view.state !== previous))) return;
      if (controller) await controller.undo(button, view);
      else {
        const message = "Undo could not be loaded. Try again.";
        if (view) {
          view.state = { status: "failed", message };
          view.render();
        } else options.report(message);
      }
    },
  };
}
