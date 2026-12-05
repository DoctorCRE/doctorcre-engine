import type { Browser } from "@e2e-dev/web";
import { expect, type JsonValue } from "e2e";
import { examplePlaybook } from "../../test/fixtures/deal-playbook.synthetic.ts";
import {
  knowledgeLibrary,
  knowledgeStaleId,
  knowledgeTermId,
  knowledgeWorkflowId,
} from "../fixtures/knowledge-spatial.ts";
import { withManySteps } from "../fixtures/spatial-records.ts";
import { isPhone, settled, spatialTest, stubJson } from "./spatial.ts";

const test = spatialTest();
type App = { open(path: string): Promise<void>; baseUrl?: string | undefined };
const spatial = { tags: ["regression", "spatial"], requires: ["browser"], retries: 0 } as const;

const computerSizes = [
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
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
const row = (id: string) => `.knowledge-list [data-revision="${id}:1"]`;

async function prepare(app: App, browser: Browser) {
  await browser.addInitScript(
    (rows) => sessionStorage.setItem("doctorcre.fixture.knowledge", JSON.stringify({ revisions: rows })),
    knowledgeLibrary,
  );
  // A JSON round trip turns the typed playbook into the plain JSON the route serves.
  const playbook: JsonValue = withManySteps(JSON.parse(JSON.stringify(examplePlaybook())));
  await stubJson(app, browser, /\/api\/engine\/knowledge\/workflow-playbook/, playbook);
}
async function openKnowledge(app: App, browser: Browser, path = "/knowledge") {
  await app.open(path);
  await expect(browser.locator(".knowledge-list li").first()).toBeVisible();
  await settled(browser);
}
async function openRevision(browser: Browser, id: string) {
  await browser.locator(row(id)).click();
  await expect(browser.locator(".knowledge-detail h2")).toBeVisible();
  await settled(browser);
}
async function openPlaybook(browser: Browser) {
  await browser.locator("#knowledgeTabPlaybook").click();
  await expect(browser.locator(".playbook-step").first()).toBeVisible();
  await settled(browser);
}

// The owner's rule for Knowledge (2026-12-05): on a computer the page never scrolls on either tab, whatever is open.
// The tab row with each tab's choices never moves; the list and an opened revision scroll themselves side by side.
test(
  "B5 Knowledge fills a computer screen without scrolling on Revisions and the playbook",
  spatial,
  async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await prepare(app, browser);
    for (const viewport of computerSizes) {
      await browser.setViewport(viewport);
      await openKnowledge(app, browser);
      const list = await knowledgeFit(browser);
      await openRevision(browser, knowledgeWorkflowId);
      const open = await knowledgeFit(browser);
      await browser.locator(".knowledge-bar button").filter({ hasText: "Needs review" }).click();
      await expect(browser.locator(".knowledge-due").first()).toBeVisible();
      await settled(browser);
      const review = await knowledgeFit(browser);
      await openPlaybook(browser);
      const playbook = await knowledgeFit(browser);
      const report = `${viewport.width}x${viewport.height}: ${JSON.stringify({ list, open, review, playbook })}`;
      for (const fit of [list, open, review, playbook]) {
        expect(fit.page, report).toBeLessThanOrEqual(0);
        expect(fit.region, report).toBeLessThanOrEqual(0);
        expect(fit.sideways, report).toBeLessThanOrEqual(0);
        expect(fit.spill, report).toBeLessThanOrEqual(1);
        expect(fit.framed, report).toBe(true);
        // The tab row holds both tabs' choices in the top bar on every computer, so switching never moves it.
        expect(fit.tabs, report).toEqual(list.tabs);
        expect(fit.tabsParent, report).toBe("appTopbar");
      }
      expect(list.listScrolls, report).toBe(true);
      expect(list.contained, report).toBe(true);
      // An opened revision keeps the list where it was and takes the larger, balanced share beside it.
      expect(open.list?.[1], report).toBe(list.list?.[1]);
      expect(open.paneShare, report).toBeGreaterThanOrEqual(0.5);
      expect(open.paneShare, report).toBeLessThanOrEqual(0.65);
      expect(open.selected, report).toBe(1);
      expect(open.bodyScrolls, report).toBe(true);
      expect(open.headBottom, report).toBeLessThanOrEqual(viewport.height / 2);
    }
  },
);

