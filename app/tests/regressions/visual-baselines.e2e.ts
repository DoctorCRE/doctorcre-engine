import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import { isPhone, settled, spatialTest } from "./spatial.ts";

const test = spatialTest();
type Screen = { name: string; path: string; ready: string; phone?: (browser: Browser) => Promise<void> };
const screens: Screen[] = [
  { name: "home", path: "/", ready: ".home-leads-snapshot .home-snapshot-count" },
  { name: "deals", path: "/deals", ready: ".kanban-card" },
  { name: "deal-overview", path: "/deals?deal=d14", ready: ".deal-path" },
  { name: "clients", path: "/clients", ready: "#directoryTiles > *" },
  {
    name: "calendar",
    path: "/calendar",
    ready: ".cal-chip",
    // A phone opens on Calendar List, which needs a live session; the fixture day's meetings show in Day.
    phone: async (browser) => {
      await browser.locator('[data-view="day"]').tap();
      // The header reflows under the pointer; park it so no button shows hover.
      await browser.mouse.move(0, 0);
    },
  },
];

for (const { name, path, ready, phone } of screens) {
  test(`V4 ${name} looks like its stored screenshot`, {
    tags: ["regression", "visual"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser, screen }) => {
    await app.open(path);
    if (phone && (await isPhone(browser))) await phone(browser);
    await expect(browser.locator(ready).first()).toBeVisible();
    await browser.evaluate(() => document.fonts.ready.then(() => null));
    await settled(browser);
    // Baselines are Linux font renders, compared on the Linux CI runner only.
    if (process.platform !== "linux") return;
    await expect(screen).toHaveScreenshot(`${name}.png`, {
      // The fixture server's clock keeps running through the suite, so its "Updated" times move.
      mask: [browser.locator("#boardAsOf, #detailUpdated, #calAsOf")],
      maskColor: "#808080",
      // Small enough that a missing tile or badge fails; anti-aliasing drift stays under it.
      maxDiffPixels: 100,
    });
  });
}
