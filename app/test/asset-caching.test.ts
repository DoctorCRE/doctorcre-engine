import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildArtifact } from "../scripts/artifact.ts";
import { versionAssets } from "../scripts/asset-versions.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import worker from "../src/worker.ts";
import { ensureBrowserAssets } from "./browser-assets.ts";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";

Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });

const IMMUTABLE = "public, max-age=31536000, immutable";
const site = (entries: Record<string, string>) =>
  new Map(Object.entries(entries).map(([path, text]) => [path, Buffer.from(text)]));
const SITE = {
  "workspace.html":
    '<!doctype html><html><head><meta charset="utf-8"><script>const page = "/js/app.js";</script>' +
    '<link rel="stylesheet" href="/css/app.css"><link rel="modulepreload" href="/js/leaf.js">' +
    '<script type="module" src="/js/app.js"></script></head><body></body></html>',
  "css/app.css": '@import url("/css/tokens.css");@import "./parts.css";a{color:red}',
  "css/parts.css": "b{color:blue}",
  "css/tokens.css": "@font-face{src:url(/css/fonts/inter.woff2)}",
  "css/fonts/inter.woff2": "synthetic font bytes",
  "css/cycle-a.css": '@import "/css/cycle-b.css";',
  "css/cycle-b.css": '@import "/css/cycle-a.css";',
  "js/app.js": 'import{a}from"./leaf.js";const later=()=>import("./lazy.js");const sheet="/css/app.css";',
  "js/leaf.js": "export const a=1;",
  "js/lazy.js": "export const b=2;",
  "js/ui-shared-AB12CD34.generated.js": "export const shared=1;",
  "public-shell/sw.js": 'const SHELL=["/public-shell/shell.css"];',
  "public-shell/offline.html": '<html><head><link rel="stylesheet" href="/public-shell/shell.css"></head></html>',
  "public-shell/shell.css": '@import url("/css/tokens.css");',
  "portal/sign-in.html": '<html><head><script type="module" src="/js/app.js"></script></head></html>',
  "data/rows.json": '{"path":"/js/leaf.js"}',
};
const text = (files: ReadonlyMap<string, Buffer>, path: string) => files.get(path)?.toString() ?? "";
const sha = (bytes: Buffer | undefined) =>
  createHash("sha256")
    .update(bytes ?? "")
    .digest("hex")
    .slice(0, 16);
const importMap = (page: string): Record<string, string> =>
  JSON.parse(/<head><script type="importmap">(.*?)<\/script>/.exec(page)?.[1] ?? "{}").imports ?? {};

test("pages and styles name scripts, styles and fonts by a token of the bytes served", () => {
  const { files, versions } = versionAssets(site(SITE));
  const v = (path: string) => versions.get(path) ?? assert.fail(`${path} has no version`);
  for (const path of [
    "js/app.js",
    "js/leaf.js",
    "js/lazy.js",
    "css/app.css",
    "css/tokens.css",
    "css/fonts/inter.woff2",
  ])
    assert.equal(v(path), sha(files.get(path)), path);

  const page = text(files, "workspace.html");
  assert.ok(page.includes(`src="/js/app.js?v=${v("js/app.js")}"`));
  assert.ok(page.includes(`href="/css/app.css?v=${v("css/app.css")}"`));
  assert.ok(page.includes(`href="/js/leaf.js?v=${v("js/leaf.js")}"`), "a preload names the URL the import map picks");
  assert.ok(page.includes('<script>const page = "/js/app.js";</script>'), "inline scripts keep their CSP hash");
  assert.deepEqual(importMap(page), {
    "/js/app.js": `/js/app.js?v=${v("js/app.js")}`,
    "/js/lazy.js": `/js/lazy.js?v=${v("js/lazy.js")}`,
    "/js/leaf.js": `/js/leaf.js?v=${v("js/leaf.js")}`,
  });

  assert.equal(text(files, "js/app.js"), SITE["js/app.js"], "module bytes stay as built");
  assert.ok(text(files, "css/app.css").includes(`"/css/tokens.css?v=${v("css/tokens.css")}"`));
  assert.ok(text(files, "css/app.css").includes(`"./parts.css?v=${v("css/parts.css")}"`));
  assert.ok(text(files, "css/tokens.css").includes(`url(/css/fonts/inter.woff2?v=${v("css/fonts/inter.woff2")})`));
});

