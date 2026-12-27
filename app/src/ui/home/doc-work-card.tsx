import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { shortDay } from "../../../../shared/plain-activity.ts";
import type { DocLinkRequest } from "../doc-link.ts";
import { businessDay } from "../js/business-date.ts";
import { proposalReviewHref } from "../js/routes.ts";
import {
  approvalEdits,
  type DocWorkRejectReason,
  type DocWorkUndo,
  decideDocWork,
  docWorkApprovalFields,
  docWorkRejectReason,
  type ReadyDocWork,
  type WorkEdits,
} from "./doc-work-client.ts";
import { EmailDraftFields } from "./email-composer.tsx";
import { WeeklyEmailReview } from "./weekly-email.tsx";

const reasons = {
  not_needed: "Not needed",
  wrong_record: "Wrong deal or person",
  already_handled: "Already handled",
  too_early: "Wrong timing",
  other: "Other",
} satisfies Record<DocWorkRejectReason, string>;
const proposalNames: Record<string, string> = {
  next_step: "Add a step",
  next_step_done: "Complete a step",
  phase_move: "Change deal phase",
  log_call: "Log a call",
  new_lead: "Add a lead",
  lead_stage_move: "Change lead stage",
};

function WhyNow({ work }: { work: ReadyDocWork }) {
  const lines = work.why_now.split(/\r?\n/u);
  if (work.kind === "weekly_practice_list" && lines.every((line) => line.startsWith("• "))) {
    return (
      <ul className="home-doc-work-notes">
        {Array.from(work.why_now.matchAll(/^• (.*)$/gmu), (line) => (
          <li key={line.index}>{line[1]}</li>
        ))}
      </ul>
    );
  }
  return <p className="home-doc-work-copy">{work.why_now}</p>;
}

function editField<T extends object>(fields: ReadonlyMap<string, T>, id: string, patch: T) {
  return new Map(fields).set(id, { ...fields.get(id), ...patch });
}

function WorkPane({
  phone,
  close,
  busy,
  children,
}: {
  phone: boolean;
  close: () => void;
  busy: boolean;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (phone) dialog.current?.showModal();
  }, [phone]);
  if (phone)
    return (
      <dialog
        className="v2-sheet home-doc-work-sheet"
        aria-labelledby="home-doc-work-title"
        ref={dialog}
        onCancel={(event) => {
          event.preventDefault();
          if (!busy) close();
        }}
      >
        {children}
      </dialog>
    );
  return (
    <section className="home-focus-host" aria-labelledby="home-doc-work-title">
      {children}
    </section>
  );
}

function WeeklyWorkCard({
  work,
  rankReason,
  phone,
  readOnly,
  actor,
  docLinkRequest,
  groupSwitcher,
  close,
  changed,
  decided,
}: {
  work: ReadyDocWork;
  rankReason: string;
  phone: boolean;
  readOnly: boolean;
  actor?: string | null | undefined;
  docLinkRequest?: DocLinkRequest | undefined;
  groupSwitcher?: ReactNode;
  close: () => void;
  changed: (work: ReadyDocWork) => Promise<ReadyDocWork | undefined>;
  decided: (work: ReadyDocWork, message: string, undo: DocWorkUndo[]) => void;
}) {
  return (
    <WorkPane phone={phone} close={close} busy={false}>
      <article className="v2-pane home-doc-work-card">
        <header className="v2-pane-band">
          <span className="v2-tag">Weekly call</span>
          {phone && (
            <button type="button" className="v2-btn v2-btn--quiet" onClick={close}>
              Back
            </button>
          )}
        </header>
        {groupSwitcher}
        <h2 className="v2-pane-title" id="home-doc-work-title">
          {work.title}
        </h2>
        <p className="home-rank-reason">{rankReason}</p>
        <WhyNow work={work} />
        {work.weekly_update ? (
          <WeeklyEmailReview
            key={`${work.weekly_update.call_id}:${work.weekly_update.update_id}:${work.weekly_update.turn_id}`}
            weekly={work.weekly_update}
            actor={actor}
            readOnly={readOnly}
            request={docLinkRequest}
            onApproved={() => void changed(work)}
            onSkipped={() => decided(work, "Weekly update skipped.", [])}
          />
        ) : (
          <p role="status">
            {readOnly
              ? "Private weekly drafts and send authority stay with the deal owner."
              : "Weekly draft details are unavailable. Refresh Home to try again."}
          </p>
        )}
      </article>
    </WorkPane>
  );
}

