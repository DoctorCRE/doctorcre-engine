import type { DayNote, DayStore } from "./day-store.ts";

export type RecordingNote = DayNote & {
  captured_at: string;
  phase: "requesting" | "recording";
  summary: string;
  transcript: string;
};
type Binding = Pick<DayNote, "scope" | "tour_id"> & Record<string, unknown>;
type Capture = {
  note: RecordingNote;
  generation: number;
  unlock: (() => void) | null;
  stream: MediaStream | null;
  recorder: MediaRecorder | null;
  chunks: Blob[];
  pending: Promise<void>;
  stopping: boolean;
  timer: number | undefined;
  bytes: number;
  savedBytes: number;
  startedAt: number;
};
type RecorderOptions = {
  window: Window & typeof globalThis;
  store: DayStore;
  onChange?: (note: RecordingNote | null) => void;
  onError?: (message: string, note: RecordingNote) => void;
  maxDurationMs?: number;
  maxBytes?: number;
};

const errorName = (error: unknown) =>
  typeof error === "object" && error !== null && "name" in error ? error.name : undefined;

export function createDayRecorder({
  window,
  store,
  onChange = () => {},
  onError = () => {},
  maxDurationMs = 10 * 60_000,
  maxBytes = 25 * 1024 * 1024,
}: RecorderOptions) {
  let active: Capture | null = null,
    disposed = false,
    generation = 0;
  const release = (stream: MediaStream | null | undefined) =>
    stream?.getTracks().forEach((track) => {
      track.stop();
    });
  const lockName = (note: Pick<DayNote, "scope" | "id">) =>
    `doctorcre-tour-capture:${JSON.stringify([note.scope, note.id])}`;
  const notify = <A extends unknown[]>(state: Capture, callback: (...args: A) => void, ...args: A) => {
    if (!disposed && state.generation === generation) callback(...args);
  };
  // A browser-owned lock survives asynchronous writes and disappears on tab
  // death. Recovery must acquire the same lock before changing a recording row.
  async function claim(note: RecordingNote): Promise<() => void> {
    const locks = window.navigator.locks;
    if (!locks) throw new Error("capture_ownership_unavailable");
    return new Promise((resolve, reject) => {
      locks
        .request(lockName(note), { ifAvailable: true }, async (lock) => {
          if (!lock) {
            reject(new Error("capture_owned"));
            return;
          }
          await new Promise<void>((unlock) => {
            resolve(unlock);
          });
        })
        .catch(reject);
    });
  }
  async function recover(rows: DayNote[]): Promise<DayNote[]> {
    const locks = window.navigator.locks;
    if (!locks) return rows;
    // eslint-disable-next-line no-restricted-syntax -- Recovery visits each saved note once and attempts 1 nonblocking local lock per recording note; 0 network reads.
    for (const note of rows) {
      if (note.status !== "recording" || active?.note.id === note.id) continue;
      await locks.request(lockName(note), { ifAvailable: true }, async (lock) => {
        if (!lock) return;
        const current = (await store.list(note.scope, note.tour_id)).find((row) => row.id === note.id);
        if (!current) return;
        if (current.status === "recording") {
          const status = current.storage_error ? "failed" : current.audio?.size ? "local" : "empty";
          Object.assign(current, await store.patch(note.scope, note.id, { status, interrupted: true }));
        }
        Object.assign(note, current);
      });
    }
    return rows;
  }
  async function start(binding: Binding) {
    if (active || disposed) return;
    const MediaRecorder = window.MediaRecorder;
    if (!window.navigator.mediaDevices?.getUserMedia || !MediaRecorder) throw new Error("recording_unavailable");
    // Freeze the property binding BEFORE awaiting microphone consent.
    const note: RecordingNote = {
      ...binding,
      id: window.crypto.randomUUID(),
      captured_at: new Date().toISOString(),
      status: "recording",
      phase: "requesting",
      summary: "",
      transcript: "",
    };
    const state: Capture = {
      note,
      generation,
      unlock: null,
      stream: null,
      recorder: null,
      chunks: [],
      pending: Promise.resolve(),
      stopping: false,
      timer: undefined,
      bytes: 0,
      savedBytes: 0,
      startedAt: Number.NaN,
    };
    active = state;
    onChange(note);
    try {
      const unlock = await claim(note);
      state.unlock = unlock;
      if (active !== state || disposed || state.stopping) {
        unlock();
        return;
      }
      await store.put(note);
      const stream = await window.navigator.mediaDevices.getUserMedia({ audio: true });
      if (active !== state || disposed || state.stopping) {
        release(stream);
        await store.patch(note.scope, note.id, { status: "empty" });
        unlock();
        return;
      }
      state.stream = stream;
      const mimeType = ["audio/mp4", "audio/webm;codecs=opus", "audio/ogg;codecs=opus"].find((type) =>
        MediaRecorder.isTypeSupported(type),
      );
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      state.recorder = recorder;
      recorder.ondataavailable = (event) => {
        if (!event.data?.size) return;
        if (state.bytes + event.data.size > maxBytes) {
          stopState(state, "bytes");
          return;
        }
        state.chunks.push(event.data);
        state.bytes += event.data.size;
        const audio = new window.Blob(state.chunks, { type: recorder.mimeType || event.data.type });
        state.note.audio = audio;
        const duration_seconds = Math.max(1, Math.min(maxDurationMs, Date.now() - state.startedAt) / 1000);
        state.note.duration_seconds = duration_seconds;
        state.pending = state.pending
          .then(async () => {
            if (!(await store.patch(note.scope, note.id, { audio, duration_seconds }))) throw new Error("note_missing");
            state.savedBytes = audio.size;
          })
          .catch(() => {
            state.note.storage_error = true;
            notify(state, onError, "Audio not saved · Phone storage unavailable", state.note);
            stopState(state);
          });
        if (state.bytes >= maxBytes) stopState(state, "bytes");
      };
      recorder.onstop = async () => {
        window.clearTimeout(state.timer);
        release(stream);
        if (!state.stopping) state.note.stop_reason = "locked";
        await state.pending;
        state.note.status = state.note.storage_error
          ? "failed"
          : state.savedBytes && state.savedBytes === state.note.audio?.size
            ? "local"
            : "empty";
        try {
          await store.patch(note.scope, note.id, {
            status: state.note.status,
            storage_error: Boolean(state.note.storage_error),
            stop_reason: state.note.stop_reason,
            duration_seconds: state.note.duration_seconds,
          });
        } catch {
          state.note.status = "failed";
          state.note.storage_error = true;
          notify(state, onError, "Audio not saved · Download audio", state.note);
        }
        if (active === state) active = null;
        unlock();
        notify(state, onChange, state.note);
      };
      recorder.onerror = () => {
        notify(state, onError, "Recording interrupted", state.note);
        stopState(state, "error");
      };
      state.startedAt = Date.now();
      recorder.start(1000);
      state.note.phase = "recording";
      // eslint-disable-next-line no-restricted-syntax -- One recording-stop deadline at maxDurationMs, default 10 minutes; stopping releases media and clears the timer.
      state.timer = window.setTimeout(() => stopState(state, "duration"), maxDurationMs);
      notify(state, onChange, state.note);
    } catch (error) {
      release(state.stream);
      if (active === state) active = null;
      await store.patch(note.scope, note.id, { status: "empty" }).catch((error: unknown) => {
        const name = errorName(error);
        if (name !== "AbortError" && name !== "SecurityError" && name !== "QuotaExceededError")
          console.warn("Could not clear the failed recording", { name });
      });
      state.unlock?.();
      notify(state, onChange, null);
      throw error;
    }
  }
  function stopState(state: Capture | null, reason?: string) {
    if (!state || state.stopping) return;
    state.stopping = true;
    state.note.stop_reason = reason;
    state.note.duration_seconds = Math.max(1, Math.min(maxDurationMs, Date.now() - state.startedAt) / 1000);
    if (state.recorder?.state !== "inactive" && state.recorder) state.recorder.stop();
    else {
      if (active === state) active = null;
      release(state.stream);
      notify(state, onChange, null);
    }
  }
  const stop = (reason?: string) => stopState(active, reason);
  function invalidate() {
    ++generation;
    stop();
    active = null;
  }
  return {
    start,
    stop,
    recover,
    invalidate,
    get active() {
      return active?.note || null;
    },
    dispose() {
      disposed = true;
      invalidate();
    },
  };
}
export type DayRecorder = ReturnType<typeof createDayRecorder>;
