import { type Browser, test as base } from "@e2e-dev/web";
import { expect, type JsonValue } from "e2e";
import { fullCharts, historicalFit, populatedCharts, sparseCharts } from "../fixtures/charts-spatial.ts";
import { focusRingContrast, isPhone, reverseTabCovers, settled, spatialTest } from "./spatial.ts";

// The shared setup reads the viewport before opening Reports.
base.beforeEach(async ({ browser }) => {
  await browser.goto("about:blank");
});

// The owner's rule for Charts (#2167): on a computer the page never scrolls, however full the board and whatever
// is open. One flush surface holds the snapshot bar, the slice strip, every chart and Historical client fit; a tile
// scrolls itself and marks rows past its frame with a fold.
const test = spatialTest();
const chartsPath = "/?view=charts&mode=live";

/**
 * Answers the board and Historical client fit from made-up data. A held board keeps the page loading until the
 * returned release lets the read fail.
 */
async function stubCharts(browser: Browser, board: JsonValue | "held") {
  const held = Promise.withResolvers<void>();
  await browser.route(/\/mcp$/, async (route) => {
    const call = JSON.parse(route.request.postData ?? "{}");
    const name = call.params?.name;
    if (name === "deal-room-board" && board === "held") {
      await held.promise;
      return route.abort();
    }
    const result = name === "deal-room-board" ? board : name === "ideal-client-profile" ? historicalFit : undefined;
    if (result === undefined) return route.fallback();
    await route.fulfill({
      json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } },
    });
  });
  return held.resolve;
}

/** Marks the first-run walkthrough seen so non-walkthrough Charts checks are not covered by its floating card. */
async function dismissWalkthrough(browser: Browser) {
  await browser.addInitScript(() => {
    const key = "doctorcre.visual-preferences";
    const preferences = JSON.parse(localStorage.getItem(key) ?? "{}");
    localStorage.setItem(key, JSON.stringify({ ...preferences, walkthroughSeen: { joe: true } }));
  });
}

const computerSizes = [
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];
const boards = [
  ["loading", "held"],
  ["sparse", sparseCharts],
  ["populated", populatedCharts],
  ["full", fullCharts],
] as const;

for (const [state, board] of boards)
  test(`Charts fills a computer screen without scrolling when ${state}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await dismissWalkthrough(browser);
    const release = await stubCharts(browser, board);
    for (const viewport of computerSizes) {
      await browser.setViewport(viewport);
      await app.open(chartsPath);
      await expect(
        browser.locator(state === "loading" ? "#chartsState" : "#chartPhase tbody tr").first(),
      ).toBeVisible();
      await settled(browser);
      const fits = { closed: await chartsFit(browser) };
      if (state !== "loading") {
        await browser.locator("#chartType [data-pick]").first().click();
        await expect(browser.locator("#chartsClear")).toBeVisible();
        await expect(browser.locator("#chartOwners button").first()).toBeVisible();
        await browser.locator(".charts-fit summary").first().click();
        await expect(browser.locator(".charts-fit table")).toBeVisible();
        await settled(browser);
        Object.assign(fits, { opened: await chartsFit(browser) });
      }
      for (const [name, fit] of Object.entries(fits)) {
        const report = `${state} ${name} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
        expect(fit.page, report).toBeLessThanOrEqual(0);
        expect(fit.sideways, report).toBeLessThanOrEqual(0);
        expect(fit.region, report).toBeLessThanOrEqual(0);
        expect(fit.regionSideways, report).toBeLessThanOrEqual(0);
        expect(fit.surfaceBottom, report).toBeLessThanOrEqual(0);
        expect(fit.gutter, report).toBeLessThanOrEqual(1);
        expect(fit.spill, report).toBeLessThanOrEqual(1);
        // The tiles and seams cover the surface: no tile overlaps another and none leaves a hole.
        expect(fit.overlaps, report).toEqual([]);
        expect(fit.holes, report).toBeLessThanOrEqual(0.02);
        expect(fit.contained, report).toEqual([]);
        expect(fit.clipped, report).toEqual([]);
        // A tile holding more than its frame shows the fold, and one that fits shows none.
        expect(fit.folds, report).toEqual(fit.scrolling);
      }
      if (state === "full")
        expect(fits.closed.scrolling.length, "the full board fills tiles past their frame").toBeGreaterThan(0);
    }
    release();
  });

