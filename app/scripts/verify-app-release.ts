import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { init, parse } from "es-module-lexer";

const MAX_ATTEMPTS = 12;
const ASSET_BATCH_SIZE = 12;
const ACCESS_REFUSAL = new Set([301, 302, 303, 307, 308, 401, 403]);
const RETRYABLE_CLIENT_STATUS = new Set([404, 408, 429]);
const CLASSIC_SCRIPT_TYPES = new Set(["", "text/javascript", "application/javascript"]);

type Fetch = (target: string | URL, init: RequestInit) => Promise<Response>;
type Get = (target: URL) => Promise<Response>;
type Pause = (milliseconds: number) => unknown;
type RequestHeaders = Record<string, string>;
type Failure = {
  ok: false;
  status?: number;
  contentType?: string;
  version?: string;
  stale?: string;
  retryAfter: number;
  error?: unknown;
};
type ReadOptions = {
  get: Get;
  staging: boolean;
  providerVersion: string | undefined;
  pause: Pause;
  random: () => number;
};
type Asset = { url: URL; isModule: boolean };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const field = (value: unknown, key: string): unknown => (isRecord(value) ? value[key] : undefined);
const refusedByAccess = (status: number | undefined, staging: boolean) =>
  staging && status !== undefined && ACCESS_REFUSAL.has(status);

function addJitter(delay: number, random: () => number) {
  return delay * (0.5 + random() * 0.5);
}

function retryAfterMs(header: string | null) {
  if (!header) return 0;
  return /^\d+$/.test(header) ? Number(header) * 1000 : Math.max(0, Date.parse(header) - Date.now()) || 0;
}

function retryDelay(attempt: number, retryAfter: number, random: () => number, label: string) {
  if (retryAfter > 15_000) throw new Error(`${label} asked to retry beyond the verification window`);
  return Math.max(retryAfter, addJitter(Math.min(8_000, 1000 * 2 ** attempt), random));
}

function checkRefusal(status: number | undefined, staging: boolean, label: string) {
  if (refusedByAccess(status, staging)) throw new Error("Access refused the probe");
  if (status !== undefined && status >= 400 && status < 500 && !RETRYABLE_CLIENT_STATUS.has(status)) {
    throw new Error(`${label} refused the probe (HTTP ${status})`);
  }
}

function serverTimingVersions(header: string | null) {
  if (!header) return [];
  const versions: string[] = [];
  for (const part of header.split(",")) {
    const trimmed = part.trim();
    if (!/^version(?:\s*;|$)/i.test(trimmed)) continue;
    const match = /;\s*desc=(?:"([^"]*)"|([^;\s,]+))/i.exec(trimmed);
    const version = match?.[1] ?? match?.[2];
    if (version !== undefined) versions.push(version);
  }
  return versions;
}

function assetKey(url: URL) {
  return `${url.pathname}${url.search}`;
}

async function readRelease(url: string, fetchRelease: Fetch, headers: RequestHeaders | undefined) {
  let status: number | undefined;
  let retryAfter = 0;
  try {
    const response = await fetchRelease(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
      ...(headers ? { headers } : {}),
      redirect: "manual",
    });
    status = response.status;
    if (response.ok) {
      const release: unknown = await response.json();
      return { status, release, retryAfter };
    }
    retryAfter = retryAfterMs(response.headers.get("retry-after"));
    await response.body?.cancel();
  } catch (error) {
    return { status, retryAfter, error };
  }
  return { status, retryAfter };
}