test("service workers, the pages they precache, portal pages, data and esbuild chunks keep fixed URLs", () => {
  const { files, versions } = versionAssets(site(SITE));
  for (const path of [
    "public-shell/sw.js",
    "public-shell/offline.html",
    "portal/sign-in.html",
    "data/rows.json",
    "js/ui-shared-AB12CD34.generated.js",
  ])
    assert.equal(text(files, path), text(site(SITE), path), path);
  for (const path of ["public-shell/sw.js", "js/ui-shared-AB12CD34.generated.js", "data/rows.json"])
    assert.equal(versions.has(path), false, path);
  assert.equal(importMap(text(files, "workspace.html"))["/js/ui-shared-AB12CD34.generated.js"], undefined);
  const missing = versionAssets(site({ ...SITE, "css/app.css": '@import "/css/missing.css";' }));
  assert.equal(
    text(missing.files, "css/app.css"),
    '@import "/css/missing.css";',
    "a file that does not ship keeps its URL",
  );
});

test("versions are deterministic, a changed module changes only its own URL, and a changed style its importers'", () => {
  const first = versionAssets(site(SITE));
  const again = versionAssets(site(SITE));
  assert.deepEqual([...again.versions], [...first.versions]);
  assert.deepEqual([...again.files], [...first.files]);

  const module = versionAssets(site({ ...SITE, "js/leaf.js": "export const a=2;" }));
  assert.notEqual(module.versions.get("js/leaf.js"), first.versions.get("js/leaf.js"));
  for (const path of ["js/app.js", "js/lazy.js", "css/app.css"])
    assert.equal(module.versions.get(path), first.versions.get(path), path);
  assert.notEqual(text(module.files, "workspace.html"), text(first.files, "workspace.html"));

  const font = versionAssets(site({ ...SITE, "css/fonts/inter.woff2": "other font bytes" }));
  for (const path of ["css/fonts/inter.woff2", "css/tokens.css", "css/app.css", "public-shell/shell.css"])
    assert.notEqual(font.versions.get(path), first.versions.get(path), path);
  assert.equal(font.versions.get("css/parts.css"), first.versions.get("css/parts.css"));
});

test("styles that import each other share one token that changes with any member", () => {
  const first = versionAssets(site(SITE));
  const token = first.versions.get("css/cycle-a.css");
  assert.equal(first.versions.get("css/cycle-b.css"), token);
  assert.equal(text(first.files, "css/cycle-a.css"), `@import "/css/cycle-b.css?v=${token}";`);
  assert.equal(text(first.files, "css/cycle-b.css"), `@import "/css/cycle-a.css?v=${token}";`);
  const changed = versionAssets(site({ ...SITE, "css/cycle-b.css": '@import "/css/cycle-a.css";b{}' }));
  assert.notEqual(changed.versions.get("css/cycle-a.css"), token);
  assert.equal(changed.versions.get("css/cycle-b.css"), changed.versions.get("css/cycle-a.css"));
});

function serve(assets: Record<string, string>) {
  const requests: string[] = [];
  const env = {
    APP_ENV: "staging",
    CF_VERSION_METADATA: { id: "synthetic-version" },
    ASSETS: {
      async fetch(request: Request) {
        const { pathname, search } = new URL(request.url);
        requests.push(pathname + search);
        const body = assets[pathname];
        if (body === undefined) return new Response("not found", { status: 404 });
        const etag = '"synthetic"';
        if (request.headers.get("if-none-match") === etag)
          return new Response(null, { status: 304, headers: { etag } });
        return new Response(body, { headers: { etag, "content-type": "text/javascript" } });
      },
    },
  };
  const get = (path: string, headers: HeadersInit = {}) =>
    worker.fetch(new Request(`https://app.example.test${path}`, { headers }), env);
  return { requests, get };
}

