import { type FormEvent, useEffect, useRef, useState } from "react";
import type { DealWorkflowGuidance, DealWorkflowReferences } from "../../../shared/deals.ts";
import { type EvidenceItem, PHASES, partner, proofRecordLabel } from "./deal-plan-model.ts";
import { createBoundedRoot } from "./error-boundary.tsx";
import { businessDay } from "./js/business-date.ts";
import {
  type KnowledgeSource,
  KnowledgeSources,
  type KnowledgeValue,
  knowledgeDate,
  knowledgeSaveError,
  shownValue,
  words,
} from "./knowledge-values.tsx";

type Scope = {
  deal_kind?: string | null;
  practice_type?: string | null;
  practice_stage?: string | null;
  market_id?: string | null;
  market_city?: string | null;
  client_party_id?: string | null;
  deal_id?: string | null;
  workflow_id?: string | null;
  todo_key?: string | null;
};
type Override = { amount: string; upper_amount: string | null; reason: string; target: "deal" | "client" };
type Guidance = KnowledgeValue &
  DealWorkflowGuidance & {
    override?: Override | null;
    lender?: { program: string; chosen_deals: number; completed_deals: number } | null;
  };
type ReferenceState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "loaded"; items: Guidance[] }
  | { status: "error" };
type Todo = {
  id: string;
  label: string;
  status: string;
  position?: number;
  notes?: string | null;
  completion_mode?: "partner_checked" | "evidence";
  evidence_ref: string | null;
  evidence_items?: EvidenceItem[];
  settlement?: { state: string };
  finished_on: string | null;
  result_summary?: string | null;
  result_detail?: string | null;
  result_by?: string | null;
  result_at?: string | null;
  skip_reason?: string | null;
  guidance?: Guidance[];
};
type Step = {
  todo_key: string;
  phase: string;
  position: number;
  label: string;
  common: boolean;
  notes?: string | null;
};
const historyActions = {
  completed: "completed this to-do",
  reopened: "reopened this to-do",
  skipped: "skipped this to-do",
};
type TodoHistory = {
  todo_key: string;
  action: keyof typeof historyActions;
  actor: string;
  changed_at: string;
  reason: string | null;
};
const historyDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  dateStyle: "long",
  timeStyle: "short",
});
const resultDate = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", dateStyle: "medium" });
type Detail = {
  deal: { id: string; client_id?: string | null };
  next_deal_saves?: boolean;
  plan?: { todo_history?: TodoHistory[] };
  checklist?: {
    workflow?: { id: string; version: number; state: string; notes?: string | null; sources?: KnowledgeSource[] };
    phases: { id: string; label: string; items: Todo[] }[];
    reference_guidance?: Guidance[];
    has_reference_guidance?: boolean;
  };
};
type WorkflowRevision = {
  title: string;
  notes: string | null;
  steps: Step[];
  sources: KnowledgeSource[];
  scopes: Scope[];
  topics: { topic: string }[];
};
type Client = {
  getKnowledge: (item: string, version: number) => Promise<{ revision: WorkflowRevision }>;
  saveKnowledgeDraft: (item: string, args: object) => Promise<{ item_id: string; version: number }>;
  saveWorkflowOverride: (args: object) => Promise<unknown>;
  saveWorkflowTodo: (deal: string, todo: string, action: string, args: object) => Promise<unknown>;
};
type Target = { deal: string; title: string } & ({ item: string } | { clientPartyId: string });
type Props = Target & { ports: Client; read: () => Promise<Detail>; close: () => void; initial?: Detail };

function appliesTo(scope: Scope) {
  return [
    scope.deal_kind && words(scope.deal_kind),
    scope.practice_type && words(scope.practice_type),
    scope.practice_stage && words(scope.practice_stage),
    scope.market_city,
    scope.market_id && !scope.market_city && "Recorded market",
    scope.client_party_id && "This client",
    scope.deal_id && "This deal",
  ]
    .filter(Boolean)
    .join(" · ");
}

