import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import {
  marketingBrain,
  marketingBrief,
  marketingPaths,
  marketingPreviewHtml,
  marketingQueue,
  marketingReel,
  marketingScorecard,
  marketingSlideSvg,
  marketingSyncs,
  marketingTemplates,
  marketingWeek,
} from "../fixtures/marketing-spatial.ts";
import { isPhone, reverseTabCovers, settled, spatialTest } from "./spatial.ts";

const test = spatialTest();
type App = { open(path: string): Promise<void>; baseUrl?: string | undefined };
const spatial = { tags: ["regression", "spatial"], requires: ["browser"], retries: 0 };

// The earliest drafted post the reader owns, so Mine selects it on arrival.
const draftedCarousel = "00000000-0000-4000-8000-000000000007";
const pane = '[aria-label="Review workspace"]';
const computerSizes = [
  { width: 1024, height: 768 },
  { width: 1280, height: 640 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];
const phoneSizes = [
  { width: 390, height: 844 },
  { width: 320, height: 568 },
  { width: 700, height: 900 },
  { width: 740, height: 390 },
  { width: 844, height: 390 },
];

async function stubMarketing(
  app: App,
  browser: Browser,
  {
    queue = marketingQueue,
    brief = marketingBrief,
  }: { queue?: typeof marketingQueue; brief?: typeof marketingBrief } = {},
) {
  const origin = new URL(app.baseUrl ?? "").origin;
  await browser.route(new RegExp(`^${origin}/api/engine/marketing/`), (route) => {
    const url = new URL(route.request.url);
    const path = url.pathname;
    if (path === marketingPaths.queue)
      return route.fulfill({
        json:
          url.searchParams.get("week") === marketingWeek
            ? queue
            : { ...queue, week_start: url.searchParams.get("week"), posts: [], linkedin_day_7: [] },
      });
    if (path === marketingPaths.syncs) return route.fulfill({ json: marketingSyncs });
    if (path === marketingPaths.week) return route.fulfill({ json: brief });
    if (path === marketingPaths.brain) return route.fulfill({ json: marketingBrain });
    if (path === marketingPaths.templates) return route.fulfill({ json: marketingTemplates });
    if (path === marketingPaths.scorecard) return route.fulfill({ json: marketingScorecard });
    if (path === "/api/engine/marketing/accounts") return route.fulfill({ json: { accounts: [] } });
    if (marketingPaths.preview.test(path))
      return route.fulfill({ contentType: "text/html", body: marketingPreviewHtml });
    if (marketingPaths.media.test(path))
      return route.fulfill({ contentType: "image/svg+xml", body: marketingSlideSvg });
    return route.fulfill({ status: 404, json: { error: "not_found" } });
  });
}

async function openMarketing(app: App, browser: Browser, query: string) {
  await app.open(`/marketing?mode=live${query ? `&${query}` : ""}`);
  await expect(browser.locator("#marketingBand > *").first()).toBeVisible();
  await expect(browser.locator("#marketing-panel .marketing-state")).toHaveCount(0);
}

/** Desktop states: the address and what is open after it loads. */
const computerStates = [
  ["Mine calendar", "", "selected"],
  ["Mine list", "view=list", "selected"],
  ["Video review", `post=${marketingReel}`, "selected"],
  ["All partners calendar", "partner=all", "summary"],
  ["LinkedIn day 7", "tab=linkedin", null],
  ["Campaign Book", "tab=templates", null],
  ["Scorecard", "tab=scorecard", null],
  ["Brain & voice", "tab=brain", null],
] as const;

for (const [state, query, opens] of computerStates)
  test(`Marketing ${state} fills a computer screen without scrolling`, spatial, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await stubMarketing(app, browser);
    for (const viewport of computerSizes) {
      await browser.setViewport(viewport);
      await openMarketing(app, browser, query);
      if (opens === "selected") await expect(browser.locator(pane)).toBeVisible();
      if (opens === "summary") await expect(browser.locator('[aria-label="Week summary"]')).toBeVisible();
      await settled(browser);
      const report = `${state} ${viewport.width}x${viewport.height}`;
      const fit = await marketingFit(browser);
      const detail = `${report}: ${JSON.stringify(fit)}`;
      expect(fit.page, detail).toBeLessThanOrEqual(0);
      expect(fit.sideways, detail).toBeLessThanOrEqual(0);
      expect(fit.clipped, detail).toEqual([]);
      expect(fit.band, detail).toBe(40);
      expect(fit.wrappedTimes, detail).toEqual([]);
      // From 1280px the whole week and every band control show without scrolling inside their frames.
      if (viewport.width >= 1280) expect(fit.hiddenSideways, detail).toEqual({ week: 0, scope: 0 });
      if (!opens) continue;
      expect(fit.dock, detail).toBe(viewport.width >= 1600 ? 432 : 400);
      expect(new Set(fit.columns).size, detail).toBeLessThanOrEqual(1);
      expect(
        fit.columns.every((width) => width >= 88),
        detail,
      ).toBe(true);
      if (opens !== "selected") continue;
      expect(fit.selected, detail).toBe(1);
      expect(fit.selectedInView, detail).toBe(true);
      expect(fit.primary, detail).toBe(1);
      if (state === "Mine calendar" && viewport.width === 1440) {
        const qualityCut = await browser.evaluate(() => {
          const body = document.querySelector(".marketing-detail > .v2-pane-body")?.getBoundingClientRect();
          const row = document.querySelector(".marketing-quality > summary")?.getBoundingClientRect();
          if (!body || !row) throw Error("Missing the Quality row");
          return row.top < body.bottom && row.bottom > body.bottom;
        });
        expect(qualityCut, detail).toBe(false);
      }
      if (state === "Mine calendar" && viewport.width === 1280 && viewport.height === 640) {
        const preview = await browser.evaluate(() => {
          const thumbs = document.querySelector(".marketing-thumbs");
          const slide = document.querySelector(".marketing-slide img");
          const caption = document.querySelector(".marketing-caption");
          const actions = document.querySelector(".marketing-preview-actions");
          const annotate = [...(actions?.querySelectorAll("button") ?? [])].find(
            (button) => button.textContent?.trim() === "Annotate image",
          );
          const leading = actions?.querySelector("button");
          if (!thumbs || !slide || !caption || !annotate || !leading) throw Error("Missing the preview controls");
          const box = thumbs.getBoundingClientRect();
          const end = box.left + thumbs.clientWidth;
          const partial = [...thumbs.querySelectorAll("button")].some((button) => {
            const rect = button.getBoundingClientRect();
            return (rect.left < end && rect.right > end) || (rect.left < box.left && rect.right > box.left);
          });
          const leadingEdge = leading.classList.contains("v2-btn--quiet")
            ? leading.getBoundingClientRect().left + parseFloat(getComputedStyle(leading).paddingInlineStart)
            : leading.getBoundingClientRect().left;
          return {
            partial,
            overlap: box.top - slide.getBoundingClientRect().bottom,
            labelOffset: leadingEdge - caption.getBoundingClientRect().left,
          };
        });
        await expect(browser.locator('[data-post-card][aria-current="true"] .marketing-tile-words')).toHaveText(
          "Second office",
        );
        const artwork = await browser.evaluate(() => {
          const slide = document.querySelector(".marketing-slide img")?.getBoundingClientRect();
          const quality = document.querySelector(".marketing-quality > summary")?.getBoundingClientRect();
          const actions = document.querySelector(".marketing-detail .v2-pane-actions")?.getBoundingClientRect();
          if (!slide || !quality || !actions) throw Error("Missing artwork or review controls");
          return { height: slide.height, gap: actions.top - quality.bottom, clear: quality.top >= slide.bottom };
        });
        expect(artwork.height).toBeGreaterThanOrEqual(200);
        expect(artwork.gap).toBeGreaterThanOrEqual(0);
        expect(artwork.clear).toBe(true);
        expect(preview.partial, JSON.stringify(preview)).toBe(false);
        expect(preview.overlap).toBeGreaterThanOrEqual(0);
        expect(Math.abs(preview.labelOffset)).toBeLessThanOrEqual(1);
      }
      await browser.keyboard.press("Escape");
      await expect(browser.locator(pane)).toHaveCount(0);
      await expect(browser.locator('[aria-label="Week summary"]')).toBeVisible();
    }
  });

