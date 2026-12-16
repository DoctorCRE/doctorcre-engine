import { z } from "zod";
import type { CallSuggestionStep } from "../../../../shared/deals.ts";
import type { DealDraft } from "../../../../shared/doc-deal-decisions.ts";
import type { HomeFilingOptions, HomeFilingOptionsRequest } from "../../../../shared/home-triage.ts";
import { parseCallSuggestionStep } from "../call-suggestion-step.tsx";
import { reportAppFailure } from "../failure-report.ts";
import { sendOutcome } from "../send-outcome.ts";
import { type EmailThread, emailThread } from "./email-thread.ts";
import type { CardReview, InboxItem, ReviewItem, ReviewRequest } from "./inbox.tsx";
import { isRecord } from "./record.ts";
import { deriveScheduleState, parseReplyRelease, replySender } from "./reply-schedule.ts";

type Rpc = (name: string, args: unknown, signal?: AbortSignal) => Promise<unknown>;
const string = (value: unknown) => (typeof value === "string" ? value : null);
export function decisionDraftVersion(draft: DealDraft) {
  return draft.kind === "reply" ? draft.revision : draft.version;
}

export function decisionDraftId(draft: DealDraft) {
  return draft.kind === "reply" ? draft.id : draft.turn_id;
}

export function decisionReply(draft: Extract<DealDraft, { kind: "reply" }>): InboxItem {
  const item_id = `reply_draft:${draft.id}`;
  const source_version = String(draft.revision);
  return {
    item_id,
    title: "Broker reply",
    engine_marks: true,
    source_type: "email_proposal",
    source_id: draft.id,
    source_version,
    source_state: "needs_attention",
    kind_label: "Reply draft",
    section: "inbox",
    disposition: "inbox",
    base_version: source_version,
    activity_at: "",
    hold_until: null,
    unseen: false,
    snoozed_until: null,
    completed_at: null,
    context_label: null,
    due_on: null,
    open_url: null,
    merged_source_ids: [draft.id],
    action_id: null,
    action_version: null,
    deal_id: null,
    ...{ reply_draft_id: draft.id, reply_draft_status: "pending" },
  };
}

const unreadable = () => Error("Could not verify this review. Close and reopen the card.");
const kinds = new Map([
  ["next_step", "Next step"],
  ["next_step_done", "Step that may be done"],
  ["log_call", "Log a call"],
  ["phase_move", "Deal progress"],
  ["file_to_deal", "File this email"],
  ["possible_new_deal", "Possible new deal"],
  ["lead_stage_move", "Lead progress"],
  ["new_lead", "New lead"],
  ["email_lead", "Possible lead"],
]);
// Rule 99: only these failures never pressed Send, so the owner may approve them again.
const resendable = new Map([
  ["aborted_before_dispatch", "Didn't send. Sending stopped before delivery."],
  ["submission_recipients_invalid", "Didn't send. The recipients were refused. Correct them and send again."],
]);
// Rule 99: these may still be approved again or found sent, so they stay on Home.
const mayStillSend = (failure: string) => resendable.has(failure) || failure.startsWith("unconfirmed_after_");
function draftStatus(status: unknown, failure: string | null) {
  if (status === "approved") return "Sending";
  if (status === "sent") return "Sent";
  if (status !== "failed") return null;
  if (failure?.startsWith("unconfirmed_after_")) return "Checking the Sent folder";
  return resendable.get(failure ?? "") ?? "Didn't send. Reply from Outlook.";
}
export function draftCardStatus(item: InboxItem) {
  if (!item.engine_marks || item.source_state === "done" || draftDelivery(item) || draftRequiresReview(item))
    return null;
  const draft = draftReference(item);
  return draft ? draftStatus(draft.status, draft.failureReason) : null;
}

type FilingMember = {
  raw: Record<string, unknown>;
  id: string;
  emailId: string;
  subject: string;
  group: string | null;
};
type ProposalReference = { id: string; emailId: string | null; raw: Record<string, unknown>; member?: FilingMember };

