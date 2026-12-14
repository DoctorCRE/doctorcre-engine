import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { DocWorkflow, DocWorkflowList } from "../../shared/doc.ts";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";

Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });

const id = "00000000-0000-4000-8000-000000000301";
const dealId = "00000000-0000-4000-8000-000000000302";
const turnId = "00000000-0000-4000-8000-000000000303";
const dealName = "Example Juniper Deal";
const created_at = "2026-01-01T00:00:00Z";
const question = "Review the example terms.";
const conversation = { id, title: question, created_at };
const followUp = "When does the option expire?";
const answer = {
  kind: "answer",
  text: [
    "## Example terms",
    "Check the **renewal option** and *notice period* in `Section 2`.",
    "- First term\n- Second term",
    "1. Review the lease\n2. Check the notice",
    "| Item | Value |\n| --- | --- |\n| Term | Example |",
    "[Read the guide](https://example.test/guide) [Open deals](/deals) [Bad](javascript:example()) [Leak](https://example.test/guide?d=1) <script>example()</script>",
  ].join("\n\n"),
  sources: [
    {
      ref: { kind: "deal", id: "00000000-0000-4000-8000-000000000304" },
      label: "Example Notices",
      href: "https://example.test/guide",
    },
  ],
  proposal: null,
  follow_ups: [followUp, "Which notice applies?", "Can you draft a note?"],
};
const turn = {
  id: turnId,
  position: 1,
  created_at,
  question,
  state: "answered",
  idempotency_key: turnId,
  context: null,
  draft_review: null,
  waiting_reason: null,
  answer,
  confirmation: null,
};
const workflow = {
  version: 1,
  kind: "workflow",
  summary: null,
  topics: [],
  deal_kind: null,
  selector: null,
  private: false,
  handoffs: [],
} satisfies Partial<DocWorkflow>;
const workflowList = {
  workflows: [
    {
      ...workflow,
      item_id: id,
      title: "Review deal follow-up",
      launches: [{ kind: "deal", workflow: "deal_follow_up" }],
    },
    {
      ...workflow,
      item_id: turnId,
      title: "Draft requirement email",
      launches: [{ kind: "deal", skill: "requirement_email" }],
    },
  ],
} satisfies DocWorkflowList;

const reviewList = {
  workflows: [
    ...workflowList.workflows,
    {
      ...workflow,
      kind: "playbook",
      item_id: dealId,
      version: 4,
      title: "Check occupancy",
      summary: "Ask for the certificate.",
      launches: [],
    },
    {
      ...workflow,
      item_id: "00000000-0000-4000-8000-000000000305",
      title: "Mailbox response",
      launches: [],
      handoffs: [
        {
          launch: { kind: "email", workflow: "email_reply" },
          reason: "Open the message in Inbox, then ask Doc to review a reply.",
          href: "/inbox",
        },
      ],
    },
  ],
} satisfies DocWorkflowList;

async function fixture(
  t: TestContext,
  path: string,
  {
    phone = false,
    theme = "light",
    guidance = false,
    initialTurn = turn,
  }: { phone?: boolean; theme?: string; guidance?: boolean; initialTurn?: object } = {},
) {
  const requests: string[] = [];
  const asks: unknown[] = [];
  let currentTurn = initialTurn;
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      PARTNER_APP: {
        async fetch(request: Request) {
          const route = new URL(request.url).pathname;
          requests.push(route);
          switch (route) {
            case "/auth/session":
              return Response.json({ actor: { slug: "joe" }, csrf_token: "example-test" });
            case "/api/engine/doc/conversations":
              return Response.json({ conversations: [conversation], next_before: null });
            case `/api/engine/doc/conversations/${id}`:
              return Response.json({ conversation, turns: [currentTurn] });
            case "/api/engine/doc/shares":
              return Response.json({ shares: [] });
            case `/api/engine/doc/shares/${id}`:
              return Response.json({
                read_only: true,
                withheld_turn_count: 0,
                review_token: "a".repeat(64),
                turns: [turn],
              });
            case "/api/engine/doc/link":
              return Response.json({ status: "ready", readiness_code: "doc_ready", backend: null });
            case "/api/engine/doc/workflows":
              return Response.json(guidance ? reviewList : workflowList);
            case "/api/engine/doc/workflows/prerequisites":
              if (request.method !== "GET" || new URL(request.url).searchParams.get("deal_id") !== dealId)
                return new Response(null, { status: 400 });
              return Response.json({
                deal_id: dealId,
                required: [
                  { kind: "document", key: "example_checklist", name: "Example checklist", concept: "example_concept" },
                ],
                email: {
                  key: "example_timeline",
                  name: "Example timeline",
                  variant: ["financing · cash"],
                  recipients: ["client"],
                  copies: ["deal_partner"],
                  event: "agreement_sent",
                },
                questions: ["Confirm Title company."],
              });
            case `/api/engine/deals/${dealId}`:
              return Response.json({ deal_id: dealId, name: dealName });
            case "/api/engine/doc/records":
              return Response.json({ records: [{ ref: { kind: "deal", id: dealId }, label: dealName, city: null }] });
            case `/api/engine/doc/skill-sessions/deal/${dealId}/requirement_email`:
              return Response.json({
                skill: "requirement_email",
                title: "Example skill",
                record: { ref: { kind: "deal", id: dealId }, label: dealName },
                state: "working",
                conversation_id: id,
                completed_at: null,
              });
            case "/api/engine/doc/turns": {
              const ask = await request.json();
              asks.push(ask);
              currentTurn = { ...turn, ...ask, state: "working", answer: null };
              return Response.json({ conversation_id: id, turn: currentTurn }, { status: 202 });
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
    viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile: phone,
    hasTouch: phone,
  });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.origin });
  await page.addInitScript((value) => {
    localStorage.setItem(
      "doctorcre.visual-preferences",
      JSON.stringify({ theme: value, walkthroughSeen: { joe: true } }),
    );
  }, theme);
  await page.routeWebSocket("**/api/engine/live*", (socket) => {
    socket.onMessage((message) => {
      if (message === "ping") socket.send("pong");
    });
    socket.send(JSON.stringify({ type: "hello", epoch: "example", seq: 0 }));
  });
  await page.goto(`${server.origin}/doc-chats?mode=live&${path}`);
  return { page, requests, asks, composer: page.getByRole("textbox", { name: "Question for Doc" }) };
}

