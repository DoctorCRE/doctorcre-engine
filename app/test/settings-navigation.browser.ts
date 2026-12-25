import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright";
import { buildArtifact } from "../scripts/artifact.ts";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { createQaServer } from "../scripts/qa-fixture-server.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import { contrastRatio } from "../src/ui/js/visual-system.ts";
import { chromium } from "./browser-harness.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const outDir = temporaryDirectory("settings-navigation-");
const buildRoot = join(outDir, "site");
test.before(() => buildArtifact({ root, outDir }));

const startSettingsFixture = async () => (await createQaServer({ buildRoot })).start();

test("Settings applies all four themes on this device", async (t) => {
  const server = await startSettingsFixture();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const width of [1440, 820, 390]) {
    await t.test(`${width}px`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width === 390 });
      t.after(() => page.close());
      const errors: string[] = [];
      const writes: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(`${message.location().url} ${message.text()}`);
      });
      await signIn(page, server.origin, `themes-${width}`);
      await page.route("**/api/engine/reply-drafts/sender", (route) => route.fulfill({ json: { state: "stale" } }));
      page.on("request", (request) => {
        if (!["GET", "HEAD"].includes(request.method())) writes.push(request.url());
      });
      await page.goto(`${server.origin}/settings`);
      const settingsNav = page.getByRole("navigation", { name: "Settings sections" });
      await settingsNav.getByRole("link", { name: "Theme", exact: true }).click();
      const picker = page.getByRole("radiogroup", { name: "Theme" });
      const names = ["Warm Graphite", "Midnight Slate", "Daylight Light", "Matte Paper"];
      const groundColors = new Set<string>();
      await picker.getByRole("radio", { name: "Warm Graphite" }).focus();
      for (const [index, name] of names.entries()) {
        const option = picker.getByRole("radio", { name, exact: true });
        if (index > 0) await page.keyboard.press("ArrowRight");
        const palette = name === "Daylight Light" ? "daylight" : name.toLowerCase().replace(" ", "-");
        const theme = index < 2 ? "dark" : "light";
        await page.locator(`html[data-theme="${theme}"][data-palette="${palette}"]`).waitFor();
        assert.equal(await option.isChecked(), true);
        const styles = await picker.evaluate((element, palette) => {
          const root = document.documentElement;
          const style = getComputedStyle(root);
          const swatch = element.querySelector(`[data-swatch="${palette}"]`);
          const token = (name: string) => style.getPropertyValue(`--${name}`).trim();
          return {
            ground: token("bg-app"),
            swatch: swatch && getComputedStyle(swatch).getPropertyValue("--bg-app").trim(),
            sheet: token("bg-sheet"),
            ink: token("fg-1"),
            accent: token("accent"),
            onAccent: token("on-accent"),
            scheme: style.colorScheme,
            scroll: root.scrollWidth,
            width: root.clientWidth,
            swatchCount: new Set(
              Array.from(element.querySelectorAll("[data-swatch]"), (node) => getComputedStyle(node).backgroundColor),
            ).size,
          };
        }, palette);
        assert.equal(styles.swatch, styles.ground);
        assert.equal(styles.swatchCount, names.length);
        groundColors.add(styles.ground);
        assert.equal(styles.scheme, theme);
        assert.ok(styles.scroll <= styles.width, `${name} overflows at ${width}px`);
        assert.ok(contrastRatio(styles.ink, styles.sheet) >= 7, name);
        assert.ok(contrastRatio(styles.onAccent, styles.accent) >= 4.5, name);
        await page.reload();
        await option.waitFor();
        assert.equal(await option.isChecked(), true, `${name} survives reload`);
        await option.focus();
      }
      assert.equal(groundColors.size, names.length);
      await page.getByRole("button", { name: "Joe: account and settings" }).click();
      const toggle = page.getByRole("button", { name: "Dark mode", exact: true });
      await toggle.click();
      assert.equal(await picker.getByRole("radio", { name: "Midnight Slate" }).isChecked(), true);
      await toggle.click();
      assert.equal(await picker.getByRole("radio", { name: "Matte Paper" }).isChecked(), true);
      await page.getByRole("button", { name: "Color assist", exact: true }).click();
      assert.equal(await page.locator("html").getAttribute("data-color-assist"), "on");
      assert.equal(await picker.getByRole("radio", { name: "Matte Paper" }).isChecked(), true);
      assert.deepEqual(errors, []);
      assert.deepEqual(writes, []);
    });
  }
});

