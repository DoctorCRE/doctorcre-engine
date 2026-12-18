export const SYNC_STATES = Object.freeze({
  STARTING: "starting",
  SYNCING: "syncing",
  READY: "ready",
  // eslint-disable-next-line no-restricted-syntax -- RECONNECTING is only a display-state label and never starts a connection attempt.
  RECONNECTING: "reconnecting",
  ERROR: "error",
  OFFLINE: "offline",
} as const);

export type SyncState = (typeof SYNC_STATES)[keyof typeof SYNC_STATES];

export const HEALTH = Object.freeze({
  UNREAD: "unread",
  OK: "ok",
  FAILED: "failed",
  RENDER_FAILED: "render_failed",
} as const);

export type ReadHealth = (typeof HEALTH)[keyof typeof HEALTH];

export type HoldEntry = { value: unknown; at: number };
export type HoldListItem = { deal_id: string; field: string; value: unknown; at: number };
export type Holds = {
  note(dealId: string, patch: Record<string, unknown>, at: number): void;
  release(throughAt: number): void;
  get(dealId: string): Map<string, HoldEntry> | null;
  readonly size: number;
  list(): HoldListItem[];
};

export type BoardRow = Record<string, unknown> & { id: string };
export type BoardSnapshot = Record<string, unknown> & { deals?: BoardRow[] };
export type MergedBoard = BoardSnapshot & { deals: BoardRow[]; held_fields: string[] };

export type BoardTicket = {
  id: number;
  generation: number;
  started_at: number;
  reason: string;
  quiet: boolean;
};

export type PollTicket = {
  id: number;
  generation: number;
  started_at: number;
  cursor: string | null;
};

export type BoardStatus = Readonly<{
  state: SyncState;
  online: boolean;
  generation: number;
  snapshots: number;
  cursor: string | null;
  board_health: ReadHealth;
  feed_health: ReadHealth;
  board_error: string | null;
  board_error_code: string | null;
  feed_error: string | null;
  last_error: string | null;
  last_read_at: number | null;
  last_change_read_at: number | null;
  board_read_in_flight: boolean;
  refresh_pending: boolean;
  held_fields: number;
}>;

export type BoardReadOutcome = {
  ok: boolean;
  applied: boolean;
  reason: string;
  detail?: string | null;
  board?: MergedBoard;
  error?: unknown;
  ticket: BoardTicket | null;
};

export type ChangePollOutcome = {
  ok: boolean;
  applied: boolean;
  reason: string;
  changes: unknown;
  error?: unknown;
  ticket?: PollTicket;
};

export type BoardSyncDeps = {
  readBoard: () => Promise<BoardSnapshot>;
  readChanges: (cursor: string | null) => Promise<{ cursor?: string | null } | null | undefined>;
  applyBoard: (
    board: MergedBoard,
    meta: { generation: number; ticket: BoardTicket; snapshot: number; held_fields: string[] },
  ) => void;
  onStatus?: ((status: BoardStatus) => void) | null | undefined;
  now?: (() => number) | undefined;
  usesChangeFeed?: (() => boolean) | undefined;
};

