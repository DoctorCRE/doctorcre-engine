import { type MapLibre, type MapMarker, type MarketMap, mountMarketMap } from "../../../js/market-map-shell.js";
import { mountVisibilityPoll } from "../../../js/visibility-poll.mjs";
import type { navigationFromEvidence } from "../tour-navigation.ts";
import type { TourDetail, TourRoute } from "./planner-client.ts";
import {
  buildNativeNavLink,
  buildReturnState,
  buildRouteVersionState,
  type MapMode,
  type NativeNavLink,
  projectRoute,
  type RouteProjection,
  type RouteState,
  reduceMapEvent,
  resolveReturn,
} from "./vendor/tour-map-route-state.ts";

type Navigation = NonNullable<ReturnType<typeof navigationFromEvidence>>;
export type NavigationReader = (tourId: string, route: TourRoute, input: unknown) => Navigation | null;
type ListItem = RouteProjection["list"][number];
type CardItem = NonNullable<RouteProjection["card"]>;
export type AcceptedRoute = NonNullable<ReturnType<typeof acceptedRouteFromDetail>>;
type RouteStopInput = AcceptedRoute["stops"][number];
export type ItineraryOptions = {
  route: AcceptedRoute | null;
  scope?: string | null | undefined;
  user_ref?: unknown;
  presentation?: "day";
  canSelect?: () => boolean;
  onSelect?: (routeStopId: string) => void;
  promotion_receipt?: unknown;
  basemapStyle?: unknown;
  loadMapLibre?: () => Promise<MapLibre>;
  prefersReducedMotion?: boolean;
};
type MapEvent = { type: string; [field: string]: unknown };
const errorName = (error: unknown) =>
  typeof error === "object" && error !== null && "name" in error ? error.name : undefined;

// Presentation adapter only: the accepted record owns order and identity.
// access_coordinate_status alone never supplies coordinates or human approval.
export function acceptedRouteFromDetail(
  detail: TourDetail | null | undefined,
  navigationFromEvidence: NavigationReader = () => null,
) {
  const accepted = detail?.routes?.find((route) => route.accepted === true);
  if (!detail || !accepted) return null;
  let navigation = navigationFromEvidence(detail.id, accepted, accepted.navigation);
  if (
    navigation &&
    (["projection_id", "canonical_dataset_version", "component_registry_version"] as const).some(
      (field) => detail[field] != null && detail[field] !== navigation?.[field],
    )
  )
    navigation = null;
  return {
    navigation,
    tour_id: detail.id,
    route_version: accepted.route_version,
    route_version_id: accepted.id,
    projection_id: navigation?.projection_id || detail.projection_id || `unprojected:${accepted.id}`,
    canonical_dataset_version: navigation?.canonical_dataset_version ?? detail.canonical_dataset_version ?? null,
    component_registry_version: navigation?.component_registry_version ?? detail.component_registry_version ?? null,
    start_point: accepted.start_point ?? null,
    end_point: accepted.end_point ?? null,
    stops: (accepted.stops || [])
      .filter((stop) => stop.stop_state === "active")
      .map((stop) => ({
        route_stop_id: stop.id,
        property_id: stop.property_id,
        route_sequence: stop.route_sequence,
        route_label: stop.route_label,
        locked_state: stop.locked_appointment ? "locked" : "flexible",
        appointment_start: stop.appointment_start,
        appointment_end: stop.appointment_end,
        dwell_minutes: stop.dwell_minutes,
        buffer_minutes: stop.buffer_minutes,
        title: stop.property_name || stop.name || "Saved property",
        address_line: stop.property_address || stop.address || "",
        position: navigation?.positions.get(stop.id) ?? stop.position ?? null,
        source_ref: navigation?.positions.get(stop.id)?.source_ref ?? stop.source_ref ?? null,
      })),
  };
}

// Provider bounds may span world copies; canonical bounds use EPSG:4326.
export function normalizedProviderBounds([[west, south], [east, north]]: [[number, number], [number, number]]) {
  const wrap = (value: number) => ((((value + 180) % 360) + 360) % 360) - 180;
  return east - west >= 360 ? [-180, south, 180, north] : [wrap(west), south, wrap(east), north];
}

