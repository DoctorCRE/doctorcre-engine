import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import { animationsSettled, pausedClock } from "./browser-harness.mjs";
import {
  answeredTurn,
  confirmationPath,
  conversation,
  created_at,
  detailPath,
  docChatFixture,
  docSocket,
  editedChatId,
  id,
  otherId,
  savedId,
} from "./doc-chat-fixture.ts";
import { reviewPlan, reviewShare } from "./doc-chat-review-fixtures.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.mjs";
import { detail, emptyQuietFollowUps, lead, workspace } from "./leads-workspace-fixture.mjs";

const { planDealId, planDealHref, planKey, planLines, planReceipt } = reviewPlan();
const { shareId, continuedChatId, shareTurn, currentShareToken, sharedPath, projectedCopy } = reviewShare();

const emailSkill = { kind: "deal", id: otherId, skill: "requirement_email" };
const approvedRecipients = ["broker-one@example.test", "broker-two@example.test", "broker-three@example.test"] as const;
const emailDraftPath = `/api/engine/doc/email-drafts/${answeredTurn.id}`;
const emailCopyIds = [
  "00000000-0000-4000-8000-000000000081",
  "00000000-0000-4000-8000-000000000082",
  "00000000-0000-4000-8000-000000000083",
];
const emailAttemptIds = [
  "00000000-0000-4000-8000-000000000084",
  "00000000-0000-4000-8000-000000000085",
  "00000000-0000-4000-8000-000000000086",
];
const filedEmailId = "00000000-0000-4000-8000-000000000087";
const emailRetryPath = `/api/engine/reply-drafts/${emailCopyIds[2]}/retry`;

function emailCopies(version: number) {
  return approvedRecipients.map((recipient, index) => ({
    recipient,
    draft_id: emailCopyIds[index],
    attempt_id: emailAttemptIds[index] ?? null,
    version,
    outcome: ["confirmed_sent", "pending", "failed"][index],
    // Eligibility alone must never turn a Pending result into a Retry.
    retry_eligible: index !== 0,
    email_activity_id: index === 0 ? filedEmailId : null,
    refusal_reason: null,
    failure_reason: index === 2 ? "Outlook was unavailable before submitting." : null,
  }));
}

function newEmailCard() {
  const copies: ReturnType<typeof emailCopies> = [];
  return {
    id: answeredTurn.id,
    conversation_id: id,
    mailbox_user_id: id,
    target_kind: "deal",
    target_id: otherId,
    recipients: ["initial@example.test"],
    cc: "partner-copy@example.test",
    subject: "Initial subject",
    body: "Initial body",
    version: 1,
    approved: false,
    copies,
  };
}

function emailTurn<T extends { recipients: string[]; subject: string; body: string }>(card: T) {
  return {
    ...answeredTurn,
    idempotency_key: id,
    context: emailSkill,
    email_draft: card,
    answer: {
      kind: "answer",
      text: "Review this draft.",
      sources: [{ ref: { kind: "deal", id: otherId }, label: "Example Deal", href: `/deals?deal=${otherId}` }],
      proposal: {
        kind: "new_email",
        recipients: card.recipients,
        subject: card.subject,
        body: card.body,
        target: { ref: { kind: "deal", id: otherId }, label: "Example Deal", href: `/deals?deal=${otherId}` },
      },
    },
  };
}

