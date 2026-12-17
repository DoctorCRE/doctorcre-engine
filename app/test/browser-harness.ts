// The one way browser tests get Chromium or WebKit, a wait budget and a fake clock.
//
// Launching a fresh browser for every test and giving each file its own 1-7 s
// wait budget made waits fail at random. Here:
//  - each test process keeps one browser per engine; every launch() hands out
//    its own contexts, so storage, routes, clock and viewport stay per test;
//  - every page waits up to WAIT_MS for a condition before it fails, no
//    request leaves the machine unless the test routes it, and no page
//    captures from the host's microphones;
//  - Back and Forward sent while a page is committing wait it out (steady-history.ts);
//  - BROWSER_CPU_THROTTLE=<n> slows Chromium pages n times (CDP emulation) and
//    BROWSER_ROUTE_JITTER_MS=<ms> answers each routed request up to <ms> late,
//    so a CI-starved runner can be reproduced locally.
import { execFileSync } from "node:child_process";
import { rmSync, writeSync } from "node:fs";
import { after } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type {
  Browser,
  BrowserContext,
  BrowserContextOptions,
  BrowserType,
  LaunchOptions,
  Page,
  Route,
  Request as RouteRequest,
} from "playwright";
import { chromium as playwrightChromium, webkit as playwrightWebkit } from "playwright";
import { CHROMIUM_SAFETY_ARGS } from "../scripts/chromium-safety-args.mjs";
import { startFixtureServer } from "../scripts/fixture-server.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { ensureBrowserAssets } from "./browser-assets.ts";
import { steadyHistory } from "./steady-history.ts";

// Some suites import generated modules in Node before launching a page.
await ensureBrowserAssets();

export const WAIT_MS = 30_000;
const CONTEXT_CLOSE_MS = 10_000;
const BROWSER_CLOSE_MS = 45_000;
const throttle = Number(process.env.BROWSER_CPU_THROTTLE || 1);
const jitter = Number(process.env.BROWSER_ROUTE_JITTER_MS || 0);
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
type PooledBrowser = { browser: Browser; close: () => Promise<void> };
export type HarnessBrowser = {
  newContext(options?: BrowserContextOptions): Promise<BrowserContext>;
  newPage(options?: BrowserContextOptions): Promise<Page>;
  newRoutedPage(options?: BrowserContextOptions): Promise<{ page: Page; close(): Promise<void> }>;
  close(): Promise<void>;
};
export type BrowserEngine = { launch(options?: LaunchOptions): Promise<HarnessBrowser>; skip?: string | false };

const pools: Map<string, Promise<PooledBrowser>>[] = [];
let browserTemp: string | undefined;

export function webkitSkipReason(
  platform = process.platform,
  macOSVersion = platform === "darwin"
    ? execFileSync("/usr/bin/sw_vers", ["-productVersion"], { encoding: "utf8" }).trim()
    : "",
): string | false {
  return platform === "darwin" && Number(macOSVersion.split(".")[0]) >= 27
    ? "Playwright 1.63.0 webkit-2359 crashes on macOS 27+ with missing _WKBrowserContext. Do not run playwright install webkit; WebKit coverage stays in Linux CI."
    : false;
}

class BrowserCloseTimeout extends Error {}

async function closeWithin<T>(closing: Promise<T>, resource: string, budgetMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new BrowserCloseTimeout(`${resource} close timed out after ${budgetMs} ms`)),
      budgetMs,
    );
  });
  try {
    return await Promise.race([closing, expired]);
  } finally {
    clearTimeout(timer);
  }
}

async function finishBrowserShutdown(closing: Promise<unknown>) {
  try {
    await closeWithin(closing, "Playwright browser", BROWSER_CLOSE_MS);
  } catch (error) {
    if (!(error instanceof BrowserCloseTimeout)) throw error;
    // Playwright force-kills its owned browser process groups on worker exit.
    try {
      writeSync(2, `\n${error.message}\n`);
    } finally {
      process.exit(1);
    }
  }
}

async function closePools() {
  const browsers = pools.flatMap((pool) => [...pool.values()]);
  for (const pool of pools) pool.clear();
  const launched = await Promise.allSettled(browsers);
  const closed = await Promise.allSettled(
    launched.flatMap((result) => (result.status === "fulfilled" ? [result.value.close()] : [])),
  );
  const failed = closed.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}

after(async () => {
  try {
    await finishBrowserShutdown(closePools());
  } finally {
    if (browserTemp) rmSync(browserTemp, { recursive: true, force: true });
    browserTemp = undefined;
  }
});

