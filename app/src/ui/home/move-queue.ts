import type { HomeQuietFollowUp, HomeWarmReply, MeetingPrepBrief } from "../../../../shared/home.ts";
import { centralToday, centralWallTime } from "../central-time.ts";
import { formatClock } from "../primitives/formatters.ts";
import type { Status } from "../primitives/tag.ts";
import { isEmailItem, queueTagForItem } from "./bento.ts";
import type { CriticalDate } from "./deal-tiles.ts";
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
  status: Status | undefined;
  filter: Exclude<MoveFilter, "all">;
  group: "Overdue" | "Today" | "This week" | "Waiting";
  due: string | null;
};
export type HomeMove = MoveSource & QueueRow;
export type WarmReplyMove = QueueRow & {
  kind: "warm_reply";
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
export const moveGroups = ["Overdue", "Today", "This week", "Waiting"] as const;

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

function itemGroup(waiting: boolean, late: number, due: string | null, today: string): HomeMove["group"] {
  if (waiting) return "Waiting";
  if (late > 0) return "Overdue";
  return due && due > today ? "This week" : "Today";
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
  const items = [...reminders, ...tiles.inbox, ...tiles.waiting].map((item): HomeMove => {
    const tile = tileOf(item);
    const waiting = tile === "waiting";
    // Only a reminder is late, and only by the days the engine reports.
    const late = tile === "reminders" ? (item.days_late ?? 0) : 0;
    const email = isEmailItem(item) && !item.action_id;
    const emailTag = email ? queueTagForItem(item, partner) : null;
    const group = itemGroup(waiting, late, item.due_on, today);
    return {
      kind: "item",
      item,
      id: cardKey(item),
      title: item.title,
      record: item.context_label,
      category:
        emailTag?.label ??
        (item.partnerAsk
          ? `From ${partner}`
          : item.source_state === "failed"
            ? "Didn't go through"
            : item.action_id
              ? "Step"
              : item.kind_label),
      status: waiting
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
  const dateMoves = dates.map(
    (date): HomeMove => ({
      kind: "date",
      date,
      id: `date:${date.id}`,
      title: date.kind,
      record: date.dealName,
      category: "Date",
      status: "warn",
      filter: "tasks",
      group: date.day === today ? "Today" : "This week",
      due: dueText(date.day, today, 0),
    }),
  );
  const meetingMoves = meetings.map(
    (meeting): HomeMove => ({
      kind: "meeting",
      meeting,
      id: `meeting:${meeting.key}`,
      title: `Review ${meeting.title}`,
      record: typeof meeting.context_label === "string" ? meeting.context_label : null,
      category: "Meeting",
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
      category: "Prep",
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
  const quietMoves = quiet
    .filter((contact) => {
      const answer = replied.get(contact.party_id);
      return (
        contact.subject_type !== "lead" ||
        !answer ||
        contact.due_on > answer ||
        (contact.last_contact_on !== null && contact.last_contact_on > answer)
      );
    })
    .map((contact): HomeMove => {
      const group = itemGroup(false, contact.days_overdue, contact.due_on, today);
      return {
        kind: "quiet",
        quiet: contact,
        id: `quiet:${contact.subject_type}:${contact.subject_id}`,
        title: `You should follow up with ${contact.name}, it's been a while`,
        record: null,
        category: contact.subject_type === "lead" ? "Lead" : "Vendor",
        status: undefined,
        filter: "tasks",
        group,
        due: groupDue(group, dueText(contact.due_on, today, contact.days_overdue)),
      };
    });
  const warmReplyMoves = warmReplies.map(
    (reply): WarmReplyMove => ({
      kind: "warm_reply",
      id: `warm-reply:${reply.enrollment_id}`,
      title: `Warm reply from ${reply.name}`,
      record: reply.practice_name === reply.name ? null : reply.practice_name,
      category: "Lead",
      status: "info",
      filter: "tasks",
      group: "Today",
      due: "Today",
      facts: [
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
    if (group === "Waiting" || group === "Overdue") return queued;
    const hasPrep = queued.some((move) => move.kind === "prep");
    function priority(move: QueueMove) {
      if (move.kind === "date" || move.kind === "prep") return 0;
      if (move.kind === "warm_reply") return 1;
      if (move.kind === "meeting" && hasPrep) return 2;
      return 3;
    }
    function scheduled(move: QueueMove) {
      if (move.kind === "date") return move.date.day;
      if (move.kind === "prep") return centralWallTime(new Date(move.prep.start_at));
      return "";
    }
    return queued.sort((a, b) => priority(a) - priority(b) || scheduled(a).localeCompare(scheduled(b)));
  });
}

export function moveMatches(move: QueueMove, filter: MoveFilter) {
  return filter === "all" || move.filter === filter;
}
