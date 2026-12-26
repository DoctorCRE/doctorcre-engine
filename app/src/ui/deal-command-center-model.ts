import { criticalDateDisplayLabel } from "../../../shared/calendar.ts";
import type { NextDealTimeline } from "../../../shared/deals.ts";
import { decodeRecordInsight, publicInsightUrl, type RecordInsight } from "../../../shared/record-insight.ts";
import { dealPeople, type PeopleDeal } from "./deal-overview-side.ts";
import {
  chartRow,
  criticalDateNote,
  dayText,
  type EvidenceItem,
  PHASES,
  type Plan,
  partner,
  plainText,
  prerequisiteParents,
  proofRecordLabel,
  resultLine,
} from "./deal-plan-model.ts";
import {
  activitySender,
  dealActivityContacts,
  emailActivity,
  emailTopic,
  isEmailActivity,
  recentDay,
} from "./plain-activity.ts";
import { repeatMark } from "./repeat-cadence.ts";
import type { TimelinePhase } from "./timeline.tsx";
import { dayOf } from "./timeline-scale.ts";

const TRACK = ["research", "site_selection", "negotiation", "legal", "due_diligence", "closing"] as const;
const PROSPECT_TRACK = ["pending", ...TRACK] as const;
const PAST_NEGOTIATION = new Set<string>(["legal", "due_diligence", "closing"]);
export type TrackPhase = (typeof PROSPECT_TRACK)[number];
type DealLifecycle = "active" | "closed" | "lost";

function dealLifecycle(deal: Pick<CommandCenterInput["deal"], "phase" | "outcome">): DealLifecycle {
  if (deal.phase !== "closed") return "active";
  return deal.outcome === "lost" ? "lost" : "closed";
}

type PlanRow = Plan["rows"][number];
type TodoRow = Extract<PlanRow, { kind: "todo" }>;
type StepRow = Extract<PlanRow, { kind: "step" }>;
type OfferStatus = "unknown" | "open" | "countered" | "accepted" | "rejected" | "withdrawn" | "superseded";

type DealFacts = Pick<NextDealTimeline, "before_deal" | "radar_matches"> & {
  insight?: unknown;
  vitals?: {
    target_size_min_sf: number | null;
    target_size_max_sf: number | null;
    target_move_in_on: string | null;
    estimated_fee: number | null;
  };
  deal_summary?: DealSummaryBrief | null;
};

export type DealInsightEvidence = { section: "radar" | "research"; sourceId: string; anchor: string };

function matchingResearchRow(
  insight: RecordInsight,
  research: NonNullable<DealFacts["before_deal"]>["research"] | undefined,
) {
  if (!research?.length) return undefined;
  const direct = research.find(({ id }) => id === insight.source_id);
  if (direct) return direct;
  if (insight.kind !== "public_research" || !("radar_item_id" in insight.evidence)) return undefined;
  const insightUrl = publicInsightUrl(insight.evidence.source_url);
  if (!insightUrl) return undefined;
  const { radar_item_id: radarItemId } = insight.evidence;
  return (
    research.find((row) => row.radar_item_id === radarItemId && publicInsightUrl(row.source_url) === insightUrl) ??
    research.find((row) => row.radar_item_id === undefined && publicInsightUrl(row.source_url) === insightUrl)
  );
}

function dealInsightEvidence(
  insight: RecordInsight,
  beforeDeal: DealFacts["before_deal"],
  radarMatches: DealFacts["radar_matches"],
): DealInsightEvidence | undefined {
  if (radarMatches?.some(({ id }) => id === insight.source_id)) {
    return {
      section: "radar",
      sourceId: insight.source_id,
      anchor: `deal-evidence-radar-${insight.source_id}`,
    };
  }
  const researchRow = matchingResearchRow(insight, beforeDeal?.research);
  if (researchRow) {
    return {
      section: "research",
      sourceId: researchRow.id,
      anchor: `deal-evidence-research-${researchRow.id}`,
    };
  }
}

function dealInsight(input: CommandCenterInput) {
  const insight = decodeRecordInsight(input.deal.insight ?? input.insight);
  if (!insight) return {};
  const insightEvidence = dealInsightEvidence(
    insight,
    input.deal.before_deal ?? input.before_deal,
    input.deal.radar_matches ?? input.radar_matches,
  );
  return { insight, ...(insightEvidence && { insightEvidence }) };
}

/** The Engine's short status brief for a deal; older reads omit the shorthand lines and the latest touchpoint stands in. */
type DealSummaryBrief = {
  waiting_on: { role: string; name: string; reason: string | null } | null;
  open_issues: string[];
  updated_at: string;
  last_note?: string | null;
  context_line?: string | null;
};

/** Who wrote a deal note: a partner, an import of old AI notes, or the system itself. */
type NoteOrigin = "partner" | "ai_import" | "system";
type WorkflowItem = {
  id: string;
  position?: number | null;
  result_summary?: string | null;
  evidence_items?: readonly EvidenceItem[];
};

/**
 * The Deal Detail read fields the Command Center shows; every one is optional so an older read still renders.
 * The live client nests the read's deal fields under `deal`, so client channels, vitals and the summary are read from either level.
 */
