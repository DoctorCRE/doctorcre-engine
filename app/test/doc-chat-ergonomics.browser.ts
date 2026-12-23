import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Page, Route, WebSocketRoute } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { chromium } from "./browser-harness.ts";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";

Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });

const chatId = "00000000-0000-4000-8000-000000000101";
const created_at = "2026-01-01T00:00:00Z";
const conversation = { id: chatId, title: "Which example deals are open?", created_at };
const tableAnswer = [
  "Two example deals are open.",
  "| Deal | Phase |\n| --- | --- |\n| Example Clinic | Research |\n| Sample Dental | Legal |",
  "Ask about **rent** next.",
].join("\n\n");
const visualTable = {
  kind: "table",
  title: "Example rents",
  columns: ["Suite", "Rent"],
  rows: [
    [{ text: "Suite A" }, { text: "$20" }],
    [{ text: "Suite B" }, { text: "$22" }],
  ],
};
const leaseAnswer = "The example lease runs ten years.\nRent rises 3% a year.";
const pngPixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

type TurnRow = Record<string, unknown> & { id: string; question: string };

function turnId(position: number) {
  return `00000000-0000-4000-8000-${String(200 + position).padStart(12, "0")}`;
}

function answered(position: number, question: string, text: string, visuals: unknown[] = []): TurnRow {
  return {
    id: turnId(position),
    idempotency_key: turnId(position),
    position,
    created_at,
    question,
    state: "answered",
    context: null,
    draft_review: null,
    waiting_reason: null,
    answer: { kind: "answer", text, sources: [], proposal: null, visuals },
    confirmation: null,
  };
}

function working(position: number, question: string): TurnRow {
  return { ...answered(position, question, ""), state: "working", answer: null };
}

const baseTurns = [
  answered(1, "Which example deals are open?", tableAnswer, [visualTable]),
  answered(2, "Summarize the example lease.", leaseAnswer),
];
const longTurns = Array.from({ length: 10 }, (_, index) =>
  answered(
    index + 3,
    `Example question ${index + 3}?`,
    Array(12)
      .fill(`Example answer line ${index + 3}.`)
      .join("\n"),
  ),
);

type Fixture = {
  title?: string;
  conversations?: Record<string, unknown>[];
  createdAt?: string;
  now?: string;
  turns?: () => TurnRow[];
  viewport?: { width: number; height: number };
  mobile?: boolean;
  theme?: "light" | "dark";
  chat?: boolean;
  platform?: string;
  init?: () => void;
};

async function docPage(
  t: TestContext,
  {
    turns = () => baseTurns,
    viewport,
    mobile,
    theme,
    chat = true,
    platform,
    init,
    title,
    conversations,
    createdAt,
    now,
  }: Fixture,
) {
  const chatRecord = { ...conversation, title: title ?? conversation.title, created_at: createdAt ?? created_at };
  const chatList = conversations ? [chatRecord, ...conversations] : [chatRecord];
  const asks: unknown[] = [];
  const requests: string[] = [];
  const unhandledRequests: string[] = [];
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: {
        async fetch(request: Request) {
          const { pathname: path, search } = new URL(request.url);
          const target = `${request.method} ${path}`;
          requests.push(target);
          if (path === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "joe-test" });
          if (path === "/api/engine/doc/conversations")
            return Response.json({ conversations: chatList, next_before: null });
          if (path === `/api/engine/doc/conversations/${chatId}`)
            return Response.json({ conversation: chatRecord, turns: turns() });
          if (path === "/api/engine/doc/shares") return Response.json({ shares: [] });
          if (path === "/api/engine/doc/link")
            return Response.json({ status: "ready", readiness_code: "doc_ready", backend: null });
          if (path === "/api/engine/doc/turns") {
            const ask = request.headers.get("content-type")?.startsWith("multipart/")
              ? JSON.parse(String((await request.formData()).get("ask")))
              : await request.json();
            asks.push(ask);
            return Response.json({
              conversation_id: chatId,
              turn: { ...answered(40, ask.question, "Example answer."), idempotency_key: ask.idempotency_key },
            });
          }
          unhandledRequests.push(target + search);
          return new Response(null, { status: 404 });
        },
      },
    },
  });
  const browser = await chromium.launch();
  const context = await browser.newContext({
    baseURL: server.origin,
    viewport: viewport ?? (mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }),
    ...(mobile && { isMobile: true, hasTouch: true }),
  });
  t.after(async () => {
    try {
      await context.close();
      await browser.close();
    } finally {
      await server.close();
    }
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.origin });
  const page = await context.newPage();
  if (now) await page.clock.setFixedTime(new Date(now));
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
  }, theme ?? "light");
  if (platform)
    await page.addInitScript((value) => {
      Object.defineProperty(Navigator.prototype, "platform", { configurable: true, get: () => value });
    }, platform);
  if (init) await page.addInitScript(init);
  const socket = Promise.withResolvers<WebSocketRoute>();
  await page.routeWebSocket("**/api/engine/live*", (route) => {
    route.onMessage((message) => {
      if (message === "ping") route.send("pong");
    });
    route.send(JSON.stringify({ type: "hello", epoch: "example", seq: 0 }));
    socket.resolve(route);
  });
  await page.goto(`${server.origin}/doc-chats?mode=live${chat ? `&chat=${chatId}` : ""}`);
  await expect(page.getByLabel("Question for Doc")).toBeEnabled();
  return {
    page,
    asks,
    requests,
    unhandledRequests,
    errors,
    async notice(id: string) {
      (await socket.promise).send(JSON.stringify({ type: "notice", topic: "doc_turn", id, seq: 1, version: null }));
    },
  };
}

function testState(page: Page) {
  return page.evaluate(() => JSON.stringify(Reflect.get(globalThis, "__docTest")));
}

const turn = (page: Page, question: string) =>
  page.getByRole("listitem").filter({ has: page.getByText(question, { exact: true }) });

const originScreen = "/settings?mode=live";

async function openDockedChat(page: Page) {
  await page.goto(originScreen);
  await expect(page.locator("#askDocLink")).toHaveAttribute("aria-keyshortcuts", "Alt+J");
  await page.keyboard.press("Alt+j");
  const panel = page.getByRole("dialog", { name: "Ask Doc" });
  await panel.getByRole("button", { name: "Recent chats" }).click();
  await panel.getByRole("link", { name: /Which example deals are open/ }).click();
  await expect(panel.getByLabel("Question for Doc")).toBeEnabled();
  return panel;
}