for (const width of [1440, 1280, 390]) {
  for (const theme of ["light", "dark"]) {
    test(`Reach out edits and files on the exact lead at ${width}px in ${theme}`, async (t) => {
      const name = "Dr. Example Outreach";
      const first = { ...lead(1, { doctor_name: name, owner: "joe" }), party_id: otherId };
      const second = { ...lead(2, { doctor_name: name, owner: "joe" }), party_id: editedChatId };
      const leads = [first, second];
      const chat = { ...conversation, title: "Reach out for this lead" };
      const skillTitle = `Reach out for ${name}`;
      const skill = { kind: "lead", id: first.party_id, skill: "lead_outreach" };
      const source = { ref: { kind: "lead", id: first.party_id }, label: name, href: `/leads?lead=${first.party_id}` };
      let draft = { ...newEmailCard(), target_kind: "lead", target_id: first.party_id };
      let filing: { leadId: string; subject: string; body: string } | undefined;
      const launchKeys: string[] = [];
      const checkRetry = width === 390 && theme === "dark";
      const successfulLaunches = () => launchKeys.length - (checkRetry ? 1 : 0);
      const edited = {
        recipients: [...approvedRecipients],
        subject: "Edited outreach subject",
        body: "Edited outreach body.",
      };
      const { page, origin } = await docChatFixture(
        t,
        async (request) => {
          const { pathname, searchParams } = new URL(request.url);
          if (pathname === "/api/engine/marketing/inquiries") {
            return Response.json({ inquiries: [] });
          }
          if (pathname === "/api/engine/leads") {
            const result = { ...workspace(), leads };
            const requested = searchParams.get("lead_id");
            const exact = leads.find((row) => row.id === requested || row.party_id === requested);
            if (!exact) return Response.json(result);
            const filed =
              filing?.leadId === exact.party_id
                ? [
                    {
                      id: emailAttemptIds[0],
                      kind: "email_out",
                      occurred_at: created_at,
                      summary: filing.subject,
                      detail: "Another message with the same subject.",
                    },
                    {
                      id: filedEmailId,
                      kind: "email_out",
                      occurred_at: created_at,
                      summary: filing.subject,
                      detail: filing.body,
                    },
                  ]
                : [];
            return Response.json({ ...result, detail: { ...detail(exact), id: requested, correspondence: filed } });
          }
          if (pathname === "/api/engine/home/inbox") {
            const empty = { count: 0, items: [] };
            return Response.json({
              ok: true,
              schema_version: "home-inbox.v6",
              reminders: empty,
              inbox: empty,
              waiting: empty,
            });
          }
          if (pathname === "/api/engine/quiet-follow-ups") return Response.json(emptyQuietFollowUps());
          const leadVisitMatch = /^\/api\/engine\/records\/lead\/([^/]+)\/visits$/.exec(pathname);
          if (leadVisitMatch) {
            const recordId = leadVisitMatch[1];
            return Response.json(
              request.method === "GET"
                ? {
                    record_kind: "lead",
                    record_id: recordId,
                    baseline: false,
                    last_seen_change_id: "1",
                    last_seen_at: created_at,
                    baseline_established_at: created_at,
                    snapshot_change_id: "1",
                    snapshot_receipt: `receipt-lead-${recordId}`,
                    unseen_count: 0,
                    has_more: false,
                    changed_fields: [],
                    changes: [],
                  }
                : {
                    ok: true,
                    record_kind: "lead",
                    record_id: recordId,
                    baseline_established: false,
                    last_seen_change_id: "1",
                    last_seen_at: created_at,
                    baseline_established_at: created_at,
                    acknowledged_count: 0,
                  },
            );
          }
          if (pathname.includes("/skill-sessions/")) {
            assert.equal(pathname, `/api/engine/doc/skill-sessions/lead/${first.party_id}/lead_outreach`);
            if (request.method === "POST") {
              assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
              const { idempotency_key, ...rest } = await request.json();
              assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
              assert.deepEqual(rest, {});
              launchKeys.push(idempotency_key);
              if (checkRetry && launchKeys.length === 1) {
                return Response.json({
                  skill: skill.skill,
                  title: skillTitle,
                  record: { ...source, ref: { kind: "lead", id: second.party_id } },
                  conversation_id: chat.id,
                  state: "working",
                  completed_at: null,
                });
              }
            } else {
              assert.equal(request.method, "GET");
              assert.equal(successfulLaunches(), 1);
            }
            return Response.json({
              skill: skill.skill,
              title: skillTitle,
              record: source,
              conversation_id: chat.id,
              state: "working",
              completed_at: null,
            });
          }
          if (pathname === "/api/engine/doc/conversations")
            return Response.json({ conversations: successfulLaunches() > 0 ? [chat] : [], next_before: null });
          if (pathname === detailPath) {
            assert.equal(successfulLaunches(), 1);
            const turn = emailTurn(draft);
            return Response.json({
              conversation: chat,
              turns: [
                {
                  ...turn,
                  context: skill,
                  question: chat.title,
                  answer: { ...turn.answer, sources: [source], proposal: { ...turn.answer.proposal, target: source } },
                },
              ],
            });
          }
          if (pathname === emailDraftPath) return Response.json(draft);
          if (pathname === `${emailDraftPath}/approval`) {
            assert.equal(request.method, "POST");
            assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
            assert.equal(filing, undefined);
            const { idempotency_key, version, ...values } = await request.json();
            assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
            assert.equal(version, draft.version);
            assert.deepEqual(values, { ...edited, cc: draft.cc, rewrite_id: null });
            filing = { leadId: draft.target_id, subject: edited.subject, body: edited.body };
            draft = { ...draft, ...edited, approved: true, version: 2, copies: emailCopies(2) };
            return Response.json(draft);
          }
          if (pathname === "/api/engine/doc/link") return Response.json({ status: "ready", backend: "codex" });
          if (pathname === "/api/engine/doc/shares") return Response.json({ shares: [] });
          if (pathname === "/api/engine/doc/watches") return Response.json({ items: [], choices: [] });
          if (pathname === "/api/engine/home/today")
            return Response.json({
              ok: true,
              schema_version: "home-today.v1",
              today: "2026-01-01",
              viewer: "joe",
              meetings: { state: "empty", items: [] },
            });
          return new Response(null, { status: 404 });
        },
        undefined,
        { viewport: { width, height: 900 }, hasTouch: width === 390 },
      );
      await page.route("https://fonts.googleapis.com/**", (route) =>
        route.fulfill({ contentType: "text/css", body: "" }),
      );
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(`${message.location().url}: ${message.text()}`);
      });
      page.on("response", (response) => {
        if (response.status() === 404) errors.push(response.url());
      });
      await page.addInitScript((value) => {
        localStorage.setItem(
          "doctorcre.visual-preferences",
          JSON.stringify({ theme: value, walkthroughSeen: { joe: true } }),
        );
      }, theme);
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      await page.goto(`${origin}/leads?mode=live`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(page.getByRole("button", { name, exact: true })).toHaveCount(2);
      const firstCard = page.locator(`[data-lead-id="${first.id}"]`);
      const pick = firstCard.getByRole("button", { name, exact: true });
      if ((await pick.getAttribute("aria-pressed")) !== "true") await pick.click();
      await expect(page.locator("#openLeadPage")).toHaveAttribute("href", new RegExp(`lead=${first.id}`));
      const reach = page.locator("#leadDetail").getByRole("button", { name: "Reach out" });
      await expect(reach).toBeVisible({ timeout: 2500 });
      assert.ok(await fits());
      if (width === 390) {
        const box = await reach.boundingBox();
        // Chromium can round a translated 44px target to 43.999939px.
        assert.ok(box && box.height >= 43.99 && box.width >= 43.99, `${JSON.stringify(box)}`);
      }
      await reach.click();
      if (checkRetry) {
        await expect(
          page.locator("#leadDetail").getByRole("status").filter({ hasText: "Couldn’t open Ask Doc" }),
        ).toBeVisible();
        assert.equal(new URL(page.url()).pathname, "/leads");
        await reach.click();
      }
      const companion = page.locator("#docCompanion");
      await expect(companion.getByRole("link", { name: "Open full Ask Doc" })).toHaveAttribute(
        "href",
        new RegExp(`chat=${chat.id}`),
      );
      assert.equal(new URL(page.url()).pathname, "/leads");
      await expect(companion).toContainText(skillTitle);
      await expect(page.getByRole("link", { name: `Started from ${name}` })).toHaveAttribute("href", source.href);
      if (checkRetry) assert.deepEqual(launchKeys, [launchKeys[0], launchKeys[0]]);
      const card = page.getByRole("region", { name: "Email draft" });
      const to = card.getByLabel("To", { exact: true });
      const subject = card.getByLabel("Subject", { exact: true });
      const body = card.getByLabel("Body", { exact: true });
      const approve = card.getByRole("button", { name: "Approve and send" });
      await to.fill(edited.recipients.join(", "));
      await subject.fill(edited.subject);
      await body.fill(edited.body);
      if (width === 390) {
        await animationsSettled(page);
        for (const control of [to, subject, body, approve]) {
          const box = await control.boundingBox();
          assert.ok(box && box.height >= 44 && box.width >= 44);
        }
      }
      await approve.click();
      const sent = card.getByRole("link", { name: "Confirmed sent" });
      await expect(sent).toHaveAttribute("href", `${source.href}&email=${filedEmailId}`);
      await expect(card.getByText("Pending", { exact: true })).toBeVisible();
      await expect(card.getByText("Failed", { exact: true })).toBeVisible();
      if (width === 390) {
        const box = await sent.boundingBox();
        assert.ok(box && box.height >= 44 && box.width >= 44);
      }
      assert.ok(await fits());
      await mkdir("out/test-artifacts/lead-outreach", { recursive: true });
      await page.screenshot({ path: `out/test-artifacts/lead-outreach/doc-${width}-${theme}.png` });

      await sent.click();
      const filedEntry = page.locator(`#leadDetail details[data-entry-key="${filedEmailId}"]`);
      await expect(filedEntry.getByText(edited.body)).toBeVisible();
      await expect(filedEntry.getByText("Details", { exact: true })).toBeFocused();
      await expect(page.getByText("Another message with the same subject.")).toBeHidden();
      assert.ok(await fits());
      await page.screenshot({ path: `out/test-artifacts/lead-outreach/filed-${width}-${theme}.png` });
      await page.getByRole("button", { name: "Close lead details" }).click();
      await page.locator(`[data-lead-id="${second.id}"]`).getByRole("button", { name, exact: true }).click();
      await expect(page.getByText("No captured correspondence", { exact: true })).toBeVisible();
      await expect(filedEntry).toHaveCount(0);
      assert.deepEqual(errors, []);
    });
  }
}

