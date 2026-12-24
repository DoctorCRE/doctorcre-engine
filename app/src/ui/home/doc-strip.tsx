import { useRef, useState } from "react";
import { type DocWorkUndo, queueFailedDocWork, type readDocStrip, undoDocWork } from "./doc-work-client.ts";

const jobNames: Record<string, string> = {
  date_ahead: "date reminders",
  development_match: "development matches",
  deal_no_next_step: "missing next steps",
  deal_quiet: "quiet-deal follow-ups",
  email_unanswered: "unanswered email",
  signed_document_filed: "signed documents",
  call_finished: "call follow-ups",
  portal_upload: "portal uploads",
  website_inquiry: "website inquiries",
  collector_failed: "source checks",
  weekly_practice_list: "weekly practice suggestions",
  weekly_call: "weekly call extraction",
  weekly_update: "weekly deal updates",
};

const failureReasons = new Map(
  Object.entries({
    lapsed_three_attempts: "Timed out after 3 tries",
    timeout: "Timed out",
    stalled: "Mac run stalled",
    runner_unavailable: "Mac wasn’t reachable",
    runner_error: "Mac run stopped with an error",
    startup_failed: "Mac run couldn’t start",
    signed_out: "Mac needs to sign in again",
    plan_limited: "Hit the plan’s usage limit",
    budget_exceeded: "Hit daily limit",
    ceiling: "Hit its time or spend limit",
    model_unavailable: "Model wasn’t available",
    invalid_output: "Couldn’t read Doc’s answer",
    invalid_result: "Doc’s answer couldn’t be used",
    stale_source: "Record changed while Doc worked",
    unsupported_codec: "Recording format not supported",
    no_speech: "No speech in the recording",
    missing_audio: "Recording audio is missing",
    missing_facts: "Missing required facts",
  }),
);

export type DocWorkNotice = { message: string; undo: DocWorkUndo[] };

export function DocStrip({
  data,
  notice,
  announce,
  refresh,
  disabled,
  readOnly,
}: {
  data: Awaited<ReturnType<typeof readDocStrip>> | undefined;
  notice: DocWorkNotice | null;
  announce: (notice: DocWorkNotice) => void;
  refresh: () => Promise<unknown>;
  disabled: boolean;
  readOnly: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const action = useRef(false);
  const attempts = useRef(new Map<string, string>());
  const status = data?.status;
  const working = status?.working_count ? `Doc is working on ${status.working_count}` : null;
  const waiting = status?.waiting_count ? `Waiting for your Mac · ${status.waiting_count}` : null;
  const failed = status?.failed_count ? `Doc couldn’t finish ${status.failed_count}` : null;
  async function queueAgain(id: string) {
    if (action.current) return;
    action.current = true;
    setBusy(true);
    const key = attempts.current.get(id) ?? crypto.randomUUID();
    attempts.current.set(id, key);
    try {
      await queueFailedDocWork(id, key);
      await refresh();
      attempts.current.delete(id);
      announce({ message: "Work queued for Doc.", undo: [] });
    } catch (error) {
      announce({ message: error instanceof Error ? error.message : "Doc couldn’t confirm the retry.", undo: [] });
    } finally {
      action.current = false;
      setBusy(false);
    }
  }
  async function undo(entries: DocWorkUndo[]) {
    if (action.current) return;
    action.current = true;
    setBusy(true);
    try {
      const outcomes = await Promise.allSettled(entries.map(undoDocWork));
      const remaining = entries.filter((_, index) => {
        const outcome = outcomes[index];
        return outcome?.status !== "fulfilled" || !outcome.value;
      });
      announce({
        message: remaining.length
          ? remaining.length === entries.length
            ? "Undo couldn’t be confirmed. Check the steps before trying again."
            : "Some steps were undone. Check the remaining steps before trying again."
          : "Saved steps undone.",
        undo: remaining,
      });
      await refresh();
    } finally {
      action.current = false;
      setBusy(false);
    }
  }

  const extractions = data?.extractions ?? [];
  if (!working && !waiting && !failed && !extractions.length && !notice && !data?.offers.length && !data?.unavailable)
    return null;
  return (
    <section className="home-doc-strip" aria-label="Doc work status">
      {(working || waiting) && (
        <div role="status">
          {working}
          {working && waiting && " · "}
          {waiting && <a href="/status">{waiting}</a>}
        </div>
      )}
      {extractions.map(({ id, title, state }) => (
        <div key={id} role="status">
          {title ?? "Weekly call extraction"} · {state === "working" ? "Working" : "Waiting for Mac"}
        </div>
      ))}
      {failed && (
        <details>
          <summary>{failed}</summary>
          {status?.failed_items.map(({ id, title, kind, failure }) => (
            <div className="home-doc-strip-action" key={id}>
              <span>
                {title ?? jobNames[kind] ?? "Doc work"}
                {failure ? ` · ${failureReasons.get(failure) ?? "Couldn’t finish automatically"}` : ""}
              </span>
              {!readOnly && (
                <button
                  type="button"
                  className="v2-btn v2-btn--quiet"
                  disabled={disabled || busy}
                  aria-label={`Retry ${title ?? jobNames[kind] ?? "Doc work"}`}
                  onClick={() => void queueAgain(id)}
                >
                  Retry
                </button>
              )}
            </div>
          ))}
        </details>
      )}
      {!readOnly &&
        data?.offers.map(({ job_kind }) => (
          <div key={job_kind}>
            Pause suggestion · {jobNames[job_kind] ?? "Doc work"}
            {" · "}
            <a href="/settings#docPreferences">Doc preferences</a>
          </div>
        ))}
      {data?.unavailable && <div aria-live="polite">Some Doc work status is unavailable.</div>}
      {notice && (
        <div className="home-doc-strip-action">
          <span role="status">{notice.message}</span>
          {!readOnly && notice.undo.length > 0 && (
            <button
              type="button"
              className="v2-btn v2-btn--quiet"
              disabled={disabled || busy}
              onClick={() => void undo(notice.undo)}
            >
              Undo
            </button>
          )}
        </div>
      )}
    </section>
  );
}
