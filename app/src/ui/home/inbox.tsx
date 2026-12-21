import type { DealDecisions } from "../../../../shared/doc-deal-decisions.ts";
import type { DocExclusionTarget } from "../../../../shared/doc-exclusion-rules.ts";
import type {
  CoveredByMeeting,
  HomeContact,
  HomeDashboardCard,
  HomeDealStakes,
  HomeDisplayDeal,
  HomeDocNotes,
  HomeInbox,
  HomeMarkReceipt,
  HomeQuietFollowUp,
  HomeStepDirection,
  HomeTaskCategory,
  HomeWarmReply,
  MeetingPrepBrief,
  ProposalDecisionReceipt,
  ReplyDraftReceipt,
} from "../../../../shared/home.ts";
import type { HomeCardDropReceipt, HomeCardDropRequest } from "../../../../shared/home-triage.ts";
import { reportAppFailure } from "../failure-report.ts";
import { proposalReviewHref } from "../js/routes.ts";
import { repeatMark } from "../repeat-cadence.ts";
import type { SendOutcome } from "../send-outcome.ts";
import { stepChecklist } from "../step-checklist.ts";
import { cardDropTarget, removeCardDecisions } from "./card-triage.ts";
import type { OlderSuggestion } from "./doc-work-client.ts";
import type { EmailThread } from "./email-thread.ts";
import { cardKey, type MarkSelection, type MarkUndo, markArgs, markDropTarget, markTarget } from "./engine-marks.ts";
import {
  type DealFilingReason,
  draftReference,
  filingMembers,
  hasEngineReview,
  loadEngineReview,
  proposalIds,
  proposalReferences,
  type ReplyEvidence,
  readDealFilingReason,
  type StepOwnerRead,
  type Suggestion,
  saveEngineReview,
} from "./engine-review.ts";
import { isRecord } from "./record.ts";
import type { replySender, ScheduleState } from "./reply-schedule.ts";
import {
  type ReviewRequest as LegacyReviewRequest,
  parseReference,
  parseReview,
  type ReviewReference,
} from "./review.ts";
import { completeAction, type TaskReceipt as LegacyReceipt, parseActionReceipt } from "./task-done.ts";

export function object(value: unknown): value is Record<string, unknown> {
  return isRecord(value);
}

type WaitingIdentity = Readonly<
  {
    kind: "party" | "actor";
    id: string;
  } & ({ available: true; display_name: string } | { available: false; display_name: null })
>;
type Waiting = Readonly<{ identity: WaitingIdentity; reason: string; evidence: string[]; version: number }>;
const primaryActions = [
  "Mark done",
  "Open",
  "Review completion",
  "Review filing",
  "Review suggestions",
  "Open checklist item",
  "Review feedback",
] as const;
type PrimaryAction = (typeof primaryActions)[number];

type BaseItem = Readonly<{
  item_id: string;
  source_type: string;
  source_id: string;
  source_version: string;
  source_state: "working" | "needs_attention" | "done" | "failed";
  title: string;
  activity_at: string;
  hold_until: string | null;
  unseen: boolean;
  disposition: "inbox" | "snoozed" | "settled";
  snoozed_until: string | null;
  explicit_unsettle?: boolean;
  section: "inbox" | "working" | "held" | "done" | "snoozed" | "settled";
  base_version: string;
}>;
export type AutomaticResolution = Readonly<{ next_step_id: string; change_id: number }>;
export type HomeTileName = "reminders" | "inbox" | "waiting";
export type InboxItem = BaseItem &
  Partial<HomeDealStakes> &
  Pick<HomeDashboardCard, "surfaced_early" | "research_only" | "doc_note" | "urgent_mail_ids" | "vendor_party_id"> &
  Readonly<{
    docNoteAnchor?: { item_id: string; base_version: string };
    waiting_version?: number;
    partnerAsk?: PartnerAsk;
    exactProposal?: true;
    engine_marks?: true;
    card_id?: string;
    days_late?: number;
    waiting_reason?: string;
    returns_at?: string;
    dashboard_tile?: HomeTileName;
    taskCategory?: HomeTaskCategory;
    /** Who owes a typed step's action, read only from a recognized purpose and draft intent pair. */
    stepDirection?: HomeStepDirection;
    /** Read-only deal context; mutations keep using the card's own IDs. */
    display_deal?: HomeDisplayDeal;
    contact?: HomeContact | null;
    taskWhy?: string;
    covered_by_meeting?: CoveredByMeeting;
    presentation?: { why: string; primaryAction: PrimaryAction };
    filingEmail?: true;
    knowledgeReviewUrl?: string;
    checklistItemRef?: string;
    undo_completion?: true;
    automaticResolution?: AutomaticResolution;
    repeatMark?: string;
    checklist?: NonNullable<ReturnType<typeof stepChecklist>>;
    home_mark_drop?: true;
    home_proposal_drop?: true;
    waiting_on?: Waiting | null;
    completed_at: string | null;
    auto_settled?: boolean;
    context_label: string | null;
    due_on: string | null;
    open_url: string | null;
    kind_label:
      | "Task"
      | "Call follow-up"
      | "Call"
      | "Reply draft"
      | "Update"
      | "Fact review"
      | "Tour feedback"
      | "Client portal"
      | "Suggestion";
    merged_source_ids: string[];
    review_reference?: ReviewReference | null;
  }> &
  (
    | Readonly<{
        source_type: "next_action" | "capture_post_call_action";
        action_id: string;
        action_version: number;
        deal_id: string | null;
        /** Present only when the engine shows several identical open steps as this one card. */
        covers?: readonly [Cover, Cover, ...Cover[]];
      }>
    | Readonly<{
        source_type: "capture_session" | "email_proposal" | "notification" | "fact_review" | "tour_feedback";
        action_id: null;
        action_version: number | null;
        deal_id: string | null;
        covers?: never;
      }>
  );
/** One step a grouped card covers, with the identity its own write needs. */
export type Cover = Readonly<{
  item_id: string;
  base_version: string;
  action_id: string;
  action_version: number;
  record_name: string | null;
}>;
export type Snapshot = Readonly<
  Pick<HomeInbox<InboxItem>, "items"> & {
    ok: true;
    truncated: boolean;
    limit: 1000;
    working_collapsed: true;
  }
> &
  (
    | Readonly<{ schema_version: "home-inbox.v5"; engine_marks: true }>
    | Readonly<{ schema_version: "home-inbox.v2"; engine_marks?: never; auto_settle_enabled: false }>
    | Readonly<{
        schema_version: "home-inbox.v3" | "home-inbox.v4" | "home-inbox.v5";
        engine_marks?: never;
        auto_settle_enabled: true;
      }>
  );
type LegacyAction = "settle" | "unsettle";
export type Action = LegacyAction | MarkSelection["action"];
type CommandArgs = Readonly<{
  idempotency_key: string;
  items: ReadonlyArray<Pick<InboxItem, "item_id" | "base_version">>;
}>;
type DispositionCommand =
  | Readonly<{ engine_marks?: true; action: "snooze"; args: CommandArgs & Readonly<{ until: string }> }>
  | Readonly<{ engine_marks: true; action: Exclude<MarkSelection["action"], "snooze">; args: CommandArgs }>
  | Readonly<{ engine_marks?: never; action: LegacyAction; args: CommandArgs }>;

export type TaskReceipt = LegacyReceipt | { engine: true; action_id: string; version: number; status: "done" };

type TaskCommand = Readonly<{
  action: "complete" | "reopen";
  engine_marks?: true;
  args: CommandArgs & { action_id: string; base_version: number; completion_event_id?: string };
}>;
type DropTarget =
  | ({ kind: "card" } & Omit<HomeCardDropRequest, "idempotency_key" | "reason">)
  | { kind: "step"; id: string; version: number }
  | { kind: "draft"; id: string; version: number }
  | { kind: "suggestions"; ids: string[]; activity_id?: string }
  | { kind: "mark" };