test("Settings switch keeps its track and thumb centered inside its target", async (t) => {
  const server = await startSettingsFixture();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const hasTouch of [false, true]) {
    await t.test(hasTouch ? "touch" : "fine pointer", async (t) => {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch, reducedMotion: "reduce" });
      t.after(() => page.close());
      await signIn(page, server.origin, `switch-shape-${hasTouch}`);
      await page.goto(`${server.origin}/settings`);
      const control = page.getByRole("switch", { name: "Single-key shortcuts" });
      await control.waitFor();
      for (const checked of [false, true]) {
        await control.setChecked(checked);
        const geometry = await control.evaluate((element, checked) => {
          const target = getComputedStyle(element);
          const track = getComputedStyle(element, "::before");
          const thumb = getComputedStyle(element, "::after");
          const position = (style: CSSStyleDeclaration) => {
            const transform = new DOMMatrixReadOnly(style.transform === "none" ? undefined : style.transform);
            return { x: parseFloat(style.left) + transform.m41, y: parseFloat(style.top) + transform.m42 };
          };
          const trackPosition = position(track);
          const thumbPosition = position(thumb);
          return {
            width: track.width,
            height: track.height,
            expectedWidth: target.getPropertyValue("--switch-width").trim(),
            expectedHeight: target.getPropertyValue("--switch-height").trim(),
            trackOffsetX: trackPosition.x + parseFloat(track.width) / 2 - element.getBoundingClientRect().width / 2,
            trackOffsetY: trackPosition.y + parseFloat(track.height) / 2 - element.getBoundingClientRect().height / 2,
            centerOffset:
              thumbPosition.y + parseFloat(thumb.height) / 2 - trackPosition.y - parseFloat(track.height) / 2,
            thumbX: thumbPosition.x - trackPosition.x,
            expectedThumbX:
              (parseFloat(track.height) - parseFloat(thumb.height)) / 2 +
              (checked ? parseFloat(track.width) - parseFloat(track.height) : 0),
          };
        }, checked);
        assert.equal(geometry.width, geometry.expectedWidth);
        assert.equal(geometry.height, geometry.expectedHeight);
        assert.ok(Math.abs(geometry.trackOffsetX) < 0.1, JSON.stringify(geometry));
        assert.ok(Math.abs(geometry.trackOffsetY) < 0.1, JSON.stringify(geometry));
        assert.ok(Math.abs(geometry.centerOffset) < 0.1, JSON.stringify(geometry));
        assert.ok(Math.abs(geometry.thumbX - geometry.expectedThumbX) < 0.1, JSON.stringify(geometry));
      }
    });
  }
});

async function signIn(page: Page, origin: string, namespace: string, viewer: "joe" | "dell" = "joe") {
  const response = await page.request.post(`${origin}/api/test/seed`, { data: { namespace, viewer } });
  assert.equal(response.ok(), true);
}

test("A bare launch opens saved Deals before Home paints", async (t) => {
  const server = await startSettingsFixture();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const width of [1440, 390]) {
    await t.test(`${width}px`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const home = `${server.origin}/`;
      const deals = `${server.origin}/deals`;
      t.after(async () => {
        await page.unrouteAll({ behavior: "ignoreErrors" });
        await page.close();
      });
      await signIn(page, server.origin, `opening-page-launch-${width}`);
      await page.addInitScript(() => {
        if (location.pathname !== "/") return;
        localStorage.setItem("dealroom-open-on", "/deals");
        addEventListener("pagehide", () => {
          const paints = performance.getEntriesByName("first-contentful-paint").length;
          sessionStorage.setItem("home-paints", String(paints));
        });
      });
      await page.route(deals, async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response });
      });
      await page.goto(home, { waitUntil: "commit" });
      await page.waitForURL(deals);
      assert.equal(await page.evaluate(() => sessionStorage.getItem("home-paints")), "0", "Home painted before Deals");
      const primary = page.getByRole("navigation", { name: width === 390 ? "Phone navigation" : "Primary navigation" });
      await primary
        .getByRole("link", { name: "Deals", exact: true })
        .and(page.locator('[aria-current="page"]'))
        .waitFor();
      await page.goBack();
      assert.notEqual(page.url(), home, "A launch redirect replaces the Home history entry");
    });
  }
});

