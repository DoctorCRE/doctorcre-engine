// Made-up records that fill one screen for the spatial density specs.
import type { JsonValue } from "e2e";

type Json = { [key: string]: JsonValue };
type Board = Json & { deals: Json[] };
const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const day = (offset: number) => new Date(Date.UTC(2026, 11, 1 + offset)).toISOString().slice(0, 10);

export const chat = { id: uuid(7001), title: "Example lease timing", created_at: "2026-11-15T18:00:00Z" };
export const chatTurns: Json[] = Array.from({ length: 8 }, (_, index) => ({
  id: uuid(7100 + index),
  position: index + 1,
  created_at: "2026-11-15T18:00:00Z",
  question: `Example question ${index + 1} about the sample lease timeline?`,
  state: "answered",
  context: null,
  draft_review: null,
  waiting_reason: null,
  confirmation: null,
  idempotency_key: uuid(7200 + index),
  answer: {
    kind: "answer",
    proposal: null,
    sources: [],
    text: `Example answer ${index + 1}. The sample lease starts after the made-up permit review, and the example landlord expects the signed letter within two weeks.`,
  },
}));

export const knowledgeRevisions: Json[] = Array.from({ length: 30 }, (_, index) => ({
  item_id: uuid(8000 + index),
  version: 1,
  kind: index % 3 ? "rule_of_thumb" : "lender_term",
  title: `Example knowledge ${String(index + 1).padStart(2, "0")}`,
  notes: null,
  status: index % 3 === 0 ? "approved" : index % 3 === 1 ? "proposed" : "draft",
  current: index % 3 === 0,
  private: false,
  vendor_party_id: null,
  loan_program: null,
  measure: null,
  unit: null,
  amount: null,
  upper_amount: null,
  denominator: null,
  denominator_unit: null,
  age_band: null,
  effective_on: "2026-11-19",
  last_checked_on: "2026-11-19",
  expires_on: null,
  approved_by: null,
  approved_at: null,
  changed_by: "dell",
  changed_by_job: null,
  changed_at: "2026-11-19T15:00:00Z",
  due_on: null,
  stale_reasons: [],
  sources: [
    {
      id: uuid(8100 + index),
      locator: "Example notes",
      observed_on: "2026-11-19",
      document_id: null,
      activity_id: null,
      deal_id: null,
    },
  ],
  topics: [{ topic: "deal_workflow" }],
  steps: [],
  scopes: [],
}));

export const anniversaries: Json[] = Array.from({ length: 20 }, (_, index) => ({
  client_id: uuid(9000 + index),
  client_name: `Example Client ${index + 1}`,
  deal_id: uuid(9100 + index),
  deal_name: `Example Office ${index + 1}`,
  closed_on: `${2020 + (index % 5)}-${day(index).slice(5)}`,
  anniversary_on: day(index),
  days_until: index,
  years: 6 - (index % 5),
}));

/** One Calendar List page of critical dates, so a phone has an agenda to open on. */
export const calendarList: Json = {
  schema_version: "calendar-list.v1",
  as_of: "2026-12-03",
  next_cursor: null,
  items: Array.from({ length: 12 }, (_, index) => ({
    id: uuid(9200 + index),
    source_kind: "critical_date",
    owner: index % 2 ? "dell" : "joe",
    title: `Example deadline ${index + 1}`,
    instruction: null,
    due_on: day(index),
    hold_until: null,
    record_id: uuid(9300 + index),
    record_kind: "deal",
    record_label: `Example Office ${index + 1}`,
    group_key: day(index),
    group_label: day(index),
    beside: `deal:${uuid(9300 + index)}`,
    beside_source: `critical_date:${uuid(9200 + index)}`,
    open_url: null,
  })),
};

const meeting = (index: number) => ({
  key: `spatial-meeting-${index}`,
  title: `Example site visit ${index + 1}`,
  start: `${day(index * 2)}T15:00:00Z`,
  end: `${day(index * 2)}T15:30:00Z`,
  location: null,
  organizer: { name: "Example Organizer", email: null },
  attendees: [],
  attendee_count: 0,
  all_day: false,
  recurring: false,
  time_changed: false,
  times: [],
  conflict: false,
  schedule_conflict: false,
  schedule_conflicts: [],
  schedule_conflicts_omitted: 0,
  context_label: null,
  open_url: null,
  possible_deals: [],
});
/** A December of meetings for both partners, so the month grid has work in it. */
export const calendarMeetings: Json = {
  ok: true,
  schema_version: "calendar-meetings.v1",
  from: "2026-11-29",
  to: "2027-01-02",
  meetings: ["joe", "dell"].map((partner, offset) => ({
    partner,
    name: partner === "joe" ? "Fixture Owner One" : "Fixture Owner Two",
    state: "ready",
    reason: null,
    observed_at: "2026-12-03T18:00:00Z",
    meetings_may_be_missing: false,
    notes: [],
    items: Array.from({ length: 6 }, (_, index) => meeting(index * 2 + offset)),
  })),
  tours: { state: "empty", reason: null, items: [] },
};

export const longName = "Demo Pediatric and Family Dentistry Relocation at the Example Harbor Medical Plaza";
/** The board seed with one more deal whose name and client run past 80 characters. */
export const withLongDeal = (board: Board): Board => ({
  ...board,
  deals: [
    ...board.deals,
    { ...board.deals[0], id: "spatial-long", name: longName, client_name: longName, attention: null },
  ],
});

const phases = ["On Deck", "Research", "Negotiation", "Legal", "Diligence", "Closing"];
/** The board seed with six more open deals in each phase, near the 38 open deals of a busy week. */
export const withBusyBoard = (board: Board): Board => ({
  ...board,
  deals: [
    ...board.deals,
    ...Array.from({ length: phases.length * 6 }, (_, index) => ({
      ...board.deals[0],
      id: `spatial-busy-${index + 1}`,
      name: `Demo Busy Practice ${index + 1}`,
      phase: phases[index % phases.length] ?? "On Deck",
      owner: index % 2 ? "dell" : "joe",
      attention: null,
      operating_state: "active",
      outcome: null,
      closed_on: null,
      invoiced_on: null,
    })),
  ],
});

