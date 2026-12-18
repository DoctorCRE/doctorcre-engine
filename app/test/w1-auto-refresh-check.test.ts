import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Expected a value");
  return value;
}

type ReadOptions = { signal: AbortSignal };
type Read = () => Promise<unknown>;
type Clock = ReturnType<typeof clock>;
type ClockOptions = {
  document: Clock["document"];
  window: EventTarget & {
    setTimeout: Clock["window"]["setTimeout"] | typeof setTimeout;
    clearTimeout: Clock["window"]["clearTimeout"] | typeof clearTimeout;
  };
  now?(): number;
  intervalMs?: number;
  timeoutMs?: number;
};
type AutoRefresh = {
  mountAutoRefresh(
    options: ClockOptions & {
      refresh(options: ReadOptions): unknown;
      onResume?(): void;
      shouldRefresh?(): boolean;
    },
  ): { refresh: Read; dispose(): void };
  mountLiveRefresh(options: {
    document: Clock["document"];
    keys: string[];
    subscribe(document: Clock["document"], keys: string[], read: Read): () => void;
    refresh(options: ReadOptions): unknown;
  }): { refresh: Read; dispose(): void; invalidate(): void };
  updatedLabel(value: string | null | undefined): string;
};
function isAutoRefresh(value: unknown): value is AutoRefresh {
  return (
    typeof value === "object" &&
    value !== null &&
    "mountAutoRefresh" in value &&
    typeof value.mountAutoRefresh === "function" &&
    "mountLiveRefresh" in value &&
    typeof value.mountLiveRefresh === "function" &&
    "updatedLabel" in value &&
    typeof value.updatedLabel === "function"
  );
}
const autoRefresh: unknown = await import(import.meta.resolve("../src/ui/js/auto-refresh.ts"));
if (!isAutoRefresh(autoRefresh)) throw new Error("Missing auto-refresh functions");
const { mountAutoRefresh, mountLiveRefresh, updatedLabel } = autoRefresh;

type DocRead = (params: Record<string, unknown>, options: ReadOptions) => Promise<unknown>;
type LiveClientModule = {
  createLiveClient(options: {
    readTimeoutMs: number;
    fetchImpl(path: string, options: ReadOptions): Promise<{ ok: boolean; json(): Promise<unknown> }>;
  }): {
    morningBrief(): Promise<unknown>;
    updatesCount(): Promise<unknown>;
    readDocConversation: DocRead;
    listDocConversations: DocRead;
  };
};
function isLiveClient(value: unknown): value is LiveClientModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createLiveClient" in value &&
    typeof value.createLiveClient === "function"
  );
}
const liveClient: unknown = await import(import.meta.resolve("../src/ui/js/live-client.ts"));
if (!isLiveClient(liveClient)) throw new Error("Missing createLiveClient");
const { createLiveClient } = liveClient;

function clock() {
  const pending = new Map<number, { fn: () => void; at: number }>();
  let next = 0,
    time = 0;
  const window = Object.assign(new EventTarget(), {
    setTimeout(fn: () => void, ms: number) {
      pending.set(++next, { fn, at: time + ms });
      return next;
    },
    clearTimeout(id: number) {
      return pending.delete(id);
    },
  });
  const document: EventTarget & { visibilityState: string; defaultView?: typeof window } = Object.assign(
    new EventTarget(),
    { visibilityState: "visible" },
  );
  return {
    document,
    window,
    now: () => time,
    tick() {
      const at = Math.min(...[...pending.values()].map((job) => job.at));
      if (!Number.isFinite(at)) return;
      time = at;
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
      return [...pending.values()].map((job) => job.at - time);
    },
    hide() {
      document.visibilityState = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
    },
    show() {
      document.visibilityState = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
    },
  };
}
const settle = async () => {
  for (let i = 0; i < 30; ++i) await Promise.resolve();
};

