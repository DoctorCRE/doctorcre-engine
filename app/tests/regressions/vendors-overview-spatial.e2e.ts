import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import { chromium, type Page } from "playwright";
import { z } from "zod";
import { CHROMIUM_SAFETY_ARGS } from "../../scripts/chromium-safety-args.mjs";
import { FIXTURE_NOW, freezeClock } from "../../scripts/fixture-clock.ts";
import { overviewMeetings, overviewSummary } from "../fixtures/vendors-overview-spatial.ts";
import { isPhone, settled, spatialTest, stubJson } from "./spatial.ts";

const test = spatialTest();
type App = { open(path: string): Promise<void>; baseUrl?: string | undefined };
type View = "tiles" | "meetings";
const tags = { tags: ["regression", "spatial"], requires: ["browser"], retries: 0 } as const;

// Vendors opens on category tiles with People worth meeting as the second tab (#2603).
// On a computer neither the page nor the main region scrolls: the tiles or the overview scrolls itself.
async function openLanding(app: App, browser: Browser, view: View, summary = overviewSummary) {
  await stubJson(app, browser, /\/vendors\/summary(\?|$)/, JSON.parse(JSON.stringify(summary)));
  await browser.route(/\/mcp$/, async (route) => {
    const call = JSON.parse(route.request.postData ?? "{}");
    const result = call.params?.name === "read-vendor-meetings" ? overviewMeetings : {};
    await route.fulfill({
      json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } },
    });
  });
  await app.open("/vendors");
  await expect(browser.locator("#vendorTiles .vendor-tile").first()).toBeVisible();
  if (view === "meetings") {
    await browser.locator('[data-directory-view="meetings"]').click();
    await expect(browser.locator(".vendor-meetings-list > li").first()).toBeVisible();
  }
  await settled(browser);
}

const frameOf = { tiles: "#vendorTiles", meetings: ".vendor-meetings-host" } as const;

function landingFit(browser: Browser, view: View) {
  return browser.evaluate((frameSelector) => {
    const main = document.querySelector(".app-layout-main");
    const frame = document.querySelector(frameSelector);
    const box = frame?.getBoundingClientRect();
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      main: main ? main.scrollHeight - main.clientHeight : -1,
      sideways: document.documentElement.scrollWidth - innerWidth,
      frameSideways: frame ? frame.scrollWidth - frame.clientWidth : -1,
      inside: Boolean(box && box.bottom <= innerHeight && box.right <= innerWidth && box.top >= 0 && box.height > 200),
      tabs: [...document.querySelectorAll("#directoryTabs .v2-tab")].map((node) => node.textContent?.trim()),
      tabRows: new Set(
        [...document.querySelectorAll("#directoryTabs .v2-tab")].map((node) =>
          Math.round(node.getBoundingClientRect().top),
        ),
      ).size,
      people: document.querySelectorAll(".vendor-meetings-list > li").length,
      // Each person's name and what is still needed start on the same two edges, whatever else the row holds.
      edges: [
        ...new Set(
          [...document.querySelectorAll(".vendor-meetings-list > li")].map((row) =>
            [row.querySelector(":scope > a"), row.querySelector(':scope > ul[aria-label="Research needed"]')]
              .map((node) => Math.round(node?.getBoundingClientRect().left ?? -1))
              .join(" "),
          ),
        ),
      ],
      clipped: [...(frame?.querySelectorAll("a, button, p, h3") ?? [])]
        .filter((node) => node.checkVisibility() && getComputedStyle(node).textOverflow !== "ellipsis")
        .filter((node) => node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim().slice(0, 40)),
    };
  }, frameOf[view]);
}

