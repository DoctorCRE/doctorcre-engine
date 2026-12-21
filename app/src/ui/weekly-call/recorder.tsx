import { type ClipboardEvent, type DragEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import {
  type CaptureEnvironment,
  type CaptureSnapshot,
  createWeeklyCapture,
  type WeeklyCaptureController,
} from "./capture.ts";
import {
  createWeeklyUploader,
  extractClipboardInput,
  RecordingCommandError,
  type UploadProgress,
  validateSelectedFile,
  validateTextContent,
  WEEKLY_RETENTION_DAYS,
  type WeeklyUploader,
  type WeeklyUploaderOptions,
} from "./upload.ts";

export type RecorderUiStatus =
  | "idle"
  | "reserved"
  | "checking"
  | "recording"
  | "mic_missing"
  | "call_audio_missing"
  | "uploading"
  | "incomplete"
  | "sealed"
  | "unsupported";

export type WeeklyCallRecorderProps = {
  callId: string;
  csrfToken: string;
  callEnded?: boolean;
  captureEnv?: CaptureEnvironment;
  uploaderOptions?: Partial<WeeklyUploaderOptions>;
  probeDuration?: (file: File) => Promise<number | null>;
  heartbeatMs?: number;
  onSealed?: (result: {
    inputId: string;
    status: string;
    duplicate?: boolean;
    extractionWorkId?: string | null;
  }) => void;
  onAddNote?: () => void;
  onStatusChange?: (status: RecorderUiStatus) => void;
  onCaptureActiveChange?: (active: boolean) => void;
};

const STATUS_LABELS: Record<RecorderUiStatus, string> = {
  idle: "Ready",
  reserved: "Recorder reserved",
  checking: "Checking sources",
  recording: "Recording",
  mic_missing: "Mic missing",
  call_audio_missing: "Call audio missing",
  uploading: "Uploading",
  incomplete: "Incomplete",
  sealed: "Uploaded",
  unsupported: "Capture unavailable",
};

type RecorderReport = "stop" | "incomplete";

const MAX_HEARTBEAT_FAILURES = 3;
const MAX_RENEW_TIMEOUT_MS = 8_000;
const STOP_RECORDING_BEFORE_IMPORT_MESSAGE = "Stop recording before importing a file.";

function renewTimeoutMs(heartbeatMs: number): number {
  return Math.max(1, Math.min(MAX_RENEW_TIMEOUT_MS, heartbeatMs));
}

function nextHeartbeatDelayMs(heartbeatMs: number, failures: number): number {
  if (failures <= 0) return heartbeatMs;
  if (failures === 1) return Math.max(1, Math.min(3_000, Math.floor(heartbeatMs / 5)));
  return Math.max(1, Math.min(5_000, Math.floor(heartbeatMs / 3)));
}

function isLiveCaptureStatus(status: CaptureSnapshot["status"]): boolean {
  return status === "checking" || status === "recording" || status === "uploading";
}

function isTransientHeartbeatError(error: unknown): boolean {
  const status =
    error instanceof RecordingCommandError
      ? error.status
      : typeof error === "object" && error !== null && "status" in error && typeof error.status === "number"
        ? error.status
        : null;
  if (status === null) return true;
  return status >= 500 || status === 408 || status === 429;
}

function reportRecording(uploader: WeeklyUploader, callId: string, inputId: string, action: RecorderReport) {
  return uploader.sendRecordingCommand(callId, inputId, action).catch(() => undefined); // Best-effort: the Engine also derives interruption from the expired recorder reservation.
}

function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1_000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function RecordControls({
  status,
  consentConfirmed,
  busy,
  activeInputId,
  needsRemoteAudioTab,
  onReserve,
  onStartSources,
  onAddRemoteAudioTab,
  onStop,
}: {
  readonly status: RecorderUiStatus;
  readonly consentConfirmed: boolean;
  readonly busy: boolean;
  readonly activeInputId: string | null;
  readonly needsRemoteAudioTab: boolean;
  readonly onReserve: () => void;
  readonly onStartSources: () => void;
  readonly onAddRemoteAudioTab: () => void;
  readonly onStop: () => void;
}) {
  return (
    <div className="weekly-call-record-controls">
      {status !== "reserved" && status !== "recording" && status !== "checking" && status !== "uploading" ? (
        <button
          type="button"
          disabled={!consentConfirmed || busy}
          onClick={onReserve}
          data-testid="reserve-recorder-btn"
        >
          Prepare recording
        </button>
      ) : null}

      {status === "reserved" || status === "mic_missing" || status === "call_audio_missing" ? (
        <button
          type="button"
          disabled={!consentConfirmed || !activeInputId || busy}
          onClick={onStartSources}
          data-testid="record-screen-audio-btn"
        >
          Record screen and audio
        </button>
      ) : null}

      {needsRemoteAudioTab && activeInputId ? (
        <button type="button" disabled={busy} onClick={onAddRemoteAudioTab} data-testid="add-remote-audio-tab-btn">
          Add call audio tab
        </button>
      ) : null}

      {status === "recording" ? (
        <button type="button" onClick={onStop} disabled={busy} data-testid="stop-recording-btn">
          Stop recording
        </button>
      ) : null}
    </div>
  );
}

function CaptureMeters({ capture }: { readonly capture: CaptureSnapshot }) {
  return (
    <div className="weekly-call-meters" data-testid="capture-meters">
      <div>
        <span>Screen: {capture.sources.displayLabel ?? "Shared screen"}</span>
      </div>
      <label>
        Mic ({capture.sources.micLabel ?? "Microphone"})
        <meter min={0} max={1} value={capture.meters.mic} data-testid="meter-mic" />
      </label>
      <label>
        Call audio ({capture.sources.remoteAudioLabel ?? "Call audio"})
        <meter min={0} max={1} value={capture.meters.remote} data-testid="meter-remote" />
      </label>
    </div>
  );
}

function ImportControls({
  consentConfirmed,
  busy,
  liveCaptureActive,
  pasteDraft,
  onPasteDraftChange,
  onImportFile,
  onImportText,
  onPaste,
  onDrop,
}: {
  readonly consentConfirmed: boolean;
  readonly busy: boolean;
  readonly liveCaptureActive: boolean;
  readonly pasteDraft: string;
  readonly onPasteDraftChange: (text: string) => void;
  readonly onImportFile: (file: File) => void;
  readonly onImportText: () => void;
  readonly onPaste: (event: ClipboardEvent<HTMLElement>) => void;
  readonly onDrop: (event: DragEvent<HTMLElement>) => void;
}) {
  const pickerId = useId();
  const pasteId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const fileDisabled = !consentConfirmed || busy || liveCaptureActive;

  return (
    <section
      className="weekly-call-import"
      aria-label="Add recording or transcript"
      data-drag-active={dragActive ? "true" : "false"}
      data-testid="import-dropzone"
      onDragOver={(event) => {
        event.preventDefault();
        if (!liveCaptureActive) setDragActive(true);
      }}
      onDragLeave={() => setDragActive(false)}
      onDrop={(event) => {
        setDragActive(false);
        onDrop(event);
      }}
    >
      <h3>Add recording or transcript</h3>
      <p>Drop a recording or transcript file (.webm, .mp4, .m4a, .mp3, .wav, .txt, .vtt, .srt), or paste text.</p>
      <div>
        <button
          type="button"
          disabled={fileDisabled}
          title={liveCaptureActive ? STOP_RECORDING_BEFORE_IMPORT_MESSAGE : undefined}
          onClick={() => fileInputRef.current?.click()}
          data-testid="pick-file-btn"
        >
          Add recording or transcript
        </button>
        <input
          ref={fileInputRef}
          id={pickerId}
          type="file"
          hidden
          disabled={fileDisabled}
          accept="audio/*,video/*,.webm,.mp4,.m4a,.mp3,.wav,.ogg,.txt,.vtt,.srt"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) onImportFile(file);
          }}
        />
      </div>
      <label htmlFor={pasteId}>Paste transcript text</label>
      <textarea
        id={pasteId}
        rows={3}
        value={pasteDraft}
        disabled={!consentConfirmed || busy}
        placeholder="Paste plain text, VTT, or SRT transcript"
        onChange={(event) => onPasteDraftChange(event.currentTarget.value)}
        onPaste={onPaste}
        data-testid="paste-transcript-input"
      />
      <button
        type="button"
        disabled={!consentConfirmed || busy || !pasteDraft.trim()}
        onClick={onImportText}
        data-testid="submit-paste-btn"
      >
        Import pasted text
      </button>
    </section>
  );
}