test("Charts keeps Accounts text in view at desktop widths", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await dismissWalkthrough(browser);
  await stubCharts(browser, fullCharts);
  for (const viewport of computerSizes) {
    await browser.setViewport(viewport);
    await app.open(chartsPath);
    await expect(browser.locator('#chartAccounts tbody th:text-is("Demo Orthodontics")')).toBeVisible();
    await settled(browser);
    const accounts = await browser.evaluate(async () => {
      await document.fonts.ready;
      const scroll = document.querySelector("#chartAccounts .chart-scroll");
      const table = scroll?.querySelector("table");
      const column = [...(table?.querySelectorAll("thead th") ?? [])].findIndex(
        (cell) => cell.textContent === "Last review",
      );
      if (!scroll || !table || column < 0) throw new Error("Missing Accounts review column");
      const viewport = scroll.getBoundingClientRect();
      const reviews = [...table.rows]
        .slice(1)
        .map((row) => row.cells[column])
        .filter((cell) => cell !== undefined);
      const range = document.createRange();
      const clipped = [...table.querySelectorAll("th, td")].filter((cell) => {
        const content = cell.querySelector("summary") ?? cell;
        const box = cell.getBoundingClientRect();
        return [...content.childNodes].some((node) => {
          if (node.nodeType !== Node.TEXT_NODE) return false;
          range.selectNodeContents(node);
          return [...range.getClientRects()].some((line) => line.right > Math.min(box.right, viewport.right));
        });
      });
      return {
        overflow: scroll.scrollWidth - scroll.clientWidth,
        reviews: reviews.map((cell) => cell.textContent?.trim()),
        clipped: clipped.map((cell) => cell.textContent?.trim()),
      };
    });
    const report = `${viewport.width}x${viewport.height} ${JSON.stringify(accounts)}`;
    expect(
      accounts.reviews.some((review) => /never reviewed/i.test(review ?? "")),
      report,
    ).toBe(true);
    expect(accounts.clipped, report).toEqual([]);
    expect(accounts.overflow, report).toBe(0);
  }
});

test("Charts Accounts fits with 20px to spare at 1024px", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await dismissWalkthrough(browser);
  await stubCharts(browser, fullCharts);
  await browser.setViewport({ width: 1024, height: 768 });
  await app.open(chartsPath);
  await expect(browser.locator('#chartAccounts tbody th:text-is("Demo Orthodontics")')).toBeVisible();
  const fits = await browser.evaluate(async () => {
    await document.fonts.ready;
    const scroll = document.querySelector("#chartAccounts .chart-scroll");
    const table = scroll?.querySelector("table");
    if (!scroll || !table) throw new Error("Missing Accounts table");
    const available = scroll.getBoundingClientRect().width;
    const fallback = getComputedStyle(table).fontFamily;
    return ["", "DejaVu Sans", "Liberation Sans"].map((font) => {
      table.style.fontFamily = font ? `"${font}", ${fallback}` : "";
      return { font, available, required: table.getBoundingClientRect().width };
    });
  });
  for (const fit of fits) expect(fit.available - fit.required, JSON.stringify(fit)).toBeGreaterThanOrEqual(20);
});

