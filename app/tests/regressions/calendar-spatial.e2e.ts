import type { Browser } from "@e2e-dev/web";
import { expect, type JsonValue } from "e2e";
import { calendarDates, calendarList, calendarMeetings } from "../fixtures/calendar-spatial.ts";
import { isPhone, settled, spatialTest, stubJson } from "./spatial.ts";

const test = spatialTest();
type App = { open(path: string): Promise<void>; baseUrl?: string | undefined };
type View = "month" | "week" | "day" | "list";
const views: View[] = ["month", "week", "day", "list"];
const calendarPath = (view: View) => `/calendar?mode=live&view=${view}&d=2026-12-03`;
const computerSizes = [
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];
const touchSizes = [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 700, height: 900 },
  { width: 740, height: 390 },
  { width: 844, height: 390 },
];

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

async function stubCalendar(app: App, browser: Browser) {
  await stubJson(app, browser, /\/api\/engine\/calendar\/critical-dates/, calendarDates);
  await stubJson(app, browser, /\/api\/engine\/calendar\/meetings\?/, calendarMeetings);
  // A record opened beside the list reads its one row back by source, as the Engine does.
  await browser.route(/\/api\/engine\/calendar\/list\?/, (route) => {
    const source = new URL(route.request.url).searchParams.get("source");
    return route.fulfill({
      json: source ? { ...calendarList, items: listRows.filter((row) => besideSource(row) === source) } : calendarList,
    });
  });
}

const listRows = Array.isArray(calendarList.items) ? calendarList.items : [];
const isRecord = (row: JsonValue): row is { readonly [key: string]: JsonValue } =>
  typeof row === "object" && row !== null && !Array.isArray(row);
const field = (row: JsonValue, name: string) => (isRecord(row) ? String(row[name] ?? "") : "");
const besideSource = (row: JsonValue) => field(row, "beside_source");

async function openCalendar(app: App, browser: Browser, view: View) {
  await app.open(calendarPath(view));
  await expect(
    browser
      .locator(
        view === "list"
          ? "#calList .cal-list-row"
          : '#calGrid[aria-busy="false"] .cal-day:not([data-out-month="true"]) .cal-day-open',
      )
      .first(),
  ).toBeVisible();
  await settled(browser);
}

/** Opens today's sheet, or the first List row's record. */
async function openBeside(browser: Browser, view: View) {
  if (view === "list") {
    const row = browser.locator("#calList .cal-list-row").first();
    const title = (await browser.locator("#calList .cal-list-row strong").first().textContent())?.trim() ?? "";
    expect(listRows.map((item) => field(item, "title"))).toContain(title);
    await row.click();
    await expect(browser.locator("#calListRecord")).toBeVisible();
    // The record reads its own row back, never "Record unavailable".
    await expect(browser.locator("#calListRecord .shared-record-panel-body h2")).toHaveText(title);
  } else {
    await browser.locator('#calGrid .cal-day-open[data-select-day="2026-12-03"]').first().click();
    await expect(browser.locator("#dayPanel")).toBeVisible();
  }
  await settled(browser);
}