export function dropTarget(item: InboxItem): DropTarget | null {
  if (
    !item.engine_marks ||
    item.section !== "inbox" ||
    !["needs_attention", "failed"].includes(item.source_state) ||
    item.source_type === "fact_review" ||
    item.kind_label === "Fact review" ||
    item.source_type === "tour_feedback" ||
    item.kind_label === "Tour feedback"
  )
    return null;
  const draft = draftReference(item);
  if (draft?.status === "pending" && /^\d+$/.test(draft.version) && Number.isSafeInteger(Number(draft.version)))
    return { kind: "draft", id: draft.id, version: Number(draft.version) };
  const ids = proposalIds(item);
  if (ids.length > 1 && filingMembers(item)?.size) return null;
  const suggestionId = item.item_id.startsWith("suggestion:") ? item.item_id.slice("suggestion:".length) : null;
  const dropIds = ids.length ? ids : suggestionId && uuid(suggestionId) ? [suggestionId] : [];
  if (dropIds[0] && item.home_proposal_drop) {
    const activity_id = filingMembers(item)?.get(dropIds[0])?.emailId;
    return { kind: "suggestions", ids: dropIds, ...(activity_id && { activity_id }) };
  }
  if (item.source_type === "next_action") return { kind: "step", id: item.action_id, version: item.action_version };
  if (dropIds.length) return null;
  return item.home_mark_drop && markDropTarget(item) ? { kind: "mark" } : null;
}
type DropCommand = { action: "drop"; args: CommandArgs; target: DropTarget; reason: string };
type CoverChange = { change: "complete" } | { change: "snooze"; until: string } | { change: "drop"; reason: string };
type CoverCommand = Readonly<{ action: "cover"; args: CommandArgs; covers: readonly Cover[] } & CoverChange>;
export type Command = DispositionCommand | TaskCommand | DropCommand | CoverCommand;

/** Mark done, Snooze and Drop on a grouped card write each covered step on its own. */
export function coverCommand(covers: readonly Cover[], change: CoverChange): CoverCommand {
  if (change.change === "snooze" && !(timestamp(change.until) && Date.parse(change.until) > Date.now()))
    throw Error("Choose a future snooze time.");
  if (change.change === "drop" && (!change.reason.trim() || change.reason.trim().length > 500))
    throw Error("Enter a reason to drop this card.");
  const trimmed = change.change === "drop" ? { ...change, reason: change.reason.trim() } : change;
  const items = covers.map(({ item_id, base_version }) => ({ item_id, base_version }));
  return { action: "cover", args: { idempotency_key: crypto.randomUUID(), items }, covers, ...trimmed };
}

export function homeDropTarget(item: InboxItem): DropTarget | null {
  if ("completion_review" in item && item.completion_review) return null;
  if (/^(reply_draft|suggestion):/.test(item.item_id)) {
    const references = proposalReferences(item);
    if (references.length === 1 && references[0]?.raw.kind === "email_lead") return dropTarget(item);
    const target = cardDropTarget(item);
    return target && { kind: "card", ...target };
  }
  return dropTarget(item);
}

const senderAddress = /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/;

/** What "Not mine, remember this" can name for a card the Engine drops: its email's sender and its deal. */
export function rememberChoices(item: InboxItem, openedSender: string | null = null): DocExclusionTarget[] {
  const source = "source_activity" in item && isRecord(item.source_activity) ? item.source_activity : null;
  const rowSender = source?.kind === "email" && typeof source.sender === "string" ? source.sender : null;
  const sender = (rowSender ?? openedSender ?? "").trim().toLowerCase();
  const choices: DocExclusionTarget[] = [];
  if (senderAddress.test(sender)) {
    const domain = sender.slice(sender.indexOf("@") + 1);
    choices.push({ scope: "sender_email", match_value: sender }, { scope: "sender_domain", match_value: domain });
  }
  if (item.display_deal)
    choices.push({ scope: "deal", match_value: item.display_deal.id, label: item.display_deal.name });
  return choices;
}

export function dropCommand(item: InboxItem, reason: string, target = dropTarget(item)): DropCommand {
  reason = reason.trim();
  if (!target || (!reason && target.kind !== "card") || reason.length > 500)
    throw Error("Enter a reason to drop this card.");
  return {
    action: "drop",
    args: { idempotency_key: crypto.randomUUID(), items: [{ item_id: item.item_id, base_version: item.base_version }] },
    target,
    reason,
  };
}
export function taskCommand(action: "complete" | "reopen", item: InboxItem, receipt?: TaskReceipt): TaskCommand {
  if (
    !item.action_id ||
    item.action_version === null ||
    (action === "complete" && item.source_state !== "needs_attention")
  )
    throw Error("This card cannot be marked done.");
  const savedCompletion = item.engine_marks && item.source_state === "done" && item.undo_completion;
  if (
    action === "reopen" &&
    !savedCompletion &&
    (!receipt ||
      receipt.action_id !== item.action_id ||
      receipt.status !== "done" ||
      (item.engine_marks
        ? !("engine" in receipt)
        : !("completion_event_id" in receipt) || !receipt.completion_event_id))
  )
    throw Error("Can't undo this completion. Its original receipt has no completion event.");
  return {
    action,
    ...(item.engine_marks && { engine_marks: true }),
    args: {
      idempotency_key: crypto.randomUUID(),
      items: [{ item_id: item.item_id, base_version: item.base_version }],
      action_id: item.action_id,
      base_version: action === "reopen" && receipt && !savedCompletion ? receipt.version : item.action_version,
      ...(action === "reopen" && receipt && "completion_event_id" in receipt
        ? { completion_event_id: receipt.completion_event_id }
        : {}),
    },
  };
}

export type DashboardSnapshot = Readonly<{
  grouped: true;
  engine_marks: true;
  deal_decisions?: DealDecisions | null;
  doc_notes?: HomeDocNotes;
  items: InboxItem[];
  quiet_follow_ups: readonly HomeQuietFollowUp[];
  inquiry_count?: number;
  warm_replies: readonly HomeWarmReply[];
  meeting_preps: readonly MeetingPrepBrief[];
  incomplete?: readonly string[];
}>;
export type InboxSnapshot = Snapshot | DashboardSnapshot;
type Readback = () => Promise<InboxSnapshot>;
export type ItemResult = { snapshot?: InboxSnapshot } & (
  | { item_id: string; ok: true; item: InboxItem | null; receipt?: TaskReceipt; undo?: MarkUndo }
  | { item_id: string; ok: false; error: string; current_version?: string; current_item?: InboxItem }
);
const refusalCode = (error: Record<string, unknown>) =>
  object(error.payload) && typeof error.payload.error === "string" ? error.payload.error : null;
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const timestamp = (value: unknown): value is string => text(value) && Number.isFinite(Date.parse(value));
function waitingIdentity(value: unknown): value is WaitingIdentity {
  return (
    object(value) &&
    (value.kind === "party" || value.kind === "actor") &&
    uuid(value.id) &&
    ((value.available === true && text(value.display_name)) ||
      (value.available === false && value.display_name === null))
  );
}
function parseWaiting(value: unknown, version: number): Waiting | null {
  if (value === null) return null;
  if (
    !object(value) ||
    !waitingIdentity(value.identity) ||
    !text(value.reason) ||
    !Array.isArray(value.evidence) ||
    !value.evidence.length ||
    value.evidence.length > 20 ||
    !value.evidence.every(text) ||
    value.version !== version
  )
    throw Error("Waiting identity unavailable. Refresh to try again.");
  return { identity: value.identity, reason: value.reason, evidence: value.evidence, version };
}
function parseBaseItem(value: unknown, engine = false): BaseItem {
  if (
    !object(value) ||
    !["item_id", "source_type", "source_id", "source_version", "title", "section", "base_version"].every((key) =>
      text(value[key]),
    ) ||
    !(
      typeof value.source_state === "string" &&
      ["working", "needs_attention", "done", "failed"].includes(value.source_state)
    ) ||
    !(typeof value.disposition === "string" && ["inbox", "snoozed", "settled"].includes(value.disposition)) ||
    !(
      typeof value.section === "string" &&
      ["inbox", "working", "held", "done", "snoozed", "settled"].includes(value.section)
    ) ||
    !timestamp(value.activity_at) ||
    !(value.hold_until === null || timestamp(value.hold_until)) ||
    !(value.snoozed_until === null || timestamp(value.snoozed_until)) ||
    typeof value.unseen !== "boolean" ||
    (!engine && typeof value.explicit_unsettle !== "boolean")
  )
    throw Error("Inbox returned an unreadable item. Refresh to try again.");
  // The checks above validate all base fields and their allowed string values.
  return value as BaseItem;
}
const uuid = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
/** A malformed deal context is dropped: it only labels the card. */
function homeDisplayDeal(value: unknown): HomeDisplayDeal | null {
  return object(value) && uuid(value.id) && text(value.name) ? { id: value.id, name: value.name } : null;
}
const day = (value: unknown) =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value;
const cover = (value: unknown): value is Cover =>
  object(value) &&
  text(value.item_id) &&
  text(value.base_version) &&
  uuid(value.action_id) &&
  Number.isSafeInteger(value.action_version) &&
  Number(value.action_version) >= 0 &&
  (value.record_name === undefined || value.record_name === null || typeof value.record_name === "string");
