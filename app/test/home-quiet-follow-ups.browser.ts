import assert from "node:assert/strict";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { buildArtifact } from "../scripts/artifact.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { chromium } from "./browser-harness.mjs";
import { ownedFixtureServer } from "./fixture-probe.ts";

let server: Awaited<ReturnType<typeof ownedFixtureServer>>;
before(async () => {
  const outDir = temporaryDirectory("home-quiet-follow-ups-");
  await buildArtifact({ root: process.cwd(), outDir });
  server = await ownedFixtureServer({ root: join(outDir, "site") });
});
after(() => server?.close());

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const step = {
  item_id: `next_action:${id(1)}`,
  card_id: `next_action:${id(1)}`,
  source_type: "next_action",
  source_id: id(1),
  source_version: "1",
  base_version: "1:0:inbox",
  source_state: "needs_attention",
  title: "Send the sample floor plan",
  why: "The sample practice asked for it",
  primary_action: "Mark done",
  activity_at: "2026-11-24T15:00:00.000Z",
  completed_at: null,
  due_on: null,
  hold_until: null,
  snoozed_until: null,
  disposition: "inbox",
  section: "inbox",
  unseen: false,
  context_label: "Example Dental",
  open_url: `/deals?deal=${id(99)}&focus=next-step&step=${id(1)}`,
  deal_id: id(99),
  kind_label: "Task",
  action_id: id(1),
  action_version: 1,
  merged_source_ids: [id(1)],
  waiting_version: 0,
  waiting_on: null,
  source_activity: null,
  undo_completion: false,
  returns_at: null,
  waiting_reason: null,
  days_late: null,
  late_label: null,
  tile: "reminders",
};
const email = {
  ...step,
  item_id: `suggestion:${id(2)}`,
  card_id: `suggestion:${id(2)}`,
  source_type: "email_proposal",
  source_id: id(2),
  title: "Send your reply to the sample practice",
  action_id: null,
  action_version: null,
  deal_id: null,
  open_url: null,
  kind_label: "Suggestion",
  primary_action: "Review suggestions",
  tile: "inbox",
  merged_source_ids: [id(2)],
};
const quiet = {
  subject_type: "lead",
  subject_id: id(3),
  party_id: id(4),
  name: "Demo Coastal Ortho",
  contact: {
    name: "Demo Coastal Ortho",
    kind: "company",
    email: "office@example.test",
    vertical: null,
    company: null,
    location: "Tampa, FL",
  },
  owner: "joe",
  last_contact_on: "2026-09-14",
  last_contact_kind: "call",
  last_contact_summary: "Talked through a second location",
  days_overdue: 155,
  due_on: "2026-06-23",
  open_url: `/leads?lead=${id(3)}`,
};
const vendor = {
  ...quiet,
  last_contact_kind: "email",
  last_contact_summary: "RE: Fwd: LOI timing",
  last_contact_on: "2026-11-24",
  subject_type: "vendor",
  subject_id: id(6),
  name: "Demo Surveyor",
  contact: { name: "Demo Surveyor", kind: "company", email: null, vertical: null, company: null, location: null },
  days_overdue: 286,
  due_on: "2026-02-12",
  open_url: `/vendors?vendor=${id(6)}`,
};
const title = "Demo Coastal Ortho · Tampa, FL";
const vendorTitle = "Demo Surveyor";