type CalendarFit = Awaited<ReturnType<typeof calendarFit>>;
function calendarFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const board = document.querySelector(".cal-board");
    const surface = board?.getBoundingClientRect();
    const rect = (node: Element | null | undefined) => {
      const box = node?.getBoundingClientRect();
      return box ? [box.x, box.y, box.width, box.height].map(Math.round) : null;
    };
    const toolbar = document.querySelector(".cal-toolbar");
    const parts = [
      ...(toolbar?.querySelectorAll(".cal-steps, .cal-count, .cal-undated-chip, .cal-status, .cal-view-switch") ?? []),
    ].filter((node) => node.checkVisibility());
    const centres = parts.map((node) => {
      const box = node.getBoundingClientRect();
      return box.top + box.height / 2;
    });
    const beside = [document.getElementById("dayPanel"), document.getElementById("calListRecord")].find(
      (node): node is HTMLDialogElement => node instanceof HTMLDialogElement && node.open,
    );
    const besideBox = beside?.getBoundingClientRect();
    const scrollers = [
      ...document.querySelectorAll(
        '.cal-grid[data-view="week"] .cal-day, .cal-timeline, .cal-list, .cal-day-sheet-body, #calListRecord .shared-record-panel-body',
      ),
    ].filter((node) => node.checkVisibility());
    const box = slot?.getBoundingClientRect();
    const style = slot && getComputedStyle(slot);
    const left = box && style ? box.left + Number.parseFloat(style.paddingLeft) : 0;
    const right = box && style ? box.left + slot.clientWidth - Number.parseFloat(style.paddingRight) : 0;
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: slot ? slot.scrollHeight - slot.clientHeight : 0,
      surfaceBottom: surface ? surface.bottom - innerHeight : Number.POSITIVE_INFINITY,
      gutter: surface ? Math.max(surface.left - left, right - surface.right) : Number.POSITIVE_INFINITY,
      toolbar: rect(toolbar),
      viewSwitch: rect(document.getElementById("calViewSwitch")),
      // One row: every piece of the toolbar shares its centre line.
      toolbarRows: centres.length ? Math.max(...centres) - Math.min(...centres) : 0,
      modal: Boolean(beside?.matches(":modal")),
      // An opened day or record sits inside the surface, under the toolbar, on a seam down to the surface's corner.
      beside:
        beside && besideBox && surface && toolbar
          ? {
              underToolbar: besideBox.top >= toolbar.getBoundingClientRect().bottom - 1,
              corner: Math.max(Math.abs(surface.right - besideBox.right), Math.abs(surface.bottom - besideBox.bottom)),
              seam: Number.parseFloat(getComputedStyle(beside).borderInlineStartWidth),
              width: besideBox.width,
            }
          : null,
      grid: rect(document.querySelector("#calGrid:not([hidden]), #calListPane")),
      contained: scrollers.every((node) => getComputedStyle(node).overscrollBehaviorY === "contain"),
      clipped: [...document.querySelectorAll("#main :is(button, h2, .cal-count, .cal-updated, .cal-more)")]
        .filter((node) => node.checkVisibility() && node.clientWidth > 1 && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim().slice(0, 40)),
    };
  });
}

function expectCalendarFits(fit: CalendarFit, report: string) {
  expect(fit.page, report).toBeLessThanOrEqual(1);
  expect(fit.sideways, report).toBeLessThanOrEqual(0);
  expect(fit.region, report).toBeLessThanOrEqual(1);
  expect(fit.surfaceBottom, report).toBeLessThanOrEqual(0);
  expect(fit.gutter, report).toBeLessThanOrEqual(1);
  expect(fit.toolbarRows, report).toBeLessThanOrEqual(2);
  expect(fit.contained, report).toBe(true);
  expect(fit.clipped, report).toEqual([]);
}

test("B8 Calendar fills a computer screen without scrolling, with a day or a record open beside it", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubCalendar(app, browser);
  for (const viewport of computerSizes)
    for (const view of views) {
      await browser.setViewport(viewport);
      await openCalendar(app, browser, view);
      const rest = await calendarFit(browser);
      await openBeside(browser, view);
      const open = await calendarFit(browser);
      const report = `${view} ${viewport.width}x${viewport.height}: ${JSON.stringify({ rest, open })}`;
      expectCalendarFits(rest, report);
      expectCalendarFits(open, report);
      // The toolbar never moves or wraps when a day or a record opens.
      expect(open.toolbar, report).toEqual(rest.toolbar);
      expect(open.viewSwitch, report).toEqual(rest.viewSwitch);
      expect(open.modal, report).toBe(false);
      expect(open.beside?.underToolbar, report).toBe(true);
      expect(open.beside?.corner ?? Number.POSITIVE_INFINITY, report).toBeLessThanOrEqual(1.5);
      expect(open.beside?.seam ?? 0, report).toBeGreaterThanOrEqual(1);
      expect(open.beside?.width ?? 0, report).toBeGreaterThanOrEqual(300);
      // The calendar keeps the larger share beside the open item.
      expect(open.grid?.[2] ?? 0, report).toBeGreaterThan(open.beside?.width ?? 0);
    }
});

