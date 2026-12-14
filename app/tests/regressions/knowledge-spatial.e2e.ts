import type { Browser } from "@e2e-dev/web";
import { expect, type JsonValue } from "e2e";
import { examplePlaybook, workflowDealId } from "../../test/fixtures/deal-playbook.synthetic.ts";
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
// The library opens on its shelves; the All shelf lists every revision.
async function openKnowledge(app: App, browser: Browser, path = "/knowledge?shelf=All") {
  await app.open(path);
  await expect(browser.locator(".knowledge-list li").first()).toBeVisible();
  await settled(browser);
}
async function openRevision(browser: Browser, id: string) {
  await browser.locator(row(id)).click();
  await expect(browser.locator(".knowledge-detail h2")).toBeVisible();
  await settled(browser);
}
/** The deal-linked playbook with its first step chosen; the step offers Mark complete and Skip. */
async function openDealPlaybook(app: App, browser: Browser) {
  const playbook: JsonValue = JSON.parse(JSON.stringify(examplePlaybook(true)));
  await stubJson(app, browser, new RegExp(`/api/engine/deals/${workflowDealId}/workflow-playbook`), playbook);
  await app.open(`/knowledge?tab=playbook&deal=${workflowDealId}`);
  await browser.locator(".playbook-step").filter({ hasText: "Count the example keys" }).first().click();
  await expect(browser.locator(".playbook-primary").filter({ hasText: "Mark complete" })).toBeVisible();
  await settled(browser);
}
/** Focuses the first control matching the selector from the keyboard, so it shows its focus ring. */
async function keyboardFocus(browser: Browser, selector: string) {
  await browser.evaluate((selector) => {
    document.querySelector<HTMLElement>(selector)?.focus();
    return null;
  }, selector);
  await browser.keyboard.press("Shift+Tab");
  await browser.keyboard.press("Tab");
  const reached = await browser.evaluate(
    (selector) => Boolean(document.activeElement?.matches(`${selector}:focus-visible`)),
    selector,
  );
  expect(reached, `the keyboard reaches ${selector}`).toBe(true);
}
/**
 * The engine cannot emulate a touch screen, so the page's own pointer rules are switched to a coarse pointer's:
 * every coarse-pointer rule applies and no fine-pointer rule does. The 44px touch size proves the switch took.
 */
async function coarsePointer(browser: Browser) {
  const touch = await browser.evaluate(() => {
    const visit = (rules: CSSRuleList) => {
      for (const rule of rules) {
        if (rule instanceof CSSMediaRule) {
          const text = rule.media.mediaText;
          if (text.includes("pointer: coarse")) rule.media.mediaText = text.replaceAll("(pointer: coarse)", "all");
          else if (text.includes("pointer: fine")) rule.media.mediaText = "not all";
        }
        if (rule instanceof CSSImportRule && rule.styleSheet) visit(rule.styleSheet.cssRules);
        if (rule instanceof CSSGroupingRule) visit(rule.cssRules);
      }
    };
    for (const sheet of document.styleSheets) visit(sheet.cssRules);
    return getComputedStyle(document.documentElement).getPropertyValue("--touch").trim();
  });
  expect(touch, "coarse pointer rules apply").toBe("44px");
}
function applyTheme(browser: Browser, theme: string, assist: string) {
  return browser.evaluate(
    ([theme, assist]) => {
      document.documentElement.dataset.theme = theme;
      document.documentElement.dataset.colorAssist = assist;
      return null;
    },
    [theme, assist] as const,
  );
}
async function openPlaybook(browser: Browser) {
  await browser.locator("#knowledgeTabPlaybook").click();
  await expect(browser.locator(".playbook-step").first()).toBeVisible();
  await settled(browser);
}

// The owner's rule for Knowledge (2026-12-05): on a computer the page never scrolls on either tab, whatever is open.
// The view tabs sit in the header and never move; the list and the 400px reading pane scroll themselves side by side.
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
        // The view tabs live in the header on every computer, so switching never moves them.
        expect(fit.tabs, report).toEqual(list.tabs);
        expect(fit.tabsParent, report).toBe("appActionsSlot");
      }
      expect(list.listScrolls, report).toBe(true);
      expect(list.contained, report).toBe(true);
      // An opened revision keeps the list where it was and docks in the 400px pane beside it.
      expect(open.list?.[1], report).toBe(list.list?.[1]);
      expect(open.pane, report).toBe(400);
      expect(open.selected, report).toBe(1);
      expect(open.bodyScrolls, report).toBe(true);
      expect(open.headBottom, report).toBeLessThanOrEqual(viewport.height / 2);
    }
  },
);

