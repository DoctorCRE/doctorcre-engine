import type { Browser } from "@e2e-dev/web";
import { expect, type JsonValue } from "e2e";
import { heavyInvoices, populatedInvoices, sparseInvoices } from "../fixtures/invoices-spatial.ts";
import { isPhone, reverseTabCovers, settled, spatialTest } from "./spatial.ts";

// The owner's rule for Invoices (2026-12-04): on a computer the page never scrolls, however many invoices and whether
// or not a payment is open. One flush surface holds the table, which scrolls under its column names, and the open
// payment beside it, which scrolls itself. Phones scroll the page and keep every control a touch target.
const test = spatialTest();
const path = "/invoices?mode=live";
const states = [
  ["sparse", sparseInvoices],
  ["populated", populatedInvoices],
  ["heavy", heavyInvoices],
] as const;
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

/** Answers the App's read-invoice-tracker call with a synthetic tracker, as the App Worker's /mcp does. */
async function stubInvoices(browser: Browser, tracker: JsonValue) {
  await browser.route(/\/mcp$/, async (route) => {
    const call = JSON.parse(route.request.postData ?? "{}");
    if (call.params?.name !== "read-invoice-tracker") return route.fallback();
    await route.fulfill({
      json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(tracker) }] } },
    });
  });
}
/** Waits for animations and two frames, since scroll-state fold cues update after the frame that lays rows out. */
async function rest(browser: Browser) {
  await settled(browser);
  await browser.evaluate(
    () => new Promise<null>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(null)))),
  );
}
/** The top edge of the first element matching `selector`, or null when none shows. */
function topOf(browser: Browser, selector: string) {
  return browser.evaluate(
    (selector) => document.querySelector(selector)?.getBoundingClientRect().top ?? null,
    selector,
  );
}
async function openInvoices(app: { open(path: string): Promise<void> }, browser: Browser) {
  await app.open(path);
  await expect(browser.locator("#invoiceRows [data-invoice]").first()).toBeVisible();
  await rest(browser);
}
/** Opens a payment: the first unpaid one with a commission, so the Mark paid form shows, else the first row. */
async function openPayment(browser: Browser) {
  const unpaid = browser.locator("#invoiceRows .invoice-row.unpaid");
  await ((await unpaid.count()) ? unpaid.first() : browser.locator("#invoiceRows [data-invoice]").first()).click();
  await expect(browser.locator("#invoiceDetail[open]")).toBeVisible();
  await rest(browser);
}

for (const [state, tracker] of states)
  test(`B9 Invoices fills a computer screen without scrolling when ${state}, with or without a payment open`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await stubInvoices(browser, tracker);
    for (const viewport of computerSizes) {
      await browser.setViewport(viewport);
      await openInvoices(app, browser);
      const table = await invoiceFit(browser);
      await openPayment(browser);
      const open = await invoiceFit(browser);
      const report = `${state} ${viewport.width}x${viewport.height}: ${JSON.stringify({ table, open })}`;
      for (const fit of [table, open]) {
        expect(fit.page, report).toBeLessThanOrEqual(1);
        expect(fit.sideways, report).toBeLessThanOrEqual(0);
        expect(fit.region, report).toBeLessThanOrEqual(1);
        expect(fit.surfaceBottom, report).toBeLessThanOrEqual(0);
        expect(fit.gutter, report).toBeLessThanOrEqual(1);
        expect(fit.spill, report).toBeLessThanOrEqual(1);
        expect(fit.contained, report).toBe(true);
        expect(fit.clipped, report).toEqual([]);
        expect(fit.rowHeights[0] ?? 0, report).toBeGreaterThanOrEqual(48);
        expect(fit.rowHeights[1] ?? 0, report).toBeLessThanOrEqual(64);
        expect(fit.radius, report).toBeGreaterThan(0);
        expect(fit.headSticky, report).toBe(true);
      }
      // A wide table gives each payment two even lines: the deal over its owner.
      expect(table.rowHeights, report).toEqual([50, 50]);
      // The bars never move when a payment opens, and the table keeps its place and a fair share beside the drawer.
      expect(open.bars, report).toEqual(table.bars);
      expect(open.headTop, report).toBe(table.headTop);
      expect(open.table?.[1], report).toBe(table.table?.[1]);
      expect(open.table?.[2] ?? 0, report).toBeGreaterThanOrEqual(280);
      expect(open.drawerShare, report).toBeGreaterThanOrEqual(0.45);
      expect(open.drawerShare, report).toBeLessThanOrEqual(0.75);
      expect(open.selected, report).toBe(1);
      expect(open.modal, report).toBe(false);
      if (state === "heavy") {
        // The rows outgrow the frame, so the table scrolls inside and its fold cue shows.
        expect(table.tableScrolls, report).toBe(true);
        expect(table.tableFold, report).toBe("block");
      }
      await browser.keyboard.press("Escape");
      await expect(browser.locator("#invoiceDetail[open]")).toHaveCount(0);
    }
  });

