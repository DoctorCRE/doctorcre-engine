import { dealPeople, type PeopleDeal } from "./deal-overview-side.ts";
import { chartRow, dayText, PHASES, type Plan, partner, proofRecordLabel } from "./deal-plan-model.ts";
import type { TimelinePhase } from "./timeline.tsx";
import { dayOf } from "./timeline-scale.ts";

const TRACK = ["research", "site_selection", "negotiation", "legal", "due_diligence", "closing"] as const;
export type TrackPhase = (typeof TRACK)[number];

type PlanRow = Plan["rows"][number];
type TodoRow = Extract<PlanRow, { kind: "todo" }>;
type StepRow = Extract<PlanRow, { kind: "step" }>;
type OfferStatus = "unknown" | "open" | "countered" | "accepted" | "rejected" | "withdrawn" | "superseded";

/** The Deal Detail read fields the Command Center shows; every one is optional so an older read still renders. */
export type CommandCenterInput = {
  today: string;
  deal: PeopleDeal & {
    id: string;
    name: string;
    phase: string | null;
    owner?: string | null;
    type?: string | null;
    market?: string | null;
    city?: string | null;
  };
  plan?: Plan | null;
  next_actions?: readonly {
    id: string | null;
    description?: string | null;
    display_title?: string | null;
    display_instruction?: string | null;
  }[];
  proposal_ball_holders?: readonly { display_name: string }[];
  participants?: readonly {
    role: string;
    name: string;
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
        sender: string;
        sender_name: string | null;
        subject: string;
        summary: string | null;
      }
    | { kind: "meeting"; activity_id: string; happened_at: string; title: string | null }
  )[];
  thread?: readonly { text: string | null; created_at: string | null }[];
  activities?: readonly { summary: string | null; occurred_at: string | null }[];
  properties?: readonly { id: string; name: string | null; address: string }[];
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
};

export type StepTarget = { kind: "step" | "todo"; id: string };
export type StepView = {
  id: string;
  title: string;
  target: StepTarget | null;
  owner: string | null;
  due: string | null;
  dueSoon: boolean;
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
type Vital = { key: string; label: string; value: string; phase?: TimelinePhase };
type CriticalDateView = { id: string; label: string; when: string; relative: string; soon: boolean };
type PropertyCard = {
  id: string;
  propertyId: string | null;
  name: string;
  place: string | null;
  tag: { kind: "accepted" | "active" | "listed" | "passed"; text: string };
  rent: string | null;
  terms: [label: string, value: string][];
};
export type ContactView = { name: string; role: string; href: string; phone: string | null; email: string | null };
type TouchpointView = { kind: "email" | "meeting" | "note" | "activity"; text: string; source: string };
type AskDocChip = { label: string; prompt: string };
export type CommandCenter = {
  dealName: string;
  vitals: Vital[];
  phases: PhaseView[];
  currentPhase: TrackPhase;
  stand: { summary: string; ballInCourt: string | null; dates: CriticalDateView[] };
  properties: { cards: PropertyCard[]; more: number; summary: string; canCompare: boolean };
  contacts: { shown: ContactView[]; rest: ContactView[] };
  touchpoints: TouchpointView[];
  askDoc: AskDocChip[];
};

const UPCOMING_SHOWN = 2;
const CARDS_SHOWN = 3;
const CONTACTS_SHOWN = 4;
const TOUCHPOINTS_SHOWN = 3;
const DATES_SHOWN = 2;
const SOON_DAYS = 7;
const DUE_SOON_DAYS = 3;

const TYPES: Record<string, string> = { lease: "Lease", purchase: "Purchase", renewal: "Renewal", land: "Land" };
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

function vitals(input: CommandCenterInput, plan: Plan | null): Vital[] {
  const { deal, today } = input;
  const phase = isTimelinePhase(deal.phase) ? deal.phase : undefined;
  const type = deal.type?.trim();
  const market = deal.market?.trim() || deal.city?.trim();
  const rows: (Vital | null)[] = [
    deal.client_name?.trim() ? { key: "client", label: "Client", value: deal.client_name.trim() } : null,
    phase ? { key: "stage", label: "Stage", value: PHASES[phase], phase } : null,
    deal.owner ? { key: "owner", label: "Owner", value: personName(deal.owner) ?? deal.owner } : null,
    type ? { key: "deal", label: "Deal", value: TYPES[type.toLowerCase()] ?? capitalized(type) } : null,
    market ? { key: "market", label: "Market", value: market } : null,
    plan?.expected_signing_on
      ? { key: "signing", label: "Signing", value: `exp. ${dayText(plan.expected_signing_on, today)}` }
      : null,
  ];
  return rows.filter((row): row is Vital => row !== null);
}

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

function classifyTodo(row: TodoRow, today: string): Classified {
  const phase = isTrackPhase(row.phase) ? row.phase : null;
  const base: StepView = {
    id: row.id,
    title: row.label,
    target: { kind: "todo", id: row.id },
    owner: null,
    due: null,
    dueSoon: false,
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
      dueSoon: due !== null && daysUntil(due, today) <= DUE_SOON_DAYS,
    },
  };
}

