import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { uiAssets } from "../scripts/ui-bundle.ts";

type FetchEvent = { request: Request; respondWith(value: Response | Promise<Response>): void };

type OfflineTourShellModule = {
  offlineTourShell(read: (path: string) => Promise<string>): Promise<{ files: string[]; cache: string }>;
};
function isOfflineTourShellModule(value: unknown): value is OfflineTourShellModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "offlineTourShell" in value &&
    typeof value.offlineTourShell === "function"
  );
}
const shellModule: unknown = await import(import.meta.resolve("../scripts/offline-tour-shell.ts"));
if (!isOfflineTourShellModule(shellModule))
  throw new Error("Missing expected exports from ../scripts/offline-tour-shell.ts");
const { offlineTourShell } = shellModule;
function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

test("installed shell answers from its cache despite hung or unsuccessful network reads", async () => {
  const assets = await uiAssets((path) => readFile(new URL(`../${path}`, import.meta.url), "utf8"));
  const source = String(assets.get("tours/day-sw.js"));
  for (const network of [() => new Promise(() => {}), async () => new Response("Unavailable", { status: 503 })]) {
    const handlers: Record<string, (event: FetchEvent) => void> = {};
    const sandbox = {
      URL,
      Response,
      fetch: network,
      importScripts() {},
      self: {
        TOUR_DAY_SHELL: { cache: "synthetic-version", files: ["/tours/day.html"] },
        location: { origin: "https://synthetic.test" },
        addEventListener(type: string, handler: (event: FetchEvent) => void) {
          handlers[type] = handler;
        },
      },
      caches: {
        async open(name: string) {
          assert.equal(name, "synthetic-version");
          return {
            async match(path: string) {
              assert.equal(path, "/tours/day.html");
              return new Response("Saved shell");
            },
          };
        },
      },
    };
    runInNewContext(source, sandbox);
    let response: Promise<Response> | Response | undefined;
    required(handlers.fetch)({
      request: new Request("https://synthetic.test/tours/day.html?tour=synthetic"),
      respondWith(value) {
        response = value;
      },
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        required(response),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("saved shell stalled on network")), 100);
        }),
      ]);
      assert.equal(await result.text(), "Saved shell");
    } finally {
      clearTimeout(timer);
    }
    for (const path of [
      "/api/tours/detail",
      "/auth/session",
      "/audio/synthetic.webm",
      "https://tiles.example.test/tile",
    ]) {
      required(handlers.fetch)({
        request: new Request(new URL(path, "https://synthetic.test")),
        respondWith() {
          assert.fail("private or provider response intercepted");
        },
      });
    }
  }
});
test("offline shell follows HTML, transitive imports and worker URLs, without API or remote data", async () => {
  const sources = new Map([
    ["tours/day.html", '<link href="/tours/day.css"><script src="/js/app-shell.js"></script>'],
    ["tours/day.css", '@import url("../css/tokens.css"); @import "../css/layout.css";'],
    ["css/tokens.css", '@import url("https://example.test/remote.css");'],
    ["css/layout.css", '@import "./tokens.css";'],
    [
      "js/app-shell.js",
      'import { isTextEntry } from "./ui-keyboard-input.generated.js"; import { routeContract } from "./routes.js"; import("./ui-zoom.generated.js"); fetch("/api/private"); new URL("../data/board-seed.json", import.meta.url);',
    ],
    [
      "js/ui-keyboard-input.generated.js",
      'import { guard } from"./ui-shared-ABC123.generated.js"; import"./ui-shared-DEF456.generated.js"; export { guard as isTextEntry };',
    ],
    ["js/ui-shared-DEF456.generated.js", "export const dependency = true;"],
    ["js/ui-shared-ABC123.generated.js", "export const guard = () => false;"],
    [
      "js/routes.js",
      'import "./app-shell.js"; import("https://example.test/remote.js"); new URL("../tours/worker.mjs", import.meta.url);',
    ],
    ["tours/worker.mjs", 'import "./shared.mjs";'],
    ["tours/shared.mjs", "// synthetic worker"],
  ]);
  const read = async (path: string) => {
    assert.ok(sources.has(path), `unexpected read: ${path}`);
    return required(sources.get(path));
  };
  const shell = await offlineTourShell(read);
  assert.deepEqual(shell.files, [...sources.keys()].map((path) => "/" + path).sort());
  assert.deepEqual(await offlineTourShell(read), shell, "generation is deterministic");
  sources.set("tours/shared.mjs", "// synthetic changed worker");
  assert.notEqual((await offlineTourShell(read)).cache, shell.cache, "dependency changes install a new cache");
  sources.delete("tours/shared.mjs");
  await assert.rejects(offlineTourShell(read), /unexpected read/);
});
