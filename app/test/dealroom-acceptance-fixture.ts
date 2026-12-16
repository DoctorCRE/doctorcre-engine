import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { after, before, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { BrowserContextOptions } from "playwright";
import { buildArtifact } from "../scripts/artifact.mjs";
import { createQaServer } from "../scripts/qa-fixture-server.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { chromium } from "./browser-harness.mjs";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const evidence = join(root, "out/test-artifacts/dealroom-acceptance");
type Server = { origin: string; close(): Promise<void> };
let outDir: string, server: Server, browser: Awaited<ReturnType<typeof chromium.launch>>, origin: string;

function useDealroomAcceptanceArtifact() {
  before(async () => {
    Reflect.set(globalThis, "HTMLRewriter", FixtureHtmlRewriter);
    outDir = await temporaryDirectory("dealroom-acceptance-");
    await buildArtifact({ root, outDir, commit: "0".repeat(40) });
    server = await (await createQaServer({ buildRoot: join(outDir, "site") })).start();
    origin = server.origin;
    browser = await chromium.launch();
    await mkdir(evidence, { recursive: true });
  });
  after(async () => {
    Reflect.deleteProperty(globalThis, "HTMLRewriter");
    await browser?.close();
    if (server) await server.close();
    if (outDir) await rm(outDir, { recursive: true, force: true });
  });
}

function dealPages(t: TestContext, fixture?: Server) {
  const closePages: Array<() => Promise<void>> = [];
  t.after(async () => {
    try {
      const results = await Promise.allSettled(closePages.map((close) => close()));
      const failure = results.find((result) => result.status === "rejected");
      if (failure) throw failure.reason;
    } finally {
      await fixture?.close();
    }
  });
  return {
    origin: fixture?.origin ?? origin,
    async newPage(options?: BrowserContextOptions) {
      const { page, close } = await browser.newRoutedPage(options);
      closePages.push(close);
      return page;
    },
  };
}

async function startDealFixture(t: TestContext) {
  const fixture = await (await createQaServer({ buildRoot: join(outDir, "site") })).start();
  return dealPages(t, fixture);
}

export { dealPages, evidence, origin, outDir, startDealFixture, useDealroomAcceptanceArtifact };
