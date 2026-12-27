import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Locator, Page, Request as PlaywrightRequest } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import worker from "../src/worker.ts";
import { chromium } from "./browser-harness.ts";

const shots = process.env.CLIENT_PORTAL_SHOTS ?? "out/test-artifacts/deal-client-portal";
await mkdir(shots, { recursive: true });
const dealId = "00000000-0000-4000-8000-00000000d170";
const share = "https://share.example.test";
const site = `${share}/example-cedar`;
const grant = `${share}/example-cedar/?grant=00000000-0000-4000-8000-00000000d171`;
const marketId = "00000000-0000-4000-8000-00000000d173";
const closingMarketId = "00000000-0000-4000-8000-00000000d175";
const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };
const clientPortal = "https://client.example.test";
const contactId = "00000000-0000-4000-8000-00000000c171";
const previewGrant = "g".repeat(43);

type PortalOptions = {
  width?: number;
  height?: number;
  theme?: "dark" | "light";
  url?: string | null;
  clientName?: string | null;
  clientCopy?: boolean;
  fixture?: boolean;
  closed?: boolean;
  recordedMarket?: boolean;
  websiteParity?: boolean;
  overview?: boolean;
  collecting?: boolean;
  touch?: boolean;
  shareableProperty?: string;
  lazyReferences?: boolean;
};

const confirmedUpload = "00000000-0000-4000-8000-00000000f301";
const listedUpload = (
  id: string,
  state: string,
  review_note: string | null = null,
  filed_as: string | null = null,
) => ({
  id,
  state,
  created_at: "2026-12-10T15:00:00Z",
  review_note,
  filed_as,
});
const collection = (filed: boolean) => ({
  contacts: [
    { party_id: contactId, name: "Example Contact A" },
    { party_id: "00000000-0000-4000-8000-00000000c172", name: "Example Contact B" },
  ],
  requests: [
    {
      id: "00000000-0000-4000-8000-00000000f201",
      label: "Example signed lease",
      contact: "Example Contact A",
      due_on: null,
      state: "accepted",
      chase: "done",
      review_note: null,
      uploads: [
        listedUpload(confirmedUpload, "accepted", null, filed ? "lease" : null),
        listedUpload("00000000-0000-4000-8000-00000000f302", "needs_reupload", "Example page 2 is missing"),
      ],
    },
    {
      id: "00000000-0000-4000-8000-00000000f202",
      label: "Example signed lease",
      contact: "Example Contact B",
      due_on: null,
      state: "in_review",
      chase: "paused",
      review_note: null,
      uploads: [listedUpload("00000000-0000-4000-8000-00000000f303", "in_review")],
    },
    {
      id: "00000000-0000-4000-8000-00000000f203",
      label: "Example tax return",
      contact: "Example Contact A",
      due_on: "2020-01-02",
      state: "requested",
      chase: "active",
      review_note: null,
      uploads: [],
    },
  ],
});

const originalCopy = "Review <space needs>\n  Space per operatory: 100–120 sq ft per operatory\n";
const updatedCopy = "Review <space needs>\n  Space per operatory: 110–130 sq ft per operatory\n";
const portalLabel = "<script data-fixture>synthetic</script><b>Example item</b>";
const staleMeasure = "Asking rent: 22 USD per sq ft per year";

