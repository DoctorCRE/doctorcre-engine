import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { chromium } from "./browser-harness.ts";
import { openSuggestions } from "./open-suggestions.ts";

const dealId = "00000000-0000-4000-8000-000000000051";
const joeId = "00000000-0000-4000-8000-000000000052";
const dellId = "00000000-0000-4000-8000-000000000053";
const heldId = "00000000-0000-4000-8000-000000000054";
const otherId = "00000000-0000-4000-8000-000000000055";
const heldTitle = "Send the revised site plan";
const otherTitle = "Confirm the parking count";
const heldBody = "The revised site plan moves the entrance to the north side.";
const email = (n: number, subject: string) => ({
  activity_id: `00000000-0000-4000-8000-00000000006${n}`,
  sender_name: "Example Broker",
  subject,
  happened_at: "2026-12-01T15:00:00Z",
});
const heldEmail = email(1, "Revised site plan");
const otherEmail = email(2, "Parking count");
const holder = { proposal_id: heldId, user_id: joeId, display_name: "Joe", routing_revision: "1" };

async function openDeal(t: TestContext, { ownersFailFirst }: { ownersFailFirst?: "unavailable" | "offline" } = {}) {
  const data: { pendingAsk: boolean; otherDue: string | null; failNextRead: boolean } = {
    pendingAsk: true,
    otherDue: null,
    failNextRead: false,
  };
  const proposalReads = new Map<string, number>();
  const counts = { detail: 0, owners: 0 };
  const deal = {
    id: dealId,
    deal_id: dealId,
    name: "Example Orthodontics Expansion",
    client_name: "Example Orthodontics",
    phase: "research",
    owner: "joe",
    seen: 1,
    operating_state: "active",
    next_deal_saves: true,
  };
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      ENGINE_ROUTING: { get: async () => "on" },
      PARTNER_APP: {
        async fetch(request: Request) {
          const { pathname } = new URL(request.url);
          if (pathname === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" });
          if (pathname === "/api/engine/deals")
            return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [deal] });
          if (pathname === "/api/engine/deals/step-owners")
            return Response.json([
              { owner_party_id: dellId, slug: "dell", label: "Dell" },
              { owner_party_id: joeId, slug: "joe", label: "Joe" },
            ]);
          const proposal = /^\/api\/engine\/proposals\/([^/]+)$/.exec(pathname)?.[1];
          if (proposal) {
            proposalReads.set(proposal, (proposalReads.get(proposal) ?? 0) + 1);
            if (data.failNextRead) {
              data.failNextRead = false;
              return Response.json({ error: "unavailable" }, { status: 503 });
            }
            const thread = [{ ...(proposal === heldId ? heldEmail : otherEmail), body: heldBody }];
            return Response.json({
              thread,
              ...(data.pendingAsk &&
                proposal === heldId && {
                  proposal_id: heldId,
                  ball_user_id: joeId,
                  routing_revision: "1",
                  partner_ask_id: "00000000-0000-4000-8000-000000000056",
                }),
            });
          }
          if (pathname === `/api/engine/deals/${dealId}`) {
            counts.detail++;
            return Response.json({
              ...deal,
              next_actions: [],
              critical_dates: [],
              email_follow_ups: [
                {
                  proposal_id: heldId,
                  kind: "next_step",
                  title: heldTitle,
                  what: heldTitle,
                  email: heldEmail,
                  ball_user_id: joeId,
                },
                {
                  proposal_id: otherId,
                  kind: "next_step",
                  title: otherTitle,
                  what: otherTitle,
                  email: otherEmail,
                  due_on: data.otherDue,
                },
              ],
              proposal_ball_holders: [holder],
            });
          }
          return new Response(null, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const owners = "**/api/engine/deals/step-owners";
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/engine/deals/step-owners") counts.owners++;
  });
  if (ownersFailFirst === "unavailable")
    await page.route(owners, (route) => route.fulfill({ status: 503, json: { error: "unavailable" } }), { times: 1 });
  if (ownersFailFirst === "offline") await page.route(owners, (route) => route.abort(), { times: 1 });
  // A step-owner read counts as settled one task after its body or failure arrives, once the page has handled it.
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    let settled = 0;
    window.fetch = (input, init) => {
      const response = fetch(input, init);
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.pathname === "/api/engine/deals/step-owners")
        void response
          .then((reply) => reply.clone().arrayBuffer())
          .catch(() => null)
          .then(() =>
            setTimeout(() => {
              document.documentElement.dataset.stepOwnerReads = String(++settled);
            }),
          );
      return response;
    };
  });
  await page.routeWebSocket(/\/api\/engine\/live(?:\?|$)/, (socket) => {
    socket.send(JSON.stringify({ type: "hello", epoch: "synthetic", seq: 0 }));
  });
  await page.goto(`${server.origin}/deals?mode=live&deal=${dealId}`);
  await openSuggestions(page);
  return {
    page,
    data,
    counts,
    proposalReads,
    held: page.getByRole("listitem", { name: heldTitle }),
    other: page.getByRole("listitem", { name: otherTitle }),
  };
}

async function refreshDeal(page: Page, counts: { detail: number }) {
  const detail = counts.detail;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => counts.detail).toBe(detail + 1);
}

