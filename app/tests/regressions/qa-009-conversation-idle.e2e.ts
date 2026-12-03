import { expect } from "e2e";
import { reproTest } from "./support.mjs";

const test = reproTest();
const first = "Sample lease chat";
const second = "Sample timing chat";

for (const viewport of [
  { width: 1440, height: 960 },
  { width: 390, height: 844 },
]) {
  test(`QA-009 returning from a non-first Doc chat leaves no chat selected at ${viewport.width}px`, {
    tags: ["regression"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser, screen }) => {
    await browser.setViewport(viewport);
    const selected = browser.locator('#docChats a[aria-current="page"]');
    const openChats = async () => {
      if (viewport.width === 390) await screen.getByRole("button", "Recent chats").tap();
    };
    await app.open("/doc-chats?mode=live");
    await expect(selected).toHaveCount(0);
    await openChats();
    await browser.locator('#docChats a[href$="chat=11111111-1111-4111-8111-111111111111"]').tap();
    await expect(browser).toHaveURL("/doc-chats?mode=live&chat=11111111-1111-4111-8111-111111111111");
    await openChats();
    await expect(selected).toContainText(second);
    if (viewport.width === 390) {
      await browser.keyboard.press("Escape");
      await expect(screen.getByRole("button", "Recent chats")).toHaveAttribute("aria-expanded", "false");
    }
    await browser.back();
    await expect(browser).toHaveURL("/doc-chats?mode=live");
    await expect(selected).toHaveCount(0);
    await openChats();
    await browser.locator('#docChats a[href$="chat=11111111-1111-4111-8111-111111111110"]').tap();
    await openChats();
    await expect(selected).toContainText(first);
  });
}