test("Charts keeps every market reachable when the market legend wraps", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await dismissWalkthrough(browser);
  await stubCharts(browser, fullCharts);
  await browser.setViewport({ width: 1024, height: 768 });
  await app.open(chartsPath);
  await expect(browser.locator("#chartMarket [data-pick]").first()).toBeVisible();
  // Expanding the sidebar at 1024px narrows Charts into its 2-column layout where the legend wraps above the markets.
  const sidebarToggle = browser.locator("#appShellCollapse");
  await sidebarToggle.click();
  await expect(sidebarToggle).toHaveAttribute("aria-expanded", "true");
  await settled(browser);
  const market = await browser.evaluate(() => {
    const tile = document.getElementById("chartMarket");
    const legend = tile?.querySelector(".market-attention-legend")?.getBoundingClientRect();
    const markets = tile?.querySelector(".market-attention-markets")?.getBoundingClientRect();
    if (!tile || !legend || !markets) return { wrapped: false, scrolled: 0, reached: 0, covered: ["no market tile"] };
    const frame = tile.getBoundingClientRect();
    const head = tile.querySelector(".chart-head")?.getBoundingClientRect().bottom ?? frame.top;
    // Every market button whose centre is inside the tile's frame, below its heading, is the one a click lands on.
    const checks = [legend.height + 1, 150].map((scrollTop) => {
      tile.scrollTop = scrollTop;
      const centres = [...tile.querySelectorAll(".market-attention-pick")]
        .map((pick) => ({ pick, box: pick.getBoundingClientRect() }))
        .map(({ pick, box }) => ({ pick, x: box.left + box.width / 2, y: box.top + box.height / 2 }))
        .filter(({ x, y }) => y > head && y < frame.bottom && x > frame.left && x < frame.right);
      return {
        scrolled: tile.scrollTop,
        reached: centres.length,
        covered: centres
          .filter(({ pick, x, y }) => !pick.contains(document.elementFromPoint(x, y)))
          .map(({ pick }) => pick.textContent?.trim()),
      };
    });
    return { wrapped: markets.top >= legend.bottom, checks };
  });
  const report = JSON.stringify(market);
  expect(market.wrapped, report).toBe(true);
  if (!("checks" in market)) throw new Error(report);
  const secondCheck = market.checks[1];
  if (!secondCheck) throw new Error(report);
  expect(secondCheck.scrolled, report).toBe(150);
  for (const check of market.checks) {
    expect(check.scrolled, report).toBeGreaterThan(0);
    expect(check.reached, report).toBeGreaterThan(0);
    expect(check.covered, report).toEqual([]);
  }
});

