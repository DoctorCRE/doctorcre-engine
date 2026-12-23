import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import { DocRecordPicker, DocReply } from "./doc-chat-display.tsx";
import { Icon, icons } from "./doc-chat-icons.tsx";
import { childPath, conversationPath, type TextDraft, validQuestion } from "./doc-chat-launch.ts";
import { type ChildJob, childBatch, childJob, type PickerRecord } from "./doc-chat-schemas.ts";
import { DocRequestFailed } from "./doc-email-card.tsx";
import { createLeadClient, type EnrollmentPreview, useLeadMutation, useLeadRead } from "./lead-management/client.ts";

type DocFetch = <T>(
  path: string,
  schema: z.ZodType<T>,
  options?: { body?: object; signal?: AbortSignal; boundRead?: boolean },
) => Promise<T>;

const childStatus = {
  queued: "Queued",
  working: "Working",
  ready: "Ready",
  needs_answer: "Needs answer",
  failed: "Failed",
  cancelled: "Cancelled",
} satisfies Record<ChildJob["state"], string>;

function activeChild({ state }: ChildJob) {
  return state === "queued" || state === "working" || state === "needs_answer";
}

type ChildAction = { kind: "answer"; question_id: string; answer: string } | { kind: "retry" } | { kind: "cancel" };

const leadClient = createLeadClient();

export function ReviewedPreview({ jobs }: { jobs: ChildJob[] }) {
  const { state } = useLeadRead(leadClient.sequences);
  const { busy, error, run } = useLeadMutation();
  const [sequenceId, setSequenceId] = useState("");
  const [preview, setPreview] = useState<EnrollmentPreview>();
  const [approval, setApproval] = useState("");
  const jobFor = (lead: string) => jobs.find(({ lead_id }) => lead_id === lead)?.queue_position;
  if (state.kind !== "ready") return state.kind === "error" && <p role="alert">{state.message}</p>;
  const active = state.data.sequences.filter(({ active, steps }) => active && steps.length);
  const sequence = active.find(({ id }) => id === sequenceId) ?? active[0];
  if (!sequence) return <p>No active sequence can take these leads.</p>;
  if (approval) return <p role="status">{approval}</p>;
  return (
    <section className="doc-chat__job-detail" aria-label="Reviewed leads preview">
      {error && <p role="alert">{error}</p>}
      {preview ? (
        <>
          <p role="status">
            {preview.previews.length} {preview.previews.length === 1 ? "message" : "messages"} to review
          </p>
          {preview.missing_contact.length > 0 && (
            <p>
              No email on file for job{" "}
              {preview.missing_contact.map(({ candidate_id }) => `#${jobFor(candidate_id)}`).join(", ")}. Add one on the
              lead before it can join.
            </p>
          )}
          {preview.excluded.length > 0 && (
            <p>
              Not added: {preview.excluded.map(({ candidate_id }) => `#${jobFor(candidate_id)}`).join(", ")}. Open
              Campaigns for the reason.
            </p>
          )}
          {preview.previews.map((message) => (
            <details key={`${message.recipient_email}:${message.step_order}`}>
              <summary>
                Touch {message.step_order} · {message.recipient_email} · {message.subject}
              </summary>
              <p>{message.body}</p>
            </details>
          ))}
          <button
            className="v2-btn v2-btn--primary"
            type="button"
            disabled={busy || !preview.previews.length}
            onClick={() =>
              void run(async () => {
                const result = await leadClient.approve(preview, false);
                setApproval(
                  "replayed" in result
                    ? "These leads were already approved."
                    : `${result.approved} enrolled · ${result.sends_queued} sends scheduled`,
                );
              })
            }
          >
            Approve these messages
          </button>
        </>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () =>
              setPreview(await leadClient.enroll(sequence.id, { child_job_ids: jobs.map(({ id }) => id) }, false)),
            );
          }}
        >
          <label>
            Sequence
            <select value={sequence.id} onChange={(event) => setSequenceId(event.currentTarget.value)}>
              {active.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <button className="v2-btn v2-btn--primary" type="submit" disabled={busy}>
            Preview {jobs.length} reviewed {jobs.length === 1 ? "lead" : "leads"}
          </button>
        </form>
      )}
    </section>
  );
}

export function LeadJobAnswer({
  question,
  busy,
  focusOnOpen,
  onAnswer,
}: {
  question: NonNullable<ChildJob["question"]>;
  busy: boolean;
  focusOnOpen: boolean;
  onAnswer(answer: string): void;
}) {
  const [answer, setAnswer] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (focusOnOpen) input.current?.focus();
  }, [focusOnOpen]);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && validQuestion(answer)) onAnswer(answer.trim());
      }}
    >
      <p>{question.text}</p>
      <label>
        Answer for Doc
        <textarea ref={input} value={answer} rows={2} onChange={(event) => setAnswer(event.currentTarget.value)} />
      </label>
      <button className="v2-btn v2-btn--secondary" type="submit" disabled={busy || !validQuestion(answer)}>
        Send answer
      </button>
    </form>
  );
}

