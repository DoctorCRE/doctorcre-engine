import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { createAgent } from "@ui-sdk/react/agent";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { act } from "react";
import type { DealsBoardControlsState } from "../src/ui/deals-board-controls.tsx";

type ControlsModule = typeof import("../src/ui/deals-board-controls.tsx");

const compiled = await build({
  entryPoints: ["src/ui/deals-board-controls.tsx"],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  packages: "external",
  jsx: "automatic",
});
const output = compiled.outputFiles[0];
assert.ok(output);
const moduleBag: { exports: unknown } = { exports: {} };
new Function("require", "module", "exports", output.text)(createRequire(import.meta.url), moduleBag, moduleBag.exports);
// The bundle comes directly from src/ui/deals-board-controls.tsx in this checkout.
const { mountDealsBoardControls } = moduleBag.exports as ControlsModule;

function installDom() {
  const dom = new JSDOM("<!doctype html><html><body><div id='host'></div></body></html>", {
    url: "https://app.example.invalid/deals",
  });
  const win = dom.window;
  const previous = new Map<string, PropertyDescriptor | undefined>();
  const assign = (key: string, value: unknown) => {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  assign("window", win);
  assign("document", win.document);
  assign("navigator", win.navigator);
  assign("HTMLElement", win.HTMLElement);
  assign("HTMLButtonElement", win.HTMLButtonElement);
  assign("HTMLFieldSetElement", win.HTMLFieldSetElement);
  assign("HTMLFormElement", win.HTMLFormElement);
  assign("HTMLInputElement", win.HTMLInputElement);
  assign("HTMLLabelElement", win.HTMLLabelElement);
  assign("HTMLSelectElement", win.HTMLSelectElement);
  assign("HTMLSlotElement", win.HTMLSlotElement);
  assign("HTMLTextAreaElement", win.HTMLTextAreaElement);
  assign("SVGElement", win.SVGElement);
  assign("Element", win.Element);
  assign("Node", win.Node);
  assign("DocumentFragment", win.DocumentFragment);
  assign("ShadowRoot", win.ShadowRoot);
  assign("AbortController", win.AbortController);
  assign("AbortSignal", win.AbortSignal);
  assign("Event", win.Event);
  assign("KeyboardEvent", win.KeyboardEvent);
  assign("MouseEvent", win.MouseEvent);
  assign("PointerEvent", win.MouseEvent);
  assign("FocusEvent", win.FocusEvent);
  assign("CustomEvent", win.CustomEvent);
  assign("MutationObserver", win.MutationObserver);
  assign("getComputedStyle", win.getComputedStyle.bind(win));
  assign("requestAnimationFrame", (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
  assign("cancelAnimationFrame", () => {});
  assign(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // Stub top-layer popover and layout APIs absent from jsdom.
  Object.defineProperty(win.HTMLElement.prototype, "showPopover", {
    configurable: true,
    value(this: HTMLElement) {
      this.setAttribute("data-popover-open", "");
    },
  });
  Object.defineProperty(win.HTMLElement.prototype, "hidePopover", {
    configurable: true,
    value(this: HTMLElement) {
      this.removeAttribute("data-popover-open");
    },
  });
  Object.defineProperty(win.Element.prototype, "getAnimations", {
    configurable: true,
    value: () => [],
  });
  Object.defineProperty(win.Element.prototype, "scrollIntoView", {
    configurable: true,
    value: () => {},
  });
  Object.defineProperty(win.Element.prototype, "checkVisibility", {
    configurable: true,
    value(this: Element) {
      return !this.closest("[hidden]");
    },
  });
  Object.defineProperty(win.Element.prototype, "getClientRects", {
    configurable: true,
    value: () => [],
  });
  win.document.elementFromPoint = () => null;
  win.document.elementsFromPoint = () => [];
  const style = win.document.createElement("style");
  style.textContent = "[popover] { display: block !important }";
  win.document.head.append(style);
  assign("__UI_SDK_STRICT__", true);

  return {
    dom,
    host: win.document.getElementById("host"),
    cleanup() {
      dom.window.close();
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

async function flush(work: () => void | Promise<void> = () => {}): Promise<void> {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(async () => {
      await work();
    });
  } finally {
    if (previous === undefined) Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    else Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
}

const baseState = (): DealsBoardControlsState => ({
  owners: [
    { value: "all", label: "All" },
    { value: "joe", label: "Joe" },
    { value: "dell", label: "Dell" },
  ],
  owner: "all",
  view: "board",
  timelineEnabled: true,
  attention: false,
  attentionCount: 5,
  filters: [],
  lanes: { parked: { count: 2, shown: false }, closed: { count: 0, shown: false } },
  listOptionsVisible: false,
  groupBy: "phase",
  columns: [],
});

async function mountRecording(host: HTMLElement, initial: DealsBoardControlsState) {
  const events: string[] = [];
  let state = initial;
  let handle: ReturnType<typeof mountDealsBoardControls> | undefined;
  const set = (next: Partial<DealsBoardControlsState>, event: string) => {
    events.push(event);
    state = { ...state, ...next };
    handle?.update(state);
  };
  await flush(() => {
    handle = mountDealsBoardControls(host, state, {
      onOwnerChange: (owner) => set({ owner }, `owner:${owner}`),
      onViewChange: (view) => set({ view, listOptionsVisible: view === "list" }, `view:${view}`),
      onAttentionToggle: (attention) => set({ attention }, `attention:${attention}`),
      onFilterChange: (filter, on) =>
        set(
          {
            filters: on ? [...new Set([...state.filters, filter])] : state.filters.filter((entry) => entry !== filter),
          },
          `filter:${filter}:${on}`,
        ),
      onClearFilters: () => set({ filters: [] }, "clear"),
      onLaneToggle: (lane, shown) =>
        set(
          { lanes: state.lanes && { ...state.lanes, [lane]: { ...state.lanes[lane], shown } } },
          `lane:${lane}:${shown}`,
        ),
      onGroupByChange: (groupBy) => set({ groupBy }, `group:${groupBy}`),
      onColumnChange: (column, checked) =>
        set(
          { columns: checked ? [...new Set([...state.columns, column])] : state.columns.filter((c) => c !== column) },
          `col:${column}:${checked}`,
        ),
    });
  });
  assert.ok(handle);
  return { events, handle, current: () => state };
}

const checkbox = (root: ParentNode, label: string) =>
  [...root.querySelectorAll<HTMLElement>('[data-slot="checkbox"]')].find((node) =>
    node.closest('[data-slot="field"]')?.textContent?.includes(label),
  );

test("the Deals band changes view, owner, attention, filters and lanes in one click each", async (t) => {
  const { dom, host, cleanup } = installDom();
  assert.ok(host);
  const { events, handle } = await mountRecording(host, baseState());
  t.after(async () => {
    await flush(() => handle.unmount());
    cleanup();
  });
  const doc = dom.window.document;

  const view = [...host.querySelectorAll<HTMLButtonElement>('#dealView button[data-slot="toggle"]')];
  assert.deepEqual(
    view.map((button) => button.textContent),
    ["Board", "List", "Timeline"],
  );
  assert.equal(view[0]?.getAttribute("aria-pressed"), "true");

  const owners = [...host.querySelectorAll<HTMLButtonElement>('#boardChips button[data-slot="toggle"]')];
  assert.deepEqual(
    owners.map((button) => button.textContent),
    ["All", "Joe", "Dell"],
  );
  await flush(() => owners[1]?.click());
  assert.equal(owners[1]?.getAttribute("aria-pressed"), "true");

  const attention = host.querySelector<HTMLButtonElement>("#attentionToggle");
  assert.ok(attention);
  assert.match(attention.textContent ?? "", /^Needs attention 5$/);
  assert.ok(attention.querySelector('.deals-icon svg[aria-hidden="true"]'));
  await flush(() => attention.click());
  assert.equal(attention.getAttribute("aria-pressed"), "true");

  const filter = host.querySelector<HTMLButtonElement>(
    '#dealFilterOpen[data-shortcut-filter][data-slot="popover-trigger"]',
  );
  assert.ok(filter);
  await flush(() => filter.click());
  const noStep = checkbox(doc, "No next step");
  assert.ok(noStep, "Filter lists No next step");
  await flush(() => noStep.click());
  assert.equal(noStep.getAttribute("aria-checked"), "true");
  assert.equal(host.querySelector(".deals-chips .v2-chip")?.textContent, "No next step");
  assert.ok(
    host.querySelector(".deals-chips")?.textContent?.includes("Clear"),
    "Clear shows while a filter is applied",
  );
  await flush(() =>
    host.querySelector<HTMLButtonElement>('.v2-chip button[aria-label="Remove No next step"]')?.click(),
  );
  assert.equal(host.querySelector(".deals-chips"), null, "chips and Clear leave with the last filter");

  await flush(() => view[1]?.click());
  const display = host.querySelector<HTMLButtonElement>('#dealDisplayOpen[aria-label="Display options"]');
  assert.ok(display);
  await flush(() => display.click());
  const parked = checkbox(doc, "Parked · 2");
  assert.ok(parked, "Display names the Parked lane with its count");
  assert.equal(checkbox(doc, "Closed · 0")?.getAttribute("aria-checked"), "false");
  assert.ok(checkbox(doc, "Market"), "List view adds its columns to Display");
  await flush(() => parked.click());

  assert.deepEqual(events, [
    "owner:joe",
    "attention:true",
    "filter:no-next-step:true",
    "filter:no-next-step:false",
    "view:list",
    "lane:parked:true",
  ]);
});

test("Deals band controls expose named agent-ready controls through ui-sdk agent bridge", async (t) => {
  const { host, cleanup } = installDom();
  assert.ok(host);
  const agent = createAgent();
  const { handle, current } = await mountRecording(host, baseState());
  t.after(async () => {
    await flush(() => handle.unmount());
    cleanup();
  });

  const components = agent.snapshot().filter((entry) => !entry.offPage && entry.component !== "more");
  for (const entry of components) assert.ok(entry.label, `${entry.component} ${entry.ref} has an accessible label`);
  const labels = components.map((entry) => entry.label);
  for (const expected of ["Deal view", "Deal owner", "Needs attention, 5", "Display options"]) {
    assert.ok(labels.includes(expected), `${expected} is visible in agent snapshot (${labels.join(", ")})`);
  }
  const result = await agent.act({
    steps: [
      { ref: "Deal owner", action: "setValue", args: [["dell"]] },
      { ref: "Needs attention, 5", action: "toggle" },
    ],
  });
  await flush();
  assert.equal(result.ok, true, result.error?.message ?? "agent act succeeded");
  assert.equal(current().owner, "dell");
  assert.equal(current().attention, true);
});

test("the view control omits Timeline until the board reads from the Engine", async (t) => {
  const { host, cleanup } = installDom();
  assert.ok(host);
  const { handle, current } = await mountRecording(host, { ...baseState(), timelineEnabled: false });
  t.after(async () => {
    await flush(() => handle.unmount());
    cleanup();
  });
  const views = () => [...host.querySelectorAll("#dealView button")].map((button) => button.textContent);
  assert.deepEqual(views(), ["Board", "List"]);
  await flush(() => handle.update({ ...current(), timelineEnabled: true }));
  assert.deepEqual(views(), ["Board", "List", "Timeline"]);
});
