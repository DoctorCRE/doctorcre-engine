import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import {
  appendRouteStopSteps,
  bindComposerStep,
  type Composer,
  composerControlValue,
  createTourComposer,
  describeRouteRemovals,
  describeRouteStopChanges,
  localTime,
  type Plan,
  type Point,
  type RouteRow,
  recordComposerStep,
  routeRows,
  routeSnapshot,
  type Tour,
  validatedRouteRows,
  verifyComposerResult,
} from "../src/ui/tours/composer.ts";
import type { TourStop } from "../src/ui/tours/planner-client.ts";
import { required } from "./test-values.ts";

const markup = readFileSync(new URL("../tours/route-editor.html", import.meta.url), "utf8");
const TOUR_ID = "10000000-0000-4000-8000-000000000001";
const ROUTE_V1 = "20000000-0000-4000-8000-000000000001";
const ROUTE_V2 = "20000000-0000-4000-8000-000000000002";
const STOP_1 = "30000000-0000-4000-8000-000000000001";
const STOP_2 = "30000000-0000-4000-8000-000000000002";
const STOP_3 = "30000000-0000-4000-8000-000000000003";
const PROP_A = "40000000-0000-4000-8000-000000000001";
const PROP_B = "40000000-0000-4000-8000-000000000002";
const PROP_C = "40000000-0000-4000-8000-000000000003";
const RECEIPT_2 = "50000000-0000-4000-8000-000000000002";
const RECEIPT_3 = "50000000-0000-4000-8000-000000000003";
const RECEIPT_4 = "50000000-0000-4000-8000-000000000004";
const VALID_DIGEST = `sha256:${"a".repeat(64)}`;
const SESSION = `sha256:${"b".repeat(64)}`;
const START_POINT: Point = {
  latitude: 30.4213,
  longitude: -87.2169,
  position_role: "start",
  precision_class: "approximate",
  source_ref: "Downtown parking deck",
};
const END_POINT: Point = {
  latitude: 30.4518,
  longitude: -87.1852,
  position_role: "end",
  precision_class: "approximate",
  source_ref: "Airport terminal loop",
};

function makeStop(overrides: Partial<TourStop> = {}): TourStop {
  return {
    id: STOP_1,
    property_id: PROP_A,
    name: "Oak Clinic",
    address: "100 Oak St",
    route_sequence: 1,
    route_label: "1",
    stop_state: "active",
    dwell_minutes: 30,
    buffer_minutes: 10,
    locked_appointment: false,
    appointment_start: null,
    appointment_end: null,
    ...overrides,
  };
}

function makeRow(overrides: Partial<RouteRow> = {}): RouteRow {
  return {
    id: STOP_1,
    property_id: PROP_A,
    name: "Oak Clinic",
    address: "100 Oak St",
    route_sequence: 1,
    route_label: "1",
    stop_state: "active",
    dwell_minutes: 30,
    buffer_minutes: 10,
    locked_appointment: false,
    appointment_start: null,
    appointment_end: null,
    ...overrides,
  };
}

function makeTour(overrides: Partial<Tour> = {}): Tour {
  const stops = overrides.stops ?? [makeStop()];
  const routes = overrides.routes ?? [
    {
      id: ROUTE_V1,
      route_version: 1,
      accepted: false,
      acceptance_digest: VALID_DIGEST,
      stops,
    },
  ];
  return {
    id: TOUR_ID,
    name: "Synthetic Gulf Coast Tour",
    route_version: 1,
    route_version_id: routes[0]?.id ?? ROUTE_V1,
    route_version_state: routes[0]?.accepted ? "accepted" : "draft",
    accepted_route_version: routes.find((route) => route.accepted)?.route_version ?? 0,
    stops,
    routes,
    ...overrides,
  };
}

