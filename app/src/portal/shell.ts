import { documentsSection } from "./documents.ts";
import {
  esc as escapeHtml,
  fields,
  homeSection,
  portalNavigation,
  portalPath,
  sectionLabels,
  text,
  viewerSchema,
} from "./home.ts";
import { messageForm, messageSendFailed, messagesSection } from "./messages.ts";
import { propertiesSection } from "./properties.ts";
import { toursSection } from "./tours.ts";
import { websiteSection } from "./website.ts";

type PortalBinding = { fetch: (request: Request) => Promise<Response> };
type PortalAppEnv = {
  CLIENT_PORTAL: PortalBinding;
  ASSETS: PortalBinding;
  ENGINE?: PortalBinding | undefined;
  APP_DOOR_KEY?: string | undefined;
};

const DOOR_HEADER = "x-doctorcre-door";
const BUNDLE_HEADER = "x-doctorcre-website-bundle";

function resolvePortalBinding(out: Headers, env: PortalAppEnv): PortalBinding {
  const doorKey = env.APP_DOOR_KEY?.trim();
  if (doorKey && env.ENGINE) {
    out.set(DOOR_HEADER, doorKey);
    return env.ENGINE;
  }
  out.delete(DOOR_HEADER);
  return env.CLIENT_PORTAL;
}

function portalSignal(request: Request, timeoutMs = 15_000) {
  return AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)]);
}

const cookies = new Set([
  "__Host-doctorcre_portal",
  "__Host-doctorcre_preview",
  "__Host-doctorcre_portal_form",
  "__Host-doctorcre_portal_handoff",
]);
const headers = [
  "accept",
  "content-type",
  "content-length",
  "origin",
  "sec-fetch-site",
  "cf-connecting-ip",
  "range",
  "x-portal-csrf",
  "x-csrf-token",
  "x-vital-csrf",
];
const assets = new Set([
  "/css/tokens.css",
  "/css/fonts/InterVariable.woff2",
  "/public-shell/icons/dealroom.svg",
  "/portal/clinic.svg",
  "/css/portal.css",
  "/css/presentation-website.css",
  "/css/scroll-motion.css",
  "/js/theme-boot.js",
  "/js/ui-client-portal-sign-in.generated.js",
  "/js/ui-client-portal-deal.generated.js",
]);
const resource = "[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}";
const dealPath = `/deals/${resource}`;
const dealRead = new RegExp(`^${dealPath}(?:/(documents|properties|tours|website|messages))?$`);
const dealWrite = new RegExp(
  `^${dealPath}/(?:messages|requests/${resource}/upload|properties/${resource}/reaction|tours/${resource}/response|website/auth/logout)$`,
);
const websiteFile = new RegExp(`^${dealPath}/website/`);
const websiteSelection = new RegExp(`^${dealPath}/website/api/selection$`);
const websitePhoto = new RegExp(`^${dealPath}/website/photos/${resource}$`);
const presentationMedia = new RegExp(`^${dealPath}/media/${resource}$`);
const tourPacket = new RegExp(`^${dealPath}/tours/${resource}/packet$`);
const exactRelease = new RegExp(`^${resource}$`);
const exactSha256 = /^[0-9a-f]{64}$/;
const linkedRead = new RegExp(`^/(files|w|m)/${resource}$`);
const linkLanding = /^\/l\/[^/]+$/;
const fileTransfer = /\/upload$|^\/(?:preview\/)?files\/|\/website\/|\/media\/|\/packet$/;
const sections = {
  home: homeSection,
  documents: documentsSection,
  properties: propertiesSection,
  tours: toursSection,
  website: websiteSection,
  messages: messagesSection,
};

function isSection(value: string): value is keyof typeof sections {
  return Object.hasOwn(sections, value);
}

