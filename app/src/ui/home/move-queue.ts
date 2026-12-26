import type { DealDecisions, NudgeDecision } from "../../../../shared/doc-deal-decisions.ts";
import type {
  HomeContact,
  HomeDocNotice,
  HomeQuietFollowUp,
  HomeTaskCategory,
  HomeWarmReply,
  MeetingPrepBrief,
} from "../../../../shared/home.ts";
import { homeOutreachContact } from "../../../../shared/home.ts";
import type { HomeDocNoteTarget } from "../../../../shared/home-doc-note.ts";
import { centralToday, centralWallTime } from "../central-time.ts";
import { formatClock } from "../primitives/formatters.ts";
import type { Status } from "../primitives/tag.ts";
import { isEmailItem, leadSuggestionKind, queueTagForItem } from "./bento.ts";
import { type CardObjective, cardNoteTarget, cardObjectives, removeCardDecisions } from "./card-triage.ts";
import type { CriticalDate } from "./deal-tiles.ts";
import type { RankedRow, ReadyDocWork } from "./doc-work-client.ts";
import { draftReference, filingMembers } from "./engine-review.ts";
import { homeDocHeadings, homeDocTargetKey } from "./home-doc-note.ts";
import type { HomeTileName, InboxItem } from "./inbox.tsx";
import type { MeetingRead } from "./meetings.tsx";
import { isRecord } from "./record.ts";
import { cardKey, lateDays, tileOf } from "./sections.tsx";
import type { FocusIntro, FocusMeeting } from "./vendor-focus.tsx";

export type MoveFilter = "all" | "email" | "tasks";

type MoveSource =
  | { kind: "vendor"; suggestion: FocusMeeting | FocusIntro }
  | { kind: "vendor_notice"; notice: HomeDocNotice }
  | { kind: "item"; item: InboxItem; filingObjective?: string }
  | { kind: "date"; date: CriticalDate }
  | { kind: "meeting"; meeting: MeetingRead["reviews"][number] }
  | { kind: "prep"; prep: MeetingPrepBrief }
  | { kind: "quiet"; quiet: HomeQuietFollowUp }
  | { kind: "ranked"; rank: RankedRow }
  | { kind: "weekly_review" };

type QueueRow = {
  id: string;
  title: string;
  record: string | null;
  category: string;
  contact?: HomeContact | null;
  status: Status | undefined;
  filter: Exclude<MoveFilter, "all">;
  group: (typeof moveGroups)[number];
  due: string | null;
};
export type HomeMove = MoveSource & QueueRow;
export type WarmReplyMove = QueueRow & {
  kind: "warm_reply";
  partyId?: string;
  header: string;
  facts: { label: string; value: string }[];
  openHref: string;
};
type DecisionMove = QueueRow & { kind: "decision"; work: DecisionWork };
export type QueueMove = HomeMove | WarmReplyMove | DecisionMove;

export function moveNoteTarget(move: QueueMove, objective?: CardObjective): HomeDocNoteTarget | undefined {
  if (move.kind === "vendor") return move.suggestion.target;
  if (move.kind === "item") return cardNoteTarget(move.item, objective);
  if (move.kind === "decision") {
    const { key, digest } = move.work.decision;
    return { kind: "decision", key, digest };
  }
  if (move.kind === "date") {
    const { id, dealId, day } = move.date;
    return { kind: "date", id, deal_id: dealId, due_on: day };
  }
  if (move.kind === "quiet") {
    const { subject_type, subject_id, party_id, due_on, last_contact_on } = move.quiet;
    return { kind: "quiet", subject_type, subject_id, party_id, due_on, last_contact_on };
  }
}

const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short" });
const monthDay = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
const replyTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  dateStyle: "medium",
  timeStyle: "short",
});
export const moveGroups = ["Overdue", "Today", "This week"] as const;

function dueText(due: string | null, today: string, late: number) {
  if (late) return `${late} day${late === 1 ? "" : "s"} late`;
  if (due === today) return "Today";
  if (!due) return null;
  const ahead = lateDays(today, due);
  if (ahead >= 3 && ahead <= 6) return `In ${ahead} days`;
  return (ahead <= 2 ? weekday : monthDay).format(new Date(due));
}

/** Every move filed under Today says so, dated or not. */
const groupDue = (group: HomeMove["group"], due: string | null) => due ?? (group === "Today" ? "Today" : null);

function itemGroup(late: number, due: string | null, today: string): HomeMove["group"] {
  if (late > 0) return "Overdue";
  return due && due > today ? "This week" : "Today";
}

function contactLine(contact: HomeContact, practice?: string | null) {
  const { name, vertical, location } = contact;
  const company = contact.company ?? practice;
  const work = [company, vertical].filter((part) => part && part.toLowerCase() !== name.toLowerCase());
  return [name, [...new Set(work)].join(" / "), location].filter(Boolean).join(" · ");
}

// The record or line of work leads; the waiting action, when there is one, follows it.
const domains: Record<HomeTaskCategory, string> = {
  Deals: "Deal",
  Leads: "Lead",
  Clients: "Client",
  "Vendor Hunt": "Vendor Outreach",
  "Vendor Nurture": "Vendor Nurture",
  Buildings: "Building",
  Marketing: "Marketing",
  Knowledge: "Knowledge",
  Task: "Contact",
};
const leadKinds: readonly (string | null)[] = ["email_lead", "new_lead", "lead_stage_move"];