function createFixture(
  t: TestContext,
  options: {
    tour?: Tour | null;
    sessionBinding?: string;
    selectedIds?: string[];
    knownProperties?: Map<string, { name?: unknown; address?: unknown }>;
    routeEndpoints?: Map<string, { start: Point; end: Point }>;
    retainedComposer?: Composer | undefined;
    navigationBusy?: boolean;
    hasPendingCreate?: boolean;
    createBusy?: boolean;
    post?: (path: string, body: unknown, binding?: string) => Promise<Record<string, unknown>>;
    composerDetail?: (tourId: string) => Promise<Tour>;
    endpoint?: (role: string, prefix?: string) => Point;
  } = {},
) {
  const { window } = new JSDOM(markup, { url: "https://app.example.test/tours/route-editor.html" });
  t.after(() => window.close());
  const { document } = window;
  const $ = <E extends HTMLElement = HTMLElement>(selector: string) => required(document.querySelector<E>(selector));
  let tour: Tour | null = options.tour === undefined ? makeTour() : options.tour;
  let composer: Composer | null = null;
  let sessionBinding = options.sessionBinding ?? SESSION;
  let navigationBusy = options.navigationBusy ?? false;
  let hasPendingCreate = options.hasPendingCreate ?? false;
  let createBusy = options.createBusy ?? false;
  let selectedIds = [...(options.selectedIds ?? [])];
  const knownProperties = options.knownProperties ?? new Map();
  const routeEndpoints = options.routeEndpoints ?? new Map();
  let retainedComposer = options.retainedComposer;
  const persisted: (Composer | null)[] = [];
  const posts: { path: string; body: unknown; binding: string | undefined }[] = [];
  const propertyPanels: { stopCount: number }[] = [];
  let renderTourCalls = 0;
  let dragDestroyed = 0;
  let dragMounted = 0;
  let dragActive = false;
  let keyCounter = 0;

  const controller = createTourComposer({
    document,
    getComposer: () => composer,
    setComposer: (next) => {
      composer = next;
    },
    getTour: () => tour,
    setTour: (next) => {
      tour = next;
    },
    getSessionBinding: () => sessionBinding,
    isNavigationBusy: () => navigationBusy,
    hasPendingCreate: () => hasPendingCreate,
    isCreateBusy: () => createBusy,
    getSelectedIds: () => selectedIds,
    knownProperty: (propertyId) => knownProperties.get(propertyId) ?? null,
    routeEndpoints,
    readPendingComposer: () => retainedComposer,
    persistPending: () => {
      persisted.push(composer ? structuredClone(composer) : null);
    },
    endpoint:
      options.endpoint ??
      ((role, prefix = "") => {
        const latitude = $<HTMLInputElement>(`#${prefix}${role}-latitude`).value.trim();
        const longitude = $<HTMLInputElement>(`#${prefix}${role}-longitude`).value.trim();
        const source_ref = $<HTMLInputElement>(`#${prefix}${role}-source`).value.trim();
        if (!latitude || !longitude || !source_ref) throw new Error("point_invalid");
        return {
          latitude: Number(latitude),
          longitude: Number(longitude),
          position_role: role,
          precision_class: "approximate",
          source_ref,
        };
      }),
    uuid: () => `key-${++keyCounter}`,
    sha256: async (value) => `sha256:${createHash("sha256").update(value).digest("hex")}`,
    post: async (path, body, binding) => {
      posts.push({ path, body: structuredClone(body), binding });
      return options.post ? await options.post(path, body, binding) : {};
    },
    composerDetail: async (tourId) => {
      if (options.composerDetail) return options.composerDetail(tourId);
      if (!tour) throw new Error("missing_tour");
      return tour;
    },
    request: async () => ({}),
    renderTour: () => {
      renderTourCalls++;
    },
    mountPropertyPanel: ({ tour: panelTour }) => {
      propertyPanels.push({ stopCount: panelTour?.stops?.length ?? 0 });
    },
    mountStopDrag: () => {
      dragMounted++;
      return {
        destroy: () => {
          dragDestroyed++;
        },
        active: () => dragActive,
      };
    },
  });

  return {
    window,
    document,
    $,
    controller,
    getComposer: () => composer,
    setComposer: (next: Composer | null) => {
      composer = next;
    },
    getTour: () => tour,
    setTour: (next: Tour | null) => {
      tour = next;
    },
    setSessionBinding: (next: string) => {
      sessionBinding = next;
    },
    setNavigationBusy: (next: boolean) => {
      navigationBusy = next;
    },
    setHasPendingCreate: (next: boolean) => {
      hasPendingCreate = next;
    },
    setCreateBusy: (next: boolean) => {
      createBusy = next;
    },
    setSelectedIds: (next: string[]) => {
      selectedIds = [...next];
    },
    setRetainedComposer: (next: Composer | undefined) => {
      retainedComposer = next;
    },
    setDragActive: (next: boolean) => {
      dragActive = next;
    },
    persisted,
    posts,
    propertyPanels,
    routeEndpoints,
    get renderTourCalls() {
      return renderTourCalls;
    },
    get dragMounted() {
      return dragMounted;
    },
    get dragDestroyed() {
      return dragDestroyed;
    },
  };
}

