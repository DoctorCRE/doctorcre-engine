import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright";
import { CHROMIUM_SAFETY_ARGS } from "../scripts/chromium-safety-args.ts";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { invoiceTrackerFixture } from "../src/ui/js/invoice-tracker-fixture.ts";
import worker from "../src/worker.ts";
import { chromium } from "./browser-harness.ts";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";

Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });

const today = "2026-10-02";
const daysAgo = (days: number) => new Date(Date.parse(today) - days * 86_400_000).toISOString().slice(0, 10);

// Enough unpaid invoices in every age range that the table must scroll inside itself.
// With partial amounts, one invoice in each age range has no recorded amount.
function longTracker(partial: boolean, national: boolean) {
  const tracker = invoiceTrackerFixture(today);
  const template = tracker.entries[0];
  assert.ok(template);
  for (let n = 1; n <= 24; n++) {
    const age = (n * 17) % 130;
    tracker.entries.push({
      ...template,
      deal_id: `synthetic-invoice-deal-${n}`,
      name: `Synthetic Practice ${n}`,
      owner: n % 3 ? "joe" : "dell",
      commission_id: `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`,
      gross_amount: partial && n <= 8 ? null : String(1000 + n * 250),
      closed_on: daysAgo(age + 7),
      invoiced_on: daysAgo(age),
      commission_invoiced_on: daysAgo(age),
      due_on: daysAgo(age - 30),
      ...(national && n % 4 === 0 ? { is_national_account: true } : {}),
    });
  }
  return tracker;
}

let assets: ReturnType<typeof appAssetSnapshot> | undefined;

async function openInvoices(
  width: number,
  height: number,
  { partial = false, national = false, path = "", tracker = longTracker(partial, national), unnamedDeal = "" } = {},
) {
  assets ??= appAssetSnapshot(undefined, fileURLToPath(new URL("../", import.meta.url)));
  const snapshot = await assets;
  const browser = await chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS] });
  const page = await browser.newPage({ viewport: { width, height }, timezoneId: "UTC", reducedMotion: "reduce" });
  await page.clock.install({ time: new Date(`${today}T17:00:00Z`) });
  const env = {
    APP_ENV: "fixture",
    GIT_SHA: "",
    WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
    PARTNER_APP: {
      async fetch(request: Request) {
        const path = new URL(request.url).pathname;
        if (path === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-session" });
        if (path === "/api/engine/invoices") return Response.json(tracker);
        if (path === "/api/engine/deals") return Response.json({ actor: "joe", deals: [] });
        if (path.startsWith("/api/engine/deals/")) {
          const deal_id = path.split("/").at(-1);
          return Response.json({ deal_id, client_name: deal_id === unnamedDeal ? "" : "Synthetic Client" });
        }
        return new Response(null, { status: 404 });
      },
    },
    ASSETS: {
      fetch: async (request: Request) => {
        const asset = snapshot.get(new URL(request.url).pathname);
        return asset
          ? new Response(new Uint8Array(asset.body), { headers: { "content-type": asset.contentType } })
          : new Response(null, { status: 404 });
      },
    },
  };
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (new URL(request.url()).origin !== "http://localhost") return route.abort();
    const body = request.postData();
    const response = await worker.fetch(
      new Request(request.url(), { method: request.method(), headers: request.headers(), ...(body ? { body } : {}) }),
      env,
    );
    return route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  await page.goto(`http://localhost/invoices?mode=live${path}`);
  await page.locator('#invoiceRows[aria-busy="false"]').waitFor();
  return { browser, page };
}

async function capture(page: Page, name: string) {
  const directory = process.env.INVOICES_SCREENSHOT_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: `${directory}/${name}.png` });
}