export type CommandCenterInput = DealFacts & {
  commission?: NextDealTimeline["commission"];
  commission_split?: NextDealTimeline["commission_split"];
  today: string;
  deal: PeopleDeal &
    DealFacts & {
      id: string;
      name: string;
      phase: string | null;
      outcome?: "won" | "lost" | null;
    };
  plan?: Plan | null;
  checklist?: {
    workflow?: { state?: string | null } | null;
    phases?: readonly { items?: readonly WorkflowItem[] }[];
  } | null;
  next_actions?: readonly {
    id: string | null;
    description?: string | null | undefined;
    title?: string | null | undefined;
    display_title?: string | null | undefined;
    display_instruction?: string | null | undefined;
    owner?: string | null | undefined;
    due_on?: string | null | undefined;
    status?: string | null | undefined;
    repeat_cadence?: string | null | undefined;
  }[];
  /** Whether this partner can save on the deal, such as marking a step done. */
  can_save?: boolean;
  /** How many suggested steps wait for a decision. */
  suggested?: number;
  proposal_ball_holders?: readonly { display_name: string; proposal_id?: string }[];
  proposal_titles?: Readonly<Record<string, string>>;
  unanswered_email?: { activity_id: string; happened_at: string; draft_id: string | null } | null;
  participants?: readonly {
    role: string;
    /** A role recorded before its party was named has no name yet. */
    name?: string | null;
    party_id?: string;
    actor?: string | null;
    phone?: string | null;
    email?: string | null;
  }[];
  correspondence?: readonly (
    | {
        kind: "email";
        activity_id: string;
        happened_at: string;
        sender?: string | null;
        sender_name?: string | null;
        subject?: string | null;
        summary?: string | null;
      }
    | { kind: "meeting"; activity_id: string; happened_at: string; title: string | null }
  )[];
  thread?: readonly { text: string | null; created_at: string | null; origin?: NoteOrigin | null }[];
  activities?: readonly {
    id?: string | null;
    kind?: string | null;
    summary: string | null;
    occurred_at: string | null;
  }[];
  properties?: readonly {
    id: string;
    name: string | null;
    address: string;
    toured?: boolean;
    toured_at?: string | null;
  }[];
  offers?: readonly {
    id: string;
    property_id: string | null;
    round: number;
    status: OfferStatus;
    offered_at: string | null;
    rent_per_sf_yr: number | null;
    term_months: number | null;
    ti_per_sf: number | null;
    free_rent_months: number | null;
  }[];
  client_phone?: string | null;
  client_email?: string | null;
  /** The step a Home link opens the deal on, which stays on screen even past each list's few rows. */
  focus_step?: string | null;
  /** Whether the deal can be parked or revived here; an ended deal can be neither. */
  can_park?: boolean;
  /** The signed-in partner, such as "joe". */
  viewer?: string | null;
};

export type StepTarget = { kind: "step" | "todo"; id: string };
export type StepView = {
  id: string;
  title: string;
  target: StepTarget | null;
  card?: string;
  result?: string;
  owner: string | null;
  due: string | null;
  dueSoon: boolean;
  /** Its due day has passed while it is still open. */
  overdue: boolean;
  /** "Repeats · Every week" for a repeating step. */
  repeat: string | null;
  proof: string | null;
  nextMove: string | null;
  skipReason: string | null;
};
export type PhaseView = {
  key: TrackPhase;
  name: string;
  state: "done" | "active" | "upcoming" | "ended";
  meta: string;
  todoProgress: { done: number; total: number };
  /** Open next steps listed beside the to-dos, so the list agrees with the to-do count. */
  openSteps: number;
  done: StepView[];
  /** Names the finished next steps beside the to-dos, so it agrees with the to-do count. */
  doneLabel: string;
  active: StepView | null;
  upcoming: StepView[];
  /** Every open step after the lead, for the full step list; `upcoming` is the few that fit the page. */
  open: StepView[];
  more: number;
  skipped: StepView[];
  startsAfter: string | null;
};
type CriticalDateView = {
  id: string;
  label: string;
  when: string;
  relative: string;
  urgency: "soon" | null;
  note: string | null;
};
type VitalView = { label: string; value: string };
type PropertyCard = {
  id: string;
  propertyId: string | null;
  name: string;
  place: string | null;
  tag: { kind: "accepted" | "active" | "listed" | "passed"; text: string };
  rent: string | null;
  terms: [label: string, value: string][];
  toured: string | null;
};
export type ContactView = ReturnType<typeof dealPeople>[number];
type TouchpointView = { kind: "email" | "meeting" | "note" | "activity"; text: string; source: string };
type WaitingView = { name: string; role: string; reason: string | null };
type UnansweredView = {
  days: number;
  activityId: string;
  draftId: string | null;
  from: string | null;
  subject: string | null;
  summary: string | null;
};
export type StandAction = { kind: "proposal" | "step"; id: string };
type BallView = { name: string; title: string; action: StandAction };
type NextStepLine = { title: string; who: string | null; overdue: boolean; soon: boolean };
type IssueView = { text: string; overdue: boolean };
export type AskDocSkill = "compare_lois" | "client_website";
type AskDocChip = { label: string; prompt: string; skill?: AskDocSkill };
export type CommandCenter = {
  dealName: string;
  dealState: DealLifecycle;
  phases: PhaseView[];
  /** A finished step a Home link opens the deal on. */
  completedStep: StepView | null;
  currentPhase: TrackPhase;
  /** The phase tab the deal opens on: the focused step's phase, else the current phase. */
  openPhase: TrackPhase;
  stand: {
    /** Null when the selected Playbook already shows the open steps. */
    nextSteps: NextStepLine[] | null;
    /** The latest note or movement in one short line. */
    lastNote: string | null;
    /** One short line of context, only when the Engine has one. */
    context: string | null;
    insight?: RecordInsight;
    insightEvidence?: DealInsightEvidence;
    waitingOn: WaitingView | null;
    openIssues: IssueView[];
    updated: string | null;
    vitals: VitalView[];
    waitingAction: StandAction | null;
    ballInCourt: BallView[];
    unanswered: UnansweredView | null;
    dates: CriticalDateView[];
    suggested: number;
  };
  canSave: boolean;
  canPark: boolean;
  properties: { cards: PropertyCard[]; summary: string; canCompare: boolean };
  contacts: ContactView[];
  touchpoints: TouchpointView[];
  /** Imported and system notes left out of the touchpoints; Activity still lists them. */
  hiddenNotes: number;
  askDoc: AskDocChip[];
  /** A question for Doc that fits where the deal stands, typed into the Ask Doc box for the partner to send or change. */
  askPrompt: string;
};

