import type { Browser } from "@e2e-dev/web";
import { chromium } from "@playwright/test";
import type { Screen } from "e2e";
import { expect, type JsonValue } from "e2e";
import { CHROMIUM_SAFETY_ARGS } from "../../scripts/chromium-safety-args.mjs";
import {
  clientWebsite,
  emptyTours,
  populatedTours,
  propertySearch,
  sparseTours,
  stopList,
  tourDetail,
} from "../fixtures/deal-tours-spatial.ts";
import { populatedDealId, populatedDealRoom } from "../fixtures/spatial-records.ts";
import { isPhone, seed, settled, spatialTest, stubJson } from "./spatial.ts";

// The owner's rule for a deal's tabs (2026-12-04): on a computer the page never scrolls, however full the deal and
// whatever is open. Tours is one flush surface whose panes scroll themselves; a phone reads it top to bottom.
const test = spatialTest();
type App = { open(path: string): Promise<void>; baseUrl?: string | undefined };
const toursPath = `/deals?deal=${populatedDealId}&tab=tours&mode=live`;
const tours = "#workspace-tours";

test.beforeEach(async ({ browser }) => {
  await browser.addInitScript(() => {
    const fixedTime = Date.parse("2026-12-03T18:00:00Z");
    globalThis.Date = new Proxy(Date, {
      construct: (target, args) => Reflect.construct(target, args.length ? args : [fixedTime]),
      apply: (target) => new target(fixedTime).toString(),
      get: (target, property, receiver) =>
        property === "now" ? () => fixedTime : Reflect.get(target, property, receiver),
    });
  });
});

/** The deal room and its tours as the Engine serves them; a save is refused so the form shows its error. */
async function stubTours(app: App, browser: Browser, list: JsonValue) {
  await browser.route(/\/mcp$/, async (route) => {
    const call = JSON.parse(route.request.postData ?? "{}");
    if (call.params?.name !== "get-deal-room" || call.params?.arguments?.deal !== populatedDealId)
      return route.fallback();
    await route.fulfill({
      json: {
        jsonrpc: "2.0",
        id: call.id,
        result: { content: [{ type: "text", text: JSON.stringify(populatedDealRoom) }] },
      },
    });
  });
  const base = `/api/engine/deals/${populatedDealId}`;
  await stubJson(app, browser, new RegExp(`${base}/tours(\\?.*)?$`), list);
  await browser.route(new RegExp(`${base}/tours/[0-9a-f-]{36}$`), (route) =>
    route.fulfill({ json: tourDetail(new URL(route.request.url).pathname.split("/").at(-1) ?? "") }),
  );
  await stubJson(app, browser, new RegExp(`${base}/tours/[0-9a-f-]{36}/stop-list$`), stopList);
  await stubJson(app, browser, `${base}/client-website`, clientWebsite);
  await stubJson(app, browser, /\/api\/engine\/properties\/search\?/, propertySearch);
  await browser.route(new RegExp(`${base}/tours$`), (route) =>
    route.request.method === "POST" ? route.fulfill({ status: 503, json: { error: "unavailable" } }) : route.fallback(),
  );
  // The Worker marks the page when tours come from the Engine; the fixture server serves the page unmarked.
  await browser.addInitScript(() => {
    const mark = () => document.documentElement?.setAttribute("data-deal-tours-from-engine", "");
    mark();
    new MutationObserver(mark).observe(document, { childList: true });
  });
}

const openTours = async (app: App, browser: Browser) => {
  await app.open(toursPath);
  await expect(browser.locator(`${tours} .deal-tour-plans[data-view="list"]`)).toBeVisible();
};
const openFirstTour = async (browser: Browser, screen: Screen) => {
  await browser.locator(`${tours} .tour-plan > summary`).first().click();
  await expect(screen.getByRole("button", "Edit tour", { exact: true })).toBeVisible();
};
/** The planner with search results showing, then a refused save, so every field and the error are on screen. */
const openPlanner = async (browser: Browser, screen: Screen) => {
  await screen.getByRole("button", "Plan tour", { exact: true }).click();
  await expect(browser.locator(`${tours} .tour-editor`)).toBeVisible();
  await screen.getByLabel("Property name or address").fill("Example");
  await screen.getByRole("button", "Search properties", { exact: true }).click();
  await expect(browser.locator(`${tours} [data-results] button`).first()).toBeVisible();
  await screen.getByLabel("Tour date").fill("2026-12-15");
  await screen.getByRole("button", "Save tour", { exact: true }).click();
  await expect(browser.locator(`${tours} .tour-editor-dock [role="alert"]`)).toHaveText("Add at least one property.");
};
const refuseSave = async (browser: Browser, screen: Screen) => {
  await browser.locator(`${tours} [data-results] button`).first().click();
  await screen.getByRole("button", "Save tour", { exact: true }).click();
  await expect(browser.locator(`${tours} .tour-editor-dock [role="alert"]`)).toHaveText(
    "Could not confirm the save. Try saving again.",
  );
};

