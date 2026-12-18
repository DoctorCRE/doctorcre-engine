import type { LaunchOptions } from "playwright";
import { closeProofResource, warnCleanupError } from "./script-errors.ts";

export const APP_RELEASE_PATH = "/app-release";

type AppRelease = {
  service: "doctorcre-app";
  environment: "production";
  source_commit: string;
  [key: string]: unknown;
};
type ReleaseResponse = { type: string; body: Buffer | string };

const unavailable = (message: string) => Object.assign(new Error(message), { exitCode: 78 });

function isRelease(value: unknown): value is AppRelease {
  return (
    typeof value === "object" &&
    value !== null &&
    "service" in value &&
    value.service === "doctorcre-app" &&
    "environment" in value &&
    value.environment === "production" &&
    "source_commit" in value &&
    typeof value.source_commit === "string" &&
    /^[a-f0-9]{40}$/.test(value.source_commit) &&
    !/^0+$/.test(value.source_commit)
  );
}

function parseRelease(response: ReleaseResponse): AppRelease {
  try {
    if (!response.type.includes("json")) throw Error();
    const release: unknown = JSON.parse(response.body.toString());
    if (!isRelease(release)) throw Error();
    return release;
  } catch {
    throw unavailable("Missing app release identity");
  }
}

async function releaseBody(response: Response): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > 65536) throw unavailable("App release identity exceeds byte budget");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function proofFetch(url: string | URL, options: RequestInit = {}): Promise<Response> {
  if (options.redirect && !["manual", "error"].includes(options.redirect))
    throw unavailable("Proof redirects are refused");
  if (options.method && options.method !== "GET") throw unavailable("Proof HTTP is read-only");
  const headers = new Headers(options.headers);
  headers.set("x-doctorcre-release-reader", "1");
  let response: Response;
  try {
    response = await fetch(url, {
      ...options,
      headers,
      redirect: options.redirect === "manual" ? "manual" : "error",
      signal: options.signal || AbortSignal.timeout(30000),
    });
  } catch {
    throw unavailable("Proof HTTP unavailable");
  }
  if (new URL(url).pathname === APP_RELEASE_PATH && !response.ok)
    throw unavailable(`Proof HTTP unavailable (${response.status})`);
  if (new URL(url).pathname === APP_RELEASE_PATH) {
    const copy = response.clone();
    parseRelease({ type: copy.headers.get("content-type") || "", body: await releaseBody(copy) });
  }
  return response;
}

// Callback transports retain their existing aggregate byte and request budgets.
export async function readAppRelease(
  origin: string | URL,
  read: { timeoutMs?: number } | ((url: URL) => Promise<ReleaseResponse>) = {},
): Promise<AppRelease> {
  const url = new URL(APP_RELEASE_PATH, origin);
  let response: ReleaseResponse;
  if (typeof read === "function") response = await read(url);
  else {
    const result = await proofFetch(url, { signal: AbortSignal.timeout(read.timeoutMs || 30000), cache: "no-store" });
    response = { type: result.headers.get("content-type") || "", body: await releaseBody(result) };
  }
  return parseRelease(response);
}

const OWNED_HANDLES = new Set<string | symbol>([
  "newContext",
  "newPage",
  "locator",
  "getByRole",
  "getByText",
  "getByLabel",
  "filter",
  "first",
  "nth",
  "last",
]);

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof value === "object" && value !== null && "then" in value && typeof value.then === "function";

// A supplied signal owns the whole proof deadline, including its refusal reason.
// Without one, this helper owns a bounded standalone browser lifetime.
export async function launchProofBrowser<T extends { close(): Promise<void> }>(
  engine: { launch(options: LaunchOptions): Promise<T> },
  options: LaunchOptions = {},
  { signal }: { signal?: AbortSignal } = {},
): Promise<T> {
  signal?.throwIfAborted();
  const timeout = options.timeout || 30000;
  let browser: T | undefined;
  let timer: NodeJS.Timeout | undefined;
  let expired = false;
  let failure: unknown = unavailable("Proof browser deadline exceeded");
  let onAbort: (() => void) | undefined;
  const cleanup = () => {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  };
  const deadline = new Promise<never>((_, reject) => {
    const expire = () => {
      expired = true;
      const reason: unknown = signal?.reason;
      failure = reason || failure;
      void closeProofResource("Proof browser close failed at deadline", browser);
      reject(failure);
    };
    if (signal) {
      onAbort = expire;
      signal.addEventListener("abort", onAbort, { once: true });
    } else timer = setTimeout(expire, timeout);
  });
  const pending = Promise.resolve()
    .then(() => engine.launch(options))
    .then(
      async (acquired) => {
        if (expired) {
          await closeProofResource("Late proof browser close failed", acquired);
          throw failure;
        }
        browser = acquired;
        return acquired;
      },
      (error: unknown) => {
        if (expired && error !== failure) warnCleanupError("Proof browser launch failed after deadline", error);
        throw error;
      },
    );
  const proxies = new WeakMap<object, unknown>();
  function wrap<V>(target: V): V;
  function wrap(target: unknown): unknown {
    if (!target || typeof target !== "object") return target;
    if (proxies.has(target)) return proxies.get(target);
    const proxy = new Proxy(target, {
      get(object, key) {
        const value: unknown = Reflect.get(object, key);
        if (typeof value !== "function") return value;
        if (key === "close")
          return async (...args: unknown[]): Promise<unknown> => {
            if (object === browser) cleanup();
            return Reflect.apply(value, object, args);
          };
        return (...args: unknown[]): unknown => {
          if (expired) throw failure;
          const result: unknown = Reflect.apply(value, object, args);
          const ownsHandle = OWNED_HANDLES.has(key);
          if (isThenable(result))
            return Promise.race([result, deadline]).then((settled) => (ownsHandle ? wrap(settled) : settled));
          return ownsHandle ? wrap(result) : result;
        };
      },
    });
    proxies.set(target, proxy);
    return proxy;
  }
  try {
    return wrap(await Promise.race([pending, deadline]));
  } catch (error) {
    cleanup();
    throw error;
  }
}
