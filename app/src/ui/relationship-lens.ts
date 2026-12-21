import type { RelationshipEdge, RelationshipNetwork, RelationshipNode } from "../../../shared/relationships.ts";
import { compareIds, compareNames, EDGE_LABELS, participants, relationshipTime } from "./relationship-shapes.ts";

export type LensNode = Pick<RelationshipNode, "id" | "name"> &
  Partial<Pick<RelationshipNode, "owner" | "summary" | "restricted" | "contact_state" | "contact_state_until">> & {
    kind: string;
    unnamed?: boolean;
  };
type LensEdge = Pick<RelationshipEdge, "id" | "from" | "to" | "via" | "kind" | "when"> &
  Partial<Pick<RelationshipEdge, "summary">>;
type LensSuggestion = Pick<RelationshipNetwork["suggestions"][number], "id" | "from" | "via" | "to"> &
  Partial<Pick<RelationshipNetwork["suggestions"][number], "reason">>;
type LensNetwork = {
  nodes: LensNode[];
  edges: LensEdge[];
  suggestions: LensSuggestion[];
  can_request_introductions?: boolean;
  observed_at?: string;
};

export const LENS_CAP = 6;

type LensLink = {
  id: string;
  kind: string;
  label: string;
  via: LensNode | null;
  route: { direction: "to" | "from"; node: LensNode } | null;
  time: number;
};
export type LensCard = {
  node: LensNode;
  links: LensLink[];
  wire: "referred" | "can_introduce" | "connection";
  directed: boolean;
  offered: boolean;
};
export type Lens = { centre: LensNode; inbound: LensCard[]; outbound: LensCard[]; offers: number | null };
export type WarmPath = {
  target: LensNode;
  hops: 2 | 3;
  routes: number;
  offered: boolean;
} & ({ shape: "fork"; middles: LensNode[]; moreMiddles: number } | { shape: "line"; chain: LensNode[] });

type Tie = { other: LensNode; label: string; sharedDeals: number };
export type Camp = {
  key: "referrer" | "owner" | "client";
  title: string;
  head: LensNode | null;
  headBadge: string | null;
  headTies: Tie[];
  seats: { node: LensNode; badges: string[]; note?: string; ties: Tie[] }[];
};
type Team = {
  deal: LensNode;
  client: LensNode | null;
  referrer: LensNode | null;
  members: LensNode[];
  edges: LensEdge[];
};
export type Point = { x: number; y: number };

const symmetric = new Set(["knows", "works_with"]);
const directional = new Set([
  "introduced",
  "intro",
  "intro_received",
  "intro_requested",
  "referred",
  "referral",
  "can_introduce",
]);

const compareLinks = (a: LensLink, b: LensLink) => b.time - a.time || compareIds(a, b);
const compareCards = (a: LensCard, b: LensCard) =>
  Number(b.offered) - Number(a.offered) ||
  (b.links[0]?.time ?? -Infinity) - (a.links[0]?.time ?? -Infinity) ||
  compareNames(a.node, b.node);

function offers(network: LensNetwork) {
  return network.can_request_introductions === false ? [] : network.suggestions;
}

function adjacency(links: (LensEdge | LensSuggestion)[], nodes: Map<string, LensNode>) {
  const byId = new Map([...nodes.keys()].map((id) => [id, new Set<string>()]));
  for (const link of links) {
    const ids = [...new Set(participants(link).filter((id) => nodes.has(id)))];
    for (const [index, id] of ids.entries()) {
      for (const other of ids.slice(index + 1)) {
        byId.get(id)?.add(other);
        byId.get(other)?.add(id);
      }
    }
  }
  return byId;
}

function collectLensLink(
  centre: LensNode,
  edge: LensEdge,
  nodes: Map<string, LensNode>,
  add: (node: LensNode | undefined, inbound: boolean, link: LensLink) => void,
) {
  if (!participants(edge).includes(centre.id)) return;
  const { id, kind, from, to, via } = edge;
  const source = nodes.get(from);
  const target = nodes.get(to);
  const introducer = via && via !== from && via !== to ? nodes.get(via) : null;
  const link = {
    id,
    kind,
    label: EDGE_LABELS[kind] ?? kind,
    time: relationshipTime(edge),
    via: introducer ?? null,
    route: null,
  };
  if (introducer === centre) {
    add(source, true, { ...link, via: null, route: target ? { direction: "to", node: target } : null });
    add(target, false, { ...link, via: null, route: source ? { direction: "from", node: source } : null });
    return;
  }
  const directed = directional.has(kind);
  if (!directed && !symmetric.has(kind)) return;
  if (from === centre.id) add(target, false, link);
  else if (to === centre.id) add(source, directed, link);
}