const computerSizes = [
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];
const states = [
  ["empty", emptyTours],
  ["sparse", sparseTours],
  ["populated", populatedTours],
] as const;
for (const [state, list] of states)
  test(`B3 Deal Tours fills a computer screen without scrolling when ${state}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser, screen }) => {
    if (await isPhone(browser)) return;
    await stubTours(app, browser, list);
    for (const viewport of computerSizes) {
      await browser.setViewport(viewport);
      await openTours(app, browser);
      await settled(browser);
      const fits: Record<string, ToursFit> = { list: await toursFit(browser) };
      if (state !== "empty") {
        await openFirstTour(browser, screen);
        await screen.getByRole("button", "Preview stop list", { exact: true }).click();
        await expect(screen.getByLabel("Client stop list")).toBeVisible();
        fits.opened = await toursFit(browser);
      }
      await openPlanner(browser, screen);
      fits.planning = await toursFit(browser);
      await refuseSave(browser, screen);
      fits.refused = await toursFit(browser);
      for (const [name, fit] of Object.entries(fits)) {
        const report = `${state} ${name} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
        expect(fit.page, report).toBeLessThanOrEqual(0);
        expect(fit.region, report).toBeLessThanOrEqual(0);
        expect(fit.sideways, report).toBeLessThanOrEqual(0);
        expect(fit.surfaceBottom, report).toBeLessThanOrEqual(0);
        expect(fit.gutter, report).toBeLessThanOrEqual(1);
        expect(fit.spill, report).toBeLessThanOrEqual(1);
        expect(fit.panesSideways, report).toBeLessThanOrEqual(0);
        expect(fit.contained, report).toBe(true);
        expect(fit.clipped, report).toEqual([]);
        // Two balanced panes side by side, each a fair share of the surface.
        expect(fit.panes.length, report).toBe(2);
        for (const share of fit.panes) expect(share, report).toBeGreaterThanOrEqual(0.35);
      }
      // A full deal's list and an opened tour outgrow their pane, so the pane scrolls and the page does not.
      if (state === "populated") expect(fits.opened?.scrolls, JSON.stringify(fits.opened)).toBe(true);
    }
  });

