import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import {
  approvalChat,
  approvalTurns,
  docLink,
  fullChat,
  fullChats,
  fullTurns,
  leadJobs,
  otherChat,
} from "../fixtures/doc-chats-spatial.ts";
import { isPhone, spatialTest, stubJson } from "./spatial.ts";

// The owner's rule for Ask Doc (flows B4, v2 §3.10): on a computer the page never scrolls, however long the chat or
// whatever card is open. Three regions sit under one header row and one hairline. The 280px chats rail, the thread on
// a 720px measure and the context rail each scroll inside themselves.
const test = spatialTest();
type App = { open(path: string): Promise<void>; baseUrl?: string | undefined };
const fullPath = `/doc-chats?mode=live&id=${fullChat.id}`;
const computerSizes = [
  { width: 1024, height: 768 },
  { width: 1280, height: 640 },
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

const instructions = "Compare the example sites and summarize the differences. ".repeat(6).trim();

async function stubChats(app: App, browser: Browser, chats = fullChats) {
  await stubJson(app, browser, /\/api\/engine\/doc\/conversations(\?.*)?$/, {
    conversations: chats,
    next_before: null,
  });
  await stubJson(app, browser, /\/api\/engine\/doc\/link$/, docLink);
  await stubJson(app, browser, new RegExp(`/api/engine/doc/conversations/${approvalChat.id}(\\?.*)?$`), {
    conversation: approvalChat,
    turns: approvalTurns,
  });
  await stubJson(app, browser, new RegExp(`/api/engine/doc/conversations/${otherChat.id}(\\?.*)?$`), {
    conversation: otherChat,
    turns: fullTurns.slice(0, 1),
  });
  await stubJson(app, browser, new RegExp(`/api/engine/doc/conversations/${fullChat.id}(\\?.*)?$`), {
    conversation: fullChat,
    turns: fullTurns,
    child_jobs: leadJobs.map((job, index) => (index === 0 ? { ...job, prompt: instructions } : job)),
  });
}
/** Resolves once every finite animation has finished; a working chat's spinner turns for as long as Doc works. */
function settled(browser: Browser) {
  return browser.evaluate(async () => {
    const finite = document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY);
    await Promise.all(finite.map((animation) => animation.finished.catch(() => null)));
    return null;
  });
}
async function openFull(app: App, browser: Browser) {
  await app.open(fullPath);
  await expect(browser.locator(".doc-chat__turns > li").first()).toBeVisible();
  await settled(browser);
}

