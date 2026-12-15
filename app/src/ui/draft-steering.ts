import type { DraftRewriteRequest, DraftRewriteTarget, DraftText } from "../../../shared/doc.ts";
import { isRecord } from "./home/record.ts";

const path = "/api/engine/doc/draft-rewrites";
const unavailable = "Doc’s Mac is unavailable. Try again when it’s connected.";
const failed = "Doc couldn’t rewrite this draft. Try again.";

async function readResponse(response: Response) {
  if (response.status === 409) throw Error("This draft changed. Review the latest version before rewriting.");
  if (response.status === 400) throw Error("Check the subject, message and rewrite instruction.");
  if (!response.ok) throw Error(response.status === 404 ? "This draft is no longer available." : unavailable);
  const data: unknown = await response.json();
  if (!isRecord(data)) throw Error(failed);
  return data;
}

function wait(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    // eslint-disable-next-line no-restricted-syntax -- A single 500 ms delay is cleared on abort or editor close.
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, 500);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
}

export async function requestRewrite(
  target: DraftRewriteTarget,
  { subject, body }: DraftText,
  instruction: string,
  signal: AbortSignal,
  onStatus?: (state: "queued" | "working") => void,
): Promise<DraftText> {
  const timeout = AbortSignal.timeout(60_000);
  const active = AbortSignal.any([signal, timeout]);
  const request: DraftRewriteRequest = { target, subject, body, instruction, idempotency_key: crypto.randomUUID() };
  const { sessionFetch } = await import(new URL("./private-session.js", import.meta.url).href);
  async function send(url: string, init?: RequestInit) {
    active.throwIfAborted();
    const response: Response = await sessionFetch(url, { ...init, signal: active }).catch(() => {
      throw Error(unavailable);
    });
    active.throwIfAborted();
    return readResponse(response);
  }
  try {
    onStatus?.("queued");
    const { id } = await send(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
    if (id !== request.idempotency_key) throw Error(failed);
    // eslint-disable-next-line no-restricted-syntax -- Poll through sessionFetch at most twice a second until the 60-second deadline.
    while (true) {
      await wait(active);
      const data = await send(`${path}/${id}`);
      active.throwIfAborted();
      if (data.state === "answered" && typeof data.subject === "string" && typeof data.body === "string")
        return { subject: data.subject, body: data.body };
      if (data.state !== "queued" && data.state !== "working") throw Error(failed);
      onStatus?.(data.state);
    }
  } catch (error) {
    if (timeout.aborted) throw Error(unavailable);
    throw error;
  }
}