test(
  "B5 Knowledge opens a linked revision beside its row and Close returns to that row",
  spatial,
  async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await prepare(app, browser);
    await browser.setViewport({ width: 1280, height: 720 });
    await app.open(`/knowledge?item=${knowledgeTermId}&version=1`);
    await expect(browser.locator(".knowledge-detail h2")).toBeVisible();
    await expect(browser.locator(`${row(knowledgeTermId)}[aria-current="true"]`)).toBeVisible();
    await settled(browser);
    const shown = await browser.evaluate((selector) => {
      const box = document.querySelector(selector)?.getBoundingClientRect();
      const list = document.querySelector(".knowledge-rows")?.getBoundingClientRect();
      return Boolean(box && list && box.top >= list.top - 1 && box.bottom <= list.bottom + 1);
    }, row(knowledgeTermId));
    expect(shown, "the linked revision's row shows in the list").toBe(true);
    await browser.locator(".knowledge-close").click();
    await expect(browser.locator(".knowledge-detail")).toHaveCount(0);
    await expect(browser.locator(row(knowledgeTermId))).toBeFocused();
  },
);

test("B5 Knowledge reads top to bottom on a phone and a small touch screen", spatial, async ({ app, browser }) => {
  if (!(await isPhone(browser))) return;
  await prepare(app, browser);
  for (const viewport of touchSizes) {
    await browser.setViewport(viewport);
    await openKnowledge(app, browser);
    const list = await knowledgePhone(browser);
    const report = `${viewport.width}x${viewport.height}: ${JSON.stringify(list)}`;
    expect(list.sideways, report).toBeLessThanOrEqual(0);
    expect(list.barRows, report).toBe(1);
    expect(list.clipped, report).toEqual([]);
    expect(list.small, report).toEqual([]);
    // The last revision scrolls clear of the bottom menu, even on a turned phone.
    expect(list.lastCovered, report).toBe(false);
    // The workflow sits far down the list, so opening it moves the page.
    const target = browser.locator(row(knowledgeWorkflowId));
    await target.click();
    await expect(browser.locator(".knowledge-detail h2")).toBeVisible();
    await settled(browser);
    const opened = await knowledgePhone(browser);
    expect(opened.listShown, `${report} opened`).toBe(false);
    expect(opened.sideways, `${report} opened`).toBeLessThanOrEqual(0);
    expect(opened.clipped, `${report} opened`).toEqual([]);
    expect(opened.small, `${report} opened`).toEqual([]);
    expect(opened.paneBelowHeader, `${report} opened`).toBe(true);
    await browser.locator(".knowledge-close").click();
    await expect(browser.locator(".knowledge-list")).toBeVisible();
    await expect(target).toBeFocused();
    expect((await knowledgePhone(browser)).focusedInView, `${report} back`).toBe(true);
    await openPlaybook(browser);
    const playbook = await knowledgePhone(browser);
    expect(playbook.sideways, `${report} playbook`).toBeLessThanOrEqual(0);
    expect(playbook.barRows, `${report} playbook`).toBe(1);
    expect(playbook.small, `${report} playbook`).toEqual([]);
  }
});

