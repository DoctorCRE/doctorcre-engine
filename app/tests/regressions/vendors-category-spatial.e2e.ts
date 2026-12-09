import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import {
  richRelationships,
  richVendorId,
  richVendorParty,
  vendorCategoryPath,
  vendorCategoryRead,
} from "../fixtures/vendors-category-spatial.ts";
import { isPhone, settled, spatialTest } from "./spatial.ts";

const test = spatialTest();
type App = { open(path: string): Promise<void>; baseUrl?: string | undefined };
const tags = { tags: ["regression", "spatial"], requires: ["browser"], retries: 0 } as const;

/**
 * Inside a category, from issue #2161: the Vendors reads answer the synthetic directory, with territory choices on and
 * the engine's party saves, so a vendor's relationship menu and Edit form open (they need ?mode=live on a local host).
 */
async function stubVendors(app: App, browser: Browser) {
  const origin = new URL(app.baseUrl ?? "").origin;
  // The production switches mark the page before its scripts run, so the marks land as soon as the page has a root.
  await browser.addInitScript(() => {
    const mark = () => {
      document.documentElement?.setAttribute("data-vendor-territory-tiles", "");
      document.documentElement?.setAttribute("data-clients-vendors-from-engine", "");
    };
    if (document.documentElement) return mark();
    new MutationObserver((_, observer) => {
      if (!document.documentElement) return;
      mark();
      observer.disconnect();
    }).observe(document, { childList: true });
  });
  await browser.route(new RegExp(`^${origin}/api/v1/business/vendors`), (route) =>
    route.fulfill({ body: vendorCategoryRead(route.request.url), contentType: "application/json" }),
  );
  await browser.route(new RegExp(`^${origin}/api/engine/parties/${richVendorId}$`), (route) =>
    route.fulfill({ json: richVendorParty }),
  );
  await browser.route(new RegExp(`^${origin}/api/engine/vendors/[^/]+/relationships`), (route) =>
    route.fulfill({
      json: route.request.url.includes(richVendorId)
        ? richRelationships
        : { ...richRelationships, sent_us: [], we_sent_them: [], worked_with: [], knows: [], can_introduce: [] },
    }),
  );
}

async function openCategory(app: App, browser: Browser, path: string) {
  await app.open(path);
  await expect(browser.locator("#recordList .record-row").first()).toBeVisible();
  await expect(browser.locator("#vendorTerritories > button").first()).toBeVisible();
  await settled(browser);
}

async function openRecord(browser: Browser, row: string) {
  await browser.locator(row).first().click();
  await expect(browser.locator("#recordPanel .record-panel-body .record-section").first()).toBeVisible();
  await settled(browser);
}

const computerSizes = [
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];

type CategoryFit = Awaited<ReturnType<typeof categoryFit>>;
/** How the category's grouped table, its band and an open vendor sit on the screen. */
function categoryFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const sheet = document.getElementById("appSheet")?.getBoundingClientRect();
    const list = document.getElementById("listRegion");
    const pane = document.getElementById("recordPanel");
    const paneBox = pane && !pane.hidden ? pane.getBoundingClientRect() : null;
    const body = pane?.querySelector(".v2-pane-body");
    const band = [
      ...document.querySelectorAll<HTMLElement>(
        "#scopeSwitch, #searchInput, #vendorTerritoryPicker, #filterButton, #groupBy",
      ),
    ].filter((node) => node.checkVisibility());
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      region: slot ? slot.scrollHeight - slot.clientHeight : 0,
      sideways: document.documentElement.scrollWidth - innerWidth,
      listSideways: list ? list.scrollWidth - list.clientWidth : 0,
      listHeight: Math.round(list?.getBoundingClientRect().height ?? 0),
      bandRows: new Set(
        band.map((node) =>
          Math.round((node.getBoundingClientRect().top + node.getBoundingClientRect().height / 2) / 8),
        ),
      ).size,
      rowHeights: [
        ...new Set(
          [...document.querySelectorAll("#recordList .record-item")].map((row) =>
            Math.round(row.getBoundingClientRect().height),
          ),
        ),
      ],
      selected: document.querySelectorAll("#recordList .record-item.is-selected").length,
      paneWidth: paneBox ? Math.round(paneBox.width) : 0,
      paneAtEdge: Boolean(sheet && paneBox && Math.abs(sheet.right - paneBox.right) <= 1),
      paneModal: pane?.closest("dialog:modal") !== null && pane !== null,
      paneScrolls: body ? body.scrollHeight > body.clientHeight : false,
      clipped: [
        ...document.querySelectorAll(".list-head > *, .group-heading h3, #vendorTerritoryPicker, #filterButton"),
      ]
        .filter((node) => node.checkVisibility() && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim()),
    };
  });
}

