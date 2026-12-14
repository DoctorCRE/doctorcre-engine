import { useEffect, useReducer, useRef } from "react";
import { z } from "zod";

// Zod probes dynamic code support when compiling object schemas unless jitless is set.
z.config({ jitless: true });

const labels = {
  round: "Record new round",
  replace: "Replace itinerary",
  separate: "Add separate tour",
  dismiss: "Keep existing records",
};
const reviewAction = z.enum(["round", "replace", "separate", "dismiss"]);
const change = z.object({
  id: z.string().uuid(),
  version: z.string().regex(/^[a-f0-9]{64}$/),
  title: z.string(),
  subject: z.string(),
  evidence: z.string(),
  received_at: z.string(),
  reported_acceptance: z.boolean(),
  actions: z.array(reviewAction),
  differences: z.array(z.object({ label: z.string(), before: z.string(), after: z.string() })),
});
const inbox = z.object({ changes: z.array(change) });
const received = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "America/Chicago",
});
type Item = z.infer<typeof change>;
export type MailReviewPort = {
  request(path: string, init?: RequestInit): Promise<Response>;
  refresh(deal: string): void;
};

type ReviewState = {
  items: Item[];
  status: "loading" | "ready" | "saving" | "failed";
  generation: number;
  error: string;
};
type ReviewEvent =
  | { type: "loading" | "saving" | "failed" }
  | { type: "loaded"; items: Item[] }
  | { type: "retry"; error?: string }
  | { type: "uncertain" };

function reduceReview(state: ReviewState, event: ReviewEvent): ReviewState {
  switch (event.type) {
    case "loaded":
      return { ...state, items: event.items, status: "ready" };
    case "retry":
      return { ...state, generation: state.generation + 1, status: "loading", error: event.error ?? "" };
    case "uncertain":
      return { ...state, status: "ready", error: "Could not verify the save. Retry the same choice to check it." };
    case "saving":
      return { ...state, status: "saving", error: "" };
    default:
      return { ...state, status: event.type };
  }
}

export function MailChanges({ deal, port, canSave }: { deal: string; port: MailReviewPort; canSave: boolean }) {
  const path = `/api/engine/deals/${deal}/mail-changes`;
  const [{ items, status, generation, error }, dispatch] = useReducer(reduceReview, {
    items: [],
    status: "loading",
    generation: 0,
    error: "",
  });
  const dialog = useRef<HTMLDialogElement>(null);
  const keys = useRef(new Map<string, string>());
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    dispatch({ type: "loading" });
    port
      .request(path, { signal, cache: generation ? "reload" : "no-store" })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const result = inbox.parse(await response.json());
        if (signal.aborted) return;
        if (!result.changes.length) dialog.current?.close();
        dispatch({ type: "loaded", items: result.changes });
      })
      .catch(() => {
        if (!signal.aborted) dispatch({ type: "failed" });
      });
    return () => controller.abort();
  }, [path, port, generation]);

  async function decide(item: Item, action: z.infer<typeof reviewAction>) {
    dispatch({ type: "saving" });
    const intent = `${item.id}:${item.version}:${action}`;
    const key = keys.current.get(intent) ?? crypto.randomUUID();
    keys.current.set(intent, key);
    try {
      const response = await port.request(`${path}/${item.id}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, version: item.version, idempotency_key: key }),
      });
      if (!response.ok) {
        dispatch({
          type: "retry",
          error:
            response.status === 409
              ? "The saved record changed. Check the latest values before deciding again."
              : "Could not record this choice. Check the source and try again.",
        });
      } else {
        port.refresh(deal);
        dispatch({ type: "retry" });
      }
    } catch {
      dispatch({ type: "uncertain" });
    }
  }
  if (!items.length)
    return status === "failed" ? (
      <button type="button" className="dcc-link" onClick={() => dispatch({ type: "retry" })}>
        Could not load email changes. Retry
      </button>
    ) : null;
  return (
    <div>
      <button
        className="dcc-court dcc-suggested"
        type="button"
        aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}
      >
        Review email changes ({items.length})
      </button>
      <dialog className="dcc-drawer" aria-labelledby="mail-review-title" ref={dialog}>
        <header className="dcc-drawer-head">
          <h2 id="mail-review-title">Review email changes</h2>
          <button type="button" className="btn btn-quiet" onClick={() => dialog.current?.close()}>
            Close
          </button>
        </header>
        <div className="dcc-drawer-body">
          <p>These choices update the deal record only. They send no messages and give no authority to negotiate.</p>
          {error && <p role="alert">{error}</p>}
          {status === "failed" && (
            <button type="button" className="dcc-link" onClick={() => dispatch({ type: "retry" })}>
              Could not refresh changes. Retry
            </button>
          )}
          {items.map((item) => (
            <section className="dcc-drawer-phase dcc-mail-change" key={item.id}>
              <h3>{item.title}</h3>
              <p className="dcc-caption">
                {item.subject} · {received.format(new Date(item.received_at))} CT
              </p>
              <blockquote>{item.evidence}</blockquote>
              {item.reported_acceptance && (
                <p>Acceptance reported by email. Verify that the parties already agreed before recording it.</p>
              )}
              {item.differences.length ? (
                <table>
                  <thead>
                    <tr>
                      <th>Field</th>
                      <th>Filed</th>
                      <th>From email</th>
                    </tr>
                  </thead>
                  <tbody>
                    {item.differences.map((field) => (
                      <tr key={field.label}>
                        <th scope="row">{field.label}</th>
                        <td>{field.before}</td>
                        <td>{field.after}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p>The current record matches this report.</p>
              )}
              {canSave && (
                <div className="dcc-actions">
                  {item.actions.map((value) => (
                    <button
                      key={value}
                      type="button"
                      className="btn btn-quiet"
                      disabled={status !== "ready"}
                      onClick={() => void decide(item, value)}
                    >
                      {value === "round" && item.reported_acceptance ? "Record verified acceptance" : labels[value]}
                    </button>
                  ))}
                </div>
              )}
            </section>
          ))}
        </div>
      </dialog>
    </div>
  );
}
