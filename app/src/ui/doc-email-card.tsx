import { type ChangeEvent, type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { z } from "zod";
import type { AttributedDraft, DraftText } from "../../../shared/doc.ts";
import type { EmailApproval, EmailEdit } from "../../../shared/doc-writing.ts";
import { Icon, icons } from "./doc-chat-icons.tsx";
import { DraftSteering } from "./draft-steering.tsx";
import type { TextDraft } from "./home/draft-edits.ts";
import {
  type DraftProvenance,
  editDraftBody,
  manualDraft,
  readDraftProvenance,
  rebaseDraftProvenance,
  serializeDraftProvenance,
} from "./home/draft-edits.ts";
import type { vendorOutreachSession } from "./vendor-relationship.ts";
import { refreshWhileVisible } from "./visible-refresh.ts";

const draftVersion = z.int().positive();
export const emailValues = z.object({ subject: z.string(), body: z.string(), recipients: z.array(z.string()) });
type VendorOutreachSession = z.infer<typeof vendorOutreachSession>;
const attribution = { rewrite_id: z.guid().nullish() };
export const emailField = z.enum(["recipients", "subject", "body"]);
const emailCopy = z.object({
  recipient: z.string(),
  draft_id: z.guid(),
  version: draftVersion,
  attempt_id: z.guid().nullable(),
  outcome: z.enum(["confirmed_sent", "pending", "failed"]),
  email_activity_id: z.guid().nullish(),
  // eslint-disable-next-line no-restricted-syntax -- The Engine flag only permits a manual retry of a proven-unsent copy.
  retry_eligible: z.boolean(),
  refusal_reason: z.string().nullish(),
  review_required_at: z.string().nullish(),
  failure_reason: z.string().nullish(),
});
export const docEmailDraft = emailValues.extend({
  unavailable: z.literal(true).optional(),
  id: z.guid(),
  conversation_id: z.guid(),
  target_kind: z.enum(["deal", "lead", "vendor"]),
  target_id: z.guid(),
  version: draftVersion,
  approved: z.boolean(),
  cc: z.string().nullish(),
  copies: z.array(emailCopy),
  attachments: z.array(z.object({ document_id: z.guid(), name: z.string(), bytes: z.number() })).optional(),
});
const emailRetryReceipt = emailCopy.pick({ draft_id: true, version: true }).extend({ attempt_id: z.guid() });
export class DocRequestFailed extends Error {
  readonly status: number;
  readonly payload: unknown;
  readonly retryAfterMs: number;

  constructor(status: number, payload: unknown, retryAfter = "") {
    super(`Doc request failed with status ${status}`);
    this.status = status;
    this.payload = payload;
    this.retryAfterMs = /^\d+$/.test(retryAfter)
      ? Number(retryAfter) * 1_000
      : Math.max(0, Date.parse(retryAfter) - Date.now()) || 0;
  }
}

export function reportDocReadFailure(operation: string, error: unknown, signal?: AbortSignal) {
  if (
    signal?.aborted ||
    (error instanceof Error && error.name === "AbortError") ||
    (error instanceof Error && "status" in error && (error.status === 401 || error.status === 403))
  )
    return;
  console.warn("Doc read failed", { operation, name: error instanceof Error ? error.name : undefined });
}

export function readDraftJson(value: string): unknown {
  if (!value) return undefined;
  try {
    return JSON.parse(value);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

export type EmailDraft = z.infer<typeof docEmailDraft>;
type EmailValues = z.infer<typeof emailValues>;
type EmailField = z.infer<typeof emailField>;
type EmailInputs = Record<EmailField, string>;
export type DraftTextWithProvenance = DraftText & { provenance: DraftProvenance };
type EmailEdits = { provenance: DraftProvenance; version: number; values: Partial<EmailInputs> };
const emailCommand = z.object({ idempotency_key: z.guid(), version: draftVersion });
const pendingEmailAction = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("approval"),
    body: emailCommand.extend({ ...attribution, ...emailValues.shape, cc: z.string().min(1) }),
  }),
  z.object({
    kind: z.literal("retry"),
    copyId: z.guid(),
    body: emailCommand.extend({ attempt_id: z.guid(), previous_attempt_id: z.guid() }),
  }),
]);
type PendingEmailAction = z.infer<typeof pendingEmailAction>;
type EmailAction =
  | {
      kind: "edit";
      body: z.infer<typeof emailCommand> & Partial<EmailValues> & ReturnType<typeof serializeDraftProvenance>;
      revise: boolean;
    }
  | PendingEmailAction;
