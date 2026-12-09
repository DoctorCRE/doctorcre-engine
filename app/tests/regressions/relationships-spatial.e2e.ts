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
  await app.open(`/relationships?mode=live${query}`);
  await expect(browser.locator("#networkNodes :is([data-node], .relationship-empty)").first()).toBeVisible();
  await settled(browser);
}

test("Relationships puts freshness beneath its panes and keeps Refresh in the toolbar", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await serve(browser, sparseNetwork);
  await open(app, browser);
  await expect(browser.locator("#main footer #networkUpdated")).toHaveText(/^Updated /);
  await expect(browser.locator("#appToolsSlot #networkRefresh")).toBeVisible();
  const geometry = await browser.evaluate(() => {
    const stamp = document.getElementById("networkUpdated");
    const last = document.querySelector(".relationship-intros");
    const main = document.getElementById("main");
    if (!stamp || !last || !main) return null;
    const bounds = stamp.getBoundingClientRect();
    const surface = main.getBoundingClientRect();
    return {
      belowPanes: bounds.top >= last.getBoundingClientRect().bottom,
      fits:
        bounds.width > 0 &&
        bounds.left >= surface.left &&
        bounds.right <= surface.right &&
        bounds.bottom <= surface.bottom,
    };
  });
  expect(geometry).toEqual({ belowPanes: true, fits: true });
  const page = await contrast(browser);
  expect(page.text).toEqual([]);
  expect(page.marks).toEqual([]);
  if (!(await isPhone(browser))) {
    expect(page.measured).toContain("relationship edge knows");
    expect(page.measured).toContain("relationship edge can_introduce");
  }
});

test("More connections reveals connected clusters and focuses the first added record", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await serve(browser, fullNetwork);
  await open(app, browser);
  const nodes = () =>
    browser.evaluate(() =>
      [...document.querySelectorAll("#networkCanvas [data-node]")].map((node) => node.getAttribute("data-node")),
    );
  const before = await nodes();
  expect(before).toHaveLength(12);
  const more = browser.locator("#networkMore");
  await more.focus();
  await browser.keyboard.press("Enter");
  const after = await nodes();
  expect(after).toHaveLength(24);
  expect(after.slice(0, 12)).toEqual(before);
  const active = await browser.evaluate(() => document.activeElement?.getAttribute("data-node") ?? null);
  expect(active).toBe(after[12] ?? "");
  for (let page = 24; page < 90; page += 12) await more.click();
  expect(await nodes()).toHaveLength(90);
  await expect(more).toBeHidden();
});

for (const [state, network] of states)
  test(`R1 Relationships fills a computer screen without scrolling when ${state}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    const read = await serve(browser, network);
    for (const viewport of computerSizes) {
      await browser.setViewport(viewport);
      await open(app, browser);
      const size = `${state} ${viewport.width}x${viewport.height}`;
      const list = await expectFits(browser, `${size} list`);
      expect(list.panes, size).toEqual(["list", "network", "intros"]);
      if (state === "full") {
        // Every pane outgrows its frame: each scrolls itself and shows its fold.
        expect(list.scrolling, size).toContain("#networkNodes");
        await browser.locator('#networkOwner [data-owner="dell"]').click();
        await expect(browser.locator("#networkCount")).toHaveText("45");
        const owned = await expectFits(browser, `${size} owner`);
        expect(owned.toolbar, `${size}: the toolbar stays put when an owner is chosen`).toEqual(list.toolbar);
        await browser.locator("#networkNodes [data-node]").first().click();
        await expect(browser.locator(".relationship-dialog")).toBeVisible();
        const opened = await expectFits(browser, `${size} dialog`);
        expect(opened.dialogInside, size).toBe(true);
        await browser.keyboard.press("Escape");
        await expect(browser.locator(".relationship-dialog")).toBeHidden();
        await browser.locator("#referralsTab").click();
        await expect(browser.locator("#networkReferrals .relationship-referral").first()).toBeVisible();
        const referrals = await expectFits(browser, `${size} referrals`);
        expect(referrals.panes, size).toEqual(["referrals"]);
        expect(referrals.toolbar, `${size}: the toolbar stays put across views`).toEqual(list.toolbar);
        await browser.locator("#graphTab").click();
        read.failing = true;
        await browser.locator("#networkRefresh").click();
        await expect(browser.locator("#networkNotice button")).toBeVisible();
        await expectFits(browser, `${size} outage`);
        read.failing = false;
      }
    }
  });

test("R1 Relationships filters by owner and keeps the choice in the address", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await serve(browser, fullNetwork);
  await open(app, browser);
  if (!(await browser.locator("#networkOwner").isVisible())) await browser.locator("#networkFilters > summary").click();
  const chip = (owner: string) => browser.locator(`#networkOwner [data-owner="${owner}"]`);
  await expect(chip("")).toHaveAttribute("aria-pressed", "true");
  await chip("dell").click();
  await expect(chip("dell")).toHaveAttribute("aria-pressed", "true");
  await expect(chip("")).toHaveAttribute("aria-pressed", "false");
  await expect(browser.locator("#networkCount")).toHaveText("45");
  expect(await browser.url()).toContain("owner=dell");
  await open(app, browser, "&owner=dell");
  if (!(await browser.locator("#networkOwner").isVisible())) await browser.locator("#networkFilters > summary").click();
  await expect(chip("dell")).toHaveAttribute("aria-pressed", "true");
  await expect(browser.locator("#networkCount")).toHaveText("45");
  await browser.locator("#networkReset").click();
  await expect(chip("")).toHaveAttribute("aria-pressed", "true");
  await expect(browser.locator("#networkCount")).toHaveText("90");
});

