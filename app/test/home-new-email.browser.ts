import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Page } from "playwright";
import { quietLiveSocket } from "./browser-harness.ts";
import { dashboard, id, useHomeSectionsArtifact as prepareHome, step } from "./home-sections-fixture.ts";

prepareHome();
const doc = "/api/engine/doc";
const cc = "partner@example.test";
const recipients = [
  { name: "Sample One", address: "one@example.test" },
  { name: "Sample Two", address: "two@example.test" },
];
const turn = id(81);
const conversation_id = id(80);
const email = doc + "/email-drafts/" + turn;

async function open(
  t: TestContext,
  kind: "lead" | "deal" | "vendor",
  width: number,
  height: number,
  { held, leadUrl }: { held?: boolean; leadUrl?: string } = {},
) {
  const fixture = await dashboard(t, width, "light");
  const page: Page = fixture.page;
  await quietLiveSocket(page);
  await page.setViewportSize({ width, height });
  const ref = { kind, id: id(99) };
  const task =
    kind === "lead"
      ? step(7, "Check the site plan", { deal_id: null, open_url: leadUrl ?? "/leads?lead=" + ref.id })
      : step(7, "Check the site plan", {
          deal_id: ref.id,
          open_url: `/deals?deal=${ref.id}&focus=next-step&step=${id(7)}`,
        });
  fixture.state.items = [task];
  const card = {
    id: turn,
    conversation_id,
    target_kind: kind,
    target_id: ref.id,
    recipients: ["two@example.test"],
    cc,
    subject: "Visit",
    body: "Would Thursday work?",
    version: 1,
    approved: false,
    copies: [],
    attachments: [{ document_id: id(42), name: "Plan.pdf", bytes: 128 }],
  };
  await page.route("**/auth/session", (r) =>
    r.fulfill({
      headers: { "x-doctorcre-partner-sign-in": "engine" },
      json: { actor: { slug: "joe" }, csrf_token: "synthetic" },
    }),
  );
  await page.route("**" + doc + "/email-compositions/" + kind + "/" + ref.id + "/recipients", (r) =>
    r.fulfill({ json: { cc, recipients: held ? [] : recipients } }),
  );
  await page.route("**" + doc + "/email-compositions", (r) => {
    assert.deepEqual(r.request().postDataJSON().target, { ...ref, recipient: "two@example.test" });
    return r.fulfill({ status: 202, json: { conversation_id, turn: { id: turn, state: "queued" } } });
  });
  await page.route("**" + doc + "/conversations/" + conversation_id, (r) =>
    r.fulfill({
      json: {
        turns: [
          {
            id: turn,
            state: "answered",
            answer: {
              kind: "answer",
              proposal: {
                kind: "new_email",
                target: { ref },
                recipients: card.recipients,
                body: card.body,
                subject: card.subject,
              },
            },
          },
          { id: id(82), state: "answered", answer: null },
        ],
      },
    }),
  );
  await page.route("**" + email, (r) => r.fulfill({ json: card }));
  if (kind === "vendor")
    await page.route("**/api/engine/home/vendor-focus**", (r) =>
      r.fulfill({
        json: {
          day: "2026-12-15",
          now: "2026-12-15T15:00:00Z",
          disposition: null,
          active: true,
          progress: { meetings: 0, intros: 0, follow_ups: 0 },
          quiet_excluded: [],
          directions: [],
          notifications: { meetings: [], intros: [] },
          meetings: {
            items: [
              {
                target: { kind: "vendor_meeting", vendor_id: ref.id, contact_id: id(100), version: "a".repeat(64) },
                people: [{ id: ref.id, contact_id: id(100), name: "Sample Studio", contact_name: "Sample One" }],
                source_links: [{ href: "/vendors?record=" + ref.id, label: "Sample Studio" }],
                why: {
                  want_to_meet: true,
                  reason: "want_to_meet",
                  relationship_level: 2,
                  opportunity: false,
                  last_contact: null,
                },
                slot: { start: "2026-12-16T14:30:00Z", end: "2026-12-16T15:00:00Z", meal: "coffee" },
                other: { kind: "met", day: "2026-12-04" },
              },
            ],
            next: null,
          },
          intros: { items: [], next: null },
        },
      }),
    );
  await fixture.open("/?mode=live");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  if (kind === "vendor") {
    await expect(page.locator(".vendor-objective")).toBeVisible();
  } else await page.getByRole("button", { name: task.title }).first().click({ timeout: 5000 });
  await button("Write email").click({ timeout: 5000 });
  return { page, button, card };
}

