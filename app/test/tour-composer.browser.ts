import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { setImmediate as flushTasks } from "node:timers/promises";
import { JSDOM } from "jsdom";
import type { Page } from "playwright";
import { animationsSettled, chromium, settles } from "./browser-harness.ts";
import { controlFloor } from "./control-floor.ts";
import { openDom } from "./jsdom-harness.ts";
import { required } from "./test-values.ts";
import { buildToursAppScript } from "./tours-app-loader.ts";

type Stop = {
  id: string;
  property_id: string;
  route_sequence: number | null;
  route_label: string | null;
  stop_state: string;
  locked_appointment?: boolean;
  [field: string]: unknown;
};
type Route = { id: string; route_version: number; accepted: boolean; stops: Stop[]; acceptance_digest?: string };
type Tour = {
  id: string;
  name: string;
  deal_id?: string | null;
  routes: [Route, ...Route[]];
  cheat_sheet?: { revision_number?: number; content?: { notes?: string } };
};
type Options = { headers?: Record<string, string>; body?: string | undefined; method?: string };
type Reply = { ok: boolean; status: number; json(): Promise<{ data?: unknown; csrf_token?: string; error?: string }> };
type Transport = {
  fetch: (path: string, options?: Options) => Promise<Reply> | Reply;
  fastTimeout?: boolean;
  retryDelays?: number[];
};
type Store = Omit<Transport, "fetch"> & {
  fetch: (path: string, options?: Options) => Promise<Reply>;
  tours: Map<string, Tour>;
  calls: {
    path: string;
    body: Record<string, unknown> & { start_point?: { latitude: number }; appointment_start?: string };
    options: Options;
  }[];
  transitions: {
    old_route_stop_id?: string;
    new_route_stop_id: string;
    new_route_version_id: string;
    disposition: string;
  }[];
  fail(path: string, kind: string, remaining?: number): void;
};
type ComposerDom = {
  window: Pick<
    JSDOM["window"],
    | "Event"
    | "InputEvent"
    | "KeyboardEvent"
    | "CompositionEvent"
    | "dispatchEvent"
    | "sessionStorage"
    | "close"
    | "setTimeout"
    | "document"
  > &
    Pick<Transport, "fetch">;
};

const script = await buildToursAppScript();
const html = await readFile(new URL("../tours/route-editor.html", import.meta.url), "utf8");
const uuid = () => webcrypto.randomUUID();
const fixtureDeal = "11111111-1111-4111-8111-111111111111";
const propA = "44444444-4444-4444-8444-444444444444",
  propB = "55555555-5555-4555-8555-555555555555";
