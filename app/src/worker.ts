import {
  addDealDate,
  dealParty,
  decideDealDate,
  isEngineDealDetail,
  leadSaveBody,
  phaseUndo,
  readActionLinkTarget,
  readEngineBoard,
} from "./engine-wire.ts";
import {
  type ClaudeRoute,
  claudeCookieHeader,
  claudePolicy,
  claudeRoute,
  hasRequestBody,
  isSameOriginRedirect,
} from "./own-claude.ts";
import { handlePortalHost } from "./portal/shell.ts";
import { handleShareHost } from "./share-host.ts";
import { appShellMarkup } from "./ui/js/navigation.ts";
import { actionLinkRoute, isLegacyDirectoryRef, isRetiredPage, routeContract, routeKey } from "./ui/js/routes.ts";

type Binding = { fetch: (request: Request) => Promise<Response> | Response };
type Setting = string | null | undefined;
type RoutingSettings = { get(key: string, options: { cacheTtl: number }): Setting | Promise<Setting> };
type VersionMetadata = { id?: string | undefined; tag?: string | undefined; timestamp?: string | undefined };

// Tests and the PR preview bind only what they exercise; production binds everything.
export type AppEnv = {
  GIT_SHA?: string | undefined;
  APP_ENV: string;
  APP_DOOR_KEY?: string | undefined;
  ASSETS?: Binding | undefined;
  ENGINE?: Binding | undefined;
  PARTNER_APP?: Binding | undefined;
  CLIENT_PORTAL?:
    | {
        fetch?: (request: Request) => Promise<Response> | Response;
        websiteRedirect?: (slug: string) => Promise<string | null>;
      }
    | undefined;
  MARKETING_INQUIRY?: Binding | undefined;
  ENGINE_ROUTING?: RoutingSettings | undefined;
  CF_VERSION_METADATA?: VersionMetadata | undefined;
  CLIENT_PORTAL_ORIGIN?: string | undefined;
  MARKETING_INQUIRY_ORIGIN?: string | undefined;
  CLIENT_WEBSITE_ORIGIN?: string | undefined;
  WORKSPACE_COMMAND_CENTER_READ_ENABLED?: string | undefined;
};

type RewriterElement = {
  setAttribute(name: string, value: string): void;
  setInnerContent(content: string, options: { html: boolean }): void;
  append(content: string, options: { html: boolean }): void;
};
type Rewriter = {
  on(selector: string, handlers: { element(element: RewriterElement): void }): Rewriter;
  transform(response: Response): Response;
};
// A Workers runtime global; Node tests install a fixture rewriter in its place.
declare const HTMLRewriter: new () => Rewriter;

const APP_ROUTES = new Map(Object.entries(routeContract.routes));
const REDIRECTS = new Map(Object.entries(routeContract.redirects || {}));
const PORTAL_BOOKMARK_ORIGINS = new Map([
  ["client.doctorcre.com", "https://portal.doctorcre.com"],
  ["client-staging.doctorcre.com", "https://portal-staging.doctorcre.com"],
]);
const RETIRED_MCP_TOOLS = new Set([
  "engineering-passport",
  "read-portfolio",
  "work-request-card",
  "unfinished-work",
  "current-work-item",
  "current-work-requests",
  "decline-work-request",
  "supersede-work-request",
  "set-work-shape-disposition",
  "report-problem",
  "review-and-triage",
  "answer-work-request-for-joe",
  "complete-work-request",
  "append-work-request-scope",
  "propose-ready-plan",
  "accept-ready-plan",
  "accept-ready-plan-amendment",
  "propose-outcome-feedback",
  "accept-outcome-feedback",
  "incident-board",
  "get-incident",
  "link-incident-work-request",
  "triage-incident",
  "read-resource-dashboard",
  "governance-queue",
  "schedule-board",
  "read-session-identity",
  "list-my-codex-sessions",
  "read-dispatch-history",
  "record-dispatch-link",
  "acknowledge-dispatch",
  "read-room-queue",
  "read-room",
  "read-room-latest",
  "add-room-turn",
  "list-progress-boards",
  "read-progress-board",
  "work-queue",
  "answer-board-question",
  "approve-retrieval-proposals",
  "confirm-slice-completions",
  "cancel-capability-session",
  "cancel-workflow-cutover-plan",
  "advance-workflow-cutover-stage",
  "close-investigation",
  "loop-board",
  "read-loop",
  "loop-headers",
  "add-loop",
  "update-loop",
  "close-loop",
  "list-industry-events",
  "add-industry-event",
  "update-industry-event",
  "read-doc-activity",
  "read-doc-outcome-cards",
  "list-feature-switches",
  "list-doc-suggestions",
  "decide-doc-suggestion",
  "propose-doc-correction",
  "submit-doc-request",
  "morning-brief-queue",
  "morning-assurance-queue",
]);
const STATIC_EXACT = new Map([
  ["/artifact-manifest.json", "/artifact-manifest.json"],
  ["/manifest.webmanifest", "/manifest.webmanifest"],
  ["/sw.js", "/public-shell/sw.js"],
  ["/offline.html", "/public-shell/offline.html"],
  ["/favicon.ico", "/public-shell/icons/dealroom.svg"],
]);
const STATIC_PREFIXES = ["/css/", "/data/", "/js/", "/public-shell/", "/tours/"];
// Status stays reachable during a sign-in outage.
const UNGATED_PAGES = new Set(["/status"]);
const GATE_PATHS = new Map(Object.entries(routeContract.gatePaths));
const WORKSPACE_GATES = new Set(["/business", "/clients", "/vendors", "/notifications", "/conversations"]);
const PARTNER_HEADERS = [
  "accept",
  "content-type",
  "content-length",
  "origin",
  "sec-fetch-site",
  "if-none-match",
  "range",
  "if-range",
  "x-carr-csrf",
  "x-correlation-id",
  "x-requested-with",
  "user-agent",
];
const PARTNER_SESSION_COOKIE = "__Host-doctorcre_session";
const PARTNER_OAUTH_STATE_COOKIE = "__Host-doctorcre_oauth_state";
const CARR_SIGN_IN_COOKIES = ["__Host-dealroom_session", "__Host-dealroom_oauth"];
const DOOR_HEADER = "x-doctorcre-door";

function resolveEngineDoor(headers: Headers, env: AppEnv, fallbackBinding: Binding | undefined) {
  const doorKey = env?.APP_DOOR_KEY?.trim();
  if (doorKey && env?.ENGINE) {
    headers.set(DOOR_HEADER, doorKey);
    return env.ENGINE;
  }
  headers.delete(DOOR_HEADER);
  return fallbackBinding;
}

// Callers answer an unbound Engine as they answer an unreachable one.
function partnerDoor(headers: Headers, env: AppEnv): Binding {
  const door = resolveEngineDoor(headers, env, env.PARTNER_APP);
  if (!door) throw new TypeError("The App has no Engine binding.");
  return door;
}

function gateRequestFor(request: Request, pathname: string) {
  const gatePath = GATE_PATHS.get(routeKey(actionLinkRoute(pathname)));
  if (!gatePath || gatePath === pathname) return request;
  const url = new URL(request.url);
  url.pathname = gatePath;
  url.search = "";
  return new Request(url, request);
}

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function noStore(response: Response) {
  const copy = new Response(response.body, response);
  copy.headers.set("cache-control", "no-store");
  return copy;
}

function requestCookies(request: Request) {
  const header = request.headers.get("cookie");
  return header ? header.split(";").map((cookie) => cookie.trim()) : [];
}

function clearLegacySignInCookies(request: Request, response: Response) {
  const cookies = requestCookies(request);
  const expired = CARR_SIGN_IN_COOKIES.filter((name) => cookies.some((cookie) => cookie.startsWith(`${name}=`)));
  if (!expired.length) return response;

  const result = noStore(response);
  for (const name of expired)
    result.headers.append("set-cookie", `${name}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`);
  return result;
}

async function engineFetch(request: Request, env: AppEnv) {
  const headers = new Headers();
  for (const key of PARTNER_HEADERS) {
    const value = request.headers.get(key);
    if (value !== null) headers.set(key, value);
  }
  const path = new URL(request.url).pathname;
  if (path === "/api/engine/live" && request.headers.get("upgrade")?.toLowerCase() === "websocket") {
    for (const key of ["upgrade", "connection", "sec-websocket-key", "sec-websocket-version"]) {
      const value = request.headers.get(key);
      if (value !== null) headers.set(key, value);
    }
  }
  const googleCallback = request.method === "GET" && path === "/auth/callback/google";
  // Better Auth checks the browser's OAuth state on the Google return.
  const cookies = requestCookies(request).filter(
    (cookie) =>
      cookie.startsWith(`${PARTNER_SESSION_COOKIE}=`) ||
      (googleCallback && cookie.startsWith(`${PARTNER_OAUTH_STATE_COOKIE}=`)),
  );
  if (cookies.length) headers.set("cookie", cookies.join("; "));
  if (
    (request.method === "GET" || request.method === "HEAD") &&
    path === "/api/engine/find" &&
    request.headers.get("x-doctorcre-search") === "search.v1"
  )
    headers.set("x-doctorcre-search", "search.v1");
  const target = partnerDoor(headers, env);
  const response = await target.fetch(new Request(request, { headers, redirect: "manual" }));
  return response.status === 101 ? response : noStore(response);
}

type ShellCopy = { title: string; heading: string; action: string; style: string };

