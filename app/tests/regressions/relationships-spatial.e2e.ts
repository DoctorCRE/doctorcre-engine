import { type Browser, test as base } from "@e2e-dev/web";
import { expect, type JsonValue } from "e2e";
import { emptyNetwork, fullNetwork, lenderId, sparseNetwork } from "../fixtures/relationships-spatial.ts";
import { isPhone, settled, spatialTest } from "./spatial.ts";

// The shared spatial setup reads the viewport before navigating to Relationships.
base.beforeEach(async ({ browser }) => {
  await browser.goto("about:blank");
});
const test = spatialTest();
type App = { open(path: string): Promise<void>; baseUrl?: string | undefined };
const spatial = { tags: ["regression", "spatial"], requires: ["browser"], retries: 0 };

const PANE = "#networkDetail";
const computerSizes = [
  { width: 1024, height: 768 },
  { width: 1280, height: 640 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];
const touchSizes = [
  { width: 390, height: 844 },
  { width: 320, height: 568 },
  { width: 700, height: 900 },
  { width: 740, height: 390 },
  { width: 844, height: 390 },
];
const states = [
  ["empty", emptyNetwork],
  ["sparse", sparseNetwork],
  ["full", fullNetwork],
] as const;

/** Serves one network; `failing` turns later reads into an outage, as a dropped connection does. */
async function serve(browser: Browser, network: JsonValue) {
  const read = { failing: false };
  await browser.route(/\/api\/v1\/business\/relationships(?:\?.*)?$/, (route) =>
    read.failing ? route.fulfill({ status: 503, json: { error: "UNAVAILABLE" } }) : route.fulfill({ json: network }),
  );
  return read;
}
async function open(app: App, browser: Browser, query = "") {
  await app.open(`/relationships?mode=live&earlier=1${query}`);
  await expect(browser.locator("#networkUpdated")).toHaveText(/^Updated /);
  await settled(browser);
}
/** The records the List shows, summed from its group counts. */
const listed = (browser: Browser) =>
  browser.evaluate(() =>
    [...document.querySelectorAll("#networkNodes .rel-group-heading .v2-count")].reduce(
      (sum, count) => sum + Number(count.textContent),
      0,
    ),
  );

test("Relationships keeps freshness and Refresh in the status line", spatial, async ({ app, browser }) => {
  await serve(browser, sparseNetwork);
  await open(app, browser);
  const line = await browser.evaluate(() => {
    const stamp = document.getElementById("networkUpdated");
    const refresh = document.getElementById("networkRefresh");
    const main = document.getElementById("main");
    return {
      stampOutsideMain: Boolean(stamp?.checkVisibility() && !main?.contains(stamp)),
      refreshShown: Boolean(refresh?.checkVisibility()),
      refreshOutsideMain: Boolean(refresh && !main?.contains(refresh)),
    };
  });
  expect(line).toEqual({ stampOutsideMain: true, refreshShown: true, refreshOutsideMain: true });
});

test("Show N more reveals the rest of a side and focuses the first added card", spatial, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
  await serve(browser, {
    ...fullNetwork,
    edges: [2, 3, 5, 6, 7, 8, 10, 11, 12].map((index) => ({
      id: `example-hub-${index}`,
      from: `party:${uuid(index)}`,
      to: lenderId,
      kind: "introduced",
      via: null,
      when: null,
    })),
    suggestions: [],
  });
  await open(app, browser, `&node=${lenderId}`);
  const nodes = () =>
    browser.evaluate(() =>
      [...document.querySelectorAll('[data-side="in"] .rel-node')].map((node) => node.getAttribute("data-node")),
    );
  const before = await nodes();
  expect(before).toHaveLength(6);
  const more = browser.locator('[data-side="in"] .rel-lens-more');
  await expect(more).toHaveText("Show 3 more");
  await more.focus();
  await browser.keyboard.press("Enter");
  const after = await nodes();
  expect(after).toHaveLength(9);
  expect(after.slice(0, 6)).toEqual(before);
  expect(await browser.evaluate(() => document.activeElement?.getAttribute("data-node") ?? null)).toBe(after[6] ?? "");
  await expect(more).toBeHidden();
});

