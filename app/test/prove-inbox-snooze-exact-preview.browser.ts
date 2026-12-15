import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import test, { after, before, type TestContext } from "node:test";
import type { Browser, LaunchOptions, Locator, Page } from "playwright";
import { chromium } from "playwright";
import { z } from "zod";
import { buildArtifact } from "../scripts/artifact.mjs";
import { CHROMIUM_SAFETY_ARGS } from "../scripts/chromium-safety-args.mjs";
import { loadFixtureAssets } from "../scripts/fixture-assets.mjs";
import type { Descriptor } from "../scripts/fixture-http.mjs";
import { startFixture } from "../scripts/fixture-http.mjs";
import { prove } from "../scripts/prove-inbox-snooze-exact-preview.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { required } from "./test-values.ts";

let out: string;
let manifest: Awaited<ReturnType<typeof buildArtifact>>["manifest"];
before(async () => {
  out = await temporaryDirectory("snooze-proof-");
  ({ manifest } = await buildArtifact({ root: process.cwd(), outDir: out }));
});
after(async () => {
  if (out) await rm(out, { recursive: true, force: true });
});
async function server(t: TestContext, broken = false) {
  const root = resolve(out, "site");
  const assets = await loadFixtureAssets({
    root,
    manifest: new Map(
      manifest.files.filter((row) => row.path.startsWith("js/")).map((row) => ["/" + row.path, row.path]),
    ),
  });
  const responses = new Map<string, Descriptor>(assets);
  responses.set("/app-release", {
    contentType: "application/json",
    body: JSON.stringify({ service: "doctorcre-app", environment: "production", source_commit: "a".repeat(40) }),
  });
  // Central time may sit in a shared chunk, so the broken deploy loses it in every script.
  if (broken)
    for (const [path, response] of responses)
      if (path.startsWith("/js/"))
        responses.set(path, {
          ...response,
          body: required(response.body).toString().replaceAll("America/Chicago", "UTC"),
        });
  const fixture = await startFixture({ routes: responses });
  t.after(() => fixture.close());
  return fixture.origin;
}
const receiptSchema = z.looseObject({
  ok: z.boolean(),
  deployed_module: z.looseObject({ mutation_requests: z.number() }).optional(),
  natural: z.looseObject({ status: z.string() }).optional(),
});
function cli(origin: string, timeout = 15000) {
  return new Promise<{ code: number | null; receipt: z.infer<typeof receiptSchema>; stderr: string }>(
    (resolve, reject) => {
      const child = spawn(
        process.execPath,
        ["scripts/prove-inbox-snooze-exact-preview.mjs", "--origin", origin, "--timeout-ms", String(timeout)],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      let stdout = "",
        stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      child.on("error", reject);
      child.on("exit", (code) => resolve({ code, receipt: receiptSchema.parse(JSON.parse(stdout)), stderr }));
    },
  );
}
test("CLI fixture passes deployed assertions but natural acceptance exits 78", async (t) => {
  const result = await cli(await server(t));
  assert.equal(result.code, 78, result.stderr);
  assert.equal(result.receipt.ok, true, JSON.stringify(result.receipt));
  assert.equal(required(result.receipt.deployed_module).mutation_requests, 0);
  assert.equal(required(result.receipt.natural).status, "insufficient_evidence");
});
test("CLI broken deployed fixture cannot pass", async (t) => {
  const result = await cli(await server(t, true), 15000);
  assert.equal(result.receipt.ok, false);
  assert.equal(result.code, 1);
});
for (const delayedRelease of [false, true])
  test(delayedRelease
    ? "release deadline before acquisition launches no browser"
    : "late launch closes its acquired browser after deadline with no survivor", { timeout: 20000 }, async (t) => {
    const deadline = new AbortController();
    const releaseStarted = Promise.withResolvers<void>();
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    let calls = 0;
    t.mock.method(AbortSignal, "timeout", (ms: number) =>
      calls++ < (delayedRelease ? 2 : 1) ? deadline.signal : timeout(ms),
    );
    if (delayedRelease) {
      const fetch = globalThis.fetch;
      t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
        if (new URL(String(args[0])).pathname === "/app-release") {
          releaseStarted.resolve();
          return new Promise((_, reject) => {
            const signal = required(args[1]?.signal);
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        }
        return fetch(...args);
      });
    }
    const origin = await server(t);
    const acquisition: { browser?: Browser; pending?: Promise<Browser> } = {};
    let launches = 0;
    const { promise: closed, resolve: disposed } = Promise.withResolvers<void>();
    const { promise: delivery, resolve: deliver } = Promise.withResolvers<void>();
    const engine = {
      launch(options: LaunchOptions) {
        launches++;
        acquisition.pending = (async () => {
          const browser = await chromium.launch({
            ...options,
            args: [...CHROMIUM_SAFETY_ARGS, ...(options.args || [])],
            timeout: 15000,
          });
          acquisition.browser = browser;
          deadline.abort(new DOMException("Controlled browser deadline", "TimeoutError"));
          await delivery;
          return new Proxy(browser, {
            get(target, key) {
              if (key === "close")
                return async () => {
                  await target.close();
                  disposed();
                };
              const value = Reflect.get(target, key);
              return typeof value === "function" ? value.bind(target) : value;
            },
          });
        })();
        return acquisition.pending;
      },
    };
    t.after(async () => {
      deliver();
      await acquisition.pending?.catch(() => {});
      await acquisition.browser?.close();
    });
    const proof = assert.rejects(
      prove({ origin, timeoutMs: 15000, engine }),
      (error: unknown) =>
        error instanceof Error && (error.name === "TimeoutError" || ("exitCode" in error && error.exitCode === 78)),
    );
    if (delayedRelease) {
      await releaseStarted.promise;
      deadline.abort(new DOMException("Controlled release deadline", "TimeoutError"));
    }
    await proof;
    const { pending, browser } = acquisition;
    if (!pending) {
      assert.equal(delayedRelease, true, "late-launch probe must reach acquisition");
      assert.equal(launches, 0);
      assert.equal(browser, undefined);
      return;
    }
    assert.equal(delayedRelease, false, "release deadline must prevent acquisition");
    assert.equal(launches, 1);
    assert.equal(required(browser).isConnected(), true, "browser delivery is still pending after deadline");
    deliver();
    await pending;
    await closed;
    assert.equal(required(browser).isConnected(), false);
  });
test("stalled evaluation closes only the acquired browser on deadline", async (t) => {
  const origin = await server(t);
  const acquisition: { browser?: Browser } = {};
  let stalled = false;
  const wrapLocator = (locator: Locator): Locator =>
    new Proxy(locator, {
      get(target, key) {
        if (key === "evaluateAll")
          return () => {
            stalled = true;
            return new Promise(() => {});
          };
        if (key === "locator") return (...args: Parameters<Locator["locator"]>) => wrapLocator(target.locator(...args));
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  const engine = {
    async launch(options: LaunchOptions) {
      const browser = await chromium.launch({ ...options, args: [...CHROMIUM_SAFETY_ARGS, ...(options.args || [])] });
      acquisition.browser = browser;
      return new Proxy(browser, {
        get(target, key) {
          if (key === "newContext")
            return async (...args: Parameters<Browser["newContext"]>) => {
              const context = await target.newContext(...args);
              return new Proxy(context, {
                get(target, key) {
                  if (key === "newPage")
                    return async () => {
                      const page = await target.newPage();
                      return new Proxy(page, {
                        get(target, key) {
                          if (key === "getByRole")
                            return (...args: Parameters<Page["getByRole"]>) =>
                              args[0] === "dialog" ? wrapLocator(target.getByRole(...args)) : target.getByRole(...args);
                          const value = Reflect.get(target, key);
                          return typeof value === "function" ? value.bind(target) : value;
                        },
                      });
                    };
                  const value = Reflect.get(target, key);
                  return typeof value === "function" ? value.bind(target) : value;
                },
              });
            };
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
  };
  t.after(async () => {
    await acquisition.browser?.close();
  });
  await assert.rejects(
    prove({ origin, timeoutMs: 3000, engine }),
    (error: unknown) =>
      error instanceof Error && (error.name === "TimeoutError" || ("exitCode" in error && error.exitCode === 78)),
  );
  assert.equal(stalled, true);
  assert.equal(required(acquisition.browser).isConnected(), false);
});
