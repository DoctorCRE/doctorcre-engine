import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import {
  marketingBrain,
  marketingBrief,
  marketingPaths,
  marketingPreviewHtml,
  marketingQueue,
  marketingSlideSvg,
  marketingSyncs,
  marketingTemplates,
  marketingWeek,
} from "../fixtures/marketing-spatial.ts";
import { isPhone, reverseTabCovers, settled, spatialTest } from "./spatial.ts";

const test = spatialTest();
type App = { open(path: string): Promise<void>; baseUrl?: string | undefined };
const spatial = { tags: ["regression", "spatial"], requires: ["browser"], retries: 0 };

const draftedCarousel = "00000000-0000-4000-8000-000000000007";
const computerSizes = [
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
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

async function stubMarketing(app: App, browser: Browser) {
  const origin = new URL(app.baseUrl ?? "").origin;
  await browser.route(new RegExp(`^${origin}/api/engine/marketing/`), (route) => {
    const url = new URL(route.request.url);
    const path = url.pathname;
    if (path === marketingPaths.queue)
      return route.fulfill({
        json:
          url.searchParams.get("week") === marketingWeek
            ? marketingQueue
            : { ...marketingQueue, week_start: url.searchParams.get("week"), posts: [], linkedin_day_7: [] },
      });
    if (path === marketingPaths.syncs) return route.fulfill({ json: marketingSyncs });
    if (path === marketingPaths.week) return route.fulfill({ json: marketingBrief });
    if (path === marketingPaths.brain) return route.fulfill({ json: marketingBrain });
    if (path === marketingPaths.templates) return route.fulfill({ json: marketingTemplates });
    if (marketingPaths.preview.test(path))
      return route.fulfill({ contentType: "text/html", body: marketingPreviewHtml });
    if (marketingPaths.media.test(path))
      return route.fulfill({ contentType: "image/svg+xml", body: marketingSlideSvg });
    return route.fulfill({ status: 404, json: { error: "not_found" } });
  });
}

async function openMarketing(app: App, browser: Browser, query: string) {
  await app.open(`/marketing?mode=live${query ? `&${query}` : ""}`);
  await expect(browser.locator("#marketing-panel .marketing-bar")).toBeVisible();
  await expect(browser.locator("#marketing-panel .marketing-state")).toHaveCount(0);
  // Mine shows the partner's own sync notice once the syncs load; every row is measured after it.
  if (!query.includes("partner=")) await expect(browser.locator("#marketing-panel .marketing-notice")).toBeVisible();
}
const openPost = async (browser: Browser) => {
  await browser.locator(`[data-post-card="${draftedCarousel}"]`).click();
  await expect(browser.locator(".marketing-workspace")).toBeVisible();
  await settled(browser);
};

/** Desktop states: the address and what is opened after it loads. */
const computerStates = [
  ["Mine calendar", "", "post"],
  ["Mine list", "view=list", "post"],
  ["All partners calendar", "partner=all", "post"],
  ["LinkedIn day 7", "tab=linkedin", null],
  ["Templates", "tab=templates", null],
  ["Scorecard", "tab=scorecard", null],
  ["Brain & voice", "tab=brain", "rule"],
] as const;

for (const [state, query, opens] of computerStates)
  test(`Marketing ${state} fills a computer screen without scrolling`, spatial, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await stubMarketing(app, browser);
    for (const viewport of computerSizes) {
      await browser.setViewport(viewport);
      await openMarketing(app, browser, query);
      if (opens === "post") await expect(browser.locator(`[data-post-card="${draftedCarousel}"]`)).toBeVisible();
      await settled(browser);
      const report = `${state} ${viewport.width}x${viewport.height}`;
      const rest = await expectMarketingFits(browser, `${report} at rest`);
      expect(rest.gutter, report).toBeLessThanOrEqual(1);
      if (opens === "rule") {
        await browser.locator(".marketing-brain-tools .btn").click();
        await expect(browser.locator("form[aria-label='Add rule']")).toBeVisible();
        const open = await expectMarketingFits(browser, `${report} Add rule`);
        expect(open.rows, report).toEqual(rest.rows);
      }
      if (opens === "post") {
        await openPost(browser);
        await expect.poll(async () => (await marketingFit(browser)).selectedInView, { message: report }).toBe(true);
        const open = await expectMarketingFits(browser, `${report} post open`);
        const opened = `${report} post open: ${JSON.stringify({ rest, open })}`;
        // The partner bar, the cells or snapshot and the queue tools hold their place when a post opens.
        expect(open.rows, opened).toEqual(rest.rows);
        expect(open.workspaceShare, opened).toBeGreaterThanOrEqual(0.35);
        expect(open.workspaceShare, opened).toBeLessThanOrEqual(0.55);
        expect(open.selected, opened).toBe(1);
        expect(open.selectedInView, opened).toBe(true);
        expect(open.workspaceScrolls, opened).toBe(true);
        await browser.keyboard.press("Escape");
        await expect(browser.locator(".marketing-workspace")).toHaveCount(0);
        await expect(browser.locator(`[data-post-card="${draftedCarousel}"]`)).toBeFocused();
      }
    }
  });

