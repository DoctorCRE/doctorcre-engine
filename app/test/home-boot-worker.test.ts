import assert from "node:assert/strict";
import test from "node:test";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";

type Binding = { fetch(request: Request): Promise<Response> };
type WorkerModule = {
  handleDoctorcreRequest(request: Request, env: object): Promise<Response>;
};
function isWorkerModule(value: unknown): value is WorkerModule {
  return typeof value === "object" && value !== null && "handleDoctorcreRequest" in value;
}
const workerModule: unknown = await import(import.meta.resolve("../src/worker.js"));
if (!isWorkerModule(workerModule)) throw new Error("Missing handleDoctorcreRequest");
const { handleDoctorcreRequest } = workerModule;

Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });

const HOST = "doctorcre-app-staging.joe-bookout-carr-us.workers.dev";
const page = "<!doctype html><html><head><title>Home</title></head><body><main></main></body></html>";
const session = { actor: { slug: "joe" }, csrf_token: "synthetic-token" };
const reads = {
  "/api/engine/home/today": { ok: true, today: "2026-12-18" },
};

function home(engine: (request: Request) => Promise<Response>) {
  const seen: string[] = [];
  const partnerApp: Binding = {
    fetch: (request) => {
      const url = new URL(request.url);
      seen.push(url.pathname + url.search);
      return engine(request);
    },
  };
  const env = {
    APP_ENV: "staging",
    GIT_SHA: "1".repeat(40),
    PARTNER_APP: partnerApp,
    ASSETS: { fetch: async () => new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } }) },
  };
  const open = (path: string) =>
    handleDoctorcreRequest(
      new Request(`https://${HOST}${path}`, { headers: { cookie: "__Host-doctorcre_session=synthetic" } }),
      env,
    );
  return { open, seen };
}

test("GET / completes without awaiting or calling /api/engine/home/boot", async () => {
  const { open, seen } = home(async (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/engine/home/boot") {
      return new Promise(() => {});
    }
    return Response.json(session);
  });
  const response = await open("/");
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /id="doctorcre-session"/);
  assert.doesNotMatch(html, /doctorcre-home-boot/);
  assert.deepEqual(seen, ["/auth/session"]);
});

test("GET /api/engine/home/boot forwards to the Engine with session cookie and no-store", async () => {
  const { open, seen } = home(async (request) => {
    const { pathname } = new URL(request.url);
    assert.equal(pathname, "/api/engine/home/boot");
    assert.equal(request.headers.get("cookie"), "__Host-doctorcre_session=synthetic");
    return Response.json(reads);
  });
  const response = await open("/api/engine/home/boot");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), reads);
  assert.deepEqual(seen, ["/api/engine/home/boot"]);
});

test("cover, fixture and chart views, and other pages never call Home boot during HTML render", async () => {
  const { open, seen } = home(async () => Response.json(session));
  for (const path of ["/?cover=other", "/?mode=fixture", "/?view=charts", "/deals"]) {
    const response = await open(path);
    assert.equal(response.status, 200, path);
    assert.doesNotMatch(await response.text(), /doctorcre-home-boot/, path);
  }
  assert.ok(!seen.some((path) => path.startsWith("/api/engine/home/boot")));
});
