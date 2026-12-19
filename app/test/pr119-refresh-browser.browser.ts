import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import test, { after, before } from "node:test";
import type { Page } from "playwright";
import { chromium, waitForAsync } from "./browser-harness.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";

type ChatView = { list: { state: string; rows: unknown[] }; conversation: { state: string } };
type ConversationsModule = { view: ChatView };
declare const window: Window & { chatView: ChatView; holdChats: boolean; chatResponses: (() => void)[] };

let server: Awaited<ReturnType<typeof fixtureServer>> | undefined;
let origin: string;
before(async () => {
  server = await fixtureServer();
  origin = server.origin;
});
after(() => server?.close());
async function open(t: TestContext, { smallChats = false, clientHooks = "" } = {}) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.clock.install({ time: new Date("2026-10-01T15:00:00Z") });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/auth/session", (r) => r.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }));
  if (smallChats || clientHooks)
    await page.route("**/js/ui-fixture-client.generated.js{,?v=*}", async (r) => {
      const url = new URL(r.request().url());
      if (url.searchParams.has("original")) {
        await r.continue();
        return;
      }
      const src = `import { createFixtureClient as originalFixture } from "/js/ui-fixture-client.generated.js?original";
export * from "/js/ui-fixture-client.generated.js?original";
export async function createFixtureClient(opts){const c=await originalFixture(opts);${smallChats ? "for(const name of ['listDocConversations','readDocConversation']){const f=c[name];c[name]=args=>f({...args,limit:1});}" : ""}${clientHooks}return c;}`;
      await r.fulfill({ contentType: "text/javascript", body: src });
    });
  return { page, errors };
}
const online = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("online")));
test("PR119 finding 8: loaded Doc Chats traversal expires as a whole and can recover", async (t) => {
  const hooks = `const read=c.listDocConversations;
 window.chatResponses=[];window.chatReadCount=0;
 c.listDocConversations=async args=>{
  window.chatReadCount++;
  const p=await read({...args,cursor:null,limit:1});
  const n=Number(args.cursor||0);
  p.conversations=[{...p.conversations[0],id:'00000000-0000-4000-8000-00000000000'+n,title:'Synthetic chat '+n}];
  p.more=n<3;p.next_cursor=n<3?String(n+1):null;p.visible_conversation_count=4;
  if(window.holdChats)await new Promise(resolve=>window.chatResponses.push(resolve));
  return p;
 };`;
  const { page, errors } = await open(t, { clientHooks: hooks });
  await page.goto(`${origin}/conversations.html`, { waitUntil: "domcontentloaded" });
  for (let count = 2; count <= 4; count++) {
    await page.locator("#showMoreConversations").click();
    await page.waitForFunction(
      (n) => document.querySelectorAll("#conversationList [data-conversation]").length === n,
      count,
    );
  }
  await page.evaluate(async () => {
    const { view }: ConversationsModule = await import(String("/js/ui-conversations.generated.js"));
    window.chatView = view;
    window.holdChats = true;
  });
  await online(page);
  for (let n = 0; n < 3; n++) {
    await page.waitForFunction(() => window.chatResponses.length === 1);
    await page.clock.fastForward(9000);
    await page.evaluate(() => {
      const respond = window.chatResponses.shift();
      if (!respond) throw Error("Expected a held chat response");
      respond();
    });
  }
  await page.waitForFunction(() => window.chatResponses.length === 1);
  await page.clock.fastForward(9000);
  await page.evaluate(() => {
    const respond = window.chatResponses.shift();
    if (!respond) throw Error("Expected a held chat response");
    respond();
  });
  await page.evaluate(() => (window.holdChats = false));
  // Give any uncancelled final response a chance to apply before checking.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  assert.equal(await page.evaluate(() => window.chatView.list.state), "unavailable");
  assert.equal(await page.locator("#conversationList [data-conversation]").count(), 0);
  await page.clock.runFor(120_000);
  await online(page);
  await page.waitForFunction(() => window.chatView.list.state === "read" && window.chatView.list.rows.length === 4);
  assert.equal(await page.locator("#conversationList [data-conversation]").count(), 4);
  assert.deepEqual(errors, []);
});

test("all legacy deal links open the shared addressable snapshot", async (t) => {
  const { page, errors } = await open(t);
  await page.goto(`${origin}/deals?view=national`, { waitUntil: "domcontentloaded" });
  await page.locator(".account-card").first().click();
  await page.locator("#accountKanban .card-open").first().click();
  await page.waitForURL("**/deals?deal=*");
  await page.locator("#detailUpdateForm").waitFor();
  assert.equal(await page.locator("#dealUpdate").inputValue(), "");
  assert.equal(await page.locator(".phase-rail").count(), 1);
  assert.deepEqual(errors, []);
});

test("PR119 finding 5: Doc Chats refresh keeps loaded conversations and turns", async (t) => {
  const { page, errors } = await open(t, { smallChats: true });
  await page.goto(`${origin}/conversations.html`, { waitUntil: "domcontentloaded" });
  await page.locator("#showMoreConversations").click();
  await page.waitForFunction(() => document.querySelectorAll("#conversationList [data-conversation]").length === 2);
  await online(page);
  await waitForAsync(page, async () => {
    const { view }: ConversationsModule = await import(String("/js/ui-conversations.generated.js"));
    return view.list.state === "read";
  });
  assert.equal(await page.locator("#conversationList [data-conversation]").count(), 2);
  await page.locator("#conversationList [data-conversation] button[data-open]").first().click();
  await page.locator("#showMore").click();
  await page.waitForFunction(() => document.querySelectorAll("#turnList .turn").length === 2);
  await online(page);
  await waitForAsync(page, async () => {
    const { view }: ConversationsModule = await import(String("/js/ui-conversations.generated.js"));
    return view.conversation.state === "read";
  });
  assert.equal(await page.locator("#turnList .turn").count(), 2);
  assert.deepEqual(errors, []);
});