function touchFit(browser: Browser) {
  return browser.evaluate(() => {
    const visible = (node: Element) => node.checkVisibility() && node.getBoundingClientRect().width > 1;
    const dialog = [...document.querySelectorAll("#main dialog")].find(
      (node): node is HTMLDialogElement => node instanceof HTMLDialogElement && node.matches(":modal"),
    );
    const scope = dialog ?? document.getElementById("main");
    const coarse = matchMedia("(pointer: coarse)").matches;
    // The phone layout's menu runs along the bottom; the computer layout's is a rail down the side.
    const bar = document.querySelector("#appShell")?.getBoundingClientRect();
    const floor = bar && bar.bottom >= innerHeight - 1 && bar.width > innerWidth / 2 ? bar.top : innerHeight;
    // The last day row or the timeline's foot, scrolled as far as the page goes, clears the bottom menu.
    const last = [...document.querySelectorAll("#calGrid:not([hidden]) .cal-day, .cal-timeline, #calList li")]
      .filter(visible)
      .at(-1);
    last?.scrollIntoView({ block: "end" });
    const lastBox = last?.getBoundingClientRect();
    return {
      sideways: document.documentElement.scrollWidth - innerWidth,
      modal: Boolean(dialog),
      clipped: [...(scope?.querySelectorAll("button, a, h2, h3, .cal-count, .cal-updated, time") ?? [])]
        .filter((node) => visible(node) && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim().slice(0, 40)),
      small: coarse
        ? [...(scope?.querySelectorAll("button, a, .cal-chip") ?? [])]
            .filter((node) => {
              const box = node.getBoundingClientRect();
              return visible(node) && (box.height < 43.5 || box.width < 43.5);
            })
            .map((node) => node.textContent?.trim().slice(0, 40) || node.getAttribute("aria-label"))
        : [],
      // The List filters are 44px both ways on every touch size. The runner's mouse makes the touch token 32px, so it
      // is set to a touch screen's 44px while they are measured.
      filters: (() => {
        const root = document.documentElement.style;
        root.setProperty("--touch", "44px");
        const small = [...document.querySelectorAll(".cal-list-filters button")]
          .filter(visible)
          .map((node) => [node.textContent?.trim(), node.getBoundingClientRect()] as const)
          .filter(([, box]) => box.width < 44 || box.height < 44)
          .map(([name, box]) => `${name} ${box.width.toFixed(1)}x${box.height.toFixed(1)}`);
        root.removeProperty("--touch");
        return small;
      })(),
      reachable: Boolean(lastBox && lastBox.bottom <= floor + 1 && lastBox.height > 0),
      // An open sheet or record shares no pixel with the fixed menu, whether a bottom bar or a side rail.
      navOverlap: (() => {
        const open = document.querySelector("#main dialog[open]")?.getBoundingClientRect();
        if (!open || !bar) return 0;
        const across = Math.min(open.right, bar.right) - Math.max(open.left, bar.left);
        const down = Math.min(open.bottom, bar.bottom) - Math.max(open.top, bar.top);
        return across > 0.5 && down > 0.5 ? Math.round(across * down) : 0;
      })(),
      timeline: document.querySelector(".cal-timeline")?.getBoundingClientRect().height ?? null,
    };
  });
}

