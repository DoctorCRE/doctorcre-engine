import { dom } from "../dom.ts";
import { layoutMarkers } from "../portal/marker-layout.ts";

type Pin = { id: string; number: number; title: string; point: [number, number] };
type Size = { width: number; height: number };

const fallbackSize: Size = { width: 640, height: 320 };
const markerSize = 32;
const inset = 32;

function project(pins: readonly Pin[], { width, height }: Size) {
  const lons = pins.map(({ point }) => point[0]);
  const lats = pins.map(({ point }) => point[1]);
  const [west, east, south, north] = [Math.min(...lons), Math.max(...lons), Math.min(...lats), Math.max(...lats)];
  const squeeze = Math.cos((((south + north) / 2) * Math.PI) / 180);
  const spanX = (east - west) * squeeze;
  const spanY = north - south;
  const scale = Math.min(
    spanX ? (width - inset * 2) / spanX : Infinity,
    spanY ? (height - inset * 2) / spanY : Infinity,
  );
  const ratio = Number.isFinite(scale) ? scale : 0;
  return pins.map(({ point: [lon, lat] }) => ({
    x: width / 2 + ((lon - west) * squeeze - spanX / 2) * ratio,
    y: height / 2 - (lat - south - spanY / 2) * ratio,
  }));
}

export function locatorMap(
  document: Document,
  pins: readonly Pin[],
  unpinned: readonly { title: string }[],
  approximate: boolean,
) {
  const { el, svg } = dom(document);
  const stems = svg("svg", { class: "website-stems", "aria-hidden": "true" });
  const items = pins.map((pin) => ({
    pin,
    marker: el(
      "button",
      {
        type: "button",
        class: "website-marker",
        "data-candidate": pin.id,
        "data-opener": "marker",
        "aria-haspopup": "dialog",
        "aria-label": `Property ${pin.number} · ${pin.title}`,
      },
      pin.number,
    ),
  }));
  const frame = el(
    "div",
    { class: "website-map-frame" },
    stems,
    items.map(({ marker }) => marker),
  );
  const caption = [
    ...(pins.length ? [approximate ? "Approximate locators" : "Reviewed locations"] : []),
    ...unpinned.map(({ title }) => `${title} · Location not verified`),
  ];
  const figure = el(
    "figure",
    { class: "website-map" },
    pins.length ? frame : null,
    el(
      "figcaption",
      null,
      el(
        "ul",
        null,
        caption.map((line) => el("li", null, line)),
      ),
    ),
  );

  function layout() {
    const size = frame.clientWidth ? { width: frame.clientWidth, height: frame.clientHeight } : fallbackSize;
    const points = project(pins, size);
    const visible = items.flatMap(({ marker }, index) => {
      const point = points[index];
      return marker.hidden || !point ? [] : [{ marker, point }];
    });
    const placed = layoutMarkers(
      visible.map(({ marker, point }) => ({
        ...point,
        width: marker.offsetWidth || markerSize,
        height: marker.offsetHeight || markerSize,
      })),
      size,
    );
    stems.replaceChildren(
      ...placed.map(({ x, y, anchor }, index) => {
        const marker = visible[index]?.marker;
        marker?.style.setProperty("left", `${x}px`);
        marker?.style.setProperty("top", `${y}px`);
        return svg("line", { x1: anchor.x, y1: anchor.y, x2: x, y2: y });
      }),
    );
  }

  const view = document.defaultView;
  const observer = view && "ResizeObserver" in view ? new view.ResizeObserver(layout) : undefined;
  observer?.observe(frame);
  layout();
  return { figure, layout, dispose: () => observer?.disconnect() };
}
