import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect, type Page } from "@playwright/test";
import type { Voice, VoiceChange } from "../../shared/doc-voice-wire.ts";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { chromium } from "./browser-harness.ts";
import { homeReminder, homeReminderDashboard } from "./fixtures/home-reminder.ts";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";

Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });

const standingPath = "/api/engine/doc/standing-jobs";
const chatId = "00000000-0000-4000-8000-000000000011";
const jobId = "00000000-0000-4000-8000-000000000012";
const runId = "00000000-0000-4000-8000-000000000013";
const at = "2026-11-27T15:00:00Z";
const resultChatId = "00000000-0000-4000-8000-000000000014";

async function settingsFixture(
  t: TestContext,
  width: number,
  respond: (request: Request) => Promise<Response>,
  actor: () => "joe" | "dell" | null = () => "joe",
  readOnly = false,
) {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: {
        async fetch(request: Request) {
          if (new URL(request.url).pathname === "/auth/session") {
            const slug = actor();
            return slug
              ? Response.json({ actor: { slug }, csrf_token: `${slug}-test`, read_only: readOnly })
              : new Response(null, { status: 401 });
          }
          return respond(request);
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height: width === 390 ? 844 : 900 },
    hasTouch: width === 390,
  });
  await page.goto(`${server.origin}/settings?mode=live`);
  return page;
}

test("Theme changes are available to a read-only partner and make no Engine writes", async (t) => {
  const writes: string[] = [];
  const page = await settingsFixture(
    t,
    390,
    async (request) => {
      if (!["GET", "HEAD"].includes(request.method)) writes.push(new URL(request.url).pathname);
      return new Response(null, { status: 404 });
    },
    () => "joe",
    true,
  );
  const paper = page.getByRole("radio", { name: "Matte Paper" });
  await paper.check();
  await expect(page.locator("html")).toHaveAttribute("data-palette", "matte-paper");
  await page.reload();
  await expect(paper).toBeChecked();
  assert.deepEqual(writes, []);
});

test("Settings asks for a Google confirmation before making a new link code", async (t) => {
  const reauthUrl = "/auth/reauth?return_to=%2Fsettings";
  let stale = true;
  const writes: string[] = [];
  const page = await settingsFixture(t, 1440, async (request) => {
    const { pathname } = new URL(request.url);
    if (request.method === "POST") writes.push(pathname);
    if (pathname === "/api/engine/doc/link" && request.method === "GET")
      return Response.json({ status: "not_set_up", backend: null });
    if (pathname === "/api/engine/doc/link" && stale)
      return Response.json({ error: "reauth_required", reauth_url: reauthUrl }, { status: 403 });
    if (pathname === "/api/engine/doc/link") return Response.json({ credential: "a".repeat(43) }, { status: 201 });
    return Response.json({}, { status: 404 });
  });
  const section = page.getByRole("region", { name: "Doc link" });
  await section.getByRole("button", { name: "Make link code" }).click();
  const confirm = section.getByRole("link", { name: "Confirm with Google" });
  await expect(confirm).toHaveAttribute("href", reauthUrl);
  await expect(section).toContainText("Confirm with Google to make a link code.");
  await expect(section).not.toContainText("Couldn't make a link code.");
  stale = false;
  await section.getByRole("button", { name: "Make link code" }).click();
  await expect(section.getByText("a".repeat(43))).toBeVisible();
  await expect(confirm).toHaveCount(0);
  assert.deepEqual(writes, ["/api/engine/doc/link", "/api/engine/doc/link"]);
});

