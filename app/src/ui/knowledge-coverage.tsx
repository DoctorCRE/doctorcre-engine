import { useEffect, useState } from "react";
import { z } from "zod";
import type { KnowledgeCoverage } from "../../../shared/knowledge-coverage.ts";
import { knowledgeDate, words } from "./knowledge-values.tsx";

const count = z.int().nonnegative();

const knowledgeCoverage = z.object({
  day: z.iso.date(),
  topics: z.array(
    z.object({
      topic: z.string(),
      label: z.string(),
      live: count,
      reference: count,
      expired: count,
      unreviewed: count,
    }),
  ),
  branches: z.array(
    z.object({
      deal_kind: z.string(),
      selector: z.string(),
      version: z.int().positive().nullable(),
      steps: count,
      gates: count,
      no_instructions: z.array(z.string()),
      missing_templates: z.array(z.string()),
    }),
  ),
  documents: count,
  email_keys: count,
  incomplete_email: z.array(z.string()),
}) satisfies z.ZodType<KnowledgeCoverage>;

function Gaps({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <details>
      <summary>
        {title} · {items.length}
      </summary>
      <ul>
        {[...new Set(items)].map((label) => (
          <li key={label}>{label}</li>
        ))}
      </ul>
    </details>
  );
}

function CoverageReport({ report }: { report: KnowledgeCoverage }) {
  return (
    <>
      <h2 className="knowledge-group-heading">Shared coverage · {knowledgeDate(report.day)}</h2>
      <section className="knowledge-coverage-block">
        <h3>Workflow playbooks</h3>
        {report.branches.map((branch) => (
          <div key={`${branch.deal_kind}-${branch.selector}`}>
            <div className="knowledge-coverage-line">
              <strong>{words(branch.selector === "standard" ? branch.deal_kind : branch.selector)}</strong>
              {branch.version ? (
                <span>
                  Version {branch.version} · {branch.steps} {branch.steps === 1 ? "step" : "steps"} · {branch.gates}{" "}
                  advisory {branch.gates === 1 ? "gate" : "gates"}
                </span>
              ) : (
                <span className="v2-tag" data-status="warn">
                  No live workflow
                </span>
              )}
            </div>
            <Gaps title="Steps without instructions" items={branch.no_instructions} />
            <Gaps title="Steps with unavailable templates" items={branch.missing_templates} />
          </div>
        ))}
        <h3>Templates</h3>
        <div>
          {report.documents} active document templates · {report.email_keys} email templates
        </div>
        <Gaps title="Email templates missing a trigger, variant, subject or body" items={report.incomplete_email} />
      </section>
      <section className="knowledge-coverage-block">
        <h3>Shared revisions by topic</h3>
        <p>Live revisions have current approval and accessible evidence. Unreviewed includes drafts and proposals.</p>
        {report.topics.map((row) => (
          <div key={row.topic}>
            <div className="knowledge-coverage-line">
              <strong>{row.label}</strong>
              {row.live ? (
                <span>{row.live} live</span>
              ) : (
                <span className="v2-tag" data-status="warn">
                  No live guidance
                </span>
              )}
            </div>
            <span>
              {row.reference} reference · {row.expired} expired · {row.unreviewed} unreviewed
            </span>
          </div>
        ))}
      </section>
    </>
  );
}

export function Coverage({ client }: { client: { getKnowledgeCoverage: () => Promise<unknown> } }) {
  const [report, setReport] = useState<KnowledgeCoverage | "failed" | null>(null);
  useEffect(() => {
    if (report) return;
    let active = true;
    void client.getKnowledgeCoverage().then(
      (value) => {
        const parsed = knowledgeCoverage.safeParse(value, { jitless: true });
        if (active) setReport(parsed.success ? parsed.data : "failed");
      },
      () => {
        if (active) setReport("failed");
      },
    );
    return () => {
      active = false;
    };
  }, [client, report]);
  return (
    <section className="knowledge-rows" aria-label="Shared coverage">
      {!report ? (
        <p role="status">Reading shared coverage…</p>
      ) : report === "failed" ? (
        <p role="status">
          Shared coverage is unavailable.{" "}
          <button type="button" className="v2-btn v2-btn--secondary" onClick={() => setReport(null)}>
            Try again
          </button>
        </p>
      ) : (
        <CoverageReport report={report} />
      )}
    </section>
  );
}
