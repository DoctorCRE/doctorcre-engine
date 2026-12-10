import { dealPeople, type PeopleDeal } from "./deal-overview-side.ts";
import { chartRow, dayText, PHASES, type Plan, partner, proofRecordLabel } from "./deal-plan-model.ts";
import { repeatMark } from "./repeat-cadence.ts";
import type { TimelinePhase } from "./timeline.tsx";
import { dayOf } from "./timeline-scale.ts";

const TRACK = ["research", "site_selection", "negotiation", "legal", "due_diligence", "closing"] as const;
export type TrackPhase = (typeof TRACK)[number];

type PlanRow = Plan["rows"][number];
type TodoRow = Extract<PlanRow, { kind: "todo" }>;
type StepRow = Extract<PlanRow, { kind: "step" }>;
type OfferStatus = "unknown" | "open" | "countered" | "accepted" | "rejected" | "withdrawn" | "superseded";

type DealFacts = {
  vitals?: {
    target_size_min_sf: number | null;
    target_size_max_sf: number | null;
    target_move_in_on: string | null;
    estimated_fee: number | null;
  };
  stand_summary?: string | null;
  deal_summary?: DealSummaryBrief | null;
};

/** The Engine's short status brief for a deal; older reads omit it and the Command Center writes its own summary. */
type DealSummaryBrief = {
  headline: string;
  narrative: string;
  waiting_on: { role: string; name: string; reason: string | null } | null;
  open_issues: string[];
  updated_at: string;
  source: "synthesized" | "partner" | "fallback";
};

/** Who wrote a deal note: a partner, an import of old AI notes, or the system itself. */
type NoteOrigin = "partner" | "ai_import" | "system";

/**
 * The Deal Detail read fields the Command Center shows; every one is optional so an older read still renders.
 * The live client nests the read's deal fields under `deal`, so client channels, vitals and the summary are read from either level.
 */
export type CommandCenterInput = DealFacts & {
  today: string;
  deal: PeopleDeal &
    DealFacts & {
      id: string;
      name: string;
      phase: string | null;
    };
  plan?: Plan | null;
  next_actions?: readonly {
    id: string | null;
    description?: string | null;
    title?: string | null;
    display_title?: string | null;
    display_instruction?: string | null;
    owner?: string | null;
    due_on?: string | null;
    status?: string | null;
    repeat_cadence?: string | null;
  }[];
  /** Whether this partner can save on the deal, such as marking a step done. */
  can_save?: boolean;
  /** How many suggested steps wait for a decision. */
  suggested?: number;
  proposal_ball_holders?: readonly { display_name: string }[];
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
  activities?: readonly { id?: string | null; summary: string | null; occurred_at: string | null }[];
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
  /** Tours or Documents tabs folded out of the strip because the deal has none yet. */
  empty_tabs?: readonly EmptyTab[];
};
export type EmptyTab = "documents" | "tours";

export type StepTarget = { kind: "step" | "todo"; id: string };
export type StepView = {
  id: string;
  title: string;
  target: StepTarget | null;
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
  state: "done" | "active" | "upcoming";
  meta: string;
  total: number;
  done: StepView[];
  active: StepView | null;
  upcoming: StepView[];
  more: number;
  skipped: StepView[];
  startsAfter: string | null;
};
type CriticalDateView = { id: string; label: string; when: string; relative: string; soon: boolean };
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
export type AskDocSkill = "compare_lois" | "client_website";
type AskDocChip = { label: string; prompt: string; skill?: AskDocSkill };
export type CommandCenter = {
  dealName: string;
  phases: PhaseView[];
  /** A finished step a Home link opens the deal on. */
  completedStep: StepView | null;
  currentPhase: TrackPhase;
  /** The phase tab the deal opens on: the focused step's phase, else the current phase. */
  openPhase: TrackPhase;
  stand: {
    /** The Engine brief's one line; null when the deal has no brief and the summary leads. */
    headline: string | null;
    summary: string;
    waitingOn: WaitingView | null;
    openIssues: string[];
    /** "Updated Dec 6" for the Engine brief. */
    updated: string | null;
    vitals: VitalView[];
    ballInCourt: string | null;
    dates: CriticalDateView[];
    suggested: number;
  };
  canSave: boolean;
  canPark: boolean;
  properties: { cards: PropertyCard[]; more: number; summary: string; canCompare: boolean };
  emptyTabs: readonly EmptyTab[];
  contacts: { shown: ContactView[]; rest: ContactView[] };
  touchpoints: TouchpointView[];
  /** Imported and system notes left out of the touchpoints; Activity still lists them. */
  hiddenNotes: number;
  askDoc: AskDocChip[];
};

