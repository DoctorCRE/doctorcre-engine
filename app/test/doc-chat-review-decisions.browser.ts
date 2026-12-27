import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { expect, type Locator } from "@playwright/test";
import {
  A1,
  type ConfirmDebrief,
  type DebriefResult,
  type MaterializeDebrief,
  type UndoDebrief,
} from "../../shared/doc-debrief.ts";
import { pausedClock } from "./browser-harness.ts";
import {
  answeredTurn,
  confirmationPath,
  conversation,
  created_at,
  deal,
  detailPath,
  docChatFixture,
  docSocket,
  editedChatId,
  editedTurnId,
  id,
  question,
  savedId,
} from "./doc-chat-fixture.ts";
import { reviewPlan } from "./doc-chat-review-fixtures.ts";

const draftHref = `/inbox/card/${encodeURIComponent(`reply_draft:${savedId}`)}`;

for (const scenario of ["note", "next step", "reply", "unavailable"] as const) {
  test(`Doc confirms an edited proposal for ${scenario}`, async (t) => {
    const note = { kind: "note", target: deal, text: "A proposed note" };
    const proposal =
      scenario === "next step"
        ? { kind: "next_step", target: deal, what: "A proposed step", due_on: "2026-01-02" }
        : scenario === "reply"
          ? {
              kind: "reply_draft",
              target: { ref: { kind: "email", id }, label: "Example email", href: "/inbox" },
              subject: "A proposed subject",
              body: "A proposed reply",
            }
          : note;
    const askKey = "00000000-0000-4000-8000-000000000003";
    const turn = { ...answeredTurn, idempotency_key: askKey, answer: { ...answeredTurn.answer, proposal } };
    const attempts: { idempotency_key: string; edits: unknown }[] = [];
    let result: { kind: string; id: string; href: string; existing?: boolean } | null = null;
    let saves = 0;
    const { page, origin } = await docChatFixture(t, async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({ conversation, turns: [{ ...turn, confirmation: result }] });
        case confirmationPath: {
          assert.equal(request.method, "POST");
          assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
          const command: unknown = await request.json();
          assert.ok(
            command &&
              typeof command === "object" &&
              "idempotency_key" in command &&
              typeof command.idempotency_key === "string" &&
              "edits" in command,
          );
          attempts.push({ idempotency_key: command.idempotency_key, edits: command.edits });
          if (scenario === "unavailable") return Response.json({ error: "not_found" }, { status: 404 });
          if (scenario === "next step")
            return Response.json(
              { error: "open_step_exists", next_step_id: savedId, href: deal.href },
              { status: 409 },
            );
          if (!result) {
            saves++;
            result =
              scenario === "reply"
                ? { kind: "reply_draft", id: savedId, href: draftHref, existing: false }
                : { kind: "note", id: savedId, href: deal.href };
          }
          return Response.json({ result });
        }
        default:
          return Response.json({}, { status: 404 });
      }
    });
    page.setDefaultTimeout(5000);
    await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
    const target = page.getByRole("link", { name: proposal.target.label, exact: true });
    await expect(target).toHaveAttribute("href", proposal.target.href);
    const targetBox = await target.boundingBox();
    assert.ok(targetBox && targetBox.height < 44, "an in-sentence link keeps its line height");
    const card = page.locator(".doc-chat__proposal");
    const what = { note: "Note on", "next step": "Next step on", reply: "Reply to", unavailable: "Note on" }[scenario];
    await expect(card.locator(".doc-chat__proposal-for")).toHaveText(`${what} ${proposal.target.label}`);
    const accent = await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement("i"));
      probe.style.background = "var(--accent)";
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    });
    await expect(card.getByRole("button", { name: "Confirm" })).toHaveCSS("background-color", accent);
    assert.equal(attempts.length, 0);
    const save = (name: string) => page.getByRole("button", { name, exact: true }).click();

    if (scenario === "next step") {
      await expect(card.getByText("Yours", { exact: true })).toBeVisible();
      await page.getByLabel("Next step", { exact: true }).fill("An edited step");
      await page.getByLabel("Due date").fill("");
      await save("Confirm");
      await expect(page.getByRole("link", { name: "Open existing next step" })).toHaveAttribute("href", deal.href);
      await expect(page.getByLabel("Next step", { exact: true })).toHaveValue("An edited step");
      assert.deepEqual(
        attempts.map(({ edits }) => edits),
        [{ what: "An edited step", due_on: null }],
      );
      assert.equal(saves, 0);
      return;
    }

    if (scenario === "reply") {
      await page.getByLabel("Subject").fill("An edited subject");
      await page.getByLabel("Reply", { exact: true }).fill("An edited reply");
      await page.route(`${origin}${draftHref}`, (route) => route.fulfill({ body: "Example reply review" }));
      await save("Confirm");
      await expect(page).toHaveURL(`${origin}${draftHref}`);
      assert.deepEqual(
        attempts.map(({ edits }) => edits),
        [{ subject: "An edited subject", body: "An edited reply", rewrite_id: null }],
      );
      return;
    }

    const field = page.getByLabel("Note", { exact: true });
    await field.fill("An edited note");
    await page.reload();
    await expect(field).toHaveValue("An edited note");
    if (scenario === "unavailable") {
      await save("Confirm");
      await expect(page.getByRole("alert")).toHaveText("This record is no longer available.");
      await expect(field).toHaveValue("An edited note");
      assert.equal(saves, 0);
      return;
    }

    await page.route(
      `${origin}${confirmationPath}`,
      async (route) => {
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        await route.abort();
      },
      { times: 1 },
    );
    await save("Confirm");
    await expect(page.getByRole("alert")).toHaveText("Doc couldn’t tell if this saved. Try again.");
    await expect(field).toHaveValue("An edited note");
    await expect(field).toBeDisabled();
    await expect(field).toHaveCSS(
      "color",
      await page.evaluate(() => {
        const probe = document.body.appendChild(document.createElement("i"));
        probe.style.color = "var(--fg-4)";
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      }),
    );
    assert.equal(saves, 1);
    await save("Retry save");
    const savedLine = page.locator(".doc-chat__saved");
    await expect(savedLine).toHaveText(`Saved note on ${deal.label}`);
    await expect(savedLine.locator("svg")).toBeVisible();
    await expect(card).toHaveCount(0);
    const saved = savedLine.getByRole("link", { name: deal.label, exact: true });
    await expect(saved).toHaveAttribute("href", deal.href);
    assert.equal(attempts.length, 2);
    assert.deepEqual(attempts[1], attempts[0]);
    assert.equal(saves, 1);
    const [command] = attempts;
    assert.ok(command);
    assert.notEqual(command.idempotency_key, askKey);
    assert.deepEqual(command.edits, { text: "An edited note" });
    await page.reload();
    await expect(saved).toHaveCount(1);
    await expect(field).toHaveCount(0);
  });
}

for (const existing of [true, false]) {
  test(`Doc confirms a reply and says whether it opened the saved draft (existing: ${existing})`, async (t) => {
    const proposal = {
      kind: "reply_draft",
      target: { ref: { kind: "email", id }, label: "Example email", href: "/inbox" },
      subject: "Subject",
      body: "Reply",
    };
    const turn = {
      ...answeredTurn,
      idempotency_key: "00000000-0000-4000-8000-000000000003",
      answer: { ...answeredTurn.answer, proposal },
    };
    const result = { kind: "reply_draft", id: savedId, href: draftHref, existing };
    const { page, origin } = await docChatFixture(t, async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({ conversation, turns: [turn] });
        case confirmationPath:
          return Response.json({ result });
        default:
          return Response.json({}, { status: 404 });
      }
    });
    page.setDefaultTimeout(5000);
    const chatUrl = `${origin}/doc-chats?mode=live&chat=${id}`;
    await page.route(`${origin}${draftHref}`, (route) => route.fulfill({ body: "Example reply review" }));
    await page.goto(chatUrl);
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    if (!existing) {
      await expect(page).toHaveURL(`${origin}${draftHref}`);
      return;
    }
    const saved = page.locator(".doc-chat__turns li").filter({ hasText: "Opened your saved draft." });
    await expect(saved.getByText("Opened your saved draft. Doc’s new wording wasn’t used.")).toBeVisible();
    await expect(saved.getByRole("link", { name: "Open reply review" })).toHaveAttribute("href", draftHref);
    await expect(saved.locator(".doc-chat__saved svg")).toHaveCount(0);
    await expect(page).toHaveURL(chatUrl);
  });
}

const { planDealId, planDealHref, planContact, planLines, planReceipt } = reviewPlan();
const committedContactLabel = "Sample Contact, Office Manager";
const dateUndoKey = "00000000-0000-4000-8000-000000000026";
const contactUndoKey = "00000000-0000-4000-8000-000000000027";
const noticeUndoKey = "00000000-0000-4000-8000-000000000028";
const expirationUndoKey = "00000000-0000-4000-8000-000000000029";