function itemDomain(item: InboxItem, partner: string, email: boolean) {
  if (item.deal_id || item.display_deal || item.partnerAsk?.target?.kind === "deal") return "Deal";
  if (item.partnerAsk) return `From ${partner}`;
  if (item.taskCategory) return domains[item.taskCategory];
  if (item.knowledgeReviewUrl) return "Knowledge";
  if (leadKinds.includes(leadSuggestionKind(item))) return "Lead";
  if (email) return "Email";
  if (item.source_type === "capture_session") return "Call";
  if (item.source_type === "capture_post_call_action") return "Call follow-up";
  return item.action_id ? "Follow-up" : item.kind_label;
}

function itemAction(item: InboxItem, email: string | null, partner: string) {
  if (item.partnerAsk) return `From ${partner}`;
  if (email) return email;
  return item.source_type === "capture_post_call_action" ? "Call follow-up" : null;
}

/** A due quiet vendor with no recorded touch and no established relationship is a first touch. */
const quietCategory = (quiet: HomeQuietFollowUp) =>
  quiet.subject_type === "lead"
    ? "Lead"
    : quiet.last_contact_on || quiet.established
      ? "Vendor Nurture"
      : "Vendor Outreach";

/** The record name for a pane's header, where a contact row's title already carries the details. */
export function paneHeader(move: QueueMove) {
  if (move.record) return move.record;
  if (move.kind === "warm_reply") return move.header;
  if (move.kind === "quiet") return move.quiet.name;
  if (move.kind === "item") return move.item.context_label ?? move.contact?.name ?? null;
  return null;
}

/** The work a tile asks for when its title names the contact, or a non-deal step its own reason explains. */
export function moveSummary(move: QueueMove): string | null {
  if (move.kind === "quiet")
    return move.quiet.last_contact_on || move.quiet.established
      ? "Check in. The usual check-in date has passed."
      : "Make first contact. No touch is on record yet.";
  if (move.kind === "warm_reply") return "Follow up. They replied to your outreach.";
  if (move.kind !== "item") return null;
  const { item } = move;
  const deal = item.deal_id || item.display_deal;
  const summary = move.contact ? item.title : move.filter === "tasks" && !deal ? firstSentence(item.taskWhy) : null;
  return summary && !summary.toLowerCase().startsWith(move.title.toLowerCase()) ? summary : null;
}

const firstSentence = (text: string | undefined) => text?.trim().split(/(?<=[.!?])\s+(?=[A-Z])/u, 1)[0] || null;

/** What a deal's attention flag asks for, keyed by the Engine's short reason. */
const dealAttentionActions: Readonly<Record<string, string>> = {
  "Late step": "Finish the late next step",
  "Date due within 7d": "Check the critical date due this week",
  "Email unanswered · 2d": "Answer the client or broker email",
};

const rankedCategories: Readonly<Record<RankedRow["kind"], string>> = {
  deal: "Deal",
  follow_up: "Follow-up",
  email: "Email",
  critical_date: "Deal · Dates",
  meeting_prep: "Deal · Prep",
  doc_work: "Doc work",
};

const rankedHref = (rank: RankedRow) => new URL(rank.record.href, "https://home.invalid");

/** The review a ranked row links to, which Home opens in its own pane. */
export function rankedReview(rank: RankedRow): { itemId: string; exact: boolean } | null {
  const { pathname, searchParams } = rankedHref(rank);
  const itemId = pathname.startsWith("/inbox/card/") ? decodeURIComponent(pathname.slice("/inbox/card/".length)) : "";
  return /^(?:suggestion|reply_draft):/u.test(itemId) ? { itemId, exact: searchParams.get("exact") === "1" } : null;
}

export function rankedDealId(rank: RankedRow): string | null {
  if (rank.kind === "deal") return rank.record.ref.id;
  const { pathname, searchParams } = rankedHref(rank);
  return pathname === "/deals" ? searchParams.get("deal") : null;
}

function rankedCategory(rank: RankedRow) {
  const review = rankedReview(rank)?.itemId;
  if (!review) return rankedCategories[rank.kind];
  const domain = rank.estimated_fee != null ? "Deal" : rank.kind === "email" ? "Email" : null;
  return [domain, review.startsWith("reply_draft:") ? "Draft ready" : "Suggestion"].filter(Boolean).join(" · ");
}

/** A ranked row with no card on Home still names its record and the work it asks for. */
export function rankedMove(rank: RankedRow): HomeMove {
  const deal = rank.kind === "deal";
  const reason = rank.attention?.reason;
  return {
    kind: "ranked",
    rank,
    id: `rank:${rank.kind}:${rank.record.ref.id}`,
    title: deal ? ((reason && dealAttentionActions[reason]) ?? reason ?? rank.rank_reason) : rank.record.label,
    record: deal ? rank.record.label : (rank.record_name ?? null),
    category: rankedCategory(rank),
    status: undefined,
    filter: rank.kind === "email" ? "email" : "tasks",
    group: "Today",
    due: null,
  };
}

export function outstandingDecisions(items: readonly InboxItem[]) {
  const decisions = new Set<string>();
  for (const item of items) {
    const objectives = cardObjectives(item);
    if (objectives.length) {
      for (const { id } of objectives) decisions.add(id);
    } else decisions.add(item.item_id);
  }
  return decisions.size;
}

export function moveCount(moves: readonly QueueMove[]) {
  const work = moves.filter((move) => move.kind !== "weekly_review");
  const items = work.flatMap((move) => (move.kind === "item" ? [move.item] : []));
  return work.length - items.length + outstandingDecisions(items);
}

type Decision = DealDecisions["decisions"][number];
type Covered = Decision["covered"][number];
type Tiles = Readonly<Record<HomeTileName, readonly InboxItem[]>>;
export type DecisionWork = { decision: Decision; nudges: NudgeDecision[]; record: string | null };