const APP = "export const app=1;";
const APP_V = sha(Buffer.from(APP));
const TABLE = JSON.stringify({ "js/app.js": APP_V, "css/fonts/inter.woff2": "0123456789abcdef" });

test("a request naming the current content token is cached for a year without revalidation", async () => {
  const { get, requests } = serve({ "/js/app.js": APP, "/asset-versions.json": TABLE, "/css/fonts/inter.woff2": "f" });
  const response = await get(`/js/app.js?v=${APP_V}`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), APP);
  assert.equal(response.headers.get("cache-control"), IMMUTABLE);
  assert.equal(response.headers.get("server-timing"), "asset");
  assert.ok(requests.includes("/js/app.js"), "the token never reaches the asset store");
  assert.equal((await get("/css/fonts/inter.woff2?v=0123456789abcdef")).headers.get("cache-control"), IMMUTABLE);
  const revalidated = await get(`/js/app.js?v=${APP_V}`, { "if-none-match": '"synthetic"' });
  assert.equal(revalidated.status, 304);
  assert.equal(revalidated.headers.get("cache-control"), IMMUTABLE);
});

test("a stale script token is refused before fetching the current script", async () => {
  const { get, requests } = serve({ "/js/app.js": APP, "/asset-versions.json": TABLE });
  const response = await get("/js/app.js?v=ffffffffffffffff");
  assert.equal(response.status, 404);
  assert.equal(await response.text(), "");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("server-timing"), 'version;desc="synthetic-version"');
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(requests, ["/asset-versions.json"]);
});

test("other assets and scripts with unverifiable tokens keep their normal cache policy", async () => {
  const { get } = serve({
    "/js/app.js": APP,
    "/js/unlisted.js": APP,
    "/css/fonts/inter.woff2": "f",
    "/asset-versions.json": TABLE,
  });
  for (const path of [
    "/js/app.js",
    "/js/app.js?v=",
    "/js/unlisted.js?v=ffffffffffffffff",
    `/js/app.js?v=${APP_V}&x=1`,
    `/js/app.js?v=${APP_V.toUpperCase()}`,
    `/js/app.js?v=${APP_V.slice(1)}`,
  ]) {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("cache-control"), "no-cache", path);
  }
  const font = await get("/css/fonts/inter.woff2?v=ffffffffffffffff");
  assert.equal(font.status, 200);
  assert.equal(font.headers.get("cache-control"), "public, max-age=300");
  for (const assets of [{}, { "/asset-versions.json": "<html>" }]) {
    const fixture = serve({ "/js/app.js": APP, ...assets });
    const response = await fixture.get("/js/app.js?v=ffffffffffffffff");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-cache");
  }
});

test("the service worker script, web manifest and missing files never become immutable", async () => {
  const table = JSON.stringify({ "public-shell/sw.js": APP_V, "js/gone.js": APP_V });
  const { get } = serve({ "/public-shell/sw.js": APP, "/asset-versions.json": table, "/manifest.webmanifest": "{}" });
  assert.equal((await get(`/sw.js?v=${APP_V}`)).headers.get("cache-control"), "no-cache");
  assert.notEqual((await get("/manifest.webmanifest")).headers.get("cache-control"), IMMUTABLE);
  const gone = await get(`/js/gone.js?v=${APP_V}`);
  assert.equal(gone.status, 404);
  assert.equal(gone.headers.get("cache-control"), "no-cache");
});