/**
 * The board seed down to two open local deals: a quiet week with most phases empty.
 * The fixture client files the seed's first five deals under National Accounts, so they stay off the local board.
 */
export const withSparseBoard = (board: Board): Board => ({
  ...board,
  deals: [...board.deals.slice(0, 5), ...board.deals.filter((deal) => ["d14", "d20"].includes(String(deal.id)))],
});

/** A busy board with a long Closed history and a long Parked list, to open both at once. */
export const withFullBoard = (board: Board): Board => {
  const busy = withBusyBoard(board);
  const deal = (index: number, fields: Json): Json => ({
    ...board.deals[0],
    name: `Demo ${fields.operating_state === "parked" ? "Parked" : "Won"} Practice ${index + 1}`,
    owner: index % 2 ? "dell" : "joe",
    attention: null,
    outcome: null,
    closed_on: null,
    invoiced_on: null,
    ...fields,
  });
  return {
    ...busy,
    deals: [
      ...busy.deals,
      ...Array.from({ length: 16 }, (_, index) =>
        deal(index, {
          id: `spatial-won-${index + 1}`,
          phase: "Closed",
          outcome: "won",
          operating_state: "active",
          closed_on: day(-index - 1),
        }),
      ),
      ...Array.from({ length: 24 }, (_, index) =>
        deal(index, {
          id: `spatial-parked-${index + 1}`,
          phase: phases[index % phases.length] ?? "On Deck",
          operating_state: "parked",
          parking_reason: "client_paused",
        }),
      ),
    ],
  };
};

const homeCard = (index: number, fields: Json = {}): Json => ({
  item_id: `next_action:${uuid(6000 + index)}`,
  card_id: `next_action:${uuid(6000 + index)}`,
  source_type: "next_action",
  source_id: uuid(6000 + index),
  source_version: "1",
  base_version: "1:0:inbox",
  source_state: "needs_attention",
  title: `Example step ${index + 1} for the sample practice`,
  why: "The sample practice asked for it.",
  primary_action: "Mark done",
  activity_at: "2026-11-24T15:00:00Z",
  completed_at: null,
  due_on: day(index % 5),
  hold_until: null,
  snoozed_until: null,
  disposition: "inbox",
  section: "inbox",
  unseen: false,
  context_label: `Example Dental ${index + 1}`,
  open_url: `/deals?deal=${uuid(6500)}&focus=next-step&step=${uuid(6000 + index)}`,
  deal_id: uuid(6500),
  kind_label: "Task",
  action_id: uuid(6000 + index),
  action_version: 1,
  merged_source_ids: [uuid(6000 + index)],
  waiting_version: 0,
  waiting_on: null,
  source_activity: null,
  undo_completion: false,
  returns_at: null,
  waiting_reason: null,
  days_late: null,
  late_label: null,
  tile: "reminders",
  ...fields,
});
const group = (items: Json[]) => ({ count: items.length, items });
/** A busy Home: steps due, replies to review and deals in the weekly review. */
export const homeDashboard: Json = {
  ok: true,
  schema_version: "home-inbox.v6",
  reminders: group(Array.from({ length: 10 }, (_, index) => homeCard(index))),
  inbox: group(
    Array.from({ length: 8 }, (_, index) =>
      homeCard(20 + index, {
        item_id: `suggestion:${uuid(6020 + index)}`,
        card_id: `suggestion:${uuid(6020 + index)}`,
        source_type: "email_proposal",
        action_id: null,
        action_version: null,
        deal_id: null,
        open_url: null,
        kind_label: "Suggestion",
        primary_action: "Review suggestions",
        tile: "inbox",
        title: `Send your reply to example practice ${index + 1}`,
      }),
    ),
  ),
  waiting: group([]),
};
export const homeMeetings: Json[] = Array.from({ length: 4 }, (_, index) => ({
  title: `Sample site visit ${index + 1}`,
  start: `2026-12-03T${14 + index}:00:00Z`,
  end: `2026-12-03T${14 + index}:30:00Z`,
}));

/** A production-sized Home: every tile holds more rows than its frame, so each must scroll inside itself. */
export const homeHeavyDashboard: Json = {
  ok: true,
  schema_version: "home-inbox.v6",
  reminders: group(
    Array.from({ length: 16 }, (_, index) =>
      homeCard(40 + index, {
        title: `Example heavy step ${index + 1} for the sample practice`,
        due_on: index % 4 === 3 ? null : day(index % 3),
        days_late: index % 4 === 0 ? 2 : null,
      }),
    ),
  ),
  inbox: group(
    Array.from({ length: 14 }, (_, index) =>
      homeCard(60 + index, {
        item_id: `suggestion:${uuid(6060 + index)}`,
        card_id: `suggestion:${uuid(6060 + index)}`,
        source_type: "email_proposal",
        action_id: null,
        action_version: null,
        deal_id: null,
        open_url: null,
        kind_label: "Suggestion",
        primary_action: "Review suggestions",
        tile: "inbox",
        title: `Review the sample landlord's reply ${index + 1}`,
      }),
    ),
  ),
  waiting: group(
    Array.from({ length: 5 }, (_, index) =>
      homeCard(80 + index, {
        title: `Waiting on the sample landlord ${index + 1}`,
        section: "snoozed",
        disposition: "snoozed",
        snoozed_until: "2026-12-07T14:00:00Z",
        returns_at: "2026-12-07T14:00:00Z",
        waiting_reason: "Snoozed",
        primary_action: null,
        tile: "waiting",
      }),
    ),
  ),
};
/** The heavy Home with a long attention sweep, whose open list must scroll inside its own frame. */
export const homeSweepDashboard: Json = {
  ...homeHeavyDashboard,
  attention_sweep: {
    scheduled_at: "2026-12-03T14:00:00Z",
    label: "Sample sweep",
    item_count: 42,
    item_ids: Array.from({ length: 42 }, (_, index) => `suggestion:${uuid(9000 + index)}`),
  },
};
export const homeHeavyMeetings: Json[] = Array.from({ length: 8 }, (_, index) => ({
  title: `Sample planning meeting ${index + 1}`,
  start: `2026-12-03T${String(13 + index).padStart(2, "0")}:00:00Z`,
  end: `2026-12-03T${String(13 + index).padStart(2, "0")}:45:00Z`,
}));
export const homeCriticalDates: Json = {
  schema_version: "calendar-critical-dates.v1",
  critical_dates: Array.from({ length: 7 }, (_, index) => ({
    id: uuid(6900 + index),
    deal_id: uuid(6500),
    deal_name: `Example Dental ${index + 1}`,
    kind: index % 2 ? "Rent starts" : "Due diligence ends",
    due_on: day(2 + index * 2),
    done: false,
  })),
};

