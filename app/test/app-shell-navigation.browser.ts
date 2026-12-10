import assert from "node:assert/strict";
import test from "node:test";
import { createQaServer } from "../scripts/qa-fixture-server.mjs";
import { animationsSettled, chromium } from "./browser-harness.mjs";

const desktopDestinations = [
  "Home",
  "Calendar",
  "Ask Doc",
  "Deals",
  "Leads",
  "Invoices",
  "Clients",
  "Vendors",
  "Relationships",
  "Marketing",
  "Knowledge",
  "Reports",
  "Territory Radar",
];

test("the fixture shell carries the same navigation and account actions across layouts", async (t) => {
  const server = await (await createQaServer()).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const width of [1440, 1280, 390]) {
    for (const theme of ["dark", "light"]) {
      await t.test(`${width} ${theme}`, async (t) => {
        const phone = width === 390;
        const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: phone, isMobile: phone });
        t.after(() => page.close());
        await page.addInitScript((theme) => {
          localStorage.setItem(
            "doctorcre.visual-preferences",
            JSON.stringify({ theme, walkthroughSeen: { joe: true } }),
          );
        }, theme);
        await page.request.post(`${server.origin}/api/test/seed`, {
          data: { namespace: `shell-${width}-${theme}`, viewer: "joe", reset: true },
        });
        await page.goto(`${server.origin}/settings`);
        await page.locator(".settings-nav").waitFor();
        assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        // Settings keeps its section links on the title's row (a line of their own under it on a phone) and has nothing
        // to report in the footer, so neither the band nor the footer is drawn.
        assert.equal(await page.locator("#appTopbar").evaluate((node) => node.clientHeight), phone ? 104 : 48);
        assert.equal(await page.locator(".app-layout-tabbar").isVisible(), false);
        assert.equal(await page.locator("#appStatusLine").isVisible(), false);

        const primary = page.getByRole("navigation", { name: "Primary navigation" });
        if (phone) {
          assert.equal(await primary.isVisible(), false);
          const bar = page.getByRole("navigation", { name: "Phone navigation" });
          assert.deepEqual(await bar.locator(".app-shell-nav-label").allTextContents(), [
            "Home",
            "Deals",
            "Leads",
            "Ask Doc",
            "More",
          ]);
          await bar.getByRole("button", { name: "More" }).click();
          const more = page.getByRole("dialog", { name: "More destinations" });
          assert.deepEqual(await more.locator(".app-shell-nav-label").allTextContents(), desktopDestinations);
          await page.keyboard.press("Escape");
          assert.equal(await more.isVisible(), false);
        } else {
          assert.deepEqual(await primary.locator(".app-shell-nav-label").allTextContents(), desktopDestinations);
          assert.equal(await page.getByRole("button", { name: "More" }).isVisible(), false);
          const rail = page.locator("#appShell");
          assert.equal((await rail.boundingBox())?.width, width === 1440 ? 232 : 52);
          await page.keyboard.press("ControlOrMeta+Backslash");
          assert.equal((await rail.boundingBox())?.width, width === 1440 ? 52 : 232);
          await page.reload();
          await page.locator(".settings-nav").waitFor();
          assert.equal((await rail.boundingBox())?.width, width === 1440 ? 52 : 232);
        }

        const account = page.getByRole("button", { name: /account and settings/i });
        await account.click();
        const menu = page.locator("#accountMenu");
        if (width === 1280) {
          await animationsSettled(page);
          const [anchor, popup] = await Promise.all([account.boundingBox(), menu.boundingBox()]);
          assert.ok(anchor && popup);
          assert.equal(popup.x, anchor.x);
          assert.equal(popup.width, Math.max(248, anchor.width));
          assert.deepEqual(
            await menu
              .locator(".v2-menu-item:visible")
              .evaluateAll((items) =>
                items.filter((item) => item.scrollWidth > item.clientWidth).map((item) => item.textContent),
              ),
            [],
          );
        }
        await menu.getByRole("button", { name: "Color assist" }).click();
        assert.equal(await page.locator("html").getAttribute("data-color-assist"), "on");
        await menu.getByRole("button", { name: "Dark mode" }).click();
        assert.equal(await page.locator("html").getAttribute("data-theme"), theme === "dark" ? "light" : "dark");
        assert.equal(await menu.locator("#callModeButton svg").count(), 1);
        assert.equal(await menu.locator("#accountWorkspaceControls").getAttribute("aria-label"), "Coverage");
        assert.equal(await menu.getByRole("link", { name: "Status" }).isVisible(), true);
        await page.keyboard.press("Escape");
        assert.equal(await menu.isVisible(), false);

        await page.keyboard.press("ControlOrMeta+K");
        const switcher = page.getByRole("dialog", { name: "Quick switcher" });
        await switcher.getByRole("combobox", { name: "Jump to" }).fill("Calendar");
        assert.equal(await switcher.getByRole("option", { name: /Calendar/ }).isVisible(), true);
        await page.keyboard.press("Escape");
        assert.equal(await page.locator("#appToday, #appTodayToggle").count(), 0);
      });
    }
  }
});

test("Reports opens the existing Charts view and selects Reports in the sidebar", async (t) => {
  const server = await (await createQaServer()).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.request.post(`${server.origin}/api/test/seed`, {
    data: { namespace: "reports-route", viewer: "joe", reset: true },
  });
  await page.goto(`${server.origin}/reports`);
  assert.equal(new URL(page.url()).searchParams.get("view"), "charts");
  assert.equal(await page.locator("#appShellNavigation a[href='/reports']").getAttribute("aria-current"), "page");
});
