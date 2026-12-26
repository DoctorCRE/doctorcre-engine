import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { animationsSettled, chromium } from "./browser-harness.ts";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";

Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });

const chatId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [lease, clinic, rent] = [chatId(101), chatId(102), chatId(103)];
const shareId = chatId(201);

type Chat = {
  id: string;
  question: string;
  answer: string;
  at: string;
  custom_title: string | null;
  pinned_at: string | null;
  archived_at: string | null;
  unseen: boolean;
};

function seedChats(): Chat[] {
  const chat = (id: string, question: string, answer: string, at: string, unseen = false): Chat => ({
    id,
    question,
    answer,
    at,
    custom_title: null,
    pinned_at: null,
    archived_at: null,
    unseen,
  });
  return [
    chat(lease, "Summarize the example lease.", "The example lease runs ten years.", "2026-01-03T15:00:00Z", true),
    chat(clinic, "Which example clinics are open?", "Example Clinic is open.", "2026-01-02T15:00:00Z", true),
    chat(rent, "What is the example rent?", "Example rent is $20.", "2026-01-01T15:00:00Z"),
  ];
}

const row = (chat: Chat) => ({
  id: chat.id,
  title: chat.custom_title ?? chat.question,
  created_at: chat.at,
  last_message_at: chat.at,
  custom_title: chat.custom_title,
  pinned_at: chat.pinned_at,
  archived_at: chat.archived_at,
  unseen: chat.unseen,
  state: null,
});

const turn = (chat: Chat) => ({
  id: chat.id.replace("4000-8000", "4000-9000"),
  idempotency_key: chat.id.replace("4000-8000", "4000-a000"),
  position: 1,
  created_at: chat.at,
  question: chat.question,
  state: "answered",
  context: null,
  draft_review: null,
  waiting_reason: null,
  answer: { kind: "answer", text: chat.answer, sources: [], proposal: null },
  confirmation: null,
});

function listed(chats: Chat[], query: URLSearchParams, pageSize: number) {
  const ids = query.get("ids")?.split(",");
  const q = query.get("q")?.toLowerCase();
  const archived = query.get("archived") === "1";
  const before = query.get("before");
  const matching = chats
    .filter(
      (chat) =>
        (ids ? ids.includes(chat.id) : Boolean(chat.archived_at) === archived) &&
        (!q || [chat.custom_title ?? "", chat.question, chat.answer].some((text) => text.toLowerCase().includes(q))),
    )
    .toSorted(
      (a, b) =>
        Number(Boolean(b.pinned_at)) - Number(Boolean(a.pinned_at)) ||
        (b.pinned_at ?? "").localeCompare(a.pinned_at ?? "") ||
        b.at.localeCompare(a.at),
    );
  const start = before ? matching.findIndex((chat) => chat.id === before) + 1 : 0;
  const page = matching.slice(start, start + pageSize);
  const more = start + pageSize < matching.length;
  return { conversations: page.map(row), next_before: more ? (page.at(-1)?.id ?? null) : null };
}

type Change = { id: string; kind: string; body: Record<string, unknown> };

function change(chat: Chat, kind: string, body: Record<string, unknown>) {
  if (kind === "title") chat.custom_title = typeof body.title === "string" && body.title ? body.title : null;
  if (kind === "pin") chat.pinned_at = body.pinned ? "2026-01-04T15:00:00Z" : null;
  if (kind === "archive") chat.archived_at = body.archived ? "2026-01-04T15:00:00Z" : null;
  if (kind === "seen") chat.unseen = body.unseen === true;
}

type Options = {
  mobile?: boolean;
  theme?: "light" | "dark";
  heldSearch?: string;
  failChanges?: boolean;
  failOlder?: boolean;
  readOnly?: boolean;
  pageSize?: number;
  open?: { chat: string } | { share: string };
  seed?: (chats: Chat[]) => void;
};