/** One deal with every workspace tab full, the representative population for flows B3 (owner, F30). */
export const populatedDealId = uuid(9001);
const dealPhase = { phase: "research", from_on: day(-7), to_on: null, expected_from_on: null, expected_to_on: day(16) };
const planRows: Json[] = Array.from({ length: 60 }, (_, index) => ({
  id: `spatial-plan-${index + 1}`,
  kind: "todo",
  phase: "research",
  label: `Example plan step ${index + 1}`,
  state: index ? "expected" : "current",
  day: index + 1,
  typical_days: 7,
  from_on: day(index % 16),
  expected_from_on: day(index % 16),
  expected_to_on: day((index % 16) + 7),
}));
const dealFiles: Json[] = Array.from({ length: 24 }, (_, index) => {
  const name = `Example document ${String(index + 1).padStart(2, "0")}.pdf`;
  return {
    id: uuid(9100 + index),
    document_id: uuid(9100 + index),
    display_name: name,
    filename: name,
    name,
    version: 1,
    document_type: null,
    page_count: null,
    content_hash: "a".repeat(64),
    stored_at: "2026-12-01T12:00:00Z",
  };
});
const checklistItem = (index: number) => ({
  id: uuid(9200 + index),
  todo_key: `spatial_${index}`,
  label: `Example to-do ${index}`,
  title: `Example to-do ${index}`,
  text: `Example to-do ${index}`,
  status: "due",
  done: false,
  completed: false,
  phase: "research",
  sort_order: index,
  position: index,
});
export const populatedDealRoom: Json = {
  id: populatedDealId,
  deal_id: populatedDealId,
  name: "Example Populated Practice Relocation",
  phase: "research",
  owner: "joe",
  client_id: uuid(9002),
  client_name: "Example Populated Dental Group",
  version: 1,
  base_version: 1,
  seen: 7,
  kind: "lease",
  type: "relocation",
  reason: "start_up",
  operating_state: "active",
  lane: "territory",
  workspace_kind: "team",
  next_deal_saves: true,
  market: "Example market",
  last_touch: day(0),
  next_date: day(0),
  next_step: "Example review",
  outcome: null,
  closed_on: null,
  invoiced_on: null,
  timeline: {
    phase_spans: [dealPhase],
    rows: planRows.slice(0, 1),
    arrows: [],
    dates: [],
    at_risk_count: 0,
    expected_signing_on: day(23),
    stale: null,
  },
  properties: [{ id: uuid(9003), name: "Example stop", address: "100 Example Way" }],
  email_follow_ups: [],
  correspondence: Array.from({ length: 20 }, (_, index) => ({
    kind: "email",
    activity_id: uuid(8990 - index),
    subject: `Example lease email ${index + 1}`,
    sender_name: "Example Broker",
    happened_at: `${day(-index)}T12:00:00Z`,
  })),
  events: [],
  next_actions: Array.from({ length: 8 }, (_, index) => ({
    id: uuid(9300 + index),
    description: `Example deliverable ${index + 1}`,
    owner: "joe",
    due_on: day(index),
    status: "open",
    hold_until: null,
  })),
  critical_dates: Array.from({ length: 8 }, (_, index) => ({
    id: uuid(9400 + index),
    kind: "loi_expiry",
    due_on: day(index),
    note: `Example LOI clause ${index + 4}`,
    status: "open",
  })),
  thread: Array.from({ length: 60 }, (_, index) => ({
    id: uuid(9500 + index),
    kind: "note",
    summary: `Example activity ${index + 1}`,
    text: `Example activity ${index + 1}`,
    at: `${day(-index)}T11:00:00Z`,
    recorded_at: `${day(-index)}T11:00:00Z`,
    actor: index % 2 ? "dell" : "joe",
    by: index % 2 ? "dell" : "joe",
  })),
  checklist: {
    schema_version: "deal-checklist.v1",
    template_state: "current",
    phases: [{ id: "research", items: [1, 2, 3].map(checklistItem) }],
  },
  attention: { reason: "A next step is late.", since: day(0) },
  plan: {
    phases: [dealPhase],
    rows: planRows,
    arrows: [],
    expected_signing_on: day(23),
    stale: null,
    own_dates: {},
    base_version: 1,
  },
  client_portal_url: "https://website.example.test/spatial",
  items: [1, 2, 3].map((index) => ({ ...checklistItem(index), status: "open" })),
  documents: dealFiles,
  attachments: dealFiles,
};
export const populatedTours: Json = {
  tours: Array.from({ length: 24 }, (_, index) => ({
    id: uuid(9600 + index),
    deal_id: populatedDealId,
    revision: 1,
    planned_on: day(index + 1),
    planned_start_time: "09:15",
    notes: `Example site visit ${index + 1}`,
    completed_activity_id: null,
    cancelled_at: null,
    stops: [{ property_id: uuid(9003), name: "Example stop", address: "100 Example Way", position: 1 }],
  })),
  past_tours: [],
};

/**
 * A deal well into Legal with every Overview section full, shaped like a real working deal (owner, 2026-12-04):
 * 32 to-dos across the phases, committed, proposed and late dates, an overdue step, a call follow-up and suggestions.
 */