for (const [theme, assist] of [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const)
  test(`R1 Relationships filter links keep focus clear in ${theme} with Color Assist ${assist}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await browser.setViewport({ width: 1024, height: 768 });
    await serve(browser, fullNetwork);
    await open(app, browser);
    await browser.evaluate(
      ([theme, assist]) => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.dataset.colorAssist = assist;
        return null;
      },
      [theme, assist] as const,
    );
    await browser.locator("#networkReset").focus();
    for (const label of ["Vendors", "Clients"]) {
      await browser.keyboard.press("Tab");
      const focus = await browser.evaluate(() => {
        const link = document.activeElement;
        const strip = document.querySelector("#networkFilters > div");
        if (!(link instanceof HTMLElement) || !(strip instanceof HTMLElement)) return null;
        const bounds = link.getBoundingClientRect();
        const frame = strip.getBoundingClientRect();
        const style = getComputedStyle(link);
        const fold = getComputedStyle(strip, "::after");
        return {
          label: link.textContent?.trim(),
          visible: link.matches(":focus-visible"),
          outlineWidth: style.outlineWidth,
          outlineOffset: style.outlineOffset,
          scrollPadding: Number.parseFloat(getComputedStyle(strip).scrollPaddingInlineEnd) || 0,
          foldWidth: Number.parseFloat(fold.width),
          left: bounds.left - frame.left,
          right: frame.right - bounds.right - (fold.display === "block" ? Number.parseFloat(fold.width) : 0),
        };
      });
      expect(focus?.label).toContain(label);
      expect(focus?.visible).toBe(true);
      expect(focus?.outlineWidth).toBe("2px");
      expect(focus?.outlineOffset).toBe("-2px");
      expect(focus?.scrollPadding).toBeGreaterThanOrEqual(focus?.foldWidth ?? 0);
      expect(focus?.left).toBeGreaterThanOrEqual(-0.5);
      expect(focus?.right).toBeGreaterThanOrEqual(-0.5);
    }
  });

for (const [theme, assist] of [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const)
  test(`R1 Relationships holds WCAG AA contrast in ${theme} with Color Assist ${assist}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    const phone = await isPhone(browser);
    const read = await serve(browser, fullNetwork);
    // At the narrowest computer the filter row slides, so its fold shows too.
    if (!phone) await browser.setViewport({ width: 1024, height: 768 });
    await open(app, browser, "&owner=joe");
    await browser.evaluate(
      ([theme, assist]) => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.dataset.colorAssist = assist;
        return null;
      },
      [theme, assist] as const,
    );
    if (phone) await browser.locator("#networkFilters > summary").click();
    await expect(browser.locator('#networkOwner [aria-pressed="true"]')).toBeVisible();
    await browser.locator(`#networkNodes [data-node="${lenderId}"]`).click();
    await expect(browser.locator(".relationship-dialog")).toBeVisible();
    await settled(browser);
    const dialog = await contrast(browser);
    const dialogFocus = await walkFocus(browser, 6);
    await browser.locator(".relationship-dialog [data-review-introduction]").first().click();
    await expect(browser.locator(".introduction-review")).toBeVisible();
    await settled(browser);
    const review = await contrast(browser);
    const reviewFocus = await walkFocus(browser, 10);
    await browser.locator(".introduction-review [data-close]").click();
    await expect(browser.locator(".introduction-review")).toBeHidden();
    // A read that fails while the card is open says so inside the card, with a way back.
    read.failing = true;
    await browser.evaluate(() => {
      document.getElementById("networkRefresh")?.click();
      return null;
    });
    await expect(browser.locator(".relationship-dialog [data-retry-connections]")).toBeVisible();
    const dialogOutage = await contrast(browser);
    await browser.locator(".relationship-dialog [data-close-card]").click();
    await expect(browser.locator(".relationship-dialog")).toBeHidden();
    await expect(browser.locator("#networkNotice button")).toBeVisible();
    await settled(browser);
    const page = await contrast(browser);
    await browser.locator("#networkSearch").focus();
    const pageFocus = await walkFocus(browser, 48);
    for (const [name, result] of Object.entries({ page, dialog, review, dialogOutage })) {
      expect(result.text, `text under 4.5:1 on the ${name}`).toEqual([]);
      expect(result.marks, `edges, chosen marks and folds under 3:1 on the ${name}`).toEqual([]);
    }
    expect(page.measured, "the page's controls were measured").toEqual(
      expect.arrayContaining([
        "placeholder",
        "field edge",
        "chosen owner",
        "chosen tab",
        "button edge Retry",
        "button edge Refresh relationships",
        ...(phone ? [] : ["button edge Fit", "chosen row", "fold #networkNodes", "fold filters"]),
      ]),
    );
    expect(dialog.measured).toEqual(expect.arrayContaining(["button edge ×", "button edge Review introduction"]));
    expect(review.measured).toEqual(expect.arrayContaining(["field edge", "primary edge"]));
    expect(dialogOutage.measured).toEqual(expect.arrayContaining(["button edge Retry"]));
    const rings = [...pageFocus, ...dialogFocus, ...reviewFocus];
    expect(
      rings.filter((ring) => ring.problem),
      "focus rings that are missing, faint, clipped or like a chosen mark",
    ).toEqual([]);
    expect(rings.map((ring) => ring.kind)).toEqual(
      expect.arrayContaining([
        "input",
        "select",
        "chip",
        "button",
        "row",
        "summary",
        "textarea",
        "submit",
        ...(phone ? [] : ["node"]),
      ]),
    );
  });