test(
  "B5 Knowledge lines up mixed review evidence and fits eight shelves above three reviews",
  spatial,
  async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    const shelves = [
      "Lease terms",
      "Vendors",
      "Deal analysis",
      "Workflows",
      "Sources",
      "Rules and lessons",
      "Market notes",
    ];
    const sample = shelves.map((category, index) => ({
      ...knowledgeLibrary[index],
      title: `Example revision ${index + 1}`,
      category_group: category,
      status: "approved",
      current: true,
      due_on: ["2026-12-01", "2026-12-03", null][index] ?? null,
      stale_reasons: index < 3 ? [index === 2 ? "geography_changed" : "check_due"] : [],
    }));
    await browser.addInitScript(
      (rows) => sessionStorage.setItem("doctorcre.fixture.knowledge", JSON.stringify({ revisions: rows })),
      sample,
    );
    for (const viewport of [{ width: 1280, height: 640 }, ...computerSizes.slice(-2)]) {
      await browser.setViewport(viewport);
      await app.open("/knowledge");
      await expect(browser.locator(".knowledge-tiles button")).toHaveCount(8);
      await expect(browser.locator("#knowledgeDue + .knowledge-list button")).toHaveCount(3);
      await settled(browser);
      const fit = await browser.evaluate(() => {
        const tiles = [...document.querySelectorAll(".knowledge-tile")];
        const rows = [...document.querySelectorAll("#knowledgeDue + .knowledge-list button")];
        const bounds = (selector: string) =>
          rows.flatMap((row) => [...row.querySelectorAll(selector)].map((node) => node.getBoundingClientRect()));
        const scroller = document.querySelector(".knowledge-rows")?.getBoundingClientRect();
        const separators = rows.slice(1).map((row) => {
          const box = row.getBoundingClientRect();
          const rule = getComputedStyle(row.parentElement ?? row, "::before");
          return [box.left + parseFloat(rule.left), box.right - parseFloat(rule.right), rule.height];
        });
        return {
          tileLeft: tiles[0]?.getBoundingClientRect().left ?? 0,
          tileRight: Math.max(...tiles.map((tile) => tile.getBoundingClientRect().right)),
          separators,
          evidence: bounds(".knowledge-row-evidence").map((box) => box.width),
          deadlines: bounds(".knowledge-due").map((box) => box.right),
          heights: rows.map((row) => row.getBoundingClientRect().height),
          allVisible: [...tiles, ...rows].every((node) => {
            const box = node.getBoundingClientRect();
            return scroller && box.top >= scroller.top && box.bottom <= scroller.bottom;
          }),
        };
      });
      expect(fit.allVisible).toBe(true);
      // A wide row leaves the version and last check to the opened revision.
      expect(fit.evidence).toEqual([0, 0, 0]);
      expect(fit.deadlines.length).toBe(2);
      expect(Math.max(...fit.deadlines) - Math.min(...fit.deadlines)).toBeLessThanOrEqual(1);
      for (const [left, right, height] of fit.separators) {
        expect(Math.abs(Number(left) - fit.tileLeft)).toBeLessThanOrEqual(1);
        expect(Math.abs(Number(right) - fit.tileRight)).toBeLessThanOrEqual(1);
        expect(height).toBe("1px");
      }
      expect(Math.min(...fit.heights)).toBeGreaterThanOrEqual(52);
      expect(Math.max(...fit.heights)).toBeLessThanOrEqual(56);
    }
  },
);