export const fullDealId = uuid(9801);
const todoStates: [phase: string, statuses: string[]][] = [
  ["pending", ["complete", "complete", "complete", "complete"]],
  ["research", ["complete", "complete", "skipped", "complete"]],
  ["site_selection", ["complete", "complete", "complete", "skipped", "complete", "complete"]],
  ["negotiation", ["complete", "complete", "skipped", "complete", "complete", "not_recorded"]],
  ["legal", ["complete", "complete", "overdue", "not_recorded", "not_recorded", "not_recorded"]],
  ["due_diligence", []],
  ["closing", ["upcoming", "upcoming", "upcoming", "upcoming"]],
  ["closed", ["upcoming", "upcoming"]],
];
const todoLabels = [
  "Example engagement agreement",
  "Example space needs worksheet",
  "Example market survey sent",
  "Example tour recap to the client",
  "Example letter of intent version",
  "Example landlord counter reviewed",
];
const fullChecklist: Json = {
  schema_version: "deal-checklist.v1",
  template_state: "current",
  due_items: [],
  phases: todoStates.map(([phase, statuses]) => ({
    id: phase,
    items: statuses.map((status, index) => ({
      id: `${phase}_todo_${index}`,
      label: `${todoLabels[index % todoLabels.length]} ${index + 1}`,
      status,
      due_on: status === "overdue" ? day(-3) : null,
    })),
  })),
};
const fullStep = (index: number, description: string, due_on: string, extra: Json = {}) => ({
  id: uuid(9810 + index),
  owner: index % 2 ? "dell" : "joe",
  description,
  due_on,
  status: "open",
  change_id: 2,
  set_by: index % 2 ? "Dell" : "Joe",
  set_at: `${day(-6)}T15:00:00Z`,
  hold_until: null,
  ...(typeof extra === "object" && extra !== null ? extra : {}),
});
export const fullDealRoom: Json = {
  id: fullDealId,
  deal_id: fullDealId,
  name: "Demo Lakeside Orthodontics Relocation",
  phase: "legal",
  owner: "joe",
  client_id: uuid(9802),
  client_name: "Demo Lakeside Orthodontics",
  version: 3,
  base_version: 3,
  seen: 12,
  kind: "lease",
  type: "relocation",
  reason: "relocation",
  operating_state: "active",
  workspace_kind: "team",
  next_deal_saves: true,
  market: "Example market",
  outcome: null,
  closed_on: null,
  invoiced_on: null,
  properties: [{ id: uuid(9803), name: "Demo Harbor Plaza", address: "300 Example Harbor Way" }],
  participants: [
    { role: "client_contact", name: "Dr. Demo Contact", party_id: uuid(9804) },
    { role: "landlord_rep", name: "Demo Landlord Broker", party_id: uuid(9805) },
    { role: "attorney", name: "Demo Law Office", party_id: uuid(9806) },
  ],
  next_actions: [
    fullStep(0, "Send the redlined lease back to the landlord's attorney with the client's comments", day(-2)),
    fullStep(1, "Call the landlord about the tenant improvement allowance schedule", day(1), { set_from: "call" }),
    fullStep(2, "Confirm the client's space need and parking count", day(4)),
    fullStep(3, "Share the signed letter of intent", day(-9), { status: "done", done_on: day(-8) }),
  ],
  workflow_suggestions: [
    {
      proposal_id: uuid(9820),
      what: "Order the example estoppel certificate",
      owner: "joe",
      due_on: day(6),
      evidence: "The Legal playbook lists it once the lease draft is out.",
    },
  ],
  email_follow_ups: [
    {
      proposal_id: uuid(9821),
      kind: "next_step",
      what: "Send the demo floor plan to the client",
      owner: "dell",
      due_on: day(3),
      email: {
        activity_id: uuid(9822),
        subject: "Demo floor plan revision",
        sender_name: "Demo Landlord Broker",
        happened_at: `${day(-1)}T14:00:00Z`,
        summary: "The landlord shared a revised demo floor plan for review.",
      },
    },
  ],
  critical_dates: [
    { id: uuid(9830), kind: "loi_expiry", due_on: day(-2), status: "open", note: "Example LOI clause 4" },
    { id: uuid(9831), kind: "due_diligence", due_on: day(9), status: "open" },
    {
      id: uuid(9832),
      kind: "rent_start",
      due_on: "2027-03-01",
      status: "proposed",
      note: "Read from the example lease",
    },
    { id: uuid(9833), kind: "lease_end", due_on: "2034-02-28", status: "open", source: "Example lease, page 3" },
  ],
  correspondence: [],
  events: [],
  documents: [],
  thread: Array.from({ length: 14 }, (_, index) => ({
    id: uuid(9840 + index),
    kind: "note",
    text: `Example update ${index + 1}`,
    actor: index % 2 ? "dell" : "joe",
    created_at: `${day(-index)}T16:00:00Z`,
  })),
  checklist: fullChecklist,
  invoice: { trigger: "lease_signed", triggered_on: null, payments: [] },
  attention: { reason: "A next step is late.", since: day(-2) },
  plan: {
    phases: [{ phase: "legal", from_on: day(-12), to_on: null, expected_from_on: null, expected_to_on: day(14) }],
    rows: [],
    arrows: [],
    expected_signing_on: day(20),
    stale: null,
    own_dates: {},
    base_version: 3,
  },
  client_portal_url: null,
  items: [],
};

/** Twenty-four national accounts, the representative population for flows B7 (owner, F30). */
export const withManyAccounts = (board: Json & { accounts: Json[] }): Json => ({
  ...board,
  accounts: Array.from({ length: 24 }, (_, index) => ({
    account_client_id: uuid(9700 + index),
    account_client_ref: `EXAMPLE-ACCOUNT-${String(index + 1).padStart(3, "0")}`,
    account_name: `Example National Practice ${index + 1}`,
    account_owner: index % 2 ? "dell" : "joe",
    base_version: 1,
    client_version: 1,
    open_deals: (index % 5) + 1,
    attention_deals: index % 2,
    overdue_deals: index % 3,
    stale_deals: 0,
    parked_deals: 0,
    last_review_at: null,
  })),
});