async function savePlanFixture(
  t: TestContext,
  {
    width,
    height,
    theme,
    partial = false,
    legacy = false,
  }: { width: number; height: number; theme: string; partial?: boolean; legacy?: boolean },
) {
  const writes: {
    idempotency_key: string;
    edits: { lines: { line_id: string; edits?: Record<string, string | null> }[] };
  }[] = [];
  const undos: { path: string; body: unknown }[] = [];
  const undone = new Set<string>();
  const lines = [
    planReceipt("new-site", "new_deal", planDealId),
    planReceipt("contact", "client_contact", planContact.ref.id, contactUndoKey),
    partial
      ? { line_id: "inspection", status: "failed", error: "target_changed" }
      : planReceipt("inspection", "critical_date", "00000000-0000-4000-8000-000000000024", dateUndoKey),
    { line_id: "rent", status: partial ? "blocked" : "skipped" },
    partial
      ? { line_id: "notice", status: "blocked" }
      : planReceipt("notice", "critical_date", "00000000-0000-4000-8000-000000000030", noticeUndoKey),
    partial
      ? { line_id: "expiration", status: "blocked" }
      : planReceipt("expiration", "critical_date", "00000000-0000-4000-8000-000000000031", expirationUndoKey),
  ];
  function result() {
    const edits = new Map(writes[0]?.edits.lines.map((line) => [line.line_id, line.edits]));
    return {
      kind: "save_plan",
      lines: lines.map((line) => {
        if (!("result" in line)) return line;
        const receipt = { ...line, ...(undone.has(line.line_id) && { undone: true }) };
        if (legacy) return receipt;
        const proposed = planLines.find((proposed) => proposed.line_id === line.line_id);
        assert.ok(proposed);
        const display =
          proposed.kind === "client_contact"
            ? { contact_label: committedContactLabel }
            : {
                fields: Object.fromEntries(
                  Object.entries({ ...proposed.fields, ...edits.get(line.line_id) }).filter(
                    ([, value]) => value !== null,
                  ),
                ),
              };
        return { ...receipt, result: { ...receipt.result, ...display } };
      }),
    };
  }
  const turn = {
    ...answeredTurn,
    idempotency_key: "00000000-0000-4000-8000-000000000003",
    answer: {
      kind: "answer",
      text: "Here are the proposed changes.",
      sources: [planContact],
      proposal: { kind: "save_plan", lines: planLines },
    },
  };
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      const path = new URL(request.url).pathname;
      switch (path) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({
            conversation,
            turns: [{ ...turn, confirmation: legacy || writes.length ? result() : null }],
          });
        case confirmationPath:
          assert.equal(request.method, "POST");
          writes.push(await request.json());
          return partial && writes.length === 1
            ? Response.json({}, { status: 503 })
            : Response.json({ result: result(), ...(partial && { replayed: true }) });
        default: {
          const match = /^\/([^/]+)\/undo$/.exec(path.slice(confirmationPath.length));
          if (!path.startsWith(confirmationPath) || !match?.[1]) return Response.json({}, { status: 404 });
          const line_id = match[1];
          assert.equal(request.method, "POST");
          undos.push({ path, body: await request.json() });
          if (partial) return Response.json({ error: "version_conflict" }, { status: 409 });
          const receipt = lines.find((line) => line.line_id === line_id);
          assert.ok(receipt && "result" in receipt);
          undone.add(line_id);
          const { id, deal_id, href } = receipt.result;
          return Response.json({ result: { kind: "save_plan_undo", line_id, id, deal_id, href } });
        }
      }
    },
    undefined,
    { viewport: { width, height } },
  );
  await page.addInitScript((theme) => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
  }, theme);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  return { page, writes, undos };
}

for (const [width, height] of [
  [390, 844],
  [1280, 640],
  [1440, 900],
] as const) {
  for (const theme of ["light", "dark"]) {
    test(`Doc save plan reloads committed labels at ${width}×${height} in ${theme}`, async (t) => {
      const { page, writes, undos } = await savePlanFixture(t, { width, height, theme });
      const editor = page.getByRole("form", { name: "Proposed changes" });
      await expect(editor).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(
        page.getByRole("list", { name: "Sources" }).getByRole("link", { name: planContact.label }),
      ).toHaveAttribute("href", planContact.href);
      await expect(editor.getByRole("link", { name: planContact.label })).toHaveAttribute("href", planContact.href);
      const lines = editor.getByRole("listitem");
      await expect(lines).toHaveCount(6);
      await expect(lines.nth(0).getByRole("checkbox", { name: "New deal" })).toBeChecked();
      await expect(lines.nth(1).getByRole("checkbox", { name: "Link client contact" })).toBeChecked();
      await expect(lines.nth(2).getByLabel("Date", { exact: true })).toHaveValue("2026-12-04");
      await expect(lines.nth(3).getByLabel("Date", { exact: true })).toHaveValue("2026-12-18");
      await expect(editor).not.toContainText(/new-site|client_contact|rent_start|00000000-/);
      assert.equal(writes.length, 0);
      assert.ok(await editor.evaluate((card) => card.scrollWidth <= card.clientWidth));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));

      await editor.getByLabel("Deal name").fill("Example Dental West");
      await editor.getByLabel("Owner").selectOption({ label: "Dell" });
      await expect(editor.getByLabel("Deal type").locator("option:checked")).toHaveText("Build-to-suit");
      await expect(editor.getByLabel("Reason").locator("option:checked")).toHaveText("Start-up");
      await editor.getByLabel("Reason").selectOption({ label: "Not set" });
      await expect(lines.nth(1)).toContainText("Example Dental West");
      await lines.nth(2).getByLabel("Date type").selectOption({ label: "LOI expiry" });
      await lines.nth(2).getByLabel("Date", { exact: true }).fill("2026-12-07");
      await lines.nth(4).getByLabel("Date", { exact: true }).fill("2027-01-15");
      await lines.nth(3).getByRole("checkbox", { name: "Critical date" }).uncheck();
      await editor.getByRole("button", { name: "Confirm" }).click();

      const results = page.getByRole("list", { name: "Save results" });
      const receipts = results.getByRole("listitem");
      await expect(receipts).toHaveCount(6);
      assert.equal(writes.length, 1);
      const key = writes[0]?.idempotency_key;
      assert.match(key ?? "", /^[0-9a-f-]{36}$/);
      assert.notEqual(key, answeredTurn.id);
      assert.deepEqual(writes, [
        {
          idempotency_key: key,
          edits: {
            lines: [
              { line_id: "new-site", edits: { name: "Example Dental West", owner: "dell", reason: null } },
              { line_id: "contact" },
              { line_id: "inspection", edits: { kind: "loi_expiry", due_on: "2026-12-07" } },
              { line_id: "notice", edits: { due_on: "2027-01-15" } },
              { line_id: "expiration" },
            ],
          },
        },
      ]);
      const undoContact = results.getByRole("button", { name: `Undo ${committedContactLabel}`, exact: true });

      async function expectCommittedDates() {
        for (const [index, label] of [
          [2, "LOI expiry on Dec 7, 2026"],
          [4, "Option notice on Jan 15, 2027"],
          [5, "Lease expiration on Jan 28, 2027"],
        ] as const) {
          const receipt = receipts.nth(index);
          await expect(receipt).toContainText(`Critical date saved · ${label}`);
          const undoName = { name: `Undo ${label}`, exact: true };
          await expect(results.getByRole("button", undoName)).toHaveCount(1);
          await expect(receipt.getByRole("button", undoName)).toHaveText("Undo");
        }
        assert.ok(await results.evaluate((list) => list.scrollWidth <= list.clientWidth));
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      }

      await expectCommittedDates();
      await expect(receipts.nth(0)).toContainText("Deal saved · Example Dental West");
      for (const index of [0, 1, 2, 4, 5]) {
        await expect(receipts.nth(index).getByRole("link", { name: "Open deal" })).toHaveAttribute(
          "href",
          planDealHref,
        );
      }
      await expect(receipts.nth(0).getByRole("button", { name: "Undo" })).toHaveCount(0);
      await expect(receipts.nth(3)).toContainText("Skipped");
      await expect(editor).toHaveCount(0);

      await page.reload();
      await expectCommittedDates();
      await expect(receipts.nth(0)).toContainText("Deal saved · Example Dental West");
      await expect(receipts.nth(1)).toContainText(`Client contact linked · ${committedContactLabel}`);
      await expect(undoContact).toHaveText("Undo");
      if (width !== 390 || theme !== "light") return;

      await undoContact.click();
      await expect(receipts.nth(1)).toContainText(`Contact link undone · ${committedContactLabel}`);
      const undoNotice = results.getByRole("button", { name: "Undo Option notice on Jan 15, 2027", exact: true });
      await undoNotice.focus();
      await page.keyboard.press("Enter");
      await expect(receipts.nth(4)).toContainText("Critical date undone · Option notice on Jan 15, 2027");
      assert.deepEqual(undos, [
        { path: `${confirmationPath}/contact/undo`, body: { idempotency_key: contactUndoKey } },
        { path: `${confirmationPath}/notice/undo`, body: { idempotency_key: noticeUndoKey } },
      ]);
      await page.reload();
      await expect(receipts.nth(1)).toContainText(`Contact link undone · ${committedContactLabel}`);
      await expect(receipts.nth(4)).toContainText("Critical date undone · Option notice on Jan 15, 2027");
      await expect(undoContact).toHaveCount(0);
      await expect(undoNotice).toHaveCount(0);
      await expect(results.getByRole("button", { name: /^Undo / })).toHaveCount(2);
    });
  }
}

test("Doc save plan reloads older receipts using proposal labels", async (t) => {
  const { page } = await savePlanFixture(t, { width: 390, height: 844, theme: "light", legacy: true });
  const results = page.getByRole("list", { name: "Save results" });
  await expect(results).toBeVisible();
  await page.reload();
  await expect(results).toContainText("Deal saved · Example Dental East");
  await expect(results).toContainText("Client contact linked · Sample Contact");
  await expect(results).toContainText("Critical date saved · Due diligence on Dec 4, 2026");
  await expect(results.getByRole("button", { name: "Undo Sample Contact", exact: true })).toBeVisible();
  await expect(results.getByRole("button", { name: "Undo Due diligence on Dec 4, 2026", exact: true })).toBeVisible();
});

