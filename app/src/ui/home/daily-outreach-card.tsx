import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";
import type { AttributedDraft } from "../../../../shared/doc.ts";
import type { LeadDailyOutreach } from "../../../../shared/lead-management-wire.ts";
import { DraftSteering } from "../draft-steering.tsx";
import {
  createLeadClient,
  type LeadClient,
  leadProfileHref,
  useLeadMutation,
  verticalLabels,
} from "../lead-management/client.ts";
import { DocSpark } from "./doc-spark.tsx";
import { EmailVoiceCues, emailVoiceFindings } from "./email-voice-cues.tsx";
import { outreachPreview } from "./outreach-text.ts";
import { DisclosureChevron, OpenArrow } from "./queue-icons.tsx";

const OUTREACH_QUERY_KEY = ["home-daily-outreach"] as const;
const defaultClient = createLeadClient();

type PrepareStore = Pick<Storage, "getItem" | "setItem">;
type Approval = { date: string; count: number; firstAt: string | null };

const centralDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" });
const sendDay = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  weekday: "short",
  month: "short",
  day: "numeric",
});

function touchOneTiming({ date, firstAt }: Approval) {
  if (!firstAt || centralDate.format(new Date(firstAt)) === date) return "Touch 1 starts today through Outlook";
  return `Touch 1 goes out through Outlook in the next send window, ${sendDay.format(new Date(firstAt))}`;
}

async function todaysOutreach(client: LeadClient, store: PrepareStore, readOnly: boolean, signal: AbortSignal) {
  const today = await client.dailyOutreach(signal);
  const asked = `doctorcre-daily-outreach:${today.date}`;
  if (today.state !== "unprepared" || readOnly || store.getItem(asked)) return today;
  store.setItem(asked, "1");
  return client.prepareDailyOutreach().catch(() => today);
}

type OutreachDraft = LeadDailyOutreach["drafts"][number];
const readyBatch = (batch: LeadDailyOutreach | undefined) =>
  batch?.state === "ready" && batch.preview_fingerprint ? batch : null;
export const readyOutreachDrafts = (batch: LeadDailyOutreach | undefined) => readyBatch(batch)?.drafts ?? [];
type DraftEdit = {
  enrollmentId: string;
  fingerprint: string;
  idempotencyKey: string;
  text: AttributedDraft;
  undo?: AttributedDraft | undefined;
};

/** Today's drafted lead emails for Home: the queue lists them and the picked one fills the detail pane. */
export function useDailyOutreach({
  enabled,
  readOnly,
  client = defaultClient,
  store,
}: {
  enabled: boolean;
  readOnly: boolean;
  client?: LeadClient;
  store?: PrepareStore;
}) {
  const cache = useQueryClient();
  const read = useQuery({
    queryKey: OUTREACH_QUERY_KEY,
    queryFn: ({ signal }) => todaysOutreach(client, store ?? sessionStorage, readOnly, signal),
    enabled,
  });
  const [approved, setApproved] = useState<Approval | null>(null);
  const [pickedId, setPickedId] = useState<string | null>(null);
  // An open edit always belongs to the picked draft: picking anything else discards it.
  const [draftEdit, setEdit] = useState<DraftEdit | null>(null);
  const { busy, error, run } = useLeadMutation();
  const batch = read.data;
  // A confirmation belongs to its day; the next day's read shows that day's batch.
  const confirmed = approved && approved.date === batch?.date ? approved : null;
  const ready = confirmed ? null : readyBatch(batch);
  const drafts = ready?.drafts ?? [];
  const picked = drafts.find(({ enrollment_id }) => enrollment_id === pickedId) ?? null;
  const fingerprint = ready?.preview_fingerprint ?? undefined;
  const edit = picked?.enrollment_id === draftEdit?.enrollmentId ? draftEdit : null;
  const pick = (enrollmentId: string | null) => {
    setEdit(null);
    setPickedId(enrollmentId);
  };

  // Skip acts on the open draft, so the pane moves to the draft that takes its place unless the partner moved on.
  const skip = (enrollmentId: string) =>
    void run(async () => {
      const at = drafts.findIndex(({ enrollment_id }) => enrollment_id === enrollmentId);
      const next = await client.skipDailyDraft(enrollmentId);
      cache.setQueryData(OUTREACH_QUERY_KEY, next);
      const left = next.state === "ready" ? next.drafts : [];
      setPickedId((open) =>
        open === enrollmentId ? (left[Math.min(at, left.length - 1)]?.enrollment_id ?? null) : open,
      );
    });
  // The saved batch carries the new fingerprint; an answer after the partner moved on leaves the pane alone.
  const save = () =>
    void run(async () => {
      if (!edit) return;
      try {
        const refreshed = await client.editDailyDraft({
          enrollment_id: edit.enrollmentId,
          preview_fingerprint: edit.fingerprint,
          idempotency_key: edit.idempotencyKey,
          ...edit.text,
        });
        await cache.cancelQueries({ queryKey: OUTREACH_QUERY_KEY });
        cache.setQueryData(OUTREACH_QUERY_KEY, refreshed);
        setEdit((open) => (open === edit ? null : open));
      } catch (cause) {
        void read.refetch();
        throw cause;
      }
    });
  const approve = () =>
    void run(async () => {
      if (!ready?.preview_fingerprint) return;
      const { date, preview_fingerprint } = ready;
      try {
        const result = await client.approveDailyOutreach(preview_fingerprint);
        setApproved(
          "replayed" in result
            ? { date, count: drafts.length, firstAt: null }
            : { date, count: result.approved, firstAt: result.first_scheduled_at },
        );
      } catch (cause) {
        void read.refetch();
        throw cause;
      }
    });
  return { drafts, confirmed, picked, pick, skip, approve, edit, setEdit, save, busy, error, fingerprint };
}
export type DailyOutreach = ReturnType<typeof useDailyOutreach>;

