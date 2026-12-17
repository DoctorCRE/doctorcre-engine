import assert from "node:assert/strict";
import test from "node:test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";

const deal = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Example Dental Lease",
  owner: "joe",
  phase: "research",
  operating_state: "active",
};
const activity = "Reviewed the synthetic lease";

test("Charts and Deals run under the Worker CSP", async (t) => {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      PARTNER_APP: {
        async fetch(request: Request) {
          switch (new URL(request.url).pathname) {
            case "/auth/session":
              return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" });
            case "/api/engine/deals":
              return Response.json({
                schema_version: "local-deals-board.v2",
                actor: "joe",
                deals: [deal],
                accounts: [],
              });
            case `/api/engine/deals/${deal.id}`:
              return Response.json({
                ...deal,
                deal_id: deal.id,
                email_follow_ups: [],
                correspondence: [],
                activities: [
                  { id: "example-call", kind: "call", summary: activity, occurred_at: "2026-11-20T12:00:00Z" },
                ],
              });
            case `/api/engine/deals/${deal.id}/client-portal/sharing/state`:
              return Response.json({ website_parity_revision: 1 });
            case `/api/engine/deals/${deal.id}/client-portal/websites/1`:
              return Response.json({ revision: 1, properties: [], reactions: [] });
            case `/api/engine/deals/${deal.id}/client-portal/requests/list`:
              return Response.json({ contacts: [], requests: [] });
            case `/api/engine/deals/${deal.id}/client-portal/tours/list`:
              return Response.json({ contacts: [], tours: [], reactions: [] });
            case "/api/engine/client-fit":
              return Response.json({
                schema_version: "ideal-client-profile.v1",
                coverage: "recorded_closed_won_only",
                profiles: [],
              });
            default:
              return Response.json({});
          }
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const width of [390, 1440]) {
    for (const screen of ["Charts", "Deals"]) {
      await t.test(`${screen} at ${width}px`, async (t) => {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        const violations: string[] = [];
        const consoleErrors: string[] = [];
        const pageErrors: string[] = [];
        await page.route("https://fonts.googleapis.com/**", (route) =>
          route.fulfill({ contentType: "text/css", body: "" }),
        );
        await page.exposeFunction("recordCspViolation", (violation: string) => violations.push(violation));
        await page.addInitScript(() => {
          localStorage.setItem(
            "doctorcre.visual-preferences",
            JSON.stringify({ walkthroughSeen: { joe: true, dell: true } }),
          );
          document.addEventListener("securitypolicyviolation", (event) => {
            Reflect.get(
              window,
              "recordCspViolation",
            )(
              `${event.effectiveDirective} ${event.blockedURI} ${event.sourceFile}:${event.lineNumber}:${event.columnNumber}`,
            );
          });
        });
        page.on("console", (message) => {
          if (message.type() === "error") consoleErrors.push(message.text());
        });
        page.on("pageerror", (error) => pageErrors.push(error.message));
        const sessionReads: string[] = [];
        page.on("request", (request) => {
          if (new URL(request.url()).pathname === "/auth/session") sessionReads.push(request.url());
        });
        t.after(async () => {
          await page.close();
          assert.deepEqual(
            { violations, consoleErrors, pageErrors },
            { violations: [], consoleErrors: [], pageErrors: [] },
          );
        });

        const path = screen === "Charts" ? "/?view=charts&mode=live" : "/deals?mode=live";
        const response = await page.goto(server.origin + path);
        assert.equal(response?.status(), 200);
        const policy = response?.headers()["content-security-policy"] ?? "";
        assert.match(policy, /script-src 'self'/);
        assert.match(policy, /style-src 'self'/);
        assert.doesNotMatch(policy, /'unsafe-inline'|'unsafe-eval'/);

        await page
          .getByRole("button", { name: screen === "Charts" ? "Research" : deal.name, exact: true })
          .first()
          .waitFor();
        assert.equal(await page.locator("#doctorcre-session").count(), 0);
        assert.deepEqual(sessionReads, [], "boot read the session the page already carried");

        if (screen === "Charts") {
          const phase = page.getByRole("region", { name: "By phase" });
          await phase.getByRole("button", { name: "Research", exact: true }).click();
          await page.getByRole("button", { name: "Clear this slice" }).click();
          await page.getByText("Historical client fit", { exact: true }).click();
          await page.getByText("No completed wins match these filters.", { exact: false }).waitFor();
        } else {
          await page.getByRole("button", { name: deal.name, exact: true }).click();
          await page.getByRole("button", { name: "All activity", exact: true }).click();
          const panel = page.getByRole("dialog", { name: "Activity" });
          await panel.getByRole("button", { name: "Calls and meetings", exact: true }).click();
          await panel.getByRole("button", { name: new RegExp(activity) }).waitFor();
          await panel.getByRole("button", { name: "Close", exact: true }).click();
          await page.getByRole("tab", { name: "Client portal", exact: true }).click();
          const website = page.getByRole("tabpanel", { name: "Client portal" });
          await website.getByRole("heading", { name: "Review imported website" }).waitFor();
          await website.getByText("Add a contact to the portal to request a file.").waitFor();
          await website.getByText("No planned tours.").waitFor();
        }
      });
    }
  }
});
