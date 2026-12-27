import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import worker from "../src/worker.ts";
import { chromium } from "./browser-harness.ts";
import { crops, deal, portalMedia, portalWebsitePage } from "./portal-presentation-website-fixtures.ts";

const origin = "https://portal.example.test";
const assets = await appAssetSnapshot();
const shots = process.env.CLIENT_PORTAL_SHOTS;
if (shots) await mkdir(shots, { recursive: true });

const env = {
  APP_ENV: "fixture",
  GIT_SHA: "",
  CLIENT_PORTAL_ORIGIN: origin,
  CLIENT_PORTAL: {
    async fetch(request: Request) {
      const { pathname } = new URL(request.url);
      if (pathname.includes("/media/")) return new Response(null, { status: 404 });
      return Response.json(portalWebsitePage(pathname.startsWith("/preview/")), {
        headers: { "x-portal-csrf": "proof" },
      });
    },
  },
  ASSETS: {
    async fetch(request: Request) {
      const path = new URL(request.url).pathname;
      const asset = assets.get(path) ?? assets.get(`${path}.html`);
      return asset
        ? new Response(new Uint8Array(asset.body), { headers: { "content-type": asset.contentType } })
        : new Response(null, { status: 404 });
    },
  },
};

for (const [width, height] of [
  [390, 844],
  [1440, 900],
] as const) {
  test(`the client portal website hydrates the shared map, filters and detail under the portal CSP at ${width}px`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height } });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" && !message.text().includes("404")) errors.push(message.text());
    });
    const missing: string[] = [];
    await page.route(`${origin}/**`, async (route) => {
      const response = await worker.fetch(
        new Request(route.request().url(), { headers: route.request().headers() }),
        env,
      );
      if (response.status === 404) missing.push(new URL(route.request().url()).pathname);
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    });

    for (const preview of [false, true]) {
      const prefix = preview ? "/preview" : "";
      missing.length = 0;
      await page.goto(`${origin}${prefix}/deals/${deal}/website`);
      const site = page.locator(".presentation-website");
      await site.locator(".website-map .website-marker").first().waitFor();
      assert.equal(await site.count(), 1);
      assert.equal(
        await site.evaluate((root) => getComputedStyle(root).getPropertyValue("--website-brand").trim()),
        "#14213d",
      );

      const frame = await site.locator(".website-map-frame").boundingBox();
      assert.ok(frame && frame.height > 100, "map frame takes the shared stylesheet's size");
      assert.equal(
        await site
          .locator(".website-marker")
          .first()
          .evaluate((marker) => getComputedStyle(marker).position),
        "absolute",
        "the shared website stylesheet is linked",
      );
      for (const marker of await site.locator(".website-marker").all()) {
        const box = await marker.boundingBox();
        assert.ok(box && box.x >= frame.x && box.x + box.width <= frame.x + frame.width + 1, "pin sits inside the map");
      }
      const pin = site.locator(".website-marker").first();
      const pinBox = await pin.boundingBox();
      const pinSide = (await page.evaluate(() => matchMedia("(pointer: coarse)").matches)) ? 44 : 32;
      assert.deepEqual([pinBox?.width, pinBox?.height], [pinSide, pinSide], "a single-digit pin is a circle");
      const raised = await site.evaluate((root) => {
        const probe = root.appendChild(document.createElement("span"));
        probe.style.background = "var(--bg-raised)";
        const color = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return color;
      });
      await pin.hover();
      assert.equal(
        await pin.evaluate(async (marker) => {
          await Promise.all(marker.getAnimations().map((animation) => animation.finished));
          return getComputedStyle(marker).backgroundColor;
        }),
        raised,
        "a hovered pin keeps the website's opaque raised fill",
      );
      const title = site.locator(".website-card h3 button").first();
      await title.hover();
      assert.deepEqual(
        await title.evaluate(async (button) => {
          await Promise.all(button.getAnimations().map((animation) => animation.finished));
          return [button.getBoundingClientRect().height < 44, getComputedStyle(button).backgroundColor];
        }),
        [true, "rgba(0, 0, 0, 0)"],
        "card titles take neither the portal's button height nor its hover fill",
      );
      await page.mouse.move(0, 0);
      assert.equal(
        await site.locator(".website-map figcaption").textContent(),
        "Approximate locators300 Example Court · Location not verified",
      );

      await site.getByRole("button", { name: "For lease", exact: true }).click();
      assert.equal(await site.locator("li[data-candidate]:visible").count(), 2);
      assert.equal(await site.locator(".website-marker:visible").count(), 1);
      await site.getByRole("button", { name: "All", exact: true }).click();

      await site.getByRole("button", { name: "Property 1 · 100 Example Parkway" }).click();
      const dialog = page.locator("dialog.website-detail");
      await dialog.waitFor();
      assert.equal(await dialog.locator("#website-detail-title").textContent(), "100 Example Parkway");
      assert.deepEqual(
        await dialog.locator("img").evaluateAll((images) => images.map((image) => image.getAttribute("src"))),
        [portalMedia(prefix, crops.sale)],
      );
      if (shots) await page.screenshot({ path: `${shots}/${preview ? "preview" : "client"}-${width}-detail.png` });
      await dialog.getByRole("button", { name: "Close" }).click();
      await dialog.waitFor({ state: "hidden" });

      await site.getByRole("button", { name: "Sources" }).click();
      assert.match(
        (await site.locator('section[aria-label="Sources"]').textContent()) ?? "",
        /Example Listing Service/,
      );
      await site.getByRole("button", { name: "Properties" }).click();

      assert.equal(
        await page.getByRole("link", { name: "Share feedback" }).getAttribute("href"),
        `${prefix}/deals/${deal}/properties`,
      );
      assert.equal(
        await page.getByRole("link", { name: preview ? "Message Dell" : "Message Joe" }).getAttribute("href"),
        `${prefix}/deals/${deal}/messages`,
      );
      assert.equal(await page.locator('[src*="/api/engine"], [href*="/api/engine"]').count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(
        missing.filter((path) => !path.includes("/media/")),
        [],
        "every portal page asset is on the enumerated list",
      );
      await page.evaluate(() => document.fonts.ready);
      if (shots)
        await page.screenshot({ path: `${shots}/${preview ? "preview" : "client"}-${width}.png`, fullPage: true });
    }
    assert.deepEqual(errors, []);
  });
}