function subtractNoteCard(item: InboxItem, cleared: ReadonlySet<string>): InboxItem[] {
  const has = (target?: HomeDocNoteTarget) => target && cleared.has(homeDocTargetKey(target));
  if (item.covers) {
    const { covers: before, ...card } = item;
    const remaining = before.filter(({ item_id, base_version }) => !has({ kind: "step", item_id, base_version }));
    if (remaining.length === before.length) return [item];
    const [first, second, ...rest] = remaining;
    if (!first) return [];
    const covers = second ? { covers: [first, second, ...rest] as const } : {};
    const merged_source_ids = remaining.map(({ action_id }) => action_id);
    if (first.item_id === item.item_id) return [{ ...card, ...covers, merged_source_ids }];
    // Only the identity and record name are available for a sibling until the dashboard refreshes.
    const { record_name, ...identity } = first;
    const {
      display_deal,
      contact,
      checklist,
      estimated_fee,
      target_size_min_sf,
      target_size_max_sf,
      deal_phase,
      ...common
    } = card;
    return [
      {
        ...common,
        ...identity,
        ...covers,
        merged_source_ids,
        source_type: first.item_id.startsWith("capture_post_call_action:") ? "capture_post_call_action" : "next_action",
        source_id: first.action_id,
        source_version: String(first.action_version),
        context_label: record_name,
        open_url: null,
        deal_id: null,
        ...("source_activity" in item && { source_activity: null }),
      },
    ];
  }
  if (has(cardNoteTarget(item))) return [];
  const clearedMembers = cardObjectives(item).filter((member) => has(cardNoteTarget(item, member)));
  if (!clearedMembers.length) return [item];
  const draft = clearedMembers.find(({ kind }) => kind === "draft");
  const remainder = removeCardDecisions(
    item,
    draft?.id ?? null,
    new Set(clearedMembers.filter(({ kind }) => kind !== "draft").map(({ id }) => id)),
  );
  return remainder ? [remainder] : [];
}

export function subtractHomeNotes(tiles: Tiles, targets: readonly HomeDocNoteTarget[] | undefined): Tiles {
  if (!targets?.length) return tiles;
  const cleared = new Set(targets.map(homeDocTargetKey));
  return {
    reminders: tiles.reminders.flatMap((item) => subtractNoteCard(item, cleared)),
    inbox: tiles.inbox.flatMap((item) => subtractNoteCard(item, cleared)),
    waiting: tiles.waiting,
  };
}

const identity = ({ kind, id }: Pick<Covered, "kind" | "id">) => `${kind}:${id}`;
const sameVersion = (a: Covered["version"] | null, b: Covered["version"]) => a !== null && String(a) === String(b);
const versionOf = (row: Record<string, unknown>) =>
  typeof row.version === "string" || typeof row.version === "number" ? row.version : null;

function membersOf(item: InboxItem) {
  const rows = "suggestions" in item && Array.isArray(item.suggestions) ? item.suggestions.filter(isRecord) : [];
  const filings = [...(filingMembers(item)?.values() ?? [])];
  return { rows, filings };
}

function coverageOf(item: InboxItem) {
  const { rows, filings } = membersOf(item);
  const versions = new Map<string, Covered["version"] | null>();
  for (const row of rows)
    if (typeof row.id === "string") versions.set(identity({ kind: "proposal", id: row.id }), versionOf(row));
  for (const { id, raw } of filings) {
    const key = identity({ kind: "proposal", id });
    versions.set(key, versionOf(raw) ?? versions.get(key) ?? null);
  }
  const draft = draftReference(item);
  if (draft) versions.set(identity({ kind: "reply", id: draft.id }), draft.version);
  return versions;
}

export function urgentMailCount(inbox: readonly InboxItem[], moves: readonly QueueMove[]) {
  const urgent = new Set(inbox.flatMap((item) => item.urgent_mail_ids ?? []));
  const cards = new Set<string>();
  for (const move of moves) {
    if (move.kind === "decision") {
      const { decision } = move.work;
      if (
        decision.kind === "inbound" &&
        decision.source.kind === "email" &&
        decision.covered.some(({ kind, id }) => (kind === "reply" || kind === "proposal") && urgent.has(id))
      )
        cards.add(move.id);
    } else if (
      move.kind === "item" &&
      move.filter === "email" &&
      tileOf(move.item) === "inbox" &&
      move.item.urgent_mail_ids?.length
    ) {
      const members = coverageOf(move.item);
      if (move.item.urgent_mail_ids.some((id) => members.has("proposal:" + id) || members.has("reply:" + id)))
        cards.add(cardKey(move.item));
    }
  }
  return cards.size;
}

function subtractCovered(item: InboxItem, exact: ReadonlyMap<string, Covered["version"]>): InboxItem[] {
  if (item.action_id || item.partnerAsk || item.dashboard_tile === "waiting") return [item];
  const versions = coverageOf(item);
  const covers = (kind: "reply" | "proposal", id: string) => {
    const key = identity({ kind, id });
    const version = exact.get(key);
    return version !== undefined && sameVersion(versions.get(key) ?? null, version);
  };
  const draft = draftReference(item);
  const removeReply = draft?.status === "pending" && !draft.delivery && covers("reply", draft.id);
  const { rows, filings } = membersOf(item);
  const suggestions = rows.filter((row) => typeof row.id !== "string" || !covers("proposal", row.id));
  const remaining = filings.filter((member) => !covers("proposal", member.id));
  if (!removeReply && rows.length === suggestions.length && filings.length === remaining.length) return [item];
  if (!suggestions.length && !remaining.length && (!draft || removeReply)) return [];
  const proposal = remaining[0]?.id ?? suggestions[0]?.id;
  const subject = remaining[0]?.subject;
  const remainder = {
    ...item,
    suggestions,
    filing_members: remaining.map(({ raw }) => raw),
    merged_source_ids: item.merged_source_ids.filter(
      (id) => !(removeReply && id === draft.id) && !covers("proposal", id),
    ),
    ...((removeReply || item.item_id.startsWith("suggestion:")) &&
      typeof proposal === "string" && {
        docNoteAnchor: item.docNoteAnchor ?? { item_id: item.item_id, base_version: item.base_version },
        item_id: `suggestion:${proposal}`,
        source_id: proposal,
        proposal_id: proposal,
      }),
    ...(subject && (removeReply || !draft) && { title: subject }),
    ...(removeReply && {
      reply_draft_id: null,
      fallback_reply_draft: null,
      review_reference: null,
      kind_label: "Suggestion" as const,
    }),
  };
  return [remainder];
}