test("B9 Invoices keeps a long payment inside the drawer and the column names in place", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubInvoices(browser, heavyInvoices);
  for (const viewport of [
    { width: 1024, height: 768 },
    { width: 1280, height: 720 },
  ]) {
    await browser.setViewport(viewport);
    await openInvoices(app, browser);
    const head = await topOf(browser, ".invoice-column-head");
    await browser.evaluate(() => {
      const table = document.querySelector(".invoice-table");
      table?.scrollTo({ top: table.scrollHeight, behavior: "instant" });
      return null;
    });
    expect(await topOf(browser, ".invoice-column-head")).toBe(head);
    await browser.locator("#invoiceRows .invoice-row.unpaid").last().click();
    await expect(browser.locator("#invoicePayment")).toBeVisible();
    await browser.locator("#invoiceOriginal summary").click();
    await rest(browser);
    const fit = await invoiceFit(browser);
    const report = `${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
    expect(fit.page, report).toBeLessThanOrEqual(1);
    expect(fit.region, report).toBeLessThanOrEqual(1);
    expect(fit.spill, report).toBeLessThanOrEqual(1);
    expect(fit.clipped, report).toEqual([]);
    // The chosen row stays in view beside the drawer after the table narrows.
    expect(fit.selectedInView, report).toBe(true);
    // The heading and its actions hold still while the chronology scrolls under them.
    const heading = await topOf(browser, ".invoice-detail-heading");
    await browser.evaluate(() => {
      const body = document.querySelector(".invoice-detail-body");
      body?.scrollTo({ top: body.scrollHeight, behavior: "instant" });
      return null;
    });
    expect(await topOf(browser, ".invoice-detail-heading")).toBe(heading);
    await browser.locator("#closeInvoiceDetail").click();
    await expect(browser.locator("#invoiceDetail[open]")).toHaveCount(0);
    await expect(browser.locator("#invoiceRows .invoice-row.unpaid").last()).toBeFocused();
  }
});

test("B9 Invoices keeps an edited Paid on date when the open invoice's row is clicked again", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubInvoices(browser, populatedInvoices);
  const sent: JsonValue[] = [];
  await browser.route(/\/mcp$/, async (route) => {
    const call = JSON.parse(route.request.postData ?? "{}");
    if (call.params?.name !== "record-commission-receipt") return route.fallback();
    sent.push(call.params.arguments?.received_on ?? null);
    await route.fulfill({ json: { jsonrpc: "2.0", id: call.id, error: { code: -32000, message: "stubbed" } } });
  });
  await openInvoices(app, browser);
  const row = browser.locator("#invoiceRows .invoice-row.unpaid").first();
  await row.click();
  await expect(browser.locator("#invoicePayment")).toBeVisible();
  const earlier = await browser.evaluate(() => document.querySelector<HTMLInputElement>("#invoicePaidDate")?.min ?? "");
  expect(earlier).not.toBe("");
  await browser.locator("#invoicePaidDate").fill(earlier);
  await row.click();
  await expect(browser.locator("#invoicePaidDate")).toHaveValue(earlier);
  await browser.locator("#markInvoicePaid").click();
  await expect.poll(() => sent).toEqual([earlier]);
});

test("B9 Invoices reads as two-line cards and keeps every control a touch target on a phone", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (!(await isPhone(browser))) return;
  await stubInvoices(browser, heavyInvoices);
  for (const viewport of phoneSizes) {
    await browser.setViewport(viewport);
    await openInvoices(app, browser);
    await simulateTouch(browser);
    const phone = await invoicePhone(browser);
    const report = `${viewport.width}x${viewport.height}: ${JSON.stringify(phone)}`;
    expect(phone.sideways, report).toBeLessThanOrEqual(0);
    expect(phone.chipRows, report).toBe(1);
    expect(phone.clipped, report).toEqual([]);
    expect(phone.small, report).toEqual([]);
    expect(phone.updatedShown, report).toBe(false);
    // Two lines: the deal and amount, then owner, date, status and age.
    expect(phone.misplaced, report).toEqual([]);
    expect(phone.rowHeights[1] ?? 0, report).toBeLessThanOrEqual(64);
    // A short turned screen still shows rows on its first screen, and the last row clears the bottom menu.
    expect(phone.firstRow, report).toBeLessThan(viewport.height * 0.6);
    expect(phone.lastCovered, report).toBe(false);
    await browser.locator("#invoiceRows .invoice-row.unpaid").first().click();
    await expect(browser.locator("#invoiceDetail[open]")).toBeVisible();
    await rest(browser);
    const drawer = await invoicePhone(browser);
    expect(drawer.modal, `${report} drawer`).toBe(true);
    expect(drawer.drawerInside, `${report} drawer`).toBe(true);
    expect(drawer.sideways, `${report} drawer`).toBeLessThanOrEqual(0);
    expect(drawer.clipped, `${report} drawer`).toEqual([]);
    expect(drawer.small, `${report} drawer`).toEqual([]);
    await browser.locator("#closeInvoiceDetail").click();
    await expect(browser.locator("#invoiceDetail[open]")).toHaveCount(0);
  }
});

for (const [theme, assist] of [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const)
  test(`B9 Invoices holds WCAG AA contrast in ${theme} with Color Assist ${assist}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    await stubInvoices(browser, populatedInvoices);
    const phone = await isPhone(browser);
    await openInvoices(app, browser);
    await browser.evaluate(
      ([theme, assist]) => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.dataset.colorAssist = assist;
        return null;
      },
      [theme, assist] as const,
    );
    await rest(browser);
    const table = await invoiceContrast(browser);
    await openPayment(browser);
    await browser.locator("#invoiceOriginal summary").click();
    await rest(browser);
    const drawer = await invoiceContrast(browser);
    for (const [view, { text, marks }] of Object.entries({ table, drawer })) {
      expect(text, `text under 4.5:1 in the ${view}`).toEqual([]);
      expect(
        marks,
        `fields, tabs, chips, buttons, chosen row, status marks and fold cues under 3:1 in the ${view}`,
      ).toEqual([]);
    }
    expect([...table.measured, ...drawer.measured], "the open controls were measured").toEqual(
      expect.arrayContaining([
        "search edge",
        "owner edge",
        "Clear filters edge",
        "chosen tab",
        "chosen age",
        "age chip edge",
        "status mark",
        "paid date edge",
        "Mark paid edge",
        "Close invoice edge",
        "milestone ring",
        "focus ring",
        ...(phone ? ["age fold cue"] : ["chosen row", "table fold cue"]),
      ]),
    );
  });

