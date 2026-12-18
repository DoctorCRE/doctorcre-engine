import { withoutRecordCodes } from "../../../js/visual-system.js";

export type StageEntry = readonly [string, string];

export type LeadStageMove = {
  automatic?: boolean | null | undefined;
  undone?: boolean | null | undefined;
  to?: string | null | undefined;
  from?: string | null | undefined;
  event_id?: string | null | undefined;
};

export type LeadRecord = {
  id: string;
  registry_ref?: string | null | undefined;
  party_id?: string | null | undefined;
  stage?: string | null | undefined;
  do_not_contact?: boolean | null | undefined;
  suppressed?: boolean | null | undefined;
  merged_into?: string | null | undefined;
  deleted_at?: string | null | undefined;
  prospect_client_id?: string | null | undefined;
  prospect_engagement_status?: string | null | undefined;
  client_id?: string | null | undefined;
  linked_client?: boolean | null | undefined;
  is_client?: boolean | null | undefined;
  is_past_client?: boolean | null | undefined;
  is_deal?: boolean | null | undefined;
  deal_id?: string | null | undefined;
  doctor_name?: string | null | undefined;
  practice_name?: string | null | undefined;
  entity_name?: string | null | undefined;
  name?: string | null | undefined;
  specialty?: string | null | undefined;
  vertical?: string | null | undefined;
  plan_type?: string | null | undefined;
  city?: string | null | undefined;
  state?: string | null | undefined;
  owner?: string | null | undefined;
  market?: { name: string } | null | undefined;
  reachability?: unknown;
  last_stage_move?: LeadStageMove | null | undefined;
  created_at?: string | null | undefined;
  score?: number | string | null | undefined;
  [key: string]: unknown;
};

export type LeadFilters = {
  search?: string | undefined;
  stage?: string | undefined;
  reachability?: string | undefined;
  owner?: string | undefined;
  market?: string | undefined;
  specialty?: string | undefined;
  [key: string]: string | undefined;
};

export type LeadTimestamp = {
  seconds: number;
  fraction: string;
};

export type LeadCorrespondenceEntry = {
  kind: string;
  occurred_at: unknown;
  connected?: boolean | null | undefined;
  [key: string]: unknown;
};

export type MarketCountLocation<Place> = {
  place: Place;
  leadIds: string[];
  actionCount: number;
};

export type MarketCountGroup<Place> = {
  key: string;
  count: number;
  actionCount: number;
  locations: MarketCountLocation<Place>[];
  unlocatedIds: string[];
};

export const BOARD_STAGES: readonly StageEntry[] = Object.freeze([
  ["new", "New"],
  ["qualified", "Qualified"],
  ["outreach_active", "Outreach Active"],
  ["engaged", "Engaged"],
  ["nurture_drip", "Nurture"],
  ["opportunity", "Opportunity"],
]);

const stageLabels: StageEntry[] = BOARD_STAGES.map(([key, label]) => [
  key,
  label.charAt(0) + label.slice(1).toLowerCase(),
]);
export const FILTER_STAGES: StageEntry[] = [...stageLabels, ["archived", "Archived"]];
// The board shows five lanes; Nurture leads stay in List and the Stage filter.
export const LANE_STAGES: readonly StageEntry[] = Object.freeze(stageLabels.filter(([key]) => key !== "nurture_drip"));

const EXTRA_STAGE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  do_not_contact: "Do Not Contact",
  closed_lost: "Nurture",
  closed_won: "Converted to deal",
  active_deal: "Deal",
});

export const stageLabel = (stage: string): string =>
  FILTER_STAGES.find(([key]) => key === stage)?.[1] ||
  (Object.hasOwn(EXTRA_STAGE_LABELS, stage) ? EXTRA_STAGE_LABELS[stage] : undefined) ||
  "Unassigned";

export const normalizedStage = (lead: Pick<LeadRecord, "do_not_contact" | "stage">): string | null | undefined =>
  lead.do_not_contact
    ? "do_not_contact"
    : lead.stage === "nurture" || lead.stage === "closed_lost"
      ? "nurture_drip"
      : lead.stage;

