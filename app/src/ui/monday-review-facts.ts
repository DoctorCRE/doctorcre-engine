import { decodeRecordInsight, type RecordInsight } from "../../../shared/record-insight.ts";

export type ReviewFacts = {
  since: {
    reviewedBefore: boolean;
    activities: number;
    phaseMoves: number;
    status: "changed" | "quiet" | null;
    highlights: string[];
  } | null;
  ball: string | null;
  blocker: { kind: "parked" | "held"; until: string | null; reason: string | null } | null;
  decision: string | null;
  handoff: { from: string | null; what: string; due: string | null } | null;
  insight?: RecordInsight;
};

type Labels = { person: (slug: string | null) => string; date: (day: string) => string | null };

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : null);
const count = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0);
const words = (value: string) => value.replaceAll("_", " ");

export function parseReviewFacts(row: Record<string, unknown>): ReviewFacts {
  const { since_review, blocker, next_decision, handoff } = row;
  const handoffWhat = record(handoff) ? text(handoff.what) : null;
  const insight = decodeRecordInsight(row.insight);
  return {
    since: record(since_review)
      ? {
          reviewedBefore: since_review.reviewed_before === true,
          activities: count(since_review.activities),
          phaseMoves: count(since_review.phase_moves),
          status: since_review.status === "changed" || since_review.status === "quiet" ? since_review.status : null,
          highlights: Array.isArray(since_review.highlights)
            ? since_review.highlights
                .filter((line): line is string => typeof line === "string" && line.trim().length > 0)
                .slice(0, 4)
            : [],
        }
      : null,
    ball: text(row.ball),
    blocker:
      record(blocker) && (blocker.kind === "parked" || blocker.kind === "held")
        ? { kind: blocker.kind, until: text(blocker.until), reason: text(blocker.reason) }
        : null,
    decision: record(next_decision) ? text(next_decision.kind) : null,
    handoff:
      record(handoff) && handoffWhat
        ? { from: text(handoff.from), what: handoffWhat, due: text(handoff.due_on) }
        : null,
    ...(insight && { insight }),
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function comparisonLine(since: NonNullable<ReviewFacts["since"]>) {
  const changes = [
    since.activities && plural(since.activities, "touch", "touches"),
    since.phaseMoves && plural(since.phaseMoves, "phase move", "phase moves"),
  ]
    .filter(Boolean)
    .join(", ");
  return since.status === "changed"
    ? `Changed: ${since.highlights.join(" · ") || changes || "Needs review"}`
    : `Since ${since.reviewedBefore ? "the last review" : "last Monday"}: ${changes || "no changes"}`;
}

export function reviewFactLines(facts: ReviewFacts, labels: Labels): string[] {
  const { since, ball, blocker, decision, handoff } = facts;
  const blocked =
    blocker?.kind === "held"
      ? `Held${blocker.until ? ` until ${labels.date(blocker.until) ?? blocker.until}` : ""}`
      : blocker && `Parked${blocker.reason ? `: ${words(blocker.reason)}` : ""}`;
  const due = handoff?.due && labels.date(handoff.due);
  return [
    since && comparisonLine(since),
    ball && `Ball: ${labels.person(ball)}`,
    blocked && `Blocker: ${blocked}`,
    decision && `Decision waiting: ${words(decision)}`,
    handoff && `Handed over by ${labels.person(handoff.from)}: ${handoff.what}${due ? ` · Due ${due}` : ""}`,
  ].filter((line): line is string => typeof line === "string" && line !== "");
}