export function WeeklyCallRecorder({
  callId,
  csrfToken,
  callEnded = false,
  captureEnv,
  uploaderOptions,
  probeDuration,
  heartbeatMs = 15_000,
  onSealed,
  onAddNote,
  onStatusChange,
  onCaptureActiveChange,
}: WeeklyCallRecorderProps) {
  const consentId = useId();
  const resumePickerId = useId();

  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [status, setStatus] = useState<RecorderUiStatus>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [captureState, setCaptureState] = useState<CaptureSnapshot | null>(null);
  const [progress, setProgress] = useState<UploadProgress>({
    uploadedBytes: 0,
    queuedBytes: 0,
    uploadedParts: 0,
    inFlight: 0,
  });
  const [activeInputId, setActiveInputId] = useState<string | null>(null);
  const [busy, setBusyState] = useState(false);
  const [liveCaptureActive, setLiveCaptureActiveState] = useState(false);
  const [heartbeatDelayed, setHeartbeatDelayed] = useState(false);
  const [pasteDraft, setPasteDraft] = useState("");

  const captureRef = useRef<WeeklyCaptureController | null>(null);
  const uploaderRef = useRef<WeeklyUploader | null>(null);
  const heartbeatRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heartbeatAttemptTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heartbeatAbortRef = useRef<AbortController | null>(null);
  const heartbeatTokenRef = useRef(0);
  const heartbeatFailuresRef = useRef(0);
  const busyRef = useRef(false);
  const liveCaptureActiveRef = useRef(false);
  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;
  const onCaptureActiveChangeRef = useRef(onCaptureActiveChange);
  onCaptureActiveChangeRef.current = onCaptureActiveChange;
  const appendChainRef = useRef<Promise<void>>(Promise.resolve());
  const resumeInputRef = useRef<HTMLInputElement | null>(null);

  const setUiStatus = (next: RecorderUiStatus, nextMessage: string | null = null) => {
    setStatus(next);
    setMessage(nextMessage);
    onStatusChangeRef.current?.(next);
  };

  const setBusy = useCallback((next: boolean) => {
    busyRef.current = next;
    setBusyState(next);
  }, []);

  const setLiveCaptureActive = useCallback((next: boolean) => {
    if (liveCaptureActiveRef.current === next) return;
    liveCaptureActiveRef.current = next;
    setLiveCaptureActiveState(next);
    onCaptureActiveChangeRef.current?.(next);
  }, []);

  const setImportStatus = (next: RecorderUiStatus, nextMessage: string | null = null) => {
    if (liveCaptureActiveRef.current) {
      setMessage(nextMessage);
      return;
    }
    setUiStatus(next, nextMessage);
  };

  const clearHeartbeatResources = useCallback(() => {
    heartbeatTokenRef.current += 1;
    heartbeatFailuresRef.current = 0;
    if (heartbeatRef.current !== null) {
      clearTimeout(heartbeatRef.current);
      heartbeatRef.current = null;
    }
    if (heartbeatAttemptTimerRef.current !== null) {
      clearTimeout(heartbeatAttemptTimerRef.current);
      heartbeatAttemptTimerRef.current = null;
    }
    if (heartbeatAbortRef.current !== null) {
      heartbeatAbortRef.current.abort();
      heartbeatAbortRef.current = null;
    }
  }, []);

  const stopHeartbeat = () => {
    clearHeartbeatResources();
    setHeartbeatDelayed(false);
  };

  const getUploader = (): WeeklyUploader => {
    if (!uploaderRef.current) {
      uploaderRef.current = createWeeklyUploader({
        ...uploaderOptions,
        csrfToken,
        onProgress: setProgress,
      });
    }
    return uploaderRef.current;
  };

  const finishRecordingUpload = async (inputId: string) => {
    stopHeartbeat();
    setBusy(true);
    setLiveCaptureActive(true);
    setUiStatus("uploading", "Finishing upload…");
    try {
      const capture = captureRef.current;
      const stopped = capture ? await capture.stop() : null;
      await appendChainRef.current;
      const uploader = getUploader();
      await reportRecording(uploader, callId, inputId, "stop");
      if (stopped && !stopped.ok) {
        await reportRecording(uploader, callId, inputId, "incomplete");
        setUiStatus("incomplete", stopped.message);
        return;
      }
      const completed = await uploader.flushAndComplete();
      setActiveInputId(null);
      setUiStatus(
        "sealed",
        completed.duplicate
          ? "This recording was already added to this call."
          : "Recording uploaded for transcription.",
      );
      onSealed?.({
        inputId: completed.input_id,
        status: completed.status,
        ...(completed.duplicate !== undefined ? { duplicate: completed.duplicate } : {}),
        ...(completed.extraction_work_id !== undefined ? { extractionWorkId: completed.extraction_work_id } : {}),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Upload interrupted before completion.";
      await reportRecording(getUploader(), callId, inputId, "incomplete");
      setUiStatus("incomplete", reason);
    } finally {
      setLiveCaptureActive(false);
      setBusy(false);
    }
  };

  const scheduleHeartbeat = (inputId: string, token: number, delayMs: number) => {
    // eslint-disable-next-line no-restricted-syntax -- Self-scheduled recording lease heartbeat cleared on stop or unmount.
    heartbeatRef.current = setTimeout(() => {
      heartbeatRef.current = null;
      if (token !== heartbeatTokenRef.current) return;
      const attemptAbort = new AbortController();
      heartbeatAbortRef.current = attemptAbort;
      let attemptSettled = false;
      const clearAttempt = () => {
        if (heartbeatAttemptTimerRef.current !== null) {
          clearTimeout(heartbeatAttemptTimerRef.current);
          heartbeatAttemptTimerRef.current = null;
        }
        if (heartbeatAbortRef.current === attemptAbort) {
          heartbeatAbortRef.current = null;
        }
      };
      const handleFailure = (error: unknown) => {
        if (attemptSettled || token !== heartbeatTokenRef.current) return;
        attemptSettled = true;
        clearAttempt();
        if (isTransientHeartbeatError(error)) {
          heartbeatFailuresRef.current += 1;
          if (heartbeatFailuresRef.current < MAX_HEARTBEAT_FAILURES) {
            setHeartbeatDelayed(true);
            scheduleHeartbeat(inputId, token, nextHeartbeatDelayMs(heartbeatMs, heartbeatFailuresRef.current));
            return;
          }
        }
        stopHeartbeat();
        captureRef.current?.dispose();
        setLiveCaptureActive(false);
        const reason = error instanceof Error ? error.message : "Recording reservation expired.";
        setUiStatus("incomplete", reason);
      };
      // eslint-disable-next-line no-restricted-syntax -- Bounds one stalled renew request so retries fit inside the lease; cleared on settle, stop, or unmount.
      heartbeatAttemptTimerRef.current = setTimeout(() => {
        attemptAbort.abort();
        handleFailure(new Error("Recording heartbeat timed out."));
      }, renewTimeoutMs(heartbeatMs));
      void getUploader()
        .sendRecordingCommand(callId, inputId, "renew", attemptAbort.signal)
        .then((reply) => {
          if (attemptSettled || token !== heartbeatTokenRef.current) return;
          attemptSettled = true;
          clearAttempt();
          heartbeatFailuresRef.current = 0;
          setHeartbeatDelayed(false);
          if (reply.stop_requested) {
            void finishRecordingUpload(inputId);
            return;
          }
          scheduleHeartbeat(inputId, token, heartbeatMs);
        })
        .catch(handleFailure);
    }, delayMs);
  };

  const startHeartbeat = (inputId: string) => {
    stopHeartbeat();
    scheduleHeartbeat(inputId, heartbeatTokenRef.current, heartbeatMs);
  };

  const ensureCapture = (inputId: string): WeeklyCaptureController => {
    captureRef.current?.dispose();
    appendChainRef.current = Promise.resolve();
    const controller = createWeeklyCapture({
      ...(captureEnv ? { env: captureEnv } : {}),
      onData: (blob) => {
        appendChainRef.current = appendChainRef.current.then(async () => {
          try {
            await getUploader().appendBlob(blob);
          } catch (error) {
            stopHeartbeat();
            controller.dispose();
            setLiveCaptureActive(false);
            const reason = error instanceof Error ? error.message : "Upload interrupted during recording.";
            await reportRecording(getUploader(), callId, inputId, "incomplete");
            setUiStatus("incomplete", reason);
          }
        });
      },
      onStateChange: (snapshot) => {
        setCaptureState(snapshot);
        setLiveCaptureActive(isLiveCaptureStatus(snapshot.status));
        if (
          snapshot.status === "checking" ||
          snapshot.status === "recording" ||
          snapshot.status === "mic_missing" ||
          snapshot.status === "call_audio_missing" ||
          snapshot.status === "uploading" ||
          snapshot.status === "incomplete" ||
          snapshot.status === "unsupported"
        ) {
          setStatus(snapshot.status);
          onStatusChangeRef.current?.(snapshot.status);
          if (snapshot.message !== null) setMessage(snapshot.message);
        }
      },
      onIncomplete: (_reason, incompleteMessage) => {
        stopHeartbeat();
        setLiveCaptureActive(false);
        void reportRecording(getUploader(), callId, inputId, "incomplete");
        setUiStatus("incomplete", incompleteMessage);
      },
    });
    captureRef.current = controller;
    return controller;
  };

  useEffect(() => {
    return () => {
      clearHeartbeatResources();
      captureRef.current?.dispose();
      uploaderRef.current?.abort();
      setLiveCaptureActive(false);
      onStatusChangeRef.current?.("idle");
    };
  }, [clearHeartbeatResources, setLiveCaptureActive]);

  const handleReserveRecorder = async () => {
    if (busyRef.current) return;
    if (!consentConfirmed) {
      setMessage("Confirm everyone's consent before recording or importing.");
      return;
    }
    if (callEnded) {
      setMessage("This call has ended. Import a recording or transcript, or add notes.");
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const reserved = await getUploader().reserveInput({
        callId,
        attemptId: crypto.randomUUID(),
        sourceKind: "recording",
        consentConfirmed: true,
        contentType: "video/webm",
      });
      setActiveInputId(reserved.input_id);
      setUiStatus("reserved", "Recorder ready. Click Record screen and audio to pick your screen and microphone.");
    } catch (error) {
      setUiStatus("incomplete", error instanceof Error ? error.message : "Could not reserve the recorder.");
    } finally {
      setBusy(false);
    }
  };

  // Synchronous click entry: no awaited server round trip before getDisplayMedia.
  const handleStartSources = () => {
    if (!activeInputId || busyRef.current) return;
    const controller = ensureCapture(activeInputId);
    void controller.selectPrimarySources().then((snapshot) => {
      if (snapshot.status === "recording") {
        startHeartbeat(activeInputId);
      }
    });
  };

  const handleAddRemoteAudioTab = () => {
    if (!activeInputId || !captureRef.current || busyRef.current) return;
    setLiveCaptureActive(true);
    void captureRef.current
      .addRemoteAudioTab()
      .then((snapshot) => {
        setLiveCaptureActive(isLiveCaptureStatus(snapshot.status));
        if (snapshot.status === "recording") {
          startHeartbeat(activeInputId);
        }
      })
      .catch(() => {
        setLiveCaptureActive(false);
      });
  };

  const handleStopRecording = () => {
    if (!activeInputId || busyRef.current) return;
    void finishRecordingUpload(activeInputId);
  };

  const handleDiscard = async () => {
    if (!activeInputId || busyRef.current) return;
    stopHeartbeat();
    captureRef.current?.dispose();
    setLiveCaptureActive(false);
    setBusy(true);
    try {
      await getUploader().discard(callId, activeInputId);
      setActiveInputId(null);
      setCaptureState(null);
      setUiStatus("idle", "Incomplete upload discarded.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not discard the upload.");
    } finally {
      setBusy(false);
    }
  };

  const uploadValidatedText = async (text: string, contentType: string) => {
    setImportStatus("uploading", "Uploading transcript text…");
    try {
      const sealed = await getUploader().reserveInput({
        callId,
        attemptId: crypto.randomUUID(),
        sourceKind: "text",
        consentConfirmed: true,
        contentType,
        text,
      });
      setPasteDraft("");
      setImportStatus(
        "sealed",
        sealed.duplicate
          ? "This transcript was already added to this call."
          : "Transcript uploaded for excerpt review.",
      );
      onSealed?.({
        inputId: sealed.input_id,
        status: sealed.status,
        ...(sealed.duplicate !== undefined ? { duplicate: sealed.duplicate } : {}),
        ...(sealed.extraction_work_id !== undefined ? { extractionWorkId: sealed.extraction_work_id } : {}),
      });
    } catch (error) {
      setImportStatus("incomplete", error instanceof Error ? error.message : "Could not upload transcript text.");
    }
  };

  const importValidatedText = async (text: string, contentType = "text/plain; charset=utf-8") => {
    if (busyRef.current) return;
    if (!consentConfirmed) {
      setMessage("Confirm everyone's consent before recording or importing.");
      return;
    }
    const checked = validateTextContent(text);
    if (!checked.ok) {
      setMessage(checked.reason);
      return;
    }
    setBusy(true);
    try {
      await uploadValidatedText(text, contentType);
    } finally {
      setBusy(false);
    }
  };

  const importFile = async (file: File) => {
    if (liveCaptureActiveRef.current) {
      setMessage(STOP_RECORDING_BEFORE_IMPORT_MESSAGE);
      return;
    }
    if (busyRef.current) return;
    if (!consentConfirmed) {
      setMessage("Confirm everyone's consent before recording or importing.");
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const checked = await validateSelectedFile(file, probeDuration ? { probeDuration } : {});
      if (liveCaptureActiveRef.current) {
        setMessage(STOP_RECORDING_BEFORE_IMPORT_MESSAGE);
        return;
      }
      if (!checked.ok) {
        setMessage(checked.reason);
        return;
      }
      if (checked.sourceKind === "text") {
        await uploadValidatedText(checked.text, checked.contentType);
        return;
      }
      setImportStatus("uploading", `Uploading ${file.name}…`);
      const reserved = await getUploader().reserveInput({
        callId,
        attemptId: crypto.randomUUID(),
        sourceKind: "media",
        consentConfirmed: true,
        contentType: checked.contentType,
      });
      if (liveCaptureActiveRef.current) {
        setMessage(STOP_RECORDING_BEFORE_IMPORT_MESSAGE);
        return;
      }
      captureRef.current?.dispose();
      captureRef.current = null;
      setCaptureState(null);
      setActiveInputId(reserved.input_id);
      const completed = await getUploader().resumeFile(callId, reserved.input_id, checked.file);
      if (liveCaptureActiveRef.current) {
        setMessage(STOP_RECORDING_BEFORE_IMPORT_MESSAGE);
        return;
      }
      setActiveInputId(null);
      setImportStatus(
        "sealed",
        completed.duplicate ? "This file was already added to this call." : "Recording uploaded for transcription.",
      );
      onSealed?.({
        inputId: completed.input_id,
        status: completed.status,
        ...(completed.duplicate !== undefined ? { duplicate: completed.duplicate } : {}),
        ...(completed.extraction_work_id !== undefined ? { extractionWorkId: completed.extraction_work_id } : {}),
      });
    } catch (error) {
      setImportStatus("incomplete", error instanceof Error ? error.message : "File upload interrupted.");
    } finally {
      setBusy(false);
    }
  };

  const handleResumeFile = async (file: File) => {
    if (liveCaptureActiveRef.current) {
      setMessage(STOP_RECORDING_BEFORE_IMPORT_MESSAGE);
      return;
    }
    if (busyRef.current || !activeInputId) return;
    setBusy(true);
    setUiStatus("uploading", `Resuming ${file.name}…`);
    try {
      const completed = await getUploader().resumeFile(callId, activeInputId, file);
      if (liveCaptureActiveRef.current) {
        setMessage(STOP_RECORDING_BEFORE_IMPORT_MESSAGE);
        return;
      }
      setActiveInputId(null);
      setUiStatus("sealed", "Recording uploaded for transcription.");
      onSealed?.({
        inputId: completed.input_id,
        status: completed.status,
        ...(completed.duplicate !== undefined ? { duplicate: completed.duplicate } : {}),
        ...(completed.extraction_work_id !== undefined ? { extractionWorkId: completed.extraction_work_id } : {}),
      });
    } catch (error) {
      setUiStatus("incomplete", error instanceof Error ? error.message : "Could not resume upload.");
    } finally {
      setBusy(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    const file = event.dataTransfer.files[0];
    if (!file) return;
    void importFile(file);
  };

  const handlePaste = (event: ClipboardEvent<HTMLElement>) => {
    const extracted = extractClipboardInput(event.clipboardData);
    if (extracted.kind === "file") {
      event.preventDefault();
      void importFile(extracted.file);
      return;
    }
    if (extracted.kind === "ignored") {
      event.preventDefault();
      setMessage(extracted.reason);
      return;
    }
    event.preventDefault();
    setPasteDraft(extracted.text);
  };

  const isUnavailable =
    status === "mic_missing" || status === "call_audio_missing" || status === "unsupported" || status === "incomplete";

  return (
    <section className="weekly-call-recorder" aria-label="Call recording and import" data-capture-status={status}>
      <header className="weekly-call-recorder-header">
        <strong data-testid="capture-status-label">{STATUS_LABELS[status]}</strong>
        {status === "recording" && captureState ? (
          <span data-testid="capture-elapsed">{formatElapsed(captureState.elapsedMs)}</span>
        ) : null}
        {status === "recording" && heartbeatDelayed ? (
          <span role="status" data-testid="heartbeat-reconnecting">
            Reconnecting…
          </span>
        ) : null}
      </header>

      <p className="weekly-call-expiry">
        Raw recordings and unfiled transcripts expire automatically after {WEEKLY_RETENTION_DAYS} days. Confirmed
        excerpts stay as shared deal notes.
      </p>

      <label htmlFor={consentId} className="weekly-call-consent">
        <input
          id={consentId}
          type="checkbox"
          checked={consentConfirmed}
          onChange={(event) => setConsentConfirmed(event.currentTarget.checked)}
        />{" "}
        Everyone on this call agreed to record or import it
      </label>

      {message ? (
        <p role="status" data-testid="capture-message">
          {message}
        </p>
      ) : null}

      {!callEnded ? (
        <RecordControls
          status={status}
          consentConfirmed={consentConfirmed}
          busy={busy}
          activeInputId={activeInputId}
          needsRemoteAudioTab={captureState?.needsRemoteAudioTab ?? false}
          onReserve={() => void handleReserveRecorder()}
          onStartSources={handleStartSources}
          onAddRemoteAudioTab={handleAddRemoteAudioTab}
          onStop={handleStopRecording}
        />
      ) : null}

      {status === "recording" && captureState ? <CaptureMeters capture={captureState} /> : null}

      {status === "uploading" ? (
        <p data-testid="upload-progress">
          Uploaded {progress.uploadedParts} part{progress.uploadedParts === 1 ? "" : "s"} ({progress.uploadedBytes}{" "}
          bytes)
        </p>
      ) : null}

      {status === "incomplete" && activeInputId ? (
        <div className="weekly-call-recovery">
          <button
            type="button"
            disabled={busy || liveCaptureActive}
            onClick={() => resumeInputRef.current?.click()}
            data-testid="resume-file-btn"
          >
            Resume with same file
          </button>
          <input
            ref={resumeInputRef}
            id={resumePickerId}
            type="file"
            hidden
            disabled={busy || liveCaptureActive}
            accept="audio/*,video/*,.webm,.mp4,.m4a,.mp3,.wav,.ogg"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void handleResumeFile(file);
            }}
          />
          <button type="button" disabled={busy} onClick={() => void handleDiscard()} data-testid="discard-upload-btn">
            Discard upload
          </button>
        </div>
      ) : null}

      <ImportControls
        consentConfirmed={consentConfirmed}
        busy={busy}
        liveCaptureActive={liveCaptureActive}
        pasteDraft={pasteDraft}
        onPasteDraftChange={setPasteDraft}
        onImportFile={(file) => void importFile(file)}
        onImportText={() => void importValidatedText(pasteDraft)}
        onPaste={handlePaste}
        onDrop={handleDrop}
      />

      <div className="weekly-call-notes-fallback" data-unavailable={isUnavailable ? "true" : "false"}>
        <button type="button" onClick={onAddNote} data-testid="add-note-btn">
          Add note
        </button>
      </div>
    </section>
  );
}
