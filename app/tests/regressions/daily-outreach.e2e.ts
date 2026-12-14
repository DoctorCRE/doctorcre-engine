import { expect } from "e2e";
import type { LeadCampaignRosters, LeadDailyOutreach } from "../../../shared/lead-management-wire.ts";
import { isPhone } from "./spatial.ts";
import { reproTest } from "./support.mjs";

const test = reproTest();
const api = "/api/engine/lead-management";
const timestamp = "2026-12-11T15:00:00Z";
const sequenceId = "00000000-0000-4000-8000-000000000701";

const draft = (n: number, name: string): LeadDailyOutreach["drafts"][number] => ({
  enrollment_id: `00000000-0000-4000-8000-00000000080${n}`,
  profile_id: `00000000-0000-4000-8000-00000000090${n}`,
  name,
  vertical: "dental",
  city: "Example City",
  sequence_name: "Dental and Optometry Associates",
  reason: "Associate planning a first office · verified email · practice on file",
  touches: [1, 2, 3].map((step_order) => ({
    step_order,
    delay_days: (step_order - 1) * 7,
    subject: `Example City market ${step_order}`,
    body: `${name.split(" ")[0]},\n\nGood to connect with you about the Example City market.\n\nBest regards,\nJoe`,
  })),
});
const ready: LeadDailyOutreach = {
  schema_version: "lead-daily-outreach.v1",
  date: "2026-12-11",
  state: "ready",
  preview_fingerprint: "a".repeat(64),
  approved: 0,
  drafts: ["Avery Example", "Blair Example", "Casey Example", "Devon Example", "Emery Example"].map((name, index) =>
    draft(index + 1, name),
  ),
};

test("Home approves today's drafted outreach in one tap, then settles", {
  tags: ["regression"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser, screen }) => {
  let today = ready;
  const writes: string[] = [];
  await browser.route(`**${api}/outreach/daily-batch**`, (route) => {
    const path = new URL(route.request.url).pathname.slice(api.length);
    if (route.request.method === "GET") return route.fulfill({ json: today });
    writes.push(path);
    if (path.endsWith("/skip")) {
      today = { ...today, drafts: today.drafts.slice(1), preview_fingerprint: "b".repeat(64) };
      return route.fulfill({ json: today });
    }
    if (path.endsWith("/approve")) return route.fulfill({ json: { approved: 4, sends_queued: 12 } });
    return route.abort();
  });

  await app.open("/");
  const card = screen.getByRole("region", "Today’s outreach");
  await expect(card.getByRole("heading", "Today’s outreach (5 ready)")).toBeVisible();
  expect(await browser.locator(".home-outreach input").count()).toBe(0);
  await card.getByText("Preview Touch 1").first().click();
  await expect(card.getByText("Example City market 1").first()).toBeVisible();
  await card.getByRole("button", "Skip Avery Example").click();
  await expect(card.getByRole("heading", "Today’s outreach (4 ready)")).toBeVisible();
  const fit = await browser.evaluate(() => {
    const host = document.querySelector(".home-outreach")?.getBoundingClientRect();
    const rights = [...document.querySelectorAll(".home-outreach *")].map((node) => node.getBoundingClientRect().right);
    return {
      overflow: host ? Math.max(...rights) - host.right : Number.POSITIVE_INFINITY,
      page: document.documentElement.scrollHeight - innerHeight,
    };
  });
  expect(fit.overflow, "every draft row stays inside the card").toBeLessThanOrEqual(0.5);
  if (!(await isPhone(browser))) expect(fit.page, "Home still fits the screen").toBeLessThanOrEqual(1);

  const approve = card.getByRole("button", "Approve & send 4");
  await expect(approve).toBeEnabled();
  await approve.click();
  await expect(
    card.getByText(
      "4 approved. Touch 1 goes out through Outlook across today’s send window; Touch 2 and 3 follow automatically.",
    ),
  ).toBeVisible();
  expect(await card.getByRole("button", "Approve & send 4").count()).toBe(0);
  expect(writes).toEqual(["/outreach/daily-batch/skip", "/outreach/daily-batch/approve"]);

  today = { ...ready, state: "settled", preview_fingerprint: null, approved: 4, drafts: [] };
  await app.open("/");
  await expect(screen.getByRole("region", "Lead Board")).toBeVisible();
  expect(await screen.getByRole("region", "Today’s outreach").count()).toBe(0);
});

const rosters: LeadCampaignRosters = {
  schema_version: "lead-campaign-rosters.v1",
  sequences: [
    {
      sequence_id: sequenceId,
      name: "Dental and Optometry Associates",
      counts: {
        active: 1,
        replied: 1,
        completed: 0,
        stopped: 0,
        touches: [1, 2, 3].map((step_order) => ({ step_order, count: step_order === 1 ? 1 : 0 })),
      },
      people: [
        {
          enrollment_id: "00000000-0000-4000-8000-000000000711",
          profile_id: "00000000-0000-4000-8000-000000000712",
          name: "Avery Example",
          partner: "Joe",
          status: "active",
          last_sent: { step_order: 1, at: "2026-12-14T15:10:00Z" },
          next_send: { step_order: 2, at: "2026-12-21T15:40:00Z" },
          stopped_at: null,
        },
        {
          enrollment_id: "00000000-0000-4000-8000-000000000713",
          profile_id: "00000000-0000-4000-8000-000000000714",
          name: "Blair Example",
          partner: "Dell",
          status: "replied",
          last_sent: { step_order: 1, at: "2026-12-14T16:10:00Z" },
          next_send: null,
          stopped_at: "2026-12-15T18:00:00Z",
        },
      ],
    },
  ],
};
const campaignReads = new Map<string, unknown>([
  ["/campaigns/rosters", rosters],
  [
    "/outreach/control",
    {
      control: {
        owner_user_id: "00000000-0000-4000-8000-000000000721",
        daily_cap: 5,
        paused: false,
        allow_mx_only: true,
        pause_reason: null,
        updated_at: timestamp,
      },
    },
  ],
  ["/outreach/queue", { queue: [], counts: { sent: 1, replied: 1, bounced: 0, auto_stopped: 0 } }],
  ["/sequences", { sequences: [] }],
  ["/sources", { sources: [], runs: [], email_checks: {}, verifier: null }],
]);

test("Leads Campaigns opens on rosters with each person's touch and folds manual enrollment", {
  tags: ["regression"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser, screen }) => {
  await browser.route(`**${api}/**`, (route) => {
    const read = campaignReads.get(new URL(route.request.url).pathname.slice(api.length));
    return read ? route.fulfill({ json: read }) : route.fulfill({ status: 404, json: { error: "not_found" } });
  });
  await app.open("/leads?tab=campaigns&mode=live");
  await expect(screen.getByRole("heading", "Who is in each campaign")).toBeVisible();
  await expect(screen.getByRole("button", "Pause All Outbound")).toBeVisible();
  const roster = screen.getByRole("region", "Dental and Optometry Associates");
  await expect(roster.getByText("Touch 1", { exact: true })).toBeVisible();
  await roster.getByText("Enrolled people (2)").click();
  await expect(roster.getByText("Touch 1 sent · Dec 14 · Touch 2 scheduled · Dec 21 · Joe")).toBeVisible();
  await expect(roster.getByText("Replied · Dec 15 · Dell")).toBeVisible();
  await expect(roster.getByRole("link", "Avery Example")).toBeVisible();
  expect(await screen.getByRole("button", "Preview batch").isVisible()).toBe(false);
  await screen.getByText("Enroll a batch by hand").click();
  await expect(screen.getByText("No active sequences can enroll prospects.")).toBeVisible();
});
