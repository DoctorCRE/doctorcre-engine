import { type ReactNode, useRef, useState } from "react";
import type { Decision, Exclusions } from "../../../../shared/relationships-core-wire.ts";
import type { SeatChoiceCommand, SeatRow, TeamBody } from "../../../../shared/relationships-team-wire.ts";
import type { RelationshipsClient } from "./evidence-pane.tsx";
import { Block, everyone, firmOf, Retry, refusedAs, SERVICES, Sheet } from "./page-parts.tsx";
import { seatKey } from "./rail.tsx";

export type SeatSheet = "seat-answer" | "seat-offer" | "seat-choice";
/** What a draft answers. */
type Asked = {
  decision: Decision<TeamBody>;
  /** The same seat with nobody left out. */
  full: Decision<TeamBody>;
  seat: SeatRow;
};
/** `decision` and `full` follow each refresh. `seat` is the one the sheet opened on. */
type SheetProps = Asked & {
  api: RelationshipsClient;
  /** Why nothing can be saved now. */
  off: string | null;
  refresh: () => Promise<unknown>;
  onClose: () => void;
};

type SeatCommand = Omit<SeatChoiceCommand, "provider_party_id">;
type Failure = { message: string; conflict: boolean; asked: Asked };

/**
 * One save at a time. Sending the same save again keeps its key, so it can only land once.
 * A refresh never moves the draft to another version. A version conflict does, once, with the new fact on screen.
 */
function useSave({ decision, full, seat, refresh, onClose }: SheetProps) {
  const [asked, setAsked] = useState<Asked>({ decision, full, seat });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Failure | null>(null);
  const latest = decision.body.seat;
  const { version } = asked.decision;
  const refused = failed?.conflict && failed.asked.decision.version === version;
  if (refused && decision !== asked.decision && latest && seatKey(latest) === seatKey(asked.seat))
    setAsked({ decision, full, seat: latest });
  const attempt = useRef({ wanted: "", key: "" });
  const save = async <Answer extends object>(
    answer: Answer,
    send: (command: Answer & SeatCommand) => Promise<unknown>,
  ) => {
    const body = { ...answer, deal_id: asked.seat.deal.id, service: asked.seat.service, version };
    const wanted = JSON.stringify(body);
    if (attempt.current.wanted !== wanted) attempt.current = { wanted, key: crypto.randomUUID() };
    setBusy(true);
    setFailed(null);
    try {
      await send({ ...body, idempotency_key: attempt.current.key });
      await refresh();
      onClose();
    } catch (error) {
      setFailed({
        message: error instanceof Error ? error.message : String(error),
        conflict: refusedAs(error) === "version_conflict",
        asked,
      });
      await refresh();
      setBusy(false);
    }
  };
  return { asked, busy, save, failed };
}

/** What changed since the refused save, when the page still shows that seat. */
function NowReads({ failed: { asked }, decision }: { failed: Failure; decision: Decision<TeamBody> }) {
  const { seat } = decision.body;
  if (!seat || seatKey(seat) !== seatKey(asked.seat) || decision.version === asked.decision.version) return null;
  return (
    <p>
      <strong>Now: {decision.headline}</strong> {decision.reason}
      {seat.client?.id !== asked.seat.client?.id && ` The client is now ${seat.client?.name ?? "unknown"}.`}
    </p>
  );
}

function SaveForm({
  title,
  props,
  saving: { busy, failed },
  ready,
  label,
  onSubmit,
  children,
}: {
  title: string;
  props: SheetProps;
  saving: Pick<ReturnType<typeof useSave>, "busy" | "failed">;
  ready: boolean;
  label: string;
  onSubmit: () => void;
  children: ReactNode;
}) {
  const { decision, off, refresh, onClose } = props;
  return (
    <Sheet title={title} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        {children}
        {failed && (
          <Block state="refused" title={failed.message}>
            <NowReads failed={failed} decision={decision} />
          </Block>
        )}
        {off && !busy && (
          <div className="rmap-action">
            <p>{off}</p>
            <Retry onAgain={() => void refresh()} />
          </div>
        )}
        <button type="submit" className="v2-btn v2-btn--primary" disabled={!ready || busy || Boolean(off)}>
          {busy ? "Saving…" : label}
        </button>
      </form>
    </Sheet>
  );
}

