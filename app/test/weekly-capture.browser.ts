import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test, { type TestContext } from "node:test";
import { build } from "esbuild";
import type { RecorderUiStatus, WeeklyCallRecorder, WeeklyCallRecorderProps } from "../src/ui/weekly-call/recorder.tsx";
import { chromium, componentDocument } from "./browser-harness.ts";

const verifyRecorderContract = (
  _component: typeof WeeklyCallRecorder,
  _props: WeeklyCallRecorderProps,
): RecorderUiStatus => "recording";
void verifyRecorderContract;

const sha256Hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

let cachedBundle: string | undefined;

async function recorderHarnessBundle(): Promise<string> {
  if (cachedBundle) return cachedBundle;
  const result = await build({
    stdin: {
      contents: `
        import React from "react";
        import { createRoot } from "react-dom/client";
        import { WeeklyCallRecorder } from "./src/ui/weekly-call/recorder.tsx";

        let activeRoot = null;
        window.__mountWeeklyRecorder = function mountWeeklyRecorder(props) {
          const host = document.getElementById("host");
          if (activeRoot) activeRoot.unmount();
          activeRoot = createRoot(host);
          activeRoot.render(React.createElement(WeeklyCallRecorder, props));
        };
        window.__unmountWeeklyRecorder = function unmountWeeklyRecorder() {
          if (activeRoot) {
            activeRoot.unmount();
            activeRoot = null;
          }
        };
      `,
      resolveDir: new URL("../", import.meta.url).pathname,
      loader: "tsx",
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
  });
  const output = result.outputFiles[0]?.text;
  if (!output) throw new Error("Failed to build weekly recorder test bundle");
  cachedBundle = output;
  return output;
}

type ServerCapture = {
  parts: Map<number, Uint8Array>;
  completeBody: Record<string, unknown> | null;
  textBodies: Record<string, unknown>[];
  failParts: boolean;
  reconstructed(): Uint8Array;
};

async function openRecorderPage(t: TestContext, options: { failParts?: boolean } = {}) {
  const bundle = await recorderHarnessBundle();
  const browser = await chromium.launch({
    args: ["--autoplay-policy=no-user-gesture-required"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

  const server: ServerCapture = {
    parts: new Map(),
    completeBody: null,
    textBodies: [],
    failParts: options.failParts ?? false,
    reconstructed() {
      const ordered = [...server.parts.entries()].sort((a, b) => a[0] - b[0]);
      const total = ordered.reduce((sum, [, chunk]) => sum + chunk.byteLength, 0);
      const out = new Uint8Array(total);
      let offset = 0;
      for (const [, chunk] of ordered) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return out;
    },
  };

  const inputId = "00000000-0000-4000-8000-000000000101";

  await page.route("**/harness.js{,?v=*}", (route) =>
    route.fulfill({
      body: bundle,
      contentType: "text/javascript; charset=utf-8",
    }),
  );

  await page.route("**/api/engine/weekly-calls/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === "POST" && /\/inputs$/.test(url.pathname)) {
      const body: unknown = req.postDataJSON();
      if (typeof body === "object" && body !== null && "source_kind" in body && body.source_kind === "text") {
        // Test double captures parsed JSON body from the synthetic text upload.
        server.textBodies.push(body as Record<string, unknown>);
        return route.fulfill({
          status: 201,
          json: {
            input_id: inputId,
            status: "sealed",
            expires_at: "2026-12-23T00:00:00.000Z",
            extraction_work_id: "00000000-0000-4000-8000-000000000201",
          },
        });
      }
      return route.fulfill({
        status: 201,
        json: {
          input_id: inputId,
          status: "open",
          expires_at: "2026-12-23T00:00:00.000Z",
          recorder_until: "2026-12-23T00:00:00.000Z",
        },
      });
    }
    if (req.method() === "POST" && /\/recording$/.test(url.pathname)) {
      return route.fulfill({
        status: 200,
        json: { input_id: inputId, status: "open", recorder_until: "2026-12-23T00:00:00.000Z", stop_requested: false },
      });
    }
    if (req.method() === "GET" && /\/parts$/.test(url.pathname)) {
      const parts = [...server.parts.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([number, bytes]) => ({
          number,
          sha256: sha256Hex(bytes),
          byte_count: bytes.byteLength,
          etag: `"etag-${number}"`,
        }));
      return route.fulfill({ status: 200, json: { input_id: inputId, status: "incomplete", parts } });
    }
    const partMatch = /\/parts\/(\d+)$/.exec(url.pathname);
    if (req.method() === "POST" && partMatch) {
      if (server.failParts) {
        return route.fulfill({ status: 503, json: { error: "network_lost", hint: "Network lost while uploading." } });
      }
      const num = Number(partMatch[1]);
      const buf = req.postDataBuffer();
      const bytes = buf ? new Uint8Array(buf) : new Uint8Array();
      assert.equal(bytes.byteLength, Number(url.searchParams.get("byte_count")));
      assert.equal(sha256Hex(bytes), url.searchParams.get("sha256"));
      server.parts.set(num, bytes);
      return route.fulfill({ status: 201, json: { input_id: inputId, number: num, etag: `"etag-${num}"` } });
    }
    if (req.method() === "POST" && /\/complete$/.test(url.pathname)) {
      // Test double captures parsed JSON body sent to /complete.
      server.completeBody = req.postDataJSON() as Record<string, unknown>;
      return route.fulfill({
        status: 200,
        json: {
          input_id: inputId,
          status: "sealed",
          extraction_work_id: "00000000-0000-4000-8000-000000000202",
        },
      });
    }
    if (req.method() === "POST" && /\/discard$/.test(url.pathname)) {
      server.parts.clear();
      return route.fulfill({ status: 200, json: { input_id: inputId, status: "discarded" } });
    }
    return route.fulfill({ status: 404, json: { error: "not_found" } });
  });

  await componentDocument(page, "http://localhost:43211", {
    headers: {
      "content-security-policy":
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self' blob:",
      "permissions-policy": "camera=(), display-capture=(self), geolocation=(), microphone=(self), payment=(), usb=()",
    },
    html: '<!doctype html><html><head><meta charset="utf-8"><script type="module" src="/harness.js"></script></head><body><div id="host"></div></body></html>',
    dispose: (p) =>
      p.evaluate(async () => {
        const timer: unknown = Reflect.get(window, "__canvasTimer");
        if (typeof timer === "number") window.clearInterval(timer);
        const unmount: unknown = Reflect.get(window, "__unmountWeeklyRecorder");
        if (typeof unmount === "function") unmount();
        const synthCtx: unknown = Reflect.get(window, "__synthContext");
        if (synthCtx instanceof AudioContext) await synthCtx.close();
      }),
  });

  await page.waitForFunction(() => typeof Reflect.get(window, "__mountWeeklyRecorder") === "function");
  return { page, server };
}

test("records two synthetic audio tones and changing canvas video in Chromium and reconstructs playable mixed audio", async (t) => {
  const { page, server } = await openRecorderPage(t);

  const synthContext = await page.evaluateHandle(() => {
    const callId = "00000000-0000-4000-8000-000000000001";
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 90;
    const ctx2d = canvas.getContext("2d");
    let frame = 0;
    const draw = () => {
      if (ctx2d) {
        ctx2d.fillStyle = frame % 2 === 0 ? "#112233" : "#445566";
        ctx2d.fillRect(0, 0, 160, 90);
        ctx2d.fillStyle = "#ffffff";
        ctx2d.fillRect((frame * 8) % 140, 20, 16, 40);
      }
      frame += 1;
    };
    draw();
    Reflect.set(window, "__canvasTimer", window.setInterval(draw, 80));

    const synthCtx = new AudioContext();
    Reflect.set(window, "__synthContext", synthCtx);
    const makeToneStream = (freq: number) => {
      const osc = synthCtx.createOscillator();
      osc.frequency.value = freq;
      const gain = synthCtx.createGain();
      gain.gain.value = 0.25;
      const dest = synthCtx.createMediaStreamDestination();
      osc.connect(gain);
      gain.connect(dest);
      osc.start();
      return dest.stream;
    };

    const canvasStream = canvas.captureStream(15);
    const remoteAudioStream = makeToneStream(880);
    const displayStream = new MediaStream([...canvasStream.getVideoTracks(), ...remoteAudioStream.getAudioTracks()]);
    const micStream = makeToneStream(440);

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getDisplayMedia: async () => {
          await synthCtx.resume();
          return displayStream;
        },
        getUserMedia: async () => {
          await synthCtx.resume();
          return micStream;
        },
      },
    });

    const mount = Reflect.get(window, "__mountWeeklyRecorder");
    if (typeof mount === "function") {
      mount({
        callId,
        csrfToken: "csrf-browser",
        uploaderOptions: { partSize: 16 * 1024 },
        onAddNote: () => {
          Reflect.set(window, "__noteClicks", (Number(Reflect.get(window, "__noteClicks")) || 0) + 1);
        },
      });
    }
    return synthCtx;
  });

  // Consent checkbox gates recording and import; 7-day expiry is shown.
  assert.match((await page.locator(".weekly-call-expiry").textContent()) ?? "", /7 days/);
  assert.equal(await page.getByTestId("reserve-recorder-btn").isDisabled(), true);
  assert.equal(await page.getByTestId("pick-file-btn").isDisabled(), true);

  await page.locator('input[type="checkbox"]').check();
  await page.getByTestId("reserve-recorder-btn").click();
  await page.getByTestId("record-screen-audio-btn").waitFor({ state: "visible" });
  await page.getByTestId("record-screen-audio-btn").click();

  await page.waitForFunction(
    () => document.querySelector("[data-capture-status]")?.getAttribute("data-capture-status") === "recording",
  );
  await page.getByTestId("meter-mic").waitFor({ state: "visible" });
  await page.getByTestId("meter-remote").waitFor({ state: "visible" });

  // The audio clock measures rendered time even when a source is silent.
  const audioStartedAt = await synthContext.evaluate((context) => context.currentTime);
  await page.waitForFunction(
    ({ context, startedAt }) => {
      const elapsed = document.querySelector('[data-testid="capture-elapsed"]')?.textContent?.trim();
      return Boolean(elapsed && elapsed !== "00:00" && context.currentTime - startedAt >= 1);
    },
    { context: synthContext, startedAt: audioStartedAt },
  );
  await page.getByTestId("stop-recording-btn").click();

  await page.waitForFunction(
    () => document.querySelector("[data-capture-status]")?.getAttribute("data-capture-status") === "sealed",
  );

  const bytes = server.reconstructed();
  assert.ok(bytes.byteLength > 0, "recorded media must be non-empty");
  assert.equal(server.completeBody?.byte_count, bytes.byteLength);
  assert.equal(server.completeBody?.content_sha256, sha256Hex(bytes));

  // Decode the recorded WebM bytes in Chromium AudioContext and confirm non-silent mixed audio.
  const analysis = await page.evaluate(
    async (raw: number[]) => {
      const buf = new Uint8Array(raw).buffer;
      const ctx = new AudioContext();
      try {
        const decoded = await ctx.decodeAudioData(buf.slice(0));
        const samples = decoded.getChannelData(0);
        let energy = 0;
        for (let i = 0; i < samples.length; i += 1) {
          const s = samples[i] ?? 0;
          energy += s * s;
        }
        const rms = Math.sqrt(energy / Math.max(1, samples.length));
        const n = Math.min(samples.length, 8192);
        const start = Math.floor(Math.max(0, samples.length - n) / 2);
        const windowed = new Float64Array(n);
        let windowSum = 0;
        for (let i = 0; i < n; i += 1) {
          const weight = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
          windowed[i] = (samples[start + i] ?? 0) * weight;
          windowSum += weight;
        }
        const goertzel = (targetHz: number) => {
          const omega = (2 * Math.PI * targetHz) / decoded.sampleRate;
          const coeff = 2 * Math.cos(omega);
          let q1 = 0;
          let q2 = 0;
          for (let i = 0; i < n; i += 1) {
            const q0 = coeff * q1 - q2 + (windowed[i] ?? 0);
            q2 = q1;
            q1 = q0;
          }
          return (4 * (q1 * q1 + q2 * q2 - q1 * q2 * coeff)) / windowSum ** 2;
        };
        return {
          duration: decoded.duration,
          sampleRate: decoded.sampleRate,
          rms,
          p440: goertzel(440),
          p880: goertzel(880),
          p660: goertzel(660),
        };
      } finally {
        await ctx.close();
      }
    },
    [...bytes],
  );

  const diagnostics = JSON.stringify(analysis);
  assert.ok(analysis.duration > 0.2, `Decoded recording must exceed 0.2 seconds. ${diagnostics}`);
  assert.ok(analysis.rms > 0.01, `Decoded recording must have audible signal. ${diagnostics}`);
  // Codec noise can exceed five times the reference bin while still being inaudible.
  const minTonePower = Math.max(0.01 ** 2, analysis.p660 * 5);
  assert.ok(analysis.p440 > minTonePower, `440 Hz mic tone must be present in mixed recording. ${diagnostics}`);
  assert.ok(analysis.p880 > minTonePower, `880 Hz call tone must be present in mixed recording. ${diagnostics}`);
});