function catalogCoverage(tiles: Tiles) {
  const observed = new Map<string, Covered["version"] | null>();
  const records = new Map<string, string>();
  for (const item of [...tiles.reminders, ...tiles.inbox, ...tiles.waiting]) {
    for (const [key, version] of coverageOf(item)) observed.set(key, version);
    if (item.display_deal) records.set(item.display_deal.id, item.display_deal.name);
    if (item.deal_id && item.context_label) records.set(item.deal_id, item.context_label);
  }

  return { observed, records };
}

export function decisionQueue(tiles: Tiles, read: DealDecisions | null | undefined) {
  const coveredWatchIds = new Set<string>();
  const decisions = new Map<string, DecisionWork>();
  if (!read) return { tiles, decisions: [], coveredWatchIds, stale: false };
  const { observed, records } = catalogCoverage(tiles);
  const mismatched = (member: Covered) => {
    const key = identity(member);
    return observed.has(key) && !sameVersion(observed.get(key) ?? null, member.version);
  };
  const replies = new Map<string, DecisionWork>();
  const exact = new Map<string, Covered["version"]>();
  const ordered = [...new Map(read.decisions.map((decision) => [decision.key, decision])).values()].sort(
    (a, b) => Number(a.kind === "nudge") - Number(b.kind === "nudge"),
  );
  let stale = false;
  for (const decision of ordered) {
    if (decision.covered.some(mismatched)) {
      stale = true;
      continue;
    }
    const reply = decision.covered.find((member) => member.kind === "reply");
    const replyKey = reply && `${reply.id}:${reply.version}`;
    const shared = replyKey && replies.get(replyKey);
    if (decision.kind === "nudge" && shared) shared.nudges.push(decision);
    else {
      const work = { decision, nudges: [], record: records.get(decision.deal_id) ?? null };
      decisions.set(decision.key, work);
      if (decision.kind === "inbound" && replyKey) replies.set(replyKey, work);
    }
    for (const member of decision.covered) {
      if (member.kind === "watch") coveredWatchIds.add(member.id);
      exact.set(identity(member), member.version);
    }
  }
  stale = addWithdrawn(read.withdrawn, exact, mismatched) || stale;
  return {
    tiles: {
      reminders: tiles.reminders,
      inbox: tiles.inbox.flatMap((item) => subtractCovered(item, exact)),
      waiting: tiles.waiting,
    },
    decisions: [...decisions.values()],
    coveredWatchIds,
    stale,
  };
}

function addWithdrawn(
  drafts: DealDecisions["withdrawn"],
  exact: Map<string, Covered["version"]>,
  mismatched: (member: Covered) => boolean,
) {
  const replies = drafts.flatMap((draft) =>
    draft.kind === "reply" ? [{ kind: draft.kind, id: draft.id, version: draft.revision }] : [],
  );
  if (replies.some(mismatched)) return true;
  for (const member of replies) exact.set(identity(member), member.version);
  return false;
}

function decisionMove(work: DecisionWork, today: string): DecisionMove {
  const { decision, record } = work;
  const nudge = decision.kind === "nudge";
  const due = nudge ? decision.due_on : null;
  const stalled = decision.source.kind === "stalled" ? decision.source : null;
  const context =
    decision.deal_name?.trim() ||
    record ||
    (stalled && (decision.evidence[0]?.label.trim() || `${stalled.event} on ${stalled.last_day}`));
  const group = itemGroup(0, due, today);
  return {
    kind: "decision",
    work,
    id: decision.key,
    record: nudge ? null : context,
    title: nudge && context ? `${decision.reason} · ${context}` : decision.reason,
    category: nudge ? "Deal · Follow-up" : "Deal · Review",
    filter: nudge ? "tasks" : "email",
    status: "info",
    group,
    due: groupDue(group, dueText(due, today, 0)),
  };
}

function filingRows(item: InboxItem): { id: string; title: string; filingObjective?: string }[] {
  const card = { id: cardKey(item), title: item.title };
  const members = filingMembers(item);
  if (!members?.size) return [card];
  const groups = new Map<string, { id: string; subject: string }>();
  for (const member of members.values()) {
    const key = member.group || member.id;
    if (!groups.has(key)) groups.set(key, member);
  }
  if (groups.size === 1) return [card];
  return [...groups].map(([key, member], index) => {
    if (index === 0 && draftReference(item)) return card;
    return {
      id: index === 0 ? card.id : `${card.id}:filing:${key}`,
      title: member.subject,
      filingObjective: member.id,
    };
  });
}

