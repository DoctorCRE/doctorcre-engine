import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { Page } from "playwright";
import { chromium } from "./browser-harness.mjs";
import { ownedServer } from "./fixture-probe.ts";
import { directoryFixture, type VendorRoster, vendorRoster } from "./fixtures/vendor-directory.synthetic.mjs";

const banking = "/vendors?category=banker";

async function openVendors(
  t: TestContext,
  roster: VendorRoster,
  {
    path = banking,
    width = 1440,
    height = 900,
    held,
  }: { path?: string; width?: number; height?: number; held?: Promise<void> } = {},
) {
  const server = await ownedServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
  await page.clock.setFixedTime(Date.parse("2026-11-28T15:30:00Z"));
  await page.route("https://**", (r) => r.abort());
  await page.route("**/api/v1/business/**", async (r) => {
    const url = new URL(r.request().url());
    if (held && url.pathname === "/api/v1/business/vendors" && url.searchParams.get("category") === "banker")
      await held;
    return r.fulfill({ json: directoryFixture(url.href, { roster }) });
  });
  await page.route("**/mcp", (r) =>
    r.fulfill({ json: { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "{}" }] } } }),
  );
  await page.goto(`${server.url}${path}`);
  if (!held) await page.locator(".record-row").first().waitFor();
  return page;
}

const lines = (page: Page) =>
  page.locator(".record-item").evaluateAll((rows) =>
    rows.map((row) => {
      const middle = (selector: string) => {
        const box = row.querySelector(selector)?.getBoundingClientRect();
        return box && box.width > 0 ? Math.round(box.top + box.height / 2) : null;
      };
      return {
        height: Math.round(row.getBoundingClientRect().height),
        name: middle(".row-name"),
        owner: middle(".row-owner"),
        type: middle('[data-fact="Type"]'),
        contact: middle(".contact-note"),
      };
    }),
  );

test("on a phone each vendor is two lines: its name, then category, owner and last contact", async (t) => {
  const page = await openVendors(t, vendorRoster(), { width: 390, height: 844 });
  const rows = await lines(page);
  assert.ok(rows.length > 0);
  for (const row of rows) {
    assert.ok(row.height >= 44, `a row is a ${row.height}px touch target`);
    assert.ok(row.type && row.name && row.type > row.name, "the category sits under the name");
    assert.ok(row.owner && Math.abs(row.type - row.owner) < 6, "the owner sits beside the category");
    if (row.contact)
      assert.ok(row.type && Math.abs(row.type - row.contact) < 6, "last contact sits beside the category");
  }
  const clipped = await page
    .locator(".record-row .row-name")
    .evaluateAll((names) =>
      names.filter((name) => name.scrollWidth > name.clientWidth).map((name) => name.textContent),
    );
  assert.deepEqual(clipped, [], "short names show whole beside a Want to meet tag");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
});

test("a vendor never contacted says No contact yet with no day count", async (t) => {
  const roster = vendorRoster({ noQuietContact: true });
  const page = await openVendors(t, roster);
  const quiet = roster.rows.find((row) => row.quiet && row.categories[0]?.slug === "banker");
  assert.ok(quiet);
  const note = page.locator(`#row-${quiet.id}`).locator(".contact-note");
  // The hidden "Last contacted" label is for a screen reader; the row itself reads only the words.
  const shown = await note.evaluate((node) =>
    [...node.childNodes]
      .filter((child) => child.nodeType === Node.TEXT_NODE)
      .map((child) => child.textContent)
      .join(""),
  );
  assert.equal(shown, "No contact yet");
});

test("while a category loads its tab is named, never by its slug", async (t) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const page = await openVendors(t, vendorRoster({ banking: "CPA / Financial" }), { held });
  const tab = page.locator("#directoryTabs .v2-tab", { hasText: "CPA / Financial" });
  await tab.waitFor();
  assert.equal(await tab.getAttribute("aria-pressed"), "true");
  assert.doesNotMatch((await page.locator("#appActionsSlot").textContent()) ?? "", /banker/);
  release();
  await page.locator(".record-row").first().waitFor();
  assert.deepEqual(
    [...new Set(await page.locator('.record-row [data-fact="Type"] .fact-value').allTextContents())],
    ["CPA / Financial"],
  );
});

for (const [width, height] of [
  [1280, 640],
  [1440, 900],
] as const)
  test(`Filter counts each relationship in a category, before and after a vendor opens, at ${width}x${height}`, async (t) => {
    const page = await openVendors(t, vendorRoster(), { width, height });
    const counts = async () => {
      await page.locator("#filterButton").click();
      const items = page.locator("#filterMenu [data-relationship-filter]");
      await items.first().waitFor();
      const text = await items.allTextContents();
      await page.keyboard.press("Escape");
      return text;
    };
    const before = await counts();
    assert.ok(
      before.length > 1 && before.every((item) => /\d+$/.test(item)),
      `each relationship has a count: ${before}`,
    );
    await page.locator(".record-row").first().click();
    await page.getByRole("complementary").locator("#recordTitle").waitFor();
    await page.locator("#recordClose").click();
    await page.locator("#recordPanel").waitFor({ state: "hidden" });
    assert.deepEqual(await counts(), before);
  });

test("a vendor's record follows the screen spec's order and ends with Where", async (t) => {
  const roster = vendorRoster();
  const page = await openVendors(t, roster);
  const vendor = roster.rows.find((row) => row.name === "Demo Partner 11");
  assert.ok(vendor);
  await page.locator(".record-row").filter({ hasText: vendor.name }).click();
  await page.waitForURL((url) => url.searchParams.get("record") === vendor.id);
  await page.locator("#recordActivity").waitFor();
  const headings = await page
    .locator("#recordPanel .record-panel-body > section > h3, #recordPanel .detail-columns h3")
    .allTextContents();
  const order = ["Contacts & offices", "Conversations", "Partnership", "Where"].map((title) => headings.indexOf(title));
  assert.ok(
    order.every((at) => at >= 0),
    `each section is drawn: ${headings.join(", ")}`,
  );
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
    `in the spec's order: ${headings.join(", ")}`,
  );
  assert.equal(headings.at(-2), "Where", "Where is the last vendor section before Recent activity");
  await page.keyboard.press("Escape");
  await page.locator("#recordPanel").waitFor({ state: "hidden" });
  assert.equal(new URL(page.url()).searchParams.has("record"), false);
});
