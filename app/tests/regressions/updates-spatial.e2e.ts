import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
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
// never scrolls, however full the feed and whatever is open. The feed and Who did what sit in one flush surface, each
// under one toolbar, and each list scrolls itself. Below 1024px the page scrolls and every control is a touch target.
const test = spatialTest();
type App = {
  open(path: string): Promise<void>;
  screenshot(label: string): Promise<string>;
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

/** Both reads refuse, as when the engine is down: the feed offers Retry and Who did what says it is unavailable. */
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

/** Opens the partner's ask beside the feed, then its step form, whose save is the panel's primary action. */
async function openAskForm(browser: Browser) {
  await browser.locator(`#feedList [data-row="${updatesAskId}"] .row-toggle`).click();
  await expect(browser.locator("#updateRecord[open]")).toBeVisible();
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
      // The activity read completes separately, including the empty row in a hidden panel.
      await expect.poll(() => browser.locator("#activityList .update-row").count()).toBeGreaterThan(0);
      const fit = await updatesFit(browser);
      const report = `${state} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
      expectFits(fit, report);
      // Both panels show while either holds anything; an empty page says so once.
      expect(fit.panels, report).toBe(state === "empty" ? 1 : 2);
      // A full list scrolls inside itself and shows its solid fold; a short one shows none.
      expect(fit.listScrolls, report).toEqual(
        state === "full" ? [true, true] : state === "sparse" ? [false, false] : [],
      );
      expect(fit.folds, report).toEqual(
        state === "full" ? ["solid 1", "solid 1"] : state === "sparse" ? ["none", "none"] : [],
      );
    }
  });

test("Updates keeps an opened record and the step form inside a computer screen", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubUpdates(app, browser, "full");
  for (const viewport of computerSizes) {
    await browser.setViewport(viewport);
    await openUpdates(app, browser);
    const list = await updatesFit(browser);
    await browser.locator("#feedList .update-row[data-source-kind='home_update'] .row-toggle").first().click();
    await expect(browser.locator("#updateRecord .shared-record-panel-body a").first()).toBeVisible();
    await settled(browser);
    const record = await updatesFit(browser);
    await browser.keyboard.press("Escape");
    await expect(browser.locator("#updateRecord[open]")).toHaveCount(0);
    await openAskForm(browser);
    const form = await updatesFit(browser);
    for (const [name, fit] of Object.entries({ record, form })) {
      const report = `${name} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
      expectFits(fit, report);
      // The record takes Who did what's place on the seam; the feed and its toolbar stay where they were.
      expect(fit.panels, report).toBe(1);
      expect(fit.record, report).toEqual(expect.objectContaining({ inside: true, seam: "solid 1" }));
      expect(fit.record?.width ?? 0, report).toBeGreaterThanOrEqual(320);
      expect(fit.toolbar, report).toEqual(list.toolbar);
    }
    await browser.keyboard.press("Escape");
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
  await expect(browser.locator("#filingDay")).toBeVisible();
  await expect(browser.locator("#feedList [data-filing-check]").first()).toBeVisible();
  await settled(browser);
  const filings = await updatesFit(browser);
  expectFits(filings, `filings ${JSON.stringify(filings)}`);
  expect(filings.panels).toBe(1);

  await stubOutage(app, browser);
  await openUpdates(app, browser, "#feedState[data-state='unavailable']");
  await expect(browser.locator("#activityState:not([hidden])")).toBeVisible();
  const outage = await updatesFit(browser);
  expectFits(outage, `outage ${JSON.stringify(outage)}`);
  await expect(browser.locator("#retryRead")).toHaveText("Retry");
});

const computerLists = ["#feedList", "#activityList"] as const;

