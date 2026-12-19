import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import test from "node:test";
import { uiAssets } from "../scripts/ui-bundle.ts";
import { animationsSettled, chromium } from "./browser-harness.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";
import { required } from "./test-values.ts";

const radioAppAsset = (async () => {
  const source = await readFile(new URL("../src/ui/js/app.ts", import.meta.url), "utf8");
  const assets = await uiAssets((path) =>
    path === "src/ui/js/app.ts"
      ? Promise.resolve(`${source}\nReflect.set(globalThis, "radioTest", { showConflict, nextStepForm, state });`)
      : readFile(new URL(`../${path}`, import.meta.url)),
  );
  return required(assets.get("js/ui-app.generated.js"));
})();

declare const window: Window & {
  radioTest: {
    state: { deals: ReadonlyMap<string, unknown> };
    showConflict(conflict: {
      conflict_id: string;
      field: string;
      a: { actor: string; value: boolean };
      b: { actor: string; value: boolean };
    }): void;
    nextStepForm(dealId: string): Promise<void>;
  };
};
// v2 controls are 28px on a fine pointer (tokens.css sets --touch to 28px there) and 44px on touch.
const controlFloor = (width: number) => (width > 760 ? 28 : 44);

for (const width of [1280, 390])
  for (const theme of ["light", "dark"] satisfies ("light" | "dark")[]) {
    test(`conflict choices keep native radios beside their captions at ${width}px ${theme}`, async (t) => {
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
        window.radioTest.showConflict({
          conflict_id: "synthetic-conflict",
          field: "attention",
          a: { actor: "dell", value: true },
          b: { actor: "joe", value: false },
        });
      }, theme);
      const radios = page.locator('#dialogBody input[type="radio"]');
      await radios.first().waitFor();
      await animationsSettled(page);
      await radios.first().focus();
      if (process.env.UI_SCREENSHOT_DIR) {
        await mkdir(process.env.UI_SCREENSHOT_DIR, { recursive: true });
        await page.screenshot({ path: `${process.env.UI_SCREENSHOT_DIR}/conflict-${width}-${theme}.png` });
      }
      const geometry = await radios.evaluateAll((nodes) =>
        nodes.map((radio) => {
          const box = radio.getBoundingClientRect();
          const label = radio.closest("label");
          const strong = label?.querySelector("strong");
          if (!label || !strong) throw Error("Missing conflict radio label or caption");
          const caption = strong.getBoundingClientRect();
          return {
            width: box.width,
            height: box.height,
            captionLeft: caption.left,
            right: box.right,
            top: box.top,
            bottom: box.bottom,
            captionTop: caption.top,
            captionBottom: caption.bottom,
            targetHeight: label.getBoundingClientRect().height,
          };
        }),
      );
      assert.equal(geometry.length, 2);
      for (const box of geometry) {
        assert.ok(box.width > 0 && box.width <= 24, `radio width ${box.width}px`);
        assert.ok(box.height > 0 && box.height <= 24, `radio height ${box.height}px`);
        assert.ok(box.captionLeft >= box.right, "caption sits beside the radio");
        assert.ok(box.captionTop < box.bottom && box.captionBottom > box.top, "caption shares the radio line");
        assert.ok(box.targetHeight >= controlFloor(width), `label keeps a full-size target (${box.targetHeight}px)`);
      }
      await page.getByText("Your proposed value", { exact: true }).click();
      assert.equal(await radios.nth(1).isChecked(), true);
      assert.equal(await radios.first().isChecked(), false);
      await page.keyboard.press("ArrowUp");
      assert.equal(await radios.first().isChecked(), true);
      await page.keyboard.press("Escape");
      await page.evaluate(() => {
        const app = window.radioTest;
        const [id] = app.state.deals.keys();
        if (id === undefined) throw Error("Missing fixture deal");
        void app.nextStepForm(id);
      });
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