async function openPortal(
  t: TestContext,
  {
    width = 1440,
    height = 772,
    theme = "dark",
    url = site,
    clientName = "Example Cedar Dental",
    clientCopy = false,
    fixture = false,
    closed = false,
    recordedMarket = true,
    websiteParity = false,
    overview = false,
    collecting = false,
    touch = false,
    shareableProperty,
    lazyReferences = false,
  }: PortalOptions = {},
) {
  const filings: unknown[] = [];
  let referenceFetches = 0;
  let failReferenceFetch = false;
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_APP: { fetch: async () => Response.json(session) },
      ENGINE_ROUTING: { get: async () => "on" },
      CLIENT_PORTAL_ORIGIN: clientPortal,
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: theme,
    hasTouch: touch,
    isMobile: touch,
  });
  await context.addInitScript((theme) => localStorage.setItem("dealroom-theme", theme), theme);
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.origin });
  await context.route(`${share}/**`, (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Example client site</title>" }),
  );

  const page = await context.newPage();
  await page.clock.setFixedTime(new Date("2026-11-25T17:00:00Z"));
  const grants: string[] = [];
  const previews: unknown[] = [];
  const portalPath = `/api/engine/deals/${dealId}/client-portal`;
  const snapshotPath = `/api/engine/deals/${dealId}/playbook-snapshots`;
  const snapshots = new Map<string, { content: string; approved: boolean }>();
  const approvals: string[] = [];
  const channels: string[] = [];
  let currentCopy = originalCopy;
  let workflowAvailable = clientCopy;
  let latestReleased: { snapshot_id: string; released_at: string; released_by: string } | null = null;
  const guidance = {
    item_id: "00000000-0000-4000-8000-00000000d174",
    version: 1,
    title: "Example vacancy",
    amount: "0.2",
    unit: "fraction",
    effective_on: "2026-08-25",
    last_checked_on: "2026-08-25",
    freshness: { stale: true, due_on: "2026-11-23" },
    conditions: [],
    sources: [{ id: "source", locator: "Example vacancy survey", observed_on: "2026-08-24" }],
  };
  const deal = {
    id: dealId,
    deal_id: dealId,
    name: "Example Cedar Dental Relocation",
    client_name: clientName,
    client_id: "00000000-0000-4000-8000-00000000c170",
    phase: closed ? "closed" : "site_selection",
    ...(closed && { outcome: "won", closed_on: "2026-11-18" }),
    owner: "joe",
    seen: 4,
    kind: "lease",
    reason: "relocation",
    market: recordedMarket ? "Example City" : null,
    market_id: recordedMarket ? marketId : null,
    closing_market_id: closed ? closingMarketId : null,
    client_portal_url: url,
    next_deal_saves: true,
    next_actions: [],
    critical_dates: [],
    vendors: [],
    email_follow_ups: [],
    correspondence: [],
    documents: [],
    ...(clientCopy && {
      checklist: {
        schema_version: "deal-checklist.v1",
        template_state: "current",
        workflow: { id: "00000000-0000-4000-8000-00000000d172", version: 1, state: "current" },
        ...(lazyReferences
          ? { has_reference_guidance: true }
          : { reference_guidance: [{ ...guidance, title: "Example metro vacancy" }] }),
        phases: [
          {
            id: "site_selection",
            items: [
              {
                id: "space-needs",
                label: "Review <space needs>",
                status: "not_recorded",
                position: 1,
                guidance: [guidance],
              },
            ],
          },
        ],
      },
    }),
  };
  const parityApprovals: unknown[] = [];
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    CLIENT_WEBSITE_ORIGIN: share,
    CLIENT_PORTAL_ORIGIN: clientPortal,
    ENGINE_ROUTING: { get: async () => "on" },
    PARTNER_APP: {
      async fetch(request: Request) {
        const path = new URL(request.url).pathname;
        if (path === "/auth/session") return Response.json(session);
        if (path === `/api/engine/deals/${dealId}/held-invoices`) return Response.json({ invoices: [], payments: [] });
        if (path === `${portalPath}/sharing/state`)
          return Response.json({
            portal_url: `${clientPortal}/deals/${dealId}`,
            contacts: [
              {
                party_id: contactId,
                name: "Example Contact",
                emails: [{ id: contactId, address: "contact@example.test" }],
                email_id: contactId,
                enrolled: true,
              },
            ],
            releases: [],
            shareable: shareableProperty
              ? [{ kind: "property", subject_id: contactId, label: shareableProperty, due_on: null }]
              : [],
            website_parity_revision: websiteParity ? 2 : null,
          });
        if (collecting && path === `${portalPath}/requests/${confirmedUpload}/filing`) {
          assert.equal(request.headers.get("x-carr-csrf"), session.csrf_token);
          filings.push(await request.json());
          return Response.json({ filed_as: "lease" });
        }
        if (collecting && path === `${portalPath}/requests/list`) return Response.json(collection(filings.length > 0));
        if (collecting && path === `${portalPath}/messages/thread`)
          return Response.json({
            visible_to: ["Example Contact A", "Example Contact B"],
            awaiting_reply: ["Example Contact A", "Example Contact B"],
            messages: [
              {
                author: "Example Contact A",
                author_kind: "client",
                body: "Example yes, sign it",
                sent_at: "2026-12-10T15:00:00Z",
              },
              {
                author: "Example Contact B",
                author_kind: "client",
                body: "Example no, wait for new terms",
                sent_at: "2026-12-10T15:05:00Z",
              },
            ],
          });
        if (path === `${portalPath}/requests/list`)
          return Response.json({
            contacts: [{ party_id: contactId, name: "Example Contact" }],
            requests: websiteParity
              ? [
                  {
                    id: contactId,
                    label: portalLabel,
                    contact: "Example Contact",
                    due_on: null,
                    state: "requested",
                    chase: "active",
                    review_note: null,
                    uploads: [],
                  },
                ]
              : [],
          });
        if (path === `${portalPath}/tours/list`)
          return Response.json({
            contacts: [],
            tours: [],
            reactions: websiteParity
              ? [
                  {
                    address: "1 Example Avenue",
                    property: portalLabel,
                    contact: null,
                    reaction: "love",
                    note: null,
                    tags: [],
                  },
                ]
              : [],
          });
        if (websiteParity && path === `${portalPath}/websites/2`) {
          if (request.method === "POST") {
            assert.equal(request.headers.get("x-carr-csrf"), session.csrf_token);
            parityApprovals.push(await request.json());
            return Response.json({ href: `/w/${contactId}` });
          }
          return Response.json({
            revision: 2,
            properties: [
              {
                property_id: contactId,
                name: portalLabel,
                address: "1 Example Avenue",
                size_sf: 1200,
                rate: null,
                photo_href: null,
              },
            ],
            reactions: [
              {
                property_id: contactId,
                author: null,
                reaction: "love",
                note: "Example saved note",
                tags: [],
              },
            ],
          });
        }
        if (path === `${portalPath}/messages/thread`)
          return Response.json({ visible_to: ["Example Contact"], messages: [] });
        if (request.method === "POST" && path === `${portalPath}/preview`) {
          previews.push(await request.json());
          return Response.json({ grant: previewGrant, exchange: `${clientPortal}/preview/exchange` });
        }
        if (request.method === "POST" && path === `/api/engine/deals/${dealId}/client-website/open`) {
          grants.push(path);
          return Response.json({ url: grant });
        }
        if (clientCopy && path.startsWith(snapshotPath)) {
          const [snapshotId = "", action] = path.slice(snapshotPath.length + 1).split("/");
          if (request.method === "POST") {
            const { idempotency_key } = await request.json();
            assert.match(idempotency_key, /^[0-9a-f-]{36}$/);
            assert.equal(request.headers.get("x-carr-csrf"), session.csrf_token);
            const lastApproved = latestReleased && snapshots.get(latestReleased.snapshot_id);
            if (path === snapshotPath) {
              if (lastApproved?.content === currentCopy)
                return Response.json({ error: "no_material_change" }, { status: 409 });
              const snapshotId = crypto.randomUUID();
              snapshots.set(snapshotId, { content: currentCopy, approved: false });
              return Response.json(
                {
                  snapshot_id: snapshotId,
                  content: currentCopy,
                  since: latestReleased?.released_at ?? null,
                  changes: [{ section: "achievements", added: ["Example toured three suites"], removed: [] }],
                  plan_changed: true,
                },
                { status: 201 },
              );
            }
            const copy = snapshots.get(snapshotId);
            if (copy?.approved && (action === "email-draft" || action === "portal-release")) {
              if (copy.content !== currentCopy) return Response.json({ error: "preview_changed" }, { status: 409 });
              channels.push(action);
              return Response.json(
                action === "email-draft"
                  ? {
                      snapshot_id: snapshotId,
                      subject: "Progress update",
                      body: copy.content,
                    }
                  : { snapshot_id: snapshotId, release_id: "00000000-0000-4000-8000-00000000e001" },
              );
            }
            if (copy && action === "release") {
              approvals.push(snapshotId);
              if (!copy.approved && copy.content !== currentCopy)
                return Response.json({ error: "preview_changed" }, { status: 409 });
              if (!copy.approved) {
                latestReleased = { snapshot_id: snapshotId, released_at: "2026-11-25T17:00:00Z", released_by: "joe" };
                copy.approved = true;
              }
              return Response.json({ snapshot_id: snapshotId });
            }
          }
          const copy = snapshots.get(snapshotId);
          if (request.method === "GET" && copy?.approved)
            return new Response(copy.content, {
              headers: {
                "content-type": "text/plain; charset=utf-8",
                "content-disposition": 'attachment; filename="playbook.txt"',
              },
            });
        }
        if (path === `/api/engine/deals/${dealId}/workflow-references`) {
          referenceFetches++;
          if (failReferenceFetch) return Response.json({ error: "database_unavailable" }, { status: 503 });
          return Response.json({ reference_guidance: [{ ...guidance, title: "Example metro vacancy" }] });
        }
        if (path === `/api/engine/deals/${dealId}`)
          return Response.json({
            ...deal,
            ...(clientCopy && { client_copy: { latest_released: latestReleased } }),
            ...(!workflowAvailable && { checklist: null }),
          });
        if (
          path === `/api/engine/markets/${closed ? closingMarketId : marketId}/knowledge` &&
          new URL(request.url).searchParams.get("deal_id") === dealId
        )
          return Response.json({
            market: { id: closed ? closingMarketId : marketId, name: closed ? "Example Closing City" : "Example City" },
            deal_id: dealId,
            town: { city: "Example sealed town", retired_on: null },
            observations: [],
            rents: [],
            deals: [],
          });
        if (path === `/api/engine/deals/${dealId}/tours`) return Response.json({ tours: [], past_tours: [] });
        if (path === "/api/engine/deals")
          return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [deal] });
        return Response.json({ error: "not_found" }, { status: 404 });
      },
    },
  };
  await page.route(/\/(mcp|api\/engine\/.*)$/, async (route) => {
    const request = route.request();
    const body = request.postData();
    const reply = await worker.fetch(
      new Request(request.url(), {
        method: request.method(),
        headers: await request.allHeaders(),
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
  const mode = fixture ? "fixture" : "live";
  const id = fixture ? "00000000-0000-4000-8000-000000000101" : dealId;
  await page.goto(`${server.origin}/deals?mode=${mode}&deal=${id}`);
  if (overview) {
    await page.getByRole("tab", { name: "Client portal" }).waitFor();
  } else {
    await page.getByRole("tab", { name: "Client portal" }).click();
    await page.getByRole("tabpanel", { name: "Client portal", exact: true }).waitFor();
  }
  return {
    page,
    grants,
    previews,
    approvals,
    channels,
    parityApprovals,
    filings,
    referenceFetches: () => referenceFetches,
    setFailReferenceFetch: (fail: boolean) => {
      failReferenceFetch = fail;
    },
    loseWorkflow: () => {
      workflowAvailable = false;
    },
    changeSource: () => {
      currentCopy = updatedCopy;
    },
  };
}

test("the deal header keeps portal preview in Client portal", async (t) => {
  const { page } = await openPortal(t, { width: 390, overview: true, url: null });
  await expect(page.getByRole("button", { name: /^Preview portal/ })).toHaveCount(0);
  await page.getByRole("tab", { name: "Client portal" }).click();
  await expect(page.getByRole("button", { name: /^View as Example Contact/ })).toBeVisible();
});

for (const width of [1440, 820, 390])
  test(`Property details keeps a native disclosure marker at ${width}px`, async (t) => {
    const { page } = await openPortal(t, { width, touch: width < 1024, shareableProperty: "Example site" });
    const summary = page.locator("summary").filter({ hasText: /^Property details$/ });
    await expect(summary).toHaveCSS("display", "list-item");
    await expect(summary).toHaveCSS("list-style-type", "disclosure-closed");
    const box = await summary.boundingBox();
    if (width < 1024) assert.ok(box && box.height >= 44);
    await summary.press("Enter");
    await expect(summary).toHaveCSS("list-style-type", "disclosure-open");
  });

test("Build presentation is a touch-sized, keyboard-operable disclosure", async (t) => {
  const { page } = await openPortal(t, { width: 390, touch: true });
  const disclosure = page.locator("deal-presentation-draft details");
  const summary = disclosure.locator("summary").filter({ hasText: "Build presentation" });
  await expect(summary).toBeVisible();
  assert.ok(((await summary.boundingBox())?.height ?? 0) >= 44);
  const chevron = summary.locator("svg");
  await expect(chevron).toBeVisible();
  await expect(disclosure).not.toHaveAttribute("open");
  await page.keyboard.press("Tab");
  await summary.focus();
  await expect(summary).toHaveCSS("outline-style", "solid");
  const closedTransform = await chevron.evaluate((node) => getComputedStyle(node).transform);
  await page.keyboard.press("Enter");
  await expect(disclosure).toHaveAttribute("open", "");
  await expect(chevron).not.toHaveCSS("transform", closedTransform);
  await expect(page.getByRole("tablist", { name: "Presentation workspace views" })).toBeVisible();
  await summary.press("Space");
  await expect(disclosure).not.toHaveAttribute("open");
});

test("Build presentation shows the secondary button's hover treatment", async (t) => {
  const { page } = await openPortal(t);
  const summary = page.locator("deal-presentation-draft summary");
  await expect(summary).toBeVisible();
  const rest = await summary.evaluate((node) => getComputedStyle(node).boxShadow);
  await summary.hover();
  await expect(summary).not.toHaveCSS("box-shadow", rest);
});

test("the client website opens unlocked and the portal copies its link and opens a broker preview", async (t) => {
  const { page, grants, previews } = await openPortal(t, { width: 1440, height: 900 });
  const website = page.getByRole("region", { name: "Website for Example Cedar Dental" });
  await website.waitFor();
  const preview = website.getByRole("button", { name: /share\.example\.test\/example-cedar/ });
  assert.ok(((await preview.boundingBox())?.height ?? 0) >= 44, "the site line is a full touch target");
  const [siteTab] = await Promise.all([page.context().waitForEvent("page"), preview.click()]);
  await siteTab.waitForURL(grant);
  await siteTab.close();
  assert.equal(grants.length, 1, "the website open asks the engine for its own one-use grant");
  assert.equal(await website.locator("iframe").count(), 0, "the share site refuses framing, so nothing frames it");

  const portal = page.getByRole("region", { name: "Client portal" });
  const copy = portal.getByRole("button", { name: "Copy client link" });
  const viewAs = portal.getByRole("button", { name: /^View as Example Contact/ });
  await viewAs.waitFor();
  await expect(portal.getByText("Sign in with contact@example.test", { exact: true })).toBeVisible();
  await page.screenshot({ path: `${shots}/portal-ready-1440.png` });
  const before = await viewAs.boundingBox();
  await copy.click();
  await assert.doesNotReject(portal.getByRole("button", { name: "Copied" }).waitFor());
  assert.deepEqual(await viewAs.boundingBox(), before, "Copied leaves View as in place");
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    `${clientPortal}/deals/${dealId}`,
    "the copied link is the portal deep link",
  );
  const context = page.context();
  const exchangeRequest = Promise.withResolvers<PlaywrightRequest>();
  await context.route(`${clientPortal}/preview/exchange**`, (route) => {
    exchangeRequest.resolve(route.request());
    return route.fulfill({ contentType: "text/html", body: "<title>Broker preview</title>" });
  });
  const [tab, exchange] = await Promise.all([context.waitForEvent("page"), exchangeRequest.promise, viewAs.click()]);
  assert.deepEqual(previews, [{ party: contactId }]);
  assert.equal(exchange.method(), "POST");
  assert.equal(exchange.url(), `${clientPortal}/preview/exchange`);
  assert.equal(exchange.postData(), `grant=${previewGrant}`);
  await tab.waitForURL(`${clientPortal}/preview/exchange`);
  assert.ok(!tab.url().includes(previewGrant), "no URL carries the grant");
  await tab.close();

  await page.route("**/client-portal/sharing/state", (route) =>
    route.fulfill({ json: { contacts: [{ party_id: contactId, name: "Example Updated Contact", enrolled: true }] } }),
  );
  await page.getByRole("button", { name: "Refresh deal", exact: true }).click();
  await portal.getByRole("button", { name: /^View as Example Updated Contact/ }).waitFor();
});

test("client portal flags an unshareable link and a past planned tour", async (t) => {
  const { page } = await openPortal(t, { width: 390, height: 844, touch: true });
  await page.clock.setFixedTime(new Date("2026-12-24T05:30:00Z"));
  await page.route("**/client-portal/sharing/state", (route) =>
    route.fulfill({
      json: { portal_url: `${clientPortal}/deals/${dealId}`, contacts: [], releases: [], shareable: [] },
    }),
  );
  await page.route("**/client-portal/tours/list", (route) =>
    route.fulfill({
      json: {
        contacts: [],
        reactions: [],
        tours: [{ id: dealId, planned_on: "2026-12-22", stops: [], revisions: [] }],
      },
    }),
  );
  await page.reload();
  await expect(
    page.getByRole("region", { name: "Client portal" }).getByText("Add a client email before sharing", { exact: true }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Client tours" })
      .getByText("Past date — update or mark completed", { exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: `${shots}/portal-unready-390.png` });
  await page.unroute("**/client-portal/sharing/state");
  const addresses = [
    "long-example-contact-for-client-portal@example.test",
    "another-long-example-contact-for-client-portal@example.test",
  ];
  await page.route("**/client-portal/sharing/state", (route) =>
    route.fulfill({
      json: {
        portal_url: `${clientPortal}/deals/${dealId}`,
        contacts: addresses.map((address, index) => ({
          party_id: `00000000-0000-4000-8000-00000000010${index}`,
          name: `Example Contact ${index + 1}`,
          enrolled: true,
          emails: [{ id: contactId, address }],
          email_id: contactId,
        })),
        releases: [],
        shareable: [],
      },
    }),
  );
  await page.reload();
  const cue = page.getByText(`Sign in with ${addresses.join(", ")}`, { exact: true });
  await expect(cue).toBeVisible();
  assert.ok(await cue.evaluate((node) => node.getBoundingClientRect().right <= innerWidth));
  await page.screenshot({ path: `${shots}/portal-ready-390.png` });
});

test("the portal shows its website as a preview card, Manage beside Shared items, and shared files as picture cards", async (t) => {
  for (const [width, height, theme] of [
    [1440, 772, "dark"],
    [1280, 640, "light"],
    [390, 844, "light"],
  ] as const)
    await t.test(`${width} ${theme}`, async (t) => {
      const { page } = await openPortal(t, { width, height, theme });
      const website = page.getByRole("region", { name: "Website for Example Cedar Dental" });
      const card = website.getByRole("button", {
        name: "Open website share.example.test/example-cedar (opens in a new tab)",
      });
      await expect(card.locator(".deal-client-portal-site-shot")).toBeVisible();
      await expect(card).toContainText("Example Cedar Dental website");
      await expect(page.getByRole("button", { name: /^View as Example Contact/ })).toBeInViewport({ ratio: 1 });
      const views = page.getByRole("group", { name: "Portal management" });
      await expect(views.getByRole("button")).toHaveText(["Manage", "Shared items"]);
      await expect(views.getByRole("button", { name: "Manage" })).toHaveAttribute("aria-pressed", "true");

      await views.getByRole("button", { name: "Shared items" }).click();
      const client = page.getByRole("region", { name: "Shared items" });
      await expect(client.getByText("Nothing shared yet.", { exact: true })).toBeVisible();

      const file = "00000000-0000-4000-8000-00000000f171";
      await page.route("**/client-portal/sharing/state", (route) =>
        route.fulfill({
          json: {
            portal_url: `${clientPortal}/deals/${dealId}`,
            contacts: [],
            releases: [
              { id: "r1", kind: "document_version", subject_id: file },
              { id: "r2", kind: "critical_date", subject_id: "d1" },
            ],
            shareable: [
              { kind: "document_version", subject_id: file, label: "Example floor plan.pdf", due_on: null },
              { kind: "critical_date", subject_id: "d1", label: "Example lease signing", due_on: "2026-12-15" },
              { kind: "next_step", subject_id: "s1", label: "Example private step", due_on: null },
            ],
          },
        }),
      );
      await views.getByRole("button", { name: "Manage" }).click();
      await views.getByRole("button", { name: "Shared items" }).click();
      const files = client.locator('[data-document-list="portal-shared"]');
      await expect(files).toHaveAttribute("data-document-view", "grid");
      await expect(page.getByRole("button", { name: /^View as/ })).toHaveCount(0);
      await expect(files.locator(".deal-doc-thumb[data-kind='pdf']")).toBeVisible();
      await expect(files.getByRole("link", { name: "Example floor plan.pdf" })).toHaveAttribute(
        "href",
        `/api/engine/documents/${file}`,
      );
      await expect(client.getByText("Date: Example lease signing · 2026-12-15")).toBeVisible();
      await expect(client.getByText("Example private step")).toHaveCount(0);
      await page.screenshot({ path: `${shots}/portal-shared-${width}-${theme}.png` });
      await client.getByRole("group", { name: "Show documents as" }).getByRole("button", { name: "List" }).click();
      await expect(files).toHaveAttribute("data-document-view", "list");
      await expect(files.locator(".deal-doc-thumb")).toBeHidden();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    });
});

test("a deal with no client website says so in one line", async (t) => {
  const { page } = await openPortal(t, { url: null });
  const panel = page.getByRole("tabpanel", { name: "Client portal" });
  await panel.getByText("No client website yet.", { exact: true }).waitFor();
  assert.equal(await panel.getByRole("link", { name: "Build client portal" }).count(), 1);
  const shortlist = panel.getByRole("link", { name: "Prepare shortlist" });
  const launch = new URL((await shortlist.getAttribute("href")) ?? "", "https://app.example.test");
  assert.equal(launch.pathname, "/doc-chats");
  assert.equal(launch.searchParams.get("deal"), dealId);
  assert.equal(launch.searchParams.get("skill"), "client_website");
  assert.equal(launch.searchParams.get("mode"), new URL(page.url()).searchParams.get("mode"));
  assert.match(new URLSearchParams(launch.hash.slice(1)).get("question") ?? "", /client-safe website shortlist/);

  assert.equal(await panel.getByRole("button", { name: "Open as client" }).count(), 0);
});

test("a website without a client name uses Client website as its heading", async (t) => {
  const { page } = await openPortal(t, { clientName: null });
  const panel = page.getByRole("tabpanel", { name: "Client portal", exact: true });
  await panel.getByRole("heading", { name: "Client website", exact: true }).waitFor();
});

for (const [width, height] of [
  [1440, 772],
  [1280, 640],
  [500, 900],
] as const) {
  for (const theme of ["dark", "light"] as const) {
    test(`the client website tab fits at ${width} in the ${theme} theme`, async (t) => {
      const { page } = await openPortal(t, { width, height, theme });
      const portal = page.getByRole("region", { name: "Website for Example Cedar Dental" });
      await portal.waitFor();
      const access = page.getByRole("region", { name: "Client portal" });
      await access.getByRole("button", { name: /^View as Example Contact/ }).waitFor();
      for (const control of [
        access.getByRole("button", { name: "Copy client link" }),
        access.getByRole("button", { name: /^View as Example Contact/ }),
        portal.getByRole("button", { name: "share.example.test/example-cedar" }),
      ]) {
        const name = (await control.textContent()) ?? "";
        const bounds = await control.boundingBox();
        assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width, `${name} fits the width`);
        assert.ok(bounds.y + bounds.height <= height, `${name} is on the first screen`);
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const line = portal.locator(".deal-client-portal-preview");
      const preview = await line.boundingBox();
      const room = await line.evaluate((node) => node.parentElement?.clientWidth ?? 0);
      assert.ok(preview && preview.height >= 44, "the site line is a full touch target at every width");
      assert.ok(preview.width >= room - 2 * 12 - 1, "the site line spans its pane at every width");
      await page.screenshot({ path: `${shots}/dh-C6-site-${width}-${theme}.png` });
      if (width === 1440) {
        const empty = await openPortal(t, { width, height, theme, url: null });
        await empty.page.screenshot({ path: `${shots}/dh-C6-none-${width}-${theme}.png` });
      }
    });
  }
}

async function downloadBytes(page: Page, control: Locator) {
  const [file] = await Promise.all([page.waitForEvent("download"), control.click()]);
  assert.equal(file.suggestedFilename(), "playbook.txt");
  return readFile(await file.path());
}

test("a partner downloads the exact client copy after approval and can still download it during a new preview", async (t) => {
  const { page, approvals, changeSource } = await openPortal(t, { clientCopy: true, url: null });
  const copy = page.getByRole("region", { name: "Client copy", exact: true });
  const prepare = copy.getByRole("button", { name: "Prepare" });
  const approve = copy.getByRole("button", { name: "Approve" });
  const download = copy.getByRole("button", { name: "Download" });
  const preview = copy.getByLabel("Client copy preview");

  await prepare.click({ timeout: 4000 });
  await preview.waitFor();
  assert.equal(await preview.textContent(), originalCopy);
  assert.ok(!(await preview.textContent())?.includes(staleMeasure));
  assert.equal(await download.isVisible(), false);
  assert.deepEqual(approvals, []);

  await approve.click();
  const released = await downloadBytes(page, download);
  assert.deepEqual(released, Buffer.from(originalCopy));
  assert.equal(approvals.length, 1);

  changeSource();
  await prepare.click();
  await preview.filter({ hasText: "110–130 sq ft per operatory" }).waitFor();
  assert.equal(await preview.textContent(), updatedCopy);
  assert.deepEqual(await downloadBytes(page, download), released);
  assert.equal(approvals.length, 1, "preparing a new preview does not approve it");
  await page.screenshot({ path: `${shots}/client-copy-replacement-dark.png` });
});

test("a changed client copy shows a fresh preview and asks for approval again", async (t) => {
  const { page, approvals, changeSource } = await openPortal(t, { clientCopy: true, theme: "light", width: 500 });
  const copy = page.getByRole("region", { name: "Client copy", exact: true });
  const prepare = copy.getByRole("button", { name: "Prepare" });
  const approve = copy.getByRole("button", { name: "Approve" });
  const download = copy.getByRole("button", { name: "Download" });
  const preview = copy.getByLabel("Client copy preview");
  await prepare.click({ timeout: 4000 });
  await preview.waitFor();
  assert.equal(await preview.textContent(), originalCopy);

  changeSource();
  await approve.click();
  await copy
    .getByRole("status")
    .filter({ hasText: /changed.*review/i })
    .waitFor();
  await preview.filter({ hasText: "110–130 sq ft per operatory" }).waitFor();
  assert.equal(await preview.textContent(), updatedCopy);
  assert.equal(await download.isVisible(), false);
  assert.equal(approvals.length, 1, "the replacement still needs a partner's approval");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: `${shots}/client-copy-changed-light.png` });

  await approve.click();
  await download.waitFor();
  assert.equal(approvals.length, 2);
  assert.notEqual(approvals[0], approvals[1]);
});

test("a client update shows what changed, refuses a duplicate and confirms email and portal separately", async (t) => {
  const { page, channels, changeSource } = await openPortal(t, { clientCopy: true, url: null });
  const copy = page.getByRole("region", { name: "Client copy", exact: true });
  const status = copy.getByRole("status");
  const prepare = copy.getByRole("button", { name: "Prepare update" });
  const approve = copy.getByRole("button", { name: "Approve", exact: true });
  const email = copy.getByRole("button", { name: "Copy email draft" });
  const share = copy.getByRole("button", { name: "Share in portal", exact: true });
  const confirm = copy.getByRole("button", { name: "Confirm share in portal" });
  const changed = copy.getByRole("group", { name: "What changed since the last update" });

  await prepare.click({ timeout: 4000 });
  await changed.getByText("This is the first update for this client.").waitFor();
  assert.equal(await email.isVisible(), false);
  await approve.click();
  await status.filter({ hasText: "Update approved." }).waitFor();
  assert.deepEqual(channels, [], "approving sends nothing");

  await prepare.click();
  await status.filter({ hasText: "No material changes since the last update." }).waitFor();
  assert.equal(await approve.isVisible(), false);
  assert.equal(await copy.getByLabel("Client copy preview").isVisible(), false);

  await email.click();
  await status.filter({ hasText: "Email draft copied. Nothing was sent." }).waitFor();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    `Subject: Progress update\n\n${originalCopy}`,
  );
  assert.deepEqual(channels, ["email-draft"], "copying the email does not share in the portal");

  await share.click();
  await status.filter({ hasText: "Contacts on this deal will see this update in the portal." }).waitFor();
  await copy.getByRole("button", { name: "Cancel" }).click();
  assert.equal(await confirm.isVisible(), false);
  assert.deepEqual(channels, ["email-draft"], "cancelling shares nothing");
  await share.click();
  await confirm.click();
  await status.filter({ hasText: "Shared in the client portal. No email was sent." }).waitFor();
  assert.deepEqual(channels, ["email-draft", "portal-release"]);
  await page.screenshot({ path: `${shots}/client-update-channels-dark.png` });

  changeSource();
  await email.click();
  await status.filter({ hasText: "This update no longer matches the deal." }).waitFor();
  await share.click();
  await confirm.click();
  await status.filter({ hasText: "This update no longer matches the deal." }).waitFor();
  assert.deepEqual(channels, ["email-draft", "portal-release"], "a stale update reaches no channel");

  await prepare.click();
  const completed = changed.getByRole("list", { name: "Completed" });
  await completed.getByText("New: Example toured three suites").waitFor();
});

test("an update whose text is unchanged says the portal audience or a source changed, not the plan", async (t) => {
  const { page } = await openPortal(t, { clientCopy: true, url: null });
  await page.route("**/playbook-snapshots", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 201,
          json: {
            snapshot_id: "00000000-0000-4000-8000-00000000c0f1",
            content: originalCopy,
            since: "2026-11-25T17:00:00Z",
            changes: [],
            plan_changed: false,
          },
        })
      : route.fallback(),
  );
  const copy = page.getByRole("region", { name: "Client copy", exact: true });
  await copy.getByRole("button", { name: "Prepare update" }).click({ timeout: 4000 });
  const changed = copy.getByRole("group", { name: "What changed since the last update" });
  await changed
    .getByText("The text matches the last update. Who can open the portal, or a source behind the update, changed.")
    .waitFor();
  assert.equal(await changed.getByText("Only the plan guidance changed.").count(), 0);
});