const measure = (page: Page) =>
  page.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect() ?? new DOMRect();
    const main = document.getElementById("appMainSlot");
    const table = document.querySelector(".invoice-table");
    return {
      pageScroll: document.documentElement.scrollHeight - innerHeight,
      pageOverflow: document.documentElement.scrollWidth - innerWidth,
      mainScroll: main ? main.scrollHeight - main.clientHeight : 0,
      topbar: box("#appTopbar"),
      command: box(".app-layout-tabbar"),
      stamp: box("#appStatusLine"),
      strip: box("#invoiceSummary"),
      table: box(".invoice-table"),
      head: box(".invoice-column-head"),
      firstRow: box("[data-invoice]"),
      pane: box("#invoiceDetail"),
      tableOverflow: table ? table.scrollHeight - table.clientHeight : 0,
      segments: [...document.querySelectorAll("#invoiceAging button")].map((button) => ({
        box: button.getBoundingClientRect(),
        bar: button.querySelector(".invoice-age-bar")?.getBoundingClientRect(),
      })),
    };
  });

for (const [width, height, partial] of [
  [1280, 800, false],
  [1280, 800, true],
  [1440, 900, false],
  [1440, 900, true],
] as const) {
  test(`Invoices fits ${width}x${height}${partial ? " with unrecorded amounts" : ""}`, async (t) => {
    const { browser, page } = await openInvoices(width, height, { partial });
    t.after(() => browser.close());
    const layout = await measure(page);
    const report = JSON.stringify(layout);
    assert.equal(layout.topbar.height, 48, report);
    assert.equal(layout.command.height, 40, report);
    if (width === 1440) {
      const heights = await page
        .locator("#invoiceOwner, #invoiceSearch")
        .evaluateAll((controls) => controls.map((control) => control.getBoundingClientRect().height));
      assert.deepEqual(heights, [28, 28], "owner scope and search share the same height");
    }
    assert.equal(layout.stamp.height, 24, report);
    assert.equal(layout.pageOverflow, 0, report);
    assert.equal(layout.pageScroll, 0, report);
    assert.equal(layout.mainScroll, 0, report);
    assert.equal(layout.head.height, 32, report);
    assert.equal(layout.firstRow.height, 52, report);
    assert.ok(layout.strip.bottom <= layout.table.top && layout.tableOverflow > 0, report);
    assert.deepEqual(
      layout.segments.map(({ box }) => box.y),
      Array(4).fill(layout.segments[0]?.box.y),
    );
    assert.ok(
      layout.segments.every(({ box, bar }) => box.width >= 84 && box.height >= 56 && bar?.height === 6),
      report,
    );
    const captionBounds = await page.locator("#invoiceAging .invoice-age").evaluateAll((buttons) => {
      const textBox = (node: Element | null) => {
        if (!node) return null;
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getBoundingClientRect();
      };
      return buttons.map((button) => {
        const box = button.getBoundingClientRect();
        const label = textBox(button.querySelector(".invoice-age-label"));
        const count = textBox(button.querySelector(".invoice-age-count"));
        const amount = textBox(button.querySelector("strong"));
        return {
          gap: label && count ? count.left - label.right : 0,
          amountGap: amount && label ? label.top - amount.bottom : 0,
          overflowRight: count ? count.right - box.right : 0,
          visibleText: [...button.querySelectorAll(".invoice-age-label, strong, .invoice-age-count")]
            .map((node) => node.textContent?.trim() ?? "")
            .filter(Boolean)
            .join(" "),
          accessibleName: button.getAttribute("aria-label") ?? "",
        };
      });
    });
    assert.ok(
      captionBounds.every(({ gap, amountGap, overflowRight }) => gap >= 2 && amountGap >= 0 && overflowRight <= 0),
      `aging labels, amounts and counts keep clean separation: ${JSON.stringify(captionBounds)}`,
    );
    assert.ok(
      captionBounds.every(({ visibleText, accessibleName }) =>
        accessibleName.replace(/,/g, "").toLowerCase().includes(visibleText.replace(/,/g, "").toLowerCase()),
      ),
      `aging visible text stays inside aria-label: ${JSON.stringify(captionBounds)}`,
    );
    if (width === 1280 && partial) {
      for (const [narrowWidth, narrowHeight] of [
        [1280, 640],
        [1364, 800],
        [1384, 800],
      ] as const) {
        await page.setViewportSize({ width: narrowWidth, height: narrowHeight });
        await page.evaluate(() => {
          document.documentElement.dataset.sidebarMode = "expanded";
        });
        const expandedBounds = await page.locator("#invoiceAging .invoice-age").evaluateAll((buttons) => {
          const textBox = (node: Element | null) => {
            if (!node) return null;
            const range = document.createRange();
            range.selectNodeContents(node);
            return range.getBoundingClientRect();
          };
          return buttons.map((button) => {
            const box = button.getBoundingClientRect();
            const label = textBox(button.querySelector(".invoice-age-label"));
            const count = textBox(button.querySelector(".invoice-age-count"));
            const amount = textBox(button.querySelector("strong"));
            return {
              gap: label && count ? count.left - label.right : 0,
              amountGap: amount && label ? label.top - amount.bottom : 0,
              overflowRight: count ? count.right - box.right : 0,
            };
          });
        });
        assert.ok(
          expandedBounds.every(({ gap, amountGap, overflowRight }) => gap >= 2 && amountGap >= 0 && overflowRight <= 0),
          `expanded-sidebar ${narrowWidth}x${narrowHeight} aging cards keep clean text bounds: ${JSON.stringify(expandedBounds)}`,
        );
      }
      await page.evaluate(() => {
        delete document.documentElement.dataset.sidebarMode;
      });
      await page.setViewportSize({ width, height });
    }
    assert.match((await page.locator("#appStatusLine button").textContent()) ?? "", /^Updated \d{1,2}:\d{2}\s?[AP]M$/);
    assert.equal(await page.getByRole("button", { name: /Refresh/ }).count(), 1);
    await page.locator(".invoice-table").evaluate((node) => node.scrollTo(0, node.scrollHeight));
    const scrolled = await measure(page);
    assert.equal(scrolled.head.top, layout.head.top);
    assert.ok(scrolled.firstRow.top < scrolled.head.top);

    await page.locator("[data-invoice]").last().click();
    const docked = await measure(page);
    assert.equal(docked.pane.width, 400);
    assert.equal(docked.table.right, docked.pane.left);
    assert.equal(docked.mainScroll, 0);
    assert.equal(await page.locator("#invoiceDetail:modal").count(), 0);
    await capture(page, `invoices-${width}x${height}${partial ? "-partial" : ""}`);
    await page.locator("#invoicePaneToggle").click();
    assert.equal(await page.locator("#invoiceDetail").count(), 0);
    await page.locator("#invoicePaneToggle").click();
    assert.equal(await page.locator('[data-invoice][aria-current="true"]').count(), 1);
  });
}

