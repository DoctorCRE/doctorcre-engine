import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import type { Page } from "playwright";
import { chromium } from "./browser-harness.mjs";
import { ownedServer as startFixtureServer } from "./fixture-probe.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.mjs";

const shots = "out/test-artifacts/clients-tiles";
await mkdir(shots, { recursive: true });

const TILES = ["All", "Chiropractic", "Dental", "Medical", "Wellness", "Veterinary", "Optometry", "National accounts"];

async function openClients(
  t: TestContext,
  { path = "/clients", width = 1440, height = 900, theme = "dark", failTiles = false } = {},
) {
  const server = await startFixtureServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: phone, isMobile: phone });
  await page.addInitScript((saved) => localStorage.setItem("dealroom-theme", saved), theme);
  await page.clock.install({ time: new Date("2026-10-01T18:00:00Z") });
  const reads: URL[] = [];
  const served = { failTiles };
  await page.route("https://**", (r) => r.abort());
  await page.route("**/api/v1/business/**", (r) => {
    const url = new URL(r.request().url());
    reads.push(url);
    if (served.failTiles && url.searchParams.get("tiles") === "true")
      return r.fulfill({ status: 503, json: { error: "DEPENDENCY_UNAVAILABLE" } });
    return r.fulfill({ json: directoryFixture(url.href) });
  });
  await page.route("**/mcp", (r) => r.fulfill({ json: { jsonrpc: "2.0", id: 1, result: { content: [] } } }));
  await page.goto(`${server.url}${path}`);
  return { page, reads, served };
}

const tiles = (page: Page) => page.locator("#vendorTiles a[data-tile]");
const tileTexts = (page: Page) =>
  tiles(page).evaluateAll((links) =>
    links.map((link) => [
      link.querySelector(".vendor-tile-name")?.textContent,
      link.querySelector(".vendor-tile-count")?.textContent,
    ]),
  );
const rowNames = (page: Page) => page.locator(".record-row .row-name").allTextContents();

test("Clients opens on its category tiles, each counted, with the list controls set aside", async (t) => {
  const { page, reads } = await openClients(t);
  await tiles(page).first().waitFor();
  assert.equal(await page.locator("#vendorTiles").getAttribute("aria-label"), "Client categories");
  // The made-up roster: 62 clients, half Dental and half Primary care, every tenth a national account location.
  assert.deepEqual(await tileTexts(page), [
    ["All", "62"],
    ["Chiropractic", "0"],
    ["Dental", "25"],
    ["Medical", "31"],
    ["Wellness", "0"],
    ["Veterinary", "0"],
    ["Optometry", "0"],
    ["National accounts", "6"],
  ]);
  assert.match(
    (await page.locator('[data-tile="dental"] .vendor-tile-mix').textContent()) ?? "",
    /Open deal.*Past client.*No deal yet/,
  );
  assert.equal(await page.locator("#resultSummary").textContent(), "62 clients");
  assert.equal(await page.locator("#listRegion").isHidden(), true);
  assert.equal(await page.locator("#filterButton").isVisible(), false, "Filter waits for a list");
  assert.equal(await page.locator("#directoryTabs [data-tab-categories]").getAttribute("aria-pressed"), "true");
  assert.equal(
    reads.filter((url) => url.searchParams.get("tiles") !== "true").length,
    0,
    "the tiles read only their counts",
  );
});

