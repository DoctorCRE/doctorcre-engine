type CaptureStatus =
  | "idle"
  | "checking"
  | "recording"
  | "mic_missing"
  | "call_audio_missing"
  | "uploading"
  | "incomplete"
  | "unsupported";

export type CaptureFailureReason =
  | "mic_denied"
  | "mic_missing"
  | "call_audio_missing"
  | "picker_cancelled"
  | "display_unsupported"
  | "codec_unsupported"
  | "track_ended"
  | "recorder_error"
  | "no_output"
  | "permission_lost";

type CaptureMeters = {
  mic: number;
  remote: number;
};

type CaptureSourceSummary = {
  displayLabel: string | null;
  remoteAudioLabel: string | null;
  micLabel: string | null;
  mimeType: string | null;
};

export type CaptureSnapshot = {
  status: CaptureStatus;
  reason: CaptureFailureReason | null;
  message: string | null;
  elapsedMs: number;
  meters: CaptureMeters;
  sources: CaptureSourceSummary;
  needsRemoteAudioTab: boolean;
};

export type CaptureTrack = {
  readonly kind: string;
  readonly label: string;
  readonly readyState: string;
  readonly muted: boolean;
  stop(): void;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
};

export type CaptureStream = {
  getTracks(): CaptureTrack[];
  getAudioTracks(): CaptureTrack[];
  getVideoTracks(): CaptureTrack[];
};

type CaptureAnalyser = {
  fftSize: number;
  getByteTimeDomainData(array: Uint8Array<ArrayBuffer>): void;
  disconnect(): void;
};

type CaptureAudioNode = {
  connect(destination: unknown): void;
  disconnect(): void;
};

type CaptureGainNode = CaptureAudioNode & {
  gain: { value: number };
};

export type CaptureAudioContext = {
  readonly state: string;
  createMediaStreamSource(stream: CaptureStream): CaptureAudioNode;
  createGain(): CaptureGainNode;
  createAnalyser(): CaptureAnalyser;
  createMediaStreamDestination(): { stream: CaptureStream };
  resume(): Promise<void>;
  close(): Promise<void>;
};

export type CaptureMediaRecorder = {
  readonly state: string;
  readonly mimeType: string;
  start(timeslice?: number): void;
  stop(): void;
  addEventListener(type: string, listener: (event: { data?: Blob }) => void): void;
  removeEventListener(type: string, listener: (event: { data?: Blob }) => void): void;
};

type CaptureMediaDevices = {
  getDisplayMedia?: (constraints: Record<string, unknown>) => Promise<CaptureStream>;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<CaptureStream>;
};

export type CaptureEnvironment = {
  mediaDevices: CaptureMediaDevices | null;
  isTypeSupported(mimeType: string): boolean;
  createMediaStream(tracks: CaptureTrack[]): CaptureStream;
  createAudioContext(): CaptureAudioContext;
  createMediaRecorder(stream: CaptureStream, mimeType: string): CaptureMediaRecorder;
  now(): number;
  pageHideTarget?: {
    addEventListener(type: string, listener: () => void): void;
    removeEventListener(type: string, listener: () => void): void;
  };
};

type CaptureStopResult =
  | { ok: true; mimeType: string; byteCount: number; elapsedMs: number }
  | { ok: false; reason: CaptureFailureReason; message: string };

export type WeeklyCaptureController = {
  snapshot(): CaptureSnapshot;
  selectPrimarySources(): Promise<CaptureSnapshot>;
  addRemoteAudioTab(): Promise<CaptureSnapshot>;
  stop(): Promise<CaptureStopResult>;
  dispose(): void;
};

const SUPPORTED_CAPTURE_MIME_TYPES = [
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm;codecs=opus",
  "video/webm",
  "video/mp4;codecs=avc1,mp4a.40.2",
  "video/mp4",
] as const;

export function pickSupportedMimeType(isTypeSupported: (mimeType: string) => boolean): string | null {
  return SUPPORTED_CAPTURE_MIME_TYPES.find((mime) => isTypeSupported(mime)) ?? null;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "";
}

function pickerFailure(error: unknown): Partial<CaptureSnapshot> {
  const name = errorName(error);
  const cancelled = name === "NotAllowedError" || name === "AbortError";
  return cancelled
    ? {
        status: "idle",
        reason: "picker_cancelled",
        message: "Screen sharing was cancelled. Try again, import a recording, or add notes.",
        needsRemoteAudioTab: false,
      }
    : {
        status: "unsupported",
        reason: "display_unsupported",
        message: "This browser does not support screen capture with audio. Import a recording or add notes.",
        needsRemoteAudioTab: false,
      };
}