export function filingMembers(item: ReviewItem) {
  if (!("filing_members" in item) || !Array.isArray(item.filing_members)) return;
  const members = new Map<string, FilingMember>();
  for (const row of item.filing_members) {
    if (!isRecord(row) || typeof row.proposal_id !== "string" || typeof row.activity_id !== "string")
      throw unreadable();
    members.set(row.proposal_id, {
      raw: row,
      id: row.proposal_id,
      emailId: row.activity_id,
      subject: string(row.subject)?.trim() || "No subject",
      group: string(row.display_group),
    });
  }
  return members;
}

function isEmailFiling(row: Record<string, unknown>) {
  return row.activity_kind === "email" && (row.kind === "file_to_deal" || row.kind === "possible_new_deal");
}

export function proposalReferences(item: ReviewItem): ProposalReference[] {
  const review = "completion_review" in item ? item.completion_review : null;
  if (isRecord(review) && typeof review.proposal_id === "string")
    return [{ id: review.proposal_id, emailId: null, raw: review }];
  const suggestions = "suggestions" in item ? item.suggestions : null;
  const members = filingMembers(item);
  const refs = new Map<string, ProposalReference>();
  for (const row of Array.isArray(suggestions) ? suggestions : []) {
    if (!isRecord(row) || typeof row.id !== "string") continue;
    if (members && isEmailFiling(row)) continue;
    refs.set(row.id, { id: row.id, emailId: row.activity_kind === "email" ? string(row.activity_id) : null, raw: row });
  }
  for (const member of members?.values() ?? [])
    refs.set(member.id, { id: member.id, emailId: member.emailId, raw: member.raw, member });
  return [...refs.values()];
}

export function proposalIds(item: ReviewItem) {
  return proposalReferences(item).map(({ id }) => id);
}

export function draftReference(item: ReviewItem) {
  const id = "reply_draft_id" in item ? string(item.reply_draft_id) : null;
  if (id && item.source_version)
    return {
      id,
      version: item.source_version,
      status: "reply_draft_status" in item ? string(item.reply_draft_status) : null,
      failureReason: "failure_reason" in item ? string(item.failure_reason) : null,
      delivery: "send_outcome" in item ? item.send_outcome : null,
      reviewRequired: "review_required" in item && item.review_required === true,
    };
  const fallback = "fallback_reply_draft" in item ? item.fallback_reply_draft : null;
  if (
    isRecord(fallback) &&
    typeof fallback.id === "string" &&
    typeof fallback.version === "string" &&
    ["pending", "approved", "failed", "sent"].includes(String(fallback.status))
  )
    return {
      id: fallback.id,
      version: fallback.version,
      status: string(fallback.status),
      failureReason: string(fallback.failure_reason),
      delivery: fallback.send_outcome,
      reviewRequired: fallback.review_required === true,
    };
  return null;
}
export function draftDelivery(item: ReviewItem) {
  const draft = draftReference(item);
  const delivery = sendOutcome(draft?.delivery);
  return delivery && draft && delivery.draft_id === draft.id && String(delivery.version) === draft.version
    ? delivery
    : null;
}

export function draftRequiresReview(item: ReviewItem) {
  return draftReference(item)?.reviewRequired === true;
}

export function failedForGood(item: ReviewItem) {
  const draft = draftReference(item);
  if (draft?.reviewRequired) return false;
  const delivery = draftDelivery(item);
  return delivery
    ? delivery.outcome === "failed" && !delivery.retry_eligible
    : draft?.status === "failed" && !!draft.failureReason && !mayStillSend(draft.failureReason);
}
export const hasEngineReview = (item: InboxItem) =>
  Boolean(item.engine_marks && (draftReference(item) || proposalIds(item).length));

function combineThreads(threads: EmailThread[]): EmailThread {
  const messages = new Map(threads.flatMap(({ messages }) => messages.map((message) => [message.id, message])));
  return {
    subject: threads.find(({ subject }) => subject)?.subject ?? null,
    messages: [...messages.values()].sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt)).reverse(),
  };
}