test("Manage shows portal email and sign-in status and can resend or retry", async (t) => {
  const { page } = await openPortal(t, { url: null, width: 390, touch: true });
  const delivery = "00000000-0000-4000-8000-00000000c174";
  let failed = true;
  await page.route("**/client-portal/sharing/state", (route) =>
    route.fulfill({
      json: {
        contacts: [
          {
            party_id: contactId,
            name: "Example Contact",
            enrolled: true,
            email_id: contactId,
            emails: [{ id: contactId, address: "contact@example.test" }],
            invited_at: "2026-12-02T15:00:00Z",
            last_email_at: "2026-12-04T15:00:00Z",
            last_email_kind: failed ? "message" : "invite",
            last_email_status: failed ? "failed" : "sent",
            last_sign_in_at: "2026-12-03T15:00:00Z",
            failed_notices: failed
              ? { count: 1, notices: [{ id: delivery, kind: "message" }] }
              : { count: 0, notices: [] },
          },
        ],
        shareable: [],
        releases: [],
      },
    }),
  );
  const calls: unknown[] = [];
  const releaseInvite = Promise.withResolvers<void>();
  await page.route("**/client-portal/sharing/resend-invite", async (route) => {
    calls.push(route.request().postDataJSON());
    await releaseInvite.promise;
    await route.fulfill({ json: { status: "sent" } });
  });
  await page.route("**/client-portal/sharing/retry-notice", (route) => {
    calls.push(route.request().postDataJSON());
    if (calls.length === 2) return route.fulfill({ json: { status: "failed" } });
    failed = false;
    return route.fulfill({ json: { status: "sent" } });
  });
  await page.reload();
  await page.getByRole("tab", { name: "Client portal" }).click();
  const manage = page.locator("deal-client-portal-sharing");
  const resend = manage.getByRole("button", { name: /Resend invite/ });
  const retry = manage.getByRole("button", { name: /Retry failed email/ });
  await expect(manage.getByText(/Invited .*Last email failed.*Last signed in/)).toBeVisible();
  for (const button of [resend, retry]) assert.ok(((await button.boundingBox())?.height ?? 0) >= 44);
  await manage
    .getByRole("region", { name: "People in the portal" })
    .screenshot({ path: `${shots}/mail-status-390.png` });
  await resend.click();
  try {
    await expect(resend).toBeDisabled();
    await expect(manage.getByRole("status")).toContainText("Sending invite");
  } finally {
    releaseInvite.resolve();
  }
  await expect(manage.getByRole("status")).toContainText("Invite sent.");
  await retry.click();
  await expect(manage.getByRole("status")).toContainText("Email could not be sent");
  await retry.click();
  await expect(manage.getByRole("status")).toContainText("Email sent.");
  await expect(retry).toHaveCount(0);
  assert.deepEqual(calls, [{ party: contactId }, { party: contactId, delivery }, { party: contactId, delivery }]);
});

