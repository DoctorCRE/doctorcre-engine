import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { type Browser, chromium, type Page, type Response as PageResponse } from "playwright";
import { ownedServer as startFixtureServer } from "../test/fixture-probe.ts";
import { directoryFixture } from "../test/fixtures/vendor-directory.synthetic.ts";
import { CHROMIUM_SAFETY_ARGS } from "./chromium-safety-args.ts";
import {
  applyPhoneProfile,
  profile,
  runTaskScenario,
  screens,
  seedPerformanceScreen,
  tasks,
} from "./performance-scenarios.ts";

type ResponseSource = Pick<Page, "on" | "off">;
type ScreenSample = { lcpMs: number; interactionMs: number; jsBytes: number; trace: string; scripts: string[] };
type Screen = (typeof screens)[number];
type Task = (typeof tasks)[number];
type TaskSample = Awaited<ReturnType<typeof runTaskScenario>> & { trace: string };
type ScreenResult = {
  lcpMs: number | undefined;
  jsBytes: number;
  interactionMs: number | undefined;
  samples: ScreenSample[];
};
type TaskResult = {
  lcpMs: number | undefined;
  usefulMs: number | undefined;
  requestCount: number;
  criticalBytes: number;
  samples: TaskSample[];
};
type Run = { browser: Browser; url: string; output: string };
type Build = Awaited<ReturnType<typeof readBuild>>;
type MeasureOptions = {
  root?: string;
  launchBrowser?: () => Promise<Browser>;
  startServer?: typeof startFixtureServer;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const field = (value: unknown, key: string): unknown => (isRecord(value) ? value[key] : undefined);
const FIXTURE_TIME = new Date("2026-11-04T18:00:00Z");
const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1];

export function collectScriptResponses(page: ResponseSource) {
  const scripts = new Map<string, number>();
  const pending = new Set<Promise<void>>();
  const errors: Error[] = [];
  const onResponse = (response: PageResponse) => {
    if (response.request().resourceType() !== "script") return;
    const read = (async () => {
      if (!response.ok()) throw Error(`script failed: ${response.url()}`);
      scripts.set(response.url(), (await response.body()).length);
    })().catch((error: Error) => {
      if (!/Target page, context or browser has been closed/.test(error.message)) errors.push(error);
    });
    pending.add(read);
    void read.then(() => pending.delete(read));
  };
  page.on("response", onResponse);
  return {
    async finish() {
      page.off("response", onResponse);
      await Promise.all(pending);
      if (errors.length) throw errors[0];
      return scripts;
    },
  };
}

async function readBuild(root: string) {
  const budget: unknown = JSON.parse(await readFile(join(root, "contracts/performance-budget.v1.json"), "utf8"));
  const homeSamples = field(field(budget, "homeLoad"), "samples");
  if (typeof homeSamples !== "number") throw Error("invalid Home load policy");
  const manifest: unknown = JSON.parse(await readFile(join(root, "dist/doctorcre-app.manifest.json"), "utf8"));
  const archive = await readFile(join(root, "dist/doctorcre-app.tar"));
  const digest = createHash("sha256").update(archive).digest("hex");
  if ((await readFile(join(root, "dist/doctorcre-app.tar.sha256"), "utf8")).trim() !== `${digest}  doctorcre-app.tar`)
    throw Error("build digest mismatch");
  const sourceCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  if (field(manifest, "source_commit") !== sourceCommit) throw Error("build source differs from checkout");
  const manifestFiles = field(manifest, "files");
  if (!Array.isArray(manifestFiles)) throw Error("invalid build manifest");
  const scriptFiles = manifestFiles.flatMap((file: unknown) => {
    const path = field(file, "path");
    return typeof path === "string" && /\.(m?js)$/.test(path) ? [{ path, sha256: field(file, "sha256") }] : [];
  });
  const bundleFiles = await Promise.all(
    scriptFiles.map(async (file) => {
      const bytes = await readFile(join(root, "dist/site", file.path));
      if (createHash("sha256").update(bytes).digest("hex") !== file.sha256)
        throw Error(`build file mismatch: ${file.path}`);
      return { path: file.path, jsBytes: bytes.length, gzipBytes: gzipSync(bytes).length };
    }),
  );
  const bundle = {
    jsBytes: bundleFiles.reduce((n, file) => n + file.jsBytes, 0),
    gzipBytes: bundleFiles.reduce((n, file) => n + file.gzipBytes, 0),
    files: bundleFiles,
  };
  return { homeSamples, sourceCommit, digest, bundle };
}

const phoneContext = (browser: Browser) =>
  browser.newContext({
    viewport: profile.viewport,
    deviceScaleFactor: profile.deviceScaleFactor,
    isMobile: true,
    hasTouch: true,
    serviceWorkers: "block",
  });

