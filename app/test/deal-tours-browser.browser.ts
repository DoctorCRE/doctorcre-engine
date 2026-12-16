import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import test, { describe } from "node:test";
import type { Locator, Page, Route } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";
import { required } from "./test-values.ts";

async function renderedText(locator: Locator): Promise<string> {
  await locator.waitFor({ state: "attached" });
  const texts = await locator.allInnerTexts();
  const [text] = texts;
  if (texts.length !== 1 || text === undefined) throw Error("Expected one element for rendered text");
  return text;
}

const deal = { id: "11111111-1111-4111-8111-111111111111", name: "Demo tour deal", owner: "joe", phase: "research" };
const tourId = "22222222-2222-4222-8222-222222222222";
const address = "100 Example Way";
const propertyId = "33333333-3333-4333-8333-333333333333";
const properties = [{ id: propertyId, name: null, address }];
const toursPath = `/api/engine/deals/${deal.id}/tours`;
const detailPath = `${toursPath}/${tourId}`;
const plannedOn = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
const plannedLabel = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" }).format(
  new Date(plannedOn),
);
const notes = "Bring the updated sample floor plan.";

type TourWrite = { stops: { property_id: string }[]; planned_on: string; notes: string };
type SavedTour = { id: string; revision: number } & Record<string, unknown>;

async function engineTours(
  t: TestContext,
  {
    holdSave = false,
    listUnavailable = false,
    existing,
  }: { holdSave?: boolean; listUnavailable?: boolean; existing?: SavedTour } = {},
) {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const writes: TourWrite[] = [];
  let tour: SavedTour | undefined = existing;
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      ENGINE_ROUTING: { get: async (key) => (key === "deal-tours-from-engine" ? "on" : null) },
      PARTNER_APP: {
        fetch: async (request) => {
          const { pathname } = new URL(request.url);
          if (pathname === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" });
          if (pathname === "/api/engine/deals")
            return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [deal] });
          if (pathname === `/api/engine/deals/${deal.id}`)
            return Response.json({ ...deal, deal_id: deal.id, properties, email_follow_ups: [] });
          if (pathname === detailPath && tour) return Response.json(tour);
          if (pathname === toursPath && request.method === "GET")
            return listUnavailable
              ? Response.json({ error: "synthetic_unavailable" }, { status: 503 })
              : Response.json({ tours: tour ? [tour] : [], past_tours: [] });
          if (pathname === toursPath && request.method === "POST") {
            const body: TourWrite = await request.json();
            writes.push(body);
            started.resolve();
            if (holdSave) await release.promise;
            tour = {
              id: tourId,
              deal_id: deal.id,
              revision: 1,
              planned_on: body.planned_on,
              notes: body.notes,
              completed_activity_id: null,
              cancelled_at: null,
              stops: [{ property_id: propertyId, name: null, address, position: 1 }],
            };
            return Response.json({ id: tourId, revision: tour.revision }, { status: 201 });
          }
          return new Response(null, { status: 404 });
        },
      },
    },
  });
  t.after(async () => {
    release.resolve();
    await server.close();
  });
  return {
    url: server.origin,
    started: started.promise,
    release: release.resolve,
    writes,
    restoreList() {
      listUnavailable = false;
    },
  };
}

async function plan(page: Page, url: string) {
  page.setDefaultTimeout(5000);
  await page.route(
    (target: URL) => target.origin !== url,
    (route: Route) => route.abort(),
  );
  await page.goto(`${url}/deals?mode=live`);
  await page.locator(".card-open").filter({ hasText: deal.name }).click();
  await page.getByRole("tab", { name: "Client portal", exact: true }).click();
  await page.locator("#dealToursContent").getByText("No planned tours.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Plan tour", exact: true }).click();
  await page.getByLabel("Tour date").fill(plannedOn);
  await page.getByRole("button", { name: `Add ${address}`, exact: true }).click();
  await page.getByLabel("Tour notes (optional)").fill(notes);
  assert.match(await renderedText(page.getByRole("list", { name: "Tour stops" })), /100 Example Way/);
}

async function assertSaved(page: Page) {
  await page.getByRole("list", { name: "Tour stops" }).getByText(address, { exact: true }).waitFor();
  await page.getByText(notes, { exact: true }).waitFor();
  assert.equal(await page.locator(".tour-plan[open]").count(), 1);
}

