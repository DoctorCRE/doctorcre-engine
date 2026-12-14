import { useState } from "react";
import type { LeadSops } from "../../../../shared/lead-management-wire.ts";
import { type LeadClient, useLeadRead } from "./client.ts";
import { OfficeVisits, officeVisitsHref } from "./walkin-view.tsx";

function Playbook({ sop, mode }: { sop: LeadSops["sops"][number]; mode: string }) {
  const [path, setPath] = useState([sop.entry_step_id]);
  const step = sop.steps.find((item) => item.id === path.at(-1));
  const advance = (nextId: string) => setPath((current) => [...current, nextId]);
  return (
    <section className="lead-management-card lead-management-form">
      <h3>{sop.title}</h3>
      {sop.id === "walk_in" && (
        <div className="lead-management-actions">
          <a href={officeVisitsHref(mode)} className="v2-btn v2-btn--secondary office-visits-link">
            Plan office visits
          </a>
        </div>
      )}
      <div aria-live="polite">
        {!step && <p role="alert">This playbook step is unavailable.</p>}
        {step?.kind === "decision" && (
          <>
            <h4>{step.question}</h4>
            <div className="lead-management-actions">
              {step.choices.map((choice) => (
                <button
                  type="button"
                  className="v2-btn v2-btn--secondary"
                  key={choice.label}
                  onClick={() => advance(choice.next_step_id)}
                >
                  {choice.label}
                </button>
              ))}
            </div>
          </>
        )}
        {step?.kind === "instruction" && (
          <>
            <h4>{step.title}</h4>
            {step.instructions.length > 0 && (
              <ul>
                {step.instructions.map((instruction) => (
                  <li key={instruction}>{instruction}</li>
                ))}
              </ul>
            )}
            {step.script && <blockquote className="lead-management-script">{step.script}</blockquote>}
            {step.next_step_id && (
              <button
                type="button"
                className="v2-btn v2-btn--primary"
                onClick={() => {
                  if (step.next_step_id) advance(step.next_step_id);
                }}
              >
                Continue
              </button>
            )}
          </>
        )}
      </div>
      {path.length > 1 && (
        <div className="lead-management-actions">
          <button
            type="button"
            className="v2-btn v2-btn--quiet"
            onClick={() => setPath((previous) => previous.slice(0, -1))}
          >
            Back a step
          </button>
          <button type="button" className="v2-btn v2-btn--quiet" onClick={() => setPath([sop.entry_step_id])}>
            Start again
          </button>
        </div>
      )}
    </section>
  );
}

export function SopsView({ client, visitDay, mode }: { client: LeadClient; visitDay: string | null; mode: string }) {
  if (visitDay !== null) return <OfficeVisits client={client} visitDay={visitDay} mode={mode} />;
  return <Playbooks client={client} mode={mode} />;
}

function Playbooks({ client, mode }: { client: LeadClient; mode: string }) {
  const { state, refresh } = useLeadRead(client.sops);
  if (state.kind === "loading") return <p role="status">Loading playbooks…</p>;
  if (state.kind === "error")
    return (
      <p role="alert">
        {state.message}{" "}
        <button type="button" className="v2-btn v2-btn--secondary" onClick={refresh}>
          Retry
        </button>
      </p>
    );
  return state.data.sops.length ? (
    <div className="lead-management-stack">
      {state.data.sops.map((sop) => (
        <Playbook key={sop.id} sop={sop} mode={mode} />
      ))}
    </div>
  ) : (
    <p>No playbooks are available.</p>
  );
}