test("Doc save plan identifies otherwise identical saved dates by their change number", async (t) => {
  const { page } = await savePlanFixture(t, { width: 390, height: 844, theme: "light" });
  const editor = page.getByRole("form", { name: "Proposed changes" });
  const lines = editor.getByRole("listitem");
  await lines.nth(2).getByLabel("Date type").selectOption({ label: "Option notice" });
  await lines.nth(2).getByLabel("Date", { exact: true }).fill("2027-01-14");
  await lines.nth(3).getByRole("checkbox").uncheck();
  await editor.getByRole("button", { name: "Confirm" }).click();

  const results = page.getByRole("list", { name: "Save results" });
  for (const change of [3, 5]) {
    const label = `Option notice on Jan 14, 2027 (change ${change})`;
    await expect(results.getByRole("listitem").nth(change - 1)).toContainText(`Critical date saved · ${label}`);
    await expect(results.getByRole("button", { name: `Undo ${label}`, exact: true })).toBeVisible();
  }
});

test("Doc save plan retries the same approval and shows exactly what ran and what failed", async (t) => {
  const { page, writes, undos } = await savePlanFixture(t, { width: 390, height: 844, theme: "dark", partial: true });
  await expect(page.getByRole("form", { name: "Proposed changes" })).toBeVisible();
  await page.getByLabel("Deal name").fill("Example Dental West");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByLabel("Deal name")).toBeDisabled();
  await page.getByRole("button", { name: "Retry", exact: true }).click();

  const receipts = page.getByRole("list", { name: "Save results" }).getByRole("listitem");
  await expect(receipts).toHaveCount(6);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], writes[0]);
  await expect(receipts.nth(0)).toContainText("Deal saved");
  await expect(receipts.nth(1)).toContainText("Client contact linked");
  await expect(receipts.nth(2)).toContainText("The record has changed.");
  await expect(receipts.nth(3)).toContainText("Didn’t run");
  await expect(receipts.nth(2)).not.toContainText("target_changed");
  await receipts
    .nth(1)
    .getByRole("button", { name: `Undo ${committedContactLabel}`, exact: true })
    .click();
  await expect(receipts.nth(1)).toContainText("The deal has changed. Open the deal to review it.");
  await expect(receipts.nth(1).getByRole("link", { name: "Open deal" })).toHaveAttribute("href", planDealHref);
  await expect(receipts.nth(1)).toContainText("Client contact linked");
  assert.deepEqual(undos, [{ path: `${confirmationPath}/contact/undo`, body: { idempotency_key: contactUndoKey } }]);
});

test("Doc shows a reply revision as a revision and confirms it with one saved line", async (t) => {
  const target = { ref: { kind: "reply_draft", id: savedId }, version: 7, href: draftHref, label: "Reply draft" };
  const proposal = { kind: "reply_revision", target, body: "A revised reply" };
  const turn = {
    ...answeredTurn,
    idempotency_key: "00000000-0000-4000-8000-000000000003",
    answer: { ...answeredTurn.answer, proposal },
  };
  const result = { kind: "reply_revision", id: savedId, href: draftHref, version: 8 };
  let saved = false;
  const { page, origin } = await docChatFixture(t, async (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case detailPath:
        return Response.json({ conversation, turns: [{ ...turn, confirmation: saved ? result : null }] });
      case confirmationPath:
        saved = true;
        return Response.json({ result });
      default:
        return Response.json({}, { status: 404 });
    }
  });
  page.setDefaultTimeout(5000);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const card = page.locator(".doc-chat__proposal");
  await expect(card.locator(".doc-chat__proposal-for")).toHaveText("Revision of Reply draft");
  const save = card.getByRole("button", { name: "Confirm", exact: true });
  const accent = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.background = "var(--accent)";
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  });
  await expect(save).toHaveCSS("background-color", accent);
  await page.route(`${origin}${draftHref}`, (route) => route.fulfill({ body: "Example reply review" }));
  await save.click();
  await expect(page).toHaveURL(`${origin}${draftHref}`);
  await page.goBack();
  const savedLine = page.locator(".doc-chat__saved");
  await expect(savedLine).toHaveText("Saved revision of Reply draft");
  await expect(savedLine.locator("svg")).toBeVisible();
  await expect(savedLine.getByRole("link", { name: "Reply draft", exact: true })).toHaveAttribute("href", draftHref);
  await expect(card).toHaveCount(0);
});

test("Doc identifies refused reply fields and keeps edits", async (t) => {
  const proposal = {
    kind: "reply_draft",
    target: { ref: { kind: "email", id }, label: "Example email", href: "/inbox" },
    subject: "Subject",
    body: "Reply",
  };
  const turn = {
    ...answeredTurn,
    idempotency_key: "00000000-0000-4000-8000-000000000003",
    answer: { ...answeredTurn.answer, proposal },
  };
  const { page, origin } = await docChatFixture(t, async (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case detailPath:
        return Response.json({ conversation, turns: [turn] });
      case confirmationPath:
        return Response.json(
          {
            error: "invalid_field_value",
            fields: ["body"],
            hint: "Check the named fields against the tool’s documented input.",
          },
          { status: 400 },
        );
      default:
        return Response.json({}, { status: 404 });
    }
  });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const subject = page.getByLabel("Subject");
  await expect(subject).toHaveAttribute("maxlength", "998");
  await subject.fill("Edited subject");
  const reply = page.getByLabel("Reply", { exact: true });
  await reply.fill("Edited reply");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByRole("alert")).toHaveText("Enter a reply.");
  await expect(page.getByText("Check the named fields against the tool’s documented input.")).toHaveCount(0);
  await expect(reply).toHaveValue("Edited reply");
  await expect(subject).toHaveValue("Edited subject");
});

test("Doc replaces an open reply editor with the server projection after access is refused", async (t) => {
  const target = { ref: { kind: "email", id }, label: "Example private target", href: "/inbox" };
  const turn = {
    ...answeredTurn,
    idempotency_key: id,
    answer: {
      ...answeredTurn.answer,
      text: "Example private answer.",
      sources: [target],
      proposal: { kind: "reply_draft", target, subject: "Example private subject", body: "Example private reply." },
    },
  };
  let refused = false;
  let projected = false;
  const { page, origin } = await docChatFixture(t, (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case detailPath:
        projected ||= refused;
        return Response.json({
          conversation,
          turns: [
            refused
              ? {
                  ...turn,
                  answer: { ...turn.answer, text: null, sources: [], proposal: null },
                  evidence_unavailable: "source",
                }
              : turn,
          ],
        });
      case confirmationPath:
        refused = true;
        return Response.json({ error: "not_found" }, { status: 404 });
      default:
        return Response.json({}, { status: 404 });
    }
  });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText("Example private answer.")).toBeVisible();
  await page.getByLabel("Reply", { exact: true }).fill("Example edited reply.");
  const save = page.getByRole("button", { name: "Confirm" });
  await save.click();
  await expect(save).toHaveCount(0);
  await expect(page.getByLabel("Reply", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Example private answer.")).toHaveCount(0);
  await expect(page.getByText("Example private target")).toHaveCount(0);
  await expect.poll(() => projected).toBe(true);
});

