import type { Candidate, Presentation, PresentationDraft, Stop } from "../../../../shared/presentation-wire.ts";
import {
  clearChangedLegOverrides,
  evaluateTourPlan,
  type PlanningStop,
  planningFor,
} from "../../../../shared/tour-plan.ts";
import type { TourItineraryProjection, TourPlanningOptions, TourStopPlanning } from "../../../../shared/tours.ts";
import { dom } from "../dom.ts";
import { computeTourMapBounds } from "./tour-map.ts";
import { renderTourPreview } from "./tour-preview.ts";
import type { PresentationWorkspace } from "./workspace.ts";

export type EditableTourPlanSummary = {
  id: string;
  revision: number;
  planned_on: string;
  planned_start_time: string | null;
  stops: {
    position: number;
    property_id: string;
    address: string;
    name: string | null;
    planned_start_time: string | null;
  }[];
};

type PreparePresentationTourFn = (input: {
  tour: NonNullable<Presentation["tour"]>;
  options: TourPlanningOptions;
  candidates: Presentation["candidates"];
}) => Promise<TourItineraryProjection>;

type MountPresentationTourEditorOptions = {
  workspace: PresentationWorkspace;
  prepareTour: PreparePresentationTourFn;
  existingPlans?: readonly EditableTourPlanSummary[] | undefined;
  defaultDate?: string | undefined;
};

const TIME_ZONES = [
  ["America/Chicago", "Central (America/Chicago)"],
  ["America/New_York", "Eastern (America/New_York)"],
  ["America/Denver", "Mountain (America/Denver)"],
  ["America/Los_Angeles", "Pacific (America/Los_Angeles)"],
] as const;

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, entry]: [string, unknown]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]: [string, unknown]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function candidateLabel(candidate: Candidate): string {
  const { street } = candidate.identity.address;
  return candidate.identity.suite ? `${street}, Suite ${candidate.identity.suite}` : street;
}

function candidateAddress(candidate: Candidate): string {
  const { street, city, region, postalCode } = candidate.identity.address;
  const locality = [city, region].filter(Boolean).join(", ");
  const tail = [locality, postalCode].filter(Boolean).join(" ");
  return [street, tail].filter(Boolean).join(", ");
}

function defaultDestinationFor(candidate: Candidate): Stop["destination"] {
  if (candidate.locator?.precision === "reviewed_destination") {
    return {
      state: "reviewed",
      point: candidate.locator.point,
      address: candidateAddress(candidate),
      source: candidate.locator.source,
    };
  }
  return { state: "pending" };
}

function buildFallbackLeg(
  from: TourItineraryProjection["stops"][number],
  stop: TourItineraryProjection["stops"][number],
  manual: number | undefined,
  estimatedMinutes: number | null,
  buffer: number,
  status: TourItineraryProjection["route_status"],
): TourItineraryProjection["legs"][number] {
  const base = {
    from_stop_id: from.stop_id,
    to_stop_id: stop.stop_id,
    from_position: from.position,
    to_position: stop.position,
    buffer_minutes: buffer,
    distance_meters: null,
    duration_seconds: null,
  };
  if (manual !== undefined) {
    return { ...base, status: "manual", source: "manual", minutes: manual, label: `${manual} min (manual)` };
  }
  if (from.destination_state !== "reviewed" || stop.destination_state !== "reviewed") {
    return {
      ...base,
      status: "missing_coordinates",
      source: "unavailable",
      minutes: null,
      label: "Travel time unavailable (unverified destination)",
    };
  }
  const legStatus = status === "reordered" ? "reordered" : "provider_unavailable";
  const prefix = legStatus === "reordered" ? "Route needs refresh after reorder" : "Road route unavailable";
  return {
    ...base,
    status: legStatus,
    source: estimatedMinutes !== null ? "straight_line_fallback" : "unavailable",
    minutes: estimatedMinutes,
    label: estimatedMinutes !== null ? `${prefix} (${estimatedMinutes} min straight-line estimate)` : prefix,
  };
}

