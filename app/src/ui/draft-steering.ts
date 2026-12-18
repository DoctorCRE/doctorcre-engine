import type { AttributedDraft, DraftRewriteRequest } from "../../../shared/doc.ts";
import type { EmailRewrite } from "../../../shared/doc-writing.ts";
import { isRecord } from "./home/record.ts";

const unavailable = "Doc’s Mac is unavailable. Try again when it’s connected.";
const failed = "Doc couldn’t rewrite this draft. Try again.";

export class RewriteRefusal extends Error {}

export class WritingChanged extends RewriteRefusal {}
export class UnconfirmedRewrite extends Error {}

async function readResponse(response: Response, email: boolean) {
  if (email && response.status === 409) {
    const problem: unknown = await response.json().catch(() => null);
    if (isRecord(problem) && problem.error === "draft_changed")
      throw new WritingChanged("Writing context changed. Review the draft again.");
  }
  if (response.status === 409)
    throw new RewriteRefusal("This draft changed. Review the latest version before rewriting.");
  if (response.status === 400) throw new RewriteRefusal("Check the subject, message and rewrite instruction.");
  if (response.status === 404) throw new RewriteRefusal("This draft is no longer available.");
  if (!response.ok) throw Error(unavailable);
  const data: unknown = await response.json();
  if (!isRecord(data)) throw Error(failed);
  return data;
}

export function wait(signal: AbortSignal) {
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
  request: DraftRewriteRequest,
  signal: AbortSignal,
  onStatus?: (state: "queued" | "working") => void,
): Promise<AttributedDraft> {
  return pollRewrite(request, signal, onStatus, false, (data, id) => {
    if (data.state === "answered" && typeof data.subject === "string" && typeof data.body === "string")
      return { subject: data.subject, body: data.body, rewrite_id: id };
    return;
  });
}

export async function pollRewrite<T>(
  request: DraftRewriteRequest | EmailRewrite,
  signal: AbortSignal,
  onStatus: ((state: "queued" | "working") => void) | undefined,
  email: boolean,
  result: (data: Record<string, unknown>, id: string) => T | undefined,
): Promise<T> {
  const path = email ? "/api/engine/doc/email-rewrites" : "/api/engine/doc/draft-rewrites";
  const timeout = AbortSignal.timeout(60_000);
  const active = AbortSignal.any([signal, timeout]);
  const { sessionFetch } = await import(new URL("./ui-private-session.generated.js", import.meta.url).href);
  async function send(url: string, init?: RequestInit) {
    active.throwIfAborted();
    const response: Response = await sessionFetch(url, { ...init, signal: active }).catch(() => {
      if (init) throw new UnconfirmedRewrite(unavailable);
      throw Error(unavailable);
    });
    active.throwIfAborted();
    return readResponse(response, email);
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
      const answer = result(data, id);
      if (answer !== undefined) return answer;
      if (data.state === "failed") throw new RewriteRefusal(failed);
      if (data.state !== "queued" && data.state !== "working") throw Error(failed);
      onStatus?.(data.state);
    }
  } catch (error) {
    if (timeout.aborted) throw Error(unavailable);
    throw error;
  }
}
