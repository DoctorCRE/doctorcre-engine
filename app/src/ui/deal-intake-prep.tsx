import { useState } from "react";
import type { IntakeDraft, PlanIntakePrep } from "../../../shared/deals.ts";
import { mailHref } from "./closing-room.tsx";
import { KnowledgeSources, knowledgeDate } from "./knowledge-values.tsx";

const checkLabels = { ready: "Ready", missing: "Missing", verify: "Verify" } as const;
const representationLabels = {
  signed: "Signed",
  awaiting_signature: "Awaiting signature",
  skipped: "Skipped",
  missing: "Missing",
} as const;

function Draft({ title, draft }: { title: string; draft: IntakeDraft }) {
  const [notice, setNotice] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(`Subject: ${draft.subject}\n\n${draft.body}`);
      setNotice("Copied");
    } catch {
      setNotice("Couldn’t copy. Select the text and copy it manually.");
    }
  }
  return (
    <section aria-label={title}>
      <h5>{title}</h5>
      <p>
        To · {draft.to}
        {draft.emails.length ? ` · ${draft.emails.join(", ")}` : ""}
      </p>
      <p>Subject · {draft.subject}</p>
      <textarea readOnly rows={6} value={draft.body} aria-label={title} />
      <p>
        <button type="button" onClick={copy}>
          Copy
        </button>{" "}
        {draft.emails.length ? (
          <a href={mailHref(draft)}>Open in Mail</a>
        ) : (
          <span>No reviewed email on file. Copy only.</span>
        )}{" "}
        <span role="status">{notice}</span>
      </p>
    </section>
  );
}

function Feasibility({ feasibility }: { feasibility: PlanIntakePrep["feasibility"] }) {
  return (
    <>
      <h4>Feasibility</h4>
      {feasibility.verified.length > 0 && (
        <ul aria-label="Verified facts">
          {feasibility.verified.map((fact) => (
            <li key={fact.label}>
              <strong>{fact.label}</strong> · {fact.value} · {fact.source}
            </li>
          ))}
        </ul>
      )}
      {feasibility.unverified.length > 0 && (
        <>
          <h5>Confirm before touring or offering</h5>
          <ol aria-label="Unverified assumptions">
            {feasibility.unverified.map((item) => (
              <li key={item.label}>
                <strong>{item.label}</strong> · {item.question}
              </li>
            ))}
          </ol>
        </>
      )}
    </>
  );
}

function Guidance({ guidance }: { guidance: PlanIntakePrep["guidance"] }) {
  if (!guidance.length) return null;
  return (
    <>
      <h4>Playbook guidance</h4>
      <ul aria-label="Playbook guidance">
        {guidance.map((rule) => (
          <li key={`${rule.step}:${rule.title}`}>
            <strong>
              {rule.step} · {rule.title}
            </strong>
            {rule.freshness.stale && <p>Stale · Review due {knowledgeDate(rule.freshness.due_on)}</p>}
            {rule.notes && <p>{rule.notes}</p>}
            <KnowledgeSources sources={rule.sources} />
          </li>
        ))}
      </ul>
    </>
  );
}

function Team({ team }: { team: PlanIntakePrep["team"] }) {
  return (
    <>
      <h4>Professional team</h4>
      {team.map((member) => (
        <div key={member.role} data-role={member.role}>
          <p>
            <strong>{member.label}</strong> ·{" "}
            {member.on_deal.length
              ? `On the deal: ${member.on_deal.map(({ name, email }) => (email ? `${name} (${email})` : name)).join(", ")}`
              : "Needs an introduction"}{" "}
            · {member.reason}
          </p>
          <Draft title={`${member.label} introduction`} draft={member.introduction} />
        </div>
      ))}
    </>
  );
}

function IntakePrep({ prep }: { prep: PlanIntakePrep }) {
  const { representation, holds, welcome, feasibility, guidance, team, market } = prep;
  return (
    <details className="contract-review intake-prep">
      <summary>
        Intake & team prep
        {holds.length > 0 && <strong> · Hold outreach</strong>}
      </summary>
      {holds.length > 0 && (
        <div role="alert">
          {holds.map((hold) => (
            <p key={hold}>{hold}</p>
          ))}
        </div>
      )}
      <h4>Representation</h4>
      <p data-state={representation.state}>
        <strong>{representationLabels[representation.state]}</strong> · {representation.detail}
      </p>
      <Draft title="Welcome note" draft={welcome} />
      <Feasibility feasibility={feasibility} />
      <Guidance guidance={guidance} />
      <Team team={team} />
      <h4>Market and location</h4>
      <ul>
        {market.map((check) => (
          <li key={check.label} data-state={check.state}>
            <strong>
              {check.label} · {checkLabels[check.state]}
            </strong>{" "}
            {check.detail}
          </li>
        ))}
      </ul>
      <p>Nothing is sent, saved or added to the deal from here. A partner makes each decision by hand.</p>
    </details>
  );
}

/** Renders nothing for plans read before intake prep existed. */
export function IntakePrepSection({ prep }: { prep: PlanIntakePrep | undefined }) {
  return prep ? <IntakePrep prep={prep} /> : null;
}