test("opening a deal reads each suggestion's proposal once and rereads it after a fresh deal read", async (t) => {
  const { page, data, counts, proposalReads, held } = await openDeal(t);
  const ask = held.getByText("Pending partner ask", { exact: true });
  await expect(held.getByText(heldBody)).toBeVisible();
  await expect(ask).toBeVisible();
  await page.waitForLoadState("networkidle");
  assert.deepEqual(Object.fromEntries(proposalReads), { [heldId]: 1, [otherId]: 1 });

  data.pendingAsk = false;
  await refreshDeal(page, counts);
  await expect.poll(() => proposalReads.get(heldId)).toBe(2);
  await expect(ask).toBeHidden();

  data.pendingAsk = true;
  await refreshDeal(page, counts);
  await expect(ask).toBeVisible();
  await page.waitForLoadState("networkidle");
  assert.equal(proposalReads.get(heldId), 3);
  assert.equal(proposalReads.get(otherId), 1, "the email preview keeps its first read");
  await expect(held.getByText(heldBody)).toBeVisible();
});

async function editOwner(item: ReturnType<Page["getByRole"]>) {
  await item.getByRole("button", { name: "Edit", exact: true }).click();
  return item.getByRole("combobox", { name: "Owner" });
}

async function declineHandoff(page: Page, item: ReturnType<Page["getByRole"]>) {
  const asked = new Promise<string>((resolve) =>
    page.once("dialog", async (dialog) => {
      resolve(dialog.message());
      await dialog.dismiss();
    }),
  );
  await item.getByRole("button", { name: "Hand off", exact: true }).click();
  assert.equal(await asked, "Hand off to Dell?");
}

test("suggestion owner editors and handoff share one step-owner read", async (t) => {
  const { page, counts, held, other } = await openDeal(t);
  await expect(await editOwner(held)).toBeVisible();
  await held.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(await editOwner(other)).toHaveValue(joeId);
  await other.getByRole("button", { name: "Cancel", exact: true }).click();
  await declineHandoff(page, held);
  assert.equal(counts.owners, 1);
});

for (const failure of ["unavailable", "offline"] as const) {
  test(`a step-owner read that fails (${failure}) is read again by the next owner editor`, async (t) => {
    const { page, counts, held, other } = await openDeal(t, { ownersFailFirst: failure });
    await held.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-step-owner-reads", "1");
    await expect(held.getByRole("combobox", { name: "Owner" })).toBeHidden();
    await held.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(await editOwner(other)).toBeVisible();
    await other.getByRole("button", { name: "Cancel", exact: true }).click();
    await declineHandoff(page, held);
    assert.equal(counts.owners, 2);
  });
}

test("a failed pending-ask read is read again when a deferred suggestion edit closes", async (t) => {
  const { page, data, counts, proposalReads, held, other } = await openDeal(t);
  const ask = held.getByText("Pending partner ask", { exact: true });
  await expect(ask).toBeVisible();
  await other.getByRole("button", { name: "Edit", exact: true }).click();
  data.otherDue = "2027-01-15";
  data.failNextRead = true;
  await refreshDeal(page, counts);
  await expect.poll(() => proposalReads.get(heldId)).toBe(2);
  await expect(ask).toBeHidden();
  await other.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(ask).toBeVisible();
  assert.equal(proposalReads.get(heldId), 3);
});

const timelineDeal = {
  id: dealId,
  name: "Example Timeline Lease",
  phase: "research",
  owner: "joe",
  operating_state: "active",
};
const timelinePlan = {
  phase_spans: [{ phase: "research", from_on: "2026-12-01", to_on: null }],
  expected_signing_on: null,
  signing_recorded: false,
  stale: false,
  at_risk_count: 0,
  dates: [],
  rows: [],
  arrows: [],
};

test("switching to Timeline during a deferred board refresh reads full plans", async (t) => {
  const reads: (string | null)[] = [];
  const deferred = Promise.withResolvers<void>();
  t.after(() => deferred.resolve());
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      ENGINE_ROUTING: { get: async () => "on" },
      PARTNER_APP: {
        async fetch(request: Request) {
          const { pathname, searchParams } = new URL(request.url);
          if (pathname === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" });
          if (pathname !== "/api/engine/deals") return Response.json({ prospects: [] });
          const omit = searchParams.get("defer_timeline") === "true";
          reads.push(searchParams.get("defer_timeline"));
          if (omit) await deferred.promise;
          return Response.json({
            schema_version: "local-deals-board.v2",
            actor: "joe",
            deals: [{ ...timelineDeal, timeline: omit ? null : timelinePlan }],
            ...(omit && { timeline_available: true }),
          });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`${server.origin}/deals?mode=live&view=timeline`);
  const timeline = page.locator("#boardTimeline");
  await expect(timeline.getByText(timelineDeal.name, { exact: true })).toBeVisible();
  const picker = page.locator("#dealView");
  await picker.getByRole("button", { name: "List" }).click();
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect.poll(() => reads.slice()).toEqual([null, "true"]);
  await picker.getByRole("button", { name: "Timeline" }).click();
  await expect.poll(() => reads.slice()).toEqual([null, "true", null]);
  deferred.resolve();
  await page.waitForLoadState("networkidle");
  await expect(timeline.getByText(timelineDeal.name, { exact: true })).toBeVisible();
  await expect(timeline).not.toContainText("Loading timeline");
});