function GuidanceView({ guidance }: { guidance: Guidance }) {
  const value = shownValue(guidance);
  const conditions = guidance.conditions.map(appliesTo).filter(Boolean);
  return (
    <>
      <h3>{guidance.title}</h3>
      {guidance.freshness?.stale && <p>Stale · Review due {knowledgeDate(guidance.freshness.due_on)}</p>}
      {guidance.notes && <p>{guidance.notes}</p>}
      {value && (
        <p>
          {guidance.override ? "Sourced value · " : ""}
          {value}
        </p>
      )}
      {guidance.override && (
        <p>
          {guidance.override.target === "client" ? "Client value" : "Deal value"} ·{" "}
          {shownValue({ ...guidance, ...guidance.override, ratio: null })} · {guidance.override.reason}
        </p>
      )}
      {conditions.length > 0 && <p>Applies to {conditions.join(" or ")}</p>}
      {guidance.effective_on && <p>Effective {knowledgeDate(guidance.effective_on)}</p>}
      {guidance.last_checked_on && <p>Last checked {knowledgeDate(guidance.last_checked_on)}</p>}
      {guidance.lender && (
        <p>
          {guidance.lender.program} · {guidance.lender.chosen_deals} deals chosen · {guidance.lender.completed_deals}{" "}
          closed
        </p>
      )}
      <KnowledgeSources sources={guidance.sources} />
    </>
  );
}

function TodoHistoryView({ entries }: { entries: TodoHistory[] }) {
  if (!entries.length) return null;
  return (
    <section aria-label="To-do history">
      <h3>To-do history</h3>
      <ul>
        {entries.map((entry) => (
          <li key={`${entry.changed_at}:${entry.action}:${entry.actor}:${entry.reason ?? ""}`}>
            {words(entry.actor)} {historyActions[entry.action]} ·{" "}
            <time dateTime={entry.changed_at}>{historyDate.format(new Date(entry.changed_at))}</time>
            {entry.reason && ` · ${entry.reason}`}
          </li>
        ))}
      </ul>
    </section>
  );
}

function TodoResult({ todo }: { todo: Todo }) {
  const { result_summary, result_detail, result_at, result_by } = todo;
  const by = result_by === "mail_capture" ? "From email" : (partner(result_by ?? null) ?? words(result_by));
  const date = result_at ? resultDate.format(new Date(result_at)) : "";
  const meta = [by, date].filter(Boolean).join(" · ");
  return (
    <section aria-labelledby="workflowResult">
      <h3 id="workflowResult">Result</h3>
      {result_summary && <p className="workflow-summary">{result_summary}</p>}
      {result_detail && <p className="workflow-detail">{result_detail}</p>}
      {meta && <p className="workflow-meta">{meta}</p>}
    </section>
  );
}

function ProofStatus({ todo, done }: { todo: Todo; done: boolean }) {
  if (todo.status === "skipped") return null;
  if (todo.settlement?.state === "conflict") return <p>Conflicting proof. Check the records before confirming.</p>;
  if (
    todo.result_by === "mail_capture" &&
    !todo.evidence_items?.some(
      (item) => item.source_kind === "workflow_email" && (todo.settlement?.state !== "mail_reported" || item.completed),
    )
  )
    return <p>Email proof unavailable here.</p>;
  if (!done && (todo.result_summary || todo.result_detail))
    return <p>Partial progress. Completion still needs proof.</p>;
  if (!done && !todo.evidence_ref && !todo.evidence_items?.length)
    return (
      <p>
        {todo.completion_mode === "evidence"
          ? "Missing proof. Check the linked records."
          : "Awaiting partner confirmation."}
      </p>
    );
  return null;
}

function TodoEvidence({ items, reference }: { items: readonly EvidenceItem[]; reference: string | null }) {
  if (!items.length) return reference ? <p>{reference}</p> : null;
  const evidence = new Map<string, EvidenceItem>();
  for (const item of items) {
    const key = `${item.source_kind}:${item.source_id}`;
    if (!evidence.has(key)) evidence.set(key, item);
  }
  const today = businessDay();
  return (
    <>
      <h3>Evidence</h3>
      <ul className="workflow-evidence">
        {[...evidence].map(([key, item]) => (
          <li key={key}>
            <span className="workflow-meta">
              {proofRecordLabel(item, today)}
              {item.source_kind === "workflow_email" &&
                item.version &&
                ` · Playbook v${item.version} · ${item.completed ? "Completion" : "Progress"}`}
            </span>{" "}
            {item.source_kind === "workflow_email" ? <q>{item.detail}</q> : item.detail}
          </li>
        ))}
      </ul>
    </>
  );
}

type ResultDraft = { summary: string; detail: string };
type ResultChanges = Pick<Todo, "result_summary" | "result_detail">;

