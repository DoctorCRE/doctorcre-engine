import { mountReadOnResume } from "./read-on-resume.ts";

export const IDLE_CUTOFF_MS = 30 * 60_000;
// Periodic reads run at most once a minute; healthy lifecycle refreshes
// share their attempt cap and begin backing off after five attempts.
export const MIN_POLL_MS = 60_000;
const MAX_POLL_ATTEMPTS = 20;
const MAX_BACKOFF_MS = 15 * 60_000;
const INPUT_EVENTS = ["pointerdown", "pointermove", "keydown", "touchstart", "touchmove", "wheel"] as const;

type ListenerOptions = { capture?: boolean; passive?: boolean };
type TimeoutScheduler = Pick<WindowOrWorkerGlobalScope, "setTimeout" | "clearTimeout">;
type IntervalScheduler = Pick<WindowOrWorkerGlobalScope, "setInterval" | "clearInterval">;

export type PollDocument = {
  visibilityState: string;
  defaultView?: PollWindow | null;
  addEventListener(type: string, listener: (event: { isTrusted?: boolean }) => void, options?: ListenerOptions): void;
  removeEventListener?(
    type: string,
    listener: (event: { isTrusted?: boolean }) => void,
    options?: ListenerOptions,
  ): void;
};

export type PollWindow = TimeoutScheduler &
  IntervalScheduler & {
    addEventListener?(type: string, listener: () => void): void;
    removeEventListener?(type: string, listener: () => void): void;
  };

export type WatchPresenceOptions = {
  document: PollDocument;
  onResume: () => unknown;
  onWake: () => unknown;
  onInput?: (() => unknown) | undefined;
  idleMs?: number | undefined;
  now?: (() => number) | undefined;
};

export type VisibilityPollOptions = Partial<TimeoutScheduler> & {
  poll: () => unknown;
  intervalMs?: number | (() => number) | undefined;
  keepAlive?: (() => boolean) | undefined;
  idleMs?: number | undefined;
  now?: (() => number) | undefined;
  document?: PollDocument | undefined;
  window?: PollWindow | undefined;
  periodic?: boolean | undefined;
  lifecycle?: boolean | undefined;
  shouldPoll?: (() => boolean) | undefined;
  onResume?: (() => unknown) | undefined;
  onWake?: (() => unknown) | undefined;
};

export type VisibilityPollHandle = {
  refresh(): Promise<unknown>;
  poll(): Promise<unknown>;
  revalidate(): Promise<unknown>;
  dispose(): void;
};

export type LocalTickerOptions = Partial<IntervalScheduler> & {
  tick: () => void;
  intervalMs: number;
  document?: PollDocument | undefined;
  window?: PollWindow | undefined;
  maxTicks?: number | undefined;
  idleMs?: number | undefined;
  now?: (() => number) | undefined;
};

export type LocalClockOptions = Partial<TimeoutScheduler> &
  Partial<IntervalScheduler> & {
    tick: () => void;
    read: () => unknown;
    intervalMs: number;
    document?: PollDocument | undefined;
    window?: PollWindow | undefined;
    keepAlive?: (() => boolean) | undefined;
    idleMs?: number | undefined;
    now?: (() => number) | undefined;
    periodic?: boolean | undefined;
    lifecycle?: boolean | undefined;
    shouldPoll?: (() => boolean) | undefined;
    onResume?: (() => unknown) | undefined;
    onWake?: (() => unknown) | undefined;
    maxTicks?: number | undefined;
  };

function unrefTimer(handle: unknown): void {
  if (typeof handle === "object" && handle !== null && "unref" in handle && typeof handle.unref === "function") {
    handle.unref();
  }
}

