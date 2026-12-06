import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import {
  heavySearch,
  populatedSearch,
  recentQueries,
  type SearchRecords,
  savedViews,
} from "../fixtures/search-spatial.ts";
import { isPhone, settled, spatialTest } from "./spatial.ts";

const test = spatialTest();
type App = { open(path: string): Promise<void> };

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
type State = { path: string; answer?: SearchRecords; refuse?: boolean; recents?: boolean; views?: boolean };
const recent: State = { path: "/search?mode=live", recents: true, views: true };
const heavy: State = { path: "/search?mode=live&q=Example", answer: heavySearch, recents: true, views: true };
const filtered: State = {
  path: "/search?mode=live&q=Example&kinds=clients,deals",
  answer: heavySearch,
  recents: true,
  views: true,
};
const refused: State = { path: "/search?mode=live&q=Example", refuse: true, recents: true, views: true };
const states: Record<string, State> = {
  empty: { path: "/search?mode=live" },
  "showing recent searches": recent,
  populated: { path: "/search?mode=live&q=Example", answer: populatedSearch, recents: true, views: true },
  heavy,
  filtered,
};

/** Stores the device's recent searches and saved views on the app's own origin, then answers Search with `answer`. */
async function prepare(app: App, browser: Browser, state: State) {
  await app.open("/search?mode=live");
  await browser.evaluate(
    ([recents, views]) => {
      localStorage.setItem("doctorcre.recent-searches.v1:joe", JSON.stringify(recents));
      localStorage.setItem("doctorcre.saved-views.v1:joe", JSON.stringify(views));
      return null;
    },
    [state.recents ? recentQueries : [], state.views ? savedViews : []],
  );
  const { answer, refuse } = state;
  if (!answer && !refuse) return;
  await browser.route(/\/mcp$/, async (route) => {
    const call = JSON.parse(route.request.postData ?? "{}");
    if (call.params?.name !== "find") return route.fallback();
    // A refusal is the tool's own answer, not a lost session, so the page offers Sign in rather than signing out.
    const text = JSON.stringify(refuse ? { error: "forbidden" } : answer);
    await route.fulfill({ json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text }] } } });
  });
}

async function openSearch(app: App, browser: Browser, state: State) {
  await app.open(state.path);
  await expect(browser.locator("#savedViewNote")).toHaveText("Saved on this device");
  if (state.answer) await expect(browser.locator(".search-row").first()).toBeVisible();
  if (state.refuse) await expect(browser.locator('#searchState[data-state="refused"] a')).toBeVisible();
  if (state.recents) await expect(browser.locator("#recentSearches .chip").first()).toBeVisible();
  await settled(browser);
}

for (const [name, state] of Object.entries(states))
  test(`Search fills a computer screen without scrolling when ${name}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await prepare(app, browser, state);
    for (const viewport of computerSizes) {
      await browser.setViewport(viewport);
      await openSearch(app, browser, state);
      const fit = await searchFit(browser);
      const report = `${name} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
      expect(fit.page, report).toBeLessThanOrEqual(0);
      expect(fit.main, report).toBeLessThanOrEqual(0);
      expect(fit.sideways, report).toBeLessThanOrEqual(0);
      // One bordered frame fills the main region; the bar, the results and saved views are inside it.
      expect(fit.frame, report).toEqual({ bordered: true, insideMain: true });
      expect(fit.inside, report).toEqual([]);
      // The box, Search and the count share one line, and every chip row keeps one line.
      expect(fit.barLine, report).toBe(true);
      expect(fit.chipRows, report).toEqual({
        scope: fit.chipRows.scope ? 1 : 0,
        recent: state.recents ? 1 : 0,
        views: state.views ? 1 : 0,
      });
      if (name === "heavy") {
        // The heavy answer outgrows the frame, so the results scroll inside it under a solid fold.
        expect(fit.resultsScroll, report).toBeGreaterThan(0);
        expect(fit.fold, report).toBe(true);
        await browser.evaluate(() => {
          const results = document.getElementById("searchResults");
          if (results) results.scrollTop = results.scrollHeight;
          return null;
        });
        await expect.poll(async () => (await searchFit(browser)).fold).toBe(false);
      }
    }
  });