test("Ask Doc expands and collapses onto the same chat and its unsent question", async (t) => {
  const { page } = await docPage(t, {});
  const panel = await openDockedChat(page);
  const draft = "What should I ask about the example lease?";
  await panel.getByLabel("Question for Doc").fill(draft);
  const expand = panel.getByRole("link", { name: "Open full Ask Doc" });
  const destination = new URL((await expand.getAttribute("href")) ?? "", page.url());
  assert.equal(destination.searchParams.get("chat"), chatId);
  const currentScreen = `${originScreen}&view=connections`;
  await page.evaluate((path) => history.replaceState(history.state, "", path), currentScreen);
  await expand.click();
  await expect(page.getByLabel("Question for Doc")).toHaveValue(draft);
  await page.getByRole("button", { name: "Collapse to side panel" }).click({ timeout: 5_000 });
  await expect(page).toHaveURL(new URL(currentScreen, page.url()).href);
  await expect(panel).toBeVisible();
  await expect(panel.getByText("Summarize the example lease.")).toBeVisible();
  await expect(panel.getByLabel("Question for Doc")).toHaveValue(draft);
  await expect(expand).toHaveAttribute("href", new RegExp(`chat=${chatId}`));
  await page.reload();
  await expect(panel).toBeHidden();
});

test("A direct Ask Doc visit returns its new question to the last workspace screen", async (t) => {
  const { page } = await docPage(t, {});
  await page.goto(originScreen);
  await page.goto("/doc-chats?mode=live");
  const draft = "Review the example lease dates.";
  await page.getByLabel("Question for Doc").fill(draft);
  await page.getByRole("button", { name: "Collapse to side panel" }).click({ timeout: 5_000 });
  await expect(page).toHaveURL(new URL(originScreen, page.url()).href);
  await expect(page.getByRole("dialog", { name: "Ask Doc" }).getByLabel("Question for Doc")).toHaveValue(draft);
});

test("Ask Doc ignores an unsafe return destination even when a workspace screen was visited", async (t) => {
  const { page } = await docPage(t, {});
  await page.goto(originScreen);
  await page.goto(`/doc-chats?mode=live&chat=${chatId}&return_to=%2F%2Fevil.com`);
  const home = new URL("/", page.url()).href;
  await page.getByRole("button", { name: "Collapse to side panel" }).click({ timeout: 5_000 });
  await expect(page).toHaveURL(home);
});

test("Ask Doc honors an explicit workspace return destination", async (t) => {
  const { page } = await docPage(t, {});
  await page.goto(originScreen);
  const destination = `${originScreen}&view=connections`;
  await page.goto(`/doc-chats?${new URLSearchParams({ mode: "live", chat: chatId, return_to: destination })}`);
  await page.getByRole("button", { name: "Collapse to side panel" }).click();
  await expect(page).toHaveURL(new URL(destination, page.url()).href);
  await expect(page.getByRole("dialog", { name: "Ask Doc" }).getByText("Summarize the example lease.")).toBeVisible();
});

test("Ask Doc pops out from the dock and full page, with standalone chrome and a chat drawer", async (t) => {
  const { page } = await docPage(t, {});
  const panel = await openDockedChat(page);
  const draft = "Review the example lease dates.";
  await panel.getByLabel("Question for Doc").fill(draft);
  for (const source of [panel, page]) {
    if (source === page) await page.goto(`/doc-chats?mode=live&chat=${chatId}`);
    const [popup] = await Promise.all([
      page.waitForEvent("popup", { timeout: 10_000 }),
      source.getByRole("button", { name: "Pop out" }).click({ timeout: 5_000 }),
    ]);
    await popup.setViewportSize({ width: 560, height: 820 });
    const address = new URL(popup.url());
    assert.equal(address.pathname, "/doc-chats");
    assert.equal(address.searchParams.get("chat"), chatId);
    assert.equal(address.searchParams.get("popout"), "1");
    assert.equal(await popup.evaluate(() => window.opener === null), true);
    await expect(popup.getByText("Summarize the example lease.")).toBeVisible();
    await expect(popup.getByLabel("Question for Doc")).toHaveValue(draft);
    await expect(popup.locator("#appShell")).toHaveCSS("display", "none");
    await expect(popup.locator("#appStatusLine")).toHaveCSS("display", "none");
    await expect(popup.getByRole("button", { name: "Collapse to side panel" })).toHaveCount(0);
    const width = source === panel ? 320 : 390;
    await popup.setViewportSize({ width, height: 820 });
    await expect.poll(async () => (await popup.locator("main").boundingBox())?.width).toBe(width);
    await popup.getByRole("button", { name: "Recent chats" }).click();
    await expect(popup.getByRole("complementary", { name: "Chats" })).toBeVisible();
    await popup
      .getByRole("complementary", { name: "Chats" })
      .getByRole("link", { name: /Which example deals are open/ })
      .click();
    await expect(popup).toHaveURL(/popout=1/);
    const fullApp = popup.getByRole("link", { name: "Open in full app" });
    await fullApp.click();
    await expect(popup).not.toHaveURL(/popout=1/);
    await expect(popup.getByRole("button", { name: "Collapse to side panel" })).toBeVisible();
    await expect(popup.getByLabel("Question for Doc")).toHaveValue(draft);
    await expect(popup.getByRole("navigation", { name: "Phone navigation" })).toBeVisible();
    await expect(panel).toBeHidden();
    await popup.close();
  }
});

test("A blocked pop-out leaves Ask Doc and the unsent question in the dock", async (t) => {
  const { page } = await docPage(t, {});
  const panel = await openDockedChat(page);
  await page.evaluate(() => {
    window.open = () => null;
  });
  await panel.getByLabel("Question for Doc").fill("An unsent question");
  await panel.getByRole("button", { name: "Pop out" }).click({ timeout: 5_000 });
  await expect(panel.getByText("Allow pop-ups to open Ask Doc in a new window.")).toBeVisible();
  await expect(panel.getByLabel("Question for Doc")).toHaveValue("An unsent question");
});

test("Copy answer and Copy table put Outlook-ready tables and clean text on the clipboard", async (t) => {
  const { page, errors } = await docPage(t, {});
  const first = turn(page, "Which example deals are open?");
  await first.getByRole("button", { name: "Copy answer" }).click();
  await expect(first.getByText("Copied", { exact: true })).toBeVisible();
  const answerClip = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    if (!item) throw Error("Clipboard is empty");
    return {
      plain: await (await item.getType("text/plain")).text(),
      html: await (await item.getType("text/html")).text(),
    };
  });
  assert.equal(answerClip.plain, tableAnswer.replace("**rent**", "rent"));
  assert.match(
    answerClip.html,
    /<table><thead><tr><th scope="col">Deal<\/th><th scope="col">Phase<\/th><\/tr><\/thead>/,
  );
  assert.match(answerClip.html, /<td>Sample Dental<\/td><td>Legal<\/td>/);
  assert.match(answerClip.html, /<p>Ask about <strong>rent<\/strong> next\.<\/p>/);
  await expect(first.getByText("Copied", { exact: true })).toHaveCount(0);

  const tables = first.getByRole("button", { name: "Copy table" });
  await expect(tables).toHaveCount(2);
  const clipboardText = () => page.evaluate(() => navigator.clipboard.readText());
  await tables.nth(0).click();
  await expect.poll(clipboardText).toBe("Deal\tPhase\nExample Clinic\tResearch\nSample Dental\tLegal");
  await tables.nth(1).click();
  await expect.poll(clipboardText).toBe("Suite\tRent\nSuite A\t$20\nSuite B\t$22");
  const visualHtml = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return item ? (await item.getType("text/html")).text() : "";
  });
  assert.match(visualHtml, /<th scope="col">Suite<\/th>.*<td>Suite B<\/td><td>\$22<\/td>/s);
  await expect(turn(page, "Summarize the example lease.").getByRole("button", { name: "Copy table" })).toHaveCount(0);
  assert.deepEqual(errors, []);
});

