import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import {
  updatesAsk,
  updatesAskId,
  updatesDeal,
  updatesFilings,
  updatesPreferences,
  updatesStates,
} from "../fixtures/updates-spatial.ts";
import { isPhone, settled, spatialTest, stubJson } from "./spatial.ts";

// The owner's rule for Updates (2026-12-04), as for Home, the Deals board and a deal's tabs: on a computer the page
// never scrolls, however full the list and whatever is open. One day-grouped list sits beside the docked pane, under
// one band, and the list scrolls itself. Below 1024px the page scrolls and every control is a touch target.
const test = spatialTest();
type App = {
  open(path: string): Promise<void>;
  baseUrl?: string | undefined;
};
type State = keyof typeof updatesStates;

const updatesPath = "/updates?mode=live";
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

async function stubUpdates(app: App, browser: Browser, state: State) {
  const { feed, changes } = updatesStates[state];
  await stubJson(app, browser, /\/api\/engine\/updates(\?.*)?$/, feed);
  await stubJson(app, browser, /\/api\/engine\/updates\/changes(\?.*)?$/, changes);
  await stubJson(app, browser, /\/api\/engine\/preferences$/, updatesPreferences);
  await stubJson(app, browser, new RegExp(`/api/engine/deals/${updatesDeal.deal_id}$`), updatesDeal);
  await stubJson(app, browser, `/api/engine/home/cards/partner_ask:${updatesAskId}`, updatesAsk);
  await browser.route(/\/api\/engine\/updates\/filings\?/, (route) =>
    route.fulfill({ json: updatesFilings(new URL(route.request.url).searchParams.get("day") ?? "") }),
  );
}

/** Both reads refuse, as when the engine is down: the list offers Retry and Activity says it is unavailable. */
async function stubOutage(app: App, browser: Browser) {
  await stubUpdates(app, browser, "full");
  const unavailable = { status: 503, json: { error: "unavailable" } } as const;
  await browser.route(/\/api\/engine\/updates(\?.*)?$/, (route) => route.fulfill(unavailable));
  await browser.route(/\/api\/engine\/updates\/changes(\?.*)?$/, (route) => route.fulfill(unavailable));
}

async function openUpdates(app: App, browser: Browser, ready = "#feedList .update-row") {
  await app.open(updatesPath);
  await expect(browser.locator(ready).first()).toBeVisible();
  await settled(browser);
}

/** Selects a row, which opens it in the pane: docked on a computer, a sheet on a phone. */
async function openRow(browser: Browser, row: string) {
  await browser.locator(`#feedList ${row} .row-toggle`).first().click();
  await expect(browser.locator("#updatePane[open]")).toBeVisible();
  await settled(browser);
}

/** Opens the pane's record beside the list from the keyboard, as its action bar offers. */
async function openRecord(browser: Browser) {
  await browser.locator("#updatePaneActions [data-open-beside]").focus();
  await browser.keyboard.press("Enter");
  await expect(browser.locator("#updateRecord[open]")).toBeVisible();
  await settled(browser);
}

/** Opens the partner's ask as its record, then its step form, whose save is the record's primary action. */
async function openAskForm(browser: Browser) {
  await openRow(browser, `[data-row="${updatesAskId}"]`);
  await openRecord(browser);
  await browser.locator("#updateRecord .update-panel-actions .btn").last().click();
  await expect(browser.locator('#updateRecord form button[type="submit"]')).toBeVisible();
  await settled(browser);
}

for (const state of ["empty", "sparse", "full"] as const)
  test(`Updates fills a computer screen without scrolling when ${state}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await stubUpdates(app, browser, state);
    for (const viewport of computerSizes) {
      await browser.setViewport(viewport);
      await openUpdates(app, browser, state === "empty" ? "#feedState[data-state='empty']" : "#feedList .update-row");
      const fit = await updatesFit(browser);
      const report = `${state} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
      expectFits(fit, report);
      // A full list scrolls inside itself; a short one fits.
      expect(fit.listScrolls, report).toEqual(state === "full" ? [true] : state === "sparse" ? [false] : []);
      // A wide screen opens the first row in the pane on arrival, docked beside the list.
      if (state !== "empty" && viewport.width >= 1280)
        expect(fit.pane, report).toEqual({ inside: true, joined: true, width: 400 });
    }
  });

