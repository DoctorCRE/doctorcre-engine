import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Page, WebSocketRoute } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";

Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });

export const id = "00000000-0000-4000-8000-000000000001";
export const question = "Which example deals are open?";
export const created_at = "2026-01-01T00:00:00Z";
export const conversation = { id, title: question, created_at };
export const answeredTurn = {
  id: "00000000-0000-4000-8000-000000000002",
  position: 1,
  created_at,
  question,
  state: "answered",
  context: null,
  draft_review: null,
  waiting_reason: null,
  answer: { kind: "answer", text: "One example deal is open.", sources: [], proposal: null },
  confirmation: null,
};
export const otherId = "00000000-0000-4000-8000-000000000021";
export const detailPath = `/api/engine/doc/conversations/${id}`;
export const confirmationPath = `/api/engine/doc/turns/${answeredTurn.id}/confirmation`;
export const deal = { ref: { kind: "deal", id }, label: "Example deal", href: `/deals?deal=${id}` };
export const savedId = "00000000-0000-4000-8000-000000000004";
export const editedChatId = "00000000-0000-4000-8000-000000000032";
export const editedTurnId = "00000000-0000-4000-8000-000000000033";

export async function docChatFixture(
  t: TestContext,
  respond: (request: Request) => Response | Promise<Response>,
  actor = () => "joe",
  {
    settings,
    ...pageOptions
  }: { viewport?: { width: number; height: number }; hasTouch?: boolean; settings?: boolean } = {},
) {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      ...(settings && { WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true" }),
      PARTNER_APP: {
        async fetch(request: Request) {
          const slug = actor();
          if (new URL(request.url).pathname === "/auth/session") {
            return Response.json({ actor: { slug }, csrf_token: `${slug}-test` });
          }
          return respond(request);
        },
      },
    },
  });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let page: Awaited<ReturnType<NonNullable<typeof browser>["newPage"]>> | undefined;
  t.after(async () => {
    try {
      await page?.unrouteAll({ behavior: "ignoreErrors" });
      await browser?.close();
    } finally {
      await server.close();
    }
  });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 390, height: 844 }, ...pageOptions });
  await page.context().routeWebSocket("**/api/engine/live*", () => {});
  return { page, origin: server.origin };
}

export async function docSocket(page: Page, { autoHello = true } = {}) {
  let connection = Promise.withResolvers<WebSocketRoute>();
  let current: WebSocketRoute | undefined;
  let seq = 0;
  let epoch = "demo";
  await page.routeWebSocket("**/api/engine/live*", (socket) => {
    current = socket;
    socket.onClose(() => {
      if (current !== socket) return;
      current = undefined;
      connection = Promise.withResolvers<WebSocketRoute>();
    });
    socket.onMessage((message) => {
      if (message === "ping") socket.send("pong");
    });
    if (autoHello && !new URL(socket.url()).searchParams.has("after")) {
      socket.send(JSON.stringify({ type: "hello", epoch, seq }));
    }
    connection.resolve(socket);
  });
  return {
    async hello() {
      (await connection.promise).send(JSON.stringify({ type: "hello", epoch, seq }));
    },
    async notice(turnId = answeredTurn.id, topic = "doc_turn") {
      (await connection.promise).send(JSON.stringify({ type: "notice", topic, id: turnId, seq: ++seq, version: null }));
    },
    async disconnect() {
      const socket = await connection.promise;
      current = undefined;
      connection = Promise.withResolvers<WebSocketRoute>();
      await socket.close();
    },
    async resume(mode: "replay" | "reset") {
      await expect
        .poll(async () => {
          await page.clock.fastForward(1_500);
          return Boolean(current);
        })
        .toBe(true);
      const socket = await connection.promise;
      assert.ok(new URL(socket.url()).searchParams.has("after"));
      if (mode === "replay") {
        await this.notice();
      } else {
        epoch = "new-epoch";
        seq = 0;
      }
      socket.send(JSON.stringify({ type: mode === "reset" ? "reset" : "hello", epoch, seq }));
    },
  };
}