// Read compatibility v1: the pinned composer permits equal ISO instants.
// Preserve those exact windows without changing the pinned map module or
// widening its validation of identity, order, durations or other appointments.
export function buildAcceptedRouteState(
  route: AcceptedRoute,
  options: { mode?: MapMode; selected_property_id?: string | null },
) {
  const iso = (value: unknown): value is string => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return false;
    const time = Date.parse(value);
    return (
      Number.isFinite(time) &&
      new Date(time).toISOString() === (/\.\d{3}Z$/.test(value) ? value : value.replace(/Z$/, ".000Z"))
    );
  };
  const equalWindows = new Map<string, { start: string; end: string }>();
  const stops = Array.isArray(route.stops)
    ? route.stops.map((stop) => {
        if (
          !iso(stop?.appointment_start) ||
          !iso(stop?.appointment_end) ||
          Date.parse(stop.appointment_start) !== Date.parse(stop.appointment_end)
        )
          return stop;
        equalWindows.set(stop.route_stop_id, { start: stop.appointment_start, end: stop.appointment_end });
        return { ...stop, appointment_start: null, appointment_end: null };
      })
    : route.stops;
  const result = buildRouteVersionState({ ...route, stops }, options);
  for (const stop of result.route.stops) {
    const window = equalWindows.get(stop.route_stop_id);
    if (window) stop.appointment = window;
  }
  return result;
}

