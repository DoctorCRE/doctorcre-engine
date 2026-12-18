type Camera = { center: [number, number]; zoom: number; duration: number };
type MapListener = () => void;
export type MapMarker = {
  setLngLat(position: [number, number]): MapMarker;
  addTo(map: MarketMap): MapMarker;
  remove(): void;
};
export type MarketMap = {
  flyTo(camera: Camera): void;
  jumpTo(camera: Camera): void;
  getBounds(): { toArray(): [[number, number], [number, number]] };
  resize(): void;
  on(name: string, listener: MapListener): void;
  off(name: string, listener: MapListener): void;
  remove(): void;
};
export type MapLibre<M extends MarketMap = MarketMap> = {
  Marker: new (options: { element: HTMLElement }) => MapMarker;
  Map: new (options: Record<string, unknown>) => M;
  setWorkerUrl(url: string): void;
};
type MarketMapOptions<G> = {
  style?: unknown;
  loadMapLibre?: (() => Promise<G>) | undefined;
  events?: Record<string, MapListener>;
  signal?: AbortSignal | undefined;
  interactive?: boolean;
  center?: [number, number];
  zoom?: number;
};

const distribution = new URL("../tours/vendor/maplibre-gl-6.4.1/", import.meta.url);
// A variable specifier keeps the vendored engine out of every bundle that imports this shell.
const engine = "../tours/vendor/maplibre-gl-6.4.1/maplibre-gl.mjs";
// Each caller declares the part of the vendored MapLibre API it uses.
function loadVendoredMapLibre<G>(): Promise<G> {
  return import(new URL(engine, import.meta.url).href);
}

function addStylesheet(doc: Document) {
  const stylesheet = new URL("maplibre-gl.css", distribution).pathname;
  const links = [...doc.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];
  if (links.some((link) => new URL(link.href).pathname === stylesheet)) return;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = stylesheet;
  doc.head.append(link);
}

export function mountMarketMap<M extends MarketMap = MarketMap, G extends MapLibre<M> = MapLibre<M>>(
  root: HTMLElement,
  { loadMapLibre = loadVendoredMapLibre, events = {}, signal, ...options }: MarketMapOptions<G> = {},
): { ready: Promise<{ map: M; gl: G } | null>; destroy(): void } {
  let map: M | null = null;
  let destroyed = signal?.aborted || false;
  function destroy() {
    if (destroyed) return;
    destroyed = true;
    signal?.removeEventListener("abort", destroy);
    if (!map) return;
    for (const [name, listener] of Object.entries(events)) map.off(name, listener);
    map.remove();
  }
  if (!destroyed) signal?.addEventListener("abort", destroy, { once: true });
  const ready = (async () => {
    if (destroyed) return null;
    addStylesheet(root.ownerDocument);
    const gl = await loadMapLibre();
    if (destroyed) return null;
    gl.setWorkerUrl(new URL("maplibre-gl-worker.mjs", distribution).href);
    const mounted = new gl.Map({
      center: [-87.3, 30.5],
      zoom: 8,
      attributionControl: false,
      ...options,
      container: root,
    });
    map = mounted;
    for (const [name, listener] of Object.entries(events)) mounted.on(name, listener);
    return { map: mounted, gl };
  })().catch((error: unknown) => {
    destroy();
    throw error;
  });
  return { ready, destroy };
}
