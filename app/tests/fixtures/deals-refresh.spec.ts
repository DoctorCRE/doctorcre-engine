import { expect, type Page, test } from "@playwright/test";
import { ownedServer } from "../../test/fixture-probe.ts";

const empty = { state: "empty", items: [] };
const account = { account_client_id: "demo-account", account_name: "Demo National Practice", account_owner: "dell" };
let server: Awaited<ReturnType<typeof ownedServer>>;
test.beforeAll(async () => {
  server = await ownedServer();
});
test.afterAll(async () => {
  await server?.stop();
});

async function mockReads(page: Page) {
  const requests = { board: 0, feed: 0, saves: 0, title: "Demo Practice Deal", updates: 0, activity: 0 };
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== server.url) return route.abort();
    if (url.pathname === "/pipeline/changes") {
      requests.feed++;
      return route.fulfill({ status: 503 });
    }
    if (["/auth/session", "/api/system-work/session"].includes(url.pathname)) {
      return route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-session" } });
    }
    if (url.pathname === "/api/engine/updates") {
      requests.updates++;
      return route.fulfill({ json: { unread_count: 0, updates: [] } });
    }
    if (url.pathname === "/api/engine/updates/changes") {
      requests.activity++;
      return route.fulfill({
        json: {
          changes: [
            {
              id: "demo-change",
              changed_at: "2026-11-20T14:00:00Z",
              who: "Dell",
              record: "Demo Practice",
              what: "Review the demo layout",
              open_url: "/deals?deal=d14",
            },
          ],
          next_before: null,
        },
      });
    }
    if (url.pathname === "/mcp") {
      const {
        id,
        params: { name, arguments: args },
      } = route.request().postDataJSON();
      const deal = {
        id: "d14",
        name: requests.title,
        phase: "legal",
        owner: "joe",
        version: 1,
        ...(args?.workspace !== "team" && account),
      };
      let result = {};
      if (name === "deal-room-board") {
        requests.board++;
        result = {
          actor: "joe",
          board_from_engine: true,
          next_deal_saves: true,
          deals: [deal],
          accounts: [account],
        };
      } else if (name === "get-deal-room") {
        result = { ...deal, deal_id: deal.id };
      } else if (name === "add-deal-note") {
        requests.saves++;
        requests.title = "Demo Practice After Save";
        result = { ok: true, note_id: "saved-demo-note" };
      } else if (name === "morning-brief") {
        result = {
          sponsor: "joe",
          sections: { today: empty, deals: { state: "ready", items: [deal] }, loops: empty, calendar: empty },
        };
      }
      return route.fulfill({
        json: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } },
      });
    }
    return route.continue();
  });
  return requests;
}

const local = "/deals?mode=live";
const national = "/deals?mode=live&view=national";
const dealName = (page: Page) => page.locator('.kanban-card[data-id="d14"] .card-open');
const updated = /^Updated \d{1,2}:\d{2} [AP]M$/i;
test.use({ locale: "en-US", timezoneId: "America/Chicago" });

test("a Client portal link keeps Overview selected when the deal read fails", async ({ page }) => {
  await mockReads(page);
  const detailRequested = Promise.withResolvers<void>();
  const releaseDetail = Promise.withResolvers<void>();
  await page.route("**/mcp", async (route) => {
    if (route.request().postDataJSON().params.name !== "get-deal-room") return route.fallback();
    detailRequested.resolve();
    await releaseDetail.promise;
    return route.fulfill({ status: 503 });
  });
  await page.goto(`${server.url}${local}&deal=d14&tab=client-portal`);
  await detailRequested.promise;
  const room = page.getByRole("main", { name: "Deal Workspace" });
  const overview = room.getByRole("tab", { name: "Overview", selected: true });
  try {
    await expect.soft(overview).toBeVisible({ timeout: 1000 });
    await expect.soft(room.getByRole("tab", { name: "Client portal" })).toHaveCount(0, { timeout: 1000 });
  } finally {
    releaseDetail.resolve();
  }
  await expect(room.getByRole("status")).toHaveText("Updates temporarily unavailable");
  await expect(overview).toBeVisible();
});

for (const [path, ready] of [
  [local, "footer #boardAsOf"],
  [national, "footer #nationalUpdated"],
  ["/search?mode=live", "#appStatusLine .app-live-status"],
  ["/notifications?mode=live", "#feedState"],
] as const) {
  test(`Engine pages skip the old activity feed at ${path}`, async ({ page }) => {
    const requests = await mockReads(page);
    await page.goto(server.url + path);
    if (ready === "#feedState") {
      await expect(page.locator(ready)).toHaveAttribute("data-state", /^(?!loading$)/);
    } else if (ready === "#appStatusLine .app-live-status") {
      // Search reads nothing until a query, so the status line's live channel is its ready signal.
      await expect(page.getByRole("searchbox", { name: "Name, email or domain" })).toBeVisible();
      await expect(page.locator(ready)).toBeAttached();
    } else {
      await expect(page.locator(ready)).toHaveText(updated);
    }
    expect(requests.feed).toBe(0);
    await expect(page.locator("#receiptsOpen, #receiptsJump")).toBeHidden();
  });
}