const computerSizes = [
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];
for (const view of ["tiles", "meetings"] as const)
  test(`Vendors ${view} fills a computer screen without scrolling`, tags, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    for (const viewport of computerSizes) {
      await browser.setViewport(viewport);
      await openLanding(app, browser, view);
      const measured = await landingFit(browser, view);
      const report = `${view} ${viewport.width}x${viewport.height}: ${JSON.stringify(measured)}`;
      expect(measured.page, report).toBeLessThanOrEqual(0);
      expect(measured.main, report).toBeLessThanOrEqual(0);
      expect(measured.sideways, report).toBeLessThanOrEqual(0);
      expect(measured.frameSideways, report).toBeLessThanOrEqual(0);
      expect(measured.inside, report).toBe(true);
      expect(measured.tabs.at(0), report).toBe("Categories");
      expect(measured.tabs.at(-1), report).toBe("People worth meeting");
      expect(measured.clipped, report).toEqual([]);
      if (view === "meetings") {
        expect(measured.people, report).toBe(overviewMeetings.items.length);
        expect(measured.edges, report).toHaveLength(1);
      }
    }
  });

test("Vendors tiles keep each relationship in the same place", tags, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  const expected = new Map(overviewSummary.categories.map((category) => [category.slug, category.relationship]));
  expected.set("all", overviewSummary.all.relationship);
  for (const viewport of [
    { width: 1024, height: 768 },
    { width: 1440, height: 900 },
  ]) {
    await browser.setViewport(viewport);
    await openLanding(app, browser, "tiles");
    expect((await landingFit(browser, "tiles")).clipped).toEqual([]);
    const tiles = await browser.evaluate(() => {
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      return [...document.querySelectorAll("#vendorTiles [data-tile]")].map((tile) => {
        const entries = (selector: string) =>
          [...tile.querySelectorAll(selector)].map((item) => {
            const { top, bottom, left } = item.getBoundingClientRect();
            return {
              key: item.getAttribute("data-relationship"),
              n: Number(item.querySelector(".vendor-tile-n")?.textContent),
              empty: item.hasAttribute("data-empty"),
              top,
              bottom,
              left,
            };
          });
        return {
          key: tile.getAttribute("data-tile") ?? "",
          wide: tile.getBoundingClientRect().width >= 14 * rem,
          stages: entries(".vendor-tile-mix > li"),
          held: entries(".vendor-tile-held > li"),
        };
      });
    });
    expect(tiles).toHaveLength(expected.size);
    for (const { key, wide, stages, held } of tiles) {
      const counts = expected.get(key);
      if (!counts) throw Error(`Unexpected tile ${key}`);
      const pipeline = ["core", "established", "building", "prospective"] as const;
      const other = ["not_rated", "parked", "avoid"] as const;
      expect(
        stages.map(({ key, n, empty }) => ({ key, n, empty })),
        key,
      ).toEqual(pipeline.map((key) => ({ key, n: counts[key], empty: counts[key] === 0 })));
      expect(
        held.map((item) => item.key),
        key,
      ).toEqual(other.filter((key) => counts[key] > 0));
      const [core, established, building, prospective] = stages;
      if (!core || !established || !building || !prospective) throw Error(`Missing stage on ${key}`);
      expect(Math.abs(core.top - established.top), key).toBeLessThanOrEqual(1);
      expect(Math.abs(building.top - prospective.top), key).toBeLessThanOrEqual(1);
      expect(building.top, key).toBeGreaterThan(core.top);
      if (wide && held[0]) expect(held[0].top - building.top, key).toBe(building.top - core.top);
      if (wide) {
        expect(Math.abs(core.left - building.left), key).toBeLessThanOrEqual(1);
        expect(Math.abs(established.left - prospective.left), key).toBeLessThanOrEqual(1);
      }
      for (const item of held) expect(item.top, key).toBeGreaterThan(prospective.bottom);
    }
  }
});

test("Vendors strip segments read apart", tags, async ({ app, browser }) => {
  await openLanding(app, browser, "tiles");
  const segments = await browser.evaluate(() =>
    [...document.querySelectorAll(".vendor-tile-strip > span")].map((segment) => {
      const style = getComputedStyle(segment);
      return {
        key: segment.getAttribute("data-relationship"),
        width: segment.getBoundingClientRect().width,
        height: segment.parentElement?.getBoundingClientRect().height ?? 0,
        radius: style.borderRadius,
        borders: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
        shadow: style.boxShadow,
      };
    }),
  );
  expect(segments.length).toBeGreaterThan(0);
  for (const segment of segments) {
    const report = JSON.stringify(segment);
    expect(segment.width, report).toBeGreaterThanOrEqual(7.5);
    expect(segment.height, report).toBe(8);
    expect(segment.radius, report).toBe("0px");
    expect(new Set(segment.borders).size, report).toBe(1);
    if (segment.key === "established") expect(/inset/.test(segment.shadow), report).toBe(true);
  }
  expect((await textContrast(browser, "tiles")).stripContrast).toBeGreaterThanOrEqual(3);
});