function source(value: unknown) {
  if (!isRecord(value)) return null;
  const happened = string(value.happened_at);
  const sender = string(value.sender_name) || string(value.sender) || string(value.contact);
  const from =
    value.kind === "call"
      ? `From your call${sender ? ` with ${sender}` : ""}`
      : value.kind === "meeting"
        ? "From this meeting"
        : value.kind === "email"
          ? sender
            ? `From ${sender}`
            : "From this email"
          : "From this note";
  return {
    from,
    excerpt: value.kind === "email" ? "" : string(value.body) || string(value.summary) || "",
    occurredAt: happened && Number.isFinite(Date.parse(happened)) ? happened : null,
  };
}

async function answer(rpc: Rpc, name: string, args: unknown, signal?: AbortSignal) {
  const value = await rpc(name, args, signal).catch((error: unknown) => {
    if (isRecord(error) && isRecord(error.payload)) return error.payload;
    throw error;
  });
  if (isRecord(value) && (typeof value.error === "string" || typeof value.http_status === "number")) {
    const error = string(value.error) ?? "suggestion_refused";
    if (name === "decide-engine-home-proposal" && error === "already_decided" && value.http_status === 409)
      return value;
    const replyWrite = name === "submit-engine-home-draft" || name === "retry-engine-home-draft";
    const resolved = ["already_decided", "not_found"].includes(error) || (error === "draft_changed" && !replyWrite);
    const code = resolved ? "home_review_resolved" : error === "not_mailbox_owner" ? "email_draft_not_owner" : error;
    throw Object.assign(Error(code), { payload: { ...value, error: code } });
  }
  if (!isRecord(value)) throw unreadable();
  return value;
}
export const openStepRefusal =
  "You already have an open step for this client or deal. Finish or change that step first.";

export type FilingReasonRefusal = { dealId: string; message: string };

export type DealFilingReason = { required: true; hint: string } | { required: false; hint: null };

export async function readDealFilingReason(
  rpc: Rpc,
  id: string,
  dealId: string,
  signal: AbortSignal,
): Promise<DealFilingReason> {
  return parseFilingReason(await answer(rpc, "read-engine-home-proposal", { id, deal_id: dealId }, signal));
}

function parseFilingReason(value: unknown): DealFilingReason {
  if (!isRecord(value)) throw unreadable();
  if (value.reason_required === true && typeof value.hint === "string" && value.hint.trim())
    return { required: true, hint: value.hint };
  if (value.reason_required === false && value.hint === null) return { required: false, hint: null };
  throw unreadable();
}

const filingKind = z.enum(["deal", "vendor", "client", "lead"]);
const partyKind = z.enum(["vendor", "client", "lead"]);
const filingRecord = z.object({ id: z.guid(), name: z.string() });
const filingOptions = z.object({
  proposal_id: z.guid(),
  activity_id: z.guid(),
  routing_revision: z.string(),
  allowed: filingKind.array(),
  filed_deals: filingRecord.array(),
  suggested: filingRecord.extend({ kind: filingKind, why: z.string() }).array(),
  directory: filingRecord
    .extend({
      client: z.string().nullable(),
      stage: z.string(),
      parked: z.boolean(),
      fileable: z.boolean(),
    })
    .array(),
  matches: filingRecord.extend({ kind: partyKind, context: z.string().nullable() }).array(),
  next: z.string().nullable(),
});

export type FilingPair = Pick<HomeFilingOptionsRequest, "proposal_id" | "activity_id">;
type FilingQuery = HomeFilingOptionsRequest & { routing_revision?: string };

async function filingRead(path: string, signal: AbortSignal): Promise<unknown> {
  const { sessionFetch } = await import(new URL("./private-session.js", import.meta.url).href);
  const response: Response = await sessionFetch(path, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) throw Error("Filing unavailable.");
  return response.json();
}

export async function readFilingOptions({ routing_revision, ...query }: FilingQuery, signal: AbortSignal) {
  const value: HomeFilingOptions = filingOptions.parse(
    await filingRead(`/api/engine/home/filing-options?${new URLSearchParams(query)}`, signal),
  );
  if (
    value.proposal_id !== query.proposal_id ||
    value.activity_id !== query.activity_id ||
    (routing_revision !== undefined && value.routing_revision !== routing_revision)
  )
    throw unreadable();
  return value;
}

