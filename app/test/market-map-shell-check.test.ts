import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

type Listener = () => void;
type MapLibreStub = { Map: new (options: { container: HTMLElement }) => object; setWorkerUrl(): void };
type TerritoryMount = (
  root: HTMLElement,
  select: () => void,
  options: {
    signal: AbortSignal;
    markets: object[];
    loadMapLibre(): Promise<MapLibreStub>;
    fetchImpl(path: string): Promise<{ ok: boolean; json(): Promise<unknown> }>;
  },
) => Promise<unknown>;
function isTerritoryModule(value: unknown): value is { mountTerritoryMap: TerritoryMount } {
  return (
    typeof value === "object" &&
    value !== null &&
    "mountTerritoryMap" in value &&
    typeof value.mountTerritoryMap === "function"
  );
}
type MarketMapShellModule = {
  mountMarketMap: (
    root: HTMLElement,
    options: { style?: object; loadMapLibre(): Promise<MapLibreStub>; events?: { moveend(): void } },
  ) => { ready: Promise<unknown>; destroy(): void };
};
function isMarketMapShellModule(value: unknown): value is MarketMapShellModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "mountMarketMap" in value &&
    typeof value.mountMarketMap === "function"
  );
}
const marketMapShellModule: unknown = await import(import.meta.resolve("../src/ui/js/market-map-shell.ts"));
if (!isMarketMapShellModule(marketMapShellModule))
  throw new Error("Missing expected exports from ../src/ui/js/market-map-shell.ts");
const { mountMarketMap } = marketMapShellModule;

test("shared map lifecycle constructs once and removes listeners and renderer on disposal", async () => {
  const dom = new JSDOM("<div></div>"),
    root = required(dom.window.document.querySelector("div"));
  const maps: { options: { container: HTMLElement }; removed?: boolean }[] = [],
    events = new Map<string, Listener>();
  const gl = {
    setWorkerUrl() {},
    Map: class {
      declare options: { container: HTMLElement };
      declare removed?: boolean;
      constructor(options: { container: HTMLElement }) {
        this.options = options;
        maps.push(this);
      }
      on(name: string, listener: Listener) {
        events.set(name, listener);
      }
      off(name: string, listener: Listener) {
        assert.equal(events.get(name), listener);
        events.delete(name);
      }
      remove() {
        this.removed = true;
      }
    },
  };
  let moved = 0;
  const view = mountMarketMap(root, {
    style: { version: 8, sources: {}, layers: [] },
    loadMapLibre: async () => gl,
    events: { moveend: () => moved++ },
  });
  await view.ready;
  await view.ready;
  assert.equal(maps.length, 1);
  assert.equal(required(maps[0]).options.container, root);
  required(events.get("moveend"))();
  assert.equal(moved, 1);
  view.destroy();
  view.destroy();
  assert.equal(required(maps[0]).removed, true);
  assert.equal(events.size, 0);
  dom.window.close();
});

test("disposing while MapLibre loads never constructs a renderer", async () => {
  const dom = new JSDOM("<div></div>");
  let constructed = 0;
  const { promise: renderer, resolve: finish } = Promise.withResolvers<MapLibreStub>();
  const view = mountMarketMap(required(dom.window.document.querySelector("div")), {
    loadMapLibre: () => renderer,
  });
  view.destroy();
  finish({
    Map: class {
      constructor() {
        constructed++;
      }
    },
    setWorkerUrl() {},
  });
  await view.ready;
  assert.equal(constructed, 0);
  dom.window.close();
});

test("aborting a territory mount before its first painted frame removes the renderer and pending listeners", {
  timeout: 5000,
}, async () => {
  const territoryModule: unknown = await import(import.meta.resolve("../src/ui/js/leads-territory-map.ts"));
  if (!isTerritoryModule(territoryModule)) throw new Error("Missing territory mount");
  const { mountTerritoryMap } = territoryModule;
  const dom = new JSDOM("<div></div>"),
    events = new Map<string, Listener>(),
    maps: { removed?: boolean }[] = [];
  const controller = new AbortController();
  const gl = {
    setWorkerUrl() {},
    Map: class {
      declare removed?: boolean;
      constructor() {
        maps.push(this);
      }
      on(name: string, listener: Listener) {
        events.set(name, listener);
      }
      off(name: string, listener: Listener) {
        if (events.get(name) === listener) events.delete(name);
      }
      fitBounds() {}
      remove() {
        this.removed = true;
        events.clear();
      }
    },
  };
  const pending = mountTerritoryMap(required(dom.window.document.querySelector("div")), () => {}, {
    signal: controller.signal,
    markets: [],
    loadMapLibre: async () => gl,
    fetchImpl: async (path) => ({
      ok: true,
      json: async () => (path.endsWith(".json") ? [] : { type: "FeatureCollection", features: [] }),
    }),
  });
  while (!events.has("idle")) await new Promise((resolve) => setTimeout(resolve, 0));
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(maps.length, 1);
  assert.equal(required(maps[0]).removed, true);
  assert.equal(events.size, 0);
  dom.window.close();
});

function required<T>(value: T): NonNullable<T> {
  if (value == null) throw new Error("Expected fixture value");
  return value;
}