for (const width of [1280, 1440]) {
  for (const theme of ["light", "dark"] as const) {
    test(`Invoices aligns the unpaid label and aging captions at ${width} in ${theme}`, async (t) => {
      const { browser, page } = await openInvoices(width, 900);
      t.after(() => browser.close());
      await page.emulateMedia({ colorScheme: theme });
      const layout = await page.locator("#invoiceSummary").evaluate((summary) => {
        const owed = summary.querySelector("#invoiceOwed");
        if (!owed) throw Error("The summary needs an unpaid total");
        const unpaid = summary.querySelector("#invoiceUnpaid")?.getBoundingClientRect().bottom ?? 0;
        return {
          size: getComputedStyle(owed).fontSize,
          gaps: [...summary.querySelectorAll(".invoice-age-label")].map((label) =>
            Math.abs(label.getBoundingClientRect().bottom - unpaid),
          ),
          track: getComputedStyle(document.querySelector("#invoiceTabs") ?? summary).backgroundColor,
        };
      });
      assert.equal(layout.size, "28px");
      assert.equal(layout.gaps.length, 4);
      assert.ok(
        layout.gaps.every((gap) => gap <= 1),
        JSON.stringify(layout),
      );
      // Status sits in the same filled frame as Local and National accounts.
      assert.notEqual(layout.track, "rgba(0, 0, 0, 0)");
      assert.equal((await measure(page)).pageScroll, 0);
    });
  }
}