test("Updates keeps each control reached backwards from the keyboard clear of the pinned day heading", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubUpdates(app, browser, "full");
  await browser.setViewport({ width: 1280, height: 720 });
  await openUpdates(app, browser);
  for (const list of computerLists) {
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
        const style = getComputedStyle(node);
        const reach = Math.max(0, Number.parseFloat(style.outlineOffset) + Number.parseFloat(style.outlineWidth));
        const box = node.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        // A pinned heading paints over the rows, its hairline included.
        const under = [...own.querySelectorAll(".day-head")]
          .map((head) => head.getBoundingClientRect())
          .find((head) => head.top < box.bottom + reach && head.bottom + 1 > box.top - reach);
        if (hit && node.contains(hit) && !under) return null;
        const name = (node.textContent?.trim() || node.getAttribute("aria-label") || node.tagName).slice(0, 30);
        return `"${name}" ring top ${(box.top - reach).toFixed(1)}, heading bottom ${under ? (under.bottom + 1).toFixed(1) : "none"}, centre hits ${hit?.className}`;
      }, list);
      if (stop) covered.push(stop);
    }
    expect(covered, `${list} controls under the pinned day heading`).toEqual([]);
  }
});

test("Updates draws a visible fold under a full list on a computer until the list is read to its end", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubUpdates(app, browser, "full");
  await browser.setViewport({ width: 1280, height: 720 });
  await openUpdates(app, browser);
  for (const list of computerLists) {
    const start = await foldPixels(app, browser, list, "start");
    const end = await foldPixels(app, browser, list, "end");
    expect(start.share, `${list} fold with rows below ${JSON.stringify(start)}`).toBeGreaterThan(0.9);
    expect(end.share, `${list} fold at the end ${JSON.stringify(end)}`).toBeLessThan(0.1);
  }
  // The fold takes no room: the page and the shell still never scroll.
  expectFits(await updatesFit(browser), "after the fold checks");
});

/** The share of the list's last painted pixel row, from a real screenshot, that is the fold's colour. */
async function foldPixels(app: App, browser: Browser, list: string, at: "start" | "end") {
  const edge = await browser.evaluate(
    async ([selector, at]) => {
      const own = document.querySelector<HTMLElement>(selector);
      if (!own) return null;
      own.scrollTop = at === "start" ? 0 : own.scrollHeight;
      for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
      const swatch = own.appendChild(document.createElement("i"));
      swatch.style.color = "var(--fg-quiet)";
      const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      if (!probe) return null;
      probe.fillStyle = getComputedStyle(swatch).color;
      swatch.remove();
      probe.fillRect(0, 0, 1, 1);
      const box = own.getBoundingClientRect();
      return {
        colour: [...probe.getImageData(0, 0, 1, 1).data.slice(0, 3)],
        y: Math.floor(box.bottom * devicePixelRatio) - 1,
        from: Math.ceil((box.left + 8) * devicePixelRatio),
        to: Math.floor((box.right - 8) * devicePixelRatio),
      };
    },
    [list, at] as const,
  );
  if (!edge) throw Error(`${list} is missing`);
  const shot = screenshotFile(await app.screenshot(`${list.slice(1)}-fold-${at}`));
  let matching = 0;
  for (let x = edge.from; x < edge.to; x++)
    if (shot.pixel(x, edge.y).every((value, channel) => Math.abs(value - (edge.colour[channel] ?? 0)) <= 6)) matching++;
  return { ...edge, share: matching / (edge.to - edge.from), sample: shot.pixel(edge.from, edge.y) };
}

