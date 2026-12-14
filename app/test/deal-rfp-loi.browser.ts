import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";

test("live Deal Documents previews one package and holds release through review and changes", async (t) => {
  const deal = "00000000-0000-4000-8000-000000000101";
  const property = "00000000-0000-4000-8000-000000000102";
  const broker = "00000000-0000-4000-8000-000000000103";
  const entity = "00000000-0000-4000-8000-000000000104";
  const endpoint = `/api/engine/deals/${deal}/rfp-loi`;
  const target = {
    property_id: property,
    property_address: "101 Example Way",
    counterparty_id: broker,
    counterparty_name: "Example Broker",
    offers: [],
  };
  const row = {
    id: deal,
    deal_id: deal,
    phase: "negotiation",
    owner: "joe",
    seen: 1,
    kind: "lease",
    name: "Example Practice Expansion",
    client_name: "Example Practice",
    email_follow_ups: [],
    documents: [{ id: entity, name: "Example brief.pdf", version: 1 }],
    next_deal_saves: false,
  };
  let blocked = true;
  let releases = 0;
  let stale = true;
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      ENGINE_ROUTING: { get: async () => "on" },
      PARTNER_APP: {
        async fetch(request: Request) {
          const path = new URL(request.url).pathname;
          if (path === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" });
          if (path === `/api/engine/deals/${deal}`) return Response.json(row);
          if (path === "/api/engine/deals")
            return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [row] });
          if (path !== endpoint) return Response.json({ error: "not_found" }, { status: 404 });
          if (request.method === "GET") return Response.json({ targets: [target] });
          const body = await request.json();
          assert.equal(body.property_id, property);
          assert.equal(body.counterparty_id, broker);
          if (body.action !== "preview") {
            releases++;
            assert.deepEqual(body.review, { partner: true, professional: true });
            if (stale) return Response.json({ error: "target_changed" }, { status: 409 });
            return new Response("Example Word draft", {
              headers: { "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
            });
          }
          return Response.json({
            kind: "loi",
            fingerprint: "d".repeat(64),
            branch: "lease",
            construction: "existing",
            representation_role: "tenant",
            client_entity: { id: entity, name: "Example Practice LLC" },
            property_address: target.property_address,
            counterparty_name: target.counterparty_name,
            recipient: { name: "Example Broker", email: "broker@example.test" },
            economics: { rent_per_sf_yr: "28.00" },
            expiry: "2099-05-01",
            attachments: ["LOI draft.docx"],
            offer_documents: [],
            clauses: blocked
              ? []
              : [
                  {
                    item_id: entity,
                    version: 2,
                    concept: "example_access",
                    title: "Example access",
                    text: "Example approved access language.",
                  },
                ],
            rules: [],
            reviews: ["partner", "counsel"],
            blockers: blocked ? [{ code: "missing_clause", label: "example_access" }] : [],
            email: { subject: "Example subject", body: "Example draft" },
          });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`${server.origin}/deals?mode=live&deal=${deal}&tab=documents`);
  const panel = page.getByRole("region", { name: "RFP and LOI packages" });
  await panel.getByRole("button", { name: "Prepare package" }).click({ timeout: 5000 });
  await panel.getByLabel("Counterparty and property").selectOption("0");
  await panel.getByRole("button", { name: "Preview package" }).click();
  await expect(panel.getByText("example_access", { exact: false })).toBeVisible();
  await expect(panel.getByText("broker@example.test", { exact: false })).toBeVisible();
  const download = panel.getByRole("button", { name: "Save Word draft" });
  await expect(download).toBeDisabled();
  assert.equal(releases, 0);
  blocked = false;
  await panel.getByRole("button", { name: "Preview package" }).click();
  await panel.getByText("Example access", { exact: false }).first().click();
  await expect(panel.getByText("Example approved access language.")).toBeVisible();
  await panel.getByLabel("Partner review complete").check();
  await expect(download).toBeDisabled();
  await panel.getByLabel("Professional review complete").check();
  await download.click();
  await expect(panel.getByText("Package facts changed. Preview the package again.")).toBeVisible();
  await expect(download).toBeHidden();
  assert.equal(releases, 1);
  stale = false;
  await panel.getByRole("button", { name: "Preview package" }).click();
  await expect(panel.getByLabel("Partner review complete")).not.toBeChecked();
  await panel.getByLabel("Partner review complete").check();
  await panel.getByLabel("Professional review complete").check();
  const downloaded = page.waitForEvent("download");
  await download.click();
  assert.equal((await downloaded).suggestedFilename(), "LOI draft.docx");
  await expect(panel.getByRole("status")).toHaveText(
    "Word draft downloaded. Record submission in the deal plan after sending.",
  );
  assert.equal(releases, 2);
});
