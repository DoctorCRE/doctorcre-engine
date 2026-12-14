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
const otherDealId = "00000000-0000-4000-8000-000000000406";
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
const followUp = {
  ...base,
  item_id: "00000000-0000-4000-8000-000000000407",
  kind: "workflow",
  title: "Standard lease workflow",
  deal_kind: "lease",
  selector: "standard",
  launches: [{ kind: "deal", workflow: "deal_follow_up" }],
} satisfies DocWorkflow;
const defaultMenu = (query: URLSearchParams) => (query.get("record_kind") === "deal" ? forDeal : general);

async function fixture(
  t: TestContext,
  path: string,
  {
    width = 1440,
    touch = false,
    menu = defaultMenu,
    first,
  }: { width?: number; touch?: boolean; menu?: (query: URLSearchParams) => DocWorkflowList; first?: object } = {},
) {
  const requests: URL[] = [];
  const asks: unknown[] = [];
  let turn = first;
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
              return Response.json(menu(url.searchParams));
            case `/api/engine/deals/${dealId}`:
              return Response.json({ deal_id: dealId, name: "Example Birch Deal" });
            case "/api/engine/doc/records":
              return Response.json({
                records: [
                  { ref: { kind: "deal", id: dealId }, label: "Example Birch Deal", city: null },
                  { ref: { kind: "deal", id: otherDealId }, label: "Example Cedar Deal", city: null },
                ],
              });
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

async function pickDeal(page: Page, name: string, opener = "Choose a deal") {
  await page.getByRole("button", { name: opener }).click();
  await page.getByRole("searchbox", { name: "Find a deal" }).fill("Example");
  await page.getByRole("button", { name: new RegExp(name) }).click();
}

for (const deals of [["Example Cedar Deal"], ["Example Birch Deal", "Example Cedar Deal"]]) {
  test(`A chosen workflow is dropped when ${deals.join(" then ")} has no matching workflow`, async (t) => {
    const { page, composer, asks, workflowReads } = await fixture(t, "", {
      menu: (query) => ({
        workflows: [query.get("record_id") === otherDealId ? { ...followUp, launches: [] } : followUp],
      }),
    });
    await composer.pressSequentially("/standard");
    await page.getByRole("option", { name: "Standard lease workflow" }).click();
    const chip = page.getByRole("button", { name: "Remove Standard lease workflow" });
    await expect(chip).toBeVisible();
    for (const deal of deals) {
      await pickDeal(page, deal);
      await expect(page.getByRole("button", { name: `Remove ${deal}` })).toBeVisible();
      await expect(chip).toHaveCount(deal === "Example Cedar Deal" ? 0 : 1);
    }
    await composer.fill("What should happen next?");
    await page.getByRole("button", { name: "Send" }).click();
    await expect.poll(() => asks.length).toBe(1);
    assert.partialDeepStrictEqual(asks, [{ context: { kind: "deal", id: otherDealId } }]);
    assert.ok(!JSON.stringify(asks).includes("deal_follow_up"));
    assert.equal(workflowReads().at(-1)?.search, `?record_kind=deal&record_id=${otherDealId}`);
  });
}

for (const skill of ["catch_me_up", "clause_comments"]) {
  test(`A ${skill} chat links deal follow-up to a new signed-in chat for the same deal`, async (t) => {
    const followUpChat = `/doc-chats?deal=${dealId}&workflow=deal_follow_up`;
    const { page, composer, asks, workflowReads } = await fixture(t, `&chat=${chat}`, {
      first: {
        id: chat,
        position: 1,
        created_at: "2026-01-01T00:00:00Z",
        question: "Catch me up on the example deal.",
        idempotency_key: chat,
        context: { kind: "deal", id: dealId, skill, ...(skill === "clause_comments" && { comments: [] }) },
        draft_review: null,
        waiting_reason: null,
        confirmation: null,
        state: "answered",
        answer: { kind: "answer", text: "Example summary.", sources: [], proposal: null, follow_ups: [] },
      },
      menu: (query) => ({
        workflows: [
          query.get("skill") === skill
            ? {
                ...followUp,
                launches: [],
                handoffs: [
                  {
                    launch: { kind: "deal", workflow: "deal_follow_up" },
                    reason: "Start this in a new chat for the same deal.",
                    href: followUpChat,
                  },
                ],
              }
            : followUp,
        ],
      }),
    });
    await composer.pressSequentially("/standard");
    await page.getByRole("option", { name: "Review Standard lease workflow" }).click();
    assert.equal(workflowReads()[0]?.search, `?record_kind=deal&record_id=${dealId}&skill=${skill}`);
    const link = page
      .getByRole("complementary", { name: "Approved guidance" })
      .getByRole("link", { name: "Start this in a new chat for the same deal." });
    await expect(link).toHaveAttribute("href", followUpChat);
    await page.goto(new URL(`${followUpChat}&mode=live`, page.url()).href);
    await expect(page.getByRole("link", { name: "Linked deal: Example Birch Deal" })).toBeVisible();
    await composer.fill("What is the next follow-up?");
    await page.getByRole("button", { name: "Send" }).click();
    await expect.poll(() => asks.length).toBe(1);
    assert.partialDeepStrictEqual(asks, [{ context: { kind: "deal", id: dealId, workflow: "deal_follow_up" } }]);
  });
}

test("Removing a picked deal closes its open guidance and its follow-up link", async (t) => {
  const followUpChat = (deal: string | null) => `/doc-chats?deal=${deal}&workflow=deal_follow_up`;
  const { page, composer } = await fixture(t, `&chat=${chat}`, {
    first: {
      id: chat,
      position: 1,
      created_at: "2026-01-01T00:00:00Z",
      question: "Catch me up on the example deal.",
      idempotency_key: chat,
      context: { kind: "deal", id: dealId, skill: "catch_me_up" },
      draft_review: null,
      waiting_reason: null,
      confirmation: null,
      state: "answered",
      answer: { kind: "answer", text: "Example summary.", sources: [], proposal: null, follow_ups: [] },
    },
    menu: (query) => ({
      workflows: [
        {
          ...followUp,
          launches: [],
          handoffs: [
            {
              launch: { kind: "deal", workflow: "deal_follow_up" },
              reason: "Start this in a new chat for the same deal.",
              href: followUpChat(query.get("record_id")),
            },
          ],
        },
      ],
    }),
  });
  await pickDeal(page, "Example Cedar Deal", "Point Doc at a record");
  await composer.pressSequentially("/standard");
  await page.getByRole("option", { name: "Review Standard lease workflow" }).click();
  const review = page.getByRole("complementary", { name: "Approved guidance" });
  await expect(review.getByRole("link", { name: "Start this in a new chat for the same deal." })).toHaveAttribute(
    "href",
    followUpChat(otherDealId),
  );
  await page.getByRole("button", { name: "Remove Example Cedar Deal" }).click();
  await expect(review).toHaveCount(0);
  await composer.fill("/standard");
  await page.getByRole("option", { name: "Review Standard lease workflow" }).click();
  await expect(review.getByRole("link", { name: "Start this in a new chat for the same deal." })).toHaveAttribute(
    "href",
    followUpChat(dealId),
  );
});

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