function Choice({
  type,
  name,
  label,
  detail,
  checked,
  disabled = false,
  onChange,
}: {
  type: "radio" | "checkbox";
  name: string;
  label: string;
  detail?: string | undefined;
  checked: boolean;
  disabled?: boolean;
  onChange: () => void;
}) {
  return (
    <label className="rmap-choice">
      <input type={type} name={name} checked={checked} disabled={disabled} onChange={onChange} />
      <span>
        {label}
        {detail && <small>{detail}</small>}
      </span>
    </label>
  );
}

const ANSWERS = {
  has_own: "They have their own",
  wants_names: "They want names",
  declined: "They declined help",
} as const;
type Answer = keyof typeof ANSWERS | "open";

function savedAnswer({ state }: SeatRow): Answer | null {
  if (state === "open") return null;
  return state === "has_own" || state === "declined" ? state : "wants_names";
}

export function AnswerSheet(props: SheetProps) {
  const { api } = props;
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [provider, setProvider] = useState(props.seat.provider?.id ?? "");
  const saving = useSave(props);
  const { decision, seat } = saving.asked;
  const saved = savedAnswer(seat);
  const own = decision.body.roster.filter(({ role }) => role === seat.service);
  const submit = () => {
    if (!answer) return;
    void saving.save(
      answer === "has_own" ? { answer, ...(provider && { provider_party_id: provider }) } : { answer },
      (command) => api.save("seat-answer", command),
    );
  };
  return (
    <SaveForm
      title="What did the client say?"
      props={props}
      saving={saving}
      ready={answer !== null}
      label="Record answer"
      onSubmit={submit}
    >
      <fieldset>
        <legend>
          {SERVICES[seat.service]} for {seat.deal.name}
        </legend>
        {(["has_own", "wants_names", "declined"] as const).map((value) => (
          <Choice
            key={value}
            type="radio"
            name="seat-answer"
            label={ANSWERS[value]}
            detail={saved === value ? "Current answer" : undefined}
            checked={answer === value}
            onChange={() => setAnswer(value)}
          />
        ))}
        {seat.state !== "open" && decision.body.offers.length === 0 && (
          <Choice
            type="radio"
            name="seat-answer"
            label="Not asked yet"
            detail="Clears the saved answer."
            checked={answer === "open"}
            onChange={() => setAnswer("open")}
          />
        )}
      </fieldset>
      {answer === "has_own" && own.length > 0 && (
        <label className="rmap-field">
          Who is it? (optional)
          <select className="v2-field" value={provider} onChange={({ target }) => setProvider(target.value)}>
            <option value="">Not recorded</option>
            {own.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
      )}
    </SaveForm>
  );
}

const OFFER_LIMIT = 3;

export function OfferSheet(props: SheetProps) {
  const { api } = props;
  const [picked, setPicked] = useState<string[]>([]);
  const saving = useSave(props);
  const { decision } = saving.asked;
  const eligible = everyone(decision.body.candidates);
  const names = picked.filter((id) => eligible.some((candidate) => candidate.id === id));
  const toggle = (id: string) => setPicked(names.includes(id) ? names.filter((name) => name !== id) : [...names, id]);
  return (
    <SaveForm
      title="Which names did you offer?"
      props={props}
      saving={saving}
      ready={names.length > 0}
      label={names.length === 1 ? "I offered this name" : "I offered these names"}
      onSubmit={() => void saving.save({ provider_party_ids: names }, (command) => api.save("seat-offer", command))}
    >
      <p>Record this after you give the client the names. DoctorCRE sends nothing.</p>
      <fieldset>
        <legend>
          Choose one to three names{" "}
          <span className="v2-count">
            {names.length} of {OFFER_LIMIT}
          </span>
        </legend>
        {eligible.map((candidate) => (
          <Choice
            key={candidate.id}
            type="checkbox"
            name="seat-offer"
            label={candidate.name}
            detail={firmOf(candidate)}
            checked={names.includes(candidate.id)}
            disabled={names.length === OFFER_LIMIT && !names.includes(candidate.id)}
            onChange={() => toggle(candidate.id)}
          />
        ))}
      </fieldset>
      {eligible.length === 0 && <p>Nobody can be offered here yet.</p>}
    </SaveForm>
  );
}

export function ChoiceSheet(props: SheetProps) {
  const { api } = props;
  const [provider, setProvider] = useState(props.seat.provider?.id ?? "");
  const saving = useSave(props);
  const { decision, full, seat } = saving.asked;
  const offered = new Map(
    decision.body.offers.flatMap(({ names }) => names.map(({ id, name, firm }) => [id, { name, firm: firm?.name }])),
  );
  const others = new Map(
    [...decision.body.roster.filter(({ role }) => role === seat.service), ...everyone(full.body.candidates)]
      .filter(({ id }) => !offered.has(id))
      .map((person) => [person.id, { name: person.name, firm: firmOf(person) }]),
  );
  return (
    <SaveForm
      title="Who did the client choose?"
      props={props}
      saving={saving}
      ready={offered.has(provider) || others.has(provider)}
      label="Record choice"
      onSubmit={() => void saving.save({ provider_party_id: provider }, (command) => api.save("seat-choice", command))}
    >
      {(
        [
          ["Names you offered", offered],
          ["Someone else", others],
        ] as const
      ).map(
        ([legend, people]) =>
          people.size > 0 && (
            <fieldset key={legend}>
              <legend>{legend}</legend>
              {[...people].map(([id, { name, firm }]) => (
                <Choice
                  key={id}
                  type="radio"
                  name="seat-choice"
                  label={name}
                  detail={firm}
                  checked={provider === id}
                  onChange={() => setProvider(id)}
                />
              ))}
            </fieldset>
          ),
      )}
      {offered.size + others.size === 0 && <p>Add the provider to this deal first, then record the choice.</p>}
    </SaveForm>
  );
}

const toggled = (ids: string[], id: string) => (ids.includes(id) ? ids.filter((one) => one !== id) : [...ids, id]);

/** People and firms to leave out of this comparison. Nothing here is saved. */
export function WhoElseSheet({
  full,
  excluded,
  onExclude,
  onClose,
}: {
  full: Decision<TeamBody>;
  excluded: Exclusions;
  onExclude: (next: Exclusions) => void;
  onClose: () => void;
}) {
  const people = [...everyone(full.body.candidates), ...(full.body.candidates?.check_first ?? [])];
  const firms = new Map(people.flatMap((person) => person.firms.map(({ id, name }) => [id, name])));
  return (
    <Sheet title="Who else?" onClose={onClose}>
      <p>Leave someone out to see who is left. Only this comparison changes.</p>
      {firms.size > 0 && (
        <fieldset>
          <legend>Leave out a firm</legend>
          {[...firms].map(([id, name]) => (
            <Choice
              key={id}
              type="checkbox"
              name="exclude-firm"
              label={name}
              checked={excluded.firms.includes(id)}
              onChange={() => onExclude({ ...excluded, firms: toggled(excluded.firms, id) })}
            />
          ))}
        </fieldset>
      )}
      <fieldset>
        <legend>Leave out a person</legend>
        {people.map((person) => (
          <Choice
            key={person.id}
            type="checkbox"
            name="exclude-person"
            label={person.name}
            detail={firmOf(person)}
            checked={excluded.people.includes(person.id)}
            onChange={() => onExclude({ ...excluded, people: toggled(excluded.people, person.id) })}
          />
        ))}
      </fieldset>
    </Sheet>
  );
}