export function queueMoves(
  tiles: Readonly<Record<HomeTileName, readonly InboxItem[]>>,
  dates: readonly CriticalDate[],
  meetings: readonly MeetingRead["reviews"][number][],
  quiet: readonly HomeQuietFollowUp[],
  today: string,
  partner: string,
  preps: readonly MeetingPrepBrief[] = [],
  warmReplies: readonly HomeWarmReply[] = [],
  decisions: readonly DecisionWork[] = [],
  weeklyWeek?: string,
  cleared?: readonly HomeDocNoteTarget[],
): QueueMove[] {
  const reminders = tiles.reminders.filter((item) => !item.covered_by_meeting);
  // Snoozed and held work stays off Home until it returns; work already in motion stays in the one feed.
  const inMotion = tiles.waiting.filter((item) => !item.snoozed_until && !item.hold_until);
  const items = [...reminders, ...tiles.inbox, ...inMotion].flatMap((item): HomeMove[] => {
    const tile = tileOf(item);
    // Only a reminder is late, and only by the days the engine reports.
    const late = tile === "reminders" ? (item.days_late ?? 0) : 0;
    const email = isEmailItem(item) && !item.action_id;
    const emailTag = email ? queueTagForItem(item, partner) : null;
    const contact = item.deal_id || item.display_deal ? null : homeOutreachContact(item.taskCategory, item.contact);
    const group = item.surfaced_early ? "Today" : itemGroup(late, item.due_on, today);
    const domain = itemDomain(item, partner, email);
    const action = itemAction(item, emailTag?.label ?? null, partner);
    return filingRows(item).map((row) => ({
      ...row,
      kind: "item",
      item,
      title: item.doc_note ? homeDocHeadings[item.doc_note.state] : contact ? contactLine(contact) : row.title,
      record: contact ? null : item.context_label,
      contact,
      category: row.filingObjective
        ? `${domain} · File email`
        : action && action !== domain
          ? `${domain} · ${action}`
          : domain,
      status:
        tile === "waiting"
          ? "hold"
          : emailTag?.tone === "danger" || item.source_state === "failed"
            ? "danger"
            : email
              ? "info"
              : undefined,
      filter: email ? "email" : "tasks",
      group,
      due: groupDue(group, dueText(item.due_on, today, late)),
    }));
  });
  // A critical date is a calendar date, not a task: once it passes there is nothing to do.
  const dateMoves = dates.flatMap((date): HomeMove[] =>
    date.day < today
      ? []
      : [
          {
            kind: "date",
            date,
            id: `date:${date.id}`,
            title: date.kind,
            record: date.dealName,
            category: "Deal · Dates",
            status: "warn",
            filter: "tasks",
            group: date.day === today ? "Today" : "This week",
            due: dueText(date.day, today, 0),
          },
        ],
  );
  const meetingMoves = meetings.map(
    (meeting): HomeMove => ({
      kind: "meeting",
      meeting,
      id: `meeting:${meeting.key}`,
      title: `Review ${meeting.title}`,
      record: typeof meeting.context_label === "string" ? meeting.context_label : null,
      category: "Meetings",
      status: undefined,
      filter: "tasks",
      group: "Today",
      due: "Today",
    }),
  );
  const prepMoves = preps.map((prep): HomeMove => {
    const start = new Date(prep.start_at);
    return {
      kind: "prep",
      prep,
      id: `prep:${prep.meeting_id}:${prep.deal_id}`,
      title: /^prep\b/i.test(prep.subject.trimStart()) ? prep.subject : `Prep for ${prep.subject}`,
      record: prep.deal_name,
      category: "Deal · Prep",
      status: "info",
      filter: "tasks",
      group: prep.day_label.toLowerCase() === "today" || centralToday(start) <= today ? "Today" : "This week",
      due: `${prep.day_label} · ${formatClock(start)}`,
    };
  });
  // An actionable reply supersedes the same lead's inactivity prompt only through the reply day.
  const replied = new Map<string, string>();
  for (const reply of warmReplies) {
    const day = centralToday(new Date(reply.replied_at));
    if (day > (replied.get(reply.party_id) ?? "")) replied.set(reply.party_id, day);
  }
  const nudges = quiet.filter((contact) => {
    const answer = replied.get(contact.party_id);
    return (
      contact.subject_type !== "lead" ||
      !answer ||
      contact.due_on > answer ||
      (contact.last_contact_on !== null && contact.last_contact_on > answer)
    );
  });
  const quietMoves = nudges.map(
    (nudge): HomeMove => ({
      kind: "quiet",
      quiet: nudge,
      id: `quiet:${nudge.subject_type}:${nudge.subject_id}`,
      title: nudge.contact ? contactLine(nudge.contact) : nudge.name,
      contact: nudge.contact ?? null,
      record: null,
      category: quietCategory(nudge),
      status: undefined,
      filter: "tasks",
      // A contact that only went quiet has no due date and never reads as late.
      group: "Today",
      due: null,
    }),
  );
  const warmReplyMoves = warmReplies.map(
    (reply): WarmReplyMove => ({
      kind: "warm_reply",
      partyId: reply.party_id,
      id: `warm-reply:${reply.enrollment_id}`,
      title: reply.contact
        ? contactLine(reply.contact, reply.practice_name)
        : [reply.name, reply.practice_name !== reply.name && reply.practice_name].filter(Boolean).join(" · "),
      record: null,
      header: reply.name,
      contact: reply.contact ? { ...reply.contact, company: reply.contact.company ?? reply.practice_name } : null,
      category: "Lead",
      status: "info",
      filter: "tasks",
      group: "Today",
      due: "Today",
      facts: [
        { label: "Why reach out", value: "They replied to your outreach. Follow up while the conversation is fresh." },
        { label: "Sequence", value: reply.sequence_name },
        { label: "Touch", value: reply.touch === null ? "Unknown" : String(reply.touch) },
        { label: "Replied", value: `${replyTime.format(new Date(reply.replied_at))} CT` },
      ],
      openHref: reply.open_url,
    }),
  );
  // The Engine validates card identities. Supplemental sources can repeat the same occurrence on refresh.
  const extra = new Map<string, QueueMove>();
  for (const move of [...dateMoves, ...prepMoves, ...warmReplyMoves, ...meetingMoves, ...quietMoves])
    if (!extra.has(move.id)) extra.set(move.id, move);
  const clearedKeys = new Set(cleared?.map(homeDocTargetKey));
  const remaining = (decision: Decision) =>
    !clearedKeys.has(homeDocTargetKey({ kind: "decision", key: decision.key, digest: decision.digest }));
  const decisionMoves = decisions.flatMap((work) => {
    const nudges = work.nudges.filter(remaining);
    return remaining(work.decision)
      ? [decisionMove({ ...work, nudges }, today)]
      : nudges.map((decision) => decisionMove({ decision, nudges: [], record: work.record }, today));
  });
  const moves: QueueMove[] = [...items, ...decisionMoves, ...extra.values()];
  if (weeklyWeek)
    moves.push({
      kind: "weekly_review",
      id: `weekly-opportunities:${weeklyWeek}`,
      title: "Weekly opportunities",
      record: null,
      category: "Lead · Review",
      status: undefined,
      filter: "tasks",
      group: "Today",
      due: null,
    });
  const visible = clearedKeys.size
    ? moves.filter((move) => {
        if (move.kind !== "date" && move.kind !== "quiet") return true;
        const target = moveNoteTarget(move);
        return !target || !clearedKeys.has(homeDocTargetKey(target));
      })
    : moves;
  return moveGroups.flatMap((group) => {
    const queued = visible.filter((move) => move.group === group);
    const hasPrep = queued.some((move) => move.kind === "prep");
    function priority(move: QueueMove) {
      if (move.kind === "date" || move.kind === "prep") return 0;
      if (move.kind === "warm_reply") return 1;
      if (move.kind === "meeting" && hasPrep) return 2;
      return move.kind === "quiet" ? 4 : 3;
    }
    function scheduled(move: QueueMove) {
      if (move.kind === "date") return move.date.day;
      if (move.kind === "prep") return centralWallTime(new Date(move.prep.start_at));
      return "";
    }
    return queued.sort((a, b) => priority(a) - priority(b) || scheduled(a).localeCompare(scheduled(b)));
  });
}

