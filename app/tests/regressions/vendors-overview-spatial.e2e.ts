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
type View = "categories" | "meetings";

// The owner's rule for Vendors' landing views (#2160): on a computer neither the page nor the main region scrolls.
// The Categories tiles and People worth meeting each sit in one flush frame that scrolls itself under a fold line.
async function openLanding(app: App, browser: Browser, view: View, { failed = false, saves = false } = {}) {
  await stubJson(app, browser, /\/vendors\/summary(\?|$)/, JSON.parse(JSON.stringify(overviewSummary)));
  if (failed) await browser.route(/\/vendors\/summary(\?|$)/, (route) => route.fulfill({ status: 503, json: {} }));
  await browser.route(/\/mcp$/, async (route) => {
    const call = JSON.parse(route.request.postData ?? "{}");
    const result = call.params?.name === "read-vendor-meetings" ? overviewMeetings : {};
    await route.fulfill({
      json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } },
    });
  });
  // Production puts the search in the top bar beside the view switch.
  await browser.addInitScript(flags, saves ? [...landingFlags, "data-clients-vendors-from-engine"] : landingFlags);
  // New vendor saves to the new database, so it shows only on a live boot with Clients and Vendors from the engine.
  await app.open(saves ? "/vendors?mode=live" : "/vendors");
  if (failed) {
    await expect(browser.locator('#directoryTiles [data-retry="tiles"]')).toBeVisible();
    return settled(browser);
  }
  await expect(browser.locator("#directoryTiles a.directory-tile").first()).toBeVisible();
  if (view === "meetings") {
    await browser.locator('[data-directory-view="meetings"]').click();
    await expect(browser.locator(".vendor-meetings-list > li").first()).toBeVisible();
  }
  await settled(browser);
}

const landingFlags = ["data-vendor-territory-tiles"];

// The worker sets switches on the served <html>; an init script runs before that element exists.
function flags(names: string[]) {
  const observer = new MutationObserver(() => {
    if (!document.documentElement) return;
    for (const name of names) document.documentElement.setAttribute(name, "");
    observer.disconnect();
  });
  observer.observe(document, { childList: true });
}

const frameOf = { categories: "#directoryTiles", meetings: ".vendor-meetings" } as const;
const scrollerOf = { categories: "#directoryTiles", meetings: "#vendor-meetings-results" } as const;

function landingFit(browser: Browser, view: View) {
  return browser.evaluate(
    ([frameSelector, scrollerSelector]) => {
      const main = document.querySelector(".app-layout-main");
      const frame = document.querySelector(frameSelector);
      const scroller = document.querySelector(scrollerSelector);
      const box = frame?.getBoundingClientRect();
      const tabs = [...document.querySelectorAll(".app-layout-tabs :is(a, button, input)")].filter((node) =>
        node.checkVisibility(),
      );
      const scrolls = Boolean(scroller && scroller.scrollHeight > scroller.clientHeight + 1);
      const radius = getComputedStyle(document.documentElement).getPropertyValue("--radius-3").trim();
      return {
        page: document.documentElement.scrollHeight - innerHeight,
        main: main ? main.scrollHeight - main.clientHeight : -1,
        sideways: document.documentElement.scrollWidth - innerWidth,
        frame: box ? [Math.round(box.left), Math.round(box.top), Math.round(box.right), Math.round(box.bottom)] : [],
        inside: Boolean(box && box.bottom <= innerHeight && box.right <= innerWidth && box.top >= 0),
        rounded: Boolean(frame && getComputedStyle(frame).borderTopLeftRadius === radius),
        surface: frame ? getComputedStyle(frame).backgroundColor : "",
        scrolls,
        fold: scroller ? getComputedStyle(scroller, "::after").display !== "none" : false,
        barRows: new Set(tabs.map((node) => Math.round(node.getBoundingClientRect().top))).size,
        // The view switch, owner switch and search sit in the top bar's one row, none left in the search dock.
        inBar: ["#directoryViews", "#scopeSwitch", "#searchInput"].filter((selector) => {
          const node = document.querySelector(selector);
          return node?.closest(".app-layout-tabs") && !node.closest(".search-dock");
        }),
        shown: ["#directoryViews", "#scopeSwitch", "#searchInput"].filter((selector) =>
          document.querySelector(selector)?.checkVisibility(),
        ),
        barSpread: (() => {
          const middles = ["#directoryViews", "#scopeSwitch", "#searchInput"]
            .map((selector) => document.querySelector(selector))
            .filter((node) => node?.checkVisibility())
            .map((node) => {
              const box = node?.getBoundingClientRect();
              return box ? box.top + box.height / 2 : Number.NaN;
            });
          return Math.max(...middles) - Math.min(...middles);
        })(),
        tiles: document.querySelectorAll("#directoryTiles a.directory-tile").length,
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
        clipped: [...(frame?.querySelectorAll(".tile-name, .tile-mix li, .tile-foot, a, button, p, li") ?? [])]
          .filter((node) => node.checkVisibility() && node.scrollWidth > node.clientWidth + 1)
          .map((node) => node.textContent?.trim().slice(0, 40)),
      };
    },
    [frameOf[view], scrollerOf[view]] as const,
  );
}

