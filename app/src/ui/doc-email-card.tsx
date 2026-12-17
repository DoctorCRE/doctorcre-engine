import { type ChangeEvent, type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { z } from "zod";
import type { AttributedDraft, DraftText } from "../../../shared/doc.ts";
import type { EmailApproval, EmailEdit } from "../../../shared/doc-writing.ts";
import { Icon, icons } from "./doc-chat-icons.tsx";
import { WritingChanged } from "./draft-steering.ts";
import { DraftSteering } from "./draft-steering.tsx";
import type { WeeklyUpdateSource } from "./home/doc-work-client.ts";
import type { TextDraft } from "./home/draft-edits.ts";
import {
  type DraftProvenance,
  editDraftBody,
  manualDraft,
  readDraftProvenance,
  rebaseDraftProvenance,
  serializeDraftProvenance,
} from "./home/draft-edits.ts";
import { checkWeeklyLocalCopy, parseUnsafeCopyRefusal, WeeklySkipRefusal } from "./home/email-edit.ts";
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
  z.object({
    kind: z.literal("skip"),
    body: emailCommand,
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
  | { kind: "unsafe_copy"; explanation: string; sentence?: string | undefined }
  | { kind: "uncertain"; text: string; action: EmailAction };

export const emailFieldLabels = { recipients: "To", subject: "Subject", body: "Body" };
const emailOutcomes = {
  confirmed_sent: { label: "Confirmed sent", icon: icons.check },
  pending: { label: "Pending", icon: icons.clock },
  failed: { label: "Failed", icon: icons.remove },
};
const emailRefusal = z.object({ error: z.string(), reason: z.string().optional(), hold_reason: z.string().nullish() });
const emailCheckLabel = { edit: "Check edits", approval: "Check approval", skip: "Check skip" };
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

function recoverEmailAction(draft: EmailDraft, storage: (id: string) => TextDraft, weeklySkipId?: string) {
  if (!draft.approved) {
    const action = readPendingEmailAction(storage(draft.id));
    if (action?.kind === "approval") return action;
    if (weeklySkipId) {
      const pendingSkip = readPendingEmailAction(storage(`weekly-skip:${weeklySkipId}`));
      if (pendingSkip?.kind === "skip") return pendingSkip;
    }
    return undefined;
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

function skipWriteNotice(error: unknown, action: EmailAction): EmailNotice {
  if (error instanceof WritingChanged) {
    return { kind: "stale", text: "This email draft changed. Load the latest draft before skipping." };
  }
  if (error instanceof WeeklySkipRefusal) {
    return { kind: "message", text: error.message };
  }
  return unconfirmedEmailAction(action);
}

function requestFailedNotice(error: DocRequestFailed, action: EmailAction): EmailNotice {
  const unsafe = parseUnsafeCopyRefusal(error.payload);
  if (unsafe) return { kind: "unsafe_copy", explanation: unsafe.explanation, sentence: unsafe.sentence };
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
  return unconfirmedEmailAction(action);
}

function emailWriteNotice(error: unknown, action: EmailAction): EmailNotice {
  if (action.kind === "skip") return skipWriteNotice(error, action);
  if (error instanceof DocRequestFailed) return requestFailedNotice(error, action);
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
  onStaleChange?: ((stale: boolean) => void) | undefined;
  refresh: (signal: AbortSignal) => Promise<void>;
};
export type WeeklyCardConfig = {
  audienceLabel: string;
  recipientName?: string | undefined;
  address: string;
  callId: string;
  updateId: string;
  revision: number;
  sources?: readonly WeeklyUpdateSource[] | undefined;
  stale?: boolean | undefined;
  skipped?: boolean | undefined;
  skip: (version: number, idempotencyKey: string, signal: AbortSignal) => Promise<void>;
  onApproved?: ((draft: EmailDraft) => void) | undefined;
  onSkipped?: (() => void) | undefined;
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
  weekly?: WeeklyCardConfig | undefined;
  onRevise?: ((draft: EmailDraft) => void) | undefined;
  onOutreachRefused?: () => void;
};
function computeWeeklyGuards(
  weekly: WeeklyCardConfig | undefined,
  card: EmailDraft,
  inputs: EmailInputs,
  edits: EmailEdits | undefined,
) {
  if (!weekly) {
    return {
      weeklyDirty: false,
      localUnsafe: null,
      hasForbiddenAttachments: false,
      recipientMismatch: false,
      hasStaleSources: false,
    };
  }
  const weeklyDirty = !!edits && (inputs.subject !== card.subject || inputs.body !== card.body);
  const localUnsafe = edits ? checkWeeklyLocalCopy({ subject: inputs.subject, body: inputs.body }) : null;
  const hasForbiddenAttachments = (card.attachments?.length ?? 0) > 0;
  const recipientMismatch =
    card.recipients.length !== 1 || card.recipients[0]?.toLowerCase() !== weekly.address.toLowerCase();
  const hasStaleSources =
    !!weekly.stale || !!weekly.sources?.some((source) => source.status !== undefined && source.status !== "current");
  return { weeklyDirty, localUnsafe, hasForbiddenAttachments, recipientMismatch, hasStaleSources };
}

function slotForAction(
  action: EmailAction,
  cardId: string,
  weekly: WeeklyCardConfig | undefined,
  actionStorage: (id: string) => TextDraft,
) {
  if (action.kind === "edit") return undefined;
  if (action.kind === "skip") return weekly ? actionStorage(`weekly-skip:${weekly.updateId}`) : undefined;
  return actionStorage(action.kind === "retry" ? action.copyId : cardId);
}

function copyWithAttempt(card: EmailDraft, receipt: z.infer<typeof emailRetryReceipt>): EmailDraft {
  return {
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
  };
}

function buildEditAction(
  command: z.infer<typeof emailCommand> & ReturnType<typeof serializeDraftProvenance>,
  edits: EmailEdits,
  recipients: string[],
  subject: string,
  body: string,
  revise: boolean,
  fullCopy: boolean,
): Extract<EmailAction, { kind: "edit" }> {
  if (fullCopy) {
    const payload: EmailEdit = { ...command, recipients, subject, body };
    return { kind: "edit", revise, body: payload };
  }
  return {
    kind: "edit",
    revise,
    body: {
      ...command,
      ...(edits.values.recipients !== undefined && { recipients }),
      ...(edits.values.subject !== undefined && { subject }),
      ...(edits.values.body !== undefined && { body }),
    },
  };
}

function computeLocks(options: {
  weekly: WeeklyCardConfig | undefined;
  saveLocked: boolean;
  polishStale: boolean;
  skipped: boolean;
  notice: EmailNotice | undefined;
  conflict: boolean;
  guards: ReturnType<typeof computeWeeklyGuards>;
}) {
  const { weekly, saveLocked, polishStale, skipped, notice, conflict, guards } = options;
  if (!weekly) return { effectiveSaveLocked: saveLocked, approveLocked: saveLocked, skipLocked: true };
  const unsafe = !!guards.localUnsafe || notice?.kind === "unsafe_copy";
  const editBlocked = polishStale || guards.weeklyDirty || unsafe || conflict || skipped;
  const copyBlocked = guards.hasForbiddenAttachments || guards.recipientMismatch || guards.hasStaleSources;
  return {
    effectiveSaveLocked: saveLocked || !!guards.localUnsafe || conflict,
    approveLocked: saveLocked || editBlocked || copyBlocked,
    skipLocked: saveLocked || editBlocked,
  };
}

function useDraftEditor({
  docFetch,
  polish: Polish,
  draft,
  vendorOutreach,
  disabled,
  storage,
  weekly,
  onRevise,
  onOutreachRefused,
}: EmailDraftProps) {
  const [polishing, block] = useState(false);
  const [polishStale, setPolishStale] = useState(false);
  const [skipped, setSkipped] = useState(weekly?.skipped ?? false);
  const [conflict, setConflict] = useState<{ local: DraftText; latest: EmailDraft }>();
  const actionStorage = useCallback((id: string) => storage("doc-email-action", id), [storage]);
  const [updated, setUpdated] = useState<EmailDraft>();
  const [notice, setNotice] = useState<EmailNotice | undefined>(() => {
    const recovered = recoverEmailAction(draft, actionStorage, weekly && !weekly.skipped ? weekly.updateId : undefined);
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
  const inputs: EmailInputs = {
    recipients: weekly ? weekly.address : card.recipients.join(", "),
    subject: card.subject,
    body: card.body,
    ...edits?.values,
    ...(weekly && { recipients: weekly.address }),
  };
  const provenance = edits?.provenance ?? manualDraft;
  const text = useMemo(
    () => ({ subject: inputs.subject, body: inputs.body, provenance }),
    [inputs.subject, inputs.body, provenance],
  );
  const undo =
    previous?.applied.subject === text.subject && previous.applied.body === text.body ? previous.text : undefined;
  const locked = disabled || busy || skipped || notice?.kind === "uncertain" || notice?.kind === "stale";
  const chooseVendorRecipients = !weekly && !!vendorOutreach && card.target_kind === "vendor" && !card.approved;
  const eligibleContacts = vendorOutreach?.eligible_contacts ?? [];
  const draftRecipients = emailRecipients(inputs.recipients);
  const selectedRecipients = chooseVendorRecipients
    ? draftRecipients.filter((recipient) => eligibleContacts.some(({ email }) => email === recipient))
    : draftRecipients;
  const recipientsEligible = selectedRecipients.length > 0;
  const version = edits?.version ?? card.version;
  const changedRecipients = !weekly && !!Polish && inputs.recipients !== card.recipients.join(", ");
  const guards = computeWeeklyGuards(weekly, card, inputs, edits);
  const canPolish = !locked && !conflict && version === card.version && !changedRecipients;
  const rewrite = ({ subject, body, rewrite_id }: AttributedDraft) =>
    applyRewrite({ subject, body, provenance: readDraftProvenance(rewrite_id) }, text);
  const restore = undo && (() => applyRewrite(undo));

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (card.approved) actionStorage(card.id).write("");
    if ((card.approved || skipped) && weekly) actionStorage(`weekly-skip:${weekly.updateId}`).write("");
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
  }, [card, skipped, weekly, actionStorage]);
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
    if (weekly && field === "recipients") return;
    setPrevious(undefined);
    setEdits((previous) => {
      const provenance = previous?.provenance ?? manualDraft;
      const nextValues = { ...previous?.values, [field]: value };
      if (
        weekly &&
        (nextValues.subject ?? card.subject) === card.subject &&
        (nextValues.body ?? card.body) === card.body
      ) {
        return undefined;
      }
      return {
        version: previous?.version ?? card.version,
        provenance: field === "body" ? editDraftBody(provenance) : provenance,
        values: nextValues,
      };
    });
    setNotice(undefined);
  }

  function restoreSafeCopy() {
    setPrevious(undefined);
    setEdits(undefined);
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
    if (weekly && next.subject === card.subject && next.body === card.body) {
      setEdits(undefined);
    } else {
      setEdits({
        version,
        provenance: next.provenance,
        values: { ...edits?.values, subject: next.subject, body: next.body },
      });
    }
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

  async function executeAction(action: EmailAction, signal: AbortSignal, slot: TextDraft | undefined) {
    if (action.kind === "skip") {
      if (!weekly) return false;
      await weekly.skip(action.body.version, action.body.idempotency_key, signal);
      slot?.write("");
      setSkipped(true);
      setPrevious(undefined);
      setEdits(undefined);
      setConflict(undefined);
      weekly.onSkipped?.();
      return false;
    }
    if (action.kind === "retry") {
      const receipt = await docFetch(`/api/engine/reply-drafts/${action.copyId}/retry`, emailRetryReceipt, {
        body: action.body,
        signal,
      });
      setUpdated(copyWithAttempt(card, receipt));
      return true;
    }
    const saved = await docFetch(`${path}/${action.kind}`, docEmailDraft, { body: action.body, signal });
    setUpdated(saved);
    setPrevious(undefined);
    setEdits(undefined);
    setConflict(undefined);
    if (action.kind === "edit") {
      if (action.revise && !saved.approved) onRevise?.(saved);
      else setNotice({ kind: "message", text: "Draft saved." });
      return false;
    }
    weekly?.onApproved?.(saved);
    return true;
  }

  function submit(action: EmailAction) {
    void work(async (signal) => {
      setNotice(undefined);
      const slot = slotForAction(action, card.id, weekly, actionStorage);
      slot?.write(JSON.stringify(action));
      let reconcile = false;
      try {
        reconcile = await executeAction(action, signal, slot);
      } catch (error) {
        if (!signal.aborted) refuse(action, error, slot);
        return;
      }
      if (!reconcile) return;
      slot?.write("");
      try {
        const current = await docFetch(path, docEmailDraft, { signal, boundRead: true });
        if (!signal.aborted) {
          setUpdated(current);
          if (action.kind === "approval") weekly?.onApproved?.(current);
        }
      } catch (error) {
        reportDocReadFailure("read email after reconciliation", error, signal);
      }
    });
  }

  const saveLocked = polishing || locked || (chooseVendorRecipients && !recipientsEligible);
  const { effectiveSaveLocked, approveLocked, skipLocked } = computeLocks({
    weekly,
    saveLocked,
    polishStale,
    skipped,
    notice,
    conflict: !!conflict,
    guards,
  });

  function save(kind: "edit" | "approval", revise = false) {
    if (card.approved || (kind === "approval" ? approveLocked : effectiveSaveLocked)) return;
    const exactCopy = !!weekly && kind === "approval";
    const recipients = weekly ? [weekly.address] : selectedRecipients;
    const subject = exactCopy ? card.subject : inputs.subject;
    const emailBody = exactCopy ? card.body : inputs.body;
    if (!recipients.length || !subject.trim() || !emailBody.trim()) {
      setNotice({ kind: "message", text: "Enter at least one To address, a subject and an email body." });
      return;
    }
    const command = {
      idempotency_key: crypto.randomUUID(),
      version: exactCopy ? card.version : version,
      ...serializeDraftProvenance(provenance),
    };
    if (kind === "approval") {
      if (!card.cc) return;
      const body: EmailApproval = { ...command, recipients, subject, body: emailBody, cc: card.cc };
      submit({ kind, body });
      return;
    }
    if (edits) {
      submit(buildEditAction(command, edits, recipients, subject, emailBody, revise, !!Polish));
      return;
    }
    if (revise) onRevise?.(card);
  }

  function skipCopy() {
    if (!weekly || card.approved || skipLocked) return;
    submit({ kind: "skip", body: { idempotency_key: crypto.randomUUID(), version: card.version } });
  }

  async function refresh(signal: AbortSignal) {
    const current = await docFetch(path, docEmailDraft, { signal });
    setUpdated(current);
    setPrevious(undefined);
    if (
      weekly &&
      edits &&
      (current.version !== version || current.subject !== card.subject || current.body !== card.body)
    ) {
      setConflict({ local: { subject: inputs.subject, body: inputs.body }, latest: current });
      setEdits(undefined);
      setNotice(undefined);
      return;
    }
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

  function keepLatestVersion() {
    setConflict(undefined);
    setEdits(undefined);
    setNotice(undefined);
  }

  function applyConflictingEdits() {
    if (!conflict) return;
    setEdits({
      version: conflict.latest.version,
      provenance: manualDraft,
      values: { subject: conflict.local.subject, body: conflict.local.body },
    });
    setConflict(undefined);
    setNotice(undefined);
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
    skipCopy,
    skipped,
    ...guards,
    conflict,
    keepLatestVersion,
    applyConflictingEdits,
    restoreSafeCopy,
    vendor: { chooseVendorRecipients, eligibleContacts, selectedRecipients, recipientsEligible },
    steering: {
      id: card.id,
      version,
      text,
      disabled: !canPolish,
      apply: rewrite,
      undo: restore,
      block,
      onStaleChange: setPolishStale,
      refresh,
    },
    changedRecipients,
    saveLocked: effectiveSaveLocked,
    approveLocked,
    skipLocked,
  };
}

const weeklySourceKinds: Record<WeeklyUpdateSource["kind"], string> = {
  activity: "Activity",
  email: "Email",
  document: "Document",
  tour_plan: "Tour",
  offer: "Offer",
  deal_phase_change: "Phase change",
  next_step: "Next step",
  weekly_call_excerpt: "Call excerpt",
};

function WeeklySourcesDrawer({ sources }: { sources: readonly WeeklyUpdateSource[] }) {
  return (
    <details className="home-doc-work-part">
      <summary>Review sources ({sources.length})</summary>
      {sources.length === 0 ? (
        <p className="home-doc-work-copy">No verified sources attached to this copy.</p>
      ) : (
        <ul className="home-doc-work-notes">
          {sources.map((source) => (
            <li key={`${source.kind}:${source.id}:${source.revision}`}>
              <strong>{weeklySourceKinds[source.kind]}</strong>
              {source.label ? ` · ${source.label}` : ""}
              {source.status && source.status !== "current" ? ` (${source.status})` : ""}
              {source.happened_on ? ` · ${source.happened_on}` : ""}
              {source.summary ? <p className="home-doc-work-copy">{source.summary}</p> : null}
              {source.excerpt ? <p className="home-doc-work-copy">{source.excerpt}</p> : null}
              {source.href ? (
                <a className="doc-chat__action" href={source.href}>
                  Open source
                </a>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

function WeeklyNotices({
  hasForbiddenAttachments,
  recipientMismatch,
  hasStaleSources,
  unsafeNotice,
  restoreSafeCopy,
  conflict,
  keepLatestVersion,
  applyConflictingEdits,
}: {
  hasForbiddenAttachments: boolean;
  recipientMismatch: boolean;
  hasStaleSources: boolean;
  unsafeNotice: { explanation: string; sentence?: string | undefined } | undefined;
  restoreSafeCopy: () => void;
  conflict: { local: DraftText; latest: EmailDraft } | undefined;
  keepLatestVersion: () => void;
  applyConflictingEdits: () => void;
}) {
  return (
    <>
      {hasForbiddenAttachments && <p role="alert">Attachments are not allowed on weekly updates.</p>}
      {recipientMismatch && <p role="alert">Recipient does not match the prepared weekly update.</p>}
      {hasStaleSources && <p role="alert">Review facts before approving. Source details changed.</p>}
      {unsafeNotice && (
        <div className="home-doc-work-part" role="alert">
          <p>{unsafeNotice.explanation}</p>
          {unsafeNotice.sentence && <p className="home-doc-work-copy">Sentence: “{unsafeNotice.sentence}”</p>}
          <p>Last safe copy is kept. Approval is blocked until you fix or restore it.</p>
          <div className="doc-chat__waiting-actions">
            <button type="button" className="v2-btn v2-btn--secondary" onClick={restoreSafeCopy}>
              Restore last safe copy
            </button>
          </div>
        </div>
      )}
      {conflict && (
        <section className="home-doc-work-part" aria-label="Version conflict comparison">
          <h4>Compare versions (latest v{conflict.latest.version})</h4>
          <div>
            <strong>Latest saved version</strong>
            <p>{conflict.latest.subject}</p>
            <p className="home-doc-work-copy">{conflict.latest.body}</p>
          </div>
          <div>
            <strong>Your unsaved edits</strong>
            <p>{conflict.local.subject}</p>
            <p className="home-doc-work-copy">{conflict.local.body}</p>
          </div>
          <div className="doc-chat__waiting-actions">
            <button type="button" className="v2-btn v2-btn--secondary" onClick={keepLatestVersion}>
              Keep latest version
            </button>
            <button type="button" className="v2-btn v2-btn--quiet" onClick={applyConflictingEdits}>
              Use my edits
            </button>
          </div>
        </section>
      )}
    </>
  );
}

function EmailHeader({
  weekly,
  card,
  hasPolish,
  destination,
  targetLabel,
  skipped,
}: {
  weekly: WeeklyCardConfig | undefined;
  card: EmailDraft;
  hasPolish: boolean;
  destination: string;
  targetLabel: string | undefined;
  skipped: boolean;
}) {
  const heading = weekly ? "Weekly update" : hasPolish ? "Saved draft" : "Email draft";
  return (
    <>
      {weekly ? (
        <header className="v2-pane-band">
          <span className="v2-tag">{weekly.audienceLabel}</span>
          <span>v{card.version}</span>
        </header>
      ) : null}
      <h3>{heading}</h3>
      <p className="doc-chat__proposal-for">
        {weekly?.recipientName ? `${weekly.recipientName} · ` : ""}
        Email from your CARR mailbox · saved to{" "}
        <a className="doc-chat__action" href={destination}>
          {targetLabel ?? `the ${card.target_kind}`}
        </a>{" "}
        when sent
      </p>
      {skipped && <p role="status">Skipped</p>}
    </>
  );
}

function VendorRecipientsFieldset({
  locked,
  eligibleContacts,
  selectedRecipients,
  notice,
  recipientsEligible,
  holdReason,
  change,
}: {
  locked: boolean;
  eligibleContacts: VendorOutreachSession["eligible_contacts"];
  selectedRecipients: string[];
  notice: EmailNotice | undefined;
  recipientsEligible: boolean;
  holdReason: string | null | undefined;
  change: (field: EmailField, value: string) => void;
}) {
  return (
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
          {holdReason ??
            (eligibleContacts.length ? "Choose an eligible contact." : "No eligible contacts are available.")}
        </p>
      )}
    </fieldset>
  );
}

function DraftSteeringSlot({
  Polish,
  card,
  edits,
  steering,
}: {
  Polish: EmailDraftProps["polish"];
  card: EmailDraft;
  edits: EmailEdits | undefined;
  steering: PolishProps;
}) {
  if (Polish) return <Polish {...steering} />;
  return (
    <DraftSteering
      target={{ kind: "doc_email", draft_id: card.id, version: steering.version }}
      liveVersion={String(card.version)}
      owner={edits ?? card}
      text={steering.text}
      disabled={steering.disabled}
      apply={steering.apply}
      undo={steering.undo}
    />
  );
}

function resolveUnsafeNotice(localUnsafe: ReturnType<typeof checkWeeklyLocalCopy>, notice: EmailNotice | undefined) {
  if (localUnsafe) return { explanation: localUnsafe.message, sentence: localUnsafe.sentence };
  if (notice?.kind === "unsafe_copy") return { explanation: notice.explanation, sentence: notice.sentence };
  return undefined;
}

export function EmailDraftCard(props: EmailDraftProps) {
  const {
    primary = "v2-btn v2-btn--primary",
    polish: Polish,
    vendorOutreach,
    targetLabel,
    disabled,
    weekly,
    onRevise,
  } = props;
  const editor = useDraftEditor(props);
  const { card, locked, busy, notice, inputs, change, edits, loadLatest, save, submit, skipCopy, skipped, vendor } =
    editor;
  const { chooseVendorRecipients, eligibleContacts, selectedRecipients, recipientsEligible } = vendor;
  const fieldId = useId();
  const destination = emailDestination[card.target_kind] + card.target_id;
  const { check, reviewedCc, noticeText } = emailStatus(card, notice, vendorOutreach);
  const unsafeNotice = resolveUnsafeNotice(editor.localUnsafe, notice);
  const editable = !card.approved && !skipped;

  function emailInput(field: EmailField) {
    const id = `${fieldId}-${field}`;
    const readOnlyField = !editable || (!!weekly && field === "recipients");
    const fieldProps = {
      id,
      value: inputs[field],
      readOnly: readOnlyField,
      onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
        change(field, event.currentTarget.value),
    };
    return (
      <div className="doc-chat__email-field">
        <label htmlFor={id}>{emailFieldLabels[field]}</label>
        {field === "body" ? <textarea {...fieldProps} /> : <input {...fieldProps} />}
      </div>
    );
  }

  return (
    <section className="v2-decision-card doc-chat__proposal doc-chat__email" aria-label="Email draft">
      <EmailHeader
        weekly={weekly}
        card={card}
        hasPolish={!!Polish}
        destination={destination}
        targetLabel={targetLabel}
        skipped={skipped}
      />
      {chooseVendorRecipients && (
        <VendorRecipientsFieldset
          locked={locked}
          eligibleContacts={eligibleContacts}
          selectedRecipients={selectedRecipients}
          notice={notice}
          recipientsEligible={recipientsEligible}
          holdReason={vendorOutreach?.hold_reason}
          change={change}
        />
      )}
      <fieldset disabled={editable && locked}>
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
      {!weekly && card.attachments?.length ? (
        <ul aria-label="Attachments">
          {card.attachments.map((file) => (
            <li key={file.document_id}>
              {file.name} · {file.bytes} bytes
            </li>
          ))}
        </ul>
      ) : null}
      {weekly?.sources && <WeeklySourcesDrawer sources={weekly.sources} />}
      {editable && editor.changedRecipients && <p role="status">Save and review the recipients before rewriting.</p>}
      {editable && <DraftSteeringSlot Polish={Polish} card={card} edits={edits} steering={editor.steering} />}
      <WeeklyNotices
        hasForbiddenAttachments={editor.hasForbiddenAttachments}
        recipientMismatch={editor.recipientMismatch}
        hasStaleSources={editor.hasStaleSources}
        unsafeNotice={unsafeNotice}
        restoreSafeCopy={editor.restoreSafeCopy}
        conflict={editor.conflict}
        keepLatestVersion={editor.keepLatestVersion}
        applyConflictingEdits={editor.applyConflictingEdits}
      />
      {noticeText && notice?.kind !== "unsafe_copy" && <p role="alert">{noticeText}</p>}
      {notice?.kind === "stale" && (
        <div className="doc-chat__waiting-actions">
          <button type="button" className="v2-btn v2-btn--secondary" disabled={busy || disabled} onClick={loadLatest}>
            Load latest draft
          </button>
        </div>
      )}
      {!skipped && (
        <DraftActions
          primary={primary}
          card={card}
          revise={!weekly && !!onRevise}
          edited={!!edits}
          weekly={!!weekly}
          weeklyDirty={editor.weeklyDirty}
          check={check}
          busy={busy || disabled}
          locked={editor.saveLocked}
          approveLocked={editor.approveLocked}
          skipLocked={editor.skipLocked}
          reviewedCc={reviewedCc}
          save={save}
          submit={submit}
          cancelEdit={editor.restoreSafeCopy}
          skip={skipCopy}
        />
      )}
      <SendOutcomes {...{ card, destination, check, busy, disabled, locked, weekly: !!weekly, submit }} />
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
  weekly,
  submit,
}: {
  card: EmailDraft;
  destination: string;
  check: EmailAction | undefined;
  busy: boolean;
  disabled: boolean;
  locked: boolean;
  weekly: boolean;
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
                {weekly && copy.outcome === "pending" && !copy.review_required_at && (
                  <small>Waiting for Outlook confirmation. Do not resend.</small>
                )}
                {(copy.outcome === "failed" || Boolean(copy.review_required_at)) && reason && <small>{reason}</small>}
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
  weekly,
  weeklyDirty,
  check,
  busy,
  locked,
  approveLocked,
  skipLocked,
  reviewedCc,
  save,
  submit,
  cancelEdit,
  skip,
}: {
  primary: string;
  card: EmailDraft;
  revise: boolean;
  edited: boolean;
  weekly: boolean;
  weeklyDirty: boolean;
  check: EmailAction | undefined;
  busy: boolean;
  locked: boolean;
  approveLocked: boolean;
  skipLocked: boolean;
  reviewedCc: EmailDraft["cc"];
  save: (kind: "edit" | "approval", revise?: boolean) => void;
  submit: (action: EmailAction) => void;
  cancelEdit: () => void;
  skip: () => void;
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
          {weekly && weeklyDirty && !check && (
            <button type="button" className="v2-btn v2-btn--quiet" onClick={cancelEdit} disabled={busy}>
              Cancel
            </button>
          )}
          {check && check.kind !== "retry" ? (
            <button type="button" className="v2-btn v2-btn--secondary" onClick={() => submit(check)} disabled={busy}>
              {emailCheckLabel[check.kind]}
            </button>
          ) : (
            <>
              <button
                type="button"
                className={primary}
                onClick={() => save("approval")}
                disabled={!reviewedCc || approveLocked}
              >
                Approve and send
              </button>
              {weekly && (
                <button type="button" className="v2-btn v2-btn--quiet" onClick={skip} disabled={skipLocked}>
                  Skip
                </button>
              )}
            </>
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
      : notice?.kind === "unsafe_copy"
        ? notice.explanation
        : notice?.text;
  return { check, reviewedCc, noticeText };
}