test("R1 Relationships reads top to bottom on a phone and a small touch screen", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (!(await isPhone(browser))) return;
  await serve(browser, fullNetwork);
  for (const viewport of touchSizes) {
    await browser.setViewport(viewport);
    const size = `${viewport.width}x${viewport.height}`;
    // As the screen arrives, then with the stylesheets' touch rules on, as a touch screen reads them.
    await open(app, browser);
    expect(await sideways(browser), `${size} sideways`).toEqual({ page: 0, panes: [] });
    expect(await touchRules(browser), `${size}: touch rules switched on`).toEqual({ touch: "44px", rewritten: true });
    await settled(browser);
    expect(await sideways(browser), `${size} touch sideways`).toEqual({ page: 0, panes: [] });
    await browser.locator("#networkMoreNodes").focus();
    await browser.keyboard.press("Shift+Tab");
    const back = await underTabBar(browser);
    expect(back.row, `${size} reverse Tab lands on a Directory row`).toBe(true);
    expect(back.gap, `${size} reverse Tab row clears the sticky tab bar`).toBeGreaterThanOrEqual(0);
    const summary = browser.locator("#networkFilters > summary");
    if ((await summary.isVisible()) && !(await browser.locator("#networkTerritory").isVisible())) await summary.click();
    await expect(browser.locator("#networkTerritory")).toBeVisible();
    const page = await targets(browser);
    expect(page.small, `${size} controls under 44×44`).toEqual([]);
    expect(page.unreachable, `${size} controls out of reach`).toEqual([]);
    expect(page.measured, size).toEqual(
      expect.arrayContaining([
        "Name or practice",
        "Relationship kind",
        "All",
        "Clear filters",
        "Vendors",
        "Refresh relationships",
        "Network",
        "Example Vendor 001",
        "Show more",
      ]),
    );
    expect(await sideways(browser), `${size} filters open`).toEqual({ page: 0, panes: [] });
    await browser.locator(`#networkNodes [data-node="${lenderId}"]`).click();
    await expect(browser.locator(".relationship-dialog")).toBeVisible();
    await settled(browser);
    const card = await targets(browser);
    expect(card.small, `${size} card controls under 44×44`).toEqual([]);
    expect(card.measured, size).toEqual(
      expect.arrayContaining(["Close relationship", "Open vendor record", "Details"]),
    );
    await browser.locator(".relationship-dialog [data-review-introduction]").first().click();
    await expect(browser.locator(".introduction-review")).toBeVisible();
    await settled(browser);
    const review = await targets(browser);
    expect(review.small, `${size} review controls under 44×44`).toEqual([]);
    expect(review.measured, size).toEqual(
      expect.arrayContaining(["Close introduction review", "Request date", "Note", "Record requested introduction"]),
    );
    expect(review.sideways, `${size} review sideways`).toBe(0);
    await browser.locator(".introduction-review [data-close]").click();
    await browser.locator(".relationship-dialog [data-close-card]").click();
    await expect(browser.locator(".relationship-dialog")).toBeHidden();
  }
});

