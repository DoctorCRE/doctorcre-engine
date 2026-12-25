import { invoiceReturnPath, resolveDealroomBoot, sessionReturnPath } from "./boot-mode.ts";
import {
  clearPrivateStorage,
  offlineTourSession,
  SESSION_EPOCH_KEY,
  sessionEpoch,
  TOUR_SIGN_IN_EPOCH_KEY,
  warnPrivateStorage,
} from "./offline-tour-session.ts";
import { createRequestBudget, type RequestBudgetCallOptions } from "./request-budget.ts";

// Twice the 60 s poll, so a steady tab checks once per window. Denials still
// end the view at once, and every /mcp POST carries the verified CSRF token,
// which the server refuses once the cookie changes.
export const SESSION_TRUST_MS = 2 * 60_000;
const PARTNER_SIGN_IN_HEADER = "x-doctorcre-partner-sign-in";
const PRIVATE_DRAFT_PREFIX = "doctorcre:draft:";

export type SessionFetch = (path: string, init?: RequestInit, options?: SessionFetchOptions) => Promise<Response>;

export type SessionFetchOptions = {
  boundRead?: boolean | undefined;
  waitForBudget?: boolean | undefined;
  recheckForbidden?: boolean | undefined;
};

export type VerifySessionOptions = {
  fresh?: boolean | undefined;
  waitForBudget?: boolean | undefined;
  signal?: AbortSignal | undefined;
};

/** Why a control that saves is off in a read-only session. */
export const READ_ONLY_REASON = "Changes are not saved in read-only view.";

export type TextDraft = {
  read(): string;
  write(text: string, options?: { evictOnFailure?: boolean | undefined }): void;
};

export type PartnerSession = {
  actor: { slug: string; [key: string]: unknown };
  csrf_token: string;
  read_only?: boolean | undefined;
  [key: string]: unknown;
};

type TrustedSession = {
  session: PartnerSession;
  at: number;
  signIn: string | null;
  epoch: string | null;
};

type StorageWindow = {
  sessionStorage: Storage;
  localStorage: Storage;
};

type SessionBoundaryFetch = (
  path: string,
  init?: RequestInit,
  budgetOptions?: RequestBudgetCallOptions,
) => Promise<Response>;

type PreloadTake = (
  path: string,
  signal: AbortSignal,
) => Promise<Response | null | undefined> | Response | null | undefined;

export type SessionBoundaryOptions = {
  fetchImpl: SessionBoundaryFetch;
  invalidate: (reason: string, engineSessionSeen: boolean) => void;
  epoch?: (() => string | null) | undefined;
  acceptSession?: ((session: PartnerSession, engineSession: boolean) => Promise<boolean> | boolean) | undefined;
  anonymousDiagnostics?: boolean | undefined;
  pageSession?: Response | null | undefined;
  now?: (() => number) | undefined;
};

export type SessionBoundary = {
  revoke(reason?: string): void;
  verify(options?: VerifySessionOptions): Promise<PartnerSession>;
  readonly revoked: boolean;
  readonly engineSignIn: boolean;
  readonly readOnly: boolean;
  readonly cachedCsrfToken: string | null;
  preload(take: PreloadTake | null): void;
  fetch: SessionFetch;
};

