import { type ReactNode, useState } from "react";
import type {
  Action,
  Decision,
  EvidenceId,
  Exclusions,
  PartySubject,
} from "../../../../shared/relationships-core-wire.ts";
import type { IntroBody } from "../../../../shared/relationships-intro-wire.ts";
import { EvidenceDetail, type RelationshipsClient } from "./evidence-pane.tsx";
import {
  connectorsOf,
  type FactProps,
  type Handing,
  openIn,
  PeopleToAsk,
  Routes,
  StillOpen,
} from "./intro-options.tsx";
import { LeftOut, WhoElse } from "./intro-who-else.tsx";
import { Block, Facts, firmOf, HEADLINE, PARTNERS, Sheet, useWide } from "./page-parts.tsx";
import { firmLine, KINDS } from "./rail-targets.tsx";

const WAYS = "rmapWays";
type Kind = PartySubject["context"];
const RECORDS: Readonly<Record<Kind, string>> = {
  lead: "/leads/",
  client: "/clients?record=",
  vendor: "/vendors?record=",
};

function Subject({ kind, target }: { kind: Kind; target: IntroBody["target"] }) {
  return (
    <p className="rmap-subject">
      <a href={`${RECORDS[kind]}${target.id}`}>{target.name}</a>
      <span>{KINDS[kind]}</span>
      <span>{firmOf(target)}</span>
      <span>{target.owner ? `Owner ${PARTNERS[target.owner]}` : "No owner"}</span>
    </p>
  );
}

const NoWayIn = ({ kind, target }: { kind: Kind; target: IntroBody["target"] }) => (
  <Block state="empty" title="No way in recorded">
    <p>
      <strong>Who advises this practice?</strong> Add their accountant, lawyer or lender to the record, then look here
      again.
    </p>
    <a className="v2-btn v2-btn--secondary" href={`${RECORDS[kind]}${target.id}`}>
      Open {target.name}
    </a>
  </Block>
);

/** The correction this page can open for one piece of evidence. */
function correction(body: IntroBody, fact: EvidenceId, onHandoff: Handing["onHandoff"], onReview: () => void) {
  return ({ command }: Action) => {
    if (command === "review") return onReview;
    const asks = [...body.open_asks, ...connectorsOf(body).flatMap(({ open_ask }) => open_ask ?? [])];
    const ask = command === "ask-response" && asks.find(({ id }) => fact === `ask:${id}`);
    if (ask) return () => onHandoff({ kind: "answer", ask });
    const permission =
      command === "name-permission-end" && body.permissions.find(({ id }) => fact === `permission:${id}`);
    return permission ? () => onHandoff({ kind: "permission", permission }) : null;
  };
}

export function IntroDecision({
  api,
  kind,
  decision,
  full,
  excluded,
  off,
  notice,
  busy,
  back,
  onExclude,
  onHandoff,
  onReview,
}: {
  api: RelationshipsClient;
  kind: Kind;
  decision: Decision<IntroBody>;
  /** The same target with nobody left out. It names who is left out. */
  full: Decision<IntroBody> | undefined;
  excluded: Exclusions;
  notice: ReactNode;
  busy: boolean;
  back: ReactNode;
  onExclude: (next: Exclusions) => void;
  onReview: () => void;
} & Handing) {
  const [fact, setFact] = useState<EvidenceId | null>(null);
  const [all, setAll] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const docked = useWide();
  const { body } = decision;
  const { target, firms, shown, rest, someone_to_ask } = body;
  const routes = all ? [...shown, ...rest] : shown;
  const narrowed = excluded.people.length + excluded.firms.length > 0;
  const people = full ? connectorsOf(full.body) : [];
  const onScreen = openIn(routes, someone_to_ask);
  const elsewhere = ({ id }: { id: string }) => !onScreen.has(id);
  // The row and its button go away, so focus moves to the list that changed.
  const leaveOut = (id: string) => {
    onExclude({ ...excluded, people: [...excluded.people, id] });
    document.getElementById(WAYS)?.focus({ preventScroll: true });
  };
  const facts: FactProps = { chosen: fact, onFact: setFact };
  const list = { target, onLeaveOut: leaveOut, off, onHandoff, ...facts };
  const evidence = fact && (
    <EvidenceDetail api={api} id={fact} off={off} correct={correction(body, fact, onHandoff, onReview)} />
  );
  return (
    <>
      <section className="rmap-decision" id="rmapDecision" aria-labelledby={HEADLINE} aria-busy={busy}>
        {back}
        {notice}
        <Subject kind={kind} target={target} />
        <h2 id={HEADLINE} tabIndex={-1}>
          {decision.headline}
        </h2>
        <p>{decision.reason}</p>
        {decision.limit && <p className="rmap-limit">{decision.limit}</p>}
        {off && !busy && (
          <p id="rmapBlocked" className="rmap-counts">
            {off}
          </p>
        )}
        {decision.facts.length > 0 && (
          <section aria-labelledby="rmapFacts">
            <h3 id="rmapFacts">What we know</h3>
            <Facts facts={decision.facts} place="decision" {...facts} />
          </section>
        )}
        <StillOpen
          asks={body.open_asks.filter(elsewhere)}
          permissions={body.permissions.filter(elsewhere)}
          off={off}
          onHandoff={onHandoff}
          {...facts}
        />
        <section aria-labelledby={WAYS}>
          <header>
            <h3 id={WAYS} tabIndex={-1}>
              Ways in
            </h3>
            {people.length > 0 && (
              <button
                type="button"
                id="whoElse"
                className="v2-btn v2-btn--quiet"
                aria-expanded={choosing}
                aria-controls="rmapWhoElse"
                onClick={() => setChoosing(!choosing)}
              >
                Who else?
              </button>
            )}
          </header>
          <LeftOut people={people} excluded={excluded} onExclude={onExclude} />
          <p role="status" className="rmap-counts">
            {firmLine(firms)}
          </p>
          {choosing && <WhoElse people={people} excluded={excluded} onExclude={onExclude} />}
          {shown.length > 0 ? (
            <Routes options={routes} {...list} />
          ) : narrowed && full && full.body.shown.length > 0 ? (
            <p>Nobody is left once those are out. Restore one to compare again.</p>
          ) : (
            <NoWayIn kind={kind} target={target} />
          )}
          {rest.length > 0 && (
            <button
              type="button"
              id="allRoutes"
              className="v2-btn v2-btn--quiet"
              aria-expanded={all}
              onClick={() => setAll(!all)}
            >
              {all ? "Show fewer" : `Show ${rest.length} more`}
            </button>
          )}
        </section>
        {someone_to_ask.length > 0 && (
          <section aria-labelledby="rmapToAsk">
            <h3 id="rmapToAsk">
              Someone to ask <span className="v2-count">{someone_to_ask.length}</span>
            </h3>
            <p>Named on a deal with {target.name}. That is not a way in until they say they know them.</p>
            <PeopleToAsk people={someone_to_ask} {...list} />
          </section>
        )}
      </section>
      {docked && (
        <aside className="rmap-evidence" id="rmapEvidence" aria-label="Evidence">
          <h2>Evidence</h2>
          {evidence ?? <p>Choose a fact to see where it came from.</p>}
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
