import assert from "node:assert/strict";
import test from "node:test";
import { relationshipNetworkFixture } from "../src/ui/js/relationship-network-fixture.ts";
import { validNetwork } from "../src/ui/js/relationship-network-model.ts";
import { loadIntroductionSuggestions, loadLiveClient, moduleExports, record, required } from "./home-check-support.ts";

const { createLiveClient } = await loadLiveClient();

type Network = ReturnType<typeof relationshipNetworkFixture>;
type DirectoryNode = { id: string; name: string; unnamed?: boolean };
type Graph = {
  nodes: DirectoryNode[];
  edges: { id: string; from: string; to: string; kind: string; via: string | null }[];
};
const { directoryNodes, filterNetwork, introductionRouteLabel, indexConnections, escapeHtml, nodeMeta } =
  moduleExports<{
    directoryNodes(snapshot: Graph & { connectionsByNode: Map<string, unknown> }): DirectoryNode[];
    filterNetwork(snapshot: Network, filters: { territory?: string; vertical?: string; q?: string }): Network;
    introductionRouteLabel(path: { name: string }[]): string;
    indexConnections(snapshot: Graph): Map<string, unknown>;
    escapeHtml(value: string): string;
    nodeMeta(node: { kind: string; territory: string | null; vendor_type?: string; city?: string | null }): string;
  }>(await import(import.meta.resolve("../src/ui/js/relationship-network-model.ts")), {
    directoryNodes: "function",
    filterNetwork: "function",
    introductionRouteLabel: "function",
    indexConnections: "function",
    escapeHtml: "function",
    nodeMeta: "function",
  });
const { escapeText } = moduleExports<{ escapeText(value: string): string }>(
  await import(import.meta.resolve("../src/ui/js/change-receipts.ts")),
  { escapeText: "function" },
);
const { introductionSuggestions } = await loadIntroductionSuggestions();

const node = (id: string) => ({ id, name: id });
const link = (from: string, to: string, when: string | null = null, via: string | null = null) => ({
  id: `${from}-${to}`,
  from,
  to,
  when,
  via,
  kind: "knows",
});

test("Directory ranks by connection count, warm intros, named records, then name and ID", () => {
  const intro = { ...link("intro", "hub"), kind: "can_introduce" };
  const snapshot = {
    nodes: [
      node("isolated"),
      { ...node("unnamed"), unnamed: true },
      node("intro"),
      node("hub"),
      { id: "second", name: "Same name" },
      { id: "first", name: "Same name" },
    ],
    edges: [intro, link("unnamed", "hub"), link("first", "hub"), link("second", "hub")],
    suggestions: [intro],
  };
  const indexed = { ...snapshot, connectionsByNode: indexConnections(snapshot) };
  assert.deepEqual(
    directoryNodes(indexed).map(({ id }) => id),
    ["hub", "intro", "first", "second", "unnamed", "isolated"],
  );
});