type DocFit = Awaited<ReturnType<typeof docFit>>;
function docFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const frame = document.querySelector(".doc-chat-page");
    const pane = document.querySelector(".doc-chat__scroll");
    const composer = document.querySelector(".doc-chat__composer");
    const rail = document.querySelector(".doc-chat__chats");
    const thread = document.querySelector(".doc-chat__layout > section");
    const context = document.querySelector(".doc-chat__context:not([hidden])");
    const box = (node: Element | null | undefined) => node?.getBoundingClientRect();
    const sheetBox = box(document.getElementById("appSheet"));
    const slotBox = box(slot);
    const topbarBox = box(document.getElementById("appTopbar"));
    const tabbarBox = box(document.querySelector(".app-layout-tabbar"));
    const frameBox = box(frame);
    const paneBox = box(pane);
    const turnsBox = box(document.querySelector(".doc-chat__turns"));
    const lastBox = box([...document.querySelectorAll(".doc-chat__turns > li")].at(-1));
    const composerBox = box(composer);
    const promptBox = box(document.querySelector(".doc-chat__empty"));
    const panes = [pane, rail, context?.querySelector(".v2-pane-body")];
    // Unselected rows reclaim the menu column and align on one time/mark edge; the selected row clears its visible menu.
    const times = [...(rail?.querySelectorAll(":scope > ul > li:not(:has(> .v2-row.is-selected)) time") ?? [])].filter(
      (node) => node.checkVisibility(),
    );
    const marks = [
      ...(rail?.querySelectorAll(":scope > ul > li:not(:has(> .v2-row.is-selected)) .doc-chat__chat-mark[data-mark]") ??
        []),
    ];
    const topStrip = pane ? getComputedStyle(pane, "::after").content : "";
    const lastRow = [...(rail?.querySelectorAll(":scope > ul > li") ?? [])].at(-1);
    let railTail = 0;
    if (rail && lastRow) {
      const previous = rail.scrollTop;
      rail.scrollTop = rail.scrollHeight;
      railTail = rail.getBoundingClientRect().bottom - lastRow.getBoundingClientRect().bottom;
      rail.scrollTop = previous;
    }
    return {
      headerRow: Boolean(
        topbarBox &&
          tabbarBox &&
          Math.abs(topbarBox.top - tabbarBox.top) <= 1 &&
          Math.abs(topbarBox.bottom - tabbarBox.bottom) <= 1,
      ),
      chrome: slotBox && sheetBox ? slotBox.top - sheetBox.top : Number.POSITIVE_INFINITY,
      columnTops: [
        ...new Set(
          [rail, thread, context]
            .filter((node) => node?.checkVisibility())
            .map((node) => Math.round(node?.getBoundingClientRect().top ?? 0)),
        ),
      ],
      markEdges: [...new Set(marks.map((node) => Math.round(node.getBoundingClientRect().left)))],
      topSliced: Boolean(
        paneBox &&
          turnsBox &&
          document
            .elementFromPoint(turnsBox.left + turnsBox.width / 2, paneBox.top + 1)
            ?.closest(
              ".doc-chat__answer, .doc-chat__question, .doc-chat__record-chips, .doc-chat__sources, .doc-chat__follow-ups",
            ),
      ),
      topStrip,
      timeEdges: [...new Set(times.map((node) => Math.round(node.getBoundingClientRect().right)))],
      railTail,
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: slot ? slot.scrollHeight - slot.clientHeight : 0,
      frameBottom: frameBox ? frameBox.bottom - innerHeight : Number.POSITIVE_INFINITY,
      rail: Math.round(box(rail)?.width ?? 0),
      measure: Math.round(turnsBox?.width ?? box(document.querySelector(".doc-chat__empty"))?.width ?? 0),
      thread: Math.round(box(thread)?.width ?? 0),
      toolbarInBand: Boolean(document.querySelector("#appToolsSlot .doc-chat__toolbar")),
      paneHeight: paneBox?.height ?? 0,
      // The chat opens at its latest turn, which shows whole above the question box.
      latestShown: Boolean(lastBox && paneBox && lastBox.bottom <= paneBox.bottom + 1 && lastBox.bottom > paneBox.top),
      composerBottom: composerBox?.bottom ?? 0,
      composerClear: Boolean(paneBox && composerBox && paneBox.bottom <= composerBox.top + 1),
      landingOffset:
        promptBox && composerBox && frameBox
          ? Math.abs((promptBox.top + composerBox.bottom - frameBox.top - frameBox.bottom) / 2)
          : null,
      contained: panes.every((node) => !node || getComputedStyle(node).overscrollBehaviorY === "contain"),
      // A word in a table cell, in a written answer or a visual, that breaks onto a second line away from a hyphen.
      brokenWords: [...(frame?.querySelectorAll(".doc-chat__table :is(th, td)") ?? [])].flatMap((cell) =>
        [...cell.childNodes]
          .filter((child) => child.nodeType === Node.TEXT_NODE)
          .flatMap((child) =>
            [...(child.textContent ?? "").matchAll(/[^\s-]+/g)]
              .filter(({ 0: word, index }) => {
                const range = document.createRange();
                range.setStart(child, index);
                range.setEnd(child, index + word.length);
                return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size > 1;
              })
              .map(({ 0: word }) => word),
          ),
      ),
      tableScrolls: [...(frame?.querySelectorAll(".doc-chat__table-scroll") ?? [])].map(
        (node) => getComputedStyle(node).overflowX,
      ),
      clipped: [...(frame?.querySelectorAll("button, .v2-btn, h2, .doc-chat__speaker, .doc-chat__job-state") ?? [])]
        .filter((node) => node.checkVisibility() && node.clientWidth > 1 && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim()),
    };
  });
}
function expectComputerFits(fit: DocFit, report: string) {
  expect(fit.page, report).toBeLessThanOrEqual(0);
  expect(fit.region, report).toBeLessThanOrEqual(0);
  expect(fit.sideways, report).toBeLessThanOrEqual(0);
  expect(fit.frameBottom, report).toBeLessThanOrEqual(0);
  expect(fit.contained, report).toBe(true);
  expect(fit.clipped, report).toEqual([]);
  expect(fit.brokenWords, report).toEqual([]);
  expect(
    fit.tableScrolls.filter((overflow) => overflow !== "auto"),
    report,
  ).toEqual([]);
}

