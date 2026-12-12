import { reportAppFailure } from "./failure-report.ts";
import { replySender } from "./home/reply-schedule.ts";

// Settings' App status: the same release read and headline the ungated Status page uses.
type Release = { state: "read"; payload: unknown; observed_at: string } | { state: "unknown"; reason: string };
type BusinessDate = { BUSINESS_TIME_ZONE: string };
type StatusModel = {
  REFUSAL_SENTENCE: string;
  statusHeadline(reads: { release: Release }): { headline: string };
};

const sibling = (path: string) => import(new URL(path, import.meta.url).href);

async function readRelease(refusal: string): Promise<Release> {
  const { fetchRead } = await sibling("./auto-refresh.mjs");
  try {
    const response: Response = await fetchRead("/app-release", {
      headers: { accept: "application/json" },
      cache: "no-store",
    });
    if (!response.ok) throw Error(`app-release -> ${response.status}`);
    const payload: unknown = await response.json();
    return { state: "read", payload, observed_at: new Date().toISOString() };
  } catch {
    return { state: "unknown", reason: refusal };
  }
}

type ReleaseFacts = { build: string | null; environment: string | null; updatedAt: string | null };

const text = (payload: object, key: string) => {
  const value: unknown = Reflect.get(payload, key);
  return typeof value === "string" ? value : null;
};

/** The release's own identity and update time, when the Worker reports them. */
function releaseFacts(payload: unknown): ReleaseFacts {
  if (typeof payload !== "object" || payload === null) return { build: null, environment: null, updatedAt: null };
  const commit = text(payload, "source_commit");
  return {
    build: text(payload, "provider_version_tag") ?? text(payload, "provider_version_id") ?? commit?.slice(0, 7) ?? null,
    environment: text(payload, "environment"),
    updatedAt: text(payload, "provider_version_created_at"),
  };
}

async function readSender() {
  try {
    const { fetchRead } = await sibling("./auto-refresh.mjs");
    const response: Response = await fetchRead("/api/engine/reply-drafts/sender", {
      cache: "no-store",
      headers: { accept: "application/json" },
    });
    if (response.ok) return replySender(await response.json()).message;
    reportAppFailure("Could not check Outlook delivery.", response);
  } catch (error) {
    reportAppFailure("Could not check Outlook delivery.", error);
  }
  return "Could not check Outlook delivery. Refresh to try again.";
}

function mountAppStatus(section: HTMLElement) {
  const outlook = section.querySelector<HTMLElement>("#outlookReplyStatus");
  const headline = section.querySelector<HTMLElement>("#appStatusHeadline");
  const detail = section.querySelector<HTMLElement>("#appStatusDetail");
  const button = section.querySelector<HTMLButtonElement>("#appStatusRefresh");
  if (!headline || !detail || !button) return;
  const refresh = async () => {
    button.disabled = true;
    headline.textContent = "Updating…";
    const [model, { BUSINESS_TIME_ZONE }]: [StatusModel, BusinessDate] = await Promise.all([
      sibling("./status-model.js"),
      sibling("./business-date.js"),
    ]);
    // Both times read in Central, as every other Updated time in the app does.
    const central = (iso: string, options: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat("en-US", {
        timeZone: BUSINESS_TIME_ZONE,
        hour: "numeric",
        minute: "2-digit",
        ...options,
      }).format(new Date(iso));
    const [release, sender] = await Promise.all([readRelease(model.REFUSAL_SENTENCE), readSender()]);
    if (outlook) outlook.textContent = sender;
    headline.textContent = model.statusHeadline({ release }).headline;
    if (release.state !== "read") {
      detail.textContent = "App build unknown";
    } else {
      const { build, environment, updatedAt } = releaseFacts(release.payload);
      const stamp = (iso: string) =>
        central(iso, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
      detail.textContent = [
        build && environment ? `App build ${build} · ${environment}` : "App build unknown",
        updatedAt ? `Updated ${stamp(updatedAt)}` : "Release time unavailable",
        `Checked ${central(release.observed_at, {})}`,
      ].join(" · ");
    }
    button.disabled = false;
  };
  button.addEventListener("click", () => void refresh());
  void refresh();
}

const section = typeof document === "undefined" ? null : document.getElementById("app-status");
if (section) mountAppStatus(section);
