import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import type { PresentationDraft } from "../../shared/presentation-wire.ts";
import { planningFor, planTour } from "../../shared/tour-plan.ts";
import type { TourItineraryProjection } from "../../shared/tours.ts";
import {
  type EditableTourPlanSummary,
  localFallbackProjection,
  mountPresentationTourEditor,
} from "../src/ui/presentation/tour-editor.ts";
import { renderTourMap } from "../src/ui/presentation/tour-map.ts";
import { renderTourPreview } from "../src/ui/presentation/tour-preview.ts";
import { createPresentationWorkspace } from "../src/ui/presentation/workspace.ts";

const deal = crypto.randomUUID();
const propA = crypto.randomUUID();
const propB = crypto.randomUUID();
const candA = crypto.randomUUID();
const candB = crypto.randomUUID();
const candC = crypto.randomUUID();
const stop1 = crypto.randomUUID();
const stop2 = crypto.randomUUID();
const stop3 = crypto.randomUUID();

function sampleDraft(): PresentationDraft {
  return {
    revision: 1,
    properties: [
      { id: propA, address: "100 Example Plaza", name: "Example Plaza" },
      { id: propB, address: "200 Sample Park", name: "Sample Park" },
    ],
    presentation: {
      candidates: {
        [candA]: {
          id: candA,
          source: { kind: "partner", rowKey: "a", attestation: "Broker entry" },
          identity: { address: { street: "100 Example Plaza", city: "Austin", region: "TX" }, suite: "100" },
          propertyId: propA,
          offering: "lease",
          facts: {},
          locator: {
            point: [-97.7431, 30.2672],
            precision: "reviewed_destination",
            source: { kind: "partner", rowKey: "la", attestation: "Entrance checked" },
          },
          media: [],
        },
        [candB]: {
          id: candB,
          source: { kind: "partner", rowKey: "b", attestation: "Broker entry" },
          identity: { address: { street: "200 Sample Park", city: "Austin", region: "TX" } },
          propertyId: propB,
          offering: "lease",
          facts: {},
          locator: {
            point: [-97.7429, 30.2895],
            precision: "reviewed_destination",
            source: { kind: "partner", rowKey: "lb", attestation: "Entrance checked" },
          },
          media: [],
        },
        [candC]: {
          id: candC,
          source: { kind: "partner", rowKey: "c", attestation: "Broker entry" },
          identity: { address: { street: "300 Demo Blvd", city: "Austin", region: "TX" } },
          offering: "sale",
          facts: {},
          media: [],
        },
      },
      websiteOrder: [candA, candB, candC],
      brand: { kind: "practice" },
    },
  };
}

