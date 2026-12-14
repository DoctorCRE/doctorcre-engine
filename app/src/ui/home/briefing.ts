import { centralToday } from "../central-time.ts";
import { formatClock } from "../primitives/formatters.ts";
import { draftReference } from "./engine-review.ts";
import { type LeadMove, leadMove, moveDealFee, paneHeader, type QueueMove } from "./move-queue.ts";
import { tileOf } from "./sections.tsx";
import { type MeetingRow, nowLine } from "./today-lines.ts";

export const wholeDollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

type Stakes = {
  estimatedFee: number;
  dealCount: number;
  overdueCount: number;
};

export function stakesInPlay(moves: readonly QueueMove[] | undefined): Stakes | null {
  if (!moves) return null;
  const deals = new Map<string, number>();
  let overdueCount = 0;
  for (const move of moves) {
    if (move.group === "Overdue") overdueCount++;
    if (move.group !== "Today") continue;
    const stake = moveDealFee(move);
    if (stake && !deals.has(stake.dealId)) deals.set(stake.dealId, Math.round(Number(stake.estimatedFee) * 100));
  }
  let totalCents = 0;
  for (const feeCents of deals.values()) totalCents += feeCents;
  return { estimatedFee: totalCents / 100, dealCount: deals.size, overdueCount };
}

function leadReason({ move, reason }: LeadMove): string {
  switch (reason.kind) {
    case "overdue":
      return `${reason.days} day${reason.days === 1 ? "" : "s"} late`;
    case "prep":
      return `${formatClock(new Date(reason.start))} prep`;
    case "date":
      return "confirmed date today";
    case "fee":
      return move.group === "This week" ? "largest fee this week" : "largest fee today";
    case "queue":
      return "first in the queue";
  }
}

export function docsRead(
  moves: readonly QueueMove[] | undefined,
  today: string,
  now: number,
  meetings: readonly MeetingRow[] = [],
): string | null {
  if (!moves) return null;
  const sentences: string[] = [];
  if (moves.length) sentences.push(`${moves.length} move${moves.length === 1 ? "" : "s"}.`);
  const lead = leadMove(moves, today);
  if (lead) {
    const name = paneHeader(lead.move) ?? lead.move.title;
    sentences.push(`Start with ${name}: ${leadReason(lead)}.`);
  }
  const next = meetings[nowLine(meetings, now)]?.meeting;
  if (next && !(lead?.reason.kind === "prep" && Date.parse(lead.reason.start) === Date.parse(next.start))) {
    const start = new Date(next.start);
    const when = centralToday(start) === today ? "" : "tomorrow at ";
    sentences.push(`Next meeting ${when}${formatClock(start)}.`);
  }
  return sentences.join(" ") || null;
}

type DocWork = "draft" | "prep" | "in motion";

/** What Doc already did for a move: a reply it drafted, one it is sending, or a meeting brief it built. */
export function docWork(move: QueueMove): DocWork | null {
  if (move.kind === "prep") return "prep";
  if (move.kind !== "item") return null;
  const draft = draftReference(move.item);
  if (!draft) return null;
  if (tileOf(move.item) === "waiting") return "in motion";
  if (draft.status && draft.status !== "pending") return null;
  return draft.failureReason ? null : "draft";
}

const counted = (count: number, one: string, many = `${one}s`) =>
  count ? `${count} ${count === 1 ? one : many}` : null;

/** The work Doc prepared in the loaded queue, so Joe sees what is ready before what needs his call. */
export function docActivity(moves: readonly QueueMove[] | undefined): string | null {
  if (!moves) return null;
  const work = moves.map(docWork);
  const parts = [
    counted(work.filter((kind) => kind === "draft").length, "draft"),
    counted(work.filter((kind) => kind === "prep").length, "prep"),
    counted(work.filter((kind) => kind === "in motion").length, "in motion", "in motion"),
  ].filter(Boolean);
  return parts.length ? `Doc prepared · ${parts.join(" · ")}` : null;
}

const docLines: Record<DocWork, string> = {
  draft: "Doc drafted this reply. Check it, then send.",
  prep: "Doc built this meeting brief.",
  "in motion": "Doc's reply is already in motion.",
};

/** Doc's take on the open move, from what Doc did for it and why it leads the queue. */
export function docsTake(
  move: QueueMove,
  moves: readonly QueueMove[],
  today: string,
  nextStep?: string | null,
): string | null {
  const work = docWork(move);
  const lead = leadMove(moves, today);
  const isLead = lead?.move.id === move.id;
  if (!work && isLead && move.kind === "item") {
    const trimmed = nextStep?.trim();
    if (trimmed && trimmed.toLowerCase() !== move.title.trim().toLowerCase()) {
      const step = trimmed.charAt(0).toLowerCase() + trimmed.slice(1).replace(/\.$/, "");
      return `Clear this first so you can ${step}, or ask Doc to draft it.`;
    }
    return "Clear this first to keep the deal moving, or ask Doc below to draft an update.";
  }
  const sentences = [work && docLines[work], isLead && lead && `Start here: ${leadReason(lead)}.`].filter(Boolean);
  return sentences.join(" ") || null;
}
