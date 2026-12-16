import assert from "node:assert/strict";
import test, { describe } from "node:test";
import { expect } from "@playwright/test";
import { openHome, prepareHomeColumnsArtifact } from "./home-columns-fixture.ts";

prepareHomeColumnsArtifact();

const fixtureTime = Date.parse("2026-11-25T16:00:00Z");

// The file suite names each case the way the shard's critical list reads it.
describe("test/calendar-rail-fit-browser.browser.ts", () => {
  for (const theme of ["light", "dark"] as const)
    for (const count of [0, 1, 2, 3, 6]) {
      test(`Home schedule fits ${count} meetings in ${theme}`, async (t) => {
        const meetings = Array.from({ length: count }, (_, index) => ({
          title: `Synthetic meeting ${index + 1} with the practice team`,
          start: new Date(fixtureTime + 3600000 * (index + 1)).toISOString(),
          end: new Date(fixtureTime + 3600000 * (index + 2)).toISOString(),
        }));
        const page = await openHome(t, 1440, 900, [], [], undefined, { theme, meetings });
        const schedule = page.getByRole("region", { name: "Today's Schedule", exact: true });
        const viewports: [number, number][] = [
          [1440, 900],
          [1280, 640],
          [390, 844],
          [1440, 900],
        ];
        for (const [width, height] of viewports) {
          await page.setViewportSize({ width, height });
          if (width === 390) {
            await expect(page.getByRole("link", { name: /^Next / })).toBeVisible();
            await expect(schedule).toBeHidden();
          } else {
            await expect(schedule.locator(".home-schedule-chip")).toHaveCount(count);
            const day = page.getByRole("region", { name: "Day Ribbon" });
            assert.ok(
              await day.evaluate((node) => node.scrollWidth <= node.clientWidth),
              `Day Ribbon fits at ${width}×${height}`,
            );
            assert.ok(await page.locator("#appMainSlot").evaluate((node) => node.scrollHeight <= node.clientHeight));
          }
        }
      });
    }
});