export type CoveredStep = Pick<Cover, "action_id" | "action_version" | "record_name">;
export type CoveredCard = InboxItem & { takeable: readonly CoveredStep[] };

function isCoveredStep(value: unknown): value is CoveredStep {
  return (
    object(value) &&
    uuid(value.action_id) &&
    (value.item_id === undefined || value.item_id === `next_action:${value.action_id}`) &&
    typeof value.action_version === "number" &&
    Number.isSafeInteger(value.action_version) &&
    value.action_version >= 0 &&
    (value.record_name === null || text(value.record_name))
  );
}

export function parseCoveredCard(value: unknown): CoveredCard | null {
  if (
    !object(value) ||
    value.source_type !== "next_action" ||
    value.kind_label !== "Task" ||
    value.source_state !== "needs_attention" ||
    (value.section !== "inbox" && value.section !== "held") ||
    (value.primary_action !== "Take this" &&
      !(value.section === "held" && value.primary_action === null && value.waiting_reason === "On hold")) ||
    value.checklist_item_ref ||
    !Array.isArray(value.covers)
  )
    return null;
  const takeable = [...new Map(value.covers.filter(isCoveredStep).map((step) => [step.action_id, step])).values()];
  if (!takeable.length) return null;
  const { covers: _covers, ...step } = value;
  return { ...parseEngineDashboardCard({ ...step, primary_action: "Open" }, {}), takeable };
}

// Until the engine groups steps, a card without covers is just its own step.
function parseCovers(value: unknown, itemId: string): readonly [Cover, Cover, ...Cover[]] | undefined {
  if (value === undefined) return undefined;
  if (
    !Array.isArray(value) ||
    value.length > 100 ||
    !value.every(cover) ||
    !value.some((entry) => entry.item_id === itemId) ||
    new Set(value.map((entry) => entry.item_id)).size !== value.length
  )
    throw Error("Inbox returned unreadable reminders. Refresh to try again.");
  const covers = value.map((entry) => ({ ...entry, record_name: entry.record_name || null }));
  const [first, second, ...rest] = covers;
  return first && second ? [first, second, ...rest] : undefined;
}
const v5 = { version: "v5", schema: "home-inbox.v5", settlement: true, completion: true, waiting: true } as const;
const inboxVersions = [
  v5,
  { version: "v4", schema: "home-inbox.v4", settlement: true, completion: true, waiting: false },
  { version: "v3", schema: "home-inbox.v3", settlement: true, completion: false, waiting: false },
  { version: "v2", schema: "home-inbox.v2", settlement: false, completion: false, waiting: false },
] as const;
type ItemVersion = (typeof inboxVersions)[number] | "engine";
function itemCapabilities(version: ItemVersion) {
  if (version === "engine") return v5;
  if (!inboxVersions.includes(version)) throw new TypeError("Unknown inbox item version.");
  return version;
}

export function validHomeStakeAmounts(value: Record<string, unknown>) {
  return [value.estimated_fee, value.target_size_min_sf, value.target_size_max_sf].every(
    (amount) => amount === undefined || amount === null || (typeof amount === "number" && Number.isFinite(amount)),
  );
}

