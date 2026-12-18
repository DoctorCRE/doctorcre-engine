import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import type { Page, WebSocketRoute } from "playwright";
import { chromium } from "./browser-harness.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";

function signIn(page: Page) {
  return page.route("**/auth/session", (route) =>
    route.fulfill({
      json: { actor: { slug: "joe" }, csrf_token: "synthetic-doc" },
    }),
  );
}

for (const width of [390, 1280])
  for (const theme of ["dark", "light"]) {
    test(`Doc Chats keeps the focused conversation through a background refresh at ${width}px in ${theme}`, async (t) => {
      const server = await fixtureServer();
      t.after(() => server.close());
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      await signIn(page);
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      const socket = Promise.withResolvers<WebSocketRoute>();
      await page.routeWebSocket("**/api/engine/live*", (route) => {
        route.onMessage((message) => {
          if (message === "ping") route.send("pong");
        });
        route.send(JSON.stringify({ type: "hello", epoch: "fixture", seq: 0 }));
        socket.resolve(route);
      });
      const chat = {
        id: "11111111-1111-4111-8111-111111111110",
        title: "Sample lease chat",
        created_at: "2026-11-15T18:00:00Z",
        state: "working",
      };
      let updated = false;
      await page.route("**/api/engine/doc/conversations**", (route) => {
        const url = new URL(route.request().url());
        if (url.pathname !== "/api/engine/doc/conversations") return route.fallback();
        return route.fulfill({
          json: {
            conversations: [updated ? { ...chat, title: "Updated sample lease chat" } : chat],
            next_before: null,
          },
        });
      });
      await page.goto(`${server.origin}/doc-chats?mode=live`);
      if (width === 390) await page.getByRole("button", { name: "Recent chats" }).click();
      const opener = page.locator("#docChats").getByRole("link", { name: /sample lease chat/i });
      await opener.focus();
      await expect(opener).toBeFocused();
      updated = true;
      (await socket.promise).send(
        JSON.stringify({ type: "notice", epoch: "fixture", seq: 1, topic: "doc_turn", id: chat.id, version: null }),
      );
      await expect(opener).toContainText("Updated sample lease chat");
      await expect(opener).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.getByText("Here is the synthetic answer.")).toBeVisible();
      assert.equal(new URL(page.url()).searchParams.get("chat"), chat.id);
    });
  }

test("Doc Chats labels a held initial conversation-list read as loading", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await signIn(page);
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  await page.route("**/api/engine/doc/conversations", async (route) => {
    await held.promise;
    return route.fallback();
  });
  await page.goto(`${server.origin}/doc-chats?mode=live`);
  await expect(page.getByText("Loading chats…", { exact: true })).toBeVisible();
  held.resolve();
  await expect(page.getByRole("link", { name: /Sample lease chat/ })).toBeVisible();
});