export async function verifyAppRelease(
  url: string,
  sourceCommit: string,
  environment: string,
  {
    fetchRelease = fetch,
    pause = setTimeout,
    random = Math.random,
    headers,
    providerVersion,
  }: {
    fetchRelease?: Fetch;
    pause?: Pause;
    random?: () => number;
    headers?: RequestHeaders;
    providerVersion?: string | undefined;
  } = {},
) {
  if (!/^[0-9a-f]{40}$/.test(sourceCommit) || !["staging", "production"].includes(environment)) {
    throw new Error("release verification requires a full source SHA and staging or production environment");
  }
  const staging = environment === "staging";
  let cause: unknown;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const { status, release, retryAfter, error } = await readRelease(url, fetchRelease, headers);
    cause = error;
    if (refusedByAccess(status, staging)) throw new Error("Access refused the probe");
    if (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429) {
      throw new Error(`Release endpoint refused the probe (HTTP ${status})`);
    }
    if (
      field(release, "service") === "doctorcre-app" &&
      field(release, "source_commit") === sourceCommit &&
      field(release, "environment") === environment &&
      (providerVersion === undefined || field(release, "provider_version_id") === providerVersion)
    ) {
      return Object.fromEntries(
        ["source_commit", "environment", "provider_version_id"].map((key) => [key, field(release, key)]),
      );
    }
    if (attempt === MAX_ATTEMPTS - 1) break;
    await pause(retryDelay(attempt, retryAfter, random, "Release endpoint"));
  }
  throw new Error(
    `release endpoint did not serve the expected ${environment} source ${sourceCommit} after ${MAX_ATTEMPTS} reads`,
    { cause },
  );
}

async function readStatusAttempt(
  url: URL,
  get: Get,
  providerVersion: string | undefined,
): Promise<{ ok: true; html: string } | Failure> {
  try {
    const response = await get(url);
    const status = response.status;
    const retryAfter = retryAfterMs(response.headers.get("retry-after"));
    const contentType = response.headers.get("content-type") || "";
    const versions = serverTimingVersions(response.headers.get("server-timing"));
    const versionOk = providerVersion === undefined || versions.includes(providerVersion);
    if (status === 200 && /text\/html/i.test(contentType) && versionOk) {
      return { ok: true, html: await response.text() };
    }
    await response.body?.cancel();
    return { ok: false, status, contentType, version: versions.at(-1) ?? "missing", retryAfter };
  } catch (error) {
    return { ok: false, retryAfter: 0, error };
  }
}

async function fetchStatusHtml(statusUrl: URL, { get, staging, providerVersion, pause, random }: ReadOptions) {
  let last: Partial<Failure> = {};
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const result = await readStatusAttempt(statusUrl, get, providerVersion);
    if (result.ok) return result.html;
    last = result;
    checkRefusal(result.status, staging, "App /status");
    if (attempt === MAX_ATTEMPTS - 1) break;
    await pause(retryDelay(attempt, result.retryAfter, random, "App /status"));
  }
  if (providerVersion !== undefined && last.status === 200 && /text\/html/i.test(last.contentType || "")) {
    throw new Error(
      `App /status did not serve provider version ${providerVersion} after ${MAX_ATTEMPTS} reads (last observed ${last.version})`,
    );
  }
  const detail = last.status ? `HTTP ${last.status}` : "network error";
  throw new Error(`App /status did not serve HTTP 200 text/html after ${MAX_ATTEMPTS} reads (last ${detail})`, {
    cause: last.error,
  });
}

function parseScriptAttributes(raw: string) {
  const attrs = new Map<string, string>();
  const pattern = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const match of raw.matchAll(pattern)) {
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    attrs.set((match[1] ?? "").toLowerCase(), value.replaceAll("&amp;", "&"));
  }
  return attrs;
}

function readImportMapEntries(body: string): [string, string][] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (error) {
    throw new Error("App /status has an invalid importmap JSON", { cause: error });
  }
  if (!isRecord(parsed) || Array.isArray(parsed)) {
    throw new Error("App /status importmap must be a JSON object");
  }
  const { imports } = parsed;
  if (imports === undefined) return [];
  if (!isRecord(imports) || Array.isArray(imports)) {
    throw new Error("App /status importmap imports must be a JSON object");
  }
  return Object.entries(imports).flatMap(([key, value]): [string, string][] =>
    typeof value === "string" ? [[key, value]] : [],
  );
}