function sampleProjection(overrides: Partial<TourItineraryProjection> = {}): TourItineraryProjection {
  return {
    schema_version: 1,
    date: "2030-05-01",
    time_zone: "America/Chicago",
    source_plan: null,
    buffer_minutes: 10,
    can_finalize: true,
    issues: [],
    suggested_order: [1, 2, 3],
    route_binding_key: "bind-123",
    route_status: "road",
    route_provider: "osrm",
    route_retrieved_at: "2030-05-01T14:00:00.000Z",
    route_map_data_version: "osm-2030-04",
    stops: [
      {
        stop_id: stop1,
        candidate_id: candA,
        property_id: propA,
        position: 1,
        label: "100 Example Plaza, Suite 100",
        address: "100 Example Plaza, Austin, TX",
        suite: "100",
        appointment_local: "09:00",
        scheduled_start_local: "09:00",
        scheduled_end_local: "09:30",
        visit_minutes: 30,
        opens_at: null,
        closes_at: null,
        access_note: null,
        destination_state: "reviewed",
        destination_point: [-97.7431, 30.2672],
        directions_url: "https://www.google.com/maps/search/?api=1&query=100+Example+Plaza",
        fingerprint: "fp-1",
      },
      {
        stop_id: stop2,
        candidate_id: candB,
        property_id: propB,
        position: 2,
        label: "200 Sample Park",
        address: "200 Sample Park, Austin, TX",
        suite: null,
        appointment_local: "09:50",
        scheduled_start_local: "09:50",
        scheduled_end_local: "10:20",
        visit_minutes: 30,
        opens_at: "09:45",
        closes_at: "10:30",
        access_note: null,
        destination_state: "reviewed",
        destination_point: [-97.7429, 30.2895],
        directions_url: "https://www.google.com/maps/search/?api=1&query=200+Sample+Park",
        fingerprint: "fp-2",
      },
      {
        stop_id: stop3,
        candidate_id: candA,
        property_id: propA,
        position: 3,
        label: "100 Example Plaza, Suite 100",
        address: "100 Example Plaza, Austin, TX",
        suite: "100",
        appointment_local: "10:40",
        scheduled_start_local: "10:40",
        scheduled_end_local: "11:10",
        visit_minutes: 30,
        opens_at: null,
        closes_at: null,
        access_note: null,
        destination_state: "reviewed",
        destination_point: [-97.7431, 30.2672],
        directions_url: "https://www.google.com/maps/search/?api=1&query=100+Example+Plaza",
        fingerprint: "fp-3",
      },
    ],
    legs: [
      {
        from_stop_id: stop1,
        to_stop_id: stop2,
        from_position: 1,
        to_position: 2,
        status: "road",
        source: "road",
        minutes: 8,
        buffer_minutes: 10,
        distance_meters: 3600,
        duration_seconds: 430,
        label: "8 min driving (2.2 mi · osrm)",
      },
      {
        from_stop_id: stop2,
        to_stop_id: stop3,
        from_position: 2,
        to_position: 3,
        status: "road",
        source: "road",
        minutes: 9,
        buffer_minutes: 10,
        distance_meters: 4250,
        duration_seconds: 510,
        label: "9 min driving (2.6 mi · osrm)",
      },
    ],
    map: {
      mode: "mapped",
      bounds: { west: -97.75, south: 30.26, east: -97.73, north: 30.3 },
      pins: [
        {
          stop_id: stop1,
          candidate_id: candA,
          position: 1,
          label: "100 Example Plaza, Suite 100",
          address: "100 Example Plaza, Austin, TX",
          destination_state: "reviewed",
          point: [-97.7431, 30.2672],
        },
        {
          stop_id: stop2,
          candidate_id: candB,
          position: 2,
          label: "200 Sample Park",
          address: "200 Sample Park, Austin, TX",
          destination_state: "reviewed",
          point: [-97.7429, 30.2895],
        },
        {
          stop_id: stop3,
          candidate_id: candA,
          position: 3,
          label: "100 Example Plaza, Suite 100",
          address: "100 Example Plaza, Austin, TX",
          destination_state: "reviewed",
          point: [-97.7431, 30.2672],
        },
      ],
      route_geometry: [
        [-97.7431, 30.2672],
        [-97.743, 30.279],
        [-97.7429, 30.2895],
        [-97.7431, 30.2672],
      ],
      route_status: "road",
      provider: "osrm",
      map_data_version: "osm-2030-04",
      retrieved_at: "2030-05-01T14:00:00.000Z",
      basemap: {
        kind: "tigerweb_transportation",
        attribution: "U.S. Census Bureau TIGERweb Transportation",
        export_url: "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer/export",
      },
    },
    map_sheet: "2030-05-01",
    client_itinerary: "2030-05-01",
    ...overrides,
  };
}

