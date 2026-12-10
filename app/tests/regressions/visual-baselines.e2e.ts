import { expect } from "e2e";
import { settled, spatialTest } from "./spatial.ts";

const test = spatialTest();
type Screen = { name: string; path: string; ready: string };
const screens: Screen[] = [
  { name: "home", path: "/", ready: ".home-move-row" },
  { name: "deals", path: "/deals", ready: ".kanban-card" },
  { name: "deal-overview", path: "/deals?deal=d14", ready: ".deal-path" },
  // Clients opens on its category tiles.
  { name: "clients", path: "/clients", ready: "#vendorTiles a[data-tile]" },
  // A computer opens on Month and a phone on List's agenda.
  { name: "calendar", path: "/calendar", ready: ".cal-chip, .cal-agenda-row" },
];

for (const { name, path, ready } of screens) {
  test(`V4 ${name} looks like its stored screenshot`, {
    tags: ["regression", "visual"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser, screen }) => {
    await app.open(path);
    await expect(browser.locator(ready).first()).toBeVisible();
    await browser.evaluate(() => document.fonts.ready.then(() => null));
    await settled(browser);
    // Baselines are Linux font renders, compared on the Linux CI runner only.
    if (process.platform !== "linux") return;
    await expect(screen).toHaveScreenshot(`${name}.png`, {
      // The fixture server's clock keeps running through the suite, so its "Updated" times move.
      mask: [browser.locator("#appFreshnessSlot, #boardAsOf, #detailUpdated, #calAsOf")],
      maskColor: "#808080",
      // Small enough that a missing tile or badge fails; anti-aliasing drift stays under it.
      maxDiffPixels: 100,
    });
  });
}