test("Reverse Tab keeps a linked deal clear of the sticky heading", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await browser.setViewport({ width: 1024, height: 768 });
  await prepare(app, browser, heavy);
  await openSearch(app, browser, heavy);
  await browser.locator(".search-deal-links a").nth(11).focus();
  await browser.evaluate(() => {
    const results = document.querySelector("#searchResults");
    const target = document.querySelectorAll(".search-deal-links a")[10];
    if (results && target)
      results.scrollTop += target.getBoundingClientRect().top - results.getBoundingClientRect().top - 1;
    return null;
  });
  await browser.keyboard.press("Shift+Tab");
  await expect(browser.locator(".search-deal-links a").nth(10)).toBeFocused();
  const clearance = await browser.evaluate(() => {
    const target = document.activeElement;
    const heading = target?.closest("section")?.querySelector(".search-group-title");
    return (target?.getBoundingClientRect().top ?? 0) - (heading?.getBoundingClientRect().bottom ?? 0);
  });
  expect(clearance).toBeGreaterThanOrEqual(0);
});

test("Search keeps its bar still while a typed search is read again", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  const state = heavy;
  await prepare(app, browser, state);
  await browser.setViewport({ width: 1280, height: 720 });
  await openSearch(app, browser, state);
  const bar = () =>
    browser.evaluate(() => document.querySelector(".search-toolbar")?.getBoundingClientRect().height ?? 0);
  const before = await bar();
  await browser.locator("#searchQuery").fill("Example clinic");
  await expect(browser.locator("#searchChips")).toBeHidden();
  expect(await bar()).toBe(before);
  await expect(browser.locator(".search-row").first()).toBeVisible();
  expect(await bar()).toBe(before);
});

test("Search tells two people who share a name apart", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await prepare(app, browser, heavy);
  await openSearch(app, browser, heavy);
  const metas = await browser.evaluate(() =>
    [...document.querySelectorAll(".search-row")]
      .filter((row) => row.querySelector("h3")?.textContent === "Avery Example")
      .map((row) => row.querySelector(".search-meta")?.textContent ?? ""),
  );
  expect(metas).toEqual(["Lead · Demoville", "Client · Sampleton"]);
  // Every linked deal stays a whole, readable link: none is squeezed to a letter.
  const squeezed = await browser.evaluate(() =>
    [...document.querySelectorAll(".search-deal-links a")]
      .filter((link) => link.getBoundingClientRect().width < 120)
      .map((link) => link.textContent),
  );
  expect(squeezed).toEqual([]);
});

test("Search opens saved views from an empty search", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  const state = recent;
  await prepare(app, browser, state);
  await openSearch(app, browser, state);
  await expect(browser.locator('[data-search="views"]')).toBeVisible();
  await expect(browser.locator("#saveViewName")).toBeHidden();
  await expect(browser.locator("#saveViewButton")).toBeHidden();
  await browser.locator("#resetViewsButton").click();
  await expect(browser.locator('[data-search="views"]')).toBeHidden();
  await expect(browser.locator("#searchQuery")).toBeFocused();
});

