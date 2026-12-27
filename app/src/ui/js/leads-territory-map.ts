import { BIVARIATE_GRID, classifyBivariateCell } from "../bivariate-palette.ts";
import { type LeadRecord, leadMarket } from "./leads-model.ts";
import { type MapLibre, type MapMarker, type MarketMap, mountMarketMap } from "./market-map-shell.ts";
import { domChildren as childNodes, domElements } from "./navigation.ts";

type LngLat = [number, number];
export type MarketLead = { city?: string | null | undefined; state?: string | null | undefined };
export type MarketPlace = { id: string; name: string; state?: string | undefined; position?: unknown };
export type LocatedPlace = MarketPlace & { position: LngLat };
export type MarketGroup = {
  key: string;
  locations: readonly { place: LocatedPlace; leadIds: string[]; actionCount: number }[];
};
type MarketFeature = {
  type: "Feature";
  id: string;
  properties: { key: string; place: string; count: number; leadIds: string[]; actionCount: number };
  geometry: { type: "Point"; coordinates: LngLat };
};
type JsonFetch = (path: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
type Bounds = { extend(point: LngLat): Bounds };
type TerritoryMap = MarketMap & {
  fitBounds(bounds: Bounds, options: { padding: number; duration: number; maxZoom?: number }): void;
  setPaintProperty(layer: string, property: string, value: string): void;
  getZoom(): number;
  project(point: LngLat): { x: number; y: number };
};
type TerritoryLibre = MapLibre<TerritoryMap> & { LngLatBounds: new () => Bounds };
export type TerritoryMapOptions = {
  signal?: AbortSignal | undefined;
  markets?: readonly MarketLead[] | undefined;
  padding?: number | undefined;
  describeLead?: ((id: string) => string) | undefined;
  loadMapLibre?: (() => Promise<TerritoryLibre>) | undefined;
  fetchImpl?: JsonFetch | undefined;
};
type Cluster = { position: { x: number; y: number }; features: MarketFeature[]; named: boolean };
type Box = { x: number; y: number; width: number; height: number };
type MarkerItem = { button: HTMLButtonElement; features: MarketFeature[]; marker: MapMarker };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const prop = (value: unknown, key: string): unknown => (isRecord(value) ? value[key] : undefined);
const isLngLat = (value: unknown): value is LngLat =>
  Array.isArray(value) &&
  value.length === 2 &&
  value.every((item: unknown) => typeof item === "number" && Number.isFinite(item));
const isPlace = (value: unknown): value is MarketPlace =>
  isRecord(value) &&
  typeof value.id === "string" &&
  typeof value.name === "string" &&
  (value.state === undefined || typeof value.state === "string");
function marketPlaces(value: unknown): MarketPlace[] {
  if (!Array.isArray(value) || !value.every(isPlace)) throw new Error("Map unavailable");
  return value;
}

// The partners' 19 markets by their Census places: Daphne and Fairhope stand for the
// Eastern Shore; 30A / Santa Rosa Beach has no place and lies inside this frame.
const operatingTerritory: readonly MarketLead[] = (
  [
    ["Mobile", "AL"],
    ["Daphne", "AL"],
    ["Fairhope", "AL"],
    ["Orange Beach", "AL"],
    ["Gulf Shores", "AL"],
    ["Dothan", "AL"],
    ["Pensacola", "FL"],
    ["Pace", "FL"],
    ["Milton", "FL"],
    ["Gulf Breeze", "FL"],
    ["Navarre", "FL"],
    ["Crestview", "FL"],
    ["Niceville", "FL"],
    ["Fort Walton Beach", "FL"],
    ["Destin", "FL"],
    ["Miramar Beach", "FL"],
    ["Freeport", "FL"],
    ["Panama City Beach", "FL"],
    ["Panama City", "FL"],
    ["Tallahassee", "FL"],
  ] as const
).map(([city, state]) => ({ city, state }));
// One persistent MapLibre Search Mode component; counts come from the same
// eligible lead projection as the board. Census points represent places only.
export function marketLocation(lead: MarketLead, places: readonly MarketPlace[]): LocatedPlace | null {
  // The engine serves a lead's city without its state; a city name found once in the territory's states still places it.
  const matches = places.filter(
    (item) =>
      item.name.toLowerCase() === String(lead.city || "").toLowerCase() && (!lead.state || item.state === lead.state),
  );
  const place = matches.length === 1 ? matches[0] : null;
  const position = place?.position;
  return place &&
    isLngLat(position) &&
    Math.abs(position[0]) <= 180 &&
    Math.abs(position[1]) <= 90 &&
    position.some((value) => value !== 0)
    ? { ...place, position }
    : null;
}
export function marketFeatures(groups: readonly MarketGroup[]): {
  type: "FeatureCollection";
  features: MarketFeature[];
} {
  return {
    type: "FeatureCollection",
    features: groups.flatMap((group) =>
      group.locations.map(({ place, leadIds, actionCount }) => ({
        type: "Feature" as const,
        id: place.id,
        properties: { key: group.key, place: place.name, count: leadIds.length, leadIds, actionCount },
        geometry: { type: "Point" as const, coordinates: place.position },
      })),
    ),
  };
}
const TERRITORY_SHAPES = "/data/leads-territory.geojson",
  MARKET_PLACES = "/data/leads-market-locations.json";
const readJson = (fetchImpl: JsonFetch, path: string, signal?: AbortSignal): Promise<unknown> =>
  fetchImpl(path, signal ? { signal } : {}).then((r) => {
    if (!r.ok) throw new Error("Map unavailable");
    return r.json();
  });
export async function mountTerritoryMap(
  root: HTMLElement,
  selectLead: (id: string) => void,
  {
    signal,
    markets = operatingTerritory,
    padding = 32,
    describeLead = (id) => id,
    loadMapLibre,
    fetchImpl = fetch,
  }: TerritoryMapOptions = {},
) {
  const { el } = domElements(root.ownerDocument);
  const [geometry, placeList] = await Promise.all([
    readJson(fetchImpl, TERRITORY_SHAPES, signal),
    readJson(fetchImpl, MARKET_PLACES, signal),
  ]);
  const places = marketPlaces(placeList);
  // The map paints from the page's colour tokens so it follows the theme; with no
  // stylesheet it paints nothing rather than inventing a colour.
  const doc = root.ownerDocument,
    view = doc.defaultView;
  const token = (name: string): string =>
    view?.getComputedStyle(root).getPropertyValue(name).trim() ||
    (name === "--map-border" ? token("--hairline-strong") : "transparent");
  const htmlElement = (node: Element | null) => (view && node instanceof view.HTMLElement ? node : null);
  // Only the background is water. Territory states are land; neighbouring states
  // are muted context land, so nothing outside the Gulf and Atlantic reads as sea.
  const paint: readonly (readonly [string, string, string])[] = [
    ["ground", "background-color", "--map-water"],
    ["context", "fill-color", "--map-context"],
    ["land", "fill-color", "--map-land"],
    ["borders", "line-color", "--map-border"],
  ];
  const shell = mountMarketMap<TerritoryMap, TerritoryLibre>(root, {
    interactive: false,
    signal,
    loadMapLibre,
    center: [-86.5, 31.9],
    zoom: 5.5,
    style: {
      version: 8,
      sources: { territory: { type: "geojson", data: geometry } },
      layers: [
        { id: "ground", type: "background", paint: { "background-color": token("--map-water") } },
        {
          id: "context",
          type: "fill",
          source: "territory",
          filter: ["==", ["get", "role"], "context"],
          paint: { "fill-color": token("--map-context") },
        },
        {
          id: "land",
          type: "fill",
          source: "territory",
          filter: ["==", ["get", "role"], "territory"],
          paint: { "fill-color": token("--map-land") },
        },
        {
          id: "borders",
          type: "line",
          source: "territory",
          paint: { "line-color": token("--map-border"), "line-opacity": 0.9, "line-width": 1 },
        },
      ],
    },
  });
  const mounted = await shell.ready;
  if (!mounted) return null;
  const { map, gl } = mounted;
  const markers = new Map<string, MarkerItem>();
  let latest: readonly MarketGroup[] = [],
    selected = "";
  let picker: {
    element: HTMLElement;
    list: HTMLElement;
    buttons: Map<string, HTMLButtonElement>;
    places: Set<string>;
    trigger: HTMLButtonElement;
  } | null = null;
  let preview: { item: MarkerItem; element: HTMLElement } | null = null;
  const locations = markets.map((market) => marketLocation(market, places));
  const located = locations.filter((place): place is LocatedPlace => place !== null);
  if (located.length !== locations.length) {
    shell.destroy();
    throw new Error("Market location unavailable");
  }
  const bounds = located.length
    ? located.reduce((bounds, place) => bounds.extend(place.position), new gl.LngLatBounds())
    : null;
  // A resize refits only while the map still shows the whole territory, so a partner's zoom stays.
  let framed = true;
  const refit = () => {
    if (framed && bounds) map.fitBounds(bounds, { padding, duration: 0 });
  };
  if (bounds) {
    refit();
    map.on("resize", refit);
  }
  // The paint reads theme tokens once; a theme switch repaints in place.
  const themes = view
    ? new view.MutationObserver((changes) => {
        for (const [layer, property, name] of paint) map.setPaintProperty(layer, property, token(name));
        if (changes.some((change) => change.attributeName === "data-color-assist")) draw();
      })
    : null;
  themes?.observe(doc.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-color-assist"] });
  function closePreview() {
    if (!preview) return;
    preview.item.button.removeAttribute("aria-describedby");
    preview.element.remove();
    preview = null;
  }
  function leavePreview() {
    if (preview && doc.activeElement !== preview.item.button) closePreview();
  }
  function dismissPreview(event: KeyboardEvent) {
    if (event.key === "Escape" && preview) {
      event.preventDefault();
      event.stopPropagation();
      closePreview();
    }
  }
  root.addEventListener("mouseleave", leavePreview);
  doc.addEventListener("keydown", dismissPreview);
  const placeNames = (item: MarkerItem) =>
    places
      .filter((place) => item.features.some((feature) => feature.id === place.id))
      .map((place) => `${place.name}, ${place.state}`);
  function updatePreview() {
    if (!preview) return;
    const { item, element } = preview;
    const members = [...new Set(item.features.flatMap((feature) => feature.properties.leadIds))];
    const names = placeNames(item);
    const count = doc.createElement("strong"),
      precision = doc.createElement("small"),
      leads = doc.createElement("div");
    const actionCount = actionTotal(item);
    const action = actionCount > 0 ? ` · ${actionCount} ${actionCount === 1 ? "needs" : "need"} action` : "";
    count.textContent = `${members.length} ${members.length === 1 ? "lead" : "leads"} · ${names.join(" · ")}${action}`;
    precision.textContent = "Market area only";
    const shown = members.slice(0, 3).map(describeLead).join(" · ");
    leads.textContent = members.length > 3 ? `${shown} · +${members.length - 3} more` : shown;
    element.replaceChildren(count, precision, leads);
    const frame = root.getBoundingClientRect(),
      marker = item.button.getBoundingClientRect();
    const before = marker.left - frame.left,
      after = frame.right - marker.right;
    const onRight = after >= before;
    element.style.maxWidth = `${Math.max(before, after)}px`;
    element.style.left = onRight ? `${marker.right - frame.left}px` : "0px";
  }
  function openPreview(item: MarkerItem) {
    if (picker) return;
    if (preview?.item === item) return;
    closePreview();
    const element = doc.createElement("div");
    element.id = `${root.id || "market-map"}-lead-preview`;
    element.className = "map-lead-preview";
    element.setAttribute("role", "tooltip");
    element.addEventListener("mouseleave", () => {
      if (doc.activeElement !== item.button) closePreview();
    });
    root.append(element);
    preview = { item, element };
    item.button.setAttribute("aria-describedby", element.id);
    updatePreview();
  }
  function closePicker(restore = true) {
    if (!picker) return;
    const trigger = picker.trigger;
    picker.element.remove();
    picker = null;
    if (restore)
      (trigger.isConnected ? trigger : htmlElement(root.querySelector(".market-marker")))?.focus({
        preventScroll: true,
      });
  }
  function updatePicker() {
    const current = picker;
    if (!current) return;
    const members = [
      ...new Set(
        marketFeatures(latest)
          .features.filter((feature) => current.places.has(feature.id))
          .flatMap((feature) => feature.properties.leadIds),
      ),
    ];
    if (!members.length) {
      closePicker(current.element.contains(doc.activeElement));
      return;
    }
    for (const [id, button] of current.buttons)
      if (!members.includes(id)) {
        button.remove();
        current.buttons.delete(id);
      }
    members.forEach((id, index) => {
      let button = current.buttons.get(id);
      if (!button) {
        button = doc.createElement("button");
        button.type = "button";
        button.dataset.mapLead = id;
        button.addEventListener("click", () => selectLead(id));
        current.buttons.set(id, button);
      }
      button.textContent = describeLead(id);
      button.setAttribute("aria-pressed", String(id === selected));
      if (current.list.children[index] !== button)
        current.list.insertBefore(button, current.list.children[index] || null);
    });
  }
  function openPicker(item: MarkerItem) {
    closePicker(false);
    const element = doc.createElement("section"),
      heading = doc.createElement("div"),
      title = doc.createElement("strong"),
      precision = doc.createElement("small"),
      close = doc.createElement("button"),
      list = doc.createElement("div");
    element.className = "map-place-members";
    element.setAttribute("role", "region");
    element.setAttribute("aria-label", "Leads in this place");
    heading.className = "map-place-heading";
    title.textContent = "Leads in this place";
    precision.textContent = `Market area only · ${placeNames(item).join(" · ")}`;
    close.type = "button";
    close.textContent = "×";
    close.setAttribute("aria-label", "Close place leads");
    close.addEventListener("click", () => closePicker());
    element.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closePicker();
      }
    });
    heading.append(title, close);
    element.append(heading, precision, list);
    root.after(element);
    picker = {
      element,
      list,
      buttons: new Map(),
      places: new Set(item.features.map((feature) => feature.id)),
      trigger: item.button,
    };
    updatePicker();
    picker?.list.querySelector("button")?.focus({ preventScroll: true });
  }
  // A marker shows its lead count. Markers that would touch merge, and a click zooms
  // in to them; a marker of one place also shows the place's name where it has room.
  const total = ({ features }: { features: readonly MarketFeature[] }) =>
    features.reduce((sum, feature) => sum + feature.properties.count, 0);
  const actionTotal = ({ features }: { features: readonly MarketFeature[] }) =>
    features.reduce((sum, feature) => sum + feature.properties.actionCount, 0);
  function label(button: HTMLButtonElement, cluster: Cluster, cellLabel = "C3") {
    const count = doc.createElement("b");
    count.textContent = String(total(cluster));
    count.dataset.bivLabel = cellLabel;
    if (!cluster.named) return button.replaceChildren(count);
    const name = doc.createElement("span");
    name.textContent = cluster.features[0]?.properties.place ?? "";
    button.replaceChildren(name, count);
  }
  const probe = doc.createElement("button");
  probe.className = "market-marker";
  probe.tabIndex = -1;
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText = "position: absolute; visibility: hidden";
  // A label's size depends only on its text, so each text is measured once per draw.
  let sizes = new Map<string, { width: number; height: number }>();
  function box(cluster: Cluster): Box {
    label(probe, cluster);
    const text = probe.textContent ?? "";
    let size = sizes.get(text);
    if (!size) {
      const { width, height } = probe.getBoundingClientRect();
      size = { width, height };
      sizes.set(text, size);
    }
    return { ...cluster.position, ...size };
  }
  const gap = 8,
    cell = 64;
  const touch = (a: Box, b: Box) =>
    Math.abs(a.x - b.x) * 2 < a.width + b.width + gap && Math.abs(a.y - b.y) * 2 < a.height + b.height + gap;
  // Boxes bucketed by position, so a touch test reads only the boxes that could reach it.
  function nearby(boxes: readonly Box[]) {
    const cells = new Map<string, number[]>(),
      widest = { width: 0, height: 0 },
      at = (value: number) => Math.floor(value / cell);
    const grow = ({ width, height }: Box) => {
      widest.width = Math.max(widest.width, width);
      widest.height = Math.max(widest.height, height);
    };
    boxes.forEach((b, index) => {
      grow(b);
      const key = `${at(b.x)},${at(b.y)}`;
      const bucket = cells.get(key);
      if (bucket) bucket.push(index);
      else cells.set(key, [index]);
    });
    const span = (middle: number, reach: number) =>
      Array.from({ length: at(middle + reach) - at(middle - reach) + 1 }, (_, step) => at(middle - reach) + step);
    function near(b: Box) {
      const reachX = (b.width + widest.width + gap) / 2,
        reachY = (b.height + widest.height + gap) / 2;
      return span(b.x, reachX).flatMap((x) => span(b.y, reachY).flatMap((y) => cells.get(`${x},${y}`) || []));
    }
    return { near, grow };
  }
  // Merges the first touching pair in list order into the earlier marker until none touch.
  // Only the growing marker can gain partners, so the search stays on it.
  function mergeTouching(input: readonly Cluster[]): Cluster[] {
    const clusters: (Cluster | null)[] = [...input],
      boxes = input.map(box),
      index = nearby(boxes);
    const merge = (kept: number, merged: number) => {
      const before = boxes[kept],
        keep = clusters[kept],
        gone = clusters[merged];
      if (!before || !keep || !gone) return false;
      const grown = { ...keep, features: [...keep.features, ...gone.features] };
      clusters[kept] = grown;
      clusters[merged] = null;
      const after = box(grown);
      boxes[kept] = after;
      index.grow(after);
      return after.width !== before.width || after.height !== before.height;
    };
    const settle = (current: number): void => {
      const own = boxes[current];
      if (!clusters[current] || !own) return;
      const partners = index
        .near(own)
        .filter((other) => {
          const theirs = boxes[other];
          return other !== current && Boolean(clusters[other]) && theirs !== undefined && touch(own, theirs);
        })
        .sort((a, b) => a - b);
      const [first] = partners;
      if (first !== undefined && first < current) {
        merge(first, current);
        settle(first);
      } else if (partners.some((partner) => merge(current, partner))) settle(current);
    };
    clusters.forEach((_, start) => {
      settle(start);
    });
    return clusters.filter((cluster): cluster is Cluster => cluster !== null);
  }
  // Largest markets claim room for their names first.
  function nameWhereRoom(clusters: readonly Cluster[]): Cluster[] {
    const boxes = clusters.map(box),
      index = nearby(boxes),
      { width, height } = root.getBoundingClientRect();
    const inside = ({ x, y, width: w, height: h }: Box) =>
      x - w / 2 >= 0 && x + w / 2 <= width && y - h / 2 >= 0 && y + h / 2 <= height;
    return clusters.map((cluster, at) => {
      if (new Set(cluster.features.map((feature) => feature.id)).size > 1) return cluster;
      const named = box({ ...cluster, named: true });
      if (
        !inside(named) ||
        index.near(named).some((other) => {
          const theirs = boxes[other];
          return other !== at && theirs !== undefined && touch(named, theirs);
        })
      )
        return cluster;
      boxes[at] = named;
      index.grow(named);
      return { ...cluster, named: true };
    });
  }
  const markerKey = (cluster: { features: readonly MarketFeature[] }) =>
    cluster.features
      .map((feature) => feature.id)
      .sort()
      .join("/");
  function draw() {
    root.append(probe);
    sizes = new Map();
    const clusters = nameWhereRoom(
      mergeTouching(
        marketFeatures(latest)
          .features.sort((a, b) => b.properties.count - a.properties.count)
          .map((feature) => ({
            position: map.project(feature.geometry.coordinates),
            features: [feature],
            named: false,
          })),
      ).sort((a, b) => total(b) - total(a)),
    );
    probe.remove();
    const maxClusterTotal = clusters[0] ? total(clusters[0]) : 0;
    const keys = new Set(clusters.map(markerKey));
    for (const [key, item] of markers)
      if (!keys.has(key)) {
        if (preview?.item === item) closePreview();
        item.marker.remove();
        markers.delete(key);
      }
    for (const cluster of clusters) {
      const key = markerKey(cluster);
      const [lead] = cluster.features;
      if (!lead) continue;
      let item = markers.get(key);
      if (!item) {
        const button = doc.createElement("button");
        button.type = "button";
        button.className = "market-marker";
        button.dataset.mapMarker = key;
        const created: MarkerItem = {
          button,
          features: cluster.features,
          marker: new gl.Marker({ element: button }).setLngLat(lead.geometry.coordinates).addTo(map),
        };
        button.addEventListener("mouseenter", () => openPreview(created));
        // eslint-disable-next-line no-restricted-syntax -- Marker focus only displays the loaded cluster preview; it performs no HTTP reads.
        button.addEventListener("focus", () => openPreview(created));
        button.addEventListener("blur", () => {
          if (preview?.item === created && !preview.element.matches(":hover")) closePreview();
        });
        button.addEventListener("click", () => {
          button.focus({ preventScroll: true });
          closePreview();
          if (new Set(created.features.map((feature) => feature.id)).size === 1 || map.getZoom() >= 11) {
            const leadIds = [...new Set(created.features.flatMap((feature) => feature.properties.leadIds))];
            const [only] = leadIds;
            if (leadIds.length === 1 && only !== undefined) selectLead(only);
            else openPicker(created);
            return;
          }
          framed = false;
          const bounds = new gl.LngLatBounds();
          for (const feature of created.features) bounds.extend(feature.geometry.coordinates);
          map.fitBounds(bounds, {
            padding: 65,
            maxZoom: 11,
            duration: view?.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 200,
          });
        });
        markers.set(key, created);
        item = created;
      }
      item.features = cluster.features;
      const title = cluster.features
        .map((feature) => `${feature.properties.key}: ${feature.properties.count}`)
        .join(" · ");
      const volume = total(cluster);
      const actionCount = actionTotal(cluster);
      const cellClass = classifyBivariateCell(volume, maxClusterTotal, actionCount / volume);
      item.button.dataset.biv = cellClass.code;
      label(item.button, cluster, cellClass.label);
      const name =
        new Set(cluster.features.map((feature) => feature.id)).size > 1 && map.getZoom() < 11
          ? `Zoom to markets · ${title}`
          : `${title} ${volume === 1 ? "lead" : "leads"}`;
      item.button.setAttribute("aria-label", `${name} · ${actionCount} ${actionCount === 1 ? "needs" : "need"} action`);
      const leadIds = cluster.features.flatMap((feature) => feature.properties.leadIds);
      item.button.dataset.leadIds = JSON.stringify(leadIds);
      item.button.setAttribute("aria-pressed", String(leadIds.includes(selected)));
    }
    updatePicker();
    updatePreview();
  }
  map.on("movestart", closePreview);
  map.on("moveend", draw);
  try {
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        map.off("idle", ready);
        map.off("error", failed);
        signal?.removeEventListener("abort", aborted);
      };
      const ready = () => {
        cleanup();
        resolve();
      };
      const failed = () => {
        cleanup();
        reject(new Error("Map unavailable"));
      };
      const aborted = () => {
        cleanup();
        reject(new DOMException("Map cancelled", "AbortError"));
      };
      map.on("idle", ready);
      map.on("error", failed);
      signal?.addEventListener("abort", aborted, { once: true });
      if (signal?.aborted) aborted();
    });
  } catch (error) {
    root.removeEventListener("mouseleave", leavePreview);
    doc.removeEventListener("keydown", dismissPreview);
    closePreview();
    map.off("movestart", closePreview);
    map.off("moveend", draw);
    map.off("resize", refit);
    themes?.disconnect();
    shell.destroy();
    throw error;
  }
  const legend = doc.createElement("div");
  legend.className = "territory-legend";
  legend.setAttribute("role", "img");
  legend.setAttribute("aria-label", "More leads from left to right. Higher share needing action from bottom to top.");
  legend.replaceChildren(
    ...childNodes([
      el("span", { class: "territory-legend-y" }, "Need action"),
      "\n    ",
      el(
        "div",
        { class: "territory-legend-grid" },
        BIVARIATE_GRID.map((code) =>
          el("span", { "data-biv": code }, el("span", { class: "territory-legend-code" }, code.toUpperCase())),
        ),
      ),
      "\n    ",
      el("span", { class: "territory-legend-x" }, "More leads"),
    ]),
  );
  root.after(legend);
  return {
    resize() {
      map.resize();
    },
    locate(lead: MarketLead) {
      return marketLocation(lead, places);
    },
    update(groups: readonly MarketGroup[], leadId: string) {
      latest = groups;
      selected = leadId;
      draw();
    },
    dispose() {
      root.removeEventListener("mouseleave", leavePreview);
      doc.removeEventListener("keydown", dismissPreview);
      closePreview();
      closePicker(false);
      legend.remove();
      map.off("movestart", closePreview);
      map.off("moveend", draw);
      map.off("resize", refit);
      themes?.disconnect();
      for (const item of markers.values()) item.marker.remove();
      shell.destroy();
    },
  };
}