test("A practice tile lists its clients by name under a scope bar back to the tiles", async (t) => {
  const { page, reads } = await openClients(t);
  await page.locator('#vendorTiles [data-tile="dental"]').click();
  await page.waitForURL(/\/clients\?tile=dental$/);
  await page.locator(".record-row").first().waitFor();
  const names = await rowNames(page);
  assert.equal(names.length, 25, "the tile lists what it counts");
  assert.deepEqual(
    names,
    names.toSorted((a, b) => a.localeCompare(b)),
    "by name",
  );
  assert.equal(names.includes("Demo Practice 10"), false, "a national account location is in its own tile");
  assert.equal(await page.locator("#vendorScopeTitle").textContent(), "Dental25");
  assert.equal(
    await page.evaluate(() => document.activeElement?.id),
    "vendorScopeTitle",
    "focus lands on the list's name",
  );
  const asked = reads.filter((url) => url.searchParams.has("practice_type"));
  assert.deepEqual([...new Set(asked.map((url) => url.searchParams.get("practice_type")))], ["Dental"]);
  assert.equal(
    asked.every((url) => !url.searchParams.has("tile")),
    true,
    "the engine never hears the tile",
  );

  await page.locator("#vendorScope [data-tiles-back]").click();
  await page.waitForURL(/\/clients$/);
  await tiles(page).first().waitFor();
  assert.equal(
    await page.evaluate(() =>
      document.activeElement instanceof HTMLElement ? document.activeElement.dataset.tile : null,
    ),
    "dental",
    "back lands on the tile it left",
  );
});

test("National accounts lists every account location, and All lists every client", async (t) => {
  const { page } = await openClients(t, { path: "/clients?tile=national" });
  await page.locator(".record-row").first().waitFor();
  assert.deepEqual(
    await rowNames(page),
    [10, 20, 30, 40, 50, 60].map((n) => `Demo Practice ${n}`),
  );
  assert.equal(await page.locator("#vendorScopeTitle").textContent(), "National accounts6");
  assert.equal(await page.locator("#chipBar .v2-chip").count(), 0, "the scope bar names it, so no chip repeats it");

  await page.goto(page.url().replace(/\?.*$/, "?all=true"));
  await page.locator(".record-row").first().waitFor();
  assert.equal(await page.locator("#vendorScopeTitle").textContent(), "All clients62");
  assert.equal(await page.locator("#resultSummary").textContent(), "62 clients");
});

test("The tiles are reached and opened from the keyboard", async (t) => {
  const { page } = await openClients(t);
  await tiles(page).first().waitFor();
  await page.locator('#vendorTiles [data-tile="all"]').focus();
  for (let press = 0; press < 3; press++) await page.keyboard.press("Tab");
  assert.equal(
    await page.evaluate(() =>
      document.activeElement instanceof HTMLElement ? document.activeElement.dataset.tile : null,
    ),
    "medical",
  );
  const ring = await page.locator("#vendorTiles :focus").evaluate(async (tile) => {
    await Promise.all(tile.getAnimations().map((animation) => animation.finished));
    const { outlineStyle, boxShadow } = getComputedStyle(tile);
    return { outlineStyle, boxShadow };
  });
  assert.equal(ring.outlineStyle, "none", "one ring, drawn inside the tile");
  assert.match(ring.boxShadow, /0px 0px 0px 2px inset$/, "one ring, drawn inside the tile");
  await page.keyboard.press("Enter");
  await page.waitForURL(/tile=medical/);
  await page.locator(".record-row").first().waitFor();
  assert.equal(await page.locator("#vendorScopeTitle").textContent(), "Medical31");
  await page.locator("#vendorScope [data-tiles-back]").focus();
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/clients$/);
  await tiles(page).first().waitFor();
  assert.equal(
    await page.evaluate(() =>
      document.activeElement instanceof HTMLElement ? document.activeElement.dataset.tile : null,
    ),
    "medical",
  );
});

test("A failed tiles read says so in an alert with a retry that recovers", async (t) => {
  const { page, served } = await openClients(t, { failTiles: true });
  const alert = page.locator('#vendorTiles [role="alert"]');
  await alert.waitFor();
  assert.equal(await alert.locator(".empty-title").textContent(), "This did not load");
  assert.equal(await page.locator("#resultSummary").textContent(), "Nothing loaded");
  served.failTiles = false;
  await alert.getByRole("button", { name: "Try again" }).click();
  await tiles(page).first().waitFor();
  assert.deepEqual(
    (await tileTexts(page)).map(([name]) => name),
    TILES,
  );
});

