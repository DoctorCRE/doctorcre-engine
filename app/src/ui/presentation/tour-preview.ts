import type {
  TourItineraryLegProjection,
  TourItineraryProjection,
  TourItineraryStopProjection,
} from "../../../../shared/tours.ts";
import { dom } from "../dom.ts";
import { renderTourMap } from "./tour-map.ts";

const ROUTE_STATUS_TEXT: Record<TourItineraryProjection["route_status"], string> = {
  road: "Driving route",
  manual: "Manual travel times",
  provider_unavailable: "Road route unavailable",
  missing_coordinates: "Missing stop coordinates",
  reordered: "Reordered — refresh route",
  none: "Single stop",
};

function formatDate(day: string): string {
  const date = new Date(`${day}T12:00:00Z`);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" }).format(date)
    : day;
}

function formatClock(localTime: string | null): string | null {
  const match = /^(\d{2}):(\d{2})$/.exec(localTime ?? "");
  if (!match) return null;
  const hour = Number(match[1]);
  return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? "AM" : "PM"}`;
}

function formatTimeZone(zone: string): string | null {
  // Design principles rule 10: Central time carries no zone label; other zones name their zone.
  if (!zone || zone === "America/Chicago") return null;
  return zone.replaceAll("_", " ");
}

export type TourPreviewOptions = {
  onApplySuggestedOrder?: ((order: readonly number[]) => void) | undefined;
};

function renderFeasibilityAlerts(
  doc: Document,
  projection: TourItineraryProjection,
  options: TourPreviewOptions,
): HTMLElement[] {
  const { el } = dom(doc);
  const alerts: HTMLElement[] = [];
  if (!projection.can_finalize && projection.issues.length > 0) {
    alerts.push(
      el(
        "div",
        { class: "ptour-alert", role: "alert" },
        el("strong", null, "Schedule issues"),
        el(
          "ul",
          { class: "ptour-issue-list" },
          projection.issues.map((issue) => el("li", null, issue.message)),
        ),
      ),
    );
  }
  const orderChanged = projection.suggested_order.some((position, index) => position !== index + 1);
  if (!orderChanged || projection.stops.length <= 1) return alerts;
  const suggestedNames = projection.suggested_order
    .map((position) => projection.stops[position - 1]?.label ?? `Stop ${position}`)
    .join(" → ");
  const applyButton = options.onApplySuggestedOrder
    ? el("button", { type: "button", class: "btn btn-quiet", "data-apply-suggested": "" }, "Apply suggested order")
    : null;
  applyButton?.addEventListener("click", () => options.onApplySuggestedOrder?.(projection.suggested_order));
  alerts.push(
    el("div", { class: "ptour-suggestion" }, el("span", null, `Suggested order · ${suggestedNames}`), applyButton),
  );
  return alerts;
}

function renderLegItem(doc: Document, leg: TourItineraryLegProjection): HTMLElement {
  const { el } = dom(doc);
  return el(
    "li",
    { class: "ptour-leg-row", "data-leg-status": leg.status, "data-leg-source": leg.source },
    el("span", { class: "ptour-leg-label" }, leg.label),
    el("span", { class: "ptour-leg-buffer" }, `+ ${leg.buffer_minutes} min buffer`),
  );
}

function renderStopCard(doc: Document, stop: TourItineraryStopProjection): HTMLElement {
  const { el } = dom(doc);
  const startLabel = formatClock(stop.scheduled_start_local);
  const endLabel = formatClock(stop.scheduled_end_local);
  const timeText =
    startLabel && endLabel ? `${startLabel} – ${endLabel} · ${stop.visit_minutes} min` : `${stop.visit_minutes} min`;
  const windowParts = [
    stop.opens_at ? `Opens ${formatClock(stop.opens_at) ?? stop.opens_at}` : null,
    stop.closes_at ? `Closes ${formatClock(stop.closes_at) ?? stop.closes_at}` : null,
  ].filter(Boolean);
  const directionsLink = stop.directions_url
    ? el(
        "a",
        {
          class: "ptour-directions-link",
          href: stop.directions_url,
          target: "_blank",
          rel: "noopener noreferrer",
        },
        "Directions",
      )
    : null;

  return el(
    "li",
    { class: "ptour-stop-card", "data-stop-id": stop.stop_id },
    el(
      "div",
      { class: "ptour-stop-top" },
      el("span", { class: "ptour-stop-badge" }, String(stop.position)),
      el(
        "div",
        { class: "ptour-stop-title-group" },
        el("strong", null, stop.label),
        el("span", { class: "ptour-muted" }, stop.address),
      ),
      el("span", { class: "ptour-stop-time" }, timeText),
    ),
    el(
      "div",
      { class: "ptour-stop-meta" },
      el(
        "span",
        { class: "ptour-dest-badge", "data-destination-state": stop.destination_state },
        stop.destination_state === "reviewed" ? "Verified destination" : "Unverified destination",
      ),
      windowParts.length ? el("span", { class: "ptour-muted" }, windowParts.join(" · ")) : null,
      directionsLink,
    ),
    stop.access_note ? el("p", { class: "ptour-access-note" }, stop.access_note) : null,
  );
}

export function renderTourPreview(
  doc: Document,
  projection: TourItineraryProjection,
  options: TourPreviewOptions = {},
): HTMLElement {
  const { el } = dom(doc);
  const stopCount = `${projection.stops.length} ${projection.stops.length === 1 ? "stop" : "stops"}`;
  const metaParts = [
    stopCount,
    formatTimeZone(projection.time_zone),
    `${projection.buffer_minutes} min buffer`,
    projection.source_plan ? `From tour plan rev ${projection.source_plan.base_revision}` : null,
  ].filter(Boolean);

  const header = el(
    "header",
    { class: "ptour-preview-header" },
    el(
      "div",
      { class: "ptour-preview-heading" },
      el("h3", null, formatDate(projection.date)),
      el(
        "span",
        { class: "ptour-status-chip", "data-route-status": projection.route_status },
        ROUTE_STATUS_TEXT[projection.route_status],
      ),
    ),
    el("p", { class: "ptour-muted" }, metaParts.join(" · ")),
  );

  const listItems = projection.stops.flatMap((stop, index) => {
    const leg = index > 0 ? projection.legs[index - 1] : undefined;
    return [...(leg ? [renderLegItem(doc, leg)] : []), renderStopCard(doc, stop)];
  });

  return el(
    "section",
    {
      class: "ptour-preview",
      "aria-label": "Tour packet preview",
      "data-route-status": projection.route_status,
    },
    header,
    renderFeasibilityAlerts(doc, projection, options),
    renderTourMap(doc, projection.map),
    listItems.length
      ? el("ol", { class: "ptour-itinerary", "aria-label": "Staged tour itinerary" }, listItems)
      : el("p", { class: "ptour-muted" }, "Add staged candidates to build the itinerary."),
  );
}
