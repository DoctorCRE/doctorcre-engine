import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import { answeredTurn, conversation, created_at, docChatFixture, id } from "./doc-chat-fixture.ts";
import { reviewShare } from "./doc-chat-review-fixtures.ts";

const { shareId, continuedChatId, shareDealHref, shareTurn, currentShareToken, sharedPath, projectedCopy } =
  reviewShare();
const sharePartnerId = "00000000-0000-4000-8000-000000000403";
const shareKnowledgeId = "00000000-0000-4000-8000-000000000701";
const shareKnowledgeHref = `/api/engine/knowledge/${shareKnowledgeId}/3`;
const shareKnowledgeLink = `/knowledge?item=${shareKnowledgeId}&version=3`;
const sharedGuidance = {
  ref: { kind: "knowledge", id: shareKnowledgeId },
  version: 3,
  label: "Example tour guidance",
  href: shareKnowledgeHref,
};
const laterShareTurn = {
  ...shareTurn,
  id: continuedChatId,
  question: "What about the later example?",
  answer: { ...shareTurn.answer, text: "Later approved details.", sources: [sharedGuidance] },
};
const oldShareToken = "a".repeat(64);
const ownerSharesPath = `/api/engine/doc/conversations/${id}/shares`;

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`Doc share owner previews, reviews a stale update, and revokes at ${width} ${theme}`, async (t) => {
      let active = false;
      let previews = 0;
      const writes: Array<[string, unknown]> = [];
      const { page, origin } = await docChatFixture(
        t,
        async (request) => {
          const { pathname } = new URL(request.url);
          if (request.method === "POST") {
            assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
            writes.push([pathname, await request.json()]);
            if (pathname === `${ownerSharesPath}/preview`) {
              previews += 1;
              if (previews === 1) return projectedCopy(oldShareToken);
              if (previews === 2) return projectedCopy(currentShareToken, [shareTurn, laterShareTurn], 2);
              return projectedCopy(currentShareToken, [], 3);
            }
            if (pathname === ownerSharesPath) {
              if (writes.filter(([path]) => path === ownerSharesPath).length === 1) {
                return Response.json({ error: "version_conflict" }, { status: 409 });
              }
              active = true;
              return Response.json({ share_id: shareId }, { status: 201 });
            }
            if (pathname === `${sharedPath}/revoke`) {
              active = false;
              return Response.json({ share_id: shareId, revoked_at: created_at });
            }
          }
          switch (pathname) {
            case "/api/engine/doc/conversations":
              return Response.json({ conversations: [conversation], next_before: null });
            case `/api/engine/doc/conversations/${id}`:
              return Response.json({ conversation, turns: [{ ...answeredTurn, idempotency_key: id }] });
            case ownerSharesPath:
              return Response.json({
                recipients: [{ id: sharePartnerId, name: "Dell" }],
                shares: active ? [{ share_id: shareId, recipient_user_id: sharePartnerId, created_at }] : [],
              });
            case "/api/engine/doc/shares":
              return Response.json({ shares: [] });
            default:
              return Response.json({}, { status: 404 });
          }
        },
        () => "joe",
        { viewport: { width, height }, hasTouch: width === 390 },
      );
      await page.addInitScript((value) => {
        localStorage.setItem(
          "doctorcre.visual-preferences",
          JSON.stringify({ theme: value, walkthroughSeen: { joe: true } }),
        );
      }, theme);
      await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await page.getByRole("button", { name: "Share read-only copy" }).click({ timeout: 4000 });
      const dialog = page.getByRole("dialog", { name: "Share read-only copy" });
      const confirm = dialog.getByRole("button", { name: "Confirm share" });
      await dialog.getByRole("button", { name: "Preview for Dell" }).click();
      await expect(dialog.getByText(shareTurn.question, { exact: true })).toBeVisible();
      await expect(dialog.getByText(shareTurn.answer.text, { exact: true })).toBeVisible();
      await expect(dialog.getByText("1 turn withheld.")).toBeVisible();
      await expect(dialog.getByText(answeredTurn.question, { exact: true })).toHaveCount(0);
      await expect(dialog.getByRole("link", { name: "Example Deal" })).toHaveAttribute("href", shareDealHref);
      assert.deepEqual(writes, [[`${ownerSharesPath}/preview`, { recipient_user_id: sharePartnerId }]]);
      await confirm.click();
      await expect(dialog.getByText("The preview changed. Review it again before sharing.")).toBeVisible();
      await expect(dialog.getByText(laterShareTurn.answer.text)).toBeVisible();
      await expect(dialog.getByRole("link", { name: sharedGuidance.label })).toHaveAttribute(
        "href",
        shareKnowledgeLink,
      );
      await expect(dialog.getByText("2 turns withheld.")).toBeVisible();
      assert.deepEqual(writes.slice(1), [
        [ownerSharesPath, { recipient_user_id: sharePartnerId, review_token: oldShareToken }],
        [`${ownerSharesPath}/preview`, { recipient_user_id: sharePartnerId }],
      ]);
      await confirm.click();
      const revoke = dialog.getByRole("button", { name: "Revoke" });
      await expect(dialog.getByText("Shared with Dell", { exact: true })).toBeVisible();
      await revoke.click();
      await expect(revoke).toHaveCount(0);
      await expect(dialog.getByText("Copy revoked.")).toBeVisible();
      assert.deepEqual(writes.slice(3), [
        [ownerSharesPath, { recipient_user_id: sharePartnerId, review_token: currentShareToken }],
        [`${sharedPath}/revoke`, {}],
      ]);
      await dialog.getByRole("button", { name: "Preview for Dell" }).click();
      await expect(dialog.getByText("No turns are available in this copy.")).toBeVisible();
      await expect(confirm).toBeDisabled();
    });

    test(`Doc share recipient reads, reviews reduced access, and continues privately at ${width} ${theme}`, async (t) => {
      let access = "full";
      let continued = false;
      const writes: unknown[] = [];
      const privateChat = { ...conversation, id: continuedChatId, title: "My private continuation" };
      const { page, origin } = await docChatFixture(
        t,
        async (request) => {
          switch (new URL(request.url).pathname) {
            case "/api/engine/doc/conversations":
              return Response.json({ conversations: continued ? [privateChat] : [], next_before: null });
            case `/api/engine/doc/conversations/${continuedChatId}`:
              return continued
                ? Response.json({
                    conversation: privateChat,
                    turns: [{ ...answeredTurn, ...shareTurn, idempotency_key: id }],
                  })
                : Response.json({}, { status: 404 });
            case "/api/engine/doc/shares":
              return Response.json({ shares: access === "revoked" ? [] : [{ share_id: shareId, created_at }] });
            case sharedPath:
              if (access === "revoked") return Response.json({ error: "not_found" }, { status: 404 });
              if (access === "empty") return projectedCopy(currentShareToken, [], 3);
              return access === "full"
                ? projectedCopy(oldShareToken, [shareTurn, laterShareTurn])
                : projectedCopy(currentShareToken, [shareTurn], 2);
            case `${sharedPath}/continue`:
              assert.equal(request.headers.get("x-carr-csrf"), "dell-test");
              writes.push(await request.json());
              if (access === "revoked") return Response.json({ error: "not_found" }, { status: 404 });
              if (writes.length === 1) access = "reduced";
              if (writes.length === 1 || access === "empty") {
                return Response.json({ error: "version_conflict" }, { status: 409 });
              }
              continued = true;
              return Response.json({ conversation_id: continuedChatId }, { status: 201 });
            default:
              return Response.json({}, { status: 404 });
          }
        },
        () => "dell",
        { viewport: { width, height }, hasTouch: width === 390 },
      );
      await page.addInitScript((value) => {
        localStorage.setItem(
          "doctorcre.visual-preferences",
          JSON.stringify({ theme: value, walkthroughSeen: { dell: true } }),
        );
      }, theme);
      await page.goto(`${origin}/doc-chats?mode=live`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      if (width === 390) await page.getByRole("button", { name: "Recent chats", exact: true }).click();
      const copy = page.getByRole("link", { name: /Read-only copy from Joe/ });
      await copy.click({ timeout: 4000 });
      const shareUrl = page.url();
      const readOnly = page.getByRole("region", { name: "Shared conversation" });
      await expect(readOnly.getByText(laterShareTurn.answer.text)).toBeVisible();
      await expect(readOnly.getByText("1 turn withheld.")).toBeVisible();
      await expect(readOnly.getByRole("link", { name: "Example Deal" })).toHaveAttribute("href", shareDealHref);
      await expect(readOnly.getByText("Example email", { exact: true })).toBeVisible();
      await expect(readOnly.getByRole("link", { name: sharedGuidance.label })).toHaveAttribute(
        "href",
        shareKnowledgeLink,
      );
      await expect(readOnly.getByRole("link")).toHaveCount(2);
      await expect(page.getByLabel("Question for Doc")).toHaveCount(0);
      const proceed = readOnly.getByRole("button", { name: "Continue in my own chat" });
      await expect(readOnly.getByRole("button")).toHaveCount(1);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await proceed.click();
      await expect(readOnly.getByText("The copy changed. Review it again before continuing.")).toBeVisible();
      await expect(readOnly.getByText(laterShareTurn.answer.text)).toHaveCount(0);
      await expect(readOnly.getByRole("link", { name: sharedGuidance.label })).toHaveCount(0);
      await expect(readOnly.getByText("2 turns withheld.")).toBeVisible();
      assert.deepEqual(writes, [{ review_token: oldShareToken }]);
      await proceed.click();
      await expect(page).toHaveURL(`${origin}/doc-chats?mode=live&chat=${continuedChatId}`);
      await expect(page.getByLabel("Question for Doc")).toBeEnabled();
      await expect(page.getByText(shareTurn.question, { exact: true })).toBeVisible();
      await expect(page.getByText(laterShareTurn.answer.text)).toHaveCount(0);
      assert.deepEqual(writes, [{ review_token: oldShareToken }, { review_token: currentShareToken }]);

      await page.goto(shareUrl);
      await expect(proceed).toBeEnabled();
      access = "empty";
      await proceed.click();
      await expect(readOnly.getByText("No turns are available in this copy.")).toBeVisible();
      await expect(proceed).toBeDisabled();

      access = "reduced";
      await page.reload();
      await expect(proceed).toBeEnabled();
      access = "revoked";
      await proceed.click();
      await expect(readOnly.getByText("Shared conversation unavailable.")).toBeVisible();
      await expect(readOnly.getByText(shareTurn.question, { exact: true })).toHaveCount(0);
      await expect(proceed).toHaveCount(0);
      await page.reload();
      await expect(readOnly.getByText("Shared conversation unavailable.")).toBeVisible();
      await expect(page.getByLabel("Question for Doc")).toHaveCount(0);
    });
  }
}
