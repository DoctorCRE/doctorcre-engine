import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { CHROMIUM_SAFETY_ARGS } from "../scripts/chromium-safety-args.ts";
import { chromium } from "./browser-harness.ts";
import { required } from "./test-values.ts";

type StatusOptions = {
  width?: number;
  height?: number;
  theme?: string;
  now?: number | string;
  signedOut?: boolean;
  systemJobs?: unknown;
  docScoreboard?: unknown;
};
type ToolCall = { name: string; arguments?: unknown };

const { writeSnapshot }: { writeSnapshot(storage: unknown, snapshot: unknown): boolean } = await import(
  import.meta.resolve("../src/ui/js/status-model.ts")
);

async function openStatus(
  t: TestContext,
  {
    width = 390,
    height = 1024,
    theme = "dark",
    now = "2026-10-01T15:00:00.000Z",
    signedOut = false,
    systemJobs = {},
    docScoreboard = {},
  }: StatusOptions = {},
) {
  const browser = await chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: width <= 1023, timezoneId: "UTC" });
  const calls: ToolCall[] = [];
  const systemJobReads: string[] = [];
  const scoreboardReads: string[] = [];
  const consoleErrors: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  await page.addInitScript((theme) => localStorage.setItem("dealroom-theme", theme), theme);
  await page.clock.install({ time: now });
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (["/api/system-work/session", "/auth/session"].includes(url.pathname))
      return signedOut
        ? route.fulfill({ status: 401, json: { error: "unauthenticated" } })
        : route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-session" } });
    if (url.pathname === "/api/engine/job-runs/system") {
      systemJobReads.push(url.pathname);
      return route.fulfill({ json: systemJobs });
    }
    if (url.pathname === "/api/engine/job-runs/doc-scoreboard") {
      scoreboardReads.push(url.pathname);
      return route.fulfill({ json: docScoreboard });
    }
    if (url.origin !== "http://localhost") return route.abort();
    if (url.pathname === "/mcp") {
      calls.push(route.request().postDataJSON().params);
      return route.fulfill({ json: { result: { content: [{ text: "{}" }] } } });
    }
    if (url.pathname === "/app-release")
      return route.fulfill({ json: { environment: "fixture", source_commit: "abcdef0".repeat(6) } });
    if (url.pathname.startsWith("/api/")) return route.fulfill({ json: {} });
    const path = url.pathname === "/status" ? "status.html" : url.pathname.slice(1);
    try {
      const body = await readFile(new URL("../" + path, import.meta.url));
      const contentType =
        path.endsWith(".js") || path.endsWith(".mjs")
          ? "text/javascript"
          : path.endsWith(".css")
            ? "text/css"
            : path.endsWith(".json")
              ? "application/json"
              : "text/html";
      return route.fulfill({ body, contentType });
    } catch {
      return route.fulfill({ status: 404, body: "" });
    }
  });
  await page.goto("http://localhost/status?mode=live&workflow_key=demo.workflow&workflow_version=3");
  return { page, calls, errors, systemJobReads, scoreboardReads, consoleErrors };
}

test("Status keeps Refresh in view and shows the latest Central check as last known after an outage", async (t) => {
  for (const { width, height, theme, now, central } of [
    { width: 390, height: 844, theme: "light", now: "2026-01-17T17:00:00Z", central: "11:00 AM" },
    { width: 1280, height: 640, theme: "dark", now: "2026-07-17T17:00:00Z", central: "12:00 PM" },
  ])
    await t.test(`${width}px ${theme}`, async (t) => {
      const { page } = await openStatus(t, { width, height, theme, now });
      await page.waitForFunction(
        () => document.querySelector("#statusHeadline")?.textContent === "DoctorCRE is available.",
      );
      assert.equal(await page.locator("#statusChips").textContent(), `Checked ${central}`);
      assert.equal(await page.locator("#lastKnownBlock").isVisible(), false);
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
      await page.waitForSelector("#appTopbar");
      assert.equal(await page.locator(".app-layout-tabbar").isVisible(), false);
      assert.equal(await page.locator("#statusIdentity").isVisible(), true);
      assert.equal(await page.locator("#statusIdentity").textContent(), "App build abcdef0 · fixture");
      const refresh = page.getByRole("button", { name: "Refresh", exact: true });
      const box = await refresh.boundingBox();
      assert.ok(box && box.y < height / 3 && box.y + box.height <= height);

      await page.route("**/app-release", (route) => route.abort("internetdisconnected"));
      await refresh.click();
      await page.waitForSelector("#lastKnownBlock");
      assert.match(required(await page.locator("#statusHeadline").textContent()), /did not answer/);
      assert.equal(await page.locator("#statusChips").textContent(), "Check time unavailable");
      assert.equal(await page.locator("#statusIdentity").textContent(), "App build unknown");
      assert.equal(await page.locator("#lastKnownTitle").textContent(), "Last known");
      assert.equal(await page.locator("#lastKnownAsOf").textContent(), `as of ${central}`);
      assert.equal(await page.locator("#lastKnownChips").textContent(), `Checked ${central}`);
    });
});

