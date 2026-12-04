import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "playwright";
import { createQaServer } from "../scripts/qa-fixture-server.mjs";
import { chromium } from "./browser-harness.mjs";

const REST_BAR = "matrix(0, 0, 0, 1, 0, 0)";

async function openDeal(page: Page, origin: string, namespace: string) {
  await page.addInitScript(() =>
    localStorage.setItem(
      "doctorcre.visual-preferences",
      JSON.stringify({ walkthroughSeen: { joe: true, dell: true } }),
    ),
  );
  await page.request.post(`${origin}/api/test/seed`, { data: { namespace, viewer: "joe", reset: true } });
  await page.goto(`${origin}/deals?deal=d14`);
  await page.locator(".deal-detail > .workspace-header").waitFor();
  await page.locator(".deal-path").first().waitFor();
}

// The region the Deal Workspace scrolls in: the shell's main region on a computer, the page on a phone.
// The page's CSP forbids string evaluation, so each probe carries this lookup itself.
const region = (page: Page) =>
  page.evaluateHandle(() => {
    const main = document.querySelector<HTMLElement>(".app-layout-main");
    return main && getComputedStyle(main).overflowY === "auto" ? main : document.documentElement;
  });

async function scrollRegion(page: Page, top: number) {
  await (await region(page)).evaluate((element, top) => {
    element.scrollTop = top;
  }, top);
}

async function regionMarked(page: Page, scrolled: boolean) {
  await page.waitForFunction(({ element, scrolled }) => element.dataset.scrolled === (scrolled ? "true" : undefined), {
    element: await region(page),
    scrolled,
  });
}

// A long synthetic feed whose later rows start below the fold.
async function addFeed(page: Page) {
  await (await region(page)).evaluate((element) => {
    const list = document.createElement("ul");
    list.className = "knowledge-list";
    for (let row = 0; row < 80; row++) {
      const item = document.createElement("li");
      item.style.height = "48px";
      item.textContent = `Row ${row}`;
      list.append(item);
    }
    element.prepend(list);
  });
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

const feed = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".knowledge-list > li")].map((row) => ({
      top: row.getBoundingClientRect().top,
      reveal: row.dataset.reveal ?? null,
      opacity: getComputedStyle(row).opacity,
    })),
  );

test("Scroll cues stay out of the resting screen and follow a partner's scroll", async (t) => {
  const server = await (await createQaServer()).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const width of [1440, 390])
    await t.test(`${width}px`, async (t) => {
      const phone = width === 390;
      const page = await browser.newPage({
        viewport: { width, height: phone ? 844 : 960 },
        hasTouch: phone,
        isMobile: phone,
      });
      t.after(() => page.close());
      await openDeal(page, server.origin, `scroll-motion-${width}`);

      const rest = await page.evaluate(() => {
        const header = document.querySelector(".deal-detail > .workspace-header");
        return {
          scrolled: document.querySelectorAll("[data-scrolled]").length,
          bar: header && getComputedStyle(header, "::after").transform,
          shadow: header && getComputedStyle(header).boxShadow,
          snap: getComputedStyle(document.querySelector(".critical-dates") ?? document.body).scrollSnapType,
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      assert.equal(rest.scrolled, 0, "nothing is marked scrolled at rest");
      assert.equal(rest.bar, REST_BAR, "the reading line is empty at rest");
      assert.equal(rest.shadow, "none");
      assert.equal(rest.snap, "x", "dates snap by proximity");
      assert.equal(rest.overflow, 0, "the page never scrolls sideways");

      await scrollRegion(page, 1e6);
      await regionMarked(page, true);
      const moved = await page.evaluate(() => {
        const header = document.querySelector(".deal-detail > .workspace-header");
        return header && [getComputedStyle(header).boxShadow, getComputedStyle(header, "::after").transform];
      });
      assert.notEqual(moved?.[0], "none", "the sticky header separates from content under it");
      assert.notEqual(moved?.[1], REST_BAR, "the reading line grows with the scroll");

      await scrollRegion(page, 0);
      await regionMarked(page, false);
      assert.equal(
        await page.evaluate(() => {
          const header = document.querySelector(".deal-detail > .workspace-header");
          return header && getComputedStyle(header).boxShadow;
        }),
        "none",
      );
    });

  await t.test("feed rows below the fold settle in; visible rows never dim", async (t) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    t.after(() => page.close());
    await openDeal(page, server.origin, "scroll-motion-feed");
    await addFeed(page);
    const rows = await feed(page);
    const fold = Math.min(
      960,
      await (await region(page)).evaluate((element) => element.getBoundingClientRect().bottom),
    );
    const visible = rows.filter(({ top }) => top < fold);
    const below = rows.filter(({ top }) => top >= fold);
    assert.ok(visible.length > 0 && below.length > 0);
    assert.ok(visible.every(({ reveal, opacity }) => reveal === null && opacity === "1"));
    assert.ok(below.every(({ reveal }) => reveal === "below"));

    await scrollRegion(page, 1e6);
    await page.waitForFunction(() => {
      const last = document.querySelector<HTMLElement>(".knowledge-list > li:last-child");
      return last && !last.dataset.reveal && getComputedStyle(last).opacity === "1";
    });
  });

  await t.test("reduced motion turns every scroll animation off", async (t) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: "reduce" });
    t.after(() => page.close());
    await openDeal(page, server.origin, "scroll-motion-reduce");
    await addFeed(page);
    assert.ok((await feed(page)).every(({ reveal, opacity }) => reveal === null && opacity === "1"));
    await scrollRegion(page, 1e6);
    await regionMarked(page, true);
    assert.equal(
      await page.evaluate(() => {
        const header = document.querySelector(".deal-detail > .workspace-header");
        return header && getComputedStyle(header, "::after").transform;
      }),
      REST_BAR,
    );

    const toggled = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    t.after(() => toggled.close());
    await openDeal(toggled, server.origin, "scroll-motion-toggle");
    await addFeed(toggled);
    assert.ok((await feed(toggled)).some(({ reveal }) => reveal === "below"));
    await toggled.evaluate(() => {
      document.documentElement.dataset.motion = "reduced";
    });
    await toggled.waitForFunction(() => !document.querySelector("[data-reveal]"));
  });
});