function territoryPicker(browser: Browser) {
  return browser.evaluate(() => {
    const list = document.getElementById("vendorTerritoryList")?.getBoundingClientRect();
    const button = document.getElementById("vendorTerritoryPicker")?.getBoundingClientRect();
    return {
      inside: Boolean(
        list && list.left >= 0 && list.top >= 0 && list.right <= innerWidth && list.bottom <= innerHeight,
      ),
      below: Boolean(list && button && list.top >= button.bottom - 1),
      clipped: [...document.querySelectorAll("#vendorTerritoryList > button")]
        .filter((node) => node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim()),
    };
  });
}

for (const state of ["heavy", "populated", "sparse"] as const)
  test(
    `#2161 a Vendors category fills a computer screen without scrolling when ${state}`,
    tags,
    async ({ app, browser }) => {
      if (await isPhone(browser)) return;
      await stubVendors(app, browser);
      const row = state === "heavy" ? `#row-${richVendorId}` : "#recordList .record-row";
      for (const viewport of computerSizes) {
        await browser.setViewport(viewport);
        await openCategory(app, browser, vendorCategoryPath(state));
        const fits: Record<string, CategoryFit> = { list: await categoryFit(browser) };
        const at = `${state} ${viewport.width}x${viewport.height}`;
        // A vendor docks in the 400px pane beside the table; its body scrolls under the pane's band.
        await openRecord(browser, row);
        const pane = await categoryFit(browser);
        const paneReport = `${at} pane: ${JSON.stringify(pane)}`;
        expect([pane.paneWidth, pane.paneAtEdge, pane.paneModal, pane.selected], paneReport).toEqual([
          400,
          true,
          false,
          1,
        ]);
        expect(pane.page, paneReport).toBeLessThanOrEqual(0);
        expect(pane.sideways, paneReport).toBeLessThanOrEqual(0);
        if (state === "heavy") expect(pane.paneScrolls, paneReport).toBe(true);
        await browser.keyboard.press("Escape");
        await expect(browser.locator("#recordPanel")).toBeHidden();
        // Quiet lives in Filter; choosing it adds a chip and keeps the band on its one row.
        await browser.locator("#filterButton").click();
        await browser.locator("#filterMenu [data-quiet-filter]").click();
        await expect(browser.locator('#chipBar [data-chip="quiet"]')).toBeVisible();
        await browser.keyboard.press("Escape");
        await settled(browser);
        fits.quiet = await categoryFit(browser);
        // Territories opens its choices in a popover under the button, inside the screen.
        await browser.locator("#vendorTerritoryPicker").click();
        await expect(browser.locator("#vendorTerritoryList")).toBeVisible();
        await settled(browser);
        expect(await territoryPicker(browser), at).toEqual({ inside: true, below: true, clipped: [] });
        await browser.locator("#vendorTerritoryList [data-market-filter]").nth(1).click();
        await expect(browser.locator("#vendorTerritoryList")).toBeHidden();
        await expect(browser.locator("#vendorTerritoryPicker .territory-picker-pill")).toBeVisible();
        await settled(browser);
        fits.territory = await categoryFit(browser);
        await browser.locator("#searchInput").fill("Partner 0");
        await settled(browser);
        fits.search = await categoryFit(browser);
        for (const [name, fit] of Object.entries(fits)) {
          const report = `${at} ${name}: ${JSON.stringify(fit)}`;
          expect(fit.page, report).toBeLessThanOrEqual(0);
          expect(fit.region, report).toBeLessThanOrEqual(0);
          expect(fit.sideways, report).toBeLessThanOrEqual(0);
          expect(fit.listSideways, report).toBeLessThanOrEqual(0);
          expect(fit.listHeight, report).toBeGreaterThanOrEqual(200);
          expect(fit.bandRows, report).toBe(1);
          expect(fit.clipped, report).toEqual([]);
          if (fit.rowHeights.length) expect(fit.rowHeights, report).toEqual([36]);
        }
      }
    },
  );