test("Manage shares a client copy only after a confirmation and the same recheck as the update", async (t) => {
  const { page, approvals, channels, changeSource } = await openPortal(t, { clientCopy: true, url: null });
  const copy = page.getByRole("region", { name: "Client copy", exact: true });
  await copy.getByRole("button", { name: "Prepare update" }).click({ timeout: 4000 });
  await copy.getByRole("button", { name: "Approve", exact: true }).click();
  await copy.getByRole("status").filter({ hasText: "Update approved." }).waitFor();
  const [approved] = approvals;
  await page.route("**/client-portal/sharing/state", (route) =>
    route.fulfill({
      json: {
        contacts: [],
        releases: [],
        shareable: [{ kind: "client_copy", subject_id: approved, label: "Client copy", due_on: "2026-11-25" }],
      },
    }),
  );
  await page.reload();
  await page.getByRole("tab", { name: "Client portal" }).click();
  const manage = page.locator("deal-client-portal-sharing");
  const share = manage.getByRole("button", { name: "Share with client: Client copy: Client copy" });
  const confirm = manage.getByRole("button", { name: "Share now" });
  const status = manage.getByRole("status");

  await share.click({ timeout: 4000 });
  await manage.getByText("Contacts on this deal will see this update in the portal.").waitFor();
  await manage.getByRole("button", { name: "Keep private" }).click();
  await share.waitFor();
  assert.deepEqual(channels, [], "keeping it private shares nothing");

  await share.click();
  await confirm.click();
  await status.filter({ hasText: "Shared with the client." }).waitFor();
  assert.deepEqual(channels, ["portal-release"]);

  changeSource();
  await share.click();
  await confirm.click();
  await status.filter({ hasText: "This update no longer matches the deal." }).waitFor();
  assert.deepEqual(channels, ["portal-release"], "a stale copy is not shared from Manage either");
});

