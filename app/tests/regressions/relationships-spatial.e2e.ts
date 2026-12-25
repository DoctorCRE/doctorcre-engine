import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import { relationshipsAnswer, seats } from "../../test/fixtures/relationships.synthetic.ts";
import { isPhone, settled, spatialTest } from "./spatial.ts";

const test = spatialTest();
const spatial = { tags: ["regression", "spatial"], requires: ["browser"], retries: 0 };
type App = { open(path: string): Promise<void> };

const computerSizes = [
  { width: 1024, height: 768 },
  { width: 1280, height: 640 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];
const narrowSizes = [
  { width: 390, height: 844 },
  { width: 320, height: 568 },
  { width: 700, height: 900 },
  { width: 844, height: 390 },
];
const states = [
  ["empty", []],
  ["full", seats],
] as const;
const [firstSeat] = seats;
if (!firstSeat) throw Error("The Relationships fixture needs a seat");
const record = `&view=team&node=deal:${firstSeat.deal.id}&service=${firstSeat.service}`;

const serve = (browser: Browser, rows: readonly (typeof seats)[number][]) =>
  browser.route(/\/api\/engine\/relationships\//, (route) => {
    const answer = relationshipsAnswer(route.request.url, [...rows]);
    return route.fulfill({ status: answer?.status ?? 404, json: JSON.parse(JSON.stringify(answer?.json ?? null)) });
  });

async function open(app: App, browser: Browser, query = "") {
  await app.open(`/relationships?mode=live${query}`);
  await expect(browser.locator("#networkUpdated")).toHaveText(/^Updated /);
  await settled(browser);
}

const geometry = (browser: Browser) =>
  browser.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
    const page = document.documentElement;
    const rail = document.querySelector("#rmapRail");
    return {
      sideways: page.scrollWidth - innerWidth,
      down: page.scrollHeight - innerHeight,
      railScrolls: Boolean(rail && rail.scrollHeight > rail.clientHeight),
      band: box("#relationshipsTabs")?.top ?? null,
      panelInside: (box("#rmapPanel")?.bottom ?? Number.POSITIVE_INFINITY) <= innerHeight,
    };
  });

for (const [state, rows] of states) {
  test(`Relationships fills a computer screen without scrolling when ${state}`, spatial, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await serve(browser, rows);
    for (const viewport of computerSizes) {
      await browser.setViewport(viewport);
      await open(app, browser);
      const size = `${state} ${viewport.width}x${viewport.height}`;
      const list = await geometry(browser);
      expect(list, size).toEqual({
        ...list,
        sideways: 0,
        down: 0,
        railScrolls: state === "full",
        panelInside: true,
      });
      if (state === "empty") continue;
      await open(app, browser, record);
      await expect(browser.locator("#rmapHeadline")).toBeVisible();
      const opened = await geometry(browser);
      expect(opened, `${size} record`).toEqual({
        ...opened,
        sideways: 0,
        down: 0,
        band: list.band,
        panelInside: true,
      });
    }
  });

  test(`Relationships never scrolls sideways on a phone when ${state}`, spatial, async ({ app, browser }) => {
    if (!(await isPhone(browser))) return;
    await serve(browser, rows);
    for (const viewport of narrowSizes) {
      await browser.setViewport(viewport);
      for (const query of ["", "&view=intro", "&view=ref", ...(rows.length ? [record] : [])]) {
        await open(app, browser, query);
        expect((await geometry(browser)).sideways, `${state} ${viewport.width}x${viewport.height} ${query}`).toBe(0);
      }
    }
  });
}
