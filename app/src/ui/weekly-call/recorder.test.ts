/// <reference types="node" />
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { CaptureEnvironment, CaptureMediaRecorder, CaptureStream, CaptureTrack } from "./capture.ts";
import type { WeeklyCallRecorderProps } from "./recorder.tsx";

type RecorderModule = typeof import("./recorder.tsx");

const compiled = await build({
  entryPoints: [new URL("./recorder.tsx", import.meta.url).pathname],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  packages: "external",
  jsx: "automatic",
  logLevel: "silent",
});
const output = compiled.outputFiles[0];
assert.ok(output);
const bundleCode = output.text;

type ScheduledTimer = {
  id: number;
  kind: "interval" | "timeout";
  ms: number;
  dueAt: number;
  callback: () => void;
};

type TimerStubs = {
  scheduleInterval: (callback: () => void, ms?: number) => number;
  cancelInterval: (id: number) => void;
  scheduleTimeout: (callback: () => void, ms?: number) => number;
  cancelTimeout: (id: number) => void;
};

function loadRecorder(timers: TimerStubs): RecorderModule {
  const moduleBag: { exports: unknown } = { exports: {} };
  new Function(
    "require",
    "module",
    "exports",
    "setInterval",
    "clearInterval",
    "setTimeout",
    "clearTimeout",
    bundleCode,
  )(
    createRequire(import.meta.url),
    moduleBag,
    moduleBag.exports,
    timers.scheduleInterval,
    timers.cancelInterval,
    timers.scheduleTimeout,
    timers.cancelTimeout,
  );
  // Built directly from app/src/ui/weekly-call/recorder.tsx in this checkout.
  return moduleBag.exports as RecorderModule;
}

function makeFakeCaptureEnv(
  options: { initialDisplayAudio?: boolean; onSecondDisplayMedia?: () => Promise<void> } = {},
): {
  env: CaptureEnvironment;
  stopped: () => boolean;
  displayMediaCalls: () => number;
} {
  let trackStopped = false;
  let displayCalls = 0;
  const makeTrack = (kind: "audio" | "video", label: string): CaptureTrack => {
    let readyState = "live";
    return {
      kind,
      label,
      get readyState() {
        return readyState;
      },
      muted: false,
      stop() {
        trackStopped = true;
        readyState = "ended";
      },
      addEventListener() {},
      removeEventListener() {},
    };
  };
  const makeStream = (tracks: CaptureTrack[]): CaptureStream => ({
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter((t) => t.kind === "audio"),
    getVideoTracks: () => tracks.filter((t) => t.kind === "video"),
  });
  const mixedStream = makeStream([makeTrack("audio", "Mixed")]);
  const env: CaptureEnvironment = {
    mediaDevices: {
      getDisplayMedia: async () => {
        displayCalls += 1;
        if (displayCalls === 1 && options.initialDisplayAudio === false) {
          return makeStream([makeTrack("video", "Screen")]);
        }
        if (displayCalls >= 2 && options.onSecondDisplayMedia) {
          await options.onSecondDisplayMedia();
        }
        return makeStream([makeTrack("video", "Screen"), makeTrack("audio", "Call audio")]);
      },
      getUserMedia: async () => makeStream([makeTrack("audio", "Mic")]),
    },
    isTypeSupported: (mime) => mime.includes("webm"),
    createMediaStream: (tracks) => makeStream(tracks),
    createAudioContext: () => ({
      state: "running",
      createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
      createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }),
      createAnalyser: () => ({ fftSize: 256, getByteTimeDomainData() {}, disconnect() {} }),
      createMediaStreamDestination: () => ({ stream: mixedStream }),
      resume: async () => {},
      close: async () => {},
    }),
    createMediaRecorder: (_stream, mimeType): CaptureMediaRecorder => {
      let state = "inactive";
      const dataListeners = new Set<(event: { data?: Blob }) => void>();
      const stopListeners = new Set<(event: { data?: Blob }) => void>();
      return {
        get state() {
          return state;
        },
        mimeType,
        start() {
          state = "recording";
        },
        stop() {
          if (state === "inactive") return;
          state = "inactive";
          const chunk = new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4])], { type: mimeType });
          for (const listener of dataListeners) listener({ data: chunk });
          for (const listener of stopListeners) listener({});
        },
        addEventListener(type, listener) {
          if (type === "dataavailable") dataListeners.add(listener);
          else if (type === "stop") stopListeners.add(listener);
        },
        removeEventListener(type, listener) {
          if (type === "dataavailable") dataListeners.delete(listener);
          else if (type === "stop") stopListeners.delete(listener);
        },
      };
    },
    now: () => 1_000,
    pageHideTarget: {
      addEventListener() {},
      removeEventListener() {},
    },
  };
  return { env, stopped: () => trackStopped, displayMediaCalls: () => displayCalls };
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

