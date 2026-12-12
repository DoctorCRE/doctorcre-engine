import { expect } from "e2e";
import { isPhone } from "./spatial.ts";
import { reproTest } from "./support.mjs";

const test = reproTest();
const timestamp = "2026-12-11T15:00:00Z";
const sequenceId = "00000000-0000-4000-8000-000000000201";
const candidateId = "00000000-0000-4000-8000-000000000202";
const totals = { enrolled: 3, sent: 3, replied: 1, positive: 1, bounced: 0, promoted: 0, deals_opened: 0 };
const responses = new Map(
  Object.entries({
    "/outreach/control": {
      control: {
        owner_user_id: "00000000-0000-4000-8000-000000000203",
        daily_cap: 5,
        paused: false,
        allow_mx_only: false,
        pause_reason: null,
        updated_at: timestamp,
      },
    },
    "/outreach/queue": { queue: [], counts: { sent: 0, replied: 0, bounced: 0, auto_stopped: 0 } },
    "/sequences": {
      sequences: [
        {
          id: sequenceId,
          slug: "example",
          name: "Example sequence",
          play_category: "associate",
          vertical: "dental",
          description: "",
          active: true,
          updated_at: timestamp,
          steps: [1, 2, 3].map((step) => ({
            id: `00000000-0000-4000-8000-00000000021${step}`,
            step_order: step,
            delay_days: (step - 1) * 7,
            subject_template: "Example subject",
            body_template: "Hello, {{first_name}}.",
            offer_label: "Example offer",
          })),
        },
      ],
    },
    "/sources": { sources: [], runs: [], email_checks: {}, verifier: null },
    "/campaigns/enroll": {
      batch_id: "00000000-0000-4000-8000-000000000204",
      preview_fingerprint: "a".repeat(64),
      previews: [
        {
          recipient_email: "prospect@example.test",
          step_order: 1,
          delay_days: 0,
          subject: "Example preview",
          body: "Hello, Example.",
          email_status: "verified",
          checked_by: "millionverifier",
        },
      ],
      excluded: [
        { candidate_id: "00000000-0000-4000-8000-000000000205", reason: "held_by_partner", first_name: "Briar" },
      ],
    },
    "/campaigns/scorecard": {
      schema_version: "lead-campaign-scorecard.v1",
      generated_at: timestamp,
      sequences: [
        {
          sequence_id: sequenceId,
          slug: "example",
          name: "Example sequence",
          totals,
          touches: [{ step_order: 1, ...totals }],
        },
      ],
      by_play: [],
      by_vertical: [],
      by_county: [],
    },
  }),
);

test("Campaign scorecard navigation keeps the open preview, template edits and keyboard focus", {
  tags: ["regression"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser, screen }) => {
  const api = "/api/engine/lead-management";
  const writes: string[] = [];
  await browser.route(`**${api}/**`, (route) => {
    const path = new URL(route.request.url).pathname.slice(api.length);
    if (route.request.method !== "GET") writes.push(path);
    const response = responses.get(path);
    if (response) return route.fulfill({ json: response });
    return route.abort();
  });

  await app.open(`/leads?tab=campaigns&mode=live&candidate=${candidateId}`);
  await screen.getByRole("button", "Preview batch").click();
  await screen.getByText("Excluded recipients", { exact: true }).click();
  const heldRecipient = screen.getByRole("listitem").filter({ hasText: "Held by Briar" });
  await expect(heldRecipient).toBeVisible();
  const previewWrites = [...writes];
  const editor = screen.getByLabel("Subject", { exact: true }).first();
  await editor.fill("Example unsaved subject");
  const shortcut = screen.getByRole("link", "View scorecard", { exact: true });
  const scorecard = screen.getByRole("heading", "Scorecard", { exact: true });
  await expect(shortcut).toBeVisible();
  await shortcut.focus();
  await browser.keyboard.press("Enter");
  await expect(scorecard).toBeFocused();
  await expect(screen.getByRole("table", "Example sequence")).toBeVisible();

  const back = screen.getByRole("link", "Back to campaign controls", { exact: true });
  await browser.keyboard.press("Tab");
  await expect(back).toBeFocused();
  await browser.keyboard.press("Enter");
  await expect(shortcut).toBeFocused();
  if (await isPhone(browser)) {
    expect((await shortcut.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    expect((await back.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await shortcut.tap();
    await expect(scorecard).toBeFocused();
    await back.tap();
    await expect(shortcut).toBeFocused();
  }
  await expect(heldRecipient).toBeVisible();
  await expect(screen.getByText(/Example preview/)).toBeVisible();
  await expect(editor).toHaveValue("Example unsaved subject");
  expect(await browser.evaluate(() => new URLSearchParams(location.search).get("candidate"))).toBe(candidateId);
  expect(writes).toEqual(previewWrites);
});