for (const [width, theme, conflict, unavailable] of [
  [390, "light"],
  [390, "dark"],
  [1440, "light"],
  [1440, "dark"],
  [390, "light", "version_conflict"],
  [1440, "dark", "draft_changed"],
  [390, "light", undefined, ["not_set_up", "Doc isn't set up on your Mac yet."]],
  [390, "dark", undefined, ["mac_off", "Doc answers when your Mac is on."]],
  [
    1440,
    "light",
    undefined,
    ["signed_out", "On the Mac that runs Doc, sign in again to the AI app Doc was set up with."],
  ],
  [1440, "dark", undefined, ["plan_limited", "Doc is paused until your model's plan resets."]],
  [390, "dark", undefined, ["legacy", "Sign in with DoctorCRE to talk to Doc."]],
  [1440, "light", undefined, ["read_failed", "Couldn't check whether Doc is ready."]],
] as const) {
  const scenario = unavailable ? ` with Doc link ${unavailable[0]}` : conflict ? ` after ${conflict}` : "";
  test(`Home reviews a Doc draft revision at ${width}px in ${theme}${scenario}`, async (t) => {
    const version = 7;
    const emailId = "00000000-0000-4000-8000-000000000005";
    const reviewKey = `reply_draft:${savedId}`;
    const email = { kind: "email", subject: "Floor plan request", body: "Can you send the east suite plan?" };
    const draft = { draft_id: savedId, version, subject: "Re: Floor plan request", body: "I will send the plan." };
    const field = width === 1440 && !conflict ? "subject" : "body";
    const proposed = field === "subject" ? "East suite plan" : "I can send the plan tomorrow.";
    const edited = field === "subject" ? "East suite floor plan" : "I can send the plan by noon tomorrow.";
    const result = { kind: "reply_revision", id: savedId, href: draftHref, version: version + 1 };
    const context = { kind: "reply_draft", id: savedId, version };
    const target = { ref: { kind: "reply_draft", id: savedId }, version, href: draftHref, label: "Reply draft" };
    let linkReads = 0;
    const { page, origin } = await docChatFixture(t, async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/link":
          linkReads++;
          return unavailable?.[0] === "read_failed"
            ? new Response(null, { status: 503 })
            : Response.json({ status: unavailable?.[0] ?? "ready" });
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [], next_before: null });
        case "/api/engine/doc/turns": {
          const ask = await request.json();
          assert.deepEqual(ask.context, context);
          assert.equal(ask.conversation_id, undefined);
          return Response.json({
            conversation_id: id,
            turn: {
              ...answeredTurn,
              question: ask.question,
              idempotency_key: ask.idempotency_key,
              context: { ...context, activity_id: emailId, mailbox_user_id: id },
              draft_review: { draft_id: savedId, version, current: "pending_same" },
              answer: {
                kind: "answer",
                text: "I made the timing more specific.",
                sources: [target],
                proposal: { kind: "reply_revision", target, [field]: proposed },
              },
            },
          });
        }
        case confirmationPath: {
          const command = await request.json();
          assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
          assert.deepEqual(command.edits, { [field]: edited, rewrite_id: null });
          if (conflict)
            return Response.json(
              { error: conflict, version: conflict === "draft_changed" ? version : version + 1 },
              { status: 409 },
            );
          Object.assign(draft, { [field]: edited, version: result.version });
          return Response.json({ result });
        }
        default:
          return new Response(null, { status: 404 });
      }
    });
    await page.setViewportSize({ width, height: 844 });
    await page.addInitScript((theme) => {
      localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
    }, theme);
    // Use the app's live hostname while keeping every request on the loopback fixture.
    const app = "https://app.doctorcre.com";
    await page.route(`${app}/**`, async (route) => {
      const response = await route.fetch({ url: route.request().url().replace(app, origin), maxRedirects: 0 });
      const legacy = unavailable?.[0] === "legacy";
      if (legacy && new URL(route.request().url()).pathname === "/auth/session") {
        const headers = response.headers();
        delete headers["x-doctorcre-partner-sign-in"];
        await route.fulfill({ response, headers });
      } else if (legacy && route.request().resourceType() === "document") {
        // A legacy sign-in page carries no engine session, so its boot reads the session above.
        const body = (await response.text()).replace(
          /<script type="application\/json" id="doctorcre-session">[^<]*<\/script>/,
          "",
        );
        await route.fulfill({ response, body });
      } else {
        await route.fulfill({ response });
      }
    });
    await page.route("**/mcp", async (route) => {
      const {
        id,
        params: { name, arguments: args },
      } = route.request().postDataJSON();
      if (!["read-engine-home-card", "read-engine-home-draft"].includes(name))
        return route.fulfill({ json: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "{}" }] } } });
      const payload =
        name === "read-engine-home-card"
          ? {
              item_id: reviewKey,
              source_type: "email_proposal",
              source_id: savedId,
              reply_draft_id: savedId,
              reply_draft_status: "pending",
              source_version: String(draft.version),
              source_state: "needs_attention",
              title: "Reply about the floor plan",
              base_version: `${draft.version}:0:inbox`,
              activity_at: created_at,
              section: "inbox",
              disposition: "inbox",
              unseen: false,
              snoozed_until: null,
              hold_until: null,
              kind_label: "Reply draft",
              context_label: null,
              due_on: null,
              open_url: null,
              deal_id: null,
              action_id: null,
              action_version: null,
              completed_at: null,
              waiting_version: 0,
              waiting_on: null,
              merged_source_ids: [],
            }
          : {
              managed_sender: { state: "ready", sender: "reply@example.test" },
              ...draft,
              status: "pending",
              to: "sender@example.test",
              cc: "partner@example.test",
              attachments: [],
              source_activity: email,
              thread: [{ ...email, activity_id: emailId, happened_at: created_at, sender_name: "Maya Example" }],
            };
      assert.equal(
        name === "read-engine-home-card" ? args.item_id : args.id,
        name === "read-engine-home-card" ? reviewKey : savedId,
      );
      await route.fulfill({
        json: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } },
      });
    });
    const fits = async () => {
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    };
    await page.goto(app + draftHref);
    await expect(page.getByText(email.body, { exact: true })).toBeVisible();
    await expect(page.getByText(draft.body, { exact: true })).toBeVisible();
    await fits();
    const talk = page.getByRole("link", { name: "Talk to Doc about this draft", exact: true });
    if (unavailable) {
      await expect(talk).toHaveCount(0);
      await expect.poll(() => linkReads).toBe(unavailable[0] === "legacy" ? 0 : 1);
      await expect(page.getByText(unavailable[1], { exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Talk to Doc about this draft" })).toHaveCount(0);
      await fits();
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      await expect(page.getByRole("textbox", { name: "Subject", exact: true })).toBeEditable();
      return;
    }
    await talk.click({ timeout: 3000 });
    await expect(page.getByRole("link", { name: "Open reply review" })).toHaveAttribute("href", draftHref);
    await page.getByLabel("Question for Doc").fill("Can you clarify when I'll send the floor plan?");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const revision = page.getByRole("textbox", { name: field === "subject" ? "Subject" : "Reply", exact: true });
    await expect(revision).toHaveValue(proposed);
    await expect(page.locator("#docCompanion").getByRole("button", { name: "Send reply", exact: true })).toHaveCount(0);
    await fits();
    await revision.fill(edited);
    const save = page.getByRole("button", { name: "Confirm", exact: true });
    if (conflict) {
      await save.click();
      const alert = page.getByRole("alert");
      await expect(alert).toContainText(
        conflict === "version_conflict" ? "This draft has a newer revision." : "This draft is no longer pending.",
      );
      await expect(alert.getByRole("link", { name: "Open fresh review" })).toHaveAttribute("href", draftHref);
      await expect(revision).toHaveValue(edited);
      await expect(save).toBeDisabled();
      return;
    }
    await Promise.all([page.waitForEvent("load"), save.click()]);
    await expect(page).toHaveURL(app + draftHref);
    await expect(page.locator("#docCompanion")).toBeHidden();
    const card = page.getByRole("region", { name: "Details for Reply about the floor plan" });
    await expect(card.getByText(edited, { exact: true })).toBeVisible();
    await expect(card.getByText(draft[field === "subject" ? "body" : "subject"], { exact: true })).toBeVisible();
    await expect(card.getByRole("button", { name: "Send reply", exact: true })).toBeVisible();
    await fits();
  });
}

for (const current of ["changed", "gone", "pending_same"] as const) {
  test(`A second Doc tab opens a failed draft turn with current status ${current}`, async (t) => {
    const version = 7;
    let draftStatus: "changed" | "gone" | "pending_same" = "pending_same";
    const { page, origin } = await docChatFixture(t, (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({
            conversation,
            turns: [
              {
                ...answeredTurn,
                idempotency_key: id,
                state: "failed",
                answer: null,
                context: { kind: "reply_draft", id: savedId, version, activity_id: id, mailbox_user_id: id },
                draft_review: { draft_id: savedId, version, current: draftStatus },
              },
            ],
          });
        default:
          return new Response(null, { status: 404 });
      }
    });
    const chatUrl = `${origin}/doc-chats?mode=live&chat=${id}`;
    await page.goto(chatUrl);
    await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();

    draftStatus = current;
    const secondTab = await page.context().newPage();
    await secondTab.goto(chatUrl);
    const chat = secondTab.getByRole("region", { name: "Conversation" });
    await expect(chat.getByText(question, { exact: true })).toBeVisible();
    const retry = chat.getByRole("button", { name: "Retry", exact: true });
    const freshReview = secondTab.getByRole("link", { name: "Open fresh review" });
    if (current === "pending_same") {
      await expect(retry).toBeVisible();
      await expect(freshReview).toHaveCount(0);
    } else {
      await expect(retry).toHaveCount(0);
      await expect(freshReview).toHaveAttribute("href", draftHref);
    }
  });
}

