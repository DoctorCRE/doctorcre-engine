import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { TestContext } from "node:test";
import test, { after, before } from "node:test";
import { buildArtifact } from "../scripts/artifact.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { chromium } from "./browser-harness.mjs";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";
import { required } from "./test-values.ts";

let outDir: string;
before(async () => {
  outDir = await temporaryDirectory("inbox-workspace-");
  await buildArtifact({ root: process.cwd(), outDir });
});
after(async () => {
  if (outDir) await rm(outDir, { recursive: true, force: true });
});
const title = "Synthetic overdue lease with a long title for the single attention workspace";
const deal = {
  id: "synthetic-deal",
  name: title,
  owner: "joe",
  phase: "legal",
  operating_state: "active",
  next_step: "Call synthetic owner",
  next_date: "2020-01-01",
};
const item = {
  auto_settled: false,
  item_id: "synthetic-action",
  source_type: "next_action",
  source_id: "synthetic-action",
  source_version: "v1",
  source_state: "needs_attention",
  title,
  activity_at: "2026-10-30T12:00:00Z",
  hold_until: null,
  unseen: false,
  disposition: "inbox",
  snoozed_until: null,
  explicit_unsettle: false,
  section: "inbox",
  base_version: "opaque:1",
  context_label: title,
  due_on: deal.next_date,
  open_url: null,
  kind_label: "Task",
  merged_source_ids: [],
  action_id: "00000000-0000-0000-0000-000000000002",
  action_version: 1,
  deal_id: null,
};

type WorkspaceItem = typeof item;
type OpenOptions = {
  path?: string;
  width?: number;
  theme?: string;
  saved?: string;
  inboxError?: boolean;
  pending?: boolean;
  items?: WorkspaceItem[];
};

async function open(
  t: TestContext,
  {
    path = "/inbox",
    width = 1280,
    theme = "light",
    saved = "open",
    inboxError = false,
    pending = false,
    items = [item],
  }: OpenOptions = {},
) {
  const server = await fixtureServer({ root: join(outDir, "site") });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height: width < 760 ? 640 : 900 },
    isMobile: width < 760,
    timezoneId: "America/Chicago",
  });
  const binding = createHash("sha256")
    .update(JSON.stringify(["joe", "synthetic"]))
    .digest("hex");
  await page.addInitScript(
    ({ theme, path, saved, binding }) => {
      localStorage.setItem("doctorcre-session-binding-v1", binding);
      localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
      localStorage.setItem(`doctorcre:sidebar:${path}`, saved);
      localStorage.setItem(`doctorcre:today:${location.pathname}`, saved);
    },
    { theme, path, saved, binding },
  );
  let signedOut = false;
  await page.route("**/auth/session", (route) =>
    route.fulfill(
      signedOut
        ? { status: 401, json: { error: "signed_out" } }
        : { json: { actor: { slug: "joe" }, csrf_token: "synthetic" } },
    ),
  );
  await page.route("**/auth/signout", (route) => {
    signedOut = true;
    return route.fulfill({ status: 401, json: { error: "signed_out" } });
  });
  let releaseInbox: (() => void) | undefined;
  const inboxReady = pending
    ? new Promise<void>((resolve) => {
        releaseInbox = resolve;
      })
    : Promise.resolve();
  await page.route("**/api/engine/home/today", (route) =>
    route.fulfill({
      json: {
        ok: true,
        schema_version: "home-today.v1",
        today: "2026-11-01",
        viewer: "joe",
        meetings: { state: "empty", items: [] },
        reminders: {
          state: "ready",
          upcoming: [],
          late: [{ kind: "step", title, owner: "joe", due_on: deal.next_date, open_url: "/deals?deal=synthetic-deal" }],
        },
      },
    }),
  );
  await page.route("**/pipeline/changes*", (route) => route.fulfill({ json: { events: [], cursor: "end" } }));
  const calls: string[] = [];
  await page.route("**/mcp", async (route) => {
    const { name } = route.request().postDataJSON().params;
    if (["read-home-inbox-v5", "read-home-inbox-v4"].includes(name))
      return route.fulfill({
        json: { result: { content: [{ type: "text", text: JSON.stringify({ error: "unknown_tool" }) }] } },
      });
    calls.push(name);
    if (name === "read-home-inbox-v3") await inboxReady;
    const today = {
      subject_type: "deal",
      subject_id: deal.id,
      subject_name: title,
      what: deal.next_step,
      due_on: deal.next_date,
      owner_partner: "joe",
    };
    const payload =
      name === "deal-room-board"
        ? { actor: "joe", deals: [deal] }
        : name === "morning-brief"
          ? {
              sponsor: "joe",
              sections: {
                today: { state: "ready", items: [today] },
                deals: { state: "ready", items: [deal] },
                loops: { state: "empty", items: [] },
              },
            }
          : name === "read-home-inbox-v3"
            ? inboxError
              ? { ok: false, error: "read_limit_exceeded" }
              : {
                  ok: true,
                  schema_version: "home-inbox.v3",
                  truncated: false,
                  limit: 1000,
                  items,
                  working_collapsed: true,
                  auto_settle_enabled: true,
                }
            : { ok: true, events: [], cursor: "end", items: [], counts: {}, suggestions: [], enabled: false };
    return route.fulfill({ json: { result: { content: [{ type: "text", text: JSON.stringify(payload) }] } } });
  });
  await page.goto(`${server.origin}${path}?mode=live`);
  await page.locator("#appLayout").waitFor({ state: "attached" });
  return { page, calls, releaseInbox };
}