test("routeRows filters invalid property IDs and normalizes defaults", () => {
  assert.deepEqual(routeRows(null), []);
  assert.deepEqual(routeRows(undefined), []);
  assert.deepEqual(routeRows({}), []);

  const rows = routeRows({
    stops: [
      makeStop({
        property_id: "not-a-uuid",
      }),
      makeStop({
        property_id: PROP_A,
        route_label: null,
        route_sequence: 3,
        stop_state: "",
        dwell_minutes: null,
        buffer_minutes: null,
        locked_appointment: false,
        appointment_start: "",
        appointment_end: undefined,
      }),
      makeStop({
        id: STOP_2,
        property_id: PROP_B,
        route_label: "B2",
        route_sequence: 2,
        stop_state: "held",
        dwell_minutes: 45,
        buffer_minutes: 15,
        locked_appointment: true,
        appointment_start: "2026-12-23T14:00:00.000Z",
        appointment_end: "2026-12-23T15:00:00.000Z",
      }),
    ],
  });

  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.route_label, "3");
  assert.equal(rows[0]?.stop_state, "active");
  assert.equal(rows[0]?.dwell_minutes, 0);
  assert.equal(rows[0]?.buffer_minutes, 0);
  assert.equal(rows[0]?.locked_appointment, false);
  assert.equal(rows[0]?.appointment_start, null);
  assert.equal(rows[0]?.appointment_end, null);

  assert.equal(rows[1]?.route_label, "B2");
  assert.equal(rows[1]?.stop_state, "held");
  assert.equal(rows[1]?.dwell_minutes, 45);
  assert.equal(rows[1]?.buffer_minutes, 15);
  assert.equal(rows[1]?.locked_appointment, true);
  assert.equal(rows[1]?.appointment_start, "2026-12-23T14:00:00.000Z");
  assert.equal(rows[1]?.appointment_end, "2026-12-23T15:00:00.000Z");
});

test("routeSnapshot reflects route version, prior version, routes, and stops", () => {
  const first = makeTour();
  const second = makeTour({ accepted_route_version: 2 });
  assert.equal(routeSnapshot(first), routeSnapshot(structuredClone(first)));
  assert.notEqual(routeSnapshot(first), routeSnapshot(second));
});

test("describeRouteStopChanges, describeRouteRemovals, and routeChanges report every change kind", (t) => {
  const stopChanges: string[] = [];
  describeRouteStopChanges(stopChanges, makeRow({ stop_state: "active" }), undefined, "Oak Clinic", 2);
  describeRouteStopChanges(stopChanges, makeRow({ stop_state: "held" }), undefined, "Pine Plaza", null);
  assert.deepEqual(stopChanges, ["Oak Clinic: added at 2", "Pine Plaza: added · held"]);

  const removalChanges: string[] = [];
  describeRouteRemovals(
    removalChanges,
    [makeRow({ property_id: PROP_A, name: "Oak Clinic" }), makeRow({ property_id: PROP_B, name: "" })],
    [makeRow({ property_id: PROP_C })],
  );
  assert.deepEqual(removalChanges, ["Oak Clinic: removed", "Saved property: removed"]);

  const acceptedStops = [
    makeStop({ id: STOP_1, property_id: PROP_A, name: "Oak Clinic", route_sequence: 1, route_label: "A1" }),
    makeStop({ id: STOP_2, property_id: PROP_B, name: "Pine Plaza", route_sequence: 2, route_label: "B1" }),
  ];
  const tour = makeTour({
    stops: acceptedStops,
    routes: [{ id: ROUTE_V1, route_version: 1, accepted: true, acceptance_digest: VALID_DIGEST, stops: acceptedStops }],
  });
  const known = new Map([[PROP_C, { name: "Cedar Medical", address: "300 Cedar Rd" }]]);
  const fx = createFixture(t, {
    tour,
    knownProperties: known,
    routeEndpoints: new Map([[TOUR_ID, { start: START_POINT, end: END_POINT }]]),
  });
  fx.controller.initComposer(tour);
  const comp = required(fx.getComposer());
  assert.deepEqual(fx.controller.routeChanges(), []);

  comp.rows = [
    makeRow({
      id: STOP_1,
      property_id: PROP_A,
      name: "Oak Clinic",
      stop_state: "held",
      route_label: "A1",
      dwell_minutes: 45,
    }),
    makeRow({
      property_id: PROP_C,
      name: "",
      stop_state: "active",
      route_label: "C1",
    }),
  ];
  fx.$<HTMLInputElement>("#edit-start-source").value = "Updated start garage";
  fx.$<HTMLInputElement>("#edit-end-latitude").value = "30.5000";

  assert.deepEqual(fx.controller.routeChanges(), [
    "Oak Clinic: active → held",
    "Oak Clinic: order 1 → off route",
    "Oak Clinic: route label changed",
    "Oak Clinic: timing changed",
    "Cedar Medical: added at 1",
    "Pine Plaza: removed",
    "Start endpoint changed",
    "End endpoint changed",
  ]);
});

