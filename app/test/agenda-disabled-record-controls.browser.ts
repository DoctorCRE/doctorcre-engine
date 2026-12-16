import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "playwright";
import { chromium } from "./browser-harness.mjs";
import { componentDocument } from "./component-document.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";

const {
  exerciseAgenda,
}: {
  exerciseAgenda(page: Page, url: string): Promise<{ activations: unknown; assertions: number }>;
} = await import(new URL("../scripts/prove-agenda-disabled-record-controls.ts", import.meta.url).href);

for (const width of [390, 1440]) {
  test(`native record activation follows agenda state at ${width}px`, async (t) => {
    const server = await fixtureServer();
    t.after(() => server.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await componentDocument(page, server.origin, { owner: "agenda disabled controls" });
    const result = await exerciseAgenda(page, `${server.origin}/js/ui-agenda.generated.js`);
    assert.deepEqual(result.activations, { open: 6, step: 6 });
    assert.ok(result.assertions > 40);
  });
}