const properties = [propA, propB].map((property_id, i) => ({
  property_id,
  name: `Synthetic site ${i + 1}`,
  address: `${100 + i} Example Way`,
  county: "Escambia",
  state: "FL",
}));
const settle = async () => {
  for (let i = 0; i < 16; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

for (const failure of ["503", "timeout", "malformed"])
  test(`automatic itinerary restoration surfaces ${failure} and permits explicit retry`, async () => {
    const store = domain(),
      tourId = uuid();
    store.tours.set(tourId, {
      id: tourId,
      name: "Synthetic restored Tour",
      routes: [{ id: uuid(), route_version: 1, accepted: false, stops: [] }],
    });
    const normalFetch = store.fetch;
    let reads = 0,
      fail = true;
    store.fastTimeout = failure === "timeout";
    store.retryDelays = [];
    store.fetch = async (path, options) => {
      if (path.startsWith("/api/tours/detail")) {
        ++reads;
        if (fail) {
          if (failure === "timeout") return new Promise(() => {});
          return failure === "503" ? response(null, 503) : response({ id: "invalid" });
        }
      }
      return normalFetch(path, options);
    };
    const scope = `sha256:${createHash("sha256").update("synthetic-csrf").digest("hex")}`;
    const { dom, doc } = await open(
      store,
      { "doctorcre-itinerary-tour-v1": JSON.stringify({ scope, tour_id: tourId }) },
      `?tour=${tourId}`,
    );
    const attempts = failure === "503" ? 3 : 1;
    assert.equal(reads, attempts);
    assert.deepEqual(store.retryDelays, failure === "503" ? [150, 300] : []);
    assert.match(required(doc.querySelector("#status")).textContent, /Tour detail unavailable/i);
    assert.ok(doc.querySelector("[data-tour-retry]"));
    assert.equal(required(doc.querySelector<HTMLButtonElement>("#create-tour")).disabled, false);
    fail = false;
    required(doc.querySelector<HTMLButtonElement>(".tour-button")).click();
    await settle();
    assert.equal(reads, attempts + 1);
    assert.match(required(doc.querySelector("#status")).textContent, /Tour ready/);
    dom.window.close();
  });
test("composer sends the contracted fields for each authenticated assembly route", async () => {
  const contract = JSON.parse(await readFile(new URL("../contracts/tour-composer.v1.json", import.meta.url), "utf8"));
  assert.equal(contract.schema, "doctorcre-tour-composer.v1");
  assert.deepEqual(Object.keys(contract.writes), [
    "/api/tours/create",
    "/api/tours/route-draft",
    "/api/tours/route-stop",
    "/api/tours/route-stop-transition",
    "/api/tours/route-accept",
  ]);
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  await addCart(doc);
  await saveAndAccept(doc);
  fill(doc, `#route-stops [data-property-id="${propB}"] [data-field="route_label"]`, "B2");
  required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  for (const call of store.calls.filter((call) => contract.writes[call.path]))
    assert.deepEqual(Object.keys(call.body).sort(), [...contract.writes[call.path].fields].sort(), call.path);
  dom.window.close();
});
function response(data: unknown, status = 200) {
  return {
    ok: status < 400,
    status,
    json: async () =>
      status < 400
        ? { data, csrf_token: "synthetic-csrf" }
        : { error: status === 409 ? "conflict" : status === 404 ? "not_found" : "tour_unavailable" },
  };
}
function fixtureReviewDigest(route: Route) {
  return `sha256:${createHash("sha256")
    .update(JSON.stringify({ route_id: route.id, stops: route.stops }))
    .digest("hex")}`;
}
function domain(): Store {
  const tours = new Map<string, Tour>(),
    replay = new Map<string, { body: string; result: unknown }>(),
    calls: Store["calls"] = [],
    transitions: Store["transitions"] = [];
  let fault: { path: string; kind: string; remaining: number } | null = null;
  const fetch = async (path: string, options: Options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ path, body, options });
    if (body) assert.equal(required(options.headers)["x-carr-csrf"], "synthetic-csrf");
    if (path === "/api/tours/library")
      return response({
        tours: [...tours.values()].map((t) => ({
          id: t.id,
          name: t.name,
          status: "draft",
          deal_id: t.deal_id || fixtureDeal,
        })),
      });
    if (path.startsWith("/api/tours/detail")) {
      if (fault?.path === "/api/tours/detail") {
        const status = fault.kind === "missing" ? 404 : 503;
        if (--fault.remaining === 0) fault = null;
        return response(null, status);
      }
      const tour = tours.get(required(new URL(path, "https://example.test").searchParams.get("tour_id")));
      if (!tour) return response(null, 404);
      const latest = tour.routes[0],
        accepted = tour.routes.find((r) => r.accepted);
      const reviewed = structuredClone(tour);
      for (const route of reviewed.routes) route.acceptance_digest = fixtureReviewDigest(route);
      return response({
        ...reviewed,
        deal_id: reviewed.deal_id || fixtureDeal,
        cheat_sheet: Object.hasOwn(reviewed, "cheat_sheet") ? reviewed.cheat_sheet : {},
        route_version: accepted?.route_version || 1,
        route_version_id: latest.id,
        route_version_state: latest.accepted ? "accepted" : "draft",
        accepted_route_version: accepted?.route_version || 0,
        stops: structuredClone(latest.stops),
      });
    }
    if (path.startsWith("/api/tours/selection-cart?")) return response(null, 404);
    if (path === "/api/tours/properties/search") return response({ search: { items: properties, has_more: false } });
    if (path.startsWith("/api/tours/property-evidence"))
      return response({ schema: "tour-property-evidence.v1", facts: {} });
    if (fault?.path === path && fault.kind === "stale") {
      fault = null;
      return response(null, 409);
    }
    if (fault?.path === path && fault.kind === "refused") {
      fault = null;
      return response(null, 422);
    }
    if (replay.has(body?.idempotency_key)) {
      const previous = required(replay.get(body.idempotency_key));
      return JSON.stringify(body) === previous.body ? response(previous.result) : response(null, 409);
    }
    let result: Record<string, unknown>;
    if (path === "/api/tours/create") {
      assert.deepEqual(
        Object.keys(body).sort(),
        [
          "idempotency_key",
          "tour_name",
          "subject_type",
          "subject_id",
          "canonical_dataset_version",
          "start_point",
          "end_point",
        ].sort(),
      );
      const id = uuid();
      tours.set(id, {
        id,
        name: body.tour_name,
        deal_id: body.subject_type === "deal" ? body.subject_id : null,
        routes: [{ id: uuid(), route_version: 1, accepted: false, stops: [] }],
      });
      result = { tour_id: id };
    } else if (path === "/api/tours/route-draft") {
      const t = required(tours.get(body.tour_id)),
        prior = t.routes.find((r) => r.accepted);
      if (
        prior?.id !== body.base_route_version_id ||
        required(prior).route_version !== body.expected_route_version ||
        body.route_version !== t.routes[0].route_version + 1
      )
        return response(null, 409);
      const route = { id: uuid(), route_version: body.route_version, accepted: false, stops: [] };
      t.routes.unshift(route);
      result = { route_version_id: route.id };
    } else if (path === "/api/tours/route-stop") {
      const r = required([...tours.values()].flatMap((t) => t.routes).find((r) => r.id === body.route_version_id));
      if (r.accepted) return response(null, 409);
      if (body.stop_state === "active") {
        assert.ok(Number.isInteger(body.route_sequence) && body.route_sequence > 0);
        assert.match(body.route_label, /^[A-Za-z0-9._ -]{1,80}$/);
        assert.ok(!r.stops.some((s) => s.route_sequence === body.route_sequence || s.route_label === body.route_label));
      } else {
        assert.equal(body.route_sequence, null);
        assert.equal(body.route_label, null);
      }
      const stop = { ...body, id: uuid(), name: properties.find((p) => p.property_id === body.property_id)?.name };
      r.stops.push(stop);
      result = { route_stop_id: stop.id };
    } else if (path === "/api/tours/route-stop-transition") {
      transitions.push(body);
      result = { route_stop_transition_id: uuid() };
    } else if (path === "/api/tours/route-accept") {
      const t = required([...tours.values()].find((t) => t.routes.some((r) => r.id === body.route_version_id)));
      const r = required(t.routes.find((r) => r.id === body.route_version_id)),
        prior = t.routes.find((r) => r.accepted);
      if ((prior?.route_version || 0) !== body.expected_prior_route_version) return response(null, 409);
      assert.equal(body.acceptance_digest, fixtureReviewDigest(r));
      assert.ok(r.stops.some((s) => s.stop_state === "active"));
      assert.ok(
        r.stops.every((s) => transitions.some((x) => x.new_route_stop_id === s.id && x.new_route_version_id === r.id)),
      );
      if (prior) {
        assert.ok(
          prior.stops.every((s) =>
            transitions.some((x) => x.old_route_stop_id === s.id && x.new_route_version_id === r.id),
          ),
        );
        assert.ok(
          prior.stops
            .filter((s) => s.locked_appointment)
            .every((old) =>
              r.stops.some(
                (s) =>
                  s.property_id === old.property_id &&
                  s.stop_state === "active" &&
                  [
                    "locked_appointment",
                    "appointment_start",
                    "appointment_end",
                    "dwell_minutes",
                    "buffer_minutes",
                  ].every((field) => s[field] === old[field]),
              ),
            ),
        );
      }
      r.accepted = true;
      result = { route_version_acceptance_id: uuid() };
    } else if (path === "/api/tours/cheat-sheet/autosave") {
      const t = required(tours.get(body.tour_id)),
        revision = t.cheat_sheet?.revision_number || 0;
      if (body.expected_revision_number !== revision) return response(null, 409);
      assert.ok(body.content && typeof body.content === "object" && !Array.isArray(body.content));
      t.cheat_sheet = { content: structuredClone(body.content), revision_number: revision + 1 };
      result = { ok: true, cheat_sheet_revision_id: uuid(), revision_number: revision + 1 };
    } else throw new Error(`Unexpected path: ${path}`);
    replay.set(body.idempotency_key, { body: JSON.stringify(body), result });
    if (fault?.path === path && fault.kind === "lost") {
      fault = null;
      throw new Error("response lost");
    }
    return response(result);
  };
  return {
    tours,
    calls,
    transitions,
    fetch,
    fail(path, kind, remaining = 1) {
      fault = { path, kind, remaining };
    },
  };
}
async function open(
  store: Transport,
  storage: Record<string, string> = {},
  query = "",
): Promise<{ dom: ComposerDom; doc: Document }> {
  const dom = openDom(html, {
    url: `https://app.doctorcre.com/tours${query}`,
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  dom.window.TextEncoder = TextEncoder;
  const window = Object.assign(dom.window, { fetch: store.fetch });
  if (store.fastTimeout || store.retryDelays) {
    const timeout = dom.window.setTimeout.bind(dom.window);
    dom.window.Math.random = () => 0.5;
    const schedule = (fn: () => void, delay: number) => {
      if (store.retryDelays && [150, 300].includes(delay)) {
        store.retryDelays.push(delay);
        queueMicrotask(fn);
        return 0;
      }
      return timeout(fn, store.fastTimeout && delay === 15000 ? 0 : delay);
    };
    Object.assign(dom.window, { setTimeout: schedule });
  }
  for (const [key, value] of Object.entries(storage)) dom.window.sessionStorage.setItem(key, value);
  const deal = new URLSearchParams(query).get("deal") || fixtureDeal;
  dom.reconfigure({
    url: `https://app.doctorcre.com/tours/route-editor.html?deal=${deal}&${query.replace(/^\?/, "")}`,
  });
  Object.defineProperty(dom.window, "parent", {
    value: {
      location: { origin: "https://app.doctorcre.com", pathname: "/deals", search: `?deal=${deal}` },
      postMessage() {},
    },
  });
  Object.assign(dom.window, {
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
  });
  dom.window.eval(script);
  await settle();
  return { dom: { window }, doc: dom.window.document };
}
test("itinerary detail link opens only a listed Tour and takes precedence over a saved pointer", async () => {
  const store = domain(),
    requested = uuid(),
    saved = uuid();
  for (const id of [requested, saved])
    store.tours.set(id, {
      id,
      name: id === requested ? "Synthetic requested Tour" : "Synthetic saved Tour",
      routes: [{ id: uuid(), route_version: 1, accepted: false, stops: [] }],
    });
  const scope = `sha256:${createHash("sha256").update("synthetic-csrf").digest("hex")}`;
  const app = await open(
    store,
    { "doctorcre-itinerary-tour-v1": JSON.stringify({ scope, tour_id: saved }) },
    `?tour=${requested}`,
  );
  try {
    assert.equal(required(app.doc.querySelector("#tour-name")).textContent, "Synthetic requested Tour");
    assert.equal(store.calls.filter((call) => call.path.startsWith("/api/tours/detail")).length, 1);
  } finally {
    app.dom.window.close();
  }
  const next = await open(store, {}, `?tour=${uuid()}`);
  try {
    assert.equal(required(next.doc.querySelector<HTMLElement>("#tour-panel")).hidden, true);
  } finally {
    next.dom.window.close();
  }
});
test("session invalidation clears the visible Tour and blocks an in-flight detail read", async () => {
  const store = domain(),
    { dom, doc } = await open({ fetch: (...args) => store.fetch(...args) });
  await create(doc);
  assert.equal(required(doc.querySelector("#tour-name")).textContent, "Synthetic Tour");
  fill(doc, "#cheat-content", "Private synthetic tour notes");
  const release = deferDetail(store);
  required(doc.querySelector<HTMLButtonElement>("#reload-composer")).click();
  await settle();
  dom.window.dispatchEvent(new dom.window.Event("doctorcre-session-invalidated"));
  assert.equal(required(doc.querySelector<HTMLElement>("#tour-panel")).hidden, false);
  assert.equal(required(doc.querySelector("#tour-name")).textContent, "");
  assert.equal(doc.querySelectorAll<HTMLButtonElement>(".tour-button").length, 0);
  assert.equal(required(doc.querySelector<HTMLButtonElement>("#reload-composer")).disabled, true);
  assert.equal(required(doc.querySelector<HTMLInputElement>("#property-query")).value, "");
  assert.equal(required(doc.querySelector<HTMLInputElement>("#property-query")).disabled, true);
  assert.match(required(doc.querySelector("#tour-recovery")).textContent, /Sign in/i);
  release();
  await settle();
  assert.equal(required(doc.querySelector<HTMLElement>("#tour-panel")).hidden, false);
  assert.equal(required(doc.querySelector("#tour-name")).textContent, "");
  assert.equal(doc.querySelectorAll<HTMLButtonElement>(".tour-button").length, 0);
  dom.window.close();
});
test("a denied library refresh clears previously loaded Tour names and offers sign-in", async () => {
  const store = domain();
  let denied = false;
  const { dom, doc } = await open({
    fetch: (path, options) =>
      denied && path === "/api/tours/library" ? response(null, 401) : store.fetch(path, options),
  });
  await create(doc);
  assert.equal(doc.querySelectorAll<HTMLButtonElement>(".tour-button").length, 1);
  denied = true;
  required(doc.querySelector<HTMLElement>("#refresh")).click();
  await settle();
  assert.equal(doc.querySelectorAll<HTMLButtonElement>(".tour-button").length, 0);
  assert.equal(required(doc.querySelector<HTMLElement>("#tour-panel")).hidden, false);
  assert.match(required(doc.querySelector("#tour-recovery")).textContent, /Sign in/i);
  dom.window.close();
});
test("session invalidation retains an uncertain Tour write under its original session binding", async () => {
  const store = domain();
  let denyDetail = false;
  const { dom, doc } = await open({
    fetch: (path, options) =>
      denyDetail && path.startsWith("/api/tours/detail") ? response(null, 401) : store.fetch(path, options),
  });
  await create(doc);
  fill(doc, "#cheat-content", "Private synthetic tour notes");
  store.fail("/api/tours/cheat-sheet/autosave", "lost");
  required(doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
  await settle();
  const retained = dom.window.sessionStorage.getItem("doctorcre-tour-other-writes-v1");
  assert.ok(retained);
  denyDetail = true;
  required(doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
  await settle();
  assert.equal(dom.window.sessionStorage.getItem("doctorcre-tour-other-writes-v1"), retained);
  assert.match(retained, /idempotency_key/);
  assert.match(required(doc.querySelector("#tour-recovery")).textContent, /Sign in/i);
  dom.window.close();
});
function fill(doc: Document, selector: string, value: string) {
  const node = doc.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(selector);
  assert.ok(node, selector);
  node.value = value;
  node.dispatchEvent(
    new (required(doc.defaultView).Event)(node.tagName === "SELECT" ? "change" : "input", { bubbles: true }),
  );
}
test("deal workspace creation keeps the canonical deal subject through save and reload", async () => {
  const store = domain(),
    deal = uuid(),
    { dom, doc } = await open(store, {}, `?deal=${deal}`);
  assert.equal(required(doc.querySelector<HTMLInputElement>("#create-subject-type")).value, "deal");
  assert.equal(required(doc.querySelector<HTMLInputElement>("#create-subject-type")).disabled, true);
  assert.equal(required(doc.querySelector<HTMLInputElement>("#create-subject-id")).value, deal);
  assert.equal(required(doc.querySelector<HTMLInputElement>("#create-subject-id")).readOnly, true);
  await create(doc);
  const request = required(store.calls.find((call) => call.path === "/api/tours/create"));
  assert.equal(request.body.subject_type, "deal");
  assert.equal(request.body.subject_id, deal);
  assert.equal(required(doc.querySelector("#tour-name")).textContent, "Synthetic Tour");
  assert.equal(required([...store.tours.values()][0]).deal_id, deal);
  dom.window.close();
});
test("a tour deep link outside its deal never opens or falls back to another saved tour", async () => {
  const store = domain(),
    deal = uuid(),
    tour = uuid();
  store.tours.set(tour, {
    id: tour,
    deal_id: uuid(),
    name: "Other deal tour",
    routes: [{ id: uuid(), route_version: 1, accepted: false, stops: [] }],
  });
  const { dom, doc } = await open(store, {}, `?deal=${deal}&tour=${tour}`);
  assert.doesNotMatch(required(doc.querySelector("#tour-name")).textContent, /Other deal tour/);
  assert.equal(required(doc.querySelector<HTMLElement>("#tour-panel")).hidden, true);
  assert.match(required(doc.querySelector("#status")).textContent, /unavailable/i);
  dom.window.close();
});
function deferDetail(store: Store) {
  const fetch = store.fetch;
  let release: (() => void) | undefined;
  store.fetch = async (path, options) => {
    if (!path.startsWith("/api/tours/detail")) return fetch(path, options);
    store.fetch = fetch;
    const result = await fetch(path, options);
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return result;
  };
  return () => required(release)();
}
async function create(doc: Document, type = "work") {
  fill(doc, "#create-tour-name", "Synthetic Tour");
  fill(doc, "#create-subject-type", type);
  fill(doc, "#create-subject-id", `${type}:fixture`);
  fill(doc, "#create-dataset", "synthetic-v1");
  for (const role of ["start", "end"]) {
    fill(doc, `#${role}-latitude`, "30.5");
    fill(doc, `#${role}-longitude`, "-87.2");
    fill(doc, `#${role}-source`, `fixture:${role}`);
  }
  required(doc.querySelector<HTMLFormElement>("#create-tour-form")).requestSubmit();
  await settle();
}

for (const type of ["deal"])
  test(`create a Tour bound to a ${type} and reload its initial draft`, async () => {
    const store = domain(),
      { dom, doc } = await open(store);
    await create(doc, type);
    assert.equal(store.tours.size, 1);
    assert.equal(required(doc.querySelector("#tour-name")).textContent, "Synthetic Tour");
    assert.equal(required(store.calls.find((c) => c.path === "/api/tours/create")).body.subject_type, type);
    assert.equal(store.calls.filter((c) => c.path === "/api/tours/route-accept").length, 0);
    dom.window.close();
    const next = await open(store);
    required(next.doc.querySelector<HTMLButtonElement>(".tour-button")).click();
    await settle();
    assert.equal(required(next.doc.querySelector("#tour-name")).textContent, "Synthetic Tour");
    next.dom.window.close();
  });

async function addCart(doc: Document) {
  required(doc.querySelector<HTMLFormElement>("#property-search-form")).requestSubmit();
  await settle();
  for (const button of doc.querySelectorAll<HTMLButtonElement>("#property-results button[data-property-id]"))
    button.click();
  required(doc.querySelector<HTMLButtonElement>("#add-cart-stops")).click();
  await settle();
}
test("cart stops keep property identity separate, save timing and exclusions, and require explicit acceptance", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  await addCart(doc);
  const row = required(doc.querySelector(`#route-stops [data-property-id="${propA}"]`));
  fill(doc, `#route-stops [data-property-id="${propA}"] [data-field="route_label"]`, "A1");
  fill(doc, `#route-stops [data-property-id="${propA}"] [data-field="dwell_minutes"]`, "45");
  fill(doc, `#route-stops [data-property-id="${propA}"] [data-field="buffer_minutes"]`, "15");
  fill(doc, `#route-stops [data-property-id="${propA}"] [data-field="appointment_start"]`, "2026-10-05T09:00");
  fill(doc, `#route-stops [data-property-id="${propA}"] [data-field="appointment_end"]`, "2026-10-05T09:45");
  required(row.querySelector<HTMLInputElement>('[data-field="locked_appointment"]')).click();
  fill(doc, `#route-stops [data-property-id="${propB}"] [data-field="stop_state"]`, "excluded");
  assert.match(required(doc.querySelector("#route-changes")).textContent, /Synthetic site 2.*excluded/i);
  required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  const saved = store.calls.filter((c) => c.path === "/api/tours/route-stop").map((c) => c.body);
  assert.equal(saved.length, 2);
  assert.equal(required(saved[0]).property_id, propA);
  assert.equal(required(saved[0]).route_label, "A1");
  assert.equal(required(saved[0]).dwell_minutes, 45);
  assert.equal(required(saved[0]).buffer_minutes, 15);
  assert.equal(required(saved[0]).locked_appointment, true);
  assert.ok(required(required(saved[0]).appointment_start).endsWith("Z"));
  assert.equal(required(saved[1]).stop_state, "excluded");
  assert.equal(required(saved[1]).route_label, null);
  assert.equal(required(saved[1]).route_sequence, null);
  assert.equal(store.calls.filter((c) => c.path === "/api/tours/route-accept").length, 0);
  assert.equal(required(doc.querySelector<HTMLButtonElement>("#accept-route")).disabled, true);
  required(doc.querySelector<HTMLElement>("#route-reviewed")).click();
  assert.equal(required(doc.querySelector<HTMLButtonElement>("#accept-route")).disabled, false);
  required(doc.querySelector<HTMLButtonElement>("#accept-route")).click();
  await settle();
  assert.equal(required([...store.tours.values()][0]).routes[0].accepted, true);
  dom.window.close();
  const next = await open(store);
  required(next.doc.querySelector<HTMLButtonElement>(".tour-button")).click();
  await settle();
  assert.match(required(next.doc.querySelector("#route-stops")).textContent, /Excluded/);
  assert.equal(required(next.doc.querySelector<HTMLInputElement>('[data-field="dwell_minutes"]')).value, "45");
  next.dom.window.close();
});

async function saveAndAccept(doc: Document) {
  required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  required(doc.querySelector<HTMLElement>("#route-reviewed")).click();
  required(doc.querySelector<HTMLButtonElement>("#accept-route")).click();
  await settle();
}
test("review 1: a changed same-Tour read invalidates review and displays the target route", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  await addCart(doc);
  required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  required(doc.querySelector<HTMLElement>("#route-reviewed")).click();
  const tour = required([...store.tours.values()][0]);
  tour.routes.unshift({ ...structuredClone(tour.routes[0]), id: uuid(), route_version: 2 });
  required(tour.routes[0].stops[0]).route_label = "Changed elsewhere";
  required(doc.querySelector<HTMLButtonElement>(".tour-button")).click();
  await settles(() =>
    assert.equal(doc.querySelector<HTMLInputElement>('[data-field="route_label"]')?.value, "Changed elsewhere"),
  );
  assert.equal(required(doc.querySelector<HTMLInputElement>("#route-reviewed")).checked, false);
  required(doc.querySelector<HTMLButtonElement>("#accept-route")).click();
  await settle();
  assert.equal(store.calls.filter((c) => c.path === "/api/tours/route-accept").length, 0);
  dom.window.close();
});
test("review 4: Reload serializes edits and writes until its captured read settles", async () => {
  const store = domain(),
    fetch = store.fetch;
  const proxy: Transport = { fetch: (...args) => store.fetch(...args) };
  const { dom, doc } = await open(proxy);
  await create(doc);
  await addCart(doc);
  await saveAndAccept(doc);
  const release = deferDetail(store);
  required(doc.querySelector<HTMLButtonElement>("#reload-composer")).click();
  await settle();
  assert.equal(required(doc.querySelector<HTMLInputElement>('[data-field="route_label"]')).disabled, true);
  assert.equal(required(doc.querySelector<HTMLButtonElement>("#save-composer")).disabled, true);
  const writes = store.calls.filter((c) => c.body).length;
  required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  assert.equal(store.calls.filter((c) => c.body).length, writes);
  release();
  await settle();
  assert.equal(required(doc.querySelector<HTMLInputElement>('[data-field="route_label"]')).disabled, false);
  store.fetch = fetch;
  dom.window.close();
});
test("review 5: Tour navigation locks the outgoing composer against intervening edits", async () => {
  const store = domain(),
    { dom, doc } = await open({ fetch: (...args) => store.fetch(...args) });
  await create(doc);
  await addCart(doc);
  await saveAndAccept(doc);
  await create(doc);
  const tours = [...store.tours.values()];
  required(doc.querySelector<HTMLButtonElement>(".tour-button")).click();
  await settle();
  const release = deferDetail(store);
  required(doc.querySelectorAll<HTMLButtonElement>(".tour-button")[1]).click();
  await settle();
  assert.equal(required(doc.querySelector<HTMLInputElement>('[data-field="route_label"]')).disabled, true);
  fill(doc, '[data-field="route_label"]', "Intervening edit");
  release();
  await settle();
  assert.equal(required(doc.querySelector("#tour-name")).textContent, required(tours[1]).name);
  required(doc.querySelector<HTMLButtonElement>(".tour-button")).click();
  await settle();
  assert.equal(required(doc.querySelector<HTMLInputElement>('[data-field="route_label"]')).value, "1");
  dom.window.close();
});
for (const kind of ["create", "composer"])
  test(`review 2: ${kind} intent cannot retry under a changed authenticated session`, async () => {
    const store = domain();
    let changed = false;
    const { dom, doc } = await open({
      fetch: async (...args) => {
        const result = await store.fetch(...args);
        if (!changed) return result;
        return { ...result, json: async () => ({ ...(await result.json()), csrf_token: "second-session" }) };
      },
    });
    if (kind === "create") {
      store.fail("/api/tours/create", "lost");
      await create(doc);
    } else {
      await create(doc);
      await addCart(doc);
      store.fail("/api/tours/route-stop", "lost");
      required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
      await settle();
    }
    const posts = store.calls.filter((c) => c.body).length;
    const retained = dom.window.sessionStorage.getItem("doctorcre-tour-pending-v1");
    changed = true;
    required(
      doc.querySelector<HTMLButtonElement>(kind === "create" ? "#reconcile-create" : "#reconcile-composer"),
    ).click();
    await settle();
    if (kind === "create")
      assert.equal(required(doc.querySelector<HTMLButtonElement>("#create-tour")).textContent.includes("Retry"), false);
    else assert.equal(required(doc.querySelector<HTMLButtonElement>("#retry-composer")).hidden, true);
    assert.equal(store.calls.filter((c) => c.body).length, posts);
    assert.equal(dom.window.sessionStorage.getItem("doctorcre-tour-pending-v1"), retained);
    dom.window.close();
  });
test("review 3: boot surfaces a pending composer before another Tour can erase its journal", async () => {
  const store = domain(),
    first = await open(store);
  await create(first.doc);
  await create(first.doc);
  required(first.doc.querySelector<HTMLButtonElement>(".tour-button")).click();
  await settle();
  await addCart(first.doc);
  store.fail("/api/tours/route-stop", "lost");
  required(first.doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  const retained = first.dom.window.sessionStorage.getItem("doctorcre-tour-pending-v1");
  first.dom.window.close();
  const next = await open(store, { "doctorcre-tour-pending-v1": required(retained) });
  assert.equal(required(next.doc.querySelector<HTMLButtonElement>("#reconcile-composer")).hidden, false);
  required(next.doc.querySelectorAll<HTMLButtonElement>(".tour-button")[1]).click();
  await settle();
  await create(next.doc);
  assert.equal(next.dom.window.sessionStorage.getItem("doctorcre-tour-pending-v1"), retained);
  assert.equal(store.tours.size, 2);
  next.dom.window.close();
});
test("review 3: a failed boot library cannot expose writes that replace a retained composer", async () => {
  const store = domain(),
    first = await open(store);
  await create(first.doc);
  await addCart(first.doc);
  store.fail("/api/tours/route-stop", "lost");
  required(first.doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  const retained = first.dom.window.sessionStorage.getItem("doctorcre-tour-pending-v1");
  first.dom.window.close();
  const next = await open(
    { fetch: (path, options) => (path === "/api/tours/library" ? response({}) : store.fetch(path, options)) },
    { "doctorcre-tour-pending-v1": required(retained) },
  );
  assert.equal(required(next.doc.querySelector<HTMLButtonElement>("#create-tour")).disabled, true);
  await create(next.doc);
  assert.equal(store.tours.size, 1);
  assert.equal(next.dom.window.sessionStorage.getItem("doctorcre-tour-pending-v1"), retained);
  next.dom.window.close();
});
test("review 6: Reload after a refused transition preserves and resumes partial assembly", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  await addCart(doc);
  store.fail("/api/tours/route-stop-transition", "refused");
  required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  const retained = dom.window.sessionStorage.getItem("doctorcre-tour-pending-v1");
  const tour = required([...store.tours.values()][0]);
  assert.equal(tour.routes[0].stops.length, 1);
  required(doc.querySelector<HTMLButtonElement>("#reload-composer")).click();
  await settle();
  assert.equal(required(doc.querySelector<HTMLButtonElement>("#retry-composer")).hidden, false);
  assert.equal(required(doc.querySelector<HTMLButtonElement>("#accept-route")).disabled, true);
  assert.equal(dom.window.sessionStorage.getItem("doctorcre-tour-pending-v1"), retained);
  required(doc.querySelector<HTMLButtonElement>("#retry-composer")).click();
  await settle();
  assert.equal(tour.routes[0].stops.length, 2);
  const transitions = store.calls.filter((c) => c.path === "/api/tours/route-stop-transition");
  assert.deepEqual(required(transitions[0]).body, required(transitions[1]).body);
  required(doc.querySelector<HTMLElement>("#route-reviewed")).click();
  required(doc.querySelector<HTMLButtonElement>("#accept-route")).click();
  await settle();
  assert.equal(tour.routes[0].accepted, true);
  dom.window.close();
});
for (const artifact of ["library", "truncated detail", "wrong Tour", "partial route"])
  test(`review 7: ${artifact} is a failed reconciliation artifact`, async () => {
    const store = domain();
    let malformed = false;
    const { dom, doc } = await open({
      fetch: async (path, options) => {
        if (
          malformed &&
          (artifact === "library" ? path === "/api/tours/library" : path.startsWith("/api/tours/detail"))
        ) {
          if (artifact === "truncated detail")
            return {
              ok: true,
              status: 200,
              json: async () => {
                throw new SyntaxError("truncated");
              },
            };
          if (artifact === "library") return response({});
          // This branch corrupts the detail response produced by the fixture store.
          const data = (await (await store.fetch(path, options)).json()).data as {
            id: string;
            routes: [{ stops?: Stop[] }];
          };
          if (artifact === "wrong Tour") data.id = uuid();
          else delete data.routes[0].stops;
          return response(data);
        }
        return store.fetch(path, options);
      },
    });
    if (artifact === "library") {
      store.fail("/api/tours/create", "lost");
      await create(doc);
    } else {
      await create(doc);
      await addCart(doc);
      store.fail("/api/tours/route-stop", "lost");
      required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
      await settle();
    }
    const retained = dom.window.sessionStorage.getItem("doctorcre-tour-pending-v1"),
      posts = store.calls.filter((c) => c.body).length;
    malformed = true;
    required(
      doc.querySelector<HTMLButtonElement>(artifact === "library" ? "#reconcile-create" : "#reconcile-composer"),
    ).click();
    await settle();
    assert.equal(
      artifact === "library"
        ? required(doc.querySelector<HTMLButtonElement>("#create-tour")).disabled
        : required(doc.querySelector<HTMLButtonElement>("#retry-composer")).hidden,
      true,
    );
    assert.equal(store.calls.filter((c) => c.body).length, posts);
    assert.equal(dom.window.sessionStorage.getItem("doctorcre-tour-pending-v1"), retained);
    dom.window.close();
  });
test("review 7: projected display fields may differ from raw route history", async () => {
  const store = domain(),
    { dom, doc } = await open({
      fetch: async (path, options) => {
        const result = await store.fetch(path, options);
        if (!path.startsWith("/api/tours/detail")) return result;
        // The fixture detail endpoint returns the latest route stops.
        const data = (await result.json()).data as { stops: Stop[] };
        data.stops = data.stops.map((stop) => ({ ...stop, label: `${stop.route_label} · Synthetic display` }));
        return response(data);
      },
    });
  await create(doc);
  await addCart(doc);
  required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  assert.match(required(doc.querySelector("#composer-state")).textContent, /Draft saved/);
  dom.window.close();
});
for (const inactive of ["held", "excluded"])
  test(`review 8: an initial ${inactive} fixed appointment is rejected before assembly`, async () => {
    const store = domain(),
      { dom, doc } = await open(store);
    await create(doc);
    await addCart(doc);
    const row = `#route-stops [data-property-id="${propB}"]`;
    fill(doc, `${row} [data-field="appointment_start"]`, "2026-10-05T09:00");
    fill(doc, `${row} [data-field="appointment_end"]`, "2026-10-05T09:45");
    required(doc.querySelector<HTMLInputElement>(`${row} [data-field="locked_appointment"]`)).click();
    fill(doc, `${row} [data-field="stop_state"]`, inactive);
    required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
    await settle();
    assert.match(required(doc.querySelector("#composer-state")).textContent, /fixed appointment.*active/i);
    assert.equal(store.calls.filter((c) => c.path === "/api/tours/route-stop").length, 0);
    fill(doc, `${row} [data-field="stop_state"]`, "active");
    await saveAndAccept(doc);
    fill(doc, `#route-stops [data-property-id="${propA}"] [data-field="route_label"]`, "A2");
    await saveAndAccept(doc);
    assert.equal(required([...store.tours.values()][0]).routes[0].route_version, 2);
    assert.equal(required([...store.tours.values()][0]).routes[0].accepted, true);
    dom.window.close();
  });
for (const lost of ["acceptance", "readback"])
  test(`review 9: ${lost} confirms the accepted target after a newer draft opens`, async () => {
    const store = domain();
    let advance = false;
    const { dom, doc } = await open({
      fetch: async (path, options) => {
        if (advance && path.startsWith("/api/tours/detail")) {
          advance = false;
          const tour = required([...store.tours.values()][0]);
          tour.routes.unshift({ id: uuid(), route_version: 2, accepted: false, stops: [] });
        }
        return store.fetch(path, options);
      },
    });
    await create(doc);
    await addCart(doc);
    required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
    await settle();
    required(doc.querySelector<HTMLElement>("#route-reviewed")).click();
    if (lost === "acceptance") store.fail("/api/tours/route-accept", "lost");
    else advance = true;
    required(doc.querySelector<HTMLButtonElement>("#accept-route")).click();
    await settle();
    if (lost === "acceptance") {
      advance = true;
      required(doc.querySelector<HTMLButtonElement>("#reconcile-composer")).click();
      await settle();
    }
    assert.match(required(doc.querySelector("#composer-state")).textContent, /(?:Reconciled.*accepted|Route accepted)/);
    assert.equal(required(doc.querySelector<HTMLButtonElement>("#reconcile-composer")).hidden, true);
    assert.equal(store.calls.filter((c) => c.path === "/api/tours/route-accept").length, 1);
    assert.equal(dom.window.sessionStorage.getItem("doctorcre-tour-pending-v1"), null);
    dom.window.close();
  });
test("review 10: endpoint-only edits appear in review, support undo, and save a new version", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  await addCart(doc);
  await saveAndAccept(doc);
  fill(doc, "#edit-start-latitude", "30.7");
  assert.equal(required(doc.querySelector<HTMLButtonElement>("#save-composer")).disabled, false);
  assert.match(required(doc.querySelector("#route-changes")).textContent, /Start endpoint changed/);
  required(doc.querySelector<HTMLButtonElement>("#undo-route")).click();
  assert.equal(required(doc.querySelector<HTMLInputElement>("#edit-start-latitude")).value, "30.5");
  fill(doc, "#edit-start-latitude", "30.7");
  required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  assert.equal(
    required(required(store.calls.find((c) => c.path === "/api/tours/route-draft")).body.start_point).latitude,
    30.7,
  );
  assert.match(required(doc.querySelector("#route-changes")).textContent, /Start endpoint changed/);
  required(doc.querySelector<HTMLElement>("#route-reviewed")).click();
  required(doc.querySelector<HTMLButtonElement>("#accept-route")).click();
  await settle();
  assert.equal(required([...store.tours.values()][0]).routes[0].accepted, true);
  dom.window.close();
});
test("review 10: endpoint review survives reload of an unresolved version save", async () => {
  const store = domain(),
    first = await open(store);
  await create(first.doc);
  await addCart(first.doc);
  await saveAndAccept(first.doc);
  fill(first.doc, "#edit-start-latitude", "30.7");
  store.fail("/api/tours/route-stop", "lost");
  required(first.doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  const retained = first.dom.window.sessionStorage.getItem("doctorcre-tour-pending-v1");
  first.dom.window.close();
  const next = await open(store, { "doctorcre-tour-pending-v1": required(retained) });
  await settles(() =>
    assert.equal(required(next.doc.querySelector<HTMLInputElement>("#edit-start-latitude")).value, "30.7"),
  );
  assert.match(required(next.doc.querySelector("#route-changes")).textContent, /Start endpoint changed/);
  required(next.doc.querySelector<HTMLButtonElement>("#reconcile-composer")).click();
  await settle();
  required(next.doc.querySelector<HTMLButtonElement>("#retry-composer")).click();
  await settle();
  assert.match(required(next.doc.querySelector("#composer-state")).textContent, /Draft saved/);
  assert.equal(required(next.doc.querySelector<HTMLInputElement>("#edit-start-latitude")).value, "30.7");
  next.dom.window.close();
});
for (const hung of ["creation", "stop", "reconciliation"])
  test(`review 11: a non-settling ${hung} request times out without resending`, async () => {
    const store = domain();
    let hang = false,
      hungCalls = 0;
    const pathToHang =
      hung === "creation" ? "/api/tours/create" : hung === "stop" ? "/api/tours/route-stop" : "/api/tours/detail";
    const { dom, doc } = await open({
      fetch: async (path, options) => {
        if (hang && path.startsWith(pathToHang)) {
          hungCalls++;
          return new Promise(() => {});
        }
        return store.fetch(path, options);
      },
    });
    if (hung !== "creation") {
      await create(doc);
      await addCart(doc);
    }
    // Accelerate only the production request deadline; preserve normal scheduling.
    const originalTimer = dom.window.setTimeout.bind(dom.window);
    dom.window.setTimeout = (fn, ms, ...args) => originalTimer(fn, ms === 15000 ? 1 : ms, ...args);
    if (hung === "creation") {
      hang = true;
      await create(doc);
    } else {
      if (hung === "reconciliation") store.fail("/api/tours/route-stop", "lost");
      else hang = true;
      required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
      await settle();
      if (hung === "reconciliation") {
        hang = true;
        required(doc.querySelector<HTMLButtonElement>("#reconcile-composer")).click();
        await settle();
      }
    }
    assert.equal(hungCalls, 1);
    const reconcile = required(
      doc.querySelector<HTMLButtonElement>(hung === "creation" ? "#reconcile-create" : "#reconcile-composer"),
    );
    assert.equal(reconcile.hidden, false);
    assert.equal(
      hung === "creation"
        ? required(doc.querySelector<HTMLButtonElement>("#create-tour")).disabled
        : required(doc.querySelector<HTMLButtonElement>("#retry-composer")).hidden,
      true,
    );
    assert.ok(dom.window.sessionStorage.getItem("doctorcre-tour-pending-v1"));
    hang = false;
    reconcile.click();
    await settle();
    assert.equal(
      hung === "creation"
        ? required(doc.querySelector<HTMLButtonElement>("#create-tour")).disabled
        : required(doc.querySelector<HTMLButtonElement>("#retry-composer")).hidden,
      false,
    );
    assert.equal(hungCalls, 1);
    dom.window.close();
  });
test("editing an accepted route records held stops and every changed order, then reloads the saved draft", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  await addCart(doc);
  await saveAndAccept(doc);
  const prior = required([...store.tours.values()][0]).routes[0];
  required(
    doc.querySelector<HTMLButtonElement>(`#route-stops [data-property-id="${propB}"] .stop-controls button`),
  ).click();
  fill(doc, `#route-stops [data-property-id="${propA}"] [data-field="stop_state"]`, "held");
  assert.match(required(doc.querySelector("#route-changes")).textContent, /order 2 → 1/);
  assert.match(required(doc.querySelector("#route-changes")).textContent, /active → held/);
  required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  const draft = required([...store.tours.values()][0]).routes[0];
  assert.equal(draft.route_version, 2);
  assert.equal(draft.accepted, false);
  assert.equal(required(prior.stops[0]).stop_state, "active");
  assert.deepEqual(
    store.transitions.filter((x) => x.new_route_version_id === draft.id).map((x) => x.disposition),
    ["reordered", "held"],
  );
  dom.window.close();
  const next = await open(store);
  required(next.doc.querySelector<HTMLButtonElement>(".tour-button")).click();
  await settle();
  assert.match(required(next.doc.querySelector("#route-changes")).textContent, /order 2 → 1/);
  assert.match(required(next.doc.querySelector("#route-changes")).textContent, /active → held/);
  required(next.doc.querySelector<HTMLElement>("#route-reviewed")).click();
  required(next.doc.querySelector<HTMLButtonElement>("#accept-route")).click();
  await settle();
  assert.equal(draft.accepted, true);
  next.dom.window.close();
});
test("stale version refusal preserves edits, prevents acceptance and fresh-key retries, and permits deliberate reload", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  await addCart(doc);
  await saveAndAccept(doc);
  fill(doc, `#route-stops [data-property-id="${propA}"] [data-field="dwell_minutes"]`, "55");
  store.fail("/api/tours/route-draft", "stale");
  required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  assert.match(required(doc.querySelector("#composer-state")).textContent, /refused.*draft remains/i);
  assert.equal(required(doc.querySelector<HTMLInputElement>('[data-field="dwell_minutes"]')).value, "55");
  assert.equal(required(doc.querySelector<HTMLButtonElement>("#save-composer")).disabled, true);
  assert.equal(required(doc.querySelector<HTMLButtonElement>("#accept-route")).disabled, true);
  assert.equal(required(doc.querySelector<HTMLButtonElement>("#retry-composer")).hidden, true);
  required(doc.querySelector<HTMLButtonElement>("#reload-composer")).click();
  await settle();
  assert.equal(required(doc.querySelector<HTMLInputElement>('[data-field="dwell_minutes"]')).value, "30");
  assert.match(required(doc.querySelector("#composer-state")).textContent, /reloaded/);
  dom.window.close();
});
test("lost stop response requires a successful reconciliation read and retries the same request without duplicates", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  await addCart(doc);
  store.fail("/api/tours/route-stop", "lost");
  required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  assert.match(required(doc.querySelector("#composer-state")).textContent, /Outcome unknown/);
  assert.equal(required(doc.querySelector<HTMLButtonElement>("#retry-composer")).hidden, true);
  assert.equal(required(doc.querySelector<HTMLButtonElement>("#accept-route")).disabled, true);
  const callsBeforeRead = store.calls.filter((c) => c.path === "/api/tours/route-stop").length;
  required(doc.querySelector<HTMLButtonElement>("#reconcile-composer")).click();
  await settle();
  assert.equal(store.calls.filter((c) => c.path === "/api/tours/route-stop").length, callsBeforeRead);
  required(doc.querySelector<HTMLButtonElement>("#retry-composer")).click();
  required(doc.querySelector<HTMLButtonElement>("#retry-composer")).click();
  await settle();
  const stopCalls = store.calls.filter((c) => c.path === "/api/tours/route-stop");
  assert.deepEqual(required(stopCalls[0]).body, required(stopCalls[1]).body);
  assert.equal(required([...store.tours.values()][0]).routes[0].stops.length, 2);
  assert.match(required(doc.querySelector("#composer-state")).textContent, /Draft saved/);
  dom.window.close();
});
test("lost acceptance response is visibly reconciled without sending another acceptance", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  await addCart(doc);
  required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  required(doc.querySelector<HTMLElement>("#route-reviewed")).click();
  store.fail("/api/tours/route-accept", "lost");
  required(doc.querySelector<HTMLButtonElement>("#accept-route")).click();
  await settle();
  assert.match(required(doc.querySelector("#composer-state")).textContent, /Outcome unknown/);
  required(doc.querySelector<HTMLButtonElement>("#reconcile-composer")).click();
  await settle();
  assert.match(required(doc.querySelector("#composer-state")).textContent, /Reconciled.*accepted/);
  assert.equal(store.calls.filter((c) => c.path === "/api/tours/route-accept").length, 1);
  dom.window.close();
});
test("unknown creation outcome cannot retry before checking the library; the retained key creates one Tour", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  store.fail("/api/tours/create", "lost");
  await create(doc);
  assert.match(required(doc.querySelector("#create-tour-state")).textContent, /outcome unknown/i);
  assert.equal(required(doc.querySelector<HTMLButtonElement>("#create-tour")).disabled, true);
  required(doc.querySelector<HTMLButtonElement>("#reconcile-create")).click();
  await settle();
  required(doc.querySelector<HTMLFormElement>("#create-tour-form")).requestSubmit();
  await settle();
  const creates = store.calls.filter((c) => c.path === "/api/tours/create");
  assert.deepEqual(required(creates[0]).body, required(creates[1]).body);
  assert.equal(store.tours.size, 1);
  dom.window.close();
});
test("reloading after a lost stop response retains the pending plan and still requires reconciliation", async () => {
  const store = domain(),
    first = await open(store);
  await create(first.doc);
  await addCart(first.doc);
  store.fail("/api/tours/route-stop-transition", "lost");
  required(first.doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  const storage = Object.fromEntries(
    Object.keys(first.dom.window.sessionStorage).map((key) => [
      key,
      required(first.dom.window.sessionStorage.getItem(key)),
    ]),
  );
  assert.ok(Object.keys(storage).length);
  first.dom.window.close();
  const next = await open(store, storage);
  required(next.doc.querySelector<HTMLButtonElement>(".tour-button")).click();
  await settle();
  assert.match(required(next.doc.querySelector("#composer-state")).textContent, /Outcome unknown/);
  assert.equal(required(next.doc.querySelector<HTMLButtonElement>("#accept-route")).disabled, true);
  required(next.doc.querySelector<HTMLButtonElement>("#reconcile-composer")).click();
  await settle();
  required(next.doc.querySelector<HTMLButtonElement>("#retry-composer")).click();
  await settle();
  assert.equal(required([...store.tours.values()][0]).routes[0].stops.length, 2);
  const transitions = store.calls.filter((c) => c.path === "/api/tours/route-stop-transition");
  assert.deepEqual(required(transitions[0]).body, required(transitions[1]).body);
  next.dom.window.close();
});
test("refused writes keep the draft and fixed appointments cannot be held or edited on later versions", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  await addCart(doc);
  fill(doc, `#route-stops [data-property-id="${propA}"] [data-field="appointment_start"]`, "2026-10-05T09:00");
  fill(doc, `#route-stops [data-property-id="${propA}"] [data-field="appointment_end"]`, "2026-10-05T09:45");
  required(doc.querySelector<HTMLInputElement>('[data-field="locked_appointment"]')).click();
  await saveAndAccept(doc);
  const fixed = required(doc.querySelector(`#route-stops [data-property-id="${propA}"]`));
  for (const field of [
    "stop_state",
    "appointment_start",
    "appointment_end",
    "locked_appointment",
    "dwell_minutes",
    "buffer_minutes",
  ])
    assert.equal(required(fixed.querySelector<HTMLInputElement>(`[data-field="${field}"]`)).disabled, true, field);
  fill(doc, `#route-stops [data-property-id="${propB}"] [data-field="route_label"]`, "B2");
  store.fail("/api/tours/route-draft", "refused");
  required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  assert.match(required(doc.querySelector("#composer-state")).textContent, /Write refused.*draft remains/);
  assert.equal(
    required(
      doc.querySelector<HTMLInputElement>(`#route-stops [data-property-id="${propB}"] [data-field="route_label"]`),
    ).value,
    "B2",
  );
  dom.window.close();
});
test("invalid appointments and duplicate labels do not write a partial draft", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  await addCart(doc);
  fill(doc, `#route-stops [data-property-id="${propB}"] [data-field="route_label"]`, "1");
  required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  assert.match(required(doc.querySelector("#composer-state")).textContent, /unique route label/);
  assert.equal(store.calls.filter((c) => c.path === "/api/tours/route-stop").length, 0);
  fill(doc, `#route-stops [data-property-id="${propB}"] [data-field="route_label"]`, "2");
  required(doc.querySelector<HTMLInputElement>('[data-field="locked_appointment"]')).click();
  required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  assert.match(required(doc.querySelector("#composer-state")).textContent, /time window/);
  assert.equal(store.calls.filter((c) => c.path === "/api/tours/route-stop").length, 0);
  dom.window.close();
});
test("a failed read after creation retains its key and never labels a committed write refused", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  store.fail("/api/tours/detail", "missing");
  await create(doc);
  assert.equal(store.tours.size, 1);
  assert.match(required(doc.querySelector("#create-tour-state")).textContent, /outcome unknown/i);
  required(doc.querySelector<HTMLButtonElement>("#reconcile-create")).click();
  await settle();
  required(doc.querySelector<HTMLFormElement>("#create-tour-form")).requestSubmit();
  await settle();
  assert.equal(store.tours.size, 1);
  const creates = store.calls.filter((c) => c.path === "/api/tours/create");
  assert.equal(required(creates[0]).body.idempotency_key, required(creates[1]).body.idempotency_key);
  dom.window.close();
});
test("reconciliation failure keeps retry disabled and never sends another write", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  await addCart(doc);
  store.fail("/api/tours/route-stop", "lost");
  required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  const posts = store.calls.filter((c) => c.body).length;
  store.fail("/api/tours/detail", "missing");
  required(doc.querySelector<HTMLButtonElement>("#reconcile-composer")).click();
  await settle();
  assert.equal(store.calls.filter((c) => c.body).length, posts);
  assert.equal(required(doc.querySelector<HTMLButtonElement>("#retry-composer")).hidden, true);
  assert.match(required(doc.querySelector("#composer-state")).textContent, /Reconciliation read failed/);
  dom.window.close();
});
test("an unresolved creation prevents another composer from overwriting the retained request", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  store.fail("/api/tours/create", "lost");
  await create(doc);
  required(doc.querySelector<HTMLButtonElement>(".tour-button")).click();
  await settle();
  await addCart(doc);
  assert.equal(required(doc.querySelector<HTMLButtonElement>("#add-cart-stops")).disabled, true);
  assert.equal(required(doc.querySelector<HTMLButtonElement>("#save-composer")).disabled, true);
  const pending = JSON.parse(required(dom.window.sessionStorage.getItem("doctorcre-tour-pending-v1")));
  assert.equal(
    pending.create.idempotency_key,
    required(store.calls.filter((c) => c.path === "/api/tours/create")[1]).body.idempotency_key,
  );
  dom.window.close();
});
test("a reloaded accepted Tour requests route endpoints in the composer before opening a new version", async () => {
  const store = domain(),
    first = await open(store);
  await create(first.doc);
  await addCart(first.doc);
  await saveAndAccept(first.doc);
  first.dom.window.close();
  const next = await open(store);
  required(next.doc.querySelector<HTMLButtonElement>(".tour-button")).click();
  await settle();
  fill(next.doc, `#route-stops [data-property-id="${propB}"] [data-field="route_label"]`, "B2");
  required(next.doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  assert.match(required(next.doc.querySelector("#composer-state")).textContent, /route endpoints/i);
  assert.equal(required(next.doc.querySelector<HTMLElement>("#route-endpoint-editor")).hidden, false);
  assert.equal(store.calls.filter((call) => call.path === "/api/tours/route-draft").length, 0);
  for (const role of ["start", "end"]) {
    fill(next.doc, `#edit-${role}-latitude`, "30.6");
    fill(next.doc, `#edit-${role}-longitude`, "-87.3");
    fill(next.doc, `#edit-${role}-source`, `fixture:${role}`);
  }
  required(next.doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  assert.equal(
    required(required(store.calls.find((call) => call.path === "/api/tours/route-draft")).body.start_point).latitude,
    30.6,
  );
  assert.match(required(next.doc.querySelector("#composer-state")).textContent, /Draft saved/);
  next.dom.window.close();
});
async function touchLayout(page: Page) {
  await animationsSettled(page);
  return page.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    viewport: innerWidth,
    overflowing: [...document.querySelectorAll("body *")]
      .filter((el) => el.getBoundingClientRect().right > innerWidth + 1)
      .map((el) => ({
        tag: el.tagName,
        id: el.id,
        className: el.getAttribute("class"),
        right: el.getBoundingClientRect().right,
      }))
      .slice(0, 12),
    rows: [...document.querySelectorAll(".composer-stop")].map((row) => ({
      width: row.clientWidth,
      scroll: row.scrollWidth,
    })),
    targets: [
      ...document.querySelectorAll<HTMLElement>("button, input, select, textarea, summary, a[href], [role=button]"),
    ]
      .filter((el) => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden")
      .map((el) => {
        const target =
          el instanceof HTMLInputElement && el.matches("input[type=checkbox]") && el.labels?.length
            ? (el.labels[0] ?? el)
            : el;
        const { width, height } = target.getBoundingClientRect();
        return { tag: el.tagName, id: el.id, field: el.dataset.field, width, height };
      }),
  }));
}

