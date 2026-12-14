import assert from "node:assert/strict";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { BrowserContext, CDPSession, Page } from "playwright";
import { buildArtifact } from "../scripts/artifact.mjs";
import { CHROMIUM_SAFETY_ARGS } from "../scripts/chromium-safety-args.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { chromium } from "./browser-harness.mjs";
import { ownedServer as startFixtureServer } from "./fixture-probe.ts";
import { homeReminder } from "./fixtures/home-reminder.ts";

const renderedText = "innerText";

type Screen = { id: string; route: string; ready: string; tap: string; complete(): boolean };
type Task = { route: string; fixture: string; ready: string; verify(page: Page): Promise<void> };
type TaskResult = {
  lcpMs: number;
  usefulMs: number;
  requestCount: number;
  criticalBytes: number;
  reads: string[];
  errors: string[];
  resources: { path: string; bytes: number; serviceWorker: boolean }[];
};
type Scenarios = {
  applyPhoneProfile(context: BrowserContext, page: Page): Promise<CDPSession>;
  profile: { viewport: { width: number; height: number } };
  runTaskScenario(args: { page: Page; context: BrowserContext; origin: string; task: Task }): Promise<TaskResult>;
  screens: Screen[];
  tasks: (Task & { id: string })[];
  seedPerformanceScreen(page: Page, id: string): Promise<void>;
};
const scenariosURL = new URL("../scripts/performance-scenarios.mjs", import.meta.url).href;
const { applyPhoneProfile, profile, runTaskScenario, screens }: Scenarios = await import(scenariosURL);

test("the phone Relationships performance scenario opens the visible connection detail", async (t) => {
  const outDir = await temporaryDirectory("doctorcre-perf-artifact-");
  t.after(() => rm(outDir, { recursive: true, force: true }));
  await buildArtifact({ root: fileURLToPath(new URL("../", import.meta.url)), outDir });
  const server = await startFixtureServer({ env: { DOCTORCRE_FIXTURE_ROOT: join(outDir, "site") } });
  t.after(() => server.stop());
  const browser = await chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: profile.viewport, isMobile: true, hasTouch: true });
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === server.url ? route.continue() : route.abort(),
  );
  const scripts = new Map<string, number>();
  const reads: Promise<void>[] = [];
  page.on("response", (response) => {
    if (response.request().resourceType() === "script")
      reads.push(
        (async () => {
          assert.equal(response.ok(), true, response.url());
          scripts.set(response.url(), (await response.body()).length);
        })(),
      );
  });
  const screen = screens.find((screen) => screen.id === "relationships");
  if (!screen) throw Error("Missing Relationships scenario");
  await page.goto(server.url + screen.route, { waitUntil: "networkidle" });
  await page.locator(screen.ready).first().waitFor({ state: "visible", timeout: 10000 });
  await page.locator(screen.tap).first().tap();
  await page.waitForFunction(screen.complete);
  assert.match(await page.locator("#networkDetail")[renderedText](), /Demo Healthcare Lending/);
  assert.match(await page.locator("#networkDetail")[renderedText](), /Can introduce/);
  await Promise.all(reads);
  const budget: { screens: Record<string, { jsBytes: { limit: number }; criticalBytes: { limit: number } }> } =
    JSON.parse(await readFile(new URL("../contracts/performance-budget.v1.json", import.meta.url), "utf8"));
  const { relationships } = budget.screens;
  if (!relationships) throw Error("Missing Relationships performance budget");
  const bytes = [...scripts.values()].reduce((total, size) => total + size, 0);
  assert.ok(
    bytes <= relationships.jsBytes.limit,
    `Relationships loaded ${bytes} JS bytes, budget ${relationships.jsBytes.limit}`,
  );
});

test("the phone Deals performance scenario opens the tapped deal", async (t) => {
  const outDir = await temporaryDirectory("doctorcre-perf-deals-");
  t.after(() => rm(outDir, { recursive: true, force: true }));
  await buildArtifact({ root: fileURLToPath(new URL("../", import.meta.url)), outDir });
  const server = await startFixtureServer({ env: { DOCTORCRE_FIXTURE_ROOT: join(outDir, "site") } });
  t.after(() => server.stop());
  const browser = await chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: profile.viewport, isMobile: true, hasTouch: true });
  const screen = screens.find((screen) => screen.id === "deals");
  if (!screen) throw Error("Missing Deals scenario");
  await page.goto(server.url + screen.route, { waitUntil: "networkidle" });
  await page.locator(screen.ready).first().waitFor({ state: "visible", timeout: 10000 });
  await page.locator(screen.tap).first().tap();
  await page.waitForFunction(screen.complete, null, { timeout: 10000 });
  assert.equal(await page.locator("#panelTitle").textContent(), "Demo Specialty Clinic");
});

