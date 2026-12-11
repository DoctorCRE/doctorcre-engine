import assert from "node:assert/strict";
import test from "node:test";

import {
  introducerRoute,
  layoutRelationshipGraph,
  separateParallelLanes,
} from "../src/ui/relationship-graph-layout.ts";

function route(...points: [number, number][]) {
  return points.map(([x, y]) => ({ x, y }));
}

const pairOf = (id: string) => id;

test("overlapping stems for different pairs take separate lanes", () => {
  const routes = new Map([
    ["a", route([40, 24], [100, 24], [100, 90], [160, 90])],
    ["b", route([40, 44], [100, 44], [100, 104], [160, 104])],
  ]);
  const result = separateParallelLanes(routes, [], pairOf);
  const a = result.get("a")?.[1];
  const b = result.get("b")?.[1];
  assert.ok(a && b && Math.abs(a.x - b.x) >= 8);
  assert.equal(a.x, result.get("a")?.[2]?.x);
  assert.equal(b.x, result.get("b")?.[2]?.x);
  assert.equal(routes.get("a")?.[1]?.x, 100);
});

test("three pairs sharing a card port leave room for separate arrowheads", () => {
  const boxes = [{ x: 0, y: 0, w: 40, h: 72 }];
  const routes = new Map([
    ["a", route([40, 36], [80, 36], [80, 90], [160, 90])],
    ["b", route([40, 36], [100, 36], [100, 104], [160, 104])],
    ["c", route([40, 36], [120, 36], [120, 118], [160, 118])],
  ]);
  const result = separateParallelLanes(routes, boxes, pairOf);
  assert.deepEqual(
    [...result.values()].map((points) => points[0]?.y),
    [20, 36, 52],
  );
  for (const points of result.values()) assert.equal(points[0]?.y, points[1]?.y);
});

test("routes between the same pair stay bundled", () => {
  const routes = new Map([
    ["a", route([40, 36], [100, 36], [100, 90], [160, 90])],
    ["b", route([40, 36], [100, 36], [100, 104], [160, 104])],
  ]);
  assert.deepEqual(
    separateParallelLanes(routes, [{ x: 0, y: 0, w: 40, h: 72 }], () => "a|b"),
    routes,
  );
});

test("horizontal lanes stay outside adjacent cards", () => {
  const boxes = [
    { x: 0, y: 0, w: 170, h: 90 },
    { x: 0, y: 120, w: 170, h: 80 },
  ];
  const routes = new Map([
    ["a", route([24, 90], [24, 104], [110, 104], [110, 120])],
    ["b", route([44, 90], [44, 104], [138, 104], [138, 120])],
  ]);
  const result = separateParallelLanes(routes, boxes, pairOf);
  assert.deepEqual(
    [...result.values()].map((points) => points[1]?.y),
    [100, 110],
  );
  for (const points of result.values()) {
    for (const { x, y } of points) {
      assert.ok(boxes.every((box) => x <= box.x || x >= box.x + box.w || y <= box.y || y >= box.y + box.h));
    }
  }
});

test("a straight route shifts only when both of its ports still fit", () => {
  const boxes = [
    { x: 0, y: 0, w: 40, h: 72 },
    { x: 150, y: 32, w: 40, h: 40 },
  ];
  const routes = new Map([
    ["a", route([40, 34], [150, 34])],
    ["b", route([40, 34], [80, 34], [80, 90], [160, 90])],
  ]);
  const result = separateParallelLanes(routes, boxes, pairOf);
  assert.deepEqual(result.get("a"), routes.get("a"));
  assert.deepEqual(result.get("b")?.slice(0, 2), route([40, 42], [80, 42]));
});

test("a hub is between its neighbors and its arrows still point to them", async () => {
  const nodes = ["hub", "first", "second", "third", "fourth"].map((id) => ({ id }));
  const edges = nodes.slice(1).map(({ id }) => ({ from: "hub", to: id, kind: "knows" }));
  const { positions, routes } = await layoutRelationshipGraph({
    nodes,
    edges,
    nodeWidth: 200,
    nodeHeight: 60,
    maxWidth: 1050,
    maxHeight: 620,
  });
  const hub = positions.get("hub");
  assert.ok(hub);
  const sides = new Set<boolean>();
  for (const [index, edge] of edges.entries()) {
    const neighbor = positions.get(edge.to);
    const points = routes.get(`e${index}`)?.points;
    assert.ok(neighbor && points);
    const left: boolean = neighbor.x < hub.x;
    sides.add(left);
    assert.equal(points[0]?.x, left ? hub.x : hub.x + 200);
    assert.equal(points.at(-1)?.x, left ? neighbor.x + 200 : neighbor.x);
  }
  assert.equal(sides.size, 2);
});