export function parseItem(value: unknown, version: ItemVersion): InboxItem {
  const engineMarks = version === "engine";
  const { settlement, completion } = itemCapabilities(version);
  const legacy = parseBaseItem(value, engineMarks);
  if (
    !object(value) ||
    !(value.context_label === null || text(value.context_label)) ||
    !(value.due_on === null || day(value.due_on)) ||
    !(value.open_url === null || text(value.open_url)) ||
    !(
      typeof value.kind_label === "string" &&
      [
        "Task",
        "Call follow-up",
        "Call",
        "Reply draft",
        "Update",
        ...(settlement ? ["Fact review", "Tour feedback"] : []),
        ...(engineMarks ? ["Suggestion", "Client portal"] : []),
      ].includes(value.kind_label)
    ) ||
    !Array.isArray(value.merged_source_ids) ||
    !value.merged_source_ids.every(uuid) ||
    !(value.deal_id === null || uuid(value.deal_id)) ||
    !validHomeStakeAmounts(value) ||
    !(value.deal_phase === undefined || value.deal_phase === null || text(value.deal_phase)) ||
    (["capture_session", "email_proposal"].includes(legacy.source_type) && value.deal_id !== null)
  )
    throw Error("Inbox returned unreadable card context. Refresh to try again.");
  const task = legacy.source_type === "next_action" || legacy.source_type === "capture_post_call_action";
  if (
    task
      ? !uuid(value.action_id) ||
        typeof value.action_version !== "number" ||
        !Number.isInteger(value.action_version) ||
        (engineMarks ? value.action_version < 0 : value.action_version < 1 || value.action_version > 2147483647)
      : ![
          "capture_session",
          "email_proposal",
          "notification",
          ...(settlement ? ["fact_review", "tour_feedback"] : []),
        ].includes(legacy.source_type) ||
        value.action_id !== null ||
        !(
          value.action_version === null ||
          (engineMarks &&
            object(value.completion_review) &&
            typeof value.action_version === "number" &&
            Number.isInteger(value.action_version) &&
            value.action_version >= 0)
        )
  )
    throw Error("Inbox returned unreadable completion identity. Refresh to try again.");
  if (
    !engineMarks &&
    settlement &&
    (typeof value.auto_settled !== "boolean" ||
      (value.auto_settled &&
        (legacy.section !== "settled" ||
          legacy.disposition !== "settled" ||
          legacy.source_state !== "done" ||
          legacy.explicit_unsettle ||
          !["next_action", "capture_post_call_action", "email_proposal", "fact_review", "tour_feedback"].includes(
            legacy.source_type,
          ))))
  )
    throw Error("Inbox returned unreadable settlement context. Refresh to try again.");
  if (
    (completion &&
      !(
        value.completed_at === null ||
        (typeof value.completed_at === "string" &&
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value.completed_at) &&
          timestamp(value.completed_at) &&
          new Date(value.completed_at).toISOString().slice(0, 19) === value.completed_at.slice(0, 19))
      )) ||
    (completion && legacy.source_state !== "done" && value.completed_at !== null)
  )
    throw Error("Inbox returned unreadable completion time. Refresh to try again.");
  const reference = settlement ? parseReference(value.review_reference) : null;
  const {
    explicit_unsettle,
    auto_settled,
    undo_completion,
    why,
    primary_action,
    checklist_item_ref,
    covers: _covers,
    filingEmail: _filingEmail,
    knowledgeReviewUrl: _knowledgeReviewUrl,
    checklist: _checklist,
    covered_by_meeting: _coveredByMeeting,
    contact: _contact,
    taskCategory: _taskCategory,
    taskWhy: _taskWhy,
    stepDirection: _stepDirection,
    purpose: _purpose,
    draft_intent: _draftIntent,
    display_deal,
    ...fields
  } = value;
  const displayDeal = engineMarks && homeDisplayDeal(display_deal);
  const covers = task && engineMarks ? parseCovers(value.covers, legacy.item_id) : undefined;
  const actionLabel =
    Array.isArray(value.filing_choices) &&
    value.filing_choices.length > 0 &&
    (primary_action === "Choose deal" || primary_action === "Choose vendor")
      ? "Review filing"
      : primary_action;
  const primaryAction = engineMarks && primaryActions.find((action) => action === actionLabel);
  const presentation = primaryAction && text(why) ? { why, primaryAction } : undefined;
  const activity = value.source_activity;
  // An email waiting for its deal shows as an email to file.
  const filingEmail =
    engineMarks &&
    primary_action === "Choose deal" &&
    object(activity) &&
    activity.kind === "email" &&
    typeof activity.sender === "string" &&
    activity.sender.trim() !== "";
  // Version-specific checks above validate the item before normalized optional fields are added.
  return {
    ...fields,
    title: task && !presentation ? legacy.title.replace(/\*\*([^*]+)\*\*/g, "$1") : legacy.title,
    ...(presentation && { presentation }),
    ...(displayDeal && { display_deal: displayDeal }),
    ...(filingEmail && { filingEmail: true as const }),
    ...(covers && { covers }),
    ...(engineMarks &&
      value.kind_label !== "Client portal" &&
      text(checklist_item_ref) && { checklistItemRef: checklist_item_ref }),
    ...(engineMarks ? { engine_marks: true } : { explicit_unsettle, auto_settled: settlement ? auto_settled : false }),
    ...(engineMarks &&
      task &&
      legacy.section === "done" &&
      Number.isSafeInteger(value.action_version) &&
      undo_completion === true && { undo_completion }),
    ...(value.review_reference === undefined
      ? {}
      : {
          review_reference:
            reference && reference.item_id === legacy.item_id && reference.source_version === legacy.source_version
              ? reference
              : null,
        }),
    completed_at: completion ? value.completed_at : null,
  } as InboxItem;
}
export function parseInboxCard(item: unknown, version: ItemVersion, value: Record<string, unknown>): InboxItem {
  const parsed = parseItem(item, version);
  const engine = version === "engine";
  const mark = object(item) && repeatMark(item.repeat_cadence);
  const card: InboxItem = engine
    ? {
        ...parsed,
        ...(mark && parsed.source_type === "next_action" && { repeatMark: mark }),
        ...(object(item) && text(item.card_id) && { card_id: item.card_id }),
        ...(object(item) && text(item.waiting_reason) && { waiting_reason: item.waiting_reason }),
        ...(object(item) &&
          text(item.returns_at) &&
          Number.isFinite(Date.parse(item.returns_at)) && { returns_at: item.returns_at }),
        ...(object(item) &&
          typeof item.days_late === "number" &&
          Number.isSafeInteger(item.days_late) &&
          item.days_late >= 0 && { days_late: item.days_late }),
        ...(object(item) && item.kind === "tour_feedback" && { kind_label: "Tour feedback" as const }),
        ...(value.home_mark_drop === true && { home_mark_drop: true as const }),
        ...(value.home_proposal_drop === true && { home_proposal_drop: true as const }),
        ...(parsed.section === "settled" && {
          disposition: "inbox" as const,
          section:
            parsed.source_state === "done"
              ? ("done" as const)
              : parsed.hold_until
                ? ("held" as const)
                : ("inbox" as const),
        }),
      }
    : parsed;
  if (!itemCapabilities(version).waiting) {
    const { waiting_version, waiting_on, ...legacy } = card;
    return legacy;
  }
  if (
    !object(item) ||
    typeof item.waiting_version !== "number" ||
    !Number.isSafeInteger(item.waiting_version) ||
    item.waiting_version < 0
  )
    throw Error("Waiting version unavailable.");
  return {
    ...card,
    waiting_version: item.waiting_version,
    waiting_on: parseWaiting(item.waiting_on, item.waiting_version),
  };
}
function knowledgeReviewUrl(card: InboxItem, review: unknown) {
  if (
    !object(review) ||
    (review.kind !== "knowledge_revision" && review.kind !== "town_confirmation") ||
    !uuid(card.source_id) ||
    card.item_id !== `${review.kind}:${card.source_id}`
  )
    return null;
  if (
    review.kind === "knowledge_revision" &&
    (!uuid(review.item_id) ||
      typeof review.version !== "number" ||
      !Number.isSafeInteger(review.version) ||
      review.version < 1)
  )
    return null;
  const expected =
    review.kind === "knowledge_revision"
      ? `/knowledge?item=${review.item_id}&version=${review.version}`
      : `/knowledge?confirmation=${card.source_id}`;
  return expected === card.open_url ? expected : null;
}

type AskTarget = Readonly<{ kind: "deal" | "lead" | "vendor"; id: string }>;
type AskNote = Readonly<{ activity_id: string }>;
type AskStep = Readonly<{ next_step_id: string; change_id: number }>;
type AskSource = ({ kind: "note" } & AskNote) | ({ kind: "assignment" } & AskStep);
type AskResolution = ({ kind: "reply" } & AskNote) | ({ kind: "step" } & AskStep);
export type PartnerAsk = Readonly<{
  id: string;
  author_id: string;
  recipient_id: string;
  first_read_at: string | null;
}> &
  (
    | Readonly<{ target: AskTarget; source: AskSource; resolution: AskResolution | null }>
    | Readonly<{ target: AskTarget | null; proposalHref: string }>
  );

export function askRecordUrl(target: AskTarget) {
  switch (target.kind) {
    case "deal":
      return `/deals?deal=${target.id}`;
    case "lead":
      return `/leads?lead=${target.id}`;
    case "vendor":
      return `/relationships?node=party:${target.id}`;
  }
}

export function askStepUrl(target: AskTarget, id: string) {
  return `${askRecordUrl(target)}${target.kind === "deal" ? "&focus=next-step" : ""}&step=${id}`;
}

export function askResultUrl(target: AskTarget, activity: AskNote | AskStep) {
  return "activity_id" in activity
    ? `${askRecordUrl(target)}&activity=${activity.activity_id}`
    : askStepUrl(target, activity.next_step_id);
}

function askTarget(value: unknown): AskTarget | null {
  if (!object(value) || !uuid(value.id)) return null;
  const { kind, id } = value;
  return kind === "deal" || kind === "lead" || kind === "vendor" ? { kind, id } : null;
}

function sameAskTarget(value: unknown, target: AskTarget) {
  const parsed = askTarget(value);
  return parsed?.kind === target.kind && parsed.id === target.id;
}

function askStep(value: Record<string, unknown>): AskStep | null {
  return uuid(value.next_step_id) &&
    typeof value.change_id === "number" &&
    Number.isSafeInteger(value.change_id) &&
    value.change_id > 0
    ? { next_step_id: value.next_step_id, change_id: value.change_id }
    : null;
}

function askSource(value: unknown): AskSource | null {
  if (!object(value)) return null;
  if (value.kind === "note" && uuid(value.activity_id)) return { kind: "note", activity_id: value.activity_id };
  const step = askStep(value);
  return value.kind === "assignment" && step ? { kind: "assignment", ...step } : null;
}

function askResolution(value: unknown): AskResolution | null {
  if (!object(value)) return null;
  if (value.kind === "reply" && uuid(value.activity_id)) return { kind: "reply", activity_id: value.activity_id };
  const step = askStep(value);
  return value.kind === "step" && step ? { kind: "step", ...step } : null;
}

function askDestination(value: unknown, target: AskTarget, result: AskNote | AskStep) {
  return (
    object(value) &&
    sameAskTarget(value.target, target) &&
    ("activity_id" in result ? value.activity_id === result.activity_id : value.next_step_id === result.next_step_id) &&
    value.open_url === askResultUrl(target, result)
  );
}

