import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import test from "node:test";
import { chromium } from "./browser-harness.ts";
import { chooseFilter, routeLeads } from "./leads-browser-fixture.ts";
import { id, lead, workspace } from "./leads-workspace-fixture.ts";

const renderedText = "innerText";

declare const leadsRenderer: { getCenter(): { toArray(): number[] }; getZoom(): number };

for (const width of [1440, 390])
  test(`every coincident place member opens its record and restores focus at ${width}px`, async (t) => {
    const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: "reduce" });
    const board = { ...workspace(), leads: [lead(1), lead(2), lead(3)] };
    await routeLeads(page, { getBoard: () => board });
    await page.route("**/maplibre-gl.mjs{,?v=*}", (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: `
    export * from './maplibre-gl.mjs?provider';
    import { Map as ProviderMap } from './maplibre-gl.mjs?provider';
    export class Map extends ProviderMap {
      constructor(options) { super(options); globalThis.leadsRenderer = this; }
    }
  `,
      }),
    );
    await page.goto("http://localhost/leads");
    await page.getByRole("button", { name: "Show territory", exact: true }).click();
    await page.locator(".market-marker").waitFor();
    // The framed map refits whenever the docked pane changes its width, so compare cameras with the pane closed.
    if (
      await page.locator("#leadDetail").evaluate((node) => {
        if (!(node instanceof HTMLDialogElement)) throw Error("Missing lead detail dialog");
        return node.open;
      })
    )
      await page.getByRole("button", { name: "Close lead details", exact: true }).click();
    const canvas = await page.locator("#territoryMap canvas").elementHandle();
    const readCamera = () =>
      page.evaluate(() => ({
        center: leadsRenderer
          .getCenter()
          .toArray()
          .map((n) => n.toFixed(9)),
        zoom: leadsRenderer.getZoom().toFixed(9),
      }));
    const camera = await readCamera();
    await page.locator(".market-marker").focus();
    await page.keyboard.press("Enter");
    const chooser = page.getByRole("region", { name: "Leads in this place", exact: true });
    await chooser.waitFor();
    const pickerBounds = await chooser.boundingBox();
    const legendBounds = await page.locator(".territory-legend").boundingBox();
    assert.ok(pickerBounds && legendBounds);
    if (width === 390) {
      assert.ok(legendBounds.y + legendBounds.height <= pickerBounds.y, "the phone chooser sits below the legend");
      assert.ok(
        pickerBounds.x >= 0 && pickerBounds.x + pickerBounds.width <= width,
        "the phone chooser fits the viewport",
      );
    } else {
      assert.ok(pickerBounds.y + pickerBounds.height <= legendBounds.y, "the desktop chooser ends above the legend");
    }
    assert.match(await chooser[renderedText](), /Market area only/);
    assert.equal(await chooser.locator("a").count(), 0, "a city group offers no address navigation");
    assert.equal(await page.locator("#marketFilter").inputValue(), "", "opening members does not change filters");
    for (const mode of ["mouse", "keyboard"])
      for (const n of [1, 2, 3]) {
        const member = chooser.getByRole("button", { name: `Dr. Example ${n}`, exact: true });
        if (mode === "mouse") await member.click();
        else {
          await member.focus();
          await page.keyboard.press("Enter");
        }
        await page.locator("#detailStage").waitFor();
        assert.equal(await page.locator("#detailTitle")[renderedText](), `Dr. Example ${n}`);
        assert.equal(
          await page
            .locator('#leadBoard [data-lead-id]:has(.lead-open[aria-pressed="true"])')
            .getAttribute("data-lead-id"),
          id(n),
        );
        await page.getByRole("button", { name: "Close lead details", exact: true }).click();
        // The dialog's close event runs after the click resolves, so wait for focus to land.
        await page.waitForFunction((lead) => document.activeElement?.getAttribute("data-map-lead") === lead, id(n));
        assert.deepEqual(await readCamera(), camera);
      }
    assert.equal(await canvas.evaluate((node) => node.isConnected), true);
    if (process.env.UI_SCREENSHOT_DIR) {
      await mkdir(process.env.UI_SCREENSHOT_DIR, { recursive: true });
      for (const theme of ["light", "dark"] satisfies ("light" | "dark")[]) {
        await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
        await page
          .locator(".territory")
          .screenshot({ path: `${process.env.UI_SCREENSHOT_DIR}/lead-members-${width}-${theme}.png` });
      }
    }
    await page.keyboard.press("Escape");
    await chooser.waitFor({ state: "hidden" });
    assert.equal(await page.locator(".market-marker").evaluate((node) => node === document.activeElement), true);
  });