export function egoLens(network: LensNetwork, focus: string | null): Lens | null {
  const nodes = new Map(network.nodes.map((node) => [node.id, node]));
  const linked = new Set(network.edges.flatMap(participants));
  const centre = (focus && nodes.get(focus)) || network.nodes.find(({ id }) => linked.has(id)) || network.nodes[0];
  if (!centre) return null;
  const centreOffers = offers(network).filter((link) => participants(link).includes(centre.id));
  const offered = new Set(centreOffers.flatMap(participants));
  const cards = new Map<string, LensCard & { inbound: boolean }>();
  function add(node: LensNode | undefined, inbound: boolean, link: LensLink) {
    if (!node || node.id === centre?.id) return;
    const card = cards.get(node.id) ?? {
      node,
      links: [],
      wire: "connection",
      directed: false,
      offered: offered.has(node.id),
      inbound,
    };
    card.links.push(link);
    card.inbound ||= inbound;
    card.directed ||= directional.has(link.kind);
    if (link.kind === "referred" || link.kind === "referral") card.wire = "referred";
    else if (link.kind === "can_introduce" && card.wire === "connection") card.wire = "can_introduce";
    cards.set(node.id, card);
  }
  for (const edge of network.edges) collectLensLink(centre, edge, nodes, add);
  const inbound: LensCard[] = [];
  const outbound: LensCard[] = [];
  for (const card of cards.values()) {
    card.links.sort(compareLinks);
    (card.inbound ? inbound : outbound).push(card);
  }
  return {
    centre,
    inbound: inbound.sort(compareCards),
    outbound: outbound.sort(compareCards),
    offers: centreOffers.length || null,
  };
}

type Visit = { node: LensNode; hops: number; routes: number; predecessors: Visit[] };

function shortestRoutes(nodes: Map<string, LensNode>, edges: LensEdge[], centre: LensNode) {
  const neighbors = adjacency(edges, nodes);
  const first: Visit = { node: centre, hops: 0, routes: 1, predecessors: [] };
  const visited = new Map([[centre.id, first]]);
  const queue = [first];
  for (const from of queue) {
    if (from.hops === 3) continue;
    for (const id of neighbors.get(from.node.id) ?? []) {
      const node = nodes.get(id);
      if (!node) continue;
      const visit = visited.get(id);
      if (!visit) {
        const next = { node, hops: from.hops + 1, routes: from.routes, predecessors: [from] };
        visited.set(id, next);
        queue.push(next);
      } else if (visit.hops === from.hops + 1) {
        visit.routes = Math.min(99, visit.routes + from.routes);
        visit.predecessors.push(from);
      }
    }
  }
  return queue;
}

function firstPredecessors(visit: Visit, count: number) {
  const first: Visit[] = [];
  for (const from of visit.predecessors) {
    const index = first.findIndex((candidate) => compareNames(from.node, candidate.node) < 0);
    first.splice(index === -1 ? first.length : index, 0, from);
    if (first.length > count) first.pop();
  }
  return first;
}

function pathTo(visit: Visit, hops: 2 | 3, predecessors: Map<Visit, Visit[]>): WarmPath {
  const { node: target, routes } = visit;
  if (hops === 2 && routes >= 2) {
    const middles = (predecessors.get(visit) ?? []).map(({ node }) => node);
    return {
      target,
      shape: "fork",
      hops,
      routes,
      middles,
      moreMiddles: visit.predecessors.length - middles.length,
      offered: false,
    };
  }
  const previous = predecessors.get(visit)?.[0];
  const first = hops === 3 && previous ? predecessors.get(previous)?.[0]?.node : undefined;
  const chain = [first, previous?.node, target].filter((node) => node !== undefined);
  return { target, shape: "line", hops, routes, chain, offered: false };
}

type RankedOffer = { offer: LensSuggestion; rank: number };

function offerRank(path: WarmPath, centre: string, offers: RankedOffer[]) {
  const routes =
    path.shape === "fork"
      ? path.middles.map(({ id }) => [centre, id, path.target.id])
      : [[centre, ...path.chain.map(({ id }) => id)]];
  const match = offers.find(({ offer }) =>
    routes.some((route) => participants(offer).every((id) => route.includes(id))),
  );
  return match?.rank ?? Infinity;
}