export async function previewFilingDeal(pair: FilingPair, dealId: string, signal: AbortSignal) {
  const query = new URLSearchParams({ deal_id: dealId });
  const value = await filingRead(`/api/engine/proposals/${encodeURIComponent(pair.proposal_id)}?${query}`, signal);
  return parseFilingReason(value);
}

export function filingReasonRefusal(error: unknown, dealId: string): FilingReasonRefusal | null {
  const payload = isRecord(error) && isRecord(error.payload) ? error.payload : null;
  return payload?.http_status === 422 &&
    payload.error === "database_refused_the_statement" &&
    payload.rule === "proposal_filing_reason"
    ? { dealId, message: "This email isn't linked to that deal yet. Add a short reason to file it there." }
    : null;
}

export function proposalRefusal(error: unknown) {
  const payload = isRecord(error) && isRecord(error.payload) ? error.payload : null;
  const status = payload?.http_status;
  if (payload?.error === "home_routing_changed") return "Home changed. Refresh the inbox and try again.";
  if (!payload || typeof status !== "number" || status < 400 || status >= 500) return null;
  switch (payload.error) {
    case "open_step_exists":
      return `${openStepRefusal} Or drop this suggestion.`;
    case "version_conflict":
      return "current_stage" in payload
        ? "This lead has moved since the suggestion. Drop it, or open the lead."
        : "This deal has moved since the suggestion. Drop it, or open the deal.";
    case "home_review_resolved":
      return "This suggestion is already gone. Refresh the inbox to see what remains.";
    default:
      return status === 401 || status === 403
        ? "Sign in as the partner who can decide this suggestion."
        : "This suggestion could not be saved. Review the linked record or drop the suggestion.";
  }
}
type FilingChoice = { kind: "deal" | "vendor"; label: string };

function filingChoices(value: unknown): FilingChoice[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw unreadable();
  const choices = new Map<FilingChoice["kind"], FilingChoice>();
  for (const choice of value) {
    if (!isRecord(choice) || (choice.kind !== "deal" && choice.kind !== "vendor") || typeof choice.label !== "string")
      throw unreadable();
    choices.set(choice.kind, { kind: choice.kind, label: choice.label });
  }
  return [...choices.values()];
}

type StepOwner = { id: string; label: "Joe" | "Dell" };
export type StepOwnerRead = {
  actor: "joe" | "dell" | null;
  read(signal?: AbortSignal): Promise<unknown>;
};

