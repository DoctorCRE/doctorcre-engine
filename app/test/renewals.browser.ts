import assert from "node:assert/strict";
import test from "node:test";
import type { Locator } from "playwright";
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

const proposal = {
  deal_id: "00000000-0000-4000-8000-000000000011",
  deal_name: "Example Closed Lease",
  client_party_id: "00000000-0000-4000-8000-000000000012",
  client_name: "Example Dental Group",
  document_id: "00000000-0000-4000-8000-000000000013",
  document_name: "Example signed lease.pdf",
  document_kind: "lease",
  extraction_status: "produced",
  read_dates: { executed_on: "2025-01-15", commencement_on: "2025-03-01", expiration_on: "2035-02-28" },
  review_href: "/deals?deal=00000000-0000-4000-8000-000000000011",
};
const noDates = { executed_on: null, commencement_on: null, expiration_on: null };
const proposals = [
  proposal,
  {
    ...proposal,
    deal_id: "00000000-0000-4000-8000-000000000021",
    deal_name: "Example Scanned Lease",
    document_id: "00000000-0000-4000-8000-000000000023",
    extraction_status: "no_text",
    read_dates: noDates,
    review_href: "/deals?deal=00000000-0000-4000-8000-000000000021",
  },
  {
    ...proposal,
    deal_id: "00000000-0000-4000-8000-000000000031",
    deal_name: "Example Unread Amendment For The Second Floor Medical Office Expansion",
    document_name: "Example first amendment to medical office lease with signed exhibits.pdf",
    document_id: "00000000-0000-4000-8000-000000000033",
    document_kind: "amendment",
    extraction_status: "pending",
    read_dates: noDates,
    review_href: "/deals?deal=00000000-0000-4000-8000-000000000031",
  },
  {
    ...proposal,
    deal_id: "00000000-0000-4000-8000-000000000041",
    deal_name: "Example Read Without Dates",
    document_id: "00000000-0000-4000-8000-000000000043",
    read_dates: noDates,
    review_href: "/deals?deal=00000000-0000-4000-8000-000000000041",
  },
];

type Read = () => Response | Promise<Response>;

async function renewalsPage(t: test.TestContext, decisionsRead: Read, proposalRead: Read) {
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
          if (pathname === "/auth/session")
            return Response.json({
              actor: { slug: "joe" },
              csrf_token: "synthetic",
            });
          if (pathname === "/api/engine/lease-decisions") return decisionsRead();
          if (pathname === "/api/engine/lease-date-proposals") return proposalRead();
          return Response.json({ ok: true });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  await page.addInitScript(() =>
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ walkthroughSeen: { joe: true } })),
  );
  await page.goto(`${server.origin}/clients?tab=renewals`);
  return { page, panel: page.getByRole("region", { name: "Renewals" }) };
}

type Page = Awaited<ReturnType<typeof renewalsPage>>["page"];
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
const clippedFiles = (page: Page) =>
  page
    .locator(".lease-dates-table tbody td:nth-child(2)")
    .evaluateAll((cells) =>
      cells.flatMap((cell) =>
        [cell, ...cell.querySelectorAll("*")].some((part) => part.scrollWidth > part.clientWidth)
          ? [cell.textContent]
          : [],
      ),
    );

