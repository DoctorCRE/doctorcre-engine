import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright";
import { CHROMIUM_SAFETY_ARGS } from "../scripts/chromium-safety-args.mjs";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { homeReminder } from "./fixtures/home-reminder.ts";

const reply: { ref: string; card: { id: string } } = JSON.parse(
  await readFile("test/fixtures/action-link-reply.v2.json", "utf8"),
);
const target = { ref: reply.ref, id: reply.card.id };
const foreignRef = `al1_${Buffer.from(`rd:${reply.card.id}:dell:1`).toString("base64url")}`;
const assets = await appAssetSnapshot();
async function fixture() {
  const routes = new Map(assets);
  const calls: string[] = [];
  const item = `reply_draft:${target.id}`;
  const cardPath = `/api/engine/home/cards/${item}`;
  const draft = {
    managed_sender: { state: "ready", sender: "reply@example.test" },
    draft_id: target.id,
    version: 2,
    status: "pending",
    subject: "Demo exact reply",
    body: "This text belongs to the exact reply.",
    to: "sender@example.test",
    cc: "partner@example.test",
    attachments: [],
  };
  let signedIn = true;
  let unavailable = false;
  const server = await startWorkerFixture({
    routes,
    env: {
      PARTNER_APP: {
        async fetch(request: Request) {
          const path = decodeURIComponent(new URL(request.url).pathname);
          calls.push(path);
          if (!signedIn) return Response.json({ error: "not_authenticated" }, { status: 401 });
          if (path === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-csrf" });
          if (path === `/api/engine/action-links/${reply.ref}`)
            return Response.json({ kind: "reply_draft", path: cardPath });
          if (path === cardPath && unavailable) return Response.json({ error: "unavailable" }, { status: 503 });
          if (path === cardPath)
            return Response.json({
              ...homeReminder,
              card_id: `conversation:${target.id}`,
              item_id: item,
              source_id: target.id,
              source_type: "email_proposal",
              source_version: "2",
              title: "Review the exact reply",
              reply_draft_id: target.id,
              reply_draft_status: "pending",
              suggestions: [],
              deal_id: null,
              action_id: null,
              action_version: null,
              open_url: null,
              merged_source_ids: [target.id],
              kind_label: "Reply draft",
              primary_action: "Review draft",
            });
          if (path === `/api/engine/reply-drafts/${target.id}`) return Response.json(draft);
          return Response.json({ error: "not_found" }, { status: 404 });
        },
      },
    },
  });
  return {
    ...server,
    calls,
    item,
    cardPath,
    draft,
    setUnavailable(value: boolean) {
      unavailable = value;
    },
    setSignedIn(value: boolean) {
      signedIn = value;
    },
  };
}
test("reply links show the exact draft without inbox reads at phone and desktop sizes", async () => {
  const server = await fixture(),
    browser = await chromium.launch({ headless: true, args: [...CHROMIUM_SAFETY_ARGS] });
  try {
    for (const width of [390, 1440])
      for (const theme of ["light", "dark"]) {
        const page = await browser.newPage({ viewport: { width, height: 1000 } });
        await page.addInitScript((theme) => localStorage.setItem("dealroom-theme", theme), theme);
        await page.goto(`${server.origin}/a/${target.ref}?mode=live`);
        assert.equal(decodeURIComponent(new URL(page.url()).pathname), `/inbox/card/${server.item}`);
        await page.getByText(server.draft.body, { exact: true }).waitFor();
        await page.getByRole("button", { name: "Send reply", exact: true }).waitFor();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        await page.screenshot({
          path: `out/test-artifacts/action-links/reply_draft-${width}-${theme}.png`,
          fullPage: true,
        });
        await page.close();
      }
    assert.ok(server.calls.filter((path) => path === server.cardPath).length >= 4);
    assert.equal(server.calls.includes("/api/engine/home/inbox"), false);
  } finally {
    await browser.close();
    await server.close();
  }
});
test("wrong partner, malformed, near-match and offline links disclose no card", async () => {
  const server = await fixture(),
    browser = await chromium.launch({ headless: true, args: [...CHROMIUM_SAFETY_ARGS] });
  try {
    const page = await browser.newPage();
    const send = page.getByRole("button", { name: "Send reply", exact: true });
    for (const ref of [foreignRef, `${reply.ref}A`, "al1_bad"]) {
      const response = await page.goto(`${server.origin}/a/${ref}?mode=live`);
      assert.equal(response?.status(), 404);
      await page.getByRole("heading", { name: "This link is no longer available" }).waitFor();
      assert.equal(await send.count(), 0);
    }
    server.setUnavailable(true);
    await page.goto(`${server.origin}/a/${reply.ref}?mode=live`);
    await page.getByText("This review is unavailable.", { exact: true }).waitFor();
    assert.equal(await send.count(), 0);
  } finally {
    await browser.close();
    await server.close();
  }
});

test("sign-in preserves the exact reference and session invalidation hides the card", async () => {
  const server = await fixture(),
    browser = await chromium.launch({ headless: true, args: [...CHROMIUM_SAFETY_ARGS] });
  try {
    const page = await browser.newPage();
    const send = page.getByRole("button", { name: "Send reply", exact: true });
    server.setSignedIn(false);
    const response = await page.goto(`${server.origin}/a/${reply.ref}?mode=live`);
    const signedOut = await response?.request().redirectedFrom()?.response();
    assert.equal(signedOut?.status(), 302);
    const login = new URL(page.url());
    assert.equal(login.pathname, "/auth/login");
    const returnTo = login.searchParams.get("return_to");
    assert.equal(returnTo, `/a/${reply.ref}?mode=live`);
    assert.equal(await send.count(), 0);
    server.setSignedIn(true);
    await page.goto(server.origin + returnTo);
    await send.waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-session-invalidated")));
    await send.waitFor({ state: "detached" });
  } finally {
    await browser.close();
    await server.close();
  }
});
test("retired call and feedback links show the unavailable page without resolving the card", async () => {
  const server = await fixture(),
    browser = await chromium.launch({ headless: true, args: [...CHROMIUM_SAFETY_ARGS] });
  try {
    const page = await browser.newPage();
    for (const prefix of ["cr", "fe"]) {
      const ref = `al1_${Buffer.from(`${prefix}:${target.id}:synthetic`).toString("base64url")}`;
      const response = await page.goto(`${server.origin}/a/${ref}?mode=live`);
      assert.equal(response?.status(), 404);
      await page.getByRole("heading", { name: "This link is no longer available" }).waitFor();
      assert.equal(await page.getByRole("link", { name: "Back to Home" }).getAttribute("href"), "/");
      assert.equal(await page.locator("[data-exact-card-id]").count(), 0);
    }
    assert.equal(
      server.calls.some((path) => path.startsWith("/api/engine/action-links")),
      false,
    );
  } finally {
    await browser.close();
    await server.close();
  }
});
