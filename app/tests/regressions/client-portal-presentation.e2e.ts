import { createHash } from "node:crypto";
import { expect } from "e2e";
import {
  cropOneId,
  digestSha,
  itineraryId,
  makeDraft,
  makeTourReview,
  makeWebsiteReview,
  presentationDealId,
  presentationDealRoom,
  presentationRequests,
  presentationSharing,
  presentationThread,
  presentationTours,
  propertyId,
  propertyReleaseId,
  releaseId,
  samplePdfText,
  sampleSvgText,
  tourPlanId,
} from "../fixtures/client-portal-presentation.ts";
import { settled, spatialTest, stubJson } from "./spatial.ts";

const test = spatialTest();
const spec = { tags: ["regression"], requires: ["browser"], retries: 0 };
const pdfSha = createHash("sha256").update(samplePdfText, "utf8").digest("hex");

test(
  "Manage presentation builder mounts, approves media, gates website sharing, publishes website and tour, and stays within viewport width",
  spec,
  async ({ app, browser }) => {
    let draftRevision = 1;
    let approval: "held" | "website" | "tour" | "both" = "held";
    let websitePublished = false;
    let tourPublished = false;

    await browser.route(/\/mcp$/, async (route) => {
      const call = JSON.parse(route.request.postData ?? "{}");
      if (call.params?.name !== "get-deal-room" || call.params.arguments?.deal !== presentationDealId)
        return route.fallback();
      await route.fulfill({
        json: {
          jsonrpc: "2.0",
          id: call.id,
          result: { content: [{ type: "text", text: JSON.stringify(presentationDealRoom) }] },
        },
      });
    });

    await stubJson(app, browser, new RegExp(`/api/engine/deals/${presentationDealId}/tours(\\?.*)?$`), {
      tours: [],
      past_tours: [],
    });
    const portalBase = `/api/engine/deals/${presentationDealId}/client-portal`;
    await stubJson(app, browser, `${portalBase}/sharing/state`, presentationSharing);
    await stubJson(app, browser, `${portalBase}/messages/thread`, presentationThread);
    await stubJson(app, browser, `${portalBase}/requests/list`, presentationRequests);
    await stubJson(app, browser, `${portalBase}/tours/list`, presentationTours);

    const presBase = `/api/engine/deals/${presentationDealId}/presentation`;
    await browser.route(new RegExp(`${presBase}$`), async (route) => {
      if (route.request.method === "GET") {
        return route.fulfill({ json: makeDraft(draftRevision, approval) });
      }
      const body = JSON.parse(route.request.postData ?? "{}");
      if (body.command === "applyPresentationEdits") {
        for (const op of body.operations) {
          if (op.op === "setMediaApproval") approval = op.approval;
        }
        draftRevision += 1;
      }
      const next = makeDraft(draftRevision, approval);
      return route.fulfill({ json: { revision: draftRevision, presentation: next.presentation ?? {} } });
    });

    await browser.route(new RegExp(`${presBase}/crops/[^/?]+$`), (route) =>
      route.fulfill({ status: 200, contentType: "image/svg+xml", body: sampleSvgText }),
    );
    await browser.route(new RegExp(`${presBase}/guidance$`), (route) =>
      route.fulfill({ json: { suggestions: [], reviews: [], current: [] } }),
    );
    await browser.route(new RegExp(`${presBase}/publication$`), (route) =>
      route.fulfill({
        json: {
          website: websitePublished
            ? {
                releaseId,
                websiteRevision: 1,
                draftRevision,
                url: `https://portal.example.test/w/${releaseId}`,
              }
            : null,
          tours: tourPublished
            ? [{ planId: tourPlanId, releaseId, itineraryId, planRevision: 1, draftRevision, pdf: pdfSha }]
            : [],
          sharedProperties: websitePublished ? [{ propertyId, releaseId: propertyReleaseId }] : [],
        },
      }),
    );
    await browser.route(new RegExp(`${presBase}/review$`), (route) => {
      const body = JSON.parse(route.request.postData ?? "{}");
      return route.fulfill({
        json: body.kind === "website" ? makeWebsiteReview(draftRevision) : makeTourReview(draftRevision, body.pdf),
      });
    });
    await browser.route(new RegExp(`${presBase}/publish$`), (route) => {
      const body = JSON.parse(route.request.postData ?? "{}");
      if (body.target.kind === "website") {
        websitePublished = true;
        return route.fulfill({
          json: {
            kind: "website",
            releaseId,
            websiteRevision: 1,
            url: `https://portal.example.test/w/${releaseId}`,
            propertyReleaseIds: [propertyReleaseId],
          },
        });
      }
      tourPublished = true;
      return route.fulfill({
        json: {
          kind: "tour",
          releaseId,
          itineraryId,
          planId: tourPlanId,
          planRevision: 1,
          pdf: body.target.pdf,
        },
      });
    });
    await browser.route(new RegExp(`${presBase}/tour-packet$`), (route) =>
      route.fulfill({
        json: {
          schemaVersion: 1,
          templateVersion: 1,
          draftRevision,
          contentDigest: digestSha,
          pdfSha256: pdfSha,
          byteLength: Buffer.byteLength(samplePdfText, "utf8"),
          pageCount: 2,
          filename: "tour-2026-12-22.pdf",
          previewPath: `${presBase}/tour-packet/${pdfSha}?disposition=inline`,
          downloadPath: `${presBase}/tour-packet/${pdfSha}?disposition=attachment`,
          routeStatus: "none",
          stopCount: 1,
          missingPhotoStopPositions: [],
          generatedDate: "2026-12-22",
        },
      }),
    );
    await browser.route(new RegExp(`${presBase}/tour-packet/${pdfSha}`), (route) =>
      route.fulfill({ status: 200, contentType: "application/pdf", body: samplePdfText }),
    );
    await browser.route(/\/api\/engine\/doc\/.+/, (route) =>
      route.fulfill({
        json: { skill: "presentation", title: "Presentation", conversation_id: null, state: "not_started" },
      }),
    );

    await app.open(`/deals?deal=${presentationDealId}&tab=client-portal&mode=live`);
    await expect(browser.locator("deal-presentation-draft summary")).toBeVisible();
    await browser.locator("deal-presentation-draft summary").click();
    await expect(browser.locator("[data-presentation-builder]")).toBeVisible();
    await expect(browser.locator(`[data-media-approval="${cropOneId}"]`)).toBeVisible();

    // Approve media crop from held -> both
    await browser.locator(`[data-media-approval="${cropOneId}"]`).selectOption("Approved for website & tour");
    await expect(browser.locator("[data-staged-revision]")).toHaveAttribute("data-staged-revision", "2");

    // Verify Website preview renders both suites, approved brand, and approved crop URL
    await browser.locator('[data-builder-tab="website"]').click();
    await expect(browser.locator('[data-builder-panel="website"]')).toContainText(
      "100 Example Medical Park, Suite 200",
    );
    await expect(browser.locator('[data-builder-panel="website"]')).toContainText(
      "100 Example Medical Park, Suite 310",
    );
    await expect(browser.locator('[data-builder-panel="website"] .website-brand')).toContainText(
      "Example Practice Advisors",
    );
    await expect(browser.locator('[data-builder-panel="website"] .website-card img')).toHaveAttribute(
      "src",
      `${presBase}/crops/${cropOneId}`,
    );

    // Verify Tour & packet preview generates verified PDF digest
    await browser.locator('[data-builder-tab="tour"]').click();
    await browser.locator("[data-packet-preview]").click();
    await expect(browser.locator("[data-packet-digest]")).toBeVisible();

    // Review & Publish website (explicit sharing approval gate)
    await browser.locator('[data-builder-tab="publish"]').click();
    await browser.locator("[data-review-website]").click();
    await expect(browser.locator("[data-website-review]")).toContainText("100 Example Medical Park");
    await expect(browser.locator("[data-publish-website]")).toBeDisabled();
    await browser.locator("[data-approve-sharing]").check();
    await expect(browser.locator("[data-publish-website]")).toBeEnabled();
    await browser.locator("[data-publish-website]").click();
    await expect(browser.locator("[data-published-website]")).toContainText("Published website");
    await expect(browser.locator("[data-published-website]")).toHaveAttribute("data-published-website", "1");

    // Review & Publish tour
    await browser.locator("[data-review-tour]").click();
    await expect(browser.locator("[data-publish-tour]")).toBeEnabled();
    await browser.locator("[data-publish-tour]").click();
    await expect(browser.locator("[data-published-tour]")).toContainText("Published tour");
    await expect(browser.locator("[data-published-tour]")).toHaveAttribute("data-published-tour", "1");

    await settled(browser);
    const overflow = await browser.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
  },
);