export type PrivateSessionHandle = SessionBoundary & {
  textDraft(...scope: unknown[]): TextDraft;
  deviceTextDraft(kind: string, ...scope: unknown[]): TextDraft;
  clearDeviceTextDrafts(kind: string, ...scope: unknown[]): void;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const errorName = (error: unknown): string | undefined =>
  isRecord(error) && typeof error.name === "string" ? error.name : undefined;

export function privateTextDraft(
  win: Pick<StorageWindow, "sessionStorage">,
  actor: string | null | undefined,
  ...scope: unknown[]
): TextDraft {
  const key = actor ? PRIVATE_DRAFT_PREFIX + JSON.stringify([actor, ...scope]) : null;
  return storedText(win, "sessionStorage", () => key);
}

function storedText<Name extends "sessionStorage" | "localStorage">(
  win: Pick<StorageWindow, Name>,
  storage: Name,
  activeKey: () => string | null,
): TextDraft {
  return {
    read() {
      const key = activeKey();
      try {
        return key ? (win[storage].getItem(key) ?? "") : "";
      } catch (error) {
        warnPrivateStorage(error, "Could not read a private text draft.");
        return "";
      }
    },
    write(text, { evictOnFailure = false } = {}) {
      const key = activeKey();
      if (!key) return;
      try {
        if (text) win[storage].setItem(key, text);
        else win[storage].removeItem(key);
      } catch (error) {
        warnPrivateStorage(error, "Could not write a private text draft.");
        if (!evictOnFailure) return;
        try {
          win[storage].removeItem(key);
        } catch (evictError) {
          warnPrivateStorage(evictError, "Could not evict a private text draft.");
        }
      }
    },
  };
}

export function clearPrivateTextDrafts(
  win: Pick<StorageWindow, "sessionStorage">,
  actor: string | null | undefined,
): void {
  if (!actor) return;
  clearTextDrafts(win, "sessionStorage", PRIVATE_DRAFT_PREFIX + JSON.stringify([actor]));
}

function clearTextDrafts<Name extends "sessionStorage" | "localStorage">(
  win: Pick<StorageWindow, Name>,
  storageName: Name,
  scopeKey: string,
): void {
  const prefix = `${scopeKey.slice(0, -1)},`;
  try {
    const storage = win[storageName];
    for (const key of Object.keys(storage)) {
      if (key === scopeKey || key.startsWith(prefix)) storage.removeItem(key);
    }
  } catch (error) {
    warnPrivateStorage(error, "Could not clear private text drafts.");
  }
}

function verifiedShape(session: unknown): session is PartnerSession {
  return (
    isRecord(session) &&
    isRecord(session.actor) &&
    typeof session.actor.slug === "string" &&
    session.actor.slug.length > 0 &&
    typeof session.csrf_token === "string" &&
    session.csrf_token.length > 0
  );
}

// The Worker embeds the session it verified while serving this page; it is read once and leaves the DOM.
export function takePageSession(doc: Document): Response | null {
  const element = doc.getElementById("doctorcre-session");
  if (!element) return null;
  element.remove();
  let session: unknown;
  try {
    session = JSON.parse(element.textContent ?? "");
  } catch {
    return null;
  }
  if (!verifiedShape(session)) return null;
  const signIn = doc.documentElement.dataset.partnerSignIn;
  return Response.json(session, signIn ? { headers: { [PARTNER_SIGN_IN_HEADER]: signIn } } : undefined);
}

const REFUSAL_CODES = new Set([
  "unauthorized",
  "not_authenticated",
  "forbidden",
  "permission_denied",
  "authentication_required",
  "authorization_refused",
  "session_expired",
]);

function refusedEnvelope(bytes: ArrayBuffer, response: Response): boolean {
  if (!bytes.byteLength) return false;
  try {
    const envelope: unknown = JSON.parse(new TextDecoder().decode(bytes));
    let payload: unknown = envelope;
    if (isRecord(envelope) && isRecord(envelope.result) && envelope.result.isError) {
      const content = Array.isArray(envelope.result.content) ? envelope.result.content : [];
      const textItem = content.find((item) => isRecord(item) && item.type === "text");
      const text = isRecord(textItem) && typeof textItem.text === "string" ? textItem.text : "{}";
      payload = JSON.parse(text);
    }
    const code = isRecord(payload) && typeof payload.error === "string" ? payload.error.toLowerCase() : "";
    return REFUSAL_CODES.has(code);
  } catch (error) {
    if (!(error instanceof SyntaxError) || response.headers.get("content-type")?.includes("application/json")) {
      console.warn("Could not check the response for a session refusal.");
    }
    return false;
  }
}

function cancelSessionStream(source: Pick<ReadableStream, "cancel">, reason: unknown): Promise<void> {
  return source.cancel(reason).catch((error: unknown) => {
    if (error !== reason && errorName(error) !== "AbortError")
      console.warn("Could not cancel the private response stream.");
  });
}

function guardSessionStream(
  response: Response,
  signal: AbortSignal,
  check: () => void,
  cleanup: () => void,
): ReadableStream<Uint8Array> {
  const body = response.body;
  if (!body) throw new TypeError("Missing private response stream.");
  try {
    check();
    signal.throwIfAborted();
  } catch (error) {
    void cancelSessionStream(body, error);
    throw error;
  }
  // Cloning switches Blink's BodyStreamBuffer onto its tee loader so streamed responses finish cleanly instead of reporting net::ERR_ABORTED at EOF.
  // Read response.body after clone(), because clone() tees and replaces the response's body stream.
  const mirror = response.clone().body;
  const reader = (response.body ?? body).getReader();
  const mirrorReader = mirror?.getReader();
  let mirrorDone = !mirrorReader;
  let finished = false;
  let output: ReadableStreamDefaultController<Uint8Array>;
  const release = () => {
    reader.releaseLock();
    mirrorReader?.releaseLock();
  };
  const finish = () => {
    finished = true;
    signal.removeEventListener("abort", abort);
    cleanup();
  };
  const cancel = (reason: unknown) => {
    finish();
    const pending = Promise.all([
      cancelSessionStream(reader, reason),
      ...(mirrorReader ? [cancelSessionStream(mirrorReader, reason)] : []),
    ]).then(() => undefined);
    release();
    return pending;
  };
  const fail = (error: unknown) => {
    if (finished) return;
    void cancel(error);
    output.error(error);
  };
  const abort = () => fail(signal.reason);
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        output = controller;
        signal.addEventListener("abort", abort, { once: true });
        void reader.closed.catch(fail);
        void mirrorReader?.closed.catch(fail);
      },
      async pull(controller) {
        try {
          const [chunk, mirrorChunk] = await Promise.all([
            reader.read(),
            mirrorDone || !mirrorReader
              ? Promise.resolve({ done: true as const, value: undefined })
              : mirrorReader.read(),
          ]);
          if (mirrorChunk.done) mirrorDone = true;
          if (finished) return;
          check();
          if (chunk.done) {
            // eslint-disable-next-line no-restricted-syntax -- Drain the cloned branch until EOF or abort cancels the reader.
            while (!mirrorDone && mirrorReader && !finished) {
              const rest = await mirrorReader.read();
              if (rest.done) mirrorDone = true;
            }
            if (finished) return;
            finish();
            release();
            controller.close();
          } else {
            controller.enqueue(chunk.value);
          }
        } catch (error) {
          fail(error);
        }
      },
      cancel,
    },
    { highWaterMark: 0 },
  );
}