test("Updates keeps an opened update, its record and the step form inside a computer screen", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubUpdates(app, browser, "full");
  for (const viewport of computerSizes) {
    await browser.setViewport(viewport);
    await openUpdates(app, browser);
    await openRow(browser, "[data-source-kind='home_update']");
    const pane = await updatesFit(browser);
    await openRecord(browser);
    const record = await updatesFit(browser);
    await openUpdates(app, browser);
    await openAskForm(browser);
    const form = await updatesFit(browser);
    const report = (name: string, fit: Fit) => `${name} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
    expectFits(pane, report("pane", pane));
    expect(pane.pane, report("pane", pane)).toEqual({ inside: true, joined: true, width: 400 });
    for (const [name, fit] of Object.entries({ record, form })) {
      expectFits(fit, report(name, fit));
      // The record takes the pane's exact place; the list and the band stay where they were.
      expect(fit.record, report(name, fit)).toEqual({ inside: true, joined: true, width: 400 });
      expect(fit.list, report(name, fit)).toEqual(pane.list);
      expect(fit.band, report(name, fit)).toEqual(pane.band);
    }
  }
});

test("Updates keeps the filings day and an outage inside a computer screen", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubUpdates(app, browser, "full");
  await browser.setViewport({ width: 1024, height: 768 });
  await openUpdates(app, browser);
  await browser.locator('#updatesTabs [data-updates-tab="filings"]').click();
  await expect(browser.locator('#feedList .update-row[data-source-kind="filing"]').first()).toBeVisible();
  await browser.locator("#updatesFilter").click();
  await expect(browser.locator("#filingDay")).toBeVisible();
  await settled(browser);
  const filings = await updatesFit(browser);
  expectFits(filings, `filings ${JSON.stringify(filings)}`);
  expect(filings.popover, `filings ${JSON.stringify(filings)}`).toBe(true);
  await browser.keyboard.press("Escape");

  await stubOutage(app, browser);
  await openUpdates(app, browser, "#feedState[data-state='unavailable']");
  const outage = await updatesFit(browser);
  expectFits(outage, `outage ${JSON.stringify(outage)}`);
  await expect(browser.locator("#retryRead")).toHaveText("Retry");
  await browser.locator('#updatesViews [data-updates-view="activity"]').click();
  await expect(browser.locator("#activityState:not([hidden])")).toBeVisible();
  await settled(browser);
  const activity = await updatesFit(browser);
  expectFits(activity, `activity outage ${JSON.stringify(activity)}`);
});

const computerLists = [
  ["#feedList", "all"],
  ["#activityList", "activity"],
] as const;

test("Updates keeps each control reached backwards from the keyboard clear of the pinned day heading", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubUpdates(app, browser, "full");
  await browser.setViewport({ width: 1280, height: 720 });
  await openUpdates(app, browser);
  for (const [list, view] of computerLists) {
    await browser.locator(`#updatesViews [data-updates-view="${view}"]`).click();
    await expect(browser.locator(`${list} .update-row`).first()).toBeVisible();
    await settled(browser);
    // A reader at the end of a full list walks back up it with Shift+Tab.
    const stops = await browser.evaluate((selector) => {
      const own = document.querySelector<HTMLElement>(selector);
      const controls = [
        ...(own?.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, summary") ?? []),
      ].filter((node) => node.checkVisibility());
      if (own) own.scrollTop = own.scrollHeight;
      controls.at(-1)?.focus();
      return controls.length;
    }, list);
    expect(stops, `${list} controls`).toBeGreaterThan(10);
    const covered: string[] = [];
    for (let press = 1; press < stops; press++) {
      await browser.keyboard.press("Shift+Tab");
      const stop = await browser.evaluate(async (selector) => {
        const own = document.querySelector<HTMLElement>(selector);
        const node = document.activeElement;
        if (!own || !(node instanceof HTMLElement) || !own.contains(node)) return `left the list for ${node?.tagName}`;
        for (let still = 0, last = own.scrollTop, frames = 0; still < 3 && frames < 120; frames++) {
          await new Promise(requestAnimationFrame);
          still = own.scrollTop === last ? still + 1 : 0;
          last = own.scrollTop;
        }
        // A row's ring is drawn on the row itself, around its whole two lines.
        const ringed = node.closest(".v2-row") ?? node;
        const box = ringed.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        // A pinned heading paints over the rows.
        const under = [...own.querySelectorAll(".day-head")]
          .map((head) => head.getBoundingClientRect())
          .find((head) => head.top < box.bottom && head.bottom > box.top + 0.5);
        if (hit && ringed.contains(hit) && !under) return null;
        const name = (node.textContent?.trim() || node.getAttribute("aria-label") || node.tagName).slice(0, 30);
        return `"${name}" ring top ${box.top.toFixed(1)}, heading bottom ${under ? under.bottom.toFixed(1) : "none"}, centre hits ${hit?.className}`;
      }, list);
      if (stop) covered.push(stop);
    }
    expect(covered, `${list} controls under the pinned day heading`).toEqual([]);
  }
});

