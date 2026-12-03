import { test } from "@e2e-dev/web";
import { expect } from "e2e";
import type { TourPlanDetail } from "../../../shared/tours.ts";

const tour = {
  id: "22222222-2222-4222-8222-222222222222",
  deal_id: "d14",
  revision: 1,
  planned_on: "2026-11-26",
  planned_start_time: null,
  completed_activity_id: null,
  cancelled_at: null,
  notes: "Bring the sample site plan.",
  stops: [
    {
      property_id: "33333333-3333-4333-8333-333333333333",
      name: "Demo Bayside Office",
      address: "100 Example Way",
      position: 1,
      planned_start_time: null,
    },
  ],
} satisfies TourPlanDetail;
const toursPath = `/api/engine/deals/${tour.deal_id}/tours`;

test("W6 Tours lists and opens saved plans inside deal workspaces", async ({ app, browser }) => {
  await browser.route(/\/deals\?deal=d14&tab=tours$/, async (route) => {
    const response = await fetch(route.request.url);
    const html = (await response.text()).replace("<html", "<html data-deal-tours-from-engine");
    await route.fulfill({ status: response.status, contentType: "text/html", body: html });
  });
  await browser.route(`**${toursPath}`, (route) =>
    route.fulfill({ json: { tours: [{ id: tour.id, planned_on: tour.planned_on }], past_tours: [] } }),
  );
  await browser.route(`**${toursPath}/${tour.id}`, (route) => route.fulfill({ json: tour }));
  await app.open("/tours");
  await expect(browser.locator("#oldToursMoved")).toContainText("Tour planning moved to Deals");
  await expect(browser.locator("#plan-form, #create-tour-form")).toHaveCount(0);
  await app.open(`/deals?deal=${tour.deal_id}&tab=tours`);
  await browser.locator(".tour-plan > summary").tap();
  await expect(browser.locator('[aria-label="Tour stops"]')).toContainText("Demo Bayside Office, 100 Example Way");
  await expect(browser.locator(".tour-plan")).toContainText(tour.notes);
});