export function warmPaths(network: LensNetwork, centre: string, limit = 3): WarmPath[] {
  const today = network.observed_at?.slice(0, 10);
  const nodes = new Map(
    network.nodes
      .filter((node) => {
        const held =
          node.contact_state &&
          node.contact_state !== "active" &&
          !(today && node.contact_state_until && node.contact_state_until < today);
        return !node.restricted && !held;
      })
      .map((node) => [node.id, node]),
  );
  const start = nodes.get(centre);
  if (!start || limit <= 0) return [];
  const edges = network.edges.filter((edge) => participants(edge).every((id) => nodes.has(id)));
  const ranked = new Map<string, RankedOffer[]>();
  network.suggestions.forEach((offer, rank) => {
    if (network.can_request_introductions === false && !offer.reason?.trim()) return;
    const targetOffers = ranked.get(offer.to) ?? [];
    targetOffers.push({ offer, rank });
    ranked.set(offer.to, targetOffers);
  });
  const paths: { path: WarmPath; rank: number }[] = [];
  const visits = shortestRoutes(nodes, edges, start);
  const predecessors = new Map(visits.map((visit) => [visit, firstPredecessors(visit, 2)]));
  for (const visit of visits) {
    if (visit.hops !== 2 && visit.hops !== 3) continue;
    const path = pathTo(visit, visit.hops, predecessors);
    const rank = offerRank(path, centre, ranked.get(path.target.id) ?? []);
    path.offered = rank !== Infinity;
    const index = paths.findIndex(
      ({ rank: otherRank, path: other }) =>
        (rank - otherRank ||
          other.routes - path.routes ||
          path.hops - other.hops ||
          compareNames(path.target, other.target)) < 0,
    );
    paths.splice(index === -1 ? paths.length : index, 0, { path, rank });
    if (paths.length > limit) paths.pop();
  }
  return paths.map(({ path }) => path);
}

export function nextTrail(trail: readonly string[], id: string, cap = 6): string[] {
  const index = trail.indexOf(id);
  return index < 0 ? [...trail, id].slice(-cap) : trail.slice(0, index + 1);
}

function dealRolesAndHistory(people: Map<string, Camp>, deal: LensNode, edges: LensEdge[]) {
  const roles = new Map<string, LensEdge>();
  const history = new Map<string, Set<string>>();
  for (const edge of edges) {
    const { from, to } = edge;
    const [person, dealId] = from.startsWith("deal:") ? [to, from] : [from, to];
    if (!dealId.startsWith("deal:") || !people.has(person)) continue;
    if (dealId === deal.id) {
      const previous = roles.get(person);
      if (
        !previous ||
        (Number(Boolean(edge.summary?.trim())) - Number(Boolean(previous.summary?.trim())) ||
          relationshipTime(edge) - relationshipTime(previous) ||
          compareIds(previous, edge)) > 0
      ) {
        roles.set(person, edge);
      }
    } else {
      const deals = history.get(person) ?? new Set<string>();
      deals.add(dealId);
      history.set(person, deals);
    }
  }
  return { roles, history };
}

function collectTies(
  people: Map<string, Camp>,
  teamNodes: Map<string, LensNode>,
  { referrer, client }: Team,
  edges: LensEdge[],
  history: Map<string, Set<string>>,
) {
  const links = new Map<string, Map<LensNode, LensEdge[]>>();
  function add(person: LensNode, other: LensNode, edge: LensEdge) {
    const ties = links.get(person.id) ?? new Map();
    const pair = ties.get(other) ?? [];
    pair.push(edge);
    ties.set(other, pair);
    links.set(person.id, ties);
  }
  for (const edge of edges) {
    const from = teamNodes.get(edge.from);
    const to = teamNodes.get(edge.to);
    if (!from || !to || people.get(from.id) === people.get(to.id)) continue;
    if ((from === referrer && to === client) || (from === client && to === referrer)) continue;
    add(from, to, edge);
    add(to, from, edge);
  }
  return (id: string): Tie[] => {
    const ownDeals = history.get(id) ?? new Set();
    return [...(links.get(id) ?? [])]
      .map(([other, edges]) => {
        const labels = edges
          .sort((a, b) => relationshipTime(b) - relationshipTime(a) || compareIds(a, b))
          .map(({ kind }) => EDGE_LABELS[kind] ?? kind);
        const sharedDeals = [...(history.get(other.id) ?? [])].filter((deal) => ownDeals.has(deal)).length;
        return { other, label: [...new Set(labels)].join(" · "), sharedDeals };
      })
      .sort((a, b) => compareNames(a.other, b.other));
  };
}

