import type { z } from "zod";
import type { PartySubject, Service, Subject, View } from "../../../../shared/relationships-core-wire.ts";
import type { IntroBookQuery } from "../../../../shared/relationships-intro-wire.ts";
import type { RefBookQuery } from "../../../../shared/relationships-ref-wire.ts";
import type { SeatBookQuery } from "../../../../shared/relationships-team-wire.ts";
import { relationshipsHref } from "../js/routes.ts";
import { introBookQuery, recordId, refBookQuery, seatBookQuery, subject } from "./wire.ts";

export type SeatFilters = Pick<SeatBookQuery, "q" | "kind" | "owner">;
export type TargetFilters = Pick<IntroBookQuery, "q" | "kind" | "owner">;
export type SourceFilters = Pick<RefBookQuery, "q" | "kind" | "owner">;
type Seat = { deal_id: string; service: Service };
type RecordPlace = { kind: "record"; about: Subject; seat?: Seat };
type Coverage = { kind: "coverage" };
type OtherPlace = { kind: "list" } | { kind: "role"; party: string } | { kind: "invalid" };
type Place = OtherPlace | RecordPlace;
/** Everything Back restores that belongs in the address. */
export type MapAddress = { place: Place | Coverage; filters: SeatFilters };
type PartyPlace<Role> = OtherPlace | { kind: "record"; about: PartySubject & { context: Role } };
export type PartyAddress<Filters extends SourceFilters> = {
  place: PartyPlace<NonNullable<Filters["kind"]>>;
  filters: Filters;
};

const invalid: OtherPlace = { kind: "invalid" };
const own = ["view", "list", "node", "context", "deal", "service", "q", "kind", "owner", "step", "activity"];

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

const read = <Schema extends z.ZodType>(params: URLSearchParams, name: string, schema: Schema) =>
  schema.safeParse(params.get(name) ?? undefined).data;

export function readAddress(search: string): MapAddress {
  const params = new URLSearchParams(search);
  const { q, kind, owner } = seatBookQuery.shape;
  return {
    place: !params.get("node") && params.get("list") === "coverage" ? { kind: "coverage" } : readPlace(params),
    filters: { q: read(params, "q", q), kind: read(params, "kind", kind), owner: read(params, "owner", owner) },
  };
}

/** Introductions and Referrals decide on a person or firm in one role, never on a deal or a seat. */
function partyPlace<Role extends PartySubject["context"]>(
  params: URLSearchParams,
  roles: z.ZodType<Role>,
): PartyPlace<Role> {
  const place = readPlace(params);
  if (place.kind !== "record") return place;
  const { about, seat } = place;
  if (about.kind !== "party" || seat) return invalid;
  const context = roles.safeParse(about.context).data;
  return context ? { kind: "record", about: { ...about, context } } : invalid;
}

export function readTargetAddress(search: string): PartyAddress<TargetFilters> {
  const params = new URLSearchParams(search);
  const { q, kind, owner } = introBookQuery.shape;
  return {
    place: partyPlace(params, kind.unwrap()),
    filters: { q: read(params, "q", q), kind: read(params, "kind", kind), owner: read(params, "owner", owner) },
  };
}

export function readSourceAddress(search: string): PartyAddress<SourceFilters> {
  const params = new URLSearchParams(search);
  const { q, kind, owner } = refBookQuery.shape;
  return {
    place: partyPlace(params, kind.unwrap()),
    filters: { q: read(params, "q", q), kind: read(params, "kind", kind), owner: read(params, "owner", owner) },
  };
}

/** The next step or activity a link points at. */
export function focusedItem(search: string) {
  const params = new URLSearchParams(search);
  for (const kind of ["step", "activity"] as const) {
    const id = read(params, kind, recordId);
    if (id) return { kind, id };
  }
  return null;
}

/** The address for a place. */
export function addressHref(
  search: string,
  place: RecordPlace | Coverage | { kind: "list" },
  filters: SeatFilters | SourceFilters,
  view: View = "team",
): string {
  const href =
    place.kind === "record"
      ? relationshipsHref(place.about, view, place.seat)
      : `/relationships?view=${view}${place.kind === "coverage" ? "&list=coverage" : ""}`;
  const [path, query] = href.split("?");
  const params = new URLSearchParams(query);
  const now = new URLSearchParams(search);
  for (const [name, value] of now) if (!own.includes(name)) params.append(name, value);
  const item = now.get("node") === params.get("node") && focusedItem(search);
  if (item) params.set(item.kind, item.id);
  for (const [name, value] of Object.entries(filters)) if (value) params.set(name, value);
  return `${path}?${params}`;
}

/** Another view keeps only what is not this one's, such as the mode. */
export function viewHref(search: string, view: View): string {
  const params = new URLSearchParams({ view });
  for (const [name, value] of new URLSearchParams(search)) if (!own.includes(name)) params.append(name, value);
  return `/relationships?${params}`;
}

/** The same record and linked item in Referrals, which finds the role this address left out. */
export function referralsHref(search: string, party: string): string {
  const params = new URLSearchParams({ node: `party:${party}` });
  const item = focusedItem(search);
  if (item) params.set(item.kind, item.id);
  return `${viewHref(search, "ref")}&${params}`;
}

/** The record the Engine decides on: the seat when the address names one, otherwise the record itself. */
export const decided = ({ about, seat }: RecordPlace): Subject =>
  seat ? { kind: "deal", id: seat.deal_id, service: seat.service } : about;