for (const width of [1440, 1280, 390]) {
  for (const theme of ["light", "dark"]) {
    test(`Vendor outreach reopens and files on the exact vendor at ${width}px in ${theme}`, async (t) => {
      const vendorId = "00000000-0000-4000-8000-000000000001";
      const canonicalId = "00000000-0000-4000-8000-000000000003";
      const name = "Example Equipment";
      const title = `Email to ${name}`;
      const vendorHref = `/vendors?record=${canonicalId}`;
      const detailHref = `/vendors?record=${vendorId}&mode=live`;
      const skill = { kind: "vendor", id: canonicalId, skill: "vendor_outreach" };
      const skillPath = `/api/engine/doc/skill-sessions/vendor/${canonicalId}/vendor_outreach`;
      const source = { ref: { kind: "vendor", id: canonicalId }, label: name, href: vendorHref };
      const contacts = [
        { contact_id: "00000000-0000-4000-8000-000000000061", name: "Example Ada", email: "ada@example.test" },
        { contact_id: "00000000-0000-4000-8000-000000000062", name: "Example Jo", email: "jo@example.test" },
      ] as const;
      const hold = "Example contact requested a pause.";
      let state = "idle";
      let readiness = "ready";
      let approvalHeld = false;
      let emailSaved = false;
      const newContact = width === 390 && theme === "dark";
      const chooseContact = width === 1280 && theme === "dark";
      const firstCopy = {
        draft_id: "00000000-0000-4000-8000-000000000081",
        attempt_id: "00000000-0000-4000-8000-000000000084",
        version: 2,
      };
      const outcomes = [
        {
          ...firstCopy,
          recipient: contacts[0].email,
          outcome: "failed",
          retry_eligible: true,
          email_activity_id: null,
          refusal_reason: "recipient_blocked",
          failure_reason: hold,
        },
        {
          ...firstCopy,
          draft_id: "00000000-0000-4000-8000-000000000082",
          attempt_id: "00000000-0000-4000-8000-000000000085",
          recipient: contacts[1].email,
          outcome: "confirmed_sent",
          retry_eligible: false,
          email_activity_id: filedEmailId,
          refusal_reason: null,
          failure_reason: null,
        },
      ];
      const copies: typeof outcomes = [];
      const recipients: string[] = [contacts[0].email];
      let draft = {
        ...newEmailCard(),
        copies,
        target_kind: "vendor",
        target_id: canonicalId,
        recipients,
      };
      let launches = 0;
      const sends: string[] = [];
      const commands: unknown[] = [];
      const outreach = () => ({
        state,
        readiness,
        conversation_id: launches ? id : null,
        completed_at: state === "done" ? "2026-10-01T16:30:00Z" : null,
        hold_reason: readiness === "blocked" ? hold : null,
        eligible_contacts: readiness === "ready" ? contacts : [],
      });
      const { page, origin } = await docChatFixture(
        t,
        async (request) => {
          const url = new URL(request.url);
          const path = url.pathname;
          if (path === `/api/engine/vendors/${canonicalId}/emails/${filedEmailId}`) {
            assert.deepEqual(sends, [contacts[1].email]);
            return Response.json({
              thread: [{ activity_id: filedEmailId, happened_at: created_at, body: draft.body, folded: "" }],
            });
          }
          if (path.startsWith("/api/engine/vendors")) {
            url.pathname = path.replace("/api/engine", "/api/v1/business");
            const payload = directoryFixture(url.href);
            if (path.endsWith(vendorId) || path.endsWith(canonicalId)) {
              assert.ok(payload.record && typeof payload.record === "object");
              const person = (id: string, name: string, email: string | null) => ({
                company: { id: canonicalId, name: source.label },
                contact: { id, name, email, phone: null, cell: null },
                office: null,
                research: { status: "not_researched", finding_id: null, observed_at: null, expires_on: null },
              });
              const people = [person(contacts[0].contact_id, contacts[0].name, emailSaved ? contacts[0].email : null)];
              if (chooseContact || readiness !== "no_email")
                people.push(
                  person(
                    "00000000-0000-4000-8000-000000000089",
                    "Example held contact",
                    readiness === "no_email" ? null : "held@example.test",
                  ),
                );
              Object.assign(payload.record, {
                name,
                party_id: canonicalId,
                outreach: outreach(),
                people: newContact && !emailSaved ? [] : people,
              });
            }
            return Response.json(payload);
          }
          if (path === "/api/engine/parties" && request.method === "POST") {
            assert.ok(newContact);
            const { idempotency_key, ...contact } = await request.json();
            assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
            assert.deepEqual(contact, {
              kind: "person",
              company_id: canonicalId,
              name: contacts[0].name,
              email: contacts[0].email,
            });
            emailSaved = true;
            readiness = "ready";
            return Response.json({ party_id: contacts[0].contact_id });
          }
          if (path === `/api/engine/parties/${contacts[0].contact_id}`) {
            if (request.method === "POST") {
              const { idempotency_key, email } = await request.json();
              assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
              assert.deepEqual(email, { from: null, to: contacts[0].email });
              emailSaved = true;
              readiness = "ready";
            }
            return Response.json({
              party_id: contacts[0].contact_id,
              name: contacts[0].name,
              email: emailSaved ? contacts[0].email : null,
            });
          }
          if (path === `/api/engine/parties/${canonicalId}`)
            return Response.json({ vendor: { relationship_level: 3, disposition: null } });
          if (path === skillPath) {
            if (request.method === "POST") {
              assert.equal(state, "idle");
              assert.equal(readiness, "ready");
              assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
              const { idempotency_key, ...rest } = await request.json();
              assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
              assert.deepEqual(rest, {});
              launches++;
              state = "working";
            }
            return Response.json({ skill: skill.skill, title, record: source, ...outreach() });
          }
          if (path === "/api/engine/doc/conversations")
            return Response.json({ conversations: [conversation], next_before: null });
          if (path === detailPath) {
            const turn = emailTurn(draft);
            return Response.json({
              conversation,
              turns: [
                {
                  ...turn,
                  context: skill,
                  question: title,
                  answer: { ...turn.answer, sources: [source], proposal: { ...turn.answer.proposal, target: source } },
                },
              ],
            });
          }
          if (path === emailDraftPath) return Response.json(draft);
          if (path === `${emailDraftPath}/approval`) {
            const { idempotency_key, version, recipients, subject, body } = await request.json();
            assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
            assert.equal(version, draft.version);
            commands.push({ recipients, subject, body });
            if (approvalHeld)
              return Response.json(
                { error: "draft_changed", reason: "recipient_blocked", hold_reason: hold },
                { status: 409 },
              );
            assert.deepEqual(recipients, [contacts[0].email, contacts[1].email]);
            sends.push(contacts[1].email);
            draft = {
              ...draft,
              recipients,
              subject,
              body,
              approved: true,
              version: version + 1,
              copies: outcomes,
            };
            return Response.json({
              ...draft,
              copies: draft.copies.map((copy) => ({
                ...copy,
                outcome: "pending",
                attempt_id: null,
                retry_eligible: false,
                email_activity_id: null,
                refusal_reason: null,
                failure_reason: null,
              })),
            });
          }
          return Response.json({});
        },
        undefined,
        { settings: true, viewport: { width, height: 900 }, hasTouch: width === 390 },
      );
      await page.route("https://fonts.googleapis.com/**", (route) =>
        route.fulfill({ contentType: "text/css", body: "" }),
      );
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() !== "error") return;
        if (message.location().url.endsWith(`${emailDraftPath}/approval`) && message.text().includes("409")) return;
        errors.push(message.text());
      });
      page.on("response", (response) => {
        if (response.status() === 404) errors.push(response.url());
      });
      await page.addInitScript((value) => {
        document.addEventListener("securitypolicyviolation", (event) => {
          if (event.blockedURI === "eval") console.error("Vendor outreach attempted to evaluate JavaScript");
        });
        localStorage.setItem(
          "doctorcre.visual-preferences",
          JSON.stringify({ theme: value, walkthroughSeen: { joe: true } }),
        );
      }, theme);
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      const vendor = page.locator("#recordPanel");
      const launch = vendor.getByRole("button", { name: "Draft email", exact: true });
      readiness = "no_email";
      await page.goto(origin + detailHref);
      await expect(vendor.getByText("No email on file")).toBeVisible({ timeout: 3000 });
      const addEmail = chooseContact
        ? vendor.getByText("Add email", { exact: true })
        : vendor.getByRole("button", { name: "Add email", exact: true });
      await expect(addEmail).toBeVisible();
      await expect(launch).toHaveCount(0);
      await addEmail.click();
      if (chooseContact) await vendor.getByRole("button", { name: contacts[0].name }).click();
      const editor = page.getByRole("dialog", {
        name: newContact ? "Add vendor contact" : "Add email for Example Ada",
      });
      if (newContact) await editor.getByRole("textbox", { name: "Name" }).fill(contacts[0].name);
      await editor.getByRole("textbox", { name: "Email" }).fill(contacts[0].email);
      await editor.getByRole("button", { name: newContact ? "Save contact" : "Save email" }).click();
      await expect(launch).toBeVisible();
      assert.ok(emailSaved);
      readiness = "blocked";
      await page.reload();
      await expect(vendor.getByText(hold)).toBeVisible();
      await expect(launch).toHaveCount(0);
      assert.equal(launches, 0);
      readiness = "ready";
      await page.reload();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(launch).toBeVisible();
      if (width === 390)
        await expect.poll(async () => (await launch.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      assert.ok(await fits());
      const companion = page.locator("#docCompanion");
      const fullChat = companion.getByRole("link", { name: "Open full Ask Doc" });
      const ask = vendor.getByRole("form", { name: "Ask Doc" });
      await ask.getByRole("textbox").fill("What have we worked on together?");
      await ask.getByRole("button", { name: "Ask Doc" }).click();
      await expect(companion.locator("#docQuestion")).toHaveValue(`About "${name}": What have we worked on together?`);
      assert.equal(new URL(page.url()).pathname, "/vendors");
      assert.equal(launches, 0, "a question does not start email outreach");
      await page.keyboard.press("Escape");
      await expect(companion).toBeHidden();
      await expect(ask.getByRole("textbox")).toHaveValue("What have we worked on together?");
      await launch.click();
      await expect(fullChat).toHaveAttribute("href", new RegExp(`chat=${id}`));
      assert.equal(new URL(page.url()).pathname, "/vendors");
      for (const [active, label] of [
        ["working", /Working/],
        ["idle", /^Draft email$/],
        ["needs_input", /Needs input/],
        ["done", /Done.*Oct 1, 2026/],
      ] as const) {
        state = active;
        await page.goto(origin + detailHref);
        await page.reload();
        await vendor.getByRole("link", { name: label }).click();
        await expect(fullChat).toHaveAttribute("href", new RegExp(`chat=${id}`));
        assert.equal(new URL(page.url()).pathname, "/vendors");
      }
      assert.equal(launches, 1);
      await expect(companion).toContainText(title);
      const card = page.getByRole("region", { name: "Email draft" });
      const ada = card.getByText("Example Ada", { exact: true });
      const jo = card.getByText("Example Jo", { exact: true });
      await expect(ada).toBeVisible();
      await expect(jo).toBeVisible();
      await expect(card.getByRole("checkbox")).toHaveCount(2);
      await expect(card.getByRole("textbox", { name: "To", exact: true })).toHaveCount(0);
      if (width === 390) {
        const joLabel = card.locator("label").filter({ hasText: "Example Jo" });
        await expect.poll(async () => (await joLabel.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      }
      await ada.click();
      await jo.click();
      await card.getByLabel("Subject").fill("Example edited outreach");
      await card.getByLabel("Body", { exact: true }).fill("Example vendor email filed on the exact card.");
      const approve = card.getByRole("button", { name: "Approve and send" });
      approvalHeld = true;
      await approve.click();
      await expect(card.getByRole("alert")).toHaveText(hold);
      assert.deepEqual(sends, []);
      approvalHeld = false;
      await ada.click();
      await approve.click();
      const sent = card.getByRole("link", { name: "Confirmed sent" });
      await expect(sent).toHaveAttribute("href", `${vendorHref}&email=${filedEmailId}`);
      await expect(card.getByRole("listitem").filter({ hasText: contacts[0].email }).getByText(hold)).toBeVisible();
      assert.deepEqual(commands, [
        { recipients: [contacts[1].email], subject: draft.subject, body: draft.body },
        { recipients: [contacts[0].email, contacts[1].email], subject: draft.subject, body: draft.body },
      ]);
      assert.ok(await fits());
      await sent.click();
      await expect(page).toHaveURL(new RegExp(`/vendors\\?record=${canonicalId}&email=${filedEmailId}`));
      await expect(vendor.getByRole("heading", { name: "Conversations" })).toBeVisible();
      await expect(vendor.locator(`[data-vendor-entry="${filedEmailId}"]`).getByText(draft.body)).toBeVisible();
      assert.ok(await fits());
      assert.deepEqual(errors, []);
    });
  }
}

for (const allHeld of [false, true]) {
  test(`Vendor outreach refreshes recipients after ${allHeld ? "a firm hold" : "a contact hold"} at 390px`, async (t) => {
    const skill = { kind: "vendor", id: otherId, skill: "vendor_outreach" };
    const source = {
      ref: { kind: skill.kind, id: skill.id },
      label: "Example Vendor",
      href: `/vendors?record=${skill.id}`,
    };
    const skillPath = `/api/engine/doc/skill-sessions/vendor/${skill.id}/vendor_outreach`;
    const first = { contact_id: id, name: "Example Ada", email: "ada@example.test" };
    const second = { contact_id: answeredTurn.id, name: "Example Jo", email: "jo@example.test" };
    const hold = allHeld ? "Example vendor asked us to pause." : "Example contact asked us to pause.";
    const editedSubject = "Example updated subject";
    let eligible = [first, second];
    let reads = 0;
    let refusals = 0;
    const sends: string[] = [];
    let draft = { ...newEmailCard(), target_kind: skill.kind, target_id: skill.id, recipients: [first.email] };
    const { page, origin } = await docChatFixture(t, async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath: {
          const turn = emailTurn(draft);
          return Response.json({
            conversation,
            turns: [
              {
                ...turn,
                context: skill,
                answer: { ...turn.answer, sources: [source], proposal: { ...turn.answer.proposal, target: source } },
              },
            ],
          });
        }
        case skillPath:
          assert.equal(request.method, "GET");
          reads++;
          return Response.json({
            skill: skill.skill,
            title: "Email to Example Vendor",
            record: source,
            state: "working",
            conversation_id: id,
            completed_at: null,
            readiness: eligible.length ? "ready" : "blocked",
            hold_reason: eligible.length ? null : hold,
            eligible_contacts: eligible,
          });
        case emailDraftPath:
          return Response.json(draft);
        case `${emailDraftPath}/approval`: {
          const { recipients, subject } = await request.json();
          if (recipients.includes(first.email) || allHeld) {
            refusals++;
            return Response.json(
              { error: "draft_changed", reason: "recipient_blocked", hold_reason: allHeld ? null : hold },
              { status: 409 },
            );
          }
          assert.equal(subject, editedSubject);
          sends.push(...recipients);
          draft = { ...draft, approved: true, recipients, subject };
          return Response.json(draft);
        }
        default:
          return Response.json({});
      }
    });
    await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
    const card = page.getByRole("region", { name: "Email draft" });
    const ada = card.getByRole("checkbox", { name: /Example Ada/ });
    const jo = card.getByRole("checkbox", { name: /Example Jo/ });
    const approve = card.getByRole("button", { name: "Approve and send" });
    await expect(ada).toBeChecked();
    await jo.check();
    await card.getByLabel("Subject").fill(editedSubject);
    assert.equal(reads, 1);

    eligible = allHeld ? [] : [second];
    await approve.click();
    await expect(card.getByRole("alert")).toBeVisible();
    assert.equal(refusals, 1);
    assert.deepEqual(sends, []);
    await expect(ada).toHaveCount(0);
    await expect.poll(() => reads).toBe(2);
    await expect(card.getByRole("alert")).toHaveText(hold);
    if (allHeld) {
      await expect(card.getByRole("checkbox")).toHaveCount(0);
      await expect(approve).toBeDisabled();
    } else {
      await expect(jo).toBeChecked();
      await approve.click();
      await expect(approve).toHaveCount(0);
      assert.deepEqual(sends, [second.email]);
    }
  });
}

