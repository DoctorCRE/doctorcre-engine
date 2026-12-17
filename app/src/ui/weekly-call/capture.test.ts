import assert from "node:assert/strict";
import test from "node:test";
import {
  type CaptureAudioContext,
  type CaptureEnvironment,
  type CaptureMediaRecorder,
  type CaptureSnapshot,
  type CaptureStream,
  type CaptureTrack,
  createWeeklyCapture,
  pickSupportedMimeType,
} from "./capture.ts";

class FakeTrack implements CaptureTrack {
  readonly kind: "audio" | "video";
  readonly label: string;
  readyState: "live" | "ended" = "live";
  muted = false;
  stopped = false;
  private readonly listeners = new Map<string, Set<() => void>>();

  constructor(kind: "audio" | "video", label: string) {
    this.kind = kind;
    this.label = label;
  }

  stop(): void {
    this.stopped = true;
    this.readyState = "ended";
  }

  addEventListener(type: string, listener: () => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }

  emit(type: string): void {
    if (type === "ended") this.readyState = "ended";
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener();
    }
  }
}

class FakeStream implements CaptureStream {
  private readonly tracks: CaptureTrack[];

  constructor(tracks: CaptureTrack[]) {
    this.tracks = [...tracks];
  }

  getTracks(): CaptureTrack[] {
    return [...this.tracks];
  }

  getAudioTracks(): CaptureTrack[] {
    return this.tracks.filter((track) => track.kind === "audio");
  }

  getVideoTracks(): CaptureTrack[] {
    return this.tracks.filter((track) => track.kind === "video");
  }
}

class FakeAudioContext implements CaptureAudioContext {
  state: "running" | "suspended" | "closed" = "running";
  connectedToDestination = false;
  readonly mixedTrack = new FakeTrack("audio", "Mixed audio");
  readonly mixedStream = new FakeStream([this.mixedTrack]);
  readonly destination = { isSpeakerDestination: true };
  readonly sources: CaptureStream[] = [];
  closed = false;

  createMediaStreamSource(stream: CaptureStream) {
    this.sources.push(stream);
    return {
      connect: (node: unknown) => {
        if (node === this.destination) this.connectedToDestination = true;
      },
      disconnect: () => {},
    };
  }

  createGain() {
    return {
      gain: { value: 1 },
      connect: (node: unknown) => {
        if (node === this.destination) this.connectedToDestination = true;
      },
      disconnect: () => {},
    };
  }

  createAnalyser() {
    return {
      fftSize: 256,
      getByteTimeDomainData(array: Uint8Array) {
        array.fill(160);
      },
      disconnect: () => {},
    };
  }

  createMediaStreamDestination() {
    return { stream: this.mixedStream };
  }

  async resume(): Promise<void> {
    this.state = "running";
  }

  async close(): Promise<void> {
    this.closed = true;
    this.state = "closed";
  }
}

class FakeRecorder implements CaptureMediaRecorder {
  state: "inactive" | "recording" | "paused" = "inactive";
  readonly mimeType: string;
  readonly stream: CaptureStream;
  private readonly listeners = new Map<string, Set<(event: { data?: Blob }) => void>>();
  emitOnStop: Blob | null = new Blob([new Uint8Array([1, 2, 3, 4])]);
  failOnStart = false;

  constructor(stream: CaptureStream, mimeType: string) {
    this.stream = stream;
    this.mimeType = mimeType;
  }

  start(): void {
    if (this.failOnStart) throw new Error("Recorder failed to start");
    this.state = "recording";
  }

  stop(): void {
    if (this.state === "inactive") return;
    this.state = "inactive";
    if (this.emitOnStop) {
      for (const listener of [...(this.listeners.get("dataavailable") ?? [])]) {
        listener({ data: this.emitOnStop });
      }
    }
    for (const listener of [...(this.listeners.get("stop") ?? [])]) {
      listener({});
    }
  }

