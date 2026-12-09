import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "./browser-harness.mjs";
import { routeLeads } from "./leads-browser-fixture.mjs";
import { lead, workspace } from "./leads-workspace-fixture.mjs";

const longMarket =
  "Northwest Synthetic County, the Greater Example River Valley Region and the Sample Lakes Metropolitan Service Area";

function shoutedBoard() {
  const board = workspace();
  board.leads = [
    lead(1, { doctor_name: "ACME CARE PARTNERS LLC", market: { id: "long-market", name: longMarket } }),
    lead(2, {
      doctor_name: "O'NEIL FAMILY DENTISTRY OF EXAMPLE, P.C.",
      market: { id: "long-market", name: longMarket },
    }),
    lead(3, { doctor_name: "SAMPLE SMILES DDS", market: { id: "long-market", name: longMarket } }),
    lead(4, { doctor_name: "Example McKay Dental", market: { id: "mobile", name: "Mobile, AL" } }),
  ];
  return board;
}

async function openLeads(t: test.TestContext, width: number) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
  await routeLeads(page, { getBoard: shoutedBoard });
  await page.goto("http://localhost/leads");
  await page.locator("#leadBoard .lead-card").first().waitFor();
  return page;
}

for (const width of [1280, 1440]) {
  test(`Leads reads all-caps names in title case at ${width}`, async (t) => {
    const page = await openLeads(t, width);
    assert.deepEqual(await page.locator("#leadBoard .lead-open").allInnerTexts(), [
      "Acme Care Partners LLC",
      "O'Neil Family Dentistry of Example, P.C.",
      "Sample Smiles DDS",
      "Example McKay Dental",
    ]);
    await page.locator("#leadBoard .lead-open").first().click();
    await page.locator("#detailTitle").filter({ hasText: "Acme Care Partners LLC" }).waitFor();
  });

  test(`A truncated territory chip names its market in the native tip at ${width}`, async (t) => {
    const page = await openLeads(t, width);
    // Page layout decides how wide the strip is, so narrow it here to make the long chip truncate.
    // The strip's resize is reported before the next frame's animation callbacks.
    await page.locator("#marketCounts").evaluate((strip) => {
      strip.style.maxWidth = "20rem";
      return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    });
    const chips = page.locator("#marketCounts [data-market]");
    const long = chips.filter({ hasText: "Northwest Synthetic County" });
    const fits = chips.filter({ hasText: "Mobile, AL" });
    const inside = await long.evaluate((node) => {
      const strip = node.parentElement?.getBoundingClientRect() ?? new DOMRect();
      const box = node.getBoundingClientRect();
      return box.left >= strip.left - 0.5 && box.right <= strip.right + 0.5;
    });
    assert.equal(inside, true, "the chip stays inside the strip");
    assert.equal(await long.locator(".v2-count").textContent(), "3", "the count stays in the chip");
    assert.equal(await long.getAttribute("title"), longMarket);
    assert.equal(await fits.getAttribute("title"), "", "a market that fits has no tip");
    await long.hover();
    assert.equal(
      await long.evaluate((node) => getComputedStyle(node, "::after").content),
      "none",
      "no drawn tip that looks like another chip",
    );
  });
}