/** Whether focus sits on a Directory row, and how far that row's top edge clears the sticky tab bar, as drawn. */
function underTabBar(browser: Browser) {
  return browser.evaluate(() => {
    const row = document.activeElement;
    const bar = document.querySelector(".app-layout-tabbar");
    return {
      row: Boolean(row?.matches("#networkNodes .relationship-card")),
      gap: row && bar ? row.getBoundingClientRect().top - bar.getBoundingClientRect().bottom : -1,
    };
  });
}

/** The computer layout's geometry: scroll, the shell's inset, the toolbar, the panes' shared seam and their folds. */
function surfaceFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const surface = document.getElementById("main");
    if (!slot || !surface) throw Error("No Relationships surface");
    const box = surface.getBoundingClientRect();
    const region = slot.getBoundingClientRect();
    const inset = getComputedStyle(slot);
    const round = (value: number) => Math.round(value * 10) / 10;
    const shown = (node: Element | null): node is Element => Boolean(node?.checkVisibility());
    const panes = [
      ["list", ".relationship-directory"],
      ["network", ".relationship-graph-panel"],
      ["intros", ".relationship-intros"],
      ["referrals", "#referralsView"],
    ].filter(([, selector]) => shown(document.querySelector(selector ?? "")));
    const heads = [
      ".relationship-directory > h2",
      ".relationship-graph-head",
      ".relationship-intros > h2",
      "#referralsView > h2",
    ]
      .map((selector) => document.querySelector(selector))
      .filter(shown)
      .map((head) => head.getBoundingClientRect());
    const scrollers = ["#networkNodes", "#networkIntroductions", ".relationship-canvas", "#networkReferrals"]
      .map((selector) => [selector, document.querySelector(selector)] as const)
      .filter((entry): entry is readonly [string, Element] => shown(entry[1]));
    const tools = document.querySelector("#appToolsSlot > .relationship-filters");
    const toolItems = [
      document.getElementById("networkSearch"),
      document.querySelector("#networkFilters > div"),
      document.querySelector(".relationship-filters [data-layout-slot='status']"),
    ].filter(shown);
    const gradients = [...document.querySelectorAll("#main *, #main, #appToolsSlot *")].flatMap((node) =>
      [null, "::before", "::after"]
        .filter((pseudo) => getComputedStyle(node, pseudo).backgroundImage.includes("gradient"))
        .map((pseudo) => `${node.id || node.className} ${pseudo ?? ""}`),
    );
    const dialog = document.querySelector("dialog[open]")?.getBoundingClientRect();
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: slot.scrollHeight - slot.clientHeight,
      // The surface fills the region inside the shell's inset on every side.
      inset: [
        box.left - region.left - Number.parseFloat(inset.paddingLeft),
        box.top - region.top - Number.parseFloat(inset.paddingTop),
        region.right - box.right - Number.parseFloat(inset.paddingRight),
        region.bottom - box.bottom - Number.parseFloat(inset.paddingBottom),
      ].map(round),
      shellInset: Number.parseFloat(inset.paddingLeft),
      panes: panes.map(([name]) => name ?? ""),
      seam: new Set(heads.map((head) => round(head.bottom))).size,
      toolbar: (({ x, y, width, height }) => [x, y, width, height].map(round))(
        tools?.getBoundingClientRect() ?? new DOMRect(),
      ),
      toolRows: new Set(
        toolItems.map((item) => Math.round(item.getBoundingClientRect().top + item.getBoundingClientRect().height / 2)),
      ).size,
      spill: Math.max(0, ...scrollers.map(([, node]) => node.getBoundingClientRect().bottom - box.bottom)),
      contained: scrollers.every(([, node]) => getComputedStyle(node).overscrollBehaviorY === "contain"),
      paneSideways: scrollers.filter(([, node]) => node.scrollWidth > node.clientWidth).map(([selector]) => selector),
      scrolling: scrollers
        .filter(([, node]) => node.scrollHeight > node.clientHeight + 1)
        .map(([selector]) => selector),
      // A fold shows exactly where more lies below.
      folds: scrollers
        .filter(
          ([, node]) =>
            node.scrollHeight > node.clientHeight + 1 !== (getComputedStyle(node, "::after").display === "block"),
        )
        .map(([selector]) => selector),
      gradients,
      dialogInside: Boolean(
        dialog && dialog.top >= 0 && dialog.left >= 0 && dialog.bottom <= innerHeight && dialog.right <= innerWidth,
      ),
      clipped: [...document.querySelectorAll("#main :is(h2, button), #main .relationship-card > *")]
        .filter((node) => shown(node) && !node.matches(".sr-only") && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim()),
    };
  });
}
async function expectFits(browser: Browser, report: string) {
  let fit = await surfaceFit(browser);
  if (fit.folds.length) {
    await expect
      .poll(
        async () => {
          fit = await surfaceFit(browser);
          return fit.folds;
        },
        { message: `${report}: pane fold cues` },
      )
      .toEqual([]);
  }
  const all = `${report}: ${JSON.stringify(fit)}`;
  expect(fit.page, all).toBeLessThanOrEqual(0);
  expect(fit.sideways, all).toBeLessThanOrEqual(0);
  expect(fit.region, all).toBeLessThanOrEqual(0);
  expect(fit.shellInset, all).toBe(12);
  expect(fit.inset, all).toEqual([0, 0, 0, 0]);
  expect(fit.seam, all).toBe(1);
  expect(fit.toolRows, all).toBe(1);
  expect(fit.spill, all).toBeLessThanOrEqual(0);
  expect(fit.contained, all).toBe(true);
  expect(fit.paneSideways, all).toEqual([]);
  expect(fit.folds, all).toEqual([]);
  expect(fit.gradients, all).toEqual([]);
  expect(fit.clipped, all).toEqual([]);
  return fit;
}

