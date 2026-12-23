import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import test from "node:test";
import type { Page, Route } from "playwright";
import { uiAssets } from "../scripts/ui-bundle.ts";
import { chromium } from "./browser-harness.ts";
import { chooseFilter, routeLeads } from "./leads-browser-fixture.ts";
import { emptyQuietFollowUps, id, lead, workspace } from "./leads-workspace-fixture.ts";
import { required } from "./test-values.ts";

const mapSource = "src/ui/js/leads-territory-map.ts";
const markersLine = "const markers = new Map<string, MarkerItem>();";
// The built territory map with a statement injected before its marker table.
async function territoryAsset(statement: string) {
  const source = await readFile(new URL(`../${mapSource}`, import.meta.url), "utf8");
  assert.ok(source.includes(markersLine), "Fixture must find the marker table");
  const assets = await uiAssets((path) =>
    path === mapSource
      ? Promise.resolve(source.replace(markersLine, `${statement} ${markersLine}`))
      : readFile(new URL(`../${path}`, import.meta.url)),
  );
  return required(assets.get("js/ui-leads-territory-map.generated.js"));
}

const renderedText = "innerText";

type LngLat = [number, number];
type Camera = { center: LngLat; zoom: number };
type MapRenderer = {
  loaded(): boolean;
  queryRenderedFeatures(options: { layers: string[] }): unknown[];
  getBounds(): { toArray(): [LngLat, LngLat] };
  getCenter(): { toArray(): LngLat };
  getZoom(): number;
  project(point: LngLat): { x: number; y: number };
  getContainer(): HTMLElement;
  once(event: string): Promise<unknown>;
  jumpTo(camera: Camera): unknown;
};
declare const territoryRenderer: MapRenderer;
declare const leadsRenderer: MapRenderer;
declare const leadsResized: Promise<unknown>;
declare const leadsInitialBounds: unknown;

test("lead tasks defer map assets until keyboard reveal and retain filters", async (t) => {
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const requests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (/maplibre|leads-territory\.geojson|leads-market-locations\.json/.test(path)) requests.push(path);
  });
  await routeLeads(page);
  await page.goto("http://localhost/leads");
  await page.locator("#leadBoard [data-lead-id]").first().waitFor();
  await chooseFilter(page, "market", "Mobile, AL");
  const ids = () =>
    page.locator("#leadBoard [data-lead-id]").evaluateAll((nodes) => nodes.map((node) => node.dataset.leadId));
  const before = await ids();
  assert.deepEqual<string[]>(requests, [], "opening and filtering leads must not request map assets");
  await page.getByRole("button", { name: "Show territory", exact: true }).focus();
  await page.keyboard.press("Enter");
  await page.locator(".market-marker").first().waitFor();
  assert.equal(await page.getByText("Recorded territory conditions").count(), 0);
  assert.equal(await page.locator("#marketFilter").inputValue(), "Mobile, AL");
  assert.deepEqual(await ids(), before);
  assert.equal(requests.filter((path) => path.endsWith("leads-territory.geojson")).length, 1);
  assert.equal(requests.filter((path) => path.endsWith("leads-market-locations.json")).length, 1);
  assert.ok(requests.some((path) => path.endsWith("maplibre-gl.mjs")));
  const canvas = await page.locator("#territoryMap canvas").elementHandle();
  await chooseFilter(page, "market", "");
  await page.locator("#refreshBoard").click();
  await page.locator('#leadBoard[aria-busy="false"]').waitFor();
  assert.equal(await canvas.evaluate((node) => node.isConnected), true);
  assert.equal(requests.filter((path) => path.endsWith("leads-territory.geojson")).length, 1);
});

test("phone territory markers appear only after the Census map is painted", async (t) => {
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await routeLeads(page);
  // Observe the real renderer through its public read methods without changing its scheduling.
  const body = await territoryAsset("globalThis.territoryRenderer = map;");
  await page.route("**/js/ui-leads-territory-map.generated.js{,?v=*}", (route) =>
    route.fulfill({ contentType: "text/javascript", body }),
  );
  await page.goto("http://localhost/leads");
  await page.getByRole("button", { name: "Show territory", exact: true }).click();
  await page.locator(".market-marker").first().waitFor({ state: "attached" });
  const painted = await page.evaluate(() => ({
    loaded: territoryRenderer.loaded(),
    land: territoryRenderer.queryRenderedFeatures({ layers: ["land"] }).length,
  }));
  assert.equal(painted.loaded, true, "a DOM marker must not claim that an unpainted map is ready");
  assert.ok(painted.land > 0, "the Gulf states are painted before the first marker is exposed");
});