async function planEmailFixture(
  t: TestContext,
  {
    width = 390,
    height = 844,
    theme = "light",
    outcome = "saved",
  }: { width?: number; height?: number; theme?: string; outcome?: "saved" | "existing" | "skipped" | "blocked" } = {},
) {
  const draft = newEmailCard();
  const existingDeal = { ref: { kind: "deal", id: planDealId }, href: planDealHref, label: "Example existing deal" };
  const emailLine = {
    kind: "requirement_email",
    line_id: "email",
    target: outcome === "existing" ? existingDeal : { line_id: "new-site" },
    fields: { recipients: draft.recipients, subject: draft.subject, body: draft.body },
  };
  const dateLine = { ...planLines[2], target: existingDeal };
  const turn = {
    ...answeredTurn,
    idempotency_key: planKey,
    answer: {
      ...answeredTurn.answer,
      proposal: {
        kind: "save_plan",
        lines:
          outcome === "existing"
            ? [emailLine]
            : [planLines[0], emailLine, ...(outcome === "skipped" ? [dateLine] : [])],
      },
    },
  };
  const requests: {
    confirmations: { idempotency_key: string; edits: unknown }[];
    approvals: unknown[];
    revisions: unknown[];
  } = {
    confirmations: [],
    approvals: [],
    revisions: [],
  };
  let card: typeof draft | null = null;
  let confirmation: object | null = null;
  let revision: object | null = null;
  let draftReadFailed = false;
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      const path = new URL(request.url).pathname;
      switch (path) {
        case "/api/engine/home/today":
          return Response.json({
            ok: true,
            schema_version: "home-today.v1",
            today: "2026-01-01",
            viewer: "joe",
            meetings: { state: "empty", items: [] },
          });
        case "/api/engine/doc/link":
          return Response.json({ status: "ready", backend: "codex" });
        case "/api/engine/doc/shares":
          return Response.json({ shares: [] });
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({
            conversation,
            turns: [{ ...turn, confirmation, email_draft: card }, ...(revision ? [revision] : [])],
          });
        case confirmationPath: {
          const command = await request.json();
          requests.confirmations.push(command);
          if (outcome === "saved" && requests.confirmations.length === 1) return Response.json({}, { status: 503 });
          const deal = planReceipt("new-site", "new_deal", planDealId);
          const savedEmail = planReceipt("email", "requirement_email", turn.id);
          const email = { ...savedEmail, result: { ...savedEmail.result, href: emailDraftPath } };
          confirmation = {
            kind: "save_plan",
            lines:
              outcome === "saved"
                ? [
                    {
                      ...deal,
                      result: { ...deal.result, fields: { ...planLines[0].fields, name: "Example Dental West" } },
                    },
                    email,
                  ]
                : outcome === "existing"
                  ? [email]
                  : outcome === "skipped"
                    ? [
                        { line_id: "new-site", status: "skipped" },
                        { line_id: "email", status: "skipped" },
                        planReceipt("inspection", "critical_date", savedId),
                      ]
                    : [
                        { line_id: "new-site", status: "failed", error: "deal_name_exists" },
                        { line_id: "email", status: "blocked" },
                      ],
          };
          if (outcome === "saved" || outcome === "existing") {
            const changes = command.edits.lines.find((line: { line_id: string }) => line.line_id === "email")?.edits;
            card = { ...draft, ...changes, target_id: planDealId };
          }
          return Response.json({ result: confirmation });
        }
        case emailDraftPath:
          if (outcome === "existing" && !draftReadFailed) {
            draftReadFailed = true;
            return Response.json({}, { status: 503 });
          }
          return card ? Response.json(card) : Response.json({}, { status: 404 });
        case "/api/engine/doc/turns": {
          assert.ok(card);
          const command = await request.json();
          requests.revisions.push(command);
          card = { ...card, subject: "Revised plan subject", version: card.version + 1 };
          revision = {
            ...answeredTurn,
            id: continuedChatId,
            position: 2,
            question: command.question,
            idempotency_key: command.idempotency_key,
            context: command.context,
            answer: {
              ...answeredTurn.answer,
              text: "I revised the plan draft.",
              proposal: { kind: "new_email_revision", subject: card.subject },
            },
          };
          return Response.json(
            { conversation_id: id, turn: { ...revision, state: "queued", answer: null } },
            { status: 202 },
          );
        }
        case `${emailDraftPath}/approval`: {
          assert.ok(card);
          assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
          const command = await request.json();
          requests.approvals.push(command);
          assert.equal(command.version, card.version);
          card = {
            ...card,
            body: command.body,
            version: 3,
            approved: true,
            copies: emailCopies(3),
          };
          return Response.json(card);
        }
        default:
          return Response.json({}, { status: 404 });
      }
    },
    undefined,
    { viewport: { width, height } },
  );
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const { url } = message.location();
    const error = message.text();
    if (
      url === origin + confirmationPath &&
      error.startsWith("Failed to load resource: the server responded with a status of 503")
    )
      return;
    consoleErrors.push(`${url} ${error}`);
  });
  await page.addInitScript((theme) => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
  }, theme);
  page.setDefaultTimeout(5000);
  const live = await docSocket(page);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  return { page, live, requests, consoleErrors };
}

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  for (const theme of ["light", "dark"]) {
    test(`Doc requirement email in a save plan stays separate from sending at ${width}×${height} in ${theme}`, async (t) => {
      const { page, live, requests, consoleErrors } = await planEmailFixture(t, { width, height, theme });
      const plan = page.getByRole("form", { name: "Proposed changes" });
      const row = plan
        .getByRole("listitem")
        .filter({ has: page.getByRole("checkbox", { name: "Requirement email draft" }) });
      const approvePlan = plan.getByRole("button", { name: "Confirm" });
      const recipients = approvedRecipients.join(", ");
      const subject = "Plan subject";
      const body = "Plan body\n\nSecond paragraph.";
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(plan).toBeVisible({ timeout: 2000 });
      await plan.getByLabel("Deal name").fill("Example Dental West");
      await expect(row).toContainText("Example Dental West");
      await expect(row.getByLabel("To", { exact: true })).toHaveValue("initial@example.test");
      await row.getByLabel("To", { exact: true }).fill(recipients);
      await row.getByLabel("Subject", { exact: true }).fill(subject);
      await row.getByRole("textbox", { name: "Body", exact: true }).fill(body);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.ok(await plan.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      if (width === 390) {
        for (const target of [
          row.locator("label").filter({ has: page.getByRole("checkbox", { name: "Requirement email draft" }) }),
          row.getByLabel("To", { exact: true }),
          row.getByLabel("Subject", { exact: true }),
          row.getByRole("textbox", { name: "Body", exact: true }),
          approvePlan,
        ]) {
          assert.ok(((await target.boundingBox())?.height ?? 0) >= 44);
        }
      }
      await approvePlan.click();
      await expect(plan.getByRole("button", { name: "Retry" })).toBeVisible();
      await page.reload();
      await expect(row.getByLabel("To", { exact: true })).toHaveValue(recipients);
      await plan.getByRole("button", { name: "Retry" }).click();

      const receipt = page.getByRole("list", { name: "Save results" }).getByRole("listitem").nth(1);
      await expect(receipt).toContainText("Requirement email draft saved");
      const openDeal = receipt.getByRole("link", { name: "Open deal" });
      await expect(openDeal).toHaveAttribute("href", planDealHref);
      if (width === 390) {
        const linkHeight = (await openDeal.boundingBox())?.height ?? 0;
        assert.ok(linkHeight >= 44, `Open deal target is ${linkHeight}px tall`);
      }
      assert.ok(await receipt.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await expect(receipt.getByRole("button", { name: "Undo" })).toHaveCount(0);
      assert.equal(requests.confirmations.length, 2);
      assert.deepEqual(requests.confirmations[0], requests.confirmations[1]);
      const confirmation = requests.confirmations[1];
      assert.ok(confirmation);
      assert.match(confirmation.idempotency_key, /^[a-f0-9-]{36}$/);
      assert.deepEqual(confirmation, {
        idempotency_key: confirmation.idempotency_key,
        edits: {
          lines: [
            { line_id: "new-site", edits: { name: "Example Dental West" } },
            { line_id: "email", edits: { recipients: [...approvedRecipients], subject, body } },
          ],
        },
      });
      assert.deepEqual(requests.approvals, []);
      const card = page.getByRole("region", { name: "Email draft" });
      const cardSubject = card.getByLabel("Subject", { exact: true });
      const cardBody = card.getByLabel("Body", { exact: true });
      await expect(cardSubject).toHaveValue(subject);
      await page.reload();
      await expect(cardSubject).toHaveValue(subject);
      await expect(cardBody).toHaveValue(body);
      await expect(card.getByLabel("To", { exact: true })).toHaveValue(recipients);
      await expect(card.getByRole("link", { name: "Example Dental West" })).toHaveAttribute("href", planDealHref);
      assert.ok(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));

      await card.getByRole("button", { name: "Ask Doc to revise" }).click();
      await page.getByRole("checkbox", { name: "Subject" }).check();
      await page.getByLabel("Question for Doc").fill("Change only the subject.");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(page.getByText(/^Doc is working · /)).toBeVisible();
      await live.notice();
      await expect(cardSubject).toHaveValue("Revised plan subject");
      assert.partialDeepStrictEqual(requests.revisions[0], {
        conversation_id: id,
        context: {
          kind: "deal",
          id: planDealId,
          skill: "requirement_email",
          email_revision: { draft_id: answeredTurn.id, version: 1, fields: ["subject"] },
        },
      });
      assert.deepEqual(requests.approvals, []);
      await cardBody.fill("Partner-edited body");
      await card.getByRole("button", { name: "Approve and send" }).click();
      await expect(card.getByRole("list", { name: "Send outcomes" }).getByRole("listitem")).toHaveCount(3);
      assert.partialDeepStrictEqual(requests.approvals[0], {
        version: 2,
        recipients: [...approvedRecipients],
        subject: "Revised plan subject",
        body: "Partner-edited body",
      });
      assert.deepEqual(consoleErrors, []);
    });
  }
}