type EmailNotice =
  | { kind: "message" | "stale"; text: string }
  | { kind: "recipient_blocked"; holdReason: string | null }
  | { kind: "uncertain"; text: string; action: EmailAction };

export const emailFieldLabels = { recipients: "To", subject: "Subject", body: "Body" };
const emailOutcomes = {
  confirmed_sent: { label: "Confirmed sent", icon: icons.check },
  pending: { label: "Pending", icon: icons.clock },
  failed: { label: "Failed", icon: icons.remove },
};
const emailRefusal = z.object({ error: z.string(), reason: z.string().optional(), hold_reason: z.string().nullish() });
const emailCheckLabel = { edit: "Check edits", approval: "Check approval" };
export const emailDestination = {
  client: "/clients?record=",
  deal: "/deals?deal=",
  lead: "/leads?lead=",
  vendor: "/vendors?record=",
};
const recipientBlocked = "This recipient is blocked from receiving email.";
const emailFailureReasons = new Map([
  ["recipient_blocked", recipientBlocked],
  ["destination_unavailable", "The record this email belongs to is no longer available."],
]);

function unconfirmedEmailAction(action: EmailAction): EmailNotice {
  return { kind: "uncertain", text: "Doc couldn’t confirm what happened. Check the same request again.", action };
}

function readPendingEmailAction(storage: TextDraft) {
  return pendingEmailAction.safeParse(readDraftJson(storage.read())).data;
}

function recoverEmailAction(draft: EmailDraft, storage: (id: string) => TextDraft) {
  if (!draft.approved) {
    const action = readPendingEmailAction(storage(draft.id));
    return action?.kind === "approval" ? action : undefined;
  }
  for (const copy of draft.copies) {
    if (copy.outcome !== "failed" || copy.review_required_at) continue;
    const action = readPendingEmailAction(storage(copy.draft_id));
    if (
      action?.kind === "retry" &&
      action.copyId === copy.draft_id &&
      action.body.previous_attempt_id === copy.attempt_id
    ) {
      return action;
    }
  }
}

function emailWriteNotice(error: unknown, action: EmailAction): EmailNotice {
  if (error instanceof DocRequestFailed) {
    const refusal = emailRefusal.safeParse(error.payload).data;
    if (refusal?.error === "guidance_changed") {
      return { kind: "message", text: "The guidance for this email changed. Ask Doc for a fresh draft." };
    }
    if (refusal?.reason === "recipient_blocked" || refusal?.error === "recipient_blocked") {
      return { kind: "recipient_blocked", holdReason: refusal.hold_reason ?? null };
    }
    if (refusal?.reason === "destination_unavailable" || error.status === 404) {
      return { kind: "message", text: "This email draft or its destination is no longer available." };
    }
    if (error.status === 409) {
      return { kind: "stale", text: "This email draft changed. Load the latest draft and review your edits." };
    }
    if (error.status === 400 || error.status === 422) {
      return {
        kind: "message",
        text:
          action.kind === "retry"
            ? "This copy couldn’t be retried. Open the chat again to check its status."
            : "Check the To addresses, the subject length and the body, then try again.",
      };
    }
  }
  return unconfirmedEmailAction(action);
}

export function emailRecipients(value: string) {
  return value
    .split(/[\s,;]+/u)
    .filter(Boolean)
    .map((address) => address.toLowerCase());
}