for (const width of [320, 390, 1440]) {
  test(`Manage's client copy controls are full touch targets on a ${width}px touch screen`, async (t) => {
    const { page, approvals } = await openPortal(t, { clientCopy: true, url: null, width, touch: true });
    const copy = page.getByRole("region", { name: "Client copy", exact: true });
    await copy.getByRole("button", { name: "Prepare update" }).click({ timeout: 4000 });
    await copy.getByRole("button", { name: "Approve", exact: true }).click();
    await copy.getByRole("status").filter({ hasText: "Update approved." }).waitFor();
    await page.route("**/client-portal/sharing/state", (route) =>
      route.fulfill({
        json: {
          contacts: [],
          releases: [],
          shareable: [{ kind: "client_copy", subject_id: approvals[0], label: "Client copy", due_on: "2026-11-25" }],
        },
      }),
    );
    await page.reload();
    await page.getByRole("tab", { name: "Client portal" }).click();
    const manage = page.locator("deal-client-portal-sharing");
    const heights = async (names: string[]) =>
      Promise.all(
        names.map(async (name) => ({
          name,
          height: (await manage.getByRole("button", { name }).boundingBox())?.height ?? 0,
        })),
      );
    await manage.getByRole("button", { name: "Share with client: Client copy: Client copy" }).click({ timeout: 4000 });
    await manage.getByRole("button", { name: "Share now" }).waitFor();
    const short = (await heights(["Share now", "Keep private"])).filter(({ height }) => height < 44);
    await manage.getByRole("button", { name: "Keep private" }).click();
    short.push(...(await heights(["Share with client: Client copy: Client copy"])).filter(({ height }) => height < 44));
    assert.deepEqual(short, [], "Share with client, Share now and Keep private are full touch targets");
  });

  test(`the client update fits a ${width}px touch screen with full-size controls`, async (t) => {
    const { page } = await openPortal(t, { clientCopy: true, url: null, width, touch: true, theme: "light" });
    const copy = page.getByRole("region", { name: "Client copy", exact: true });
    await copy.getByRole("button", { name: "Prepare update" }).click({ timeout: 4000 });
    await copy.getByRole("button", { name: "Approve" }).click();
    await copy.getByRole("button", { name: "Share in portal", exact: true }).click();
    await copy.getByRole("button", { name: "Confirm share in portal" }).waitFor();
    const layout = await page.evaluate(() => {
      const section = document.querySelector("#deal-client-copy");
      const buttons = [...(section?.querySelectorAll<HTMLButtonElement>("button") ?? [])].filter(
        (button) => button.getClientRects().length > 0,
      );
      return {
        coarse: matchMedia("(pointer: coarse)").matches,
        fits: document.documentElement.scrollWidth <= innerWidth,
        inline: section?.querySelectorAll("[style]").length,
        short: buttons
          .filter((button) => button.getBoundingClientRect().height < 44)
          .map((button) => button.textContent),
        visible: buttons.length,
      };
    });
    assert.deepEqual(layout, { coarse: true, fits: true, inline: 0, short: [], visible: 5 });
    await page.screenshot({ path: `${shots}/client-update-touch-${width}.png` });
  });
}