test("Search reads top to bottom on a phone and a small touch screen", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (!(await isPhone(browser))) return;
  const state = heavy;
  await prepare(app, browser, state);
  for (const viewport of touchSizes) {
    await browser.setViewport(viewport);
    await openSearch(app, browser, state);
    await coarsePointer(browser);
    const { measured, ...phone } = await searchPhone(browser);
    const report = `${viewport.width}x${viewport.height}: ${JSON.stringify(phone)}`;
    expect(phone.sideways, report).toBeLessThanOrEqual(0);
    expect(phone.chipRows, report).toEqual({ scope: 1, recent: 1, views: 1 });
    expect(phone.clipped, report).toEqual([]);
    expect(phone.small, report).toEqual([]);
    // The one-letter recent search and saved view are the narrowest targets on the screen.
    expect(measured, report).toEqual(expect.arrayContaining(["Q", "A"]));
    expect(phone.scopeFold, report).toBe(true);
    // The last row and Save clear the bottom menu once the page scrolls to them.
    expect(phone.covered, report).toEqual([]);
  }
});

test("Search offers a finger-sized Sign in when a search is refused", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (!(await isPhone(browser))) return;
  await prepare(app, browser, refused);
  for (const viewport of touchSizes) {
    await browser.setViewport(viewport);
    await openSearch(app, browser, refused);
    await coarsePointer(browser);
    const { small, measured } = await searchPhone(browser);
    const report = `${viewport.width}x${viewport.height}: ${JSON.stringify(small)}`;
    expect(small, report).toEqual([]);
    expect(measured, report).toContain("Sign in");
  }
});

