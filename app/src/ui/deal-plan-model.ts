import { criticalDateDisplayLabel } from "../../../shared/calendar.ts";
import type {
  TimelineGroup,
  TimelineLink,
  TimelinePartner,
  TimelinePhase,
  TimelinePhaseBar,
  TimelineRow,
} from "./timeline.tsx";
import { dayOf, shortDate, yearOf } from "./timeline-scale.ts";

export const PHASES = {
  pending: "Prospects",
  research: "Research",
  site_selection: "Site Selection",
  negotiation: "Negotiating",
  legal: "Legal",
  due_diligence: "Due Diligence",
  closing: "Closing",
  closed: "Closed",
} satisfies Record<TimelinePhase, string>;

type PhaseSpan = { phase: TimelinePhase; to_on: string | null; expected_to_on: string | null } & (
  | { from_on: string; expected_from_on: null }
  | { from_on: null; expected_from_on: string | null }
);
export type ProofRecord = { source_kind: string; source_id: string; occurred_on: string | null };
export type EvidenceItem = ProofRecord & {
  detail: string;
  workflow_id?: string;
  version?: number;
  completed?: boolean;
};
type SettledStep = { todo_key: string } & (
  | { state: "open" }
  | { state: "partner_skipped"; by: string | null; skip_reason: string | null }
  | { state: "partner_checked"; by: string | null }
  | { state: "mail_reported" }
  | { state: "proved_on_day" | "proved_day_unknown"; source: ProofRecord; corroborating: ProofRecord[] }
  | { state: "conflict"; sources: ProofRecord[] }
);

export type PlanPart = {
  id: string;
  label: string;
  state: "recorded" | "covered" | "skipped" | "open";
  on: string | null;
};
type Todo = {
  kind: "todo";
  id: string;
  phase: TimelinePhase;
  label: string;
  typical_days: number | null;
  settlement?: SettledStep;
  parts?: PlanPart[];
} & (
  | { state: "finished"; from_on: string | null; to_on: string | null }
  | { state: "current"; from_on: string | null; expected_to_on: string | null; day: number | null }
  | { state: "expected"; expected_from_on: string | null; expected_to_on: string | null }
  | { state: "skipped"; skip_reason: string | null }
  | { state: "undated" | "not_recorded" }
);
type Step = {
  kind: "step";
  id: string;
  phase: TimelinePhase | null;
  owner: string | null;
  from_on: string;
  to_on: string | null;
  label?: string;
  change_id?: number | null;
} & ({ state: "open" | "late"; done_on: null } | { state: "done"; done_on: string | null });
type CriticalDate = {
  kind: "critical_date";
  id: string;
  phase: TimelinePhase | null;
  label: string;
  on: string;
  status: "proposed" | "open" | "cleared";
  review_reason?: "overdue" | "superseded" | "conflict";
  source_reference?: string;
  note?: string;
  at_risk: boolean;
};
type PlanRow = Todo | Step | CriticalDate;
type Arrow = { from: string; to: string; at_risk: boolean };

type ForecastGap =
  | { reason: "kind_not_recorded" }
  | { reason: "no_typical_lengths" }
  | { reason: "missing_todo_length"; todo_key: string; label: string };

export interface Plan {
  sections_on_open?: import("../../../shared/deals.ts").PlanSectionOnOpen[];
  intake_prep?: import("../../../shared/deals.ts").PlanIntakePrep;
  phases: PhaseSpan[];
  rows: PlanRow[];
  arrows: Arrow[];
  expected_signing_on: string | null;
  stale: { phase: TimelinePhase; days: number } | null;
  forecast_gap?: ForecastGap | null;
  own_dates?: Record<string, string>;
  base_version?: number;
}
export interface DealTimeline {
  id: string;
  phase: TimelinePhase;
  owner: string;
  name: string;
  short_name?: string | null;
  attention?: { reason: string } | null;
  timeline: Omit<Plan, "phases" | "forecast_gap"> & {
    phase_spans: PhaseSpan[];
    at_risk_count: number;
    dates: CriticalDate[];
    signing_recorded?: boolean;
  };
}
export function forecastGapNotice({ stale, forecast_gap }: Pick<Plan, "stale" | "forecast_gap">): string {
  if (stale || !forecast_gap) return "";
  switch (forecast_gap.reason) {
    case "kind_not_recorded":
      return "Deal kind isn't recorded. Expected dates need a deal kind.";
    case "no_typical_lengths":
      return "No typical lengths for this deal kind.";
    case "missing_todo_length":
      return `Expected dates stop at ${forecast_gap.label}. No typical length is recorded.`;
  }
}