function browserEngine(engine: BrowserType): BrowserEngine {
  const launched = new Map<string, Promise<PooledBrowser>>();
  // Keep each engine's launch options in its own pool.
  pools.push(launched);
  return {
    async launch(options: LaunchOptions = {}): Promise<HarnessBrowser> {
      if (!browserTemp) {
        browserTemp = temporaryDirectory("doctorcre-browser-");
      }
      const key = JSON.stringify(options);
      let pooled = launched.get(key);
      if (!pooled) {
        pooled = engine
          .launch({
            ...options,
            env: { ...process.env, ...options.env, TMPDIR: browserTemp, TEMP: browserTemp, TMP: browserTemp },
            ...(engine === playwrightChromium ? { args: [...CHROMIUM_SAFETY_ARGS, ...(options.args || [])] } : {}),
          })
          .then((browser) => {
            let closing: Promise<void> | undefined;
            return { browser, close: () => (closing ??= browser.close()) };
          });
        launched.set(key, pooled);
      }
      const { browser, close } = await pooled;
      const contexts = new Set<BrowserContext>();
      let closing: Promise<void> | undefined;
      async function finishContextShutdown<T>(closing: Promise<T>, resource: string) {
        try {
          return await closeWithin(closing, resource, CONTEXT_CLOSE_MS);
        } catch (error) {
          if (error instanceof BrowserCloseTimeout) {
            if (launched.get(key) === pooled) launched.delete(key);
            await finishBrowserShutdown(close());
          }
          throw error;
        }
      }

      async function newContext(options: BrowserContextOptions = {}) {
        // Sizes follow the pointer: a phone-wide viewport stands for a phone, so it gets a touch screen.
        const context = await browser.newContext({ hasTouch: (options.viewport?.width ?? 1280) <= 760, ...options });
        contexts.add(context);
        context.once("close", () => contexts.delete(context));
        context.setDefaultTimeout(WAIT_MS);
        context.on("page", (page) => steadyHistory(page, WAIT_MS));
        // Tests never reach the network. A page's Google Fonts link held its
        // load event, and so page.goto, until an outside server answered. A
        // request a test does not route itself and that leaves this machine is refused.
        await context.route(
          (url) => !LOOPBACK.has(url.hostname),
          (route) => route.abort().catch(() => {}),
        );
        // Synthetic HTTP fixtures have no live upgrade. Page routes can supply their own notices.
        await context.routeWebSocket(
          (url) => url.pathname === "/api/engine/live",
          (socket) => {
            socket.send(JSON.stringify({ type: "hello", epoch: "fixture", seq: 0 }));
            socket.onMessage((message) => {
              if (message === "ping") socket.send("pong");
            });
          },
        );
        // Nor do they reach the host's microphones. On a Mac the browser's own
        // getUserMedia, fake capture device or not, can wait forever on the
        // host audio stack, and that stuck request starved every later
        // recording in the shared browser. Linux CI has no such stack. A test
        // that records installs its own synthetic stream after this one.
        await context.addInitScript(() => {
          if (navigator.mediaDevices)
            navigator.mediaDevices.getUserMedia = async () => {
              throw new DOMException("Browser tests never capture from host devices", "NotAllowedError");
            };
        });
        return context;
      }
      async function newPage(options: BrowserContextOptions = {}, pendingRoutes?: Set<Promise<unknown>>) {
        const context = await newContext(options);
        const page = await context.newPage();
        if (throttle > 1 && engine === playwrightChromium)
          await (await context.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: throttle });
        if (jitter > 0 || pendingRoutes) {
          const addRoute = page.route.bind(page);
          let jitterState = 1;
          page.route = (url, handler, options) =>
            addRoute(
              url,
              (route: Route, request: RouteRequest) => {
                const handled = (async () => {
                  if (jitter > 0) {
                    jitterState = (Math.imul(1664525, jitterState) + 1013904223) >>> 0;
                    await delay(jitter * (jitterState / 2 ** 32));
                  }
                  return handler(route, request);
                })();
                if (!pendingRoutes) return handled;
                pendingRoutes.add(handled);
                return handled.finally(() => pendingRoutes.delete(handled));
              },
              options,
            );
        }
        return page;
      }
      return {
        newContext,
        newPage: (options = {}) => newPage(options),
        async newRoutedPage(options = {}) {
          const pendingRoutes = new Set<Promise<unknown>>();
          const page = await newPage(options, pendingRoutes);
          return {
            page,
            close() {
              return finishContextShutdown(
                (async () => {
                  // Unrouting can resume a request while its handler is still running.
                  while (pendingRoutes.size) await Promise.allSettled(pendingRoutes);
                  await page.context().close();
                })(),
                "Playwright routed page",
              );
            },
          };
        },
        close() {
          closing ??= (async () => {
            const results = await finishContextShutdown(
              Promise.allSettled([...contexts].map((context) => context.close())),
              "Playwright context",
            );
            const failed = results.find((result) => result.status === "rejected");
            if (failed) throw failed.reason;
          })();
          return closing;
        },
      };
    },
  };
}