test(
  "B5 Knowledge keeps full-library review rows steady without clipping tile titles when opening the reading pane",
  spatial,
  async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await prepare(app, browser);
    for (const viewport of [
      { width: 1024, height: 768 },
      { width: 1280, height: 640 },
      { width: 1366, height: 768 },
      { width: 1440, height: 900 },
    ]) {
      await browser.setViewport(viewport);
      await app.open("/knowledge");
      await expect(browser.locator(".knowledge-tiles button").first()).toBeVisible();
      await expect(browser.locator("#knowledgeDue + .knowledge-list button").first()).toBeVisible();
      await settled(browser);
      const measure = () =>
        browser.evaluate(() => {
          const rowBox = document.querySelector("#knowledgeDue + .knowledge-list button")?.getBoundingClientRect();
          const tiles = [...document.querySelectorAll(".knowledge-tile")].map((tile) => {
            const title = tile.querySelector(".v2-card-title");
            const meta = tile.querySelector(".knowledge-tile-meta");
            return {
              name: title?.textContent ?? "",
              h: Math.round(tile.getBoundingClientRect().height),
              titleClip: Boolean(
                title && (title.scrollHeight > title.clientHeight + 1 || title.scrollWidth > title.clientWidth + 1),
              ),
              metaOverflow: Boolean(meta && meta.scrollWidth > meta.clientWidth + 1),
            };
          });
          return { rowY: Math.round(rowBox?.top ?? 0), tiles };
        });
      const before = await measure();
      expect(Math.max(...before.tiles.map((tile) => tile.h))).toBeLessThanOrEqual(110);
      await browser.locator("#knowledgeDue + .knowledge-list button").first().click();
      await expect(browser.locator(".knowledge-detail h2")).toBeVisible();
      await settled(browser);
      const after = await measure();
      const ask = await browser.evaluate(() => {
        const input = document.querySelector(".knowledge-ask input")?.getBoundingClientRect();
        const footer = document.querySelector(".knowledge-decide")?.getBoundingClientRect();
        const button = document.querySelector(".knowledge-pane-toggle")?.getBoundingClientRect();
        const count = document.querySelector(".knowledge-count")?.getBoundingClientRect();
        const list = document.querySelector(".knowledge-rows")?.getBoundingClientRect();
        const pane = document.querySelector(".knowledge-detail")?.getBoundingClientRect();
        return (
          input !== undefined &&
          input.height > 0 &&
          input.bottom <= (footer?.top ?? innerHeight) &&
          button !== undefined &&
          pane !== undefined &&
          Math.abs(button.right - (pane.right - 24)) <= 1 &&
          count !== undefined &&
          list !== undefined &&
          Math.abs(count.right - (list.right - 24)) <= 1
        );
      });
      expect(ask).toBe(true);
      const report = `${viewport.width}x${viewport.height}: ${JSON.stringify({ before, after })}`;
      expect(Math.abs(after.rowY - before.rowY), report).toBeLessThanOrEqual(1);
      expect(
        after.tiles.some((t) => t.titleClip),
        report,
      ).toBe(false);
      expect(
        after.tiles.some((t) => t.metaOverflow),
        report,
      ).toBe(false);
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

test(
  "B5 Knowledge keeps focus in the list when Close follows a view that leaves the revision out",
  spatial,
  async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await prepare(app, browser);
    await openKnowledge(app, browser);
    await openRevision(browser, knowledgeTermId);
    await browser.locator(".knowledge-bar button").filter({ hasText: "Needs review" }).click();
    await expect(browser.locator(".knowledge-towns")).toBeVisible();
    await expect(browser.locator(row(knowledgeTermId))).toHaveCount(0);
    await browser.locator(".knowledge-close").click();
    await expect(browser.locator(".knowledge-detail")).toHaveCount(0);
    await expect(browser.locator(".knowledge-list [data-revision]").first()).toBeFocused();
  },
);

test(
  "B5 a decision that lands after another revision opens leaves that revision open",
  spatial,
  async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await prepare(app, browser);
    const exact = (id: string) => knowledgeLibrary.find((revision) => revision.item_id === id);
    await browser.route(/\/api\/engine\/knowledge(\?.*)?$/, (route) =>
      route.fulfill({ json: { revisions: knowledgeLibrary } }),
    );
    await browser.route(/\/api\/engine\/knowledge\/[^/]+\/1$/, (route) => {
      const id = new URL(route.request.url).pathname.split("/").at(-2) ?? "";
      const revision = exact(id);
      return revision
        ? route.fulfill({ json: { revision: { ...revision, latest_version: 1 } } })
        : route.fulfill({ status: 404, json: { error: "not_found" } });
    });
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await browser.route(/\/api\/engine\/knowledge\/[^/]+\/1\/decision$/, async (route) => {
      await held;
      await route.fulfill({ json: { item_id: knowledgeTermId, version: 1, status: "declined" } });
    });
    await openKnowledge(app, browser, "/knowledge?mode=live&shelf=All");
    await openRevision(browser, knowledgeTermId);
    await browser.locator(".knowledge-decide button").filter({ hasText: "Decline" }).click();
    await expect(browser.locator(".knowledge-decide button").filter({ hasText: "Decline" })).toBeDisabled();
    await openRevision(browser, knowledgeWorkflowId);
    const answered = browser.waitForResponse(/\/decision$/);
    release();
    await answered;
    await expect(browser.locator(".knowledge-decide button").filter({ hasText: "Publish" })).toBeEnabled();
    await settled(browser);
    const workflowTitle = String(exact(knowledgeWorkflowId)?.title);
    await expect(browser.locator(".knowledge-detail h2")).toHaveText(workflowTitle);
    await expect(browser.locator(`${row(knowledgeWorkflowId)}[aria-current="true"]`)).toBeVisible();
    await expect(browser.locator('.knowledge-list [aria-current="true"]')).toHaveCount(1);
    await expect(browser.locator(".knowledge-detail [role=status]")).toHaveCount(0);
    expect(new URL(await browser.url()).searchParams.get("item")).toBe(knowledgeWorkflowId);
  },
);