export function createSessionBoundary({
  fetchImpl,
  invalidate,
  epoch = () => "",
  acceptSession = async () => true,
  anonymousDiagnostics = false,
  pageSession = null,
  now = () => performance.now(),
}: SessionBoundaryOptions): SessionBoundary {
  let binding: string | null = null;
  let generation = 0;
  let revoked = false;
  let checking: Promise<TrustedSession> | null = null;
  let trusted: TrustedSession | null = null;
  let embedded: Response | null = pageSession;
  let preloaded: PreloadTake | null = null;
  let engineSessionSeen = false;
  const active = new Set<AbortController>();
  const failure = () =>
    Object.assign(new Error("Sign in to continue"), { status: 401, code: "authentication_required" });

  function revoke(reason = "denied"): void {
    if (revoked) return;
    revoked = true;
    generation++;
    for (const controller of active) controller.abort();
    active.clear();
    binding = null;
    preloaded = null;
    invalidate(reason, engineSessionSeen);
  }

  function current(ticket: number, startedEpoch: string | null): void {
    // Unreadable storage hides the epoch; the server still refuses a changed cookie.
    const latest = epoch();
    if (latest !== null && latest !== startedEpoch) revoke("session-changed");
    if (revoked || ticket !== generation) throw failure();
  }

  // now() counts from navigation, so a page session stays usable for one trust window after load.
  function takeEmbedded(): Response | null {
    const response = embedded;
    embedded = null;
    return response && now() < SESSION_TRUST_MS ? response : null;
  }

  async function verify({
    fresh = false,
    waitForBudget = false,
    signal,
  }: VerifySessionOptions = {}): Promise<TrustedSession> {
    if (revoked) throw failure();
    if (!fresh && trusted && now() - trusted.at < SESSION_TRUST_MS) return trusted;
    if (!fresh && checking) return checking;
    const ticket = generation;
    const startedEpoch = epoch();
    const startedAt = now();
    const pending = (async (): Promise<TrustedSession> => {
      const response =
        takeEmbedded() ??
        (await fetchImpl(
          "/auth/session",
          {
            credentials: "same-origin",
            cache: "no-store",
            redirect: "error",
            headers: { accept: "application/json" },
            signal: signal ?? AbortSignal.timeout(10_000),
          },
          { waitForBudget },
        ));
      const signIn = response.headers.get(PARTNER_SIGN_IN_HEADER);
      engineSessionSeen ||= signIn === "engine";
      if ([401, 403].includes(response.status)) {
        if (!(anonymousDiagnostics && !binding)) revoke();
        throw failure();
      }
      if (response.status !== 200) throw new Error("Session verification unavailable");
      const session: unknown = await response.json();
      current(ticket, startedEpoch);
      if (!verifiedShape(session)) throw new Error("Session verification unavailable");
      const next = JSON.stringify([session.actor.slug, session.csrf_token]);
      if (binding && next !== binding) {
        revoke("session-changed");
        throw failure();
      }
      if (!(await acceptSession(session, engineSessionSeen))) {
        revoke("session-changed");
        throw failure();
      }
      current(ticket, startedEpoch);
      binding = next;
      trusted = { session, at: startedAt, signIn, epoch: startedEpoch };
      return trusted;
    })().finally(() => {
      if (checking === pending) checking = null;
    });
    checking = pending;
    return pending;
  }

  function prepareHeaders(init: RequestInit, session: PartnerSession): Headers {
    const headers = new Headers(init.headers);
    if (!["GET", "HEAD"].includes((init.method || "GET").toUpperCase())) {
      if (headers.has("x-carr-csrf") && headers.get("x-carr-csrf") !== session.csrf_token) {
        revoke("session-changed");
        throw failure();
      }
      headers.set("x-carr-csrf", session.csrf_token);
    }
    return headers;
  }

  async function recheckForbiddenWrite(
    response: Response,
    ticket: number,
    startedEpoch: string | null,
    waitForBudget: boolean,
  ): Promise<Response> {
    // A refused write can leave the current session valid; preserve its error body once verified.
    const bytes = await response.arrayBuffer();
    try {
      await verify({ fresh: true, waitForBudget });
    } catch {
      revoke();
      throw failure();
    }
    current(ticket, startedEpoch);
    return new Response(bytes.byteLength ? bytes : null, {
      status: 403,
      statusText: response.statusText,
      headers: response.headers,
    });
  }

  async function finalizeResponse(
    response: Response,
    ticket: number,
    startedEpoch: string | null,
    waitForBudget: boolean,
    recheckForbidden: boolean,
    stream: (response: Response) => ReadableStream<Uint8Array>,
  ): Promise<Response> {
    if (response.status === 403 && recheckForbidden) {
      return recheckForbiddenWrite(response, ticket, startedEpoch, waitForBudget);
    }
    // Even an older read's denial revokes the entire view.
    if ([401, 403].includes(response.status)) {
      revoke();
      throw failure();
    }
    if (
      response.status === 200 &&
      response.headers.get("content-type")?.includes("application/x-ndjson") &&
      response.body
    ) {
      return new Response(stream(response), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    }
    const bytes = await response.arrayBuffer();
    if (refusedEnvelope(bytes, response)) {
      revoke();
      throw failure();
    }
    current(ticket, startedEpoch);
    return new Response([204, 205, 304].includes(response.status) ? null : bytes, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }

  return {
    revoke,
    async verify(options?: VerifySessionOptions) {
      return (await verify(options)).session;
    },
    get revoked() {
      return revoked;
    },
    get engineSignIn() {
      return !revoked && trusted?.signIn === "engine";
    },
    get readOnly() {
      return !revoked && trusted?.session.read_only === true;
    },
    get cachedCsrfToken() {
      return !revoked && trusted && !trusted.session.read_only ? trusted.session.csrf_token : null;
    },
    // A page can share one initial boot read across its first GETs; each key answers once.
    preload(take) {
      preloaded = take;
    },
    async fetch(path, init = {}, { boundRead = false, waitForBudget = false, recheckForbidden = false } = {}) {
      // Writes read the session to scope themselves; that read is a fresh, bound check.
      if (path === "/auth/session") {
        const { session, signIn } = await verify({ fresh: true, waitForBudget, signal: init.signal ?? undefined });
        return Response.json(session, signIn ? { headers: { [PARTNER_SIGN_IN_HEADER]: signIn } } : undefined);
      }
      // Bound reads are for URLs whose records belong to the already verified partner.
      if (boundRead && (!trusted || (init.method ?? "GET") !== "GET")) throw failure();
      const ticket = generation;
      const startedEpoch = boundRead && trusted ? trusted.epoch : epoch();
      current(ticket, startedEpoch);
      const { session } = boundRead && trusted ? trusted : await verify({ waitForBudget });
      current(ticket, startedEpoch);
      const controller = new AbortController();
      active.add(controller);
      const signal = init.signal ?? AbortSignal.timeout(30_000);
      const cancel = () => controller.abort(signal.reason);
      const cleanup = () => {
        active.delete(controller);
        signal.removeEventListener("abort", cancel);
      };
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
      let streaming = false;
      try {
        const headers = prepareHeaders(init, session);
        const method = (init.method || "GET").toUpperCase();
        const read = method === "GET" ? await preloaded?.(path, controller.signal) : null;
        current(ticket, startedEpoch);
        const response =
          read ??
          (await fetchImpl(
            path,
            { ...init, headers, cache: "no-store", redirect: "error", signal: controller.signal },
            { waitForBudget },
          ));
        const recheckWrite = recheckForbidden || (session.read_only === true && !["GET", "HEAD"].includes(method));
        return await finalizeResponse(response, ticket, startedEpoch, waitForBudget, recheckWrite, (streamed) => {
          const stream = guardSessionStream(streamed, controller.signal, () => current(ticket, startedEpoch), cleanup);
          streaming = true;
          return stream;
        });
      } finally {
        if (!streaming) cleanup();
      }
    },
  };
}

let browserBoundary: PrivateSessionHandle | undefined;
let browserRequests: ReturnType<typeof createRequestBudget> | undefined;
let browserPause: HTMLElement | undefined;

function showBudgetPause(doc: Document, notice: string | null): void {
  if (!notice) {
    browserPause?.remove();
    return;
  }
  if (!browserPause) {
    browserPause = doc.createElement("aside");
    browserPause.setAttribute("role", "status");
    browserPause.style.cssText =
      "position:fixed;visibility:visible;inset:1rem 1rem auto;z-index:2147483647;padding:1rem;border:1px solid;background:Canvas;color:CanvasText";
  }
  browserPause.textContent = notice;
  if (!browserPause.isConnected) doc.body.prepend(browserPause);
}

function browserFetch(path: string, init?: RequestInit, budgetOptions?: RequestBudgetCallOptions): Promise<Response> {
  const signal = init?.signal ?? AbortSignal.timeout(30_000);
  if (typeof window === "undefined" || globalThis !== window || resolveDealroomBoot(window.location).mode !== "live") {
    return globalThis.fetch(path, { ...init, signal });
  }
  if (!browserRequests) {
    browserRequests = createRequestBudget({
      fetchImpl: (url, options) => window.fetch(url, { ...options, signal: options?.signal ?? null }),
      onPauseChange: (notice) => showBudgetPause(window.document, notice),
    });
  }
  return browserRequests.fetch(path, { ...init, signal }, budgetOptions);
}

export function privateSession(): PrivateSessionHandle | null {
  if (browserBoundary) return browserBoundary;
  if (typeof window === "undefined" || globalThis !== window || resolveDealroomBoot(window.location).mode !== "live") {
    return null;
  }
  const win = window;
  const { pathname } = win.location;
  const initialEpoch = sessionEpoch(win);
  let anonymousDiagnostics = false;
  try {
    anonymousDiagnostics = pathname === "/status" && !win.localStorage.getItem("doctorcre-session-binding-v1");
  } catch (error) {
    warnPrivateStorage(error, "Could not check the browser session binding.");
  }
  let draftSession: { actor: string; digest: string } | null = null;
  const deviceDraftKey = (kind: string, scope: unknown[]): string | null =>
    draftSession ? `doctorcre:${kind}:v1:${JSON.stringify([draftSession.actor, ...scope])}` : null;
  const boundary = createSessionBoundary({
    anonymousDiagnostics,
    epoch: () => sessionEpoch(win),
    pageSession: takePageSession(win.document),
    async fetchImpl(path, init, budgetOptions) {
      const response = await browserFetch(path, init, budgetOptions);
      if (
        pathname === "/tours/day.html" &&
        path === "/auth/session" &&
        response.headers.get(PARTNER_SIGN_IN_HEADER) === "engine"
      ) {
        // The Tours entry is outside the old worker's scope.
        win.location.replace(`/tours${win.location.search}`);
        void response.body?.cancel().catch((error: unknown) => {
          if (errorName(error) !== "AbortError")
            console.warn("Could not cancel the retired Tour day session response.");
        });
        throw new Error("Tour day moved");
      }
      return response;
    },
    async acceptSession(session, engineSession) {
      const bytes = await win.crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify([session.actor.slug, session.csrf_token])),
      );
      const digest = [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
      try {
        const previous = win.localStorage.getItem("doctorcre-session-binding-v1");
        if (previous && previous !== digest) {
          if (engineSession) boundary.revoke("reload-after-sign-in");
          return false;
        }
        // Unbound data from older app versions must never be adopted by the
        // first principal to bootstrap this browser.
        if (!previous) await clearPrivateStorage(win);
        win.localStorage.setItem("doctorcre-session-binding-v1", digest);
        draftSession = { actor: session.actor.slug, digest };
      } catch (error) {
        warnPrivateStorage(error, "Could not persist the browser session binding.");
      }
      return true;
    },
    invalidate(reason) {
      const url = new URL(win.location.href);
      const returnTo =
        url.pathname === "/invoices" ? invoiceReturnPath(url.searchParams) : sessionReturnPath(url.pathname);
      const returnQuery = returnTo ? `?return_to=${encodeURIComponent(returnTo)}` : "";
      // Clear before async cleanup/navigation so private text and controls
      // disappear immediately, including detached dialogs and account labels.
      win.dispatchEvent(new win.Event("doctorcre-session-invalidated"));
      const retiredDocument = win.document;
      const cleanup = offlineTourSession(win).revoke({ expectedEpoch: initialEpoch });
      const reload = reason === "reload-after-sign-in";
      const view = win.document.createElement("main");
      const title = win.document.createElement("h1");
      title.textContent = reload ? "Opening your workspace" : reason === "signed-out" ? "Signed out" : "Session ended";
      const link = win.document.createElement("a");
      link.href = `/auth/login${returnQuery}`;
      link.textContent = "Sign in again";
      win.document.title = reload ? title.textContent : "Session ended";
      view.append(title);
      if (!reload) view.append(link);
      win.document.body.replaceChildren(view);
      // The new document releases controller closures, pending commands,
      // editor drafts, Doc context, media objects, and actor labels together.
      void cleanup.finally(() => {
        if (win.document !== retiredDocument) return;
        if (reload) win.location.reload();
        else win.location.replace(`/public-shell/session-ended.html${returnQuery}`);
      });
    },
  });
  const active = () => !boundary.revoked && initialEpoch !== null && sessionEpoch(win) === initialEpoch;
  browserBoundary = Object.assign(boundary, {
    textDraft(...scope: unknown[]) {
      return privateTextDraft(win, active() ? draftSession?.actor : null, draftSession?.digest, initialEpoch, ...scope);
    },
    deviceTextDraft(kind: string, ...scope: unknown[]) {
      // Shared storage lets sign-out erase drafts even when their originating tab has left the app.
      const key = deviceDraftKey(kind, scope);
      return storedText(win, "localStorage", () => (active() ? key : null));
    },
    clearDeviceTextDrafts(kind: string, ...scope: unknown[]) {
      const key = deviceDraftKey(kind, scope);
      if (key && active()) clearTextDrafts(win, "localStorage", key);
    },
  });
  win.addEventListener("storage", (event) => {
    if (event.key !== SESSION_EPOCH_KEY && event.key !== TOUR_SIGN_IN_EPOCH_KEY) return;
    if (sessionEpoch(win) === initialEpoch) return;
    boundary.revoke("session-changed");
  });
  // eslint-disable-next-line no-restricted-syntax -- A cached Back return navigates once and leaves session reads to normal boot.
  win.addEventListener("pageshow", (event) => {
    if (event.persisted) win.location.reload();
  });
  return browserBoundary;
}

export async function sessionFetch(path: string, init?: RequestInit, options?: SessionFetchOptions): Promise<Response> {
  // Release identity is public diagnostic metadata, including on signed-out
  // /status. It carries no actor or record data and needs no private lifetime.
  if (
    typeof window !== "undefined" &&
    window.location?.href &&
    new URL(path, window.location.href).pathname === "/app-release"
  ) {
    return browserFetch(path, init);
  }
  const boundary = privateSession();
  try {
    return await (boundary ? boundary.fetch(path, init, options) : browserFetch(path, init));
  } catch (error) {
    // Retired page controllers cannot repaint or issue a retry while the
    // replacement document is loading. Caller deadlines still cancel reads.
    if (boundary?.revoked) return new Promise(() => {});
    throw error;
  }
}

export function fetchPartnerIdentity(init?: RequestInit, fetchImpl: SessionFetch = sessionFetch): Promise<Response> {
  return fetchImpl("/auth/session", init);
}