for (const width of [1440, 390])
  for (const reversed of [false, true])
    test(`shared market location membership is order independent at ${width}px (reversed=${reversed})`, async (t) => {
      const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: "reduce" });
      const board = workspace();
      board.leads = [
        lead(1, { market: { id: "example-market", name: "Synthetic shared market" } }),
        lead(2, { market: { id: "example-market", name: "Synthetic shared market" }, city: null, state: null }),
      ];
      if (reversed) board.leads.reverse();
      await routeLeads(page, { getBoard: () => board });
      await page.goto("http://localhost/leads");
      await page.getByRole("button", { name: "Show territory", exact: true }).click();
      await page.locator(".market-marker").first().waitFor();
      const located = await page
        .locator(".market-marker")
        .evaluateAll((nodes) => nodes.flatMap((node) => JSON.parse(String(node.dataset.leadIds))));
      assert.deepEqual(located, [id(1)], "only the located lead belongs to a marker");
      assert.equal(await page.locator('[data-market="Synthetic shared market"] .v2-count')[renderedText](), "2");
      assert.deepEqual(
        await page
          .locator("#leadBoard [data-lead-id]")
          .evaluateAll((nodes) => nodes.map((node) => node.dataset.leadId).sort()),
        [id(1), id(2)],
      );
      assert.equal(await page.locator(".market-marker b")[renderedText](), "1");
    });

for (const width of [1440, 390])
  test(`a lead served with a city and no state shows on the map with its city's count at ${width}px`, async (t) => {
    const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: "reduce" });
    const board = { ...workspace(), leads: [1, 2].map((n) => lead(n, { city: "Crestview", state: null })) };
    await routeLeads(page, { getBoard: () => board });
    await page.goto("http://localhost/leads");
    await page.getByRole("button", { name: "Show territory", exact: true }).click();
    const marker = page.locator(".market-marker");
    await marker.waitFor();
    assert.deepEqual(
      await marker.evaluate((node) => {
        const count = node.querySelector("b");
        if (!count) throw Error("Expected a marker count");
        return [node.querySelector("span")?.textContent, count.textContent];
      }),
      ["Crestview", "2"],
    );
  });

test("phone All stages count describes the destination membership", async (t) => {
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 390, height: 1000 },
    hasTouch: true,
    reducedMotion: "reduce",
  });
  const board = { ...workspace(), leads: [lead(1), lead(2, { stage: "qualified" }), lead(3, { stage: "engaged" })] };
  await routeLeads(page, { getBoard: () => board });
  await page.goto("http://localhost/leads");
  await page.locator("#leadBoard [data-lead-id]").first().waitFor();
  await chooseFilter(page, "stage", "new");
  const label = await page.locator('#stageFilter option[value=""]')[renderedText]();
  await chooseFilter(page, "stage", "");
  const count = await page.locator("#leadBoard [data-lead-id]:visible").count();
  assert.equal(count, 3);
  assert.equal(label, `All stages · ${count}`);
});

for (const width of [1440, 390])
  test(`map marker and board select the same lead and retain an unlocated lead at ${width}px`, async (t) => {
    const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: "reduce" });
    const board = workspace();
    board.leads = [lead(1), lead(2, { city: "Synthetic Unlocated" })];
    await routeLeads(page, { getBoard: () => board });
    await page.goto("http://localhost/leads");
    await page.getByRole("button", { name: "Show territory", exact: true }).click();
    await page.locator(".market-marker").first().waitFor();
    await page.locator(".market-marker").click();
    await page.locator("#detailStage").waitFor();
    assert.equal(
      await page.locator('#leadBoard [data-lead-id]:has(.lead-open[aria-pressed="true"])').getAttribute("data-lead-id"),
      id(1),
    );
    assert.equal(await page.locator('.market-marker[aria-pressed="true"]').count(), 1);
    await page.locator("#closeDetail").click();
    if (process.env.LEADS_MAP_SCREENSHOT_DIR) {
      await mkdir(process.env.LEADS_MAP_SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: `${process.env.LEADS_MAP_SCREENSHOT_DIR}/leads-map-${width}.png`, fullPage: true });
    }
    await page.locator(`#leadBoard [data-lead-id="${id(2)}"] .lead-open`).click();
    await page.locator("#detailStage").waitFor();
    assert.equal(
      await page.locator('#leadBoard [data-lead-id]:has(.lead-open[aria-pressed="true"])').getAttribute("data-lead-id"),
      id(2),
    );
    assert.equal(await page.locator('.market-marker[aria-pressed="true"]').count(), 0);
  });

