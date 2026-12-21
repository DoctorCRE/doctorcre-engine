import assert from "node:assert/strict";
import test from "node:test";
import {
  dealCamps,
  edgeEnd,
  egoLens,
  fanAnchors,
  fanPaths,
  nextTrail,
  pathTag,
  warmPaths,
  wirePath,
} from "../src/ui/relationship-lens.ts";

const person = (key: string, name = `Demo ${key}`) => ({ id: `party:demo-${key}`, name, kind: "vendor" });
const edge = (from: string, to: string, kind = "knows", via: string | null = null, when: string | null = null) => ({
  id: `${from}/${to}/${kind}`,
  from,
  to,
  kind,
  via,
  when,
});
const focus = person("focus", "Demo Focus");
const alpha = person("alpha", "Demo Alpha");
const beta = person("beta", "Demo Beta");
const delta = person("delta", "Demo Delta");
const other = person("other", "Demo Other");
const target = person("target", "Demo Target");
const remote = person("remote", "Demo Remote");
const ids = (nodes: { id: string }[]) => nodes.map(({ id }) => id);
const nodes = [other, focus, alpha, beta, delta, target, remote];

test("the lens splits directions and groups a record with inbound and outbound links on the left", () => {
  const lens = egoLens(
    {
      nodes,
      suggestions: [],
      edges: [
        edge(alpha.id, focus.id, "referred", beta.id, "2026-02-01"),
        edge(focus.id, alpha.id),
        edge(beta.id, focus.id, "works_with"),
        edge(delta.id, target.id, "introduced", focus.id),
        edge(focus.id, remote.id, "intro_received"),
      ],
    },
    focus.id,
  );
  assert.ok(lens);
  assert.deepEqual(ids(lens.inbound.map(({ node }) => node)), [alpha.id, delta.id]);
  assert.deepEqual(ids(lens.outbound.map(({ node }) => node)), [beta.id, remote.id, target.id]);
  assert.deepEqual(
    lens.inbound[0]?.links.map(({ label }) => label),
    ["Referred", "Knows"],
  );
  assert.equal(lens.inbound[0]?.links[0]?.via?.id, beta.id);
  assert.equal(lens.inbound[0]?.wire, "referred");
  assert.equal(lens.inbound[0]?.directed, true);
  assert.equal(lens.inbound[1]?.directed, true);
  assert.equal(lens.outbound[0]?.directed, false);
  assert.equal(lens.outbound[1]?.directed, true);
  assert.equal(lens.inbound[1]?.links[0]?.route?.node.id, target.id);
  assert.equal(lens.outbound[2]?.links[0]?.route?.node.id, delta.id);
});

test("the default skips isolated records and cards rank by offer, time, name and ID", () => {
  const earlierId = person("aa", beta.name);
  const edges = [
    edge(focus.id, beta.id),
    edge(focus.id, earlierId.id, "knows", null, "invalid"),
    edge(focus.id, alpha.id, "knows", null, "2026-02-01"),
    edge(focus.id, delta.id, "can_introduce"),
    edge(focus.id, target.id),
  ];
  const network = { nodes: [...nodes, earlierId], edges, suggestions: [edge(focus.id, delta.id, "can_introduce")] };
  const lens = egoLens(network, null);
  assert.equal(lens?.centre.id, focus.id);
  assert.equal(lens?.offers, 1);
  assert.deepEqual(
    lens?.outbound.map(({ node }) => node.id),
    [delta.id, alpha.id, earlierId.id, beta.id, target.id],
  );
  assert.equal(lens?.outbound[0]?.wire, "can_introduce");
  const isolated = egoLens(network, other.id);
  assert.equal(isolated?.centre.id, other.id);
  assert.deepEqual([isolated?.inbound, isolated?.outbound], [[], []]);
  const closed = egoLens({ ...network, can_request_introductions: false }, null);
  assert.equal(closed?.offers, null);
  assert.equal(closed?.outbound[0]?.node.id, alpha.id);
  assert.ok(closed?.outbound.every(({ offered }) => !offered));
  assert.equal(egoLens({ nodes: [], edges: [], suggestions: [] }, null), null);
});

test("warm paths rank offers first, then convergence, and choose deterministic forks and lines", () => {
  const far = person("far");
  const edges = [
    edge(focus.id, beta.id),
    edge(focus.id, alpha.id),
    edge(beta.id, target.id),
    edge(alpha.id, target.id),
    edge(alpha.id, remote.id),
    edge(remote.id, far.id),
    edge(beta.id, delta.id),
  ];
  const network = { nodes: [...nodes, far], edges, suggestions: [edge(remote.id, far.id, "can_introduce")] };
  const paths = warmPaths(network, focus.id);
  assert.deepEqual(ids(paths.map((path) => path.target)), [far.id, target.id, delta.id]);
  assert.equal(paths[0]?.shape, "line");
  assert.ok(paths[0]?.shape === "line");
  assert.deepEqual(ids(paths[0].chain), [alpha.id, remote.id, far.id]);
  assert.equal(paths[0]?.offered, true);
  assert.equal(paths[0]?.hops, 3);
  assert.ok(paths[1]?.shape === "fork");
  assert.equal(paths[1]?.routes, 2);
  assert.deepEqual(ids(paths[1]?.middles), [alpha.id, beta.id]);
  assert.deepEqual(warmPaths({ ...network, edges: [...edges].reverse() }, focus.id), paths);
  assert.equal(warmPaths({ ...network, can_request_introductions: false }, focus.id)[0]?.target.id, target.id);
  assert.equal(warmPaths({ ...network, edges: [edge(focus.id, beta.id, "introduced", alpha.id)] }, focus.id).length, 0);
});