test("Find in chat counts loaded matches, steps through them and returns focus", async (t) => {
  const { page, errors } = await docPage(t, {});
  const composer = page.getByLabel("Question for Doc");
  await composer.focus();
  await page.keyboard.press("ControlOrMeta+F");
  const find = page.getByRole("textbox", { name: "Find in chat" });
  await expect(find).toBeFocused();
  await expect(page.getByRole("button", { name: "Share read-only copy" })).toHaveCount(0);
  await find.fill("example");
  const count = page.locator(".doc-chat__find [role=status]");
  await expect(count).toHaveText("1 of 6");
  assert.equal(await page.evaluate(() => CSS.highlights.get("doc-find")?.size), 6);
  await find.press("Enter");
  await expect(count).toHaveText("2 of 6");
  await find.press("Shift+Enter");
  await find.press("Shift+Enter");
  await expect(count).toHaveText("6 of 6");
  await page.getByRole("button", { name: "Next match" }).click();
  await expect(count).toHaveText("1 of 6");
  await find.fill("rent rises");
  await expect(count).toHaveText("1 of 1");
  await find.fill("Suite B");
  await expect(count).toHaveText("1 of 1");
  await turn(page, "Which example deals are open?").getByRole("button", { name: "Copy answer" }).click();
  await find.fill("Copied");
  await expect(count).toHaveText("0 matches");
  await find.fill("no such words");
  await expect(count).toHaveText("0 matches");
  await expect(page.getByRole("button", { name: "Next match" })).toBeDisabled();
  await find.press("Escape");
  await expect(find).toHaveCount(0);
  await expect(composer).toBeFocused();
  assert.equal(await page.evaluate(() => CSS.highlights.has("doc-find")), false);
  await expect(page.getByRole("button", { name: "Share read-only copy" })).toBeVisible();
  await page.getByRole("button", { name: "Find in chat" }).click();
  await expect(find).toBeFocused();
  await page.getByRole("button", { name: "Close find" }).click();
  await expect(page.getByRole("button", { name: "Find in chat" })).toBeFocused();
  assert.deepEqual(errors, []);
});

test("Find in chat falls back to scrolling to the turn without highlight support", async (t) => {
  const { page } = await docPage(t, {
    turns: () => [...baseTurns, ...longTurns],
    init: () => Reflect.deleteProperty(globalThis, "Highlight"),
  });
  const pane = page.locator(".doc-chat__scroll");
  await page.keyboard.press("ControlOrMeta+F");
  await page.getByRole("textbox", { name: "Find in chat" }).fill("lease runs");
  await expect(page.locator(".doc-chat__find [role=status]")).toHaveText("1 of 1");
  await expect(turn(page, "Summarize the example lease.")).toBeInViewport();
  assert.ok((await pane.evaluate((element) => element.scrollTop)) < -100);
});

test("ArrowUp and ArrowDown step through every earlier question and back to the draft", async (t) => {
  const { page } = await docPage(t, {});
  const composer = page.getByLabel("Question for Doc");
  await composer.focus();
  await composer.press("ArrowUp");
  await expect(composer).toHaveValue("Summarize the example lease.");
  await composer.evaluate((box: HTMLTextAreaElement) => box.setSelectionRange(0, 0));
  await composer.press("ArrowUp");
  await expect(composer).toHaveValue("Which example deals are open?");
  await composer.press("ArrowDown");
  await expect(composer).toHaveValue("Summarize the example lease.");
  await composer.press("ArrowDown");
  await expect(composer).toHaveValue("");
  await composer.fill("Half typed");
  await composer.evaluate((box: HTMLTextAreaElement) => box.setSelectionRange(0, 0));
  await composer.press("ArrowUp");
  await expect(composer).toHaveValue("Summarize the example lease.");
  await composer.press("ArrowDown");
  await expect(composer).toHaveValue("Half typed");
});

test("Recalling an earlier question keeps the unsent draft for a reload", async (t) => {
  const { page } = await docPage(t, {});
  const composer = page.getByLabel("Question for Doc");
  await composer.fill("Half typed");
  await composer.evaluate((box: HTMLTextAreaElement) => box.setSelectionRange(0, 0));
  await composer.press("ArrowUp");
  await expect(composer).toHaveValue("Summarize the example lease.");
  await page.reload();
  await expect(composer).toHaveValue("Half typed");
});

test("Selecting answer text offers Ask about this and quotes it without sending", async (t) => {
  const { page, asks, errors } = await docPage(t, {});
  const reply = turn(page, "Summarize the example lease.").getByText("The example lease runs ten years.", {
    exact: true,
  });
  const box = await reply.boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + 1, box.y + 4);
  await page.mouse.down();
  await page.mouse.move(box.x + 120, box.y + 6, { steps: 4 });
  await expect(page.getByRole("button", { name: "Ask about this" })).toHaveCount(0);
  await page.mouse.up();
  const chip = page.getByRole("button", { name: "Ask about this" });
  await expect(chip).toBeVisible();
  const chipBox = await chip.boundingBox();
  assert.ok(chipBox && chipBox.x >= 0 && chipBox.x + chipBox.width <= 1440 && chipBox.y + chipBox.height <= 900);
  const selected = await page.evaluate(() => document.getSelection()?.toString().trim() ?? "");
  assert.ok(selected.length > 0 && leaseAnswer.startsWith(selected));
  await page.getByLabel("Question for Doc").fill("What does this mean?");
  await reply.evaluate((element) => {
    const text = element.firstChild;
    if (!text) throw Error("Missing answer text");
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 33);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
  });
  await chip.click();
  const composer = page.getByLabel("Question for Doc");
  await expect(composer).toHaveValue("> The example lease runs ten years.\n\nWhat does this mean?");
  await expect(composer).toBeFocused();
  await expect(chip).toHaveCount(0);
  assert.deepEqual(asks, []);
  await page.evaluate(() => {
    const text = document.querySelector(".doc-chat__question")?.firstChild;
    if (!text) throw Error("Missing question text");
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
  });
  await expect(chip).toHaveCount(0);
  assert.deepEqual(errors, []);
});