for (const state of ["new", "full"] as const)
  test(`B4 Ask Doc fills a computer screen without scrolling in a ${state} chat`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await stubChats(app, browser);
    for (const viewport of computerSizes) {
      await browser.setViewport(viewport);
      if (state === "full") await openFull(app, browser);
      else {
        await app.open("/doc-chats?mode=live");
        await expect(browser.locator(".doc-chat__empty")).toHaveText("What do you need?");
        await settled(browser);
      }
      const fit = await docFit(browser);
      const report = `${state} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
      expectComputerFits(fit, report);
      expect(fit.headerRow, report).toBe(true);
      expect(fit.chrome, report).toBeLessThanOrEqual(49);
      expect(fit.columnTops, report).toHaveLength(1);
      // From 1280px the rail stays between 280px and 352px, and the thread reads at 720px wherever it has room.
      expect(fit.toolbarInBand, report).toBe(true);
      expect(fit.measure, report).toBeLessThanOrEqual(720);
      if (viewport.width >= 1280) {
        expect(fit.rail, report).toBeGreaterThanOrEqual(280);
        expect(fit.rail, report).toBeLessThanOrEqual(352);
      }
      if (fit.thread >= 720 + 2 * 24) expect(fit.measure, report).toBe(720);
      expect(fit.composerClear, report).toBe(true);
      if (state === "full") {
        expect(fit.composerBottom, report).toBeGreaterThanOrEqual(viewport.height - 120);
        expect(fit.latestShown, report).toBe(true);
        expect(fit.timeEdges, report).toHaveLength(1);
        expect(fit.markEdges.length, report).toBeLessThanOrEqual(1);
        expect(fit.topSliced, report).toBe(false);
        expect(fit.railTail, report).toBeGreaterThanOrEqual(12);
        expect(fit.paneHeight, report).toBeGreaterThanOrEqual(240);
      } else {
        expect(fit.landingOffset ?? Number.POSITIVE_INFINITY, report).toBeLessThanOrEqual(24);
      }
    }
  });

test("B4 Ask Doc keeps long questions, open cards and lead jobs inside a computer screen", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubChats(app, browser);
  for (const viewport of [computerSizes[0], computerSizes[1]]) {
    if (!viewport) continue;
    await browser.setViewport(viewport);
    await openFull(app, browser);
    const fits: Record<string, DocFit> = {};
    // A save card, a wide table and a wide written table scrolled into the conversation's frame.
    for (const [name, index] of [
      ["table", 1],
      ["save card", 4],
      ["written table", 7],
    ] as const) {
      await browser.evaluate((turn) => {
        document.querySelectorAll(".doc-chat__turns > li")[turn]?.scrollIntoView({ block: "start" });
        return null;
      }, index);
      fits[name] = await docFit(browser);
    }
    await browser.locator(".doc-chat__job-queue .doc-chat__job-main").first().click();
    await expect(browser.locator(".doc-chat__job-detail")).toBeVisible();
    await expect(browser.locator(".doc-chat__job-detail > p")).toHaveText(instructions);
    const layout = await browser.evaluate(() => {
      const card = document.querySelector(".doc-chat__job-queue li > p");
      const search = document.querySelector(".doc-chat__search input");
      const title = document.querySelector("#docTitle");
      if (!card || !search || !title) throw Error("Missing job, chat search or title");
      return {
        lines: card.clientHeight / parseFloat(getComputedStyle(card).lineHeight),
        offset: search.getBoundingClientRect().left - title.getBoundingClientRect().left,
      };
    });
    expect(layout.lines).toBeLessThanOrEqual(2.1);
    expect(Math.abs(layout.offset)).toBeLessThanOrEqual(1);
    fits["open job"] = await docFit(browser);
    // A long question grows the box a few lines at most, never the page.
    await browser.locator("#docQuestion").fill(Array.from({ length: 40 }, (_, line) => `Demo line ${line}`).join("\n"));
    fits.typing = await docFit(browser);
    const composer = await browser.evaluate(
      () => document.querySelector(".doc-chat__composer")?.getBoundingClientRect().height ?? 0,
    );
    for (const [name, fit] of Object.entries(fits)) {
      const report = `${name} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
      expectComputerFits(fit, report);
      expect(fit.paneHeight, report).toBeGreaterThanOrEqual(name === "typing" ? 120 : 240);
    }
    expect(fits.table?.topStrip, "the conversation scrolls flush under the toolbar line").toBe("none");
    expect(composer, "typing box height").toBeLessThanOrEqual(viewport.height * 0.4 + 80);
    await browser.locator("#docQuestion").fill("");
  }
});

