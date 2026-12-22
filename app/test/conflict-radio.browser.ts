import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { uiAssets } from "../scripts/ui-bundle.ts";
import { chromium } from "./browser-harness.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";
import { required } from "./test-values.ts";

const radioAppAsset = (async () => {
  const source = await readFile(new URL("../src/ui/js/app.ts", import.meta.url), "utf8");
  const assets = await uiAssets((path) =>
    path === "src/ui/js/app.ts"
      ? Promise.resolve(`${source}\nReflect.set(globalThis, "radioTest", { nextStepForm, state });`)
      : readFile(new URL(`../${path}`, import.meta.url)),
  );
  return required(assets.get("js/ui-app.generated.js"));
})();

declare const window: Window & {
  radioTest: {
    state: {
      deals: ReadonlyMap<string, unknown>;
      client: { getDeal(id: string): Promise<{ deal: { id: string; seen: number }; next_actions: [] }> };
    };
    nextStepForm(dealId: string): Promise<void>;
  };
};

for (const width of [1280, 390])
  for (const theme of ["light", "dark"] satisfies ("light" | "dark")[]) {
    test(`next-step text keeps its full width and touch height at ${width}px ${theme}`, async (t) => {
      const server = await fixtureServer();
      t.after(() => server.close());
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
      const body = await radioAppAsset;
      await page.route("**/js/ui-app.generated.js{,?v=*}", (route) =>
        route.fulfill({
          contentType: "text/javascript",
          body,
        }),
      );
      await page.goto(`${server.origin}/deals?view=national&mode=fixture`);
      await page.waitForFunction(() => window.radioTest?.state.deals.size > 0);
      await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
        const app = window.radioTest;
        const [id] = app.state.deals.keys();
        if (id === undefined) throw Error("Missing fixture deal");
        app.state.client.getDeal = async (dealId) => ({ deal: { id: dealId, seen: 1 }, next_actions: [] });
        return app.nextStepForm(id);
      }, theme);
      const text = await page.locator("#stepText").evaluate((input) => {
        const field = input.closest(".field");
        if (!field) throw Error("Missing next-step field");
        return {
          width: input.getBoundingClientRect().width,
          fieldWidth: field.getBoundingClientRect().width,
          height: input.getBoundingClientRect().height,
        };
      });
      assert.ok(Math.abs(text.width - text.fieldWidth) < 1, "text input remains full width");
      assert.ok(text.height >= 44, "text input keeps its touch height");
    });
  }
