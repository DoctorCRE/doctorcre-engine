import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildArtifact } from "../scripts/artifact.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { chromium } from "./browser-harness.mjs";
import { ownedServer as startFixtureServer } from "./fixture-probe.ts";

type MountDealOfferRounds = (
  element: Element,
  options: { dealId: string; offers: readonly unknown[]; propertyLabels: Record<string, string> },
) => { dispose(): void };

const dealId = "11111111-1111-4111-8111-111111111111";
const propA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const propB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const offer = (round: number, fields: Record<string, unknown>) => ({
  id: `00000000-0000-4000-8000-${String(round).padStart(12, "0")}`,
  deal_id: dealId,
  property_id: propA,
  round,
  answers_round: null,
  from_party_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  from_role: "listing_agent",
  offered_at: `2026-12-0${round}T15:00:00Z`,
  expires_on: "2099-01-31",
  status: "open",
  documents: [],
  claims: [],
  ...fields,
});
const offers = [
  offer(1, { status: "countered", rent_per_sf_yr: 30, other_terms: "Landlord may relocate tenant" }),
  offer(2, {
    from_party_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    from_role: "client",
    status: "countered",
    rent_per_sf_yr: 26,
    other_terms: "No relocation; Exclusive use for dental",
  }),
  offer(3, { rent_per_sf_yr: 28.5, other_terms: "Landlord may relocate tenant with notice" }),
  offer(4, { property_id: propB, from_role: "landlord", rent_per_sf_yr: 22.75 }),
];
const root = fileURLToPath(new URL("../", import.meta.url));

test("Negotiation grid separates outputs on desktop and phone", async (t) => {
  const artifact = await temporaryDirectory("negotiation-grid-", t);
  await buildArtifact({ root, outDir: artifact, commit: "1".repeat(40) });
  const server = await startFixtureServer({ env: { DOCTORCRE_FIXTURE_ROOT: `${artifact}/site` } });
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const phone of [false, true]) {
    await t.test(phone ? "phone 390" : "desktop 1440", async () => {
      const page = await browser.newPage({
        viewport: { width: phone ? 390 : 1440, height: 900 },
        hasTouch: phone,
        isMobile: phone,
      });
      t.after(() => page.close());
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("**/negotiation-harness", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/tokens.css"><link rel="stylesheet" href="/css/system.css"><link rel="stylesheet" href="/css/pipeline.css"><link rel="stylesheet" href="/css/deal-documents.css"></head><body><main></main></body></html>`,
        }),
      );
      await page.goto(`${server.url}/negotiation-harness`);
      await page.evaluate(
        async ({ dealId, offers, labels }) => {
          const { mountDealOfferRounds }: { mountDealOfferRounds: MountDealOfferRounds } = await import(
            String("/js/ui-deal-documents.generated.js")
          );
          const main = document.querySelector("main");
          if (!main) throw Error("Missing mount");
          mountDealOfferRounds(main, { dealId, offers, propertyLabels: labels });
        },
        { dealId, offers, labels: { [propA]: "100 Example Road", [propB]: "200 Example Avenue" } },
      );
      const grid = page.getByRole("region", { name: "Negotiation grid", exact: true });
      await grid.waitFor();
      const table = grid.locator(`[data-negotiation-property="${propA}"]`);
      assert.deepEqual(
        await table
          .locator("thead [data-position]")
          .evaluateAll((cells) => cells.map((cell) => cell.getAttribute("data-position"))),
        ["quoted", "countered"],
      );
      assert.match(
        (await table.locator('[data-term="rent_per_sf_yr"]').textContent()) ?? "",
        /\$28\.50\/SF\/yr\$26\.00\/SF\/yr/,
      );
      assert.equal(await table.locator('[data-clause="relocation"]').getAttribute("data-clause-status"), "redline");
      assert.equal(await table.locator('[data-clause="exclusive"]').getAttribute("data-clause-status"), "requested");
      assert.match(
        (await grid.getByRole("list", { name: "Earlier rounds" }).textContent()) ?? "",
        /Round 1 .*Superseded by Round 3/,
      );

      const brief = grid.locator("[data-brief]");
      assert.doesNotMatch((await brief.textContent()) ?? "", /200 Example Avenue|22\.75/);
      await grid.getByRole("button", { name: "Counter draft", exact: true }).click();
      assert.equal(await brief.getAttribute("data-brief"), "counter");
      assert.doesNotMatch((await brief.textContent()) ?? "", /200 Example Avenue|22\.75/);
      await grid.getByRole("button", { name: "Partner coaching", exact: true }).click();
      assert.match((await brief.textContent()) ?? "", /200 Example Avenue.*\$22\.75\/SF\/yr/s);

      await page.getByRole("button", { name: "Try terms from Round 3" }).click();
      await page.getByLabel("Base rent ($/SF/yr)").fill("27.25");
      await table.locator('[data-term="rent_per_sf_yr"]', { hasText: "$27.25/SF/yr" }).waitFor();
      assert.equal(await table.locator('thead [data-position="modeled"]').count(), 1);
      await page.getByRole("button", { name: "Close modeler" }).click();
      assert.equal(await table.locator('thead [data-position="modeled"]').count(), 0);

      await grid.getByRole("button", { name: "200 Example Avenue" }).click();
      await grid.locator(`[data-negotiation-property="${propB}"]`).waitFor();

      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (phone) {
        const small = await grid.getByRole("button").evaluateAll((buttons) =>
          buttons
            .map((button) => button.getBoundingClientRect())
            .filter((box) => box.height < 44 || box.width < 44)
            .map((box) => `${box.width}x${box.height}`),
        );
        assert.deepEqual(small, []);
      }
      assert.deepEqual(errors, []);
    });
  }
});
