import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";

const firstDeal = { id: "1", name: "Example Orthodontics", owner: "joe", phase: "pending" };
const deals = [
  firstDeal,
  { id: "2", name: "Example Imaging", owner: "dell", phase: "legal" },
  { id: "3", name: "Example Dental", owner: "joe", phase: "research", operating_state: "parked" },
  { id: "4", name: "Example Eye Care", owner: "dell", phase: null },
  { id: "5", name: "Example National Dental", owner: "joe", phase: "research", workspace_kind: "national_account" },
  { id: "6", name: "Example Surgery", owner: "dell", phase: "invoiced" },
];
const definitionPath = "/api/engine/ontology/definitions/open_deals";
let assets: ReturnType<typeof appAssetSnapshot> | undefined;

async function openBoard(t: TestContext, partner: "joe" | "dell", viewport: { width: number; height: number }) {
  assets ??= appAssetSnapshot();
  const reads: string[] = [];
  const server = await startWorkerFixture({
    assets: await assets,
    env: {
      PARTNER_SIGN_IN: "engine",
      PARTNER_APP: {
        async fetch(request: Request) {
          const path = new URL(request.url).pathname;
          const signedIn = request.headers.get("cookie") === `__Host-doctorcre_session=example-${partner}`;
          if (path === "/auth/session")
            return signedIn
              ? Response.json({ actor: { slug: partner }, csrf_token: "synthetic" })
              : new Response(null, { status: 401 });
          if (path === definitionPath) {
            if (!signedIn) return new Response(null, { status: 401 });
            reads.push(partner);
            return new Response(null, { status: 204 });
          }
          if (path === "/api/engine/deals")
            return Response.json({
              schema_version: "local-deals-board.v2",
              actor: partner,
              deals,
              closed_deals: [],
              lost_deals: [],
            });
          if (path === `/api/engine/deals/${firstDeal.id}`) return Response.json(firstDeal);
          return new Response(null, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport });
  t.after(() => context.close());
  await context.addCookies([
    {
      name: "__Host-doctorcre_session",
      value: `example-${partner}`,
      url: server.origin.replace("http:", "https:"),
      secure: true,
    },
  ]);
  const page = await context.newPage();
  await page.goto(`${server.origin}/deals?mode=live`);
  await page.getByRole("status").filter({ hasText: "2 open deals · 1 parked" }).waitFor();
  return { page, reads };
}

for (const [partner, width, height] of [
  ["joe", 390, 844],
  ["dell", 1440, 900],
] as const) {
  test(`the Deals toolbar shows the count without loading a definition at ${width}px`, async (t) => {
    const { page, reads } = await openBoard(t, partner, { width, height });
    const summary = page.locator("#boardSummary");
    await expect(summary).toContainText("2 open deals · 1 parked");
    await expect(page.getByRole("button", { name: "What counts?" })).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: "Open deals" })).toHaveCount(0);
    assert.deepEqual(reads, []);
  });
}