/** One persistent map, with all surfaces derived from the CARR route projection. */
export function mountAcceptedItinerary(root: HTMLElement, initial: ItineraryOptions) {
  const doc = root.ownerDocument,
    view = doc.defaultView;
  if (!view) throw new Error("Itinerary needs a window");
  const win = view;
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) => {
    const el = doc.createElement(tag);
    if (text) el.textContent = text;
    if (className) el.className = className;
    return el;
  };
  let options: ItineraryOptions = initial,
    state: RouteState | null = null,
    projection: RouteProjection | null = null,
    routeInput: AcceptedRoute | null = null,
    expiryTimer: number | undefined,
    map: MarketMap | null = null,
    gl: MapLibre | null = null,
    destroyed = false,
    shell: ReturnType<typeof mountMarketMap> | null = null,
    mapFailure = "",
    returnNotice = "",
    storageNotice = "";
  // Keep DOM references on our view object, not in the canonical route state.
  const markers = new Map<string, { marker: MapMarker; element: HTMLButtonElement }>();
  const motion = win.matchMedia?.("(prefers-reduced-motion: reduce)");
  let reducedMotion = initial.prefersReducedMotion ?? motion?.matches ?? false;
  const header = make("div", "", "itinerary-header"),
    title = make("h3", "Accepted itinerary");
  const version = make("span", "", "badge"),
    modes = make("div", "", "itinerary-modes");
  modes.setAttribute("role", "group");
  modes.setAttribute("aria-label", "Map mode");
  const modeButtons: HTMLButtonElement[] = [];
  for (const [mode, label] of [
    ["search", "Search Mode"],
    ["tour", "Tour Mode"],
  ] as const) {
    const button = make("button", label);
    button.type = "button";
    button.dataset.mapMode = mode;
    button.addEventListener("click", () => dispatch({ type: "mode_change", mode }));
    modes.append(button);
    modeButtons.push(button);
  }
  header.append(title, version, modes);
  const notice = make("p", "", "hint");
  notice.dataset.mapStatus = "";
  notice.setAttribute("role", "status");
  const stage = make("div", "", "itinerary-stage"),
    canvas = make("div", "", "itinerary-map");
  canvas.setAttribute("role", "region");
  canvas.setAttribute("aria-label", "Accepted itinerary map");
  stage.append(canvas);
  const legend = make(
    "p",
    "● Fixed appointment · ◆ Flexible stop · Dashed pin: approximate location",
    "hint itinerary-legend",
  );
  const grid = make("div", "", "itinerary-grid"),
    list = make("ol", "", "itinerary-list"),
    card = make("article", "", "itinerary-property-card");
  list.setAttribute("aria-label", "Accepted stops in visit order");
  card.dataset.itineraryCard = "";
  card.setAttribute("aria-label", "Selected itinerary property");
  grid.append(list);
  const day = initial.presentation === "day";
  if (day) {
    notice.className = "day-map-state";
    root.replaceChildren(stage, notice);
  } else root.replaceChildren(header, notice, grid, stage, legend);

  function key(state: RouteState) {
    return `doctorcre-current-stop-v1:${JSON.stringify([options.scope, options.user_ref, state.tour_id, state.route_version_id, state.route_version, state.projection_id])}`;
  }
  function persist(handoff: NativeNavLink | null = null) {
    if (!options.scope || !state?.current_route_stop_id) return;
    try {
      win.sessionStorage.setItem(
        key(state),
        JSON.stringify({
          stop: state.current_route_stop_id,
          evidence_binding: routeInput?.navigation?.evidence_binding ?? null,
          return_state: handoff ? buildReturnState(handoff) : null,
        }),
      );
      win.sessionStorage.setItem(
        "doctorcre-itinerary-tour-v1",
        JSON.stringify({ scope: options.scope, tour_id: state.tour_id }),
      );
      storageNotice = "";
    } catch {
      storageNotice =
        "Storage unavailable; navigation return cannot be restored after reload. Current stop stays in this tab's memory; keep this tab open.";
      renderStatus();
    }
  }
  function restore() {
    if (!options.scope || !state) return;
    try {
      const saved: unknown = JSON.parse(win.sessionStorage.getItem(key(state)) || "null");
      const field = (name: string): unknown =>
        typeof saved === "object" && saved !== null ? Reflect.get(saved, name) : undefined;
      if (field("return_state")) {
        if (field("evidence_binding") !== (routeInput?.navigation?.evidence_binding ?? null)) return;
        const returned = resolveReturn(state, field("return_state"), {
          now: new Date().toISOString(),
          user_ref: options.user_ref,
        });
        if (returned.ok) {
          state = returned.state;
          return;
        }
        // A refused handoff marker must not be restored as an ordinary selection.
        returnNotice = "Navigation return could not be restored. Select the current stop from the ordered list.";
        return;
      }
      if (state.route.stops.some((stop) => stop.route_stop_id === field("stop"))) {
        state = reduceMapEvent(state, {
          type: "route_stop_change",
          route_version: state.route_version,
          route_stop_id: field("stop"),
        }).state;
      }
    } catch (error) {
      const name = errorName(error);
      if (!(error instanceof SyntaxError) && name !== "SecurityError" && name !== "QuotaExceededError")
        console.warn("Could not restore the selected itinerary stop", { name });
    }
  }
  function provenance(stopId: string) {
    const raw = routeInput?.stops.find((stop) => stop.route_stop_id === stopId);
    return `Source ${raw?.source_ref || "unknown"} · Precision ${raw?.position?.precision_class?.replaceAll("_", " ") || "unknown"}`;
  }
  function fallback(reason: string) {
    mapFailure = reason;
    renderStatus();
  }
  function renderStatus() {
    const noCoordinates = projection && !projection.markers.some((marker) => marker.position);
    const unavailable = !initial.basemapStyle || Boolean(mapFailure || noCoordinates);
    stage.hidden = unavailable;
    modes.hidden = !initial.basemapStyle;
    legend.hidden = unavailable;
    if (day) {
      notice.textContent = noCoordinates
        ? "Stop locations unavailable. Use the ordered stops below."
        : unavailable
          ? "Street map unavailable. Use the ordered stops below."
          : "";
      return;
    }
    notice.textContent = [
      storageNotice,
      returnNotice ||
        (unavailable
          ? `${mapFailure || (noCoordinates ? "No recorded coordinates are available." : "Street map unavailable.")} Use the ordered list; visit order and current stop are preserved.`
          : "Pins show recorded locations."),
    ]
      .filter(Boolean)
      .join(" ");
  }

  function select(stopId: string, feature = false) {
    if (options.canSelect?.() === false) return;
    const stop = state?.route.stops.find((item) => item.route_stop_id === stopId);
    if (!state || !stop) return;
    dispatch(
      state.mode === "tour"
        ? { type: "route_stop_change", route_stop_id: stopId }
        : { type: feature ? "feature_click" : "selected_record", property_id: stop.property_id },
    );
    focus();
    options.onSelect?.(stopId);
  }
  function dispatch(event: MapEvent) {
    if (!state || destroyed) return;
    state = reduceMapEvent(state, { ...event, route_version: state.route_version }).state;
    if (event.type === "route_stop_change") persist();
    render();
  }
  function focus() {
    const selected = projection?.markers.find((marker) => marker.selected);
    if (!map || !projection || !selected?.position || stage.hidden) return;
    const camera = {
      center: [selected.position.longitude, selected.position.latitude] satisfies [number, number],
      zoom: 12,
      duration: projection.camera_plan.duration_ms,
    };
    map[projection.camera_plan.method](camera);
  }
  function renderMarkers() {
    if (!map || !gl || !projection) return;
    const wanted = new Set(
      projection.markers.filter((marker) => marker.position).map((marker) => marker.route_stop_id),
    );
    for (const [stopId, { marker }] of markers)
      if (!wanted.has(stopId)) {
        marker.remove();
        markers.delete(stopId);
      }
    for (const item of projection.markers) {
      if (!item.position) continue;
      let pin = markers.get(item.route_stop_id);
      if (!pin) {
        const element = make("button");
        element.type = "button";
        element.dataset.routeStopId = item.route_stop_id;
        element.addEventListener("click", () => select(item.route_stop_id, true));
        pin = {
          marker: new gl.Marker({ element }).setLngLat([item.position.longitude, item.position.latitude]).addTo(map),
          element,
        };
        markers.set(item.route_stop_id, pin);
      }
      pin.marker.setLngLat([item.position.longitude, item.position.latitude]);
      const button = pin.element;
      button.className = `itinerary-pin ${item.shape} ${item.display}${item.selected ? " selected" : ""}`;
      button.replaceChildren(make("span", item.label));
      if (!day) button.append(make("small", provenance(item.route_stop_id), "itinerary-pin-source"));
      button.setAttribute("aria-pressed", String(item.selected));
      button.setAttribute(
        "aria-label",
        day ? item.accessible_name : `${item.accessible_name}. ${provenance(item.route_stop_id)}`,
      );
      button.title = day ? item.accessible_name : `${item.accessible_name}. ${provenance(item.route_stop_id)}`;
    }
  }
  function stopRow(item: ListItem, view: RouteProjection) {
    const row = make("li", "", `itinerary-stop ${item.display}${item.selected ? " selected" : ""}`);
    row.dataset.itineraryStop = item.route_stop_id;
    row.dataset.propertyId = item.property_id;
    if (item.current) row.setAttribute("aria-current", "step");
    const button = make("button");
    button.type = "button";
    button.setAttribute("aria-pressed", String(item.selected));
    button.append(make("b", item.label, "itinerary-stop-label"), make("span", item.title));
    button.addEventListener("click", () => select(item.route_stop_id));
    const offlineStop = view.offline_itinerary.find((stop) => stop.route_stop_id === item.route_stop_id);
    row.append(button);
    if (item.selected) row.append(card);
    else
      row.append(
        make("small", offlineStop?.address_line || "Address unknown"),
        make(
          "small",
          `${item.precision_label} · ${item.current ? "Current stop · " : ""}${item.locked_state === "locked" ? "Fixed" : "Flexible"}`,
        ),
        make("small", `Dwell ${item.dwell_minutes ?? "unknown"} min · Buffer ${item.buffer_minutes ?? "unknown"} min`),
        make("small", provenance(item.route_stop_id)),
      );
    if (!item.selected && item.appointment)
      row.append(
        make(
          "small",
          `${new Date(item.appointment.start).toLocaleString(undefined, { hour12: true })} → ${new Date(item.appointment.end).toLocaleString(undefined, { hour12: true })}`,
        ),
      );
    return row;
  }
  function renderCard(current: RouteState, selected: CardItem) {
    card.dataset.propertyId = selected.property_id;
    card.append(
      make("p", selected.address_line || "Address unknown", "hint"),
      make("p", selected.precision_label, `itinerary-precision ${selected.display}`),
      make("p", provenance(selected.route_stop_id), "hint"),
      make(
        "p",
        `${selected.locked_state === "locked" ? "Fixed appointment" : "Flexible stop"} · Dwell ${selected.dwell_minutes ?? "unknown"} min · Buffer ${selected.buffer_minutes ?? "unknown"} min`,
        "hint",
      ),
    );
    if (selected.appointment) {
      const local = (value: string) =>
        new Date(value).toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
          hour12: true,
        });
      card.append(make("p", `${local(selected.appointment.start)} → ${local(selected.appointment.end)}`, "hint"));
    }
    const actions = make("div", "", "itinerary-navigation");
    for (const [platform, label] of [
      ["google_maps", "Google Maps"],
      ["apple_maps", "Apple Maps"],
    ] as const) {
      const handoff = buildNativeNavLink(current, {
        route_stop_id: selected.route_stop_id,
        platform,
        travel_mode: "driving",
        now: new Date().toISOString(),
        promotion_receipt: options.promotion_receipt,
        user_ref: options.user_ref,
      });
      if (!handoff.available) continue;
      const link = make("a", platform === "google_maps" ? "Navigate" : label);
      link.className = platform === "google_maps" ? "primary" : "navigation-alternate";
      link.setAttribute("aria-label", `Navigate with ${label}`);
      link.href = handoff.link;
      link.rel = "noopener noreferrer";
      link.addEventListener("click", (event) => {
        if (routeInput?.navigation && routeInput.navigation.expires_at <= Date.now()) options.promotion_receipt = null;
        if (!state) return;
        const freshHandoff = buildNativeNavLink(state, {
          route_stop_id: selected.route_stop_id,
          platform,
          travel_mode: "driving",
          now: new Date().toISOString(),
          promotion_receipt: options.promotion_receipt,
          user_ref: options.user_ref,
        });
        if (!freshHandoff.available) {
          event.preventDefault();
          render();
          return;
        }
        link.href = freshHandoff.link;
        // Search can inspect a property; navigation explicitly makes it current.
        state = reduceMapEvent(state, {
          type: "mode_change",
          mode: "tour",
          route_version: state.route_version,
        }).state;
        state = reduceMapEvent(state, {
          type: "route_stop_change",
          route_stop_id: selected.route_stop_id,
          route_version: state.route_version,
        }).state;
        persist(freshHandoff);
        render();
      });
      actions.append(link);
    }
    if (actions.children.length) card.append(actions);
    else
      card.append(
        make("p", `Navigation unavailable. ${selected.native_navigation.reason}`, "hint itinerary-navigation-reason"),
      );
  }
  function render() {
    if (!state) return;
    const current = state;
    const focusedStop = list.contains(doc.activeElement)
      ? doc.activeElement?.closest<HTMLElement>("[data-itinerary-stop]")?.dataset.itineraryStop
      : null;
    projection = projectRoute(state, {
      prefersReducedMotion: reducedMotion,
      promotion_receipt: options.promotion_receipt,
      user_ref: options.user_ref,
    });
    version.textContent = `Version ${projection.route_version} · accepted`;
    for (const button of modeButtons)
      button.setAttribute("aria-pressed", String(button.dataset.mapMode === current.mode));
    list.replaceChildren();
    const rows: HTMLLIElement[] = [];
    for (const item of projection.list) {
      const row = stopRow(item, projection);
      list.append(row);
      rows.push(row);
    }
    if (!projection.list.length) list.append(make("li", "No active stops on this accepted route."));
    if (focusedStop)
      rows
        .find((row) => row.dataset.itineraryStop === focusedStop)
        ?.querySelector("button")
        ?.focus({ preventScroll: true });
    card.replaceChildren();
    card.removeAttribute("data-property-id");
    const selected = projection.card;
    if (selected) renderCard(current, selected);
    else card.append(make("p", "Select a stop to inspect its recorded location.", "hint"));
    renderMarkers();
    renderStatus();
  }
  function update(next: ItineraryOptions) {
    const previousScope = options.scope,
      previousUser = options.user_ref;
    options = { ...initial, ...next };
    let input = options.route;
    routeInput = input;
    win.clearTimeout(expiryTimer);
    const navigation = input?.navigation;
    if (navigation) {
      options.promotion_receipt = navigation.expires_at > Date.now() ? navigation.promotion_receipt : null;
      // eslint-disable-next-line no-restricted-syntax -- One evidence lease timer is capped at 5 minutes and cleared on every update and destroy; it performs no reads.
      expiryTimer = win.setTimeout(
        () => {
          options.promotion_receipt = null;
          render();
        },
        Math.min(300000, Math.max(0, navigation.expires_at - Date.now())),
      );
    }
    if (!input) {
      state = projection = null;
      root.hidden = true;
      return;
    }
    // Geometry is optional; identity, order and appointment validation remain canonical.
    if (Array.isArray(input.stops))
      input = routeInput = {
        ...input,
        stops: input.stops.map((stop: RouteStopInput) => {
          const point = stop?.position;
          const usable =
            point &&
            typeof point.latitude === "number" &&
            Number.isFinite(point.latitude) &&
            Math.abs(point.latitude) <= 90 &&
            typeof point.longitude === "number" &&
            Number.isFinite(point.longitude) &&
            Math.abs(point.longitude) <= 180;
          return stop && { ...stop, position: usable ? point : null };
        }),
      };
    root.hidden = false;
    const previousState = state;
    const same =
      previousState &&
      previousState.tour_id === input.tour_id &&
      previousState.route_version_id === input.route_version_id &&
      previousState.route_version === input.route_version &&
      previousState.projection_id === input.projection_id &&
      options.scope === previousScope &&
      options.user_ref === previousUser;
    const refreshed = buildAcceptedRouteState(input, {
      mode: same ? previousState.mode : "tour",
      selected_property_id: same ? previousState.selected_property_id : null,
    });
    if (same) {
      state = {
        ...previousState,
        ...refreshed,
        camera: previousState.camera,
        filters: previousState.filters,
        sliders: previousState.sliders,
        drawn_geometry: previousState.drawn_geometry,
        lineage: previousState.lineage,
        current_route_stop_id: refreshed.route.stops.some(
          (stop) => stop.route_stop_id === previousState.current_route_stop_id,
        )
          ? previousState.current_route_stop_id
          : null,
      };
    } else {
      returnNotice = "";
      state = refreshed;
      restore();
      const [first] = state.route.stops;
      if (!state.selected_property_id && first)
        state = reduceMapEvent(state, {
          type: "route_stop_change",
          route_version: state.route_version,
          route_stop_id: first.route_stop_id,
        }).state;
    }
    render();
    if (map) {
      map.resize();
      focus();
    }
  }
  const offline = () => fallback("Map unavailable offline.");
  const onMotion = (event: MediaQueryListEvent) => {
    reducedMotion = event.matches;
    render();
  };
  win.addEventListener("offline", offline);
  motion?.addEventListener("change", onMotion);
  update(initial);
  let initializing: Promise<void> | null = null;
  const initialize = () =>
    (initializing ||= (async () => {
      try {
        if (!initial.basemapStyle) return;
        if (win.navigator.onLine === false) {
          offline();
          return;
        }
        shell = mountMarketMap(canvas, {
          style: structuredClone(initial.basemapStyle),
          loadMapLibre: initial.loadMapLibre,
          events: {
            error: () => fallback("Map could not load."),
            moveend: () => {
              if (state && !destroyed && map)
                dispatch({ type: "bounds_change", bounds: normalizedProviderBounds(map.getBounds().toArray()) });
            },
            load: () => {
              if (!stage.hidden && !destroyed) {
                renderMarkers();
                focus();
              }
            },
          },
        });
        const mounted = await shell.ready;
        if (!mounted || destroyed) return;
        map = mounted.map;
        gl = mounted.gl;
        renderMarkers();
        renderStatus();
        focus();
      } catch {
        fallback("Map could not load.");
      }
    })().finally(() => {
      initializing = null;
    }));
  const online = () => {
    mapFailure = "";
    renderStatus();
    if (!map) void initialize();
    else {
      map.resize();
      renderMarkers();
      focus();
    }
  };
  const reconnect = mountVisibilityPoll({
    document: root.ownerDocument,
    window: win,
    periodic: false,
    lifecycle: true,
    poll: online,
  });
  const ready = initialize();
  return {
    ready,
    update,
    dispatch,
    get projection() {
      return projection;
    },
    navigationLinks() {
      return [...card.querySelectorAll<HTMLAnchorElement>(".itinerary-navigation a")];
    },
    destroy() {
      destroyed = true;
      win.clearTimeout(expiryTimer);
      win.removeEventListener("offline", offline);
      reconnect.dispose();
      motion?.removeEventListener("change", onMotion);
      for (const { marker } of markers.values()) marker.remove();
      shell?.destroy();
      root.replaceChildren();
    },
  };
}
