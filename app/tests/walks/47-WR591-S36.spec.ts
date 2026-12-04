import { expect } from "@playwright/test";
import { test } from "./privacy.ts";
import { noOverflow, visible } from "./ui.ts";

test("47 WR591.S36", async ({ page }) => {
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/deals");
    const menu = page.locator("#dealView");
    for (const view of ["board", "list", "closed", "lost"]) {
      await visible(menu);
      await menu.selectOption(view);
      expect(await menu.inputValue()).toBe(view);
      const box = await menu.boundingBox();
      expect(Boolean(box && box.x >= 0 && box.x + box.width <= width)).toBe(true);
      await noOverflow(page);
    }
    await menu.selectOption("board");
    const parked = page.locator("#parkedToggle");
    await visible(parked);
    await parked.click();
    expect((await parked.getAttribute("aria-pressed")) === "true").toBe(true);
    await noOverflow(page);
    await page.locator("#dealView").selectOption("list");
    await page.goto("/");
    await page.goBack();
    expect(await page.locator("#dealView").inputValue()).toBe("list");
  }
});