test("Opening page settings work at desktop and phone widths", async (t) => {
  const server = await startSettingsFixture();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const [width, launchPage] of [
    [1440, "Deals"],
    [390, "Calendar"],
  ] as const) {
    await t.test(`${width}px saves ${launchPage} for this device`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      t.after(() => page.close());
      const home = `${server.origin}/`;
      const settings = `${server.origin}/settings`;
      const destination = `${server.origin}/${launchPage.toLowerCase()}`;
      const openingPage = page.getByRole("combobox", { name: "Open on", exact: true });
      const selected = () => openingPage.locator("option:checked").textContent();
      const homeReady = page.locator("#homeRoot[data-home-ready]");
      const primary = page.getByRole("navigation", { name: width === 390 ? "Phone navigation" : "Primary navigation" });

      await signIn(page, server.origin, `settings-navigation-${width}`);
      await page.goto(home);
      await homeReady.waitFor({ state: "attached" });
      await page.getByRole("button", { name: "Joe: account and settings" }).click();
      await page.getByRole("link", { name: "Settings", exact: true }).click();
      await openingPage.waitFor();
      assert.equal(await page.locator('label[for="deviceOptIn"]').isVisible(), false);
      assert.equal(await page.locator('.settings-nav a[href="#phonePush"]').isVisible(), false);
      assert.equal(await openingPage.getAttribute("aria-describedby"), "openingPageHint");
      await page.getByText("Applies now on this device", { exact: true }).waitFor();
      assert.equal(await selected(), "Home");
      assert.deepEqual(await openingPage.locator("option").allTextContents(), ["Home", "Deals", "Calendar"]);
      await openingPage.selectOption({ label: launchPage });
      await page.reload();
      assert.equal(await selected(), launchPage);
      assert.equal(
        await openingPage.evaluate((control) => {
          const bounds = control.getBoundingClientRect();
          return (
            bounds.left >= 0 &&
            bounds.right <= innerWidth &&
            bounds.height >= (matchMedia("(pointer: coarse)").matches ? 44 : 28)
          );
        }),
        true,
      );

      await signIn(page, server.origin, `settings-navigation-${width}`, "dell");
      await page.goto(settings);
      assert.equal(await selected(), launchPage);
      await page.goto(home, { waitUntil: "commit" });
      await page.waitForURL(destination);
      if (launchPage === "Calendar") {
        await primary
          .getByRole("button", { name: "More", exact: true })
          .and(page.locator('[aria-current="page"]'))
          .click();
        await page
          .getByRole("dialog", { name: "More destinations" })
          .getByRole("link", { name: "Calendar" })
          .and(page.locator('[aria-current="page"]'))
          .waitFor();
        await page.keyboard.press("Escape");
      } else {
        await primary
          .getByRole("link", { name: launchPage, exact: true })
          .and(page.locator('[aria-current="page"]'))
          .waitFor();
      }
      await primary.getByRole("link", { name: "Home", exact: true }).click();
      await homeReady.waitFor({ state: "attached" });
      assert.equal(page.url(), home);
      await page.reload();
      await homeReady.waitFor({ state: "attached" });
      assert.equal(page.url(), home);

      await page.goto(`${server.origin}/workspace`);
      await homeReady.waitFor({ state: "attached" });
      assert.equal(page.url(), home);

      const deepLink = `${server.origin}/deals?view=list#board`;
      await page.goto(deepLink);
      await primary.getByRole("link", { name: "Deals", exact: true }).waitFor();
      assert.equal(page.url(), deepLink);
      await page.reload();
      assert.equal(page.url(), deepLink);
      await page.goBack();
      await homeReady.waitFor({ state: "attached" });
      assert.equal(page.url(), home);
      await page.goForward();
      assert.equal(page.url(), deepLink);

      const homeLink = `${home}?card=synthetic-review`;
      await page.goto(homeLink);
      await homeReady.waitFor({ state: "attached" });
      assert.equal(page.url(), homeLink);

      await page.goto(settings);
      await openingPage.selectOption({ label: "Home" });
      await page.goto(home);
      await homeReady.waitFor({ state: "attached" });
      assert.equal(page.url(), home);

      await page.evaluate(() => localStorage.setItem("dealroom-open-on", "/invalid"));
      await page.goto(home);
      await homeReady.waitFor({ state: "attached" });
      assert.equal(page.url(), home);

      await page.goto(settings);
      assert.equal(await selected(), "Home");
      await openingPage.selectOption({ label: "Deals" });
      await page.context().clearCookies();
      await page.goto(home);
      await page.getByRole("heading", { name: "Fixture sign in required" }).waitFor();
    });
  }
});

