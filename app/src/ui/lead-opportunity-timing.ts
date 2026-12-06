import type { LeadOpportunityEvent, LeadWorkspaceRow } from "../../../shared/leads.ts";
import { dom } from "./dom.ts";

type Timing = LeadWorkspaceRow["opportunity_timing"];

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
function day(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T12:00:00Z`);
  return Number.isFinite(d.valueOf()) && d.toISOString().slice(0, 10) === v;
}
function instant(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|[+-](\d{2}):(\d{2}))$/.exec(v);
  return (
    !!m &&
    day(m[1]) &&
    Number(m[2]) < 24 &&
    Number(m[3]) < 60 &&
    Number(m[4]) < 60 &&
    Number(m[5] ?? 0) < 24 &&
    Number(m[6] ?? 0) < 60 &&
    Number.isFinite(Date.parse(v))
  );
}
function event(v: unknown): v is LeadOpportunityEvent {
  return (
    object(v) &&
    day(v.date) &&
    v.date_type === "date" &&
    day(v.published_on) &&
    instant(v.observed_at) &&
    ((v.source === "nppes" && (v.date_basis === "enumeration" || v.date_basis === "registry_update")) ||
      (v.source === "pecos" && v.date_basis === "publication")) &&
    [v.record_key, v.revision, v.source_url, v.meaning, v.uncertainty].every(text)
  );
}
function timing(v: unknown): v is Timing {
  return (
    object(v) &&
    v.contract === ("lead-opportunity-timing.v1" satisfies Timing["contract"]) &&
    instant(v.record_added_at) &&
    Array.isArray(v.events) &&
    ((v.status === "unknown" && v.events.length === 0) ||
      (v.status === "supported" && v.events.length > 0 && v.events.every(event)))
  );
}
export function parseOpportunityTiming(value: unknown): Timing {
  if (!timing(value)) throw Object.assign(Error("Lead timing read refused"), { code: "invalid_projection" });
  return value;
}
const sourceDay = (v: string) =>
  new Date(`${v}T12:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    year: "numeric",
    month: "short",
    day: "numeric",
  });
const businessInstant = (v: string) =>
  new Date(v).toLocaleString("en-US", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
function timingEvidence(el: ReturnType<typeof dom>["el"], e: LeadOpportunityEvent) {
  const time = (value: string, label: string) => el("time", { datetime: value }, label);
  const source = /^https?:\/\/\S+$/.test(e.source_url)
    ? el("a", { href: e.source_url, rel: "noreferrer" }, e.source_url)
    : e.source_url;
  const fields = [
    ["Evidence date", time(e.date, sourceDay(e.date))],
    ["Date basis", e.date_basis],
    ["Source", e.source],
    ["Source record", e.record_key],
    ["Revision", `Revision ${e.revision}`],
    ["Published", time(e.published_on, sourceDay(e.published_on))],
    ["Observed", time(e.observed_at, businessInstant(e.observed_at))],
    ["Source reference", source],
  ] as const;
  return el(
    "li",
    null,
    el("strong", null, e.meaning),
    el(
      "dl",
      null,
      fields.map(([label, content]) => [el("dt", null, label), el("dd", null, content)]),
    ),
    el("p", null, e.uncertainty),
  );
}

export function renderTiming(document: Document, value: Timing | undefined, detail = false, hasLeaseEstimate = false) {
  const { el } = dom(document);
  const added = value
    ? ["Added ", el("time", { datetime: value.record_added_at }, businessInstant(value.record_added_at))]
    : "Added unavailable";
  const events = value?.events ?? [];
  const evidence = events.length
    ? events.flatMap((e, index) => [
        index ? " · " : "",
        el(
          "span",
          { "data-timing-event": e.record_key },
          `${e.meaning} `,
          el("time", { datetime: e.date }, sourceDay(e.date)),
        ),
      ])
    : hasLeaseEstimate
      ? "No sourced timing evidence"
      : "Opportunity timing unknown";
  const full =
    detail && value?.status === "supported"
      ? el(
          "details",
          { "data-entry-key": "opportunity-evidence" },
          el("summary", null, "Opportunity evidence details"),
          el(
            "ul",
            null,
            value.events.map((e) => timingEvidence(el, e)),
          ),
        )
      : null;
  return el(
    "section",
    { class: `lead-timing${detail ? " detail-panel" : ""}`, "aria-label": "Lead dates" },
    el("p", { "data-timing-added": "" }, added),
    el("p", { "data-timing-evidence": "" }, evidence),
    full,
  );
}
