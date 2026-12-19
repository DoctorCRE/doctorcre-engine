import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Expected a value");
  return value;
}

type Callback = () => void;
type IntervalId = number | object;
type IntervalClock = {
  setInterval?(fn: Callback, ms: number): IntervalId;
  clearInterval?(id: IntervalId): unknown;
};
type Page = ReturnType<typeof page>;
type ClockOptions = Pick<Page, "document" | "window" | "now"> & {
  intervalMs?: number;
  keepAlive?(): boolean;
};
type PollOptions = ClockOptions & { poll(): unknown };
type PollHandle = { dispose(): void; refresh(): Promise<unknown>; poll(): Promise<unknown> };
type RefreshModule = {
  mountAutoRefresh(
    options: ClockOptions & {
      refresh(): unknown;
      onResume?(): void;
      shouldRefresh?(): boolean;
    },
  ): PollHandle;
};
function isRefreshModule(value: unknown): value is RefreshModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "mountAutoRefresh" in value &&
    typeof value.mountAutoRefresh === "function"
  );
}
const refreshModule: unknown = await import(import.meta.resolve("../src/ui/js/auto-refresh.ts"));
if (!isRefreshModule(refreshModule)) throw new Error("Missing mountAutoRefresh");
const { mountAutoRefresh } = refreshModule;

type VisibilityModule = {
  IDLE_CUTOFF_MS: number;
  MIN_POLL_MS: number;
  mountVisibilityPoll(options: PollOptions): PollHandle;
  mountLocalClock(options: ClockOptions & IntervalClock & { tick(): void; read(): unknown }): { dispose(): void };
  mountLocalTicker(options: ClockOptions & { tick(): void; maxTicks?: number }): { dispose(): void };
};
function isVisibilityModule(value: unknown): value is VisibilityModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "IDLE_CUTOFF_MS" in value &&
    typeof value.IDLE_CUTOFF_MS === "number" &&
    "MIN_POLL_MS" in value &&
    typeof value.MIN_POLL_MS === "number" &&
    "mountVisibilityPoll" in value &&
    typeof value.mountVisibilityPoll === "function" &&
    "mountLocalClock" in value &&
    typeof value.mountLocalClock === "function" &&
    "mountLocalTicker" in value &&
    typeof value.mountLocalTicker === "function"
  );
}
const visibility: unknown = await import(import.meta.resolve("../src/ui/js/visibility-poll.ts"));
if (!isVisibilityModule(visibility)) throw new Error("Missing visibility poll functions");
const { IDLE_CUTOFF_MS, MIN_POLL_MS, mountVisibilityPoll, mountLocalClock, mountLocalTicker } = visibility;

function page() {
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const pending = new Map<number, { fn: Callback; ms: number; at: number }>();
  let next = 0,
    time = 0;
  const window: EventTarget &
    IntervalClock & {
      setTimeout(fn: Callback, ms: number): number;
      clearTimeout(id: number): unknown;
    } = Object.assign(new EventTarget(), {
    setTimeout(fn: Callback, ms: number) {
      pending.set(++next, { fn, ms, at: time + ms });
      return next;
    },
    clearTimeout(id: number) {
      return pending.delete(id);
    },
  });
  return {
    document,
    window,
    now: () => time,
    advance(ms: number) {
      time += ms;
    },
    tick() {
      const at = Math.min(...[...pending.values()].map((job) => job.at));
      if (!Number.isFinite(at)) return;
      time = Math.max(time, at);
      for (const [id, job] of [...pending])
        if (job.at <= time) {
          pending.delete(id);
          job.fn();
        }
    },
    get count() {
      return pending.size;
    },
    get delays() {
      return [...pending.values()].map((job) => job.ms);
    },
    hide() {
      document.visibilityState = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
    },
    show() {
      document.visibilityState = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
    },
    input(type = "pointerdown") {
      const event = new Event(type);
      Object.defineProperty(event, "isTrusted", { value: true });
      document.dispatchEvent(event);
    },
  };
}
const settle = async () => {
  for (let i = 0; i < 30; ++i) await Promise.resolve();
};
const poller = (p: Page, options: Partial<PollOptions> = {}) => {
  const calls = { polls: 0 };
  const handle = mountVisibilityPoll({
    document: p.document,
    window: p.window,
    now: p.now,
    intervalMs: 1400,
    poll: () => {
      calls.polls++;
    },
    ...options,
  });
  return Object.assign(calls, { handle });
};