export function resultChanges(saved: ResultChanges, draft: ResultDraft): ResultChanges {
  const changes: ResultChanges = {};
  for (const [key, value] of [
    ["result_summary", draft.summary],
    ["result_detail", draft.detail],
  ] as const) {
    const next = value.trim();
    if (next !== (saved[key]?.trim() ?? "")) changes[key] = next || null;
  }
  return changes;
}

function ResultForm({
  todo,
  hasResult,
  canComplete,
  busy,
  save,
  cancel,
}: {
  todo: Todo;
  hasResult: boolean;
  canComplete: boolean;
  busy: boolean;
  save: (changes: ResultChanges, complete: boolean) => void;
  cancel: () => void;
}) {
  const [summary, setSummary] = useState(todo.result_summary ?? "");
  const [detail, setDetail] = useState(todo.result_detail ?? "");
  const disabled = busy || (!hasResult && !summary.trim() && !detail.trim());

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const changes = resultChanges(todo, { summary, detail });
    if (!Object.keys(changes).length) return cancel();
    const { nativeEvent } = event;
    save(changes, nativeEvent instanceof SubmitEvent && nativeEvent.submitter?.getAttribute("value") === "complete");
  }

  return (
    <form className="knowledge-form" aria-label="Result" onSubmit={submit}>
      <label className="wide">
        Summary
        <input
          name="summary"
          value={summary}
          disabled={busy}
          onChange={(event) => setSummary(event.currentTarget.value)}
        />
      </label>
      <label className="wide">
        Details
        <textarea
          name="detail"
          rows={4}
          value={detail}
          disabled={busy}
          onChange={(event) => setDetail(event.currentTarget.value)}
        />
      </label>
      <div className="knowledge-actions">
        <button className="btn btn-primary" type="submit" disabled={disabled}>
          Save result
        </button>
        {canComplete && !hasResult && (
          <button className="btn" type="submit" value="complete" disabled={disabled}>
            Save and complete
          </button>
        )}
        <button className="btn" type="button" disabled={busy} onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function OverrideForm({
  range,
  save,
  cancel,
  busy,
}: {
  range: boolean;
  save: (args: { amount: number; upper_amount?: number; reason: string }) => void;
  cancel: () => void;
  busy: boolean;
}) {
  return (
    <form
      className="knowledge-form"
      onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const reason = String(fields.get("reason") ?? "").trim();
        const upper = fields.get("upper_amount");
        if (!reason) return;
        save({ amount: Number(fields.get("amount")), ...(upper && { upper_amount: Number(upper) }), reason });
      }}
    >
      <label>
        Replacement value
        <input name="amount" type="number" step="any" required disabled={busy} />
      </label>
      {range && (
        <label>
          Upper value
          <input name="upper_amount" type="number" step="any" required disabled={busy} />
        </label>
      )}
      <label className="wide">
        Reason
        <textarea name="reason" required disabled={busy} />
      </label>
      <div className="knowledge-actions">
        <button className="btn btn-primary" type="submit" disabled={busy}>
          Save value
        </button>
        <button className="btn" type="button" disabled={busy} onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

const selectedSource = ({ locator, observed_on, document_id, activity_id, deal_id }: KnowledgeSource) => ({
  locator,
  observed_on,
  document_id,
  activity_id,
  deal_id,
});
const selectedScope = ({
  deal_kind,
  practice_type,
  practice_stage,
  market_id,
  market_city,
  client_party_id,
  deal_id,
  workflow_id,
  todo_key,
}: Scope) => ({
  deal_kind,
  practice_type,
  practice_stage,
  market_id,
  market_city,
  client_party_id,
  deal_id,
  workflow_id,
  todo_key,
});

async function proposeAddition(
  ports: Client,
  workflow: { id: string; version: number },
  clientPartyId: string,
  form: FormData,
) {
  const { revision } = await ports.getKnowledge(workflow.id, workflow.version);
  if (
    !revision ||
    !Array.isArray(revision.steps) ||
    !Array.isArray(revision.sources) ||
    !Array.isArray(revision.scopes) ||
    !Array.isArray(revision.topics)
  )
    throw Error("Workflow placements unavailable");
  const label = String(form.get("label") ?? "").trim();
  const notes = String(form.get("reason") ?? "").trim();
  const phase = String(form.get("phase") ?? "");
  const key = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
  if (!key || !notes || !Object.hasOwn(PHASES, phase)) throw Error("Missing addition details");
  const steps: Step[] = revision.steps.map(({ todo_key, phase, position, label, common, notes }: Step) => ({
    todo_key,
    phase,
    position,
    label,
    common,
    ...(notes != null && { notes }),
  }));
  const existing = steps.find((step) => step.todo_key === key);
  if (
    existing?.common ||
    revision.scopes.some((scope) => scope.todo_key === key && scope.client_party_id === clientPartyId)
  )
    return { kind: "already-present" } as const;
  if (existing && (existing.phase !== phase || existing.label.toLowerCase() !== label.toLowerCase()))
    return { kind: "same-key", step: existing } as const;
  if (!existing)
    steps.push({
      todo_key: key,
      phase,
      label,
      notes,
      common: false,
      position: Math.max(0, ...steps.filter((step) => step.phase === phase).map((step) => step.position)) + 1,
    });
  const present = (fields: Record<string, string | null | undefined>) =>
    Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null));
  const draft = await ports.saveKnowledgeDraft(workflow.id, {
    version: workflow.version,
    revision: present({ title: revision.title, notes: revision.notes }),
    steps,
    scopes: [
      ...revision.scopes.map((scope) => present(selectedScope(scope))),
      { todo_key: key, client_party_id: clientPartyId },
    ],
    sources: revision.sources.map((source) => present(selectedSource(source))),
    topics: revision.topics.map(({ topic }) => topic),
  });
  return { kind: "saved", draft } as const;
}