const snapshot = {
  schema: "doctorcre-status-snapshot.v1",
  saved_at: "2026-10-15T00:00:00.000Z",
  reads: [],
};

for (const [label, storage] of [
  ["null", null],
  ["undefined", undefined],
  ["missing setter", {}],
]) {
  test(`snapshot write returns false for ${label} storage`, () => {
    assert.equal(writeSnapshot(storage, snapshot), false);
  });
}

test("snapshot write calls the store and reports success", () => {
  const storage: { writes: [string, string][]; setItem(key: string, value: string): void } = {
    writes: [],
    setItem(key, value) {
      this.writes.push([key, value]);
    },
  };
  assert.equal(writeSnapshot(storage, snapshot), true);
  assert.deepEqual(storage.writes, [
    [
      "doctorcre.status-snapshot.v1",
      '{"schema":"doctorcre-status-snapshot.v1","saved_at":"2026-10-15T00:00:00.000Z","reads":[]}',
    ],
  ]);
});

test("snapshot write returns false when the store refuses", () => {
  const storage = {
    setItem() {
      throw new Error("Synthetic storage refusal");
    },
  };
  assert.equal(writeSnapshot(storage, snapshot), false);
});

const job = (overrides: Record<string, unknown>) => ({
  job_name: "morning_digest",
  label: "Morning summary",
  source: "engine_cron",
  owner_slug: null,
  status: "healthy",
  last_run_at: "2026-09-17T14:45:00.000Z",
  last_ok_at: "2026-09-17T14:45:00.000Z",
  last_failed_at: null,
  consecutive_failures: 0,
  last_failure_kind: null,
  commit_sha: null,
  expected_interval_minutes: 240,
  alert_open: false,
  ...overrides,
});

test("signed-out Status never asks for System jobs and shows none", async (t) => {
  const { page, systemJobReads, scoreboardReads, errors } = await openStatus(t, { signedOut: true });
  await page.waitForFunction(
    () => document.querySelector("#statusHeadline")?.textContent === "DoctorCRE is available.",
  );
  await page.waitForLoadState("networkidle");
  assert.deepEqual(systemJobReads, []);
  assert.deepEqual(scoreboardReads, []);
  assert.equal(await page.getByRole("heading", { name: "Doc weekly scoreboard" }).count(), 0);
  assert.equal(await page.locator("#systemJobsBlock").isVisible(), false);
  assert.equal(await page.locator("#systemJobs li").count(), 0);
  assert.deepEqual(errors, []);
});

test("System omits the retired governance form and external provider links", async (t) => {
  const { page, calls } = await openStatus(t, { signedOut: true });
  await page.waitForFunction(
    () => document.querySelector("#statusHeadline")?.textContent === "DoctorCRE is available.",
  );
  assert.equal(await page.locator("#providerLinks").count(), 0);
  assert.equal(await page.locator("main input").count(), 0);
  assert.doesNotMatch(
    required(await page.locator("main").textContent()),
    /Workflow health|Backup status unavailable|Job status unavailable|Provider status pages/,
  );
  assert.equal(
    calls.some(({ name }) => name === "read-assurance-health"),
    false,
  );
  assert.equal(await page.title(), "System · DoctorCRE");
  assert.equal(await page.getByRole("heading", { level: 1, name: "System", exact: true }).count(), 1);
});