test("B5 the deal-linked playbook sits flush in the sheet as Revisions does", spatial, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await prepare(app, browser);
  const insets = () =>
    browser.evaluate(() => {
      const slot = document.getElementById("appMainSlot")?.getBoundingClientRect();
      const frame = document
        .querySelector("#knowledgeReview:not([hidden]) .knowledge-review, #dealPlaybook:not([hidden]) > .playbook")
        ?.getBoundingClientRect();
      if (!slot || !frame) return null;
      return [frame.top - slot.top, slot.right - frame.right, slot.bottom - frame.bottom, frame.left - slot.left].map(
        Math.round,
      );
    });
  for (const viewport of [computerSizes[0], computerSizes[3]]) {
    if (!viewport) continue;
    await browser.setViewport(viewport);
    await openKnowledge(app, browser);
    const revisions = await insets();
    await openPlaybook(browser);
    const template = await insets();
    await openDealPlaybook(app, browser);
    const deal = await insets();
    const report = `${viewport.width}x${viewport.height}: ${JSON.stringify({ revisions, template, deal })}`;
    for (const inset of [revisions, template, deal]) expect(inset, report).toEqual([0, 0, 0, 0]);
  }
});

test(
  "B5 reverse Tab reveals phone revisions below the sticky toolbar on the first frame",
  spatial,
  async ({ app, browser }) => {
    if (!(await isPhone(browser))) return;
    await prepare(app, browser);
    await browser.setViewport({ width: 320, height: 568 });
    await openKnowledge(app, browser);
    await browser.evaluate(() => {
      document.addEventListener("focusin", (event) => {
        if (!(event.target instanceof HTMLElement) || !event.target.matches(".knowledge-list button")) return;
        const target = event.target;
        requestAnimationFrame(() => {
          const box = target.getBoundingClientRect();
          const bar = document.querySelector(".app-layout-tabbar")?.getBoundingClientRect();
          const title = target.querySelector("strong") ?? target;
          const color = getComputedStyle(title).color;
          let opacity = 1;
          for (let node: Element | null = title; node; node = node.parentElement)
            opacity *= Number(getComputedStyle(node).opacity);
          const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
          if (!canvas) return;
          const channels = (value: string) => {
            canvas.fillStyle = "#000";
            canvas.fillStyle = value;
            canvas.clearRect(0, 0, 1, 1);
            canvas.fillRect(0, 0, 1, 1);
            return [...canvas.getImageData(0, 0, 1, 1).data].map((part, index) => (index === 3 ? part / 255 : part));
          };
          const over = (front: number[], back: number[]) =>
            [0, 1, 2].map(
              (index) => (front[index] ?? 0) * (front[3] ?? 1) + (back[index] ?? 0) * (1 - (front[3] ?? 1)),
            );
          // The row's ground is the nearest painted layer behind it, composited down to the page.
          const ground = (node: Element | null): number[] => {
            if (!node) return [255, 255, 255];
            const own = channels(getComputedStyle(node).backgroundColor);
            return (own[3] ?? 0) >= 1 ? own : over(own, ground(node.parentElement));
          };
          const background = ground(title);
          const foreground = over(channels(color), background).map(
            (value, index) => value * opacity + (background[index] ?? 0) * (1 - opacity),
          );
          const luminance = (rgb: number[]) =>
            rgb.reduce((sum, value, index) => {
              const c = value / 255;
              return (
                sum +
                (index === 0 ? 0.2126 : index === 1 ? 0.7152 : 0.0722) *
                  (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
              );
            }, 0);
          const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
          document.body.dataset.revisionFrame = JSON.stringify({
            top: box.top,
            floor: bar?.bottom,
            contrast: ((values[0] ?? 0) + 0.05) / ((values[1] ?? 0) + 0.05),
            title: target.textContent,
            id: target.dataset.revision,
          });
        });
      });
      return null;
    });
    for (const [theme, assist] of [
      ["dark", "off"],
      ["light", "off"],
      ["dark", "on"],
      ["light", "on"],
    ] as const) {
      await applyTheme(browser, theme, assist);
      await settled(browser);
      await keyboardFocus(browser, ".knowledge-rows > section:last-of-type li:last-child button");
      const ids = await browser.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".knowledge-list button")].map(
          (button) => button.dataset.revision ?? "",
        ),
      );
      expect(ids.length).toBeGreaterThan(20);
      for (let index = ids.length - 2; index >= 0; index--) {
        await browser.keyboard.press("Shift+Tab");
        const frame = await browser.evaluate(async () => {
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          return JSON.parse(document.body.dataset.revisionFrame ?? "null");
        });
        expect(frame, `${theme}/${assist} row ${index}`).not.toBeNull();
        expect(frame.id).toBe(ids[index]);
        expect(frame.top, frame.title).toBeGreaterThanOrEqual(frame.floor - 1);
        expect(frame.contrast, frame.title).toBeGreaterThanOrEqual(4.5);
      }
    }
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
    if (viewport.width <= 390) {
      expect(Math.abs(list.searchGap - 8), report).toBeLessThanOrEqual(1);
      expect(list.searchCenters, report).toBeLessThanOrEqual(1);
    }
    expect(list.clipped, report).toEqual([]);
    expect(list.small, report).toEqual([]);
    // The last revision scrolls clear of the bottom menu, even on a turned phone.
    expect(list.lastCovered, report).toBe(false);
    // An opened revision is a full-width sheet over the list; a wide touch screen docks it beside the list.
    const target = browser.locator(row(knowledgeWorkflowId));
    await target.click();
    await expect(browser.locator(".knowledge-detail h2")).toBeVisible();
    await settled(browser);
    const opened = await knowledgePhone(browser);
    expect(opened.sheet || opened.docked, `${report} opened`).toBe(true);
    expect(opened.sideways, `${report} opened`).toBeLessThanOrEqual(0);
    expect(opened.clipped, `${report} opened`).toEqual([]);
    expect(opened.small, `${report} opened`).toEqual([]);
    expect(opened.paneBelowHeader, `${report} opened`).toBe(true);
    await browser.locator(".knowledge-close").click();
    await expect(browser.locator(".knowledge-rows")).toBeVisible();
    await expect(target).toBeFocused();
    expect((await knowledgePhone(browser)).focusedInView, `${report} back`).toBe(true);
    await openPlaybook(browser);
    const playbook = await knowledgePhone(browser);
    expect(playbook.sideways, `${report} playbook`).toBeLessThanOrEqual(0);
    expect(playbook.barRows, `${report} playbook`).toBe(1);
    expect(playbook.small, `${report} playbook`).toEqual([]);
  }
  // A touch screen gives every link in the playbook, a step's template among them, a whole fingertip to land on.
  await browser.setViewport({ width: 390, height: 844 });
  await openKnowledge(app, browser);
  await openPlaybook(browser);
  await coarsePointer(browser);
  await browser.locator(".playbook-step").filter({ hasText: "Count the example keys" }).first().click();
  await browser.locator(".playbook summary").filter({ hasText: "Example key log" }).first().click();
  const template = browser.locator(".playbook a").filter({ hasText: "Download template" }).first();
  await expect(template).toBeVisible();
  const size = await browser.evaluate(() => {
    const box = [...document.querySelectorAll(".playbook a")]
      .find((link) => link.textContent?.trim() === "Download template")
      ?.getBoundingClientRect();
    return box ? [box.width, box.height] : [0, 0];
  });
  expect(size[0], `template link ${size}`).toBeGreaterThanOrEqual(44);
  expect(size[1], `template link ${size}`).toBeGreaterThanOrEqual(44);
});