export type EmailFetch = <T>(
  path: string,
  schema: z.ZodType<T>,
  options: { body?: object; signal: AbortSignal; boundRead?: boolean },
) => Promise<T>;
export type PolishProps = {
  id: string;
  version: number;
  text: DraftText;
  disabled: boolean;
  apply: (text: AttributedDraft) => void;
  undo: (() => void) | undefined;
  block: (busy: boolean) => void;
  refresh: (signal: AbortSignal) => Promise<void>;
};
type EmailDraftProps = {
  docFetch: EmailFetch;
  primary?: string;
  polish?: (props: PolishProps) => ReactNode;
  draft: EmailDraft;
  vendorOutreach?: VendorOutreachSession | undefined;
  targetLabel?: string | undefined;
  storage: (field: "doc-email-action", id: string) => TextDraft;
  disabled: boolean;
  onRevise?: ((draft: EmailDraft) => void) | undefined;
  onOutreachRefused?: () => void;
};
function useDraftEditor({
  docFetch,
  polish: Polish,
  draft,
  vendorOutreach,
  disabled,
  storage,
  onRevise,
  onOutreachRefused,
}: EmailDraftProps) {
  const [polishing, block] = useState(false);
  const actionStorage = useCallback((id: string) => storage("doc-email-action", id), [storage]);
  const [updated, setUpdated] = useState<EmailDraft>();
  const [notice, setNotice] = useState<EmailNotice | undefined>(() => {
    const recovered = recoverEmailAction(draft, actionStorage);
    return recovered && unconfirmedEmailAction(recovered);
  });
  const [edits, setEdits] = useState<EmailEdits | undefined>(() => {
    const approval = notice?.kind === "uncertain" && notice.action.kind === "approval" ? notice.action.body : undefined;
    return (
      approval && {
        version: approval.version,
        provenance: readDraftProvenance(approval.rewrite_id),
        values: { recipients: approval.recipients.join(", "), subject: approval.subject, body: approval.body },
      }
    );
  });
  const [busy, setBusy] = useState(false);
  const [previous, setPrevious] = useState<{ text: DraftTextWithProvenance; applied: DraftTextWithProvenance }>();
  const request = useRef<AbortController>(null);

  const card = updated && updated.version >= draft.version ? updated : draft;
  const path = `/email-drafts/${card.id}`;

  const pending = card.copies.some(({ outcome, review_required_at }) => outcome === "pending" && !review_required_at);
  const inputs = { recipients: card.recipients.join(", "), subject: card.subject, body: card.body, ...edits?.values };
  const provenance = edits?.provenance ?? manualDraft;
  const text = useMemo(
    () => ({ subject: inputs.subject, body: inputs.body, provenance }),
    [inputs.subject, inputs.body, provenance],
  );
  const undo =
    previous?.applied.subject === text.subject && previous.applied.body === text.body ? previous.text : undefined;
  const locked = disabled || busy || notice?.kind === "uncertain" || notice?.kind === "stale";
  const chooseVendorRecipients = !!vendorOutreach && card.target_kind === "vendor" && !card.approved;
  const eligibleContacts = vendorOutreach?.eligible_contacts ?? [];
  const draftRecipients = emailRecipients(inputs.recipients);
  const selectedRecipients = chooseVendorRecipients
    ? draftRecipients.filter((recipient) => eligibleContacts.some(({ email }) => email === recipient))
    : draftRecipients;
  const recipientsEligible = selectedRecipients.length > 0;
  const version = edits?.version ?? card.version;
  const changedRecipients = !!Polish && inputs.recipients !== card.recipients.join(", ");
  const canPolish = !locked && version === card.version && !changedRecipients;
  const rewrite = ({ subject, body, rewrite_id }: AttributedDraft) =>
    applyRewrite({ subject, body, provenance: readDraftProvenance(rewrite_id) }, text);
  const restore = undo && (() => applyRewrite(undo));

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (card.approved) actionStorage(card.id).write("");
    for (const copy of card.copies) {
      const slot = actionStorage(copy.draft_id);
      const action = readPendingEmailAction(slot);
      if (
        action?.kind === "retry" &&
        (copy.outcome !== "failed" || copy.review_required_at || copy.attempt_id !== action.body.previous_attempt_id)
      ) {
        slot.write("");
      }
    }
  }, [card, actionStorage]);
  useEffect(() => {
    if (!pending || busy || notice?.kind === "uncertain") return;
    return refreshWhileVisible(
      async (signal) => {
        try {
          const current = await docFetch(path, docEmailDraft, { signal, boundRead: true });
          if (!signal.aborted && !request.current) setUpdated(current);
        } catch (error) {
          reportDocReadFailure("refresh pending email", error, signal);
        }
      },
      { immediate: false, delay: (visibleMs) => (visibleMs < 60_000 ? 5_000 : 30_000) },
    );
  }, [docFetch, path, pending, busy, notice?.kind]);

  function change(field: EmailField, value: string) {
    setPrevious(undefined);
    setEdits((previous) => {
      const provenance = previous?.provenance ?? manualDraft;
      return {
        version: previous?.version ?? card.version,
        provenance: field === "body" ? editDraftBody(provenance) : provenance,
        values: { ...previous?.values, [field]: value },
      };
    });
    setNotice(undefined);
  }

  async function work(task: (signal: AbortSignal) => Promise<void>) {
    if (disabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      await task(controller.signal);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function applyRewrite(next: DraftTextWithProvenance, restore?: DraftTextWithProvenance) {
    setPrevious(restore && { text: restore, applied: next });
    setEdits({
      version,
      provenance: next.provenance,
      values: { ...edits?.values, subject: next.subject, body: next.body },
    });
    setNotice(undefined);
  }

  function refuse(action: EmailAction, error: unknown, slot: TextDraft | undefined) {
    const next = emailWriteNotice(error, action);
    if (next.kind !== "uncertain") slot?.write("");
    setNotice(next);
    if (
      card.target_kind === "vendor" &&
      action.kind !== "edit" &&
      (next.kind === "recipient_blocked" || (error instanceof DocRequestFailed && error.status === 409))
    ) {
      onOutreachRefused?.();
    }
  }

  function submit(action: EmailAction) {
    void work(async (signal) => {
      setNotice(undefined);
      const slot =
        action.kind === "edit" ? undefined : actionStorage(action.kind === "retry" ? action.copyId : card.id);
      slot?.write(JSON.stringify(action));
      try {
        if (action.kind === "retry") {
          const receipt = await docFetch(`/api/engine/reply-drafts/${action.copyId}/retry`, emailRetryReceipt, {
            body: action.body,
            signal,
          });
          setUpdated({
            ...card,
            copies: card.copies.map((copy) =>
              copy.draft_id === receipt.draft_id
                ? {
                    ...copy,
                    ...receipt,
                    outcome: "pending",
                    // eslint-disable-next-line no-restricted-syntax -- The successor stays ineligible until the Engine reports a fresh failure.
                    retry_eligible: false,
                    refusal_reason: null,
                    failure_reason: null,
                  }
                : copy,
            ),
          });
        } else {
          const saved = await docFetch(`${path}/${action.kind}`, docEmailDraft, { body: action.body, signal });
          setUpdated(saved);
          setPrevious(undefined);
          setEdits(undefined);
          if (action.kind === "edit") {
            if (action.revise && !saved.approved) onRevise?.(saved);
            else setNotice({ kind: "message", text: "Draft saved." });
            return;
          }
        }
      } catch (error) {
        if (!signal.aborted) refuse(action, error, slot);
        return;
      }
      slot?.write("");
      try {
        const current = await docFetch(path, docEmailDraft, { signal, boundRead: true });
        if (!signal.aborted) setUpdated(current);
      } catch (error) {
        reportDocReadFailure("read email after reconciliation", error, signal);
      }
    });
  }

  function save(kind: "edit" | "approval", revise = false) {
    if (locked || polishing || card.approved || (chooseVendorRecipients && !recipientsEligible)) return;
    const recipients = selectedRecipients;
    if (!recipients.length || !inputs.subject.trim() || !inputs.body.trim()) {
      setNotice({ kind: "message", text: "Enter at least one To address, a subject and an email body." });
      return;
    }
    const command = { idempotency_key: crypto.randomUUID(), version, ...serializeDraftProvenance(provenance) };
    if (kind === "approval") {
      if (!card.cc) return;
      const body: EmailApproval = { ...command, recipients, subject: inputs.subject, body: inputs.body, cc: card.cc };
      submit({ kind, body });
    } else if (edits) {
      if (Polish) {
        const body: EmailEdit = { ...command, recipients, subject: inputs.subject, body: inputs.body };
        submit({ kind, revise, body });
        return;
      }
      submit({
        kind,
        revise,
        body: {
          ...command,
          ...(edits.values.recipients !== undefined && { recipients }),
          ...(edits.values.subject !== undefined && { subject: inputs.subject }),
          ...(edits.values.body !== undefined && { body: inputs.body }),
        },
      });
    } else if (revise) {
      onRevise?.(card);
    }
  }

  async function refresh(signal: AbortSignal) {
    const current = await docFetch(path, docEmailDraft, { signal });
    setUpdated(current);
    setPrevious(undefined);
    setEdits(
      (previous) =>
        previous && {
          ...previous,
          version: current.version,
          provenance: rebaseDraftProvenance(previous.provenance),
        },
    );
    setNotice({
      kind: "message",
      text:
        current.approved && edits
          ? "This draft was already approved. Your unsaved edits are shown below."
          : "Latest email draft loaded. Review it before continuing.",
    });
  }

  function loadLatest() {
    void work(async (signal) => {
      try {
        await refresh(signal);
      } catch {
        if (!signal.aborted)
          setNotice({ kind: "stale", text: "The latest draft couldn’t be loaded. Your edits are still here." });
      }
    });
  }

  return {
    card,
    locked,
    busy,
    notice,
    inputs,
    change,
    edits,
    loadLatest,
    save,
    submit,
    vendor: { chooseVendorRecipients, eligibleContacts, selectedRecipients, recipientsEligible },
    steering: { id: card.id, version, text, disabled: !canPolish, apply: rewrite, undo: restore, block, refresh },
    changedRecipients,
    saveLocked: polishing || locked || (chooseVendorRecipients && !recipientsEligible),
  };
}

export function EmailDraftCard(props: EmailDraftProps) {
  const { primary = "v2-btn v2-btn--primary", polish: Polish, vendorOutreach, targetLabel, disabled, onRevise } = props;
  const {
    card,
    locked,
    busy,
    notice,
    inputs,
    change,
    edits,
    loadLatest,
    save,
    submit,
    vendor,
    steering,
    changedRecipients,
    saveLocked,
  } = useDraftEditor(props);
  const { chooseVendorRecipients, eligibleContacts, selectedRecipients, recipientsEligible } = vendor;
  const fieldId = useId();
  const destination = emailDestination[card.target_kind] + card.target_id;
  const { check, reviewedCc, noticeText } = emailStatus(card, notice, vendorOutreach);
  function emailInput(field: EmailField) {
    const id = `${fieldId}-${field}`;
    const props = {
      id,
      value: inputs[field],
      readOnly: card.approved,
      onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
        change(field, event.currentTarget.value),
    };
    return (
      <div className="doc-chat__email-field">
        <label htmlFor={id}>{emailFieldLabels[field]}</label>
        {field === "body" ? <textarea {...props} /> : <input {...props} />}
      </div>
    );
  }

  return (
    <section className="v2-decision-card doc-chat__proposal doc-chat__email" aria-label="Email draft">
      <h3>{Polish ? "Saved draft" : "Email draft"}</h3>
      <p className="doc-chat__proposal-for">
        Email from your CARR mailbox · saved to{" "}
        <a className="doc-chat__action" href={destination}>
          {targetLabel ?? `the ${card.target_kind}`}
        </a>{" "}
        when sent
      </p>
      {chooseVendorRecipients && (
        <fieldset disabled={locked} className="doc-chat__vendor-recipients">
          <legend>To</legend>
          {eligibleContacts.map(({ contact_id, email, name }) => (
            <label key={`${contact_id}:${email}`}>
              <input
                type="checkbox"
                checked={selectedRecipients.includes(email)}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  const addresses = eligibleContacts
                    .map((contact) => contact.email)
                    .filter((address) => (address === email ? checked : selectedRecipients.includes(address)));
                  change("recipients", [...new Set(addresses)].join(", "));
                }}
              />
              <span>
                <span>{name}</span>
                <small>{email}</small>
              </span>
            </label>
          ))}
          {!notice && !recipientsEligible && (
            <p role="status">
              {vendorOutreach?.hold_reason ??
                (eligibleContacts.length ? "Choose an eligible contact." : "No eligible contacts are available.")}
            </p>
          )}
        </fieldset>
      )}
      <fieldset disabled={!card.approved && locked}>
        {!chooseVendorRecipients && emailInput("recipients")}
        {!card.approved && (
          <div className="doc-chat__email-field">
            <label htmlFor={`${fieldId}-cc`}>Cc</label>
            <input
              id={`${fieldId}-cc`}
              value={reviewedCc ?? ""}
              placeholder="Partner work address unavailable"
              readOnly
            />
          </div>
        )}
        {emailInput("subject")}
        {emailInput("body")}
      </fieldset>
      {card.attachments?.length ? (
        <ul aria-label="Attachments">
          {card.attachments.map((file) => (
            <li key={file.document_id}>
              {file.name} · {file.bytes} bytes
            </li>
          ))}
        </ul>
      ) : null}
      {!card.approved && changedRecipients && <p role="status">Save and review the recipients before rewriting.</p>}
      {!card.approved &&
        (Polish ? (
          <Polish {...steering} />
        ) : (
          <DraftSteering
            target={{ kind: "doc_email", draft_id: card.id, version: steering.version }}
            liveVersion={String(card.version)}
            owner={edits ?? card}
            text={steering.text}
            disabled={steering.disabled}
            apply={steering.apply}
            undo={steering.undo}
          />
        ))}
      {noticeText && <p role="alert">{noticeText}</p>}
      {notice?.kind === "stale" && (
        <div className="doc-chat__waiting-actions">
          <button type="button" className="v2-btn v2-btn--secondary" disabled={busy || disabled} onClick={loadLatest}>
            Load latest draft
          </button>
        </div>
      )}
      <DraftActions
        primary={primary}
        card={card}
        revise={!!onRevise}
        edited={!!edits}
        check={check}
        busy={busy || disabled}
        locked={saveLocked}
        reviewedCc={reviewedCc}
        save={save}
        submit={submit}
      />
      <SendOutcomes {...{ card, destination, check, busy, disabled, locked, submit }} />
    </section>
  );
}