export function localFallbackProjection(
  tour: NonNullable<Presentation["tour"]>,
  options: TourPlanningOptions,
  candidates: Presentation["candidates"],
  existingPlans: readonly EditableTourPlanSummary[],
  status: TourItineraryProjection["route_status"],
): TourItineraryProjection {
  const sourcePlan =
    "planId" in tour.target ? { plan_id: tour.target.planId, base_revision: tour.target.baseRevision } : null;
  const planMatch = sourcePlan ? existingPlans.find((plan) => plan.id === sourcePlan.plan_id) : undefined;
  const date = "date" in tour.target ? tour.target.date : (planMatch?.planned_on ?? "");
  const timeZone = "timeZone" in tour.target ? tour.target.timeZone : "America/Chicago";
  const resolved = tour.stops.map((stop, index) => {
    const candidate = candidates[stop.candidateId];
    const reviewed = stop.destination.state === "reviewed" ? stop.destination : null;
    const label = candidate ? candidateLabel(candidate) : "Staged property";
    const address = reviewed ? reviewed.address : candidate ? candidateAddress(candidate) : label;
    const planningStop: PlanningStop = {
      stop_id: stop.id,
      position: index + 1,
      property_id: candidate?.propertyId ?? stop.candidateId,
      name: candidate?.identity.suite ? `Suite ${candidate.identity.suite}` : null,
      address,
      planned_start_time: stop.appointmentLocal ?? null,
      ...(stop.visitMinutes !== undefined ? { duration_minutes: stop.visitMinutes } : {}),
      latitude: reviewed ? reviewed.point[1] : null,
      longitude: reviewed ? reviewed.point[0] : null,
    };
    return { stop, candidate, reviewed, label, address, planningStop };
  });
  const evaluated = evaluateTourPlan(
    planningFor(
      {
        planned_on: date,
        planned_start_time: planMatch?.planned_start_time ?? null,
        stops: resolved.map((item) => item.planningStop),
      },
      options,
    ),
  );
  const buffer = evaluated.planning.buffer_minutes;
  const stops = resolved.map(({ stop, candidate, reviewed, label, address }, index) => {
    const stopOpt = options.stops?.[String(index + 1)];
    const visit = evaluated.visits[index];
    const planningRow = evaluated.planning.stops[index];
    return {
      stop_id: stop.id,
      candidate_id: stop.candidateId,
      property_id: candidate?.propertyId ?? null,
      position: index + 1,
      label,
      address,
      suite: candidate?.identity.suite ?? null,
      appointment_local: stop.appointmentLocal ?? null,
      scheduled_start_local: visit?.scheduledStartLocal ?? null,
      scheduled_end_local: visit?.scheduledEndLocal ?? null,
      visit_minutes: visit?.visitMinutes ?? stop.visitMinutes ?? 30,
      opens_at: stopOpt?.opens_at ?? null,
      closes_at: stopOpt?.closes_at ?? null,
      access_note: stopOpt?.access_note ?? null,
      destination_state: stop.destination.state,
      destination_point: reviewed ? reviewed.point : null,
      directions_url: null,
      fingerprint: planningRow?.fingerprint ?? "",
    };
  });
  const legs = stops.slice(1).flatMap((stop, idx) => {
    const from = stops[idx];
    if (!from) return [];
    const manual = options.stops?.[String(stop.position)]?.travel_minutes;
    const estimated = evaluated.legs[idx]?.minutes ?? null;
    return [buildFallbackLeg(from, stop, manual, estimated, buffer, status)];
  });
  const pins = stops.map((stop) => ({
    stop_id: stop.stop_id,
    candidate_id: stop.candidate_id,
    position: stop.position,
    label: stop.label,
    address: stop.address,
    destination_state: stop.destination_state,
    point: stop.destination_point,
    ...(stop.destination_state === "pending" ? { reason: "Unverified destination — pin withheld until reviewed" } : {}),
  }));
  const verifiedPoints = pins.flatMap((pin) => (pin.point ? [pin.point] : []));
  const bounds = computeTourMapBounds(verifiedPoints);
  return {
    schema_version: 1,
    date,
    time_zone: timeZone,
    source_plan: sourcePlan,
    buffer_minutes: buffer,
    can_finalize: evaluated.planning.can_finalize,
    issues: evaluated.planning.issues,
    suggested_order: evaluated.planning.suggested_order,
    route_binding_key: "",
    route_status: stops.length < 2 ? "none" : status,
    route_provider: null,
    route_retrieved_at: null,
    route_map_data_version: null,
    stops,
    legs,
    map: {
      mode: bounds ? "mapped" : "no_pin_fallback",
      bounds,
      pins,
      route_geometry: null,
      route_status: stops.length < 2 ? "none" : status,
      basemap: {
        kind: "tigerweb_transportation",
        attribution: "U.S. Census Bureau TIGERweb Transportation",
        export_url: null,
      },
    },
    map_sheet: evaluated.planning.map_sheet,
    client_itinerary: evaluated.planning.client_itinerary,
  };
}

