import assert from "node:assert/strict";
import test from "node:test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { chromium } from "./browser-harness.ts";

test("partner checks source freshness without changing other settings or exposing it on Status", async (t) => {
  let reads = 0;
  const current = { status: "current", last_success_at: "2026-12-01T10:00:00.000Z", oldest_unresolved_at: null };
  const unknown = { status: "unknown", last_success_at: null, oldest_unresolved_at: null };
  const behind = { ...current, status: "behind", last_success_at: "2026-11-30T10:00:00.000Z" };
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const { pathname, searchParams } = new URL(request.url);
          if (pathname === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" });
          if (pathname === "/api/engine/job-runs/sources") {
            assert.equal(request.method, "GET");
            assert.equal(searchParams.get("contract"), "source-health.v2");
            if (++reads === 1) return Response.json({ error: "private error" }, { status: 503 });
            return Response.json({
              checked_at: "2026-12-01T10:05:00.000Z",
              sources: {
                mail: behind,
                calendar: behind,
                doc: unknown,
                calls: unknown,
                nightly: current,
                lead_radar: { ...behind, outcomes: ["failed", "returned_nothing"] },
                territory_radar: current,
                publisher: unknown,
                documents: { ...behind, oldest_unresolved_at: behind.last_success_at },
              },
            });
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
  const host = page.locator("#sourceHealth");
  const check = host.getByRole("button", { name: "Check sources" });
  await check.waitFor();
  assert.equal(reads, 0);
  await check.click();
  await host.getByText(/Couldn.t check/).waitFor();
  assert.doesNotMatch((await host.textContent()) ?? "", /private error/);
  await page.locator("#openOn").getByRole("switch", { name: "Single-key shortcuts" }).waitFor();
  await host.getByRole("button", { name: "Check again" }).click();
  await host.getByText("Outlook calendar · Behind").waitFor();
  await host.getByText("A Lead Radar source failed.").waitFor();
  await host.getByText("A Lead Radar source returned nothing.").waitFor();
  await host.getByText("Outlook mail · Behind").waitFor();
  await host.getByText("Latest mail check · ", { exact: false }).waitFor();
  await host.getByText(/^Wake the capture Mac so Outlook mail catches up/).waitFor();
  assert.match((await host.textContent()) ?? "", /Additional mailboxes · Unknown/);
  assert.match((await host.textContent()) ?? "", /Oldest unresolved/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-session-invalidated")));
  await host.getByText("Outlook calendar · Behind").waitFor({ state: "detached" });
  assert.equal(reads, 2);
});