test("Save preferences sits above the phone navigation at 390×844", async (t) => {
  const server = await startSettingsFixture();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const theme of ["light", "dark"] as const)
    await t.test(theme, async (t) => {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        colorScheme: theme,
      });
      t.after(() => context.close());
      const page = await context.newPage();
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      await signIn(page, server.origin, `settings-save-phone-${theme}`, "joe");
      await page.goto(`${server.origin}/settings`);
      await page.locator("#prefForm:not([hidden])").waitFor();
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.locator("#openingPageHint").textContent(), "Applies now on this device");
      assert.equal(await page.locator("#singleKeySettingHint").textContent(), "Use J or K alone on this device");
      assert.equal(await page.locator('label[for="deviceOptIn"]').isVisible(), false);
      assert.equal(await page.locator("#quietHoursHint").textContent(), "Hold alerts, e.g. 10:00 PM–7:00 AM");
      assert.equal(await page.getByLabel("Quiet hours start").getAttribute("placeholder"), "Start");
      assert.equal(await page.getByLabel("Quiet hours end").getAttribute("placeholder"), "End");
      const fontSizes = await page.evaluate(() => {
        const select = document.getElementById("openingPage");
        const quietStart = document.getElementById("quietStart");
        return {
          select: select ? getComputedStyle(select).fontSize : "",
          quietStart: quietStart ? getComputedStyle(quietStart).fontSize : "",
        };
      });
      assert.equal(fontSizes.quietStart, fontSizes.select, "Quiet hours inputs match body control font size");
      const lines = (id: string) =>
        page
          .locator(id)
          .evaluate((hint) =>
            Math.round(hint.getBoundingClientRect().height / parseFloat(getComputedStyle(hint).lineHeight)),
          );
      assert.equal(await page.locator('.settings-nav a[href="#phonePush"]').isVisible(), false);
      const tabBar = page.getByRole("navigation", { name: "Settings sections" });
      await tabBar.getByRole("link", { name: "Commission splits" }).waitFor();
      const tabs = await tabBar.getByRole("link").all();
      assert.equal(tabs.length, 5);
      assert.doesNotMatch((await page.locator("#prefSummary").textContent()) ?? "", /device push/i);
      for (const tab of tabs) {
        await tab.scrollIntoViewIfNeeded();
        const reachable = await tab.evaluate((link) => {
          const { left, right, height, width } = link.getBoundingClientRect();
          const bar = link.parentElement?.getBoundingClientRect();
          return Boolean(bar && left >= bar.left && right <= bar.right && height >= 44 && width >= 44);
        });
        assert.ok(reachable, `${await tab.textContent()} fits within the scrolled tab bar with a 44px touch target`);
      }
      assert.equal(await lines("#quietHoursHint"), 1, "Quiet hours hint uses one line");
      const save = await page.getByRole("button", { name: "Save preferences" }).boundingBox();
      const nav = await page.getByRole("navigation", { name: "Phone navigation" }).boundingBox();
      assert.ok(save && nav);
      const bottom = save.y + save.height;
      const summary = await page.locator("#prefSummary").boundingBox();
      assert.ok(summary && summary.y + summary.height <= save.y);
      assert.ok(bottom <= nav.y - 16, `Save ends at ${bottom}, the nav starts at ${nav.y}`);
      t.diagnostic(`Save ends at ${bottom}px, the nav starts at ${nav.y}px.`);
    });
});