test("initComposer handles panel defaults, retained-plan unknown recovery, and endpoints", (t) => {
  const draftTour = makeTour();
  const fx = createFixture(t, {
    tour: draftTour,
    routeEndpoints: new Map([[TOUR_ID, { start: START_POINT, end: END_POINT }]]),
  });
  fx.$<HTMLInputElement>("#route-reviewed").checked = true;
  fx.controller.initComposer(draftTour);

  const comp = required(fx.getComposer());
  assert.equal(comp.saved, true);
  assert.equal(comp.phase, "ready");
  assert.equal(comp.base, null);
  assert.equal(fx.$<HTMLDetailsElement>("#route-editing").open, true);
  assert.equal(fx.$<HTMLDetailsElement>("#internal-cheat-sheet").open, true);
  assert.equal(fx.$<HTMLDetailsElement>("#property-evidence-panel").open, true);
  assert.equal(fx.$<HTMLInputElement>("#route-reviewed").checked, false);
  assert.equal(fx.$<HTMLInputElement>("#edit-start-latitude").value, String(START_POINT.latitude));
  assert.equal(fx.$<HTMLInputElement>("#edit-end-source").value, END_POINT.source_ref);

  const acceptedTour = makeTour({
    route_version_state: "accepted",
    accepted_route_version: 1,
    routes: [{ id: ROUTE_V1, route_version: 1, accepted: true, acceptance_digest: VALID_DIGEST, stops: [makeStop()] }],
  });
  fx.$<HTMLDetailsElement>("#internal-cheat-sheet").open = false;
  fx.controller.initComposer(acceptedTour);
  assert.equal(required(fx.getComposer()).saved, false);
  assert.equal(required(fx.getComposer()).base?.id, ROUTE_V1);
  assert.equal(fx.$<HTMLDetailsElement>("#route-editing").open, false);
  assert.equal(fx.$<HTMLDetailsElement>("#internal-cheat-sheet").open, false);
  assert.equal(fx.$<HTMLDetailsElement>("#property-evidence-panel").open, false);

  const retainedPlan: Plan = {
    kind: "save",
    tourId: TOUR_ID,
    routeId: ROUTE_V2,
    index: 1,
    steps: [{ path: "/api/tours/route-stop", body: {}, resultField: "route_stop_id" }],
  };
  const retained: Composer = {
    ...required(fx.getComposer()),
    busy: true,
    phase: "ready",
    plan: retainedPlan,
    endpointDraft: {
      start: { latitude: "30.9", longitude: "-87.9", source: "Retained start" },
      end: { latitude: "30.8", longitude: "-87.8", source: "Retained end" },
    },
  };
  fx.setRetainedComposer(retained);
  fx.controller.initComposer(acceptedTour);

  const recovered = required(fx.getComposer());
  assert.equal(recovered.phase, "unknown");
  assert.equal(recovered.busy, false);
  assert.match(recovered.message, /Outcome unknown after reload/);
  assert.equal(fx.$<HTMLDetailsElement>("#route-editing").open, true);
  assert.equal(fx.$<HTMLInputElement>("#edit-start-source").value, "Retained start");
  assert.equal(fx.$<HTMLInputElement>("#edit-end-latitude").value, "30.8");
});

test("editableComposer enforces all lock conditions and addCartStops/moveComposerStop respect them", (t) => {
  const emptyDraft = makeTour({
    stops: [],
    routes: [{ id: ROUTE_V1, route_version: 1, accepted: false, acceptance_digest: VALID_DIGEST, stops: [] }],
  });
  const known = new Map([
    [PROP_A, { name: "Oak Clinic", address: "100 Oak St" }],
    [PROP_B, { name: "Pine Plaza", address: "200 Pine Ave" }],
  ]);
  const fx = createFixture(t, { tour: emptyDraft, selectedIds: [PROP_A, PROP_B], knownProperties: known });
  assert.equal(Boolean(fx.controller.editableComposer()), false);

  fx.controller.initComposer(emptyDraft);
  assert.equal(Boolean(fx.controller.editableComposer()), true);

  fx.setNavigationBusy(true);
  assert.equal(Boolean(fx.controller.editableComposer()), false);
  fx.setNavigationBusy(false);

  fx.setHasPendingCreate(true);
  assert.equal(Boolean(fx.controller.editableComposer()), false);
  fx.setHasPendingCreate(false);

  fx.setCreateBusy(true);
  assert.equal(Boolean(fx.controller.editableComposer()), false);
  fx.setCreateBusy(false);

  const comp = required(fx.getComposer());
  comp.busy = true;
  assert.equal(Boolean(fx.controller.editableComposer()), false);
  comp.busy = false;

  comp.saved = true;
  assert.equal(Boolean(fx.controller.editableComposer()), false);
  comp.saved = false;

  comp.phase = "unknown";
  assert.equal(Boolean(fx.controller.editableComposer()), false);
  comp.phase = "ready";

  comp.plan = { kind: "save", tourId: TOUR_ID, routeId: ROUTE_V1, steps: [], index: 0 };
  assert.equal(Boolean(fx.controller.editableComposer()), false);
  comp.plan = null;

  fx.controller.addCartStops();
  assert.equal(comp.rows.length, 2);
  assert.equal(comp.dirty, true);
  assert.equal(comp.rows[0]?.dwell_minutes, 30);
  assert.equal(comp.rows[0]?.buffer_minutes, 10);
  assert.equal(comp.rows[0]?.access_coordinate_status, "unknown");
  assert.equal(comp.undo?.rows.length, 0);

  fx.controller.addCartStops();
  assert.equal(comp.message, "All cart properties are already in this route.");

  fx.controller.moveComposerStop(PROP_B, PROP_A);
  assert.deepEqual(
    comp.rows.map((row) => row.property_id),
    [PROP_B, PROP_A],
  );
  assert.equal(fx.propertyPanels.length > 0, true);
  assert.equal(fx.dragMounted > 0, true);
});