const computerSizes = [
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];
for (const view of ["categories", "meetings"] as const)
  test(`Vendors ${view} fills a computer screen without scrolling`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    for (const viewport of computerSizes) {
      await browser.setViewport(viewport);
      await openLanding(app, browser, view);
      const measured = await landingFit(browser, view);
      const report = `${view} ${viewport.width}x${viewport.height}: ${JSON.stringify(measured)}`;
      expect(measured.page, report).toBeLessThanOrEqual(0);
      expect(measured.main, report).toBeLessThanOrEqual(0);
      expect(measured.sideways, report).toBeLessThanOrEqual(0);
      expect(measured.inside, report).toBe(true);
      expect(measured.rounded, report).toBe(true);
      expect(measured.barRows, report).toBe(1);
      expect(measured.inBar, report).toEqual(["#directoryViews", "#scopeSwitch", "#searchInput"]);
      // People worth meeting searches inside its own frame, so the top bar's search steps aside there.
      expect(measured.shown, report).toEqual(
        view === "categories"
          ? ["#directoryViews", "#scopeSwitch", "#searchInput"]
          : ["#directoryViews", "#scopeSwitch"],
      );
      expect(measured.barSpread, report).toBeLessThanOrEqual(2);
      expect(measured.clipped, report).toEqual([]);
      // A frame that holds more than it shows marks the fold; one that holds it all draws no fold line.
      expect(measured.fold, report).toBe(measured.scrolls);
      if (view === "categories") expect(measured.tiles, report).toBe(overviewSummary.categories.length + 1);
      else {
        expect(measured.people, report).toBe(overviewMeetings.items.length);
        expect(measured.edges, report).toHaveLength(1);
      }
    }
  });

test("Vendors tiles scroll inside their frame on a short computer screen", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await browser.setViewport({ width: 1024, height: 768 });
  await openLanding(app, browser, "categories");
  const before = await landingFit(browser, "categories");
  expect(before.scrolls, JSON.stringify(before)).toBe(true);
  expect(before.fold).toBe(true);
  await browser.evaluate(async () => {
    const tiles = document.querySelector("#directoryTiles");
    tiles?.scrollTo({ top: tiles.scrollHeight, behavior: "instant" });
    // Scroll-state queries apply on the next frames.
    for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
    return null;
  });
  await settled(browser);
  const after = await landingFit(browser, "categories");
  expect(after.frame, "the frame stays put while its tiles scroll").toEqual(before.frame);
  expect(after.fold, "no fold line once the last tile shows").toBe(false);
  expect(after.page).toBeLessThanOrEqual(0);
  expect(after.main).toBeLessThanOrEqual(0);
});