for (const [width, height] of [
  [1440, 900],
  [1280, 800],
  [390, 844],
] as const)
  for (const theme of ["dark", "light"])
    test(`Client tiles fit ${width}x${height} in ${theme} without sideways scroll`, async (t) => {
      const { page } = await openClients(t, { width, height, theme });
      await tiles(page).first().waitFor();
      await page.screenshot({ path: `${shots}/tiles-${width}-${theme}.png`, fullPage: width === 390 });
      const fit = await page.evaluate(() => {
        const boxes = [...document.querySelectorAll("#vendorTiles a[data-tile]")].map((tile) =>
          tile.getBoundingClientRect(),
        );
        return {
          sideways: document.documentElement.scrollWidth - innerWidth,
          outside: boxes.filter((box) => box.left < 0 || box.right > innerWidth).length,
          columns: new Set(boxes.map((box) => Math.round(box.left))).size,
          shortest: Math.min(...boxes.map((box) => box.height)),
        };
      });
      assert.ok(fit.sideways <= 0, `nothing scrolls sideways: ${JSON.stringify(fit)}`);
      assert.equal(fit.outside, 0);
      assert.ok(fit.shortest >= 44, "each tile is a full touch target");
      if (width === 390) assert.equal(fit.columns, 1, "a phone stacks the tiles");
      else assert.ok(fit.columns > 1, "a computer lays the tiles side by side");

      const shape = await tiles(page).evaluateAll((links) =>
        links.map((tile) => {
          const name = tile.querySelector(".vendor-tile-name")?.getBoundingClientRect();
          const count = tile.querySelector(".vendor-tile-count");
          const box = tile.getBoundingClientRect();
          return {
            key: tile.getAttribute("data-tile"),
            empty: count?.textContent === "0",
            top: box.top,
            rowTop: tile.parentElement?.getBoundingClientRect().top ?? box.top,
            bottom: box.bottom,
            height: box.height,
            strip: tile.querySelector(".vendor-tile-strip")?.checkVisibility() ?? false,
            mix: tile.querySelector(".vendor-tile-mix")?.checkVisibility() ?? false,
            oneLine: name && count && Math.abs(name.bottom - count.getBoundingClientRect().bottom) <= 1,
          };
        }),
      );
      const report = JSON.stringify(shape);
      if (width === 390) {
        for (const tile of shape.filter((tile) => tile.empty)) {
          assert.equal(tile.height, 44, report);
          assert.equal(tile.strip, false, report);
          assert.equal(tile.mix, false, report);
          assert.ok(tile.oneLine, report);
        }
        for (const tile of shape.filter((tile) => !tile.empty)) assert.ok(tile.strip && tile.height > 44, report);
        const dental = shape.find((tile) => tile.key === "dental");
        const chiropractic = shape.find((tile) => tile.key === "chiropractic");
        assert.ok(dental && chiropractic, report);
        assert.equal(Math.round(dental.top - chiropractic.bottom), 8, `one gap below Chiropractic: ${report}`);
        const optometry = shape.find((tile) => tile.key === "optometry");
        const nav = await page.getByRole("navigation", { name: "Phone navigation" }).boundingBox();
        assert.ok(optometry && nav && optometry.bottom <= nav.y, `Optometry clears the phone navigation: ${report}`);
      } else {
        assert.ok(
          shape.every((tile) => tile.strip === !tile.empty && tile.mix === !tile.empty),
          `a computer shows the strip and mix only for populated tiles: ${report}`,
        );
        const rows = Map.groupBy(shape, (tile) => tile.rowTop);
        for (const row of rows.values()) {
          const populated = row.filter((tile) => !tile.empty);
          assert.ok(new Set(populated.map((tile) => Math.round(tile.height))).size <= 1, report);
          for (const tile of row.filter((tile) => tile.empty)) {
            assert.ok(tile.oneLine && tile.height >= 44 && tile.height <= 64, report);
            assert.ok(Math.abs(tile.top - tile.rowTop) <= 0.5, report);
          }
        }
      }
      await page.locator('#vendorTiles [data-tile="dental"]').click();
      await page.locator(".record-row").first().waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth <= 0), true);
      await page.screenshot({ path: `${shots}/dental-${width}-${theme}.png`, fullPage: width === 390 });
    });