test("a prospect follow-up offers the linked lead's recipients", async (t) => {
  const href = `/deals?prospect=${id(99)}&focus=follow-up&step=${id(7)}`;
  const { page } = await open(t, "lead", 1440, 900, { leadUrl: href });
  await expect(page.getByLabel("Recipient", { exact: true })).toBeVisible();
});

for (const [kind, width, height] of [
  ["deal", 1440, 900],
  ["lead", 390, 844],
  ["vendor", 1280, 640],
] as const)
  test("Write email for " + kind + " requires a choice and loads the saved turn", async (t) => {
    const { page, button, card } = await open(t, kind, width, height);
    await page.getByLabel("Email instructions").fill("Ask about Thursday.");
    await expect(button("Create draft")).toBeDisabled();
    await page.getByLabel("Recipient", { exact: true }).selectOption("two@example.test");
    await expect(page.getByText(cc, { exact: false })).toBeVisible();
    await button("Create draft").click();
    await expect(page.getByRole("heading", { name: "Saved draft" })).toBeVisible();
    await expect(page.getByText(/Plan.pdf/)).toBeVisible();
    await expect(button("Send later")).toHaveCount(0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
    if (kind !== "deal") return;
    const read = page.waitForRequest("**" + doc + "/conversations/" + conversation_id);
    await page.reload();
    await read;
    const body = page.getByLabel("Body", { exact: true });
    await expect(body).toHaveValue(card.body);
    await button("Back to move").click();
    await expect(button("Saved draft")).toBeVisible();
    await page.reload();
    await expect(body).toHaveValue(card.body);
    const to = page.getByLabel("To", { exact: true });
    await to.fill("one@example.test");
    await expect(button("Shorter")).toBeDisabled();
    await page.route("**" + email + "/edit", (r) => {
      const { version, recipients, subject, body } = r.request().postDataJSON();
      assert.deepEqual(
        { version, recipients, subject, body },
        { version: 1, recipients: ["one@example.test"], subject: card.subject, body: card.body },
      );
      Object.assign(card, { recipients, version: 2 });
      return r.fulfill({ json: card });
    });
    await button("Save draft").click();
    await page.route("**" + doc + "/email-rewrites", (r) => {
      const data = r.request().postDataJSON();
      assert.deepEqual(data.target, { kind: "doc_email", draft_id: turn, version: 2 });
      return r.fulfill({ status: 202, json: { id: data.idempotency_key } });
    });
    await page.route("**" + doc + "/email-rewrites/*", (r) =>
      r.fulfill({ json: { state: "answered", subject: "Plan", body: "Thursday?" } }),
    );
    await button("Shorter").click();
    await expect(body).toHaveValue("Thursday?");
    await page.route(
      "**" + email + "/approval",
      (r) => r.fulfill({ status: 409, json: { error: "draft_changed", reason: "recipient_blocked" } }),
      { times: 1 },
    );
    await button("Approve and send").click();
    await expect(page.getByText(/blocked from receiving email/)).toBeVisible();
    await body.fill("Friday?");
    const calls: unknown[] = [];
    await page.route("**" + email + "/approval", (r) => {
      const input = r.request().postDataJSON();
      assert.partialDeepStrictEqual(input, {
        cc,
        body: "Friday?",
        subject: "Plan",
        recipients: card.recipients,
        version: 2,
      });
      calls.push(input);
      if (calls.length === 1) return r.abort();
      Object.assign(card, {
        ...input,
        approved: true,
        version: 3,
        copies: [
          {
            draft_id: id(94),
            version: 3,
            recipient: card.recipients[0],
            attempt_id: null,
            outcome: "confirmed_sent",
            retry_eligible: false,
          },
        ],
      });
      return r.fulfill({ json: card });
    });
    await button("Approve and send").click();
    await button("Check approval").click();
    await expect(page.getByText("Confirmed sent")).toBeVisible();
    assert.deepEqual(calls, [calls[0], calls[0]]);
  });
test("a held destination has no draft action", async (t) => {
  const { page, button } = await open(t, "deal", 1440, 900, { held: true });
  await expect(page.getByText(/unavailable or on hold/i)).toBeVisible();
  await expect(button("Create draft")).toHaveCount(0);
});
