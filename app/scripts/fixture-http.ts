import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
  validateHeaderName,
  validateHeaderValue,
} from "node:http";
import type { Socket } from "node:net";
import { actionLinkRoute, routeContract, routeKey } from "../src/ui/js/routes.ts";
import worker from "../src/worker.ts";
import { FixtureHtmlRewriter } from "../test/fixtures/worker-html.ts";
import { createQaDispatcher } from "./qa-fixture-dispatch.ts";

export type Descriptor = {
  body?: string | Uint8Array;
  contentType?: string;
  status?: number;
  headers?: Record<string, string>;
  delayMs?: number;
  hold?: string;
  partial?: boolean;
};
type FixtureEntry = Descriptor | { sequence: Descriptor[] };
type Limit = "bytes" | "entries" | "body" | "requests" | "observations" | "connections" | "delayMs";
type Observation = {
  readonly method: string | undefined;
  readonly path: string;
  readonly target: string;
  readonly headers: Readonly<IncomingHttpHeaders>;
};
type ServiceBinding = { fetch: (request: Request) => Promise<Response> };
type WorkerEnv = {
  CARR?: ServiceBinding;
  APP_ENV?: string;
  GIT_SHA?: string;
  ENGINE?: ServiceBinding;
  ENGINE_ROUTING?: {
    get(key: string, options: { cacheTtl: number }): string | null | undefined | Promise<string | null | undefined>;
  };
  PARTNER_APP?: ServiceBinding;
  PARTNER_SIGN_IN?: "carr" | "engine";
  WORKSPACE_COMMAND_CENTER_READ_ENABLED?: "true" | "false";
  CLIENT_PORTAL_ORIGIN?: string;
};
type BoundEnv = WorkerEnv & { APP_ENV: string };
type Transport = {
  assets?: Map<string, FixtureEntry>;
  routes?: Map<string, FixtureEntry>;
  limits?: Partial<Record<Limit, number>>;
  signal?: AbortSignal;
};
type WorkerFixtureOptions = Transport & { env?: WorkerEnv; port?: number; qaSeed?: unknown; demo?: boolean };
type Prepared = {
  body: Buffer<ArrayBuffer>;
  status: number;
  headers: Record<string, string>;
  contentType: string;
  delayMs: number;
  hold: string | undefined;
  partial: boolean;
};
type Sequence = { sequence: [Prepared, ...Prepared[]]; cursor: number };
export type Fixture = {
  readonly origin: string;
  readonly requests: Observation[];
  readonly rejectedRequests: Observation[];
  close(): Promise<void>;
  release(token: string): void;
};

const defaults: Readonly<Record<Limit, number>> = Object.freeze({
  bytes: 64 * 1024 * 1024,
  entries: 10000,
  body: 16 * 1024 * 1024,
  requests: 10000,
  observations: 1000,
  connections: 64,
  delayMs: 30000,
});
const READS = ["GET", "HEAD"];

const isFixtureKey = (key: unknown): key is string =>
  typeof key === "string" &&
  key.startsWith("/") &&
  !key.startsWith("//") &&
  !/[%\\?#]/.test(key) &&
  ![...key].some((char) => char <= " " || char === "\x7f") &&
  !key.split("/").some((part) => part === "." || part === "..");

export function fixtureKey(key: unknown): string {
  if (!isFixtureKey(key)) throw new TypeError("Fixture keys must be literal origin-form paths");
  return key;
}

function fields(value: unknown, allowed: readonly string[]): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Expected descriptor");
  for (const key of Reflect.ownKeys(value))
    if (typeof key !== "string" || !allowed.includes(key)) throw new TypeError(`Unknown fixture field ${String(key)}`);
}

const isSequence = (value: FixtureEntry): value is { sequence: Descriptor[] } =>
  Boolean(value) && Object.hasOwn(value, "sequence");

const next = (entry: Sequence): Prepared =>
  entry.sequence[Math.min(entry.cursor++, entry.sequence.length - 1)] ?? entry.sequence[0];

const DEMO_STRIPPED_HEADERS = [
  "content-security-policy",
  "permissions-policy",
  "strict-transport-security",
  "x-content-type-options",
  "x-frame-options",
  "referrer-policy",
  "cross-origin-opener-policy",
  "cross-origin-resource-policy",
];

function refuse(res: ServerResponse, status: number) {
  res.writeHead(status, { "cache-control": "no-store" });
  res.end();
}

