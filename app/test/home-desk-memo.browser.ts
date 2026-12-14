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

test("Memo opens one move inline and keeps the selection when returning to Desk", async (t) => {
  const homeReads: string[] = [];
  const page = await openHome(t, 1440, 900, [], [], undefined, undefined, {
    configure: async (page) => {
      page.on("request", (request) => {
        if (new URL(request.url()).pathname.startsWith("/api/engine/home/")) homeReads.push(request.url());
      });
    },
  });
  const desk = page.getByRole("button", { name: "Desk", exact: true });
  const memo = page.getByRole("button", { name: "Memo", exact: true });
  const startingReads = [...homeReads];
  await memo.click();
  const column = page.getByRole("region", { name: "Memo", exact: true });
  await expect(column).toBeVisible();
  await expect(page.getByRole("group", { name: "Filter Your Moves" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Day Ribbon" })).toBeHidden();
  await expect(column.locator('button[aria-expanded="true"]')).toHaveCount(1);
  const move = column.getByRole("button", { name: /Send the sample floor plan/ });
  await move.click();
  await expect(move).toHaveAttribute("aria-expanded", "true");
  await expect(column.locator('button[aria-expanded="true"]')).toHaveCount(1);
  await expect(column.getByRole("heading", { name: "Send the sample floor plan" })).toBeInViewport();
  await expect(column.getByRole("button", { name: "Mark done", exact: true })).toBeVisible();
  await expect(column.getByRole("link", { name: /Site Selection/ })).toBeVisible();
  assert.equal((await column.boundingBox())?.width, 680);
  await desk.click();
  await expect(
    page.getByRole("region", { name: "Selected move" }).getByRole("heading", { name: "Send the sample floor plan" }),
  ).toBeVisible();
  assert.deepEqual(homeReads, startingReads);
});

test("Memo opens the same phone sheet and returns focus to the move", async (t) => {
  const page = await openHome(t, 390, 844, [], []);
  await page.getByRole("button", { name: "Memo", exact: true }).click();
  const memo = page.getByRole("region", { name: "Memo", exact: true });
  const move = memo.getByRole("button", { name: /Send the sample floor plan/ });
  await move.tap();
  const sheet = page.getByRole("dialog", { name: "Send the sample floor plan" });
  await expect(sheet.getByRole("button", { name: "Mark done", exact: true })).toBeInViewport();
  const close = sheet.getByRole("button", { name: "Close", exact: true });
  await close.tap();
  await expect(sheet).toHaveCount(0);
  await expect(move).toBeFocused();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
});