function phoneFit(browser: Browser) {
  return browser.evaluate(() => {
    const page = document.querySelector(".doc-chat-page");
    const pane = document.querySelector(".doc-chat__scroll")?.getBoundingClientRect();
    const composer = document.querySelector(".doc-chat__composer")?.getBoundingClientRect();
    const menu = document.querySelector("nav[aria-label='Phone navigation']");
    const menuTop =
      menu && getComputedStyle(menu).position === "fixed" && menu.checkVisibility()
        ? menu.getBoundingClientRect().top
        : innerHeight;
    const visible = (node: Element) => node.checkVisibility() && !node.closest("[aria-hidden='true'], .sr-only");
    const band = document.getElementById("docBand");
    const share = [...(band?.querySelectorAll("button") ?? [])].find(
      (node) => node.getAttribute("aria-label") === "Share read-only copy",
    );
    // The band slides sideways on a narrow phone, so Share is brought into view the way a swipe would.
    share?.scrollIntoView({ block: "nearest", inline: "nearest" });
    const shareBox = share?.getBoundingClientRect();
    const shareHit =
      shareBox && document.elementFromPoint(shareBox.x + shareBox.width / 2, shareBox.y + shareBox.height / 2);
    return {
      // Share read-only copy is on screen and a tap on it lands on it, not on a pane drawn over it.
      shareReachable: Boolean(share && shareHit && share.contains(shareHit)),
      sideways: document.documentElement.scrollWidth - innerWidth,
      composerAboveMenu: Boolean(composer && composer.bottom <= menuTop + 1 && composer.top >= 0),
      // The conversation keeps a strip of the screen and ends above the question box.
      paneHeight: pane?.height ?? 0,
      paneClear: Boolean(pane && composer && pane.bottom <= composer.top + 1),
      clipped: [page, band]
        .flatMap((root) => [
          ...(root?.querySelectorAll("button, .v2-btn, h2, .doc-chat__speaker, .doc-chat__job-state, time") ?? []),
        ])
        .filter((node) => visible(node) && node.clientWidth > 1 && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim()),
      small: [page, band]
        .flatMap((root) => [
          ...(root?.querySelectorAll(
            "button, a, input:not([type='file']), select, textarea, summary, [role='button']",
          ) ?? []),
        ])
        // A link inside a sentence keeps its line height (WCAG 2.5.8 inline exception).
        .filter((node) => visible(node) && !node.closest(".doc-chat__proposal-for"))
        .filter((node) => {
          const { width, height } = node.getBoundingClientRect();
          return width < 44 || height < 44;
        })
        .map((node) => node.textContent?.trim() || node.getAttribute("aria-label")),
    };
  });
}