for (const [width, height] of [
  [1280, 800],
  [1440, 900],
  [390, 844],
  [358, 844],
] as const)
  test(`Invoices names the aging clock near the owed total at ${width}x${height}`, async (t) => {
    const { browser, page } = await openInvoices(width, height);
    t.after(() => browser.close());
    assert.equal(await page.getByRole("group", { name: "Owed by days open", exact: true }).count(), 1);
    const caption = await page.locator("#invoiceOwedLabel").evaluate((node) => ({
      text: node.textContent,
      height: node.getBoundingClientRect().height,
      line: parseFloat(getComputedStyle(node).lineHeight),
      bottom: node.getBoundingClientRect().bottom,
    }));
    assert.equal(caption.text, "Owed by days open");
    assert.equal(caption.height, caption.line, `the caption keeps one line: ${JSON.stringify(caption)}`);
    if (width <= 390) {
      const amount = await page.locator("#invoiceOwed").boundingBox();
      const count = await page.locator("#invoiceUnpaid").boundingBox();
      assert.ok(amount && count && caption.bottom <= Math.min(amount.y, count.y), "the label has its own line");
    }
    const layout = await measure(page);
    assert.equal(layout.pageOverflow, 0, JSON.stringify(layout));
  });

test("The invoice total counts unpaid invoices and marks overdue ones", async (t) => {
  const tracker = invoiceTrackerFixture(today);
  tracker.observed_at = `${today}T18:00:00.000Z`;
  const { browser, page } = await openInvoices(1280, 800, { tracker });
  t.after(() => browser.close());
  const caption = page.locator("#invoiceUnpaid");
  assert.match((await caption.textContent()) ?? "", /^4 unpaid · 3 overdue$/);
  const overdue = caption.locator(".invoice-overdue");
  const { color, expected, weight } = await overdue.evaluate((node) => {
    const color = getComputedStyle(node).color;
    const sample = document.createElement("span");
    sample.style.color = "var(--danger-ink)";
    node.append(sample);
    const expected = getComputedStyle(sample).color;
    sample.remove();
    return { color, expected, weight: getComputedStyle(node).fontWeight };
  });
  assert.equal(color, expected);
  assert.equal(weight, "600");
  assert.match((await page.locator("#appStatusLine button").textContent()) ?? "", /^Updated 1:00\s?PM$/);
});

test("Invoice details from an older Engine clear the Client row when the deal read has no client name", async (t) => {
  const tracker = invoiceTrackerFixture(today);
  for (const entry of tracker.entries) delete entry.client_name;
  const { browser, page } = await openInvoices(1440, 900, { tracker, unnamedDeal: "demo-invoice-deal-1" });
  t.after(() => browser.close());
  const client = page.locator("#invoiceClient");
  await client.getByText("Synthetic Client", { exact: true }).waitFor();
  const [deal] = await Promise.all([
    page.waitForResponse((response) => {
      const request = response.request();
      return (
        new URL(request.url()).pathname === "/mcp" &&
        request.postDataJSON()?.params?.arguments?.deal === "demo-invoice-deal-1"
      );
    }),
    page.locator("[data-invoice]").filter({ hasText: "Demo Harbor Renewal" }).click(),
  ]);
  await deal.finished();
  assert.equal(await client.textContent(), "");
  assert.equal(await client.isVisible(), false);
  assert.equal(await page.locator("#invoiceClientLabel[hidden]").count(), 1);
});

test("Invoice ledger aligns the square selected row and distinguishes cents", async (t) => {
  const { browser, page } = await openInvoices(1440, 900);
  t.after(() => browser.close());
  const head = page.locator(".invoice-column-head");
  const selected = page.locator('[data-invoice][aria-current="true"]');
  const [columnBox, rowBox] = await Promise.all([head.boundingBox(), selected.boundingBox()]);
  assert.ok(columnBox && rowBox);
  assert.deepEqual([rowBox.x, rowBox.width], [columnBox.x, columnBox.width]);
  assert.equal(await selected.evaluate((row) => getComputedStyle(row).borderRadius), "0px");
  for (const theme of ["light", "dark"]) {
    await page.evaluate((name) => {
      document.documentElement.dataset.theme = name;
    }, theme);
    await page.locator('[data-invoice]:not([aria-current="true"])').last().hover();
    const [hovered, chosen] = await Promise.all([
      page.locator("[data-invoice]:hover").evaluate((row) => getComputedStyle(row).backgroundColor),
      selected.evaluate((row) => getComputedStyle(row).backgroundColor),
    ]);
    assert.notEqual(hovered, chosen, `${theme}: a hovered row never matches the selected row`);
  }
  await page.mouse.move(0, 0);
  assert.equal(await head.getByText("Age", { exact: true }).isVisible(), true);
  const cents = page.locator('[data-invoice]:not([aria-current="true"]) .row-cents').first();
  assert.match((await cents.textContent()) ?? "", /^\.\d\d$/);
  assert.equal(
    await cents.evaluate((node) => {
      const sample = document.createElement("span");
      sample.style.color = "var(--fg-3)";
      node.append(sample);
      const matches = getComputedStyle(node).color === getComputedStyle(sample).color;
      sample.remove();
      return matches;
    }),
    true,
  );
  const timelineStep = await page
    .locator("#invoiceTimeline dt")
    .last()
    .evaluate((dt) => ({
      text: dt.textContent?.trim(),
      height: dt.getBoundingClientRect().height,
      line: Number.parseFloat(getComputedStyle(dt).lineHeight),
    }));
  assert.equal(timelineStep.text, "Payment received");
  assert.ok(
    timelineStep.height <= timelineStep.line + 2,
    `Payment received stays on one line: ${JSON.stringify(timelineStep)}`,
  );
});