test("B3 Deal Tours keeps an edited tour with every stop inside a computer screen", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser, screen }) => {
  if (await isPhone(browser)) return;
  await stubTours(app, browser, populatedTours);
  for (const viewport of [computerSizes[0], computerSizes[1]]) {
    if (!viewport) continue;
    await browser.setViewport(viewport);
    await openTours(app, browser);
    await openFirstTour(browser, screen);
    await screen.getByRole("button", "Edit tour", { exact: true }).click();
    await expect(browser.locator(`${tours} .tour-stops li`)).toHaveCount(10);
    await expect(browser.locator(`${tours} .tour-linked-properties button`).first()).toBeVisible();
    await settled(browser);
    const fit = await toursFit(browser);
    const report = `${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
    expect(fit.page, report).toBeLessThanOrEqual(0);
    expect(fit.region, report).toBeLessThanOrEqual(0);
    expect(fit.surfaceBottom, report).toBeLessThanOrEqual(0);
    expect(fit.spill, report).toBeLessThanOrEqual(1);
    expect(fit.scrolls, report).toBe(true);
    // Save stays in its footer, in view, while the stops scroll.
    expect(fit.saveInView, report).toBe(true);
  }
});

test("B3 Deal Tours keeps every field and ring clear of the heading when Shift+Tab climbs an edited tour", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser, screen }) => {
  if (await isPhone(browser)) return;
  await stubTours(app, browser, populatedTours);
  for (const viewport of computerSizes) {
    await browser.setViewport(viewport);
    await openTours(app, browser);
    await openFirstTour(browser, screen);
    await screen.getByRole("button", "Edit tour", { exact: true }).click();
    await expect(browser.locator(`${tours} .tour-stops li`)).toHaveCount(10);
    await settled(browser);
    await screen.getByRole("button", "Back to tours", { exact: true }).focus();
    const stops: string[] = [];
    const hidden: string[] = [];
    const tabBudget = await browser.evaluate(() => {
      const controls = document.querySelectorAll<HTMLElement>(
        ".tour-editor :is(button, input, textarea, select, a[href], [tabindex])",
      );
      // Native date and time fields can take several Tab presses for their segments.
      return Array.from(controls).reduce((budget, control) => {
        if (control.tabIndex < 0 || control.matches(":disabled") || !control.getClientRects().length) return budget;
        const segmented = control instanceof HTMLInputElement && ["date", "time"].includes(control.type);
        return budget + (segmented ? 4 : 1);
      }, 1);
    });
    for (let press = 0; press < tabBudget; press++) {
      await browser.keyboard.press("Shift+Tab");
      const stop = await browser.evaluate(() => {
        const node = document.activeElement;
        const pane = node?.closest(".tour-editor-pane");
        if (!node || !pane) return null;
        const name = node.textContent?.trim().slice(0, 30) || node.getAttribute("name") || node.tagName;
        const style = getComputedStyle(node);
        const reach = Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset);
        const box = node.getBoundingClientRect();
        const frame = pane.getBoundingClientRect();
        const heading = document.querySelector("#workspace-tours h2")?.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        const why = [
          box.top - reach < frame.top - 0.5 && `ring top ${(box.top - reach - frame.top).toFixed(1)} past the pane`,
          box.bottom + reach > frame.bottom + 0.5 &&
            `ring bottom ${(box.bottom + reach - frame.bottom).toFixed(1)} past the pane`,
          heading && box.top - reach < heading.bottom && "ring under the heading",
          !(hit === node || node.contains(hit)) &&
            `center hits ${hit?.closest("[class], [id]")?.className || hit?.tagName}`,
        ].filter(Boolean);
        return { name, why: why.join(", ") };
      });
      if (!stop) {
        if (stops.length) break;
        continue;
      }
      stops.push(stop.name);
      if (stop.why) hidden.push(`${stop.name}: ${stop.why}`);
    }
    const report = `${viewport.width}x${viewport.height}`;
    // Up through every stop's actions, the notes and the date: the climb that once hid rings and the notes.
    expect(stops.filter((name) => name === "Remove").length, report).toBe(10);
    expect(stops, report).toEqual(expect.arrayContaining(["stop-time", "notes", "date"]));
    expect(hidden, report).toEqual([]);
  }
});

for (const [theme, assist] of [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const)
  test(`B3 Deal Tours holds WCAG AA contrast in ${theme} with Color Assist ${assist}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser, screen }) => {
    await stubTours(app, browser, populatedTours);
    if (!(await isPhone(browser))) await browser.setViewport({ width: 1440, height: 900 });
    await openTours(app, browser);
    await browser.evaluate(
      ([theme, assist]) => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.dataset.colorAssist = assist;
        return null;
      },
      [theme, assist] as const,
    );
    await openFirstTour(browser, screen);
    await screen.getByRole("button", "Preview stop list", { exact: true }).click();
    await expect(screen.getByLabel("Client stop list")).toBeVisible();
    await settled(browser);
    const list = await toursContrast(browser);
    const listFocus = await keyboardFocus(browser, 8);
    await openPlanner(browser, screen);
    await settled(browser);
    const planning = await toursContrast(browser);
    await refuseSave(browser, screen);
    await settled(browser);
    const refused = await toursContrast(browser);
    const planningFocus = await keyboardFocus(browser, 14);
    for (const [state, { text, marks, unpainted }] of Object.entries({ list, planning, refused })) {
      expect(text, `text under 4.5:1 in the ${state}`).toEqual([]);
      expect(marks, `fields, buttons, the open row and fold cues under 3:1 in the ${state}`).toEqual([]);
      expect(unpainted, `fields and buttons without a painted edge in the ${state}`).toEqual([]);
    }
    expect(list.measured).toEqual(
      expect.arrayContaining(["open row", "Plan tour edge", "Edit tour edge", "field edge"]),
    );
    expect(refused.measured).toEqual(
      expect.arrayContaining(["field edge", "placeholder", "Save tour edge", "Search properties edge"]),
    );
    expect(refused.text.length + refused.measured.length).toBeGreaterThan(0);
    for (const [state, focus] of Object.entries({ list: listFocus, planning: planningFocus })) {
      expect(focus.length, `${state} keyboard stops`).toBeGreaterThanOrEqual(4);
      expect(
        focus.filter((stop) => !stop.ok),
        `${state} focus rings that are missing, faint or clipped`,
      ).toEqual([]);
    }
  });