test("B4 Ask Doc reads cleanly on a phone and a small touch screen", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (!(await isPhone(browser))) return;
  await stubChats(app, browser);
  for (const viewport of phoneSizes) {
    await browser.setViewport(viewport);
    await openFull(app, browser);
    await simulateTouch(browser);
    const fit = await phoneFit(browser);
    const report = `${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
    expect(fit.sideways, report).toBeLessThanOrEqual(0);
    expect(fit.shareReachable, report).toBe(true);
    expect(fit.composerAboveMenu, report).toBe(true);
    expect(fit.paneClear, report).toBe(true);
    expect(fit.paneHeight, report).toBeGreaterThanOrEqual(
      viewport.height > 600 ? 160 : viewport.height > 500 ? 120 : 60,
    );
    expect(fit.clipped, report).toEqual([]);
    expect(fit.small, report).toEqual([]);
    // Lead jobs fold to one line on a phone; opened, they stay inside the screen and leave the toolbar and a
    // strip of the conversation uncovered.
    const toggle = browser.locator(".doc-chat__jobs-toggle");
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    const headingInset = await browser.evaluate(() => {
      const title = document.querySelector(".doc-chat__jobs-head h2");
      const turns = document.querySelector(".doc-chat__turns");
      if (!title || !turns) throw Error("Missing Lead jobs or the conversation");
      return title.getBoundingClientRect().left - turns.getBoundingClientRect().left;
    });
    expect(Math.abs(headingInset), `Lead jobs is ${headingInset}px from the conversation edge`).toBeLessThanOrEqual(1);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const opened = await phoneFit(browser);
    const jobsReport = `${report} jobs: ${JSON.stringify(opened)}`;
    expect(opened.sideways, jobsReport).toBeLessThanOrEqual(0);
    expect(opened.composerAboveMenu, jobsReport).toBe(true);
    expect(opened.shareReachable, jobsReport).toBe(true);
    expect(opened.paneClear, jobsReport).toBe(true);
    expect(opened.paneHeight, jobsReport).toBeGreaterThanOrEqual(48);
    expect(opened.clipped, jobsReport).toEqual([]);
    expect(opened.small, jobsReport).toEqual([]);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
  }
});

for (const state of ["during the answer", "after the answer"] as const)
  test(`Ask Doc's speaker label clears the conversation ${state}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    await browser.setViewport((await isPhone(browser)) ? { width: 390, height: 844 } : { width: 1440, height: 900 });
    await stubChats(app, browser);
    await openFull(app, browser);
    const fit = await browser.evaluate((state) => {
      const pane = document.querySelector(".doc-chat__scroll");
      const turn = pane?.querySelector(".doc-chat__turns > li");
      const answer = turn?.querySelector(".doc-chat__answer");
      const speaker = turn?.querySelector(".doc-chat__speaker-row");
      const text = speaker?.querySelector(".doc-chat__speaker");
      const chip = turn?.querySelector(".doc-chat__sources a");
      if (!pane || !answer || !speaker || !text || !chip) throw Error("Missing Doc answer or source chip");
      const { top, bottom } = pane.getBoundingClientRect();
      const answerBox = answer.getBoundingClientRect();
      pane.scrollTop += (state === "during the answer" ? answerBox.top + 40 : answerBox.bottom + 4) - top;
      const label = speaker.getBoundingClientRect();
      const source = chip.getBoundingClientRect();
      return {
        stickyTop: label.top - top,
        stickyBottom: label.bottom - top,
        clearance: label.bottom - text.getBoundingClientRect().bottom,
        answerEnd: answer.getBoundingClientRect().bottom - top,
        sourceVisible: source.bottom > top && source.top < bottom,
      };
    }, state);
    const report = JSON.stringify(fit);
    if (state === "during the answer") {
      expect(Math.abs(fit.stickyTop), report).toBeLessThanOrEqual(1);
      expect(fit.clearance, report).toBeGreaterThanOrEqual(8);
    } else {
      expect(Math.abs(fit.answerEnd + 4), report).toBeLessThanOrEqual(1);
      expect(fit.sourceVisible, report).toBe(true);
      expect(fit.stickyBottom, report).toBeLessThanOrEqual(1);
    }
  });

test("B4 Ask Doc keeps a drafted question across chat switches", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await stubChats(app, browser);
  await openFull(app, browser);
  const draft = "Example draft about the sample lease";
  await browser.locator("#docQuestion").fill(draft);
  await app.open(`/doc-chats?mode=live&id=${otherChat.id}`);
  await expect(browser.locator(".doc-chat__turns > li").first()).toBeVisible();
  await expect(browser.locator("#docQuestion")).toHaveValue("");
  await openFull(app, browser);
  await expect(browser.locator("#docQuestion")).toHaveValue(draft);
});