test("Clients Renewals lists closed deals waiting for lease dates beside an empty 24-month list", async (t) => {
  const { page, panel } = await renewalsPage(
    t,
    () => Response.json([]),
    () =>
      Response.json({
        schema_version: "lease-date-proposals.v1",
        items: proposals,
      }),
  );
  await panel.getByText("No renewal notices or expirations in the next 24 months.").waitFor();
  const closed = panel.getByRole("region", {
    name: "Lease dates from closed deals",
  });
  await closed.getByRole("heading", { name: "Lease dates from closed deals" }).waitFor();
  assert.equal(await closed.getByText(/Filed leases whose dates/).count(), 0);
  const rows = closed.locator("tbody tr");
  assert.deepEqual(await rows.locator("td:nth-child(3)").allInnerTexts(), [
    "Mar 1, 2025 – Feb 28, 2035",
    "Dates needed",
    "Not read yet",
    "Dates needed",
  ]);
  assert.equal(
    await rows.first().getByRole("link", { name: proposal.client_name }).getAttribute("href"),
    `/clients?record=${proposal.client_party_id}`,
  );
  assert.deepEqual(await rows.locator("td:nth-child(2)").allInnerTexts(), [
    ...proposals.map(({ deal_name, document_name }) => `${deal_name}\n${document_name}`),
  ]);
  assert.deepEqual(
    await closed
      .getByRole("link", { name: "Review & confirm" })
      .evaluateAll((links) => links.map((link) => link.getAttribute("href"))),
    proposals.map(({ review_href }) => review_href),
  );
  for (const width of [1440, 1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    assert.equal(await overflow(page), 0, `${width}px overflows`);
    assert.deepEqual(await clippedFiles(page), [], `${width}px clips a deal or file name`);
  }
});

test("Clients Renewals shows the 24-month list while closed-deal lease dates are still loading", async (t) => {
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  const { panel } = await renewalsPage(
    t,
    () => Response.json([lease]),
    async () => {
      await released;
      return Response.json({ schema_version: "lease-date-proposals.v1", items: proposals });
    },
  );
  await panel.getByText(/Notice due Mar 2, 2027/).waitFor();
  assert.equal(await panel.getByText("Checking leases…").count(), 0);
  release();
  await panel.getByRole("region", { name: "Lease dates from closed deals" }).waitFor();
  assert.equal(await panel.getByText(/Notice due Mar 2, 2027/).count(), 1);
});

test("Clients Renewals keeps the 24-month list when closed-deal lease dates are unavailable", async (t) => {
  const { page, panel } = await renewalsPage(
    t,
    () => Response.json([lease]),
    () => Response.json({ error: "not_found" }, { status: 404 }),
  );
  await panel.getByText(/Notice due Mar 2, 2027/).waitFor();
  await panel.getByText("Couldn’t load lease dates from closed deals.").waitFor();
  assert.equal(await panel.getByRole("alert").count(), 0);
  assert.equal(await panel.getByRole("region", { name: "Lease dates from closed deals" }).count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await overflow(page), 0);
});

test("Clients Renewals shows no closed-deal section when no closed deal waits for lease dates", async (t) => {
  const { panel } = await renewalsPage(
    t,
    () => Response.json([lease]),
    () => Response.json({ schema_version: "lease-date-proposals.v1", items: [] }),
  );
  await panel.getByText(/Notice due Mar 2, 2027/).waitFor();
  assert.equal(await panel.getByText(/lease dates from closed deals/i).count(), 0);
});

// The first proposals read waits for release(); every later read answers at once with a newer file.
function staleThenFreshProposals() {
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  let reads = 0;
  const read = async () => {
    const stale = ++reads === 1;
    if (stale) await released;
    const document_name = stale ? "Example superseded lease.pdf" : "Example current amendment.pdf";
    return Response.json({ schema_version: "lease-date-proposals.v1", items: [{ ...proposal, document_name }] });
  };
  return { read, release, reads: () => reads };
}

async function assertStaleProposalsCancelled(
  page: Page,
  panel: Locator,
  proposals: ReturnType<typeof staleThenFreshProposals>,
  reload: () => Promise<unknown>,
) {
  const cancelled = page.waitForEvent("requestfailed", (request) =>
    request.url().includes("/api/engine/lease-date-proposals"),
  );
  await reload();
  await cancelled;
  await panel.getByText("Example current amendment.pdf").waitFor();
  proposals.release();
  assert.equal(proposals.reads(), 2);
  assert.equal(await panel.getByText("Example superseded lease.pdf").count(), 0);
}

test("Clients Renewals Retry replaces a pending closed-deal lease read with a fresh one", async (t) => {
  let decisionReads = 0;
  const proposals = staleThenFreshProposals();
  const { page, panel } = await renewalsPage(
    t,
    () => (++decisionReads === 1 ? Response.json({ error: "unavailable" }, { status: 503 }) : Response.json([lease])),
    proposals.read,
  );
  const retry = panel.getByRole("button", { name: "Retry" });
  await assertStaleProposalsCancelled(page, panel, proposals, () => retry.click());
});

test("Clients Renewals restored from the back-forward cache replaces a pending closed-deal lease read", async (t) => {
  const proposals = staleThenFreshProposals();
  const { page, panel } = await renewalsPage(t, () => Response.json([lease]), proposals.read);
  await panel.getByText(/Notice due Mar 2, 2027/).waitFor();
  await assertStaleProposalsCancelled(page, panel, proposals, () =>
    page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))),
  );
});