const playbookLabels = [
  "Confirm the brief",
  "Review next steps",
  "Check the milestone",
  "File supporting material",
  "Coordinate the review",
  "Record the decision",
  "Send the update",
  "Verify the details",
  "Prepare the handoff",
];
const playbookPhases = ["pending", "research", "site_selection", "negotiation", "legal", "due_diligence", "closing"];
/** The sample playbook grown to 63 steps across the seven phases, the representative population for flows B5. */
export const withManySteps = (playbook: Json & { steps: Json[] }): Json => {
  const sample = playbook.steps[0]?.placements;
  const placement =
    Array.isArray(sample) && sample[0] && typeof sample[0] === "object" && !Array.isArray(sample[0]) ? sample[0] : {};
  return {
    ...playbook,
    steps: [
      ...playbook.steps,
      ...playbookPhases.flatMap((phase, phaseIndex) =>
        playbookLabels.slice(0, phaseIndex < 4 ? 8 : 9).map((label, index) => ({
          todo_key: `spatial_${phase}_${index}`,
          completion_mode: "partner_checked",
          placements: [
            {
              ...placement,
              phase,
              position: index + 4,
              label: `${label} ${phaseIndex + 1}.${index + 1}`,
              subtasks: [],
              coaching: [],
              resources: [],
            },
          ],
        })),
      ),
    ],
  };
};

/**
 * A closed lease deal whose Plan is full, shaped like the busiest real plan (owner, 2026-12-04): all eight phases, 53
 * to-dos in every state, a long recorded step and a short open one, a phase span out of order, a recorded link that
 * runs back in time, a cleared date, and lease dates years past the work.
 */
export const fullPlanId = uuid(9851);
type Todo = [state: string, from?: number | null, to?: number | null, typical?: number];
const nr: Todo = ["not_recorded"];
const skip: Todo = ["skipped"];
const planTodos: [phase: string, todos: Todo[]][] = [
  ["pending", [nr, nr, nr, nr, nr, ["finished", -140, -140], nr]],
  ["research", [nr, ["finished", -140, -140, 7], nr, skip, skip, nr]],
  [
    "site_selection",
    [
      ["finished", -139, -125, 7],
      ["finished", -124, -124],
      ["finished", -125, -125],
      ["finished", -125, -125],
      nr,
      nr,
      nr,
      nr,
      ["finished", -125, -118, 12],
      ["finished", -98, -98],
    ],
  ],
  [
    "negotiation",
    [
      nr,
      ["finished", -98, -98],
      ["finished", -116, -98, 14],
      ["finished", -98, -97, 21],
      ["finished", -97, -92, 20],
      skip,
      skip,
      ["finished", -90, -90],
      nr,
      ["finished", -92, -92],
      skip,
    ],
  ],
  [
    "legal",
    [
      ["finished", -90, -78, 10],
      ["finished", -78, -77, 21],
      ["finished", -77, -75, 10],
      ["finished", -75, -75],
      ["finished", -75, -75, 14],
      skip,
      skip,
    ],
  ],
  [
    "closing",
    [
      ["finished", -75, -61, 10],
      ["finished", -61, 2, 6],
      ["not_recorded", null, null, 7],
      nr,
      nr,
      nr,
      skip,
      ["finished", -61, -61],
      ["expected", null, 29, 90],
      ["finished", -71, -71],
    ],
  ],
  [
    "closed",
    [
      ["finished", null, -71, 3],
      ["current", 2, 32, 30],
    ],
  ],
];
const planLabels = [
  "Demo intake call",
  "Demo requirement worksheet with the practice's long list of rooms and equipment",
  "Demo survey",
  "Demo shortlist review",
  "Demo landlord outreach",
  "Demo terms comparison",
  "Demo counsel review",
];
const fullPlanRows: Json[] = planTodos.flatMap(([phase, todos]) =>
  todos.map(([state, from, to, typical], index) => {
    const base = {
      kind: "todo",
      id: `demo_${phase}_${index}`,
      phase,
      label: `${planLabels[index % planLabels.length]} ${index + 1}`,
      typical_days: typical ?? null,
      state,
    };
    if (state === "finished") return { ...base, from_on: from == null ? null : day(from), to_on: day(to ?? 0) };
    if (state === "current") return { ...base, from_on: day(from ?? 0), day: 1, expected_to_on: day(to ?? 0) };
    if (state === "expected") return { ...base, expected_from_on: null, expected_to_on: day(to ?? 0) };
    if (state === "skipped") return { ...base, skip_reason: "Example: not needed for this lease" };
    return base;
  }),
);
const fullPlanChain = [
  "demo_research_1",
  "demo_site_selection_0",
  "demo_site_selection_8",
  "demo_negotiation_2",
  "demo_negotiation_3",
  "demo_negotiation_4",
  "demo_legal_0",
  "demo_legal_1",
  "demo_legal_2",
  "demo_legal_4",
  "demo_closing_0",
  // Recorded out of order: this to-do finished after the one it leads to, so the link runs back in time.
  "demo_closing_1",
  "demo_closed_0",
  "demo_closed_1",
];
const fullPlanSteps = [
  { id: uuid(9852), owner: "joe", state: "done", from: -75, to: -73, done: -16 },
  { id: uuid(9853), owner: "joe", state: "open", from: 2, to: 6, done: null },
];
export const fullPlanRoom: Json = {
  ...fullDealRoom,
  id: fullPlanId,
  deal_id: fullPlanId,
  name: "Demo Bayside Family Practice Lease",
  client_name: "Demo Bayside Family Practice",
  phase: "closed",
  invoiced_on: day(-71),
  attention: null,
  checklist: { ...fullChecklist, phases: [] },
  next_actions: [
    {
      ...fullStep(
        0,
        "Walk the demo client through the landlord's redlines on the example suite, then answer",
        day(-73),
      ),
      id: fullPlanSteps[0]?.id ?? null,
      status: "done",
      done_on: day(-16),
      change_id: null,
    },
    {
      ...fullStep(1, "Follow up with the demo landlord broker on the remaining example commission balance", day(6)),
      id: fullPlanSteps[1]?.id ?? null,
      owner: "joe",
      change_id: 4,
    },
  ],
  critical_dates: [],
  plan: {
    phases: [
      ...(
        [
          ["pending", -160, -140],
          ["research", -140, -139],
          ["site_selection", -139, -116],
          ["negotiation", -116, -90],
          ["legal", -90, -75],
          ["due_diligence", -61, -61],
          ["closing", -75, -61],
        ] satisfies [string, number, number][]
      ).map(([phase, from, to]) => ({
        phase,
        from_on: day(from),
        to_on: day(to),
        expected_from_on: null,
        expected_to_on: null,
      })),
      { phase: "closed", from_on: day(-61), to_on: null, expected_from_on: null, expected_to_on: day(32) },
    ],
    rows: [
      ...fullPlanRows,
      ...fullPlanSteps.map(({ id, owner, state, from, to, done }) => ({
        kind: "step",
        id: `step:${id}`,
        phase: state === "done" ? "closing" : "closed",
        owner,
        state,
        from_on: day(from),
        to_on: day(to),
        done_on: done === null ? null : day(done),
        label: "",
      })),
      {
        kind: "critical_date",
        id: `critical-date:${uuid(9854)}`,
        phase: "closing",
        on: day(-61),
        status: "cleared",
        at_risk: false,
        label: "Demo commencement",
      },
      {
        kind: "critical_date",
        id: `critical-date:${uuid(9855)}`,
        phase: null,
        on: day(31),
        status: "open",
        at_risk: false,
        label: "Demo rent start",
      },
      {
        kind: "critical_date",
        id: `critical-date:${uuid(9856)}`,
        phase: null,
        on: "2033-07-04",
        status: "open",
        at_risk: false,
        label: "Demo option notice",
      },
      {
        kind: "critical_date",
        id: `critical-date:${uuid(9857)}`,
        phase: null,
        on: "2033-12-31",
        status: "open",
        at_risk: false,
        label: "Demo lease end",
      },
    ],
    arrows: [
      ...fullPlanChain.slice(1).map((to, index) => ({ from: fullPlanChain[index] ?? "", to, at_risk: false })),
      { from: "demo_closing_0", to: `critical-date:${uuid(9854)}`, at_risk: false },
    ],
    expected_signing_on: day(-75),
    stale: null,
    own_dates: {},
    base_version: 0,
  },
};