export type SourceStep = { id: string; description: string; display_title?: string; change_id: number | null };

export const partner = (slug: string | null): TimelinePartner | undefined =>
  slug === "joe" ? "Joe" : slug === "dell" ? "Dell" : undefined;
export const dayText = (day: string, today: string) => shortDate(dayOf(day), yearOf(dayOf(today)));
export const dateAfter = (day: string, offset: number) =>
  new Date((dayOf(day) + offset) * 86400000).toISOString().slice(0, 10);

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** Record text can carry internal ids, such as "Proposal <uuid>"; a partner never needs to read them. */
export function plainText(text: string | null | undefined, limit = 160): string {
  const cleaned = (text ?? "")
    .replace(new RegExp(`\\b(?:proposal|step|deal)\\s+${UUID}`, "gi"), "")
    .replace(new RegExp(UUID, "gi"), "")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:])/g, "$1")
    .trim();
  return cleaned.length > limit ? `${cleaned.slice(0, limit - 1).trimEnd()}…` : cleaned;
}

export function resultLine(item: unknown): string | null {
  if (!item || typeof item !== "object") return null;
  if ("result_summary" in item && typeof item.result_summary === "string" && item.result_summary.trim())
    return plainText(item.result_summary, Infinity);
  if (!("evidence_items" in item) || !Array.isArray(item.evidence_items)) return null;
  const entries: readonly unknown[] = item.evidence_items;
  let newest: { detail: string; day: string } | undefined;
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || !("detail" in entry) || typeof entry.detail !== "string") continue;
    if ("source_kind" in entry && entry.source_kind === "workflow_email") continue;
    const day = "occurred_on" in entry && typeof entry.occurred_on === "string" ? entry.occurred_on : "";
    if (!newest || day > newest.day) newest = { detail: entry.detail, day };
  }
  return newest?.detail ?? null;
}

const proofKinds = new Map([
  ["workflow_email", "Filed email"],
  ["call_report", "Call report"],
  ["current_lease", "Current lease"],
  ["commission_payment", "Commission payment"],
  ["tour_plan", "Tour route"],
  ["tour_activity", "Completed tour"],
  ["introduction", "Confirmed introduction"],
  ["offer_round", "Accepted offer round"],
  ["signed_agreement", "Signed ETL"],
]);

export function partStatus({ state, on }: PlanPart, today: string) {
  switch (state) {
    case "recorded":
      return on ? `Done · ${dayText(on, today)}` : "Done";
    case "covered":
      return "Covered";
    case "skipped":
      return "Skipped";
    case "open":
      return "Open";
  }
}

export function proofRecordLabel({ source_kind, source_id, occurred_on }: ProofRecord, today: string) {
  const kind =
    source_kind === "deal_invoice"
      ? source_id.startsWith("imported:")
        ? "Imported invoice date"
        : "Installment invoice"
      : (proofKinds.get(source_kind) ?? "Deal record");
  return `${kind} · ${occurred_on ? dayText(occurred_on, today) : "No date recorded"}`;
}

function todoCaption(settlement: SettledStep | undefined, date?: string) {
  switch (settlement?.state) {
    case "conflict":
      return "Proof conflict";
    case "proved_on_day":
      return date ? `Proved · ${date}` : "Proved";
    case "proved_day_unknown":
      return "Proved · No date";
    case "mail_reported":
      return date ? `Reported by email · ${date}` : "Reported by email";
    case "partner_checked":
      return date ? `Checked · ${date}` : "Checked";
    case "partner_skipped":
      return "Skipped";
    default:
      return date;
  }
}

