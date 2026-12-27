import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { ownedServer } from "../../test/fixture-probe.ts";
import { homeReminderDashboard } from "../../test/fixtures/home-reminder.ts";

let server: Awaited<ReturnType<typeof ownedServer>>;
test.beforeAll(async () => {
  server = await ownedServer();
});
test.afterAll(async () => {
  await server?.stop();
});
test.use({ hasTouch: true, timezoneId: "America/Chicago" });

test.beforeEach(async ({ page }) => {
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === server.url ? route.continue() : route.abort(),
  );
  await page.clock.setFixedTime(new Date("2026-10-18T17:05:00Z"));
});

// A sheet scales in; measure its settled size.
async function settle(page: Page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
}

async function expectTouchTargets(controls: Locator) {
  await settle(controls.page());
  const boxes = await controls.evaluateAll((nodes) =>
    nodes.map((node) => ({
      name: node.getAttribute("aria-label") || node.textContent?.trim() || node.id,
      height: node.getBoundingClientRect().height,
    })),
  );
  expect(boxes.length).toBeGreaterThan(0);
  expect.soft(boxes.filter(({ height }) => height < 44)).toEqual([]);
}

async function enableSwitch(page: Page, routePath: string, attribute: string) {
  await page.route(routePath, async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace("<html", `<html ${attribute}`);
    await route.fulfill({ response, body });
  });
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-session" } }),
  );
}

