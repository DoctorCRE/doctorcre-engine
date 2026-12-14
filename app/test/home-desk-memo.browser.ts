import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import { openHome, prepareHomeColumnsArtifact } from "./home-columns-fixture.ts";

prepareHomeColumnsArtifact();

test("Home remembers the view and keeps focus on the switch with arrow keys", async (t) => {
  const page = await openHome(t, 1280, 640);
  const view = page.getByRole("group", { name: "Home view" });
  const desk = view.getByRole("button", { name: "Desk" });
  const memo = view.getByRole("button", { name: "Memo" });
  await expect(desk).toHaveAttribute("aria-pressed", "true");
  await desk.focus();
  await desk.press("ArrowRight");
  await expect(memo).toBeFocused();
  await expect(memo).toHaveAttribute("aria-pressed", "true");
  assert.equal(await page.evaluate(() => localStorage.getItem("doctorcre.home.view")), "memo");
  await page.reload();
  await expect(memo).toHaveAttribute("aria-pressed", "true");
  await memo.press("ArrowLeft");
  await expect(desk).toBeFocused();
  await expect(desk).toHaveAttribute("aria-pressed", "true");
});