test("B5 Knowledge marks rows, text and choices past each frame's edge", spatial, async ({ app, browser }) => {
  const phone = await isPhone(browser);
  await prepare(app, browser);
  await browser.setViewport(phone ? { width: 320, height: 568 } : { width: 1024, height: 768 });
  await openKnowledge(app, browser);
  // The tab row slides on a narrow phone; on a computer the list and an opened revision scroll inside the frame.
  if (phone) {
    expect(await fold(browser, "#appTabsSlot"), "tab row fold").toBe(true);
    await browser.locator(".knowledge-bar button").filter({ hasText: "Filter" }).click();
    await expect(browser.locator(".knowledge-filters")).toBeVisible();
    await settled(browser);
    expect(await fold(browser, ".knowledge-filters"), "filter row fold").toBe(true);
    return;
  }
  expect(await fold(browser, ".knowledge-rows"), "list fold").toBe(true);
  await browser.evaluate(() => {
    const list = document.querySelector(".knowledge-rows");
    if (list) list.scrollTop = list.scrollHeight;
    return null;
  });
  await settled(browser);
  expect(await fold(browser, ".knowledge-rows"), "list fold at its end").toBe(false);
  await openRevision(browser, knowledgeWorkflowId);
  expect(await fold(browser, ".knowledge-detail-body"), "revision fold").toBe(true);
  await openPlaybook(browser);
  expect(await fold(browser, ".playbook-scroll"), "board fold").toBe(true);
  // A lane shows its fold exactly when steps sit below its frame.
  const lanes = await browser.evaluate(() =>
    [...document.querySelectorAll(".playbook-lane-steps")].map(
      (lane) =>
        (getComputedStyle(lane, "::after").display !== "none") ===
        lane.scrollHeight - lane.scrollTop > lane.clientHeight + 1,
    ),
  );
  expect(lanes.length, "lanes measured").toBe(8);
  expect(lanes, "lane folds match hidden steps").not.toContain(false);
});

for (const [theme, assist] of [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const)
  test(
    `B5 Knowledge holds WCAG AA contrast in ${theme} with Color Assist ${assist}`,
    spatial,
    async ({ app, browser }) => {
      await prepare(app, browser);
      const phone = await isPhone(browser);
      if (!phone) await browser.setViewport({ width: 1440, height: 900 });
      await openKnowledge(app, browser);
      await browser.evaluate(
        ([theme, assist]) => {
          document.documentElement.dataset.theme = theme;
          document.documentElement.dataset.colorAssist = assist;
          return null;
        },
        [theme, assist] as const,
      );
      await browser.locator(".knowledge-bar button").filter({ hasText: "Filter" }).click();
      await expect(browser.locator(".knowledge-filters input").first()).toBeVisible();
      await settled(browser);
      const list = await knowledgeContrast(browser);
      // A phone shows the list or the opened revision, so each is measured as it shows.
      await openRevision(browser, knowledgeTermId);
      await expect(browser.locator(".knowledge-decide button").filter({ hasText: "Retire" })).toBeVisible();
      const term = await knowledgeContrast(browser);
      if (phone) await browser.locator(".knowledge-close").click();
      await openRevision(browser, knowledgeStaleId);
      const stale = await knowledgeContrast(browser);
      if (phone) await browser.locator(".knowledge-close").click();
      await browser.locator(".knowledge-bar button").filter({ hasText: "Needs review" }).click();
      await expect(browser.locator(".knowledge-towns")).toBeVisible();
      await settled(browser);
      const review = await knowledgeContrast(browser);
      await openPlaybook(browser);
      const playbook = await knowledgeContrast(browser);
      const states = { list, term, stale, review, playbook };
      for (const [state, { text, marks }] of Object.entries(states)) {
        expect(text, `text under 4.5:1 in the ${state}`).toEqual([]);
        expect(marks, `fields, buttons, chosen views, rows, pills and fold cues under 3:1 in the ${state}`).toEqual([]);
      }
      const measured = Object.values(states).flatMap(({ measured }) => measured);
      expect(measured, "the open controls were measured").toEqual(
        expect.arrayContaining([
          "field edge",
          "Decline edge",
          "Retire edge",
          "Approve edge",
          "chosen tab",
          "chosen view",
          "due pill",
          "focus ring",
          "playbook field edge",
          // A phone's opened revision replaces the list, so only a computer shows the chosen row and pane folds.
          ...(phone ? [] : ["chosen row", "knowledge-rows fold cue"]),
        ]),
      );
    },
  );

/** Whether any matching scroller shows its hairline fold. */
function fold(browser: Browser, selector: string) {
  return browser.evaluate(
    (selector) =>
      [...document.querySelectorAll(selector)].some((node) => getComputedStyle(node, "::after").display !== "none"),
    selector,
  );
}

function knowledgeFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const frame =
      document.querySelector("#knowledgeReview:not([hidden]) .knowledge-review") ??
      document.querySelector("#dealPlaybook:not([hidden]) > .playbook");
    const tabs = document.getElementById("appTabsSlot");
    const rect = (node: Element | null | undefined) => {
      const box = node?.getBoundingClientRect();
      return box ? [box.x, box.y, box.width, box.height].map(Math.round) : null;
    };
    const scrolls = (node: Element | null | undefined) =>
      Boolean(node && node.scrollHeight > node.clientHeight + 1 && getComputedStyle(node).overflowY === "auto");
    const box = frame?.getBoundingClientRect();
    const list = frame?.querySelector(".knowledge-rows");
    const pane = frame?.querySelector(".knowledge-detail");
    const inner = [...(frame?.querySelectorAll(".knowledge-rows, .knowledge-detail, .playbook-content") ?? [])];
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: slot ? slot.scrollHeight - slot.clientHeight : Number.POSITIVE_INFINITY,
      framed: Boolean(
        frame &&
          Number.parseFloat(getComputedStyle(frame).borderTopLeftRadius) > 0 &&
          Number.parseFloat(getComputedStyle(frame).borderTopWidth) > 0,
      ),
      spill: Math.max(
        box ? box.bottom - innerHeight : 0,
        ...inner.map((node) => (box ? node.getBoundingClientRect().bottom - box.bottom : 0)),
      ),
      tabs: rect(tabs)?.slice(1, 2) ?? null,
      tabsParent: tabs?.parentElement?.id ?? "",
      list: rect(list),
      paneShare: pane && box ? pane.getBoundingClientRect().width / box.width : 0,
      listScrolls: scrolls(list),
      bodyScrolls: scrolls(pane?.querySelector(".knowledge-detail-body")),
      contained: getComputedStyle(list ?? document.body).overscrollBehaviorY === "contain",
      headBottom: Math.round(pane?.querySelector(".knowledge-detail-head")?.getBoundingClientRect().bottom ?? 0),
      selected: frame?.querySelectorAll('.knowledge-list [aria-current="true"]').length ?? 0,
    };
  });
}

