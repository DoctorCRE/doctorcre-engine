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

type IntervalEntry = { id: number; callback: () => void };

function loadRecorder(
  setIntervalStub: (callback: () => void, ms?: number) => number,
  clearIntervalStub: (id: number) => void,
): RecorderModule {
  const moduleBag: { exports: unknown } = { exports: {} };
  new Function("require", "module", "exports", "setInterval", "clearInterval", bundleCode)(
    createRequire(import.meta.url),
    moduleBag,
    moduleBag.exports,
    setIntervalStub,
    clearIntervalStub,
  );
  // Built directly from app/src/ui/weekly-call/recorder.tsx in this checkout.
  return moduleBag.exports as RecorderModule;
}

function makeFakeCaptureEnv(): { env: CaptureEnvironment; stopped: () => boolean } {
  let trackStopped = false;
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
      getDisplayMedia: async () => makeStream([makeTrack("video", "Screen"), makeTrack("audio", "Call audio")]),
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
      return {
        get state() {
          return state;
        },
        mimeType,
        start() {
          state = "recording";
        },
        stop() {
          state = "inactive";
        },
        addEventListener() {},
        removeEventListener() {},
      };
    },
    now: () => 1_000,
    pageHideTarget: {
      addEventListener() {},
      removeEventListener() {},
    },
  };
  return { env, stopped: () => trackStopped };
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

async function startRecordingHarness(renewReplies: (() => Promise<Response>)[]) {
  const dom = new JSDOM(`<!doctype html><html><body><div id="host"></div></body></html>`);
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavigator = globalThis.navigator;
  const prevActEnv = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");

  Object.defineProperty(globalThis, "window", { value: dom.window, configurable: true });
  Object.defineProperty(globalThis, "document", { value: dom.window.document, configurable: true });
  Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

  let nextTimerId = 1;
  const activeTimers = new Map<number, IntervalEntry>();
  const { WeeklyCallRecorder } = loadRecorder(
    (callback, ms) => {
      const id = nextTimerId++;
      // Only capture the heartbeat interval (15_000 ms), ignore capture's 150 ms meter timer.
      if (ms === 15_000) activeTimers.set(id, { id, callback });
      return id;
    },
    (id) => {
      activeTimers.delete(id);
    },
  );

  let renewIndex = 0;
  let renewCalls = 0;
  const inputId = "11111111-1111-4111-8111-111111111101";
  const fetchImpl = async (path: string, init?: RequestInit): Promise<Response> => {
    if (path.endsWith("/inputs")) {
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
    if (path.endsWith("/recording")) {
      const body: unknown = init?.body ? JSON.parse(String(init.body)) : null;
      if (typeof body === "object" && body !== null && Reflect.get(body, "action") === "renew") {
        renewCalls += 1;
        const handler = renewReplies[renewIndex];
        renewIndex += 1;
        if (handler) return handler();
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

  const capture = makeFakeCaptureEnv();
  const host = dom.window.document.getElementById("host");
  assert.ok(host);
  const root = createRoot(host);

  const props: WeeklyCallRecorderProps = {
    callId: "00000000-0000-4000-8000-000000000001",
    csrfToken: "synthetic-csrf",
    captureEnv: capture.env,
    uploaderOptions: { fetchImpl },
    heartbeatMs: 15_000,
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
  const tickHeartbeat = async () => {
    const entries = [...activeTimers.values()];
    await act(async () => {
      entries.forEach((entry) => {
        entry.callback();
      });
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
    status,
    heartbeatNotice,
    tickHeartbeat,
    activeTimerCount: () => activeTimers.size,
    renewCalls: () => renewCalls,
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