// Scroll events are also dispatched for scrollIntoView and restored scroll.
// Pointer, touch, wheel and keyboard input establish user presence instead.
function listenForHumanInput(document: PollDocument | undefined, callback: (event: { isTrusted?: boolean }) => void) {
  const options = { capture: true, passive: true };
  const input = (event: { isTrusted?: boolean }) => {
    if (event.isTrusted === true) callback(event);
  };
  for (const type of INPUT_EVENTS) {
    // eslint-disable-next-line no-restricted-syntax -- Registers only the finite INPUT_EVENTS list; trusted input renews presence, and this callback performs 0 reads.
    document?.addEventListener(type, input, options);
  }
  return () => {
    for (const type of INPUT_EVENTS) {
      document?.removeEventListener?.(type, input, options);
    }
  };
}

export function watchPresence({
  document,
  onResume,
  onWake,
  onInput = () => {},
  idleMs = IDLE_CUTOFF_MS,
  now = () => Date.now(),
}: WatchPresenceOptions): { active(): boolean; dispose(): void } {
  let lastInput = now();
  const hidden = () => document.visibilityState === "hidden";
  const idle = () => now() - lastInput >= idleMs;
  const active = () => !hidden() && !idle();
  const stopInput = listenForHumanInput(document, () => {
    const waking = idle() && !hidden();
    lastInput = now();
    if (waking) onWake();
    else if (!hidden()) onInput();
  });
  const resume = mountReadOnResume({
    document,
    refresh: () => {
      if (active()) return onResume();
      return undefined;
    },
  });
  return {
    active,
    dispose() {
      resume.dispose();
      stopInput();
    },
  };
}

