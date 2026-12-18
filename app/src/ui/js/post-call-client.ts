import { readWithDeadline } from "./current-read.ts";

export const CALL_MODE_URL = "http://127.0.0.1:4682";
export const CALL_MODE_HEADER = Object.freeze({ "X-CARR-Call-Mode": "deal-room-v1" });
// Every state the companion reports (call-mode.py session_status). A post-call
// state is still a reachable recorder; refusing one hid Call Mode as offline.
export const CALL_MODE_STATES: readonly string[] = Object.freeze([
  "idle",
  "recording",
  "transcribing",
  "ready_to_extract",
  "awaiting_context",
  "ready_review",
  "held_review",
  "blocked",
  "needs_attention",
  "filed",
  "state_unknown",
]);

type CompanionInit = RequestInit & { targetAddressSpace?: string };
type CompanionFetch = (url: string, init: CompanionInit) => Promise<Response>;
type CompanionOptions = { fetchImpl?: CompanionFetch; timeoutMs?: number | undefined; fallback?: string };

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;

const isBody = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

async function companionBody(response: Response, fallback: string): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw Object.assign(new Error("Invalid companion response"), {
      status: response.ok ? undefined : response.status,
    });
  }
  if (!response.ok) {
    throw Object.assign(new Error(String(field(body, "error") || fallback)), {
      status: response.status,
      payload: body,
    });
  }
  if (!isBody(body)) throw new Error("Invalid companion response");
  return body;
}

function companionFailure(cause: unknown, write: boolean, fallback: string): Error {
  const status = field(cause, "status");
  const code = field(cause, "code");
  const unknown = write && (!status || (typeof status === "number" && status >= 500));
  const message =
    code === "read_timeout"
      ? "Local Call Mode timed out."
      : status
        ? fallback
        : "Local Call Mode could not read the companion response.";
  const advice = unknown
    ? " Outcome unknown. Check local state or the report before retrying."
    : " Retry to check the local companion.";
  return Object.assign(new Error(`${message}${advice}`), { cause, status, outcomeUnknown: unknown, code });
}

// One deadline includes headers and JSON, even when the transport ignores abort.
export async function requestCompanion(
  url: string,
  init: CompanionInit = {},
  { fetchImpl = fetch, timeoutMs = 15000, fallback = "Call Mode request failed." }: CompanionOptions = {},
): Promise<Record<string, unknown>> {
  const write = init.method === "POST";
  try {
    return await readWithDeadline(
      async (signal) =>
        companionBody(await fetchImpl(url, { targetAddressSpace: "loopback", ...init, signal }), fallback),
      { timeoutMs },
    );
  } catch (cause) {
    throw companionFailure(cause, write, fallback);
  }
}