function SendOutcomes({
  card,
  destination,
  check,
  busy,
  disabled,
  locked,
  submit,
}: {
  card: EmailDraft;
  destination: string;
  check: EmailAction | undefined;
  busy: boolean;
  disabled: boolean;
  locked: boolean;
  submit: (action: EmailAction) => void;
}) {
  return (
    <>
      {" "}
      {card.copies.length > 0 && (
        <ul className="doc-chat__email-copies" aria-label="Send outcomes">
          {card.copies.map((copy) => {
            const { label, icon } = copy.review_required_at
              ? { label: "Needs review", icon: icons.clock }
              : emailOutcomes[copy.outcome];
            const previous = copy.attempt_id;
            const filedEmail = copy.email_activity_id;
            const filedLink = filedEmail
              ? `${destination}${card.target_kind === "deal" ? "&tab=activity" : ""}&email=${filedEmail}`
              : destination;
            const failure = copy.failure_reason || copy.refusal_reason;
            const reason = failure && (emailFailureReasons.get(failure) ?? failure);
            const replay =
              !copy.review_required_at &&
              copy.outcome === "failed" &&
              check?.kind === "retry" &&
              check.copyId === copy.draft_id
                ? check
                : undefined;
            return (
              <li key={copy.draft_id}>
                <span>{copy.recipient}</span>
                {copy.outcome === "confirmed_sent" ? (
                  <a className="doc-chat__email-outcome doc-chat__action" data-outcome={copy.outcome} href={filedLink}>
                    <Icon path={icon} /> {label}
                  </a>
                ) : (
                  <span className="doc-chat__email-outcome" data-outcome={copy.outcome}>
                    <Icon path={icon} /> {label}
                  </span>
                )}
                {copy.outcome === "failed" && reason && <small>{reason}</small>}
                {replay ? (
                  <button
                    type="button"
                    className="v2-btn v2-btn--secondary"
                    disabled={busy || disabled}
                    onClick={() => submit(replay)}
                  >
                    Check retry
                  </button>
                ) : !copy.review_required_at && copy.outcome === "failed" && copy.retry_eligible && previous ? (
                  <button
                    type="button"
                    className="v2-btn v2-btn--secondary"
                    disabled={locked}
                    onClick={() =>
                      submit({
                        kind: "retry",
                        copyId: copy.draft_id,
                        body: {
                          idempotency_key: crypto.randomUUID(),
                          version: copy.version,
                          previous_attempt_id: previous,
                          attempt_id: crypto.randomUUID(),
                        },
                      })
                    }
                  >
                    Retry
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function DraftActions({
  primary,
  card,
  revise,
  edited,
  check,
  busy,
  locked,
  reviewedCc,
  save,
  submit,
}: {
  primary: string;
  card: EmailDraft;
  revise: boolean;
  edited: boolean;
  check: EmailAction | undefined;
  busy: boolean;
  locked: boolean;
  reviewedCc: EmailDraft["cc"];
  save: (kind: "edit" | "approval", revise?: boolean) => void;
  submit: (action: EmailAction) => void;
}) {
  return (
    <>
      {" "}
      {!card.approved && (
        <div className="doc-chat__waiting-actions">
          {revise && (
            <button
              type="button"
              className="v2-btn v2-btn--secondary"
              onClick={() => save("edit", true)}
              disabled={locked}
            >
              Ask Doc to revise
            </button>
          )}
          {edited && !check && (
            <button type="button" className="v2-btn v2-btn--secondary" onClick={() => save("edit")} disabled={locked}>
              Save draft
            </button>
          )}
          {check && check.kind !== "retry" ? (
            <button type="button" className="v2-btn v2-btn--secondary" onClick={() => submit(check)} disabled={busy}>
              {emailCheckLabel[check.kind]}
            </button>
          ) : (
            <button type="button" className={primary} onClick={() => save("approval")} disabled={!reviewedCc || locked}>
              Approve and send
            </button>
          )}
        </div>
      )}
    </>
  );
}

function emailStatus(
  card: EmailDraft,
  notice: EmailNotice | undefined,
  vendorOutreach: VendorOutreachSession | undefined,
) {
  const check = notice?.kind === "uncertain" ? notice.action : undefined;
  const reviewedCc = check?.kind === "approval" ? check.body.cc : card.cc;
  const noticeText =
    notice?.kind === "recipient_blocked"
      ? notice.holdReason || vendorOutreach?.hold_reason || recipientBlocked
      : notice?.text;
  return { check, reviewedCc, noticeText };
}
