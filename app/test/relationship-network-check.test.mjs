import test from "node:test";
import assert from "node:assert/strict";
import { relationshipNetworkFixture } from "../js/relationship-network-fixture.js";
import {
  directoryNodes,
  validNetwork,
  filterNetwork,
  introductionSuggestions,
  introductionRouteLabel,
  focusedNetwork,
  indexConnections,
  escapeHtml,
  nodeMeta,
  arrowheadEnds,
} from "../js/relationship-network-model.js";
import { escapeText } from "../js/change-receipts.mjs";
import { createLiveClient } from "../js/live-client.js";

const node = (id) => ({ id, name: id });
const link = (from, to, when = null, via = null) => ({
  id: `${from}-${to}`, from, to, when, via, kind: "knows",
});

test("the default canvas puts a hub, its neighbors and the next strongest cluster ahead of isolated records", () => {
  const snapshot = {
    nodes: [
      "A isolated", "B outer", "C small", "D neighbor", "E small", "F hub", "G neighbor", "H neighbor",
      "I middle", "J medium", "K medium", "L medium",
    ].map(node),
    edges: [
      link("C small", "E small"),
      link("I middle", "D neighbor"),
      link("I middle", "B outer"),
      link("F hub", "G neighbor"),
      link("F hub", "H neighbor"),
      link("F hub", "I middle"),
      link("J medium", "K medium"),
      link("J medium", "L medium"),
    ],
    suggestions: [],
  };
  const graph = focusedNetwork(snapshot, null);
  assert.deepEqual(graph.nodes.map(({ id }) => id), [
    "F hub", "I middle", "G neighbor", "H neighbor", "B outer", "D neighbor",
    "J medium", "K medium", "L medium", "C small", "E small",
  ]);
  assert.equal(graph.edges.length, 8);
  assert.equal(graph.total, 11);
  assert.deepEqual(focusedNetwork(snapshot, "missing").nodes, graph.nodes);
  assert.deepEqual(focusedNetwork(snapshot, "A isolated").nodes.map(({ id }) => id), [
    "A isolated", ...graph.nodes.map(({ id }) => id),
  ]);
  assert.deepEqual(focusedNetwork({ ...snapshot, edges: [] }, "A isolated", 2).nodes.map(({ id }) => id), [
    "A isolated", "B outer",
  ]);
});

test("the canvas favors recent hubs and keeps the whole suggested introduction visible", () => {
  const introduction = { ...link("Y source", "Z target", null, "X connector"), kind: "can_introduce" };
  const snapshot = {
    nodes: ["A older", "B older", "C recent", "D recent", "X connector", "Y source", "Z target"].map(node),
    edges: [link("A older", "B older", "2026-01-01"), link("C recent", "D recent", "2026-02-01")],
    suggestions: [],
  };
  assert.deepEqual(focusedNetwork(snapshot, null, 2).nodes.map(({ id }) => id), ["C recent", "D recent"]);
  const offered = { ...snapshot, edges: [...snapshot.edges, introduction], suggestions: [introduction] };
  const graph = focusedNetwork(offered, null, 4);
  assert.deepEqual(graph.nodes.map(({ id }) => id), ["X connector", "Y source", "Z target"]);
  assert.deepEqual(graph.edges, [introduction]);
  assert.equal(graph.total, 7);
});

test("Directory ranks by connection count, warm intros, named records, then name and ID", () => {
  const intro = { ...link("intro", "hub"), kind: "can_introduce" };
  const snapshot = {
    nodes: [
      node("isolated"), { ...node("unnamed"), unnamed: true }, node("intro"), node("hub"),
      { id: "second", name: "Same name" }, { id: "first", name: "Same name" },
    ],
    edges: [intro, link("unnamed", "hub"), link("first", "hub"), link("second", "hub")],
    suggestions: [intro],
  };
  const indexed = { ...snapshot, connectionsByNode: indexConnections(snapshot) };
  assert.deepEqual(directoryNodes(indexed).map(({ id }) => id), [
    "hub", "intro", "first", "second", "unnamed", "isolated",
  ]);
});

