import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { createSearchCartState, createTourSearchCart } from "../src/ui/tours/search-cart.ts";
import { required } from "./test-values.ts";

const markup = readFileSync(new URL("../tours/route-editor.html", import.meta.url), "utf8");
const tourId = "10000000-0000-4000-8000-000000000001";
const otherTour = { id: "10000000-0000-4000-8000-000000000002", name: "Other example tour" };
const versionId = "20000000-0000-4000-8000-000000000001";
const propertyId = (index: number) => `30000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const oak = {
  property_id: propertyId(1),
  name: "Oak Example Suite",
  address: "100 Example Way",
  county: "Escambia",
  size: { value: 2200, unit: "SF" },
  property_type: "medical_office",
  source_label: "Example register",
  entrance_verified: true,
  caveat: "Confirm the suite number.",
};
const pine = { property_id: propertyId(2), name: "Pine Example Suite", county: "Bay" };
const searchPath = "/api/tours/properties/search";
const cartPath = "/api/tours/selection-cart";
const cartRead = `${cartPath}?tour_id=${tourId}`;
const digest = (value: string) => `sha256:${createHash("sha256").update(value).digest("hex")}`;
const page = (items: unknown[], cursor: string | null = null, hasMore = Boolean(cursor)) => ({
  search: { items, cursor, has_more: hasMore },
});
const saved = (ids: string[], version = 1) => ({
  cart: { tour_id: tourId, property_ids: ids, selection_version: version, selection_version_id: versionId },
});
type Reply = (path: string, body?: unknown) => unknown;

function openCart(
  t: TestContext,
  reply: Reply = (path) => {
    throw new Error(`Unexpected request ${path}`);
  },
) {
  const dom = new JSDOM(markup, { pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const { document } = dom.window;
  const state: ReturnType<typeof createSearchCartState> & { tour: typeof otherTour | null } = {
    ...createSearchCartState(),
    tour: { id: tourId, name: "Example tour" },
  };
  const calls: { path: string; body: unknown }[] = [];
  let key = 0;
  async function transport<T>(path: string, body?: unknown): Promise<T> {
    calls.push({ path, body: structuredClone(body) });
    // Fixtures can return malformed payloads to a caller that supplies its expected type.
    return (await reply(path, body)) as T;
  }
  const cart = createTourSearchCart({
    document,
    state,
    request: (path) => transport(path),
    post: transport,
    sha256: async (value) => digest(value),
    uuid: () => `save-${++key}`,
    reportTourReadFailure: () => {},
    renderComposerSummary: () => {},
  });
  const find = <E extends HTMLElement = HTMLElement>(selector: string) => required(document.querySelector<E>(selector));
  const text = (selector: string) => find(selector).textContent;
  const set = (selector: string, value: string) => {
    find<HTMLInputElement | HTMLSelectElement>(selector).value = value;
  };
  const button = (selector: string) => find<HTMLButtonElement>(selector);
  const resultTitles = () => [...document.querySelectorAll("#property-results strong")].map((item) => item.textContent);
  const pick = (property: typeof oak | typeof pine) =>
    button(`#property-results button[data-property-id="${property.property_id}"]`).click();
  return { cart, state, calls, find, text, set, button, resultTitles, pick, window: dom.window };
}