for (const [theme, assist] of [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const)
  test(`B4 chat rail keeps keyboard focus inside rows in ${theme} with Color Assist ${assist}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await browser.setViewport({ width: 1024, height: 768 });
    await stubChats(app, browser);
    await openFull(app, browser);
    await browser.evaluate(
      ([theme, assist]) => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.dataset.colorAssist = assist;
        return null;
      },
      [theme, assist] as const,
    );
    await settled(browser);
    for (const selector of ["#docChats > ul > li > a[aria-current]", "#docChats > ul > li > a:not([aria-current])"]) {
      const focus = await focusRings(browser, [selector]);
      expect(focus.failed).toEqual([]);
      expect(focus.measured).toEqual([selector]);
      const ring = await browser.evaluate(() => {
        const node = document.activeElement;
        if (!node) return null;
        const style = getComputedStyle(node);
        return {
          width: Number.parseFloat(style.outlineWidth),
          offset: Number.parseFloat(style.outlineOffset),
          marker: style.boxShadow,
          weight: getComputedStyle(node.querySelector(".doc-chat__chat-name") ?? node).fontWeight,
        };
      });
      expect(ring?.width).toBeGreaterThan(0);
      expect((ring?.offset ?? 0) + (ring?.width ?? 0)).toBeLessThanOrEqual(0);
      // Owner ruling 2026-12-12: the chosen chat is a fill and a heavier name; only focus draws a ring.
      if (selector.includes("[aria-current]") && !selector.includes(":not")) {
        expect(ring?.marker).toBe("none");
        expect(ring?.weight).toBe("600");
      }
    }
  });

for (const [theme, assist] of [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const)
  test(`B4 Ask Doc holds WCAG AA contrast in ${theme} with Color Assist ${assist}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    await stubChats(app, browser);
    await stubJson(app, browser, /\/api\/engine\/doc\/records\?/, { records: [] });
    const phone = await isPhone(browser);
    if (!phone) await browser.setViewport({ width: 1440, height: 900 });
    await openFull(app, browser);
    await browser.evaluate(
      ([theme, assist]) => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.dataset.colorAssist = assist;
        return null;
      },
      [theme, assist] as const,
    );
    if (phone) {
      await browser.locator(".doc-chat__jobs-toggle").click();
      await browser.locator(".doc-chat__chats-toggle").click();
      await expect(browser.locator(".doc-chat__chats[data-open]")).toBeVisible();
    }
    // Scrolled partway up the conversation.
    await browser.evaluate(() => {
      document.querySelectorAll(".doc-chat__turns > li")[3]?.scrollIntoView({ block: "center" });
      return null;
    });
    await settled(browser);
    const open = await docContrast(browser);
    if (theme === "light") {
      const edges = await browser.evaluate(() => {
        const field = document.querySelector(".doc-chat__search .v2-field");
        const current = document.querySelector("#docChats a[aria-current]");
        if (!field || !current) throw Error("Missing the chat search or selection");
        return { ring: getComputedStyle(current).boxShadow, fill: getComputedStyle(current).backgroundColor };
      });
      expect(edges.ring, "the chosen chat draws no resting ring").toBe("none");
      expect(edges.fill, "the chosen chat sits on a fill").not.toBe("rgba(0, 0, 0, 0)");
    }
    if (phone) {
      // The scrim's visible strip is to the right of the drawer.
      await browser.evaluate(() => {
        document.querySelector<HTMLElement>(".doc-chat__scrim")?.click();
        return null;
      });
      await expect(browser.locator(".doc-chat__chats[data-open]")).toHaveCount(0);
    }
    await browser.locator(".doc-chat__job-queue .doc-chat__job-main").first().click();
    await expect(browser.locator(".doc-chat__job-detail textarea")).toBeVisible();
    await browser.locator(".doc-chat__job-detail textarea").fill("Example answer for the sample lead");
    // An emptied subject shows its placeholder.
    await browser.locator('input[aria-label="Subject"]').fill("");
    const focus = await focusRings(browser, [
      "#docQuestion",
      ".doc-chat__proposal .v2-btn--primary",
      ".doc-chat__chart-target",
    ]);
    // A typed question turns Send orange.
    await browser.locator("#docQuestion").fill("Example question about the sample lease");
    await browser.locator('[aria-label="Point Doc at a record"]').click();
    await expect(browser.locator("dialog.doc-chat__picker[open] input")).toBeVisible();
    await settled(browser);
    const picker = await docContrast(browser);
    await browser.keyboard.press("Escape");
    await expect(browser.locator("dialog.doc-chat__picker[open]")).toHaveCount(0);
    // A working turn waiting on the partner's approval.
    await app.open(`/doc-chats?mode=live&id=${approvalChat.id}`);
    await expect(browser.locator(".doc-chat__approval")).toBeVisible();
    await settled(browser);
    const approval = await docContrast(browser);
    const states = { open, picker, approval };
    for (const [state, { text, marks, placeholders }] of Object.entries(states)) {
      expect(text, `text under 4.5:1 with ${state}`).toEqual([]);
      expect(marks, `edges under 3:1 with ${state}`).toEqual([]);
      expect(placeholders, `placeholders under 4.5:1 with ${state}`).toEqual([]);
    }
    expect(focus.failed, "focus rings under 3:1 or not shown").toEqual([]);
    const measured = Object.values(states).flatMap((state) => state.measured);
    expect(measured, "the open controls were measured").toEqual(
      expect.arrayContaining([
        "composer edge",
        "field edge",
        "chosen chat",
        "button ink",
        "placeholder Subject",
        "primary Approve",
        "primary Confirm",
        "primary Send",
      ]),
    );
    expect(focus.measured, "focused controls").toEqual([
      "#docQuestion",
      ".doc-chat__proposal .v2-btn--primary",
      ".doc-chat__chart-target",
    ]);
  });

