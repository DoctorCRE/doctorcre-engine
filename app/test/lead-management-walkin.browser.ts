import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import { chromium } from "./browser-harness.mjs";
import { routeLeads } from "./leads-browser-fixture.mjs";

const viewports = [320, 390, 1440].flatMap((width) => [
  { width, hasTouch: true },
  { width, hasTouch: false },
]);

for (const { width, hasTouch } of viewports) {
  test(`Calendar opens an office visit route for its day at ${width}px with ${hasTouch ? "touch" : "mouse"}`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch, reducedMotion: "reduce" });
    const day = "2030-04-23";
    const office = {
      id: "00000000-0000-4000-8000-000000000001",
      name: "Example Clinic on a Very Long Practice Name",
      address: "101 Example Office Lane, Suite 123, Example City",
      corridor: "Example City",
      follow_up: false,
    };
    await routeLeads(page);
    await page.route("**/api/engine/calendar/**", (route) =>
      route.fulfill({
        json: {
          ok: true,
          schema_version: route.request().url().includes("critical-dates")
            ? "calendar-critical-dates.v1"
            : "calendar-meetings.v1",
          critical_dates: [],
          next_steps: [],
          meetings: [],
          tours: { state: "ready", reason: null, items: [] },
        },
      }),
    );
    await page.route("**/api/engine/lead-management/**", (route) => {
      if (route.request().url().endsWith("/sops"))
        return route.fulfill({ json: { schema_version: "lead-sops.v1", sops: [] } });
      const input = route.request().postDataJSON();
      assert.equal(input.day, day);
      return route.fulfill({
        json: {
          offices: [office],
          research: [],
          more: false,
          checklist: ["Bring the lease timing checklist."],
          questions: ["Who handles the lease?"],
          routes: input.hours.length
            ? [
                {
                  corridor: office.corridor,
                  opens: "09:00",
                  closes: "11:00",
                  stops: [{ ...office, opens: "09:00", closes: "11:00" }],
                },
              ]
            : [],
        },
      });
    });
    await page.clock.setFixedTime(new Date("2030-03-15T17:00:00Z"));
    await page.goto("http://localhost/calendar?view=list&d=2030-04-22");
    const filter = page.getByRole("button", { name: "Filter" });
    const menu = page.getByRole("menu", { name: "Filter" });
    const calendarLink = menu.getByRole("menuitem", { name: "Plan office visits" });
    if (width === 320 && hasTouch) {
      await filter.tap();
      await menu.getByRole("menuitemradio", { name: "Month" }).tap();
      await expect(calendarLink).toHaveAttribute("href", "/leads?tab=sops&walk-ins=2030-04-01&mode=live");
      await menu.getByRole("menuitemradio", { name: "List" }).tap();
      await page.keyboard.press("Escape");
    }
    await page.locator(`#calStrip [data-select-day="${day}"]`).click();
    await filter.click();
    await expect(calendarLink).toBeInViewport({ ratio: 1 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await expect(calendarLink).not.toHaveAttribute("style");
    if (hasTouch) {
      const { width, height } = await calendarLink.evaluate((node) => node.getBoundingClientRect());
      assert.ok(width >= 44 && height >= 44, `Calendar action measures ${width}×${height}px`);
      await calendarLink.tap();
    } else {
      await page.keyboard.press("ArrowUp");
      await expect(calendarLink).toBeFocused();
      await calendarLink.click();
    }
    await expect(page.getByLabel("Visit date")).toHaveValue(day);
    await page.getByRole("button", { name: "Find offices" }).click();
    await page.getByLabel("Opens").fill("09:00");
    await page.getByLabel("Closes").fill("11:00");
    await page.getByRole("button", { name: "Plan route" }).click();
    const planner = page.getByRole("region", { name: "Plan office visits" });
    await expect(planner.getByText("Who handles the lease?")).toBeVisible();
    await expect(planner.getByText("101 Example Office Lane, Suite 123, Example City").last()).toBeVisible();
    await expect(planner.locator("[style]")).toHaveCount(0);
    const layout = await planner.evaluate((node) => ({
      overflow: document.documentElement.scrollWidth > innerWidth || node.scrollWidth > node.clientWidth,
      small: Array.from(node.querySelectorAll("button, input, a"))
        .filter((element) => {
          const { width, height } = element.getBoundingClientRect();
          return height < 44 || width < 44;
        })
        .map((element) => element.textContent || element.getAttribute("name")),
    }));
    assert.equal(layout.overflow, false);
    if (hasTouch) assert.deepEqual(layout.small, []);
  });
}