test("the idle cutoff is thirty minutes", () => {
  assert.equal(IDLE_CUTOFF_MS, 30 * 60 * 1000);
});

test("hidden stops every network poller: no timer left and no call made", async () => {
  const p = page();
  const fixed = poller(p);
  let reads = 0;
  const auto = mountAutoRefresh({
    document: p.document,
    window: p.window,
    now: p.now,
    refresh: () => {
      reads++;
    },
  });
  assert.equal(p.count, 2, "one timer per poller while visible");
  p.tick();
  await settle();
  assert.equal(fixed.polls, 1);
  assert.equal(reads, 1);
  p.hide();
  assert.equal(p.count, 0, "going hidden clears the timers themselves");
  for (let i = 0; i < 5; ++i) {
    p.advance(60_000);
    p.tick();
    await settle();
  }
  assert.equal(fixed.polls, 1);
  assert.equal(reads, 1);
  fixed.handle.dispose();
  auto.dispose();
});

test("a poll in flight when the tab hides does not re-arm the clock", async () => {
  const p = page();
  const pending: { release?: () => void } = {};
  const handle = mountVisibilityPoll({
    document: p.document,
    window: p.window,
    now: p.now,
    intervalMs: 1400,
    poll: () =>
      new Promise<void>((resolve) => {
        pending.release = resolve;
      }),
  });
  p.tick();
  await settle();
  p.hide();
  required(pending.release)();
  await settle();
  assert.equal(p.count, 0);
  handle.dispose();
});

test("an idle visibility return waits for real input before reading", async () => {
  const p = page();
  const fixed = poller(p);
  let reads = 0;
  const auto = mountAutoRefresh({
    document: p.document,
    window: p.window,
    now: p.now,
    intervalMs: 15_000,
    refresh: () => {
      reads++;
    },
  });
  p.hide();
  p.advance(8 * 3600_000);
  p.show();
  await settle();
  assert.equal(fixed.polls, 0);
  assert.equal(reads, 0);
  p.input();
  await settle();
  assert.equal(fixed.polls, 1);
  assert.equal(reads, 1);
  assert.deepEqual(p.delays, [60_000, 60_000], "then each poller is back on the one-minute cadence");
  p.tick();
  await settle();
  assert.equal(fixed.polls, 2);
  assert.equal(reads, 2);
  fixed.handle.dispose();
  auto.dispose();
});

test("idle for the cutoff pauses polling until the next input, which refreshes at once", async () => {
  const p = page();
  const fixed = poller(p);
  let reads = 0;
  const auto = mountAutoRefresh({
    document: p.document,
    window: p.window,
    now: p.now,
    refresh: () => {
      reads++;
    },
  });
  p.advance(IDLE_CUTOFF_MS - 1);
  p.tick();
  await settle();
  assert.equal(fixed.polls, 1, "still active a moment before the cutoff");
  assert.equal(reads, 1);
  p.advance(1);
  p.tick();
  await settle();
  assert.equal(fixed.polls, 1, "no poll once idle");
  assert.equal(reads, 1, "no read once idle");
  assert.equal(p.count, 0, "idle stops the timers, it does not keep ticking");
  p.advance(3600_000);
  p.tick();
  await settle();
  assert.equal(fixed.polls, 1);
  assert.equal(reads, 1);
  p.input("keydown");
  await settle();
  assert.equal(fixed.polls, 2, "the first input polls at once");
  assert.equal(reads, 2, "the first input reads at once");
  assert.equal(p.count, 2, "and re-arms each cadence");
  p.input("pointermove");
  p.input("scroll");
  await settle();
  assert.equal(fixed.polls, 2, "later input while active does not poll again");
  assert.equal(reads, 2);
  fixed.handle.dispose();
  auto.dispose();
});

test("a manual refresh after the idle cutoff reads once, as before the pause; the clock still does not", async () => {
  const p = page();
  let reads = 0;
  const auto = mountAutoRefresh({
    document: p.document,
    window: p.window,
    now: p.now,
    refresh: () => {
      reads++;
    },
  });
  p.advance(IDLE_CUTOFF_MS);
  p.tick();
  await settle();
  assert.equal(reads, 0, "the timer issues no read once idle");
  assert.equal(p.count, 0);
  await auto.poll();
  assert.equal(reads, 0, "nor does a page clock calling poll()");
  p.input();
  await auto.refresh();
  await settle();
  assert.equal(reads, 1, "the refresh button reads exactly once");
  assert.equal(p.count, 1, "and the person counts as present, so the cadence re-arms");
  auto.dispose();
});

