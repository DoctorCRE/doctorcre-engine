import {
  type Exclusions,
  recordId,
  type Service,
  type Subject,
  subject,
} from "../../../../shared/relationships-core.ts";
import { type SeatBookQuery, seatBookQuery } from "../../../../shared/relationships-team.ts";
import { relationshipsHref } from "../js/routes.ts";

export type SeatFilters = Pick<SeatBookQuery, "q" | "kind" | "owner">;
type Seat = { deal_id: string; service: Service };
type RecordPlace = { kind: "record"; about: Subject; seat?: Seat };
type Place = { kind: "list" } | RecordPlace | { kind: "role"; party: string } | { kind: "invalid" };
/** Everything Back restores that belongs in the address. */
export type MapAddress = { place: Place; filters: SeatFilters; excluded: Exclusions };

const nobody: Exclusions = { people: [], firms: [] };
const invalid: Place = { kind: "invalid" };
const own = ["view", "node", "context", "deal", "service", "q", "kind", "owner", "exclude_people", "exclude_firms"];

function readPlace(params: URLSearchParams): Place {
  const [kind, id, ...rest] = (params.get("node") ?? "").split(":");
  const [context, deal, service] = ["context", "deal", "service"].map((name) => params.get(name));
  if (!kind) return { kind: "list" };
  if (rest.length) return invalid;
  const named = subject.safeParse({ kind: "deal", id: deal ?? id, ...(service && { service }) }).data;
  if (kind === "deal") {
    const mismatched = (context && context !== "deal") || (deal && deal !== id);
    return named && !mismatched ? { kind: "record", about: named } : invalid;
  }
  if (kind === "party" && !context && recordId.safeParse(id).success) return { kind: "role", party: id ?? "" };
  const about = subject.safeParse({ kind, id, context }).data;
  if (!about) return invalid;
  if (!deal && !service) return { kind: "record", about };
  if (!deal || named?.kind !== "deal" || !named.service) return invalid;
  return { kind: "record", about, seat: { deal_id: named.id, service: named.service } };
}

export function readAddress(search: string): MapAddress {
  const params = new URLSearchParams(search);
  const { q, kind, owner } = seatBookQuery.shape;
  const ids = (name: string) => params.getAll(name).filter((id) => recordId.safeParse(id).success);
  return {
    place: readPlace(params),
    filters: {
      q: q.safeParse(params.get("q") ?? undefined).data,
      kind: kind.safeParse(params.get("kind") ?? undefined).data,
      owner: owner.safeParse(params.get("owner") ?? undefined).data,
    },
    excluded: { people: ids("exclude_people"), firms: ids("exclude_firms") },
  };
}

/** The address for a place. Moving to another record starts a new comparison, so exclusions stay behind. */
export function addressHref(
  search: string,
  place: RecordPlace | { kind: "list" },
  filters: SeatFilters,
  excluded = nobody,
): string {
  const href = place.kind === "list" ? "/relationships?view=team" : relationshipsHref(place.about, "team", place.seat);
  const [path, query] = href.split("?");
  const params = new URLSearchParams(query);
  for (const [name, value] of new URLSearchParams(search)) if (!own.includes(name)) params.append(name, value);
  for (const [name, value] of Object.entries(filters)) if (value) params.set(name, value);
  for (const id of excluded.people) params.append("exclude_people", id);
  for (const id of excluded.firms) params.append("exclude_firms", id);
  return `${path}?${params}`;
}

/** The record the Engine decides on: the seat when the address names one, otherwise the record itself. */
export const decided = ({ about, seat }: RecordPlace): Subject =>
  seat ? { kind: "deal", id: seat.deal_id, service: seat.service } : about;