test("warm paths cap route counts on a 200-neighbor hub", () => {
  const hubs = Array.from({ length: 200 }, (_, index) => person(`hub-${index}`));
  const network = {
    nodes: [focus, target, ...hubs],
    edges: hubs.flatMap(({ id }) => [edge(focus.id, id), edge(id, target.id)]),
    suggestions: [],
  };
  const [path] = warmPaths(network, focus.id);
  assert.ok(path?.shape === "fork");
  assert.equal(path.target.id, target.id);
  assert.equal(path.routes, 99);
  assert.equal(path.middles.length, 2);
});

test("the trail appends, truncates on a revisit and keeps the latest six records", () => {
  assert.deepEqual(nextTrail([], focus.id), [focus.id]);
  assert.deepEqual(nextTrail([focus.id, alpha.id, beta.id], alpha.id), [focus.id, alpha.id]);
  assert.deepEqual(nextTrail(ids(nodes.slice(0, -1)), remote.id), ids(nodes.slice(1)));
});

test("deal camps group seats by provenance, show roles and count work shared across camps", () => {
  const deal = { id: "deal:demo-move", name: "Demo Move", kind: "deal", owner: "joe" };
  const old = { id: "deal:demo-previous", name: "Demo Previous", kind: "deal" };
  const introduction = edge(alpha.id, delta.id, "introduced");
  const team = { deal, referrer: alpha, client: beta, members: [delta, other, target], edges: [introduction] };
  const network = {
    nodes: [...nodes, deal, old],
    suggestions: [],
    edges: [
      introduction,
      edge(beta.id, delta.id),
      edge(alpha.id, beta.id, "referred"),
      edge(beta.id, target.id),
      edge(delta.id, other.id),
      edge(other.id, delta.id, "works_with"),
      { ...edge(delta.id, deal.id, "worked"), summary: "Lender" },
      edge(other.id, deal.id, "worked"),
      edge(target.id, deal.id, "works_with"),
      edge(delta.id, old.id, "worked"),
      edge(other.id, old.id, "worked"),
    ],
  };
  const camps = dealCamps(team, network, () => "Joe");
  assert.deepEqual(
    camps.map(({ key, seats }) => [key, ids(seats.map(({ node }) => node))]),
    [
      ["referrer", [delta.id]],
      ["owner", [other.id]],
      ["client", [target.id]],
    ],
  );
  assert.equal(camps[0]?.headBadge, "Referrer");
  assert.equal(camps[2]?.headBadge, "Referred client");
  assert.equal(camps[1]?.title, "Joe's team");
  assert.deepEqual(camps[0]?.seats[0]?.badges, ["Brought by Demo Alpha", "Lender"]);
  assert.deepEqual(camps[1]?.seats[0]?.badges, ["Worked on"]);
  assert.deepEqual(camps[2]?.seats[0]?.badges, ["Works with"]);
  assert.deepEqual(camps[1]?.seats[0]?.ties, [{ other: delta, label: "Knows · Works with", sharedDeals: 1 }]);
  assert.deepEqual(camps[0]?.headTies, []);
  assert.deepEqual(
    camps[2]?.headTies.map(({ other: { id } }) => id),
    [delta.id],
  );
  assert.deepEqual(
    dealCamps({ ...team, members: [] }, network, () => "Joe").map(({ key }) => key),
    ["referrer", "client"],
  );
  assert.deepEqual(
    dealCamps({ ...team, referrer: null, members: [] }, network, () => "Joe").map(({ key }) => key),
    ["client"],
  );
});

test("shared-deal links are visible in Network and do not imply Deal Teams provenance", () => {
  const deal = { id: "deal:demo-move", name: "Demo Move", kind: "deal" };
  const team = { deal, referrer: null, client: beta, members: [other, delta], edges: [] };
  const shared = (from: string, to: string) => ({ ...edge(from, to, "works_with"), id: `team:${from}:${to}` });
  const network = {
    nodes: [deal, beta, other, delta, target],
    suggestions: [],
    edges: [
      shared(beta.id, other.id),
      shared(other.id, delta.id),
      shared(other.id, target.id),
      { ...edge(beta.id, delta.id), id: "link:demo-client-tie" },
    ],
  };
  const [owner, client] = dealCamps(team, network, () => "Joe");
  assert.equal(owner?.key, "owner");
  assert.deepEqual(
    owner.seats.map(({ node }) => node.id),
    [other.id],
  );
  assert.deepEqual(owner.seats[0]?.ties, []);
  assert.deepEqual(
    client?.seats.map(({ node }) => node.id),
    [delta.id],
  );
  const lens = egoLens(network, beta.id);
  assert.ok(lens?.outbound.some(({ node }) => node.id === other.id));
  assert.ok(warmPaths(network, beta.id).some((path) => path.target.id === target.id));
});