test("Marketing reveals a linked post on a day past the calendar's edge", spatial, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubMarketing(app, browser);
  await browser.setViewport({ width: 1024, height: 768 });
  // Sunday, the last column, sits past the narrowed calendar's edge when the post opens with the page.
  await openMarketing(app, browser, "partner=all&post=00000000-0000-4000-8000-000000000019");
  await expect(browser.locator(".marketing-workspace")).toBeVisible();
  await settled(browser);
  const fit = await marketingFit(browser);
  expect(fit.selected, JSON.stringify(fit)).toBe(1);
  await expect.poll(async () => (await marketingFit(browser)).selectedInView).toBe(true);
});

function marketingFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const panel = document.getElementById("marketing-panel")?.getBoundingClientRect();
    const rect = (node: Element | null | undefined) => {
      const box = node?.getBoundingClientRect();
      return box ? [box.x, box.y, box.width, box.height].map(Math.round) : null;
    };
    const box = slot?.getBoundingClientRect();
    const style = slot && getComputedStyle(slot);
    const left = box && style ? box.left + Number.parseFloat(style.paddingLeft) : 0;
    const right = box && style ? box.left + slot.clientWidth - Number.parseFloat(style.paddingRight) : 0;
    const panes = [...document.querySelectorAll("#marketing-panel .marketing-pane")].filter((node) =>
      node.checkVisibility(),
    );
    const work = document.querySelector(
      "#marketing-panel > :is(.marketing-board, .marketing-linkedin, .marketing-gallery, .marketing-scorecard, .marketing-brain)",
    );
    const workspace = document.querySelector(".marketing-workspace");
    const selected = document.querySelector('[data-post-card][aria-current="true"]');
    const holder = selected?.closest(".marketing-calendar, .marketing-list")?.getBoundingClientRect();
    const card = selected?.getBoundingClientRect();
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: slot ? slot.scrollHeight - slot.clientHeight : 0,
      panelBottom: panel ? Math.round(panel.bottom - innerHeight) : Number.POSITIVE_INFINITY,
      gutter: panel ? Math.max(panel.left - left, right - panel.right) : Number.POSITIVE_INFINITY,
      rows: [
        ...document.querySelectorAll(
          "#marketing-panel > :is(.marketing-bar, .marketing-notice, .marketing-strip, .marketing-snapshot, .marketing-toolbar)",
        ),
      ].map(rect),
      workHeight: Math.round(work?.getBoundingClientRect().height ?? 0),
      // Panes stay inside the frame and scroll on their own.
      spill: Math.max(0, ...panes.map((node) => (panel ? node.getBoundingClientRect().bottom - panel.bottom : 0))),
      contained: panes.every((node) => getComputedStyle(node).overscrollBehaviorY === "contain"),
      // A pane's fold shows exactly while rows lie below its frame, and a strip's while chips lie past its end.
      folds:
        panes.every((node) => {
          const cue = getComputedStyle(node, "::after");
          const more = node.scrollHeight - node.clientHeight - node.scrollTop >= 1;
          return more === (cue.display !== "none") && (!more || cue.borderTopStyle === "solid");
        }) &&
        [...document.querySelectorAll("#marketing-panel .marketing-filters")]
          .filter((node) => node.checkVisibility())
          .every((node) => {
            const cue = getComputedStyle(node, "::after");
            const more = node.scrollWidth - node.clientWidth - node.scrollLeft >= 1;
            return more === (cue.display !== "none") && (!more || cue.borderRightStyle === "solid");
          }),
      workspaceShare: workspace && panel ? workspace.getBoundingClientRect().width / panel.width : 0,
      workspaceScrolls: workspace ? workspace.scrollHeight > workspace.clientHeight : false,
      selected: document.querySelectorAll('[data-post-card][aria-current="true"]').length,
      selectedInView: Boolean(card && holder && card.left >= holder.left - 1 && card.right <= holder.right + 1),
      clipped: [...document.querySelectorAll("#marketing-panel :is(button, h2, h3, th, legend, label)")]
        .filter(
          (node) =>
            node.checkVisibility() &&
            // Text kept only for screen readers is a 1px box, not a clipped label.
            node.clientWidth > 1 &&
            !node.closest(".marketing-filters") &&
            node.scrollWidth > node.clientWidth + 1,
        )
        .map((node) => node.textContent?.trim().slice(0, 40)),
    };
  });
}
async function expectMarketingFits(browser: Browser, state: string) {
  let fit = await marketingFit(browser);
  if (!fit.folds) {
    await expect
      .poll(
        async () => {
          fit = await marketingFit(browser);
          return fit.folds;
        },
        { message: `${state}: pane and toolbar fold cues` },
      )
      .toBe(true);
  }
  const report = `${state}: ${JSON.stringify(fit)}`;
  expect(fit.page, report).toBeLessThanOrEqual(0);
  expect(fit.sideways, report).toBeLessThanOrEqual(0);
  expect(fit.region, report).toBeLessThanOrEqual(0);
  expect(fit.panelBottom, report).toBeLessThanOrEqual(0);
  expect(fit.spill, report).toBeLessThanOrEqual(1);
  expect(fit.contained, report).toBe(true);
  expect(fit.folds, report).toBe(true);
  expect(fit.workHeight, report).toBeGreaterThanOrEqual(200);
  expect(fit.clipped, report).toEqual([]);
  return fit;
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
        expect(marks, `fields, buttons, chips, pills, marks and fold cues under 3:1 in ${state}`).toEqual([]);
        measured.push(...names);
      };
      await openMarketing(app, browser, "");
      await check("the Mine calendar");
      await openPost(browser);
      await check("the open drafted post");
      await browser.locator(".marketing-workspace summary").nth(2).click();
      // A drafted post's actions are Approve, Edit text and Cancel post.
      await browser.locator(".marketing-workspace .marketing-actions .btn:nth-child(2)").click();
      await browser.locator("#marketing-caption").fill("Demo post 7, shorter.");
      await expect(browser.locator(".marketing-diff ins").first()).toBeVisible();
      await check("the open post being edited");
      await browser.keyboard.press("Escape");
      await openMarketing(app, browser, "partner=all");
      await check("the team snapshot");
      await openMarketing(app, browser, "tab=linkedin");
      await expect(browser.locator(".marketing-numbers input").first()).toBeVisible();
      await check("LinkedIn day 7 numbers");
      await openMarketing(app, browser, "tab=templates");
      await check("Templates");
      await openMarketing(app, browser, "tab=scorecard");
      await check("Scorecard");
      await openMarketing(app, browser, "tab=brain");
      await browser.locator(".marketing-brain-tools .btn").click();
      await expect(browser.locator("form[aria-label='Add rule'] select")).toBeVisible();
      await check("the Add rule form");
      expect(new Set(measured), "every open control was measured").toEqual(
        new Set([
          "field edge",
          "button edge",
          "chosen filter",
          "chosen tab",
          "status pill",
          "chosen post",
          "today",
          "changes edge",
          "slide edge",
          "fold cue",
          "focus ring",
          "primary edge",
        ]),
      );
    },
  );

