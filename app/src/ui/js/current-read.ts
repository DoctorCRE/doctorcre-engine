import { type SessionFetch, sessionFetch } from "../../../js/private-session.js";

export type DeadlineClock = Pick<WindowOrWorkerGlobalScope, "setTimeout" | "clearTimeout">;

export type CurrentReadContext = {
  signal: AbortSignal;
  read<T>(promise: Promise<T>): Promise<T>;
};

export type CurrentReadOptions = {
  timeoutMs?: number | undefined;
  clock?: DeadlineClock | undefined;
};

export type CurrentReadRunOptions<T, S, F> = {
  success?: ((value: T) => S) | undefined;
  failure?: ((error: unknown) => F) | undefined;
  signal?: AbortSignal | undefined;
};

export type DeadlineOptions = {
  timeoutMs?: number | undefined;
  signal?: AbortSignal | null | undefined;
  clock?: DeadlineClock | undefined;
};

export type FetchReadOptions = {
  fetchImpl?: SessionFetch | undefined;
  timeoutMs?: number | undefined;
};

// One accepted answer per lifetime. Cancellation fences callbacks even when
// a transport ignores abort; page-specific state belongs to success/failure.
export function createCurrentRead({ timeoutMs = 30_000, clock }: CurrentReadOptions = {}) {
  let active: AbortController | null = null;
  let disposed = false;
  const stale = Symbol("obsolete read");
  const invalidate = () => {
    active?.abort();
    active = null;
  };
  return {
    invalidate,
    dispose() {
      disposed = true;
      invalidate();
    },
    async run<T, S = T, F = never>(
      operation: (context: CurrentReadContext) => Promise<T> | T,
      { success, failure, signal }: CurrentReadRunOptions<T, S, F> = {},
    ): Promise<S | T | F | undefined> {
      invalidate();
      if (disposed) return undefined;
      const controller = new AbortController();
      active = controller;
      const cancel = () => controller.abort();
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) cancel();
      try {
        const value = await readWithDeadline(
          (currentSignal) =>
            Promise.resolve(
              operation({
                signal: currentSignal,
                // Check at each awaited leg, before an obsolete operation can start
                // its next leg. No caller receives or compares sequence numbers.
                async read<R>(promise: Promise<R>): Promise<R> {
                  const resolved = await promise;
                  if (active !== controller || currentSignal.aborted) throw stale;
                  return resolved;
                },
              }),
            ),
          { signal: controller.signal, timeoutMs, clock },
        );
        if (active === controller && !controller.signal.aborted) return success ? success(value) : value;
        return undefined;
      } catch (error) {
        if (active !== controller || controller.signal.aborted || error === stale) return undefined;
        if (failure) return failure(error);
        throw error;
      } finally {
        signal?.removeEventListener("abort", cancel);
        if (active === controller) active = null;
      }
    },
  };
}

// Bound the whole read, including decoding. A late result from a transport
// that ignores abort never reaches the caller after the deadline wins.
export async function readWithDeadline<T>(
  read: (signal: AbortSignal) => Promise<T>,
  { timeoutMs = 10_000, signal, clock }: DeadlineOptions = {},
): Promise<T> {
  const controller = new AbortController();
  let clockTimer: number | undefined;
  let globalTimer: Parameters<typeof clearTimeout>[0];
  let cancel: (() => void) | undefined;
  const deadline = new Promise<never>((_, reject) => {
    cancel = () => {
      const error = Object.assign(new Error("Read timed out or cancelled"), { code: "read_timeout" });
      reject(error);
      controller.abort();
    };
    if (clock) {
      // eslint-disable-next-line no-restricted-syntax -- A single timeoutMs deadline per read aborts its controller; the timer is cleared on completion or cancellation.
      clockTimer = clock.setTimeout(cancel, timeoutMs);
    } else {
      // eslint-disable-next-line no-restricted-syntax -- A single timeoutMs deadline per read aborts its controller; the timer is cleared on completion or cancellation.
      globalTimer = globalThis.setTimeout(cancel, timeoutMs);
    }
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
  });
  try {
    return await (controller.signal.aborted ? deadline : Promise.race([read(controller.signal), deadline]));
  } finally {
    if (clock) clock.clearTimeout(clockTimer);
    else globalThis.clearTimeout(globalTimer);
    if (cancel) signal?.removeEventListener("abort", cancel);
  }
}

export function fetchRead(
  path: string,
  init: RequestInit = {},
  { fetchImpl = sessionFetch, timeoutMs = 10_000 }: FetchReadOptions = {},
): Promise<Response> {
  return readWithDeadline(
    async (signal) => {
      const response = await fetchImpl(path, { ...init, signal });
      const body = await response.arrayBuffer();
      return new Response([204, 205, 304].includes(response.status) ? null : body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    },
    { signal: init.signal, timeoutMs },
  );
}