const UPCOMING_SHOWN = 2;
const NEXT_STEPS_SHOWN = 3;
const TOUCHPOINTS_SHOWN = 3;
const DATES_SHOWN = 2;
const SOON_DAYS = 7;
const DUE_SOON_DAYS = 3;
const ISSUES_SHOWN = 3;

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1).replaceAll("_", " ");
const personName = (slug: string | null | undefined) => (slug ? (partner(slug) ?? capitalized(slug)) : null);
const isTrackPhase = (phase: string | null): phase is (typeof TRACK)[number] => TRACK.some((key) => key === phase);
const isTimelinePhase = (phase: string | null): phase is TimelinePhase =>
  phase !== null && Object.hasOwn(PHASES, phase);
const stageName = (phase: string | null) => (isTimelinePhase(phase) ? PHASES[phase] : null);
const daysUntil = (day: string, today: string) => dayOf(day) - dayOf(today);
const plural = (count: number, word: string, many = `${word}s`) => `${count} ${count === 1 ? word : many}`;

export function relativeDays(days: number): string {
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days < 0) return `${-days} ${days === -1 ? "day" : "days"} ago`;
  if (days <= 60) return `In ${days} days`;
  return `In ${Math.round(days / 30.44)} months`;
}

/** The phase tab a deal opens on, with Research for an unknown phase and Closing after a close. */
function shownPhase(phase: string | null): TrackPhase {
  if (phase === "pending" || isTrackPhase(phase)) return phase;
  return phase === "closed" ? "closing" : "research";
}

/** Plan rows name a next step `step:<uuid>`; next actions and saves use the bare `<uuid>`. */
const stepId = (id: string) => (id.startsWith("step:") ? id.slice("step:".length) : id);

type Classified = {
  kind: "todo" | "step";
  phase: TrackPhase | null;
  view: StepView;
  state: "done" | "open" | "skipped";
  current: boolean;
};

function todoSkipReason(row: TodoRow): string | null {
  const reason =
    row.state === "skipped"
      ? row.skip_reason
      : row.settlement?.state === "partner_skipped"
        ? row.settlement.skip_reason
        : undefined;
  return reason === undefined ? null : reason?.trim() || "Not needed on this deal";
}

/** A finished workflow step's proof, or null while it is still open. */
function todoProof(row: TodoRow, today: string, parent: TodoRow | undefined): string | null {
  const chart = chartRow(row, row.phase, today, new Map(), new Set(), parent);
  if (chart?.kind !== "todo" || (chart.state !== "done" && chart.state !== "checked")) return null;
  const { settlement } = row;
  if (settlement?.state === "proved_on_day" || settlement?.state === "proved_day_unknown")
    return proofRecordLabel(settlement.source, today);
  if (!settlement && chart.state === "done") return `Done ${chart.when}`;
  return chart.note ?? chart.when ?? "Done";
}

function dueFlags(due: string | null, today: string, ended = false) {
  if (ended) return { dueSoon: false, overdue: false };
  const days = due === null ? null : daysUntil(due, today);
  return { dueSoon: days !== null && days <= DUE_SOON_DAYS, overdue: days !== null && days < 0 };
}

function classifyTodo(
  row: TodoRow,
  today: string,
  ended: boolean,
  cards: ReadonlyMap<string, string | null>,
  parent: TodoRow | undefined,
): Classified {
  const phase = isTrackPhase(row.phase) ? row.phase : null;
  const result = cards.get(row.id);
  const base: StepView = {
    id: row.id,
    title: row.label,
    target: { kind: "todo", id: row.id },
    ...(result !== undefined && { card: row.id }),
    ...(result && { result }),
    owner: null,
    due: null,
    dueSoon: false,
    overdue: false,
    repeat: null,
    proof: null,
    nextMove: null,
    skipReason: null,
  };
  const skipReason = todoSkipReason(row);
  if (skipReason !== null)
    return { kind: row.kind, phase, state: "skipped", current: false, view: { ...base, target: null, skipReason } };
  const proof = todoProof(row, today, parent);
  if (proof !== null)
    return { kind: row.kind, phase, state: "done", current: false, view: { ...base, target: null, proof } };
  const due = row.state === "current" || row.state === "expected" ? row.expected_to_on : null;
  return {
    kind: row.kind,
    phase,
    state: "open",
    current: row.state === "current",
    view: {
      ...base,
      due: due ? `est. ${dayText(due, today)}` : null,
      ...dueFlags(due, today, ended),
    },
  };
}

function classifyStep(
  row: StepRow,
  current: TrackPhase,
  input: CommandCenterInput,
  titles: Map<string, string>,
  ended: boolean,
): Classified {
  const phase = isTrackPhase(row.phase) ? row.phase : current;
  const id = stepId(row.id);
  const action = input.next_actions?.find((step) => step.id === id);
  const view: StepView = {
    id,
    title: plainText(titles.get(id) ?? row.label ?? "", 120) || "Next step",
    target: { kind: "step", id },
    owner: personName(row.owner),
    due: null,
    dueSoon: false,
    overdue: false,
    repeat: repeatMark(action?.repeat_cadence) || null,
    proof: null,
    nextMove: plainText(action?.display_instruction) || null,
    skipReason: null,
  };
  if (row.state === "done") {
    const end = row.done_on ?? row.to_on;
    return {
      kind: row.kind,
      phase,
      state: "done",
      current: false,
      view: { ...view, target: null, proof: end ? `Done ${dayText(end, input.today)}` : "Done" },
    };
  }
  return {
    kind: row.kind,
    phase,
    state: "open",
    current: true,
    view: {
      ...view,
      due: row.to_on ? `due ${dayText(row.to_on, input.today)}` : null,
      ...dueFlags(row.to_on, input.today, ended),
    },
  };
}