test("Invoice ledger at 1440px fits a 38-character deal name without truncation", async (t) => {
  const tracker = invoiceTrackerFixture(today);
  const first = tracker.entries[0];
  assert.ok(first);
  const longName = "Example Creek Family Dentistry Renewal";
  first.name = longName;
  const { browser, page } = await openInvoices(1440, 900, { tracker });
  t.after(() => browser.close());
  const title = page.locator("[data-invoice] .v2-row-title", { hasText: longName });
  const fit = await title.evaluate((node) => ({
    scrollWidth: node.scrollWidth,
    clientWidth: node.clientWidth,
  }));
  assert.ok(fit.scrollWidth <= fit.clientWidth, `long deal name fits whole: ${JSON.stringify(fit)}`);
});

test("The youngest aging fill reaches 5:1 contrast on the dark sheet", async (t) => {
  const { browser, page } = await openInvoices(1440, 900);
  t.after(() => browser.close());
  await page.emulateMedia({ colorScheme: "dark" });
  const colors = await page
    .locator('[data-age="0"] .invoice-age-bar')
    .evaluate((bar) => [getComputedStyle(bar, "::before").backgroundColor, getComputedStyle(bar).backgroundColor]);
  const luminances = colors.map((color) => {
    const channels = color
      .match(/\d+(?:\.\d+)?/g)
      ?.slice(0, 3)
      .map(Number);
    assert.ok(channels);
    const normalized = color.startsWith("color(srgb");
    return channels.reduce((sum, value, index) => {
      const channel = normalized ? value : value / 255;
      const linear = channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      return sum + linear * ([0.2126, 0.7152, 0.0722][index] ?? 0);
    }, 0);
  });
  const contrast = (Math.max(...luminances) + 0.05) / (Math.min(...luminances) + 0.05);
  assert.ok(contrast >= 5, `dark 0–30 day fill has ${contrast.toFixed(2)}:1 contrast`);
});