// A lead's general location: the territory's own shapes drawn as a still picture with the lead's
// market marked, read once from the App's static data, so it needs no map library or tiles.
type Territory = { geometry: unknown; places: MarketPlace[] };
const territoryReads = new WeakMap<JsonFetch, Promise<Territory>>();
function readTerritory(fetchImpl: JsonFetch): Promise<Territory> {
  let read = territoryReads.get(fetchImpl);
  if (!read) {
    read = Promise.all([readJson(fetchImpl, TERRITORY_SHAPES), readJson(fetchImpl, MARKET_PLACES)]).then(
      ([geometry, places]) => ({ geometry, places: marketPlaces(places) }),
    );
    read.catch(() => territoryReads.delete(fetchImpl));
    territoryReads.set(fetchImpl, read);
  }
  return read;
}
type Frame = { west: number; east: number; south: number; north: number };
function locationFrame(places: readonly MarketPlace[], place: LocatedPlace): Frame {
  const points = [
    ...operatingTerritory
      .map((market) => marketLocation(market, places))
      .filter((item): item is LocatedPlace => item !== null),
    place,
  ].map((item) => item.position);
  const lons = points.map(([lon]) => lon),
    lats = points.map(([, lat]) => lat),
    pad = 0.35;
  return {
    west: Math.min(...lons) - pad,
    east: Math.max(...lons) + pad,
    south: Math.min(...lats) - pad,
    north: Math.max(...lats) + pad,
  };
}
// A shape's polygons: one for a Polygon, each of a MultiPolygon's.
function polygonsOf(geometry: unknown): LngLat[][][] {
  const coordinates = prop(geometry, "coordinates");
  if (!Array.isArray(coordinates)) return [];
  const polygons: unknown[] = prop(geometry, "type") === "Polygon" ? [coordinates] : coordinates;
  return polygons.map((polygon) =>
    Array.isArray(polygon) ? polygon.map((ring: unknown) => (Array.isArray(ring) ? ring.filter(isLngLat) : [])) : [],
  );
}
function locationPicture(doc: Document, geometry: unknown, frame: Frame, place: LocatedPlace) {
  const scale = 100,
    squeeze = Math.cos((((frame.north + frame.south) / 2) * Math.PI) / 180);
  const width = (frame.east - frame.west) * squeeze * scale,
    height = (frame.north - frame.south) * scale;
  const project = ([lon, lat]: LngLat) =>
    `${((lon - frame.west) * squeeze * scale).toFixed(1)} ${((frame.north - lat) * scale).toFixed(1)}`;
  const { svg } = domElements(doc);
  const picture = svg("svg", {
    viewBox: `0 0 ${width.toFixed(1)} ${height.toFixed(1)}`,
    class: "lead-location-map",
    role: "img",
    "aria-label": `${place.name}, ${place.state} on the territory map`,
  });
  picture.append(svg("rect", { class: "water", width: width.toFixed(1), height: height.toFixed(1) }));
  const inFrame = (rings: LngLat[][]) =>
    rings
      .flat()
      .some(
        ([lon, lat]) =>
          lon >= frame.west - 2 && lon <= frame.east + 2 && lat >= frame.south - 2 && lat <= frame.north + 2,
      );
  const features = prop(geometry, "features");
  const list: unknown[] = Array.isArray(features) ? features : [];
  for (const feature of list) {
    const shown = polygonsOf(prop(feature, "geometry")).filter(inFrame);
    if (!shown.length) continue;
    const d = shown.flatMap((rings) => rings.map((ring) => `M${ring.map(project).join("L")}Z`)).join("");
    const role = prop(prop(feature, "properties"), "role");
    picture.append(svg("path", { class: role === "territory" ? "land" : "context", d }));
  }
  const [x, y] = project(place.position).split(" ").map(Number);
  picture.append(
    svg("circle", { class: "area", cx: x, cy: y, r: 22 }),
    svg("circle", { class: "spot", cx: x, cy: y, r: 6 }),
  );
  return picture;
}
export async function renderLeadLocation(
  root: HTMLElement,
  lead: Partial<LeadRecord>,
  { fetchImpl = fetch }: { fetchImpl?: JsonFetch | undefined } = {},
): Promise<LocatedPlace | null> {
  const { geometry, places } = await readTerritory(fetchImpl);
  const doc = root.ownerDocument,
    { el } = domElements(doc);
  const place = marketLocation(lead, places),
    market = leadMarket(lead);
  root.replaceChildren(
    ...childNodes(
      place
        ? [
            locationPicture(doc, geometry, locationFrame(places, place), place),
            el("p", null, `${place.name}, ${place.state}`, el("small", null, " · Market area only")),
          ]
        : [
            el(
              "p",
              { class: "empty" },
              ...(market ? [market, el("small", null, " · Can't be shown on the map")] : ["Market not recorded"]),
            ),
          ],
    ),
  );
  return place;
}

