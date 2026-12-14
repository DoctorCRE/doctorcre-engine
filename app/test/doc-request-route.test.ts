import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";

const deepLinkModule: unknown = await import(new URL("../js/notifications-model.js", import.meta.url).href);
const navigation: unknown = await import(new URL("../js/navigation.js", import.meta.url).href);
const routeModule: unknown = await import(new URL("../js/routes.js", import.meta.url).href);
const ids: unknown = await import(new URL("./doc-request-fixture.mjs", import.meta.url).href);
const { CONVERSATION, JOE_ASK, ANSWER } = z
  .object({
    CONVERSATION: z.string(),
    JOE_ASK: z.string(),
    ANSWER: z.string(),
  })
  .parse(ids);

type DeepLinkModule = { deepLinkView(path: string): { href: string | null; routed: boolean } };
function isDeepLinkModule(value: unknown): value is DeepLinkModule {
  return (
    typeof value === "object" && value !== null && "deepLinkView" in value && typeof value.deepLinkView === "function"
  );
}
type Navigation = { activeDestination(path: string): string };
function isNavigation(value: unknown): value is Navigation {
  return (
    typeof value === "object" &&
    value !== null &&
    "activeDestination" in value &&
    typeof value.activeDestination === "function"
  );
}
type Routes = { docRequestTarget(path: string): unknown; routeKey(path: string): string | null };
function isRoutes(value: unknown): value is Routes {
  return (
    typeof value === "object" &&
    value !== null &&
    "docRequestTarget" in value &&
    typeof value.docRequestTarget === "function" &&
    "routeKey" in value &&
    typeof value.routeKey === "function"
  );
}
type Binding = { fetch(request: Request): Promise<Response> };
type Worker = {
  handleDoctorcreRequest(request: Request, env: { PARTNER_APP: Binding; ASSETS: Binding }): Promise<Response>;
};
function isWorker(value: unknown): value is Worker {
  return (
    typeof value === "object" &&
    value !== null &&
    "handleDoctorcreRequest" in value &&
    typeof value.handleDoctorcreRequest === "function"
  );
}
const worker: unknown = await import("../src/worker.js");
if (!isWorker(worker) || !isNavigation(navigation) || !isDeepLinkModule(deepLinkModule) || !isRoutes(routeModule)) {
  throw new Error("Missing Doc route test exports");
}
const { handleDoctorcreRequest } = worker;
const { activeDestination } = navigation;
const { deepLinkView } = deepLinkModule;
const routes = routeModule;

Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });

const origin = "https://doctorcre-app-staging.joe-bookout-carr-us.workers.dev";
const link = (turn: string) => `/doc/conversations/${CONVERSATION}/turns/${turn}`;

test("historical Doc links use the partner session and preserve both identities", async () => {
  for (const turn of [JOE_ASK, ANSWER]) {
    const path = link(turn);
    const gates: string[] = [];
    const response = await handleDoctorcreRequest(new Request(origin + path), {
      PARTNER_APP: {
        fetch: async (req) => {
          gates.push(new URL(req.url).pathname);
          return new Response(null);
        },
      },
      ASSETS: { fetch: async (req) => new Response(new URL(req.url).pathname) },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(gates, ["/auth/session"]);
    assert.equal(await response.text(), "/doc-chats.html");
    assert.equal(deepLinkView(path).href, path);
    assert.deepEqual(routes.docRequestTarget(path), { id: CONVERSATION, targetMsgId: turn });
    assert.equal(activeDestination(path), "/doc-chats");
    assert.equal(routes.routeKey(path), "/doc/conversations/:conversation_id/turns/:msg_id");
  }
});

test("malformed links stay unrouted", () => {
  for (const path of [
    "/doc/conversations/not-a-uuid/turns/" + ANSWER,
    `/doc/conversations/${CONVERSATION}/turns/nope`,
    `/doc/conversations/${CONVERSATION}/turns/${ANSWER}/extra`,
  ]) {
    assert.equal(routes.docRequestTarget(path), null);
    assert.equal(deepLinkView(path).routed, false);
  }
  assert.equal(deepLinkView("/doc-conversations/" + CONVERSATION).href, "/doc-chats?id=" + CONVERSATION);
});

test("signed-out deep links retain the original turn in return_to", async () => {
  const path = link(ANSWER);
  const response = await handleDoctorcreRequest(new Request(origin + path), {
    PARTNER_APP: { fetch: async () => new Response(null, { status: 401 }) },
    ASSETS: {
      fetch: async () => {
        throw new Error("Unauthenticated asset access");
      },
    },
  });
  assert.equal(response.status, 302);
  const location = response.headers.get("location");
  if (!location) throw new Error("Missing sign-in redirect");
  assert.equal(new URL(location).searchParams.get("return_to"), path);
});
