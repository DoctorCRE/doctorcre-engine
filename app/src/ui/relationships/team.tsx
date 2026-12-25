import { type MouseEvent, type ReactNode, useState } from "react";
import type {
  Action,
  Command,
  Decision,
  EvidenceId,
  Exclusions,
  Named,
} from "../../../../shared/relationships-core-wire.ts";
import type { Candidate, Candidates, SeatRow, TeamBody } from "../../../../shared/relationships-team-wire.ts";
import { icon } from "../primitives/index.ts";
import { EvidenceDetail, type RelationshipsClient } from "./evidence-pane.tsx";
import {
  counted,
  day,
  dueOf,
  everyone,
  Facts,
  firmOf,
  HEADLINE,
  marketOf,
  PARTNERS,
  SERVICES,
  Sheet,
  useWide,
} from "./page-parts.tsx";
import { SeatLink, seatKey } from "./rail.tsx";
import { AnswerSheet, ChoiceSheet, OfferSheet, type SeatSheet, WhoElseSheet } from "./team-sheets.tsx";

const SHEETS = { "seat-answer": AnswerSheet, "seat-offer": OfferSheet, "seat-choice": ChoiceSheet } as const;
const opensSheet = (command: Command): command is SeatSheet => command in SHEETS;
const recordHref = (page: "clients" | "vendors", { id }: Named) => `/${page}?record=${id}`;
const CANDIDATES = "rmapCandidates";
const listOf = new Intl.ListFormat("en-US", { type: "conjunction" });

type FactProps = { chosen: EvidenceId | null; onFact: (id: EvidenceId) => void };

function Subject({ seat }: { seat: SeatRow }) {
  return (
    <p className="rmap-subject">
      <a href={`/deals?deal=${seat.deal.id}`} data-record={`deal:${seat.deal.id}`}>
        {seat.deal.name}
      </a>
      <span>{SERVICES[seat.service]}</span>
      {seat.client ? (
        <a href={recordHref("clients", seat.client)} data-record={`party:${seat.client.id}`}>
          {seat.client.name}
        </a>
      ) : (
        <span>client unknown</span>
      )}
      <span>{marketOf(seat)}</span>
      <span>{dueOf(seat)}</span>
      {seat.steps > 1 && <span>{counted(seat.steps, "plan step")}</span>}
      {seat.owner && <span>{PARTNERS[seat.owner]}</span>}
    </p>
  );
}

function Actions({
  actions,
  dealId,
  off,
  onOpen,
}: {
  actions: Action[];
  dealId: string | undefined;
  off: string | null;
  onOpen: (sheet: SeatSheet) => void;
}) {
  const reasons = new Set(actions.flatMap(({ blocked }) => blocked ?? off ?? []));
  const first = actions.find(({ blocked }) => !blocked);
  return (
    <div className="rmap-actions">
      {actions.map((action) => {
        const { command, label, blocked } = action;
        const kind = `v2-btn ${action === first ? "v2-btn--primary" : "v2-btn--secondary"}`;
        if (!opensSheet(command))
          return (
            <a key={command} className={kind} href={`/deals?deal=${dealId}`}>
              {label}
            </a>
          );
        return (
          <button
            key={command}
            id={`open-${command}`}
            type="button"
            className={kind}
            disabled={Boolean(blocked ?? off)}
            aria-describedby={blocked || off ? "rmapBlocked" : undefined}
            onClick={() => onOpen(command)}
          >
            {label}
          </button>
        );
      })}
      {reasons.size > 0 && <p id="rmapBlocked">{[...reasons].join(" ")}</p>}
    </div>
  );
}

function CandidateRow({
  candidate,
  onLeaveOut,
  ...facts
}: { candidate: Candidate; onLeaveOut: (id: string) => void } & FactProps) {
  return (
    <li className="rmap-candidate">
      <h4>
        <a href={recordHref("vendors", candidate)}>{candidate.name}</a>
        <small>{firmOf(candidate)}</small>
      </h4>
      <button
        type="button"
        className="v2-btn v2-btn--quiet"
        aria-label={`Leave out ${candidate.name}`}
        onClick={() => onLeaveOut(candidate.id)}
      >
        Leave out
      </button>
      {candidate.missing.length > 0 && <p>Missing: {candidate.missing.join(", ")}</p>}
      <Facts facts={candidate.facts} place={candidate.id} {...facts} />
    </li>
  );
}

