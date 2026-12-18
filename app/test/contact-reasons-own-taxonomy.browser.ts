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
  exerciseContactReasons,
}: {
  exerciseContactReasons(page: Page, moduleUrl: string): Promise<string[]>;
} = await import(new URL("../scripts/prove-contact-reasons-own-taxonomy.ts", import.meta.url).href);

type TaxonomyTransition =
  | { edge: "retry"; source: string }
  | { edge: "retire"; busy: string | null; unavailable: boolean; cards: number };

declare const window: Window & {
  taxonomyTransitions: TaxonomyTransition[];
  taxonomyObserver: AbortController;
  taxonomyProof: { payload: { coverage: [{ source: string }, ...unknown[]] } };
};

for (const width of [390, 1280])
  for (const colorScheme of ["light", "dark"] satisfies ("light" | "dark")[]) {
    test(`own contact taxonomy ${width}px ${colorScheme}`, async (t) => {
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width, height: 1000 }, colorScheme });
      await routeLeads(page);
      await componentDocument(page, "http://localhost", {
        dispose: (page) => page.evaluate(() => window.taxonomyObserver.abort()),
      });
      await page.evaluate(() => {
        window.taxonomyTransitions = [];
        window.taxonomyObserver = new AbortController();
        document.addEventListener(
          "click",
          (event) => {
            if (event.target instanceof Element && event.target.closest("[data-retry-reasons]")) {
              window.taxonomyTransitions.push({
                edge: "retry",
                source: window.taxonomyProof.payload.coverage[0].source,
              });
            }
          },
          { capture: true, signal: window.taxonomyObserver.signal },
        );
        window.addEventListener(
          "doctorcre-session-invalidated",
          () => {
            const host = document.querySelector("#taxonomy-proof");
            if (!host || host.textContent === null) throw Error("Missing taxonomy fixture");
            window.taxonomyTransitions.push({
              edge: "retire",
              busy: host.getAttribute("aria-busy"),
              unavailable: host.textContent.includes("Contact reasons unavailable"),
              cards: host.querySelectorAll(".work-card").length,
            });
          },
          { signal: window.taxonomyObserver.signal },
        );
      });
      const assertions = await exerciseContactReasons(page, "http://localhost/js/ui-contact-reasons.generated.js");
      assert.ok(assertions.includes("retired session ignores late results"));
      const transitions = await page.evaluate(() => window.taxonomyTransitions);
      for (const source of ["constructor", "toString", "__proto__"]) {
        assert.ok(
          transitions.some((row) => row.edge === "retry" && row.source === source),
          `missing unsuccessful Retry for ${source}`,
        );
      }
      for (const expected of [
        { edge: "retire", busy: "true", unavailable: false, cards: 0 },
        { edge: "retire", busy: "false", unavailable: true, cards: 0 },
        { edge: "retire", busy: "true", unavailable: true, cards: 0 },
      ])
        assert.ok(
          transitions.some((row) => JSON.stringify(row) === JSON.stringify(expected)),
          `missing retirement ${JSON.stringify(expected)}`,
        );
    });
  }
