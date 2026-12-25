import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Page } from "playwright";
import { relationshipNetworkFixture } from "../src/ui/js/relationship-network-fixture.ts";
import { chromium } from "./browser-harness.ts";
import { ownedServer } from "./fixture-probe.ts";

const shots = "out/test-artifacts/relationships-hybrid";

function teamNetwork(now: string) {
  const network = relationshipNetworkFixture(now);
  const template = network.nodes[0];
  if (!template) throw Error("Missing fixture vendor");
  const lender = "party:demo-lender";
  const client = "party:demo-client";
  const builder = "party:demo-build";
  const ownerSeat = "party:demo-counsel";
  const clientSeat = "party:demo-adviser";
  const won = "deal:demo-won";
  const open = "deal:demo-open";
  network.nodes.push(
    { ...template, id: ownerSeat, record_id: "demo-counsel", name: "Demo Lease Counsel" },
    { ...template, id: clientSeat, record_id: "demo-adviser", name: "Demo Practice Adviser" },
  );
  const link = (id: string, from: string, to: string, kind: string, summary = "") => ({
    id,
    from,
    to,
    kind,
    summary,
    detail: summary,
    via: null,
    when: "2026-10-02T15:00:00Z",
  });
  network.edges.push(
    link("demo-lender-builder", lender, builder, "introduced"),
    link("demo-counsel-won", ownerSeat, won, "worked", "Legal counsel"),
    link("demo-adviser-won", clientSeat, won, "worked", "Practice adviser"),
    link("demo-client-adviser", client, clientSeat, "knows"),
    link("demo-builder-counsel", builder, ownerSeat, "knows"),
    link("demo-counsel-adviser", ownerSeat, clientSeat, "knows"),
    link("demo-builder-adviser", builder, clientSeat, "works_with"),
    link("demo-builder-open", builder, open, "worked"),
    link("demo-counsel-open", ownerSeat, open, "worked"),
  );
  return network;
}

async function openRelationships(
  t: TestContext,
  view = "",
  width = 1440,
  height = 900,
  theme: "light" | "dark" = "light",
) {
  const server = await ownedServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height },
    colorScheme: theme,
    reducedMotion: "reduce",
    hasTouch: width < 761,
  });
  await page.addInitScript(
    (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
    theme,
  );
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
  await page.goto(
    `${server.url}/relationships?mode=live&earlier=1${view === "teams" ? "&view=teams" : "&node=party:demo-client"}`,
  );
  await page.locator("#networkCanvas [data-node]").first().waitFor();
  if (width === 390 && view !== "teams") await page.locator("#networkDetailClose").click();
  return page;
}

const cards = (page: Page) =>
  page.locator("#networkCanvas .rel-node").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-node")));

test("Network shows people while Deal Teams groups seats into their sponsor camps", async (t) => {
  const page = await openRelationships(t);
  assert.deepEqual((await page.locator("#networkViews [role=tab]").allTextContents()).slice(0, 2), [
    "Network",
    "Deal Teams",
  ]);
  assert.ok((await cards(page)).every((id) => id?.startsWith("party:")));
  await page.getByRole("tab", { name: "Deal Teams" }).click();
  await expect(page.locator(".rel-camps")).toHaveAttribute("data-camps", "3");
  await expect(page.locator("#networkCentreName")).toHaveText("Demo Dental Relocation");
  assert.equal(new URL(page.url()).searchParams.get("view"), "teams");
  assert.deepEqual(await page.locator(".rel-provenance li").allTextContents(), [
    "Demo Healthcare Lending",
    "→ referred ",
    "Demo Coastal Dental",
    "Owner Joe",
    "Closed · Won",
  ]);
  const camp = (key: string) => page.locator(`[data-camp="${key}"]`);
  await expect(camp("referrer").locator(".rel-card--head .v2-tag")).toHaveText("Referrer");
  await expect(camp("referrer").locator('.rel-card[data-node="party:demo-build"]')).toContainText(
    "Brought by Demo Healthcare Lending",
  );
  await expect(camp("referrer").locator('.rel-card[data-node="party:demo-build"]')).toContainText(
    "Managed the buildout.",
  );
  await expect(camp("owner").locator("h3")).toContainText("Joe's team");
  await expect(camp("owner").locator(".rel-card .v2-tag")).toHaveText("Legal counsel");
  await expect(camp("client").locator(".rel-card--head .v2-tag")).toHaveText("Referred client");
  await expect(camp("client").locator('.rel-card[data-node="party:demo-adviser"]')).toContainText("Practice adviser");
  assert.deepEqual((await cards(page)).sort(), [
    "party:demo-adviser",
    "party:demo-build",
    "party:demo-client",
    "party:demo-counsel",
    "party:demo-lender",
  ]);
});