test("B3 Deal Tours reads top to bottom on a phone and a small touch screen", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser, screen }) => {
  if (!(await isPhone(browser))) return;
  await stubTours(app, browser, populatedTours);
  for (const viewport of [
    { width: 320, height: 568 },
    { width: 390, height: 844 },
    { width: 700, height: 900 },
    { width: 740, height: 390 },
    { width: 844, height: 390 },
  ]) {
    await browser.setViewport(viewport);
    await openTours(app, browser);
    await openFirstTour(browser, screen);
    await settled(browser);
    const list = await toursPhone(browser);
    await openPlanner(browser, screen);
    await settled(browser);
    const planning = await toursPhone(browser);
    for (const [name, phone] of Object.entries({ list, planning })) {
      const report = `${name} ${viewport.width}x${viewport.height}: ${JSON.stringify(phone)}`;
      expect(phone.sideways, report).toBeLessThanOrEqual(0);
      expect(phone.outside, report).toEqual([]);
      expect(phone.clipped, report).toEqual([]);
      // Every visible control and link is a 44px square target under the touch rules.
      expect(phone.coarse, report).toBe(true);
      expect(phone.measured, report).toBeGreaterThanOrEqual(4);
      expect(phone.small, report).toEqual([]);
      expect(phone.unreachable, report).toEqual([]);
    }
  }
});

test("B3 Deal Tours immediately taps a matching property on touch screens", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  const baseUrl = app.baseUrl;
  if (!baseUrl) throw Error("The spatial suite needs the fixture app's address");
  const { cookie } = await seed(app, browser, "realistic");
  const match = { id: "00000000-0000-4000-8000-000000009970", name: "Example Place", address: "300 Example Way" };
  const touchBrowser = await chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS] });
  try {
    for (const viewport of [
      { width: 320, height: 568 },
      { width: 390, height: 700 },
      { width: 390, height: 844 },
      { width: 420, height: 800 },
      { width: 740, height: 390 },
      { width: 844, height: 390 },
    ]) {
      const context = await touchBrowser.newContext({ viewport, hasTouch: true, isMobile: true });
      try {
        await context.addCookies([cookie]);
        await context.addInitScript(() => {
          const mark = () => document.documentElement?.setAttribute("data-deal-tours-from-engine", "");
          mark();
          new MutationObserver(mark).observe(document, { childList: true });
        });
        await context.route("**/*", async (route) => {
          const url = new URL(route.request().url());
          if (url.origin !== new URL(baseUrl).origin) return route.abort();
          if (url.pathname === "/mcp") {
            const call = route.request().postDataJSON();
            if (call.params?.name === "get-deal-room")
              return route.fulfill({
                json: {
                  jsonrpc: "2.0",
                  id: call.id,
                  result: { content: [{ type: "text", text: JSON.stringify(populatedDealRoom) }] },
                },
              });
          }
          if (url.pathname === `/api/engine/deals/${populatedDealId}/tours`)
            return route.fulfill({ json: populatedTours });
          if (url.pathname === `/api/engine/deals/${populatedDealId}/client-website`)
            return route.fulfill({ json: clientWebsite });
          if (url.pathname === "/api/engine/properties/search") return route.fulfill({ json: { properties: [match] } });
          return route.continue();
        });
        const page = await context.newPage();
        await page.goto(new URL(toursPath, baseUrl).href);
        await page.getByRole("button", { name: "Plan tour", exact: true }).click();
        await page.getByLabel("Property name or address").fill("Example");
        await page.getByRole("button", { name: "Search properties", exact: true }).click();
        const result = page.locator(`${tours} [data-results] button`);
        await result.waitFor({ state: "visible" });
        const point = await result.evaluate((node) => {
          const box = node.getBoundingClientRect();
          const x = box.left + box.width / 2;
          const y = box.top + box.height / 2;
          const hit = document.elementFromPoint(x, y);
          return { x, y, reachable: !!hit && (node === hit || node.contains(hit)), hit: hit?.outerHTML.slice(0, 150) };
        });
        expect(point.reachable, `${viewport.width}x${viewport.height}: ${JSON.stringify(point)}`).toBe(true);
        await page.touchscreen.tap(point.x, point.y);
        await page.locator(`${tours} .tour-stops li`).waitFor({ state: "visible" });
        expect(await page.locator(`${tours} .tour-stops li`).count()).toBe(1);
        expect(await page.locator(`${tours} .tour-stops li`).first().textContent()).toContain(match.address);
      } finally {
        await context.close();
      }
    }
  } finally {
    await touchBrowser.close();
  }
});