test("Marketing keeps the LinkedIn sign-in warning whole in the compact band", spatial, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubMarketing(app, browser);
  // The sign-in warning keeps its name even when the controls sit closer together.
  await browser.setViewport({ width: 1540, height: 900 });
  await openMarketing(app, browser, "");
  await settled(browser);
  const band = await browser.evaluate(() => {
    const host = document.getElementById("marketingBand");
    const label = host?.querySelector(".marketing-band-label");
    return {
      glyph: host?.classList.contains("is-glyph") ?? true,
      label: label?.checkVisibility() ? label.textContent : null,
      title: host?.querySelector(".marketing-warning")?.getAttribute("title") ?? null,
      sideways: host ? host.scrollWidth - host.clientWidth : null,
    };
  });
  const divider = await browser.evaluate(() => {
    const strip = document.querySelector(".marketing-views + .marketing-strip");
    const scope = strip?.querySelector(".marketing-scope");
    if (!strip || !scope || !strip.previousElementSibling) throw Error("Missing the scope controls");
    return {
      width: getComputedStyle(strip, "::before").inlineSize,
      gap: scope.getBoundingClientRect().left - strip.previousElementSibling.getBoundingClientRect().right,
    };
  });
  expect(divider.width).toBe("1px");
  expect(divider.gap).toBeGreaterThanOrEqual(8);
  expect(band, JSON.stringify(band)).toEqual({
    glyph: false,
    label: "Sign in to LinkedIn",
    title: "Sign in to LinkedIn",
    sideways: 0,
  });
});