for (const [state, network] of states)
  test(
    `R1 Relationships fills a computer screen without scrolling when ${state}`,
    spatial,
    async ({ app, browser }) => {
      if (await isPhone(browser)) return;
      const read = await serve(browser, network);
      for (const viewport of computerSizes) {
        await browser.setViewport(viewport);
        await open(app, browser);
        const size = `${state} ${viewport.width}x${viewport.height}`;
        const map = await expectFits(browser, `${size} map`);
        expect(map.views, size).toEqual(["map"]);
        await expect(browser.locator("#networkLegend")).toBeHidden();
        await expect(browser.locator(PANE)).toBeHidden();
        if (state !== "full") continue;
        await open(app, browser, `&node=${lenderId}`);
        expect((await expectFits(browser, `${size} focused map`)).legendInWell, size).toBe(true);
        await browser.locator("#listTab").click();
        const list = await expectFits(browser, `${size} list`);
        expect(list.views, size).toEqual(["list"]);
        expect(list.scrolling, `${size}: the List scrolls inside its frame`).toContain("#listView");
        await browser.locator('#networkOwner [data-owner="dell"]').click();
        await expect(browser.locator("#networkSummary")).toHaveText("45 records");
        const owned = await expectFits(browser, `${size} owner`);
        expect(owned.band, `${size}: the band stays put when an owner is chosen`).toEqual(list.band);
        await browser.locator("#networkNodes [data-node]").first().click();
        await expect(browser.locator(PANE)).toBeVisible();
        const opened = await expectFits(browser, `${size} pane`);
        expect(opened.pane, size).toBe(400);
        await browser.keyboard.press("Escape");
        await expect(browser.locator(PANE)).toBeHidden();
        await browser.locator("#referralsTab").click();
        await expect(browser.locator("#networkReferrals [data-node]").first()).toBeVisible();
        const referrals = await expectFits(browser, `${size} referrals`);
        expect(referrals.views, size).toEqual(["referrals"]);
        expect(referrals.band, `${size}: the band stays put across views`).toEqual(list.band);
        await browser.locator("#mapTab").click();
        read.failing = true;
        await browser.locator("#networkRefresh").click();
        await expect(browser.locator("#networkNotice button")).toBeVisible();
        await expectFits(browser, `${size} outage`);
        read.failing = false;
      }
    },
  );

test("R1 Relationships filters by owner and keeps the choice in the address", spatial, async ({ app, browser }) => {
  await serve(browser, fullNetwork);
  await open(app, browser, "&view=list");
  const owner = (name: string) => browser.locator(`#networkOwner [data-owner="${name}"]`);
  await expect(owner("")).toHaveAttribute("aria-pressed", "true");
  await owner("dell").click();
  await expect(owner("dell")).toHaveAttribute("aria-pressed", "true");
  await expect(owner("")).toHaveAttribute("aria-pressed", "false");
  expect(await listed(browser)).toBe(45);
  expect(await browser.url()).toContain("owner=dell");
  await open(app, browser, "&view=list&owner=dell");
  await expect(owner("dell")).toHaveAttribute("aria-pressed", "true");
  expect(await listed(browser)).toBe(45);
  await browser.locator("#networkFilter").click();
  await browser.locator("#networkReset").click();
  await expect(owner("")).toHaveAttribute("aria-pressed", "true");
  expect(await listed(browser)).toBe(90);
});

