import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import test, { after, before } from "node:test";
import type { Locator } from "playwright";
import { chromium } from "./browser-harness.mjs";
import { controlFloor } from "./control-floor.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";
import { chooseFilter, routeLeads } from "./leads-browser-fixture.mjs";

async function renderedText(locator: Locator): Promise<string> {
  await locator.waitFor({ state: "attached" });
  const texts = await locator.allInnerTexts();
  const [text] = texts;
  if (texts.length !== 1 || text === undefined) throw Error("Expected one element for rendered text");
  return text;
}

let server: Awaited<ReturnType<typeof fixtureServer>> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
before(async () => {
  server = await fixtureServer();
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
});
for (const width of [390, 1440])
  for (const theme of ["light", "dark"])
    test(`shared cards at ${width} in ${theme}`, async (t) => {
      if (!browser || !server) throw Error("Shared card fixture did not start");
      const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: "reduce" });
      t.after(() => page.close());
      await page.addInitScript(
        (theme) =>
          localStorage.setItem(
            "doctorcre.visual-preferences",
            JSON.stringify({ theme, walkthroughSeen: { joe: true, dell: true } }),
          ),
        theme,
      );
      for (const [surface, path, selector] of [
        ["home", "/", ".home-move-row, .home-slice [data-inbox-row]"],
        ["deals-board", "/deals", ".kanban-column .kanban-card"],
        ["deals-list", "/deals?view=list", ".deal-row"],
        ["parked", "/deals", '.kanban-column[data-column="parked"] .kanban-card'],
        ["email-deal", "/deals?deal=d01", "#panelEmailFollowups article"],
        ["leads", "/leads", ".lead-card, .lead-row"],
        ["leads-list", "/leads", ".lead-row"],
      ] satisfies [string, string, string][]) {
        if (surface.startsWith("leads")) await routeLeads(page);
        await page.goto(`${surface.startsWith("leads") ? "http://localhost" : server.origin}${path}`);
        if (surface === "leads-list") {
          await page.locator(".lead-card, .lead-row").first().waitFor();
          await chooseFilter(page, "stage", "archived");
        }
        if (surface === "parked") {
          await page.getByRole("button", { name: "Display options" }).click();
          await page.getByRole("checkbox", { name: /^Parked/ }).click();
          await page.keyboard.press("Escape");
        }
        await page.locator(selector).first().waitFor();
        await page.locator(selector).first().scrollIntoViewIfNeeded();
        const dir = "out/test-artifacts/card-shape/after";
        await mkdir(dir, { recursive: true });
        await page.screenshot({ path: `${dir}/${surface}-${width}-${theme}.png` });
        await writeFile(
          `${dir}/${surface}-${width}-${theme}.json`,
          JSON.stringify(
            await page.locator(selector).evaluateAll((cards) =>
              cards.map((card) => ({
                height: card.getBoundingClientRect().height,
                text: card.textContent,
                radius: getComputedStyle(card).borderRadius,
                border: getComputedStyle(card).borderWidth,
              })),
            ),
            null,
            2,
          ),
        );
        const card = page.locator(selector).first();
        if (surface === "home") {
          const title = card.locator(".v2-row-title, h3");
          assert.equal(await title.count(), 1);
          assert.ok((await renderedText(title)).trim());
          const box = await card.boundingBox();
          assert.ok(box && box.height >= controlFloor(width));
        } else {
          assert.equal(
            await card.locator(".work-card-title, .v2-card-title, .v2-row-title").count(),
            1,
            `${surface} card title`,
          );
          assert.equal(
            await card.locator(".work-card-meta, .v2-card-meta, .v2-row-meta").count(),
            1,
            `${surface} card meta`,
          );
        }
        // Phone shows the board as one grouped list of flat rows; desktop draws each deal as a tile.
        if (surface === "deals-board" && width > 760) {
          // The v2 card draws its 1px edge as an inset ring so the edge never changes the card's size.
          const style = await card.evaluate((node) => {
            const s = getComputedStyle(node);
            return {
              radius: parseFloat(s.borderRadius),
              edge: parseFloat(s.borderLeftWidth) > 0 || /inset/.test(s.boxShadow),
              background: s.backgroundColor,
            };
          });
          assert.ok(
            style.radius > 0 && style.edge && style.background !== "rgba(0, 0, 0, 0)",
            `${surface} has a tile surface`,
          );
          const overflowing = await page
            .locator(selector)
            .evaluateAll((cards) =>
              cards
                .filter((card) => card.scrollWidth > card.clientWidth)
                .map((card) => card.getAttribute("aria-label")),
            );
          assert.deepEqual(overflowing, [], "board cards wrap their contents within the tile");
          assert.equal(
            await page.locator(".kanban-card:not(.parked-card) .work-card-status").count(),
            0,
            "column stage is not a chip",
          );
        }
        if (surface.startsWith("leads")) {
          assert.match(await renderedText(card.locator(".v2-card-title, .v2-row-title")), /^Dr\. Example \d+$/);
          const offersClaim = (await card.locator("[data-claim]").count()) === 1;
          const meta = await renderedText(card.locator(".v2-card-meta, .v2-row-meta"));
          assert.ok(
            offersClaim ? !/^Unclaimed\b/.test(meta) : /^Unclaimed\b/.test(meta),
            "an unclaimed lead offers Claim in the first lane, or reads Unclaimed, never both",
          );
          assert.equal(
            await card.locator('a[href^="tel:"], a[href^="mailto:"]').count(),
            0,
            "lead contact details belong in the pane",
          );
        }
        if (surface === "deals-list" && width === 1440) {
          const title = await card.locator(".work-card-title").boundingBox();
          const phase = await card.locator("..").getByRole("heading", { level: 3 }).boundingBox();
          const next = await card.locator(".deal-row-next").boundingBox();
          const owner = await card.locator(".work-card-meta").boundingBox();
          if (!title || !phase || !next || !owner) throw Error("Missing deal row bounds");
          assert.ok(owner.x + owner.width <= width, "owner is inside the viewport");
          assert.ok(phase.y < title.y, "the phase heading precedes its deals");
          assert.ok(title.x < next.x && next.x < owner.x, "desktop has name, next step and owner columns");
          assert.ok(Math.abs(title.y - owner.y) < 25, "owner shares the title row");
          const box = await card.boundingBox();
          assert.ok(box && box.height <= 160, "list rows stay compact");
        }
        if (surface === "email-deal")
          assert.equal(await card.locator(".work-card-status").count(), 0, "proposal type is not a state");

        // A pointer needs the WCAG 2.2 24px target on a computer, the size of v2's inline ghost buttons; touch screens keep the 44px floor.
        const targetFloor = width > 760 ? 24 : controlFloor(width);
        for (const target of await page
          .locator(selector)
          .first()
          .locator("button:visible, a:visible, summary:visible, select:visible")
          .all()) {
          // A Home row's or Leads card's title control stretches over its row, and a whole Deals card or list row answers a click,
          // so the row or card is the target; a control clipped away until the row has keyboard focus is no pointer target.
          const [coversRow, clipped] = await target.evaluate((node) => [
            (node.matches("[data-row-opens] > .inbox-copy > h3 > a, .lead-card .lead-open") &&
              getComputedStyle(node, "::after").position === "absolute") ||
              node.matches(".kanban-card .card-open"),
            getComputedStyle(node).clipPath !== "none",
          ]);
          if (clipped) continue;
          const box = await (coversRow ? card : target).boundingBox();
          assert.ok(box && box.height >= targetFloor && box.width >= targetFloor, `${surface} has full-size targets`);
        }
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          true,
          `${surface} fits`,
        );
      }
    });