function parsePartnerAsk(value: unknown, itemId: string): PartnerAsk {
  if (
    !object(value) ||
    !uuid(value.id) ||
    itemId !== `partner_ask:${value.id}` ||
    !uuid(value.author_id) ||
    !uuid(value.recipient_id) ||
    value.author_id === value.recipient_id
  )
    throw Error("This ask could not be read.");
  const { id, author_id, recipient_id, first_read_at } = value;
  const target = askTarget(value.target);
  if (!(first_read_at === null || (typeof first_read_at === "string" && timestamp(first_read_at))))
    throw Error("This ask could not be read.");
  if (object(value.source) && value.source.kind === "proposal") {
    const { proposal_id } = value.source;
    const destination = value.destination;
    if (
      !uuid(proposal_id) ||
      !(target || value.target === null) ||
      value.resolution !== null ||
      !object(destination) ||
      !(target ? sameAskTarget(destination.target, target) : destination.target === null) ||
      destination.proposal_id !== proposal_id ||
      destination.open_url !== `/api/engine/proposals/${proposal_id}`
    )
      throw Error("This ask could not be read.");
    return {
      id,
      author_id,
      recipient_id,
      first_read_at,
      target,
      proposalHref: proposalReviewHref(proposal_id),
    };
  }
  const source = askSource(value.source);
  const resolution = askResolution(value.resolution);
  if (
    !target ||
    !source ||
    (value.resolution !== null && (!resolution || source.kind !== "note" || first_read_at === null)) ||
    !askDestination(value.destination, target, resolution ?? source)
  )
    throw Error("This ask could not be read.");
  return { id, author_id, recipient_id, target, source, first_read_at, resolution };
}

export function parseAskReceipt(value: unknown, ask: PartnerAsk) {
  if (
    "proposalHref" in ask ||
    !object(value) ||
    value.notice_id !== ask.id ||
    typeof value.first_read_at !== "string" ||
    !timestamp(value.first_read_at)
  )
    return null;
  const resolution = askResolution(value.resolution);
  const first_read_at = value.first_read_at;
  if (!resolution || !askDestination(value.destination, ask.target, resolution)) return null;
  return { first_read_at, resolution };
}

export function parseAskReadReceipt(value: unknown, ask: PartnerAsk) {
  return object(value) &&
    value.notice_id === ask.id &&
    typeof value.first_read_at === "string" &&
    timestamp(value.first_read_at)
    ? value.first_read_at
    : null;
}

export function askConflictStep(value: unknown) {
  return object(value) && value.error === "open_step_exists" && uuid(value.next_step_id) ? value.next_step_id : null;
}

function coveringMeeting(value: unknown): CoveredByMeeting | undefined {
  if (!object(value)) return undefined;
  const { key, title, start, end } = value;
  if (
    (key === null || typeof key === "string") &&
    text(title) &&
    title.trim() &&
    text(start) &&
    start.trim() &&
    text(end) &&
    end.trim()
  )
    return { key, title, start, end };
}

export function parseEngineDashboardCard(item: unknown, capabilities: Record<string, unknown>): InboxItem {
  const parsed = parseInboxCard(item, "engine", capabilities);
  if (!object(item)) return parsed;
  const covered_by_meeting = coveringMeeting(item.covered_by_meeting);
  const card = covered_by_meeting ? { ...parsed, covered_by_meeting } : parsed;
  if (item.kind === "partner_ask") return { ...card, partnerAsk: parsePartnerAsk(item.partner_ask, card.item_id) };
  const url = knowledgeReviewUrl(card, item.knowledge_review);
  const checklist = card.action_id !== null ? stepChecklist(item) : null;
  if (checklist) return { ...card, checklist };
  return url && text(item.why)
    ? { ...card, knowledgeReviewUrl: url, presentation: { why: item.why, primaryAction: "Open" as const } }
    : card;
}

export function parseSnapshot(value: unknown): Snapshot {
  const contract = object(value) ? inboxVersions.find((entry) => entry.schema === value.schema_version) : undefined;
  const engine = object(value) && value.engine_marks === true;
  if (
    !contract ||
    !object(value) ||
    value.ok !== true ||
    !Array.isArray(value.items) ||
    value.items.length > 1000 ||
    typeof value.truncated !== "boolean" ||
    value.limit !== 1000 ||
    value.working_collapsed !== true ||
    (engine ? contract.schema !== v5.schema : value.auto_settle_enabled !== contract.settlement)
  )
    throw Error("Inbox unavailable. The server could not provide the complete inbox.");
  const items = value.items.map((item) => parseInboxCard(item, engine ? "engine" : contract, value));
  if (new Set(items.map((item) => item.item_id)).size !== items.length)
    throw Error("Inbox returned duplicate items. Refresh to try again.");
  const shared = {
    ok: true,
    truncated: value.truncated,
    limit: 1000,
    items,
    working_collapsed: true,
  } as const;
  if (engine) return { ...shared, schema_version: "home-inbox.v5", engine_marks: true };
  return contract.settlement
    ? { ...shared, schema_version: contract.schema, auto_settle_enabled: true }
    : { ...shared, schema_version: "home-inbox.v2", auto_settle_enabled: false };
}
export function shelves(items: readonly InboxItem[], currentId?: string) {
  const result: {
    inbox: InboxItem[];
    working: InboxItem[];
    held: InboxItem[];
    done: InboxItem[];
    snoozed: InboxItem[];
    settled: InboxItem[];
    current: InboxItem | undefined;
  } = { inbox: [], working: [], held: [], done: [], snoozed: [], settled: [], current: undefined };
  for (const item of [...items].sort(
    (a, b) => Date.parse(b.activity_at) - Date.parse(a.activity_at) || a.item_id.localeCompare(b.item_id),
  )) {
    if (item.item_id === currentId) result.current = item;
    result[item.section].push(item);
  }
  return result;
}
export function command(action: Action, items: readonly InboxItem[], until?: string): Command {
  if (!items.length || items.length > 100 || new Set(items.map((item) => item.item_id)).size !== items.length)
    throw Error("Select between 1 and 100 distinct cards.");
  const engine = items.some((item) => item.engine_marks);
  const args = {
    idempotency_key: crypto.randomUUID(),
    items: items.map(({ item_id, base_version }) => ({ item_id, base_version })),
  };
  if (action === "snooze") {
    if (!until || !timestamp(until) || Date.parse(until) <= Date.now()) throw Error("Choose a future snooze time.");
    return { ...(engine && { engine_marks: true }), action, args: { ...args, until } };
  }
  if (action === "settle" || action === "unsettle") {
    if (!engine) return { action, args };
  } else if (engine) return { engine_marks: true, action, args };
  throw Error("This action is unavailable. Refresh the inbox.");
}
export function parseResults(
  value: unknown,
  request: Command,
): Array<{ item_id: string; ok: true; item: BaseItem } | Extract<ItemResult, { ok: false }>> {
  if (
    !object(value) ||
    value.ok !== true ||
    value.schema_version !== "home-inbox-command.v1" ||
    !Array.isArray(value.results)
  )
    throw Error("Result uncertain. Retry the same request.");
  const rows = value.results;
  if (rows.some((row) => !object(row) || !request.args.items.some((item) => item.item_id === row.item_id)))
    throw Error("Result uncertain. Unexpected items in command response.");
  return request.args.items.map(({ item_id }) => {
    const matches = rows.filter((row: unknown) => object(row) && row.item_id === item_id);
    const row: unknown = matches.length === 1 ? matches[0] : null;
    if (object(row) && row.ok === true) {
      try {
        const item = parseBaseItem(row.item);
        if (item.item_id === item_id) return { item_id, ok: true, item };
      } catch (error) {
        reportAppFailure("Could not read a Home command receipt.", error);
      }
    }
    return {
      item_id,
      ok: false,
      error: object(row) && text(row.error) ? row.error : "Result uncertain. Retry the same request.",
      ...(object(row) && text(row.current_version) ? { current_version: row.current_version } : {}),
    };
  });
}
type IncomingEmail = Readonly<{
  sender: string | null;
  subject: string | null;
  excerpt: string;
  occurredAt: string | null;
}>;
type Review = ReturnType<typeof parseReview>;
export type ReviewRequest =
  | LegacyReviewRequest
  | {
      verb: "decide-engine-home-proposal" | "retry-engine-home-draft";
      args: Record<string, unknown> & { idempotency_key: string };
    };