test("a long relationship chain wraps to fit a desktop map", async () => {
  const nodes = Array.from({ length: 8 }, (_, index) => ({ id: String(index) }));
  const edges = nodes.slice(1).map(({ id }, index) => ({ from: String(index), to: id, kind: "knows" }));
  const maxWidth = 1150;
  const result = await layoutRelationshipGraph({
    nodes,
    edges,
    nodeWidth: 176,
    nodeHeight: 60,
    maxWidth,
    maxHeight: 730,
  });
  assert.ok(result.width / result.height <= 3, `layout is ${result.width} × ${result.height}`);
  assert.ok(result.width <= maxWidth / 0.85, "the chain fits at 85% scale or better");
  assert.equal(result.routes.size, edges.length);
});

test("a chain that fits the map keeps its links from doubling back", async () => {
  const nodes = ["first", "second", "third", "fourth"].map((id) => ({ id }));
  const edges = [
    { from: "first", to: "second", kind: "knows" },
    { from: "second", to: "third", kind: "knows" },
    { from: "third", to: "fourth", kind: "knows" },
  ];
  const nodeWidth = 176;
  const maxWidth = 1120;
  const { routes, width } = await layoutRelationshipGraph({
    nodes,
    edges,
    nodeWidth,
    nodeHeight: 60,
    maxWidth,
    maxHeight: 650,
  });
  assert.equal(width, maxWidth);
  assert.equal(routes.size, edges.length);
  for (const { points } of routes.values()) {
    for (const [index, point] of points.slice(1).entries()) {
      const previous = points[index];
      assert.ok(previous);
      assert.ok(previous.x - point.x <= nodeWidth, `link doubles back from ${previous.x} to ${point.x}`);
    }
  }
});

test("three connected records keep short links across the map", async () => {
  const nodes = ["lender", "client", "contact"].map((id) => ({ id }));
  const edges = [
    { from: "lender", to: "client", kind: "knows" },
    { from: "client", to: "contact", kind: "knows" },
    { from: "lender", to: "contact", kind: "can_introduce" },
  ];
  const maxWidth = 1050;
  const { routes } = await layoutRelationshipGraph({
    nodes,
    edges,
    nodeWidth: 200,
    nodeHeight: 72,
    maxWidth,
    maxHeight: 620,
  });
  assert.equal(routes.size, edges.length);
  for (const { points } of routes.values()) {
    const length = points.slice(1).reduce((sum, point, index) => {
      const previous = points[index];
      assert.ok(previous);
      return sum + Math.abs(point.x - previous.x) + Math.abs(point.y - previous.y);
    }, 0);
    assert.ok(length <= maxWidth / 2, `the link travels ${length}px on a ${maxWidth}px map`);
  }
});

type Box = { x: number; y: number; w: number; h: number };
type Point = { x: number; y: number };

function assertClear(points: Point[], obstacles: Box[], clearance = 4) {
  for (const [index, a] of points.slice(0, -1).entries()) {
    const b = points[index + 1];
    assert.ok(b && (a.x === b.x || a.y === b.y), "each leg is orthogonal");
    for (const box of obstacles) {
      assert.ok(
        Math.max(a.x, b.x) <= box.x - clearance ||
          Math.min(a.x, b.x) >= box.x + box.w + clearance ||
          Math.max(a.y, b.y) <= box.y - clearance ||
          Math.min(a.y, b.y) >= box.y + box.h + clearance,
        `the route clears the card: ${JSON.stringify({ a, b, box })}`,
      );
    }
  }
}

test("an introducer takes a clear right-angle route around a card", () => {
  const from = { x: 0, y: 0, w: 40, h: 40 };
  const to = { x: 120, y: 100 };
  const obstacle = { x: 60, y: 16, w: 24, h: 66 };
  const points = introducerRoute(from, to, [from, obstacle]);
  assert.deepEqual(points, route([20, 40], [20, 100], [120, 100]));
  assertClear(points, [obstacle]);
});

test("an introducer keeps 10px from neighboring cards", () => {
  const from = { x: 0, y: 0, w: 40, h: 60 };
  const to = { x: 120, y: 100 };
  const neighbor = { x: 60, y: 106, w: 24, h: 44 };
  assertClear(introducerRoute(from, to, [from, neighbor]), [neighbor], 10);
});

test("an introducer lands perpendicular to the link it annotates", () => {
  const from = { x: 0, y: 0, w: 40, h: 60 };
  const to = { x: 120, y: 100 };
  const legs: [Point, Point][] = [
    [
      { x: 96, y: 100 },
      { x: 144, y: 100 },
    ],
  ];
  assert.deepEqual(introducerRoute(from, to, [from]), route([20, 60], [20, 100], [120, 100]));
  assert.deepEqual(introducerRoute(from, to, [from], [], legs), route([40, 30], [120, 30], [120, 100]));
});

