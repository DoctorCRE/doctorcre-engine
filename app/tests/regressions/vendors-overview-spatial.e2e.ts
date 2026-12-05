import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import { overviewMeetings, overviewSummary } from "../fixtures/vendors-overview-spatial.ts";
import { isPhone, settled, spatialTest, stubJson } from "./spatial.ts";

const test = spatialTest();
type App = { open(path: string): Promise<void>; baseUrl?: string | undefined };
type View = "categories" | "meetings";

// The owner's rule for Vendors' landing views (#2160): on a computer neither the page nor the main region scrolls.
// The Categories tiles and People worth meeting each sit in one flush frame that scrolls itself under a fold line.
async function openLanding(app: App, browser: Browser, view: View) {
  await stubJson(app, browser, /\/vendors\/summary(\?|$)/, JSON.parse(JSON.stringify(overviewSummary)));
  await browser.route(/\/mcp$/, async (route) => {
    const call = JSON.parse(route.request.postData ?? "{}");
    const result = call.params?.name === "read-vendor-meetings" ? overviewMeetings : {};
    await route.fulfill({
      json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } },
    });
  });
  // Production puts the search in the top bar beside the view switch.
  await browser.addInitScript(() => document.documentElement.setAttribute("data-vendor-territory-tiles", ""));
  await app.open("/vendors");
  await expect(browser.locator("#directoryTiles a.directory-tile").first()).toBeVisible();
  if (view === "meetings") {
    await browser.locator('[data-directory-view="meetings"]').click();
    await expect(browser.locator(".vendor-meetings-list > li").first()).toBeVisible();
  }
  await settled(browser);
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
    for (const viewport of phoneSizes) {
      await browser.setViewport(viewport);
      await openLanding(app, browser, view);
      const measured = await browser.evaluate(
        ([frameSelector]) => {
          const frame = document.querySelector(frameSelector);
          // The control size follows the pointer: 44px on touch, 32px with a mouse.
          const floor = matchMedia("(pointer: coarse)").matches
            ? 44
            : Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--touch"));
          const controls = [
            ...document.querySelectorAll("#directoryViews button, #scopeSwitch button, .field-search input"),
            ...(frame?.querySelectorAll("a, button, input") ?? []),
          ].filter((node) => node.checkVisibility());
          return {
            sideways: document.documentElement.scrollWidth - innerWidth,
            clipped: [...(frame?.querySelectorAll(".tile-name, .tile-mix li, .tile-foot, a, button, p, li") ?? [])]
              .filter((node) => node.checkVisibility() && node.scrollWidth > node.clientWidth + 1)
              .map((node) => node.textContent?.trim().slice(0, 40)),
            small: controls
              .filter((node) => node.getBoundingClientRect().height < floor - 0.5)
              .map((node) => node.textContent?.trim() || node.getAttribute("aria-label") || node.tagName),
            measured: controls.length,
          };
        },
        [frameOf[view]] as const,
      );
      const report = `${view} ${viewport.width}x${viewport.height}: ${JSON.stringify(measured)}`;
      expect(measured.sideways, report).toBeLessThanOrEqual(0);
      expect(measured.clipped, report).toEqual([]);
      expect(measured.small, report).toEqual([]);
      expect(measured.measured, report).toBeGreaterThan(5);
    }
  });

/** Text against what is behind it; frame and tile edges, fields, chosen toggles, marks and fold cues against their surface. */
function contrast(browser: Browser, view: View) {
  return browser.evaluate(
    ([frameSelector, scrollerSelector]) => {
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
      const marks: (readonly [string, number])[] = [
        ...(frame ? [["frame edge", edge(frame, getComputedStyle(frame).borderTopColor)] as const] : []),
        ...visible(frame, "a.directory-tile").map(
          (tile) =>
            ["tile seam", ratio(channels(firstColor(getComputedStyle(tile).boxShadow)), backdrop(tile))] as const,
        ),
        ...visible(document, '#directoryViews [aria-pressed="true"], #scopeSwitch [aria-pressed="true"]').map(
          (toggle) =>
            [`chosen ${toggle.textContent?.trim()}`, edge(toggle, getComputedStyle(toggle).outlineColor)] as const,
        ),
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
      };
    },
    [frameOf[view], scrollerOf[view]] as const,
  );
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
    for (const view of ["categories", "meetings"] as const) {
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
    }
  });