// Ordered eligibility: suppression/tombstone, then exact lifecycle links,
// then terminal conversion stages. A name match is never an exclusion.
export function eligibleLead(lead: Partial<LeadRecord>): boolean {
  if (lead.suppressed || lead.merged_into || lead.deleted_at) return false;
  if (lead.prospect_client_id && lead.prospect_engagement_status === "inactive") return true;
  if (lead.client_id || lead.linked_client || lead.is_client || lead.is_past_client || lead.is_deal || lead.deal_id) {
    return false;
  }
  return lead.stage !== "active_deal" && lead.stage !== "closed_won";
}

const leadNames = (lead: Partial<LeadRecord>): (string | null | undefined)[] => [
  lead.doctor_name,
  lead.practice_name,
  lead.entity_name,
  lead.name,
];

function cleanTitle(value: string | null | undefined): string {
  return String(value || "")
    .replace(/\s*\((?:via|referral|referred)[^)]*\)/gi, "")
    .trim();
}

// Words an all-caps name keeps as spelled here: credentials, suffixes and acronyms stay upper, and
// Mac names keep their inner capital (a general Mac rule would misread Machado or Macon).
const SPELLINGS = new Map(
  [
    "US",
    "USA",
    "LLC",
    "PLLC",
    "LLP",
    "LP",
    "PC",
    "PA",
    "PLC",
    "DDS",
    "DMD",
    "MD",
    "DO",
    "DVM",
    "OD",
    "DC",
    "DPM",
    "NP",
    "II",
    "III",
    "IV",
    "MacArthur",
    "MacDonald",
    "MacGregor",
    "MacLeod",
    "MacMillan",
    "MacNeil",
    "MacPherson",
  ].map((word) => [word.toUpperCase(), word]),
);
const SMALL_WORDS = new Set(["of", "and", "the", "for"]);