type QueuedRefresh = {
  reason: string;
  quiet: boolean;
  cancelled: string | null;
  settled: boolean;
  resolve: (outcome: BoardReadOutcome | Promise<BoardReadOutcome>) => void;
  promise: Promise<BoardReadOutcome>;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

export function batchTouchesBoard(events: unknown): boolean {
  for (const event of Array.isArray(events) ? events : []) {
    if (!isRecord(event)) continue;
    if (event.subject_type && event.subject_type !== "deal") continue;
    if (!event.subject_id) continue;
    return true;
  }
  return false;
}

/**
 * Skip the live channel's initial connect handshake (`notice` omitted) so
 * startup does not queue a second read behind the page's own boot read.
 * Real notices and later reconnect resets still refresh immediately.
 */
export function createLiveRefreshGate() {
  let connected = false;
  return {
    shouldRefresh(notice?: unknown): boolean {
      if (!notice && !connected) {
        connected = true;
        return false;
      }
      connected = true;
      return true;
    },
    markConnected(): void {
      connected = true;
    },
  };
}

export function createHolds(): Holds {
  const byDeal = new Map<string, Map<string, HoldEntry>>();
  return {
    note(dealId, patch, at) {
      if (!dealId || !patch || typeof patch !== "object") return;
      const entry = byDeal.get(dealId) || new Map<string, HoldEntry>();
      for (const [field, value] of Object.entries(patch)) entry.set(field, { value, at });
      byDeal.set(dealId, entry);
    },
    release(throughAt) {
      for (const [dealId, entry] of byDeal) {
        for (const [field, hold] of entry) if (hold.at <= throughAt) entry.delete(field);
        if (!entry.size) byDeal.delete(dealId);
      }
    },
    get(dealId) {
      return byDeal.get(dealId) || null;
    },
    get size() {
      let total = 0;
      for (const entry of byDeal.values()) total += entry.size;
      return total;
    },
    list() {
      const out: HoldListItem[] = [];
      for (const [dealId, entry] of byDeal) {
        for (const [field, hold] of entry) out.push({ deal_id: dealId, field, value: hold.value, at: hold.at });
      }
      return out;
    },
  };
}

export function mergeBoardSnapshot(
  board: BoardSnapshot | null | undefined,
  holds: Pick<Holds, "get"> | null | undefined,
  startedAt: number,
): MergedBoard {
  const source = Array.isArray(board?.deals) ? board.deals : [];
  const heldFields: string[] = [];
  const deals = source.map((deal) => {
    const copy: BoardRow = { ...deal };
    const entry = deal && holds && typeof holds.get === "function" ? holds.get(deal.id) : null;
    if (!entry) return copy;
    for (const [field, hold] of entry) {
      if (hold.at > startedAt) {
        copy[field] = hold.value;
        heldFields.push(`${deal.id}|${field}`);
      }
    }
    return copy;
  });
  return { ...board, deals, held_fields: heldFields };
}

export function resolveCurrentRow<T extends { id?: string | null }>(
  captured: T | null | undefined,
  rows: ReadonlyMap<string, T> | readonly T[] | null | undefined,
): T | null {
  if (!captured?.id || !rows) return captured || null;
  const current =
    rows instanceof Map
      ? rows.get(captured.id)
      : "get" in rows && typeof rows.get === "function"
        ? rows.get(captured.id)
        : Array.isArray(rows)
          ? rows.find((row) => row && row.id === captured.id)
          : null;
  return current || captured;
}

function describeError(error: unknown): string {
  const message = isRecord(error) && typeof error.message === "string" && error.message ? error.message : null;
  const text = message || String(error ?? "unknown error");
  return text.length > 200 ? `${text.slice(0, 199)}…` : text;
}

function isEngineUnavailableError(error: unknown): boolean {
  if (!isRecord(error) || error.status !== 503) return false;
  const body = typeof error.body === "string" ? error.body : "";
  return /"error"\s*:\s*"engine_unavailable"/.test(body);
}

const OFFLINE_REASON = "The browser reported no network connection.";

function deriveSyncState(
  online: boolean,
  boardHealth: ReadHealth,
  feedHealth: ReadHealth,
  foregroundTicket: number | null,
  usesFeed: boolean,
): SyncState {
  if (!online) return SYNC_STATES.OFFLINE;
  if (boardHealth === HEALTH.RENDER_FAILED) return SYNC_STATES.ERROR;
  if (boardHealth === HEALTH.FAILED || (usesFeed && feedHealth === HEALTH.FAILED)) return SYNC_STATES.RECONNECTING;
  if (foregroundTicket !== null) return SYNC_STATES.SYNCING;
  if (boardHealth === HEALTH.OK) return SYNC_STATES.READY;
  return SYNC_STATES.STARTING;
}

export function createBoardSync({
  readBoard,
  readChanges,
  applyBoard,
  onStatus = null,
  now = () => Date.now(),
  usesChangeFeed = () => true,
}: Partial<BoardSyncDeps> = {}) {
  if (typeof readBoard !== "function") throw new TypeError("createBoardSync needs readBoard");
  if (typeof readChanges !== "function") throw new TypeError("createBoardSync needs readChanges");
  if (typeof applyBoard !== "function") throw new TypeError("createBoardSync needs applyBoard");
  const readBoardFn = readBoard;
  const readChangesFn = readChanges;
  const applyBoardFn = applyBoard;

  const holds = createHolds();
  const counters = {
    board_reads: 0,
    board_applied: 0,
    board_superseded: 0,
    board_failed: 0,
    board_coalesced: 0,
    board_abandoned: 0,
    board_rehomed: 0,
    change_reads: 0,
    change_applied: 0,
    change_superseded: 0,
    change_failed: 0,
    change_skipped: 0,
    change_abandoned: 0,
    refresh_requests: 0,
  };

  let clock = 0;
  let generation = 1;
  let boardSeq = 0;
  let pollSeq = 0;
  let snapshots = 0;
  let cursor: string | null = null;
  let boardRun: Promise<BoardReadOutcome> | null = null;
  let queued: QueuedRefresh | null = null;
  let pollRun: Promise<ChangePollOutcome> | null = null;
  let foregroundTicket: number | null = null;
  let online = true;
  let boardHealth: ReadHealth = HEALTH.UNREAD;
  let feedHealth: ReadHealth = HEALTH.UNREAD;
  let boardError: { message: string; code?: string | null } | null = null;
  let feedError: string | null = null;
  let lastBoardReadAt: number | null = null;
  let lastChangeReadAt: number | null = null;

  function snapshotStatus(): BoardStatus {
    const usesFeed = usesChangeFeed();
    return Object.freeze({
      state: deriveSyncState(online, boardHealth, feedHealth, foregroundTicket, usesFeed),
      online,
      generation,
      snapshots,
      cursor,
      board_health: boardHealth,
      feed_health: usesFeed ? feedHealth : HEALTH.UNREAD,
      board_error: boardError?.message ?? null,
      board_error_code: boardError?.code ?? null,
      feed_error: feedError,
      last_error: boardError?.message || feedError,
      last_read_at: lastBoardReadAt,
      last_change_read_at: lastChangeReadAt,
      board_read_in_flight: Boolean(boardRun),
      refresh_pending: Boolean(queued),
      held_fields: holds.size,
    });
  }

  function publish(): BoardStatus {
    const status = snapshotStatus();
    if (onStatus) onStatus(status);
    return status;
  }

  function abandonBoardRead(): boolean {
    if (!boardRun) return false;
    boardSeq += 1;
    boardRun = null;
    foregroundTicket = null;
    counters.board_abandoned += 1;
    return true;
  }

  function abandonPoll(): boolean {
    if (!pollRun) return false;
    pollSeq += 1;
    pollRun = null;
    counters.change_abandoned += 1;
    return true;
  }

  function detachQueued(why: string): ((replacement: Promise<BoardReadOutcome> | null) => void) | null {
    if (!queued) return null;
    const entry = queued;
    queued = null;
    entry.cancelled = why || "superseded";
    if (entry.settled) return null;
    entry.settled = true;
    counters.board_rehomed += 1;
    return (replacement) =>
      entry.resolve(
        replacement ||
          Promise.resolve({
            ok: boardHealth === HEALTH.OK,
            applied: false,
            reason: "rehomed",
            detail: entry.cancelled,
            ticket: null,
          }),
      );
  }

  function cancelQueued(why: string): boolean {
    const rehome = detachQueued(why);
    if (rehome) rehome(null);
    return Boolean(rehome);
  }

  function applyBoardOutcome(ticket: BoardTicket, board: BoardSnapshot | null, error: unknown): BoardReadOutcome {
    if (foregroundTicket === ticket.id) foregroundTicket = null;
    if (ticket.generation !== generation || ticket.id !== boardSeq) {
      counters.board_superseded += 1;
      publish();
      return { ok: !error, applied: false, reason: "superseded", error, ticket };
    }
    if (error) {
      counters.board_failed += 1;
      boardHealth = HEALTH.FAILED;
      boardError = {
        message: describeError(error),
        code: isEngineUnavailableError(error) ? "engine_unavailable" : null,
      };
      publish();
      return { ok: false, applied: false, reason: "read_failed", error, ticket };
    }
    const merged = mergeBoardSnapshot(board, holds, ticket.started_at);
    try {
      applyBoardFn(merged, { generation, ticket, snapshot: snapshots + 1, held_fields: merged.held_fields });
    } catch (caught) {
      counters.board_failed += 1;
      boardHealth = HEALTH.RENDER_FAILED;
      boardError = { message: describeError(caught) };
      publish();
      return { ok: false, applied: false, reason: "apply_failed", error: caught, ticket };
    }
    snapshots += 1;
    holds.release(ticket.started_at);
    lastBoardReadAt = now();
    counters.board_applied += 1;
    boardHealth = HEALTH.OK;
    boardError = null;
    publish();
    return { ok: true, applied: true, reason: "applied", board: merged, ticket };
  }

  function startBoardRead({ reason, quiet }: { reason: string; quiet: boolean }): Promise<BoardReadOutcome> {
    boardSeq += 1;
    clock += 1;
    const ticket: BoardTicket = {
      id: boardSeq,
      generation,
      started_at: clock,
      reason: reason || "refresh",
      quiet: Boolean(quiet),
    };
    counters.board_reads += 1;
    if (!ticket.quiet) foregroundTicket = ticket.id;
    publish();
    const run = (async () => {
      try {
        return applyBoardOutcome(ticket, await readBoardFn(), null);
      } catch (caught) {
        return applyBoardOutcome(ticket, null, caught);
      }
    })();
    const tracked = run.then((outcome) => {
      if (boardRun === tracked) boardRun = null;
      return outcome;
    });
    boardRun = tracked;
    return tracked;
  }

  function refreshBoard({
    reason = "refresh",
    force = false,
    quiet = false,
  }: {
    reason?: string;
    force?: boolean;
    quiet?: boolean;
  } = {}): Promise<BoardReadOutcome> {
    counters.refresh_requests += 1;
    if (force) {
      const rehome = detachQueued(`superseded by a forced ${reason} read`);
      abandonBoardRead();
      const run = startBoardRead({ reason, quiet });
      if (rehome) rehome(run);
      return run;
    }
    if (queued) {
      counters.board_coalesced += 1;
      return queued.promise;
    }
    if (!boardRun) return startBoardRead({ reason, quiet });
    let resolveEntry: (outcome: BoardReadOutcome | Promise<BoardReadOutcome>) => void = () => {};
    const promise = new Promise<BoardReadOutcome>((resolve) => {
      resolveEntry = resolve;
    });
    const entry: QueuedRefresh = {
      reason,
      quiet,
      cancelled: null,
      settled: false,
      resolve: resolveEntry,
      promise,
    };
    const fire = () => {
      if (queued === entry) queued = null;
      if (entry.settled) return;
      entry.settled = true;
      entry.resolve(startBoardRead({ reason: entry.reason, quiet: entry.quiet }));
    };
    boardRun.then(fire, fire);
    queued = entry;
    publish();
    return entry.promise;
  }

  function requestRefresh(reason = "change-feed"): Promise<BoardReadOutcome> {
    return refreshBoard({ reason, quiet: true });
  }

  function applyPollOutcome(
    ticket: PollTicket,
    payload: { cursor?: string | null } | null | undefined,
    error: unknown,
  ): ChangePollOutcome {
    if (ticket.generation !== generation || ticket.id !== pollSeq) {
      counters.change_superseded += 1;
      return { ok: !error, applied: false, reason: "superseded", changes: null, error, ticket };
    }
    if (!usesChangeFeed()) {
      publish();
      return { ok: true, applied: false, reason: "disabled", changes: null };
    }
    if (error) {
      counters.change_failed += 1;
      feedHealth = HEALTH.FAILED;
      feedError = describeError(error);
      publish();
      return { ok: false, applied: false, reason: "read_failed", changes: null, error, ticket };
    }
    cursor = payload && payload.cursor !== undefined && payload.cursor !== null ? payload.cursor : cursor;
    lastChangeReadAt = now();
    counters.change_applied += 1;
    feedHealth = HEALTH.OK;
    feedError = null;
    publish();
    return { ok: true, applied: true, reason: "applied", changes: payload, ticket };
  }

  function pollChanges({ force = false }: { force?: boolean } = {}): Promise<ChangePollOutcome> {
    if (!usesChangeFeed()) return Promise.resolve({ ok: true, applied: false, reason: "disabled", changes: null });
    if (pollRun && !force) {
      counters.change_skipped += 1;
      return Promise.resolve({ ok: true, applied: false, reason: "busy", changes: null });
    }
    if (pollRun) abandonPoll();
    pollSeq += 1;
    clock += 1;
    const ticket: PollTicket = { id: pollSeq, generation, started_at: clock, cursor };
    counters.change_reads += 1;
    const run = (async () => {
      try {
        return applyPollOutcome(ticket, await readChangesFn(ticket.cursor), null);
      } catch (caught) {
        return applyPollOutcome(ticket, null, caught);
      }
    })();
    const tracked = run.then((outcome) => {
      if (pollRun === tracked) pollRun = null;
      return outcome;
    });
    pollRun = tracked;
    return tracked;
  }

  return {
    refreshBoard,
    requestRefresh,
    pollChanges,
    noteLocalWrite(dealId: string, patch: Record<string, unknown>): number {
      clock += 1;
      holds.note(dealId, patch, clock);
      publish();
      return holds.size;
    },
    invalidate(): number {
      generation += 1;
      cancelQueued("invalidated");
      abandonBoardRead();
      abandonPoll();
      publish();
      return generation;
    },
    setOnline(next: unknown): BoardStatus {
      const value = Boolean(next);
      if (value === online) return snapshotStatus();
      online = value;
      generation += 1;
      cancelQueued(value ? "reconnected" : "went offline");
      abandonBoardRead();
      abandonPoll();
      if (!value) {
        boardHealth = HEALTH.FAILED;
        feedHealth = HEALTH.FAILED;
        boardError = { message: OFFLINE_REASON };
        feedError = OFFLINE_REASON;
      }
      return publish();
    },
    status: snapshotStatus,
    holds: () => holds.list(),
    stats: () => ({ ...counters }),
  };
}
