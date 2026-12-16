import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { buildArtifact } from "../scripts/artifact.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { animationsSettled, chromium } from "./browser-harness.mjs";
import { controlFloor } from "./control-floor.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";

let outDir: string | undefined;
let server: Awaited<ReturnType<typeof fixtureServer>> | undefined;
before(async () => {
  outDir = await temporaryDirectory("doctorcre-brief-home-");
  await buildArtifact({ root: fileURLToPath(new URL("../", import.meta.url)), outDir });
  server = await fixtureServer({ root: join(outDir, "site") });
});
after(async () => {
  await server?.close();
  if (outDir) await rm(outDir, { recursive: true, force: true });
});

// The owner scope on the Invoices band replaced the retired Today sidebar's reminder owner buttons.
for (const width of [1280, 390])
  for (const theme of ["light", "dark"]) {
    test(`built Invoices owner buttons read All, Joe and Dell and fit at ${width}px in ${theme}`, async (t) => {
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
      await page.goto(`${server?.origin}/invoices`);
      await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
      await page.locator("[data-invoice]").first().waitFor();
      await animationsSettled(page);
      const buttons = page.getByRole("group", { name: "Owner", exact: true }).getByRole("button");
      const targets = await buttons.evaluateAll((nodes) =>
        nodes.map((node) => {
          const { width, height } = node.getBoundingClientRect();
          return { label: node.textContent, width, height, fits: node.scrollWidth <= node.clientWidth };
        }),
      );
      assert.deepEqual(
        targets.map((target) => target.label),
        ["All", "Joe", "Dell"],
      );
      // A pointer needs the WCAG 2.2 24px target; touch screens keep the 44px floor.
      const floor = width > 760 ? 24 : controlFloor(width);
      for (const target of targets)
        assert.ok(
          target.fits && target.width >= floor && target.height >= floor,
          `${target.label}: ${target.width}x${target.height}`,
        );
    });
  }
