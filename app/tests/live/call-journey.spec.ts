import type { Page } from "@playwright/test";
import { deal, expect, test } from "./harness.ts";

async function openReview(page: Page, origin: string) {
  await page.goto(origin + "/status");
  await page.evaluate(async (dealId) => {
    const [{ mountEngineCallReview }, { createLiveClient }] = await Promise.all([
      import("/js/" + "ui-call.generated.js"),
      import("/js/" + "ui-live-client.generated.js"),
    ]);
    const host = document.createElement("main");
    document.body.replaceChildren(host);
    const view = mountEngineCallReview(host, {
      dealIds: [dealId],
      client: createLiveClient({ fetchImpl: fetch }),
      dateLabel: (value: string) => value,
      phaseLabel: (value: string) => value,
    });
    await view.refresh();
  }, deal);
  return page.getByRole("region", { name: "Review recorded calls" });
}

test("a native call review preserves the exact decision through a retry", async ({ page, app }) => {
  app.loseReceipt();
  const review = await openReview(page, app.origin);
  await expect(review.getByText("Review the terms")).toBeVisible();
  await expect(review.getByRole("blockquote", { name: "What was said" })).toHaveText("I will check the terms.");
  await review.getByRole("button", { name: "Accept" }).click();
  await expect(review.getByRole("button", { name: "Dismiss" })).toBeDisabled();
  await review.getByRole("button", { name: "Check outcome" }).click();
  await expect(review.getByText("Call review complete.")).toBeVisible();
  expect(app.decisions).toHaveLength(2);
  expect(app.decisions[1]).toEqual(app.decisions[0]);
  expect(app.decisions[0]).toEqual({
    decision: "accept",
    idempotency_key: expect.any(String),
    seen_current_step: null,
  });
  const reopened = await openReview(page, app.origin);
  await expect(reopened.getByText("Accepted", { exact: true })).toBeVisible();
});

test("signed-out call review is refused and the old call transports are closed", async ({ page, context, app }) => {
  await context.clearCookies();
  const read = await page.request.get(app.origin + "/api/engine/deals/" + deal + "/call-outcomes");
  expect(read.status()).toBe(401);
  for (const path of ["/api/call-context", "/api/post-call", "/api/post-call/sync"])
    expect((await page.request.get(app.origin + path)).status()).toBe(404);
  expect((await page.request.get(app.origin + "/api/v1/call-sessions")).status()).toBe(410);
  expect(app.paths).toEqual(["/api/engine/deals/" + deal + "/call-outcomes"]);
});