function assignCamps(
  team: Team,
  edges: LensEdge[],
  { referrerCamp, ownerCamp, clientCamp }: { referrerCamp: Camp; ownerCamp: Camp; clientCamp: Camp },
) {
  const { referrer, client } = team;
  const introduced = new Set(team.edges.map(({ to }) => to));
  const clientLinks = new Set<string>();
  for (const { from, to } of edges) {
    if (from === client?.id) clientLinks.add(to);
    if (to === client?.id) clientLinks.add(from);
  }
  const people = new Map<string, Camp>();
  if (referrer) people.set(referrer.id, referrerCamp);
  if (client) people.set(client.id, clientCamp);
  for (const member of team.members) {
    const camp =
      referrer && introduced.has(member.id) ? referrerCamp : clientLinks.has(member.id) ? clientCamp : ownerCamp;
    people.set(member.id, camp);
  }
  return people;
}

function seatAnnotation(edge: LensEdge | undefined): { badge?: string; note?: string } {
  if (!edge) return {};
  const summary = edge.summary?.trim();
  if (summary && (summary.length > 28 || /[.!?]$/.test(summary))) return { note: summary };
  return { badge: summary || EDGE_LABELS[edge.kind] || edge.kind };
}

export function dealCamps(team: Team, network: LensNetwork, ownerName: (slug: string) => string): Camp[] {
  const { client, deal, referrer } = team;
  const referrerCamp: Camp = {
    key: "referrer",
    title: referrer ? `Brought by ${referrer.name}` : "",
    head: referrer,
    headBadge: "Referrer",
    headTies: [],
    seats: [],
  };
  const ownerCamp: Camp = {
    key: "owner",
    title: deal.owner ? `${ownerName(deal.owner)}'s team` : "Deal team",
    head: null,
    headBadge: null,
    headTies: [],
    seats: [],
  };
  const clientCamp: Camp = {
    key: "client",
    title: "Client's own",
    head: client,
    headBadge: referrer ? "Referred client" : "Client",
    headTies: [],
    seats: [],
  };
  const teamNodes = new Map(
    [referrer, client, ...team.members].filter((node) => node !== null).map((node) => [node.id, node]),
  );
  const recordedEdges = network.edges.filter(({ id }) => !id.startsWith("team:"));
  const people = assignCamps(team, recordedEdges, { referrerCamp, ownerCamp, clientCamp });
  const { roles, history } = dealRolesAndHistory(people, deal, network.edges);
  const ties = collectTies(people, teamNodes, team, recordedEdges, history);
  if (referrer) referrerCamp.headTies = ties(referrer.id);
  if (client) clientCamp.headTies = ties(client.id);
  for (const node of team.members) {
    const camp = people.get(node.id);
    if (!camp) continue;
    const { badge, note } = seatAnnotation(roles.get(node.id));
    const badges = [camp.key === "referrer" ? referrerCamp.title : "", badge ?? ""].filter(Boolean);
    camp.seats.push({ node, badges, ...(note ? { note } : {}), ties: ties(node.id) });
  }
  if (referrerCamp.head && !referrerCamp.seats.length) {
    referrerCamp.title = "Referrer";
    referrerCamp.headBadge = null;
  }
  return [referrerCamp, ownerCamp, clientCamp].filter(({ head, seats }) => head || seats.length);
}

export function wirePath(from: Point, to: Point): string {
  const middle = (from.x + to.x) / 2;
  return `M ${from.x} ${from.y} C ${middle} ${from.y}, ${middle} ${to.y}, ${to.x} ${to.y}`;
}

export function fanPaths(anchor: Point, ends: Point[]): string[] {
  return ends.map((end) => wirePath(anchor, end));
}

/** Spreads wire starts down one card edge, at most 8px apart, so curves leave from separate points. */
export function fanAnchors({ x, top, bottom }: { x: number; top: number; bottom: number }, count: number): Point[] {
  const middle = (top + bottom) / 2;
  const step = count > 1 ? Math.min(8, Math.max(0, bottom - top - 16) / (count - 1)) : 0;
  return Array.from({ length: count }, (_, i) => ({ x, y: middle + (i - (count - 1) / 2) * step }));
}

export function edgeEnd({ x, y }: Point, directed: boolean): string {
  return directed
    ? `M ${x} ${y} L ${x - 7} ${y - 3.5} L ${x - 7} ${y + 3.5} Z`
    : `M ${x - 2.5} ${y} a 2.5 2.5 0 1 0 5 0 a 2.5 2.5 0 1 0 -5 0`;
}

export function pathTag(path: WarmPath): string {
  if (path.offered) return "Introduction on offer";
  const contacts = path.hops - 1;
  const via = `Via ${contacts} ${contacts === 1 ? "contact" : "contacts"}`;
  return path.shape === "fork" ? `${via} · ${path.routes} ${path.routes === 1 ? "path" : "paths"}` : via;
}