test("A phone selection in an answer offers the quote chip inside the screen", async (t) => {
  const { page } = await docPage(t, { mobile: true });
  await page.evaluate(() => {
    const text = document.querySelector(".doc-chat__answer .doc-chat__reply")?.firstChild;
    if (!text) throw Error("Missing answer text");
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 27);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
  });
  const chip = page.getByRole("button", { name: "Ask about this" });
  await expect(chip).toBeVisible();
  const chipBox = await chip.boundingBox();
  assert.ok(chipBox && chipBox.x >= 0 && chipBox.x + chipBox.width <= 390 && chipBox.height >= 44);
  await chip.tap();
  await expect(page.getByLabel("Question for Doc")).toHaveValue("> Two example deals are open.\n\n");
});

test("opening a chat with a tall latest turn keeps its answer above the composer", async (t) => {
  const question = "What happened with the example lease?";
  const answer = Array(65).fill("Example lease review detail.").join("\n");
  const { page } = await docPage(t, { turns: () => [...baseTurns, answered(3, question, answer)] });
  const pane = await page.locator(".doc-chat__scroll").boundingBox();
  const latest = await turn(page, question).boundingBox();
  assert.ok(pane && latest && latest.height > pane.height);
  assert.ok(
    latest.y + latest.height <= pane.y + pane.height + 1 && latest.y + latest.height > pane.y,
    "the tall latest turn stays anchored above the composer",
  );
});

test("a working chat's weekday fits before its status and menu at 1280×640", async (t) => {
  const { page } = await docPage(t, {
    viewport: { width: 1280, height: 640 },
    createdAt: "2026-01-01T18:00:00Z",
    now: "2026-01-05T18:00:00Z",
    turns: () => [working(1, "Review the example lease.")],
  });
  const row = page.locator(".doc-chat__chat-row").filter({ has: page.locator("[aria-current=page]") });
  const time = row.locator("time");
  await expect(time).toHaveText("Thu");
  const bounds = await row.evaluate(async (node) => {
    await document.fonts.ready;
    const title = node.querySelector(".doc-chat__chat-name");
    const time = node.querySelector("time");
    const mark = node.querySelector(".doc-chat__chat-mark[data-mark=working]");
    const menu = node.querySelector(".doc-chat__row-menu");
    if (!title || !time || !mark || !menu) throw Error("Missing title, weekday, working status or row menu");
    const titlePad = parseFloat(getComputedStyle(title).paddingInlineEnd);
    return {
      titleTextRight: title.getBoundingClientRect().right - titlePad,
      timeLeft: time.getBoundingClientRect().left,
      timeRight: time.getBoundingClientRect().right,
      markLeft: mark.getBoundingClientRect().left,
      markRight: mark.getBoundingClientRect().right,
      menuLeft: menu.getBoundingClientRect().left,
      timeWidth: time.clientWidth,
      textWidth: time.scrollWidth,
    };
  });
  assert.ok(bounds.timeLeft - bounds.titleTextRight >= 12, JSON.stringify(bounds));
  assert.ok(bounds.timeRight <= bounds.markLeft, JSON.stringify(bounds));
  assert.ok(bounds.menuLeft >= bounds.markRight, JSON.stringify(bounds));
  assert.ok(bounds.textWidth <= bounds.timeWidth, JSON.stringify(bounds));
});

test("the Doc speaker row never draws a hairline at 1280×640", async (t) => {
  const question = "What happened with the example lease?";
  const answer = Array(65).fill("Example lease review detail.").join("\n");
  const { page } = await docPage(t, {
    viewport: { width: 1280, height: 640 },
    turns: () => [answered(1, question, answer)],
  });
  const pane = page.locator(".doc-chat__scroll");
  const row = turn(page, question).locator(".doc-chat__speaker-row");
  const hairline = () => row.evaluate((node) => getComputedStyle(node, "::after").content);
  await pane.evaluate((node) => node.scrollTo({ top: -node.scrollHeight }));
  await expect.poll(hairline).toBe("none");
  await pane.evaluate((node) => node.scrollBy({ top: 240 }));
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
  assert.equal(await hairline(), "none");
  const [rowBox, paneBox, band] = await Promise.all([
    row.boundingBox(),
    pane.boundingBox(),
    row.evaluate((node) => {
      const style = getComputedStyle(node);
      const probe = document.createElement("span");
      probe.style.backgroundColor = "var(--bg-sheet)";
      node.append(probe);
      const sheet = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return { backgroundColor: style.backgroundColor, backgroundImage: style.backgroundImage, sheet };
    }),
  ]);
  assert.ok(rowBox && paneBox && Math.abs(rowBox.y - paneBox.y) <= 0.5);
  assert.equal(band.backgroundColor, band.sheet);
  assert.equal(band.backgroundImage, "none");
});

