import { expect } from "e2e";
import { spatialTest } from "./spatial.ts";

const test = spatialTest();
const options = { tags: ["regression", "spatial"], requires: ["browser"], retries: 0 };

test(
  "V6 each Home tile header opens its Focus Window and no tile shows a bare dash",
  options,
  async ({ app, browser }) => {
    await app.open("/");
    const headers = browser.locator(".home-bento-tile .home-tile-title-btn");
    await expect(headers.first()).toBeVisible();
    const count = await headers.count();
    for (let index = 0; index < count; index += 1) {
      await headers.nth(index).tap();
      await expect(browser.locator(".home-focus-modal").first()).toBeVisible();
      await browser.keyboard.press("Escape");
      await expect(browser.locator(".home-focus-modal")).toHaveCount(0);
    }
    const dashes = await browser.evaluate(
      () =>
        [...document.querySelectorAll<HTMLElement>("main *")].filter(
          (node) => node.children.length === 0 && /^[—–-]$/.test(node.textContent?.trim() ?? "") && node.offsetParent,
        ).length,
    );
    expect(dashes).toBe(0);
  },
);

test(
  "V6 an Opportunity lead's drawer offers Turn into deal on the existing Add deal path",
  options,
  async ({ app, browser }) => {
    await app.open("/leads");
    const lead = browser.locator('[data-stage="opportunity"] [data-open]').first();
    await expect(lead).toBeVisible();
    await lead.tap();
    const turn = browser.locator("#leadDetail .detail-actions a").filter({ hasText: "Turn into deal" });
    await expect(turn).toBeVisible();
    const href = new URL((await turn.getAttribute("href")) ?? "", app.baseUrl);
    expect(href.pathname).toBe("/deals");
    expect(href.searchParams.get("convert")).toBe("1");
    expect(href.searchParams.get("prospect")).toMatch(/^[0-9a-f-]{36}$/);
  },
);