test("tour preview renders 3 synthetic stops, road geometry, leg statuses, and labeled no-pin fallback", () => {
  const { window } = new JSDOM();
  const doc = window.document;

  const preview = renderTourPreview(doc, sampleProjection());
  assert.equal(preview.querySelector('[data-route-geometry="road"]') !== null, true);
  assert.equal(preview.querySelectorAll("[data-map-pin]").length, 3);
  assert.equal(preview.querySelectorAll('[data-leg-status="road"]').length, 2);
  // Central time omits zone label per design-principles rule 10
  assert.doesNotMatch(preview.textContent ?? "", /America\/Chicago|Central/i);

  // Non-Central time zone names its zone
  const eastern = renderTourPreview(doc, sampleProjection({ time_zone: "America/New_York" }));
  assert.match(eastern.textContent ?? "", /America\/New York/);

  // Map without verified destinations renders labeled no-pin fallback and zero pins/paths
  const fallback = renderTourMap(doc, {
    mode: "no_pin_fallback",
    bounds: null,
    pins: [
      {
        stop_id: stop1,
        candidate_id: candC,
        position: 1,
        label: "300 Demo Blvd",
        address: "300 Demo Blvd, Austin, TX",
        destination_state: "pending",
        point: null,
        reason: "Unverified destination",
      },
    ],
    route_geometry: null,
    route_status: "missing_coordinates",
    basemap: {
      kind: "tigerweb_transportation",
      attribution: "U.S. Census Bureau TIGERweb Transportation",
      export_url: null,
    },
  });
  assert.equal(fallback.getAttribute("data-map-mode"), "no_pin_fallback");
  assert.equal(fallback.querySelector('[data-route-geometry="road"]'), null);
  assert.equal(fallback.querySelectorAll("[data-map-pin]").length, 0);
  assert.match(fallback.textContent ?? "", /no verified stop destinations/i);
  assert.match(fallback.textContent ?? "", /300 Demo Blvd/);

  // Unavailable provider, manual minutes, and reordered status badges render distinctly
  const baseProjection = sampleProjection();
  const [firstLeg, secondLeg] = baseProjection.legs;
  assert.ok(firstLeg && secondLeg);
  const statuses = renderTourPreview(
    doc,
    sampleProjection({
      route_status: "provider_unavailable",
      legs: [
        {
          ...firstLeg,
          status: "manual",
          source: "manual",
          minutes: 14,
          label: "14 min (manual)",
        },
        {
          ...secondLeg,
          status: "provider_unavailable",
          source: "straight_line_fallback",
          minutes: 11,
          label: "Road route unavailable (11 min straight-line estimate)",
        },
      ],
      map: { ...baseProjection.map, route_geometry: null, route_status: "provider_unavailable" },
    }),
  );
  assert.equal(statuses.querySelector('[data-route-geometry="road"]'), null);
  assert.equal(statuses.querySelectorAll('[data-leg-status="manual"]').length, 1);
  assert.equal(statuses.querySelectorAll('[data-leg-status="provider_unavailable"]').length, 1);
  assert.doesNotMatch(
    statuses.querySelector('[data-leg-status="provider_unavailable"]')?.textContent ?? "",
    /driving/i,
  );
});

