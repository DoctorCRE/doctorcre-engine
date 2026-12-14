import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { appAssetSnapshot } from "../../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../../scripts/fixture-http.mjs";
import { temporaryDirectory } from "../../scripts/temp-directory.mjs";
import { detail } from "../../test/fixtures/tour-day.synthetic.mjs";

const deal = {
  id: "22222222-2222-4222-8222-222222222222",
  name: "Synthetic tour deal",
  phase: "research",
  owner: "joe",
};
assert.ok("stops" in detail && Array.isArray(detail.stops));
const fixtureStops: unknown[] = detail.stops;
const tour = {
  id: detail.id,
  deal_id: deal.id,
  planned_on: "2026-11-26",
  planned_start_time: null,
  revision: 1,
  notes: "Meet at the north lobby.",
  completed_activity_id: null,
  cancelled_at: null,
  stops: fixtureStops.map((stop, index) => {
    assert.ok(typeof stop === "object" && stop !== null);
    assert.ok("property_id" in stop && typeof stop.property_id === "string");
    assert.ok("property_name" in stop && typeof stop.property_name === "string");
    assert.ok("property_address" in stop && typeof stop.property_address === "string");
    return {
      property_id: stop.property_id,
      name: stop.property_name,
      address: stop.property_address,
      position: index + 1,
      planned_start_time: null,
    };
  }),
};
const toursPath = `/api/engine/deals/${deal.id}/tours`;
const tourPath = `${toursPath}/${tour.id}`;
const labels = tour.stops.map(({ name, address }) => `${name}, ${address}`);
const [firstStopLabel, secondStopLabel] = labels;
assert.ok(firstStopLabel && secondStopLabel);

export async function localFixture(browser: Pick<Browser, "newContext" | "isConnected">) {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      ENGINE_ROUTING: { get: async (key) => (key === "deal-tours-from-engine" ? "on" : null) },
      PARTNER_APP: {
        fetch: async (request) => {
          const { pathname } = new URL(request.url);
          if (request.method === "GET") {
            if (pathname === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" });
            if (pathname === "/api/engine/deals")
              return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [deal] });
            if (pathname === `/api/engine/deals/${deal.id}`)
              return Response.json({ ...deal, deal_id: deal.id, email_follow_ups: [] });
            if (pathname === toursPath)
              return Response.json({ tours: [{ id: tour.id, planned_on: tour.planned_on }], past_tours: [] });
            if (pathname === tourPath) return Response.json(tour);
          }
          return new Response(null, { status: 404 });
        },
      },
    },
  });
  const origin = server.origin;
  const context = await browser.newContext({ baseURL: origin });
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  let contextClosed = false;
  let closing: Promise<void> | undefined;
  context.once("close", () => {
    contextClosed = true;
  });
  const close = () =>
    (closing ??= (async () => {
      try {
        if (!contextClosed) await context.close();
      } catch (error) {
        if (
          !/(?:^|: )Target page, context or browser has been closed(?:\n|$)/.test(
            error instanceof Error ? error.message : "",
          )
        )
          throw error;
      } finally {
        await server.close();
      }
    })());
  return { page: await context.newPage(), server, close };
}

async function expectSavedTourOpen(page: Page) {
  const row = page.locator("details.tour-plan").filter({
    has: page.locator("summary").filter({ hasText: "November 26, 2026" }),
  });
  await expect(row).toHaveJSProperty("open", true);
  await expect(row.getByRole("list", { name: "Tour stops" }).getByRole("listitem")).toHaveText(labels);
}

test("Tour Day bookmark opens the saved itinerary on the deal", async ({ browser }) => {
  const { page, server, close } = await localFixture(browser);
  try {
    await page.goto(`/tours/day.html?deal=${deal.id}&tour=${tour.id}&mode=live`);
    await expect(page).toHaveURL(`/deals?deal=${deal.id}&tab=client-portal&tour=${tour.id}&mode=live`);
    await expect(page.getByRole("tab", { name: "Client portal", selected: true })).toBeVisible();
    await expectSavedTourOpen(page);
    await expect(page.getByText(tour.notes, { exact: true })).toBeVisible();
    await page.reload();
    await expectSavedTourOpen(page);
    expect(server.requests.filter(({ path }) => path.startsWith("/api/tours/"))).toEqual([]);
  } finally {
    await close();
  }
});