test("Engine Settings shows Sign-ins alongside the opening-page preference", async (t) => {
  const csrf = "synthetic-write-proof";
  const current = {
    id: "current",
    label: "Chrome on Mac",
    last_seen_at: "2026-11-29T13:00:00Z",
    signed_in_at: "2026-11-20T13:00:00Z",
    current: true,
  };
  const other = { ...current, id: "phone", label: "Safari on iPhone", last_seen_at: null, current: false };
  let sessions = [other, current];
  let denial: { status: number; session: number | "dell" } | undefined;
  let session: number | "dell" = 200;
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(buildRoot),
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const url = new URL(request.url);
          if (url.pathname === "/auth/session") {
            if (!sessions.length) return Response.json({ error: "not_authenticated" }, { status: 401 });
            if (session === "dell" || session === 200 || session === 202) {
              return Response.json(
                { actor: { slug: session === "dell" ? "dell" : "joe" }, csrf_token: csrf },
                { status: session === "dell" ? 200 : session },
              );
            }
            return Response.json({ error: "session_unavailable" }, { status: session });
          }
          if (url.pathname === "/auth/sessions" && request.method === "GET") return Response.json({ sessions });
          if (
            request.method === "POST" &&
            request.headers.get("origin") === url.origin &&
            request.headers.get("x-carr-csrf") === csrf
          ) {
            if (url.pathname === "/auth/sessions/revoke-others") {
              if (denial) {
                session = denial.session;
                return Response.json({ error: "forbidden" }, { status: denial.status });
              }
              sessions = [current];
              return new Response(null, { status: 204 });
            }
            if (url.pathname === "/auth/signout") {
              sessions = [];
              return new Response(null, { status: 303, headers: { location: "/" } });
            }
          }
          return Response.json({ error: "fixture_route_unavailable" }, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const width of [390, 1440]) {
    for (const theme of ["light", "dark"] as const) {
      await t.test(`${width}px ${theme}`, async (t) => {
        sessions = [other, current];
        session = 200;
        denial = { status: 403, session: 200 };
        const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
        t.after(() => page.context().close());
        await page.addInitScript(
          (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
          theme,
        );
        const response = await page.goto(`${server.origin}/settings?mode=live`);
        assert.equal(response?.status(), 200);
        const panes = page.locator(".settings-panes");
        await panes.waitFor();
        const alignment = await panes.evaluate((node) => {
          const { left } = node.getBoundingClientRect();
          const sheet =
            document.querySelector("#appTopbar .app-layout-title")?.getBoundingClientRect() ?? new DOMRect();
          return {
            offset: Math.abs(left - sheet.left),
            overflow: document.documentElement.scrollWidth - innerWidth,
          };
        });
        assert.equal(alignment.overflow, 0);
        if (width === 1440) assert.ok(alignment.offset <= 2, JSON.stringify(alignment));
        const shortcuts = page.locator("#openOn > .setting-row").nth(1);
        await shortcuts.getByRole("switch", { name: "Single-key shortcuts" }).waitFor();
        assert.equal(await shortcuts.evaluate((row) => getComputedStyle(row).borderTopWidth), "1px");
        if (width === 390) {
          const fit = await shortcuts.evaluate((row) => {
            const hint = row.querySelector(".setting-hint");
            if (hint) hint.textContent = "Use J or K alone on this device ".repeat(4);
            const control = row.querySelector(".setting-switch");
            if (!control) return null;
            const style = getComputedStyle(control);
            const track = parseFloat(style.getPropertyValue("--switch-width"));
            const reach = parseFloat(style.getPropertyValue("--reach-inline"));
            return {
              width: control.getBoundingClientRect().width,
              expected: track + 2 * reach,
              overflow: document.documentElement.scrollWidth - innerWidth,
            };
          });
          assert.ok(fit, "Single-key shortcuts has its switch");
          assert.equal(fit.width, fit.expected, "The switch keeps its full track beside a long label");
          assert.equal(fit.overflow, 0);
          const [status, topbar] = await Promise.all([
            page.locator("#appStatusHeadline").boundingBox(),
            page.locator("#appTopbar .app-layout-title").boundingBox(),
          ]);
          assert.ok(status && topbar && Math.abs(status.x - topbar.x) <= 0.5, "App status aligns with the page title");
        }
        const openingPage = page.getByRole("combobox", { name: "Open on", exact: true });
        await openingPage.selectOption("/calendar");
        await page.reload();
        assert.equal(await openingPage.inputValue(), "/calendar");
        assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
        const signIns = page.getByRole("region", { name: "Sign-ins", exact: true });
        const currentRow = signIns.getByRole("listitem").filter({ hasText: "This device" });
        await currentRow.waitFor({ timeout: 5_000 });
        assert.match((await currentRow.textContent()) ?? "", /Chrome on Mac/);
        assert.match((await signIns.textContent()) ?? "", /Last used unknown/);

        const revokeOthers = signIns.getByRole("button", { name: "Sign out everywhere else" });
        await revokeOthers.click();
        const confirmation = page.getByRole("dialog", { name: "Sign out of 1 other device?" });
        await confirmation.waitFor();
        const confirm = confirmation.getByRole("button", { name: "Sign out", exact: true });
        for (const control of [revokeOthers, confirm]) {
          assert.equal(
            await control.evaluate((element) => {
              const { left, right, height } = element.getBoundingClientRect();
              const minHeight = matchMedia("(pointer: coarse)").matches ? 44 : 28;
              return left >= 0 && right <= innerWidth && height >= minHeight;
            }),
            true,
          );
        }
        await confirm.press("Enter");
        const refusal = signIns.getByText("Couldn't sign out.", { exact: true });
        const ended = page.getByRole("heading", { name: "Session ended", exact: true });
        await refusal.or(ended).first().waitFor();
        assert.equal(await refusal.isVisible(), true, "a verified partner stays in Settings after a refused write");
        assert.equal(await openingPage.isVisible(), true);
        assert.equal(await signIns.getByRole("listitem").filter({ hasText: other.label }).isVisible(), true);
        const refresh = signIns.getByRole("button", { name: "Refresh" });
        assert.equal(await refresh.evaluate((button) => button === document.activeElement), true);
        await page.keyboard.press("Enter");
        await revokeOthers.and(page.locator(":enabled")).waitFor();
        assert.equal(await signIns.evaluate((region) => region.contains(document.activeElement)), true);

        denial = undefined;
        await revokeOthers.click();
        await confirm.click();
        await revokeOthers.waitFor({ state: "hidden" });
        assert.equal(await signIns.getByRole("listitem").count(), 1);
        await page.getByRole("button", { name: "Joe: account and settings" }).waitFor();
        await currentRow.getByRole("button", { name: "Sign out", exact: true }).click();
        await page.waitForURL(`${server.origin}/public-shell/session-ended.html`);
        assert.equal(sessions.length, 0);

        for (const [status, verified] of [
          [401, 200],
          [403, 401],
          [403, "dell"],
          [403, 503],
          [403, 202],
        ] as const) {
          await t.test(`retires after revoke ${status} and session ${verified}`, async (t) => {
            sessions = [other, current];
            session = 200;
            denial = { status, session: verified };
            const page = await browser.newPage({
              viewport: { width, height: 900 },
              colorScheme: theme,
            });
            t.after(() => page.context().close());
            await page.goto(`${server.origin}/settings?mode=live`);
            await page.getByRole("button", { name: "Sign out everywhere else" }).click();
            await page.getByRole("dialog").getByRole("button", { name: "Sign out", exact: true }).press("Enter");
            const refusal = page.getByText("Couldn't sign out.", { exact: true });
            const ended = page.getByRole("heading", { name: "Session ended", exact: true });
            await ended.or(refusal).first().waitFor();
            assert.equal(await refusal.count(), 0, "a failed session check retires Settings");
            await page.waitForURL((url) => url.pathname === "/public-shell/session-ended.html");
            await ended.waitFor();
            assert.equal(await page.getByRole("region", { name: "Sign-ins", exact: true }).count(), 0);
          });
        }
      });
    }
  }
});

test("Settings signs out from the account menu", async (t) => {
  const server = await startSettingsFixture();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const deviceRequests: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/auth/sessions")) deviceRequests.push(pathname);
  });
  await signIn(page, server.origin, "settings-account-signout");
  await page.goto(`${server.origin}/settings?mode=live`);
  await page.getByRole("button", { name: "Joe: account and settings" }).click();
  await page.getByRole("heading", { name: "Sign-ins", exact: true }).waitFor();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.waitForURL(`${server.origin}/public-shell/session-ended.html`);
  assert.equal((await page.request.get(`${server.origin}/auth/session`)).status(), 401);
  assert.deepEqual(deviceRequests, ["/auth/sessions"]);
});

