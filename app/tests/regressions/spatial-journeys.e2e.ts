import { expect } from "e2e";
import { spatialTest } from "./spatial.ts";

const test = spatialTest();
const options = { tags: ["regression", "spatial"], requires: ["browser"], retries: 0 };

test("V6 Home shows no bare dash", options, async ({ app, browser }) => {
  await app.open("/");
  await expect(browser.locator(".home-move-row").first()).toBeVisible();
  const dashes = await browser.evaluate(
    () =>
      [...document.querySelectorAll<HTMLElement>("main *")].filter(
        (node) => node.children.length === 0 && /^[—–-]$/.test(node.textContent?.trim() ?? "") && node.offsetParent,
      ).length,
  );
  expect(dashes).toBe(0);
});

test(
  "V6 an Opportunity lead's pane offers Convert to deal on the existing Add deal path",
  options,
  async ({ app, browser }) => {
    await app.open("/leads");
    const lead = browser.locator('[data-stage="opportunity"] [data-open]').first();
    await expect(lead).toBeVisible();
    await lead.tap();
    const turn = browser.locator("#leadPaneActions a").filter({ hasText: "Convert to deal" });
    await expect(turn).toBeVisible();
    const href = new URL((await turn.getAttribute("href")) ?? "", app.baseUrl);
    expect(href.pathname).toBe("/deals");
    expect(href.searchParams.get("convert")).toBe("1");
    expect(href.searchParams.get("prospect")).toMatch(/^[0-9a-f-]{36}$/);
  },
);