test("the first input after idle in a visible tab only reads: the hidden-return hook never runs", async () => {
  const p = page();
  let reads = 0,
    suspends = 0;
  const auto = mountAutoRefresh({
    document: p.document,
    window: p.window,
    now: p.now,
    refresh: () => {
      reads++;
    },
    onResume: () => {
      suspends++;
    },
  });
  p.advance(IDLE_CUTOFF_MS);
  p.tick();
  await settle();
  assert.equal(reads, 0);
  p.input("pointermove");
  await settle();
  assert.equal(reads, 1, "the wake reads exactly once");
  assert.equal(suspends, 0, "and never closes the private view (leads suspendPrivateView)");
  p.hide();
  p.show();
  await settle();
  assert.equal(suspends, 1, "a visible return without active backoff still invalidates private details");
  auto.dispose();
});

test("a local clock and its network read both stop while idle", async () => {
  const p = page();
  let ticks = 0,
    reads = 0;
  const intervals: { fn: Callback; ms: number }[] = [];
  const clock = mountLocalClock({
    document: p.document,
    window: p.window,
    now: p.now,
    intervalMs: 5000,
    setInterval: (fn, ms) => {
      intervals.push({ fn, ms });
      return intervals.length;
    },
    clearInterval: () => {},
    tick: () => {
      ticks++;
    },
    read: () => {
      reads++;
    },
  });
  assert.deepEqual(
    intervals.map((job) => job.ms),
    [5000],
    "the repaint keeps the 5s cadence",
  );
  p.advance(IDLE_CUTOFF_MS);
  p.tick();
  await settle();
  assert.equal(reads, 0, "idle: the read does not run");
  assert.equal(p.count, 0, "and its timer is not re-armed");
  required(intervals[0]).fn();
  required(intervals[0]).fn();
  assert.equal(ticks, 0, "idle: the local repaint also stops");
  p.input();
  await settle();
  assert.equal(reads, 1, "the first input reads once");
  clock.dispose();
});

test("input keeps a visible tab active past the cutoff", async () => {
  const p = page();
  const fixed = poller(p);
  for (let i = 0; i < 4; ++i) {
    p.advance(20 * 60_000);
    p.input("touchstart");
    p.tick();
    await settle();
  }
  assert.equal(fixed.polls, 4);
  fixed.handle.dispose();
});

test("keepAlive (an active call) polls hidden and idle at its own rate, and stops when the call ends", async () => {
  const p = page();
  let call = true;
  const fixed = poller(p, { intervalMs: 1600, keepAlive: () => call });
  p.hide();
  assert.deepEqual(p.delays, [1600], "hiding does not clear a live call poll");
  p.advance(IDLE_CUTOFF_MS);
  p.tick();
  await settle();
  assert.equal(fixed.polls, 1, "hidden and idle, the call poll still reads");
  assert.deepEqual(p.delays, [1600]);
  call = false;
  p.tick();
  await settle();
  assert.equal(fixed.polls, 1);
  assert.equal(p.count, 0, "once the call ends the hidden poll stops");
  fixed.handle.dispose();
});

test("repeated hide and show leaves exactly one timer per poller", async () => {
  const p = page();
  const pending: { release?: () => void } = {};
  let polls = 0;
  const handle = mountVisibilityPoll({
    document: p.document,
    window: p.window,
    now: p.now,
    intervalMs: 1400,
    poll: () => {
      polls++;
      return new Promise<void>((resolve) => {
        pending.release = resolve;
      });
    },
  });
  handle.refresh();
  await settle();
  for (let i = 0; i < 5; ++i) {
    p.hide();
    p.show();
    await settle();
  }
  assert.equal(polls, 1, "returns during an open read do not stack reads");
  assert.equal(p.count, 0);
  required(pending.release)();
  await settle();
  assert.equal(polls, 2, "one coalesced return spends another attempt after the successful read");
  required(pending.release)();
  await settle();
  assert.equal(p.count, 1, "reads that settle late never arm a second timer");
  for (let i = 0; i < 3; ++i) {
    p.input();
    p.input("wheel");
  }
  await settle();
  assert.equal(p.count, 1);
  handle.dispose();
  assert.equal(p.count, 0);
  p.show();
  p.input();
  await settle();
  assert.equal(polls, 2, "a disposed poller never reads again");
});