test("B8 Calendar reads on a phone, a small touch screen and a turned phone without sideways scroll", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (!(await isPhone(browser))) return;
  await stubCalendar(app, browser);
  for (const viewport of touchSizes)
    for (const view of views) {
      await browser.setViewport(viewport);
      await openCalendar(app, browser, view);
      const report = `${view} ${viewport.width}x${viewport.height}`;
      const rest = await touchFit(browser);
      expect(rest.sideways, `${report} ${JSON.stringify(rest)}`).toBeLessThanOrEqual(0);
      expect(rest.clipped, `${report} ${JSON.stringify(rest)}`).toEqual([]);
      expect(rest.small, `${report} ${JSON.stringify(rest)}`).toEqual([]);
      expect(rest.filters, `${report} ${JSON.stringify(rest)}`).toEqual([]);
      expect(rest.reachable, `${report} ${JSON.stringify(rest)}`).toBe(true);
      // A day's timeline keeps a usable height on every screen, the turned phone included.
      if (view === "day") expect(rest.timeline ?? 0, `${report} ${JSON.stringify(rest)}`).toBeGreaterThanOrEqual(150);
      await browser.evaluate(() => {
        scrollTo(0, 0);
        return null;
      });
      await openBeside(browser, view);
      const open = await touchFit(browser);
      expect(open.sideways, `${report} open ${JSON.stringify(open)}`).toBeLessThanOrEqual(0);
      expect(open.clipped, `${report} open ${JSON.stringify(open)}`).toEqual([]);
      expect(open.small, `${report} open ${JSON.stringify(open)}`).toEqual([]);
      expect(open.navOverlap, `${report} open ${JSON.stringify(open)}`).toBe(0);
    }
});

/** Text against what is behind it; edges, marks, the chosen view and day, and fold lines against their surface. */
function calendarContrast(browser: Browser) {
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
    const root = document.getElementById("main");
    const visible = (node: Element) => node.checkVisibility() && node.getBoundingClientRect().width > 1;
    const pick = (selector: string) => [...(root?.querySelectorAll(selector) ?? [])].filter(visible);
    const text = pick("*")
      .filter(
        (node) =>
          !node.closest(".sr-only, [aria-hidden='true'], :disabled") &&
          [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()),
      )
      .map((node) => ({ node, value: ratio(channels(getComputedStyle(node).color), backdrop(node)) }))
      .filter(({ value }) => value < 4.5)
      .map(({ node, value }) => `${node.textContent?.trim().slice(0, 40)} ${value.toFixed(2)}`);
    const edge = (node: Element, color: string) => ratio(channels(color), backdrop(node.parentElement));
    const shadow = (node: Element) =>
      getComputedStyle(node).boxShadow.match(/^(rgb|oklab|color)[^)]*\)/)?.[0] ?? "transparent";
    const fill = (node: Element) => {
      const style = getComputedStyle(node);
      return (channels(style.backgroundColor)[3] ?? 0) > 0 ? style.backgroundColor : style.borderTopColor;
    };
    const marks: (readonly [string, number])[] = [
      ...pick('.cal-segments button[aria-pressed="true"]').map(
        (node) => ["chosen view", edge(node, shadow(node))] as const,
      ),
      ...pick(".cal-undated-chip").map(
        (node) => ["undated edge", edge(node, getComputedStyle(node).borderTopColor)] as const,
      ),
      ...pick('.cal-day[data-today="true"] .cal-day-num').map(
        (node) => ["today mark", edge(node, shadow(node))] as const,
      ),
      ...pick(".cal-chip").map((node) => ["chip edge", edge(node, getComputedStyle(node).borderTopColor)] as const),
      ...pick(".cal-chip > .cal-mark").map((node) => ["kind mark", edge(node, fill(node))] as const),
      ...pick('.cal-pulse:not([data-pulse="attention"])').map(
        (node) => ["nearness mark", edge(node, fill(node))] as const,
      ),
      ...pick('.cal-pulse[data-pulse="attention"]').map(
        (node) => ["nearness mark", edge(node, getComputedStyle(node).borderTopColor)] as const,
      ),
      ...pick(".btn:not(.btn-quiet, .btn-primary), #calListRecord > header button").map(
        (node) => [`${node.textContent?.trim()} edge`, edge(node, getComputedStyle(node).borderTopColor)] as const,
      ),
      ...pick(".cal-list-filters .cal-segments").map(
        (node) => ["filter edge", edge(node, getComputedStyle(node).borderTopColor)] as const,
      ),
      ...pick('.cal-grid:not([data-view="day"]) .cal-day[aria-selected="true"]')
        .filter((node) => shadow(node) !== "transparent")
        .map((node) => ["chosen day", ratio(channels(shadow(node)), backdrop(node))] as const),
      // A fold line only takes its color while its scroller holds more below.
      ...pick('.cal-grid[data-view="week"] .cal-day, .cal-timeline, .cal-list, .cal-day-sheet-body')
        .filter((node) => node.scrollHeight - node.clientHeight - node.scrollTop > 1)
        .map(
          (node) =>
            ["fold cue", ratio(channels(getComputedStyle(node, "::after").borderBottomColor), backdrop(node))] as const,
        ),
      [
        "focus ring",
        ratio(
          channels(getComputedStyle(document.documentElement).getPropertyValue("--focus-ring")),
          backdrop(root?.querySelector(".cal-board") ?? document.body),
        ),
      ] as const,
    ];
    return {
      text: [...new Set(text)],
      marks: [...new Set(marks.filter(([, value]) => value < 3).map(([name, value]) => `${name} ${value.toFixed(2)}`))],
      measured: [...new Set(marks.map(([name]) => name))],
    };
  });
}

