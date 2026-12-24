import type { Service, Subject, View } from "../../../../shared/relationships-core-wire.ts";
import type { SeatBookQuery } from "../../../../shared/relationships-team-wire.ts";
import { relationshipsHref } from "../js/routes.ts";
import { recordId, seatBookQuery, subject } from "./wire.ts";

export type SeatFilters = Pick<SeatBookQuery, "q" | "kind" | "owner">;
type Seat = { deal_id: string; service: Service };
type RecordPlace = { kind: "record"; about: Subject; seat?: Seat };
type Place = { kind: "list" } | RecordPlace | { kind: "role"; party: string } | { kind: "invalid" };
/** Everything Back restores that belongs in the address. */
export type MapAddress = { place: Place; filters: SeatFilters };

const invalid: Place = { kind: "invalid" };
const own = ["view", "node", "context", "deal", "service", "q", "kind", "owner"];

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
  return {
    place: readPlace(params),
    filters: {
      q: q.safeParse(params.get("q") ?? undefined).data,
      kind: kind.safeParse(params.get("kind") ?? undefined).data,
      owner: owner.safeParse(params.get("owner") ?? undefined).data,
    },
  };
}

/** The address for a place. */
export function addressHref(search: string, place: RecordPlace | { kind: "list" }, filters: SeatFilters): string {
  const href = place.kind === "list" ? "/relationships?view=team" : relationshipsHref(place.about, "team", place.seat);
  const [path, query] = href.split("?");
  const params = new URLSearchParams(query);
  for (const [name, value] of new URLSearchParams(search)) if (!own.includes(name)) params.append(name, value);
  for (const [name, value] of Object.entries(filters)) if (value) params.set(name, value);
  return `${path}?${params}`;
}

/** Another view keeps only what is not this one's, such as the mode. */
export function viewHref(search: string, view: View): string {
  const params = new URLSearchParams({ view });
  for (const [name, value] of new URLSearchParams(search)) if (!own.includes(name)) params.append(name, value);
  return `/relationships?${params}`;
}

/** The record the Engine decides on: the seat when the address names one, otherwise the record itself. */
export const decided = ({ about, seat }: RecordPlace): Subject =>
  seat ? { kind: "deal", id: seat.deal_id, service: seat.service } : about;