async function docPage(
  t: TestContext,
  {
    mobile,
    theme = "light",
    heldSearch,
    failChanges,
    failOlder,
    readOnly = false,
    pageSize = 30,
    open = { chat: lease },
    seed,
  }: Options = {},
) {
  const chats = seedChats();
  seed?.(chats);
  const changes: Change[] = [];
  const applied: Change[] = [];
  const searches: string[] = [];
  const served: string[] = [];
  const held = Promise.withResolvers<void>();
  const holds = new Map<string, PromiseWithResolvers<void>>();
  const gates: PromiseWithResolvers<void>[] = [];
  const arrived: string[] = [];
  let failRereads = false;
  let heldOnce = false;
  async function gate(label: string) {
    arrived.push(label);
    const hold = holds.get(label);
    holds.delete(label);
    await hold?.promise;
  }
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      PARTNER_APP: {
        async fetch(request: Request) {
          const url = new URL(request.url);
          const path = url.pathname;
          if (path === "/auth/session")
            return Response.json({ actor: { slug: "joe" }, csrf_token: "joe-test", read_only: readOnly });
          if (path === "/api/engine/doc/shares")
            return Response.json({
              shares: "share" in open ? [{ share_id: shareId, created_at: "2026-01-01T15:00:00Z" }] : [],
            });
          if (path === `/api/engine/doc/shares/${shareId}`) {
            const answer = { kind: "answer", text: "The shared example answer.", sources: [], proposal: null };
            const turns = [
              { id: chatId(202), created_at: "2026-01-01T15:00:00Z", question: "A shared example question", answer },
            ];
            return Response.json({ read_only: true, turns, withheld_turn_count: 0, review_token: "b".repeat(64) });
          }
          if (path === "/api/engine/doc/link")
            return Response.json({ status: "ready", readiness_code: "doc_ready", backend: null });
          if (path === "/api/engine/doc/conversations") {
            const q = url.searchParams.get("q");
            if (q !== null) searches.push(q);
            // The held search answers with the chats as they were when it arrived.
            const answer = listed(chats, url.searchParams, pageSize);
            if (q !== null && q === heldSearch && !heldOnce) {
              heldOnce = true;
              await held.promise;
            }
            if (q !== null) served.push(q);
            if (url.searchParams.has("before")) {
              await gate("older");
              if (failOlder) return Response.json({ error: "unavailable" }, { status: 503 });
            }
            if (url.searchParams.has("ids") && failRereads) {
              return Response.json({ error: "unavailable" }, { status: 503 });
            }
            return Response.json(answer);
          }
          const match = /^\/api\/engine\/doc\/conversations\/([^/]+)(?:\/(title|pin|archive|seen))?$/.exec(path);
          const chat = chats.find((item) => item.id === match?.[1]);
          if (!match || !chat) return new Response(null, { status: 404 });
          const [, , kind] = match;
          if (!kind) return Response.json({ conversation: row(chat), turns: [turn(chat)] });
          const body: Record<string, unknown> = await request.json();
          changes.push({ id: chat.id, kind, body });
          if (readOnly) return Response.json({ error: "read_only_session" }, { status: 403 });
          await gate(kind);
          if (failChanges && kind !== "seen") return Response.json({ error: "unavailable" }, { status: 503 });
          change(chat, kind, body);
          applied.push({ id: chat.id, kind, body });
          return Response.json({ id: chat.id });
        },
      },
    },
  });
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    ...(mobile && { isMobile: true, hasTouch: true }),
  });
  t.after(async () => {
    held.resolve();
    for (const gate of gates) gate.resolve();
    try {
      await context.close();
      await browser.close();
    } finally {
      await server.close();
    }
  });
  const page = await context.newPage();
  const seenRequests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST" && path.endsWith("/seen")) seenRequests.push(path);
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.addInitScript((value) => {
    localStorage.setItem(
      "doctorcre.visual-preferences",
      JSON.stringify({ theme: value, walkthroughSeen: { joe: true } }),
    );
  }, theme);
  await page.routeWebSocket("**/api/engine/live*", (route) => {
    route.onMessage((message) => {
      if (message === "ping") route.send("pong");
    });
    route.send(JSON.stringify({ type: "hello", epoch: "example", seq: 0 }));
  });
  const target = "chat" in open ? `chat=${open.chat}` : `share=${open.share}`;
  await page.goto(`${server.origin}/doc-chats?mode=live&${target}`);
  if ("chat" in open) await expect(page.getByLabel("Question for Doc")).toBeEnabled();
  else await expect(page.getByRole("region", { name: "Shared conversation" })).toBeVisible();
  function hold(label: string) {
    const gate = Promise.withResolvers<void>();
    holds.set(label, gate);
    gates.push(gate);
    return () => gate.resolve();
  }
  return {
    page,
    chats,
    changes,
    applied,
    searches,
    served,
    arrived,
    errors,
    seenRequests,
    hold,
    failRereads: () => {
      failRereads = true;
    },
    releaseSearch: () => held.resolve(),
  };
}