test("Invoices filters with one owner click, a proportional aging strip, and the Filter shortcut", async (t) => {
  const { browser, page } = await openInvoices(1440, 900);
  t.after(() => browser.close());
  const rows = page.locator("[data-invoice]");
  const original = await rows.count();
  const clear = page.getByRole("button", { name: "Clear", exact: true });
  assert.equal(await clear.isVisible(), false);
  const segment = page.locator('#invoiceAging [data-age="1"]');
  await segment.click();
  assert.equal(await segment.getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator(".invoice-age-glyph").count(), 0);
  assert.deepEqual(
    await page
      .locator(".invoice-age-bar")
      .evaluateAll((bars) => bars.map((bar) => getComputedStyle(bar, "::before").opacity)),
    ["0.35", "1", "0.35", "0.35"],
  );
  const ages = await rows.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-age")));
  assert.ok(ages.length > 0 && ages.every((age) => age === "1"));
  assert.equal(await page.locator("#invoiceCount").textContent(), `${ages.length} invoices`);
  assert.equal(await clear.isVisible(), true);
  const chip = page.getByRole("button", { name: "Remove filter: 31–60 days" });
  await chip.click();
  assert.equal(await rows.count(), original);
  assert.equal(await clear.isVisible(), false);
  await segment.click();
  await segment.click();
  assert.equal(await rows.count(), original);
  await page.locator('#invoiceOwner [data-owner="dell"]').click();
  assert.ok((await rows.count()) < original);
  assert.match((await rows.first().textContent()) ?? "", /Dell/);
  await clear.click();
  await page.keyboard.press("f");
  await page.getByRole("button", { name: "Over $10,000", exact: true }).click();
  assert.ok((await rows.count()) < original);
  assert.equal(await page.getByRole("button", { name: "Remove filter: Over $10,000" }).isVisible(), true);
  await clear.click();
  assert.equal(await rows.count(), original);
  assert.equal(await clear.isVisible(), false);
  const fills = await page
    .locator(".invoice-age-bar")
    .evaluateAll((bars) => bars.map((bar) => getComputedStyle(bar, "::before").width));
  assert.ok(new Set(fills).size > 1, `bar fill widths follow the bucket totals: ${JSON.stringify(fills)}`);
  const shares = await page.evaluate(() => {
    const dollars = (node: Element | null) => Number(node?.textContent?.replace(/[^\d.]/g, ""));
    const owed = dollars(document.querySelector("#invoiceOwed"));
    return [...document.querySelectorAll("#invoiceAging button")].map((bucket) => {
      const bar = bucket.querySelector(".invoice-age-bar");
      if (!bar) throw new Error("aging bar missing");
      const amount = dollars(bucket.querySelector("strong"));
      return {
        expected: amount > 0 ? Math.max(4, (amount * 100) / owed) : 0,
        actual: (parseFloat(getComputedStyle(bar, "::before").width) * 100) / bar.getBoundingClientRect().width,
      };
    });
  });
  for (const { expected, actual } of shares) {
    assert.ok(Math.abs(expected - actual) < 0.5, `each bar is its share of everything owed: ${JSON.stringify(shares)}`);
  }
});

