import type { ELK, ElkExtendedEdge, ElkNode } from "elkjs/lib/elk.bundled.js";

type RelationshipGraphNodeInput = { id: string; height?: number };
type RelationshipGraphEdgeInput = { from: string; to: string; kind: string; via?: string | null };
type RelationshipPoint = { x: number; y: number };
type RelationshipBox = RelationshipPoint & { w: number; h: number };
type RelationshipEdgeRoute = { points: RelationshipPoint[]; mid: RelationshipPoint };
type RelationshipGraphLayout = {
  width: number;
  height: number;
  positions: Map<string, RelationshipPoint>;
  routes: Map<string, RelationshipEdgeRoute>;
};

let elk: ELK | undefined;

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

type Axis = keyof RelationshipPoint;
type Route = { id: string; pair: string; points: RelationshipPoint[] };
type Segment = { route: Route; a: RelationshipPoint; b: RelationshipPoint };

function boxEnd(box: RelationshipBox, axis: Axis): number {
  return box[axis] + (axis === "x" ? box.w : box.h);
}

function overlaps(a: number, b: number, low: number, high: number): boolean {
  return Math.min(a, b) < high && Math.max(a, b) > low;
}

function sameBox(a: RelationshipBox, b: RelationshipBox): boolean {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

function manhattanLength(points: readonly RelationshipPoint[]): number {
  return points.slice(1).reduce((total, pt, index) => {
    const prev = points[index];
    return prev ? total + Math.abs(pt.x - prev.x) + Math.abs(pt.y - prev.y) : total;
  }, 0);
}

const CARD_PADDING = 4;
const WIDE_PADDING = 8;
const GUTTER = 12;
const WIDE_GUTTER = 20;
// With CARD_PADDING this keeps a leg 8px behind a 10.2px arrowhead.
const HEAD_REACH = 15;
const EXIT_SHIFTS = [0, -14, 14, -28, 28];
const EXIT_INSET = 8;

type Candidate = { points: RelationshipPoint[]; shift: number; gutter: number };
type CardSide = { axis: Axis; edge: number; outward: 1 | -1 };

function legsClear({ points }: Candidate, box: RelationshipBox, padding: number): boolean {
  return points.slice(1).every((point, index) => {
    const prev = points[index];
    return (
      !prev ||
      !(
        overlaps(prev.x, point.x, box.x - padding, boxEnd(box, "x") + padding) &&
        overlaps(prev.y, point.y, box.y - padding, boxEnd(box, "y") + padding)
      )
    );
  });
}

function introducerCandidates(from: RelationshipBox, to: RelationshipPoint): Candidate[] {
  const sides: CardSide[] = [
    { axis: "x", edge: boxEnd(from, "x"), outward: 1 },
    { axis: "x", edge: from.x, outward: -1 },
    { axis: "y", edge: boxEnd(from, "y"), outward: 1 },
    { axis: "y", edge: from.y, outward: -1 },
  ];
  const exits = sides.filter(({ axis, edge, outward }) => (to[axis] - edge) * outward >= 0);
  const gutters = exits.length ? [GUTTER, WIDE_GUTTER] : [];
  const candidates = (exits.length ? EXIT_SHIFTS : [0]).flatMap((by) =>
    (exits.length ? exits : sides).flatMap(({ axis, edge, outward }): Candidate[] => {
      const cross = axis === "x" ? "y" : "x";
      const start = from[cross];
      const end = boxEnd(from, cross);
      const mid = (start + end) / 2;
      const port = by === 0 ? mid : Math.min(end - EXIT_INSET, Math.max(start + EXIT_INSET, mid + by));
      const shift = Math.abs(port - mid);
      const point = (along: number, across: number): RelationshipPoint =>
        axis === "x" ? { x: along, y: across } : { x: across, y: along };
      const exit = point(edge, port);
      return [
        { points: [exit, point(to[axis], port), to], shift, gutter: 0 },
        ...gutters.map((gutter) => {
          const lane = edge + outward * gutter;
          return { points: [exit, point(lane, port), point(lane, to[cross]), to], shift, gutter };
        }),
      ];
    }),
  );
  return candidates.sort(
    (a, b) =>
      a.shift - b.shift ||
      a.points.length - b.points.length ||
      manhattanLength(a.points) - manhattanLength(b.points) ||
      a.gutter - b.gutter,
  );
}

export function introducerRoute(
  from: RelationshipBox,
  to: RelationshipPoint,
  boxes: readonly RelationshipBox[],
  heads: readonly RelationshipPoint[] = [],
): RelationshipPoint[] {
  const candidates = introducerCandidates(from, to);
  const others = boxes.filter((box) => !sameBox(box, from));
  const headBoxes = heads.map(({ x, y }) => ({
    x: x - HEAD_REACH,
    y: y - HEAD_REACH,
    w: 2 * HEAD_REACH,
    h: 2 * HEAD_REACH,
  }));
  const clearOfCards = (candidate: Candidate, padding: number) =>
    others.every((box) => legsClear(candidate, box, padding));
  const clearOfHeads = (candidate: Candidate) => headBoxes.every((box) => legsClear(candidate, box, CARD_PADDING));
  const centered = candidates.filter(({ shift, gutter }) => shift === 0 && gutter !== WIDE_GUTTER);
  const original = centered.find((candidate) => clearOfCards(candidate, CARD_PADDING)) ?? centered[0];
  if (original && clearOfHeads(original)) return original.points;

  const chosen =
    candidates.find(
      (candidate) =>
        clearOfCards(candidate, candidate.gutter === WIDE_GUTTER ? WIDE_PADDING : CARD_PADDING) &&
        clearOfHeads(candidate),
    ) ??
    candidates.find((candidate) => clearOfCards(candidate, CARD_PADDING)) ??
    candidates[0];
  return chosen?.points ?? [];
}

function moveSegment({ route, a, b }: Segment, axis: Axis, position: number, boxes: readonly RelationshipBox[]): void {
  if (a[axis] === position) return;
  const previous = a[axis];
  a[axis] = position;
  b[axis] = position;
  // Moving the two bends also changes the lengths of the adjoining legs.
  const blocked = route.points.slice(1).some((end, index) => {
    const start = route.points[index];
    if (!start || (start !== a && start !== b && end !== a && end !== b)) return false;
    if (start.x === end.x) {
      return boxes.some(
        (box) => box.x < start.x && start.x < boxEnd(box, "x") && overlaps(start.y, end.y, box.y, boxEnd(box, "y")),
      );
    }
    if (start.y === end.y) {
      return boxes.some(
        (box) => box.y < start.y && start.y < boxEnd(box, "y") && overlaps(start.x, end.x, box.x, boxEnd(box, "x")),
      );
    }
    return true;
  });
  if (blocked) {
    a[axis] = previous;
    b[axis] = previous;
  }
}

function byPair(segments: readonly Segment[]): Segment[][] {
  const lanes = new Map<string, Segment[]>();
  for (const segment of segments) {
    const pair = segment.route.pair;
    const lane = lanes.get(pair);
    if (lane) lane.push(segment);
    else lanes.set(pair, [segment]);
  }
  return [...lanes.values()];
}

function spreadPortsOnSide(
  ends: readonly Segment[],
  boxes: readonly RelationshipBox[],
  box: RelationshipBox,
  side: number,
  axis: Axis,
  cross: Axis,
): void {
  const onSide = (point: RelationshipPoint, box: RelationshipBox, side: number) =>
    Math.abs(point[cross] - side) <= 4 && point[axis] >= box[axis] && point[axis] <= boxEnd(box, axis);
  const ports = ends.filter(({ a }) => onSide(a, box, side));
  const lanes = byPair(ports)
    .map((segments) => ({
      segments,
      position: Math.min(...segments.map(({ a }) => a[axis])),
    }))
    .sort((a, b) => a.position - b.position);
  if (lanes.length < 2) return;
  const low = box[axis] + 12;
  const high = boxEnd(box, axis) - 12;
  const pitch = Math.min(14, (high - low) / (lanes.length - 1));
  if (pitch <= 0) return;
  const first = lanes[0]?.position ?? low;
  const last = lanes.at(-1)?.position ?? high;
  const half = ((lanes.length - 1) * pitch) / 2;
  const center = Math.max(low + half, Math.min(high - half, (first + last) / 2));
  for (const [index, { segments }] of lanes.entries()) {
    const position = center - half + index * pitch;
    for (const segment of segments) {
      const { route, b } = segment;
      if (
        route.points.length === 2 &&
        !boxes.some(
          (other) =>
            other !== box &&
            (onSide(b, other, other[cross]) || onSide(b, other, boxEnd(other, cross))) &&
            position >= other[axis] &&
            position <= boxEnd(other, axis),
        )
      )
        continue;
      moveSegment(segment, axis, position, boxes);
    }
  }
}

function spreadPorts(routes: readonly Route[], boxes: readonly RelationshipBox[], axis: Axis, cross: Axis): void {
  const ends = routes.flatMap((route) => {
    const { points } = route;
    const first = points[0];
    const second = points[1];
    const last = points.at(-1);
    const penultimate = points.at(-2);
    if (!first || !second || !last || !penultimate) return [];
    return [
      { route, a: first, b: second },
      { route, a: last, b: penultimate },
    ].filter(({ a, b }) => a[axis] === b[axis]);
  });
  for (const box of boxes) {
    for (const side of [box[cross], boxEnd(box, cross)]) {
      spreadPortsOnSide(ends, boxes, box, side, axis, cross);
    }
  }
}

function spreadBendGroup(
  group: (Segment & { low: number; high: number })[],
  boxes: readonly RelationshipBox[],
  axis: Axis,
  cross: Axis,
): void {
  const ordered = group.sort((a, b) => a.low - b.low || a.route.id.localeCompare(b.route.id));
  const lanes = byPair(ordered);
  if (lanes.length < 2) return;
  const cx = (Math.min(...group.map(({ a }) => a[axis])) + Math.max(...group.map(({ a }) => a[axis]))) / 2;
  const low = Math.min(...group.map((segment) => segment.low));
  const high = Math.max(...group.map((segment) => segment.high));
  let gapL = -Infinity;
  let gapR = Infinity;
  for (const box of boxes) {
    if (!overlaps(low, high, box[cross], boxEnd(box, cross))) continue;
    const end = boxEnd(box, axis);
    if (end <= cx) gapL = Math.max(gapL, end);
    if (box[axis] >= cx) gapR = Math.min(gapR, box[axis]);
  }
  const pitch = Math.min(10, (gapR - gapL - 20) / (lanes.length - 1));
  if (pitch <= 0) return;
  const half = ((lanes.length - 1) * pitch) / 2;
  const center = Math.max(gapL + 10 + half, Math.min(gapR - 10 - half, cx));
  for (const [index, lane] of lanes.entries()) {
    for (const segment of lane) moveSegment(segment, axis, center - half + index * pitch, boxes);
  }
}

function spreadBends(routes: readonly Route[], boxes: readonly RelationshipBox[], axis: Axis, cross: Axis): void {
  const segments = routes.flatMap((route) =>
    route.points.slice(2, -1).flatMap((b, index) => {
      const a = route.points[index + 1];
      if (!a || a[axis] !== b[axis] || a[cross] === b[cross]) return [];
      return [{ route, a, b, low: Math.min(a[cross], b[cross]), high: Math.max(a[cross], b[cross]) }];
    }),
  );
  const parents = segments.map((_, index) => index);
  function root(index: number): number {
    const parent = parents[index] ?? index;
    if (parent === index) return index;
    const leader = root(parent);
    parents[index] = leader;
    return leader;
  }
  const groups = new Map<number, typeof segments>();
  for (const [index, segment] of segments.entries()) {
    for (const [otherIndex, other] of segments.entries()) {
      if (otherIndex >= index) break;
      if (Math.abs(segment.a[axis] - other.a[axis]) <= 6 && segment.low < other.high && other.low < segment.high) {
        parents[root(index)] = root(otherIndex);
      }
    }
  }
  for (const [index, segment] of segments.entries()) {
    const leader = root(index);
    const group = groups.get(leader);
    if (group) group.push(segment);
    else groups.set(leader, [segment]);
  }
  for (const group of groups.values()) {
    spreadBendGroup(group, boxes, axis, cross);
  }
}

export function separateParallelLanes(
  routes: ReadonlyMap<string, readonly RelationshipPoint[]>,
  boxes: readonly RelationshipBox[],
  pairOf: (id: string) => string,
): Map<string, RelationshipPoint[]> {
  const copies = [...routes].map(([id, points]) => ({
    id,
    pair: pairOf(id),
    points: points.map((point) => ({ ...point })),
  }));
  spreadPorts(copies, boxes, "y", "x");
  spreadPorts(copies, boxes, "x", "y");
  spreadBends(copies, boxes, "x", "y");
  spreadBends(copies, boxes, "y", "x");
  return new Map(copies.map(({ id, points }) => [id, points]));
}

function buildElkInput({
  nodes,
  edges,
  nodeWidth,
  nodeHeight,
  maxWidth,
  maxHeight,
}: {
  nodes: RelationshipGraphNodeInput[];
  edges: RelationshipGraphEdgeInput[];
  nodeWidth: number;
  nodeHeight: number;
  maxWidth: number;
  maxHeight: number;
}): ElkNode {
  const nodeIds = new Set(nodes.map((n) => n.id));
  const direction = maxWidth >= 520 ? "RIGHT" : "DOWN";
  // A wide map spends its width on longer links, so each arrow and its route read at a glance instead of as a stub.
  const betweenLayers = Math.round(Math.min(96, Math.max(48, maxWidth / 12)));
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
      "elk.spacing.componentComponent": "48",
      "elk.spacing.nodeNode": "24",
      "elk.layered.spacing.nodeNodeBetweenLayers": String(betweenLayers),
      "elk.spacing.edgeNode": "24",
      "elk.layered.spacing.edgeNodeBetweenLayers": "22",
      "elk.spacing.edgeEdge": "12",
      "elk.layered.spacing.edgeEdgeBetweenLayers": "12",
      "elk.padding": "[top=12,left=16,bottom=12,right=16]",
      "elk.aspectRatio": String(Math.max(1, Math.min(3, maxWidth / Math.max(240, maxHeight)))),
      "elk.layered.wrapping.strategy": "MULTI_EDGE",
      "elk.layered.wrapping.additionalEdgeSpacing": "16",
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
  maxHeight,
}: {
  nodes: RelationshipGraphNodeInput[];
  edges: RelationshipGraphEdgeInput[];
  nodeWidth: number;
  nodeHeight: number;
  maxWidth: number;
  maxHeight: number;
}): Promise<RelationshipGraphLayout> {
  if (!nodes.length) {
    return {
      width: Math.max(maxWidth, nodeWidth + 48),
      height: nodeHeight + 48,
      positions: new Map(),
      routes: new Map(),
    };
  }
  const bundled = await import("elkjs/lib/elk.bundled.js");
  // The browser bundle exports the CommonJS constructor as its default.
  const Elk = bundled.default as unknown as typeof import("elkjs/lib/elk-api.js").default;
  elk ??= new Elk({ algorithms: ["layered"] });
  const result = await elk.layout(buildElkInput({ nodes, edges, nodeWidth, nodeHeight, maxWidth, maxHeight }));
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
  const boxes = nodes.flatMap((node) => {
    const position = positions.get(node.id);
    return position ? [{ ...position, w: nodeWidth, h: node.height ?? nodeHeight }] : [];
  });
  const pairs = new Map(edges.map(({ from, to }, index) => [`e${index}`, [from, to].sort().join("|")]));
  const rawRoutes = new Map<string, RelationshipPoint[]>();
  for (const edge of result.edges ?? []) {
    const rawPoints = collectEdgePoints(edge);
    if (rawPoints.length >= 2) {
      const points = rawPoints.map((pt) => ({
        x: Math.round((pt.x + offsetX) * 10) / 10,
        y: Math.round(pt.y * 10) / 10,
      }));
      rawRoutes.set(edge.id, points);
    }
  }
  const routes = new Map<string, RelationshipEdgeRoute>();
  for (const [id, points] of separateParallelLanes(rawRoutes, boxes, (id) => pairs.get(id) ?? id)) {
    routes.set(id, { points, mid: polylineMidpoint(points) });
  }
  return { width, height: rawHeight, positions, routes };
}
