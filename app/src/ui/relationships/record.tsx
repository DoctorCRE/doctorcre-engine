import { useEffect, useMemo, useState } from "react";
import { type Decision, recordViews, type Subject } from "../../../../shared/relationships-core-wire.ts";
import type { ContactEvidence, LeadRouteSummary, RecordBody } from "../../../../shared/relationships-record-wire.ts";
import type { SeatRow } from "../../../../shared/relationships-team-wire.ts";
import { type Fold, FoldButton } from "../deal-rail-fold.tsx";
import { createBoundedRoot } from "../error-boundary.tsx";
import { privateSession, sessionFetch } from "../js/private-session.ts";
import { relationshipsHref } from "../js/routes.ts";
import { formatCalendarDate } from "../js/visual-system.ts";
import { createRelationshipsClient, RelationshipsError } from "./client.ts";
import { OriginQuestion } from "./origin-question.tsx";

const client = createRelationshipsClient(async (path, init) => {
  const response = await sessionFetch(path, init);
  // An older Engine can return a 404 without a Relationships refusal body.
  if (response.status === 404 && !init.method) throw new RelationshipsError({ error: "view_unavailable" });
  return response;
});

const partners = { joe: "Joe", dell: "Dell" };
const contactDirection = { from_us: "Outgoing", from_them: "Incoming", together: "Together" };
const serviceNames = {
  lender: "Lender",
  attorney: "Attorney",
  contractor: "Contractor",
  title: "Title",
  inspector: "Inspector",
};
const seatStates = {
  open: "Open",
  has_own: "Client has their own",
  declined: "Client declined",
  wants_names: "Client wants names",
  names_offered: "Names offered",
  chosen: "Chosen",
};

function ContactLine({ contact, fact }: { contact: ContactEvidence | null; fact: string | undefined }) {
  if (!contact) return <p>No contact yet</p>;
  return (
    <p>
      <span>{fact ?? `Last contact: ${partners[contact.partner]} · ${contact.kind}`}</span>{" "}
      <span>
        {formatCalendarDate(contact.on)} · {contactDirection[contact.direction]} · {contact.count}{" "}
        {contact.count === 1 ? "contact" : "contacts"}
      </span>
    </p>
  );
}

function SeatLinks({ subject, seats }: { subject: Subject; seats: SeatRow[] }) {
  if (!seats.length) return null;
  return (
    <ul className="relationships-record-seats" aria-label="Deal team seats">
      {seats.map((seat) => (
        <li key={`${seat.deal.id}:${seat.service}`}>
          <a href={relationshipsHref(subject, "team", { deal_id: seat.deal.id, service: seat.service })}>
            {serviceNames[seat.service]} · {seatStates[seat.state]}
            {seat.provider && ` · ${seat.provider.name}`}
          </a>
        </li>
      ))}
    </ul>
  );
}

const adviserPrompt = "Who advises this practice?";

function LeadRoute({ route, reason }: { route: LeadRouteSummary | null; reason: string }) {
  if (!route) return reason === adviserPrompt ? null : <p className="relationships-record-route">{adviserPrompt}</p>;
  const { sentence, limit, connector, partner, routes } = route;
  return (
    <div className="relationships-record-route">
      <p>{sentence}</p>
      {limit && <p>{limit}</p>}
      <p>
        {connector ? `${partners[partner]} asks ${connector.name}` : `${partners[partner]} already talks with them`} ·{" "}
        {routes} {routes === 1 ? "way in" : "ways in"}
      </p>
    </div>
  );
}

type RecordDecision = Decision<RecordBody>;
type RecordRead =
  | { status: "loading"; answer?: RecordDecision }
  | { status: "ready"; answer: RecordDecision }
  | { status: "failed"; answer?: RecordDecision; message: string };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

type Props = {
  subject: Subject;
  className?: string;
  heading?: "h2" | "h3";
  /** Folded, the record keeps only its headline in view. */
  fold?: Fold;
};

export function RelationshipsRecord({ subject, className, heading: Heading = "h3", fold }: Props) {
  const { id } = subject;
  const context = subject.kind === "deal" ? "deal" : subject.context;
  const service = subject.kind === "deal" ? subject.service : undefined;
  const about = useMemo<Subject>(
    () => (context === "deal" ? { kind: "deal", id, ...(service && { service }) } : { kind: "party", context, id }),
    [context, id, service],
  );
  return (
    <section className={`relationships-record${className ? ` ${className}` : ""}`} aria-label="Relationships">
      <header className="relationships-record-header">
        <Heading>{fold ? <FoldButton fold={fold}>Relationships</FoldButton> : "Relationships"}</Heading>
        <a className="relationships-record-action" href={relationshipsHref(subject, recordViews[context])}>
          Open full map
        </a>
      </header>
      <RecordAnswer key={`${context}:${id}:${service ?? ""}`} subject={about} folded={fold?.open === false} />
    </section>
  );
}