test("search submits normalized filters and pagination preserves previous results until filters change", async (t) => {
  const answers = [
    page([oak, { property_id: "invalid" }], "page-2"),
    page([{ ...oak, name: "Refreshed Oak Example Suite" }, pine], "page-3"),
    page([pine], "ignored", false),
  ];
  const { cart, calls, text, set, button, find, resultTitles } = openCart(t, () => required(answers.shift()));
  set("#property-query", "  Example  ");
  set("#property-county", "Escambia");
  set("#property-type", "  Medical  Office ");
  set("#property-min-size", "0");
  set("#property-max-size", "2200");
  set("#property-availability", "coming_soon");
  set("#property-entrance", "false");
  set("#property-sort", "size_asc");
  await cart.searchProperties();
  const filters = {
    query: "Example",
    counties: ["Escambia"],
    property_types: ["medical_office"],
    min_square_feet: 0,
    max_square_feet: 2200,
    availability: ["coming_soon"],
    entrance_verified: false,
    public_projection_ready: null,
    photos_available: null,
    sort: "size_asc",
    cursor: null,
    limit: 25,
  };
  assert.deepEqual(calls, [{ path: searchPath, body: filters }]);
  assert.deepEqual(resultTitles(), [oak.name]);
  assert.equal(text("#territory-visual [data-county=Escambia] .county-count"), "1 result");
  assert.equal(find("#territory-visual [data-county=Escambia].has-results.is-filtered").dataset.county, "Escambia");
  assert.equal(button("#more-properties").hidden, false);
  await cart.searchProperties(true);
  assert.deepEqual(calls[1], { path: searchPath, body: { ...filters, cursor: "page-2" } });
  assert.deepEqual(resultTitles(), [oak.name, pine.name]);
  assert.equal(text("#search-count"), "2 loaded");
  set("#property-query", " Pine ");
  await cart.searchProperties(true);
  assert.deepEqual(calls[2], { path: searchPath, body: { ...filters, query: "Pine" } });
  assert.deepEqual(resultTitles(), [pine.name]);
  assert.equal(button("#more-properties").hidden, true);
  await cart.searchProperties(true);
  assert.equal(calls.length, 3);
});

test("search rejects invalid filters and displays current success, empty and error states", async (t) => {
  const older = Promise.withResolvers<unknown>();
  const newest = Promise.withResolvers<unknown>();
  const aborted = Promise.withResolvers<unknown>();
  const answers = [older.promise, newest.promise, aborted.promise, page([])];
  const { cart, calls, text, set, resultTitles } = openCart(t, () => required(answers.shift()));
  set("#property-type", "#bad");
  await cart.searchProperties();
  assert.match(text("#search-state"), /Use words, numbers/);
  set("#property-type", "");
  set("#property-min-size", "12");
  set("#property-max-size", "2");
  await cart.searchProperties();
  assert.match(text("#search-state"), /Minimum size must be no greater/);
  assert.equal(calls.length, 0);
  set("#property-max-size", "");
  const stale = cart.searchProperties();
  set("#property-query", "Pine");
  const current = cart.searchProperties();
  newest.resolve(page([pine]));
  await current;
  older.resolve(page([oak], "stale"));
  await stale;
  assert.deepEqual(resultTitles(), [pine.name]);
  const failed = cart.searchProperties();
  aborted.reject(new DOMException("aborted", "AbortError"));
  await failed;
  assert.match(text("#search-state"), /Property search is unavailable/);
  await cart.searchProperties();
  assert.match(text("#property-results"), /No properties match/);
});

test("results and cart expose evidence, unavailable details, pressed state and removal", async (t) => {
  const unnamed = { property_id: propertyId(3) };
  const { cart, state, text, button, pick } = openCart(t, () => page([oak, unnamed]));
  state.tour = null;
  cart.renderSelection();
  assert.match(text("#selection-state"), /No Tour selected/);
  await cart.searchProperties();
  pick(oak);
  assert.match(text("#selection-state"), /Select a Tour before adding/);
  state.tour = { id: tourId, name: "Example tour" };
  assert.match(text(".property-address"), /100 Example Way · Escambia/);
  assert.match(text(".property-facts"), /medical office · .* SF · unknown/);
  assert.match(text(".property-provenance"), /Example register.*Latest fact date unknown.*Entrance verified/);
  assert.match(text(".property-caution"), /Confirm the suite number/);
  assert.equal(button(`[data-property-id="${unnamed.property_id}"]`).disabled, true);
  pick(oak);
  assert.equal(button(`[data-property-id="${oak.property_id}"]`).getAttribute("aria-pressed"), "true");
  assert.match(text("#selection-list"), /Oak Example Suite · 100 Example Way/);
  assert.match(text("#selection-state"), /1 selected · unsaved changes/);
  assert.equal(button("#save-selection").disabled, false);
  assert.equal(button("#undo-selection").hidden, false);
  button("#selection-list button").click();
  assert.match(text("#selection-list"), /No properties selected/);
  assert.equal(button(`[data-property-id="${oak.property_id}"]`).getAttribute("aria-pressed"), "false");
});