test("a fan preserves the order of its curves up to their shared point and from fanned anchors", () => {
  let seed = 37;
  const next = () => {
    seed = (seed * 48271) % 2147483647;
    return (seed / 2147483647) * 500;
  };
  for (let round = 0; round < 20; round++) {
    const ends = Array.from({ length: 10 }, () => ({ x: round % 2 ? 20 : 60, y: next() })).sort((a, b) => a.y - b.y);
    const shared = fanPaths({ x: 40, y: next() }, ends);
    const anchors = fanAnchors({ x: 40, top: 100, bottom: 260 }, ends.length);
    const fanned = ends.map((end, index) => {
      const anchor = anchors[index];
      assert.ok(anchor);
      return wirePath(anchor, end);
    });
    for (const paths of [shared, fanned]) {
      const curves = paths.map((path) =>
        [...path.matchAll(/-?[\d.]+(?:e[+-]?\d+)?/g)].map(([coordinate]) => Number(coordinate)),
      );
      for (let i = 1; i <= 50; i++) {
        const t = i / 51;
        const s = 1 - t;
        const y = curves.map(([, y0, , y1, , y2, , y3]) => {
          assert.ok(y0 !== undefined && y1 !== undefined && y2 !== undefined && y3 !== undefined);
          return s ** 3 * y0 + 3 * s * s * t * y1 + 3 * s * t * t * y2 + t ** 3 * y3;
        });
        assert.ok(y.every((value, index) => !index || value > (y[index - 1] ?? Infinity)));
      }
    }
  }
});

test("fanAnchors spreads wire starts within the inset card edge", () => {
  assert.deepEqual(fanAnchors({ x: 100, top: 20, bottom: 80 }, 1), [{ x: 100, y: 50 }]);
  assert.deepEqual(fanAnchors({ x: 100, top: 20, bottom: 80 }, 3), [
    { x: 100, y: 42 },
    { x: 100, y: 50 },
    { x: 100, y: 58 },
  ]);
  assert.deepEqual(fanAnchors({ x: 100, top: 20, bottom: 40 }, 3), [
    { x: 100, y: 28 },
    { x: 100, y: 30 },
    { x: 100, y: 32 },
  ]);
  for (const [top, bottom] of [
    [10, 26],
    [10, 42],
    [10, 120],
  ] as const) {
    for (const count of [1, 2, 4, 8]) {
      const points = fanAnchors({ x: 50, top, bottom }, count);
      assert.equal(points.length, count);
      assert.ok(points.every((point) => point.x === 50 && point.y >= top + 8 && point.y <= bottom - 8));
    }
  }
});

test("edgeEnd draws a +x arrowhead for directed links and a centred dot otherwise", () => {
  const arrow = edgeEnd({ x: 80, y: 40 }, true);
  assert.equal(arrow, "M 80 40 L 73 36.5 L 73 43.5 Z");
  const dot = edgeEnd({ x: 80, y: 40 }, false);
  assert.equal(dot, "M 77.5 40 a 2.5 2.5 0 1 0 5 0 a 2.5 2.5 0 1 0 -5 0");
});

test("egoLens marks directed and symmetric cards and pathTag formats line, fork and offered paths", () => {
  const lens = egoLens(
    {
      nodes: [focus, alpha, beta],
      suggestions: [],
      edges: [edge(focus.id, alpha.id, "introduced"), edge(focus.id, beta.id, "knows")],
    },
    focus.id,
  );
  assert.ok(lens);
  const byId = new Map(lens.outbound.map((card) => [card.node.id, card]));
  assert.equal(byId.get(alpha.id)?.directed, true);
  assert.equal(byId.get(beta.id)?.directed, false);
  assert.equal(
    pathTag({ target, shape: "line", hops: 2, routes: 1, chain: [alpha, target], offered: false }),
    "Via 1 contact",
  );
  assert.equal(
    pathTag({
      target,
      shape: "fork",
      hops: 2,
      routes: 3,
      middles: [alpha, beta],
      moreMiddles: 1,
      offered: false,
    }),
    "Via 1 contact · 3 paths",
  );
  assert.equal(
    pathTag({ target, shape: "line", hops: 3, routes: 1, chain: [alpha, beta, target], offered: false }),
    "Via 2 contacts",
  );
  assert.equal(
    pathTag({ target, shape: "fork", hops: 2, routes: 1, middles: [alpha], moreMiddles: 0, offered: false }),
    "Via 1 contact · 1 path",
  );
  assert.equal(
    pathTag({ target, shape: "line", hops: 3, routes: 1, chain: [alpha, beta, target], offered: true }),
    "Introduction on offer",
  );
});