test("the synthetic deal can prepare, approve and download without an engine", async (t) => {
  const { page } = await openPortal(t, { fixture: true });
  const copy = page.getByRole("region", { name: "Client copy", exact: true });
  await copy.getByRole("button", { name: "Prepare" }).click();
  const preview = copy.getByLabel("Client copy preview");
  await preview.waitFor();
  const expected = "Example space estimate\n  Space per operatory: 100 sq ft per operatory\n";
  assert.equal(await preview.textContent(), expected);
  await copy.getByRole("button", { name: "Approve" }).click();
  const download = copy.getByRole("button", { name: "Download" });
  assert.deepEqual(await downloadBytes(page, download), Buffer.from(expected));
  await page.reload();
  await page.getByRole("tab", { name: "Client portal" }).click();
  await download.waitFor({ timeout: 4000 });
  assert.deepEqual(await downloadBytes(page, download), Buffer.from(expected));
});

test("a fresh portal downloads the saved copy even without a current workflow", async (t) => {
  const { page, approvals, changeSource, loseWorkflow } = await openPortal(t, { clientCopy: true, url: null });
  const copy = page.getByRole("region", { name: "Client copy", exact: true });
  const prepare = copy.getByRole("button", { name: "Prepare" });
  const approve = copy.getByRole("button", { name: "Approve" });
  const download = copy.getByRole("button", { name: "Download approved copy" });
  const preview = copy.getByLabel("Client copy preview");
  const reopen = async () => {
    await page.reload();
    await page.getByRole("tab", { name: "Client portal" }).click();
    await download.waitFor({ timeout: 4000 });
  };

  await prepare.click();
  await approve.click();
  const firstDownload = await downloadBytes(page, download);

  await reopen();
  assert.deepEqual(await downloadBytes(page, download), firstDownload);
  changeSource();
  await prepare.click();
  await preview.filter({ hasText: "110–130 sq ft per operatory" }).waitFor();
  assert.deepEqual(await downloadBytes(page, download), firstDownload);
  assert.equal(approvals.length, 1);

  loseWorkflow();
  await reopen();
  assert.equal(await prepare.count(), 0);
  assert.deepEqual(await downloadBytes(page, download), Buffer.from(originalCopy));
  const wrongDeal = "00000000-0000-4000-8000-00000000d175";
  assert.equal(
    await page.evaluate(
      async (path) => (await fetch(path)).status,
      `/api/engine/deals/${wrongDeal}/playbook-snapshots/${approvals[0]}`,
    ),
    404,
  );
});