test("desktop chat row menus stay visible in quiet ink and brighten on hover or focus", async (t) => {
  const otherTitle = "Summarize the example lease.";
  const { page } = await docPage(t, {
    viewport: { width: 1440, height: 900 },
    conversations: [{ id: "00000000-0000-4000-8000-000000000102", title: otherTitle, created_at }],
  });
  const selectedRow = page.locator(".doc-chat__chat-row").filter({ has: page.locator("[aria-current=page]") });
  const unselectedRow = page.locator(".doc-chat__chat-row").filter({ hasText: otherTitle });
  const state = (row: typeof selectedRow) =>
    row.locator(".doc-chat__row-menu").evaluate((node) => ({
      visible: node.checkVisibility(),
      color: getComputedStyle(node).color,
    }));
  const fg1 = await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--fg-1)";
    document.body.append(probe);
    const value = getComputedStyle(probe).color;
    probe.remove();
    return value;
  });
  const selectedRest = await state(selectedRow);
  const unselectedRest = await state(unselectedRow);
  assert.equal(selectedRest.visible, true);
  assert.equal(unselectedRest.visible, true);
  assert.notEqual(unselectedRest.color, selectedRest.color);
  await selectedRow.hover();
  await expect(selectedRow.locator(".doc-chat__row-menu")).toHaveCSS("color", fg1);
  await unselectedRow.hover();
  const menu = unselectedRow.locator(".doc-chat__row-menu");
  await expect(menu).toHaveCSS("color", fg1);
  assert.equal((await state(unselectedRow)).visible, true);
  await page.mouse.move(0, 0);
  await expect(menu).toHaveCSS("color", unselectedRest.color);
  await unselectedRow.getByRole("link").first().focus();
  await expect(menu).toHaveCSS("color", fg1);
  assert.equal((await state(unselectedRow)).visible, true);
  await page.keyboard.press("Tab");
  const actionsButton = unselectedRow.getByRole("button", { name: "Chat actions" });
  await expect(actionsButton).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(unselectedRow.getByRole("group", { name: "Chat actions" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(unselectedRow.getByRole("group", { name: "Chat actions" })).toHaveCount(0);
  await expect(actionsButton).toBeFocused();
});

test("desktop record header puts topic before record and uses a compact Share button", async (t) => {
  const title = "Example Practice · Compare renewal options";
  const { page } = await docPage(t, {
    viewport: { width: 1440, height: 900 },
    title,
  });
  const header = await page.locator(".doc-chat__title").evaluate((node) => {
    const topic = node.querySelector(".doc-chat__title-topic");
    const lead = node.querySelector(".doc-chat__title-lead");
    if (!topic || !lead) throw Error("Missing topic or lead in header");
    const tokenColor = (name: string) => {
      const probe = document.createElement("span");
      probe.style.color = `var(${name})`;
      node.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    };
    return {
      topicLeft: topic.getBoundingClientRect().left,
      leadLeft: lead.getBoundingClientRect().left,
      topicColor: getComputedStyle(topic).color,
      leadColor: getComputedStyle(lead).color,
      fg1: tokenColor("--fg-1"),
      fg3: tokenColor("--fg-3"),
    };
  });
  assert.ok(header.topicLeft < header.leadLeft, JSON.stringify(header));
  assert.equal(header.topicColor, header.fg1);
  assert.equal(header.leadColor, header.fg3);
  const share = page.getByRole("button", { name: "Share read-only copy" });
  await expect(share).toHaveText("Share");
  const shareBox = await share.boundingBox();
  assert.ok(shareBox && shareBox.width < 100, JSON.stringify(shareBox));
});

test("answer sources render as a quiet line while clarification matches keep their chip fill", async (t) => {
  const dealA = "00000000-0000-4000-8000-000000000301";
  const dealB = "00000000-0000-4000-8000-000000000302";
  const answerTurn = {
    ...answered(1, "Summarize Example Dental.", "The lease runs ten years."),
    answer: {
      kind: "answer",
      text: "The lease runs ten years.",
      sources: [{ ref: { kind: "deal", id: dealA }, label: "Example Dental", href: `/deals?deal=${dealA}` }],
      proposal: null,
      visuals: [],
    },
  };
  const clarificationTurn = {
    ...answered(2, "Check renewal terms.", "Which deal did you mean?"),
    answer: {
      kind: "clarification",
      text: "Which deal did you mean?",
      sources: [
        { ref: { kind: "deal", id: dealA }, label: "Example Dental", href: `/deals?deal=${dealA}` },
        { ref: { kind: "deal", id: dealB }, label: "Sample Clinic", href: `/deals?deal=${dealB}` },
      ],
      proposal: null,
      visuals: [],
    },
  };
  const desktop = await docPage(t, {
    viewport: { width: 1440, height: 900 },
    turns: () => [answerTurn, clarificationTurn],
  });
  const desktopSources = await desktop.page.evaluate(() => {
    const answerLink = document.querySelector(".doc-chat__sources:not(.doc-chat__sources--matches) a");
    const matchLink = document.querySelector(".doc-chat__sources--matches a");
    if (!answerLink || !matchLink) throw Error("Missing answer or clarification source link");
    const probe = document.createElement("span");
    probe.style.color = "var(--fg-3)";
    answerLink.append(probe);
    const fg3 = getComputedStyle(probe).color;
    probe.remove();
    const answerStyle = getComputedStyle(answerLink);
    const matchStyle = getComputedStyle(matchLink);
    return {
      answerBg: answerStyle.backgroundColor,
      answerColor: answerStyle.color,
      fg3,
      answerHeight: answerLink.getBoundingClientRect().height,
      matchBg: matchStyle.backgroundColor,
    };
  });
  assert.equal(desktopSources.answerBg, "rgba(0, 0, 0, 0)");
  assert.equal(desktopSources.answerColor, desktopSources.fg3);
  assert.ok(desktopSources.answerHeight >= 24, JSON.stringify(desktopSources));
  assert.notEqual(desktopSources.matchBg, "rgba(0, 0, 0, 0)");

  const phone = await docPage(t, {
    mobile: true,
    turns: () => [answerTurn],
  });
  const phoneHeight = await phone.page
    .locator(".doc-chat__sources:not(.doc-chat__sources--matches) a")
    .first()
    .evaluate((node) => node.getBoundingClientRect().height);
  assert.ok(phoneHeight >= 44, `phone source link height ${phoneHeight}`);
});

test("Jump to latest shows while an answer arrives off screen and after it lands unseen", async (t) => {
  let done = false;
  const pending = working(13, "Example question 13?");
  const finished = answered(13, "Example question 13?", "Example answer 13.");
  const { page, notice } = await docPage(t, {
    turns: () => [...baseTurns, ...longTurns, done ? finished : pending],
  });
  const pane = page.locator(".doc-chat__scroll");
  const jump = page.getByRole("button", { name: "Jump to latest" });
  await expect(jump).toHaveCount(0);
  await pane.evaluate((element) => element.scrollTo({ top: -3000 }));
  await expect(jump).toBeVisible();
  const paneBox = await pane.boundingBox();
  const jumpBox = await jump.boundingBox();
  assert.ok(paneBox && jumpBox && jumpBox.y + jumpBox.height <= paneBox.y + paneBox.height);
  await jump.click();
  await expect(jump).toHaveCount(0);
  await expect.poll(() => pane.evaluate((element) => Math.abs(element.scrollTop))).toBeLessThan(65);

  await pane.evaluate((element) => element.scrollTo({ top: -3000 }));
  await expect(jump).toBeVisible();
  done = true;
  await notice(pending.id);
  await expect(turn(page, "Example question 13?").getByRole("button", { name: "Copy answer" })).toHaveCount(1);
  await expect(jump).toBeVisible();
  await pane.evaluate((element) => element.scrollTo({ top: 0 }));
  await expect(jump).toHaveCount(0);
  await pane.evaluate((element) => element.scrollTo({ top: -3000 }));
  await expect(jump).toHaveCount(0);
});

function hiddenTabAndNotices() {
  let hidden = false;
  const notices: { title: string; body: string | undefined }[] = [];
  const state = { notices, asks: 0, focus: 0 };
  Object.defineProperty(globalThis, "__docTest", { value: state });
  Object.defineProperty(Document.prototype, "hidden", { configurable: true, get: () => hidden });
  Object.defineProperty(Document.prototype, "visibilityState", {
    configurable: true,
    get: () => (hidden ? "hidden" : "visible"),
  });
  Object.defineProperty(globalThis, "__setHidden", {
    value: (value: boolean) => {
      hidden = value;
      document.dispatchEvent(new Event("visibilitychange"));
    },
  });
  class ExampleNotification {
    static permission = localStorage.getItem("example-notice-permission") ?? "default";
    static async requestPermission() {
      state.asks += 1;
      ExampleNotification.permission = "granted";
      return "granted";
    }
    onclick: (() => void) | null = null;
    constructor(title: string, options?: { body?: string }) {
      state.notices.push({ title, body: options?.body });
      Object.defineProperty(globalThis, "__lastNotice", { configurable: true, value: this });
    }
    close() {}
  }
  Object.defineProperty(globalThis, "Notification", { configurable: true, value: ExampleNotification });
  window.focus = () => {
    state.focus += 1;
  };
}

test("Doc asks to notify only after the first sent question", async (t) => {
  const { page } = await docPage(t, { chat: false, init: hiddenTabAndNotices });
  assert.equal(JSON.parse(await testState(page)).asks, 0);
  await page.getByLabel("Question for Doc").fill("Which example deals are open?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Example answer.")).toBeVisible();
  assert.equal(JSON.parse(await testState(page)).asks, 1);
});

