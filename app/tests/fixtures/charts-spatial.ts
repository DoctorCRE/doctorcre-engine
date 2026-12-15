/** Made-up Charts boards for the spatial suite: a nearly empty board, a typical one and the fullest the real board grows to. */
type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

const phases = ["pending", "research", "site_selection", "negotiation", "legal", "due_diligence", "closing", "closed"];
const types = ["relocation", "startup", "2nd_office", "other", "purchase", "expansion", "renewal", "sublease"];
const segments = [
  "Dental",
  "Dermatology",
  "Veterinary",
  "Orthodontics",
  "Physical therapy",
  "Optometry",
  "Pediatrics",
  "Urgent care",
  "Behavioral health",
  "Imaging",
  "Pharmacy",
  "Fitness",
];

function deal(index: number, fields: { [key: string]: Json } = {}): Json {
  return {
    id: `demo-chart-deal-${index}`,
    name: `Demo Practice ${index}`,
    type: types[index % types.length] ?? "other",
    phase: phases[index % phases.length] ?? "research",
    owner: index % 3 ? "dell" : "joe",
    attention: false,
    next_date: index % 9 ? null : "2026-12-10",
    next_step: `Demo next step ${index}`,
    market: `Demo Market ${index % 7}`,
    segment: segments[index % 5] ?? null,
    client_id: `demo-client-${index}`,
    client_ref: `C-${9000 + index}`,
    client_name: `Demo Client ${index}`,
    account_client_id: null,
    account_client_ref: null,
    account_name: null,
    account_owner: null,
    market_agent: null,
    last_touch: index % 4 ? null : "2026-11-20",
    last_review_at: null,
    workspace_kind: "team",
    operating_state: "active",
    parking_reason: null,
    parking_note: null,
    parked_at: null,
    parked_by: null,
    field_base: {},
    ...fields,
  };
}

function account(index: number, name: string): Json {
  return {
    account_client_id: `demo-account-${index}`,
    account_client_ref: `C-95${index}`,
    account_name: name,
    account_owner: index % 2 ? "dell" : "joe",
    open_deals: String(4 + index * 3),
    attention_deals: String(index % 3),
    overdue_deals: String(index % 2),
    stale_deals: String(index * 2),
    last_review_at: index % 2 ? "2026-11-30T15:00:00Z" : null,
    parked_deals: String(index % 4),
  };
}

const board = (deals: Json[], accounts: Json[]): Json => ({ actor: "joe", deals, accounts, open_session: null });

export const sparseCharts = board(
  [deal(1), deal(2, { segment: null, market: null }), deal(3, { operating_state: "parked", parking_reason: "other" })],
  [],
);

export const populatedCharts = board(
  Array.from({ length: 74 }, (_, index) =>
    deal(index, {
      market: index % 3 ? `Demo Market ${index % 9}` : null,
      segment: index % 4 ? (segments[index % 6] ?? null) : null,
      ...(index % 6 === 5 ? { operating_state: "parked", parking_reason: "client_paused" } : {}),
      ...(index % 11 === 0 ? { attention: { reason: "Review due" } } : {}),
    }),
  ),
  [account(1, "Demo Network One"), account(2, "Demo Network Two"), account(3, "Demo Network Three")],
);

// The real board's widest shape, rounded up: forty markets with long names, every segment, a third parked.
const longMarkets = Array.from(
  { length: 40 },
  (_, index) =>
    `${["Demo Harbor", "Demo Location unspecified in source", "Demo Bay / Demo Point"][index % 3]} ${index}`,
);
export const fullCharts = board(
  Array.from({ length: 140 }, (_, index) =>
    deal(index, {
      market: index % 4 === 3 ? null : (longMarkets[index % longMarkets.length] ?? null),
      segment: index % 5 === 4 ? null : (segments[index % segments.length] ?? null),
      ...(index % 3 === 2
        ? { operating_state: "parked", parking_reason: index % 2 ? "client_paused" : "waiting on demo landlord" }
        : {}),
      ...(index % 7 === 0 ? { attention: { reason: "Review due" } } : {}),
      name: `Demo Practice ${index} — Demo Second Location Relocation (2027)`,
    }),
  ),
  Array.from({ length: 8 }, (_, index) =>
    account(index + 1, index === 1 ? "Demo Orthodontics" : `Demo National Dental Partners Network ${index + 1}`),
  ),
);

export const historicalFit: Json = {
  schema_version: "ideal-client-profile.v1",
  coverage: "recorded_closed_won_only",
  profiles: Array.from({ length: 12 }, (_, index) => ({
    vertical: index % 4 ? (segments[index] ?? null) : null,
    deal_type: types[index % 4] ?? null,
    city: index % 3 ? `Demo City ${index}` : null,
    state: index % 3 ? "TX" : null,
    won_deals: 1 + (index % 3),
    clients: 1,
    evidence: Array.from({ length: 1 + (index % 3) }, (_, entry) => ({
      deal_id: `00000000-0000-4000-8000-${String(index * 10 + entry).padStart(12, "0")}`,
      deal_name: `Demo Won Practice ${index}-${entry}`,
      closed_on: `2025-0${1 + (entry % 9)}-15`,
    })),
    hypothesis: "Historical fit, not a prediction or qualification rule.",
  })),
};
