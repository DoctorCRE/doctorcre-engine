import {
  type BrowserFailureReport,
  browserErrorNames,
  isBrowserFailureArea,
  isBrowserFailureRelease,
  isBrowserFailureRoute,
} from "../../../shared/browser-failure-wire.ts";

// Structural so the Worker build, which has no DOM types, can share this module.
type FailureWindow = {
  location: { pathname: string };
  performance: { getEntriesByType(type: "navigation"): ArrayLike<unknown> };
  addEventListener(type: "error", listener: (event: { error: unknown }) => void): void;
  addEventListener(type: "unhandledrejection", listener: (event: { reason: unknown }) => void): void;
};
type FailureDelivery = (report: BrowserFailureReport) => Promise<unknown>;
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

function safeRoutePath(pathname: string | undefined): BrowserFailureReport["route"] | undefined {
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
  return typeof release === "string" && isBrowserFailureRelease(release) ? release : undefined;
}

type FailureFields = Omit<BrowserFailureReport, "route" | "release" | "area"> & { area?: string };

async function sendSafely(send: FailureDelivery, report: BrowserFailureReport): Promise<void> {
  try {
    await send(report);
  } catch {
    // Best-effort: reporting a failed report would loop, and the console line already exists.
  }
}

function createDelivery(win: FailureWindow, send: FailureDelivery) {
  const lastSent = new Map<string, number>();
  let sent = 0;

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
    void sendSafely(send, report);
  };
}

type Delivery = ReturnType<typeof createDelivery>;
type ReporterState = { deliver?: Delivery; readonly installed: WeakMap<FailureWindow, Delivery> };

type ReporterHost = { doctorcreBrowserFailureReporter?: ReporterState };

function reporter(): ReporterState {
  // Split bundles each compile this module, so the page's one reporter lives on the shared global.
  const shared = (globalThis as ReporterHost).doctorcreBrowserFailureReporter;
  if (shared) return shared;
  const created: ReporterState = { installed: new WeakMap() };
  // The first copy to run claims the slot that every later bundle copy reads.
  (globalThis as ReporterHost).doctorcreBrowserFailureReporter = created;
  return created;
}

export function installBrowserFailureListeners(win: FailureWindow, send: FailureDelivery): void {
  const state = reporter();
  const existing = state.installed.get(win);
  if (existing) {
    state.deliver = existing;
    return;
  }
  const delivery = createDelivery(win, send);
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
  if (httpStatus !== undefined && httpStatus < 500) return;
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
