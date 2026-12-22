import {
  type BrowserFailureReport,
  browserErrorNames,
  browserFailureSlug,
  isBrowserFailureArea,
  isBrowserFailureRoute,
} from "../../../shared/browser-failure-wire.ts";
// Structural so the Worker build, which has no DOM types, can share this module.
export type FailureSession = {
  readonly revoked: boolean;
  readonly readOnly: boolean;
  verify(options: { fresh: false }): Promise<{ readonly csrf_token: string }>;
};
type FailureWindow = {
  location: { pathname: string };
  fetch(path: string, init: RequestInit): Promise<Response>;
  performance: { getEntriesByType(type: "navigation"): ArrayLike<unknown> };
  addEventListener(type: "error", listener: (event: { error: unknown }) => void): void;
  addEventListener(type: "unhandledrejection", listener: (event: { reason: unknown }) => void): void;
};
type ErrorName = BrowserFailureReport["name"];

const errorNames: ReadonlySet<string> = new Set(browserErrorNames);
const REPEAT_MS = 60_000;
const PAGE_REPORT_LIMIT = 10;

function errorName(error: unknown) {
  return error !== null && typeof error === "object" && "name" in error ? error.name : undefined;
}

function isErrorName(name: unknown): name is ErrorName {
  return typeof name === "string" && errorNames.has(name);
}

function safeErrorName(error: unknown): ErrorName {
  const name = errorName(error);
  return isErrorName(name) ? name : "Error";
}

function safeRoutePath(pathname: string | undefined): string | undefined {
  if (!pathname) return undefined;
  const first = pathname.split(/[?#]/, 1)[0]?.split("/").filter(Boolean)[0];
  const route = `/${first ?? ""}`;
  return isBrowserFailureRoute(route) ? route : "/";
}

function operationSlug(operation: string): string {
  return operation
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 64)
    .replace(/^-+|-+$/g, "");
}

function isServerTiming(value: unknown): value is { name: unknown; description: unknown } {
  return value !== null && typeof value === "object" && "name" in value && "description" in value;
}

function pageRelease(win: FailureWindow): string | undefined {
  const page = win.performance.getEntriesByType("navigation")[0];
  const timings = page !== null && typeof page === "object" && "serverTiming" in page ? page.serverTiming : undefined;
  const version = Array.isArray(timings)
    ? timings.find((timing) => isServerTiming(timing) && timing.name === "version")
    : undefined;
  const release = isServerTiming(version) ? version.description : undefined;
  return typeof release === "string" && browserFailureSlug.test(release) ? release : undefined;
}

type FailureFields = Omit<BrowserFailureReport, "route" | "release" | "area"> & { area?: string };

function createDelivery(win: FailureWindow, currentSession: () => FailureSession | null) {
  const lastSent = new Map<string, number>();
  let sent = 0;

  async function send(report: BrowserFailureReport): Promise<void> {
    try {
      const session = currentSession();
      if (!session || session.revoked || session.readOnly) return;
      const verified = await session.verify({ fresh: false });
      if (session.revoked || session.readOnly || !verified.csrf_token) return;
      // Bypasses the session boundary: a refused report must never recheck or end the partner's view.
      await win.fetch("/api/engine/browser-failures", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        keepalive: true,
        headers: {
          "content-type": "application/json",
          "x-carr-csrf": verified.csrf_token,
          "x-requested-with": "XMLHttpRequest",
        },
        body: JSON.stringify(report),
      });
    } catch {
      // Best-effort: reporting a failed report would loop, and the console line already exists.
    }
  }

  return (fields: FailureFields, route?: string) => {
    const { area, ...rest } = fields;
    const release = pageRelease(win);
    const report: BrowserFailureReport = {
      ...rest,
      ...(area && isBrowserFailureArea(area) ? { area } : {}),
      route: safeRoutePath(route || win.location.pathname) ?? "/",
      ...(release ? { release } : {}),
    };
    const key = JSON.stringify([report.kind, report.area, report.name, report.route, report.status]);
    const now = Date.now();
    const previous = lastSent.get(key);
    if (previous !== undefined && now - previous < REPEAT_MS) return;
    if (sent >= PAGE_REPORT_LIMIT) return;
    sent++;
    lastSent.set(key, now);
    void send(report);
  };
}

type Delivery = ReturnType<typeof createDelivery>;
type ReporterState = { deliver?: Delivery; readonly installed: WeakMap<FailureWindow, Delivery> };
// Each split bundle compiles its own copy of this module; the page's one reporter lives on the host.
const REPORTER = Symbol.for("doctorcre.browser-failure-reporter.v1");
type ReporterHost = typeof globalThis & { [REPORTER]?: ReporterState };

function reporter(): ReporterState {
  const host: ReporterHost = globalThis;
  host[REPORTER] ??= { installed: new WeakMap() };
  return host[REPORTER];
}

export function installBrowserFailureListeners(win: FailureWindow, session: () => FailureSession | null): void {
  const state = reporter();
  const existing = state.installed.get(win);
  if (existing) {
    state.deliver = existing;
    return;
  }
  const delivery = createDelivery(win, session);
  state.installed.set(win, delivery);
  state.deliver = delivery;
  win.addEventListener("error", (event) => delivery({ kind: "runtime", name: safeErrorName(event.error) }));
  win.addEventListener("unhandledrejection", (event) =>
    delivery({ kind: "runtime", name: safeErrorName(event.reason) }),
  );
}

export function isStorageUnavailable(error: unknown) {
  const name = errorName(error);
  return name === "SecurityError" || name === "QuotaExceededError";
}

export function reportBoundaryFailure(area: string, error: unknown, route?: string) {
  const path = safeRoutePath(route);
  console.warn("Partner UI section failed to render.", {
    area,
    name: safeErrorName(error),
    ...(path ? { route: path } : {}),
  });
  reporter().deliver?.({ kind: "boundary", name: safeErrorName(error), area }, route);
}

export function reportAppFailure(operation: string, error: unknown) {
  const name = errorName(error);
  if (name === "AbortError") return;
  const status = error !== null && typeof error === "object" && "status" in error ? error.status : undefined;
  if (status === 401 || status === 403) return;
  const httpStatus =
    typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined;
  console.warn(operation, httpStatus ? { status: httpStatus } : { name: safeErrorName(error) });
  reporter().deliver?.({
    kind: "app",
    name: safeErrorName(error),
    area: operationSlug(operation),
    ...(httpStatus ? { status: httpStatus } : {}),
  });
}

export async function readAppResponseJson(response: Response, operation: string): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    if (response.status !== 401 && response.status !== 403 && (response.ok || !(error instanceof SyntaxError))) {
      reportAppFailure(operation, error);
    }
    return null;
  }
}