export function mountPresentationTourEditor(host: HTMLElement, config: MountPresentationTourEditorOptions) {
  const doc = host.ownerDocument;
  const { el } = dom(doc);
  const existingPlans = config.existingPlans ?? [];
  const defaultDate = config.defaultDate ?? "2030-05-01";

  let draft: PresentationDraft | undefined = config.workspace.draft;
  let tour: NonNullable<Presentation["tour"]> = draft?.presentation.tour ?? {
    target: { date: defaultDate, timeZone: "America/Chicago" },
    stops: [],
  };
  let planningOptions: TourPlanningOptions = { buffer_minutes: 10 };
  let projection: TourItineraryProjection | undefined;
  let saving = false;
  let routing = false;
  let requestSeq = 0;

  const statusLine = el("p", { class: "ptour-status-line", role: "status" });
  const sourcePlanSelect = el("select", { name: "sourcePlan" });
  const dateInput = el("input", {
    type: "date",
    name: "tourDate",
    value: "date" in tour.target ? tour.target.date : defaultDate,
  });
  const zoneSelect = el(
    "select",
    { name: "timeZone" },
    TIME_ZONES.map(([value, label]) => el("option", { value }, label)),
  );
  if ("timeZone" in tour.target) zoneSelect.value = tour.target.timeZone;
  const bufferInput = el("input", {
    type: "number",
    name: "bufferMinutes",
    min: "0",
    max: "1440",
    value: String(planningOptions.buffer_minutes ?? 10),
  });

  const candidateList = el("ul", { class: "ptour-candidate-list", "aria-label": "Staged candidates" });
  const stopList = el("ol", { class: "ptour-stop-editor-list", "aria-label": "Staged tour stops" });
  const refreshButton = el("button", { type: "button", class: "btn", "data-refresh-route": "" }, "Refresh route");
  const saveButton = el(
    "button",
    { type: "button", class: "btn btn-primary", "data-save-tour": "" },
    "Save tour draft",
  );
  const previewRegion = el("div", { class: "ptour-preview-region" });

  function populatePlanChoices() {
    const selected = "planId" in tour.target ? tour.target.planId : "";
    sourcePlanSelect.replaceChildren(
      el("option", { value: "" }, "New tour date"),
      ...existingPlans.map((plan) =>
        el("option", { value: plan.id }, `${plan.planned_on} (${plan.stops.length} stops · rev ${plan.revision})`),
      ),
    );
    sourcePlanSelect.value = existingPlans.some((plan) => plan.id === selected) ? selected : "";
    const usingExisting = sourcePlanSelect.value !== "";
    dateInput.disabled = usingExisting;
    zoneSelect.disabled = usingExisting;
  }

  function cancelInFlightRoute() {
    requestSeq++;
    if (routing) {
      routing = false;
      refreshButton.disabled = tour.stops.length === 0;
    }
  }

  function rebuildReorderedProjection(): TourItineraryProjection {
    return localFallbackProjection(
      tour,
      planningOptions,
      draft?.presentation.candidates ?? {},
      existingPlans,
      "reordered",
    );
  }

  function renderPreviewRegion() {
    if (!projection) {
      previewRegion.replaceChildren(
        el("p", { class: "ptour-muted" }, "Choose stops and refresh the route to inspect the itinerary preview."),
      );
      return;
    }
    const renderedProjection = projection;
    previewRegion.replaceChildren(
      renderTourPreview(doc, renderedProjection, {
        onApplySuggestedOrder(order) {
          if (projection !== renderedProjection) return;
          const previousIds = tour.stops.map((stop) => stop.id);
          const nextStops = order
            .map((position) => tour.stops[position - 1])
            .filter((stop): stop is Stop => stop !== undefined);
          if (nextStops.length !== tour.stops.length) return;
          cancelInFlightRoute();
          tour = { ...tour, stops: nextStops };
          planningOptions = clearChangedLegOverrides(
            previousIds,
            nextStops.map((stop) => stop.id),
            planningOptions,
          );
          projection = rebuildReorderedProjection();
          statusLine.textContent = "Suggested order applied. Refresh route to compute updated road legs.";
          paint();
        },
      }),
    );
  }

  function updateStopOption(position: number, key: keyof TourStopPlanning, raw: string) {
    const keyPos = String(position);
    const current = { ...(planningOptions.stops?.[keyPos] ?? {}) };
    const trimmed = raw.trim();
    if (!trimmed) {
      delete current[key];
    } else if (key === "duration_minutes" || key === "travel_minutes") {
      const parsed = Number(trimmed);
      const min = key === "duration_minutes" ? 1 : 0;
      if (Number.isInteger(parsed) && parsed >= min && parsed <= 1440) current[key] = parsed;
    } else {
      current[key] = trimmed;
    }
    const nextStops = { ...(planningOptions.stops ?? {}) };
    if (Object.keys(current).length > 0) nextStops[keyPos] = current;
    else delete nextStops[keyPos];
    planningOptions = {
      ...(planningOptions.buffer_minutes !== undefined ? { buffer_minutes: planningOptions.buffer_minutes } : {}),
      ...(Object.keys(nextStops).length > 0 ? { stops: nextStops } : {}),
    };
  }

  function moveStop(index: number, delta: -1 | 1) {
    const targetIndex = index + delta;
    if (targetIndex < 0 || targetIndex >= tour.stops.length) return;
    cancelInFlightRoute();
    const previousIds = tour.stops.map((stop) => stop.id);
    const nextStops = [...tour.stops];
    const [moved] = nextStops.splice(index, 1);
    if (!moved) return;
    nextStops.splice(targetIndex, 0, moved);
    tour = { ...tour, stops: nextStops };
    planningOptions = clearChangedLegOverrides(
      previousIds,
      nextStops.map((stop) => stop.id),
      planningOptions,
    );
    projection = rebuildReorderedProjection();
    statusLine.textContent = "Stops reordered. Refresh route to compute updated road legs.";
    paint();
  }

  function removeStop(index: number) {
    cancelInFlightRoute();
    const previousIds = tour.stops.map((stop) => stop.id);
    const nextStops = tour.stops.filter((_, i) => i !== index);
    tour = { ...tour, stops: nextStops };
    planningOptions = clearChangedLegOverrides(
      previousIds,
      nextStops.map((stop) => stop.id),
      planningOptions,
    );
    projection = projection && nextStops.length > 0 ? rebuildReorderedProjection() : undefined;
    paint();
  }

  function addCandidateStop(candidate: Candidate) {
    cancelInFlightRoute();
    const stop: Stop = {
      id: crypto.randomUUID(),
      candidateId: candidate.id,
      visitMinutes: 30,
      destination: defaultDestinationFor(candidate),
    };
    tour = { ...tour, stops: [...tour.stops, stop] };
    if (projection) projection = rebuildReorderedProjection();
    paint();
  }

  function paintCandidates() {
    const candidates = draft?.presentation.candidates ?? {};
    const order = draft?.presentation.websiteOrder ?? [];
    candidateList.replaceChildren(
      ...order.flatMap((id) => {
        const candidate = candidates[id];
        if (!candidate) return [];
        const addBtn = el(
          "button",
          { type: "button", class: "btn btn-quiet", "data-add-candidate": candidate.id },
          "Add stop",
        );
        addBtn.addEventListener("click", () => addCandidateStop(candidate));
        return [el("li", { class: "ptour-candidate-item" }, el("span", null, candidateLabel(candidate)), addBtn)];
      }),
    );
  }

  function paintStops() {
    const candidates = draft?.presentation.candidates ?? {};
    stopList.replaceChildren(
      ...tour.stops.map((stop, index) => {
        const position = index + 1;
        const candidate = candidates[stop.candidateId];
        const title = candidate ? candidateLabel(candidate) : "Missing candidate";
        const stopOpts = planningOptions.stops?.[String(position)];

        const timeInput = el("input", {
          type: "time",
          value: stop.appointmentLocal ?? "",
          "data-stop-time": String(position),
        });
        timeInput.addEventListener("input", () => {
          cancelInFlightRoute();
          const next = [...tour.stops];
          next[index] = {
            ...stop,
            appointmentLocal: timeInput.value || undefined,
          };
          tour = { ...tour, stops: next };
        });

        const durationInput = el("input", {
          type: "number",
          min: "1",
          max: "1440",
          value: String(stopOpts?.duration_minutes ?? stop.visitMinutes ?? 30),
          "data-stop-duration": String(position),
        });
        durationInput.addEventListener("input", () => {
          cancelInFlightRoute();
          updateStopOption(position, "duration_minutes", durationInput.value);
          const parsed = Number(durationInput.value);
          if (Number.isInteger(parsed) && parsed > 0) {
            const next = [...tour.stops];
            next[index] = { ...stop, visitMinutes: parsed };
            tour = { ...tour, stops: next };
          }
        });

        const travelInput =
          index > 0
            ? el("input", {
                type: "number",
                min: "0",
                max: "1440",
                placeholder: "Auto",
                value: stopOpts?.travel_minutes !== undefined ? String(stopOpts.travel_minutes) : "",
                "data-stop-travel": String(position),
              })
            : null;
        travelInput?.addEventListener("input", () => {
          cancelInFlightRoute();
          updateStopOption(position, "travel_minutes", travelInput.value);
        });

        const upBtn = el("button", { type: "button", class: "btn btn-quiet", "data-move-up": "" }, "Move up");
        upBtn.disabled = index === 0;
        upBtn.addEventListener("click", () => moveStop(index, -1));

        const downBtn = el("button", { type: "button", class: "btn btn-quiet", "data-move-down": "" }, "Move down");
        downBtn.disabled = index === tour.stops.length - 1;
        downBtn.addEventListener("click", () => moveStop(index, 1));

        const removeBtn = el("button", { type: "button", class: "btn btn-quiet", "data-remove-stop": "" }, "Remove");
        removeBtn.addEventListener("click", () => removeStop(index));

        return el(
          "li",
          { class: "ptour-stop-editor-row", "data-tour-stop-row": stop.id },
          el(
            "div",
            { class: "ptour-stop-editor-head" },
            el("span", { class: "ptour-stop-badge" }, String(position)),
            el("strong", null, title),
            el(
              "span",
              { class: "ptour-dest-badge", "data-destination-state": stop.destination.state },
              stop.destination.state === "reviewed" ? "Verified pin" : "No pin",
            ),
            el("div", { class: "ptour-row-actions" }, upBtn, downBtn, removeBtn),
          ),
          el(
            "div",
            { class: "ptour-stop-editor-fields" },
            el("label", null, "Appointment", timeInput),
            el("label", null, "Visit (min)", durationInput),
            travelInput ? el("label", null, "Manual drive (min)", travelInput) : null,
          ),
        );
      }),
    );
  }

  function paint() {
    populatePlanChoices();
    paintCandidates();
    paintStops();
    renderPreviewRegion();
    saveButton.disabled = saving || !draft;
    refreshButton.disabled = routing || tour.stops.length === 0;
  }

  sourcePlanSelect.addEventListener("change", () => {
    cancelInFlightRoute();
    const planId = sourcePlanSelect.value;
    if (!planId) {
      tour = {
        ...tour,
        target: { date: dateInput.value || defaultDate, timeZone: zoneSelect.value || "America/Chicago" },
      };
      projection = undefined;
      paint();
      return;
    }
    const plan = existingPlans.find((item) => item.id === planId);
    if (!plan) return;
    const candidates = draft?.presentation.candidates ?? {};
    const ordered = (draft?.presentation.websiteOrder ?? [])
      .map((id) => candidates[id])
      .filter((candidate): candidate is Candidate => candidate !== undefined);
    const stops: Stop[] = [];
    for (const stop of plan.stops) {
      const matched = ordered.find((candidate) => candidate.propertyId === stop.property_id);
      if (!matched) continue;
      stops.push({
        id: crypto.randomUUID(),
        candidateId: matched.id,
        ...(stop.planned_start_time ? { appointmentLocal: stop.planned_start_time } : {}),
        visitMinutes: 30,
        destination: defaultDestinationFor(matched),
      });
    }
    tour = { target: { planId: plan.id, baseRevision: plan.revision }, stops };
    dateInput.value = plan.planned_on;
    planningOptions = { buffer_minutes: planningOptions.buffer_minutes ?? 10 };
    projection = undefined;
    statusLine.textContent = `Loaded ${stops.length} stops from tour plan rev ${plan.revision} into the staged draft.`;
    paint();
  });

  dateInput.addEventListener("change", () => {
    if ("date" in tour.target) {
      cancelInFlightRoute();
      tour = { ...tour, target: { date: dateInput.value || defaultDate, timeZone: tour.target.timeZone } };
    }
  });
  zoneSelect.addEventListener("change", () => {
    if ("date" in tour.target) {
      cancelInFlightRoute();
      tour = { ...tour, target: { date: tour.target.date, timeZone: zoneSelect.value } };
    }
  });
  bufferInput.addEventListener("input", () => {
    cancelInFlightRoute();
    const value = Number(bufferInput.value);
    planningOptions = {
      ...planningOptions,
      buffer_minutes: Number.isInteger(value) && value >= 0 ? value : 10,
    };
  });

  async function refreshRoute() {
    if (routing || !draft) return;
    const seq = ++requestSeq;
    routing = true;
    statusLine.textContent = "Checking route and schedule…";
    paint();
    try {
      const result = await config.prepareTour({
        tour,
        options: planningOptions,
        candidates: draft.presentation.candidates,
      });
      if (seq !== requestSeq) return;
      projection = result;
      statusLine.textContent = "Tour preview updated.";
    } catch {
      if (seq !== requestSeq) return;
      projection = localFallbackProjection(
        tour,
        planningOptions,
        draft.presentation.candidates,
        existingPlans,
        "provider_unavailable",
      );
      statusLine.textContent = "Could not load road route. Showing fallback preview.";
    } finally {
      if (seq === requestSeq) {
        routing = false;
        paint();
      }
    }
  }

  async function saveTourDraft() {
    if (saving || !draft) return;
    saving = true;
    statusLine.textContent = "Saving staged tour…";
    paint();
    try {
      await config.workspace.edit([{ op: "setTour", tour }], draft.revision);
      statusLine.textContent = "Staged tour saved.";
    } catch {
      statusLine.textContent = "Could not save staged tour. Review the latest draft and try again.";
    } finally {
      saving = false;
      paint();
    }
  }

  refreshButton.addEventListener("click", () => void refreshRoute());
  saveButton.addEventListener("click", () => void saveTourDraft());

  const controlsPanel = el(
    "div",
    { class: "ptour-editor-pane" },
    el(
      "div",
      { class: "ptour-setup-grid" },
      el("label", null, "Start from", sourcePlanSelect),
      el("label", null, "Tour date", dateInput),
      el("label", null, "Time zone", zoneSelect),
      el("label", null, "Buffer (min)", bufferInput),
    ),
    el("div", { class: "ptour-section" }, el("h4", null, "Staged properties"), candidateList),
    el("div", { class: "ptour-section" }, el("h4", null, "Tour order"), stopList),
    el("div", { class: "ptour-actions" }, refreshButton, saveButton),
    statusLine,
  );

  const shell = el("div", { class: "ptour-workspace" }, controlsPanel, previewRegion);
  host.replaceChildren(shell);

  const unsubscribe = config.workspace.subscribe((nextDraft) => {
    const previousTour = tour;
    draft = nextDraft;
    if (nextDraft.presentation.tour) tour = nextDraft.presentation.tour;
    if (tour !== previousTour && canonicalJson(tour) !== canonicalJson(previousTour)) {
      cancelInFlightRoute();
      if (projection) projection = tour.stops.length > 0 ? rebuildReorderedProjection() : undefined;
    }
    paint();
  });
  paint();

  return {
    refreshRoute,
    saveTourDraft,
    dispose() {
      unsubscribe();
      cancelInFlightRoute();
    },
  };
}