function todoComplete(row: Todo) {
  switch (row.settlement?.state) {
    case "partner_checked":
    case "mail_reported":
    case "proved_on_day":
    case "proved_day_unknown":
      return true;
    case "partner_skipped":
    case "conflict":
      return false;
    default:
      return row.state === "finished";
  }
}

const isTour = (row: Todo) =>
  /^(?:tour|tours|tour notes|tours and tour notes)$/i.test(
    row.settlement?.todo_key?.replaceAll("_", " ") ?? row.id.replaceAll("_", " "),
  ) || /^tours?(?: and tour notes)?$/i.test(row.label);

function preparation(row: Todo) {
  const key = row.settlement?.todo_key ?? row.id;
  const words = key.replace(/[_-]/g, " ");
  const tourPrep = /^(?:pick|select|preview|map|plan|confirm|schedule)\b.*\btour\b/i;
  if (tourPrep.test(words) || tourPrep.test(row.label)) return "tour";
  if (key === "offer_strategy") return "offer";
  const prep = /\b(?:prep|preparation|prework)\b|^prepare\b/i;
  if (prep.test(words) || prep.test(row.label)) return "prep";
  return null;
}

// Arrows omit steps without dates. The phase's workflow order still places preparation before its milestone.
export function prerequisiteParents(todos: readonly Todo[]) {
  const parents = new Map<string, Todo>();
  let milestone: Todo | undefined;
  for (const row of [...todos].reverse()) {
    const prep = preparation(row);
    if (!prep) {
      milestone = row;
    } else if (
      milestone?.phase === row.phase &&
      (prep === "prep" || (prep === "tour" ? isTour(milestone) : milestone.id === "loi_submission"))
    ) {
      parents.set(row.id, milestone);
    }
  }
  return parents;
}

export function rowsUnderMilestones(rows: readonly TimelineRow[]) {
  const visible = new Set(rows.map((row) => row.id));
  const children = new Map<string, TimelineRow[]>();
  const milestones: TimelineRow[] = [];
  for (const row of rows) {
    if (row.kind === "todo" && row.parentId) {
      if (visible.has(row.parentId)) {
        const siblings = children.get(row.parentId) ?? [];
        siblings.push(row);
        children.set(row.parentId, siblings);
      } else {
        const { parentId, ...standalone } = row;
        milestones.push(standalone);
      }
    } else {
      milestones.push(row);
    }
  }
  return milestones.flatMap((row) => [row, ...(children.get(row.id) ?? [])]);
}

/** A saved note says why a date matters; one that only repeats the date's name adds nothing. */
export function criticalDateNote(row: CriticalDate): string | null {
  const note = row.note?.trim();
  const words = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();
  return note && words(note) !== words(criticalDateDisplayLabel(row.label)) ? note : null;
}