for (const [theme, assist] of [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const)
  test(`Search holds WCAG AA contrast in ${theme} with Color Assist ${assist}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    const phone = await isPhone(browser);
    const state = filtered;
    await prepare(app, browser, state);
    await browser.setViewport(phone ? { width: 320, height: 568 } : { width: 1024, height: 768 });
    await openSearch(app, browser, state);
    await browser.evaluate(
      ([theme, assist]) => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.dataset.colorAssist = assist;
        return null;
      },
      [theme, assist] as const,
    );
    await browser.locator("#searchQuery").focus();
    await settled(browser);
    const { text, marks, measured, unpainted } = await searchContrast(browser);
    expect(text, "text and placeholders under 4.5:1").toEqual([]);
    expect(unpainted, "edges and focus rings that draw nothing").toEqual([]);
    expect(marks, "fields, buttons, chosen chips, dividers, fold cues and focus under 3:1").toEqual([]);
    expect(measured).toEqual(
      expect.arrayContaining([
        "search field",
        "view name field",
        "Search edge",
        "Save this view edge",
        "Reset edge",
        "chosen scope",
        "result divider",
        "focus ring",
        "search field placeholder",
        "view name field placeholder",
        // A phone slides the scope chips; a computer folds the results and the saved views.
        ...(phone ? ["scope fold"] : ["results fold", "views fold"]),
      ]),
    );
    // Tab from a name to its first linked deal: the ring is painted, holds 3:1 and nothing around the link clips it.
    await browser.locator(".search-row:has(.search-deal-links) h3 a").first().focus();
    await browser.keyboard.press("Tab");
    await settled(browser);
    const deal = await dealFocus(browser);
    expect(deal.focused, JSON.stringify(deal)).toBe(true);
    expect(deal.painted, JSON.stringify(deal)).toBe(true);
    expect(deal.ratio, JSON.stringify(deal)).toBeGreaterThanOrEqual(3);
    expect(deal.clippedBy, JSON.stringify(deal)).toEqual([]);
  });

/** Frame, page and main-region fit on a computer, plus each chip row's line count and the results fold. */
function searchFit(browser: Browser) {
  return browser.evaluate(() => {
    const main = document.getElementById("appMainSlot");
    const frame = document.querySelector(".search-page");
    const results = document.getElementById("searchResults");
    const box = (node: Element | null) => node?.getBoundingClientRect();
    const frameBox = box(frame);
    const mainBox = box(main);
    const lines = (selector: string) =>
      new Set(
        [...document.querySelectorAll(selector)]
          .filter((node) => node.checkVisibility() && !node.hasAttribute("inert"))
          .map((node) => Math.round(node.getBoundingClientRect().top)),
      ).size;
    const tops = ["#searchQuery", '#searchForm [type="submit"]', "#searchCount"]
      .map((selector) => document.querySelector(selector))
      .filter((node): node is Element => Boolean(node?.checkVisibility()))
      .map((node) => {
        const { top, bottom } = node.getBoundingClientRect();
        return (top + bottom) / 2;
      });
    const fold = results ? getComputedStyle(results, "::after").display !== "none" : false;
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      main: main ? main.scrollHeight - main.clientHeight : 1,
      sideways: document.documentElement.scrollWidth - innerWidth,
      frame: {
        bordered: frame ? Number.parseFloat(getComputedStyle(frame).borderTopWidth) > 0 : false,
        insideMain: Boolean(
          frameBox &&
            mainBox &&
            frameBox.top >= mainBox.top &&
            frameBox.bottom <= Math.min(mainBox.bottom, innerHeight) + 0.5,
        ),
      },
      inside: [".search-toolbar", '[data-search="views"]', "#searchResults"].filter((selector) => {
        const node = document.querySelector(selector);
        const own = box(node);
        return (
          node?.checkVisibility() &&
          own &&
          frameBox &&
          (own.top < frameBox.top - 0.5 || own.bottom > frameBox.bottom + 0.5)
        );
      }),
      barLine: tops.every((middle) => Math.abs(middle - (tops[0] ?? 0)) < 2),
      chipRows: {
        scope: lines("#searchChips .chip"),
        recent: lines("#recentSearches .chip"),
        views: lines("#savedViewList .saved-view"),
      },
      resultsScroll: results ? results.scrollHeight - results.clientHeight : 0,
      fold,
    };
  });
}

/**
 * The regression browser has a mouse, so the page's coarse-pointer rules are planted unconditionally and the
 * shared touch size set to a finger's, as a phone would apply them.
 */
function coarsePointer(browser: Browser) {
  return browser.evaluate(() => {
    const coarse: string[] = [":root { --touch: 44px; }"];
    const walk = (rules: CSSRuleList) => {
      for (const rule of rules) {
        if (rule instanceof CSSMediaRule && rule.conditionText.trim() === "(pointer: coarse)")
          coarse.push(...[...rule.cssRules].map((inner) => inner.cssText));
        else if (rule instanceof CSSGroupingRule) walk(rule.cssRules);
      }
    };
    for (const sheet of document.styleSheets) {
      try {
        walk(sheet.cssRules);
      } catch {
        // Cross-origin font sheets refuse cssRules.
      }
    }
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(coarse.join("\n"));
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    return null;
  });
}

function searchPhone(browser: Browser) {
  return browser.evaluate(() => {
    const page = document.querySelector(".search-page");
    const visible = (node: Element) => node.checkVisibility();
    const lines = (selector: string) =>
      new Set(
        [...document.querySelectorAll(selector)]
          .filter(visible)
          .map((node) => Math.round(node.getBoundingClientRect().top)),
      ).size;
    const menu = [...document.querySelectorAll("#appShell, .app-layout-bottom")]
      .filter((node) => getComputedStyle(node).position === "fixed")
      .map((node) => node.getBoundingClientRect().top)
      .filter((top) => top > innerHeight / 2);
    const floor = Math.min(innerHeight, ...menu);
    const covered = [".search-row:last-child", "#saveViewButton", "#resetViewsButton"].flatMap((selector) => {
      const node = [...document.querySelectorAll(selector)].filter(visible).at(-1);
      if (!node) return [`${selector} missing`];
      node.scrollIntoView({ block: "end" });
      return node.getBoundingClientRect().bottom > floor + 1 ? [selector] : [];
    });
    const scope = document.getElementById("searchChips");
    const targets = [
      ...(page?.querySelectorAll("input, button, .chip, .search-row, .search-deal-links a, .search-state a") ?? []),
    ].filter((node) => visible(node) && !node.closest(".sr-only"));
    return {
      sideways: document.documentElement.scrollWidth - innerWidth,
      chipRows: {
        scope: lines("#searchChips .chip"),
        recent: lines("#recentSearches .chip"),
        views: lines("#savedViewList .saved-view"),
      },
      // A label cut inside its own control; a chip slid past a row's edge is reached by sliding, not cut.
      clipped: [
        ...(page?.querySelectorAll(".chip, .chip > span, button, h3, .search-meta, .search-deal-links li") ?? []),
      ]
        .filter((node) => visible(node) && node.clientWidth > 1 && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim()),
      small: targets
        .filter((node) => {
          const { width, height } = node.getBoundingClientRect();
          return width < 44 || height < 44;
        })
        .map((node) => node.textContent?.trim() || node.id),
      measured: targets.map((node) => node.textContent?.trim() || node.id),
      // Scope chips that run past the row's edge show a fold there.
      scopeFold: Boolean(
        scope && (scope.scrollWidth <= scope.clientWidth || getComputedStyle(scope, "::after").display !== "none"),
      ),
      covered,
    };
  });
}

/** Text against what is behind it; fields, buttons, chosen chips, row dividers, fold cues and focus against their surface. */
function searchContrast(browser: Browser) {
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
    const root = document.querySelector(".search-page");
    const shown = (selector: string) =>
      [...(root?.querySelectorAll(selector) ?? [])].filter((node) => node.checkVisibility());
    const text = [...(root?.querySelectorAll("*") ?? [])]
      .filter(
        (node) =>
          node.checkVisibility() &&
          !node.closest(".sr-only, [aria-hidden='true']") &&
          [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()),
      )
      .map((node) => ({ node, value: ratio(channels(getComputedStyle(node).color), backdrop(node)) }))
      .filter(({ value }) => value < 4.5)
      .map(({ node, value }) => `${node.textContent?.trim().slice(0, 40)} ${value.toFixed(2)}`);
    const placeholders = shown("#searchQuery, #saveViewName").map((node): [string, number] => [
      `${node.id === "searchQuery" ? "search field" : "view name field"} placeholder`,
      ratio(channels(getComputedStyle(node, "::placeholder").color), backdrop(node)),
    ]);
    text.push(...placeholders.filter(([, value]) => value < 4.5).map(([name, value]) => `${name} ${value.toFixed(2)}`));
    // An edge against the surface behind the control, and against the control's own fill when that differs.
    const edge = (node: Element, color: string) =>
      Math.min(ratio(channels(color), backdrop(node.parentElement)), ratio(channels(color), backdrop(node)));
    const unpainted: string[] = [];
    const border = (node: Element) => {
      const style = getComputedStyle(node);
      if (Number.parseFloat(style.borderTopWidth) <= 0 || style.borderTopStyle === "none")
        unpainted.push(`${node.id || node.textContent?.trim()} edge`);
      return style.borderTopColor;
    };
    const cue = (node: Element) => {
      const after = getComputedStyle(node, "::after");
      return after.display === "none"
        ? null
        : ratio(
            channels(
              after.borderInlineEndColor !== "rgba(0, 0, 0, 0)" && Number.parseFloat(after.borderInlineEndWidth) > 0
                ? after.borderInlineEndColor
                : after.borderTopColor,
            ),
            backdrop(node),
          );
    };
    const mark = (name: string, value: number | null): [string, number | null] => [name, value];
    const marks = [
      ...shown("#searchQuery").map((node) => mark("search field", edge(node, border(node)))),
      ...shown("#saveViewName").map((node) => mark("view name field", edge(node, border(node)))),
      ...shown(".btn").map((node) =>
        mark(`${node.textContent?.trim()} edge`, ratio(channels(border(node)), backdrop(node.parentElement))),
      ),
      ...shown('#searchChips .chip[aria-pressed="true"]').map((node) => mark("chosen scope", edge(node, border(node)))),
      ...shown(".search-row").map((node) => {
        const style = getComputedStyle(node);
        if (Number.parseFloat(style.borderBottomWidth) <= 0 || style.borderBottomStyle === "none")
          unpainted.push("result divider");
        return mark("result divider", ratio(channels(style.borderBottomColor), backdrop(node.parentElement)));
      }),
      ...shown("#searchChips").map((node) => mark("scope fold", cue(node))),
      ...shown("#savedViewList").map((node) => mark("views fold", cue(node))),
      ...shown("#searchResults").map((node) => mark("results fold", cue(node))),
      ...shown("#searchQuery:focus-visible, #searchQuery:focus").map((node) => {
        const style = getComputedStyle(node);
        if (Number.parseFloat(style.outlineWidth) <= 0 || style.outlineStyle === "none") unpainted.push("focus ring");
        return mark("focus ring", ratio(channels(style.outlineColor), backdrop(node.parentElement)));
      }),
    ];
    return {
      text,
      marks: marks
        .filter(([, value]) => value !== null && value < 3)
        .map(([name, value]) => `${name} ${value?.toFixed(2)}`),
      measured: [...new Set([...marks, ...placeholders].filter(([, value]) => value !== null).map(([name]) => name))],
      unpainted,
    };
  });
}

/**
 * The focused linked deal's ring: painted, its contrast against what is behind it, and every ancestor that would
 * cut the ring's outer edge.
 */
function dealFocus(browser: Browser) {
  return browser.evaluate(() => {
    const link = document.activeElement;
    const focused = Boolean(link?.matches(".search-deal-links a:focus-visible"));
    if (!link || !focused) return { focused, painted: false, ratio: 0, clippedBy: ["no focused deal"] };
    const style = getComputedStyle(link);
    const width = Number.parseFloat(style.outlineWidth);
    const painted = style.outlineStyle !== "none" && width > 0;
    const reach = width + Number.parseFloat(style.outlineOffset);
    const own = link.getBoundingClientRect();
    const ring = { top: own.top - reach, right: own.right + reach, bottom: own.bottom + reach, left: own.left - reach };
    const clippedBy: string[] = [];
    for (let node = link.parentElement; node && node !== document.body; node = node.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(node);
      if (overflowX === "visible" && overflowY === "visible") continue;
      const box = node.getBoundingClientRect();
      const left = box.left + node.clientLeft;
      const top = box.top + node.clientTop;
      if (
        ring.left < left - 0.5 ||
        ring.top < top - 0.5 ||
        ring.right > left + node.clientWidth + 0.5 ||
        ring.bottom > top + node.clientHeight + 0.5
      )
        clippedBy.push(node.className || node.tagName);
    }
    const channels = (color: string) => {
      const probe = document.createElement("canvas").getContext("2d");
      if (!probe) return [0, 0, 0, 0];
      probe.fillStyle = "#000";
      probe.fillStyle = color;
      probe.fillRect(0, 0, 1, 1);
      return [...probe.getImageData(0, 0, 1, 1).data].map((value, index) => (index === 3 ? value / 255 : value));
    };
    const backdrop = (node: Element | null): number[] => {
      if (!node) return channels(getComputedStyle(document.body).backgroundColor);
      const [r = 0, g = 0, b = 0, a = 0] = channels(getComputedStyle(node).backgroundColor);
      if (a >= 1) return [r, g, b, 1];
      const [br = 0, bg = 0, bb = 0] = backdrop(node.parentElement);
      return [r * a + br * (1 - a), g * a + bg * (1 - a), b * a + bb * (1 - a), 1];
    };
    const luminance = (rgb: number[]) => {
      const [r = 0, g = 0, b = 0] = rgb.slice(0, 3).map((value) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [high = 0, low = 0] = [luminance(channels(style.outlineColor)), luminance(backdrop(link))].sort(
      (a, b) => b - a,
    );
    return { focused, painted, ratio: (high + 0.05) / (low + 0.05), clippedBy };
  });
}