test("polling preserves detail; resume and reconnect invalidate before reading", async () => {
  const c = clock();
  let polls = 0,
    resumes = 0;
  const handle = mountAutoRefresh({
    ...c,
    onResume: () => {
      resumes++;
    },
    refresh: () => {
      polls++;
    },
  });
  c.tick();
  await settle();
  assert.equal(polls, 1);
  assert.equal(resumes, 0);
  c.hide();
  c.show();
  await settle();
  assert.equal(polls, 2);
  assert.equal(resumes, 1);
  c.window.dispatchEvent(new Event("online"));
  await settle();
  assert.equal(polls, 3);
  assert.equal(resumes, 2);
  handle.dispose();
  c.window.dispatchEvent(new Event("online"));
  await settle();
  assert.equal(resumes, 2);
});
test("resume invalidation cancels a hanging read and starts a fresh authorized read", async () => {
  const c = clock();
  let firstSignal: AbortSignal | undefined;
  let resumes = 0,
    reads = 0;
  const handle = mountAutoRefresh({
    ...c,
    onResume: () => {
      resumes++;
    },
    refresh: ({ signal }) => {
      reads++;
      if (reads === 1) {
        firstSignal = signal;
        return new Promise(() => {});
      }
    },
  });
  c.tick();
  await settle();
  c.hide();
  c.show();
  await settle();
  await settle();
  assert.equal(required(firstSignal).aborted, true);
  assert.equal(reads, 1);
  c.tick();
  await settle();
  assert.equal(resumes, 1);
  assert.equal(reads, 2);
  handle.dispose();
});

