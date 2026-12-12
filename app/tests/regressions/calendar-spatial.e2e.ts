import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import { calendarDates, calendarMeetings } from "../fixtures/calendar-spatial.ts";
import { isPhone, settled, spatialTest, stubJson } from "./spatial.ts";

const test = spatialTest();
type App = { open(path: string): Promise<void>; baseUrl?: string | undefined };
type View = "month" | "week" | "list";
const views: View[] = ["month", "week", "list"];
const calendarPath = (view: View) => `/calendar?mode=live&view=${view}&d=2026-12-03`;
const computerSizes = [
  { width: 1024, height: 768 },
  { width: 1280, height: 640 },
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
}

const firstItem = (view: View) =>
  view === "list" ? "#calAgenda .cal-agenda-row" : '#calGrid[aria-busy="false"] .cal-day-open';

async function openCalendar(app: App, browser: Browser, view: View) {
  await app.open(calendarPath(view));
  await expect(browser.locator(firstItem(view)).first()).toBeVisible();
  await settled(browser);
}

/** Opens today's busy day: in the docked pane on a computer, in the sheet on a touch screen. */
async function openDay(browser: Browser, view: View) {
  await browser
    .locator(
      view === "list"
        ? '#calAgenda .cal-agenda-row[data-day="2026-12-03"]'
        : '#calGrid .cal-day-open[data-select-day="2026-12-03"]',
    )
    .first()
    .click();
  await expect(browser.locator("#dayPanel")).toBeVisible();
  await settled(browser);
}

type CalendarFit = Awaited<ReturnType<typeof calendarFit>>;
function calendarFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const layout = document.querySelector(".cal-layout")?.getBoundingClientRect();
    const rect = (node: Element | null | undefined) => {
      const box = node?.getBoundingClientRect();
      return box ? [box.x, box.y, box.width, box.height].map(Math.round) : null;
    };
    const band = document.querySelector(".cal-band");
    const centres = [...(band?.children ?? [])]
      .filter((node) => node.checkVisibility())
      .map((node) => {
        const box = node.getBoundingClientRect();
        return box.top + box.height / 2;
      });
    const pane = document.getElementById("dayPanel");
    const paneBox = pane?.getBoundingClientRect();
    const host = document.getElementById("calPaneHost");
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: slot ? slot.scrollHeight - slot.clientHeight : 0,
      layoutBottom: layout ? layout.bottom - innerHeight : Number.POSITIVE_INFINITY,
      band: rect(band),
      viewSwitch: rect(document.getElementById("calViewSwitch")),
      // One row: every piece of the band shares its centre line.
      bandRows: centres.length ? Math.max(...centres) - Math.min(...centres) : 0,
      pane:
        pane && paneBox && layout && host
          ? {
              modal: pane.matches(":modal"),
              corner: Math.max(Math.abs(layout.right - paneBox.right), Math.abs(layout.bottom - paneBox.bottom)),
              seam: Number.parseFloat(getComputedStyle(host).borderInlineStartWidth),
              width: host.getBoundingClientRect().width,
            }
          : null,
      board: rect(document.querySelector(".cal-board")),
      clipped: [...document.querySelectorAll("#main :is(button, h2, h3, .cal-count, .cal-more)")]
        .filter((node) => node.checkVisibility() && node.clientWidth > 1 && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim().slice(0, 40)),
    };
  });
}

function expectCalendarFits(fit: CalendarFit, report: string) {
  expect(fit.page, report).toBeLessThanOrEqual(1);
  expect(fit.sideways, report).toBeLessThanOrEqual(0);
  expect(fit.region, report).toBeLessThanOrEqual(1);
  expect(fit.layoutBottom, report).toBeLessThanOrEqual(0);
  expect(fit.bandRows, report).toBeLessThanOrEqual(2);
  expect(fit.clipped, report).toEqual([]);
}