test("Vendors explain category counts only when memberships overlap", tags, async ({ app, browser }) => {
  const summary = structuredClone(overviewSummary);
  summary.all.count = summary.categories.reduce((total, category) => total + category.count, summary.no_category.count);
  await openLanding(app, browser, "tiles", summary);
  await expect(browser.locator(".vendor-tiles-note")).toHaveCount(0);
  const [category] = summary.categories;
  if (!category) throw Error("Expected a vendor category");
  category.count = summary.all.count + 1;
  await openLanding(app, browser, "tiles", summary);
  const note = browser.locator(".vendor-tile-grid + .vendor-tiles-note");
  await expect(note).toBeVisible();
  await expect(note).toHaveText("Some vendors are in more than one category.");
});

test("Vendors reserve a secondary Add vendor action", tags, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await browser.setViewport({ width: 1440, height: 900 });
  await openLanding(app, browser, "tiles");
  const add = browser.locator("#appActionsSlot #addRecord.v2-btn--secondary");
  await expect(add).toBeVisible();
  await expect(add).toHaveText("Add vendor");
  await expect(add).toHaveAttribute("title", "Vendor saves are unavailable on this page.");
  expect(
    await browser.evaluate(() => {
      const button = document.querySelector<HTMLButtonElement>("#addRecord");
      return button && getComputedStyle(button).opacity === "1" && (!button.disabled || Boolean(button.title));
    }),
  ).toBe(true);
  await expect(browser.locator("#appActionsSlot .v2-btn--primary")).toHaveCount(0);
});

/** Overflow and control sizes on a narrow screen. On touch every control and link is at least 44px each way. */
function phoneFit(frameSelector: string) {
  const frame = document.querySelector(frameSelector);
  const coarse = matchMedia("(pointer: coarse)").matches;
  // With a mouse a control is as tall as --touch; the width is the text's own.
  const floor = coarse ? 44 : Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--touch"));
  // A phone row's link lays out as its row, so the row is the box a finger meets.
  const boxOf = (node: Element) => (node.matches(".record-row") ? (node.closest(".record-item") ?? node) : node);
  const controls = [
    ...document.querySelectorAll("#directoryTabs button, #scopeSwitch button, #searchInput, #filterButton"),
    ...(frame?.querySelectorAll("a, button, input") ?? []),
  ].filter((node) => node.checkVisibility());
  return {
    coarse,
    sideways: document.documentElement.scrollWidth - innerWidth,
    small: controls
      .filter((node) => {
        const box = boxOf(node).getBoundingClientRect();
        return box.height < floor - 0.5 || (coarse && box.width < floor - 0.5);
      })
      .map((node) => {
        const box = boxOf(node).getBoundingClientRect();
        const name = node.textContent?.trim() || node.getAttribute("aria-label") || node.tagName;
        return `${name} ${Math.round(box.width)}x${Math.round(box.height)}`;
      }),
    measured: controls.length,
  };
}

const phoneSizes = [
  { width: 390, height: 844 },
  { width: 320, height: 568 },
  { width: 700, height: 900 },
  { width: 740, height: 390 },
  { width: 844, height: 390 },
];
for (const view of ["tiles", "meetings"] as const)
  test(`Vendors ${view} reads on a phone and a small touch screen`, tags, async ({ app, browser }) => {
    if (!(await isPhone(browser))) return;
    const touch = await touchScreen(app);
    try {
      for (const viewport of phoneSizes) {
        await touch.open(view, viewport);
        const measured = await touch.page.evaluate(phoneFit, frameOf[view]);
        const report = `${view} ${viewport.width}x${viewport.height}: ${JSON.stringify(measured)}`;
        expect(measured.coarse, report).toBe(true);
        expect(measured.sideways, report).toBeLessThanOrEqual(0);
        expect(measured.small, report).toEqual([]);
        expect(measured.measured, report).toBeGreaterThan(5);
      }
    } finally {
      await touch.close();
    }
  });