async function startRecordingHarness(
  renewReplies: ((signal?: AbortSignal) => Promise<Response>)[],
  options: {
    leaseMs?: number;
    heartbeatMs?: number;
    initialDisplayAudio?: boolean;
    onMediaReserve?: () => Promise<void>;
    onSecondDisplayMedia?: () => Promise<void>;
  } = {},
) {
  const dom = new JSDOM(`<!doctype html><html><body><div id="host"></div></body></html>`);
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavigator = globalThis.navigator;
  const prevActEnv = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");

  Object.defineProperty(globalThis, "window", { value: dom.window, configurable: true });
  Object.defineProperty(globalThis, "document", { value: dom.window.document, configurable: true });
  Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

  let nowMs = 0;
  let leaseUntilMs: number | null = null;
  let nextTimerId = 1;
  const activeTimers = new Map<number, ScheduledTimer>();
  const registerTimer = (kind: "interval" | "timeout", callback: () => void, ms = 0) => {
    const id = nextTimerId++;
    // Ignore capture's 150 ms meter interval; track only heartbeat timers.
    if (ms >= 1_000) {
      activeTimers.set(id, { id, kind, ms, dueAt: nowMs + ms, callback });
    }
    return id;
  };
  const cancelTimer = (id: number) => {
    activeTimers.delete(id);
  };
  const { WeeklyCallRecorder } = loadRecorder({
    scheduleInterval: (callback, ms) => registerTimer("interval", callback, ms),
    cancelInterval: cancelTimer,
    scheduleTimeout: (callback, ms) => registerTimer("timeout", callback, ms),
    cancelTimeout: cancelTimer,
  });

  let renewIndex = 0;
  let renewCalls = 0;
  let mediaInputPosts = 0;
  const recordingActions: { path: string; action: string }[] = [];
  const completedPaths: string[] = [];
  const captureActiveHistory: boolean[] = [];
  const inputId = "11111111-1111-4111-8111-111111111101";
  const mediaInputId = "11111111-1111-4111-8111-111111111102";
  const fetchImpl = async (path: string, init?: RequestInit): Promise<Response> => {
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "POST" && path.endsWith("/inputs")) {
      const body: unknown = init?.body ? JSON.parse(String(init.body)) : null;
      if (typeof body === "object" && body !== null && Reflect.get(body, "source_kind") === "media") {
        mediaInputPosts += 1;
        if (options.onMediaReserve) {
          await options.onMediaReserve();
        }
        return new Response(
          JSON.stringify({
            input_id: mediaInputId,
            status: "open",
            expires_at: "2026-12-23T00:00:00.000Z",
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }
      if (options.leaseMs !== undefined) {
        leaseUntilMs = nowMs + options.leaseMs;
      }
      return new Response(
        JSON.stringify({
          input_id: inputId,
          status: "open",
          expires_at: "2026-12-23T00:00:00.000Z",
          recorder_until: "2026-12-23T00:00:00.000Z",
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    }
    if (method === "GET" && path.endsWith("/parts")) {
      const matchedId = path.includes(mediaInputId) ? mediaInputId : inputId;
      return new Response(JSON.stringify({ input_id: matchedId, status: "open", parts: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (method === "POST" && /\/parts\/\d+/.test(path)) {
      const matchedId = path.includes(mediaInputId) ? mediaInputId : inputId;
      return new Response(JSON.stringify({ input_id: matchedId, number: 1, etag: '"etag-1"' }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    }
    if (method === "POST" && path.endsWith("/complete")) {
      completedPaths.push(path);
      const matchedId = path.includes(mediaInputId) ? mediaInputId : inputId;
      return new Response(JSON.stringify({ input_id: matchedId, status: "sealed", extraction_work_id: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (path.endsWith("/recording")) {
      const body: unknown = init?.body ? JSON.parse(String(init.body)) : null;
      const action =
        typeof body === "object" && body !== null && typeof Reflect.get(body, "action") === "string"
          ? String(Reflect.get(body, "action"))
          : "";
      recordingActions.push({ path, action });
      if (action === "renew") {
        renewCalls += 1;
        const handler = renewReplies[renewIndex];
        renewIndex += 1;
        if (handler) {
          const reply = await handler(init?.signal ?? undefined);
          if (reply.ok && options.leaseMs !== undefined) {
            if (leaseUntilMs === null || leaseUntilMs <= nowMs) {
              return new Response(
                JSON.stringify({
                  error: "version_conflict",
                  reason: "recorder_expired",
                  hint: "Recorder reservation expired.",
                }),
                { status: 409, headers: { "content-type": "application/json" } },
              );
            }
            leaseUntilMs = nowMs + options.leaseMs;
          }
          return reply;
        }
        if (options.leaseMs !== undefined && (leaseUntilMs === null || leaseUntilMs <= nowMs)) {
          return new Response(
            JSON.stringify({
              error: "version_conflict",
              reason: "recorder_expired",
              hint: "Recorder reservation expired.",
            }),
            { status: 409, headers: { "content-type": "application/json" } },
          );
        }
        if (options.leaseMs !== undefined) {
          leaseUntilMs = nowMs + options.leaseMs;
        }
        return new Response(
          JSON.stringify({
            input_id: inputId,
            status: "open",
            recorder_until: "2026-12-23T00:00:00.000Z",
            stop_requested: false,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({ input_id: inputId, status: "incomplete", recorder_until: null, stop_requested: true }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("{}", { status: 404 });
  };

  const capture = makeFakeCaptureEnv({
    ...(options.initialDisplayAudio !== undefined ? { initialDisplayAudio: options.initialDisplayAudio } : {}),
    ...(options.onSecondDisplayMedia ? { onSecondDisplayMedia: options.onSecondDisplayMedia } : {}),
  });
  const host = dom.window.document.getElementById("host");
  assert.ok(host);
  const root = createRoot(host);

  const props: WeeklyCallRecorderProps = {
    callId: "00000000-0000-4000-8000-000000000001",
    csrfToken: "synthetic-csrf",
    captureEnv: capture.env,
    uploaderOptions: { fetchImpl },
    heartbeatMs: options.heartbeatMs ?? 15_000,
    onCaptureActiveChange: (active) => {
      captureActiveHistory.push(active);
    },
  };

  await act(async () => {
    root.render(React.createElement(WeeklyCallRecorder, props));
  });

  const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
  assert.ok(checkbox);
  await act(async () => {
    checkbox.click();
  });

  const reserveBtn = host.querySelector<HTMLButtonElement>('[data-testid="reserve-recorder-btn"]');
  assert.ok(reserveBtn);
  await act(async () => {
    reserveBtn.click();
    await flushMicrotasks();
  });

  const startBtn = host.querySelector<HTMLButtonElement>('[data-testid="record-screen-audio-btn"]');
  assert.ok(startBtn);
  await act(async () => {
    startBtn.click();
    await flushMicrotasks();
  });

  const status = () => host.querySelector("[data-capture-status]")?.getAttribute("data-capture-status");
  const heartbeatNotice = () => host.querySelector('[data-testid="heartbeat-reconnecting"]')?.textContent ?? null;
  const nextTimer = () => [...activeTimers.values()].sort((a, b) => a.dueAt - b.dueAt)[0] ?? null;
  const tickHeartbeat = async () => {
    const entry = nextTimer();
    assert.ok(entry, "expected an active heartbeat timer");
    nowMs = entry.dueAt;
    if (entry.kind === "timeout") {
      activeTimers.delete(entry.id);
    } else {
      entry.dueAt = nowMs + entry.ms;
    }
    await act(async () => {
      entry.callback();
      await flushMicrotasks();
    });
  };
  const cleanup = async () => {
    await act(async () => {
      root.unmount();
    });
    dom.window.close();
    Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true });
    Object.defineProperty(globalThis, "document", { value: prevDocument, configurable: true });
    Object.defineProperty(globalThis, "navigator", { value: prevNavigator, configurable: true });
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", prevActEnv);
  };

  return {
    dom,
    host,
    inputId,
    mediaInputId,
    status,
    message: () => host.querySelector('[data-testid="capture-message"]')?.textContent ?? null,
    heartbeatNotice,
    tickHeartbeat,
    nowMs: () => nowMs,
    nextDelayMs: () => {
      const entry = nextTimer();
      return entry ? entry.dueAt - nowMs : null;
    },
    activeTimerCount: () => activeTimers.size,
    renewCalls: () => renewCalls,
    mediaInputPosts: () => mediaInputPosts,
    displayMediaCalls: capture.displayMediaCalls,
    recordingActions: () => recordingActions,
    completedPaths: () => completedPaths,
    captureActiveHistory: () => captureActiveHistory,
    captureStopped: capture.stopped,
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
    },
    cleanup,
  };
}

test("1-2 transient heartbeat failures keep recording alive and reset on recovery; 3rd consecutive failure stops and marks incomplete", async () => {
  const h = await startRecordingHarness([
    async () => {
      throw new TypeError("Failed to fetch");
    },
    async () => new Response(JSON.stringify({ hint: "Upstream unavailable" }), { status: 503 }),
    async () =>
      new Response(
        JSON.stringify({
          input_id: "11111111-1111-4111-8111-111111111101",
          status: "open",
          recorder_until: "2026-12-23T00:00:00.000Z",
          stop_requested: false,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    async () => new Response(JSON.stringify({ hint: "Bad gateway" }), { status: 502 }),
    async () => {
      throw new Error("Request timeout");
    },
    async () => new Response(JSON.stringify({ hint: "Service unavailable" }), { status: 503 }),
  ]);
  try {
    assert.equal(h.status(), "recording");
    assert.equal(h.activeTimerCount(), 1);

    // 1st transient failure (network error): stays recording, shows reconnecting status.
    await h.tickHeartbeat();
    assert.equal(h.status(), "recording");
    assert.equal(h.captureStopped(), false);
    assert.ok(h.heartbeatNotice(), "shows subtle reconnecting indicator on transient failure");
    assert.equal(h.activeTimerCount(), 1);

    // 2nd consecutive transient failure (503): still recording.
    await h.tickHeartbeat();
    assert.equal(h.status(), "recording");
    assert.equal(h.captureStopped(), false);
    assert.equal(h.activeTimerCount(), 1);

    // Recovery (200 OK): clears reconnecting status and resets failure counter to 0.
    await h.tickHeartbeat();
    assert.equal(h.status(), "recording");
    assert.equal(h.heartbeatNotice(), null);

    // After reset, 2 more consecutive transient failures still stay recording.
    await h.tickHeartbeat();
    assert.equal(h.status(), "recording");
    await h.tickHeartbeat();
    assert.equal(h.status(), "recording");
    assert.equal(h.captureStopped(), false);

    // 3rd consecutive transient failure stops capture, clears timer, and marks incomplete.
    await h.tickHeartbeat();
    assert.equal(h.status(), "incomplete");
    assert.equal(h.captureStopped(), true);
    assert.equal(h.activeTimerCount(), 0);
  } finally {
    await h.cleanup();
  }
});

async function assertImmediateStopOnStatus(statusCode: number) {
  const h = await startRecordingHarness([
    async () =>
      new Response(JSON.stringify({ error: "version_conflict", hint: "Recorder reservation expired." }), {
        status: statusCode,
        headers: { "content-type": "application/json" },
      }),
  ]);
  try {
    assert.equal(h.status(), "recording");
    await h.tickHeartbeat();
    assert.equal(h.status(), "incomplete", `HTTP ${statusCode} must stop immediately`);
    assert.equal(h.captureStopped(), true);
    assert.equal(h.activeTimerCount(), 0);
    assert.equal(h.renewCalls(), 1);
  } finally {
    await h.cleanup();
  }
}

test("non-retryable 409 and 410 heartbeat refusals stop capture immediately on first failure", async () => {
  await assertImmediateStopOnStatus(409);
  await assertImmediateStopOnStatus(410);
});

test("unmounting clears the heartbeat timer cleanly", async () => {
  const h = await startRecordingHarness([]);
  try {
    assert.equal(h.activeTimerCount(), 1);
    await h.unmount();
    assert.equal(h.activeTimerCount(), 0);
    assert.equal(h.captureStopped(), true);
  } finally {
    await h.cleanup();
  }
});

test("2 consecutive transient heartbeat failures recover well inside the 45s Engine lease and return to 15s cadence", async () => {
  const ENGINE_LEASE_MS = 45_000;
  const h = await startRecordingHarness(
    [
      async () => {
        throw new TypeError("Failed to fetch");
      },
      async () => new Response(JSON.stringify({ hint: "Upstream unavailable" }), { status: 503 }),
    ],
    { leaseMs: ENGINE_LEASE_MS, heartbeatMs: 15_000 },
  );
  try {
    assert.equal(h.status(), "recording");
    assert.equal(h.nextDelayMs(), 15_000);

    // 1st transient failure at t=15s schedules a shorter retry well inside the 45s lease.
    await h.tickHeartbeat();
    assert.equal(h.nowMs(), 15_000);
    assert.equal(h.status(), "recording");
    assert.ok(h.heartbeatNotice());
    const retry1 = h.nextDelayMs();
    assert.ok(retry1 !== null && retry1 > 0 && retry1 <= 5_000, `expected short retry1, got ${String(retry1)}`);

    // 2nd consecutive transient failure schedules a second short retry before 45s.
    await h.tickHeartbeat();
    assert.equal(h.status(), "recording");
    const retry2 = h.nextDelayMs();
    assert.ok(retry2 !== null && retry2 > 0 && retry2 <= 5_000, `expected short retry2, got ${String(retry2)}`);
    assert.ok(
      h.nowMs() + retry2 < ENGINE_LEASE_MS,
      `3rd renewal at ${h.nowMs() + retry2}ms must arrive strictly before ${ENGINE_LEASE_MS}ms lease expiry`,
    );

    // 3rd attempt arrives strictly before t=45s, renews the 45s lease, and returns to 15s cadence.
    await h.tickHeartbeat();
    assert.ok(h.nowMs() < ENGINE_LEASE_MS, `recovered at ${h.nowMs()}ms >= ${ENGINE_LEASE_MS}ms`);
    assert.equal(h.status(), "recording");
    assert.equal(h.captureStopped(), false);
    assert.equal(h.heartbeatNotice(), null);
    assert.equal(h.nextDelayMs(), 15_000);
  } finally {
    await h.cleanup();
  }
});

test("stalled first renew times out, aborts, ignores late settlement, and retries before the 45s lease expires", async () => {
  const ENGINE_LEASE_MS = 45_000;
  let resolveStalledRenew: ((response: Response) => void) | undefined;
  const stalledRenew = new Promise<Response>((resolve) => {
    resolveStalledRenew = resolve;
  });
  let firstSignal: AbortSignal | undefined;
  const h = await startRecordingHarness(
    [
      async (signal) => {
        firstSignal = signal;
        return stalledRenew;
      },
    ],
    { leaseMs: ENGINE_LEASE_MS, heartbeatMs: 15_000 },
  );
  try {
    assert.equal(h.status(), "recording");
    assert.equal(h.nextDelayMs(), 15_000);

    // 1st renew starts at t=15s and stalls in-flight.
    await h.tickHeartbeat();
    assert.equal(h.nowMs(), 15_000);
    assert.equal(h.renewCalls(), 1);
    assert.equal(h.status(), "recording");
    const deadlineDelay = h.nextDelayMs();
    assert.ok(
      deadlineDelay !== null && deadlineDelay > 0 && deadlineDelay <= 10_000,
      `expected bounded renew deadline timer, got ${String(deadlineDelay)}`,
    );

    // Deadline fires well inside the 45s lease, aborts the stalled fetch, and schedules a short retry.
    await h.tickHeartbeat();
    assert.ok(h.nowMs() < 30_000, `expected stalled renew timeout before 30s, got ${h.nowMs()}ms`);
    assert.equal(firstSignal?.aborted, true, "timed-out renew signal must be aborted");
    assert.equal(h.status(), "recording");
    assert.equal(h.captureStopped(), false);
    assert.ok(h.heartbeatNotice(), "shows reconnecting indicator after stalled renew timeout");
    const retryDelay = h.nextDelayMs();
    assert.ok(
      retryDelay !== null && retryDelay > 0 && retryDelay <= 5_000,
      `expected short retry, got ${String(retryDelay)}`,
    );
    assert.ok(
      h.nowMs() + retryDelay < ENGINE_LEASE_MS,
      `2nd renew at ${h.nowMs() + retryDelay}ms must arrive strictly before ${ENGINE_LEASE_MS}ms lease expiry`,
    );

    // A late non-retryable 409 settlement from the timed-out 1st attempt must be ignored.
    await act(async () => {
      resolveStalledRenew?.(
        new Response(JSON.stringify({ error: "version_conflict", hint: "Late stale response" }), {
          status: 409,
          headers: { "content-type": "application/json" },
        }),
      );
      await flushMicrotasks();
    });
    assert.equal(h.status(), "recording");
    assert.equal(h.captureStopped(), false);
    assert.equal(h.activeTimerCount(), 1);

    // 2nd renew fires strictly before 45s, succeeds, and restores the 15s cadence with no leftover deadline timer.
    await h.tickHeartbeat();
    assert.equal(h.renewCalls(), 2);
    assert.ok(h.nowMs() < ENGINE_LEASE_MS, `recovered at ${h.nowMs()}ms >= ${ENGINE_LEASE_MS}ms`);
    assert.equal(h.status(), "recording");
    assert.equal(h.captureStopped(), false);
    assert.equal(h.heartbeatNotice(), null);
    assert.equal(h.nextDelayMs(), 15_000);
    assert.equal(h.activeTimerCount(), 1);
  } finally {
    await h.cleanup();
  }
});

test("unmounting while a renew request is stalled aborts it and clears its deadline timer", async () => {
  const stalledRenew = new Promise<Response>(() => {});
  let stalledSignal: AbortSignal | undefined;
  const h = await startRecordingHarness(
    [
      async (signal) => {
        stalledSignal = signal;
        return stalledRenew;
      },
    ],
    { leaseMs: 45_000, heartbeatMs: 15_000 },
  );
  try {
    await h.tickHeartbeat();
    assert.equal(h.renewCalls(), 1);
    assert.equal(h.activeTimerCount(), 1);
    await h.unmount();
    assert.equal(stalledSignal?.aborted, true, "unmount must abort in-flight renew");
    assert.equal(h.activeTimerCount(), 0, "unmount must clear in-flight renew deadline timer");
    assert.equal(h.captureStopped(), true);
  } finally {
    await h.cleanup();
  }
});

function makeSyntheticWavFile(): File {
  const dataLen = 32;
  const buf = new ArrayBuffer(44 + dataLen);
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);
  const encoder = new TextEncoder();
  bytes.set(encoder.encode("RIFF"), 0);
  view.setUint32(4, 36 + dataLen, true);
  bytes.set(encoder.encode("WAVE"), 8);
  bytes.set(encoder.encode("fmt "), 12);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 8_000, true);
  view.setUint32(28, 16_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  bytes.set(encoder.encode("data"), 36);
  view.setUint32(40, dataLen, true);
  return new File([buf], "concurrent-call.wav", { type: "audio/wav" });
}

test("file picker, drop, and pasted file are blocked during live capture without breaking Stop recording", async () => {
  const h = await startRecordingHarness([]);
  try {
    assert.equal(h.status(), "recording");
    const pickBtn = h.host.querySelector<HTMLButtonElement>('[data-testid="pick-file-btn"]');
    const dropzone = h.host.querySelector<HTMLElement>('[data-testid="import-dropzone"]');
    const fileInput = dropzone?.querySelector<HTMLInputElement>('input[type="file"]');
    const pasteInput = h.host.querySelector<HTMLTextAreaElement>('[data-testid="paste-transcript-input"]');
    assert.ok(pickBtn && dropzone && fileInput && pasteInput);

    assert.equal(pickBtn.disabled, true, "file picker button must be disabled while live capture is active");
    assert.equal(fileInput.disabled, true, "file picker input must be disabled while live capture is active");

    const wav = makeSyntheticWavFile();

    // Dropping a WAV file during live capture refuses cleanly without touching uploader or activeInputId.
    const dropEvent = new h.dom.window.Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(dropEvent, "dataTransfer", { value: { files: [wav] } });
    await act(async () => {
      dropzone.dispatchEvent(dropEvent);
      await flushMicrotasks();
    });
    assert.equal(h.message(), "Stop recording before importing a file.");
    assert.equal(h.mediaInputPosts(), 0);
    assert.equal(h.status(), "recording");

    // Pasting a WAV file during live capture also refuses cleanly.
    const pasteEvent = new h.dom.window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, "clipboardData", {
      value: { files: [wav], getData: () => "" },
    });
    await act(async () => {
      pasteInput.dispatchEvent(pasteEvent);
      await flushMicrotasks();
    });
    assert.equal(h.message(), "Stop recording before importing a file.");
    assert.equal(h.mediaInputPosts(), 0);
    assert.equal(h.status(), "recording");

    // Even if the file input change event fires directly, importFile refuses without clearing activeInputId.
    Object.defineProperty(fileInput, "files", { value: [wav], configurable: true });
    await act(async () => {
      fileInput.dispatchEvent(new h.dom.window.Event("change", { bubbles: true }));
      await flushMicrotasks();
    });
    assert.equal(h.message(), "Stop recording before importing a file.");
    assert.equal(h.mediaInputPosts(), 0);
    assert.equal(h.status(), "recording");

    // Stop recording still sends stop for the original recording input, seals it, and re-enables file import.
    const stopBtn = h.host.querySelector<HTMLButtonElement>('[data-testid="stop-recording-btn"]');
    assert.ok(stopBtn);
    await act(async () => {
      stopBtn.click();
      await flushMicrotasks();
    });
    assert.equal(h.status(), "sealed");
    assert.ok(
      h.recordingActions().some((entry) => entry.path.includes(h.inputId) && entry.action === "stop"),
      "Stop recording must send stop for the original recording input",
    );
    assert.deepEqual(h.completedPaths(), [
      `/api/engine/weekly-calls/00000000-0000-4000-8000-000000000001/inputs/${h.inputId}/complete`,
    ]);
    assert.equal(h.captureActiveHistory().at(-1), false);
    assert.equal(pickBtn.disabled, false, "file picker button must re-enable after recording stops");
    assert.equal(fileInput.disabled, false, "file picker input must re-enable after recording stops");
  } finally {
    await h.cleanup();
  }
});

test("in-flight WAV import during call_audio_missing disables and blocks Add call audio tab and concurrent imports", async () => {
  let releaseMediaReserve: (() => void) | undefined;
  const mediaReserveGate = new Promise<void>((resolve) => {
    releaseMediaReserve = resolve;
  });
  const h = await startRecordingHarness([], {
    initialDisplayAudio: false,
    onMediaReserve: () => mediaReserveGate,
  });
  try {
    assert.equal(h.status(), "call_audio_missing");
    assert.equal(h.displayMediaCalls(), 1);

    const addRemoteBtn = h.host.querySelector<HTMLButtonElement>('[data-testid="add-remote-audio-tab-btn"]');
    const startBtn = h.host.querySelector<HTMLButtonElement>('[data-testid="record-screen-audio-btn"]');
    const dropzone = h.host.querySelector<HTMLElement>('[data-testid="import-dropzone"]');
    assert.ok(addRemoteBtn && startBtn && dropzone);
    assert.equal(addRemoteBtn.disabled, false);

    const wav = makeSyntheticWavFile();
    const dropEvent = new h.dom.window.Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(dropEvent, "dataTransfer", { value: { files: [wav] } });
    // Dispatch drop and click both capture buttons in the same tick before React commits disabled={busy}.
    await act(async () => {
      dropzone.dispatchEvent(dropEvent);
      addRemoteBtn.click();
      startBtn.click();
      await flushMicrotasks();
    });

    assert.equal(h.mediaInputPosts(), 1);
    assert.equal(
      h.displayMediaCalls(),
      1,
      "capture controls must not invoke getDisplayMedia while file import is in flight",
    );
    assert.notEqual(h.status(), "recording");
    assert.equal(addRemoteBtn.disabled, true, "Add call audio tab must be disabled while WAV reservation is in flight");
    assert.equal(
      startBtn.disabled,
      true,
      "Record screen and audio must be disabled while WAV reservation is in flight",
    );

    // A second drop while the first WAV reservation is still in flight must not re-enter importFile.
    const secondDrop = new h.dom.window.Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(secondDrop, "dataTransfer", { value: { files: [wav] } });
    await act(async () => {
      dropzone.dispatchEvent(secondDrop);
      await flushMicrotasks();
    });
    assert.equal(h.mediaInputPosts(), 1, "concurrent file drop must not start a second media reservation");

    await act(async () => {
      releaseMediaReserve?.();
      await flushMicrotasks();
    });

    assert.equal(h.status(), "sealed");
    assert.deepEqual(h.completedPaths(), [
      `/api/engine/weekly-calls/00000000-0000-4000-8000-000000000001/inputs/${h.mediaInputId}/complete`,
    ]);
    assert.equal(h.captureActiveHistory().at(-1), false, "week controls must remain unlocked after WAV import");
    assert.equal(h.host.querySelector('[data-testid="add-remote-audio-tab-btn"]'), null);
    assert.equal(h.captureStopped(), true, "abandoned call_audio_missing capture tracks must be released");
    const reserveBtn = h.host.querySelector<HTMLButtonElement>('[data-testid="reserve-recorder-btn"]');
    const pickBtn = h.host.querySelector<HTMLButtonElement>('[data-testid="pick-file-btn"]');
    assert.ok(reserveBtn && pickBtn);
    assert.equal(reserveBtn.disabled, false);
    assert.equal(pickBtn.disabled, false);
  } finally {
    releaseMediaReserve?.();
    await h.cleanup();
  }
});

test("pending Add call audio tab picker blocks WAV drop so recording stops and seals the original input", async () => {
  let releaseSecondDisplay: (() => void) | undefined;
  const secondDisplayGate = new Promise<void>((resolve) => {
    releaseSecondDisplay = resolve;
  });
  const h = await startRecordingHarness([], {
    initialDisplayAudio: false,
    onSecondDisplayMedia: () => secondDisplayGate,
  });
  try {
    assert.equal(h.status(), "call_audio_missing");
    const addRemoteBtn = h.host.querySelector<HTMLButtonElement>('[data-testid="add-remote-audio-tab-btn"]');
    const dropzone = h.host.querySelector<HTMLElement>('[data-testid="import-dropzone"]');
    const pickBtn = h.host.querySelector<HTMLButtonElement>('[data-testid="pick-file-btn"]');
    assert.ok(addRemoteBtn && dropzone && pickBtn);

    await act(async () => {
      addRemoteBtn.click();
      await flushMicrotasks();
    });
    assert.equal(h.displayMediaCalls(), 2);
    assert.equal(pickBtn.disabled, true, "file picker must be disabled while Add call audio tab picker is open");

    const wav = makeSyntheticWavFile();
    const dropEvent = new h.dom.window.Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(dropEvent, "dataTransfer", { value: { files: [wav] } });
    await act(async () => {
      dropzone.dispatchEvent(dropEvent);
      await flushMicrotasks();
    });
    assert.equal(h.message(), "Stop recording before importing a file.");
    assert.equal(h.mediaInputPosts(), 0);

    await act(async () => {
      releaseSecondDisplay?.();
      await flushMicrotasks();
    });
    assert.equal(h.status(), "recording");

    const stopBtn = h.host.querySelector<HTMLButtonElement>('[data-testid="stop-recording-btn"]');
    assert.ok(stopBtn);
    await act(async () => {
      stopBtn.click();
      await flushMicrotasks();
    });
    assert.equal(h.status(), "sealed");
    assert.ok(
      h.recordingActions().some((entry) => entry.path.includes(h.inputId) && entry.action === "stop"),
      "Stop recording must stop the original recording input",
    );
    assert.deepEqual(h.completedPaths(), [
      `/api/engine/weekly-calls/00000000-0000-4000-8000-000000000001/inputs/${h.inputId}/complete`,
    ]);
    assert.equal(h.captureActiveHistory().at(-1), false);
  } finally {
    releaseSecondDisplay?.();
    await h.cleanup();
  }
});