const UPCOMING_SHOWN = 2;
const CARDS_SHOWN = 3;
const CONTACTS_SHOWN = 4;
const TOUCHPOINTS_SHOWN = 3;
const DATES_SHOWN = 2;
const SOON_DAYS = 7;
const DUE_SOON_DAYS = 3;
const ISSUES_SHOWN = 3;

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1).replaceAll("_", " ");
const personName = (slug: string | null | undefined) => (slug ? (partner(slug) ?? capitalized(slug)) : null);
const isTrackPhase = (phase: string | null): phase is TrackPhase => TRACK.some((key) => key === phase);
const isTimelinePhase = (phase: string | null): phase is TimelinePhase =>
  phase !== null && Object.hasOwn(PHASES, phase);
const stageName = (phase: string | null) => (isTimelinePhase(phase) ? PHASES[phase] : null);
const daysUntil = (day: string, today: string) => dayOf(day) - dayOf(today);
const plural = (count: number, word: string, many = `${word}s`) => `${count} ${count === 1 ? word : many}`;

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

const touchDay = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  weekday: "short",
  month: "short",
  day: "numeric",
});

export function relativeDays(days: number): string {
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days === -1) return "Yesterday";
  if (days < 0) return `${-days} days ago`;
  if (days <= 60) return `In ${days} days`;
  return `In ${Math.round(days / 30.44)} months`;
}

function trackIndex(phase: string | null): number {
  if (phase === "closed") return TRACK.length;
  return isTrackPhase(phase) ? TRACK.indexOf(phase) : -1;
}

/** The phase tab a deal opens on: a prospect or unknown phase opens on Research, a closed deal on Closing. */
function shownPhase(phase: string | null): TrackPhase {
  return TRACK[Math.min(Math.max(trackIndex(phase), 0), TRACK.length - 1)] ?? "research";
}

/** Plan rows name a next step `step:<uuid>`; next actions and saves use the bare `<uuid>`. */
const stepId = (id: string) => (id.startsWith("step:") ? id.slice("step:".length) : id);

type Classified = { phase: TrackPhase | null; view: StepView; state: "done" | "open" | "skipped"; current: boolean };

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
function todoProof(row: TodoRow, today: string): string | null {
  const chart = chartRow(row, row.phase, today, new Map(), new Set());
  if (!chart || chart.kind === "date" || (chart.state !== "done" && chart.state !== "checked")) return null;
  const { settlement } = row;
  if (settlement?.state === "proved_on_day" || settlement?.state === "proved_day_unknown")
    return proofRecordLabel(settlement.source, today);
  if (!settlement && chart.state === "done") return `Done ${chart.when}`;
  return chart.when ?? "Done";
}

function dueFlags(due: string | null, today: string, ended = false) {
  if (ended) return { dueSoon: false, overdue: false };
  const days = due === null ? null : daysUntil(due, today);
  return { dueSoon: days !== null && days <= DUE_SOON_DAYS, overdue: days !== null && days < 0 };
}

