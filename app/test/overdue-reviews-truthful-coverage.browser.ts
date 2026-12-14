import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { buildArtifact } from "../scripts/artifact.mjs";
import { CHROMIUM_SAFETY_ARGS } from "../scripts/chromium-safety-args.mjs";
import { createQaServer } from "../scripts/qa-fixture-server.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";

const { assertCoverage }: { assertCoverage(): Promise<{ passed: boolean }[]> } = await import(
  new URL("../scripts/prove-overdue-reviews-truthful-coverage.mjs", import.meta.url).href
);

test("public mount coverage at phone and desktop widths", async (t) => {
  const outDir = temporaryDirectory("coverage-browser-", t);
  await buildArtifact({ root: process.cwd(), outDir });
  const server = await (await createQaServer({ buildRoot: join(outDir, "site") })).start();
  t.after(() => {
    void server.close();
  });
  const browser = await chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS] });
  t.after(() => browser.close());
  for (const width of [390, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.goto(server.origin);
    const assertions = await page.evaluate(assertCoverage);
    assert.ok(assertions.length > 10);
    assert.ok(assertions.every((a) => a.passed));
    await page.close();
  }
});