for (const width of [1440, 390])
  test(`all stage view has identical visible map and list membership at ${width}px`, async (t) => {
    const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: "reduce" });
    const board = workspace();
    board.leads = [lead(1), lead(2, { stage: "qualified", city: "Mobile", state: "AL" })];
    await routeLeads(page, { getBoard: () => board });
    await page.goto("http://localhost/leads");
    await page.getByRole("button", { name: "Show territory", exact: true }).click();
    await page.locator(".market-marker").first().waitFor();
    assert.equal(await page.locator("#leadBoard [data-lead-id]:visible").count(), 2);
  });

const exposeRenderer = (page: Page) =>
  page.route("**/maplibre-gl.mjs{,?v=*}", (route: Route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `
  export * from './maplibre-gl.mjs?provider';
  import { Map as ProviderMap } from './maplibre-gl.mjs?provider';
  export class Map extends ProviderMap {
    constructor(options) { super(options); globalThis.leadsRenderer = this; }
    fitBounds(bounds, options) {
      globalThis.leadsInitialBounds ??= bounds.toArray ? bounds.toArray() : bounds;
      return super.fitBounds(bounds, options);
    }
  }
`,
    }),
  );
const territoryMarkets = [
  "Mobile",
  "Daphne",
  "Fairhope",
  "Orange Beach",
  "Gulf Shores",
  "Dothan",
  "Pensacola",
  "Pace",
  "Milton",
  "Gulf Breeze",
  "Navarre",
  "Crestview",
  "Niceville",
  "Fort Walton Beach",
  "Destin",
  "Miramar Beach",
  "Freeport",
  "Panama City Beach",
  "Panama City",
  "Tallahassee",
];
async function territoryFrame(page: Page) {
  const places = JSON.parse(await readFile(new URL("../data/leads-market-locations.json", import.meta.url), "utf8"));
  const points = territoryMarkets.map(
    (name) =>
      places.find((place: { name: string; state: string }) => place.name === name && ["AL", "FL"].includes(place.state))
        .position,
  );
  return page.evaluate(
    (points: LngLat[]) => ({
      bounds: leadsRenderer.getBounds().toArray(),
      zoom: leadsRenderer.getZoom(),
      places: points.map((point) => {
        const p = leadsRenderer.project(point);
        return { x: p.x, y: p.y };
      }),
      width: leadsRenderer.getContainer().clientWidth,
      height: leadsRenderer.getContainer().clientHeight,
    }),
    points,
  );
}
const territoryMarkers = (page: Page) =>
  page.locator(".market-marker").evaluateAll((nodes) =>
    nodes
      .map((node) => {
        const count = node.querySelector("b");
        if (!count) throw Error("Expected a marker count");
        return {
          name: node.querySelector("span")?.textContent ?? null,
          count: count.textContent,
          leads: JSON.parse(String(node.dataset.leadIds)).length,
          label: node.getAttribute("aria-label"),
          cell: node.dataset.biv,
        };
      })
      .sort((a, b) => a.leads - b.leads),
  );
const nearbyCities = () => ({
  ...workspace(),
  leads: [
    lead(1, { city: "Daphne", state: "AL" }),
    lead(2, { city: "Daphne", state: "AL" }),
    lead(3, { city: "Fairhope", state: "AL" }),
    lead(4, { city: "Dothan", state: "AL" }),
  ],
});

