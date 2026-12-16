import type { TourCoordinate, TourMapBounds, TourMapManifest } from "../../../../shared/tours.ts";
import { dom } from "../dom.ts";
import { layoutMarkers } from "../portal/marker-layout.ts";

const VIEW_WIDTH = 640;
const VIEW_HEIGHT = 360;
const PAD_X = 40;
const PAD_Y = 32;

const ROUTE_STATUS_LABELS: Record<TourMapManifest["route_status"], string> = {
  road: "Driving route",
  manual: "Manual travel times",
  provider_unavailable: "Road route unavailable",
  missing_coordinates: "Missing stop coordinates",
  reordered: "Reordered — refresh route",
  none: "No route legs",
};

function projectCoordinate(point: TourCoordinate, bounds: TourMapBounds) {
  const lonSpan = Math.max(bounds.east - bounds.west, 1e-6);
  const latSpan = Math.max(bounds.north - bounds.south, 1e-6);
  const x = PAD_X + ((point[0] - bounds.west) / lonSpan) * (VIEW_WIDTH - PAD_X * 2);
  const y = VIEW_HEIGHT - PAD_Y - ((point[1] - bounds.south) / latSpan) * (VIEW_HEIGHT - PAD_Y * 2);
  return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
}

function buildRoutePath(points: readonly TourCoordinate[], bounds: TourMapBounds): string {
  return points
    .map((point, index) => {
      const { x, y } = projectCoordinate(point, bounds);
      return `${index === 0 ? "M" : "L"}${x} ${y}`;
    })
    .join(" ");
}

export function computeTourMapBounds(points: readonly TourCoordinate[]): TourMapBounds | null {
  if (points.length === 0) return null;
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const [lon, lat] of points) {
    if (lon < west) west = lon;
    if (lon > east) east = lon;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
  }
  const lonSpan = Math.max(east - west, 0.004);
  const latSpan = Math.max(north - south, 0.004);
  const midLon = (west + east) / 2;
  const midLat = (south + north) / 2;
  return {
    west: Math.max(-180, midLon - lonSpan * 0.62),
    south: Math.max(-90, midLat - latSpan * 0.62),
    east: Math.min(180, midLon + lonSpan * 0.62),
    north: Math.min(90, midLat + latSpan * 0.62),
  };
}

export function renderTourMap(doc: Document, manifest: TourMapManifest): HTMLElement {
  const { el, svg } = dom(doc);
  const statusLabel = ROUTE_STATUS_LABELS[manifest.route_status];

  if (manifest.mode === "no_pin_fallback" || !manifest.bounds) {
    const items = manifest.pins.map((pin) =>
      el(
        "li",
        { class: "ptour-map-fallback-item", "data-stop-id": pin.stop_id },
        el("span", { class: "ptour-stop-badge" }, String(pin.position)),
        el(
          "div",
          { class: "ptour-map-fallback-body" },
          el("strong", null, pin.label),
          el("span", { class: "ptour-muted" }, pin.address),
          pin.reason ? el("span", { class: "ptour-pin-note" }, pin.reason) : null,
        ),
      ),
    );
    return el(
      "figure",
      {
        class: "ptour-map ptour-map--fallback",
        "data-map-mode": "no_pin_fallback",
        "data-route-status": manifest.route_status,
      },
      el(
        "div",
        { class: "ptour-map-fallback-header" },
        el("strong", null, "Map unavailable — no verified stop destinations"),
        el("span", { class: "ptour-status-chip", "data-route-status": manifest.route_status }, statusLabel),
      ),
      items.length
        ? el("ol", { class: "ptour-map-fallback-list", "aria-label": "Unpinned tour stops" }, items)
        : el("p", { class: "ptour-muted" }, "No stops added yet."),
    );
  }

  const bounds = manifest.bounds;
  const canvas = svg("svg", {
    class: "ptour-map-svg",
    viewBox: `0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`,
    role: "img",
    "aria-label": "Tour route map",
  });
  canvas.append(
    svg("rect", {
      class: "ptour-map-bg",
      x: 0,
      y: 0,
      width: VIEW_WIDTH,
      height: VIEW_HEIGHT,
      rx: 6,
    }),
  );

  // Render a route path only for bound provider road geometry, never straight-line fallbacks.
  if (
    manifest.route_geometry &&
    manifest.route_geometry.length >= 2 &&
    (manifest.route_status === "road" || manifest.route_status === "manual")
  ) {
    canvas.append(
      svg("path", {
        class: "ptour-map-route",
        "data-route-geometry": "road",
        d: buildRoutePath(manifest.route_geometry, bounds),
        fill: "none",
      }),
    );
  }

  const verifiedPins = manifest.pins.flatMap((pin) =>
    pin.destination_state === "reviewed" && pin.point ? [{ pin, point: pin.point }] : [],
  );
  const projected = verifiedPins.map(({ pin, point }) => ({
    ...projectCoordinate(point, bounds),
    width: 28,
    height: 28,
    pin,
  }));
  const placed = layoutMarkers(projected, { width: VIEW_WIDTH, height: VIEW_HEIGHT });

  for (const [index, marker] of placed.entries()) {
    const pin = verifiedPins[index]?.pin;
    if (!pin) continue;
    const moved = Math.hypot(marker.x - marker.anchor.x, marker.y - marker.anchor.y) > 2;
    if (moved) {
      canvas.append(
        svg("line", {
          class: "ptour-map-stem",
          x1: marker.anchor.x,
          y1: marker.anchor.y,
          x2: marker.x,
          y2: marker.y,
        }),
      );
      canvas.append(
        svg("circle", {
          class: "ptour-map-anchor",
          cx: marker.anchor.x,
          cy: marker.anchor.y,
          r: 3,
        }),
      );
    }
    const group = svg(
      "g",
      { class: "ptour-map-pin", "data-map-pin": pin.stop_id },
      svg("title", null, `Stop ${pin.position}: ${pin.label}`),
      svg("circle", { class: "ptour-map-pin-circle", cx: marker.x, cy: marker.y, r: 12 }),
      svg(
        "text",
        {
          class: "ptour-map-pin-label",
          x: marker.x,
          y: marker.y + 4,
          "text-anchor": "middle",
        },
        String(pin.position),
      ),
    );
    canvas.append(group);
  }

  const unpinned = manifest.pins.filter((pin) => pin.destination_state !== "reviewed" || !pin.point);
  const unpinnedBlock = unpinned.length
    ? el(
        "div",
        { class: "ptour-map-unpinned" },
        el("strong", null, "Unpinned stops"),
        el(
          "ul",
          null,
          unpinned.map((pin) =>
            el("li", null, `Stop ${pin.position} · ${pin.label}${pin.reason ? ` (${pin.reason})` : ""}`),
          ),
        ),
      )
    : null;

  const metaParts = [
    statusLabel,
    manifest.provider ? `Provider: ${manifest.provider}` : null,
    manifest.map_data_version ? `Map data: ${manifest.map_data_version}` : null,
    manifest.basemap.attribution,
  ].filter(Boolean);

  return el(
    "figure",
    {
      class: "ptour-map",
      "data-map-mode": "mapped",
      "data-route-status": manifest.route_status,
    },
    canvas,
    unpinnedBlock,
    el("figcaption", { class: "ptour-map-caption" }, metaParts.join(" · ")),
  );
}
