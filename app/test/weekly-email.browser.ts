import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import type { Route } from "playwright";
import { buildArtifact } from "../scripts/artifact.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { uiBundle } from "../scripts/ui-bundle.mjs";
import type { WeeklyUpdateRef } from "../src/ui/home/doc-work-client.ts";
import { chromium, componentDocument } from "./browser-harness.ts";
import { ownedServer } from "./fixture-probe.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const callId = id(500);
const dealId = id(501);
const partnerCc = "dell@example.test";

type MockDraft = {
  id: string;
  conversation_id: string;
  target_kind: "deal";
  target_id: string;
  recipients: string[];
  cc: string;
  subject: string;
  body: string;
  version: number;
  approved: boolean;
  copies: Record<string, unknown>[];
  attachments: { document_id: string; name: string; bytes: number }[];
};

type FixtureCopy = { key: string; label: string; weekly: WeeklyUpdateRef; draft: MockDraft };

function makeFixtureCopies(): [FixtureCopy, FixtureCopy, FixtureCopy] {
  const copies: [FixtureCopy, FixtureCopy, FixtureCopy] = [
    {
      key: "client",
      label: "Client",
      weekly: {
        call_id: callId,
        update_id: id(510),
        deal_id: dealId,
        deal_name: "Oak Plaza",
        conversation_id: id(511),
        turn_id: id(512),
        audience: "client",
        role: "client",
        recipient_name: "Dr. Avery",
        address: "client@example.test",
        revision: 1,
        sources: [
          {
            kind: "tour_plan",
            id: id(513),
            revision: "rev-1",
            label: "Confirmed tour",
            summary: "Tour scheduled for Thursday at 2:00 PM.",
            happened_on: "2026-11-05",
            href: `/deals?deal=${dealId}`,
          },
        ],
      },
      draft: {
        id: id(512),
        conversation_id: id(511),
        target_kind: "deal",
        target_id: dealId,
        recipients: ["client@example.test"],
        cc: partnerCc,
        subject: "Oak Plaza client update",
        body: "Your tour is confirmed for Thursday at 2:00 PM.",
        version: 1,
        approved: false,
        copies: [],
        attachments: [],
      },
    },
    {
      key: "contractor",
      label: "Contractor",
      weekly: {
        call_id: callId,
        update_id: id(520),
        deal_id: dealId,
        deal_name: "Oak Plaza",
        conversation_id: id(521),
        turn_id: id(522),
        audience: "vendor",
        role: "contractor",
        recipient_name: "Sam Builder",
        address: "contractor@example.test",
        revision: 1,
        sources: [
          {
            kind: "weekly_call_excerpt",
            id: id(523),
            revision: "rev-1",
            label: "Call note",
            excerpt: "Site access is open Thursday at 10:00 AM.",
            href: `/deals?deal=${dealId}`,
          },
        ],
      },
      draft: {
        id: id(522),
        conversation_id: id(521),
        target_kind: "deal",
        target_id: dealId,
        recipients: ["contractor@example.test"],
        cc: partnerCc,
        subject: "Oak Plaza site access",
        body: "Site access is scheduled for Thursday at 10:00 AM.",
        version: 1,
        approved: false,
        copies: [],
        attachments: [],
      },
    },
    {
      key: "lender",
      label: "Lender",
      weekly: {
        call_id: callId,
        update_id: id(530),
        deal_id: dealId,
        deal_name: "Oak Plaza",
        conversation_id: id(531),
        turn_id: id(532),
        audience: "vendor",
        role: "lender",
        recipient_name: "Pat Banker",
        address: "lender@example.test",
        revision: 1,
        sources: [
          {
            kind: "next_step",
            id: id(533),
            revision: "rev-1",
            label: "Financing checklist",
            summary: "Updated commitment letter due Friday.",
            href: `/deals?deal=${dealId}`,
          },
        ],
      },
      draft: {
        id: id(532),
        conversation_id: id(531),
        target_kind: "deal",
        target_id: dealId,
        recipients: ["lender@example.test"],
        cc: partnerCc,
        subject: "Oak Plaza financing deadline",
        body: "Please send the updated commitment letter by Friday.",
        version: 1,
        approved: false,
        copies: [],
        attachments: [],
      },
    },
  ];
  return copies;
}