export type MoveTone = "danger" | "prep" | "deal" | "lead" | "vendor";

/** The dot beside a move's category: late or failed first, then its line of work. */
export function moveTone(move: QueueMove): MoveTone | undefined {
  if (move.group === "Overdue" || move.status === "danger") return "danger";
  if (move.kind === "prep") return "prep";
  if (move.category.startsWith("Deal")) return "deal";
  if (move.category.startsWith("Lead")) return "lead";
  if (move.category.startsWith("Vendor")) return "vendor";
  return undefined;
}

export function moveMatches(move: QueueMove, filter: MoveFilter) {
  return filter === "all" || move.filter === filter;
}

export function moveDealFee(move: QueueMove): { dealId: string; estimatedFee: number } | null {
  if (move.kind === "prep" && move.prep.estimated_fee != null)
    return { dealId: move.prep.deal_id, estimatedFee: move.prep.estimated_fee };
  if (move.kind !== "item" || move.item.estimated_fee == null) return null;
  const dealId = move.item.deal_id ?? move.item.display_deal?.id;
  return dealId ? { dealId, estimatedFee: move.item.estimated_fee } : null;
}

export type LeadMove = {
  move: QueueMove;
  reason:
    | { kind: "overdue"; days: number }
    | { kind: "prep"; start: string }
    | { kind: "date" }
    | { kind: "fee" }
    | { kind: "queue" };
};

function moveDaysLate(move: QueueMove) {
  return move.group === "Overdue" && move.kind === "item" ? (move.item.days_late ?? 0) : 0;
}

function leadCandidate(move: QueueMove, today: string) {
  const prep = move.kind === "prep" && centralToday(new Date(move.prep.start_at)) === today ? move.prep.start_at : null;
  const date = move.kind === "date" && move.date.day === today;
  return {
    move,
    group: moveGroups.indexOf(move.group),
    days: moveDaysLate(move),
    // Confirmed dates only carry a day, so a prep with a start time takes precedence.
    timeRank: prep ? 0 : date ? 1 : 2,
    start: prep ? Date.parse(prep) : 0,
    fee: moveDealFee(move)?.estimatedFee ?? null,
    prep,
    date,
  };
}

export function leadMove(moves: readonly QueueMove[], today: string): LeadMove | null {
  const ranked = moves
    .filter((move) => move.kind !== "weekly_review" && (move.kind !== "item" || tileOf(move.item) !== "waiting"))
    .map((move) => leadCandidate(move, today));
  const lead = ranked.sort(
    (a, b) =>
      a.group - b.group ||
      b.days - a.days ||
      a.timeRank - b.timeRank ||
      a.start - b.start ||
      Number(a.fee === null) - Number(b.fee === null) ||
      (b.fee ?? 0) - (a.fee ?? 0),
  )[0];
  if (!lead) return null;
  const { move, days, prep, date, fee } = lead;
  if (days > 0) return { move, reason: { kind: "overdue", days } };
  if (prep) return { move, reason: { kind: "prep", start: prep } };
  if (date) return { move, reason: { kind: "date" } };
  return { move, reason: { kind: fee === null ? "queue" : "fee" } };
}