test("B5 Knowledge scrolls each frame on its own", spatial, async ({ app, browser }) => {
  const phone = await isPhone(browser);
  await prepare(app, browser);
  await browser.setViewport(phone ? { width: 320, height: 568 } : { width: 1024, height: 768 });
  await openKnowledge(app, browser);
  // A narrow phone wraps the filter row rather than sliding the page sideways.
  if (phone) {
    const gaps = await browser.evaluate(() => {
      const tabs = document.querySelector(".knowledge-tabs");
      const scope = document.querySelector(".knowledge-bar .v2-segmented");
      const filter = document.querySelector(".knowledge-bar > .v2-btn");
      const search = document.querySelector(".knowledge-search .v2-field");
      if (!tabs || !scope || !filter || !search) throw Error("Missing Knowledge's phone controls");
      const first = [scope, filter].map((node) => node.getBoundingClientRect());
      return [
        Math.min(...first.map((box) => box.top)) - tabs.getBoundingClientRect().bottom,
        search.getBoundingClientRect().top - Math.max(...first.map((box) => box.bottom)),
      ];
    });
    for (const gap of gaps) {
      expect(gap, JSON.stringify(gaps)).toBeGreaterThanOrEqual(8);
      expect(gap, JSON.stringify(gaps)).toBeLessThanOrEqual(10);
    }
    await browser.locator(".knowledge-bar button").filter({ hasText: "Filter" }).click();
    await expect(browser.locator(".knowledge-filters")).toBeVisible();
    await settled(browser);
    expect(await browser.evaluate(() => document.documentElement.scrollWidth - innerWidth), "sideways").toBe(0);
    return;
  }
  expect(await scrolls(browser, ".knowledge-rows", "block"), "list scrolls").toBe(true);
  await openRevision(browser, knowledgeWorkflowId);
  expect(await scrolls(browser, ".knowledge-detail-body", "block"), "revision scrolls").toBe(true);
  await openPlaybook(browser);
  expect(await scrolls(browser, ".playbook-scroll", "inline"), "board slides").toBe(true);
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
      await applyTheme(browser, theme, assist);
      await settled(browser);
      for (const selector of [
        ".knowledge-bar .v2-segment:nth-of-type(1)",
        ".knowledge-bar .v2-segment:nth-of-type(2)",
        ".knowledge-bar > .v2-btn",
        "#knowledgeTabRevisions",
      ]) {
        await keyboardFocus(browser, selector);
        const ring = await browser.evaluate(
          (selector) =>
            Number.parseFloat(getComputedStyle(document.querySelector(selector) ?? document.body).outlineWidth),
          selector,
        );
        expect(ring, `${selector} shows a 2px focus ring`).toBe(2);
        const contrast = await knowledgeContrast(browser);
        expect(contrast.marks, `${selector} focus contrast`).toEqual([]);
        expect(contrast.measured).toContain(
          `${await browser.evaluate((selector) => document.querySelector(selector)?.textContent?.trim() ?? "", selector)} focus ring`,
        );
      }
      await browser.locator(".knowledge-bar button").filter({ hasText: "Filter" }).click();
      await expect(browser.locator(".knowledge-filters input").first()).toBeVisible();
      await settled(browser);
      await keyboardFocus(browser, ".knowledge-list [data-revision]");
      const list = await knowledgeContrast(browser);
      // A phone shows the list or the opened revision, so each is measured as it shows.
      await openRevision(browser, knowledgeTermId);
      await expect(browser.locator(".knowledge-decide button").filter({ hasText: "Retire" })).toBeVisible();
      await keyboardFocus(browser, '.knowledge-decide button[value="approve"]');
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
      // A deal's playbook: the chosen step, its filled actions under keyboard focus, and the empty step search.
      await openDealPlaybook(app, browser);
      await applyTheme(browser, theme, assist);
      await settled(browser);
      await keyboardFocus(browser, ".playbook-primary");
      const deal = await knowledgeContrast(browser);
      await browser
        .locator(".playbook-control")
        .filter({ hasText: /^Skip$/ })
        .click();
      await expect(browser.locator("form .playbook-primary")).toBeVisible();
      await keyboardFocus(browser, "form .playbook-primary");
      const skip = await knowledgeContrast(browser);
      const states = { list, term, stale, review, playbook, deal, skip };
      for (const [state, { text, marks }] of Object.entries(states)) {
        expect(text, `text and placeholders under 4.5:1 in the ${state}`).toEqual([]);
        expect(marks, `fields, buttons, chosen views, rows and focus under 3:1 in the ${state}`).toEqual([]);
      }
      const measured = Object.values(states).flatMap(({ measured }) => measured);
      expect(measured, "the open controls were measured").toEqual(
        expect.arrayContaining([
          "field edge",
          "chosen tab",
          "chosen view",
          "row focus ring",
          "Publish focus ring",
          "Mark complete focus ring",
          "Save skip focus ring",
          "chosen step",
          "Search steps placeholder",
          "playbook field edge",
          // A phone's opened revision covers the list, so only a computer shows the chosen row.
          ...(phone ? [] : ["chosen row"]),
        ]),
      );
    },
  );