/** The full deal in Legal with its forecast: a late step, an at-risk deadline, a proposed date and a forecast gap. */
export const activePlanId = uuid(9861);
const activeDeadline = `critical-date:${uuid(9862)}`;
const activeTodo = (id: string, phase: string, label: string, fields: Json) => ({
  kind: "todo",
  id,
  phase,
  label,
  typical_days: 7,
  ...fields,
});
export const activePlanRoom: Json = {
  ...fullDealRoom,
  id: activePlanId,
  deal_id: activePlanId,
  next_actions: [
    { ...fullStep(0, "Send the redlined demo lease back with the client's comments", day(-2)), id: uuid(9863) },
    { ...fullStep(1, "Call the demo landlord about the allowance schedule", day(1)), id: uuid(9864) },
  ],
  plan: {
    phases: [
      { phase: "pending", from_on: day(-60), to_on: day(-52), expected_from_on: null, expected_to_on: null },
      { phase: "research", from_on: day(-52), to_on: day(-40), expected_from_on: null, expected_to_on: null },
      { phase: "site_selection", from_on: day(-40), to_on: day(-25), expected_from_on: null, expected_to_on: null },
      { phase: "negotiation", from_on: day(-25), to_on: day(-12), expected_from_on: null, expected_to_on: null },
      { phase: "legal", from_on: day(-12), to_on: null, expected_from_on: null, expected_to_on: day(14) },
      { phase: "closing", from_on: null, to_on: null, expected_from_on: day(14), expected_to_on: day(30) },
    ],
    rows: [
      activeTodo("demo_intake", "pending", "Demo intake call", {
        state: "finished",
        from_on: day(-60),
        to_on: day(-55),
      }),
      activeTodo("demo_survey", "site_selection", "Demo survey", {
        state: "finished",
        from_on: day(-40),
        to_on: day(-30),
      }),
      activeTodo("demo_terms", "negotiation", "Demo terms comparison", {
        state: "finished",
        from_on: day(-25),
        to_on: day(-12),
      }),
      activeTodo("demo_draft", "legal", "Demo draft to counsel", {
        state: "current",
        from_on: day(-12),
        day: 14,
        expected_to_on: day(4),
      }),
      activeTodo("demo_review", "legal", "Demo counsel review of the long example exhibit list", {
        state: "expected",
        expected_from_on: day(4),
        expected_to_on: day(11),
      }),
      activeTodo("demo_sign", "legal", "Demo lease signing", {
        state: "expected",
        expected_from_on: day(11),
        expected_to_on: day(14),
      }),
      activeTodo("demo_access", "closing", "Demo access dates", { state: "undated", typical_days: null }),
      {
        kind: "step",
        id: `step:${uuid(9863)}`,
        phase: "legal",
        owner: "joe",
        state: "late",
        from_on: day(-6),
        to_on: day(-2),
        done_on: null,
        label: "",
        change_id: 2,
      },
      {
        kind: "step",
        id: `step:${uuid(9864)}`,
        phase: "legal",
        owner: "dell",
        state: "open",
        from_on: day(-1),
        to_on: null,
        done_on: null,
        label: "",
        change_id: 2,
      },
      {
        kind: "critical_date",
        id: activeDeadline,
        phase: "legal",
        on: day(9),
        status: "open",
        at_risk: true,
        label: "Demo LOI expiry",
      },
      {
        kind: "critical_date",
        id: `critical-date:${uuid(9865)}`,
        phase: null,
        on: "2027-03-01",
        status: "proposed",
        at_risk: false,
        label: "Demo rent start",
      },
    ],
    arrows: [
      { from: "demo_terms", to: "demo_draft", at_risk: false },
      { from: "demo_draft", to: "demo_review", at_risk: false },
      { from: "demo_review", to: "demo_sign", at_risk: false },
      { from: "demo_review", to: activeDeadline, at_risk: true },
    ],
    expected_signing_on: day(14),
    stale: null,
    forecast_gap: { reason: "missing_todo_length", todo_key: "demo_access", label: "Demo access dates" },
    own_dates: { demo_sign: day(14) },
    base_version: 3,
  },
};

/**
 * A working deal's Activity, shaped like the real deals the owner reads (2026-12-04): long notes with dash lists,
 * a call whose summary runs to many paragraphs, a seven-message email conversation with quoted earlier text,
 * a finished tour with its visited properties, phase moves, field changes, done steps, filed documents and history
 * copied from the old system, spread over six months.
 */