test("every network poller in the app goes through the shared helper", async () => {
  const read = (file: string) => readFile(new URL(`../${file}`, import.meta.url), "utf8");
  for (const file of ["src/ui/js/app.ts", "src/ui/js/pipeline.ts", "src/ui/js/call-mode.ts"]) {
    const source = await read(file);
    assert.match(source, /mountVisibilityPoll\(|mountLocalClock\(/, `${file} polls through the helper`);
    assert.doesNotMatch(source, /document\.hidden \?|POLL_HIDDEN_MS/, `${file} has no hidden-tab cadence of its own`);
  }
  assert.doesNotMatch(await read("src/ui/js/app.ts"), /setInterval\(/, "app.ts keeps no raw interval");
  const pipeline = await read("src/ui/js/pipeline.ts");
  assert.doesNotMatch(
    pipeline,
    /setInterval\([^;]*(pollOnce|requestRefresh|refreshPanel)/,
    "pipeline.ts has no raw network interval",
  );
  assert.equal(
    required(pipeline.match(/mountVisibilityPoll\(\{/g)).length,
    3,
    "pipeline.ts: panel, feed and board clocks",
  );
  assert.match(
    await readFile(new URL("../src/ui/js/auto-refresh.ts", import.meta.url), "utf8"),
    /mountVisibilityPoll\(/,
    "auto-refresh shares the same hidden and idle gate",
  );
});

test("background refresh never runs faster than once a minute", () => {
  const p = page();
  assert.equal(MIN_POLL_MS, 60_000);
  const fixed = poller(p, { intervalMs: 1400 });
  assert.deepEqual(p.delays, [60_000], "a 1.4 s poll arms at the one-minute floor");
  fixed.handle.dispose();
  const auto = mountAutoRefresh({
    document: p.document,
    window: p.window,
    now: p.now,
    intervalMs: 30_000,
    refresh: () => {},
  });
  assert.deepEqual(p.delays, [60_000], "a 30 s auto-refresh arms at the one-minute floor");
  auto.dispose();
  const call = poller(p, { intervalMs: 1600, keepAlive: () => true });
  assert.deepEqual(p.delays, [1600], "a keepAlive poll keeps its own interval");
  call.handle.dispose();
});

test("automatic polling backs off and stops after a bounded number of attempts", async () => {
  const p = page();
  let calls = 0;
  const handle = mountVisibilityPoll({
    document: p.document,
    window: p.window,
    now: p.now,
    poll: () => {
      calls++;
      throw new Error("unavailable");
    },
  });
  const delays = [];
  for (let i = 0; i < 30 && p.count; i++) {
    delays.push(p.delays[0]);
    p.tick();
    await settle();
  }
  assert.ok(calls > 0 && calls < 30, "polling stops at a hard cap");
  assert.ok(required(delays[1]) > required(delays[0]), "failed reads back off");
  assert.equal(p.count, 0);
  handle.dispose();
});

test("auto refresh backs off failures and stops after bounded attempts", async () => {
  const p = page();
  let calls = 0;
  const handle = mountAutoRefresh({
    document: p.document,
    window: p.window,
    now: p.now,
    refresh: () => {
      calls++;
      throw new Error("unavailable");
    },
  });
  const delays = [];
  for (let i = 0; i < 30 && p.count; i++) {
    delays.push(p.delays[0]);
    p.tick();
    await settle();
  }
  assert.ok(calls > 0 && calls < 30, "refresh stops at a hard cap");
  assert.ok(required(delays[1]) > required(delays[0]), "failed reads back off");
  assert.equal(p.count, 0);
  handle.dispose();
});

test("automatic entry points cannot bypass the attempt budget", async () => {
  const p = page();
  let reads = 0;
  const auto = mountAutoRefresh({
    document: p.document,
    window: p.window,
    now: p.now,
    refresh: () => {
      reads++;
    },
  });
  for (let i = 0; i < 20; i++) {
    await auto.refresh();
    await settle();
  }
  await auto.poll();
  await auto.poll();
  assert.equal(reads, 20);
  await auto.refresh();
  assert.equal(reads, 20, "method calls cannot replenish the budget");
  p.input();
  await settle();
  assert.equal(reads, 21, "real input grants another budget");
  auto.dispose();
});

test("a suspended editor consumes its scheduling budget without making reads", async () => {
  const p = page();
  const auto = mountAutoRefresh({
    document: p.document,
    window: p.window,
    now: p.now,
    shouldRefresh: () => false,
    refresh: () => assert.fail("editor is active"),
  });
  for (let i = 0; i < 25; i++) {
    p.tick();
    await settle();
  }
  assert.equal(p.count, 0);
  auto.dispose();
});

test("a resolved false read backs off and an active-call exception still has a hard cap", async () => {
  const p = page();
  let live = true,
    reads = 0;
  const handle = mountVisibilityPoll({
    document: p.document,
    window: p.window,
    now: p.now,
    keepAlive: () => live,
    intervalMs: 1600,
    poll: () => {
      reads++;
      return false;
    },
  });
  p.hide();
  p.tick();
  await settle();
  assert.deepEqual(p.delays, [3200]);
  for (let i = 0; i < 25; i++) {
    p.tick();
    await settle();
  }
  assert.equal(reads, 20);
  assert.equal(p.count, 0);
  live = false;
  handle.dispose();
});

test("local clocks cap each visible period, stop hidden, and repaint on return", async () => {
  const p = page();
  let ticks = 0,
    scheduled = false;
  const interval: { fire?: Callback } = {};
  p.window.setInterval = (fn) => {
    interval.fire = fn;
    scheduled = true;
    return 1;
  };
  p.window.clearInterval = () => {
    scheduled = false;
  };
  const clock = mountLocalTicker({
    document: p.document,
    window: p.window,
    now: p.now,
    intervalMs: 1000,
    maxTicks: 2,
    tick: () => {
      ticks++;
    },
  });
  required(interval.fire)();
  required(interval.fire)();
  required(interval.fire)();
  assert.equal(ticks, 2);
  assert.equal(scheduled, false);
  p.hide();
  p.show();
  await settle();
  assert.equal(ticks, 3, "returning repaints immediately");
  required(interval.fire)();
  assert.equal(ticks, 4);
  p.hide();
  assert.equal(scheduled, false);
  clock.dispose();
  p.show();
  assert.equal(scheduled, false);
});

test("callbacks that render and absorb their own failures still back off", async () => {
  const p = page();
  const handle = mountVisibilityPoll({ document: p.document, window: p.window, now: p.now, poll: () => undefined });
  for (let attempt = 0; attempt < 5; attempt++) {
    p.tick();
    await settle();
  }
  assert.deepEqual(p.delays, [120_000]);
  handle.dispose();
});

test("local repaint resumes immediately after an idle hidden return without waking network reads", async () => {
  const p = page();
  let ticks = 0,
    reads = 0;
  const interval: { fire?: Callback } = {};
  const active = new Set<IntervalId>();
  p.window.setInterval = (fn, ms) => {
    assert.equal(ms, 60_000);
    interval.fire = fn;
    const id = {};
    active.add(id);
    return id;
  };
  p.window.clearInterval = (id) => active.delete(id);
  const network = mountAutoRefresh({
    document: p.document,
    window: p.window,
    now: p.now,
    refresh: () => {
      reads++;
    },
  });
  const local = mountLocalTicker({
    document: p.document,
    window: p.window,
    now: p.now,
    intervalMs: 60_000,
    tick: () => {
      ticks++;
      network.poll();
    },
  });
  p.hide();
  p.advance(60 * 60_000);
  required(interval.fire)();
  await settle();
  assert.equal(ticks, 0);
  assert.equal(active.size, 0);
  p.show();
  await settle();
  assert.equal(ticks, 1, "visibility return repaints local labels immediately, even after idle");
  assert.equal(active.size, 1, "one local interval resumes");
  required(interval.fire)();
  assert.equal(ticks, 2, "the next minute repaints again");
  p.hide();
  required(interval.fire)();
  assert.equal(ticks, 2);
  assert.equal(active.size, 0);
  assert.equal(reads, 0, "local repaint cannot renew network presence or bypass its idle stop");
  local.dispose();
  network.dispose();
  p.show();
  await settle();
  assert.equal(ticks, 2);
});