async function stepOwners({ read }: StepOwnerRead, signal?: AbortSignal) {
  const value = await read(signal).catch((error: unknown) => {
    if (!signal?.aborted) reportAppFailure("Could not read Home step owners.", error);
    return null;
  });
  const partners = new Map<"joe" | "dell", StepOwner>();
  if (!Array.isArray(value)) return partners;
  for (const row of value) {
    if (!isRecord(row) || (row.slug !== "joe" && row.slug !== "dell")) continue;
    const id = string(row.owner_party_id);
    if (id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
      partners.set(row.slug, { id, label: row.slug === "joe" ? "Joe" : "Dell" });
  }
  return partners;
}

export type Suggestion = {
  id: string;
  kind: string;
  label: string;
  target: string | null;
  reason: string | null;
  emailLead: boolean;
  senderAddress: string | null;
  source: ReturnType<typeof source>;
  what: string | null;
  dueOn: string | null;
  currentStep?: CallSuggestionStep | null;
  leadStep?: true;
  editable: boolean;
  owner?: { defaultId: string; options: StepOwner[] };
  completion: boolean;
  canAccept: boolean;
  filingChoices: FilingChoice[] | undefined;
  filingEmailId: string | null;
  routingRevision?: string;
  emailId: string | null;
  sourceDate: string | null;
  thread: EmailThread | null;
  member?: FilingMember;
};

// Header, greeting and "On … wrote:" lines say nothing about the deal.
const notAReason =
  /^(?:(?:from|to|cc|sent|date|subject):|(?:hi|hello|hey|dear|good (?:morning|afternoon|evening))\b[^.!?,]{0,40}[,!:]?$|on\b.*\bwrote:$)/i;
function firstLine(text: string) {
  const line = text
    .split("\n")
    .map((row) => row.replace(/^(?:>\s*)+/, "").trim())
    .find((row) => row && !notAReason.test(row));
  return line && line.length > 160 ? `${line.slice(0, 159)}…` : line || null;
}

function parseProposal(value: Record<string, unknown>, { id, emailId, member }: ProposalReference, canAccept: boolean) {
  const kind = string(value.kind) ?? "";
  const label = kinds.get(kind);
  if (value.proposal_id !== id || typeof value.evidence !== "string" || !label) throw unreadable();
  const change = string(value.to_phase) || string(value.to_stage);
  const activity = isRecord(value.source_activity) ? value.source_activity : null;
  const leadCandidate = value.kind === "email_lead" && activity?.id === null && !Array.isArray(value.thread);
  const thread =
    !leadCandidate && (Array.isArray(value.thread) || activity?.kind === "email") ? emailThread(value) : null;
  const exactWhen = thread?.messages.find(({ id }) => id === emailId)?.occurredAt;
  const sourceDate =
    exactWhen ?? (activity?.kind !== "email" || activity.id === emailId ? string(activity?.happened_at) : null);
  const choices = filingChoices(member?.raw.filing_choices ?? value.filing_choices);
  const revision = string(member?.raw.routing_revision) ?? string(value.routing_revision);
  const newDeal = value.kind === "possible_new_deal";
  const leadStep =
    kind === "next_step" && Boolean(string(value.party_id)) && !string(value.deal_id) && "current_step" in value;
  const proposal: Suggestion = {
    id,
    kind,
    label: choices ? "File this email" : label,
    target: string(value.target_name) || (newDeal ? string(activity?.sender_name) : null),
    // Imported proposals can store raw email quotes in evidence.
    reason: thread ? string(value.reason) || (newDeal ? firstLine(value.evidence) : null) : value.evidence,
    emailLead: value.kind === "email_lead",
    senderAddress: leadCandidate ? string(activity?.sender) : null,
    source: thread ? null : source(activity),
    what: string(value.what) || change?.replaceAll("_", " ") || null,
    dueOn: string(value.due_on),
    ...(leadStep && { leadStep: true }),
    ...((leadStep || (kind === "next_step" && activity?.kind === "call" && string(value.deal_id))) && {
      currentStep: parseCallSuggestionStep(value.current_step),
    }),
    editable: value.kind === "next_step",
    completion: value.kind === "next_step_done",
    canAccept,
    filingChoices: choices,
    filingEmailId: choices?.length ? emailId : null,
    ...(revision && { routingRevision: revision }),
    emailId,
    sourceDate,
    thread: thread ? combineThreads([thread]) : null,
    ...(member && { member }),
  };
  return { proposal, thread, ownerId: string(value.owner_party_id) };
}

export async function loadEngineReview(
  rpc: Rpc,
  item: ReviewItem,
  signal?: AbortSignal,
  owners?: StepOwnerRead,
): Promise<CardReview> {
  const draft = draftReference(item);
  const references = proposalReferences(item);
  if (!draft && !references.length) throw unreadable();
  const completion = "completion_review" in item && isRecord(item.completion_review) ? item.completion_review : null;
  const [reply, details] = await Promise.all([
    draft && loadDraft(rpc, item.item_id, draft, signal),
    Promise.all(
      references.map(async (reference) =>
        parseProposal(
          await answer(rpc, "read-engine-home-proposal", { id: reference.id }, signal),
          reference,
          completion?.can_resolve !== false,
        ),
      ),
    ),
  ]);
  const threads = details.flatMap(({ thread }) => (thread ? [thread] : []));
  const partners =
    owners && details.some(({ proposal }) => proposal.editable) ? await stepOwners(owners, signal) : null;
  const options = partners ? [...partners.values()] : [];
  const actorOwner = partners && owners?.actor ? partners.get(owners.actor)?.id : undefined;
  const proposals = details.map(({ proposal, ownerId }) => {
    if (!proposal.editable || options.length !== 2) return proposal;
    const proposed = ownerId ?? actorOwner;
    const defaultId = options.find(({ id }) => id === proposed)?.id ?? "";
    return { ...proposal, owner: { defaultId, options } };
  });
  if (reply) return { ...reply, proposals, thread: combineThreads([reply.thread, ...threads]) };
  return {
    kind: "suggestions",
    operations: [],
    proposals,
    ...(threads.length && { thread: combineThreads(threads) }),
  };
}

export type ReplyEvidence = {
  activityId: string | null;
  reason: "newer_partner_reply" | "review_evidence_unavailable" | null;
  happenedAt: string | null;
  body: string | null;
};

function replyEvidence(value: Record<string, unknown>, id: unknown): ReplyEvidence {
  const reason = value.reason;
  return {
    activityId: string(id),
    reason: reason === "newer_partner_reply" || reason === "review_evidence_unavailable" ? reason : null,
    happenedAt: string(value.review_happened_at),
    body: string(value.review_body),
  };
}

export function refusedReplyEvidence(error: unknown, version: unknown): ReplyEvidence | null {
  if (!isRecord(error) || !isRecord(error.payload)) return null;
  const value = error.payload;
  if (value.error !== "draft_changed" || value.version !== version) return null;
  const evidence = replyEvidence(value, typeof value.review_body === "string" ? value.review_activity_id : null);
  return evidence.reason ? evidence : null;
}

export type EngineDraftReview = Extract<CardReview, { kind: "reply_draft" }> & {
  thread: EmailThread;
  sourceActivityId: string | null;
};

async function loadDraft(
  rpc: Rpc,
  itemId: string,
  draft: { id: string; version: string },
  signal?: AbortSignal,
): Promise<EngineDraftReview> {
  const { id } = draft;
  const value = await answer(rpc, "read-engine-home-draft", { id }, signal);
  const review = parseDraft(value, itemId, id);
  if (review.reference.source_version !== draft.version)
    throw Object.assign(Error("Draft changed."), { payload: { error: "version_conflict" } });
  return review;
}

function parseDraft(value: Record<string, unknown>, itemId: string, id: string): EngineDraftReview {
  const { subject, body, version, status, to, cc } = value;
  if (
    value.draft_id !== id ||
    typeof subject !== "string" ||
    typeof body !== "string" ||
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    typeof status !== "string" ||
    !Array.isArray(value.attachments)
  )
    throw unreadable();
  const attachments = value.attachments.map((row: unknown) => {
    if (!isRecord(row) || typeof row.document_id !== "string" || typeof row.name !== "string") throw unreadable();
    return { id: row.document_id, name: row.name };
  });
  const args = { proposal_id: id, base_version: version };
  const recipients = typeof to === "string" && to && typeof cc === "string" && cc ? { to: [to], cc: [cc] } : null;
  const delivery = sendOutcome(value.send_outcome);
  const exactDelivery = delivery?.draft_id === id && delivery.version === version ? delivery : null;
  const schedule = deriveScheduleState(parseReplyRelease(value.release));
  const evidence =
    value.review_required === true
      ? replyEvidence(isRecord(value.review_block) ? value.review_block : {}, value.review_activity_id)
      : null;
  const managed = Boolean(evidence || (status === "pending" && !attachments.length));
  const sender = replySender(value.managed_sender);
  const failure = string(value.failure_reason);
  const correctRecipients = !exactDelivery && status === "failed" && failure === "submission_recipients_invalid";
  const operations: Extract<CardReview, { kind: "reply_draft" }>["operations"] =
    status === "pending"
      ? [
          { verb: "edit-email-draft", args },
          { verb: "dismiss-email-proposal", args },
        ]
      : [];
  if (
    recipients &&
    (!managed || sender.ready) &&
    (evidence?.activityId ||
      status === "pending" ||
      (status === "failed" && !exactDelivery && resendable.has(failure ?? "")))
  )
    operations.push({
      verb: "submit-email-draft",
      args: {
        ...args,
        subject,
        body,
        ...recipients,
        ...(managed ? { delivery_contract: "managed" } : {}),
      },
    });
  const statusMessage =
    exactDelivery || evidence || schedule.kind === "waiting" || schedule.kind === "releasing"
      ? null
      : draftStatus(status, failure);
  const thread = emailThread(value);
  const sourceActivityId = isRecord(value.source_activity) ? string(value.source_activity.id) : null;
  return {
    kind: "reply_draft",
    reference: {
      kind: "reply_draft",
      item_id: itemId,
      source_version: String(version),
      operations: operations.map((op) => op.verb),
    },
    draftId: id,
    draftVersion: version,
    subject,
    body,
    recipients,
    operations,
    managedSender: sender,
    sendUnavailableReason: statusMessage || "A reply needs the sender and the other partner’s work email.",
    thread,
    sourceActivityId,
    replyTo: thread.messages.find(({ id }) => id === sourceActivityId)?.sender ?? null,
    attachments,
    addresses: { to: string(to), cc: string(cc) },
    correctRecipients,
    statusMessage,
    sendOutcome: exactDelivery,
    reviewEvidence: evidence,
    schedule,
  };
}

export async function saveEngineReview(
  rpc: Rpc,
  item: ReviewItem,
  request: ReviewRequest,
  clearFilingReasons?: (proposalId: string) => void,
) {
  const { args, verb } = request;
  if (verb === "decide-engine-home-proposal") {
    const ref = proposalReferences(item).find(({ id }) => id === args.id);
    if (!ref) throw unreadable();
    if (ref.emailId && args.activity_id !== undefined && args.activity_id !== ref.emailId) throw unreadable();
    const activity = ref.member?.emailId ?? args.activity_id;
    const result = await answer(rpc, verb, activity ? { ...args, activity_id: activity } : args);
    if (result.error === "already_decided") return "already_decided";
    if (result.proposal_id !== args.id || result.status !== (args.decision === "accept" ? "accepted" : "dismissed"))
      throw unreadable();
    if (args.decision === "accept") clearFilingReasons?.(ref.id);
    return undefined;
  }
  const draft = draftReference(item);
  if (
    !draft ||
    draft.id !== args.proposal_id ||
    typeof args.base_version !== "number" ||
    String(args.base_version) !== draft.version
  )
    throw unreadable();
  const { id } = draft;
  const {
    idempotency_key,
    base_version: version,
    subject,
    body,
    reason,
    document_ids,
    review_activity_id,
    delivery_contract,
    scheduled_for,
    previous_attempt_id,
    attempt_id,
  } = args;
  const base = { id, idempotency_key, version };
  const text = { subject, body, ...(args.rewrite_id !== undefined && { rewrite_id: args.rewrite_id }) };
  const result =
    verb === "edit-email-draft"
      ? await answer(rpc, "edit-engine-home-draft", { ...base, ...text })
      : verb === "dismiss-email-proposal"
        ? await answer(rpc, "dismiss-engine-home-draft", { ...base, reason })
        : verb === "retry-engine-home-draft"
          ? await answer(rpc, verb, { ...base, previous_attempt_id, attempt_id, review_activity_id })
          : verb === "submit-email-draft" && Array.isArray(args.to) && Array.isArray(args.cc)
            ? await answer(rpc, "submit-engine-home-draft", {
                ...base,
                to: args.to[0],
                cc: args.cc[0],
                ...text,
                document_ids,
                delivery_contract: typeof scheduled_for === "string" ? "managed" : delivery_contract,
                ...(typeof scheduled_for === "string" && { scheduled_for }),
                review_activity_id,
              })
            : null;
  const expected =
    verb === "edit-email-draft" ? "pending" : verb === "dismiss-email-proposal" ? "dismissed" : "approved";
  if (
    !result ||
    result.draft_id !== id ||
    result.status !== expected ||
    (verb === "retry-engine-home-draft" && typeof result.attempt_id !== "string") ||
    typeof result.version !== "number" ||
    !Number.isSafeInteger(result.version) ||
    result.version <= version
  )
    throw unreadable();
  return result.version;
}