/** Finds a screenshot the runner saved under the run's output and reads its 8-bit, non-interlaced RGB or RGBA pixels. */
function screenshotFile(relative: string) {
  const output = process.env.QA_OUTPUT ?? ".e2e/regressions";
  const file = readdirSync(output, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(relative))
    .map((name) => join(output, name))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  if (!file) throw Error(`No screenshot ${relative} under ${output}`);
  const bytes = readFileSync(file);
  let width = 0;
  let channels = 0;
  const chunks: Buffer[] = [];
  for (let at = 8; at < bytes.length; ) {
    const size = bytes.readUInt32BE(at);
    const type = bytes.toString("ascii", at + 4, at + 8);
    const body = bytes.subarray(at + 8, at + 8 + size);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      channels = body[9] === 6 ? 4 : body[9] === 2 ? 3 : 0;
      if (body[8] !== 8 || body[12] !== 0 || !channels) throw Error(`Unread PNG layout in ${file}`);
    }
    if (type === "IDAT") chunks.push(body);
    at += size + 12;
  }
  const raw = inflateSync(Buffer.concat(chunks));
  const stride = width * channels;
  const rows = raw.length / (stride + 1);
  const out = new Uint8Array(rows * stride);
  for (let y = 0; y < rows; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? (out[y * stride + x - channels] ?? 0) : 0;
      const up = y ? (out[(y - 1) * stride + x] ?? 0) : 0;
      const corner = x >= channels && y ? (out[(y - 1) * stride + x - channels] ?? 0) : 0;
      const guess = left + up - corner;
      const [dl, du, dc] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - corner)];
      const paeth = dl <= du && dl <= dc ? left : du <= dc ? up : corner;
      const predictor = [0, left, up, (left + up) >> 1, paeth][filter ?? 0] ?? 0;
      out[y * stride + x] = ((raw[y * (stride + 1) + 1 + x] ?? 0) + predictor) & 255;
    }
  }
  return { pixel: (x: number, y: number) => [0, 1, 2].map((channel) => out[y * stride + x * channels + channel] ?? 0) };
}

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
    // Unread only pressed, so a chosen toggle is measured beside the chosen view.
    await browser.locator("#unreadOnly").click();
    await expect(browser.locator('#unreadOnly[aria-pressed="true"]')).toBeVisible();
    await expect(browser.locator("#feedList .update-row").first()).toBeVisible();
    await settled(browser);
    const states: Record<string, Contrast> = { list: await updatesContrast(browser) };
    states.focus = await focusWalk(browser, 60);
    await openAskForm(browser);
    states["step form"] = await updatesContrast(browser);
    states["form focus"] = await focusWalk(browser, 6, "here");
    await browser.keyboard.press("Escape");
    await browser.locator('#updatesTabs [data-updates-tab="filings"]').click();
    await expect(browser.locator("#filingDay")).toBeVisible();
    await expect(browser.locator("#feedList [data-filing-check]").first()).toBeVisible();
    await settled(browser);
    states.filings = await updatesContrast(browser);

    await stubOutage(app, browser);
    await openUpdates(app, browser, "#feedState[data-state='unavailable']");
    await paint();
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
      "chosen toggle",
      "secondary button",
      "icon button",
      "chip",
      "textarea",
      "input",
      "primary button",
      "retry button",
      "placeholder",
      // Only a computer's lists scroll inside themselves, so only they carry a fold.
      ...(phone ? [] : ["fold cue"]),
      "focus: view",
      "focus: toolbar",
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
    expect([mouse.sideways, mouse.viewRows, mouse.spills], `${report} mouse`).toEqual([0, 1, []]);
    // The suite's browser has a mouse, so the page's touch rules are switched on as a touch screen would.
    expect(await coarsePointer(browser), "touch rules found in the Updates stylesheet").toBeGreaterThan(0);
    await settled(browser);
    const page = await touchFit(browser);
    expect(page.sideways, `${report} ${JSON.stringify(page)}`).toBeLessThanOrEqual(0);
    expect(page.spills, report).toEqual([]);
    expect(page.viewRows, report).toBe(1);
    expect(page.small, report).toEqual([]);
    expect(page.measured, report).toEqual(
      expect.arrayContaining(["view", "toolbar", "row", "link", "icon button", "more"]),
    );
    expect(page.unreachable, report).toEqual([]);
    expect(page.rows, report).toBeGreaterThanOrEqual(4);

    await openAskForm(browser);
    const form = await touchFit(browser);
    expect(form.sideways, `${report} form`).toBeLessThanOrEqual(0);
    expect(form.spills, `${report} form`).toEqual([]);
    expect(form.small, `${report} form`).toEqual([]);
    expect(form.measured, `${report} form`).toEqual(expect.arrayContaining(["record", "field", "save"]));
    await browser.keyboard.press("Escape");
  }
});

