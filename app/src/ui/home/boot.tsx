import type { DocLinkRequest } from "../doc-link";
import { createDraftEdits, type ReviewDraftStore } from "./draft-edits.ts";
import type { StepOwnerRead } from "./engine-review.ts";
import { fixtureInboxRpc } from "./fixture.tsx";
import { inboxRefusal, markHomeReady, mountInbox } from "./home.tsx";
import { startHomeBoot } from "./home-boot.ts";
import { createInboxClient } from "./inbox.tsx";

type Rpc = (name: string, args: unknown, signal?: AbortSignal) => Promise<unknown>;
type McpResult = { kind: string; status?: number; isError?: boolean; payload?: unknown };
const sibling = (path: string) => import(/* runtime module beside ui-inbox.js */ new URL(path, import.meta.url).href);

export async function bootInbox(host: HTMLElement) {
  const legacy = new Set([
    "homeCallTasks",
    "homeEmailFollowups",
    "homeOverdueReviews",
    "homeBrief",
    "homeMeetingReviews",
    "homeMissingNextStep",
    "homeCalendar",
    "homeMeetings",
    "homeCallOutcomes",
    "homeInvoices",
    "homeIntroductions",
    "homeContactReasons",
    "homeLeads",
    "dealAttention",
    "dealFlags",
    "homeEmailActivity",
    "homeReplyOutcomes",
  ]);
  const migrate = () => {
    if (location.pathname !== "/" || !legacy.has(location.hash.slice(1))) return false;
    if (document.documentElement.hasAttribute("data-home-today-from-engine")) {
      history.replaceState(history.state, "", location.pathname + location.search);
      return false;
    }
    location.replace(`/review-workflows${location.search}${location.hash}`);
    return true;
  };
  if (migrate()) return;
  addEventListener("hashchange", migrate);
  try {
    const { resolveDealroomBoot } = await sibling("./ui-boot-mode.generated.js");
    let rpc: Rpc = fixtureInboxRpc();
    let stepOwners: StepOwnerRead | undefined;
    let reviewDraftStore: ReviewDraftStore | undefined;
    let docLinkRequest: DocLinkRequest | undefined;
    let fetchEngine: Parameters<typeof createInboxClient>[3];
    const boot = resolveDealroomBoot(location);
    let actor: "joe" | "dell" | null = null;
    let readOnly = false;
    if (boot.mode === "fixture") actor = boot.options?.selfActor === "dell" ? "dell" : "joe";
    if (boot.mode === "live") {
      const [{ privateSession }, { createMcpRequests }] = await Promise.all([
        sibling("./ui-private-session.generated.js"),
        import("../js/mcp-requests.ts"),
      ]);
      const session = privateSession();
      const bootRead = startHomeBoot(location, document, (path, init) => session.fetch(path, init));
      if (bootRead) session.preload(bootRead);
      fetchEngine = session.fetch;
      const verified = await session.verify();
      readOnly = verified.read_only === true;
      const slug: unknown = verified?.actor?.slug;
      actor = slug === "joe" || slug === "dell" ? slug : null;
      stepOwners = {
        actor,
        async read(signal) {
          const response = await session.fetch("/api/engine/deals/step-owners", {
            signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
          });
          return response.ok ? response.json() : null;
        },
      };
      reviewDraftStore = session;
      if (session.engineSignIn) docLinkRequest = session.fetch;
      const request = createMcpRequests();
      rpc = async (name, args, signal) => {
        const result: McpResult = await request(name, args, { signal, timeoutMs: 10000 });
        if (result.kind !== "payload") {
          const status = result.status;
          if (name === "decide-engine-home-proposal" && status !== undefined && status >= 400 && status < 500) {
            const payload = result.payload && typeof result.payload === "object" ? result.payload : {};
            throw Object.assign(Error("Suggestion refused."), { payload: { ...payload, http_status: status } });
          }
          throw Error("Server confirmation unavailable.");
        }
        if (result.isError) {
          const code =
            result.payload && typeof result.payload === "object" && "error" in result.payload
              ? result.payload.error
              : null;
          throw Object.assign(Error(inboxRefusal(code)), { payload: result.payload });
        }
        return result.payload;
      };
    }
    const drafts = createDraftEdits(reviewDraftStore);
    mountInbox(
      host,
      createInboxClient(rpc, drafts.clearFilingReasons, stepOwners, fetchEngine),
      docLinkRequest,
      drafts,
      actor,
      readOnly,
    );
  } catch {
    host.replaceChildren();
    const notice = document.createElement("p");
    notice.setAttribute("role", "alert");
    notice.textContent = "Inbox unavailable. Sign in or refresh to try again.";
    const link = document.createElement("a");
    link.href = "/auth/login";
    link.textContent = "Sign in";
    host.append(notice, link);
    if (location.pathname === "/") markHomeReady(host);
  }
}