test("Discarding itinerary edits restores the saved Engine stop order", async ({ browser }) => {
  const { page, server, close } = await localFixture(browser);
  try {
    await page.goto(`/tours/route-editor.html?deal=${deal.id}&tour=${tour.id}&mode=live`);
    await expectSavedTourOpen(page);
    await page.getByRole("button", { name: "Edit tour", exact: true }).click();
    const stops = page.getByRole("list", { name: "Tour stops" }).getByRole("listitem");
    await stops.first().getByRole("button", { name: "Move down" }).click();
    await expect(stops.nth(0)).toContainText(secondStopLabel);
    await expect(stops.nth(1)).toContainText(firstStopLabel);
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Back to tours" }).click();
    await expect(stops).toHaveText(labels);
    await page.reload();
    await expectSavedTourOpen(page);
    const saved = await page.request.get(tourPath);
    expect(saved.ok()).toBe(true);
    expect(await saved.json()).toEqual(tour);
    expect(server.requests.filter(({ method, path }) => path.startsWith(toursPath) && method !== "GET")).toEqual([]);
  } finally {
    await close();
  }
});

test("Fixture cleanup releases its server when context disposal fails", async ({ browser }) => {
  const local = await localFixture(browser);
  const context = local.page.context();
  const close = context.close.bind(context);
  const failure = new Error("synthetic context disposal failure");
  context.close = async () => {
    throw failure;
  };
  try {
    await assert.rejects(local.close(), failure);
    await assert.rejects(
      fetch(local.server.origin),
      TypeError,
      "server disposal must survive context disposal failure",
    );
  } finally {
    context.close = close;
    await close();
    await local.server.close();
  }
});

test("Fixture cleanup tolerates an already closed context and repeated disposal", async ({ browser }) => {
  const local = await localFixture(browser);
  await local.page.context().close();
  await Promise.all([local.close(), local.close()]);
  await assert.rejects(fetch(local.server.origin), TypeError);
});

for (const connected of [true, false]) {
  test(`Fixture cleanup preserves HAR failure after context closes with browser connected=${connected}`, async ({
    browser,
  }, testInfo) => {
    const blocker = testInfo.outputPath("har-blocker");
    await mkdir(testInfo.outputDir, { recursive: true });
    await writeFile(blocker, "This file prevents creating the HAR directory.");
    const local = await localFixture({
      newContext: (options) => browser.newContext({ ...options, recordHar: { path: `${blocker}/journey.har` } }),
      isConnected: () => connected,
    });
    const context = local.page.context();
    let closed = false;
    context.once("close", () => {
      closed = true;
    });
    try {
      await assert.rejects(local.close(), (error) => {
        assert.equal(closed, true, "the real context close event precedes the HAR error");
        assert.ok(error instanceof Error);
        assert.match(error.message, /EEXIST|ENOTDIR/);
        return true;
      });
      await assert.rejects(fetch(local.server.origin), TypeError);
      await assert.rejects(local.close(), /EEXIST|ENOTDIR/);
    } finally {
      await local.server.close();
    }
  });
}

test("Fixture cleanup tolerates a target closing during disposal", async ({ browser }) => {
  const local = await localFixture(browser);
  const context = local.page.context();
  const close = context.close.bind(context);
  context.close = async () => {
    await close();
    await context.newPage();
  };
  await Promise.all([local.close(), local.close()]);
  await assert.rejects(fetch(local.server.origin), TypeError);
});

test("Journey fixture refuses outside-root file URLs and raw encoded traversal", async ({ browser }) => {
  const directory = temporaryDirectory("journey-path-probe-");
  const marker = `${directory}/outside.txt`;
  const sentinel = "SYNTHETIC_OUTSIDE_ROOT_WR622_S20_J7";
  await writeFile(marker, sentinel);
  const local = await localFixture(browser);
  try {
    for (const path of [
      `/file://${marker}`,
      `/..%2f${marker.slice(1)}`,
      `/../${marker.slice(1)}`,
      `/..%252f${marker.slice(1)}`,
      `/file%3a%2f%2f${marker}`,
      `/..%5c${marker.slice(1)}`,
    ]) {
      const result = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        get(local.server.origin, { path }, (response) => {
          let body = "";
          response.setEncoding("utf8");
          response.on("data", (chunk) => {
            body += chunk;
          });
          response.on("end", () => {
            if (response.statusCode === undefined) {
              reject(new Error("The fixture response must have a status code"));
              return;
            }
            resolve({ status: response.statusCode, body });
          });
          response.on("error", reject);
        }).on("error", reject);
      });
      assert.ok([400, 404].includes(result.status), `${path}: ${result.status}`);
      assert.equal(result.body.includes(sentinel), false, path);
      console.log(`outside-root probe ${path}: ${result.status}, sentinel=false`);
    }
  } finally {
    await local.close();
    await rm(directory, { recursive: true, force: true });
  }
});