test("signed-in Status lists Engine and Mac jobs in plain words and turns red only for failing or overdue jobs", async (t) => {
  const systemJobs = {
    checked_at: "2026-09-17T15:00:00.000Z",
    jobs: [
      job({ job_name: "territory_radar", label: "Territory Radar" }),
      job({
        job_name: "mail_capture",
        label: "Mail capture",
        source: "mac_job",
        owner_slug: "dell",
        status: "overdue",
        last_run_at: "2026-09-17T05:00:00.000Z",
        last_ok_at: "2026-09-17T05:00:00.000Z",
        commit_sha: "abc1234def",
      }),
      job({}),
      job({
        job_name: "paid_ads",
        label: "Paid ads",
        status: "failing",
        last_failed_at: "2026-09-17T14:45:00.000Z",
        consecutive_failures: 3,
        last_failure_kind: "57P01",
      }),
    ],
  };
  const { page, systemJobReads, errors } = await openStatus(t, { systemJobs });
  await page.waitForFunction(() => document.querySelectorAll("#systemJobs [data-job]").length === 4);
  assert.equal(await page.locator("#systemJobsBlock").isVisible(), true);
  assert.equal(await page.locator("#systemJobsTitle").textContent(), "System jobs");
  const rows = page.locator("#systemJobs [data-job]");
  assert.deepEqual(await rows.evaluateAll((items) => items.map((item) => item.getAttribute("data-status"))), [
    "overdue",
    "failing",
    "healthy",
    "healthy",
  ]);
  assert.deepEqual(
    await rows.locator(".orb").evaluateAll((orbs) => orbs.map((orb) => orb.getAttribute("data-state"))),
    ["urgent", "urgent", "healthy", "healthy"],
  );
  const [mac, failing, healthy, last] = await rows.allTextContents();
  assert.match(required(mac), /Mail capture for Dell\s*Mac/);
  assert.match(required(mac), /Overdue · last good run .*12:00 AM/);
  assert.match((await rows.nth(0).locator("p").first().textContent()) ?? "", /12:00 AM$/);
  assert.doesNotMatch(required(mac), /Commit|abc1234/);
  assert.match(required(healthy), /Morning summary\s*Engine/);
  assert.match(required(healthy), /Healthy · Last run .*9:45 AM/);
  assert.match(required(last), /Territory Radar/);
  assert.match(required(failing), /Failing · 3 runs in a row · Database connection interrupted/);
  assert.doesNotMatch(required(failing), /57P01/);
  await page.waitForFunction(() => document.querySelector("#statusHeadline")?.textContent !== "Updating…");
  assert.equal(await page.locator("#statusHeadline").textContent(), "2 system jobs need attention.");
  assert.equal(await page.locator("#statusOrb").getAttribute("data-state"), "attention");
  assert.ok(systemJobReads.length >= 1);
  const saved = await page.evaluate(() => localStorage.getItem("doctorcre.status-snapshot.v1"));
  assert.doesNotMatch(required(saved), /Mail capture|Morning summary|57P01|abc1234/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
});

test("signed-in Status says job status is unavailable when the System jobs answer is unreadable", async (t) => {
  const { page } = await openStatus(t, { systemJobs: { jobs: [{ label: "Example" }] } });
  await page.waitForFunction(() => document.querySelector("#systemJobs")?.textContent === "Job status unavailable");
  assert.equal(await page.locator("#systemJobsBlock").isVisible(), true);
});

test("signed-in Status shows the Doc weekly scoreboard at mobile and desktop widths", async (t) => {
  const joe = {
    partner: "joe",
    drafts: { sent_unchanged: 2, sent_edited: 1, dropped: 1, waiting: 3 },
    suggestions: { accepted: 2, decided: 4, by_kind: [{ kind: "next_step", accepted: 2, decided: 4 }] },
    timeliness: { decided_within_two_workdays: 3, total_shown: 5 },
    background_runs: { approved: 2, total: 5, produced_item: 3, failed: 1 },
    handled_automatically: { total: 8, undone: 1 },
    rejection_reasons: [{ reason: "not_needed", count: 2 }],
  };
  const dell = {
    partner: "dell",
    drafts: { sent_unchanged: 0, sent_edited: 0, dropped: 0, waiting: 0 },
    suggestions: { accepted: 0, decided: 0, by_kind: [] },
    timeliness: { decided_within_two_workdays: 0, total_shown: 0 },
    background_runs: { approved: 1, total: 2, produced_item: 1, failed: 0 },
    handled_automatically: { total: 0, undone: 0 },
    rejection_reasons: [],
  };
  for (const width of [390, 1440])
    await t.test(`${width}px`, async (t) => {
      const { page, scoreboardReads, errors, consoleErrors } = await openStatus(t, {
        width,
        docScoreboard: {
          schema: "doc-scoreboard.v1",
          window_days: 7,
          generated_at: "2026-10-01T15:00:00.000Z",
          partners: [joe, dell],
        },
      });
      const panel = page.getByRole("region", { name: "Doc weekly scoreboard" });
      await panel.getByRole("heading", { name: "Joe", exact: true }).waitFor();
      assert.ok(scoreboardReads.length >= 1);
      assert.match(required(await panel.textContent()), /Last 7 days/);
      const [first, second] = await panel.getByRole("listitem").allTextContents();
      assert.match(required(first), /2 sent unchanged.*1 sent with edits.*1 dropped.*3 waiting/);
      assert.match(required(first), /2 of 4 accepted.*Next step.*2 of 4/);
      assert.doesNotMatch(required(first), /Decision time|within two workdays|Background runs/);
      assert.match(required(first), /1 of 8 undone/);
      assert.match(required(first), /Not needed.*2/);
      assert.match(required(second), /Dell.*0 sent unchanged.*0 of 0 undone.*None recorded/);
      await panel.getByText("Both partners", { exact: true }).click();
      await panel
        .locator("#docScoreboardTotals")
        .getByText("2 sent unchanged · 1 sent with edits · 1 dropped · 3 waiting now")
        .waitFor();
      assert.doesNotMatch(
        required(await panel.locator("#docScoreboardTotals").textContent()),
        /Decision time|Background runs/,
      );
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert.deepEqual(errors, []);
      assert.deepEqual(consoleErrors, []);
    });
});

test("signed-in Status shows a plain message when the scoreboard is unavailable", async (t) => {
  const { page, errors } = await openStatus(t, { docScoreboard: { error: "Private fixture error" } });
  const panel = page.getByRole("region", { name: "Doc weekly scoreboard" });
  await panel.getByText("Doc scoreboard unavailable", { exact: true }).waitFor();
  assert.doesNotMatch(required(await panel.textContent()), /Private fixture error/);
  assert.deepEqual(errors, []);
});
