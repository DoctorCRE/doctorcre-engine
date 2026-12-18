import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "playwright";
import { chromium } from "./browser-harness.ts";
import { routeLeads } from "./leads-browser-fixture.ts";

const {
  componentDocument,
}: {
  componentDocument(
    page: Page,
    origin: string,
    options: { html?: string; owner?: string; dispose?(page: Page): Promise<void> },
  ): Promise<void>;
} = await import(new URL("./browser-harness.ts", import.meta.url).href);
const {
  exerciseSourceFilter,
}: {
  exerciseSourceFilter(page: Page, moduleUrl: string): Promise<string[]>;
} = await import(new URL("../scripts/prove-contact-reasons-source-filter.ts", import.meta.url).href);

for (const width of [390, 1280])
  for (const theme of ["light", "dark"] satisfies ("light" | "dark")[])
    test(`source filter lifecycle ${width}px ${theme}`, async (t) => {
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width, height: 1000 }, colorScheme: theme });
      await routeLeads(page);
      await componentDocument(page, "http://localhost", { owner: "source filter" });
      const assertions = await exerciseSourceFilter(page, "http://localhost/js/ui-contact-reasons.generated.js");
      assert.equal(assertions.length, 9);
    });
