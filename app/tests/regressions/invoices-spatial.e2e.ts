import { type Browser, test } from "@e2e-dev/web";
import { expect, type JsonValue } from "e2e";
import { heavyInvoices, populatedInvoices, sparseInvoices } from "../fixtures/invoices-spatial.ts";
import { seed, settled } from "./spatial.ts";

const path = "/invoices?mode=live";
const states = [
  ["sparse", sparseInvoices],
  ["populated", populatedInvoices],
  ["heavy", heavyInvoices],
] as const;
const desktopSizes = [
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
];

test.beforeEach(async ({ app, browser }) => {
  if (!app.baseUrl) throw new Error("Invoices needs a fixture app");
  const origin = new URL(app.baseUrl).origin;
  await browser.route("**/*", (route) =>
    new URL(route.request.url).origin === origin ? route.continue() : route.abort(),
  );
  await seed(app, browser, "realistic");
  await app.open(path);
});

async function stubInvoices(browser: Browser, tracker: JsonValue) {
  await browser.route(/\/mcp$/, async (route) => {
    const call = JSON.parse(route.request.postData ?? "{}");
    if (call.params?.name !== "read-invoice-tracker") return route.fallback();
    await route.fulfill({
      json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(tracker) }] } },
    });
  });
}

async function openInvoices(app: { open(path: string): Promise<void> }, browser: Browser) {
  await app.open(path);
  await expect(browser.locator("[data-invoice]").first()).toBeVisible();
  await settled(browser);
}

function layout(browser: Browser) {
  return browser.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect() ?? new DOMRect();
    const main = document.querySelector("#appMainSlot");
    const table = document.querySelector(".invoice-table");
    const rows = [...document.querySelectorAll("[data-invoice]")];
    const segmentBoxes = [...document.querySelectorAll(".invoice-age")].map((item) => item.getBoundingClientRect());
    const footer = document.querySelector("#appStatusLine");
    const paidActions = document.querySelector(".v2-pane-actions");
    return {
      sideways: document.documentElement.scrollWidth - innerWidth,
      pageScroll: document.documentElement.scrollHeight - innerHeight,
      mainScroll: main ? main.scrollHeight - main.clientHeight : 0,
      tableScroll: table ? table.scrollHeight - table.clientHeight : 0,
      rowsFit: rows.every((row) => row.getBoundingClientRect().height === 52),
      // A phone wraps a long name to a second line instead of cutting it off.
      phoneRowsFit: rows.every((row) => [52, 72].includes(row.getBoundingClientRect().height)),
      summaryRows: new Set(segmentBoxes.map(({ top }) => top)).size,
      summaryFits: segmentBoxes.every(({ left, right, height }) => left >= 0 && right <= innerWidth && height >= 44),
      head: box(".invoice-column-head").top,
      paneWidth: box("#invoiceDetail").width,
      paneJoined: box("#invoiceDetail").left === box(".invoice-table").right,
      footerButtons: footer?.querySelectorAll("button:not([hidden])").length ?? 0,
      actionBottom: paidActions?.getBoundingClientRect().bottom ?? 0,
      viewportHeight: innerHeight,
    };
  });
}