for (const [theme, assist] of [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const)
  test(
    `R1 Relationships holds WCAG AA contrast in ${theme} with Color Assist ${assist}`,
    spatial,
    async ({ app, browser }) => {
      const phone = await isPhone(browser);
      const read = await serve(browser, fullNetwork);
      const measured: string[] = [];
      const check = async (state: string) => {
        await browser.evaluate(
          ([theme, assist]) => {
            document.documentElement.dataset.theme = theme;
            document.documentElement.dataset.colorAssist = assist;
            return null;
          },
          [theme, assist] as const,
        );
        await settled(browser);
        // A key press puts the page in keyboard mode, so each control the check focuses shows its focus ring.
        await browser.keyboard.press("Shift");
        const { text, marks, names } = await relationshipContrast(browser);
        expect(text, `text under 4.5:1 on ${state}`).toEqual([]);
        expect(marks, `fields, links, chosen controls and focus rings under 3:1 on ${state}`).toEqual([]);
        measured.push(...names);
      };
      await open(app, browser, "&owner=joe");
      await check("the tiles");
      if (!phone) {
        await open(app, browser, `&owner=joe&node=${lenderId}`);
        await check("the focused map");
      }
      await browser.locator("#listTab").click();
      await check("the List");
      await browser.locator(`#networkNodes [data-node="${lenderId}"]`).click();
      await expect(browser.locator(PANE)).toBeVisible();
      await check("the open record");
      await browser.locator(`${PANE} [data-review-introduction]`).first().click();
      await expect(browser.locator(".introduction-review")).toBeVisible();
      await check("the introduction review");
      await browser.locator(".introduction-review [data-close]").click();
      await expect(browser.locator(".introduction-review")).toBeHidden();
      // A read that fails while the record is open says so inside the pane, with a way back.
      read.failing = true;
      await browser.evaluate(() => {
        document.getElementById("networkRefresh")?.click();
        return null;
      });
      await expect(browser.locator(`${PANE} [data-read-again]`)).toBeVisible();
      await check("the open record after a failed read");
      await browser.locator("#networkDetailClose").click();
      await expect(browser.locator(PANE)).toBeHidden();
      await expect(browser.locator("#networkNotice button")).toBeVisible();
      await check("the outage notice");
      const marks = ["chosen row", "chosen segment", "chosen tab", "field edge", "focus ring"];
      expect([...new Set(measured)].sort(), "every open control was measured").toEqual(
        (phone ? marks : [...marks, "link"]).sort(),
      );
    },
  );

test("R1 Relationships reads top to bottom on a phone and a small touch screen", spatial, async ({ app, browser }) => {
  if (!(await isPhone(browser))) return;
  await serve(browser, fullNetwork);
  for (const viewport of touchSizes) {
    await browser.setViewport(viewport);
    const size = `${viewport.width}x${viewport.height}`;
    // A wider window with a fine pointer gets the computer layout: compact controls and a docked pane.
    const touch = viewport.width <= 760;
    await open(app, browser, "&view=list");
    expect(await sideways(browser), `${size} sideways`).toEqual({ page: 0, panes: [] });
    if (touch) {
      // The suite's browser has a fine pointer, so the touch screen's rules are switched on as a phone reads them.
      expect(await touchRules(browser), `${size}: touch rules switched on`).toEqual({ touch: "44px", rewritten: true });
      await settled(browser);
      expect(await sideways(browser), `${size} touch sideways`).toEqual({ page: 0, panes: [] });
    }
    const page = await targets(browser);
    if (touch) expect(page.small, `${size} controls under 44×44`).toEqual([]);
    expect(page.unreachable, `${size} controls out of reach`).toEqual([]);
    expect(page.measured, size).toEqual(
      expect.arrayContaining(["Network", "Deal Teams", "List", "Referrals", "Filter", "All", "Example Vendor 001"]),
    );
    await browser.locator("#networkFilter").click();
    await expect(browser.locator("#networkTerritory")).toBeVisible();
    await settled(browser);
    const menu = await targets(browser, ".rel-filter-menu");
    if (touch) expect(menu.small, `${size} filter controls under 44×44`).toEqual([]);
    expect(menu.measured, size).toEqual(expect.arrayContaining(["Name or practice", "Clear filters"]));
    expect(await sideways(browser), `${size} filters open`).toEqual({ page: 0, panes: [] });
    await browser.locator("#networkFilter").focus();
    await browser.keyboard.press("Escape");
    await browser.locator(`#networkNodes [data-node="${lenderId}"]`).click();
    await expect(browser.locator(PANE)).toBeVisible();
    await settled(browser);
    if (!touch) {
      await browser.locator("#networkDetailClose").click();
      continue;
    }
    const sheet = await targets(browser, `dialog${PANE}`);
    expect(sheet.small, `${size} sheet controls under 44×44`).toEqual([]);
    expect(sheet.fullWidth, `${size} sheet spans the screen`).toBe(true);
    expect(sheet.measured, size).toEqual(expect.arrayContaining(["Close relationship", "Open vendor"]));
    await browser.locator(`${PANE} [data-review-introduction]`).first().click();
    await expect(browser.locator(".introduction-review")).toBeVisible();
    await settled(browser);
    const review = await targets(browser, "dialog.introduction-review");
    expect(review.small, `${size} review controls under 44×44`).toEqual([]);
    expect(review.measured, size).toEqual(
      expect.arrayContaining(["Close introduction review", "Request date", "Note", "Record requested introduction"]),
    );
    expect(review.sideways, `${size} review sideways`).toBe(0);
    await browser.locator(".introduction-review [data-close]").click();
    await browser.locator("#networkDetailClose").click();
    await expect(browser.locator(PANE)).toBeHidden();
  }
});

/** The computer layout's geometry: scroll, the band, the views shown, the map well and the pane. */
function surfaceFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const surface = document.getElementById("main");
    if (!slot || !surface) throw Error("No Relationships surface");
    const box = surface.getBoundingClientRect();
    const round = (value: number) => Math.round(value * 10) / 10;
    const shown = (node: Element | null): node is Element => Boolean(node?.checkVisibility());
    const views = ["map", "list", "referrals"].filter((name) => shown(document.getElementById(`${name}View`)));
    const scrollers = [
      "#mapView",
      "#listView",
      "#referralsView",
      "#networkDetail .v2-pane-body",
      "#networkCanvas .rel-lens-list",
      ".rel-camp > ul",
    ].flatMap((selector) =>
      [...document.querySelectorAll(selector)].filter(shown).map((node) => [selector, node] as const),
    );
    const band = document.querySelector(".app-layout-tabbar")?.getBoundingClientRect() ?? new DOMRect();
    const well = document.getElementById("mapView")?.getBoundingClientRect();
    const legend = document.getElementById("networkLegend")?.getBoundingClientRect();
    const gradients = [...document.querySelectorAll("#main, #main *, #appToolsSlot *, #appActionsSlot *")].flatMap(
      (node) =>
        [null, "::before", "::after"]
          .filter((pseudo) => getComputedStyle(node, pseudo).backgroundImage.includes("gradient"))
          .map((pseudo) => `${node.id || node.className} ${pseudo ?? ""}`),
    );
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: slot.scrollHeight - slot.clientHeight,
      views,
      band: [band.x, band.y, band.width, band.height].map(round),
      legendInWell: Boolean(
        well && legend && legend.width > 0 && legend.left >= well.left && legend.bottom <= well.bottom + 0.5,
      ),
      pane: Math.round(document.getElementById("networkPaneHost")?.getBoundingClientRect().width ?? 0),
      spill: Math.max(0, ...scrollers.map(([, node]) => node.getBoundingClientRect().bottom - box.bottom)),
      paneSideways: scrollers
        .filter(([, node]) => node.scrollWidth > node.clientWidth + 1)
        .map(([selector]) => selector),
      scrolling: scrollers
        .filter(([, node]) => node.scrollHeight > node.clientHeight + 1)
        .map(([selector]) => selector),
      gradients,
      clipped: [...document.querySelectorAll("#main :is(h2, h3, button), #appToolsSlot button, #appActionsSlot button")]
        .filter(
          (node) =>
            shown(node) &&
            // Text kept only for screen readers is a 1px box, not a clipped label.
            node.clientWidth > 1 &&
            node.scrollWidth > node.clientWidth + 1,
        )
        .map((node) => node.textContent?.trim()),
    };
  });
}
async function expectFits(browser: Browser, report: string) {
  const fit = await surfaceFit(browser);
  const all = `${report}: ${JSON.stringify(fit)}`;
  expect(fit.page, all).toBeLessThanOrEqual(0);
  expect(fit.sideways, all).toBeLessThanOrEqual(0);
  expect(fit.region, all).toBeLessThanOrEqual(0);
  expect(fit.band[3], all).toBe(40);
  expect(fit.spill, all).toBeLessThanOrEqual(0.5);
  expect(fit.paneSideways, all).toEqual([]);
  expect(fit.gradients, all).toEqual([]);
  expect(fit.clipped, all).toEqual([]);
  return fit;
}

