// Home shares one non-blocking Engine boot read across its initial tiles, keyed by the path each read asks for.
export const HOME_BOOT_PATH = "/api/engine/home/boot";
export const HOME_BOOT_ATTR = "data-home-boot";
// Past the page's first moments a read must be current, so unclaimed answers are dropped.
export const HOME_BOOT_MS = 30_000;
const HOME_BOOT_FETCH_MS = 8_000;

export type HomeBootRead = (path: string, signal?: AbortSignal) => Response | null | Promise<Response | null>;
type HomeBootFetch = (path: string, init?: RequestInit) => Promise<Response>;
type HomeBootDocument = { documentElement?: { hasAttribute(name: string): boolean } | null };
type BootWaiter = (response: Response | null) => void;

export function canBootHome(
  location: Pick<Location, "pathname" | "search">,
  doc: HomeBootDocument | null | undefined,
): boolean {
  if (doc?.documentElement?.hasAttribute(HOME_BOOT_ATTR) !== true) return false;
  if (location.pathname !== "/") return false;
  const params = new URLSearchParams(location.search);
  return !params.has("cover") && !params.has("mode") && params.get("view") !== "charts";
}

function bootJson(text: string | null | undefined): unknown {
  try {
    return JSON.parse(text ?? "null");
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return null;
  }
}

function bootReads(text: string | null | undefined): Map<string, unknown> {
  const reads = bootJson(text);
  return reads && typeof reads === "object" && !Array.isArray(reads) ? new Map(Object.entries(reads)) : new Map();
}

function bootSection(line: string): { path: string; body: unknown } | undefined {
  const section = bootJson(line);
  if (
    section &&
    typeof section === "object" &&
    "path" in section &&
    typeof section.path === "string" &&
    "body" in section
  ) {
    return { path: section.path, body: section.body };
  }
}

function warnBootCancel(error: unknown): void {
  if (!(error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name))) {
    console.warn("Could not cancel Home boot stream.");
  }
}

async function streamBootReads(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  put: (path: string, body: unknown) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  const cancel = () => {
    void reader.cancel(signal.reason).catch(warnBootCancel);
  };
  signal.addEventListener("abort", cancel, { once: true });
  let buffer = "";
  const putLine = (line: string) => {
    const section = bootSection(line);
    if (section) put(section.path, section.body);
  };
  try {
    // eslint-disable-next-line no-restricted-syntax -- Read until EOF or the shared boot deadline cancels the reader.
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (signal.aborted) return;
      if (done) {
        const line = buffer + decoder.decode();
        if (line) putLine(line);
        return;
      }
      const lines = (buffer + decoder.decode(value, { stream: true })).split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) putLine(line);
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

async function fetchBootReads(
  fetchImpl: HomeBootFetch,
  signal: AbortSignal,
  put: (path: string, body: unknown) => void,
): Promise<void> {
  try {
    const response = await fetchImpl(HOME_BOOT_PATH, {
      headers: { Accept: "application/x-ndjson, application/json" },
      signal,
    });
    const type = response.headers.get("content-type");
    if (!signal.aborted && response.status === 200 && type?.includes("application/x-ndjson") && response.body) {
      await streamBootReads(response.body, signal, put);
    } else if (!signal.aborted && response.status === 200 && type?.includes("application/json")) {
      const reads = bootReads(await response.text());
      for (const [path, body] of reads) put(path, body);
    } else {
      void response.body?.cancel().catch(warnBootCancel);
    }
  } catch {
    if (!signal.aborted) console.warn("Home boot could not complete.");
  }
}

/** Starts one non-blocking Home boot fetch and hands each keyed answer out at most once within HOME_BOOT_MS. */
export function startHomeBoot(
  location: Pick<Location, "pathname" | "search">,
  doc: HomeBootDocument | null | undefined,
  fetchImpl: HomeBootFetch,
  { now = () => performance.now(), timeoutMs = HOME_BOOT_FETCH_MS } = {},
): HomeBootRead | null {
  if (!canBootHome(location, doc)) return null;
  const startedAt = now();
  const reads = new Map<string, unknown>();
  const seen = new Set<string>();
  const waiters = new Map<string, Set<BootWaiter>>();
  const deadline = AbortSignal.timeout(Math.min(timeoutMs, HOME_BOOT_MS));
  let done = false;

  const finish = () => {
    done = true;
    deadline.removeEventListener("abort", finish);
    for (const queue of waiters.values()) {
      for (const deliver of queue) deliver(null);
    }
  };
  const expired = () => {
    if (now() - startedAt < HOME_BOOT_MS) return false;
    reads.clear();
    finish();
    return true;
  };
  deadline.addEventListener("abort", finish, { once: true });
  void fetchBootReads(fetchImpl, deadline, (path, body) => {
    if (done || expired() || seen.has(path)) return;
    seen.add(path);
    const deliver = waiters.get(path)?.values().next().value;
    if (deliver) deliver(Response.json(body));
    else reads.set(path, body);
  }).finally(finish);

  return (path, signal) => {
    if (path === HOME_BOOT_PATH || expired()) return null;
    if (reads.has(path)) {
      const body = reads.get(path);
      reads.delete(path);
      return Response.json(body);
    }
    if (done || seen.has(path)) return null;
    if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    const queue = waiters.get(path) ?? new Set<BootWaiter>();
    waiters.set(path, queue);
    return new Promise<Response | null>((resolve, reject) => {
      const remove = () => {
        queue.delete(deliver);
        if (!queue.size) waiters.delete(path);
        signal?.removeEventListener("abort", abort);
      };
      const deliver: BootWaiter = (response) => {
        remove();
        resolve(response);
      };
      const abort = () => {
        remove();
        reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
      };
      queue.add(deliver);
      signal?.addEventListener("abort", abort, { once: true });
    });
  };
}