test("a page admits its own import map, and only that, through a nonce that changes on every response", async () => {
  const page =
    '<!doctype html><html><head><script type="importmap">{"imports":{}}</script>' +
    '<script type="module" src="/js/app.js"></script></head><body></body></html>';
  const { get } = serve({ "/status.html": page });
  const nonces = [];
  for (let visit = 0; visit < 2; visit++) {
    const response = await get("/status");
    const policy = response.headers.get("content-security-policy") ?? "";
    const nonce = /script-src 'self' 'nonce-([A-Za-z0-9+/=]{22,})'(?:;|$)/.exec(policy)?.[1];
    assert.ok(nonce, policy);
    const body = await response.text();
    assert.ok(body.includes(`<script type="importmap" nonce="${nonce}">`), body);
    assert.equal(body.match(/nonce=/g)?.length, 1, "no other script carries the nonce");
    nonces.push(nonce);
  }
  assert.notEqual(nonces[0], nonces[1]);
});

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const REFERENCE = /(["'`(])((?:\.{1,2}\/|\/)[^"'`\s?#()]+\.(?:m?js|css|woff2))\?v=([0-9a-f]{16})/g;

async function walk(root: string, directory = ""): Promise<string[]> {
  const entries = await readdir(join(root, directory), { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) => {
      const path = posix.join(directory, entry.name);
      return entry.isDirectory() ? walk(root, path) : Promise.resolve([path]);
    }),
  );
  return nested.flat();
}

test("the built App references every page asset by its published token", async (t) => {
  const outDir = await temporaryDirectory("doctorcre-asset-versions-", t);
  await buildArtifact({ root: ROOT, outDir, commit: "1".repeat(40) });
  const siteDir = join(outDir, "site");
  const table: Record<string, string> = JSON.parse(await readFile(join(siteDir, "asset-versions.json"), "utf8"));
  let checked = 0;
  for (const path of await walk(siteDir)) {
    if (!/\.(?:html|m?js|css)$/.test(path)) continue;
    const body = await readFile(join(siteDir, path), "utf8");
    for (const [, , reference = "", token] of body.matchAll(REFERENCE)) {
      const target = reference.startsWith("/") ? reference.slice(1) : posix.join(posix.dirname(path), reference);
      assert.equal(table[target], token, `${path} -> ${reference}`);
      checked++;
    }
  }
  assert.ok(checked > 500, `${checked} versioned references`);
  for (const page of ["workspace.html", "pipeline.html", "business.html", "inbox.html"]) {
    const html = await readFile(join(siteDir, page), "utf8");
    const tags = [...html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="(\/[^"]+\.(?:m?js|css))(\?[^"]*)?"/g)];
    assert.ok(tags.length > 0, page);
    for (const [, url = "", query] of tags)
      if (!/^\/js\/ui-shared-[A-Z0-9]{8}\.generated\.js$/.test(url))
        assert.match(query ?? "", /^\?v=[0-9a-f]{16}$/, `${page} ${url}`);
  }
});

type FetchEvent = { request: Request; respondWith(value: Promise<Response>): void };

test("the offline cache keeps one copy of each asset as its token changes across releases", async () => {
  const stored = new Map<string, Response>();
  const withoutSearch = (url: string) => url.replace(/\?.*$/, "");
  const cache = {
    async put(request: Request, response: Response) {
      stored.set(request.url, response);
    },
    async delete(request: Request, options?: { ignoreSearch?: boolean }) {
      for (const url of [...stored.keys()])
        if (options?.ignoreSearch ? withoutSearch(url) === withoutSearch(request.url) : url === request.url)
          stored.delete(url);
      return true;
    },
  };
  const handlers = new Map<string, (event: FetchEvent) => void>();
  const context = vm.createContext({
    URL,
    Response,
    AbortSignal,
    self: {
      location: { origin: "https://example.test" },
      addEventListener: (name: string, handler: (event: FetchEvent) => void) => handlers.set(name, handler),
    },
    caches: { open: async () => cache, match: async () => undefined },
    fetch: async () => new Response(APP, { headers: { "cache-control": IMMUTABLE } }),
  });
  await ensureBrowserAssets();
  vm.runInContext(await readFile(new URL("../public-shell/sw.js", import.meta.url), "utf8"), context);
  for (const version of ["0123456789abcdef", "fedcba9876543210"]) {
    let answer: Promise<Response> | undefined;
    handlers.get("fetch")?.({
      request: new Request(`https://example.test/js/app.js?v=${version}`),
      respondWith: (value) => {
        answer = value;
      },
    });
    assert.equal(await (await answer)?.text(), APP);
  }
  assert.deepEqual([...stored.keys()], ["https://example.test/js/app.js?v=fedcba9876543210"]);
});