function isHtmlSpace(ch: string | undefined) {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

function findTagEnd(html: string, start: number) {
  let quote = "";
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

function findScriptClose(html: string, start: number) {
  let pos = start;
  while (pos < html.length) {
    const close = html.indexOf("</", pos);
    if (close === -1) return null;
    if (html.slice(close + 2, close + 8).toLowerCase() === "script") {
      let end = close + 8;
      while (end < html.length && isHtmlSpace(html[end])) end++;
      if (html[end] === ">") return { bodyEnd: close, nextPos: end + 1 };
    }
    pos = close + 2;
  }
  return null;
}

function scanScriptTags(html: string) {
  const scripts: { rawAttrs: string; body: string }[] = [];
  let pos = 0;
  while (pos < html.length) {
    const lt = html.indexOf("<", pos);
    if (lt === -1) break;
    if (html.startsWith("<!--", lt)) {
      const commentEnd = html.indexOf("-->", lt + 4);
      if (commentEnd === -1) break;
      pos = commentEnd + 3;
      continue;
    }
    const boundary = html[lt + 7];
    if (
      html.slice(lt + 1, lt + 7).toLowerCase() !== "script" ||
      (boundary !== ">" && boundary !== "/" && !isHtmlSpace(boundary))
    ) {
      pos = lt + 1;
      continue;
    }
    const openEnd = findTagEnd(html, lt + 7);
    if (openEnd === -1) break;
    const close = findScriptClose(html, openEnd + 1);
    if (!close) break;
    scripts.push({ rawAttrs: html.slice(lt + 7, openEnd), body: html.slice(openEnd + 1, close.bodyEnd) });
    pos = close.nextPos;
  }
  return scripts;
}

function parseStatusScripts(html: string, statusUrl: URL) {
  const importMap = new Map<string, string>();
  const classic: URL[] = [];
  const modules: URL[] = [];
  for (const { rawAttrs, body } of scanScriptTags(html)) {
    const attrs = parseScriptAttributes(rawAttrs);
    const type = (attrs.get("type") ?? "").trim().toLowerCase();
    if (type === "importmap") {
      for (const [key, value] of readImportMapEntries(body)) importMap.set(key, value);
      continue;
    }
    const src = attrs.get("src")?.trim();
    if (!src) continue;
    const resolved = new URL(src, statusUrl);
    resolved.hash = "";
    if (resolved.origin !== statusUrl.origin) continue;
    if (type === "module") modules.push(resolved);
    else if (CLASSIC_SCRIPT_TYPES.has(type)) classic.push(resolved);
  }
  return { importMap, classic, modules };
}

function resolveModuleSpecifier(specifier: string, importerUrl: URL, origin: string, importMap: Map<string, string>) {
  if (!specifier) return null;
  const direct = importMap.get(specifier);
  if (direct !== undefined) {
    const mapped = new URL(direct, origin);
    mapped.hash = "";
    return mapped.origin === origin ? mapped : null;
  }
  if (!specifier.startsWith("./") && !specifier.startsWith("../") && !specifier.startsWith("/")) {
    return null;
  }
  const resolved = new URL(specifier, importerUrl);
  resolved.hash = "";
  if (resolved.origin !== origin) return null;
  const target = importMap.get(assetKey(resolved));
  if (target === undefined) return resolved;
  const mapped = new URL(target, origin);
  mapped.hash = "";
  return mapped.origin === origin ? mapped : null;
}

function contentToken(url: URL) {
  const token = url.searchParams.get("v");
  return token && /^[0-9a-f]{16}$/.test(token) ? token : undefined;
}

async function readScript(
  response: Response,
  url: URL,
  readBody: boolean,
  providerVersion: string | undefined,
): Promise<{ stale: string } | { body: string }> {
  const versions = serverTimingVersions(response.headers.get("server-timing"));
  if (providerVersion !== undefined && versions.length > 0 && !versions.includes(providerVersion)) {
    await response.body?.cancel();
    return { stale: `expected provider version ${providerVersion}, observed ${versions.at(-1)}` };
  }
  const expected = contentToken(url);
  if (!expected && !readBody) {
    await response.body?.cancel();
    return { body: "" };
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (expected) {
    const observed = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
    if (observed !== expected) return { stale: `expected content token ${expected}, observed ${observed}` };
  }
  return { body: readBody ? new TextDecoder().decode(bytes) : "" };
}

async function readAssetAttempt(
  url: URL,
  get: Get,
  readBody: boolean,
  providerVersion: string | undefined,
): Promise<{ ok: true; body: string } | Failure> {
  try {
    const response = await get(url);
    const status = response.status;
    const retryAfter = retryAfterMs(response.headers.get("retry-after"));
    const contentType = response.headers.get("content-type") || "";
    if (status === 200 && /javascript/i.test(contentType)) {
      const script = await readScript(response, url, readBody, providerVersion);
      return "stale" in script
        ? { ok: false, status, stale: script.stale, retryAfter }
        : { ok: true, body: script.body };
    }
    await response.body?.cancel();
    return { ok: false, status, contentType, retryAfter };
  } catch (error) {
    return { ok: false, retryAfter: 0, error };
  }
}

async function fetchScriptAsset(
  url: URL,
  { get, staging, pause, random, readBody, providerVersion }: ReadOptions & { readBody: boolean },
) {
  const path = assetKey(url);
  const label = `App /status asset ${path}`;
  let last: Partial<Failure> = {};
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const result = await readAssetAttempt(url, get, readBody, providerVersion);
    if (result.ok) return result.body;
    last = result;
    checkRefusal(result.status, staging, label);
    if (attempt === MAX_ATTEMPTS - 1) break;
    await pause(retryDelay(attempt, result.retryAfter, random, label));
  }
  if (last.stale) throw new Error(`${label} stayed stale after ${MAX_ATTEMPTS} reads (${last.stale})`);
  if (last.status === 200) {
    throw new Error(`${label} did not serve JavaScript (HTTP 200, content-type ${last.contentType || "missing"})`);
  }
  const detail = last.status ? `HTTP ${last.status}` : "network error";
  throw new Error(`${label} did not serve HTTP 200 (last ${detail})`, { cause: last.error });
}

function enqueueStaticImports(
  source: string,
  importerUrl: URL,
  origin: string,
  importMap: Map<string, string>,
  seen: Set<string>,
  queue: Asset[],
) {
  let imports: ReturnType<typeof parse>[0];
  try {
    [imports] = parse(source);
  } catch (error) {
    throw new Error(`App /status asset ${assetKey(importerUrl)} could not be parsed as an ES module`, { cause: error });
  }
  for (const imp of imports) {
    if (imp.d !== -1 || !imp.n) continue;
    const nextUrl = resolveModuleSpecifier(imp.n, importerUrl, origin, importMap);
    if (!nextUrl) continue;
    const key = assetKey(nextUrl);
    if (seen.has(key)) continue;
    seen.add(key);
    queue.push({ url: nextUrl, isModule: true });
  }
}

async function verifyStatusAssets(html: string, statusUrl: URL, options: ReadOptions) {
  const { importMap, classic, modules } = parseStatusScripts(html, statusUrl);
  if (classic.length === 0 && modules.length === 0) return;
  const seen = new Set<string>();
  const queue: Asset[] = [];
  const enqueue = (url: URL, isModule: boolean) => {
    const key = assetKey(url);
    if (seen.has(key)) return;
    seen.add(key);
    queue.push({ url, isModule });
  };
  for (const url of modules) enqueue(url, true);
  for (const url of classic) enqueue(url, false);
  if (modules.length > 0) await init;
  while (queue.length > 0) {
    const batch = queue.splice(0, ASSET_BATCH_SIZE);
    const bodies = await Promise.all(
      batch.map(async ({ url, isModule }) => ({
        url,
        isModule,
        body: await fetchScriptAsset(url, { ...options, readBody: isModule }),
      })),
    );
    for (const { url, isModule, body } of bodies) {
      if (isModule) enqueueStaticImports(body, url, statusUrl.origin, importMap, seen, queue);
    }
  }
}

export async function verifyAppPages(
  base: string,
  {
    headers,
    environment,
    fetchPage = fetch,
    providerVersion,
    pause = setTimeout,
    random = Math.random,
  }: {
    headers?: RequestHeaders;
    environment: string;
    fetchPage?: Fetch;
    providerVersion?: string | undefined;
    pause?: Pause;
    random?: () => number;
  },
) {
  const get: Get = (target) =>
    fetchPage(target, {
      cache: "no-store",
      ...(headers ? { headers } : {}),
      redirect: "manual",
      credentials: "omit",
      signal: AbortSignal.timeout(20_000),
    });
  const staging = environment === "staging";
  const statusUrl = new URL("/status", base);
  const statusHtml = await fetchStatusHtml(statusUrl, { get, staging, providerVersion, pause, random });
  await verifyStatusAssets(statusHtml, statusUrl, { get, staging, pause, random, providerVersion });
  const pages =
    environment === "production" ? ["/deals", "/leads", "/invoices", "/relationships", "/doc-chats"] : ["/deals"];
  for (const page of pages) {
    let target = new URL(page, base);
    const visited = new Set();
    while (target.pathname !== "/auth/login") {
      assert.ok(visited.size < 10 && !visited.has(target.href), `${page}: redirect loop or limit`);
      visited.add(target.href);
      const response = await get(target);
      assert.ok(!response.headers.has("cf-mitigated"), `${page}: Cloudflare challenge`);
      assert.ok(
        [301, 302, 303, 307, 308].includes(response.status),
        `${page}: expected sign-in redirect, HTTP ${response.status}`,
      );
      const location = response.headers.get("location");
      assert.ok(location, `${page}: missing redirect location`);
      target = new URL(location, target);
      assert.equal(target.origin, new URL(base).origin);
      assert.equal(target.username, "");
      assert.equal(target.password, "");
      assert.equal(target.hash, "");
    }
    assert.equal(target.searchParams.get("return_to"), page);
    if (environment === "staging") {
      const session = await get(new URL("/auth/session", base));
      assert.equal(session.status, 401, "Staging Engine session");
      assert.equal(session.headers.get("x-doctorcre-partner-sign-in"), "engine");
      const body: unknown = await session.json();
      assert.equal(field(body, "state"), "sign_in_required");
    }
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [url, sourceCommit, environment, providerVersion, pages, extra] = process.argv.slice(2);
    if (
      !url ||
      !sourceCommit ||
      !environment ||
      extra ||
      (pages !== undefined && pages !== "--pages") ||
      (providerVersion !== undefined && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(providerVersion))
    ) {
      throw new Error("usage: verify-app-release.ts <release-url> <source-sha> <environment> [version-id [--pages]]");
    }
    const staging = environment === "staging";
    const headers: RequestHeaders = { "x-doctorcre-release-reader": "1" };
    if (staging) {
      const accessHeaders = {
        E2E_STAGING_ACCESS_CLIENT_ID: "CF-Access-Client-Id",
        E2E_STAGING_ACCESS_CLIENT_SECRET: "CF-Access-Client-Secret",
      };
      const missing = Object.keys(accessHeaders).filter((name) => !process.env[name]?.trim());
      if (missing.length) throw new Error(`Missing staging Access credentials: ${missing.join(", ")}`);
      for (const [name, header] of Object.entries(accessHeaders)) headers[header] = process.env[name] ?? "";
    }
    const release = await verifyAppRelease(url, sourceCommit, environment, { headers, providerVersion });
    if (pages) await verifyAppPages(url, { headers, environment, providerVersion });
    console.log(JSON.stringify(staging ? { source_commit: sourceCommit, environment } : release));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