const chatList = (page: Page) => page.locator("#docChats > ul").first();
const names = (page: Page) => chatList(page).locator(".doc-chat__chat-name").allTextContents();
const chatRow = (page: Page, name: string) => chatList(page).locator("li").filter({ hasText: name });

async function rowAction(page: Page, name: string, action: string) {
  await chatRow(page, name).getByRole("link").first().focus();
  await chatRow(page, name).getByRole("button", { name: "Chat actions" }).click();
  await chatRow(page, name).getByRole("button", { name: action, exact: true }).click();
}

async function noPageScroll(page: Page) {
  assert.equal(
    await page.evaluate(() => document.scrollingElement?.scrollHeight === innerHeight),
    true,
    "the desktop page itself never scrolls",
  );
}

test("Search chats reads the Engine, keeps the newest search, says No chats match and clears with Escape", async (t) => {
  const { page, searches, served, errors, releaseSearch } = await docPage(t, { heldSearch: "ex" });
  const search = page.getByRole("searchbox", { name: "Search chats" });
  await expect(search).toHaveAttribute("placeholder", "Search chats");
  await search.fill("ex");
  await expect.poll(() => searches).toEqual(["ex"]);
  await search.fill("lease");
  await expect.poll(() => searches).toEqual(["ex", "lease"]);
  await expect.poll(() => names(page)).toEqual(["Summarize the example lease."]);
  releaseSearch();
  await expect.poll(() => served).toContain("ex");
  await search.fill("lease ");
  await expect.poll(() => names(page)).toEqual(["Summarize the example lease."]);

  await search.fill("$20");
  await expect.poll(() => names(page)).toEqual(["What is the example rent?"]);
  await search.fill("no such example");
  await expect(page.locator("#docChats").getByText("No chats match", { exact: true })).toBeVisible();
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect.poll(() => names(page)).toHaveLength(3);
  await search.fill("clinic");
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(search).toBeFocused();
  await expect.poll(() => names(page)).toHaveLength(3);
  await noPageScroll(page);
  assert.deepEqual(errors, []);
});

test("Rename chat from the row menu and the header, keeps the draft, and clearing restores the first question", async (t) => {
  const { page, changes, errors } = await docPage(t, { theme: "dark" });
  const composer = page.getByLabel("Question for Doc");
  await composer.fill("Example unsent question");

  await rowAction(page, "Which example clinics are open?", "Rename chat");
  const name = page.getByRole("textbox", { name: "Chat name" });
  await expect(name).toBeFocused();
  await name.fill("Example clinics");
  await name.press("Enter");
  await expect(chatRow(page, "Example clinics")).toBeVisible();
  await expect.poll(() => changes.at(-1)).toEqual({ id: clinic, kind: "title", body: { title: "Example clinics" } });

  await rowAction(page, "Example clinics", "Rename chat");
  await name.fill("Discarded example");
  await name.press("Escape");
  await expect(chatRow(page, "Example clinics")).toBeVisible();
  assert.equal(changes.length, 2, "Escape cancels without saving");

  await page.locator("#docTitle").getByRole("button", { name: "Summarize the example lease." }).click();
  await name.fill("Example lease");
  await name.press("Enter");
  await expect(page.locator("#docTitle")).toContainText("Example lease");
  await expect(chatRow(page, "Example lease")).toBeVisible();

  await page.locator("#docTitle").getByRole("button", { name: "Example lease" }).click();
  await name.fill("");
  await name.press("Enter");
  await expect.poll(() => changes.at(-1)).toEqual({ id: lease, kind: "title", body: { title: null } });
  await expect(page.locator("#docTitle")).toContainText("Summarize the example lease.");
  await expect(chatRow(page, "Summarize the example lease.")).toBeVisible();
  await expect(composer).toHaveValue("Example unsent question");
  await noPageScroll(page);
  assert.deepEqual(errors, []);
});