test("Invoice tabs keep keyboard focus visible inside the phone strip in every theme", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await browser.setViewport({ width: 320, height: 568 });
  await stubInvoices(browser, populatedInvoices);
  await openInvoices(app, browser);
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
    await rest(browser);
    for (let index = 0; index < 4; index++) {
      await browser.evaluate((index) => {
        document.querySelectorAll<HTMLElement>("#invoiceTabs button")[index]?.focus();
        return null;
      }, index);
      await browser.keyboard.press("Shift+Tab");
      await browser.keyboard.press("Tab");
      const ring = await browser.evaluate((index) => {
        const tab = document.querySelectorAll<HTMLElement>("#invoiceTabs button")[index];
        if (!tab) return null;
        const style = getComputedStyle(tab);
        return {
          focused: tab.matches(":focus-visible"),
          style: style.outlineStyle,
          width: Number.parseFloat(style.outlineWidth),
          offset: Number.parseFloat(style.outlineOffset),
        };
      }, index);
      const label = `${theme} assist ${assist} tab ${index}: ${JSON.stringify(ring)}`;
      expect(ring?.focused, label).toBe(true);
      expect(ring?.style, label).toBe("solid");
      expect(ring?.width, label).toBe(2);
      expect(ring?.offset, label).toBe(-2);
      const contrast = await invoiceContrast(browser);
      expect(contrast.measured, label).toEqual(expect.arrayContaining(["tab focus ring"]));
      expect(
        contrast.marks.filter((mark) => mark.startsWith("tab focus ring")),
        label,
      ).toEqual([]);
    }
  }
});

