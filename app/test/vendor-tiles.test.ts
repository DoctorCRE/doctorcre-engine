import assert from "node:assert/strict";
import test from "node:test";
import {
  chosenRelationships,
  filterChips,
  listRequestUrl,
  parseViewState,
  sameQuery,
  showsVendorTiles,
  toggledRelationship,
  vendorTiles,
  viewHref,
} from "../js/workspace-business-model.js";

const vendors = (search: string) => parseViewState("/vendors", search)?.query ?? assert.fail("a vendors address");

test("Vendors open on their tiles; a tile, a search, a filter or a record opens a list", () => {
  assert.equal(showsVendorTiles(vendors("")), true);
  assert.equal(showsVendorTiles(vendors("?owner=dell")), true, "the owner scope counts the tiles");
  for (const search of [
    "?all=true",
    "?category=banker",
    "?no_category=true",
    "?q=Demo",
    "?quiet=true",
    "?relationship=core",
  ])
    assert.equal(showsVendorTiles(vendors(search)), false, search);
  const opened = parseViewState("/vendors", "?record=00000000-0000-4000-8000-000000000001");
  assert.ok(opened);
  assert.equal(opened.query.all, "true", "a record opens over the All list");
  assert.equal(viewHref(opened.query), "/vendors?all=true", "closing it leaves All");
  assert.equal(vendors("?all=true&category=banker").all, "", "a category is its own list");
  assert.equal(showsVendorTiles(parseViewState("/clients", "")?.query), false);
});

test("All is a list of its own read, and the engine never hears the word", () => {
  const all = vendors("?all=true");
  assert.equal(sameQuery(all, vendors("")), false, "leaving the tiles reads the list");
  assert.equal(new URL(listRequestUrl(all), "http://demo.example").searchParams.has("all"), false);
  assert.equal(viewHref(all), "/vendors?all=true");
});

test("Stage chips choose any mix of stages, kept once each in screen order", () => {
  const none = vendors("?category=banker");
  const core = { ...none, relationship: toggledRelationship(none, "core") };
  const two = { ...core, relationship: toggledRelationship(core, "avoid") };
  assert.equal(two.relationship, "core,avoid");
  assert.equal(
    { ...two, relationship: toggledRelationship({ ...two }, "prospective") }.relationship,
    "core,prospective,avoid",
  );
  assert.deepEqual(chosenRelationships({ ...two, relationship: toggledRelationship(two, "core") }), ["avoid"]);
  assert.equal(toggledRelationship(two, ""), "", "All stages clears the choice");
  assert.equal(vendors("?category=banker&relationship=avoid,core,friendly,core").relationship, "core,avoid");
  assert.equal(new URL(viewHref(two), "http://demo.example").searchParams.get("relationship"), "core,avoid");
  assert.equal(sameQuery(none, two), true, "choosing stages re-reads nothing");
  assert.equal(
    filterChips(two).some((chip) => chip.key === "relationship"),
    false,
    "the stage chips show the choice",
  );
});

test("The tiles lead with All vendors, list categories with vendors by name and close with No category", () => {
  const relationship = { core: 1, established: 0, building: 0, prospective: 1, not_rated: 0, parked: 0, avoid: 0 };
  const counts = (count: number) => ({ count, quiet: 0, relationship });
  const summary = {
    all: counts(5),
    no_category: counts(1),
    categories: [
      { slug: "lender", label: "Lender", ...counts(2) },
      { slug: "empty", label: "Aardvark", ...counts(0) },
      { slug: "attorney", label: "Attorney", ...counts(2) },
    ],
  };
  assert.deepEqual(
    vendorTiles(summary).map(({ key, label, count, place }) => [key, label, count, place]),
    [
      ["all", "All vendors", 5, { all: "true" }],
      ["attorney", "Attorney", 2, { category: "attorney" }],
      ["lender", "Lender", 2, { category: "lender" }],
      ["no_category", "No category", 1, { no_category: "true" }],
    ],
  );
  assert.equal(vendorTiles({ ...summary, no_category: counts(0) }).at(-1)?.key, "lender", "no empty No category tile");
});