for (const [state, tracker] of states) {
  test(`Invoices ledger fits the desktop sheet when ${state}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
  }, async ({ app, browser }) => {
    await stubInvoices(browser, tracker);
    for (const viewport of desktopSizes) {
      await browser.setViewport(viewport);
      await openInvoices(app, browser);
      const before = await layout(browser);
      const report = JSON.stringify({ viewport, before });
      expect(before.sideways, report).toBe(0);
      expect(before.pageScroll, report).toBe(0);
      expect(before.mainScroll, report).toBeLessThanOrEqual(1);
      expect(before.rowsFit, report).toBe(true);
      expect(before.summaryFits, report).toBe(true);
      expect(before.footerButtons, report).toBe(1);
      if (state === "heavy") {
        expect(before.tableScroll, report).toBeGreaterThan(0);
        await browser.evaluate(() => {
          const table = document.querySelector(".invoice-table");
          table?.scrollTo({ top: table.scrollHeight, behavior: "instant" });
          return null;
        });
        expect((await layout(browser)).head, report).toBe(before.head);
      }
      const row = browser.locator("[data-invoice]").last();
      await row.click();
      const docked = await layout(browser);
      expect(docked.paneWidth, report).toBe(400);
      expect(docked.paneJoined, report).toBe(true);
      expect(docked.mainScroll, report).toBeLessThanOrEqual(1);
      await browser.keyboard.press("Escape");
      await expect(browser.locator("#invoiceDetail")).toHaveCount(0);
      await expect(row).toBeFocused();
    }
  });
}

test("Invoices has a two-by-two aging grid and docked payment actions on a phone", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
}, async ({ app, browser }) => {
  await stubInvoices(browser, heavyInvoices);
  for (const viewport of phoneSizes) {
    await browser.setViewport(viewport);
    await openInvoices(app, browser);
    const phone = await layout(browser);
    const report = JSON.stringify({ viewport, phone });
    expect(phone.sideways, report).toBe(0);
    expect(phone.phoneRowsFit, report).toBe(true);
    expect(phone.summaryFits, report).toBe(true);
    expect(phone.summaryRows, report).toBe(2);
    const row = browser.locator('[data-invoice]:has(.v2-tag[data-status="danger"])').first();
    await row.click();
    await expect(browser.locator("#invoiceDetail:modal")).toBeVisible();
    await expect(browser.locator("#openInvoicePayment")).toBeVisible();
    await settled(browser);
    const sheet = await layout(browser);
    expect(sheet.paneWidth, report).toBe(viewport.width);
    expect(sheet.actionBottom, report).toBe(sheet.viewportHeight);
    await browser.locator("#openInvoicePayment").click();
    await expect(browser.locator("#invoicePayment")).toBeVisible();
    await browser.locator("#cancelInvoicePayment").click();
    await browser.locator("#closeInvoiceDetail").click();
    await expect(row).toBeFocused();
  }
});

test("Invoices preserves an edited receipt date when the selected row is opened again", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
}, async ({ app, browser }) => {
  await browser.setViewport({ width: 1440, height: 900 });
  await stubInvoices(browser, populatedInvoices);
  const sent: JsonValue[] = [];
  await browser.route(/\/mcp$/, async (route) => {
    const call = JSON.parse(route.request.postData ?? "{}");
    if (call.params?.name !== "record-commission-receipt") return route.fallback();
    sent.push(call.params.arguments?.received_on ?? null);
    await route.fulfill({ json: { jsonrpc: "2.0", id: call.id, error: { code: -32000, message: "stubbed" } } });
  });
  await openInvoices(app, browser);
  const row = browser.locator('[data-invoice]:has(.v2-tag[data-status="danger"])').first();
  await row.click();
  await browser.locator("#openInvoicePayment").click();
  expect(sent).toEqual([]);
  const earlier = await browser.evaluate(() => document.querySelector<HTMLInputElement>("#invoicePaidDate")?.min ?? "");
  expect(earlier).not.toBe("");
  await browser.locator("#invoicePaidDate").fill(earlier);
  await row.click();
  await expect(browser.locator("#invoicePaidDate")).toHaveValue(earlier);
  await browser.locator("#markInvoicePaid").click();
  await expect.poll(() => sent).toEqual([earlier]);
});

test("Invoices uses one overdue hue and a visible Color Assist outline", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
}, async ({ app, browser }) => {
  await stubInvoices(browser, populatedInvoices);
  await openInvoices(app, browser);
  const marks = await browser.evaluate(() => {
    document.documentElement.dataset.colorAssist = "on";
    const overdue = [...document.querySelectorAll<HTMLElement>(".invoice-state [data-status=danger]")];
    return {
      count: overdue.length,
      glyphs: [
        ...new Set(
          overdue.map((tag) => {
            const glyph = tag.querySelector(".v2-status-glyph");
            return glyph ? getComputedStyle(glyph).backgroundColor : "missing";
          }),
        ),
      ],
      outlines: [...new Set(overdue.map((tag) => getComputedStyle(tag).outlineStyle))],
      stripes: overdue.filter((tag) => parseFloat(getComputedStyle(tag).borderLeftWidth) > 0).length,
    };
  });
  expect(marks.count).toBeGreaterThan(1);
  expect(marks.glyphs).toHaveLength(1);
  expect(marks.glyphs).not.toContain("missing");
  expect(marks.outlines).toEqual(["double"]);
  expect(marks.stripes).toBe(0);
  await browser.locator('#invoiceAging [data-age="3"]').click();
  const contrast = await browser.evaluate(() => {
    const context = document.createElement("canvas").getContext("2d");
    if (!context) throw new Error("Contrast needs a canvas context");
    const linear = (value: number) => {
      const channel = value / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (color: string) => {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const rgba = context.getImageData(0, 0, 1, 1).data;
      return 0.2126 * linear(rgba[0] ?? 0) + 0.7152 * linear(rgba[1] ?? 0) + 0.0722 * linear(rgba[2] ?? 0);
    };
    const surface = getComputedStyle(document.documentElement).getPropertyValue("--bg-sheet");
    const ratio = (color: string) => {
      const base = luminance(surface);
      const mark = luminance(color);
      return (Math.max(base, mark) + 0.05) / (Math.min(base, mark) + 0.05);
    };
    const rings = [
      ...document.querySelectorAll('.invoice-age[aria-pressed="true"], .invoice-tabs [aria-pressed="true"]'),
    ].map((node) => getComputedStyle(node).boxShadow.match(/rgba?\([^)]+\)/)?.[0] ?? "transparent");
    const fills = [...document.querySelectorAll(".invoice-age-bar")].map(
      (bar) => getComputedStyle(bar, "::before").backgroundColor,
    );
    return [...rings, ...fills].map(ratio);
  });
  expect(contrast).toHaveLength(6);
  expect(Math.min(...contrast)).toBeGreaterThanOrEqual(3);
});