for (const width of [1280, 390])
  for (const theme of ["light", "dark"]) {
    for (const path of ["/inbox", "/inbox.html", "/inbox/card/synthetic-action"]) {
      test(`one Inbox attention list at ${path}, ${width}, ${theme}`, async (t) => {
        const { page } = await open(t, { path, width, theme });
        const row = page.locator('[data-inbox-row="synthetic-action"]');
        await row.waitFor();
        assert.equal(await page.locator("#appToday").count(), 0);
        assert.deepEqual(await page.getByRole("heading", { level: 1 }).allTextContents(), ["Inbox"]);
        await page.getByText(/^Updated \d/).waitFor();
        assert.ok(
          required(await row.boundingBox()).y < 160,
          "the first task starts immediately under the command band",
        );
        assert.equal(await page.getByRole("heading", { name: title, exact: true }).count(), 1);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      });
    }
  }

test("a 320px touch Inbox fits multiple tasks and keeps their actions tappable", async (t) => {
  const titles = ["Confirm tour follow-up", "Request the lease draft", "Send updated site options"];
  const items = titles.map((title, index) => ({
    ...item,
    title,
    item_id: `task-${index}`,
    source_id: `task-${index}`,
    context_label: "Sample Clinic",
    action_id: `00000000-0000-0000-0000-00000000001${index}`,
  }));
  const { page } = await open(t, { width: 320, items });
  assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true);
  const headings = page.getByRole("heading", { level: 3 });
  await headings.last().waitFor();
  const navigation = required(await page.getByRole("navigation", { name: "Phone navigation" }).boundingBox());
  const lastTitle = required(await headings.last().boundingBox());
  assert.ok(lastTitle.y + lastTitle.height < navigation.y, "three tasks are readable before scrolling");
  const snooze = page.getByRole("button", { name: "Snooze", exact: true }).first();
  const target = required(await snooze.boundingBox());
  assert.ok(target.width >= 44 && target.height >= 44);
  await snooze.tap();
  await page.getByRole("dialog").filter({ hasText: "Snooze" }).waitFor();
});

test("Inbox clears the workspace on sign-out", async (t) => {
  const { page } = await open(t, { saved: "closed" });
  await page.locator('[data-inbox-row="synthetic-action"]').waitFor();
  await page.locator("#selfAvatar").click();
  await page.locator("#accountSignOut").click();
  await page.locator("#appLayout").waitFor({ state: "detached" });
  assert.equal(await page.getByText(title, { exact: true }).count(), 0);
});

test("Inbox loading preserves one workspace until its read resolves", async (t) => {
  const { page, releaseInbox } = await open(t, { width: 390, pending: true });
  assert.equal(await page.locator("[data-inbox-row]").count(), 0);
  await page.getByRole("status").filter({ hasText: "Loading your inbox" }).waitFor();
  assert.equal(await page.locator("#appToday").count(), 0);
  required(releaseInbox)();
  await page.locator('[data-inbox-row="synthetic-action"]').waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

test("Inbox read error stays in the same workspace", async (t) => {
  const { page } = await open(t, { inboxError: true });
  await page.getByRole("alert").filter({ hasText: "Inbox unavailable" }).waitFor();
  assert.equal(await page.locator("#appToday").count(), 0);
});

for (const path of ["/", "/deals", "/calendar", "/vendors", "/relationships"])
  test(`${path} uses the shared shell without the retired Today drawer`, async (t) => {
    const { page } = await open(t, { path });
    assert.equal(await page.locator("#appToday").count(), 0);
    assert.equal(await page.locator("#appTodayToggle").count(), 0);
  });