test("tour editor stages stops, supports repeat property occurrences, clears manual override on reorder, and starts from an existing editable plan without live writes", async () => {
  const { window } = new JSDOM();
  let current = sampleDraft();
  const savedOps: unknown[] = [];
  const workspace = createPresentationWorkspace(deal, async (url, options) => {
    assert.equal(url, `/api/engine/deals/${deal}/presentation`);
    if (options?.method !== "POST") return Response.json(current);
    const body = JSON.parse(String(options.body));
    savedOps.push(body);
    if (body.command === "applyPresentationEdits") {
      for (const op of body.operations) {
        if (op.op === "setTour")
          current = {
            ...current,
            revision: current.revision + 1,
            presentation: { ...current.presentation, tour: op.tour },
          };
      }
    }
    return Response.json({ revision: current.revision, presentation: current.presentation });
  });
  await workspace.load();

  const existingPlanId = crypto.randomUUID();
  const existingPlans: EditableTourPlanSummary[] = [
    {
      id: existingPlanId,
      revision: 4,
      planned_on: "2030-07-10",
      planned_start_time: "09:00",
      stops: [
        {
          position: 1,
          property_id: propA,
          address: "100 Example Plaza",
          name: "Example Plaza",
          planned_start_time: "09:00",
        },
        {
          position: 2,
          property_id: propB,
          address: "200 Sample Park",
          name: "Sample Park",
          planned_start_time: "10:00",
        },
      ],
    },
  ];

  const host = window.document.createElement("div");
  const prepareCalls: number[] = [];
  const editor = mountPresentationTourEditor(host, {
    workspace,
    existingPlans,
    async prepareTour({ tour, options }) {
      prepareCalls.push(tour.stops.length);
      return sampleProjection({
        date: "date" in tour.target ? tour.target.date : "2030-07-10",
        time_zone: "timeZone" in tour.target ? tour.target.timeZone : "America/Chicago",
        source_plan:
          "planId" in tour.target ? { plan_id: tour.target.planId, base_revision: tour.target.baseRevision } : null,
        buffer_minutes: options.buffer_minutes ?? 10,
        route_status: tour.stops.length < 2 ? "none" : "road",
        stops: tour.stops.map((stop, index) => ({
          stop_id: stop.id,
          candidate_id: stop.candidateId,
          property_id: current.presentation.candidates[stop.candidateId]?.propertyId ?? null,
          position: index + 1,
          label: stop.destination.state === "reviewed" ? stop.destination.address : "Pending stop",
          address: stop.destination.state === "reviewed" ? stop.destination.address : "Pending stop",
          suite: null,
          appointment_local: stop.appointmentLocal ?? null,
          scheduled_start_local: stop.appointmentLocal ?? "09:00",
          scheduled_end_local: "09:30",
          visit_minutes: stop.visitMinutes ?? 30,
          opens_at: options.stops?.[String(index + 1)]?.opens_at ?? null,
          closes_at: options.stops?.[String(index + 1)]?.closes_at ?? null,
          access_note: null,
          destination_state: stop.destination.state,
          destination_point: stop.destination.state === "reviewed" ? stop.destination.point : null,
          directions_url: null,
          fingerprint: `fp-${index + 1}`,
        })),
      });
    },
  });

  // Start from existing editable plan
  const planSelect = host.querySelector<HTMLSelectElement>('[name="sourcePlan"]');
  assert.ok(planSelect);
  planSelect.value = existingPlanId;
  planSelect.dispatchEvent(new window.Event("change"));
  assert.equal(host.querySelectorAll("[data-tour-stop-row]").length, 2);

  // Add repeat occurrence of candA -> 3 stops with distinct stop IDs
  const addA = host.querySelector<HTMLButtonElement>(`[data-add-candidate="${candA}"]`);
  assert.ok(addA);
  addA.click();
  const stopRows = [...host.querySelectorAll<HTMLElement>("[data-tour-stop-row]")];
  assert.equal(stopRows.length, 3);
  const stopIds = stopRows.map((row) => row.dataset.tourStopRow);
  assert.equal(new Set(stopIds).size, 3);

  // Enter manual travel minutes on stop 3, then reorder stop 1 down -> stop 3's predecessor changed so manual override clears and route marks reordered
  const manualInput = host.querySelector<HTMLInputElement>('[data-stop-travel="3"]');
  assert.ok(manualInput);
  manualInput.value = "18";
  manualInput.dispatchEvent(new window.Event("input"));

  const moveDown = stopRows[0]?.querySelector<HTMLButtonElement>("[data-move-down]");
  assert.ok(moveDown);
  moveDown.click();
  assert.equal(host.querySelector<HTMLInputElement>('[data-stop-travel="3"]')?.value ?? "", "");
  assert.equal(host.querySelector('[data-route-status="reordered"]') !== null, true);

  // Save staged tour -> only writes to /presentation draft, never touches /tours
  await editor.saveTourDraft();
  assert.equal(savedOps.length, 1);
  assert.equal(current.presentation.tour?.stops.length, 3);
  assert.deepEqual(current.presentation.tour?.target, { planId: existingPlanId, baseRevision: 4 });

  // Refresh route updates live preview with road route and suggested order is only applied on click
  await editor.refreshRoute();
  assert.equal(prepareCalls.length, 1);
  assert.equal(host.querySelector('[data-route-status="road"]') !== null, true);

  // Explicit Apply suggested order reorders only on click and marks route reordered
  const orderBefore = [...host.querySelectorAll<HTMLElement>("[data-tour-stop-row]")].map((n) => n.dataset.tourStopRow);
  const previewWithSuggestion = renderTourPreview(window.document, sampleProjection({ suggested_order: [2, 1, 3] }), {
    onApplySuggestedOrder(order) {
      assert.deepEqual(order, [2, 1, 3]);
    },
  });
  const applySuggested = previewWithSuggestion.querySelector<HTMLButtonElement>("[data-apply-suggested]");
  assert.ok(applySuggested);
  applySuggested.click();
  assert.deepEqual(
    [...host.querySelectorAll<HTMLElement>("[data-tour-stop-row]")].map((n) => n.dataset.tourStopRow),
    orderBefore,
  );
  workspace.close();
});

