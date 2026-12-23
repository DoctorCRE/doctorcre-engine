import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { CHROMIUM_SAFETY_ARGS } from "../scripts/chromium-safety-args.ts";
import { chromium } from "./browser-harness.ts";
import { NOW, projection, scope } from "./fixtures/assurance-health.ts";
import { required } from "./test-values.ts";

type Projection = ReturnType<typeof projection>;
type StatusOptions = {
  width?: number;
  height?: number;
  theme?: string;
  now?: number | string;
  answer?: Projection;
  refused?: boolean;
  query?: boolean;
  signedOut?: boolean;
  systemJobs?: unknown;
  docScoreboard?: unknown;
};
type ToolCall = { name: string; arguments?: unknown };
declare const window: Window & typeof globalThis & { assuranceAnnouncements: (string | null)[] };

const { writeSnapshot }: { writeSnapshot(storage: unknown, snapshot: unknown): boolean } = await import(
  import.meta.resolve("../src/ui/js/status-model.ts")
);

async function openStatus(
  t: TestContext,
  {
    width = 390,
    height = 1024,
    theme = "dark",
    now = NOW,
    answer = projection(),
    refused = false,
    query = true,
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
      const rpc = route.request().postDataJSON();
      calls.push(rpc.params);
      const health = rpc.params.name === "read-assurance-health";
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          result: {
            ...(health && refused ? { isError: true } : {}),
            content: [
              { text: JSON.stringify(health ? (refused ? { error: "demo refusal: private runbook" } : answer) : {}) },
            ],
          },
        }),
      });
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
  const args = query ? "&workflow_key=demo.workflow&workflow_version=3&work_request_id=WR-700" : "";
  await page.goto("http://localhost/status?mode=live" + args);
  return { page, calls, errors, systemJobReads, scoreboardReads, consoleErrors };
}

