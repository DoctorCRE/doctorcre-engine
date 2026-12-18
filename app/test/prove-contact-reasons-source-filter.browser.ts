import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";
import type { Browser } from "playwright";
import { chromium } from "playwright";
import { CHROMIUM_SAFETY_ARGS } from "../scripts/chromium-safety-args.ts";
import type { Descriptor } from "../scripts/fixture-http.ts";
import { startFixture } from "../scripts/fixture-http.ts";
import { exerciseSourceFilter, prove } from "../scripts/prove-contact-reasons-source-filter.ts";
import { proofAssetSnapshot } from "./proof-asset-snapshot.ts";
import { commandError } from "./proof-cli-result.ts";

const exec = promisify(execFile);
const snapshot = await proofAssetSnapshot();
async function serverFor(t: TestContext, mode = "pass") {
  const routes = new Map<string, Descriptor>(snapshot);
  routes.set("/app-release", {
    contentType: "application/json",
    body: JSON.stringify({ service: "doctorcre-app", environment: "production", source_commit: "a".repeat(40) }),
  });
  if (mode === "fail")
    routes.set("/js/ui-contact-reasons.generated.js", {
      contentType: "text/javascript",
      body: "export const missing=true;",
    });
  const server = await startFixture({ routes });
  t.after(() => server.close());
  return server.origin;
}
for (const mode of ["pass", "fail"])
  test(`source proof CLI fixture ${mode}`, async (t) => {
    const origin = await serverFor(t, mode);
    await assert.rejects(
      exec(
        process.execPath,
        ["scripts/prove-contact-reasons-source-filter.ts", "--origin", origin, "--timeout-ms", "20000"],
        { timeout: 25000 },
      ),
      (failure) => {
        const error = commandError(failure);
        assert.equal(error.code, mode === "pass" ? 78 : 1, error.stdout + error.stderr);
        const receipt = JSON.parse(error.stdout);
        if (mode === "pass") {
          assert.equal(receipt.deployed_module.status, "passed");
          assert.equal(receipt.natural.status, "insufficient_evidence");
          assert.equal(receipt.deployed_module.assertions.length, 9);
        } else assert.equal(receipt.status, "failed");
        return true;
      },
    );
  });
for (const mode of ["late launch", "stalled evaluation"])
  test(`deadline cleans ${mode}`, async (t) => {
    const origin = await serverFor(t);
    const browsers: Browser[] = [];
    const disconnected = Promise.withResolvers<void>();
    const { promise: acquired, resolve: release } = Promise.withResolvers<void>();
    const engine = {
      launch: async () => {
        const browser = await chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS] });
        browsers.push(browser);
        browser.once("disconnected", () => disconnected.resolve());
        if (mode === "late launch") await acquired;
        return browser;
      },
    };
    t.after(async () => {
      release();
      await Promise.all(browsers.map((browser) => browser.close()));
    });
    const pending = prove({
      origin,
      timeoutMs: 1000,
      engine,
      observe: (page) => page.evaluate(() => new Promise(() => {})),
    });
    await assert.rejects(pending, { exitCode: 78 });
    release();
    await disconnected.promise;
    assert.equal(browsers.length, 1);
    assert.equal(browsers.filter((browser) => browser.isConnected()).length, 0, "zero owned browsers survive");
  });

for (const hostname of ["dataXcms.gov", "data.cmsXgov"])
  test(`source proof rejects lookalike citation host ${hostname}`, async (t) => {
    const origin = await serverFor(t);
    await assert.rejects(
      prove({
        origin,
        observe: async (page, moduleUrl) => {
          await page.evaluate((hostname) => {
            new MutationObserver(() => {
              for (const link of document.querySelectorAll<HTMLAnchorElement>("article a")) {
                const url = new URL(link.href);
                if (url.hostname === "data.cms.gov") {
                  url.hostname = hostname;
                  link.href = url.href;
                }
              }
            }).observe(document.body, { childList: true, subtree: true });
          }, hostname);
          return exerciseSourceFilter(page, moduleUrl);
        },
      }),
      { code: "ERR_ASSERTION", actual: `https://${hostname.toLowerCase()}`, expected: "https://data.cms.gov" },
    );
  });
