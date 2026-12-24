import { isRelationshipClient } from "../../../../shared/relationships.ts";
import {
  compareIds,
  compareNames,
  EDGE_LABELS,
  participants,
  readNetworkNodeIds,
  relationshipTime,
} from "../relationship-shapes.ts";
import { dealName } from "./pipeline-model.ts";

export { escapeText as escapeHtml } from "./change-receipts.ts";

export const NODE_LABELS: Readonly<Record<string, string>> = {
  vendor: "Vendor",
  client: "Client",
  lead: "Lead",
  deal: "Deal",
  contact: "Contact",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const placeText = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

export type NetworkNodeShape = {
  id: string;
  name: string;
  kind: string;
  ref?: string | null | undefined;
  territory?: string | null | undefined;
  city?: string | null | undefined;
  vendor_type?: string | null | undefined;
  also_client?: boolean | undefined;
  verticals?: readonly string[] | undefined;
  owner?: string | null | undefined;
  summary?: string | null | undefined;
  unnamed?: boolean | undefined;
  [key: string]: unknown;
};

export type NetworkEdgeShape = {
  id: string;
  from: string;
  to: string;
  via?: string | null | undefined;
  kind: string;
  summary?: string | null | undefined;
  detail?: string | null | undefined;
  when?: string | null | undefined;
  [key: string]: unknown;
};

export type NetworkReferralShape = {
  node_id: string;
  deals: number;
  won: number;
  lost: number;
  win_rate: number | null;
};

export type NetworkSuggestionShape = {
  id: string;
  from: string;
  to: string;
  via?: string | null | undefined;
  reason: string;
  detail?: string | null | undefined;
  when?: string | null | undefined;
  [key: string]: unknown;
};

export type RelationshipNetwork = {
  schema: "carr-relationship-network.v1";
  observed_at: string;
  valid_until: string;
  nodes: NetworkNodeShape[];
  edges: NetworkEdgeShape[];
  referrals: NetworkReferralShape[];
  suggestions: NetworkSuggestionShape[];
  [key: string]: unknown;
};

export const nodeKindLabel = (node: { kind: string; vendor_type?: unknown }): string | undefined =>
  (node.kind === "vendor" && placeText(node.vendor_type)) || NODE_LABELS[node.kind];

/** A map card's second line: a vendor reads as its type and city, every other record as its kind and territory. */
export function nodeMeta(node: {
  kind: string;
  territory?: string | null | undefined;
  city?: string | null | undefined;
  vendor_type?: string | null | undefined;
}): string {
  if (node.kind !== "vendor") return [NODE_LABELS[node.kind], node.territory].filter(Boolean).join(" · ");
  return [nodeKindLabel(node), placeText(node.city) || placeText(node.territory)].filter(Boolean).join(" · ");
}

const NETWORK_SCHEMA = "carr-relationship-network.v1";
const OPTIONAL_EDGE_STRINGS = ["summary", "detail", "when"] as const;

function validNetworkEdges(rawEdges: readonly unknown[], ids: ReadonlySet<string>): Set<string> | null {
  const edges = new Set<string>();
  for (const edge of rawEdges) {
    if (
      !isRecord(edge) ||
      typeof edge.id !== "string" ||
      edges.has(edge.id) ||
      typeof edge.from !== "string" ||
      typeof edge.to !== "string" ||
      !ids.has(edge.from) ||
      !ids.has(edge.to) ||
      edge.from === edge.to ||
      (edge.via && (typeof edge.via !== "string" || !ids.has(edge.via))) ||
      typeof edge.kind !== "string" ||
      !Object.hasOwn(EDGE_LABELS, edge.kind) ||
      !OPTIONAL_EDGE_STRINGS.every((key) => edge[key] == null || typeof edge[key] === "string")
    ) {
      return null;
    }
    edges.add(edge.id);
  }
  return edges;
}

function validNetworkReferrals(referrals: readonly unknown[], ids: ReadonlySet<string>): boolean {
  const referrers = new Set<string>();
  for (const row of referrals) {
    if (
      !isRecord(row) ||
      typeof row.node_id !== "string" ||
      !ids.has(row.node_id) ||
      referrers.has(row.node_id) ||
      typeof row.deals !== "number" ||
      typeof row.won !== "number" ||
      typeof row.lost !== "number" ||
      !Number.isInteger(row.deals) ||
      !Number.isInteger(row.won) ||
      !Number.isInteger(row.lost) ||
      row.deals < 0 ||
      row.won < 0 ||
      row.lost < 0 ||
      row.won + row.lost > row.deals ||
      row.win_rate !== (row.won + row.lost ? row.won / (row.won + row.lost) : null)
    ) {
      return false;
    }
    referrers.add(row.node_id);
  }
  return true;
}

function validNetworkSuggestions(
  suggestions: readonly unknown[],
  rawEdges: readonly unknown[],
  ids: ReadonlySet<string>,
  edges: ReadonlySet<string>,
): boolean {
  return suggestions.every(
    (row) =>
      isRecord(row) &&
      typeof row.id === "string" &&
      edges.has(row.id) &&
      typeof row.from === "string" &&
      ids.has(row.from) &&
      typeof row.to === "string" &&
      ids.has(row.to) &&
      (!row.via || (typeof row.via === "string" && ids.has(row.via))) &&
      typeof row.reason === "string" &&
      Boolean(row.reason.trim()) &&
      rawEdges.some(
        (edge) =>
          isRecord(edge) &&
          edge.id === row.id &&
          edge.kind === "can_introduce" &&
          edge.from === row.from &&
          edge.to === row.to &&
          edge.via === row.via,
      ),
  );
}

export function validNetwork(value: unknown): value is RelationshipNetwork {
  const ids = readNetworkNodeIds(value);
  if (
    !isRecord(value) ||
    value.schema !== NETWORK_SCHEMA ||
    typeof value.observed_at !== "string" ||
    typeof value.valid_until !== "string" ||
    !Number.isFinite(Date.parse(value.observed_at)) ||
    !Number.isFinite(Date.parse(value.valid_until)) ||
    Date.parse(value.valid_until) <= Date.parse(value.observed_at) ||
    !ids ||
    !Array.isArray(value.edges) ||
    !Array.isArray(value.referrals) ||
    !Array.isArray(value.suggestions)
  ) {
    return false;
  }
  const edges = validNetworkEdges(value.edges, ids);
  if (!edges) return false;
  if (!validNetworkReferrals(value.referrals, ids)) return false;
  return validNetworkSuggestions(value.suggestions, value.edges, ids, edges);
}

export function filterNetwork<
  TSnapshot extends {
    nodes: readonly NetworkNodeShape[];
    edges: readonly NetworkEdgeShape[];
    referrals: readonly NetworkReferralShape[];
    suggestions: readonly NetworkSuggestionShape[];
  },
>(
  snapshot: TSnapshot,
  {
    territory = "",
    vertical = "",
    q = "",
    kind = "",
    owner = "",
  }: {
    territory?: string | undefined;
    vertical?: string | undefined;
    q?: string | undefined;
    kind?: string | undefined;
    owner?: string | undefined;
  } = {},
): TSnapshot {
  const nodes = snapshot.nodes.filter(
    (node) =>
      (!kind || (kind === "client" ? isRelationshipClient(node) : node.kind === kind)) &&
      (!owner || node.owner === owner) &&
      (!territory || node.territory === territory) &&
      (!vertical || Boolean(node.verticals?.includes(vertical))) &&
      (!q || `${node.name} ${node.summary || ""}`.toLocaleLowerCase().includes(q.toLocaleLowerCase())),
  );
  const ids = new Set(nodes.map((node) => node.id));
  return {
    ...snapshot,
    nodes,
    edges: snapshot.edges.filter((edge) => ids.has(edge.from) && ids.has(edge.to) && (!edge.via || ids.has(edge.via))),
    referrals: snapshot.referrals.filter((row) => ids.has(row.node_id)),
    suggestions: snapshot.suggestions.filter(
      (row) => ids.has(row.from) && ids.has(row.to) && (!row.via || ids.has(row.via)),
    ),
  };
}

export function introductionSuggestions(
  snapshot: unknown,
  {
    scope = "team",
    actor,
    limit = 3,
    now = Date.now(),
  }: {
    scope?: string | undefined;
    actor?: string | null | undefined;
    limit?: number | undefined;
    now?: number | undefined;
  } = {},
): (NetworkSuggestionShape & { path: NetworkNodeShape[] })[] {
  if (!validNetwork(snapshot) || Date.parse(snapshot.valid_until) <= now) return [];
  const nodes = new Map(snapshot.nodes.map((node) => [node.id, node]));
  return snapshot.suggestions
    .filter(
      (suggestion) =>
        scope !== "mine" ||
        (Boolean(actor) &&
          [suggestion.from, suggestion.to, suggestion.via].some((id) => Boolean(id && nodes.get(id)?.owner === actor))),
    )
    .slice(0, limit)
    .map((suggestion) => ({
      ...suggestion,
      path: [suggestion.from, suggestion.via, suggestion.to]
        .filter((id): id is string => Boolean(id))
        .flatMap((id) => {
          const match = nodes.get(id);
          return match ? [match] : [];
        }),
    }));
}

export function introductionRouteLabel(path: readonly { name: string }[]): string {
  return path.map((node) => node.name).join(" → ");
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

const baseName = (node: { kind: string; name: string }): string => {
  const name = node.kind === "deal" ? dealName(node.name) : node.name.trim();
  return name.replace(CODE_TAG, "").trim() || name;
};

const resolveCodes = (text: string, names: ReadonlyMap<string, string>): string =>
  text.replace(OLD_CODE, (code, at: number) =>
    PLACE_BEFORE.test(text.slice(0, at)) ? code : (names.get(code) ?? "an old record"),
  );

function readableName(
  node: { kind: string; name: string },
  names: ReadonlyMap<string, string>,
): { name: string; unnamed?: true } {
  const name = baseName(node);
  const kind = NODE_LABELS[node.kind] ?? node.kind;
  if (CODE_ONLY.test(name)) {
    const owner = names.get(name);
    return owner ? { name: `${kind} at ${owner}` } : { name: "An old record", unnamed: true };
  }
  const placeholder = PLACEHOLDER.exec(name);
  if (!placeholder) return { name: resolveCodes(name, names) };
  return { name: `Unnamed ${kind.toLowerCase()} (${resolveCodes(placeholder[1] ?? name, names)})`, unnamed: true };
}

type ReadableNetworkInput = {
  nodes: { name: string; kind: string; ref?: string | null | undefined }[];
  edges: { summary?: string | null | undefined; detail?: string | null | undefined }[];
  suggestions: { reason: string; detail?: string | null | undefined }[];
};

// The one place a network name is shaped: every name reads as a name, records without one
// follow the named ones, and an old code reads as its record's name, else "an old record" (#1493).
export function readableNetwork<T extends ReadableNetworkInput>(
  network: T,
): Omit<T, "nodes"> & { nodes: (T["nodes"][number] & { unnamed?: true })[] } {
  const names = new Map(
    network.nodes.flatMap((node): [string, string][] => {
      const name = node.ref ? baseName(node) : "";
      return node.ref && name && !CODE_ONLY.test(name) && !PLACEHOLDER.test(name) ? [[node.ref, name]] : [];
    }),
  );
  const resolveOptional = (value: string | null | undefined): string | null | undefined =>
    typeof value === "string" ? resolveCodes(value, names) : value;
  const nodes = network.nodes.map((node) => ({ ...node, ...readableName(node, names) }));
  return {
    ...network,
    nodes: [...nodes.filter((node) => !node.unnamed), ...nodes.filter((node) => node.unnamed)],
    edges: network.edges.map((edge) => ({
      ...edge,
      ...(edge.summary !== undefined ? { summary: resolveOptional(edge.summary) } : {}),
      ...(edge.detail !== undefined ? { detail: resolveOptional(edge.detail) } : {}),
    })),
    suggestions: network.suggestions.map((row) => ({
      ...row,
      reason: resolveCodes(row.reason, names),
      ...(row.detail !== undefined ? { detail: resolveOptional(row.detail) } : {}),
    })),
  };
}

const suggestedNodes = (snapshot: { suggestions: readonly { from: string; to: string; via?: string | null }[] }) =>
  new Set(snapshot.suggestions.flatMap(participants));

export type IndexedLink<TNode extends { id: string; name: string }, TEdge extends NetworkEdgeShape> = TEdge & {
  label: string | undefined;
  introducer: TNode | undefined;
  time: number;
};

export type IndexedConnection<TNode extends { id: string; name: string }, TEdge extends NetworkEdgeShape> = {
  other: TNode | undefined;
  links: IndexedLink<TNode, TEdge>[];
};

export function indexConnections<TNode extends { id: string; name: string }, TEdge extends NetworkEdgeShape>({
  nodes,
  edges,
}: {
  nodes: readonly TNode[];
  edges: readonly TEdge[];
}): Map<string, IndexedConnection<TNode, TEdge>[]> {
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const links: IndexedLink<TNode, TEdge>[] = edges
    .map((edge) => ({
      ...edge,
      label: EDGE_LABELS[edge.kind],
      introducer: edge.via ? nodesById.get(edge.via) : undefined,
      time: relationshipTime({ when: edge.when ?? null }),
    }))
    .sort((a, b) => b.time - a.time || compareIds(a, b));

  const byNode = new Map<string, Map<string, IndexedConnection<TNode, TEdge>>>();
  for (const link of links) {
    for (const id of participants({ from: link.from, to: link.to, via: link.via ?? null })) {
      // An introducer's connection opens the source of the introduction.
      const otherId = id === link.from ? link.to : link.from;
      let byOther = byNode.get(id);
      if (!byOther) {
        byOther = new Map();
        byNode.set(id, byOther);
      }
      let connection = byOther.get(otherId);
      if (!connection) {
        connection = { other: nodesById.get(otherId), links: [] };
        byOther.set(otherId, connection);
      }
      connection.links.push(link);
    }
  }
  return new Map(
    [...byNode].map(([id, byOther]) => [
      id,
      [...byOther.values()].sort(
        (a, b) =>
          (b.links[0]?.time ?? -Infinity) - (a.links[0]?.time ?? -Infinity) ||
          (a.other?.name ?? "").localeCompare(b.other?.name ?? "", "en-US") ||
          compareIds(a.other ?? { id: "" }, b.other ?? { id: "" }),
      ),
    ]),
  );
}

export function directoryNodes<TNode extends { id: string; name: string; unnamed?: boolean }>(snapshot: {
  nodes: readonly TNode[];
  suggestions: readonly { from: string; to: string; via?: string | null }[];
  connectionsByNode: ReadonlyMap<string, readonly unknown[]>;
}): TNode[] {
  const suggested = suggestedNodes(snapshot);
  const count = (node: TNode) => snapshot.connectionsByNode.get(node.id)?.length ?? 0;
  return [...snapshot.nodes].sort(
    (a, b) => count(b) - count(a) || Number(suggested.has(b.id)) - Number(suggested.has(a.id)) || compareNames(a, b),
  );
}

export function shortSummary(text: unknown): string {
  const value = String(text || "")
    .replace(/\s+/g, " ")
    .trim();
  return value.length > 160 ? `${value.slice(0, 157)}…` : value;
}

export function closestFocus({ key, index }: { key: string; index: number }, keys: readonly string[]): number {
  const match = keys.indexOf(key);
  return match < 0 ? Math.min(index, keys.length - 1) : match;
}

type RecordNode = { id: string; kind: string; name: string };
type Link = { id: string; from: string; to: string; kind: string; via?: string | null };
type People = { nodes: RecordNode[]; edges: Link[] };

/** Keep deals outside people's maps unless a deal is the starting record. */
export function peopleNetwork<T extends People>(snapshot: T, centre?: string): T {
  const nodes = snapshot.nodes.filter((node) => node.kind !== "deal" || node.id === centre);
  const ids = new Set(nodes.map((node) => node.id));
  return {
    ...snapshot,
    nodes,
    edges: snapshot.edges.filter((edge) => participants(edge).every((id) => ids.has(id))),
  };
}

const INTRODUCTIONS = new Set(["introduced", "intro", "referred", "referral"]);

/** The deals that have people on them, the most people first. */
export function teamDeals<T extends People>(snapshot: T): T["nodes"] {
  const people = new Map(
    snapshot.nodes.filter((node) => node.kind === "deal").map((deal) => [deal.id, new Set<string>()]),
  );
  for (const { from, to } of snapshot.edges) {
    if (people.has(from) && !people.has(to)) people.get(from)?.add(to);
    if (people.has(to) && !people.has(from)) people.get(to)?.add(from);
  }
  return snapshot.nodes
    .filter((node) => Boolean(people.get(node.id)?.size))
    .sort((a, b) => (people.get(b.id)?.size ?? 0) - (people.get(a.id)?.size ?? 0) || compareNames(a, b));
}

/** People linked to one deal and the referrer’s introductions to them. */
export function dealTeam<T extends People>(
  snapshot: T,
  dealId: string,
): {
  deal: T["nodes"][number];
  client: T["nodes"][number] | null;
  referrer: T["nodes"][number] | null;
  members: T["nodes"];
  edges: T["edges"];
} | null {
  const nodesById = new Map(snapshot.nodes.map((node) => [node.id, node]));
  const deal = nodesById.get(dealId);
  if (deal?.kind !== "deal") return null;
  const person = (id: string) => {
    const node = nodesById.get(id);
    return Boolean(node && node.kind !== "deal");
  };
  const onDeal = snapshot.edges.filter((edge) => edge.from === dealId || edge.to === dealId);
  const other = (edge: Link) => (edge.from === dealId ? edge.to : edge.from);
  const team = new Set(onDeal.map(other).filter(person));
  const clientEdge = onDeal.find((edge) => edge.kind === "client_deal" && person(other(edge)));
  const clientId = clientEdge ? other(clientEdge) : undefined;
  const referrerId =
    onDeal.find(
      (edge) => INTRODUCTIONS.has(edge.kind) && edge.to === dealId && person(edge.from) && edge.from !== clientId,
    )?.from ??
    snapshot.edges.find((edge) => INTRODUCTIONS.has(edge.kind) && edge.to === clientId && person(edge.from))?.from;
  if (referrerId) team.add(referrerId);
  const edges = snapshot.edges
    .filter((edge) => edge.from === referrerId && INTRODUCTIONS.has(edge.kind) && team.has(edge.to))
    .sort(compareIds);
  const introduced = new Set(edges.map((edge) => edge.to));
  const members = [...team]
    .filter((id) => id !== clientId && id !== referrerId)
    .flatMap((id) => {
      const node = nodesById.get(id);
      return node ? [node] : [];
    })
    .sort((a, b) => Number(introduced.has(b.id)) - Number(introduced.has(a.id)) || compareNames(a, b));
  return {
    deal,
    client: clientId ? (nodesById.get(clientId) ?? null) : null,
    referrer: referrerId ? (nodesById.get(referrerId) ?? null) : null,
    members,
    edges,
  };
}