export function chartRow(
  row: PlanRow,
  phase: TimelinePhase,
  today: string,
  steps: Map<string, SourceStep>,
  risk: Set<string>,
  parent?: Todo,
): TimelineRow | null {
  if (row.kind === "critical_date")
    return {
      kind: "date",
      id: row.id,
      name: criticalDateDisplayLabel(row.label),
      phase,
      day: row.on,
      state: row.status === "proposed" ? "proposed" : "confirmed",
      atRisk: row.at_risk,
      when: dayText(row.on, today),
      detail: row.status === "cleared" ? "Done" : row.review_reason ? "Review" : row.source_reference,
    };
  if (row.kind === "step") {
    const owner = partner(row.owner);
    if (!owner) return null;
    const step = steps.get(row.id);
    const base = {
      kind: "step" as const,
      id: row.id,
      name: step?.display_title || row.label || step?.description || "Next step",
      phase,
      owner,
      start: row.from_on,
    };
    if (row.state === "done") {
      const end = row.done_on || row.to_on;
      if (end) return { ...base, state: "done", end, when: `Done ${dayText(end, today)}` };
    }
    return row.to_on
      ? { ...base, state: "open", due: row.to_on, when: dayText(row.to_on, today) }
      : { ...base, state: "undated" };
  }
  const caption = todoCaption(row.settlement);
  const base = {
    kind: "todo" as const,
    id: row.id,
    name: row.label,
    phase,
    ...(parent && { parentId: parent.id }),
    ...(caption && { when: caption }),
    ...(row.settlement?.state === "conflict" && { proofConflict: true }),
  };
  if (row.state === "skipped") return { ...base, state: "unrecorded", when: "Skipped" };
  if (row.state === "finished" && row.to_on)
    return {
      ...base,
      state: "done",
      start: row.from_on ?? row.to_on,
      end: row.to_on,
      when: todoCaption(row.settlement, dayText(row.to_on, today)),
    };
  if (todoComplete(row)) return { ...base, state: "checked", when: caption ?? "Checked" };
  if (parent && todoComplete(parent) && (!row.settlement || row.settlement.state === "open")) {
    return { ...base, state: "checked", when: "Checked", note: `Included with ${parent.label}` };
  }
  if (row.state === "current" && row.from_on) {
    return {
      ...base,
      state: "current",
      start: row.from_on,
      end: row.expected_to_on ?? today,
      progress: row.day && row.typical_days ? `day ${row.day} of ${row.typical_days}` : undefined,
      when: todoCaption(row.settlement, row.expected_to_on ? `Est. ${dayText(row.expected_to_on, today)}` : undefined),
      atRisk: risk.has(row.id),
    };
  }
  if (row.state === "expected" && row.expected_to_on)
    return {
      ...base,
      state: "expected",
      start: row.expected_from_on ?? row.expected_to_on,
      end: row.expected_to_on,
      when: todoCaption(row.settlement, `Est. ${dayText(row.expected_to_on, today)}`),
      length: row.typical_days ? `${row.typical_days}d` : undefined,
      atRisk: risk.has(row.id),
    };
  return { ...base, state: row.state === "finished" || row.state === "not_recorded" ? "unrecorded" : "waiting" };
}

export function phaseBar(span: PhaseSpan, today: string, recorded: boolean): TimelinePhaseBar | undefined {
  const start = span.from_on ?? (recorded ? null : span.expected_from_on);
  if (!start) return undefined;
  return {
    phase: span.phase,
    start,
    end: span.to_on ?? (!recorded && span.expected_to_on ? span.expected_to_on : today),
  };
}

export function chartLinks(arrows: Arrow[], rows: PlanRow[]): TimelineLink[] {
  const dates = new Set(rows.filter((row) => row.kind === "critical_date").map((row) => row.id));
  return arrows.map(({ from, to, at_risk }) =>
    dates.has(to) ? { kind: "deadline", from, to, atRisk: at_risk } : { kind: "workflow", from, to },
  );
}

// Two recorded items are history, so a link from the later back to one that ended before it would only loop back on itself.
export function forwardLinks(links: TimelineLink[], rows: ReadonlyMap<string, TimelineRow>) {
  const done = (id: string) => {
    const row = rows.get(id);
    return row && row.kind !== "date" && row.state === "done" ? row : undefined;
  };
  return links.filter((link) => {
    const [from, to] = [done(link.from), done(link.to)];
    return !(from && to && to.end < from.start);
  });
}

export function rowDay(row: TimelineRow) {
  if (row.kind === "date") return row.day;
  if ("end" in row) return row.end;
  return "due" in row ? row.due : null;
}

const barsOf = (group: TimelineGroup) => group.bars ?? (group.bar ? [group.bar] : []);

/**
 * The chart's first and last day. With a horizon, a critical date more than that many days past the work
 * stays off the scale: a lease end years out would otherwise stretch the chart across empty years.
 */