// All automatic clocks and lifecycle signals share one attempt counter and
// one next-read deadline. Only trusted input renews presence.
export function mountVisibilityPoll({
  poll,
  intervalMs = MIN_POLL_MS,
  keepAlive = () => false,
  idleMs,
  now = () => Date.now(),
  document = globalThis.document,
  window,
  periodic = true,
  lifecycle = false,
  shouldPoll = () => true,
  onResume = () => {},
  onWake = () => {},
  setTimeout,
  clearTimeout,
}: VisibilityPollOptions): VisibilityPollHandle {
  const hostWindow = window;
  let clockTimer: number | null = null;
  let globalTimer: Parameters<typeof globalThis.clearTimeout>[0] | null = null;
  const scheduleTimer = (fn: () => void, ms: number): void => {
    if (setTimeout) {
      // eslint-disable-next-line no-restricted-syntax -- 20 automatic reads shared by clocks and lifecycle events; only trusted input can renew attempts. Rejected/false results double the delay; every five attempts also doubles it; ceiling 15 minutes Hidden or 30-minute idle; no lifecycle or scroll renewal. Live recorder keepAlive is still capped at 20
      clockTimer = setTimeout(fn, ms);
      unrefTimer(clockTimer);
    } else if (hostWindow) {
      // eslint-disable-next-line no-restricted-syntax -- 20 automatic reads shared by clocks and lifecycle events; only trusted input can renew attempts. Rejected/false results double the delay; every five attempts also doubles it; ceiling 15 minutes Hidden or 30-minute idle; no lifecycle or scroll renewal. Live recorder keepAlive is still capped at 20
      clockTimer = hostWindow.setTimeout(fn, ms);
      unrefTimer(clockTimer);
    } else {
      // eslint-disable-next-line no-restricted-syntax -- 20 automatic reads shared by clocks and lifecycle events; only trusted input can renew attempts. Rejected/false results double the delay; every five attempts also doubles it; ceiling 15 minutes Hidden or 30-minute idle; no lifecycle or scroll renewal. Live recorder keepAlive is still capped at 20
      globalTimer = globalThis.setTimeout(fn, ms);
      unrefTimer(globalTimer);
    }
  };
  const stop = () => {
    if (clockTimer !== null) {
      if (clearTimeout) clearTimeout(clockTimer);
      else hostWindow?.clearTimeout(clockTimer);
      clockTimer = null;
    }
    if (globalTimer !== null) {
      globalThis.clearTimeout(globalTimer);
      globalTimer = null;
    }
  };
  let disposed = false;
  let running: Promise<unknown> | null = null;
  let attempts = 0;
  let failures = 0;
  let requested = false;
  const asked = () => (typeof intervalMs === "function" ? intervalMs() : intervalMs);
  const delay = () =>
    Math.min(
      MAX_BACKOFF_MS,
      (keepAlive() ? asked() : Math.max(MIN_POLL_MS, asked())) * 2 ** Math.max(failures, Math.floor(attempts / 5)),
    );
  let nextReadAt = now() + (periodic ? delay() : 0);
  const eligible = () => !disposed && attempts < MAX_POLL_ATTEMPTS && (presence.active() || keepAlive());
  const arm = () => {
    stop();
    if (eligible()) {
      scheduleTimer(
        () => {
          clockTimer = null;
          globalTimer = null;
          return run();
        },
        Math.max(0, nextReadAt - now()),
      );
    }
  };
  const run = (manual = false, beforeRead?: () => unknown, event = false): Promise<unknown> => {
    if (!eligible()) return Promise.resolve();
    // Resume hooks only invalidate local state; all I/O belongs to poll.
    beforeRead?.();
    if (running) {
      if (event) requested = true;
      return running;
    }
    if (!manual && !(event && failures === 0 && attempts < 5) && now() < nextReadAt) {
      arm();
      return Promise.resolve();
    }
    stop();
    attempts++;
    let result: unknown;
    try {
      result = shouldPoll() ? poll() : undefined;
    } catch {
      result = false;
    }
    running = Promise.resolve(result)
      .then(
        (value) => {
          failures = value === false ? failures + 1 : 0;
          return value;
        },
        () => {
          failures++;
          return false;
        },
      )
      .finally(() => {
        running = null;
        nextReadAt = now() + delay();
        if (requested && failures === 0 && attempts < 5) nextReadAt = now();
        const again = periodic || requested;
        requested = false;
        if (again) arm();
      });
    return running;
  };
  const restartFromInput = (callback: () => unknown) => {
    attempts = 0;
    failures = 0;
    nextReadAt = now();
    return run(false, callback, true);
  };
  const lifecycleRead = () => run(false, onResume, true);
  const presence = watchPresence({
    document,
    idleMs,
    now,
    onResume: lifecycleRead,
    onWake: () => restartFromInput(onWake),
    onInput: () => {
      if (attempts >= MAX_POLL_ATTEMPTS) void restartFromInput(() => {});
    },
  });
  const visibility = () => {
    if (document.visibilityState === "hidden" && !keepAlive()) stop();
  };
  // eslint-disable-next-line no-restricted-syntax -- Visibility callback will stop the poll timer when hidden; 0 HTTP reads in this listener.
  document.addEventListener("visibilitychange", visibility);
  if (lifecycle) {
    const targetWindow = hostWindow ?? globalThis;
    // eslint-disable-next-line no-restricted-syntax -- Lifecycle dispatches share a max of 20 poll attempts and failure backoff; hidden or 30-minute idle state stops reads, and events never replenish attempts.
    targetWindow.addEventListener?.("online", lifecycleRead);
    // eslint-disable-next-line no-restricted-syntax -- Lifecycle dispatches share a max of 20 poll attempts and failure backoff; hidden or 30-minute idle state stops reads, and events never replenish attempts.
    targetWindow.addEventListener?.("focus", lifecycleRead);
  }
  if (periodic) arm();
  return {
    refresh: () => run(true),
    poll: () => run(false, undefined, true),
    revalidate() {
      const pending = running;
      onResume();
      return pending ? pending.then(() => run(true)) : run(true);
    },
    dispose() {
      disposed = true;
      stop();
      presence.dispose();
      document.removeEventListener?.("visibilitychange", visibility);
      const targetWindow = hostWindow ?? globalThis;
      targetWindow.removeEventListener?.("online", lifecycleRead);
      targetWindow.removeEventListener?.("focus", lifecycleRead);
    },
  };
}

// A bounded local repaint clock paired with a bounded network poll. Both
// clocks stop while hidden or idle; their work keeps separate budgets.
export function mountLocalClock({ tick, read, intervalMs, window, ...pollOptions }: LocalClockOptions) {
  const timer = mountLocalTicker({ tick, intervalMs, window, ...pollOptions });
  const network = mountVisibilityPoll({ poll: read, intervalMs, window, ...pollOptions });
  return {
    dispose() {
      timer.dispose();
      network.dispose();
    },
  };
}