test("tour editor discards in-flight route responses after reorder or parameter edits and rebuilds preview on Apply suggested order", async () => {
  const { window } = new JSDOM();
  const current = sampleDraft();
  const workspace = createPresentationWorkspace(deal, async () => Response.json(current));
  await workspace.load();

  type PrepareInput = Parameters<Parameters<typeof mountPresentationTourEditor>[1]["prepareTour"]>[0];
  const pendingRequests: {
    input: PrepareInput;
    resolve: (projection: TourItineraryProjection) => void;
  }[] = [];

  const buildProjectionFor = (
    input: PrepareInput,
    suggestedOrder: number[] = input.tour.stops.map((_, index) => index + 1),
  ): TourItineraryProjection => {
    const stops = input.tour.stops.map((stop, index) => ({
      stop_id: stop.id,
      candidate_id: stop.candidateId,
      property_id: current.presentation.candidates[stop.candidateId]?.propertyId ?? null,
      position: index + 1,
      label: stop.destination.state === "reviewed" ? stop.destination.address : "Pending stop",
      address: stop.destination.state === "reviewed" ? stop.destination.address : "Pending stop",
      suite: null,
      appointment_local: stop.appointmentLocal ?? null,
      scheduled_start_local: stop.appointmentLocal ?? "09:00",
      scheduled_end_local: "09:30",
      visit_minutes: stop.visitMinutes ?? 30,
      opens_at: null,
      closes_at: null,
      access_note: null,
      destination_state: stop.destination.state,
      destination_point: stop.destination.state === "reviewed" ? stop.destination.point : null,
      directions_url: null,
      fingerprint: `fp-${stop.id}-${index + 1}`,
    }));
    const [firstStop, secondStop] = stops;
    assert.ok(firstStop && secondStop);
    return sampleProjection({
      buffer_minutes: input.options.buffer_minutes ?? 10,
      suggested_order: suggestedOrder,
      route_status: "road",
      stops,
      legs: [
        {
          from_stop_id: firstStop.stop_id,
          to_stop_id: secondStop.stop_id,
          from_position: 1,
          to_position: 2,
          status: "road",
          source: "road",
          minutes: 8,
          buffer_minutes: input.options.buffer_minutes ?? 10,
          distance_meters: 3600,
          duration_seconds: 430,
          label: "8 min driving (2.2 mi · osrm)",
        },
      ],
      map: {
        ...sampleProjection().map,
        pins: stops.map((stop) => ({
          stop_id: stop.stop_id,
          candidate_id: stop.candidate_id,
          position: stop.position,
          label: stop.label,
          address: stop.address,
          destination_state: stop.destination_state,
          point: stop.destination_point,
        })),
        route_status: "road",
      },
    });
  };

  const host = window.document.createElement("div");
  mountPresentationTourEditor(host, {
    workspace,
    prepareTour(input) {
      return new Promise<TourItineraryProjection>((resolve) => {
        pendingRequests.push({ input, resolve });
      });
    },
  });

  const addA = host.querySelector<HTMLButtonElement>(`[data-add-candidate="${candA}"]`);
  const addB = host.querySelector<HTMLButtonElement>(`[data-add-candidate="${candB}"]`);
  assert.ok(addA && addB);
  addA.click();
  addB.click();

  const editorStopIds = () =>
    [...host.querySelectorAll<HTMLElement>("[data-tour-stop-row]")].map((row) => row.dataset.tourStopRow);
  const previewStopIds = () =>
    [...host.querySelectorAll<HTMLElement>(".ptour-preview [data-stop-id]")].map((card) => card.dataset.stopId);

  const initialIds = editorStopIds();
  assert.equal(initialIds.length, 2);
  const [idA, idB] = initialIds;
  assert.ok(idA && idB);

  const refreshBtn = host.querySelector<HTMLButtonElement>("[data-refresh-route]");
  assert.ok(refreshBtn);
  refreshBtn.click();
  assert.equal(pendingRequests.length, 1);
  assert.equal(refreshBtn.disabled, true);

  const moveDownFirst = host.querySelector<HTMLButtonElement>("[data-tour-stop-row] [data-move-down]");
  assert.ok(moveDownFirst);
  moveDownFirst.click();
  assert.deepEqual(editorStopIds(), [idB, idA]);
  assert.deepEqual(previewStopIds(), [idB, idA]);
  assert.equal(refreshBtn.disabled, false);

  const staleRequest = pendingRequests.shift();
  assert.ok(staleRequest);
  staleRequest.resolve(buildProjectionFor(staleRequest.input));
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.deepEqual(editorStopIds(), [idB, idA]);
  assert.deepEqual(previewStopIds(), [idB, idA]);
  assert.equal(host.querySelector('[data-route-status="reordered"]') !== null, true);
  assert.equal(host.querySelector('[data-route-status="road"]'), null);
  assert.equal(host.querySelector('[data-route-geometry="road"]'), null);
  assert.doesNotMatch(host.querySelector(".ptour-preview")?.textContent ?? "", /driving/i);
  assert.notEqual(host.querySelector(".ptour-status-line")?.textContent, "Tour preview updated.");

  refreshBtn.click();
  assert.equal(pendingRequests.length, 1);
  const bufferInput = host.querySelector<HTMLInputElement>('[name="bufferMinutes"]');
  assert.ok(bufferInput);
  bufferInput.value = "15";
  bufferInput.dispatchEvent(new window.Event("input"));
  assert.equal(refreshBtn.disabled, false);

  const staleBufferRequest = pendingRequests.shift();
  assert.ok(staleBufferRequest);
  staleBufferRequest.resolve(buildProjectionFor(staleBufferRequest.input));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(host.querySelector('[data-route-status="road"]'), null);

  refreshBtn.click();
  assert.equal(pendingRequests.length, 1);
  const activeRequest = pendingRequests.shift();
  assert.ok(activeRequest);
  activeRequest.resolve(buildProjectionFor(activeRequest.input, [2, 1]));
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(host.querySelector('[data-route-status="road"]') !== null, true);
  assert.deepEqual(previewStopIds(), [idB, idA]);
  const applyButton = host.querySelector<HTMLButtonElement>("[data-apply-suggested]");
  assert.ok(applyButton);

  applyButton.click();
  assert.deepEqual(editorStopIds(), [idA, idB]);
  assert.deepEqual(previewStopIds(), [idA, idB]);
  assert.equal(host.querySelector('[data-route-status="reordered"]') !== null, true);
  assert.equal(host.querySelector('[data-route-geometry="road"]'), null);
  assert.equal(host.querySelector("[data-apply-suggested]"), null);
  assert.doesNotMatch(host.querySelector(".ptour-preview")?.textContent ?? "", /9:00 AM|9:30 AM|driving/i);

  applyButton.click();
  assert.deepEqual(editorStopIds(), [idA, idB]);
  assert.deepEqual(previewStopIds(), [idA, idB]);

  workspace.close();
});

