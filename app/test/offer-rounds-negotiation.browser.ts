import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "playwright";
import { buildArtifact } from "../scripts/artifact.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { chromium } from "./browser-harness.mjs";
import { ownedServer as startFixtureServer } from "./fixture-probe.ts";

type MountDealOfferRounds = (
  element: Element,
  options: {
    dealId: string;
    offers: readonly unknown[];
    propertyLabels: Record<string, string>;
    documentNames: Record<string, string>;
  },
) => { dispose(): void };

const dealId = "11111111-1111-4111-8111-111111111111";
const propA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const propB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const comparisonFile = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const internalLabel = "backup to Site B at $22.75";
const privateText = /backup|Site B|Example Owner|22\.75|comparison\.pdf|200 Example Avenue|dental/;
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
    other_terms:
      "No relocation, match Site B Example Owner at $22.75; Exclusive use for dental; Match Site B, Example Owner at $22.75",
    documents: [{ document_id: comparisonFile, version: 1 }],
  }),
  offer(3, {
    rent_per_sf_yr: 28.5,
    ti_per_sf: 15,
    free_rent_months: 3,
    term_months: 60,
    other_terms:
      "Escalator: 3% annual Options: three 5-year renewal options Note: Landlord may relocate tenant with notice (open-loops #83)",
    documents: [{ document_id: comparisonFile, version: 2 }],
  }),
  offer(4, { property_id: propB, from_role: "landlord", status: "unknown", rent_per_sf_yr: 22.75 }),
  offer(5, {
    property_id: propB,
    from_party_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    from_role: "client_contact",
    rent_per_sf_yr: 21.5,
  }),
];
const root = fileURLToPath(new URL("../", import.meta.url));

// Records every DOM state that showed the 33.33 rent, so a value present for one frame still counts.
const watchFor33 = (grid: Locator) =>
  grid.evaluate((element) => {
    const seen: string[] = [];
    Object.assign(window, { negotiationSeen: seen });
    const text = (node: Node) => node.textContent ?? "";
    new MutationObserver((records) => {
      for (const record of records)
        for (const value of [
          record.oldValue ?? "",
          text(record.target),
          ...[...record.addedNodes].map(text),
          ...[...record.removedNodes].map(text),
        ])
          if (value.includes("33.33")) seen.push(value);
    }).observe(element, { subtree: true, childList: true, characterData: true, characterDataOldValue: true });
  });