async function boundedBytes(
  chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  limit: number,
): Promise<Buffer<ArrayBuffer> | null> {
  const parts: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of chunks) {
    length += chunk.length;
    if (length > limit) return null;
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

function decodedPath(path: string): string | null {
  try {
    return decodeURIComponent(path);
  } catch {
    return null;
  }
}

// A Worker fixture also admits an encoded action link that names the same contracted route.
function admittedPath(path: string, worker: boolean): boolean {
  if (isFixtureKey(path)) return true;
  if (!worker) return false;
  const decoded = decodedPath(path);
  if (!isFixtureKey(decoded)) return false;
  const key = routeKey(actionLinkRoute(path));
  return key !== path && key === routeKey(actionLinkRoute(decoded)) && Object.hasOwn(routeContract.routes, key);
}

function workerRequest(req: IncomingMessage, url: URL, body: Buffer<ArrayBuffer>, signal: AbortSignal): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers))
    for (const item of [value ?? []].flat()) headers.append(name, item);
  return new Request(url, {
    method: req.method ?? "",
    headers,
    signal,
    ...(body.length ? { body, duplex: "half" } : {}),
  });
}

function outgoingHeaders(response: Response, demo: boolean): Record<string, string | string[]> {
  const outgoing: Record<string, string | string[]> = Object.fromEntries(response.headers);
  outgoing.connection = "close";
  if (demo) for (const name of DEMO_STRIPPED_HEADERS) delete outgoing[name];
  const cookies = response.headers.getSetCookie();
  if (cookies.length) outgoing["set-cookie"] = cookies;
  return outgoing;
}

export async function startFixture(options: Transport = {}): Promise<Fixture> {
  fields(options, ["assets", "routes", "limits", "signal"]);
  return start(options);
}

export async function startWorkerFixture(options: WorkerFixtureOptions = {}): Promise<Fixture> {
  fields(options, ["assets", "routes", "env", "limits", "signal", "port", "qaSeed", "demo"]);
  const { env = {}, port = 0, qaSeed, demo = false, ...transport } = options;
  if (typeof demo !== "boolean") throw new TypeError("Invalid demo profile");
  if (qaSeed !== undefined && demo) throw new TypeError("Fixture profiles are exclusive");
  if (qaSeed !== undefined && Object.keys(env).length) throw new TypeError("QA owns its Worker bindings");
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new TypeError("Invalid Worker fixture port");
  fields(env, [
    "CARR",
    "APP_ENV",
    "GIT_SHA",
    "PARTNER_APP",
    "PARTNER_SIGN_IN",
    "ENGINE",
    "ENGINE_ROUTING",
    "CLIENT_PORTAL_ORIGIN",
    "WORKSPACE_COMMAND_CENTER_READ_ENABLED",
  ]);
  if (transport.assets instanceof Map)
    for (const value of transport.assets.values()) fields(value, ["body", "contentType", "status", "headers"]);
  if (!Reflect.get(globalThis, "HTMLRewriter"))
    Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });
  const bindings = { APP_ENV: "fixture", ...env };
  return start(transport, bindings, port, qaSeed === undefined ? undefined : structuredClone(qaSeed), demo);
}