for (const phase of ["preflight", "write", "refresh"])
  test(`autosave preserves typing during ${phase} and saves it against the confirmed revision`, async (t) => {
    const store = domain(),
      { dom, doc } = await open(store);
    t.after(() => dom.window.close());
    await create(doc);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    dom.window.fetch = (...args) => store.fetch(...args);
    const normal = store.fetch;
    let release: (() => void) | undefined,
      details = 0;
    store.fetch = async (path, options) => {
      const detail = path.startsWith("/api/tours/detail");
      if (detail) ++details;
      const hold =
        (phase === "preflight" && detail && details === 1) ||
        (phase === "write" && path === "/api/tours/cheat-sheet/autosave") ||
        (phase === "refresh" && detail && details === 2);
      if (hold && !release)
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      return normal(path, options);
    };
    fill(doc, "#cheat-content", "Submitted draft");
    t.mock.timers.tick(1000);
    await flushTasks();
    assert.equal(typeof release, "function");
    const editor = required(doc.querySelector<HTMLTextAreaElement>("#cheat-content"));
    assert.equal(editor.disabled, false, "typing stays enabled while a save is in flight");
    fill(doc, "#cheat-content", "Newer typing");
    required(release)();
    await flushTasks();
    assert.equal(editor.value, "Newer typing", "refresh preserves unsaved typing");
    t.mock.timers.tick(1000);
    await flushTasks();
    const writes = store.calls.filter((call) => call.path === "/api/tours/cheat-sheet/autosave");
    assert.equal(writes.length, 2);
    assert.deepEqual(
      writes.map((call) => call.body.content),
      [{ notes: "Submitted draft" }, { notes: "Newer typing" }],
    );
    assert.deepEqual(
      writes.map((call) => call.body.expected_revision_number),
      [0, 1],
    );
  });