test("reaches import or notes from mic denial, Safari/no display audio, stopped share, no codec, network loss, and tab close", async (t) => {
  // 1. Mic denial -> Mic missing -> Add note works.
  {
    const { page } = await openRecorderPage(t);
    await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 64;
      const ctx = new AudioContext();
      const dest = ctx.createMediaStreamDestination();
      const displayStream = new MediaStream([
        ...canvas.captureStream(5).getVideoTracks(),
        ...dest.stream.getAudioTracks(),
      ]);
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: {
          getDisplayMedia: async () => displayStream,
          getUserMedia: async () => {
            const err = new Error("Microphone denied");
            err.name = "NotAllowedError";
            throw err;
          },
        },
      });
      const mount = Reflect.get(window, "__mountWeeklyRecorder");
      if (typeof mount === "function") {
        mount({
          callId: "00000000-0000-4000-8000-000000000002",
          csrfToken: "csrf-browser",
          onAddNote: () => Reflect.set(window, "__noteClicks", (Number(Reflect.get(window, "__noteClicks")) || 0) + 1),
        });
      }
    });
    await page.locator('input[type="checkbox"]').check();
    await page.getByTestId("reserve-recorder-btn").click();
    await page.getByTestId("record-screen-audio-btn").click();
    await page.waitForFunction(
      () => document.querySelector("[data-capture-status]")?.getAttribute("data-capture-status") === "mic_missing",
    );
    assert.equal(await page.getByTestId("capture-status-label").textContent(), "Mic missing");
    assert.equal(await page.getByTestId("pick-file-btn").isDisabled(), false);
    await page.getByTestId("add-note-btn").click();
    assert.equal(await page.evaluate(() => Reflect.get(window, "__noteClicks")), 1);
  }

  // 2. Safari / no display audio -> Call audio missing -> offers Add call audio tab, import, and notes.
  {
    const { page } = await openRecorderPage(t);
    await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 64;
      const ctx = new AudioContext();
      const micDest = ctx.createMediaStreamDestination();
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: {
          // Video-only display stream simulates Safari / screen share without audio.
          getDisplayMedia: async () => canvas.captureStream(5),
          getUserMedia: async () => micDest.stream,
        },
      });
      const mount = Reflect.get(window, "__mountWeeklyRecorder");
      if (typeof mount === "function") {
        mount({
          callId: "00000000-0000-4000-8000-000000000003",
          csrfToken: "csrf-browser",
          onAddNote: () => Reflect.set(window, "__noteClicks", 1),
        });
      }
    });
    await page.locator('input[type="checkbox"]').check();
    await page.getByTestId("reserve-recorder-btn").click();
    await page.getByTestId("record-screen-audio-btn").click();
    await page.waitForFunction(
      () =>
        document.querySelector("[data-capture-status]")?.getAttribute("data-capture-status") === "call_audio_missing",
    );
    assert.equal(await page.getByTestId("capture-status-label").textContent(), "Call audio missing");
    await page.getByTestId("add-remote-audio-tab-btn").waitFor({ state: "visible" });
    await page.getByTestId("add-note-btn").click();
    assert.equal(await page.evaluate(() => Reflect.get(window, "__noteClicks")), 1);
  }

  // 3. Stopped share mid-recording + tab close (pagehide) cleanup.
  {
    const { page } = await openRecorderPage(t);
    await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 64;
      const ctx = new AudioContext();
      const remoteDest = ctx.createMediaStreamDestination();
      const micDest = ctx.createMediaStreamDestination();
      const videoTrack = canvas.captureStream(5).getVideoTracks()[0];
      const remoteTrack = remoteDest.stream.getAudioTracks()[0];
      const micTrack = micDest.stream.getAudioTracks()[0];
      if (!videoTrack || !remoteTrack || !micTrack) throw new Error("Missing tracks");
      Reflect.set(window, "__videoTrack", videoTrack);
      Reflect.set(window, "__micTrack", micTrack);
      const displayStream = new MediaStream([videoTrack, remoteTrack]);
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: {
          getDisplayMedia: async () => displayStream,
          getUserMedia: async () => new MediaStream([micTrack]),
        },
      });
      const mount = Reflect.get(window, "__mountWeeklyRecorder");
      if (typeof mount === "function") {
        mount({
          callId: "00000000-0000-4000-8000-000000000004",
          csrfToken: "csrf-browser",
          onAddNote: () => Reflect.set(window, "__noteClicks", 1),
        });
      }
    });
    await page.locator('input[type="checkbox"]').check();
    await page.getByTestId("reserve-recorder-btn").click();
    await page.getByTestId("record-screen-audio-btn").click();
    await page.waitForFunction(
      () => document.querySelector("[data-capture-status]")?.getAttribute("data-capture-status") === "recording",
    );
    await page.evaluate(() => {
      const track: unknown = Reflect.get(window, "__videoTrack");
      if (track instanceof MediaStreamTrack) {
        track.dispatchEvent(new Event("ended"));
      }
    });
    await page.waitForFunction(
      () => document.querySelector("[data-capture-status]")?.getAttribute("data-capture-status") === "incomplete",
    );
    assert.equal(
      await page.evaluate(() => {
        const track: unknown = Reflect.get(window, "__micTrack");
        return track instanceof MediaStreamTrack ? track.readyState : null;
      }),
      "ended",
    );
    await page.getByTestId("add-note-btn").click();
    assert.equal(await page.evaluate(() => Reflect.get(window, "__noteClicks")), 1);
  }

  // 4. Tab close (pagehide) stops live tracks cleanly.
  {
    const { page } = await openRecorderPage(t);
    await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 64;
      const ctx = new AudioContext();
      const remoteDest = ctx.createMediaStreamDestination();
      const micDest = ctx.createMediaStreamDestination();
      const videoTrack = canvas.captureStream(5).getVideoTracks()[0];
      const remoteTrack = remoteDest.stream.getAudioTracks()[0];
      const micTrack = micDest.stream.getAudioTracks()[0];
      if (!videoTrack || !remoteTrack || !micTrack) throw new Error("Missing tracks");
      Reflect.set(window, "__micTrack", micTrack);
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: {
          getDisplayMedia: async () => new MediaStream([videoTrack, remoteTrack]),
          getUserMedia: async () => new MediaStream([micTrack]),
        },
      });
      const mount = Reflect.get(window, "__mountWeeklyRecorder");
      if (typeof mount === "function") {
        mount({ callId: "00000000-0000-4000-8000-000000000005", csrfToken: "csrf-browser" });
      }
    });
    await page.locator('input[type="checkbox"]').check();
    await page.getByTestId("reserve-recorder-btn").click();
    await page.getByTestId("record-screen-audio-btn").click();
    await page.waitForFunction(
      () => document.querySelector("[data-capture-status]")?.getAttribute("data-capture-status") === "recording",
    );
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
    assert.equal(
      await page.evaluate(() => {
        const track: unknown = Reflect.get(window, "__micTrack");
        return track instanceof MediaStreamTrack ? track.readyState : null;
      }),
      "ended",
    );
  }

  // 5. No codec supported -> Capture unavailable -> reaches import and paste + notes.
  {
    const { page, server } = await openRecorderPage(t);
    await page.evaluate(() => {
      MediaRecorder.isTypeSupported = () => false;
      const mount = Reflect.get(window, "__mountWeeklyRecorder");
      if (typeof mount === "function") {
        mount({
          callId: "00000000-0000-4000-8000-000000000006",
          csrfToken: "csrf-browser",
          onAddNote: () => Reflect.set(window, "__noteClicks", 1),
        });
      }
    });
    await page.locator('input[type="checkbox"]').check();
    await page.getByTestId("reserve-recorder-btn").click();
    await page.getByTestId("record-screen-audio-btn").click();
    await page.waitForFunction(
      () => document.querySelector("[data-capture-status]")?.getAttribute("data-capture-status") === "unsupported",
    );
    assert.equal(await page.getByTestId("capture-status-label").textContent(), "Capture unavailable");

    // Paste plain transcript text directly from the unavailable state.
    await page.getByTestId("paste-transcript-input").fill("Joe: Client signed LOI for Clinic A.");
    await page.getByTestId("submit-paste-btn").click();
    await page.waitForFunction(
      () => document.querySelector("[data-capture-status]")?.getAttribute("data-capture-status") === "sealed",
    );
    assert.equal(server.textBodies.length, 1);
  }

  // 6. Network loss during file upload -> Incomplete with resume/discard + notes, plus callEnded import path.
  {
    const { page, server } = await openRecorderPage(t, { failParts: true });
    await page.evaluate(() => {
      const mount = Reflect.get(window, "__mountWeeklyRecorder");
      if (typeof mount === "function") {
        mount({
          callId: "00000000-0000-4000-8000-000000000007",
          csrfToken: "csrf-browser",
          callEnded: true,
          uploaderOptions: { partSize: 8 },
          onAddNote: () => Reflect.set(window, "__noteClicks", 1),
        });
      }
    });
    assert.equal(await page.getByTestId("reserve-recorder-btn").count(), 0, "ended call hides live recorder");
    await page.locator('input[type="checkbox"]').check();

    const webmBytes = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8]);
    await page.locator('input[type="file"]').first().setInputFiles({
      name: "late-call.webm",
      mimeType: "video/webm",
      buffer: webmBytes,
    });
    await page.waitForFunction(
      () => document.querySelector("[data-capture-status]")?.getAttribute("data-capture-status") === "incomplete",
    );
    await page.getByTestId("resume-file-btn").waitFor({ state: "visible" });
    await page.getByTestId("discard-upload-btn").waitFor({ state: "visible" });

    // Restore network and resume with the same file -> seals cleanly!
    server.failParts = false;
    await page.locator('input[type="file"]').nth(0).setInputFiles({
      name: "late-call.webm",
      mimeType: "video/webm",
      buffer: webmBytes,
    });
    await page.waitForFunction(
      () => document.querySelector("[data-capture-status]")?.getAttribute("data-capture-status") === "sealed",
    );
    assert.equal(Buffer.compare(Buffer.from(server.reconstructed()), webmBytes), 0);
  }
});