/** Text at 4.5:1; field, button, chip and primary edges, chosen marks and folds at 3:1, against what they sit on. */
function contrast(browser: Browser) {
  return browser.evaluate(() => {
    const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    const channels = (color: string) => {
      if (!probe) return [0, 0, 0, 0];
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = "#000";
      probe.fillStyle = color;
      probe.fillRect(0, 0, 1, 1);
      return [...probe.getImageData(0, 0, 1, 1).data].map((value, index) => (index === 3 ? value / 255 : value));
    };
    const over = ([r = 0, g = 0, b = 0, a = 1]: number[], [br = 0, bg = 0, bb = 0]: number[]) => [
      r * a + br * (1 - a),
      g * a + bg * (1 - a),
      b * a + bb * (1 - a),
      1,
    ];
    const backdrop = (node: Element | null): number[] => {
      if (!node) return channels(getComputedStyle(document.body).backgroundColor);
      if (node instanceof SVGElement) {
        const rect = node.closest(".relationship-node")?.querySelector("rect");
        if (rect) return channels(getComputedStyle(rect).fill);
      }
      const own = channels(getComputedStyle(node).backgroundColor);
      return (own[3] ?? 0) >= 1 ? own : over(own, backdrop(node.parentElement));
    };
    const luminance = (rgb: number[]) =>
      rgb
        .slice(0, 3)
        .map((value) => {
          const c = value / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        })
        .reduce((sum, value, index) => sum + value * ([0.2126, 0.7152, 0.0722][index] ?? 0), 0);
    const ratio = (front: number[], back: number[]) => {
      const [high = 0, low = 0] = [luminance(over(front, back)), luminance(back)].sort((a, b) => b - a);
      return (high + 0.05) / (low + 0.05);
    };
    const shadow = (node: Element) =>
      getComputedStyle(node).boxShadow.match(/^(?:rgba?|color|oklab|oklch)\([^)]*\)/)?.[0] ?? "transparent";
    const dialog = document.querySelector("dialog[open]");
    const roots = dialog
      ? [dialog]
      : [...document.querySelectorAll("#main, #appToolsSlot > .relationship-filters, .relationship-tabs")];
    const all = (selector: string) =>
      roots
        .flatMap((root) => [...(root.matches(selector) ? [root] : []), ...root.querySelectorAll(selector)])
        .filter((node) => node.checkVisibility());
    const text = all("*")
      .filter(
        (node) =>
          !node.closest(".sr-only, [aria-hidden='true'], :disabled, option") &&
          node.getBoundingClientRect().width > 1 &&
          [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()),
      )
      .map((node) => {
        const style = getComputedStyle(node);
        const ink = node instanceof SVGElement ? style.fill : style.color;
        return { node, value: ratio(channels(ink), backdrop(node)) };
      })
      .filter(({ value }) => value < 4.5)
      .map(({ node, value }) => `${node.textContent?.trim().slice(0, 40)} ${value.toFixed(2)}`);
    type Mark = readonly [string, number];
    const edge = (name: string, node: Element, color = getComputedStyle(node).borderTopColor): Mark[] => {
      const style = getComputedStyle(node);
      const painted = Number.parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle !== "none";
      return [[name, painted ? ratio(channels(color), backdrop(node.parentElement)) : 0]];
    };
    const marks: Mark[] = [
      ...all("input:not([type='checkbox'], [type='hidden']), select, textarea").flatMap((field) =>
        edge("field edge", field),
      ),

      ...all("button:not(.relationship-card, .chip, [type='submit'], [role='tab'], :disabled)").flatMap((button) =>
        edge(
          `button edge ${button.textContent?.trim().split(":")[0] || button.getAttribute("aria-label") || ""}`,
          button,
        ),
      ),
      ...all("[type='submit']").flatMap((button) => edge("primary edge", button)),
      ...all("[role='tab'][aria-selected='true']").map(
        (tab): Mark => [
          "chosen tab",
          getComputedStyle(tab).outlineStyle === "none" || tab === document.activeElement
            ? ratio(channels(shadow(tab)), backdrop(tab))
            : 0,
        ],
      ),
      ...all(".relationship-edge").map((mark): Mark => {
        const style = getComputedStyle(mark);
        const color = channels(style.stroke);
        color[3] = (color[3] ?? 0) * Number(style.opacity);
        return [`relationship edge ${mark.getAttribute("data-kind") ?? "introducer"}`, ratio(color, backdrop(mark))];
      }),
      // A chosen mark is an inset edge or a fill, never an outline, so focus always shows around it.
      ...all(".chip[aria-pressed='true']").map(
        (chip): Mark => [
          "chosen owner",
          getComputedStyle(chip).outlineStyle === "none" || chip === document.activeElement
            ? ratio(channels(shadow(chip)), backdrop(chip))
            : 0,
        ],
      ),
      ...all(".relationship-card[aria-current='true']").map(
        (row): Mark => [
          "chosen row",
          getComputedStyle(row).outlineStyle === "none" || row === document.activeElement
            ? ratio(channels(shadow(row)), backdrop(row))
            : 0,
        ],
      ),
      ...all("#networkNodes, #networkIntroductions, .relationship-canvas, #networkReferrals")
        .filter((pane) => getComputedStyle(pane, "::after").display === "block")
        .map(
          (pane): Mark => [
            `fold #${pane.id || "networkCanvas"}`,
            ratio(channels(getComputedStyle(pane, "::after").borderTopColor), backdrop(pane)),
          ],
        ),
      ...all("#networkFilters > div")
        .filter((strip) => getComputedStyle(strip, "::after").display === "block")
        .map(
          (strip): Mark => [
            "fold filters",
            ratio(channels(getComputedStyle(strip, "::after").borderRightColor), backdrop(strip)),
          ],
        ),
    ];
    // A placeholder is text: full opacity and 4.5:1 against its field.
    const hints = all("[placeholder]").map((field) => {
      const hint = getComputedStyle(field, "::placeholder");
      return hint.opacity === "1" ? ratio(channels(hint.color), backdrop(field)) : 0;
    });
    return {
      text: [
        ...new Set(text),
        ...hints.filter((value) => value < 4.5).map((value) => `placeholder ${value.toFixed(2)}`),
      ],
      marks: marks.filter(([, value]) => value < 3).map(([name, value]) => `${name} ${value.toFixed(2)}`),
      measured: [...new Set([...marks.map(([name]) => name), ...(hints.length ? ["placeholder"] : [])])],
    };
  });
}