for (const outcome of ["confirmed composition", "unknown refresh"])
  test(`autosave retains newer typing through ${outcome}`, async (t) => {
    const store = domain(),
      { dom, doc } = await open(store);
    t.after(() => dom.window.close());
    await create(doc);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    dom.window.fetch = (...args) => store.fetch(...args);
    const normal = store.fetch;
    let release: (() => void) | undefined;
    store.fetch = async (path, options) => {
      if (path === "/api/tours/cheat-sheet/autosave" && !release) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        if (outcome === "unknown refresh") throw new Error("response lost");
      }
      return normal(path, options);
    };
    fill(doc, "#cheat-content", "Submitted notes");
    t.mock.timers.tick(1000);
    await flushTasks();
    const editor = required(doc.querySelector<HTMLTextAreaElement>("#cheat-content"));
    if (outcome === "confirmed composition") editor.dispatchEvent(new dom.window.CompositionEvent("compositionstart"));
    editor.value = "Newer typing";
    editor.dispatchEvent(
      new dom.window.InputEvent("input", { bubbles: true, isComposing: outcome === "confirmed composition" }),
    );
    required(release)();
    await flushTasks();
    if (outcome === "unknown refresh") {
      assert.equal(editor.disabled, true);
      required(doc.querySelector<HTMLButtonElement>(".tour-button")).click();
      await flushTasks();
    }
    assert.equal(editor.value, "Newer typing");
    if (outcome === "confirmed composition") {
      t.mock.timers.tick(1000);
      await flushTasks();
      assert.equal(store.calls.filter((call) => call.path === "/api/tours/cheat-sheet/autosave").length, 1);
      editor.dispatchEvent(new dom.window.CompositionEvent("compositionend"));
      t.mock.timers.tick(1000);
      await flushTasks();
      assert.deepEqual(required(required([...store.tours.values()][0]).cheat_sheet).content, { notes: "Newer typing" });
    }
  });