test("Pin chat keeps pinned chats on top with a quiet mark, and Unpin chat returns the latest-first order", async (t) => {
  const { page, changes, errors } = await docPage(t);
  await rowAction(page, "What is the example rent?", "Pin chat");
  await expect
    .poll(() => names(page))
    .toEqual(["What is the example rent?", "Summarize the example lease.", "Which example clinics are open?"]);
  await expect(chatRow(page, "What is the example rent?").getByText("Pinned", { exact: true })).toBeAttached();
  await expect.poll(() => changes.at(-1)).toEqual({ id: rent, kind: "pin", body: { pinned: true } });
  await rowAction(page, "What is the example rent?", "Unpin chat");
  await expect
    .poll(() => names(page))
    .toEqual(["Summarize the example lease.", "Which example clinics are open?", "What is the example rent?"]);
  await expect(chatList(page).getByText("Pinned", { exact: true })).toHaveCount(0);
  assert.deepEqual(errors, []);
});

test("Archive chat hides it with Undo, and the Archived view restores it", async (t) => {
  const { page, changes, errors } = await docPage(t, { theme: "dark" });
  await rowAction(page, "What is the example rent?", "Archive chat");
  await expect(chatRow(page, "What is the example rent?")).toHaveCount(0);
  const notice = page.locator("#docChats").getByRole("status").filter({ hasText: "Archived" });
  await notice.getByRole("button", { name: "Undo" }).click();
  await expect(chatRow(page, "What is the example rent?")).toBeVisible();
  await expect(notice).toHaveCount(0);
  await expect
    .poll(() => changes.filter(({ kind }) => kind === "archive").map(({ body }) => body))
    .toEqual([{ archived: true }, { archived: false }]);

  await rowAction(page, "What is the example rent?", "Archive chat");
  const archived = page.getByRole("button", { name: "Archived", exact: true });
  await archived.click();
  await expect(archived).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => names(page)).toEqual(["What is the example rent?"]);
  await rowAction(page, "What is the example rent?", "Restore chat");
  await expect(page.locator("#docChats").getByText("No archived chats", { exact: true })).toBeVisible();
  await archived.click();
  await expect.poll(() => names(page)).toHaveLength(3);
  await noPageScroll(page);
  assert.deepEqual(errors, []);
});

test("Unread answers show a still dot, opening a chat marks it seen, and Mark unread brings the dot back", async (t) => {
  const { page, changes, errors } = await docPage(t);
  await expect.poll(() => changes).toContainEqual({ id: lease, kind: "seen", body: { unseen: false } });
  await expect(chatRow(page, "Summarize the example lease.").getByText("Unread")).toHaveCount(0);
  const clinicDot = chatRow(page, "Which example clinics are open?").locator(".doc-chat__unread");
  await expect(clinicDot).toBeVisible();
  assert.equal(await clinicDot.evaluate((dot) => getComputedStyle(dot).animationName), "none");

  await rowAction(page, "Which example clinics are open?", "Mark read");
  await expect(clinicDot).toHaveCount(0);
  await rowAction(page, "What is the example rent?", "Mark unread");
  await expect(chatRow(page, "What is the example rent?").locator(".doc-chat__unread")).toBeVisible();
  await expect.poll(() => changes.at(-1)).toEqual({ id: rent, kind: "seen", body: { unseen: true } });

  await chatRow(page, "What is the example rent?").getByRole("link").click();
  await expect(page.getByLabel("Question for Doc")).toBeEnabled();
  await expect.poll(() => changes.at(-1)).toEqual({ id: rent, kind: "seen", body: { unseen: false } });
  await expect(chatRow(page, "What is the example rent?").locator(".doc-chat__unread")).toHaveCount(0);
  assert.deepEqual(errors, []);
});

test("Opening an unread answer in a read-only session sends no seen write and logs no errors", async (t) => {
  const { page, seenRequests, errors } = await docPage(t, { readOnly: true });
  await expect(page.getByText("The example lease runs ten years.", { exact: true })).toBeVisible();
  await expect(chatRow(page, "Summarize the example lease.")).toBeVisible();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.deepEqual({ seenRequests, errors }, { seenRequests: [], errors: [] });
  await expect(chatRow(page, "Summarize the example lease.").locator(".doc-chat__unread")).toBeVisible();
});

test("A chat change the Engine refuses puts the row back and says so", async (t) => {
  const { page, errors } = await docPage(t, { failChanges: true });
  await rowAction(page, "What is the example rent?", "Archive chat");
  await expect(page.locator("#docChats").getByText("Chat could not be changed", { exact: true })).toBeVisible();
  await expect(chatRow(page, "What is the example rent?")).toBeVisible();
  await expect(page.locator("#docChats").getByRole("button", { name: "Undo" })).toHaveCount(0);
  assert.deepEqual(
    errors.filter((error) => !error.includes("status of 503")),
    [],
  );
});

