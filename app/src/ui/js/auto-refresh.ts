// Read-only background updates. One refresh runs at a time; hidden and idle
// pages sleep (see visibility-poll.ts). Current-read lifetimes own
// cancellation; page callbacks preserve their local drafts.
import { createCurrentRead } from "./current-read.ts";
import { MIN_POLL_MS, mountVisibilityPoll, type PollDocument, type PollWindow } from "./visibility-poll.ts";

export { fetchRead, readWithDeadline } from "./current-read.ts";

export type AutoRefreshOptions = {
  document: PollDocument | null | undefined;
  window: PollWindow | null | undefined;
  refresh: (options: { signal: AbortSignal }) => unknown;
  onResume?: (() => unknown) | undefined;
  onWake?: (() => unknown) | undefined;
  onError?: ((error: unknown) => void) | undefined;
  intervalMs?: number | (() => number) | undefined;
  timeoutMs?: number | undefined;
  shouldRefresh?: (() => boolean) | undefined;
  idleMs?: number | undefined;
  now?: (() => number) | undefined;
  periodic?: boolean | undefined;
};

export type AutoRefreshHandle = {
  refresh(): Promise<unknown> | undefined;
  revalidate(): Promise<unknown> | undefined;
  poll(): Promise<unknown> | undefined;
  dispose(): void;
};

export function mountAutoRefresh({
  document,
  window,
  refresh,
  onResume,
  onWake,
  onError,
  intervalMs = MIN_POLL_MS,
  timeoutMs = 30_000,
  shouldRefresh = () => true,
  idleMs,
  now,
  periodic = true,
}: AutoRefreshOptions): AutoRefreshHandle {
  if (!window?.addEventListener || !document?.addEventListener) {
    return { refresh: () => undefined, revalidate: () => undefined, poll: () => undefined, dispose: () => {} };
  }
  const reads = createCurrentRead({ timeoutMs, clock: window });
  const invalidate = (callback: (() => unknown) | undefined) => {
    callback?.();
    if (callback) reads.invalidate();
  };
  const poller = mountVisibilityPoll({
    document,
    window,
    intervalMs,
    idleMs,
    now,
    periodic,
    lifecycle: true,
    shouldPoll: shouldRefresh,
    onResume: () => invalidate(onResume),
    onWake: () => invalidate(onWake),
    poll: () =>
      reads.run(({ signal }) => refresh({ signal }), {
        failure: (error) => {
          onError?.(error);
          return false;
        },
      }),
  });
  return {
    refresh: poller.refresh,
    poll: poller.poll,
    revalidate: poller.revalidate,
    dispose() {
      reads.dispose();
      poller.dispose();
    },
  };
}

function errorName(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "name" in error && typeof error.name === "string") {
    return error.name;
  }
  return undefined;
}

function reportLiveRefreshFailure(error: unknown): void {
  const name = errorName(error);
  if (name !== "AbortError") console.warn("Live refresh failed", { name });
}

type LiveRefreshWindow = {
  addEventListener(type: string, listener: (event: PageTransitionEvent) => void): void;
  removeEventListener(type: string, listener: (event: PageTransitionEvent) => void): void;
};

export type LiveRefreshOptions<Doc extends { defaultView?: LiveRefreshWindow | null }, Keys> = {
  document: Doc;
  subscribe: (document: Doc, keys: Keys, onNotice: () => void) => () => void;
  keys: Keys;
  refresh: (options: { signal: AbortSignal }) => unknown;
  shouldRefresh?: (() => boolean) | undefined;
};

export function mountLiveRefresh<Doc extends { defaultView?: LiveRefreshWindow | null }, Keys>({
  document,
  subscribe,
  keys,
  refresh,
  shouldRefresh = () => true,
}: LiveRefreshOptions<Doc, Keys>) {
  const window = document.defaultView;
  let disposed = false;
  let running: { promise: Promise<unknown>; signal: AbortSignal; controller: AbortController } | undefined;
  let pendingNotice = false;

  function read(signal?: AbortSignal, onFailure?: (error: unknown) => void): Promise<unknown> | undefined {
    if (disposed || signal?.aborted) return undefined;
    if (running && !running.signal.aborted) return running.promise;

    const controller = new AbortController();
    const current = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    pendingNotice = false;
    const promise = (async () => refresh({ signal: current }))()
      .catch(onFailure)
      .finally(() => {
        if (running?.promise !== promise) return;
        running = undefined;
        if (pendingNotice) void onNotice();
      });
    running = { promise, signal: current, controller };
    return promise;
  }

  async function onNotice(): Promise<void> {
    if (disposed || !shouldRefresh()) return;
    if (running && !running.signal.aborted) {
      pendingNotice = true;
      return;
    }
    await read(undefined, reportLiveRefreshFailure);
  }

  const unsubscribe = subscribe(document, keys, () => {
    void onNotice();
  });
  function invalidate(): void {
    running?.controller.abort();
  }
  function dispose(): void {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    invalidate();
    window?.removeEventListener("pagehide", leave);
    window?.removeEventListener("doctorcre-session-invalidated", dispose);
  }
  function leave(event: PageTransitionEvent): void {
    if (!event.persisted) dispose();
  }
  window?.addEventListener("pagehide", leave);
  window?.addEventListener("doctorcre-session-invalidated", dispose);

  return {
    refresh({ signal }: { signal?: AbortSignal | undefined } = {}) {
      // A fallback revalidation can require a read started after the caller's save.
      return running && !running.signal.aborted
        ? running.promise.catch(reportLiveRefreshFailure).then(() => read(signal))
        : read(signal);
    },
    invalidate,
    dispose,
  };
}

export function updatedLabel(value: Date | string | number | null | undefined, timeZone?: string): string {
  if (!value) return "Updating…";
  const date = new Date(value);
  return Number.isFinite(date.valueOf())
    ? `Updated ${date.toLocaleTimeString(undefined, { timeZone, hour: "numeric", minute: "2-digit", hour12: true })}`
    : "Updating…";
}