test("ties select the other seat and only adjacent camps get bridges", async (t) => {
  const page = await openRelationships(t, "teams");
  const bridges = page.locator(".rel-camp-bridges path");
  const card = (id: string) => page.locator(`.rel-node[data-node="party:demo-${id}"]`);
  await expect(bridges).toHaveCount(0);
  await card("build").click();
  await expect(bridges).toHaveCount(1);
  await expect(page.locator('.rel-camp-bridges path[data-edge-to="party:demo-adviser"]')).toHaveCount(0);
  await expect(card("adviser")).toHaveClass(/is-near/);
  const tie = card("build")
    .locator("..")
    .getByRole("button", { name: /Knows Demo Lease Counsel · 1 deal together/ });
  await tie.click();
  await expect(card("counsel")).toHaveClass(/is-selected/);
  await expect(page.locator("#relationshipTitle")).toHaveText("Demo Lease Counsel");
  await expect(bridges).toHaveCount(2);
  assert.deepEqual(
    await bridges.evaluateAll((paths) => paths.map((path) => path.getAttribute("data-edge-to")).sort()),
    ["party:demo-adviser", "party:demo-build"],
  );
});

test("choosing another deal swaps its seats and the address keeps it", async (t) => {
  const page = await openRelationships(t, "teams");
  await page.locator("#networkCentre").click();
  await page
    .locator("#networkCentreChoices")
    .getByRole("button", { name: /Demo Therapy Search/ })
    .click();
  await expect(page.locator("#networkCentreName")).toHaveText("Demo Therapy Search");
  assert.deepEqual((await cards(page)).sort(), ["party:demo-client", "party:demo-therapy"]);
  assert.equal(new URL(page.url()).searchParams.get("deal"), "deal:demo-lost");
  await expect(page.locator("#networkSummary")).toHaveText("2 people on Demo Therapy Search");
});

for (const theme of ["light", "dark"] as const) {
  for (const [width, height] of [
    [1280, 640],
    [1440, 900],
    [390, 844],
  ] as const) {
    test(`Network and Deal Teams fit at ${width}×${height} in ${theme}`, async (t) => {
      const page = await openRelationships(t, width === 390 ? "map" : "", width, height, theme);
      await mkdir(shots, { recursive: true });
      if (width === 1280) await page.locator(".rel-lens-focus").click();
      await page.screenshot({ path: `${shots}/network-${width}x${height}-${theme}.png`, animations: "disabled" });
      await page.getByRole("tab", { name: "Deal Teams" }).click();
      await expect(page.locator(".rel-camps")).toBeVisible();
      if (width === 1280) await page.locator('.rel-camp[data-camp="owner"] .rel-node').click();
      if (width === 390) {
        await expect(page.locator(".rel-camp-bridges")).toHaveCSS("display", "none");
        const small = await page.locator(".rel-tie").evaluateAll((buttons) =>
          buttons
            .filter((button) => {
              const box = button.getBoundingClientRect();
              return box.width < 44 || box.height < 44;
            })
            .map((button) => button.textContent),
        );
        assert.deepEqual(small, []);
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: `${shots}/teams-${width}x${height}-${theme}.png`, animations: "disabled" });
    });
  }
}