describe("test/deal-tours-browser.browser.ts", () => {
  test("deal Tours lists, opens, starts and recovers on the fixture server", async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    for (const width of [390, 1440])
      await t.test(String(width), async (t) => {
        const { url, writes } = await engineTours(t);
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        try {
          await plan(page, url);
          await page.getByRole("button", { name: "Save tour", exact: true }).click();
          await assertSaved(page);
          assert.equal(writes.length, 1);
          assert.deepEqual(required(writes[0]).stops, [{ property_id: propertyId }]);
          assert.equal(required(writes[0]).planned_on, plannedOn);
          assert.equal(required(writes[0]).notes, notes);
          await page.reload();
          await page.getByRole("tab", { name: "Client portal", exact: true }).click();
          await page.locator(".tour-plan > summary").filter({ hasText: plannedLabel }).click();
          await assertSaved(page);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
          assert.equal(writes.length, 1);
        } finally {
          await page.close();
        }
      });
  });

  test("Tours settles a failed list read and reloads inside the same deal", async (t) => {
    const { url, restoreList } = await engineTours(t, { listUnavailable: true });
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.route(
      (target: URL) => target.origin !== url,
      (route: Route) => route.abort(),
    );
    await page.goto(`${url}/deals?deal=${deal.id}&tab=tours&mode=live`);
    await page.getByText("Could not load tours.", { exact: true }).waitFor();
    const reload = page.getByRole("button", { name: "Reload tours", exact: true });
    await reload.click();
    await reload.waitFor();
    restoreList();
    await reload.click();
    await page.locator("#dealToursContent").getByText("No planned tours.", { exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("deal"), deal.id);
  });

  test("creation and pending-write departures preserve history and saved notes", async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    for (const width of [390, 1440])
      await t.test(`${width} pending keep`, async (t) => {
        const { url, started, release, writes } = await engineTours(t, { holdSave: true });
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        try {
          await plan(page, url);
          await page.getByRole("button", { name: "Save tour", exact: true }).click();
          await started;
          const tourUrl = page.url();
          const asked = page.waitForEvent("dialog");
          const navigation = page.goBack();
          const prompt = await asked;
          assert.match(prompt.message(), /discard the unsaved edits/);
          await prompt.dismiss();
          await navigation;
          await page.waitForURL(tourUrl);
          assert.equal(await page.getByLabel("Tour notes (optional)").inputValue(), notes);
          release();
          await assertSaved(page);
          await page.goBack();
          await page.locator(".card-open").filter({ hasText: deal.name }).waitFor();
          await page.goForward();
          await page.getByRole("tab", { name: "Client portal", exact: true }).click();
          await page.locator(".tour-plan > summary").filter({ hasText: plannedLabel }).click();
          await assertSaved(page);
          assert.equal(writes.length, 1);
        } finally {
          release();
          await page.close();
        }
      });
  });
});

test("an infeasible saved tour shows exact blockers, draft details and separate replies", async (t) => {
  const brokerId = "44444444-4444-4444-8444-444444444444";
  const existing = {
    id: tourId,
    revision: 7,
    planned_on: plannedOn,
    planned_start_time: null,
    notes: "Private offer ceiling",
    completed_activity_id: null,
    cancelled_at: null,
    stops: [{ property_id: propertyId, name: null, address, position: 1 }],
    planning: {
      can_finalize: false,
      buffer_minutes: 10,
      suggested_order: [1],
      issues: [{ kind: "access", from: null, to: 1, message: "100 Example Way is outside its access window." }],
      stops: [{ position: 1, fingerprint: "fixture" }],
      broker_drafts: [
        {
          party_id: brokerId,
          name: "Example broker",
          email: "broker@example.test",
          positions: [1],
          text: "Please confirm 100 Example Way.",
        },
      ],
      map_sheet: "100 Example Way",
      client_itinerary: "100 Example Way",
    },
  };
  const { url, writes } = await engineTours(t, { existing });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
  await page.route(
    (target: URL) => target.origin !== url,
    (route: Route) => route.abort(),
  );
  await page.route(`**/client-portal/tours/list`, (route) =>
    route.fulfill({
      json: {
        tours: [
          {
            id: tourId,
            broker_responses: [{ party_id: brokerId, position: 1, status: "needs_reconfirmation" }],
            client_responses: [
              {
                name: "Alex Example",
                response: "confirmed",
                note: null,
                stops: [{ position: 1, status: "confirmed" }],
              },
              {
                name: "Blair Example",
                response: "needs_reschedule",
                note: null,
                stops: [{ position: 1, status: "needs_reschedule" }],
              },
            ],
          },
        ],
      },
    }),
  );
  await page.goto(`${url}/deals?deal=${deal.id}&tab=tours&tour=${tourId}&mode=live`);
  await page.getByText("Publishing blocked", { exact: true }).waitFor();
  await page.getByText("100 Example Way is outside its access window.", { exact: true }).waitFor();
  await page.getByText("Client responses", { exact: true }).click();
  await page.getByText("Alex Example · Confirmed", { exact: true }).waitFor();
  await page.getByText("Blair Example · Needs to reschedule", { exact: true }).waitFor();
  await page.getByText("Client itinerary", { exact: true }).click();
  assert.equal(await page.getByRole("button", { name: "Publish client itinerary" }).isDisabled(), true);
  await page.getByText("Broker confirmation drafts", { exact: true }).click();
  await page.getByText("Broker needs to reconfirm", { exact: true }).waitFor();
  const message = await page.getByLabel("Draft to broker@example.test").inputValue();
  assert.match(message, /100 Example Way/);
  assert.doesNotMatch(message, /Private offer ceiling/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(writes, []);
});
