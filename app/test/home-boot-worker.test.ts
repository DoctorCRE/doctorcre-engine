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

function home(engine: (request: Request) => Promise<Response>, appEnv?: string) {
  const seen: string[] = [];
  const partnerApp: Binding = {
    fetch: (request) => {
      const url = new URL(request.url);
      seen.push(url.pathname + url.search);
      return engine(request);
    },
  };
  const env = {
    ...(appEnv === undefined ? {} : { APP_ENV: appEnv }),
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

test("GET / stamps data-home-boot in staging and production without awaiting or calling /api/engine/home/boot", async () => {
  for (const appEnv of ["staging", "production"]) {
    const { open, seen } = home(async (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/api/engine/home/boot") {
        return new Promise(() => {});
      }
      return Response.json(session);
    }, appEnv);
    const response = await open("/");
    assert.equal(response.status, 200, appEnv);
    const html = await response.text();
    assert.match(html, /id="doctorcre-session"/, appEnv);
    assert.match(html, /<html\b[^>]* data-home-boot=""/, appEnv);
    assert.doesNotMatch(html, /doctorcre-home-boot/, appEnv);
    assert.deepEqual(seen, ["/auth/session"], appEnv);
  }
});

test("GET / omits data-home-boot in fixture, preview, and unnamed environments", async () => {
  for (const appEnv of ["fixture", "preview", undefined]) {
    const { open } = home(async () => Response.json(session), appEnv);
    const response = await open("/");
    assert.equal(response.status, 200, String(appEnv));
    assert.doesNotMatch(await response.text(), /data-home-boot/, String(appEnv));
  }
});

test("GET /api/engine/home/boot forwards to the Engine with session cookie and no-store", async () => {
  const { open, seen } = home(async (request) => {
    const { pathname } = new URL(request.url);
    assert.equal(pathname, "/api/engine/home/boot");
    assert.equal(request.headers.get("cookie"), "__Host-doctorcre_session=synthetic");
    return Response.json(reads);
  }, "staging");
  const response = await open("/api/engine/home/boot");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), reads);
  assert.deepEqual(seen, ["/api/engine/home/boot"]);
});

test("cover, fixture and chart views, and other pages omit data-home-boot and never call Home boot during HTML render", async () => {
  const { open, seen } = home(async () => Response.json(session), "production");
  for (const path of ["/?cover=other", "/?mode=fixture", "/?mode=live", "/?view=charts", "/deals"]) {
    const response = await open(path);
    assert.equal(response.status, 200, path);
    const html = await response.text();
    assert.doesNotMatch(html, /data-home-boot/, path);
    assert.doesNotMatch(html, /doctorcre-home-boot/, path);
  }
  assert.ok(!seen.some((path) => path.startsWith("/api/engine/home/boot")));
});
