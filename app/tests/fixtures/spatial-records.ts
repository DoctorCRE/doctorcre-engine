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

/** One Calendar List page of next steps, so a phone has an agenda to open on. */
export const calendarList: Json = {
  schema_version: "calendar-list.v1",
  as_of: "2026-12-03",
  next_cursor: null,
  items: Array.from({ length: 12 }, (_, index) => ({
    id: uuid(9200 + index),
    source_kind: "next_step",
    owner: index % 2 ? "dell" : "joe",
    title: `Example step ${index + 1}`,
    instruction: null,
    due_on: day(index),
    hold_until: null,
    record_id: uuid(9300 + index),
    record_kind: "deal",
    record_label: `Example Office ${index + 1}`,
    group_key: day(index),
    group_label: day(index),
    beside: `deal:${uuid(9300 + index)}`,
    beside_source: `next_step:${uuid(9200 + index)}`,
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
  correspondence: [],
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
