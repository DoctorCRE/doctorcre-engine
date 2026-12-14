import { useMemo, useState } from "react";
import {
  buildClientSummary,
  buildCoachingNotes,
  buildCounterDraft,
  buildNegotiationGrid,
  CLAUSE_STATUS_LABELS,
  citePosition,
  formatExpiry,
  formatNegotiationTerm,
  type ModeledTerms,
  type NegotiationRound,
  POSITION_LABELS,
  type PositionState,
} from "../../../shared/negotiation.ts";
import { centralToday } from "./central-time.ts";
import type { FiledOfferRound, OfferScenarioInputs } from "./offer-rounds.ts";

const STATES: readonly PositionState[] = ["quoted", "countered", "modeled", "agreed"];
const OUTPUTS = [
  { key: "client", label: "Client summary", note: "Safe to share with the client. Covers this property only." },
  { key: "counter", label: "Counter draft", note: "Unsent draft for the other side. Covers this property only." },
  { key: "coaching", label: "Partner coaching", note: "Internal. Never send. Includes other active properties." },
] as const;
type Output = (typeof OUTPUTS)[number]["key"];

export function modeledFromScenario(offer: FiledOfferRound, inputs: OfferScenarioInputs): ModeledTerms {
  return {
    offer_id: offer.id,
    rent_per_sf_yr: inputs.rent_per_sf_yr,
    nnn_per_sf_yr: inputs.nnn_per_sf_yr,
    term_months: inputs.term_months,
    ti_per_sf: inputs.ti_per_sf,
    free_rent_months: inputs.free_rent_months,
    escalation_pct: inputs.escalation_pct,
  };
}

export function NegotiationBrief({
  offers,
  propertyLabels,
  documentNames,
  modeled,
}: {
  offers: readonly NegotiationRound[];
  propertyLabels: ReadonlyMap<string, string>;
  documentNames: ReadonlyMap<string, string>;
  modeled: ModeledTerms | null;
}) {
  const grid = useMemo(
    () => buildNegotiationGrid({ rounds: offers, modeled, propertyLabels, today: centralToday(new Date()) }),
    [offers, modeled, propertyLabels],
  );
  const [focusId, setFocusId] = useState<string | null>(null);
  const [output, setOutput] = useState<Output>("client");
  const [copied, setCopied] = useState<{ text: string; message: string } | null>(null);
  const property = grid.properties.find((candidate) => candidate.propertyId === focusId) ?? grid.properties[0];
  if (!property) return null;
  const states = STATES.filter((state) => property.positions[state]);
  const draft = buildCounterDraft(property);
  const text = {
    client: buildClientSummary(property),
    counter: draft && `Subject: ${draft.subject}\n\n${draft.body}`,
    coaching: buildCoachingNotes(grid, property.propertyId),
  }[output];
  const chosen = OUTPUTS.find(({ key }) => key === output);
  // Each text names its own property, so a confirmation shows only while the same text is on screen.
  const status = copied?.text === text ? copied.message : "";

  async function copy(copiedText: string) {
    try {
      await navigator.clipboard.writeText(copiedText);
      setCopied({ text: copiedText, message: `${chosen?.label} copied.` });
    } catch {
      setCopied({ text: copiedText, message: "Copy it from the box." });
    }
  }

  return (
    <section className="offer-property-group" aria-label="Negotiation grid">
      <div className="offer-counter-head">
        <div>
          <h3>Negotiation grid</h3>
          <p>Latest filed positions by exact round. Joe or Dell decides; nothing is chosen automatically.</p>
        </div>
        {grid.properties.length > 1 && (
          <div className="offer-handoff-actions">
            {grid.properties.map((candidate) => (
              <button
                key={candidate.propertyId}
                className="btn"
                type="button"
                aria-pressed={candidate === property}
                onClick={() => setFocusId(candidate.propertyId)}
              >
                {candidate.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="offer-estimate-scroll">
        <table className="offer-estimate-table" data-negotiation-property={property.propertyId}>
          <thead>
            <tr>
              <th scope="col">Term</th>
              {states.map((state) => {
                const position = property.positions[state];
                return (
                  <th scope="col" key={state} data-position={state}>
                    {POSITION_LABELS[state]}
                    {position && <span className="offer-missing-hint">{citePosition(position, documentNames)}</span>}
                  </th>
                );
              })}
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {property.economics.map((row) => (
              <tr key={row.term} data-term={row.term}>
                <th scope="row">{row.label}</th>
                {states.map((state) => (
                  <td key={state}>
                    {row.values[state] === null ? "—" : formatNegotiationTerm(row.term, row.values[state])}
                  </td>
                ))}
                <td />
              </tr>
            ))}
            {property.clauses.map((row) => (
              <tr key={row.topic} data-clause={row.topic} data-clause-status={row.status}>
                <th scope="row">
                  {row.label}
                  {row.protection && <span className="offer-missing-hint">Protection</span>}
                </th>
                {states.map((state) => (
                  <td key={state}>{state === "modeled" ? "—" : (row.values[state] ?? "—")}</td>
                ))}
                <td>{CLAUSE_STATUS_LABELS[row.status]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="offer-round-meta">
        {property.nextExpiry
          ? `Next expiry: ${formatExpiry(property.nextExpiry.on)} (Round ${property.nextExpiry.round}, ${POSITION_LABELS[property.nextExpiry.state].toLowerCase()})`
          : "No upcoming expiry."}
      </p>
      {property.history.length > 0 && (
        <ul className="offer-round-meta" aria-label="Earlier rounds">
          {property.history.map((entry) => (
            <li key={entry.round}>
              Round {entry.round} ({POSITION_LABELS[entry.state].toLowerCase()}): {entry.reason}
            </li>
          ))}
        </ul>
      )}

      <div className="offer-handoff-actions">
        {OUTPUTS.map(({ key, label }) => (
          <button
            key={key}
            className="btn"
            type="button"
            aria-pressed={output === key}
            onClick={() => setOutput(key)}
          >
            {label}
          </button>
        ))}
      </div>
      <section className="offer-draft-preview" aria-label={chosen?.label} data-brief={output}>
        <p>{chosen?.note}</p>
        {text === null ? (
          <p>No counter proposal is ready. Try terms from their latest quote or our latest counter to model one.</p>
        ) : (
          <>
            <pre>{text}</pre>
            <div className="offer-handoff-actions">
              <button className="btn" type="button" onClick={() => void copy(text)}>
                Copy {chosen?.label.toLowerCase()}
              </button>
              {status && (
                <span className="offer-handoff-status" role="status">
                  {status}
                </span>
              )}
            </div>
          </>
        )}
      </section>
    </section>
  );
}