export function range(groups: TimelineGroup[], today: string, horizon?: number, revealedDay?: string) {
  const from = [dateAfter(today, -21)];
  const to: string[] = [];
  const dates: string[] = [];
  for (const group of groups) {
    for (const bar of barsOf(group)) {
      from.push(bar.start);
      to.push(bar.end);
    }
    if (group.signing) to.push(group.signing.day);
    for (const row of group.rows) {
      if ("start" in row) from.push(row.start);
      const day = rowDay(row);
      if (!day) continue;
      from.push(day);
      if (horizon !== undefined && row.kind === "date") dates.push(day);
      else to.push(day);
    }
  }
  to.sort();
  // The horizon counts from the last work, not from the room the chart keeps after today.
  const limit = horizon === undefined ? null : dateAfter(to.at(-1) ?? today, horizon);
  to.push(dateAfter(today, 100), ...dates.filter((day) => limit === null || day <= limit));
  if (revealedDay) {
    from.push(revealedDay);
    to.push(revealedDay);
  }
  from.sort();
  to.sort();
  // A deal's own chart leaves room after its last mark for that mark's name.
  return { from: from[0] ?? today, to: dateAfter(to.at(-1) ?? today, horizon === undefined ? 15 : 45) };
}

/** The days the deal's phases and work cover, without its critical dates, so the chart can open on them. */
export function workSpan(groups: TimelineGroup[]) {
  const days = groups.flatMap((group) => [
    ...barsOf(group).flatMap((bar) => [bar.start, bar.end]),
    ...group.rows.flatMap((row) => (row.kind === "date" ? [] : ["start" in row ? row.start : null, rowDay(row)])),
  ]);
  const known = days.filter((day): day is string => day !== null).sort();
  const [from, to] = [known[0], known.at(-1)];
  return from && to ? { from, to } : undefined;
}

export function previewPlanDates(plan: Plan, change: { id: string; day: string }): Plan {
  const rows = new Map(plan.rows.map((row) => [row.id, row] as const));
  const original = rows.get(change.id);
  if (original?.kind !== "todo" || original.state !== "expected" || !original.expected_from_on) return plan;

  const next = new Map(
    plan.arrows.filter((arrow) => rows.get(arrow.to)?.kind === "todo").map(({ from, to }) => [from, to]),
  );
  const updated = new Map<string, PlanRow>();
  const phaseEnds = new Map<TimelinePhase, string>();
  let edge = original.expected_from_on;
  let successor: string | undefined = change.id;
  for (const row of plan.rows) {
    if (row.id !== successor) continue;
    const { id } = row;
    successor = next.get(id);
    if (row.kind !== "todo") break;
    if (row.state === "finished") continue;
    if (row.state !== "expected" || !row.expected_from_on || !row.expected_to_on || row.typical_days == null) break;
    const target = id === change.id ? change.day : (plan.own_dates?.[id] ?? dateAfter(edge, row.typical_days));
    const end = dateAfter(edge, Math.max(0, dayOf(target) - dayOf(edge)));
    updated.set(id, { ...row, expected_from_on: edge, expected_to_on: end });
    edge = end;
    phaseEnds.set(row.phase, end);
  }

  const arrows = plan.arrows.map((arrow) => {
    const todo = updated.get(arrow.from);
    const date = rows.get(arrow.to);
    if (todo?.kind !== "todo" || todo.state !== "expected" || !todo.expected_to_on || date?.kind !== "critical_date")
      return arrow;
    const at_risk = date.status !== "cleared" && todo.expected_to_on > date.on;
    updated.set(date.id, { ...date, at_risk });
    return { ...arrow, at_risk };
  });

  let previousEnd: string | null = null;
  const phases = plan.phases.map((span) => {
    const end = phaseEnds.get(span.phase);
    if (previousEnd === null && !end) return span;
    const expected_from_on = span.expected_from_on && (previousEnd ?? span.expected_from_on);
    const expected_to_on =
      span.expected_to_on &&
      (end ?? (span.expected_to_on === span.expected_from_on ? expected_from_on : span.expected_to_on));
    previousEnd = expected_to_on;
    return span.from_on === null ? { ...span, expected_from_on, expected_to_on } : { ...span, expected_to_on };
  });
  const signing = updated.get("executed_lease");
  return {
    ...plan,
    rows: plan.rows.map((row) => updated.get(row.id) ?? row),
    phases,
    arrows,
    expected_signing_on:
      signing?.kind === "todo" && signing.state === "expected" ? signing.expected_to_on : plan.expected_signing_on,
  };
}