const seededSession = z.object({ cookie: z.object({ name: z.string(), value: z.string(), url: z.string() }) });

/**
 * The suite's engine has no touch emulation, so a touch screen is its own Chromium context with the same session,
 * fixture clock, landing stubs and blocked outside requests.
 */
async function touchScreen(app: App) {
  if (!app.baseUrl) throw Error("The touch screen needs the fixture app's address");
  const origin = new URL(app.baseUrl).origin;
  const response = await fetch(new URL("/api/test/seed", origin), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ namespace: `spatial-touch-${crypto.randomUUID()}`, viewer: "joe", variant: "realistic" }),
  });
  if (!response.ok) throw Error(`Fixture seed failed: ${response.status}`);
  const { cookie } = seededSession.parse(await response.json());
  const engine = await chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS] });
  const context = await engine.newContext({ hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  await context.addCookies([cookie]);
  await context.addInitScript(`(${freezeClock})(${JSON.stringify(FIXTURE_NOW)})`);
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (/\/vendors\/summary$/.test(url.pathname)) return route.fulfill({ json: overviewSummary });
    if (url.pathname === "/mcp") {
      const call = JSON.parse(route.request().postData() ?? "{}");
      const result = call.params?.name === "read-vendor-meetings" ? overviewMeetings : {};
      return route.fulfill({
        json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } },
      });
    }
    return route.continue();
  });
  const page: Page = await context.newPage();
  return {
    page,
    async open(view: View, viewport: { width: number; height: number }) {
      await page.setViewportSize(viewport);
      await page.goto(new URL("/vendors", origin).href);
      await page.locator("#vendorTiles .vendor-tile").first().waitFor();
      if (view === "meetings") {
        await page.locator('[data-directory-view="meetings"]').click();
        await page.locator(".vendor-meetings-list > li").first().waitFor();
      }
    },
    close: () => engine.close(),
  };
}

/** Text against what is behind it, at 4.5:1, in the table or the overview and the header above them. */
function textContrast(browser: Browser, view: View) {
  return browser.evaluate((frameSelector) => {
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
    for (const node of document.querySelectorAll(`#appActionsSlot *, ${frameSelector} *`)) {
      const own = [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim());
      if (!own || !node.checkVisibility({ visibilityProperty: true }) || node.closest(":disabled, .fact-label"))
        continue;
      texts++;
      const value = ratio(over(rgba(getComputedStyle(node).color), ground(node)), ground(node));
      if (value < 4.5) failures.push(`${node.tagName} "${node.textContent?.trim().slice(0, 24)}" ${value}`);
    }
    const strip = document.querySelector('[data-tile="all"] .vendor-tile-strip');
    const core = strip?.querySelector('[data-relationship="core"]');
    const established = strip?.querySelector('[data-relationship="established"]');
    const stripContrast = core && established ? ratio(ground(core), ground(established)) : 0;
    return { failures, texts, stripContrast };
  }, frameOf[view]);
}

for (const [theme, assist] of [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const)
  test(
    `Vendors landing views hold WCAG AA contrast in ${theme} with Color Assist ${assist}`,
    tags,
    async ({ app, browser }) => {
      if (!(await isPhone(browser))) await browser.setViewport({ width: 1280, height: 800 });
      for (const view of ["tiles", "meetings"] as const) {
        await openLanding(app, browser, view);
        await browser.evaluate(
          ([theme, assist]) => {
            document.documentElement.dataset.theme = theme;
            document.documentElement.dataset.colorAssist = assist;
            return null;
          },
          [theme, assist] as const,
        );
        await settled(browser);
        const found = await textContrast(browser, view);
        expect(found.failures, `${view}: ${JSON.stringify(found)}`).toEqual([]);
        expect(found.texts, view).toBeGreaterThan(10);
      }
    },
  );