for (const [position, conflict, current, message] of [
  [1, "version_conflict", "changed", "This draft has a newer revision."],
  [2, "draft_changed", "gone", "This draft is no longer pending."],
] as const) {
  test(`Doc retries draft question ${position} with its original context and keeps a new unsent question`, async (t) => {
    const version = 7;
    const context = { kind: "reply_draft", id: savedId, version };
    let draftStatus: "pending_same" | typeof current = "pending_same";
    const turn = {
      ...answeredTurn,
      position,
      idempotency_key: "00000000-0000-4000-8000-000000000003",
      state: "failed",
      answer: null,
      context: { ...context, activity_id: id, mailbox_user_id: id },
    };
    const { page, origin } = await docChatFixture(t, async (request) => {
      const url = new URL(request.url);
      const path = url.pathname;
      if (path === "/api/engine/doc/conversations") {
        if (url.searchParams.has("before"))
          return Response.json({
            conversations: [{ ...conversation, id: turn.id, title: "An older example chat" }],
            next_before: null,
          });
        return Response.json({ conversations: [conversation], next_before: id });
      }
      if (path === detailPath)
        return Response.json({
          conversation,
          turns: [{ ...turn, draft_review: { draft_id: savedId, version, current: draftStatus } }],
        });
      assert.equal(path, "/api/engine/doc/turns");
      assert.deepEqual(await request.json(), {
        question,
        idempotency_key: turn.idempotency_key,
        ...(position === 1 ? { context } : { conversation_id: id }),
      });
      draftStatus = current;
      return Response.json(
        { error: conflict, version: current === "changed" ? version + 1 : version },
        { status: 409 },
      );
    });
    await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
    const composer = page.getByLabel("Question for Doc");
    await composer.fill("One more thing to ask");
    const retry = page.getByRole("button", { name: "Retry", exact: true });
    await retry.click();
    await expect(page.locator("#main").getByRole("status")).toHaveText(message);
    await expect(page.getByRole("link", { name: "Open fresh review" })).toHaveAttribute("href", draftHref);
    await expect(composer).toHaveValue("One more thing to ask");
    await expect(retry).toHaveCount(0);
    await page.getByRole("button", { name: "Recent chats", exact: true }).click();
    await page.getByRole("button", { name: "Older chats" }).click();
    await expect(page.getByRole("link", { name: "An older example chat" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("link", { name: "Open fresh review" })).toBeVisible({ timeout: 3000 });
    await expect(retry).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("link", { name: "Open fresh review" })).toHaveAttribute("href", draftHref);
    await expect(retry).toHaveCount(0);
    await expect(composer).toHaveValue("One more thing to ask");
  });
}

const opinionId = "00000000-0000-4000-8000-000000000071";
const firstModel = { provider: "claude", model: "example-first", effort: "medium" };
const secondModel = { provider: "codex", model: "example-second", effort: "high" };
const otherModel = { provider: "claude", model: "other-claude", effort: null };
const firstEvidence = {
  ref: { kind: "deal", id: "00000000-0000-4000-8000-000000000072" },
  label: "First example deal",
  href: "/deals/00000000-0000-4000-8000-000000000072",
};
const secondEvidence = {
  ref: { kind: "deal", id: "00000000-0000-4000-8000-000000000073" },
  label: "Second example deal",
  href: "/deals/00000000-0000-4000-8000-000000000073",
};

async function secondOpinionFixture(
  t: TestContext,
  {
    width = 390,
    height = 844,
    theme = "light",
    fails = false,
    scenario,
  }: {
    width?: number;
    height?: number;
    theme?: string;
    fails?: boolean;
    scenario?: "fork" | "reload" | "refusal";
  },
) {
  let alternativeReady = fails || scenario === "fork" || scenario === "reload";
  let key: string | undefined;
  let showSavedOpinion = scenario !== "reload";
  let outcome: "queued" | "failed" | "answered" = "queued";
  const requests: { idempotency_key: string; model: object }[] = [];
  const first = {
    ...answeredTurn,
    idempotency_key: id,
    answered_by: "claude",
    answered_model: firstModel,
    answer: { ...answeredTurn.answer, sources: [firstEvidence] },
  };
  const revised = {
    ...first,
    id: editedTurnId,
    idempotency_key: editedTurnId,
    position: 2,
    question: "Revised example question",
  };
  const fork = { ...conversation, id: editedChatId, title: revised.question };
  const opinionPath = `/api/engine/doc/turns/${first.id}/second-opinion`;
  function opinion() {
    return {
      ...answeredTurn,
      id: opinionId,
      position: 2,
      idempotency_key: key,
      second_opinion_of: first.id,
      state: outcome,
      failure_reason: outcome === "failed" ? "The second model could not finish." : null,
      answered_model: outcome === "answered" ? secondModel : null,
      answered_by: outcome === "answered" ? "codex" : null,
      answer:
        outcome === "answered"
          ? {
              ...answeredTurn.answer,
              text: "The second model found a different example deal.",
              sources: [secondEvidence],
              proposal: {
                kind: "preference",
                key: "draft_length",
                label: "Draft length",
                value: "brief",
                value_label: "Brief",
                scope: "personal",
              },
            }
          : null,
    };
  }
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({
            conversation,
            turns: key && showSavedOpinion ? [first, opinion()] : [first],
          });
        case `/api/engine/doc/conversations/${editedChatId}`:
          return Response.json({
            conversation: fork,
            turns: [first, revised],
            forked_from: { conversation_id: id, turn_id: opinionId, revised_turn_id: revised.id },
          });
        case "/api/engine/doc/link":
          return Response.json({
            status: fails ? "signed_out" : "ready",
            choice: { first: fails ? { provider: "gemini", model: null, effort: null } : firstModel, second: null },
            providers: [
              {
                provider: "claude",
                readiness: "ready",
                models: [
                  { id: firstModel.model, label: "First example model", efforts: ["medium"] },
                  ...(alternativeReady ? [{ id: otherModel.model, label: "Other Claude model", efforts: [] }] : []),
                ],
              },
              {
                provider: "codex",
                readiness: alternativeReady ? "ready" : "signed_out",
                models: [{ id: secondModel.model, label: "Second example model", efforts: ["high"] }],
              },
              { provider: "grok", readiness: "ready", models: [] },
              { provider: "gemini", readiness: fails ? "signed_out" : "plan_limited", models: [] },
            ],
          });
        case opinionPath: {
          assert.equal(request.method, "POST");
          assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
          const body = await request.json();
          requests.push(body);
          if (scenario === "reload" && outcome === "failed" && body.idempotency_key !== key) {
            key = body.idempotency_key;
            outcome = "queued";
          }
          key ??= body.idempotency_key;
          if (scenario === "refusal" || (scenario === "reload" && body.model.model === otherModel.model))
            return Response.json(
              {
                error: "invalid_field_value",
                fields: scenario === "refusal" && requests.length === 1 ? ["proposal"] : ["model"],
                hint: "Check the named fields against the tool's documented input.",
              },
              { status: 422 },
            );
          if (!scenario && !fails && requests.length === 1)
            return Response.json({ error: "unavailable" }, { status: 503 });
          showSavedOpinion ||= requests.length > 1;
          return Response.json({ conversation_id: id, turn: opinion() }, { status: 202 });
        }
        default:
          return new Response(null, { status: 404 });
      }
    },
    undefined,
    { viewport: { width, height } },
  );
  await page.addInitScript((theme) => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
  }, theme);
  if (scenario === "reload") {
    await page.route(`**${opinionPath}`, async (route) => {
      if (requests.length > 0) return route.continue();
      await route.fetch();
      await route.abort();
    });
  }
  await pausedClock(page, new Date(created_at));
  const live = await docSocket(page);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${scenario === "fork" ? fork.id : id}`);
  return {
    page,
    live,
    requests,
    first,
    revised,
    ready: () => {
      alternativeReady = true;
    },
    finish: () => {
      outcome = fails || scenario === "reload" ? "failed" : "answered";
    },
  };
}

async function chooseSecondOpinion(action: Locator, choice: typeof secondModel | typeof otherModel = secondModel) {
  await action.click();
  const picker = action.page().getByRole("dialog", { name: "Get a second opinion" });
  await picker.getByLabel("Provider", { exact: true }).selectOption(choice.provider);
  await picker.getByLabel("Model", { exact: true }).selectOption(choice.model);
  if (choice.effort) await picker.getByLabel("Effort", { exact: true }).selectOption(choice.effort);
  await picker.getByRole("button", { name: "Ask for a second opinion" }).click();
  return picker;
}

test("Doc second opinion stays within the active fork", async (t) => {
  const { page, first, revised, requests } = await secondOpinionFixture(t, { scenario: "fork" });
  const turn = (question: string) => page.locator(".doc-chat__turns > li").filter({ hasText: question });
  const action = { name: "Get a second opinion", exact: true };
  await expect(turn(revised.question).getByRole("button", action)).toBeEnabled();
  await expect(turn(first.question)).toBeVisible();
  await expect(turn(first.question).getByRole("button", action)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Open previous version" })).toHaveAttribute("href", /chat=.*0001$/);
  assert.deepEqual(requests, []);
});

test("Doc second opinion reuses the exact key after a lost response and reload", async (t) => {
  const { page, requests, finish } = await secondOpinionFixture(t, { scenario: "reload" });
  const action = page.getByRole("button", { name: "Get a second opinion", exact: true });
  const picker = await chooseSecondOpinion(action);
  await expect(picker.getByRole("alert")).toContainText("Try again");
  assert.equal(requests.length, 1);

  await page.reload();
  await chooseSecondOpinion(action);
  await expect(picker).toHaveCount(0);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1], requests[0]);

  finish();
  await page.reload();
  await expect(page.getByText("The second model could not finish.")).toBeVisible();
  await chooseSecondOpinion(action);
  await expect(picker).toHaveCount(0);
  assert.equal(requests.length, 3);
  assert.notEqual(requests[2]?.idempotency_key, requests[0]?.idempotency_key);
});

test("Doc second opinion reuses the exact key after another model is refused across reloads", async (t) => {
  const { page, requests } = await secondOpinionFixture(t, { scenario: "reload" });
  const action = page.getByRole("button", { name: "Get a second opinion", exact: true });
  const picker = await chooseSecondOpinion(action);
  await expect(picker.getByRole("alert")).toContainText("Try again");
  const [original] = requests;
  assert.ok(original);
  assert.deepEqual(original.model, secondModel);

  await page.reload();
  await chooseSecondOpinion(action, otherModel);
  await expect(picker.getByRole("alert")).toHaveText(
    "That model is no longer available for a second opinion. Choose another model.",
  );
  assert.deepEqual(requests[1]?.model, otherModel);

  await page.reload();
  await chooseSecondOpinion(action);
  await expect(picker).toHaveCount(0);
  assert.equal(requests.length, 3);
  assert.equal(requests[2]?.idempotency_key, original.idempotency_key);
});

test("Doc second opinion explains disabled choices and distinguishes 422 refusals", async (t) => {
  const { page, ready } = await secondOpinionFixture(t, { scenario: "refusal" });
  const action = page.getByRole("button", { name: "Get a second opinion", exact: true });
  await expect(action).toBeDisabled();
  await expect(page.getByText("No other model is ready for a second opinion.", { exact: true })).toBeVisible();
  await expect(action).toHaveAccessibleDescription(/No other model is ready for a second opinion\./);

  ready();
  await page.reload();
  const picker = await chooseSecondOpinion(action);
  await expect(picker.getByRole("alert")).toHaveText("Second opinions can’t propose changes or take actions.");
  await picker.getByRole("button", { name: "Ask for a second opinion" }).click();
  await expect(picker.getByRole("alert")).toHaveText(
    "That model is no longer available for a second opinion. Choose another model.",
  );
});

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  for (const theme of ["light", "dark"]) {
    for (const fails of [false, true]) {
      test(`Doc second opinion ${fails ? "failure" : "replay and sources"} at ${width}px in ${theme}`, async (t) => {
        const { page, live, requests, first, ready, finish } = await secondOpinionFixture(t, {
          width,
          height,
          theme,
          fails,
        });
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        const action = page.getByRole("button", { name: "Get a second opinion", exact: true });
        if (!fails) {
          await expect(page.getByRole("button", { name: "Choose Doc model" })).toHaveText("First example model");
          await expect(action).toBeDisabled();
          assert.deepEqual(requests, []);
          ready();
          await page.reload();
        }
        await expect(action).toBeEnabled();
        await action.click();
        const picker = page.getByRole("dialog", { name: "Get a second opinion" });
        const provider = picker.getByLabel("Provider", { exact: true });
        const send = picker.getByRole("button", { name: "Ask for a second opinion" });
        await expect(picker).toBeInViewport();
        if (width === 390) assert.ok(((await send.boundingBox())?.height ?? 0) >= 44);
        await expect(send).toBeDisabled();
        await expect(provider.locator("option")).toHaveText(["Choose a provider", "Claude Code", "Codex"]);
        await provider.selectOption("claude");
        const model = picker.getByLabel("Model", { exact: true });
        await expect(model.locator("option")).toHaveText(["Choose a model", "Other Claude model"]);
        await expect(send).toBeDisabled();
        await provider.selectOption("codex");
        await model.selectOption(secondModel.model);
        await picker.getByLabel("Effort", { exact: true }).selectOption(secondModel.effort);
        await send.click();
        if (!fails) {
          await expect(picker.getByRole("alert")).toContainText("Try again");
          await send.click();
        }
        await expect(picker).toHaveCount(0);
        const result = page.getByRole("link", { name: "Second opinion", exact: true });
        await expect(result).toHaveAttribute("href", `#doc-question-${first.id}`);
        assert.equal(requests.length, fails ? 1 : 2);
        const submitted = requests[0];
        assert.ok(submitted);
        assert.match(submitted.idempotency_key, /^[0-9a-f-]{36}$/);
        assert.deepEqual(submitted.model, secondModel);
        if (!fails) assert.deepEqual(requests[1], submitted);
        finish();
        await live.notice();
        const turns = page
          .getByRole("region", { name: "Conversation" })
          .getByRole("listitem")
          .filter({
            has: page.getByRole("link", { name: "Second opinion", exact: true }),
          });
        const firstAnswer = page.getByText(first.answer.text, { exact: true });
        const firstCredit = page.getByText("Answered by Claude Code · example-first", { exact: true });
        const firstLink = page.getByRole("link", { name: firstEvidence.label, exact: true });
        for (const reload of [false, true]) {
          if (reload) await page.reload();
          await expect(firstAnswer).toBeVisible();
          await expect(firstCredit).toHaveCount(fails ? 0 : 1);
          await expect(firstLink).toHaveAttribute("href", firstEvidence.href);
          await expect(turns.getByRole("link", { name: firstEvidence.label, exact: true })).toHaveCount(0);
          if (fails) {
            await expect(turns.getByText("The second model could not finish.")).toBeVisible();
            await expect(turns.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
          } else {
            await expect(turns.getByText("The second model found a different example deal.")).toBeVisible();
            await expect(turns.getByText("Answered by Codex · example-second", { exact: true })).toBeVisible();
            await expect(turns.getByRole("link", { name: secondEvidence.label, exact: true })).toHaveAttribute(
              "href",
              secondEvidence.href,
            );
            await expect(turns.getByRole("button", { name: /save|allow|approve/i })).toHaveCount(0);
          }
          await expect(page.locator(".doc-chat__question").filter({ hasText: question })).toHaveCount(1);
        }
      });
    }
  }
}