async function timeNextInteraction(page: Page, screen: Screen) {
  const isComplete = await page.evaluateHandle<() => boolean>(`(${screen.complete.toString()})`);
  await page.evaluate((isComplete) => {
    Reflect.set(window, "__perfInteraction", null);
    document.addEventListener(
      "pointerdown",
      (event) => {
        const start = event.timeStamp;
        const check = () => {
          if (isComplete())
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                Reflect.set(window, "__perfInteraction", performance.now() - start);
              }),
            );
          else requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      },
      { once: true, capture: true },
    );
  }, isComplete);
}

async function measureScreenPage(
  page: Page,
  url: string,
  screen: Screen,
  responses: ReturnType<typeof collectScriptResponses>,
  failures: string[],
  trace: string,
): Promise<ScreenSample> {
  await page.addInitScript(() => {
    Reflect.set(window, "__perfLcp", null);
    new PerformanceObserver((list) => {
      Reflect.set(window, "__perfLcp", list.getEntries().at(-1)?.startTime);
    }).observe({ type: "largest-contentful-paint", buffered: true });
  });
  await page.goto(url + screen.route, { waitUntil: "networkidle" });
  await page.locator(screen.ready).first().waitFor({ state: "visible" });
  await page.waitForFunction(() => Reflect.get(window, "__perfLcp") > 0);
  const lcpMs: unknown = await page.evaluate(() => Reflect.get(window, "__perfLcp"));
  await timeNextInteraction(page, screen);
  await page.locator(screen.tap).first().tap();
  await page.waitForFunction(() => Reflect.get(window, "__perfInteraction") > 0);
  const interactionMs: unknown = await page.evaluate(() => Reflect.get(window, "__perfInteraction"));
  const js = await responses.finish();
  if (failures.length) throw Error(`screen errors: ${failures.join("; ")}`);
  const jsBytes = [...js.values()].reduce((n, bytes) => n + bytes, 0);
  if (
    typeof lcpMs !== "number" ||
    typeof interactionMs !== "number" ||
    ![lcpMs, interactionMs, jsBytes].every((n) => Number.isFinite(n) && n > 0)
  )
    throw Error("missing performance measurement");
  return {
    lcpMs: Math.round(lcpMs),
    interactionMs: Math.ceil(interactionMs),
    jsBytes,
    trace,
    scripts: [...js.keys()].map((value) => new URL(value).pathname).sort(),
  };
}

async function screenSample(run: Run, screen: Screen, index: number): Promise<ScreenSample> {
  const context = await phoneContext(run.browser);
  const trace = `${screen.id}-${index + 1}.zip`;
  await context.tracing.start({ screenshots: true, snapshots: true });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  // Reuse the directory journey's populated fixture; no CARR endpoint is used.
  if (screen.id === "vendors")
    await page.route("**/api/v1/business/**", (route) =>
      route.fulfill({ json: directoryFixture(route.request().url()) }),
    );
  await seedPerformanceScreen(page, screen.id);
  await page.clock.setFixedTime(FIXTURE_TIME);
  await applyPhoneProfile(context, page);
  const responses = collectScriptResponses(page);
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  try {
    return await measureScreenPage(page, run.url, screen, responses, failures, trace);
  } finally {
    try {
      await responses.finish();
    } finally {
      try {
        await context.tracing.stop({ path: join(run.output, trace) });
      } finally {
        await context.close();
      }
    }
  }
}

async function measureScreen(run: Run, screen: Screen, sampleCount: number): Promise<ScreenResult> {
  const samples: ScreenSample[] = [];
  for (let index = 0; index < sampleCount; index++) samples.push(await screenSample(run, screen, index));
  const result = {
    lcpMs: median(samples.map((sample) => sample.lcpMs)),
    jsBytes: Math.max(...samples.map((sample) => sample.jsBytes)),
    interactionMs: median(samples.map((sample) => sample.interactionMs)),
    samples,
  };
  if (screen.id === "home")
    console.log(
      `Home LCP samples (ms): ${samples.map((sample) => sample.lcpMs).join(", ")}; median: ${result.lcpMs} ms`,
    );
  console.log(`${screen.id}: LCP=${result.lcpMs}ms JS=${result.jsBytes}B interaction=${result.interactionMs}ms`);
  return result;
}

async function taskSample(run: Run, task: Task, index: number): Promise<TaskSample> {
  const context = await phoneContext(run.browser);
  const trace = `${task.id}-${index + 1}.zip`;
  await context.tracing.start({ screenshots: true, snapshots: true });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(30000);
    await page.clock.setFixedTime(FIXTURE_TIME);
    await applyPhoneProfile(context, page);
    return { ...(await runTaskScenario({ page, context, origin: run.url, task })), trace };
  } finally {
    await context.tracing.stop({ path: join(run.output, trace) });
    await context.close();
  }
}