async function settled(page: Page, response: Promise<{ finished: () => Promise<unknown> }>) {
  await (await response).finished();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

const edit = (id: string, fields: Partial<Chat>) => (chats: Chat[]) => {
  for (const chat of chats) if (chat.id === id) Object.assign(chat, fields);
};

const reread = (id: string, query: string | null) => (response: { url: () => string }) => {
  const { pathname, searchParams } = new URL(response.url());
  return (
    pathname === "/api/engine/doc/conversations" && searchParams.get("ids") === id && searchParams.get("q") === query
  );
};

test("Undo waits for a slow Archive to finish, so the chat ends restored on the Engine", async (t) => {
  const { page, chats, changes, applied, arrived, hold, errors } = await docPage(t);
  const release = hold("archive");
  await rowAction(page, "What is the example rent?", "Archive chat");
  await expect.poll(() => arrived).toContain("archive");
  await page.locator("#docChats").getByRole("button", { name: "Undo" }).click();
  await expect(chatRow(page, "What is the example rent?")).toBeVisible();
  const archives = () => changes.filter(({ kind }) => kind === "archive").map(({ body }) => body);
  await rowAction(page, "Which example clinics are open?", "Mark read");
  await expect.poll(() => applied).toContainEqual({ id: clinic, kind: "seen", body: { unseen: false } });
  assert.deepEqual(archives(), [{ archived: true }], "Undo waits for the Archive still on its way");
  release();
  await expect.poll(() => applied.filter(({ kind }) => kind === "archive")).toHaveLength(2);
  assert.deepEqual(archives(), [{ archived: true }, { archived: false }]);
  assert.equal(chats.find((chat) => chat.id === rent)?.archived_at, null, "the Engine keeps the chat restored");
  await expect(chatRow(page, "What is the example rent?")).toBeVisible();
  await expect(page.locator("#docChats").getByRole("button", { name: "Undo" })).toHaveCount(0);
  assert.deepEqual(errors, []);
});

test("A search started while Older chats loads keeps only matching chats when the older page lands", async (t) => {
  const { page, arrived, hold, errors } = await docPage(t, { pageSize: 2 });
  await expect.poll(() => names(page)).toEqual(["Summarize the example lease.", "Which example clinics are open?"]);
  const release = hold("older");
  const older = page.waitForResponse((response) => new URL(response.url()).searchParams.has("before"));
  await page.getByRole("button", { name: "Older chats" }).click();
  await expect.poll(() => arrived).toContain("older");
  await page.getByRole("searchbox", { name: "Search chats" }).fill("clinic");
  await expect.poll(() => names(page)).toEqual(["Which example clinics are open?"]);
  release();
  await settled(page, older);
  assert.deepEqual(await names(page), ["Which example clinics are open?"], "the older page stays out of the search");
  await expect(page.getByRole("button", { name: "Older chats" })).toHaveCount(0);
  assert.deepEqual(errors, []);
});

test("Renaming the open chat from the header during a search keeps chats that do not match out of the results", async (t) => {
  const { page, errors } = await docPage(t);
  const query = "clinic";
  await page.getByRole("searchbox", { name: "Search chats" }).fill(query);
  await expect.poll(() => names(page)).toEqual(["Which example clinics are open?"]);
  const name = page.getByRole("textbox", { name: "Chat name" });

  const renamed = page.waitForResponse(reread(lease, query));
  await page.locator("#docTitle").getByRole("button", { name: "Summarize the example lease." }).click();
  await name.fill("Example lease");
  await name.press("Enter");
  await settled(page, renamed);
  await expect(page.locator("#docTitle")).toContainText("Example lease");
  assert.deepEqual(await names(page), ["Which example clinics are open?"], "the open chat does not match the search");

  const matching = page.waitForResponse(reread(lease, query));
  await page.locator("#docTitle").getByRole("button", { name: "Example lease" }).click();
  await name.fill("Example clinic lease");
  await name.press("Enter");
  await matching;
  await expect.poll(() => names(page)).toEqual(["Example clinic lease", "Which example clinics are open?"]);
  assert.deepEqual(errors, []);
});

for (const [where, options] of [
  ["an archived chat", { seed: edit(rent, { archived_at: "2026-01-04T15:00:00Z", unseen: true }) }],
  ["a chat past the first page", { pageSize: 2, seed: edit(rent, { unseen: true }) }],
] as const)
  test(`Opening ${where} with an unread answer marks it seen`, async (t) => {
    const { page, changes, errors } = await docPage(t, { ...options, open: { chat: rent } });
    await expect.poll(() => changes).toContainEqual({ id: rent, kind: "seen", body: { unseen: false } });
    await expect(page.locator("#docTitle")).toContainText("What is the example rent?");
    assert.deepEqual(errors, []);
  });

test("A saved Archive whose reread fails stays archived with Undo", async (t) => {
  const { page, chats, failRereads, errors } = await docPage(t);
  failRereads();
  const failed = page.waitForResponse(reread(rent, null));
  await rowAction(page, "What is the example rent?", "Archive chat");
  await settled(page, failed);
  assert.notEqual(chats.find((chat) => chat.id === rent)?.archived_at, null, "the Engine saved the archive");
  await expect(chatRow(page, "What is the example rent?")).toHaveCount(0);
  await expect(page.locator("#docChats").getByRole("button", { name: "Undo" })).toBeVisible();
  await expect(page.locator("#docChats").getByText("Chat could not be changed", { exact: true })).toHaveCount(0);
  assert.deepEqual(
    errors.filter((error) => !error.includes("status of 503")),
    [],
  );
});

test("A shared copy keeps its own view while the sidebar searches and shows archived chats", async (t) => {
  const { page, errors } = await docPage(t, {
    open: { share: shareId },
    seed: edit(clinic, { archived_at: "2026-01-04T15:00:00Z" }),
  });
  await expect.poll(() => names(page)).toEqual(["Summarize the example lease.", "What is the example rent?"]);
  const search = page.getByRole("searchbox", { name: "Search chats" });
  await search.fill("rent");
  await expect.poll(() => names(page)).toEqual(["What is the example rent?"]);
  await search.press("Escape");
  await expect.poll(() => names(page)).toEqual(["Summarize the example lease.", "What is the example rent?"]);
  await page.getByRole("button", { name: "Archived", exact: true }).click();
  await expect.poll(() => names(page)).toEqual(["Which example clinics are open?"]);
  await expect(page.getByRole("region", { name: "Shared conversation" })).toBeVisible();
  await expect(page.getByLabel("Question for Doc")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Flag mistake" })).toHaveCount(0);
  assert.deepEqual(errors, []);
});

for (const theme of ["light", "dark"] as const)
  test(`The ${theme} phone drawer searches, renames, pins, archives and marks unread with 44px targets and keeps the draft`, async (t) => {
    const { page, changes, errors } = await docPage(t, { mobile: true, theme });
    const composer = page.getByLabel("Question for Doc");
    await composer.fill("Example drafted question");
    await page.getByRole("button", { name: "Recent chats", exact: true }).click();
    const drawer = page.locator("#docChats");
    const search = drawer.getByRole("searchbox", { name: "Search chats" });
    await expect(search).toBeVisible();
    await animationsSettled(page);
    const menu = chatRow(page, "What is the example rent?").getByRole("button", { name: "Chat actions" });
    for (const target of [menu, drawer.getByRole("button", { name: "Archived", exact: true })]) {
      const box = await target.boundingBox();
      assert.ok(box && box.height >= 44 && box.width >= 44, "touch targets stay 44px");
    }

    await search.fill("rent");
    await expect.poll(() => names(page)).toEqual(["What is the example rent?"]);
    await search.press("Escape");
    await expect(drawer).toHaveAttribute("data-open");
    await rowAction(page, "What is the example rent?", "Pin chat");
    await rowAction(page, "What is the example rent?", "Rename chat");
    const name = drawer.getByRole("textbox", { name: "Chat name" });
    await name.fill("Example rent");
    await name.press("Escape");
    await expect(drawer).toHaveAttribute("data-open");
    await rowAction(page, "What is the example rent?", "Mark unread");
    await rowAction(page, "Which example clinics are open?", "Archive chat");
    await expect(drawer.getByRole("button", { name: "Undo" })).toBeVisible();
    await expect.poll(() => changes.map(({ kind }) => kind)).toEqual(["seen", "pin", "seen", "archive"]);
    await page.keyboard.press("Escape");
    await expect(drawer).not.toHaveAttribute("data-open");
    await expect(composer).toHaveValue("Example drafted question");
    assert.deepEqual(errors, []);
  });

const without503 = (errors: string[]) => errors.filter((error) => !error.includes("status of 503"));

test("Older chats that fail after the partner moves to a search leave the chat usable", async (t) => {
  const { page, arrived, hold, errors } = await docPage(t, { pageSize: 2, failOlder: true });
  const release = hold("older");
  const older = page.waitForResponse((response) => new URL(response.url()).searchParams.has("before"));
  await page.getByRole("button", { name: "Older chats" }).click();
  await expect.poll(() => arrived).toContain("older");
  await page.getByRole("searchbox", { name: "Search chats" }).fill("clinic");
  await expect.poll(() => names(page)).toEqual(["Which example clinics are open?"]);
  release();
  await settled(page, older);
  await expect(page.getByRole("button", { name: "Retry loading" })).toHaveCount(0);
  await expect(page.getByText("Chats couldn’t be loaded.")).toHaveCount(0);
  await page.getByLabel("Question for Doc").fill("Example follow-up");
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  assert.deepEqual(without503(errors), []);
});

test("Clearing a name that a search matched shows the first question in the header", async (t) => {
  const { page, errors } = await docPage(t, { seed: edit(lease, { custom_title: "Example orchid" }) });
  await page.getByRole("searchbox", { name: "Search chats" }).fill("orchid");
  await expect.poll(() => names(page)).toEqual(["Example orchid"]);
  const name = page.getByRole("textbox", { name: "Chat name" });
  await page.locator("#docTitle").getByRole("button", { name: "Example orchid" }).click();
  await name.fill("");
  await name.press("Enter");
  await expect(page.locator("#docTitle")).toContainText("Summarize the example lease.");
  await expect(page.locator("#docChats").getByText("No chats match", { exact: true })).toBeVisible();
  assert.deepEqual(errors, []);
});

test("A shared copy says No chats match and No archived chats in the sidebar", async (t) => {
  const { page, errors } = await docPage(t, { open: { share: shareId } });
  await expect.poll(() => names(page)).toHaveLength(3);
  await page.getByRole("searchbox", { name: "Search chats" }).fill("no such example");
  await expect(page.locator("#docChats").getByText("No chats match", { exact: true })).toBeVisible();
  await page.getByRole("searchbox", { name: "Search chats" }).press("Escape");
  await page.getByRole("button", { name: "Archived", exact: true }).click();
  await expect(page.locator("#docChats").getByText("No archived chats", { exact: true })).toBeVisible();
  assert.deepEqual(errors, []);
});

test("A refused rename after the partner moves to a search keeps the row out of that search", async (t) => {
  const { page, arrived, hold, errors } = await docPage(t, { failChanges: true });
  const release = hold("title");
  await rowAction(page, "What is the example rent?", "Rename chat");
  const name = page.getByRole("textbox", { name: "Chat name" });
  await name.fill("Example rent");
  await name.press("Enter");
  await expect.poll(() => arrived).toContain("title");
  await page.getByRole("searchbox", { name: "Search chats" }).fill("clinic");
  await expect.poll(() => names(page)).toEqual(["Which example clinics are open?"]);
  release();
  await expect(page.locator("#docChats").getByText("Chat could not be changed", { exact: true })).toBeVisible();
  assert.deepEqual(await names(page), ["Which example clinics are open?"]);
  assert.deepEqual(without503(errors), []);
});

test("A search read from before a rename never brings back the old name", async (t) => {
  const query = "orchid";
  const { page, searches, errors, releaseSearch } = await docPage(t, {
    heldSearch: query,
    seed: edit(rent, { custom_title: "Orchid rent" }),
  });
  const first = page.waitForRequest((request) => new URL(request.url()).searchParams.get("q") === query);
  await page.getByRole("searchbox", { name: "Search chats" }).fill(query);
  await expect.poll(() => searches).toEqual([query]);
  const renamed = page.waitForResponse(reread(rent, query));
  await rowAction(page, "Orchid rent", "Rename chat");
  const name = page.getByRole("textbox", { name: "Chat name" });
  await name.fill("Violet rent");
  await name.press("Enter");
  await settled(page, renamed);
  await expect(page.locator("#docChats").getByText("No chats match", { exact: true })).toBeVisible();
  releaseSearch();
  await (await (await first).response())?.finished();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.deepEqual(await names(page), [], "the older search stays superseded");
  await expect(page.locator("#docChats").getByText("No chats match", { exact: true })).toBeVisible();
  assert.deepEqual(errors, []);
});