const seen33 = (page: Page) => page.evaluate(() => Reflect.get(window, "negotiationSeen"));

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
        permissions: ["clipboard-read", "clipboard-write"],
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
        async ({ dealId, offers, labels, documentNames }) => {
          const { mountDealOfferRounds }: { mountDealOfferRounds: MountDealOfferRounds } = await import(
            String("/js/ui-deal-documents.generated.js")
          );
          const main = document.querySelector("main");
          if (!main) throw Error("Missing mount");
          mountDealOfferRounds(main, { dealId, offers, propertyLabels: labels, documentNames });
        },
        {
          dealId,
          offers,
          labels: { [propA]: internalLabel, [propB]: "200 Example Avenue" },
          documentNames: { [comparisonFile]: "Site B comparison.pdf" },
        },
      );
      const grid = page.getByRole("region", { name: "Negotiation grid", exact: true });
      await grid.waitFor();

      // Visual comparison summary strip renders above rounds with proportional bars and no ambiguous All-properties headline.
      const visual = page.getByRole("region", { name: "Visual comparison", exact: true });
      await visual.waitFor();
      assert.equal(await visual.locator("[data-visual-metric]").count(), 4);
      assert.equal(await visual.locator(".offer-visual-headline").count(), 0);
      assert.ok((await visual.locator('[data-visual-metric="rent_per_sf_yr"] [data-visual-bar]').count()) >= 3);
      await visual.getByRole("button", { name: internalLabel }).click();
      assert.match(
        (await visual.locator('[data-visual-metric="rent_per_sf_yr"] .offer-visual-figure').textContent()) ?? "",
        /\$28\.50\/SF\/yr/,
      );
      await visual.getByRole("button", { name: "All properties" }).click();
      assert.equal(await visual.locator(".offer-visual-headline").count(), 0);

      // Other terms render as clean <ul><li> bullets, backfill Annual escalation, and strip internal tracking tags.
      const round3 = page.locator('[data-offer-round="3"]');
      const bullets = round3.locator('[data-term-field="other_terms"] ul li');
      assert.equal(await bullets.count(), 2);
      assert.match((await bullets.nth(0).textContent()) ?? "", /^Options:\s*three 5-year renewal options$/);
      assert.match((await bullets.nth(1).textContent()) ?? "", /^Note:\s*Landlord may relocate tenant with notice$/);
      assert.match((await round3.locator('[data-term-field="escalation_pct"]').textContent()) ?? "", /3%\/yr/);
      assert.doesNotMatch((await page.locator("main").textContent()) ?? "", /open-loops/i);

      // Unknown round status uses quiet muted label instead of "Status not recorded".
      assert.match(
        (await page.locator('[data-offer-round="4"] .offer-status-pill').textContent()) ?? "",
        /^No status$/,
      );
      assert.doesNotMatch((await page.locator("main").textContent()) ?? "", /Status not recorded/);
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
      // Negotiation grid agrees with Round 3's backfilled escalation and does not duplicate Escalator as a custom clause.
      assert.match((await table.locator('[data-term="escalation_pct"]').textContent()) ?? "", /Annual escalation3%—/);
      assert.doesNotMatch((await table.textContent()) ?? "", /Escalator:\s*3% annual/);
      assert.equal(await table.locator('[data-clause="relocation"]').getAttribute("data-clause-status"), "redline");
      assert.equal(await table.locator('[data-clause="exclusive"]').getAttribute("data-clause-status"), "requested");
      assert.match(
        (await grid.getByRole("list", { name: "Earlier rounds" }).textContent()) ?? "",
        /Round 1 .*Superseded by Round 3/,
      );

      assert.match((await table.locator("thead").textContent()) ?? "", /Site B comparison\.pdf v2/);

      const brief = grid.locator("[data-brief]");
      const status = brief.getByRole("status");
      const copied = async (label: string) => {
        await brief.getByRole("button", { name: `Copy ${label}` }).click();
        await status.filter({ hasText: "copied" }).waitFor();
        return page.evaluate(() => navigator.clipboard.readText());
      };
      const summary = await copied("client summary");
      assert.match(summary, /^Negotiation summary\nTheir quote: Round 3 \(document v2\)/);
      assert.doesNotMatch(summary, privateText);
      await grid.getByRole("button", { name: "Counter draft", exact: true }).click();
      assert.equal(await brief.getAttribute("data-brief"), "counter");
      const counterDraft = await copied("counter draft");
      assert.match(counterDraft, /Base rent: \$26\.00\/SF\/yr/);
      assert.match(counterDraft, /Relocation/);
      assert.doesNotMatch(counterDraft, privateText);
      await grid.getByRole("button", { name: "Partner coaching", exact: true }).click();
      assert.equal(await status.count(), 0);
      assert.match((await brief.textContent()) ?? "", /200 Example Avenue.*\$22\.75\/SF\/yr/s);

      await grid.getByRole("button", { name: "Counter draft", exact: true }).click();
      await page.getByRole("button", { name: "Try terms from Round 1" }).click();
      await page.getByLabel("Base rent ($/SF/yr)").waitFor();
      assert.equal(await table.locator('thead [data-position="modeled"]').count(), 0);
      assert.doesNotMatch((await brief.textContent()) ?? "", /\$30\.00/);

      await page.getByRole("button", { name: "Try terms from Round 3" }).click();
      await page.getByLabel("Base rent ($/SF/yr)").fill("33.33");
      await table.locator('[data-term="rent_per_sf_yr"]', { hasText: "$33.33/SF/yr" }).waitFor();
      assert.equal(await table.locator('thead [data-position="modeled"]').count(), 1);
      await copied("counter draft");
      await grid.getByRole("button", { name: "200 Example Avenue" }).click();
      await grid.locator(`[data-negotiation-property="${propB}"]`).waitFor();
      await brief.filter({ hasText: "Base rent: $21.50/SF/yr" }).waitFor();
      assert.equal(await status.count(), 0);
      await watchFor33(grid);
      await page.getByRole("button", { name: "Try terms from Round 4" }).click();
      await brief.filter({ hasText: "Base rent: $22.75/SF/yr" }).waitFor();
      assert.deepEqual(await seen33(page), []);
      await page.getByRole("button", { name: "Close modeler" }).click();
      assert.equal(await grid.locator('thead [data-position="modeled"]').count(), 0);

      await grid.getByRole("button", { name: internalLabel }).click();
      await page.getByRole("button", { name: "Try terms from Round 3" }).click();
      await page.getByLabel("Base rent ($/SF/yr)").fill("33.33");
      await table.locator('[data-term="rent_per_sf_yr"]', { hasText: "$33.33/SF/yr" }).waitFor();
      await page.getByRole("button", { name: "Close modeler" }).click();
      await watchFor33(grid);
      await page.getByRole("button", { name: "Try terms from Round 3" }).click();
      await brief.filter({ hasText: "Base rent: $28.50/SF/yr" }).waitFor();
      assert.deepEqual(await seen33(page), []);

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