/** Text against what is behind it; fields, buttons, chips, pills and marks against the surface they sit on. */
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
    const roots = [document.getElementById("marketing"), document.getElementById("marketingTabs")];
    /** Focuses each control as a keyboard would; its ring must show, clear 3:1 and lie whole inside every clipping frame. */
    const focusRings = () => {
      const before = document.activeElement;
      const rings = pick("button, a[href], input, select, textarea, summary")
        .filter((node) => !node.matches(":disabled"))
        .map((node): [string, Element, number] => {
          if (!(node instanceof HTMLElement)) return ["focus ring", node, 0];
          node.focus({ preventScroll: true });
          // The app scrolls smoothly, so the control is brought into view at once, where a keyboard would bring it.
          node.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
          const style = getComputedStyle(node);
          const width = Number.parseFloat(style.outlineWidth);
          const reach = width + Number.parseFloat(style.outlineOffset);
          const box = node.getBoundingClientRect();
          const ring = {
            left: box.left - reach,
            top: box.top - reach,
            right: box.right + reach,
            bottom: box.bottom + reach,
          };
          let clipped = false;
          for (let frame = node.parentElement; frame && frame !== document.body; frame = frame.parentElement) {
            const frameStyle = getComputedStyle(frame);
            if (frameStyle.overflowX === "visible" && frameStyle.overflowY === "visible") continue;
            const edge = frame.getBoundingClientRect();
            const left = edge.left + frame.clientLeft;
            const top = edge.top + frame.clientTop;
            clipped ||=
              ring.left < left - 0.5 ||
              ring.top < top - 0.5 ||
              ring.right > left + frame.clientWidth + 0.5 ||
              ring.bottom > top + frame.clientHeight + 0.5;
          }
          const shown = node.matches(":focus-visible") && width > 0 && style.outlineStyle !== "none";
          const value = (reach > 0 ? outside : inside)(node, style.outlineColor);
          return ["focus ring", node, shown && !clipped ? value : 0];
        });
      if (before instanceof HTMLElement) before.focus();
      return rings;
    };
    const pick = (selector: string) =>
      roots.flatMap((root) => [...(root?.querySelectorAll(selector) ?? [])]).filter((node) => node.checkVisibility());
    const text = pick("*")
      .filter(
        (node) =>
          !node.closest(".sr-only, [aria-hidden='true'], :disabled, iframe") &&
          [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()),
      )
      .map((node) => ({ node, value: ratio(channels(getComputedStyle(node).color), backdrop(node)) }))
      .filter(({ value }) => value < 4.5)
      .map(({ node, value }) => `${node.textContent?.trim().slice(0, 40)} ${value.toFixed(2)}`);
    const shadow = (node: Element) =>
      getComputedStyle(node).boxShadow.match(/(rgba?|oklab|oklch|color)\([^)]*\)/)?.[0] ?? "transparent";
    const outside = (node: Element, color: string) => ratio(channels(color), backdrop(node.parentElement));
    const inside = (node: Element, color: string) => ratio(channels(color), backdrop(node));
    // An edge counts only where it is painted.
    const border = (node: Element) => {
      const style = getComputedStyle(node);
      return Number.parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle !== "none"
        ? style.borderTopColor
        : "transparent";
    };
    const marks: [string, Element, number][] = [
      ...pick("input, select, textarea")
        .filter((node) => !node.matches(":disabled"))
        .map((node): [string, Element, number] => ["field edge", node, outside(node, border(node))]),
      ...pick(".btn:not(:disabled, .btn-quiet, .btn-primary)").map((node): [string, Element, number] => [
        "button edge",
        node,
        outside(node, border(node)),
      ]),
      ...pick(".btn-primary:not(:disabled)").map((node): [string, Element, number] => [
        "primary edge",
        node,
        outside(node, border(node)),
      ]),
      ...pick('.marketing-filter[aria-pressed="true"]').map((node): [string, Element, number] => [
        "chosen filter",
        node,
        outside(node, shadow(node)),
      ]),
      ...pick('[role="tab"][aria-selected="true"]').map((node): [string, Element, number] => [
        "chosen tab",
        node,
        outside(node, shadow(node)),
      ]),
      ...pick(".marketing-badge").map((node): [string, Element, number] => [
        "status pill",
        node,
        outside(node, shadow(node)),
      ]),
      ...pick('[data-post-card][aria-current="true"]').map((node): [string, Element, number] => [
        "chosen post",
        node,
        inside(node, shadow(node)),
      ]),
      ...pick('[aria-current="date"] h3').map((node): [string, Element, number] => [
        "today",
        node,
        inside(node, shadow(node)),
      ]),
      ...pick(".marketing-diff").map((node): [string, Element, number] => [
        "changes edge",
        node,
        outside(node, border(node)),
      ]),
      ...pick(".marketing-thumbs button").map((node): [string, Element, number] => [
        "slide edge",
        node,
        outside(node, border(node)),
      ]),
      ...pick(".marketing-pane, .marketing-filters")
        .filter((node) => getComputedStyle(node, "::after").display !== "none")
        .map((node): [string, Element, number] => {
          const cue = getComputedStyle(node, "::after");
          return [
            "fold cue",
            node,
            inside(node, node.matches(".marketing-filters") ? cue.borderRightColor : cue.borderTopColor),
          ];
        }),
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

test("Marketing reads top to bottom on a phone and a small touch screen", spatial, async ({ app, browser }) => {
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
      const report = `${viewport.width}x${viewport.height} ${query || "Mine calendar"}`;
      const phone = await marketingPhone(browser);
      expect(phone.sideways, `${report}: ${JSON.stringify(phone)}`).toBeLessThanOrEqual(0);
      expect(phone.stripRows, report).toEqual(phone.stripRows.map(() => 1));
      expect(phone.clipped, report).toEqual([]);
      expect(phone.lastCovered, report).toBe(false);
      expect(phone.folds, report).toBe(true);
      if (query === "partner=all") expect(phone.snapshotCards, report).toBe(true);
      if (query === "" && viewport.width === 320) {
        await browser.locator(".marketing-week .btn").first().click();
        await expect(browser.locator(".marketing-week > span")).toHaveText("Week of Mon, Nov 23");
        const earlier = await marketingPhone(browser);
        expect(earlier.sideways, `${report} Previous week: ${JSON.stringify(earlier)}`).toBeLessThanOrEqual(0);
        expect(earlier.weekInView, `${report} Previous week`).toBe(true);
        // The partner strip runs past a narrow screen; its fold shows until the last partner and clears there.
        expect(earlier.partnerCue, report).toBe("block");
        await browser.evaluate(() => {
          const strip = document.querySelector(".marketing-partners > .marketing-filters");
          strip?.scrollTo({ left: strip.scrollWidth });
          return null;
        });
        await expect.poll(async () => (await marketingPhone(browser)).partnerCue).toBe("none");
        await openMarketing(app, browser, query);
        await settled(browser);
      }
      if (query !== "" && query !== "view=list") continue;
      await browser.locator(`[data-post-card="${draftedCarousel}"]`).click();
      await expect(browser.locator(".marketing-workspace")).toBeVisible();
      await settled(browser);
      const sheet = await marketingPhone(browser);
      expect(sheet.sheet, `${report} open: ${JSON.stringify(sheet)}`).toEqual({
        inView: true,
        clearsMenu: true,
        scrolls: true,
      });
      expect(sheet.sideways, report).toBeLessThanOrEqual(0);
      await browser.locator(".marketing-workspace .marketing-detail-head .btn").click();
      await expect(browser.locator(".marketing-workspace")).toHaveCount(0);
      await expect(browser.locator(`[data-post-card="${draftedCarousel}"]`)).toBeFocused();
      expect((await marketingPhone(browser)).focusedInView, `${report} back`).toBe(true);
    }
});

