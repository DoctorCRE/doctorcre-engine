import { useCallback, useState } from "react";
import type { OpportunityOutcome } from "../../../../shared/opportunities.ts";
import { createOpportunityClient, type OpportunityClient, useLeadRead } from "./client.ts";

const defaultClient = createOpportunityClient();
const labels = {
  response: "Responses",
  qualified: "Qualified",
  signed: "Signed representation",
  won: "Won",
  lost: "Lost",
  collected: "Collected",
} as const;
const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });

function recordedSourceLabel(item: OpportunityOutcome, prefix = "") {
  if (item.origins.length || !item.recorded_sources.length) return undefined;
  const sources = item.recorded_sources.map(({ label, detail }) => (detail ? `${label} (${detail})` : label));
  return `${prefix}Recorded source: ${sources.join(", ")}`;
}

function Lesson({
  client,
  item,
  from,
  through,
}: {
  client: OpportunityClient;
  item: OpportunityOutcome;
  from: string;
  through: string;
}) {
  const read = useCallback(
    (signal: AbortSignal) => client.lesson(item.id, from, through, signal),
    [client, item.id, from, through],
  );
  const { state } = useLeadRead(read);
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (state.kind === "loading") return <p role="status">Loading case note…</p>;
  if (state.kind === "error") return <p role="alert">{state.message}</p>;
  return (
    <section>
      <h4>{state.data.revision.title}</h4>
      {state.data.revision.notes.split("\n\n").map((paragraph) => (
        <p key={paragraph}>{paragraph}</p>
      ))}
      <a href={item.href}>Review the source deal</a>
      {saved ? (
        <a href={saved}>Open Knowledge draft</a>
      ) : (
        <button
          type="button"
          className="v2-btn v2-btn--primary"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setError("");
            void client
              .saveLesson(item.id, from, through)
              .then(
                ({ href }) => setSaved(href),
                (error: Error) => setError(error.message),
              )
              .finally(() => setBusy(false));
          }}
        >
          Save Knowledge draft
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

function Results({ client, from, through }: { client: OpportunityClient; from: string; through: string }) {
  const read = useCallback((signal: AbortSignal) => client.outcomes(from, through, signal), [client, from, through]);
  const { state, refresh } = useLeadRead(read);
  const [lesson, setLesson] = useState<OpportunityOutcome>();
  if (state.kind === "loading") return <p role="status">Loading opportunity results…</p>;
  if (state.kind === "error")
    return (
      <p role="alert">
        {state.message}{" "}
        <button type="button" className="v2-btn v2-btn--secondary" onClick={refresh}>
          Retry
        </button>
      </p>
    );
  const { counts, received_cents, items, trial } = state.data;
  const gaps = items.filter((item) => item.origins.length !== 1);
  return (
    <>
      <dl className="lead-opportunity-facts">
        {(["response", "qualified", "signed", "won", "lost", "collected"] as const).map((key) => (
          <div key={key}>
            <dt>{labels[key]}</dt>
            <dd>{key === "collected" ? currency.format(received_cents / 100) : counts[key]}</dd>
          </div>
        ))}
      </dl>
      <h4>Offer and consultation</h4>
      <dl className="lead-opportunity-facts">
        <div>
          <dt>Deliverable</dt>
          <dd>
            {trial.deliverable.delivered} delivered · {trial.deliverable.replies} replies
          </dd>
        </div>
        <div>
          <dt>Consultation</dt>
          <dd>
            {trial.consultation.delivered} delivered · {trial.consultation.replies} replies
          </dd>
        </div>
        <div>
          <dt>Arm unknown</dt>
          <dd>{trial.unknown_replies} responses</dd>
        </div>
      </dl>
      {items.length ? (
        <ul>
          {items.map((item) => {
            const origin = item.origins.length === 1 ? item.origins[0] : undefined;
            return (
              <li key={`${item.kind}:${item.id}`}>
                <a href={item.href}>{item.name}</a> · {labels[item.kind]} · {item.on} ·{" "}
                {origin?.introducer ?? origin?.label ?? recordedSourceLabel(item) ?? "Unknown"}
                {origin && (
                  <>
                    {" "}
                    ·{" "}
                    {[
                      origin.timing ?? "Timing unknown",
                      origin.offer ?? "Offer unknown",
                      origin.channel ?? "Channel unknown",
                    ].join(" · ")}
                  </>
                )}
                {item.kind === "won" && origin && (
                  <button type="button" className="v2-btn v2-btn--secondary" onClick={() => setLesson(item)}>
                    Draft a lesson
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p>No recorded results for these dates.</p>
      )}
      {lesson && <Lesson key={lesson.id} client={client} item={lesson} from={from} through={through} />}
      <details>
        <summary>Missing data · {gaps.length}</summary>
        {gaps.length ? (
          <ul>
            {gaps.map((item) => (
              <li key={`${item.kind}:${item.id}`}>
                <a href={item.href}>{item.name}</a> · {labels[item.kind]} ·{" "}
                {item.origins.length
                  ? "Competing origins"
                  : (recordedSourceLabel(item, "No dated origin · ") ?? "Origin unknown")}
                {item.origins.length > 0 && (
                  <ul>
                    {item.origins.map((origin) => (
                      <li key={origin.id}>
                        <a href={origin.href}>{origin.introducer ?? origin.label}</a>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p>No missing origins in this period.</p>
        )}
      </details>
    </>
  );
}

export function OutcomesView({ client = defaultClient }: { client?: OpportunityClient }) {
  const [open, setOpen] = useState(false);
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const [period, setPeriod] = useState({ from: `${date.slice(0, 4)}-01-01`, through: date });
  return (
    <details className="lead-management-card lead-opportunity" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>What paid off</summary>
      {open && (
        <>
          <form
            className="lead-opportunity-actions"
            onSubmit={(event) => {
              event.preventDefault();
              const fields = new FormData(event.currentTarget);
              setPeriod({ from: String(fields.get("from")), through: String(fields.get("through")) });
            }}
          >
            <label>
              From <input className="v2-field" type="date" name="from" defaultValue={period.from} required />
            </label>
            <label>
              Through <input className="v2-field" type="date" name="through" defaultValue={period.through} required />
            </label>
            <button type="submit" className="v2-btn v2-btn--primary">
              Apply dates
            </button>
          </form>
          <Results key={`${period.from}:${period.through}`} client={client} {...period} />
        </>
      )}
    </details>
  );
}