async function measureTask(run: Run, task: Task): Promise<TaskResult> {
  const samples: TaskSample[] = [];
  for (let index = 0; index < profile.samples; index++) samples.push(await taskSample(run, task, index));
  const result = {
    lcpMs: median(samples.map((sample) => sample.lcpMs)),
    usefulMs: median(samples.map((sample) => sample.usefulMs)),
    requestCount: Math.max(...samples.map((sample) => sample.requestCount)),
    criticalBytes: Math.max(...samples.map((sample) => sample.criticalBytes)),
    samples,
  };
  console.log(
    `${task.id}: LCP=${result.lcpMs}ms useful=${result.usefulMs}ms requests=${result.requestCount} critical=${result.criticalBytes}B`,
  );
  return result;
}

async function measureAll(run: Run, build: Build, progress: { screen: string }) {
  const screenResults: [string, ScreenResult][] = [];
  for (const screen of screens) {
    progress.screen = screen.id;
    const sampleCount = screen.id === "home" ? build.homeSamples : profile.samples;
    screenResults.push([screen.id, await measureScreen(run, screen, sampleCount)]);
  }
  const taskResults: [string, TaskResult][] = [];
  for (const task of tasks) {
    progress.screen = task.id;
    taskResults.push([task.id, await measureTask(run, task)]);
  }
  const report = {
    schema: "doctorcre-performance-report.v1",
    taskMeasurement: {
      usefulMs:
        "Navigation start through verified useful task outcome, including scripted actions. Offline measures the same-tab reload after online preparation.",
      requestCount:
        "API, session, MCP and change-feed requests plus in-memory fixture public client calls through the useful outcome. Includes offline preparation. Maximum across cold samples.",
      criticalBytes:
        "Successful same-origin decoded response body bytes through the useful outcome, including offline shell preparation. Not compressed wire bytes. Maximum across cold samples.",
      policy:
        "Task scenarios block non-loopback resources and use synthetic adapters only. Each sample uses a cold context.",
      scenarios: Object.fromEntries(tasks.map((task) => [task.id, task.conditions])),
    },
    measuredAt: new Date().toISOString(),
    sourceCommit: build.sourceCommit,
    prHeadCommit: process.env.PERFORMANCE_PR_HEAD_SHA || build.sourceCommit,
    buildDigest: build.digest,
    browserVersion: run.browser.version(),
    nodeVersion: process.version,
    platform: process.platform,
    profile,
    screens: Object.fromEntries([...screenResults, ...taskResults]),
    bundle: build.bundle,
  };
  await writeFile(join(run.output, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  // One complete line in the job log, so a hosted run can be rebaselined with
  // `performance-budget.ts --rebaseline` after its artifact has expired.
  // Base64url: Actions masking rewrites braces when a multi-line secret is set.
  const logged = {
    ...report,
    screens: Object.fromEntries([
      ...screenResults.map(([id, { samples, ...metrics }]) => [
        id,
        id === "home" ? { ...metrics, samples: samples.map(({ lcpMs }) => ({ lcpMs })) } : metrics,
      ]),
      ...taskResults.map(([id, { samples: _samples, ...metrics }]) => [id, metrics]),
    ]),
    bundle: { jsBytes: build.bundle.jsBytes, gzipBytes: build.bundle.gzipBytes },
  };
  console.log(`performance-report ${Buffer.from(JSON.stringify(logged)).toString("base64url")}`);
}

const failureSummary = (screen: string, error: unknown) =>
  [
    "<!-- doctorcre-performance-budget -->",
    "### Mobile performance budget",
    "",
    "Measurement failed.",
    `Screen: ${screen}`,
    "",
    "```text",
    (error instanceof Error ? error.message : String(error)).replaceAll("```", ""),
    "```",
    "",
  ].join("\n");

export async function measurePerformance({
  root = fileURLToPath(new URL("../", import.meta.url)),
  launchBrowser = () => chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS] }),
  startServer = startFixtureServer,
}: MeasureOptions = {}) {
  const output = join(root, "test-artifacts/performance");
  const progress = { screen: "setup" };
  try {
    await mkdir(output, { recursive: true });
    const build = await readBuild(root);
    let server: Awaited<ReturnType<typeof startServer>> | undefined;
    let browser: Browser | undefined;
    try {
      server = await startServer({ env: { DOCTORCRE_FIXTURE_ROOT: join(root, "dist/site") } });
      const { url } = server;
      browser = await launchBrowser();
      await measureAll({ browser, url, output }, build, progress);
    } finally {
      try {
        await browser?.close();
      } finally {
        await server?.stop();
      }
    }
  } catch (error) {
    const summary = failureSummary(progress.screen, error);
    await mkdir(output, { recursive: true });
    await writeFile(join(output, "summary.md"), summary);
    console.error(summary);
    process.exitCode = 3;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await measurePerformance();
