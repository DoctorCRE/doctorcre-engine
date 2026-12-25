import assert from "node:assert/strict";
import test from "node:test";
import { addressHref, focusedItem, referralsHref } from "./boot-address.ts";
import { currentQuery, earlierQuery, isEarlier, mapView } from "./boot-query.ts";

const id = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const node = `node=party:${id}`;
const query = (search: string) => decodeURIComponent(currentQuery(search));

test("each view opens itself, and nothing in the address opens Deal team", () => {
  for (const [search, view] of [
    ["", "team"],
    ["?mode=live", "team"],
    ["?view=example", "team"],
    ["?view=team&list=coverage", "team"],
    [`?view=intro&${node}&context=lead&step=${other}`, "intro"],
    [`?view=ref&${node}&context=vendor&q=Example`, "ref"],
  ] as const) {
    assert.equal(mapView(search), view, search);
    if (view === new URLSearchParams(search).get("view")) assert.equal(`?${query(search)}`, search);
  }
  assert.equal(currentQuery(""), "");
});

test("a link saved for the earlier page opens the view that replaced its own", () => {
  for (const [saved, opened] of [
    ["view=map", "view=intro"],
    ["view=list&kind=vendor&owner=joe&mode=live", "view=intro&kind=vendor&owner=joe&mode=live"],
    ["view=map&category=cpa&territory=Example&vertical=dental&review=1", "view=intro"],
    ["view=referrals&q=Example", "view=ref&q=Example"],
    ["view=teams", "view=team"],
    [`view=teams&deal=deal:${id}`, `view=team&node=deal:${id}`],
    [`view=teams&node=party:${other}&deal=deal:${id}`, `view=team&node=deal:${id}`],
    [`view=map&node=deal:${id}`, `view=team&node=deal:${id}`],
    [`view=map&${node}`, `view=intro&${node}`],
    [`${node}&context=client`, `${node}&context=client&view=team`],
    [`${node}&context=vendor`, `${node}&context=vendor&view=ref`],
    [`${node}&context=lead&step=${other}`, `${node}&context=lead&step=${other}&view=intro`],
    [`view=map&${node}&context=contact`, `view=ref&${node}&context=contact`],
  ] as const)
    assert.equal(query(`?${saved}`), opened, saved);
});

test("a record saved with neither a view nor a role waits for its role", () => {
  for (const search of [`?${node}`, `?${node}&step=${other}`]) {
    assert.equal(mapView(search), "ref");
    assert.equal(`?${query(search)}`, search);
  }
});

test("an Engine without a view gets the earlier page's own address", () => {
  assert.equal(
    earlierQuery(`?view=intro&context=lead&${node}&step=${other}`, "intro"),
    `view=map&node=party%3A${id}&step=${other}&earlier=1`,
  );
  assert.equal(earlierQuery("?view=ref&deal=1&service=lender", "ref"), "view=referrals&earlier=1");
  assert.equal(isEarlier("?view=referrals&earlier=1"), true);
  assert.equal(isEarlier("?view=referrals"), false);
});

test("a named step or activity stays with its own record and leaves with it", () => {
  const search = `?${node}&step=${other}`;
  assert.deepEqual(focusedItem(search), { kind: "step", id: other });
  assert.deepEqual(focusedItem(`?activity=${other}`), { kind: "activity", id: other });
  assert.equal(focusedItem("?step=2"), null);
  const about = (party: string) =>
    ({ kind: "record", about: { kind: "party", id: party, context: "client" } }) as const;
  assert.match(addressHref(search, about(id), {}), new RegExp(`step=${other}`));
  assert.doesNotMatch(addressHref(search, about(other), {}), /step=/);
  assert.doesNotMatch(addressHref(search, { kind: "list" }, {}), /step=/);
  for (const item of [`step=${other}`, `activity=${other}`])
    assert.equal(
      decodeURIComponent(referralsHref(`?mode=live&view=intro&${node}&q=Example&${item}`, id)),
      `/relationships?view=ref&mode=live&${node}&${item}`,
    );
});