test("An answer finishing in a hidden tab counts in the title and notifies without its text", async (t) => {
  let done = false;
  const pending = working(3, "What is the example rent?");
  const finished = answered(3, "What is the example rent?", "Example Clinic pays $20 a foot.");
  const { page } = await docPage(t, {
    turns: () => [...baseTurns, done ? finished : pending],
    init: () => {
      localStorage.setItem("example-notice-permission", "granted");
    },
  });
  await page.addInitScript(hiddenTabAndNotices);
  await page.clock.install();
  await page.reload();
  await expect(page.getByText("What is the example rent?")).toBeVisible();
  const title = await page.title();
  await page.evaluate(() => Reflect.get(globalThis, "__setHidden")(true));
  done = true;
  await page.clock.fastForward(20_000);
  await expect(page).toHaveTitle(`(1) ${title}`);
  const state = JSON.parse(await testState(page));
  assert.deepEqual(state.notices, [{ title: "Answer ready", body: "Ask Doc" }]);
  assert.equal(state.asks, 0);
  await page.evaluate(() => Reflect.get(Reflect.get(globalThis, "__lastNotice"), "onclick")());
  assert.equal(JSON.parse(await testState(page)).focus, 1);
  await page.evaluate(() => Reflect.get(globalThis, "__setHidden")(false));
  await expect(page).toHaveTitle(title);
  await expect(page.getByText("Example Clinic pays $20 a foot.")).toBeVisible();
});

function workerOnlyNotices(registered: boolean) {
  const shown: unknown[] = [];
  Object.defineProperty(globalThis, "__workerNotices", { value: shown });
  class PhoneNotification {
    static permission = "granted";
    constructor() {
      throw new TypeError("Illegal constructor");
    }
  }
  Object.defineProperty(globalThis, "Notification", { configurable: true, value: PhoneNotification });
  const registration = {
    async showNotification(title: string, options: object) {
      shown.push({ title, ...options });
    },
  };
  const container = {
    getRegistration: async () => (registered ? registration : undefined),
    register: async (url: string, options: object) => {
      shown.push({ registered: url, ...options });
      registered = true;
      return {};
    },
    get ready() {
      return registered ? Promise.resolve(registration) : new Promise(() => {});
    },
    addEventListener() {},
  };
  Object.defineProperty(Navigator.prototype, "serviceWorker", { configurable: true, get: () => container });
}

for (const registered of [true, false]) {
  test(`A phone that shows notices only from its service worker gets the same generic notice for this chat (${registered ? "registered" : "not yet registered"})`, async (t) => {
    let done = false;
    const pending = working(3, "What is the example rent?");
    const finished = answered(3, "What is the example rent?", "Example Clinic pays $20 a foot.");
    const { page, errors, unhandledRequests } = await docPage(t, {
      turns: () => [...baseTurns, done ? finished : pending],
    });
    await expect(page.getByText("Doc is ready on your Mac.", { exact: true })).toBeAttached();
    await page.addInitScript(hiddenTabAndNotices);
    await page.addInitScript(workerOnlyNotices, registered);
    await page.clock.install();
    await page.reload();
    await expect(page.getByText("What is the example rent?")).toBeVisible();
    // Advancing the clock would expire the startup link read if it were still in flight.
    await expect(page.getByText("Doc is ready on your Mac.", { exact: true })).toBeAttached();
    const title = await page.title();
    await page.evaluate(() => Reflect.get(globalThis, "__setHidden")(true));
    done = true;
    await page.clock.fastForward(20_000);
    await expect(page).toHaveTitle(`(1) ${title}`);
    await expect
      .poll(() => page.evaluate(() => JSON.stringify(Reflect.get(globalThis, "__workerNotices"))))
      .toBe(
        JSON.stringify([
          ...(registered ? [] : [{ registered: "/sw.js", scope: "/" }]),
          {
            title: "Answer ready",
            body: "Ask Doc",
            tag: "doc-answer-ready",
            data: { destination: `/doc-chats?chat=${chatId}` },
          },
        ]),
      );
    assert.deepEqual(unhandledRequests, []);
    assert.deepEqual(errors, []);
  });
}

test("A hidden-tab read still running when the tab shows again is cancelled", async (t) => {
  const pending = working(3, "What is the example rent?");
  const { page } = await docPage(t, { turns: () => [...baseTurns, pending] });
  await page.addInitScript(hiddenTabAndNotices);
  await page.clock.install();
  await page.reload();
  await expect(page.getByText("What is the example rent?")).toBeVisible();
  const held = Promise.withResolvers<Route>();
  let holding = true;
  await page.route(
    (url) => url.pathname === `/api/engine/doc/conversations/${chatId}`,
    async (route) => {
      if (!holding) return route.continue();
      holding = false;
      held.resolve(route);
    },
  );
  await page.evaluate(() => Reflect.get(globalThis, "__setHidden")(true));
  await page.clock.fastForward(20_000);
  const hiddenRead = (await held.promise).request();
  const cancelled = page.waitForEvent("requestfailed", {
    predicate: (request) => request === hiddenRead,
    timeout: 5000,
  });
  await page.evaluate(() => Reflect.get(globalThis, "__setHidden")(false));
  await cancelled;
});

test("Ask Doc centers the desktop landing prompt and composer", async (t) => {
  const { page } = await docPage(t, { chat: false, theme: "dark" });
  const prompt = await page.getByText("What do you need?", { exact: true }).boundingBox();
  const composer = await page.getByLabel("Question for Doc").boundingBox();
  const main = await page.locator("#appMainSlot").boundingBox();
  assert.ok(prompt && composer && main);
  assert.ok(prompt.y - main.y < main.height * 0.55, `Prompt starts at ${prompt.y}px`);
  assert.ok(composer.y + composer.height - main.y > main.height * 0.4, `Composer starts at ${composer.y}px`);
  assert.ok(composer.y - prompt.y - prompt.height < 64, "The prompt sits beside its composer");
});