test("Reverse Tab keeps phone invoice rows clear of sticky controls", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await browser.setViewport({ width: 320, height: 568 });
  await stubInvoices(browser, heavyInvoices);
  await openInvoices(app, browser);
  const placed = await browser.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>("#invoiceRows > button")];
    const target = rows[Math.floor(rows.length / 2)];
    const next = rows[Math.floor(rows.length / 2) + 1];
    if (!target || !next) return false;
    target.dataset.reverseTarget = "";
    scrollTo(0, scrollY + target.getBoundingClientRect().top - 4);
    next.focus({ preventScroll: true });
    return target.getBoundingClientRect().top < 8 && scrollY > 0;
  });
  expect(placed).toBe(true);
  await browser.keyboard.press("Shift+Tab");
  const result = await browser.evaluate(() => {
    const target = document.querySelector("[data-reverse-target]");
    const bar = document.querySelector(".app-layout-tabbar");
    if (!target || !bar || document.activeElement !== target) return null;
    const box = target.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + 1);
    return { top: box.top, barBottom: bar.getBoundingClientRect().bottom, hit: !!hit && target.contains(hit) };
  });
  expect(result).not.toBeNull();
  expect(result?.top ?? 0, JSON.stringify(result)).toBeGreaterThanOrEqual((result?.barBottom ?? 0) - 1);
  expect(result?.hit, JSON.stringify(result)).toBe(true);
});

test("Reverse Tab keeps computer invoice rows clear of the column names", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubInvoices(browser, heavyInvoices);
  for (const viewport of computerSizes) {
    await browser.setViewport(viewport);
    await openInvoices(app, browser);
    const walk = await reverseTabCovers(browser, "#invoiceRows");
    const report = `${viewport.width}x${viewport.height}`;
    expect(walk.visited, report).toBeGreaterThan(20);
    expect(walk.covered, report).toEqual([]);
  }
});

function invoiceFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const frame = document.querySelector(".invoice-ledger");
    const surface = frame?.getBoundingClientRect();
    const table = document.querySelector(".invoice-table");
    const drawer = document.querySelector<HTMLDialogElement>("#invoiceDetail[open]");
    const rect = (node: Element | null | undefined) => {
      const box = node?.getBoundingClientRect();
      return box ? [box.x, box.y, box.width, box.height].map(Math.round) : null;
    };
    const box = slot?.getBoundingClientRect();
    const style = slot && getComputedStyle(slot);
    const left = box && style ? box.left + Number.parseFloat(style.paddingLeft) : 0;
    const right = box && style ? box.left + slot.clientWidth - Number.parseFloat(style.paddingRight) : 0;
    const rows = [...document.querySelectorAll("#invoiceRows [data-invoice]")].map((row) =>
      Math.round(row.getBoundingClientRect().height),
    );
    const head = document.querySelector(".invoice-column-head");
    const selected = document.querySelector('.invoice-row[aria-current="true"]')?.getBoundingClientRect();
    const tableBox = table?.getBoundingClientRect();
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: slot ? slot.scrollHeight - slot.clientHeight : 0,
      surfaceBottom: surface ? surface.bottom - innerHeight : Number.POSITIVE_INFINITY,
      gutter: surface ? Math.max(surface.left - left, right - surface.right) : Number.POSITIVE_INFINITY,
      radius: frame ? Number.parseFloat(getComputedStyle(frame).borderTopLeftRadius) : 0,
      bars: [document.getElementById("appTopbar"), document.getElementById("appToolsSlot")].map(rect),
      headTop: head?.getBoundingClientRect().top ?? null,
      table: rect(table),
      drawerShare: drawer && surface ? drawer.getBoundingClientRect().width / surface.width : 0,
      modal: drawer ? drawer.matches(":modal") : null,
      spill: Math.max(
        0,
        ...[table, drawer].map((node) => (node && surface ? node.getBoundingClientRect().bottom - surface.bottom : 0)),
      ),
      contained: [table, drawer?.querySelector(".invoice-detail-body")].every(
        (node) => !node || getComputedStyle(node).overscrollBehaviorY === "contain",
      ),
      headSticky: head ? getComputedStyle(head).position === "sticky" : false,
      rowHeights: rows.length ? [Math.min(...rows), Math.max(...rows)] : [],
      tableScrolls: table ? table.scrollHeight > table.clientHeight : false,
      tableFold: table ? getComputedStyle(table, "::after").display : "none",
      selected: document.querySelectorAll('.invoice-row[aria-current="true"]').length,
      selectedInView: Boolean(
        selected && tableBox && selected.top >= tableBox.top - 1 && selected.bottom <= tableBox.bottom + 1,
      ),
      clipped: [
        ...document.querySelectorAll(
          ".invoice-column-head > span, .invoice-tabs button, #appToolsSlot button, #appToolsSlot select, .invoice-detail button, .invoice-detail h2, .invoice-detail-facts strong, .invoice-milestone, .row-money",
        ),
      ]
        .filter((node) => node.checkVisibility() && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim()),
    };
  });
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