test("a file upload goes through the signed-in session's fetch", async (t) => {
  const { page, server } = await openRecorderPage(t);
  const sent: { path: string; session: string | undefined }[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/engine/weekly-calls/")) {
      sent.push({ path: pathname, session: request.headers()["x-example-session"] });
    }
  });
  await page.evaluate(() => {
    const mount = Reflect.get(window, "__mountWeeklyRecorder");
    if (typeof mount === "function") {
      mount({
        callId: "00000000-0000-4000-8000-000000000008",
        csrfToken: "csrf-browser",
        callEnded: true,
        uploaderOptions: {
          partSize: 8,
          fetchImpl: (path: string, init: RequestInit = {}) => {
            const headers = new Headers(init.headers);
            headers.set("x-example-session", "partner");
            return window.fetch(path, { ...init, headers });
          },
        },
      });
    }
  });
  await page.locator('input[type="checkbox"]').check();
  const webmBytes = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8]);
  await page.locator('input[type="file"]').first().setInputFiles({
    name: "session-call.webm",
    mimeType: "video/webm",
    buffer: webmBytes,
  });
  await page.waitForFunction(
    () => document.querySelector("[data-capture-status]")?.getAttribute("data-capture-status") === "sealed",
  );
  assert.ok(server.completeBody, "the upload completed");
  assert.ok(sent.some(({ path }) => path.endsWith("/complete")));
  assert.deepEqual(
    sent.filter(({ session }) => session !== "partner"),
    [],
  );
});
