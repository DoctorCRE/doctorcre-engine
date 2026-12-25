import { useCallback, useState } from "react";
import { type DeliverableName, deliverables } from "../../../../shared/opportunities.ts";
import { openDoc } from "../doc-companion.ts";
import { contactLabel, timingLabel } from "../home/weekly-review.tsx";
import { RecordInsightBlock } from "../record-insight.tsx";
import { type OpportunityClient, useLeadRead } from "./client.ts";

function CompareOutreach({
  client,
  id,
  deliverable,
}: {
  client: OpportunityClient;
  id: string;
  deliverable: DeliverableName;
}) {
  const read = useCallback(
    (signal: AbortSignal) => client.comparison(id, deliverable, signal),
    [client, id, deliverable],
  );
  const { state, refresh } = useLeadRead(read);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [edits, setEdits] = useState<
    Partial<Record<DeliverableName | "Consultation", { subject: string; body: string }>>
  >({});
  const [filed, setFiled] = useState<{ href: string; sha256: string }>();

  if (state.kind === "loading") return <p role="status">Loading outreach options…</p>;
  if (state.kind === "error")
    return (
      <p role="alert">
        {state.message}{" "}
        <button type="button" className="v2-btn v2-btn--secondary" onClick={refresh}>
          Retry
        </button>
      </p>
    );
  const { preview, revision, draft, consultation, offer, sha256 } = state.data;
  return (
    <div className="lead-management-stack">
      <div className="lead-opportunity-options">
        {(["Consultation", deliverable] as const).map((name) => {
          const message = edits[name] ?? (name === "Consultation" ? consultation : offer);
          return (
            <form
              key={name}
              className="lead-management-card"
              onSubmit={(event) => {
                event.preventDefault();
                if (busy) return;
                const data = new FormData(event.currentTarget);
                setBusy(true);
                setStatus("");
                void client
                  .saveComparison(id, {
                    deliverable,
                    seen_revision: revision,
                    subject: String(data.get("subject")),
                    body: String(data.get("body")),
                  })
                  .then(
                    () => {
                      setStatus("Saved for human review.");
                      refresh();
                    },
                    (error: Error) => setStatus(error.message),
                  )
                  .finally(() => setBusy(false));
              }}
            >
              <h4>{name}</h4>
              <label>
                Subject{" "}
                <input
                  className="v2-field"
                  required
                  name="subject"
                  value={message.subject}
                  maxLength={300}
                  onChange={(event) =>
                    setEdits({ ...edits, [name]: { ...message, subject: event.currentTarget.value } })
                  }
                />
              </label>
              <label>
                Message{" "}
                <textarea
                  className="v2-field"
                  required
                  name="body"
                  value={message.body}
                  maxLength={20_000}
                  rows={5}
                  onChange={(event) => setEdits({ ...edits, [name]: { ...message, body: event.currentTarget.value } })}
                />
              </label>
              <button type="submit" className="v2-btn v2-btn--primary" disabled={busy}>
                Save draft
              </button>
            </form>
          );
        })}
      </div>
      {draft && (
        <details>
          <summary>Saved human-send draft</summary>
          <p>{draft.subject}</p>
          <p>{draft.body}</p>
        </details>
      )}
      {status && <p role="status">{status}</p>}
      <details>
        <summary>Prepare deliverable</summary>
        <h4>{preview.name}</h4>
        <dl className="lead-opportunity-facts">
          {preview.rows.map((row) => (
            <div key={row.label}>
              <dt>{row.label}</dt>
              <dd>
                {row.value}
                {row.source && (
                  <>
                    {" "}
                    ·{" "}
                    <a href={row.source.href}>
                      {row.source.label} · {row.source.on}
                    </a>
                  </>
                )}
              </dd>
            </div>
          ))}
          {preview.calculation && (
            <div>
              <dt>{preview.calculation.label}</dt>
              <dd>{preview.calculation.value.toLocaleString("en-US")}</dd>
            </div>
          )}
        </dl>
        <button
          type="button"
          className="v2-btn v2-btn--secondary"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setStatus("");
            void client
              .fileDeliverable(id, deliverable, sha256)
              .then(
                ({ href }) => {
                  setFiled({ href, sha256 });
                  setStatus("Filed to lead.");
                },
                (failure: Error) => {
                  setStatus(failure.message);
                  refresh();
                },
              )
              .finally(() => setBusy(false));
          }}
        >
          File to lead
        </button>
        {filed?.sha256 === sha256 && <a href={filed.href}>Open filed deliverable</a>}
      </details>
    </div>
  );
}