/** Text at 4.5:1; fields, links, chosen controls, the selected row and focus rings at 3:1, against their surface. */
function relationshipContrast(browser: Browser) {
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
      if (node instanceof SVGElement) return backdrop(node.closest(".rel-map"));
      const own = channels(getComputedStyle(node).backgroundColor);
      return (own[3] ?? 0) >= 1 ? own : over(own, backdrop(node.parentElement));
    };
    const luminance = (rgb: number[]) => {
      const [r, g, b] = rgb.slice(0, 3).map((value) => {
        const c = value / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
    };
    const ratio = (front: number[], back: number[]) => {
      const [high, low] = [luminance(over(front, back)), luminance(back)].sort((a, b) => b - a);
      return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
    };
    // An open dialog is modal, so only its controls can take focus.
    const dialog = [...document.querySelectorAll("dialog[open]")].at(-1);
    const roots = dialog
      ? [dialog]
      : ["main", "appActionsSlot", "appTabsSlot", "appToolsSlot", "appFreshnessSlot", "appStatusFacts"].map((id) =>
          document.getElementById(id),
        );
    const pick = (selector: string) =>
      roots
        .flatMap((root) => [...(root?.matches(selector) ? [root] : []), ...(root?.querySelectorAll(selector) ?? [])])
        .filter((node) => node.checkVisibility());
    const outside = (node: Element, color: string) => ratio(channels(color), backdrop(node.parentElement));
    const inside = (node: Element, color: string) => ratio(channels(color), backdrop(node));
    const shadow = (node: Element) =>
      getComputedStyle(node).boxShadow.match(/(rgba?|oklab|oklch|color)\([^)]*\)/)?.[0] ?? "transparent";
    type Mark = [string, Element, number];
    /** Focuses each control as a keyboard would; its ring must show and clear 3:1. */
    const focusRings = () => {
      const before = document.activeElement;
      const rings = pick("button, a[href], input, select, textarea, summary")
        .filter((node) => !node.matches(":disabled"))
        .map((node): Mark => {
          if (!(node instanceof HTMLElement || node instanceof SVGElement)) return ["focus ring", node, 0];
          node.focus({ preventScroll: true });
          node.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
          const style = getComputedStyle(node);
          const width = Number.parseFloat(style.outlineWidth);
          const reach = width + Number.parseFloat(style.outlineOffset);
          const shown = node.matches(":focus-visible") && width > 0 && style.outlineStyle !== "none";
          const inset = shadow(node);
          const value = shown
            ? (reach > 0 ? outside : inside)(node, style.outlineColor)
            : node.matches(":focus-visible") && inset !== "transparent"
              ? inside(node, inset)
              : 0;
          return ["focus ring", node, value];
        });
      if (before instanceof HTMLElement) before.focus();
      return rings;
    };
    const text = pick("*")
      .filter(
        (node) =>
          !node.closest(".sr-only, [aria-hidden='true'], :disabled, option") &&
          node.getBoundingClientRect().width > 1 &&
          [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()),
      )
      .map((node) => ({ node, value: ratio(channels(getComputedStyle(node).color), backdrop(node)) }))
      .filter(({ value }) => value < 4.5)
      .map(({ node, value }) => `${node.textContent?.trim().slice(0, 40)} ${value.toFixed(2)}`);
    const marks: Mark[] = [
      ...pick(".v2-field:not(:disabled), .introduction-review :is(input, textarea)").map(
        (node): Mark => ["field edge", node, outside(node, getComputedStyle(node).borderTopColor)],
      ),
      ...pick('.v2-segment[aria-pressed="true"]').map(
        (node): Mark => ["chosen segment", node, outside(node, shadow(node))],
      ),
      ...pick('[role="tab"][aria-selected="true"]').map(
        (node): Mark => ["chosen tab", node, outside(node, shadow(node))],
      ),
      ...pick('.rel-row[aria-current="true"]').map(
        (node): Mark => [
          "chosen row",
          node,
          Math.max(
            inside(node, shadow(node)),
            ratio(channels(getComputedStyle(node).backgroundColor), backdrop(node.parentElement)),
          ),
        ],
      ),
      ...pick("svg:not([data-focused]) .rel-edge, svg:not([data-focused]) .rel-edge-end, .rel-legend .rel-line").map(
        (node): Mark => {
          const style = getComputedStyle(node);
          const color = channels(node.matches(".rel-edge-end") ? style.fill : style.stroke);
          color[3] = (color[3] ?? 0) * Number(style.opacity);
          return ["link", node, ratio(color, backdrop(node))];
        },
      ),
      ...focusRings(),
    ];
    return {
      text: [...new Set(text)],
      marks: marks
        .filter(([, , value]) => value < 3)
        .map(
          ([name, node, value]) =>
            `${name} ${node.getAttribute("data-kind") ?? node.textContent?.trim().slice(0, 30)} ${value.toFixed(2)}`,
        ),
      names: [...new Set(marks.map(([name]) => name))],
    };
  });
}