export type CardReview =
  | Exclude<Review, { kind: "reply_draft" }>
  | { kind: "suggestions"; operations: []; proposals: Suggestion[]; thread?: EmailThread }
  | (Extract<Review, { kind: "reply_draft" }> & {
      draftId?: string;
      draftVersion?: number;
      email?: IncomingEmail | null;
      thread?: EmailThread;
      proposals?: Suggestion[];
      addresses?: { to: string | null; cc: string | null };
      replyTo?: string | null;
      senderAddress?: string | null;
      correctRecipients?: boolean;
      attachments?: { id: string; name: string }[];
      statusMessage?: string | null;
      sendOutcome?: SendOutcome | null;
      reviewEvidence?: ReplyEvidence | null;
      schedule?: ScheduleState;
      managedSender?: ReturnType<typeof replySender>;
    });

function incomingEmail(value: unknown): IncomingEmail | null {
  const source = object(value) && object(value.detail) ? value.detail.source : null;
  if (!object(source) || !text(source.evidence_quote)) return null;
  return {
    sender: text(source.sender) ? source.sender : null,
    subject: text(source.subject) ? source.subject : null,
    excerpt: source.evidence_quote,
    occurredAt: timestamp(source.occurred_at) && text(source.occurred_at) ? source.occurred_at : null,
  };
}

export type ReviewItem = Pick<
  InboxItem,
  "item_id" | "title" | "engine_marks" | "home_proposal_drop" | "review_reference"
> &
  Partial<Pick<InboxItem, "source_version">>;

export type ReviewClient<Item extends ReviewItem> = {
  current(item: Item): Promise<Item>;
  load(item: Item, signal?: AbortSignal): Promise<CardReview>;
  checkFilingReason(id: string, dealId: string, signal: AbortSignal): Promise<DealFilingReason>;
  run(
    item: Item,
    request: ReviewRequest,
    readback?: (outcome: number | "already_decided" | undefined) => Promise<Item | null>,
  ): Promise<{
    item: Item | null;
    receipt?: TaskReceipt;
    saved_version?: number;
    snapshot?: Snapshot;
    alreadyResolved?: true;
  }>;
};

export type LinkedReview =
  | { state: "active"; item: InboxItem }
  | { state: "deal"; href: string }
  | { state: "done" | "dropped" | "replaced"; reason: string | null };

export function currentInboxItems(items: readonly InboxItem[], older: ReadonlySet<string>) {
  if (!older.size) return items;
  return items.flatMap((item) =>
    item.section === "inbox" && proposalIds(item).some((id) => older.has(id))
      ? (removeCardDecisions(item, null, older) ?? [])
      : item,
  );
}

export type InboxClient = {
  dismissSuggestion(suggestion: OlderSuggestion): Promise<void>;
  review?: ReviewClient<InboxItem>;
  linkedReview: {
    read(itemId: string, signal?: AbortSignal, exact?: boolean): Promise<LinkedReview>;
    client: ReviewClient<InboxItem>;
  };
  read(signal?: AbortSignal): Promise<Snapshot>;
  run(request: Command, readback?: Readback): Promise<ItemResult[]>;
};
function exactSavedDraft(item: InboxItem, request: ReviewRequest, outcome: unknown) {
  return request.verb === "edit-email-draft" && typeof outcome === "number"
    ? { ...item, source_version: String(outcome) }
    : null;
}

type EngineFetch = (path: string, init: RequestInit) => Promise<Response>;

async function saveCardDrop(fetchEngine: EngineFetch, body: HomeCardDropRequest): Promise<HomeCardDropReceipt> {
  const response = await fetchEngine("/api/engine/home/cards/drop", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const value: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const payload = object(value) ? value : { error: response.status === 409 ? "version_conflict" : "unavailable" };
    throw Object.assign(Error("Drop could not be confirmed."), { payload });
  }
  const dropped = object(value) && object(value.dropped) ? value.dropped : null;
  const ids = dropped?.proposal_ids;
  if (
    !object(value) ||
    value.ok !== true ||
    value.card_id !== body.card_id ||
    value.item_id !== body.item_id ||
    !dropped ||
    dropped.draft_id !== (body.draft?.id ?? null) ||
    !Array.isArray(ids) ||
    !ids.every(uuid) ||
    !body.proposals.every(({ id }) => ids.includes(id))
  )
    throw Error("Drop receipt unavailable.");
  return {
    ok: true,
    card_id: body.card_id,
    item_id: body.item_id,
    dropped: { draft_id: body.draft?.id ?? null, proposal_ids: ids },
  };
}