test("B8 Calendar fills a computer screen without scrolling, with a day docked beside it", {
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
      if (await browser.locator("#dayPanel").isVisible()) await browser.locator("#calPaneToggle").click();
      const rest = await calendarFit(browser);
      await openDay(browser, view);
      const open = await calendarFit(browser);
      const report = `${view} ${viewport.width}x${viewport.height}: ${JSON.stringify({ rest, open })}`;
      expectCalendarFits(rest, report);
      expectCalendarFits(open, report);
      // The band never moves or wraps when a day opens.
      expect(open.band, report).toEqual(rest.band);
      expect(open.viewSwitch, report).toEqual(rest.viewSwitch);
      expect(open.pane?.modal, report).toBe(false);
      expect(open.pane?.corner ?? Number.POSITIVE_INFINITY, report).toBeLessThanOrEqual(1.5);
      expect(open.pane?.seam ?? 0, report).toBe(1);
      expect(open.pane?.width ?? 0, report).toBe(328);
      if (viewport.width === 1440) expect(open.board?.[2] ?? 0, report).toBeGreaterThanOrEqual(840);
      // The calendar keeps the larger share beside the pane.
      expect(open.board?.[2] ?? 0, report).toBeGreaterThan(open.pane?.width ?? 0);
    }
});

function touchFit(browser: Browser) {
  return browser.evaluate(() => {
    const visible = (node: Element) => node.checkVisibility() && node.getBoundingClientRect().width > 1;
    const dialog = [...document.querySelectorAll("dialog")].find(
      (node): node is HTMLDialogElement => node instanceof HTMLDialogElement && node.matches(":modal"),
    );
    const scope = dialog ?? document.getElementById("main");
    const coarse = matchMedia("(pointer: coarse)").matches;
    // The phone layout's menu runs along the bottom; the computer layout's is a rail down the side.
    const bar = document.querySelector("#appShell")?.getBoundingClientRect();
    const floor = bar && bar.bottom >= innerHeight - 1 && bar.width > innerWidth / 2 ? bar.top : innerHeight;
    // The last day row or agenda row, scrolled into view, clears the bottom menu.
    const last = [...document.querySelectorAll("#calGrid .cal-day, #calAgenda .cal-agenda-row")].filter(visible).at(-1);
    last?.scrollIntoView({ block: "end", behavior: "instant" });
    const lastBox = last?.getBoundingClientRect();
    return {
      sideways: document.documentElement.scrollWidth - innerWidth,
      clipped: [...(scope?.querySelectorAll("button, a, h2, h3, time") ?? [])]
        .filter((node) => visible(node) && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim().slice(0, 40)),
      small: coarse
        ? [...(scope?.querySelectorAll("button, a") ?? [])]
            .filter((node) => {
              const box = node.getBoundingClientRect();
              return visible(node) && (box.height < 43.5 || box.width < 43.5);
            })
            .map((node) => node.textContent?.trim().slice(0, 40) || node.getAttribute("aria-label"))
        : [],
      reachable: Boolean(lastBox && lastBox.bottom <= floor + 1 && lastBox.height > 0),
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
      expect(rest.reachable, `${report} ${JSON.stringify(rest)}`).toBe(true);
      await browser.evaluate(() => {
        scrollTo(0, 0);
        return null;
      });
      await openDay(browser, view);
      const open = await touchFit(browser);
      expect(open.sideways, `${report} open ${JSON.stringify(open)}`).toBeLessThanOrEqual(0);
      expect(open.clipped, `${report} open ${JSON.stringify(open)}`).toEqual([]);
      expect(open.small, `${report} open ${JSON.stringify(open)}`).toEqual([]);
    }
});

/** Text against what is behind it, and the type glyphs, today's circle and the focus ring against their surface. */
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
    const visible = (node: Element) => node.checkVisibility() && node.getBoundingClientRect().width > 1;
    const pick = (selector: string) => [...document.querySelectorAll(selector)].filter(visible);
    const text = pick("#main *, #dayPanel *")
      .filter(
        (node) =>
          // Adjacent-month dates are incidental and take --fg-4 by design.
          !node.closest(".sr-only, [aria-hidden='true'], :disabled, [data-out-month='true']") &&
          [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()),
      )
      .map((node) => ({ node, value: ratio(channels(getComputedStyle(node).color), backdrop(node)) }))
      .filter(({ value }) => value < 4.5)
      .map(({ node, value }) => `${node.textContent?.trim().slice(0, 40)} ${value.toFixed(2)}`);
    const fill = (node: Element) =>
      ratio(channels(getComputedStyle(node).backgroundColor), backdrop(node.parentElement));
    const marks: (readonly [string, number])[] = [
      ...pick('.cal-day-num[data-today="true"]').map((node) => ["today mark", fill(node)] as const),
      ...pick('.cal-day[aria-selected="true"] .cal-day-num:not([data-today="true"])').map((node) => {
        const color = getComputedStyle(node).boxShadow.match(/(?:rgba?|color)\([^)]+\)/)?.[0];
        return ["chosen mark", color ? ratio(channels(color), backdrop(node)) : 0] as const;
      }),
      ...pick(".cal-glyph").map((node) => ["kind mark", fill(node)] as const),
      [
        "focus ring",
        ratio(
          channels(getComputedStyle(document.documentElement).getPropertyValue("--focus")),
          backdrop(document.querySelector(".cal-board") ?? document.body),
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
    if (!(await isPhone(browser))) await browser.setViewport({ width: 1440, height: 900 });
    const measured = new Set<string>();
    for (const view of views) {
      await openCalendar(app, browser, view);
      await browser.evaluate(
        ([theme, assist]) => {
          document.documentElement.dataset.theme = theme;
          document.documentElement.dataset.colorAssist = assist;
          return null;
        },
        [theme, assist] as const,
      );
      await settled(browser);
      for (const moment of ["rest", "open"]) {
        if (moment === "open") await openDay(browser, view);
        const result = await calendarContrast(browser);
        expect(result.text, `${view} ${moment}: text under 4.5:1`).toEqual([]);
        expect(result.marks, `${view} ${moment}: marks under 3:1`).toEqual([]);
        for (const name of result.measured) measured.add(name);
      }
      if (view === "month") {
        if (await isPhone(browser))
          await browser.locator("#dayPanel").getByRole("button", { name: "Close day" }).click();
        await browser.locator('#calGrid .cal-day-open[data-select-day="2026-12-04"]').click();
        await settled(browser);
        const chosen = await calendarContrast(browser);
        expect(chosen.measured).toContain("chosen mark");
        expect(chosen.marks, "chosen day: marks under 3:1").toEqual([]);
        expect(chosen.text, "chosen day: text under 4.5:1").toEqual([]);
      }
    }
    expect([...measured], "the marks were measured").toEqual(
      expect.arrayContaining(["today mark", "kind mark", "focus ring"]),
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
  await browser.setViewport({ width: 1024, height: 640 });
  await stubCalendar(app, browser);
  await openCalendar(app, browser, "list");
  const group = '#calAgenda .cal-agenda-group[data-day="2026-12-03"]';
  const ready = await browser.evaluate((group) => {
    const list = document.getElementById("calAgenda");
    const rows = document.querySelectorAll(`${group} .cal-agenda-row`);
    const previous = rows[2];
    const next = rows[3];
    if (!(list instanceof HTMLElement) || !(previous instanceof HTMLElement) || !(next instanceof HTMLElement))
      return false;
    next.focus({ preventScroll: true });
    list.scrollTop += previous.getBoundingClientRect().top - list.getBoundingClientRect().top + 5;
    return true;
  }, group);
  expect(ready).toBe(true);
  await browser.keyboard.press("Shift+Tab");
  const result = await browser.evaluate((group) => {
    const row = document.activeElement;
    const heading = row?.closest(".cal-agenda-group")?.querySelector(".cal-agenda-day");
    return {
      focused: row?.matches(`${group} .cal-agenda-row`) ?? false,
      clearance: row && heading ? row.getBoundingClientRect().top - heading.getBoundingClientRect().bottom : -Infinity,
    };
  }, group);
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
    return { style: style.outlineStyle, clipped: Math.round(clipped) };
  });
}

test("B8 Calendar's keyboard focus ring is whole on the first agenda row and the month's first day", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await stubCalendar(app, browser);
  for (const view of ["list", "month"] as const) {
    await openCalendar(app, browser, view);
    await tabTo(browser, view === "list" ? firstItem(view) : '#calGrid .cal-day-open[tabindex="0"]');
    const ring = await focusRing(browser);
    expect(ring, `${view} ${JSON.stringify(ring)}`).toEqual({ style: "solid", clipped: 0 });
  }
});
