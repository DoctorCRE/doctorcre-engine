import { useReducer } from "react";
import { z } from "zod";
import {
  LEAD_SOURCE_OUTCOMES,
  SOURCE_HEALTH_V2,
  SOURCE_KEYS,
  type SourceHealth,
} from "../../../shared/source-health.ts";
import { createBoundedRoot } from "./error-boundary.tsx";

type Sources = SourceHealth["sources"];
const stamp = z.iso.datetime().nullable();
const sourceHealth = z.strictObject({
  checked_at: z.iso.datetime(),
  sources: z.record(
    z.enum(SOURCE_KEYS),
    z.strictObject({
      status: z.enum(["current", "behind", "unknown"]),
      last_success_at: stamp,
      oldest_unresolved_at: stamp,
      outcomes: z.array(z.enum(LEAD_SOURCE_OUTCOMES)).optional(),
    }),
  ),
}) satisfies z.ZodType<SourceHealth>;
const labels = { current: "Current", behind: "Behind", unknown: "Unknown" };
const outcomeMessages = {
  failed: "A Lead Radar source failed.",
  returned_nothing: "A Lead Radar source returned nothing.",
};
const sources: Record<keyof Sources, [string, string, string]> = {
  mail: [
    "Outlook mail",
    "Latest mail save",
    "Quiet checks leave no save. Compare your Outlook inbox with recent filings before retrying intake.",
  ],
  calendar: [
    "Outlook calendar",
    "Agenda observed",
    "Check meetings in Outlook and refresh the agenda from the capture computer.",
  ],
  doc: [
    "Doc link",
    "Mac heartbeat",
    "Wake the linked Mac and check Doc link in Settings for any sign-in or update request.",
  ],
  calls: [
    "Call capture",
    "Latest call saved",
    "Confirm the call in your phone history and check capture on the linked device before filing again.",
  ],
  nightly: [
    "Nightly checklist",
    "Last checklist run",
    "Check the nightly job on the capture computer. Review pending reminders before retrying the checklist.",
  ],
  lead_radar: [
    "Lead radar",
    "Latest scheduled feed read",
    "Check source health in Leads. Retry only the affected collector.",
  ],
  territory_radar: [
    "Territory radar",
    "Latest enabled feed read",
    "Check source reports in Territory Radar and retry the affected weekly collection.",
  ],
  documents: [
    "Deal PDF text",
    "Latest text extraction",
    "Check unread PDFs on their deals and retry text extraction from the filed document.",
  ],
  publisher: [
    "Marketing publisher",
    "Latest publication",
    "Check scheduled posts in Marketing and verify delivery on the destination before retrying.",
  ],
};
const when = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });

function age(stamp: string, checked: string) {
  const seconds = Math.floor((Date.parse(checked) - Date.parse(stamp)) / 1000);
  if (seconds < 0) return "Check source clock";
  if (seconds < 60) return "Under a minute ago";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} hr ago`;
  return `${Math.floor(seconds / 86400)} d ago`;
}

type Reading = "idle" | "checking" | "failed" | SourceHealth;
function transition(current: Reading, event: Exclude<Reading, "idle">): Reading {
  if (event === "checking" || current === "checking") return event;
  return current;
}

function Health({ request }: { request: typeof fetch }) {
  const [state, dispatch] = useReducer(transition, "idle");
  const report = typeof state === "object" ? state : null;
  async function check() {
    dispatch("checking");
    try {
      const response = await request(`/api/engine/job-runs/sources?contract=${SOURCE_HEALTH_V2}`, {
        cache: "no-store",
      });
      if (!response.ok) throw Error();
      dispatch(sourceHealth.parse(await response.json()));
    } catch {
      dispatch("failed");
    }
  }
  return (
    <>
      <div className="setting-row">
        <div className="setting-text">
          <h3>Source activity</h3>
          <span className="setting-hint" role="status">
            {report
              ? `Checked ${when.format(new Date(report.checked_at))}`
              : state === "checking"
                ? "Checking…"
                : state === "failed"
                  ? "Couldn’t check sources. Other settings are still available."
                  : "Check saved activity without running jobs."}
          </span>
        </div>
        <button className="v2-btn v2-btn--secondary" type="button" onClick={check} disabled={state === "checking"}>
          {state === "idle" ? "Check sources" : "Check again"}
        </button>
      </div>
      {report && (
        <>
          {SOURCE_KEYS.map((key) => {
            const [name, measure, recover] = sources[key];
            const { status, last_success_at: last, oldest_unresolved_at: oldest, outcomes } = report.sources[key];
            return (
              <div className="setting-row" key={key}>
                <div className="setting-text">
                  <span className="setting-name">
                    {name} · {labels[status]}
                  </span>
                  <span className="setting-hint">
                    {measure} ·{" "}
                    {last ? `${when.format(new Date(last))} · ${age(last, report.checked_at)}` : "No reading"}
                  </span>
                  {oldest && <span className="setting-hint">Oldest unresolved · {when.format(new Date(oldest))}</span>}
                  {outcomes?.map((outcome) => (
                    <span className="setting-hint" key={outcome}>
                      {outcomeMessages[outcome]}
                    </span>
                  ))}
                  {status !== "current" && <span className="setting-hint">{recover}</span>}
                </div>
              </div>
            );
          })}
          <div className="setting-row">
            <div className="setting-text">
              <span className="setting-name">Additional mailboxes · Unknown</span>
              <span className="setting-hint">
                Enrollment is unreported. Check each mailbox in its own Outlook sign-in.
              </span>
            </div>
          </div>
        </>
      )}
    </>
  );
}

export function mountSourceHealth(host: HTMLElement, request: typeof fetch) {
  const root = createBoundedRoot(host, "source-health");
  root.render(<Health request={request} />);
  return () => root.unmount();
}
