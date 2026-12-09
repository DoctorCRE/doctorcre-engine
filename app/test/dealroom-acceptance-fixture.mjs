import { temporaryDirectory } from '../scripts/temp-directory.mjs';
import { before, after } from 'node:test';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FixtureHtmlRewriter } from './fixtures/worker-html.ts';
import { buildArtifact } from '../scripts/artifact.mjs';
import { createQaServer } from '../scripts/qa-fixture-server.mjs';
import { chromium } from './browser-harness.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const evidence = join(root, 'out/test-artifacts/dealroom-acceptance');
let outDir, server, browser, origin;

function useDealroomAcceptanceArtifact() {
  before(async () => {
    globalThis.HTMLRewriter = FixtureHtmlRewriter;
    outDir = await temporaryDirectory('dealroom-acceptance-');
    await buildArtifact({ root, outDir, commit: '0'.repeat(40) });
    server = await (await createQaServer({ buildRoot: join(outDir, 'site') })).start();
    origin = server.origin;
    browser = await chromium.launch();
    await mkdir(evidence, { recursive: true });
  });
  after(async () => {
    Reflect.deleteProperty(globalThis, 'HTMLRewriter');
    await browser?.close();
    if (server) await server.close();
    if (outDir) await rm(outDir, { recursive: true, force: true });
  });
}

/**
 * @param {import('node:test').TestContext} t
 * @param {{ origin: string, close: () => Promise<void> }} [fixture]
 */
function dealPages(t, fixture) {
  /** @type {Array<() => Promise<void>>} */
  const closePages = [];
  t.after(async () => {
    try {
      const results = await Promise.allSettled(closePages.map(close => close()));
      const failure = results.find(result => result.status === 'rejected');
      if (failure) throw failure.reason;
    } finally {
      await fixture?.close();
    }
  });
  return {
    origin: fixture?.origin ?? origin,
    /** @param {import('playwright').BrowserContextOptions} [options] */
    async newPage(options) {
      const { page, close } = await browser.newRoutedPage(options);
      closePages.push(close);
      return page;
    },
  };
}

/** @param {import('node:test').TestContext} t */
async function startDealFixture(t) {
  const fixture = await (await createQaServer({ buildRoot: join(outDir, 'site') })).start();
  return dealPages(t, fixture);
}
export { evidence, outDir, origin, dealPages, startDealFixture, useDealroomAcceptanceArtifact };
