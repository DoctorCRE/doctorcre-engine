import type { StepPurpose } from "../../../../shared/deals.ts";
import { activityWhen, capitalize, emailTopic } from "../../../../shared/plain-activity.ts";
import type { DocRecordScope } from "../doc-link.ts";
import { formatClock } from "../primitives/formatters.ts";
import type { RecordDetail } from "../primitives/pane.ts";
import type { CardObjective } from "./card-triage.ts";
import type { DealGlance } from "./deal-tiles.ts";
import type { RankedRow } from "./doc-work-client.ts";
import { draftCardStatus, hasEngineReview } from "./engine-review.ts";
import type { InboxItem } from "./inbox.tsx";
import { type HomeMove, rankedDealId } from "./move-queue.ts";

type ItemRoutes = {
  checklist(item: InboxItem): string | null;
  source(item: Pick<InboxItem, "open_url">): string | null;
};

export const cardDate = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", dateStyle: "medium" });
export const thisYearDate = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
export const snoozeDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  dateStyle: "medium",
  timeStyle: "short",
});

export function snoozeLabel(item: InboxItem) {
  return item.disposition === "snoozed" && item.snoozed_until
    ? `Snoozed until ${snoozeDate.format(new Date(item.snoozed_until))}`
    : null;
}

export function holdLabel(item: InboxItem) {
  if (!item.hold_until) return null;
  const until = item.hold_until.length === 10 ? cardDate : snoozeDate;
  return `On hold until ${until.format(new Date(item.hold_until))}`;
}

function lastContact(text: string | null, day: string | null, today: string, kind: string | null) {
  const summary = emailTopic(text, []);
  const when = activityWhen(day, today);
  const source = [kind, when].filter(Boolean).join(" ");
  if (!summary) return capitalize(source) || "None on record";
  return source ? `${summary} (${source})` : summary;
}

export function quietRecord({ quiet, due, group }: Extract<HomeMove, { kind: "quiet" }>, today: string) {
  const last = lastContact(quiet.last_contact_summary, quiet.last_contact_on, today, quiet.last_contact_kind);
  const facts = [
    {
      label: "Why reach out",
      value: "The usual check-in date has passed. Ask what has changed since the last update.",
    },
    { label: "Last contact", value: last },
    { label: "Due", value: due, late: group === "Overdue" },
  ].flatMap(({ label, value, late }) => (value ? [{ label, value, ...(late && { tone: "danger" as const }) }] : []));
  return { facts, openHref: quiet.open_url };
}

function moveDay(date: string, today: string) {
  return (date.slice(0, 4) === today.slice(0, 4) ? thisYearDate : cardDate).format(new Date(date));
}

export function prepRecord(prep: Extract<HomeMove, { kind: "prep" }>["prep"], headerRecord: string | null) {
  const start = formatClock(new Date(prep.start_at));
  const end = formatClock(new Date(prep.end_at));
  const attendees = prep.attendees
    .map(({ name, email, role }) => `${name ?? email}${role === "organizer" ? " (organizer)" : ""}`)
    .join(", ");
  const facts = [
    { label: "Meeting", value: `${prep.day_label} · ${start}–${end}` },
    { label: "Location", value: prep.location },
    { label: "Deal", value: prep.deal_name === headerRecord ? null : prep.deal_name },
    { label: "Client", value: prep.client_name },
    { label: "Phase", value: prep.phase },
    { label: "Attendees", value: attendees },
  ].flatMap(({ label, value }) => (value ? [{ label, value }] : []));
  return {
    facts,
    openHref: `/deals?deal=${encodeURIComponent(prep.deal_id)}`,
    docScope: { kind: "deal" as const, id: prep.deal_id },
  };
}

const STEP_DIRECTION_LABEL: Partial<Record<StepPurpose, string>> = { fulfill: "Action owed", follow_up: "Follow up" };

/** A move's record, read as its deal when it has one, and the resolved deal beside a contact's record. */
function recordFacts(move: Exclude<HomeMove, { kind: "quiet" | "prep" }>, headerRecord: string | null) {
  const item = move.kind === "item" ? move.item : null;
  if (item?.deal_id || move.kind === "date")
    return [{ label: "Deal", value: move.record === headerRecord ? null : move.record }];
  const deal = item?.display_deal?.name;
  return [
    { label: "Record", value: move.record === headerRecord ? null : move.record },
    { label: "Deal", value: deal === headerRecord ? null : deal },
  ];
}