function knowledgePhone(browser: Browser) {
  return browser.evaluate(() => {
    const main = document.getElementById("main");
    const tabs = document.getElementById("appTabsSlot");
    const visible = (node: Element) => node.checkVisibility();
    const floor = Math.max(
      0,
      ...[document.getElementById("appTopbar"), document.querySelector(".app-layout-tabbar")]
        .filter((bar) => bar && ["sticky", "fixed"].includes(getComputedStyle(bar).position))
        .map((bar) => bar?.getBoundingClientRect().bottom ?? 0),
    );
    const heading = main?.querySelector(".knowledge-detail h2")?.getBoundingClientRect();
    const focused = document.activeElement?.getBoundingClientRect();
    const last = [...(main?.querySelectorAll(".knowledge-list > li") ?? [])].filter(visible).at(-1);
    last?.scrollIntoView({ block: "end" });
    const lastBox = last?.getBoundingClientRect();
    const covers = [...document.querySelectorAll(".app-layout-bottom, nav[aria-label]")]
      .filter((node) => getComputedStyle(node).position === "fixed")
      .map((node) => node.getBoundingClientRect().top);
    const coarse = matchMedia("(pointer: coarse)").matches;
    const controls = [
      ...(tabs?.querySelectorAll("button, input, select") ?? []),
      ...(main?.querySelectorAll("button, a, input, select, summary") ?? []),
    ];
    return {
      sideways: document.documentElement.scrollWidth - innerWidth,
      barRows: new Set(
        [...(tabs?.querySelectorAll("button") ?? [])]
          .filter(visible)
          .map((node) => Math.round(node.getBoundingClientRect().top)),
      ).size,
      listShown: Boolean(main?.querySelector(".knowledge-rows")?.checkVisibility()),
      paneBelowHeader: Boolean(heading && heading.top >= floor - 1 && heading.top < innerHeight),
      focusedInView: Boolean(focused && focused.top >= floor - 1 && focused.bottom <= innerHeight + 1),
      lastCovered: Boolean(lastBox && covers.some((top) => lastBox.bottom > top + 1)),
      clipped: [...(main?.querySelectorAll("button, h2, strong, label, .knowledge-due") ?? [])]
        .filter((node) => visible(node) && node.clientWidth > 1 && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim().slice(0, 40)),
      small: coarse
        ? controls
            .filter((node) => visible(node) && node.getBoundingClientRect().height < 44)
            .map((node) => node.textContent?.trim().slice(0, 40) || node.getAttribute("aria-label"))
        : [],
    };
  });
}