test("a cluster zooms once then exposes every nearby place member at terminal zoom", async (t) => {
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
  const board = { ...workspace(), leads: [lead(1, { city: "Example Harbor" }), lead(2, { city: "Example Bay" })] };
  await routeLeads(page, { getBoard: () => board });
  const places = JSON.parse(await readFile(new URL("../data/leads-market-locations.json", import.meta.url), "utf8"));
  await page.route("**/data/leads-market-locations.json", (route) =>
    route.fulfill({
      json: [
        ...places,
        { id: "example-harbor", name: "Example Harbor", state: "FL", position: [-87.2, 30.42] },
        { id: "example-bay", name: "Example Bay", state: "FL", position: [-87.2001, 30.4201] },
      ],
    }),
  );
  await page.goto("http://localhost/leads");
  await page.getByRole("button", { name: "Show territory", exact: true }).click();
  await page.getByRole("button", { name: /Zoom to markets/ }).click();
  const marker = page.getByRole("button", { name: /Example Bay, FL: 1.* leads · 2 need action$/ });
  await marker.waitFor();
  await marker.focus();
  await page.keyboard.press("Enter");
  const chooser = page.getByRole("region", { name: "Leads in this place", exact: true });
  assert.deepEqual(
    await chooser.locator("[data-map-lead]").evaluateAll((nodes) => nodes.map((node) => node.dataset.mapLead).sort()),
    [id(1), id(2)],
  );
  for (const n of [1, 2]) {
    const member = chooser.getByRole("button", { name: `Dr. Example ${n}`, exact: true });
    await member.focus();
    await page.keyboard.press("Enter");
    await page.locator("#detailStage").waitFor();
    assert.equal(await page.locator("#detailTitle")[renderedText](), `Dr. Example ${n}`);
    await page.locator("#closeDetail").click();
    await page.waitForFunction((lead) => document.activeElement?.getAttribute("data-map-lead") === lead, id(n));
  }
});

for (const width of [1440, 390])
  test(`place members follow filters across market labels without stale records at ${width}px`, async (t) => {
    const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: "reduce" });
    const board = {
      ...workspace(),
      leads: [
        lead(1, { market: { id: "example-research", name: "Example research" } }),
        lead(2, { specialty: "Medical" }),
        lead(3),
      ],
    };
    await routeLeads(page, { getBoard: () => board });
    await page.goto("http://localhost/leads");
    await page.getByRole("button", { name: "Show territory", exact: true }).click();
    await page.locator(".market-marker").waitFor();
    await page.locator(".market-marker").click();
    const chooser = page.getByRole("region", { name: "Leads in this place", exact: true });
    await chooser.waitFor();
    assert.deepEqual(
      await chooser.locator("[data-map-lead]").evaluateAll((nodes) => nodes.map((node) => node.dataset.mapLead).sort()),
      [id(1), id(2), id(3)],
    );
    await chooseFilter(page, "specialty", "Dental");
    assert.deepEqual(
      await chooser.locator("[data-map-lead]").evaluateAll((nodes) => nodes.map((node) => node.dataset.mapLead).sort()),
      [id(1), id(3)],
    );
    await chooser.getByRole("button", { name: "Dr. Example 1", exact: true }).click();
    await page.locator("#detailStage").waitFor();
    assert.equal(await page.locator("#detailTitle")[renderedText](), "Dr. Example 1");
    await page.locator("#closeDetail").click();
    await page.locator("#leadSearch").fill("no matching synthetic lead");
    await chooser.waitFor({ state: "hidden" });
    assert.equal(await page.locator(".market-marker").count(), 0);
    assert.equal(await page.locator("#leadBoard .lead-card").count(), 0);
    await page.locator("#leadSearch").fill("");
    await page.locator(".market-marker").click();
    await chooser.waitFor();
    assert.deepEqual(
      await chooser.locator("[data-map-lead]").evaluateAll((nodes) => nodes.map((node) => node.dataset.mapLead).sort()),
      [id(1), id(3)],
    );
    await chooser.getByRole("button", { name: "Close place leads", exact: true }).click();
    await chooser.waitFor({ state: "hidden" });
    assert.equal(await page.locator(".market-marker").evaluate((node) => node === document.activeElement), true);
  });

test("territory coverage reads the selected specialty and opens the recorded practice gap", async (t) => {
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  await routeLeads(page);
  const gap = { id: id(2), name: "Coastal Kids Dental", href: `/leads/${id(2)}` };
  await page.route("**/api/engine/opportunities/coverage?*", (route) => {
    const filters = new URL(route.request().url()).searchParams;
    return route.fulfill({
      json:
        filters.get("specialty") === "Dental"
          ? { known: [gap], upcoming: [], gaps: [{ practice: gap, missing: ["Decision window"] }] }
          : { known: [], upcoming: [], gaps: [] },
    });
  });
  await page.goto("http://localhost/leads");
  await page.getByRole("button", { name: "Show territory", exact: true }).click();
  const coverage = page.locator(".territory-coverage");
  await coverage.getByText("Coverage", { exact: true }).click();
  await coverage.getByLabel("Market or county").fill("Santa Rosa County");
  await coverage.getByLabel("Specialty").fill("Dental");
  await coverage.getByRole("button", { name: "Show coverage" }).click();
  await coverage.getByText("Research gaps · 1", { exact: true }).click();
  const practice = coverage.getByRole("link", { name: "Coastal Kids Dental", exact: true });
  assert.equal(await practice.getAttribute("href"), gap.href);
  assert.ok(await practice.evaluate((link) => link.getBoundingClientRect().height >= 44));
  assert.match((await coverage.textContent()) ?? "", /Decision window/);
});
