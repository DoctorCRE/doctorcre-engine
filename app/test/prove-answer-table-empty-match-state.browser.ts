import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import type { Browser, LaunchOptions } from "playwright";
import { chromium } from "playwright";
import { z } from "zod";
import { CHROMIUM_SAFETY_ARGS } from "../scripts/chromium-safety-args.mjs";
import { startFixture } from "../scripts/fixture-http.mjs";
import { prove } from "../scripts/prove-answer-table-empty-match-state.mjs";
import { proofAssetSnapshot } from "./proof-asset-snapshot.mjs";
import { required } from "./test-values.ts";

const receiptSchema = z.looseObject({
  status: z.string(),
  assertions: z.array(z.unknown()),
});
const snapshot = await proofAssetSnapshot();
const run = (origin: string, fixture = true) =>
  new Promise<{ code: number | null; receipt: z.infer<typeof receiptSchema> }>((resolve, reject) => {
    const child = spawn(process.execPath, [
      "scripts/prove-answer-table-empty-match-state.mjs",
      "--origin",
      origin,
      ...(fixture ? ["--fixture"] : []),
    ]);
    let output = "";
    child.stdout.on("data", (data) => {
      output += data;
    });
    child.on("error", reject);
    child.on("exit", (code) => resolve({ code, receipt: receiptSchema.parse(JSON.parse(output)) }));
  });
test("proof uses checked-out assets, distinguishes fixture evidence and cleans owned browsers", async (t) => {
  let server: Awaited<ReturnType<typeof startFixture>> | undefined;
  const prepare = async (mode?: string) => {
    await server?.close();
    const routes = new Map(
      [...snapshot].map(([key, value]) => [
        key,
        mode === "missing"
          ? { status: 404 }
          : {
              ...value,
              body:
                mode === "fail"
                  ? value.body.toString().replaceAll("No recorded rows in this answer", "Incorrect empty response")
                  : value.body,
            },
      ]),
    );
    routes.set("/app-release", {
      contentType: "application/json",
      body: JSON.stringify({ service: "doctorcre-app", environment: "production", source_commit: "a".repeat(40) }),
    });
    server = await startFixture({ routes });
    return server.origin;
  };
  t.after(() => server?.close());
  let origin: string | undefined;
  for (const [name, fixture, expected] of [
    ["pass", true, 0],
    ["fail", true, 1],
    ["missing", true, 78],
    ["pass", false, 78],
  ] as const)
    await t.test(`${name} fixture=${fixture}`, async () => {
      origin = await prepare(name);
      const result = await run(origin, fixture);
      assert.equal(result.code, expected, JSON.stringify(result.receipt));
      if (expected === 0) assert.ok(required(result.receipt.assertions).length > 30);
      if (!fixture) assert.equal(result.receipt.status, "insufficient_evidence");
    });
  for (const path of ["/..%2fpackage.json", "/%2e%2e%2fpackage.json"]) {
    const response = await fetch(required(origin) + path);
    assert.equal(response.status, 400, "encoded traversal is refused");
  }
  origin = await prepare("pass");
  for (const scenario of ["stalled evaluation", "late launch"])
    await t.test(`${scenario} exits 78 without owned survivors`, { timeout: 15000 }, async (t) => {
      const ready = Promise.withResolvers<{ browser: Browser; pid: number }>(),
        release = Promise.withResolvers<void>(),
        closed = Promise.withResolvers<void>();
      const engine = {
        async launch(options: LaunchOptions) {
          const server = await chromium.launchServer({
            ...options,
            args: [...CHROMIUM_SAFETY_ARGS, ...(options.args || [])],
          });
          t.after(() => server.close());
          const pid = required(server.process().pid);
          const browser = await chromium.connect(server.wsEndpoint());
          const originalClose = browser.close.bind(browser);
          let closing: Promise<void> | undefined;
          browser.close = () =>
            (closing ??= (async () => {
              await originalClose();
              await server.close();
              closed.resolve();
            })());
          t.after(() => browser.close());
          if (scenario === "late launch") {
            ready.resolve({ browser, pid });
            await release.promise;
          } else {
            const originalContext = browser.newContext.bind(browser);
            browser.newContext = async (...args) => {
              const context = await originalContext(...args),
                originalPage = context.newPage.bind(context);
              context.newPage = async () => {
                const page = await originalPage();
                page.evaluate = () => {
                  ready.resolve({ browser, pid });
                  return new Promise(() => {});
                };
                return page;
              };
              return context;
            };
          }
          return browser;
        },
      };
      t.after(() => release.resolve());
      const pending = prove({ origin: required(origin), timeoutMs: 2500, fixture: true, engine });
      const acquired = await Promise.race([
        ready.promise,
        pending.then((receipt) => assert.fail(`Proof returned before ${scenario}: ${JSON.stringify(receipt)}`)),
      ]);
      const receipt = await pending;
      release.resolve();
      assert.equal(receipt.exitCode, 78, JSON.stringify(receipt));
      await closed.promise;
      assert.equal(acquired.browser.isConnected(), false);
      assert.throws(() => process.kill(acquired.pid, 0), { code: "ESRCH" });
    });
});