  addEventListener(type: string, listener: (event: { data?: Blob }) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (event: { data?: Blob }) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  emitData(blob: Blob): void {
    for (const listener of [...(this.listeners.get("dataavailable") ?? [])]) {
      listener({ data: blob });
    }
  }

  emitError(): void {
    for (const listener of [...(this.listeners.get("error") ?? [])]) {
      listener({});
    }
  }
}

function makeEnv(options: {
  displayStreams?: (FakeStream | Error)[];
  micStream?: FakeStream | Error;
  supportedTypes?: string[];
  now?: () => number;
}) {
  const displayQueue = [...(options.displayStreams ?? [])];
  const audioContexts: FakeAudioContext[] = [];
  const recorders: FakeRecorder[] = [];
  const supported = new Set(options.supportedTypes ?? ["video/webm;codecs=vp8,opus"]);
  let clock = 1000;

  const env: CaptureEnvironment = {
    mediaDevices: {
      async getDisplayMedia() {
        const next = displayQueue.shift();
        if (next instanceof Error) throw next;
        if (!next) throw new Error("No display stream configured");
        return next;
      },
      async getUserMedia() {
        if (options.micStream instanceof Error) throw options.micStream;
        if (!options.micStream) throw new Error("No mic stream configured");
        return options.micStream;
      },
    },
    isTypeSupported: (mime) => supported.has(mime),
    createMediaStream: (tracks) => new FakeStream(tracks),
    createAudioContext: () => {
      const ctx = new FakeAudioContext();
      audioContexts.push(ctx);
      return ctx;
    },
    createMediaRecorder: (stream, mimeType) => {
      const recorder = new FakeRecorder(stream, mimeType);
      recorders.push(recorder);
      return recorder;
    },
    now: options.now ?? (() => clock),
  };

  return {
    env,
    audioContexts,
    recorders,
    advance(ms: number) {
      clock += ms;
    },
  };
}

test("pickSupportedMimeType chooses WebM/Opus or MP4/AAC in priority order and returns null when unsupported", () => {
  assert.equal(
    pickSupportedMimeType(() => false),
    null,
  );
  assert.equal(
    pickSupportedMimeType((mime) => mime === "video/mp4;codecs=avc1,mp4a.40.2"),
    "video/mp4;codecs=avc1,mp4a.40.2",
  );
  assert.equal(
    pickSupportedMimeType((mime) => mime.startsWith("video/webm")),
    "video/webm;codecs=vp9,opus",
  );
});

test("mixes mic and remote call audio without speaker monitoring and stops all tracks on exit", async () => {
  const displayVideo = new FakeTrack("video", "Call Window");
  const displayAudio = new FakeTrack("audio", "Call Tab Audio");
  const micAudio = new FakeTrack("audio", "USB Mic");
  const harness = makeEnv({
    displayStreams: [new FakeStream([displayVideo, displayAudio])],
    micStream: new FakeStream([micAudio]),
  });

  const chunks: Blob[] = [];
  const snapshots: CaptureSnapshot[] = [];
  const capture = createWeeklyCapture({
    env: harness.env,
    onData: (blob) => chunks.push(blob),
    onStateChange: (snapshot) => snapshots.push(snapshot),
  });

  const started = await capture.selectPrimarySources();
  assert.equal(started.status, "recording");
  assert.equal(harness.audioContexts.length, 1);
  assert.equal(harness.audioContexts[0]?.connectedToDestination, false, "must never monitor through speakers");
  assert.equal(harness.audioContexts[0]?.sources.length, 2, "must mix both mic and remote audio");
  assert.equal(harness.recorders[0]?.stream.getVideoTracks().length, 1);
  assert.equal(harness.recorders[0]?.stream.getAudioTracks().length, 1);

  harness.advance(2_500);
  harness.recorders[0]?.emitData(new Blob([new Uint8Array([9, 8, 7])]));

  const stopped = await capture.stop();
  assert.equal(stopped.ok, true);
  if (stopped.ok) {
    assert.equal(stopped.elapsedMs, 2_500);
    assert.equal(stopped.byteCount, 7);
  }
  assert.equal(chunks.length, 2);
  assert.equal(displayVideo.stopped, true);
  assert.equal(displayAudio.stopped, true);
  assert.equal(micAudio.stopped, true);
  assert.equal(displayVideo.listenerCount("ended"), 0);
  assert.equal(harness.audioContexts[0]?.closed, true);
  assert.equal(snapshots.at(-1)?.status, "uploading");
});

test("handles missing display audio with a second explicit tab picker that discards the second video track", async () => {
  const primaryVideo = new FakeTrack("video", "Pipeline Screen");
  const tabVideo = new FakeTrack("video", "Meeting Tab Video");
  const tabAudio = new FakeTrack("audio", "Meeting Tab Audio");
  const micAudio = new FakeTrack("audio", "Mic");
  const harness = makeEnv({
    displayStreams: [new FakeStream([primaryVideo]), new FakeStream([tabVideo, tabAudio])],
    micStream: new FakeStream([micAudio]),
  });

  const capture = createWeeklyCapture({
    env: harness.env,
    onData: () => {},
  });

  const first = await capture.selectPrimarySources();
  assert.equal(first.status, "call_audio_missing");
  assert.equal(first.needsRemoteAudioTab, true);
  assert.equal(primaryVideo.stopped, false, "primary screen kept for second click");

  const second = await capture.addRemoteAudioTab();
  assert.equal(second.status, "recording");
  assert.equal(tabVideo.stopped, true, "second stream video must be discarded immediately");
  assert.equal(tabAudio.stopped, false);
  assert.equal(harness.recorders[0]?.stream.getVideoTracks()[0], primaryVideo);

  capture.dispose();
  assert.equal(primaryVideo.stopped, true);
  assert.equal(tabAudio.stopped, true);
  assert.equal(micAudio.stopped, true);
});

test("distinguishes mic denial, codec unavailability, and mid-recording ended share with full cleanup", async () => {
  const displayVideo = new FakeTrack("video", "Screen");
  const displayAudio = new FakeTrack("audio", "Call Audio");
  const deniedError = new Error("Permission denied");
  deniedError.name = "NotAllowedError";
  const micDeniedHarness = makeEnv({
    displayStreams: [new FakeStream([displayVideo, displayAudio])],
    micStream: deniedError,
  });

  const deniedCapture = createWeeklyCapture({ env: micDeniedHarness.env, onData: () => {} });
  const denied = await deniedCapture.selectPrimarySources();
  assert.equal(denied.status, "mic_missing");
  assert.equal(denied.reason, "mic_denied");
  assert.equal(displayVideo.stopped, true);
  assert.equal(displayAudio.stopped, true);

  const noCodecHarness = makeEnv({ supportedTypes: [] });
  const noCodec = createWeeklyCapture({ env: noCodecHarness.env, onData: () => {} });
  const unsupported = await noCodec.selectPrimarySources();
  assert.equal(unsupported.status, "unsupported");
  assert.equal(unsupported.reason, "codec_unsupported");

  // Ended share mid-recording transitions to incomplete and cleans up without auto-restarting.
  const shareVideo = new FakeTrack("video", "Screen");
  const shareAudio = new FakeTrack("audio", "Call");
  const mic = new FakeTrack("audio", "Mic");
  const endedHarness = makeEnv({
    displayStreams: [new FakeStream([shareVideo, shareAudio])],
    micStream: new FakeStream([mic]),
  });
  let incompleteReason: string | null = null;
  const endedCapture = createWeeklyCapture({
    env: endedHarness.env,
    onData: () => {},
    onIncomplete: (reason) => {
      incompleteReason = reason;
    },
  });
  assert.equal((await endedCapture.selectPrimarySources()).status, "recording");
  shareVideo.emit("ended");
  assert.equal(endedCapture.snapshot().status, "incomplete");
  assert.equal(incompleteReason, "track_ended");
  assert.equal(mic.stopped, true);
  assert.equal(endedHarness.audioContexts[0]?.closed, true);
});