test("Doc requirement email in a save plan keeps the receipt when opening the draft needs a retry", async (t) => {
  const { page, requests } = await planEmailFixture(t, { outcome: "existing" });
  const plan = page.getByRole("form", { name: "Proposed changes" });
  await expect(plan.getByRole("link", { name: "Example existing deal" })).toHaveAttribute("href", planDealHref);
  await plan.getByRole("button", { name: "Confirm" }).click();

  const receipt = page.getByRole("list", { name: "Save results" });
  await expect(receipt).toContainText("Requirement email draft saved");
  await expect(receipt.getByRole("link", { name: "Open deal" })).toHaveAttribute("href", planDealHref);
  await page.getByRole("button", { name: "Retry loading email draft" }).click();
  const card = page.getByRole("region", { name: "Email draft" });
  await expect(card.getByRole("link", { name: "Example existing deal" })).toHaveAttribute("href", planDealHref);
  await expect(card.getByLabel("Subject", { exact: true })).toHaveValue("Initial subject");
  assert.equal(requests.confirmations.length, 1);
  assert.deepEqual(requests.approvals, []);
});

for (const outcome of ["skipped", "blocked"] as const) {
  test(`Doc requirement email in a save plan is ${outcome} when its deal is missing`, async (t) => {
    const { page, requests } = await planEmailFixture(t, { outcome });
    const plan = page.getByRole("form", { name: "Proposed changes" });
    await expect(plan).toBeVisible({ timeout: 2000 });
    if (outcome === "skipped") {
      await plan.getByRole("checkbox", { name: "New deal" }).uncheck();
      await expect(plan.getByRole("checkbox", { name: "Requirement email draft" })).not.toBeChecked();
    }
    await plan.getByRole("button", { name: "Confirm" }).click();
    const receipt = page.getByRole("list", { name: "Save results" }).getByRole("listitem").nth(1);
    await expect(receipt).toHaveText(`Requirement email draft · ${outcome === "blocked" ? "Didn’t run" : "Skipped"}`);
    await expect(page.getByRole("region", { name: "Email draft" })).toHaveCount(0);
    assert.deepEqual(requests.approvals, []);
    if (outcome === "skipped") {
      assert.partialDeepStrictEqual(requests.confirmations[0], { edits: { lines: [{ line_id: "inspection" }] } });
    }
  });
}