export type MoveGroupIdentity = {
  key: string;
  kind: "deal" | "thread" | "single";
  label: string | null;
};

export type MoveGroup = {
  key: string;
  kind: "deal" | "thread" | "single";
  label: string | null;
  group: QueueMove["group"];
  primary: QueueMove;
  moves: readonly QueueMove[];
};

export type GroupableDeskRow =
  | { id: string; kind: "move"; move: QueueMove; rank?: RankedRow }
  | { id: string; kind: "doc_work"; work: ReadyDocWork | undefined; rank: RankedRow };

export type DeskRowGroup<Row extends GroupableDeskRow = GroupableDeskRow> = {
  key: string;
  kind: "deal" | "thread" | "single";
  label: string | null;
  group: QueueMove["group"];
  primary: Row;
  rows: readonly Row[];
};

const nonEmpty = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

const cleanEmailSubject = (value: unknown): string | null => {
  const raw = nonEmpty(value);
  if (!raw) return null;
  const cleaned = raw
    .replace(/^(?:\s*(?:re|fwd?|fw)\s*:\s*)+/iu, "")
    .replace(/\s+/gu, " ")
    .trim();
  return cleaned || null;
};

const cleanEmailSender = (source: Record<string, unknown>): string | null => {
  const raw = nonEmpty(source.sender) ?? nonEmpty(source.sender_name);
  if (!raw) return null;
  const bracketed = raw.match(/<([^>]+)>/u)?.[1]?.trim();
  const normalized = (bracketed || raw).replace(/\s+/gu, " ").trim().toLowerCase();
  return normalized || null;
};

function itemSourceActivity(item: InboxItem): Record<string, unknown> | null {
  return "source_activity" in item && isRecord(item.source_activity) ? item.source_activity : null;
}

function itemDealIdentity(move: Extract<QueueMove, { kind: "item" }>): { id: string; label: string | null } | null {
  if (move.filingObjective) {
    const member = filingMembers(move.item)?.get(move.filingObjective);
    const memberDealId = member ? nonEmpty(member.raw.deal_id) : null;
    if (memberDealId) return { id: memberDealId, label: move.record };
  }
  const source = itemSourceActivity(move.item);
  const partnerAskDealId = move.item.partnerAsk?.target?.kind === "deal" ? move.item.partnerAsk.target.id : null;
  const dealId =
    move.item.deal_id ?? move.item.display_deal?.id ?? partnerAskDealId ?? (source ? nonEmpty(source.deal_id) : null);
  return dealId ? { id: dealId, label: move.item.display_deal?.name ?? move.record } : null;
}

function moveDealIdentity(move: QueueMove): { id: string; label: string | null } | null {
  switch (move.kind) {
    case "date":
      return { id: move.date.dealId, label: move.date.dealName };
    case "prep":
      return { id: move.prep.deal_id, label: move.prep.deal_name };
    case "decision":
      return {
        id: move.work.decision.deal_id,
        label: nonEmpty(move.work.decision.deal_name) ?? move.work.record ?? move.record,
      };
    case "ranked": {
      const id = rankedDealId(move.rank);
      if (!id) return null;
      const fallback = move.rank.kind === "deal" ? move.rank.record.label : null;
      return { id, label: move.record ?? move.rank.record_name ?? fallback };
    }
    case "meeting": {
      const id = nonEmpty(move.meeting.deal_id);
      return id ? { id, label: move.record } : null;
    }
    case "item":
      return itemDealIdentity(move);
    default:
      return null;
  }
}

function moveThreadIdentity(move: QueueMove): { id: string; label: string | null } | null {
  if (move.kind !== "item") return null;
  const source = itemSourceActivity(move.item);
  const emailLike = move.filter === "email" || move.item.source_type === "email_proposal" || source?.kind === "email";
  if (!emailLike) return null;
  if (move.filingObjective) {
    const member = filingMembers(move.item)?.get(move.filingObjective);
    return member?.group ? { id: `filing:${member.group.toLowerCase()}`, label: member.subject || move.title } : null;
  }
  if (source?.kind === "email") {
    const sender = cleanEmailSender(source);
    const subject = cleanEmailSubject(source.subject);
    if (sender && subject) return { id: `${sender}::${subject.toLowerCase()}`, label: subject };
  }
  return null;
}

function dailyDigestGroup(move: QueueMove): MoveGroupIdentity | null {
  if (move.kind !== "item" || move.item.source_type !== "email_proposal" || move.item.partnerAsk) return null;
  const { item } = move;
  if ("partner_ask_id" in item && item.partner_ask_id) return null;
  const source = itemSourceActivity(item);
  const subject = nonEmpty(source?.subject);
  if (source?.kind !== "email" || !subject || !/\bDaily Digest\b/i.test(subject) || /^(?:re|fwd?):/i.test(subject))
    return null;
  const sender = cleanEmailSender(source);
  const members = filingMembers(item);
  if (!sender || !members?.size || [...members.values()].some(({ raw }) => raw.partner_ask_id)) return null;
  const objectives = cardObjectives(item);
  if (objectives.some(({ kind }) => kind !== "filing")) return null;
  return { key: `daily-digest:${JSON.stringify([sender, subject])}`, kind: "thread", label: subject };
}

export function moveGroupIdentity(move: QueueMove): MoveGroupIdentity | null {
  if (move.kind === "weekly_review" || move.kind === "vendor" || move.kind === "vendor_notice") return null;
  const digest = dailyDigestGroup(move);
  if (digest) return digest;
  const deal = moveDealIdentity(move);
  if (deal) return { key: `deal:${deal.id.toLowerCase()}`, kind: "deal", label: deal.label };
  const thread = moveThreadIdentity(move);
  if (thread) return { key: `thread:${thread.id}`, kind: "thread", label: thread.label };
  return null;
}

