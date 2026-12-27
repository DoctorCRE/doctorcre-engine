import assert from "node:assert/strict";
import test from "node:test";
import type { Route } from "playwright";
import { careDraft } from "../../shared/client-care.ts";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { chromium } from "./browser-harness.ts";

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
  care: (route: Route) => unknown = (route) => route.fulfill({ json: [] }),
  hasTouch = false,
) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch });
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route("**/api/engine/closing-anniversaries", answer);
  await page.route("**/api/engine/closing-anniversaries/next", next);
  await page.route("**/api/engine/closing-anniversaries/care", care);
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

test("Closing anniversaries tiers Today, Tomorrow, week-ahead, and later rows under the When column", async (t) => {
  const rows = [
    { ...closing, deal_id: "d-today", days_until: 0, anniversary_on: "2026-12-08" },
    { ...closing, deal_id: "d-tomorrow", days_until: 1, anniversary_on: "2026-12-09" },
    { ...closing, deal_id: "d-near", days_until: 5, anniversary_on: "2026-12-13" },
    { ...closing, deal_id: "d-later", days_until: 12, anniversary_on: "2026-12-20" },
  ];
  const { panel } = await openLeases(t, 1440, (route) => route.fulfill({ json: rows }));
  const table = panel.getByRole("table");
  await table.waitFor();
  assert.equal(await table.locator("thead th").nth(3).textContent(), "When");
  const tiers = await table.locator("tbody tr td:nth-child(4)").evaluateAll((cells) =>
    cells.map((cell) => ({
      text: cell.textContent?.trim(),
      soon: cell.getAttribute("data-soon"),
      near: cell.hasAttribute("data-near"),
    })),
  );
  assert.deepEqual(tiers, [
    { text: "Today", soon: "today", near: false },
    { text: "Tomorrow", soon: "tomorrow", near: false },
    { text: "In 5 days", soon: null, near: true },
    { text: "In 12 days", soon: null, near: false },
  ]);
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

const recordedName = "Example clinic relocation and expansion to a second practice location";
const careBase = {
  client_id: "client-1",
  client_name: "Example Pediatric Dental and Orthodontics Group of North County",
  closed_on: "2025-03-01",
  partner: "Dell",
  anniversary: null,
  held: null,
};
const careRows = [
  {
    ...careBase,
    deal_id: "deal-recorded",
    deal_name: recordedName,
    move_in: { basis: "recorded", on: "2025-04-01" },
    check_in: { basis: "from_move_in", on: "2025-06-30" },
    prompts: ["punch_list", "check_in", "testimonial", "referral"],
  },
  {
    ...careBase,
    deal_id: "deal-forecast",
    deal_name: "Example forecast suite",
    move_in: { basis: "forecast", on: "2025-07-15" },
    check_in: null,
    prompts: ["move_in_questions"],
  },
  {
    ...careBase,
    deal_id: "deal-held",
    deal_name: "Example held suite",
    move_in: { basis: "recorded", on: "2025-04-01" },
    check_in: { basis: "from_move_in", on: "2025-06-30" },
    held: { reason: "do_not_contact" },
    prompts: [],
  },
  {
    ...careBase,
    deal_id: "deal-quiet",
    deal_name: "Example quiet suite",
    move_in: null,
    check_in: null,
    anniversary: { on: "2026-03-01", years: 1 },
    held: { reason: "quiet_period", until_on: "2026-04-01" },
    prompts: [],
  },
];

for (const width of [320, 390, 1440])
  test(`Client care shows recorded and forecast dates, holds and copyable drafts without sideways scroll at ${width}`, async (t) => {
    const { page, panel } = await openLeases(
      t,
      width,
      (route) => route.fulfill({ json: [] }),
      undefined,
      (route) => route.fulfill({ json: careRows }),
    );
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.origin });
    const care = panel.getByRole("region", { name: "Client care", exact: true });
    await care.waitFor();
    const careText = (await care.textContent()) ?? "";
    assert.match(careText, /Client care\s*4/);
    assert.doesNotMatch(careText, /Drafts to copy|Nothing is sent/);
    const recorded = care.getByRole("article", { name: recordedName });
    assert.match(
      (await recorded.textContent()) ?? "",
      /Moved in April 1, 2025 · Suggested 90-day check-in June 30, 2025/,
    );
    const forecast = care.getByRole("article", { name: "Example forecast suite" });
    const forecastText = (await forecast.textContent()) ?? "";
    assert.match(forecastText, /Target move-in July 15, 2025, not confirmed/);
    assert.doesNotMatch(forecastText, /check-in/i, "a forecast move-in sets no check-in");
    for (const [name, line] of [
      ["Example held suite", "Do not contact. No outreach."],
      ["Example quiet suite", "Quiet until April 1, 2026. No outreach until then."],
    ] as const) {
      const held = care.getByRole("article", { name });
      await held.getByText(line, { exact: true }).waitFor();
      assert.equal(await held.locator("details, button").count(), 0, `${name} offers no outreach`);
    }
    await recorded.getByText("Testimonial request", { exact: true }).click();
    await recorded.getByRole("button", { name: "Copy testimonial request" }).click();
    await recorded.getByRole("button", { name: "Copied" }).waitFor();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(
      copied,
      careDraft("testimonial", {
        deal_name: recordedName,
        partner: "Dell",
        anniversary_years: null,
      }),
    );
    assert.ok(!copied.includes(recordedName), "copied draft never echoes internal deal file name");
    assert.match(copied, /It was a pleasure helping you find your new space\./);
    for (const summary of ["Build-out punch list", "90-day check-in", "Referral request"])
      await recorded.getByText(summary, { exact: true }).click();
    await forecast.getByText("Move-in questions", { exact: true }).click();
    assert.doesNotMatch((await care.textContent()) ?? "", /brokerage/i);
    assert.equal(await panel.locator("[style]").count(), 0, "no inline styles");
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
      "no sideways scroll",
    );
    assert.deepEqual(
      await care
        .locator("article")
        .evaluateAll((articles) => articles.filter((article) => article.scrollWidth > article.clientWidth).length),
      0,
    );
  });