test("localTime and composerControlValue convert browser inputs accurately", (t) => {
  const { window } = new JSDOM(markup);
  t.after(() => window.close());
  assert.equal(localTime(""), "");
  assert.equal(localTime(null), "");
  assert.equal(localTime("not-a-date"), "");
  assert.match(localTime("2026-12-23T15:30:00.000Z"), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);

  const checkbox = window.document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = true;
  assert.equal(composerControlValue("checkbox", checkbox), true);

  const num = window.document.createElement("input");
  num.type = "number";
  num.value = "";
  assert.equal(Number.isNaN(composerControlValue("number", num)), true);
  num.value = "45";
  assert.equal(composerControlValue("number", num), 45);

  const dt = window.document.createElement("input");
  dt.type = "datetime-local";
  dt.value = "";
  assert.equal(composerControlValue("datetime-local", dt), null);
  dt.value = "2026-12-23T10:15";
  assert.equal(typeof composerControlValue("datetime-local", dt), "string");

  const textInput = window.document.createElement("input");
  textInput.value = "A1";
  assert.equal(composerControlValue("text", textInput), "A1");
});

test("renderComposer locks accepted fixed appointments, folds inactive stops, and updates summary buttons", (t) => {
  const lockedStop = makeStop({
    id: STOP_1,
    property_id: PROP_A,
    name: "Oak Clinic",
    route_sequence: 1,
    route_label: "A1",
    locked_appointment: true,
    appointment_start: "2026-12-23T14:00:00.000Z",
    appointment_end: "2026-12-23T14:30:00.000Z",
  });
  const heldStop = makeStop({
    id: STOP_2,
    property_id: PROP_B,
    name: "Pine Plaza",
    route_sequence: null,
    route_label: null,
    stop_state: "held",
  });
  const tour = makeTour({
    stops: [lockedStop, heldStop],
    routes: [
      {
        id: ROUTE_V1,
        route_version: 1,
        accepted: true,
        acceptance_digest: VALID_DIGEST,
        stops: [lockedStop, heldStop],
      },
    ],
  });
  const fx = createFixture(t, { tour });
  fx.controller.initComposer(tour);
  fx.controller.renderComposer();

  const lockedDwell = fx.$<HTMLInputElement>(`[data-property-id="${PROP_A}"] [data-field="dwell_minutes"]`);
  const lockedLabel = fx.$<HTMLInputElement>(`[data-property-id="${PROP_A}"] [data-field="route_label"]`);
  assert.equal(lockedDwell.disabled, true);
  assert.equal(lockedLabel.disabled, false);

  const heldItem = fx.$(`[data-property-id="${PROP_B}"]`);
  const heldDetails = heldItem.querySelector("details.stop-edit-details");
  assert.ok(heldDetails);
  assert.equal(fx.$<HTMLInputElement>(`[data-property-id="${PROP_B}"] [data-field="route_label"]`).disabled, true);
  assert.equal(fx.$("#composer-badge").textContent, "Accepted");
  assert.equal(fx.$<HTMLButtonElement>("#save-composer").disabled, true);

  lockedLabel.value = "A9";
  lockedLabel.dispatchEvent(new fx.window.Event("input"));
  assert.equal(required(fx.getComposer()).dirty, true);
  assert.equal(fx.$("#composer-badge").textContent, "Unsaved");
  assert.equal(fx.$<HTMLButtonElement>("#save-composer").disabled, false);
  assert.equal(fx.$<HTMLButtonElement>("#undo-route").hidden, false);
});