test("an introducer keeps its own lane beside a link 1px away", () => {
  const from = { x: 0, y: 0, w: 40, h: 60 };
  const to = { x: 120, y: 100 };
  const legs: [Point, Point][] = [
    [
      { x: 21, y: 50 },
      { x: 21, y: 110 },
    ],
  ];
  assert.deepEqual(introducerRoute(from, to, [from], [], legs, []), route([40, 30], [120, 30], [120, 100]));
});

test("an introducer routes through a side gutter when cards block both L-turns", () => {
  const from = { x: 400, y: 0, w: 176, h: 68 };
  const leftCard = { x: 160, y: 0, w: 176, h: 68 };
  const belowCard = { x: 400, y: 92, w: 176, h: 68 };
  const to = { x: 250, y: 120 };
  const points = introducerRoute({ ...from }, to, [from, leftCard, belowCard]);
  assertClear(points, [leftCard, belowCard]);
});

function assertClearOfHeads(points: Point[], heads: Point[], gap = 8) {
  const bodies = heads.map(({ x, y }) => ({ x: x - 10.2, y: y - 4.6, w: 10.2, h: 9.2 }));
  for (const [index, a] of points.slice(0, -1).entries()) {
    const b = points[index + 1];
    assert.ok(b);
    for (const body of bodies)
      assert.ok(
        Math.max(a.x, b.x) <= body.x - gap ||
          Math.min(a.x, b.x) >= body.x + body.w + gap ||
          Math.max(a.y, b.y) <= body.y - gap ||
          Math.min(a.y, b.y) >= body.y + body.h + gap,
        `the route keeps ${gap}px from an arrowhead: ${JSON.stringify({ a, b, body })}`,
      );
  }
}

test("an introducer leaves its card and runs its gutter clear of arrowheads landing beside it", () => {
  const left = { x: 688, y: 174, w: 176, h: 69 };
  const via = { x: 955, y: 163, w: 176, h: 69 };
  const below = { x: 955, y: 256, w: 176, h: 69 };
  const heads = [
    { x: 955, y: 201 },
    { x: 955, y: 284 },
    { x: 955, y: 297 },
  ];
  const to = { x: 738, y: 297 };
  assert.deepEqual(
    introducerRoute(via, to, [left, via, below]),
    route([955, 197.5], [943, 197.5], [943, 297], [738, 297]),
    "with no arrowheads the route is unchanged",
  );
  const points = introducerRoute(via, to, [left, via, below], heads);
  assert.equal(points[0]?.x, via.x, "it still leaves the card's side");
  assertClear(points, [left, below]);
  assertClearOfHeads(points, heads);
  assert.deepEqual(points, route([955, 224], [935, 224], [935, 297], [738, 297]));
});

test("a distant arrowhead leaves a crowded introducer route unchanged", () => {
  const from = { x: 400, y: 0, w: 176, h: 68 };
  const left = { x: 216, y: 16, w: 176, h: 68 };
  const below = { x: 400, y: 92, w: 176, h: 68 };
  const to = { x: 222, y: 92 };
  const points = introducerRoute(from, to, [from, left, below], [{ x: 576, y: 34 }]);
  assert.deepEqual(points, introducerRoute(from, to, [from, left, below]));
  assert.deepEqual(points, route([488, 68], [488, 88], [222, 88], [222, 92]));
  assertClear(points, [left, below]);
});

test("introducer paths clear cards in a twelve-record network", async () => {
  const nodes = Array.from({ length: 12 }, (_, index) => ({ id: String(index) }));
  const edges = Array.from({ length: 8 }, (_, index) => ({
    from: String((index % 4) + 4 * Math.floor(index / 4)),
    to: String((index % 4) + 4 * (Math.floor(index / 4) + 1)),
    kind: "knows",
    via: String(index ^ 1),
  }));
  const { positions, routes } = await layoutRelationshipGraph({
    nodes,
    edges,
    nodeWidth: 176,
    nodeHeight: 60,
    maxWidth: 1150,
    maxHeight: 730,
  });
  const boxes = new Map([...positions].map(([id, point]) => [id, { ...point, w: 176, h: 60 }]));
  for (const [index, edge] of edges.entries()) {
    const from = boxes.get(edge.via);
    const to = routes.get(`e${index}`)?.mid;
    assert.ok(from && to);
    assertClear(
      introducerRoute(from, to, [...boxes.values()]),
      [...boxes.values()].filter((box) => box !== from),
    );
  }
});
