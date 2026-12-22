import assert from "node:assert/strict";
import test from "node:test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { chromium } from "./browser-harness.ts";
import oldReply from "./fixtures/action-link-reply.v2.json" with { type: "json" };
import { homeReminder } from "./fixtures/home-reminder.ts";

const draft = {
  managed_sender: { state: "ready", sender: "reply@example.test" },
  draft_id: "66666666-6666-4666-8666-666666666666",
  version: 2,
  status: "pending",
  subject: "Re: Demo floor plan",
  body: "Here is the updated sample floor plan.\n\nPlease review the suite dimensions before Friday.",
  to: "sender@example.test",
  cc: "partner@example.test",
  attachments: [],
};
const item = `reply_draft:${draft.draft_id}`;
const cardPath = `/api/engine/home/cards/${item}`;
const card = {
  ...homeReminder,
  card_id: `conversation:${draft.draft_id}`,
  item_id: item,
  source_id: draft.draft_id,
  source_type: "email_proposal",
  source_version: "2",
  title: "Review the updated demo reply",
  reply_draft_id: draft.draft_id,
  reply_draft_status: "pending",
  suggestions: [],
  action_id: null,
  action_version: null,
  deal_id: null,
  open_url: null,
  merged_source_ids: [draft.draft_id],
  kind_label: "Reply draft",
  primary_action: "Review draft",
};

test("a saved reply link reads the current draft at phone and desktop widths and clears it after session expiry", async (t) => {
  let denied = false;
  const writes: string[] = [];
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_APP: {
        fetch: async (request) => {
          const { pathname } = new URL(request.url);
          if (request.method !== "GET") writes.push(pathname);
          if (denied) return Response.json({ error: "not_authenticated" }, { status: 401 });
          if (pathname === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" });
          if (pathname === `/api/engine/action-links/${oldReply.ref}`)
            return Response.json({ kind: "reply_draft", path: cardPath });
          if (decodeURIComponent(pathname) === cardPath) return Response.json(card);
          if (pathname === `/api/engine/reply-drafts/${draft.draft_id}`) return Response.json(draft);
          return new Response(null, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const width of [390, 1440]) {
    denied = false;
    const { page, close } = await browser.newRoutedPage({ viewport: { width, height: 900 } });
    try {
      page.setDefaultTimeout(5000);
      await page.route(
        (url) => url.origin !== server.origin,
        (route) => route.abort(),
      );
      await page.routeWebSocket("**/api/engine/live*", () => {});
      await page.goto(`${server.origin}/a/${oldReply.ref}?mode=live`);
      assert.equal(new URL(page.url()).pathname, `/inbox/card/${item}`);
      await page.getByRole("heading", { name: card.title }).waitFor();
      const send = page.getByRole("button", { name: "Send reply", exact: true });
      await send.waitFor();
      const rendered = await page.evaluate(() => {
        const form = document.querySelector(".home-inline-review form");
        const paragraphs = Array.from(form?.querySelectorAll("p") ?? [], (row) => row.textContent ?? "");
        const subject = form?.querySelector("p:has(> strong)") ?? null;
        return {
          to: paragraphs.find((text) => text.startsWith("To: ")) ?? null,
          cc: paragraphs.find((text) => text.startsWith("CC: ")) ?? null,
          subject: subject?.textContent ?? null,
          body: subject?.nextElementSibling?.textContent ?? null,
        };
      });
      assert.equal(rendered.subject, draft.subject);
      assert.equal(rendered.body, draft.body);
      assert.equal(rendered.to, `To: ${draft.to}`);
      assert.equal(rendered.cc, `CC: ${draft.cc}`);
      assert.equal(await send.isEnabled(), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      denied = true;
      await Promise.all([
        page.waitForResponse(
          (response) => new URL(response.url()).pathname === "/auth/session" && response.status() === 401,
        ),
        page.evaluate(() => {
          // Session retirement replaces the document while verification is settling.
          const sessionModule = String("/js/ui-private-session.generated.js");
          const loaded: Promise<{ privateSession(): { verify(options: { fresh: boolean }): Promise<unknown> } }> =
            import(sessionModule);
          void loaded.then(({ privateSession }) => privateSession().verify({ fresh: true })).catch(() => {});
        }),
      ]);
      await page.waitForURL((url) => url.pathname === "/public-shell/session-ended.html", {
        waitUntil: "domcontentloaded",
      });
      await page.getByRole("heading", { name: "Session ended", exact: true }).waitFor();
      assert.equal(await page.locator(".home-inline-review").count(), 0);
      const endedText = await page.evaluate(() => document.body.textContent ?? "");
      assert.equal(endedText.includes(draft.subject), false);
      assert.equal(endedText.includes(draft.body), false);
      assert.equal(await send.count(), 0);
      assert.deepEqual(writes, []);
    } finally {
      await close();
    }
  }
});