test("validatedRouteRows validates labels, durations, appointments, active count, and fixed order", () => {
  const valid = validatedRouteRows({
    rows: [
      makeRow({
        property_id: PROP_A,
        route_label: " A1 ",
        locked_appointment: true,
        appointment_start: "2026-12-23T14:00:00.000Z",
        appointment_end: "2026-12-23T14:30:00.000Z",
      }),
      makeRow({ property_id: PROP_B, stop_state: "held", route_label: "IGNORED" }),
      makeRow({
        property_id: PROP_C,
        route_label: "B2",
        locked_appointment: true,
        appointment_start: "2026-12-23T15:00:00.000Z",
        appointment_end: "2026-12-23T15:30:00.000Z",
      }),
    ],
  });
  assert.deepEqual(
    valid.map((row) => [row.route_sequence, row.route_label]),
    [
      [1, "A1"],
      [null, null],
      [2, "B2"],
    ],
  );

  assert.throws(() => validatedRouteRows({ rows: [makeRow({ route_label: "TOOLONG" })] }), /unique route label of 1–3/);
  assert.throws(
    () =>
      validatedRouteRows({
        rows: [
          makeRow({ property_id: PROP_A, route_label: "A1" }),
          makeRow({ property_id: PROP_B, route_label: "A1" }),
        ],
      }),
    /unique route label/,
  );
  assert.throws(() => validatedRouteRows({ rows: [makeRow({ dwell_minutes: -1 })] }), /whole minutes from 0 to 1440/);
  assert.throws(
    () => validatedRouteRows({ rows: [makeRow({ buffer_minutes: 1441 })] }),
    /whole minutes from 0 to 1440/,
  );
  assert.throws(() => validatedRouteRows({ rows: [makeRow({ dwell_minutes: 12.5 })] }), /whole minutes from 0 to 1440/);
  assert.throws(
    () =>
      validatedRouteRows({ rows: [makeRow({ appointment_start: "2026-12-23T14:00:00.000Z", appointment_end: null })] }),
    /Each appointment needs a start and end/,
  );
  assert.throws(
    () =>
      validatedRouteRows({
        rows: [
          makeRow({
            appointment_start: "2026-12-23T15:00:00.000Z",
            appointment_end: "2026-12-23T14:00:00.000Z",
          }),
        ],
      }),
    /Each appointment needs a start and end/,
  );
  assert.throws(
    () => validatedRouteRows({ rows: [makeRow({ locked_appointment: true, appointment_start: null })] }),
    /fixed appointment needs a time window/,
  );
  assert.throws(
    () =>
      validatedRouteRows({
        rows: [
          makeRow({
            stop_state: "held",
            locked_appointment: true,
            appointment_start: "2026-12-23T14:00:00.000Z",
            appointment_end: "2026-12-23T14:30:00.000Z",
          }),
        ],
      }),
    /fixed appointment must stay active/,
  );
  assert.throws(
    () => validatedRouteRows({ rows: [makeRow({ stop_state: "excluded" })] }),
    /Keep at least one active stop/,
  );
  assert.throws(
    () =>
      validatedRouteRows({
        rows: [
          makeRow({
            property_id: PROP_A,
            route_label: "1",
            locked_appointment: true,
            appointment_start: "2026-12-23T16:00:00.000Z",
            appointment_end: "2026-12-23T16:30:00.000Z",
          }),
          makeRow({
            property_id: PROP_B,
            route_label: "2",
            locked_appointment: true,
            appointment_start: "2026-12-23T15:00:00.000Z",
            appointment_end: "2026-12-23T15:30:00.000Z",
          }),
        ],
      }),
    /preserve the order of fixed appointments/,
  );
});