/** An open step the plan does not chart yet, such as one from an older read, still belongs to the current phase. */
function unplannedSteps(input: CommandCenterInput, rows: readonly PlanRow[]): StepRow[] {
  const charted = new Set(rows.map((row) => (row.kind === "step" ? stepId(row.id) : row.id)));
  return (input.next_actions ?? []).flatMap((step) =>
    step.id && !charted.has(step.id) && (step.status ?? "open") === "open"
      ? [
          {
            kind: "step",
            id: step.id,
            phase: null,
            owner: step.owner ?? null,
            from_on: input.today,
            to_on: step.due_on ?? null,
            label: step.description ?? "",
            state: "open",
            done_on: null,
          },
        ]
      : [],
  );
}

function phaseMeta(
  state: PhaseView["state"],
  span: Plan["phases"][number] | undefined,
  today: string,
  counts: string,
  doneTodos: number,
) {
  if (state === "ended") return doneTodos > 0 ? counts : "";
  if (state === "done") return span?.to_on ? `Done ${dayText(span.to_on, today)}` : "Done";
  if (state === "active") {
    const day = span?.from_on ? `Day ${daysUntil(today, span.from_on) + 1}` : null;
    return [day, counts].filter(Boolean).join(" · ") || "In progress";
  }
  return span?.expected_from_on ? `Est. ${dayText(span.expected_from_on, today)}` : "";
}

function workflowCards(checklist: CommandCenterInput["checklist"]) {
  const cards = new Map<string, string | null>();
  if (checklist?.workflow?.state !== "current") return cards;
  for (const phase of checklist.phases ?? []) {
    for (const item of phase.items ?? []) {
      if (item.position != null) cards.set(item.id, resultLine(item));
    }
  }
  return cards;
}

function phases(input: CommandCenterInput, plan: Plan | null, lifecycle: DealLifecycle): PhaseView[] {
  const current = shownPhase(input.deal.phase);
  const track: readonly TrackPhase[] = current === "pending" ? PROSPECT_TRACK : TRACK;
  const index = input.deal.phase === "closed" ? track.length : track.findIndex((phase) => phase === input.deal.phase);
  const titles = new Map<string, string>(
    (input.next_actions ?? []).flatMap((step) => {
      const title = step.display_title || step.title || step.description;
      return step.id && title ? [[step.id, title]] : [];
    }),
  );
  const ended = lifecycle !== "active";
  const planRows = plan?.rows ?? [];
  const todoRows = planRows.filter((row) => row.kind === "todo");
  const parents = new Map(
    TRACK.flatMap((phase) => [...prerequisiteParents(todoRows.filter((row) => row.phase === phase))]),
  );
  const cards = workflowCards(input.checklist);
  const rows = [...planRows, ...unplannedSteps(input, planRows)].flatMap((row): Classified[] => {
    if (row.kind === "todo") return [classifyTodo(row, input.today, ended, cards, parents.get(row.id))];
    if (row.kind === "step") return [classifyStep(row, current, input, titles, ended)];
    return [];
  });
  return track.map((key, position) => {
    const span = plan?.phases.find((entry) => entry.phase === key);
    const mine = rows.filter((row) => row.phase === key);
    const todos = mine.filter((row) => row.kind === "todo" && row.state !== "skipped");
    const todoProgress = { done: todos.filter((row) => row.state === "done").length, total: todos.length };
    let state: PhaseView["state"] = position < index ? "done" : position === index ? "active" : "upcoming";
    if (lifecycle === "lost") {
      // Ending a phase records the exit even when that exit was a loss.
      state = span?.to_on && todoProgress.total > 0 && todoProgress.done === todoProgress.total ? "done" : "ended";
    }
    const done = mine.filter((row) => row.state === "done").map((row) => row.view);
    // Ended deals keep explicit partner next steps visible without surfacing unchecked template to-dos.
    const open = mine.filter((row) => row.state === "open" && (!ended || row.kind === "step"));
    const skipped = mine.filter((row) => row.state === "skipped").map((row) => row.view);
    const leads = state === "active" || (index < 0 && key === current);
    const lead = leads
      ? (open.find((row) => row.view.target?.kind === "step") ?? open.find((row) => row.current) ?? open[0])
      : undefined;
    const rest = open.filter((row) => row !== lead).map((row) => row.view);
    const focused = rest.findIndex((step) => step.target?.id === input.focus_step);
    const shown =
      focused < UPCOMING_SHOWN ? rest.slice(0, UPCOMING_SHOWN) : [...rest.slice(0, UPCOMING_SHOWN - 1), rest[focused]];
    const counts = todoProgress.total ? `${todoProgress.done} of ${todoProgress.total} done` : "";
    const steps = done.length - todoProgress.done;
    return {
      key,
      name: PHASES[key],
      state,
      meta: phaseMeta(state, span, input.today, counts, todoProgress.done),
      todoProgress,
      openSteps: open.filter((row) => row.kind === "step").length,
      done,
      doneLabel:
        steps && todoProgress.total
          ? `${done.length} done (${plural(todoProgress.done, "to-do")}, ${plural(steps, "step")})`
          : `${done.length} done`,
      active: lead?.view ?? null,
      upcoming: shown.filter((step) => step !== undefined),
      open: rest,
      more: Math.max(0, rest.length - UPCOMING_SHOWN),
      skipped,
      startsAfter: state === "upcoming" && position > 0 ? stageName(track[position - 1] ?? null) : null,
    };
  });
}

const POST_CLOSE_DATE = /\b(?:option[\s_-]+(?:notice|window)|lease[\s_-]+(?:end|ends|expiration)|renewal)\b/i;

