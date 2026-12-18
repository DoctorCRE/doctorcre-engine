import { readWithDeadline } from "../../../js/auto-refresh.mjs";
import { fetchPartnerIdentity, type SessionFetch, sessionFetch } from "../../../js/private-session.js";
import { validateTourDetail } from "./planner-client.ts";

type ReadOptions = { signal?: AbortSignal | undefined; timeoutMs?: number | undefined };
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object";

export function createDayClient({ fetchImpl = sessionFetch }: { fetchImpl?: SessionFetch } = {}) {
  let scope: string | null = null;
  async function read(path: string, options: ReadOptions = {}): Promise<unknown> {
    return readWithDeadline(async (signal) => {
      const init: RequestInit = { credentials: "same-origin", cache: "no-store", signal };
      const response = await (path === "/auth/session" ? fetchPartnerIdentity(init, fetchImpl) : fetchImpl(path, init));
      if ([401, 403].includes(response.status)) {
        scope = null;
        throw Object.assign(new Error("sign_in_required"), { authentication: true });
      }
      if (!response.ok) throw Object.assign(new Error("unavailable"), { transport: response.status >= 500 });
      return response.json();
    }, options);
  }
  return {
    get scope() {
      return scope;
    },
    // No upload endpoint or transcription/dual-filing receipt is deployed or
    // pinned. This surface supports local capture only.
    capabilities: Object.freeze({ voiceNotes: false }),
    async session(options?: ReadOptions) {
      const session = await read("/auth/session", options);
      const actor = object(session) && object(session.actor) ? session.actor : undefined;
      if (!object(session) || !session.csrf_token || !actor?.slug) {
        scope = null;
        throw Object.assign(new Error("session_invalid"), { authentication: true });
      }
      const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(session.csrf_token)));
      scope = [...new Uint8Array(hash)].map((n) => n.toString(16).padStart(2, "0")).join("");
      return { scope, user_ref: String(actor.slug) };
    },
    async tour(id: string, options?: ReadOptions) {
      if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) throw new Error("invalid_tour");
      const body = await read(`/api/tours/detail?tour_id=${encodeURIComponent(id)}`, options);
      return validateTourDetail((object(body) && body.data) || body, id);
    },
  };
}
export type DayClient = ReturnType<typeof createDayClient>;