function BatchWording({ drafts }: { drafts: readonly OutreachDraft[] }) {
  const count = drafts.filter((draft) => {
    const { touch } = outreachPreview(draft);
    return touch && emailVoiceFindings(touch).length > 0;
  }).length;
  if (!count) return null;
  return (
    <p className="home-read-message">
      {count} {count === 1 ? "draft has" : "drafts have"} wording to review.
    </p>
  );
}

function draftMeta(draft: OutreachDraft, city: string | null) {
  return [verticalLabels[draft.vertical], city, draft.sequence_name].filter(Boolean).join(" · ");
}

export function DailyOutreachRows({ outreach, locked }: { outreach: DailyOutreach; locked: boolean }) {
  const { drafts, confirmed, picked, pick, edit } = outreach;
  if (confirmed)
    return (
      <>
        <p className="home-read-message" role="status">
          {confirmed.count} approved. {touchOneTiming(confirmed)}; Touch 2 and 3 follow automatically.
        </p>
        <a className="v2-btn v2-btn--quiet home-daily-outreach-link" href="/leads?tab=campaigns">
          Follow campaigns
        </a>
      </>
    );
  if (!drafts.length) return null;
  return (
    <>
      {drafts.map((draft) => {
        const { name, city } = outreachPreview(draft);
        return (
          <div key={draft.enrollment_id} data-inbox-row={`outreach:${draft.enrollment_id}`}>
            <button
              className="v2-row home-move-row"
              type="button"
              aria-pressed={picked?.enrollment_id === draft.enrollment_id}
              aria-disabled={locked || !!edit || undefined}
              onClick={() => {
                if (!locked && !edit) pick(draft.enrollment_id);
              }}
            >
              <span className="v2-row-meta">
                <span className="v2-tag home-move-tag" data-tone="lead">
                  Lead · Draft ready
                </span>
                <span className="home-move-record">{draftMeta(draft, city)}</span>
              </span>
              <span className="v2-row-title">{name}</span>
              <DisclosureChevron className="home-move-chevron" />
            </button>
          </div>
        );
      })}
    </>
  );
}