test("loading a cart retains a dirty draft and hydrates only saved identifiers across pages", async (t) => {
  const firstPage = Promise.withResolvers<unknown>();
  const secondPage = Promise.withResolvers<unknown>();
  const secondStarted = Promise.withResolvers<void>();
  const rendered = Promise.withResolvers<void>();
  let reads = 0;
  const fixture = openCart(t, (path) => {
    if (path === cartRead) return saved(["invalid", oak.property_id, pine.property_id, propertyId(4)]);
    if (++reads === 1) return firstPage.promise;
    if (reads === 2) {
      secondStarted.resolve();
      return secondPage.promise;
    }
    throw new Error("Hydration repeated the same cursor");
  });
  const { cart, state, calls, text, set } = fixture;
  const observer = new fixture.window.MutationObserver(() => {
    if (text("#selection-list").includes(pine.name)) rendered.resolve();
  });
  observer.observe(fixture.find("#selection-list"), { childList: true });
  t.after(() => observer.disconnect());
  set("#property-query", "Does not match");
  set("#property-county", "Escambia");
  assert.equal(await cart.loadSelectionCart(tourId), true);
  assert.match(text("#selection-state"), /3 selected · saved.*Details unavailable for 3/);
  assert.match(text("#selection-list"), /Saved property · details unavailable/);
  const filters = {
    query: null,
    counties: [],
    property_types: [],
    min_square_feet: null,
    max_square_feet: null,
    availability: [],
    entrance_verified: null,
    public_projection_ready: null,
    photos_available: null,
    sort: "updated_desc",
    cursor: null,
    limit: 100,
  };
  assert.deepEqual(calls[1], { path: searchPath, body: filters });
  firstPage.resolve(page([oak, { property_id: propertyId(3), name: "Unselected" }], "next"));
  await secondStarted.promise;
  assert.match(text("#selection-list"), /Oak Example Suite/);
  assert.equal(cart.knownProperty(propertyId(3)), null);
  assert.deepEqual(calls[2], { path: searchPath, body: { ...filters, cursor: "next" } });
  secondPage.resolve(page([pine], "next"));
  await rendered.promise;
  assert.match(text("#selection-list"), /Pine Example Suite · Address unknown/);
  assert.equal(reads, 2);
  state.selectedIds = [oak.property_id];
  state.selectionDirty = true;
  assert.equal(await cart.loadSelectionCart(tourId), true);
  assert.deepEqual(state.selectedIds, [oak.property_id]);
  assert.equal(reads, 2);
});

test("cart load distinguishes missing, invalid and stale reads", async (t) => {
  const stale = Promise.withResolvers<unknown>();
  const { cart, state, calls, text } = openCart(t, () => {
    if (calls.length === 1) throw new Error("not_found");
    if (calls.length === 2) return { cart: { ...saved([]).cart, tour_id: otherTour.id } };
    return stale.promise;
  });
  assert.equal(await cart.loadSelectionCart("invalid"), undefined);
  assert.equal(await cart.loadSelectionCart(tourId), false);
  assert.equal(text("#selection-state"), "No selection saved for this Tour.");
  assert.equal(await cart.loadSelectionCart(tourId), false);
  assert.match(text("#selection-state"), /could not be loaded/);
  const loading = cart.loadSelectionCart(tourId);
  state.tour = otherTour;
  stale.resolve(saved([oak.property_id]));
  assert.equal(await loading, undefined);
  assert.deepEqual(state.selectedIds, []);
  assert.equal(calls.length, 3);
});

