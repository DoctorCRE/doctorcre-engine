import assert from "node:assert/strict";
import test from "node:test";
import { dealTeam, peopleNetwork, teamDeals } from "../js/relationship-network-model.js";

const node = (id: string, kind: string, name = id) => ({ id, kind, name, territory: "Demo Coast", verticals: [] });
const edge = (id: string, from: string, to: string, kind: string) => ({ id, from, to, kind, via: null });

// Synthetic only: one deal with a client, a referring partner and two vendors, plus an unrelated deal and person.
const network = {
  nodes: [
    node("deal:demo-move", "deal", "Demo Relocation"),
    node("deal:demo-other", "deal", "Demo Other Search"),
    node("party:demo-client", "client", "Demo Family Dental"),
    node("party:demo-partner", "vendor", "Demo Practice Lending"),
    node("party:demo-builder", "vendor", "Demo Builders"),
    node("party:demo-attorney", "vendor", "Demo Lease Counsel"),
    node("party:demo-stranger", "lead", "Demo Unrelated Clinic"),
  ],
  edges: [
    edge("client-deal", "party:demo-client", "deal:demo-move", "client_deal"),
    edge("partner-sent", "party:demo-partner", "deal:demo-move", "referred"),
    edge("builder-worked", "party:demo-builder", "deal:demo-move", "worked"),
    edge("attorney-worked", "party:demo-attorney", "deal:demo-move", "worked"),
    edge("partner-builder", "party:demo-partner", "party:demo-builder", "introduced"),
    edge("partner-client", "party:demo-partner", "party:demo-client", "introduced"),
    edge("partner-stranger", "party:demo-partner", "party:demo-stranger", "introduced"),
    edge("stranger-other", "party:demo-stranger", "deal:demo-other", "client_deal"),
    edge("client-stranger", "party:demo-client", "party:demo-stranger", "knows"),
  ],
};

test("Network maps people only, so deals and the links that end on them stay off it", () => {
  const people = peopleNetwork(network);
  assert.ok(people.nodes.every((one) => one.kind !== "deal"));
  assert.deepEqual(
    people.edges.map((one) => one.id),
    ["partner-builder", "partner-client", "partner-stranger", "client-stranger"],
  );
});

test("Deal Teams offers the deals with people on them, the largest team first", () => {
  assert.deepEqual(
    teamDeals(network).map((deal) => deal.id),
    ["deal:demo-move", "deal:demo-other"],
  );
});

test("a deal team centres on its client with the referring partner beside them and draws only the partner's introductions", () => {
  const team = dealTeam(network, "deal:demo-move");
  assert.ok(team);
  assert.equal(team.client?.id, "party:demo-client");
  assert.equal(team.partner?.id, "party:demo-partner");
  assert.deepEqual(
    team.members.map((member) => member.id),
    ["party:demo-builder", "party:demo-attorney"],
    "the person the partner introduced leads, then the rest by name",
  );
  assert.deepEqual(
    team.edges.map((one) => [one.from, one.to]),
    [
      ["party:demo-partner", "party:demo-builder"],
      ["party:demo-partner", "party:demo-client"],
    ],
  );
  const shown = [team.client, team.partner, ...team.members].map((one) => one?.id);
  assert.ok(!shown.includes("party:demo-stranger"), "an unrelated person stays off the team");
  assert.ok(!shown.includes("deal:demo-other"), "another deal stays off the team");
});

test("without a referrer, the person who introduced the client stands beside them", () => {
  const unreferred = { ...network, edges: network.edges.filter((one) => one.id !== "partner-sent") };
  const team = dealTeam(unreferred, "deal:demo-move");
  assert.equal(team?.partner?.id, "party:demo-partner");
  assert.equal(dealTeam(network, "party:demo-client"), null, "only a deal has a team");
});
