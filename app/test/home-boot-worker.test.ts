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
  "/api/engine/home/today": { title: "</script><script>alert(1)</script><!-- & \u2028\u2029 >" },
};
const bootScript = (html: string) =>
  /<script type="application\/json" id="doctorcre-home-boot">([^<]*)<\/script><\/body>/.exec(html)?.[1];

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

test("Home's first reads start beside the gate and close the page as an inert JSON block", async () => {
  let bootAsked: () => void = () => {};
  const asked = new Promise<void>((resolve) => {
    bootAsked = resolve;
  });
  const { open, seen } = home(async (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/engine/home/boot") {
      assert.equal(request.headers.get("cookie"), "__Host-doctorcre_session=synthetic");
      bootAsked();
      return Response.json(reads);
    }
    // The gate answers only once the boot read is under way.
    await asked;
    return Response.json(session);
  });
  const response = await open("/");
  assert.equal(response.status, 200);
  const html = await response.text();
  const text = bootScript(html);
  assert.ok(text);
  assert.doesNotMatch(text, /[<>&\u2028\u2029]/);
  assert.deepEqual(JSON.parse(text), reads);
  assert.match(html, /id="doctorcre-session"/);
  assert.deepEqual(seen.sort(), ["/api/engine/home/boot", "/auth/session"]);
});

test("cover, fixture and chart views, and other pages, never ask for Home boot reads", async () => {
  const { open, seen } = home(async () => Response.json(session));
  for (const path of ["/?cover=other", "/?mode=fixture", "/?view=charts", "/deals"]) {
    const response = await open(path);
    assert.equal(response.status, 200, path);
    assert.equal(bootScript(await response.text()), undefined, path);
  }
  assert.ok(!seen.some((path) => path.startsWith("/api/engine/home/boot")));
});

test("a refused gate drops the boot read unread, and a failed boot read leaves Home to read for itself", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  let cancelled = false;
  const refused = home(async (request) =>
    new URL(request.url).pathname === "/api/engine/home/boot"
      ? new Response(
          new ReadableStream({
            cancel() {
              cancelled = true;
            },
          }),
          { headers: { "content-type": "application/json" } },
        )
      : Response.json({ error: "not_authenticated" }, { status: 401 }),
  );
  const login = await refused.open("/");
  assert.equal(login.status, 302);
  assert.doesNotMatch(await login.text(), /doctorcre-home-boot/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cancelled, true);

  const failures: (() => Response)[] = [
    () => Response.json({ error: "database_unavailable" }, { status: 503 }),
    () => new Response("not json"),
    () => {
      throw new Error("Example network failure");
    },
  ];
  for (const fail of failures) {
    const { open } = home(async (request) =>
      new URL(request.url).pathname === "/api/engine/home/boot" ? fail() : Response.json(session),
    );
    const response = await open("/");
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.equal(bootScript(html), undefined);
    assert.match(html, /id="doctorcre-session"/);
  }
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments),
    [["Could not read Home boot reads."]],
  );
});