test("Settings displays Doc link version, providers, and synced folder status", async (t) => {
  const folder = {
    link_id: "00000000-0000-4000-8000-000000000104",
    canonical_root: "/fixture/Example Synced Folder",
    status: "ready",
  };
  const claude = { provider: "claude", readiness: "ready", models: [] };
  const codex = { provider: "codex", readiness: "signed_out", models: [] };
  const health = {
    status: "ready",
    backend: "claude",
    protocol: { installed: 6, expected: 6 },
    local_folder: folder,
    choice: { first: { provider: "claude", model: null, effort: null }, second: null },
    providers: [claude, codex],
  };
  let payload: object = health;
  const page = await settingsFixture(t, 390, async (request) =>
    new URL(request.url).pathname === "/api/engine/doc/link"
      ? Response.json(payload)
      : Response.json({}, { status: 404 }),
  );
  const section = page.getByRole("region", { name: "Doc link" });
  const refresh = section.getByRole("button", { name: "Refresh Doc status" });
  await expect(section.getByText("Doc is ready on your Mac.")).toBeVisible();
  await expect(section.getByText(/Doc link version|Engine expects/i)).toHaveCount(0);
  await expect(section.getByText("Claude Code · Ready")).toBeVisible();
  await expect(section.getByText("Codex · Sign in on your Mac")).toBeVisible();
  await expect(section.getByText(folder.canonical_root)).toBeVisible();
  await expect(section.getByText("Ready", { exact: true })).toBeVisible();

  const { local_folder: _folder, ...healthWithoutFolder } = health;
  payload = healthWithoutFolder;
  await refresh.click();
  await expect(section.getByText(/No folder connected\./)).toBeVisible();
  await expect(section.getByText(/No synced folder/i)).toHaveCount(0);

  payload = { ...health, local_folder: { status: "unconfigured" } };
  await refresh.click();
  await expect(section.getByText(/No folder connected\./)).toBeVisible();

  payload = { ...health, protocol: { installed: 5, expected: 6 }, providers: [claude], local_folder: null };
  await refresh.click();
  const warning = section.getByRole("alert");
  await expect(warning).toContainText("Doc needs an update on your Mac");
  await expect(warning).toContainText("bash scripts/install-doc-link.sh --refresh");
  await expect(warning.getByRole("link")).toHaveAttribute("href", /#refresh-doc-link$/);
  await expect(section.getByText("Codex · Not configured")).toBeVisible();
  await expect(section.getByText(/No folder connected\./)).toBeVisible();

  const raw = "raw fixture CLI output";
  const credential = "made-up fixture credential";
  payload = {
    ...health,
    status: "unavailable",
    reason: raw,
    credential,
    local_folder: { ...folder, status: "folder_not_writable" },
  };
  await refresh.click();
  await expect(section.getByText("Doc cannot start chat on your Mac right now.")).toBeVisible();
  await expect(section.getByText("Doc cannot write to this folder.")).toBeVisible();
  await expect(section).not.toContainText(raw);
  await expect(section).not.toContainText(credential);

  payload = { status: "mac_off", backend: "claude" };
  await refresh.click();
  await expect(section.getByText("Doc answers when your Mac is on.")).toBeVisible();
  await expect(section.getByText(/Doc link version|Engine expects/i)).toHaveCount(0);
  await expect(section.getByText("Claude Code · Status unreported")).toBeVisible();
  await expect(section.getByText(/No folder connected\./)).toBeVisible();
  await expect(warning).toHaveCount(0);
});

test("Standing jobs saves, pauses and runs the exact schedule and chat at desktop and phone widths", async (t) => {
  for (const width of [1440, 390]) {
    await t.test(`${width}px`, async (t) => {
      const instruction = "Summarize the example deal";
      const weekly = {
        instruction,
        schedule: { kind: "weekly", weekdays: [1, 5], time: "09:00" },
        destination: { kind: "existing_chat", conversation_id: chatId },
        paused: false,
      };
      const once = {
        ...weekly,
        schedule: { kind: "once", start_on: "2026-12-01", start_time: "10:30" },
        destination: { kind: "new_chat" },
        paused: true,
      };
      const completed = {
        id: runId,
        job_version: 1,
        instruction,
        destination: weekly.destination,
        scheduled_for: at,
        skipped: 2,
        queued_at: at,
        finished_at: at,
        result_conversation_id: chatId,
        state: "completed",
      };
      const queued = {
        ...completed,
        job_version: 3,
        destination: once.destination,
        scheduled_for: null,
        skipped: 0,
        finished_at: null,
        result_conversation_id: null,
        state: "queued",
      };
      let jobs: unknown[] = [];
      let refusedPage = false;
      const changes: unknown[] = [];
      const manualRuns: unknown[] = [];
      const page = await settingsFixture(t, width, async (request) => {
        const { pathname, searchParams } = new URL(request.url);
        switch (pathname) {
          case "/api/engine/doc/link":
            return Response.json({ status: "not_set_up", backend: null });
          case "/api/engine/doc/conversations":
            if (searchParams.get("before") === resultChatId && !refusedPage) {
              refusedPage = true;
              return Response.json({}, { status: 503 });
            }
            return Response.json(
              searchParams.get("before") === resultChatId
                ? { conversations: [{ id: chatId, title: "Example planning", created_at: at }], next_before: null }
                : {
                    conversations: [{ id: resultChatId, title: "Example notes", created_at: at }],
                    next_before: resultChatId,
                  },
            );
          case standingPath:
            if (request.method === "GET") return Response.json({ jobs });
            assert.equal(request.method, "POST");
            assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
            changes.push(await request.json());
            jobs = [{ ...weekly, id: jobId, version: 1, last_run: completed }];
            return Response.json({ job: jobs[0] });
          case `${standingPath}/${jobId}`: {
            assert.equal(request.method, "POST");
            assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
            changes.push(await request.json());
            if (changes.length === 4) {
              jobs = [
                { ...once, instruction: "Check tomorrow’s appointments", id: jobId, version: 4, last_run: completed },
              ];
              return Response.json({}, { status: 409 });
            }
            jobs = [
              changes.length === 2
                ? { ...weekly, paused: true, id: jobId, version: 2, last_run: completed }
                : { ...once, id: jobId, version: 3, last_run: completed },
            ];
            return Response.json({ job: jobs[0] });
          }
          case `${standingPath}/${jobId}/run-now`:
            assert.equal(request.method, "POST");
            assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
            manualRuns.push(await request.json());
            jobs = [{ ...once, id: jobId, version: 3, last_run: queued }];
            if (manualRuns.length === 1) return Response.json({}, { status: 503 });
            return Response.json({ occurrence: queued });
          default:
            return Response.json({}, { status: 404 });
        }
      });
      const jobsSection = page.getByRole("region", { name: "Standing jobs" });
      const openOn = page.getByRole("combobox", { name: "Open on", exact: true });
      await openOn.selectOption("/calendar");
      await expect(jobsSection.getByText("No standing jobs.")).toBeVisible({ timeout: 4000 });
      await expect(page.getByRole("button", { name: "Make link code" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Notifications" })).toBeVisible();
      await jobsSection.getByRole("button", { name: "Add standing job" }).click();
      const preset = jobsSection.getByLabel("Start with a brief");
      await preset.selectOption("decisions");
      await expect(jobsSection.getByLabel("Instruction")).toHaveValue(
        "Every weekday, show my five most important decisions, why each matters and who has the next move.",
      );
      await preset.selectOption("mail");
      await expect(jobsSection.getByLabel("Instruction")).toHaveValue(
        "Go through my five most important emails: who needs a reply, what to file.",
      );
      await preset.selectOption("handoffs");
      await expect(jobsSection.getByLabel("Instruction")).toHaveValue(
        "List my five most overdue items with owner and deadline.",
      );
      await preset.selectOption("decisions");
      await expect(jobsSection.getByLabel("Schedule")).toHaveValue("weekly");
      await expect(jobsSection.getByLabel("Monday")).toBeChecked();
      await expect(jobsSection.getByLabel("Saturday")).not.toBeChecked();
      await expect(jobsSection.getByLabel("Time (Central)")).toHaveValue("08:00");
      assert.equal(changes.length, 0);
      await jobsSection.getByRole("button", { name: "Cancel" }).click();
      await jobsSection.getByRole("button", { name: "Add standing job" }).click();
      await expect(jobsSection.getByLabel("Instruction")).toHaveValue("");
      await jobsSection.getByLabel("Instruction").fill(instruction);
      await expect(preset).toBeDisabled();
      await jobsSection.getByLabel("Schedule").selectOption("weekly");
      await jobsSection.getByLabel("Time (Central)").fill("09:00");
      await jobsSection.getByRole("button", { name: "Save job" }).click();
      await expect(jobsSection.getByRole("alert")).toHaveText("Choose at least one day.");
      assert.equal(changes.length, 0);
      await jobsSection.getByLabel("Monday").check();
      await jobsSection.getByLabel("Friday").check();
      await jobsSection.getByLabel("Time (Central)").fill("09:00");
      await jobsSection.getByLabel("Deliver to").selectOption("existing_chat");
      await jobsSection.getByRole("button", { name: "More chats" }).click();
      const picker = jobsSection.getByLabel("Choose a chat");
      await expect(picker.locator("option", { hasText: "Example notes" })).toHaveCount(1);
      await jobsSection.getByRole("button", { name: "Retry loading chats" }).click();
      await picker.selectOption(chatId);
      await expect(picker.locator("option", { hasText: "Example notes" })).toHaveCount(1);
      await jobsSection.getByRole("button", { name: "Save job" }).click();
      await expect(jobsSection.getByText("2 missed runs skipped")).toBeVisible();
      await expect(jobsSection.getByRole("link", { name: "Open last result" })).toHaveAttribute(
        "href",
        `/doc-chats?chat=${chatId}`,
      );
      await jobsSection.getByRole("button", { name: "Pause" }).click();
      await expect(jobsSection.getByRole("button", { name: "Resume" })).toBeVisible();
      await jobsSection.getByRole("button", { name: "Edit" }).click();
      await expect(jobsSection.getByLabel("Choose a chat")).toHaveValue(chatId);
      await jobsSection.getByLabel("Schedule").selectOption("once");
      await jobsSection.getByLabel("Date (Central)").fill("2026-12-01");
      await jobsSection.getByLabel("Time (Central)").fill("10:30");
      await jobsSection.getByLabel("Deliver to").selectOption("new_chat");
      await jobsSection.getByRole("button", { name: "Save job" }).click();
      await expect(jobsSection.getByText(/Dec 1, 2026/)).toBeVisible();
      assert.deepEqual(changes, [weekly, { ...weekly, version: 1, paused: true }, { ...once, version: 2 }]);

      const runNow = jobsSection.getByRole("button", { name: "Run now" });
      await runNow.click();
      await expect(jobsSection.getByRole("status")).toContainText("Try again");
      await runNow.click();
      await expect(jobsSection.getByText(/Last run · Queued/)).toBeVisible();
      await expect(runNow).toBeDisabled();
      assert.equal(manualRuns.length, 2);
      assert.match(JSON.stringify(manualRuns[0]), /^\{"idempotency_key":"[0-9a-f-]{36}"\}$/);
      assert.deepEqual(manualRuns[0], manualRuns[1]);

      jobs = [
        {
          ...once,
          id: jobId,
          version: 3,
          last_run: { ...queued, state: "completed", finished_at: at, result_conversation_id: resultChatId },
        },
      ];
      await page.reload();
      await expect(openOn).toHaveValue("/calendar");
      await expect(runNow).toBeEnabled();
      await expect(jobsSection.getByRole("link", { name: "Open last result" })).toHaveAttribute(
        "href",
        `/doc-chats?chat=${resultChatId}`,
      );
      await jobsSection.getByRole("button", { name: "Edit" }).click();
      await jobsSection.getByLabel("Instruction").fill("Try a stale edit");
      await jobsSection.getByRole("button", { name: "Save job" }).click();
      await expect(jobsSection.getByRole("status")).toHaveText("This job changed. Open it again to edit.");
      await expect(jobsSection.getByText("Check tomorrow’s appointments")).toBeVisible();
      assert.equal(await jobsSection.evaluate((node) => node.scrollWidth <= node.clientWidth), true);
    });
  }
});

test("Assistant saves personal action choices and reads owner locks for both partners at both widths", async (t) => {
  for (const width of [1440, 390]) {
    await t.test(`${width}px`, async (t) => {
      const path = "/api/engine/doc/action-preferences";
      let actor: "joe" | "dell" = "joe";
      let joeFiling = "current_rules";
      let nextStepLocked = false;
      const writes: unknown[] = [];
      const page = await settingsFixture(
        t,
        width,
        async (request) => {
          switch (new URL(request.url).pathname) {
            case standingPath:
              return Response.json({ jobs: [] });
            case "/api/engine/doc/preferences":
              return Response.json({
                preferences: [
                  {
                    key: "draft_length",
                    label: "Draft length",
                    scope: "personal",
                    value: "standard",
                    default_value: "standard",
                    saved: false,
                    options: [{ value: "standard", label: "Standard" }],
                  },
                ],
              });
            case path:
              if (request.method === "GET") {
                return Response.json({
                  preferences: [
                    {
                      action_kind: "filing",
                      choice: actor === "joe" ? joeFiling : "current_rules",
                      locked: false,
                      fixed: false,
                    },
                    {
                      action_kind: "next_step",
                      choice: nextStepLocked ? "always_ask" : "current_rules",
                      locked: nextStepLocked,
                      fixed: false,
                    },
                    { action_kind: "send_email", choice: "always_ask", locked: false, fixed: true },
                  ],
                });
              }
              assert.equal(request.method, "POST");
              assert.equal(request.headers.get("x-carr-csrf"), `${actor}-test`);
              {
                const edit = await request.json();
                writes.push(edit);
                if (edit.action_kind === "next_step") {
                  nextStepLocked = true;
                  return Response.json({ error: "locked" }, { status: 409 });
                }
                joeFiling = edit.choice;
                return Response.json({ ok: true });
              }
            default:
              return Response.json({}, { status: 404 });
          }
        },
        () => actor,
      );
      const section = page.getByRole("region", { name: "Assistant", exact: true });
      const openOn = page.getByRole("combobox", { name: "Open on", exact: true });
      const filing = section.getByRole("combobox", { name: "Filing", exact: true });
      const nextSteps = section.getByRole("combobox", { name: "Next steps", exact: true });
      const send = section.getByRole("group", { name: "Sending email", exact: true });
      await openOn.selectOption("/deals");
      await expect(filing).toHaveValue("current_rules", { timeout: 4000 });
      await expect(nextSteps).toHaveValue("current_rules");
      await expect(send.getByText("Always ask", { exact: true })).toBeVisible();
      await expect(send.getByRole("combobox")).toHaveCount(0);
      await expect(send.getByRole("button")).toHaveCount(0);
      await expect(page.getByRole("combobox", { name: "Draft length" })).toHaveValue("standard");

      await filing.selectOption("always_ask");
      assert.equal(writes.length, 0);
      await section.getByRole("button", { name: "Save filing" }).click();
      await expect(section.getByRole("status")).toHaveText("Preference saved.");
      await page.reload();
      await expect(filing).toHaveValue("always_ask");
      await expect(openOn).toHaveValue("/deals");
      await expect(page.getByRole("region", { name: "Standing jobs" })).toBeVisible();

      await nextSteps.selectOption("always_ask");
      await section.getByRole("button", { name: "Save next steps" }).click();
      const locked = section.getByRole("group", { name: "Next steps", exact: true });
      await expect(locked.getByText("Locked by owner")).toBeVisible();
      await expect(locked.getByText("Always ask", { exact: true })).toBeVisible();
      await expect(nextSteps).toHaveCount(0);
      await expect(section.getByRole("status")).toHaveText("Couldn’t save this choice.");
      assert.deepEqual(writes, [
        { action_kind: "filing", choice: "always_ask" },
        { action_kind: "next_step", choice: "always_ask" },
      ]);

      actor = "dell";
      await page.reload();
      await expect(page.getByRole("button", { name: "Dell: account and settings" })).toBeVisible();
      await expect(filing).toHaveValue("current_rules");
      await expect(locked.getByText("Locked by owner")).toBeVisible();
      await expect(locked.getByText("Always ask", { exact: true })).toBeVisible();
      await expect(nextSteps).toHaveCount(0);
      await expect(send.getByText("Always ask", { exact: true })).toBeVisible();
      await expect(openOn).toHaveValue("/deals");
      assert.equal(await section.evaluate((node) => node.scrollWidth <= node.clientWidth), true);
    });
  }
});

test("Standing jobs confirms deletion and uses the latest version after a conflict", async (t) => {
  let version = 3;
  let deleted = false;
  const attempts: unknown[] = [];
  const page = await settingsFixture(t, 390, async (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === standingPath)
      return Response.json({
        jobs: deleted
          ? []
          : [
              {
                id: jobId,
                version,
                last_run: null,
                instruction: "Check the example record",
                schedule: { kind: "weekly", weekdays: [1], time: "09:00" },
                destination: { kind: "new_chat" },
                paused: true,
              },
            ],
      });
    if (pathname === `${standingPath}/${jobId}`) {
      assert.equal(request.method, "DELETE");
      assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
      attempts.push(await request.json());
      if (version === 3) {
        version++;
        return Response.json({ error: "version_conflict" }, { status: 409 });
      }
      deleted = true;
      return new Response(null, { status: 204 });
    }
    return Response.json({}, { status: 404 });
  });
  const jobs = page.getByRole("region", { name: "Standing jobs" });
  const remove = jobs.getByRole("button", { name: "Delete", exact: true });
  const confirm = jobs.getByRole("button", { name: "Delete job", exact: true });
  await remove.click({ timeout: 5000 });
  await jobs.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.deepEqual(attempts, []);
  await remove.click();
  await confirm.click();
  await expect(jobs.getByRole("status")).toContainText("This job changed");
  await remove.click();
  await confirm.click();
  await expect(jobs.getByText("No standing jobs.")).toBeVisible();
  assert.deepEqual(attempts, [{ version: 3 }, { version: 4 }]);
});

const preferencesPath = "/api/engine/doc/preferences";
const suggestionPath = `${preferencesPath}/suggestion`;
const offer = {
  lesson: "shorter_drafts",
  state: "offered",
  offer_version: "a".repeat(64),
  examples: [
    { kind: "reply", date: "2026-12-14" },
    { kind: "doc_email", date: "2026-12-13" },
    { kind: "daily", date: "2026-12-12" },
  ],
};
const applied = {
  lesson: "shorter_drafts",
  state: "applied",
  applied_revision: "00000000-0000-4000-8000-000000000015",
};

function draftPreferences(value: string, saved = value !== "standard") {
  return Response.json({
    preferences: [
      {
        key: "draft_length",
        label: "Draft length",
        scope: "personal",
        value,
        default_value: "standard",
        saved,
        options: [
          { value: "standard", label: "Standard" },
          { value: "short", label: "Short" },
          { value: "detailed", label: "Detailed" },
        ],
      },
      {
        key: "deal_comparison_format",
        label: "Deal comparison format",
        scope: "team",
        value: "side_by_side_table",
        default_value: "side_by_side_table",
        saved: false,
        options: [
          { value: "side_by_side_table", label: "Side-by-side table" },
          { value: "one_section_per_deal", label: "One section per deal" },
        ],
      },
    ],
  });
}

function docPreferences(page: Page) {
  const section = page.getByRole("region", { name: "Doc preferences", exact: true });
  return {
    section,
    length: section.getByRole("combobox", { name: "Draft length" }),
    offerCard: section.getByRole("region", { name: "Use shorter drafts?" }),
    use: section.getByRole("button", { name: "Use", exact: true }),
    dismiss: section.getByRole("button", { name: "Dismiss", exact: true }),
    undo: section.getByRole("button", { name: "Undo", exact: true }),
    status: section.getByRole("status", { name: "Doc preferences status" }),
  };
}

function readSuggestion(page: Page) {
  return page.waitForResponse(
    (response) => new URL(response.url()).pathname === suggestionPath && response.request().method() === "GET",
  );
}

test("Doc suggestions stay private and Use and Undo survive reload", async (t) => {
  let actor: "joe" | "dell" = "joe";
  let examples = 0;
  let length = "detailed";
  let suggestion: typeof offer | typeof applied | null = null;
  const writes: Record<string, string>[] = [];
  const page = await settingsFixture(
    t,
    390,
    async (request) => {
      const path = new URL(request.url).pathname;
      if (path === preferencesPath) return draftPreferences(actor === "joe" ? length : "standard");
      if (path !== suggestionPath) return new Response(null, { status: 404 });
      if (request.method === "GET") {
        return Response.json({ suggestion: actor === "joe" && examples === 3 ? suggestion : null });
      }
      assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
      const edit = await request.json();
      writes.push(edit);
      if (edit.action === "use") {
        length = "short";
        suggestion = applied;
        return Response.json({ outcome: "used", suggestion });
      }
      assert.equal(edit.action, "undo");
      length = "detailed";
      suggestion = null;
      return Response.json({ outcome: "undone", suggestion });
    },
    () => actor,
  );
  const settings = docPreferences(page);
  await expect(settings.length).toHaveValue("detailed");
  await expect(settings.offerCard).toHaveCount(0);
  examples = 2;
  await Promise.all([readSuggestion(page), page.reload()]);
  await expect(settings.length).toHaveValue("detailed");
  await expect(settings.offerCard).toHaveCount(0);
  examples = 3;
  suggestion = offer;
  actor = "dell";
  await Promise.all([readSuggestion(page), page.reload()]);
  await expect(settings.length).toHaveValue("standard");
  await expect(settings.offerCard).toHaveCount(0);
  actor = "joe";
  await page.reload();
  await expect(settings.offerCard).toHaveCount(1);
  await expect(settings.offerCard.getByRole("heading")).toHaveText("Use shorter drafts?");
  await expect(settings.offerCard.locator("time")).toHaveText(["Dec 14, 2026", "Dec 13, 2026", "Dec 12, 2026"]);
  for (const label of ["Reply edit", "Doc email edit", "Daily outreach edit"]) {
    await expect(settings.offerCard.getByText(label, { exact: true })).toBeVisible();
  }
  for (const [width, height] of [
    [390, 844],
    [1280, 800],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width, height });
    assert.deepEqual(
      await settings.offerCard.evaluate((card) => [
        document.documentElement.scrollWidth - document.documentElement.clientWidth,
        card.scrollWidth - card.clientWidth,
      ]),
      [0, 0],
    );
    if (width === 390) {
      for (const action of [settings.use, settings.dismiss]) {
        const box = await action.boundingBox();
        assert.ok(box && box.width >= 44 && box.height >= 44);
      }
    }
  }
  await settings.length.focus();
  await page.keyboard.press("Tab");
  await expect(settings.section.getByRole("button", { name: "Reset draft length" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(settings.use).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(settings.dismiss).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(settings.section.getByRole("combobox", { name: "Deal comparison format" })).toBeFocused();

  await settings.use.click();
  await expect(settings.length).toHaveValue("short");
  await expect(settings.section.getByText("Short drafts enabled.", { exact: true })).toBeVisible();
  await expect(settings.offerCard).toHaveCount(0);

  actor = "dell";
  await Promise.all([readSuggestion(page), page.reload()]);
  await expect(settings.length).toHaveValue("standard");
  await expect(settings.offerCard).toHaveCount(0);
  await expect(settings.undo).toHaveCount(0);
  actor = "joe";
  await page.reload();
  await expect(settings.undo).toBeVisible();
  await settings.undo.press("Enter");
  await expect(settings.length).toHaveValue("detailed");
  await expect(settings.undo).toHaveCount(0);
  await expect(settings.status).toHaveText("Draft length restored.");
  await expect(settings.status).toBeFocused();
  assert.deepEqual(writes, [
    { action: "use", offer_version: offer.offer_version, idempotency_key: writes[0]?.idempotency_key },
    { action: "undo", applied_revision: applied.applied_revision, idempotency_key: writes[1]?.idempotency_key },
  ]);
  for (const write of writes) assert.match(write.idempotency_key ?? "", /^[0-9a-f-]{36}$/);
  assert.notEqual(writes[0]?.idempotency_key, writes[1]?.idempotency_key);
});

test("Dismissing a Doc suggestion keeps it closed and manual saves work during an outage", async (t) => {
  let dismissed = false;
  let unavailable = false;
  let length = "standard";
  const page = await settingsFixture(t, 1440, async (request) => {
    switch (new URL(request.url).pathname) {
      case preferencesPath:
        if (request.method === "GET") return draftPreferences(length);
        length = (await request.json()).value;
        return Response.json({ ok: true });
      case suggestionPath:
        if (unavailable) return new Response(null, { status: 503 });
        if (request.method === "GET") return Response.json({ suggestion: dismissed ? null : offer });
        {
          const edit = await request.json();
          assert.equal(edit.action, "dismiss");
          assert.equal(edit.offer_version, offer.offer_version);
          assert.match(edit.idempotency_key, /^[0-9a-f-]{36}$/);
          dismissed = true;
          return Response.json({ outcome: "dismissed", suggestion: null });
        }
      default:
        return new Response(null, { status: 404 });
    }
  });
  const settings = docPreferences(page);
  await settings.dismiss.press("Enter");
  await expect(settings.offerCard).toHaveCount(0);
  await expect(settings.status).toHaveText("Suggestion dismissed.");
  await expect(settings.status).toBeFocused();
  await Promise.all([readSuggestion(page), page.reload()]);
  await expect(settings.length).toHaveValue("standard");
  await expect(settings.offerCard).toHaveCount(0);
  unavailable = true;
  await Promise.all([readSuggestion(page), page.reload()]);
  await settings.length.selectOption("detailed");
  await settings.section.getByRole("button", { name: "Save draft length" }).click();
  await expect(settings.status).toHaveText("Preference saved.");
  await expect(settings.length).toHaveValue("detailed");
  await expect(settings.length).toBeEnabled();
});

test("Doc suggestion retries a lost response and refreshes a stale Undo after a second-tab save", async (t) => {
  let length = "standard";
  let suggestion: typeof offer | typeof applied | null = offer;
  const uses: string[] = [];
  const writing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  const page = await settingsFixture(t, 1440, async (request) => {
    const path = new URL(request.url).pathname;
    if (path === preferencesPath) {
      if (request.method === "GET") return draftPreferences(length);
      length = (await request.json()).value;
      suggestion = null;
      return Response.json({ ok: true });
    }
    if (path !== suggestionPath) return new Response(null, { status: 404 });
    if (request.method === "GET") return Response.json({ suggestion });
    const body = await request.text();
    if (JSON.parse(body).action === "undo") {
      assert.equal(JSON.parse(body).applied_revision, applied.applied_revision);
      return Response.json({ error: "version_conflict" }, { status: 409 });
    }
    uses.push(body);
    length = "short";
    suggestion = applied;
    if (uses.length === 1) {
      writing.resolve();
      await release.promise;
    }
    return Response.json({ outcome: "used", suggestion });
  });
  const settings = docPreferences(page);
  await page.route(`**${suggestionPath}`, async (route) => {
    if (route.request().method() === "POST" && uses.length === 0) {
      await route.fetch();
      await route.abort();
    } else {
      await route.continue();
    }
  });
  await settings.use.click();
  await writing.promise;
  try {
    await expect(settings.length).toBeDisabled();
    await expect(settings.dismiss).toBeDisabled();
  } finally {
    release.resolve();
  }
  await expect(settings.status).toContainText("Try again.");
  await settings.use.click();
  await expect(settings.length).toHaveValue("short");
  await expect(settings.undo).toBeEnabled();
  assert.equal(uses.length, 2);
  assert.equal(uses[0], uses[1]);

  const second = await page.context().newPage();
  await second.goto(page.url());
  const other = docPreferences(second);
  await expect(other.length).toHaveValue("short");
  await other.length.selectOption("detailed");
  await other.section.getByRole("button", { name: "Save draft length" }).click();
  await expect(other.status).toHaveText("Preference saved.");
  await expect(other.undo).toHaveCount(0);

  await expect(settings.undo).toBeVisible();
  await settings.undo.press("Enter");
  await expect(settings.length).toHaveValue("detailed");
  await expect(settings.undo).toHaveCount(0);
  await expect(settings.status).toHaveText("This suggestion changed.");
  await expect(settings.status).toBeFocused();
});

test("Sign-out clears Doc suggestion dates and a delayed read cannot restore them", async (t) => {
  let actor: "joe" | null = "joe";
  let delay = false;
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  const page = await settingsFixture(
    t,
    1440,
    async (request) => {
      switch (new URL(request.url).pathname) {
        case preferencesPath:
          return request.method === "POST" ? Response.json({ ok: true }) : draftPreferences("standard");
        case suggestionPath:
          if (delay) {
            started.resolve();
            await release.promise;
          }
          return Response.json({ suggestion: offer });
        case "/auth/signout":
          actor = null;
          return new Response(null, { status: 303, headers: { location: "/" } });
        default:
          return new Response(null, { status: 404 });
      }
    },
    () => actor,
  );
  const settings = docPreferences(page);
  await expect(settings.offerCard.locator("time")).toHaveCount(3);
  const format = settings.section.getByRole("combobox", { name: "Deal comparison format" });
  delay = true;
  await format.selectOption("one_section_per_deal");
  await settings.section.getByRole("button", { name: "Save deal comparison format" }).click();
  await started.promise;
  try {
    await expect(settings.status).toHaveText("Preference saved.");
    await expect(settings.offerCard.locator("time")).toHaveCount(3);
    const cancelled = page.waitForEvent("requestfailed", {
      predicate: (request) => new URL(request.url()).pathname === suggestionPath,
    });
    await page.evaluate(() => dispatchEvent(new Event("doctorcre-session-invalidated")));
    await expect(settings.status).toHaveText("Loading Doc preferences…");
    await expect(settings.offerCard).toHaveCount(0);
    await cancelled;
  } finally {
    release.resolve();
  }
  delay = false;
  await page.reload();
  await expect(settings.offerCard.locator("time")).toHaveCount(3);
  await page.getByRole("button", { name: "Joe: account and settings" }).click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("link", { name: "Sign in again" })).toBeVisible();
  await expect(settings.offerCard).toHaveCount(0);
  await expect(page.getByText("Dec 14, 2026", { exact: true })).toHaveCount(0);
  await expect(settings.undo).toHaveCount(0);
});

test("Home does not fetch or display the Doc suggestion", async (t) => {
  const page = await settingsFixture(t, 1440, async (request) => {
    const path = new URL(request.url).pathname;
    if (path === preferencesPath) return draftPreferences("standard");
    if (path === suggestionPath) return Response.json({ suggestion: offer });
    if (path === "/api/engine/home/inbox") return Response.json(homeReminderDashboard);
    return new Response(null, { status: 404 });
  });
  await expect(docPreferences(page).offerCard).toBeVisible();
  const requests: string[] = [];
  page.on("request", (request) => requests.push(new URL(request.url()).pathname));
  await page.goto(new URL("/?mode=live", page.url()).href);
  await page.locator("#homeRoot[data-home-ready]").waitFor();
  await expect(page.getByRole("heading", { name: homeReminder.title, exact: true })).toBeVisible();
  await expect(page.getByText("Use shorter drafts?", { exact: true })).toHaveCount(0);
  assert.ok(!requests.includes(suggestionPath));
});

const voicePath = "/api/engine/doc/voice";
const mail = {
  joe: { activity_id: chatId, subject: "Fixture client reply", happened_at: at },
  dell: { activity_id: jobId, subject: "Fixture vendor follow-up", happened_at: at },
};
const rawSource = "Source-only fixture wording";
const ownSample = "Could you check the spare shelves?\nFriday works for us.";
const otherSample = "Can you confirm the sample order?";
const houseSample = "Tell me if the replacement fits.\nWe can adjust the order.";
const profileSample = "Use a direct question and a warm close.";

test("Writing voice follows the same divider and spacing as its Settings sibling", async (t) => {
  for (const readOnly of [false, true]) {
    for (const width of [1440, 390]) {
      await t.test(`${width}px ${readOnly ? "read-only" : "writable"}`, async (t) => {
        const page = await settingsFixture(
          t,
          width,
          async (request) =>
            new URL(request.url).pathname === voicePath
              ? Response.json({ curator: false, personal: [], house: [] })
              : new Response(null, { status: 404 }),
          () => "joe",
          readOnly,
        );
        const panel = page.getByRole("region", { name: "Writing voice", exact: true });
        const sibling = page.getByRole("region", { name: "Remembered exclusions", exact: true });
        await expect(panel.getByText(readOnly ? /read-only session/ : "Only me")).toBeVisible();
        await expect(sibling).toHaveCSS("border-top-width", "1px");
        for (const property of ["border-top", "padding-top", "padding-bottom"]) {
          await expect(panel).toHaveCSS(
            property,
            await sibling.evaluate((node, key) => getComputedStyle(node).getPropertyValue(key), property),
          );
        }
        await expect(panel.getByRole("heading", { name: "Writing voice", exact: true, level: 2 })).toBeVisible();
      });
    }
  }
});

test("Writing voice keeps private review and House approval separate across partners and reloads", async (t) => {
  let actor: keyof typeof mail = "joe";
  let curator: keyof typeof mail | null = "joe";
  const personal: Record<keyof typeof mail, Array<Voice["personal"][number]>> = { joe: [], dell: [] };
  let house: Voice["house"] = [];
  const writes: VoiceChange[] = [];
  const page = await settingsFixture(
    t,
    1440,
    async (request) => {
      const path = new URL(request.url).pathname;
      if (path === voicePath && request.method === "GET") {
        return Response.json({ curator: actor === curator, personal: personal[actor], house } satisfies Voice);
      }
      if (path === `${voicePath}/candidates`) {
        assert.deepEqual(await request.json(), { query: "Fixture" });
        return Response.json({ items: [mail[actor]] });
      }
      if (path === `${voicePath}/preview`) {
        assert.deepEqual(await request.json(), { activity_id: mail[actor].activity_id });
        return Response.json({ authored: actor === "joe" ? rawSource : null });
      }
      if (path !== voicePath) return new Response(null, { status: 404 });
      const change: VoiceChange = await request.json();
      const id = crypto.randomUUID();
      writes.push(change);
      switch (change.action) {
        case "select": {
          const { activity_id, audience, purpose, sample } = change;
          personal[actor].push({ id, activity_id, audience, purpose, sample });
          break;
        }
        case "approve":
          assert.equal(actor, curator);
          house.push({ id, ...change.reviewed });
          break;
        case "withdraw":
          if (change.scope === "personal") personal[actor] = personal[actor].filter(({ id }) => id !== change.id);
          else {
            assert.equal(actor, curator);
            house = house.filter(({ id }) => id !== change.id);
          }
      }
      return Response.json({ id });
    },
    () => actor,
  );

  const panel = page.getByRole("region", { name: "Writing voice", exact: true });
  const own = panel.getByRole("region", { name: "Only me", exact: true });
  const shared = panel.getByRole("region", { name: "House", exact: true });
  const houseSubmit = shared.getByRole("button", { name: "Preview House text" });
  await t.test("curator has no primary buttons in untouched Writing voice forms", async () => {
    await expect(houseSubmit).toBeVisible();
    assert.equal(await panel.locator(".v2-btn--primary").count(), 0);
  });
  await t.test("direct House publication gives guidance for the selected item", async () => {
    const houseItem = shared.getByLabel("House item");
    await houseItem.selectOption("example");
    await expect(shared.getByText("Write a new, de-identified example on an unrelated topic.")).toBeVisible();
    await houseItem.selectOption("profile");
    await expect(shared.getByText(/^Describe the email style in your own words\./)).toBeVisible();
  });
  await page.reload();
  async function pickSource(subject: string) {
    await own.getByLabel("Search your sent email").fill("Fixture");
    await own.getByRole("button", { name: "Search", exact: true }).click();
    await own.getByRole("button", { name: new RegExp(subject) }).click();
  }
  async function reviewSample(sample: string, audience: string, purpose: string) {
    await own.getByLabel("Audience", { exact: true }).selectOption(audience);
    await own.getByLabel("Purpose", { exact: true }).selectOption(purpose);
    const text = own.getByLabel("Reviewed personal sample");
    await text.fill(sample);
    const review = own.getByRole("button", { name: "Preview personal example" });
    await expect(review).toBeDisabled();
    await own.getByLabel(/I sent and wrote this email/).check();
    await text.fill("a".repeat(1201));
    await expect(review).toBeDisabled();
    await text.fill(sample);
    await review.click();
    await expect(own.getByRole("region", { name: "Preview · Only me" }).locator("p").last()).toHaveJSProperty(
      "textContent",
      sample,
    );
  }

  await pickSource(mail.joe.subject);
  await expect(own.getByText(rawSource)).toBeVisible();
  assert.doesNotMatch((await own.textContent()) ?? "", /\bexcerpt\b/i);
  await expect(own).toContainText("Write a new, de-identified example on an unrelated topic.");
  await t.test("all Writing voice textareas fill their own row at desktop and phone sizes", async () => {
    const fields = panel.locator("textarea");
    await expect(fields).toHaveCount(3);
    for (const [width, height] of [
      [1024, 768],
      [1280, 640],
      [1440, 900],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      const fits = await fields.evaluateAll((rows) =>
        rows.every((field) => {
          const box = field.getBoundingClientRect();
          const row = field.parentElement?.getBoundingClientRect();
          return row && box.width > 0 && Math.abs(box.left - row.left) <= 1 && Math.abs(box.right - row.right) <= 1;
        }),
      );
      assert.ok(fits, `Textareas fill their rows at ${width}×${height}`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  });
  await expect(shared.getByText(rawSource)).toHaveCount(0);
  await reviewSample(ownSample, "client", "reply");
  assert.equal(writes.length, 0);
  await own.getByRole("button", { name: "Save to Only me" }).click();
  await expect(own.getByText("Personal example saved.")).toBeVisible();
  await expect(own.getByText(rawSource)).toHaveCount(0);
  assert.deepEqual(writes[0], {
    action: "select",
    idempotency_key: writes[0]?.idempotency_key,
    activity_id: chatId,
    sent_by_me: true,
    audience: "client",
    purpose: "reply",
    sample: ownSample,
  });

  const derivative = shared.getByLabel("Reviewed House text");
  await expect(derivative).toHaveValue("");
  await shared.getByLabel("House item").selectOption("example");
  await expect(houseSubmit).toHaveClass(/v2-btn--primary/);
  await shared.getByLabel("Audience", { exact: true }).selectOption("client");
  await shared.getByLabel("Purpose", { exact: true }).selectOption("reply");
  await derivative.fill(houseSample);
  await houseSubmit.click();
  const housePreview = shared.getByRole("region", { name: "Preview · House" });
  await expect(housePreview.locator("p").last()).toHaveJSProperty("textContent", houseSample);
  assert.equal(writes.length, 1);
  await housePreview.getByRole("button", { name: "Approve House example" }).click();
  await expect(shared.getByText("House example approved.")).toBeVisible();
  await expect(houseSubmit).toHaveClass(/v2-btn--secondary/);
  assert.deepEqual(writes[1], {
    action: "approve",
    idempotency_key: writes[1]?.idempotency_key,
    reviewed: { kind: "example", audience: "client", purpose: "reply", sample: houseSample },
  });

  async function publishProfile(sample: string) {
    await shared.getByLabel("House item").selectOption("profile");
    await expect(derivative).toHaveValue("");
    await derivative.fill(sample);
    await shared.getByRole("button", { name: "Preview House text" }).click();
    await expect(housePreview.locator("p").last()).toHaveJSProperty("textContent", sample);
    await housePreview.getByRole("button", { name: "Approve House profile" }).click();
    await expect(shared.getByText("House profile approved.")).toBeVisible();
  }
  await publishProfile(profileSample);
  await page.reload();
  await expect(own.getByText(/Could you check the spare shelves/)).toBeVisible();
  await expect(shared.getByText(profileSample)).toBeVisible();
  await expect(shared.getByLabel("House item").locator("option[value=profile]")).toHaveCount(0);
  await shared.getByRole("button", { name: "Withdraw House profile" }).click();
  await expect(shared.getByText(profileSample)).toHaveCount(0);
  await publishProfile("Use a short first sentence.");
  actor = "dell";
  await page.reload();
  await expect(shared.getByText("Use a short first sentence.")).toBeVisible();
  await expect(own.getByText(/Could you check the spare shelves/)).toHaveCount(0);

  actor = "joe";
  await page.reload();
  await expect(own.getByText(/Could you check the spare shelves/)).toBeVisible();
  await own.getByRole("button", { name: "Withdraw personal example" }).click();
  await expect(own.getByText("No personal examples.")).toBeVisible();
  await expect(shared.getByText(/Tell me if the replacement fits/)).toBeVisible();
  await shared.getByRole("button", { name: "Withdraw House example" }).click();
  await expect(shared.getByText(/Tell me if the replacement fits/)).toHaveCount(0);

  actor = "dell";
  await page.reload();
  await expect(shared.getByText("Use a short first sentence.")).toBeVisible();
  await expect(shared.getByLabel("Reviewed House text")).toHaveCount(0);
  await expect(shared.getByRole("button", { name: /Withdraw House/ })).toHaveCount(0);
  await pickSource(mail.dell.subject);
  await expect(own.getByText(/Verify the wording in Sent/)).toBeVisible();
  await expect(own.getByText(mail.joe.subject)).toHaveCount(0);
  await reviewSample(otherSample, "vendor", "follow_up");
  await own.getByRole("button", { name: "Save to Only me" }).click();
  await expect(own.getByText(otherSample)).toBeVisible();

  curator = null;
  actor = "joe";
  await page.reload();
  await expect(shared.getByText("Use a short first sentence.")).toBeVisible();
  await expect(own.getByText("No personal examples.")).toBeVisible();
  await expect(own.getByLabel("Search your sent email")).toBeVisible();
  await expect(shared.getByLabel("Reviewed House text")).toHaveCount(0);
  await expect(shared.getByRole("button", { name: /Withdraw House/ })).toHaveCount(0);
  await expect(panel.getByText(otherSample)).toHaveCount(0);
});

test("Settings opens the exact sourced conversational guidance drafts in Knowledge", async (t) => {
  const knowledge = "/api/engine/knowledge";
  const revision = { title: "Answer in short paragraphs", notes: "Lead with a clear finding." };
  const source = { locator: "Example writing handbook", observed_on: "2026-11-27" };
  const item = { item_id: jobId, version: 1 };
  const fields = { revision, scopes: [], topics: ["doc_behavior"], sources: [source] };
  const calls: string[] = [];
  const page = await settingsFixture(t, 390, async (request) => {
    const url = new URL(request.url);
    if (url.pathname === voicePath) return Response.json({ curator: false, personal: [], house: [] });
    if (url.pathname === knowledge) {
      assert.equal(url.searchParams.get("topic"), "doc_behavior");
      assert.equal(url.searchParams.get("kind"), "procedure");
      return Response.json({
        revisions: [
          {
            ...item,
            ...revision,
            title: "House writing rule 01: Greeting",
            current: true,
            private: false,
            status: "approved",
            scopes: [],
            topics: [{ topic: "doc_behavior" }],
            sources: [source],
          },
        ],
      });
    }
    if (url.pathname !== `${knowledge}/drafts` && url.pathname !== `${knowledge}/${jobId}/revisions`) {
      return new Response(null, { status: 404 });
    }
    const { idempotency_key, ...body } = await request.json();
    assert.ok(idempotency_key);
    calls.push(url.pathname);
    if (url.pathname.endsWith("/drafts")) {
      assert.deepEqual(body, { kind: "procedure", ...fields, sources: [{ locator: source.locator }] });
      return Response.json({ item_id: runId, version: 1 }, { status: 201 });
    }
    assert.deepEqual(body, {
      version: 1,
      ...fields,
      revision: { ...revision, title: "House writing rule 01: Greeting" },
    });
    return Response.json({ item_id: jobId, version: 2 }, { status: 201 });
  });
  const panel = page.getByRole("region", { name: "Writing voice", exact: true });
  const guidance = page.getByRole("region", { name: "Conversational voice" });
  const submit = guidance.getByRole("button", { name: "Save guidance draft" });
  await expect(panel.getByText("No House examples or profile.")).toBeVisible();
  await expect(guidance.getByText("Tell Doc how to write for both of you.")).toBeVisible();
  await expect(guidance.getByRole("link", { name: "Greeting", exact: true })).toBeVisible();
  await expect(guidance.getByText(/House writing rule 01:/)).toHaveCount(0);
  assert.equal(await panel.locator(".v2-btn--primary").count(), 0);
  await guidance.getByLabel("Guidance title").fill(revision.title);
  await expect(submit).toHaveClass(/v2-btn--primary/);
  await guidance.getByLabel("Guidance", { exact: true }).fill(revision.notes);
  await guidance.getByLabel("Shared source").fill(source.locator);
  await submit.click();
  await expect(guidance.getByRole("link", { name: "Review guidance draft" })).toHaveAttribute(
    "href",
    `/knowledge?item=${runId}&version=1`,
  );
  await expect(submit).toHaveClass(/v2-btn--secondary/);
  await guidance.getByRole("button", { name: "Remove rule" }).click();
  await expect(guidance.getByRole("link", { name: "Review withdrawal draft" })).toHaveAttribute(
    "href",
    `/knowledge?item=${jobId}&version=2`,
  );
  assert.deepEqual(calls, [`${knowledge}/drafts`, `${knowledge}/${jobId}/revisions`]);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
});

test("a voice access refusal preserves the signed-in Settings screen", async (t) => {
  const page = await settingsFixture(t, 390, async (request) => {
    const path = new URL(request.url).pathname;
    if (path === preferencesPath) return draftPreferences("standard");
    if (path === voicePath) return Response.json({ error: "forbidden" }, { status: 403 });
    return new Response(null, { status: 404 });
  });
  const panel = page.getByRole("region", { name: "Writing voice", exact: true });
  await expect(panel.getByText("Writing voice is unavailable.")).toBeVisible();
  await expect(docPreferences(page).length).toHaveValue("standard");
});

test("a read-only session gets a quiet Writing voice note and never asks for the voice", async (t) => {
  const voiceReads: string[] = [];
  const page = await settingsFixture(
    t,
    390,
    async (request) => {
      const path = new URL(request.url).pathname;
      if (path === preferencesPath) return draftPreferences("standard");
      if (path.startsWith(voicePath)) {
        voiceReads.push(path);
        return Response.json({ error: "forbidden" }, { status: 403 });
      }
      return new Response(null, { status: 404 });
    },
    () => "joe",
    true,
  );
  const panel = page.getByRole("region", { name: "Writing voice", exact: true });
  await expect(panel.getByText("Writing voice isn’t shown in a read-only session.")).toBeVisible();
  await expect(panel.getByText("Writing voice is unavailable.")).toHaveCount(0);
  await expect(docPreferences(page).length).toHaveValue("standard");
  assert.deepEqual(voiceReads, []);
});

test("Remembered exclusions list hit counts and last match, retry Undo with one key, and stay locked when Undo is unavailable", async (t) => {
  const ruleId = "00000000-0000-4000-8000-000000000021";
  const otherId = "00000000-0000-4000-8000-000000000022";
  let canUndo = true;
  let failNext = true;
  let rules = [
    {
      id: ruleId,
      scope: "sender_domain",
      match_value: "vendor.example.test",
      label: "vendor.example.test",
      reason: "Not mine",
      hit_count: 3,
      last_matched_at: at,
      created_at: at,
    },
    {
      id: otherId,
      scope: "deal",
      match_value: "00000000-0000-4000-8000-000000000099",
      label: "Example Dental",
      reason: "Handled by Dell",
      hit_count: 0,
      last_matched_at: null,
      created_at: at,
    },
  ];
  const revokes: Array<{ path: string; key: string }> = [];
  const page = await settingsFixture(t, 1440, async (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/engine/doc/exclusion-rules") return Response.json({ rules, can_undo: canUndo });
    if (pathname.startsWith("/api/engine/doc/exclusion-rules/") && request.method === "POST") {
      assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
      revokes.push({ path: pathname, key: (await request.json()).idempotency_key });
      if (failNext) {
        failNext = false;
        return Response.json({ error: "unavailable" }, { status: 503 });
      }
      rules = rules.filter((rule) => !pathname.includes(rule.id));
      return Response.json({ ok: true, id: ruleId });
    }
    return Response.json({}, { status: 404 });
  });
  const section = page.getByRole("region", { name: "Remembered exclusions" });
  await expect(section.getByText("Sender domain · Not mine · Blocked 3 times, last on Nov 27, 2026")).toBeVisible();
  await expect(section.getByText("Deal · Handled by Dell · Not blocked yet")).toBeVisible();
  const undo = section.getByRole("button", { name: "Undo vendor.example.test" });
  await undo.click();
  await expect(section.getByRole("status")).toHaveText("Couldn’t undo. Try again.");
  await undo.click();
  await expect(undo).toHaveCount(0);
  await expect(section.getByRole("status")).toHaveText("Stopped remembering vendor.example.test.");
  assert.equal(revokes.length, 2);
  assert.equal(revokes[0]?.path, `/api/engine/doc/exclusion-rules/${ruleId}/revoke`);
  assert.match(revokes[0]?.key ?? "", /^[0-9a-f-]{36}$/);
  assert.equal(revokes[1]?.key, revokes[0]?.key);

  canUndo = false;
  await page.reload();
  await expect(section.getByRole("button", { name: "Undo Example Dental" })).toBeDisabled();
  rules = [];
  await page.reload();
  await expect(section.getByText("Nothing remembered.", { exact: false })).toBeVisible();
});
