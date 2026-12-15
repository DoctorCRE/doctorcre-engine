import type {
  HomeContact,
  HomeQuietFollowUp,
  HomeTaskCategory,
  HomeWarmReply,
  MeetingPrepBrief,
} from "../../../../shared/home.ts";
import { homeOutreachContact } from "../../../../shared/home.ts";
import { centralToday, centralWallTime } from "../central-time.ts";
import { formatClock } from "../primitives/formatters.ts";
import type { Status } from "../primitives/tag.ts";
import { isEmailItem, leadSuggestionKind, queueTagForItem } from "./bento.ts";
import type { CriticalDate } from "./deal-tiles.ts";
import { draftReference, filingMembers, proposalIds } from "./engine-review.ts";
import type { HomeTileName, InboxItem } from "./inbox.tsx";
import type { MeetingRead } from "./meetings.tsx";
import { cardKey, lateDays, tileOf } from "./sections.tsx";

export type MoveFilter = "all" | "email" | "tasks";

type MoveSource =
  | { kind: "item"; item: InboxItem }
  | { kind: "date"; date: CriticalDate }
  | { kind: "meeting"; meeting: MeetingRead["reviews"][number] }
  | { kind: "prep"; prep: MeetingPrepBrief }
  | { kind: "quiet"; quiet: HomeQuietFollowUp };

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
  header: string;
  facts: { label: string; value: string }[];
  openHref: string;
};
export type QueueMove = HomeMove | WarmReplyMove;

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

export function outstandingDecisions(items: readonly InboxItem[]) {
  const decisions = new Set<string>();
  for (const item of items) {
    if (!filingMembers(item)?.size) {
      decisions.add(item.item_id);
      continue;
    }
    for (const id of proposalIds(item)) decisions.add(id);
    const draft = draftReference(item);
    if (draft?.status === "pending") decisions.add(draft.id);
  }
  return decisions.size;
}

function filingRows(item: InboxItem): InboxItem[] {
  const members = filingMembers(item);
  if (!members?.size) return [item];
  const groups = new Map<string, Record<string, unknown>[]>();
  for (const member of members.values()) {
    const key = member.group || member.id;
    const group = groups.get(key);
    if (group) group.push(member.raw);
    else groups.set(key, [member.raw]);
  }
  if (groups.size === 1) return [item];
  return [...groups].map(([key, filing_members], index) => {
    const subject = filing_members[0]?.subject;
    return {
      ...item,
      filing_members,
      card_id: `filing:${key}`,
      ...(index === 0
        ? {}
        : { suggestions: [], reply_draft_id: null, fallback_reply_draft: null, kind_label: "Suggestion" as const }),
      ...(!draftReference(item) || index > 0 ? { title: typeof subject === "string" ? subject : item.title } : {}),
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
): QueueMove[] {
  const reminders = tiles.reminders.filter((item) => !item.covered_by_meeting);
  // Snoozed and held work stays off Home until it returns; work already in motion stays in the one feed.
  const inMotion = tiles.waiting.filter((item) => !item.snoozed_until && !item.hold_until);
  const items = [...reminders, ...tiles.inbox, ...inMotion].flatMap(filingRows).map((item): HomeMove => {
    const tile = tileOf(item);
    // Only a reminder is late, and only by the days the engine reports.
    const late = tile === "reminders" ? (item.days_late ?? 0) : 0;
    const email = isEmailItem(item) && !item.action_id;
    const emailTag = email ? queueTagForItem(item, partner) : null;
    const contact = item.deal_id || item.display_deal ? null : homeOutreachContact(item.taskCategory, item.contact);
    const group = itemGroup(late, item.due_on, today);
    const domain = itemDomain(item, partner, email);
    const action = itemAction(item, emailTag?.label ?? null, partner);
    return {
      kind: "item",
      item,
      id: cardKey(item),
      title: contact ? contactLine(contact) : item.title,
      record: contact ? null : item.context_label,
      contact,
      category: action && action !== domain ? `${domain} · ${action}` : domain,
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
    };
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
  const moves: QueueMove[] = [...items, ...extra.values()];
  return moveGroups.flatMap((group) => {
    const queued = moves.filter((move) => move.group === group);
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
    .filter((move) => move.kind !== "item" || tileOf(move.item) !== "waiting")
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