export function createInboxClient(
  rpc: (name: string, args: unknown, signal?: AbortSignal) => Promise<unknown>,
  clearFilingReasons?: (proposalId: string) => void,
  stepOwners?: StepOwnerRead,
  fetchEngine?: EngineFetch,
): InboxClient {
  const loadProposalReview = (item: ReviewItem, signal?: AbortSignal) =>
    loadEngineReview(rpc, item, signal, stepOwners);
  async function saveMark(args: ReturnType<typeof markArgs>): Promise<MarkUndo> {
    const value = await rpc("save-engine-home-mark", args);
    if (object(value) && typeof value.error === "string") throw Object.assign(Error(value.error), { payload: value });
    const previous = object(value) ? value.previous : null;
    const unreadable = () => Error("Home change could not be confirmed. Retry the same request.");
    if (
      !object(value) ||
      value.ok !== true ||
      value.item_id !== args.item_id ||
      !text(value.base_version) ||
      !object(previous)
    )
      throw unreadable();
    const target = {
      ...(args.action === "done" && { completion: true as const }),
      item_id: args.item_id,
      base_version: value.base_version,
    };
    const { disposition, snoozed_until } = previous;
    if (disposition === "snoozed" && timestamp(snoozed_until)) return { ...target, disposition, snoozed_until };
    if ((disposition === null || disposition === "settled") && snoozed_until === null)
      return { ...target, disposition, snoozed_until };
    throw unreadable();
  }
  async function saveDrop({ args, target, reason }: DropCommand, readback: Readback) {
    const item = args.items[0];
    if (!item) throw Error("Card unavailable.");
    const { idempotency_key } = args;
    async function confirm(name: string, fields: object, idField: string, id: string, status?: string) {
      const value = await rpc(name, { idempotency_key, reason, ...fields });
      if (object(value) && typeof value.error === "string") throw Object.assign(Error(value.error), { payload: value });
      if (!object(value) || value[idField] !== id || (status ? value.status !== status : value.ok !== true))
        throw Error("Drop could not be confirmed. Retry the same request.");
    }
    switch (target.kind) {
      case "card": {
        const { kind: _, ...scope } = target;
        if (!fetchEngine) throw Error("Card drop unavailable.");
        await saveCardDrop(fetchEngine, { ...scope, idempotency_key, ...(reason && { reason }) });
        return [{ item_id: item.item_id, ok: true as const, item: null }];
      }
      case "step":
        await confirm(
          "end-engine-home-step",
          { id: target.id, base_version: target.version, resolution: "cancelled" },
          "next_step_id",
          target.id,
          "cancelled",
        );
        break;
      case "draft":
        await confirm(
          "dismiss-engine-home-draft",
          { id: target.id, version: target.version },
          "draft_id" satisfies keyof ReplyDraftReceipt,
          target.id,
          "dismissed",
        );
        break;
      case "mark":
        await confirm(
          "save-engine-home-mark",
          { item_id: item.item_id, base_version: item.base_version, action: "drop" },
          "item_id" satisfies keyof HomeMarkReceipt,
          item.item_id,
        );
        break;
      case "suggestions": {
        const receipts = await Promise.allSettled(
          target.ids.map((id, index) =>
            confirm(
              "decide-engine-home-proposal",
              {
                id,
                decision: "dismiss",
                ...(target.activity_id && { activity_id: target.activity_id }),
                idempotency_key: cardKey(idempotency_key, index),
              },
              "proposal_id" satisfies keyof ProposalDecisionReceipt,
              id,
              "dismissed",
            ),
          ),
        );
        const failure = receipts.find((result) => result.status === "rejected");
        if (failure) throw failure.reason;
      }
    }
    const snapshot = await readback();
    return [
      {
        item_id: item.item_id,
        ok: true as const,
        item: snapshot.items.find((row) => row.item_id === item.item_id) ?? null,
        snapshot,
      },
    ];
  }
  async function endStep({ action_id, action_version }: Cover, resolution: string, fields: object) {
    const value = await rpc("end-engine-home-step", {
      id: action_id,
      base_version: action_version,
      resolution,
      ...fields,
    });
    if (object(value) && typeof value.error === "string") throw Object.assign(Error(value.error), { payload: value });
    if (!object(value) || value.next_step_id !== action_id || value.status !== resolution)
      throw Error("Change could not be confirmed. Retry the same request.");
  }
  // Each covered step saves under its own retry key, so one refusal never hides the others' saves.
  async function saveCovers(request: CoverCommand): Promise<ItemResult[]> {
    const saves = await Promise.allSettled(
      request.covers.map((entry, index) => {
        if (request.change === "snooze")
          return saveMark(
            markArgs(entry, { action: "snooze", until: request.until }, request.args.idempotency_key, index),
          );
        const idempotency_key = cardKey(request.args.idempotency_key, index);
        return request.change === "complete"
          ? endStep(entry, "done", { idempotency_key })
          : endStep(entry, "cancelled", { idempotency_key, reason: request.reason });
      }),
    );
    const snapshot = await read().catch((error: unknown) => {
      reportAppFailure("Could not refresh Home after saving steps.", error);
      return undefined;
    });
    return saves.map((save, index): ItemResult => {
      const item_id = request.covers[index]?.item_id ?? "";
      const code = save.status === "rejected" && object(save.reason) ? refusalCode(save.reason) : null;
      // A step someone already ended is off Home either way.
      const ended = code === "step_ended" && request.change !== "snooze";
      return save.status === "fulfilled" || ended
        ? { item_id, ok: true, item: null, ...(snapshot && { snapshot }) }
        : { item_id, ok: false, error: code ?? "uncertain", ...(snapshot && { snapshot }) };
    });
  }
  async function read(signal?: AbortSignal): Promise<Snapshot> {
    // eslint-disable-next-line no-restricted-syntax -- At most four version reads; only unknown_tool advances to the next version.
    for (const { version } of inboxVersions) {
      let value: unknown;
      try {
        value = await rpc(`read-home-inbox-${version}`, {}, signal);
      } catch (error) {
        if (!object(error) || !object(error.payload) || error.payload.error !== "unknown_tool") throw error;
        value = { error: "unknown_tool" };
      }
      if (object(value) && value.error === "unknown_tool") continue;
      if (!object(value) || value.schema_version !== `home-inbox.${version}`)
        throw Error("Inbox unavailable. The server inbox could not be verified.");
      return parseSnapshot(value);
    }
    throw Error("Inbox unavailable. No supported inbox could be verified.");
  }
  async function readLinkedReview(itemId: string, signal?: AbortSignal, exact = false): Promise<LinkedReview> {
    const [kind, id, extra] = itemId.toLowerCase().split(":");
    const unavailable = () =>
      Object.assign(Error("This review is unavailable."), { payload: { error: "home_review_not_found" } });
    if ((kind !== "reply_draft" && kind !== "suggestion") || !uuid(id) || extra !== undefined) throw unavailable();
    const key = `${kind}:${id}`;
    let value: unknown;
    try {
      value = await rpc("read-engine-home-card", { item_id: key }, signal);
    } catch (error) {
      if (
        !exact ||
        kind !== "suggestion" ||
        !object(error) ||
        !object(error.payload) ||
        error.payload.error !== "not_found"
      )
        throw error;
      const proposal = await rpc("read-engine-home-proposal", { id }, signal);
      if (
        object(proposal) &&
        proposal.proposal_id === id &&
        proposal.kind === "workflow_step" &&
        uuid(proposal.deal_id)
      )
        return { state: "deal", href: proposalReviewHref(id, proposal.deal_id) };
      throw error;
    }
    if (!object(value)) throw unavailable();
    if (value.state === "done" || value.state === "dropped" || value.state === "replaced") {
      if (value.item_id !== key) throw unavailable();
      return { state: value.state, reason: text(value.reason) ? value.reason : null };
    }
    const item = parseEngineDashboardCard(value, { home_proposal_drop: true });
    if (
      kind === "reply_draft"
        ? draftReference(item)?.id !== id
        : value.requested_item_id !== key && !proposalIds(item).includes(id)
    )
      throw unavailable();
    if (kind === "suggestion") {
      if (filingMembers(item)?.has(id) && !exact) return { state: "active", item };
      const refs = Array.isArray(value.suggestions) ? value.suggestions : [];
      const ref: unknown = refs.find((entry: unknown) => object(entry) && entry.id === id);
      const filing = object(ref) && (ref.kind === "file_to_deal" || ref.kind === "possible_new_deal");
      if (exact || filing || value.requested_item_id === key) {
        return {
          state: "active",
          item: {
            ...parseEngineDashboardCard(
              {
                ...value,
                item_id: key,
                source_id: id,
                reply_draft_id: null,
                fallback_reply_draft: null,
                send_outcome: null,
                review_required: false,
                suggestions: [ref ?? { id }],
                filing_members: Array.isArray(value.filing_members)
                  ? value.filing_members.filter((row) => object(row) && row.proposal_id === id)
                  : undefined,
              },
              { home_proposal_drop: true },
            ),
            ...(exact && { exactProposal: true as const }),
          },
        };
      }
    }
    return { state: "active", item };
  }
  async function runEngineReview(
    item: InboxItem,
    request: ReviewRequest,
    readback: Parameters<ReviewClient<InboxItem>["run"]>[2],
  ) {
    const outcome = await saveEngineReview(rpc, item, request, clearFilingReasons);
    const snapshot = readback ? undefined : await read();
    const current = readback
      ? await readback(outcome)
      : (snapshot?.items.find((row) => row.item_id === item.item_id) ?? null);
    return {
      item: current ?? (readback ? exactSavedDraft(item, request, outcome) : null),
      ...(snapshot && { snapshot }),
      ...(typeof outcome === "number" && { saved_version: outcome }),
      ...(outcome === "already_decided" && { alreadyResolved: true as const }),
    };
  }
  const checkFilingReason: ReviewClient<InboxItem>["checkFilingReason"] = (id, dealId, signal) =>
    readDealFilingReason(rpc, id, dealId, signal);
  return {
    read,
    async dismissSuggestion({ id, activity_id, version }) {
      const result = await rpc("decide-engine-home-proposal", {
        expected_version: version,
        id,
        decision: "dismiss",
        idempotency_key: crypto.randomUUID(),
        ...(activity_id && { activity_id }),
      });
      if (!object(result) || result.proposal_id !== id || result.status !== "dismissed")
        throw Error("Dismissal unconfirmed.");
    },
    linkedReview: {
      read: readLinkedReview,
      client: {
        checkFilingReason,
        async current(item) {
          const current = await readLinkedReview(item.item_id, undefined, item.exactProposal);
          if (current.state !== "active")
            throw Object.assign(Error("This review is finished."), { payload: { error: "home_review_not_found" } });
          return current.item;
        },
        load: loadProposalReview,
        async run(item, request) {
          if (navigator.onLine === false) throw Error("Offline. Nothing was sent.");
          const outcome = await saveEngineReview(rpc, item, request, clearFilingReasons);
          if (request.verb === "decide-engine-home-proposal") {
            const resolution = outcome === "already_decided" ? { alreadyResolved: true as const } : {};
            const draft = draftReference(item);
            const next = proposalIds(item).find((id) => id !== request.args.id);
            if (!draft && !next) return { item: null, ...resolution };
            const current = await readLinkedReview(draft ? `reply_draft:${draft.id}` : `suggestion:${next}`);
            return { item: current.state === "active" ? current.item : null, ...resolution };
          }
          return (request.verb === "edit-email-draft" ||
            (request.verb === "submit-email-draft" && typeof request.args.scheduled_for === "string")) &&
            typeof outcome === "number"
            ? { item: { ...item, source_version: String(outcome) }, saved_version: outcome }
            : { item: null };
        },
      },
    },
    review: {
      checkFilingReason,
      async current(item) {
        const current = (await read()).items.find((row) => row.item_id === item.item_id);
        if (!current)
          throw Object.assign(Error("Card no longer available."), { payload: { error: "home_review_not_found" } });
        return current;
      },
      async load(item, signal) {
        if (hasEngineReview(item)) return loadProposalReview(item, signal);
        if (!item.review_reference) throw Error("This card has no inline review.");
        const value = await rpc(
          "read-home-review",
          { item_id: item.item_id, source_version: item.source_version },
          signal,
        );
        if (object(value) && typeof value.error === "string")
          throw Object.assign(Error(value.error), { payload: value });
        const detail = parseReview(value, item.review_reference);
        if (
          detail.operations.some((op) =>
            op.verb === "complete-one-action"
              ? op.args.action_id !== item.action_id
              : op.args.proposal_id !== item.source_id,
          )
        )
          throw Error("Review source does not match this card.");
        return detail.kind === "reply_draft" ? { ...detail, email: incomingEmail(value) } : detail;
      },
      async run(item, request, readback) {
        if (navigator.onLine === false) throw Error("Offline. Nothing was sent.");
        if (hasEngineReview(item)) return runEngineReview(item, request, readback);
        const value = await rpc(request.verb, request.args);
        if (object(value) && typeof value.error === "string")
          throw Object.assign(Error(value.error), { payload: value });
        if (!object(value) || value.ok !== true) throw Error("Receipt unavailable.");
        let receipt: TaskReceipt | undefined;
        if (request.verb === "complete-one-action") {
          if (typeof request.args.action_id !== "string" || typeof request.args.base_version !== "number")
            throw Error("Task identity unavailable.");
          receipt = parseActionReceipt(
            value,
            {
              action_id: request.args.action_id,
              base_version: request.args.base_version,
              idempotency_key: request.args.idempotency_key,
            },
            "done",
          );
        } else if (
          value.proposal_id !== item.source_id ||
          !Number.isSafeInteger(value.version) ||
          typeof value.version !== "number" ||
          typeof request.args.base_version !== "number" ||
          value.version <= request.args.base_version
        )
          throw Error("Draft receipt unavailable.");
        const current = (await read()).items.find((row) => row.item_id === item.item_id);
        if (!current) throw Error("Receipt received, but exact card readback is unavailable.");
        return {
          item: current,
          ...(request.verb === "edit-email-draft" && typeof value.version === "number"
            ? { saved_version: value.version }
            : {}),
          ...(receipt &&
          current.action_id === receipt.action_id &&
          current.action_version === receipt.version &&
          current.source_state === "done"
            ? { receipt }
            : {}),
        };
      },
    },
    async run(request, readback = read) {
      if (navigator.onLine === false) throw Error("Offline. No change was sent. Reconnect and retry manually.");
      if (request.action === "cover") return saveCovers(request);
      if (request.action === "drop") return saveDrop(request, readback);
      if (request.action === "complete" || request.action === "reopen") {
        const { items, ...args } = request.args;
        if (request.engine_marks) {
          const { action_id: id, base_version, idempotency_key } = args;
          const done = request.action === "complete";
          const value = await rpc(done ? "end-engine-home-step" : "reopen-engine-home-step", {
            id,
            base_version,
            idempotency_key,
            ...(done && { resolution: "done" }),
          });
          if (object(value) && typeof value.error === "string")
            throw Object.assign(Error(value.error), { payload: value });
          if (
            !object(value) ||
            value.next_step_id !== id ||
            value.status !== (done ? "done" : "open") ||
            (done &&
              (typeof value.change_id !== "number" ||
                !Number.isSafeInteger(value.change_id) ||
                value.change_id <= base_version))
          )
            throw Error("Task change could not be confirmed. Retry the same request.");
          const snapshot = await read();
          const item_id = items[0]?.item_id ?? "";
          const item = snapshot.items.find((row) => row.item_id === item_id);
          if (
            !item ||
            (done
              ? item.source_state !== "done" || item.action_version !== value.change_id
              : item.source_state !== "needs_attention")
          )
            return [{ item_id, ok: false, error: "intervening_change", ...(item && { current_item: item }), snapshot }];
          const receipt =
            done && typeof value.change_id === "number"
              ? { engine: true as const, action_id: id, version: value.change_id, status: "done" as const }
              : undefined;
          return [{ item_id, ok: true, item, ...(receipt && { receipt }), snapshot }];
        }
        const receipt =
          request.action === "complete"
            ? await completeAction({ completeOneAction: (args) => rpc("complete-one-action", args) }, args)
            : parseActionReceipt(await rpc("reopen-one-action", args), args, "open");
        const snapshot = await read();
        const expectedItem = items[0]?.item_id;
        const item = snapshot.items.find(
          (item) => item.item_id === expectedItem && item.action_id === receipt.action_id,
        );
        if (!item) throw Error("Task receipt confirmed, but readback is unavailable. Retry the same request.");
        const item_id = item.item_id;
        if (
          item.action_version !== receipt.version ||
          item.source_state !== (receipt.status === "done" ? "done" : "needs_attention")
        )
          return [{ item_id, ok: false, error: "intervening_change", current_item: item }];
        return [{ item_id, ok: true, item, receipt }];
      }
      if ("engine_marks" in request && request.engine_marks) {
        const { args } = request;
        const change: MarkSelection =
          request.action === "snooze"
            ? { action: request.action, until: request.args.until }
            : { action: request.action };
        const marks = await Promise.all(
          args.items.map(async (target, index) =>
            markTarget(target.item_id) ? saveMark(markArgs(target, change, args.idempotency_key, index)) : null,
          ),
        );
        const snapshot = await readback();
        return request.args.items.map(({ item_id }, index) => {
          const undo = marks[index];
          if (!undo) return { item_id, ok: false, error: "home_item_not_found", snapshot };
          const item = snapshot.items.find((item) => item.item_id === item_id);
          if (!item)
            return request.action === "done"
              ? { item_id, ok: true, item: null, undo, snapshot }
              : { item_id, ok: false, error: "home_item_not_found", snapshot };
          return item.base_version === undo.base_version
            ? { item_id, ok: true, item, undo, snapshot }
            : { item_id, ok: false, error: "intervening_change", current_item: item, snapshot };
        });
      }
      const results = parseResults(await rpc(`${request.action}-home-inbox`, request.args), request);
      if (!results.some((result) => result.ok)) return results.flatMap((result) => (result.ok ? [] : [result]));
      const snapshot = await read();
      return results.map((result) => {
        if (!result.ok) return result;
        const item = snapshot.items.find((item) => item.item_id === result.item_id);
        if (!item)
          return {
            item_id: result.item_id,
            ok: false,
            error: "Confirmed change, but card readback is unavailable. Refresh to check its state.",
          };
        if (item.base_version !== result.item.base_version)
          return { item_id: result.item_id, ok: false, error: "intervening_change", current_item: item };
        return { item_id: result.item_id, ok: true, item: { ...item, base_version: result.item.base_version } };
      });
    },
  };
}