function isReferencePayload(value: unknown): value is DealWorkflowReferences {
  return typeof value === "object" && value !== null && Array.isArray(Reflect.get(value, "reference_guidance"));
}

async function fetchWorkflowReferences(deal: string, signal: AbortSignal): Promise<Guidance[]> {
  const { sessionFetch }: { sessionFetch: typeof fetch } = await import(
    new URL("./ui-private-session.generated.js", import.meta.url).href
  );
  const response = await sessionFetch(`/api/engine/deals/${encodeURIComponent(deal)}/workflow-references`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) throw new Error("Workflow references unavailable");
  const body: unknown = await response.json();
  if (!isReferencePayload(body)) throw new Error("Workflow references unavailable");
  return body.reference_guidance;
}

function WorkflowDialog(props: Props) {
  const [detail, setDetail] = useState(props.initial);
  const [failed, setFailed] = useState(false);
  const [selected, select] = useState("item" in props ? props.item : "");
  const [override, editOverride] = useState<string | null>(null);
  const [skip, editSkip] = useState(false);
  const [result, editResult] = useState(false);
  const [add, editAdd] = useState(false);
  const [draft, setDraft] = useState<{ item_id: string; version: number } | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [references, setReferences] = useState<ReferenceState>({ status: "idle" });
  const pending = useRef(false);
  const referencesAbort = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      referencesAbort.current?.abort();
      referencesAbort.current = null;
    },
    [],
  );

  useEffect(() => {
    if (props.initial) return;
    let active = true;
    void props.read().then(
      (next) => {
        if (active) setDetail(next);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [props.initial, props.read]);

  const isClient = "clientPartyId" in props;
  const client = isClient ? props.clientPartyId : null;
  const workflow = detail?.checklist?.workflow;
  const current = workflow?.state === "current" && Number.isInteger(workflow.version);
  const items = detail?.checklist?.phases.flatMap((phase) => phase.items.filter((todo) => todo.position != null)) ?? [];
  const todo = items.find((item) => item.id === selected);
  const done = todo?.status === "complete" || todo?.status === "received";
  const canComplete = !done && todo?.completion_mode === "partner_checked";
  const hasResult = Boolean(todo?.result_summary || todo?.result_detail);
  const canWrite = current && detail?.next_deal_saves === true;
  const canManageTodo = canWrite && !isClient && todo != null;
  const reset = () => {
    editSkip(false);
    editResult(false);
    editOverride(null);
    setMessage("");
  };

  async function save(operation: () => Promise<string>, refresh = true) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setMessage("");
    try {
      const result = await operation();
      reset();
      editAdd(false);
      setMessage(result);
      if (refresh) {
        try {
          setDetail(await props.read());
        } catch {
          setDetail(undefined);
          setFailed(true);
        }
      }
    } catch (error) {
      setMessage(knowledgeSaveError(error));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const progress = (action: "skip" | "complete" | "reopen" | "result", args: object, label: string) => {
    if (!todo) return;
    void save(async () => {
      await props.ports.saveWorkflowTodo(props.deal, todo.id, action, args);
      return label;
    });
  };

  function skipTodo(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get("reason") ?? "").trim();
    if (reason) progress("skip", { reason }, "To-do skipped.");
  }

  const embeddedReferences = detail?.checklist?.reference_guidance;
  const hasLazyReferences = embeddedReferences === undefined && detail?.checklist?.has_reference_guidance === true;
  const referenceItems = embeddedReferences ?? (references.status === "loaded" ? references.items : []);

  async function loadReferences() {
    if (!hasLazyReferences || referencesAbort.current || references.status === "loaded") return;
    const controller = new AbortController();
    referencesAbort.current = controller;
    setReferences({ status: "loading" });
    try {
      const items = await fetchWorkflowReferences(props.deal, controller.signal);
      if (!controller.signal.aborted) setReferences({ status: "loaded", items });
    } catch {
      if (!controller.signal.aborted) setReferences({ status: "error" });
    } finally {
      if (referencesAbort.current === controller) referencesAbort.current = null;
    }
  }

  return (
    <>
      <header>
        <h2 id="workflowDialogTitle">{todo?.label ?? props.title}</h2>
        <button className="btn" type="button" onClick={props.close} aria-label="Close workflow details">
          Close
        </button>
      </header>
      {!detail && <p role="status">{failed ? "Workflow is unavailable. Reopen to try again." : "Opening workflow…"}</p>}
      {detail && !current && (
        <p>
          {workflow?.state === "approval_pending"
            ? "Workflow is waiting for approval."
            : "No approved workflow for this deal."}
        </p>
      )}
      {current && isClient && (
        <>
          <label className="knowledge-form">
            To-do
            <select
              value={selected}
              disabled={busy}
              onChange={(event) => {
                select(event.currentTarget.value);
                reset();
              }}
            >
              <option value="">Choose a to-do</option>
              {items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          {canWrite && !add && (
            <button className="btn" type="button" onClick={() => editAdd(true)}>
              Add a to-do for this client
            </button>
          )}
          {add && workflow && client && (
            <form
              className="knowledge-form"
              onSubmit={(event) => {
                event.preventDefault();
                const fields = new FormData(event.currentTarget);
                void save(async () => {
                  const saved = await proposeAddition(props.ports, workflow, client, fields);
                  if (saved.kind === "already-present") return "This client already has that to-do.";
                  if (saved.kind === "same-key")
                    return `Use the existing “${saved.step.label}” in ${words(saved.step.phase)}, or choose a different name.`;
                  setDraft(saved.draft);
                  return "To-do draft saved.";
                }, false);
              }}
            >
              <label>
                To-do name
                <input name="label" required disabled={busy} />
              </label>
              <label>
                Phase
                <select aria-label="Phase" name="phase" required disabled={busy} defaultValue="">
                  <option value="">Choose a phase</option>
                  {Object.entries(PHASES).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="wide">
                Reason
                <textarea name="reason" required disabled={busy} />
              </label>
              <div className="knowledge-actions">
                <button className="btn btn-primary" type="submit" disabled={busy}>
                  Save to-do draft
                </button>
                <button className="btn" type="button" disabled={busy} onClick={() => editAdd(false)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
          {draft && (
            <p>
              <a href={`/knowledge?item=${encodeURIComponent(draft.item_id)}&version=${draft.version}`}>
                Open draft in Knowledge
              </a>
            </p>
          )}
        </>
      )}
      {current && workflow && todo && (
        <>
          <p>
            {done ? "Complete" : todo.status === "skipped" ? "Skipped" : "To do"}
            {todo.finished_on && ` · ${knowledgeDate(todo.finished_on)}`}
          </p>
          <ProofStatus todo={todo} done={done} />
          {hasResult && <TodoResult todo={todo} />}
          <TodoEvidence items={todo.evidence_items ?? []} reference={todo.evidence_ref} />
          {todo.skip_reason && <p>Skip reason · {todo.skip_reason}</p>}
          {todo.notes && <p>{todo.notes}</p>}
          {!isClient && (
            <TodoHistoryView
              entries={detail?.plan?.todo_history?.filter((entry) => entry.todo_key === todo.id) ?? []}
            />
          )}
          {canManageTodo && (
            <div className="knowledge-actions">
              {canComplete && (
                <button
                  className="btn"
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    progress("complete", { workflow_id: workflow.id, version: workflow.version }, "To-do completed.")
                  }
                >
                  Mark complete
                </button>
              )}
              {!result && (
                <button className="btn" type="button" disabled={busy} onClick={() => editResult(true)}>
                  {hasResult ? "Edit result" : "Add result"}
                </button>
              )}
              {!done && !todo.skip_reason && !skip && (
                <button className="btn" type="button" disabled={busy} onClick={() => editSkip(true)}>
                  Skip to-do
                </button>
              )}
              {(todo.skip_reason || (done && todo.completion_mode === "partner_checked")) && (
                <button
                  className="btn"
                  type="button"
                  disabled={busy}
                  onClick={() => progress("reopen", {}, "To-do reopened.")}
                >
                  Reopen to-do
                </button>
              )}
            </div>
          )}
          {result && (
            <ResultForm
              todo={todo}
              hasResult={hasResult}
              canComplete={canComplete}
              busy={busy}
              cancel={() => editResult(false)}
              save={(changes, complete) =>
                complete
                  ? progress(
                      "complete",
                      { workflow_id: workflow.id, version: workflow.version, ...changes },
                      "To-do completed.",
                    )
                  : progress("result", changes, "Result saved.")
              }
            />
          )}
          {skip && (
            <form className="knowledge-form" onSubmit={skipTodo}>
              <label className="wide">
                Reason for skipping
                <textarea name="reason" required disabled={busy} />
              </label>
              <div className="knowledge-actions">
                <button className="btn btn-primary" type="submit" disabled={busy}>
                  Save skip
                </button>
                <button className="btn" type="button" disabled={busy} onClick={() => editSkip(false)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
          {todo.guidance?.map((guidance) => {
            const key = `${guidance.item_id}:${guidance.version}`;
            return (
              <article key={key}>
                <GuidanceView guidance={guidance} />
                {canWrite &&
                  guidance.amount != null &&
                  (override === key ? (
                    <OverrideForm
                      range={guidance.upper_amount != null}
                      busy={busy}
                      cancel={() => editOverride(null)}
                      save={(args) =>
                        void save(async () => {
                          await props.ports.saveWorkflowOverride({
                            ...(client ? { client_party_id: client } : { deal_id: props.deal }),
                            todo_key: todo.id,
                            item_id: guidance.item_id,
                            version: guidance.version,
                            ...args,
                          });
                          return client ? "Client value saved." : "Deal value saved.";
                        })
                      }
                    />
                  ) : (
                    <button className="btn" type="button" disabled={busy} onClick={() => editOverride(key)}>
                      {client ? "Use a client value" : "Use a deal value"}
                    </button>
                  ))}
              </article>
            );
          })}
        </>
      )}
      {current &&
      (workflow?.notes ||
        workflow?.sources?.length ||
        embeddedReferences?.length ||
        detail?.checklist?.has_reference_guidance) ? (
        <details
          onToggle={(event) => {
            if (event.currentTarget.open) void loadReferences();
          }}
        >
          <summary>Workflow references</summary>
          {workflow?.notes && <p>{workflow.notes}</p>}
          <KnowledgeSources sources={workflow?.sources ?? []} />
          {hasLazyReferences && references.status === "loading" && <p role="status">Loading workflow references…</p>}
          {hasLazyReferences && references.status === "error" && (
            <>
              <p role="status">Workflow references are unavailable right now.</p>
              <button className="btn" type="button" onClick={() => void loadReferences()}>
                Try again
              </button>
            </>
          )}
          {referenceItems.map((guidance) => (
            <article key={`${guidance.item_id}:${guidance.version}`}>
              <GuidanceView guidance={guidance} />
            </article>
          ))}
        </details>
      ) : null}
      {message && <p role="status">{message}</p>}
    </>
  );
}

export function openWorkflowTodo(opener: HTMLElement, props: Omit<Props, "close"> & Target) {
  const dialog = document.createElement("dialog");
  dialog.className = "workflow-card";
  dialog.setAttribute("aria-labelledby", "workflowDialogTitle");
  document.body.append(dialog);
  const root = createBoundedRoot(dialog, "workflow-todo");
  const close = () => dialog.close();
  const end = () => close();
  root.render(<WorkflowDialog {...props} close={close} />);
  dialog.addEventListener(
    "close",
    () => {
      window.removeEventListener("doctorcre-session-invalidated", end);
      root.unmount();
      dialog.remove();
      if (opener.isConnected) opener.focus();
      else if ("item" in props)
        document.querySelector<HTMLElement>(`[data-workflow-todo="${CSS.escape(props.item)}"]`)?.focus();
    },
    { once: true },
  );
  window.addEventListener("doctorcre-session-invalidated", end, { once: true });
  dialog.showModal();
  return close;
}