const FIELD_NOTES_PREFIX = "Field Notes · ";

export function fieldNotesLocation(work: ReadyDocWork | undefined): string | null {
  if (work?.kind !== "weekly_practice_list" || !work.title.startsWith(FIELD_NOTES_PREFIX)) return null;
  const lines = work.why_now.split(/\r?\n/u);
  if (lines.length < 3 || !lines.every((line) => line.startsWith("• "))) return null;
  return nonEmpty(lines[1]?.slice(2));
}

function fieldNotesGroupKey(work: ReadyDocWork | undefined): string | null {
  if (
    work?.kind !== "weekly_practice_list" ||
    !work.title.startsWith(FIELD_NOTES_PREFIX) ||
    !work.finished_at ||
    work.proposals.length > 0 ||
    work.drafts.length > 0
  )
    return null;
  const day = centralToday(new Date(work.finished_at));
  const title = work.title.replace(/\s+/gu, " ").trim().toLowerCase();
  return `field-notes:${JSON.stringify([day, title])}`;
}

function deskRowGroupIdentity(row: GroupableDeskRow): MoveGroupIdentity | null {
  if (row.kind === "move") return moveGroupIdentity(row.move);
  const fieldNotes = fieldNotesGroupKey(row.work);
  if (fieldNotes) return { key: fieldNotes, kind: "single", label: null };
  const weekly = row.work?.weekly_update;
  const dealId = nonEmpty(row.rank.deal_id) ?? nonEmpty(weekly?.deal_id);
  if (!dealId) return null;
  return {
    key: `deal:${dealId.toLowerCase()}`,
    kind: "deal",
    label: nonEmpty(weekly?.deal_name) ?? nonEmpty(row.rank.record_name),
  };
}

const bucketRank = (group: QueueMove["group"]) => moveGroups.indexOf(group);

export function groupQueueMoves(moves: readonly QueueMove[]): MoveGroup[] {
  const buckets = new Map<string, { key: string; kind: MoveGroup["kind"]; label: string | null; moves: QueueMove[] }>();
  for (const move of moves) {
    const id = moveGroupIdentity(move);
    const key = id ? id.key : `move:${move.id}`;
    const existing = buckets.get(key);
    if (existing) {
      existing.moves.push(move);
      if (!existing.label && (id?.label || move.record)) existing.label = id?.label ?? move.record;
    } else {
      buckets.set(key, {
        key,
        kind: id ? id.kind : "single",
        label: id?.label ?? move.record,
        moves: [move],
      });
    }
  }
  const groups: MoveGroup[] = [];
  for (const bucket of buckets.values()) {
    const ordered = [...bucket.moves].sort((a, b) => bucketRank(a.group) - bucketRank(b.group));
    const [primary] = ordered;
    if (!primary) continue;
    groups.push({
      key: bucket.key,
      kind: bucket.kind,
      label: bucket.label,
      group: primary.group,
      primary,
      moves: ordered,
    });
  }
  return groups.sort((a, b) => bucketRank(a.group) - bucketRank(b.group));
}

function deskRowUrgency(rows: readonly GroupableDeskRow[]): QueueMove["group"] {
  let urgency = bucketRank("This week");
  for (const row of rows) {
    const rank = row.kind === "move" ? bucketRank(row.move.group) : bucketRank("Today");
    if (rank < urgency) urgency = rank;
  }
  return moveGroups[urgency] ?? "Today";
}

function collectDeskBuckets<Row extends GroupableDeskRow>(rows: readonly Row[]) {
  const buckets = new Map<
    string,
    { key: string; kind: DeskRowGroup<Row>["kind"]; label: string | null; rows: Row[] }
  >();
  for (const row of rows) {
    const id = deskRowGroupIdentity(row);
    const key = id ? id.key : `row:${row.id}`;
    const existing = buckets.get(key);
    if (existing) {
      existing.rows.push(row);
      if (!existing.label && id?.label) existing.label = id.label;
      continue;
    }
    buckets.set(key, {
      key,
      kind: id ? id.kind : "single",
      label: id?.label ?? (row.kind === "move" ? row.move.record : null),
      rows: [row],
    });
  }
  return buckets;
}

export function groupDeskRows<Row extends GroupableDeskRow>(rows: readonly Row[]): DeskRowGroup<Row>[] {
  const groups: DeskRowGroup<Row>[] = [];
  for (const bucket of collectDeskBuckets(rows).values()) {
    const [primary] = bucket.rows;
    if (!primary) continue;
    groups.push({
      key: bucket.key,
      kind: bucket.kind,
      label: bucket.label,
      group: deskRowUrgency(bucket.rows),
      primary,
      rows: bucket.rows,
    });
  }
  return groups;
}

/** After resolving one item in a grouped row, keep selection in the same group at the next remaining item. */
export function nextMemberInGroup<T extends { id: string }>(
  previousIds: readonly string[],
  resolvedId: string,
  remaining: readonly T[],
): T | undefined {
  if (!remaining.length) return undefined;
  const byId = new Map(remaining.map((entry) => [entry.id, entry]));
  const index = previousIds.indexOf(resolvedId);
  if (index >= 0) {
    for (const id of previousIds.slice(index + 1)) {
      const next = byId.get(id);
      if (next) return next;
    }
    for (const id of previousIds.slice(0, index).reverse()) {
      const prev = byId.get(id);
      if (prev) return prev;
    }
  }
  return remaining[0];
}
