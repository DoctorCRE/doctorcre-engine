import assert from "node:assert/strict";
import test from "node:test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { chromium } from "./browser-harness.ts";

test("developer source-activity panel is omitted from Settings and Status", async (t) => {
  let reads = 0;
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const { pathname } = new URL(request.url);
          if (pathname === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" });
          if (pathname === "/api/engine/job-runs/sources") {
            reads++;
            return Response.json({}, { status: 500 });
          }
          return Response.json({ error: "unavailable" }, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
  await page.addInitScript(() =>
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ walkthroughSeen: { joe: true } })),
  );
  await page.goto(`${server.origin}/status`);
  assert.equal(await page.locator("#sourceHealth").count(), 0);
  await page.goto(`${server.origin}/settings?mode=live`);
  await page.locator("#openOn").getByRole("switch", { name: "Single-key shortcuts" }).waitFor();
  assert.equal(await page.locator("#sourceHealth").count(), 0);
  assert.equal(await page.getByText("Source activity").count(), 0);
  assert.equal(await page.locator("#appReleaseDetails").count(), 0);
  assert.doesNotMatch((await page.locator("#app-status").textContent()) ?? "", /App build/i);
  assert.equal(reads, 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
});
