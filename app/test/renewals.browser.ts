import assert from "node:assert/strict";
import test from "node:test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { chromium } from "./browser-harness.ts";

const lease = {
  lease_id: "00000000-0000-4000-8000-000000000001",
  lease_version_id: "00000000-0000-4000-8000-000000000002",
  tenant_party_id: "00000000-0000-4000-8000-000000000003",
  tenant_name: "Example Client",
  address: "10 Example Road",
  expiration_on: "2029-07-01",
  notice_on: "2027-03-02",
  days_left: 60,
  renewed_by: null,
};
const linked = {
  ...lease,
  lease_id: "00000000-0000-4000-8000-000000000004",
  notice_on: null,
  renewed_by: { deal_id: "00000000-0000-4000-8000-000000000005", name: "Example Renewal" },
};

test("Clients shows renewal notices, links existing deals and opens a reviewed creation", async (t) => {
  const writes: unknown[] = [];
  let reads = 0;
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      GIT_SHA: "0".repeat(40),
      APP_ENV: "fixture",
      PARTNER_SIGN_IN: "engine",
      ENGINE_ROUTING: { get: async () => "on" },
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const { pathname, searchParams } = new URL(request.url);
          if (pathname === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" });
          if (pathname === "/api/engine/lease-decisions") {
            if (++reads === 1) return Response.json({ error: "unavailable" }, { status: 503 });
            return Response.json(searchParams.has("lease_id") ? [lease] : [lease, linked]);
          }
          if (pathname === "/api/engine/prospects") return Response.json({ count: 0, prospects: [] });
          if (pathname === "/api/engine/deals" && request.method === "POST") {
            writes.push(await request.json());
            return Response.json({ error: "version_conflict" }, { status: 409 });
          }
          return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [] });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.addInitScript(() =>
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ walkthroughSeen: { joe: true } })),
  );
  await page.goto(`${server.origin}/clients?tab=renewals&mode=live`);
  const panel = page.getByRole("region", { name: "Renewals" });
  await panel.getByRole("button", { name: "Retry" }).click();
  await panel.getByText(/Notice due Mar 2, 2027/).waitFor();
  assert.equal(
    await panel.getByRole("link", { name: /Example Renewal/ }).getAttribute("href"),
    `/deals?deal=${linked.renewed_by.deal_id}`,
  );
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  const href = await panel.getByRole("link", { name: /Review renewal/ }).getAttribute("href");
  assert.equal(href, `/deals?renew=${lease.lease_id}&leaseVersion=${lease.lease_version_id}`);
  // Clients canonicalizes its address. A local Deals fixture opts into the synthetic Engine separately.
  await page.goto(`${server.origin}${href}&mode=live`);
  const dialog = page.locator("#addDealDialog");
  await dialog.waitFor();
  assert.equal(await dialog.locator("#prospectDealClient").inputValue(), lease.tenant_name);
  assert.equal(await dialog.locator('[name="renews_lease_id"]').inputValue(), lease.lease_id);
  assert.equal(writes.length, 0);
  await dialog.getByRole("button", { name: "Create deal" }).click();
  await dialog.getByText(/Refresh Renewals/).waitFor();
  assert.equal(writes.length, 1);
  assert.partialDeepStrictEqual(writes[0], {
    kind: "lease",
    reason: "renewal",
    client_id: lease.tenant_party_id,
    renews_lease_id: lease.lease_id,
    seen_lease_version_id: lease.lease_version_id,
  });
});

test("Switching to Clients Renewals from Past or Active clears stale status params from the URL", async (t) => {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      GIT_SHA: "0".repeat(40),
      APP_ENV: "fixture",
      PARTNER_SIGN_IN: "engine",
      ENGINE_ROUTING: { get: async () => "on" },
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const { pathname } = new URL(request.url);
          if (pathname === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" });
          if (pathname === "/api/engine/lease-decisions") return Response.json([lease]);
          return Response.json({ ok: true });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(() =>
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ walkthroughSeen: { joe: true } })),
  );
  await page.goto(`${server.origin}/clients?status=past_client`);
  await page.locator("#directoryTabs [data-tab-renewals]").waitFor();
  await page.locator("#directoryTabs [data-tab-renewals]").click();
  await page.waitForURL((url) => url.pathname === "/clients" && url.searchParams.get("tab") === "renewals");
  const fromPast = new URL(page.url());
  assert.equal(fromPast.search, "?tab=renewals");
  assert.equal(await page.locator("#directoryTabs [data-tab-renewals]").getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator("#vendorScope").isHidden(), true);
  assert.equal(await page.locator("#chipBar .v2-chip").count(), 0);

  await page.locator('#directoryTabs [data-tab-status="active_deal"]').click();
  await page.waitForURL((url) => url.searchParams.get("status") === "active_deal");
  await page.locator("#directoryTabs [data-tab-renewals]").click();
  await page.waitForURL((url) => url.searchParams.get("tab") === "renewals");
  assert.equal(new URL(page.url()).search, "?tab=renewals");
});
