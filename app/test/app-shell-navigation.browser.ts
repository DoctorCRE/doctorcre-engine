import assert from "node:assert/strict";
import test from "node:test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { createQaServer } from "../scripts/qa-fixture-server.ts";
import { animationsSettled, chromium } from "./browser-harness.ts";

const desktopDestinations = [
  "Home",
  "Calendar",
  "Ask Doc",
  "Deals",
  "Leads",
  "Invoices",
  "Clients",
  "Vendors",
  "Marketing",
];
const phoneMoreDestinations = [...desktopDestinations, "Territory Radar"];

test("manual campaign enrollment has a native disclosure marker", async (t) => {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      ENGINE_ROUTING: { get: async () => "on" },
      PARTNER_APP: {
        async fetch(request: Request) {
          switch (new URL(request.url).pathname) {
            case "/auth/session":
              return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-csrf" });
            case "/api/engine/lead-management/outreach/control":
              return Response.json({ control: null });
            case "/api/engine/lead-management/sequences":
              return Response.json({ sequences: [] });
            default:
              return new Response(null, { status: 404 });
          }
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, height, touch, colorScheme] of [
    [390, 844, true, "dark"],
    [820, 1180, true, "light"],
    [1440, 900, false, "dark"],
  ] as const) {
    await t.test(`${width}px ${colorScheme}`, async (t) => {
      const page = await browser.newPage({
        viewport: { width, height },
        hasTouch: touch,
        isMobile: touch,
        colorScheme,
      });
      t.after(() => page.close());
      await page.goto(`${server.origin}/leads?mode=live&tab=campaigns`);
      const summary = page.locator(".lead-management-manual > summary");
      await summary.waitFor({ timeout: 5000 });
      const disclosure = await summary.evaluate((node) => ({
        display: getComputedStyle(node).display,
        marker: getComputedStyle(node).listStyleType,
        height: node.getBoundingClientRect().height,
      }));
      assert.equal(disclosure.display, "list-item");
      assert.equal(disclosure.marker, "disclosure-closed");
      if (touch) assert.ok(disclosure.height >= 44);
      await summary.press("Enter");
      assert.equal(await summary.evaluate((node) => getComputedStyle(node).listStyleType), "disclosure-open");
    });
  }
});

test("the fixture shell carries the same navigation and account actions across layouts", async (t) => {
  const server = await (await createQaServer()).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const width of [1440, 1280, 390, 320]) {
    for (const theme of ["dark", "light"]) {
      await t.test(`${width} ${theme}`, async (t) => {
        const phone = width < 761;
        const height = width === 320 ? 480 : 844;
        const page = await browser.newPage({ viewport: { width, height }, hasTouch: phone, isMobile: phone });
        t.after(() => page.close());
        const mac = theme === "light";
        await page.addInitScript(
          (platform) => Object.defineProperty(navigator, "platform", { get: () => platform }),
          mac ? "MacIntel" : "Win32",
        );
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
          const moreButton = bar.getByRole("button", { name: "More" });
          await moreButton.tap();
          const more = page.getByRole("dialog", { name: "More destinations" });
          assert.deepEqual(await more.locator(".app-shell-nav-label").allTextContents(), phoneMoreDestinations);
          await animationsSettled(page);
          if (width === 390) {
            const sheet = await more.boundingBox();
            assert.ok(sheet && sheet.height < 844, "More fits its destinations on a wider phone");
          }
          const boxes = await more
            .getByRole("link")
            .evaluateAll((links) => links.map((link) => link.getBoundingClientRect().toJSON()));
          assert.ok(boxes.every(({ height, width }) => height >= 44 && width >= 44));
          assert.equal(boxes[0].y === boxes[1].y, width === 390);
          const close = more.getByRole("button", { name: "Close" });
          await close.focus();
          await page.keyboard.press("Tab");
          assert.equal(
            await more.getByRole("link", { name: "Home" }).evaluate((node) => node === document.activeElement),
            true,
          );
          await page.keyboard.press("Tab");
          assert.equal(
            await more.getByRole("link", { name: "Calendar" }).evaluate((node) => node === document.activeElement),
            true,
          );
          await page.keyboard.press("Escape");
          assert.equal(await more.isVisible(), false);
          assert.equal(await moreButton.evaluate((node) => node === document.activeElement), true);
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
          if (width === 1440) await page.keyboard.press("ControlOrMeta+Backslash");
          const hint = page.getByRole("button", { name: "Search and quick switcher" }).locator("kbd");
          assert.equal(await hint.isVisible(), true);
          assert.equal(await hint.textContent(), mac ? "K" : "Ctrl+K");
          assert.equal(await hint.locator("svg").isVisible(), mac);
        }

        const account = page.getByRole("button", { name: /account and settings/i });
        await account.click();
        const menu = page.locator("#accountMenu");
        await animationsSettled(page);
        const menuBox = await menu.boundingBox();
        assert.ok(menuBox && menuBox.y >= 0 && menuBox.y + menuBox.height <= height, "Account menu fits the viewport");
        if (width === 1280) {
          const [anchor, popup] = await Promise.all([account.boundingBox(), menu.boundingBox()]);
          assert.ok(anchor && popup);
          assert.equal(popup.x, anchor.x);
          assert.equal(popup.width, anchor.width);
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
        assert.equal(await menu.getByRole("link", { name: "System", exact: true }).isVisible(), true);
        await page.keyboard.press("Escape");
        assert.equal(await menu.isVisible(), false);

        await page.keyboard.press(mac ? "Meta+K" : "Control+K");
        const switcher = page.getByRole("dialog", { name: "Quick switcher" });
        await switcher.getByRole("combobox", { name: "Jump to" }).fill("Calendar");
        assert.equal(await switcher.getByRole("option", { name: /Calendar/ }).isVisible(), true);
        await page.keyboard.press("Escape");
        assert.equal(await page.locator("#appToday, #appTodayToggle").count(), 0);
        if (width === 320) {
          await page.getByRole("button", { name: "More", exact: true }).tap();
          const more = page.getByRole("dialog", { name: "More destinations" });
          await more.getByRole("link", { name: "Marketing", exact: true }).tap();
          await page.waitForURL("**/marketing");
        }
      });
    }
  }
});

