import assert from "node:assert/strict";
import { expect, test, type WebSocketRoute } from "@playwright/test";
import { routeLeads } from "../../test/leads-browser-fixture.mjs";
import { lead, workspace } from "../../test/leads-workspace-fixture.mjs";

for (const width of [390, 1440])
  for (const theme of ["light", "dark"]) {
    test(`map preview follows hover and focus at ${width} in ${theme}`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 844 });
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      await routeLeads(page, { getBoard: () => ({ ...workspace(), leads: [lead(1), lead(2)] }) });
      await page.goto("http://localhost/leads");
      await page.getByRole("button", { name: "Show territory", exact: true }).click();
      const marker = page.locator(".market-marker");
      // Leads opens on the full board with nothing pre-selected; hover only previews and never opens the pane.
      const paneLead = () =>
        page.locator("#leadDetail").evaluate((pane: HTMLDialogElement) => {
          if (!pane.open) return null;
          const title = pane.querySelector("#detailTitle");
          if (!title) throw new Error("The open lead pane must have a title");
          return title.textContent;
        });
      await expect.poll(paneLead).toBe(null);
      const shown = await paneLead();
      await marker.hover();
      const preview = page.getByRole("tooltip");
      await expect(preview).toBeVisible();
      await expect(preview).toContainText("2 leads");
      await expect(preview).toContainText("Pensacola, FL");
      await expect(preview).toContainText("Market area only");
      await expect(preview).toContainText("Dr. Example 1");
      await expect(preview).toContainText("Dr. Example 2");
      expect(await paneLead()).toBe(shown);
      await expect(page.locator("#marketFilter")).toHaveValue("");
      const box = await preview.boundingBox();
      assert.ok(box, "preview has a bounding box");
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(await preview.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`preview-${width}-${theme}.png`), animations: "disabled" });
      await page.locator("h1").hover();
      await expect(preview).toBeHidden();
      await marker.focus();
      await expect(preview).toBeVisible();
      const previewId = await preview.getAttribute("id");
      assert.ok(previewId !== null, "the preview has an id");
      await expect(marker).toHaveAttribute("aria-describedby", previewId);
      await page.keyboard.press("Escape");
      await expect(preview).toBeHidden();
      await expect(marker).toBeFocused();
      await page.keyboard.press("Enter");
      const chooser = page.getByRole("region", { name: "Leads in this place", exact: true });
      await expect(chooser).toBeVisible();
      await expect(preview).toBeHidden();
      await chooser.getByRole("button", { name: "Dr. Example 2", exact: true }).click();
      await expect(page.locator("#detailTitle")).toHaveText("Dr. Example 2");
      await page.getByRole("button", { name: "Close lead details", exact: true }).click();
      await expect(chooser.getByRole("button", { name: "Dr. Example 2", exact: true })).toBeFocused();
    });
  }

test("hover preview survives crossing the map and Escape works with focus elsewhere", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await routeLeads(page, { getBoard: () => ({ ...workspace(), leads: [lead(1)] }) });
  await page.goto("http://localhost/leads");
  await page.getByRole("button", { name: "Show territory", exact: true }).click();
  await page.locator("#leadSearch").focus();
  const marker = page.locator(".market-marker");
  await marker.hover();
  const preview = page.getByRole("tooltip");
  await expect(preview).toContainText("1 lead");
  const markerBox = await marker.boundingBox();
  const previewBox = await preview.boundingBox();
  assert.ok(markerBox && previewBox, "marker and preview have bounding boxes");
  await page.mouse.move(markerBox.x + markerBox.width / 2, previewBox.y - 2);
  await expect(preview).toBeVisible();
  await preview.hover();
  await expect(preview).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  await expect(page.locator("#leadSearch")).toBeFocused();
  await marker.hover();
  await expect(preview).toBeVisible();
  await marker.click();
  await expect(page.locator("#detailTitle")).toHaveText("Dr. Example 1");
  await expect(preview).toBeHidden();
  await page.getByRole("button", { name: "Close lead details", exact: true }).click();
  await expect(marker).toBeFocused();
});

test("preview bounds large groups and follows refreshed membership without stale names", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  let board = { ...workspace(), leads: Array.from({ length: 6 }, (_, index) => lead(index + 1)) };
  const connected = Promise.withResolvers<WebSocketRoute>();
  await page.routeWebSocket("**/api/engine/live", connected.resolve);
  await routeLeads(page, { engineSignIn: true, getBoard: () => board });
  await page.goto("http://localhost/leads?mode=live");
  const socket = await connected.promise;
  socket.send(JSON.stringify({ type: "hello", epoch: "fixture", seq: 0 }));
  await page.getByRole("button", { name: "Show territory", exact: true }).click();
  const marker = page.locator(".market-marker");
  await marker.focus();
  const preview = page.getByRole("tooltip");
  await expect(preview).toContainText("6 leads");
  await expect(preview).toContainText("Dr. Example 3");
  await expect(preview).toContainText("+3 more");
  await expect(preview).not.toContainText("Dr. Example 4");
  board = { ...board, leads: [lead(2, { doctor_name: "Dr. Example Updated" })] };
  socket.send(JSON.stringify({ type: "notice", topic: "lead", id: lead(2).id, version: 1, seq: 1 }));
  await expect(preview).toContainText("1 lead");
  await expect(preview).toContainText("Dr. Example Updated");
  await expect(preview).not.toContainText("Dr. Example 1");
  await expect(marker).toBeFocused();
  board = { ...board, leads: [] };
  socket.send(JSON.stringify({ type: "notice", topic: "lead", id: lead(2).id, version: 2, seq: 2 }));
  await expect(preview).toBeHidden();
  await expect(marker).toHaveCount(0);
});
