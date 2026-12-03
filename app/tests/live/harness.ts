import { resolve } from "node:path";
import { test as base, expect } from "@playwright/test";
import { appAssetSnapshot } from "../../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../../scripts/fixture-http.mjs";

const cookie = "__Host-doctorcre_session";
const session = "example-live-session";
const proof = "example-live-proof";
export const deal = "00000000-0000-4000-8000-000000000001";
const proposal = "00000000-0000-4000-8000-000000000002";
const activity = "00000000-0000-4000-8000-000000000003";
type Decision = { decision: string; idempotency_key: string };

export const test = base.extend<{
  app: { origin: string; decisions: Decision[]; paths: string[]; loseReceipt(): void };
}>({
  app: async ({ page }, use) => {
    const decisions: Decision[] = [];
    const paths: string[] = [];
    let status = "pending";
    let lost = false;
    const assets = await appAssetSnapshot(resolve(import.meta.dirname, "../../dist/site"));
    const server = await startWorkerFixture({
      assets,
      env: {
        WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
        PARTNER_APP: {
          async fetch(request: Request) {
            const { pathname } = new URL(request.url);
            paths.push(pathname);
            if (request.headers.get("cookie") !== cookie + "=" + session)
              return Response.json({ error: "unauthorized" }, { status: 401 });
            if (pathname === "/auth/session")
              return Response.json({ actor: { slug: "joe", display: "Example Partner" }, csrf_token: proof });
            if (pathname === "/api/engine/deals/" + deal + "/call-outcomes")
              return Response.json({
                deal_id: deal,
                deal_name: "Example deal",
                calls: [
                  {
                    activity_id: activity,
                    call_date: "2026-10-21",
                    proposals: [
                      {
                        proposal_id: proposal,
                        kind: "next_step",
                        status,
                        what: "Review the terms",
                        evidence: "I will check the terms.",
                      },
                    ],
                  },
                ],
              });
            if (request.method === "POST" && pathname === "/api/engine/proposals/" + proposal + "/decision") {
              expect(request.headers.get("origin")).toBe(server.origin);
              expect(request.headers.get("sec-fetch-site")).toBe("same-origin");
              expect(request.headers.get("x-carr-csrf")).toBe(proof);
              const command: unknown = await request.json();
              if (
                !command ||
                typeof command !== "object" ||
                !("decision" in command) ||
                !("idempotency_key" in command) ||
                (command.decision !== "accept" && command.decision !== "dismiss") ||
                typeof command.idempotency_key !== "string"
              )
                return Response.json({ error: "invalid_request" }, { status: 400 });
              decisions.push({ decision: command.decision, idempotency_key: command.idempotency_key });
              status = command.decision === "accept" ? "accepted" : "dismissed";
              if (lost && decisions.length === 1)
                return Response.json({ error: "temporarily_unavailable" }, { status: 503 });
              return Response.json({ proposal_id: proposal, status });
            }
            return Response.json({ error: "not_found" }, { status: 404 });
          },
        },
      },
    });
    try {
      await page.route(server.origin + "/**", async (route) => {
        const headers = await route.request().allHeaders();
        await route.fulfill({
          response: await route.fetch({
            headers: {
              ...headers,
              cookie: cookie + "=" + session,
              "sec-fetch-site": headers["sec-fetch-site"] ?? "same-origin",
            },
          }),
        });
      });
      await use({
        origin: server.origin,
        decisions,
        paths,
        loseReceipt: () => {
          lost = true;
        },
      });
    } finally {
      await server.close();
    }
  },
});

export { expect };