async function docEmailFixture(
  t: TestContext,
  width: number,
  height: number,
  theme: string,
  dropBeforeCommit?: "approval" | "retry",
) {
  let card = newEmailCard();
  if (dropBeforeCommit === "retry") card = { ...card, approved: true, version: 2, copies: emailCopies(2) };
  let approvalReceipt: typeof card | undefined;
  let revision: object | undefined;
  const requests: { edits: unknown[]; approvals: unknown[]; retries: unknown[] } = {
    edits: [],
    approvals: [],
    retries: [],
  };
  let submissions = 0;
  let successors = 0;
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/api/engine/doc/conversations")
        return Response.json({ conversations: [conversation], next_before: null });
      if (path === detailPath)
        return Response.json({ conversation, turns: [emailTurn(card), ...(revision ? [revision] : [])] });
      if (path === emailDraftPath && request.method === "GET") return Response.json(card);
      if (request.method !== "POST") return Response.json({}, { status: 404 });
      assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
      const { idempotency_key, version, ...body } = await request.json();
      assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
      const conflict = () => Response.json({ error: "version_conflict", version: card.version }, { status: 409 });
      if (path === `${emailDraftPath}/edit` || path === `${emailDraftPath}/approval`) {
        const approving = path.endsWith("/approval");
        const writes = approving ? requests.approvals : requests.edits;
        const command = { idempotency_key, version, ...body };
        writes.push(command);
        if (approving && approvalReceipt) {
          assert.deepEqual(command, writes.at(-2));
          return Response.json(approvalReceipt);
        }
        if (version !== card.version) return conflict();
        assert.equal(card.approved, false);
        card = { ...card, ...body, version: version + 1 };
        if (approving) {
          submissions += card.recipients.length;
          card = { ...card, approved: true, copies: emailCopies(card.version) };
          approvalReceipt = {
            ...card,
            copies: card.copies.map((copy) => ({
              ...copy,
              outcome: "pending",
              attempt_id: null,
              retry_eligible: false,
              email_activity_id: null,
              failure_reason: null,
            })),
          };
          return Response.json(approvalReceipt);
        }
        return Response.json(card);
      }
      if (path === "/api/engine/doc/turns") {
        assert.equal(body.conversation_id, id);
        assert.equal(body.question, "Change only the subject.");
        assert.deepEqual(body.context, {
          ...emailSkill,
          email_revision: { draft_id: card.id, version: card.version, fields: ["subject"] },
        });
        assert.equal(card.approved, false);
        card = { ...card, subject: "Revised subject", version: card.version + 1 };
        revision = {
          ...answeredTurn,
          id: continuedChatId,
          position: 2,
          question: body.question,
          idempotency_key,
          context: body.context,
          answer: {
            kind: "answer",
            text: "I revised the subject.",
            sources: [],
            proposal: { kind: "new_email_revision", subject: card.subject },
          },
        };
        return Response.json(
          { conversation_id: id, turn: { ...revision, state: "queued", answer: null } },
          { status: 202 },
        );
      }
      assert.equal(path, emailRetryPath);
      assert.equal(body.previous_attempt_id, emailAttemptIds[2]);
      assert.match(body.attempt_id, /^[a-f0-9-]{36}$/);
      assert.notEqual(body.attempt_id, body.previous_attempt_id);
      const command = { idempotency_key, version, ...body };
      requests.retries.push(command);
      const last = card.copies.at(-1);
      assert.ok(last);
      if (last.outcome === "failed") {
        assert.equal(version, last.version);
        successors++;
        card = {
          ...card,
          copies: card.copies.map((copy) =>
            copy === last
              ? {
                  ...copy,
                  version: version + 1,
                  attempt_id: body.attempt_id,
                  outcome: "pending",
                  retry_eligible: false,
                }
              : copy,
          ),
        };
      } else {
        assert.deepEqual(command, requests.retries.at(-2));
      }
      return Response.json({
        draft_id: last.draft_id,
        version: version + 1,
        attempt_id: body.attempt_id,
        status: "approved",
        sha256: "a".repeat(64),
        manifest_sha256: "b".repeat(64),
      });
    },
    undefined,
    { viewport: { width, height }, hasTouch: width === 390 },
  );
  await page.addInitScript((value) => {
    localStorage.setItem(
      "doctorcre.visual-preferences",
      JSON.stringify({ theme: value, walkthroughSeen: { joe: true } }),
    );
  }, theme);
  await pausedClock(page, new Date("2026-01-02T00:00:00Z"));
  page.setDefaultTimeout(5000);
  for (const path of [`${emailDraftPath}/approval`, emailRetryPath]) {
    let loseResponse = true;
    await page.route(`**${path}`, async (route) => {
      if (loseResponse && route.request().method() === "POST") {
        loseResponse = false;
        if (dropBeforeCommit && path.endsWith(`/${dropBeforeCommit}`)) {
          const command: unknown = route.request().postDataJSON();
          (dropBeforeCommit === "approval" ? requests.approvals : requests.retries).push(command);
        } else {
          assert.ok((await route.fetch()).ok());
        }
        await route.abort();
      } else {
        await route.continue();
      }
    });
  }
  const live = await docSocket(page);
  await page.goto(`${origin}/doc-chats?id=${id}&mode=live`);
  return {
    page,
    live,
    requests,
    concurrentEdit() {
      card = { ...card, subject: "Subject saved in another tab", version: card.version + 1 };
    },
    counts: () => ({ submissions, successors }),
  };
}

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  for (const theme of ["light", "dark"]) {
    test(`Doc email edits, revises and sends exact copies at ${width}×${height} in ${theme}`, async (t) => {
      const { page, live, requests, concurrentEdit, counts } = await docEmailFixture(t, width, height, theme);
      const card = page.getByRole("region", { name: "Email draft" });
      const to = card.getByLabel("To", { exact: true });
      const subject = card.getByLabel("Subject", { exact: true });
      const body = card.getByLabel("Body", { exact: true });
      const approve = card.getByRole("button", { name: "Approve and send" });
      const revise = card.getByRole("button", { name: "Ask Doc to revise" });
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(to).toHaveValue("initial@example.test", { timeout: 3500 });
      await expect(card.getByRole("link", { name: "Example Deal" })).toHaveAttribute("href", `/deals?deal=${otherId}`);
      await to.fill(approvedRecipients.join(", "));
      await subject.fill("Partner subject");
      await body.fill("Partner body\n\nPlease keep this exact text.");
      concurrentEdit();
      await revise.click();
      await expect(card.getByRole("alert")).toContainText("draft changed");
      await expect(subject).toHaveValue("Partner subject");
      await expect(body).toHaveValue("Partner body\n\nPlease keep this exact text.");
      await expect(approve).toBeDisabled();
      assert.deepEqual(counts(), { submissions: 0, successors: 0 });
      await card.getByRole("button", { name: "Load latest draft" }).click();
      await expect(subject).toHaveValue("Partner subject");
      await revise.click();
      const composer = page.getByLabel("Question for Doc");
      await expect(composer).toBeFocused();
      await page.getByRole("checkbox", { name: "Subject" }).check();
      await composer.fill("Change only the subject.");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(page.getByText(/^Doc is working · /)).toBeVisible();
      await live.notice();
      await expect(subject).toHaveValue("Revised subject");
      await expect(to).toHaveValue(approvedRecipients.join(", "));
      await expect(body).toHaveValue("Partner body\n\nPlease keep this exact text.");
      assert.deepEqual(counts(), { submissions: 0, successors: 0 });
      assert.equal(requests.edits.length, 2);
      assert.deepEqual(requests.approvals, []);

      if (width === 390) {
        for (const control of [to, subject, body, approve, revise]) {
          assert.ok(((await control.boundingBox())?.height ?? 0) >= 44);
        }
      }
      await approve.click();
      await expect(card.getByRole("alert")).toContainText("couldn’t confirm");
      await card.getByRole("button", { name: "Check approval" }).click();
      const confirmed = card.getByRole("listitem").filter({ hasText: approvedRecipients[0] });
      const pending = card.getByRole("listitem").filter({ hasText: approvedRecipients[1] });
      const failed = card.getByRole("listitem").filter({ hasText: approvedRecipients[2] });
      await expect(confirmed.getByRole("link", { name: "Confirmed sent" })).toHaveAttribute(
        "href",
        `/deals?deal=${otherId}&tab=activity&email=${filedEmailId}`,
      );
      await expect(pending.getByText("Pending", { exact: true })).toBeVisible();
      await expect(failed.getByText("Failed", { exact: true })).toBeVisible();
      await expect(failed.getByText("Outlook was unavailable before submitting.")).toBeVisible();
      for (const [row, color] of [
        [confirmed, "--status-ok-ink"],
        [pending, "--accent-ink"],
        [failed, "--status-danger-ink"],
      ] as const) {
        const mark = row.locator("svg");
        await expect(mark).toBeVisible();
        assert.equal(
          await mark.evaluate((el, token) => {
            const sample = document.createElement("span");
            sample.style.color = `var(${token})`;
            el.parentElement?.append(sample);
            const matches = getComputedStyle(el).color === getComputedStyle(sample).color;
            sample.remove();
            return matches;
          }, color),
          true,
        );
      }
      await expect(confirmed.getByRole("button", { name: "Retry" })).toHaveCount(0);
      await expect(pending.getByRole("button", { name: "Retry" })).toHaveCount(0);
      const retry = failed.getByRole("button", { name: "Retry", exact: true });
      if (width === 390) assert.ok(((await retry.boundingBox())?.height ?? 0) >= 44);
      assert.deepEqual(counts(), { submissions: 3, successors: 0 });
      assert.deepEqual(requests.approvals[0], requests.approvals[1]);
      assert.partialDeepStrictEqual(requests.approvals[0], {
        version: 4,
        recipients: approvedRecipients,
        subject: "Revised subject",
        body: "Partner body\n\nPlease keep this exact text.",
      });
      await retry.click();
      await expect(card.getByRole("alert")).toContainText("couldn’t confirm");
      await failed.getByRole("button", { name: "Check retry" }).click();
      await expect(failed.getByText("Pending", { exact: true })).toBeVisible();
      await expect(failed.getByRole("button")).toHaveCount(0);
      await expect(confirmed.getByRole("link", { name: "Confirmed sent" })).toHaveAttribute(
        "href",
        `/deals?deal=${otherId}&tab=activity&email=${filedEmailId}`,
      );
      await expect(pending.getByText("Pending", { exact: true })).toBeVisible();
      assert.deepEqual(counts(), { submissions: 3, successors: 1 });
      assert.deepEqual(requests.retries[0], requests.retries[1]);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert.equal(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true);
    });
  }
}