async function expectCalendarContrast(browser: Browser, report: string, measured: Set<string>) {
  const message = `${report}: edges, marks and fold cues under 3:1`;
  let result = await calendarContrast(browser);
  // Scroll-state queries update after layout, even when no transition is running.
  if (result.marks.some((mark) => mark.startsWith("fold cue "))) {
    await expect
      .poll(
        async () => {
          result = await calendarContrast(browser);
          return result.marks;
        },
        { message },
      )
      .toEqual([]);
  }
  expect(result.text, `${report}: text under 4.5:1`).toEqual([]);
  expect(result.marks, message).toEqual([]);
  for (const name of result.measured) measured.add(name);
}

for (const [theme, assist] of [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const)
  test(`B8 Calendar holds WCAG AA contrast in ${theme} with Color Assist ${assist}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    await stubCalendar(app, browser);
    const phone = await isPhone(browser);
    if (!phone) await browser.setViewport({ width: 1440, height: 900 });
    const measured = new Set<string>();
    for (const view of views) {
      await openCalendar(app, browser, view);
      await browser.evaluate(
        ([theme, assist]) => {
          document.documentElement.dataset.theme = theme;
          document.documentElement.dataset.colorAssist = assist;
          // Undated dates come only from the per-deal read, so the chip is shown here to measure its edge.
          const undated = document.getElementById("calUndated");
          if (undated && document.getElementById("calGrid")?.dataset.view !== "list") {
            undated.hidden = false;
            undated.textContent = "2 without a date";
          }
          return null;
        },
        [theme, assist] as const,
      );
      await settled(browser);
      await expectCalendarContrast(browser, `${view} rest`, measured);
      await openBeside(browser, view);
      await expectCalendarContrast(browser, `${view} open`, measured);
      // The step editor opens over the page, outside the board, so its edges are measured open.
      if (view !== "list") {
        await browser.locator("#calAddStep").click();
        await expect(browser.locator("#calStepEditor")).toBeVisible();
        await settled(browser);
        await expectCalendarContrast(browser, `${view} editor`, measured);
        await browser.locator("#calStepEditor .cal-step-cancel button").click();
        await expect(browser.locator("#calStepEditor")).toBeHidden();
      }
    }
    expect([...measured], "the open controls were measured").toEqual(
      expect.arrayContaining([
        "chosen view",
        "undated edge",
        "today mark",
        "kind mark",
        "nearness mark",
        "Add step edge",
        "Move step edge",
        "Close record edge",
        "chip edge",
        "Search edge",
        "Cancel edge",
        "filter edge",
        "fold cue",
        "focus ring",
        // A phone's sheet covers the grid, so only a computer shows the chosen day beside it.
        ...(phone ? [] : ["chosen day"]),
      ]),
    );
  });

/** Tabs forward until the selector holds focus, as a keyboard user reaches it. */
async function tabTo(browser: Browser, selector: string) {
  for (let step = 0; step < 120; step += 1) {
    await browser.keyboard.press("Tab");
    if (await browser.evaluate((target) => document.activeElement === document.querySelector(target), selector)) return;
  }
  throw Error(`Tab never reached ${selector}`);
}

test("Calendar List keeps a reverse-tabbed row below its sticky date heading", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await browser.setViewport({ width: 1024, height: 768 });
  await stubCalendar(app, browser);
  await openCalendar(app, browser, "list");
  const ready = await browser.evaluate(() => {
    const list = document.querySelector("#calListPane > .cal-list");
    const rows = list?.querySelectorAll("section:first-child .cal-list-row");
    const previous = rows?.[2];
    const next = rows?.[3];
    if (!(list instanceof HTMLElement) || !(previous instanceof HTMLElement) || !(next instanceof HTMLElement))
      return false;
    next.focus({ preventScroll: true });
    list.scrollTop += previous.getBoundingClientRect().top - list.getBoundingClientRect().top + 5;
    return true;
  });
  expect(ready).toBe(true);
  await browser.keyboard.press("Shift+Tab");
  const result = await browser.evaluate(() => {
    const row = document.activeElement;
    const heading = row?.closest("section")?.querySelector("h3");
    return {
      focused: row?.matches("section:first-child .cal-list-row") ?? false,
      clearance: row && heading ? row.getBoundingClientRect().top - heading.getBoundingClientRect().bottom : -Infinity,
    };
  });
  expect(result.focused).toBe(true);
  expect(result.clearance).toBeGreaterThanOrEqual(-0.5);
});

/** How far any clipping ancestor cuts into the focused control's ring, in pixels. */
function focusRing(browser: Browser) {
  return browser.evaluate(() => {
    const node = document.activeElement;
    if (!(node instanceof HTMLElement)) return null;
    const style = getComputedStyle(node);
    const reach = Number.parseFloat(style.outlineOffset) + Number.parseFloat(style.outlineWidth);
    const box = node.getBoundingClientRect();
    let clipped = 0;
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
      const own = getComputedStyle(parent);
      if (own.overflowX === "visible" && own.overflowY === "visible") continue;
      const outer = parent.getBoundingClientRect();
      const left = outer.left + parent.clientLeft;
      const top = outer.top + parent.clientTop;
      clipped = Math.max(
        clipped,
        left - (box.left - reach),
        top - (box.top - reach),
        box.right + reach - (left + parent.clientWidth),
        box.bottom + reach - (top + parent.clientHeight),
      );
    }
    return { style: style.outlineStyle, width: Number.parseFloat(style.outlineWidth), clipped: Math.round(clipped) };
  });
}

test("B8 Calendar's keyboard focus ring is whole on the first List row and the Day's first all-day chip", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await stubCalendar(app, browser);
  for (const [view, selector] of [
    ["list", "#calList .cal-list-row"],
    ["day", '.cal-grid[data-view="day"] .cal-day > .cal-chips .cal-chip'],
  ] as const) {
    await openCalendar(app, browser, view);
    await expect(browser.locator(selector).first()).toBeVisible();
    await tabTo(browser, selector);
    const ring = await focusRing(browser);
    expect(ring, `${view} ${JSON.stringify(ring)}`).toEqual({ style: "solid", width: 2, clipped: 0 });
  }
});