test("Ask Doc shows the exact preference and scope before confirmation", async (t) => {
  const proposal = {
    kind: "preference",
    key: "draft_length",
    label: "Draft length",
    scope: "personal",
    value: "short",
    value_label: "Short",
  };
  const turn = {
    ...answeredTurn,
    idempotency_key: "00000000-0000-4000-8000-000000000003",
    answer: { kind: "answer", text: "Confirm to change your Doc preference.", sources: [], proposal },
  };
  const writes: { idempotency_key: string; edits: unknown }[] = [];
  const result = { kind: "preference" };
  const { page, origin } = await docChatFixture(t, async (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case `/api/engine/doc/conversations/${id}`:
        return Response.json({ conversation, turns: [{ ...turn, confirmation: writes.length > 1 ? result : null }] });
      case confirmationPath:
        writes.push(await request.json());
        return writes.length === 1 ? Response.json({}, { status: 503 }) : Response.json({ result });
      default:
        return Response.json({}, { status: 404 });
    }
  });

  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText("Draft length · Short · Personal")).toBeVisible();
  assert.equal(writes.length, 0);
  await page.getByRole("button", { name: "Confirm" }).click();
  await page.getByRole("button", { name: "Retry save" }).click();
  await expect(page.getByText("Saved preference · Draft length · Short · Personal")).toBeVisible();
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0], writes[1]);
  assert.deepEqual(writes[0]?.edits, {});
  await page.reload();
  await expect(page.getByText("Saved preference · Draft length · Short · Personal")).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm" })).toHaveCount(0);
});

test("Settings saves the shared format and resets it to the named default", async (t) => {
  const options = [
    { value: "side_by_side_table", label: "Side-by-side table" },
    { value: "one_section_per_deal", label: "One section per deal" },
  ];
  type Write = { key: string; value: string | null; idempotency_key: string };
  const writes: Write[] = [];
  let saved: string | null = null;
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      if (new URL(request.url).pathname !== "/api/engine/doc/preferences") return Response.json({}, { status: 404 });
      if (request.method === "POST") {
        assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
        const body: Write = await request.json();
        writes.push(body);
        saved = body.value;
        if (writes.length === 1) return Response.json({}, { status: 503 });
        return Response.json({ ok: true });
      }
      return Response.json({
        preferences: [
          {
            key: "deal_comparison_format",
            label: "Deal comparison format",
            scope: "team",
            value: saved ?? "side_by_side_table",
            default_value: "side_by_side_table",
            options,
            saved: saved !== null,
          },
          {
            key: "draft_length",
            label: "Draft length",
            scope: "personal",
            value: "standard",
            default_value: "standard",
            saved: false,
            options: [
              { value: "standard", label: "Standard" },
              { value: "short", label: "Short" },
              { value: "detailed", label: "Detailed" },
            ],
          },
        ],
      });
    },
    undefined,
    { settings: true },
  );

  await page.goto(`${origin}/settings?mode=live`);
  const section = page.getByRole("region", { name: "Doc preferences" });
  const format = section.getByRole("combobox", { name: "Deal comparison format" });
  const length = section.getByRole("combobox", { name: "Draft length" });
  const save = section.getByRole("button", { name: "Save deal comparison format" });
  await expect(format).toHaveValue("side_by_side_table");
  await expect(length).toHaveValue("standard");
  await expect(length.locator("option")).toHaveText(["Standard", "Short", "Detailed"]);
  await format.selectOption("one_section_per_deal");
  assert.equal(writes.length, 0);
  await save.click();
  await expect(section.getByRole("status")).toHaveText("Couldn’t save the preference. Try again.");
  await save.click();
  await expect(section.getByRole("status")).toHaveText("Preference saved.");
  assert.deepEqual(writes[0], writes[1]);
  await page.reload();
  await expect(format).toHaveValue("one_section_per_deal");
  await section.getByRole("button", { name: "Reset deal comparison format" }).click();
  await expect(format).toHaveValue("side_by_side_table");
  await expect(section.getByRole("status")).toHaveText("Default restored.");
  await expect(length).toHaveValue("standard");
  assert.deepEqual(
    writes.map(({ key, value }) => [key, value]),
    [
      ["deal_comparison_format", "one_section_per_deal"],
      ["deal_comparison_format", "one_section_per_deal"],
      ["deal_comparison_format", null],
    ],
  );
});

const approval = {
  id: "00000000-0000-4000-8000-000000000013",
  capability: "file_write",
  target: "/fixture/marker.txt",
  limits: "Later writes may replace the contents of this exact file.",
  file_write: { byte_count: 12, sha256: "a".repeat(64), text: "DOC-TRACE-OK" },
};