function RecordAnswer({ subject, folded }: { subject: Subject; folded: boolean }) {
  const [read, setRead] = useState<RecordRead>({ status: "loading" });
  const loading = read.status === "loading";
  function reload() {
    setRead(({ answer }) => (answer ? { status: "loading", answer } : { status: "loading" }));
  }
  useEffect(() => {
    if (!loading) return;
    const controller = new AbortController();
    void client.recordDecision(subject, controller.signal).then(
      (answer) => {
        if (!controller.signal.aborted) setRead({ status: "ready", answer });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const updating = error instanceof RelationshipsError && error.refusal?.error === "view_unavailable";
        const message = updating ? "Relationships is updating" : messageOf(error);
        setRead(({ answer }) => (answer ? { status: "failed", answer, message } : { status: "failed", message }));
      },
    );
    return () => controller.abort();
  }, [subject, loading]);

  const { answer } = read;
  return (
    <>
      {read.status === "loading" && (
        <p role="status">{answer ? "Refreshing relationships…" : "Loading relationships…"}</p>
      )}
      {read.status === "failed" && (
        <div className="relationships-record-notice">
          <p role="status">
            {read.message}
            {answer && " Showing the last loaded relationships."}
          </p>
          <button className="v2-btn v2-btn--secondary" type="button" onClick={reload}>
            Retry
          </button>
        </div>
      )}
      {answer && <p className="relationships-record-headline">{answer.headline}</p>}
      {answer && (
        <div className="relationships-record-body" hidden={folded}>
          <RecordDetails answer={answer} subject={subject} stale={read.status !== "ready"} refresh={reload} />
        </div>
      )}
    </>
  );
}

function RecordDetails({
  answer,
  subject,
  stale,
  refresh,
}: {
  answer: RecordDecision;
  subject: Subject;
  stale: boolean;
  refresh: () => void;
}) {
  const { body, actions } = answer;
  const contact = body.context === "deal" ? null : body.contact;
  const origin = "origin" in body ? body.origin : null;
  const contactFact = answer.facts.find((fact) => fact.id === contact?.id);
  const facts = answer.facts.filter((fact) => fact !== contactFact);
  const move = actions[0];
  const originBlocked = actions.find((action) => action.command === "deal-origin")?.blocked ?? null;
  const unavailable = privateSession()?.readOnly
    ? "Changes are not saved in read-only view."
    : stale
      ? "Reload the current origin before saving."
      : originBlocked;
  return (
    <>
      {answer.reason && <p>{answer.reason}</p>}
      {answer.limit && <p>{answer.limit}</p>}
      {body.context === "lead" && <p>{body.holder ? `${partners[body.holder]} holds the relationship` : "No owner"}</p>}
      {body.context === "lead" && <LeadRoute route={body.route} reason={answer.reason} />}
      {body.context !== "deal" && <ContactLine contact={body.contact} fact={contactFact?.text} />}
      {facts.length > 0 && (
        <ul className="relationships-record-facts">
          {facts.map((fact) => (
            <li key={fact.id}>{fact.text}</li>
          ))}
        </ul>
      )}
      {move && (
        <p className="relationships-record-move">
          {move.label}
          {move.command !== "deal-origin" && move.blocked && ` · ${move.blocked}`}
        </p>
      )}
      {body.context === "client" && body.seat && <SeatLinks subject={subject} seats={[body.seat]} />}
      {body.context === "deal" && <SeatLinks subject={subject} seats={body.seats} />}
      {origin && (
        <OriginQuestion
          key={origin.deal.id}
          origin={origin}
          save={client.save}
          refresh={refresh}
          blocked={unavailable}
        />
      )}
    </>
  );
}

export function defineClientRelationships() {
  const tag = "client-relationships-record";
  if (customElements.get(tag)) return;
  customElements.define(
    tag,
    class extends HTMLElement {
      root: ReturnType<typeof createBoundedRoot> | undefined;

      connectedCallback() {
        const id = this.dataset.partyId;
        if (!id) return;
        this.root = createBoundedRoot(this, "client-deals");
        this.root.render(
          <RelationshipsRecord subject={{ kind: "party", id, context: "client" }} className="record-section" />,
        );
      }

      disconnectedCallback() {
        this.root?.unmount();
        this.root = undefined;
      }
    },
  );
}