function invoicePhone(browser: Browser) {
  return browser.evaluate(() => {
    const visible = (node: Element) => node.checkVisibility() && node.getBoundingClientRect().width > 1;
    const drawer = document.querySelector<HTMLDialogElement>("#invoiceDetail[open]");
    const chips = [...document.querySelectorAll("#invoiceSummary .invoice-chip")];
    const rows = [...document.querySelectorAll("#invoiceRows [data-invoice]")];
    const heights = rows.map((row) => Math.round(row.getBoundingClientRect().height));
    // Cards whose deal or amount is not on the first line, or whose owner, date, status or age is not on the second.
    const misplaced = rows.slice(0, 12).flatMap((row) => {
      const box = row.getBoundingClientRect();
      const middle = box.top + box.height / 2;
      const centre = (part: Element) => {
        const own = part.getBoundingClientRect();
        return own.top + own.height / 2;
      };
      const first = [...row.querySelectorAll("strong, .row-money")].filter(visible);
      const second = [...row.querySelectorAll(".invoice-sub, .row-date, .invoice-state, .row-age")].filter(visible);
      return first.every((part) => centre(part) < middle) && second.every((part) => centre(part) > middle)
        ? []
        : [row.querySelector("strong")?.textContent ?? ""];
    });
    const firstRow = rows[0]?.getBoundingClientRect().top ?? Number.POSITIVE_INFINITY;
    const last = rows.at(-1);
    let lastCovered = false;
    if (!drawer && last) {
      last.scrollIntoView({ block: "end" });
      const bottom = last.getBoundingClientRect().bottom;
      // On a phone the App menu is the bar fixed along the bottom.
      const menu = document.getElementById("appShell")?.getBoundingClientRect();
      lastCovered = Boolean(menu && menu.top > innerHeight / 2 && bottom > menu.top + 1);
      scrollTo(0, 0);
    }
    const scope = drawer ?? document;
    const targets = drawer
      ? "a, button, input, summary"
      : "#appTabsSlot button, #appToolsSlot :is(button, input, select), #invoiceRows [data-invoice]";
    const box = drawer?.getBoundingClientRect();
    return {
      sideways: document.documentElement.scrollWidth - innerWidth,
      chipRows: new Set(chips.map((node) => Math.round(node.getBoundingClientRect().top))).size,
      updatedShown: Boolean(document.getElementById("invoiceUpdated")?.checkVisibility()),
      rowHeights: heights.length ? [Math.min(...heights), Math.max(...heights)] : [],
      misplaced,
      firstRow,
      lastCovered,
      modal: drawer ? drawer.matches(":modal") : null,
      drawerInside: Boolean(
        box && box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
      ),
      clipped: [...scope.querySelectorAll("button, h2, strong, .invoice-milestone, time")]
        .filter(
          (node) =>
            visible(node) &&
            !node.closest(".invoice-row") &&
            !node.closest("#invoiceSummary, .invoice-tabs") &&
            node.scrollWidth > node.clientWidth + 1,
        )
        .map((node) => node.textContent?.trim()),
      small: [...scope.querySelectorAll(targets)]
        .filter((node) => visible(node) && node.getBoundingClientRect().height < 44)
        .map((node) => node.textContent?.trim() || node.getAttribute("aria-label") || node.tagName),
    };
  });
}