test("Ask Doc offers an exact binary approval download and withholds approval without it", async (t) => {
  const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff]);
  let exactPreview = true;
  const binaryApproval = {
    ...approval,
    target: "/fixture/marker.docx",
    file_write: {
      byte_count: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      base64: bytes.toString("base64"),
    },
  };
  const { page, origin } = await docChatFixture(t, (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case detailPath:
        return Response.json({
          conversation,
          turns: [
            {
              ...answeredTurn,
              idempotency_key: answeredTurn.id,
              state: "working",
              answer: null,
              approval: exactPreview ? binaryApproval : { ...binaryApproval, file_write: undefined },
            },
          ],
        });
      default:
        return Response.json({}, { status: 404 });
    }
  });

  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const card = page.getByRole("region", { name: "Approve Doc action" });
  const downloadLink = card.getByRole("link", { name: "Download exact file" });
  const [download] = await Promise.all([page.waitForEvent("download"), downloadLink.click()]);
  assert.equal(download.suggestedFilename(), "marker.docx");
  assert.deepEqual(await readFile(await download.path()), bytes);
  await expect(card.getByRole("button", { name: "Approve" })).toBeEnabled();

  exactPreview = false;
  await page.reload();
  await expect(card.getByRole("button", { name: "Approve" })).toBeDisabled();
  await expect(card.getByRole("status")).toHaveText("The exact file preview is unavailable.");
  await expect(card.getByRole("button", { name: "Deny" })).toBeEnabled();
  await expect(downloadLink).toHaveCount(0);
});

test("Ask Doc shows a live action scope and keeps an approval decision over stale reads", async (t) => {
  const writes: unknown[] = [];
  let approvalRequested = false;
  let holdReads = false;
  let heldReads = 0;
  const staleRead = Promise.withResolvers<void>();
  const freshRead = Promise.withResolvers<void>();
  t.after(() => {
    staleRead.resolve();
    freshRead.resolve();
  });
  const { page, origin } = await docChatFixture(t, async (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case detailPath: {
        const pendingApproval = approvalRequested && writes.length < 2 ? approval : null;
        if (holdReads) {
          heldReads++;
          await (heldReads === 1 ? staleRead.promise : freshRead.promise);
        }
        return Response.json({
          conversation,
          turns: [
            {
              ...answeredTurn,
              idempotency_key: "00000000-0000-4000-8000-000000000003",
              state: "working",
              answer: null,
              approval: pendingApproval,
            },
          ],
        });
      }
      case `/api/engine/doc/approvals/${approval.id}/decision`:
        assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
        writes.push(await request.json());
        return writes.length === 1
          ? Response.json({}, { status: 503 })
          : Response.json({ result: { id: approval.id, decision: "approve" } });
      default:
        return Response.json({}, { status: 404 });
    }
  });

  await pausedClock(page, new Date(created_at));
  const live = await docSocket(page);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText(/^Doc is working · /)).toBeVisible();
  const card = page.getByRole("region", { name: "Approve Doc action" });
  await expect(card).toHaveCount(0);
  approvalRequested = true;
  await live.notice();
  await expect(card.getByText("File write")).toBeVisible();
  await expect(card.getByText(approval.target)).toBeVisible();
  await expect(card.getByText(approval.limits)).toBeVisible();
  await expect(card.getByText("Write 12 bytes now.")).toBeVisible();
  await expect(card.getByText("DOC-TRACE-OK", { exact: true })).toBeVisible();
  assert.equal(writes.length, 0);
  await card.getByRole("button", { name: "Approve" }).click();
  const retry = card.getByRole("button", { name: "Retry approval" });
  await expect(retry).toBeEnabled();
  holdReads = true;
  await live.notice();
  await expect.poll(() => heldReads).toBe(1);
  await retry.click();
  await expect(card).toHaveCount(0);
  staleRead.resolve();
  await expect.poll(() => heldReads).toBe(2);
  await expect(card).toHaveCount(0);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0], writes[1]);
  assert.match(JSON.stringify(writes[0]), /"decision":"approve"/);
});

test("Settings revokes the exact Doc grant", async (t) => {
  let revoked = false;
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/grants":
          return Response.json({ grants: revoked ? [] : [approval] });
        case `/api/engine/doc/grants/${approval.id}/revoke`:
          assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
          assert.equal(request.method, "POST");
          assert.match(JSON.stringify(await request.json()), /"idempotency_key":/);
          revoked = true;
          return Response.json({ result: { id: approval.id } });
        default:
          return Response.json({}, { status: 404 });
      }
    },
    undefined,
    { settings: true },
  );

  await page.goto(`${origin}/settings?mode=live`);
  const grants = page.getByRole("region", { name: "Doc approvals" });
  await expect(grants.getByText(approval.target)).toBeVisible();
  await expect(grants.getByText(approval.limits)).toBeVisible();
  await grants.getByRole("button", { name: "Revoke" }).click();
  await expect(grants.getByText("No active approvals.")).toBeVisible();
  assert.ok(revoked);
});

test("Settings shows the linked Mac's reported folder and refreshes after it is cleared", async (t) => {
  const canonical_root = "/fixture/Example Synced Folder";
  let localFolder: object | undefined = {
    link_id: id,
    canonical_root,
    status: "ready",
  };
  const { page, origin } = await docChatFixture(
    t,
    (request) =>
      new URL(request.url).pathname === "/api/engine/doc/link"
        ? Response.json({ status: "ready", local_folder: localFolder })
        : Response.json({}, { status: 404 }),
    undefined,
    { settings: true },
  );

  await page.goto(`${origin}/settings?mode=live`);
  const card = page.getByRole("region", { name: "Doc link", exact: true });
  await expect(card.getByText(canonical_root)).toBeVisible();
  await expect(card.getByText("Ready", { exact: true })).toBeVisible();
  localFolder = undefined;
  await card.getByRole("button", { name: "Refresh Doc status" }).click();
  await expect(card.getByText(/No synced folder reported/)).toBeVisible();
  await expect(card.getByText(canonical_root)).toHaveCount(0);
});

const debriefPath = confirmationPath.replace("/confirmation", "/debrief");
const proposalHash = "a5e5b662017e24e335a7e29371f101acaca8f96649cd12b2d9aeeed30a5185a6";

async function debriefFixture(t: TestContext, width: number, proposal = A1) {
  const { ref, label } = A1.target;
  const turn = {
    ...answeredTurn,
    context: ref,
    idempotency_key: savedId,
    answer: { ...answeredTurn.answer, proposal, sources: [{ ref, label, href: `/deals?deal=${ref.id}` }] },
  };
  const confirmations: ConfirmDebrief[] = [];
  const drafts: MaterializeDebrief[] = [];
  const reversals: UndoDebrief[] = [];
  const optIns: (string | null)[] = [];
  let result: DebriefResult | undefined;
  let undone = false;
  let lines: ((typeof A1.lines.brokers)[number] & { line_hash: string; draft_turn_id: string | null })[] = [];
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      const { pathname, searchParams } = new URL(request.url);
      if (pathname === detailPath || pathname === "/api/engine/doc/turns") optIns.push(searchParams.get("debrief"));
      if (pathname.startsWith(debriefPath) || pathname === confirmationPath) {
        assert.equal(request.method, "POST");
        assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
      }
      switch (pathname) {
        case "/api/engine/doc/link":
          return Response.json({ status: "ready" });
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case `/api/engine/deals/${ref.id}`:
          return Response.json({
            deal_id: ref.id,
            properties: A1.lines.tour?.stops.map(({ property_id }, index) => ({
              id: property_id,
              name: index ? "West building" : "East building",
              address: "Example plaza",
            })),
          });
        case "/api/engine/doc/turns": {
          const ask = await request.json();
          assert.deepEqual(ask.context, ref);
          return Response.json({ conversation_id: id, turn: { ...turn, idempotency_key: ask.idempotency_key } });
        }
        case detailPath:
          return Response.json({
            conversation,
            turns: [
              {
                ...turn,
                ...(result && { confirmation: result, lines }),
                ...(undone && {
                  answer: { ...turn.answer, proposal: null },
                  confirmation: { ...result, undone, draft_line_ids: [] },
                  lines: [],
                }),
              },
            ],
          });
        case confirmationPath: {
          const command: ConfirmDebrief = await request.json();
          confirmations.push(command);
          if (confirmations.length === 1)
            return Response.json({ error: "invalid_field_value", fields: ["lines"] }, { status: 400 });
          const { note, ask, brokers } = command.edits.lines;
          result ??= {
            kind: "debrief",
            confirmation_id: command.idempotency_key,
            deal_id: ref.id,
            note_id: note ? savedId : null,
            note_change_id: note ? "901" : null,
            link_change_id: note ? "902" : null,
            ask_id: ask ? id : null,
            recipient_id: ask?.recipient_id ?? null,
            tour_id: savedId,
            tour_revision: 7,
            draft_line_ids: brokers.map(({ line_id }) => line_id),
          };
          lines = brokers.map((broker) => ({
            ...broker,
            line_hash: (broker.line_id === "late" ? "d" : "e").repeat(64),
            draft_turn_id: null,
          }));
          return Response.json({ result });
        }
        case `${debriefPath}/late/draft`:
          drafts.push(await request.json());
          for (const line of lines) if (line.line_id === "late") line.draft_turn_id = editedTurnId;
          return Response.json({
            result: {
              kind: "prepared",
              conversation_id: editedChatId,
              draft: { kind: "doc_email", turn_id: editedTurnId, version: 1 },
            },
          });
        case `${debriefPath}/undo`:
          reversals.push(await request.json());
          if (drafts.length) return Response.json({ error: "version_conflict" }, { status: 409 });
          undone = true;
          return Response.json({ result: { kind: "debrief_undo", confirmation_id: result?.confirmation_id, undone } });
        default:
          return new Response(null, { status: 404 });
      }
    },
    undefined,
    { viewport: { width, height: 844 } },
  );
  page.setDefaultTimeout(5000);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const drop = (path: string) =>
    page.route(
      origin + path,
      async (route) => {
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        await route.abort();
      },
      { times: 1 },
    );
  return { page, origin, button, drop, confirmations, drafts, reversals, optIns, receipt: () => result };
}