test("Doc email reload restores and replays an unconfirmed approval with the partner's edits", async (t) => {
  const { page, requests, counts } = await docEmailFixture(t, 1440, 900, "light", "approval");
  const card = page.getByRole("region", { name: "Email draft" });
  const to = card.getByLabel("To", { exact: true });
  const subject = card.getByLabel("Subject", { exact: true });
  const body = card.getByLabel("Body", { exact: true });
  await to.fill(approvedRecipients.join(", "));
  await subject.fill("Partner subject");
  await body.fill("Partner body\n\nPlease keep this exact text.");
  await card.getByRole("button", { name: "Approve and send" }).click();
  await expect(card.getByRole("alert")).toContainText("couldn’t confirm");
  assert.deepEqual(counts(), { submissions: 0, successors: 0 });

  await page.reload();
  await expect(to).toHaveValue(approvedRecipients.join(", "));
  await expect(subject).toHaveValue("Partner subject");
  await expect(body).toHaveValue("Partner body\n\nPlease keep this exact text.");
  await card.getByRole("button", { name: "Check approval" }).click();
  await expect(card.getByRole("link", { name: "Confirmed sent" })).toBeVisible();
  assert.equal(requests.approvals.length, 2);
  assert.deepEqual(requests.approvals[1], requests.approvals[0]);
  assert.partialDeepStrictEqual(requests.approvals[1], {
    version: 1,
    recipients: approvedRecipients,
    subject: "Partner subject",
    body: "Partner body\n\nPlease keep this exact text.",
  });
  assert.deepEqual(counts(), { submissions: 3, successors: 0 });
});