test("appendRouteStopSteps, bindComposerStep, recordComposerStep, and verifyComposerResult wire step transitions", () => {
  let idNum = 0;
  const plan: Plan = { kind: "save", tourId: TOUR_ID, routeId: null, steps: [], index: 0 };
  const base = {
    id: ROUTE_V1,
    route_version: 1,
    accepted: true,
    stops: [
      makeRow({ id: STOP_1, property_id: PROP_A, route_sequence: 1 }),
      makeRow({ id: STOP_2, property_id: PROP_B, route_sequence: 2 }),
    ],
  };

  appendRouteStopSteps(
    plan,
    base,
    makeRow({ property_id: PROP_A, route_sequence: 2 }),
    VALID_DIGEST,
    () => `k${++idNum}`,
  );
  appendRouteStopSteps(
    plan,
    base,
    makeRow({ property_id: PROP_B, stop_state: "held", route_sequence: null }),
    VALID_DIGEST,
    () => `k${++idNum}`,
  );
  appendRouteStopSteps(
    plan,
    base,
    makeRow({ property_id: PROP_C, route_sequence: 1 }),
    VALID_DIGEST,
    () => `k${++idNum}`,
  );

  assert.equal(plan.steps.length, 6);
  assert.equal(plan.steps[1]?.body.disposition, "reordered");
  assert.equal(plan.steps[1]?.body.old_route_stop_id, STOP_1);
  assert.equal(plan.steps[3]?.body.disposition, "held");
  assert.equal(plan.steps[5]?.body.disposition, "added");
  assert.equal(plan.steps[5]?.body.old_route_version_id, null);

  const endpoints = new Map<string, { start: Point; end: Point }>();
  const draftStep = {
    path: "/api/tours/route-draft",
    body: { start_point: START_POINT, end_point: END_POINT },
    resultField: "route_version_id",
  };
  recordComposerStep(plan, draftStep, { route_version_id: ROUTE_V2 }, endpoints);
  assert.equal(plan.routeId, ROUTE_V2);
  assert.deepEqual(endpoints.get(TOUR_ID), { start: START_POINT, end: END_POINT });
  assert.throws(
    () => recordComposerStep(plan, draftStep, { route_version_id: "bad-id" }, endpoints),
    /outcome_unknown/,
  );

  const stopStep = required(plan.steps[0]);
  const transitionStep = required(plan.steps[1]);
  bindComposerStep(plan, stopStep);
  assert.equal(stopStep.body.route_version_id, ROUTE_V2);
  recordComposerStep(plan, stopStep, { route_stop_id: STOP_3 }, endpoints);
  bindComposerStep(plan, transitionStep);
  assert.equal(transitionStep.body.new_route_version_id, ROUTE_V2);
  assert.equal(transitionStep.body.new_route_stop_id, STOP_3);

  const singleStepPlan: Plan = {
    kind: "save",
    tourId: TOUR_ID,
    routeId: ROUTE_V2,
    index: 1,
    steps: [{ path: "/api/tours/route-stop", body: {}, resultField: "route_stop_id", result: STOP_3 }],
  };
  verifyComposerResult(singleStepPlan, makeTour({ route_version_id: ROUTE_V2, stops: [makeStop({ id: STOP_3 })] }));
  assert.throws(
    () =>
      verifyComposerResult(singleStepPlan, makeTour({ route_version_id: ROUTE_V1, stops: [makeStop({ id: STOP_3 })] })),
    /outcome_unknown/,
  );
  assert.throws(
    () =>
      verifyComposerResult(singleStepPlan, makeTour({ route_version_id: ROUTE_V2, stops: [makeStop({ id: STOP_1 })] })),
    /outcome_unknown/,
  );
});

test("saveComposer builds new version plan, recovers partial failure with same idempotency keys, and verifies readback", async (t) => {
  const acceptedStop = makeStop({ id: STOP_1, property_id: PROP_A, route_sequence: 1, route_label: "1" });
  const initialTour = makeTour({
    stops: [acceptedStop],
    routes: [
      { id: ROUTE_V1, route_version: 1, accepted: true, acceptance_digest: VALID_DIGEST, stops: [acceptedStop] },
    ],
  });
  let postAttempt = 0;
  let failSecondStep = true;
  const savedStop = makeStop({ id: RECEIPT_2, property_id: PROP_A, route_sequence: 1, route_label: "A1" });
  const updatedTour = makeTour({
    route_version: 2,
    route_version_id: ROUTE_V2,
    route_version_state: "draft",
    accepted_route_version: 1,
    stops: [savedStop],
    routes: [
      { id: ROUTE_V2, route_version: 2, accepted: false, acceptance_digest: VALID_DIGEST, stops: [savedStop] },
      { id: ROUTE_V1, route_version: 1, accepted: true, acceptance_digest: VALID_DIGEST, stops: [acceptedStop] },
    ],
  });

  const fx = createFixture(t, {
    tour: initialTour,
    routeEndpoints: new Map([[TOUR_ID, { start: START_POINT, end: END_POINT }]]),
    post: async (path) => {
      postAttempt++;
      if (path === "/api/tours/route-draft") return { route_version_id: ROUTE_V2 };
      if (path === "/api/tours/route-stop") {
        if (failSecondStep) {
          failSecondStep = false;
          throw new Error("network_drop");
        }
        return { route_stop_id: RECEIPT_2 };
      }
      if (path === "/api/tours/route-stop-transition") return { route_stop_transition_id: RECEIPT_3 };
      throw new Error(`Unexpected path ${path}`);
    },
    composerDetail: async () => updatedTour,
  });

  fx.controller.initComposer(initialTour);
  const comp = required(fx.getComposer());
  fx.controller.rememberEdit();
  required(comp.rows[0]).route_label = "A1";

  await fx.controller.saveComposer();

  assert.equal(postAttempt, 2);
  assert.equal(comp.phase, "unknown");
  assert.equal(comp.plan?.index, 1);
  assert.equal(comp.plan?.routeId, ROUTE_V2);
  const failedKey = comp.plan?.steps[1]?.body.idempotency_key;
  assert.equal(typeof failedKey, "string");

  await fx.controller.runComposerPlan(comp);

  assert.equal(postAttempt, 4);
  assert.equal(fx.posts[1]?.path, "/api/tours/route-stop");
  assert.equal(fx.posts[2]?.path, "/api/tours/route-stop");
  const readKey = (body: unknown) =>
    typeof body === "object" && body !== null ? Reflect.get(body, "idempotency_key") : undefined;
  assert.equal(readKey(fx.posts[1]?.body), readKey(fx.posts[2]?.body));
  assert.equal(comp.plan, null);
  assert.equal(comp.phase, "ready");
  assert.equal(comp.dirty, false);
  assert.equal(comp.saved, true);
  assert.equal(comp.routeId, ROUTE_V2);
  assert.equal(fx.getTour()?.route_version_id, ROUTE_V2);
  assert.equal(fx.renderTourCalls, 1);
});

