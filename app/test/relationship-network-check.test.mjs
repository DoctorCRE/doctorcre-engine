import test from "node:test";
import assert from "node:assert/strict";
import { relationshipNetworkFixture } from "../js/relationship-network-fixture.js";
import {
  directoryNodes,
  validNetwork,
  filterNetwork,
  introductionSuggestions,
  introductionRouteLabel,
  indexConnections,
  escapeHtml,
  nodeMeta,
} from "../js/relationship-network-model.js";
import { escapeText } from "../js/change-receipts.mjs";
import { createLiveClient } from "../js/live-client.js";

const node = (id) => ({ id, name: id });
const link = (from, to, when = null, via = null) => ({
  id: `${from}-${to}`, from, to, when, via, kind: "knows",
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