/** Text against what is behind it, at 4.5:1, in the band, the table, an open popover, the pane and the Park form. */
function textContrast(browser: Browser) {
  return browser.evaluate(() => {
    const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    if (!probe) throw Error("No 2D canvas");
    const rgba = (value: string) => {
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = "#000";
      probe.fillStyle = value;
      probe.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = probe.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const over = (top: number[], under: number[]) => {
      const alpha = top[3] ?? 1;
      return under.map((value, index) => (index === 3 ? 1 : (top[index] ?? 0) * alpha + value * (1 - alpha)));
    };
    const luminance = (c: number[]) =>
      [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
        const s = (c[index] ?? 0) / 255;
        return sum + weight * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
      }, 0);
    const ratio = (a: number[], b: number[]) => {
      const [hi = 0, lo = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
    };
    const ground = (node: Element | null) => {
      const chain: Element[] = [];
      for (let parent = node; parent; parent = parent.parentElement) chain.unshift(parent);
      return chain.reduce(
        (under, parent) => over(rgba(getComputedStyle(parent).backgroundColor), under),
        [255, 255, 255, 1],
      );
    };
    const failures: string[] = [];
    let texts = 0;
    const roots = "#appActionsSlot *, #appToolsSlot *, #listRegion *, #recordPanel *, #relationshipMenu *";
    for (const node of document.querySelectorAll(roots)) {
      const own = [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim());
      if (!own || !node.checkVisibility({ visibilityProperty: true }) || node.closest(":disabled, .fact-label"))
        continue;
      texts++;
      const value = ratio(over(rgba(getComputedStyle(node).color), ground(node)), ground(node));
      if (value < 4.5) failures.push(`${node.tagName} "${node.textContent?.trim().slice(0, 24)}" ${value}`);
    }
    return { failures, texts };
  });
}

for (const [theme, assist] of [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const)
  test(
    `#2161 a Vendors category holds WCAG AA contrast in ${theme} with Color Assist ${assist}`,
    tags,
    async ({ app, browser }) => {
      const phone = await isPhone(browser);
      await stubVendors(app, browser);
      if (!phone) await browser.setViewport({ width: 1280, height: 720 });
      await openCategory(app, browser, `${vendorCategoryPath("heavy")}&mode=live`);
      await browser.evaluate(
        ([theme, assist]) => {
          document.documentElement.dataset.theme = theme;
          document.documentElement.dataset.colorAssist = assist;
          return null;
        },
        [theme, assist] as const,
      );
      await settled(browser);
      await browser.locator("#vendorTerritoryPicker").focus();
      await browser.keyboard.press("Tab");
      await browser.keyboard.press("Shift+Tab");
      const ring = await browser.evaluate(() => {
        const target = document.activeElement;
        if (!(target instanceof HTMLElement)) return null;
        const style = getComputedStyle(target);
        return {
          visible: target.matches("#vendorTerritoryPicker:focus-visible"),
          style: style.outlineStyle,
          width: style.outlineWidth,
        };
      });
      expect(ring).toEqual({ visible: true, style: "solid", width: "2px" });
      const list = await textContrast(browser);
      await browser.keyboard.press("Enter");
      await expect(browser.locator("#vendorTerritoryList")).toBeVisible();
      await settled(browser);
      const picker = await textContrast(browser);
      await browser.keyboard.press("Escape");
      await expect(browser.locator("#vendorTerritoryList")).toBeHidden();
      await openRecord(browser, `#row-${richVendorId}`);
      const record = await textContrast(browser);
      // The open Park question with its reason field focused.
      await browser.locator("#recordPanel .rel-button").click();
      await browser.locator('#relationshipMenu [data-rel-ruling="parked"]').click();
      await expect(browser.locator("#relationshipMenu .rel-reason-form textarea")).toBeFocused();
      const park = await textContrast(browser);
      await browser.keyboard.press("Escape");
      for (const [state, found] of Object.entries({ list, picker, record, park })) {
        expect(found.failures, `text under 4.5:1 in the ${state}: ${JSON.stringify(found)}`).toEqual([]);
        expect(found.texts, state).toBeGreaterThan(10);
      }
    },
  );

function relationshipMenu(browser: Browser) {
  return browser.evaluate(() => {
    const menu = document.getElementById("relationshipMenu");
    const box = menu?.getBoundingClientRect();
    const unreachable = [...(menu?.querySelectorAll<HTMLElement>(".rel-choice") ?? [])]
      .filter((choice) => {
        choice.scrollIntoView({ block: "nearest", behavior: "instant" });
        const spot = choice.getBoundingClientRect();
        const hit = document.elementFromPoint(spot.x + spot.width / 2, spot.y + spot.height / 2);
        return !hit || !choice.contains(hit);
      })
      .map((choice) => choice.textContent?.trim());
    menu?.scrollTo({ top: 0 });
    return {
      insideScreen: Boolean(
        box && box.top >= 0 && box.bottom <= innerHeight + 1 && box.left >= 0 && box.right <= innerWidth + 1,
      ),
      unreachable,
    };
  });
}

/** Overflow, row lines and whether each row can be scrolled to and tapped, on a narrow screen. */
function categoryPhone(browser: Browser) {
  return browser.evaluate(() => {
    const items = [...document.querySelectorAll<HTMLElement>("#recordList .record-item")];
    const lines = (item: HTMLElement) => {
      const tops = [...item.querySelectorAll(".row-name, [data-fact='Type']")]
        .filter((node) => node.checkVisibility())
        .map((node) => Math.round(node.getBoundingClientRect().top / 8));
      return new Set(tops).size;
    };
    const covered = items.slice(0, 12).filter((item) => {
      item.scrollIntoView({ block: "center", behavior: "instant" });
      const box = item.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return !hit || !item.contains(hit);
    });
    (document.scrollingElement ?? document.documentElement).scrollTop = 0;
    document.getElementById("listRegion")?.scrollTo({ top: 0, behavior: "instant" });
    return {
      sideways: document.documentElement.scrollWidth - innerWidth,
      rowLines: [...new Set(items.map(lines))],
      covered: covered.map((item) => item.textContent?.trim().slice(0, 24)),
    };
  });
}

for (const viewport of [
  { width: 390, height: 844 },
  { width: 320, height: 568 },
  { width: 700, height: 900 },
  { width: 740, height: 390 },
  { width: 844, height: 390 },
])
  test(
    `#2161 a Vendors category reads cleanly on a ${viewport.width}x${viewport.height} phone or small screen`,
    tags,
    async ({ app, browser }) => {
      if (!(await isPhone(browser))) return;
      await stubVendors(app, browser);
      await browser.setViewport(viewport);
      await openCategory(app, browser, `${vendorCategoryPath("heavy")}&mode=live`);
      const report = (fit: unknown) => `${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
      // Two lines on a phone (the name, then category, owner and last contact); one table line wider.
      const narrow = viewport.width <= 760;
      const phone = await categoryPhone(browser);
      expect(phone.sideways, report(phone)).toBeLessThanOrEqual(0);
      expect(phone.rowLines, report(phone)).toEqual([narrow ? 2 : 1]);
      expect(phone.covered, report(phone)).toEqual([]);
      const row = browser.locator(`#row-${richVendorId}`);
      await row.click();
      await expect(browser.locator("#recordPanel .rel-button")).toBeVisible();
      await settled(browser);
      const opened = await browser.evaluate(() => ({
        sheet: document.querySelector("#recordSheet:modal #recordPanel") !== null,
        sideways: document.documentElement.scrollWidth - innerWidth,
      }));
      // A phone opens the vendor as a bottom sheet; a wider window docks it beside the table.
      expect(opened, report(opened)).toEqual({ sheet: narrow, sideways: 0 });
      // Every relationship choice, Park and below included, scrolls into reach inside the menu and takes a tap.
      await browser.locator("#recordPanel .rel-button").click();
      await expect(browser.locator("#relationshipMenu")).toBeVisible();
      const menu = await relationshipMenu(browser);
      expect(menu, report(menu)).toMatchObject({ insideScreen: true, unreachable: [] });
      await browser.locator('#relationshipMenu [data-rel-ruling="parked"]').click();
      await expect(browser.locator("#relationshipMenu .rel-reason-form textarea")).toBeFocused();
      await browser.keyboard.press("Escape");
      await expect(browser.locator("#relationshipMenu")).toBeHidden();
      await browser.locator("#recordClose").click();
      await expect(browser.locator("#recordPanel")).toBeHidden();
      await expect(row).toBeVisible();
      expect((await categoryPhone(browser)).sideways).toBeLessThanOrEqual(0);
    },
  );

test("#2161 the large relationships view fits beside the pane at 1024x768", tags, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubVendors(app, browser);
  await browser.setViewport({ width: 1024, height: 768 });
  await openCategory(app, browser, vendorCategoryPath("heavy"));
  await openRecord(browser, `#row-${richVendorId}`);
  await browser.locator("#recordPanel .client-deal-open").click();
  await expect(browser.locator(".client-deal-opened .client-deal-control")).toBeFocused();
  await settled(browser);
  const fit = await browser.evaluate(() => {
    const view = document.querySelector<HTMLElement>(".client-deal-opened");
    const pane = document.getElementById("recordPanel")?.getBoundingClientRect();
    const box = view?.getBoundingClientRect();
    return {
      sideways: view ? view.scrollWidth - view.clientWidth : -1,
      beside: Boolean(box && pane && box.right <= pane.left + 1),
      page: document.documentElement.scrollWidth - innerWidth,
    };
  });
  expect(fit, JSON.stringify(fit)).toEqual({ sideways: 0, beside: true, page: 0 });
  await browser.locator(".client-deal-opened .client-deal-control").click();
  await expect(browser.locator("#recordPanel .client-deal-open")).toBeFocused();
});
