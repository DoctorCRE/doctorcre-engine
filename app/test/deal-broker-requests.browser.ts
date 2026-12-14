import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";

const deal = "00000000-0000-4000-8000-000000000001";
const reply = "00000000-0000-4000-8000-000000000002";
const file = "00000000-0000-4000-8000-000000000006";
const propertyA = "00000000-0000-4000-8000-000000000003";
const propertyB = "00000000-0000-0000-7000-000000000004";
const broker = "00000000-0000-4000-8000-000000000005";
const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };
const detail = {
  id: deal,
  deal_id: deal,
  name: "Example confidential strategy",
  phase: "research",
  owner: "joe",
  seen: 1,
  next_deal_saves: true,
  email_follow_ups: [],
  correspondence: [
    {
      kind: "email",
      activity_id: reply,
      subject: "Sample delivery reply about the condition and cost of the proposed improvements",
      happened_at: "2026-11-17T21:00:00Z",
    },
  ],
  documents: [{ id: file, name: "ExampleFloorPlanAndIllustrativeDeliverySpecificationsForSuiteA.pdf" }],
  thread: [],
};

function property(id: string, address: string, name: string, email: string) {
  return {
    property: { id, address },
    contact: { kind: "listing_agent", id: broker, name, email },
    open_questions: ["dimensions", "rate"],
    pricing: "unpriced",
    draft: {
      to: email,
      subject: `Questions about ${address}`,
      body: `Could you confirm the dimensions and asking rate for ${address}?`,
    },
  };
}

test("Activity loads broker requests on demand, copies one draft, and asks before using a disputed reply", async (t) => {
  const reads: string[] = [];
  const comparisons: unknown[] = [];
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      ENGINE_ROUTING: { get: async () => "on" },
      PARTNER_APP: {
        async fetch(request: Request) {
          const path = new URL(request.url).pathname;
          if (path === "/auth/session") return Response.json(session);
          if (path === "/api/engine/deals")
            return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [detail] });
          if (path === `/api/engine/deals/${deal}`) return Response.json(detail);
          if (path === `/api/engine/broker-requests/${deal}`) {
            reads.push(request.method);
            return Response.json({
              groups: [
                property(propertyA, "1 Sample A Road", "Example Listing A", "a@example.test"),
                property(propertyB, "2 Sample B Road", "Example Listing B", "b@example.test"),
              ],
            });
          }
          if (path === `/api/engine/broker-requests/${deal}/compare`) {
            comparisons.push(await request.json());
            return Response.json({
              state: "disputed",
              recorded: { quote: "Warm shell", source: { kind: "suite", id: propertyA } },
              incoming: { quote: "cold shell", source: { kind: "reply", id: reply } },
              pricing: null,
            });
          }
          return Response.json({ error: "not_found" }, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  const context = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(`${server.origin}/deals?mode=live&deal=${deal}`);
  await page.getByRole("button", { name: "All activity" }).click();
  assert.deepEqual(reads, []);
  await page.getByText("Broker requests", { exact: true }).click();
  const first = page.getByRole("region", { name: "1 Sample A Road" });
  const second = page.getByRole("region", { name: "2 Sample B Road" });
  await expect(first.getByText("Unpriced", { exact: true })).toBeVisible();
  await expect(second.getByText("Example Listing B", { exact: false })).toBeVisible();
  await first.getByRole("button", { name: "Copy draft" }).click();
  const copy = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(copy, /1 Sample A Road/);
  assert.doesNotMatch(copy, /2 Sample B Road|b@example\.test|confidential/);
  await first.getByText("Compare an answer", { exact: true }).click();
  await first.getByRole("combobox", { name: /Question/ }).selectOption("delivery");
  await first.getByLabel("Incoming source").selectOption(`reply:${reply}`);
  await first.getByRole("textbox", { name: "Quoted answer", exact: true }).fill("cold shell");
  await first.getByRole("button", { name: "Compare answer" }).click();
  await expect(first.getByText("Disputed change", { exact: true })).toBeVisible();
  await expect(first.getByText("Warm shell", { exact: false })).toBeVisible();
  await expect(first.getByText("cold shell", { exact: false }).last()).toBeVisible();
  await expect(first.getByRole("status").filter({ hasText: "Incoming answer selected for this review." })).toHaveCount(
    0,
  );
  await first.getByRole("button", { name: "Use incoming in review" }).click();
  await expect(
    first.getByRole("status").filter({ hasText: "Incoming answer selected for this review." }),
  ).toBeVisible();
  assert.deepEqual(reads, ["GET"]);
  assert.deepEqual(comparisons, [
    { property_id: propertyA, question: "delivery", incoming: { kind: "reply", id: reply, quote: "cold shell" } },
  ]);

  await t.test("the broker panel fits at 320px and uses the page's style policy", async (mobile) => {
    const phone = await browser.newContext({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });
    mobile.after(() => phone.close());
    const page = await phone.newPage();
    const cspErrors: string[] = [];
    page.on("console", (entry) => {
      if (entry.type() === "error" && /Content Security Policy/i.test(entry.text())) cspErrors.push(entry.text());
    });
    const navigation = await page.goto(`${server.origin}/deals?mode=live&deal=${deal}`);
    assert.match(navigation?.headers()["content-security-policy"] ?? "", /style-src 'self'/);
    await page.getByRole("button", { name: "All activity" }).tap();
    await page.getByText("Broker requests", { exact: true }).tap();
    const property = page.getByRole("region", { name: "1 Sample A Road" });
    await property.getByText("Compare an answer", { exact: true }).tap();
    const source = property.getByLabel("Incoming source");
    await source.selectOption(`document:${file}`);
    const layout = await source.evaluate((select) => ({
      pageWidth: document.documentElement.scrollWidth,
      controlRight: Math.ceil(select.getBoundingClientRect().right),
    }));
    assert.deepEqual(
      {
        pageOverflow: Math.max(0, layout.pageWidth - 320),
        controlOverflow: Math.max(0, layout.controlRight - 320),
        cspErrors,
      },
      { pageOverflow: 0, controlOverflow: 0, cspErrors: [] },
    );
  });
});
