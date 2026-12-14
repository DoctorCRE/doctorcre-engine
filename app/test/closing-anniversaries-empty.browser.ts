import assert from "node:assert/strict";
import test from "node:test";
import type { Route } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";

const server = await startWorkerFixture({
  routes: await appAssetSnapshot(),
  demo: true,
  env: {
    APP_ENV: "fixture",
    WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
    PARTNER_APP: { fetch: async () => new Response(null) },
  },
});
test.after(() => server.close());

async function openLeases(
  t: test.TestContext,
  width: number,
  answer: (route: Route) => unknown,
  next: (route: Route) => unknown = (route) => route.fulfill({ json: { next_anniversary_on: null } }),
) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route("**/api/engine/closing-anniversaries", answer);
  await page.route("**/api/engine/closing-anniversaries/next", next);
  await page.goto(`${server.origin}/leases`);
  return { page, panel: page.getByRole("region", { name: "Closing anniversaries", exact: true }) };
}

for (const width of [390, 1280]) {
  test(`Closing anniversaries with none in the next 30 days shows one quiet line under one heading at ${width}`, async (t) => {
    const { page, panel } = await openLeases(t, width, (route) => route.fulfill({ json: [] }));
    const empty = panel.getByText("None in the next 30 days.", { exact: true });
    await empty.waitFor();
    assert.equal(await panel.textContent(), "None in the next 30 days.");
    assert.equal(await empty.evaluate((node) => getComputedStyle(node).textAlign), "center");
    await page.waitForURL(/\/clients\?tab=anniversaries/);
    assert.equal(await page.locator("#clientAnniversaries").getByRole("button").count(), 0, "no Show or Hide button");
    assert.equal(
      await page.getByRole("heading", { level: 1 }).textContent(),
      "Clients",
      "the old address opens the Clients tab",
    );
    const tab = page.getByRole("button", { name: "Closing anniversaries", exact: true });
    assert.equal(await tab.getAttribute("aria-pressed"), "true", "the tab names the view once");
  });

  for (const [known, answer, line] of [
    [
      "known",
      { json: { next_anniversary_on: "2027-03-04" } },
      "None in the next 30 days. The next one is March 4, 2027.",
    ],
    ["unreadable", { status: 503, json: {} }, "None in the next 30 days."],
  ] as const)
    test(`An empty window with the next date ${known} reads plainly at ${width}`, async (t) => {
      const { panel } = await openLeases(
        t,
        width,
        (route) => route.fulfill({ json: [] }),
        (route) => route.fulfill(answer),
      );
      await panel.getByText(line, { exact: true }).waitFor();
      assert.equal(await panel.textContent(), line);
    });

  test(`Closing anniversaries waits on a skeleton, not loading text, at ${width}`, async (t) => {
    const { panel } = await openLeases(t, width, () => {});
    await panel.locator('[aria-busy="true"] .skeleton-line').first().waitFor();
    assert.equal(await panel.textContent(), "", "no loading text");
  });
}

const closing = {
  client_id: "demo-client",
  client_name: "Example Family Dental and Oral Surgery Group",
  deal_id: "demo-deal",
  deal_name: "Example second location lease and expansion",
  closed_on: "2020-12-31",
  anniversary_on: "2026-12-31",
  days_until: 1,
  years: 6,
};

test("Closing anniversaries aligns full dates and year counts across months", async (t) => {
  const rows = [
    closing,
    {
      ...closing,
      deal_id: "second-deal",
      closed_on: "2015-01-01",
      anniversary_on: "2027-01-01",
      days_until: 2,
      years: 12,
    },
  ];
  const { page, panel } = await openLeases(t, 1440, (route) => route.fulfill({ json: rows }));
  const dates = panel.locator("tbody td").filter({ has: page.locator("time") });
  await dates.last().waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => {}));
  const alignment = await dates.evaluateAll((cells) =>
    cells.map((cell) => {
      const time = cell.querySelector("time");
      if (!time) throw Error("No anniversary date");
      const range = document.createRange();
      range.selectNodeContents(time);
      const dateStart = range.getBoundingClientRect().left;
      const text = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let node = text.nextNode(); node; node = text.nextNode()) {
        const number = node.textContent?.match(/\d+/);
        if (!number || time.contains(node)) continue;
        range.setStart(node, number.index ?? 0);
        range.setEnd(node, (number.index ?? 0) + number[0].length);
        return {
          dateStart,
          yearStart: range.getBoundingClientRect().left,
          iso: time.dateTime,
          text: cell.textContent,
        };
      }
      throw Error("No anniversary year count");
    }),
  );
  const [december, january] = alignment;
  assert.ok(december && january);
  assert.equal(december.iso, "2026-12-31");
  assert.equal(december.text, "December 31, 2026 · 6 years");
  assert.equal(january.iso, "2027-01-01");
  assert.equal(january.text, "January 1, 2027 · 12 years");
  assert.ok(Math.abs(december.dateStart - january.dateStart) <= 1, JSON.stringify(alignment));
  assert.ok(Math.abs(december.yearStart - january.yearStart) <= 1, JSON.stringify(alignment));
});

