import assert from "node:assert/strict";
import type { Page } from "playwright";
import { inspectPhoneAccessibility } from "./phone-accessibility.ts";

export async function walkV2Accessibility(page: Page, origin: string, capture: (name: string) => Promise<void>) {
  const results: ({ name: string } & Awaited<ReturnType<typeof inspectPhoneAccessibility>>)[] = [];
  const inspect = async (name: string) => {
    await page.evaluate(() => document.fonts.ready);
    const result = { name, ...(await inspectPhoneAccessibility(page)) };
    if (page.viewportSize()?.width === 390) {
      const failures = (row: Awaited<ReturnType<typeof inspectPhoneAccessibility>>) => ({
        small: [...row.small].sort((a, b) => a.selector.localeCompare(b.selector)),
        covered: [...row.covered].sort((a, b) => a.selector.localeCompare(b.selector)),
      });
      const repeated = await inspectPhoneAccessibility(page);
      const reversed = await inspectPhoneAccessibility(page, page.mainFrame(), true);
      assert.deepEqual(failures(repeated), failures(result), `${name}: repeat inspection preserves results`);
      assert.deepEqual(failures(reversed), failures(result), `${name}: reverse inspection preserves results`);
    }
    await capture(name);
    results.push(result);
  };
  for (const [name, path, ready] of [
    ["Home", "/", "[data-inbox-row]"],
    ["Deals board", "/deals", ".kanban-card .card-open:visible"],
    ["Tours bookmark", "/tours", "#oldToursMoved"],
    ["Vendors Research", "/vendors?all=true", "#recordList > li:not(.list-head)"],
    ["Relationships", "/relationships", "#networkRefresh"],
    ["Leads", "/leads", ":is(.lead-card, .lead-row)"],
  ] satisfies [string, string, string][]) {
    await page.goto(new URL(path, origin).href);
    await page.locator(ready).first().waitFor({ state: "visible", timeout: 10000 });
    if (name === "Vendors Research") {
      const sentinel = page.locator("#scrollSentinel");
      for (let loaded = 0; loaded < 20; loaded++) {
        const count = await sentinel.evaluate((node) => {
          if (node.hasAttribute("hidden")) return null;
          const count = document.querySelectorAll("#recordList > li").length;
          // Automatic pagination can hide the marker while Playwright waits for it to settle.
          node.scrollIntoView({ block: "end", behavior: "instant" });
          return count;
        });
        if (count === null) break;
        await page.waitForFunction(
          (count) =>
            document.querySelector("#scrollSentinel")?.hasAttribute("hidden") ||
            document.querySelectorAll("#recordList > li").length > count,
          count,
        );
      }
      if ((await sentinel.getAttribute("hidden")) === null)
        throw Error("Vendor target discovery incomplete after 20 pages");
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    }
    await inspect(name);
    if (name === "Deals board") {
      await page.locator(".kanban-card .card-open:visible").first().click();
      await page.locator("#detailUpdateForm").waitFor({ state: "visible" });
      await inspect("Deal");
    }
    if (name === "Tours bookmark") {
      await page.goto(new URL("/deals", origin).href);
      await page.locator(".kanban-card .card-open:visible").first().click();
      await page.getByRole("tab", { name: "Client portal", exact: true }).click();
      const planner = page.getByRole("tabpanel", { name: "Client portal", exact: true });
      await planner.getByRole("button", { name: "Plan tour", exact: true }).click();
      await planner.getByLabel("Tour date").waitFor();
      await inspect("Tour planner");
    }
  }
  return results;
}
