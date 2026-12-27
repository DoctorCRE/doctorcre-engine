import { type ReactNode, useState } from "react";
import type { Decision, EvidenceId, PartyRole } from "../../../../shared/relationships-core-wire.ts";
import type { RefBody, SourceKind } from "../../../../shared/relationships-ref-wire.ts";
import { CallBrief, outcomeFact } from "./brief.tsx";
import { EvidenceDetail, type RelationshipsClient } from "./evidence-pane.tsx";
import type { FactProps } from "./intro-options.tsx";
import { Facts, firmOf, HEADLINE, KINDS, Sheet, useWide } from "./page-parts.tsx";
import { standingOf } from "./rail-sources.tsx";
import { Lineage } from "./ref-lineage.tsx";
import { Strip } from "./ref-strip.tsx";

const RECORDS: Readonly<Record<PartyRole, string>> = {
  vendor: "/vendors?record=",
  client: "/clients?record=",
  lead: "/leads/",
};

function Counts({ counts: { offered, chosen, referred, to_confirm } }: Pick<RefBody["source"], "counts">) {
  if (!offered && !chosen && !referred && !to_confirm) return null;
  return (
    <dl className="rmap-figures">
      {offered > 0 && (
        <div>
          <dt>Offered</dt>
          <dd>{offered}</dd>
        </div>
      )}
      {chosen > 0 && (
        <div>
          <dt>Chosen</dt>
          <dd>{chosen}</dd>
        </div>
      )}
      {referred > 0 && (
        <div>
          <dt>Referred</dt>
          <dd>{referred}</dd>
        </div>
      )}
      {to_confirm > 0 && (
        <div>
          <dt>To confirm</dt>
          <dd>{to_confirm}</dd>
        </div>
      )}
    </dl>
  );
}

/** One source: what to say next, what moved between us, and where their deals led. */
export function RefDecision({
  api,
  kind,
  decision,
  off,
  notice,
  back,
  refresh,
}: {
  api: RelationshipsClient;
  kind: SourceKind;
  decision: Decision<RefBody>;
  off: string | null;
  notice: ReactNode;
  back: ReactNode;
  refresh: () => Promise<unknown>;
}) {
  const [fact, setFact] = useState<EvidenceId | null>(null);
  const docked = useWide();
  const { body } = decision;
  const { source, contact, outcomes } = body;
  const facts: FactProps = { chosen: fact, onFact: setFact };
  // The brief already shows the last contact, or that they are off the system.
  const known = decision.facts.filter(({ id }) => id !== contact?.id);
  const evidence = fact && <EvidenceDetail api={api} id={fact} off={off} correct={() => null} />;
  return (
    <>
      <section className="rmap-decision" id="rmapDecision" aria-labelledby={HEADLINE}>
        {back}
        {notice}
        <p className="rmap-subject">
          {kind === "contact" ? (
            <span data-record={`party:${source.id}`}>{source.name}</span>
          ) : (
            <a href={`${RECORDS[kind]}${source.id}`} data-record={`party:${source.id}`}>
              {source.name}
            </a>
          )}
          <span>{KINDS[kind]}</span>
          <span>{firmOf(source)}</span>
          {standingOf(source).map((part) => (
            <span key={part}>{part}</span>
          ))}
        </p>
        <h2 id={HEADLINE} tabIndex={-1}>
          {decision.headline}
        </h2>
        <p>{decision.reason}</p>
        {decision.limit && <p className="rmap-limit">{decision.limit}</p>}
        <Counts counts={source.counts} />
        <CallBrief api={api} body={body} off={off} refresh={refresh} {...facts} />
        <section aria-labelledby="rmapMonths">
          <h3 id="rmapMonths">Last 24 months</h3>
          <Strip months={body.strip} />
        </section>
        <section aria-labelledby="rmapLineage">
          <h3 id="rmapLineage">Where their referrals led</h3>
          <Lineage lineage={body.lineage} />
        </section>
        {outcomes.length > 0 && (
          <section aria-labelledby="rmapOutcomes">
            <h3 id="rmapOutcomes">Saved after calls</h3>
            <Facts facts={outcomes.map(outcomeFact)} place="outcomes" {...facts} />
          </section>
        )}
        {known.length > 0 && (
          <section aria-labelledby="rmapFacts">
            <h3 id="rmapFacts">What we know</h3>
            <Facts facts={known} place="decision" {...facts} />
          </section>
        )}
      </section>
      {docked && fact && (
        <aside className="rmap-evidence" id="rmapEvidence" aria-label="Evidence">
          <h2>Evidence</h2>
          {evidence}
        </aside>
      )}
      {!docked && fact && (
        <Sheet title="Evidence" onClose={() => setFact(null)}>
          {evidence}
        </Sheet>
      )}
    </>
  );
}
