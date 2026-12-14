import { useEffect, useState } from "react";
import { z } from "zod";
import { PRACTICE_REPAIRS, type PracticeDiagnostics as Report } from "../../../shared/practice-diagnostics.ts";
import { knowledgeDate } from "./knowledge-values.tsx";

const count = z.int().nonnegative();
const href = z.string().regex(/^\/(?:deals\?|leads\/|knowledge\?|inbox\/card\/)/);
const source = z.object({
  status: z.enum(["current", "behind", "unknown"]),
  last_success_at: z.iso.datetime().nullable(),
});
const reportSchema = z.object({
  counts: z.object({
    missing_links: count,
    incomplete_deals: count,
    conflicting_assignments: count,
    proof_gaps: count,
    pending_reviews: count,
    duplicate_effects: count,
    decided: count,
    overridden: count,
  }),
  oldest_pending: z.object({ created_at: z.iso.datetime(), age_days: count, label: z.string(), href }).nullable(),
  sources: z.object({ mail: source, calendar: source, calls: source }),
  repairs: z.array(z.object({ kind: z.enum(PRACTICE_REPAIRS), key: z.string(), label: z.string(), href })),
}) satisfies z.ZodType<Report>;

const repairLabels: Record<Report["repairs"][number]["kind"], string> = {
  missing_client: "Link client",
  missing_deal_kind: "Set deal kind",
  assignment_conflict: "Confirm assignee",
  missing_deal_proof: "Check deal proof",
  missing_knowledge_proof: "Add a source",
  duplicate_step: "Review repeated work",
};
const sourceLabels = [
  ["mail", "Outlook mail"],
  ["calendar", "Outlook calendar"],
  ["calls", "Call capture"],
] as const;
const statuses = { current: "Current", behind: "Behind", unknown: "Unknown" };
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });

function Results({ report }: { report: Report }) {
  const { counts, oldest_pending: oldest, repairs, sources } = report;
  const readings = Object.values(sources);
  const behind = readings.filter((reading) => reading.status === "behind").length;
  const unknown = readings.filter((reading) => reading.status === "unknown").length;
  const captureSummary = [behind || !unknown ? `${behind} behind` : "", unknown ? `${unknown} unknown` : ""]
    .filter(Boolean)
    .join(" · ");
  const metrics = [
    ["Missing client links", counts.missing_links],
    ["Deals missing a kind", counts.incomplete_deals],
    ["Conflicting assignments", counts.conflicting_assignments],
    ["Proof gaps", counts.proof_gaps],
    ["Pending reviews", counts.pending_reviews],
    ["Duplicate effects", counts.duplicate_effects],
    [
      "Suggestion override rate",
      counts.decided ? percent.format(counts.overridden / counts.decided) : "No decisions yet",
    ],
  ];
  return (
    <>
      <div className="knowledge-coverage-block">
        <h3>Work to review</h3>
        {metrics.map(([label, value]) => (
          <div className="knowledge-coverage-line" key={label}>
            <strong>{label}</strong>
            <span>{value}</span>
          </div>
        ))}
        {oldest && (
          <div>
            <a href={oldest.href}>Oldest review · {oldest.label}</a>
            <div>
              {oldest.age_days === 0 ? "Under a day" : `${oldest.age_days} ${oldest.age_days === 1 ? "day" : "days"}`} ·{" "}
              {knowledgeDate(oldest.created_at)}
            </div>
          </div>
        )}
      </div>
      <div className="knowledge-coverage-block">
        <h3>Capture activity · {captureSummary}</h3>
        {sourceLabels.map(([key, label]) => {
          const { status, last_success_at } = sources[key];
          return (
            <div key={key}>
              <div className="knowledge-coverage-line">
                <strong>{label}</strong>
                {status === "current" ? (
                  <span>Current</span>
                ) : (
                  <a href="/settings#sourceHealth" aria-label={`${label} · ${statuses[status]} · Open source settings`}>
                    {statuses[status]}
                  </a>
                )}
              </div>
              {last_success_at && <span>Last recorded {knowledgeDate(last_success_at)}</span>}
            </div>
          );
        })}
      </div>
      {repairs.length > 0 && (
        <div className="knowledge-coverage-block">
          <h3>Repairs</h3>
          {repairs.map((repair) => (
            <div key={`${repair.kind}:${repair.key}`}>
              <a href={repair.href}>
                {repairLabels[repair.kind]} · {repair.label}
              </a>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

type ReadDiagnostics = (signal: AbortSignal) => Promise<unknown>;

function DiagnosticsRead({ read }: { read: ReadDiagnostics }) {
  const [report, setReport] = useState<Report | "failed" | null>(null);
  useEffect(() => {
    if (report) return;
    const controller = new AbortController();
    void read(controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setReport(reportSchema.parse(value, { jitless: true }));
      })
      .catch(() => {
        if (!controller.signal.aborted) setReport("failed");
      });
    return () => controller.abort();
  }, [read, report]);
  if (!report) return <p role="status">Reading practice diagnostics…</p>;
  if (report === "failed") return <p role="status">Practice diagnostics are unavailable.</p>;
  return <Results report={report} />;
}

export function PracticeDiagnostics({ read }: { read: ReadDiagnostics }) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label="Practice diagnostics">
      <button type="button" className="v2-btn v2-btn--secondary" aria-expanded={open} onClick={() => setOpen(!open)}>
        Practice diagnostics
      </button>
      {open && <DiagnosticsRead read={read} />}
    </section>
  );
}