async function openHome(browser: Awaited<ReturnType<typeof chromium.launch>>, width = 1440) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, timezoneId: "America/Chicago" });
  const page = await context.newPage();
  await page.clock.setFixedTime(new Date("2026-11-25T16:00:00Z"));
  await page.addInitScript(() =>
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ walkthroughSeen: { joe: true } })),
  );
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route(
    (url) => url.pathname === "/" && url.searchParams.get("mode") === "live",
    async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace("<html ", "<html data-home-today-from-engine ");
      await route.fulfill({ response, body });
    },
  );
  await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
    route.fulfill({
      json: {
        ok: true,
        schema_version: "home-inbox.v6",
        doc_notes: { cleared: [], directions: [] },
        home_mark_drop: true,
        home_proposal_drop: true,
        reminders: { count: 1, items: [step] },
        inbox: { count: 1, items: [email] },
        waiting: { count: 0, items: [] },
        // The second row points off the App, so Home leaves it out.
        quiet_follow_ups: [
          quiet,
          vendor,
          { ...quiet, subject_id: id(5), name: "Demo Offsite", open_url: "//elsewhere.example" },
        ],
      },
    }),
  );
  await page.route("**/api/engine/home/today", (route) =>
    route.fulfill({
      json: {
        ok: true,
        schema_version: "home-today.v1",
        today: "2026-11-25",
        viewer: null,
        meetings: { state: "ready", items: [] },
      },
    }),
  );
  await page.route("**/api/engine/weekly-reviews?week_of=2026-11-23", (route) =>
    route.fulfill({ json: { items: [] } }),
  );
  await page.route("**/api/engine/lead-management/outreach/partner-cc", (route) =>
    route.fulfill({ json: { cc: "partner+copy@example.test" } }),
  );
  await page.route("**/api/engine/calendar/critical-dates", (route) =>
    route.fulfill({ json: { schema_version: "calendar-critical-dates.v1", critical_dates: [] } }),
  );
  await page.route("**/mcp", async (route) => {
    const call = route.request().postDataJSON();
    const payload =
      call.params.name === "deal-room-board"
        ? { board_from_engine: true, deals: [] }
        : { schema_version: "lead-workspace.v1", generated_at: "2026-11-25T15:00:00Z", leads: [] };
    await route.fulfill({
      json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } },
    });
  });
  await page.goto(`${server.origin}/?mode=live`);
  const region = page.getByRole("region", { name: "Your Moves", exact: true });
  await region.waitFor();
  await region.getByRole("button", { name: title }).waitFor();
  return { page, region };
}

test("Home keeps a quiet lead in Tasks and reserves the Leads filter for outreach drafts", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, region } = await openHome(browser);
  const filters = region.getByRole("group", { name: "Filter Your Moves" }).getByRole("button");
  assert.deepEqual(
    (await filters.allTextContents()).map((text) => text.replace(/\s*\d+$/, "").trim()),
    ["All", "Email", "Tasks", "Leads"],
  );
  assert.equal(await region.getByRole("button", { name: /Demo Offsite/ }).count(), 0, "a malformed row stays out");
  const rows = region.locator(".home-move-row .v2-row-title");
  assert.equal(await rows.count(), 5);

  await filters.filter({ hasText: "Tasks" }).click();
  assert.deepEqual(await rows.allTextContents(), [
    "Send the sample floor plan",
    "Weekly opportunities",
    title,
    vendorTitle,
  ]);
  await filters.filter({ hasText: "Email" }).click();
  assert.deepEqual(await rows.allTextContents(), ["Send your reply to the sample practice"]);
  await filters.filter({ hasText: "Leads" }).click();
  await region.getByText("No outreach drafts ready.").waitFor();
  assert.equal(await rows.count(), 0);
  assert.equal(await page.locator('#appShellNavigation a[href="/updates"]').count(), 0, "Updates left the sidebar");
});

test("a quiet lead's pane shows the last contact, Open record in its header, and a written check-in for Doc", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, region } = await openHome(browser);
  await region.getByRole("button", { name: title }).click();
  const pane = page.locator(".home-focus-host .v2-pane");
  await pane.getByRole("heading", { name: title }).waitFor();
  const facts = Object.fromEntries(
    await pane
      .locator(".v2-pane-facts dt")
      .evaluateAll((terms) => terms.map((term) => [term.textContent, term.nextElementSibling?.textContent])),
  );
  assert.equal(facts["Last contact"], "Talked through a second location (call on Sep 14)");
  assert.match(
    await pane.getByRole("textbox", { name: "Message", exact: true }).inputValue(),
    /Hi Demo Coastal Ortho team,/,
  );
  assert.match(
    (await pane.getByRole("link", { name: "Open in Mail" }).getAttribute("href")) ?? "",
    /^mailto:office@example.test/,
  );
  assert.equal(facts.Due, undefined, "a nudge has no due date");

  const band = pane.locator(".v2-pane-band");
  assert.equal(await band.locator(".v2-segmented").count(), 0, "no Details and Doc switch beside inline Ask Doc");
  const open = band.getByRole("link", { name: "Open record" });
  assert.equal(await open.getAttribute("href"), quiet.open_url);
  const [bandBox, openBox] = await Promise.all([band.boundingBox(), open.boundingBox()]);
  assert.ok(bandBox && openBox);
  assert.ok(
    bandBox.x + bandBox.width - (openBox.x + openBox.width) <= 24,
    "the only header control sits at the trailing edge",
  );
  assert.equal(
    await pane.getByRole("textbox", { name: "Ask Doc", exact: true }).inputValue(),
    "Want me to check in with an email?",
  );
});