/** A busy month: an X account with a long handle and two dozen audiences without a post. */
const busyQueue = {
  ...marketingQueue,
  accounts: [
    ...marketingQueue.accounts,
    ...marketingQueue.accounts.slice(0, 1).map((account) => ({
      ...account,
      id: "00000000-0000-4000-8000-000000000917",
      platform: "x",
      handle: "demo-avery-x-account-with-a-very-long-handle-for-wrapping",
    })),
  ],
};
const busyBrief = {
  ...marketingBrief,
  cold: {
    practice_types: Array.from({ length: 10 }, (_, index) => `demo_practice_type_${index + 1}`),
    practice_stages: Array.from({ length: 5 }, (_, index) => `demo_stage_${index + 1}`),
    markets: Array.from({ length: 10 }, (_, index) => ({
      id: `00000000-0000-4000-8000-0000000009${String(60 + index)}`,
      name: `Demo Market ${index + 1}`,
    })),
  },
};

test("Marketing Scorecard sections never overlap or spill into each other", spatial, async ({ app, browser }) => {
  await stubMarketing(app, browser, { queue: busyQueue, brief: busyBrief });
  const sizes = (await isPhone(browser))
    ? [{ width: 390, height: 844 }]
    : [
        { width: 1280, height: 640 },
        { width: 1440, height: 900 },
        { width: 1920, height: 1080 },
      ];
  for (const viewport of sizes) {
    await browser.setViewport(viewport);
    await openMarketing(app, browser, "tab=scorecard");
    await expect(browser.locator('.marketing-scorecard [aria-label="Cold audiences"]')).toBeVisible();
    for (const summary of await browser.locator(".marketing-score-cold summary").all()) await summary.click();
    await settled(browser);
    const layout = await browser.evaluate(() => {
      const sections = [...document.querySelectorAll(".marketing-scorecard > section")];
      const boxes = sections.map((node) => ({
        name: node.getAttribute("aria-label"),
        box: node.getBoundingClientRect(),
      }));
      const overlaps = boxes.flatMap((a, index) =>
        boxes
          .slice(index + 1)
          .filter(
            (b) =>
              a.box.left < b.box.right - 1 &&
              b.box.left < a.box.right - 1 &&
              a.box.top < b.box.bottom - 1 &&
              b.box.top < a.box.bottom - 1,
          )
          .map((b) => `${a.name} × ${b.name}`),
      );
      const spills = boxes.flatMap(({ name, box }, index) =>
        [...(sections[index]?.querySelectorAll("*") ?? [])]
          .filter((node) => node.checkVisibility())
          .map((node) => node.getBoundingClientRect())
          .filter(
            (rect) =>
              rect.width > 0 &&
              (rect.left < box.left - 1 ||
                rect.right > box.right + 1 ||
                rect.top < box.top - 1 ||
                rect.bottom > box.bottom + 1),
          )
          .map(() => name),
      );
      return {
        overlaps,
        spills: [...new Set(spills)],
        sideways: document.documentElement.scrollWidth - innerWidth,
        sections: boxes.map(({ name }) => name),
      };
    });
    const report = `Scorecard ${viewport.width}x${viewport.height}: ${JSON.stringify(layout)}`;
    expect(layout.sections.slice(0, 2), report).toEqual(["Results", "Channel rankings"]);
    expect(layout.overlaps, report).toEqual([]);
    expect(layout.spills, report).toEqual([]);
    expect(layout.sideways, report).toBeLessThanOrEqual(0);
  }
});