type Fit = Awaited<ReturnType<typeof updatesFit>>;
/** The surface against the shell's inset and the window, its seams, toolbars and lists, unrounded where it matters. */
function updatesFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const shell = document.getElementById("main");
    const box = shell?.getBoundingClientRect();
    const slotBox = slot?.getBoundingClientRect();
    const slotStyle = slot && getComputedStyle(slot);
    const edge = (node: Element | null, side: string) => {
      if (!node) return "none";
      const style = getComputedStyle(node);
      return `${style.getPropertyValue(`border-${side}-style`)} ${Number.parseFloat(style.getPropertyValue(`border-${side}-width`))}`;
    };
    const panels = [...document.querySelectorAll<HTMLElement>("#main > .updates-panel")].filter((panel) =>
      panel.checkVisibility(),
    );
    const record = document.querySelector<HTMLElement>("#updateRecord[open]");
    const recordBox = record?.getBoundingClientRect();
    const lists = panels
      .flatMap((panel) => [...panel.querySelectorAll<HTMLElement>(".update-list")])
      .filter((list) => list.checkVisibility() && list.children.length && !list.querySelector(".empty-row"));
    const head = (panel: Element) => {
      const parts = [...panel.querySelectorAll(":scope > .panel-head > *")].filter(
        (node) => node.checkVisibility() && node.getBoundingClientRect().width > 1,
      );
      const centres = parts.map((node) => {
        const own = node.getBoundingClientRect();
        return (own.top + own.bottom) / 2;
      });
      return {
        height: Math.round(panel.querySelector(".panel-head")?.getBoundingClientRect().height ?? 0),
        drift: centres.length ? Math.max(...centres) - Math.min(...centres) : 0,
      };
    };
    const feedHead = document.querySelector("#feedBlock > .panel-head")?.getBoundingClientRect();
    const inset = slotStyle ? Number.parseFloat(slotStyle.paddingLeft) : 0;
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: slot ? slot.scrollHeight - slot.clientHeight : Number.POSITIVE_INFINITY,
      regionSideways: slot ? slot.scrollWidth - slot.clientWidth : Number.POSITIVE_INFINITY,
      inset,
      // The surface sits exactly on the shell's inset on every side.
      gaps:
        box && slotBox && slotStyle
          ? [
              box.left - slotBox.left - inset,
              slotBox.right - box.right - Number.parseFloat(slotStyle.paddingRight),
              box.top - slotBox.top - Number.parseFloat(slotStyle.paddingTop),
              slotBox.bottom - box.bottom - Number.parseFloat(slotStyle.paddingBottom),
            ].map((gap) => Math.round(gap * 10) / 10)
          : null,
      frame: [edge(shell, "top"), edge(shell, "left")],
      surfaceBottom: box ? box.bottom - innerHeight : Number.POSITIVE_INFINITY,
      panels: panels.length,
      viewRows: new Set(
        [...document.querySelectorAll("#updatesTabs .btn")]
          .filter((tab) => tab.checkVisibility())
          .map((tab) => Math.round(tab.getBoundingClientRect().top)),
      ).size,
      seams: panels.slice(1).map((panel) => edge(panel, "left")),
      heads: panels.map(head),
      toolbar: feedHead ? [feedHead.x, feedHead.y, feedHead.width, feedHead.height].map(Math.round) : null,
      spill: Math.max(0, ...panels.map((panel) => panel.getBoundingClientRect().bottom - (box?.bottom ?? 0))),
      lists: lists.map((list) => {
        const style = getComputedStyle(list);
        return `${style.overflowY} ${style.overscrollBehaviorY} ${Math.round(list.getBoundingClientRect().bottom - (box?.bottom ?? 0))}`;
      }),
      listScrolls: lists.map((list) => list.scrollHeight > list.clientHeight + 1),
      folds: lists.map((list) => {
        const fold = getComputedStyle(list, "::after");
        if (fold.display === "none" || fold.content === "none") return "none";
        if (fold.backgroundImage !== "none") return `gradient ${fold.backgroundImage}`;
        // The fold is a solid painted line, as thick as the negative margin that keeps it from taking room.
        const thick = Number.parseFloat(fold.blockSize);
        const solid = fold.boxShadow === "none" && fold.backgroundColor !== "rgba(0, 0, 0, 0)" && thick > 0;
        return solid && Number.parseFloat(fold.marginBlockEnd) === -thick
          ? `solid ${thick}`
          : `line ${fold.blockSize} ${fold.marginBlockEnd} ${fold.boxShadow}`;
      }),
      gradients: [...(shell?.querySelectorAll("*") ?? [])]
        .filter((node) => /gradient/.test(getComputedStyle(node).backgroundImage))
        .map((node) => node.className),
      record:
        record && recordBox && box
          ? {
              inside:
                recordBox.right <= box.right + 0.5 &&
                recordBox.bottom <= box.bottom + 0.5 &&
                recordBox.top >= box.top - 0.5,
              seam: edge(record, "left"),
              width: recordBox.width,
              scrolls: getComputedStyle(record.querySelector(".shared-record-panel-body") ?? record).overflowY,
            }
          : null,
      clipped: [...(shell?.querySelectorAll(".btn, button, h2, h3, .day-head, .severity-chip") ?? [])]
        .filter(
          (node) =>
            node.checkVisibility() &&
            !node.closest(".row-title, .note-subject") &&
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
  expect(fit.inset, report).toBe(12);
  expect(
    fit.gaps?.every((gap) => Math.abs(gap) <= 0.5),
    report,
  ).toBe(true);
  expect(fit.frame, report).toEqual(["solid 1", "solid 1"]);
  expect(fit.surfaceBottom, report).toBeLessThanOrEqual(0);
  expect(fit.spill, report).toBeLessThanOrEqual(0.5);
  expect(
    fit.seams.every((seam) => seam === "solid 1"),
    report,
  ).toBe(true);
  expect(fit.viewRows, report).toBe(1);
  // Each toolbar is one compact line.
  for (const head of fit.heads) {
    expect(head.height, report).toBeLessThanOrEqual(48);
    expect(head.drift, report).toBeLessThanOrEqual(2);
  }
  for (const list of fit.lists) expect(list, report).toMatch(/^auto contain -?\d+$/);
  expect(fit.gradients, report).toEqual([]);
  expect(fit.clipped, report).toEqual([]);
}

