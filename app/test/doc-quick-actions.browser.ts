import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect, type Page } from "@playwright/test";
import type { DocWorkflow, DocWorkflowList } from "../../shared/doc.ts";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";

Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });

const chat = "00000000-0000-4000-8000-000000000401";
const dealId = "00000000-0000-4000-8000-000000000402";
const vendorReason = "Example reason from the Engine: choose a vendor first.";
const base = {
  version: 1,
  kind: "playbook",
  summary: null,
  topics: [],
  deal_kind: null,
  selector: null,
  private: false,
  launches: [],
  handoffs: [],
} satisfies Partial<DocWorkflow>;
const requirement = {
  ...base,
  item_id: "00000000-0000-4000-8000-000000000403",
  title: "Example requirements",
  launches: [{ kind: "deal", skill: "requirement_email" }],
} satisfies DocWorkflow;
const outreach = {
  ...base,
  item_id: "00000000-0000-4000-8000-000000000404",
  title: "Example lead outreach",
  launches: [{ kind: "lead", skill: "lead_outreach" }],
} satisfies DocWorkflow;
const vendor = {
  ...base,
  item_id: "00000000-0000-4000-8000-000000000405",
  title: "Example vendor outreach",
  handoffs: [{ launch: { kind: "vendor", skill: "vendor_outreach" }, reason: vendorReason, href: "/vendors" }],
} satisfies DocWorkflow;
const general = { workflows: [requirement, outreach, vendor] } satisfies DocWorkflowList;
const forDeal = {
  workflows: [requirement, { ...outreach, launches: [] }, { ...vendor, handoffs: [] }],
} satisfies DocWorkflowList;

async function fixture(t: TestContext, path: string, { width = 1440, touch = false } = {}) {
  const requests: URL[] = [];
  const asks: unknown[] = [];
  let turn: object | undefined;
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      PARTNER_APP: {
        async fetch(request: Request) {
          const url = new URL(request.url);
          requests.push(url);
          switch (url.pathname) {
            case "/auth/session":
              return Response.json({ actor: { slug: "joe" }, csrf_token: "example-test" });
            case "/api/engine/doc/conversations":
              return Response.json({ conversations: [], next_before: null });
            case `/api/engine/doc/conversations/${chat}`:
              return Response.json({
                conversation: { id: chat, title: "Example", created_at: "2026-01-01T00:00:00Z" },
                turns: turn ? [turn] : [],
              });
            case "/api/engine/doc/shares":
              return Response.json({ shares: [] });
            case "/api/engine/doc/link":
              return Response.json({ status: "ready", readiness_code: "doc_ready", backend: null });
            case "/api/engine/doc/workflows":
              return Response.json(url.searchParams.get("record_kind") === "deal" ? forDeal : general);
            case `/api/engine/deals/${dealId}`:
              return Response.json({ deal_id: dealId, name: "Example Birch Deal" });
            case "/api/engine/doc/turns": {
              const ask = await request.json();
              asks.push(ask);
              turn = {
                id: chat,
                position: 1,
                created_at: "2026-01-01T00:00:00Z",
                question: "",
                idempotency_key: chat,
                context: null,
                draft_review: null,
                waiting_reason: null,
                confirmation: null,
                ...ask,
                state: "working",
                answer: null,
              };
              return Response.json({ conversation_id: chat, turn }, { status: 202 });
            }
          }
          return new Response(null, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height: 844 },
    isMobile: touch && width < 1000,
    hasTouch: touch,
  });
  await page.addInitScript(() =>
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ walkthroughSeen: { joe: true } })),
  );
  await page.routeWebSocket("**/api/engine/live*", (socket) => {
    socket.onMessage((message) => {
      if (message === "ping") socket.send("pong");
    });
    socket.send(JSON.stringify({ type: "hello", epoch: "example", seq: 0 }));
  });
  await page.goto(`${server.origin}/doc-chats?mode=live${path}`);
  const composer = page.getByRole("textbox", { name: "Question for Doc" });
  await expect(composer).toBeEnabled();
  const workflowReads = () => requests.filter(({ pathname }) => pathname === "/api/engine/doc/workflows");
  return { page, composer, asks, workflowReads };
}

test("Quick actions follow the active deal and offer only the Engine's launches", async (t) => {
  const { page, composer, workflowReads } = await fixture(t, `&deal=${dealId}`);
  await composer.pressSequentially("/");
  const menu = page.getByRole("listbox", { name: "Quick actions" });
  await expect(menu.getByRole("option", { name: "Example requirements" })).toBeVisible();
  const [read] = workflowReads();
  assert.equal(read?.search, `?record_kind=deal&record_id=${dealId}`);
  await expect(menu.getByRole("option", { name: "Example lead outreach", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("option", { name: "Review Example vendor outreach" })).toBeVisible();
  await page.getByRole("option", { name: "Review Example vendor outreach" }).click();
  const review = page.getByRole("complementary", { name: "Approved guidance" });
  await expect(review).toContainText("This guidance has no quick action.");
  await expect(review.getByRole("link", { name: vendorReason })).toHaveCount(0);
});

test("Unavailable actions hand off with the Engine's reason and signed-in screen", async (t) => {
  const { page, composer, asks } = await fixture(t, "");
  await composer.pressSequentially("/vendor");
  await page.getByRole("option", { name: "Review Example vendor outreach" }).click();
  const review = page.getByRole("complementary", { name: "Approved guidance" });
  await expect(review.getByRole("link", { name: vendorReason })).toHaveAttribute("href", "/vendors");
  await expect(review).not.toContainText("Start a new chat");
  assert.equal(asks.length, 0);
});

test("A plain fact lookup shows no quick action or guidance chrome", async (t) => {
  const { page, composer, asks, workflowReads } = await fixture(t, "");
  await composer.fill("What is the lease end date for Example Birch?");
  await page.getByRole("button", { name: "Send" }).click();
  await expect.poll(() => asks.length).toBe(1);
  await expect(page.getByRole("listbox", { name: "Quick actions" })).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "Approved guidance" })).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "Template prerequisites" })).toHaveCount(0);
  assert.equal(workflowReads().length, 0);
});

async function assertTouchSafe(page: Page, width: number) {
  const scope = page.locator(".doc-chat__guidance, .doc-chat__quick-actions");
  assert.equal(await scope.locator("[style]").count(), 0, `${width}px no inline styles`);
  for (const target of await scope.locator("a, button").all()) {
    const box = await target.boundingBox();
    assert.ok(box && box.height >= 44, `${width}px ${await target.textContent()} is ${box?.height}px tall`);
  }
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    false,
    `${width}px no horizontal overflow`,
  );
}

for (const width of [320, 390, 1440]) {
  test(`Quick actions and handoffs fit ${width}px with touch-sized targets`, async (t) => {
    const { page, composer } = await fixture(t, "", { width, touch: true });
    assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true);
    await composer.pressSequentially("/");
    await expect(page.getByRole("listbox", { name: "Quick actions" }).getByRole("option")).toHaveCount(3);
    await assertTouchSafe(page, width);
    await page.getByRole("option", { name: "Review Example vendor outreach" }).click();
    await expect(page.getByRole("link", { name: vendorReason })).toBeVisible();
    await assertTouchSafe(page, width);
  });
}