test("the deal dialog labels stale attached guidance and references beside the dated evidence", async (t) => {
  const { page, referenceFetches } = await openPortal(t, { clientCopy: true });
  await page.getByRole("tab", { name: "Overview" }).click();
  // The Command Center keeps the deal path in Edit details.
  await page.getByRole("button", { name: "Edit details" }).click();
  await page.getByRole("button", { name: "Review <space needs>" }).click();
  const dialog = page.getByRole("dialog", { name: "Review <space needs>" });
  await dialog.getByText("Workflow references", { exact: true }).click();
  for (const title of ["Example vacancy", "Example metro vacancy"]) {
    const article = dialog
      .getByRole("article")
      .filter({ has: page.getByRole("heading", { name: title, exact: true }) });
    await article.getByText("Stale · Review due Nov 23, 2026", { exact: true }).waitFor({ timeout: 4000 });
    await article.getByText("20%", { exact: true }).waitFor();
    await article.getByText("Effective Aug 25, 2026", { exact: true }).waitFor();
    await article.getByText("Last checked Aug 25, 2026", { exact: true }).waitFor();
    await article.getByText("Example vacancy survey", { exact: true }).waitFor();
    await article.getByText("Aug 24, 2026", { exact: true }).waitFor();
  }
  assert.equal(referenceFetches(), 0, "pre-populated reference_guidance renders without fetching");
});

test("Workflow references lazy-load on expand, recover from failure, and do not re-fetch", async (t) => {
  const { page, referenceFetches, setFailReferenceFetch } = await openPortal(t, {
    clientCopy: true,
    lazyReferences: true,
  });
  await page.getByRole("tab", { name: "Overview" }).click();
  await page.getByRole("button", { name: "Edit details" }).click();
  await page.getByRole("button", { name: "Review <space needs>" }).click();
  const dialog = page.getByRole("dialog", { name: "Review <space needs>" });
  const summary = dialog.getByText("Workflow references", { exact: true });
  await summary.waitFor();
  assert.equal(referenceFetches(), 0, "references are not fetched before expanding disclosure");

  setFailReferenceFetch(true);
  await summary.click();
  await dialog.getByText("Workflow references are unavailable right now.", { exact: true }).waitFor();
  assert.equal(referenceFetches(), 1);
  assert.equal(await dialog.getByText(/database_unavailable|503/).count(), 0);

  setFailReferenceFetch(false);
  await dialog.getByRole("button", { name: "Try again", exact: true }).click();
  const reference = dialog
    .getByRole("article")
    .filter({ has: page.getByRole("heading", { name: "Example metro vacancy", exact: true }) });
  await reference.getByText("20%", { exact: true }).waitFor();
  assert.equal(referenceFetches(), 2);

  await summary.click();
  await summary.click();
  await reference.getByText("20%", { exact: true }).waitFor();
  assert.equal(referenceFetches(), 2, "re-opening disclosure reuses loaded references");
});

for (const [name, closed, recordedMarket, expectedMarket] of [
  ["a deal without a sealed closing", false, true, marketId],
  ["a deal with a different sealed closing market", true, true, closingMarketId],
  ["a closed deal with only a sealed market", true, false, closingMarketId],
] as const) {
  test(`the market link for ${name} asks for that exact deal`, async (t) => {
    const { page } = await openPortal(t, { closed, recordedMarket });
    const market = page.getByRole("link", { name: closed ? "Closing market" : "Example City", exact: true });
    await market.waitFor({ timeout: 4000 });
    const read = page.waitForResponse((response) => response.url().includes("/knowledge?deal_id="));
    await market.click();
    const response = await read;
    const url = new URL(response.url());
    assert.equal(url.pathname, `/api/engine/markets/${expectedMarket}/knowledge`);
    assert.equal(url.searchParams.get("deal_id"), dealId);
    assert.equal(response.status(), 200);
    if (closed) await page.getByText(/Example sealed town/).waitFor();
  });
}