test("Local Deals hides legacy recent changes after cutover", async ({ page }) => {
  await mockReads(page);
  await page.goto(server.url + local);
  await expect(page.locator("#boardAsOf")).toHaveText(updated);
  await expect(page.locator('[data-layout-slot="moves"]')).toHaveCount(0);
  const opener = page.locator("#receiptsOpen");
  await opener.evaluate((node) => {
    node.removeAttribute("hidden");
    document.body.append(node);
  });
  await expect(opener).toHaveCSS("display", "none");
});

test("National Accounts hides its moves slot outside the pulse wrapper after cutover", async ({ page }) => {
  await mockReads(page);
  await page.goto(server.url + national);
  await expect(page.locator("footer #nationalUpdated")).toHaveText(updated);
  const moves = page.locator('[data-layout-slot="moves"]');
  await moves.evaluate((slot) => {
    slot.removeAttribute("hidden");
    document.body.append(slot);
  });
  await expect(moves).toHaveCSS("display", "none");
});

test("The Notifications bookmark opens Updates and refreshes its Engine activity", async ({ page }) => {
  const requests = await mockReads(page);
  await page.goto(`${server.url}/notifications?mode=live`);
  await expect(page).toHaveURL(/\/updates\?mode=live$/);
  await page
    .getByRole("group", { name: "Updates views" })
    .getByRole("button", { name: "Activity", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: "Who did what" })).toBeAttached();
  await expect(page.locator("#activityList")).toContainText("Review the demo layout");
  const { activity, updates } = requests;
  await page.locator("#retryRead").click();
  await expect.poll(() => requests.activity).toBeGreaterThan(activity);
  await expect.poll(() => requests.updates).toBeGreaterThan(updates);
  expect(requests.feed).toBe(0);
});

test("National Accounts opens an account while the old activity feed is unavailable", async ({ page }) => {
  const requests = await mockReads(page);
  await page.goto(server.url + national);
  await page.getByRole("button", { name: /Demo National Practice/ }).click();
  await expect(page.locator("#workspaceTitle")).toHaveText(account.account_name);
  await expect(page.locator("#accountKanban").getByRole("button", { name: requests.title, exact: true })).toBeVisible();
  await expect(page.locator("footer #nationalUpdated")).toHaveText(updated);
  expect(requests.feed).toBe(0);
});

for (const width of [1440, 390]) {
  test(`Deals shows freshness in the footer at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await mockReads(page);
    for (const [path, id] of [
      [local, "boardAsOf"],
      [national, "nationalUpdated"],
    ] as const) {
      await page.goto(server.url + path);
      const stamp = page.locator(`footer #${id}`);
      await expect(stamp).toHaveText(updated);
      await expect(stamp).toBeVisible();
      await expect(page.locator(`#appTopbar #${id}, #appToolsSlot #${id}`)).toHaveCount(0);
      if (process.env.DEALS_REFRESH_SCREENSHOTS) {
        await page.screenshot({ path: testInfo.outputPath(`${id}-${width}.png`) });
      }
    }
  });
}

for (const trigger of ["focus", "visibility after a quiet minute", "save"]) {
  test(`Local Deals refreshes the board on ${trigger}`, async ({ page }) => {
    const requests = await mockReads(page);
    await page.clock.install({ time: new Date("2026-11-20T16:00:00Z") });
    await page.goto(server.url + local);
    await expect(dealName(page)).toHaveText(requests.title);
    if (trigger === "save") {
      await dealName(page).click();
      await page.getByLabel("Update", { exact: true }).fill("A synthetic update");
      await page.getByRole("button", { name: "Add update", exact: true }).click();
      await expect(page.locator("#detailUpdateStatus")).toHaveText("Update added");
      expect(requests.saves).toBe(1);
      await page.getByRole("button", { name: "Back to deals", exact: true }).click();
      await expect(dealName(page)).toHaveText("Demo Practice After Save");
      return;
    }
    const originalTitle = requests.title;
    requests.title = "Demo Practice Refreshed";
    if (trigger === "focus") await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    if (trigger === "visibility after a quiet minute") {
      const boardReads = requests.board;
      await page.clock.runFor(61_000);
      await expect(dealName(page)).toHaveText(originalTitle);
      expect(requests.board).toBe(boardReads);
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
        Reflect.deleteProperty(document, "visibilityState");
        document.dispatchEvent(new Event("visibilitychange"));
      });
    }
    await expect(dealName(page)).toHaveText(requests.title);
  });
}