// Local repaint clocks have their own bounded visible period. Returning to
// view repaints immediately without renewing any network poller's presence.
export function mountLocalTicker({
  tick,
  intervalMs,
  document = globalThis.document,
  window,
  maxTicks = Math.ceil(IDLE_CUTOFF_MS / intervalMs),
  idleMs = IDLE_CUTOFF_MS,
  now = () => Date.now(),
  setInterval,
  clearInterval,
}: LocalTickerOptions): { dispose(): void } {
  const hostWindow = window ?? document?.defaultView ?? undefined;
  let clockTimer: number | null = null;
  let globalTimer: Parameters<typeof globalThis.clearInterval>[0] | null = null;
  const hasTimer = () => clockTimer !== null || globalTimer !== null;
  const stop = () => {
    if (clockTimer !== null) {
      if (clearInterval) clearInterval(clockTimer);
      else hostWindow?.clearInterval(clockTimer);
      clockTimer = null;
    }
    if (globalTimer !== null) {
      globalThis.clearInterval(globalTimer);
      globalTimer = null;
    }
  };
  let ticks = 0;
  let disposed = false;
  let lastActivity = now();
  const active = () => document.visibilityState !== "hidden" && now() - lastActivity < idleMs;
  const repaint = () => {
    if (disposed || !active() || ticks >= maxTicks) {
      stop();
      return false;
    }
    ticks++;
    try {
      tick();
    } catch {
      stop();
      return false;
    }
    if (ticks >= maxTicks) stop();
    return ticks < maxTicks;
  };
  const start = (immediate = false) => {
    if (disposed || hasTimer() || !active()) return;
    ticks = 0;
    if (immediate && !repaint()) return;
    const step = () => {
      if (hasTimer()) repaint();
    };
    if (setInterval) {
      // eslint-disable-next-line no-restricted-syntax -- ceil(30 minutes / intervalMs) local ticks per visible period, including the immediate return repaint. Local repaint only; a failed callback stops the clock without retry Hidden stops immediately; thirty minutes without local return/input or the tick cap stops repainting. Local resume never renews network presence.
      clockTimer = setInterval(step, intervalMs);
      unrefTimer(clockTimer);
    } else if (hostWindow) {
      // eslint-disable-next-line no-restricted-syntax -- ceil(30 minutes / intervalMs) local ticks per visible period, including the immediate return repaint. Local repaint only; a failed callback stops the clock without retry Hidden stops immediately; thirty minutes without local return/input or the tick cap stops repainting. Local resume never renews network presence.
      clockTimer = hostWindow.setInterval(step, intervalMs);
      unrefTimer(clockTimer);
    } else {
      // eslint-disable-next-line no-restricted-syntax -- ceil(30 minutes / intervalMs) local ticks per visible period, including the immediate return repaint. Local repaint only; a failed callback stops the clock without retry Hidden stops immediately; thirty minutes without local return/input or the tick cap stops repainting. Local resume never renews network presence.
      globalTimer = globalThis.setInterval(step, intervalMs);
      unrefTimer(globalTimer);
    }
  };
  const resume = () => {
    lastActivity = now();
    start(true);
  };
  const input = listenForHumanInput(document, resume);
  const returned = mountReadOnResume({
    document,
    refresh: () => {
      stop();
      resume();
    },
  });
  const visibility = () => {
    if (document.visibilityState === "hidden") stop();
  };
  // eslint-disable-next-line no-restricted-syntax -- Visibility callback will stop the local ticker when hidden; 0 HTTP reads in this listener.
  document.addEventListener("visibilitychange", visibility);
  start();
  return {
    dispose() {
      disposed = true;
      stop();
      input();
      returned.dispose();
      document.removeEventListener?.("visibilitychange", visibility);
    },
  };
}
