import { dealName } from "./pipeline-model.js";
import { readNetworkNodeIds } from "./ui-relationship-shapes.generated.js";

export const NODE_LABELS = { vendor: "Vendor", client: "Client", lead: "Lead", deal: "Deal", contact: "Contact" };
const placeText = value => typeof value === "string" ? value.trim() : "";

export const nodeKindLabel = node => (node.kind === "vendor" && placeText(node.vendor_type)) || NODE_LABELS[node.kind];

/** A map card's second line: a vendor reads as its type and city, every other record as its kind and territory. */
export function nodeMeta(node) {
  if (node.kind !== "vendor") return [NODE_LABELS[node.kind], node.territory].filter(Boolean).join(" · ");
  return [nodeKindLabel(node), placeText(node.city) || placeText(node.territory)].filter(Boolean).join(" · ");
}

const NETWORK_SCHEMA = "carr-relationship-network.v1";
export const EDGE_LABELS = Object.freeze({
  knows: "Knows",
  works_with: "Works with",
  can_introduce: "Can introduce",
  intro_requested: "Introduction requested",
  introduced: "Introduced",
  intro: "Introduced",
  intro_received: "Introduction received",
  referral: "Referred",
  referred: "Referred",
  worked: "Worked on",
  client_deal: "Client deal",
});
export { escapeText as escapeHtml } from './change-receipts.mjs';
export function validNetwork(value) {
  const ids = readNetworkNodeIds(value);
  if (
    value?.schema !== NETWORK_SCHEMA ||
    !Number.isFinite(Date.parse(value.observed_at)) ||
    !Number.isFinite(Date.parse(value.valid_until)) ||
    Date.parse(value.valid_until) <= Date.parse(value.observed_at) ||
    !ids ||
    !Array.isArray(value.edges) ||
    !Array.isArray(value.referrals) ||
    !Array.isArray(value.suggestions)
  )
    return false;
  const edges = new Set();
  for (const edge of value.edges) {
    if (
      !edge ||
      typeof edge.id !== "string" ||
      edges.has(edge.id) ||
      !ids.has(edge.from) ||
      !ids.has(edge.to) ||
      edge.from === edge.to ||
      (edge.via && !ids.has(edge.via)) ||
      !Object.hasOwn(EDGE_LABELS, edge.kind) ||
      !["summary", "detail", "when"].every(
        key => edge[key] == null || typeof edge[key] === "string")
    )
      return false;
    edges.add(edge.id);
  }
  const referrers = new Set();
  if (
    !value.referrals.every((row) => {
      if (
        !row || !ids.has(row.node_id) ||
        referrers.has(row.node_id) ||
        !["deals", "won", "lost"].every(
          (k) => Number.isInteger(row[k]) && row[k] >= 0,
        ) ||
        row.won + row.lost > row.deals ||
        row.win_rate !==
          (row.won + row.lost ? row.won / (row.won + row.lost) : null)
      )
        return false;
      referrers.add(row.node_id);
      return true;
    })
  )
    return false;
  return value.suggestions.every(
    (row) =>
      row && edges.has(row.id) &&
      ids.has(row.from) &&
      ids.has(row.to) &&
      (!row.via || ids.has(row.via)) &&
      typeof row.reason === "string" &&
      row.reason.trim() &&
      value.edges.some(
        (edge) =>
          edge.id === row.id &&
          edge.kind === "can_introduce" &&
          edge.from === row.from &&
          edge.to === row.to &&
          edge.via === row.via,
      ),
  );
}
export function filterNetwork(
  snapshot,
  { territory = "", vertical = "", q = "", kind = "", owner = "" } = {},
) {
  const nodes = snapshot.nodes.filter(
    (n) =>
      (!kind || n.kind === kind) &&
      (!owner || n.owner === owner) &&
      (!territory || n.territory === territory) &&
      (!vertical || n.verticals.includes(vertical)) &&
      (!q ||
        `${n.name} ${n.summary || ""}`
          .toLocaleLowerCase()
          .includes(q.toLocaleLowerCase())),
  );
  const ids = new Set(nodes.map((n) => n.id));
  return {
    ...snapshot,
    nodes,
    edges: snapshot.edges.filter(
      (e) => ids.has(e.from) && ids.has(e.to) && (!e.via || ids.has(e.via)),
    ),
    referrals: snapshot.referrals.filter((r) => ids.has(r.node_id)),
    suggestions: snapshot.suggestions.filter(
      (r) => ids.has(r.from) && ids.has(r.to) && (!r.via || ids.has(r.via)),
    ),
  };
}
export function introductionSuggestions(
  snapshot,
  { scope = "team", actor, limit = 3, now = Date.now() } = {},
) {
  if (!validNetwork(snapshot) || Date.parse(snapshot.valid_until) <= now)
    return [];
  const nodes = new Map(snapshot.nodes.map((n) => [n.id, n]));
  return snapshot.suggestions
    .filter(
      (s) =>
        scope !== "mine" ||
        (actor &&
          [s.from, s.to, s.via].some((id) => nodes.get(id)?.owner === actor)),
    )
    .slice(0, limit)
    .map((s) => ({
      ...s,
      path: [s.from, s.via, s.to].filter(Boolean).map(id => nodes.get(id)),
    }));
}
export function introductionRouteLabel(path) {
  return path.map(node => node.name).join(" → ");
}
// Old record codes, such as C-013, L-9001 or V-CPA-006, as whole words.
const CODE = String.raw`(?:[CLP]|V-[A-Z]{2,4})-\d+`;
const OLD_CODE = new RegExp(String.raw`(?<![\w-])${CODE}(?![\w-])`, "g");
const CODE_ONLY = new RegExp(`^${CODE}$`);
const CODE_TAG = new RegExp(String.raw`\s*\(${CODE}\)`, "g");
// "Suite C-100", "Unit P-2" and "lot L-12" are places, not old records.
const PLACE_BEFORE = /(?:\b(?:suite|ste|unit|lot|bldg|building|apt|space)\.?|#)\s*$/i;
// The old system left a bracketed note, a bare website or a number where a name belongs.
// Anything else, such as "Dr.Lee" or "Realtor.com", is a real name.
const PLACEHOLDER = /^(?:\(([^()]*)\)|(?:https?:\/\/)?(?:[a-z0-9-]+\.)+(?:com|net|org|io|co|us|biz|info)\/?|\d+)$/;

const baseName = node => {
  const name = node.kind === "deal" ? dealName(node.name) : node.name.trim();
  return name.replace(CODE_TAG, "").trim() || name;
};
const resolveCodes = (text, names) =>
  text.replace(OLD_CODE, (code, at) => PLACE_BEFORE.test(text.slice(0, at)) ? code : names.get(code) ?? "an old record");

function readableName(node, names) {
  const name = baseName(node), kind = NODE_LABELS[node.kind];
  if (CODE_ONLY.test(name)) {
    const owner = names.get(name);
    return owner ? { name: `${kind} at ${owner}` } : { name: "An old record", unnamed: true };
  }
  const placeholder = PLACEHOLDER.exec(name);
  if (!placeholder) return { name: resolveCodes(name, names) };
  return { name: `Unnamed ${kind.toLowerCase()} (${resolveCodes(placeholder[1] ?? name, names)})`, unnamed: true };
}

// The one place a network name is shaped: every name reads as a name, records without one
// follow the named ones, and an old code reads as its record's name, else "an old record" (#1493).
export function readableNetwork(network) {
  const names = new Map(network.nodes.flatMap(node => {
    const name = node.ref && baseName(node);
    return name && !CODE_ONLY.test(name) && !PLACEHOLDER.test(name) ? [[node.ref, name]] : [];
  }));
  const text = value => value == null ? value : resolveCodes(value, names);
  const nodes = network.nodes.map(node => ({ ...node, ...readableName(node, names) }));
  return {
    ...network,
    nodes: [...nodes.filter(node => !node.unnamed), ...nodes.filter(node => node.unnamed)],
    edges: network.edges.map(edge => ({ ...edge, summary: text(edge.summary), detail: text(edge.detail) })),
    suggestions: network.suggestions.map(row => ({ ...row, reason: text(row.reason), detail: text(row.detail) })),
  };
}
function compareIds(a, b) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
const compareNames = (a, b) =>
  Number(Boolean(a.unnamed)) - Number(Boolean(b.unnamed)) ||
  a.name.localeCompare(b.name, "en-US") || compareIds(a, b);
const participants = ({ from, to, via }) =>
  via && via !== from && via !== to ? [from, to, via] : [from, to];
const suggestedNodes = (snapshot) => new Set(snapshot.suggestions.flatMap(participants));
const relationshipTime = (edge) => {
  const time = Date.parse(edge.when);
  return Number.isNaN(time) ? -Infinity : time;
};

export function indexConnections({ nodes, edges }) {
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const links = edges.map((edge) => ({
    ...edge,
    label: EDGE_LABELS[edge.kind],
    introducer: nodesById.get(edge.via),
    time: relationshipTime(edge),
  })).sort((a, b) => b.time - a.time || compareIds(a, b));

  const byNode = new Map();
  for (const link of links) {
    for (const id of participants(link)) {
      // An introducer's connection opens the source of the introduction.
      const otherId = id === link.from ? link.to : link.from;
      if (!byNode.has(id)) byNode.set(id, new Map());
      const byOther = byNode.get(id);
      if (!byOther.has(otherId)) byOther.set(otherId, { other: nodesById.get(otherId), links: [] });
      byOther.get(otherId).links.push(link);
    }
  }
  return new Map([...byNode].map(([id, byOther]) => [
    id,
    [...byOther.values()].sort((a, b) =>
      b.links[0].time - a.links[0].time ||
      a.other.name.localeCompare(b.other.name, "en-US") ||
      compareIds(a.other, b.other),
    ),
  ]));
}

export function directoryNodes(snapshot) {
  const suggested = suggestedNodes(snapshot);
  const count = (node) => snapshot.connectionsByNode.get(node.id)?.length ?? 0;
  return [...snapshot.nodes].sort((a, b) =>
    count(b) - count(a) ||
    Number(suggested.has(b.id)) - Number(suggested.has(a.id)) ||
    compareNames(a, b),
  );
}

function indexCanvasConnections(edges) {
  const connections = new Map();
  for (const edge of edges) {
    const ids = participants(edge);
    const time = relationshipTime(edge);
    for (const id of ids) {
      if (!connections.has(id)) connections.set(id, { neighbors: new Set(), time: -Infinity });
      const entry = connections.get(id);
      entry.time = Math.max(entry.time, time);
      for (const other of ids.filter((other) => id !== other)) entry.neighbors.add(other);
    }
  }
  return connections;
}

function collectCluster(hub, connections, compareHubs, seen) {
  const members = [hub];
  seen.add(hub);
  for (const id of members) {
    const neighbors = connections.get(id)?.neighbors ?? [];
    for (const neighbor of [...neighbors].sort(compareHubs)) {
      if (seen.has(neighbor)) continue;
      seen.add(neighbor);
      members.push(neighbor);
    }
  }
  return members;
}

function orderedCanvasIds(connections, nodesById, suggested, selected) {
  const degree = (id) => connections.get(id)?.neighbors.size ?? 0;
  const time = (id) => connections.get(id)?.time ?? -Infinity;
  const compareHubs = (a, b) =>
    Number(suggested.has(b)) - Number(suggested.has(a)) ||
    degree(b) - degree(a) || time(b) - time(a) ||
    compareNames(nodesById.get(a), nodesById.get(b));
  const hubs = [...connections.keys()].sort(compareHubs);
  const seen = new Set();
  const clusters = [];
  for (const hub of selected ? [selected.id, ...hubs] : hubs) {
    if (seen.has(hub)) continue;
    clusters.push(collectCluster(hub, connections, compareHubs, seen));
  }
  const [first, ...others] = clusters;
  others.sort((a, b) =>
    b.length - a.length || degree(b[0]) - degree(a[0]) || time(b[0]) - time(a[0]) ||
    compareHubs(a[0], b[0]),
  );
  return [first, ...others].flat();
}

function selectCanvasPage({ ordered, nodesById, edges, focus, limit }) {
  const visible = new Set(ordered.slice(0, limit));
  const visibleEdges = edges.filter((edge) => participants(edge).every((id) => visible.has(id)));
  // A page can end mid-cluster or mid-introduction. Wait for the whole link before drawing its records.
  const linked = new Set(visibleEdges.flatMap(participants));
  const nodes = [...visible].filter((id) => linked.has(id) || id === focus).map((id) => nodesById.get(id));
  return {
    nodes,
    edges: visibleEdges,
    connected: linked.size,
    total: ordered.length,
  };
}

export function focusedNetwork(snapshot, focus, limit = 12) {
  const nodesById = new Map(snapshot.nodes.map((node) => [node.id, node]));
  const selected = nodesById.get(focus);
  if (!snapshot.edges.length) {
    const ordered = selected ? [selected, ...snapshot.nodes.filter((node) => node !== selected)] : snapshot.nodes;
    return { nodes: ordered.slice(0, limit), edges: [], connected: 0, total: ordered.length };
  }

  const connections = indexCanvasConnections(snapshot.edges);
  const ordered = orderedCanvasIds(connections, nodesById, suggestedNodes(snapshot), selected);
  return selectCanvasPage({ ordered, nodesById, edges: snapshot.edges, focus, limit });
}
export function shortSummary(text) {
  const value = String(text || "")
    .replace(/\s+/g, " ")
    .trim();
  return value.length > 160 ? `${value.slice(0, 157)}…` : value;
}

export function closestFocus({ key, index }, keys) {
  const match = keys.indexOf(key);
  return match < 0 ? Math.min(index, keys.length - 1) : match;
}

/** Which link ends draw an arrowhead: one per landing spot on a record, so heads within a head's height never stack. */
export function arrowheadEnds(ends, clearance = 14) {
  const drawn = [];
  return ends.map(end => {
    const crowded = drawn.some(tip => tip.to === end.to && Math.hypot(tip.x - end.x, tip.y - end.y) < clearance);
    if (!crowded) drawn.push(end);
    return !crowded;
  });
}

/** The Network view is people only: deals and the links that end on them stay out of the map. */
export function peopleNetwork(snapshot) {
  const ids = new Set(snapshot.nodes.filter((node) => node.kind !== "deal").map((node) => node.id));
  return {
    ...snapshot,
    nodes: snapshot.nodes.filter((node) => ids.has(node.id)),
    edges: snapshot.edges.filter((edge) => participants(edge).every((id) => ids.has(id))),
  };
}

const INTRODUCTIONS = new Set(["introduced", "intro", "referred", "referral"]);

/** The deals that have people on them, the most people first. */
export function teamDeals(snapshot) {
  const people = new Map(snapshot.nodes.filter((node) => node.kind === "deal").map((deal) => [deal.id, new Set()]));
  for (const { from, to } of snapshot.edges) {
    if (people.has(from) && !people.has(to)) people.get(from).add(to);
    if (people.has(to) && !people.has(from)) people.get(to).add(from);
  }
  return snapshot.nodes
    .filter((node) => people.get(node.id)?.size)
    .sort((a, b) => people.get(b.id).size - people.get(a.id).size || compareNames(a, b));
}

/**
 * One deal's team: the client at the centre, beside them the partner who brought the deal (or else who introduced the
 * client), then everyone else linked to the deal. Its only links are the partner's introductions, so other deals and
 * unrelated people stay out.
 */
export function dealTeam(snapshot, dealId) {
  const nodesById = new Map(snapshot.nodes.map((node) => [node.id, node]));
  if (nodesById.get(dealId)?.kind !== "deal") return null;
  const person = (id) => nodesById.has(id) && nodesById.get(id).kind !== "deal";
  const onDeal = snapshot.edges.filter((edge) => [edge.from, edge.to].includes(dealId));
  const other = (edge) => (edge.from === dealId ? edge.to : edge.from);
  const team = new Set(onDeal.map(other).filter(person));
  const client = onDeal.find((edge) => edge.kind === "client_deal" && person(other(edge)));
  const clientId = client && other(client);
  const partnerId =
    onDeal.find((edge) => INTRODUCTIONS.has(edge.kind) && edge.to === dealId && person(edge.from) && edge.from !== clientId)?.from ??
    snapshot.edges.find((edge) => INTRODUCTIONS.has(edge.kind) && edge.to === clientId && person(edge.from))?.from;
  if (partnerId) team.add(partnerId);
  const edges = snapshot.edges
    .filter((edge) => edge.from === partnerId && INTRODUCTIONS.has(edge.kind) && team.has(edge.to))
    .sort(compareIds);
  const introduced = new Set(edges.map((edge) => edge.to));
  const members = [...team]
    .filter((id) => id !== clientId && id !== partnerId)
    .map((id) => nodesById.get(id))
    .sort((a, b) => Number(introduced.has(b.id)) - Number(introduced.has(a.id)) || compareNames(a, b));
  return {
    deal: nodesById.get(dealId),
    client: clientId ? nodesById.get(clientId) : null,
    partner: partnerId ? nodesById.get(partnerId) : null,
    members,
    edges,
  };
}
