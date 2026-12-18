import { sessionFetch } from "./private-session.ts";

const PREFIX = "/api/v1/call-sessions";
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

export const sessionId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);

function verifiedSession(value: unknown, id?: string): Record<string, unknown> {
  if (
    !isRecord(value) ||
    value.schema_version !== 1 ||
    !sessionId(value.session_id) ||
    (id && value.session_id !== id) ||
    typeof value.state !== "string" ||
    !value.state ||
    typeof value.transferred !== "boolean" ||
    typeof value.filed !== "boolean"
  ) {
    throw new Error("Call status could not be verified. Saved audio has been kept.");
  }
  return value;
}

const UPLOAD_MESSAGES: Readonly<Record<string, string>> = {
  handoff_full: "The upload queue is full. Try again later. Your audio stays on this device.",
  upload_rate_limit: "Too many uploads in a short time. Wait a minute and try again.",
  recording_mismatch: "This recording does not match the upload already in progress. Your audio stays on this device.",
  daily_admission_limit: "Daily recording limit reached. Your audio is still on this device.",
};

const ANSWER_MESSAGES: Readonly<Record<string, string>> = {
  question_already_resolved: "This question has already been answered.",
  question_not_found: "This question is no longer available.",
  not_found: "This call is unavailable or belongs to another partner.",
  invalid_question_answer: "This answer is invalid. Check it and try again.",
  key_reuse: "This answer could not be accepted. Refresh the call and try again.",
};

const STATUS_MESSAGES: Readonly<Record<number, string>> = {
  400: "This recording could not be accepted. Check its length and file before trying again.",
  413: "This recording is too large. Choose a file up to 50 MiB.",
  415: "This audio format is not supported. Try an MP4, WAV, MP3 or WebM recording.",
  409: "An upload is already in progress or this recording does not match. Your audio stays on this device.",
  429: "The upload queue is full or too many uploads were attempted. Try again later.",
};

async function responseError(response: Response, path: string): Promise<Error> {
  const errorBody: unknown = await response.json().catch(() => ({}));
  const error = isRecord(errorBody) && typeof errorBody.error === "string" ? errorBody.error : undefined;
  if (path.endsWith("/answers")) {
    return Object.assign(
      new Error((error && ANSWER_MESSAGES[error]) || "The answer could not be sent. Please retry."),
      {
        code: error,
      },
    );
  }
  const message =
    (error && UPLOAD_MESSAGES[error]) ||
    STATUS_MESSAGES[response.status] ||
    "Call service unavailable. Your saved audio stays on this device.";
  return new Error(message);
}

function verifyAnswerResponse(value: unknown, bodyText: RequestInit["body"], id?: string): unknown {
  const body: unknown = typeof bodyText === "string" ? JSON.parse(bodyText) : null;
  if (
    !isRecord(value) ||
    !isRecord(body) ||
    value.ok !== true ||
    value.session_id !== id ||
    value.question_id !== body.question_id ||
    value.answer !== body.answer
  ) {
    throw new Error("The answer could not be confirmed. Please retry.");
  }
  return value;
}

function verifyReportFields(session: Record<string, unknown>): void {
  const report = session.report;
  const validReport =
    !report ||
    (isRecord(report) &&
      typeof report.summary === "string" &&
      (["decisions", "open_questions"] as const).every(
        (key) => Array.isArray(report[key]) && report[key].every((item) => typeof item === "string"),
      ));
  if (!Array.isArray(session.actions) || !Array.isArray(session.deal_updates) || !validReport) {
    throw new Error("Call report could not be verified. Refresh review to retry.");
  }
}

export function createPhoneCallClient() {
  async function request(path: string, init: RequestInit = {}, id?: string): Promise<unknown> {
    let response: Response;
    try {
      response = await sessionFetch(path, {
        ...init,
        credentials: "same-origin",
        signal: AbortSignal.timeout(init.method === "PUT" ? 130000 : 15000),
      });
    } catch {
      throw new Error(
        path.endsWith("/answers")
          ? "The answer could not be sent. Please retry."
          : "The call service did not respond. Your saved audio stays on this device.",
      );
    }
    if (!response.ok) throw await responseError(response, path);
    const value: unknown = await response.json();
    if (path === "/auth/session") return value;
    if (path.endsWith("/answers")) return verifyAnswerResponse(value, init.body, id);
    const session = verifiedSession(value, id);
    if (path.endsWith("/report")) verifyReportFields(session);
    return session;
  }

  function path(id: string): string {
    if (!sessionId(id)) throw new Error("Enter a valid call session ID.");
    return `${PREFIX}/${id}`;
  }

  return {
    session: () => request("/auth/session"),
    admit: (metadata: unknown) =>
      request(PREFIX, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(metadata),
      }),
    transfer: (id: string, audio: BodyInit, mime: string) =>
      request(`${path(id)}/transfer`, { method: "PUT", headers: { "content-type": mime }, body: audio }, id),
    status: (id: string) => request(path(id), {}, id),
    answer: (id: string, body: unknown) =>
      request(
        `${path(id)}/answers`,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
        id,
      ),
    report: (id: string) => request(`${path(id)}/report`, {}, id),
  };
}