test("Status keeps Refresh in view and shows the latest Central check as last known after an outage", async (t) => {
  for (const { width, height, theme, now, central } of [
    { width: 390, height: 844, theme: "light", now: "2026-01-17T17:00:00Z", central: "11:00 AM" },
    { width: 1280, height: 640, theme: "dark", now: "2026-07-17T17:00:00Z", central: "12:00 PM" },
  ])
    await t.test(`${width}px ${theme}`, async (t) => {
      const { page } = await openStatus(t, { width, height, theme, now, query: false });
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

test("390px and iPad Status render server scoped state and evidence age with dark glass and 44px controls", async (t) => {
  for (const width of [390, 768])
    await t.test(String(width), async (t) => {
      const { page, calls, errors } = await openStatus(t, { width, answer: projection("degraded") });
      const covered = page.locator('[data-gap="v5-a01"]');
      await page.waitForFunction(
        () => document.querySelector<HTMLElement>('[data-gap="v5-a01"]')?.dataset.state === "degraded",
      );
      assert.match(required(await covered.textContent()), /degraded/);
      assert.match(required(await covered.textContent()), /demo.workflow.*v3.*WR-700/);
      assert.equal(await covered.locator("[data-layer]").count(), 6);
      assert.ok((await covered.locator("[data-layer]").allTextContents()).every((text) => text.includes("5m old")));
      assert.deepEqual(
        calls.find((call) => call.name === "read-assurance-health"),
        { name: "read-assurance-health", arguments: { scope } },
      );
      for (const [id, reason] of [
        ["v5-f08", /Backup status unavailable/],
        ["v5-f07", /Job status unavailable/],
      ] as const) {
        const row = page.locator(`[data-gap="${id}"]`);
        assert.equal(await row.getAttribute("data-state"), "unknown");
        assert.match(required(await row.textContent()), reason);
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      for (const control of await page
        .locator("#assuranceScope input, #assuranceScope button, #retryRead, #providerLinks a")
        .all()) {
        const box = required(await control.boundingBox());
        assert.ok(box.height >= 44 && box.width >= 44);
      }
      assert.equal(
        await covered.evaluate((el) => getComputedStyle(el).borderLeftStyle),
        "none",
        "a health row is a hairline row, not a nested box",
      );
      assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
      await page.emulateMedia({ reducedMotion: "reduce" });
      assert.equal(await covered.evaluate((el) => el.getAnimations({ subtree: true }).length), 0);
      assert.deepEqual(errors, []);
    });
});

test("refused read renders unknown without server error prose and retry stays read-only", async (t) => {
  const { page, calls } = await openStatus(t, { refused: true });
  const covered = page.locator('[data-gap="v5-a01"]');
  await page.waitForFunction(() => document.querySelector('[data-gap="v5-a01"]')?.textContent?.includes("refused"));
  assert.equal(await covered.getAttribute("data-state"), "unknown");
  assert.doesNotMatch(required(await covered.textContent()), /healthy|private runbook|no producer yet/);
  await page.locator("#retryRead").click();
  await page.waitForFunction(() => document.querySelector('[data-gap="v5-a01"]')?.textContent?.includes("refused"));
  assert.ok(
    calls.every((call) =>
      [
        "read-assurance-health",
        "incident-board",
        "current-work-item",
        "current-work-requests",
        "read-session-identity",
        "notification-feed",
        "deal-room-board",
        "morning-brief",
        "today-triage",
        "list-feature-switches",
        "list-doc-suggestions",
      ].includes(call.name),
    ),
  );
});

test("missing scope is unknown without inventing a workflow; entering a scope performs the exact read", async (t) => {
  const { page, calls } = await openStatus(t, { query: false });
  assert.match(required(await page.locator('[data-gap="v5-a01"]').textContent()), /Choose a workflow/);
  assert.equal(
    calls.some((call) => call.name === "read-assurance-health"),
    false,
  );
  await page.locator("#assuranceWorkflow").fill(scope.workflow_key);
  await page.locator("#assuranceVersion").fill(String(scope.workflow_version));
  await page.locator("#assuranceWorkRequest").fill(required(scope.work_request_id));
  await page.locator("#readAssurance").click();
  await page.waitForFunction(() => document.querySelectorAll("[data-layer]").length === 6);
  assert.match(required(await page.locator('[data-gap="v5-a01"]').textContent()), /workflow truth.*unreadable/);
  assert.equal(await page.locator('[data-gap="v5-a01"]').getAttribute("data-state"), "unknown");
  assert.deepEqual(required(calls.find((call) => call.name === "read-assurance-health")).arguments, { scope });
});

test("a previously green scoped read loses green as evidence expires on the open page", async (t) => {
  const { page } = await openStatus(t, { answer: projection("healthy") });
  const covered = page.locator('[data-gap="v5-a01"]');
  await page.waitForFunction(
    () => document.querySelector<HTMLElement>('[data-gap="v5-a01"]')?.dataset.state === "healthy",
  );
  await page.clock.fastForward(601000);
  assert.equal(await covered.getAttribute("data-state"), "unknown");
  assert.match(required(await covered.textContent()), /expired/);
  assert.match(required(await covered.textContent()), /15m old/);
  const saved = await page.evaluate(() => localStorage.getItem("doctorcre.status-snapshot.v1"));
  assert.doesNotMatch(required(saved), /demo.workflow|evidence|healthy/);
});

test("keyboard scoped reads announce completion and expiry without announcing each evidence-age update", async (t) => {
  const { page } = await openStatus(t, { answer: projection("healthy"), query: false });
  await page.locator("#assuranceWorkflow").fill(scope.workflow_key);
  await page.locator("#assuranceVersion").fill(String(scope.workflow_version));
  await page.locator("#assuranceWorkRequest").fill(required(scope.work_request_id));
  await page.locator("#readAssurance").focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    () => document.querySelector<HTMLElement>('[data-gap="v5-a01"]')?.dataset.state === "healthy",
  );
  const live = page.locator("#assuranceLive");
  assert.equal(await live.count(), 1, "the assurance result needs a persistent live status region");
  assert.equal(await live.getAttribute("role"), "status");
  assert.equal(await live.getAttribute("aria-live"), "polite");
  assert.equal(await live.getAttribute("aria-atomic"), "true");
  assert.match(required(await live.textContent()), /^Workflow health for demo\.workflow.*v3.*WR-700.*healthy/);
  assert.equal(await page.evaluate(() => document.activeElement?.id), "readAssurance");
  const coverage = await page.locator("#statusLive").textContent();
  await live.evaluate((el) => {
    window.assuranceAnnouncements = [];
    new MutationObserver(() => window.assuranceAnnouncements.push(el.textContent)).observe(el, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
  await page.clock.fastForward(2000);
  assert.deepEqual(await page.evaluate(() => window.assuranceAnnouncements), []);
  await page.clock.fastForward(599000);
  assert.match(required(await live.textContent()), /demo.workflow.*v3.*WR-700.*unknown.*expired/);
  assert.equal(await page.locator('[data-gap="v5-a01"]').getAttribute("data-state"), "unknown");
  await page.clock.fastForward(2000);
  const changes = await page.evaluate(() => window.assuranceAnnouncements);
  assert.equal(changes.length, 1, "only the expiry state change is announced");
  assert.doesNotMatch(required(changes[0]), /old/);
  assert.equal(await page.locator("#statusLive").textContent(), coverage);
});

test("scope validation errors and read refusals are announced", async (t) => {
  for (const refused of [false, true])
    await t.test(refused ? "read refusal" : "invalid scope", async (t) => {
      const { page } = await openStatus(t, { refused, query: false });
      if (refused) {
        await page.locator("#assuranceWorkflow").fill(scope.workflow_key);
        await page.locator("#assuranceVersion").fill(String(scope.workflow_version));
        await page.locator("#assuranceWorkRequest").fill(required(scope.work_request_id));
      }
      await page.locator("#readAssurance").focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(() =>
        /Enter a workflow|refused/.test(String(document.querySelector('[data-gap="v5-a01"]')?.textContent)),
      );
      const live = page.locator("#assuranceLive");
      assert.equal(await live.count(), 1);
      assert.match(
        required(await live.textContent()),
        refused ? /demo.workflow.*v3.*WR-700.*unknown.*refused/ : /Enter a workflow/,
      );
      assert.doesNotMatch(required(await live.textContent()), /private runbook/);
    });
});

test("contradictory truth and malformed instants render unknown in the browser", async (t) => {
  for (const [name, mutate] of [
    [
      "workflow truth",
      (a: Projection) => {
        if (typeof a.workflow_truth.state !== "string") throw new Error("Expected workflow truth state");
        a.workflow_truth.state = "unknown";
      },
    ],
    [
      "local timestamps",
      (a: Projection) => {
        a.evidence.artifact_assessment.observed_at = "2026-10-01T14:55:00";
        a.evidence.artifact_assessment.expires_at = "2026-10-01T15:10:00";
      },
    ],
    [
      "impossible readback",
      (a: Projection) => {
        a.evidence.controller_assessment.readback_at = "2026-02-30T14:55:00Z";
      },
    ],
  ] satisfies [string, (answer: Projection) => void][])
    await t.test(name, async (t) => {
      const answer = projection("healthy");
      mutate(answer);
      const { page } = await openStatus(t, { answer });
      await page.waitForFunction(() => document.querySelector('[data-gap="v5-a01"]')?.textContent?.includes("invalid"));
      assert.equal(await page.locator('[data-gap="v5-a01"]').getAttribute("data-state"), "unknown");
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

test("assurance health uses status tokens in both themes and Color Assist", async (t) => {
  for (const state of ["degraded", "failed"])
    for (const theme of ["dark", "light"])
      for (const assist of ["off", "on"]) {
        await t.test(`${state} ${theme} Color Assist ${assist}`, async (t) => {
          const { page, errors } = await openStatus(t, { answer: projection(state) });
          const covered = page.locator('[data-gap="v5-a01"]');
          await page.waitForFunction(
            (state) => document.querySelector<HTMLElement>('[data-gap="v5-a01"]')?.dataset.state === state,
            state,
          );
          await page.evaluate(
            ({ theme, assist }) => {
              document.documentElement.dataset.theme = theme;
              document.documentElement.dataset.colorAssist = assist;
            },
            { theme, assist },
          );
          const expected = await covered.evaluate(
            (node, token) => {
              const probe = document.createElement("span");
              probe.style.color = `var(${token})`;
              node.append(probe);
              const color = getComputedStyle(probe).color;
              probe.remove();
              return color;
            },
            state === "degraded" ? "--status-warn" : "--status-danger",
          );
          // Color Assist draws the orb as a filled shape, so its colour is the fill rather than the ring.
          const paint = assist === "on" ? "backgroundColor" : "borderTopColor";
          assert.equal(
            await covered
              .locator(".orb")
              .evaluate((node, paint: "backgroundColor" | "borderTopColor") => getComputedStyle(node)[paint], paint),
            expected,
          );
          assert.match(required(await covered.textContent()), new RegExp(state));
          assert.deepEqual(errors, []);
        });
      }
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
  const { page, systemJobReads, scoreboardReads, errors } = await openStatus(t, { signedOut: true, query: false });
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

test("signed-in Status lists Engine and Mac jobs in plain words and turns red only for failing or overdue jobs", async (t) => {
  const systemJobs = {
    checked_at: "2026-09-17T15:00:00.000Z",
    jobs: [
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
  const { page, systemJobReads, errors } = await openStatus(t, { query: false, systemJobs });
  await page.waitForFunction(() => document.querySelectorAll("#systemJobs [data-job]").length === 3);
  assert.equal(await page.locator("#systemJobsBlock").isVisible(), true);
  assert.equal(await page.locator("#systemJobsTitle").textContent(), "System jobs");
  const rows = page.locator("#systemJobs [data-job]");
  assert.deepEqual(await rows.evaluateAll((items) => items.map((item) => item.getAttribute("data-status"))), [
    "overdue",
    "healthy",
    "failing",
  ]);
  assert.deepEqual(
    await rows.locator(".orb").evaluateAll((orbs) => orbs.map((orb) => orb.getAttribute("data-state"))),
    ["urgent", "healthy", "urgent"],
  );
  const [mac, healthy, failing] = await rows.allTextContents();
  assert.match(required(mac), /Mail capture for Dell\s*Mac/);
  assert.match(required(mac), /Overdue · last good run .*12:00 AM/);
  assert.match(required(mac), /Commit abc1234(?!d)/);
  assert.match(required(healthy), /Morning summary\s*Engine/);
  assert.match(required(healthy), /Healthy · Last run .*9:45 AM/);
  assert.match(required(failing), /Failing · 3 runs in a row · 57P01/);
  assert.ok(systemJobReads.length >= 1);
  const saved = await page.evaluate(() => localStorage.getItem("doctorcre.status-snapshot.v1"));
  assert.doesNotMatch(required(saved), /Mail capture|Morning summary|57P01|abc1234/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
});

test("signed-in Status says job status is unavailable when the System jobs answer is unreadable", async (t) => {
  const { page } = await openStatus(t, { query: false, systemJobs: { jobs: [{ label: "Example" }] } });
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
        query: false,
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
      assert.match(required(first), /3 of 5.*within two workdays/);
      assert.match(required(first), /2 of 5 approved.*3 produced an item.*1 failed/);
      assert.match(required(first), /1 of 8 undone/);
      assert.match(required(first), /Not needed.*2/);
      assert.match(required(second), /Dell.*0 sent unchanged.*0 of 0 undone.*None recorded/);
      await panel.getByText("Both partners", { exact: true }).click();
      await panel.getByText("3 of 7 approved · 4 produced an item · 1 failed").waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert.deepEqual(errors, []);
      assert.deepEqual(consoleErrors, []);
    });
});

test("signed-in Status shows a plain message when the scoreboard is unavailable", async (t) => {
  const { page, errors } = await openStatus(t, { query: false, docScoreboard: { error: "Private fixture error" } });
  const panel = page.getByRole("region", { name: "Doc weekly scoreboard" });
  await panel.getByText("Doc scoreboard unavailable", { exact: true }).waitFor();
  assert.doesNotMatch(required(await panel.textContent()), /Private fixture error/);
  assert.deepEqual(errors, []);
});
