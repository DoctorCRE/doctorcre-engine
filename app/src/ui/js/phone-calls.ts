import { createDayRecorder, type DayRecorder } from "../tours/day-recorder.ts";
import {
  type DayNote,
  type DayStore,
  openPhoneCallAudio,
  PHONE_CALL_AUDIO_TOUR as tour_id,
} from "../tours/day-store.ts";
import { dealsSaveToEngine, resolveDealroomBoot } from "./boot-mode.ts";
import { callChangeText, dayLabel, undoRefusal } from "./call-outcomes.ts";
import { createLiveClient, type LiveClient } from "./live-client.ts";
import { domChildren as childNodes, domElements } from "./navigation.ts";
import { createPhoneCallClient, sessionId } from "./phone-call-client.ts";
import { watchPresence } from "./visibility-poll.ts";

type CallMetadata = {
  sha256: string;
  byte_count: number;
  duration_seconds: number;
  mime_type: string;
  started_at: string;
  consent_announced_at: string;
};

type CallNote = {
  scope: string;
  id: string;
  tour_id: string;
  status: string;
  storage_error?: boolean;
  audio?: Blob | null;
  duration_seconds?: number | undefined;
  stop_reason?: string | undefined;
  interrupted?: boolean;
  name?: string;
  session_id?: string;
  reason?: string;
  open_questions?: number;
  metadata?: CallMetadata;
  captured_at?: string;
  consent_announced_at?: string;
};

type CallSessionReport = {
  summary: string;
  decisions: string[];
  open_questions: string[];
};

type CallActionRow = {
  action?: string;
  assignee?: string;
  due_on?: string | null;
};

type CallDealUpdateRow = {
  kind?: string;
  payload?: { text?: string; summary?: string; value?: string };
};

type CallReviewQuestion = {
  id?: string;
  question?: string;
};

type CallSessionResponse = {
  session_id: string;
  state: string;
  transferred?: boolean;
  upload_state_unavailable?: boolean;
  reason?: string;
  open_questions?: number;
  report?: CallSessionReport | null;
  actions?: CallActionRow[];
  deal_updates?: CallDealUpdateRow[];
  review_questions?: CallReviewQuestion[];
};

type AnswerPayload = {
  idempotency_key: string;
  session_id: string;
  question_id: string;
  answer: string;
};

type ReviewRequest = {
  id: string;
  trailing: Promise<void> | null;
  promise: Promise<void>;
};

type CallReviewGuide = {
  refresh(): Promise<void>;
  dispose(): void;
};

const { el } = domElements();
const engineSaves = dealsSaveToEngine();

function requireElement(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing phone call element #${id}`);
  return node;
}

function requireInput(id: string): HTMLInputElement {
  const node = document.getElementById(id);
  if (!(node instanceof HTMLInputElement)) throw new Error(`Missing phone call input #${id}`);
  return node;
}

function requireButton(id: string): HTMLButtonElement {
  const node = document.getElementById(id);
  if (!(node instanceof HTMLButtonElement)) throw new Error(`Missing phone call button #${id}`);
  return node;
}

const errorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message ? error.message : fallback;

const errorName = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "name" in error && typeof error.name === "string"
    ? error.name
    : undefined;

const errorCode = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;

const asCallSession = (value: unknown): CallSessionResponse => {
  if (typeof value !== "object" || value === null) throw new Error("Invalid call session response.");
  // createPhoneCallClient validates the session fields before returning this response object.
  return value as CallSessionResponse;
};

const notice = (message: string): void => {
  if (!disposed) requireElement("phoneNotice").textContent = message;
};

const api = createPhoneCallClient();
let store: DayStore | undefined;
let recorder: DayRecorder | undefined;
let scope = "";
let client: LiveClient | undefined;
let disposed = false;
let busy = false;
let currentId: string | null = null;
const answers = new Map<string, AnswerPayload>();
const answering = new Set<string>();
let reviewGeneration = 0;
let guide: CallReviewGuide | null = null;
let reviewRequest: ReviewRequest | null = null;
let wakeLock: WakeLockSentinel | null = null;
let wakeGeneration = 0;
let transferringId: string | null = null;