/** The picked draft, written and ready, in Home's detail pane or phone sheet. */
export function DailyOutreachDetail({ outreach, phone }: { outreach: DailyOutreach; phone: boolean }) {
  const { drafts, picked, pick, skip, approve, edit, setEdit, save, busy, error, fingerprint } = outreach;
  const dialog = useRef<HTMLDialogElement>(null);
  const editor = useRef({});
  const openId = picked?.enrollment_id;
  useLayoutEffect(() => {
    if (phone && openId && !dialog.current?.open) dialog.current?.showModal();
  }, [phone, openId]);
  if (!picked) return null;
  const at = drafts.indexOf(picked);
  const step = (by: number) => pick(drafts[at + by]?.enrollment_id ?? picked.enrollment_id);
  const { name, city, touch } = outreachPreview(picked);
  const blank = !!edit && (!edit.text.subject.trim() || !edit.text.body.trim());
  const stale = !!edit && fingerprint !== edit.fingerprint;
  const update = (text: AttributedDraft, undo?: AttributedDraft) => {
    if (edit) setEdit({ ...edit, text, idempotencyKey: crypto.randomUUID(), undo });
  };
  const content = (
    <>
      <header className="v2-pane-band v2-pane-band--controls">
        <div className="v2-pane-eyebrow">
          <span className="v2-tag home-move-tag" data-tone="lead">
            Lead · Draft ready
          </span>
        </div>
        <a className="v2-btn v2-btn--quiet home-daily-outreach-open" href={leadProfileHref(picked.profile_id)}>
          Open lead
          <OpenArrow />
        </a>
        {phone && (
          <button
            className="v2-btn v2-btn--quiet"
            type="button"
            onClick={() => dialog.current?.close()}
            aria-label="Close"
          >
            Close
          </button>
        )}
      </header>
      <div className="v2-pane-body">
        <h2 className="v2-pane-title">{name}</h2>
        <div className="home-focus-lead">
          <p className="home-focus-meta">{draftMeta(picked, city)}</p>
          <p className="home-doc-take">
            <DocSpark />
            <span>
              <strong>Why:</strong> {picked.reason}
            </span>
          </p>
        </div>
        {edit ? (
          <form
            className="home-outreach home-daily-outreach-editor"
            aria-label="Edit Touch 1 draft"
            onSubmit={(event) => {
              event.preventDefault();
              if (!blank && !stale) save();
            }}
          >
            <label>
              Subject
              <input
                className="v2-field"
                name="subject"
                value={edit.text.subject}
                readOnly={busy}
                onChange={(event) => update({ ...edit.text, subject: event.currentTarget.value })}
              />
            </label>
            <EmailVoiceCues draft={edit.text} />
            <label>
              Email
              <textarea
                className="v2-field"
                name="body"
                rows={9}
                value={edit.text.body}
                readOnly={busy}
                onChange={(event) => update({ ...edit.text, body: event.currentTarget.value })}
              />
            </label>
            <DraftSteering
              target={{ kind: "daily", enrollment_id: edit.enrollmentId, preview_fingerprint: edit.fingerprint }}
              liveVersion={fingerprint}
              owner={editor.current}
              text={edit.text}
              disabled={busy || stale}
              apply={(text) => update(text, edit.text)}
              undo={edit.undo && (() => edit.undo && update(edit.undo))}
            />
            {blank && <p className="home-read-message">Add a subject and an email before saving.</p>}
            <div className="home-outreach-actions">
              <button
                type="submit"
                className="v2-btn v2-btn--primary home-daily-outreach-save"
                disabled={busy || blank || stale}
              >
                {busy ? "Saving…" : "Save draft"}
              </button>
              <button
                type="button"
                className="v2-btn v2-btn--secondary home-daily-outreach-cancel"
                disabled={busy}
                onClick={() => setEdit(null)}
              >
                Cancel
              </button>
            </div>
          </form>
        ) : (
          touch && (
            <article className="home-daily-outreach-draft" aria-label="Touch 1 draft">
              <p className="home-daily-outreach-subject">{touch.subject}</p>
              <EmailVoiceCues draft={touch} />
              <p className="home-daily-outreach-body">{touch.body}</p>
            </article>
          )
        )}
      </div>
      <footer className="v2-pane-actions">
        <div>
          {error && (
            <p className="home-read-message" role="alert">
              {error}
            </p>
          )}
          <BatchWording drafts={drafts} />
          <button
            type="button"
            className="v2-btn v2-btn--primary home-daily-outreach-approve"
            disabled={busy || !!edit}
            onClick={approve}
          >
            Approve all {drafts.length} &amp; send
          </button>
          {touch && fingerprint && !edit && (
            <button
              type="button"
              className="v2-btn v2-btn--secondary home-daily-outreach-edit"
              disabled={busy}
              onClick={() =>
                setEdit({
                  enrollmentId: picked.enrollment_id,
                  fingerprint,
                  idempotencyKey: crypto.randomUUID(),
                  text: { subject: touch.subject, body: touch.body, rewrite_id: null },
                })
              }
            >
              Edit
            </button>
          )}
          <button
            type="button"
            className="v2-btn v2-btn--secondary home-daily-outreach-skip"
            disabled={busy || !!edit}
            onClick={() => skip(picked.enrollment_id)}
          >
            Skip this lead
          </button>
          <span className="home-daily-outreach-steps">
            <button
              type="button"
              className="v2-btn v2-btn--quiet v2-btn--icon"
              aria-label="Previous draft"
              disabled={at === 0 || !!edit}
              onClick={() => step(-1)}
            >
              <DisclosureChevron className="home-daily-outreach-previous" />
            </button>
            <span className="home-daily-outreach-position">
              {at + 1} of {drafts.length}
            </span>
            <button
              type="button"
              className="v2-btn v2-btn--quiet v2-btn--icon"
              aria-label="Next draft"
              disabled={at === drafts.length - 1 || !!edit}
              onClick={() => step(1)}
            >
              <DisclosureChevron className="home-daily-outreach-next" />
            </button>
          </span>
        </div>
      </footer>
    </>
  );
  return (
    <div className="home-focus-host">
      {phone ? (
        <dialog ref={dialog} className="v2-sheet" onClose={() => pick(null)} aria-label={name}>
          {content}
        </dialog>
      ) : (
        <aside className="v2-pane" aria-label={name}>
          {content}
        </aside>
      )}
    </div>
  );
}