test("the Client portal tab mounts every section and publishes the exact reviewed website", async (t) => {
  const { page, parityApprovals } = await openPortal(t, { websiteParity: true });
  await page.getByRole("button", { name: "Copy client link" }).waitFor();
  await page.getByText("Example Contact · In the portal", { exact: false }).waitFor();
  await page.getByRole("button", { name: "Request file", exact: true }).waitFor();
  const toursRegion = page.getByRole("region", { name: "Client tours" });
  await toursRegion.getByText("No planned tours.", { exact: true }).waitFor();
  await page.getByLabel("Send client message").waitFor();
  const review = page.getByRole("region", { name: "Review website" });
  await review
    .getByText("Check this against the current website, then publish.", { exact: true })
    .waitFor({ timeout: 4000 });
  const requestLabel = page.locator("partner-portal-requests article h3");
  await requestLabel.waitFor();
  assert.equal(await requestLabel.textContent(), portalLabel);
  assert.equal(await requestLabel.evaluate((node) => node.childElementCount), 0);
  const reaction = page.locator("partner-portal-tours ul li");
  await reaction.waitFor();
  assert.equal(await toursRegion.getByText("No planned tours.", { exact: true }).count(), 1);
  assert.equal((await reaction.textContent())?.trim(), `${portalLabel} · Earlier website response · Love`);
  assert.equal(await reaction.evaluate((node) => node.childElementCount), 0);
  const property = review.getByRole("heading", { name: portalLabel, exact: true });
  await property.waitFor();
  assert.equal(await property.evaluate((node) => node.childElementCount), 0);
  await review.getByText("love · Example saved note", { exact: true }).waitFor();
  await review.getByRole("button", { name: "Confirm match and publish", exact: true }).click();
  await review.getByRole("status").getByText("Website published in the client portal.").waitFor();
  assert.deepEqual(parityApprovals, [{ decision: "matches" }]);
});

test("a website ready for its first publication uses plain review and publish copy", async (t) => {
  const { page } = await openPortal(t, { websiteParity: true, url: null });
  const review = page.getByRole("region", { name: "Review website" });
  await review.getByText("Check the website, then publish it.", { exact: true }).waitFor({ timeout: 4000 });
  await review.getByRole("button", { name: "Publish website", exact: true }).waitFor({ timeout: 4000 });
});

test("S03 the partner sees paused and overdue reminders, both signers' replies, and files a confirmed file separately", async (t) => {
  const { page, filings } = await openPortal(t, { collecting: true });
  const requests = page.locator("partner-portal-requests");
  const confirmed = requests.locator("article").filter({ hasText: "Example Contact A" }).first();
  const inReview = requests.locator("article").filter({ hasText: "Example Contact B" });
  await inReview.getByText("Reminders paused · file in review", { exact: true }).waitFor();
  await inReview.getByRole("button", { name: "Confirm sufficient", exact: true }).waitFor();
  await requests.getByText("Overdue · reminders on", { exact: true }).waitFor();
  await confirmed.getByText("Example page 2 is missing", { exact: true }).waitFor();
  await confirmed.getByText("Sufficient, not filed", { exact: true }).waitFor();
  assert.deepEqual(filings, []);
  await confirmed.getByLabel("File as").selectOption("lease");
  await confirmed.getByRole("button", { name: "File to deal", exact: true }).click();
  await requests.getByText("Filed as Lease", { exact: true }).waitFor();
  assert.deepEqual(filings, [{ kind: "lease" }]);
  const thread = page.locator("deal-client-portal-messages");
  await thread.getByText("Example yes, sign it", { exact: true }).waitFor();
  await thread.getByText("Example no, wait for new terms", { exact: true }).waitFor();
  await thread.getByText("Needs a reply: Example Contact A, Example Contact B", { exact: true }).waitFor();
});

test("the client portal serves its standalone upload module and posts the selected file", async (t) => {
  const assets = await appAssetSnapshot();
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const documents = `/deals/${dealId}/documents`;
  const upload = `/deals/${dealId}/requests/${contactId}/upload`;
  const uploaded: { body: string; csrf: string | null; extension: string | null }[] = [];
  const env = {
    APP_ENV: "fixture",
    GIT_SHA: "0".repeat(40),
    CLIENT_PORTAL_ORIGIN: clientPortal,
    CLIENT_PORTAL: {
      async fetch(request: Request) {
        const url = new URL(request.url);
        if (url.pathname === documents)
          return Response.json({
            deal: dealId,
            preview: false,
            writable: true,
            csrf: "synthetic-csrf",
            viewer: { name: "Example Contact", preview: false, app_origin: null, deals: [] },
            requests: [
              {
                id: contactId,
                label: "Sample file",
                due_on: null,
                requested_by: "Example Broker",
                state: uploaded.length ? "in_review" : "requested",
                accepted_types: ["application/pdf"],
                review_note: null,
                upload: null,
              },
            ],
            documents: [],
          });
        if (url.pathname === upload && request.method === "POST") {
          uploaded.push({
            body: await request.text(),
            csrf: request.headers.get("x-portal-csrf"),
            extension: url.searchParams.get("extension"),
          });
          return Response.json({ state: "in_review", upload_id: contactId }, { status: 201 });
        }
        return new Response(null, { status: 404 });
      },
    },
    ASSETS: {
      async fetch(request: Request) {
        const path = new URL(request.url).pathname;
        const asset = assets.get(path === "/portal/deal" ? "/portal/deal.html" : path);
        return asset
          ? new Response(new Uint8Array(asset.body), {
              headers: { "Content-Type": asset.contentType },
            })
          : new Response(null, { status: 404 });
      },
    },
  };
  await page.route(`${clientPortal}/**`, async (route) => {
    const request = route.request();
    const body = request.postDataBuffer();
    const reply = await worker.fetch(
      new Request(request.url(), {
        method: request.method(),
        headers: await request.allHeaders(),
        ...(body === null ? {} : { body: new Uint8Array(body) }),
      }),
      env,
    );
    await route.fulfill({
      status: reply.status,
      headers: Object.fromEntries(reply.headers),
      body: Buffer.from(await reply.arrayBuffer()),
    });
  });
  await page.goto(`${clientPortal}${documents}`);
  await page.getByLabel("Choose file").setInputFiles({
    name: "example.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("synthetic PDF bytes"),
  });
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  await page.getByText("In review", { exact: true }).waitFor();
  assert.equal(
    await page.getByRole("link", { name: "Download your upload" }).getAttribute("href"),
    `/files/${contactId}`,
  );
  assert.deepEqual(uploaded, [{ body: "synthetic PDF bytes", csrf: "synthetic-csrf", extension: "pdf" }]);
});