type ReviewSource = Awaited<ReturnType<OpportunityClient["profile"]>>["review_sources"][number];

function ReviewActivity({
  client,
  id,
  sources,
  refresh,
}: {
  client: OpportunityClient;
  id: string;
  sources: ReviewSource[];
  refresh: () => void;
}) {
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const source = sources.find((item) => item.id === selected);
  if (!sources.length && !message) return null;
  return (
    <details>
      <summary>Review recorded activity</summary>
      {message && <p role="status">{message}</p>}
      {sources.length > 0 && (
        <form
          className="lead-management-stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (!source || busy) return;
            const data = new FormData(event.currentTarget);
            const arm = (["Consultation", ...deliverables] as const).find((name) => name === data.get("arm"));
            const timing = source.kind === "trial" && source.timing_sources.find(({ id }) => id === data.get("timing"));
            const basis = { activity_id: source.id, evidence_on: source.on };
            const reason = String(data.get("reason") ?? "").trim();
            setBusy(true);
            setMessage("");
            const save =
              source.kind === "qualification" && reason
                ? client.reviewActivity(id, {
                    ...basis,
                    kind: "qualification",
                    activity_revision: source.activity_revision,
                    reason,
                  })
                : source.kind === "trial" && arm
                  ? client.reviewActivity(id, {
                      ...basis,
                      kind: "trial",
                      arm,
                      timing: timing ? timing.band : "unknown",
                      ...(timing && { timing_source_id: timing.id }),
                    })
                  : Promise.reject(new Error("Review the evidence and enter the required details."));
            void save
              .then(
                () => {
                  setSelected("");
                  setMessage("Activity review saved.");
                  refresh();
                },
                (failure: Error) => {
                  setSelected("");
                  setMessage(failure.message);
                  refresh();
                },
              )
              .finally(() => setBusy(false));
          }}
        >
          <label>
            Activity{" "}
            <select
              className="v2-field"
              required
              value={selected}
              onChange={(event) => setSelected(event.currentTarget.value)}
            >
              <option value="">Choose an activity</option>
              {sources.map((item) => (
                <option key={item.id} value={item.id}>
                  {[item.label, item.on, item.kind === "qualification" ? item.detail : null]
                    .filter(Boolean)
                    .join(" · ")}
                </option>
              ))}
            </select>
          </label>
          {source?.kind === "qualification" && (
            <>
              {(source.detail || source.href) && (
                <p>
                  {source.detail} {source.href && <a href={source.href}>Open conversation</a>}
                </p>
              )}
              <label>
                Real estate need <textarea className="v2-field" required name="reason" maxLength={2000} />
              </label>
            </>
          )}
          {source?.kind === "trial" && (
            <>
              <label>
                Delivered approach{" "}
                <select className="v2-field" name="arm" required defaultValue="">
                  <option value="">Choose the approach</option>
                  {["Consultation", ...deliverables].map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </label>
              <label>
                Timing at delivery{" "}
                <select className="v2-field" key={source.id} name="timing" defaultValue="">
                  <option value="">{timingLabel.unknown}</option>
                  {source.timing_sources.map(({ id, band, label, on }) => (
                    <option key={id} value={id}>
                      {timingLabel[band]} · {label} · {on}
                    </option>
                  ))}
                </select>
              </label>
              {source.timing_sources.length > 0 && (
                <ul>
                  {source.timing_sources.map(({ id, href, label, on }) => (
                    <li key={id}>
                      <a href={href}>
                        {label} · {on}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
          {source && (
            <button type="submit" className="v2-btn v2-btn--primary" disabled={busy}>
              {source.kind === "qualification" ? "Qualify conversation" : "Save trial review"}
            </button>
          )}
        </form>
      )}
    </details>
  );
}

function OpportunityDetails({ client, id, held }: { client: OpportunityClient; id: string; held: boolean }) {
  const read = useCallback((signal: AbortSignal) => client.profile(id, signal), [client, id]);
  const { state, refresh } = useLeadRead(read);
  const [chosen, setChosen] = useState<DeliverableName>();
  const [comparing, setComparing] = useState(false);
  if (state.kind === "loading") return <p role="status">Loading opportunity…</p>;
  if (state.kind === "error")
    return (
      <p role="alert">
        {state.message}{" "}
        <button type="button" className="v2-btn v2-btn--secondary" onClick={refresh}>
          Retry
        </button>
      </p>
    );
  const { practice, insight, warm_paths, referral_gaps, review_sources, outreach_restriction } = state.data;
  const contactHeld = held || practice.contact === "do_not_contact";
  const researchOnly = contactHeld || practice.contact === "research" || outreach_restriction !== null;
  const deliverable = chosen ?? practice.suggestion?.deliverable ?? deliverables[0];
  const ask = (research: boolean) =>
    openDoc(`/doc-chats?lead=${id}`, {
      label: practice.name,
      question: research
        ? `Research ${practice.name} from permitted public sources. Cite each fact and date, review identity conflicts, and check ${practice.research.join(", ") || "the recorded practice facts"}. Keep this to internal research.`
        : `Brief me on ${practice.name}. Include why now, dated sources, unknowns, one next step and research to do.${researchOnly ? " Internal review only." : ""}`,
    });
  const evidence = practice.timing.evidence.filter((item) => item.kind !== "nearby");
  const nearby = practice.timing.evidence.filter((item) => item.kind === "nearby");
  return (
    <div className="lead-management-stack">
      <div className="lead-opportunity-actions">
        <span className="v2-tag">{timingLabel[practice.timing.band]}</span>
        <span className="v2-tag">{contactLabel[practice.contact]}</span>
        <button type="button" className="v2-btn v2-btn--primary" onClick={() => ask(false)}>
          Brief me
        </button>
        <button type="button" className="v2-btn v2-btn--secondary" onClick={() => ask(true)}>
          Refresh research
        </button>
        <button
          type="button"
          className="v2-btn v2-btn--secondary"
          onClick={() =>
            openDoc(`/doc-chats?lead=${id}`, {
              label: practice.name,
              question: `Propose a dated follow-up for ${practice.name}. Show the supporting record and ask me to confirm the action and date.${researchOnly ? " Internal research only." : ""}`,
            })
          }
        >
          Remind me later
        </button>
      </div>
      {!contactHeld && insight && <RecordInsightBlock insight={insight} />}
      {practice.timing.window && <p>{practice.timing.window.label}</p>}
      <h4>Timing evidence and changes</h4>
      {evidence.length ? (
        <ul>
          {evidence.map((item) => (
            <li key={item.id}>
              {item.text} ·{" "}
              <a href={item.href}>
                {item.label} · {item.on}
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p>No dated timing evidence.</p>
      )}
      {nearby.length > 0 && (
        <section>
          <h4>Nearby context</h4>
          <ul>
            {nearby.map((item) => (
              <li key={item.id}>
                <a href={item.href}>
                  {item.text} · {item.on}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
      {!!practice.research.length && <p>To verify: {practice.research.join(", ")}.</p>}
      <section>
        <h4>Warm paths</h4>
        {warm_paths.length ? (
          <ul>
            {warm_paths.map((path) => (
              <li key={path.id}>
                {path.state === "offered" && path.href.includes("&review=") ? (
                  <>
                    {path.name} · <a href={path.href}>Review introduction</a>
                  </>
                ) : (
                  <>
                    <a href={path.href}>{path.name}</a> ·{" "}
                    {path.state === "confirmed"
                      ? "Confirmed introduction"
                      : path.state === "offered"
                        ? "Offered introduction"
                        : "Willingness unconfirmed"}
                  </>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p>No recorded warm path.</p>
        )}
        {referral_gaps.map((gap) => (
          <p key={gap}>{gap}</p>
        ))}
      </section>
      {!contactHeld && <ReviewActivity client={client} id={id} sources={review_sources} refresh={refresh} />}
      {researchOnly ? (
        <p>Research only.</p>
      ) : (
        <>
          {practice.suggestion && (
            <p>
              {practice.suggestion.deliverable} · {practice.suggestion.reason}
            </p>
          )}
          <label>
            Deliverable{" "}
            <select
              className="v2-field"
              value={deliverable}
              onChange={(event) => {
                const value = deliverables.find((item) => item === event.currentTarget.value);
                if (value) setChosen(value);
              }}
            >
              {deliverables.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="v2-btn v2-btn--secondary"
            aria-expanded={comparing}
            onClick={() => setComparing(!comparing)}
          >
            Compare outreach
          </button>
          {comparing && <CompareOutreach client={client} id={id} deliverable={deliverable} />}
        </>
      )}
    </div>
  );
}

export function OpportunitySection({ client, id, held }: { client: OpportunityClient; id: string; held: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="lead-management-card lead-opportunity" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Opportunity</summary>
      {open && <OpportunityDetails client={client} id={id} held={held} />}
    </details>
  );
}