function criticalDates(plan: Plan | null, today: string, lifecycle: DealLifecycle): CriticalDateView[] {
  if (lifecycle === "lost") return [];
  return (plan?.rows ?? [])
    .flatMap((row) => {
      if (row.kind !== "critical_date" || row.status === "cleared") return [];
      if (lifecycle === "closed" && (row.on < today || !POST_CLOSE_DATE.test(row.label))) return [];
      return [row];
    })
    .sort((a, b) => a.on.localeCompare(b.on) || a.id.localeCompare(b.id))
    .slice(0, DATES_SHOWN)
    .map((row) => {
      const days = daysUntil(row.on, today);
      const label = criticalDateDisplayLabel(row.label);
      return {
        id: row.id,
        label: row.review_reason ? `${label} · Review` : row.status === "proposed" ? `${label} · Proposed` : label,
        when: dayText(row.on, today),
        relative: relativeDays(days),
        urgency: days >= 0 && days <= SOON_DAYS ? "soon" : null,
        note: criticalDateNote(row),
      };
    });
}

const money = (value: number) =>
  `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const OFFER_LABELS: Record<OfferStatus, string> = {
  unknown: "status not recorded",
  open: "open",
  countered: "countered",
  accepted: "accepted",
  rejected: "rejected",
  withdrawn: "withdrawn",
  superseded: "superseded",
};
const TAG_ORDER: PropertyCard["tag"]["kind"][] = ["accepted", "active", "listed", "passed"];

function offerTerms(offer: NonNullable<CommandCenterInput["offers"]>[number]): [string, string][] {
  const terms: [string, string][] = [];
  if (offer.ti_per_sf !== null) {
    const ti = Number.isInteger(offer.ti_per_sf) ? `$${offer.ti_per_sf}` : money(offer.ti_per_sf);
    terms.push(["TI", `${ti}/SF`]);
  }
  if (offer.term_months !== null)
    terms.push([
      "Term",
      offer.term_months % 12 === 0 ? plural(offer.term_months / 12, "yr") : `${offer.term_months} mo`,
    ]);
  if (offer.free_rent_months !== null)
    terms.push(["Free", offer.free_rent_months > 0 ? `${offer.free_rent_months} mo` : "None"]);
  return terms;
}

function toured(property: NonNullable<CommandCenterInput["properties"]>[number] | undefined, today: string) {
  if (!property?.toured) return null;
  return property.toured_at ? `Toured ${dayText(touchDayKey(property.toured_at), today)}` : "Toured";
}

function propertyCards(input: CommandCenterInput, lifecycle: DealLifecycle) {
  const places = new Map((input.properties ?? []).map((property) => [property.id, property]));
  const latest = new Map<string, NonNullable<CommandCenterInput["offers"]>[number]>();
  for (const offer of input.offers ?? []) {
    const key = offer.property_id ?? `offer:${offer.id}`;
    const seen = latest.get(key);
    if (!seen || offer.round > seen.round) latest.set(key, offer);
  }
  const cards: PropertyCard[] = [...latest.entries()].map(([key, offer]) => {
    const place = offer.property_id ? places.get(offer.property_id) : undefined;
    const kind: PropertyCard["tag"]["kind"] =
      offer.status === "accepted"
        ? "accepted"
        : offer.status === "rejected" || offer.status === "withdrawn"
          ? "passed"
          : offer.status === "unknown"
            ? "listed"
            : "active";
    const sent = offer.offered_at ? ` · ${dayText(offer.offered_at.slice(0, 10), input.today)}` : "";
    return {
      id: key,
      propertyId: offer.property_id,
      name: place?.name?.trim() || place?.address || "Property not recorded",
      place: place?.name?.trim() ? place.address : null,
      tag: { kind, text: `Round ${offer.round} · ${OFFER_LABELS[offer.status]}${sent}` },
      rent: offer.rent_per_sf_yr !== null ? money(offer.rent_per_sf_yr) : null,
      terms: offerTerms(offer),
      toured: toured(place, input.today),
    };
  });
  for (const property of input.properties ?? []) {
    if (latest.has(property.id)) continue;
    cards.push({
      id: property.id,
      propertyId: property.id,
      name: property.name?.trim() || property.address,
      place: property.name?.trim() ? property.address : null,
      tag: { kind: "listed", text: "No offer yet" },
      rent: null,
      terms: [],
      toured: toured(property, input.today),
    });
  }
  // The Engine ranks live contenders first; within an offer state its order stands.
  const rank = new Map((input.properties ?? []).map((property, index) => [property.id, index]));
  const engineRank = (card: PropertyCard) =>
    card.propertyId === null ? Infinity : (rank.get(card.propertyId) ?? Infinity);
  cards.sort((a, b) => TAG_ORDER.indexOf(a.tag.kind) - TAG_ORDER.indexOf(b.tag.kind) || engineRank(a) - engineRank(b));
  const active = cards.filter((card) => card.tag.kind === "active" || card.tag.kind === "accepted").length;
  return {
    cards,
    summary: cards.length
      ? [plural(cards.length, "property", "properties"), active ? plural(active, "active offer") : ""]
          .filter(Boolean)
          .join(" · ")
      : "",
    // Two rounds on one property compare as well as offers on two properties, until closing or after close.
    canCompare: lifecycle === "active" && input.deal.phase !== "closing" && (input.offers?.length ?? 0) >= 2,
  };
}

function contacts(input: CommandCenterInput) {
  const parties = (input.participants ?? []).flatMap(({ name, ...party }) => (name ? [{ ...party, name }] : []));
  const client = {
    ...input.deal,
    client_phone: input.client_phone ?? input.deal.client_phone ?? null,
    client_email: input.client_email ?? input.deal.client_email ?? null,
  };
  return dealPeople(client, parties);
}

type Touch = TouchpointView & { at: string };
/** The Chicago calendar day of a recorded time, as `YYYY-MM-DD`. */
const touchDayKey = (at: string) => {
  const date = new Date(at);
  return Number.isNaN(date.getTime())
    ? at.slice(0, 10)
    : date.toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
};
function recordTouch(
  kind: "note" | "activity" | "email",
  text: string | null,
  at: string | null | undefined,
  today: string,
): Touch | null {
  const plain = plainText(text);
  return plain && at ? { kind, text: plain, at, source: recentDay(at, today) } : null;
}

/** An activity the correspondence already shows, or a repeat of one, is left out as Activity does. */
function freshActivities(input: CommandCenterInput) {
  const seen = new Set((input.correspondence ?? []).map((entry) => entry.activity_id));
  return (input.activities ?? []).filter(({ id }) => {
    if (!id) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** Imported AI notes and system notes are noise on Overview; Activity keeps them under their own fold. */
const quietNote = (note: NonNullable<CommandCenterInput["thread"]>[number]) =>
  note.origin === "ai_import" || note.origin === "system";

function touchpoints(input: CommandCenterInput): Touch[] {
  const { today, properties = [] } = input;
  const people = dealActivityContacts(input.participants, {
    client_name: input.deal.client_name ?? null,
    client_email: input.client_email ?? input.deal.client_email ?? null,
  });
  return [
    ...(input.correspondence ?? []).map((entry): Touch | null => {
      const at = entry.happened_at;
      const when = recentDay(at, today);
      if (entry.kind === "meeting")
        return { kind: "meeting", text: plainText(entry.title) || "Meeting", at, source: when };
      const text = plainText(
        emailTopic(entry.summary ?? null, properties) || emailTopic(entry.subject ?? null, properties),
      );
      const from = activitySender({ sender: entry.sender ?? null, sender_name: entry.sender_name ?? null }, people);
      return text ? { kind: "email", text, at, source: [from, when].filter(Boolean).join(" ") } : null;
    }),
    ...(input.thread ?? [])
      .filter((note) => !quietNote(note))
      .map((note) => recordTouch("note", note.text, note.created_at, today)),
    ...freshActivities(input).map(({ kind, summary, occurred_at }) =>
      isEmailActivity(kind ?? "")
        ? recordTouch("email", emailActivity({ summary, contacts: people, properties }), occurred_at, today)
        : recordTouch("activity", summary, occurred_at, today),
    ),
  ]
    .filter((touch): touch is Touch => touch !== null)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

const squareFeet = (value: number) => value.toLocaleString("en-US");
function sizeText(min: number | null, max: number | null) {
  if (min !== null && max !== null && min !== max) return `${squareFeet(min)}–${squareFeet(max)} SF`;
  const only = min ?? max;
  return only === null ? null : `${squareFeet(only)} SF`;
}

function vitals(input: CommandCenterInput): VitalView[] {
  const facts = input.vitals ?? input.deal.vitals;
  if (!facts) return [];
  const size = sizeText(facts.target_size_min_sf, facts.target_size_max_sf);
  return [
    size ? { label: "Target", value: size } : null,
    facts.target_move_in_on ? { label: "Move-in", value: dayText(facts.target_move_in_on, input.today) } : null,
    facts.estimated_fee !== null
      ? { label: "Est. fee", value: `$${Math.round(facts.estimated_fee).toLocaleString("en-US")}` }
      : null,
  ].filter((vital) => vital !== null);
}

const nameKey = (name: string) => name.trim().toLowerCase();
const SHORTHAND = 110;
/** A sentence that only restates the phase, which the track already shows. */
const PHASE_FILLER =
  /^(?:the deal|this deal|deal) (?:is|was|remains|sits) (?:in|parked in|at) (?:the )?[\w -]+ (?:phase|stage)\b[^.!?]*[.!?]?\s*/i;

/** One short line from record text: no ids, no phase filler, no closing period, the first sentence when it runs long. */
function shorthand(text: string | null | undefined): string | null {
  let line = plainText(text, 400)
    .replace(PHASE_FILLER, "")
    .replace(/^(?:latest|last note|note)\s*[:·-]\s*/i, "");
  if (line.length > SHORTHAND) line = /^.+?[.!?](?=\s|$)/.exec(line)?.[0] ?? line;
  line = line.replace(/[.]$/, "").trim();
  return line ? plainText(line, SHORTHAND) : null;
}

function stepLine(step: StepView): NextStepLine {
  return {
    title: step.title,
    who: [step.owner, step.due].filter(Boolean).join(" · ") || null,
    overdue: step.overdue,
    soon: step.dueSoon && !step.overdue,
  };
}

const OVERDUE_ISSUE = /\b(?:past due|overdue|was due)\b/i;
const ISSUE_STOP_WORDS = new Set(["past", "overdue", "with", "from", "that", "this", "have", "been", "needs"]);

function echoes(issue: string, title: string) {
  const missedStep = /^(.+) was due /i.exec(issue)?.[1];
  if (missedStep !== undefined) return missedStep === title;
  const words = (text: string) => {
    const matches = text.toLowerCase().match(/\p{L}{4,}/gu) ?? [];
    return new Set(matches.filter((word) => !ISSUE_STOP_WORDS.has(word)));
  };
  const titleWords = words(title);
  return [...words(issue)].filter((word) => titleWords.has(word)).length >= 2;
}

/** The open steps already give any Engine "Next: …" segment its own line. */
function standContext(text: string | null | undefined, hasNextSteps: boolean): string | null {
  const line = shorthand(text);
  if (!line || !hasNextSteps) return line;
  const parts = line
    .split(/\s*·\s*/)
    .map((part) => part.trim())
    .filter((part) => part && !/^next\s*:/i.test(part));
  return parts.length ? parts.join(" · ") : null;
}

const PARTNER_ROLE = /\bpartners?\b/i;

function waitingParty(waiting: DealSummaryBrief["waiting_on"] | undefined): WaitingView | null {
  const name = plainText(waiting?.name, 80);
  if (!waiting || !name) return null;
  const role = plainText(waiting.role, 60);
  const own = PARTNER_ROLE.test(role);
  return {
    name: (own && partner(nameKey(name).split(/\s+/)[0] ?? null)) || name,
    role: own ? "" : role,
    reason: plainText(waiting.reason, 120) || null,
  };
}

function visibleWaiting(
  { waitingOn, waitingAction, openIssues }: Pick<CommandCenter["stand"], "waitingOn" | "waitingAction" | "openIssues">,
  steps: readonly StepView[],
) {
  const reason = waitingOn?.reason;
  if (
    reason &&
    waitingAction?.kind !== "proposal" &&
    (steps.some((step) => step.overdue && step.title === reason) ||
      openIssues.some((issue) => issue.text.startsWith(`${reason} was due `)))
  ) {
    return { waitingOn: null, waitingAction: null };
  }
  return { waitingOn, waitingAction };
}

/** The Engine's brief adds its waiting party, issues and shorthand lines; its waiting party is not repeated as a ball holder. */
function stand(
  input: CommandCenterInput,
  note: Touch | undefined,
  hasNextSteps: boolean,
  visibleOverdueTitle: string | null,
) {
  const brief = input.deal_summary ?? input.deal.deal_summary;
  // Only older reads omit last_note. An explicit null suppresses the thread fallback.
  const decided = brief?.last_note !== undefined;
  const recorded = shorthand(brief?.last_note);
  const noted = note ? shorthand(note.text) : null;
  const notedLine = note && noted ? `${noted} · ${dayText(touchDayKey(note.at), input.today)}` : null;
  const waiting = waitingParty(brief?.waiting_on);
  const holders = input.proposal_ball_holders ?? [];
  const proposal =
    waiting?.reason === "Proposal to review"
      ? holders.find(({ display_name }) => nameKey(display_name) === nameKey(waiting.name))
      : null;
  const step =
    waiting?.reason && !proposal
      ? input.next_actions?.find(
          (step) =>
            step.status === "open" &&
            step.display_title === waiting.reason &&
            nameKey(personName(step.owner) ?? "") === nameKey(waiting.name),
        )
      : null;
  const waitingAction: StandAction | null = proposal?.proposal_id
    ? { kind: "proposal", id: proposal.proposal_id }
    : step?.id
      ? { kind: "step", id: step.id }
      : null;
  const routed = new Set<string>();
  const ballInCourt: BallView[] = holders.flatMap(({ display_name, proposal_id }) => {
    const title = proposal_id && input.proposal_titles?.[proposal_id];
    if (!display_name || !proposal_id || !title || proposal_id === proposal?.proposal_id) return [];
    // One person can hold several proposals with the same title; one pill opens the first.
    const key = `${nameKey(display_name)}\n${title}`;
    if (routed.has(key)) return [];
    routed.add(key);
    return [{ name: display_name, title, action: { kind: "proposal", id: proposal_id } }];
  });
  const updated = brief?.updated_at ? touchDayKey(brief.updated_at) : null;
  return {
    lastNote: decided ? recorded : notedLine,
    noteFromTouch: !decided && Boolean(notedLine),
    context: standContext(brief?.context_line, hasNextSteps),
    waitingOn: waiting,
    openIssues: (brief?.open_issues ?? [])
      .map((issue) => plainText(issue, Infinity))
      .filter(Boolean)
      .map((text) => ({ text, overdue: OVERDUE_ISSUE.test(text) }))
      .filter((issue) => !/^Email unanswered · \d+d$/.test(issue.text))
      .filter((issue) => !(issue.overdue && visibleOverdueTitle && echoes(issue.text, visibleOverdueTitle)))
      .slice(0, ISSUES_SHOWN)
      .map((issue) => ({ ...issue, text: plainText(issue.text, 80) })),
    updated: updated ? `No new notes or events since ${dayText(updated, input.today)}` : null,
    waitingAction,
    ballInCourt,
    unanswered: unansweredEmail(input),
  };
}

function unansweredEmail({ unanswered_email: mail, correspondence, today }: CommandCenterInput): UnansweredView | null {
  if (!mail) return null;
  const email = correspondence?.find((entry) => entry.kind === "email" && entry.activity_id === mail.activity_id);
  const sent = email?.kind === "email" ? email : null;
  return {
    days: Math.max(0, dayOf(today) - dayOf(touchDayKey(mail.happened_at))),
    activityId: mail.activity_id,
    draftId: mail.draft_id,
    from: plainText(sent?.sender_name || sent?.sender, 80) || null,
    subject: plainText(sent?.subject, 120) || null,
    summary: plainText(sent?.summary, 200) || null,
  };
}

const firstName = (name: string) => nameKey(name).split(/\s+/)[0];

/** A partner never follows up with themself; only a party without an outside role can be the viewer. */
function followUpWith(waiting: WaitingView | null, viewer: string | null | undefined) {
  const self = waiting && viewer && !waiting.role && firstName(waiting.name) === firstName(viewer);
  return self ? null : waiting;
}

/** A question for Doc from where the deal stands: outcome-aware on closed/lost deals, else late step, waiting party, offers to weigh, or next step. */
function askPrompt(
  lifecycle: DealLifecycle,
  active: StepView | null,
  waiting: WaitingView | null,
  canCounterOffers: boolean,
) {
  if (lifecycle === "lost") return "What happened on this lost deal, and is there a reason to re-engage?";
  if (lifecycle === "closed") {
    if (waiting) return `How should I follow up with ${waiting.name}?`;
    return "What key lease terms or upcoming renewal dates should I keep on my radar?";
  }
  if (active?.overdue) return `"${active.title}" is overdue. What is the fastest way to get it done?`;
  if (waiting) return `How should I follow up with ${waiting.name}?`;
  if (canCounterOffers) return "Which offer is strongest for the client, and what should I counter?";
  if (active) return `What do I need to finish ${active.title}?`;
  return "What should I do next on this deal?";
}

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** What Draft email asks Doc: the step and its next move, or the deal when no step is in view. */
export function draftEmailPrompt(step: StepView | null): string {
  if (!step) return "Draft an email for this deal.";
  const ask = sentence(`Draft an email that moves this step forward: ${step.title}`);
  return step.nextMove ? `${ask} Next move: ${sentence(step.nextMove)}` : ask;
}

function askDocChips(lifecycle: DealLifecycle, canCompare: boolean): AskDocChip[] {
  if (lifecycle === "closed") {
    return [
      { label: "Lease terms", prompt: "Summarize the signed lease terms and upcoming renewal dates for this deal." },
      { label: "Client check-in", prompt: "Draft a post-close client check-in for this deal." },
      { label: "Deal recap", prompt: "Give me a quick recap of how this deal closed." },
    ];
  }
  if (lifecycle === "lost") {
    return [
      { label: "Loss recap", prompt: "Summarize why this deal was lost and what we learned." },
      { label: "Re-engage check", prompt: "Is there a reason or right timing to re-engage this client?" },
      { label: "Client check-in", prompt: "Draft a brief check-in note to stay in touch with this client." },
    ];
  }
  return [
    canCompare
      ? { label: "Compare LOIs", prompt: "Compare the LOIs on this deal.", skill: "compare_lois" }
      : { label: "Next move", prompt: "What should I do next on this deal?" },
    { label: "Call prep", prompt: "Prep me for my next call on this deal." },
    { label: "Update portal", prompt: "Draft a client portal update for this deal.", skill: "client_website" },
  ];
}

/** The phase holding the step a Home link focuses, when that step is open on the plan. */
function focusPhase(phaseViews: PhaseView[], step: string | null | undefined) {
  if (!step) return null;
  return (
    phaseViews.find((phase) => [phase.active, ...phase.upcoming].some((view) => view?.target?.id === step))?.key ?? null
  );
}

function completedStep(input: CommandCenterInput): StepView | null {
  const step = input.focus_step
    ? input.next_actions?.find((action) => action.id === input.focus_step && action.status === "done")
    : undefined;
  if (!step?.id) return null;
  return {
    id: step.id,
    title: plainText(step.description || step.display_title || step.title, 120) || "Next step",
    target: { kind: "step", id: step.id },
    owner: personName(step.owner),
    due: null,
    dueSoon: false,
    overdue: false,
    repeat: null,
    proof: "Done",
    nextMove: null,
    skipReason: null,
  };
}

export function dealCommandCenter(input: CommandCenterInput, selectedPhase?: TrackPhase): CommandCenter {
  const lifecycle = dealLifecycle(input.deal);
  const plan = input.plan ?? null;
  const phaseViews = phases(input, plan, lifecycle);
  const currentPhase = shownPhase(input.deal.phase);
  const openPhase = focusPhase(phaseViews, input.focus_step) ?? currentPhase;
  const playbook = phaseViews.find((phase) => phase.key === (selectedPhase ?? openPhase));
  // Before or after the tracked phases, the open step still waits on the phase the deal opens on.
  const opening = phaseViews.find((phase) => phase.key === currentPhase);
  const active =
    phaseViews.find((phase) => phase.state === "active")?.active ??
    opening?.active ??
    opening?.upcoming.find((step) => step.target?.kind === "step") ??
    null;
  const properties = propertyCards(input, lifecycle);
  const hasAcceptedOffer = (input.offers ?? []).some((offer) => offer.status === "accepted");
  const canCounterOffers = properties.canCompare && !hasAcceptedOffer && !PAST_NEGOTIATION.has(input.deal.phase ?? "");
  const touches = touchpoints(input);
  const hiddenNotes = (input.thread ?? []).filter(quietNote).length;
  const playbookSteps = [playbook?.active, ...(playbook?.upcoming ?? [])].filter((step) => step != null);
  const shown = new Set(playbookSteps.map((step) => step.id));
  const leadShown = active !== null && shown.has(active.id);
  const lead = (leadShown ? [] : [active]).filter((step) => step !== null);
  const others = phaseViews
    .flatMap((phase) => [phase.active, ...phase.open])
    .filter((step) => step !== null)
    .filter((step) => step.target?.kind === "step" && !shown.has(step.id));
  const listed = others.length ? others : lead;
  const listedSteps = listed.slice(0, NEXT_STEPS_SHOWN);
  const nextSteps = !listed.length && leadShown ? null : listedSteps.map(stepLine);
  const latestNote = touches.find((touch) => touch.kind === "note");
  const { noteFromTouch, ...standing } = stand(
    input,
    latestNote,
    leadShown || listed.length > 0,
    leadShown && active.overdue ? active.title : null,
  );
  const pool = noteFromTouch ? touches.filter((touch) => touch !== latestNote) : touches;
  const recent = pool.slice(0, TOUCHPOINTS_SHOWN).map(({ at: _, ...entry }) => entry);
  return {
    dealName: input.deal.name,
    dealState: lifecycle,
    phases: phaseViews,
    completedStep: completedStep(input),
    currentPhase,
    openPhase,
    stand: {
      ...standing,
      ...dealInsight(input),
      ...visibleWaiting(standing, [...playbookSteps, ...listedSteps]),
      nextSteps,
      vitals: vitals(input),
      dates: criticalDates(plan, input.today, lifecycle),
      suggested: input.suggested ?? 0,
    },
    canSave: input.can_save ?? true,
    canPark: input.can_park ?? true,
    properties,
    contacts: contacts(input),
    touchpoints: recent,
    hiddenNotes,
    askDoc: askDocChips(lifecycle, properties.canCompare),
    askPrompt: askPrompt(lifecycle, active, followUpWith(standing.waitingOn, input.viewer), canCounterOffers),
  };
}
