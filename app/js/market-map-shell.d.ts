type Camera = { center: [number, number]; zoom: number; duration: number };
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
};
export type MapLibre = {
  Marker: new (options: { element: HTMLElement }) => MapMarker;
};
export declare function mountMarketMap(
  root: HTMLElement,
  options?: {
    style?: unknown;
    loadMapLibre?: (() => Promise<MapLibre>) | undefined;
    events?: Record<string, () => void>;
    signal?: AbortSignal;
  },
): { ready: Promise<{ map: MarketMap; gl: MapLibre } | null>; destroy(): void };