test("autosave does not poll while Tour navigation is busy", async (t) => {
  const store = domain(),
    { dom, doc } = await open(store);
  t.after(() => dom.window.close());
  await create(doc);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  dom.window.fetch = (...args) => store.fetch(...args);
  const timeout = dom.window.setTimeout.bind(dom.window);
  let debounceTimers = 0;
  dom.window.setTimeout = (fn, delay, ...args) => {
    if (delay === 1000) ++debounceTimers;
    return timeout(fn, delay, ...args);
  };
  fill(doc, "#cheat-content", "Draft during navigation");
  const release = deferDetail(store);
  required(doc.querySelector<HTMLButtonElement>(".tour-button")).click();
  await flushTasks();
  t.mock.timers.tick(1000);
  await flushTasks();
  assert.equal(debounceTimers, 1, "busy navigation does not schedule another timer");
  release();
  await flushTasks();
  assert.equal(required(doc.querySelector<HTMLTextAreaElement>("#cheat-content")).value, "Draft during navigation");
});

test("autosave keeps a dirty sheet through a failed same-Tour read and retry", async (t) => {
  const store = domain();
  store.retryDelays = [];
  const { dom, doc } = await open(store);
  await create(doc);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  fill(doc, "#cheat-content", "Notes waiting for autosave");
  store.fail("/api/tours/detail", "unavailable", 3);
  required(doc.querySelector<HTMLButtonElement>(".tour-button")).click();
  await flushTasks();
  assert.match(required(doc.querySelector("#status")).textContent, /Tour detail unavailable/i);
  t.mock.timers.tick(1000);
  await flushTasks();
  assert.equal(store.calls.filter((call) => call.path === "/api/tours/cheat-sheet/autosave").length, 0);
  required(doc.querySelector<HTMLElement>("[data-tour-retry]")).click();
  await flushTasks();
  assert.equal(required(doc.querySelector<HTMLElement>("#tour-panel")).hidden, false);
  assert.equal(required(doc.querySelector<HTMLTextAreaElement>("#cheat-content")).value, "Notes waiting for autosave");
  t.mock.timers.tick(1000);
  await flushTasks();
  const writes = store.calls.filter((call) => call.path === "/api/tours/cheat-sheet/autosave");
  assert.equal(writes.length, 1);
  assert.deepEqual(required(writes[0]).body.content, { notes: "Notes waiting for autosave" });
  dom.window.close();
});