test("Ask Doc's phone landing starts below the header with no window controls strip", async (t) => {
  const { page } = await docPage(t, { chat: false, mobile: true });
  await expect(page.getByText("What do you need?", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Page controls" })).toBeHidden();
  const topbar = await page.getByRole("region", { name: "App controls" }).boundingBox();
  const main = await page.locator("#appMainSlot").boundingBox();
  const prompt = await page.getByText("What do you need?", { exact: true }).boundingBox();
  const composer = await page.getByLabel("Question for Doc").boundingBox();
  assert.ok(topbar && main && Math.abs(main.y - topbar.y - topbar.height) <= 1);
  assert.ok(prompt && composer);
  assert.ok(prompt.y - main.y < main.height * 0.55, `Prompt starts at ${prompt.y}px`);
  assert.ok(composer.y + composer.height <= main.y + main.height, "Composer stays within the main area");
  await expect(page.getByRole("link", { name: "New chat" })).toBeVisible();
  await page.getByRole("button", { name: "Recent chats" }).click();
  await page.getByRole("link", { name: /Which example deals are open/ }).click();
  await expect(page.getByRole("button", { name: "Find in chat" })).toBeVisible();
});

test("Ask Doc explains the sidebar warning for conversations that need input", async (t) => {
  const title = "Clarify an example invoice";
  const { page } = await docPage(t, {
    chat: false,
    conversations: [{ id: turnId(50), title, created_at, state: "waiting_ok" }],
  });
  const chats = page.getByRole("complementary", { name: "Chats" });
  const warning = chats.getByTitle("Needs your input", { exact: true });
  await expect(warning).toBeVisible();
  await expect(chats.getByRole("link", { name: /Clarify an example invoice.*Needs your input/ })).toBeVisible();
  await expect(chats.getByRole("link", { name: /Which example deals are open.*Needs your input/ })).toHaveCount(0);
});

test("Ask Doc's phone drawer shows what the warning icon means", async (t) => {
  const { page } = await docPage(t, {
    chat: false,
    mobile: true,
    conversations: [{ id: turnId(50), title: "Clarify an example invoice", created_at, state: "waiting_ok" }],
  });
  await page.getByRole("button", { name: "Recent chats" }).click();
  const chats = page.getByRole("complementary", { name: "Chats" });
  await expect(chats.locator("p").filter({ hasText: /^Needs your input$/ })).toBeVisible();
});

test("Typing or pasting outside a field lands in the composer and page shortcuts work", async (t) => {
  const { page } = await docPage(t, {});
  const composer = page.getByLabel("Question for Doc");
  const answer = turn(page, "Summarize the example lease.").getByText("The example lease runs ten years.", {
    exact: true,
  });
  await answer.click();
  await expect(composer).not.toBeFocused();
  await page.keyboard.press("/");
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue("");
  await answer.click();
  await page.keyboard.type("What");
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue("What");
  await answer.click();
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData("text/plain", " is the rent?");
    document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(composer).toHaveValue("What is the rent?");
  await expect(composer).toBeFocused();

  const newChat = page.getByRole("link", { name: "New chat" }).first();
  assert.match((await newChat.getAttribute("title")) ?? "", /^New chat \((⌘⇧O|Ctrl\+Shift\+O)\)$/);
  await page.keyboard.press("ControlOrMeta+Shift+S");
  await expect(page.locator("#docChats a[aria-current]")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Shift+S");
  await expect(composer).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Shift+O");
  await expect(page).not.toHaveURL(/chat=/);
  await expect(page.getByText("What do you need?")).toBeVisible();
});

test("The shell's g then d goes to Deals instead of typing into the composer", async (t) => {
  const { page } = await docPage(t, {});
  await turn(page, "Summarize the example lease.")
    .getByText("The example lease runs ten years.", { exact: true })
    .click();
  await page.keyboard.press("g");
  await page.keyboard.press("d");
  await expect(page).toHaveURL(/\/deals$/);
});

for (const [platform, chord] of [
  ["MacIntel", "Meta+Shift+S"],
  ["Linux x86_64", "Control+Shift+S"],
] as const) {
  test(`On a phone the chats shortcut opens and closes the drawer (${chord})`, async (t) => {
    const { page } = await docPage(t, { mobile: true, platform });
    const drawer = page.locator("#docChats");
    await page.keyboard.press(chord);
    await expect(drawer).toHaveAttribute("data-open", "true");
    await page.keyboard.press(chord);
    await expect(drawer).not.toHaveAttribute("data-open");
    await expect(page.getByRole("button", { name: "Recent chats" })).toBeFocused();
  });
}

test("A file pasted outside a field in a deal document chat waits as a question file and is not filed", async (t) => {
  const documentTurn = {
    ...answered(1, "Compare the example LOIs.", "Drop the example LOIs here."),
    context: { kind: "deal", id: "00000000-0000-4000-8000-000000000301", skill: "compare_lois" },
  };
  const { page, requests } = await docPage(t, { turns: () => [documentTurn] });
  await expect(page.getByLabel("Choose document")).toBeAttached();
  await turn(page, "Compare the example LOIs.").locator(".doc-chat__reply").click();
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.items.add(new File(["%PDF-1.7 example"], "Example.pdf", { type: "application/pdf" }));
    document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(page.getByRole("button", { name: "Remove Example.pdf" })).toBeVisible();
  assert.deepEqual(
    requests.filter((request) => request.startsWith("PUT ") || request.includes("/documents")),
    [],
  );
});

function objectAddresses() {
  const state = { made: 0, freed: 0 };
  Object.defineProperty(globalThis, "__docTest", { value: state });
  const make = URL.createObjectURL.bind(URL);
  const free = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (object) => {
    state.made += 1;
    return make(object);
  };
  URL.revokeObjectURL = (address) => {
    state.freed += 1;
    free(address);
  };
}

test("A chosen photo shows a thumbnail, opens larger and frees its address on remove and send", async (t) => {
  const { page, errors } = await docPage(t, { chat: false, init: objectAddresses });
  const choose = page.getByLabel("Choose question files");
  await choose.setInputFiles([
    { name: "Example.png", mimeType: "image/png", buffer: pngPixel },
    { name: "Example.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 example") },
  ]);
  const thumb = page.getByRole("button", { name: "Preview Example.png" });
  await expect(thumb).toBeVisible();
  await expect(page.getByRole("button", { name: "Preview Example.pdf" })).toHaveCount(0);
  await expect.poll(() => thumb.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
  await thumb.click();
  const preview = page.getByRole("dialog", { name: "Example.png" });
  await expect(preview).toBeVisible();
  await expect(preview.getByRole("img", { name: "Example.png" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
  await expect(thumb).toBeFocused();
  await thumb.click();
  await preview.getByRole("button", { name: "Close preview" }).click();
  await expect(preview).toHaveCount(0);
  await page.getByRole("button", { name: "Remove Example.png" }).click();
  await expect(thumb).toHaveCount(0);
  let state = JSON.parse(await testState(page));
  assert.ok(state.made >= 1);
  assert.equal(state.freed, state.made);

  await choose.setInputFiles([{ name: "Example.png", mimeType: "image/png", buffer: pngPixel }]);
  await expect(thumb).toBeVisible();
  await page.getByLabel("Question for Doc").fill("What is in this photo?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Example answer.")).toBeVisible();
  await expect(thumb).toHaveCount(0);
  state = JSON.parse(await testState(page));
  assert.equal(state.freed, state.made);
  assert.deepEqual(errors, []);
});

test("a phone chat topic shows two lines within the top bar", async (t) => {
  const title = "Example Pediatric Dentistry relocation · lease comparison and opening costs";
  const { page } = await docPage(t, { mobile: true, title });
  const heading = page.locator(".doc-chat__title");
  await expect(heading.getByRole("button", { name: title })).toBeVisible();
  const { height, lineHeight } = await heading.locator(".doc-chat__title-text").evaluate((node) => ({
    height: node.clientHeight,
    lineHeight: parseFloat(getComputedStyle(node).lineHeight),
  }));
  assert.equal(height / lineHeight, 2);
  assert.ok(height <= 41);
  assert.ok((await heading.getByRole("button", { name: title }).boundingBox())?.height === 44);
});

test("a phone keeps a shared-name chat's topic in view and the drawer shows whole names", async (t) => {
  const title = "Example Pediatric Dentistry relocation · lease comparison and opening costs";
  const { page } = await docPage(t, { mobile: true, title });
  const heading = page.locator(".doc-chat__title");
  await expect(heading.getByRole("button", { name: title })).toBeVisible();
  assert.ok(await heading.locator(".doc-chat__title-topic").isVisible(), "the topic has its own visible line");
  const [lead, topic, text] = await Promise.all(
    [".doc-chat__title-lead", ".doc-chat__title-topic", ".doc-chat__title-text"].map((s) =>
      heading.locator(s).boundingBox(),
    ),
  );
  assert.ok(lead && topic && text);
  assert.ok(
    lead.y >= topic.y + topic.height - 0.5 && Math.abs(lead.x - topic.x) <= 0.5,
    "the topic takes the first line",
  );
  assert.ok(text.height <= 41, "no taller than two lines");
  await page.getByRole("button", { name: "Recent chats" }).click();
  await page.locator("#docChats[data-open]").waitFor();
  const fit = await page
    .locator("#docChats .doc-chat__chat-name")
    .first()
    .evaluate((node) => ({
      wide: node.scrollWidth - node.clientWidth,
      tall: node.scrollHeight - node.clientHeight,
    }));
  assert.deepEqual(fit, { wide: 0, tall: 0 }, "the drawer shows the whole name");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

for (const theme of ["light", "dark"] as const) {
  for (const mobile of [false, true]) {
    test(`Ask Doc ergonomics fit the ${mobile ? "phone" : "computer"} screen in ${theme} theme`, async (t) => {
      const { page, errors } = await docPage(t, { mobile, theme, turns: () => [...baseTurns, ...longTurns] });
      const target = mobile ? 44 : 28;
      const overflow = () =>
        page.evaluate(() => ({
          wide: document.documentElement.scrollWidth - innerWidth,
          tall: document.documentElement.scrollHeight - innerHeight,
        }));
      const copy = turn(page, "Which example deals are open?").getByRole("button", { name: "Copy answer" });
      const flag = turn(page, "Which example deals are open?").getByRole("button", { name: "Flag mistake" });
      await copy.scrollIntoViewIfNeeded();
      for (const control of [copy, flag, page.getByRole("button", { name: "Find in chat" })]) {
        const box = await control.boundingBox();
        assert.ok(box && Math.round(box.width) >= target && Math.round(box.height) === target);
      }
      const copyBox = await copy.boundingBox();
      const flagBox = await flag.boundingBox();
      assert.ok(
        copyBox && flagBox && copyBox.x + copyBox.width <= flagBox.x + 0.5,
        "Copy and Flag mistake hit boxes stay disjoint",
      );
      await page.getByRole("button", { name: "Find in chat" }).click();
      const find = page.getByRole("textbox", { name: "Find in chat" });
      assert.equal(Math.round((await find.boundingBox())?.height ?? 0), target);
      if (!mobile) {
        const toolbar = await page.locator(".doc-chat__toolbar").boundingBox();
        assert.ok(toolbar && toolbar.height <= 40, `the toolbar fits the 40px band at ${toolbar?.height}px`);
      }
      await find.fill("example");
      await page.locator(".doc-chat__scroll").evaluate((element) => element.scrollTo({ top: -2000 }));
      const result = await overflow();
      assert.ok(result.wide <= 0, `horizontal overflow ${result.wide}`);
      if (!mobile) assert.ok(result.tall <= 0, `page scroll ${result.tall}`);
      assert.deepEqual(errors, []);
    });
  }
}

test("Flag mistake exports just the chosen category and a duplicate code", async (t) => {
  const { page, errors, requests } = await docPage(t, {});
  const writes = () => requests.filter((request) => !request.startsWith("GET "));
  const prior = writes();
  const flag = turn(page, "Which example deals are open?").getByRole("button", { name: "Flag mistake" });
  const chrome = await flag.evaluate((node) => {
    const style = getComputedStyle(node);
    return { backgroundColor: style.backgroundColor, borderTopStyle: style.borderTopStyle };
  });
  assert.deepEqual(chrome, { backgroundColor: "rgba(0, 0, 0, 0)", borderTopStyle: "none" });
  await flag.click();
  const panel = page.getByRole("dialog", { name: "Flag a mistake" });
  const save = panel.getByRole("button", { name: "Download report" });
  await expect(save).toBeDisabled();
  await panel.getByRole("combobox").selectOption("citation");
  await panel.getByRole("button", { name: "Cancel" }).click();
  await flag.click();
  await expect(save).toBeDisabled();
  await panel.getByRole("combobox").selectOption("rent");
  const download = page.waitForEvent("download");
  await save.click();
  const file = await download;
  const data = await readFile(await file.path(), "utf8");
  assert.match(data, /^\{"version":1,"category":"rent","event":"[0-9a-f]{64}"\}$/);
  assert.match(file.suggestedFilename(), /^doc-mistake-[0-9a-f]{16}\.json$/);
  await expect(panel).toBeHidden();
  assert.deepEqual(writes(), prior);
  assert.deepEqual(errors, []);
});
