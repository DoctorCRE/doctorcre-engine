import { expect } from "e2e";
import { routeEntries } from "../../src/ui/js/routes.ts";
import { chat, chatTurns, longName, withLongDeal } from "../fixtures/spatial-records.ts";
import { measure, seed, spatialTest, stubJson } from "./spatial.ts";

const test = spatialTest();
const tabs = ["overview", "plan", "activity", "tours", "documents", "client-portal"];
type App = { open(path: string): Promise<void>; baseUrl?: string | undefined };
type Browser = Parameters<typeof measure>[0];
/** Each parameterized route opens a synthetic record, and `ready` is text that record puts on screen. */
const bound: Record<string, { path: string; ready: string; prepare?(app: App, browser: Browser): Promise<void> }> = {
  // The Worker resolves an action link itself, and the fixture Worker has no Engine, so the link shows its drawn refusal.
  "/a/:ref": { path: "/a/al1_c3BhdGlhbC1leGFtcGxl", ready: "This link is no longer available" },
  "/inbox/card/:item_id": {
    path: "/inbox/card/next_action%3A00000000-0000-0000-0000-000000000001",
    ready: "Review the practice tour follow-up",
  },
  "/doc/conversations/:conversation_id/turns/:msg_id": {
    path: `/doc/conversations/${chat.id}/turns/${String(chatTurns[0]?.id)}?mode=live`,
    ready: String(chatTurns[0]?.question),
    async prepare(app, browser) {
      await stubJson(app, browser, /\/api\/engine\/doc\/conversations(\?.*)?$/, {
        conversations: [chat],
        next_before: null,
      });
      await stubJson(app, browser, new RegExp(`/api/engine/doc/conversations/${chat.id}(\\?.*)?$`), {
        conversation: chat,
        turns: chatTurns,
      });
    },
  },
  "/leads/:id": {
    path: "/leads/00000000-0000-4000-8000-000000002705?mode=live",
    ready: "Example Dental Associates",
    async prepare(app, browser) {
      await stubJson(app, browser, /\/api\/engine\/lead-management\/profile\/[^/?]+(\?.*)?$/, {
        schema_version: "lead-profile.v1",
        id: "00000000-0000-4000-8000-000000002705",
        candidate_id: "00000000-0000-4000-8000-000000002705",
        party_id: null,
        name: "Dr. Example Dentist",
        practice_name: "Example Dental Associates",
        play_category: "associate",
        vertical: "dental",
        county: "Escambia",
        city: "Pensacola",
        state: "FL",
        license: null,
        npi: "1999999901",
        specialty: "Dentist",
        estimated_lease_on: "2027-06-01",
        lease_estimate_source: "CoStar lease-event estimate, month precision",
        action_channel: "email",
        emails: [{ email: "example.dentist@example.test", status: "verified" }],
        phones: ["850-555-0101"],
        address: "100 Example Way, Pensacola, FL 32501",
        do_not_contact: false,
        provenance: { source: "fixture-pool", first_seen_at: "2026-12-01T12:00:00Z", signals: [], promotion: null },
        territory_radar: [],
        timeline: [],
      });
    },
  },
};
const routes = routeEntries.map(([path]) => path).filter((path) => !path.includes(":"));
const parameterized = routeEntries.map(([path]) => path).filter((path) => path.includes(":"));

async function longDeal(app: App, browser: Browser) {
  const seedUrl = new URL("/data/board-seed.json", app.baseUrl);
  const board = await (await fetch(seedUrl)).json();
  await browser.route(seedUrl.href, (route) => route.fulfill({ json: withLongDeal(board) }));
}

/** `loaded` is a selector that shows once the screen's reads have landed. */
async function noOverflow(app: App, browser: Browser, path: string, loaded = "#appShell, main") {
  await app.open(path);
  await expect(browser.locator(loaded).filter({ hasText: /\S/ }).first()).toBeVisible();
  const { overflow } = await measure(browser, "body");
  expect(overflow, `${path} scrolls sideways by ${overflow}px`).toBe(0);
}

test("V1 every App route and deal tab keeps 0px horizontal overflow", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await longDeal(app, browser);
  for (const path of routes) await noOverflow(app, browser, path);
  for (const tab of tabs) {
    // A tab this deal does not show opens Overview, so wait on whichever panel is selected.
    const panel = "#panelBody [role=tabpanel]:not([hidden])";
    await noOverflow(app, browser, `/deals?deal=spatial-long&tab=${tab}`, panel);
    await expect(browser.locator(panel).filter({ hasText: /Loading/ })).toHaveCount(0);
    await expect(browser.locator("body").filter({ hasText: longName })).toBeVisible();
    const { overflow } = await measure(browser, "body");
    expect(overflow, `${tab} tab scrolls sideways by ${overflow}px once loaded`).toBe(0);
  }
});

test("V1 every parameterized App route keeps 0px horizontal overflow on a synthetic record", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  expect(
    parameterized.filter((path) => !bound[path]),
    "every parameterized route is bound",
  ).toEqual([]);
  for (const path of parameterized) {
    const route = bound[path];
    if (!route) continue;
    await route.prepare?.(app, browser);
    await app.open(route.path);
    await expect(browser.locator("body").filter({ hasText: route.ready })).toBeVisible();
    const { overflow } = await measure(browser, "body");
    expect(overflow, `${route.path} scrolls sideways by ${overflow}px`).toBe(0);
  }
});

test("V1 long names and long lists keep 0px horizontal overflow", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await seed(app, browser, "large");
  await longDeal(app, browser);
  const origin = new URL(app.baseUrl ?? "").origin;
  await browser.route(new RegExp(`^${origin}/api/v1/business/clients(\\?|$)`), async (route) => {
    const cookie = (await browser.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
    const body = await (await fetch(route.request.url, { headers: { cookie } })).json();
    body.rows = [{ ...body.rows[0], name: longName }, ...body.rows];
    await route.fulfill({ json: body });
  });
  for (const path of [
    "/deals",
    "/deals?view=list",
    "/leads",
    "/invoices",
    "/clients",
    "/clients?all=true",
    "/clients?view=table",
    "/vendors",
    "/search?q=Demo",
    "/",
  ])
    await noOverflow(app, browser, path);
});