async function mountHarness(t: TestContext, width = 1280, height = 800) {
  const artifact = temporaryDirectory("doctorcre-weekly-email-", t);
  await buildArtifact({ root, outDir: artifact, commit: "4".repeat(40) });
  const bundle = await uiBundle((path) =>
    path === "src/ui/index.tsx"
      ? Promise.resolve(`
          import { useState } from "react";
          import { createRoot } from "react-dom/client";
          import { WeeklyEmailReview } from "./home/weekly-email.tsx";

          function SlotHarness({ copies, readOnly, actor }) {
            const [selected, setSelected] = useState(() => {
              const fromHash = new URLSearchParams(location.hash.slice(1)).get("copy");
              return copies.find((entry) => entry.key === fromHash)?.key ?? copies[0].key;
            });
            const active = copies.find((entry) => entry.key === selected) ?? copies[0];
            const request = (path, init) => fetch(path, init);
            return (
              <div className="v2-pane home-doc-work-card" style={{ maxWidth: 680, margin: "0 auto" }}>
                <nav aria-label="Deal weekly copies" className="home-email-tools">
                  {copies.map((entry) => (
                    <button
                      key={entry.key}
                      type="button"
                      className="v2-btn v2-btn--quiet"
                      aria-pressed={entry.key === active.key}
                      onClick={() => {
                        setSelected(entry.key);
                        location.hash = "copy=" + entry.key;
                      }}
                    >
                      {entry.label}
                    </button>
                  ))}
                </nav>
                <WeeklyEmailReview
                  weekly={active.weekly}
                  actor={actor}
                  readOnly={readOnly}
                  request={request}
                />
              </div>
            );
          }

          export function mount(el, props) {
            const root = createRoot(el);
            root.render(<SlotHarness {...props} />);
            return { dispose() { root.unmount(); } };
          }
        `)
      : readFile(new URL(`../${path}`, import.meta.url), "utf8"),
  );
  const server = await ownedServer({ env: { DOCTORCRE_FIXTURE_ROOT: `${artifact}/site` } });
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));

  await page.route("**/js/weekly-slot.js{,?v=*}", (route) =>
    route.fulfill({ contentType: "application/javascript", body: bundle }),
  );
  const copies = makeFixtureCopies();
  for (const entry of copies) {
    await page.route(`**/api/engine/doc/conversations/${entry.weekly.conversation_id}`, (route) =>
      route.fulfill({
        json: {
          turns: [
            {
              id: entry.weekly.turn_id,
              state: "answered",
              answer: {
                kind: "answer",
                proposal: {
                  kind: "new_email",
                  target: { ref: { kind: "deal", id: dealId } },
                  recipients: entry.draft.recipients,
                  subject: entry.draft.subject,
                  body: entry.draft.body,
                },
              },
            },
          ],
        },
      }),
    );
    await page.route(`**/api/engine/doc/email-drafts/${entry.weekly.turn_id}`, (route) =>
      route.fulfill({ json: entry.draft }),
    );
  }

  async function render(options: { readOnly?: boolean; actor?: string | null; hash?: string } = {}) {
    await componentDocument(page, server.url + (options.hash ?? ""), {
      headers: { "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'" },
      html: `<!doctype html><html lang="en"><head><title>Weekly email slot</title><meta name="viewport" content="width=device-width,initial-scale=1">${["tokens", "primitives", "system", "app", "home-dashboard", "doc-chats"].map((sheet) => `<link rel="stylesheet" href="/css/${sheet}.css">`).join("")}</head><body><main id="slot"></main></body></html>`,
      dispose: (p) => p.evaluate(() => Reflect.get(window, "weeklySlot")?.dispose()),
    });
    await page.evaluate(
      async ({ copies: data, readOnly, actor }) => {
        const modulePath = "/js/weekly-slot.js";
        const mod = await import(modulePath);
        const host = document.getElementById("slot");
        if (!host) throw Error("Missing slot");
        Reflect.set(window, "weeklySlot", mod.mount(host, { copies: data, readOnly, actor }));
      },
      { copies, readOnly: options.readOnly ?? false, actor: options.actor === undefined ? "joe" : options.actor },
    );
  }

  return { page, copies, render, errors };
}