test("Invoices at 390x844 puts a two-by-two aging grid above the tabs and opens a bottom sheet", async (t) => {
  const { browser, page } = await openInvoices(390, 844);
  t.after(() => browser.close());
  await capture(page, "invoices-390x844");
  const [label, aging, search, owner, filter, count] = await Promise.all(
    ["#invoiceOwedLabel", "#invoiceAging", "#invoiceSearch", "#invoiceOwner", "#invoiceFilter", "#invoiceCount"].map(
      (id) => page.locator(id).boundingBox(),
    ),
  );
  assert.ok(label && aging && search && owner && filter && count);
  assert.deepEqual([label.x, aging.x, owner.x, search.x], [16, 16, 16, 16]);
  assert.ok(Math.abs(count.y + count.height / 2 - (owner.y + owner.height / 2)) <= 2);
  assert.ok(search.y >= owner.y + owner.height && Math.abs(search.y - filter.y) <= 1);
  assert.ok(search.width >= 200, `search keeps usable width (${search.width}px)`);
  assert.ok(filter.x >= search.x + search.width && filter.width >= 44);
  assert.ok(filter.height >= 44 && search.height >= 44);
  assert.equal(await page.getByRole("button", { name: "Filter", exact: true }).count(), 1);
  assert.equal(await page.locator('#invoiceCount[aria-live="polite"]').isVisible(), true);
  const layout = await measure(page);
  const order = await page.locator("#invoiceOrder").evaluate((node) => ({
    height: node.getBoundingClientRect().height,
    line: parseFloat(getComputedStyle(node).lineHeight),
  }));
  assert.equal(order.height, order.line, "the order note takes one line on a phone");
  assert.ok(layout.firstRow.top <= 412, `first row starts at ${layout.firstRow.top}px`);
  await page.locator('#invoiceTabs [data-status="unpaid"]').click();
  const clearBox = await page.getByRole("button", { name: "Clear", exact: true }).boundingBox();
  const [ownerFiltered, countFiltered] = await Promise.all([
    page.locator("#invoiceOwner").boundingBox(),
    page.locator("#invoiceCount").boundingBox(),
  ]);
  assert.ok(
    clearBox &&
      clearBox.width >= 44 &&
      clearBox.height >= 44 &&
      Math.abs(clearBox.y + clearBox.height / 2 - (filter.y + filter.height / 2)) <= 2,
    `Clear shares the search/Filter line: ${JSON.stringify(clearBox)}`,
  );
  assert.ok(
    ownerFiltered && countFiltered && ownerFiltered.x + ownerFiltered.width + 8 <= countFiltered.x,
    `Owner controls and count stay cleanly separated: ${JSON.stringify({ ownerFiltered, countFiltered })}`,
  );
  assert.equal((await measure(page)).firstRow.top, layout.firstRow.top, "a status filter leaves the ledger in place");
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  assert.equal(layout.pageOverflow, 0);
  assert.equal(new Set(layout.segments.map(({ box }) => box.y)).size, 2);
  assert.ok(layout.segments.every(({ box }) => box.height >= 44));
  const tabs = await page.locator("#invoiceTabs").boundingBox();
  assert.ok(tabs && layout.strip.bottom <= tabs.y && tabs.y + tabs.height <= layout.firstRow.top);
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
  const refresh = await page.locator("#appSyncRefresh").boundingBox();
  const menu = await page.getByRole("navigation", { name: "Phone navigation" }).boundingBox();
  assert.ok(
    refresh && menu && refresh.height >= 44 && refresh.y + refresh.height <= menu.y - 7,
    JSON.stringify({ refresh, menu }),
  );
  await page.locator("[data-invoice]").first().click();
  const sheet = page.locator("#invoiceDetail:modal");
  assert.equal(await sheet.isVisible(), true);
  const primary = sheet.getByRole("button", { name: "Mark paid", exact: true });
  const action = await primary.boundingBox();
  assert.ok(action && action.height >= 44 && action.y > 750);
  await primary.click();
  assert.equal(await sheet.locator("#invoicePaidDate").getAttribute("max"), today);
  assert.equal(await sheet.locator("#invoicePaidDate").inputValue(), today);
  assert.equal(
    await sheet.locator("#invoicePaymentAmount").textContent(),
    await sheet.locator("#invoiceDetailTitle").textContent(),
  );
  await sheet.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal(await sheet.getByRole("button", { name: "Doc", exact: true }).count(), 0);
  const ask = sheet.getByRole("form", { name: "Ask Doc" });
  for (const control of await ask.locator("input,button").all()) {
    const box = await control.boundingBox();
    assert.ok(box && box.height >= 44 && box.x >= 0 && box.x + box.width <= 390);
  }
  assert.ok(await ask.getByRole("textbox", { name: "Ask Doc about this invoice" }).isVisible());
  assert.ok(await ask.getByRole("button", { name: "Ask Doc" }).isVisible());
  await sheet.getByRole("button", { name: "Close invoice" }).click();
  assert.equal(
    await page
      .locator("[data-invoice]")
      .first()
      .evaluate((node) => node === document.activeElement),
    true,
  );
});