test("Doc email clears a recovered approval after the engine refuses its revision", async (t) => {
  const { page, requests, concurrentEdit } = await docEmailFixture(t, 1440, 900, "light", "approval");
  const card = page.getByRole("region", { name: "Email draft" });
  const subject = card.getByLabel("Subject", { exact: true });
  await subject.fill("Partner subject");
  await card.getByRole("button", { name: "Approve and send" }).click();
  await expect(card.getByRole("alert")).toContainText("couldn’t confirm");
  concurrentEdit();

  await page.reload();
  await card.getByRole("button", { name: "Check approval" }).click();
  await expect(card.getByRole("alert")).toContainText("draft changed");
  await expect(subject).toHaveValue("Partner subject");
  assert.deepEqual(requests.approvals[1], requests.approvals[0]);

  await page.reload();
  await expect(subject).toHaveValue("Subject saved in another tab");
  await expect(card.getByRole("button", { name: "Approve and send" })).toBeEnabled();
  await expect(card.getByRole("button", { name: "Check approval" })).toHaveCount(0);
});

test("Doc email reload replays the exact unconfirmed per-copy retry", async (t) => {
  const { page, requests, counts } = await docEmailFixture(t, 1440, 900, "light", "retry");
  const card = page.getByRole("region", { name: "Email draft" });
  const failed = card.getByRole("listitem").filter({ hasText: approvedRecipients[2] });
  await failed.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(card.getByRole("alert")).toContainText("couldn’t confirm");
  assert.deepEqual(counts(), { submissions: 0, successors: 0 });

  await page.reload();
  await failed.getByRole("button", { name: /^(Check retry|Retry)$/ }).click();
  await expect(failed.getByText("Pending", { exact: true })).toBeVisible();
  assert.equal(requests.retries.length, 2);
  assert.deepEqual(requests.retries[1], requests.retries[0]);
  assert.deepEqual(counts(), { submissions: 0, successors: 1 });
});

test("A read-only shared Doc copy has no private email draft or send controls", async (t) => {
  const requestedDrafts: string[] = [];
  const sharedTurn = { ...shareTurn, email_draft: { ...newEmailCard(), approved: true, copies: emailCopies(2) } };
  const { page, origin } = await docChatFixture(
    t,
    (request) => {
      const { pathname } = new URL(request.url);
      if (pathname.startsWith(emailDraftPath) || pathname === emailRetryPath) requestedDrafts.push(pathname);
      if (pathname === "/api/engine/doc/conversations") return Response.json({ conversations: [], next_before: null });
      if (pathname === "/api/engine/doc/shares") return Response.json({ shares: [{ share_id: shareId, created_at }] });
      if (pathname === sharedPath) return projectedCopy(currentShareToken, [sharedTurn]);
      return Response.json({}, { status: 404 });
    },
    () => "dell",
  );
  await page.goto(`${origin}/doc-chats?mode=live&share=${shareId}`);
  const copy = page.getByRole("region", { name: "Shared conversation" });
  await expect(copy).toBeVisible();
  await expect(copy.getByText("Example email", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Email draft" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Approve and send|Ask Doc to revise|Retry/ })).toHaveCount(0);
  await expect(page.getByText(approvedRecipients[0], { exact: true })).toHaveCount(0);
  assert.deepEqual(requestedDrafts, []);
  await expect(page.getByRole("button", { name: "Attach files" })).toHaveCount(0);
});