export const fullActivityId = uuid(9901);
const at = (offset: number, hour = 15) => `${day(offset)}T${String(hour).padStart(2, "0")}:12:00Z`;
const demoParagraph = (topic: string) =>
  `${topic}: the demo landlord confirmed the example suite is still open and the tenant improvement allowance stays at the quoted rate. The client wants the build-out finished before the current lease ends, so the schedule has two weeks of room at most. Parking stays at four spaces per thousand square feet, and the signage panel on the example road side is included.`;
const longNote = [
  "Walk the demo client through the landlord's redline on the example suite before the next call.",
  "- Business terms are agreed and unchanged; this is the last lap before signing.",
  "- The allowance schedule moves to two draws, half at permit and half at completion.",
  "- Early access for cabling starts thirty days before rent starts.",
  demoParagraph("Landlord call"),
  demoParagraph("Client follow-up"),
  demoParagraph("Attorney review"),
  demoParagraph("Lender check"),
].join("\n");
const longCall = [
  "Demo call with the example landlord broker about the front portion of the example parcel: open to a ground lease or a sale, no price set yet, accepting offers.",
  demoParagraph("Site"),
  demoParagraph("Call notes"),
  demoParagraph("Contacts"),
  demoParagraph("Working ballpark"),
  "Information still missing",
  demoParagraph("Open questions"),
].join("\n");
const activityEmails = Array.from({ length: 3 }, (_, index) => uuid(9910 + index));
export const fullActivityThread: Json = {
  thread: Array.from({ length: 7 }, (_, index) => ({
    activity_id: activityEmails[index % 3] ?? uuid(9910),
    sender_name: index % 2 ? "Demo Client" : "Demo Broker",
    happened_at: at(-14 + index, 13 + (index % 4)),
    body: [
      index % 2 ? "Thanks, that works for us." : "Hello,",
      demoParagraph(`Update ${index + 1}`),
      index % 3 ? "Please let me know if there is anything else we can do to help." : demoParagraph("Next steps"),
      index % 2 ? "Demo Client" : "Demo Broker",
    ].join("\n\n"),
    folded: index % 2 ? `On an earlier day, Demo Broker wrote:\n> ${demoParagraph("Earlier text")}` : "",
  })),
};
export const fullActivityRoom: Json = {
  ...fullDealRoom,
  id: fullActivityId,
  deal_id: fullActivityId,
  name: "Demo Bayside Pediatrics Expansion",
  client_name: "Demo Bayside Pediatrics",
  correspondence: [
    ...activityEmails.map((id, index) => ({
      kind: "email",
      activity_id: id,
      subject: "Re: Demo suite 300 lease terms",
      sender: "demo.client@example.test",
      sender_name: "Demo Client",
      summary: null,
      happened_at: at(-8 + index * 2, 14 + index),
    })),
    {
      kind: "meeting",
      activity_id: uuid(9920),
      title: "Demo property tour",
      summary: "Saw three example suites with the client.",
      happened_at: at(-21, 16),
      properties: [
        { id: uuid(9921), name: "Demo Harbor Plaza", address: "300 Example Harbor Way" },
        { id: uuid(9922), name: "Demo Bayside Commons", address: "12 Example Bay Road" },
        { id: uuid(9923), name: null, address: "48 Example Market Street" },
      ],
    },
  ],
  activities: [
    // The oldest call is the long one, far down the list.
    { id: uuid(9930), kind: "call", actor: "joe", summary: longCall, occurred_at: at(-75, 16) },
    { id: uuid(9931), kind: "call", actor: "dell", summary: null, occurred_at: at(-40, 15) },
    {
      id: uuid(9932),
      kind: "call",
      actor: "dell",
      summary: "Demo landlord agreed to hold the example suite through Friday.",
      occurred_at: at(-62, 18),
    },
    {
      id: uuid(9920),
      kind: "meeting",
      actor: "joe",
      summary: "Toured three example suites.",
      occurred_at: at(-21, 16),
    },
    ...activityEmails.map((id, index) => ({
      id,
      kind: "email",
      actor: "joe",
      summary: null,
      occurred_at: at(-8 + index * 2, 14 + index),
    })),
  ],
  thread: [
    { id: uuid(9940), kind: "note", actor: "joe", text: longNote, created_at: at(-1, 17) },
    ...Array.from({ length: 13 }, (_, index) => ({
      id: uuid(9941 + index),
      kind: "note",
      actor: index % 2 ? "dell" : "joe",
      text:
        index % 3
          ? `Demo note ${index + 1}: checked the example suite's parking count and the landlord's reply.`
          : `${demoParagraph(`Demo note ${index + 1}`)}\n${demoParagraph("Follow-up")}`,
      created_at: at(-5 - index * 12, 12 + (index % 6)),
    })),
  ],
  events: [
    ...["research", "site_selection", "negotiation", "legal"].map((phase, index) => ({
      id: uuid(9960 + index),
      recorded_at: at(-150 + index * 40, 9),
      actor: index % 2 ? "dell" : "joe",
      verb: "move-phase",
      field: "phase",
      old_value: null,
      new_value: phase,
      activity_id: null,
    })),
    ...["kind", "market", "city"].map((field, index) => ({
      id: uuid(9965 + index),
      recorded_at: at(-70 - index * 9, 11),
      actor: "assistant",
      verb: "update-deal",
      field,
      old_value: null,
      new_value: field === "kind" ? "lease" : "Example market",
      activity_id: null,
    })),
  ],
  documents: Array.from({ length: 4 }, (_, index) => ({
    id: uuid(9970 + index),
    name: `Demo lease draft v${index + 1}.pdf`,
    prepared_at: at(-11 - index * 15, 10),
    actor: "joe",
  })),
  imported_deal_history: Array.from({ length: 3 }, (_, index) => ({
    id: uuid(9980 + index),
    verb: "update-deal",
    actor: "joe",
    field: null,
    imported: true,
    new_value: { lead: `Demo lead ${index + 1}` },
    old_value: { lead: "Demo lead" },
    occurred_at: at(-170 - index * 4, 10),
    recorded_at: at(-170 - index * 4, 10),
  })),
};
/** Three items, like most deals in their first week. */
export const sparseActivityId = uuid(9990);
export const sparseActivityRoom: Json = {
  ...fullActivityRoom,
  id: sparseActivityId,
  deal_id: sparseActivityId,
  name: "Demo Quiet Practice Lease",
  correspondence: [],
  activities: [],
  documents: [],
  imported_deal_history: [],
  events: [],
  thread: [
    { id: uuid(9991), kind: "note", actor: "joe", text: "Demo kickoff call booked.", created_at: at(-1, 14) },
    { id: uuid(9992), kind: "note", actor: "dell", text: "Demo client sent the floor plan.", created_at: at(-2, 15) },
    { id: uuid(9993), kind: "note", actor: "joe", text: longNote, created_at: at(-9, 16) },
  ],
};

