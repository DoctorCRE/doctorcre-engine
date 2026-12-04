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

      // A reader nested in the region keeps an empty line while only the region scrolls.
      await (await region(page)).evaluate((element) => {
        const side = document.createElement("div");
        side.className = "activity-side nested-reader";
        const list = document.createElement("div");
        list.className = "activity-list";
        Object.assign(list.style, { height: "120px", overflowY: "auto" });
        for (let row = 0; row < 20; row++) {
          const item = document.createElement("div");
          item.style.height = "40px";
          list.append(item);
        }
        side.append(list);
        element.append(side);
      });
      await scrollRegion(page, 1e6);
      await regionMarked(page, true);
      const moved = await page.evaluate(() => {
        const header = document.querySelector(".deal-detail > .workspace-header");
        return header && [getComputedStyle(header).boxShadow, getComputedStyle(header, "::after").transform];
      });
      assert.notEqual(moved?.[0], "none", "the sticky header separates from content under it");
      assert.notEqual(moved?.[1], REST_BAR, "the reading line grows with the scroll");
      assert.equal(
        await page
          .locator(".nested-reader > .activity-list")
          .evaluate((list) => getComputedStyle(list, "::before").transform),
        REST_BAR,
        "an untouched nested reader keeps an empty line",
      );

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

    // The End key jumps past every waiting row in one step; none may stay faint.
    await page.locator(".knowledge-list > li").first().click();
    await page.keyboard.press("End");
    await regionMarked(page, true);
    await page.waitForFunction(() =>
      [...document.querySelectorAll<HTMLElement>(".knowledge-list > li")].every(
        (row) => !row.dataset.reveal && getComputedStyle(row).opacity === "1",
      ),
    );
  });

  await t.test("headers, readers and strips beyond the Deal Workspace answer their own scroll", async (t) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    t.after(() => page.close());
    await openDeal(page, server.origin, "scroll-motion-regions");
    await page.evaluate(() => {
      const box = (classes: string, style: Partial<CSSStyleDeclaration> = {}, children: Node[] = []) => {
        const element = document.createElement("div");
        element.className = classes;
        Object.assign(element.style, style);
        element.append(...children);
        return element;
      };
      const rows = (count: number, style: Partial<CSSStyleDeclaration> = { height: "40px" }) =>
        Array.from({ length: count }, () => box("", style));
      const scroller = { height: "120px", overflowY: "auto" };
      const strip = (count: number) =>
        box(
          "critical-dates",
          { display: "flex", width: "200px", overflowX: "auto" },
          rows(count, { flex: "none", width: "100px", height: "20px" }),
        );
      const host = box("synthetic-regions", {}, [
        box("invoice-ledger", {}, [
          box("invoice-table", scroller, [box("invoice-column-head", { position: "sticky", top: "0" }), ...rows(20)]),
        ]),
        box("directory", scroller, [box("list-head", { position: "sticky", top: "0" }), ...rows(20)]),
        box("activity-side", {}, [box("activity-list", scroller, rows(20))]),
        box("playbook-inspector-body", scroller, rows(20)),
        strip(10),
        strip(1),
      ]);
      document.body.prepend(host);
    });
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

    const read = () =>
      page.evaluate(() => {
        const at = (selector: string) => document.querySelector(`.synthetic-regions ${selector}`) ?? document.body;
        const [wide, narrow] = [...document.querySelectorAll<HTMLElement>(".synthetic-regions .critical-dates")];
        const list = at(".activity-list");
        return {
          heads: [at(".invoice-column-head"), at(".list-head")].map((head) => getComputedStyle(head).boxShadow),
          bars: [list, at(".playbook-inspector-body")].map((reader) => getComputedStyle(reader, "::before").transform),
          firstRow: (list.firstElementChild?.getBoundingClientRect().top ?? 0) - list.getBoundingClientRect().top,
          wide: wide && {
            scrollOverflowStart: wide.dataset.scrollOverflowStart,
            scrollOverflowEnd: wide.dataset.scrollOverflowEnd,
            shadow: getComputedStyle(wide).boxShadow,
          },
          narrow: narrow && {
            scrollOverflowStart: narrow.dataset.scrollOverflowStart,
            scrollOverflowEnd: narrow.dataset.scrollOverflowEnd,
            shadow: getComputedStyle(narrow).boxShadow,
          },
        };
      });
    const rest = await read();
    assert.deepEqual(rest.heads, ["none", "none"], "sticky headers draw nothing extra at rest");
    assert.deepEqual(rest.bars, [REST_BAR, REST_BAR], "reading lines are empty at rest");
    assert.equal(rest.firstRow, 0, "the reading line takes no room");
    assert.equal(rest.wide?.scrollOverflowStart, undefined);
    assert.equal(rest.wide?.scrollOverflowEnd, "true", "an overflowing strip marks the side with more");
    assert.notEqual(rest.wide?.shadow, "none");
    assert.deepEqual(
      rest.narrow,
      { scrollOverflowStart: undefined, scrollOverflowEnd: undefined, shadow: "none" },
      "a strip that fits draws no edge",
    );

    await page.evaluate(() => {
      for (const element of document.querySelectorAll(".synthetic-regions *")) {
        element.scrollTop = 1e6;
        element.scrollLeft = 1e6;
      }
    });
    await page.waitForFunction(() => document.querySelectorAll(".synthetic-regions [data-scrolled]").length === 4);
    const moved = await read();
    assert.ok(
      moved.heads.every((shadow) => shadow !== "none"),
      "sticky headers separate once their list scrolls",
    );
    assert.deepEqual(moved.bars, ["matrix(1, 0, 0, 1, 0, 0)", "matrix(1, 0, 0, 1, 0, 0)"]);
    assert.equal(moved.wide?.scrollOverflowStart, "true");
    assert.equal(moved.wide?.scrollOverflowEnd, undefined);
  });

  await t.test("portal photos sit untouched at the top and drift only while scrolled", async (t) => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    t.after(() => page.close());
    await openDeal(page, server.origin, "scroll-motion-photo");
    await page.evaluate(() => {
      const frame = document.createElement("figure");
      frame.className = "portal-media";
      const photo = document.createElement("img");
      Object.assign(photo, { width: 100, height: 100 });
      frame.append(photo);
      document.body.prepend(frame);
    });
    const photo = page.locator(".portal-media img");
    const transform = () => photo.evaluate((image) => getComputedStyle(image).transform);
    assert.equal(await transform(), "none");
    await page.evaluate(() => window.scrollTo(0, 300));
    await page.waitForFunction(
      () => getComputedStyle(document.querySelector(".portal-media img") ?? document.body).transform !== "none",
    );
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForFunction(
      () => getComputedStyle(document.querySelector(".portal-media img") ?? document.body).transform === "none",
    );
  });

  await t.test("reduced motion turns every scroll animation off", async (t) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: "reduce" });
    t.after(() => page.close());
    await openDeal(page, server.origin, "scroll-motion-reduce");
    await addFeed(page);
    assert.ok((await feed(page)).every(({ reveal, opacity }) => reveal === null && opacity === "1"));
    await scrollRegion(page, 1e6);
    await regionMarked(page, true);
    assert.deepEqual(
      await page.evaluate(() => {
        const header = document.querySelector(".deal-detail > .workspace-header") ?? document.body;
        return [
          getComputedStyle(header, "::after").transform,
          getComputedStyle(header).boxShadow,
          getComputedStyle(document.querySelector(".critical-dates") ?? document.body).scrollSnapType,
        ];
      }),
      [REST_BAR, "none", "none"],
      "no reading line, header depth or snap",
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
