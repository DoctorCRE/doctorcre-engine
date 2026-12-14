import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { marketingBrief, marketingPaths, marketingQueue, marketingSyncs } from "../tests/fixtures/marketing-spatial.ts";
import { chromium } from "./browser-harness.mjs";

test("the weekly content plan loads on demand and has 44px touch targets on a phone", async (t) => {
  const planUrl = `${marketingPaths.queue}/plan`;
  const payloads = new Map<string, object>(
    Object.entries({
      "/auth/session": { actor: { slug: "joe" }, csrf_token: "synthetic" },
      [marketingPaths.queue]: marketingQueue,
      [marketingPaths.week]: marketingBrief,
      [marketingPaths.syncs]: marketingSyncs,
      "/api/engine/marketing/accounts": { accounts: [] },
      [planUrl]: {
        week_start: marketingQueue.week_start,
        company_voice_available: true,
        deferred_client_stories: 0,
        drafts: [],
      },
    }),
  );
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(undefined, fileURLToPath(new URL("../", import.meta.url))),
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: { fetch: async () => new Response() },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5000);
  await page.clock.setFixedTime(new Date("2026-12-02T15:00:00Z"));
  await page.addInitScript(() => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ walkthroughSeen: { joe: true } }));
  });
  await page.route("https://**", (route) => route.abort());
  let planReads = 0;
  await page.route("**/*", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === planUrl) planReads++;
    const body = payloads.get(path);
    return body ? route.fulfill({ json: body }) : route.fallback();
  });

  const response = await page.goto(`${server.origin}/marketing?mode=live&view=list`);
  assert.equal(response?.status(), 200);
  const summary = page.locator("summary").filter({ hasText: "Weekly content plan" });
  await summary.waitFor();
  assert.equal(planReads, 0);
  assert.equal(await page.locator("#marketing-panel .marketing-state").count(), 0);
  await summary.tap();
  const voice = page.getByRole("combobox", { name: "Voice" });
  await voice.waitFor();

  const summaryHeight = (await summary.boundingBox())?.height;
  const voiceHeight = (await voice.boundingBox())?.height;
  t.diagnostic(`390px viewport: summary ${summaryHeight}px, voice ${voiceHeight}px`);
  assert.ok(summaryHeight !== undefined && summaryHeight >= 44, "weekly plan summary is at least 44px tall");
  assert.ok(voiceHeight !== undefined && voiceHeight >= 44, "voice select is at least 44px tall");
  assert.equal(planReads, 1);
});