/**
 * Moves focus with Tab `steps` times and reads each ring as drawn: present, at 3:1 against the control's fill,
 * unlike any chosen mark, and inside every scrolling box around it.
 */
async function walkFocus(browser: Browser, steps: number) {
  const rings: { kind: string; name: string; problem: string | null }[] = [];
  for (let step = 0; step <= steps; step++) {
    // The first reading is the control focus starts on.
    if (step) await browser.keyboard.press("Tab");
    rings.push(
      await browser.evaluate(() => {
        const node = document.activeElement;
        const scoped = node?.closest("#main, #appToolsSlot, .relationship-tabs, dialog[open]");
        if (!node || !scoped || node.matches("[tabindex='-1']")) return { kind: "outside", name: "", problem: null };
        const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
        const channels = (color: string) => {
          if (!probe) return [0, 0, 0, 0];
          probe.clearRect(0, 0, 1, 1);
          probe.fillStyle = "#000";
          probe.fillStyle = color;
          probe.fillRect(0, 0, 1, 1);
          return [...probe.getImageData(0, 0, 1, 1).data].map((value, index) => (index === 3 ? value / 255 : value));
        };
        const over = ([r = 0, g = 0, b = 0, a = 1]: number[], [br = 0, bg = 0, bb = 0]: number[]) => [
          r * a + br * (1 - a),
          g * a + bg * (1 - a),
          b * a + bb * (1 - a),
          1,
        ];
        const backdrop = (el: Element | null): number[] => {
          if (!el) return channels(getComputedStyle(document.body).backgroundColor);
          const own = channels(getComputedStyle(el).backgroundColor);
          return (own[3] ?? 0) >= 1 ? own : over(own, backdrop(el.parentElement));
        };
        const luminance = (rgb: number[]) =>
          rgb
            .slice(0, 3)
            .map((value) => {
              const c = value / 255;
              return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            })
            .reduce((sum, value, index) => sum + value * ([0.2126, 0.7152, 0.0722][index] ?? 0), 0);
        const ratio = (front: number[], back: number[]) => {
          const [high = 0, low = 0] = [luminance(over(front, back)), luminance(back)].sort((a, b) => b - a);
          return (high + 0.05) / (low + 0.05);
        };
        const kind = node.matches(".relationship-node")
          ? "node"
          : node.matches(".relationship-card")
            ? "row"
            : node.matches(".chip")
              ? "chip"
              : node.matches("[type='submit']")
                ? "submit"
                : node.tagName.toLowerCase();
        const name = (node.getAttribute("aria-label") || node.textContent || node.getAttribute("placeholder") || "")
          .trim()
          .slice(0, 40);
        // A text field shows focus however it came; a date field's parts and picker hold focus where :focus-visible does not reach.
        const typed = node.matches("input:not([type='checkbox']), textarea");
        if (!node.matches(":focus-visible") && !(typed && node.matches(":focus-within")))
          return { kind, name, problem: "no focus-visible" };
        // The browser may leave a control half in view; the ring is judged with the control in view.
        node.scrollIntoView({ block: "nearest", inline: "nearest" });
        if (node instanceof SVGGElement) {
          const rect = node.querySelector("rect");
          const style = rect && getComputedStyle(rect);
          const strong = style && Number.parseFloat(style.strokeWidth) >= 2;
          const value = style
            ? Math.min(
                ratio(channels(style.stroke), channels(style.fill)),
                ratio(channels(style.stroke), backdrop(node.closest(".relationship-canvas"))),
              )
            : 0;
          const fg = getComputedStyle(document.documentElement).getPropertyValue("--fg");
          const unlike = Boolean(style) && channels(style?.stroke ?? "").join() !== channels(fg).join();
          return { kind, name, problem: strong && value >= 3 && unlike ? null : `node ring ${value.toFixed(2)}` };
        }
        const style = getComputedStyle(node);
        const width = Number.parseFloat(style.outlineWidth);
        if (style.outlineStyle === "none" || width < 2)
          return { kind, name, problem: `outline ${style.outlineStyle} ${width}` };
        // An inner ring sits on the control's fill; an outer ring on what is around the control.
        const offset = Number.parseFloat(style.outlineOffset);
        const ring = channels(style.outlineColor);
        const value = Math.min(
          ...(offset + width > 0 ? [ratio(ring, backdrop(node.parentElement))] : []),
          ...(offset < 0 ? [ratio(ring, backdrop(node))] : []),
        );
        if (value < 3) return { kind, name, problem: `ring ${value.toFixed(2)}` };
        const chosen = getComputedStyle(node).boxShadow.match(/^(?:rgba?|color|oklab|oklch)\([^)]*\)/)?.[0];
        if (chosen && channels(chosen).join() === channels(style.outlineColor).join())
          return { kind, name, problem: "ring looks chosen" };
        // The ring's outer edge must sit inside every box that clips it.
        const reach = offset + width;
        const own = node.getBoundingClientRect();
        const edge = {
          top: own.top - reach,
          left: own.left - reach,
          bottom: own.bottom + reach,
          right: own.right + reach,
        };
        for (let parent = node.parentElement; parent; parent = parent.parentElement) {
          const clip = getComputedStyle(parent);
          if (clip.overflowX === "visible" && clip.overflowY === "visible") continue;
          const box = parent.getBoundingClientRect();
          const inner = {
            top: box.top + parent.clientTop,
            left: box.left + parent.clientLeft,
            bottom: box.top + parent.clientTop + parent.clientHeight,
            right: box.left + parent.clientLeft + parent.clientWidth,
          };
          // clientWidth and clientHeight round, so a ring flush with the edge may read up to 1px over it.
          if (
            edge.top < inner.top - 1 ||
            edge.left < inner.left - 1 ||
            edge.bottom > inner.bottom + 1 ||
            edge.right > inner.right + 1
          )
            return { kind, name, problem: `ring clipped by ${parent.id || parent.className || parent.tagName}` };
        }
        return { kind, name, problem: null };
      }),
    );
  }
  return rings.filter((ring) => ring.kind !== "outside");
}

