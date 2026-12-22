import { marketingInquiryNotice, portalNoticeBody } from "../../../../shared/client-portal-notices.ts";
import { reportAppFailure } from "../failure-report.ts";

declare const self: ServiceWorkerGlobalScope;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object";
const SHELL_CACHE = "dealroom-shell-v8";
const SHELL = [
  "/offline.html",
  "/public-shell/session-ended.html",
  "/public-shell/shell.css",
  "/manifest.webmanifest",
  "/icons/dealroom-192.png",
  "/icons/dealroom-512.png",
];
const VERSIONED_ASSET = /^\/(?:js|css)\/.+\.(?:m?js|css)$/;
const VERSION_QUERY = /^\?v=[0-9a-f]{16}$/;
const HASHED_CHUNK = /^\/js\/ui-shared-[A-Z0-9]{8}\.generated\.js$/;
const staticAsset = (path: string) => SHELL.includes(path) || VERSIONED_ASSET.test(path);
const immutableAsset = (url: URL) =>
  (VERSIONED_ASSET.test(url.pathname) && VERSION_QUERY.test(url.search)) ||
  (HASHED_CHUNK.test(url.pathname) && !url.search);
const cacheable = (response: Response) =>
  response.ok && !/\b(?:no-store|private)\b/i.test(response.headers.get("cache-control") || "");
const immutableResponse = (response: Response) =>
  cacheable(response) && /\bimmutable\b/i.test(response.headers.get("cache-control") || "");
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL)));
  self.skipWaiting();
});
self.addEventListener("activate", (event) =>
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name.startsWith("dealroom-shell-") && name !== SHELL_CACHE)
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => self.clients.claim()),
  ),
);
self.addEventListener("message", (event) => {
  if (event.data?.type !== "doctorcre-session-revoked") return;
  event.waitUntil(
    Promise.all([
      caches.keys().then((names) => Promise.all(names.map((name) => caches.delete(name)))),
      self.registration?.pushManager?.getSubscription().then((subscription) => subscription?.unsubscribe()),
    ]),
  );
});
async function networkOnly(request: Request) {
  try {
    return await fetch(request, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(60_000)]) });
  } catch {
    const path = new URL(request.url).pathname;
    if (request.mode === "navigate" && !/^\/(?:auth|api)\//.test(path) && path !== "/mcp")
      return (await caches.match("/offline.html")) || new Response("Offline", { status: 503 });
    return new Response(JSON.stringify({ error: "offline", state: "reconnecting", live: false }), {
      status: 503,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }
}
async function immutableShell(request: Request) {
  const cached = await caches.match(request, { cacheName: SHELL_CACHE });
  if (cached && immutableResponse(cached)) return cached;
  try {
    const response = await fetch(request, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]) });
    if (immutableResponse(response)) {
      const cache = await caches.open(SHELL_CACHE);
      // Each release names assets by a new ?v= token; keep only the current copy.
      await cache.delete(request, { ignoreSearch: true });
      await cache.put(request, response.clone());
    }
    return response;
  } catch {
    return (await caches.match(request, { cacheName: SHELL_CACHE })) || new Response("Offline", { status: 503 });
  }
}
async function shell(request: Request) {
  try {
    const response = await fetch(request, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]) });
    if (cacheable(response)) {
      const cache = await caches.open(SHELL_CACHE);
      await cache.delete(request, { ignoreSearch: true });
      await cache.put(request, response.clone());
    }
    return response;
  } catch {
    return (await caches.match(request)) || new Response("Offline", { status: 503 });
  }
}
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  // Auth, APIs, MCP and unknown paths never consult CacheStorage. Only the
  // explicit static shell may be cached, regardless of HTTP success.
  if (event.request.method !== "GET" || !staticAsset(url.pathname)) event.respondWith(networkOnly(event.request));
  else if (immutableAsset(url)) event.respondWith(immutableShell(event.request));
  else event.respondWith(shell(event.request));
});

self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      let destination = "/";
      let body = "Open DoctorCRE to review.";
      try {
        const value: unknown = event.data?.json();
        if (object(value) && value.schema_version === "web-push.v1") {
          if (value.notice === "marketing_inquiry") ({ body, destination } = marketingInquiryNotice);
          else {
            if (typeof value.target_ref === "string" && /^al1_[A-Za-z0-9_-]{1,120}$/.test(value.target_ref))
              destination = `/a/${value.target_ref}`;
            const notice = value.portal_notice;
            if (notice === "message" || notice === "upload") body = portalNoticeBody[notice];
          }
        }
      } catch (error) {
        if (!(error instanceof SyntaxError)) reportAppFailure("Could not read push notification data.", error);
      }
      await self.registration.showNotification("DoctorCRE", {
        body,
        data: { destination },
      });
    })(),
  );
});
// A pushed card, Leads for a new inquiry, or the Ask Doc chat whose answer finished while its page was hidden.
const noticeDestination = /^\/(?:a\/al1_[A-Za-z0-9_-]{1,120}|leads|doc-chats\?chat=[0-9a-f-]{36})$/;
// The chat's page keeps other query settings, so its open window counts when it shows the same chat.
function sameChat(open: string, target: string) {
  const [a, b] = [new URL(open), new URL(target)];
  return (
    b.pathname === "/doc-chats" &&
    a.origin === b.origin &&
    a.pathname === b.pathname &&
    a.searchParams.get("chat") === b.searchParams.get("chat")
  );
}
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const data: unknown = event.notification.data;
      const path =
        object(data) && typeof data.destination === "string" && noticeDestination.test(data.destination)
          ? data.destination
          : "/";
      const url = new URL(path, self.location.origin).href;
      const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const exact = clients.find((client) => client.url === url || sameChat(client.url, url));
      if (exact) await exact.focus();
      else await self.clients.openWindow(url);
    })(),
  );
});