export const chromium = browserEngine(playwrightChromium);
export const webkit: BrowserEngine = { ...browserEngine(playwrightWebkit), skip: webkitSkipReason() };

// The first hello triggers a reread even when the fixture has no changes.
export function quietLiveSocket(page: Page) {
  return page.routeWebSocket(
    (url) => url.pathname === "/api/engine/live",
    () => {},
  );
}

export async function returnToTab(page: Page) {
  await page.evaluate(() => {
    for (const value of ["hidden", "visible"]) {
      Object.defineProperty(document, "visibilityState", { configurable: true, value });
      document.dispatchEvent(new Event("visibilitychange"));
    }
  });
}

export async function fixtureServer({ root }: { root?: string } = {}, capability?: unknown) {
  const server = await startFixtureServer({ env: root ? { DOCTORCRE_FIXTURE_ROOT: root } : {} }, capability);
  return { origin: server.url, close: server.stop };
}

// page.waitForFunction treats a returned promise as truthy, so an async
// predicate (one that imports an app module to read its state) returns at once
// without waiting. This evaluates the predicate to completion until it holds;
// the deadline also bounds an evaluation that never resolves.
export async function waitForAsync(
  page: Page,
  predicate: (arg: unknown) => unknown,
  arg?: unknown,
  budgetMs = WAIT_MS,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`waitForAsync: condition not met after ${budgetMs} ms: ${predicate}`)),
      budgetMs,
    );
  });
  try {
    while (!(await Promise.race([page.evaluate(predicate, arg), expired]))) {
      await Promise.race([delay(25), expired]);
    }
  } finally {
    clearTimeout(timer);
  }
}

// Reruns `check` until its assertions pass, for the same budget as every page
// wait, then rethrows the last failure: the web-first form of "sleep, then
// assert" for state that arrives asynchronously (a held request, a reread).
export async function settles<T>(check: () => T | Promise<T>, budgetMs = WAIT_MS): Promise<T> {
  const deadline = Date.now() + budgetMs;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() >= deadline) throw error;
    }
    await delay(25);
  }
}

// A layout read during an entrance animation sees transformed, fractional
// boxes (a 44px target measures 43.6px mid-slide). Wait for every running,
// finite animation to finish before measuring; paused and endless ones stay.
export async function animationsSettled(page: Page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter(
          (animation) =>
            animation.playState === "running" && Number.isFinite(animation.effect?.getComputedTiming().endTime),
        )
        .map((animation) => animation.finished.catch(() => {})),
    ),
  );
}

// A clock that stays at `time` until the test advances it. Installing at
// `time` and then pausing races the wall clock: any real millisecond between
// the two calls makes pauseAt(time) a step into the past. Install at the epoch
// before the page has timers, then jump forward.
//
// Playwright 1.64 starts each new document's clock running and schedules one
// real-time tick (up to 100 ms) before it replays the pause, and the replay
// never cancels that tick. On a starved runner the tick lands after the page
// has armed a zero-delay timer and runs it with the clock "paused". The init
// script below, registered after Playwright's own, cancels the tick so the
// replayed log alone decides whether time moves. test-harness.browser.ts fails
// if a Playwright upgrade renames these internals.
const pausedContexts = new WeakSet<BrowserContext>();

export async function pausedClock(page: Page, time: number | string | Date) {
  const context = page.context();
  if (pausedContexts.has(context)) {
    throw new Error("pausedClock is context-wide; install it once before opening additional tabs");
  }
  pausedContexts.add(context);
  try {
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(time);
    await context.addInitScript(() => {
      const host: unknown = Reflect.get(globalThis, "__pwClock");
      const clock: unknown = typeof host === "object" && host !== null ? Reflect.get(host, "controller") : undefined;
      if (typeof clock !== "object" || clock === null) return;
      const tick: unknown = Reflect.get(clock, "_currentRealTimeTimer");
      if (typeof tick !== "object" || tick === null) return;
      if (!("cancel" in tick) || typeof tick.cancel !== "function")
        throw new TypeError("The clock tick has no cancel()");
      tick.cancel();
      Reflect.set(clock, "_currentRealTimeTimer", undefined);
    });
  } catch (error) {
    pausedContexts.delete(context);
    throw error;
  }
}

export { componentDocument } from "./component-document.ts";
