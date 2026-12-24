import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { PlaybookStatus } from "../../shared/deal-playbook.ts";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { hasClaudeWriteProof } from "../src/own-claude.ts";
import worker from "../src/worker.ts";
import { chromium } from "./browser-harness.ts";
import { examplePlaybook, exampleWorkflowId, workflowDealId } from "./fixtures/deal-playbook.synthetic.ts";

const playbookPath = "/api/engine/knowledge/workflow-playbook";
const dealPath = `/api/engine/deals/${workflowDealId}`;
const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };
const writesPattern = new RegExp(`${dealPath}/workflow/todos/example_keys/(complete|reopen|skip)$`);

async function openApp(t: TestContext, mobile: boolean) {
  let status: PlaybookStatus = "open";
  let phase: "pending" | "legal" = "pending";
  const writes: { path: string; body: unknown }[] = [];
  const localDeal = () => ({
    id: workflowDealId,
    deal_id: workflowDealId,
    name: "Example pottery studio",
    kind: "lease",
    owner: "joe",
    phase,
    seen: 7,
    client_name: "Example pottery cooperative",
    next_deal_saves: true,
    next_actions: [],
    critical_dates: [],
    email_follow_ups: [],
    checklist: { schema_version: "deal-checklist.v1", template_state: "current", phases: [] },
  });
  const env = {
    APP_ENV: "fixture",
    GIT_SHA: "0".repeat(40),
    PARTNER_SIGN_IN: "engine" as const,
    WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true" as const,
    ENGINE_ROUTING: { get: async () => "on" },
    PARTNER_APP: {
      fetch: async (request: Request) => {
        const { pathname } = new URL(request.url);
        if (pathname === "/auth/session") return Response.json(session);
        if (pathname === playbookPath) return Response.json(examplePlaybook());
        if (pathname === `${dealPath}/workflow-playbook`) return Response.json(examplePlaybook(true, status, phase));
        const action = writesPattern.exec(pathname)?.[1];
        if (request.method === "POST" && (action || pathname === `${dealPath}/changes`)) {
          const headers = new Headers(
            [...request.headers].filter(
              ([name, value]) => name === "origin" || name === "sec-fetch-site" || value === session.csrf_token,
            ),
          );
          assert.equal(hasClaudeWriteProof(new Request(request.url, { headers }), new URL(request.url)), true);
          const { idempotency_key, ...body } = await request.json();
          assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
          writes.push({ path: pathname, body });
          if (action) {
            status = action === "complete" ? "partner_checked" : action === "skip" ? "skipped" : "open";
            return Response.json({ deal_id: workflowDealId, todo_key: "example_keys" });
          }
          phase = "legal";
          return Response.json({ deal_id: workflowDealId, change_id: 8, phase_changed_at: "2026-11-25T17:00:00Z" });
        }
        if (pathname === dealPath) return Response.json(localDeal());
        if (pathname === "/api/engine/deals")
          return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [localDeal()] });
        return Response.json({ error: "not_found" }, { status: 404 });
      },
    },
  };
  const server = await startWorkerFixture({ assets: await appAssetSnapshot(), env });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const theme = mobile ? "light" : "dark";
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 780 } : { width: 1440, height: 800 },
    hasTouch: mobile,
    colorScheme: theme,
  });
  await page.addInitScript((theme) => localStorage.setItem("dealroom-theme", theme), theme);
  await page.route(/\/(mcp|api\/engine\/.*)$/, async (route) => {
    const request = route.request();
    const body = request.postData();
    const headers = new Headers(await request.allHeaders());
    // Intercepted loopback requests omit this browser-supplied header.
    if (request.method() === "POST" && !headers.has("sec-fetch-site")) headers.set("sec-fetch-site", "same-origin");
    const reply = await worker.fetch(
      new Request(request.url(), {
        method: request.method(),
        headers,
        ...(body === null ? {} : { body }),
      }),
      env,
    );
    await route.fulfill({
      status: reply.status,
      headers: Object.fromEntries(reply.headers),
      body: Buffer.from(await reply.arrayBuffer()),
    });
  });
  return { page, origin: server.origin, writes };
}