test("save coalesces writes and confirms the exact committed draft without discarding newer edits", async (t) => {
  const writing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const { cart, calls, text, button, pick } = openCart(t, (path) => {
    if (path === searchPath) return page([oak, pine]);
    if (path === cartRead) return saved([oak.property_id]);
    writing.resolve();
    return release.promise;
  });
  await cart.searchProperties();
  pick(oak);
  const save = cart.saveSelection();
  assert.equal(cart.saveSelection(), save);
  assert.equal(button("#save-selection").disabled, true);
  await writing.promise;
  pick(pine);
  release.resolve();
  await save;
  assert.deepEqual(calls.slice(1), [
    {
      path: cartPath,
      body: {
        idempotency_key: "save-1",
        tour_id: tourId,
        base_selection_version_id: null,
        expected_selection_version: 0,
        property_ids: [oak.property_id],
        selection_digest: digest(JSON.stringify([oak.property_id])),
      },
    },
    { path: cartRead, body: undefined },
  ]);
  assert.match(text("#selection-state"), /Earlier selection saved. Your newer changes are unsaved/);
  assert.match(text("#selection-list"), /Pine Example Suite/);
  assert.equal(text("#selection-version"), "Saved version 1");
  assert.equal(button("#save-selection").disabled, false);
});

test("uncertain writes and bad readback retain the same request until a matching save is confirmed", async (t) => {
  let writes = 0;
  const { cart, text, button, calls, pick } = openCart(t, (path) => {
    if (path === searchPath) return page([oak, pine]);
    if (path === cartRead) return saved([writes === 2 ? pine.property_id : oak.property_id]);
    if (++writes === 1) throw new Error("request_timeout");
    return {};
  });
  await cart.searchProperties();
  pick(oak);
  await cart.saveSelection();
  assert.match(text("#selection-state"), /Selection could not be saved.*same save request/);
  await cart.saveSelection();
  assert.match(text("#selection-state"), /Save result could not be confirmed.*same save request/);
  await cart.saveSelection();
  assert.equal(text("#selection-state"), "1 selected · saved with this Tour.");
  assert.equal(button("#save-selection").disabled, true);
  assert.equal(button("#undo-selection").hidden, true);
  await cart.saveSelection();
  const bodies = calls.filter(({ path }) => path === cartPath).map(({ body }) => body);
  assert.equal(bodies.length, 3);
  assert.deepEqual(bodies, Array(3).fill(bodies[0]));
});

test("conflict requires a readable current version before using a new save request", async (t) => {
  let writes = 0;
  const { cart, text, calls, pick } = openCart(t, (path) => {
    if (path === searchPath) return page([oak, pine]);
    if (path === cartRead) {
      if (writes === 1) throw new Error("cart_unavailable");
      return writes === 2 ? saved([pine.property_id], 4) : saved([oak.property_id], 5);
    }
    if (++writes < 3) throw new Error("conflict");
    return {};
  });
  await cart.searchProperties();
  pick(oak);
  await cart.saveSelection();
  assert.match(text("#selection-state"), /could not be loaded.*same save request/);
  await cart.saveSelection();
  assert.match(text("#selection-state"), /Saved version changed to 4. Your draft remains/);
  assert.match(text("#selection-list"), /Oak Example Suite/);
  await cart.saveSelection();
  const bodies = calls.filter(({ path }) => path === cartPath).map(({ body }) => body);
  assert.equal(bodies.length, 3);
  assert.deepEqual(bodies[1], bodies[0]);
  assert.deepEqual(bodies[2], {
    idempotency_key: "save-2",
    tour_id: tourId,
    base_selection_version_id: versionId,
    expected_selection_version: 4,
    property_ids: [oak.property_id],
    selection_digest: digest(JSON.stringify([oak.property_id])),
  });
  assert.equal(text("#selection-version"), "Saved version 5");
});

test("a switched Tour or rejected session write does not read back the previous cart", async (t) => {
  const response = Promise.withResolvers<void>();
  const first = openCart(t, (path) => (path === searchPath ? page([oak]) : response.promise));
  await first.cart.searchProperties();
  first.pick(oak);
  const save = first.cart.saveSelection();
  first.state.tour = otherTour;
  response.resolve();
  await save;
  assert.deepEqual(
    first.calls.map(({ path }) => path),
    [searchPath, cartPath],
  );

  const second = openCart(t, (path) => {
    if (path === searchPath) return page([oak]);
    throw new Error("session_changed");
  });
  await second.cart.searchProperties();
  second.pick(oak);
  await second.cart.saveSelection();
  assert.deepEqual(
    second.calls.map(({ path }) => path),
    [searchPath, cartPath],
  );
  assert.match(second.text("#selection-state"), /Selection could not be saved/);
});