for (const width of [1440, 390])
  test(`the territory palette, merged counts, and legend agree at ${width}px`, async (t) => {
    const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: "reduce" });
    const board = nearbyCities();
    required(board.leads[0]).owner = "example-partner";
    required(board.leads[2]).owner = "example-partner";
    required(board.leads[3]).owner = "example-partner";
    await routeLeads(page, {
      getBoard: () => board,
      getQuiet: () => ({
        ...emptyQuietFollowUps(),
        proposals: [
          {
            subject_type: "lead",
            subject_id: id(1),
            ref: null,
            name: "Example lead",
            basis: "last_contact",
            anchor_on: "2026-08-01",
            due_on: "2026-09-15",
            days_overdue: 2,
            owner: "example-partner",
          },
        ],
      }),
    });
    await page.goto("http://localhost/leads");
    const legend = page.locator("#territoryMapFrame .territory-legend");
    assert.equal(await legend.count(), 0);
    await page.getByRole("button", { name: "Show territory", exact: true }).click();
    await page.locator('.market-marker[data-biv="c3"]').waitFor();
    assert.deepEqual(await territoryMarkers(page), [
      { name: "Dothan", count: "1", leads: 1, label: "Dothan, AL: 1 leads · 0 need action", cell: "a1" },
      {
        name: null,
        count: "3",
        leads: 3,
        label: "Zoom to markets · Daphne, AL: 2 · Fairhope, AL: 1 · 2 need action",
        cell: "c3",
      },
    ]);
    assert.match(await legend[renderedText](), /Need action[\s\S]*More leads/);
    assert.deepEqual(await legend.locator("[data-biv]").evaluateAll((nodes) => nodes.map((node) => node.dataset.biv)), [
      "c1",
      "c2",
      "c3",
      "b1",
      "b2",
      "b3",
      "a1",
      "a2",
      "a3",
    ]);
    for (const [theme, assist, fill] of [
      ["dark", "off", "rgb(219, 204, 219)"],
      ["light", "off", "rgb(33, 0, 58)"],
      ["dark", "on", "rgb(199, 199, 173)"],
      ["light", "on", "rgb(16, 0, 0)"],
    ] as const) {
      await page.evaluate(
        ([theme, assist]) => Object.assign(document.documentElement.dataset, { theme, colorAssist: assist }),
        [theme, assist],
      );
      const marker = page.locator('.market-marker[data-biv="c3"]');
      assert.equal(await marker.locator("b")[renderedText](), "3");
      assert.equal(await marker.evaluate((node) => getComputedStyle(node).backgroundColor), fill);
      assert.equal(
        await legend.locator('[data-biv="c3"]').evaluate((node) => getComputedStyle(node).backgroundColor),
        fill,
      );
      assert.equal(await legend.locator(".territory-legend-code:visible").count(), assist === "on" ? 9 : 0);
      assert.equal(
        await marker.locator("b").evaluate((node) => getComputedStyle(node, "::after").content),
        assist === "on" ? '"C3"' : "none",
      );
      assert.equal(
        await legend.evaluate((node) => {
          const rect = node.getBoundingClientRect();
          const frame = document.getElementById("territoryMap");
          if (!frame) throw Error("Expected the territory map");
          const map = frame.getBoundingClientRect();
          return rect.top >= map.bottom && rect.left >= 0 && rect.right <= innerWidth;
        }),
        true,
      );
    }
    await page.locator('.market-marker[data-biv="c3"]').focus();
    const preview = page.getByRole("tooltip");
    assert.match(await preview[renderedText](), /2 need action/);
    assert.equal(
      await preview.evaluate((node) => {
        const legend = document.querySelector(".territory-legend");
        if (!legend) throw Error("Expected the territory legend");
        return node.getBoundingClientRect().bottom <= legend.getBoundingClientRect().top;
      }),
      true,
    );
  });