test("Client care that cannot be read says so beside the anniversaries", async (t) => {
  const { panel } = await openLeases(
    t,
    390,
    (route) => route.fulfill({ json: [] }),
    undefined,
    (route) => route.fulfill({ status: 503, json: {} }),
  );
  await panel.getByText("Client care could not be read.", { exact: true }).waitFor();
  assert.equal(await panel.textContent(), "None in the next 30 days.Client care could not be read.");
});

test("Client care refuses outreach offered to a held client", async (t) => {
  const { panel } = await openLeases(
    t,
    390,
    (route) => route.fulfill({ json: [] }),
    undefined,
    (route) => route.fulfill({ json: [{ ...careRows[2], prompts: ["testimonial"] }] }),
  );
  await panel.getByText("Client care could not be read.", { exact: true }).waitFor();
  assert.equal(await panel.getByRole("region", { name: "Client care" }).count(), 0);
});

test("Returning to Closing anniversaries reads care again and drops the old draft and copy note", async (t) => {
  let held = false;
  let careReads = 0;
  const { page, panel } = await openLeases(
    t,
    1440,
    (route) => route.fulfill({ json: [] }),
    undefined,
    (route) => {
      careReads++;
      return route.fulfill({
        json: held ? [{ ...careRows[0], held: { reason: "do_not_contact" }, prompts: [] }] : careRows,
      });
    },
  );
  await page.route("**/api/engine/clients*", (route) =>
    route.fulfill({ json: { items: [], total: 0, next_cursor: null } }),
  );
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.origin });
  const recorded = panel.getByRole("article", { name: recordedName });
  await recorded.getByText("Testimonial request", { exact: true }).click();
  await recorded.getByRole("button", { name: "Copy testimonial request" }).click();
  await recorded.getByRole("button", { name: "Copied" }).waitFor();
  await page.getByRole("button", { name: "Past", exact: true }).click();
  await panel.waitFor({ state: "hidden" });
  held = true;
  await page.getByRole("button", { name: "Closing anniversaries", exact: true }).click();
  await recorded.getByText("Do not contact. No outreach.", { exact: true }).waitFor();
  assert.equal(careReads, 2, "the tab reads care again on return");
  assert.equal(await recorded.locator("details, button").count(), 0, "the held client keeps no draft");
  assert.equal(await panel.getByText("Copied").count(), 0, "the copy note is gone");
});

for (const width of [320, 1440])
  test(`Client care drafts and short record links are finger-sized on a touch screen at ${width}`, async (t) => {
    const rows = [{ ...careRows[0], client_name: "ABC", deal_name: "Suite" }, ...careRows.slice(1)];
    const { page, panel } = await openLeases(
      t,
      width,
      (route) => route.fulfill({ json: [] }),
      undefined,
      (route) => route.fulfill({ json: rows }),
      true,
    );
    const care = panel.getByRole("region", { name: "Client care", exact: true });
    await care.locator("summary").first().waitFor();
    assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true);
    const targets = await care.locator("summary, article > p:first-child a").evaluateAll((nodes) =>
      nodes.map((node) => {
        const { width, height } = node.getBoundingClientRect();
        return { text: node.textContent, width, height };
      }),
    );
    assert.ok(targets.length > 8, JSON.stringify(targets));
    const labels = targets.map((target) => target.text);
    assert.ok(labels.includes("ABC") && labels.includes("Suite"), JSON.stringify(labels));
    for (const target of targets) assert.ok(target.width >= 44 && target.height >= 44, JSON.stringify(target));
  });
