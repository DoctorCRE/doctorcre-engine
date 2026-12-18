import { readWithDeadline } from "./current-read.ts";
import { CALL_MODE_HEADER, CALL_MODE_URL, requestCompanion } from "./post-call-client.ts";
import { type SessionFetch, sessionFetch } from "./private-session.ts";

type CompanionFetch = (url: string, init: RequestInit & { targetAddressSpace?: string }) => Promise<Response>;

export type PostCallClientOptions = {
  loopbackUrl?: string | undefined;
  fetchImpl?: CompanionFetch | undefined;
  postHeaders?: Record<string, string> | undefined;
  timeoutMs?: number | undefined;
  engineFetch?: SessionFetch | undefined;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const errorStatus = (error: unknown): unknown => (isRecord(error) ? error.status : undefined);

export function createPostCallClient(options: PostCallClientOptions = {}) {
  const loopback = (options.loopbackUrl || CALL_MODE_URL).replace(/\/$/u, "");
  const fetchImpl: CompanionFetch = options.fetchImpl || fetch;
  const postHeaders: Record<string, string> = {
    "content-type": "application/json",
    ...CALL_MODE_HEADER,
    ...(options.postHeaders || {}),
  };

  function loopbackFetch(path: string, init: RequestInit & { targetAddressSpace?: string } = {}) {
    return requestCompanion(`${loopback}${path}`, init, { fetchImpl, timeoutMs: options.timeoutMs });
  }

  const capturePath = (session: string) => `/api/engine/call-captures/${encodeURIComponent(session)}`;
  const engineFetch: SessionFetch = options.engineFetch || sessionFetch;
  const engine = (path: string, body?: unknown): Promise<unknown> =>
    readWithDeadline(
      async (signal) => {
        const response = await engineFetch(path, {
          signal,
          ...(body !== undefined
            ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
            : {}),
        });
        if (!response.ok) {
          throw Object.assign(new Error("The Engine could not confirm this call action."), { status: response.status });
        }
        return response.json();
      },
      { timeoutMs: options.timeoutMs },
    );

  async function draftDecision(
    session: string,
    draft: string,
    contentHash: string,
    decision: "approve" | "dismiss",
  ): Promise<void> {
    const receipt = await engine(`${capturePath(session)}/drafts/${encodeURIComponent(draft)}/decision`, {
      decision,
      content_hash: contentHash,
    });
    if (
      !isRecord(receipt) ||
      receipt.effect_key !== draft ||
      receipt.status !== (decision === "approve" ? "approved" : "dismissed")
    ) {
      throw new Error("The Engine returned a different draft decision.");
    }
  }

  function createOutlookDraft(session: string, draftId: string, approvedContentHash: string) {
    return loopbackFetch(`/api/post-call/drafts/${encodeURIComponent(draftId)}/create`, {
      method: "POST",
      headers: postHeaders,
      body: JSON.stringify({ session, approved_content_hash: approvedContentHash }),
    });
  }

  async function companionGrant(source: string): Promise<string> {
    const access = await engine(`${capturePath(source)}/companion-access`, {});
    const grant = isRecord(access) && typeof access.grant === "string" ? access.grant : "";
    if (!/^\d{1,12}\.[a-f0-9]{64}$/u.test(grant)) {
      throw new Error("The Engine did not authorize this recording.");
    }
    return grant;
  }

  const nativeFetch = (path: string, body?: unknown, grant?: string) =>
    loopbackFetch(`/api/engine-capture/${path}`, {
      headers: {
        "X-DoctorCRE-Call-Mode": "1",
        ...(grant ? { "X-DoctorCRE-Capture-Grant": grant } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { method: "POST", body: JSON.stringify(body) } : {}),
    });

  return {
    async publishCallContext(context: unknown, native = false) {
      if (native) return nativeFetch("context", context);
      return loopbackFetch("/api/call-context", {
        method: "POST",
        headers: postHeaders,
        body: JSON.stringify(context),
      });
    },

    async getStatus(session: string) {
      const body = await loopbackFetch(`/api/post-call?session=${encodeURIComponent(session)}`, {
        headers: { ...CALL_MODE_HEADER },
      });
      const status = isRecord(body.status) ? body.status.state : body.status || body.state;
      if (typeof status !== "string" || !status) throw new Error("Post-call report unavailable: invalid status.");
      return body;
    },

    async syncStatus(session: string) {
      return loopbackFetch("/api/post-call/sync", {
        method: "POST",
        headers: postHeaders,
        body: JSON.stringify({ session }),
      });
    },

    async getNativeStatus(session: string, current: () => boolean = () => true) {
      const status = await nativeFetch(`status?session=${encodeURIComponent(session)}`);
      const state = isRecord(status.status) && typeof status.status.state === "string" ? status.status.state : "";
      if (!current() || !["ready_review", "filed"].includes(state)) return status;
      const claim = status.claim_pending === true ? await nativeFetch("context", { session }) : status;
      const source = typeof claim.source_session_id === "string" ? claim.source_session_id : "";
      if (!source || !current()) return status;
      const grant = await companionGrant(source).catch((error: unknown) => {
        if (errorStatus(error) !== 404) throw error;
        return null;
      });
      if (!grant || !current()) return { status: status.status, outcome: "unavailable" };
      return nativeFetch("sync", { session }, grant);
    },

    createOutlookDraft,
    getCaptureReview: (session: string) => engine(capturePath(session)),
    dismissDraft: (session: string, draft: string, contentHash: string) =>
      draftDecision(session, draft, contentHash, "dismiss"),
    async approveAndCreateDraft(
      source: string,
      session: string,
      draft: string,
      contentHash: string,
      current: () => boolean = () => true,
    ) {
      await draftDecision(source, draft, contentHash, "approve");
      if (!current()) throw new Error("This call review is no longer open.");
      const grant = await companionGrant(source);
      if (!current()) throw new Error("This call review is no longer open.");
      const result = await nativeFetch(
        `drafts/${encodeURIComponent(draft)}/create`,
        { session, approved_content_hash: contentHash },
        grant,
      );
      if (result.status !== "created" && result.idempotent !== true) {
        throw new Error("Check Outlook before retrying this draft.");
      }
      return result;
    },
    async undoCaptureEffect(session: string, effect: string): Promise<void> {
      const receipt = await engine(`${capturePath(session)}/effects/${encodeURIComponent(effect)}/undo`, {});
      if (!isRecord(receipt) || receipt.effect_key !== effect || receipt.status !== "undone") {
        throw new Error("The Engine could not confirm Undo.");
      }
    },
    async resolveQuestion(session: string, questionId: string, resolution: unknown) {
      return loopbackFetch(`/api/post-call/questions/${encodeURIComponent(questionId)}/resolve`, {
        method: "POST",
        headers: postHeaders,
        body: JSON.stringify({ session, resolution }),
      });
    },
  };
}