for (const [theme, assist] of [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const)
  test(`Charts holds WCAG AA contrast in ${theme} with Color Assist ${assist}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    await dismissWalkthrough(browser);
    await stubCharts(browser, fullCharts);
    if (!(await isPhone(browser))) await browser.setViewport({ width: 1440, height: 900 });
    await app.open(chartsPath);
    await expect(browser.locator("#chartPhase tbody tr").first()).toBeVisible();
    await browser.evaluate(
      ([theme, assist]) => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.dataset.colorAssist = assist;
        return null;
      },
      [theme, assist] as const,
    );
    await browser.locator(".charts-fit summary").first().click();
    await expect(browser.locator(".charts-fit table")).toBeVisible();
    // A chosen row, the unchosen markets beside it and a keyboard focus ring, then a chosen market.
    await browser.locator("#chartType [data-pick]").first().click();
    await browser.keyboard.press("Tab");
    await settled(browser);
    const sliced = await chartsContrast(browser);
    await browser.locator("#chartMarket [data-pick]").first().click();
    await expect(browser.locator('#chartMarket [aria-pressed="true"]')).toBeVisible();
    await settled(browser);
    const market = await chartsContrast(browser);
    if (!(await isPhone(browser))) {
      await browser.setViewport({ width: 1024, height: 768 });
      await app.open(chartsPath);
      await expect(browser.locator("#chartPhase tbody tr").first()).toBeVisible();
      await browser.evaluate(
        ([theme, assist]) => {
          document.documentElement.dataset.theme = theme;
          document.documentElement.dataset.colorAssist = assist;
          return null;
        },
        [theme, assist] as const,
      );
      // A click on a heading gives the page focus, so the key press below reaches it.
      await browser.locator("#chartPhase .chart-head").click();
      await browser.keyboard.press("Tab");
      await browser.locator("#chartCoverage").focus();
      const coverage = await browser.evaluate(() => {
        const tile = document.querySelector("#chartCoverage");
        if (!tile) throw new Error("Missing coverage tile");
        const style = getComputedStyle(tile);
        return {
          focused: tile.matches(":focus-visible"),
          style: style.outlineStyle,
          width: style.outlineWidth,
          offset: style.outlineOffset,
        };
      });
      expect(coverage).toEqual({ focused: true, style: "solid", width: "2px", offset: "-2px" });
      const focus = await chartsContrast(browser);
      expect(focus.measured).toContain("focus ring");
      expect(focus.marks.filter((mark) => mark.startsWith("focus ring"))).toEqual([]);
    }
    // A failed read offers Refresh, whose edge holds 3:1 like every other control.
    await browser.route(/\/mcp$/, async (route) => {
      const call = JSON.parse(route.request.postData ?? "{}");
      if (call.params?.name === "deal-room-board") return route.abort();
      return route.fallback();
    });
    await app.open(chartsPath);
    await expect(browser.locator("#chartsRetry")).toBeVisible();
    await browser.evaluate(
      ([theme, assist]) => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.dataset.colorAssist = assist;
        return null;
      },
      [theme, assist] as const,
    );
    await settled(browser);
    const failed = await chartsContrast(browser);
    const text = [...sliced.text, ...market.text, ...failed.text];
    const marks = [...sliced.marks, ...market.marks, ...failed.marks];
    const measured = [...sliced.measured, ...market.measured, ...failed.measured];
    expect(text, "text under 4.5:1").toEqual([]);
    expect(sliced.marketFills.length, "distinct market tints").toBeGreaterThan(1);
    expect(
      Math.max(...sliced.marketFills, ...market.marketFills),
      "market fills stay close to the tile surface",
    ).toBeLessThanOrEqual(1.5);
    expect(marks, "bars, edges, chosen marks, fold cues and focus under 3:1").toEqual([]);
    // Below 480px the bar column gives way to the counts, so only a wider screen draws bars.
    const phone = await isPhone(browser);
    expect(measured).toEqual(
      expect.arrayContaining([
        ...(phone ? [] : ["bar"]),
        "chip edge",
        "market edge",
        "field edge",
        "chosen market",
        "focus ring",
        "refresh edge",
      ]),
    );
    if (!phone) expect(measured).toEqual(expect.arrayContaining(["fold cue", "chosen row"]));
  });

test("Charts reads top to bottom on a phone and a small touch screen", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (!(await isPhone(browser))) return;
  await dismissWalkthrough(browser);
  await stubCharts(browser, fullCharts);
  for (const viewport of [
    { width: 320, height: 568 },
    { width: 390, height: 844 },
    { width: 700, height: 900 },
    { width: 740, height: 390 },
    { width: 844, height: 390 },
  ]) {
    await browser.setViewport(viewport);
    await app.open(chartsPath);
    await expect(browser.locator("#chartPhase tbody tr").first()).toBeVisible();
    await browser.locator("#chartMarket [data-pick]").first().click();
    await expect(browser.locator("#chartOwners button").first()).toBeVisible();
    await browser.locator(".charts-fit summary").first().click();
    await expect(browser.locator(".charts-fit table")).toBeVisible();
    await browser.locator(".charts-fit td details summary").first().click();
    await settled(browser);
    const phone = await chartsPhone(browser);
    const report = `${viewport.width}x${viewport.height}: ${JSON.stringify(phone)}`;
    expect(phone.sideways, report).toBeLessThanOrEqual(0);
    expect(phone.outside, report).toEqual([]);
    expect(phone.clipped, report).toEqual([]);
    expect(phone.small, report).toEqual([]);
    // On a narrow phone a fit row is a card: its labels and values sit inside the tile, with nothing to pan to.
    if (viewport.width <= 600) expect(phone.fitSideways, report).toBeLessThanOrEqual(0);
    // Tiles stack in reading order: the snapshot first, then every chart, Historical client fit last.
    expect(phone.order, report).toEqual([...phone.order].sort((a, b) => a - b));
  }
});

test("Charts keeps reverse-tabbed market controls below the sticky bar on a phone", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (!(await isPhone(browser))) return;
  await dismissWalkthrough(browser);
  await browser.setViewport({ width: 320, height: 568 });
  await stubCharts(browser, fullCharts);
  await app.open(chartsPath);
  await expect(browser.locator("#chartMarket [data-pick]").first()).toBeVisible();
  await browser.locator("#chartMarket [data-pick]").last().focus();
  for (;;) {
    await browser.keyboard.press("Shift+Tab");
    const position = await browser.evaluate(() => {
      const focused = document.activeElement;
      if (!focused?.matches("#chartMarket [data-pick]")) return null;
      const bar = document.querySelector(".app-layout-tabbar");
      if (!bar) throw new Error("Missing sticky bar");
      return { top: focused.getBoundingClientRect().top, barBottom: bar.getBoundingClientRect().bottom };
    });
    if (!position) break;
    expect(position.top, JSON.stringify(position)).toBeGreaterThanOrEqual(position.barBottom);
  }
});

test("Charts keeps reverse-tabbed chart controls below each tile's heading on a computer", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await dismissWalkthrough(browser);
  await stubCharts(browser, fullCharts);
  for (const viewport of computerSizes) {
    await browser.setViewport(viewport);
    await app.open(chartsPath);
    await expect(browser.locator("#chartMarket [data-pick]").first()).toBeVisible();
    await settled(browser);
    const walk = await reverseTabCovers(browser, ".charts-canvas");
    const report = `${viewport.width}x${viewport.height}`;
    expect(walk.visited, report).toBeGreaterThan(50);
    expect(walk.covered, report).toEqual([]);
  }
});

test("Charts keeps reverse-tabbed Historical client fit controls below its heading on a computer", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await dismissWalkthrough(browser);
  await stubCharts(browser, fullCharts);
  for (const viewport of computerSizes) {
    await browser.setViewport(viewport);
    await app.open(chartsPath);
    await browser.locator(".charts-fit summary").first().click();
    await expect(browser.locator(".charts-fit table")).toBeVisible();
    await settled(browser);
    const walk = await reverseTabCovers(browser, ".charts-fit");
    const report = `${viewport.width}x${viewport.height}`;
    expect(walk.visited, report).toBeGreaterThan(5);
    expect(walk.covered, report).toEqual([]);
  }
});

test("Charts keeps the focused Home link's ring solid while the walkthrough highlights it", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await stubCharts(browser, fullCharts);
  for (const viewport of (await isPhone(browser)) ? [{ width: 320, height: 568 }] : [{ width: 1024, height: 768 }]) {
    await browser.setViewport(viewport);
    await app.open(chartsPath);
    // Charts now sit under Reports, so the walkthrough's first step lights the visible Home link, rail or phone tab.
    const home = "[data-app-nav-item][href='/']:not([hidden])";
    await expect(browser.locator(`${home}.app-walkthrough-target`)).toBeVisible();
    for (const [theme, assist] of [
      ["dark", "off"],
      ["light", "off"],
      ["dark", "on"],
      ["light", "on"],
    ] as const) {
      await browser.evaluate(
        ([theme, assist]) => {
          document.documentElement.dataset.theme = theme;
          document.documentElement.dataset.colorAssist = assist;
          return null;
        },
        [theme, assist] as const,
      );
      await browser.evaluate((home) => {
        document.querySelector<HTMLElement>(home)?.focus();
        return null;
      }, home);
      await browser.keyboard.press("Shift+Tab");
      await browser.keyboard.press("Tab");
      // Stepping the walkthrough away and back highlights Home again, as every step change does; the ring is read 100ms
      // into that highlight, once the theme's colour transitions finish.
      await browser.evaluate((home) => {
        document.querySelector<HTMLElement>(".app-walkthrough [data-next]")?.click();
        document.querySelector<HTMLElement>(".app-walkthrough [data-back]")?.click();
        for (const animation of document.getAnimations()) {
          if (animation instanceof CSSTransition) animation.finish();
          else if (
            animation.effect instanceof KeyframeEffect &&
            animation.effect.target === document.querySelector(home)
          ) {
            animation.pause();
            animation.currentTime = 100;
          }
        }
        return null;
      }, home);
      const label = `${viewport.width}x${viewport.height} ${theme} assist ${assist}`;
      expect(
        await browser.evaluate((home) => document.activeElement === document.querySelector(home), home),
        label,
      ).toBe(true);
      expect(await browser.locator(`${home}.app-walkthrough-target`).count(), label).toBe(1);
      const ring = await focusRingContrast(browser);
      expect(ring?.visible, `${label} ${JSON.stringify(ring)}`).toBe(true);
      expect(ring?.ratio, `${label} ${JSON.stringify(ring)}`).toBeGreaterThanOrEqual(3);
    }
  }
});

function chartsFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const surface = document.querySelector(".charts-surface");
    const frame = surface?.getBoundingClientRect();
    const tiles = [
      ...(surface?.querySelectorAll(
        ":scope > :is(.charts-bar, .state-block:not([hidden]), .charts-fit), :scope > .charts-canvas > *",
      ) ?? []),
    ].filter((node) => node.checkVisibility());
    const boxes = tiles.map((node) => ({ node, box: node.getBoundingClientRect() }));
    const box = slot?.getBoundingClientRect();
    const style = slot && getComputedStyle(slot);
    const left = box && style ? box.left + Number.parseFloat(style.paddingLeft) : 0;
    const right = box && style ? box.left + slot.clientWidth - Number.parseFloat(style.paddingRight) : 0;
    const name = (node: Element) => node.id || node.className;
    const overlaps: string[] = [];
    for (const [index, a] of boxes.entries())
      for (const b of boxes.slice(index + 1)) {
        const x = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
        const y = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
        if (x > 1 && y > 1) overlaps.push(`${name(a.node)} × ${name(b.node)}`);
      }
    const area = boxes.reduce((sum, { box }) => sum + box.width * box.height, 0);
    const scrolls = (node: Element) => node.scrollHeight > node.clientHeight + 1;
    const scrolling = tiles.filter(scrolls).map(name);
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: slot ? slot.scrollHeight - slot.clientHeight : 0,
      regionSideways: slot ? slot.scrollWidth - slot.clientWidth : 0,
      surfaceBottom: frame ? frame.bottom - innerHeight : Number.POSITIVE_INFINITY,
      gutter: frame ? Math.max(frame.left - left, right - frame.right) : Number.POSITIVE_INFINITY,
      spill: Math.max(0, ...boxes.map(({ box }) => (frame ? box.bottom - frame.bottom : 0))),
      overlaps,
      // Seams take a few pixels; anything beyond them is a hole in the mosaic.
      holes: frame ? 1 - area / (frame.width * frame.height) - 0.015 : 1,
      contained: tiles
        .filter((node) => scrolls(node) && getComputedStyle(node).overscrollBehaviorY !== "contain")
        .map(name),
      scrolling,
      folds: tiles
        .filter((node) => {
          const fold = getComputedStyle(node, "::after");
          return fold.content !== "none" && fold.display === "block";
        })
        .map(name),
      clipped: [...(surface?.querySelectorAll("h2, h3, .chip, button, summary, th, .chart-total") ?? [])]
        .filter(
          (node) =>
            node.checkVisibility() &&
            node.clientWidth > 1 &&
            !node.closest(".chart-scroll") &&
            node.scrollWidth > node.clientWidth + 1,
        )
        .map((node) => node.textContent?.trim()),
    };
  });
}

function chartsPhone(browser: Browser) {
  return browser.evaluate(() => {
    const surface = document.querySelector(".charts-surface");
    const visible = (node: Element) => node.checkVisibility() && node.getBoundingClientRect().width > 1;
    const tiles = [
      ...(surface?.querySelectorAll(":scope > :is(.charts-bar, .charts-fit), :scope > .charts-canvas > *") ?? []),
    ];
    const coarse = matchMedia("(pointer: coarse)").matches;
    // The surface's own controls are full 44px targets both ways below a computer's width; the shell's are under a finger.
    const controls = [
      ...document.querySelectorAll(
        `.charts-surface :is(button, a, summary, input, select)${coarse ? ", #appTopbar :is(a, button), .app-layout-bottom :is(a, button)" : ""}`,
      ),
    ].filter(visible);
    const scroll = document.querySelector(".charts-fit .chart-scroll");
    return {
      sideways: document.documentElement.scrollWidth - innerWidth,
      outside: tiles
        .filter(
          (node) => node.getBoundingClientRect().right > innerWidth + 0.5 || node.getBoundingClientRect().left < 0,
        )
        .map((node) => node.id || node.className),
      clipped: [...(surface?.querySelectorAll("h2, h3, .chip, button, summary, .chart-total, .caption") ?? [])]
        .filter((node) => visible(node) && !node.closest(".chart-scroll") && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim()),
      small: controls
        .filter((node) => node.getBoundingClientRect().height < 44 || node.getBoundingClientRect().width < 44)
        .map((node) => `${node.tagName} ${node.textContent?.trim() || node.getAttribute("aria-label")}`),
      order: tiles.map((node) => Math.round(node.getBoundingClientRect().top + scrollY)),
      fitSideways: scroll ? scroll.scrollWidth - scroll.clientWidth : Number.POSITIVE_INFINITY,
    };
  });
}

/** Text against what is behind it; bars, edges, the chosen marks, fold cues and the focus ring against their tile. */
function chartsContrast(browser: Browser) {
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
    const shadowColor = (value: string) => value.match(/rgba?\([^)]*\)/)?.[0] ?? "transparent";
    const roots = [document.querySelector(".charts-surface")];
    const text = roots
      .flatMap((root) => [...(root?.querySelectorAll("*") ?? [])])
      .filter(
        (node) =>
          node.checkVisibility() &&
          node.getBoundingClientRect().width > 1 &&
          [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()),
      )
      .map((node) => ({
        node,
        value: ratio(channels(getComputedStyle(node).color), backdrop(node)),
      }))
      .filter(({ value }) => value < 4.5)
      .map(({ node, value }) => `${node.textContent?.trim().slice(0, 40)} ${value.toFixed(2)}`);
    const measured: string[] = [];
    const marks: string[] = [];
    const mark = (label: string, node: Element | null | undefined, color: string, against?: Element | null) => {
      if (!node?.checkVisibility()) return;
      measured.push(label);
      const value = ratio(channels(color), backdrop(against ?? node.parentElement));
      if (value < 3) marks.push(`${label} ${value.toFixed(2)}`);
    };
    for (const bar of document.querySelectorAll(".chart-bar")) {
      const style = getComputedStyle(bar);
      const fill = channels(style.backgroundColor)[3] ? style.backgroundColor : shadowColor(style.boxShadow);
      mark("bar", bar, fill, bar.closest("td"));
    }
    // A border edge counts only where it is painted: a width and a style, as well as a colour.
    const edge = (label: string, node: Element, style: CSSStyleDeclaration, against?: Element | null) => {
      if (!node.checkVisibility()) return;
      if (!(Number.parseFloat(style.borderTopWidth) > 0) || style.borderTopStyle === "none")
        marks.push(`${label} unpainted ${style.borderTopWidth} ${style.borderTopStyle}`);
      mark(label, node, style.borderTopColor, against);
    };
    for (const chip of document.querySelectorAll(".charts-surface .chip"))
      edge("chip edge", chip, getComputedStyle(chip));
    for (const pick of document.querySelectorAll('.market-attention-pick[aria-pressed="false"]'))
      edge("market edge", pick, getComputedStyle(pick));
    for (const field of document.querySelectorAll(".charts-fit :is(input, button, select)"))
      edge("field edge", field, getComputedStyle(field));
    const refresh = document.getElementById("chartsRetry");
    if (refresh) edge("refresh edge", refresh, getComputedStyle(refresh));
    const chosen = document.querySelector('.market-attention-pick[aria-pressed="true"]');
    if (chosen) mark("chosen market", chosen, getComputedStyle(chosen).borderTopColor);
    const row = document.querySelector('.chart-table tr[data-selected="true"] > th');
    if (row && matchMedia("(min-width: 1024px)").matches)
      mark("chosen row", row, shadowColor(getComputedStyle(row).boxShadow), row);
    for (const tile of document.querySelectorAll(".charts-surface :is(.chart-card, .charts-fit)")) {
      const fold = getComputedStyle(tile, "::after");
      if (fold.content !== "none" && fold.display === "block") mark("fold cue", tile, fold.borderTopColor, tile);
    }
    const focused = document.activeElement;
    if (focused && getComputedStyle(focused).outlineStyle !== "none")
      mark(
        "focus ring",
        focused,
        getComputedStyle(focused).outlineColor,
        focused.id === "chartCoverage" ? focused : undefined,
      );
    const marketFills = [...document.querySelectorAll(".market-attention-pick")].map((pick) =>
      ratio(channels(getComputedStyle(pick).backgroundColor), backdrop(pick.parentElement)),
    );
    return { text, marks, measured: [...new Set(measured)], marketFills: [...new Set(marketFills)] };
  });
}
