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
import {
  buildVisualComparison,
  type FiledOfferRound,
  type OfferScenarioInputs,
  type PropertyOfferGroup,
  parseOtherTermsBullets,
  stripInternalTags,
} from "./offer-rounds.ts";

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

export function VisualComparisonStrip({ groups }: { groups: readonly PropertyOfferGroup[] }) {
  const [focusPropertyId, setFocusPropertyId] = useState<string | null>(null);
  const effectiveFocus =
    groups.length === 1
      ? (groups[0]?.propertyId ?? null)
      : groups.some((group) => group.propertyId === focusPropertyId)
        ? focusPropertyId
        : null;
  const cards = useMemo(() => buildVisualComparison(groups, effectiveFocus), [groups, effectiveFocus]);
  const showPropertyPrefix = groups.length > 1 && effectiveFocus === null;
  if (!groups.length) return null;

  return (
    <section className="offer-visual-comparison" aria-label="Visual comparison">
      <div className="offer-visual-head">
        <h3>Visual comparison</h3>
        {groups.length > 1 && (
          <fieldset className="offer-visual-filters">
            <legend className="sr-only">Filter visual comparison by property</legend>
            <button
              className="btn btn-quiet"
              type="button"
              aria-pressed={effectiveFocus === null}
              onClick={() => setFocusPropertyId(null)}
            >
              All properties
            </button>
            {groups.map((group) => (
              <button
                key={group.propertyId}
                className="btn btn-quiet"
                type="button"
                aria-pressed={effectiveFocus === group.propertyId}
                onClick={() => setFocusPropertyId(group.propertyId)}
              >
                {group.propertyLabel}
              </button>
            ))}
          </fieldset>
        )}
      </div>

      <div className="offer-visual-grid">
        {cards.map((card) => (
          <article className="offer-visual-card" key={card.key} data-visual-metric={card.key}>
            <header className="offer-visual-card-head">
              <span className="offer-visual-label">{card.label}</span>
              <span className="offer-visual-unit">{card.unitHint}</span>
            </header>
            <div className="offer-visual-headline">
              <strong className="offer-visual-figure">{card.latestValue}</strong>
              {card.delta && (
                <span className="offer-visual-delta" data-delta-direction={card.delta.direction}>
                  {card.delta.summary}
                </span>
              )}
            </div>
            {card.bars.length > 0 ? (
              <ol className="offer-visual-bars">
                {card.bars.map((bar) => (
                  <li
                    className="offer-visual-bar-row"
                    key={bar.offerId}
                    data-visual-bar={bar.offerId}
                    data-latest={bar.isLatest ? "true" : "false"}
                  >
                    <span
                      className="offer-visual-bar-label"
                      title={showPropertyPrefix ? `Round ${bar.round} · ${bar.propertyLabel}` : `Round ${bar.round}`}
                    >
                      {showPropertyPrefix ? `R${bar.round} · ${bar.propertyLabel}` : `R${bar.round}`}
                    </span>
                    <span className="offer-visual-bar-track" aria-hidden="true">
                      <span className="offer-visual-bar-fill" style={{ width: `${bar.widthPct}%` }} />
                    </span>
                    <span className="offer-visual-bar-value">{bar.formatted}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="offer-round-meta">Not stated across filed rounds.</p>
            )}
          </article>
        ))}
      </div>
    </section>
  );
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
  const sanitizedOffers = useMemo(
    () =>
      offers.map((offer) => {
        if (!offer.other_terms) return offer;
        const bullets = parseOtherTermsBullets(offer.other_terms);
        const cleaned = bullets.length
          ? bullets.map((bullet) => (bullet.label ? `${bullet.label}: ${bullet.text}` : bullet.text)).join("; ")
          : stripInternalTags(offer.other_terms);
        return cleaned === offer.other_terms ? offer : { ...offer, other_terms: cleaned || null };
      }),
    [offers],
  );
  const grid = useMemo(
    () => buildNegotiationGrid({ rounds: sanitizedOffers, modeled, propertyLabels, today: centralToday(new Date()) }),
    [sanitizedOffers, modeled, propertyLabels],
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
          <button key={key} className="btn" type="button" aria-pressed={output === key} onClick={() => setOutput(key)}>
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
