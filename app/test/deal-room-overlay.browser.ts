import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test, { after, before, type TestContext } from "node:test";
import type { Locator } from "playwright";
import { animationsSettled, chromium } from "./browser-harness.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";

let browser: Awaited<ReturnType<typeof chromium.launch>>;
let server: Awaited<ReturnType<typeof fixtureServer>>;
const evidence = process.env.DEAL_ROOM_OVERLAY_EVIDENCE || "out/test-artifacts/deal-room-overlays";
before(async () => {
  await mkdir(evidence, { recursive: true });
  server = await fixtureServer();
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

async function open(t: TestContext, width: number, theme: "light" | "dark") {
  const page = await browser.newPage({
    viewport: { width, height: width === 390 ? 844 : 900 },
    reducedMotion: "reduce",
  });
  t.after(() => page.close());
  await page.addInitScript(
    (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
    theme,
  );
  await page.goto(`${server.origin}/deals?view=national&mode=fixture`);
  await page.locator(".account-card").first().click();
  await page.locator("#accountKanban .account-deal-card").first().waitFor();
  await animationsSettled(page);
  return page;
}

async function hit(target: Locator) {
  return target.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return {
      element: element.outerHTML.slice(0, 120),
      rect: { x: box.x, y: box.y, width: box.width, height: box.height },
      reachable: element === top || element.contains(top),
      coveredBy: top?.outerHTML.slice(0, 200),
      inert: Boolean(element.closest("[inert]")),
    };
  });
}

for (const width of [390, 1440])
  for (const theme of ["light", "dark"] satisfies ("light" | "dark")[]) {
    test(`National Accounts leaves the last deal controls reachable with a toast at ${width}px in ${theme}`, async (t) => {
      const page = await open(t, width, theme);
      assert.equal(await page.locator(".confirm-chip, #agendaPanel:not([hidden])").count(), 0);
      await page.evaluate(async () => {
        const { showToast }: typeof import("../src/ui/js/toast.ts") = await import(String("/js/ui-toast.generated.js"));
        showToast("Demo next step updated on the sample practice", { eventId: "demo-event", error: true });
      });
      await animationsSettled(page);
      const card = page.locator("#accountKanban .account-deal-card").last();
      const link = card.locator(".card-open");
      await link.scrollIntoViewIfNeeded();
      const center = await hit(link);
      assert.equal(center.reachable, true, JSON.stringify(center));
      assert.equal(center.inert, false, JSON.stringify(center));
      const agent = card.locator("[data-market-agent]");
      await agent.evaluate((element) => element.scrollIntoView({ block: "center", inline: "nearest" }));
      const target = await hit(agent);
      assert.equal(target.reachable, true, JSON.stringify(target));
      await page.screenshot({ path: join(evidence, `last-controls-${width}-${theme}.png`), animations: "disabled" });
    });
  }
