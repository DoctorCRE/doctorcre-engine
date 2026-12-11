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

test("Closing anniversaries gives names equal room and shows the full date", async (t) => {
  const row = {
    client_id: "demo-client",
    client_name: "Example Family Dental and Oral Surgery Group",
    deal_id: "demo-deal",
    deal_name: "Example second location lease and expansion",
    closed_on: "2020-12-18",
    anniversary_on: "2026-12-18",
    days_until: 8,
    years: 6,
  };
  const { panel } = await openLeases(t, 1440, (route) => route.fulfill({ json: [row] }));
  const table = panel.getByRole("table");
  await table.waitFor();
  const sizes = await table.evaluate((node) => {
    const [client, deal, date] = node.querySelectorAll("tbody td");
    return {
      client: client?.clientWidth ?? 0,
      deal: deal?.clientWidth ?? 0,
      table: node.clientWidth,
      clipped: date ? date.scrollWidth > date.clientWidth : true,
    };
  });
  assert.ok(sizes.client / sizes.table > 0.3, JSON.stringify(sizes));
  assert.ok(Math.abs(sizes.client - sizes.deal) <= 1);
  assert.equal(sizes.clipped, false);
  for (const name of [row.client_name, row.deal_name]) {
    assert.equal(await table.getByRole("link", { name }).getAttribute("title"), name);
  }
});

test("On a phone an anniversary's date sits on its own line outside both full-size links", async (t) => {
  const dealTitle = "Example clinic relocation and expansion to a second practice location";
  const rows = [
    {
      client_id: "client-1",
      client_name: "Example Pediatric Dental",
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
  const clientLink = row.getByRole("link", { name: "Example Pediatric Dental", exact: true });
  const dealLink = row.getByRole("link", { name: dealTitle, exact: true });
  const [client, deal, date] = await Promise.all(
    [clientLink, dealLink, row.locator("td:nth-child(3)")].map((locator) => locator.boundingBox()),
  );
  assert.ok(client && deal && date);
  for (const box of [client, deal]) assert.ok(box.width >= 44 && box.height >= 44, JSON.stringify(box));
  assert.ok(client.y + client.height <= deal.y + 0.5, "client and deal targets do not overlap");
  assert.ok(date.y >= deal.y + deal.height + 3.5, "the date has room below the deal link");
  assert.equal(
    await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest("a")), {
      x: date.x + 4,
      y: date.y + date.height / 2,
    }),
    false,
    "the date is outside both links",
  );
  for (const link of [clientLink, dealLink]) {
    const underline = await link.evaluate((a) => getComputedStyle(a).textDecorationLine);
    assert.equal(underline, "underline");
  }
  const titleLines = await dealLink.evaluate((link) => {
    const range = document.createRange();
    range.selectNodeContents(link);
    return range.getClientRects().length;
  });
  assert.equal(titleLines, 2);
  assert.match(await dealLink.evaluate((a) => getComputedStyle(a, "::after").content), /›/u);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});
