import { keepPreviousData, skipToken, useQuery } from "@tanstack/react-query";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import type { Fact, Named } from "../../../../shared/relationships-core-wire.ts";
import type { OriginReviewItem } from "../../../../shared/relationships-coverage-wire.ts";
import type { Origin, OriginKind } from "../../../../shared/relationships-origin-wire.ts";
import { sessionFetch } from "../js/private-session.ts";
import { ReferrerPicker } from "../referrer-picker.tsx";
import type { AttributeOriginsProps } from "./client.ts";
import { Details, type Rows, SaveNotes, useSave } from "./handoff-parts.tsx";
import { Block, counted, day, Retry, Sheet } from "./page-parts.tsx";

type Referred = { kind: "referred"; source: Named | null; introduction_id: string | null };
type Answer = Referred | { kind: Exclude<OriginKind, "referred" | "unanswered"> };
type Suggestion = Origin["suggestions"][number];
type Reviewed = OriginReviewItem & { id: string; version: string };

const ANSWERS: Readonly<Record<OriginKind, string>> = {
  unanswered: "Unanswered",
  referred: "Referred",
  returning: "Returning client",
  direct: "Found us directly",
  unknown: "Don’t know",
  disputed: "Disputed",
};

const dated = ({ text, on }: Fact) => `${text} · ${on ? day(on) : "Date unknown"}`;
const itemRows = ({ client, origin, facts }: Reviewed): Rows => ({
  Client: client?.name ?? "Client unknown",
  ...(origin.kind !== "unanswered" && {
    "Saved answer": origin.source ? `Referred by ${origin.source.name}` : ANSWERS[origin.kind],
  }),
  ...(facts.length > 0 && { "On file": facts.map(dated).join("; ") }),
});
/** The choices already show each suggestion, so only a change to them needs its own line. */
const changeRows = (item: Reviewed): Rows => ({
  ...itemRows(item),
  Suggested: item.origin.suggestions.map(({ fact }) => dated(fact)).join("; ") || "Nobody",
});

const cites = (answer: Referred, { source, introduction_id }: Suggestion) =>
  answer.source?.id === source.id && answer.introduction_id === introduction_id;

/** Null until there is enough to save. */
function commandOf({ id, origin }: Reviewed, answer: Answer | null) {
  if (!answer || (answer.kind === "returning" && !origin.has_earlier_deal)) return null;
  if (answer.kind !== "referred") return { deal_id: id, kind: answer.kind };
  const { kind, source, introduction_id } = answer;
  return source && { deal_id: id, kind, source_party_id: source.id, ...(introduction_id && { introduction_id }) };
}

function Choices({
  origin,
  answer,
  onAnswer,
}: {
  origin: Origin;
  answer: Answer | null;
  onAnswer: (next: Answer) => void;
}) {
  const group = useId();
  const choice = (value: Answer, checked: boolean, label: string, detail: string, impossible = false) => (
    <label key={`${label}-${detail}`} className="rmap-choice">
      <input type="radio" name={group} checked={checked} disabled={impossible} onChange={() => onAnswer(value)} />
      <span>
        {label}
        <small>{detail}</small>
      </span>
    </label>
  );
  const plain = (kind: Exclude<Answer["kind"], "referred">, detail: string, impossible = false) =>
    choice({ kind }, answer?.kind === kind, ANSWERS[kind], detail, impossible);
  const referred = answer?.kind === "referred" ? answer : null;
  const other = referred && !origin.suggestions.some((suggestion) => cites(referred, suggestion)) ? referred : null;
  return (
    <>
      <legend>How did this deal come in?</legend>
      {origin.suggestions.map((suggestion) => {
        const { source, introduction_id, fact } = suggestion;
        return choice(
          { kind: "referred", source, introduction_id },
          referred !== null && cites(referred, suggestion),
          `Referred by ${source.name}`,
          `${dated(fact)} · ${introduction_id ? "Confirmed introduction" : "Suggested, not counted"}`,
        );
      })}
      {choice(
        { kind: "referred", source: null, introduction_id: null },
        other !== null,
        origin.suggestions.length > 0 ? "Referred by someone else" : "Referred",
        "Choose the person or company who sent them.",
      )}
      {other && (
        <div className="field">
          <ReferrerPicker
            request={sessionFetch}
            value={other.source}
            change={(source) => onAnswer({ kind: "referred", source, introduction_id: null })}
            exclude={origin.client?.id}
          />
        </div>
      )}
      {plain(
        "returning",
        origin.has_earlier_deal ? "They came back after an earlier deal." : "This client has no earlier deal.",
        !origin.has_earlier_deal,
      )}
      {plain("direct", "Nobody sent them.")}
      {plain("unknown", "Counts as answered, not as resolved.")}
      {plain("disputed", "The source is in question, so nobody gets credit.")}
    </>
  );
}

