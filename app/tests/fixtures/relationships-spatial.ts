// Made-up relationship networks for the Relationships spatial specs: no real party, deal or place.
import type { JsonValue } from "e2e";

type Json = { [key: string]: JsonValue };
const kinds = ["vendor", "client", "lead", "deal", "contact"] as const;
const territories = ["Example North", "Example South", "Example East"];
const verticals = ["dental", "physical-therapy", "optometry"];
const label = { vendor: "Vendor", client: "Client", lead: "Lead", deal: "Deal", contact: "Contact" };
// Made-up identities in the shape an introduction needs; the zero prefix marks them as fixtures.
const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

const node = (index: number): Json => {
  const kind = kinds[index % kinds.length] ?? "contact";
  const name = `Example ${label[kind]} ${String(index + 1).padStart(3, "0")}`;
  return {
    id: `${kind === "deal" ? "deal" : "party"}:${uuid(index + 1)}`,
    record_id: uuid(index + 1),
    name,
    kind,
    territory: territories[index % territories.length] ?? null,
    verticals: [verticals[index % verticals.length] ?? "dental"],
    owner: index % 2 ? "dell" : "joe",
    summary:
      index === 0
        ? `${name} is a made-up lender. ${"It finances example equipment for example practices across every example territory. ".repeat(4)}`
        : "Example business relationship",
    // One record far from every offered path is on hold, so the card shows its hold.
    contact_state: index === 60 ? "hold" : "active",
    restricted: false,
  };
};

const edge = (id: string, from: JsonValue, to: JsonValue, kind: string, summary: string): Json => ({
  id,
  from,
  to,
  via: null,
  kind,
  summary,
  detail: `${summary} Example evidence from a made-up note.`,
  when: "2026-10-01T15:00:00Z",
});

/** A network of `size` records, each linked to the next, with `offers` offered introductions and `referrers` referral rows. */
function network(size: number, offers: number, referrers: number): Json {
  const nodes = Array.from({ length: size }, (_, index) => node(index));
  const ids = nodes.map((row) => row.id ?? "");
  const links = ids
    .slice(1)
    .map((to, index) => edge(`example-link-${index}`, ids[index] ?? "", to, "knows", "Met at an example meetup."));
  const introductions = Array.from({ length: Math.min(offers, Math.max(0, size - 2)) }, (_, index) =>
    edge(
      `example-offer-${index}`,
      ids[index] ?? "",
      ids[index + 2] ?? "",
      "can_introduce",
      `Example offer ${index + 1}: knows the practice owner from a made-up study club.`,
    ),
  );
  const edges = [...links, ...introductions];
  return {
    schema: "carr-relationship-network.v1",
    observed_at: "2026-12-03T16:55:00.000Z",
    valid_until: "2026-12-04T17:00:00.000Z",
    nodes,
    edges,
    referrals: ids.slice(0, referrers).map((node_id, index) => {
      const won = index % 3;
      const lost = index % 2;
      return { node_id, deals: won + lost + 2, won, lost, win_rate: won + lost ? won / (won + lost) : null };
    }),
    suggestions: introductions.map((offer) => ({
      id: offer.id ?? "",
      from: offer.from ?? "",
      to: offer.to ?? "",
      via: null,
      reason: offer.summary ?? "",
      detail: offer.detail ?? null,
      when: offer.when ?? null,
    })),
  };
}

/** Every pane outgrows its frame: a long directory, many offered introductions and many referrers. */
export const fullNetwork = network(90, 14, 24);
/** A few records: every pane has room to spare. */
export const sparseNetwork = network(4, 1, 1);
/** Nothing recorded yet: every pane shows its empty state. */
export const emptyNetwork = network(0, 0, 0);
/** The record the dialog and introduction review open: a lender with a long summary and an offered introduction. */
export const lenderId = `party:${uuid(1)}`;