for (const width of [1440, 390])
  test(`a resize refits the whole territory but keeps a partner's zoom at ${width}px`, async (t) => {
    const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: "reduce" });
    await routeLeads(page, { getBoard: nearbyCities });
    await exposeRenderer(page);
    await page.goto("http://localhost/leads");
    await page.getByRole("button", { name: "Show territory", exact: true }).click();
    await page.locator(".market-marker").first().waitFor();
    const resize = async (size: { width: number; height: number }) => {
      await page.evaluate(() => {
        Object.assign(globalThis, { leadsResized: leadsRenderer.once("resize") });
      });
      await page.setViewportSize(size);
      await page.evaluate(() => leadsResized);
    };
    const opening = await territoryFrame(page);
    await resize({ width: width - 60, height: 1000 });
    const narrowed = await territoryFrame(page);
    assert.notEqual(narrowed.width, opening.width, "the map frame changed size");
    assert.ok(
      narrowed.places.every((p) => p.x >= 0 && p.x <= narrowed.width && p.y >= 0 && p.y <= narrowed.height),
      JSON.stringify(narrowed),
    );
    await page.getByRole("button", { name: /^Zoom to markets/ }).click();
    await page.locator(".market-marker:has(span)").first().waitFor();
    const zoomed = await page.evaluate(() => ({
      center: leadsRenderer.getCenter().toArray(),
      zoom: leadsRenderer.getZoom(),
    }));
    assert.ok(zoomed.zoom > narrowed.zoom + 2, JSON.stringify(zoomed));
    await resize({ width, height: 1000 });
    assert.deepEqual(
      await page.evaluate(() => ({ center: leadsRenderer.getCenter().toArray(), zoom: leadsRenderer.getZoom() })),
      zoomed,
    );
  });

const matrixBoard = () => ({
  ...workspace(),
  leads: [
    lead(1),
    lead(2, { stage: "qualified", owner: "example-partner", city: "Mobile", state: "AL" }),
    lead(3, { stage: "outreach_active", owner: "other" }),
    lead(4, { stage: "engaged", owner: "example-partner", city: "Synthetic Unlocated" }),
    lead(5, { stage: "nurture_drip", owner: "other" }),
    lead(6, { stage: "opportunity", owner: "example-partner", city: "Mobile", state: "AL" }),
    lead(7, { stage: "archived", owner: "other", city: "Synthetic Unlocated" }),
    lead(8, { stage: "closed_lost", city: "Mobile", state: "AL" }),
    lead(9, { suppressed: true }),
    lead(10, { client_id: id(900) }),
    lead(11, { stage: "closed_won" }),
    lead(12, { merged_into: id(1) }),
    lead(13, { deleted_at: "2026-10-01T16:00:00Z" }),
    lead(14, { do_not_contact: true }),
    lead(15, { city: null, state: null }),
    lead(16, { city: "Westlake" }),
  ],
});
type FilterCase = [string, number[]];
const all = [1, 2, 3, 4, 5, 6, 7, 8, 15, 16];
const stageCases: FilterCase[] = [
  ["", [1, 2, 3, 4, 5, 6, 8, 15, 16]],
  ["new", [1, 15, 16]],
  ["qualified", [2]],
  ["outreach_active", [3]],
  ["engaged", [4]],
  ["nurture_drip", [5, 8]],
  ["opportunity", [6]],
  ["archived", [7]],
];
const ownerCases: FilterCase[] = [
  ["", all],
  ["example-partner", [2, 4, 6]],
  ["other", [3, 5, 7]],
];
const marketCases: FilterCase[] = [
  ["", all],
  ["Pensacola, FL", [1, 3, 5]],
  ["Mobile, AL", [2, 6, 8]],
  ["Synthetic Unlocated, FL", [4, 7]],
  ["Leads without a market", [15]],
  ["Westlake, FL", [16]],
];
const searchCases: FilterCase[] = [
  ["", all],
  [" EXAMPLE 1 ", [1, 15, 16]],
  ["Dental", all],
  ["Mobile", [2, 6, 8]],
  ["zzzero", []],
];
const cases = stageCases.flatMap(([stage, stageIds]) =>
  ownerCases.flatMap(([owner, ownerIds]) =>
    marketCases.flatMap(([market, marketIds]) =>
      searchCases.map(([search, searchIds]) => ({
        stage,
        owner,
        market,
        search,
        expected: stageIds
          .filter((n) => ownerIds.includes(n) && marketIds.includes(n) && searchIds.includes(n))
          .map(id)
          .sort(),
      })),
    ),
  ),
);

