import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { buildArtifact } from "../../scripts/artifact.mjs";
import { temporaryDirectory } from "../../scripts/temp-directory.mjs";
import worker from "../../src/worker.js";
import { ownedServer as startFixtureServer } from "../../test/fixture-probe.ts";
import { homeReminder, homeReminderDashboard } from "../../test/fixtures/home-reminder.ts";

// The worker declaration omits binding-only environments used by its runtime.
const fetchWorker = worker.fetch as typeof worker.fetch &
  ((
    request: Request,
    env: { PARTNER_APP: { fetch(request: Request): Response | Promise<Response> } },
  ) => Promise<Response>);

let server: Awaited<ReturnType<typeof startFixtureServer>>;
let outDir: string | undefined;
test.beforeAll(async () => {
  outDir = temporaryDirectory("doctorcre-inbox-");
  await buildArtifact({ root: process.cwd(), outDir });
  server = await startFixtureServer({ env: { DOCTORCRE_FIXTURE_ROOT: join(outDir, "site") } });
});
test.afterAll(async () => {
  await server?.stop();
  if (outDir) await rm(outDir, { recursive: true, force: true });
});

test("Sectioned Home selects a move into its pane and the full inbox opens the same card", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-11-05T18:00:00Z"));
  await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
    route.fulfill({ json: homeReminderDashboard }),
  );
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route("**/mcp", async (route) => {
    const request = route.request();
    const response = await fetchWorker(new Request(request.url(), { method: "POST", body: request.postData() }), {
      PARTNER_APP: {
        fetch: async (input) =>
          new URL(input.url).pathname === "/api/engine/home/inbox"
            ? Response.json({
                ok: true,
                schema_version: "home-inbox.v5",
                truncated: false,
                limit: 1000,
                working_collapsed: true,
                items: [homeReminder],
              })
            : new Response(null, { status: 404 }),
      },
    });
    await route.fulfill({ status: response.status, body: await response.text(), contentType: "application/json" });
  });
  await page.goto(`${server.url}/`);
  const row = page
    .getByRole("region", { name: "Your Moves", exact: true })
    .getByRole("button", { name: homeReminder.title });
  await row.click();
  await expect(row).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByRole("complementary", { name: homeReminder.title }).getByRole("heading", { name: homeReminder.title }),
  ).toBeVisible();
  await page.goto(`${server.url}/inbox/card/${encodeURIComponent(homeReminder.item_id)}?mode=live`);
  await expect(page).toHaveURL(/\/inbox\/card\//);
  await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
  await expect(page.locator('[data-current="true"]')).toContainText(homeReminder.title);
  await expect(page.locator("#dealAttention")).toHaveCount(0);
  await expect(page.locator("#homeMeetingReviews, #homeCallTasks")).toHaveCount(0);
});

test("Open actions link each inbox source type to a page that opens it, or not at all", async ({ page }) => {
  const card = (item_id: string, source_type: string, source_id: string) => {
    const hasAction = source_type === "next_action" || source_type === "capture_post_call_action";
    return {
      auto_settled: false,
      item_id,
      source_type,
      source_id,
      source_version: "v1",
      source_state: "needs_attention",
      title: `Synthetic ${source_type}`,
      activity_at: "2026-10-30T12:00:00Z",
      hold_until: null,
      unseen: false,
      disposition: "inbox",
      snoozed_until: null,
      explicit_unsettle: false,
      section: "inbox",
      base_version: "opaque:1",
      context_label: "Demo practice with a long owning deal name",
      due_on: "2026-11-05",
      open_url:
        source_type === "capture_session" || source_type === "capture_post_call_action"
          ? "/calls"
          : source_type === "notification"
            ? "/updates"
            : null,
      kind_label: "Task",
      merged_source_ids: ["00000000-0000-0000-0000-000000000002"],
      action_id: hasAction ? "00000000-0000-0000-0000-000000000002" : null,
      action_version: hasAction ? 7 : null,
      deal_id:
        source_type === "capture_session" || source_type === "email_proposal"
          ? null
          : "00000000-0000-0000-0000-000000000001",
    };
  };
  const items = [
    card("next_action:t1", "next_action", "t1"),
    card("capture_session:s1", "capture_session", "s1"),
    card("capture_post_call_action:a1", "capture_post_call_action", "a1"),
    card("email_proposal:p1", "email_proposal", "p1"),
    card("notification:n1", "notification", '["deal","d1"]'),
  ];
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-inbox" } }),
  );
  await page.route("**/mcp", async (route) => {
    const body: unknown = route.request().postDataJSON();
    assert.ok(typeof body === "object" && body !== null && "params" in body);
    const { params } = body;
    assert.ok(typeof params === "object" && params !== null);
    const name = "name" in params ? params.name : undefined;
    if (name === "read-home-inbox-v5" || name === "read-home-inbox-v4")
      return route.fulfill({
        json: { result: { content: [{ type: "text", text: JSON.stringify({ error: "unknown_tool" }) }] } },
      });
    const payload =
      name === "read-home-inbox-v3"
        ? {
            ok: true,
            schema_version: "home-inbox.v3",
            truncated: false,
            limit: 1000,
            working_collapsed: true,
            auto_settle_enabled: true,
            items,
          }
        : { ok: true };
    await route.fulfill({ json: { result: { content: [{ type: "text", text: JSON.stringify(payload) }] } } });
  });
  const [nextAction] = items;
  assert.ok(nextAction);
  for (const [itemId, href] of [
    ["next_action:t1", `/deals?deal=${nextAction.deal_id}`],
    ["capture_session:s1", "/calls"],
    ["capture_post_call_action:a1", "/calls"],
    ["notification:n1", `/deals?deal=${nextAction.deal_id}`],
    ["email_proposal:p1", null],
  ] as const) {
    await page.goto(`${server.url}/inbox/card/${encodeURIComponent(itemId)}?mode=live`);
    await expect(page.locator('[data-current="true"]')).toHaveCount(1);
    const link = page.locator('[data-current="true"]').locator(".inbox-source");
    if (href) await expect(link).toHaveAttribute("href", href);
    else await expect(link).toHaveCount(0);
  }
});
