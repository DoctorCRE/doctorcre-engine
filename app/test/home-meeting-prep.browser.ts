import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import axe from "axe-core";
import { animationsSettled } from "./browser-harness.mjs";
import { coveredReminder, meetingPrep } from "./fixtures/home-meeting-prep.ts";
import {
  answerMoveQuestion,
  card,
  dashboard,
  group,
  id,
  openHome,
  prepareHomeColumnsArtifact,
} from "./home-columns-fixture.ts";

prepareHomeColumnsArtifact();

const uncovered = card(61, "Send the sample lease comments", { due_on: "2026-11-24", days_late: 1 });
const home = {
  ...dashboard,
  reminders: group([coveredReminder, uncovered]),
  inbox: group([]),
  waiting: group([]),
  meeting_preps: [meetingPrep],
};
const agenda = { agenda_day: "tomorrow", agenda_date: "2026-11-26" } as const;
const title = `Prep for ${meetingPrep.subject}`;
const suggestion = "Help me prepare for this meeting and list key questions.";

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`Home opens tomorrow's connected meeting prep at ${width} × ${height} in ${theme}`, async (t) => {
      const errors: string[] = [];
      const questions: { question?: string }[] = [];
      const page = await openHome(t, width, height, [], [], home, {
        theme,
        now: "2026-11-26T00:30:00Z",
        timezone: "America/Los_Angeles",
        agenda,
        meetings: [
          { title: "Earlier sample call", start: "2026-11-25T14:00:00Z", end: "2026-11-25T15:00:00Z" },
          { title: meetingPrep.subject, start: meetingPrep.start_at, end: meetingPrep.end_at },
        ],
        configure: async (page) => {
          page.on("pageerror", (error) => errors.push(error.message));
          page.on("console", (message) => {
            if (message.type() === "error") errors.push(message.text());
          });
          await page.route("**/api/engine/home/held-steps", (route) =>
            route.fulfill({ json: { automatic_resolutions: [] } }),
          );
          await answerMoveQuestion(page, id(85), questions);
        },
      });
      page.setDefaultTimeout(5000);
      const phone = width === 390;
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const queue = page.getByRole("region", { name: "Your Moves" });
      await expect(queue.getByRole("button", { name: uncovered.title })).toBeVisible();
      await expect(queue.getByRole("button", { name: coveredReminder.title })).toHaveCount(0);
      await expect(queue.locator(".v2-segment", { hasText: "All" }).locator(".v2-count")).toHaveText("2");
      await expect(page).toHaveTitle("(2) Home · DoctorCRE");

      const schedule = page.getByRole("region", { name: "Tomorrow's Schedule", includeHidden: phone });
      await expect(
        schedule.getByRole("link", { name: "Open Calendar for tomorrow", includeHidden: phone }),
      ).toHaveCount(1);
      await expect(schedule.getByText("Earlier sample call", { exact: true })).toHaveCount(0);
      if (phone) {
        await expect(page.getByRole("link", { name: /Next .*Riverfront Office walkthrough/ })).toHaveAttribute(
          "href",
          "/calendar?view=day&d=2026-11-26",
        );
      } else {
        await expect(
          schedule.locator(".home-schedule-chip").getByText(meetingPrep.subject, { exact: true }),
        ).toBeVisible();
      }

      const prep = queue.getByRole("button", { name: new RegExp(title) });
      await expect(prep).toContainText("Tomorrow · 10:30 AM");
      await prep.click();
      await animationsSettled(page);
      const focus = page.getByRole(phone ? "dialog" : "complementary", { name: title });
      await expect(focus.getByRole("heading", { name: title, exact: true })).toBeVisible();
      const openDeal = focus.getByRole("link", { name: "Open deal" });
      await expect(openDeal).toHaveAttribute("href", `/deals?deal=${meetingPrep.deal_id}`);
      for (const fact of [
        "Tomorrow · 10:30 AM–11:15 AM",
        "Riverfront Office lobby",
        "Example Dental",
        "Site selection",
        "Dr. Alex Mercer (organizer), visitor@example.test",
      ]) {
        await expect(focus.getByText(fact, { exact: true })).toBeVisible();
      }

      await expect(focus.getByText(meetingPrep.summary)).toBeVisible();
      for (const [heading, contents] of [
        ["Talking points", [coveredReminder.title, "Due Nov 23"]],
        ["Properties", ["Riverfront Office", "100 Example Way"]],
        [
          "Recent email arc",
          ["Revised floor plan", "Nov 24", "The practice asked to confirm visitor parking.", "Walkthrough confirmed"],
        ],
        ["Recent tours & meetings", ["Tour", "Meeting", "Walked the upper floor", "Reviewed the shortlist", "Nov 24"]],
        ["Recent notes & calls", ["Note", "Call", "Check the sign allowance.", "The landlord can meet on site."]],
      ] as const) {
        const section = focus.getByRole("region", { name: heading });
        await expect(section.getByRole("heading", { name: heading })).toBeVisible();
        for (const content of contents) await expect(section.getByText(content, { exact: true })).toBeVisible();
      }

      const ask = focus.getByRole("form", { name: "Ask Doc" });
      const prompt = ask.getByRole("button", { name: "Insert meeting prep question" });
      const send = ask.getByRole("button", { name: "Ask", exact: true });
      if (phone) {
        const targets = [
          prep,
          openDeal,
          focus.getByRole("button", { name: "Close" }),
          prompt,
          send,
          ask.getByRole("textbox"),
        ];
        for (const target of targets) {
          const height = (await target.boundingBox())?.height ?? 0;
          assert.ok(height >= 44, `${target} is ${height}px high`);
        }
      }
      await page.addScriptTag({ content: axe.source });
      const violations = await focus.locator(".home-meeting-prep").evaluate(async (element) => {
        const axe: unknown = Reflect.get(window, "axe");
        if (!axe || typeof axe !== "object" || !("run" in axe) || typeof axe.run !== "function") {
          throw Error("Missing axe");
        }
        const { violations }: { violations: unknown[] } = await axe.run(element, { runOnly: ["color-contrast"] });
        return violations;
      });
      assert.deepEqual(violations, []);
      const widths = await focus.evaluate((element) =>
        [document.documentElement, element, ...element.querySelectorAll(".v2-pane-body, .home-meeting-prep")].map(
          (node) => node.scrollWidth - node.clientWidth,
        ),
      );
      assert.deepEqual(widths, [0, 0, 0, 0]);

      await prompt.click();
      await expect(ask.getByRole("textbox", { name: "Ask Doc" })).toHaveValue(suggestion);
      await send.click();
      const companion = page.locator("#docCompanion");
      await expect(companion.getByText("Check the sample lease.")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(companion).toBeHidden();
      await expect(focus.getByRole("link", { name: "Open conversation" })).toBeVisible();
      assert.equal(questions.length, 1);
      const question = questions[0];
      assert.ok(question && typeof question === "object" && "context" in question);
      assert.deepEqual(question.context, { kind: "deal", id: meetingPrep.deal_id });
      assert.deepEqual(errors, []);
    });
  }
}