test("Closing anniversaries gives names equal room, underlines them only under the pointer and fits September 28", async (t) => {
  const row = { ...closing, closed_on: "2014-09-28", anniversary_on: "2026-09-28", years: 12 };
  const { page, panel } = await openLeases(t, 1440, (route) => route.fulfill({ json: [row] }));
  const table = panel.getByRole("table");
  await table.waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => {}));
  const sizes = await table.evaluate((node) => {
    const [client, deal] = node.querySelectorAll("tbody a");
    const time = node.querySelector("tbody time");
    const date = time?.closest("td");
    if (!client || !deal || !date || !time) throw Error("No anniversary row");
    const range = document.createRange();
    range.selectNodeContents(time);
    const dateFits = range.getBoundingClientRect().right <= time.getBoundingClientRect().right + 0.5;
    return {
      client: client.getBoundingClientRect().width,
      deal: deal.getBoundingClientRect().width,
      table: node.getBoundingClientRect().width,
      dateFits,
      clipped: date.scrollWidth > date.clientWidth,
    };
  });
  assert.ok(sizes.client / sizes.table > 0.3, JSON.stringify(sizes));
  assert.ok(Math.abs(sizes.client - sizes.deal) <= 1);
  assert.equal(sizes.dateFits, true);
  assert.equal(sizes.clipped, false);
  for (const name of [row.client_name, row.deal_name]) {
    const link = table.getByRole("link", { name });
    assert.equal(await link.getAttribute("title"), name);
    assert.equal(await link.evaluate((a) => getComputedStyle(a).textDecorationLine), "none");
    await link.hover();
    assert.equal(await link.evaluate((a) => getComputedStyle(a).textDecorationLine), "underline");
  }
});

test("On a phone an anniversary gives the date its own line below the deal, outside both full-size links", async (t) => {
  const clientTitle = "Example Pediatric Dental and Orthodontics Group of North County";
  const dealTitle = "Example clinic relocation and expansion to a second practice location";
  const rows = [
    {
      client_id: "client-1",
      client_name: clientTitle,
      deal_id: "deal-1",
      deal_name: dealTitle,
      closed_on: "2020-12-12",
      anniversary_on: "2026-12-12",
      days_until: 4,
      years: 6,
    },
  ];
  const { page, panel } = await openLeases(t, 390, (route) => route.fulfill({ json: rows }));
  const row = panel.locator("tbody tr").first();
  await row.waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => {}));
  const clientLink = row.getByRole("link", { name: clientTitle, exact: true });
  const dealLink = row.getByRole("link", { name: dealTitle, exact: true });
  const [client, deal, date, when] = await Promise.all(
    [clientLink, dealLink, row.locator("td:nth-child(3)"), row.locator("td:nth-child(4)")].map((locator) =>
      locator.boundingBox(),
    ),
  );
  assert.ok(client && deal && date && when);
  for (const box of [client, deal]) assert.ok(box.width >= 44 && box.height >= 44, JSON.stringify(box));
  assert.ok(client.y + client.height <= deal.y + 0.5, "client and deal targets do not overlap");
  assert.ok(date.y >= deal.y + deal.height - 0.5);
  assert.equal(date.x, deal.x);
  assert.equal(date.width, deal.width);
  assert.ok(
    Math.abs(date.x + date.width - (when.x + when.width)) <= 1,
    "the date and how far off share the right edge",
  );
  assert.equal(
    await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest("a")), {
      x: date.x + 4,
      y: date.y + date.height / 2,
    }),
    false,
    "the date is outside both links",
  );
  const bodySize = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue("--font-size-body").trim(),
  );
  for (const link of [clientLink, dealLink]) {
    const { fontSize, underline, lines } = await link.evaluate((a) => {
      const style = getComputedStyle(a);
      const range = document.createRange();
      range.selectNodeContents(a);
      return { fontSize: style.fontSize, underline: style.textDecorationLine, lines: range.getClientRects().length };
    });
    assert.equal(fontSize, bodySize);
    assert.equal(underline, "none", "names read as a list, not running links");
    if (link === clientLink) assert.ok(lines > 1, "the client wraps");
    else assert.equal(await link.evaluate((a) => getComputedStyle(a).whiteSpace), "nowrap");
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

test("Switching from All clients to Closing anniversaries hides the client scope bar", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route("**/api/engine/clients*", (route) =>
    route.fulfill({
      json: {
        items: [
          { id: "client-1", name: "Example Dental", type: "dental", owner: "joe", updated_at: "2026-12-08T18:00:00Z" },
        ],
        total: 1,
        next_cursor: null,
      },
    }),
  );
  await page.route("**/api/engine/closing-anniversaries", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/engine/closing-anniversaries/next", (route) =>
    route.fulfill({ json: { next_anniversary_on: null } }),
  );
  await page.goto(`${server.origin}/clients?all=true`);
  await page.locator("#vendorScopeTitle").waitFor({ state: "visible" });
  await page.getByRole("button", { name: "Closing anniversaries", exact: true }).click();
  await page
    .getByRole("region", { name: "Closing anniversaries", exact: true })
    .getByText("None in the next 30 days.", { exact: true })
    .waitFor();
  assert.equal(
    await page.locator("#vendorScope").isHidden(),
    true,
    "stale scope bar hides when entering Closing anniversaries",
  );
});
