import type { Status } from "../primitives/tag.ts";
import { isEmailItem, queueTagForItem } from "./bento.ts";
import type { CriticalDate } from "./deal-tiles.ts";
import type { HomeTileName, InboxItem } from "./inbox.tsx";
import type { MeetingRead } from "./meetings.tsx";
import { cardKey, lateDays, tileOf } from "./sections.tsx";

export type MoveFilter = "all" | "email" | "steps" | "dates";

type MoveSource =
  | { kind: "item"; item: InboxItem }
  | { kind: "date"; date: CriticalDate }
  | { kind: "meeting"; meeting: MeetingRead["reviews"][number] };

export type HomeMove = MoveSource & {
  id: string;
  title: string;
  record: string | null;
  category: string;
  status: Status | undefined;
  filter: Exclude<MoveFilter, "all">;
  group: "Overdue" | "Today" | "This week" | "Waiting";
  due: string | null;
};

const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short" });
const monthDay = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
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
  today: string,
  partner: string,
): HomeMove[] {
  const items = [...tiles.reminders, ...tiles.inbox, ...tiles.waiting].map((item): HomeMove => {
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
      filter: email ? "email" : "steps",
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
      filter: "dates",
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
      filter: "steps",
      group: "Today",
      due: "Today",
    }),
  );
  const moves = [...items, ...meetingMoves, ...dateMoves];
  return moveGroups.flatMap((group) => moves.filter((move) => move.group === group));
}

export function moveMatches(move: HomeMove, filter: MoveFilter) {
  return filter === "all" || move.filter === filter;
}