/** Text against what is behind it; fields, buttons, chosen views and rows, pills and fold cues against their ground. */
function knowledgeContrast(browser: Browser) {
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
    const roots = [document.getElementById("main"), document.getElementById("appTabsSlot")];
    const pick = (selector: string) =>
      roots.flatMap((root) => [...(root?.querySelectorAll(selector) ?? [])]).filter((node) => node.checkVisibility());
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
      getComputedStyle(node).boxShadow.match(/^(rgb|oklab|oklch|color)[^)]*\)/)?.[0] ?? "transparent";
    const named = (name: string, nodes: Element[], measure: (node: Element) => number) =>
      nodes.map((node) => [name, measure(node)] as const);
    const bordered = pick(".btn:not(:disabled)").filter((button) => {
      const style = getComputedStyle(button);
      return (
        Number.parseFloat(style.borderTopWidth) > 0 &&
        (channels(style.borderTopColor)[3] ?? 0) > 0 &&
        style.borderTopColor !== style.backgroundColor
      );
    });
    const folds = pick(
      ".knowledge-rows, .knowledge-detail-body, .knowledge-filters, .playbook-lane-steps, .playbook-scroll",
    ).filter((node) => getComputedStyle(node, "::after").display !== "none");
    const tabRow = document.getElementById("appTabsSlot");
    const marks: (readonly [string, number])[] = [
      ...named("field edge", pick(".knowledge-review :is(input, select)"), (field) =>
        edge(field, getComputedStyle(field).borderTopColor),
      ),
      ...named("playbook field edge", pick(".playbook-bar :is(input, select)"), (field) =>
        edge(field, getComputedStyle(field).borderTopColor),
      ),
      ...bordered.map(
        (button) =>
          [`${button.textContent?.trim()} edge`, edge(button, getComputedStyle(button).borderTopColor)] as const,
      ),
      ...named("chosen tab", pick('#appTabsSlot [role="tab"][aria-selected="true"]'), (tab) =>
        edge(tab, getComputedStyle(tab).outlineColor),
      ),
      ...named("chosen view", pick('#appTabsSlot [aria-pressed="true"]'), (chip) =>
        edge(chip, getComputedStyle(chip).outlineColor),
      ),
      ...named("chosen row", pick('.knowledge-list [aria-current="true"]'), (row) =>
        ratio(channels(shadow(row)), backdrop(row)),
      ),
      ...named("due pill", pick(".knowledge-due"), (pill) => edge(pill, getComputedStyle(pill).borderTopColor)),
      ...folds.map(
        (pane) =>
          [
            `${pane.className.split(" ")[0]} fold cue`,
            edge(
              pane.firstElementChild ?? pane,
              getComputedStyle(pane, "::after")[
                getComputedStyle(pane, "::after").borderTopWidth === "0px" ? "borderRightColor" : "borderTopColor"
              ],
            ),
          ] as const,
      ),
      ...(tabRow && getComputedStyle(tabRow, "::after").display !== "none"
        ? [["tab row fold cue", edge(tabRow, getComputedStyle(tabRow, "::after").borderRightColor)] as const]
        : []),
      [
        "focus ring",
        edge(
          document.querySelector(".knowledge-rows, .playbook-content") ?? document.body,
          getComputedStyle(document.documentElement).getPropertyValue("--focus-ring"),
        ),
      ] as const,
    ];
    return {
      text: [...new Set(text)],
      marks: marks.filter(([, value]) => value < 3).map(([name, value]) => `${name} ${value.toFixed(2)}`),
      measured: [...new Set(marks.map(([name]) => name))],
    };
  });
}