test("background refresh recovers after failure, does not overlap, sleeps hidden and disposes", async () => {
  const c = clock();
  let reads = 0;
  const pending: { release?: () => void } = {};
  const refresh = mountAutoRefresh({
    ...c,
    refresh: () => {
      reads++;
      if (reads === 1) throw Error("synthetic outage");
      return new Promise<void>((resolve) => {
        pending.release = resolve;
      });
    },
  });
  assert.equal(reads, 0);
  assert.equal(c.count, 1);
  c.tick();
  await settle();
  assert.equal(reads, 1);
  assert.equal(c.count, 1);
  c.tick();
  await settle();
  assert.equal(reads, 2);
  const same = refresh.refresh();
  c.window.dispatchEvent(new Event("online"));
  await settle();
  assert.equal(reads, 2);
  required(pending.release)();
  await same;
  await settle();
  assert.equal(c.count, 1);
  c.hide();
  assert.equal(c.count, 0);
  c.tick();
  assert.equal(reads, 2);
  c.show();
  await settle();
  assert.equal(reads, 3);
  required(pending.release)();
  await settle();
  refresh.dispose();
  assert.equal(c.count, 0);
  c.window.dispatchEvent(new Event("online"));
  c.hide();
  c.show();
  await settle();
  assert.equal(reads, 3);
});
test("live notices coalesce behind a fallback read and unload cancels an outstanding read", async () => {
  const { document, window } = clock();
  document.defaultView = window;
  const reads: { signal: AbortSignal; resolve(): void }[] = [];
  let notify: Read | undefined;
  let unsubscribed = false;
  const live = mountLiveRefresh({
    document,
    keys: ["calendar"],
    subscribe(_document, _keys, read) {
      notify = read;
      return () => {
        unsubscribed = true;
      };
    },
    refresh({ signal }) {
      const { promise, resolve } = Promise.withResolvers<void>();
      reads.push({ signal, resolve });
      return promise;
    },
  });

  const first = live.refresh();
  await settle();
  void required(notify)();
  void required(notify)();
  await settle();
  assert.equal(reads.length, 1);
  required(reads[0]).resolve();
  await first;
  await settle();
  assert.equal(reads.length, 2);

  const fallback = live.refresh();
  await settle();
  assert.equal(reads.length, 2);

  live.invalidate();
  assert.equal(required(reads[1]).signal.aborted, true);
  const replacement = live.refresh();
  assert.equal(reads.length, 3);
  required(reads[1]).resolve();
  await settle();
  void required(notify)();
  await settle();
  assert.equal(reads.length, 3, "a late canceled read cannot release the current read");
  window.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true }));
  assert.equal(unsubscribed, false);
  window.dispatchEvent(new Event("pagehide"));
  assert.equal(unsubscribed, true);
  assert.equal(required(reads[2]).signal.aborted, true);
  required(reads[2]).resolve();
  await Promise.all([fallback, replacement]);
  assert.equal(reads.length, 3);
});
test("a failed live notice is reported and the next revalidation still reads", async (t) => {
  const { document, window } = clock();
  document.defaultView = window;
  const warn = t.mock.method(console, "warn", () => {});
  const first = Promise.withResolvers<void>();
  let notify: Read | undefined;
  let reads = 0;
  const live = mountLiveRefresh({
    document,
    keys: ["calendar"],
    subscribe(_document, _keys, read) {
      notify = read;
      return () => {};
    },
    async refresh() {
      reads++;
      if (reads === 1) return first.promise;
      if (reads === 3) throw new DOMException("Synthetic cancellation", "AbortError");
      return true;
    },
  });
  t.after(() => live.dispose());

  const notice = required(notify)();
  const revalidation = live.refresh();
  first.reject(new TypeError("Synthetic read details"));
  await notice;
  assert.equal(await revalidation, true);
  await required(notify)();
  assert.equal(reads, 3);
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments),
    [["Live refresh failed", { name: "TypeError" }]],
  );
});
test("read eligibility preserves a draft while polling resumes after the draft closes", async () => {
  const c = clock();
  let draft = true,
    reads = 0;
  const handle = mountAutoRefresh({
    ...c,
    shouldRefresh: () => !draft,
    refresh: () => {
      reads++;
    },
  });
  c.tick();
  await settle();
  assert.equal(reads, 0);
  assert.equal(c.count, 1);
  draft = false;
  c.tick();
  await settle();
  assert.equal(reads, 1);
  handle.dispose();
});
test("PR119 finding 8: a never-settling callback expires, cancels and lets recovery run", async () => {
  const c = clock();
  let reads = 0;
  let firstSignal: AbortSignal | undefined;
  const handle = mountAutoRefresh({
    ...c,
    timeoutMs: 10,
    refresh: ({ signal }: Partial<ReadOptions> = {}) => {
      reads++;
      if (reads === 1) {
        firstSignal = signal;
        return new Promise(() => {});
      }
    },
  });
  c.tick();
  await settle();
  assert.equal(reads, 1);
  c.tick();
  await settle();
  assert.equal(firstSignal?.aborted, true);
  c.window.dispatchEvent(new Event("online"));
  await settle();
  assert.equal(reads, 1);
  c.tick();
  await settle();
  assert.equal(reads, 2);
  handle.dispose();
});
for (const phase of ["request", "body"])
  test("PR119 finding 8: ordinary MCP " + phase + " hangs are bounded and cancelled", async () => {
    let signal: AbortSignal | undefined;
    const client = createLiveClient({
      readTimeoutMs: 10,
      fetchImpl: async (_path, init) => {
        signal = init.signal;
        if (phase === "request") return new Promise(() => {});
        return { ok: true, json: () => new Promise(() => {}) };
      },
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const guard = new Promise((_, reject) => (timer = setTimeout(() => reject(Error("read did not settle")), 100)));
    try {
      await assert.rejects(Promise.race([client.morningBrief(), guard]), /timed out/i);
      assert.equal(signal?.aborted, true);
    } finally {
      clearTimeout(required(timer));
    }
  });
test("HTTP client read has a deadline", async () => {
  let signal: AbortSignal | undefined;
  const options = {
    readTimeoutMs: 10,
    fetchImpl: async (_path: string, init: ReadOptions) => {
      signal = init.signal;
      return new Promise<never>(() => {});
    },
  };
  const client = createLiveClient(options);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const guard = new Promise((_, reject) => (timer = setTimeout(() => reject(Error("read did not settle")), 100)));
  try {
    await assert.rejects(Promise.race([client.updatesCount(), guard]), /timed out/i);
    assert.equal(signal?.aborted, true);
  } finally {
    clearTimeout(required(timer));
  }
});
test("update timestamps use a human clock and missing clocks never look current", () => {
  assert.match(updatedLabel("2026-10-01T15:00:00Z"), /^Updated \d{1,2}:\d{2} (AM|PM)$/);
  assert.equal(updatedLabel(undefined), "Updating…");
  assert.equal(updatedLabel(null), "Updating…");
  assert.equal(updatedLabel("invalid"), "Updating…");
});
for (const method of ["readDocConversation", "listDocConversations"] satisfies (keyof ReturnType<
  typeof createLiveClient
>)[])
  test("PR119 finding 8: aggregate cancellation reaches " + method + " transport", async () => {
    let transportSignal: AbortSignal | undefined;
    const client = createLiveClient({
      readTimeoutMs: 10,
      fetchImpl: async (_path, init) => {
        transportSignal = init.signal;
        return new Promise(() => {});
      },
    });
    const controller = new AbortController();
    const pending = client[method]({}, { signal: controller.signal });
    const rejected = assert.rejects(pending, /timed out|cancelled/i);
    controller.abort();
    assert.equal(required(transportSignal).aborted, true, "caller abort reaches the underlying MCP request");
    await rejected;
  });
test("every data surface mounts background refresh or the existing board coordinator", async () => {
  for (const name of ["workspace-business", "leads-workspace-app"]) {
    assert.match(await readFile(new URL(`../js/${name}.js`, import.meta.url), "utf8"), /mountAutoRefresh\(/, name);
  }
  for (const name of ["calendar", "notifications", "conversations", "search", "status", "charts"]) {
    assert.match(
      await readFile(new URL(`../src/ui/js/${name}.ts`, import.meta.url), "utf8"),
      /mountAutoRefresh\(/,
      name,
    );
  }
  assert.match(await readFile(new URL("../src/ui/tours/app.ts", import.meta.url), "utf8"), /mountAutoRefresh\(/);
  assert.match(await readFile(new URL("../js/app.js", import.meta.url), "utf8"), /refreshBoard/);
});

test("R1 resume invalidation fires before a coalesced in-flight read and never for polling", async () => {
  const c = clock();
  const pending: { release?: () => void } = {};
  let invalidated = 0;
  const handle = mountAutoRefresh({
    ...c,
    onResume: () => {
      invalidated++;
    },
    refresh: () =>
      new Promise<void>((resolve) => {
        pending.release = resolve;
      }),
  });
  handle.refresh();
  await settle();
  assert.equal(invalidated, 0);
  c.hide();
  c.show();
  await settle();
  assert.equal(invalidated, 1);
  required(pending.release)();
  await settle();
  c.tick();
  await settle();
  assert.equal(invalidated, 1);
  required(pending.release)();
  await settle();
  handle.dispose();
});
test("failed reads use capped exponential backoff before recovering", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const window = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
  let reads = 0;
  const handle = mountAutoRefresh({
    document,
    window,
    intervalMs: 1_000,
    refresh: () => {
      reads++;
      if (reads <= 3) throw Error("synthetic outage");
    },
  });
  t.after(() => handle.dispose());
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(reads, 1);
  for (const [expected, delay] of [
    [2, 120_000],
    [3, 240_000],
    [4, 480_000],
    [5, 60_000],
  ] satisfies [number, number][]) {
    t.mock.timers.tick(delay - 1);
    await settle();
    assert.equal(reads, expected - 1, "no background read before its backoff delay");
    t.mock.timers.tick(1);
    await settle();
    assert.equal(reads, expected, "background reads recover after the backoff delay");
  }
});
test("a hanging read without a resume invalidation waits for its deadline and failure backoff", async () => {
  const c = clock();
  let reads = 0;
  const handle = mountAutoRefresh({
    ...c,
    timeoutMs: 5000,
    refresh: () => {
      if (++reads === 1) return new Promise(() => {});
      throw Error("synthetic outage");
    },
  });
  c.tick();
  await settle();
  c.hide();
  c.show();
  await settle();
  assert.equal(reads, 1);
  c.tick();
  await settle();
  assert.equal(reads, 1);
  assert.deepEqual(c.delays, [120_000]);
  c.tick();
  await settle();
  assert.equal(reads, 2);
  assert.deepEqual(c.delays, [240_000]);
  handle.dispose();
});