async function start(
  options: Transport,
  bindings?: BoundEnv,
  port = 0,
  qaSeed?: unknown,
  demo = false,
): Promise<Fixture> {
  const { assets = new Map(), routes = new Map(), limits = {}, signal } = options;
  fields(limits, Object.keys(defaults));
  const budget = { ...defaults, ...limits };
  for (const value of Object.values(budget))
    if (!Number.isSafeInteger(value) || value < 0) throw new TypeError("Invalid fixture limit");
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw new TypeError("Expected AbortSignal");
  signal?.throwIfAborted();
  const entries = new Map<string, Sequence>();
  let totalBytes = 0,
    descriptorCount = 0;
  function descriptor(value: Descriptor): Prepared {
    if (++descriptorCount > budget.entries) throw new RangeError("Fixture response budget exceeded");
    fields(value, ["body", "contentType", "status", "headers", "delayMs", "hold", "partial"]);
    const {
      body = "",
      status = 200,
      headers = {},
      contentType = "application/octet-stream",
      delayMs = 0,
      hold,
      partial = false,
    } = value;
    if (!(typeof body === "string" || body instanceof Uint8Array))
      throw new TypeError("Body must be bytes or a string");
    if (!Number.isInteger(status) || status < 200 || status > 599) throw new TypeError("Invalid fixture status");
    if (!Number.isSafeInteger(delayMs) || delayMs < 0 || delayMs > budget.delayMs)
      throw new TypeError("Unbounded fixture delay");
    if (hold !== undefined && (typeof hold !== "string" || !hold)) throw new TypeError("Invalid hold token");
    if (typeof partial !== "boolean" || (partial && !hold))
      throw new TypeError("Partial responses require a hold token");
    if (typeof contentType !== "string") throw new TypeError("Invalid content type");
    fields(headers, Object.keys(headers));
    if (Object.values(headers).some((v) => typeof v !== "string")) throw new TypeError("Headers must contain strings");
    validateHeaderValue("content-type", contentType);
    for (const [name, value] of Object.entries(headers)) {
      validateHeaderName(name);
      validateHeaderValue(name, value);
    }
    const copied = Buffer.from(body);
    totalBytes += copied.length;
    if (copied.length > budget.body || totalBytes > budget.bytes) throw new RangeError("Fixture byte budget exceeded");
    return { body: copied, status, headers: { ...headers }, contentType, delayMs, hold, partial };
  }
  function sequenceOf(value: FixtureEntry): Sequence["sequence"] {
    if (!isSequence(value)) return [descriptor(value)];
    fields(value, ["sequence"]);
    if (!Array.isArray(value.sequence)) throw new TypeError("Sequence must not be empty");
    const [first, ...rest] = value.sequence.map(descriptor);
    if (!first) throw new TypeError("Sequence must not be empty");
    return [first, ...rest];
  }
  for (const collection of [assets, routes]) {
    if (!(collection instanceof Map)) throw new TypeError("Fixture assets and routes must be maps");
    for (const [key, value] of collection) {
      fixtureKey(key);
      if (entries.has(key)) throw new TypeError(`Duplicate fixture path ${key}`);
      entries.set(key, { sequence: sequenceOf(value), cursor: 0 });
      if (entries.size > budget.entries) throw new RangeError("Fixture entry budget exceeded");
    }
  }
  const qaDispatch =
    qaSeed === undefined
      ? null
      : createQaDispatcher({
          seed: qaSeed,
          assets: new Map([...entries].map(([key, entry]) => [key, entry.sequence[0]])),
        });
  const routeKeys = new Set(routes.keys());
  const observations: Observation[] = [],
    rejectedObservations: Observation[] = [],
    sockets = new Set<Socket>(),
    timers = new Set<NodeJS.Timeout>(),
    held = new Map<string, Map<ServerResponse, () => void>>();
  let state: "preparing" | "listening" | "closing" | "closed" = "preparing",
    count = 0,
    closing: Promise<void> | undefined;
  const headersFor = (response: Prepared) => ({
    "cache-control": "no-store",
    ...response.headers,
    "content-type": response.contentType,
    connection: "close",
  });
  function send(res: ServerResponse, response: Prepared, method: string | undefined) {
    if (state !== "listening" || res.destroyed) return;
    res.writeHead(response.status, { ...headersFor(response), "content-length": response.body.length });
    res.end(method === "HEAD" ? undefined : response.body);
  }
  function listeningPort(): number {
    const address = server.address();
    if (address === null || typeof address === "string") throw Error("Fixture is not listening on a port");
    return address.port;
  }
  const assetFetch = async (input: Request) => {
    const key = new URL(input.url).pathname;
    if (!isFixtureKey(key)) return new Response(null, { status: 400 });
    const entry = entries.get(key);
    if (!entry) return new Response(null, { status: 404 });
    const asset = next(entry);
    return new Response(input.method === "HEAD" ? null : asset.body, {
      status: asset.status,
      headers: { ...asset.headers, "content-type": asset.contentType },
    });
  };
  function workerResponse(request: Request, env: BoundEnv): Promise<Response> {
    const url = new URL(request.url);
    if (demo && url.pathname === "/app-release" && ["release", "all"].includes(url.searchParams.get("outage") ?? ""))
      return Promise.resolve(
        Response.json(
          { error: "app_release_outage_requested_by_the_fixture_switch" },
          { status: 503, headers: { "cache-control": "no-store" } },
        ),
      );
    if (qaDispatch) return qaDispatch(request);
    const assetsEnv = { ...env, ASSETS: { fetch: assetFetch } };
    return worker.fetch(request, assetsEnv);
  }
  async function forward(req: IncomingMessage, res: ServerResponse, env: BoundEnv) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    res.once("close", cancel);
    try {
      const body = await boundedBytes(req, budget.body);
      if (!body) return refuse(res, 413);
      const origin =
        env.APP_ENV === "staging"
          ? "https://doctorcre-app-staging.joe-bookout-carr-us.workers.dev"
          : `http://127.0.0.1:${listeningPort()}`;
      const request = workerRequest(req, new URL(req.url || "", origin), body, controller.signal);
      const response = await workerResponse(request, env);
      const payload = await boundedBytes(response.body ?? [], budget.body);
      if (!payload) {
        controller.abort();
        return refuse(res, 502);
      }
      if (state !== "listening" || res.destroyed) return;
      res.writeHead(response.status, outgoingHeaders(response, demo));
      res.end(req.method === "HEAD" ? undefined : payload);
    } catch {
      if (!res.destroyed && !res.headersSent) refuse(res, 500);
    } finally {
      res.removeListener("close", cancel);
    }
  }
  function holdUntilRelease(res: ServerResponse, response: Prepared, hold: string, deliver: () => void, head: boolean) {
    const waiting = held.get(hold) ?? new Map<ServerResponse, () => void>();
    held.set(hold, waiting);
    const timer = setTimeout(() => {
      timers.delete(timer);
      res.destroy();
    }, budget.delayMs);
    timers.add(timer);
    if (response.partial) {
      const headers = new Headers(headersFor(response));
      headers.delete("content-length");
      res.writeHead(response.status, Object.fromEntries(headers));
      if (!head) res.write(response.body);
      res.flushHeaders();
    }
    waiting.set(res, () => {
      clearTimeout(timer);
      timers.delete(timer);
      if (response.partial) res.end();
      else deliver();
    });
    res.once("close", () => {
      clearTimeout(timer);
      timers.delete(timer);
      waiting.delete(res);
      if (!waiting.size) held.delete(hold);
    });
  }
  function delayDelivery(res: ServerResponse, delayMs: number, deliver: () => void) {
    const timer = setTimeout(() => {
      timers.delete(timer);
      deliver();
    }, delayMs);
    timers.add(timer);
    res.once("close", () => {
      clearTimeout(timer);
      timers.delete(timer);
    });
  }
  function serve(req: IncomingMessage, res: ServerResponse, path: string) {
    if (!READS.includes(req.method ?? "")) {
      res.setHeader("allow", "GET, HEAD");
      return refuse(res, 405);
    }
    if (path === "/app-release" && req.headers["x-doctorcre-release-reader"] !== "1") return refuse(res, 403);
    const entry = entries.get(path);
    if (!entry) {
      res.writeHead(404, { "cache-control": "no-store", "content-type": "text/plain" });
      return res.end(`Undeclared fixture path: ${path}`);
    }
    const response = next(entry);
    const deliver = () => send(res, response, req.method);
    if (response.hold) holdUntilRelease(res, response, response.hold, deliver, req.method === "HEAD");
    else if (response.delayMs) delayDelivery(res, response.delayMs, deliver);
    else deliver();
  }
  const server = createServer(async (req, res) => {
    res.shouldKeepAlive = false;
    const method = req.method ?? "";
    const target = req.url || "";
    const path = target.split("?")[0] ?? "";
    // Only an undeclared root read is a host probe. Application paths and all
    // write attempts remain visible to the owning test's request assertions.
    const hostProbe = !bindings && !entries.has(path) && path === "/" && READS.includes(method);
    const log = hostProbe ? rejectedObservations : observations;
    if (log.length < budget.observations)
      log.push(Object.freeze({ method: req.method, path, target, headers: Object.freeze({ ...req.headers }) }));
    if (++count > budget.requests) return refuse(res, 429);
    if (!admittedPath(path, bindings !== undefined)) return refuse(res, 400);
    if (bindings && !(routeKeys.has(path) && READS.includes(method))) return forward(req, res, bindings);
    serve(req, res, path);
  });
  server.requestTimeout = Math.max(1, budget.delayMs);
  server.headersTimeout = Math.max(1, budget.delayMs);
  server.setTimeout(Math.max(1, budget.delayMs), (socket) => socket.destroy());
  server.on("connection", (socket: Socket) => {
    if (state === "closing" || state === "closed" || sockets.size >= budget.connections) return socket.destroy();
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  function close(): Promise<void> {
    if (closing) return closing;
    state = "closing";
    signal?.removeEventListener("abort", abort);
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    held.clear();
    closing = new Promise((resolve) => {
      server.close(() => {
        state = "closed";
        resolve();
      });
      for (const socket of sockets) socket.destroy();
      sockets.clear();
    });
    return closing;
  }
  const abort = () => {
    void close();
  };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        server.removeListener("listening", ready);
        server.removeListener("error", failed);
        server.removeListener("close", stopped);
      };
      const failed = (error: unknown) => {
        cleanup();
        reject(error);
      };
      const stopped = () => {
        const reason: unknown = signal?.reason;
        failed(reason || Error("Fixture closed during listen"));
      };
      const ready = () => {
        cleanup();
        resolve();
      };
      server.once("error", failed);
      server.once("close", stopped);
      server.once("listening", ready);
      server.listen({ port, host: "127.0.0.1", ...(signal ? { signal } : {}) });
    });
    signal?.throwIfAborted();
    if (state !== "preparing") throw Error("Fixture closed during listen");
    state = "listening";
  } catch (error) {
    await close();
    throw error;
  }
  return Object.freeze({
    origin: `http://127.0.0.1:${listeningPort()}`,
    get requests() {
      return observations.slice();
    },
    get rejectedRequests() {
      return rejectedObservations.slice();
    },
    close,
    release(token: string) {
      const responses = held.get(token);
      held.delete(token);
      for (const deliver of responses?.values() || []) deliver();
    },
  });
}