/** Two shown names at one firm are one option, not two. */
function sharedFirms(shown: Candidate[]) {
  const firms = new Map<string, { firm: string; people: string[] }>();
  for (const { name, firms: current } of shown) {
    const [firm, ...more] = current;
    if (!firm || more.length) continue;
    firms.set(firm.id, { firm: firm.name, people: [...(firms.get(firm.id)?.people ?? []), name] });
  }
  return [...firms.values()].filter(({ people }) => people.length > 1);
}

function CandidateList({
  candidates,
  narrowed,
  left,
  onWhoElse,
  onLeaveOut,
  ...facts
}: {
  candidates: Candidates;
  narrowed: boolean;
  left: ReactNode;
  onWhoElse: (() => void) | null;
  onLeaveOut: (id: string) => void;
} & FactProps) {
  const [all, setAll] = useState(false);
  const { people, known_firms, uncertain, shown, rest, check_first } = candidates;
  return (
    <>
      <section aria-labelledby={CANDIDATES}>
        <header>
          <h3 id={CANDIDATES} tabIndex={-1}>
            Who can be offered
          </h3>
          {onWhoElse && (
            <button type="button" id="whoElse" className="v2-btn v2-btn--quiet" onClick={onWhoElse}>
              Who else?
            </button>
          )}
        </header>
        {left}
        <p role="status" className="rmap-counts">
          {[
            counted(people, "person", "people"),
            counted(known_firms, "known firm"),
            uncertain > 0 && `${uncertain} with firm uncertain`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {people === 0 && (
          <p>
            {narrowed
              ? "Nobody is left once those are out. Restore one to compare again."
              : check_first.length
                ? "Nobody is ready to offer. Start with Check first below."
                : "No provider on record covers this service here."}
          </p>
        )}
        {sharedFirms(shown).map(({ firm, people: names }) => (
          <p key={firm} className="rmap-shared">
            {listOf.format(names)} are at one firm, {firm}.
          </p>
        ))}
        <ul>
          {[...shown, ...(all ? rest : [])].map((candidate) => (
            <CandidateRow key={candidate.id} candidate={candidate} onLeaveOut={onLeaveOut} {...facts} />
          ))}
        </ul>
        {rest.length > 0 && (
          <button
            type="button"
            id="allCandidates"
            className="v2-btn v2-btn--quiet"
            aria-expanded={all}
            onClick={() => setAll(!all)}
          >
            {all ? "Show first three" : `Show all ${people}`}
          </button>
        )}
      </section>
      {check_first.length > 0 && (
        <section aria-labelledby="rmapCheckFirst">
          <h3 id="rmapCheckFirst">
            Check first <span className="v2-count">{check_first.length}</span>
          </h3>
          <p>These names can’t be offered until the missing facts are on record.</p>
          <ul>
            {check_first.map((candidate) => (
              <CandidateRow key={candidate.id} candidate={candidate} onLeaveOut={onLeaveOut} {...facts} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function LeftOut({
  full,
  excluded,
  onExclude,
}: {
  full: Decision<TeamBody> | undefined;
  excluded: Exclusions;
  onExclude: (next: Exclusions) => void;
}) {
  if (excluded.people.length + excluded.firms.length === 0) return null;
  const known = [...everyone(full?.body.candidates), ...(full?.body.candidates?.check_first ?? [])];
  const names = new Map([...known, ...known.flatMap(({ firms }) => firms)].map(({ id, name }) => [id, name]));
  const chip = (kind: keyof Exclusions, id: string) => {
    const name = names.get(id) ?? (kind === "firms" ? "A firm" : "A person");
    return (
      <span key={id} className="v2-chip">
        {name}
        <button
          type="button"
          aria-label={`Restore ${name}`}
          onClick={() => onExclude({ ...excluded, [kind]: excluded[kind].filter((one) => one !== id) })}
          ref={(node) => {
            if (node && !node.firstChild) node.append(icon("close"));
          }}
        />
      </span>
    );
  };
  return (
    <fieldset className="rmap-left-out">
      <legend>Left out of this comparison</legend>
      {excluded.firms.map((id) => chip("firms", id))}
      {excluded.people.map((id) => chip("people", id))}
      <button type="button" className="v2-btn v2-btn--quiet" onClick={() => onExclude({ people: [], firms: [] })}>
        Restore all
      </button>
    </fieldset>
  );
}

function History({ body }: { body: TeamBody }) {
  return (
    <>
      {body.offers.length > 0 && (
        <section aria-labelledby="rmapOffers">
          <h3 id="rmapOffers">Names offered</h3>
          <ul className="rmap-plain">
            {body.offers.map((offer) => (
              <li key={offer.id}>
                <span>
                  {listOf.format(offer.names.map(({ name, firm }) => (firm ? `${name} (${firm.name})` : name)))}
                </span>
                <small>
                  {day(offer.offered_on)} · {PARTNERS[offer.offered_by]}
                </small>
              </li>
            ))}
          </ul>
        </section>
      )}
      {body.roster.length > 0 && (
        <section aria-labelledby="rmapRoster">
          <h3 id="rmapRoster">On the team</h3>
          <ul className="rmap-plain">
            {body.roster.map((member) => (
              <li key={`${member.id}-${member.role}`}>
                <span>{member.name}</span>
                <small>
                  {member.role_label}
                  {member.firms.length > 0 && ` · ${firmOf(member)}`}
                </small>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export function TeamDecision({
  api,
  decision,
  full,
  excluded,
  off,
  notice,
  busy,
  back,
  hrefOf,
  onSeat,
  onExclude,
  refresh,
}: {
  api: RelationshipsClient;
  decision: Decision<TeamBody>;
  /** The same record with nobody left out. It names who is left out. */
  full: Decision<TeamBody> | undefined;
  excluded: Exclusions;
  off: string | null;
  notice: ReactNode;
  busy: boolean;
  back: ReactNode;
  hrefOf: (seat: SeatRow) => string;
  onSeat: (event: MouseEvent<HTMLAnchorElement>, seat: SeatRow) => void;
  onExclude: (next: Exclusions) => void;
  refresh: () => Promise<unknown>;
}) {
  const [sheet, setSheet] = useState<{ command: SeatSheet; seat: SeatRow } | "who-else" | null>(null);
  const [fact, setFact] = useState<EvidenceId | null>(null);
  const docked = useWide();
  const { body } = decision;
  const { seat, candidates } = body;
  const facts: FactProps = { chosen: fact, onFact: setFact };
  const others = body.seats.filter((one) => !seat || seatKey(one) !== seatKey(seat));
  const openSheet = (command: SeatSheet) => seat && setSheet({ command, seat });
  const close = () => setSheet(null);
  // The row and its button go away, so focus moves to the list that changed.
  const leaveOut = (id: string) => {
    onExclude({ ...excluded, people: [...excluded.people, id] });
    document.getElementById(CANDIDATES)?.focus({ preventScroll: true });
  };
  const drafting = sheet === "who-else" ? null : sheet;
  const SeatForm = drafting && SHEETS[drafting.command];
  const evidence = fact && (
    <EvidenceDetail
      api={api}
      id={fact}
      off={off}
      correct={({ command }) => (opensSheet(command) && seat ? () => openSheet(command) : null)}
    />
  );
  const actions = decision.actions.filter(({ command }) => seat || command === "deal-origin");
  return (
    <>
      <section className="rmap-decision" id="rmapDecision" aria-labelledby={HEADLINE} aria-busy={busy}>
        {back}
        {notice}
        {seat && <Subject seat={seat} />}
        <h2 id={HEADLINE} tabIndex={-1}>
          {decision.headline}
        </h2>
        <p>{decision.reason}</p>
        {decision.limit && <p className="rmap-limit">{decision.limit}</p>}
        <Actions actions={actions} dealId={seat?.deal.id} off={off} onOpen={openSheet} />
        {decision.facts.length > 0 && (
          <section aria-labelledby="rmapFacts">
            <h3 id="rmapFacts">What we know</h3>
            <Facts facts={decision.facts} place="decision" {...facts} />
          </section>
        )}
        {candidates && (
          <CandidateList
            candidates={candidates}
            narrowed={excluded.people.length + excluded.firms.length > 0}
            left={<LeftOut full={full} excluded={excluded} onExclude={onExclude} />}
            onWhoElse={full ? () => setSheet("who-else") : null}
            onLeaveOut={leaveOut}
            {...facts}
          />
        )}
        <History body={body} />
        {others.length > 0 && (
          <section aria-labelledby="rmapOthers">
            <h3 id="rmapOthers">{seat ? "Other seats" : "Seats"}</h3>
            <ul>
              {others.map((one) => (
                <li key={seatKey(one)}>
                  <SeatLink
                    seat={one}
                    id={`other-${seatKey(one)}`}
                    href={hrefOf(one)}
                    current={false}
                    onOpen={(event) => onSeat(event, one)}
                  />
                </li>
              ))}
            </ul>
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
      {SeatForm && drafting && (
        <SeatForm
          api={api}
          decision={decision}
          full={full ?? decision}
          seat={drafting.seat}
          off={off}
          refresh={refresh}
          onClose={close}
        />
      )}
      {sheet === "who-else" && full && (
        <WhoElseSheet full={full} excluded={excluded} onExclude={onExclude} onClose={close} />
      )}
    </>
  );
}