type ToursFit = Awaited<ReturnType<typeof toursFit>>;
function toursFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const root = document.getElementById("workspace-tours");
    const surface = root?.getBoundingClientRect();
    const portalPane = root?.closest(".deal-client-portal-pane");
    const box = portalPane?.getBoundingClientRect();
    const style = portalPane && getComputedStyle(portalPane);
    const left = box && style ? box.left + Number.parseFloat(style.paddingLeft) : 0;
    const right = box && style ? box.right - Number.parseFloat(style.paddingRight) : 0;
    const panes = [...(root?.querySelectorAll(".tour-plan-list, .deal-past-tours, .tour-editor-pane") ?? [])].filter(
      (node) => node.checkVisibility(),
    );
    const save = root?.querySelector(".tour-editor-dock [type=submit]")?.getBoundingClientRect();
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: slot ? slot.scrollHeight - slot.clientHeight : 0,
      surfaceBottom: surface && box ? surface.bottom - Math.min(innerHeight, box.bottom) : Number.POSITIVE_INFINITY,
      gutter: surface ? Math.max(surface.left - left, right - surface.right) : Number.POSITIVE_INFINITY,
      panes: panes.map((pane) => (surface ? Math.round((pane.clientWidth / surface.width) * 100) / 100 : 0)),
      spill: Math.max(0, ...panes.map((pane) => (surface ? pane.getBoundingClientRect().bottom - surface.bottom : 0))),
      panesSideways: Math.max(0, ...panes.map((pane) => pane.scrollWidth - pane.clientWidth)),
      contained: panes.every((pane) => getComputedStyle(pane).overscrollBehaviorY === "contain"),
      scrolls: panes.some((pane) => pane.scrollHeight > pane.clientHeight),
      saveInView: Boolean(save && save.top >= 0 && save.bottom <= innerHeight && save.height > 0),
      clipped: [...(root?.querySelectorAll("button, h2, h3, summary, label") ?? [])]
        .filter((node) => node.checkVisibility() && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim() ?? ""),
    };
  });
}

/**
 * Text against what is behind it; every field and bordered button must paint an edge that holds 3:1 against its
 * pane, primary buttons included; placeholders hold 4.5:1 on their field; the open row's mark and the fold cues 3:1.
 */