test("formatted answers can be found, quoted and copied and follow-ups only fill the question", async (t) => {
  const { page, composer, asks } = await fixture(t, `chat=${id}`);
  const reply = page.locator(".doc-chat__answer");
  await expect(reply.getByRole("heading", { name: "Example terms", level: 2 })).toBeVisible();
  await expect(reply.getByRole("listitem")).toHaveCount(4);
  await expect(reply.locator("em")).toHaveText("notice period");
  await expect(reply.locator("code")).toHaveText("Section 2");
  await expect(reply.getByRole("table").getByRole("cell", { name: "Example" })).toBeVisible();
  await expect(reply.getByRole("link", { name: "Read the guide" })).toHaveAttribute("rel", "noopener noreferrer");
  await expect(reply.getByRole("link", { name: "Open deals" })).toHaveAttribute("href", "/deals");
  await expect(reply.getByRole("link", { name: "Bad" })).toHaveCount(0);
  await expect(reply.getByRole("link", { name: "Leak" })).toHaveCount(0);
  await expect(reply.locator("script")).toHaveCount(0);

  await page.getByRole("button", { name: "Find in chat" }).click();
  await page.getByRole("textbox", { name: "Find in chat" }).fill("the renewal option and");
  await expect(page.getByText("1 of 1", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await reply.locator("strong").evaluate((marked) => {
    const range = document.createRange();
    range.selectNodeContents(marked);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
  });
  await page.getByRole("button", { name: "Ask about this" }).click();
  await expect(composer).toHaveValue(/renewal option/);
  await page.getByRole("button", { name: "Copy answer" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("Check the renewal option");
  const html = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return item && (await item.getType("text/html")).text();
  });
  assert.match(html ?? "", /<h2>Example terms<\/h2>.*<strong>renewal option<\/strong>.*<table>/s);

  const chips = page.getByRole("group", { name: "Suggested follow-ups" });
  await expect(chips.getByRole("button")).toHaveCount(3);
  await chips.getByRole("button", { name: followUp }).click();
  await expect(composer).toHaveValue(followUp);
  await expect(composer).toBeFocused();
  assert.equal(asks.length, 0);
});

test("choosing a tied playbook sends its exact revision with the original email task", async (t) => {
  const context = { kind: "email", id: dealId, workflow: "email_reply" };
  const initialTurn = {
    ...turn,
    context,
    answer: { kind: "clarification", text: "Which playbook should I use?", sources: [], proposal: null },
    playbook_choices: [
      { item_id: id, version: 1, title: "Example intake" },
      { item_id: turnId, version: 3, title: "Example tours" },
    ],
  };
  const { page, asks, composer } = await fixture(t, `chat=${id}`, { initialTurn });
  const picker = page.getByRole("combobox", { name: "Playbook" });
  await expect(picker).toHaveValue("");
  await picker.selectOption({ label: "Example tours (v3)" });
  await expect(composer).toHaveValue("Use the selected playbook.");
  assert.equal(asks.length, 0);
  await composer.fill("Confirm the tour time.");
  await page.getByRole("button", { name: "Send" }).click();
  await expect.poll(() => asks.length).toBe(1);
  assert.partialDeepStrictEqual(asks[0], {
    conversation_id: id,
    question: "Confirm the tour time.",
    context: { ...context, playbook_choice: { item_id: turnId, version: 3 } },
  });
});

test("read-only copies display formatting and omit follow-up controls", async (t) => {
  const { page, composer } = await fixture(t, `share=${id}`);
  await expect(page.getByRole("heading", { name: "Example terms" })).toBeVisible();
  await expect(composer).toHaveCount(0);
  await expect(page.getByRole("button", { name: followUp })).toHaveCount(0);
});

test("Quick actions hand off approved guidance without sending the question or launching the wrong context", async (t) => {
  const { page, composer, requests, asks } = await fixture(t, "", { guidance: true });
  await expect(composer).toBeEnabled();
  await composer.pressSequentially("My note /occupancy");
  await page.getByRole("option", { name: "Review Check occupancy" }).click();
  const review = page.getByRole("complementary", { name: "Approved guidance" });
  await expect(review).toContainText("Ask for the certificate.");
  await expect(review.getByRole("link", { name: "Open in Knowledge" })).toHaveAttribute(
    "href",
    `/knowledge?item=${dealId}&version=4`,
  );
  await expect(composer).toHaveValue("My note ");
  await composer.pressSequentially("/email reply");
  await expect(page.getByRole("option", { name: "Review Mailbox response" })).toBeVisible();
  await composer.press("Enter");
  await expect(review).toContainText("Open the message in Inbox");
  await expect(composer).toHaveValue("My note ");
  await review.getByRole("button", { name: "Close guidance" }).click();
  await expect(review).toHaveCount(0);
  assert.equal(asks.length, 0);
  assert.equal(requests.filter((route) => route.endsWith("/prerequisites")).length, 0);
});

test("Quick actions load once per record, filter and pair with a record before an explicit send", async (t) => {
  const { page, composer, requests, asks } = await fixture(t, "");
  const menu = page.getByRole("listbox", { name: "Quick actions" });
  await expect(composer).toBeEnabled();
  await page.keyboard.press("/");
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue("");
  await composer.pressSequentially("https://example.test 12/7");
  await expect(menu).toHaveCount(0);
  assert.equal(requests.filter((route) => route.endsWith("/workflows")).length, 0);
  await composer.pressSequentially(" /");
  await expect(menu.getByRole("option")).toHaveCount(2);
  await composer.press("ArrowUp");
  await expect(menu.getByRole("option", { name: "Draft requirement email" })).toHaveAttribute("aria-selected", "true");
  await composer.press("ArrowDown");
  await expect(menu.getByRole("option", { name: "Review deal follow-up" })).toHaveAttribute("aria-selected", "true");
  await composer.press("Escape");
  await expect(menu).toHaveCount(0);
  await composer.fill("");
  await composer.pressSequentially("/review");
  await expect(menu.getByRole("option")).toHaveCount(1);
  await composer.press("Tab");
  await expect(page.getByRole("button", { name: "Remove Review deal follow-up" })).toBeVisible();
  await expect(composer).toHaveValue("");
  await composer.pressSequentially("Review /requirement email");
  await expect(menu.getByRole("option")).toHaveCount(1);
  await composer.press("Enter");
  await expect(page.getByRole("button", { name: "Remove Draft requirement email" })).toBeVisible();
  await expect(composer).toHaveValue("Review ");

  await page.getByRole("button", { name: "Choose a deal" }).click();
  await page.getByRole("searchbox", { name: "Find a deal" }).fill("Juniper");
  await page.getByRole("button", { name: new RegExp(dealName) }).click();
  await expect(page.getByRole("button", { name: `Remove ${dealName}` })).toBeVisible();
  const prerequisites = page.getByRole("complementary", { name: "Template prerequisites" });
  await expect(prerequisites).toContainText("Confirm Title company.");
  await expect(prerequisites).toContainText("Example checklist");
  await expect(prerequisites).toContainText("agreement sent");
  await expect(prerequisites).toContainText("Copy deal partner");
  await expect(prerequisites.getByRole("link", { name: "Review deal" })).toHaveAttribute(
    "href",
    `/deals?deal=${dealId}`,
  );
  await composer.fill("Draft requirements for this example site.");
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
  assert.equal(asks.length, 0);
  assert.equal(requests.filter((route) => route.endsWith("/workflows")).length, 2);
  await page.getByRole("button", { name: "Send" }).click();
  await expect.poll(() => asks.length).toBe(1);
  const [submitted] = asks;
  assert.ok(submitted && typeof submitted === "object" && "idempotency_key" in submitted);
  assert.equal(typeof submitted.idempotency_key, "string");
  assert.deepEqual(submitted, {
    idempotency_key: submitted.idempotency_key,
    question: "Draft requirements for this example site.",
    context: { kind: "deal", id: dealId, skill: "requirement_email" },
  });
  await expect(page).toHaveURL(new RegExp(`chat=${id}`));
});

for (const phone of [false, true]) {
  for (const theme of ["light", "dark"]) {
    test(`linked deal is named in the ${phone ? "phone" : "desktop"} composer in ${theme} mode`, async (t) => {
      const path = `deal=${dealId}${theme === "dark" ? "&workflow=deal_follow_up" : ""}`;
      const { page } = await fixture(t, path, { phone, theme });
      const badge = page.getByRole("link", { name: `Linked deal: ${dealName}` });
      await expect(badge).toBeInViewport();
      await expect(badge).toHaveText(dealName);
      await expect(badge).toHaveAttribute("href", `/deals?deal=${dealId}`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(badge).toHaveCSS("min-block-size", phone ? "44px" : "28px");
    });
  }
}
