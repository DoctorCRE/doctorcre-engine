import { useEffect, useRef, useState } from "react";
import type { CommandBase, Fact } from "../../../../shared/relationships-core-wire.ts";
import type { ContactEvidence } from "../../../../shared/relationships-record-wire.ts";
import type { BriefLine, RefBody, SavedOutcome } from "../../../../shared/relationships-ref-wire.ts";
import { businessDay } from "../js/business-date.ts";
import type { RelationshipsClient } from "./evidence-pane.tsx";
import { type Rows, SaveNotes, type useSave } from "./handoff-parts.tsx";
import type { FactProps } from "./intro-options.tsx";
import { counted, day, Facts, refusedAs } from "./page-parts.tsx";

const HEADING = "rmapBrief";
const MILESTONES = { opened: "opening", closed: "closing" } as const;
const CONTACTS = { email: "email", call: "call", meeting: "meeting" } as const;
const DIRECTIONS = { from_us: "from us", from_them: "from them", together: "together" } as const;

const sentenceOf = (outcome: SavedOutcome) =>
  outcome.kind === "thanked"
    ? `Thanked for ${outcome.deal.name} ${MILESTONES[outcome.milestone]}`
    : `${outcome.kind === "interested" ? "Interested in" : "Not now on"} ${outcome.about.name}`;
export const outcomeFact = (outcome: SavedOutcome): Fact => ({
  id: `outcome:${outcome.id}`,
  text: sentenceOf(outcome),
  on: outcome.happened_on,
  precision: "day",
  trust: "recorded",
  partner: outcome.partner,
});
const contactFact = ({ id, kind, on, direction, partner, count }: ContactEvidence): Fact => ({
  id,
  text: `Last contact: ${CONTACTS[kind]} ${DIRECTIONS[direction]}, ${counted(count, "contact")} on record`,
  on,
  precision: "day",
  trust: "observed",
  partner,
});

type Known = { id: string; version: string; body: RefBody };
/** What a partner may have saved first. */
const savedRows = ({ body: { outcomes, source } }: Known): Rows => ({
  "Latest outcome": outcomes[0] ? `${sentenceOf(outcomes[0])}, ${day(outcomes[0].happened_on)}` : "None saved",
  "Off the system": source.off_system ? "Yes" : "No",
});

/**
 * One save at a time, against the facts on screen, which keep up with every refresh.
 * Sending the same save again keeps its key, so it can only land once.
 */
function usePageSave(facts: Known, refresh: () => Promise<unknown>) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<ReturnType<typeof useSave<Known>>["failed"]>(null);
  const attempt = useRef({ wanted: "", key: "" });
  const save = async <Body extends { version: string }>(
    body: Body,
    send: (command: Body & CommandBase) => Promise<unknown>,
  ) => {
    if (busy) return;
    const wanted = JSON.stringify(body);
    if (attempt.current.wanted !== wanted) attempt.current = { wanted, key: crypto.randomUUID() };
    setBusy(true);
    setFailed(null);
    try {
      await send({ ...body, idempotency_key: attempt.current.key });
    } catch (error) {
      setFailed({
        message: error instanceof Error ? error.message : String(error),
        code: refusedAs(error),
        from: facts,
      });
    }
    await refresh();
    setBusy(false);
  };
  return { facts, busy, failed, save };
}

function Line({
  line: { kind, text, fact, chips },
  off,
  onChip,
  ...facts
}: { line: BriefLine; off: boolean; onChip: (chip: BriefLine["chips"][number]) => void } & FactProps) {
  const line = `brief-${kind}`;
  return (
    <li>
      <p id={line}>{text}</p>
      <Facts facts={[fact]} place={line} {...facts} />
      {chips.length > 0 && (
        <fieldset className="rmap-chips" aria-describedby={line}>
          <legend>After the call</legend>
          {chips.map((chip) => (
            <button
              key={chip.label}
              type="button"
              className="v2-btn v2-btn--secondary"
              disabled={off}
              onClick={() => onChip(chip)}
            >
              {chip.label}
            </button>
          ))}
        </fieldset>
      )}
    </li>
  );
}

/** What to say before a call, and what a partner can save after it. */
export function CallBrief({
  api,
  body,
  off,
  refresh,
  ...facts
}: { api: RelationshipsClient; body: RefBody; off: string | null; refresh: () => Promise<unknown> } & FactProps) {
  const { source, brief, contact, outcome_version, off_system_version } = body;
  const saving = usePageSave({ id: source.id, version: outcome_version, body }, refresh);
  const { busy, save } = saving;
  const heading = useRef<HTMLHeadingElement>(null);
  const savedFrom = useRef(outcome_version);
  // A saved line goes away with its chips, so focus moves to what is left.
  useEffect(() => {
    if (savedFrom.current === outcome_version) return;
    savedFrom.current = outcome_version;
    if (document.activeElement === document.body) heading.current?.focus({ preventScroll: true });
  }, [outcome_version]);
  const saves = off_system_version !== null || brief.lines.some(({ chips }) => chips.length > 0);
  return (
    <section aria-labelledby={HEADING} aria-busy={busy}>
      <h3 id={HEADING} ref={heading} tabIndex={-1}>
        Before the call
      </h3>
      {brief.off_system ? (
        <p>Off the system</p>
      ) : contact ? (
        <Facts facts={[contactFact(contact)]} place="contact" {...facts} />
      ) : (
        <p>No shared contact on record</p>
      )}
      {brief.lines.length > 0 ? (
        <ul className="rmap-brief">
          {brief.lines.map((line) => (
            <Line
              key={line.kind}
              line={line}
              off={off !== null}
              onChip={({ outcome }) =>
                void save(
                  { ...outcome, party_id: source.id, happened_on: businessDay(), version: outcome_version },
                  api.saveOutcome,
                )
              }
              {...facts}
            />
          ))}
        </ul>
      ) : (
        <p>Nothing on record to bring up.</p>
      )}
      {off_system_version !== null && (
        <label className="rmap-choice">
          <input
            type="checkbox"
            checked={source.off_system}
            disabled={off !== null}
            onChange={() =>
              void save(
                { party_id: source.id, off_system: !source.off_system, version: off_system_version },
                api.saveOffSystem,
              )
            }
          />
          <span>
            Off the system
            <small>We keep in touch outside recorded calls and email.</small>
          </span>
        </label>
      )}
      <p role="status" className="rmap-counts">
        {busy && "Saving…"}
      </p>
      <SaveNotes saving={saving} rowsOf={savedRows} off={saves ? off : null} refresh={refresh} />
    </section>
  );
}
