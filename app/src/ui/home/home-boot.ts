// Home shares one non-blocking Engine boot read across its initial tiles, keyed by the path each read asks for.
export const HOME_BOOT_PATH = "/api/engine/home/boot";
export const HOME_BOOT_ATTR = "data-home-boot";
// Past the page's first moments a read must be current, so unclaimed answers are dropped.
export const HOME_BOOT_MS = 30_000;
const HOME_BOOT_FETCH_MS = 8_000;

export type HomeBootRead = (path: string, signal?: AbortSignal) => Response | null | Promise<Response | null>;
type HomeBootFetch = (path: string, init?: RequestInit) => Promise<Response>;
type HomeBootDocument = { documentElement?: { hasAttribute(name: string): boolean } | null };

export function canBootHome(
  location: Pick<Location, "pathname" | "search">,
  doc: HomeBootDocument | null | undefined,
): boolean {
  if (doc?.documentElement?.hasAttribute(HOME_BOOT_ATTR) !== true) return false;
  if (location.pathname !== "/") return false;
  const params = new URLSearchParams(location.search);
  return !params.has("cover") && !params.has("mode") && params.get("view") !== "charts";
}

function bootReads(text: string | null | undefined): Map<string, unknown> {
  try {
    const reads: unknown = JSON.parse(text ?? "null");
    return reads && typeof reads === "object" && !Array.isArray(reads) ? new Map(Object.entries(reads)) : new Map();
  } catch {
    return new Map<string, unknown>();
  }
}

function waitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

async function fetchBootReads(fetchImpl: HomeBootFetch, timeoutMs: number): Promise<Map<string, unknown>> {
  try {
    const response = await fetchImpl(HOME_BOOT_PATH, { signal: AbortSignal.timeout(timeoutMs) });
    if (response.status !== 200 || !response.headers.get("content-type")?.includes("application/json")) {
      void response.body?.cancel().catch((error: unknown) => {
        if (!(error instanceof Error && error.name === "AbortError"))
          console.warn("Could not cancel unused Home boot stream.");
      });
      return new Map();
    }
    return bootReads(await response.text());
  } catch {
    return new Map();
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
  let settled: Map<string, unknown> | null = null;
  const pending = fetchBootReads(fetchImpl, timeoutMs).then((reads) => {
    settled = reads;
    return reads;
  });

  const consume = (reads: Map<string, unknown>, path: string): Response | null => {
    if (now() - startedAt >= HOME_BOOT_MS) {
      reads.clear();
      return null;
    }
    if (!reads.has(path)) return null;
    const body = reads.get(path);
    reads.delete(path);
    return Response.json(body);
  };

  return (path, signal) => {
    if (path === HOME_BOOT_PATH) return null;
    if (now() - startedAt >= HOME_BOOT_MS) {
      settled?.clear();
      return null;
    }
    if (settled) return consume(settled, path);
    return waitWithSignal(pending, signal).then((reads) => consume(reads, path));
  };
}