/** Horizontal overflow of the page and of each view on it. */
function sideways(browser: Browser) {
  return browser.evaluate(() => ({
    page: Math.max(0, document.documentElement.scrollWidth - innerWidth),
    panes: [...document.querySelectorAll("#main, #main section, #networkNodes, #networkReferrals, #appToolsSlot")]
      .filter((pane) => pane.checkVisibility() && pane.scrollWidth > pane.clientWidth)
      .map((pane) => pane.id || pane.className),
  }));
}

/** Every visible control inside `scope` (the page by default): its name, any under 44×44 and any a tap cannot reach. */
function targets(browser: Browser, scope?: string) {
  return browser.evaluate((scope) => {
    const root = scope ? document.querySelector(scope) : null;
    const controls = (
      root
        ? [...root.querySelectorAll("button, a, input, select, textarea, summary")]
        : [
            ...document.querySelectorAll(
              ":is(#appActionsSlot, #appTabsSlot) :is(button, a), #appToolsSlot :is(button, a, input, select), #main :is(button, a, input, select, textarea, summary, [tabindex='0'])",
            ),
          ]
    )
      .filter((node) => node.checkVisibility() && getComputedStyle(node).display !== "inline")
      // A checkbox's target is its whole label.
      .map((node) => (node.matches("[type='checkbox']") ? (node.closest("label") ?? node) : node));
    const name = (node: Element) => {
      const field = node.matches("input, select, textarea") ? node : null;
      const label = field?.id
        ? document.querySelector(`label[for="${field.id}"]`)?.textContent
        : field?.closest("label")?.firstChild?.textContent;
      return (
        node.querySelector(".rel-row-name, :scope > strong")?.textContent ||
        node.getAttribute("aria-label") ||
        field?.getAttribute("placeholder") ||
        label ||
        node.textContent ||
        ""
      ).trim();
    };
    const small = controls
      .map((node) => ({ node, box: node.getBoundingClientRect() }))
      // Layout rounds a 44px control to a fraction of a pixel under it.
      .filter(({ box }) => box.width < 43.5 || box.height < 43.5)
      .map(({ node, box }) => `${name(node)} ${Math.round(box.width)}×${Math.round(box.height)}`);
    // A tap lands on the control itself once it is scrolled to the middle of the screen.
    const unreachable = controls.filter((node) => {
      node.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const box = node.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return !hit || !(node === hit || node.contains(hit) || hit.contains(node));
    });
    const box = root?.getBoundingClientRect();
    return {
      measured: [...new Set(controls.map(name))],
      small,
      unreachable: unreachable.map(name),
      sideways: root ? root.scrollWidth - root.clientWidth : 0,
      fullWidth: Boolean(box && Math.round(box.width) === innerWidth),
    };
  }, scope ?? null);
}