type Contrast = { text: string[]; edges: string[]; placeholders: string[]; focus: string[]; measured: string[] };

/** Text against what is behind it; every bordered control's painted edge, placeholders and folds against their ground. */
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
    const roots = [document.getElementById("main"), document.getElementById("updatesTabs")].filter(
      (root): root is HTMLElement => Boolean(root?.checkVisibility()),
    );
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
    const kind = (node: Element) => {
      if (node.matches("#updatesTabs [aria-pressed='true']")) return "chosen view";
      if (node.matches("[aria-pressed='true']")) return "chosen toggle";
      if (node.matches(".severity-chip")) return "chip";
      if (node.matches("textarea")) return "textarea";
      if (node.matches("input, select")) return "input";
      if (node.matches("button[type='submit'], .btn-primary")) return "primary button";
      if (node.matches("#retryRead, #retryActivity")) return "retry button";
      if (node.matches(".icon-btn, .icon-act")) return "icon button";
      return "secondary button";
    };
    // Every control here is bordered: each of its four edges must be painted and hold 3:1 against what is behind it.
    for (const node of all(".btn, button:not(.row-toggle), input, textarea, select, .severity-chip")) {
      const style = getComputedStyle(node);
      const name = kind(node);
      measured.push(name);
      const ground = backdrop(node.parentElement);
      for (const side of ["top", "right", "bottom", "left"]) {
        const width = Number.parseFloat(style.getPropertyValue(`border-${side}-width`));
        const line = style.getPropertyValue(`border-${side}-style`);
        const value = ratio(channels(style.getPropertyValue(`border-${side}-color`)), ground);
        if (!(width > 0) || line === "none" || value < 3)
          edges.push(`${name} "${node.textContent?.trim().slice(0, 24)}" ${side} ${line} ${width} ${value.toFixed(2)}`);
      }
      // A chosen state is drawn with an edge and a fill, never an outline, so it never reads as focus.
      if (node.matches("[aria-pressed='true']") && node !== document.activeElement && style.outlineStyle !== "none")
        edges.push(`${name} "${node.textContent?.trim()}" drawn with an outline`);
    }
    const placeholders = all("input:not([type='date']), textarea").flatMap((field) => {
      measured.push("placeholder");
      const style = getComputedStyle(field, "::placeholder");
      const value = ratio(channels(style.color), backdrop(field));
      return value < 4.5 || style.opacity !== "1"
        ? [`${field.tagName} ${value.toFixed(2)} opacity ${style.opacity}`]
        : [];
    });
    for (const list of all(".update-list")) {
      const fold = getComputedStyle(list, "::after");
      if (fold.display === "none" || fold.content === "none") continue;
      measured.push("fold cue");
      const value = ratio(channels(fold.backgroundColor), backdrop(list));
      if (value < 3 || fold.backgroundImage !== "none")
        edges.push(`fold cue ${value.toFixed(2)} ${fold.backgroundColor} ${fold.backgroundImage}`);
    }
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
      if (!(node instanceof HTMLElement) || !node.closest("#main, #updatesTabs")) return null;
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
      const style = getComputedStyle(node);
      const reach = Number.parseFloat(style.outlineOffset) + Number.parseFloat(style.outlineWidth);
      const box = node.getBoundingClientRect();
      const outer = {
        top: box.top - reach,
        right: box.right + reach,
        bottom: box.bottom + reach,
        left: box.left - reach,
      };
      const clippedBy: string[] = [];
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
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
      const kind = node.matches("#updatesTabs *")
        ? "view"
        : node.matches(".panel-head *")
          ? "toolbar"
          : node.matches(".row-toggle")
            ? "row"
            : node.matches("textarea")
              ? "textarea"
              : node.matches("#retryActivity")
                ? "retry"
                : node.tagName.toLowerCase();
      return {
        kind: node.matches("#retryRead") && node.textContent === "Retry" ? "retry" : kind,
        name: (node.textContent?.trim() || node.getAttribute("aria-label") || node.tagName).slice(0, 30),
        // A date field holds focus in its inner parts and calendar button, so a field shows its ring while it holds focus.
        visible: node.matches(":focus-visible, :is(input, textarea, select):focus-within"),
        line: style.outlineStyle,
        width: Number.parseFloat(style.outlineWidth),
        // A ring drawn inside the control sits on the control's own fill; one outside it, on what is behind.
        value: ratio(channels(style.outlineColor), backdrop(reach < 0 ? node : node.parentElement)),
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
    const roots = [document.getElementById("main"), document.getElementById("updatesTabs")].filter(
      (root): root is HTMLElement => Boolean(root?.checkVisibility()),
    );
    const record = document.querySelector<HTMLElement>("#updateRecord[open]");
    const scope = record?.matches(":modal") ? [record] : roots;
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
      node.closest("#updatesTabs")
        ? "view"
        : node.closest("#updateRecord")
          ? node.matches("input, textarea")
            ? "field"
            : node.matches("button[type='submit']")
              ? "save"
              : "record"
          : node.matches(".panel-head *")
            ? "toolbar"
            : node.matches(".row-toggle")
              ? "row"
              : node.matches(".icon-act, .icon-btn")
                ? "icon button"
                : node.matches("a")
                  ? "link"
                  : node.matches("#feedMore, #activityMore")
                    ? "more"
                    : node.tagName.toLowerCase();
    const controls = all("button, a[href], input, select, textarea, summary").filter(
      (node) => !node.closest(".sr-only") && node.getBoundingClientRect().width > 1,
    );
    const small = controls
      .filter((node) => {
        const box = node.getBoundingClientRect();
        return box.width < 44 - 0.5 || box.height < 44 - 0.5;
      })
      .map((node) => {
        const box = node.getBoundingClientRect();
        return `${kind(node)} "${(node.textContent?.trim() || node.getAttribute("aria-label") || "").slice(0, 24)}" ${box.width.toFixed(1)}x${box.height.toFixed(1)}`;
      });
    // The first, middle and last row of each list can be scrolled to and seen, clear of the pinned top and bottom bars.
    const rows = record?.matches(":modal") ? [] : all(".update-list > .update-row[data-row]");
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
        [...document.querySelectorAll("#updatesTabs .btn")]
          .filter((tab) => tab.checkVisibility())
          .map((tab) => Math.round(tab.getBoundingClientRect().top)),
      ).size,
      spills,
      small,
      measured: [...new Set(controls.map(kind))],
      unreachable,
      rows: rows.length,
    };
  });
}