/*
 * Leads boards shaped like the partners' real board on 2026-12-05 (counts only, every name made up): most leads are New
 * or Nurture, a handful are in Outreach, Qualified and Engaged, Opportunity is empty, about a quarter have no market, one
 * market holds most of the rest, about half are claimed, a few are new from email, and names run from short to very long.
 */
const leadStages = [
  "new",
  "qualified",
  "outreach_active",
  "engaged",
  "nurture_drip",
  "opportunity",
  "archived",
] as const;
type LeadStage = (typeof leadStages)[number];
const leadMarkets: (readonly [string, string] | null)[] = [
  ...Array.from({ length: 6 }, () => null),
  ...Array.from({ length: 5 }, () => ["Pensacola", "FL"] as const),
  ["Panama City", "FL"],
  ["Tallahassee", "FL"],
  ["Dothan", "AL"],
  ["Mobile", "AL"],
  ["Destin", "FL"],
  ["Fairhope", "AL"],
  ["Foley", "AL"],
  ["Crestview", "FL"],
  ["Gulf Breeze", "FL"],
  ["Navarre", "FL"],
  ["Niceville", "FL"],
  ["Milton", "FL"],
  ["Daphne", "AL"],
  ["Pace", "FL"],
  ["Fort Walton Beach", "FL"],
  ["Panama City Beach", "FL"],
  ["Santa Rosa Beach", "FL"],
  ["Gulf Shores", "AL"],
  ["Orange Beach", "AL"],
  ["Bay Minette", "AL"],
];
const leadNames = [
  "Demo Dental",
  "Demo Coastal Family Dentistry",
  "Demo Bayside Pediatric Therapy Group, LLC",
  "Demo Northshore Occupational Health and Rehabilitation Partners of the Gulf Coast Region",
  "Demo Harbor Vision",
  "Demo Pine Hill Counseling Center PA",
];
const leadSpecialties = ["Dental", "Pediatrics", "Physical therapy", "Behavioral health", "Optometry", "Dermatology"];
const leadId = (index: number) => uuid(20000 + index);
function demoLead(index: number, stage: LeadStage): Json {
  const market = leadMarkets[index % leadMarkets.length];
  return {
    id: leadId(index),
    party_id: uuid(30000 + index),
    registry_ref: `L-${index}`,
    base_version: 1,
    doctor_name: `${leadNames[index % leadNames.length]} ${String(index).padStart(3, "0")}`,
    ...(market ? { city: market[0], state: market[1] } : {}),
    specialty: `${leadSpecialties[index % leadSpecialties.length]}${index % 7 ? "" : ` ${index % 5}`}`,
    stage,
    score: 90 - (index % 60),
    suppressed: false,
    owner: index % 9 < 5 ? (index % 2 ? "joe" : "dell") : null,
    new_from_email: index % 41 === 3,
    possible_clients: [],
  };
}
export type LeadBoard = { schema_version: string; generated_at: string; last_search_at: string; leads: Json[] };
function leadBoard(counts: Partial<Record<LeadStage, number>>): LeadBoard {
  let index = 0;
  return {
    schema_version: "lead-workspace.v1",
    generated_at: "2026-12-03T17:30:00Z",
    last_search_at: "2026-12-03T14:00:00Z",
    leads: leadStages.flatMap((stage) => Array.from({ length: counts[stage] ?? 0 }, () => demoLead(++index, stage))),
  };
}
export const sparseLeadBoard = leadBoard({ new: 2, outreach_active: 1 });
export const populatedLeadBoard = leadBoard({
  new: 18,
  qualified: 3,
  outreach_active: 6,
  engaged: 2,
  nurture_drip: 12,
  opportunity: 2,
  archived: 3,
});
export const heavyLeadBoard = leadBoard({
  new: 234,
  qualified: 3,
  outreach_active: 10,
  engaged: 2,
  nurture_drip: 133,
  archived: 25,
});
/** A lead's drawer: contact links, notes, two pieces of correspondence and a stage change. */
export function demoLeadDetail(row: Json): Json {
  return {
    ...row,
    phone: "+1-555-010-0000",
    email: "demo@example.test",
    notes: "Demo practice is planning a second location.\n\nOriginal demo entry with room requirements.",
    est_lease_event: "2027-03-01",
    correspondence: [
      {
        id: uuid(40001),
        kind: "email_in",
        occurred_at: "2026-11-20T15:00:00Z",
        summary: "Demo reply confirms interest in a tour.",
        detail: "Demo original email: please show available space near the hospital.",
      },
      {
        id: uuid(40002),
        kind: "meeting",
        occurred_at: "2026-11-12T17:00:00Z",
        summary: "Demo space plans discussed.",
        detail: "Demo calendar entry: 2,000 square feet.",
      },
    ],
    stage_history: [
      {
        event_id: uuid(40003),
        prior_stage: "new",
        stage: "outreach_active",
        occurred_at: "2026-11-01T15:00:00Z",
        reason: "Demo first outreach sent",
      },
    ],
  };
}
/** Quiet follow-ups that mark every seventh lead on a board late. */
export function demoQuietFollowUps(board: LeadBoard): Json {
  const leads = board.leads.filter((_, index) => index % 7 === 1);
  return {
    schema_version: "quiet-follow-ups.v1",
    cadence: { lead_days: 45, vendor_days: 90 },
    proposals: leads.map((lead) => ({
      subject_type: "lead",
      subject_id: lead.id ?? null,
      ref: lead.registry_ref ?? null,
      name: lead.doctor_name ?? null,
      basis: "created_at",
      anchor_on: "2026-09-01",
      due_on: "2026-10-16",
      days_overdue: 48,
    })),
    sent: false,
    tasks_created: false,
  };
}