test("Settings turns off single-key shortcuts and keeps command shortcuts active", async (t) => {
  const server = await startSettingsFixture();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  t.after(() => page.close());
  await signIn(page, server.origin, "single-key-setting");
  await page.goto(`${server.origin}/settings`);
  const setting = page.getByRole("switch", { name: "Single-key shortcuts" });
  assert.equal(await setting.isChecked(), true);
  const addControls = () =>
    page.evaluate(() => {
      // Settings draws its controls on the title's row; it has no band below it.
      const toolbar = document.getElementById("appActionsSlot");
      for (const [name, hook] of [
        ["filter", "data-shortcut-filter"],
        ["pane", "data-pane-toggle"],
        ["decision", "data-pane-primary"],
      ] as const) {
        const control = document.createElement("button");
        control.setAttribute(hook, "");
        control.textContent = name;
        control.addEventListener("click", () => {
          control.dataset.invoked = "true";
        });
        toolbar?.append(control);
      }
      document.body.tabIndex = -1;
      document.body.focus();
    });
  await addControls();
  for (const key of ["f", "Space", "e"]) await page.keyboard.press(key);
  assert.equal(await page.locator('#appActionsSlot [data-invoked="true"]').count(), 3);

  await setting.focus();
  await setting.press("Space");
  assert.equal(await setting.isChecked(), false);
  await page.reload();
  assert.equal(await setting.isChecked(), false);
  await addControls();
  for (const key of ["f", "Space", "e", "?"]) await page.keyboard.press(key);
  assert.equal(await page.locator('#appActionsSlot [data-invoked="true"]').count(), 0);
  assert.equal(await page.getByRole("dialog", { name: "Keyboard shortcuts" }).isVisible(), false);
  await page.keyboard.press("ControlOrMeta+K");
  await page.getByRole("dialog", { name: "Quick switcher" }).waitFor();
  assert.equal(await page.getByRole("combobox", { name: "Jump to" }).isVisible(), true);
});

test("The settings band marks the section in view as its selected tab", async (t) => {
  const server = await startSettingsFixture();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await signIn(page, server.origin, "settings-section-tabs");
  await page.goto(`${server.origin}/settings`);
  const band = page.getByRole("navigation", { name: "Settings sections" });
  const current = () => band.locator('[aria-current="true"]').allTextContents();
  await band.locator('[aria-current="true"]').waitFor();
  assert.deepEqual(await current(), ["App status"], "the first section starts selected");
  const selected = band.getByRole("link", { name: "App status" });
  const shape = await selected.evaluate(async (link) => {
    const label = link.firstElementChild;
    if (!label) throw Error("Missing Settings link label");
    await Promise.all(label.getAnimations().map((animation) => animation.finished));
    const target = link.getBoundingClientRect();
    const mark = label.getBoundingClientRect();
    return {
      linkShadow: getComputedStyle(link).boxShadow,
      labelShadow: getComputedStyle(label).boxShadow,
      labelHeight: mark.height,
      offset: Math.abs((target.top + target.bottom - mark.top - mark.bottom) / 2),
    };
  });
  assert.equal(shape.linkShadow, "none");
  assert.match(shape.labelShadow, /1px/);
  assert.equal(shape.labelHeight, 28);
  assert.ok(shape.offset <= 0.5);

  await page.getByRole("region", { name: "Commission splits" }).getByRole("form", { name: "Joe" }).waitFor();
  await band.getByRole("link", { name: "Notifications", exact: true }).click();
  await page.waitForFunction(() => {
    const sheet = document.getElementById("appMainSlot");
    return sheet && sheet.scrollTop > 0 && sheet.scrollHeight - sheet.clientHeight - sheet.scrollTop <= 1;
  });
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
  assert.deepEqual(await current(), ["Notifications"], "one tab is selected at a time");
});