test("the phone playbook wraps step titles between words", async (t) => {
  const { page, origin } = await openApp(t, true);
  await page.goto(`${origin}/knowledge`);
  await page.getByRole("tab", { name: "Workflow playbook" }).click();
  const label = page
    .getByRole("button", { name: "Count the example keys" })
    .locator(".playbook-step-copy > span")
    .first();
  await label.waitFor();
  const wordFits = await label.evaluate((node) => {
    node.textContent = "Example RECOMMENDATIONS";
    const text = node.firstChild;
    if (!text) throw Error("Missing step title");
    const word = document.createRange();
    word.setStart(text, "Example ".length);
    word.setEnd(text, node.textContent.length);
    const bounds = word.getBoundingClientRect();
    return { fragments: word.getClientRects().length, fits: bounds.right <= node.getBoundingClientRect().right + 1 };
  });
  assert.deepEqual(wordFits, { fragments: 1, fits: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

for (const mobile of [false, true]) {
  test(`Knowledge opens the playbook in ${mobile ? "light on a phone" : "dark on desktop"}`, async (t) => {
    const { page, origin } = await openApp(t, mobile);
    await page.goto(`${origin}/knowledge`);
    const playbookTab = page.getByRole("tab", { name: "Workflow playbook" });
    if (mobile) await playbookTab.click();
    else {
      // Keyboard users reach the inactive tab with the arrow keys.
      await page.getByRole("tab", { name: "Revisions" }).focus();
      await page.keyboard.press("ArrowRight");
      assert.equal(await playbookTab.evaluate((tab) => tab === document.activeElement), true);
    }
    assert.equal(await playbookTab.getAttribute("aria-selected"), "true");
    // The template's choices sit in the Knowledge tab bar.
    await page.locator("#appTabsSlot").getByRole("group", { name: "Deal kind" }).waitFor();
    const board = page.getByRole("region", { name: "Workflow phases" });
    await board.waitFor();
    assert.equal(await board.getByRole("heading", { level: 2 }).count(), 8);
    assert.equal(await page.locator("html").getAttribute("data-theme"), mobile ? "light" : "dark");
    const fit = await page.locator("body").evaluate((body) => ({
      body: [body.scrollWidth, body.scrollHeight],
      viewport: [innerWidth, innerHeight],
    }));
    assert.deepEqual(fit.body, fit.viewport);
    assert.deepEqual(await board.evaluate((node) => node.scrollWidth > node.clientWidth), mobile);
    const filters = page.getByRole("group", { name: "Deal kind" });
    await filters.getByRole("button", { name: "Purchase" }).click();
    assert.equal(await board.getByRole("button", { name: "Count the example keys" }).count(), 0);
    await board.getByRole("button", { name: "Example inspection" }).waitFor();
    await filters.getByRole("button", { name: "Lease" }).click();
    await page.getByLabel("Owner role").selectOption("client");
    await page.getByRole("searchbox", { name: "Search steps" }).fill("spare");
    const row = board.getByRole("button", { name: "Count the example keys" });
    await row.click();
    const inspector = page.getByRole("complementary", { name: "Count the example keys" });
    await inspector.getByText("Find the spare").waitFor();
    await inspector.getByText("Coaching notes").click();
    await inspector.getByText("Label both copies").waitFor();
    await inspector.getByText("Example key log").click();
    assert.equal(
      await inspector.getByRole("link", { name: "Download template" }).getAttribute("href"),
      `${playbookPath}/templates/example_log`,
    );
    await page.keyboard.press("Escape");
    assert.equal(await row.evaluate((node) => document.activeElement === node), true);
    await board.getByRole("button", { name: "After close Client / Leases ending" }).click();
    await page
      .getByRole("complementary", { name: /After close/ })
      .getByRole("button", { name: "Example follow-up call" })
      .waitFor();
  });
}

test("Deal path opens the live board and saves a skip, reopen, completion, and warned move", async (t) => {
  const { page, origin, writes } = await openApp(t, false);
  await page.goto(`${origin}/deals?mode=live&deal=${workflowDealId}`);
  // The Command Center keeps the playbook link with the deal's dates in Edit details.
  await page.getByRole("button", { name: "Edit details" }).click();
  await page
    .getByRole("dialog", { name: "Deal details" })
    .getByRole("link", { name: "Deal workflow playbook" })
    .click();
  await page.getByText("Live Deal Overlay", { exact: true }).waitFor();
  const board = page.getByRole("region", { name: "Workflow phases" });
  await board.getByRole("region", { name: "Prospective Client" }).getByText("Current phase").waitFor();
  await board.getByRole("button", { name: /Example invoice.*Evidence recorded/ }).waitFor();
  const highlighted = board.locator('button[aria-current="step"]');
  await highlighted.filter({ hasText: "Count the example keys" }).waitFor();
  await highlighted.getByText(/Next step/).waitFor();
  await highlighted.click();
  const inspector = page.getByRole("complementary", { name: "Count the example keys" });
  assert.equal(await inspector.getByText("Awaiting partner confirmation.", { exact: true }).count(), 1);
  await inspector.getByRole("button", { name: "Skip", exact: true }).click();
  await inspector.getByLabel("Reason for skipping").fill("Example pickup moved");
  await inspector.getByRole("button", { name: "Save skip" }).click();
  await inspector.getByText("Example pickup moved").waitFor();
  await highlighted.filter({ hasText: "Example site brief" }).waitFor();
  await inspector.getByRole("button", { name: "Reopen" }).click();
  await inspector.getByRole("button", { name: "Mark complete" }).click();
  await board.getByRole("button", { name: /Count the example keys.*Partner checked/ }).waitFor();
  await highlighted.filter({ hasText: "Example site brief" }).waitFor();
  await inspector.getByRole("button", { name: "Reopen" }).click();
  await board.getByRole("button", { name: /Count the example keys.*Open/ }).waitFor();
  assert.deepEqual(
    writes.map(({ path, body }) => [path.split("/").at(-1), body]),
    [
      ["skip", { reason: "Example pickup moved" }],
      ["reopen", {}],
      ["complete", { workflow_id: exampleWorkflowId, version: 3 }],
      ["reopen", {}],
    ],
  );
  await inspector.getByRole("button", { name: "Close inspector" }).click();
  await board.getByRole("button", { name: "Move to Legal", exact: true }).click();
  const move = page.getByRole("complementary", { name: "Move to Legal" });
  await move.getByText("Keys counted").waitFor();
  await move.getByRole("button", { name: "Move to Legal", exact: true }).click();
  await board.getByRole("region", { name: "Legal", exact: true }).getByText("Current phase").waitFor();
  assert.deepEqual(writes.at(-1), {
    path: `${dealPath}/changes`,
    body: {
      seen_change_id: 7,
      phase: { from: "pending", to: "legal" },
    },
  });
});