for (const recovery of ["same-Tour refresh", "delayed failed-read retry"])
  test(`autosave keeps the draft's original revision across ${recovery}`, async (t) => {
    const store = domain();
    store.retryDelays = [];
    const { dom, doc } = await open(store);
    await create(doc);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const tour = required([...store.tours.values()][0]);
    tour.cheat_sheet = { revision_number: 3, content: { notes: "Original notes" } };
    required(doc.querySelector<HTMLButtonElement>(".tour-button")).click();
    await flushTasks();
    fill(doc, "#cheat-content", "My revision-three draft");
    tour.cheat_sheet = { revision_number: 4, content: { notes: "Partner's newer notes" } };
    if (recovery === "delayed failed-read retry") store.fail("/api/tours/detail", "unavailable", 3);
    required(doc.querySelector<HTMLButtonElement>(".tour-button")).click();
    await flushTasks();
    if (recovery === "delayed failed-read retry") {
      t.mock.timers.tick(1000);
      await flushTasks();
      required(doc.querySelector<HTMLElement>("[data-tour-retry]")).click();
      await flushTasks();
    }
    t.mock.timers.tick(1000);
    await flushTasks();
    assert.equal(store.calls.filter((call) => call.path === "/api/tours/cheat-sheet/autosave").length, 0);
    assert.equal(required(doc.querySelector<HTMLTextAreaElement>("#cheat-content")).value, "My revision-three draft");
    assert.equal(required(doc.querySelector<HTMLElement>("#sheet-conflict")).hidden, false);
    assert.match(required(doc.querySelector("#sheet-current")).textContent, /Partner's newer notes/);
    required(doc.querySelector<HTMLButtonElement>("#review-sheet")).click();
    await flushTasks();
    required(doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
    await flushTasks();
    const writes = store.calls.filter((call) => call.path === "/api/tours/cheat-sheet/autosave");
    assert.equal(writes.length, 1);
    assert.equal(required(writes[0]).body.expected_revision_number, 4);
    assert.deepEqual(required(writes[0]).body.content, { notes: "My revision-three draft" });
    dom.window.close();
  });

test("a draft with an unreadable original revision requires review of a valid current sheet", async (t) => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const tour = required([...store.tours.values()][0]);
  tour.cheat_sheet = { content: { notes: "Notes without a revision" } };
  required(doc.querySelector<HTMLButtonElement>(".tour-button")).click();
  await flushTasks();
  fill(doc, "#cheat-content", "My retained draft");
  tour.cheat_sheet = { revision_number: 4, content: { notes: "Valid current notes" } };
  required(doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
  await flushTasks();
  assert.equal(store.calls.filter((call) => call.path === "/api/tours/cheat-sheet/autosave").length, 0);
  assert.equal(required(doc.querySelector<HTMLElement>("#sheet-conflict")).hidden, false);
  assert.equal(required(doc.querySelector<HTMLTextAreaElement>("#cheat-content")).value, "My retained draft");
  required(doc.querySelector<HTMLButtonElement>("#review-sheet")).click();
  await flushTasks();
  required(doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
  await flushTasks();
  const writes = store.calls.filter((call) => call.path === "/api/tours/cheat-sheet/autosave");
  assert.equal(writes.length, 1);
  assert.equal(required(writes[0]).body.expected_revision_number, 4);
  assert.deepEqual(required(writes[0]).body.content, { notes: "My retained draft" });
  dom.window.close();
});

test("autosave waits until IME composition ends before saving the complete notes", async (t) => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  fill(doc, "#cheat-content", "Before composition");
  const editor = required(doc.querySelector<HTMLTextAreaElement>("#cheat-content"));
  editor.dispatchEvent(new dom.window.CompositionEvent("compositionstart"));
  editor.value = "途中";
  editor.dispatchEvent(new dom.window.InputEvent("input", { bubbles: true, isComposing: true }));
  t.mock.timers.tick(1000);
  await flushTasks();
  assert.equal(editor.disabled, false);
  assert.equal(store.calls.filter((call) => call.path === "/api/tours/cheat-sheet/autosave").length, 0);
  editor.value = "完成したメモ";
  editor.dispatchEvent(new dom.window.CompositionEvent("compositionend"));
  t.mock.timers.tick(1000);
  await flushTasks();
  const writes = store.calls.filter((call) => call.path === "/api/tours/cheat-sheet/autosave");
  assert.equal(writes.length, 1);
  assert.deepEqual(required(writes[0]).body.content, { notes: "完成したメモ" });
  dom.window.close();
});

test("autosave waits for deliberate reconciliation after an unknown save outcome", async (t) => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  store.fail("/api/tours/cheat-sheet/autosave", "lost");
  fill(doc, "#cheat-content", "Autosaved notes with a lost response");
  t.mock.timers.tick(1000);
  await flushTasks();
  assert.match(required(doc.querySelector("#sheet-state")).textContent, /unknown/i);
  t.mock.timers.tick(1000);
  await flushTasks();
  assert.equal(store.calls.filter((call) => call.path === "/api/tours/cheat-sheet/autosave").length, 1);
  required(doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
  await flushTasks();
  const writes = store.calls.filter((call) => call.path === "/api/tours/cheat-sheet/autosave");
  assert.equal(writes.length, 2);
  assert.deepEqual(required(writes[1]).body, required(writes[0]).body);
  assert.match(required(doc.querySelector("#sheet-state")).textContent, /save confirmed/i);
  dom.window.close();
});

test("autosave preserves conflicting notes until the broker reviews and explicitly saves", async (t) => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  fill(doc, "#cheat-content", "My pending notes");
  required([...store.tours.values()][0]).cheat_sheet = { revision_number: 1, content: { notes: "Partner's revision" } };
  t.mock.timers.tick(1000);
  await flushTasks();
  assert.equal(required(doc.querySelector<HTMLElement>("#sheet-conflict")).hidden, false);
  assert.equal(required(doc.querySelector<HTMLTextAreaElement>("#cheat-content")).value, "My pending notes");
  fill(doc, "#cheat-content", "My revised draft");
  t.mock.timers.tick(1000);
  await flushTasks();
  assert.equal(store.calls.filter((call) => call.path === "/api/tours/cheat-sheet/autosave").length, 0);
  required(doc.querySelector<HTMLButtonElement>("#review-sheet")).click();
  await flushTasks();
  t.mock.timers.tick(1000);
  await flushTasks();
  assert.equal(store.calls.filter((call) => call.path === "/api/tours/cheat-sheet/autosave").length, 0);
  required(doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
  await flushTasks();
  const writes = store.calls.filter((call) => call.path === "/api/tours/cheat-sheet/autosave");
  assert.equal(writes.length, 1);
  assert.equal(required(writes[0]).body.expected_revision_number, 1);
  assert.deepEqual(required(writes[0]).body.content, { notes: "My revised draft" });
  dom.window.close();
});

test("S2 sheet timeout replays the exact committed request and keeps its original revision", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  const tour = required([...store.tours.values()][0]),
    normal = store.fetch;
  let lose = true;
  dom.window.fetch = async (path, options) => {
    const reply = await normal(path, options);
    if (path === "/api/tours/cheat-sheet/autosave" && lose) {
      lose = false;
      return new Promise(() => {});
    }
    return reply;
  };
  const timer = dom.window.setTimeout.bind(dom.window);
  dom.window.setTimeout = (fn, ms, ...args) => timer(fn, ms === 15000 ? 1 : ms, ...args);
  fill(doc, "#cheat-content", "Draft retained after timeout");
  required(doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
  await settle();
  assert.equal(required(tour.cheat_sheet).revision_number, 1);
  assert.match(required(doc.querySelector("#sheet-state")).textContent, /unknown/i);
  assert.equal(required(doc.querySelector<HTMLTextAreaElement>("#cheat-content")).disabled, true);
  tour.cheat_sheet = { revision_number: 2, content: { notes: "A later partner edit" } };
  required(doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
  await settle();
  const writes = store.calls.filter((call) => call.path === "/api/tours/cheat-sheet/autosave");
  assert.equal(writes.length, 2);
  assert.deepEqual(required(writes[1]).body, required(writes[0]).body);
  assert.equal(required(writes[1]).body.expected_revision_number, 0);
  assert.equal(tour.cheat_sheet.revision_number, 2);
  assert.equal(required(doc.querySelector<HTMLTextAreaElement>("#cheat-content")).value, "A later partner edit");
  dom.window.close();
});

test("S2 concurrent sheet save preserves the draft and requires review before a new key/version", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  const tour = required([...store.tours.values()][0]),
    normal = store.fetch;
  let conflict = true;
  dom.window.fetch = async (path, options) => {
    if (path === "/api/tours/cheat-sheet/autosave" && conflict) {
      conflict = false;
      tour.cheat_sheet = { revision_number: 1, content: { notes: "Partner saved this" } };
    }
    return normal(path, options);
  };
  fill(doc, "#cheat-content", "My unsaved notes");
  required(doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
  await settle();
  assert.equal(required(doc.querySelector<HTMLTextAreaElement>("#cheat-content")).value, "My unsaved notes");
  assert.match(required(doc.querySelector("#sheet-current")).textContent, /Partner saved this/);
  assert.equal(required(doc.querySelector<HTMLElement>("#sheet-conflict")).hidden, false);
  assert.equal(required(doc.querySelector<HTMLButtonElement>("#save-sheet")).disabled, true);
  required(doc.querySelector<HTMLButtonElement>("#review-sheet")).click();
  await settle();
  assert.equal(required(doc.querySelector<HTMLButtonElement>("#save-sheet")).disabled, false);
  required(doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
  await settle();
  const writes = store.calls.filter((call) => call.path === "/api/tours/cheat-sheet/autosave");
  assert.equal(writes.length, 2);
  assert.notEqual(required(writes[1]).body.idempotency_key, required(writes[0]).body.idempotency_key);
  assert.equal(required(writes[1]).body.expected_revision_number, 1);
  assert.equal(required(required(tour.cheat_sheet).content).notes, "My unsaved notes");
  dom.window.close();
});

test("S2 stale rendered sheet is read before save and waits for deliberate review", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  const tour = required([...store.tours.values()][0]);
  fill(doc, "#cheat-content", "My draft");
  tour.cheat_sheet = { revision_number: 4, content: { notes: "Fresh server content" } };
  required(doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
  await settle();
  assert.equal(store.calls.filter((call) => call.path === "/api/tours/cheat-sheet/autosave").length, 0);
  assert.equal(required(doc.querySelector<HTMLTextAreaElement>("#cheat-content")).value, "My draft");
  assert.match(required(doc.querySelector("#sheet-current")).textContent, /Fresh server content/);
  assert.equal(required(doc.querySelector<HTMLButtonElement>("#save-sheet")).disabled, true);
  dom.window.close();
});

for (const value of ["[]", "null", "42", '"text"'])
  test(`S2 broker notes ${value} save as literal text`, async () => {
    const store = domain(),
      { dom, doc } = await open(store);
    await create(doc);
    fill(doc, "#cheat-content", value);
    required(doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
    await settle();
    assert.equal(store.calls.filter((call) => call.path === "/api/tours/cheat-sheet/autosave").length, 1);
    assert.deepEqual(
      required(store.calls.find((call) => call.path === "/api/tours/cheat-sheet/autosave")).body.content,
      { notes: value },
    );
    dom.window.close();
  });

test("S2 sheet reload restores the same draft and request before receipt reconciliation", async () => {
  const store = domain(),
    first = await open(store);
  await create(first.doc);
  fill(first.doc, "#cheat-content", "Notes retained across reload");
  store.fail("/api/tours/cheat-sheet/autosave", "lost");
  required(first.doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
  await settle();
  const storage = Object.fromEntries(
    Object.keys(first.dom.window.sessionStorage).map((key) => [
      key,
      required(first.dom.window.sessionStorage.getItem(key)),
    ]),
  );
  first.dom.window.close();
  const next = await open(store, storage);
  assert.equal(
    required(next.doc.querySelector<HTMLTextAreaElement>("#cheat-content")).value,
    "Notes retained across reload",
  );
  assert.equal(required(next.doc.querySelector<HTMLTextAreaElement>("#cheat-content")).disabled, true);
  required(next.doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
  await settle();
  const writes = store.calls.filter((call) => call.path === "/api/tours/cheat-sheet/autosave");
  assert.equal(writes.length, 2);
  assert.deepEqual(required(writes[1]).body, required(writes[0]).body);
  next.dom.window.close();
});

test("S2 pending sheet stays bound to its original session after identity changes", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  const path = "/api/tours/cheat-sheet/autosave";
  fill(doc, "#cheat-content", "Prior session notes");
  store.fail(path, "lost");
  required(doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
  await settle();
  const retained = dom.window.sessionStorage.getItem("doctorcre-tour-other-writes-v1");
  const normal = store.fetch;
  dom.window.fetch = async (requestPath, options) => {
    const reply = await normal(requestPath, options),
      json = await reply.json();
    return { ...reply, json: async () => ({ ...json, csrf_token: "different-synthetic-session" }) };
  };
  required(doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
  await settle();
  assert.equal(store.calls.filter((call) => call.path === path).length, 1);
  assert.equal(dom.window.sessionStorage.getItem("doctorcre-tour-other-writes-v1"), retained);
  assert.equal(required(doc.querySelector<HTMLElement>("#tour-panel")).hidden, false);
  assert.match(required(doc.querySelector("#tour-recovery")).textContent, /Sign in/i);
  assert.equal(required(doc.querySelector<HTMLTextAreaElement>("#cheat-content")).value, "");
  dom.window.close();
});

test("S2 malformed successful sheet receipt remains unknown and replays its retained key", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  const normal = store.fetch;
  let malformed = true;
  dom.window.fetch = async (path, options) => {
    const reply = await normal(path, options);
    if (path === "/api/tours/cheat-sheet/autosave" && malformed) {
      malformed = false;
      return response({});
    }
    return reply;
  };
  fill(doc, "#cheat-content", "Receipt must confirm this save");
  required(doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
  await settle();
  assert.match(required(doc.querySelector("#sheet-state")).textContent, /unknown/i);
  required(doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
  await settle();
  const writes = store.calls.filter((call) => call.path === "/api/tours/cheat-sheet/autosave");
  assert.equal(writes.length, 2);
  assert.deepEqual(required(writes[1]).body, required(writes[0]).body);
  dom.window.close();
});

for (const status of [401, 403])
  test(`S2 POST ${status} clears the sheet view without losing its retained request`, async () => {
    const store = domain(),
      { dom, doc } = await open(store);
    await create(doc);
    const path = "/api/tours/cheat-sheet/autosave";
    fill(doc, "#cheat-content", "Earlier save may already be committed");
    const normal = store.fetch;
    let posts = 0;
    dom.window.fetch = async (requestPath, options) => {
      const attempt = requestPath === path ? ++posts : 0;
      const reply = await normal(requestPath, options);
      if (attempt === 2) return response(null, status);
      return reply;
    };
    store.fail(path, "lost");
    required(doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
    await settle();
    const retained = dom.window.sessionStorage.getItem("doctorcre-tour-other-writes-v1");
    const retry = required(doc.querySelector<HTMLButtonElement>("#save-sheet"));
    retry.click();
    await settle();
    assert.ok(dom.window.sessionStorage.getItem("doctorcre-tour-other-writes-v1"));
    assert.equal(required(doc.querySelector<HTMLElement>("#tour-panel")).hidden, false);
    assert.match(required(doc.querySelector("#tour-recovery")).textContent, /Sign in/i);
    retry.click();
    await settle();
    const writes = store.calls.filter((call) => call.path === path);
    assert.equal(writes.length, 2);
    assert.deepEqual(required(writes[1]).body, required(writes[0]).body);
    assert.equal(dom.window.sessionStorage.getItem("doctorcre-tour-other-writes-v1"), retained);
    dom.window.close();
  });

for (const sheet of [
  { content: { notes: "Missing version" } },
  { revision_number: "1", content: {} },
  { revision_number: -1, content: {} },
  { revision_number: null, content: {} },
  { revision_number: 0, content: {} },
]) {
  test(`S2 malformed populated sheet revision ${JSON.stringify(sheet.revision_number)} never authorizes a write`, async () => {
    const store = domain(),
      { dom, doc } = await open(store);
    await create(doc);
    const tour = required([...store.tours.values()][0]);
    Object.assign(tour, { cheat_sheet: sheet });
    fill(doc, "#cheat-content", "Draft survives malformed current sheet");
    required(doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
    await settle();
    assert.equal(store.calls.filter((call) => call.path === "/api/tours/cheat-sheet/autosave").length, 0);
    assert.equal(
      required(doc.querySelector<HTMLTextAreaElement>("#cheat-content")).value,
      "Draft survives malformed current sheet",
    );
    assert.equal(required(doc.querySelector<HTMLElement>("#sheet-conflict")).hidden, true);
    assert.match(required(doc.querySelector("#sheet-state")).textContent, /could not be read|unavailable/i);
    dom.window.close();
  });
}

test("S2 an explicitly empty sheet is the supported zero-revision create case", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  required([...store.tours.values()][0]).cheat_sheet = {};
  fill(doc, "#cheat-content", "First saved notes");
  required(doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
  await settle();
  const writes = store.calls.filter((call) => call.path === "/api/tours/cheat-sheet/autosave");
  assert.equal(writes.length, 1);
  assert.equal(required(writes[0]).body.expected_revision_number, 0);
  dom.window.close();
});

test("S2 a failed or malformed conflict read preserves the draft and blocks review until a valid read", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  const tour = required([...store.tours.values()][0]),
    normal = store.fetch;
  let posted = false,
    valid = false;
  dom.window.fetch = async (path, options) => {
    if (path === "/api/tours/cheat-sheet/autosave") {
      posted = true;
      store.fail(path, "stale");
    }
    if (posted && path.startsWith("/api/tours/detail")) {
      if (!valid) return response({ ...tour, cheat_sheet: { content: { notes: "Missing revision in read" } } });
      return response({ ...tour, cheat_sheet: { revision_number: 2, content: { notes: "Valid current revision" } } });
    }
    return normal(path, options);
  };
  fill(doc, "#cheat-content", "Do not discard this draft");
  required(doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
  await settle();
  assert.equal(required(doc.querySelector<HTMLTextAreaElement>("#cheat-content")).value, "Do not discard this draft");
  assert.equal(required(doc.querySelector<HTMLButtonElement>("#review-sheet")).disabled, true);
  assert.equal(required(doc.querySelector<HTMLButtonElement>("#save-sheet")).disabled, true);
  valid = true;
  required(doc.querySelector<HTMLElement>("#refresh-sheet-conflict")).click();
  await settle();
  assert.equal(required(doc.querySelector<HTMLButtonElement>("#review-sheet")).disabled, false);
  assert.match(required(doc.querySelector("#sheet-current")).textContent, /Valid current revision/);
  assert.equal(required(doc.querySelector<HTMLTextAreaElement>("#cheat-content")).value, "Do not discard this draft");
  dom.window.close();
});

test("S2 confirmed sheet with a failed refresh still reports the confirmed save", async () => {
  const store = domain();
  store.retryDelays = [];
  const { dom, doc } = await open(store);
  await create(doc);
  fill(doc, "#cheat-content", "Confirmed notes");
  const path = "/api/tours/cheat-sheet/autosave",
    normal = store.fetch;
  let committed = false;
  dom.window.fetch = async (requestPath, options) => {
    if (committed && requestPath.startsWith("/api/tours/detail")) return response(null, 503);
    const reply = await normal(requestPath, options);
    if (requestPath === path) committed = true;
    return reply;
  };
  required(doc.querySelector<HTMLButtonElement>("#save-sheet")).click();
  await settle();
  assert.match(required(doc.querySelector("#status")).textContent, /confirmed.*refresh/i);
  assert.equal(dom.window.sessionStorage.getItem("doctorcre-tour-other-writes-v1"), null);
  dom.window.close();
});

test("phone and iPad composers fit the viewport and reduced motion leaves every state legible", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const store = domain(),
      page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    const css = await readFile(new URL("../tours/app.css", import.meta.url), "utf8");
    const evidenceCss = await readFile(new URL("../tours/property-panel.css", import.meta.url), "utf8");
    const shellCss = await readFile(new URL("../css/app-shell.css", import.meta.url), "utf8");
    // V2: every Tours value is a token, so the inlined page needs css/tokens.css first.
    const tokensCss = await readFile(new URL("../css/tokens.css", import.meta.url), "utf8");
    const { build } = await import("esbuild");
    const { outputFiles } = await build({
      stdin: {
        contents: 'import { mountNavigation } from "./src/ui/js/navigation.ts"; mountNavigation(document, "/tours");',
        resolveDir: new URL("../", import.meta.url).pathname,
      },
      bundle: true,
      write: false,
      format: "iife",
      platform: "browser",
      target: "es2022",
    });
    const shellScript = required(outputFiles[0]).text;
    const shell = new JSDOM(html);
    const shellDocument = shell.window.document;
    for (const node of shellDocument.querySelectorAll<HTMLElement>("script, link")) node.remove();
    const inlined = shellDocument.createElement("style");
    inlined.textContent = `${tokensCss}\n${css}\n${evidenceCss}\n${shellCss.replace(/@import[^;]+;/, "")}`;
    shellDocument.head.append(inlined);
    const pageHtml = shell.serialize();
    shell.window.close();
    await page.route("https://tour.test/**", async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (url.pathname === "/api/system-work/session")
        return route.fulfill({ contentType: "application/json", body: JSON.stringify({ actor: { slug: "joe" } }) });
      if (url.pathname === "/api/tours/property-evidence/v1")
        return route.fulfill({
          json: {
            data: { schema: "tour-property-evidence.v1", facts: { county: { status: "reviewed", value: "Escambia" } } },
          },
        });
      if (!url.pathname.startsWith("/api/")) return route.fulfill({ contentType: "text/html", body: pageHtml });
      const response = await store.fetch(url.pathname + url.search, {
        headers: request.headers(),
        body: request.postData() || undefined,
      });
      await route.fulfill({
        status: response.status,
        contentType: "application/json",
        body: JSON.stringify(await response.json()),
      });
    });
    await page.goto("https://tour.test/tours");
    await page.evaluate((deal) => {
      history.replaceState(null, "", `/tours/route-editor.html?deal=${deal}`);
      Object.defineProperty(window, "parent", {
        value: { location: { origin: location.origin, pathname: "/deals", search: `?deal=${deal}` }, postMessage() {} },
      });
    }, fixtureDeal);
    await page.addScriptTag({ content: shellScript });
    await page.addScriptTag({ content: script });
    // Exercise the preserved catalog/cart component independently of its retired UI.
    await page.evaluate(() => {
      const discovery = document.querySelector<HTMLElement>(".discovery");
      if (!discovery) throw Error("Missing discovery panel");
      discovery.hidden = false;
    });
    await page.locator("#create-tour-panel").evaluate((node: HTMLDetailsElement) => {
      node.open = true;
    });
    for (const width of [375, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const layout = await touchLayout(page);
      assert.ok(layout.document <= width, `${width}px creation overflow`);
      assert.ok(
        layout.targets.every((target) => target.height >= 44 && target.width >= 44),
        `${width}px creation touch targets: ${JSON.stringify(layout.targets)}`,
      );
      // v2's phone More tab opens a modal sheet of every destination, closed by its own Close button.
      await page.getByRole("button", { name: "More", exact: true }).click();
      const sheet = page.getByRole("dialog", { name: "More destinations" });
      await sheet.waitFor();
      const navigation = await touchLayout(page);
      assert.ok(navigation.document <= width, `${width}px navigation overflow`);
      assert.ok(
        navigation.targets.every((target) => target.height >= 44 && target.width >= 44),
        `${width}px open navigation touch targets: ${JSON.stringify(navigation.targets.filter((target) => target.height < 44 || target.width < 44))}`,
      );
      await sheet.getByRole("button", { name: "Close", exact: true }).click();
      await sheet.waitFor({ state: "hidden" });
    }
    for (const [selector, value] of [
      ["#create-tour-name", "Synthetic Tour"],
      ["#create-dataset", "synthetic-v1"],
    ] as const)
      await page.locator(selector).fill(value);
    for (const role of ["start", "end"]) {
      await page.locator(`#${role}-latitude`).fill("30.5");
      await page.locator(`#${role}-longitude`).fill("-87.2");
      await page.locator(`#${role}-source`).fill(`fixture:${role}`);
    }
    await page.locator("#create-tour").click();
    await page.locator("#tour-panel").waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Find properties", exact: true }).click();
    await page.locator("#property-results button[data-property-id]").first().waitFor();
    for (const button of await page.locator("#property-results button[data-property-id]").all()) await button.click();
    await page.locator("#add-cart-stops").click();
    await page.locator(".composer-stop").first().waitFor();
    const firstStop = page.locator(`.composer-stop[data-property-id="${propA}"]`);
    await firstStop.getByRole("button", { name: "Down", exact: true }).focus();
    await page.keyboard.press("Enter");
    assert.equal(
      await page.evaluate(() => document.activeElement?.closest<HTMLElement>(".composer-stop")?.dataset.propertyId),
      propA,
    );
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Up");
    await page.keyboard.press("Space");
    assert.equal(
      await page.evaluate(() => document.activeElement?.closest<HTMLElement>(".composer-stop")?.dataset.propertyId),
      propA,
    );
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Down");
    // Sample the entrance itself: a computed 44px input can have fractional
    // bounds just below the touch floor while its ancestor is translating.
    for (const width of [375, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const undersized = await page.evaluate(() => {
        const undersized = [];
        const stops = document.querySelector("#route-stops");
        if (!stops) throw Error("Missing route stops");
        for (const frame of [0, 1, 17, 137.1, 211, 349, 549, 550]) {
          for (const animation of stops.getAnimations({ subtree: true })) {
            animation.pause();
            animation.currentTime = frame;
          }
          for (const el of document.querySelectorAll<HTMLElement>(".stop-fields input, .stop-fields select")) {
            const height = el.getBoundingClientRect().height;
            if (height < 44) undersized.push({ frame, field: el.dataset.field, height });
          }
        }
        return undersized;
      });
      assert.deepEqual(undersized, [], `${width}px animated touch targets`);
    }
    for (const width of [320, 375, 390, 768, 1024]) {
      await page.setViewportSize({ width, height: 900 });
      const layout = await touchLayout(page);
      assert.ok(layout.document <= layout.viewport, `${width}px document overflow: ${JSON.stringify(layout)}`);
      assert.ok(
        layout.rows.every((row) => row.scroll <= row.width),
        `${width}px stop overflow`,
      );
      assert.ok(
        layout.targets.every((target) => target.height >= controlFloor(width) && target.width >= controlFloor(width)),
        `${width}px touch targets: ${JSON.stringify(layout.targets.filter((target) => target.height < controlFloor(width) || target.width < controlFloor(width)))}`,
      );
    }
    await page.setViewportSize({ width: 375, height: 900 });
    await page.getByRole("button", { name: /Bay.*results/ }).click();
    assert.equal(
      await page.locator("#property-county").inputValue(),
      "Bay",
      "the last county is reachable inside the phone scroller",
    );
    await page.getByRole("button", { name: /Escambia.*results/ }).press("Enter");
    assert.equal(
      await page.locator("#property-county").inputValue(),
      "Escambia",
      "county keyboard activation remains available",
    );
    await page.locator(".property-fact").first().click();
    for (const width of [375, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const close = required(await page.locator(".property-dialog-close").boundingBox());
      assert.ok(close.width >= 44 && close.height >= 44, `${width}px evidence dialog close touch target`);
    }
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    assert.equal(
      await page.locator("#composer-badge").evaluate((el) => el.getAnimations({ subtree: true }).length),
      0,
      "V2: live status is a word and a border style, not a pulse",
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    const motion = await page.locator(".route-card").evaluate((el) => ({
      animations: el.getAnimations({ subtree: true }).length,
      opacity: getComputedStyle(el).opacity,
      text: el.textContent,
    }));
    assert.equal(motion.animations, 0);
    assert.equal(motion.opacity, "1");
    assert.match(motion.text, /Changes to review/);
  } finally {
    await browser.close();
  }
});

test("Dot Tour: default cart labels satisfy accepted membership and accept without edits", async () => {
  const store = domain(),
    normal = store.fetch;
  store.fetch = async (path, options) => {
    if (path === "/api/tours/route-accept") {
      const body = JSON.parse(required(options?.body));
      const route = required(
        [...store.tours.values()].flatMap((tour) => tour.routes).find((route) => route.id === body.route_version_id),
      );
      // Accepted membership guard at CARR 72bac3e9: alphanumeric, 1-3 characters.
      if (
        route.stops.some(
          (stop) => stop.stop_state === "active" && !/^[A-Za-z0-9]{1,3}$/.test(required(stop.route_label)),
        )
      )
        return response(null, 400);
    }
    return normal(path, options);
  };
  const { doc } = await open(store);
  await create(doc);
  await addCart(doc);
  await saveAndAccept(doc);
  assert.equal(required([...store.tours.values()][0]).routes[0].accepted, true);
  assert.deepEqual(
    store.calls.filter((call) => call.path === "/api/tours/route-stop").map((call) => call.body.route_label),
    ["1", "2"],
  );
});

test("Dot Tour: keyboard reorder keeps focus on the moved property at route boundaries", async () => {
  const store = domain(),
    { doc } = await open(store);
  await create(doc);
  await addCart(doc);
  const down = required(
    [...required(doc.querySelector(`[data-property-id="${propA}"] .stop-controls`)).children].find(
      (button) => button.textContent === "Down",
    ),
  );
  if (!(down instanceof required(doc.defaultView).HTMLButtonElement)) throw Error("Missing Down button");
  down.focus();
  down.click();
  assert.equal(
    required(required(doc.querySelector("#route-stops")).lastElementChild).getAttribute("data-property-id"),
    propA,
  );
  assert.equal(required(doc.activeElement).closest<HTMLElement>(".composer-stop")?.dataset.propertyId, propA);
  assert.equal(required(doc.activeElement).textContent, "Up");
  const focused = doc.activeElement;
  if (!(focused instanceof required(doc.defaultView).HTMLButtonElement))
    throw Error("Expected focus on the reorder button");
  assert.equal(focused.disabled, false);
  focused.click();
  assert.equal(
    required(required(doc.querySelector("#route-stops")).firstElementChild).getAttribute("data-property-id"),
    propA,
  );
  assert.equal(required(doc.activeElement).closest<HTMLElement>(".composer-stop")?.dataset.propertyId, propA);
  assert.equal(required(doc.activeElement).textContent, "Down");
});

test("Dot Tour: acceptance submits the digest of the reviewed stop set and handles refusal", async () => {
  const store = domain(),
    normal = store.fetch;
  const reviewedDigest = `sha256:${"b".repeat(64)}`;
  let acceptance: { acceptance_digest: string } | undefined;
  store.fetch = async (path, options) => {
    if (path === "/api/tours/route-accept") {
      acceptance = JSON.parse(required(options?.body));
      return response(null, 409);
    }
    const result = await normal(path, options);
    if (!path.startsWith("/api/tours/detail")) return result;
    // Only detail reads reach this branch, with the fixture's mutable route digest.
    const payload = (await result.json()) as { data?: { routes: [{ acceptance_digest: unknown }] } };
    if (payload.data) payload.data.routes[0].acceptance_digest = reviewedDigest;
    return { ...result, json: async () => payload };
  };
  const { doc } = await open(store);
  await create(doc);
  await addCart(doc);
  required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  required(doc.querySelector<HTMLElement>("#route-reviewed")).click();
  // A second operator appends a stop after the displayed two-stop review.
  const route = required([...store.tours.values()][0]).routes[0];
  route.stops.push({
    ...required(route.stops[0]),
    id: uuid(),
    property_id: uuid(),
    route_sequence: 3,
    route_label: "C",
  });
  required(doc.querySelector<HTMLButtonElement>("#accept-route")).click();
  await settle();
  assert.equal(required(acceptance).acceptance_digest, reviewedDigest);
  assert.equal(required(doc.querySelector("#route-stops")).children.length, 2);
  assert.match(required(doc.querySelector("#composer-state")).textContent, /changed.*refused.*Reload/i);
  assert.equal(required(doc.querySelector<HTMLButtonElement>("#accept-route")).disabled, true);
  assert.equal(route.accepted, false);
});

for (const label of ["Stop 1", "ABCD", "A_", "A B", ""])
  test(`Dot Tour: invalid membership label ${JSON.stringify(label)} cannot write a draft`, async () => {
    const store = domain(),
      { doc } = await open(store);
    await create(doc);
    await addCart(doc);
    fill(doc, `[data-property-id="${propA}"] [data-field="route_label"]`, label);
    required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
    await settle();
    assert.equal(store.calls.filter((call) => call.path === "/api/tours/route-stop").length, 0);
    assert.match(required(doc.querySelector("#composer-state")).textContent, /1–3 letters or numbers/);
  });
for (const missing of [undefined, "invalid"])
  test(`Dot Tour: missing or invalid reviewed digest ${missing} withholds acceptance`, async () => {
    const store = domain(),
      normal = store.fetch;
    store.fetch = async (path, options) => {
      const result = await normal(path, options);
      if (!path.startsWith("/api/tours/detail")) return result;
      // Only detail reads reach this branch, with the fixture's mutable route digest.
      const payload = (await result.json()) as { data?: { routes: [{ acceptance_digest: unknown }] } };
      if (payload.data) payload.data.routes[0].acceptance_digest = missing;
      return { ...result, json: async () => payload };
    };
    const { doc } = await open(store);
    await create(doc);
    await addCart(doc);
    required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
    await settle();
    assert.equal(required(doc.querySelector<HTMLInputElement>("#route-reviewed")).disabled, true);
    assert.equal(required(doc.querySelector<HTMLButtonElement>("#accept-route")).disabled, true);
    assert.match(required(doc.querySelector("#composer-state")).textContent, /digest unavailable/);
    required(doc.querySelector<HTMLButtonElement>("#accept-route")).click();
    await settle();
    assert.equal(store.calls.filter((call) => call.path === "/api/tours/route-accept").length, 0);
  });

test("library failure offers inline retry and clears it after recovery", async () => {
  const store = domain(),
    fetch = store.fetch;
  let fail = true;
  store.fetch = (path, options) =>
    path === "/api/tours/library" && fail ? Promise.resolve(response(null, 503)) : fetch(path, options);
  const { dom, doc } = await open(store);
  try {
    const retry = doc.querySelector<HTMLButtonElement>("#retry-library");
    assert.equal(retry?.hidden, false);
    fail = false;
    retry.click();
    await settle();
    assert.equal(retry.hidden, true);
    assert.match(required(doc.querySelector("#empty-copy")).textContent, /No tours yet/);
  } finally {
    dom.window.close();
  }
});

test("excluded stop keeps its state visible and folds optional editing details", async () => {
  const { dom, doc } = await open(domain());
  try {
    await create(doc);
    await addCart(doc);
    fill(doc, `#route-stops [data-property-id="${propA}"] [data-field="stop_state"]`, "excluded");
    const row = required(doc.querySelector(`#route-stops [data-property-id="${propA}"]`));
    const details = row.querySelector<HTMLDetailsElement>(".stop-edit-details");
    assert.ok(details);
    assert.equal(details.open, false);
    assert.equal(required(row.querySelector('[data-field="stop_state"]')).closest(".stop-edit-details"), null);
    assert.ok(details.querySelector('[data-field="dwell_minutes"]'));
    assert.equal(required(doc.querySelector<HTMLButtonElement>("#reload-composer")).hidden, true);
  } finally {
    dom.window.close();
  }
});

test("denied creation readback hides detail while retaining the session-bound creation request", async () => {
  const store = domain(),
    normal = store.fetch;
  store.fetch = async (path, options) =>
    path.startsWith("/api/tours/detail") ? response(null, 403) : normal(path, options);
  const { dom, doc } = await open(store);
  try {
    await create(doc);
    assert.equal(required(doc.querySelector<HTMLElement>("#tour-panel")).hidden, true);
    assert.match(required(doc.querySelector("#tour-recovery")).textContent, /Sign in/i);
    const retained = JSON.parse(required(dom.window.sessionStorage.getItem("doctorcre-tour-pending-v1")));
    assert.equal(
      retained.create.idempotency_key,
      required(store.calls.find((call) => call.path === "/api/tours/create")).body.idempotency_key,
    );
  } finally {
    dom.window.close();
  }
});

test("a changed Tour read keeps the guarded unsaved composer visible", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  try {
    await create(doc);
    await addCart(doc);
    const tour = required([...store.tours.values()][0]);
    tour.routes[0].id = uuid();
    required(doc.querySelector<HTMLButtonElement>(".tour-button")).click();
    await settle();
    assert.match(required(doc.querySelector("#status")).textContent, /Save or reconcile the displayed draft/);
    assert.equal(required(doc.querySelector<HTMLElement>("#tour-panel")).hidden, false);
  } finally {
    dom.window.close();
  }
});

function dragStop(dom: ComposerDom, doc: Document, source: string, target: string, ending = "pointerup") {
  const handle = doc.querySelector<HTMLButtonElement>(`[data-property-id="${source}"] [data-stop-drag]`);
  const hit = doc.querySelector(`#route-stops [data-property-id="${target}"]`);
  doc.elementFromPoint = () => hit;
  function pointer(type: string, node: EventTarget) {
    const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { pointerId: 1, button: 0, isPrimary: true, clientX: 20, clientY: 200 });
    node.dispatchEvent(event);
  }
  pointer("pointerdown", required(handle));
  pointer("pointermove", doc);
  pointer(ending, doc);
}
test("cancelled drag can restart and complete without a write", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  try {
    await create(doc);
    await addCart(doc);
    const before = store.calls.filter((call) => call.body).length;
    dragStop(dom, doc, propA, propB, "pointercancel");
    assert.deepEqual(
      [...doc.querySelectorAll<HTMLElement>("#route-stops > li")].map((row) => row.dataset.propertyId),
      [propA, propB],
    );
    dragStop(dom, doc, propA, propB);
    assert.deepEqual(
      [...doc.querySelectorAll<HTMLElement>("#route-stops > li")].map((row) => row.dataset.propertyId),
      [propB, propA],
    );
    assert.equal(store.calls.filter((call) => call.body).length, before);
  } finally {
    dom.window.close();
  }
});
for (const phase of ["idle", "dirty", "cancelled", "undo", "saving", "unknown", "reconciled", "reviewed"])
  test(`session retirement from ${phase} removes Tour edits and refuses writes`, async () => {
    const store = domain(),
      normalFetch = store.fetch;
    let release: (() => void) | undefined;
    store.fetch = async (path, options) => {
      const result = await normalFetch(path, options);
      if (phase === "saving" && path === "/api/tours/route-stop")
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      return result;
    };
    const { dom, doc } = await open(store);
    try {
      await create(doc);
      await addCart(doc);
      if (phase === "idle") await saveAndAccept(doc);
      if (phase === "saving") {
        required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
        await settle();
        assert.equal(typeof release, "function");
      }
      if (phase === "unknown") {
        store.fail("/api/tours/route-stop", "lost");
        required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
        await settle();
        assert.match(required(doc.querySelector("#composer-state")).textContent, /Outcome unknown/);
      }
      if (phase === "cancelled") dragStop(dom, doc, propA, propB, "pointercancel");
      if (phase === "undo") {
        dragStop(dom, doc, propA, propB);
        required(doc.querySelector<HTMLButtonElement>("#undo-route")).click();
      }
      if (phase === "reconciled") {
        store.fail("/api/tours/route-stop", "lost");
        required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
        await settle();
        assert.match(required(doc.querySelector("#composer-state")).textContent, /Outcome unknown/);
        required(doc.querySelector<HTMLButtonElement>("#reconcile-composer")).click();
        await settle();
        assert.equal(required(doc.querySelector<HTMLButtonElement>("#retry-composer")).hidden, false);
      }
      if (phase === "reviewed") {
        required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
        await settle();
        required(doc.querySelector<HTMLElement>("#route-reviewed")).click();
        assert.equal(required(doc.querySelector<HTMLButtonElement>("#accept-route")).disabled, false);
      }
      const before = store.calls.filter((call) => call.body).length;
      dom.window.dispatchEvent(new dom.window.Event("doctorcre-session-invalidated"));
      for (const id of ["save-composer", "retry-composer", "accept-route", "undo-route"])
        required(doc.querySelector<HTMLElement>(`#${id}`)).click();
      doc.dispatchEvent(new dom.window.Event("pointerup", { bubbles: true }));
      release?.();
      await settle();
      assert.equal(doc.querySelectorAll<HTMLButtonElement>("[data-stop-drag]").length, 0);
      assert.equal(required(doc.querySelector("#tour-name")).textContent, "");
      assert.match(required(doc.querySelector("#tour-recovery")).textContent, /Sign in/i);
      assert.equal(store.calls.filter((call) => call.body).length, before);
    } finally {
      dom.window.close();
    }
  });
for (const ending of ["pointerup", "pointercancel"])
  test(`drag ${ending} preserves identities and one undo restores order without a write`, async () => {
    const store = domain(),
      { dom, doc } = await open(store);
    await create(doc);
    await addCart(doc);
    const before = store.calls.filter((c) => c.body).length;
    dragStop(dom, doc, propA, propB, ending);
    assert.deepEqual(
      [...doc.querySelectorAll<HTMLElement>("#route-stops > li")].map((n) => n.dataset.propertyId),
      ending === "pointerup" ? [propB, propA] : [propA, propB],
    );
    assert.equal(store.calls.filter((c) => c.body).length, before);
    if (ending === "pointerup") {
      required(doc.querySelector<HTMLButtonElement>("#undo-route")).click();
      assert.deepEqual(
        [...doc.querySelectorAll<HTMLElement>("#route-stops > li")].map((n) => n.dataset.propertyId),
        [propA, propB],
      );
    }
    dom.window.close();
  });
test("drag retires on session invalidation and cannot change or save the old Tour", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  await addCart(doc);
  const handle = required(doc.querySelector<HTMLButtonElement>("[data-stop-drag]"));
  const start = new dom.window.Event("pointerdown", { bubbles: true });
  Object.assign(start, { pointerId: 1, button: 0, isPrimary: true });
  handle.dispatchEvent(start);
  const before = store.calls.filter((c) => c.body).length;
  dom.window.dispatchEvent(new dom.window.Event("doctorcre-session-invalidated"));
  doc.dispatchEvent(new dom.window.Event("pointerup", { bubbles: true }));
  assert.equal(doc.querySelectorAll<HTMLButtonElement>("[data-stop-drag]").length, 0);
  assert.equal(store.calls.filter((c) => c.body).length, before);
  dom.window.close();
});

test("drag and keyboard produce identical save mapping, review digest and acceptance", async () => {
  const store = domain(),
    { dom, doc } = await open(store);
  await create(doc);
  await addCart(doc);
  await saveAndAccept(doc);
  const order = () => [...doc.querySelectorAll<HTMLElement>("#route-stops > li")].map((n) => n.dataset.propertyId);
  required(doc.querySelector<HTMLButtonElement>(`[data-property-id="${propB}"] .stop-controls button`)).click();
  const keyboard = order();
  required(doc.querySelector<HTMLButtonElement>("#undo-route")).click();
  dragStop(dom, doc, propB, propA);
  assert.deepEqual(order(), keyboard);
  required(doc.querySelector<HTMLButtonElement>("#save-composer")).click();
  await settle();
  const draft = required([...store.tours.values()][0]).routes[0];
  assert.deepEqual(
    draft.stops.map((s) => s.property_id),
    keyboard,
  );
  assert.deepEqual(
    store.transitions.filter((t) => t.new_route_version_id === draft.id).map((t) => t.disposition),
    ["reordered", "reordered"],
  );
  required(doc.querySelector<HTMLElement>("#route-reviewed")).click();
  required(doc.querySelector<HTMLButtonElement>("#accept-route")).click();
  await settle();
  assert.equal(draft.accepted, true);
  assert.equal(
    required(store.calls.filter((c) => c.path === "/api/tours/route-accept").at(-1)).body.acceptance_digest,
    fixtureReviewDigest(draft),
  );
  dom.window.close();
});
test("fixed, held and excluded stops keep their slots and timing during flexible reorder", async () => {
  const { reorderFlexibleStops } = await import("../src/ui/tour-stop-drag.ts");
  const rows = ["a", "fixed", "held", "excluded", "b", "c"].map((property_id) => ({
    property_id,
    stop_state: ["held", "excluded"].includes(property_id) ? property_id : "active",
    locked_appointment: property_id === "fixed",
    appointment_start: "2030-01-02T10:00:00Z",
    dwell_minutes: 30,
    buffer_minutes: 10,
  }));
  const result = reorderFlexibleStops(rows, "a", "c");
  assert.deepEqual(
    result.map((r) => r.property_id),
    ["b", "fixed", "held", "excluded", "c", "a"],
  );
  for (let i = 1; i < 4; i++) assert.equal(result[i], rows[i]);
  assert.deepEqual(
    result.find((r) => r.property_id === "a"),
    rows[0],
  );
  for (const anchor of ["fixed", "held", "excluded"]) {
    assert.equal(reorderFlexibleStops(rows, anchor, "a"), rows);
    assert.equal(reorderFlexibleStops(rows, "a", anchor), rows);
  }
});

for (const ending of ["Escape", "outside", "unchanged", "lostcapture"])
  test(`drag cancellation covers Escape, outside drop, unchanged drop and lost capture: ${ending}`, async () => {
    const store = domain(),
      { dom, doc } = await open(store);
    await create(doc);
    await addCart(doc);
    const before = store.calls.filter((c) => c.body).length;
    const handle = required(doc.querySelector<HTMLButtonElement>("[data-stop-drag]"));
    const pointer = (type: string) => {
      const e = new dom.window.Event(type, { bubbles: true, cancelable: true });
      Object.assign(e, { pointerId: 1, isPrimary: true, button: 0, clientX: 20, clientY: 200 });
      return e;
    };
    handle.dispatchEvent(pointer("pointerdown"));
    doc.elementFromPoint = () => doc.querySelector(`[data-property-id="${ending === "unchanged" ? propA : propB}"]`);
    doc.dispatchEvent(pointer("pointermove"));
    if (ending === "Escape")
      doc.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    if (ending === "outside") doc.elementFromPoint = () => doc.body;
    if (ending === "lostcapture") handle.dispatchEvent(pointer("lostpointercapture"));
    doc.dispatchEvent(pointer("pointerup"));
    assert.deepEqual(
      [...doc.querySelectorAll<HTMLElement>("#route-stops > li")].map((n) => n.dataset.propertyId),
      [propA, propB],
    );
    assert.equal(store.calls.filter((c) => c.body).length, before);
    assert.equal(doc.querySelector<HTMLButtonElement>(".stop-dragging"), null);
    dom.window.close();
  });