test("Invoices separates Local and National accounts beside the title, as on Deals", async (t) => {
  const { browser, page } = await openInvoices(1440, 900, { national: true });
  t.after(() => browser.close());
  const rows = page.locator("[data-invoice]");
  const local = page.locator('#invoiceScope [data-scope="local"]');
  const national = page.locator('#invoiceScope [data-scope="national"]');
  assert.equal(await local.getAttribute("aria-pressed"), "true", "Local is the default, as on Deals");
  assert.equal(await page.locator("#appTopbar #invoiceScope").count(), 1);
  const sizing = await page.locator("#invoiceScope, #invoiceTabs").evaluateAll((tracks) =>
    tracks.map((track) => ({
      track: track.getBoundingClientRect().height,
      segments: [...track.children].map((tab) => tab.getBoundingClientRect().height),
      selectedFill: getComputedStyle(track.querySelector('[aria-pressed="true"]') ?? track).backgroundColor,
      selectedShadow: getComputedStyle(track.querySelector('[aria-pressed="true"]') ?? track).boxShadow,
    })),
  );
  assert.equal(sizing.length, 2);
  for (const track of sizing) {
    assert.equal(track.track, 28, JSON.stringify(sizing));
    assert.ok(track.segments.every((height) => height === 24));
  }
  // Status and scope read as one kind of control: the chosen segment lifts the same way in both.
  assert.equal(sizing[1]?.selectedFill, sizing[0]?.selectedFill);
  assert.equal(sizing[1]?.selectedShadow, sizing[0]?.selectedShadow);
  assert.notEqual(sizing[1]?.selectedShadow, "none", "the chosen status keeps a crisp edge");
  const names = () =>
    rows.evaluateAll((nodes) => nodes.map((node) => node.querySelector(".v2-row-title")?.textContent));
  const localNames = await names();
  for (const n of [4, 8, 12, 16, 20, 24]) assert.ok(!localNames.includes(`Synthetic Practice ${n}`));
  const localOwed = await page.locator("#invoiceOwed").textContent();
  await national.click();
  assert.equal(await national.getAttribute("aria-pressed"), "true");
  assert.deepEqual((await names()).toSorted(), [4, 8, 12, 16, 20, 24].map((n) => `Synthetic Practice ${n}`).toSorted());
  assert.notEqual(await page.locator("#invoiceOwed").textContent(), localOwed, "the totals follow the scope");
  assert.match(page.url(), /[?&]view=national\b/);
  await local.click();
  assert.deepEqual(await names(), localNames);
  assert.doesNotMatch(page.url(), /view=national/);
});

test("Invoices clears the stale detail pane when switching Local/National scope or filtering it out", async (t) => {
  const { browser, page } = await openInvoices(1440, 900, { national: true });
  t.after(() => browser.close());
  const detail = page.locator("#invoiceDetail");
  await detail.waitFor({ state: "visible" });
  const localTitle = await detail.locator(".v2-pane-eyebrow").textContent();
  assert.ok(localTitle, "initial desktop arrival previews a local invoice");

  await page.locator('#invoiceScope [data-scope="national"]').click();
  assert.equal(await detail.count(), 0, "switching to National closes the stale Local detail pane");
  assert.equal(await page.locator("#invoicePaneHost").isHidden(), true);
  assert.equal(await page.locator("#invoicePaneToggle").getAttribute("aria-expanded"), "false");

  await page.locator("[data-invoice]").first().click();
  await detail.waitFor({ state: "visible" });
  await page.locator('#invoiceScope [data-scope="local"]').click();
  assert.equal(await detail.count(), 0, "switching back to Local closes the stale National detail pane");

  await page.locator("[data-invoice]").first().click();
  await detail.waitFor({ state: "visible" });
  const search = page.locator("#invoiceSearch");
  await search.focus();
  await search.fill("NoSuchInvoiceMatch");
  assert.equal(await detail.count(), 0, "filtering out the selected invoice clears the stale detail pane");
  assert.equal(
    await search.evaluate((node) => node === document.activeElement),
    true,
    "clearing the stale pane keeps focus in search",
  );
});

test("Invoices with no national accounts says so plainly", async (t) => {
  const { browser, page } = await openInvoices(1440, 900, { path: "&view=national" });
  t.after(() => browser.close());
  assert.equal(await page.locator('#invoiceScope [data-scope="national"]').getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator("#invoiceRows").textContent(), "No national invoices");
});

for (const theme of ["light", "dark"] as const)
  test(`Invoices at 390x844 ${theme} keeps Local and National accounts reachable in the tab bar`, async (t) => {
    const { browser, page } = await openInvoices(390, 844, { national: true });
    t.after(() => browser.close());
    await page.emulateMedia({ colorScheme: theme });
    const tabs = await page.locator("#invoiceScope .v2-tab").evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect();
        return { height: box.height, left: box.left, right: box.right, inBar: Boolean(node.closest("#appTabsSlot")) };
      }),
    );
    assert.equal(tabs.length, 2);
    for (const tab of tabs) {
      assert.ok(tab.inBar, "a phone moves the scope into the tab bar");
      assert.ok(tab.height >= 44 && tab.left >= 0 && tab.right <= 390, JSON.stringify(tab));
    }
    assert.equal((await measure(page)).pageOverflow, 0);
    await page.locator('#invoiceScope [data-scope="national"]').click();
    assert.equal(await page.locator("[data-invoice]").count(), 6);
  });