function microphoneFailure(error: unknown): Partial<CaptureSnapshot> {
  const denied = errorName(error) === "NotAllowedError";
  return {
    status: "mic_missing",
    reason: denied ? "mic_denied" : "mic_missing",
    message: denied
      ? "Microphone access was denied. Allow the microphone, import a recording, or add notes."
      : "No microphone was found. Connect a microphone, import a recording, or add notes.",
    needsRemoteAudioTab: false,
  };
}

function isLiveTrack(track: CaptureTrack): boolean {
  return track.readyState === "live";
}

function stopStreamTracks(stream: CaptureStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

function computeMeterLevel(analyser: CaptureAnalyser, buffer: Uint8Array<ArrayBuffer>): number {
  analyser.getByteTimeDomainData(buffer);
  let sum = 0;
  // eslint-disable-next-line no-restricted-syntax -- Fixed-size 256-sample analyser buffer read once per meter tick.
  for (let i = 0; i < buffer.length; i += 1) {
    const sample = ((buffer[i] ?? 128) - 128) / 128;
    sum += sample * sample;
  }
  const rms = Math.sqrt(sum / Math.max(1, buffer.length));
  return Math.min(1, Math.round(rms * 400) / 100);
}

function createBrowserCaptureEnvironment(): CaptureEnvironment {
  const mediaDevices = typeof navigator !== "undefined" ? (navigator.mediaDevices ?? null) : null;
  const mediaDevicesAdapter: CaptureMediaDevices | null = mediaDevices
    ? {
        ...(typeof mediaDevices.getDisplayMedia === "function"
          ? {
              getDisplayMedia: (constraints: Record<string, unknown>) =>
                // DOM DisplayMediaStreamOptions omits Chrome's systemAudio hint property.
                mediaDevices.getDisplayMedia(constraints as DisplayMediaStreamOptions) as Promise<CaptureStream>,
            }
          : {}),
        ...(typeof mediaDevices.getUserMedia === "function"
          ? {
              getUserMedia: (constraints: MediaStreamConstraints) => mediaDevices.getUserMedia(constraints),
            }
          : {}),
      }
    : null;

  return {
    mediaDevices: mediaDevicesAdapter,
    isTypeSupported: (mimeType) =>
      typeof MediaRecorder !== "undefined" && typeof MediaRecorder.isTypeSupported === "function"
        ? MediaRecorder.isTypeSupported(mimeType)
        : false,
    createMediaStream: (tracks) =>
      // Runtime tracks from native MediaDevices are MediaStreamTrack instances.
      new MediaStream(tracks as MediaStreamTrack[]) as CaptureStream,
    createAudioContext: () =>
      // Browser AudioContext implements the minimal CaptureAudioContext surface.
      new AudioContext() as unknown as CaptureAudioContext,
    createMediaRecorder: (stream, mimeType) =>
      // Runtime stream from createMediaStream is a native MediaStream instance.
      new MediaRecorder(stream as MediaStream, { mimeType }) as unknown as CaptureMediaRecorder,
    now: () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
    ...(typeof window !== "undefined" ? { pageHideTarget: window } : {}),
  };
}

export function createWeeklyCapture(options: {
  env?: CaptureEnvironment;
  timesliceMs?: number;
  meterIntervalMs?: number;
  onData: (blob: Blob) => void;
  onStateChange?: (snapshot: CaptureSnapshot) => void;
  onIncomplete?: (reason: CaptureFailureReason, message: string) => void;
}): WeeklyCaptureController {
  const env = options.env ?? createBrowserCaptureEnvironment();
  const timesliceMs = options.timesliceMs ?? 1_000;
  const meterIntervalMs = options.meterIntervalMs ?? 150;

  let displayStream: CaptureStream | null = null;
  let remoteAudioStream: CaptureStream | null = null;
  let micStream: CaptureStream | null = null;
  let mixedStream: CaptureStream | null = null;
  let audioContext: CaptureAudioContext | null = null;
  let micAnalyser: CaptureAnalyser | null = null;
  let remoteAnalyser: CaptureAnalyser | null = null;
  let recorder: CaptureMediaRecorder | null = null;
  let meterTimer: ReturnType<typeof setInterval> | null = null;
  let startedAtMs: number | null = null;
  let receivedBytes = 0;
  let selectedMimeType: string | null = null;
  let stopping = false;
  let stopPromise: Promise<CaptureStopResult> | null = null;
  const cleanups: (() => void)[] = [];

  let state: CaptureSnapshot = {
    status: "idle",
    reason: null,
    message: null,
    elapsedMs: 0,
    meters: { mic: 0, remote: 0 },
    sources: { displayLabel: null, remoteAudioLabel: null, micLabel: null, mimeType: null },
    needsRemoteAudioTab: false,
  };

  const publish = (patch: Partial<CaptureSnapshot>): CaptureSnapshot => {
    state = { ...state, ...patch };
    options.onStateChange?.(state);
    return state;
  };

  const detachListeners = () => {
    for (const cleanup of cleanups.splice(0, cleanups.length)) {
      cleanup();
    }
  };

  const stopMeters = () => {
    if (meterTimer !== null) {
      clearInterval(meterTimer);
      meterTimer = null;
    }
  };

  const closeAudioGraph = () => {
    micAnalyser?.disconnect();
    remoteAnalyser?.disconnect();
    micAnalyser = null;
    remoteAnalyser = null;
    if (audioContext) {
      const ctx = audioContext;
      audioContext = null;
      if (ctx.state !== "closed") {
        void ctx.close().catch(() => undefined); // Best-effort teardown: the context is discarded either way.
      }
    }
  };

  const releaseAllMedia = () => {
    stopMeters();
    detachListeners();
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        // Best-effort teardown: the recorder is discarded either way.
      }
    }
    recorder = null;
    stopStreamTracks(mixedStream);
    stopStreamTracks(remoteAudioStream);
    stopStreamTracks(displayStream);
    stopStreamTracks(micStream);
    mixedStream = null;
    remoteAudioStream = null;
    displayStream = null;
    micStream = null;
    closeAudioGraph();
  };

  const failRecording = (reason: CaptureFailureReason, message: string) => {
    if (stopping) return;
    const elapsedMs = startedAtMs !== null ? Math.max(0, Math.round(env.now() - startedAtMs)) : state.elapsedMs;
    releaseAllMedia();
    startedAtMs = null;
    publish({
      status: "incomplete",
      reason,
      message,
      elapsedMs,
      meters: { mic: 0, remote: 0 },
      needsRemoteAudioTab: false,
    });
    options.onIncomplete?.(reason, message);
  };

  const watchTrack = (track: CaptureTrack, label: string) => {
    const onEnded = () => {
      failRecording("track_ended", `${label} ended before recording stopped. Import a file or add notes.`);
    };
    track.addEventListener("ended", onEnded);
    cleanups.push(() => track.removeEventListener("ended", onEnded));
  };

  const startMixedRecording = async (
    screenVideo: CaptureTrack,
    remoteAudio: CaptureTrack,
    micAudio: CaptureTrack,
    mimeType: string,
  ): Promise<CaptureSnapshot> => {
    const ctx = env.createAudioContext();
    audioContext = ctx;
    if (ctx.state === "suspended") {
      await ctx.resume();
    }

    const micSource = ctx.createMediaStreamSource(env.createMediaStream([micAudio]));
    const remoteSource = ctx.createMediaStreamSource(env.createMediaStream([remoteAudio]));
    const micGain = ctx.createGain();
    const remoteGain = ctx.createGain();
    micGain.gain.value = 1;
    remoteGain.gain.value = 1;
    micAnalyser = ctx.createAnalyser();
    remoteAnalyser = ctx.createAnalyser();
    micAnalyser.fftSize = 256;
    remoteAnalyser.fftSize = 256;

    // Mix into one MediaStreamDestination only; never connect to ctx.destination speakers.
    const destination = ctx.createMediaStreamDestination();
    micSource.connect(micGain);
    micGain.connect(micAnalyser);
    micGain.connect(destination);
    remoteSource.connect(remoteGain);
    remoteGain.connect(remoteAnalyser);
    remoteGain.connect(destination);

    const mixedAudioTracks = destination.stream.getAudioTracks();
    mixedStream = env.createMediaStream([screenVideo, ...mixedAudioTracks]);
    const rec = env.createMediaRecorder(mixedStream, mimeType);
    recorder = rec;
    receivedBytes = 0;
    selectedMimeType = mimeType;

    const onDataAvailable = (event: { data?: Blob }) => {
      const blob = event.data;
      if (blob && blob.size > 0) {
        receivedBytes += blob.size;
        options.onData(blob);
      }
    };
    const onRecorderError = () => {
      failRecording("recorder_error", "Recording stopped unexpectedly. Import a file or add notes.");
    };
    rec.addEventListener("dataavailable", onDataAvailable);
    rec.addEventListener("error", onRecorderError);
    cleanups.push(() => {
      rec.removeEventListener("dataavailable", onDataAvailable);
      rec.removeEventListener("error", onRecorderError);
    });

    watchTrack(screenVideo, "Screen share");
    watchTrack(remoteAudio, "Call audio");
    watchTrack(micAudio, "Microphone");

    if (env.pageHideTarget) {
      const target = env.pageHideTarget;
      const onPageHide = () => {
        releaseAllMedia();
      };
      target.addEventListener("pagehide", onPageHide);
      cleanups.push(() => target.removeEventListener("pagehide", onPageHide));
    }

    try {
      rec.start(timesliceMs);
    } catch {
      releaseAllMedia();
      return publish({
        status: "unsupported",
        reason: "codec_unsupported",
        message: "This browser could not start recording. Import a recording or add notes instead.",
        needsRemoteAudioTab: false,
      });
    }
    if (rec.state !== "recording") {
      releaseAllMedia();
      return publish({
        status: "unsupported",
        reason: "codec_unsupported",
        message: "This browser did not enter recording state. Import a recording or add notes instead.",
        needsRemoteAudioTab: false,
      });
    }

    startedAtMs = env.now();
    const micBuf = new Uint8Array(new ArrayBuffer(256));
    const remoteBuf = new Uint8Array(new ArrayBuffer(256));
    // eslint-disable-next-line no-restricted-syntax -- Meter timer owned by this capture session and cleared on stop or dispose.
    meterTimer = setInterval(() => {
      if (!micAnalyser || !remoteAnalyser || startedAtMs === null) return;
      publish({
        elapsedMs: Math.max(0, Math.round(env.now() - startedAtMs)),
        meters: {
          mic: micAudio.muted ? 0 : computeMeterLevel(micAnalyser, micBuf),
          remote: remoteAudio.muted ? 0 : computeMeterLevel(remoteAnalyser, remoteBuf),
        },
      });
    }, meterIntervalMs);

    return publish({
      status: "recording",
      reason: null,
      message: null,
      elapsedMs: 0,
      meters: { mic: 0, remote: 0 },
      sources: {
        displayLabel: screenVideo.label || "Shared screen",
        remoteAudioLabel: remoteAudio.label || "Call audio",
        micLabel: micAudio.label || "Microphone",
        mimeType,
      },
      needsRemoteAudioTab: false,
    });
  };

  return {
    snapshot: () => state,

    async selectPrimarySources(): Promise<CaptureSnapshot> {
      const mimeType = pickSupportedMimeType(env.isTypeSupported);
      if (!mimeType) {
        return publish({
          status: "unsupported",
          reason: "codec_unsupported",
          message: "No supported recording format is available in this browser. Import a file or add notes.",
          needsRemoteAudioTab: false,
        });
      }
      if (!env.mediaDevices?.getDisplayMedia || !env.mediaDevices?.getUserMedia) {
        return publish({
          status: "unsupported",
          reason: "display_unsupported",
          message: "Screen and audio capture is unavailable here. Import a recording or add notes.",
          needsRemoteAudioTab: false,
        });
      }

      releaseAllMedia();
      selectedMimeType = mimeType;
      publish({
        status: "checking",
        reason: null,
        message: "Choose the screen or call tab with audio, then allow your microphone.",
        needsRemoteAudioTab: false,
      });

      // Invoke getDisplayMedia directly from the user gesture without awaiting any server round trip.
      try {
        displayStream = await env.mediaDevices.getDisplayMedia({
          video: true,
          audio: true,
          systemAudio: "include",
        });
      } catch (error) {
        return publish(pickerFailure(error));
      }

      const videoTrack = displayStream.getVideoTracks().find(isLiveTrack);
      if (!videoTrack) {
        releaseAllMedia();
        return publish({
          status: "unsupported",
          reason: "display_unsupported",
          message: "No active screen track was returned. Try again, import a recording, or add notes.",
          needsRemoteAudioTab: false,
        });
      }

      try {
        micStream = await env.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
        });
      } catch (error) {
        releaseAllMedia();
        return publish(microphoneFailure(error));
      }

      const micTrack = micStream.getAudioTracks().find(isLiveTrack);
      if (!micTrack) {
        releaseAllMedia();
        return publish({
          status: "mic_missing",
          reason: "mic_missing",
          message: "Microphone track is unavailable. Try again, import a recording, or add notes.",
          needsRemoteAudioTab: false,
        });
      }

      const remoteAudioTrack = displayStream.getAudioTracks().find(isLiveTrack);
      if (!remoteAudioTrack) {
        return publish({
          status: "call_audio_missing",
          reason: "call_audio_missing",
          message:
            "No call audio was shared. Pick the meeting tab with audio, share a tab with audio, import a file, or add notes.",
          sources: {
            displayLabel: videoTrack.label || "Shared screen",
            remoteAudioLabel: null,
            micLabel: micTrack.label || "Microphone",
            mimeType,
          },
          needsRemoteAudioTab: true,
        });
      }

      return startMixedRecording(videoTrack, remoteAudioTrack, micTrack, mimeType);
    },

    async addRemoteAudioTab(): Promise<CaptureSnapshot> {
      const mimeType = selectedMimeType ?? pickSupportedMimeType(env.isTypeSupported);
      const screenVideo = displayStream?.getVideoTracks().find(isLiveTrack);
      const micTrack = micStream?.getAudioTracks().find(isLiveTrack);
      if (!mimeType || !screenVideo || !micTrack || !env.mediaDevices?.getDisplayMedia) {
        releaseAllMedia();
        return publish({
          status: "call_audio_missing",
          reason: "call_audio_missing",
          message: "Start screen selection again, or import a recording or add notes.",
          needsRemoteAudioTab: false,
        });
      }

      // Discard any prior extra remote stream so exactly one remote source is ever used.
      stopStreamTracks(remoteAudioStream);
      remoteAudioStream = null;

      let tabStream: CaptureStream;
      try {
        tabStream = await env.mediaDevices.getDisplayMedia({
          video: true,
          audio: true,
          systemAudio: "include",
        });
      } catch {
        return publish({
          status: "call_audio_missing",
          reason: "call_audio_missing",
          message: "Call audio tab was not shared. Try again, import a recording, or add notes.",
          needsRemoteAudioTab: true,
        });
      }

      // Discard the second video track immediately; keep only the first screen video and one remote audio source.
      for (const extraVideo of tabStream.getVideoTracks()) {
        extraVideo.stop();
      }
      const remoteAudio = tabStream.getAudioTracks().find(isLiveTrack);
      if (!remoteAudio) {
        stopStreamTracks(tabStream);
        return publish({
          status: "call_audio_missing",
          reason: "call_audio_missing",
          message: "That tab did not include call audio. Share a tab with audio, import a recording, or add notes.",
          needsRemoteAudioTab: true,
        });
      }

      remoteAudioStream = tabStream;
      return startMixedRecording(screenVideo, remoteAudio, micTrack, mimeType);
    },

    stop(): Promise<CaptureStopResult> {
      if (stopPromise) return stopPromise;
      const activeRecorder = recorder;
      const mimeType = selectedMimeType ?? activeRecorder?.mimeType ?? "video/webm";
      if (!activeRecorder || activeRecorder.state === "inactive") {
        releaseAllMedia();
        return Promise.resolve({
          ok: false,
          reason: "no_output",
          message: "No active recording was running.",
        });
      }

      stopping = true;
      const elapsedMs = startedAtMs !== null ? Math.max(0, Math.round(env.now() - startedAtMs)) : state.elapsedMs;
      stopPromise = new Promise<CaptureStopResult>((resolve) => {
        let settled = false;
        // eslint-disable-next-line no-restricted-syntax -- Single 5-second stop deadline cleared when MediaRecorder fires stop.
        const timer = setTimeout(() => finish(), 5_000);
        const onStop = () => finish();
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          activeRecorder.removeEventListener("stop", onStop);
          const total = receivedBytes;
          releaseAllMedia();
          startedAtMs = null;
          stopping = false;
          stopPromise = null;
          if (total <= 0) {
            const message = "No audio or video bytes were produced. Import a recording or add notes.";
            publish({
              status: "incomplete",
              reason: "no_output",
              message,
              elapsedMs,
              meters: { mic: 0, remote: 0 },
              needsRemoteAudioTab: false,
            });
            resolve({ ok: false, reason: "no_output", message });
            return;
          }
          publish({
            status: "uploading",
            reason: null,
            message: null,
            elapsedMs,
            meters: { mic: 0, remote: 0 },
            needsRemoteAudioTab: false,
          });
          resolve({ ok: true, mimeType, byteCount: total, elapsedMs });
        };

        activeRecorder.addEventListener("stop", onStop);
        try {
          activeRecorder.stop();
        } catch {
          finish();
        }
      });
      return stopPromise;
    },

    dispose(): void {
      stopping = true;
      releaseAllMedia();
      startedAtMs = null;
      stopping = false;
    },
  };
}