for (const width of [360, 390, 500]) {
  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height: 844 } });

    test("Calendar Outlook sync status clears Search and the day panel has 44px targets on phones", async ({
      page,
    }) => {
      await enableSwitch(page, "**/calendar?*", "data-home-today-from-engine");
      await page.route("**/api/engine/calendar/meetings?*", (route) =>
        route.fulfill({
          json: {
            schema_version: "calendar-meetings.v1",
            meetings: [
              {
                partner: "joe",
                name: "Joe",
                state: "empty",
                notes: [],
                items: [],
                observed_at: "2026-10-18T15:00:00Z",
                stale: false,
              },
            ],
            tours: { state: "empty", items: [] },
          },
        }),
      );
      await page.route("**/api/engine/calendar/critical-dates", (route) =>
        route.fulfill({
          json: {
            schema_version: "calendar-critical-dates.v1",
            critical_dates: [
              {
                id: "example-notice",
                deal_id: "d01",
                deal_name: "Example lease",
                kind: "Option notice",
                due_on: "2026-10-15",
                owner: "joe",
                done: false,
              },
            ],
          },
        }),
      );
      await page.goto(`${server.url}/calendar?mode=live&view=month&d=2026-10-18`);
      const updated = page.getByRole("contentinfo").getByText("Outlook synced 2 hr ago", { exact: true });
      const search = page.getByRole("button", { name: /Search and quick switcher/ });
      const dayPanel = page.getByRole("dialog", { name: /Oct 15/ });
      await expect(updated).toBeVisible();
      await expect(search).toBeVisible();
      await page.getByRole("button", { name: /Oct 15, 2026, 1 event/ }).click();
      await expect(dayPanel.getByText("Critical date", { exact: true })).toBeVisible();
      await expect(dayPanel.getByRole("link").first()).toBeVisible();
      const [time, button] = await Promise.all([updated.boundingBox(), search.boundingBox()]);
      assert.ok(time && button);
      const overlaps =
        time.x < button.x + button.width &&
        button.x < time.x + time.width &&
        time.y < button.y + button.height &&
        button.y < time.y + time.height;
      expect.soft(overlaps, `Calendar header at ${width}px`).toBe(false);
      await expectTouchTargets(dayPanel.locator("a:visible, button:visible"));
      await dayPanel.getByRole("button", { name: "Close day" }).click();
      await search.click();
      await expect(page.getByRole("dialog", { name: "Quick switcher" })).toBeVisible();
    });

    test("Settings links and controls have 44px targets on phones", async ({ page }) => {
      await enableSwitch(page, "**/settings?*", "data-deals-saves-from-engine");
      await page.route("**/api/engine/preferences", (route) =>
        route.fulfill({
          json: {
            time_zone: "America/Chicago",
            push_to_device: false,
            base_version: 1,
            quiet_from: null,
            quiet_until: null,
          },
        }),
      );
      await page.goto(`${server.url}/settings?mode=live`);
      const singleKey = page.getByRole("switch", { name: "Single-key shortcuts", exact: true });
      await expect(singleKey).toBeEnabled();
      await expectTouchTargets(
        page.locator("main :is(a, button, summary, input:not(.setting-switch), select):visible"),
      );
      const target = singleKey.locator("..");
      await expectTouchTargets(target);
      await target.tap({ position: { x: 2, y: 2 } });
      await expect(singleKey).not.toBeChecked();
    });

    test("Deal workspace tabs and inputs fit phones", async ({ page }) => {
      const dealId = "00000000-0000-4000-8000-000000000001";
      const seed = await readFile(new URL("../../data/board-seed.json", import.meta.url), "utf8");
      await page.route("**/data/board-seed.json", (route) =>
        route.fulfill({ json: JSON.parse(seed.replaceAll('"d14"', JSON.stringify(dealId))) }),
      );
      await page.route("**/mcp", (route) => {
        if (route.request().postDataJSON().params.name !== "read-subject-watch-v2") return route.continue();
        const result = { ok: true, schema_version: "subject-watch.v2", watch: null };
        return route.fulfill({ json: { result: { content: [{ type: "text", text: JSON.stringify(result) }] } } });
      });
      await page.goto(`${server.url}/deals?deal=${dealId}`);
      const room = page.getByRole("main", { name: "Deal Workspace" });
      const tabs = room.getByRole("tablist", { name: "Deal workspace tabs" });
      await expect(room.getByRole("tabpanel", { name: "Overview" })).toBeVisible();
      await expect(tabs.getByRole("tab")).toHaveText([
        "Overview",
        "Plan",
        "Documents",
        "Client portal",
        "Deal Analysis",
      ]);
      const layout = await tabs.evaluate((nav) => {
        const buttons = Array.from(nav.querySelectorAll('[role="tab"]')).filter((tab) => tab.checkVisibility());
        const clipped = buttons
          .filter((tab) => {
            const range = document.createRange();
            range.selectNodeContents(tab);
            const box = tab.getBoundingClientRect();
            const lines = range.getClientRects();
            return lines.length > 1 || Array.from(lines).some((rect) => rect.left < box.left || rect.right > box.right);
          })
          .map((tab) => tab.textContent);
        return {
          clipped,
          pageOverflow: document.documentElement.scrollWidth - innerWidth,
          rows: new Set(buttons.map((tab) => tab.getBoundingClientRect().top)).size,
        };
      });
      expect.soft(layout.clipped, `Deal tab labels at ${width}px`).toEqual([]);
      expect.soft(layout.pageOverflow, `Page overflow at ${width}px`).toBeLessThanOrEqual(0);
      expect.soft(layout.rows, `Deal tab rows at ${width}px`).toBe(1);
    });

    test("Home row actions and bottom navigation work on phones", async ({ page }) => {
      await page.clock.setFixedTime(new Date("2026-11-05T18:00:00Z"));
      await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
        route.fulfill({ json: homeReminderDashboard }),
      );
      await page.goto(server.url);
      const cards = page.getByRole("region", { name: "Your Moves", exact: true });
      // Rows carry tags, not checkboxes; a tapped row opens the sheet with Mark done at full size.
      await expect(cards.getByRole("checkbox")).toHaveCount(0);
      await cards.getByRole("button", { name: "Confirm the sample showing" }).click();
      const sheet = page.getByRole("dialog", { name: "Confirm the sample showing", exact: true });
      const done = sheet.getByRole("button", { name: "Mark done", exact: true });
      await expect(done).toBeEnabled();
      await settle(page);
      const target = await done.boundingBox();
      assert.ok(target);
      expect(target.width).toBeGreaterThanOrEqual(44);
      expect(target.height).toBeGreaterThanOrEqual(44);
      await expect(done).toHaveCount(1);
      await expect(sheet.getByRole("button", { name: "Snooze", exact: true })).toBeVisible();
      const navLabels = page
        .getByRole("navigation", { name: "Phone navigation" })
        .locator(".app-shell-nav-label:visible");
      const sizes = await navLabels.evaluateAll((nodes) =>
        nodes.map((node) => parseFloat(getComputedStyle(node).fontSize)),
      );
      expect(sizes.length).toBeGreaterThan(0);
      expect(sizes.every((size) => size >= 12)).toBe(true);
    });
  });
}