/** Overflow and control sizes on a narrow screen. On touch every control and link is at least 44px each way. */
function phoneFit(frameSelector: string) {
  const frame = document.querySelector(frameSelector);
  const coarse = matchMedia("(pointer: coarse)").matches;
  // With a mouse a control is as tall as --touch (32px); the width is the text's own.
  const floor = coarse ? 44 : Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--touch"));
  const controls = [
    ...document.querySelectorAll("#directoryViews button, #scopeSwitch button, .field-search input"),
    ...(frame?.querySelectorAll("a, button, input") ?? []),
  ].filter((node) => node.checkVisibility());
  return {
    coarse,
    sideways: document.documentElement.scrollWidth - innerWidth,
    clipped: [...(frame?.querySelectorAll(".tile-name, .tile-mix li, .tile-foot, a, button, p, li") ?? [])]
      .filter((node) => node.checkVisibility() && node.scrollWidth > node.clientWidth + 1)
      .map((node) => node.textContent?.trim().slice(0, 40) ?? ""),
    small: controls
      .filter((node) => {
        const box = node.getBoundingClientRect();
        return box.height < floor - 0.5 || (coarse && box.width < floor - 0.5);
      })
      .map((node) => {
        const box = node.getBoundingClientRect();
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
for (const view of ["categories", "meetings"] as const)
  test(`Vendors ${view} reads on a phone and a small touch screen`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    if (!(await isPhone(browser))) return;
    const touch = await touchScreen(app);
    try {
      for (const viewport of phoneSizes) {
        await browser.setViewport(viewport);
        await openLanding(app, browser, view);
        await touch.open(view, viewport);
        for (const [pointer, measured] of [
          ["fine", await browser.evaluate(phoneFit, frameOf[view])],
          ["coarse", await touch.page.evaluate(phoneFit, frameOf[view])],
        ] as const) {
          const report = `${view} ${pointer} ${viewport.width}x${viewport.height}: ${JSON.stringify(measured)}`;
          expect(measured.coarse, report).toBe(pointer === "coarse");
          expect(measured.sideways, report).toBeLessThanOrEqual(0);
          expect(measured.clipped, report).toEqual([]);
          expect(measured.small, report).toEqual([]);
          expect(measured.measured, report).toBeGreaterThan(5);
        }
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
  const context = await engine.newContext({ hasTouch: true });
  await context.addCookies([cookie]);
  await context.addInitScript(`(${freezeClock})(${JSON.stringify(FIXTURE_NOW)})`);
  await context.addInitScript(flags, landingFlags);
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
      await page.locator("#directoryTiles a.directory-tile").first().waitFor();
      if (view === "meetings") {
        await page.locator('[data-directory-view="meetings"]').click();
        await page.locator(".vendor-meetings-list > li").first().waitFor();
      }
      await page.evaluate(() =>
        Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => null))),
      );
    },
    close: () => engine.close(),
  };
}

/**
 * Text against what is behind it; frame and tile edges, fields, chosen toggles, marks and fold cues against their
 * surface. Each control under `controls` (an open dialog, a failed load) must paint a border. Each chosen toggle
 * reports its outline, which is the focus ring only while it has keyboard focus.
 */
function contrast(browser: Browser, view: View, controls: readonly string[] = []) {
  return browser.evaluate(
    ([frameSelector, scrollerSelector, controlRoots]) => {
      const channels = (color: string) => {
        const probe = document.createElement("canvas").getContext("2d");
        if (!probe) return [0, 0, 0, 0];
        probe.fillStyle = "#000";
        probe.fillStyle = color;
        probe.clearRect(0, 0, 1, 1);
        probe.fillRect(0, 0, 1, 1);
        return [...probe.getImageData(0, 0, 1, 1).data].map((value, index) => (index === 3 ? value / 255 : value));
      };
      const over = ([r, g, b, a]: number[], [br, bg, bb]: number[]) => [
        (r ?? 0) * (a ?? 1) + (br ?? 0) * (1 - (a ?? 1)),
        (g ?? 0) * (a ?? 1) + (bg ?? 0) * (1 - (a ?? 1)),
        (b ?? 0) * (a ?? 1) + (bb ?? 0) * (1 - (a ?? 1)),
        1,
      ];
      const backdrop = (node: Element | null): number[] => {
        if (!node) return channels(getComputedStyle(document.body).backgroundColor);
        const own = channels(getComputedStyle(node).backgroundColor);
        return (own[3] ?? 0) >= 1 ? own : over(own, backdrop(node.parentElement));
      };
      const luminance = (rgb: number[]) => {
        const [r, g, b] = rgb.slice(0, 3).map((value) => {
          const c = value / 255;
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
      };
      const ratio = (front: number[], back: number[]) => {
        const [high, low] = [luminance(over(front, back)), luminance(back)].sort((a, b) => b - a);
        return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
      };
      const frame = document.querySelector(frameSelector);
      const scroller = document.querySelector(scrollerSelector);
      const visible = (root: Element | Document | null, selector: string) =>
        [...(root?.querySelectorAll(selector) ?? [])].filter((node) => node.checkVisibility());
      const roots = [frame, ...visible(document, "#directoryViews, #scopeSwitch, .field-search")];
      const text = roots
        .flatMap((root) => [...(root?.querySelectorAll("*") ?? [])])
        .filter(
          (node) =>
            node.checkVisibility() &&
            !node.closest(".visually-hidden, .sr-only, [aria-hidden='true'], :disabled") &&
            [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()),
        )
        .map((node) => ({ node, value: ratio(channels(getComputedStyle(node).color), backdrop(node)) }))
        .filter(({ value }) => value < 4.5)
        .map(({ node, value }) => `${node.textContent?.trim().slice(0, 40)} ${value.toFixed(2)}`);
      const edge = (node: Element, color: string) => ratio(channels(color), backdrop(node.parentElement));
      const firstColor = (shadow: string) => shadow.match(/(rgba?|oklab|color)\([^)]*\)/)?.[0] ?? "transparent";
      const chosen = '#directoryViews [aria-pressed="true"], #scopeSwitch [aria-pressed="true"]';
      const control = 'input:not([type="checkbox"], [type="radio"], [type="hidden"]), select, textarea, button';
      const marks: (readonly [string, number])[] = [
        ...(frame ? [["frame edge", edge(frame, getComputedStyle(frame).borderTopColor)] as const] : []),
        ...visible(frame, "a.directory-tile").map(
          (tile) =>
            ["tile seam", ratio(channels(firstColor(getComputedStyle(tile).boxShadow)), backdrop(tile))] as const,
        ),
        ...visible(document, chosen).map(
          (toggle) =>
            [
              `chosen ${toggle.textContent?.trim()}`,
              edge(toggle, firstColor(getComputedStyle(toggle).boxShadow)),
            ] as const,
        ),
        ...controlRoots
          .flatMap((selector) => visible(document, selector))
          .flatMap((root) => (root.matches(control) ? [root] : visible(root, control)))
          .map((node) => {
            const style = getComputedStyle(node);
            const painted = Number.parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle !== "none";
            const name = node.getAttribute("aria-label") || node.textContent?.trim() || node.getAttribute("name");
            return [`${name} control edge`, painted ? edge(node, style.borderTopColor) : 0] as const;
          }),
        ...[...visible(frame, "input"), ...visible(document, ".field-search input")].map(
          (field) => ["field edge", edge(field, getComputedStyle(field).borderTopColor)] as const,
        ),
        ...visible(frame, "button").map(
          (button) =>
            [`${button.textContent?.trim()} edge`, edge(button, getComputedStyle(button).borderTopColor)] as const,
        ),
        ...visible(frame, 'ul[aria-label="Research needed"] > li, #vendor-meetings-results > [role="status"]').map(
          (mark) => ["status mark edge", edge(mark, getComputedStyle(mark).borderTopColor)] as const,
        ),
        ...(scroller
          ? [
              [
                "fold cue",
                ratio(channels(getComputedStyle(scroller, "::after").borderTopColor), backdrop(scroller)),
              ] as const,
            ]
          : []),
        [
          "focus ring",
          ratio(channels(getComputedStyle(document.documentElement).getPropertyValue("--focus-ring")), backdrop(frame)),
        ] as const,
      ];
      return {
        text: [...new Set(text)],
        marks: [
          ...new Set(marks.filter(([, value]) => value < 3).map(([name, value]) => `${name} ${value.toFixed(2)}`)),
        ],
        measured: [...new Set(marks.map(([name]) => name))],
        toggles: visible(document, chosen).map((toggle) => {
          const style = getComputedStyle(toggle);
          return {
            name: toggle.textContent?.trim() ?? "",
            focused: toggle === document.activeElement && toggle.matches(":focus-visible"),
            outline: `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`,
            width: Number.parseFloat(style.outlineWidth),
            ring: style.outlineStyle === "none" ? 0 : edge(toggle, style.outlineColor),
          };
        }),
      };
    },
    [frameOf[view], scrollerOf[view], controls] as const,
  );
}

/** Moves keyboard focus onto the chosen toggle at `index`: Tab off it and back, as a keyboard user arrives. */
async function keyboardFocus(browser: Browser, index: number) {
  await browser.evaluate((at) => {
    const toggle = document.querySelectorAll<HTMLElement>(
      '#directoryViews [aria-pressed="true"], #scopeSwitch [aria-pressed="true"]',
    );
    [...toggle].filter((node) => node.checkVisibility())[at]?.focus();
    return null;
  }, index);
  await browser.keyboard.press("Tab");
  await browser.keyboard.press("Shift+Tab");
}

for (const [theme, assist] of [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const)
  test(`Vendors landing views hold WCAG AA contrast in ${theme} with Color Assist ${assist}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    const paint = async () => {
      await browser.evaluate(
        ([theme, assist]) => {
          document.documentElement.dataset.theme = theme;
          document.documentElement.dataset.colorAssist = assist;
          return null;
        },
        [theme, assist] as const,
      );
      await settled(browser);
    };
    for (const view of ["categories", "meetings"] as const) {
      await openLanding(app, browser, view);
      await paint();
      const measured = await contrast(browser, view);
      expect(measured.text, `${view} text under 4.5:1`).toEqual([]);
      expect(measured.marks, `${view} edges, fields, toggles, marks and fold cue under 3:1`).toEqual([]);
      expect(measured.measured, `${view} controls were measured`).toEqual(
        expect.arrayContaining([
          "frame edge",
          "field edge",
          "fold cue",
          "focus ring",
          ...(view === "categories" ? ["tile seam"] : ["status mark edge", "Next people edge"]),
        ]),
      );
      // A chosen toggle with keyboard focus draws the focus ring over its chosen edge, so focus is never invisible.
      expect(measured.toggles.length, `${view} chosen toggles`).toBeGreaterThanOrEqual(2);
      for (const [index, resting] of measured.toggles.entries()) {
        await keyboardFocus(browser, index);
        const focused = (await contrast(browser, view)).toggles[index];
        const report = `${view} ${resting.name}: ${JSON.stringify({ resting, focused })}`;
        expect(resting.focused, report).toBe(false);
        expect(focused?.focused, report).toBe(true);
        expect(focused?.outline, report).not.toBe(resting.outline);
        expect(focused?.width, report).toBeGreaterThanOrEqual(2);
        expect(
          await browser.evaluate(() =>
            document.activeElement ? getComputedStyle(document.activeElement).outlineOffset : null,
          ),
          report,
        ).toBe("-2px");
        expect(focused?.ring, report).toBeGreaterThanOrEqual(3);
      }
    }
    // The dialogs that open from the Categories landing and the tiles' Refresh after a failed load.
    for (const [name, trigger] of [
      ["Views", ".saved-list-views-trigger"],
      ["New vendor", ".party-new"],
    ] as const) {
      await openLanding(app, browser, "categories", { saves: name === "New vendor" });
      await paint();
      await browser.locator(trigger).click();
      await expect(browser.locator("dialog[open]")).toBeVisible();
      await settled(browser);
      const measured = await contrast(browser, "categories", ["dialog[open]"]);
      const edges = measured.measured.filter((mark) => mark.endsWith("control edge"));
      expect(edges.length, `${name} dialog controls were measured`).toBeGreaterThanOrEqual(2);
      expect(measured.marks, `${name} dialog controls under 3:1`).toEqual([]);
    }
    await openLanding(app, browser, "categories", { failed: true });
    await paint();
    const failed = await contrast(browser, "categories", ['#directoryTiles [data-retry="tiles"]']);
    expect(failed.measured, "the failed load's Refresh was measured").toContain("Refresh control edge");
    expect(failed.marks, "the failed load's Refresh under 3:1").toEqual([]);
  });