/** Whether the matching frame holds more than it shows and scrolls it itself. */
function scrolls(browser: Browser, selector: string, axis: "block" | "inline") {
  return browser.evaluate(
    ([selector, axis]) => {
      const node = document.querySelector(selector);
      if (!node) return false;
      const style = getComputedStyle(node);
      return axis === "block"
        ? node.scrollHeight > node.clientHeight + 1 && ["auto", "scroll"].includes(style.overflowY)
        : node.scrollWidth > node.clientWidth + 1 && ["auto", "scroll"].includes(style.overflowX);
    },
    [selector, axis] as const,
  );
}

function knowledgeFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const frame =
      document.querySelector("#knowledgeReview:not([hidden]) .knowledge-review") ??
      document.querySelector("#dealPlaybook:not([hidden]) > .playbook");
    const tabs = document.querySelector(".knowledge-tabs");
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
      spill: Math.max(
        box ? box.bottom - innerHeight : 0,
        ...inner.map((node) => (box ? node.getBoundingClientRect().bottom - box.bottom : 0)),
      ),
      tabs: rect(tabs)?.slice(1, 2) ?? null,
      tabsParent: tabs?.parentElement?.id ?? "",
      list: rect(list),
      pane: pane ? Math.round(pane.getBoundingClientRect().width) : 0,
      listScrolls: scrolls(list),
      bodyScrolls: scrolls(pane?.querySelector(".knowledge-detail-body")),
      contained: getComputedStyle(list ?? document.body).overscrollBehaviorY === "contain",
      headBottom: Math.round(pane?.querySelector(".v2-pane-title")?.getBoundingClientRect().bottom ?? 0),
      selected: frame?.querySelectorAll('.knowledge-list [aria-current="true"]').length ?? 0,
    };
  });
}