function resumeReview(): Promise<void> | undefined {
  if (currentId && !disposed && !reviewRequest) {
    return review(currentId).catch(() => notice("Call review could not be refreshed. Please retry."));
  }
  return undefined;
}

const reviewPresence = watchPresence({ document, onResume: resumeReview, onWake: resumeReview });

async function acquireWakeLock(): Promise<void> {
  const generation = ++wakeGeneration;
  try {
    if (!navigator.wakeLock) {
      notice("Keep the screen on and this page open while recording.");
      return;
    }
    const lock = await navigator.wakeLock.request("screen");
    if (!recorder?.active || generation !== wakeGeneration) {
      await lock?.release();
      return;
    }
    const previous = wakeLock;
    wakeLock = lock;
    if (previous !== lock) await previous?.release();
    lock?.addEventListener("release", () => {
      if (wakeLock !== lock) return;
      wakeLock = null;
      if (document.hidden) recorder?.stop("hidden");
    });
  } catch {
    notice("Keep the screen on and this page open while recording.");
  }
}

function releaseWakeLock(): void {
  ++wakeGeneration;
  const lock = wakeLock;
  wakeLock = null;
  void lock?.release();
}

function stopMessage(row: CallNote): string {
  if (row.status !== "local") return "";
  if (row.stop_reason === "duration") return "Stopped at 60 minutes — saved";
  if (row.stop_reason === "bytes") return "Stopped at 50 MiB — saved";
  if (row.stop_reason === "locked" || (row.interrupted && !row.stop_reason)) {
    const seconds = Math.floor(row.duration_seconds || 0);
    return `Recording paused when the phone locked — saved up to ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  }
  if (row.stop_reason === "hidden") return "Recording paused when this page was hidden. The audio was saved.";
  return "";
}

const mimeTypes = new Set([
  "audio/wav",
  "audio/x-wav",
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
  "audio/mpeg",
  "audio/webm",
]);
const labels: Readonly<Record<string, string>> = {
  pending: "Pending transfer",
  queued: "Uploaded — waiting for the Studio",
  expired: "Transfer again",
  transferred: "Processing",
  ready_review: "Ready for review",
  filed: "Filed",
  held_review: "Held for review",
  needs_attention: "Needs attention",
};

function statusReason(session: {
  state: string;
  reason?: string | undefined;
  open_questions?: number | undefined;
}): string {
  if (!["held_review", "needs_attention"].includes(session.state)) return "";
  if (session.reason === "budget") return "Held until tomorrow: today's processing budget is used.";
  const reasons: Readonly<Record<string, string>> = {
    summary_repeats_transcript: "The summary repeated the transcript.",
    transcript_unavailable:
      session.state === "held_review" ? "The transcript is unavailable for review." : "The transcript is unavailable.",
    extraction_failed: "The call could not be extracted.",
    transient_ceiling: "Processing was retried too long.",
    open_review_questions:
      session.open_questions === 1
        ? "1 question needs your answer."
        : `${Number.isSafeInteger(session.open_questions) && (session.open_questions ?? 0) > 0 ? session.open_questions : "Some"} questions need your answer.`,
  };
  return session.reason && Object.hasOwn(reasons, session.reason)
    ? (reasons[session.reason] ?? "")
    : "This call needs attention before processing can continue.";
}

async function duration(audio: Blob): Promise<number> {
  const url = URL.createObjectURL(audio);
  try {
    return await new Promise<number>((resolve, reject) => {
      const media = new Audio();
      // eslint-disable-next-line no-restricted-syntax -- One 10-second audio-metadata deadline per uploaded recording; the timer is cleared on success and both paths release the media source.
      const timer = setTimeout(() => {
        media.removeAttribute("src");
        media.load();
        reject(new Error("Could not read the recording length. Try a native audio export."));
      }, 10000);
      const finish = (value: number) => {
        clearTimeout(timer);
        media.removeAttribute("src");
        media.load();
        resolve(value);
      };
      media.onloadedmetadata = () => {
        if (Number.isFinite(media.duration) && media.duration > 0) finish(media.duration);
        else media.currentTime = 86400;
      };
      media.ontimeupdate = () => {
        if (Number.isFinite(media.duration) && media.duration > 0) finish(media.duration);
      };
      media.onerror = () => {
        clearTimeout(timer);
        reject(new Error("This audio file could not be read. Try a native audio export."));
      };
      media.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function metadata(
  audio: Blob,
  started_at: string,
  consent_announced_at: string,
  seconds?: number,
): Promise<CallMetadata> {
  const mime_type = (audio.type.split(";")[0] ?? "").toLowerCase();
  if (!mimeTypes.has(mime_type) || !audio.size || audio.size > 50 * 1024 * 1024) {
    throw new Error("Choose a supported audio recording up to 50 MiB.");
  }
  const duration_seconds = seconds || (await duration(audio));
  if (!(duration_seconds > 0 && duration_seconds <= 3600)) {
    throw new Error("Choose a recording up to 60 minutes.");
  }
  const digest = await crypto.subtle.digest("SHA-256", await audio.arrayBuffer());
  return {
    sha256: [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join(""),
    byte_count: audio.size,
    duration_seconds,
    mime_type,
    started_at,
    consent_announced_at,
  };
}

const pendingLabels: Readonly<Record<string, string>> = {
  recording: "Recording",
  failed: "Failed",
  queued: "Uploaded — waiting for the Studio",
  expired: "Transfer again",
  transferred: "Transferred",
};
const needsReview = (status: string): boolean => ["held_review", "needs_attention"].includes(status);
const showPending = (row: CallNote): boolean =>
  Boolean(row.audio?.size) || row.status === "recording" || row.status === "transferred" || needsReview(row.status);

function localRecording(row: CallNote, held: boolean) {
  if (!row.audio?.size) return null;
  const caption =
    row.status === "queued" ? "Check status" : row.status === "expired" ? "Transfer again" : "Transfer recording";
  return [
    el("audio", { controls: "", src: "", "data-audio": row.id ?? "" }),
    el("p", { class: "phone-meta" }, "Saved on this device"),
    held
      ? null
      : el(
          "button",
          { "data-transfer": row.id ?? "", disabled: row.status === "recording" || busy ? "" : null },
          caption,
        ),
  ];
}

function pendingRecording(row: CallNote) {
  const held = needsReview(row.status);
  const badge =
    row.id === transferringId ? "Transferring…" : pendingLabels[row.status] || labels[row.status] || "Pending transfer";
  const reason = statusReason({ state: row.status, reason: row.reason, open_questions: row.open_questions });
  const stopped = stopMessage(row);
  return el(
    "article",
    { class: "phone-row" },
    el("strong", null, row.name || "Microphone recording"),
    el("span", { class: "phone-badge" }, String(badge)),
    held || row.status === "transferred"
      ? el("a", { href: `/calls?session=${encodeURIComponent(row.session_id ?? "")}` }, "Review call")
      : null,
    reason ? el("p", null, reason) : null,
    stopped ? el("p", null, stopped) : null,
    row.interrupted && !stopped
      ? el(
          "p",
          null,
          "Recording interrupted. Review the saved audio before transferring. Start a new recording to continue.",
        )
      : null,
    held ? el("button", { "data-status": row.id ?? "", disabled: busy ? "" : null }, "Check status") : null,
    localRecording(row, held),
  );
}

async function storedNotes(activeStore: DayStore): Promise<CallNote[]> {
  const listed = await activeStore.list(scope, tour_id);
  // Phone-call notes extend DayNote in the shared IndexedDB store with call transfer status fields.
  return listed as CallNote[];
}

async function listNotes(): Promise<CallNote[]> {
  if (!store || !recorder) return [];
  const listed = await store.list(scope, tour_id);
  const recovered = await recorder.recover(listed);
  // Recovered DayNote records preserve phone-call transfer fields stored alongside the audio blob.
  return recovered as CallNote[];
}

async function patchNote(id: string, patch: Record<string, unknown>): Promise<void> {
  if (!store) return;
  // IndexedDB store merges arbitrary phone-call status fields onto the stored DayNote record.
  await store.patch(scope, id, patch as Partial<DayNote>);
}

async function pending(): Promise<void> {
  const rows = await listNotes();
  if (disposed) return;
  const host = requireElement("phonePending");
  host.replaceChildren(...rows.filter(showPending).map(pendingRecording));
  for (const player of host.querySelectorAll<HTMLAudioElement>("audio")) {
    const audio = rows.find((r) => r.id === player.dataset.audio)?.audio;
    if (!audio) continue;
    const url = URL.createObjectURL(audio);
    player.src = url;
    player.onloadeddata = () => URL.revokeObjectURL(url);
  }
}

async function applyStatus(id: string, session: CallSessionResponse): Promise<void> {
  if (session.upload_state_unavailable) {
    throw new Error("Upload status is unavailable. Your saved audio stays on this device.");
  }
  if (["held_review", "needs_attention"].includes(session.state)) {
    await patchNote(id, {
      ...(session.transferred ? { audio: null } : {}),
      status: session.state,
      reason: session.reason,
      open_questions: session.open_questions,
    });
    notice(statusReason(session));
  } else if (session.transferred) {
    await patchNote(id, { audio: null, status: "transferred" });
    await pending();
    try {
      await review(session.session_id, { fresh: true });
      notice("Transfer confirmed. Audio removed from this device.");
    } catch {
      notice("Transfer confirmed. Review is unavailable. Open the saved review link to retry.");
    }
  } else if (["pending", "queued", "expired"].includes(session.state)) {
    await patchNote(id, {
      status: session.state,
      reason: session.reason,
      open_questions: session.open_questions,
    });
    notice(
      session.state === "pending"
        ? "Pending transfer. Try again when the call service is available."
        : (labels[session.state] ?? ""),
    );
  }
}

async function transfer(id: string): Promise<void> {
  if (!store) return;
  const rows = await storedNotes(store);
  const row = rows.find((r) => r.id === id);
  if (!row?.audio?.size || row.status === "recording") return;
  const meta =
    row.metadata ||
    (await metadata(row.audio, row.captured_at ?? "", row.consent_announced_at ?? "", row.duration_seconds));
  await patchNote(id, { metadata: meta });
  const admitted = row.session_id ? { session_id: row.session_id } : asCallSession(await api.admit(meta));
  await patchNote(id, { session_id: admitted.session_id });
  if (row.session_id) {
    const status = asCallSession(await api.status(admitted.session_id));
    if (
      status.upload_state_unavailable ||
      status.transferred ||
      ["queued", "held_review", "needs_attention"].includes(status.state) ||
      (status.state === "expired" && row.status !== "expired")
    ) {
      await applyStatus(id, status);
      return;
    }
  }
  notice("Transferring…");
  await applyStatus(id, asCallSession(await api.transfer(admitted.session_id, row.audio, meta.mime_type)));
}

function reviewId(value: string): string {
  try {
    return new URL(value).searchParams.get("session") ?? "";
  } catch {
    return value;
  }
}

function review(id: string, { fresh = false }: { fresh?: boolean } = {}): Promise<void> {
  if (disposed) return Promise.resolve();
  const active = reviewRequest;
  if (active?.id === id) {
    if (fresh && !active.trailing) {
      const reread = (): Promise<void> | undefined => {
        if (reviewRequest !== active) return undefined;
        reviewRequest = null;
        return review(id);
      };
      active.trailing = active.promise.then(reread, reread);
    }
    return active.trailing || active.promise;
  }
  const request: ReviewRequest = {
    id,
    trailing: null,
    promise: readReview(id).finally(() => {
      if (reviewRequest === request && !request.trailing) reviewRequest = null;
    }),
  };
  reviewRequest = request;
  return request.promise;
}

const ASSIGNEE_LABELS: Readonly<Record<string, string>> = { joe: "Joe", dell: "Dell" };

function renderReportDetails(result: CallSessionResponse, expanded: boolean) {
  if (!result.report) {
    return statusReason(result)
      ? ""
      : el("p", null, "The call service is waiting for transfer or processing. Refresh to check again.");
  }
  return el(
    "details",
    { open: expanded ? "" : null },
    el("summary", null, "Call summary and notes"),
    el("h3", null, "Summary"),
    el("p", null, String(result.report.summary ?? "")),
    result.report.decisions.length
      ? [
          el("h3", null, "Decisions"),
          el(
            "ul",
            null,
            result.report.decisions.map((s) => el("li", null, String(s ?? ""))),
          ),
        ]
      : "",
    el(
      "p",
      { class: "phone-hint" },
      "Speaker attribution may be ambiguous in a single track.",
      engineSaves ? "" : " Check who said what in the review above.",
    ),
    el("h3", null, "Assigned actions"),
    result.actions?.length
      ? result.actions.map((r) => {
          const assignee = r.assignee ? ASSIGNEE_LABELS[r.assignee] || r.assignee : "";
          return el(
            "div",
            { class: "phone-row" },
            el("strong", null, String(r.action ?? "")),
            el("p", null, assignee, " · ", String(r.due_on || "No due date")),
          );
        })
      : el("p", null, "No assigned actions."),
    engineSaves
      ? ""
      : [
          el("h3", null, "Deal changes"),
          result.deal_updates?.length
            ? result.deal_updates.map((r) =>
                el(
                  "div",
                  { class: "phone-row" },
                  el("p", null, String((r.payload?.text || r.payload?.summary || r.payload?.value || r.kind) ?? "")),
                ),
              )
            : el("p", null, "No deal changes."),
        ],
    el("h3", null, "Open questions"),
    el(
      "ul",
      null,
      result.report.open_questions.map((s) => el("li", null, String(s ?? ""))),
    ),
  );
}

async function mountOrRefreshGuide(id: string, generation: number, summary: HTMLElement): Promise<void> {
  if (!client) return;
  const activeClient = client;
  try {
    if (!guide) {
      const { mountCallReview } = await import("../call-review.tsx");
      if (disposed || generation !== reviewGeneration) return;
      const outcomes = document.createElement("div");
      outcomes.id = "phoneOutcomes";
      summary.before(outcomes);
      guide = mountCallReview(outcomes, {
        sessionId: id,
        client: () => activeClient,
        describe: callChangeText,
        dateLabel: dayLabel,
        undoRefusal,
      });
    }
    await guide.refresh();
  } catch {
    if (!disposed && generation === reviewGeneration) {
      notice("Applied changes could not be checked. Refresh review to retry.");
    }
  }
}

async function readReview(id: string): Promise<void> {
  if (!sessionId(id)) throw new Error("Enter a valid call session ID.");
  const generation = ++reviewGeneration;
  const result = asCallSession(await api.report(id));
  if (disposed || generation !== reviewGeneration) return;
  const sameCall = currentId === id;
  currentId = id;
  requireElement("phoneCalls").classList.add("has-review");
  const url = new URL(location.href);
  url.searchParams.set("session", id);
  history.replaceState(null, "", url);
  if (!sameCall) {
    requireInput("phoneSession").value = id;
    requireElement("phoneOpen").hidden = true;
  }
  if (!sameCall || !result.report) {
    guide?.dispose();
    guide = null;
    document.getElementById("phoneOutcomes")?.remove();
  }
  renderReviewQuestions(id, result.review_questions, sameCall);
  const summary = requireElement("phoneReviewSummary");
  const details = sameCall ? summary.querySelector("details") : null;
  const expanded = Boolean(details?.open);
  const restoreFocus = details?.querySelector("summary") === document.activeElement;
  const reason = statusReason(result);
  requireElement("phoneReviewStatus").replaceChildren(
    ...childNodes([
      result.report
        ? ""
        : el(
            "span",
            { class: "phone-badge" },
            String((Object.hasOwn(labels, result.state) ? labels[result.state] : "Status unavailable") ?? ""),
          ),
      reason ? el("p", null, reason) : "",
      el("p", null, el("a", { href: url.pathname + url.search }, "Review link for another authorized device")),
    ]),
  );
  summary.replaceChildren(
    ...childNodes([
      renderReportDetails(result, expanded),
      result.report ? "" : el("button", { id: "phoneRefresh" }, "Refresh review"),
      el("button", { id: "phoneAnother" }, "Open another call"),
    ]),
  );
  if (restoreFocus) summary.querySelector<HTMLElement>("summary")?.focus({ preventScroll: true });
  if (result.report && !engineSaves) await mountOrRefreshGuide(id, generation, summary);
}

function questionAnswerField(form: HTMLFormElement): HTMLTextAreaElement | null {
  const control = form.elements.namedItem("answer");
  return control instanceof HTMLTextAreaElement ? control : null;
}

function renderReviewQuestions(id: string, questions: CallReviewQuestion[] | undefined, sameCall: boolean): void {
  const panel = requireElement("phoneReviewQuestions");
  const previousAnswers = new Map<string, HTMLTextAreaElement>();
  if (sameCall) {
    for (const form of panel.querySelectorAll<HTMLFormElement>("[data-question]")) {
      const key = form.dataset.question;
      const field = questionAnswerField(form);
      if (key && field) previousAnswers.set(key, field);
    }
  }
  const focused = document.activeElement;
  panel.replaceChildren(
    ...childNodes(
      Array.isArray(questions) && questions.length
        ? el(
            "section",
            { id: "phoneQuestions" },
            el("h3", null, "Questions to answer"),
            questions.map((q) => {
              const slot = `${id}:${q.id ?? ""}`;
              return el(
                "form",
                { class: "phone-row", "data-question": q.id ?? "" },
                el("p", null, String(q.question ?? "")),
                el(
                  "label",
                  null,
                  "Answer ",
                  el(
                    "textarea",
                    {
                      name: "answer",
                      maxlength: "1000",
                      required: "",
                      disabled: answering.has(slot) ? "" : null,
                      readonly: answers.has(slot) ? "" : null,
                    },
                    String(answers.get(slot)?.answer || ""),
                  ),
                ),
                el("button", { type: "submit", disabled: answering.has(slot) ? "" : null }, "Submit answer"),
                el("p", { role: "status" }),
              );
            }),
          )
        : "",
    ),
  );
  for (const form of panel.querySelectorAll<HTMLFormElement>("[data-question]")) {
    const key = form.dataset.question;
    const previous = key ? previousAnswers.get(key) : undefined;
    const field = questionAnswerField(form);
    if (!previous || !field || field.disabled || field.readOnly) continue;
    field.value = previous.value;
    if (previous === focused) {
      field.focus();
      field.setSelectionRange(previous.selectionStart, previous.selectionEnd, previous.selectionDirection);
    }
  }
}

async function run(action: () => Promise<void>): Promise<void> {
  if (busy || disposed) return;
  busy = true;
  requireElement("phoneCalls").setAttribute("aria-busy", "true");
  try {
    await action();
  } catch (error) {
    notice(errorMessage(error, "Call could not be updated. Please retry."));
  } finally {
    busy = false;
    if (!disposed) requireElement("phoneCalls").setAttribute("aria-busy", "false");
    if (store && !disposed) {
      await pending().catch((error: unknown) => notice(errorMessage(error, "Call could not be updated.")));
    }
  }
}

function handleQuestionSubmit(form: HTMLFormElement): void {
  const question_id = form.dataset.question ?? "";
  const id = currentId;
  const field = questionAnswerField(form);
  if (!id || !field) return;
  const slot = `${id}:${question_id}`;
  const answer = field.value.trim();
  if (!answer || answering.has(slot)) return;
  const prior = answers.get(slot);
  const payload: AnswerPayload = prior || {
    idempotency_key: crypto.randomUUID(),
    session_id: id,
    question_id,
    answer,
  };
  answers.set(slot, payload);
  answering.add(slot);
  for (const control of form.querySelectorAll<HTMLButtonElement | HTMLTextAreaElement>("button, textarea")) {
    control.disabled = true;
  }
  void (async () => {
    let message = "";
    try {
      await api.answer(id, payload);
    } catch (error) {
      message = errorMessage(error, "The answer could not be sent.");
      const code = errorCode(error);
      if (code === "invalid_question_answer" || code === "key_reuse") answers.delete(slot);
    }
    try {
      if (!disposed && currentId === id) await review(id, { fresh: true });
    } catch {
      message ||= "Call review could not be refreshed. Please retry.";
    }
    answering.delete(slot);
    if (disposed || currentId !== id) return;
    const current = [...requireElement("phoneReview").querySelectorAll<HTMLFormElement>("[data-question]")].find(
      (row) => row.dataset.question === question_id,
    );
    if (current) {
      const status = current.querySelector<HTMLElement>("[role=status]");
      const submit = current.querySelector<HTMLButtonElement>("button");
      const textarea = current.querySelector<HTMLTextAreaElement>("textarea");
      if (status) status.textContent = message;
      if (submit) submit.disabled = false;
      if (textarea) {
        textarea.disabled = false;
        textarea.readOnly = answers.has(slot);
        if (!answers.has(slot)) textarea.value = answer;
      }
    } else if (message) {
      notice(message);
    }
  })();
}

function wirePhoneCalls(): void {
  const activeStore = store;
  const activeRecorder = recorder;
  if (!activeStore || !activeRecorder) return;
  requireElement("phoneImport").onsubmit = (event) => {
    event.preventDefault();
    void run(async () => {
      const fileInput = requireInput("phoneFile");
      const audio = fileInput.files?.[0];
      if (!audio) throw new Error("Choose a recording file.");
      const timestamp = new Date().toISOString();
      const started = new Date(requireInput("phoneStarted").value).toISOString();
      const consent = new Date(requireInput("phoneConsentAt").value).toISOString();
      if (Date.parse(consent) > Date.parse(started)) {
        throw new Error("Consent must be announced before the recording begins.");
      }
      const meta = await metadata(audio, started, consent);
      await activeStore.put({
        scope,
        tour_id,
        id: crypto.randomUUID(),
        name: audio.name,
        audio,
        metadata: meta,
        status: "local",
        captured_at: timestamp,
      });
      notice("Recording saved on this device. Transfer when ready.");
      fileInput.value = "";
      requireInput("phoneConsent").checked = false;
    });
  };
  requireButton("phoneRecord").onclick = () => {
    if (!requireInput("phoneConsent").checked) {
      notice("Confirm that everyone was told before recording.");
      return;
    }
    void run(async () => {
      await activeRecorder.start({ scope, tour_id, consent_announced_at: new Date().toISOString() });
      await acquireWakeLock();
      requireInput("phoneConsent").checked = false;
    });
  };
  requireButton("phoneStop").onclick = () => {
    activeRecorder.stop();
    notice("Recording stopped. Review the saved audio before transferring.");
  };
  requireElement("phoneOpen").onsubmit = (event) => {
    event.preventDefault();
    void run(async () => {
      await review(reviewId(requireInput("phoneSession").value.trim()));
      if (!disposed) requireElement("phoneOpen").hidden = true;
    });
  };
  const callsHost = requireElement("phoneCalls");
  callsHost.addEventListener("submit", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const form = target.closest<HTMLFormElement>("[data-question]");
    if (!form) return;
    event.preventDefault();
    handleQuestionSubmit(form);
  });
  callsHost.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest<HTMLButtonElement>("button");
    if (!button) return;
    const statusId = button.dataset.status;
    if (statusId) {
      void run(async () => {
        const row = (await storedNotes(activeStore)).find((r) => r.id === statusId);
        if (row?.session_id) await applyStatus(row.id, asCallSession(await api.status(row.session_id)));
      });
    }
    const transferId = button.dataset.transfer;
    if (transferId) {
      void run(async () => {
        transferringId = transferId;
        await pending();
        try {
          await transfer(transferId);
        } catch (error) {
          const row = (await storedNotes(activeStore)).find((r) => r.id === transferId);
          if (row?.status !== "queued") await patchNote(transferId, { status: "failed" });
          throw error;
        } finally {
          transferringId = null;
        }
      });
    }
    if (button.id === "phoneAnother") {
      requireElement("phoneOpen").hidden = false;
      requireInput("phoneSession").focus();
    }
    if (button.id === "phoneRefresh" && currentId) {
      const id = currentId;
      void run(() => review(id));
    }
  });
}

async function start(): Promise<void> {
  if (resolveDealroomBoot(location).mode !== "live") {
    notice("Phone capture needs a signed-in connection. Local previews use synthetic recordings only.");
    return;
  }
  const session = await api.session();
  if (disposed) return;
  const actor =
    typeof session === "object" &&
    session !== null &&
    "actor" in session &&
    typeof session.actor === "object" &&
    session.actor !== null &&
    "slug" in session.actor &&
    typeof session.actor.slug === "string"
      ? session.actor.slug
      : "";
  if (actor !== "joe" && actor !== "dell") {
    throw new Error("Sign in as an authorized partner to capture a call.");
  }
  ({ store, scope } = openPhoneCallAudio(actor));
  const activeStore = store;
  client = createLiveClient({ selfActor: actor });
  recorder = createDayRecorder({
    window,
    store: activeStore,
    maxDurationMs: 60 * 60_000,
    maxBytes: 50 * 1024 * 1024,
    onChange: () => {
      if (disposed) return;
      const active = Boolean(recorder?.active);
      requireElement("phoneStop").hidden = !active;
      requireButton("phoneRecord").disabled = active;
      if (!active) releaseWakeLock();
      void pending().catch((error: unknown) => notice(errorMessage(error, "Call could not be updated.")));
    },
    onError: (message, note) => {
      notice(message);
      if (note) {
        void patchNote(note.id, { interrupted: true, stop_reason: "error" }).catch((error: unknown) => {
          const name = errorName(error);
          if (name !== "AbortError" && name !== "SecurityError" && name !== "QuotaExceededError") {
            console.warn("Could not save the call recording interruption", { name });
          }
        });
      }
    },
  });
  requireButton("phoneSave").disabled = false;
  requireButton("phoneRecord").disabled = false;
  notice("");
  await pending();
  if (disposed) return;
  wirePhoneCalls();
  const id = new URL(location.href).searchParams.get("session");
  if (id) await review(id);
}

window.addEventListener(
  "doctorcre-session-invalidated",
  () => {
    disposed = true;
    guide?.dispose();
    answers.clear();
    answering.clear();
    reviewPresence.dispose();
    releaseWakeLock();
    recorder?.dispose();
    void store?.close();
    document.getElementById("phoneCalls")?.replaceChildren();
  },
  { once: true },
);
// eslint-disable-next-line no-restricted-syntax -- Visibility changes only manage the active recorder's wake lock.
document.addEventListener("visibilitychange", () => {
  if (!recorder?.active) return;
  if (!document.hidden) void acquireWakeLock();
  else if (!wakeLock || wakeLock.released) recorder.stop("hidden");
});
document.addEventListener("freeze", () => recorder?.stop("hidden"));
window.addEventListener("pagehide", (event) => {
  recorder?.stop("hidden");
  releaseWakeLock();
  if (!disposed && !event.persisted) {
    disposed = true;
    reviewPresence.dispose();
    guide?.dispose();
  }
});
void start().catch((error: unknown) => notice(errorMessage(error, "Call page could not start.")));