function classifyTodo(row: TodoRow, today: string, ended: boolean): Classified {
  const phase = isTrackPhase(row.phase) ? row.phase : null;
  const base: StepView = {
    id: row.id,
    title: row.label,
    target: { kind: "todo", id: row.id },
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
    return { phase, state: "skipped", current: false, view: { ...base, target: null, skipReason } };
  const proof = todoProof(row, today);
  if (proof !== null) return { phase, state: "done", current: false, view: { ...base, target: null, proof } };
  const due = row.state === "current" || row.state === "expected" ? row.expected_to_on : null;
  return {
    phase,
    state: "open",
    current: row.state === "current",
    view: {
      ...base,
      due: due ? `exp. ${dayText(due, today)}` : null,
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
      phase,
      state: "done",
      current: false,
      view: { ...view, target: null, proof: end ? `Done ${dayText(end, input.today)}` : "Done" },
    };
  }
  return {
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

function phaseMeta(key: TrackPhase, state: PhaseView["state"], plan: Plan | null, today: string, counts: string) {
  const span = plan?.phases.find((entry) => entry.phase === key);
  if (state === "done") return span?.to_on ? `Done ${dayText(span.to_on, today)}` : "Done";
  if (state === "active") {
    const day = span?.from_on ? `Day ${daysUntil(today, span.from_on) + 1}` : null;
    return [day, counts].filter(Boolean).join(" · ") || "In progress";
  }
  return span?.expected_from_on ? `Starts ${dayText(span.expected_from_on, today)}` : "Not started";
}

function phases(input: CommandCenterInput, plan: Plan | null): PhaseView[] {
  const index = trackIndex(input.deal.phase);
  const current = shownPhase(input.deal.phase);
  const titles = new Map<string, string>(
    (input.next_actions ?? []).flatMap((step) => {
      const title = step.display_title || step.title || step.description;
      return step.id && title ? [[step.id, title]] : [];
    }),
  );
  const ended = input.deal.phase === "closed";
  const planRows = plan?.rows ?? [];
  const rows = [...planRows, ...unplannedSteps(input, planRows)].flatMap((row): Classified[] => {
    if (row.kind === "todo") return [classifyTodo(row, input.today, ended)];
    if (row.kind === "step") return [classifyStep(row, current, input, titles, ended)];
    return [];
  });
  return TRACK.map((key, position) => {
    const state: PhaseView["state"] = position < index ? "done" : position === index ? "active" : "upcoming";
    const mine = rows.filter((row) => row.phase === key);
    const done = mine.filter((row) => row.state === "done").map((row) => row.view);
    const open = mine.filter((row) => row.state === "open");
    const skipped = mine.filter((row) => row.state === "skipped").map((row) => row.view);
    // A prospect's open step leads the phase it opens on, so it can be marked done there.
    const leads = state === "active" || (index < 0 && key === current);
    const lead = leads
      ? (open.find((row) => row.view.target?.kind === "step") ?? open.find((row) => row.current) ?? open[0])
      : undefined;
    const rest = open.filter((row) => row !== lead).map((row) => row.view);
    const focused = rest.findIndex((step) => step.target?.id === input.focus_step);
    const shown =
      focused < UPCOMING_SHOWN ? rest.slice(0, UPCOMING_SHOWN) : [...rest.slice(0, UPCOMING_SHOWN - 1), rest[focused]];
    const total = done.length + open.length;
    const counts = total ? `${done.length} of ${total}` : "";
    return {
      key,
      name: PHASES[key],
      state,
      meta: phaseMeta(key, state, plan, input.today, counts),
      total,
      done,
      active: lead?.view ?? null,
      upcoming: shown.filter((step) => step !== undefined),
      more: Math.max(0, rest.length - UPCOMING_SHOWN),
      skipped,
      startsAfter: state === "upcoming" && position > 0 ? stageName(TRACK[position - 1] ?? null) : null,
    };
  });
}

function criticalDates(plan: Plan | null, today: string): CriticalDateView[] {
  return (plan?.rows ?? [])
    .flatMap((row) => (row.kind === "critical_date" && row.status !== "cleared" ? [row] : []))
    .sort((a, b) => a.on.localeCompare(b.on) || a.id.localeCompare(b.id))
    .slice(0, DATES_SHOWN)
    .map((row) => {
      const days = daysUntil(row.on, today);
      return {
        id: row.id,
        label: row.label,
        when: dayText(row.on, today),
        relative: relativeDays(days),
        soon: days <= SOON_DAYS,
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

function propertyCards(input: CommandCenterInput) {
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
  cards.sort((a, b) => TAG_ORDER.indexOf(a.tag.kind) - TAG_ORDER.indexOf(b.tag.kind));
  const active = cards.filter((card) => card.tag.kind === "active" || card.tag.kind === "accepted").length;
  return {
    cards: cards.slice(0, CARDS_SHOWN),
    more: Math.max(0, cards.length - CARDS_SHOWN),
    summary: cards.length
      ? [plural(cards.length, "property", "properties"), active ? plural(active, "active offer") : ""]
          .filter(Boolean)
          .join(" · ")
      : "",
    // Two rounds on one property compare as well as offers on two properties.
    canCompare: (input.offers?.length ?? 0) >= 2,
  };
}

function contacts(input: CommandCenterInput) {
  const parties = (input.participants ?? []).flatMap(({ name, ...party }) => (name ? [{ ...party, name }] : []));
  const client = {
    ...input.deal,
    client_phone: input.client_phone ?? input.deal.client_phone ?? null,
    client_email: input.client_email ?? input.deal.client_email ?? null,
  };
  const people = dealPeople(client, parties);
  return { shown: people.slice(0, CONTACTS_SHOWN), rest: people.slice(CONTACTS_SHOWN) };
}

type Touch = TouchpointView & { at: string };
/** The Chicago calendar day of a recorded time, as `YYYY-MM-DD`. */
const touchDayKey = (at: string) => {
  const date = new Date(at);
  return Number.isNaN(date.getTime())
    ? at.slice(0, 10)
    : date.toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
};
const touchDayOf = (at: string) => {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? "" : touchDay.format(date);
};

function correspondenceTouch(entry: NonNullable<CommandCenterInput["correspondence"]>[number]): Touch | null {
  const at = entry.happened_at;
  if (entry.kind === "meeting")
    return { kind: "meeting", text: plainText(entry.title) || "Meeting", at, source: `Meeting · ${touchDayOf(at)}` };
  const text = plainText(entry.summary) || plainText(entry.subject);
  const from = entry.sender_name?.trim() || entry.sender?.trim();
  return text
    ? { kind: "email", text, at, source: `${from ? `Email from ${from}` : "Email"} · ${touchDayOf(at)}` }
    : null;
}

function recordTouch(kind: "note" | "activity", text: string | null, at: string | null | undefined): Touch | null {
  const plain = plainText(text);
  const label = kind === "note" ? "Note" : "Activity";
  return plain && at ? { kind, text: plain, at, source: `${label} · ${touchDayOf(at)}` } : null;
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
  return [
    ...(input.correspondence ?? []).map(correspondenceTouch),
    ...(input.thread ?? [])
      .filter((note) => !quietNote(note))
      .map((note) => recordTouch("note", note.text, note.created_at)),
    ...freshActivities(input).map((activity) => recordTouch("activity", activity.summary, activity.occurred_at)),
  ]
    .filter((touch): touch is Touch => touch !== null)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

function summary(
  stage: string,
  active: StepView | null,
  offer: PropertyCard | undefined,
  latest: TouchpointView | undefined,
) {
  const first = active
    ? `${stage}: next is ${active.title}${active.owner || active.due ? ` (${[active.owner, active.due].filter(Boolean).join(", ")})` : ""}.`
    : `${stage}: no open step is recorded.`;
  const second = offer
    ? `Leading option is ${offer.name} (${offer.tag.text}).`
    : latest
      ? `Latest: ${latest.text.replace(/[.!?]$/, "")}.`
      : "";
  return [first, second].filter(Boolean).join(" ");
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

/** The Engine's brief leads when it says anything; its waiting party is not repeated as a ball holder. */
function stand(input: CommandCenterInput, fallback: () => string, holders: string[]) {
  const brief = input.deal_summary ?? input.deal.deal_summary;
  const headline = plainText(brief?.headline, 140);
  const narrative = plainText(brief?.narrative, 400);
  const waiting = brief?.waiting_on?.name.trim()
    ? {
        name: plainText(brief.waiting_on.name, 80),
        role: plainText(brief.waiting_on.role, 60),
        reason: plainText(brief.waiting_on.reason, 120) || null,
      }
    : null;
  const ball = holders.filter((holder) => !waiting || nameKey(holder) !== nameKey(waiting.name));
  const updated = brief?.updated_at ? touchDayKey(brief.updated_at) : null;
  const briefed = Boolean(brief && (headline || narrative));
  return {
    headline: briefed ? headline || null : null,
    summary: (briefed ? narrative : plainText(input.stand_summary ?? input.deal.stand_summary, 400)) || fallback(),
    waitingOn: briefed ? waiting : null,
    openIssues: briefed
      ? (brief?.open_issues ?? [])
          .map((issue) => plainText(issue, 80))
          .filter(Boolean)
          .slice(0, ISSUES_SHOWN)
      : [],
    updated: briefed && updated ? `Updated ${dayText(updated, input.today)}` : null,
    ballInCourt: (briefed ? ball : holders).join(", ") || null,
  };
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

export function dealCommandCenter(input: CommandCenterInput): CommandCenter {
  const plan = input.plan ?? null;
  const phaseViews = phases(input, plan);
  const currentPhase = shownPhase(input.deal.phase);
  // Before or after the tracked phases, the open step still waits on the phase the deal opens on.
  const opening = phaseViews.find((phase) => phase.key === currentPhase);
  const active =
    phaseViews.find((phase) => phase.state === "active")?.active ??
    opening?.active ??
    opening?.upcoming.find((step) => step.target?.kind === "step") ??
    null;
  const properties = propertyCards(input);
  const recent = touchpoints(input)
    .slice(0, TOUCHPOINTS_SHOWN)
    .map(({ at: _, ...entry }) => entry);
  const hiddenNotes = (input.thread ?? []).filter(quietNote).length;
  const stage = stageName(input.deal.phase) ?? "Stage not recorded";
  const holders = [
    ...new Set((input.proposal_ball_holders ?? []).map((holder) => holder.display_name.trim()).filter(Boolean)),
  ];
  const leading = properties.cards.find((card) => card.tag.kind === "active" || card.tag.kind === "accepted");
  return {
    dealName: input.deal.name,
    phases: phaseViews,
    completedStep: completedStep(input),
    currentPhase,
    openPhase: focusPhase(phaseViews, input.focus_step) ?? currentPhase,
    stand: {
      ...stand(input, () => summary(stage, active, leading, recent[0]), holders),
      vitals: vitals(input),
      dates: criticalDates(plan, input.today),
      suggested: input.suggested ?? 0,
    },
    canSave: input.can_save ?? true,
    canPark: input.can_park ?? true,
    emptyTabs: input.empty_tabs ?? [],
    properties,
    contacts: contacts(input),
    touchpoints: recent,
    hiddenNotes,
    askDoc: [
      properties.canCompare
        ? { label: "Compare LOIs", prompt: "Compare the LOIs on this deal.", skill: "compare_lois" }
        : { label: "Next move", prompt: "What should I do next on this deal?" },
      { label: "Call prep", prompt: "Prep me for my next call on this deal." },
      { label: "Update portal", prompt: "Draft a client portal update for this deal.", skill: "client_website" },
    ],
  };
}