for (const width of [390, 1440]) {
  test(`Doc debrief keeps the whole review through refusal and lost responses at ${width}px`, async (t) => {
    const { page, origin, button, drop, confirmations, drafts, reversals, optIns, receipt } = await debriefFixture(
      t,
      width,
    );
    await page.goto(`${origin}/doc-chats?mode=live&deal=${A1.target.ref.id}`);
    const question = page.getByLabel("Question for Doc");
    await question.fill("Plan two visits and give Dell a heads-up.");
    await expect(button("Send")).toBeEnabled();
    await question.press("Enter");
    const note = page.getByLabel("Shared deal note");
    await expect(note).toHaveValue("Two visits planned for Friday.");
    assert.deepEqual(optIns, ["1"]);
    await page.reload();
    await expect(note).toBeVisible();
    assert.equal(optIns[1], "1");
    await note.fill("Two visits this Friday.");
    const preview = page.getByRole("region", { name: "Review debrief" });
    await expect(preview).toContainText("Dell will see");
    await expect(preview).toContainText("Two visits this Friday.");
    await expect(preview).toContainText("West building");
    await expect(preview).toContainText("never sends email or publishes tour invitations");
    assert.ok(await preview.evaluate((element) => element.scrollWidth <= element.clientWidth));
    const late = page.getByLabel("Message for second@example.test", { exact: true });
    await late.fill("Please reserve 11:00.");
    await button("Remove stop 2").click();
    await expect(preview).not.toContainText("second@example.test");
    await expect(page.getByLabel("Message for first@example.test", { exact: true })).toHaveValue(
      "Can we visit at 09:00?",
    );
    await button("Restore stop 2").click();
    await expect(late).toHaveValue("Please reserve 11:00.");
    await page.getByLabel("Stop 2 time").fill("11:30");
    await expect(late).toHaveValue("Please reserve 11:00.");
    await expect(button("Confirm")).toBeDisabled();
    await expect(preview).toContainText("Review this message");
    await late.fill("Please reserve 11:30.");
    await preview.getByText("Wording before the visit changed").click();
    await expect(preview.getByText("Please reserve 11:00.", { exact: true })).toBeVisible();
    await button("Confirm").click();
    await expect(preview.getByRole("alert")).toBeVisible();
    await expect(late).toHaveValue("Please reserve 11:30.");
    await expect(note).toHaveValue("Two visits this Friday.");
    await late.fill("Can we visit at 11:30 on Friday?");
    await drop(confirmationPath);
    await button("Confirm").click();
    await expect(button("Retry save")).toBeVisible();
    await expect(late).toBeDisabled();
    await button("Retry save").click();
    const saved = page.getByRole("region", { name: "Saved together" });
    await expect(saved).toHaveCount(1);
    await expect(saved).toContainText("Shared deal note");
    await expect(saved).toContainText("revision 7");
    await expect(saved).toContainText("Heads-up for Dell");
    await expect(saved).toContainText("Can we visit at 11:30 on Friday?");
    await expect(button("Prepare draft")).toHaveCount(2);
    const [refused, accepted, replay] = confirmations;
    assert.ok(refused && accepted);
    assert.equal(confirmations.length, 3);
    assert.notEqual(accepted.idempotency_key, refused.idempotency_key);
    assert.deepEqual(replay, accepted);
    const expected = structuredClone(A1.lines);
    assert.ok(expected.tour?.stops[1] && expected.note && expected.brokers[1]);
    expected.tour.stops[1].time = "11:30";
    expected.note.summary = "Two visits this Friday.";
    expected.brokers[1].body = "Can we visit at 11:30 on Friday?";
    assert.deepEqual(accepted.edits, {
      kind: "debrief",
      proposal_hash: proposalHash,
      sources: A1.sources,
      lines: expected,
    });
    await drop(`${debriefPath}/late/draft`);
    await button("Prepare draft").last().click();
    await button("Retry draft").click();
    await expect(saved.getByRole("link", { name: "Open draft" })).toHaveAttribute(
      "href",
      `/doc-chats?chat=${editedChatId}&turn=${editedTurnId}`,
    );
    assert.deepEqual(drafts[1], drafts[0]);
    assert.deepEqual(drafts[0], {
      confirmation_id: accepted.idempotency_key,
      idempotency_key: drafts[0]?.idempotency_key,
      line_hash: "d".repeat(64),
    });
    await button("Undo together").click();
    await expect(saved.getByRole("alert")).toContainText("prepared draft");
    assert.deepEqual(reversals[0]?.result, receipt());
    for (const intent of [...confirmations, ...drafts, ...reversals])
      assert.match(intent.idempotency_key, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    assert.equal(
      new Set([accepted.idempotency_key, drafts[0]?.idempotency_key, reversals[0]?.idempotency_key]).size,
      3,
    );
    await expect(saved.getByRole("link", { name: "Open draft" })).toBeVisible();
  });

  test(`Doc debrief removes dependent lines and undoes unchanged work at ${width}px`, async (t) => {
    const { page, origin, button, confirmations, reversals, drop, receipt } = await debriefFixture(t, width);
    await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
    await button("Remove note").click();
    await expect(page.getByText(/Dell will see/)).toHaveCount(0);
    await button("Remove stop 1").click();
    await expect(page.getByLabel("Stop 1 time")).toHaveValue("11:00");
    await expect(page.getByText(/West building/).first()).toBeVisible();
    await button("Add stop").click();
    await expect(page.getByLabel("Question for Doc")).toHaveValue(/West building.*11:00.*add a stop/i);
    await button("Confirm").click();
    await expect(page.getByRole("region", { name: "Review debrief" }).getByRole("alert")).toBeVisible();
    await button("Confirm").click();
    await expect(button("Prepare draft")).toHaveCount(1);
    await expect(page.getByRole("region", { name: "Saved together" })).not.toContainText("first@example.test");
    assert.deepEqual(confirmations[0], confirmations[1]);
    const submitted = confirmations[1]?.edits.lines;
    assert.equal(submitted?.note, null);
    assert.equal(submitted?.ask, null);
    assert.deepEqual(submitted?.tour?.stops, A1.lines.tour?.stops.slice(1));
    assert.deepEqual(submitted?.brokers, A1.lines.brokers.slice(1));
    await drop(`${debriefPath}/undo`);
    await button("Undo together").click();
    await button("Retry undo").click();
    await expect(page.getByText("Undone", { exact: true })).toBeVisible();
    assert.deepEqual(reversals[0], reversals[1]);
    assert.deepEqual(reversals[0]?.result, receipt());
    assert.equal(reversals[0]?.confirmation_id, receipt()?.confirmation_id);
    await page.reload();
    await expect(page.getByText("Undone", { exact: true })).toBeVisible();
    await expect(page.getByText("second@example.test")).toHaveCount(0);
    await expect(button("Prepare draft")).toHaveCount(0);
  });
}

test("Doc debrief edits one plan, keeps a shared broker and retries after reopening", async (t) => {
  const proposal = structuredClone(A1);
  const { tour, brokers } = proposal.lines;
  assert.ok(tour && brokers[0]);
  tour.plan = { id: savedId, revision: 5 };
  proposal.sources.open_plans = [tour.plan];
  proposal.lines.brokers = [{ ...brokers[0], stop_ids: ["first", "second"] }];
  const { page, origin, confirmations, button } = await debriefFixture(t, 390, proposal);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText(/Edit tour plan.*revision 5/)).toBeVisible();
  await button("Remove stop 2").click();
  await expect(button("Confirm")).toBeDisabled();
  await page.getByLabel("Subject for first@example.test").fill("One stop");
  await page.getByLabel("Tour notes").fill("Meet in the lobby.");
  await button("Confirm").click();
  await expect(page.getByRole("region", { name: "Review debrief" }).getByRole("alert")).toBeVisible();
  const lost = page.waitForRequest((request) => new URL(request.url()).pathname === confirmationPath);
  await page.route(origin + confirmationPath, (route) => route.abort(), { times: 1 });
  await button("Confirm").click();
  const pending = (await lost).postDataJSON();
  await expect(button("Retry save")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Tour notes")).toHaveValue("Meet in the lobby.");
  await expect(page.getByLabel("Tour notes")).toBeDisabled();
  await button("Retry save").click();
  await expect(button("Prepare draft")).toHaveCount(1);
  assert.deepEqual(confirmations[1], pending);
  assert.deepEqual(confirmations[1]?.edits.lines.brokers[0]?.stop_ids, ["first"]);
  assert.deepEqual(confirmations[1]?.edits.lines.tour?.plan, tour.plan);
});

test("Doc shows saved wording for recovery when a deal draft loses its source", async (t) => {
  const turn = {
    ...answeredTurn,
    idempotency_key: savedId,
    evidence_unavailable: "source",
    email_draft: {
      id: answeredTurn.id,
      conversation_id: id,
      target_kind: "deal",
      target_id: id,
      recipients: ["example@example.test"],
      subject: "",
      body: "Keep this edit.",
      version: 2,
      approved: false,
      copies: [],
      unavailable: true,
    },
  };
  const { page, origin } = await docChatFixture(t, (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case detailPath:
        return Response.json({ conversation, turns: [turn] });
      default:
        return Response.json({}, { status: 404 });
    }
  });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const recovery = page.getByRole("region", { name: "Email needs review" });
  await expect(recovery).toContainText("Keep this edit.");
  await expect(recovery.getByRole("button")).toHaveCount(0);
});