type CoverageEntry = { href?: unknown; name?: unknown; missing?: unknown };
type Coverage = { known: CoverageEntry[]; upcoming: CoverageEntry[]; gaps: CoverageEntry[] };
type CoverageFetch = (
  path: string,
  init: { signal: AbortSignal },
) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
const entries = (value: unknown): value is Record<string, unknown>[] => Array.isArray(value) && value.every(isRecord);
function coverageOf(data: unknown): Coverage {
  const known = prop(data, "known"),
    upcoming = prop(data, "upcoming"),
    gaps = prop(data, "gaps");
  if (!entries(known) || !entries(upcoming) || !entries(gaps)) throw new Error("Coverage unavailable");
  return {
    known,
    upcoming,
    gaps: gaps.map(({ practice, missing }) => ({ ...(isRecord(practice) ? practice : {}), missing })),
  };
}

export function mountTerritoryCoverage(
  root: HTMLElement,
  request: CoverageFetch,
  getFilters: () => { market: string; specialty: string },
) {
  const doc = root.ownerDocument;
  const { el } = domElements(doc);
  const form = el("form", { class: "territory-coverage-filters" });
  const market = Object.assign(doc.createElement("input"), { name: "market" });
  const specialty = Object.assign(doc.createElement("input"), { name: "specialty" });
  const results = el("div", { "aria-live": "polite" });
  const toggle = el("summary", null, "Coverage");
  const section = doc.createElement("details");
  section.className = "territory-coverage";
  section.append(toggle, form, results);
  form.append(
    el("label", null, "Market or county", market),
    el("label", null, "Specialty", specialty),
    el("button", { type: "submit", class: "v2-btn v2-btn--secondary" }, "Show coverage"),
  );
  root.append(section);
  let active: AbortController | undefined;
  const PAGE_SIZE = 100;
  const render = ({ known, upcoming, gaps }: Coverage) => {
    function list(name: string, rows: readonly CoverageEntry[]) {
      const box = doc.createElement("details");
      box.append(el("summary", null, `${name} · ${rows.length}`));
      if (!rows.length) {
        box.append(el("p", null, "No records for this selection."));
        return box;
      }
      let shown = 0;
      let ul: HTMLElement | undefined;
      let more: HTMLElement | undefined;
      const appendPage = () => {
        if (!ul) {
          ul = el("ul");
          box.append(ul);
        }
        const slice = rows.slice(shown, shown + PAGE_SIZE);
        for (const { href, name: label, missing } of slice) {
          const path = typeof href === "string" && /^\/(leads|clients)(\/|\?)/.test(href) ? href : "/leads";
          ul.append(
            el(
              "li",
              null,
              el("a", { href: path }, typeof label === "string" || typeof label === "number" ? label : null),
              Array.isArray(missing) && missing.length ? ` · ${missing.join(", ")}` : "",
            ),
          );
        }
        shown += slice.length;
        if (more) more.remove();
        if (shown < rows.length) {
          const remaining = rows.length - shown;
          more = el(
            "button",
            { type: "button", class: "v2-btn v2-btn--secondary" },
            `Show ${Math.min(PAGE_SIZE, remaining)} more (${remaining} left)`,
          );
          more.addEventListener("click", appendPage);
          box.append(more);
        }
      };
      box.addEventListener("toggle", () => {
        if (box.open && !shown) appendPage();
      });
      return box;
    }
    const docHref = `/doc-chats#${new URLSearchParams({
      question:
        "Review recorded practice coverage for " +
        (market.value || "all markets") +
        " and " +
        (specialty.value || "all specialties") +
        ". Known: " +
        known.length +
        ". Upcoming: " +
        upcoming.length +
        ". Research gaps: " +
        gaps.length +
        ". Cite the records and list what we still need to verify.",
    })}`;
    results.replaceChildren(
      list("Known practices", known),
      list("Upcoming decisions", upcoming),
      list("Research gaps", gaps),
      el("a", { href: docHref }, "Ask Doc about coverage"),
    );
  };
  async function load() {
    active?.abort();
    const controller = new AbortController();
    active = controller;
    const query = new URLSearchParams({ market: market.value.trim(), specialty: specialty.value.trim() });
    results.replaceChildren(el("p", { role: "status" }, "Loading coverage…"));
    try {
      const response = await request(`/api/engine/opportunities/coverage?${query}`, { signal: controller.signal });
      if (!response.ok) throw new Error("Coverage unavailable");
      const data = await response.json();
      if (!controller.signal.aborted) render(coverageOf(data));
    } catch {
      if (!controller.signal.aborted)
        results.replaceChildren(el("p", { role: "alert" }, "Coverage is unavailable. Choose Show coverage to retry."));
    }
  }
  function close() {
    active?.abort();
    section.open = false;
    results.replaceChildren();
    market.value = "";
    specialty.value = "";
  }
  toggle.addEventListener("click", (event) => {
    event.preventDefault();
    if (section.open) return close();
    open();
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void load();
  });
  function open() {
    if (section.open) return;
    const filters = getFilters();
    market.value = filters.market;
    specialty.value = filters.specialty;
    section.open = true;
    void load();
  }
  return {
    open,
    close,
    dispose() {
      close();
      section.remove();
    },
  };
}