export function LeadJobCount({ total, waiting }: { total: number; waiting: number }) {
  return (
    total > 0 && (
      <span className="doc-chat__jobs-count">
        {total} total
        {waiting > 0 && (
          <>
            {" · "}
            <span className="doc-chat__jobs-waiting">
              {waiting} {waiting === 1 ? "needs" : "need"} an answer
            </span>
          </>
        )}
      </span>
    )
  );
}

export function LeadJobs({
  chatId,
  parent,
  jobs,
  initialJob,
  initialQuestion,
  onCloseAdd,
  onJobs,
  childKeyStorage,
  docFetch,
}: {
  chatId: string;
  parent: string | undefined;
  jobs: ChildJob[];
  initialJob: string | undefined;
  initialQuestion: string | undefined;
  onCloseAdd(): void;
  onJobs(jobs: ChildJob[]): void;
  childKeyStorage(jobId: string): TextDraft | undefined;
  docFetch: DocFetch;
}) {
  const [selected, setSelected] = useState(initialJob);
  const [reviewed, setReviewed] = useState<ReadonlySet<string>>(new Set());
  // A phone folds the queue to its heading line so the conversation keeps the screen.
  const [shown, setShown] = useState(false);
  const [picking, setPicking] = useState(false);
  const [leads, setLeads] = useState<PickerRecord[]>([]);
  const [prompt, setPrompt] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController>(null);
  const usedKeys = useRef(new Map<string, string>());
  const batch = useRef<{ signature: string; jobs: { idempotency_key: string; lead_id: string; prompt: string }[] }>(
    null,
  );
  const detail = useRef<HTMLElement>(null);
  const opened = jobs.find(({ id }) => id === selected);
  const retried = new Set(jobs.map((job) => job.retry_of));

  useLayoutEffect(() => {
    if (opened?.id) detail.current?.scrollIntoView({ block: "start" });
  }, [opened?.id]);

  useEffect(() => () => request.current?.abort(), []);

  async function write(work: (signal: AbortSignal) => Promise<ChildJob[]>, after?: () => void) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setBusy(true);
    setNotice("");
    try {
      const updated = await work(signal);
      if (signal.aborted) return;
      if (updated.some((job) => job.conversation_id !== chatId)) throw Error("Job belongs to a different conversation");
      onJobs(updated);
      after?.();
    } catch (error) {
      if (signal.aborted) return;
      const reason =
        error instanceof DocRequestFailed && z.object({ reason: z.string() }).safeParse(error.payload).data?.reason;
      setNotice(
        reason === "child_queue_full"
          ? "Your lead job queue is full. Try again when a slot opens."
          : reason === "held_by_partner"
            ? "Another partner is working one of these leads. Remove it and queue the rest."
            : "Couldn’t confirm this lead job change. Try again.",
      );
    } finally {
      request.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }

  function queueJobs() {
    if (!parent || !leads.length || !validQuestion(prompt)) return;
    const signature = JSON.stringify([parent, prompt.trim(), ...leads.map(({ ref }) => ref.id)]);
    if (batch.current?.signature !== signature) {
      batch.current = {
        signature,
        jobs: leads.map(({ ref }) => ({
          idempotency_key: crypto.randomUUID(),
          lead_id: ref.id,
          prompt: prompt.trim(),
        })),
      };
    }
    const body = { jobs: batch.current.jobs };
    void write(
      async (signal) =>
        (await docFetch(`${conversationPath(chatId)}/turns/${parent}/child-jobs`, childBatch, { body, signal }))
          .child_jobs,
      () => {
        batch.current = null;
        setLeads([]);
        setPrompt("");
        setShown(true);
        onCloseAdd();
      },
    );
  }

  function change(job: ChildJob, { kind, ...fields }: ChildAction) {
    void write(async (signal) => {
      const storage = kind === "retry" ? childKeyStorage(job.id) : undefined;
      let body: object = fields;
      if (kind === "retry") {
        const key = usedKeys.current.get(job.id) ?? z.guid().safeParse(storage?.read()).data ?? crypto.randomUUID();
        usedKeys.current.set(job.id, key);
        storage?.write(key);
        body = { idempotency_key: key };
      }
      const updated = await docFetch(`${childPath(job.id)}/${kind}`, childJob, { body, signal });
      if (kind === "retry" ? updated.retry_of !== job.id : updated.id !== job.id)
        throw Error("Unexpected lead job receipt");
      return [updated];
    });
  }

  if (!parent && !jobs.length) return null;
  const expanded = shown || !!parent || !!opened;
  const waiting = jobs.filter((job) => job.state === "needs_answer").length;
  const reviewedJobs = jobs.filter((job) => job.state === "ready" && reviewed.has(job.id));

  return (
    <section id="docLeadJobs" className="doc-chat__lead-jobs" aria-label="Lead jobs" data-shown={expanded || undefined}>
      <div className="doc-chat__jobs-head">
        <h2>Lead jobs</h2>
        <LeadJobCount total={jobs.length} waiting={waiting} />
        {!parent && (
          <button
            className="v2-btn v2-btn--quiet doc-chat__jobs-toggle"
            type="button"
            aria-expanded={expanded}
            aria-controls="docLeadJobs"
            onClick={() => {
              if (expanded) setSelected(undefined);
              setShown(!expanded);
            }}
          >
            {expanded ? "Hide" : "Show"}
          </button>
        )}
      </div>
      {notice && <p role="alert">{notice}</p>}
      {parent && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            queueJobs();
          }}
        >
          <p>Up to five active jobs across chats. Doc runs two at a time.</p>
          <label>
            Instructions for each lead
            <textarea
              rows={2}
              value={prompt}
              disabled={busy}
              onChange={(event) => setPrompt(event.currentTarget.value)}
            />
          </label>
          {leads.length > 0 && (
            <ul aria-label="Selected leads">
              {leads.map(({ ref, label, city }) => (
                <li key={ref.id}>
                  <span>{[label, city].filter(Boolean).join(" · ")}</span>
                  <button
                    type="button"
                    className="v2-btn v2-btn--quiet"
                    aria-label={`Remove ${label}`}
                    disabled={busy}
                    onClick={() => setLeads((rows) => rows.filter((row) => row.ref.id !== ref.id))}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="doc-chat__job-actions">
            <button
              type="button"
              className="v2-btn v2-btn--secondary"
              disabled={busy || leads.length >= 5}
              onClick={() => setPicking(true)}
            >
              Pick a lead
            </button>
            <button
              type="submit"
              className="v2-btn v2-btn--primary"
              disabled={busy || !leads.length || !validQuestion(prompt)}
            >
              Queue lead jobs
            </button>
          </div>
        </form>
      )}
      {picking && (
        <DocRecordPicker
          leadOnly
          picked={leads.map(({ ref }) => ref.id)}
          docFetch={docFetch}
          onClose={() => setPicking(false)}
          onPick={(record) => setLeads((rows) => [...rows, record])}
        />
      )}
      {opened && (
        <section ref={detail} className="doc-chat__job-detail" aria-label={`Job #${opened.queue_position}`}>
          <div className="doc-chat__job-heading">
            <h3>Job #{opened.queue_position}</h3>
            <button className="v2-btn v2-btn--quiet" type="button" onClick={() => setSelected(undefined)}>
              Close job
            </button>
          </div>
          <p>{opened.prompt}</p>
          {opened.question && (
            <LeadJobAnswer
              key={opened.question.id}
              question={opened.question}
              busy={busy}
              focusOnOpen={opened.id === initialJob && opened.question.id === initialQuestion}
              onAnswer={(answer) => {
                if (opened.question) change(opened, { kind: "answer", question_id: opened.question.id, answer });
              }}
            />
          )}
          {opened.result && <DocReply text={opened.result.text} />}
        </section>
      )}
      {jobs.length > 0 && (
        <ol aria-label="Job queue" className="doc-chat__job-queue">
          {jobs.map((job) => {
            const mainClass = job.question
              ? "v2-btn v2-btn--primary doc-chat__job-main"
              : "v2-btn v2-btn--secondary doc-chat__job-main";
            return (
              <li key={job.id}>
                <div className="doc-chat__job-heading">
                  <span className="doc-chat__job-state" data-state={job.state}>
                    {job.state === "working" && <Icon path={icons.spinner} />}
                    {childStatus[job.state]}
                  </span>
                </div>
                <p>{job.prompt.replace(/\.\s*$/, "")}</p>
                <div className="doc-chat__job-actions">
                  <button
                    className={mainClass}
                    type="button"
                    aria-expanded={opened === job}
                    onClick={() => setSelected(opened === job ? undefined : job.id)}
                  >
                    {job.question ? "Answer" : job.result ? "View result" : "View details"}
                  </button>
                  {job.state === "failed" && !retried.has(job.id) && (
                    <button
                      className="v2-btn v2-btn--secondary"
                      type="button"
                      disabled={busy}
                      onClick={() => change(job, { kind: "retry" })}
                    >
                      Retry
                    </button>
                  )}
                  <a className="v2-btn v2-btn--quiet" href={`/leads?lead=${job.lead_id}`}>
                    Open lead
                  </a>
                  {job.state === "ready" && (
                    <label>
                      <input
                        type="checkbox"
                        checked={reviewed.has(job.id)}
                        onChange={(event) => {
                          const next = new Set(reviewed);
                          if (event.currentTarget.checked) next.add(job.id);
                          else next.delete(job.id);
                          setReviewed(next);
                        }}
                      />
                      Reviewed
                    </label>
                  )}
                  {activeChild(job) && (
                    <button
                      className="v2-btn v2-btn--quiet doc-chat__job-cancel"
                      type="button"
                      disabled={busy}
                      onClick={() => change(job, { kind: "cancel" })}
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {reviewedJobs.length > 0 && <ReviewedPreview key={reviewedJobs.map(({ id }) => id).join()} jobs={reviewedJobs} />}
    </section>
  );
}
