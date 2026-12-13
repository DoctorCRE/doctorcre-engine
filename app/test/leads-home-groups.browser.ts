import test from "node:test";
import { expect } from "@playwright/test";
import { chromium } from "./browser-harness.mjs";
import { chooseFilter, routeLeads } from "./leads-browser-fixture.mjs";
import { lead, workspace } from "./leads-workspace-fixture.mjs";

const groups = [
  ["hot-leads", "Hot Leads", [1, 2]],
  ["engaged", "Engaged", [3, 2]],
  ["etl-sent", "ETL Sent", [4]],
] as const;

for (const width of [1440, 390]) {
  test(`Home opens the leads behind each total at ${width}px`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    const leads = [
      lead(1, { stage: "new", owner: "example-partner" }),
      lead(2, { stage: "nurture_drip" }),
      lead(3, { stage: "qualified" }),
      lead(4, { stage: "opportunity", city: "Gulf Breeze" }),
      lead(5, { stage: "engaged" }),
    ];
    let hasSentLead = true;
    await routeLeads(page, {
      engineSignIn: true,
      leadCounts: { schema_version: "lead-counts.v1", hot_leads: 2, engaged: 2, etl_sent: 1 },
      getBoard: () => ({ ...workspace(), leads }),
      getGroupedBoard: (group) => {
        const members = groups.find(([key]) => key === group)?.[2];
        return {
          ...workspace(),
          leads: leads.filter((_, i) => members?.some((n) => n === i + 1) && (group !== "etl-sent" || hasSentLead)),
        };
      },
    });
    const names = page.locator("#leadBoard [data-lead-name]");
    const board = page.locator("#leadBoard");

    for (const [key, label, members] of groups) {
      await page.goto("http://localhost/");
      await page
        .getByRole("region", { name: "Lead Board", exact: true })
        .getByRole("link", { name: new RegExp(label) })
        .click();
      await expect(names).toHaveText(members.map((n) => `Dr. Example ${n}`));
      await expect(page.getByRole("button", { name: `Remove filter: ${label}` })).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`/leads\\?group=${key}$`));
    }
    await page.goto("http://localhost/leads?group=hot-leads");
    await page.reload();
    await expect(names).toHaveText(["Dr. Example 1", "Dr. Example 2"]);
    await chooseFilter(page, "owner", "example-partner");
    await chooseFilter(page, "market", "Pensacola, FL");
    await chooseFilter(page, "stage", "new");
    await expect(names).toHaveText(["Dr. Example 1"]);
    await page.getByRole("searchbox", { name: "Search leads" }).fill("Example 1");
    await page.getByRole("button", { name: "Remove filter: Hot Leads" }).click();
    await expect(page).toHaveURL("http://localhost/leads");
    await expect(page.locator('#ownerScope [data-owner="example-partner"]')).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: "Remove filter: Pensacola, FL" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Remove filter: New" })).toBeVisible();
    await expect(page.getByRole("searchbox", { name: "Search leads" })).toHaveValue("Example 1");
    await expect(names).toHaveText(["Dr. Example 1"]);
    await page.getByRole("button", { name: "Remove filter: New" }).click();
    await page.getByRole("button", { name: "Remove filter: Pensacola, FL" }).click();
    await chooseFilter(page, "owner", "");
    await page.getByRole("searchbox", { name: "Search leads" }).fill("");
    await expect(board).toHaveAttribute("data-view", width === 390 ? "list" : "board");
    await expect(names).toHaveText(["Dr. Example 1", "Dr. Example 3", "Dr. Example 5", "Dr. Example 4"]);
    if (width === 1440) {
      await page.getByRole("group", { name: "Layout" }).getByRole("button", { name: "List" }).click();
      await expect(names).toHaveText([
        "Dr. Example 1",
        "Dr. Example 3",
        "Dr. Example 5",
        "Dr. Example 2",
        "Dr. Example 4",
      ]);
    }

    await page.goto("http://localhost/leads?group=etl-sent");
    await expect(names).toHaveText(["Dr. Example 4"]);
    await page.locator("#leadBoard [data-lead-id]").first().click();
    await expect(page.locator("#leadDetail")).toBeVisible();
    hasSentLead = false;
    await page.locator("#refreshBoard").dispatchEvent("click");
    await expect(page.locator("#leadDetail")).toBeHidden();
    await expect(page).toHaveURL("http://localhost/leads?group=etl-sent");
    await expect(board.getByText("No leads in ETL Sent.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Remove filter: ETL Sent" })).toBeVisible();
  });
}