for (const width of [1440, 390])
  test(`market counts, map markers and board IDs match all ${cases.length} filter combinations at ${width}px`, async (t) => {
    const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: "reduce" });
    const errors: string[] = [],
      writes: unknown[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await routeLeads(page, { getBoard: matrixBoard, onWrite: (value) => writes.push(value) });
    await page.goto("http://localhost/leads");
    await page.getByRole("button", { name: "Show territory", exact: true }).click();
    await page.locator(".market-marker").first().waitFor();
    const canvas = await page.locator("#territoryMap canvas").elementHandle();
    // The computer List includes Nurture. The phone shows the board cohort until a stage is chosen.
    if (width > 760) await page.locator('[data-lead-view="list"]').click();
    const results = await page.evaluate((cases) => {
      const $ = (id: string) => {
        const node = document.getElementById(id);
        if (!node) throw Error(`Expected #${id}`);
        return node;
      };
      const set = (id: string, value: string, type = "change") => {
        const field = $(id);
        if (!(field instanceof HTMLInputElement || field instanceof HTMLSelectElement))
          throw Error(`Expected #${id} to be a form field`);
        field.value = value;
        $(id).dispatchEvent(new Event(type));
      };
      const ids = (selector: string) =>
        [...document.querySelectorAll<HTMLElement>(selector)].map((node) => node.dataset.leadId).sort();
      return cases.map((filters) => {
        set("stageFilter", filters.stage);
        const scope = document.querySelector<HTMLElement>(`#ownerScope [data-owner="${CSS.escape(filters.owner)}"]`);
        if (!scope) throw Error(`Expected the ${filters.owner} owner scope`);
        scope.click();
        set("marketFilter", filters.market);
        set("leadSearch", filters.search, "input");
        const cards = [...document.querySelectorAll<HTMLElement>("#leadBoard [data-lead-id]")].filter(
          (node) => node.getBoundingClientRect().width > 0,
        );
        const marketCount = [...document.querySelectorAll("#marketCounts .v2-count")].reduce(
          (n, node) => n + Number(node.textContent),
          0,
        );
        const markers = [...document.querySelectorAll<HTMLElement>(".market-marker")];
        const located = markers.flatMap((node) => JSON.parse(String(node.dataset.leadIds)));
        const selected = cards[0]?.dataset.leadId;
        const opener = cards[0]?.querySelector<HTMLElement>(".lead-open");
        if (opener === null) throw Error("Expected the first lead to open");
        opener?.click();
        const boardHighlight = ids('#leadBoard [data-lead-id]:has(.lead-open[aria-pressed="true"])');
        const markerHighlight = [...document.querySelectorAll<HTMLElement>('.market-marker[aria-pressed="true"]')]
          .flatMap((node) => JSON.parse(String(node.dataset.leadIds)))
          .includes(selected);
        const detail = $("leadDetail");
        if (!(detail instanceof HTMLDialogElement)) throw Error("Expected the lead detail dialog");
        detail.close();
        return {
          list: cards.map((node) => node.dataset.leadId).sort(),
          located: located.sort(),
          marketCount,
          boardHighlight,
          markerHighlight,
          selected,
          summary: $("leadCount").textContent,
        };
      });
    }, cases);
    for (let n = 0; n < cases.length; n++) {
      const filters = required(cases[n]);
      const result = required(results[n]),
        context = JSON.stringify(filters);
      const expected =
        width <= 760 && !filters.stage
          ? filters.expected.filter((value) => value !== id(5) && value !== id(8))
          : filters.expected;
      assert.deepEqual(result.list, expected, `visible list ${context}`);
      const knownLocations = [1, 2, 3, 5, 6, 8, 16].map(id);
      assert.deepEqual(
        result.located,
        expected.filter((value) => knownLocations.includes(value)),
        context,
      );
      assert.equal(result.marketCount, expected.length, context);
      assert.match(result.summary, new RegExp(`^${expected.length} leads?$`), context);
      const highlight = result.selected ? [result.selected] : [];
      assert.deepEqual(result.boardHighlight, highlight, context);
      assert.equal(
        result.markerHighlight,
        Boolean(result.selected && result.located.includes(result.selected)),
        context,
      );
    }
    assert.ok(await canvas.evaluate((node) => node.isConnected), "filtering preserves the renderer");
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  });