test("switching client -> contractor -> lender -> client during a pending rewrite leaks zero copy, recipient or undo state", async (t) => {
  const { page, copies, render, errors } = await mountHarness(t);
  const heldPoll = Promise.withResolvers<Route>();
  let rewriteCount = 0;
  await page.route("**/api/engine/doc/email-rewrites", (route) => {
    rewriteCount++;
    const body = route.request().postDataJSON();
    return route.fulfill({ status: 202, json: { id: body.idempotency_key } });
  });
  await page.route("**/api/engine/doc/email-rewrites/*", (route) => {
    heldPoll.resolve(route);
  });

  await render();
  const to = page.getByLabel("To", { exact: true });
  const body = page.getByLabel("Body", { exact: true });
  const tab = (name: string) => page.getByRole("button", { name, exact: true });

  await expect(to).toHaveValue("client@example.test");
  await expect(body).toHaveValue(copies[0].draft.body);

  // Switch to contractor and start a rewrite that stays pending.
  await tab("Contractor").click();
  await expect(page.getByText("Vendor · Contractor")).toBeVisible();
  await expect(to).toHaveValue("contractor@example.test");
  await expect(body).toHaveValue(copies[1].draft.body);
  await page.getByRole("button", { name: "Shorter", exact: true }).click();
  const pendingRoute = await heldPoll.promise;
  assert.equal(rewriteCount, 1);

  // Switch to lender while contractor rewrite is still in flight.
  await tab("Lender").click();
  await expect(page.getByText("Vendor · Lender")).toBeVisible();
  await expect(to).toHaveValue("lender@example.test");
  await expect(body).toHaveValue(copies[2].draft.body);
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveCount(0);

  // Late contractor rewrite arrives now — it must be aborted and must NOT leak into lender or client.
  await pendingRoute.fulfill({
    json: { state: "answered", subject: "Leaked contractor subject", body: "Leaked contractor text." },
  });
  await expect(body).toHaveValue(copies[2].draft.body);
  await expect(to).toHaveValue("lender@example.test");

  // Switch back to client: exact client text, recipient, and zero undo button.
  await tab("Client").click();
  await expect(to).toHaveValue("client@example.test");
  await expect(body).toHaveValue(copies[0].draft.body);
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveCount(0);
  assert.deepEqual(errors, []);
});