test("tour editor keeps road preview intact when saving after setting an appointment time and receiving a Zod-ordered response", async () => {
  const { window } = new JSDOM();
  let current = sampleDraft();
  const workspace = createPresentationWorkspace(deal, async (_url, options) => {
    if (options?.method !== "POST") return Response.json(current);
    const body = JSON.parse(String(options.body));
    if (body.command === "applyPresentationEdits") {
      for (const op of body.operations) {
        if (op.op === "setTour") {
          const zodOrderedStops = op.tour.stops.map(
            (stop: NonNullable<PresentationDraft["presentation"]["tour"]>["stops"][number]) => ({
              id: stop.id,
              candidateId: stop.candidateId,
              ...(stop.appointmentLocal !== undefined ? { appointmentLocal: stop.appointmentLocal } : {}),
              ...(stop.visitMinutes !== undefined ? { visitMinutes: stop.visitMinutes } : {}),
              destination: stop.destination,
            }),
          );
          current = {
            ...current,
            revision: current.revision + 1,
            presentation: {
              ...current.presentation,
              tour: { target: op.tour.target, stops: zodOrderedStops },
            },
          };
        }
      }
    }
    return Response.json({ revision: current.revision, presentation: current.presentation });
  });
  await workspace.load();

  const host = window.document.createElement("div");
  const editor = mountPresentationTourEditor(host, {
    workspace,
    async prepareTour({ tour, options }) {
      const stops = tour.stops.map((stop, index) => ({
        stop_id: stop.id,
        candidate_id: stop.candidateId,
        property_id: current.presentation.candidates[stop.candidateId]?.propertyId ?? null,
        position: index + 1,
        label: stop.destination.state === "reviewed" ? stop.destination.address : "Pending stop",
        address: stop.destination.state === "reviewed" ? stop.destination.address : "Pending stop",
        suite: null,
        appointment_local: stop.appointmentLocal ?? null,
        scheduled_start_local: stop.appointmentLocal ?? "09:00",
        scheduled_end_local: "09:30",
        visit_minutes: stop.visitMinutes ?? 30,
        opens_at: null,
        closes_at: null,
        access_note: null,
        destination_state: stop.destination.state,
        destination_point: stop.destination.state === "reviewed" ? stop.destination.point : null,
        directions_url: null,
        fingerprint: `fp-${stop.id}-${index + 1}`,
      }));
      const [firstStop, secondStop] = stops;
      assert.ok(firstStop && secondStop);
      return sampleProjection({
        buffer_minutes: options.buffer_minutes ?? 10,
        suggested_order: [1, 2],
        route_status: "road",
        stops,
        legs: [
          {
            from_stop_id: firstStop.stop_id,
            to_stop_id: secondStop.stop_id,
            from_position: 1,
            to_position: 2,
            status: "road",
            source: "road",
            minutes: 8,
            buffer_minutes: options.buffer_minutes ?? 10,
            distance_meters: 3600,
            duration_seconds: 430,
            label: "8 min driving (2.2 mi · osrm)",
          },
        ],
        map: {
          ...sampleProjection().map,
          pins: stops.map((stop) => ({
            stop_id: stop.stop_id,
            candidate_id: stop.candidate_id,
            position: stop.position,
            label: stop.label,
            address: stop.address,
            destination_state: stop.destination_state,
            point: stop.destination_point,
          })),
          route_status: "road",
        },
      });
    },
  });

  const addA = host.querySelector<HTMLButtonElement>(`[data-add-candidate="${candA}"]`);
  const addB = host.querySelector<HTMLButtonElement>(`[data-add-candidate="${candB}"]`);
  assert.ok(addA && addB);
  addA.click();
  addB.click();

  const timeInput = host.querySelector<HTMLInputElement>('[data-stop-time="1"]');
  assert.ok(timeInput);
  timeInput.value = "09:30";
  timeInput.dispatchEvent(new window.Event("input"));

  await editor.refreshRoute();
  assert.equal(host.querySelector('[data-route-status="road"]') !== null, true);
  assert.equal(host.querySelector('[data-route-geometry="road"]') !== null, true);

  await editor.saveTourDraft();

  assert.equal(host.querySelector('[data-route-status="road"]') !== null, true);
  assert.equal(host.querySelector('[data-route-geometry="road"]') !== null, true);
  assert.equal(host.querySelector('[data-route-status="reordered"]'), null);
  assert.doesNotMatch(host.querySelector(".ptour-preview")?.textContent ?? "", /Route needs refresh after reorder/);
  assert.match(host.querySelector(".ptour-preview")?.textContent ?? "", /8 min driving/);

  const savedTour = current.presentation.tour;
  assert.ok(savedTour);
  current = {
    ...current,
    revision: current.revision + 1,
    presentation: {
      ...current.presentation,
      tour: { ...savedTour, stops: [...savedTour.stops].reverse() },
    },
  };
  await workspace.load();
  assert.equal(host.querySelector('[data-route-status="reordered"]') !== null, true);
  assert.match(host.querySelector(".ptour-preview")?.textContent ?? "", /Route needs refresh after reorder/);

  workspace.close();
});