/** Moves keyboard focus onto each control with Tab and reads the ring it paints, on itself or its composer. */
async function focusRings(browser: Browser, selectors: string[]) {
  const failed: string[] = [];
  const measured: string[] = [];
  for (const selector of selectors) {
    // Focus starts on the control, then Tab away and Shift+Tab back make it a real keyboard move onto it.
    await browser.evaluate((target) => {
      document.querySelector<HTMLElement | SVGElement>(target)?.focus();
      return null;
    }, selector);
    await browser.keyboard.press("Tab");
    await browser.keyboard.down("Shift");
    await browser.keyboard.press("Tab");
    await browser.keyboard.up("Shift");
    const ring = await browser.evaluate((target) => {
      const node = document.activeElement;
      if (!node?.matches(target) || !node.matches(":focus-visible")) return { painted: false, value: 0 };
      const outlined = [node, node.closest(".doc-chat__composer")].find(
        (candidate) => candidate && getComputedStyle(candidate).outlineStyle !== "none",
      );
      if (!outlined || Number.parseFloat(getComputedStyle(outlined).outlineWidth) <= 0)
        return { painted: false, value: 0 };
      const channels = (color: string) => {
        const probe = document.createElement("canvas").getContext("2d");
        if (!probe) return [0, 0, 0, 0];
        probe.fillStyle = "#000";
        probe.fillStyle = color;
        probe.clearRect(0, 0, 1, 1);
        probe.fillRect(0, 0, 1, 1);
        return [...probe.getImageData(0, 0, 1, 1).data].map((value, index) => (index === 3 ? value / 255 : value));
      };
      const backdrop = (element: Element | null): number[] => {
        if (!element) return channels(getComputedStyle(document.body).backgroundColor);
        const own = channels(getComputedStyle(element).backgroundColor);
        if ((own[3] ?? 0) >= 1) return own;
        const back = backdrop(element.parentElement);
        const alpha = own[3] ?? 0;
        return [0, 1, 2].map((channel) => (own[channel] ?? 0) * alpha + (back[channel] ?? 0) * (1 - alpha)).concat(1);
      };
      const luminance = (rgb: number[]) => {
        const [r, g, b] = rgb.slice(0, 3).map((value) => {
          const c = value / 255;
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
      };
      const [high, low] = [
        luminance(channels(getComputedStyle(outlined).outlineColor)),
        luminance(backdrop(outlined.matches("#docChats > ul > li > a") ? outlined : outlined.parentElement)),
      ].sort((a, b) => b - a);
      return { painted: true, value: ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05) };
    }, selector);
    if (!ring.painted || ring.value < 3)
      failed.push(`${selector} ${ring.painted ? ring.value.toFixed(2) : "not shown"}`);
    else measured.push(selector);
  }
  return { failed, measured };
}

/**
 * The e2e engine cannot emulate a touch screen, so pointer media rules are rewritten in place: rules for a coarse
 * pointer and no hover apply, rules for a fine pointer or hover do not. Same-origin sheets and their imports only.
 */
function simulateTouch(browser: Browser) {
  return browser.evaluate(() => {
    const rewrite = (list: CSSRuleList) => {
      for (const rule of list) {
        if (rule instanceof CSSMediaRule) {
          const text = rule.media.mediaText
            .replace(/\((?:any-)?pointer:\s*coarse\)|\((?:any-)?hover:\s*none\)/g, "(min-width: 0px)")
            .replace(/\((?:any-)?pointer:\s*fine\)|\((?:any-)?hover:\s*hover\)/g, "(max-width: 0px)");
          if (text !== rule.media.mediaText) rule.media.mediaText = text;
        }
        if (rule instanceof CSSGroupingRule) rewrite(rule.cssRules);
        // app-shell.css imports tokens.css, whose fine-pointer rule sets the 32px target.
        if (rule instanceof CSSImportRule && rule.styleSheet) rewrite(rule.styleSheet.cssRules);
      }
    };
    for (const sheet of document.styleSheets) {
      try {
        rewrite(sheet.cssRules);
      } catch {
        // Cross-origin font sheets refuse cssRules.
      }
    }
    return null;
  });
}

/**
 * Text against what is behind it; button labels on their fill; the composer and fields against their pane; the chosen
 * chat's name on its fill. Cards and tables sit on hairline separators, which carry no control edge.
 */
function docContrast(browser: Browser) {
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
    const roots = [
      document.querySelector(".doc-chat-page"),
      document.getElementById("docBand"),
      ...document.querySelectorAll("dialog[open]"),
    ].filter((node): node is Element => Boolean(node));
    const pick = (selector: string) =>
      roots.flatMap((root) => [...root.querySelectorAll(selector)]).filter((node) => node.checkVisibility());
    const text = pick("*")
      .filter(
        (node) =>
          !node.closest(".sr-only, [aria-hidden='true'], :disabled, [aria-disabled='true'], svg") &&
          [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()),
      )
      .map((node) => ({ node, value: ratio(channels(getComputedStyle(node).color), backdrop(node)) }))
      .filter(({ value }) => value < 4.5)
      .map(({ node, value }) => `${node.textContent?.trim().slice(0, 40)} ${value.toFixed(2)}`);
    const edge = (node: Element, color: string) => ratio(channels(color), backdrop(node.parentElement));
    const border = (node: Element, side = "Top") =>
      getComputedStyle(node).getPropertyValue(`border-${side.toLowerCase()}-color`);
    // A filled button is read by its label on its own fill; a quiet button is text and is read as text.
    const buttons = pick(".v2-btn:not(:disabled, .v2-btn--quiet)");
    const ink = (button: Element) =>
      ratio(
        channels(getComputedStyle(button).color),
        over(channels(getComputedStyle(button).backgroundColor), backdrop(button.parentElement)),
      );
    const marks: (readonly [string, number, number?])[] = [
      ...buttons.map((button) => ["button ink", ink(button), 4.5] as const),
      ...buttons
        .filter((button) => button.matches(".v2-btn--primary"))
        .map((button) => [`primary ${button.textContent?.trim()}`, ink(button), 4.5] as const),
      ...pick(".doc-chat__composer").map((node) => ["composer edge", edge(node, border(node))] as const),
      ...pick("textarea, select, input:not([type='checkbox'], [type='radio'], [type='file'])")
        .filter((field) => !field.closest(".doc-chat__composer"))
        .map((field) => ["field edge", edge(field, border(field))] as const),
      ...pick(".doc-chat__chats a[aria-current]").map((row) => ["chosen chat", ink(row), 4.5] as const),
    ];
    // An empty field's placeholder is read as a hint and holds text contrast.
    const placeholders = pick("input[placeholder], textarea[placeholder]")
      .filter(
        (field): field is HTMLInputElement | HTMLTextAreaElement =>
          (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && field.value === "",
      )
      .map((field) => ({
        name: field.getAttribute("aria-label") ?? field.id,
        value: ratio(channels(getComputedStyle(field, "::placeholder").color), backdrop(field)),
      }));
    return {
      placeholders: placeholders
        .filter(({ value }) => value < 4.5)
        .map(({ name, value }) => `${name} ${value.toFixed(2)}`),
      text: [...new Set(text)],
      marks: [
        ...new Set(
          marks.filter(([, value, least = 3]) => value < least).map(([name, value]) => `${name} ${value.toFixed(2)}`),
        ),
      ],
      measured: [
        ...new Set([...marks.map(([name]) => name), ...placeholders.map(({ name }) => `placeholder ${name}`)]),
      ],
    };
  });
}