function shellMessage(request: Request, status: number, { title, heading, action, style }: ShellCopy) {
  return secure(
    new Response(
      request.method === "HEAD"
        ? null
        : `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<script src="/js/theme-boot.js"></script><link rel="stylesheet" href="/public-shell/shell.css"><title>${title}</title></head>
<body class="${style}"><main><h1>${heading}</h1>${action}</main></body></html>`,
      { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
    ),
    new URL(request.url).pathname,
  );
}

function signInPage(request: Request, status = 503) {
  return shellMessage(
    request,
    status,
    status === 401
      ? {
          title: "Google sign-in",
          heading: "We couldn’t complete Google sign-in",
          action: '<a href="/auth/login">Try again</a>',
          style: "shell-refusal",
        }
      : {
          title: "DoctorCRE unavailable",
          heading: "DoctorCRE is temporarily unavailable",
          action: "<p>Try again in a moment.</p>",
          style: "shell-offline",
        },
  );
}

function claudeRestartPage(request: Request, status: number) {
  return shellMessage(request, status, {
    title: "Connect Claude",
    heading: status === 401 ? "Sign in to connect Claude" : "Couldn’t connect Claude",
    action: "<p>Start again from Claude to connect DoctorCRE.</p>",
    style: "shell-refusal",
  });
}

function claudeReviewRefusalPage(request: Request) {
  return shellMessage(request, 400, {
    title: "Review update",
    heading: "Couldn’t open this review link",
    action: "<p>Open the review link Claude gave you without changing it.</p>",
    style: "shell-refusal",
  });
}

async function claudeFetch(
  request: Request,
  env: AppEnv,
  policy: { readonly kind: string; readonly route: ClaudeRoute },
) {
  const { route } = policy;
  const headers = new Headers();
  for (const key of [...PARTNER_HEADERS, ...route.headers]) {
    const value = request.headers.get(key);
    if (value !== null) headers.set(key, value);
  }
  const cookie = claudeCookieHeader(request.headers.get("cookie"), route.cookies);
  if (cookie) headers.set("cookie", cookie);
  if (policy.kind === "disconnect") {
    if (await hasRequestBody(request)) return json({ error: "invalid_request" }, 400);
    headers.delete("content-length");
    headers.delete("content-type");
    const target = partnerDoor(headers, env);
    return noStore(
      await target.fetch(
        new Request(request.url, {
          method: request.method,
          headers,
          body: null,
          redirect: "manual",
        }),
      ),
    );
  }
  const target = partnerDoor(headers, env);
  return noStore(await target.fetch(new Request(request, { headers, redirect: "manual" })));
}

const errorName = (error: unknown) =>
  typeof error === "object" && error !== null && "name" in error ? error.name : undefined;

function cancelUnusedStream(stream: { cancel(): Promise<void> } | null | undefined) {
  void stream?.cancel().catch((error) => {
    if (errorName(error) !== "AbortError") console.warn("Could not cancel an unused Engine response stream.");
  });
}

async function claudeResponse(request: Request, env: AppEnv, route: ClaudeRoute) {
  const requestUrl = new URL(request.url);
  const policy = claudePolicy(route, request, requestUrl);
  if (policy.kind === "method-not-allowed") {
    const response = json({ error: "method_not_allowed" }, 405);
    response.headers.set("allow", policy.allow);
    return response;
  }
  if (policy.kind === "review") {
    if (requestUrl.search) return claudeReviewRefusalPage(request);
    const gate = await pageGate(request, env, request);
    if (gate.status !== 200) return gate;
    return gatedPage(request, env, gate, "/claude-review.html");
  }
  if (policy.kind === "forbidden") {
    return json({ error: "forbidden" }, 403);
  }
  if (policy.kind === "consent-page") return noStore(await assetResponse(request, env, "/claude-consent.html"));
  const browserRequest = policy.kind === "browser";
  try {
    const response = await claudeFetch(request, env, policy);
    return browserRequest ? claudeBrowserAnswer(request, requestUrl, response) : claudeApiAnswer(response);
  } catch {
    return browserRequest ? signInPage(request) : json({ error: "temporarily_unavailable" }, 503);
  }
}

// The answer replaces an Engine response the browser should not see.
function replaceEngineAnswer(response: Response, answer: Response) {
  cancelUnusedStream(response.body);
  return copySessionCookies(response, answer);
}

function claudeBrowserAnswer(request: Request, requestUrl: URL, response: Response) {
  if (response.status === 400 || response.status === 401)
    return replaceEngineAnswer(response, claudeRestartPage(request, response.status));
  if (response.status >= 300 && response.status < 400 && !isSameOriginRedirect(response, requestUrl))
    return replaceEngineAnswer(response, claudeRestartPage(request, 400));
  if (response.status >= 500) return replaceEngineAnswer(response, signInPage(request));
  return response;
}

function claudeApiAnswer(response: Response) {
  if (response.status >= 500) return replaceEngineAnswer(response, json({ error: "temporarily_unavailable" }, 503));
  return response;
}

function partnerLoginRedirect(url: URL) {
  const login = new URL("/auth/login", url);
  login.searchParams.set("return_to", url.pathname + url.search);
  return noStore(Response.redirect(login, 302));
}

async function authResponse(request: Request, env: AppEnv, documentRequest: boolean) {
  try {
    const response = await engineFetch(request, env);
    if (
      response.status === 401 &&
      documentRequest &&
      new URL(request.url).pathname === "/auth/callback/google" &&
      request.headers.get("accept")?.includes("text/html")
    ) {
      cancelUnusedStream(response.body);
      return copySessionCookies(response, signInPage(request, 401));
    }
    if (response.status < 500 || (!documentRequest && response.status === 503)) return response;
    return copySessionCookies(
      response,
      documentRequest ? signInPage(request) : json({ error: "sign_in_unavailable" }, 503),
    );
  } catch {
    return documentRequest ? signInPage(request) : json({ error: "sign_in_unavailable" }, 503);
  }
}

async function pageGate(request: Request, env: AppEnv, gateRequest: Request) {
  if (env.WORKSPACE_COMMAND_CENTER_READ_ENABLED !== "true" && WORKSPACE_GATES.has(new URL(gateRequest.url).pathname))
    return new Response(null, { status: 404, headers: JSON_HEADERS });
  const url = new URL(request.url);
  const response = await authResponse(
    new Request(new URL("/auth/session", url), { headers: request.headers }),
    env,
    false,
  );
  if (response.status === 200) return new Response(await pageSession(response), { headers: response.headers });
  cancelUnusedStream(response.body);
  if (response.status !== 401) return signInPage(request);
  return partnerLoginRedirect(url);
}

// JSON escaped this way cannot end the script element that carries it.
const scriptJson = (text: string) =>
  text.replace(/[<>&\u2028\u2029]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);

// The page carries the session the gate verified, so its boot skips another /auth/session read.
async function pageSession(response: Response) {
  if (!response.headers.get("content-type")?.startsWith("application/json")) {
    cancelUnusedStream(response.body);
    return null;
  }
  try {
    return scriptJson(JSON.stringify(await response.json()));
  } catch {
    console.warn("Could not embed the verified session in the page.");
    return null;
  }
}

function gatedResponse(gate: Response, response: Response) {
  return noStore(copySessionCookies(gate, response));
}

async function gatedPage(request: Request, env: AppEnv, gate: Response, path: string, switches?: PageSwitches) {
  return gatedResponse(gate, await assetResponse(request, env, path, switches, await gate.text()));
}

// The routing switches start with the gate; the page is fetched only after it passes.
async function gatedAsset(request: Request, env: AppEnv, gateRequest: Request, path: string) {
  const url = new URL(request.url);
  const switches = pageSwitches(env, path, url.pathname);
  const gate = await pageGate(request, env, gateRequest);
  if (gate.status !== 200) return gate;
  return gatedPage(request, env, gate, path, switches);
}

function secure(
  response: Response,
  path: string,
  portalOrigin: string | null = null,
  view: string | null = null,
  nonce: string | null = null,
) {
  const headers = new Headers(response.headers);
  const capture = path === "/tours/day.html";
  const weeklyReview = path === "/monday-review.html";
  const weeklyCapture = weeklyReview && view === "review";
  const microphone = capture || weeklyCapture || path === "/marketing.html";
  const tourEditor = path === "/tours/route-editor.html";
  // This hash must match the inline script in workspace.html byte for byte.
  const inlineHash = path === "/workspace.html" ? " 'sha256-ZQOvYToMEIrNx53KivSME59FBJx2z9eGzyhNjydGFbo='" : "";
  // The nonce admits the page's import map (scripts/asset-versions.ts), the one other inline script.
  const scriptSource = `script-src 'self'${inlineHash}${nonce ? ` 'nonce-${nonce}'` : ""}`;
  headers.set(
    "content-security-policy",
    [
      "default-src 'self'",
      "base-uri 'none'",
      "object-src 'none'",
      `frame-ancestors ${tourEditor ? "'self'" : "'none'"}`,
      `form-action 'self'${portalOrigin ? ` ${portalOrigin}` : ""}`,
      scriptSource,
      // The sandboxed srcdoc website preview inherits this page's style policy.
      `style-src 'self'${path === "/doc-chats.html" ? " 'unsafe-inline'" : ""}`,
      "font-src 'self'",
      // Ask Doc previews a chosen photo from a local object URL before it is sent.
      `img-src 'self' data:${path === "/doc-chats.html" ? " blob:" : ""}`,
      "connect-src 'self' http://127.0.0.1:4682",
      "worker-src 'self'",
      ...(capture || weeklyCapture ? ["media-src 'self' blob:"] : []),
    ].join("; "),
  );
  headers.set("strict-transport-security", "max-age=31536000; includeSubDomains");
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-frame-options", tourEditor ? "SAMEORIGIN" : "DENY");
  headers.set("referrer-policy", portalOrigin ? "strict-origin" : "same-origin");
  const displayCapture = weeklyReview ? `display-capture=${weeklyCapture ? "(self)" : "()"}, ` : "";
  headers.set(
    "permissions-policy",
    `camera=(), ${displayCapture}geolocation=(), microphone=${microphone ? "(self)" : "()"}, payment=(), usb=()`,
  );
  headers.set("cross-origin-opener-policy", "same-origin");
  headers.set("cross-origin-resource-policy", "same-origin");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function assetPath(pathname: string) {
  const exact = STATIC_EXACT.get(pathname);
  if (exact) return exact;
  if (pathname.startsWith("/icons/")) return `/public-shell${pathname}`;
  return STATIC_PREFIXES.some((prefix) => pathname.startsWith(prefix)) ? pathname : null;
}

function paintWorkPage(rewriter: Rewriter, pathname: string, search: string) {
  const fill = (selector: string, content: string, html = false) =>
    rewriter.on(selector, { element: (node) => node.setInnerContent(content, { html }) });
  fill("#appShell", appShellMarkup(pathname, search), true);
  if (pathname === "/clients") {
    fill("title", "Clients · DoctorCRE");
  } else if (new URLSearchParams(search).get("deal")) {
    fill("title", "Deal · DoctorCRE");
  }
}

// esbuild's [hash] in scripts/ui-bundle.mjs names shared chunks by content.
const HASHED_CHUNK = /^\/js\/ui-shared-[A-Z0-9]{8}\.generated\.js$/;
const VERSION_QUERY = /^\?v=([0-9a-f]{16})$/;
const VALIDATORS = ["if-none-match", "if-modified-since"];
const assetVersionTables = new WeakMap<Binding, Promise<unknown>>();

const IMMUTABLE = "public, max-age=31536000, immutable";

// scripts/asset-versions.ts writes each file's content token; one read serves the isolate.
function assetVersions(assets: Binding, url: URL) {
  let table = assetVersionTables.get(assets);
  if (!table) {
    table = Promise.resolve(assets.fetch(new Request(new URL("/asset-versions.json", url)))).then(
      (response): Promise<unknown> =>
        response.ok ? response.json() : Promise.reject(new Error("asset versions unavailable")),
    );
    assetVersionTables.set(assets, table);
    table.catch(() => assetVersionTables.delete(assets));
  }
  return table.catch(() => ({}));
}

async function assetVersionState(
  assets: Binding,
  url: URL,
  path: string,
): Promise<"current" | "stale" | "unversioned"> {
  if (path.endsWith(".html") || path === "/public-shell/sw.js") return "unversioned";
  const token = VERSION_QUERY.exec(url.search)?.[1];
  if (!token) return "unversioned";
  const versions = await assetVersions(assets, url);
  const expected = isObject(versions) ? versions[path.slice(1)] : undefined;
  if (typeof expected !== "string") return "unversioned";
  if (expected === token) return "current";
  return path.startsWith("/js/") && path.endsWith(".js") ? "stale" : "unversioned";
}

function assetCacheControl(path: string, status: number, versioned: boolean) {
  if (path === "/artifact-manifest.json") return "no-store";
  if ((versioned || HASHED_CHUNK.test(path)) && (status === 200 || status === 304)) return IMMUTABLE;
  return path.endsWith(".html") || path.endsWith(".js") || path.endsWith(".css") ? "no-cache" : "public, max-age=300";
}

type PageSwitches = ReturnType<typeof pageSwitches>;

function pageSwitches(env: AppEnv, path: string, pathname: string) {
  return Promise.all([
    path === "/pipeline.html" && switchedOn(env, DEAL_TOURS),
    pathname === "/vendors" && switchedOn(env, "vendor-territory-tiles"),
    ["/pipeline.html", "/lease-anniversaries.html", "/workspace.html", "/inbox.html"].includes(path)
      ? readRoutingSetting(env, "deal-cutover-date")
      : null,
  ]);
}

function homeBootEnabled(env: AppEnv, path: string, pathname: string, searchParams: URLSearchParams) {
  return (
    path === "/workspace.html" &&
    pathname === "/" &&
    !searchParams.has("cover") &&
    !searchParams.has("mode") &&
    (env?.APP_ENV === "production" || env?.APP_ENV === "staging")
  );
}

function assetRequestHeaders(request: Request, path: string) {
  const forwarded = new Headers({ accept: request.headers.get("accept") || "*/*" });
  // Pages are rewritten from the routing switches, so only static files may answer 304.
  if (!path.endsWith(".html")) {
    for (const name of VALIDATORS) {
      const value = request.headers.get(name);
      if (value !== null) forwarded.set(name, value);
    }
  }
  return forwarded;
}

// The old offline Tour shell loads this module at startup but never caches it.
async function assetBody(request: Request, response: Response, path: string, headers: Headers) {
  if (!response.ok || path !== "/js/ui-switcher-history.generated.js") return response.body;
  headers.delete("content-length");
  headers.delete("etag");
  if (request.method !== "GET") return response.body;
  return `if (location.pathname === '/tours/day.html') location.replace('/tours' + location.search);
${await response.text()}`;
}

async function assetResponse(request: Request, env: AppEnv, path: string, switches?: PageSwitches, session = "") {
  const assets = env?.ASSETS;
  if (!assets?.fetch) return json({ error: "app_assets_unavailable" }, 503);
  const url = new URL(request.url);
  const { pathname, search } = url;
  const view = pathname === "/deals" ? url.searchParams.get("view") : null;
  const homeBoot = homeBootEnabled(env, path, pathname, url.searchParams);
  const versionState = await assetVersionState(assets, url, path);
  if (versionState === "stale")
    return secure(new Response(null, { status: 404, headers: { "cache-control": "no-store" } }), path);
  url.pathname = path;
  url.search = "";
  const response = await assets.fetch(
    new Request(url, {
      method: request.method === "HEAD" ? "HEAD" : "GET",
      headers: assetRequestHeaders(request, path),
    }),
  );
  const headers = new Headers(response.headers);
  headers.set("cache-control", assetCacheControl(path, response.status, versionState === "current"));
  if (path === "/public-shell/sw.js") headers.set("service-worker-allowed", "/");
  const body = await assetBody(request, response, path, headers);
  const portal = path === "/pipeline.html" ? URL.parse(env.CLIENT_PORTAL_ORIGIN ?? "") : null;
  const portalOrigin =
    portal?.protocol === "https:" && portal.origin === env.CLIENT_PORTAL_ORIGIN ? portal.origin : null;
  const nonce = path.endsWith(".html")
    ? btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
    : null;
  const asset = secure(
    new Response(body, { status: response.status, statusText: response.statusText, headers }),
    path,
    portalOrigin,
    view,
    nonce,
  );
  // Only pages carry a nonce.
  if (request.method !== "GET" || !asset.ok || nonce === null) return asset;
  return paintPage(asset, { env, path, pathname, search, homeBoot, nonce, session, switches });
}

type PagePaint = {
  env: AppEnv;
  path: string;
  pathname: string;
  search: string;
  homeBoot: boolean;
  nonce: string;
  session: string;
  switches: PageSwitches | undefined;
};

async function paintPage(
  asset: Response,
  { env, path, pathname, search, homeBoot, nonce, session, switches }: PagePaint,
) {
  const workPage =
    (path === "/pipeline.html" && pathname === "/deals") || (path === "/business.html" && pathname === "/clients");
  const directorySelection = pathname === "/leads" || pathname === "/vendors";
  const [tourPlanner, vendorTerritoryTiles, date] = await (switches ?? pageSwitches(env, path, pathname));
  const rewriter = new HTMLRewriter().on("html", {
    element(node) {
      if (workPage) node.setAttribute("data-first-paint", "");
      if (homeBoot) node.setAttribute("data-home-boot", "");
      node.setAttribute("data-home-today-from-engine", "");
      node.setAttribute("data-updates-from-engine", "");
      node.setAttribute("data-partner-sign-in", "engine");
      if (directorySelection) node.setAttribute("data-directory-selection", "");
      node.setAttribute("data-clients-vendors-from-engine", "");
      if (vendorTerritoryTiles) node.setAttribute("data-vendor-territory-tiles", "");
      if (tourPlanner) node.setAttribute("data-deal-tours-from-engine", "");
      node.setAttribute("data-deals-from-engine", "");
      node.setAttribute(
        "data-deals-saves-from-engine",
        typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : "",
      );
    },
  });
  rewriter.on('script[type="importmap"]', {
    element(node) {
      node.setAttribute("nonce", nonce);
    },
  });
  if (session)
    rewriter.on("head", {
      element(node) {
        node.append(`<script type="application/json" id="doctorcre-session">${session}</script>`, { html: true });
      },
    });
  if (workPage) paintWorkPage(rewriter, pathname, search);
  return rewriter.transform(asset);
}

function copySessionCookies(from: Response, to: Response) {
  const values =
    typeof from.headers.getSetCookie === "function"
      ? from.headers.getSetCookie()
      : [from.headers.get("set-cookie")].filter((value): value is string => Boolean(value));
  if (!values.length) return to;
  const headers = new Headers(to.headers);
  for (const value of values) headers.append("set-cookie", value);
  return new Response(to.body, { status: to.status, statusText: to.statusText, headers });
}

function copyServerTiming(from: Response, to: Response) {
  const timing = from.headers.get("server-timing");
  if (!timing) return to;
  const headers = new Headers(to.headers);
  headers.append("server-timing", timing);
  return new Response(to.body, { status: to.status, statusText: to.statusText, headers });
}

const unavailable = () => json({ error: "engine_unavailable" }, 503);

type JsonObject = Record<string, unknown>;
type ArgCheck = (value: unknown) => boolean;
type EngineReadRoute = {
  path: string;
  segment?: string;
  search?: string;
  listOnly?: boolean;
  args?: Record<string, ArgCheck>;
  accepts?: (args: JsonObject) => boolean;
  query?: (args: JsonObject) => string;
};
// A tools/call request body, read without trusting its shape.
type ToolCall = { id: unknown; name: unknown; arguments: unknown };
type SaveCall = ToolCall & { name: string; arguments: JsonObject };
type EngineSave = { path: string; body: JsonObject };

const isString = (value: unknown): value is string => typeof value === "string";
const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isVersion = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const DEALS = "deals-from-engine";
const NEXT_DEAL_SAVES = "deals-saves-from-engine";
const DEAL_TOURS = "deal-tours-from-engine";
const HOME_TODAY = "/api/engine/home/today";
const LEGACY_HOME_MARKS = new Set(["snooze-home-inbox", "settle-home-inbox", "unsettle-home-inbox"]);
const HOME_WRITES = new Map([
  ["end-engine-home-step", ["next-steps", "end"]],
  ["reopen-engine-home-step", ["next-steps", "reopen"]],
  ["decide-engine-home-proposal", ["proposals", "decision"]],
  ["edit-engine-home-draft", ["reply-drafts", "edit"]],
  ["dismiss-engine-home-draft", ["reply-drafts", "dismissal"]],
  ["submit-engine-home-draft", ["reply-drafts", "submission"]],
  ["retry-engine-home-draft", ["reply-drafts", "retry"]],
]);
const homeDetail = (path: string, query: Record<string, ArgCheck> = {}): EngineReadRoute => ({
  path: "/api/engine/" + path,
  segment: "id",
  args: { id: (value) => isUuid(value), ...query },
  accepts: ({ id }) => isUuid(id),
});
const isDealIds = (ids: unknown): ids is string[] =>
  Array.isArray(ids) && ids.length > 0 && ids.length <= 50 && ids.every(isUuid);
// Each old read the engine can answer, by tool name or business GET path: its
// Engine path and, for a tool, a check per argument.
// A `segment` argument becomes the last path segment. `search` seeds fixed query parameters.
// A business GET keeps its query text and, unless listOnly, its record id. The engine checks both.
const ENGINE_READS = new Map<string, EngineReadRoute>([
  [
    "deal-room-board",
    {
      path: "/api/engine/deals",
      args: {
        workspace: isString,
        account_client_id: isString,
        include: isString,
        defer_timeline: (value) => value === true,
      },
    },
  ],
  [
    "get-deal-room",
    {
      path: "/api/engine/deals",
      segment: "deal",
      args: { deal: isString, defer_sections: (value) => value === true },
      accepts: ({ deal }) => isString(deal) && !["", ".", ".."].includes(deal),
    },
  ],
  [
    "get-call-context",
    {
      path: "/api/engine/call-context",
      args: { deal_ids: isDealIds },
      accepts: ({ deal_ids }) => Boolean(deal_ids),
      query: ({ deal_ids }) =>
        isDealIds(deal_ids) ? new URLSearchParams(deal_ids.map((id) => ["deal_id", id])).toString() : "",
    },
  ],
  [
    "search-parties-v1",
    {
      path: "/api/engine/parties/search",
      search: "kind=person",
      args: { query: isString },
      accepts: ({ query }) => isString(query) && Boolean(query.trim()),
    },
  ],
  // Without the workspace the old tool answers Home's legacy board, which the engine does not serve.
  [
    "lead-board",
    {
      path: "/api/engine/leads",
      accepts: ({ workspace }) => workspace === "leads",
      args: {
        workspace: isString,
        group: isString,
        lead_id: isString,
        correspondence_cursor: isObject,
        stage_history_cursor: isString,
      },
    },
  ],
  [
    "quiet-follow-ups",
    {
      path: "/api/engine/quiet-follow-ups",
      args: { lead_days: Number.isFinite, vendor_days: Number.isFinite, owner_slug: isString },
    },
  ],
  [
    "list-practice-origination",
    { path: "/api/engine/reasons-to-reach-out", args: { limit: Number.isFinite, before_id: isString } },
  ],
  [HOME_TODAY, { path: HOME_TODAY }],
  ["read-home-inbox-v5", { path: "/api/engine/home/inbox", args: {} }],
  ["read-engine-home-proposal", homeDetail("proposals", { deal_id: (value) => isUuid(value) })],
  ["read-engine-home-draft", homeDetail("reply-drafts")],
  [
    "read-engine-home-card",
    {
      path: "/api/engine/home/cards",
      segment: "item_id",
      args: { item_id: isHomeReviewId },
      accepts: ({ item_id }) => isHomeReviewId(item_id),
    },
  ],
  ["read-invoice-tracker", { path: "/api/engine/invoices", args: {} }],
  [
    "ideal-client-profile",
    { path: "/api/engine/client-fit", args: { vertical: isString, city: isString, state: isString } },
  ],
  ["capture-queue", { path: "/api/engine/capture-queue", args: {} }],
  ["find", { path: "/api/engine/find", args: { query: isString } }],
  [
    "find-and-catch-up",
    { path: "/api/engine/recent-activity", args: { query: isString, limit: Number.isFinite, ref: isString } },
  ],
  [
    "read-vendor-meetings",
    {
      path: "/api/engine/vendor-meetings",
      args: { view: isString, q: isString, limit: Number.isFinite, cursor: isString },
    },
  ],
  ["/api/v1/business/clients", { path: "/api/engine/clients" }],
  ["/api/v1/business/vendors", { path: "/api/engine/vendors" }],
  ["/api/v1/business/vendors/summary", { path: "/api/engine/vendors/summary", listOnly: true }],
  ["/api/v1/business/relationships", { path: "/api/engine/relationships", listOnly: true }],
]);
const BUSINESS_GET = /^(\/api\/v1\/business\/(?:vendors\/summary|[a-z]+))(?:\/([^/]+))?$/i;

const isCalendarAnswer = (verb: string, args: unknown) =>
  verb === "answer-board-question" && isObject(args) && args.board_id === "calendar-agenda";

// A missing verb misses every lookup below, as an unknown one does.
function effectiveMcpVerb({ name, arguments: supplied }: ToolCall) {
  const wrapped = name === "call-verb";
  const verb = wrapped ? (isObject(supplied) ? supplied.verb : undefined) : name;
  let args: unknown = wrapped ? (isObject(supplied) ? supplied.args : undefined) : supplied;
  if (wrapped && isString(args)) {
    try {
      args = JSON.parse(args);
    } catch {
      args = null;
    }
  }
  return { verb: isString(verb) ? verb : "", args };
}

async function readRequestJson(request: Request): Promise<unknown> {
  try {
    return await request.clone().json();
  } catch (error) {
    if (!(error instanceof SyntaxError) && errorName(error) !== "AbortError")
      console.warn("Could not read the App request body.");
    return null;
  }
}

async function mcpCall(request: Request, url: URL): Promise<ToolCall | null> {
  if (request.method !== "POST" || url.pathname !== "/mcp") return null;
  const body = await readRequestJson(request);
  if (!isObject(body) || body.method !== "tools/call") return null;
  const params = isObject(body.params) ? body.params : {};
  return { id: body.id, name: params.name, arguments: params.arguments };
}

// The old system's tools/call reply around an engine answer's exact text.
function mcpReply(call: ToolCall, response: Response, text: string, isError: boolean) {
  const content = [{ type: "text", text }];
  return copyServerTiming(
    response,
    copySessionCookies(
      response,
      json({ jsonrpc: "2.0", id: call.id ?? null, result: isError ? { isError, content } : { content } }),
    ),
  );
}

// The registered read a request asks for: a business GET, or a tool call with its arguments.
function engineRead(request: Request, url: URL, call: ToolCall | undefined) {
  if (request.method === "GET") {
    const [, path = url.pathname, id] = BUSINESS_GET.exec(url.pathname) ?? [];
    const read = ENGINE_READS.get(path);
    if (!read) return null;
    if (!id) return { read, args: {}, record: "" };
    if (read.listOnly || (!isUuid(id) && !isLegacyDirectoryRef(path.split("/").at(-1), id))) return null;
    return { read, args: {}, record: `/${id}` };
  }
  const read = call && isString(call.name) ? ENGINE_READS.get(call.name) : undefined;
  const checks = read?.args;
  const args = call?.arguments === undefined ? {} : call.arguments;
  if (
    !read ||
    !checks ||
    !isObject(args) ||
    Object.entries(args).some(([key, value]) => !Object.hasOwn(checks, key) || !checks[key]?.(value)) ||
    (read.accepts && !read.accepts(args))
  )
    return null;
  return { read, args, record: "" };
}

async function prospectsOn(env: AppEnv) {
  const [board, saves] = await Promise.all([switchedOn(env, DEALS), switchedOn(env, NEXT_DEAL_SAVES)]);
  return board && saves;
}

async function readRoutingSetting(env: AppEnv, key: string) {
  try {
    return await env?.ENGINE_ROUTING?.get(key, { cacheTtl: 30 });
  } catch {
    console.warn("Could not read an App routing setting.", { key });
    return null;
  }
}

async function switchedOn(env: AppEnv, key: string) {
  return (await readRoutingSetting(env, key)) === "on";
}

// The app's own deadline for these reads in src/ui/js/live-client.ts and src/ui/js/leads-client.ts.
const READ_DEADLINE_MS = 10_000;

type EngineReadRequest = NonNullable<ReturnType<typeof engineRead>>;
type BodyReader = { reader?: ReadableStreamDefaultReader<Uint8Array> | undefined };

function engineReadHeaders(request: Request, call: ToolCall | undefined) {
  const headers = new Headers();
  for (const key of ["cookie", "origin"]) {
    const value = request.headers.get(key);
    if (value !== null) headers.set(key, value);
  }
  if (call?.name === "find" && request.headers.get("x-doctorcre-search") === "search.v1")
    headers.set("x-doctorcre-search", "search.v1");
  return headers;
}

function setEngineReadUrl(url: URL, { read, args, record }: EngineReadRequest, call: ToolCall | undefined) {
  if (!call) {
    url.pathname = read.path + record;
    return;
  }
  url.pathname = read.segment ? `${read.path}/${encodeURIComponent(String(args[read.segment]))}` : read.path;
  if (read.query) {
    url.search = read.query(args);
    return;
  }
  url.search = read.search ?? "";
  // The engine takes the old tool's arguments as query text, an object as its JSON.
  for (const [key, value] of Object.entries(args)) {
    if (key !== read.segment) url.searchParams.set(key, typeof value === "string" ? value : JSON.stringify(value));
  }
}

async function readText(reader: ReadableStreamDefaultReader<Uint8Array> | undefined) {
  const chunks: string[] = [];
  const decoder = new TextDecoder();
  if (reader) {
    // eslint-disable-next-line no-restricted-syntax -- Engine body reads stop when the read deadline cancels this reader.
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(decoder.decode(value, { stream: true }));
    }
  }
  chunks.push(decoder.decode());
  return chunks.join("");
}

async function engineBoardText(env: AppEnv, text: string) {
  const board = readEngineBoard(JSON.parse(text));
  if (board === null) return null;
  if (!board) return text;
  const prospects = await prospectsOn(env);
  return JSON.stringify({
    ...board,
    board_from_engine: true,
    ...(prospects ? { engine_prospects: true } : {}),
    next_deal_saves: true,
  });
}

// The old tool's answer carries markers the App reads to trust the Engine shape.
async function engineToolText(env: AppEnv, name: unknown, response: Response, text: string) {
  if (!response.ok) return text;
  if (name === "deal-room-board") return engineBoardText(env, text);
  if (name === "get-deal-room") {
    const detail: unknown = JSON.parse(text);
    return isEngineDealDetail(detail) ? JSON.stringify({ ...detail, next_deal_saves: true }) : text;
  }
  if (name === "read-home-inbox-v5") {
    const inbox: unknown = JSON.parse(text);
    if (isObject(inbox) && inbox.schema_version === "home-inbox.v5")
      return JSON.stringify({ ...inbox, engine_marks: true });
  }
  return text;
}

function directoryAnswer(read: EngineReadRoute, response: Response, text: string) {
  const body =
    read.path === "/api/engine/relationships" && response.ok
      ? JSON.stringify({ ...JSON.parse(text), can_request_introductions: false })
      : text;
  return copyServerTiming(
    response,
    copySessionCookies(response, new Response(body, { status: response.status, headers: JSON_HEADERS })),
  );
}

async function readEngineAnswer(
  env: AppEnv,
  request: Request,
  signal: AbortSignal,
  body: BodyReader,
  read: EngineReadRoute,
  call: ToolCall | undefined,
) {
  const response = await engineFetch(request, env);
  if (signal.aborted) {
    cancelUnusedStream(response.body);
    return null;
  }
  if ([401, 403, 429].includes(response.status)) return response;
  if (response.status >= 500 || (response.status !== 200 && response.status < 400)) {
    cancelUnusedStream(response.body);
    return null;
  }
  body.reader = response.body?.getReader();
  const text = await readText(body.reader);
  if (!call) return directoryAnswer(read, response, text);
  const answer = await engineToolText(env, call.name, response, text);
  return answer === null ? null : mcpReply(call, response, answer, response.status >= 400);
}

function refusedEngineRead(call: ToolCall | undefined) {
  if (
    call &&
    isString(call.name) &&
    ["deal-room-board", "get-deal-room", "get-call-context", "search-parties-v1"].includes(call.name)
  )
    return saveRefusal(call, "invalid_arguments", "Reload Deals and try again.");
  return null;
}

async function engineResponse(request: Request, env: AppEnv, call?: ToolCall) {
  const url = new URL(request.url);
  const asked = engineRead(request, url, call);
  if (!asked) return refusedEngineRead(call);
  const origin = request.headers.get("origin");
  if (origin && origin !== url.origin) return json({ error: "origin_mismatch" }, 403);
  const headers = engineReadHeaders(request, call);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const body: BodyReader = {};
  try {
    setEngineReadUrl(url, asked, call);
    const { signal } = controller;
    const response = await Promise.race([
      readEngineAnswer(env, new Request(url, { headers, signal, redirect: "manual" }), signal, body, asked.read, call),
      new Promise<null>((resolve) => {
        // eslint-disable-next-line no-restricted-syntax -- One engine deadline per read, cleared when the response settles.
        timer = setTimeout(() => {
          controller.abort();
          cancelUnusedStream(body.reader);
          resolve(null);
        }, READ_DEADLINE_MS);
      }),
    ]);
    if (response) return response;
  } catch {
    return unavailable();
  } finally {
    clearTimeout(timer);
    body.reader?.releaseLock();
  }
  return unavailable();
}

// New-schema receipts are separate from the legacy tool receipts.
const CUTOVER_SAVES = new Set([
  "patch-deal-field",
  "update-deal",
  "set-next-step",
  "complete-deal-item",
  "record-deal-item",
  "add-deal-note",
  "new-deal",
  "set-market-agent",
  "add-critical-date",
  "remove-deal-participant",
  "confirm-critical-date",
  "resolve-critical-date",
  "instruct-deal-item",
  "revert-deal-field",
  "resolve-conflict",
  "undo-invoice-close",
  "undo-automatic-phase-move",
  "create-national-account",
  "set-national-account-owner",
  "create-national-market-deal",
]);
const isUuid = (value: unknown): value is string =>
  isString(value) && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
function isHomeReviewId(value: unknown) {
  if (!isString(value)) return false;
  const [kind, id, extra] = value.split(":");
  return (kind === "suggestion" || kind === "reply_draft") && isUuid(id) && extra === undefined;
}

type Post = (path: string, body?: JsonObject) => EngineSave;
type Changes = (patch: JsonObject) => EngineSave;

function newDealSave(args: JsonObject, post: Post) {
  const {
    name,
    client_id,
    prospect_id,
    seen_prospect_change_id,
    owner,
    phase,
    kind,
    reason,
    market_id,
    renews_lease_id,
    seen_lease_version_id,
    referred_by_party_id,
  } = args;
  const optionalUuid = (value: unknown) => value === undefined || isUuid(value);
  if (!isUuid(client_id) || !optionalUuid(prospect_id) || !optionalUuid(referred_by_party_id)) return null;
  return post("/deals", {
    name,
    client_id,
    referred_by_party_id,
    prospect_id,
    seen_prospect_change_id,
    owner,
    phase,
    kind,
    reason,
    market_id,
    renews_lease_id,
    seen_lease_version_id,
  });
}

function nationalMarketDealSave(args: JsonObject, post: Post) {
  const { account_client_id, market_id, name, owner, phase, reason, client_id, new_location, market_agent_id } = args;
  if (!isUuid(account_client_id) || !isUuid(market_id)) return null;
  return post("/deals", {
    national_account_id: account_client_id,
    market_id,
    name,
    owner,
    phase,
    reason,
    client_id,
    new_location,
    market_agent_id,
  });
}

function nationalAccountSave({ name, owner, company_id, force_new }: JsonObject, post: Post) {
  return post("/national-accounts", { name, owner, company_id, force_new });
}

function nationalAccountOwnerSave({ account_client_id, owner, base_version }: JsonObject, post: Post) {
  return isUuid(account_client_id)
    ? post(`/national-accounts/${account_client_id}/owner`, { owner, base_version })
    : null;
}

// Saves that name no existing deal.
const NON_DEAL_SAVES = new Map<string, (args: JsonObject, post: Post) => EngineSave | null>([
  ["new-deal", newDealSave],
  ["create-national-market-deal", nationalMarketDealSave],
  ["create-national-account", nationalAccountSave],
  ["set-national-account-owner", nationalAccountOwnerSave],
]);

function closeDealSave(args: JsonObject, changes: Changes) {
  const { outcome, closed_on, won_value, lost_reason } = isObject(args.fields) ? args.fields : {};
  const from = args.phase_from;
  if (from !== null && !isString(from)) return null;
  if (outcome === "won")
    return changes({
      phase: {
        from,
        to: "closed",
        on: closed_on,
        ...(isString(args.change_reason) && { reason: args.change_reason }),
      },
      ...(won_value != null && { fields: { closed_value: won_value } }),
    });
  if (outcome === "lost") return changes({ phase: { from, to: "dead", on: closed_on, reason: lost_reason } });
  return null;
}

function patchDealFieldSave(args: JsonObject, changes: Changes) {
  const { field, value } = args;
  if (field === "phase" && value !== "closed" && (args.phase_from === null || isString(args.phase_from))) {
    const reason = isString(args.change_reason) ? args.change_reason : undefined;
    return changes({ phase: { from: args.phase_from, to: value, reason } });
  }
  if (field === "owner" && isString(value) && value) return changes({ fields: { owner: value } });
  if (field === "market" && (value === null || isUuid(value))) return changes({ fields: { market_id: value } });
  if (field === "operating_state" && isObject(value) && value.state === "parked") {
    return changes({ fields: { parking_reason: value.reason, parking_note: value.note || null } });
  }
  if (field === "operating_state" && isObject(value) && value.state === "active") {
    return changes({ fields: { parking_reason: null, parking_note: null } });
  }
  return null;
}

function dealPartySave(verb: string, args: JsonObject, deal: string, idempotency_key: string) {
  const marketAgent = verb === "set-market-agent";
  const party_id = marketAgent ? args.agent_party_id : args.party_id;
  if (!isUuid(party_id)) return null;
  return dealParty(deal, idempotency_key, party_id, marketAgent ? "market_agent" : args.role, !marketAgent);
}

function dealRecordSave(verb: string, args: JsonObject, deal: string, idempotency_key: string, post: Post) {
  const changes: Changes = (patch) => post(`/deals/${deal}/changes`, { seen_change_id: args.seen_change_id, ...patch });
  switch (verb) {
    case "undo-automatic-phase-move":
      return isUuid(args.event_id) ? phaseUndo(deal, idempotency_key, args.event_id, args.seen_change_id) : null;
    case "undo-invoice-close":
      return isUuid(args.invoice_id) ? post(`/invoice-emails/${args.invoice_id}/undo`) : null;
    case "set-market-agent":
    case "remove-deal-participant":
      return dealPartySave(verb, args, deal, idempotency_key);
    case "add-critical-date":
      return addDealDate(deal, idempotency_key, args);
    case "confirm-critical-date":
    case "resolve-critical-date":
      return isUuid(args.critical_date_id)
        ? decideDealDate(args.critical_date_id, idempotency_key, verb === "confirm-critical-date", args)
        : null;
    case "update-deal":
      return closeDealSave(args, changes);
    case "patch-deal-field":
      return patchDealFieldSave(args, changes);
    case "set-next-step":
      return post("/next-steps", {
        deal_id: deal,
        what: args.text,
        due_on: args.next_date ?? undefined,
        replaces: "current",
        seen_current_step: args.seen_current_step,
      });
    case "complete-deal-item":
      return isUuid(args.item_id)
        ? post(`/next-steps/${args.item_id}/end`, {
            resolution: "done",
            base_version: args.base_version,
          })
        : null;
    case "record-deal-item":
      return post("/next-steps", {
        deal_id: deal,
        what: args.title,
        due_on: args.due_on ?? undefined,
        item: { title: args.title, bullets: args.bullets, source_ref: args.source_ref },
      });
    case "add-deal-note":
      return post("/activities", {
        kind: "note",
        happened_at: args.happened_at,
        about: [{ deal_id: deal }],
        summary: args.text,
      });
    default:
      return null;
  }
}

function nextDealSave(verb: string, args: JsonObject): EngineSave | null {
  const { deal, idempotency_key } = args;
  if (!isUuid(idempotency_key)) return null;
  const post: Post = (path, body = {}) => ({ path: "/api/engine" + path, body: { idempotency_key, ...body } });
  const nonDeal = NON_DEAL_SAVES.get(verb);
  if (nonDeal) return nonDeal(args, post);
  if (!isUuid(deal)) return null;
  return dealRecordSave(verb, args, deal, idempotency_key, post);
}

function saveRefusal(call: ToolCall, error: string, hint: string) {
  return mcpReply(call, new Response(null), JSON.stringify({ error, hint }), true);
}

const DEAL_CREATE_REFUSALS = new Map<unknown, string>([
  ["deal_party_party_id_fkey", "Choose an existing client."],
  ["deal_party_client_is_a_client", "Choose an existing client."],
  ["deal_market_id_fkey", "Choose an existing market."],
  ["deal_renewal_names_lease", "Choose an existing lease to renew."],
  ["deal_renews_lease_id_fkey", "Choose an existing lease to renew."],
  ["deal_name_exists", "A deal with this name already exists."],
  ["not_a_prospect", "This person or company is no longer a prospect."],
  ["lead_or_client_how_found", "Record how you found this person or company before using them as a client."],
  [
    "location_not_in_account",
    "This location is no longer in the account. Reopen Add market deal to choose a location.",
  ],
  ["location_name_exists", "Choose the existing location with that name."],
]);

const refusalRule = (body: JsonObject) => (body.error === "database_refused_the_statement" ? body.rule : body.error);

function dealPeopleAndDateHint(name: string, body: JsonObject) {
  const rule = refusalRule(body);
  switch (rule) {
    case "deal_party_pkey":
      return "This person or company already has that role on the deal.";
    case "deal_party_party_id_fkey":
      return "Choose an existing person or company.";
    case "deal_party_role_fkey":
      return "Choose a role for this person or company.";
    case "critical_date_status_moves":
      return "This date cannot be marked that way.";
    case "invalid_field_value":
    case "missing_required":
      if (name === "add-critical-date") return "Enter a valid date and where it came from.";
      if (name === "resolve-critical-date") return "Choose how to mark this date and enter a reason.";
      break;
    case "not_found":
      if (name === "remove-deal-participant") return "That person or company is no longer in that role on the deal.";
      if (name.endsWith("-critical-date") && name !== "add-critical-date") return "That date is no longer on the deal.";
      break;
    case "version_conflict":
      if (name === "confirm-critical-date" || name === "resolve-critical-date")
        return "Reload the deal to see the current state of this date.";
      return "Reload the deal before saving again.";
  }
  return null;
}

type CutoverRequest = {
  name: string;
  args: JsonObject;
  marketDeal: boolean;
  creating: boolean;
  accountSave: boolean;
  undoesPhase: boolean;
};

function cutoverRequest({ name, arguments: args }: SaveCall): CutoverRequest {
  const marketDeal = name === "create-national-market-deal";
  return {
    name,
    args,
    marketDeal,
    creating: name === "new-deal" || marketDeal,
    accountSave: name === "create-national-account" || name === "set-national-account-owner",
    undoesPhase: name === "undo-automatic-phase-move",
  };
}

function staleCutoverRefusal(call: SaveCall, cutover: CutoverRequest, fromNext: boolean) {
  const { name, args, creating, accountSave, undoesPhase } = cutover;
  if (undoesPhase && !fromNext) return saveRefusal(call, "version_conflict", "Reload Deals before using Undo.");
  if (creating && !fromNext) return saveRefusal(call, "reload_deals", "Reload Deals before adding a deal.");
  if (accountSave && !fromNext) return saveRefusal(call, "reload_deals", "Reload Deals before saving the account.");
  if (name === "complete-deal-item" && !isVersion(args.base_version))
    return saveRefusal(call, "version_conflict", "Reload the item before marking it done.");
  return null;
}

function accountRefusalHint(name: string, args: JsonObject, body: JsonObject) {
  if (body.error === "version_conflict") return "This account changed. Reload Deals before saving the owner.";
  if (body.error === "already_national_account") return "This company is already a national account.";
  if (body.error === "not_found")
    return args.company_id
      ? "That company is no longer available. Choose another company or edit the account details."
      : "This account is no longer available.";
  return name === "set-national-account-owner"
    ? "Choose Joe or Dell as the owner."
    : "Check the company name and choose Joe or Dell as the owner.";
}

function dealChangeRefusalHint(name: string, body: JsonObject) {
  const invalidClosingDate =
    name === "update-deal" &&
    body.error === "invalid_field_value" &&
    Array.isArray(body.fields) &&
    body.fields.length === 1 &&
    body.fields[0] === "phase";
  if (invalidClosingDate) return "Choose a closing date between the day the deal reached its current phase and today.";
  if (name === "set-market-agent" || name === "remove-deal-participant" || name.endsWith("-critical-date"))
    return dealPeopleAndDateHint(name, body) ?? "Review the deal and try saving again.";
  if (
    ["undo-invoice-close", "undo-automatic-phase-move"].includes(name) &&
    typeof body.hint === "string" &&
    body.hint.trim()
  )
    return body.hint;
  if (body.error === "version_conflict" && name === "complete-deal-item")
    return "This item changed while it was open. Reload it before marking it done.";
  if (body.error === "version_conflict")
    return name === "set-next-step"
      ? "The next step changed. Review it before saving again."
      : "This deal changed. Reload the deal before saving.";
  if (body.error === "invoice_already_paid") return "The invoice has been paid, so the close cannot be undone.";
  if (body.error === "step_ended") return "This step was already closed. Reload the deal to see its current steps.";
  return "The change could not be saved. Review the deal and try again.";
}

function cutoverRefusalHint({ name, args, marketDeal, creating, accountSave }: CutoverRequest, body: JsonObject) {
  if (accountSave) return accountRefusalHint(name, args, body);
  const badMarketAgent =
    marketDeal &&
    body.error === "invalid_field_value" &&
    Array.isArray(body.fields) &&
    body.fields.includes("market_agent_id");
  if (badMarketAgent) return "Choose an existing person as the market agent.";
  if (marketDeal && body.error === "not_found") return "This national account is no longer available.";
  if (creating) return DEAL_CREATE_REFUSALS.get(refusalRule(body)) ?? "Check the deal details and try again.";
  return dealChangeRefusalHint(name, body);
}

function cutoverRefusal(call: SaveCall, cutover: CutoverRequest, response: Response, body: JsonObject) {
  const { name, args, creating, undoesPhase } = cutover;
  if (
    undoesPhase &&
    body.error === "version_conflict" &&
    body.hint === "Undo would return this deal to Closed deals or Lost deals."
  ) {
    return saveRefusal(call, "undo_returns_to_ended_deals", body.hint);
  }
  if (
    name === "create-national-account" &&
    body.error === "account_name_exists" &&
    !args.force_new &&
    !args.company_id
  ) {
    return mcpReply(
      call,
      response,
      JSON.stringify({
        needs_confirm: true,
        candidates: body.candidates,
        hint: "This name is already on file. Choose a company below or confirm that you want to add a separate company.",
      }),
      false,
    );
  }
  if (name === "undo-invoice-close" && body.rule === "invoice_email_undo_current") body.error = "version_conflict";
  if (creating && args.seen_lease_version_id && body.error === "version_conflict")
    return saveRefusal(call, "version_conflict", "The lease or renewal changed. Refresh Renewals in Clients.");
  return mcpReply(call, response, JSON.stringify({ ...body, hint: cutoverRefusalHint(cutover, body) }), true);
}

function accountSaved(name: string, args: JsonObject, body: JsonObject) {
  return (
    isUuid(body.account_client_id) &&
    body.owner === args.owner &&
    (name === "create-national-account"
      ? !args.company_id || body.account_client_id === args.company_id
      : body.account_client_id === args.account_client_id)
  );
}

function criticalDateSaved(name: string, args: JsonObject, body: JsonObject) {
  return (
    isUuid(body.critical_date_id) &&
    (name === "add-critical-date" || body.critical_date_id === args.critical_date_id) &&
    body.status === (name === "resolve-critical-date" ? args.resolution : "open")
  );
}

// The Engine receipt names the record the save asked for.
function cutoverSaved(
  { name, args, creating, accountSave, undoesPhase }: CutoverRequest,
  save: EngineSave,
  body: JsonObject,
) {
  if (accountSave) return accountSaved(name, args, body);
  if (creating) return isUuid(body.deal_id) && isVersion(body.change_id);
  if (undoesPhase) return body.deal_id === args.deal && isString(body.phase) && isString(body.phase_changed_at);
  if (name === "undo-invoice-close") return body.invoice_id === args.invoice_id && body.status === "undone";
  if (save.path.endsWith("/changes")) return body.deal_id === args.deal;
  if (save.body.party_id)
    return body.deal_id === args.deal && body.party_id === save.body.party_id && body.role === save.body.role;
  if (name.endsWith("-critical-date")) return criticalDateSaved(name, args, body);
  if (save.path.endsWith("/activities")) return isUuid(body.activity_id);
  return isUuid(body.next_step_id);
}

async function cutoverSave(request: Request, env: AppEnv, call: SaveCall) {
  const cutover = cutoverRequest(call);
  const { name, args } = cutover;
  const fromNext =
    cutover.creating || cutover.accountSave ? args.next_deal_save === true : isVersion(args.seen_change_id);
  const stale = staleCutoverRefusal(call, cutover, fromNext);
  if (stale) return stale;
  const save = nextDealSave(name, args);
  if (!save)
    return saveRefusal(
      call,
      "deal_save_unavailable",
      name === "set-market-agent" && fromNext
        ? "Choose an existing person as the market agent."
        : "This change is temporarily unavailable.",
    );
  if (!fromNext) return saveRefusal(call, "version_conflict", "Reload the deal before saving.");
  const response = await sendEngineSave(request, env, save.path, save.body);
  if (!response || response.status >= 500) return unavailable();
  if ([401, 403, 429].includes(response.status)) return response;
  const body: unknown = await response.json().catch(() => null);
  if (!isObject(body)) return unavailable();
  if (!response.ok) return cutoverRefusal(call, cutover, response, body);
  if (!cutoverSaved(cutover, save, body) || body.error) return unavailable();
  return mcpReply(call, response, JSON.stringify({ ...body, ok: true }), false);
}

const LEAD_ACTIONS = new Map<string, Parameters<typeof leadSaveBody>[0]>([
  ["claim-lead", "claim"],
  ["acknowledge-lead-email", "acknowledge_email"],
  ["update-lead", "stage"],
  ["link-lead-client", "link"],
]);

async function routeLeadSave(
  request: Request,
  env: AppEnv,
  call: SaveCall,
  action: Parameters<typeof leadSaveBody>[0],
) {
  const { lead_id, ...args } = call.arguments;
  const body = leadSaveBody(action, args);
  if (!isUuid(lead_id) || !body) return saveRefusal(call, "invalid_arguments", "Reload Leads.");
  return engineAnswer(
    request,
    env,
    call,
    { path: `/api/engine/leads/${lead_id}/changes` },
    { body, uncertainServerError: true },
  );
}

const DEAL_EMAIL_REFUSALS = new Map<unknown, string>([
  [
    "open_step_exists",
    "You already have an open step on this deal. Finish or change it first, or dismiss this suggestion.",
  ],
  ["database_refused_the_statement", "This email can’t be filed on this deal. Dismiss this suggestion."],
  ["invalid_field_value", "Check the suggestion and any changes you made, or dismiss it."],
  ["version_conflict", "This deal has moved since the suggestion. Dismiss it."],
  ["already_decided", "This suggestion is already gone. Reload the deal to see what remains."],
  ["not_found", "This suggestion is already gone. Reload the deal to see what remains."],
]);

const isSaveCall = (call: ToolCall): call is SaveCall => isString(call.name) && isObject(call.arguments);

async function decideDealEmail(request: Request, env: AppEnv, call: SaveCall) {
  const { proposal_id, decision, idempotency_key, edits } = call.arguments;
  if (
    !isUuid(proposal_id) ||
    !isUuid(idempotency_key) ||
    (decision !== "accept" && decision !== "dismiss") ||
    (edits !== undefined && (decision !== "accept" || !isObject(edits)))
  )
    return saveRefusal(call, "invalid_arguments", "Choose a suggestion to review.");
  const response = await sendEngineSave(request, env, `/api/engine/proposals/${proposal_id}/decision`, {
    decision,
    idempotency_key,
    ...(edits !== undefined && { edits }),
  });
  if (!response || response.status >= 500) return unavailable();
  if ([401, 403, 429].includes(response.status)) return response;
  const body: unknown = await response.json().catch(() => null);
  if (!isObject(body)) return unavailable();
  if (!response.ok) {
    const error = isString(body.error) ? body.error : "suggestion_refused";
    const hint =
      DEAL_EMAIL_REFUSALS.get(error) ??
      "This suggestion could not be saved. Review the linked record or dismiss the suggestion.";
    return mcpReply(call, response, JSON.stringify({ ...body, error, hint }), true);
  }
  if (
    body.error ||
    body.proposal_id !== proposal_id ||
    body.status !== (decision === "accept" ? "accepted" : "dismissed")
  )
    return unavailable();
  return mcpReply(call, response, JSON.stringify({ ...body, ok: true }), false);
}

async function engineSave(request: Request, env: AppEnv, call: ToolCall) {
  if (!isObject(call.arguments)) {
    if (isString(call.name) && CUTOVER_SAVES.has(call.name))
      return saveRefusal(call, "invalid_arguments", "Reload the deal before saving.");
    return null;
  }
  if (!isSaveCall(call)) return null;
  const leadAction = LEAD_ACTIONS.get(call.name);
  if (leadAction) return routeLeadSave(request, env, call, leadAction);
  if (call.name === "decide-engine-deal-email") return decideDealEmail(request, env, call);
  if (call.name === "save-engine-home-mark") {
    const { action } = call.arguments;
    if (!isString(action) || !["snooze", "unsnooze", "drop", "done", "undo_done"].includes(action))
      return saveRefusal(call, "invalid_arguments", "Refresh Home and choose an available action.");
    return engineAnswer(request, env, call, { path: "/api/engine/home/marks" });
  }
  const homeSave = HOME_WRITES.get(call.name);
  if (homeSave) {
    const { id, ...body } = call.arguments;
    if (!isUuid(id)) return saveRefusal(call, "not_found", "Refresh Home and try again.");
    const [record, action] = homeSave;
    return engineAnswer(
      request,
      env,
      call,
      { path: `/api/engine/${record}/${id}/${action}` },
      { body, rawClientError: record === "proposals" },
    );
  }
  if (call.name === "record-commission-receipt") {
    return engineAnswer(
      request,
      env,
      call,
      { path: "/api/engine/invoices/mark-paid" },
      {
        mapReceipt: (receipt) => ({ ...receipt, engine_receipt: true }),
      },
    );
  }
  return CUTOVER_SAVES.has(call.name) ? cutoverSave(request, env, call) : null;
}

const DEAL_PAGE_HINT = "Open the deal page to work from the current record.";
const HOME_HINT = "Open Home to review the current work.";
const RETIRED_HOME_READS = new Set(["today-triage", "calendar-meeting-prep", "list-email-thread-filings"]);
const TOUR_HINT = "Open Tours on the deal page to view existing tours.";
const MONDAY_HINT = "Open Monday review from Deals.";
const PROSPECTS_HINT = "Open Prospects on the Deals board.";
const DOCUMENTS_HINT = "Open Documents on the deal page.";
const FROZEN_TOOLS = new Map([
  ["start-deal-review", MONDAY_HINT],
  ["review-deal", MONDAY_HINT],
  ["end-deal-review", MONDAY_HINT],
  ["complete-one-action", HOME_HINT],
  ["reopen-one-action", HOME_HINT],
  ["resolve-candidate", HOME_HINT],
  ["resolve-post-call-candidate", HOME_HINT],
  ["review-call-outcome", HOME_HINT],
  ["undo-call-change", HOME_HINT],
  ["snooze-email-proposal", HOME_HINT],
  ["handle-email-proposal", HOME_HINT],
  ["confirm-email-filing", HOME_HINT],
  ["confirm-email-next-step", HOME_HINT],
  ["confirm-email-deal-progress", HOME_HINT],
  ["dismiss-email-proposal", HOME_HINT],
  ["edit-email-draft", HOME_HINT],
  ["submit-email-draft", HOME_HINT],
  ["undo-email-thread-filing", HOME_HINT],
  ["set-notification-preference", "Open Home to see current updates."],
  ["log-activity", DEAL_PAGE_HINT],
  ["set-lead", DEAL_PAGE_HINT],
  ["add-deal-participant", DEAL_PAGE_HINT],
  ["register-client-portal", "Open Client website on the deal page."],
  ["append-tour-selection-cart-version", TOUR_HINT],
  ["save-deal-space-search-v1", DEAL_PAGE_HINT],
  ["run-deal-space-search-v1", DEAL_PAGE_HINT],
  ["record-human-fact", DOCUMENTS_HINT],
  ["set-client-publication", DOCUMENTS_HINT],
  ["resolve-fact-review", DOCUMENTS_HINT],
  ["start-deal-deliverable", DOCUMENTS_HINT],
  ["finalize-deal-deliverable", DOCUMENTS_HINT],
  ["abandon-deal-deliverable", DOCUMENTS_HINT],
  ["set-deal-deliverable-visibility", DOCUMENTS_HINT],
  ["set-prospect-engagement-status", PROSPECTS_HINT],
  ["claim-lead", PROSPECTS_HINT],
  ["approve-lead-draft", HOME_HINT],
  ["update-lead", PROSPECTS_HINT],
  ["link-lead-client", PROSPECTS_HINT],
  ["new-lead", PROSPECTS_HINT],
  ["update-vendor", "Open Vendors to see the current records."],
  ["merge-vendor-rows", "Open Vendors to see the current records."],
  ["record-commission-receipt", "Open Invoices to mark an invoice paid."],
]);

const PARTY_TOOLS = new Map([
  ["new-client", "Open Clients and choose New client."],
  ["add-party", "Open Clients or Vendors and choose New client or New vendor."],
  ["link-parties", "Open the client or vendor and choose Link to someone."],
  ["update-party-contact", "Open the client or vendor and choose Edit."],
  ["new-vendor", "Open Vendors and choose New vendor."],
]);

function closedRequest(call: ToolCall) {
  const { verb, args } = effectiveMcpVerb(call);
  if (RETIRED_HOME_READS.has(verb)) return saveRefusal(call, "home_routing_changed", HOME_HINT);
  const calendarAnswer =
    isCalendarAnswer(verb, args) ||
    (verb === "log-activity" && isObject(args) && args.kind === "meeting" && Object.hasOwn(args, "calendar_event_key"));
  if (calendarAnswer)
    return saveRefusal(call, "home_routing_changed", "Refresh Home and answer the question in Today.");
  if (verb === "review-deal-update" || LEGACY_HOME_MARKS.has(verb))
    return saveRefusal(call, "home_routing_changed", "Refresh Home and try again.");
  const hint = PARTY_TOOLS.get(verb) ?? FROZEN_TOOLS.get(verb) ?? (CUTOVER_SAVES.has(verb) ? DEAL_PAGE_HINT : null);
  return hint ? saveRefusal(call, "old_save_closed", hint) : json({ error: "not_available_yet" }, 404);
}

async function sendEngineSave(request: Request, env: AppEnv, path: string, body: unknown) {
  const headers = new Headers({ "content-type": "application/json" });
  for (const key of ["cookie", "origin", "sec-fetch-site", "x-carr-csrf"]) {
    const value = request.headers.get(key);
    if (value !== null) headers.set(key, value);
  }
  try {
    return await engineFetch(
      new Request(new URL(path, request.url), {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        redirect: "manual",
      }),
      env,
    );
  } catch (error) {
    if (errorName(error) !== "AbortError") console.warn("Could not send a save to the Engine.");
    return null;
  }
}

type AnswerOptions = {
  body?: unknown;
  rawClientError?: boolean;
  uncertainServerError?: boolean;
  mapReceipt?: (receipt: JsonObject) => JsonObject;
};

async function engineAnswer(
  request: Request,
  env: AppEnv,
  call: SaveCall,
  save: { path: string },
  { body = call.arguments, rawClientError = false, uncertainServerError = false, mapReceipt }: AnswerOptions = {},
) {
  const response = await sendEngineSave(request, env, save.path, body);
  if (response?.status === 503) return response;
  if (!response || (uncertainServerError && response.status >= 500)) return unavailable();
  let text: string;
  try {
    if (
      (rawClientError && response.status >= 400 && response.status < 500) ||
      [401, 403, 429].includes(response.status)
    )
      return response;
    text = await response.text();
    if (mapReceipt && response.status === 200) {
      const receipt: unknown = JSON.parse(text);
      if (!isObject(receipt)) return unavailable();
      text = JSON.stringify(mapReceipt(receipt));
    }
  } catch {
    return unavailable();
  }
  return mcpReply(call, response, text, response.status !== 200);
}

function release(env: AppEnv) {
  const sourceCommit = /^[0-9a-f]{40}$/.test(env?.GIT_SHA || "") ? env.GIT_SHA : null;
  const provider: VersionMetadata = env?.CF_VERSION_METADATA || {};
  return json({
    service: "doctorcre-app",
    environment: env?.APP_ENV || "unknown",
    source_commit: sourceCommit,
    provider_version_id: provider.id || null,
    provider_version_tag: provider.tag || null,
    provider_version_created_at: provider.timestamp || null,
    route_contract: { schema: routeContract.schema, version: routeContract.version },
  });
}

function actionLinkDestination(payload: unknown, ref: string) {
  const result = readActionLinkTarget(payload);
  if (!result) return null;
  if (decodeActionLink(ref)?.startsWith("ds:") && result.kind !== "doc_skill") return null;
  const draftPath = "/api/engine/home/cards/";
  if (result.kind === "reply_draft" && result.path.startsWith(draftPath)) {
    const card = result.path.slice(draftPath.length);
    return card.startsWith("reply_draft:") && isHomeReviewId(card) ? `/inbox/card/${card}` : null;
  }
  const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
  if (
    result.kind === "doc_skill" &&
    new RegExp(`^/doc-chats\\?chat=${uuid}&turn=${uuid}(&child_job=${uuid})?(&question=${uuid})?$`).test(result.path)
  )
    return result.path;
  if (result.kind === "lead" && /^\/leads\?lead=[^&#]+$/.test(result.path)) return result.path;
  return null;
}

function decodeActionLink(ref: string) {
  if (!/^al1_[A-Za-z0-9_-]{1,120}$/.test(ref)) return null;
  try {
    return atob(ref.slice(4).replace(/-/g, "+").replace(/_/g, "/"));
  } catch (error) {
    if (errorName(error) !== "InvalidCharacterError") console.warn("Could not decode an action link.");
    return null;
  }
}

function retiredActionLink(ref: string) {
  const decoded = decodeActionLink(ref);
  return (
    decoded !== null &&
    /^(cr|fe):[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}:[A-Za-z0-9_-]{1,32}$/.test(
      decoded,
    ) &&
    btoa(decoded).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") === ref.slice(4)
  );
}

function unavailableActionLink(request: Request) {
  return shellMessage(request, 404, {
    title: "Link unavailable · DoctorCRE",
    heading: "This link is no longer available",
    action: '<a href="/">Back to Home</a>',
    style: "shell-refusal",
  });
}

async function openEngineActionLink(request: Request, env: AppEnv, url: URL) {
  const ref = url.pathname.slice(3);
  const resolver = new URL(`/api/engine/action-links/${ref}`, url);
  try {
    const response = await engineFetch(
      new Request(resolver, {
        headers: request.headers,
        signal: request.signal,
      }),
      env,
    );
    if (response.status === 404) {
      cancelUnusedStream(response.body);
      return unavailableActionLink(request);
    }
    if (!response.ok) {
      cancelUnusedStream(response.body);
      return response.status === 401 ? partnerLoginRedirect(url) : signInPage(request);
    }
    const path = actionLinkDestination(await response.json(), ref);
    if (!path) return signInPage(request);
    const destination = new URL(path, url);
    if (url.searchParams.get("mode") === "live") destination.searchParams.set("mode", "live");
    return copySessionCookies(response, Response.redirect(destination, 302));
  } catch {
    return signInPage(request);
  }
}

function oldToursPage(pathname: string) {
  try {
    const path = decodeURIComponent(pathname).replace(/\/+$/, "");
    return /^\/tours(?:\.html)?$/i.test(path) || /^\/tours\/(?:[^/]+\/)*[^/.]+(?:\.html)?$/i.test(path);
  } catch (error) {
    if (!(error instanceof URIError)) console.warn("Could not decode a Tours path.");
    return false;
  }
}

async function moveOldTours(request: Request, env: AppEnv, url: URL) {
  if (!["GET", "HEAD"].includes(request.method)) return json({ error: "method_not_allowed" }, 405);
  const gate = await pageGate(request, env, request);
  if (gate.status !== 200) return gate;
  const deal = url.searchParams.get("deal") ?? url.searchParams.get("deal_id");
  const linked = isUuid(deal);
  const query = new URLSearchParams(linked ? { deal } : { "tours-moved": "1" });
  if (linked && (await switchedOn(env, DEAL_TOURS))) {
    query.set("tab", "tours");
    const tour = url.searchParams.get("tour");
    if (isUuid(tour)) query.set("tour", tour);
  }
  if (url.searchParams.get("mode") === "live") query.set("mode", "live");
  return gatedResponse(gate, new Response(null, { status: 302, headers: { location: `/deals?${query}` } }));
}

const PROSPECT_DESTINATIONS = new Map([
  ["POST /api/engine/prospects/note", "/api/engine/activities"],
  ["POST /api/engine/prospects/follow-up", "/api/engine/next-steps"],
  ["GET /api/engine/prospects/search", "/api/engine/parties/search"],
]);

const methodNotAllowed = () => json({ error: "method_not_allowed" }, 405);
const notFound = () => json({ error: "not_found" }, 404);
const isRead = (request: Request) => request.method === "GET" || request.method === "HEAD";

function shareTarget(request: Request) {
  if (!["GET", "HEAD", "POST"].includes(request.method)) return methodNotAllowed();
  return new Response(null, { status: 303, headers: { location: "/deals", "cache-control": "no-store" } });
}

async function retiredPage(request: Request, env: AppEnv, url: URL) {
  if (!isRead(request)) return methodNotAllowed();
  const destination = new URL("/", url);
  const gate = await pageGate(request, env, new Request(destination, request));
  return noStore(gate.status === 200 ? copySessionCookies(gate, Response.redirect(destination, 308)) : gate);
}

function redirectTarget(url: URL, redirect: string) {
  if (url.pathname === "/business" && url.searchParams.has("q")) return "/search";
  if (url.pathname === "/business" && url.searchParams.get("charts") === "1") return "/?view=charts";
  return redirect;
}

async function redirectResponse(request: Request, env: AppEnv, url: URL, redirect: string) {
  if (!isRead(request)) return methodNotAllowed();
  const destination = new URL(redirectTarget(url, redirect), url.origin);
  for (const [key, value] of url.searchParams)
    if (!destination.searchParams.has(key)) destination.searchParams.append(key, value);
  destination.hash = url.hash;
  const targetRequest = new Request(destination, request);
  const gate = await pageGate(request, env, gateRequestFor(targetRequest, destination.pathname));
  if (gate.status !== 200) return gate;
  return gatedResponse(gate, Response.redirect(destination, 308));
}

// Replacing the installed worker releases the cached Tour day page.
const RETIRED_TOUR_WORKER = `
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  await Promise.allSettled(windows.map(client => {
    const url = new URL(client.url);
    if (url.pathname !== '/tours/day.html') return;
    url.pathname = '/tours';
    return client.navigate(url.href);
  }));
  await self.registration.unregister();
})()));
`;

function retiredTourWorker(request: Request, pathname: string) {
  if (!isRead(request)) return methodNotAllowed();
  return secure(
    new Response(request.method === "HEAD" ? null : RETIRED_TOUR_WORKER, {
      headers: {
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "no-store",
      },
    }),
    pathname,
  );
}

async function entryResponse(request: Request, env: AppEnv, url: URL) {
  const { pathname } = url;
  if (pathname === "/share-target" || pathname === "/share-intake.html") return shareTarget(request);
  if (isRetiredPage(pathname)) return retiredPage(request, env, url);
  if (/^\/api\/v1\/call-sessions(?:\/|$)/.test(pathname)) return json({ error: "phone_capture_retired" }, 410);
  if (pathname === "/app-release") return request.method === "GET" ? release(env) : methodNotAllowed();
  const redirect = REDIRECTS.get(pathname);
  if (redirect !== undefined) return redirectResponse(request, env, url, redirect);
  if (UNGATED_PAGES.has(pathname))
    return isRead(request) ? assetResponse(request, env, `/${APP_ROUTES.get(pathname)}`) : methodNotAllowed();
  const claude = claudeRoute(pathname);
  if (claude) return claudeResponse(request, env, claude);
  if (oldToursPage(pathname)) return moveOldTours(request, env, url);
  if (pathname === "/tours/day-sw.js") return retiredTourWorker(request, pathname);
  return null;
}

type PageRoute = {
  route: string;
  engineChat: boolean;
  reviewView: boolean;
  clientPortalDeal: string | null;
  asset: string | undefined;
};

function pageAsset(url: URL, route: string, engineChat: boolean, dealView: string | null) {
  if (engineChat) return "doc-chats.html";
  if (dealView === "review" || dealView === "dropped-prospect") return "monday-review.html";
  if (dealView === "national") return "index.html";
  if (url.pathname === "/" && url.searchParams.get("view") === "charts") return "charts.html";
  return APP_ROUTES.get(route);
}

function pageRoute(url: URL): PageRoute {
  const { pathname, searchParams } = url;
  const route = routeKey(actionLinkRoute(pathname));
  const engineChat =
    pathname === "/doc-chats" || routeKey(pathname) === "/doc/conversations/:conversation_id/turns/:msg_id";
  const dealView = pathname === "/deals" ? searchParams.get("view") : null;
  return {
    route,
    engineChat,
    reviewView: dealView === "review" || dealView === "dropped-prospect",
    clientPortalDeal: route === "/client-portal" ? searchParams.get("deal") : null,
    asset: pageAsset(url, route, engineChat, dealView),
  };
}

const pageRedirect = (gate: Response, location: string) =>
  gatedResponse(gate, new Response(null, { status: 302, headers: { location, "cache-control": "no-store" } }));

// Action links, review views and client website links open only after the gate passes.
async function gatedPageLink(request: Request, env: AppEnv, url: URL, gate: Response, page: PageRoute) {
  const engineActionLink = page.route === "/a/:ref";
  if (engineActionLink && retiredActionLink(url.pathname.slice(3)))
    return gatedResponse(gate, unavailableActionLink(request));
  if (engineActionLink) return gatedResponse(gate, await openEngineActionLink(request, env, url));
  if (page.reviewView && !(await prospectsOn(env))) {
    url.searchParams.delete("view");
    return pageRedirect(gate, url.pathname + url.search);
  }
  if (page.clientPortalDeal)
    return pageRedirect(gate, `/deals?${new URLSearchParams({ deal: page.clientPortalDeal, tab: "client-portal" })}`);
  return gatedPage(request, env, gate, `/${page.asset}`);
}

async function pageResponse(request: Request, env: AppEnv, url: URL) {
  const page = pageRoute(url);
  if (!page.asset) return null;
  if (!isRead(request)) return methodNotAllowed();
  const gateRequest = page.engineChat ? request : gateRequestFor(request, url.pathname);
  if (page.route !== "/a/:ref" && !page.reviewView && !page.clientPortalDeal)
    return gatedAsset(request, env, gateRequest, `/${page.asset}`);
  const gate = await pageGate(request, env, gateRequest);
  if (gate.status !== 200) return gate;
  return gatedPageLink(request, env, url, gate, page);
}

const FILE_UPLOAD = /^\/api\/engine\/files\/[a-f0-9]{64}$/;

function engineMethods(pathname: string) {
  if (pathname === "/api/engine/leads/call-list") return ["GET", "HEAD"];
  const documentRecord = /^\/api\/engine\/(deals|leads)\/[^/]+\/documents$/.exec(pathname)?.[1];
  const documentWriteMethod = FILE_UPLOAD.test(pathname) ? "PUT" : documentRecord ? "POST" : null;
  const selection = /^\/api\/engine\/(leads|vendors)\/selection$/.exec(pathname);
  const writeMethod = selection ? "POST" : documentWriteMethod;
  if (writeMethod) return [writeMethod];
  const standingJob = /^\/api\/engine\/doc\/standing-jobs\/([^/]+)$/.exec(pathname);
  const visualRevision = /^\/api\/engine\/marketing\/posts\/([^/]+)\/visual-revision\/\d+$/.exec(pathname);
  const deletable = (standingJob && isUuid(standingJob[1])) || (visualRevision && isUuid(visualRevision[1]));
  return ["GET", "HEAD", "POST", ...(deletable ? ["DELETE"] : [])];
}

async function invalidStepCommand(request: Request, pathname: string) {
  const itemProgress = /^\/api\/engine\/next-steps\/[^/]+\/items\/[^/]+\/progress$/.test(pathname);
  if (request.method !== "POST" || !(itemProgress || /^\/api\/engine\/next-steps\/[^/]+\/end$/.test(pathname)))
    return false;
  const command = await readRequestJson(request);
  return (
    !isObject(command) ||
    !isUuid(command.idempotency_key) ||
    !isVersion(command.base_version) ||
    (itemProgress && typeof command.completed !== "boolean")
  );
}

type EngineForward = {
  leadUpload: boolean;
  prospectDestination: string | false | undefined;
  shareOrigin: URL | null;
  weeklyReview: boolean;
};

async function forwardToEngine(request: Request, env: AppEnv, url: URL, forward: EngineForward) {
  const { leadUpload, prospectDestination, shareOrigin, weeklyReview } = forward;
  try {
    if (leadUpload) url.searchParams.delete("record");
    const forwarded = new Request(leadUpload ? new Request(url, request) : request, { redirect: "manual" });
    if (prospectDestination) {
      url.pathname = prospectDestination;
      return await engineFetch(new Request(url, forwarded), env);
    }
    const response = await engineFetch(forwarded, env);
    if (shareOrigin && response.ok) {
      const grant = new Response(response.body, response);
      grant.headers.set("x-doctorcre-client-website-origin", shareOrigin.origin);
      return grant;
    }
    if (!weeklyReview || request.method !== "GET" || !response.ok) return response;
    const review = new Response(response.body, response);
    review.headers.set("x-doctorcre-deal-saves", "on");
    return review;
  } catch {
    return json({ error: "engine_unavailable" }, 503);
  }
}

async function engineProxy(request: Request, env: AppEnv, url: URL) {
  const { pathname } = url;
  const tourPlanner =
    /^\/api\/engine\/deals\/[^/]+\/tours(?:\/|$)/.test(pathname) || pathname === "/api/engine/properties/search";
  if (tourPlanner && !(await switchedOn(env, DEAL_TOURS))) return notFound();
  const allowed = engineMethods(pathname);
  if (!allowed.includes(request.method)) {
    const response = methodNotAllowed();
    response.headers.set("allow", allowed.join(", "));
    return response;
  }
  if (await invalidStepCommand(request, pathname)) return json({ error: "invalid_arguments" }, 400);
  const opensWebsite = Boolean(/^\/api\/engine\/deals\/[^/]+\/client-website(\/open)?$/.exec(pathname)?.[1]);
  const shareOrigin = opensWebsite ? URL.parse(env?.CLIENT_WEBSITE_ORIGIN ?? "") : null;
  if (opensWebsite && (shareOrigin?.protocol !== "https:" || shareOrigin.href !== `${shareOrigin.origin}/`))
    return json({ error: "client_website_origin_unconfigured" }, 503);
  const weeklyReview = /^\/api\/engine\/weekly-reviews(?:\/|$)/.test(pathname);
  const prospects = /^\/api\/engine\/prospects(?:\/|$)/.test(pathname);
  const prospectDestination = prospects && PROSPECT_DESTINATIONS.get(`${request.method} ${pathname}`);
  const prospectWrite = /^\/api\/engine\/prospects(?:\/[^/]+\/(?:changes|drop))?$/.test(pathname);
  if ((prospects || weeklyReview) && !(await prospectsOn(env))) return notFound();
  if (prospects && request.method === "POST" && !prospectDestination && !prospectWrite) return notFound();
  const leadUpload = FILE_UPLOAD.test(pathname) && url.searchParams.get("record") === "lead";
  return forwardToEngine(request, env, url, { leadUpload, prospectDestination, shareOrigin, weeklyReview });
}

async function authRoute(request: Request, env: AppEnv, url: URL) {
  const { pathname } = url;
  const session = pathname === "/auth/session";
  const documentRequest = request.method === "GET" && !session && pathname !== "/auth/sessions";
  const referer = session ? URL.parse(request.headers.get("referer") ?? "") : null;
  // Older cached day pages must stop before seeing a new identity or issuing a CARR read.
  const retiredDay = referer?.origin === url.origin && referer.pathname === "/tours/day.html";
  const response = retiredDay
    ? json({ error: "tour_day_moved" }, 503)
    : await authResponse(request, env, documentRequest);
  if (session) response.headers.set("x-doctorcre-partner-sign-in", "engine");
  return response;
}

async function mcpResponse(request: Request, env: AppEnv, url: URL) {
  const call = await mcpCall(request, url);
  if (!call) return json({ error: "not_available_yet" }, 404);
  const { verb, args } = effectiveMcpVerb(call);
  if (RETIRED_MCP_TOOLS.has(verb) && !isCalendarAnswer(verb, args)) return notFound();
  return (await engineSave(request, env, call)) ?? (await engineResponse(request, env, call)) ?? closedRequest(call);
}

async function dataResponse(request: Request, env: AppEnv, url: URL) {
  const { pathname } = url;
  const staticAsset = assetPath(pathname);
  if (staticAsset) return isRead(request) ? assetResponse(request, env, staticAsset) : methodNotAllowed();
  if (pathname === HOME_TODAY)
    return request.method === "GET" ? ((await engineResponse(request, env)) ?? notFound()) : methodNotAllowed();
  if (pathname.startsWith("/api/engine/")) return engineProxy(request, env, url);
  if (pathname.startsWith("/auth/")) return authRoute(request, env, url);
  if (pathname === "/pipeline/changes") {
    url.pathname = "/api/engine/pipeline/changes";
    return engineFetch(new Request(url, request), env).catch(unavailable);
  }
  if (pathname === "/mcp") return mcpResponse(request, env, url);
  if (request.method === "GET" && BUSINESS_GET.test(pathname))
    return (await engineResponse(request, env)) ?? notFound();
  return null;
}

// Each stage answers only the paths it owns, in the order the App has always matched them.
async function handleRequest(request: Request, env: AppEnv) {
  const url = new URL(request.url);
  return (
    (await entryResponse(request, env, url)) ??
    (await pageResponse(request, env, url)) ??
    (await dataResponse(request, env, url)) ??
    notFound()
  );
}

export async function handleDoctorcreRequest(request: Request, env: AppEnv): Promise<Response> {
  const url = new URL(request.url);
  const bookmarkOrigin = PORTAL_BOOKMARK_ORIGINS.get(url.hostname);
  if (bookmarkOrigin) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      const response = json({ error: "method_not_allowed" }, 405);
      response.headers.set("allow", "GET, HEAD");
      return response;
    }
    return new Response(null, {
      status: 308,
      headers: {
        location: `${bookmarkOrigin}${url.pathname}${url.search}`,
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      },
    });
  }
  const portal = URL.parse(env?.CLIENT_PORTAL_ORIGIN ?? "");
  if (url.origin === env?.CLIENT_PORTAL_ORIGIN) {
    // The portal answers a service the env leaves unbound with its own unavailable reply.
    return handlePortalHost(request, env as AppEnv & Parameters<typeof handlePortalHost>[1]);
  }
  if (url.origin === env?.MARKETING_INQUIRY_ORIGIN) {
    const headers = new Headers(request.headers);
    const target = resolveEngineDoor(headers, env, env.MARKETING_INQUIRY);
    if (!target) {
      return new Response("This page isn't available right now.", {
        status: 503,
        headers: { "cache-control": "no-store" },
      });
    }
    return target.fetch(new Request(request, { headers }));
  }
  if (url.hostname === portal?.hostname) return json({ error: "not_found" }, 404);
  let response: Response;
  try {
    response = (await handleShareHost(request, env)) ?? (await handleRequest(request, env));
    // Rebuilding a 101 response would lose the WebSocket attached by the engine.
    if (response.status === 101) return response;
    response = clearLegacySignInCookies(request, response);
  } catch {
    response = json({ error: "internal_error" }, 500);
  }
  return stampVersion(response, env);
}

// Open tabs read this through Resource Timing, so noticing a release costs no request.
// A cached immutable chunk outlives releases, so it names none. Setting a non-version
// metric also replaces the version an older release left in a browser's cached copy.
function stampVersion(response: Response, env: AppEnv) {
  const version = env?.CF_VERSION_METADATA?.id;
  const immutable = response.headers.get("cache-control") === IMMUTABLE;
  if (!version && !immutable) return response;
  const stamped = new Response(response.body, response);
  if (immutable) stamped.headers.set("server-timing", "asset");
  else stamped.headers.append("server-timing", `version;desc="${version}"`);
  return stamped;
}

export default { fetch: handleDoctorcreRequest };