function toursContrast(browser: Browser) {
  return browser.evaluate(() => {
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
    const firstColor = (value: string) => value.match(/(?:rgba?|oklab|oklch|color)\([^)]*\)/)?.[0] ?? "transparent";
    const root = document.getElementById("workspace-tours");
    const pick = (selector: string) =>
      [...(root?.querySelectorAll(selector) ?? [])].filter((node) => node.checkVisibility());
    const text = pick("*")
      .filter(
        (node) =>
          !node.closest(".sr-only, [aria-hidden='true'], :disabled") &&
          [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()),
      )
      .map((node) => ({ node, value: ratio(channels(getComputedStyle(node).color), backdrop(node)) }))
      .filter(({ value }) => value < 4.5)
      .map(({ node, value }) => `${node.textContent?.trim().slice(0, 40)} ${value.toFixed(2)}`);
    const painted = (node: Element) => {
      const style = getComputedStyle(node);
      return (
        Number.parseFloat(style.borderTopWidth) > 0 &&
        style.borderTopStyle !== "none" &&
        (channels(style.borderTopColor)[3] ?? 0) > 0
      );
    };
    const fields = pick("input:not([type=checkbox], [type=radio]), select, textarea");
    const buttons = pick(".btn:not(.btn-quiet):not(:disabled)");
    const name = (node: Element) => node.textContent?.trim() || node.getAttribute("aria-label") || node.tagName;
    const marks: [string, number][] = [
      ...fields.map((field): [string, number] => [
        "field edge",
        ratio(channels(getComputedStyle(field).borderTopColor), backdrop(field.parentElement)),
      ]),
      ...fields
        .filter((field) => field.hasAttribute("placeholder"))
        .map((field): [string, number] => [
          "placeholder",
          ratio(channels(getComputedStyle(field, "::placeholder").color), backdrop(field)),
        ]),
      ...buttons.map((button): [string, number] => [
        `${name(button)} edge`,
        ratio(channels(getComputedStyle(button).borderTopColor), backdrop(button.parentElement)),
      ]),
      ...pick(".tour-plan[open] > summary").map((row): [string, number] => [
        "open row",
        ratio(channels(firstColor(getComputedStyle(row).boxShadow)), backdrop(row)),
      ]),
      ...pick(".tour-plan-list, .deal-past-tours, .tour-editor-pane")
        .filter((pane) => getComputedStyle(pane, "::after").display !== "none")
        .map((pane): [string, number] => [
          "fold cue",
          ratio(channels(getComputedStyle(pane, "::after").borderTopColor), backdrop(pane)),
        ]),
    ];
    return {
      text: [...new Set(text)],
      marks: marks.filter(([, value]) => value < 3).map(([label, value]) => `${label} ${value.toFixed(2)}`),
      unpainted: [...fields, ...buttons].filter((node) => !painted(node)).map(name),
      measured: [...new Set(marks.map(([label]) => label))],
    };
  });
}

/**
 * Tabs through the tab from its heading and reads each stop's ring: drawn by :focus-visible, an outline or ring that
 * holds 3:1 against what is behind it, and wholly inside every scrolling box around it.
 */