function marketingPhone(browser: Browser) {
  return browser.evaluate(() => {
    const visible = (node: Element) => node.checkVisibility();
    const menu = document.getElementById("appShell");
    const menuTop =
      menu && getComputedStyle(menu).position === "fixed" ? menu.getBoundingClientRect().top : innerHeight;
    const floor = menuTop > innerHeight / 2 ? menuTop : innerHeight;
    const sheet = document.querySelector(".marketing-workspace");
    const sheetBox = sheet?.getBoundingClientRect();
    const focused = document.activeElement?.getBoundingClientRect();
    const rows = [
      ...document.querySelectorAll("[data-post-card], .marketing-linkedin-list > li, .marketing-template"),
    ].filter(visible);
    const last = rows.at(-1);
    last?.scrollIntoView({ block: "end" });
    const lastBox = last?.getBoundingClientRect();
    return {
      sideways: document.documentElement.scrollWidth - innerWidth,
      stripRows: [...document.querySelectorAll("#marketing-panel .marketing-filters")]
        .filter(visible)
        .map((strip) => new Set([...strip.children].map((node) => Math.round(node.getBoundingClientRect().top))).size),
      clipped: [...document.querySelectorAll("#marketing-panel :is(button, h2, h3, th, td, legend, label)")]
        .filter(
          (node) =>
            visible(node) &&
            node.clientWidth > 1 &&
            !node.closest(".marketing-filters") &&
            node.scrollWidth > node.clientWidth + 1,
        )
        .map((node) => node.textContent?.trim().slice(0, 40)),
      lastCovered: Boolean(lastBox && lastBox.bottom > floor + 1),
      weekInView: [...document.querySelectorAll(".marketing-week > *")].every((node) => {
        const box = node.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth;
      }),
      partnerCue: getComputedStyle(
        document.querySelector(".marketing-partners > .marketing-filters") ?? document.body,
        "::after",
      ).display,
      folds: [...document.querySelectorAll("#marketing-panel .marketing-filters")].filter(visible).every((node) => {
        const cue = getComputedStyle(node, "::after");
        const more = node.scrollWidth - node.clientWidth - node.scrollLeft >= 1;
        return more === (cue.display !== "none") && (!more || cue.borderRightStyle === "solid");
      }),
      snapshotCards:
        getComputedStyle(document.querySelector(".marketing-table tr") ?? document.body).display === "block",
      sheet:
        sheetBox && sheet
          ? {
              inView: sheetBox.left >= 0 && sheetBox.right <= innerWidth + 1 && sheetBox.top >= 0,
              clearsMenu: sheetBox.bottom <= floor + 1,
              scrolls:
                getComputedStyle(sheet).overflowY === "auto" &&
                getComputedStyle(sheet).overscrollBehaviorY === "contain",
            }
          : null,
      focusedInView: Boolean(focused && focused.top >= 0 && focused.bottom <= floor + 1),
    };
  });
}

test(
  "Marketing keeps reverse-tabbed queue rows below their day headings on a computer",
  spatial,
  async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await stubMarketing(app, browser);
    for (const viewport of computerSizes)
      for (const query of ["", "view=list"]) {
        await browser.setViewport(viewport);
        await openMarketing(app, browser, query);
        await settled(browser);
        const walk = await reverseTabCovers(browser, ":is(.marketing-calendar, .marketing-list)");
        const report = `${viewport.width}x${viewport.height} ${query || "calendar"}`;
        expect(walk.visited, report).toBeGreaterThan(5);
        expect(walk.covered, report).toEqual([]);
      }
  },
);
