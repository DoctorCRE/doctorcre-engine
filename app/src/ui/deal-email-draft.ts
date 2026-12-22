import { useRef, useState } from "react";
import { z } from "zod";
import type { DealEmailDraftReceipt, DealEmailDraftRequest, DealEmailDraftSource } from "../../../shared/deals.ts";

export type DealEmailDraftFetch = (path: string, init?: RequestInit) => Promise<Response>;

export type DealEmailDraftInput = {
  deal: string;
  request: DealEmailDraftFetch;
  source_kind: DealEmailDraftSource;
  label: string;
  recipients: readonly string[];
  subject: string;
  body: string;
  idempotency_key?: string | undefined;
  signal?: AbortSignal | undefined;
};

export type DealEmailDraftSaveResult =
  | { ok: true; draft: DealEmailDraftReceipt; message: string }
  | { ok: false; reason: "recipient_blocked" | "read_only" | "failed"; message: string };

const receiptSchema = z.object({
  draft_id: z.uuid(),
  conversation_id: z.uuid(),
  turn_id: z.uuid(),
  version: z.int().positive(),
  state: z.literal("pending"),
  approved: z.literal(false),
  mailbox_user_id: z.uuid(),
  target: z.object({ kind: z.literal("deal"), id: z.uuid() }),
  recipients: z.array(z.string().min(1)).min(1),
  subject: z.string(),
  body: z.string(),
  review_href: z.string().min(1),
  replayed: z.literal(true).optional(),
});

const blockedSchema = z.object({
  reason: z.literal("recipient_blocked"),
  hold_reason: z.string().nullable().optional(),
});

const idempotencyKeys = new WeakMap<DealEmailDraftFetch, Map<string, string>>();

function normalizeRecipients(recipients: readonly string[]) {
  return [...new Set(recipients.map((email) => email.trim().toLowerCase()).filter(Boolean))];
}

export function dealEmailDraftSignature(
  draft: Pick<DealEmailDraftInput, "deal" | "source_kind" | "label" | "recipients" | "subject" | "body">,
) {
  return JSON.stringify({
    deal: draft.deal.toLowerCase(),
    source_kind: draft.source_kind,
    label: draft.label.trim(),
    recipients: normalizeRecipients(draft.recipients),
    subject: draft.subject.trim(),
    body: draft.body,
  });
}

function stableIdempotencyKey(request: DealEmailDraftFetch, signature: string) {
  let keys = idempotencyKeys.get(request);
  if (!keys) {
    keys = new Map();
    idempotencyKeys.set(request, keys);
  }
  let key = keys.get(signature);
  if (!key) {
    key = crypto.randomUUID();
    keys.set(signature, key);
  }
  return key;
}

export async function saveDealEmailDraft(input: DealEmailDraftInput): Promise<DealEmailDraftSaveResult> {
  const recipients = normalizeRecipients(input.recipients);
  const label = input.label.trim();
  const subject = input.subject.trim();
  const signature = dealEmailDraftSignature({ ...input, label, recipients, subject });
  const idempotency_key = input.idempotency_key ?? stableIdempotencyKey(input.request, signature);
  const payload: DealEmailDraftRequest = {
    idempotency_key,
    source_kind: input.source_kind,
    label,
    recipients,
    subject,
    body: input.body,
  };
  const timeout = AbortSignal.timeout(15_000);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await input.request(`/api/engine/deals/${encodeURIComponent(input.deal)}/email-draft`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal,
      body: JSON.stringify(payload),
    });
  } catch (error) {
    if (input.signal?.aborted) throw error;
    return {
      ok: false,
      reason: "failed",
      message: "Couldn’t save the mailbox draft. Check your connection and try again.",
    };
  }
  if (response.status === 403) {
    return { ok: false, reason: "read_only", message: "Can’t save drafts in read-only mode." };
  }
  if (response.status === 409) {
    const blocked = blockedSchema.safeParse(await response.json().catch(() => null));
    if (blocked.success) {
      const reason = blocked.data.hold_reason?.trim();
      const detail = reason ? ` (${reason})` : "";
      return {
        ok: false,
        reason: "recipient_blocked",
        message: `Can’t save draft. A recipient is on a do-not-contact hold${detail}.`,
      };
    }
    return { ok: false, reason: "failed", message: "Couldn’t save the mailbox draft." };
  }
  if (!response.ok) {
    return { ok: false, reason: "failed", message: "Couldn’t save the mailbox draft." };
  }
  const parsed = receiptSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) {
    return { ok: false, reason: "failed", message: "Couldn’t save the mailbox draft." };
  }
  const { replayed, ...rest } = parsed.data;
  const draft: DealEmailDraftReceipt = replayed === true ? { ...rest, replayed: true } : rest;
  return { ok: true, draft, message: "Draft saved to your mailbox." };
}

export function useDealEmailDraftAction(
  draft: Omit<DealEmailDraftInput, "deal" | "request" | "idempotency_key" | "signal"> & {
    deal?: string | undefined;
    request?: DealEmailDraftFetch | undefined;
  },
  onNotice: (message: string) => void,
) {
  const inFlight = useRef(false);
  const [saving, setSaving] = useState(false);
  const [savedSignature, setSavedSignature] = useState<string | null>(null);
  const canSave = Boolean(draft.deal && draft.request && draft.recipients.length > 0);
  const signature = draft.deal ? dealEmailDraftSignature({ ...draft, deal: draft.deal }) : "";
  const saved = Boolean(signature && savedSignature === signature);

  async function save() {
    if (!draft.deal || !draft.request || !draft.recipients.length || inFlight.current || saved) return;
    inFlight.current = true;
    setSaving(true);
    try {
      const result = await saveDealEmailDraft({
        deal: draft.deal,
        request: draft.request,
        source_kind: draft.source_kind,
        label: draft.label,
        recipients: draft.recipients,
        subject: draft.subject,
        body: draft.body,
      });
      if (result.ok) setSavedSignature(signature);
      onNotice(result.message);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return { canSave, saving, saved, save };
}
