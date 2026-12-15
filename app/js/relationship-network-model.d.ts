export function validNetwork(value: unknown): boolean;
type Network = {
  nodes: { name: string; kind: string; ref?: string }[];
  edges: { summary?: string | null; detail?: string | null }[];
  suggestions: { reason: string; detail?: string | null }[];
};
export function readableNetwork<T extends Network>(
  network: T,
): Omit<T, "nodes"> & { nodes: (T["nodes"][number] & { unnamed?: true })[] };
type RecordNode = { id: string; kind: string; name: string };
type Link = { id: string; from: string; to: string; kind: string; via?: string | null };
type People = { nodes: RecordNode[]; edges: Link[] };
export function peopleNetwork<T extends People>(snapshot: T, centre?: string): T;
export function teamDeals<T extends People>(snapshot: T): T["nodes"];
export function dealTeam<T extends People>(
  snapshot: T,
  dealId: string,
): {
  deal: T["nodes"][number];
  client: T["nodes"][number] | null;
  referrer: T["nodes"][number] | null;
  members: T["nodes"];
  edges: T["edges"];
} | null;