test("secondary destinations open from the account menu without selecting a primary place", async (t) => {
  const server = await (await createQaServer()).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.request.post(`${server.origin}/api/test/seed`, {
    data: { namespace: "reports-route", viewer: "joe", reset: true },
  });
  for (const [label, href, destination] of [
    ["Territory Radar", "/territory-radar", "/territory-radar"],
    ["Knowledge", "/knowledge", "/knowledge"],
    ["Reports", "/reports", "/?view=charts"],
    ["Settings", "/settings", "/settings"],
    ["System", "/status", "/status"],
  ] as const) {
    await page.goto(`${server.origin}/clients`);
    await page.getByRole("button", { name: /account and settings/i }).click();
    const link = page.locator("#accountMenu").getByRole("link", { name: label, exact: true });
    await link.waitFor();
    assert.equal(await link.getAttribute("href"), href);
    await link.click();
    await page.waitForURL(`${server.origin}${destination}`);
    const primary = page.getByRole("navigation", { name: "Primary navigation" });
    await primary.waitFor();
    assert.equal(await primary.locator('[aria-current="page"]').count(), 0, label);
    assert.equal(
      await page.locator(`#accountMenu a[href="${href}"]`).getAttribute("aria-current"),
      "page",
      `${label} is marked current in the account menu`,
    );
  }
  for (const path of ["/relationships", "/territory-radar"]) {
    await page.goto(`${server.origin}${path}`);
    assert.equal(new URL(page.url()).pathname, path);
    const primary = page.getByRole("navigation", { name: "Primary navigation" });
    await primary.waitFor();
    assert.equal(await primary.locator('[aria-current="page"]').count(), 0, path);
  }

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  t.after(() => phone.close());
  await phone.request.post(`${server.origin}/api/test/seed`, {
    data: { namespace: "radar-phone", viewer: "joe", reset: true },
  });
  await phone.goto(`${server.origin}/territory-radar`);
  const moreTab = phone.getByRole("navigation", { name: "Phone navigation" }).getByRole("button", { name: "More" });
  await moreTab.waitFor();
  assert.equal(await moreTab.getAttribute("aria-current"), "page");
  await moreTab.tap();
  const sheet = phone.getByRole("dialog", { name: "More destinations" });
  assert.equal(
    await sheet.getByRole("link", { name: "Territory Radar", exact: true }).getAttribute("aria-current"),
    "page",
  );
});
