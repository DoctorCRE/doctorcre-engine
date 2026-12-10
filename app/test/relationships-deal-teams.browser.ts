import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { Page } from "playwright";
import { relationshipNetworkFixture } from "../js/relationship-network-fixture.js";
import { chromium } from "./browser-harness.mjs";
import { ownedServer } from "./fixture-probe.ts";

// The synthetic fixture, plus the referring lender introducing the builder who later worked the relocation.
function teamNetwork(now: string) {
  const network = relationshipNetworkFixture(now);
  network.edges.push({
    id: "demo-lender-builder",
    from: "party:demo-lender",
    to: "party:demo-build",
    kind: "introduced",
    summary: "Introduced the builder for the relocation.",
    detail: "Introduced the builder for the relocation.",
    via: null,
    when: "2026-10-02T15:00:00Z",
  });
  return network;
}

async function openRelationships(t: TestContext, view = "") {
  const server = await ownedServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, [], "the page raised no errors"));
  await page.route("https://**", (route) => route.abort());
  await page.route("**/api/v1/business/relationships**", async (route) =>
    route.fulfill({ json: teamNetwork(await page.evaluate(() => new Date().toISOString())) }),
  );
  await page.route(/\/(api\/system-work\/session|auth\/session)$/, (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-session" } }),
  );
  await page.route("**/mcp", (route) => {
    const request = route.request().postDataJSON();
    return route.fulfill({
      json: { jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text: "{}" }] } },
    });
  });
  await page.goto(`${server.url}/relationships?mode=live${view ? `&view=${view}` : ""}`);
  await page.locator("#networkCanvas [data-node]").first().waitFor();
  return page;
}

/** Each drawn card as its record and the top-left corner the map placed it at. */
const cards = (page: Page) =>
  page.locator("#networkCanvas g[data-node]").evaluateAll((nodes) =>
    nodes.map((node) => {
      const [x, y] = (node.getAttribute("transform")?.match(/-?[\d.]+/g) ?? []).map(Number);
      return {
        id: node.getAttribute("data-node") ?? "",
        kind: node.getAttribute("data-kind"),
        x: x ?? 0,
        y: y ?? 0,
        width: Number(node.querySelector(".rel-node-card")?.getAttribute("width")) + 1,
      };
    }),
  );
const arrows = (page: Page) =>
  page
    .locator("#networkCanvas path.rel-edge[marker-end]")
    .evaluateAll((paths) =>
      paths.map((path) => [path.getAttribute("data-edge-from"), path.getAttribute("data-edge-to")]),
    );

test("Network maps people without deals, and the views read Network and Deal Teams", async (t) => {
  const page = await openRelationships(t);
  assert.deepEqual((await page.locator("#networkViews [role=tab]").allTextContents()).slice(0, 2), [
    "Network",
    "Deal Teams",
  ]);
  const drawn = await cards(page);
  assert.ok(drawn.length > 1);
  assert.ok(
    drawn.every((card) => card.kind !== "deal"),
    "no deal cards on Network",
  );
  assert.ok(
    await page
      .locator("#networkCanvas [data-edge-from]")
      .evaluateAll((paths) =>
        paths.every(
          (path) => !`${path.getAttribute("data-edge-from")} ${path.getAttribute("data-edge-to")}`.includes("deal:"),
        ),
      ),
    "no links end on a deal",
  );
});

test("Deal Teams centres the client, sets the referring partner beside them and draws the partner's introductions", async (t) => {
  const page = await openRelationships(t);
  await page.getByRole("tab", { name: "Deal Teams" }).click();
  await page.locator('#networkCanvas svg[data-layout="team"]').waitFor();
  assert.equal(new URL(page.url()).searchParams.get("view"), "teams");
  assert.equal(await page.locator("#networkCentre .rel-centre-label").textContent(), "Deal");
  assert.equal(await page.locator("#networkCentreName").textContent(), "Demo Dental Relocation");

  const drawn = await cards(page);
  const at = (id: string) => drawn.find((card) => card.id === id);
  assert.deepEqual(drawn.map((card) => card.id).sort(), ["party:demo-build", "party:demo-client", "party:demo-lender"]);
  const client = at("party:demo-client");
  const partner = at("party:demo-lender");
  const builder = at("party:demo-build");
  assert.ok(client && partner && builder);
  const width = Number(
    (await page.locator('#networkCanvas svg[data-layout="team"]').getAttribute("viewBox"))?.split(" ")[2],
  );
  assert.ok(Math.abs(client.x + client.width / 2 - width / 2) <= 1, "the client sits in the middle");
  assert.equal(partner.y, client.y, "the partner stands beside the client");
  assert.ok(partner.x < client.x);
  assert.ok(builder.y > client.y, "the rest of the team sits below");
  assert.deepEqual(await arrows(page), [["party:demo-lender", "party:demo-build"]]);
});

test("choosing another deal swaps in only its people and the address keeps it", async (t) => {
  const page = await openRelationships(t, "teams");
  await page.locator("#networkCentre").click();
  await page
    .locator("#networkCentreChoices")
    .getByRole("button", { name: /Demo Therapy Search/ })
    .click();
  await page.waitForFunction(() => document.querySelector("#networkCentreName")?.textContent === "Demo Therapy Search");
  assert.deepEqual((await cards(page)).map((card) => card.id).sort(), ["party:demo-client", "party:demo-therapy"]);
  assert.equal(new URL(page.url()).searchParams.get("deal"), "deal:demo-lost");
  assert.equal(await page.locator("#networkSummary").textContent(), "2 people on Demo Therapy Search");
});