function OriginReview({
  api,
  item,
  off,
  moving,
  refresh,
  answered,
  onSkip,
  onHold,
}: Omit<AttributeOriginsProps, "onClose"> & {
  item: OriginReviewItem;
  /** Whether the next deal, or this one's saved answer, is on its way. */
  moving: boolean;
  /** Whether the queue has moved on from this deal. */
  answered: boolean;
  onSkip: () => void;
  /** Keeps this deal open whatever the queue says, until null lets it go. */
  onHold: (held: OriginReviewItem | null) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const latest = { ...item, id: item.deal.id, version: item.origin.version };
  const saving = useSave<Reviewed>(latest, refresh, () => {});
  const { facts, busy, save } = saving;
  const waiting = busy || moving;
  const command = commandOf(facts, answer);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!command) return;
    onHold(facts);
    void save(command, async (body) => {
      await api.save("deal-origin", body);
      onHold(null);
    });
  };
  return (
    <form onSubmit={submit}>
      <h3 ref={heading} tabIndex={-1}>
        {facts.deal.name}
      </h3>
      <Details rows={itemRows(facts)} />
      <fieldset disabled={waiting || off !== null}>
        <Choices origin={facts.origin} answer={answer} onAnswer={setAnswer} />
      </fieldset>
      <SaveNotes saving={saving} rowsOf={changeRows} off={off} refresh={refresh} />
      <div className="rmap-actions">
        <button type="submit" className="v2-btn v2-btn--primary" disabled={waiting || off !== null || !command}>
          {busy ? "Saving…" : "Save origin"}
        </button>
        <button type="button" className="v2-btn v2-btn--quiet" disabled={waiting} onClick={onSkip}>
          {answered ? "Next deal" : "Skip"}
        </button>
      </div>
    </form>
  );
}

/** Deals whose origin nobody answered, one at a time. */
export default function AttributeOrigins({ api, off, refresh, onClose }: AttributeOriginsProps) {
  const [cursor, setCursor] = useState<string | null>(null);
  const [atEnd, setAtEnd] = useState(false);
  const [held, setHeld] = useState<OriginReviewItem | null>(null);
  const { data, error, isFetching, isPlaceholderData, refetch } = useQuery({
    queryKey: ["relationships", "origins", cursor],
    queryFn: ({ signal }) => api.originReview(cursor, signal),
    placeholderData: keepPreviousData,
  });
  const queued = atEnd ? null : data?.item;
  const passed = held && held.deal.id !== queued?.deal.id ? held : null;
  const saved = useQuery({
    queryKey: ["relationships", "origins", "saved", passed?.deal.id],
    queryFn: passed ? ({ signal }) => api.recordDecision({ kind: "deal", id: passed.deal.id }, signal) : skipToken,
  });
  const record = saved.data?.body;
  const item = passed
    ? { ...passed, ...(record?.context === "deal" && { client: record.origin.client, origin: record.origin }) }
    : queued;
  const stale =
    (passed && saved.error && "The saved answer didn’t load. Retry, or go to the next deal.") ||
    (error && "Reload this before you answer.");
  const skip = () => {
    setHeld(null);
    if (passed) return;
    if (data?.next_cursor) setCursor(data.next_cursor);
    else setAtEnd(true);
  };
  const restart = () => {
    setCursor(null);
    setAtEnd(false);
  };
  return (
    <Sheet title="Set who referred each deal" onClose={onClose}>
      <div className="rmap-evidence-detail">
        {!data && !error && <p role="status">Loading…</p>}
        {error && (
          <Block
            state={data ? "stale" : "refused"}
            title={data ? "This may be out of date" : "Referral review didn’t load"}
          >
            <p>{error.message}</p>
            <Retry onAgain={() => void refetch()} busy={isFetching} />
          </Block>
        )}
        {data && (
          <p role="status">
            {counted(data.remaining, "deal")} to answer · {data.answered} of {data.total} answered · {data.resolved}{" "}
            resolved
          </p>
        )}
        {item && (
          <OriginReview
            key={item.deal.id}
            api={api}
            item={item}
            off={off ?? stale}
            moving={isPlaceholderData || (passed !== null && saved.isPending)}
            answered={passed !== null}
            refresh={refresh}
            onSkip={skip}
            onHold={setHeld}
          />
        )}
        {item === null && data && data.remaining === 0 && (
          <Block state="empty" title="All deal origins answered">
            <p>A new deal appears here until someone says how it came in.</p>
          </Block>
        )}
        {item === null && data && data.remaining > 0 && (
          <Block state="empty" title="You’ve seen them all">
            <p>The ones you skipped are still waiting.</p>
            <button type="button" className="v2-btn v2-btn--secondary" onClick={restart}>
              Start again
            </button>
          </Block>
        )}
      </div>
    </Sheet>
  );
}