test("Settings hides all phone alert controls without calling phone-push routes while preserving quiet hours and date warnings", async (t) => {
  const csrf = "synthetic-settings-csrf";
  const validConfig = {
    ok: true,
    schema_version: "web-push-config.v1",
    vapid_key_version: "fixture1",
    public_key: `B${"A".repeat(86)}`,
  };
  let pushConfigured = false;
  let phonePushRequests: string[] = [];
  let morningSummaryRequests: string[] = [];
  let savedPreferences: Record<string, unknown>[] = [];
  let savedWarnings: {
    offsets: { option_notice: number[]; lease_end: number[]; loi_expiry: number[]; other: number[] };
    delivery_time: string;
    push_enabled: boolean;
  }[] = [];
  let preferenceState: {
    time_zone: string;
    push_to_device: boolean;
    quiet_from: string | null;
    quiet_until: string | null;
    sweep_times: string[];
    base_version: number;
  } = {
    time_zone: "America/Chicago",
    push_to_device: true,
    quiet_from: null,
    quiet_until: null,
    sweep_times: ["08:00", "12:30"],
    base_version: 2,
  };
  let warningState: {
    offsets: { option_notice: number[]; lease_end: number[]; loi_expiry: number[]; other: number[] };
    delivery_time: string;
    push_enabled: boolean;
    push_to_device: boolean;
    effective_from: string | null;
    base_version: number;
  } = {
    offsets: { option_notice: [180, 90, 30], lease_end: [365, 180, 90], loi_expiry: [3, 1], other: [7] },
    delivery_time: "08:00",
    push_enabled: true,
    push_to_device: true,
    effective_from: null,
    base_version: 1,
  };
  const morningSummaryState = {
    enabled: false,
    delivery_time: "07:30",
    cutoff_time: "12:00",
    effective_from: null,
    revision: 0,
    push_to_device: true,
    quiet_from: null,
    quiet_until: null,
    time_zone: "America/Chicago",
  };
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(buildRoot),
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const url = new URL(request.url);
          if (url.pathname === "/auth/session") {
            return Response.json({ actor: { slug: "joe" }, csrf_token: csrf });
          }
          if (url.pathname.startsWith("/api/engine/phone-push/")) {
            phonePushRequests.push(url.pathname);
            if (url.pathname === "/api/engine/phone-push/config") {
              return pushConfigured
                ? Response.json(validConfig)
                : Response.json({ error: "push_not_configured" }, { status: 503 });
            }
            return Response.json({ ok: true, schema_version: "web-push-registry.v1", subscriptions: [] });
          }
          if (url.pathname === "/api/engine/preferences" && request.method === "GET") {
            return Response.json(preferenceState);
          }
          if (url.pathname === "/api/engine/preferences" && request.method === "POST") {
            const raw: unknown = await request.json();
            assert.ok(typeof raw === "object" && raw !== null);
            const body = Object.fromEntries(Object.entries(raw));
            savedPreferences.push(body);
            const sweeps =
              Array.isArray(body.sweep_times) &&
              body.sweep_times.every((value): value is string => typeof value === "string")
                ? body.sweep_times
                : preferenceState.sweep_times;
            preferenceState = {
              ...preferenceState,
              push_to_device: Boolean(body.push_to_device),
              quiet_from: typeof body.quiet_from === "string" ? body.quiet_from : null,
              quiet_until: typeof body.quiet_until === "string" ? body.quiet_until : null,
              sweep_times: sweeps,
              base_version: preferenceState.base_version + 1,
            };
            return Response.json({ ok: true, ...preferenceState });
          }
          if (url.pathname === "/api/engine/preferences/contract-date-warnings" && request.method === "GET") {
            return Response.json(warningState);
          }
          if (url.pathname === "/api/engine/preferences/contract-date-warnings" && request.method === "POST") {
            const raw: unknown = await request.json();
            assert.ok(typeof raw === "object" && raw !== null);
            const body = Object.fromEntries(Object.entries(raw));
            const rawOffsets =
              typeof body.offsets === "object" && body.offsets !== null
                ? Object.fromEntries(Object.entries(body.offsets))
                : {};
            const numberList = (value: unknown, fallback: number[]) =>
              Array.isArray(value) && value.every((item): item is number => typeof item === "number")
                ? value
                : fallback;
            const offsets = {
              option_notice: numberList(rawOffsets.option_notice, warningState.offsets.option_notice),
              lease_end: numberList(rawOffsets.lease_end, warningState.offsets.lease_end),
              loi_expiry: numberList(rawOffsets.loi_expiry, warningState.offsets.loi_expiry),
              other: numberList(rawOffsets.other, warningState.offsets.other),
            };
            const deliveryTime =
              typeof body.delivery_time === "string" ? body.delivery_time : warningState.delivery_time;
            const pushEnabled = typeof body.push_enabled === "boolean" ? body.push_enabled : warningState.push_enabled;
            savedWarnings.push({ offsets, delivery_time: deliveryTime, push_enabled: pushEnabled });
            warningState = {
              ...warningState,
              offsets,
              delivery_time: deliveryTime,
              push_enabled: pushEnabled,
              effective_from: "2026-12-20T14:00:00.000Z",
              base_version: warningState.base_version + 1,
            };
            return Response.json({ ok: true, ...warningState });
          }
          if (url.pathname === "/api/engine/preferences/morning-summary") {
            morningSummaryRequests.push(url.pathname);
            return Response.json(morningSummaryState);
          }
          return Response.json({ error: "fixture_route_unavailable" }, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const configured of [false, true]) {
    await t.test(
      `phone push ${configured ? "configured" : "unconfigured"} keeps all phone alert controls hidden and saves non-push settings`,
      async (t) => {
        pushConfigured = configured;
        phonePushRequests = [];
        morningSummaryRequests = [];
        savedPreferences = [];
        savedWarnings = [];
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        t.after(() => page.close());
        await page.goto(`${server.origin}/settings?mode=live`);
        await page.locator("#prefForm:not([hidden])").waitFor();
        const warningsSection = page.getByRole("region", { name: "Contract-date warnings" });
        await warningsSection.getByLabel("Option notice").waitFor();

        assert.deepEqual(phonePushRequests, []);
        assert.deepEqual(morningSummaryRequests, []);
        assert.equal(await page.locator("#phonePush").isVisible(), false);
        assert.equal(await page.locator("#phonePush").innerHTML(), "");
        assert.equal(await page.locator('.settings-nav a[href="#phonePush"]').count(), 0);
        assert.equal(await page.getByRole("link", { name: /phone alerts/i }).count(), 0);
        assert.equal(await page.locator('label[for="deviceOptIn"]').isVisible(), false);
        assert.equal(await page.getByRole("switch", { name: "Device push" }).count(), 0);
        assert.equal(await page.locator("#date-warning-push-enabled").count(), 0);
        assert.equal(await page.getByRole("switch", { name: /phone push for date warnings/i }).count(), 0);
        assert.equal(await page.getByRole("region", { name: "Morning phone summary" }).count(), 0);
        assert.equal(await page.getByText(/unavailable until the public notification key/i).count(), 0);
        assert.equal(
          await page
            .locator('#prefForm [aria-labelledby="quietHoursName"]')
            .evaluate((row) => getComputedStyle(row).borderTopWidth),
          "0px",
        );

        if (!configured) {
          assert.equal(
            await page.locator("#prefSummary").textContent(),
            "Saved: No quiet hours set · Sweeps 08:00, 12:30 Central",
          );
          await page.locator("#quietStart").fill("10:00 PM");
          await page.locator("#quietEnd").fill("7:00 AM");
          await page.locator("#sweepTimes").fill("08:00, 13:00");
          await page.locator("#prefSave").click();
          await page.locator("#prefMessage", { hasText: "Saved" }).waitFor();
          await page
            .locator("#prefSummary", {
              hasText: "Saved: Quiet hours 10:00 PM to 7:00 AM · Sweeps 08:00, 13:00 Central",
            })
            .waitFor();

          assert.equal(savedPreferences.length, 1);
          assert.equal(savedPreferences[0]?.push_to_device, true, "existing device_opt_in is preserved silently");
          assert.equal(savedPreferences[0]?.quiet_from, "22:00");
          assert.equal(savedPreferences[0]?.quiet_until, "07:00");
          assert.deepEqual(savedPreferences[0]?.sweep_times, ["08:00", "13:00"]);

          await warningsSection.getByLabel("Option notice").fill("120, 60, 15");
          await warningsSection.getByLabel("Delivery time (Central)").fill("09:15");
          await warningsSection.getByRole("button", { name: "Save warning settings" }).click();
          await warningsSection.getByText("Contract-date warning settings saved.").waitFor();

          assert.equal(savedWarnings.length, 1);
          assert.equal(savedWarnings[0]?.push_enabled, true, "existing push_enabled is preserved silently");
          assert.equal(savedWarnings[0]?.delivery_time, "09:15");
          assert.deepEqual(savedWarnings[0]?.offsets.option_notice, [120, 60, 15]);
        } else {
          assert.equal(
            await page.locator("#prefSummary").textContent(),
            "Saved: Quiet hours 10:00 PM to 7:00 AM · Sweeps 08:00, 13:00 Central",
          );
        }
      },
    );
  }
});