/** Gives the stubbed Reel its 9:16 shape, then turns on Safe zones and the Feed preview. */
async function reviewReel(browser: Browser) {
  await browser.evaluate((pane) => {
    const video = document.querySelector(`${pane} video`);
    if (!video) throw new Error("No video in the review pane");
    Object.defineProperty(video, "videoWidth", { configurable: true, value: 1080 });
    Object.defineProperty(video, "videoHeight", { configurable: true, value: 1920 });
    video.dispatchEvent(new Event("loadedmetadata"));
    return null;
  }, pane);
  await browser.locator(pane).getByRole("button", { name: "Safe zones", exact: true }).click();
  await expect(browser.locator(`${pane} .marketing-safe-zones`)).toBeVisible();
  await browser.locator(`${pane} fieldset[aria-label="Preview"] .v2-segment`).nth(1).click();
  await expect(browser.locator(`${pane} .marketing-fold-more`)).toBeVisible();
  await settled(browser);
}

test(
  "Marketing Video review keeps Safe zones and Feed inside the dock and the phone sheet",
  spatial,
  async ({ app, browser }) => {
    await stubMarketing(app, browser);
    if (!(await isPhone(browser))) {
      for (const viewport of computerSizes) {
        await browser.setViewport(viewport);
        await openMarketing(app, browser, `post=${marketingReel}`);
        await expect(browser.locator(`${pane} video`)).toHaveCount(1);
        await reviewReel(browser);
        const fit = await marketingFit(browser);
        const detail = `Video review ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
        expect(await safeZoneInk(browser), detail).toEqual([]);
        expect(fit.page, detail).toBeLessThanOrEqual(0);
        expect(fit.sideways, detail).toBeLessThanOrEqual(0);
        expect(fit.clipped, detail).toEqual([]);
        expect(fit.dock, detail).toBe(viewport.width >= 1600 ? 432 : 400);
      }
      return;
    }
    for (const viewport of phoneSizes.slice(0, 2)) {
      await browser.setViewport(viewport);
      await openMarketing(app, browser, "");
      await browser.locator(`[data-post-card="${marketingReel}"]`).click();
      await expect(browser.locator(`dialog${pane} video`)).toHaveCount(1);
      await reviewReel(browser);
      const sheet = await marketingPhone(browser);
      const report = `Video review sheet ${viewport.width}x${viewport.height}: ${JSON.stringify(sheet)}`;
      expect(sheet.sideways, report).toBeLessThanOrEqual(0);
      expect(sheet.small, report).toEqual([]);
      expect(sheet.clipped, report).toEqual([]);
      expect(sheet.sheet, report).toEqual({
        inView: true,
        fullWidth: true,
        actions: ["Approve", "Edit", "Skip this week"],
      });
    }
  },
);

/** Safe-zone names under 4.5:1 against the surface they sit on; the video frame behind them can be any colour. */
function safeZoneInk(browser: Browser) {
  return browser.evaluate(() => {
    const probe = document.createElement("canvas").getContext("2d");
    const rgb = (color: string) => {
      if (!probe) return [0, 0, 0, 0];
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = color;
      probe.fillRect(0, 0, 1, 1);
      return [...probe.getImageData(0, 0, 1, 1).data];
    };
    const luminance = (color: string) => {
      const [r, g, b] = rgb(color).map((value) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
    };
    return [...document.querySelectorAll(".marketing-safe-zones > span > span")]
      .map((node) => {
        const style = getComputedStyle(node);
        const [opaque] = rgb(style.backgroundColor).slice(3);
        const [high, low] = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => b - a);
        return { text: node.textContent, opaque: opaque === 255, ratio: ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05) };
      })
      .filter(({ opaque, ratio }) => !opaque || ratio < 4.5)
      .map(({ text, ratio }) => `${text} ${ratio.toFixed(2)}`);
  });
}

function marketingFit(browser: Browser) {
  return browser.evaluate(() => {
    const selected = document.querySelector('[data-post-card][aria-current="true"]');
    const frame = selected?.closest(".marketing-week-scroll")?.getBoundingClientRect();
    const card = selected?.getBoundingClientRect();
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      band: Math.round(document.querySelector(".app-layout-tabbar")?.getBoundingClientRect().height ?? 0),
      dock: Math.round(document.querySelector(".marketing-dock")?.getBoundingClientRect().width ?? 0),
      columns: [...document.querySelectorAll(".marketing-day-column")].map((day) =>
        Math.round(day.getBoundingClientRect().width),
      ),
      hiddenSideways: Object.fromEntries(
        (
          [
            ["week", ".marketing-week-scroll"],
            ["scope", ".marketing-scope"],
          ] as const
        ).map(([name, selector]) => {
          const node = document.querySelector(selector);
          return [name, node ? node.scrollWidth - node.clientWidth : 0];
        }),
      ),
      // A post's time is one line; a second line would split "9:00" from "AM".
      wrappedTimes: [...document.querySelectorAll(".marketing-time")]
        .filter((node) => node.getClientRects().length > 1 || node.getBoundingClientRect().height > 24)
        .map((node) => node.textContent),
      selected: document.querySelectorAll('[data-post-card][aria-current="true"]').length,
      selectedInView: Boolean(card && frame && card.left >= frame.left - 1 && card.right <= frame.right + 1),
      primary: [...document.querySelectorAll(".v2-btn--primary")].filter((node) => node.checkVisibility()).length,
      clipped: [...document.querySelectorAll("#marketing-panel :is(button, h2, h3, legend, label)")]
        .filter(
          (node) =>
            node.checkVisibility() &&
            // Text kept only for screen readers is a 1px box, not a clipped label.
            node.clientWidth > 1 &&
            node.scrollWidth > node.clientWidth + 1,
        )
        .map((node) => node.textContent?.trim().slice(0, 40)),
    };
  });
}

for (const [theme, assist] of [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const)
  test(
    `Marketing holds WCAG AA contrast in ${theme} with Color Assist ${assist}`,
    spatial,
    async ({ app, browser }) => {
      const phone = await isPhone(browser);
      await stubMarketing(app, browser);
      if (!phone) await browser.setViewport({ width: 1440, height: 900 });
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
        const { text, marks, names } = await marketingContrast(browser);
        expect(text, `text under 4.5:1 in ${state}`).toEqual([]);
        expect(
          marks,
          `fields, chosen controls, the selected post, today and focus rings under 3:1 in ${state}`,
        ).toEqual([]);
        measured.push(...names);
      };
      await openMarketing(app, browser, "");
      await check("the Mine calendar");
      await browser.locator(`[data-post-card="${draftedCarousel}"]`).click();
      await expect(browser.locator(pane)).toBeVisible();
      await check("the selected drafted post");
      await browser.locator(".marketing-quality > summary").click();
      await browser.locator(".marketing-checks summary").nth(2).click();
      await browser.locator(`${pane} .v2-pane-actions .v2-btn--secondary`).first().click();
      await browser.locator("#marketing-caption").fill("Demo post 7, shorter.");
      await expect(browser.locator(".marketing-diff ins").first()).toBeVisible();
      await check("the selected post being edited");
      await browser.keyboard.press("Escape");
      await openMarketing(app, browser, "partner=all");
      await check("the team snapshot");
      await openMarketing(app, browser, "tab=linkedin");
      await expect(browser.locator(".marketing-numbers input").first()).toBeVisible();
      await check("LinkedIn day 7 numbers");
      await openMarketing(app, browser, "tab=templates");
      await check("the Campaign Book");
      await openMarketing(app, browser, "tab=scorecard");
      await check("Scorecard");
      await openMarketing(app, browser, "tab=brain");
      await browser.locator(".marketing-brain-tools").getByRole("button", { name: "Add rule", exact: true }).click();
      await expect(browser.locator("form[aria-label='Add rule'] select")).toBeVisible();
      await check("the Add rule form");
      // A phone opens a post in a modal sheet, so its tile is never chosen behind an open page.
      const marks = ["chosen segment", "chosen tab", "field edge", "focus ring", "today"];
      expect([...new Set(measured)].sort(), "every open control was measured").toEqual(
        (phone ? marks : [...marks, "chosen post"]).sort(),
      );
    },
  );

/** Text against what is behind it; fields, chosen controls, the selected post and today against their surface. */
function marketingContrast(browser: Browser) {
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
    const roots = ["marketing", "marketingHeader", "marketingTabs", "marketingBand"].map((id) =>
      document.getElementById(id),
    );
    // An open phone sheet is modal, so only its controls can take focus.
    const sheet = document.querySelector("dialog.marketing-sheet[open]");
    const pick = (selector: string) =>
      (sheet ? [sheet] : roots)
        .flatMap((root) => [...(root?.querySelectorAll(selector) ?? [])])
        .filter((node) => node.checkVisibility());
    const outside = (node: Element, color: string) => ratio(channels(color), backdrop(node.parentElement));
    const inside = (node: Element, color: string) => ratio(channels(color), backdrop(node));
    const shadow = (node: Element) =>
      getComputedStyle(node).boxShadow.match(/(rgba?|oklab|oklch|color)\([^)]*\)/)?.[0] ?? "transparent";
    /** Focuses each control as a keyboard would; its ring must show and clear 3:1. */
    const focusRings = () => {
      const before = document.activeElement;
      const rings = pick("button, a[href], input, select, textarea, summary")
        .filter((node) => !node.matches(":disabled"))
        .map((node): [string, Element, number] => {
          if (!(node instanceof HTMLElement)) return ["focus ring", node, 0];
          node.focus({ preventScroll: true });
          node.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
          // A v2 card eases its inset ring in; read the ring it settles on.
          for (const animation of node.getAnimations()) animation.finish();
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
          !node.closest(".sr-only, [aria-hidden='true'], :disabled, iframe") &&
          [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()),
      )
      .map((node) => ({ node, value: ratio(channels(getComputedStyle(node).color), backdrop(node)) }))
      .filter(({ value }) => value < 4.5)
      .map(({ node, value }) => `${node.textContent?.trim().slice(0, 40)} ${value.toFixed(2)}`);
    const marks: [string, Element, number][] = [
      ...pick(".v2-field:not(:disabled)").map((node): [string, Element, number] => [
        "field edge",
        node,
        outside(node, getComputedStyle(node).borderTopColor),
      ]),
      ...pick('.v2-segment[aria-pressed="true"]').map((node): [string, Element, number] => [
        "chosen segment",
        node,
        outside(node, shadow(node)),
      ]),
      ...pick('[role="tab"][aria-selected="true"]').map((node): [string, Element, number] => [
        "chosen tab",
        node,
        outside(node, shadow(node)),
      ]),
      ...pick('[data-post-card][aria-current="true"]').map((node): [string, Element, number] => [
        "chosen post",
        node,
        inside(node, shadow(node)),
      ]),
      ...pick('[aria-current="date"] .marketing-date').map((node): [string, Element, number] => [
        "today",
        node,
        outside(node, getComputedStyle(node).backgroundColor),
      ]),
      ...focusRings(),
    ];
    return {
      text: [...new Set(text)],
      marks: marks
        .filter(([, , value]) => value < 3)
        .map(([name, node, value]) => `${name} ${node.textContent?.trim().slice(0, 30)} ${value.toFixed(2)}`),
      names: [...new Set(marks.map(([name]) => name))],
    };
  });
}

test("Marketing reads as an agenda on a phone and a small touch screen", spatial, async ({ app, browser }) => {
  if (!(await isPhone(browser))) return;
  await stubMarketing(app, browser);
  for (const viewport of phoneSizes)
    for (const query of [
      "",
      "partner=all",
      "view=list",
      "tab=linkedin",
      "tab=templates",
      "tab=scorecard",
      "tab=brain",
    ]) {
      await browser.setViewport(viewport);
      await openMarketing(app, browser, query);
      await settled(browser);
      const report = `${viewport.width}x${viewport.height} ${query || "Mine agenda"}`;
      const phone = await marketingPhone(browser);
      expect(phone.sideways, `${report}: ${JSON.stringify(phone)}`).toBeLessThanOrEqual(0);
      // A wider window with a fine pointer gets the computer layout: compact controls and the week in columns.
      const touch = viewport.width <= 760;
      if (touch) expect(phone.small, report).toEqual([]);
      if (touch && viewport.width >= 375 && query === "") {
        const gap = await browser.evaluate(() => {
          const views = document.querySelector(".marketing-views")?.getBoundingClientRect();
          const strip = document.querySelector(".marketing-strip")?.getBoundingClientRect();
          if (!views || !strip) throw Error("Missing Marketing's phone controls");
          return strip.top - views.bottom;
        });
        expect(gap, report).toBeGreaterThanOrEqual(8);
        expect(gap, report).toBeLessThanOrEqual(10);
        if (viewport.width === 390) {
          const fit = await browser.evaluate(() => {
            const tabs = document.querySelector(".marketing-tabs");
            const strip = document.querySelector(".marketing-strip");
            if (!tabs || !strip) throw Error("Missing Marketing's phone controls");
            return { tabs: getComputedStyle(tabs).overflowX, tools: strip.scrollWidth - strip.clientWidth };
          });
          expect(fit, report).toEqual({ tabs: "auto", tools: 0 });
        }
      }
      // Week and view, one strip of review and Filter, and a warning only when a sync broke;
      // a 320px phone has no room for the view switch beside the week.
      if (touch && viewport.width >= 375)
        expect(phone.bandRows, `${report}: ${JSON.stringify(phone)}`).toBeLessThanOrEqual(3);
      expect(phone.clipped, report).toEqual([]);
      expect(phone.lastCovered, `${report}: ${JSON.stringify(phone)}`).toBe(false);
      if (query === "partner=all") expect(phone.snapshotCards, report).toBe(true);
      if (!touch || (query !== "" && query !== "view=list")) continue;
      expect(phone.thumbs, report).toBe(48);
      await browser.locator(`[data-post-card="${draftedCarousel}"]`).click();
      await expect(browser.locator(`dialog${pane}`)).toBeVisible();
      await settled(browser);
      const sheet = await marketingPhone(browser);
      expect(sheet.sheet, `${report} open: ${JSON.stringify(sheet)}`).toEqual({
        inView: true,
        fullWidth: true,
        actions: ["Approve", "Edit", "Skip this week"],
      });
      expect(sheet.small, report).toEqual([]);
      await browser.locator(`${pane} .v2-pane-band [aria-label="Close"]`).click();
      await expect(browser.locator(pane)).toHaveCount(0);
      await expect(browser.locator(`[data-post-card="${draftedCarousel}"]`)).toBeFocused();
    }
});

function marketingPhone(browser: Browser) {
  return browser.evaluate(() => {
    const visible = (node: Element) => node.checkVisibility();
    const menu = document.getElementById("appShell");
    const menuTop =
      menu && getComputedStyle(menu).position === "fixed" ? menu.getBoundingClientRect().top : innerHeight;
    const floor = menuTop > innerHeight / 2 ? menuTop : innerHeight;
    const sheet = document.querySelector('dialog[aria-label="Review workspace"]');
    const sheetBox = sheet?.getBoundingClientRect();
    const rows = [
      ...document.querySelectorAll("[data-post-card], .marketing-linkedin-list > li, .marketing-template"),
    ].filter(visible);
    const last = rows.at(-1);
    last?.scrollIntoView({ block: "end", behavior: "instant" });
    const lastBox = last?.getBoundingClientRect();
    const roots = ["marketing", "marketingHeader", "marketingTabs", "marketingBand"].map((id) =>
      document.getElementById(id),
    );
    return {
      sideways: document.documentElement.scrollWidth - innerWidth,
      // A control starts a new row only below the bottom of the row before it.
      bandRows: [...(document.getElementById("marketingBand")?.children ?? [])]
        .filter(visible)
        .map((node) => node.getBoundingClientRect())
        .sort((a, b) => a.top - b.top)
        .reduce((rows, box) => (box.top >= rows.bottom - 1 ? { count: rows.count + 1, bottom: box.bottom } : rows), {
          count: 0,
          bottom: Number.NEGATIVE_INFINITY,
        }).count,
      small: roots
        .flatMap((root) => [...(root?.querySelectorAll("button, a, input, select, textarea, summary") ?? [])])
        .filter((node) => {
          const { width, height } = node.getBoundingClientRect();
          return visible(node) && (width < 44 || height < 44);
        })
        .map((node) => node.textContent?.trim() || node.getAttribute("aria-label") || node.tagName),
      clipped: [...document.querySelectorAll("#marketing-panel :is(button, h2, h3, th, td, legend, label)")]
        .filter((node) => visible(node) && node.clientWidth > 1 && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim().slice(0, 40)),
      lastCovered: Boolean(lastBox && lastBox.bottom > floor + 1),
      thumbs: Math.round(
        document.querySelector("[data-post-card] .marketing-thumb")?.getBoundingClientRect().width ?? 0,
      ),
      snapshotCards:
        getComputedStyle(document.querySelector(".marketing-table tr") ?? document.body).display === "grid",
      sheet:
        sheetBox && sheet
          ? {
              inView: sheetBox.top >= 0 && sheetBox.bottom <= innerHeight + 1,
              fullWidth: Math.round(sheetBox.width) === innerWidth,
              actions: [...sheet.querySelectorAll(".v2-pane-actions .v2-btn")].map((node) => node.textContent?.trim()),
            }
          : null,
    };
  });
}

test(
  "Marketing keeps reverse-tabbed queue tiles below their day headings on a computer",
  spatial,
  async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await stubMarketing(app, browser);
    for (const viewport of computerSizes)
      for (const query of ["", "view=list"]) {
        await browser.setViewport(viewport);
        await openMarketing(app, browser, query);
        await settled(browser);
        const walk = await reverseTabCovers(browser, ".marketing-week-scroll");
        const report = `${viewport.width}x${viewport.height} ${query || "calendar"}`;
        expect(walk.visited, report).toBeGreaterThan(5);
        expect(walk.covered, report).toEqual([]);
      }
  },
);

test("the weekly newsletter links to its public source and omits empty offers", spatial, async ({ app, browser }) => {
  const source = "https://example.portal.civicclerk.com/event/101/overview";
  await stubMarketing(app, browser);
  await browser.route(/\/api\/engine\/marketing\/queue\/plan(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        week_start: marketingWeek,
        company_voice_available: false,
        deferred_client_stories: 4,
        drafts: [
          {
            audience: "Practice owners following local development",
            angle: "Example clinic site plan",
            format: "reader_brief",
            voice: "Joe",
            approval_mode: "explicit_required",
            recipient_scope: "opted_in",
            social_account_id: null,
            claim: "An application has been filed.",
            offer: { label: "", copy: "" },
            body: "Example clinic site plan\n\nAn application has been filed.",
            sources: [{ title: "Example clinic site plan", url: source }],
          },
        ],
      },
    }),
  );
  await openMarketing(app, browser, `week=${marketingWeek}`);
  const plan = browser.locator(".marketing-plan");
  await plan.getByText("Weekly content plan", { exact: true }).click();
  await expect(plan.getByText("Email newsletter", { exact: false })).toBeVisible();
  await expect(plan.getByRole("link", { name: "Read more" })).toHaveAttribute("href", source);
  await expect(plan.getByText("Offer ·", { exact: false })).toHaveCount(0);
  await expect(plan.getByText("client stories deferred", { exact: false })).toHaveCount(0);
});