/** Horizontal overflow of the page and of each pane on it. */
function sideways(browser: Browser) {
  return browser.evaluate(() => ({
    page: Math.max(0, document.documentElement.scrollWidth - innerWidth),
    panes: [
      ...document.querySelectorAll(
        "#main, #main section, #networkNodes, #networkIntroductions, #networkReferrals, .relationship-canvas, #appToolsSlot",
      ),
    ]
      .filter((pane) => pane.checkVisibility() && pane.scrollWidth > pane.clientWidth)
      .map((pane) => pane.id || pane.className),
  }));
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

/** Every visible control and standalone link: its name, any under 44×44 and any a tap cannot reach. */
function targets(browser: Browser) {
  return browser.evaluate(() => {
    const dialog = document.querySelector("dialog[open]");
    const controls = (
      dialog
        ? [...dialog.querySelectorAll("button, a, input, select, textarea, summary")]
        : [
            ...document.querySelectorAll(
              "#appToolsSlot > .relationship-filters :is(button, a, input, select, summary), .relationship-tabs button, #main :is(button, a, input, select, textarea, summary, [tabindex='0'])",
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
        node.querySelector(".relationship-card > strong, :scope > strong")?.textContent ||
        node.getAttribute("aria-label") ||
        field?.getAttribute("placeholder") ||
        label ||
        node.textContent ||
        ""
      ).trim();
    };
    const small = controls
      .map((node) => ({ node, box: node.getBoundingClientRect() }))
      .filter(({ box }) => box.width < 44 || box.height < 44)
      .map(({ node, box }) => `${name(node)} ${Math.round(box.width)}×${Math.round(box.height)}`);
    // A tap lands on the control itself once it is scrolled to the middle of the screen.
    const unreachable = controls.filter((node) => {
      node.scrollIntoView({ block: "center", inline: "center" });
      const box = node.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return !hit || !(node === hit || node.contains(hit) || hit.contains(node));
    });
    return {
      measured: [...new Set(controls.map(name))],
      small,
      unreachable: unreachable.map(name),
      sideways: dialog ? dialog.scrollWidth - dialog.clientWidth : 0,
    };
  });
}