function classifyStep(
  row: StepRow,
  current: TrackPhase | null,
  input: CommandCenterInput,
  titles: Map<string, string>,
): Classified {
  const phase = isTrackPhase(row.phase) ? row.phase : current;
  const instruction = input.next_actions?.find((step) => step.id === row.id)?.display_instruction;
  const view: StepView = {
    id: row.id,
    title: plainText(titles.get(row.id) ?? row.label ?? "", 120) || "Next step",
    target: { kind: "step", id: row.id },
    owner: personName(row.owner),
    due: null,
    dueSoon: false,
    proof: null,
    nextMove: plainText(instruction) || null,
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
      dueSoon: row.to_on !== null && daysUntil(row.to_on, input.today) <= DUE_SOON_DAYS,
    },
  };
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
  const current = TRACK[index] ?? null;
  const titles = new Map<string, string>(
    (input.next_actions ?? []).flatMap((step) => {
      const title = step.display_title || step.description;
      return step.id && title ? [[step.id, title]] : [];
    }),
  );
  const rows = (plan?.rows ?? []).flatMap((row): Classified[] => {
    if (row.kind === "todo") return [classifyTodo(row, input.today)];
    if (row.kind === "step") return [classifyStep(row, current, input, titles)];
    return [];
  });
  return TRACK.map((key, position) => {
    const state: PhaseView["state"] = position < index ? "done" : position === index ? "active" : "upcoming";
    const mine = rows.filter((row) => row.phase === key);
    const done = mine.filter((row) => row.state === "done").map((row) => row.view);
    const open = mine.filter((row) => row.state === "open");
    const skipped = mine.filter((row) => row.state === "skipped").map((row) => row.view);
    const lead =
      state === "active"
        ? (open.find((row) => row.view.target?.kind === "step") ?? open.find((row) => row.current) ?? open[0])
        : undefined;
    const rest = open.filter((row) => row !== lead).map((row) => row.view);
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
      upcoming: rest.slice(0, UPCOMING_SHOWN),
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
    });
  }
  cards.sort((a, b) => TAG_ORDER.indexOf(a.tag.kind) - TAG_ORDER.indexOf(b.tag.kind));
  const active = cards.filter((card) => card.tag.kind === "active" || card.tag.kind === "accepted").length;
  const offered = latest.size;
  return {
    cards: cards.slice(0, CARDS_SHOWN),
    more: Math.max(0, cards.length - CARDS_SHOWN),
    summary: cards.length
      ? [plural(cards.length, "property", "properties"), active ? plural(active, "active offer") : ""]
          .filter(Boolean)
          .join(" · ")
      : "",
    canCompare: offered >= 2,
  };
}

function contacts(input: CommandCenterInput) {
  const parties = input.participants ?? [];
  const people = dealPeople(input.deal, parties).map((person): ContactView => {
    const party = parties.find((entry) => !entry.actor && entry.name.trim() === person.name);
    return { ...person, phone: party?.phone?.trim() || null, email: party?.email?.trim() || null };
  });
  return { shown: people.slice(0, CONTACTS_SHOWN), rest: people.slice(CONTACTS_SHOWN) };
}

function touchpoints(input: CommandCenterInput): (TouchpointView & { at: string })[] {
  const day = (at: string) => {
    const date = new Date(at);
    return Number.isNaN(date.getTime()) ? "" : touchDay.format(date);
  };
  const entries: (TouchpointView & { at: string })[] = [];
  for (const entry of input.correspondence ?? []) {
    if (entry.kind === "email") {
      const text = plainText(entry.summary) || plainText(entry.subject);
      if (text)
        entries.push({
          kind: "email",
          text,
          at: entry.happened_at,
          source: `Email from ${entry.sender_name?.trim() || entry.sender} · ${day(entry.happened_at)}`,
        });
    } else {
      entries.push({
        kind: "meeting",
        text: plainText(entry.title) || "Meeting",
        at: entry.happened_at,
        source: `Meeting · ${day(entry.happened_at)}`,
      });
    }
  }
  for (const note of input.thread ?? []) {
    const text = plainText(note.text);
    if (text && note.created_at)
      entries.push({ kind: "note", text, at: note.created_at, source: `Note · ${day(note.created_at)}` });
  }
  for (const activity of input.activities ?? []) {
    const text = plainText(activity.summary);
    if (text && activity.occurred_at)
      entries.push({
        kind: "activity",
        text,
        at: activity.occurred_at,
        source: `Activity · ${day(activity.occurred_at)}`,
      });
  }
  return entries.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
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

export function dealCommandCenter(input: CommandCenterInput): CommandCenter {
  const plan = input.plan ?? null;
  const phaseViews = phases(input, plan);
  const index = trackIndex(input.deal.phase);
  const currentPhase = TRACK[Math.min(Math.max(index, 0), TRACK.length - 1)] ?? "research";
  const active = phaseViews.find((phase) => phase.state === "active")?.active ?? null;
  const properties = propertyCards(input);
  const recent = touchpoints(input)
    .slice(0, TOUCHPOINTS_SHOWN)
    .map(({ at: _, ...entry }) => entry);
  const stage = stageName(input.deal.phase) ?? "Stage not recorded";
  const holders = [
    ...new Set((input.proposal_ball_holders ?? []).map((holder) => holder.display_name.trim()).filter(Boolean)),
  ];
  const leading = properties.cards.find((card) => card.tag.kind === "active" || card.tag.kind === "accepted");
  return {
    dealName: input.deal.name,
    vitals: vitals(input, plan),
    phases: phaseViews,
    currentPhase,
    stand: {
      summary: summary(stage, active, leading, recent[0]),
      ballInCourt: holders.length ? holders.join(", ") : null,
      dates: criticalDates(plan, input.today),
    },
    properties,
    contacts: contacts(input),
    touchpoints: recent,
    askDoc: [
      properties.canCompare
        ? { label: "Compare LOIs", prompt: "Compare the LOIs on this deal." }
        : { label: "Next move", prompt: "What should I do next on this deal?" },
      { label: "Call prep", prompt: "Prep me for my next call on this deal." },
      { label: "Update portal", prompt: "Draft a client portal update for this deal." },
    ],
  };
}
