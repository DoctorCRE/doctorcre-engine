import { useEffect, useId, useReducer, useRef, useState } from "react";
import { z } from "zod";
import { FILE_TERM_FIELDS, type TermChoices } from "../../../shared/offer-reconciliation.ts";

// Zod probes dynamic code support when compiling object schemas unless jitless is set.
z.config({ jitless: true });

const labels = {
  round: "Record new round",
  replace: "Replace itinerary",
  separate: "Add separate tour",
  dismiss: "Keep existing records",
};
const reviewAction = z.enum(["round", "replace", "separate", "dismiss"]);
const termField = z.enum(FILE_TERM_FIELDS);
const fileSource = z.object({
  field: termField,
  label: z.string(),
  email: z.string().nullable(),
  file: z.string(),
  document_name: z.string(),
  version: z.number().int().positive(),
  page: z.number().int().positive(),
  quote: z.string(),
  disputed: z.boolean(),
});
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
  sources: z.array(fileSource).optional(),
  disputed: z.array(termField).optional(),
  file_round: z.number().int().positive().nullable().optional(),
});
const inbox = z.object({ changes: z.array(change) });
const received = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "America/Chicago",
});
type Item = z.infer<typeof change>;
type FileSource = z.infer<typeof fileSource>;
type TermSource = NonNullable<TermChoices[FileSource["field"]]>;
// Two emails can carry the same report, so a choice belongs to one change at one version.
const choiceKey = (item: Item) => `${item.id}:${item.version}`;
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
  const [choices, setChoices] = useState<Record<string, TermChoices>>({});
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
    const use = action === "round" && item.disputed?.length ? choices[choiceKey(item)] : undefined;
    const intent = `${item.id}:${item.version}:${action}:${JSON.stringify(use ?? {})}`;
    const key = keys.current.get(intent) ?? crypto.randomUUID();
    keys.current.set(intent, key);
    try {
      const response = await port.request(`${path}/${item.id}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, version: item.version, idempotency_key: key, ...(use ? { use } : {}) }),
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
              {item.file_round && (
                <p>
                  This file is already filed as Round {item.file_round}. Reading it again cannot add a round or an
                  acceptance.
                </p>
              )}
              {item.sources?.length ? (
                <FileSources
                  sources={item.sources}
                  chosen={choices[choiceKey(item)] ?? {}}
                  canChoose={canSave && item.actions.includes("round")}
                  onChoose={(field, source) =>
                    setChoices((all) => ({ ...all, [choiceKey(item)]: { ...all[choiceKey(item)], [field]: source } }))
                  }
                />
              ) : null}
              {item.differences.length ? (
                <dl>
                  {item.differences.map((field) => (
                    <div key={field.label}>
                      <dt>{field.label}</dt>
                      <dd>Filed: {field.before}</dd>
                      <dd>
                        {item.sources?.length ? "Proposed" : "From email"}: {field.after}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : item.disputed?.length ? null : (
                <p>The current record matches this report.</p>
              )}
              {canSave && (
                <div className="dcc-actions">
                  {item.actions.map((value) => (
                    <button
                      key={value}
                      type="button"
                      className="btn btn-quiet"
                      disabled={
                        status !== "ready" ||
                        (value === "round" &&
                          Boolean(item.disputed?.some((field) => !choices[choiceKey(item)]?.[field])))
                      }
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

function FileSources({
  sources,
  chosen,
  canChoose,
  onChoose,
}: {
  sources: FileSource[];
  chosen: TermChoices;
  canChoose: boolean;
  onChoose(field: FileSource["field"], source: TermSource): void;
}) {
  const disputed = sources.filter((source) => source.disputed);
  const heading = useId();
  return (
    <section aria-labelledby={heading}>
      {disputed.length > 0 && (
        <p role="note">
          <strong>The email and the attached file disagree.</strong> Both stay on record. Nothing is filed until you
          choose which source to use for {disputed.map((source) => source.label).join(", ")}.
        </p>
      )}
      <h4 id={heading}>Terms read from the attached file</h4>
      <dl>
        {sources.map((source) => (
          <div key={source.field} data-disputed={source.disputed}>
            <dt>{source.label}</dt>
            <dd>Email says {source.email ?? "nothing"}</dd>
            <dd>
              File says <strong>{source.file}</strong> in {source.document_name}, version {source.version}, page{" "}
              {source.page}: <q>{source.quote}</q>
            </dd>
          </div>
        ))}
      </dl>
      {canChoose &&
        disputed.map((source) => (
          <fieldset key={source.field}>
            <legend>{source.label}: which source should be filed?</legend>
            <div className="dcc-actions">
              {(["email", "file"] as const).map((from) => (
                <button
                  key={from}
                  type="button"
                  className="btn btn-quiet"
                  aria-pressed={chosen[source.field] === from}
                  onClick={() => onChoose(source.field, from)}
                >
                  Use {from} · {from === "email" ? source.email : source.file}
                </button>
              ))}
            </div>
          </fieldset>
        ))}
    </section>
  );
}
