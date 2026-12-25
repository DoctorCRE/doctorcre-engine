import type { Decision, Named } from "../../../shared/relationships-core-wire.ts";
import { services } from "../../../shared/relationships-core-wire.ts";
import type { IntroBook } from "../../../shared/relationships-intro-wire.ts";
import type { RefBody, RefBook, SourceRow } from "../../../shared/relationships-ref-wire.ts";
import { type SeatRow, seatStates, type TeamBody, type TeamBook } from "../../../shared/relationships-team-wire.ts";

// Made-up answers from the Engine's Relationships reads: no real person, firm, deal or place.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const version = "0".repeat(64);

export const lender: Named = { id: id(11), name: "Example Healthcare Lending" };
export const contact: Named = { id: id(12), name: "Dr. Example" };

export const seats: SeatRow[] = Array.from({ length: 40 }, (_, index) => {
  const number = String(index + 1).padStart(2, "0");
  return {
    deal: { id: id(100 + index), name: `Example deal ${number}` },
    service: services[index % services.length] ?? "lender",
    owner: index % 2 ? "dell" : "joe",
    client: { id: id(200 + index), name: `Example Practice ${number}` },
    market: index % 3 ? { id: id(300), name: "Example City" } : null,
    state: seatStates[index % seatStates.length] ?? "open",
    due_on: "2026-12-04",
    steps: 1,
    provider: null,
  };
});

export const teamBook = (rows: SeatRow[]): TeamBook => ({
  view: "team",
  mode: "seats",
  groups: seatStates.map((state) => {
    const held = rows.filter((row) => row.state === state);
    return { state, count: held.length, rows: held };
  }),
  total: rows.length,
  next_cursor: null,
});

const teamDecision = (seat: SeatRow): Decision<TeamBody> => ({
  view: "team",
  subject: { kind: "deal", id: seat.deal.id, service: seat.service },
  headline: `Ask who helps with ${seat.deal.name}.`,
  reason: "Nobody has asked the client yet.",
  limit: null,
  facts: [],
  actions: [],
  version,
  body: { seat, seats: [seat], roster: [], offers: [], candidates: null },
});

const introBook: IntroBook = { view: "intro", mode: "targets", groups: [], total: 0, next_cursor: null };

const source = (party: Named, kind: SourceRow["kind"]): SourceRow => ({
  party,
  kind,
  owner: kind === "vendor" ? "joe" : null,
  level: null,
  off_system: false,
  counts: { offered: 0, chosen: 0, referred: 0, to_confirm: 0 },
  last_referral_on: null,
  last_contact_on: null,
  sentence: "No shared contact on record",
});
const sources = [source(lender, "vendor"), source(contact, "contact")];
const refBook = (rows: SourceRow[]): RefBook => ({
  view: "ref",
  mode: "sources",
  groups: rows.map((row) => ({ kind: row.kind, count: 1, rows: [row] })),
  total: rows.length,
  next_cursor: null,
});

const refDecision = ({ party, kind, owner, level, off_system, counts }: SourceRow): Decision<RefBody> => ({
  view: "ref",
  subject: { kind: "party", id: party.id, context: kind },
  headline: `Nothing to follow up with ${party.name}.`,
  reason: "No referral is on record.",
  limit: null,
  facts: [],
  actions: [],
  version,
  body: {
    source: { ...party, firms: [], owner, level, off_system, counts },
    strip: Array.from({ length: 24 }, (_, index) => {
      const month = new Date(Date.UTC(2025, index, 1)).toISOString().slice(0, 7);
      return { month, marks: [], summary: `${month}: nothing recorded` };
    }),
    lineage: { root: { party, repeated: false, deals: [], children: [] }, credited_deals: 0 },
    contact: null,
    brief: { lines: [], off_system },
    outcomes: [],
    outcome_version: version,
    off_system_version: kind === "vendor" ? version : null,
  },
});

function decide(params: URLSearchParams, rows: SeatRow[]) {
  const [, about] = params.get("node")?.split(":") ?? [];
  if (params.get("view") === "team") {
    const seat = rows.find(({ deal, service }) => deal.id === about && service === params.get("service"));
    return seat && teamDecision(seat);
  }
  const held =
    !params.has("form") && sources.find(({ party, kind }) => party.id === about && kind === params.get("context"));
  return held ? refDecision(held) : undefined;
}

function review(mode: string | null) {
  const none = { mode, item: null, remaining: 0, next_cursor: null };
  return mode === "origins" ? { ...none, answered: 0, resolved: 0, total: 0 } : none;
}

/** What the Engine answers to one Relationships read, or null for any other address. */
export function relationshipsAnswer(address: string, rows = seats): { status: number; json: object } | null {
  const { pathname, searchParams } = new URL(address);
  const [, read] = /^\/api\/engine\/relationships\/(book|decision|review)$/.exec(pathname) ?? [];
  if (!read) return null;
  if (read === "review") return { status: 200, json: review(searchParams.get("mode")) };
  if (read === "decision") {
    const json = decide(searchParams, rows);
    return json ? { status: 200, json } : { status: 400, json: { error: "context_mismatch" } };
  }
  const books = { team: teamBook(rows), intro: introBook, ref: refBook(rows.length ? sources : []) };
  const view = searchParams.get("view");
  return { status: 200, json: view === "intro" || view === "ref" ? books[view] : books.team };
}
