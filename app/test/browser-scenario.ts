import { rm } from "node:fs/promises";
import type { TestContext } from "node:test";
import type { BrowserContextOptions, Page, Request } from "playwright";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { chromium, WAIT_MS } from "./browser-harness.mjs";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";

// Register holds after response routes so release resumes the original adapter.
export async function scenario(
  t: Pick<TestContext, "after">,
  {
    now,
    timezone = "America/Chicago",
    seed = {},
    root,
    page: pageOptions = {},
  }: {
    now?: string | Date | number;
    timezone?: string | undefined;
    seed?: Record<string, unknown>;
    root?: string;
    page?: BrowserContextOptions;
  } = {},
) {
  const instant = now === undefined ? undefined : new Date(now).getTime();
  if (instant !== undefined && !Number.isFinite(instant)) throw new TypeError("Invalid scenario time");
  const records = structuredClone(seed);
  const outputDir = temporaryDirectory("doctorcre-scenario-");
  const holds = new Set<{ release(): void }>();
  const failures: Error[] = [];
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let server: Awaited<ReturnType<typeof fixtureServer>> | undefined;
  let page: Page;
  let closing: Promise<void> | undefined;
  async function closeResources() {
    const results = await Promise.allSettled([
      browser?.close(),
      server?.close(),
      rm(outputDir, { recursive: true, force: true }),
    ]);
    const errors = [
      ...failures,
      ...results.filter((result) => result.status === "rejected").map((result) => result.reason),
    ];
    if (errors.length) throw new AggregateError(errors, "Scenario cleanup failed");
  }
  async function teardown() {
    if (!closing)
      closing = (async () => {
        for (const hold of holds) hold.release();
        try {
          await page?.unrouteAll({ behavior: "ignoreErrors" });
        } finally {
          await closeResources();
        }
      })();
    return closing;
  }
  t.after(teardown);
  try {
    server = await fixtureServer(root === undefined ? {} : { root });
    browser = await chromium.launch();
    page = await browser.newPage({ ...pageOptions, timezoneId: timezone });
    if (instant !== undefined) await page.clock.setFixedTime(instant);
  } catch (error) {
    await teardown();
    throw error;
  }
  const { origin } = server;
  return {
    page,
    origin,
    records,
    outputDir,
    get now() {
      return instant === undefined ? undefined : new Date(instant);
    },
    teardown,
    async open(path = "/", options?: Parameters<Page["goto"]>[1]) {
      if (closing) throw new Error("Scenario is closed");
      try {
        return await page.goto(new URL(path, origin).href, options);
      } catch (error) {
        await teardown();
        throw error;
      }
    },
    async hold(matcher: string | RegExp | ((request: Request) => boolean), { timeout = WAIT_MS } = {}) {
      if (closing) throw new Error("Scenario is closed");
      if (!(timeout > 0 && timeout <= WAIT_MS)) throw new RangeError("Hold timeout must be within the wait budget");
      const { promise: pending, resolve: resume } = Promise.withResolvers<void>();
      const { promise: requested, resolve: acknowledge, reject: rejectRequest } = Promise.withResolvers<Request>();
      // Cleanup may run before a caller awaits acknowledgement.
      requested.catch(() => {});
      const hold = {
        requested,
        release() {
          clearTimeout(timer);
          resume();
          rejectRequest(new Error("Hold released before a request arrived"));
        },
      };
      holds.add(hold);
      const timer = setTimeout(() => {
        failures.push(new Error(`Scenario hold exceeded ${timeout} ms`));
        hold.release();
      }, timeout);
      await page.route(typeof matcher === "function" ? "**/*" : matcher, async (route) => {
        if (typeof matcher === "function" && !matcher(route.request())) return route.fallback();
        acknowledge(route.request());
        await pending;
        await route.fallback();
      });
      return hold;
    },
  };
}