function knowledgePhone(browser: Browser) {
  return browser.evaluate(() => {
    const main = document.getElementById("main");
    const tabs = document.getElementById("appTabsSlot");
    const visible = (node: Element) => node.checkVisibility();
    const sheet = Boolean(document.querySelector("dialog.knowledge-detail")?.matches(":modal"));
    const floor = Math.max(
      0,
      ...[
        sheet ? null : document.getElementById("appTopbar"),
        sheet ? null : document.querySelector(".app-layout-tabbar"),
      ]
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
    const bar = main?.querySelector(".knowledge-bar") ?? tabs;
    const search = bar?.querySelector(".knowledge-search input")?.getBoundingClientRect() ?? new DOMRect();
    const count = bar?.querySelector(".knowledge-count")?.getBoundingClientRect() ?? new DOMRect();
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
      searchGap: count.left - search.right,
      searchCenters: Math.abs((count.top + count.bottom - search.top - search.bottom) / 2),
      sheet,
      docked: Boolean(main?.querySelector("aside.knowledge-detail")?.checkVisibility()),
      headingTop: Math.round(heading?.top ?? -1),
      floor: Math.round(floor),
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

/** Text against what is behind it; fields, buttons, chosen views and rows, and focus rings against their ground. */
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
    const roots = ["main", "appTabsSlot", "appActionsSlot"].map((id) => document.getElementById(id));
    const pick = (selector: string) =>
      roots.flatMap((root) => [...(root?.querySelectorAll(selector) ?? [])]).filter((node) => node.checkVisibility());
    // An edge counts only where it is painted: a zero width or no style draws nothing, whatever its color.
    const painted = (style: CSSStyleDeclaration, side: "Top" | "Right") =>
      Number.parseFloat(style[`border${side}Width`]) > 0 && style[`border${side}Style`] !== "none"
        ? style[`border${side}Color`]
        : "transparent";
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
    // A ring or outline drawn inside the control meets its own fill; one drawn outside meets the ground around it.
    const outline = (node: Element) => {
      const style = getComputedStyle(node);
      if (Number.parseFloat(style.outlineWidth) <= 0 || style.outlineStyle === "none") return 1;
      const color = channels(style.outlineColor);
      return Number.parseFloat(style.outlineOffset) < 0
        ? Math.min(ratio(color, backdrop(node)), ratio(color, backdrop(node.parentElement)))
        : ratio(color, backdrop(node.parentElement));
    };
    const focused = document.activeElement?.matches(":focus-visible") ? document.activeElement : null;
    const shadow = (node: Element) =>
      getComputedStyle(node).boxShadow.match(/^(rgb|oklab|oklch|color)[^)]*\)/)?.[0] ?? "transparent";
    const named = (name: string, nodes: Element[], measure: (node: Element) => number) =>
      nodes.map((node) => [name, measure(node)] as const);
    const bordered = pick(".v2-btn:not(:disabled)").filter((button) => {
      const style = getComputedStyle(button);
      return (channels(painted(style, "Top"))[3] ?? 0) > 0 && style.borderTopColor !== style.backgroundColor;
    });
    const marks: (readonly [string, number, number?])[] = [
      ...named("field edge", pick(".knowledge-review :is(input, select)"), (field) =>
        edge(field, painted(getComputedStyle(field), "Top")),
      ),
      ...named("playbook field edge", pick(".playbook-bar :is(input, select)"), (field) =>
        edge(field, painted(getComputedStyle(field), "Top")),
      ),
      ...bordered.map(
        (button) =>
          [`${button.textContent?.trim()} edge`, edge(button, painted(getComputedStyle(button), "Top"))] as const,
      ),
      ...pick("input[placeholder]")
        .filter((field) => field instanceof HTMLInputElement && !field.value)
        .map(
          (field) =>
            [
              `${field.getAttribute("placeholder")} placeholder`,
              ratio(channels(getComputedStyle(field, "::placeholder").color), backdrop(field)),
              4.5,
            ] as const,
        ),
      ...named("chosen step", pick('.playbook-step[aria-pressed="true"]'), (step) => edge(step, shadow(step))),
      ...(focused
        ? [
            [
              `${focused.closest("[data-revision]") ? "row" : focused.textContent?.trim()} focus ring`,
              outline(focused),
            ] as const,
          ]
        : []),
      ...named("chosen tab", pick('[role="tab"][aria-selected="true"]'), (tab) => edge(tab, shadow(tab))),
      ...named("chosen view", pick('[aria-pressed="true"]:not(.playbook-step)'), (chip) => edge(chip, shadow(chip))),
      ...named("chosen row", pick('.knowledge-list [aria-current="true"]'), (row) =>
        ratio(channels(shadow(row)), backdrop(row)),
      ),
    ];
    return {
      text: [...new Set(text)],
      marks: marks
        .filter(([, value, least = 3]) => value < least)
        .map(([name, value]) => `${name} ${value.toFixed(2)}`),
      measured: [...new Set(marks.map(([name]) => name))],
    };
  });
}