test("weekly email enforces unsafe edit local block, server refusal, conflict comparison, undo/cancel, lost approval, outcomes, retry and skip", async (t) => {
  const { page, copies, render, errors } = await mountHarness(t);
  const client = copies[0];
  const contractor = copies[1];
  const lender = copies[2];
  let editRefuse = true;
  await page.route(`**/api/engine/doc/email-drafts/${client.weekly.turn_id}/edit`, (route) => {
    const input = route.request().postDataJSON();
    if (editRefuse) {
      // The Engine's own refusal for wording no confirmed fact supports.
      return route.fulfill({
        status: 409,
        json: {
          error: "draft_changed",
          reason: "unsafe_weekly_copy",
          copy_reason: "unsupported_sentence",
          sentence: "Our confidential commission is 4%.",
          version: client.draft.version,
        },
      });
    }
    if (input.version !== client.draft.version) {
      return route.fulfill({ status: 409, json: { error: "version_conflict", version: client.draft.version } });
    }
    Object.assign(client.draft, { subject: input.subject, body: input.body, version: client.draft.version + 1 });
    return route.fulfill({ json: client.draft });
  });

  await render();
  const body = page.getByLabel("Body", { exact: true });
  const approve = page.getByRole("button", { name: "Approve and send", exact: true });
  const save = page.getByRole("button", { name: "Save draft", exact: true });

  // Zero generic controls, zero BCC, zero attachment upload, To & CC read-only.
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reject", exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Bcc")).toHaveCount(0);
  await expect(page.locator('input[type="file"]')).toHaveCount(0);
  await expect(page.getByLabel("To", { exact: true })).toHaveAttribute("readonly", "");
  await expect(page.getByLabel("Cc", { exact: true })).toHaveAttribute("readonly", "");

  const screenshots = process.env.UI_SCREENSHOT_DIR;
  if (screenshots) {
    await page.getByText(/Review sources/).click();
    await page.screenshot({ path: `${screenshots}/deal-slot-desktop.png`, animations: "disabled" });
    await page.getByText(/Review sources/).click();
  }

  // 1. Local unsafe check: invisible character blocks Save & Approve and pinpoints the sentence.
  await body.fill("Your tour is confirmed.\nHidden\u200Bmarker here.");
  await expect(page.getByRole("alert")).toContainText("hidden character");
  await expect(page.getByRole("alert")).toContainText("Hidden");
  await expect(save).toBeDisabled();
  await expect(approve).toBeDisabled();

  // 2. Server unsafe refusal: confidential wording stays local, explains sentence, keeps last safe copy, blocks Approve.
  await body.fill("Your tour is confirmed. Our confidential commission is 4%.");
  await expect(save).toBeEnabled();
  await expect(approve).toBeDisabled();
  await save.click();
  await expect(page.getByRole("alert")).toContainText("No confirmed fact supports this sentence");
  await expect(page.getByRole("alert")).toContainText("Our confidential commission is 4%.");
  await expect(approve).toBeDisabled();
  await page.getByRole("button", { name: "Restore last safe copy", exact: true }).click();
  await expect(body).toHaveValue("Your tour is confirmed for Thursday at 2:00 PM.");
  await expect(approve).toBeEnabled();

  // 2b. Doc steering / rewrite preview -> disables Approve until Undo or Save -> Undo restores exact copy & re-enables Approve.
  await page.route("**/api/engine/doc/email-rewrites", (route) => {
    const req = route.request().postDataJSON();
    return route.fulfill({ status: 202, json: { id: req.idempotency_key } });
  });
  await page.route("**/api/engine/doc/email-rewrites/*", (route) =>
    route.fulfill({
      json: { state: "answered", subject: "Oak Plaza client update", body: "Tour confirmed Thursday at 2:00 PM." },
    }),
  );
  await page.getByRole("button", { name: "Shorter", exact: true }).click();
  await expect(body).toHaveValue("Tour confirmed Thursday at 2:00 PM.");
  await expect(approve).toBeDisabled();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(body).toHaveValue("Your tour is confirmed for Thursday at 2:00 PM.");
  await expect(approve).toBeEnabled();

  // 3. Version conflict comparison: server advances to v2, local edit hits 409, Load latest shows side-by-side comparison.
  editRefuse = false;
  await body.fill("Your tour is confirmed for Thursday afternoon.");
  client.draft.version = 2;
  client.draft.body = "Your tour is confirmed for Thursday at 2:30 PM.";
  await save.click();
  await page.getByRole("button", { name: "Load latest draft", exact: true }).click();
  const compare = page.getByRole("region", { name: "Version conflict comparison" });
  await expect(compare).toBeVisible();
  await expect(compare).toContainText("Thursday at 2:30 PM.");
  await expect(compare).toContainText("Thursday afternoon.");
  await expect(approve).toBeDisabled();
  if (screenshots) {
    await page.screenshot({ path: `${screenshots}/deal-slot-conflict.png`, animations: "disabled" });
  }
  await compare.getByRole("button", { name: "Keep latest version", exact: true }).click();
  await expect(body).toHaveValue("Your tour is confirmed for Thursday at 2:30 PM.");
  await expect(approve).toBeEnabled();

  // 4. Lost approval response survives reload, replays exact key, shows pending -> failed -> retry -> confirmed_sent.
  const approvalCalls: Record<string, unknown>[] = [];
  const copyId = id(590);
  const firstAttempt = id(591);
  await page.route(`**/api/engine/doc/email-drafts/${client.weekly.turn_id}/approval`, (route) => {
    const input = route.request().postDataJSON();
    approvalCalls.push(input);
    if (approvalCalls.length === 1) return route.abort("connectionreset");
    Object.assign(client.draft, {
      approved: true,
      version: 3,
      copies: [
        {
          draft_id: copyId,
          version: 3,
          recipient: "client@example.test",
          attempt_id: firstAttempt,
          outcome: "pending",
          retry_eligible: false,
        },
      ],
    });
    return route.fulfill({ json: client.draft });
  });
  await approve.click();
  await expect(page.getByRole("button", { name: "Check approval", exact: true })).toBeVisible();

  // Reload the page and confirm Check approval persists for this exact turn.
  await render();
  await expect(page.getByRole("button", { name: "Check approval", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Check approval", exact: true }).click();
  assert.equal(approvalCalls.length, 2);
  assert.deepEqual(approvalCalls[0], approvalCalls[1]);
  await expect(page.getByText("Pending", { exact: true })).toBeVisible();
  await expect(page.getByText(/Waiting for Outlook confirmation/i)).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);

  // Transition to failed (retry_eligible) and exercise manual Retry -> Confirmed sent.
  client.draft.copies = [
    {
      draft_id: copyId,
      version: 3,
      recipient: "client@example.test",
      attempt_id: firstAttempt,
      outcome: "failed",
      retry_eligible: true,
      failure_reason: "Outlook mailbox temporarily unavailable.",
    },
  ];
  await render();
  await expect(page.getByText("Failed", { exact: true })).toBeVisible();
  await expect(page.getByText("Outlook mailbox temporarily unavailable.")).toBeVisible();
  await page.route(`**/api/engine/reply-drafts/${copyId}/retry`, (route) => {
    const body = route.request().postDataJSON();
    assert.equal(body.previous_attempt_id, firstAttempt);
    client.draft.copies = [
      {
        draft_id: copyId,
        version: 4,
        recipient: "client@example.test",
        attempt_id: body.attempt_id,
        outcome: "confirmed_sent",
        retry_eligible: false,
      },
    ];
    return route.fulfill({ json: { draft_id: copyId, version: 4, attempt_id: body.attempt_id } });
  });
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByText("Confirmed sent")).toBeVisible();

  // 5. Stopped (review_required_at) copy displays Needs review + refusal reason with zero Retry button.
  contractor.draft.approved = true;
  contractor.draft.copies = [
    {
      draft_id: id(592),
      version: 2,
      recipient: "contractor@example.test",
      attempt_id: null,
      outcome: "pending",
      retry_eligible: false,
      review_required_at: "2026-11-03T12:00:00Z",
      refusal_reason: "recipient_blocked",
    },
  ];
  await page.getByRole("button", { name: "Contractor", exact: true }).click();
  await expect(page.getByText("Needs review")).toBeVisible();
  await expect(page.getByText(/blocked from receiving email/i)).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);

  // 6. Owner-only versioned Skip with lost response recovery (Check skip -> Skipped).
  const skipAttempts: Record<string, unknown>[] = [];
  await page.route(`**/api/engine/weekly-calls/${callId}/updates/${lender.weekly.update_id}/skip`, (route) => {
    skipAttempts.push(route.request().postDataJSON());
    if (skipAttempts.length === 1) return route.abort("connectionreset");
    return route.fulfill({ json: { state: "skipped" } });
  });
  await page.getByRole("button", { name: "Lender", exact: true }).click();
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  await expect(page.getByRole("button", { name: "Check skip", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Check skip", exact: true }).click();
  assert.equal(skipAttempts.length, 2);
  assert.deepEqual(skipAttempts[0], skipAttempts[1]);
  assert.equal(skipAttempts[0]?.version, 1);
  await expect(page.getByText("Skipped", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve and send", exact: true })).toHaveCount(0);
  assert.deepEqual(errors, []);
});

test("Cover view never requests private drafts and renders zero send authority on desktop and phone", async (t) => {
  for (const [width, height] of [
    [1280, 800],
    [390, 844],
  ] as const) {
    await t.test(`${width}px`, async () => {
      const { page, render, errors } = await mountHarness(t, width, height);
      const screenshots = process.env.UI_SCREENSHOT_DIR;
      if (screenshots && width === 390) {
        await render({ readOnly: false, actor: "joe" });
        await expect(page.getByLabel("To", { exact: true })).toHaveValue("client@example.test");
        await page.screenshot({ path: `${screenshots}/deal-slot-phone.png`, animations: "disabled", fullPage: true });
      }
      let privateReads = 0;
      page.on("request", (req) => {
        if (req.url().includes("/api/engine/doc/email-drafts") || req.url().includes("/api/engine/doc/conversations"))
          privateReads++;
      });
      await render({ readOnly: true, actor: null });
      await expect(page.getByText(/deal owner/i)).toBeVisible();
      await expect(page.getByText("client@example.test")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Approve and send" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Skip" })).toHaveCount(0);
      assert.equal(privateReads, 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      assert.deepEqual(errors, []);
    });
  }
});