async function keyboardFocus(browser: Browser, presses: number) {
  await browser.evaluate(() => {
    document.querySelector<HTMLElement>("#workspace-tours h2")?.focus();
    return null;
  });
  const stops: { name: string; ok: boolean; why: string }[] = [];
  for (let press = 0; press < presses; press++) {
    await browser.keyboard.press("Tab");
    const stop = await browser.evaluate(() => {
      const node = document.activeElement;
      if (!node?.closest("#workspace-tours")) return null;
      const channels = (color: string) => {
        const probe = document.createElement("canvas").getContext("2d");
        if (!probe) return [0, 0, 0, 0];
        probe.fillStyle = "#000";
        probe.fillStyle = color;
        probe.clearRect(0, 0, 1, 1);
        probe.fillRect(0, 0, 1, 1);
        return [...probe.getImageData(0, 0, 1, 1).data];
      };
      const luminance = (rgb: number[]) => {
        const [r, g, b] = rgb.slice(0, 3).map((value) => {
          const c = value / 255;
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
      };
      const backdrop = (from: Element | null): number[] => {
        for (let p = from; p; p = p.parentElement) {
          const own = channels(getComputedStyle(p).backgroundColor);
          if ((own[3] ?? 0) >= 255) return own;
        }
        return channels(getComputedStyle(document.body).backgroundColor);
      };
      const style = getComputedStyle(node);
      const name =
        node.textContent?.trim().slice(0, 30) ||
        node.getAttribute("aria-label") ||
        `${node.tagName} ${node.getAttribute("name")}`;
      // Chrome keeps :focus and :focus-visible off a date or time field whose inner segment holds the keyboard focus.
      const segmented = node.matches("input:is([type=date], [type=time]):focus-within");
      if (!node.matches(":focus-visible") && !segmented) return { name, ok: false, why: "no :focus-visible" };
      const width = Number.parseFloat(style.outlineWidth);
      if (style.outlineStyle === "none" || !(width > 0)) return { name, ok: false, why: "no outline" };
      const [hi, lo] = [luminance(channels(style.outlineColor)), luminance(backdrop(node.parentElement))].sort(
        (a, b) => b - a,
      );
      const contrast = ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
      if (contrast < 3) return { name, ok: false, why: `ring ${contrast.toFixed(2)}` };
      const reach = width + Number.parseFloat(style.outlineOffset);
      const box = node.getBoundingClientRect();
      const ring = {
        top: box.top - reach,
        bottom: box.bottom + reach,
        left: box.left - reach,
        right: box.right + reach,
      };
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        const own = getComputedStyle(parent);
        if (own.overflowX === "visible" && own.overflowY === "visible") continue;
        const edge = parent.getBoundingClientRect();
        if (
          ring.top < edge.top - 0.5 ||
          ring.bottom > edge.bottom + 0.5 ||
          ring.left < edge.left - 0.5 ||
          ring.right > edge.right + 0.5
        )
          return { name, ok: false, why: `clipped by ${parent.id || parent.className}` };
      }
      return { name, ok: true, why: "" };
    });
    if (stop) stops.push(stop);
  }
  return stops;
}

/**
 * The phone reading: nothing past either edge, labels whole, and, under the page's own touch rules, every visible
 * control a 44px square that the docked footer does not cover once scrolled into view.
 */
async function toursPhone(browser: Browser) {
  return browser.evaluate(async () => {
    const root = document.getElementById("workspace-tours");
    // A headless browser has a mouse; turn on every rule written for a coarse pointer, as a touch screen would.
    // A constructed sheet, because the page's content policy refuses an inline style element.
    const touch = new CSSStyleSheet();
    const rules: string[] = [":root { --touch: 44px; }"];
    for (const sheet of document.styleSheets) {
      let list: CSSRuleList;
      try {
        list = sheet.cssRules;
      } catch {
        continue;
      }
      const walk = (group: CSSRuleList) => {
        for (const rule of group) {
          if (rule instanceof CSSMediaRule && /pointer:\s*coarse/.test(rule.conditionText)) {
            const condition = rule.conditionText
              .replace(/\((?:any-)?hover:\s*none\)/g, "(min-width: 0px)")
              .replace(/\((?:any-)?pointer:\s*coarse\)/g, "(min-width: 0px)");
            rules.push(`@media ${condition} { ${[...rule.cssRules].map((inner) => inner.cssText).join("\n")} }`);
          } else if (rule instanceof CSSGroupingRule) walk(rule.cssRules);
        }
      };
      walk(list);
    }
    touch.replaceSync(rules.join("\n"));
    const adopted = document.adoptedStyleSheets;
    document.adoptedStyleSheets = [...adopted, touch];
    await new Promise(requestAnimationFrame);
    const visible = (node: Element) => node.checkVisibility() && node.getBoundingClientRect().width > 1;
    const controls = [
      ...(root?.querySelectorAll("button, summary, a, input:not([type=checkbox], [type=radio]), select, textarea") ??
        []),
    ].filter(visible);
    const name = (node: Element) =>
      `${node.tagName} ${node.textContent?.trim().slice(0, 30) || node.getAttribute("aria-label") || ""}`;
    const box = (node: Element) => node.getBoundingClientRect();
    const unreachable: string[] = [];
    const result = {
      coarse: getComputedStyle(document.documentElement).getPropertyValue("--touch").trim() === "44px",
      sideways: document.documentElement.scrollWidth - innerWidth,
      outside: [...(root?.querySelectorAll("*") ?? [])]
        .filter((node) => visible(node) && (box(node).right > innerWidth + 0.5 || box(node).left < -0.5))
        .map(name)
        .slice(0, 8),
      clipped: [...(root?.querySelectorAll("button, h2, h3, summary, label") ?? [])]
        .filter((node) => visible(node) && node.scrollWidth > node.clientWidth + 1)
        .map(name),
      measured: controls.length,
      small: controls
        .filter((node) => box(node).width < 44 - 0.5 || box(node).height < 44 - 0.5)
        .map((node) => `${name(node)} ${Math.round(box(node).width)}x${Math.round(box(node).height)}`),
      unreachable,
    };
    // Each control scrolled to the middle of the screen is the element a tap there reaches.
    for (const node of controls) {
      node.scrollIntoView({ block: "center", behavior: "instant" });
      const own = box(node);
      const x = Math.min(Math.max(own.left + own.width / 2, 1), innerWidth - 1);
      const y = Math.min(Math.max(own.top + Math.min(own.height / 2, 20), 1), innerHeight - 1);
      const hit = document.elementFromPoint(x, y);
      if (!hit || !(node === hit || node.contains(hit) || hit.contains(node)))
        unreachable.push(`${name(node)} under ${hit?.closest("[class], [id]")?.className || hit?.tagName}`);
    }
    document.adoptedStyleSheets = adopted;
    window.scrollTo(0, 0);
    return result;
  });
}