test("relationship rendering uses the shared HTML escaping rule", () => {
  assert.equal(escapeHtml, escapeText);
  assert.equal(escapeHtml(`<a title="O'Brien">&`), '&lt;a title=&quot;O&#39;Brien&quot;&gt;&amp;');
});
test("network validates identities, aggregates and introduction reasons", () => {
  const value = relationshipNetworkFixture();
  assert.equal(validNetwork(value), true);
  for (const mutate of [
    (s) => s.nodes.push(s.nodes[0]),
    (s) => (s.edges[0].from = "missing"),
    (s) => (s.edges[0].via = "missing"),
    (s) => (s.edges[0].kind = "guess"),
    (s) => (s.referrals[0].win_rate = 0.5),
    (s) => (s.referrals[0].won = 3),
    (s) => (s.suggestions[0].id = "missing"),
    (s) => (s.suggestions[0].reason = ""),
    (s) => (s.valid_until = s.observed_at),
  ]) {
    const s = structuredClone(value);
    mutate(s);
    assert.equal(validNetwork(s), false);
  }
});
test("filters intersect and preserve closed exact graph links", () => {
  const value = relationshipNetworkFixture(),
    coast = filterNetwork(value, {
      territory: "Demo Coast",
      vertical: "dental",
    });
  assert.equal(coast.nodes.length, 6);
  const ids = new Set(coast.nodes.map((n) => n.id));
  assert.ok(coast.edges.every((e) => ids.has(e.from) && ids.has(e.to)));
  assert.equal(
    filterNetwork(value, { territory: "Demo Inland", vertical: "dental" }).nodes
      .length,
    0,
  );
  assert.equal(filterNetwork(value, { q: "LENDING" }).nodes.length, 1);
});
test("Home shares graph reason, exact endpoints and owner scope", () => {
  const value = relationshipNetworkFixture(),
    intros = introductionSuggestions(value);
  assert.equal(intros[0].reason, value.suggestions[0].reason);
  assert.equal(intros[0].path.at(-1).kind, "lead");
  assert.equal(
    introductionSuggestions(value, { scope: "mine", actor: "dell" }).length,
    0,
  );
  const graph = focusedNetwork(value, "party:demo-lender", 4);
  assert.equal(graph.nodes.length, 4);
  assert.ok(graph.nodes.some((n) => n.id === "party:demo-lead"));
  assert.equal(graph.total, 8);
});
test("live read pins selector, abort and authenticated transport; auth status survives", async () => {
  let request;
  const live = createLiveClient({
    fetchImpl: async (url, init) => {
      request = { url, init };
      return new Response(JSON.stringify(relationshipNetworkFixture()));
    },
  });
  assert.equal(
    validNetwork(
      await live.getRelationshipNetwork({
        signal: new AbortController().signal,
      }),
    ),
    true,
  );
  assert.match(request.url, /relationships\?contract=relationship-network.v1/);
  assert.equal(request.init.credentials, "same-origin");
  assert.ok(request.init.signal);
  await assert.rejects(
    createLiveClient({
      fetchImpl: async () => new Response("", { status: 401 }),
    }).getRelationshipNetwork(),
    (e) => e.status === 401,
  );
});

test('R7 rejects malformed optional text fields and null relationship rows before typed rendering',()=>{
 for(const [section,field] of [['nodes','territory'],['nodes','summary'],['nodes','owner'],['nodes','contact_state'],['edges','summary'],['edges','detail'],['edges','when']]) {
  const s=relationshipNetworkFixture();s[section][0][field]=123;assert.equal(validNetwork(s),false,`${section}.${field}`);
 }
 for(const section of ['referrals','suggestions']) {const s=relationshipNetworkFixture();s[section][0]=null;assert.equal(validNetwork(s),false);}
});


test("introduction paths retain the known person and recorded connector in order", () => {
  const value = relationshipNetworkFixture();
  value.edges[0].via = "party:demo-build";
  value.suggestions[0].via = "party:demo-build";
  const [intro] = introductionSuggestions(value);
  assert.deepEqual(intro.path.map(node => node.name), [
    "Demo Healthcare Lending", "Demo Practice Builders", "Demo Dental Expansion",
  ]);
  value.edges[0].via = null;
  value.suggestions[0].via = null;
  assert.deepEqual(introductionSuggestions(value)[0].path.map(node => node.name), [
    "Demo Healthcare Lending", "Demo Dental Expansion",
  ]);
});


test("introduction route labels preserve ordered names as plain text", () => {
  assert.equal(introductionRouteLabel([{ name: 'Source <team> & partners' }, { name: 'Connector' }, { name: 'Destination' }]), 'Source <team> & partners → Connector → Destination');
  assert.equal(introductionRouteLabel([{ name: 'Source' }, { name: 'Destination' }]), 'Source → Destination');
});

test("a vendor card reads as its type and city, falling back to Vendor and its territory", () => {
  const vendor = { kind: "vendor", territory: "Demo Coast" };
  assert.equal(nodeMeta({ ...vendor, vendor_type: "CPA", city: "Demo City" }), "CPA · Demo City");
  assert.equal(nodeMeta({ ...vendor, vendor_type: "Lender", city: null, territory: null }), "Lender");
  assert.equal(nodeMeta({ ...vendor, vendor_type: " ", city: "Demo City" }), "Vendor · Demo City");
  assert.equal(nodeMeta(vendor), "Vendor · Demo Coast");
  assert.equal(nodeMeta({ kind: "vendor", territory: null }), "Vendor");
  assert.equal(nodeMeta({ kind: "client", territory: "Demo Coast", vendor_type: "CPA", city: "Demo City" }), "Client · Demo Coast");
});

test("links landing within a head's height on one record share one arrowhead", () => {
  assert.deepEqual(arrowheadEnds([
    { to: "deal:a", x: 100, y: 50 },
    { to: "deal:a", x: 100, y: 50 },
    { to: "deal:a", x: 100, y: 60 },
    { to: "deal:a", x: 100, y: 70 },
    { to: "deal:b", x: 100, y: 52 },
  ]), [true, false, false, true, true]);
});