export function DocWorkCard(props: {
  work: ReadyDocWork;
  rankReason: string;
  phone: boolean;
  disabled: boolean;
  readOnly: boolean;
  actor?: string | null | undefined;
  docLinkRequest?: DocLinkRequest | undefined;
  groupSwitcher?: ReactNode;
  close: () => void;
  saving: (value: boolean) => void;
  changed: (work: ReadyDocWork) => Promise<ReadyDocWork | undefined>;
  decided: (work: ReadyDocWork, message: string, undo: DocWorkUndo[]) => void;
}) {
  if (props.work.kind === "weekly_update") return <WeeklyWorkCard {...props} />;
  return <OrdinaryDocWorkCard {...props} />;
}

function OrdinaryDocWorkCard({
  work: latestWork,
  rankReason,
  phone,
  disabled,
  readOnly,
  groupSwitcher,
  close,
  saving,
  changed,
  decided,
}: {
  work: ReadyDocWork;
  rankReason: string;
  phone: boolean;
  disabled: boolean;
  readOnly: boolean;
  groupSwitcher?: ReactNode;
  close: () => void;
  saving: (value: boolean) => void;
  changed: (work: ReadyDocWork) => Promise<ReadyDocWork | undefined>;
  decided: (work: ReadyDocWork, message: string, undo: DocWorkUndo[]) => void;
}) {
  const [reviewed, setReviewed] = useState<ReadyDocWork>();
  const work = reviewed ?? latestWork;
  const letter = work.kind === "weekly_practice_list" && work.title.startsWith("Mail a letter to ");
  const [editing, setEditing] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState<DocWorkRejectReason | "">("");
  const [note, setNote] = useState("");
  const [edits, updateEdits] = useState<WorkEdits>(() => ({ steps: new Map(), drafts: new Map() }));
  const [changedVersion, setChangedVersion] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const attempt = useRef<{ request: string; key: string } | null>(null);
  const writing = useRef(false);
  const blocked = disabled || busy || changedVersion === work.version;
  const fields = approvalEdits(work, edits);
  const valid = docWorkApprovalFields.safeParse({ version: work.version, ...fields }).success;

  async function showDecision(receipt: Awaited<ReturnType<typeof decideDocWork>>) {
    if (receipt.state === "changed") {
      const current = await changed(work);
      if (work.state === "approved") {
        if (!current) decided(work, "This letter is no longer waiting to be marked sent.", []);
        else setMessage("The lead changed. Check its history before marking this letter sent.");
        return;
      }
      setChangedVersion(work.version);
      setReviewed(current ?? work);
      return;
    }
    if (receipt.state === "sent") return decided(work, "Letter marked sent.", []);
    if (receipt.state === "rejected") return decided(work, "Doc work rejected.", []);
    if (letter) {
      const approved = { ...work, state: "approved" as const };
      setReviewed(approved);
      await changed(approved);
      return;
    }
    const undo = receipt.can_undo
      ? receipt.undo.map((entry) => ({ ...entry, idempotency_key: crypto.randomUUID() }))
      : [];
    decided(work, work.drafts.length ? "Approved. Drafts are waiting for review." : "Doc work approved.", undo);
  }

  async function decide(action: "approve" | "reject" | "mark-sent") {
    if (writing.current || blocked || (action === "approve" && !valid) || (action === "reject" && !reason)) return;
    const payload = {
      version: work.version,
      ...(action === "approve" ? fields : { reason, note: note.trim() || null }),
    };
    const signature = JSON.stringify([action, payload]);
    if (attempt.current?.request !== signature) attempt.current = { request: signature, key: crypto.randomUUID() };
    const idempotency_key = attempt.current.key;
    writing.current = true;
    saving(true);
    setBusy(true);
    setMessage("");
    try {
      const receipt = await decideDocWork(
        work.id,
        action === "mark-sent"
          ? { action, body: { idempotency_key } }
          : action === "approve" || !reason
            ? { action: "approve", body: { version: work.version, idempotency_key, ...fields } }
            : { action: "reject", body: { version: work.version, idempotency_key, reason, note: note.trim() || null } },
      );
      await showDecision(receipt);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Doc couldn’t confirm the decision.");
    } finally {
      writing.current = false;
      saving(false);
      setBusy(false);
    }
  }

  return (
    <WorkPane phone={phone} close={close} busy={busy}>
      <article className="v2-pane home-doc-work-card">
        <header className="v2-pane-band">
          <span className="v2-tag">Doc work</span>
          {phone && (
            <button type="button" className="v2-btn v2-btn--quiet" disabled={busy} onClick={close}>
              Back
            </button>
          )}
        </header>
        {groupSwitcher}
        <h2 className="v2-pane-title" id="home-doc-work-title">
          {work.title}
        </h2>
        <p className="home-rank-reason">{rankReason}</p>
        <WhyNow work={work} />
        {work.proposals.map((proposal) => {
          const edit = edits.steps.get(proposal.id);
          const editable = proposal.kind === "next_step";
          const change = (proposal.to_phase ?? proposal.to_stage)?.replaceAll("_", " ");
          return (
            <section className="home-doc-work-part" key={proposal.id}>
              <h3>{proposalNames[proposal.kind] ?? "Proposed change"}</h3>
              {editing && editable ? (
                <>
                  <label>
                    Step
                    <input
                      disabled={busy}
                      value={edit?.what ?? proposal.what ?? ""}
                      onChange={(event) => {
                        const what = event.currentTarget.value;
                        updateEdits((current) => ({
                          ...current,
                          steps: editField(current.steps, proposal.id, { what }),
                        }));
                      }}
                    />
                  </label>
                  <label>
                    Due date
                    <input
                      type="date"
                      disabled={busy}
                      value={edit?.due_on ?? proposal.due_on ?? ""}
                      onChange={(event) => {
                        const due_on = event.currentTarget.value;
                        updateEdits((current) => ({
                          ...current,
                          steps: editField(current.steps, proposal.id, { due_on }),
                        }));
                      }}
                    />
                  </label>
                </>
              ) : (
                <>
                  {(proposal.what || change) && <p>{proposal.what ?? change}</p>}
                  {proposal.due_on && <p>Due {shortDay(proposal.due_on, businessDay())}</p>}
                </>
              )}
              <p className="home-doc-work-copy">{proposal.evidence}</p>
              {editable && !editing && <a href={proposalReviewHref(proposal.id)}>See where this came from</a>}
            </section>
          );
        })}
        {work.drafts.map((draft) => (
          <section className="home-doc-work-part" key={draft.id}>
            <h3>Prepared reply</h3>
            {editing ? (
              <EmailDraftFields
                text={{ ...draft, ...edits.drafts.get(draft.id) }}
                disabled={busy}
                onChange={(field, value) =>
                  updateEdits((current) => ({
                    ...current,
                    drafts: editField(current.drafts, draft.id, { [field]: value }),
                  }))
                }
              />
            ) : (
              <>
                <strong>{draft.subject}</strong>
                <p className="home-doc-work-copy">{draft.body}</p>
              </>
            )}
          </section>
        ))}
        {changedVersion && (
          <p role="status">
            {changedVersion === work.version
              ? "The source record changed. Your edits are still here. Doc needs to prepare this work again."
              : "The source record changed. Review the updated work and your edits before trying again."}
          </p>
        )}
        {message && <p role="status">{message}</p>}
        {!readOnly && (
          <div className="home-doc-work-actions">
            {letter && work.state === "approved" ? (
              <>
                <p>Approved. Mark sent only after you mail the letter.</p>
                <button
                  type="button"
                  className="v2-btn v2-btn--primary"
                  disabled={blocked}
                  onClick={() => void decide("mark-sent")}
                >
                  Mark sent
                </button>
              </>
            ) : rejecting ? (
              <>
                <label>
                  Reason
                  <select
                    aria-label="Reason"
                    value={reason}
                    disabled={busy}
                    onChange={(event) => {
                      const value = docWorkRejectReason.safeParse(event.currentTarget.value);
                      if (value.success) setReason(value.data);
                    }}
                  >
                    <option value="" disabled>
                      Choose a reason
                    </option>
                    {Object.entries(reasons).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Note (optional)
                  <textarea value={note} disabled={busy} onChange={(event) => setNote(event.currentTarget.value)} />
                </label>
                <button
                  type="button"
                  className="v2-btn v2-btn--secondary"
                  disabled={blocked || !reason}
                  onClick={() => void decide("reject")}
                >
                  Reject work
                </button>
                <button
                  type="button"
                  className="v2-btn v2-btn--quiet"
                  disabled={busy}
                  onClick={() => setRejecting(false)}
                >
                  Cancel
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="v2-btn v2-btn--primary"
                  disabled={blocked || !valid}
                  onClick={() => void decide("approve")}
                >
                  Approve
                </button>
                {!editing && (work.drafts.length > 0 || work.proposals.some(({ kind }) => kind === "next_step")) && (
                  <button
                    type="button"
                    className="v2-btn v2-btn--secondary"
                    disabled={blocked}
                    onClick={() => {
                      setReviewed(work);
                      setEditing(true);
                    }}
                  >
                    Edit before approving
                  </button>
                )}
                <button
                  type="button"
                  className="v2-btn v2-btn--quiet"
                  disabled={blocked}
                  onClick={() => {
                    setReviewed(work);
                    setRejecting(true);
                  }}
                >
                  Reject
                </button>
              </>
            )}
          </div>
        )}
      </article>
    </WorkPane>
  );
}