// Read-time only: a name typed in all capitals reads in title case.
function titleCase(name: string): string {
  if (/\p{Ll}/u.test(name)) return name;
  return name.replace(/\p{L}+(?:['’]\p{L}+)*/gu, (word, at: number) => {
    const spelled = SPELLINGS.get(word);
    if (spelled) return spelled;
    const lower = word.toLowerCase();
    if (at > 0 && SMALL_WORDS.has(lower)) return lower;
    // MCDONALD reads McDonald, O'NEIL reads O'Neil, SMITH'S reads Smith's.
    return lower.replace(
      /^(mc)?(\p{L}(?:['’]\p{L})?)/u,
      (_, mc: string | undefined, head: string) => (mc ? "Mc" : "") + head.toUpperCase(),
    );
  });
}

export function leadName(lead: Partial<LeadRecord>): string | null {
  const named = leadNames(lead).map(cleanTitle).find(Boolean);
  return named ? titleCase(withoutRecordCodes(named)) : null;
}

export function leadTitle(lead: Partial<LeadRecord>): string {
  return (
    leadName(lead) ??
    `${lead.specialty || lead.vertical || "Practice"} ${lead.plan_type || "startup"}${lead.city ? ` in ${lead.city}` : ""}`
  );
}

// Owners read in the partners' order everywhere, as on Deals; anyone else follows by name.
const PARTNER_ORDER = ["joe", "dell"];
const partnerRank = (owner: string): number =>
  PARTNER_ORDER.includes(owner) ? PARTNER_ORDER.indexOf(owner) : PARTNER_ORDER.length;

export const ownerOrder = (owners: readonly (string | null | undefined)[]): string[] =>
  [...new Set(owners.filter((owner): owner is string => Boolean(owner)))].sort(
    (a, b) => partnerRank(a) - partnerRank(b) || a.localeCompare(b),
  );

export const leadMarket = (lead: Partial<LeadRecord>): string =>
  lead.market?.name.trim() || [lead.city, lead.state].filter(Boolean).join(", ");

export const marketKey = (lead: Partial<LeadRecord>): string => leadMarket(lead) || "Leads without a market";

export const specialtyKey = (lead: Partial<LeadRecord>): string =>
  lead.specialty?.trim() || lead.vertical?.trim() || "Specialty pending";

export const leadReachability = (lead: Partial<LeadRecord>): string | null | undefined => {
  if (lead.reachability === undefined) return "research";
  if (typeof lead.reachability !== "object" || lead.reachability === null || !("classification" in lead.reachability)) {
    return undefined;
  }
  const value = lead.reachability.classification;
  return typeof value === "string" || value === null ? value : undefined;
};

function matchesLeadFilters(lead: Partial<LeadRecord>, filters: LeadFilters, search: string): boolean {
  const stage = normalizedStage(lead);
  const stageMatches = filters.stage ? stage === filters.stage : BOARD_STAGES.some(([key]) => key === stage);
  if (!stageMatches) return false;
  if (filters.reachability && leadReachability(lead) !== filters.reachability) return false;
  if (filters.owner && (filters.owner === "unclaimed" ? Boolean(lead.owner) : lead.owner !== filters.owner)) {
    return false;
  }
  if (filters.market && marketKey(lead) !== filters.market) return false;
  if (filters.specialty && specialtyKey(lead) !== filters.specialty) return false;
  if (!search) return true;
  const searchable = [leadTitle(lead), lead.specialty, marketKey(lead), lead.party_id].join(" ").toLowerCase();
  return searchable.includes(search) || leadNames(lead).some((name) => Boolean(name?.toLowerCase().includes(search)));
}

export function visibleLeads<T extends Partial<LeadRecord> & { id: string }>(
  leads: readonly T[],
  filters: LeadFilters = {},
): T[] {
  const search = (filters.search || "").trim().toLowerCase();
  return leads.filter(eligibleLead).filter((lead) => matchesLeadFilters(lead, filters, search));
}

type QuietLeadProposal = {
  subject_type?: string | null | undefined;
  subject_id: string;
  ref?: string | null | undefined;
  [key: string]: unknown;
};

export function quietLeadIndex<T extends QuietLeadProposal>(proposals: readonly T[]): Map<string, T> {
  return new Map(
    proposals
      .filter((row) => row.subject_type === "lead")
      .flatMap((row): [string, T][] =>
        row.ref
          ? [
              [row.subject_id, row],
              [row.ref, row],
            ]
          : [[row.subject_id, row]],
      ),
  );
}

export function quietFollowUp<T>(
  index: ReadonlyMap<string, T>,
  lead: { id: string; registry_ref?: string | null | undefined },
): T | undefined {
  return index.get(lead.id) || (lead.registry_ref ? index.get(lead.registry_ref) : undefined);
}

export function marketCounts<T extends Partial<LeadRecord> & { id: string }, Place extends { id: string }>(
  leads: readonly T[],
  filters: LeadFilters = {},
  locate: (lead: T) => Place | null = () => null,
  followUp: (lead: T) => { days_overdue: number } | null | undefined = () => null,
): MarketCountGroup<Place>[] {
  const counts = new Map<
    string,
    {
      key: string;
      count: number;
      actionCount: number;
      locations: Map<string, MarketCountLocation<Place>>;
      unlocatedIds: string[];
    }
  >();
  for (const lead of visibleLeads(leads, filters)) {
    const place = locate(lead);
    const key = marketKey(lead);
    const overdueDays = followUp(lead)?.days_overdue;
    const needsAction = Number(!lead.owner || (overdueDays !== undefined && overdueDays > 0));
    const group = counts.get(key) ?? {
      key,
      count: 0,
      actionCount: 0,
      locations: new Map<string, MarketCountLocation<Place>>(),
      unlocatedIds: [],
    };
    if (place) {
      const location = group.locations.get(place.id) ?? { place, leadIds: [], actionCount: 0 };
      location.actionCount += needsAction;
      location.leadIds.push(lead.id);
      group.locations.set(place.id, location);
    } else {
      group.unlocatedIds.push(lead.id);
    }
    group.count += 1;
    group.actionCount += needsAction;
    counts.set(key, group);
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
    .map((group) => ({ ...group, locations: [...group.locations.values()] }));
}

export function leadTimestamp(value: unknown): LeadTimestamp | null {
  if (typeof value !== "string" || value.length > 64) return null;
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:Z|[+-](\d{2}):(\d{2}))$/.exec(value);
  if (!parts || parts[0] !== value) return null;
  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  const hour = Number(parts[4]);
  const minute = Number(parts[5]);
  const second = Number(parts[6]);
  const offsetHour = parts[8] === undefined ? Number.NaN : Number(parts[8]);
  const offsetMinute = parts[9] === undefined ? Number.NaN : Number(parts[9]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const monthDays = days[month - 1];
  if (
    monthDays === undefined ||
    !(
      day >= 1 &&
      day <= monthDays &&
      hour < 24 &&
      minute < 60 &&
      second < 60 &&
      (Number.isNaN(offsetHour) || (offsetHour < 24 && offsetMinute < 60))
    )
  ) {
    return null;
  }
  return { seconds: Date.parse(value.replace(/\.\d+/, "")) / 1000, fraction: (parts[7] || "").replace(/0+$/, "") };
}

function compareInstants(a: LeadTimestamp, b: LeadTimestamp): number {
  return a.seconds - b.seconds || (a.fraction < b.fraction ? -1 : a.fraction > b.fraction ? 1 : 0);
}

const STAGE_QUESTIONS: Readonly<Record<string, string>> = Object.freeze({
  new: "Why return this lead to New?",
  qualified: "What makes this lead qualified?",
  outreach_active: "What outreach has started?",
  engaged: "What contact has taken place?",
  nurture_drip: "What is the follow-up plan?",
  opportunity: "What space plans are confirmed?",
  archived: "Why has this lead ended?",
});

const EVIDENCE_REASONS: Readonly<Record<string, string>> = Object.freeze({
  email_in: "Reply received",
  meeting: "Meeting held",
  call: "Call completed",
  email_out: "Outreach sent",
});

export function stageReview<TEntry extends LeadCorrespondenceEntry>(
  detail: { correspondence?: readonly TEntry[] | null | undefined },
  target: string,
  now = Date.now(),
): { evidence: TEntry[]; question: string | null | undefined; reason: string | null | undefined } {
  const kinds =
    target === "engaged" ? ["email_in", "meeting", "call"] : target === "outreach_active" ? ["email_out"] : [];
  const current = leadTimestamp(new Date(now).toJSON());
  const evidence = (detail.correspondence ?? [])
    .map((entry) => ({ entry, instant: leadTimestamp(entry.occurred_at) }))
    .filter((item): item is { entry: TEntry; instant: LeadTimestamp } => {
      if (!kinds.includes(item.entry.kind)) return false;
      if (item.entry.kind === "call" && item.entry.connected !== true) return false;
      return item.instant !== null && current !== null && compareInstants(item.instant, current) <= 0;
    })
    .sort((a, b) => compareInstants(b.instant, a.instant))
    .slice(0, 3)
    .map(({ entry }) => entry);
  const first = evidence[0];
  return {
    evidence,
    question: evidence.length ? null : STAGE_QUESTIONS[target],
    reason: first ? EVIDENCE_REASONS[first.kind] : null,
  };
}

export function automaticMove(
  lead: Pick<LeadRecord, "last_stage_move" | "stage">,
): (LeadStageMove & { automatic: true; from: string; event_id: string }) | null {
  const move = lead.last_stage_move;
  if (!move?.automatic || move.undone || move.to !== lead.stage || !move.from || !move.event_id) return null;
  return { ...move, automatic: true, from: move.from, event_id: move.event_id };
}

export function undoReview(
  lead: Pick<LeadRecord, "last_stage_move" | "stage">,
  humanQuote = "",
): {
  stage: string;
  question: string;
  stage_review: { reason: string; evidence_ids: never[]; undo_event_id: string; human_quote: string };
} | null {
  const move = automaticMove(lead);
  if (!move || !(move.from === "closed_lost" || FILTER_STAGES.some(([key]) => key === move.from))) return null;
  return {
    stage: move.from,
    question: "Why undo this automatic stage move?",
    stage_review: {
      reason: "Undo automatic stage move",
      evidence_ids: [],
      undo_event_id: move.event_id,
      human_quote: humanQuote,
    },
  };
}