function allowRoute({ pathname: path, searchParams }: URL, method: string) {
  const resource = path === "/preview" ? "/" : path.replace(/^\/preview\//, "/");
  if (method === "POST") {
    if (["/sign-in", "/confirm", "/sign-out", "/preview/exchange", "/preview/exit"].includes(path)) return true;
    return dealWrite.test(resource);
  }
  if (method === "PUT") return websiteSelection.test(resource);
  if (method !== "GET" && method !== "HEAD") return false;
  if (websitePhoto.test(resource)) return exactRelease.test(searchParams.get("release") ?? "");
  return (
    ["/sign-in", "/confirm"].includes(path) ||
    linkLanding.test(path) ||
    resource === "/" ||
    dealRead.test(resource) ||
    websiteFile.test(resource) ||
    (presentationMedia.test(resource) && exactRelease.test(searchParams.get("release") ?? "")) ||
    (tourPacket.test(resource) && exactSha256.test(searchParams.get("pdf") ?? "")) ||
    linkedRead.test(resource)
  );
}

/** The Engine marks a client's own uploaded site, which brings its own page, styles and map sources. */
const isBundle = (response: Response) => response.headers.get(BUNDLE_HEADER) === "1";

function secure(response: Response, path: string, head: boolean) {
  const result = new Response(head ? null : response.body, response);
  result.headers.set("Cache-Control", linkLanding.test(path) ? "no-store" : "private, no-store");
  result.headers.set("Referrer-Policy", linkLanding.test(path) ? "no-referrer" : "strict-origin");
  result.headers.set("X-Content-Type-Options", "nosniff");
  result.headers.set("X-Frame-Options", "DENY");
  result.headers.set("Strict-Transport-Security", "max-age=31536000");
  result.headers.delete(BUNDLE_HEADER);
  if (isBundle(response)) {
    result.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
    result.headers.set("Content-Security-Policy", "frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    return result;
  }
  const turnstile = path === "/sign-in" ? " https://challenges.cloudflare.com" : "";
  result.headers.set(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "base-uri 'none'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "form-action 'self'",
      `script-src 'self'${turnstile}`,
      `frame-src ${turnstile.trim() || "'none'"}`,
      `connect-src 'self'${turnstile}`,
    ].join("; "),
  );
  return result;
}

async function template(
  request: Request,
  env: PortalAppEnv,
  response: Response,
  path: string,
  values: Record<string, string>,
) {
  const asset = await env.ASSETS.fetch(new Request(new URL(path, request.url), { signal: portalSignal(request) }));
  if (!asset.ok) return Response.json({ error: "portal_unavailable" }, { status: 503 });
  const html = (await asset.text()).replace(/<!--portal:([a-z]+)-->/g, (_, key: string) => values[key] ?? "");
  const pageHeaders = new Headers(response.headers);
  pageHeaders.set("Content-Type", "text/html; charset=utf-8");
  pageHeaders.delete("Content-Length");
  return new Response(html, { status: response.status, headers: pageHeaders });
}

async function renderPortal(request: Request, env: PortalAppEnv, response: Response, path: string) {
  if (response.status >= 300 && response.status < 400) return response;
  if (path === "/preview/exchange" && !response.ok)
    return template(request, env, response, "/portal/confirm", {
      title: response.status === 410 ? "This preview link expired" : "Couldn’t open this preview",
      controls: "<p>Open a new preview from the deal in DoctorCRE.</p>",
    });
  if (path === "/sign-in" && request.method === "GET" && response.ok) {
    const data = fields(await response.json());
    return template(request, env, response, "/portal/sign-in", {
      nonce: escapeHtml(data.nonce),
      sitekey: escapeHtml(data.siteKey),
      action: escapeHtml(data.action),
      next: escapeHtml(data.next),
    });
  }
  if (path === "/confirm" || (linkLanding.test(path) && response.status === 410)) {
    if (response.ok && request.method === "GET") {
      const { nonce } = fields(await response.json());
      return template(request, env, response, "/portal/confirm", {
        title: "Continue to your portal",
        controls: `<form action="/confirm" method="post">
					<input type="hidden" name="nonce" value="${escapeHtml(nonce)}">
					<button class="portal-primary" type="submit">Continue to your portal</button>
				</form>`,
      });
    }
    if (response.status === 410)
      return template(request, env, response, "/portal/confirm", {
        title: "This sign-in link expired",
        controls: '<a class="portal-primary" href="/sign-in">Request a new link</a>',
      });
  }
  const resource = path === "/preview" ? "/" : path.replace(/^\/preview\//, "/");
  if (request.method !== "GET" || (resource !== "/" && !dealRead.test(resource))) return response;
  if (!response.headers.get("content-type")?.startsWith("application/json")) return response;
  const data: unknown = await response.json();
  const section = dealRead.exec(resource)?.[1] ?? "home";
  const csrf = response.headers.get("x-portal-csrf");
  const preview = path === "/preview" || path.startsWith("/preview/");
  const signOut = csrf
    ? `<form action="${preview ? "/preview/exit" : "/sign-out"}" method="post">
		<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
		<button type="submit">${preview ? "Exit preview" : "Sign out"}</button>
	</form>`
    : "";
  const home = preview ? "/preview" : "/";
  const page = fields(data);
  const viewer = response.ok ? viewerSchema.safeParse(page.viewer).data : undefined;
  if (!viewer || viewer.preview !== preview || !isSection(section)) {
    const error = response.ok ? new Response(null, { status: 503, headers: response.headers }) : response;
    const message = response.ok ? "" : text(page.message);
    const ended = preview && message === "This preview ended";
    return template(request, env, error, "/portal/deal", {
      title: "Page unavailable",
      signout: signOut,
      home,
      content: `<h1>${escapeHtml(message) || "This page isn’t available"}</h1>
      ${ended ? "<p>Open a new preview from the deal in DoctorCRE.</p>" : `<a class="portal-primary" href="${home}">Portal home</a>`}`,
    });
  }
  const id = resource.split("/")[2] ?? text(fields(page.deal).id);
  const current = viewer.deals.find((deal) => deal.id === id);
  const context =
    current && section !== "home" && section !== "website"
      ? `<a class="portal-back" href="${escapeHtml(portalPath(viewer, `/deals/${current.id}`))}">${escapeHtml(current.name)}</a>`
      : "";
  return template(request, env, response, "/portal/deal", {
    title: sectionLabels[section],
    signout: signOut,
    home,
    identity: viewer.name ? `<span class="portal-name">${escapeHtml(viewer.name)}</span>` : "",
    context,
    navigation: portalNavigation(viewer, id, section),
    content:
      sections[section](data, viewer) ||
      `<h1>This page isn’t available</h1><a class="portal-primary" href="${home}">Portal home</a>`,
  });
}

type MessageDraft = { csrf: string; idempotency_key: string; body: string };

async function readMessageDraft(request: Request): Promise<MessageDraft | undefined> {
  if (request.headers.get("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded") return;
  try {
    const form: unknown = await request.formData();
    if (!(form instanceof FormData)) return;
    const names = [...form.keys()];
    if (new Set(names).size !== names.length) return;
    const body = form.get("body");
    const csrf = request.headers.get("x-portal-csrf") ?? form.get("csrf");
    const idempotency_key = form.get("idempotency_key");
    if (
      typeof body !== "string" ||
      !body.trim() ||
      typeof csrf !== "string" ||
      !csrf ||
      typeof idempotency_key !== "string" ||
      !exactRelease.test(idempotency_key)
    )
      return;
    return { csrf, idempotency_key, body };
  } catch (error) {
    if (error instanceof TypeError) return;
    throw error;
  }
}

function messageFailurePage(path: string, status: number, draft?: MessageDraft) {
  const controls = draft
    ? messageForm(path, draft, { body: draft.body, status: messageSendFailed })
    : `<p>This message could not be read.</p><a href="${escapeHtml(path)}">Return to Messages</a>`;
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Try sending your message again</title><link rel="stylesheet" href="/css/tokens.css"><link rel="stylesheet" href="/css/portal.css"><main class="portal-content"><h1>Try sending your message again</h1>${controls}</main></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}

export async function handlePortalHost(request: Request, env: PortalAppEnv) {
  const url = new URL(request.url);
  const path = url.pathname;
  const head = request.method === "HEAD";
  const browser = request.headers.get("accept")?.includes("text/html");
  let message: MessageDraft | undefined;
  try {
    if ((request.method === "GET" || head) && assets.has(path)) {
      url.search = "";
      return secure(
        await env.ASSETS.fetch(new Request(url, { method: request.method, signal: portalSignal(request) })),
        path,
        head,
      );
    }
    if (!allowRoute(url, request.method))
      return secure(Response.json({ error: "not_found" }, { status: 404 }), path, head);
    if (browser && request.method === "POST" && dealRead.exec(path)?.[1] === "messages") {
      message = await readMessageDraft(request.clone());
      if (!message) return secure(messageFailurePage(path, 400), path, head);
    }
    const out = new Headers();
    for (const key of headers) {
      const value = request.headers.get(key);
      if (value !== null) out.set(key, value);
    }
    const portalCookies = request.headers
      .get("cookie")
      ?.split(";")
      .map((part) => part.trim())
      .filter((part) => cookies.has(part.slice(0, part.indexOf("="))));
    if (portalCookies?.length) out.set("Cookie", portalCookies.join("; "));
    const binding = resolvePortalBinding(out, env);
    const forwarded = new Request(request, {
      headers: out,
      redirect: "manual",
      signal: portalSignal(request, fileTransfer.test(path) ? 180_000 : 15_000),
    });
    const response = await binding.fetch(forwarded);
    if (message && response.status >= 500)
      return secure(messageFailurePage(path, response.status, message), path, head);
    return secure(
      browser && !isBundle(response) ? await renderPortal(request, env, response, path) : response,
      path,
      head,
    );
  } catch {
    if (message) return secure(messageFailurePage(path, 503, message), path, head);
    return secure(Response.json({ error: "portal_unavailable" }, { status: 503 }), path, head);
  }
}