for (const width of [1440, 390])
  test(`marker selection survives matching filters and clears when excluded at ${width}px`, async (t) => {
    const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: "reduce" });
    const board = matrixBoard();
    await routeLeads(page, { getBoard: () => board });
    await page.goto("http://localhost/leads");
    await page.getByRole("button", { name: "Show territory", exact: true }).click();
    await page.locator(".market-marker").first().waitFor();
    await chooseFilter(page, "stage", "qualified");
    await page.getByRole("button", { name: "Mobile, AL: 1 leads · 0 need action", exact: true }).click();
    await page.locator("#detailStage").waitFor();
    assert.equal(await page.locator("#detailTitle")[renderedText](), "Dr. Example 2");
    await page.locator("#closeDetail").click();
    await chooseFilter(page, "stage", "");
    await chooseFilter(page, "owner", "example-partner");
    assert.equal(
      await page.locator('#leadBoard [data-lead-id]:has(.lead-open[aria-pressed="true"])').getAttribute("data-lead-id"),
      id(2),
    );
    assert.equal(await page.locator('.market-marker[aria-pressed="true"]').count(), 1);
    await chooseFilter(page, "owner", "other");
    assert.equal(await page.locator('#leadBoard [data-lead-id]:has(.lead-open[aria-pressed="true"])').count(), 0);
    assert.equal(await page.locator('.market-marker[aria-pressed="true"]').count(), 0);
    await chooseFilter(page, "owner", "");
    assert.equal(
      await page.locator('#leadBoard [data-lead-id]:has(.lead-open[aria-pressed="true"])').count(),
      0,
      "cleared selection does not resurrect",
    );
    await chooseFilter(page, "stage", "qualified");
    assert.equal(await page.locator("#leadBoard [data-lead-id]:visible").count(), 1);
  });

for (const width of [1440, 390])
  test(`Leads opens on all of the partners' markets, Mobile to Tallahassee and down the coast, at ${width}px`, async (t) => {
    const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: "reduce" });
    await routeLeads(page);
    await exposeRenderer(page);
    await page.goto("http://localhost/leads");
    await page.getByRole("button", { name: "Show territory", exact: true }).click();
    await page.locator(".market-marker").first().waitFor({ state: "attached" });
    assert.deepEqual(await page.evaluate(() => leadsInitialBounds), [
      [-88.107853, 30.233151],
      [-84.252272, 31.233698],
    ]);
    const frame = await territoryFrame(page);
    assert.ok(
      frame.places.every((p) => p.x >= 20 && p.x <= frame.width - 20 && p.y >= 20 && p.y <= frame.height - 20),
      JSON.stringify(frame),
    );
    assert.ok(frame.bounds[1][1] < 34, "the working frame does not default to northern Alabama and Georgia");
    const canvas = await page.locator("#territoryMap canvas").elementHandle();
    const camera = await page.evaluate(() => ({
      center: leadsRenderer.getCenter().toArray(),
      zoom: leadsRenderer.getZoom(),
    }));
    await chooseFilter(page, "specialty", "Dental");
    await chooseFilter(page, "market", "Mobile, AL");
    await chooseFilter(page, "market", "");
    await chooseFilter(page, "specialty", "");
    await page.locator("#refreshBoard").click();
    await page.locator('#leadBoard[aria-busy="false"]').waitFor();
    assert.equal(await canvas.evaluate((node) => node.isConnected), true);
    // The camera stays put; a resize may re-derive it to within floating-point noise.
    const near = ({ center, zoom }: Camera) => [...center, zoom].map((value) => Number(value.toFixed(9)));
    assert.deepEqual(
      near(await page.evaluate(() => ({ center: leadsRenderer.getCenter().toArray(), zoom: leadsRenderer.getZoom() }))),
      near(camera),
    );
    await page.evaluate(() => leadsRenderer.jumpTo({ center: [-87.2, 30.38], zoom: 8.5 }));
    const targets = await page.locator(".market-marker").evaluateAll((nodes) =>
      nodes.map((node) => {
        const r = node.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      }),
    );
    assert.ok(
      targets.every((a, index) =>
        targets
          .slice(index + 1)
          .every(
            (b) => a.right + 4 <= b.left || b.right + 4 <= a.left || a.bottom + 4 <= b.top || b.bottom + 4 <= a.top,
          ),
      ),
      `map marker targets keep separation at intermediate zoom: ${JSON.stringify(targets)}`,
    );
    await page.evaluate((camera) => leadsRenderer.jumpTo(camera), camera);
    if (process.env.UI_SCREENSHOT_DIR)
      for (const theme of ["light", "dark"] as const) {
        await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
        await mkdir(process.env.UI_SCREENSHOT_DIR, { recursive: true });
        await page
          .locator(".territory")
          .screenshot({ path: `${process.env.UI_SCREENSHOT_DIR}/leads-${width}-${theme}.png` });
      }
  });