test("relationship rendering uses the shared HTML escaping rule", () => {
  assert.equal(escapeHtml, escapeText);
  assert.equal(escapeHtml(`<a title="O'Brien">&`), "&lt;a title=&quot;O&#39;Brien&quot;&gt;&amp;");
});
test("network validates identities, aggregates and introduction reasons", () => {
  const value = relationshipNetworkFixture();
  assert.equal(validNetwork(value), true);
  for (const mutate of [
    (s: Network) => s.nodes.push(required(s.nodes[0])),
    (s: Network) => (required(s.edges[0]).from = "missing"),
    (s: Network) => (required(s.edges[0]).via = "missing"),
    (s: Network) => (required(s.edges[0]).kind = "guess"),
    (s: Network) => (required(s.referrals[0]).win_rate = 0.5),
    (s: Network) => (required(s.referrals[0]).won = 3),
    (s: Network) => (required(s.suggestions[0]).id = "missing"),
    (s: Network) => (required(s.suggestions[0]).reason = ""),
    (s: Network) => (s.valid_until = s.observed_at),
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
  assert.equal(filterNetwork(value, { territory: "Demo Inland", vertical: "dental" }).nodes.length, 0);
  assert.equal(filterNetwork(value, { q: "LENDING" }).nodes.length, 1);
});
test("Home shares graph reason, exact endpoints and owner scope", () => {
  const value = relationshipNetworkFixture(),
    intros = introductionSuggestions(value);
  assert.equal(required(intros[0]).reason, required(value.suggestions[0]).reason);
  assert.equal(required(required(intros[0]).path.at(-1)).kind, "lead");
  assert.equal(introductionSuggestions(value, { scope: "mine", actor: "dell" }).length, 0);
});
test("live read pins selector, abort and authenticated transport; auth status survives", async () => {
  let request: { url: string; init: RequestInit } | undefined;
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
  assert.match(required(request).url, /relationships\?contract=relationship-network.v1/);
  assert.equal(required(request).init.credentials, "same-origin");
  assert.ok(required(request).init.signal);
  await assert.rejects(
    createLiveClient({
      fetchImpl: async () => new Response("", { status: 401 }),
    }).getRelationshipNetwork(),
    (e: unknown) => record(e) && e.status === 401,
  );
});

test("R7 rejects malformed optional text fields and null relationship rows before typed rendering", () => {
  for (const [section, field] of [
    ["nodes", "territory"],
    ["nodes", "summary"],
    ["nodes", "owner"],
    ["nodes", "contact_state"],
    ["edges", "summary"],
    ["edges", "detail"],
    ["edges", "when"],
  ] satisfies ["nodes" | "edges", string][]) {
    const s = relationshipNetworkFixture();
    Reflect.set(required(s[section][0]), field, 123);
    assert.equal(validNetwork(s), false, `${section}.${field}`);
  }
  for (const section of ["referrals", "suggestions"] satisfies ("referrals" | "suggestions")[]) {
    const s = relationshipNetworkFixture();
    Reflect.set(s[section], 0, null);
    assert.equal(validNetwork(s), false);
  }
});

test("introduction paths retain the known person and recorded connector in order", () => {
  const value = relationshipNetworkFixture();
  required(value.edges[0]).via = "party:demo-build";
  required(value.suggestions[0]).via = "party:demo-build";
  const [intro] = introductionSuggestions(value);
  assert.deepEqual(
    required(intro).path.map((node) => node.name),
    ["Demo Healthcare Lending", "Demo Practice Builders", "Demo Dental Expansion"],
  );
  required(value.edges[0]).via = null;
  required(value.suggestions[0]).via = null;
  assert.deepEqual(
    required(introductionSuggestions(value)[0]).path.map((node) => node.name),
    ["Demo Healthcare Lending", "Demo Dental Expansion"],
  );
});

test("introduction route labels preserve ordered names as plain text", () => {
  assert.equal(
    introductionRouteLabel([{ name: "Source <team> & partners" }, { name: "Connector" }, { name: "Destination" }]),
    "Source <team> & partners → Connector → Destination",
  );
  assert.equal(introductionRouteLabel([{ name: "Source" }, { name: "Destination" }]), "Source → Destination");
});

test("a vendor card reads as its type and city, falling back to Vendor and its territory", () => {
  const vendor = { kind: "vendor", territory: "Demo Coast" };
  assert.equal(nodeMeta({ ...vendor, vendor_type: "CPA", city: "Demo City" }), "CPA · Demo City");
  assert.equal(nodeMeta({ ...vendor, vendor_type: "Lender", city: null, territory: null }), "Lender");
  assert.equal(nodeMeta({ ...vendor, vendor_type: " ", city: "Demo City" }), "Vendor · Demo City");
  assert.equal(nodeMeta(vendor), "Vendor · Demo Coast");
  assert.equal(nodeMeta({ kind: "vendor", territory: null }), "Vendor");
  assert.equal(
    nodeMeta({ kind: "client", territory: "Demo Coast", vendor_type: "CPA", city: "Demo City" }),
    "Client · Demo Coast",
  );
});
