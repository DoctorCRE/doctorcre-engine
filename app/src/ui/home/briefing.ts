import { centralToday } from "../central-time.ts";
import { formatClock } from "../primitives/formatters.ts";
import { type LeadMove, leadMove, moveDealFee, paneHeader, type QueueMove } from "./move-queue.ts";
import { type MeetingRow, nowLine } from "./today-lines.ts";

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