for (const [theme, assist] of [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const)
  test(`Updates holds WCAG AA contrast and clear focus in ${theme} with Color Assist ${assist}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    const phone = await isPhone(browser);
    if (!phone) await browser.setViewport({ width: 1280, height: 720 });
    const paint = () =>
      browser.evaluate(
        ([theme, assist]) => {
          document.documentElement.dataset.theme = theme;
          document.documentElement.dataset.colorAssist = assist;
          return null;
        },
        [theme, assist] as const,
      );
    await stubUpdates(app, browser, "full");
    await openUpdates(app, browser);
    await paint();
    // Unread and a scope chosen, so a chosen view and a chosen scope are measured.
    await browser.locator('#updatesViews [data-updates-view="needs"]').click();
    await browser.locator('#updatesTabs [data-updates-tab="partner"]').click();
    await browser.locator('#updatesTabs [data-updates-tab="all"]').click();
    await expect(browser.locator('#updatesViews [data-updates-view="needs"][aria-pressed="true"]')).toBeVisible();
    await expect(browser.locator("#feedList .update-row").first()).toBeVisible();
    await settled(browser);
    const states: Record<string, Contrast> = { list: await updatesContrast(browser) };
    // Past the rail, the header and the band to the first rows.
    states.focus = await focusWalk(browser, 50);
    await browser.locator('#updatesViews [data-updates-view="all"]').click();
    await openAskForm(browser);
    states["step form"] = await updatesContrast(browser);
    states["form focus"] = await focusWalk(browser, 6, "here");
    await openUpdates(app, browser);
    await paint();
    await browser.locator('#updatesTabs [data-updates-tab="filings"]').click();
    await expect(browser.locator('#feedList .update-row[data-source-kind="filing"]').first()).toBeVisible();
    await browser.locator("#updatesFilter").click();
    await expect(browser.locator("#filingDay")).toBeVisible();
    await settled(browser);
    states.filings = await updatesContrast(browser);
    await browser.keyboard.press("Escape");

    await stubOutage(app, browser);
    await openUpdates(app, browser, "#feedState[data-state='unavailable']");
    await paint();
    await browser.locator('#updatesViews [data-updates-view="activity"]').click();
    await expect(browser.locator("#activityState:not([hidden])")).toBeVisible();
    await settled(browser);
    states.outage = await updatesContrast(browser);
    states["outage focus"] = await focusWalk(browser, 40);

    for (const [state, { text, edges, placeholders, focus }] of Object.entries(states)) {
      expect(text, `text under 4.5:1 in the ${state}`).toEqual([]);
      expect(edges, `missing or faint edges in the ${state}`).toEqual([]);
      expect(placeholders, `placeholders under 4.5:1 in the ${state}`).toEqual([]);
      expect(focus, `focus rings missing, faint or clipped in the ${state}`).toEqual([]);
    }
    const measured = new Set(Object.values(states).flatMap(({ measured }) => measured));
    // Nothing above passes by measuring nothing: each kind of control was found and checked.
    for (const kind of [
      "chosen view",
      "chosen scope",
      "textarea",
      "input",
      "placeholder",
      "focus: view",
      "focus: band",
      "focus: row",
      "focus: textarea",
      "focus: retry",
    ])
      expect([...measured], `${kind} was measured`).toContain(kind);
  });

test("Updates reads top to bottom on a phone, a small tablet and a turned phone with touch-size controls", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (!(await isPhone(browser))) return;
  await stubUpdates(app, browser, "full");
  for (const viewport of touchSizes) {
    await browser.setViewport(viewport);
    await openUpdates(app, browser);
    const report = `${viewport.width}x${viewport.height}`;
    // A small window with a mouse keeps the views on one line and nothing past the edge.
    const mouse = await touchFit(browser);
    expect([mouse.sideways, mouse.viewRows, mouse.scopeRows, mouse.spills, mouse.squeezed], `${report} mouse`).toEqual([
      0,
      1,
      1,
      [],
      [],
    ]);
    // The suite's browser has a mouse, so the page's touch rules are switched on as a touch screen would.
    expect(await coarsePointer(browser), "touch rules found in the Updates stylesheet").toBeGreaterThan(0);
    await settled(browser);
    const page = await touchFit(browser);
    expect(page.sideways, `${report} ${JSON.stringify(page)}`).toBeLessThanOrEqual(0);
    expect(page.spills, report).toEqual([]);
    expect(page.squeezed, report).toEqual([]);
    expect(page.viewRows, report).toBe(1);
    expect(page.scopeRows, report).toBe(1);
    expect(page.small, report).toEqual([]);
    expect(page.measured, report).toEqual(expect.arrayContaining(["view", "band", "row"]));
    expect(page.unreachable, report).toEqual([]);
    expect(page.rows, report).toBeGreaterThanOrEqual(4);

    await openAskForm(browser);
    const form = await touchFit(browser);
    expect(form.sideways, `${report} form`).toBeLessThanOrEqual(0);
    expect(form.spills, `${report} form`).toEqual([]);
    expect(form.small, `${report} form`).toEqual([]);
    expect(form.measured, `${report} form`).toEqual(expect.arrayContaining(["record", "field", "save"]));
  }
});

type Fit = Awaited<ReturnType<typeof updatesFit>>;
/** The sheet against the window: its band, list, pane and record, unrounded where it matters. */
function updatesFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const shell = document.getElementById("main");
    const box = shell?.getBoundingClientRect();
    const round = (rect: DOMRect | undefined) =>
      rect ? [rect.x, rect.y, rect.width, rect.height].map(Math.round) : null;
    const panel = [...document.querySelectorAll<HTMLElement>("#main > .updates-panel")].find((node) =>
      node.checkVisibility(),
    );
    const panelBox = panel?.getBoundingClientRect();
    const lists = [...(panel?.querySelectorAll<HTMLElement>(".update-list") ?? [])].filter(
      (list) => list.checkVisibility() && list.querySelector(".update-row"),
    );
    // A docked pane or record sits inside the sheet, its left edge on the list's right edge.
    const docked = (node: HTMLElement | null) => {
      const own = node?.getBoundingClientRect();
      return own && box && panelBox
        ? {
            inside: own.right <= box.right + 0.5 && own.bottom <= box.bottom + 0.5 && own.top >= box.top - 0.5,
            joined: Math.abs(own.left - panelBox.right) <= 0.5,
            width: Math.round(own.width),
          }
        : null;
    };
    const band = [...document.querySelectorAll(".updates-band :is(button, input, select)")].filter((node) =>
      node.checkVisibility(),
    );
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: slot ? slot.scrollHeight - slot.clientHeight : Number.POSITIVE_INFINITY,
      regionSideways: slot ? slot.scrollWidth - slot.clientWidth : Number.POSITIVE_INFINITY,
      surfaceBottom: box ? box.bottom - innerHeight : Number.POSITIVE_INFINITY,
      viewRows: new Set(
        [...document.querySelectorAll("#updatesViews .v2-tab")]
          .filter((tab) => tab.checkVisibility())
          .map((tab) => Math.round(tab.getBoundingClientRect().top)),
      ).size,
      // The scope strip stays one line, scrolling sideways when it is longer than the band.
      scopeRows: new Set(
        [...document.querySelectorAll("#updatesTabs .v2-segment")]
          .filter((segment) => segment.checkVisibility())
          .map((segment) => Math.round(segment.getBoundingClientRect().top)),
      ).size,
      // One band row: every visible control shares its centre line.
      bandRows: new Set(
        band.map((node) => {
          const own = node.getBoundingClientRect();
          return Math.round((own.top + own.bottom) / 2);
        }),
      ).size,
      band: round(document.querySelector(".updates-band")?.getBoundingClientRect()),
      list: round(panelBox),
      spill: panelBox && box ? panelBox.bottom - box.bottom : Number.POSITIVE_INFINITY,
      // Each list scrolls itself.
      lists: lists.map((list) => getComputedStyle(list).overflowY),
      listScrolls: lists.map((list) => list.scrollHeight > list.clientHeight + 1),
      pane: docked(document.querySelector<HTMLElement>("#updatePane[open]")),
      record: docked(document.querySelector<HTMLElement>("#updateRecord[open]:not(:modal)")),
      popover: Boolean(document.querySelector("#updatesFilterPanel:popover-open")),
      gradients: [...(shell?.querySelectorAll("*") ?? [])]
        .filter((node) => /gradient/.test(getComputedStyle(node).backgroundImage))
        .map((node) => node.className),
      // A row's title ends a long update in an ellipsis by design; the pane shows it whole.
      clipped: [
        ...document.querySelectorAll(
          ".updates-band button, #updatesViews button, #main :is(button, h2, h3, .day-head)",
        ),
      ]
        .filter(
          (node) =>
            node.checkVisibility() &&
            !node.closest(".row-heading, .sr-only") &&
            node.clientWidth > 1 &&
            node.scrollWidth > node.clientWidth + 1,
        )
        .map((node) => node.textContent?.trim()),
    };
  });
}

function expectFits(fit: Fit, report: string) {
  expect(fit.page, report).toBeLessThanOrEqual(0);
  expect(fit.sideways, report).toBeLessThanOrEqual(0);
  expect(fit.region, report).toBeLessThanOrEqual(0);
  expect(fit.regionSideways, report).toBeLessThanOrEqual(0);
  expect(fit.surfaceBottom, report).toBeLessThanOrEqual(0);
  expect(fit.spill, report).toBeLessThanOrEqual(0.5);
  expect(fit.viewRows, report).toBe(1);
  expect(fit.scopeRows, report).toBeLessThanOrEqual(1);
  expect(fit.bandRows, report).toBeLessThanOrEqual(1);
  for (const list of fit.lists) expect(list, report).toBe("auto");
  expect(fit.gradients, report).toEqual([]);
  expect(fit.clipped, report).toEqual([]);
}

type Contrast = { text: string[]; edges: string[]; placeholders: string[]; focus: string[]; measured: string[] };

/** Text against what is behind it; every field's and bordered control's edge, chosen states and placeholders. */
function updatesContrast(browser: Browser) {
  return browser.evaluate((): Contrast => {
    const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    const channels = (color: string) => {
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
    const roots = [
      ...document.querySelectorAll("#main, #updatesViews, .updates-band, #updatesFilterPanel:popover-open"),
    ].filter((root) => root.checkVisibility());
    const all = (selector: string) =>
      roots.flatMap((root) => [...root.querySelectorAll(selector)]).filter((node) => node.checkVisibility());
    const text = all("*")
      .filter(
        (node) =>
          !node.closest(".sr-only, [aria-hidden='true']") &&
          [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()),
      )
      .map((node) => ({ node, value: ratio(channels(getComputedStyle(node).color), backdrop(node)) }))
      .filter(({ value }) => value < 4.5)
      .map(({ node, value }) => `${node.textContent?.trim().slice(0, 40)} ${value.toFixed(2)}`);

    const measured: string[] = [];
    const edges: string[] = [];
    const label = (node: Element) => `"${node.textContent?.trim().slice(0, 24) || node.getAttribute("aria-label")}"`;
    // A field always draws its edge, and every edge a control paints holds 3:1 against what is behind it; a v2 button
    // is told apart by its fill and its label, whose contrast the text check above already reads.
    for (const node of all("button, input, textarea, select")) {
      const style = getComputedStyle(node);
      const field = node.matches("input, textarea, select");
      if (field) measured.push(node.matches("textarea") ? "textarea" : "input");
      const ground = backdrop(node.parentElement);
      for (const side of ["top", "right", "bottom", "left"]) {
        const width = Number.parseFloat(style.getPropertyValue(`border-${side}-width`));
        const line = style.getPropertyValue(`border-${side}-style`);
        const painted = width > 0 && line !== "none";
        const value = ratio(channels(style.getPropertyValue(`border-${side}-color`)), ground);
        if ((field && !painted) || (painted && value < 3))
          edges.push(`${node.tagName} ${label(node)} ${side} ${line} ${width} ${value.toFixed(2)}`);
      }
    }
    // A chosen view or scope is drawn with an inset ring on its fill, never an outline, so it never reads as focus.
    for (const node of all("#updatesViews [aria-pressed='true'], #updatesTabs [aria-pressed='true']")) {
      const kind = node.closest("#updatesViews") ? "chosen view" : "chosen scope";
      measured.push(kind);
      const style = getComputedStyle(node);
      const ring = style.boxShadow.match(/(rgba?|oklab|oklch|color)\([^)]*\)/)?.[0] ?? "transparent";
      const value = ratio(channels(ring), backdrop(node));
      if (value < 3) edges.push(`${kind} ${label(node)} ring ${value.toFixed(2)}`);
      if (node !== document.activeElement && style.outlineStyle !== "none")
        edges.push(`${kind} ${label(node)} drawn with an outline`);
    }
    const placeholders = all("input:not([type='date']), textarea").flatMap((field) => {
      measured.push("placeholder");
      const style = getComputedStyle(field, "::placeholder");
      const value = ratio(channels(style.color), backdrop(field));
      return value < 4.5 || style.opacity !== "1"
        ? [`${field.tagName} ${value.toFixed(2)} opacity ${style.opacity}`]
        : [];
    });
    return { text: [...new Set(text)], edges, placeholders, focus: [], measured };
  });
}

/**
 * Tabs through the page from the keyboard and checks each control it lands on in Updates: the ring shows, holds 3:1
 * against the fill beside it, and no scrolling or clipping ancestor cuts it off.
 */
async function focusWalk(browser: Browser, presses: number, from: "top" | "here" = "top"): Promise<Contrast> {
  const focus: string[] = [];
  const measured = new Set<string>();
  // A removed marker leaves the keyboard's starting point at the top of the page.
  if (from === "top")
    await browser.evaluate(() => {
      const marker = document.createElement("span");
      marker.tabIndex = -1;
      document.body.prepend(marker);
      marker.focus();
      marker.remove();
      return null;
    });
  for (let press = from === "top" ? 0 : -1; press < presses; press++) {
    if (press >= 0) await browser.keyboard.press("Tab");
    const ring = await browser.evaluate(async () => {
      const node = document.activeElement;
      if (!(node instanceof HTMLElement) || !node.closest("#main, #updatesViews, .updates-band, #appStatusLine"))
        return null;
      // Focus scrolls its bars and lists smoothly; the ring is read once every scroller has stopped.
      const scrollers: Element[] = [];
      for (let parent = node.parentElement; parent; parent = parent.parentElement) scrollers.push(parent);
      const positions = () => scrollers.map((parent) => `${parent.scrollLeft},${parent.scrollTop}`).join(" ");
      for (let still = 0, last = positions(), frames = 0; still < 3 && frames < 120; frames++) {
        await new Promise(requestAnimationFrame);
        const now = positions();
        still = now === last ? still + 1 : 0;
        last = now;
      }
      // A row's ring is its own box shadow, which fades in on the row rather than on the focused toggle.
      const host = node.matches(".row-toggle") ? node.closest(".v2-row") : null;
      for (const animation of [...node.getAnimations(), ...(host?.getAnimations() ?? [])]) animation.finish();
      const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      const channels = (color: string) => {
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
      const backdrop = (el: Element | null): number[] => {
        if (!el) return channels(getComputedStyle(document.body).backgroundColor);
        const own = channels(getComputedStyle(el).backgroundColor);
        return (own[3] ?? 0) >= 1 ? own : over(own, backdrop(el.parentElement));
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
      // A row draws its ring as an inset line on the whole row; every other control draws an outline.
      const row = node.matches(".row-toggle") ? node.closest<HTMLElement>(".v2-row") : null;
      const style = getComputedStyle(node);
      const inset = row ? getComputedStyle(row).boxShadow.match(/(rgba?|oklab|oklch|color)\([^)]*\)/)?.[0] : null;
      const reach = row ? 0 : Number.parseFloat(style.outlineOffset) + Number.parseFloat(style.outlineWidth);
      const ringed = row ?? node;
      const box = ringed.getBoundingClientRect();
      const outer = {
        top: box.top - reach,
        right: box.right + reach,
        bottom: box.bottom + reach,
        left: box.left - reach,
      };
      const clippedBy: string[] = [];
      for (let parent = ringed.parentElement; parent; parent = parent.parentElement) {
        const own = getComputedStyle(parent);
        if (own.overflowX === "visible" && own.overflowY === "visible") continue;
        const edge = parent.getBoundingClientRect();
        const inner = {
          top: edge.top + parent.clientTop,
          left: edge.left + parent.clientLeft,
          bottom: edge.top + parent.clientTop + parent.clientHeight,
          right: edge.left + parent.clientLeft + parent.clientWidth,
        };
        if (
          outer.top < inner.top - 0.5 ||
          outer.left < inner.left - 0.5 ||
          outer.bottom > inner.bottom + 0.5 ||
          outer.right > inner.right + 0.5
        )
          clippedBy.push(parent.id || parent.className || parent.tagName);
      }
      const kind = node.matches("#retryRead, #retryActivity")
        ? "retry"
        : node.closest("#updatesViews")
          ? "view"
          : node.closest(".updates-band")
            ? "band"
            : row
              ? "row"
              : node.matches("textarea")
                ? "textarea"
                : node.tagName.toLowerCase();
      return {
        kind,
        name: (node.textContent?.trim() || node.getAttribute("aria-label") || node.tagName).slice(0, 30),
        // A date field holds focus in its inner parts and calendar button, so a field shows its ring while it holds focus.
        visible: node.matches(":focus-visible, :is(input, textarea, select):focus-within"),
        line: row ? (inset ? "inset" : "none") : style.outlineStyle,
        width: row ? 2 : Number.parseFloat(style.outlineWidth),
        // A ring drawn inside the control sits on the control's own fill; one outside it, on what is behind.
        value: row
          ? ratio(channels(inset ?? "transparent"), backdrop(row))
          : ratio(channels(style.outlineColor), backdrop(reach < 0 ? node : node.parentElement)),
        clippedBy,
      };
    });
    if (!ring) continue;
    measured.add(`focus: ${ring.kind}`);
    if (!ring.visible || ring.line === "none" || ring.width < 2 || ring.value < 3 || ring.clippedBy.length)
      focus.push(`${ring.kind} "${ring.name}" ${JSON.stringify(ring)}`);
  }
  return { text: [], edges: [], placeholders: [], focus: [...new Set(focus)], measured: [...measured] };
}

/**
 * Turns on the stylesheets' touch-screen rules as a coarse pointer without hover would, and returns how many
 * Updates rules it turned on, so a rename can never leave the touch checks measuring the mouse layout.
 */
function coarsePointer(browser: Browser) {
  return browser.evaluate(() => {
    let updates = 0;
    const flip = (text: string) =>
      text
        .replace(/\(\s*pointer\s*:\s*coarse\s*\)/g, "(min-width: 0px)")
        .replace(/\(\s*hover\s*:\s*none\s*\)/g, "(min-width: 0px)")
        .replace(/\(\s*pointer\s*:\s*fine\s*\)/g, "(max-width: 0px)")
        .replace(/\(\s*hover\s*:\s*hover\s*\)/g, "(max-width: 0px)");
    // Chrome does not recompute root tokens when a media rule changes, so a token a pointer rule sets on the root
    // is written on the root directly: the rule's own value when it now applies, the unconditional one when not.
    const base = new Map<string, string>();
    const root = new Map<string, string | null>();
    const walk = (rules: CSSRuleList, sheet: CSSStyleSheet, media: string | null) => {
      for (const rule of rules) {
        if (rule instanceof CSSStyleRule && rule.selectorText === ":root") {
          for (const name of rule.style)
            if (name.startsWith("--")) {
              const value = rule.style.getPropertyValue(name);
              if (media === null) base.set(name, value);
              else if (matchMedia(media).matches) root.set(name, value);
              else if (!root.get(name)) root.set(name, null);
            }
        }
        if (rule instanceof CSSMediaRule) {
          const next = flip(rule.media.mediaText);
          if (next !== rule.media.mediaText) {
            rule.media.mediaText = next;
            if (sheet.href?.endsWith("/css/notifications.css") && /min-width: 0px/.test(next)) updates++;
            walk(rule.cssRules, sheet, next);
            continue;
          }
        }
        if (rule instanceof CSSGroupingRule) walk(rule.cssRules, sheet, media);
      }
    };
    for (const sheet of document.styleSheets) {
      try {
        walk(sheet.cssRules, sheet, null);
      } catch {
        // Cross-origin font sheets refuse cssRules.
      }
    }
    for (const [name, value] of root) document.documentElement.style.setProperty(name, value ?? base.get(name) ?? "");
    return updates;
  });
}

/** Sideways spill, controls under 44px either way, and rows the pinned bars would hide once scrolled to. */
function touchFit(browser: Browser) {
  return browser.evaluate(() => {
    const roots = [...document.querySelectorAll<HTMLElement>("#main, #updatesViews, .updates-band")].filter((root) =>
      root.checkVisibility(),
    );
    // The topmost open sheet is the one under the middle of the screen.
    const modal =
      document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest<HTMLElement>("dialog:modal") ?? null;
    const scope = modal ? [modal] : roots;
    const all = (selector: string) =>
      scope
        .flatMap((root) => [...root.querySelectorAll<HTMLElement>(selector)])
        .filter((node) => node.checkVisibility());
    // A box past the window's edge spills unless a sideways scroller holds it.
    const scrolledSideways = (node: Element) => {
      for (let parent = node.parentElement; parent; parent = parent.parentElement)
        if (/auto|scroll/.test(getComputedStyle(parent).overflowX)) return true;
      return false;
    };
    const spills = all("*")
      .filter((node) => {
        const box = node.getBoundingClientRect();
        return box.width > 1 && (box.right > innerWidth + 0.5 || box.left < -0.5) && !scrolledSideways(node);
      })
      .map((node) => `${node.tagName}.${node.className} ${Math.round(node.getBoundingClientRect().right)}`);
    const kind = (node: Element) =>
      node.closest("#updatesViews")
        ? "view"
        : node.closest(".updates-band")
          ? "band"
          : node.closest("#updateRecord")
            ? node.matches("input, textarea")
              ? "field"
              : node.matches("button[type='submit']")
                ? "save"
                : "record"
            : node.matches(".row-toggle")
              ? "row"
              : node.matches("a")
                ? "link"
                : node.matches("#feedMore, #activityMore")
                  ? "more"
                  : node.tagName.toLowerCase();
    // A row's toggle covers its whole two-line row, which is the target a finger meets.
    const target = (node: HTMLElement) => (node.matches(".row-toggle") ? (node.closest(".v2-row") ?? node) : node);
    const controls = all("button, a[href], input, select, textarea, summary").filter(
      (node) => !node.closest(".sr-only") && node.getBoundingClientRect().width > 1,
    );
    const small = controls
      .filter((node) => {
        const box = target(node).getBoundingClientRect();
        return box.width < 44 - 0.5 || box.height < 44 - 0.5;
      })
      .map((node) => {
        const box = target(node).getBoundingClientRect();
        return `${kind(node)} "${(node.textContent?.trim() || node.getAttribute("aria-label") || "").slice(0, 24)}" ${box.width.toFixed(1)}x${box.height.toFixed(1)}`;
      });
    // The first, middle and last row of each list can be scrolled to and seen, clear of the pinned top and bottom bars.
    const rows = modal ? [] : all(".update-list > .update-row[data-row]");
    const picks = [...document.querySelectorAll(".update-list")].flatMap((list) => {
      const own = rows.filter((row) => row.parentElement === list);
      return [own[0], own[Math.floor(own.length / 2)], own.at(-1)].filter((row): row is HTMLElement => Boolean(row));
    });
    const unreachable = picks
      .filter((row) => {
        row.scrollIntoView({ block: "center" });
        const toggle = row.querySelector(".row-toggle")?.getBoundingClientRect();
        if (!toggle) return true;
        const hit = document.elementFromPoint(
          toggle.left + Math.min(20, toggle.width / 2),
          toggle.top + toggle.height / 2,
        );
        return !hit || !row.contains(hit);
      })
      .map((row) => row.dataset.row ?? row.textContent?.trim() ?? "row");
    scrollTo(0, 0);
    return {
      sideways: document.documentElement.scrollWidth - innerWidth,
      viewRows: new Set(
        [...document.querySelectorAll("#updatesViews .v2-tab")]
          .filter((tab) => tab.checkVisibility())
          .map((tab) => Math.round(tab.getBoundingClientRect().top)),
      ).size,
      // The scope strip stays one line, scrolling sideways when it is longer than the band.
      scopeRows: new Set(
        [...document.querySelectorAll("#updatesTabs .v2-segment")]
          .filter((segment) => segment.checkVisibility())
          .map((segment) => Math.round(segment.getBoundingClientRect().top)),
      ).size,
      spills,
      // A squeezed scope or view would paint its words over its neighbour's.
      squeezed: all("#updatesTabs .v2-segment, #updatesViews .v2-tab")
        .filter((node) => node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim()),
      small,
      measured: [...new Set(controls.map(kind))],
      unreachable,
      rows: rows.length,
    };
  });
}