export function moveFacts(
  move: Exclude<HomeMove, { kind: "quiet" | "prep" }>,
  today: string,
  headerRecord: string | null,
): RecordDetail["facts"][number][] {
  const item = move.kind === "item" ? move.item : null;
  const dates = move.kind === "date" ? move.date.day : item?.due_on;
  const when = dates ? moveDay(dates, today) : null;
  // A month-and-day due only repeats the date.
  const relative = move.due && !when?.startsWith(move.due) ? move.due : null;
  const why =
    item &&
    (snoozeLabel(item) || holdLabel(item) || item.waiting_reason || draftCardStatus(item) || item.presentation?.why);
  const facts: { label: string; value: string | null | undefined; late?: boolean }[] = [
    { label: move.contact ? "Why reach out" : "Why now", value: item?.taskWhy ?? (why === move.title ? null : why) },
    { label: "Next step", value: move.contact && item?.title !== move.title ? item?.title : null },
    { label: "Waiting", value: move.status === "hold" && item?.taskWhy && why !== item.taskWhy ? why : null },
    { label: "Purpose", value: item?.stepDirection && STEP_DIRECTION_LABEL[item.stepDirection.purpose] },
    ...recordFacts(move, headerRecord),
    {
      label: move.kind === "date" ? "Date" : "Due",
      // A typed step with no stated date stays in Today without claiming a due date.
      value: item?.stepDirection && !dates ? null : [when, relative].filter(Boolean).join(" · "),
      late: move.group === "Overdue",
    },
  ];
  return facts.flatMap(({ label, value, late }) =>
    value ? [{ label, value, ...(late && { tone: "danger" as const }) }] : [],
  );
}

export function rankedFacts({ kind, rank_reason, due_on }: RankedRow, today: string): RecordDetail["facts"][number][] {
  const facts = [
    { label: "Why now", value: rank_reason },
    { label: kind === "critical_date" ? "Date" : "Due", value: due_on && moveDay(due_on, today) },
  ];
  return facts.flatMap(({ label, value }) => (value ? [{ label, value }] : []));
}

export function moveDealId(move: HomeMove) {
  if (move.kind === "date") return move.date.dealId;
  if (move.kind === "ranked") return rankedDealId(move.rank);
  return move.kind === "item" ? (move.item.deal_id ?? move.item.display_deal?.id ?? null) : null;
}

export function glanceFacts({ stage, next, last }: DealGlance, title: string, today: string) {
  const facts: RecordDetail["facts"][number][] = [{ label: "Stage", value: stage }];
  if (next && next.text.trim().toLowerCase() !== title.trim().toLowerCase()) {
    const value = [next.text, next.due && moveDay(next.due, today)].filter(Boolean).join(" · ");
    facts.push({ label: "Next step", value });
  }
  if (last) {
    const value = lastContact(last.text, last.day, today, last.text ? "recorded" : null);
    facts.push({ label: "Last contact", value, clamp: true });
  }
  return facts;
}

export function moveRecord(
  move: HomeMove,
  today: string,
  headerRecord: string | null,
  routes: ItemRoutes,
  glance?: DealGlance,
) {
  if (move.kind === "quiet") return quietRecord(move, today);
  if (move.kind === "prep") return prepRecord(move.prep, headerRecord);
  const item = move.kind === "item" ? move.item : null;
  const exact = item && (item.knowledgeReviewUrl ?? routes.checklist(item) ?? routes.source(item));
  const dealId = moveDealId(move);
  const ranked = move.kind === "ranked" ? move.rank : null;
  const openHref = exact ?? ranked?.record.href ?? (dealId ? `/deals?deal=${encodeURIComponent(dealId)}` : undefined);
  const facts = ranked ? rankedFacts(ranked, today) : moveFacts(move, today, headerRecord);
  if (glance) facts.push(...glanceFacts(glance, item?.title ?? move.title, today));
  return {
    facts,
    ...(openHref && { openHref }),
    ...(dealId && { docScope: { kind: "deal" as const, id: dealId } }),
  };
}

export function focusedRecord(
  move: HomeMove,
  today: string,
  glance: DealGlance | undefined,
  objective: CardObjective | undefined,
  routes: ItemRoutes,
) {
  const record: Pick<RecordDetail, "facts" | "openHref"> & { docScope?: DocRecordScope } = moveRecord(
    move,
    today,
    move.record,
    routes,
    glance,
  );
  if (objective?.kind === "filing")
    return {
      facts: [],
      openHref: `/inbox/card/suggestion:${encodeURIComponent(objective.id)}?exact=1`,
    };
  if (move.kind === "item" && hasEngineReview(move.item)) {
    record.openHref ??= `/inbox/card/${encodeURIComponent(move.item.item_id)}`;
    if (objective?.kind === "draft") record.facts = [];
  }
  return record;
}