test("phone task guard exercises useful outcomes against the built fixture", async (t) => {
  const scenarios: Scenarios = await import(scenariosURL);
  const expected = ["task-leads", "task-deal-link", "task-deal-draft", "task-tour-library"];
  assert.deepEqual(
    scenarios.tasks?.map((task) => task.id),
    expected,
  );
  const outDir = await temporaryDirectory("doctorcre-task-artifact-");
  t.after(() => rm(outDir, { recursive: true, force: true }));
  await buildArtifact({ root: fileURLToPath(new URL("../", import.meta.url)), outDir });
  const server = await startFixtureServer({ env: { DOCTORCRE_FIXTURE_ROOT: join(outDir, "site") } });
  t.after(() => server.stop());
  const browser = await chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS] });
  t.after(() => browser.close());
  for (const task of scenarios.tasks)
    await t.test(task.id, async () => {
      const context = await browser.newContext({
        viewport: profile.viewport,
        isMobile: true,
        hasTouch: true,
        serviceWorkers: "block",
      });
      try {
        const page = await context.newPage();
        if (task.id === "task-leads") await scenarios.applyPhoneProfile(context, page);
        const result = await scenarios.runTaskScenario({ page, context, origin: server.url, task });
        assert.ok(result.lcpMs > 0, "retain LCP alongside useful task readiness");
        assert.ok(result.usefulMs > 0);
        assert.ok(Number.isInteger(result.requestCount) && result.requestCount > 0);
        assert.ok(result.criticalBytes > 0);
        assert.equal(result.reads.length, result.requestCount);
        if (task.id === "task-leads") {
          assert.equal(result.reads.filter((name) => name === "lead-board").length, 4);
          const budget: { screens: Record<string, { jsBytes: { limit: number }; criticalBytes: { limit: number } }> } =
            JSON.parse(await readFile(new URL("../contracts/performance-budget.v1.json", import.meta.url), "utf8"));
          const taskBudget = budget.screens[task.id];
          if (!taskBudget) throw Error("Missing lead task performance budget");
          assert.ok(
            result.criticalBytes <= taskBudget.criticalBytes.limit,
            `Lead task loaded ${result.criticalBytes} bytes, budget ${taskBudget.criticalBytes.limit}`,
          );
        }
        assert.deepEqual(result.errors, []);
      } finally {
        await context.close();
      }
    });
});

test("Leads counts the full visits payload when the read is aborted after headers", async (t) => {
  const browser = await chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: profile.viewport, isMobile: true, hasTouch: true });
  const context = page.context();
  await applyPhoneProfile(context, page);
  const html = "<p>Lead detail</p>";
  await page.route("**/leads", (route) => route.fulfill({ contentType: "text/html", body: html }));
  const visits = "/api/engine/records/lead/30000000-0000-0000-0000-000000000101/visits";
  const task: Task = {
    fixture: "leads",
    route: "/leads",
    ready: "p",
    async verify(page) {
      await page.evaluate(async (path) => {
        const controller = new AbortController();
        await fetch(path, { signal: controller.signal });
        controller.abort();
      }, visits);
    },
  };
  const result = await runTaskScenario({ page, context, origin: "http://localhost", task });
  assert.deepEqual(result.reads, [visits]);
  assert.equal(result.requestCount, 1);
  const bytes = Buffer.byteLength('{"items":[],"counts":{}}');
  assert.deepEqual(
    result.resources.filter((resource) => resource.path === visits),
    [{ path: visits, bytes, serviceWorker: false }],
  );
  assert.equal(result.criticalBytes, Buffer.byteLength(html) + bytes);
});

test("Home timing covers root Home", () => {
  assert.equal(screens.find((screen) => screen.id === "home")?.route, "/");
});
test("Home performance card opening survives calendar, month and Chicago DST boundaries", async (t) => {
  const { seedPerformanceScreen }: Scenarios = await import(scenariosURL);
  const outDir = await temporaryDirectory("doctorcre-home-clock-");
  t.after(() => rm(outDir, { recursive: true, force: true }));
  await buildArtifact({ root: fileURLToPath(new URL("../", import.meta.url)), outDir });
  const server = await startFixtureServer({ env: { DOCTORCRE_FIXTURE_ROOT: join(outDir, "site") } });
  t.after(() => server.stop());
  const browser = await chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS] });
  t.after(() => browser.close());
  const home = screens.find((screen) => screen.id === "home");
  if (!home) throw Error("Missing Home scenario");
  for (const now of [
    "2026-11-05T18:00:00Z",
    "2026-11-01T04:59:59Z",
    "2026-11-01T05:00:00Z",
    "2026-11-01T06:59:59Z",
    "2026-11-01T07:00:00Z",
    "2026-03-08T07:59:59Z",
    "2026-03-08T08:00:00Z",
  ]) {
    await t.test(now, async () => {
      const context = await browser.newContext({
        viewport: profile.viewport,
        isMobile: true,
        hasTouch: true,
        serviceWorkers: "block",
        timezoneId: "America/Chicago",
      });
      try {
        const page = await context.newPage();
        await seedPerformanceScreen(page, home.id);
        await page.clock.install({ time: Date.parse(now) });
        await page.clock.setFixedTime(new Date(now));
        await applyPhoneProfile(context, page);
        await page.goto(server.url + home.route, { waitUntil: "domcontentloaded" });
        assert.equal(await page.evaluate(() => Date.now()), Date.parse(now));
        await page.locator(home.ready).first().waitFor();
        await page
          .locator(home.tap)
          .filter({ has: page.locator(".v2-row-title").getByText(homeReminder.title, { exact: true }) })
          .tap();
        await page.getByRole("dialog", { name: homeReminder.title }).waitFor();
        assert.equal(await page.evaluate(home.complete), true);
        assert.equal(
          await page.locator(".home-inline-review").count(),
          1,
          "timed opening shows the selected card review",
        );
        const pending = await page.evaluateHandle(() => {
          const started = performance.now();
          const result = new Promise<{ elapsed: number; calendar: number }>((resolve) => {
            setTimeout(
              () =>
                requestAnimationFrame(() => {
                  resolve({ elapsed: performance.now() - started, calendar: Date.now() });
                }),
              25,
            );
          });
          return { result };
        });
        await page.clock.runFor(50);
        const measurement = await pending.evaluate(({ result }) => result);
        await pending.dispose();
        assert.ok(measurement.elapsed >= 25, "calendar pin preserves timers and the monotonic measurement clock");
        assert.equal(measurement.calendar, Date.parse(now));
      } finally {
        await context.close();
      }
    });
  }
});