/**
 * Turns on every stylesheet rule a touch screen's coarse pointer meets, in place, so the cascade keeps its order:
 * hover-none and coarse-pointer conditions hold, fine-pointer and hover conditions fail.
 */
function touchRules(browser: Browser) {
  return browser.evaluate(() => {
    let rewritten = 0;
    const walk = (rules: CSSRuleList) => {
      for (const rule of rules) {
        if (rule instanceof CSSMediaRule) {
          const before = rule.media.mediaText;
          const after = before
            .replace(/\((?:any-)?hover:\s*none\)|\((?:any-)?pointer:\s*coarse\)/g, "(min-width: 0px)")
            .replace(/\((?:any-)?hover:\s*hover\)|\((?:any-)?pointer:\s*fine\)/g, "(max-width: 0px)");
          if (after !== before) {
            rule.media.mediaText = after;
            rewritten++;
          }
        }
        if (rule instanceof CSSGroupingRule) walk(rule.cssRules);
        // app-shell.css imports tokens.css again, so the imported copy's rules are rewritten too.
        if (rule instanceof CSSImportRule && rule.styleSheet) walk(rule.styleSheet.cssRules);
      }
    };
    for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
      try {
        walk(sheet.cssRules);
      } catch {
        // Cross-origin font sheets refuse cssRules.
      }
    }
    return {
      touch: getComputedStyle(document.documentElement).getPropertyValue("--touch").trim(),
      rewritten: rewritten > 0,
    };
  });
}