test("saveComposer opens endpoint editor on point_invalid and runComposerPlan classifies stale, refused, and session changes", async (t) => {
  const acceptedTour = makeTour({
    routes: [{ id: ROUTE_V1, route_version: 1, accepted: true, acceptance_digest: VALID_DIGEST, stops: [makeStop()] }],
  });
  let postError: Error & { status?: number; writeRefusal?: boolean } = Object.assign(new Error("conflict"), {
    status: 409,
    writeRefusal: true,
  });
  const fx = createFixture(t, {
    tour: acceptedTour,
    post: async () => {
      throw postError;
    },
  });
  fx.controller.initComposer(acceptedTour);
  const comp = required(fx.getComposer());
  fx.controller.rememberEdit();

  await fx.controller.saveComposer();
  assert.equal(fx.$<HTMLDetailsElement>("#route-endpoint-editor").open, true);
  assert.match(comp.message, /Enter route endpoints/);

  fx.$<HTMLInputElement>("#edit-start-latitude").value = "30.4";
  fx.$<HTMLInputElement>("#edit-start-longitude").value = "-87.2";
  fx.$<HTMLInputElement>("#edit-start-source").value = "Start ref";
  fx.$<HTMLInputElement>("#edit-end-latitude").value = "30.5";
  fx.$<HTMLInputElement>("#edit-end-longitude").value = "-87.1";
  fx.$<HTMLInputElement>("#edit-end-source").value = "End ref";

  await fx.controller.saveComposer();
  assert.equal(comp.phase, "stale");
  assert.match(comp.message, /Saved route changed/);

  postError = Object.assign(new Error("invalid"), { status: 422, writeRefusal: true });
  await fx.controller.runComposerPlan(comp);
  assert.equal(comp.phase, "refused");
  assert.match(comp.message, /Write refused/);

  fx.setSessionBinding(`sha256:${"c".repeat(64)}`);
  await fx.controller.runComposerPlan(comp);
  assert.equal(comp.plan, null);
  assert.equal(comp.phase, "session-changed");
});

test("acceptComposer enforces review preconditions and completes acceptance with verified readback", async (t) => {
  const draftTour = makeTour();
  const acceptedTour = makeTour({
    route_version_state: "accepted",
    accepted_route_version: 1,
    routes: [{ id: ROUTE_V1, route_version: 1, accepted: true, acceptance_digest: VALID_DIGEST, stops: [makeStop()] }],
  });
  const fx = createFixture(t, {
    tour: draftTour,
    post: async (path) => {
      assert.equal(path, "/api/tours/route-accept");
      return { route_version_acceptance_id: RECEIPT_4 };
    },
    composerDetail: async () => acceptedTour,
  });
  fx.controller.initComposer(draftTour);

  await fx.controller.acceptComposer();
  assert.equal(fx.posts.length, 0);

  fx.$<HTMLInputElement>("#route-reviewed").checked = true;
  const comp = required(fx.getComposer());
  comp.reviewDigest = "invalid-digest";
  fx.controller.renderComposerSummary();
  assert.match(fx.$("#composer-state").textContent ?? "", /Route review digest unavailable/);
  assert.equal(fx.$<HTMLButtonElement>("#accept-route").disabled, true);
  assert.equal(fx.$<HTMLButtonElement>("#reload-composer").hidden, false);
  await fx.controller.acceptComposer();
  assert.equal(fx.posts.length, 0);

  comp.reviewDigest = VALID_DIGEST;
  await fx.controller.acceptComposer();
  assert.equal(fx.posts.length, 1);
  assert.deepEqual(fx.posts[0]?.body, {
    route_version_id: ROUTE_V1,
    expected_prior_route_version: 0,
    acceptance_digest: VALID_DIGEST,
    idempotency_key: "key-1",
  });
  assert.equal(fx.posts[0]?.binding, SESSION);
  assert.equal(fx.$<HTMLInputElement>("#route-reviewed").checked, false);
  assert.equal(required(fx.getComposer()).saved, false);
  assert.equal(required(fx.getComposer()).message, "Route accepted. Later edits create a new version.");
  assert.equal(fx.renderTourCalls, 1);
});