test("localFallbackProjection schedules unappointed stops after prior visits and flags access-window conflicts", () => {
  const draft = sampleDraft();
  const projection = localFallbackProjection(
    {
      target: { date: "2030-05-01", timeZone: "America/Chicago" },
      stops: [
        {
          id: stop1,
          candidateId: candA,
          appointmentLocal: "09:00",
          visitMinutes: 30,
          destination: { state: "pending" },
        },
        {
          id: stop2,
          candidateId: candB,
          visitMinutes: 30,
          destination: { state: "pending" },
        },
      ],
    },
    { buffer_minutes: 10, stops: { "2": { closes_at: "09:20" } } },
    draft.presentation.candidates,
    [],
    "missing_coordinates",
  );

  const expected = planTour(
    planningFor(
      {
        planned_on: "2030-05-01",
        planned_start_time: null,
        stops: [
          {
            stop_id: stop1,
            position: 1,
            property_id: propA,
            name: "Suite 100",
            address: "100 Example Plaza, Austin, TX",
            planned_start_time: "09:00",
            duration_minutes: 30,
            latitude: null,
            longitude: null,
          },
          {
            stop_id: stop2,
            position: 2,
            property_id: propB,
            name: null,
            address: "200 Sample Park, Austin, TX",
            planned_start_time: null,
            duration_minutes: 30,
            latitude: null,
            longitude: null,
          },
        ],
      },
      { buffer_minutes: 10, stops: { "2": { closes_at: "09:20" } } },
    ),
  );

  assert.equal(projection.can_finalize, false);
  assert.equal(projection.can_finalize, expected.can_finalize);
  assert.deepEqual(projection.issues, expected.issues);
  assert.equal(projection.stops[1]?.scheduled_start_local, "09:40");
  assert.equal(projection.stops[1]?.scheduled_end_local, "10:10");
  assert.equal(projection.issues[0]?.kind, "access");
  assert.equal(projection.issues[0]?.from, null);
  assert.equal(projection.issues[0]?.to, 2);
});

test("presentation-tour.css uses only 4px-grid --space-* tokens and zero raw colors or gradients", async () => {
  const css = (await readFile(new URL("../css/presentation-tour.css", import.meta.url), "utf8")).replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
  assert.doesNotMatch(css, /#[\da-f]{3,8}\b|\b(?:rgb|hsl|oklch)a?\(/i);
  assert.doesNotMatch(css, /gradient\(/i);
  for (const [, property, value] of css.matchAll(/(?:^|[;{])\s*([\w-]+)\s*:\s*([^;{}]+)/gm)) {
    if (!property || !value) continue;
    if (/^(?:padding|margin|gap|row-gap|column-gap)(?:-[\w-]+)?$/.test(property)) {
      assert.doesNotMatch(value, /\b[1-9]\d*(?:\.\d+)?(?:px|rem|em)\b/, `Off-grid spacing in ${property}: ${value}`);
    }
  }
});