test("quiet leads and vendors join Today in the one feed, never Overdue, and still open", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, region } = await openHome(browser);
  const headings = await region.locator(".home-group-heading").allTextContents();
  assert.deepEqual(
    headings.map((text) => text.replace(/\s*\d+$/, "").trim()),
    ["Today"],
    "no Overdue group or separate Nudges section for contacts that only went quiet",
  );
  const today = region.locator("section.home-move-group").filter({ hasText: "Today" });
  assert.deepEqual((await today.locator(".v2-row-title").allTextContents()).slice(-2), [title, vendorTitle]);
  assert.deepEqual((await today.locator(".v2-tag").allTextContents()).slice(-2), ["Lead", "Vendor Nurture"]);
  assert.equal(await region.getByText(/days? late/).count(), 0, "a quiet contact never reads as late");
  assert.equal(await region.locator(".home-move-due.urgent").count(), 0);

  await region.getByRole("button", { name: vendorTitle }).click();
  const pane = page.locator(".home-focus-host .v2-pane");
  await pane.getByRole("heading", { name: vendorTitle }).waitFor();
  const labels = await pane.locator(".v2-pane-facts dt").allTextContents();
  assert.deepEqual(labels, ["Why reach out", "Last contact"]);
  assert.equal(await pane.getByText("LOI timing (email yesterday)", { exact: true }).count(), 1);
  assert.equal(await pane.getByText(/days? late/).count(), 0);
  assert.equal(await pane.getByRole("link", { name: "Open record" }).getAttribute("href"), vendor.open_url);
});

test("local email keeps separate previews, briefs and undo per move without a send action", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, region } = await openHome(browser);
  const pane = page.locator(".home-focus-host");
  const button = (name: string) => pane.getByRole("button", { name, exact: true });
  const message = pane.getByRole("textbox", { name: "Message", exact: true });
  const brief = pane.getByLabel("Email instructions");
  await page.route("**/doc/email-rewrites", (route) => {
    const data = route.request().postDataJSON();
    assert.equal(data.target.kind, "local");
    assert.equal(data.instruction, "Warmer");
    return route.fulfill({ status: 202, json: { id: data.idempotency_key } });
  });
  await page.route("**/doc/email-rewrites/*", (route) =>
    route.fulfill({ json: { state: "answered", subject: "Visit", body: "Lunch?" } }),
  );
  await region.getByRole("button", { name: title }).click();
  const ask = pane.getByRole("textbox", { name: "Ask Doc", exact: true });
  const note = pane.getByRole("textbox", { name: "Leave note", exact: true });
  await ask.fill("Question about the move");
  await button("Leave note").click({ timeout: 4000 });
  await note.fill("Make a private note");
  await button("Email").click();
  await message.fill("Local copy");
  await brief.fill("Keep this idea");
  await button("Ask").click();
  assert.equal(await ask.inputValue(), "Question about the move");
  await button("Leave note").click();
  assert.equal(await note.inputValue(), "Make a private note");
  await button("Email").click();
  await button("Warmer").click();
  await button("Undo").waitFor();
  assert.equal(await brief.inputValue(), "Keep this idea");
  assert.equal(await message.inputValue(), "Lunch?");
  await region.getByRole("button", { name: vendorTitle }).click();
  await button("Email").click();
  assert.equal(await brief.inputValue(), "");
  await message.fill("Vendor copy");
  await region.getByRole("button", { name: title }).click();
  await button("Email").click();
  assert.equal(await message.inputValue(), "Lunch?");
  await button("Undo").click();
  assert.equal(await message.inputValue(), "Local copy");
  assert.equal(await brief.inputValue(), "Keep this idea");
  assert.equal(await button("Send reply").count(), 0);
  await button("Copy draft").waitFor();
  await pane.getByRole("link", { name: "Open in Mail" }).waitFor();
});
