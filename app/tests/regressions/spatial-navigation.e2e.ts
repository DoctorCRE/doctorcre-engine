import { expect } from "e2e";
import { spatialTest, stubJson } from "./spatial.ts";

const test = spatialTest();
const deal = "demo-missing-unassigned";
const options = { tags: ["regression", "spatial"], requires: ["browser"], retries: 0 };

test("V5 the quick switcher lists no Tours, Calls or Client portal", options, async ({ app, browser, screen }) => {
  await app.open("/");
  await screen.getByRole("button", /search and quick switcher/i).tap();
  await expect(browser.locator("dialog [role=option]").first()).toBeVisible();
  const labels = await browser.evaluate(() =>
    [...document.querySelectorAll("dialog [role=option]")].map((node) => node.textContent?.trim() ?? ""),
  );
  expect(
    labels.some((label) => /^Settings/.test(label)),
    labels.join(" | "),
  ).toBe(true);
  expect(labels.filter((label) => /^(Tours|Calls|Client portal)\b/.test(label))).toEqual([]);
});

test(
  "V5 retired Tours, Calls and Deal workflow addresses land on their replacements",
  options,
  async ({ app, browser }) => {
    const land = async (path: string) => {
      await app.open(path);
      await expect(browser.locator("body")).toBeAttached();
      return new URL(await browser.url());
    };
    for (const path of ["/calls", "/calls.html", "/tours", "/tours.html"])
      expect((await land(path)).pathname, path).toBe("/deals");
    const workflow = await land("/deal-workflow");
    expect(`${workflow.pathname}?tab=${workflow.searchParams.get("tab")}`).toBe("/knowledge?tab=playbook");
    await expect(
      browser.locator("[role=tab][aria-selected=true]").filter({ hasText: "Workflow playbook" }),
    ).toBeVisible();
    const withDeal = await land(`/deal-workflow?deal=${deal}`);
    expect(withDeal.pathname).toBe("/knowledge");
    expect(withDeal.searchParams.get("deal")).toBe(deal);
  },
);

test("V5 /status answers signed out and Settings shows App status", options, async ({ app, browser }) => {
  const signedOut = await fetch(new URL("/status", app.baseUrl), { redirect: "manual" });
  expect(signedOut.status).toBe(200);
  await app.open("/settings");
  await expect(browser.locator("#app-status")).toBeVisible();
  await expect(browser.locator("#app-status h2")).toHaveText("App status");
});

test("V5 old Tours links open Client portal and Documents links open Documents", options, async ({ app, browser }) => {
  for (const [requested, tab] of [
    ["tours", "client-portal"],
    ["documents", "documents"],
  ]) {
    await app.open(`/deals?deal=${deal}&tab=${requested}`);
    await expect(browser.locator(`#tab-${tab}[aria-selected=true]`)).toBeVisible();
    await expect(browser.locator(`#workspace-${tab}`)).toBeVisible();
  }
});

test("V5 the account menu's System opens the status page", options, async ({ app, browser }) => {
  await app.open("/");
  await browser.locator("#selfAvatar").tap();
  const system = browser.locator("#accountMenu a").filter({ hasText: /^System$/ });
  await expect(system).toHaveAttribute("href", "/status");
  await system.tap();
  await expect(browser.locator("#systemJobsTitle")).toBeAttached();
  expect(new URL(await browser.url()).pathname).toBe("/status");
});

test("V5 App status keeps the build and update time behind Release details", options, async ({ app, browser }) => {
  const release = {
    service: "doctorcre-app",
    environment: "production",
    source_commit: "0123456789abcdef0123456789abcdef01234567",
    provider_version_id: "00000000-0000-4000-8000-000000000001",
    provider_version_tag: "v2031",
    route_contract: { schema: "app-routes", version: 1 },
  };
  const checked = browser.locator("#appStatusDetail");
  const mark = browser.locator("#appStatusHeadline .v2-status-glyph");
  const answered = browser.locator('#appStatusHeadline[data-status="ok"] .v2-status-glyph');
  await stubJson(app, browser, "/app-release", { ...release, provider_version_created_at: "2026-12-03T11:45:00Z" });
  await app.open("/settings");
  await expect(checked).toContainText("Checked ");
  await expect(browser.locator("#appReleaseDetails")).toHaveCount(0);
  await expect(browser.locator("#app-status")).not.toContainText(/App build/i);
  await expect(answered).toBeVisible();
  await expect(mark).toHaveAttribute("aria-hidden", "true");

  const url = new URL("/app-release", app.baseUrl);
  const failure = Promise.withResolvers<void>();
  await browser.route(url.href, async (route) => {
    await failure.promise;
    await route.fulfill({ status: 503, json: {} });
  });
  try {
    await browser.locator("#appStatusRefresh").click();
    await expect(browser.locator("#appStatusHeadline")).toHaveText("Updating…");
    await expect(mark).toBeHidden();
  } finally {
    failure.resolve();
  }
  await expect(browser.locator('#appStatusHeadline[data-status="warn"] .v2-status-glyph')).toBeVisible();
  await expect(browser.locator("#appStatusHeadline")).toHaveText("The DoctorCRE app itself did not answer.");
  await expect(browser.locator("#appStatusDetail")).toHaveText("Check time unavailable");
});