/** Text against what is behind it; edges, the chosen row, status marks and fold cues against their surface. */
function invoiceContrast(browser: Browser) {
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
    const drawer = document.querySelector("#invoiceDetail[open]");
    const modal = drawer?.matches(":modal");
    const roots = modal
      ? [drawer]
      : [
          document.getElementById("appTabsSlot"),
          document.getElementById("appToolsSlot"),
          document.querySelector(".invoice-ledger"),
        ];
    const all = (selector: string) =>
      roots.flatMap((root) => [...(root?.querySelectorAll(selector) ?? [])]).filter((node) => node.checkVisibility());
    const text = all("*")
      .filter(
        (node) =>
          !node.closest("[aria-hidden='true'], :disabled") &&
          [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()),
      )
      .map((node) => ({ node, value: ratio(channels(getComputedStyle(node).color), backdrop(node)) }))
      .filter(({ value }) => value < 4.5)
      .map(({ node, value }) => `${node.textContent?.trim().slice(0, 40)} ${value.toFixed(2)}`);
    const edge = (node: Element, color: string) => ratio(channels(color), backdrop(node.parentElement));
    const shadow = (node: Element) =>
      getComputedStyle(node).boxShadow.match(/(rgba?|oklab|color)\([^)]*\)/)?.[0] ?? "transparent";
    const named = (node: Element) =>
      node.getAttribute("aria-label") || node.textContent?.trim().replace(/\s+/g, " ").slice(0, 24) || node.tagName;
    const bordered = all("button:not(:disabled)").filter((button) => {
      const style = getComputedStyle(button);
      return Number.parseFloat(style.borderTopWidth) > 0 && (channels(style.borderTopColor)[3] ?? 0) > 0;
    });
    const marks: (readonly [string, number])[] = [
      ...all("#invoiceTabs button:focus-visible").map(
        (tab) => ["tab focus ring", ratio(channels(getComputedStyle(tab).outlineColor), backdrop(tab))] as const,
      ),
      ...bordered
        .filter((button) => !button.matches(".invoice-chip"))
        .map((button) => [`${named(button)} edge`, edge(button, getComputedStyle(button).borderTopColor)] as const),
      ...all("#invoiceSearch").map(
        (field) => ["search edge", edge(field, getComputedStyle(field).borderTopColor)] as const,
      ),
      ...all("#invoiceOwner").map(
        (field) => ["owner edge", edge(field, getComputedStyle(field).borderTopColor)] as const,
      ),
      ...all("#invoicePaidDate").map(
        (field) => ["paid date edge", edge(field, getComputedStyle(field).borderTopColor)] as const,
      ),
      ...all('.invoice-tabs button[aria-pressed="true"]').map((tab) => {
        const style = getComputedStyle(tab);
        const paints = Number.parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle !== "none";
        return ["chosen tab", paints ? edge(tab, style.borderTopColor) : 0] as const;
      }),
      ...all('.invoice-chip:not([aria-pressed="true"])').map(
        (chip) => ["age chip edge", edge(chip, getComputedStyle(chip).borderTopColor)] as const,
      ),
      ...all('.invoice-chip[aria-pressed="true"]').map((chip) => ["chosen age", edge(chip, shadow(chip))] as const),
      ...all('.invoice-row[aria-current="true"]').map(
        (row) => ["chosen row", ratio(channels(shadow(row)), backdrop(row))] as const,
      ),
      ...all(".invoice-row:not(.paid):not(.awaiting) .invoice-state").map(
        (state) =>
          [
            "status mark",
            ratio(channels(getComputedStyle(state, "::before").backgroundColor), backdrop(state)),
          ] as const,
      ),
      ...all(".invoice-milestone:not(.done)").map(
        (step) =>
          [
            "milestone ring",
            ratio(channels(getComputedStyle(step, "::before").borderTopColor), backdrop(step)),
          ] as const,
      ),
      ...all(".invoice-ledger > .invoice-table").map(
        (table) =>
          [
            "table fold cue",
            ratio(channels(getComputedStyle(table, "::after").borderTopColor), backdrop(table)),
          ] as const,
      ),
      ...all(".invoice-detail-body").map(
        (body) =>
          [
            "drawer fold cue",
            ratio(channels(getComputedStyle(body, "::after").borderTopColor), backdrop(body)),
          ] as const,
      ),
      ...all("#invoiceSummary")
        .filter((strip) => getComputedStyle(strip).overflowX !== "visible")
        .map(
          (strip) =>
            [
              "age fold cue",
              ratio(channels(getComputedStyle(strip, "::after").borderRightColor), backdrop(strip)),
            ] as const,
        ),
      [
        "focus ring",
        edge(
          roots.at(-1) ?? document.body,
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
