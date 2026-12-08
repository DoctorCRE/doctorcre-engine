import type { ELK, ElkExtendedEdge, ElkNode } from "elkjs/lib/elk.bundled.js";

type RelationshipGraphNodeInput = { id: string; height?: number };
type RelationshipGraphEdgeInput = { from: string; to: string; kind: string; via?: string | null };
type RelationshipPoint = { x: number; y: number };
type RelationshipEdgeRoute = { points: RelationshipPoint[]; mid: RelationshipPoint };
type RelationshipGraphLayout = {
  width: number;
  height: number;
  positions: Map<string, RelationshipPoint>;
  routes: Map<string, RelationshipEdgeRoute>;
};

let elkInstance: ELK | undefined;

async function getElk() {
  const { default: Elk } = await import("elkjs/lib/elk.bundled.js");
  elkInstance ??= new Elk({ algorithms: ["layered"] });
  return elkInstance;
}

function collectEdgePoints(edge: ElkExtendedEdge): RelationshipPoint[] {
  const points: RelationshipPoint[] = [];
  for (const section of edge.sections ?? []) {
    for (const point of [section.startPoint, ...(section.bendPoints ?? []), section.endPoint]) {
      const prev = points.at(-1);
      if (!prev || prev.x !== point.x || prev.y !== point.y) {
        points.push({ x: point.x, y: point.y });
      }
    }
  }
  return points;
}

function segmentLength(a: RelationshipPoint, b: RelationshipPoint): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function polylineMidpoint(points: RelationshipPoint[]): RelationshipPoint {
  const first = points[0];
  if (!first) return { x: 0, y: 0 };
  if (points.length === 1) return first;
  const segments = points.slice(1).flatMap((b, index) => {
    const a = points[index];
    return a ? [{ a, b, len: segmentLength(a, b) }] : [];
  });
  const total = segments.reduce((sum, seg) => sum + seg.len, 0);
  const half = total / 2;
  let walked = 0;
  for (const { a, b, len } of segments) {
    if (walked + len >= half && len > 0) {
      const t = (half - walked) / len;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    walked += len;
  }
  return points[Math.floor(points.length / 2)] ?? first;
}

function cornerSegment(prev: RelationshipPoint, curr: RelationshipPoint, next: RelationshipPoint, radius: number) {
  const d1 = segmentLength(prev, curr);
  const d2 = segmentLength(curr, next);
  const r = Math.min(radius, d1 / 2, d2 / 2);
  if (r < 1) return `L${curr.x},${curr.y}`;
  const p1x = curr.x - ((curr.x - prev.x) / d1) * r;
  const p1y = curr.y - ((curr.y - prev.y) / d1) * r;
  const p2x = curr.x + ((next.x - curr.x) / d2) * r;
  const p2y = curr.y + ((next.y - curr.y) / d2) * r;
  return `L${p1x},${p1y} Q${curr.x},${curr.y} ${p2x},${p2y}`;
}

export function roundedOrthogonalPath(points: RelationshipPoint[], radius = 12): string {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last || points.length < 2) return "";
  if (points.length === 2) return `M${first.x},${first.y} L${last.x},${last.y}`;
  const interior = points.slice(1, -1).flatMap((curr, offset) => {
    const prev = points[offset];
    const next = points[offset + 2];
    return prev && next ? [cornerSegment(prev, curr, next, radius)] : [];
  });
  return [`M${first.x},${first.y}`, ...interior, `L${last.x},${last.y}`].join(" ");
}

function buildElkInput({
  nodes,
  edges,
  nodeWidth,
  nodeHeight,
  maxWidth,
}: {
  nodes: RelationshipGraphNodeInput[];
  edges: RelationshipGraphEdgeInput[];
  nodeWidth: number;
  nodeHeight: number;
  maxWidth: number;
}): ElkNode {
  const nodeIds = new Set(nodes.map((n) => n.id));
  const direction = maxWidth >= 520 ? "RIGHT" : "DOWN";
  const elkEdges = edges.flatMap((edge, index) =>
    nodeIds.has(edge.from) && nodeIds.has(edge.to) && edge.from !== edge.to
      ? [{ id: `e${index}`, sources: [edge.from], targets: [edge.to] }]
      : [],
  );
  return {
    id: "relationships-root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": direction,
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
      "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
      "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
      "elk.separateConnectedComponents": "true",
      "elk.spacing.componentComponent": "20",
      "elk.spacing.nodeNode": "14",
      "elk.layered.spacing.nodeNodeBetweenLayers": "72",
      "elk.spacing.edgeNode": "26",
      "elk.layered.spacing.edgeNodeBetweenLayers": "28",
      "elk.spacing.edgeEdge": "16",
      "elk.layered.spacing.edgeEdgeBetweenLayers": "16",
      "elk.padding": "[top=12,left=16,bottom=12,right=16]",
      "elk.aspectRatio": String(Math.max(1.5, Math.min(2.2, maxWidth / 340))),
    },
    children: nodes.map((node) => ({
      id: node.id,
      width: nodeWidth,
      height: node.height ?? nodeHeight,
    })),
    edges: elkEdges,
  };
}

export async function layoutRelationshipGraph({
  nodes,
  edges,
  nodeWidth,
  nodeHeight,
  maxWidth,
}: {
  nodes: RelationshipGraphNodeInput[];
  edges: RelationshipGraphEdgeInput[];
  nodeWidth: number;
  nodeHeight: number;
  maxWidth: number;
}): Promise<RelationshipGraphLayout> {
  if (!nodes.length) {
    return {
      width: Math.max(maxWidth, nodeWidth + 48),
      height: nodeHeight + 48,
      positions: new Map(),
      routes: new Map(),
    };
  }
  const elk = await getElk();
  const result = await elk.layout(buildElkInput({ nodes, edges, nodeWidth, nodeHeight, maxWidth }));
  const rawWidth = Math.ceil(result.width ?? nodeWidth + 48);
  const rawHeight = Math.ceil(result.height ?? nodeHeight + 48);
  const width = Math.max(rawWidth, maxWidth);
  const offsetX = Math.max(0, Math.round((width - rawWidth) / 2));
  const positions = new Map<string, RelationshipPoint>();
  for (const child of result.children ?? []) {
    positions.set(child.id, {
      x: Math.round((child.x ?? 0) + offsetX),
      y: Math.round(child.y ?? 0),
    });
  }
  const routes = new Map<string, RelationshipEdgeRoute>();
  for (const edge of result.edges ?? []) {
    const rawPoints = collectEdgePoints(edge);
    if (rawPoints.length >= 2) {
      const points = rawPoints.map((pt) => ({
        x: Math.round((pt.x + offsetX) * 10) / 10,
        y: Math.round(pt.y * 10) / 10,
      }));
      routes.set(edge.id, { points, mid: polylineMidpoint(points) });
    }
  }
  return { width, height: rawHeight, positions, routes };
}
